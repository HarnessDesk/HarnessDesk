/**
 * A first message between Send and the moment its agent has it: what a quit
 * asks about, and what the next start of the desk finds. Through real sockets,
 * because whose message it is follows from the connection it came over.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { cpSync, realpathSync } from 'node:fs'
import { access, cp, mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'

import { itemId, sessionId, sessionKey, turnId, type FailedStart, type HostMethodName, type Session, type Worktree } from '@harnessdesk/protocol'

import { FakeRuntime, FAKE_RUNTIME_ID, type FakeSession } from './fixtures/fake-runtime.js'
import { Client, halt, start, stop, until as waitFor, type Harness } from './fixtures/harness.js'
import { SessionWorktrees } from '../src/session-worktrees.js'
import { Worktrees } from '../src/worktree.js'
import { TranscriptStore } from '../src/transcripts.js'
import { tempDir } from './scratch.js'

const WORDS = [{ type: 'text' as const, text: 'Fix the parser' }, { type: 'image' as const, url: 'data:image/png;base64,iVBORw0KGgo=', name: 'Parser output' }]
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], {
  env: { ...process.env, GIT_AUTHOR_NAME: 'Jane Doe', GIT_AUTHOR_EMAIL: 'dev@example.com', GIT_COMMITTER_NAME: 'Jane Doe', GIT_COMMITTER_EMAIL: 'dev@example.com' } })

/** The limit is only for what never happens. Making a worktree is dozens of Git starts, and other tests run beside these. */
const until = (done: () => boolean, ms = 30_000, what?: string) => waitFor(done, ms, what)

/** A gate a fake waits at, and whether it was reached. */
const gate = () => {
  let open!: () => void
  const opened = new Promise<void>(resolve => { open = resolve })
  const one = { reached: false, open, wait: async () => { one.reached = true; await opened } }
  return one
}

const counts = ({ host }: Harness) => ({ asks: host.workingConversations(), finishes: host.workInProgress(), needsItsWindow: host.startsInWindows() })
const NOTHING = { asks: 0, finishes: 0, needsItsWindow: 0 }
/** Asked about, and not waited for in the menu bar: the window that brings it there is closed by then. */
const STARTING = { asks: 1, finishes: 0, needsItsWindow: 1 }

/** The chats a state folder has a worktree saved for, or the folder they were started in. */
const recorded = (stateDir: string, what: 'worktrees' | 'folders' = 'worktrees'): string[] => {
  const db = new DatabaseSync(join(stateDir, 'sessions.sqlite'), { readOnly: true })
  try { return db.prepare(`SELECT id FROM session_${what}`).all().map(row => String(row['id'])) } finally { db.close() }
}

async function desk(t: TestContext) {
  const repo = join(tempDir('hd-first-message-'), 'repo')
  await mkdir(repo)
  git(repo, 'init', '-q', '-b', 'main')
  await writeFile(join(repo, 'tracked.txt'), 'original\n')
  git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'Synthetic initial commit')
  const runtime = new FakeRuntime()
  runtime.onSend = () => {}
  // By its own name, as on a person's computer: the folder for temporary files is a link on a Mac.
  const h = await start({ catalogRefreshMs: 0 }, realpathSync(tempDir('harnessdesk-test-')), runtime)
  let up = true
  t.after(async () => { if (up) await stop(h) })
  const window = async (on: Harness = h) => {
    const client = await Client.connect(on.server)
    return {
      close: () => client.close(),
      notifications: client.notifications,
      call: <T = unknown>(method: string, params: unknown) => client.call(method as HostMethodName, params) as Promise<T>,
      list: () => client.call('session/startRecovery/list', {}) as Promise<FailedStart[]>,
      told: () => client.notifications.filter(one => 'method' in one && one.method as string === 'session/startRecovery/changed').length,
      notices: () => client.notifications.flatMap(one => 'method' in one && one.method === 'person/notice' ? [one.params.notice.title] : []),
    }
  }
  const one = await window()
  await one.call('workspace/open', { path: repo })
  const message = (change: Partial<FailedStart> = {}): FailedStart => ({ id: randomUUID(), text: 'Fix the parser', input: WORDS, runtime: FAKE_RUNTIME_ID, routeId: null,
    place: { cwd: repo, worktree: 'parser fix', whole: true }, detail: 'HarnessDesk was closed or reloaded before this message was sent.', ...change })
  const chatIn = (from: typeof one, start: string | undefined, cwd: string) =>
    from.call<Session>('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd }, ...(start ? { start } : {}) })
  /**
   * The desk as the next launch finds it when this one ended at this moment, with no time to put anything in order. The
   * agent keeps its own chats. What is on disk is taken in one go, so nothing of this process comes between, and goes back
   * to the same place once this desk has stopped: what it wrote while stopping is not there. The worktrees are not moved,
   * because a chat's folder is known by its place and by being that very folder. `release` ends what a test holds, which
   * would hold the stop as well; `meanwhile` is what the person does before the next launch.
   */
  const afterKill = async (release: () => unknown = () => {}, meanwhile: () => unknown = () => {}) => {
    const at = tempDir('hd-first-message-kill-'), options = { recursive: true, preserveTimestamps: true, verbatimSymlinks: true }
    const parts = [[h.stateDir, join(at, 'state')], [join(repo, '.git'), join(at, 'git')]] as const
    const worktrees = join(h.stateDir, 'worktrees')
    for (const [from, to] of parts) cpSync(from, to, { ...options, filter: path => path !== worktrees && !/\.sock$|desk-writer\.lock|provenance-view-/.test(path) })
    const onDisk = recorded(join(at, 'state'))
    up = false
    await release()
    await halt(h)
    for (const [from, to] of parts) {
      for (const name of await readdir(from)) if (join(from, name) !== worktrees) await rm(join(from, name), { recursive: true, force: true })
      await cp(to, from, options)
    }
    await meanwhile()
    return { onDisk, ...await launch(h.stateDir) }
  }
  const afterQuit = async () => { up = false; await halt(h); return launch(h.stateDir) }
  const launch = async (at: string) => {
    const got: string[] = [], agent = Object.assign(new FakeRuntime(), { onSend: (chat: FakeSession, text: string) => { got.push(`${chat.id}: ${text}`) } })
    agent.reserveSessionIds(runtime.minted.size)
    for (const [id, cwd] of runtime.minted) agent.minted.set(id, cwd)
    const next = await start({ catalogRefreshMs: 0 }, at, agent)
    t.after(() => stop(next))
    return { next, window: await window(next), got }
  }
  /** Retry, as a window does it: it asks whose the message is, makes what is not there yet, and sends. */
  const retry = async (from: typeof one, id: string) => {
    const claim = await from.call<{ outcome: string; start: FailedStart }>('session/startRecovery/claim', { id })
    assert.equal(claim.outcome, 'yours')
    const { place, session } = claim.start
    const cwd = place.worktree ? (await from.call<Worktree>('worktree/create', { root: place.cwd, name: place.worktree, start: id })).path : place.cwd!
    const sessionId = session ? session.slice(session.indexOf('\0') + 1) : (await chatIn(from, id, cwd)).id
    return { sessionId, cwd, answer: await from.call<{ outcome: string }>('session/startRecovery/send', { id, runtime: FAKE_RUNTIME_ID, sessionId }) }
  }
  return { h, runtime, repo, one, window, message, chatIn, retry, afterKill, afterQuit, kept: () => readdir(join(h.stateDir, 'failed-starts')) }
}

