import { spawn } from 'node:child_process'
import { isAbsolute } from 'node:path'

import { launchFor } from '@harnessdesk/transport-acp'

import { whichOnPath as findOnPath } from './which.js'

/**
 * The agent CLI behind a bridge.
 *
 * Some ACP agents are bridges: a shim that embeds its own copy of the agent
 * and speaks ACP on its behalf. `@agentclientprotocol/claude-agent-acp` is one — it
 * ships an Agent SDK that ships a Claude Code, and that Claude Code is
 * whatever was current when the bridge was last published, which can be
 * months behind the one installed on the machine. The embedded copy decides
 * which models exist, so a stale bridge is a stale model list.
 *
 * A registry entry names the real CLI here, and the adapter finds it and
 * hands the bridge its path in the environment variable the bridge reads
 * (`CLAUDE_CODE_EXECUTABLE` for that one). Not found is not an error: the
 * bridge falls back to its embedded copy and the log says so.
 */
export interface AcpExecutableSpec {
  /** The CLI's name on `PATH`, or an absolute path. */
  readonly command: string
  /** The variable the bridge reads the resolved path from. */
  readonly env: string
  /**
   * The variable the bridge reads the resolved CLI's version from, when it
   * gates a feature on it. Empty when the version could not be read, so a
   * stale value from an earlier start never outlives the copy it described.
   */
  readonly versionEnv?: string
  /** What makes the CLI print its version; `--version` unless said otherwise. */
  readonly versionArgs?: readonly string[]
}

export interface ResolvedExecutable {
  readonly path: string
  /** The semantic version in what `--version` printed, or the whole first line. */
  readonly version: string | null
}

export interface ExecutableResolverOptions {
  readonly which?: (command: string) => Promise<string | null>
  readonly versionOf?: (path: string, args: readonly string[]) => Promise<string | null>
}

// A PATH walk. `/usr/bin/which` is absent on Windows and on minimal images, and there every agent read as not installed (#129).
const whichOnPath = async (command: string): Promise<string | null> => findOnPath(command)

/**
 * The version line, or null — and back within the timeout whatever the
 * CLI does. A wrapper that ignores SIGTERM, or a grandchild holding stdout,
 * would keep `execFile` waiting forever; the child gets its own process
 * group and the group is killed at the deadline.
 *
 * It settles on `close`, which is the event that means the output is
 * drained — `exit` only means the process was reaped, and taking the answer
 * there can drop the very line this exists to read. `exit` starts a short
 * grace instead, so a grandchild holding the pipe costs a blink rather than
 * the deadline. See `installs/run.ts`, which does the same for the same
 * reason.
 */
const printedVersion = (path: string, args: readonly string[]): Promise<string | null> =>
  new Promise((resolve) => {
    let child: ReturnType<typeof spawn>
    try {
      const launch = launchFor(path, args)
      child = spawn(launch.command, [...launch.args], {
        stdio: ['ignore', 'pipe', 'ignore'],
        detached: process.platform !== 'win32',
        windowsHide: true,
        ...(launch.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
      })
    } catch {
      resolve(null)
      return
    }
    let out = ''
    let done = false
    let exitCode: number | null = null
    let grace: ReturnType<typeof setTimeout> | undefined
    const finish = (value: string | null) => {
      if (done) return
      done = true
      clearTimeout(timer)
      if (grace !== undefined) clearTimeout(grace)
      child.stdout?.destroy()
      resolve(value)
    }
    const answer = (code: number | null): string | null =>
      code === 0 ? (out.trim().split('\n')[0] ?? null) : out.trim().split('\n')[0] || null
    child.stdout?.on('data', (chunk: Buffer) => {
      out = (out + chunk.toString('utf8')).slice(0, 64 * 1024)
    })
    const timer = setTimeout(() => {
      try {
        if (child.pid !== undefined && process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL')
        else child.kill('SIGKILL')
      } catch {
        // Already gone.
      }
      finish(null)
    }, 10_000)
    child.on('error', () => finish(null))
    child.on('exit', (code) => {
      exitCode = code
      grace = setTimeout(() => finish(answer(exitCode)), 250)
      grace.unref?.()
    })
    child.on('close', (code) => finish(answer(code ?? exitCode)))
  })

/**
 * `2.1.240 (Claude Code)` → `2.1.240`; anything without a triple is kept whole.
 *
 * Strips trailing periods and hyphens so sentences ending in a version (like
 * GitHub Copilot's "GitHub Copilot CLI 1.0.84-5.") don't include the trailing stop,
 * while SemVer prerelease hyphens and build metadata are preserved (#642).
 */
export const versionIn = (printed: string | null): string | null => {
  if (!printed) return null
  const match = /\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?/.exec(printed)
  return match ? match[0].replace(/[.-]+$/, '') : printed.trim() || null
}

const numeric = /^\d+$/

/** Semver precedence between two prerelease tags (`alpha.2` before `alpha.3`, `rc.2` before `rc.10`). */
const comparePrerelease = (a: readonly string[], b: readonly string[]): number => {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const x = a[i]!
    const y = b[i]!
    if (x === y) continue
    const xn = numeric.test(x)
    const yn = numeric.test(y)
    if (xn && yn) return Number(x) - Number(y)
    // A numeric identifier is older than an alphanumeric one.
    if (xn !== yn) return xn ? -1 : 1
    return x < y ? -1 : 1
  }
  return a.length - b.length
}

/**
 * Whether `printed` is at least `floor`, by semver precedence.
 *
 * Prerelease counts, which a bare `major.minor.patch` comparison cannot say:
 * `0.2.1-alpha.2` is older than `0.2.1-alpha.3`, and both are older than
 * `0.2.1`. A version that cannot be read is not at least anything, so a gate
 * on it stays shut rather than opening on a guess.
 */
export const versionAtLeast = (printed: string | null | undefined, floor: string): boolean => {
  const have = versionIn(printed ?? null)
  const need = versionIn(floor)
  const parse = (value: string | null) =>
    value ? /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(value) : null
  const a = parse(have)
  const b = parse(need)
  if (!a || !b) return false
  for (const i of [1, 2, 3] as const) {
    const delta = Number(a[i]) - Number(b[i])
    if (delta !== 0) return delta > 0
  }
  // Equal triples: a release outranks any of its own prereleases.
  if (a[4] === undefined) return true
  if (b[4] === undefined) return false
  return comparePrerelease(a[4].split('.'), b[4].split('.')) >= 0
}

/** What a bridge is told about the CLI it drives: its path and, when asked for, its version. */
export const executableEnvironment = (spec: AcpExecutableSpec, resolved: ResolvedExecutable | null): Record<string, string> => ({
  ...(resolved ? { [spec.env]: resolved.path } : {}),
  ...(spec.versionEnv ? { [spec.versionEnv]: resolved?.version ?? '' } : {}),
})

export const resolveExecutable = async (
  spec: AcpExecutableSpec,
  options: ExecutableResolverOptions = {},
): Promise<ResolvedExecutable | null> => {
  const path = isAbsolute(spec.command) ? spec.command : await (options.which ?? whichOnPath)(spec.command)
  if (!path) return null
  const printed = await (options.versionOf ?? printedVersion)(path, spec.versionArgs ?? ['--version'])
  return { path, version: versionIn(printed) }
}
