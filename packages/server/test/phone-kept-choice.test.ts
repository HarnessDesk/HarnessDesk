/**
 * What a phone or a browser is told a chat runs on, while nobody holds the chat open, against what its next message
 * really ran on. The scripted agent answers every load with its own defaults and writes down what each message ran on.
 */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { AcpRuntime } from '@harnessdesk/adapter-acp'
import { HOST_APPROVALS_OPTION_ID, type Session } from '@harnessdesk/protocol'
import { browserDeskResult } from '../src/browser-desk.js'
import { Host, Logger, StateStore, type HostOptions } from '../src/index.js'
import { keptOptions } from '../src/phone-kept.js'

const PEER = fileURLToPath(new URL('../../../adapter-acp/dist/test/fixtures/fake-acp-agent.mjs', import.meta.url))
const until = async (what: string, ready: () => boolean | Promise<boolean>): Promise<void> => {
  const deadline = Date.now() + 8_000
  while (!(await ready())) {
    assert.ok(Date.now() < deadline, `waited too long for ${what}`)
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

/** `copy`: a read is answered from the desk's own copy, as for an agent whose history has not changed since: it lists no controls. */
const desk = async (t: TestContext, { at, copy, ...options }: Partial<HostOptions> & { at?: string; copy?: boolean } = {}) => {
  const dir = at ?? await mkdtemp(join(tmpdir(), 'hd-phone-kept-')), ranOn = join(dir, 'ran-on.jsonl')
  const runtime = new AcpRuntime({ id: 'reader', name: 'Reader', command: process.execPath, args: [PEER],
    env: { FAKE_ACP_STORE: join(dir, 'store.json'), FAKE_ACP_RAN_ON: ranOn, FAKE_ACP_NO_AUTO_APPROVE: '1' } })
  if (copy) {
    const read = runtime.readSession.bind(runtime)
    runtime.readSession = async (...given) => { const { options: _options, settings: _settings, ...body } = await read(...given); return body as Session }
  }
  const asked: string[] = []
  runtime.subscribe(event => { if (event.type === 'approval/requested') asked.push(String(event.approval.id)) })
  const host = new Host({ logger: new Logger('test', { console: false }), state: new StateStore(join(dir, 'state.json')), catalogRefreshMs: 0, idleStopMs: 60_000, sessionRestMs: 60_000, ...options })
  host.register(runtime)
  await host.start()
  t.after(async () => { await host.dispose().catch(() => {}); await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }) })
  const ran = async (): Promise<{ text: string; model: string }[]> => (await readFile(ranOn, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(line => JSON.parse(line))
  return { dir, host, runtime, ran, asked }
}
type Desk = Awaited<ReturnType<typeof desk>>
interface Chat { readonly runtime: Session['runtime']; readonly sessionId: Session['id'] }
const record = (at: Desk, chat: Chat) => at.host.registry.get(chat.runtime, chat.sessionId)

const started = async (at: Desk, approvals: 'ask' | 'allow') => {
  const created = await at.host.call('session/create', { runtime: at.runtime.info.id, options: { cwd: at.dir, model: 'large' } }) as Session
  const chat: Chat = { runtime: at.runtime.info.id, sessionId: created.id }
  await at.host.call('session/options/set', { ...chat, optionId: HOST_APPROVALS_OPTION_ID, value: approvals })
  await at.host.call('turn/send', { ...chat, input: [{ type: 'text', text: 'one' }] })
  await until('the first reply', () => record(at, chat)!.session.turns.some(turn => turn.status === 'completed'))
  return chat
}
/** What the phone and the browser are both told. */
const told = async (at: Desk, chat: Chat) => {
  const thread = await at.host.call('workspace/thread/read', { id: `${chat.runtime}:${chat.sessionId}` })
  const page = browserDeskResult('workspace/thread/read', thread, ['read', 'answer']) as typeof thread
  assert.deepEqual([page.agent.model, page.permissions], [thread.agent.model, thread.permissions])
  return { model: thread.agent.model, approvals: thread.permissions?.map(one => one.value) }
}
/** Sends from the phone, and says what that message ran on and whether the agent's request was put to the person. */
const sent = async (at: Desk, chat: Chat) => {
  const before = (await at.ran()).length, asked = at.asked.length
  const request = JSON.stringify({ toolCall: { toolCallId: 'look', title: '`npm run dev`', kind: 'execute' }, reportOutcome: true })
  await at.host.call('workspace/session/send', { id: `${chat.runtime}:${chat.sessionId}`, text: `ceiling permission ${request}` })
  await until('the next message', async () => (await at.ran()).length > before)
  await until('the request', () => at.asked.length > asked || record(at, chat)!.running.size === 0)
  return { model: (await at.ran()).at(-1)!.model === 'large' ? 'Large' : 'Small', approvals: [at.asked.length > asked ? 'ask' : 'allow'] }
}

for (const approvals of ['ask', 'allow'] as const) {
  test(`a chat the desk let go (${approvals}) tells the phone what its next message runs on, looked at or not`, async t => {
    const at = await desk(t, { sessionRestMs: 150, idleStopMs: 300 })
    const chat = await started(at, approvals)
    assert.deepEqual(await told(at, chat), { model: 'Large', approvals: [approvals] }, 'while it is open')
    await until('the chat to be let go', () => !record(at, chat)?.live)
    await until('the agent to stop', () => at.runtime.health().state === 'idle')
    assert.deepEqual(await told(at, chat), { model: 'Large', approvals: [approvals] })
    await at.host.call('session/read', chat)
    assert.deepEqual(await told(at, chat), { model: 'Large', approvals: [approvals] })
    assert.equal(record(at, chat)?.live ?? null, null, 'reading did not open it')
    assert.deepEqual(await sent(at, chat), { model: 'Large', approvals: [approvals] })
  })

  for (const copy of [false, true]) test(`after the app starts again a chat (${approvals}) ${copy ? 'read from the desk’s own copy ' : ''}tells the phone what its next message runs on`, async t => {
    const first = await desk(t)
    const chat = await started(first, approvals)
    await first.host.dispose()
    const at = await desk(t, { at: first.dir, copy })
    assert.deepEqual(await told(at, chat), { model: 'Large', approvals: [approvals] })
    assert.equal(record(at, chat)?.live ?? null, null, 'reading did not open it')
    assert.deepEqual(await sent(at, chat), { model: 'Large', approvals: [approvals] })
  })
}

test('what the desk cannot say of a chat it only has its own copy of is left out', () => {
  const saved = { picks: { model: 'm1', effort: 'high', mode: 'yolo', [HOST_APPROVALS_OPTION_ID]: 'allow' }, labels: { model: 'Model One', mode: 'Everything' }, categories: { model: 'model', effort: 'thought_level' } } as const
  const ids = (...given: Parameters<typeof keptOptions>) => keptOptions(...given).map(option => [option.id, option.currentValue])
  assert.deepEqual(ids(saved, null, false), [['model', 'm1'], [HOST_APPROVALS_OPTION_ID, 'allow']], 'never the agent’s own permission mode, which the agent decides')
  assert.deepEqual(ids(saved, [{ id: 'm2' }], false), [[HOST_APPROVALS_OPTION_ID, 'allow']], 'nor a model the agent no longer offers')
  assert.deepEqual(ids(saved, [{ id: 'm1' }], true), [['model', 'm1']], 'nor Approvals where limits decide')
  assert.deepEqual(ids({ ...saved, labels: {} }, null, false), [[HOST_APPROVALS_OPTION_ID, 'allow']], 'nor a model without its name')
  assert.deepEqual(ids(null, null, false), [])
})