test('a new chat\u2019s first message is work from Send until its agent has it, and counted once', async t => {
  const { h, runtime, one, message, chatIn, kept } = await desk(t)
  assert.deepEqual(counts(h), NOTHING)
  const { id } = message()
  await one.call('session/startRecovery/begin', message({ id }))
  assert.deepEqual([counts(h), h.host.startsAreKept()], [STARTING, true], 'nothing is made for it yet')
  const tree = await one.call<Worktree>('worktree/create', { root: message().place.cwd, name: 'parser fix', start: id })
  assert.deepEqual(counts(h), STARTING, 'its worktree is made')

  const opening = gate(), create = runtime.createSession.bind(runtime)
  runtime.createSession = async options => { await opening.wait(); return create(options) }
  const making = chatIn(one, id, tree.path)
  await until(() => opening.reached)
  assert.deepEqual(counts(h), STARTING, 'its agent starts')
  opening.open()
  const chat = await making
  assert.deepEqual(counts(h), STARTING, 'its chat is there, and empty')

  const accepting = gate(), live = runtime.sessions.get(chat.id)!, send = live.send.bind(live)
  live.send = async (...args: Parameters<FakeSession['send']>) => { await accepting.wait(); return send(...args) }
  const sending = one.call('turn/queue', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, input: WORDS, start: id })
  await until(() => accepting.reached)
  assert.deepEqual(counts(h), { asks: 1, finishes: 1, needsItsWindow: 0 }, 'on its way to the agent, which needs no window any more')
  accepting.open()
  assert.deepEqual(await sending, { queuedId: null, sent: true })
  assert.deepEqual(counts(h), { asks: 1, finishes: 1, needsItsWindow: 0 })
  live.finish()
  await until(() => h.host.workInProgress() === 0)
  assert.deepEqual(counts(h), NOTHING)
  assert.deepEqual([await one.list(), await kept()], [[], []], 'a message that arrived leaves nothing behind')
})

