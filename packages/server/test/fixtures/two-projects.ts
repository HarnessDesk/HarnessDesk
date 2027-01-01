import { execFile, execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { basename, delimiter, dirname, join } from 'node:path'
import type { TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

import { ExtensionKernel, setAgentsEngine, setForgeEngine, setTeamEngine, type KernelOptions } from '@harnessdesk/cordis-host'
import { builtinPlugins } from '@harnessdesk/plugins'
import { runtimeId, sessionId, type RuntimeInfo, type RuntimeProcesses, type ToolResult } from '@harnessdesk/protocol'

import { GatedRegistry } from '../../src/ceilings/gate.js'
import { DeliveryRegistry } from '../../src/deliverables.js'
import { GitGateway } from '../../src/git-gateway/index.js'
import { Host, StateStore, type HostOptions } from '../../src/index.js'
import { tempDir } from '../scratch.js'
import { silent, until } from './harness.js'
import { TunedFake } from './tuned-runtime.js'

/**
 * A real desk with two projects open, `acme-a` and `acme-b`, whose files, commits, tests and GitHub repositories
 * differ, and the desk's own tools as an agent calls them. The window shows A. Nothing leaves the machine: the
 * repositories pushed to are folders, and `gh` is a script that answers for both and writes down what it was asked.
 */

export const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', ...args], { encoding: 'utf8', stdio: 'pipe' }).trim()

/** The files a project of this rig has. `name` is in each of them, so an answer says which project it is from. */
export const fill = async (folder: string, name: string): Promise<void> => {
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, 'README.md'), `This is ${name}.\n`)
  await writeFile(join(folder, `only-in-${name}.txt`), 'needle\n')
  await writeFile(join(folder, 'package.json'), JSON.stringify({ name, scripts: { test: 'node where.cjs' } }))
  await writeFile(join(folder, 'where.cjs'), `console.log('the tests of ${name}')\n`)
}

/** A repository of the rig's own shape, with GitHub's address for `acme/<name>` as its origin. */
export const repository = async (folder: string, name: string): Promise<string> => {
  await fill(folder, name)
  git(dirname(folder), 'init', '-q', '-b', `work-${name}`, folder)
  git(folder, 'add', '.')
  git(folder, 'commit', '-qm', `The first commit of ${name}`)
  git(folder, 'remote', 'add', 'origin', `https://github.com/acme/${name}.git`)
  return folder
}

export interface Chat { readonly runtime: string; readonly sessionId: string }
export const textOf = (result: ToolResult): string =>
  result.ok ? result.content.map(part => part.type === 'text' ? part.text : JSON.stringify(part)).join('\n') : `refused: ${result.error}`

export interface TwoProjects {
  readonly base: string
  readonly a: string
  readonly b: string
  readonly stateDir: string
  readonly host: Host
  readonly kernel: ExtensionKernel
  readonly agent: TunedFake
  /** The folders development servers were started in. */
  readonly served: string[]
  /** What each call to GitHub was about, in order: `pr create acme-b`. One that names no repository goes by its folder. */
  asked(): readonly string[]
  /** A chat the person starts in the window. */
  chat(cwd: string): Promise<Chat>
  /** One of the desk's tools, the way an agent's call reaches it. */
  use(chat: Chat, tool: string, args?: unknown): Promise<ToolResult>
  say(chat: Chat, tool: string, args?: unknown): Promise<string>
  /** The same, with the person saying yes to whatever it asks them. */
  agreed(chat: Chat, tool: string, args?: unknown): Promise<string>
  /** Ends this desk and starts another on what it left. `change` rewrites the saved state in between. */
  again(change?: (state: any) => void): Promise<TwoProjects>
}

const headOf = (folder: string): string | undefined => { try { return git(folder, 'rev-parse', 'HEAD') } catch { return undefined } }

const TOOLS = ['files', 'search', 'git', 'tests', 'servers', 'checkpoint']

