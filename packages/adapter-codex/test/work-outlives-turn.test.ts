import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

import type { AgentEvent } from '@harnessdesk/protocol'

import { CodexRuntime } from '../src/index.js'
import { testProcessEnv } from './fixtures/test-process-env.js'

/** A build found on disk is moved onto when nothing is at work: a background command, a sub-agent or a question is work. */
const FAKE = fileURLToPath(new URL('./fixtures/fake-codex.mjs', import.meta.url))

const upgraded = async (t: TestContext) => {
  const runtime = new CodexRuntime({ binaryPath: FAKE, env: testProcessEnv() })
  const events: AgentEvent[] = []
  runtime.subscribe(event => events.push(event))
  const saved = process.env['FAKE_CODEX_VERSION']
  t.after(async () => {
    if (saved === undefined) delete process.env['FAKE_CODEX_VERSION']
    else process.env['FAKE_CODEX_VERSION'] = saved
    await runtime.dispose()
  })
  await runtime.start()
  const session = await runtime.createSession({ cwd: '/tmp/repo' })
  const say = async (text: string) => {
    const ended = () => events.filter(event => event.type === 'turn/completed').length
    const before = ended()
    await session.send([{ type: 'text', text }])
    while (ended() === before) await new Promise(resolve => setTimeout(resolve, 5))
  }
  process.env['FAKE_CODEX_VERSION'] = '0.200.0'
  return { runtime, session, say }
}

test('a newer build waits for a background command, and is moved onto once it has ended', async t => {
  const { runtime, session, say } = await upgraded(t)
  await say('bg npm run dev')
  assert.deepEqual(session.outlasting?.(), ['npm run dev'])
  assert.deepEqual(await runtime.checkInstallation(), { changed: true, from: 'codex-cli 0.149.0', to: 'codex-cli 0.200.0', restarted: false })
  const [task] = await runtime.tasks.list(session.id)
  assert.equal(task?.state, 'running')
  assert.equal(await runtime.tasks.stop(session.id, task!.id), true)
  assert.deepEqual(session.outlasting?.(), [])
  assert.deepEqual(await runtime.checkInstallation(), { changed: true, from: 'codex-cli 0.149.0', to: 'codex-cli 0.200.0', restarted: true })
  assert.equal(runtime.info.version, 'codex-cli 0.200.0')
})

test('a newer build waits for a sub-agent that works on after its turn', async t => {
  const { runtime, session, say } = await upgraded(t)
  await say('spawn-outlive')
  assert.deepEqual(session.outlasting?.(), ['a sub-agent'])
  assert.deepEqual(await runtime.checkInstallation(), { changed: true, from: 'codex-cli 0.149.0', to: 'codex-cli 0.200.0', restarted: false })
  assert.equal(runtime.info.version, 'codex-cli 0.149.0')
})