for (const [when, made] of [['before anything was made', 0], ['after its worktree was made', 1], ['after its chat was made', 2]] as const) {
  for (const how of ['quit', 'killed'] as const) {
    test(`${how} ${when}, the message is there once at the next start, and sent only by the person`, async t => {
      const { repo, one, message, chatIn, retry, afterKill, afterQuit } = await desk(t)
      const first = message()
      await one.call('session/startRecovery/begin', first)
      const tree = made > 0 ? await one.call<Worktree>('worktree/create', { root: repo, name: 'parser fix', start: first.id }) : null
      const chat = made > 1 ? await chatIn(one, first.id, tree!.path) : null
      const { next, window, got } = await (how === 'quit' ? afterQuit() : afterKill())
      const place = tree ? { cwd: tree.path, whole: true } : first.place
      assert.deepEqual(await window.list(), [{ ...first, place, ...(chat ? { session: sessionKey(FAKE_RUNTIME_ID, chat.id), delivery: 'ready' } : {}) }])
      assert.equal(next.runtime.sessions.size, 0, 'nothing is started or sent by itself')
      assert.deepEqual(counts(next), NOTHING, 'a message that waits for the person is not on its way')
      const { sessionId, cwd, answer } = await retry(window, first.id)
      assert.deepEqual(answer, { outcome: 'accepted', session: sessionKey(FAKE_RUNTIME_ID, sessionId as never) })
      assert.deepEqual(got, [`${sessionId}: Fix the parser`], 'its agent has it once')
      if (tree) assert.equal(cwd, tree.path)
      if (chat) assert.equal(sessionId, chat.id, 'in the chat that was made for it')
      assert.deepEqual(await window.list(), [])
    })
  }
}

/** Every save of a chat's worktree waits for `before` first, until it is let go. */
const savingWaits = (t: TestContext, before: () => Promise<unknown>) => {
  const remember = SessionWorktrees.prototype.remember
  return t.mock.method(SessionWorktrees.prototype, 'remember', async function (this: SessionWorktrees, ...asked: Parameters<typeof remember>) {
    await before()
    return remember.apply(this, asked)
  }).mock
}

test('killed with the chat\u2019s worktree saved, Retry goes on in that chat', async t => {
  const { h, repo, one, message, chatIn, retry, afterKill } = await desk(t)
  const first = message()
  await one.call('session/startRecovery/begin', first)
  const tree = await one.call<Worktree>('worktree/create', { root: repo, name: 'parser fix', start: first.id })
  const chat = await chatIn(one, first.id, tree.path)
  await until(() => recorded(h.stateDir).length === 1)
  const { onDisk, window, got } = await afterKill()
  assert.deepEqual(onDisk, [chat.id])
  const { sessionId, answer } = await retry(window, first.id)
  assert.deepEqual([answer.outcome, sessionId, got], ['accepted', chat.id, [`${chat.id}: Fix the parser`]])
})

test('killed with the chat\u2019s worktree not saved yet, the message is sent once, and the next start saves it', async t => {
  const { h, runtime, repo, one, message, chatIn, retry, afterKill } = await desk(t)
  const saving = gate(), waits = savingWaits(t, saving.wait), first = message()
  await one.call('session/startRecovery/begin', first)
  const tree = await one.call<Worktree>('worktree/create', { root: repo, name: 'parser fix', start: first.id })
  chatIn(one, first.id, tree.path).catch(() => {})
  // The agent names the chat before the desk has its folder. Without that the next start could not tell whose the worktree is.
  await until(() => saving.reached && recorded(h.stateDir, 'folders').length === 1)
  const [chat] = [...runtime.sessions.keys()]
  const { onDisk, next, window, got } = await afterKill(() => { waits.restore(); saving.open() })
  assert.deepEqual(onDisk, [], 'nor by the desk that was stopping')
  await until(() => recorded(h.stateDir).includes(String(chat)))
  const { sessionId, cwd, answer } = await retry(window, first.id)
  assert.deepEqual([answer.outcome, cwd, got], ['accepted', tree.path, [`${sessionId}: Fix the parser`]])
  next.runtime.sessions.get(sessionId as never)!.finish()
  await until(() => next.host.workInProgress() === 0)
  for (const id of [sessionId, chat]) await window.call('session/archive', { runtime: FAKE_RUNTIME_ID, sessionId: id, archived: true })
  await assert.rejects(access(tree.path), 'Archive takes the worktree away')
})

test('a chat the window was told of is known by its worktree after a kill, also when that worktree went meanwhile', async t => {
  const { h, repo, one, message, chatIn, afterKill } = await desk(t)
  // A busy disk: the save is under way when the chat is there.
  const waits = savingWaits(t, () => new Promise(resolve => setTimeout(resolve, 400))), first = message()
  await one.call('session/startRecovery/begin', first)
  const tree = await one.call<Worktree>('worktree/create', { root: repo, name: 'parser fix', start: first.id })
  const chat = await chatIn(one, first.id, tree.path), at = { runtime: FAKE_RUNTIME_ID, sessionId: chat.id }
  const { window } = await afterKill(() => waits.restore(), () => git(repo, 'worktree', 'remove', tree.path))
  await assert.rejects(window.call('session/resume', at), /The worktree folder no longer exists\. Recreate it before reopening\./)
  await window.call('session/restoreWorktree', at)
  await access(join(tree.path, 'tracked.txt'))
  assert.deepEqual(recorded(h.stateDir), [chat.id])
})

test('a chat in a worktree is answered though its save has to wait long', async t => {
  const { repo, one, message, chatIn } = await desk(t)
  const saving = gate(), first = message()
  const waits = savingWaits(t, saving.wait)
  t.after(() => { waits.restore(); saving.open() })
  await one.call('session/startRecovery/begin', first)
  const tree = await one.call<Worktree>('worktree/create', { root: repo, name: 'parser fix', start: first.id })
  const answer = await Promise.race([chatIn(one, first.id, tree.path), new Promise(resolve => setTimeout(resolve, 30_000, 'no answer'))])
  assert.notEqual(answer, 'no answer')
})