export async function twoProjects(t: TestContext, options: Partial<HostOptions> & {
  /** Makes B, in place of a repository of its own. Answers its folder. */
  readonly makeB?: (at: { base: string; a: string }) => Promise<string>
  /** Whether the person opened B at all. */
  readonly openB?: boolean
  /** Every plugin that ships with the desk, over these engines, in place of the few that work on files. */
  readonly everyPlugin?: KernelOptions
} = {}): Promise<TwoProjects> {
  const { makeB, openB = true, ...hostOptions } = options
  const base = await realpath(tempDir('hd-two-'))
  const a = await repository(join(base, 'acme-a'), 'acme-a')
  const b = makeB ? await makeB({ base, a }) : await repository(join(base, 'acme-b'), 'acme-b')
  for (const name of ['acme-a', 'acme-b']) {
    git(base, 'init', '-q', '--bare', '-b', 'main', join(base, `${name}.git`))
    await writeFile(join(base, `${name}.json`), JSON.stringify({ repo: `acme/${name}`, publicationHead: headOf(name === 'acme-a' ? a : b), user: { login: 'jane-doe' }, pulls: [], issues: [],
      view: { nameWithOwner: `acme/${name}`, url: `https://github.com/acme/${name}`, defaultBranchRef: { name: 'main' } } }))
  }
  await mkdir(join(base, 'bin'))
  await writeFile(join(base, 'bin', 'gh'), `#!/usr/bin/env node
const said = process.argv.slice(2).join(' ')
const name = (/acme-[ab]/.exec(said) ?? /acme-[ab]/.exec(process.cwd()) ?? [])[0]
require('node:fs').appendFileSync(${JSON.stringify(join(base, 'gh.log'))}, process.argv.slice(2, 4).join(' ') + ' ' + (name ?? '-') + '\\n')
process.env.FAKE_GH_STATE = ${JSON.stringify(base)} + '/' + (name ?? 'acme-a') + '.json'
import(${JSON.stringify(fileURLToPath(new URL('../../../test/fixtures/fake-gh.mjs', import.meta.url)))})
`, { mode: 0o755 })
  const path = process.env['PATH']
  process.env['PATH'] = `${join(base, 'bin')}${delimiter}${path ?? ''}`
  t.after(() => { process.env['PATH'] = path })
  const desk = await open(t, { base, a, b, stateDir: join(base, 'state') }, hostOptions)
  if (openB) await desk.host.call('workspace/open', { path: b })
  await desk.host.call('workspace/open', { path: a })
  return desk
}

