import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, realpath, rm, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { createLeadJournal, type LeadPermissionContext } from '@harnessdesk/lead'
import { sessionId, type Session, type SessionSummary } from '@harnessdesk/protocol'

import { StateStore } from '../src/state.js'
import { readWorkspaceFolder } from '../src/workspace.js'
import { personLooks } from './fixtures/evidence-desk.js'
import { CHANGED, makeProject, replacedChat } from './fixtures/replaced-folder.js'
import { tempDir } from './scratch.js'

/** What a home folder that was moved leaves on a desk: the same paths, with other folders at them. */

type Chat = Awaited<ReturnType<typeof replacedChat>>
const words = (text: string) => [{ type: 'text' as const, text }]

const sql = <T>(stateDir: string, run: (db: DatabaseSync) => T): T => {
  const db = new DatabaseSync(join(stateDir, 'sessions.sqlite'))
  db.exec('PRAGMA busy_timeout = 2000')
  try { return run(db) } finally { db.close() }
}
const saved = (chat: Chat, id: string): string | null =>
  sql(chat.stateDir, db => db.prepare('SELECT identity FROM session_folders WHERE id=?').get(id)!.identity as string | null)
const replyTo = (chat: Chat, id: string, text = 'after') =>
  chat.host.call('turn/send', { runtime: chat.at.runtime, sessionId: sessionId(id), input: words(text) })

test('three projects replaced at once: each press brings only its own chats', async t => {
  const chat = await replacedChat(t)
  const projects = [{ path: chat.path, id: chat.made.id as string }]
  for (const name of ['billing', 'handbook']) {
    const path = join(chat.home, name)
    await makeProject(path, 'notes.txt', `${name}\n`)
    await chat.host.call('workspace/open', { path })
    const made = await chat.host.call('session/create', { runtime: chat.at.runtime, options: { cwd: path } }) as Session
    await replyTo(chat, made.id, 'hello')
    chat.runtime.sessions.get(made.id)!.finish()
    projects.push({ path, id: made.id })
  }
  const before = projects.map(one => saved(chat, one.id))
  await chat.replace()
  for (const { path } of projects.slice(1)) {
    await rm(path, { recursive: true, force: true })
    await makeProject(path, 'other.txt', 'another folder\n')
  }
  for (const [at, { path, id }] of projects.entries()) {
    await chat.host.call('workspace/open', { path, chosen: true })
    assert.equal(saved(chat, id), (await readWorkspaceFolder(path)).identity, `${path} brought its chat`)
    await replyTo(chat, id)
    for (const later of projects.slice(at + 1)) {
      assert.equal(saved(chat, later.id), before[projects.indexOf(later)], 'the others are where they were')
      await assert.rejects(replyTo(chat, later.id), CHANGED)
    }
  }
})

test('a saved project and a chat with no identity behave as before, before the folder is opened and after', async t => {
  const state = new StateStore(join(tempDir('hd-moved-state-'), 'state.json'))
  const made = await replacedChat(t, { state })
  const chat = { ...made, stateDir: state.directory }
  // As an older desk saved them: a path, and nothing about which folder stood there.
  await state.touchWorkspace({ path: chat.path, name: 'storefront', lastOpenedAt: 1 })
  sql(chat.stateDir, db => db.prepare('UPDATE session_folders SET identity=NULL').run())
  await chat.replace()
  const facts = async () => {
    await new Promise(resolve => setTimeout(resolve, 500))
    const row = (await chat.row()) as SessionSummary
    return { gone: row.folderGone, replaced: row.folderReplaced, since: row.folderSince, repo: row.repo?.root, identity: saved(chat, chat.made.id) }
  }
  await chat.row()
  const before = await facts()
  assert.deepEqual(before, { gone: false, replaced: undefined, since: undefined, repo: chat.path, identity: null })
  await chat.say('before opening')
  chat.live().finish()
  await chat.host.call('workspace/open', { path: chat.path, chosen: true })
  assert.deepEqual(await facts(), before)
  await chat.say('after opening')
})