test('killed while the agent was being handed it, it says so and is not sent a second time', async t => {
  const { runtime, repo, one, message, chatIn, afterKill } = await desk(t)
  const first = message({ place: { cwd: repo, whole: true } })
  await one.call('session/startRecovery/begin', first)
  const chat = await chatIn(one, first.id, repo)
  const accepting = gate(), live = runtime.sessions.get(chat.id)!, send = live.send.bind(live)
  live.send = async (...args: Parameters<FakeSession['send']>) => { await accepting.wait(); return send(...args) }
  const sending = one.call('turn/queue', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, input: WORDS, start: first.id })
  await until(() => accepting.reached)
  const { next, window } = await afterKill(async () => { accepting.open(); await sending })
  const session = sessionKey(FAKE_RUNTIME_ID, chat.id)
  assert.deepEqual(await window.list(), [{ ...first, session, delivery: 'unconfirmed' }])
  assert.deepEqual(await window.call('session/startRecovery/send', { id: first.id, runtime: FAKE_RUNTIME_ID, sessionId: chat.id }), { outcome: 'unconfirmed', session })
  assert.equal(next.runtime.sessions.size, 0)
})

test('a stopped start leaves nothing, also when what it asked for comes later', async t => {
  const { h, runtime, repo, one, message, chatIn, kept } = await desk(t)
  const first = message()
  await one.call('session/startRecovery/begin', first)
  const opening = gate(), create = runtime.createSession.bind(runtime)
  runtime.createSession = async options => { await opening.wait(); return create(options) }
  const making = chatIn(one, first.id, repo)
  await until(() => opening.reached)
  await one.call('session/startRecovery/remove', { id: first.id })
  assert.deepEqual(counts(h), NOTHING)
  opening.open()
  await making
  assert.deepEqual([counts(h), await one.list(), await kept()], [NOTHING, [], []])
})

test('a start stopped while its chat is made takes its worktree away as well', async t => {
  const { h, repo, one, message, chatIn } = await desk(t)
  const first = message(), trees = () => git(repo, 'worktree', 'list', '--porcelain').toString().split('\n').filter(line => line.startsWith('worktree ')).length
  await one.call('session/startRecovery/begin', first)
  const tree = await one.call<Worktree>('worktree/create', { root: repo, name: 'parser fix', start: first.id })
  const chat = await chatIn(one, first.id, tree.path)
  await one.call('session/startRecovery/remove', { id: first.id })
  assert.deepEqual(await one.call('session/startRecovery/takeBack', { chat: { runtime: FAKE_RUNTIME_ID, sessionId: chat.id }, worktree: tree.path }), { chatGone: true, kept: null })
  await assert.rejects(access(tree.path))
  assert.deepEqual([trees(), git(repo, 'branch', '--list', tree.branch!).toString(), h.host.registry.all().length], [1, '', 0])
})

test('that a folder has no board tools is said once, however many chats start in it', async t => {
  const { runtime, repo, one, message, chatIn } = await desk(t)
  Object.assign(runtime, { pluginToolsAvailableAt: async () => false, info: { ...runtime.info,
    capabilities: { ...runtime.info.capabilities, pluginTools: true }, presentation: { ...runtime.info.presentation, pluginToolsUnavailable: 'This folder is not trusted.' } } })
  for (const start of [message(), message()]) {
    await one.call('session/startRecovery/begin', start)
    await chatIn(one, start.id, repo)
  }
  await chatIn(one, undefined, repo)
  assert.deepEqual(one.notices(), ['Board tools are unavailable in this folder'])
})

test('a refusal is answered in the agent\u2019s own words, and stops holding the quit when the message is back with the person', async t => {
  const { h, runtime, repo, one, message, chatIn, kept } = await desk(t)
  const first = message({ place: { cwd: repo, whole: true } })
  await one.call('session/startRecovery/begin', first)
  const chat = await chatIn(one, first.id, repo)
  runtime.sessions.get(chat.id)!.sendFailure = Object.assign(new Error('The agent refused the message.'), { code: -32000 })
  await assert.rejects(one.call('turn/queue', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, input: WORDS, start: first.id }), { message: 'The agent refused the message.' })
  await one.call('session/startRecovery/remove', { id: first.id })
  assert.deepEqual([counts(h), await one.list(), await kept()], [NOTHING, [], []])
})

test('a refusal nobody was there to hear waits in the agent\u2019s own words, and can be sent again', async t => {
  const { runtime, repo, one, window, message, chatIn, retry } = await desk(t)
  const two = await window(), first = message({ place: { cwd: repo, whole: true } })
  await one.call('session/startRecovery/begin', first)
  const chat = await chatIn(one, first.id, repo), live = runtime.sessions.get(chat.id)!, send = live.send.bind(live), asked = gate()
  live.send = async () => { await asked.wait(); live.send = send; throw Object.assign(new Error('The agent refused the message.'), { code: -32000 }) }
  one.call('turn/queue', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, input: WORDS, start: first.id }).catch(() => {})
  await until(() => asked.reached)
  one.close()
  asked.open()
  await until(() => two.told() > 0)
  assert.deepEqual(await two.list(), [{ ...first, session: sessionKey(FAKE_RUNTIME_ID, chat.id), delivery: 'ready', detail: 'The agent refused the message.' }])
  assert.equal((await retry(two, first.id)).answer.outcome, 'accepted')
})

