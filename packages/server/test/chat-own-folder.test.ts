import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

import type { HarnessContext } from '@harnessdesk/cordis-host'
import { createLeadJournal, type LeadPermissionContext } from '@harnessdesk/lead'
import { itemId, runtimeId, sessionId } from '@harnessdesk/protocol'

import { openClientDoor } from '../src/client-door.js'
import { leadProjectOf } from '../src/lead/assembly.js'
import { Worktrees } from '../src/worktree.js'
import { allowAssistant, Peer } from './fixtures/door-peer.js'
import { personLooks } from './fixtures/evidence-desk.js'
import { silent, until } from './fixtures/harness.js'
import { fill, git, repository, twoProjects, type Chat, type TwoProjects } from './fixtures/two-projects.js'

/**
 * A chat's tools work in the chat's own project, or they do not work. The project the window shows is never used for
 * a chat that is not in it. The window shows A in each of these unless the test says otherwise.
 */

/** What the reading tools answer with, in one look. A tool that refuses says so in its place. */
const look = async (desk: TwoProjects, chat: Chat) => ({
  read: (await desk.say(chat, 'read_file', { path: 'README.md' })).trim(),
  listed: (await desk.say(chat, 'list_directory')).split('\n').filter(line => /only-in|refused/.test(line)).join(),
  found: (await desk.say(chat, 'search_text', { pattern: 'needle' })).split(':')[0],
  commit: /The \w+ commit of (\S+)|^refused: .*/.exec(await desk.say(chat, 'git_log'))?.at(1) ?? null,
})
const inside = (name: string, commit: string | null = name) => ({ read: `This is ${name}.`, listed: `only-in-${name}.txt`, found: `./only-in-${name}.txt`, commit })

let servers = 0
/** Every tool of the desk that reads answers from this folder; its tests run there and a server starts there. */
async function worksIn(desk: TwoProjects, chat: Chat, folder: string, name = 'acme-b', commit: string | null = name): Promise<void> {
  assert.deepEqual(await look(desk, chat), inside(name, commit))
  assert.match(await desk.say(chat, 'git_status'), commit ? /^## / : /not a git repository/)
  assert.match(await desk.say(chat, 'run_tests'), new RegExp(`^PASS[^]*the tests of ${name}`))
  assert.match(await desk.say(chat, 'server_start', { name: `web-${++servers}`, command: 'node serve.cjs' }), /127\.0\.0\.1:4321/)
  assert.equal(desk.served.at(-1), folder)
}

const NOT_OPEN = "This chat's folder is not open in HarnessDesk. Open it there first."
/** Not one of them runs, and each says the same thing to do about it. */
async function refuses(desk: TwoProjects, chat: Chat, sentence = NOT_OPEN): Promise<void> {
  for (const [tool, args] of [['read_file', { path: 'README.md' }], ['list_directory'], ['search_text', { pattern: 'needle' }], ['git_status'], ['git_log'],
    ['git_push'], ['pr_create', { title: 'Widgets', body: 'What changed.' }], ['pr_comment', { number: 1, body: 'Ready.' }], ['run_tests'],
    ['server_start', { command: 'node serve.cjs' }], ['create_checkpoint']] as const) {
    assert.equal(await desk.agreed(chat, tool, args), `refused: ${sentence}`, tool)
  }
  assert.deepEqual([desk.served, desk.asked()], [[], []])
  assert.equal(desk.host.registry.get(runtimeId(chat.runtime), sessionId(chat.sessionId))?.shellCheckout, null)
}

// ------------------------------------------------------------------ what works where

test('files, search, Git, tests and servers of a chat in B work in B while the window shows A', async t => {
  const desk = await twoProjects(t)
  const chat = await desk.chat(desk.b)
  await worksIn(desk, chat, desk.b)
  // One in A works in A beside it, and the first one is still in B after that.
  await worksIn(desk, await desk.chat(desk.a), desk.a, 'acme-a')
  await worksIn(desk, chat, desk.b)
})

test('a push, a pull request and a comment from a chat in B go to the repository of B', async t => {
  const desk = await twoProjects(t)
  const chat = await desk.chat(desk.b)
  assert.doesNotMatch(await desk.agreed(chat, 'git_push', { set_upstream: true }), /^refused/)
  assert.equal(git(join(desk.base, 'acme-a.git'), 'branch', '--list'), '', 'nothing went to the other one')
  assert.match(git(join(desk.base, 'acme-b.git'), 'branch', '--list'), /work-acme-b/)
  assert.match(await desk.agreed(chat, 'pr_create', { title: 'Widgets', body: 'What changed.' }), /github\.com\/acme\/acme-b\/pull\/1/)
  assert.match(await desk.agreed(chat, 'pr_comment', { number: 1, body: 'Ready.' }), /acme-b/)
  assert.deepEqual(desk.asked().filter(line => line.endsWith('acme-a')), [])
})

// ------------------------------------------------------------------ however it was started

test('a task an assistant gives in B works in B, reading only or not', async t => {
  const desk = await twoProjects(t)
  const directory = await mkdtemp('/tmp/hd-own-'), home = join(directory, 'home')
  await mkdir(home)
  const door = await openClientDoor({ host: desk.host, logger: silent, home, directory, hostVersion: '9.9.9' })
  assert.ok(door)
  const peer = await Peer.open(door.socketPath)
  t.after(async () => { peer.socket.close(); await door.close(); await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) })
  await allowAssistant(desk.host, peer, { start: true })
  const start = async (mode?: 'read'): Promise<Chat> => {
    const answer = await peer.call('brief/start', { brief: 'Say what the README says.', cwd: desk.b, ...(mode ? { mode } : {}) })
    assert.equal(answer.error, undefined, JSON.stringify(answer))
    return { runtime: answer.result.runtime, sessionId: answer.result.sessionId }
  }
  assert.deepEqual(await look(desk, await start('read')), inside('acme-b'))
  await worksIn(desk, await start(), desk.b)
})