test('the disk number and the inode both changed: another folder, and the press brings the chat', async t => {
  const chat = await replacedChat(t)
  const now = saved(chat, chat.made.id)!
  const [dev, ino, birth] = now.split(':')
  const moved = `${BigInt(dev!) + 1n}:${BigInt(ino!) + 1n}:${birth}`
  sql(chat.stateDir, db => db.prepare('UPDATE session_folders SET identity=?').run(moved))
  await assert.rejects(chat.say('before the press'), CHANGED)
  await chat.host.call('workspace/open', { path: chat.path, chosen: true })
  assert.equal(saved(chat, chat.made.id), now)
  await chat.say('after the press')
})

/** The Lead working on the chat's project, with a fake supervisor, and what asking it something comes to. */
const withLead = async (t: TestContext) => {
  const state = new StateStore(join(tempDir('hd-moved-lead-state-'), 'state.json'))
  const made = await replacedChat(t, { leadEnabled: true, state })
  const chat = { ...made, stateDir: state.directory }
  const project = { id: 'project-demo', path: await realpath(chat.path) }
  const journal = await createLeadJournal({ read: async () => [], append: async () => {} })
  await journal.setPolicy({ version: 1, revision: 1, mode: 'manage', rules: [] })
  await journal.updateBudget({ version: 1, type: 'initialize', logicalGoalId: 'ordinary-delegation', now: Date.now(), caps: { usdMicros: 100000, rounds: 3 }, freshnessMs: 60000 })
  const context = (): LeadPermissionContext => ({ desk: journal.state.policy!, projectPolicy: null, project, approved: null,
    budget: null, now: Date.now(), policyInterpretation: 'idle' })
  const sent: unknown[] = []
  const service = chat.host.createLeadService({ journal, project, prices: {},
    resolveTool: async () => ({ project, runId: null, start: null, stepId: null, context: context() }),
    // Its supervisor is a fake, so no Node here has to pass for running the Lead.
    probeRuntime: async () => ({ supported: true }), freezePlan: async proposal => proposal, readEvidence: async () => { throw new Error('unused') },
    createSupervisor: () => ({ live: false, ensure: async () => {}, send: async input => { sent.push(input); return { status: 'completed', text: '' } }, stop: async () => {}, ownershipWithdrawn() {} }),
  })
  // A key that reads as there, with no provider behind it: the fake supervisor answers.
  t.mock.method(chat.host.credentials, 'leadStatus', async () => ({ configured: true, protection: 'synthetic cipher' }))
  t.mock.method(chat.host.credentials, 'resolveLead', async () => 'synthetic-value') // hd-secrets-ok: synthetic provider credential
  await service.setEnabled(true)
  await personLooks(chat.host)
  const ask = (key: string) => chat.host.call('lead/thread/send', { idempotencyKey: key, text: 'Inspect the task' })
  const closed = (error: unknown) => (error as { wireCode?: string }).wireCode === 'lead-project-closed'
  return { chat, ask, closed }
}

test('the Lead’s project: closed with the words it has, open at once after the press, with the earlier chats', async t => {
  const { chat, ask, closed } = await withLead(t)
  await chat.replace()
  await assert.rejects(ask('closed'), closed)
  assert.equal((await chat.host.call('lead/thread/read', {})).waitReason, 'lead-request-project-closed')
  await chat.host.call('workspace/open', { path: chat.path, chosen: true })
  await ask('open')
  assert.notEqual((await chat.host.call('lead/thread/read', {})).waitReason, 'lead-request-project-closed')
  await chat.rowWhen(one => one.folderGone === false && !one.folderReplaced, 'the earlier chat to be listed')
  await chat.say('after the press')
  assert.ok(chat.heard.includes('after the press'))
})

test('the Lead’s project stays open after an older folder was copied into it', { skip: process.platform !== 'darwin' }, async t => {
  const { chat, ask } = await withLead(t)
  const older = join(chat.home, 'older')
  await mkdir(older)
  await utimes(older, new Date('2020-01-01'), new Date('2020-01-01'))
  execFileSync('cp', ['-Rp', `${older}/.`, `${chat.path}/`])
  await ask('open')
  assert.notEqual((await chat.host.call('lead/thread/read', {})).waitReason, 'lead-request-project-closed')
})
