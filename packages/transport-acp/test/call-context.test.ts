import assert from 'node:assert/strict'
import { AsyncLocalStorage } from 'node:async_hooks'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { AcpConnection } from '../src/index.js'

/**
 * A seat opened by another agent's tool call starts its own agent from inside
 * that call. The agent outlives the call by hours, and what it says then is
 * not part of it: read as if it were, every later step would find its call
 * already over.
 */
test('what an agent says belongs to nobody’s call, though a call started it', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'harnessdesk-call-'))
  const agent = join(dir, 'agent.mjs')
  await writeFile(
    agent,
    [
      "import { createInterface } from 'node:readline'",
      "const say = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n')",
      "createInterface({ input: process.stdin }).on('line', () => process.exit(0))",
      "say({ method: 'session/update', params: {} })",
      "say({ id: 1, method: 'session/request_permission', params: { sessionId: 's-1' } })",
      'setTimeout(() => process.exit(0), 5000)',
    ].join('\n'),
  )
  const call = new AsyncLocalStorage<string>()
  const within: (readonly [string, string | undefined])[] = []
  let ended!: () => void
  const exited = new Promise<void>((resolve) => { ended = resolve })
  const connection = new AcpConnection({
    command: process.execPath,
    args: [agent],
    onNotification: (method) => { within.push([method, call.getStore()]) },
    onRequest: async (method) => {
      within.push([method, call.getStore()])
      return { outcome: 'allowed' }
    },
    onExit: () => {
      within.push(['exit', call.getStore()])
      ended()
    },
  })
  try {
    await call.run('the call that started it', () => connection.start())
    await exited
    assert.deepEqual(within, [['session/update', undefined], ['session/request_permission', undefined], ['exit', undefined]])
  } finally {
    await connection.stop()
    await rm(dir, { recursive: true, force: true })
  }
})