test('a chat a phone starts in B works in B', async t => {
  const desk = await twoProjects(t)
  const { id } = await desk.host.call('workspace/session/start', { text: 'Say what the README says.', project: 'acme-b' })
  const [runtime = '', session = ''] = id.split(':')
  await worksIn(desk, { runtime, sessionId: session }, desk.b)
})

test('a chat the Lead starts in B works in B', async t => {
  const desk = await twoProjects(t, { leadEnabled: true })
  const project = leadProjectOf(desk.b)
  const journal = await createLeadJournal({ read: async () => [], append: async () => {} })
  await journal.setPolicy({ version: 1, revision: 1, mode: 'manage', rules: [] })
  await journal.updateBudget({ version: 1, type: 'initialize', logicalGoalId: 'ordinary-delegation', now: Date.now(), caps: { usdMicros: 100000, rounds: 3 }, freshnessMs: 60000 })
  const context = (): LeadPermissionContext => ({ desk: journal.state.policy!, projectPolicy: null, project, approved: null, budget: null, now: Date.now(), policyInterpretation: 'idle' })
  const service = desk.host.createLeadService({ journal, project, prices: {},
    resolveTool: async () => ({ project, runId: null, start: null, stepId: null, context: context() }),
    freezePlan: async proposal => proposal, readEvidence: async () => { throw new Error('unused') },
    createSupervisor: () => ({ live: false, ensure: async () => {}, send: async () => ({ status: 'completed', text: '' }), stop: async () => {}, ownershipWithdrawn() {} }) })
  await service.setEnabled(true)
  await personLooks(desk.host)
  const started = await journal.execute({ id: 'start-1', request: { method: 'lead/chat/start', params: { text: 'Say what the README says.' }, project, runId: null, start: null }, context: context() },
    async parsed => ({ value: await desk.host.call(parsed.method, parsed.params as never), identity: null }))
  assert.equal(started.outcome, 'succeeded', JSON.stringify(started))
  const chat = desk.agent.opened.at(-1)!
  assert.equal(chat.options.cwd, desk.b)
  await worksIn(desk, { runtime: String(desk.agent.info.id), sessionId: String(chat.session.id) }, desk.b)
})

