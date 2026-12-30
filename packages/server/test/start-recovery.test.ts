import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { access, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { sessionKey, type FailedStart, type Session } from '@harnessdesk/protocol'

import { claimFailedStart, listFailedStarts, saveFailedStart, sendFailedStart } from '../src/failed-starts.js'
import { Host } from '../src/host.js'
import { Logger } from '../src/log.js'
import { SessionIndex } from '../src/session-index.js'
import { SessionWorktrees } from '../src/session-worktrees.js'
import { StateStore } from '../src/state.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { RealTerminals, TASK, until } from './fixtures/tidy-desk.js'

// On macOS /usr/bin/git launches the developer-tool shim for every probe.
if (process.platform === 'darwin') {
  const binary = execFileSync('xcrun', ['--find', 'git'], { encoding: 'utf8' }).trim()
  process.env.PATH = `${dirname(binary)}${delimiter}${process.env.PATH ?? ''}`
}
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], {
  encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'Jane Doe', GIT_AUTHOR_EMAIL: 'dev@example.com',
    GIT_COMMITTER_NAME: 'Jane Doe', GIT_COMMITTER_EMAIL: 'dev@example.com' },
}).trim()
const exists = (path: string) => access(path).then(() => true, () => false)
const WORDS = [{ type: 'text' as const, text: 'Fix the parser' }]

async function desk(t: TestContext, runtime = new FakeRuntime()) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'hd-start-recovery-')))
  const repo = join(root, 'repo'), home = join(root, 'home')
  execFileSync('git', ['init', '-q', '-b', 'main', repo])
  await writeFile(join(repo, 'tracked.txt'), 'original\n')
  await writeFile(join(repo, '.gitignore'), '.env\n')
  git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'Synthetic initial commit')
  const host = new Host({ state: new StateStore(join(home, 'state.json')), builtinAgents: join(home, 'agents'),
    libraryHome: join(home, 'library'), logger: new Logger('test', { level: 'error', console: false }) })
  host.register(runtime)
  t.after(async () => { await host.dispose(); await rm(root, { recursive: true, force: true }) })
  await host.start()
  await host.call('workspace/open', { path: repo })
  const chatIn = async (cwd: string) => {
    const session = await host.call('session/create', { runtime: runtime.info.id, options: { cwd } }) as Session
    return { runtime: runtime.info.id, sessionId: session.id }
  }
  const start = async (name = 'parser fix') => {
    const tree = await host.call('worktree/create', { root: repo, name })
    return { tree, chat: await chatIn(tree.path) }
  }
  type At = Awaited<ReturnType<typeof chatIn>>
  const say = async (at: At) => {
    await host.call('turn/send', { ...at, input: WORDS })
    ;(runtime.sessions.get(at.sessionId) as unknown as { finish(text: string): void }).finish('Done.')
    await new Promise((done) => setTimeout(done, 20))
  }
  const listed = async () => (await host.call('session/index', {})).data.map((row) => row.id)
  const branches = () => git(repo, 'branch', '--format=%(refname:short)').split('\n').filter((name) => name !== 'main')
  const save = async (change: Partial<FailedStart> = {}) => {
    const start: FailedStart = { id: randomUUID(), text: 'Fix the parser', input: WORDS, place: { cwd: repo }, runtime: runtime.info.id,
      routeId: null, detail: 'The agent is not signed in.', ...change }
    await host.call('session/startRecovery/save', start)
    return start
  }
  return { root, repo, host, runtime, chatIn, start, say, listed, branches, save }
}

test('a stopped start takes its chat, its worktree and its branch, so the next one has the same name', async (t) => {
  const { host, start, listed, branches } = await desk(t)
  for (let turn = 0; turn < 2; turn++) {
    const { tree, chat } = await start()
    assert.equal(tree.branch, 'harnessdesk/parser-fix')
    assert.deepEqual(await host.call('session/startRecovery/takeBack', { chat, worktree: tree.path }), { chatGone: true, kept: null })
    assert.deepEqual([await exists(tree.path), await listed(), branches()], [false, [], []])
  }
})

