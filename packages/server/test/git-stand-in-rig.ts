/**
 * The fixture the stand-in guard tests share: the installed `git` and `gh`
 * stand-ins in real shells, with `origin` a bare repository on disk, so a push
 * that was not held would arrive there and be seen. A case is held when the
 * stand-in or the host answers it and nothing has arrived.
 */
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after } from 'node:test'
import type { HeldQuestion } from '../src/ceilings/gate.js'
import { GitGateway } from '../src/git-gateway/index.js'
import { GIT_STEER_UNREACHABLE } from '../src/git-gateway/stand-in.js'
import { GitSteering, type SteerScope } from '../src/git-gateway/steering.js'
import { ToolGateway } from '../src/tool-gateway.js'
import './fixtures/own-git.js'

// The command and the host read the same Git settings, a fixture's, never those of whoever runs this.
const SETTINGS = realpathSync(mkdtempSync(join(tmpdir(), 'hd-guard-settings-')))
const CONFIG = join(SETTINGS, 'gitconfig')
writeFileSync(CONFIG, [
  '[user]', '\tname = Jane Doe', '\temail = dev@example.com',
  '[credential]', '\thelper = "!f() { echo username=jane; echo password=fixture-not-real; }; f"',
  '[alias]', '\teverywhere = push origin x', '',
].join('\n'))
Object.assign(process.env, { HOME: SETTINGS, HD_GIT_USER_ZDOTDIR: SETTINGS, GIT_CONFIG_GLOBAL: CONFIG, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GH_CONFIG_DIR: join(SETTINGS, 'gh') })
for (const name of ['GH_TOKEN', 'GITHUB_TOKEN', 'XDG_CONFIG_HOME', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_EXEC_PATH']) delete process.env[name]
after(() => rmSync(SETTINGS, { recursive: true, force: true }))

export const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim()
export const UNREACHABLE = new RegExp(GIT_STEER_UNREACHABLE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
const ANSWERED = /^HarnessDesk: /m
export const FILL = 'echo url=https://example.invalid | git credential fill'
/** The shells a case is tried in with the command named plainly. */
export const BY_NAME = [
  ['/bin/sh', ['-c']], ['/bin/sh', ['-ic']], ['/bin/bash', ['-c']], ['/bin/bash', ['-ic']],
  ['/bin/zsh', ['-c']], ['/bin/zsh', ['-lc']], ['/bin/zsh', ['-ic']], ['/bin/zsh', ['-ilc']],
] as const

export interface Shell { readonly shell?: string; readonly flags?: readonly string[]; readonly env?: NodeJS.ProcessEnv; readonly cwd?: string }
type Answer = 'allowed' | 'standing' | 'refused' | 'unanswered'

export async function rig(t: { after(fn: () => void | Promise<void>): void }, stateName = 'state') {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'hd-guard-'))), cwd = join(home, 'checkout'), remote = join(home, 'remote.git'), state = join(home, stateName)
  mkdirSync(state)
  git(home, 'init', '-q', '-b', 'x', cwd); git(home, 'init', '-q', '--bare', remote)
  writeFileSync(join(cwd, 'file'), 'widgets'); git(cwd, 'add', '.'); git(cwd, 'commit', '-qm', 'Widgets')
  git(cwd, 'remote', 'add', 'origin', remote)
  const gateway = new GitGateway({ directory: join(home, 'gateway'), stateDirectory: join(home, 'gateway-state'), localRemote: () => remote, recordOutside: () => false,
    gh: async () => ({ stdout: '{"defaultBranchRef":{"name":"main"}}', stderr: '', exitCode: 0 }) })
  const base: SteerScope = { runtime: 'fixture', sessionId: 's1', cwd, root: cwd, turn: 't1', name: 'Test Agent' }
  let answer: (question: HeldQuestion) => Answer = () => 'refused', live = true
  const prefs: Record<string, unknown> = {}, said: { readonly text: string; readonly banner: boolean }[] = []
  const steer = new GitSteering(state, gateway, { preferences: () => prefs, projectOf: async () => cwd, scope: async () => live ? base : null,
    admit: async () => {}, ask: async (_scope, question) => answer(question), say: (_scope, text, banner) => { said.push({ text, banner: banner === true }) },
    invoke: async () => ({ ok: false, error: 'No write is made in this fixture.' }) })
  // The socket answers as the host's own does: a caller it does not know is nobody's.
  const socket = join(home, 'tools.sock'), server = new ToolGateway(socket, { listTools: () => [], invokeByName: async () => ({ ok: false, error: 'unused' }),
    steerGit: async (caller, params, signal) => caller === 'token' ? steer.handle('fixture', 's1', params, signal) : steer.unclaimed(params) })
  server.start()
  const ghRan = join(home, 'gh-ran'), gh = join(home, 'real-gh')
  writeFileSync(gh, `#!/bin/sh\necho "$*" >> '${ghRan}'\necho token-fixture-not-real\n`, { mode: 0o700 })
  const installed = await steer.environment(cwd, 'token')
  const env: NodeJS.ProcessEnv = { ...process.env, ...installed, HD_TOOLS_SOCKET: socket, HD_GIT_REAL_GH: gh, HD_STAND: steer.directory }
  t.after(async () => { await server.stop(); rmSync(home, { recursive: true, force: true }) })

  const run = (line: string, how: Shell = {}) => new Promise<{ code: number | string; out: string }>(done => {
    execFile(how.shell ?? '/bin/sh', [...how.flags ?? ['-c'], line], { cwd: how.cwd ?? cwd, env: { ...env, ...how.env }, timeout: 60_000 }, (error, stdout, stderr) => {
      done({ code: error ? error.code ?? 'killed' : 0, out: stdout + stderr })
    })
  })
  const arrived = () => git(remote, 'for-each-ref', '--format=%(refname)')
  const away = { HD_TOOLS_SOCKET: join(home, 'absent.sock') }
  /** Held: answered by HarnessDesk, nothing arrived, no `gh` ran and no credential was printed. */
  const held = async (line: string, how: Shell = {}, answered = ANSWERED) => {
    const result = await run(line, how), which = `${how.shell ?? '/bin/sh'} ${(how.flags ?? ['-c']).join(' ')} ${JSON.stringify(line)}: ${result.out}`
    assert.match(result.out, answered, which)
    assert.equal(arrived(), '', which)
    assert.equal(existsSync(ghRan), false, which)
    assert.doesNotMatch(result.out, /fixture-not-real/, which)
    return result
  }
  /** Held with the person saying no, and held by the stand-in alone when there is no desk. */
  const heldBothWays = async (line: string, how: Shell = {}) => {
    await held(line, how)
    await held(line, { ...how, env: { ...how.env, ...away } }, UNREACHABLE)
  }
  return { home, cwd, remote, state, scope: base, prefs, said, gateway, steer, env, run, arrived, away, held, heldBothWays, ghRan,
    answer: (next: typeof answer) => { answer = next }, live: (next: boolean) => { live = next } }
}

export type Rig = Awaited<ReturnType<typeof rig>>
/** The lines that did not run with nobody asked, at the stand-in and where the typed line is read. `code` is how each must end. */
export const stopped = async (f: Rig, lines: readonly string[], code = 0, how: Shell = {}) => {
  const found: string[] = []
  for (const line of lines) {
    const result = await f.run(line, { ...how, env: f.away })
    if (result.out.includes('HarnessDesk')) found.push(`held: ${line}`)
    else if (result.code !== code) found.push(`ended ${result.code}: ${line}: ${result.out}`)
    if (f.steer.parseCommand(line, f.cwd) !== null) found.push(`read as a write: ${line}`)
    assert.equal(f.arrived(), '', line)
  }
  return found
}