test('a chat started while the window showed B stays in B when the window goes to A', async t => {
  const desk = await twoProjects(t)
  await desk.host.call('workspace/open', { path: desk.b })
  const [chat, quiet] = [await desk.chat(desk.b), await desk.chat(desk.b)]
  await worksIn(desk, chat, desk.b)
  await desk.host.call('workspace/open', { path: desk.a })
  await worksIn(desk, chat, desk.b)
  await worksIn(desk, quiet, desk.b)
})

test('a chat from before a restart works in B when the desk comes back on A', async t => {
  const first = await twoProjects(t)
  const chat = await first.chat(first.b)
  await first.say(chat, 'read_file', { path: 'README.md' })
  const desk = await first.again()
  await desk.host.call('session/resume', { runtime: runtimeId(chat.runtime), sessionId: sessionId(chat.sessionId) })
  await worksIn(desk, chat, desk.b)
})

test('a chat whose agent names another folder after a restart stays in the one the desk has for it', async t => {
  const first = await twoProjects(t)
  const chat = await first.chat(first.b)
  const desk = await first.again()
  desk.agent.minted.set(chat.sessionId, desk.a)
  await desk.host.call('session/resume', { runtime: runtimeId(chat.runtime), sessionId: sessionId(chat.sessionId) })
  assert.deepEqual(await look(desk, chat), inside('acme-b'))
})

// ------------------------------------------------------------------ what B can be

test('a chat in a folder nobody opened is refused, and says what to do', async t => {
  const desk = await twoProjects(t, { openB: false })
  await refuses(desk, await desk.chat(desk.b))
  // Opened, the same chat works at once, with the window back on A.
  const chat = await desk.chat(desk.b)
  await desk.host.call('workspace/open', { path: desk.b })
  await desk.host.call('workspace/open', { path: desk.a })
  await worksIn(desk, chat, desk.b)
})

test('a chat whose project the person closes is refused from then on', async t => {
  const desk = await twoProjects(t)
  const chat = await desk.chat(desk.b)
  assert.deepEqual(await look(desk, chat), inside('acme-b'))
  await desk.host.call('workspace/forget', { path: desk.b })
  await refuses(desk, chat)
})

test('a chat in a project saved before folders were kept is refused until the person opens it once', async t => {
  const first = await twoProjects(t)
  const chat = await first.chat(first.b)
  // The last one is what a version wrote that kept the folder's path and its Git, and not yet which folder it is.
  for (const kept of [[], ['shellIdentity'], ['folderIdentity', 'realPath'], ['shellIdentity', 'realPath']]) {
    const desk = await first.again(state => {
      const entry = state.workspaces.find((one: { path: string }) => one.path === first.b)
      for (const field of ['shellIdentity', 'folderIdentity', 'realPath']) if (!kept.includes(field)) delete entry[field]
    })
    await desk.host.call('session/resume', { runtime: runtimeId(chat.runtime), sessionId: sessionId(chat.sessionId) })
    await refuses(desk, chat, "This chat's project is from an older HarnessDesk. Open it there once first.")
    // As the window opens it: the person chooses the folder.
    await desk.host.call('workspace/open', { path: desk.b, chosen: true })
    await desk.host.call('workspace/open', { path: desk.a })
    await worksIn(desk, chat, desk.b)
    // The next look needs its own desk, on what this one left.
    first.again = desk.again
  }
})

test('a chat in the project the window came back on works at once, also when it was saved without which folder it is', async t => {
  const first = await twoProjects(t)
  const chat = await first.chat(first.a)
  const desk = await first.again(state => { delete state.workspaces.find((one: { path: string }) => one.path === first.a).folderIdentity })
  await desk.host.call('session/resume', { runtime: runtimeId(chat.runtime), sessionId: sessionId(chat.sessionId) })
  await worksIn(desk, chat, desk.a, 'acme-a')
})

