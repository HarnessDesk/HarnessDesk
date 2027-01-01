import assert from 'node:assert/strict'
import { test } from 'node:test'

import { sessionId } from '@harnessdesk/protocol'

import { AcpRuntime } from '../src/runtime.js'

/*
 * An ACP agent's provider is what the host's reader of that agent's own
 * configuration says, carried on `RuntimeInfo` — three values, not two.
 * `null` is a reader that could not rule an override out; `undefined` is no
 * reader at all, for an agent the host has none for, whatever it is called.
 * A stall naming why independence could not be proven tells the two apart —
 * see `FlowExecutions#unreadableProviderStall` — but the guard that refuses
 * a seat treats them identically: neither is ever taken for independent.
 */

test('an ACP runtime reports the provider its reader resolved, unknown when it could not tell, and undefined with no reader at all', async () => {
  const asked: (string | undefined)[] = []
  const read = new AcpRuntime({
    id: 'reader-acp', name: 'Reader', command: 'true',
    resolveProvider: async (cwd) => { asked.push(cwd); return cwd === '/elsewhere' ? null : 'vendor-a' },
  })
  assert.equal(await read.providerAt('/project'), 'vendor-a')
  assert.equal(read.info.provider, 'vendor-a')
  assert.equal(await read.providerAt('/elsewhere'), null, 'a folder whose own configuration overrides it')
  assert.ok(asked.includes('/project'))

  const uncertain = new AcpRuntime({ id: 'uncertain-acp', name: 'Uncertain', command: 'true', resolveProvider: async () => null })
  assert.equal(await uncertain.providerAt('/project'), null)
  assert.equal(uncertain.info.provider, null, 'a reader that could not rule an override out is null, not undefined')

  const unread = new AcpRuntime({ id: 'claude-code', name: 'Named for a vendor', command: 'true' })
  assert.equal(await unread.providerAt('/project'), undefined)
  assert.equal(unread.info.provider, undefined, 'never inferred from a name, and no reader at all is undefined, not null')
})

test('an ACP runtime hands on what its host reads of how it is set up, and says nothing where there is no reader', async () => {
  const read = new AcpRuntime({ id: 'reader-acp', name: 'Reader', command: 'true', resolveSetup: async (cwd) => `set up in ${cwd}` })
  assert.equal(await read.setupAt('/project'), 'set up in /project')
  assert.equal(await new AcpRuntime({ id: 'plain-acp', name: 'Plain', command: 'true' }).setupAt('/project'), '')
})

test('a quiet question is on the chat’s own account only when the agent’s sign-in is all there is', async () => {
  const chat = { id: sessionId('one'), cwd: '/project' }
  const over = (more: object) => new AcpRuntime({ id: 'reader-acp', name: 'Reader', command: 'true', ...more })
  assert.equal(await over({ signInOnly: async (cwd: string | null) => cwd === '/project' }).managerSharesAccount(chat), true)
  assert.equal(await over({ signInOnly: async (cwd: string | null) => cwd === '/project' }).managerSharesAccount({ ...chat, cwd: '/elsewhere' }), false)
  assert.equal(await over({}).managerSharesAccount(chat), false, 'nobody can say')
  assert.equal(await over({ signInOnly: async () => { throw new Error('unreadable') } }).managerSharesAccount(chat), false)
  // A key kept at the desk is handed to the chats and never to the question.
  const secrets = [{ env: 'AGENT_API_KEY', label: 'API key' }]
  assert.equal(await over({ signInOnly: async () => true, secrets, resolveSecret: () => 'kept' }).managerSharesAccount(chat), false)
  assert.equal(await over({ signInOnly: async () => true, secrets, resolveSecret: () => null }).managerSharesAccount(chat), true)
})
