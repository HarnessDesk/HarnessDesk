import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { openedNone, sessionModel } from '@harnessdesk/protocol'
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

test('an agent that will not open a conversation is told from one that refused a pick after it had', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-acp-opened-none-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const failure = async (env: Record<string, string>, options: Record<string, string>) => {
    const runtime = new AcpRuntime({ id: 'fake-acp', name: 'Fake', command: process.execPath, args: [FAKE], env })
    try {
      await runtime.start()
      return await runtime.createSession({ cwd: dir, options }).then(() => assert.fail('it opened'), (error: unknown) => error)
    } finally { await runtime.dispose() }
  }
  assert.equal(openedNone(await failure({ FAKE_ACP_SERVER_ERROR: '1' }, {})), true)
  const later = await failure({ FAKE_ACP_CONFIG_MODE: '1' }, { mode: 'nowhere' })
  assert.match(String(later), /nowhere/)
  assert.equal(openedNone(later), false)
})