test('nothing goes from under a chat that already has a message', async (t) => {
  const { host, start, say, listed } = await desk(t)
  const { tree, chat } = await start()
  await say(chat)
  assert.deepEqual(await host.call('session/startRecovery/takeBack', { chat, worktree: tree.path }),
    { chatGone: false, kept: `The chat this start made already has a message, so it was kept in ${tree.path}.` })
  assert.deepEqual([await exists(tree.path), await listed()], [true, [chat.sessionId]])
})

test('nor when that chat was closed since', async (t) => {
  const { host, start, say, listed } = await desk(t)
  const { tree, chat } = await start()
  await say(chat)
  await host.call('session/close', chat)
  assert.equal((await host.call('session/startRecovery/takeBack', { chat, worktree: tree.path })).chatGone, false)
  assert.deepEqual([await exists(tree.path), await listed()], [true, [chat.sessionId]])
})

for (const state of ['open', 'closed', 'removed'] as const) {
  test(`a worktree another chat was in stays, though that chat is ${state} now`, async (t) => {
    const { host, start, chatIn, say, listed } = await desk(t)
    const { tree, chat } = await start()
    const other = await chatIn(tree.path)
    if (state !== 'open') { await say(other); await host.call('session/close', other) }
    if (state === 'removed') await host.call('session/remove', { ...other, removed: true })
    assert.deepEqual(await host.call('session/startRecovery/takeBack', { chat, worktree: tree.path }),
      { chatGone: true, kept: `The worktree this start made was kept at ${tree.path}, because another chat was started in it.` })
    assert.deepEqual([await exists(tree.path), await listed()], [true, state === 'removed' ? [] : [other.sessionId]])
  })
}

test('a chat recorded in the worktree is found when the window never heard of it', async (t) => {
  const { host, start, listed } = await desk(t)
  const { tree, chat } = await start()
  assert.match((await host.call('session/startRecovery/takeBack', { worktree: tree.path })).kept ?? '', /another chat was started in it/)
  assert.deepEqual([await exists(tree.path), await listed()], [true, [chat.sessionId]])
})

for (const [what, name, reason] of [
  ['files Git does not have', 'notes.txt', 'it has changes that are not committed: notes.txt'],
  ['files Git ignores', '.env', 'it holds .env'],
] as const) {
  test(`a worktree that holds ${what} stays, and its branch, and that is said`, async (t) => {
    const { host, start, branches } = await desk(t)
    const { tree, chat } = await start()
    await writeFile(join(tree.path, name), 'x')
    assert.deepEqual(await host.call('session/startRecovery/takeBack', { chat, worktree: tree.path }),
      { chatGone: true, kept: `The worktree this start made was kept at ${tree.path}, because ${reason}.` })
    assert.deepEqual([await exists(tree.path), branches()], [true, ['harnessdesk/parser-fix']])
  })
}

test('a worktree with a commit of its own stays, and its branch', async (t) => {
  const { host, start, branches } = await desk(t)
  const { tree, chat } = await start()
  git(tree.path, 'commit', '-q', '--allow-empty', '-m', 'Work')
  assert.match((await host.call('session/startRecovery/takeBack', { chat, worktree: tree.path })).kept ?? '', /because it has commits of its own\.$/)
  assert.deepEqual([await exists(tree.path), branches()], [true, ['harnessdesk/parser-fix']])
})

for (const [what, forget] of [
  ['the worktree', (cwd: string, was: string) => { git(cwd, 'checkout', '-q', '--detach'); git(cwd, 'commit', '-q', '--allow-empty', '-m', 'Work'); const id = git(cwd, 'rev-parse', 'HEAD'); git(cwd, 'checkout', '-q', was); return id }],
  ['its branch', (cwd: string) => { git(cwd, 'commit', '-q', '--allow-empty', '-m', 'Work'); const id = git(cwd, 'rev-parse', 'HEAD'); git(cwd, 'reset', '-q', '--hard', 'HEAD~1'); return id }],
] as const) {
  test(`a commit that only the history of ${what} names keeps the worktree and its branch`, async (t) => {
    const { host, start, branches } = await desk(t)
    const { tree, chat } = await start()
    const id = forget(tree.path, tree.branch!)
    assert.deepEqual(await host.call('session/startRecovery/takeBack', { chat, worktree: tree.path }),
      { chatGone: true, kept: `The worktree this start made was kept at ${tree.path}, because it holds commit ${id.slice(0, 10)}.` })
    assert.deepEqual([await exists(tree.path), branches()], [true, ['harnessdesk/parser-fix']])
    assert.match(git(tree.path, 'log', '--all', '--reflog', '--format=%H'), new RegExp(id))
  })
}

