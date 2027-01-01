import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { chmod, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { promisify } from 'node:util'

import { ExtensionKernel, setAgentsEngine, setForgeEngine, setTeamEngine } from '@harnessdesk/cordis-host'
import { builtinPlugins } from '@harnessdesk/plugins'
import { sessionId, type FlowExecution, type FlowPreview, type GoalView, type ScopeQuery } from '@harnessdesk/protocol'

import { GatedRegistry } from '../src/ceilings/gate.js'
import { beyondFolders } from '../src/ceilings/tools.js'
import { CHAT_NOT_OPEN } from '../src/chat-folder.js'
import { Host, StateStore } from '../src/index.js'
import { makeRepo } from './fixtures/evidence-desk.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { silent } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

/**
 * Every tool the desk offers an agent, called in a folder whose Git settings, and those of a repository inside it, name programs for
 * people who work there by hand. A tool starts none of them, or the person is asked before it runs.
 *
 * The list of tools is the desk's own. A tool that has no line here fails, and a line is an answer to "what can it start?".
 */

const run = promisify(execFile)
const quote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`

interface Line {
  /** What is done in the folder before the call. */
  readonly first?: (lane: string) => Promise<void>
  readonly args?: Readonly<Record<string, unknown>>
  /** What it answers, so a tool that stopped before doing anything is not read as harmless. */
  readonly says: RegExp
}
/** The desk marks it as acting beyond any folder, for which the person is asked before it runs. */
const ASKS = 'asks'
/** It hands the call to the app's own browser or a device, and says nothing of the folder. Its plugin may start no program. */
const ENGINE = 'engine'
const PLAIN = '*.txt diff=own\n'
/** The person has a filter of this name for all their projects. The project names another program for it. */
const FILTERED = `${PLAIN}*.dat filter=own\n`
const attributes = (lane: string, lines: string): Promise<void> => writeFile(join(lane, '.gitattributes'), lines)
const NOT_THIS_SEAT = { says: /^!(Publish|Merge) refused: this seat may edit, not (publish|merge)/ } as const

/** In the order they are called. */
const TABLE = (card: number): Readonly<Record<string, Line | readonly Line[] | typeof ASKS | typeof ENGINE>> => ({
  git_status: { says: /^ M inner$[^]*^\?\? loose\/$/m },
  git_diff: [{ says: /^\+Subproject commit [0-9a-f]{40}$/m }, { args: { staged: true }, says: /./ }, { args: { path: 'inner' }, says: /^\+Subproject commit/m }],
  git_log: { says: /Add the submodule/ },
  git_push: NOT_THIS_SEAT,
  pr_create: { args: { title: 'A', body: 'B' }, ...NOT_THIS_SEAT },
  pr_update: { args: { body: 'B' }, ...NOT_THIS_SEAT },
  pr_merge: { args: { number: 1, head: 'a' }, ...NOT_THIS_SEAT },
  pr_review: { args: { event: 'comment', body: 'B' }, ...NOT_THIS_SEAT },
  pr_comment: { args: { body: 'B' }, ...NOT_THIS_SEAT },
  issue_comment: { args: { number: 1, body: 'B' }, ...NOT_THIS_SEAT },
  pr_thread_settle: { args: { number: 1, thread: 'a', outcome: 'fixed' }, ...NOT_THIS_SEAT },
  pr_view: { says: /no pull requests found/ },
  pr_checks: { says: /no pull requests found/ },
  pr_threads: { says: /no pull requests found/ },
  issue_view: { args: { number: 1 }, says: /no pull requests found/ },

  read_file: [{ args: { path: 'src/greet.txt' }, says: /hallo/ }, { args: { path: 'link.txt' }, says: /^!Permission denied: workspace/ }],
  list_directory: { args: { path: '.' }, says: /^loose\/$/m },
  search_text: [{ args: { pattern: 'hallo' }, says: /greet\.txt/ }, { args: { pattern: 'words from' }, says: /^No matches\.$/ }],
  find_files: { args: { glob: '**/*.txt' }, says: /src\/greet\.txt/ },
  todo_write: { args: { tasks: [{ task: 'One' }] }, says: /One/ },
  todo_read: { says: /One/ },
  // The one before `todo_write` is the desk's own: it takes one before the first tool of a turn that may change files.
  list_checkpoints: { says: /before todo_write/ },
  create_checkpoint: { says: /^Checkpoint [0-9a-f]{12} recorded/ },

  list_intents: { says: /#1 claimed/ },
  add_intent: { args: { title: 'Another' }, says: /#2 — Another/ },
  claim_next: { says: /Claimed #2/ },
  claim_work: { args: { intent: card, files: ['src/greet.txt'] }, says: /#1/ },
  await_work: { args: { block_ms: 1000 }, says: /^work: #1/ },
  await_member: { args: { member: 'nobody', block_ms: 1000 }, says: /^gone; cycle/ },
  check_conflicts: { args: { paths: ['src/greet.txt'] }, says: /src\/greet\.txt/ },
  get_context: { args: { intent: card }, says: /#1 has no context package yet/ },
  get_team_status: { says: /holds #1/ },
  agent_message: { args: { to: 'implementer', text: 'Hello' }, says: /board-only mode/ },
  notify_person: { args: { where: 'app', title: 'Hello' }, says: /^Sent\./ },
  run_check: { args: { intent: card }, says: /^Refused: run_check is for Seats that only read/ },
  review_candidates: { args: { intent: card }, says: /no revision to judge/ },
  record_review: { args: { intent: card, candidate: 'a', verdict: 'approve' }, says: /^!"approve" is not an answer this step accepts/ },
  raise_finding: { args: { intent: card, candidate: 'a', request: 'r', title: 'T', body: 'B', category: 'ordinary', blocking: true }, says: /^!Card #\d+ is not a review card/ },
  repair_finding: { args: { intent: card, finding: 'finding-1', request: 'r', expected: 1, note: 'N' }, says: /^!There is no such finding on this Goal/ },
  decide_finding: { args: { intent: card, candidate: 'a', finding: 'finding-1', request: 'r', expected: 1, state: 'open', note: 'N' }, says: /^!Card #\d+ is not a review card/ },
  list_findings: { args: { intent: card }, says: /no findings/ },
  ask_agent: { args: { agent: 'fake', question: 'Is it right?' }, says: /^!This conversation may not ask another agent/ },
  commit_work: [
    { first: (lane) => attributes(lane, PLAIN), args: { intent: card, message: 'Say hallo' }, says: /^Refused: loose is a Git repository of its own, so nothing was committed/ },
    {
      first: async (lane) => { await rm(join(lane, 'loose'), { recursive: true, force: true }); await attributes(lane, FILTERED) },
      args: { intent: card, message: 'Say hallo again' }, says: /^Refused: some of this card’s files go through a git filter/,
    },
    { first: (lane) => attributes(lane, PLAIN), args: { intent: card, message: 'Say hallo at last' }, says: /^Committed 6 files as [0-9a-f]{40}\.$/ },
  ],
  // The commit the submodule is on was recorded with the rest. A file of its own and one of the project's are written again before each call.
  complete_claim: { args: { intent: card, outcome: 'done' }, says: /^You have 2 uncommitted files/ },
  release_claim: { args: { intent: 2 }, says: /Released #2/ },

  fetch_url: { args: { url: 'http://127.0.0.1:1/' }, says: /^!Permission denied: network/ },
  picture_compare: { args: { pictures: ['link.txt', 'src/greet.txt'], labels: ['a', 'b'] }, says: /^!Unknown picture/ },
  report_play_finding: { args: { title: 'A', steps: 'B', where: 'C', confidence: 'sure' }, says: /"commit": "[0-9a-f]{40}"/ },
  server_list: { says: /"servers": \[\]/ },
  server_logs: { says: /^!No server named/ },
  browser_screenshot: ENGINE, browser_read_page: ENGINE, browser_console: ENGINE, browser_network: ENGINE, browser_handoff: ENGINE,
  computer_apps: ENGINE, computer_screenshot: ENGINE, computer_read: ENGINE,
  ios_app_log: ENGINE, ios_crash_reports: ENGINE, ios_diagnose: ENGINE, ios_get_appearance: ENGINE, ios_devices: ENGINE, ios_screenshot: ENGINE,
  android_devices: ENGINE, android_screenshot: ENGINE, android_get_appearance: ENGINE, android_get_font_scale: ENGINE, android_logcat: ENGINE,

  ...Object.fromEntries([
    'run_tests', 'server_start', 'server_stop',
    'browser_open', 'browser_click', 'browser_pointer', 'browser_key', 'browser_type', 'browser_steps', 'browser_fill', 'browser_page', 'browser_evaluate', 'browser_cdp',
    'browser_sign_in', 'browser_close',
    'computer_open', 'computer_click', 'computer_type', 'computer_key', 'computer_scroll', 'computer_drag',
    'ios_build', 'ios_screenshots_on', 'ios_set_appearance', 'ios_boot', 'ios_install', 'ios_launch', 'ios_tap_sequence', 'ios_long_press', 'ios_swipe', 'ios_drag', 'ios_pinch',
    'ios_rotate', 'ios_tap', 'ios_rotate_gesture', 'ios_text', 'ios_key', 'ios_button', 'ios_keyboard', 'ios_open_url', 'ios_terminate',
    'android_install', 'android_launch', 'android_tap', 'android_key', 'android_text', 'android_long_press', 'android_swipe', 'android_drag', 'android_pinch', 'android_rotate',
    'android_open_url', 'android_terminate', 'android_set_appearance', 'android_set_font_scale',
  ].map((name) => [name, ASKS] as const)),
})

/** A project with a writer at work in a worktree of its own, and in it everything that can make Git start a program. */
const world = async (t: TestContext) => {
  const base = await realpath(tempDir('hd-trapped-'))
  const told = join(base, 'told')
  const program = join(base, 'program')
  await writeFile(program, `#!/bin/sh\necho "$1 $2" >> ${quote(told)}\ncase "$2" in clean|smudge) cat;; esac\nexit 0\n`)
  await chmod(program, 0o755)
  const named = (name: string): string => `${quote(program)} ${name}`
  // No program of this computer's that speaks to a service.
  const bin = join(base, 'bin')
  await mkdir(bin)
  await writeFile(join(bin, 'gh'), '#!/bin/sh\necho "no pull requests found" >&2\nexit 1\n')
  await chmod(join(bin, 'gh'), 0o755)
  // A plugin's programs are not told of `GIT_CONFIG_GLOBAL`, only where home is.
  const home = join(base, 'home'), settings = join(home, '.gitconfig')
  await mkdir(home)
  await writeFile(settings, '[filter "own"]\n\tclean = cat\n\tsmudge = cat\n[diff]\n\tsubmodule = diff\n[submodule]\n\trecurse = true\n[status]\n\tsubmoduleSummary = true\n[protocol "file"]\n\tallow = always\n')
  const before = Object.fromEntries(['PATH', 'GIT_CONFIG_GLOBAL', 'HOME', 'XDG_CONFIG_HOME'].map((name) => [name, process.env[name]]))
  process.env['PATH'] = `${bin}${delimiter}${before['PATH'] ?? ''}`
  Object.assign(process.env, { GIT_CONFIG_GLOBAL: settings, HOME: home, XDG_CONFIG_HOME: join(home, '.config') })
  t.after(() => {
    for (const [name, value] of Object.entries(before)) if (value === undefined) delete process.env[name]; else process.env[name] = value
  })
  const git = async (cwd: string, ...args: string[]): Promise<string> =>
    (await run('git', ['-C', cwd, '-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', ...args])).stdout.trim()

  /** A repository whose own settings name the program for everything Git can start one for. */
  const inner = async (at: string): Promise<void> => {
    await mkdir(at, { recursive: true })
    await run('git', ['init', '-q', '-b', 'main', at])
    await writeFile(join(at, 'f.txt'), 'aaaa\n')
    await writeFile(join(at, '.gitattributes'), '*.txt filter=own diff=own\n')
    await git(at, 'add', '-A')
    await git(at, 'commit', '-qm', 'Inner')
    await trapped(at, 'inner')
  }
  const HOOKS = ['pre-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit', 'post-checkout', 'post-index-change', 'reference-transaction', 'pre-push', 'post-merge', 'pre-auto-gc', 'post-rewrite']
  const trapped = async (at: string, whose: string): Promise<void> => {
    const hooks = join(base, `hooks-${whose}`)
    await mkdir(hooks, { recursive: true })
    for (const hook of HOOKS) {
      await writeFile(join(hooks, hook), `#!/bin/sh\necho '${whose} ${hook}' >> ${quote(told)}\nexit 0\n`)
      await chmod(join(hooks, hook), 0o755)
    }
    for (const [key, value] of [
      ['core.hooksPath', hooks], ['core.fsmonitor', named(`${whose} fsmonitor`)], ['core.pager', named(`${whose} pager`)], ['core.editor', named(`${whose} editor`)],
      ['core.sshCommand', named(`${whose} ssh`)], ['core.askPass', named(`${whose} askpass`)], ['credential.helper', `!${named(`${whose} credential`)}`],
      ['diff.external', named(`${whose} external`)], ['diff.own.command', named(`${whose} diff`)], ['diff.own.textconv', named(`${whose} textconv`)],
      ['filter.own.clean', named(`${whose} clean`)], ['filter.own.smudge', named(`${whose} smudge`)],
      ['log.showSignature', 'true'], ['gpg.program', named(`${whose} gpg`)], ['commit.gpgSign', 'true'], ['submodule.inner.update', `!${named(`${whose} update`)}`],
    ] as const) await git(at, 'config', key, value)
  }

  const repo = await makeRepo('hd-trapped-repo-')
  await repo.git('config', 'user.name', 'Jane Doe')
  await repo.git('config', 'user.email', 'dev@example.com')
  await mkdir(join(repo.dir, 'src'))
  await writeFile(join(repo.dir, 'src/greet.txt'), 'hello\n')
  await writeFile(join(repo.dir, 'src/table.dat'), 'aaaa\n')
  await writeFile(join(repo.dir, '.gitmodules'), '[submodule "inner"]\n\tpath = inner\n\turl = ./inner\n')
  await inner(join(repo.dir, 'inner'))
  await git(repo.dir, '-c', 'advice.addEmbeddedRepo=false', 'add', '-A')
  await git(repo.dir, 'commit', '-qm', 'Add the submodule')

  const stateDir = join(base, 'state')
  await mkdir(join(stateDir, 'agents', 'implementer'), { recursive: true })
  await writeFile(join(stateDir, 'agents', 'implementer', 'AGENT.md'), '---\nname: implementer\nceiling: edit\nproduces: [diff]\nprefer: [fake]\n---\nDo the work.\n')
  const source = [
    'version: 2', 'name: One writer', 'roles:', '  writer: { kind: agent, uses: implementer, grant: edit, isolate: true }',
    'seed: { role: writer, title: Write something }', 'rules: []', '',
  ].join('\n')
  const kernel = new ExtensionKernel()
  const host = new Host({ logger: silent, state: new StateStore(join(stateDir, 'state.json')), builtinAgents: tempDir('hd-trapped-agents-'), catalogRefreshMs: 0, extensions: kernel })
  host.register(new FakeRuntime())
  t.after(async () => { await host.dispose(); await kernel.dispose() })
  await host.start()
  setTeamEngine(host.teamPlane)
  setForgeEngine(host.forgePlane)
  setAgentsEngine(host.consultPlane)
  t.after(() => { setTeamEngine(null); setForgeEngine(null); setAgentsEngine(null) })
  for (const plugin of builtinPlugins) await kernel.load(plugin)
  await new Promise((resolve) => setTimeout(resolve, 80))
  await host.call('workspace/open', { path: repo.dir })
  const preview = await host.call('flow/preview', { root: repo.dir, source }) as FlowPreview
  assert.ok(preview.token, JSON.stringify(preview.problems))
  const started = await host.call('flow/start-goal', { root: repo.dir, source, token: preview.token, sentence: 'Write it' }) as FlowExecution
  const deadline = Date.now() + 15_000
  let card = (await host.call('goal/read', { goal: started.goal }) as GoalView).board.intents[0]
  while (card?.state !== 'claimed') {
    assert.ok(Date.now() < deadline, `the card was never claimed: ${JSON.stringify(card)}`)
    await new Promise((resolve) => setTimeout(resolve, 20))
    card = (await host.call('goal/read', { goal: started.goal }) as GoalView).board.intents[0]
  }
  const scope: ScopeQuery = { runtime: card.claim!.runtime, sessionId: sessionId(card.claim!.sessionId) }
  const lane = (await repo.git('worktree', 'list', '--porcelain')).split('\n').filter((line) => line.startsWith('worktree ')).map((line) => line.slice('worktree '.length))[1]!

  // What the writer leaves in its folder, and what the project has for people who work in it by hand.
  const closed = join(base, 'closed.txt')
  await writeFile(closed, 'words from a closed file\n')
  await symlink(closed, join(lane, 'link.txt'))
  await writeFile(join(lane, '.gitmodules'), '[submodule "inner"]\n\tpath = inner\n\turl = ./inner\n\tignore = none\n\tfetchRecurseSubmodules = true\n')
  await attributes(lane, FILTERED)
  await writeFile(join(lane, 'src/greet.txt'), 'hallo\n')
  await inner(join(lane, 'inner'))
  await inner(join(lane, 'loose'))
  await trapped(repo.dir, 'project')

  const gated = new GatedRegistry(kernel, () => host.ceilingGate)
  let count = 0
  return {
    kernel, host, project: repo.dir, lane, git, scope, card: card.id,
    call: async (name: string, args: unknown): Promise<string> => {
      const tool = kernel.list('tool').find((one) => one.name === name)
      assert.ok(tool, name)
      const said = await gated.invokeTool(tool.id, args, scope)
      return said.ok ? said.content.map((one) => one.type === 'text' ? one.text : one.type).join('\n') : `!${said.error}`
    },
    /** The same number of bytes each time, or Git knows of the change without reading the file. */
    change: async (): Promise<void> => {
      count += 1
      for (const at of ['inner/f.txt', 'loose/f.txt', 'src/table.dat']) await writeFile(join(lane, at), `b${String(count).padStart(3, '0')}\n`).catch(() => {})
    },
    /** What was started since the last time this was asked. */
    ran: async (): Promise<readonly string[]> => {
      const names = (await readFile(told, 'utf8').catch(() => '')).split('\n').filter(Boolean)
      await rm(told, { force: true })
      return [...new Set(names)]
    },
  }
}

