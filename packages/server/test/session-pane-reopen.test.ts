import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { AcpRuntime } from '@harnessdesk/adapter-acp'
import { SessionFolderGoneError, type Session, type SessionOptions } from '@harnessdesk/protocol'
import { SeatBook } from '../src/evidence/seats.js'
import { EvidenceStore } from '../src/evidence/store.js'
import { Host, Logger, StateStore } from '../src/index.js'

const PEER = fileURLToPath(new URL('../../../adapter-acp/dist/test/fixtures/fake-acp-agent.mjs', import.meta.url))
const EMPTY_REPLAY_PEER = fileURLToPath(new URL('../../../adapter-acp/dist/test/fixtures/tool-items-acp.mjs', import.meta.url))
const until = async (ready: () => boolean): Promise<void> => {
  const deadline = Date.now() + 3_000
  while (!ready()) {
    assert.ok(Date.now() < deadline, 'The turn did not complete')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

test('Send now after an empty replay keeps the previous reply and records the new prompt once', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-pane-empty-replay-'))
  const reply = '| Name | Count |\n| --- | --- |\n| Entries | 1 |'
  const chunk = (text: string) => ({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })
  const runtime = new AcpRuntime({
    id: 'reader', name: 'Reader', command: process.execPath, args: [EMPTY_REPLAY_PEER],
    env: { TOOL_CWD: dir, TOOL_EMPTY_REPLAY: '1', TOOL_TURNS: JSON.stringify([[chunk(reply)], [chunk('Follow-up reply')]]) },
  })
  const host = new Host({ logger: new Logger('test', { console: false }), state: new StateStore(join(dir, 'state.json')),
    catalogRefreshMs: 0, idleStopMs: 0, sessionRestMs: 0 })
  t.after(async () => {
    await host.dispose()
    await rm(dir, { recursive: true, force: true })
  })
  host.register(runtime)
  await host.start()
  const session = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: dir } })
  const address = { runtime: runtime.info.id, sessionId: session.id }
  const record = host.registry.get(runtime.info.id, session.id)!
  const input = (text: string) => [{ type: 'text' as const, text }]
  const completed = () => record.session.turns.filter(turn => turn.status === 'completed')
  const first = await host.call('turn/send', { ...address, input: input('Show a table') })
  await until(() => completed().some(turn => turn.id === first.turnId))
  await host.call('session/close', address)
  assert.equal(record.live, null)

  const timed = await host.call('turn/queue', { ...address, input: input('Later note'), sendAt: Date.now() + 60_000 })
  assert.ok(timed.queuedId)
  await host.call('turn/queue/now', { ...address, id: timed.queuedId })
  await until(() => completed().some(turn => turn.items.some(item => item.type === 'assistantMessage' && item.text === 'Follow-up reply')))

  const turns = completed()
  assert.deepEqual(turns.map(turn => turn.items.flatMap(item =>
    item.type === 'userMessage' ? item.content.flatMap(part => part.type === 'text' ? [part.text] : [])
      : item.type === 'assistantMessage' ? [item.text] : [])), [
    ['Show a table', reply],
    ['Later note', 'Follow-up reply'],
  ])
  assert.notEqual(turns[1]?.id, first.turnId)
  assert.equal(record.queue.messages.length, 0)
})

