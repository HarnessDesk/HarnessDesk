import assert from 'node:assert/strict'
import { mkdir, readFile, rm, rmdir, writeFile } from 'node:fs/promises'
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { ManagerError, NAME_CHATS_PREFERENCE, type AccountStatus, runtimeId, sessionId, sessionLabel, type ManagerSessionOptions, type ModelInfo, type Session, type SessionId, type SessionOptions, type SessionSummary, type UserContent } from '@harnessdesk/protocol'

import { Host, Logger, StateStore, serve } from '../src/index.js'
import { cheapestModel, nameFromAnswer } from '../src/chat-namer.js'
import { ChatNames, ChatNamingUsage } from '../src/chat-names.js'
import { nearlySpent } from '../src/usage/limit-reading.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { Client } from './fixtures/harness.js'
import { tempDir } from './scratch.js'
import { WORK } from './fixtures/work-folder.js'

/**
 * A name from the chat's own agent, asked for once after the first answer. What is held here: it is asked quietly, of
 * nobody else, at most twice, and a name the person or the agent gave is never touched.
 */

const silent = new Logger('test', { level: 'error', console: false })

const MODELS: readonly ModelInfo[] = [
  { id: 'big', displayName: 'Big', reasoningLevels: [], supportsImages: false, isDefault: true },
  { id: 'small', aliasOf: 'claude-small-9', displayName: 'Small', reasoningLevels: [], supportsImages: false },
  { id: 'gone', displayName: 'Gone', reasoningLevels: [], supportsImages: false, hidden: true },
]
/** USD per million tokens, the way a person writes prices down for the desk. */
const PRICES = { 'claude-small-9': { input: 1, output: 5 }, big: { input: 5, output: 25 }, gone: { input: 0.1, output: 0.1 } }

interface Asked { readonly options: ManagerSessionOptions; readonly text: string; readonly inFolder: readonly string[] }

class NamingRuntime extends FakeRuntime {
  readonly asked: Asked[] = []
  opened = 0
  closed = 0
  /** Whether a question goes out by the account the chat itself uses; null for an agent that cannot say. */
  sameAccount: boolean | (() => boolean) = true
  /** Who is signed in to it; null for an agent that could not say. */
  signedIn: string | null = 'dev@example.com'
  looked = 0
  override async getAccount(): Promise<AccountStatus> {
    this.looked += 1
    if (this.signedIn === null) throw new Error('Nobody can say.')
    return { accounts: [{ kind: 'subscription', label: 'Subscription', email: this.signedIn }], signInMethods: [] } as unknown as AccountStatus
  }
  readonly askedAbout: { readonly id: SessionId; readonly cwd: string | null }[] = []
  async managerSharesAccount(chat: { readonly id: SessionId; readonly cwd: string | null }): Promise<boolean> {
    this.askedAbout.push(chat)
    return typeof this.sameAccount === 'boolean' ? this.sameAccount : this.sameAccount()
  }
  /** What the agent answers to the next question; a function may take its time, or fail. */
  answer: string | (() => Promise<string>) = 'Checkout total rounding'
  async openManager(options: ManagerSessionOptions) {
    this.opened += 1
    return {
      model: options.model ?? 'big', ended: null,
      usage: () => ({ inputTokens: 900, cachedInputTokens: 100, outputTokens: 12 }),
      turn: async (text: string) => {
        if (options.mayBegin && !await options.mayBegin()) throw new ManagerError('stopped', 'Nobody may be asked.', 'away')
        this.asked.push({ options, text, inFolder: readdirSync(options.cwd) })
        return { text: typeof this.answer === 'string' ? this.answer : await this.answer() }
      },
      close: async () => { this.closed += 1 },
    }
  }
}