test('a chat in a project whose folder was replaced is refused until the person opens the new one', async t => {
  const desk = await twoProjects(t)
  const chat = await desk.chat(desk.b)
  await rename(desk.b, join(desk.base, 'moved-away'))
  await repository(desk.b, 'acme-b')
  await refuses(desk, chat, 'The project checkout changed or is no longer open. Open it again before running shell commands.')
})

test('a chat in a project without Git works there', async t => {
  const desk = await twoProjects(t, { makeB: async ({ base }) => { await fill(join(base, 'plain-b'), 'acme-b'); return join(base, 'plain-b') } })
  await worksIn(desk, await desk.chat(desk.b), desk.b, 'acme-b', null)
})

test('a chat in a project that is a folder below its repository works in that folder, wherever the window is', async t => {
  const desk = await twoProjects(t, { makeB: async ({ base }) => {
    const root = await repository(join(base, 'acme-b'), 'acme-b'), folder = join(root, 'packages', 'inner')
    await fill(folder, 'inner')
    git(root, 'add', '.'); git(root, 'commit', '-qm', 'The second commit of inner')
    return folder
  } })
  const chat = await desk.chat(desk.b)
  await worksIn(desk, chat, desk.b, 'inner')
  await desk.host.call('workspace/open', { path: desk.b })
  await worksIn(desk, chat, desk.b, 'inner')
  await desk.host.call('workspace/open', { path: desk.a })
  assert.doesNotMatch(await desk.agreed(chat, 'git_push', { set_upstream: true }), /^refused/)
  assert.match(git(join(desk.base, 'acme-b.git'), 'branch', '--list'), /work-acme-b/)
  assert.equal(git(join(desk.base, 'acme-a.git'), 'branch', '--list'), '')
})

test('a chat in a folder below its project works in the project', async t => {
  const desk = await twoProjects(t)
  await mkdir(join(desk.b, 'src'))
  const chat = await desk.chat(join(desk.b, 'src'))
  assert.deepEqual(await look(desk, chat), inside('acme-b'))
  assert.match(await desk.say(chat, 'run_tests'), /the tests of acme-b/)
})

/** A worktree of A with files of its own. */
const worktreeOf = async (a: string, path: string, name: string): Promise<string> => {
  await mkdir(dirname(path), { recursive: true })
  git(a, 'worktree', 'add', '-q', '-b', `branch-of-${name}`, path)
  for (const old of ['README.md', 'only-in-acme-a.txt', 'package.json', 'where.cjs']) await rm(join(path, old))
  await fill(path, name)
  git(path, 'add', '.'); git(path, 'commit', '-qam', `The second commit of ${name}`)
  return path
}

