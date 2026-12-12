import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { AgentEvent } from '@harnessdesk/protocol'
import { AcpRuntime } from '../src/index.js'

const FAKE = fileURLToPath(new URL('./fixtures/fake-acp-agent.mjs', import.meta.url))
const until = async (check: () => boolean | Promise<boolean>): Promise<void> => {
  const deadline = Date.now() + 2_000
  while (!await check()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for elicitation')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}
const read = (file: string) => readFile(file, 'utf8').catch(() => '')

test('an unsupported form arriving while idle leaves a session notice (#2484)', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-acp-idle-form-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const runtime = new AcpRuntime({
    id: 'idle-form', name: 'Idle agent', command: process.execPath, args: [FAKE],
    env: { FAKE_ACP_IDLE_FORM_RESULT: join(dir, 'answer.json') },
  })
  t.after(() => runtime.dispose())
  const events: AgentEvent[] = []
  runtime.subscribe(event => events.push(event))
  await runtime.start()
  const session = await runtime.createSession({ cwd: dir })
  await session.send([{ type: 'text', text: 'ask an idle unshowable form' }])
  await until(async () => await read(join(dir, 'answer.json')) !== '')
  assert.deepEqual(JSON.parse(await read(join(dir, 'answer.json'))), { action: 'cancel' })
  assert.ok(events.some(event => event.type === 'turn/completed'))
  assert.ok(events.some(event => event.type === 'notice' && event.sessionId === session.id && event.message.includes('question was withdrawn')))
})