const desk = async (t: TestContext, given: { readonly nameHistory?: boolean; readonly quiet?: boolean; readonly preferences?: Record<string, unknown>; readonly provider?: string | null; readonly here?: boolean; readonly stateDir?: string; readonly settleMs?: number; readonly models?: readonly ModelInfo[] } = {}) => {
  const stateDir = given.stateDir ?? tempDir('hd-chat-naming-')
  await writeFile(join(stateDir, 'pricing.json'), JSON.stringify(PRICES))
  const runtime = new NamingRuntime({ capabilities: { nameHistory: given.nameHistory ?? false, account: true }, models: given.models ?? MODELS, ...(given.provider === undefined ? {} : { provider: given.provider }) })
  if (given.quiet !== false) Object.assign(runtime, { info: { ...runtime.info, manager: { how: 'Nothing to use.' } } })
  let waiting = 0
  const host = new Host({ logger: silent, state: new StateStore(join(stateDir, 'state.json')), version: '9.9.9', chatNaming: { settleMs: given.settleMs ?? 5, askMs: 2_000, waiting: chats => { waiting = chats } } })
  host.register(runtime)
  await host.start()
  const server = await serve({ host, logger: silent, port: 0 }), client = await Client.connect(server)
  let open = true
  const close = async () => { if (open) { open = false; client.close(); await server.close(); await host.dispose() } }
  t.after(close)
  if (given.preferences) await client.call('app/state/set', { patch: given.preferences })
  if (given.here !== false) await client.call('app/here', {})
  const start = async (more: Partial<SessionOptions> = {}): Promise<SessionId> => (await client.call('session/create', { runtime: runtime.info.id, options: { cwd: WORK, ...more } }) as { id: SessionId }).id
  const say = async (id: SessionId, text: string | UserContent, answer: string | null = 'Done, the total is rounded once.') => {
    await client.call('turn/send', { runtime: runtime.info.id, sessionId: id, input: [typeof text === 'string' ? { type: 'text', text } : text] })
    const session = runtime.sessions.get(String(id))!
    if (answer === null) await session.interrupt()
    else session.answer(answer)
  }
  const row = async (id: SessionId) => (await client.call('session/index', {}) as { data: readonly SessionSummary[] }).data.find(one => one.id === id)
  /** Until no chat waits for a question or is in one: a turn's end counts a chat in before `say` returns. */
  const quiet = () => until('every question over', () => waiting === 0)
  return { host, client, runtime, stateDir, start, say, row, close, quiet,
    label: async (id: SessionId) => { const one = await row(id); return sessionLabel(one ?? {}) } }
}

const until = async (what: string, done: () => boolean | Promise<boolean>): Promise<void> => {
  for (const end = Date.now() + 5_000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 10))) if (await done()) return
  assert.fail(`never happened: ${what}`)
}

test('after the first answer a chat gets the name its own agent gives it', async t => {
  const { runtime, start, say, label, row, stateDir, client, quiet } = await desk(t)
  const id = await start()
  await say(id, 'Hi, can you please fix the checkout total, it rounds twice and the customers complain')
  assert.equal(await label(id), 'Fix the checkout total, it rounds twice', 'the person’s own words name it at once')
  const before = await row(id)
  await until('the name', async () => await label(id) === 'Checkout total rounding')
  assert.equal((await row(id))?.updatedAt, before?.updatedAt, 'a name that comes later moves nothing in a list')
  assert.ok(client.events.some(one => one.type === 'session/title' && one.title === 'Checkout total rounding'), 'and an open window hears of it')

  const [question] = runtime.asked
  assert.equal(question?.options.model, 'small', 'the cheapest model the agent offers, a hidden one left out')
  assert.deepEqual(question?.options.tools, [])
  assert.notEqual(question?.options.cwd, WORK)
  assert.deepEqual(question!.inFolder, [], 'an empty folder, not the project')
  assert.equal(existsSync(question!.options.cwd), false, 'and gone afterwards')
  assert.match(question!.text, /rounds twice and the customers complain/)
  assert.match(question!.text, /rounded once/)
  assert.equal(runtime.closed, 1, 'nothing is left running')

  await say(id, 'and add a test')
  await quiet()
  assert.equal(runtime.asked.length, 1, 'once per chat')
  assert.equal(await label(id), 'Checkout total rounding')
  const kept = JSON.parse(await readFile(join(stateDir, 'chat-names.json'), 'utf8')) as { entries: unknown[] }
  assert.deepEqual(kept.entries, [{ runtime: 'fake', sessionId: id, tries: 1, name: 'Checkout total rounding' }])
})

test('the name is there after a restart, and in a list the agent answers', async t => {
  const first = await desk(t, { nameHistory: true })
  const id = await first.start()
  await first.say(id, 'fix the checkout total')
  await until('the name', async () => await first.label(id) === 'Checkout total rounding')
  await first.close()
  const again = await desk(t, { nameHistory: true, stateDir: first.stateDir })
  assert.equal(await again.label(id), 'Checkout total rounding')
  again.runtime.history.push({ id, runtime: again.runtime.info.id, title: null, preview: 'fix the checkout total', cwd: WORK, status: { type: 'idle' }, createdAt: 1, updatedAt: 2 })
  const listed = await again.client.call('session/list', { runtime: again.runtime.info.id }) as { data: readonly SessionSummary[] }
  assert.equal(listed.data.find(one => one.id === id)?.title, 'Checkout total rounding')
})