test('the commit a start was cut from keeps it as well, once only its branch has that', async (t) => {
  const { repo, host, start, branches } = await desk(t)
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'Synthetic second commit')
  const { tree, chat } = await start(), id = git(repo, 'rev-parse', 'HEAD')
  git(repo, 'reset', '-q', '--hard', 'HEAD~1')
  assert.match((await host.call('session/startRecovery/takeBack', { chat, worktree: tree.path })).kept ?? '', new RegExp(`because it holds commit ${id.slice(0, 10)}`))
  assert.deepEqual([await exists(tree.path), branches()], [true, ['harnessdesk/parser-fix']])
})

test('what runs in the worktree keeps it and the chat it runs for, and a terminal at its prompt ends with it', async (t) => {
  const { host, runtime, start, branches } = await desk(t, new RealTerminals())
  const kept = (path: string) => `The worktree this start made was kept at ${path}, because something is running in it.`
  const { tree, chat } = await start()
  const { terminalId } = await host.call('terminal/open', { ...chat, cwd: tree.path, size: { cols: 80, rows: 24 } })
  const type = (words: string) => host.call('terminal/write', { terminalId, data: Buffer.from(words).toString('base64') })
  const shows = (words: string) => until(words, async () => Buffer.from((await host.call('terminal/attach', { terminalId })).scrollback, 'base64').toString().includes(words))
  await type('echo re""ady; sleep 60\n'); await shows('ready')
  assert.deepEqual(await host.call('session/startRecovery/takeBack', { chat, worktree: tree.path }), { chatGone: false, kept: kept(tree.path) })
  await type('\u0003'); await type('echo ov""er\n'); await shows('over')
  runtime.tasks.put(chat.sessionId, [TASK])
  assert.deepEqual(await host.call('session/startRecovery/takeBack', { chat, worktree: tree.path }), { chatGone: false, kept: kept(tree.path) })
  runtime.tasks.put(chat.sessionId, [])
  assert.deepEqual([await exists(tree.path), branches()], [true, ['harnessdesk/parser-fix']])
  assert.deepEqual(await host.call('session/startRecovery/takeBack', { chat, worktree: tree.path }), { chatGone: true, kept: null })
  assert.deepEqual([await exists(tree.path), branches()], [false, []])
  await assert.rejects(host.call('terminal/attach', { terminalId }))
})

test('packages and build output go with a stopped start, as they do from the archive', async (t) => {
  const { repo, host, start, branches } = await desk(t)
  await writeFile(join(repo, 'package.json'), '{}'); await writeFile(join(repo, '.gitignore'), '.env\ndist\n')
  git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'Synthetic package')
  const { tree, chat } = await start()
  await mkdir(join(tree.path, 'dist')); await writeFile(join(tree.path, 'dist', 'app.js'), 'built')
  assert.deepEqual(await host.call('session/startRecovery/takeBack', { chat, worktree: tree.path }), { chatGone: true, kept: null })
  assert.deepEqual([await exists(tree.path), branches()], [false, []])
})

test('only a worktree this desk made can be taken back', async (t) => {
  const { root, repo, host, chatIn } = await desk(t)
  const own = join(root, 'own')
  git(repo, 'worktree', 'add', '-q', '-b', 'mine', own)
  const chat = await chatIn(own)
  assert.match((await host.call('session/startRecovery/takeBack', { chat, worktree: own })).kept ?? '', /was kept at /)
  assert.equal(await exists(own), true)
})