for (const seated of [true, false]) {
  test(`pane reopen of an unlisted conversation ${seated ? 'uses only its durable Seat checkout and keeps picks' : 'refuses without a Seat checkout'}`, async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'hd-pane-unlisted-'))
    const cwd = join(dir, 'work')
    await mkdir(cwd)
    const store = join(dir, 'sessions.json')
    let host: Host | undefined
    const writer = new AcpRuntime({ id: 'reader', name: 'Reader', command: process.execPath, args: [PEER],
      env: { FAKE_ACP_STORE: store, FAKE_ACP_STORE_DRAFTS: '1' } })
    t.after(async () => {
      await host?.dispose()
      await writer.dispose()
      await rm(dir, { recursive: true, force: true })
    })
    await writer.start()
    const created = await writer.createSession({ cwd })
    await created.close()
    await writer.dispose()
    if (seated) {
      await new SeatBook(new EvidenceStore(join(dir, 'evidence'))).opened({
        agent: null, briefDigest: null, seat: { runtime: 'reader' }, seatLabel: 'Reader', passedOver: [],
        standing: { kind: 'ceiling', level: 'read' }, ceiling: { level: 'read', hold: 'asked' },
        cwd, session: { runtime: 'reader', sessionId: String(created.id) }, board: null, role: null,
        runtimeServers: [],
      })
    }
    const runtime = new AcpRuntime({ id: 'reader', name: 'Reader', command: process.execPath, args: [PEER],
      env: { FAKE_ACP_STORE: store, FAKE_ACP_UNLISTED: String(created.id) } })
    host = new Host({ logger: new Logger('test', { console: false }), state: new StateStore(join(dir, 'state.json')),
      catalogRefreshMs: 0, idleStopMs: 0, sessionRestMs: 0, sendAcceptDeadlineMs: 100 })
    host.register(runtime)
    const ready = new Promise<void>(resolve => {
      const off = runtime.onHealthChange(health => {
        if (health.state === 'ready') { off(); resolve() }
      })
    })
    await host.start()
    const params = { runtime: runtime.info.id, sessionId: created.id }
    if (!seated) {
      // This fixture seeds the adapter directly, outside the host's live-operation barrier.
      await ready
      await runtime.resumeSession(created.id, { knownCwd: cwd })
    }
    await host.call('session/resume', params)
    await host.call('session/options/set', { ...params, optionId: 'model', value: 'large' })
    await host.call('session/options/set', { ...params, optionId: 'mode', value: 'terse' })
    await host.call('session/close', params)
    const calls: Array<Partial<SessionOptions> | undefined> = []
    const begin = runtime.beginResumeAttempt.bind(runtime)
    runtime.beginResumeAttempt = (id, options, owner) => { calls.push(options); return begin(id, options, owner) }
    if (!seated) {
      // No caller's folder may replace a Seat's durable checkout.
      await assert.rejects(host.call('session/resume', { ...params, options: { cwd: dir, knownCwd: cwd } }),
        (error: Error & { wireCode?: string }) => error.wireCode === 'sessionGone')
      assert.equal(calls.length, 1)
      assert.equal(calls[0]?.knownCwd, undefined)
      return
    }
    const reopened = await host.call('session/resume', { ...params, options: { cwd: dir, knownCwd: dir } }) as Session
    assert.equal(reopened.cwd, cwd)
    assert.deepEqual(calls.map(options => options?.knownCwd), [undefined, cwd])
    assert.deepEqual(calls[1], { ...calls[0], knownCwd: cwd }, 'the retry keeps every reopen option')
    assert.ok(calls.every(options => options?.requestedCeiling === 'read'))
    assert.ok(calls.every(options => options?.runtimeServers?.length === 0))
    assert.deepEqual(reopened.options?.filter(option => ['model', 'mode'].includes(option.id))
      .map(option => [option.id, option.currentValue]).sort(), [['mode', 'terse'], ['model', 'large']])
    assert.equal(host.registry.get(runtime.info.id, created.id)?.restedOptions, undefined)
    // The same retry must preserve an actionable missing-folder refusal.
    await host.call('session/close', params)
    await rm(cwd, { recursive: true })
    await assert.rejects(host.call('session/resume', params), (error: unknown) => {
      assert.ok(error instanceof SessionFolderGoneError)
      assert.equal(error.wireCode, 'sessionFolderGone')
      assert.equal(error.folder, cwd)
      return true
    })
  })
}

test('pane reopen preserves the missing-folder contract and the stored transcript', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-pane-folder-gone-'))
  const cwd = join(dir, 'work')
  await mkdir(cwd)
  const runtime = new AcpRuntime({ id: 'reader', name: 'Reader', command: process.execPath, args: [PEER],
    env: { FAKE_ACP_STORE: join(dir, 'sessions.json') } })
  const host = new Host({ logger: new Logger('test', { console: false }), state: new StateStore(join(dir, 'state.json')),
    catalogRefreshMs: 0, idleStopMs: 0, sessionRestMs: 0, sendAcceptDeadlineMs: 100 })
  t.after(async () => { await host.dispose(); await rm(dir, { recursive: true, force: true }) })
  host.register(runtime)
  await host.start()
  const session = await host.call('session/create', { runtime: runtime.info.id, options: { cwd } }) as Session
  const params = { runtime: runtime.info.id, sessionId: session.id }
  const completed = new Promise<void>(resolve => {
    const off = runtime.subscribe(event => {
      if (event.type === 'turn/completed' && event.sessionId === session.id) { off(); resolve() }
    })
  })
  await host.call('turn/send', { ...params, input: [{ type: 'text', text: 'Keep this conversation readable' }] })
  await completed
  await host.call('session/close', params)
  await rm(cwd, { recursive: true })
  const transcript = await host.call('session/read', params) as Session
  assert.ok(transcript.turns.some(turn => turn.items.some(item => item.type === 'userMessage')))
  assert.equal(transcript.cwd, cwd)
  await assert.rejects(host.call('session/resume', params), (error: unknown) => {
    assert.ok(error instanceof SessionFolderGoneError)
    assert.equal(error.wireCode, 'sessionFolderGone')
    assert.equal(error.folder, session.folderBinding?.path ?? cwd)
    assert.equal(error.message.split(error.folder!).length - 1, 1, 'the refusal identifies the captured directory once')
    return true
  })
  assert.equal(host.registry.get(runtime.info.id, session.id)?.live, null)
  assert.ok(host.registry.get(runtime.info.id, session.id)?.restedOptions, 'failed resume keeps the untried picks')
})