test('a chat the person named is not asked about, and a rename while the agent thinks wins', async t => {
  for (const nameHistory of [false, true]) {
    const { client, runtime, start, say, label, quiet } = await desk(t, { nameHistory })
    const named = await start()
    await say(named, 'fix the checkout total', null)
    await client.call('session/setTitle', { runtime: runtime.info.id, sessionId: named, title: 'Mine' })
    await say(named, 'go on')
    await quiet()
    assert.equal(runtime.asked.length, 0)

    let answer = (_text: string): void => {}
    runtime.answer = () => new Promise<string>(resolve => { answer = resolve })
    const during = await start()
    await say(during, 'fix the login page')
    await until('the question', () => runtime.asked.length === 1)
    await client.call('session/setTitle', { runtime: runtime.info.id, sessionId: during, title: 'Also mine' })
    answer('Login page repair')
    await quiet()
    assert.equal(await label(during), 'Also mine')
    await say(during, 'thanks')
    await quiet()
    assert.equal(runtime.asked.length, 1, 'and it is not asked about again')
  }
})

/** The first message, and two names for it that read like it: one goes on from it, one is only its beginning. */
const ASK = 'Release note for 2.14 with the fixes since the last one, for the people who write in and ask'
const LONGER = 'Release note for 2.14 with the fixes since the last one, for the people who write in and ask, and who helped'
const BEGINNING = 'Release note for 2.14 with the fixes since the last one'

test('a name the person gave is shown however it begins, in the list, in the chat and after a restart', async t => {
  for (const nameHistory of [false, true]) for (const title of [LONGER, BEGINNING, ASK]) {
    const first = await desk(t, { nameHistory, quiet: false }), at = { runtime: first.runtime.info.id }
    const id = await first.start(), said = `${nameHistory} ${title}`
    await first.say(id, ASK)
    const short = await first.label(id)
    assert.notEqual(short, title)
    await first.client.call('session/setTitle', { ...at, sessionId: id, title })
    assert.equal(await first.label(id), title, said)
    const read = await first.client.call('session/read', { ...at, sessionId: id }) as Session
    assert.equal(sessionLabel(read), title, `${said}: the chat itself`)
    const search = async () => (await first.client.call('transcripts/searchPage', { query: 'release note', namesOnly: true }) as { named?: readonly SessionSummary[] }).named?.map(one => sessionLabel(one))
    assert.deepEqual(await search(), [title], `${said}: a search`)
    await first.close()

    const again = await desk(t, { nameHistory, quiet: false, stateDir: first.stateDir })
    assert.equal(await again.label(id), title, `${said}: after a restart`)
    // What the agent lists it by does not take the name away, nor lends it the mark.
    again.runtime.history.push({ id, runtime: at.runtime, title: nameHistory ? title : `${ASK} And more of it.`, preview: ASK, cwd: WORK, status: { type: 'idle' }, createdAt: 1, updatedAt: 2 })
    const listed = (await again.client.call('session/list', at) as { data: readonly SessionSummary[] }).data.find(one => one.id === id)
    assert.equal(sessionLabel(listed ?? {}), title, `${said}: in the agent’s own list`)

    await again.client.call('session/setTitle', { ...at, sessionId: id, title: '' })
    assert.equal((await again.row(id))?.named, undefined, `${said}: taken back`)
    assert.equal(await again.label(id), short)
  }
})

test('an agent that lists a chat by its whole message names nothing, also once the person took a name back', async t => {
  const whole = 'Release note for 2.14 with every fix since the last one and the names of those who helped'
  const { host, client, runtime, start, say, row, label } = await desk(t, { quiet: false }), at = { runtime: runtime.info.id }
  const id = await start()
  await say(id, 'Release note for 2.14\nwith every fix since the last one and the names of those who helped')
  runtime.emit({ type: 'session/title', sessionId: id, title: whole })
  assert.equal(await label(id), 'Release note for 2.14')
  assert.ok(client.events.every(one => one.type !== 'session/title' || one.named === undefined))
  // The same words, once somebody chose them, are a name, and are the message again when they are taken back.
  await client.call('session/setTitle', { ...at, sessionId: id, title: whole })
  assert.equal(await label(id), whole)
  assert.equal(host.chatTitle(at.runtime, id), whole)
  await client.call('session/setTitle', { ...at, sessionId: id, title: '' })
  runtime.emit({ type: 'session/title', sessionId: id, title: whole })
  assert.equal((await row(id))?.named, undefined)
  assert.equal(await label(id), 'Release note for 2.14')
  // An agent that has names says nothing where nobody gave one, so what it does say is taken for a name.
  const named = await desk(t, { quiet: false, nameHistory: true }), other = await named.start()
  await named.say(other, 'Release note for 2.14')
  named.runtime.emit({ type: 'session/title', sessionId: other, title: whole })
  assert.equal(await named.label(other), whole)
  assert.ok(named.client.events.some(one => one.type === 'session/title' && one.named === true))
})