test('a new chat is refused in a folder that is gone, a link to it included, and its agent is not asked', async (t) => {
  const { root, repo, host, runtime, start, chatIn } = await desk(t)
  const own = join(root, 'own'), link = join(root, 'link')
  git(repo, 'worktree', 'add', '-q', '-b', 'mine', own)
  const { tree, chat } = await start()
  await symlink(tree.path, link)
  await chatIn(link).then((at) => host.call('session/startRecovery/takeBack', { chat: at }))
  git(repo, 'worktree', 'remove', own)
  await host.call('session/remove', { ...chat, removed: true })
  await host.call('worktree/remove', { path: tree.path })
  let asked = 0
  t.mock.method(runtime, 'createSession', async () => { asked++; throw new Error('Synthetic') })
  for (const cwd of [own, tree.path, link]) {
    await assert.rejects(chatIn(cwd), { message: 'The folder this chat would start in is no longer there. Choose another place for it.' })
  }
  assert.equal(asked, 0)
})

test('a saved message is not sent to a chat whose folder is gone', async (t) => {
  const { host, runtime, start, save } = await desk(t)
  const { tree, chat } = await start()
  const { id } = await save({ session: sessionKey(chat.runtime, chat.sessionId), delivery: 'ready' })
  await host.call('worktree/remove', { path: tree.path })
  const send = t.mock.method(runtime.sessions.get(chat.sessionId)!, 'send')
  assert.deepEqual(await host.call('session/startRecovery/send', { id, ...chat }), { outcome: 'refused', detail: 'The folder of this chat is no longer there.' })
  assert.equal(send.mock.callCount(), 0)
})

test('nothing empty is ever sent', async (t) => {
  const { repo, host, runtime, chatIn, save } = await desk(t)
  const chat = await chatIn(repo)
  const send = t.mock.method(runtime.sessions.get(chat.sessionId)!, 'send')
  for (const input of [[], [{ type: 'text' as const, text: '  ' }]]) {
    const { id } = await save({ text: '', input })
    assert.deepEqual(await host.call('session/startRecovery/send', { id, ...chat }), { outcome: 'refused', detail: 'There is nothing in this message to send.' })
  }
  assert.equal(send.mock.callCount(), 0)
})

test('an agent that never opens the chat again has its time, and then the message waits for the person with the reason', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'hd-start-patience-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const session = sessionKey('test-agent' as never, 'chat-1' as never), mine = { window: new AbortController().signal, gone: () => {} }
  const start: FailedStart = { id: randomUUID(), text: 'Fix the parser', input: WORDS, place: { cwd: home, whole: true }, runtime: 'test-agent' as never,
    routeId: null, detail: 'Git was busy.', session, delivery: 'ready' }
  await saveFailedStart(home, start, undefined)
  await claimFailedStart(home, start.id, mine, async () => false)
  let opened!: () => void, sent = 0
  const how = { check: async () => null, open: () => new Promise<void>((resolve) => { opened = resolve }), send: async () => { sent++ }, within: 50 }
  const detail = 'The agent did not open the chat in time.'
  const answer = await Promise.race([sendFailedStart(home, start.id, session, mine.window, how), new Promise((resolve) => setTimeout(resolve, 2_000, 'no answer'))])
  assert.deepEqual(answer, { outcome: 'refused', detail })
  opened()
  assert.equal((await claimFailedStart(home, start.id, { ...mine, window: undefined }, async () => false)).outcome, 'yours')
  assert.deepEqual([sent, JSON.parse(JSON.stringify(await listFailedStarts(home)))], [0, [{ ...start, detail }]])
})

