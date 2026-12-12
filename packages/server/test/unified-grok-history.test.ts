import assert from 'node:assert/strict'
import { readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { AcpRuntime } from '@harnessdesk/adapter-acp'
import { deskContextContent, wrapContext, type Session } from '@harnessdesk/protocol'

import { SeatBook } from '../src/evidence/seats.js'
import { EvidenceStore } from '../src/evidence/store.js'
import { Client, halt, start, stop } from './fixtures/harness.js'
import type { FakeRuntime } from './fixtures/fake-runtime.js'
import { tempDir } from './scratch.js'

const fixture = (file: string) => fileURLToPath(new URL('../../../adapter-acp/dist/test/fixtures/' + file, import.meta.url))

for (const folderSource of ['binding', 'Seat', 'transcript']) test(`a saved chat with a ${folderSource} folder keeps its history and seeds a distinct unified session`, { timeout: 20_000 }, async t => {
  const cwd = tempDir('hd-unified-history-')
  const original = new AcpRuntime({ id: 'cursor', name: 'Cursor', command: process.execPath,
    args: [fixture('fake-acp-agent.mjs')], env: { FAKE_ACP_STORE: join(cwd, 'old.json') } })
  const before = await start({}, undefined, original as unknown as FakeRuntime)
  const writer = await Client.connect(before.server)
  let id: Session['id']
  try {
    const old = await writer.call('session/create', { runtime: 'cursor', options: { cwd } }) as Session
    id = old.id
    await writer.call('turn/send', { runtime: 'cursor', sessionId: old.id, input: [{ type: 'text', text: 'Preserve the blue header.' }] })
    await writer.until(() => writer.events.some(event => event.type === 'turn/completed'))
  } finally { writer.close(); await halt(before) }

  if (folderSource !== 'binding') {
    // Older chats predate physical folder bindings.
    const db = new DatabaseSync(join(before.stateDir, 'sessions.sqlite'))
    try { db.prepare('DELETE FROM session_folders WHERE runtime=? AND id=?').run('cursor', id) }
    finally { db.close() }
  }
  if (folderSource === 'Seat') {
    await new SeatBook(new EvidenceStore(join(before.stateDir, 'evidence'))).opened({
      agent: null, briefDigest: null, seat: { runtime: 'cursor' }, seatLabel: 'Cursor', passedOver: [],
      standing: { kind: 'ceiling', level: 'read' }, ceiling: { level: 'read', hold: 'asked' },
      cwd, session: { runtime: 'cursor', sessionId: id }, board: null, role: null,
    })
  }
  const log = join(cwd, 'native.jsonl')
  const unified = new AcpRuntime({ id: 'cursor', name: 'Cursor', command: process.execPath,
    resolveLaunch: async () => ({ command: process.execPath, args: [fixture('fake-unified-grok.mjs'), 'agent', 'stdio'],
      version: '2.0.6', unified: { account: {}, secrets: [] } }), env: { FAKE_UNIFIED_LOG: log } })
  const after = await start({}, before.stateDir, unified as unknown as FakeRuntime)
  t.after(() => stop(after))
  const client = await Client.connect(after.server)
  t.after(() => client.close())
  await assert.rejects(client.call('session/resume', { runtime: 'cursor', sessionId: id }), { code: 'sessionContinuationAvailable' })
  const calls = () => readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.ok(calls().some(call => call.method === 'session/load' && call.params.sessionId === id && realpathSync(call.params.cwd) === realpathSync(cwd)))
  const kept = await client.call('session/read', { runtime: 'cursor', sessionId: id }) as Session
  const answer = kept.turns.flatMap(turn => turn.items).find(item => item.type === 'assistantMessage')
  assert.equal(kept.id, id)
  assert.equal(kept.deskCopy, true)
  assert.ok(answer)
  assert.ok(answer.text.includes('Preserve the blue header.'))
  assert.ok(!calls().some(call => call.method === 'session/new' && call.params.cwd === cwd))
  const fresh = await client.call('session/create', { runtime: 'cursor', options: { cwd } }) as Session
  assert.notEqual(fresh.id, kept.id)
  await client.call('turn/send', { runtime: 'cursor', sessionId: fresh.id, input: [
    deskContextContent(wrapContext('Handed off from Cursor', answer.text)), { type: 'text', text: 'Continue with the footer.' },
  ] })
  await client.until(() => client.events.some(event => event.type === 'approval/requested'))
  const prompt = calls().find(call => call.method === 'session/prompt' && call.params.sessionId === fresh.id)
  assert.ok(prompt)
  assert.match(JSON.stringify(prompt.params.prompt), /Preserve the blue header\./)
  assert.match(JSON.stringify(prompt.params.prompt), /Continue with the footer\./)
  assert.deepEqual((await client.call('session/read', { runtime: 'cursor', sessionId: id }) as Session).turns, kept.turns)
})