test('a system notification calls a chat what the list calls it', async t => {
  const first = await desk(t, { quiet: false }), at = { runtime: first.runtime.info.id }, id = await first.start()
  await first.say(id, ASK)
  first.runtime.emit({ type: 'session/title', sessionId: id, title: 'Notes about a release' })
  assert.equal(first.host.chatTitle(at.runtime, id), 'Notes about a release')
  await first.client.call('session/setTitle', { ...at, sessionId: id, title: 'Mine' })
  assert.equal(first.host.chatTitle(at.runtime, id), 'Mine')
  assert.equal(first.host.chatTitle(at.runtime, sessionId('nobody')), null)
})

test('names from before the mark was kept are known where they go on past the message, and a backup carries the rest', async t => {
  for (const nameHistory of [false, true]) {
    const first = await desk(t, { quiet: false, nameHistory }), at = { runtime: first.runtime.info.id }
    const longer = await first.start(), beginning = await first.start()
    for (const [id, title] of [[longer, LONGER], [beginning, BEGINNING]] as const) {
      await first.say(id, ASK)
      await first.client.call('session/setTitle', { ...at, sessionId: id, title })
    }
    const backup = await first.host.call('backup/export', {})
    assert.deepEqual(backup.chosenNames, [{ ...at, sessionId: longer, name: LONGER }, { ...at, sessionId: beginning, name: BEGINNING }])
    await first.close()

    const other = await desk(t, { quiet: false, nameHistory }), told = [null, { ...at, sessionId: 'x' }, { runtime: 'a b', sessionId: 'x', name: 'n' }]
    await other.host.call('backup/import', { backup: { ...backup, chosenNames: [...told, ...backup.chosenNames!] as never } })
    // An agent that has names keeps them itself, and lists the chat by them here too.
    if (nameHistory) for (const [id, title] of [[longer, LONGER], [beginning, BEGINNING]] as const)
      other.runtime.history.push({ id, ...at, title, preview: ASK, cwd: WORK, status: { type: 'idle' }, createdAt: 1, updatedAt: 2 })
    const listed = async (id: SessionId) => sessionLabel(nameHistory
      ? (await other.client.call('session/list', at) as { data: readonly SessionSummary[] }).data.find(one => one.id === id) ?? {} : await other.row(id) ?? {})
    assert.equal(await listed(longer), LONGER)
    assert.equal(await listed(beginning), BEGINNING, 'the words were chosen, and the backup says so')

    await rm(join(first.stateDir, 'chat-names.json'))
    const again = await desk(t, { quiet: false, nameHistory, stateDir: first.stateDir })
    assert.equal(await again.label(longer), LONGER)
    assert.notEqual(await again.label(beginning), BEGINNING, 'nothing tells it from a line the desk took')
  }
})

test('words that could not be written are written with the next ones, also when they are the same', async () => {
  const folder = tempDir('hd-chat-names-'), path = join(folder, 'chat-names.json'), names = new ChatNames(path)
  await names.load()
  const one = { runtime: runtimeId('fake'), id: sessionId('one'), name: 'Mine' }
  await mkdir(path)
  await assert.rejects(names.give([one]))
  assert.equal(names.given(one.runtime, one.id), 'Mine')
  await rmdir(path)
  await names.give([one])
  const kept = new ChatNames(path)
  await kept.load()
  assert.equal(kept.given(one.runtime, one.id), 'Mine')
  // Two at once, of which only the first could be written: the second is not taken for written with it.
  const second = { ...one, id: sessionId('two'), name: 'Second' }
  const written = names.give([{ ...one, name: 'First' }]), refused = assert.rejects(names.give([second]))
  await written
  rmSync(path)
  mkdirSync(path)
  await refused
  await rmdir(path)
  await names.give([second])
  const after = new ChatNames(path)
  await after.load()
  assert.deepEqual([after.given(one.runtime, one.id), after.given(one.runtime, second.id)], ['First', 'Second'])
})

