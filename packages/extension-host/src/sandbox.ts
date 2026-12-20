import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'

import { childEntryPath, confinedReads, real, runtimeEnvironment, PLUGIN_PROBE_PREFIX, PLUGIN_PROBE_TIMEOUT_MS, type PluginRuntime } from './confinement.js'

/**
 * An operating-system sandbox around a confined plugin's process: macOS first.
 *
 * The permission model (`confinement.ts`) is enforced by the runtime inside
 * the process. This layer is enforced by the kernel from outside it, with the
 * same answer to what the process may touch:
 * - **read** the system's own libraries and files (the base profile every
 *   macOS process starts from), the runtime's own folder, the child's code and
 *   the plugin's directory, and nothing else: not the home folder, not other
 *   plugins, not the temporary folders;
 * - **write** nothing (the null device aside);
 * - **no network** of its own, **no new processes**, and **signals only to
 *   itself**.
 *
 * On macOS it is a Seatbelt profile, applied by `/usr/bin/sandbox-exec`
 * before it runs the runtime, so the profile holds from the runtime's first
 * instruction and a process cannot lift it from inside. Every path in the
 * profile is canonical: the kernel matches the path a file resolves to, so
 * `/tmp` and `/var` are granted as `/private/tmp` and `/private/var`, and the
 * folders on the way to a granted path may be looked at (not listed) so a
 * path can be resolved at all.
 *
 * Whether it applies is decided by a probe, as confinement is: the runtime is
 * started under the profile and tries a read and a listing outside its
 * grants, a write, a loopback connect, a program and a signal to its parent.
 * Only a runtime the kernel refuses all six is used under the sandbox. A
 * runtime that cannot run under it — one that loads its libraries from
 * outside its own folder, say — runs its plugins confined but without it,
 * and the process's stats say why. Linux and Windows have no such layer yet.
 */

/** Seatbelt's command-line front end, part of every macOS install. */
export const SANDBOX_EXEC = '/usr/bin/sandbox-exec'

/** Whether a confined process runs inside the operating system's sandbox, or why not. */
export type PluginSandbox = { readonly applied: true } | { readonly applied: false; readonly reason: string }
export type PluginSandboxProbe = { readonly supported: true } | { readonly supported: false; readonly reason: string }
export type PluginSandboxProber = (runtime: PluginRuntime, entry: string) => Promise<PluginSandboxProbe>

