import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { runtimeId, sessionId, type Session } from '@harnessdesk/protocol'

import { Host, Logger, StateStore, serve } from '../src/index.js'
import { FakeRuntime, type FakeSession } from './fixtures/fake-runtime.js'
import { Client } from './fixtures/harness.js'

/**
 * A conversation that was never given a model on purpose still runs on one,
 * and a restart must not move it (#2349). The agent hands back its own
 * current default when it reopens a conversation, so the host keeps what the
 * last turn ran on and puts it back.
 */

const silent = new Logger('test', { level: 'error', console: false })

const until = async (check: () => boolean): Promise<void> => {
  const deadline = Date.now() + 3_000
  while (!check()) {
    assert.ok(Date.now() < deadline, 'the host did not settle')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

/** One launch of the app on a state directory that outlives it. */
const launch = async (stateDir: string) => {
  const runtime = new FakeRuntime()
  const host = new Host({ logger: silent, state: new StateStore(join(stateDir, 'state.json')), version: '9.9.9' })
  host.register(runtime)
  await host.start()
  const server = await serve({ host, logger: silent, port: 0 })
  const client = await Client.connect(server)
  return { host, runtime, client, quit: async () => { client.close(); await server.close(); await host.dispose() } }
}

const modelOf = (session: Session): string | undefined =>
  session.options?.find(option => option.id === 'model')?.currentValue as string | undefined

/** Runs one turn on `model` in the first launch, then quits. Returns the conversation's id. */
const ranOn = async (stateDir: string, model: string | null): Promise<string> => {
  const first = await launch(stateDir)
  try {
    const opened = await first.client.call('session/create', { runtime: 'fake', options: { cwd: '/tmp' } }) as { id: string }
    const params = { runtime: 'fake', sessionId: opened.id }
    // Nothing is picked on purpose when `model` is null: the agent's own choice runs.
    if (model) await first.client.call('session/options/set', { ...params, optionId: 'model', value: model })
    await first.client.call('turn/send', { ...params, input: [{ type: 'text', text: 'Hello' }] })
    const record = first.host.registry.get(runtimeId('fake'), sessionId(opened.id))!
    await until(() => record.session.turns.length > 0)
    ;(record.live as FakeSession).finish('Done')
    await until(() => record.running.size === 0)
    await new Promise(resolve => setTimeout(resolve, 50))
    return opened.id
  } finally { await first.quit() }
}

test('a conversation reopens after a restart on the model its last turn ran on', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'hd-picks-'))
  try {
    const id = await ranOn(stateDir, 'fake-2')
    const second = await launch(stateDir)
    try {
      const resumed = await second.client.call('session/resume', { runtime: 'fake', sessionId: id }) as Session
      assert.equal(modelOf(resumed), 'fake-2', 'not the agent\'s default, fake-1')
      const notices = resumed.turns.flatMap(turn => turn.items).filter(item => item.type === 'notice')
      assert.equal(notices.length, 0, 'nothing changed, so nothing is said')
    } finally { await second.quit() }
  } finally { await rm(stateDir, { recursive: true, force: true }) }
})

test('a model the agent no longer offers is said, not swapped silently', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'hd-picks-'))
  try {
    const id = await ranOn(stateDir, 'fake-2')
    const second = await launch(stateDir)
    try {
      const resume = second.runtime.resumeSession.bind(second.runtime)
      second.runtime.resumeSession = async (...args) => {
        const live = await resume(...args) as FakeSession
        const options = live.options.bind(live)
        live.options = () => options().map(option => option.id === 'model' && option.type === 'select'
          ? { ...option, choices: option.choices.filter(choice => choice.value !== 'fake-2') } : option)
        return live
      }
      const resumed = await second.client.call('session/resume', { runtime: 'fake', sessionId: id }) as Session
      assert.equal(modelOf(resumed), 'fake-1')
      await until(() => {
        const record = second.host.registry.get(runtimeId('fake'), sessionId(id))
        return Boolean(record?.session.turns.some(turn => turn.items.some(item => item.type === 'notice' && /Fake Two.*no longer offers/.test(item.text))))
      })
    } finally { await second.quit() }
  } finally { await rm(stateDir, { recursive: true, force: true }) }
})

test('a conversation that ran on the agent\'s own choice comes back on it', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'hd-picks-'))
  try {
    const id = await ranOn(stateDir, null)
    const second = await launch(stateDir)
    try {
      const resumed = await second.client.call('session/resume', { runtime: 'fake', sessionId: id }) as Session
      assert.equal(modelOf(resumed), 'fake-1')
    } finally { await second.quit() }
  } finally { await rm(stateDir, { recursive: true, force: true }) }
})