test('words from a backup leave what is known of the chat here as it is', async () => {
  const names = new ChatNames(join(tempDir('hd-chat-names-'), 'chat-names.json')), at = [runtimeId('fake'), sessionId('one')] as const
  await names.load()
  await names.asking(...at)
  await names.keep(...at, 'Its agent’s name')
  await names.restore([{ runtime: 'fake', sessionId: 'one', name: ' Mine ' }])
  assert.deepEqual([names.nameOf(...at), names.tries(...at), names.settled(...at), names.given(...at)], ['Its agent’s name', 1, false, 'Mine'])
  // Also when the agent names it again.
  await names.keep(...at, 'Another of its agent’s')
  await names.restore([{ runtime: 'fake', sessionId: 'one', name: 'Another' }])
  assert.equal(names.given(...at), 'Mine')
})

test('a name the agent gives by itself stands, whenever it comes', async t => {
  const { runtime, start, say, label, quiet } = await desk(t)
  const own = await start()
  await say(own, 'fix the checkout total')
  runtime.emit({ type: 'session/title', sessionId: own, title: 'The agent’s own name' })
  await quiet()
  assert.equal(runtime.asked.length, 0, 'it named the chat before anybody asked')
  const late = await start()
  await say(late, 'fix the login page')
  await until('the name', async () => await label(late) === 'Checkout total rounding')
  runtime.emit({ type: 'session/title', sessionId: late, title: 'Login page repair' })
  assert.equal(await label(late), 'Login page repair')
  // One that only says the person's message again is no name.
  const echoed = await start()
  const message = 'please fix the search page, it forgets the filter whenever somebody goes back'
  await say(echoed, message)
  await until('the name', async () => await label(echoed) === 'Checkout total rounding')
  runtime.emit({ type: 'session/title', sessionId: echoed, title: message })
  assert.equal(await label(echoed), 'Checkout total rounding')
})

test('nobody is asked where it is switched off, where the agent cannot be asked quietly, or where it could reach another vendor', async t => {
  for (const [why, given] of [
    ['off', { preferences: { [NAME_CHATS_PREFERENCE]: false } }],
    ['no quiet session', { quiet: false }],
    ['a provider nobody can tell', { provider: null }],
    ['nobody at the desk', { here: false }],
  ] as const) {
    const { runtime, start, say, label, quiet } = await desk(t, given)
    const id = await start()
    await say(id, 'fix the checkout total')
    await quiet()
    assert.equal(runtime.opened, 0, why)
    assert.equal(await label(id), 'Fix the checkout total', why)
  }
})

test('nobody is asked unless the question goes out by the account the chat itself uses', async t => {
  const { runtime, start, say, label, quiet } = await desk(t)
  runtime.sameAccount = false
  const id = await start()
  await say(id, 'fix the checkout total')
  await quiet()
  assert.equal(runtime.opened, 0)
  assert.equal(await label(id), 'Fix the checkout total')
  assert.deepEqual(runtime.askedAbout[0], { id, cwd: WORK })
  // It changed while the agent started: the words stay here.
  let looks = 0
  runtime.sameAccount = () => { looks += 1; return looks === 1 }
  await say(await start(), 'fix the login page')
  await quiet()
  assert.equal(runtime.opened, 1)
  assert.equal(runtime.asked.length, 0)
  // An agent that cannot say is not asked either.
  const other = await desk(t)
  Object.assign(other.runtime, { managerSharesAccount: undefined })
  await other.say(await other.start(), 'fix the checkout total')
  await other.quiet()
  assert.equal(other.runtime.opened, 0)
})

test('nobody is asked when somebody else signed in after the answer, or when nobody can say who', async t => {
  const { runtime, start, say, label, quiet } = await desk(t, { settleMs: 150 })
  const id = await start(), before = runtime.looked
  await say(id, 'fix the checkout total')
  await until('a look at who gave the answer', () => runtime.looked > before)
  runtime.signedIn = 'other@example.com'
  await quiet()
  assert.equal(runtime.asked.length, 0)
  assert.equal(await label(id), 'Fix the checkout total')
  // The one it changed to answers the next message, and may be asked: the agent itself did nothing wrong.
  await say(id, 'and add a test')
  await quiet()
  assert.equal(runtime.asked.length, 1)

  runtime.signedIn = null
  const opened = runtime.opened
  await say(await start(), 'fix the login page')
  await quiet()
  assert.equal(runtime.opened, opened)
})

