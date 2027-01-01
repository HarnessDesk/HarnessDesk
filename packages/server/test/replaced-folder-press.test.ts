import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { CodexRuntime } from '@harnessdesk/adapter-codex'
import { HOST_APPROVALS_OPTION_ID, runtimeId, sessionId, type Session } from '@harnessdesk/protocol'

import { SessionIndex } from '../src/session-index.js'
import { evidenceDesk, until } from './fixtures/evidence-desk.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { CHANGED, makeProject, replacedChat } from './fixtures/replaced-folder.js'
import { tempDir } from './scratch.js'

/** What must not outlive the person's own press on a replaced folder, and what must not cross the line before it. */

type Chat = Awaited<ReturnType<typeof replacedChat>>
const FAKE_CODEX = fileURLToPath(new URL('../../../adapter-codex/dist/test/fixtures/fake-codex.mjs', import.meta.url))
const words = (text: string) => [{ type: 'text' as const, text }]
const press = (chat: Pick<Chat, 'host' | 'path'>) => chat.host.call('workspace/open', { path: chat.path, chosen: true })
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

/** A chat whose agent was told "always" in its own session, over the scripted Codex, which keeps a released thread loaded. */
const alwaysChat = async (t: TestContext, options: { readonly afreshMs?: number } = {}, host: { readonly sendAcceptDeadlineMs?: number } = {}) => {
  const desk = await evidenceDesk(t, host)
  const home = await realpath(tempDir('hd-replaced-'))
  const path = join(home, 'storefront'), gate = join(home, 'unload.gate')
  await makeProject(path, 'notes.txt', 'the first folder\n')
  await writeFile(gate, '')
  const codexHome = join(home, 'codex')
  await mkdir(codexHome)
  desk.host.register(new CodexRuntime({ binaryPath: FAKE_CODEX, codexHome, ...options, env: {
    HARNESSDESK_CODEX_PROCESS_GROUP: randomUUID(), FAKE_CODEX_WORKSPACE: path, FAKE_CODEX_QUIET_TOOLS: '1',
    FAKE_CODEX_REMEMBERS_ALWAYS: '1', FAKE_CODEX_UNLOAD_MS: '1', FAKE_CODEX_UNLOAD_GATE: gate,
  } }))
  await desk.host.call('workspace/open', { path })
  const made = await desk.host.call('session/create', { runtime: runtimeId('codex'), options: { cwd: path } }) as Session
  const at = { runtime: made.runtime, sessionId: made.id }
  const record = () => desk.host.registry.get(at.runtime, at.sessionId)!
  // The scripted Codex gives each turn of a thread the same id, so an end is told by nothing running and nothing asked.
  const ended = () => record().running.size === 0 && record().approvals.size === 0 && record().session.turns.at(-1)?.status === 'completed'
  const say = (text: string) => desk.host.call('turn/send', { ...at, input: words(text) })
  const asked = async () => { await until(() => record().approvals.size > 0 || null, 'the agent to ask', 15_000); return [...record().approvals.values()][0]! }
  await say('first')
  const approval = await asked()
  assert.ok('options' in approval)
  await desk.host.call('approval/respond', { ...at, approvalId: approval.id,
    decision: { type: 'option', optionId: approval.options.find(option => option.intent === 'approveAlways')!.id } })
  await until(() => ended() || null, 'the first turn to end', 15_000)
  // The same command again: the session remembers the yes.
  await say('second')
  await until(() => ended() || null, 'the second turn to end without a question', 15_000)
  const replace = async () => { await rm(path, { recursive: true, force: true }); await makeProject(path, 'other.txt', 'another folder\n') }
  return { ...desk, path, at, record, say, asked, replace, unload: () => rm(gate, { force: true }) }
}

