import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'

import { sessionId, type WireNotification } from '@harnessdesk/protocol'

import { Host } from '../src/host.js'
import { StateStore } from '../src/state.js'
import { FakeRuntime, FakeSession } from './fixtures/fake-runtime.js'
import { silent } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

test('host-only history reports a live conversation idle after completion and active during a turn', async (t) => {
  const base = tempDir('hd-history-status-')
  const host = new Host({
    logger: silent,
    state: new StateStore(join(base, 'state.json')),
    builtinAgents: join(base, 'agents'),
    libraryHome: join(base, 'library'),
  })
  const runtime = new FakeRuntime()
  host.register(runtime)
  t.after(() => host.dispose())
  const live = new FakeSession(runtime, sessionId('finished-conversation'), { cwd: base, model: 'fake-1' }, {})
  runtime.emit({ type: 'session/started', session: live.snapshot() })
  const record = host.registry.upsert(live.snapshot(), live)
  const list = () => host.call('session/list', { runtime: runtime.info.id, cwd: base })
  const status = async () => {
    const page = await list()
    assert.equal(page.data.length, 1)
    assert.equal(page.data[0]!.id, live.id)
    return page.data[0]!.status
  }
  assert.equal(runtime.history.length, 0, 'the runtime page omits this conversation')

  await live.send([{ type: 'text', text: 'Finish the synthetic task' }])
  live.finish('Done')
  assert.equal(record.session.turns.at(-1)?.status, 'completed')
  assert.equal(record.running.size, 0)
  assert.equal(record.tasks.length, 0)
  assert.ok(record.live, 'opening the conversation retains its handle')
  assert.deepEqual(await status(), { type: 'idle' })

  await live.send([{ type: 'text', text: 'Start another synthetic task' }])
  assert.equal(record.running.size, 1)
  assert.deepEqual(await status(), { type: 'active' })
  live.finish('Done again')
  assert.deepEqual(await status(), { type: 'idle' })

  await host.call('session/close', { runtime: runtime.info.id, sessionId: live.id })
  assert.equal(record.live, null)
  assert.deepEqual(await status(), { type: 'notLoaded' })
})


test('quiet is projected into a fresh session read and the index until Keep waiting or Stop', async (t) => {
  const base = tempDir('hd-history-quiet-')
  let now = 1000
  let alarm: (() => void) | undefined
  const host = new Host({
    logger: silent,
    state: new StateStore(join(base, 'state.json')),
    builtinAgents: join(base, 'agents'),
    libraryHome: join(base, 'library'),
    quietRunClock: { now: () => now, schedule: (_delay, fire) => { alarm = fire; return () => { alarm = undefined } } },
  })
  const runtime = new FakeRuntime()
  host.register(runtime)
  t.after(() => host.dispose())
  await host.start()
  const live = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: base } })
  const at = { runtime: live.runtime, sessionId: live.id }
  const notifications: WireNotification[] = []
  host.addBroadcaster(event => notifications.push(event))
  const advance = () => { now += 5 * 60_000; const fire = alarm; alarm = undefined; fire?.() }
  const transitions = () => notifications.flatMap(event => event.method === 'session/indexChanged'
    ? event.params.upserted.filter(row => row.id === live.id).map(row => row.quietSince) : [])
    .filter((since, i, facts) => i === 0 || since !== facts[i - 1])
  const indexed = async () => (await host.call('session/index', {})).data.find(row => row.id === live.id)?.quietSince

  await host.call('turn/send', { ...at, input: [{ type: 'text', text: 'Work on this fixture' }] })
  notifications.length = 0
  advance()
  assert.equal(await indexed(), 1000)
  assert.equal((await host.call('session/read', at)).quietSince, 1000)
  assert.deepEqual(transitions(), [1000])
  await host.call('session/keepWaiting', { ...at, quietSince: 1000 })
  assert.equal(await indexed(), undefined)
  assert.deepEqual(transitions(), [1000, undefined])

  const current = host.registry.get(at.runtime, at.sessionId)!.session.turns.at(-1)!
  runtime.emit({ type: 'turn/plan', sessionId: at.sessionId, turnId: current.id, steps: [] })
  advance()
  assert.equal(await indexed(), 1000 + 5 * 60_000)
  await host.call('turn/interrupt', at)
  assert.equal(await indexed(), undefined)
  assert.equal(alarm, undefined)
})