test('a greeting is not what a chat is about: the question waits for the first message that is', async t => {
  const { runtime, start, say, label, quiet } = await desk(t), id = await start()
  await say(id, 'hi', 'Hello! What can I do for you?')
  await quiet()
  assert.equal(runtime.opened, 0)
  await say(id, 'fix the checkout total', 'Done, the total is rounded once.')
  await quiet()
  assert.equal(await label(id), 'Checkout total rounding')
  assert.match(runtime.asked[0]!.text, /fix the checkout total/)
  assert.match(runtime.asked[0]!.text, /rounded once/)
  assert.doesNotMatch(runtime.asked[0]!.text, /What can I do/)
})

test('an agent that did not hear the question because of who is there is not left alone for it', async t => {
  for (const what of ['away', 'account']) {
    const { runtime, start, say, quiet } = await desk(t)
    runtime.answer = () => Promise.reject(new ManagerError(what === 'away' ? 'stopped' : 'not-held', 'Not now.', what))
    await say(await start(), 'fix the checkout total')
    await quiet()
    assert.equal(runtime.opened, 1)
    await say(await start(), 'fix the login page')
    await quiet()
    assert.equal(runtime.opened, 2, what)
  }
})

test('a chat that changed agents keeps its name, and nobody is asked about it again', async t => {
  const { host, client, runtime, start, say, row, quiet } = await desk(t)
  const second = new NamingRuntime({ id: 'second', capabilities: { nameHistory: false, account: true }, models: MODELS } as never)
  Object.assign(second, { info: { ...second.info, manager: { how: 'Nothing to use.' } } })
  host.register(second)
  await second.start()
  const id = await start()
  await say(id, 'fix the checkout total', null)
  await client.call('session/setTitle', { runtime: runtime.info.id, sessionId: id, title: 'Mine' })
  const line = await client.call('session/switchAgent', { runtime: runtime.info.id, sessionId: id, targetRuntime: second.info.id, attemptId: 'switch-one' }) as { segments: readonly { sessionId: SessionId }[] }
  const next = line.segments.at(-1)!.sessionId
  await client.call('turn/send', { runtime: second.info.id, sessionId: next, input: [{ type: 'text', text: 'go on' }] })
  second.sessions.get(String(next))!.answer('Done.')
  await quiet()
  assert.equal(second.asked.length + runtime.asked.length, 0)
  // Nor does a name the new agent gives by itself reach a window or a notification.
  second.emit({ type: 'session/title', sessionId: next, title: 'The second agent’s name' })
  await until('the row', async () => (await row(next))?.title === 'Mine')
  const said = client.events.filter(one => one.type === 'session/title' && (one as { sessionId: SessionId }).sessionId === next).map(one => (one as { title: string }).title)
  assert.deepEqual([...new Set(said)], ['Mine'])
})

test('an agent close to its limit is not asked', async () => {
  const lane = (usedPercent: number) => ({ id: 'week', label: 'Week', usedPercent, windowMinutes: 10_080, resetsAt: null })
  const report = (usedPercent: number) => ({ runtime: 'fake', lanes: [lane(usedPercent)], reached: null, credits: null, fetchedAt: 1, staleAfterMs: 60_000, error: null }) as never
  assert.equal(nearlySpent(report(94), null, 95), false)
  assert.equal(nearlySpent(report(95), null, 95), true)
  assert.equal(nearlySpent(null, null, 95), false)
})

test('the second try leaves the model to the agent, and a model that can think less is asked to', async t => {
  const { runtime, start, say, quiet } = await desk(t, { models: MODELS.map(model => ({ ...model, reasoningLevels: [{ id: 'low', label: 'Low' }, { id: 'high', label: 'High' }] })) })
  runtime.answer = 'Untitled'
  const id = await start()
  await say(id, 'fix the checkout total')
  await quiet()
  await say(id, 'and add a test')
  await quiet()
  assert.deepEqual(runtime.asked.map(one => one.options.model), ['small', undefined])
  assert.deepEqual(runtime.asked.map(one => one.options.effort), ['low', 'low'])
  assert.notEqual(runtime.asked[0]!.options.cwd, runtime.asked[1]!.options.cwd, 'a fresh folder each time')
})

test('a chat opened apart from the agent’s own sign-in and history is not asked about', async t => {
  const { runtime, start, say, quiet } = await desk(t)
  await say(await start({ ephemeral: true }), 'fix the checkout total')
  await quiet()
  assert.equal(runtime.opened, 0)
})