/** A path as Seatbelt reads it: a string literal, with its quotes and backslashes escaped. */
const literal = (path: string): string => {
  if (/[\u0000-\u001f]/.test(path)) throw new Error('a path with a control character cannot be named in a sandbox profile')
  return `"${path.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

/** Every folder above `path`, root excluded. */
const ancestors = (path: string): string[] => {
  const out: string[] = []
  for (let at = dirname(path); at !== dirname(at); at = dirname(at)) out.push(at)
  return out
}

/**
 * The folder a runtime's binary lives in, one level up (`…/node/bin/node`
 * gives `…/node`; an app's `Contents/MacOS/App` gives `Contents`), which holds
 * what a self-contained runtime loads. Never a top-level folder: a runtime in
 * `/usr/bin` is granted `/usr/bin`, not `/usr`.
 */
export const runtimeFolder = (binary: string): string => {
  const resolved = real(binary)
  const folder = dirname(dirname(resolved))
  return folder.split(sep).filter(Boolean).length >= 2 ? folder : dirname(resolved)
}

/**
 * The Seatbelt profile for one process: run `runtime`, read `reads` and the
 * runtime's own folder, write nothing, reach no network, start nothing.
 * Every grant is canonical (its real path), and the path as given is kept
 * beside it only to be resolved through.
 *
 * `manifestsAbove` names the folders whose parents' `package.json` the
 * module loader may read: Node looks up the nearest one to learn how to load
 * a file, from the file's folder up to the root, and the permission model
 * lets it. A plugin without a manifest of its own is looked up above its
 * folder; those exact files are readable, and nothing else beside them.
 */
export const seatbeltProfile = ({ runtime, reads, manifestsAbove = [] }: { readonly runtime: string; readonly reads: readonly string[]; readonly manifestsAbove?: readonly string[] }): string => {
  const named = [...new Set(reads.map((path) => resolve(path)))]
  const canonical = [...new Set(named.map(real))]
  const folder = runtimeFolder(runtime)
  const executables = [...new Set([resolve(runtime), real(runtime)])]
  const lookable = new Set<string>()
  for (const path of [...named, ...canonical, ...executables, folder]) {
    for (const above of ancestors(path)) lookable.add(above)
  }
  // A grant given through a link is looked at as itself, to be followed.
  for (const path of [...named, ...executables]) lookable.add(path)
  const manifests = new Set<string>()
  for (const folder of manifestsAbove) {
    for (const above of new Set([...ancestors(resolve(folder)), ...ancestors(real(folder))])) manifests.add(join(above, 'package.json'))
  }
  return [
    '(version 1)',
    '(deny default)',
    '(import "system.sb")',
    `(allow process-exec ${executables.map((path) => `(literal ${literal(path)})`).join(' ')})`,
    `(allow file-read* file-map-executable (subpath ${literal(folder)}))`,
    ...(canonical.length > 0 ? [`(allow file-read* ${canonical.map((path) => `(subpath ${literal(path)})`).join(' ')})`] : []),
    `(allow file-read-metadata ${[...lookable].sort().map((path) => `(literal ${literal(path)})`).join(' ')})`,
    ...(manifests.size > 0 ? [`(allow file-read* ${[...manifests].sort().map((path) => `(literal ${literal(path)})`).join(' ')})`] : []),
    '(allow sysctl-read)',
    '(allow signal (target self))',
    '',
  ].join('\n')
}

/**
 * The command and arguments that run `runtime args…` inside the profile for
 * `reads`, the plugin's directory among them (`pluginDirectory`, whose
 * parents' manifests the loader may read).
 */
export const sandboxed = (
  runtime: string,
  args: readonly string[],
  reads: readonly string[],
  pluginDirectory?: string,
): { readonly command: string; readonly args: readonly string[] } => ({
  command: SANDBOX_EXEC,
  args: ['-p', seatbeltProfile({ runtime, reads, manifestsAbove: pluginDirectory ? [pluginDirectory] : [] }), runtime, ...args],
})

/** What the probe must see refused, and the word that says it was not. */
const REFUSED = ['fs', 'list', 'write', 'net', 'spawn', 'signal'] as const
const WORDS: Record<(typeof REFUSED)[number], string> = {
  fs: 'reading files outside its grants',
  list: 'listing folders outside its grants',
  write: 'writing files',
  net: 'the network',
  spawn: 'starting programs',
  signal: 'signalling other processes',
}

/**
 * Runs `runtime` under the profile a plugin would get, in the child's probe
 * mode and without the permission model, so that every refusal comes from
 * the kernel. Supported means it refused all six, and the runtime loaded its
 * whole module graph from the grants to get that far.
 */
export const probePluginSandbox: PluginSandboxProber = async (runtime, entry) => {
  if (!existsSync(SANDBOX_EXEC)) return { supported: false, reason: `${SANDBOX_EXEC} is not on this computer` }
  const scratch = mkdtempSync(join(tmpdir(), 'hd-plugin-sandbox-'))
  const plugin = join(scratch, 'plugin')
  const outside = join(scratch, 'outside')
  const secret = join(outside, 'outside.txt')
  const target = join(outside, 'written.txt')
  mkdirSync(plugin)
  mkdirSync(outside)
  writeFileSync(secret, 'outside')
  let accepted = false
  const listener = createServer((socket) => {
    accepted = true
    socket.destroy()
  })
  await new Promise<void>((done, fail) => {
    listener.once('error', fail)
    listener.listen(0, '127.0.0.1', () => done())
  })
  const port = (listener.address() as { port: number }).port
  try {
    const run = sandboxed(runtime.binary, [childEntryPath(entry), '--probe', String(port), secret, target], confinedReads(entry, plugin), plugin)
    return await new Promise<PluginSandboxProbe>((settleWith) => {
      let stdout = ''
      let settled = false
      const settle = (result: PluginSandboxProbe): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        child.kill('SIGKILL')
        settleWith(result)
      }
      const child = spawn(run.command, [...run.args], {
        env: runtimeEnvironment({ LANG: process.env['LANG'] ?? '' }, runtime),
        stdio: ['ignore', 'pipe', 'ignore'],
      })
      const timer = setTimeout(() => settle({ supported: false, reason: `the sandbox probe gave no answer within ${PLUGIN_PROBE_TIMEOUT_MS / 1000}s` }), PLUGIN_PROBE_TIMEOUT_MS)
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => {
        if (stdout.length < 4096) stdout += chunk
      })
      child.once('error', (error: NodeJS.ErrnoException) => settle({ supported: false, reason: `the sandbox could not start (${error.code ?? 'spawn failed'})` }))
      child.once('close', (code, signal) => {
        const line = stdout.split('\n').find((one) => one.startsWith(PLUGIN_PROBE_PREFIX))
        if (!line) {
          return settle({ supported: false, reason: signal ? `could not run under the sandbox (${signal})` : `could not run under the sandbox (exit ${code})` })
        }
        let report: Record<string, unknown>
        try {
          report = JSON.parse(line.slice(PLUGIN_PROBE_PREFIX.length)) as Record<string, unknown>
        } catch {
          return settle({ supported: false, reason: 'gave an unreadable sandbox probe answer' })
        }
        if (report['version'] !== `v${runtime.version}`) {
          return settle({ supported: false, reason: `reported ${String(report['version']).slice(0, 32)} under the sandbox, expected v${runtime.version}` })
        }
        // The listener and the file are the ground truth; the report is the child's word.
        const open = new Set(REFUSED.filter((what) => report[what] !== 'EPERM' && report[what] !== 'EACCES'))
        if (accepted) open.add('net')
        if (existsSync(target)) open.add('write')
        if (open.size > 0) return settle({ supported: false, reason: `the sandbox does not refuse ${REFUSED.filter((what) => open.has(what)).map((what) => WORDS[what]).join(', ')}` })
        settle({ supported: true })
      })
    })
  } finally {
    listener.close()
    rmSync(scratch, { recursive: true, force: true })
  }
}

const probes = new Map<string, Promise<PluginSandboxProbe>>()

/** One sandbox probe per runtime and entry for this process's lifetime, shared by concurrent callers. */
export const cachedPluginSandboxProbe: PluginSandboxProber = (runtime, entry) => {
  const key = `${runtime.binary}\0${runtime.version}\0${runtime.electron}\0${entry}`
  let probe = probes.get(key)
  if (!probe) {
    probe = probePluginSandbox(runtime, entry).catch(() => ({ supported: false, reason: 'the sandbox probe could not run' }) as const)
    probes.set(key, probe)
  }
  return probe
}

/** Whether this platform has an operating-system sandbox for plugin processes: macOS only, for now. */
export const sandboxBuilt = (platform: NodeJS.Platform = process.platform): boolean => platform === 'darwin'

/**
 * Whether a confined plugin's process on `runtime` runs in the operating
 * system's sandbox here, or why not.
 */
export const choosePluginSandbox = async (
  runtime: PluginRuntime,
  entry: string,
  { platform = process.platform, probe = cachedPluginSandboxProbe }: { readonly platform?: NodeJS.Platform; readonly probe?: PluginSandboxProber } = {},
): Promise<PluginSandbox> => {
  if (!sandboxBuilt(platform)) return { applied: false, reason: `no operating-system sandbox on ${platform === 'win32' ? 'Windows' : platform === 'linux' ? 'Linux' : platform} yet` }
  const result = await probe(runtime, entry)
  return result.supported ? { applied: true } : { applied: false, reason: `${runtime.label} (Node ${runtime.version}): ${result.reason}` }
}