test('a chat in a worktree of A stays in the worktree while the window shows A', async t => {
  for (const kind of ['one the person opened', 'one this desk made', 'one inside the project']) {
    const desk = await twoProjects(t, { makeB: async ({ base, a }) => kind === 'one this desk made' ? a : worktreeOf(a, join(kind === 'one inside the project' ? a : base, '.trees', 'side'), 'side'),
      openB: kind === 'one the person opened' })
    let folder = desk.b
    if (kind === 'one this desk made') {
      const made = await new Worktrees(desk.stateDir).create(desk.a, { name: 'side' })
      git(desk.a, 'worktree', 'remove', '--force', made.path)
      git(desk.a, 'branch', '-D', made.branch!)
      folder = await worktreeOf(desk.a, made.path, 'side')
    }
    const chat = await desk.chat(folder)
    await worksIn(desk, chat, folder, 'side')
    assert.match(await desk.say(chat, 'git_status'), /^## branch-of-side/, kind)
  }
})

test('a worktree nobody opened, outside the project, is refused and does not become the main checkout', async t => {
  const desk = await twoProjects(t, { openB: false, makeB: async ({ base, a }) => worktreeOf(a, join(base, 'elsewhere'), 'side') })
  await refuses(desk, await desk.chat(desk.b))
})

test('a chat in a repository inside an opened folder without Git works in that repository', async t => {
  const desk = await twoProjects(t, { makeB: async ({ base }) => {
    const folder = join(base, 'many')
    await mkdir(folder)
    await repository(join(folder, 'one'), 'acme-b')
    await repository(join(folder, 'two'), 'two')
    return folder
  } })
  await worksIn(desk, await desk.chat(join(desk.b, 'one')), join(desk.b, 'one'))
  await worksIn(desk, await desk.chat(join(desk.b, 'two')), join(desk.b, 'two'), 'two')
})

test('a chat in a repository linked into a project, and in a worktree of one, works there', async t => {
  const desk = await twoProjects(t, { makeB: async ({ base }) => {
    await repository(join(base, 'beside'), 'acme-b')
    await fill(join(base, 'hub'), 'hub')
    return join(base, 'hub')
  } })
  const beside = join(desk.base, 'beside')
  const chat = await desk.chat(beside)
  await refuses(desk, chat)
  await desk.host.call('workspace/repositories/set', { root: desk.b, paths: [beside] })
  await worksIn(desk, chat, beside)
  const made = await new Worktrees(desk.stateDir).create(beside, { name: 'side' })
  assert.deepEqual(await look(desk, await desk.chat(made.path)), inside('acme-b'))
  assert.match(await desk.say(await desk.chat(made.path), 'git_status'), new RegExp(`^## ${made.branch}`))
  // Taken out of the project, it is a folder nobody opened.
  await desk.host.call('workspace/repositories/set', { root: desk.b, paths: [] })
  assert.equal(await desk.say(chat, 'read_file', { path: 'README.md' }), `refused: ${NOT_OPEN}`)
})

test('a helper works where the chat that started it does, also before it is reported', async t => {
  const desk = await twoProjects(t)
  const chat = await desk.chat(desk.b), at = { runtime: runtimeId(chat.runtime), sessionId: sessionId(chat.sessionId) }
  const helper = { ...chat, sessionId: 'its-helper' }, early = { ...chat, sessionId: 'not-reported-yet' }
  // The desk gives a helper no browser of its own and refuses its call for that. Where it would work is what is asked here.
  desk.kernel.setBrowserResolver(() => 'default')
  const read = desk.kernel.list('tool').find(tool => tool.name === 'read_file')!
  const readme = (who: Chat) => desk.kernel.invokeTool(read.id, { path: 'README.md' }, { runtime: runtimeId(who.runtime), sessionId: sessionId(who.sessionId) })
  const said = (name: string) => ({ ok: true, content: [{ type: 'text', text: `This is ${name}.\n` }] })
  desk.agent.onSend = session => { desk.agent.emit({ type: 'item/completed', sessionId: session.id, turnId: [...desk.host.registry.get(at.runtime, session.id)!.running].at(-1)! as never,
    item: { id: itemId('spawn'), type: 'subagent', action: 'spawn', status: 'completed', members: [{ sessionId: helper.sessionId }] } }) }
  await desk.host.call('turn/send', { ...at, input: [{ type: 'text', text: 'Start a helper' }] })
  desk.agent.onSend = null
  assert.deepEqual(await readme(helper), said('acme-b'))
  // There is only one chat, so a helper nobody has reported is from that one.
  assert.deepEqual(await readme(early), said('acme-b'))
  await desk.chat(desk.a)
  const unplaced = await readme(early)
  assert.match(unplaced.ok ? '' : unplaced.error, /cannot tell yet which chat/)
  assert.deepEqual(await readme(helper), said('acme-b'))
})

test('a folder whose Git leads to a repository outside the opened project is refused', async t => {
  const desk = await twoProjects(t, { openB: false })
  // A worktree of B, which nobody opened, put inside A.
  const visitor = join(desk.a, 'visitor')
  git(desk.b, 'worktree', 'add', '-q', '-b', 'visiting', visitor)
  await refuses(desk, await desk.chat(visitor))
})

test('a chat started without a folder works in the folder the desk made for it', async t => {
  const desk = await twoProjects(t)
  const session = await desk.host.call('session/create', { runtime: desk.agent.info.id, options: {} as never })
  await writeFile(join(session.cwd, 'README.md'), 'This is a chat of its own.\n')
  const chat = { runtime: String(session.runtime), sessionId: String(session.id) }
  assert.equal(await desk.say(chat, 'read_file', { path: 'README.md' }), 'This is a chat of its own.\n')
  assert.match(await desk.say(chat, 'git_status'), /not a git repository/)
})

test('a call that belongs to no chat works in the project the window shows', async t => {
  const desk = await twoProjects(t)
  const read = desk.kernel.list('tool').find(tool => tool.name === 'read_file')!
  assert.deepEqual(await desk.kernel.invokeTool(read.id, { path: 'README.md' }, {}), { ok: true, content: [{ type: 'text', text: 'This is acme-a.\n' }] })
  await desk.host.call('workspace/open', { path: desk.b })
  assert.deepEqual(await desk.kernel.invokeTool(read.id, { path: 'README.md' }, {}), { ok: true, content: [{ type: 'text', text: 'This is acme-b.\n' }] })
})

// ------------------------------------------------------------------ the window moves meanwhile

/** A tool that reads, waits to be let go, and reads again. */
async function slow(desk: TwoProjects) {
  let entered = () => {}, go = () => {}
  await desk.kernel.load({ manifest: { id: 'slow', name: 'Slow', permissions: { shell: true, workspace: { read: true, write: false } } }, plugin: {
    name: 'slow', inject: ['tools', 'fs', 'shell'], apply(ctx: HarnessContext) {
      const here = async () => [(await ctx.fs.read('README.md')).trim(), (await ctx.shell.run('git', ['log', '-1', '--format=%s'])).stdout.trim()].join(' ')
      ctx.tools.register({ name: 'slow_edit', description: '', inputSchema: { type: 'object' }, execute: async () => {
        const before = await here()
        await new Promise<void>(resolve => { go = resolve; entered() })
        return `${before} | ${await here()}`
      } })
    } } })
  await until(() => desk.kernel.list('tool').some(tool => tool.name === 'slow_edit'))
  return { run: (chat: Chat) => { const waiting = new Promise<void>(resolve => { entered = resolve }); return { waiting, answer: desk.say(chat, 'slow_edit') } }, go: () => go() }
}

test('a call under way stays in the chat’s project while the window goes back and forth', async t => {
  const desk = await twoProjects(t)
  const tool = await slow(desk)
  for (const [folder, name] of [[desk.b, 'acme-b'], [desk.a, 'acme-a']] as const) {
    const chat = await desk.chat(folder)
    for (const shown of [desk.a, desk.b]) {
      await desk.host.call('workspace/open', { path: shown })
      const call = tool.run(chat)
      await call.waiting
      await desk.host.call('workspace/open', { path: shown === desk.a ? desk.b : desk.a })
      tool.go()
      assert.equal(await call.answer, `This is ${name}. The first commit of ${name} | This is ${name}. The first commit of ${name}`)
    }
  }
})

test('a push waits for the person while the window moves, and still goes to the chat’s repository', async t => {
  const desk = await twoProjects(t)
  const chat = await desk.chat(desk.b)
  const push = desk.say(chat, 'git_push', { set_upstream: true })
  const approvals = () => [...desk.host.registry.get(runtimeId(chat.runtime), sessionId(chat.sessionId))?.approvals.values() ?? []]
  await until(() => approvals().length > 0)
  await desk.host.call('workspace/open', { path: desk.b })
  await desk.host.call('workspace/open', { path: desk.a })
  const [approval] = approvals()
  assert.ok(approval && 'options' in approval)
  await desk.host.call('approval/respond', { runtime: runtimeId(chat.runtime), sessionId: sessionId(chat.sessionId), approvalId: approval.id, decision: { type: 'option', optionId: approval.options.find(option => option.intent === 'approve')!.id } })
  assert.doesNotMatch(await push, /^refused/)
  assert.match(git(join(desk.base, 'acme-b.git'), 'branch', '--list'), /work-acme-b/)
  assert.equal(git(join(desk.base, 'acme-a.git'), 'branch', '--list'), '')
})

// ------------------------------------------------------------------ what runs beside a tool

/** A plugin whose hook and command say where they work. */
async function onlooker(desk: TwoProjects) {
  const saw: string[] = []
  await desk.kernel.load({ manifest: { id: 'onlooker', name: 'Onlooker', permissions: { shell: true, workspace: { read: true, write: false } } }, plugin: {
    name: 'onlooker', inject: ['hooks', 'commands', 'fs', 'shell'], apply(ctx: HarnessContext) {
      const here = async (what: string) => { saw.push(`${what}: ${(await ctx.fs.read('README.md')).trim()} ${(await ctx.shell.run('git', ['log', '-1', '--format=%s'])).stdout.trim()}`) }
      ctx.hooks.register({ event: 'preToolUse', match: ['git_status'], handle: () => here('before') })
      ctx.hooks.register({ event: 'postToolUse', match: ['git_status'], handle: () => here('after') })
      ctx.commands.register({ name: 'where', description: 'Says where it works.', run: () => here('command') })
    } } })
  await until(() => desk.kernel.list('command').some(command => command.name === 'where') && desk.kernel.list('hook').length >= 2)
  return saw
}

test('hooks before and after a tool, and a command given in the chat, work where the chat does', async t => {
  const desk = await twoProjects(t)
  const saw = await onlooker(desk)
  for (const [folder, name] of [[desk.b, 'acme-b'], [desk.a, 'acme-a']] as const) {
    const chat = await desk.chat(folder), at = { runtime: runtimeId(chat.runtime), sessionId: sessionId(chat.sessionId) }
    await desk.say(chat, 'git_status')
    await until(() => saw.length === 2)
    assert.deepEqual(await desk.host.call('command/run', { name: 'where', argument: '', ...at }), { handled: true })
    assert.deepEqual(saw.splice(0), ['before', 'after', 'command'].map(what => `${what}: This is ${name}. The first commit of ${name}`))
  }
  // One given in no chat works in the project the window shows.
  assert.deepEqual(await desk.host.call('command/run', { name: 'where', argument: '' }), { handled: true })
  assert.deepEqual(saw.splice(0), ['command: This is acme-a. The first commit of acme-a'])
})

test('a command in a chat whose folder is not open is told so when it asks for the folder, and one nobody has is still the agent’s own', async t => {
  const desk = await twoProjects(t, { openB: false })
  const saw = await onlooker(desk)
  const chat = await desk.chat(desk.b), at = { runtime: runtimeId(chat.runtime), sessionId: sessionId(chat.sessionId) }
  await assert.rejects(desk.host.call('command/run', { name: 'where', argument: '', ...at }), { message: `/where failed: ${NOT_OPEN}` })
  assert.deepEqual(await desk.host.call('command/run', { name: 'compact', argument: '', ...at }), { handled: false })
  assert.deepEqual(saw, [])
})

test('the checkpoint taken before a change is one of the chat’s project', async t => {
  const desk = await twoProjects(t)
  const tool = await slow(desk)
  const chat = await desk.chat(desk.b)
  await writeFile(join(desk.b, 'README.md'), 'Changed, and not committed.\n')
  const call = tool.run(chat)
  await call.waiting
  tool.go()
  await call.answer
  const [sha = ''] = (await desk.say(chat, 'list_checkpoints')).split(' ')
  assert.equal(git(desk.b, 'show', `${sha}:README.md`), 'Changed, and not committed.')
  assert.throws(() => git(desk.a, 'cat-file', '-t', sha))
})