test('a Team’s seat is never asked about', async t => {
  const { client, runtime, stateDir, start, say, quiet } = await desk(t), root = join(stateDir, 'acme-api')
  await mkdir(join(stateDir, 'agents', 'fixer'), { recursive: true })
  await writeFile(join(stateDir, 'agents', 'fixer', 'AGENT.md'), ['---', 'name: Fixer', 'ceiling: read', `prefer: [${runtime.info.id}]`, '---', 'Fix the thing.', ''].join('\n'))
  await mkdir(root)
  await client.call('workspace/open', { path: root })
  const goal = await client.call('goal/create', { root, sentence: 'Fix the pause' }) as { goal: { id: string } }
  const card = await client.call('team/add', { room: goal.goal.id, title: 'Pause on blur' }) as { id: string }
  const seat = await client.call('goal/seat', { goal: goal.goal.id, card: card.id, agent: 'fixer' }) as { session: { sessionId: SessionId } }
  await say(seat.session.sessionId, 'fix the pause on blur')
  await quiet()
  assert.equal(runtime.asked.length, 0)
  await say(await start(), 'fix the checkout total')
  await until('a chat of the person’s own is asked about', () => runtime.asked.length === 1)
})

test('a chat begun with only a picture gets its name from the answer', async t => {
  const { runtime, start, say, label } = await desk(t)
  const id = await start()
  await say(id, { type: 'image', url: 'data:image/png;base64,iVBORw0KGgo=' }, 'The footer covers the cookie banner on this page.')
  assert.equal(await label(id), 'Untitled session')
  await until('the name', async () => await label(id) === 'Checkout total rounding')
  assert.match(runtime.asked[0]!.text, /covers the cookie banner/)
})

test('a question that gives no name is asked once more, later, and never a third time', async t => {
  const { runtime, start, say, label, quiet } = await desk(t)
  runtime.answer = 'Sorry, I cannot help with that.'
  const id = await start()
  await say(id, 'fix the checkout total')
  await until('the first question', () => runtime.asked.length === 1)
  await quiet()
  assert.equal(runtime.asked.length, 1, 'not again by itself')
  await say(id, 'go on')
  await until('the second question', () => runtime.asked.length === 2)
  await quiet()
  await say(id, 'go on')
  await quiet()
  assert.equal(runtime.asked.length, 2)
  assert.equal(await label(id), 'Fix the checkout total')
})

test('an agent that could not answer is left alone for a while, whichever chat asks', async t => {
  const { runtime, start, say, stateDir, quiet } = await desk(t)
  runtime.answer = async () => { throw new ManagerError('limit', 'Used up.') }
  for (const text of ['fix the checkout total', 'fix the login page', 'fix the footer']) await say(await start(), text)
  await until('the question', () => runtime.asked.length === 1)
  await quiet()
  assert.equal(runtime.opened, 1)
  assert.equal(runtime.closed, 1)
  const kept = JSON.parse(await readFile(join(stateDir, 'chat-names.json'), 'utf8')) as { entries: { tries: number }[] }
  assert.equal(kept.entries.length, 1, 'a chat nobody was asked about has used no try')
})

test('an archived chat and one that was deleted keep nothing, and a chat with no answer yet waits for one', async t => {
  const { client, runtime, start, say, stateDir, quiet } = await desk(t, { settleMs: 600 })
  const archived = await start()
  await say(archived, 'fix the checkout total')
  await client.call('session/archive', { runtime: runtime.info.id, sessionId: archived, archived: true })
  const stopped = await start()
  await say(stopped, 'fix the login page', null)
  await quiet()
  assert.equal(runtime.asked.length, 0)
  await say(stopped, 'go on')
  await until('the question', () => runtime.asked.length === 1)
  assert.match(runtime.asked[0]!.text, /fix the login page/, 'the first message says what the chat is about')
  await quiet()
  await client.call('session/delete', { runtime: runtime.info.id, sessionId: stopped })
  const kept = JSON.parse(await readFile(join(stateDir, 'chat-names.json'), 'utf8')) as { entries: unknown[] }
  assert.deepEqual(kept.entries, [])
})

test('a desk that closes in the middle of a question ends it and names nothing', async t => {
  const { host, runtime, start, say, stateDir } = await desk(t)
  runtime.answer = () => new Promise<string>(() => {})
  await say(await start(), 'fix the checkout total')
  await until('the question', () => runtime.asked.length === 1)
  const began = Date.now()
  await host.dispose()
  assert.ok(Date.now() - began < 1_500)
  assert.equal(runtime.closed, 1)
  assert.doesNotMatch(await readFile(join(stateDir, 'chat-names.json'), 'utf8'), /"name"/)
})