test('a window asks whose a saved message is before it makes anything for it', async (t) => {
  const { root, repo, host, chatIn, save } = await desk(t)
  // As the window receives it.
  const windows = { one: new AbortController(), two: new AbortController(), 'one, reloaded': new AbortController() }
  const claim = async (id: string, window: keyof typeof windows = 'one') => JSON.parse(JSON.stringify(await host.call('session/startRecovery/claim', { id }, windows[window].signal)))
  const chat = await chatIn(repo), session = sessionKey(chat.runtime, chat.sessionId)

  const mine = await save()
  assert.deepEqual(await claim(mine.id), { outcome: 'yours', start: mine, folderGone: false })
  assert.deepEqual(await claim(mine.id), { outcome: 'yours', start: mine, folderGone: false }, 'the same window again')
  assert.deepEqual(await claim(mine.id, 'two'), { outcome: 'busy' })
  // A window that has gone, or was reloaded, holds nothing.
  windows.one.abort()
  assert.deepEqual(await claim(mine.id, 'one, reloaded'), { outcome: 'yours', start: mine, folderGone: false })
  assert.deepEqual(await claim(mine.id, 'two'), { outcome: 'busy' })
  // The first window made the chat, and is through with it.
  await host.call('session/startRecovery/save', { ...mine, session, delivery: 'ready' }, windows['one, reloaded'].signal)
  assert.deepEqual(await claim(mine.id, 'two'), { outcome: 'yours', start: { ...mine, session, delivery: 'ready' }, folderGone: false })
  await host.call('session/startRecovery/send', { id: mine.id, ...chat }, windows.two.signal)
  assert.deepEqual(await claim(mine.id), { outcome: 'sent', session })

  const thrown = await save()
  await host.call('session/startRecovery/remove', { id: thrown.id })
  assert.deepEqual(await claim(thrown.id, 'two'), { outcome: 'discarded' })
  assert.deepEqual(await claim(randomUUID(), 'two'), { outcome: 'yours', start: null, folderGone: false })

  const lost = await save({ place: { cwd: join(root, 'gone') } })
  assert.equal((await claim(lost.id, 'two') as { folderGone?: boolean }).folderGone, true)
})

test('a worktree the person chose stays when only the chat is taken back, also after the removed chats are swept', async (t) => {
  const { root, host, start, chatIn, listed } = await desk(t)
  const { tree, chat } = await start()
  await host.call('session/remove', { ...chat, removed: true })
  const mine = await chatIn(tree.path)
  assert.deepEqual(await host.call('session/startRecovery/takeBack', { chat: mine }), { chatGone: true, kept: null })
  assert.deepEqual(await listed(), [])
  const index = new SessionIndex(join(root, 'home', 'sessions.sqlite'))
  try {
    assert.deepEqual(index.expiredWorktrees(Number.MAX_SAFE_INTEGER).map(row => row.id), [chat.sessionId])
    await new SessionWorktrees(index, join(root, 'home'), () => []).cleanup(mine.runtime, mine.sessionId)
  } finally { index.close() }
  assert.equal(await exists(tree.path), true)
})

test('one saved first message that cannot be read hides no other, and the Inbox says which file it is', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'hd-start-damaged-'))), home = join(root, 'home')
  const start = (words: string): FailedStart => ({ id: randomUUID(), text: words, input: [{ type: 'text', text: words }], place: { cwd: root }, routeId: null, detail: 'The agent did not start.' })
  const [good, cut, other] = [start('Fix the parser'), start('Cut short'), start('Another shape')]
  for (const one of [good, cut, other]) await saveFailedStart(home, one, undefined)
  const at = (one: FailedStart) => join(home, 'failed-starts', `${one.id}.json`)
  await writeFile(at(cut), '{')
  await writeFile(at(other), '{"words":"mine"}')
  const host = new Host({ state: new StateStore(join(home, 'state.json')), builtinAgents: join(home, 'agents'), libraryHome: join(home, 'library'), logger: new Logger('test', { level: 'error', console: false }) })
  t.after(async () => { await host.dispose(); await rm(root, { recursive: true, force: true }) })
  const told: string[] = []
  host.addBroadcaster(one => { if (one.method === 'app/inbox/kept') told.push(`${one.params.entry.title} ${one.params.entry.body}`) })
  await host.start()
  for (let times = 0; times < 2; times++) assert.deepEqual((await host.call('session/startRecovery/list', {})).map(one => one.id), [good.id])
  await until('the word on both', () => told.length === 2)
  for (const one of [cut, other]) {
    assert.ok(told.some(said => said.includes(at(one))), told.join('\n'))
    assert.ok(await exists(at(one)), 'it stays where it is')
  }
  assert.ok(!told.some(said => said.includes('mine')), 'its text is not repeated')
})