async function open(t: TestContext, at: Pick<TwoProjects, 'base' | 'a' | 'b' | 'stateDir'>, given: Partial<HostOptions> & { readonly everyPlugin?: KernelOptions }): Promise<TwoProjects> {
  const { base, stateDir } = at, { everyPlugin, ...options } = given
  const served: string[] = []
  const kernel = new ExtensionKernel(everyPlugin)
  const gitGateway = new GitGateway({
    directory: join(stateDir, 'git-gateway'), stateDirectory: stateDir,
    localRemote: name => join(base, `${basename(name)}.git`),
    gh: (cwd, args) => new Promise(resolve => {
      execFile('gh', [...args], { cwd, encoding: 'utf8' }, (error, stdout, stderr) => { resolve({ stdout, stderr, exitCode: error ? 1 : 0 }) })
    }),
  })
  const host = new Host({ logger: silent, state: new StateStore(join(stateDir, 'state.json')), extensions: kernel, gitGateway,
    builtinAgents: join(base, 'agents'), libraryHome: join(base, 'library'), catalogRefreshMs: 0, ...options })
  const agent = new TunedFake()
  // One whose chats are given the desk's tools, `deliver_files` among them.
  ;(agent as { info: RuntimeInfo }).info = { ...agent.info, capabilities: { ...agent.info.capabilities, pluginTools: true } }
  ;(agent.processes as { spawn: RuntimeProcesses['spawn'] }).spawn = async options => {
    served.push(options.cwd ?? '')
    return { async write() {}, async resize() {}, async kill() {}, onExit: () => () => {},
      onOutput: said => { const timer = setTimeout(() => said('stdout', Buffer.from('http://127.0.0.1:4321/\n')), 5); return () => clearTimeout(timer) } }
  }
  // Opened again, it reports the folder it was made in, as a real agent does.
  const resume = agent.resumeSession.bind(agent)
  agent.resumeSession = async (id, options) => {
    const live = await resume(id, options), settings = live.settings.bind(live), cwd = agent.minted.get(String(id))
    if (cwd !== undefined) live.settings = () => ({ ...settings(), cwd })
    return live
  }
  host.register(agent)
  let over = false
  const end = async () => { if (!over) { over = true; await host.dispose(); await kernel.dispose() } }
  t.after(end)
  await host.start()
  setForgeEngine(host.forgePlane)
  if (everyPlugin) { setTeamEngine(host.teamPlane); setAgentsEngine(host.consultPlane) }
  t.after(() => { setForgeEngine(null); setTeamEngine(null); setAgentsEngine(null) })
  for (const plugin of builtinPlugins.filter(one => everyPlugin || TOOLS.includes(one.manifest.id))) await kernel.load(plugin)
  await until(() => ['read_file', 'search_text', 'git_status', 'run_tests', 'server_start', 'create_checkpoint'].every(name => kernel.list('tool').some(tool => tool.name === name)))
  // As the app hands it to an agent, `deliver_files` among the tools.
  const gated = new GatedRegistry(new DeliveryRegistry(kernel, () => host.deliveries), () => host.ceilingGate, host.hookApproval)
  const use = (chat: Chat, name: string, args: unknown = {}) => {
    const at = { runtime: runtimeId(chat.runtime), sessionId: sessionId(chat.sessionId) }, turnId = [...host.registry.get(at.runtime, at.sessionId)?.running ?? []].at(-1)
    const tool = gated.list('tool', at).find(one => one.name === name)
    if (!tool) throw new Error(`No tool is called ${name}.`)
    return gated.invokeTool(tool.id, args, { ...at, ...(turnId ? { turnId } : {}) })
  }
  const say = async (chat: Chat, tool: string, args?: unknown) => textOf(await use(chat, tool, args))
  return { ...at, host, kernel, agent, served, use, say,
    asked: () => existsSync(join(base, 'gh.log')) ? readFileSync(join(base, 'gh.log'), 'utf8').trim().split('\n') : [],
    agreed: async (chat, tool, args) => {
      let done = false
      const answer = say(chat, tool, args).finally(() => { done = true })
      while (!done) {
        const record = host.registry.get(runtimeId(chat.runtime), sessionId(chat.sessionId))
        for (const approval of [...record?.approvals.values() ?? []]) {
          const yes = 'options' in approval ? approval.options.find(option => option.intent === 'approve') : undefined
          if (yes) await host.call('approval/respond', { runtime: runtimeId(chat.runtime), sessionId: sessionId(chat.sessionId), approvalId: approval.id, decision: { type: 'option', optionId: yes.id } })
        }
        await new Promise(resolve => setTimeout(resolve, 20))
      }
      return answer
    },
    chat: async cwd => {
      const session = await host.call('session/create', { runtime: agent.info.id, options: { cwd } })
      return { runtime: String(session.runtime), sessionId: String(session.id) }
    },
    again: async change => {
      await end()
      const kept = [...agent.minted]
      if (change) {
        const file = join(stateDir, 'state.json'), state = JSON.parse(await readFile(file, 'utf8'))
        change(state)
        await writeFile(file, JSON.stringify(state))
      }
      const next = await open(t, at, given)
      for (const [id, cwd] of kept) next.agent.minted.set(id, cwd)
      return next
    },
  }
}