for (const rested of [false, true]) {
  test(`an “always” of the agent’s own session ends with the press${rested ? ', also where the chat was closed just before it' : ''}`, async t => {
    const chat = await alwaysChat(t)
    if (rested) await chat.host.call('session/close', chat.at)
    await chat.replace()
    await press(chat)
    let sent = false
    const reply = chat.say('after').then(() => { sent = true })
    await pause(500)
    assert.equal(sent, false, 'the reply waits while the agent still holds the session with its yes')
    assert.deepEqual(chat.record().session.status, { type: 'idle', endingEarlier: true }, 'and whoever looks is told so')
    await chat.unload()
    await reply
    assert.equal('endingEarlier' in chat.record().session.status, false)
    await chat.asked()
  })
}

test('words typed while the first reply still waits for the earlier session stay behind it, however long that is', async t => {
  const chat = await alwaysChat(t, {}, { sendAcceptDeadlineMs: 100 })
  await chat.replace()
  await press(chat)
  const queue = (text: string) => chat.host.call('turn/queue', { ...chat.at, input: words(text) }) as Promise<{ sent: boolean }>
  const first = queue('after')
  await until(() => chat.record().session.status.type === 'idle' && 'endingEarlier' in chat.record().session.status || null, 'the wait to be said', 15_000)
  // A click on the chat reads it again meanwhile; the wait is still said.
  await chat.host.call('session/read', chat.at)
  assert.deepEqual(chat.record().session.status, { type: 'idle', endingEarlier: true })
  assert.deepEqual([chat.record().running.size, chat.record().approvals.size], [0, 0], 'never over a turn or a question')
  await pause(400)
  // What a phone and the browser page go by.
  const { items } = await chat.host.call('workspace/read', {} as never) as unknown as { items: { id: string; stage: string; line: string }[] }
  assert.deepEqual(items.filter(item => item.id === `codex:${chat.at.sessionId}`).map(item => [item.stage, item.line]), [['working', 'Working']])
  assert.equal((await queue('and then')).sent, false)
  assert.match(JSON.stringify(chat.record().queue.messages.map(message => message.input)), /^\[\[\{[^[]*and then/)
  await chat.unload()
  assert.equal((await first).sent, true)
  await chat.asked()
  assert.equal(chat.record().queue.messages.length, 1, 'the end of the wait is not the end of a turn')
})

test('a quit in that wait keeps the reply, first of those that wait, for the person to send', async t => {
  const chat = await alwaysChat(t)
  await chat.replace()
  await press(chat)
  const queue = (text: string) => chat.host.call('turn/queue', { ...chat.at, input: words(text) })
  const first = queue('after').catch(() => {})
  await until(() => chat.record().session.status.type === 'idle' && 'endingEarlier' in chat.record().session.status || null, 'the wait to be said', 15_000)
  await queue('and then')
  await chat.stop()
  // At once, not when the minute would have been over.
  await Promise.race([first, pause(5_000).then(() => assert.fail('the wait outlived the desk'))])
  const index = new SessionIndex(join(chat.stateDir, 'sessions.sqlite'))
  const kept = index.savedReplies().find(one => String(one.id) === String(chat.at.sessionId))?.queue
  index.close()
  assert.deepEqual([kept?.status, kept?.messages.map(message => message.input.map(part => part.type === 'text' ? part.text : '').join(''))], ['paused', ['after', 'and then']])
})

test('where the agent does not let go of its session the reply is refused in words to act on, and goes later', async t => {
  const chat = await alwaysChat(t, { afreshMs: 300 })
  await chat.replace()
  await press(chat)
  for (const time of ['first', 'second']) await assert.rejects(chat.say('after'), /its earlier session has not ended yet\. Try again in a minute, or restart HarnessDesk\./, time)
  await chat.unload()
  await pause(500)
  await chat.say('after')
  await chat.asked()
})

test('a copy made before the press is refused, and nothing is made', async t => {
  const chat = await replacedChat(t)
  await chat.replace()
  chat.runtime.lastForkOptions = null
  await assert.rejects(chat.host.call('session/fork', chat.at), CHANGED)
  await assert.rejects(chat.host.call('session/fork', { ...chat.at, options: { cwd: chat.path } }), CHANGED)
  assert.equal(chat.runtime.lastForkOptions, null, 'the agent was never asked')
  // Somewhere else is the person's own choice of a folder.
  await chat.host.call('session/fork', { ...chat.at, options: { cwd: chat.repo.dir } })
  await press(chat)
  await chat.host.call('session/fork', chat.at)
})

test('“Continue in a copy” from a phone is refused before the press, and its key is free after', async t => {
  const chat = await replacedChat(t)
  await chat.replace()
  const ask = { id: `${chat.at.runtime}:${chat.at.sessionId}`, text: 'go on', key: '0b9d4c1e-3a7f-4e2b-8c55-91d2a6f7e003', phone: 'phone-1', device: { id: 'phone:phone-1', label: 'Jane’s phone' } } as never
  const copy = () => chat.host.call('workspace/session/continueInCopy', ask) as Promise<{ id: string; code?: string; problem?: string }>
  // Said as a refusal, not as something that may have been done already.
  await assert.rejects(copy(), CHANGED)
  await press(chat)
  const made = await copy()
  assert.equal(made.problem, undefined)
  assert.ok(made.id && made.id !== `${chat.at.runtime}:${chat.at.sessionId}`)
})

const walkthroughOf = async (chat: Chat, id: string): Promise<string> => {
  const directory = join(chat.stateDir, 'walkthroughs')
  const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
  const file = join(directory, `${hash([JSON.stringify([chat.at.runtime, id]), false])}.json`)
  await mkdir(directory, { recursive: true })
  await writeFile(file, JSON.stringify({ change: 'old', omitted: 0, stops: [{ title: 'Old', text: 'Old words', places: [] }] }))
  return file
}
const allowed = async (chat: Chat, id: string) => {
  const at = { runtime: chat.at.runtime, sessionId: sessionId(id) }
  await chat.host.call('session/options/set', { ...at, optionId: HOST_APPROVALS_OPTION_ID, value: 'allow' })
  await chat.host.call('turn/send', { ...at, input: words('allowed') })
  chat.runtime.sessions.get(at.sessionId)!.finish()
  await until(async () => savedApprovals(chat, id) === 'allow' || null, 'the Allow to be saved', 15_000)
}
const savedApprovals = (chat: Chat, id: string): string | undefined => {
  const file = join(chat.stateDir, 'session-picks.json')
  if (!existsSync(file)) return undefined
  const entries = (JSON.parse(readFileSync(file, 'utf8')) as { entries: { sessionId: string; picks: Record<string, string> }[] }).entries
  return entries.find(one => one.sessionId === id)?.picks[HOST_APPROVALS_OPTION_ID]
}

test('Ask is saved and the walkthrough is dropped before the chat is given the new folder', async t => {
  const chat = await replacedChat(t)
  chat.runtime.hostApprovalsOffered = true
  await allowed(chat, chat.at.sessionId)
  const file = await walkthroughOf(chat, chat.at.sessionId)
  await chat.replace()
  let atSaving: unknown
  const move = SessionIndex.prototype.moveToFolder
  t.mock.method(SessionIndex.prototype, 'moveToFolder', function (this: SessionIndex, rows: Parameters<typeof move>[0]) {
    if (rows.length) atSaving = { approvals: savedApprovals(chat, chat.at.sessionId), walkthrough: existsSync(file) }
    return move.call(this, rows)
  })
  await press(chat)
  assert.deepEqual(atSaving, { approvals: 'ask', walkthrough: false })
})

test('a quick reply asks again while another chat of the folder is still closing', async t => {
  const chat = await replacedChat(t)
  chat.runtime.hostApprovalsOffered = true
  const slow = await chat.host.call('session/create', { runtime: chat.at.runtime, options: { cwd: chat.path } }) as Session
  await chat.host.call('turn/send', { runtime: chat.at.runtime, sessionId: slow.id, input: words('hello') })
  chat.runtime.sessions.get(slow.id)!.finish()
  await allowed(chat, chat.at.sessionId)
  const live = chat.runtime.sessions.get(slow.id)!, close = live.close.bind(live)
  let letGo = (): void => {}
  const held = new Promise<void>(resolve => { letGo = resolve })
  live.close = async () => { await held; await close() }
  await chat.replace()
  const pressing = press(chat)
  try {
    await until(() => chat.host.registry.get(chat.at.runtime, chat.at.sessionId)!.live === null || null, 'the quick chat to be let go', 15_000)
    await chat.say('at once')
    assert.equal(chat.live().options().find(option => option.id === HOST_APPROVALS_OPTION_ID)?.currentValue, 'ask')
  } finally { letGo(); await pressing }
})

test('a live chat that changed agents comes along like any other, and takes a reply', async t => {
  const chat = await replacedChat(t)
  const target = new FakeRuntime({ id: runtimeId('second') })
  chat.host.register(target)
  await chat.host.call('session/switchAgent', { ...chat.at, targetRuntime: target.info.id, attemptId: 'switch-one' })
  const now = (await chat.host.call('session/conversation', chat.at))!.segments.at(-1)!
  const at = { runtime: runtimeId(now.runtime), sessionId: sessionId(now.sessionId) }
  await chat.host.call('turn/send', { ...at, input: words('before') })
  target.sessions.get(at.sessionId)!.finish()
  const opens = target.resumes
  await chat.replace()
  await assert.rejects(chat.host.call('turn/send', { ...at, input: words('too soon') }), CHANGED)
  await press(chat)
  assert.equal(chat.host.registry.get(at.runtime, at.sessionId)!.live, null, 'its session ended with the press')
  await chat.host.call('turn/send', { ...at, input: words('after') })
  assert.equal(target.resumes, opens + 1, 'and the reply opened it again, at its own agent')
})

test('an ordinary open asks Git nothing about saved subfolders, and a press only about those replaced', async t => {
  const chat = await replacedChat(t)
  const subfolders = ['one', 'two', 'three'].map(name => join(chat.path, name))
  for (const cwd of subfolders) {
    await mkdir(cwd)
    const made = await chat.host.call('session/create', { runtime: chat.at.runtime, options: { cwd } }) as Session
    await chat.host.call('turn/send', { runtime: chat.at.runtime, sessionId: made.id, input: words('hello') })
    chat.runtime.sessions.get(made.id)!.finish()
  }
  const askedAbout = async (run: () => Promise<unknown>): Promise<string[]> => {
    const trace = tempDir('hd-git-trace-')
    process.env['GIT_TRACE2_EVENT'] = trace
    try { await run() } finally { delete process.env['GIT_TRACE2_EVENT'] }
    const starts = await Promise.all((await readdir(trace)).map(async file => {
      const start = (await readFile(join(trace, file), 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line) as { event: string; argv?: string[] }).find(one => one.event === 'start')
      return start?.argv ?? []
    }))
    return subfolders.filter(cwd => starts.some(argv => argv.includes(cwd) && argv.includes('--show-toplevel')))
  }
  // A turn that ended looks for its own commits in its folder. That is over before the opens are measured.
  const quiet = () => new Promise(resolve => setTimeout(resolve, 200)), until = Date.now() + 10_000
  while ((await askedAbout(quiet)).length > 0) assert.ok(Date.now() < until, 'the finished turns still ask Git')
  assert.deepEqual(await askedAbout(() => press(chat)), [])
  await rm(subfolders[1]!, { recursive: true })
  await writeFile(join(chat.path, 'filler'), '')
  await mkdir(join(chat.path, 'spare'))
  await mkdir(subfolders[1]!)
  assert.deepEqual(await askedAbout(() => press(chat)), [subfolders[1]])
})