test('what a question used is counted with the project of its chat', async () => {
  const names = new ChatNames(join(tempDir('hd-chat-names-'), 'chat-names.json'))
  assert.equal(await names.load(), true)
  const source = new ChatNamingUsage('fake', names)
  assert.equal(await source.resolveFile(), null, 'nothing was asked, so nothing is read')
  const at = new Date(2026, 5, 3, 10).getTime(), day = new Date(2026, 5, 3).getTime()
  const use = { runtime: 'fake', model: 'claude-small-9', project: '/work/shop', input: 900, cached: 100, output: 12 }
  await names.used({ ...use, at })
  await names.used({ ...use, at: at + 1_000 })
  await names.used({ ...use, at, runtime: 'other' })
  const file = (await source.resolveFile())!
  assert.deepEqual((await source.sync({ from: day, to: day + 86_400_000 }, file))?.rows, [{ file, day, runtime: 'fake', model: 'claude-small-9', project: '/work/shop',
    input: 1_800, output: 24, cacheRead: 200, cacheWrite: 0, reasoning: 0, requests: 2, turns: 0, vendorCost: null }])
  assert.deepEqual((await source.sync({ from: day - 86_400_000, to: day }, file))?.rows, [])
})

test('once the person named a chat, nothing that comes later makes it anybody else’s', async () => {
  const names = new ChatNames(join(tempDir('hd-chat-names-'), 'chat-names.json')), agent = runtimeId('fake'), id = sessionId('one')
  await names.asking(agent, id)
  await names.settle(agent, id)
  await names.asking(agent, id)
  await names.keep(agent, id, 'Too late')
  assert.equal(names.nameOf(agent, id), null)
  assert.equal(names.settled(agent, id), true)
})

test('a file of names that cannot be read asks nobody', async t => {
  const stateDir = tempDir('hd-chat-naming-')
  await writeFile(join(stateDir, 'chat-names.json'), JSON.stringify({ version: 99, entries: [] }))
  const { runtime, start, say, quiet } = await desk(t, { stateDir })
  await say(await start(), 'fix the checkout total')
  await quiet()
  assert.equal(runtime.opened, 0)
  assert.match(await readFile(join(stateDir, 'chat-names.json'), 'utf8'), /99/)
})

test('an answer is only a name when it is one short plain line', () => {
  for (const [answer, name] of [
    ['Checkout total rounding', 'Checkout total rounding'],
    ['"Checkout total rounding."', 'Checkout total rounding'],
    ['**Title: Fix cart.ts rounding**\n\nThis name says…', 'Fix cart.ts rounding'],
    ['# Webhook retries for #412', 'Webhook retries for #412'],
    ['\n\n  Dark   mode\ttoggle  ', 'Dark mode toggle'],
    ['标题：修复登录超时', '修复登录超时'],
    ['「ログイン画面の修正」', 'ログイン画面の修正'],
    ['إصلاح تسجيل الدخول', 'إصلاح تسجيل الدخول'],
    ['\u202eevil\u0007 name\u200b', 'evil name'],
    ['[Checkout](https://example.com) rounding', 'Checkout rounding'],
    ['```\nCheckout rounding\n```', 'Checkout rounding'],
    ['<img src=x onerror=alert(1)>', null],
    ['See https://example.com/pay', null],
    ['Sorry, I can’t name this conversation', null],
    ['I cannot help with that', null],
    ['The person asks for the total to be rounded once and for a test to be added to it', null],
    ['请把结账页面的总价改成只四舍五入一次并且为它再补上一个覆盖所有货币的自动化测试用例好吗谢谢', null],
    ['Here is a name for this conversation:', null],
    ['会话名称如下：', null],
    ['Untitled', null],
    ['New chat', null],
    ['No name.', null],
    ['未命名', null],
    ['New chat window for the support page', 'New chat window for the support page'],
    ['', null],
    ['…', null],
  ] as const) assert.equal(nameFromAnswer(answer), name, answer)
})

test('the cheapest model is chosen by price, and nobody guesses where no price is known', () => {
  const rate = (input: number, output: number) => ({ input, output, cacheRead: 0, cacheWrite: 0 })
  assert.equal(cheapestModel(MODELS, model => model === 'claude-small-9' ? rate(1, 5) : rate(5, 25))?.id, 'small')
  assert.equal(cheapestModel(MODELS, model => model === 'gone' ? rate(0, 0) : null), null)
})