test('a chat that cannot be opened again gives the message back, and says why', async t => {
  const { repo, one, message, chatIn, afterKill } = await desk(t)
  const first = message({ place: { cwd: repo, whole: true } })
  await one.call('session/startRecovery/begin', first)
  const chat = await chatIn(one, first.id, repo)
  const { next, window, got } = await afterKill()
  next.runtime.resumeFailure = new Error('This chat is gone.')
  const claim = await window.call<{ outcome: string }>('session/startRecovery/claim', { id: first.id })
  assert.equal(claim.outcome, 'yours')
  const answer = await window.call<{ outcome: string; start: FailedStart }>('session/startRecovery/send', { id: first.id, runtime: FAKE_RUNTIME_ID, sessionId: chat.id })
  assert.equal(answer.outcome, 'closed')
  const { detail, ...rest } = answer.start, { detail: _was, ...asSent } = first
  assert.deepEqual(rest, { ...asSent, needs: 'chat' }, 'the message as it was, for the box of a new chat in the same place')
  assert.match(detail, /^Its chat could not be opened again\. .*This chat is gone\./)
  assert.deepEqual([await window.list(), got, counts(next)], [[answer.start], [], NOTHING])
})

for (const what of ['worktree', 'chat'] as const) {
  test(`a ${what} that comes once Retry has begun again changes nothing, and is taken away`, async t => {
    const { h, runtime, repo, one, window, message, chatIn, retry } = await desk(t)
    const two = await window(), first = message(), got: string[] = []
    runtime.onSend = chat => { got.push(String(chat.id)) }
    await one.call('session/startRecovery/begin', first)
    const making = gate(), made = gate()
    let holds = true
    const held = async <T>(make: () => Promise<T>): Promise<T> => {
      if (!holds) return make()
      holds = false
      await making.wait()
      try { return await make() } finally { made.reached = true }
    }
    if (what === 'chat') {
      const tree = await one.call<Worktree>('worktree/create', { root: repo, name: 'parser fix', start: first.id })
      const create = runtime.createSession.bind(runtime)
      runtime.createSession = options => held(() => create(options))
      chatIn(one, first.id, tree.path).catch(() => {})
    } else {
      const create = Worktrees.prototype.create
      t.mock.method(Worktrees.prototype, 'create', function (this: Worktrees, ...asked: Parameters<typeof create>) { return held(() => create.apply(this, asked)) })
      one.call('worktree/create', { root: repo, name: 'parser fix', start: first.id }).catch(() => {})
    }
    await until(() => making.reached)
    one.close()
    await until(() => two.told() > 0)
    if (what === 'chat') {
      // The Retry has its own chat, and the first one comes before that is sent to.
      const claim = await two.call<{ start: FailedStart }>('session/startRecovery/claim', { id: first.id })
      const mine = await chatIn(two, first.id, claim.start.place.cwd!)
      making.open()
      await until(() => made.reached && h.host.registry.all().length === 1)
      assert.deepEqual(await two.call('session/startRecovery/send', { id: first.id, runtime: FAKE_RUNTIME_ID, sessionId: mine.id }),
        { outcome: 'accepted', session: sessionKey(FAKE_RUNTIME_ID, mine.id) })
      assert.deepEqual(got, [String(mine.id)])
      return
    }
    const { sessionId, cwd, answer } = await retry(two, first.id)
    assert.equal(answer.outcome, 'accepted')
    making.open()
    await until(() => made.reached)
    const trees = () => git(repo, 'worktree', 'list', '--porcelain').toString().split('\n').filter(line => line.startsWith('worktree ')).length
    // Some thirty Git starts, on a Mac each through the developer-tool shim.
    await until(() => trees() === 2, 30_000, 'the late worktree to go')
    await access(cwd)
    assert.deepEqual(got, [sessionId])
  })
}

test('a chat that comes after its window has gone is kept for the Retry, while nobody has begun one', async t => {
  const { h, runtime, repo, one, window, message, chatIn, retry } = await desk(t)
  const two = await window(), first = message({ place: { cwd: repo, whole: true } })
  await one.call('session/startRecovery/begin', first)
  const making = gate(), create = runtime.createSession.bind(runtime)
  runtime.createSession = async options => { await making.wait(); return create(options) }
  chatIn(one, first.id, repo).catch(() => {})
  await until(() => making.reached)
  one.close()
  await until(() => two.told() > 0)
  making.open()
  await until(() => h.host.registry.all().length === 1)
  for (const end = Date.now() + 5_000; Date.now() < end && !(await two.list())[0]?.session;) await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal((await retry(two, first.id)).answer.outcome, 'accepted')
  assert.equal(h.host.registry.all().length, 1)
})

