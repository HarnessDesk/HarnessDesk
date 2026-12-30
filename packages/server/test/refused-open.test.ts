import assert from 'node:assert/strict'
import { copyFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { AcpRuntime } from '@harnessdesk/adapter-acp'
import type { Session } from '@harnessdesk/protocol'
import { Client, halt, start, stop } from './fixtures/harness.js'
import type { FakeRuntime } from './fixtures/fake-runtime.js'
import { tempDir } from './scratch.js'

const PEER = fileURLToPath(new URL('../../../adapter-acp/dist/test/fixtures/fake-acp-agent.mjs', import.meta.url))
const PLAIN = /^(?:Error: )?Keeper could not reopen this conversation: the store has no such id$/
const GONE = /^(?:Error: )?Keeper could not reopen this conversation: it no longer has its record\. To go on, start a new session\.$/

// The desk ends the process an open was made in with that open, and rests the shared one when nothing else is open in it.
for (const [name, env, said, code] of [
  ['that cannot close one', { FAKE_ACP_NO_CLOSE: '1' }, PLAIN, null],
  ['that cannot close one and answers as ACP says', { FAKE_ACP_NO_CLOSE: '1', FAKE_ACP_LOAD_GONE: 'spec' }, GONE, 'sessionGone'],
  ['that answers as ACP says', { FAKE_ACP_LOAD_GONE: 'spec' }, GONE, 'sessionGone'],
  ['given a process for each chat', { FAKE_ACP_LOAD_GONE: 'spec', OWN_PROCESS: '1' }, GONE, 'sessionGone'],
] as const) {
  test(`an agent ${name} is heard at every try to open a chat it has no record of, and the chat goes on once the record is back`, { timeout: 30_000 }, async (t) => {
    const cwd = tempDir('hd-refused-open-work-'), dir = tempDir('hd-refused-open-store-'), store = join(dir, 'sessions.json')
    const peer = () => new AcpRuntime({ id: 'keeper', name: 'Keeper', command: process.execPath, args: [PEER], env: { FAKE_ACP_STORE: store, ...env }, ...('OWN_PROCESS' in env ? { gitEnvironment: async () => ({}) } : {}) }) as unknown as FakeRuntime
    const first = await start({}, undefined, peer())
    const client = await Client.connect(first.server)
    const { id } = await client.call('session/create', { runtime: 'keeper', options: { cwd } }) as Session
    const at = { runtime: 'keeper', sessionId: String(id) }, input = [{ type: 'text' as const, text: 'persist this turn' }]
    await client.call('turn/send', { ...at, input })
    await client.until(() => client.events.some(event => event.type === 'turn/completed'), 10_000)
    client.close()
    await halt(first)

    copyFileSync(store, join(dir, 'aside.json'))
    writeFileSync(store, '{}')
    const again = await start({}, first.stateDir, peer())
    t.after(() => stop(again))
    const window = await Client.connect(again.server)
    t.after(() => window.close())
    const refused = (error: Error & { code?: string }) => {
      assert.match(error.message, said)
      if (code) assert.equal(error.code, code)
      return true
    }
    // As a window opens a chat: the desk's own copy to read, then the chat itself to work in.
    await window.call('session/read', at)
    await assert.rejects(window.call('session/resume', at), refused)
    await assert.rejects(window.call('turn/queue', { ...at, input }), refused)
    await assert.rejects(window.call('turn/send', { ...at, input }), refused)

    copyFileSync(join(dir, 'aside.json'), store)
    await window.call('turn/send', { ...at, input })
    await window.until(() => window.events.some(event => event.type === 'turn/completed'), 10_000)
  })
}
