import assert from 'node:assert/strict'
import { readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { AcpRuntime } from '@harnessdesk/adapter-acp'

import { Logger } from '../src/index.js'
import { type FakeRuntime } from './fixtures/fake-runtime.js'
import { start, stop } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

const PEER = fileURLToPath(new URL('../../../adapter-acp/dist/test/fixtures/fake-acp-agent.mjs', import.meta.url))

test('the log says a conversation was reopened once for each time its agent had to open it, and not when a window shows one that is open', { timeout: 30_000 }, async t => {
  const dir = tempDir('reopen-log-')
  const asked = join(dir, 'opens.jsonl'), file = join(dir, 'host.log')
  const runtime = new AcpRuntime({
    id: 'fake-acp', name: 'Fake ACP Agent', command: process.execPath, args: [PEER],
    env: { FAKE_ACP_NO_AUTO_APPROVE: '1', FAKE_ACP_STORE: join(dir, 'sessions.json'), FAKE_ACP_STORE_DRAFTS: '1', FAKE_ACP_OPENS: asked },
  })
  const h = await start({ logger: new Logger('test', { file, console: false }) }, undefined, runtime as unknown as FakeRuntime)
  t.after(() => stop(h))
  const chat = await h.host.call('session/create', { runtime: runtime.info.id, options: { cwd: await realpath(tempDir('reopen-log-work-')) } })
  const at = { runtime: runtime.info.id, sessionId: chat.id }
  const said = async () => (await readFile(file, 'utf8').catch(() => '')).split('\n').filter(line => line.includes(String(chat.id)) && /reopened a conversation/.test(line)).length
  const opens = async () => (await readFile(asked, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as { method: string; sessionId: string })
    .filter(open => open.sessionId === chat.id).map(open => open.method)

  for (let i = 0; i < 3; i++) await h.host.call('session/resume', at)
  assert.deepEqual(await opens(), ['session/new'], 'a conversation that is open is handed back, and its agent is asked for nothing')
  assert.equal(await said(), 0)

  await h.host.call('session/close', at)
  for (let i = 0; i < 3; i++) await h.host.call('session/resume', at)
  assert.deepEqual(await opens(), ['session/new', 'session/load'])
  assert.equal(await said(), 1)
})