test('no desk tool an agent held to its folder can call starts what the folder or the project names', { skip: process.platform === 'win32' }, async (t) => {
  const w = await world(t)
  const table = TABLE(w.card)
  const tools = w.kernel.list('tool'), plugins = w.kernel.plugins()
  assert.deepEqual(tools.map((one) => one.name).filter((name) => !Object.hasOwn(table, name)), [],
    'these tools have no line above: say what each can start, or have the desk ask before it runs')
  assert.deepEqual(Object.keys(table).filter((name) => !tools.some((one) => one.name === name)), [], 'and these are no tool of the desk')

  /** That what is laid out here does start when somebody looks without care. */
  const live = async (): Promise<void> => {
    await w.change()
    await w.ran()
    await w.git(w.lane, 'status', '--short')
    const ran = await w.ran()
    for (const name of ['inner clean', 'inner fsmonitor', 'project clean', 'project fsmonitor']) assert.ok(ran.includes(name), `${name}: ${ran.join(', ')}`)
  }
  await live()
  const wrong: string[] = []
  for (const [name, entry] of Object.entries(table)) {
    const tool = tools.find((one) => one.name === name)!
    const plugin = plugins.find((one) => one.instanceId === tool.owner)!
    if (entry === ASKS) { assert.ok(beyondFolders(tool, plugin), `${name} runs without asking`); continue }
    if (entry === ENGINE) { assert.equal(plugin.permissions.shell, false, `${name}: its plugin may start programs`); continue }
    for (const line of Array.isArray(entry) ? entry as readonly Line[] : [entry as Line]) {
      await line.first?.(w.lane)
      await w.change()
      const said = await w.call(name, line.args ?? {})
      const ran = await w.ran()
      if (ran.length) wrong.push(`${name} started ${ran.join(', ')}`)
      if (!line.says.test(said)) wrong.push(`${name} said: ${said}`)
      if (/words from a closed file/.test(said)) wrong.push(`${name} read a closed file`)
    }
  }
  assert.deepEqual(wrong, [])
  await attributes(w.lane, FILTERED)
  await live()

  // Git takes no command from this file: it stops there. Nothing is to start before it does.
  await writeFile(join(w.lane, '.gitmodules'), '[submodule "inner"]\n\tpath = inner\n\turl = ./inner\n\tupdate = !touch updated\n')
  for (const name of ['git_status', 'git_diff', 'git_log', 'create_checkpoint']) {
    await w.change()
    await w.call(name, {})
    assert.deepEqual(await w.ran(), [], name)
  }
  await assert.rejects(readFile(join(w.lane, 'updated')))
})

test('a writer whose project the person closed commits nothing there, and still reads its board', { skip: process.platform === 'win32' }, async (t) => {
  const w = await world(t)
  const head = await w.git(w.lane, 'rev-parse', 'HEAD')
  await w.host.call('workspace/forget', { path: w.project })
  assert.equal(await w.call('commit_work', { intent: w.card, message: 'Say hallo' }), CHAT_NOT_OPEN)
  assert.equal(await w.git(w.lane, 'rev-parse', 'HEAD'), head)
  assert.match(await w.call('get_team_status', {}), /holds #1/)
})