test('a window that comes back to a message another one retries leaves it alone', async t => {
  const { h, repo, one, window, message, chatIn } = await desk(t)
  const two = await window(), first = message({ place: { cwd: repo, whole: true } })
  await one.call('session/startRecovery/begin', first)
  one.close()
  await until(() => two.told() > 0)
  assert.equal((await two.call<{ outcome: string }>('session/startRecovery/claim', { id: first.id })).outcome, 'yours')
  const back = await window(), words = { message: 'Another window is sending this message.' }
  await assert.rejects(chatIn(back, first.id, repo), words)
  await assert.rejects(back.call('session/startRecovery/remove', { id: first.id }), words)
  await assert.rejects(back.call('session/startRecovery/save', first), words)
  assert.deepEqual([counts(h), h.host.registry.all().length], [STARTING, 0], 'nothing was made for it')
  const chat = await chatIn(two, first.id, repo)
  assert.equal((await two.call<{ outcome: string }>('session/startRecovery/send', { id: first.id, runtime: FAKE_RUNTIME_ID, sessionId: chat.id })).outcome, 'accepted')
})

test('another window is not shown a message on its way, and is told of it when the first window goes', async t => {
  const { h, one, window, message } = await desk(t)
  const two = await window(), first = message()
  await one.call('session/startRecovery/begin', first)
  assert.deepEqual(await two.list(), [])
  assert.deepEqual(await two.call('session/startRecovery/claim', { id: first.id }), { outcome: 'busy' })
  one.close()
  await until(() => two.told() > 0)
  assert.deepEqual(counts(h), NOTHING, 'nobody brings it to an agent any more')
  assert.deepEqual(await two.list(), [first])
  // From here it is a card like any other: thrown away in one window, it stays away in the next.
  await two.call('session/startRecovery/remove', { id: first.id })
  assert.deepEqual(await (await window()).call('session/startRecovery/claim', { id: first.id }), { outcome: 'discarded' })
})

test('a message that did not start is kept with the reason its window gives, also once its chat was made', async t => {
  const { h, repo, one, message, chatIn } = await desk(t)
  const first = message({ place: { cwd: repo, whole: true } })
  await one.call('session/startRecovery/begin', first)
  const chat = await chatIn(one, first.id, repo)
  const failed = { ...first, session: sessionKey(FAKE_RUNTIME_ID, chat.id), delivery: 'ready' as const, detail: 'The folder did not open.' }
  await one.call('session/startRecovery/save', failed)
  assert.deepEqual([counts(h), await one.list()], [NOTHING, [failed]])
})

test('Retry is asked about as well, and goes on with what was made for it', async t => {
  const { h, repo, one, window, message, chatIn } = await desk(t)
  const two = await window(), first = message()
  await one.call('session/startRecovery/save', first)
  assert.deepEqual(counts(h), NOTHING)
  await one.call('session/startRecovery/claim', { id: first.id })
  assert.deepEqual(counts(h), STARTING)
  const tree = await one.call<Worktree>('worktree/create', { root: repo, name: 'parser fix', start: first.id })
  assert.deepEqual([counts(h), (await two.list()).length], [STARTING, 1], 'every window keeps its card')
  assert.deepEqual(await two.call('session/startRecovery/claim', { id: first.id }), { outcome: 'busy' })
  const chat = await chatIn(one, first.id, tree.path), session = sessionKey(FAKE_RUNTIME_ID, chat.id)
  assert.deepEqual(await one.call('session/startRecovery/send', { id: first.id, runtime: FAKE_RUNTIME_ID, sessionId: chat.id }), { outcome: 'accepted', session })
  assert.deepEqual(counts(h), { asks: 1, finishes: 1, needsItsWindow: 0 })
  assert.deepEqual(await two.call('session/startRecovery/claim', { id: first.id }), { outcome: 'sent', session })
})

test('a message another window is handing to the agent cannot be discarded, and that is answered at once', async t => {
  const { runtime, repo, one, window, message, chatIn } = await desk(t)
  const two = await window(), first = message({ place: { cwd: repo, whole: true } })
  await one.call('session/startRecovery/save', first)
  await one.call('session/startRecovery/claim', { id: first.id })
  const chat = await chatIn(one, first.id, repo), accepting = gate(), live = runtime.sessions.get(chat.id)!, send = live.send.bind(live)
  live.send = async (...args: Parameters<FakeSession['send']>) => { await accepting.wait(); return send(...args) }
  const sending = one.call<{ outcome: string }>('session/startRecovery/send', { id: first.id, runtime: FAKE_RUNTIME_ID, sessionId: chat.id })
  await until(() => accepting.reached)
  const discard = two.call('session/startRecovery/remove', { id: first.id }).then(() => 'discarded', (error: Error) => error.message)
  const answer = await Promise.race([discard, new Promise(resolve => setTimeout(resolve, 2_000, 'no answer'))])
  accepting.open()
  assert.equal((await sending).outcome, 'accepted')
  assert.equal(answer, 'Another window is sending this message.')
})

