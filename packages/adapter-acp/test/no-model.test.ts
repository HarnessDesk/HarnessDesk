import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { sessionModel } from '@harnessdesk/protocol'
import { AcpRuntime } from '../src/index.js'

/**
 * An agent that names no model leaves the model unknown (#2509). Its own name is not a model: reading "Claude" as the
 * model of a Seat whose agent never said which model it runs is a claim nothing made. The settings carry an empty
 * model, which `sessionModel` reads as none, so the UI says it has no model reading.
 */

const FAKE = fileURLToPath(new URL('./fixtures/fake-acp-agent.mjs', import.meta.url))

test('an agent that reports no model leaves the model unknown, also after a restart (#2509)', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-acp-no-model-'))
  const made: AcpRuntime[] = []
  const start = async () => {
    const runtime = new AcpRuntime({
      id: 'fake-acp', name: 'Fake', command: process.execPath, args: [FAKE],
      env: { FAKE_ACP_NO_MODELS: '1', FAKE_ACP_STORE: join(dir, 'store.json'), FAKE_ACP_STORE_DRAFTS: '1' },
    })
    made.push(runtime)
    await runtime.start()
    return runtime
  }
  t.after(async () => {
    for (const runtime of made) await runtime.dispose()
    await rm(dir, { recursive: true, force: true })
  })

  const runtime = await start()
  const session = await runtime.createSession({ cwd: dir })
  assert.notEqual(session.settings().model, 'Fake')
  assert.equal(sessionModel({ options: session.options(), settings: session.settings() }), null)
  await session.close()
  await runtime.dispose()

  const restarted = await start()
  const reopened = await restarted.resumeSession(session.id)
  assert.notEqual(reopened.settings().model, 'Fake')
  assert.equal(sessionModel({ options: reopened.options(), settings: reopened.settings() }), null)
})
