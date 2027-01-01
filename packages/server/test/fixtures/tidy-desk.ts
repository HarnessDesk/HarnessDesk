import { execFileSync, spawn } from 'node:child_process'
import { access, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'

import type { RuntimeProcess } from '@harnessdesk/protocol'
import { Host } from '../../src/host.js'
import { Logger } from '../../src/log.js'
import { StateStore } from '../../src/state.js'
import { Worktrees } from '../../src/worktree.js'
import { removalsSettled } from '../../src/worktree-removal.js'
import { FakeRuntime } from './fake-runtime.js'

/** A desk on a real repository, whose conversations have worktrees of their own. */
export const real = process.platform === 'darwin' ? execFileSync('xcrun', ['--find', 'git'], { encoding: 'utf8' }).trim()
  : execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
process.env['PATH'] = `${dirname(real)}${delimiter}${process.env['PATH'] ?? ''}`
process.env['SHELL'] = '/bin/sh'
Object.assign(process.env, { GIT_AUTHOR_NAME: 'Jane Doe', GIT_AUTHOR_EMAIL: 'dev@example.com', GIT_COMMITTER_NAME: 'Jane Doe', GIT_COMMITTER_EMAIL: 'dev@example.com' })
export const git = (cwd: string, ...args: string[]): string => execFileSync(real, ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
export const exists = (path: string): Promise<boolean> => access(path).then(() => true, () => false)
export const until = async (what: string, done: () => boolean | Promise<boolean>): Promise<void> => {
  for (let left = 400; !await done(); left--) { if (!left) throw new Error(`Never came: ${what}`); await new Promise(resolve => setTimeout(resolve, 25)) }
}
export const put = async (root: string, files: Readonly<Record<string, string>>): Promise<void> => {
  for (const [path, text] of Object.entries(files)) { await mkdir(dirname(join(root, path)), { recursive: true }); await writeFile(join(root, path), text) }
}
export const PACKAGES = { 'node_modules/some/index.js': 'one', 'dist/app.js': 'built', 'tsconfig.tsbuildinfo': '{}' }
type T = { after(fn: () => Promise<void>): void }

export const fixture = async (t: T, runtime = new FakeRuntime(), trashPath?: (path: string) => Promise<void>) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'hd-tidy-'))), repo = join(root, 'repo'), home = join(root, 'home')
  execFileSync(real, ['init', '-q', '-b', 'main', repo])
  await put(repo, { 'tracked.txt': 'original\n', 'package.json': '{}', '.gitignore': 'node_modules\ndist\n*.tsbuildinfo\n.env\n*.log\noutput/\n' })
  git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'Start')
  const desk = (revealPath?: (path: string) => Promise<void>) => {
    const host = new Host({ ...(revealPath ? { revealPath } : {}), ...(trashPath ? { trashPath } : {}), state: new StateStore(join(home, 'state.json')), builtinAgents: join(home, 'agents'),
      libraryHome: join(home, 'library'), logger: new Logger('test', { level: 'error', console: false }) })
    host.register(runtime)
    return host
  }
  const host = desk(), hosts = [host]
  t.after(async () => { for (const one of hosts) await one.dispose(); await removalsSettled(); await rm(root, { recursive: true, force: true }) })
  await host.start()
  await host.call('workspace/open', { path: repo })
  const worktrees = new Worktrees(home)
  const talk = async (cwd: string) => ({ runtime: runtime.info.id, sessionId: (await host.call('session/create', { runtime: runtime.info.id, options: { cwd } })).id })
  const open = async (name: string, files: Readonly<Record<string, string>> = {}) => {
    const tree = await worktrees.create(repo, { name })
    await put(tree.path, files)
    return { tree, chat: await talk(tree.path) }
  }
  /** Kept by an earlier look, and only packages by now. */
  const keep = async (name: string, files: Readonly<Record<string, string>>) => {
    const one = await open(name, { 'server.log': 'a line' })
    await host.call('session/archive', { ...one.chat, archived: true })
    await rm(join(one.tree.path, 'server.log'))
    await put(one.tree.path, files)
    return one
  }
  const state = async (chat: { sessionId: string }) =>
    (await host.call('session/index', { archived: 'only' })).data.find(row => row.id === chat.sessionId)?.worktree?.state
  return { root, repo, home, host, hosts, desk, runtime, worktrees, open, keep, talk, state }
}

export const TASK = { id: 't1', kind: 'command', label: 'npm run dev', state: 'running', stoppable: true } as const

/** A runtime whose terminals are real ones: Python gives a command a terminal of its own. */
export class RealTerminals extends FakeRuntime {
  readonly pids: number[] = []
  override readonly processes = { spawn: async (options: { cwd: string; command: readonly string[] }): Promise<RuntimeProcess> => {
    const child = spawn('python3', ['-c', 'import pty, sys; pty.spawn(sys.argv[1:])', ...options.command], { cwd: options.cwd, stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, ENV: '', PS1: '$ ' } })
    this.pids.push(child.pid!)
    return {
      write: async data => { child.stdin.write(data) }, resize: async () => {},
      kill: async () => { const gone = new Promise(resolve => child.once('exit', resolve)); if (child.exitCode === null && child.kill()) await gone },
      onOutput: listener => { child.stdout.on('data', data => listener('stdout', data)); return () => {} },
      onExit: listener => { child.on('exit', code => listener(code ?? -1)); return () => {} },
    }
  } }
}