test('an agent that never opens the chat again does not hold the message once the window that pressed Retry is gone', async t => {
  const { repo, one, message, chatIn, afterKill } = await desk(t)
  const first = message({ place: { cwd: repo, whole: true } })
  await one.call('session/startRecovery/begin', first)
  const chat = await chatIn(one, first.id, repo), { next, window, got } = await afterKill()
  const opening = gate(), resume = next.runtime.resumeSession.bind(next.runtime)
  next.runtime.resumeSession = async (...asked) => { await opening.wait(); return resume(...asked) }
  const other = await Client.connect(next.server)
  t.after(() => { opening.open(); other.close() })
  await window.call('session/startRecovery/claim', { id: first.id })
  window.call('session/startRecovery/send', { id: first.id, runtime: FAKE_RUNTIME_ID, sessionId: chat.id }).catch(() => {})
  await until(() => opening.reached)
  window.close()
  const claim = await Promise.race([other.call('session/startRecovery/claim', { id: first.id }), new Promise(resolve => setTimeout(resolve, 3_000, 'no answer'))])
  assert.deepEqual(claim, { outcome: 'yours', start: { ...first, session: sessionKey(FAKE_RUNTIME_ID, chat.id), delivery: 'ready' }, folderGone: false })
  // The chat that opens after all is no reason to send what somebody else has now.
  opening.open()
  await until(() => next.runtime.sessions.size === 1)
  await other.call('session/startRecovery/remove', { id: first.id })
  assert.deepEqual([got, await other.call('session/startRecovery/list', {})], [[], []])
})

test('a desk that cannot write it down says so, still asks before a quit, and still sends it', async t => {
  const { h, runtime, repo, one, message, chatIn } = await desk(t)
  await writeFile(join(h.stateDir, 'failed-starts'), 'in the way')
  const first = message({ place: { cwd: repo, whole: true } })
  await assert.rejects(one.call('session/startRecovery/begin', first))
  assert.deepEqual([counts(h), h.host.startsAreKept()], [STARTING, false])
  const chat = await chatIn(one, first.id, repo)
  assert.deepEqual(await one.call('turn/queue', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, input: WORDS, start: first.id }), { queuedId: null, sent: true })
  runtime.sessions.get(chat.id)!.finish()
  await until(() => h.host.workInProgress() === 0)
  assert.deepEqual(counts(h), NOTHING)
})

test('a new chat from a phone is work while the desk starts it, and needs no window', async t => {
  const { h, runtime } = await desk(t)
  const opening = gate(), create = runtime.createSession.bind(runtime)
  runtime.createSession = async options => { await opening.wait(); return create(options) }
  // The phone had no answer in time and asks again, for the same chat.
  const request = { text: 'Fix the parser', key: randomUUID(), phone: 'phone-1', device: { label: 'Phone' } } as never
  const starting = h.host.call('workspace/session/start', request)
  await until(() => opening.reached)
  const again = h.host.call('workspace/session/start', request)
  assert.deepEqual(counts(h), { asks: 1, finishes: 1, needsItsWindow: 0 })
  opening.open()
  const { id, problem } = await starting
  assert.equal(problem, undefined)
  assert.equal((await again).id, id)
  assert.deepEqual(counts(h), { asks: 1, finishes: 1, needsItsWindow: 0 })
  runtime.sessions.get(id.slice(id.indexOf(':') + 1) as never)!.finish()
  await until(() => h.host.workInProgress() === 0)
  assert.deepEqual(counts(h), NOTHING)
})

test('the originating window can link its starting row before any window sees the chat', async t => {
  const { repo, one, window, message, chatIn } = await desk(t)
  const two = await window(), first = message({ place: { cwd: repo, whole: true } })
  await one.call('session/startRecovery/begin', first)
  const chat = await chatIn(one, first.id, repo)
  const starts = () => one.notifications.flatMap(notice => {
    if (!('method' in notice)) return []
    if (notice.method === 'session/startRecovery/linked') {
      return notice.params.start === first.id && notice.params.sessionId === chat.id ? ['linked'] : []
    }
    return notice.method === 'event' && notice.params.event.type === 'session/started' && notice.params.event.session.id === chat.id ? ['started'] : []
  })
  assert.deepEqual(starts().slice(0, 2), ['linked', 'started'])
  const reloaded = await window()
  for (const from of [two, reloaded]) {
    const page = await from.call<{ data: Session[] }>('session/index', { pageSize: 10 })
    assert.deepEqual(page.data.map(row => row.id), [chat.id])
    assert.deepEqual(await from.list(), [])
  }
})

test('the first ask survives a later metadata event before the message is echoed', async t => {
  const { runtime, repo, one, window, chatIn } = await desk(t)
  const chat = await chatIn(one, undefined, repo)
  const live = runtime.sessions.get(chat.id)!
  live.send = async () => { throw new Error('The agent stopped before replying.') }
  const input = [{ type: 'text', text: 'run: pwd; ls' }]
  const address = { runtime: FAKE_RUNTIME_ID, sessionId: chat.id }
  await assert.rejects(one.call('turn/queue', { ...address, input }), /stopped before replying/)
  const indexed = async (from: typeof one) =>
    (await from.call<{ data: Session[] }>('session/index', {})).data.find(row => row.id === chat.id)
  assert.equal((await indexed(one))?.preview, input[0]!.text)
  runtime.emit({ type: 'session/title', sessionId: chat.id, title: null })
  assert.equal((await indexed(await window()))?.preview, input[0]!.text)
})


test('a definite refusal takes back only its provisional opening so the edited message can name the chat', async t => {
  const { runtime, repo, one, chatIn } = await desk(t)
  const chat = await chatIn(one, undefined, repo)
  const live = runtime.sessions.get(chat.id)!
  const original = live.send.bind(live)
  const refusal = gate()
  live.send = async () => {
    await refusal.wait()
    throw Object.assign(new Error('The agent refused the message.'), { rpcCode: -32602 })
  }
  const preview = async () => (await one.call<{ data: Session[] }>('session/index', {})).data.find(row => row.id === chat.id)?.preview
  const address = { runtime: FAKE_RUNTIME_ID, sessionId: chat.id }
  const sent = one.call('turn/queue', { ...address, input: [{ type: 'text', text: 'Wrong first ask' }] })
  const refused = assert.rejects(sent, /refused the message/)
  await until(() => refusal.reached)
  try { assert.equal(await preview(), 'Wrong first ask') } finally { refusal.open() }
  await refused
  assert.equal(await preview(), null)
  live.send = original
  const edited = [{ type: 'text', text: 'Correct first ask' }]
  assert.deepEqual(await one.call('turn/queue', { ...address, input: edited }), { queuedId: null, sent: true })
  assert.equal(await preview(), edited[0]!.text)
})

test('a refused opening does not change a title given while the first send waited', async t => {
  const { runtime, repo, one, chatIn } = await desk(t)
  const chat = await chatIn(one, undefined, repo)
  const reply = gate()
  runtime.sessions.get(chat.id)!.send = async () => {
    await reply.wait()
    throw Object.assign(new Error('The agent refused the message.'), { rpcCode: -32602 })
  }
  const address = { runtime: FAKE_RUNTIME_ID, sessionId: chat.id }
  const refused = assert.rejects(one.call('turn/queue', { ...address, input: WORDS }), /refused the message/)
  await until(() => reply.reached)
  try { await one.call('session/setTitle', { ...address, title: 'Release checklist' }) } finally { reply.open() }
  await refused
  const row = (await one.call<{ data: Session[] }>('session/index', {})).data.find(row => row.id === chat.id)
  assert.equal(row?.title, 'Release checklist')
  assert.equal(row?.preview, null)
})

test('a failed creation cannot take away an earlier indexed chat that its agent announced', async t => {
  const { runtime, repo, one, chatIn, message } = await desk(t)
  const old = await chatIn(one, undefined, repo)
  const first = message({ place: { cwd: repo, whole: true } })
  await one.call('session/startRecovery/begin', first)
  runtime.createSession = async (_options, made) => {
    made?.(old.id)
    throw new Error('The starting options were refused.')
  }
  await assert.rejects(chatIn(one, first.id, repo), /starting options were refused/)
  assert.equal((await one.call<{ data: Session[] }>('session/index', {})).data.some(row => row.id === old.id), true)
  assert.ok(!one.notifications.some(entry => 'method' in entry && entry.method === 'session/removed' && entry.params.sessionId === old.id))
})

test('a failed creation still takes away its own empty announced chat', async t => {
  const { runtime, repo, one, chatIn, message } = await desk(t)
  const first = message({ place: { cwd: repo, whole: true } })
  await one.call('session/startRecovery/begin', first)
  const create = runtime.createSession.bind(runtime)
  runtime.createSession = async (options, made) => {
    await create(options, made)
    throw new Error('The starting options were refused.')
  }
  await assert.rejects(chatIn(one, first.id, repo), /starting options were refused/)
  assert.deepEqual((await one.call<{ data: Session[] }>('session/index', {})).data, [])
})


test('a failed creation preserves an announced ID known only to saved transcripts', async t => {
  const { runtime, repo, one, chatIn, message } = await desk(t)
  const older = await chatIn(one, undefined, repo)
  const id = sessionId('previously-saved')
  const address = { runtime: FAKE_RUNTIME_ID, sessionId: id }
  const recover = TranscriptStore.prototype.recover
  const saved = t.mock.method(TranscriptStore.prototype, 'recover', function (this: TranscriptStore, runtime: Session['runtime'], candidate: Session['id']) {
    if (candidate !== id) return recover.call(this, runtime, candidate)
    return Promise.resolve({ ...older, id, turns: [{ id: turnId('previous-turn'), status: 'completed' as const,
      items: [{ id: itemId('previous-ask'), type: 'userMessage' as const, content: WORDS }] }] })
  })
  const first = message({ place: { cwd: repo, whole: true } })
  await one.call('session/startRecovery/begin', first)
  runtime.createSession = async (_options, made) => {
    made?.(id)
    throw new Error('The starting options were refused.')
  }
  await assert.rejects(chatIn(one, first.id, repo), /starting options were refused/)
  assert.ok(saved.mock.calls.some(call => call.arguments[0] === address.runtime && call.arguments[1] === address.sessionId))
  assert.ok(!one.notifications.some(entry => 'method' in entry && entry.method === 'session/removed' && entry.params.sessionId === id))
})
