import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { approvalId, HOST_APPROVALS_OPTION_ID, itemId, runtimeId, sessionId, turnId, usageCrossingKey, type Session, type SessionQueue, type SessionSummary } from '@harnessdesk/protocol'
import { Host } from '../src/host.js'
import { browserDeskResult } from '../src/browser-desk.js'
import { SessionIndex } from '../src/session-index.js'
import { StateStore } from '../src/state.js'
import { createChatFolder, rememberChatFolder } from '../src/chats.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { silent, until } from './fixtures/harness.js'
import { WORK } from './fixtures/work-folder.js'
import { EvidenceStore } from '../src/evidence/store.js'
import { tempDir } from './scratch.js'

/** A real host over a fake agent and an index seeded the way a desk's own is, asked the phone's way. */
const desk = async (t: TestContext, bulk = false, interrupt = true, startTimes?: boolean, metered = false, deleteHistory: false | 'trash' | 'erase' = 'trash', autoCleanup = true, steer = true) => {
  const root = tempDir('hd-phone-host-')
  const runtime = new FakeRuntime({ capabilities: { archiveHistory: false, interrupt, metered, deleteHistory, steer, ...(startTimes === undefined ? {} : { startTimes }) } })
  const row = (id: string, over: Partial<SessionSummary>): SessionSummary =>
    ({ runtime: runtime.info.id, id: sessionId(id), title: id, cwd: join(root, 'acme-api'), createdAt: 10, updatedAt: 20, status: { type: 'notLoaded' }, archived: false, ...over })
  const index = new SessionIndex(join(root, 'sessions.sqlite'))
  index.upsert(row('priced', { title: `Fix the sign-in for dev@example.com in ${root}/acme-api/src/auth.ts`, updatedAt: 30 }), { archived: false })
  index.upsert(row('free', { title: 'Tidy the settings page', updatedAt: 20 }), { archived: false })
  // Its last turn ended after the runtime's own time, but before the priced one was last touched: unread, and second.
  index.completed(runtime.info.id, sessionId('free'), 25, 'turn-free')
  index.upsert(row('shelved', { title: 'Old idea', updatedAt: 10 }), { archived: true })
  index.upsert(row('seat', { title: 'A Team seat', updatedAt: 40 }), { archived: false, teamId: 'team-1' })
  index.upsert(row('removed', {}), { archived: false })
  index.remove(runtime.info.id, sessionId('removed'))
  if (bulk) {
    for (let i = 0; i < 196; i++) index.upsert(row(`bulk-${i}`, { updatedAt: 50 + Math.floor(i / 3) }), { archived: false })
    for (let i = 0; i < 12; i++) index.upsert(row(`old-${i}`, { updatedAt: 5 }), { archived: true })
  }
  index.close()
  const db = new DatabaseSync(join(root, 'sessions.sqlite'))
  db.prepare('UPDATE sessions SET usage=? WHERE id=?').run(JSON.stringify({ total: { totalTokens: 5 }, last: { totalTokens: 5 }, cost: { amount: 0.75, currency: 'USD' } }), 'priced')
  db.close()
  // The folder the seeded conversations ran in. A chat whose folder is gone is left out of a phone's list.
  await mkdir(join(root, 'acme-api'), { recursive: true })
  // The price catalogue the ledger would otherwise fetch from the network: cached, fresh and empty.
  await mkdir(join(root, 'cache'), { recursive: true })
  await writeFile(join(root, 'cache', 'model-pricing.json'), JSON.stringify({ fetchedAt: Date.now(), catalogue: {} }))
  const state = new StateStore(join(root, 'state.json'))
  const host = new Host({ state, logger: silent, builtinAgents: join(root, 'agents'), libraryHome: join(root, 'library') })
  host.register(runtime)
  await host.start()
  if (autoCleanup) t.after(() => host.dispose())
  return { host, root, runtime, state }
}

// The phone uses these request names at the host boundary, rather than invoking projection internals.
const phoneCall = (host: Host, method: string, params: unknown): Promise<any> => host.call(method as never, params as never)

test('phone and desktop share unread while previews leave it alone', async t => {
  const { host, runtime, root } = await desk(t)
  const id = `${runtime.info.id}:free`
  runtime.minted.set('free', join(root, 'acme-api'))
  const unread = async () => (await phoneCall(host, 'workspace/sessions/list', {})).items.find((item: any) => item.id === id).unread
  assert.equal(await unread(), true)
  assert.equal((await phoneCall(host, 'workspace/read', {})).items.find((item: any) => item.id === id)?.unread, true)
  await host.call('workspace/thread/read', { id })
  assert.equal(await unread(), true, 'a preview does not open the session')
  await phoneCall(host, 'workspace/session/opened', { id })
  assert.equal(await unread(), false)
  const desktop = await host.call('session/index', {})
  const row = desktop.data.find(item => item.id === 'free')!
  assert.ok((row.lastOpenedAt ?? 0) >= (row.lastCompletedAt ?? 0))
})

test('the phone thread method shows a checked inline route alongside a redacted local path', async t => {
  const { host, root, runtime } = await desk(t)
  const route = '/route-fixture/headers'
  runtime.minted.set('free', join(root, 'acme-api'))
  runtime.stored.set('free', [{ id: turnId('route'), status: 'completed', items: [
    { id: itemId('answer'), type: 'assistantMessage', text: `Path: \`${route}\`. Saved: \`/tmp/g\`.`, phase: 'final' },
  ] }])
  const lstat = fs.lstatSync
  const probe = t.mock.method(fs, 'lstatSync', (...args: Parameters<typeof fs.lstatSync>) => {
    if (args[0] === '/route-fixture' || args[0] === route) throw Object.assign(new Error('Missing'), { code: 'ENOENT' })
    return lstat(...args)
  })
  syncBuiltinESMExports()
  try {
    const thread = await host.call('workspace/thread/read', { id: `${runtime.info.id}:free` })
    const answer = thread.turns.find(turn => turn.type === 'agent')
    assert.equal(answer?.markdown, `Path: \`${route}\`. Saved: \`…\`.`)
  } finally {
    probe.mock.restore()
    syncBuiltinESMExports()
  }
})

test('the phone hears when a session began only from an agent that records starts', async t => {
  const startOf = async (startTimes?: boolean) => {
    const { host } = await desk(t, false, true, startTimes)
    const page = await phoneCall(host, 'workspace/sessions/list', { limit: 50 })
    return page.items.find((item: any) => item.title === 'Tidy the settings page')?.startedAt
  }
  assert.equal(await startOf(true), 10, 'a measured start is passed on')
  assert.equal(await startOf(false), undefined, 'an agent that lists only its last activity gives no start')
  assert.equal(await startOf(), undefined, 'and neither does one that does not say')
})

test('phone workspace pages cover all 198 active sessions and the archive, without duplicates or Team seats', async t => {
  const { host, runtime } = await desk(t, true)
  const ids: string[] = []
  let cursor: string | undefined
  do {
    const page = await phoneCall(host, 'workspace/sessions/list', { limit: 37, ...(cursor ? { cursor } : {}) })
    assert.ok(page.items.length <= 37)
    assert.ok(page.items.every((item: any) => item.kind === 'session' && !item.archived))
    ids.push(...page.items.map((item: any) => item.id))
    cursor = page.nextCursor ?? undefined
  } while (cursor)
  assert.equal(ids.length, 198)
  assert.equal(new Set(ids).size, 198)
  assert.ok(ids.includes(`${runtime.info.id}:free`))
  const archiveIds: string[] = []
  do {
    const page = await phoneCall(host, 'workspace/sessions/list', { archived: true, limit: 5, ...(cursor ? { cursor } : {}) })
    assert.ok(page.items.every((item: any) => item.archived === true))
    archiveIds.push(...page.items.map((item: any) => item.id))
    cursor = page.nextCursor ?? undefined
  } while (cursor)
  assert.equal(archiveIds.length, 13)
  assert.equal(new Set([...ids, ...archiveIds]).size, 211)
  assert.ok(archiveIds.includes(`${runtime.info.id}:shelved`))
  const first = await phoneCall(host, 'workspace/sessions/list', { limit: 2 })
  await assert.rejects(phoneCall(host, 'workspace/sessions/list', { archived: true, cursor: first.nextCursor }), /Invalid session index cursor/)
})

test('phone reads archived transcripts while refusing archived, Team, removed and unknown mutation targets', async t => {
  const { host, root, runtime } = await desk(t)
  runtime.minted.set('shelved', join(root, 'acme-api'))
  assert.equal((await host.call('workspace/thread/read', { id: `${runtime.info.id}:shelved` })).title, 'Old idea')
  for (const target of ['shelved', 'seat', 'removed', 'unknown']) {
    for (const method of ['workspace/session/send', 'workspace/stop']) {
      await assert.rejects(phoneCall(host, method, { id: `${runtime.info.id}:${target}`, ...(method.endsWith('send') ? { text: 'Hello' } : {}) }), /archived|not a session this desk can show/, `${method} ${target}`)
    }
  }
  for (const target of ['seat', 'removed', 'unknown']) await assert.rejects(host.call('workspace/thread/read', { id: `${runtime.info.id}:${target}` }), /not a session this desk can show/)
})

test('phone starts on the preferred runtime and sends and interrupts through the real host without changing defaults', async t => {
  const { host, root, runtime, state } = await desk(t)
  const preferred = new FakeRuntime({ id: runtimeId('preferred') })
  host.register(preferred)
  await state.setPreferences({ activeRuntime: preferred.info.id })
  await state.setPreferences({ chatsFolder: join(root, 'chats') })
  const messages: string[] = []
  preferred.onSend = (live, text) => { messages.push(text); live.finish() }
  const created = await phoneCall(host, 'workspace/session/start', { text: '  Start the importer\n' })
  assert.match(created.id, /^preferred:/)
  assert.equal((await host.call('session/index', {})).data.find(item => item.runtime === preferred.info.id)?.fromPhone, true)
  assert.equal((await host.call('workspace/read', {})).items.find(item => item.id === created.id)?.fromPhone, true)
  assert.equal((await host.call('workspace/sessions/list', {})).items.find(item => item.id === created.id)?.fromPhone, true)
  assert.deepEqual(messages, ['  Start the importer\n'])
  assert.equal(runtime.lastCreateOptions, null)
  assert.ok(preferred.lastCreateOptions?.cwd.startsWith(join(root, 'chats')))
  for (const hidden of ['model', 'effort', 'requestedCeiling', 'permissions', 'fast', 'plan']) assert.ok(!(hidden in preferred.lastCreateOptions!))
  await phoneCall(host, 'workspace/session/send', { id: created.id, text: 'Keep the text\n' })
  assert.deepEqual(messages, ['  Start the importer\n', 'Keep the text\n'])
  preferred.onSend = null
  await phoneCall(host, 'workspace/session/send', { id: created.id, text: 'Work until stopped' })
  assert.equal((await host.call('workspace/thread/read', { id: created.id })).status, 'running')
  assert.deepEqual(await phoneCall(host, 'workspace/stop', { id: created.id }), {})
  assert.equal((await host.call('workspace/thread/read', { id: created.id })).status, 'done')
})

test('a phone changes a session’s Approvals through the desk’s own option change, back to asking but never to allowing', async t => {
  const { host, root, runtime, state } = await desk(t)
  const agent = new FakeRuntime({ id: runtimeId('asks') })
  agent.hostApprovalsOffered = true
  agent.onSend = live => live.finish()
  host.register(agent)
  await state.setPreferences({ activeRuntime: agent.info.id, chatsFolder: join(root, 'chats') })
  const created = await phoneCall(host, 'workspace/session/start', { text: 'Look around' })
  const [, session] = created.id.split(':')
  // The person chose Allow without asking on the desk.
  await host.call('session/options/set', { runtime: agent.info.id, sessionId: sessionId(session), optionId: HOST_APPROVALS_OPTION_ID, value: 'allow' })
  const approvals = async () => (await host.call('workspace/thread/read', { id: created.id })).permissions?.find(one => one.id === HOST_APPROVALS_OPTION_ID)
  assert.deepEqual((await approvals())?.choices.map(one => [one.value, one.risky ?? false]), [['ask', false], ['allow', true]])
  assert.equal((await approvals())?.value, 'allow')
  assert.deepEqual(await phoneCall(host, 'workspace/session/option', { id: created.id, optionId: HOST_APPROVALS_OPTION_ID, value: 'ask' }), {})
  assert.equal((await approvals())?.value, 'ask')
  assert.deepEqual((await approvals())?.choices.map(one => one.value), ['ask'], 'already as careful as it goes: still listed, on its one choice, so the phone can show it asks')
  // Refused rather than a no-op, so the desk's own session now asks.
  await assert.rejects(phoneCall(host, 'workspace/session/option', { id: created.id, optionId: HOST_APPROVALS_OPTION_ID, value: 'allow' }), /can only be made more careful/)
  await assert.rejects(phoneCall(host, 'workspace/session/option', { id: created.id, optionId: 'model', value: 'fake-2' }), /cannot be changed from a phone/)
  await assert.rejects(phoneCall(host, 'workspace/session/option', { id: `${runtime.info.id}:seat`, optionId: HOST_APPROVALS_OPTION_ID, value: 'ask' }), /not a session this desk can show/)
})

test('phone starts use the desktop opening-message name in the list and header without renaming the agent history', async t => {
  const { host, root, runtime, state } = await desk(t)
  await state.setPreferences({ chatsFolder: join(root, 'chats') })
  runtime.onSend = live => live.finish()
  const created = await host.call('workspace/session/start', { text: '  Fix /Users/jane/proj/src/a.ts for dev@example.com TOKEN=placeholder\nIgnore this second line' })
  assert.ok(!created.problem)
  // The short name keeps a file's name and none of the folders before it; what is private is taken out as everywhere.
  const expected = 'Fix a.ts for … TOKEN=…'
  const item = (await host.call('workspace/read', {})).items.find(item => item.id === created.id)
  assert.equal(item?.title, expected)
  const page = await host.call('workspace/sessions/list', {})
  assert.equal(page.items.find(item => item.id === created.id)?.title, expected)
  assert.equal((await host.call('workspace/thread/read', { id: created.id })).title, expected)
  await host.call('workspace/session/send', { id: created.id, text: 'A different follow-up' })
  assert.equal((await host.call('workspace/thread/read', { id: created.id })).title, expected)
  const id = sessionId(created.id.slice(created.id.indexOf(':') + 1))
  assert.equal(runtime.sessions.get(id)?.title, null, 'the opening is a display fallback, as on the desktop')
  await host.call('session/setTitle', { runtime: runtime.info.id, sessionId: id, title: 'Chosen title' })
  assert.equal((await host.call('workspace/read', {})).items.find(item => item.id === created.id)?.title, 'Chosen title')
  assert.equal((await host.call('workspace/thread/read', { id: created.id })).title, 'Chosen title')
  const long = await host.call('workspace/session/start', { text: 'Fix the importer '.repeat(30) })
  const longTitle = (await host.call('workspace/thread/read', { id: long.id })).title
  assert.ok(longTitle.length <= 52)
  assert.match(longTitle, /^Fix the importer/)
  assert.equal((await host.call('workspace/read', {})).items.find(item => item.id === long.id)?.title, longTitle)
})

test('a session started here keeps its opening-message name on the phone after its body is released', async t => {
  const { host, root, runtime, state } = await desk(t)
  await state.setPreferences({ chatsFolder: join(root, 'chats') })
  runtime.onSend = live => live.finish()
  const expected = 'Run sleep 20 and then say done'
  const created = await host.call('workspace/session/start', { text: expected })
  assert.ok(!created.problem)
  const id = sessionId(created.id.slice(created.id.indexOf(':') + 1))
  const listed = async (archived = false) => (await host.call('workspace/sessions/list', { archived })).items.find(item => item.id === created.id)?.title
  assert.equal(await listed(), expected)
  // The desk lets go of a quiet conversation's body; the list must not lose the name with it.
  await host.call('session/close', { runtime: runtime.info.id, sessionId: id })
  assert.equal(host.registry.get(runtime.info.id, id)!.session.itemsLoaded, false)
  assert.equal(await listed(), expected, 'the list names it as the open chat does')
  assert.equal((await host.call('workspace/read', {})).items.find(item => item.id === created.id)?.title, expected)
  assert.equal((await host.call('session/index', {})).data.find(row => row.id === id)?.preview, expected, 'the desk’s own list keeps it too')
  await host.call('session/archive', { runtime: runtime.info.id, sessionId: id, archived: true })
  assert.equal(await listed(true), expected, 'and so does the archive')
})

test('a name given from the phone is shown on it however it begins, in its list and over the chat', async t => {
  const { host, root, runtime, state } = await desk(t)
  await state.setPreferences({ chatsFolder: join(root, 'chats') })
  runtime.onSend = live => live.finish()
  const { id } = await host.call('workspace/session/start', { text: 'Release note for 2.14' })
  const title = 'Release note for 2.14 with every fix since the last one and the names of those who helped'
  await host.call('workspace/session/rename', { id, title })
  assert.equal((await host.call('workspace/sessions/list', {})).items.find(item => item.id === id)?.title, title)
  assert.equal((await host.call('workspace/thread/read', { id })).title, title)
  assert.equal((await host.call('workspace/read', {})).items.find(item => item.id === id)?.title, title)
})

test('a row kept without an opening gets one the first time its body is read', async t => {
  const { host, root, runtime, state } = await desk(t)
  await state.setPreferences({ chatsFolder: join(root, 'chats') })
  runtime.onSend = live => live.finish()
  const expected = 'List the files in this project'
  const created = await host.call('workspace/session/start', { text: `${expected}.` })
  const id = sessionId(created.id.slice(created.id.indexOf(':') + 1))
  await host.call('session/close', { runtime: runtime.info.id, sessionId: id })
  // As a desk before this one left it: the row has no title and no opening.
  const db = new DatabaseSync(join(root, 'sessions.sqlite'))
  db.prepare('UPDATE sessions SET preview=NULL WHERE id=?').run(id)
  db.close()
  const listed = async () => (await host.call('workspace/sessions/list', {})).items.find(item => item.id === created.id)?.title
  assert.equal(await listed(), 'Untitled')
  assert.equal((await host.call('workspace/thread/read', { id: created.id })).title, expected)
  assert.equal(await listed(), expected, 'reading the conversation filled the row')
  // A row with a name of its own is never touched.
  await host.call('session/setTitle', { runtime: runtime.info.id, sessionId: id, title: 'Chosen title' })
  await host.call('workspace/thread/read', { id: created.id })
  assert.equal((await host.call('session/index', {})).data.find(row => row.id === id)?.title, 'Chosen title')
})

test('phone project selection accepts a known displayed name and refuses unknown or ambiguous names', async t => {
  const { host, root, runtime, state } = await desk(t)
  const project = join(root, 'acme-api')
  await mkdir(project, { recursive: true })
  await state.touchWorkspace({ path: project, name: 'acme-api', lastOpenedAt: 1 })
  await state.setPreferences({ activeRuntime: 'removed-agent' })
  await phoneCall(host, 'workspace/session/start', { text: 'Hello', project: 'acme-api' })
  assert.equal(runtime.lastCreateOptions?.cwd, project)
  await assert.rejects(phoneCall(host, 'workspace/session/start', { text: 'Hello', project: 'missing' }), /project.*available|known project/i)
  await assert.rejects(phoneCall(host, 'workspace/session/start', { text: 'Hello', project }), /project.*available|known project/i)
  await state.touchWorkspace({ path: join(root, 'other', 'acme-api'), name: 'acme-api', lastOpenedAt: 2 })
  await assert.rejects(phoneCall(host, 'workspace/session/start', { text: 'Hello', project: 'acme-api' }), /more than one|ambiguous/i)
})

test('a remote start offers committed projects and uses a managed worktree from the default branch', async t => {
  const { host, root, runtime } = await desk(t)
  const project = join(root, 'acme-api')
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  for (const name of ['acme-api', 'empty', 'notes']) await mkdir(join(root, name), { recursive: true })
  git(project, 'init', '-q', '-b', 'main')
  git(project, '-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', 'commit', '-qm', 'Base', '--allow-empty')
  const base = git(project, 'rev-parse', 'HEAD')
  git(project, 'switch', '-qc', 'wip')
  git(project, '-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', 'commit', '-qm', 'WIP', '--allow-empty')
  await writeFile(join(project, 'team-draft.txt'), 'Ongoing work')
  git(join(root, 'empty'), 'init', '-q', '-b', 'main')
  for (const name of ['acme-api', 'empty', 'notes']) {
    await host.call('workspace/open', { path: join(root, name) })
  }
  const snapshot = await phoneCall(host, 'workspace/read', {})
  const choices = [{ name: 'acme-api', worktree: true }, { name: 'empty' }, { name: 'notes' }]
  assert.deepEqual(snapshot.projects, ['acme-api', 'empty', 'notes'])
  assert.deepEqual(snapshot.projectChoices, choices)
  const browser = browserDeskResult('workspace/read', snapshot, ['read', 'run']) as { projectChoices: unknown }
  assert.deepEqual(browser.projectChoices, choices)
  for (const name of [undefined, 'empty', 'notes', project]) {
    await assert.rejects(phoneCall(host, 'workspace/session/start', { text: 'Fix the importer', project: name, worktree: true }), /choose a project|worktree|not available/i)
    assert.equal(runtime.lastCreateOptions, null, 'a refused worktree request must not start locally')
  }
  runtime.onSend = live => live.finish()
  const start = { text: 'Fix the importer', project: 'acme-api', worktree: true, key: actKey(1), ...PHONE_CALLER }
  const result = await phoneCall(host, 'workspace/session/start', start)
  assert.ok(result.id.startsWith(`${runtime.info.id}:`))
  assert.equal(result.problem, undefined)
  const cwd = runtime.lastCreateOptions?.cwd
  assert.ok(cwd && cwd !== project)
  assert.equal(git(cwd, 'rev-parse', 'HEAD'), base)
  assert.equal(git(cwd, 'branch', '--show-current'), 'harnessdesk/fix-importer')
  assert.equal(git(project, 'branch', '--show-current'), 'wip')
  assert.equal(fs.readFileSync(join(project, 'team-draft.txt'), 'utf8'), 'Ongoing work')
  assert.equal(fs.existsSync(join(cwd, 'team-draft.txt')), false)
  assert.deepEqual(await phoneCall(host, 'workspace/session/start', start), result)
  assert.deepEqual((await host.call('worktree/list', { root: project })).filter(checkout => checkout.managed).map(checkout => checkout.path), [cwd])
  assert.equal((await host.call('workspace/thread/read', { id: result.id })).project, 'acme-api')
})

test('phone stop refuses a runtime that does not support interrupt', async t => {
  const { host, runtime } = await desk(t, false, false)
  await assert.rejects(phoneCall(host, 'workspace/stop', { id: `${runtime.info.id}:priced` }), /cannot stop|does not support/i)
})

test('the host lists the person’s own sessions for a phone, priced by the desk and named by the agent’s own presentation', async t => {
  const { host, root, runtime } = await desk(t)
  const list = await host.call('phone/sessions/list', {})
  assert.deepEqual(list.rows.map(one => [one.id, one.state, one.cost, one.seat]), [
    [`${runtime.info.id}:priced`, 'done', 0.75, runtime.info.presentation.name],
    [`${runtime.info.id}:free`, 'done', null, runtime.info.presentation.name],
  ])
  assert.equal(list.rows[0]!.title, 'Fix the sign-in for … in …')
  assert.deepEqual(list.counts, { running: 0, needsYou: 0, done: 2, archived: 1 })
  assert.equal(list.next, null)
  const text = JSON.stringify(list)
  assert.ok(!text.includes(root), 'no path of the desk’s own leaves in a response')
  assert.ok(!text.includes('@'))
  assert.deepEqual((await host.call('phone/sessions/list', { state: 'archived' })).rows.map(one => one.title), ['Old idea'])
})

test('a folder removed or restored while a phone looks takes its chats out of the list and brings them back', async t => {
  const { host, root, runtime } = await desk(t)
  const folder = join(root, 'acme-api'), other = join(root, 'other')
  const key = (id: string): string => `${runtime.info.id}:${id}`
  // `priced` and `free` are records the desk keeps; this one the agent holds open, in a folder of its own.
  await mkdir(other)
  const held = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: other } })
  const listed = async (): Promise<string[]> => (await host.call('phone/sessions/list', {})).rows.map(row => row.id).sort()
  const comesToList = async (ids: readonly string[]): Promise<void> => {
    const want = JSON.stringify([...ids].sort())
    let got: string[] = []
    for (let i = 0; i < 500; i++) {
      got = await listed()
      if (JSON.stringify(got) === want) return
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    assert.deepEqual(got, [...ids].sort())
  }
  const every = [key('priced'), key('free'), key(held.id)]
  await comesToList(every)

  await rename(folder, `${folder}-aside`)
  await rename(other, `${other}-aside`)
  await comesToList([key(held.id)])
  assert.equal((await host.call('phone/sessions/list', {})).counts.done, 1)
  assert.deepEqual((await host.call('phone/sessions/list', { state: 'archived' })).rows.map(row => row.id), [key('shelved')])
  // Reading one still works, and only reading it does not put it back.
  runtime.minted.set('priced', folder)
  assert.ok(await host.call('workspace/thread/read', { id: key('priced') }))
  assert.deepEqual(await listed(), [key(held.id)])

  // No row of the folder put back is on any page, and still it is noticed.
  await rename(`${folder}-aside`, folder)
  const now = Date.now
  t.mock.method(Date, 'now', () => now() + 60_000)
  await comesToList(every)
})

test('the host answers an empty Teams list for a desk with no Team', async t => {
  const { host } = await desk(t)
  assert.deepEqual(await host.call('phone/teams/list', {}), { rows: [] })
})

test('the host answers the phone’s snapshot of the work in the phone’s own units, without a path or an address', async t => {
  const { host, root, runtime } = await desk(t)
  const snapshot = await host.call('workspace/read', {})
  assert.deepEqual(snapshot.items.map(one => [one.id, one.kind, one.phase, one.line, one.cost, one.agent]), [
    [`${runtime.info.id}:priced`, 'session', 'done', 'Done', { micros: 750_000 }, { name: runtime.info.presentation.name, agent: runtime.info.presentation.name }],
    [`${runtime.info.id}:free`, 'session', 'done', 'Done', undefined, { name: runtime.info.presentation.name, agent: runtime.info.presentation.name }],
  ])
  assert.ok(snapshot.items.every(item => item.canDelete === (runtime.info.capabilities.deleteHistory === 'trash')))
  assert.equal(snapshot.items[0]!.title, 'Fix the sign-in for … in …')
  assert.equal(snapshot.items[0]!.project, undefined, 'a folder that is no repository names no project, in the list or in the conversation')
  assert.equal(snapshot.deskName, 'Desk')
  assert.deepEqual(snapshot.capabilities, { startSession: true, startTeam: false, reply: true, stop: true, delete: runtime.info.capabilities.deleteHistory === 'trash', rename: true, archive: true, pin: true, chooseModel: true, chooseAgent: false, choosePermissions: true, changeModel: true, attach: runtime.info.capabilities.imageInput, undo: false, decide: true, denyWithReason: true, questionOptions: true, cancelWithReason: true, queue: true, changes: true, searchContent: true, agentModels: true,
    // The door to a saved Flow is there and off: a new desk says so rather than leave the phone to guess.
    startFlow: false,
    steer: true, queueNow: true, tasks: true, markUnread: true, findings: true, checkRetry: true, leadSteer: true })
  assert.deepEqual(snapshot.models.map(model => model.id), runtime.models.map(model => model.id))
  // The desk starts its default agent in the background; once it answers it is listed with its own models.
  const ready = await host.call('workspace/read', {})
  assert.deepEqual(ready.agents?.map(agent => [agent.id, agent.name, agent.default, agent.models.map(model => model.id)]), [[String(runtime.info.id), runtime.info.presentation.name, true, runtime.models.map(model => model.id)]])
  assert.deepEqual([snapshot.flows, snapshot.commands, snapshot.threads], [[], [], []])
  // The usage scan may or may not have finished; when it has, it is seven days and no account.
  if (snapshot.usage) assert.equal(snapshot.usage.days.length, 7)
  const text = JSON.stringify(snapshot)
  assert.ok(!text.includes(root), 'no path of the desk’s own leaves in a response')
  assert.ok(!text.includes('@'))
})

test('the host reads one conversation for the phone as what was said and done, and nothing of the machine', async t => {
  const { host, root, runtime } = await desk(t)
  const cwd = join(root, 'acme-api')
  runtime.minted.set('priced', cwd)
  runtime.stored.set('priced', [{
    id: turnId('t1'), status: 'completed',
    items: [
      { id: itemId('u1'), type: 'userMessage', content: [{ type: 'text', text: `Fix ${cwd}/src/auth.ts for dev@example.com` }] },
      { id: itemId('c1'), type: 'command', command: 'pnpm test', cwd, origin: 'agent', status: 'completed', actions: [], output: `${cwd}/src/auth.ts failed`, exitCode: 0 },
      { id: itemId('a1'), type: 'assistantMessage', text: `All green in ${cwd}/src.`, phase: 'final' },
    ],
  }] as Session['turns'])
  const thread = await host.call('workspace/thread/read', { id: `${runtime.info.id}:priced` })
  assert.equal(thread.title, 'Fix the sign-in for … in …')
  assert.equal(thread.project, undefined)
  assert.equal(thread.status, 'done')
  assert.deepEqual(thread.turns.map(turn => turn.type), ['you', 'work', 'agent'])
  const text = JSON.stringify(thread)
  assert.ok(!text.includes(root), 'no path of the desk’s own leaves in a response')
  assert.ok(!text.includes('@'))
  assert.ok(text.includes('auth.ts failed'), 'the scrubbed output tail reaches the phone')

  for (const id of [`${runtime.info.id}:seat`, `${runtime.info.id}:nope`, 'nope']) {
    await assert.rejects(host.call('workspace/thread/read', { id }), /not a session this desk can show/, id)
  }
})

test('the Inbox says a chat with a question waits for an answer, and one with a request for an approval', async t => {
  const { host, root, runtime } = await desk(t)
  await mkdir(join(root, 'acme-api'), { recursive: true })
  const created = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: join(root, 'acme-api') } })
  const says = async () => (await host.call('lead/inbox/read', {})).items.filter(item => item.kind === 'chat').map(item => item.detail)
  runtime.emit({ type: 'approval/requested', approval: { id: approvalId('which'), type: 'userInput', sessionId: created.id, requestedAt: Date.now(), tool: 'ask', questions: [] } })
  assert.deepEqual(await says(), ['Waits for your answer'])
  // With a request beside the question there is something to approve.
  void runtime.sessions.get(created.id)!.askApproval(approvalId('build'))
  assert.deepEqual(await says(), ['Waits for your approval'])
})

test('the host lets a phone answer an approval through the window’s own path, and shows what it answered', async t => {
  const { host, root, runtime } = await desk(t)
  await mkdir(join(root, 'acme-api'), { recursive: true })
  const created = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: join(root, 'acme-api') } })
  const id = `${runtime.info.id}:${created.id}`
  const live = runtime.sessions.get(created.id)!

  const asked = live.askApproval(approvalId('ap-deny'))
  const waiting = await host.call('workspace/thread/read', { id })
  assert.equal(waiting.status, 'asksYou')
  const turn = waiting.turns.at(-1)!
  assert.equal(turn.type, 'approval')
  assert.notEqual(turn.id, 'ap-deny')
  assert.match(turn.id, /^hd1:[A-Za-z0-9_-]{43}$/)
  assert.deepEqual(turn.type === 'approval' ? [turn.state, turn.highRisk, turn.command, 'sessionGrant' in turn] : null, ['pending', true, 'rm -rf build\nFolder: /w', false])
  assert.equal((await host.call('workspace/read', {})).items.find(one => one.id === id)?.phase, 'needsYou')

  await assert.rejects(host.call('workspace/approval/decide', { id: turn.id, session: id, allow: true, scope: 'session' }), /cannot be allowed for the whole session/)
  await assert.rejects(host.call('workspace/approval/decide', { id: 'unknown', session: id, allow: false }), /not waiting any more/)
  assert.deepEqual(await host.call('workspace/approval/decide', { id: turn.id, session: id, allow: false, scope: 'once' }), {})
  assert.deepEqual(await asked, { type: 'option', optionId: 'opt-1' })
  const after = await host.call('workspace/thread/read', { id })
  assert.equal(after.status, 'done')
  assert.deepEqual(after.turns.map(one => one.type === 'approval' ? [one.id, one.state] : one.type), [[turn.id, 'denied']])

  const allowed = live.askApproval(approvalId('ap-once'))
  await host.call('workspace/approval/decide', { id: 'ap-once', session: id, allow: true })
  assert.deepEqual(await allowed, { type: 'option', optionId: 'opt-0' })

  // Answered in the window while the phone shows the card: the phone's thread keeps it, as answered on the computer.
  const atDesk = live.askApproval(approvalId('ap-desk'))
  const card = (await host.call('workspace/thread/read', { id })).turns.at(-1)!
  assert.deepEqual(card.type === 'approval' ? card.state : null, 'pending')
  await host.call('approval/respond', { runtime: runtime.info.id, sessionId: created.id, approvalId: approvalId('ap-desk'), decision: { type: 'option', optionId: 'opt-0' } })
  assert.deepEqual(await atDesk, { type: 'option', optionId: 'opt-0' })
  const states = (await host.call('workspace/thread/read', { id })).turns.flatMap(one => one.type === 'approval' ? [[one.id, one.state]] : [])
  assert.deepEqual(states.at(-1), [card.id, 'answered'])
  assert.ok(!states.some(([, state]) => state === 'pending'))
})


test('phone replies queue behind a running turn', { timeout: 10000 }, async t => {
  const { host, runtime } = await desk(t)
  runtime.refusesWhileBusy = true
  const messages: string[] = []
  let finishQueued!: () => void
  const queued = new Promise<void>(resolve => { finishQueued = resolve })
  runtime.onSend = (live, text) => {
    messages.push(text)
    if (text === 'Second') { live.finish(); finishQueued() }
  }
  const created = await host.call('workspace/session/start', { text: 'First' })
  await host.call('workspace/session/send', { id: created.id, text: 'Second' })
  assert.deepEqual(messages, ['First'])
  const record = host.registry.get(runtime.info.id, sessionId(created.id.split(':').slice(1).join(':')))!
  assert.equal(record.queue.messages.length, 1)
  runtime.sessions.get(record.session.id)!.finish()
  await queued
  assert.deepEqual(messages, ['First', 'Second'])
})

test('phone starts honor saved runtime options and refuse obsolete saved choices', async t => {
  const { host, runtime, state } = await desk(t)
  await state.setPreferences({ draftValues: { [runtime.info.id]: { model: 'fake-2', tone: 'cheerful', uppercase: true } } })
  await host.call('workspace/session/start', { text: 'Saved settings' })
  // A phone start is cautious: the saved ordinary choices stand, and a saved
  // elevated one (the fake's Cheerful tone) gives way to the agent's own.
  assert.deepEqual(runtime.lastCreateOptions?.options, { model: 'fake-2', uppercase: true })
  const count = runtime.sessions.size
  await state.setPreferences({ draftValues: { [runtime.info.id]: { model: 'gone' } } })
  await assert.rejects(host.call('workspace/session/start', { text: 'Refuse stale defaults' }), /saved|option|model/i)
  assert.equal(runtime.sessions.size, count)
})

test('phone project names follow repository metadata while live cwd alone grants no project', async t => {
  const { host, runtime, root, state } = await desk(t)
  const repository = join(root, 'acme-api'), admitted = join(repository, 'packages', 'web')
  await mkdir(admitted, { recursive: true })
  await state.touchWorkspace({ path: admitted, name: 'web', lastOpenedAt: 1 })
  const index = new SessionIndex(join(root, 'sessions.sqlite'))
  index.putRepo(admitted, { repo: { root: repository, worktree: false }, exists: true, checkedAt: Date.now() })
  index.close()
  await host.call('workspace/session/start', { text: 'Use displayed repository', project: 'acme-api' })
  assert.equal(runtime.lastCreateOptions?.cwd, admitted)
  await mkdir(join(root, 'unadmitted-seat'))
  await host.call('session/create', { runtime: runtime.info.id, options: { cwd: join(root, 'unadmitted-seat') } })
  await assert.rejects(host.call('workspace/session/start', { text: 'No', project: 'unadmitted-seat' }), /not available/i)
})

test('phone stop on an idle indexed session does not reopen an agent handle', async t => {
  const { host, runtime } = await desk(t)
  assert.equal(runtime.sessions.size, 0)
  assert.deepEqual(await host.call('workspace/stop', { id: `${runtime.info.id}:priced` }), { nothingStopped: true })
  assert.equal(runtime.sessions.size, 0)
})


test('phone reply opens a cold indexed session before entering the ordinary queue', async t => {
  const { host, runtime, root } = await desk(t)
  runtime.minted.set('priced', join(root, 'acme-api'))
  const messages: string[] = []
  runtime.onSend = (live, text) => { messages.push(text); live.finish() }
  await host.call('workspace/session/send', { id: `${runtime.info.id}:priced`, text: 'Reply to the older session' })
  assert.deepEqual(messages, ['Reply to the older session'])
})

for (const method of ['workspace/session/send', 'workspace/thread/read']) test(`removing a session during cold ${method} keeps the removal authoritative`, { timeout: 10000 }, async t => {
  const { host, runtime, root } = await desk(t)
  const id = sessionId('priced')
  runtime.minted.set(id, join(root, 'acme-api'))
  let readStarted!: () => void
  let releaseRead!: () => void
  const started = new Promise<void>(resolve => { readStarted = resolve })
  const release = new Promise<void>(resolve => { releaseRead = resolve })
  const read = runtime.readSession.bind(runtime)
  runtime.readSession = async target => {
    const transcript = await read(target)
    readStarted()
    await release
    return transcript
  }
  const messages: string[] = []
  runtime.onSend = (live, text) => { messages.push(text); live.finish() }
  const reply = phoneCall(host, method, { id: `${runtime.info.id}:${id}`, ...(method.endsWith('send') ? { text: 'Do not restore me' } : {}) })
  const refusal = assert.rejects(reply, /not a session this desk can show/)
  await started
  await host.call('session/remove', { runtime: runtime.info.id, sessionId: id, removed: true })
  releaseRead()
  await refusal
  assert.deepEqual(messages, [])
  assert.equal(host.registry.get(runtime.info.id, id)?.queue.messages.length ?? 0, 0)
  const db = new DatabaseSync(join(root, 'sessions.sqlite'))
  try { assert.ok(db.prepare('SELECT removed_at FROM sessions WHERE runtime=? AND id=?').get(runtime.info.id, id)?.removed_at != null) }
  finally { db.close() }
})


/** The words of the messages still waiting, leaving out one being handed to the agent. */
const waitingTexts = (record: { readonly queue: SessionQueue }): string[] =>
  record.queue.messages.flatMap(message => message.state === 'queued' ? [message.input[0]?.type === 'text' ? message.input[0].text : ''] : [])

/** Records what the fake agent is sent; the wait ends once `text` went and the desk has finished handing it over. */
const sentTo = (runtime: FakeRuntime, messages: string[]) => {
  runtime.onSend = (_live, text) => { messages.push(text) }
  return (record: { readonly queue: SessionQueue }, text: string) =>
    until(() => messages.includes(text) && !record.queue.messages.some(message => message.state === 'sending'), 5_000, `"${text}" to be sent`)
}

test('a phone reply releases replies held after a stop or a failure, and goes behind them in the order typed', async t => {
  for (const end of ['stop', 'failure']) {
    const { host, runtime } = await desk(t)
    const created = await host.call('workspace/session/start', { text: 'First' })
    const id = sessionId(created.id.split(':').slice(1).join(':'))
    assert.deepEqual(await host.call('workspace/session/send', { id: created.id, text: 'Queued reply' }), { queued: true })
    if (end === 'stop') assert.deepEqual(await host.call('workspace/stop', { id: created.id }), { queued: true })
    else runtime.sessions.get(id)!.fail('Synthetic runtime failure')
    const record = host.registry.get(runtime.info.id, id)!
    assert.equal(record.queue.status, 'paused')

    const messages: string[] = []
    const sent = sentTo(runtime, messages)
    assert.deepEqual(await host.call('workspace/session/send', { id: created.id, text: 'Keep this new draft' }), { queued: true }, end)
    await sent(record, 'Queued reply')
    assert.equal(record.queue.status, 'waiting', end)
    assert.deepEqual(waitingTexts(record), ['Keep this new draft'], end)
    runtime.sessions.get(id)!.finish()
    await sent(record, 'Keep this new draft')
    assert.deepEqual(messages, ['Queued reply', 'Keep this new draft'], end)
  }
})

test('a phone sees the waiting replies with their words, and continues or discards them the desk’s way', async t => {
  const { host, runtime } = await desk(t)
  assert.equal((await host.call('workspace/read', {})).capabilities.queue, true)
  const created = await host.call('workspace/session/start', { text: 'First' })
  const id = sessionId(created.id.split(':').slice(1).join(':'))
  for (const text of ['Then run the tests', 'Mail dev@example.com the result', 'Then tidy up']) {
    assert.deepEqual(await host.call('workspace/session/send', { id: created.id, text }), { queued: true })
  }
  const waiting = await host.call('workspace/thread/read', { id: created.id })
  assert.equal(waiting.queue?.held, undefined)
  assert.equal(waiting.queue?.replies.length, 3)
  assert.equal(waiting.queue?.replies[0]?.text, 'Then run the tests')
  assert.doesNotMatch(JSON.stringify(waiting.queue), /dev@example\.com/, 'scrubbed like the transcript')

  assert.deepEqual(await host.call('workspace/stop', { id: created.id }), { queued: true })
  const held = await host.call('workspace/thread/read', { id: created.id })
  assert.match(held.queue?.held ?? '', /stopped/i)
  assert.equal((await host.call('workspace/read', {})).items.find(item => item.id === created.id)?.stageReason, 'queue-paused')

  // One reply taken back: the rest stay held, in order. One already gone is no error.
  const [first, second, third] = held.queue!.replies
  assert.deepEqual(await host.call('workspace/session/queue', { id: created.id, action: 'discard', reply: second!.id }), {})
  assert.deepEqual(await host.call('workspace/session/queue', { id: created.id, action: 'discard', reply: second!.id }), {})
  assert.deepEqual((await host.call('workspace/thread/read', { id: created.id })).queue?.replies.map(reply => reply.id), [first!.id, third!.id])
  await assert.rejects(host.call('workspace/session/queue', { id: created.id, action: 'continue', reply: first!.id }), /every waiting reply/)

  // Continue: the head goes now, the rest one per turn after it.
  const messages: string[] = []
  const sent = sentTo(runtime, messages)
  assert.deepEqual(await host.call('workspace/session/queue', { id: created.id, action: 'continue' }), {})
  await sent(host.registry.get(runtime.info.id, id)!, 'Then run the tests')
  const released = await host.call('workspace/thread/read', { id: created.id })
  assert.equal(released.queue?.held, undefined)
  assert.deepEqual(released.queue?.replies.map(reply => reply.text), ['Then tidy up'])
  assert.notEqual((await host.call('workspace/read', {})).items.find(item => item.id === created.id)?.stageReason, 'queue-paused')

  // Discard without a reply throws every waiting one away, and the thread stops listing a queue.
  assert.deepEqual(await host.call('workspace/session/queue', { id: created.id, action: 'discard' }), {})
  assert.equal((await host.call('workspace/thread/read', { id: created.id })).queue, undefined)
  assert.equal(host.registry.get(runtime.info.id, id)!.queue.messages.length, 0)
  assert.deepEqual(messages, ['Then run the tests'])

  // A Team seat's queue and an archived conversation are the desk's.
  for (const target of ['seat', 'shelved']) {
    await assert.rejects(host.call('workspace/session/queue', { id: `${runtime.info.id}:${target}`, action: 'discard' }), /not a session this desk can show|archived/)
  }
})

// An agent that takes no message during a turn, so a refusal's reason waits for the turn's end.
const waitingDesk = (t: TestContext) => desk(t, false, true, undefined, false, 'trash', true, false)

test('a refusal’s reason from the phone joins the turn that asked, where the agent takes a message during one', async t => {
  const { host, runtime } = await desk(t)
  const created = await host.call('workspace/session/start', { text: 'First' })
  const id = sessionId(created.id.split(':').slice(1).join(':'))
  const live = runtime.sessions.get(id)!
  assert.deepEqual(await host.call('workspace/session/send', { id: created.id, text: 'Queued reply' }), { queued: true })
  void live.askApproval(approvalId('ap-deny'))
  assert.deepEqual(await host.call('workspace/approval/decide', { id: 'ap-deny', session: created.id, allow: false, reason: 'use the staging database' }), {})
  assert.deepEqual(live.steers.map(one => one.input[0]?.type === 'text' ? one.input[0].text : ''), ['I declined that: use the staging database'])
  const record = host.registry.get(runtime.info.id, id)!
  assert.equal(record.running.size, 1)
  assert.deepEqual(waitingTexts(record), ['Queued reply'])
})

test('a refusal’s reason from the phone goes next, past the hold the refusal’s own end of the turn puts on the queue', async t => {
  for (const ends of ['with the answer', 'after the reason'] as const) {
    const { host, runtime } = await waitingDesk(t)
    const created = await host.call('workspace/session/start', { text: 'First' })
    const id = sessionId(created.id.split(':').slice(1).join(':'))
    const live = runtime.sessions.get(id)!
    assert.deepEqual(await host.call('workspace/session/send', { id: created.id, text: 'Queued reply' }), { queued: true })
    const asked = live.askApproval(approvalId('ap-deny'))
    // The agent takes the refusal as the end of its turn, before or after the reason reaches the desk.
    if (ends === 'with the answer') {
      const respond = live.respondToApproval.bind(live)
      live.respondToApproval = async (approval, decision) => { await respond(approval, decision); await live.interrupt() }
    }
    const messages: string[] = []
    const sent = sentTo(runtime, messages)
    assert.deepEqual(await host.call('workspace/approval/decide', { id: 'ap-deny', session: created.id, allow: false, reason: 'use the staging database' }), {}, ends)
    assert.deepEqual(await asked, { type: 'option', optionId: 'opt-1' })
    if (ends === 'after the reason') await live.interrupt()
    const record = host.registry.get(runtime.info.id, id)!
    await sent(record, 'I declined that: use the staging database')
    // The reason alone goes past the hold; the reply waits until somebody continues the queue.
    live.finish()
    assert.equal(record.queue.status, 'paused', ends)
    assert.deepEqual(waitingTexts(record), ['Queued reply'], ends)
    assert.deepEqual(messages, ['I declined that: use the staging database'], ends)
    assert.deepEqual(await host.call('workspace/session/queue', { id: created.id, action: 'continue' }), {})
    await sent(record, 'Queued reply')
    assert.deepEqual(messages, ['I declined that: use the staging database', 'Queued reply'], ends)
  }
})

test('a phone’s Stop after a refusal’s reason holds it at the head of the queue', async t => {
  const { host, runtime } = await waitingDesk(t)
  const created = await host.call('workspace/session/start', { text: 'First' })
  const id = sessionId(created.id.split(':').slice(1).join(':'))
  const live = runtime.sessions.get(id)!
  void live.askApproval(approvalId('ap-deny'))
  assert.deepEqual(await host.call('workspace/approval/decide', { id: 'ap-deny', session: created.id, allow: false, reason: 'not now' }), {})
  const record = host.registry.get(runtime.info.id, id)!
  assert.equal(record.queue.messages.length, 1, 'the agent carried on, so the reason waits for the turn')
  assert.deepEqual(await host.call('workspace/stop', { id: created.id }), { queued: true })
  assert.equal(record.queue.status, 'paused')
  assert.equal(record.queue.messages[0]?.input[0]?.type === 'text' ? record.queue.messages[0].input[0].text : '', 'I declined that: not now')
  assert.equal(runtime.sessions.get(id)!.busy, false)
})

test('a phone Stop reports when a queued send is already awaiting acceptance', async t => {
  const { host, runtime } = await desk(t)
  const { id: chat } = await host.call('workspace/session/start', { text: 'Start' })
  const id = sessionId(chat.slice(chat.indexOf(':') + 1))
  const live = runtime.sessions.get(id)!
  const record = host.registry.get(runtime.info.id, id)!
  await host.call('workspace/session/send', { id: chat, text: 'On its way' })
  await host.call('workspace/session/send', { id: chat, text: 'Keep waiting' })
  const send = live.send.bind(live)
  let accept = (): void => {}
  const entered = new Promise<void>(resolve => {
    live.send = async (input, options) => {
      await new Promise<void>(done => { accept = done; resolve() })
      return send(input, options)
    }
  })
  live.finish()
  await entered
  try {
    await assert.rejects(host.call('workspace/stop', { id: chat }), /reply is still starting/i)
  } finally { accept() }
  await until(() => live.busy && waitingTexts(record).length === 1)
  assert.equal(record.queue.status, 'paused')
  assert.deepEqual(waitingTexts(record), ['Keep waiting'])
  await host.call('workspace/stop', { id: chat })
  assert.equal(live.busy, false)
})

for (const waiting of [false, true]) {
  test(`Stop holds the reason while a phone decline awaits its receipt (${waiting ? 'with' : 'without'} earlier replies)`, async t => {
    const { host, runtime } = await waitingDesk(t)
    const { id: chat } = await host.call('workspace/session/start', { text: 'Start' })
    const id = sessionId(chat.slice(chat.indexOf(':') + 1))
    const live = runtime.sessions.get(id)!
    const record = host.registry.get(runtime.info.id, id)!
    if (waiting) await host.call('workspace/session/send', { id: chat, text: 'Keep waiting' })
    const approval = approvalId('ap-deny')
    void live.askApproval(approval)
    const respond = live.respondToApproval.bind(live)
    let receipt = (): void => {}
    const answered = new Promise<void>(resolve => {
      live.respondToApproval = async (id, decision) => {
        await respond(id, decision)
        await new Promise<void>(done => { receipt = done; resolve() })
      }
    })
    const said: string[] = []
    runtime.onSend = (_live, line) => { said.push(line) }
    const declining = host.call('workspace/approval/decide', { id: approval, session: chat, allow: false, reason: 'use staging' })
    await answered
    try { await host.call('workspace/stop', { id: chat }) } finally { receipt() }
    assert.deepEqual(await declining, {})
    assert.deepEqual(said, [])
    assert.equal(record.queue.status, 'paused')
    // First in what is held, as when the reason came before the Stop.
    assert.deepEqual(waitingTexts(record), ['I declined that: use staging', ...(waiting ? ['Keep waiting'] : [])])
  })
}

for (const operation of ['snapshot', 'start'] as const) test(`phone ${operation} starts a cold runtime before reading its model catalogue`, async t => {
  const { host, root, state } = await desk(t)
  class ColdModelsRuntime extends FakeRuntime {
    override async listModels() {
      if (this.health().state !== 'ready') throw new Error('Models are not known yet; start the runtime first.')
      return super.listModels()
    }
  }
  const runtime = new ColdModelsRuntime({ id: runtimeId(`cold-${operation}`) })
  host.register(runtime)
  await state.setPreferences({ activeRuntime: runtime.info.id, chatsFolder: join(root, 'chats') })
  runtime.onSend = live => live.finish()
  if (operation === 'snapshot') {
    const snapshot = await host.call('workspace/read', {})
    assert.equal(snapshot.capabilities.chooseModel, true)
    assert.equal(snapshot.models[0]!.id, 'fake-1')
  } else {
    const result = await host.call('workspace/session/start', { text: 'Hello', model: 'fake-1' })
    assert.equal(result.problem, undefined)
    assert.ok(result.id.startsWith(`${runtime.info.id}:`))
  }
  assert.equal(runtime.health().state, 'ready')
})

test('a phone snapshot lists an idle agent without starting it, and a start on that agent does', async t => {
  const { host, root, runtime, state } = await desk(t)
  const calls: string[] = []
  class IdleRuntime extends FakeRuntime {
    override async start() { calls.push('start'); return super.start() }
    override async listModels() { calls.push('models'); return super.listModels() }
  }
  const idle = new IdleRuntime({ id: runtimeId('idle-agent') })
  host.register(idle)
  idle.setHealth({ state: 'idle' })
  idle.onSend = live => live.finish()
  await state.setPreferences({ activeRuntime: runtime.info.id, chatsFolder: join(root, 'chats') })
  await host.call('workspace/read', {})
  const snapshot = await host.call('workspace/read', {})
  assert.deepEqual(snapshot.agents?.find(agent => agent.id === 'idle-agent'), { id: 'idle-agent', name: `${idle.info.presentation.name} (account 2)`, agent: `${idle.info.presentation.name} 2`, models: [] })
  assert.equal(snapshot.capabilities.chooseAgent, true)
  assert.deepEqual(calls, [], 'no start and no model read for an agent that is not running')
  const started = await host.call('workspace/session/start', { text: 'Hello', agent: 'idle-agent', model: 'fake-1' })
  assert.equal(started.problem, undefined)
  assert.ok(started.id.startsWith('idle-agent:'))
  assert.equal(calls[0], 'start')
})

test('an idle agent is started when a phone picks it, once for all who do, and one that waits for a sign-in is not', async t => {
  const { host, root, runtime, state } = await desk(t)
  const calls: string[] = []
  class PickedRuntime extends FakeRuntime {
    waits = false
    awaitsSignIn() { return this.waits }
    override async start() { calls.push(`start ${this.info.id}`); return super.start() }
    override async listModels() { calls.push(`models ${this.info.id}`); return super.listModels() }
  }
  const [idle, out] = ['idle-agent', 'out-agent'].map(id => new PickedRuntime({ id: runtimeId(id) })) as [PickedRuntime, PickedRuntime]
  for (const one of [idle, out]) { host.register(one); one.setHealth({ state: 'idle' }) }
  out.waits = true
  await state.setPreferences({ activeRuntime: runtime.info.id, chatsFolder: join(root, 'chats') })
  assert.equal((await host.call('workspace/read', {})).capabilities.agentModels, true)
  assert.equal(calls.length, 0, 'a snapshot starts neither')
  const [first, second] = await Promise.all([1, 2].map(() => host.call('workspace/agent/models', { agent: 'idle-agent' })))
  assert.deepEqual(first, second)
  assert.deepEqual([first!.id, first!.unavailable, first!.loading, first!.models[0]?.id], ['idle-agent', undefined, undefined, 'fake-1'])
  assert.deepEqual([calls.filter(call => call.startsWith('start')).length, calls.filter(call => call.startsWith('models')).length], [1, 1])
  assert.deepEqual((await host.call('session/list', { runtime: idle.info.id })).data, [], 'a look leaves no chat')
  const waits = await host.call('workspace/agent/models', { agent: 'out-agent' })
  assert.deepEqual([waits.models, waits.unavailable, waits.startDefaults], [[], 'Sign in on the computer.', undefined])
  assert.ok(!calls.some(call => call.endsWith('out-agent')), 'its sign-in page is opened by nobody')
})

test('a phone offers the admitted projects to start in, never a folder the host made for a no-folder chat', async t => {
  const { host, root, state } = await desk(t)
  const project = join(root, 'acme-api')
  await mkdir(project, { recursive: true })
  await state.touchWorkspace({ path: project, name: 'acme-api', lastOpenedAt: 1 })
  const chat = await createChatFolder(state)
  await rememberChatFolder(state, chat)
  await state.touchWorkspace({ path: chat, name: 'chat', lastOpenedAt: 2 })
  assert.equal(state.state.workspaces.length, 2)
  const snapshot = await phoneCall(host, 'workspace/read', {})
  assert.deepEqual(snapshot.projects, ['acme-api'])
  assert.ok(!JSON.stringify(snapshot.projects).includes(root))
})

test('Lead allowance uses only cached Dashboard reports and never asks a runtime', async t => {
  const { host, runtime } = await desk(t, false, true, undefined, true)
  // Populate the same cache the Dashboard uses, through a scripted runtime only.
  await host.call('usage/reports', {})
  let calls = 0
  runtime.getRateLimits = async () => { calls++; throw new Error('Lead must not refresh allowance') }
  const result = await host.call('lead/usage/summary', {})
  assert.equal(calls, 0)
  assert.equal(typeof result.asOf, 'number')
  assert.equal(result.accounts.length, 1)
  assert.equal(result.accounts[0]!.windows[0]!.remaining, 42)
})

test('the Lead and the phone list the accounts the Dashboard lists: nothing read is Not reporting, a stopped agent is left out', async t => {
  // Not metered: the scripted agent reports no allowance, as an agent nobody can read does.
  const { host, runtime, state } = await desk(t)
  // Straight after a start nothing has been read: an empty cache is not an agent that says nothing (#2111 review).
  assert.deepEqual((await host.call('lead/usage/summary', {})).accounts, [])
  await host.call('usage/reports', {})
  const summary = await host.call('lead/usage/summary', {})
  assert.deepEqual(summary.accounts.map(account => [account.runtime, account.notReporting, account.windows.length]), [[runtime.info.presentation.name, true, 0]])
  const usage = (await phoneCall(host, 'workspace/read', {})).usage
  if (usage) assert.deepEqual(usage.runtimes.map((row: any) => [row.name, row.status, row.notReporting, row.readAt]), [[runtime.info.presentation.name, 'Not reporting', true, undefined]])
  // Stopped tracking on the desk: no surface lists it any more.
  await state.setPreferences({ usageOff: [runtime.info.id] })
  assert.deepEqual((await host.call('lead/usage/summary', {})).accounts, [])
})

test('the bell and the phone drop an allowance notice a newer read no longer bears out (#2111)', async t => {
  const { host, state, runtime } = await desk(t, false, true, undefined, true)
  const resetsAt = Date.now() + 4 * 24 * 3_600_000
  runtime.getRateLimits = async () => ({ lanes: [{ id: 'weekly', label: 'Weekly', usedPercent: 60, windowMinutes: 7 * 24 * 60, resetsAt }] })
  const read = (await host.call('usage/reports', {})).find(one => one.lanes.some(lane => lane.usageKnown !== false))
  const lane = read!.lanes.find(one => one.usageKnown !== false)!
  assert.ok(lane.usedPercent >= 50 && lane.usedPercent < 80, `the scripted reading sits between the two lines (${lane.usedPercent}%)`)
  const crossed = (threshold: number) => usageCrossingKey({ runtime: read!.runtime, account: read!.account, lane: lane.id, resetsAt: lane.resetsAt, threshold })
  const notice = (id: string, title: string) => ({ id, contentKey: id, kind: 'usage:crossing', title, tone: 'warning', at: read!.fetchedAt - 3 * 24 * 3_600_000, read: false })
  // Three days old: one says a line the newer read is under, one says a line it is still over.
  // From before notices carried figures: one names this agent, which has been read since; one names an agent that has not.
  const legacy = (id: string, title: string) => ({ id, kind: 'usage:crossing', title, tone: 'warning', at: read!.fetchedAt - 3 * 24 * 3_600_000, read: false })
  await state.setPreferences({ inbox: [notice(crossed(80), 'Weekly is 80% used'), notice(crossed(50), 'Weekly is 50% used'),
    legacy('old-own', `${runtime.info.presentation.name} — Weekly is 80% used.`), legacy('old-other', 'Another agent — Weekly is 80% used.')] })
  const items = (await host.call('lead/inbox/read', {})).items.filter(item => item.kind === 'notice')
  assert.deepEqual(items.map(item => item.title).sort(), ['Another agent — Weekly is 80% used.', 'Weekly is 50% used'])
})

for (const capability of [false, 'erase', 'trash'] as const) test(`phone rows follow runtime deletion capability: ${capability}`, async t => {
  const { host } = await desk(t, false, true, undefined, false, capability)
  const snapshot = await host.call('workspace/read', {})
  assert.equal(snapshot.capabilities.delete, capability === 'trash')
  assert.ok(snapshot.items.every(item => item.canDelete === (capability === 'trash')))
  const rows = await host.call('phone/sessions/list', {})
  assert.ok(rows.rows.every(row => row.canDelete === (capability === 'trash')))
})

test('desk transcript reads and background attachment do not mark a conversation opened', async t => {
  const { host, runtime, root } = await desk(t)
  const id = sessionId('priced')
  runtime.minted.set(id, join(root, 'acme-api'))
  const indexed = async () => (await host.call('session/index', {})).data.find(row => row.id === id)!
  assert.equal((await indexed()).lastOpenedAt ?? 0, 0)
  await host.call('session/read', { runtime: runtime.info.id, sessionId: id })
  assert.equal((await indexed()).lastOpenedAt ?? 0, 0)
  await host.call('session/resume', { runtime: runtime.info.id, sessionId: id })
  assert.equal((await indexed()).lastOpenedAt ?? 0, 0)
  await host.call('session/opened', { runtime: runtime.info.id, sessionId: id })
  assert.ok((await indexed()).lastOpenedAt! > 0)
})

test('host migrates only existing pins after seeding and clears the legacy preference', async t => {
  const root = tempDir('hd-pin-migration-')
  const state = new StateStore(join(root, 'state.json'))
  await state.load()
  await state.setPreferences({ listPrefs: { sort: 'name', pinnedSessions: ['fake:kept', 'fake:seeded', 'fake:missing'] } })
  await mkdir(join(root, 'transcripts', 'fake'), { recursive: true })
  await writeFile(join(root, 'transcripts', 'fake', 'seeded.json'), JSON.stringify({ version: 1, runtime: 'fake', id: 'seeded', savedAt: 1, turns: [] }))
  const index = new SessionIndex(join(root, 'sessions.sqlite'))
  index.upsert({ runtime: runtimeId('fake'), id: sessionId('kept'), cwd: root, status: { type: 'notLoaded' }, createdAt: 1, updatedAt: 2 })
  index.close()
  const host = new Host({ state, logger: silent, builtinAgents: root, catalogRefreshMs: 0 })
  host.register(new FakeRuntime())
  t.after(() => host.dispose())
  await host.start()
  const deadline = Date.now() + 5_000
  while (Object.hasOwn(state.state.preferences['listPrefs'] as object, 'pinnedSessions')) {
    assert.ok(Date.now() < deadline, 'migration finishes after the index seed')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.deepEqual(await host.call('session/pins', {}), ['fake:kept', 'fake:seeded'])
  assert.deepEqual(state.state.preferences['listPrefs'], { sort: 'name' })
  const savedList = async () => {
    const saved = new StateStore(join(root, 'state.json'))
    await saved.load()
    return saved.state.preferences['listPrefs'] as object
  }
  let persisted = await savedList()
  while (Object.hasOwn(persisted, 'pinnedSessions')) {
    assert.ok(Date.now() < deadline, 'legacy pins are removed from durable preferences')
    await new Promise(resolve => setTimeout(resolve, 10))
    persisted = await savedList()
  }
  assert.deepEqual(persisted, { sort: 'name' })
})

test('legacy pins survive a list preference write during the index seed', async t => {
  const root = tempDir('hd-pin-race-')
  const state = new StateStore(join(root, 'state.json'))
  await state.load()
  await state.setPreferences({ listPrefs: { sort: 'name', pinnedSessions: ['fake:seeded', 'fake:kept', 'fake:unpin'] } })
  await mkdir(join(root, 'transcripts', 'fake'), { recursive: true })
  await writeFile(join(root, 'transcripts', 'fake', 'seeded.json'), JSON.stringify({ version: 1, runtime: 'fake', id: 'seeded', savedAt: 1, turns: [] }))
  const index = new SessionIndex(join(root, 'sessions.sqlite'))
  for (const id of ['kept', 'unpin', 'new']) index.upsert({ runtime: runtimeId('fake'), id: sessionId(id), cwd: root, status: { type: 'notLoaded' }, createdAt: 1, updatedAt: 2 })
  index.close()
  let release!: () => void
  let entered!: () => void
  const barrier = new Promise<void>(resolve => { release = resolve })
  const reached = new Promise<void>(resolve => { entered = resolve })
  let migrated!: () => void
  const migrationFinished = new Promise<void>(resolve => { migrated = resolve })
  const migratePins = SessionIndex.prototype.migratePins
  t.mock.method(SessionIndex.prototype, 'migratePins', function (this: SessionIndex, ...args: Parameters<SessionIndex['migratePins']>) {
    try { return migratePins.apply(this, args) } finally { if (args[1] !== false) migrated() }
  })
  const seed = SessionIndex.prototype.seed
  t.mock.method(SessionIndex.prototype, 'seed', async function (this: SessionIndex, ...args: Parameters<SessionIndex['seed']>) {
    entered()
    await barrier
    return seed.apply(this, args)
  })
  const host = new Host({ state, logger: silent, builtinAgents: root, catalogRefreshMs: 0 })
  host.register(new FakeRuntime())
  t.after(async () => { release(); await host.dispose() })
  await host.start()
  await reached
  await host.call('app/state/set', { patch: { listPrefs: { sort: 'recent' } } })
  assert.deepEqual(await host.call('session/pins', {}), ['fake:kept', 'fake:unpin'])
  await host.call('session/pin', { runtime: runtimeId('fake'), sessionId: sessionId('unpin'), pinned: false })
  await host.call('session/pin', { runtime: runtimeId('fake'), sessionId: sessionId('new'), pinned: true })
  release()
  await migrationFinished
  assert.deepEqual(await host.call('session/pins', {}), ['fake:seeded', 'fake:kept', 'fake:new'])
  assert.deepEqual(state.state.preferences['listPrefs'], { sort: 'recent' })
})

test('legacy pins survive preference replacement until a slow seed completes', async t => {
  const root = tempDir('hd-pin-seed-race-')
  const state = new StateStore(join(root, 'state.json'))
  await state.load()
  await state.setPreferences({ listPrefs: { sort: 'name', pinnedSessions: ['fake:kept', 'fake:seeded'] } })
  await mkdir(join(root, 'transcripts', 'fake'), { recursive: true })
  await writeFile(join(root, 'transcripts', 'fake', 'seeded.json'), JSON.stringify({ version: 1, runtime: 'fake', id: 'seeded', savedAt: 1, turns: [] }))
  const index = new SessionIndex(join(root, 'sessions.sqlite'))
  index.upsert({ runtime: runtimeId('fake'), id: sessionId('kept'), cwd: root, status: { type: 'notLoaded' }, createdAt: 1, updatedAt: 2 })
  index.close()
  let release!: () => void
  let entered!: () => void
  let migrated!: () => void
  const barrier = new Promise<void>(resolve => { release = resolve })
  const reached = new Promise<void>(resolve => { entered = resolve })
  const migrationFinished = new Promise<void>(resolve => { migrated = resolve })
  const migratePins = SessionIndex.prototype.migratePins
  t.mock.method(SessionIndex.prototype, 'migratePins', function (this: SessionIndex, ...args: Parameters<SessionIndex['migratePins']>) {
    try { return migratePins.apply(this, args) } finally { if (args[1] !== false) migrated() }
  })
  const seed = SessionIndex.prototype.seed
  t.mock.method(SessionIndex.prototype, 'seed', async function (this: SessionIndex, ...args: Parameters<SessionIndex['seed']>) {
    entered()
    await barrier
    return seed.apply(this, args)
  })
  const host = new Host({ state, logger: silent, builtinAgents: root, catalogRefreshMs: 0 })
  host.register(new FakeRuntime())
  t.after(async () => { release(); await host.dispose() })
  await host.start()
  await reached
  await host.call('app/state/set', { patch: { listPrefs: { sort: 'recent' } } })
  release()
  await migrationFinished
  assert.deepEqual(await host.call('session/pins', {}), ['fake:kept', 'fake:seeded'])
  assert.deepEqual(state.state.preferences['listPrefs'], { sort: 'recent' })
})

test('a failed seed resumes legacy pin order after preferences are replaced', async t => {
  const root = tempDir('hd-pin-restart-')
  const state = new StateStore(join(root, 'state.json'))
  await state.load()
  await state.setPreferences({ listPrefs: { sort: 'name', pinnedSessions: ['fake:seeded', 'fake:kept', 'fake:unpin'] } })
  await mkdir(join(root, 'transcripts', 'fake'), { recursive: true })
  await writeFile(join(root, 'transcripts', 'fake', 'seeded.json'), JSON.stringify({ version: 1, runtime: 'fake', id: 'seeded', savedAt: 1, turns: [] }))
  const index = new SessionIndex(join(root, 'sessions.sqlite'))
  for (const id of ['kept', 'unpin', 'new']) index.upsert({ runtime: runtimeId('fake'), id: sessionId(id), cwd: root, status: { type: 'notLoaded' }, createdAt: 1, updatedAt: 2 })
  index.close()
  let failSeed!: () => void
  let entered!: () => void
  let migrated!: () => void
  const barrier = new Promise<void>(resolve => { failSeed = resolve })
  const reached = new Promise<void>(resolve => { entered = resolve })
  const finished = new Promise<void>(resolve => { migrated = resolve })
  const originalSeed = SessionIndex.prototype.seed
  let attempts = 0
  t.mock.method(SessionIndex.prototype, 'seed', async function (this: SessionIndex, ...args: Parameters<SessionIndex['seed']>) {
    if (++attempts === 1) { entered(); await barrier; throw new Error('scripted seed failure') }
    return originalSeed.apply(this, args)
  })
  const originalMigrate = SessionIndex.prototype.migratePins
  t.mock.method(SessionIndex.prototype, 'migratePins', function (this: SessionIndex, ...args: Parameters<SessionIndex['migratePins']>) {
    try { return originalMigrate.apply(this, args) } finally { if (args[1] !== false) migrated() }
  })
  const first = new Host({ state, logger: silent, builtinAgents: root, catalogRefreshMs: 0 })
  first.register(new FakeRuntime())
  t.after(async () => { failSeed(); await first.dispose() })
  await first.start()
  await reached
  await first.call('app/state/set', { patch: { listPrefs: { sort: 'recent' } } })
  await first.call('session/pin', { runtime: runtimeId('fake'), sessionId: sessionId('unpin'), pinned: false })
  await first.call('session/pin', { runtime: runtimeId('fake'), sessionId: sessionId('new'), pinned: true })
  failSeed()
  await first.dispose()
  const second = new Host({ state: new StateStore(join(root, 'state.json')), logger: silent, builtinAgents: root, catalogRefreshMs: 0 })
  second.register(new FakeRuntime())
  t.after(() => second.dispose())
  await second.start()
  await finished
  assert.deepEqual(await second.call('session/pins', {}), ['fake:seeded', 'fake:kept', 'fake:new'])
  assert.deepEqual((await second.call('app/state/get', {}))['listPrefs'], { sort: 'recent' })
})

test('a stopped chat is not finished after a cold Host restart', async t => {
  const { host, runtime, root, state } = await desk(t, false, true, undefined, false, 'trash', false)
  let disposed = false
  t.after(async () => { if (!disposed) await host.dispose() })
  await state.setPreferences({ chatsFolder: join(root, 'chats') })
  runtime.onSend = null
  const stopped = await host.call('workspace/session/start', { text: 'Work until stopped' })
  const stamp = (id: string) => {
    const local = sessionId(id.slice(id.indexOf(':') + 1))
    const record = host.registry.get(runtime.info.id, local)!
    runtime.emit({ type: 'session/started', session: { ...record.session, updatedAt: Date.now() } })
  }
  stamp(stopped.id)
  assert.deepEqual(await host.call('workspace/stop', { id: stopped.id }), {})
  runtime.onSend = live => live.finish('Finished answer')
  const finished = await host.call('workspace/session/start', { text: 'Finish this work' })
  stamp(finished.id)
  const warm = await host.call('phone/dashboard/read', { range: '7d' })
  assert.equal(warm.counts.doneToday, 1)
  assert.equal(warm.period.finished, 1)
  await host.dispose(); disposed = true

  const coldRuntime = new FakeRuntime({ capabilities: { archiveHistory: false, interrupt: true, deleteHistory: 'trash' } })
  let reads = 0
  const read = coldRuntime.readSession.bind(coldRuntime)
  coldRuntime.readSession = async (...args) => { reads++; return read(...args) }
  const cold = new Host({ state: new StateStore(join(root, 'state.json')), logger: silent, builtinAgents: join(root, 'agents'), libraryHome: join(root, 'library') })
  cold.register(coldRuntime); await cold.start(); t.after(() => cold.dispose())
  assert.equal(cold.registry.all().length, 0, 'neither conversation body was opened')
  const dashboard = await cold.call('phone/dashboard/read', { range: '7d' })
  assert.equal(dashboard.counts.doneToday, 1, 'a cold stopped turn is not done')
  assert.equal(dashboard.period.finished, 1, 'the period counts the finished chat only')
  const items = (await cold.call('workspace/read', {})).items
  assert.equal(items.find(item => item.id === stopped.id)?.line, 'Stopped')
  assert.equal(items.find(item => item.id === finished.id)?.line, 'Done')
  assert.equal(reads, 0, 'the dashboard and work projection never ask the runtime for the body')
  assert.equal(cold.registry.all().length, 0, 'the dashboard did not load the conversations')
})

test('phone history controls preserve every segment of a switched conversation', async t => {
  const { host, root, runtime } = await desk(t)
  const target = new FakeRuntime({ id: runtimeId('next'), capabilities: { deleteHistory: 'trash' } })
  host.register(target)
  const source = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: root } })
  const line = await host.call('session/switchAgent', {
    runtime: runtime.info.id, sessionId: source.id, targetRuntime: target.info.id, attemptId: 'phone-switch',
  })
  const list = await host.call('workspace/sessions/list', {})
  const snapshot = await host.call('workspace/read', {})
  for (const segment of line.segments) {
    const id = `${segment.runtime}:${segment.sessionId}`
    await assert.rejects(host.call('workspace/session/archive', { id, archived: true }), /can’t be archived yet/)
    await assert.rejects(host.call('workspace/session/delete', { id }), /can’t be deleted yet/)
    for (const rows of [list.items, snapshot.items]) {
      const row = rows.find(one => one.id === id)
      assert.equal(row?.canDelete, false)
      assert.equal(row?.canArchive, false)
    }
  }
})

// Blind review, round 28: a phone read "Nothing running" and "Untitled" for a conversation the desk was already
// working on, until the agent's own `turn/started` and its echo of the first words arrived, which can be seconds later.
test('a message handed to the agent counts as running and names its conversation before the agent says the turn started', async t => {
  const { host, runtime } = await desk(t)
  const session = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: WORK } })
  const live = runtime.sessions.get(session.id)!
  live.sendDelayMs = 400
  const id = `${runtime.info.id}:${session.id}`
  const read = async () => {
    const list = await host.call('phone/sessions/list', {})
    const thread = await host.call('workspace/thread/read', { id })
    return { row: list.rows.find(row => row.id === id), running: list.counts.running, thread: { title: thread.title, status: thread.status } }
  }
  const before = await read()
  assert.equal(before.row?.title, 'Untitled')
  assert.equal(before.row?.state, 'done')
  const sent = host.call('turn/send', { runtime: runtime.info.id, sessionId: session.id, input: [{ type: 'text', text: 'sleep 30 && echo done\nthen say so' }] })
  await new Promise(resolve => setTimeout(resolve, 120))
  // The agent has not answered yet: no turn has started and nothing was echoed.
  assert.equal(live.busy, false)
  const during = await read()
  assert.equal(during.row?.title, 'sleep 30 && echo done')
  assert.equal(during.row?.state, 'running')
  assert.equal(during.running, before.running + 1)
  assert.deepEqual(during.thread, { title: 'sleep 30 && echo done', status: 'running' })
  await sent
  assert.equal((await read()).row?.state, 'running')
  live.finish()
  await new Promise(resolve => setTimeout(resolve, 50))
  const after = await read()
  assert.equal(after.row?.state, 'done')
  assert.equal(after.row?.title, 'sleep 30 && echo done', 'the name does not change when the agent echoes the words')
})

test('phone and browser can reply to a seated Team member while its Team stands', async t => {
  const { host, root, runtime } = await desk(t)
  const work = join(root, 'acme-api')
  await mkdir(join(root, 'agents', 'fixer'), { recursive: true })
  await writeFile(join(root, 'agents', 'fixer', 'AGENT.md'), ['---', 'name: Fixer', 'ceiling: read', `prefer: [${runtime.info.id}]`, '---', 'Fix the thing.', ''].join('\n'), 'utf8')
  await mkdir(work, { recursive: true })
  execFileSync('git', ['init', '-q'], { cwd: work })
  await host.call('workspace/open', { path: work })
  const goal = await host.call('goal/create', { root: work, sentence: 'Fix the pause' })
  const seat = await host.call('goal/seat', { goal: goal.goal.id, agent: 'fixer' })
  const id = `${seat.session.runtime}:${seat.session.sessionId}`
  const listed = async () => (await phoneCall(host, 'workspace/sessions/list', {})).items.some((item: any) => item.id === id)
  for (let i = 0; i < 50 && await listed(); i++) await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(await listed(), false, 'a seat is a Team’s conversation, never one of the person’s own')
  const thread = await host.call('workspace/thread/read', { id })
  assert.equal(thread.teamSeat, true)
  const live = runtime.sessions.get(seat.session.sessionId)!
  live.finish() // Seating opens with the Team's instructions.
  await until(() => host.registry.get(runtime.info.id, live.id)!.running.size === 0)
  const said: string[] = []
  runtime.onSend = (_live, text) => { said.push(text) }
  assert.deepEqual(await host.call('workspace/session/send', { id, text: 'Check the pause first' }), {})
  assert.deepEqual(said, ['Check the pause first'])
  assert.equal(thread.seatReplies, true)
  assert.equal((browserDeskResult('workspace/thread/read', thread, ['read', 'run']) as { seatReplies?: true }).seatReplies, true)
  assert.deepEqual(await host.call('workspace/session/send', { id, text: 'Then check resume' }), { queued: true })
  assert.deepEqual(await host.call('workspace/session/send', { id, text: 'Keep this for later' }), { queued: true })
  const steer = { id, text: 'The pause happens after switching tabs', key: actKey(1), ...PHONE_CALLER }
  assert.deepEqual(await host.call('workspace/session/steer', steer), { state: 'added' })
  assert.deepEqual(await host.call('workspace/session/steer', steer), { state: 'added' })
  assert.deepEqual(steerTexts(live), [[steer.text, false]], 'the seat gets the person’s words in this turn once')
  assert.deepEqual(said, ['Check the pause first'], 'the steer starts no turn and the replies still wait')
  const replies = (await host.call('workspace/thread/read', { id })).queue?.replies ?? []
  assert.deepEqual(replies.map(reply => reply.text), ['Then check resume', 'Keep this for later'])
  for (const params of [{ action: 'continue' }, { action: 'discard' }, { action: 'now', reply: replies[0]!.id }] as const) {
    await assert.rejects(host.call('workspace/session/queue', { id, ...params }), /not a session this desk can show/)
  }
  await host.call('workspace/session/queue', { id, action: 'discard', reply: replies[1]!.id })
  live.finish()
  await until(() => said.length === 2, 5000, 'the queued seat reply to go')
  assert.deepEqual(said, ['Check the pause first', 'Then check resume'])
  // A second seat of the same Agent gets a name of its own on the phone, in the order the seats joined.
  const secondSeat = await host.call('goal/seat', { goal: goal.goal.id, agent: 'fixer' })
  const teamNow = async () => (await phoneCall(host, 'workspace/read', {})).items.find((item: any) => item.kind === 'team' && item.id === goal.goal.id)
  let team = await teamNow()
  // The index records which Team a new seat is on a moment after it joins; until then no phone may open it.
  for (let i = 0; i < 100 && !team.team.workers[1]?.session; i++) { await new Promise(resolve => setTimeout(resolve, 20)); team = await teamNow() }
  assert.equal(team.team.workers[1]?.session, `${secondSeat.session.runtime}:${secondSeat.session.sessionId}`)
  assert.deepEqual(team.team.workers.map((worker: any) => worker.title), ['Fixer 1', 'Fixer 2'])
  // A seat record with no model of its own still names one, from its label's words after the agent.
  assert.ok(team.team.workers.every((worker: any) => typeof worker.seat.model === 'string' && worker.seat.model.length > 0), JSON.stringify(team.team.workers))
  // The first seat asks: the Team needs its person, says which seat and why, and that seat reads as waiting.
  const second = runtime.sessions.get(secondSeat.session.sessionId)!
  const decision = live.askApproval(approvalId('ap-seat'))
  const secondDecision = second.askApproval(approvalId('ap-other-seat'))
  const snapshot = () => phoneCall(host, 'workspace/read', {})
  const teamOf = (view: any) => view.items.find((item: any) => item.kind === 'team' && item.id === goal.goal.id)
  const asking = async () => teamOf(await snapshot())
  let waiting = await asking()
  for (let i = 0; i < 50 && waiting.phase !== 'needsYou'; i++) { await new Promise(resolve => setTimeout(resolve, 20)); waiting = await asking() }
  assert.equal(waiting.phase, 'needsYou')
  assert.equal(waiting.stage, 'you-answer')
  assert.match(waiting.team.waiting, /^Fixer 1 is waiting for your approval\.$/)
  assert.equal(waiting.team.workers[0].status, 'waiting')
  const firstThread = await host.call('workspace/thread/read', { id })
  const pending = firstThread.turns.find(row => row.type === 'approval' && row.state === 'pending')
  assert.equal(pending?.type, 'approval')
  const forBrowser = async (canAnswer = false) =>
    teamOf(browserDeskResult('workspace/read', await snapshot(), canAnswer ? ['read', 'answer'] : ['read']))
  const ask = { member: 'Fixer 1', title: pending.title, detail: pending.command }
  assert.deepEqual((await forBrowser()).team.ask, ask)
  const readOnlyThread = browserDeskResult('workspace/thread/read', firstThread, ['read']) as typeof firstThread
  assert.ok(readOnlyThread.turns.some(row => row.type === 'approval' && row.id === pending.id))
  assert.deepEqual(waiting.team.ask, { ...ask, session: id, request: pending.id })
  const firstAsk = (await forBrowser(true)).team.ask
  assert.deepEqual(firstAsk, waiting.team.ask)
  await host.call('workspace/approval/decide', { id: firstAsk.request, session: firstAsk.session, allow: false })
  assert.deepEqual(await decision, { type: 'option', optionId: 'opt-1' })

  const otherId = `${secondSeat.session.runtime}:${secondSeat.session.sessionId}`
  const otherPending = (await host.call('workspace/thread/read', { id: otherId })).turns.find(row => row.type === 'approval' && row.state === 'pending')
  assert.equal(otherPending?.type, 'approval')
  const secondAsk = (await forBrowser(true)).team.ask
  assert.equal(otherPending.title, pending.title)
  assert.equal(otherPending.command, pending.command)
  assert.notEqual(otherPending.id, pending.id)
  assert.deepEqual(secondAsk, { ...ask, member: 'Fixer 2', session: otherId, request: otherPending.id })
  await host.call('workspace/approval/decide', { id: secondAsk.request, session: secondAsk.session, allow: false })
  assert.deepEqual(await secondDecision, { type: 'option', optionId: 'opt-1' })
  assert.equal((await forBrowser()).team.ask, undefined)

  const answer = live.askQuestion(approvalId('qu-seat'), 'Review /home/jane/private.txt with dev@example.com?', [{ id: 'ok', label: 'Yes' }])
  await until(() => host.registry.get(runtime.info.id, live.id)?.approvals.has(approvalId('qu-seat')) === true)
  const question = (await host.call('workspace/thread/read', { id })).questions![0]!
  const prompt = question.questions[0]!.prompt
  assert.equal(prompt, 'Review … with …')
  const words = { member: 'Fixer 1', title: 'Question for you', detail: prompt }
  assert.deepEqual((await forBrowser()).team.ask, words)
  const questionAsk = (await forBrowser(true)).team.ask
  assert.deepEqual(questionAsk, { ...words, session: id, request: question.id })
  await host.call('workspace/question/answer', { id: questionAsk.request, session: questionAsk.session, answers: [{ choices: ['0'] }] })
  const answered = await answer
  assert.equal(answered.type, 'answers')
  assert.deepEqual(answered.answers.q, ['ok'])
  // What was asked and chosen stays in the conversation, in the words the phone was asked in.
  const kept = (await host.call('workspace/thread/read', { id })).turns.flatMap(row => row.type === 'work' ? row.steps : []).filter(step => step.title.startsWith('Asked: '))
  assert.deepEqual(kept.map(step => [step.title, step.detail]), [['Asked: Review … with …', 'You chose: Yes']])

  // The conversation cannot show a question with no offered answers.
  void live.askQuestion(approvalId('qu-desk'), 'Ask on desktop', [])
  await until(() => host.registry.get(runtime.info.id, live.id)?.approvals.has(approvalId('qu-desk')) === true)
  assert.equal((await host.call('workspace/thread/read', { id })).questions, undefined)
  assert.deepEqual((await asking()).team.ask, { member: 'Fixer 1', title: 'Question for you' })
  assert.deepEqual((await forBrowser(true)).team.ask, { member: 'Fixer 1', title: 'Question for you' })
})

test('a Team queue only allows taking back a reply written by the person', async t => {
  const { host, root, runtime } = await desk(t)
  const work = join(root, 'acme-api')
  await mkdir(join(root, 'agents', 'fixer'), { recursive: true })
  await writeFile(join(root, 'agents', 'fixer', 'AGENT.md'), ['---', 'name: Fixer', 'ceiling: read', `prefer: [${runtime.info.id}]`, '---', 'Fix the thing.', ''].join('\n'))
  await mkdir(work, { recursive: true })
  execFileSync('git', ['init', '-q'], { cwd: work })
  await host.call('workspace/open', { path: work })
  const goal = await host.call('goal/create', { root: work, sentence: 'Fix the pause' })
  const seat = await host.call('goal/seat', { goal: goal.goal.id, agent: 'fixer' })
  const id = `${seat.session.runtime}:${seat.session.sessionId}`
  const listed = async () => (await host.call('workspace/sessions/list', {})).items.some(item => item.id === id)
  for (let i = 0; i < 50 && await listed(); i++) await new Promise(resolve => setTimeout(resolve, 20))
  const record = host.registry.get(runtime.info.id, sessionId(seat.session.sessionId))!
  assert.equal((await host.call('workspace/thread/read', { id })).teamSeat, true)
  // A host hand-over waits behind the replacement Seat's opening turn.
  host.registry.enqueue(record, 'handover', [{ type: 'text', text: 'Pick up from the previous seat' }])
  assert.deepEqual(await host.call('workspace/session/send', { id, text: 'Check the pause first' }), { queued: true })
  const thread = await host.call('workspace/thread/read', { id })
  assert.equal(thread.queue?.replies[0]?.id, 'handover')
  await assert.rejects(host.call('workspace/session/queue', { id, action: 'discard', reply: 'handover' }), /only take back your own/i)
  const browser = browserDeskResult('workspace/thread/read', thread, ['read', 'run']) as typeof thread
  for (const view of [thread, browser]) {
    assert.deepEqual(view.queue?.replies, [
      { id: 'handover', rev: '0', text: 'Pick up from the previous seat' },
      { id: thread.queue?.replies[1]?.id, rev: '0', text: 'Check the pause first', canDiscard: true },
    ])
  }
  await host.call('workspace/session/queue', { id, action: 'discard', reply: thread.queue!.replies[1]!.id })
  assert.deepEqual(record.queue.messages.map(reply => reply.id), ['handover'])
})

test('a Team seat whose conversation the desk has not loaded reads as idle on the phone, never as working', async t => {
  const { host, root, runtime } = await desk(t)
  const work = join(root, 'acme-api')
  await mkdir(join(root, 'agents', 'fixer'), { recursive: true })
  await writeFile(join(root, 'agents', 'fixer', 'AGENT.md'), ['---', 'name: Fixer', 'ceiling: read', `prefer: [${runtime.info.id}]`, '---', 'Fix the thing.', ''].join('\n'), 'utf8')
  await mkdir(work, { recursive: true })
  await host.call('workspace/open' as never, { path: work } as never)
  const goal = await host.call('goal/create' as never, { root: work, sentence: 'Fix the pause' } as never) as any
  const card = await host.call('team/add' as never, { room: goal.goal.id, title: 'Pause on blur' } as never) as any
  const seat = await host.call('goal/seat' as never, { goal: goal.goal.id, card: card.id, agent: 'fixer' } as never) as any
  // Blind test, 2026-12-12: after a restart the seat's conversation was not loaded, and a seat holding its card read
  // as running with a spinner on a run that had set it aside.
  const registry = (host as any).registry
  const get = registry.get.bind(registry)
  registry.get = (runtime: string, id: string) => id === seat.session.sessionId ? undefined : get(runtime, id)
  try {
    const team = (await phoneCall(host, 'workspace/read', {})).items.find((item: any) => item.kind === 'team' && item.id === goal.goal.id)
    assert.equal(team.team.workers.length, 1)
    assert.equal(team.team.workers[0].status, 'done', JSON.stringify(team.team.workers[0]))
  } finally { registry.get = get }
})

test('a phone is given the desk’s own figure for a Team member’s time, or none', async t => {
  const { host, root, runtime } = await desk(t, false, true, undefined, false, 'trash', false)
  let running = host
  t.after(() => running.dispose())
  const work = join(root, 'acme-api')
  await mkdir(join(root, 'agents', 'fixer'), { recursive: true })
  await writeFile(join(root, 'agents', 'fixer', 'AGENT.md'), ['---', 'name: Fixer', 'ceiling: read', `prefer: [${runtime.info.id}]`, '---', 'Fix the thing.', ''].join('\n'), 'utf8')
  await host.call('workspace/open', { path: work })
  const goal = await phoneCall(host, 'goal/create', { root: work, sentence: 'Fix the pause' })
  const card = await phoneCall(host, 'team/add', { room: goal.goal.id, title: 'Pause on blur' })
  const seat = await phoneCall(host, 'goal/seat', { goal: goal.goal.id, card: card.id, agent: 'fixer' })
  const live = runtime.sessions.get(seat.session.sessionId)!
  const worker = async (on = running): Promise<{ session?: string; intervals?: { start: number; end: number }[] }> =>
    (await phoneCall(on, 'workspace/read', {})).items.find((item: any) => item.kind === 'team' && item.id === goal.goal.id).team.workers[0]
  const sum = async (): Promise<number | null> => (await worker()).intervals?.reduce((all, one) => all + one.end - one.start, 0) ?? null
  const desks = async (): Promise<{ workedMs: number | null }> => (await phoneCall(running, 'evidence/seat', { runtime: seat.session.runtime, sessionId: seat.session.sessionId })).ran
  const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

  // With no connection the member's clock stands still on the desk, and on the phone.
  if (!live.busy) await phoneCall(host, 'turn/send', { runtime: seat.session.runtime, sessionId: seat.session.sessionId, input: [{ type: 'text', text: 'Look' }] })
  await until(() => live.busy)
  // A member the phone cannot open yet is sent no stretches at all: an empty list would read as no time worked.
  for (let tries = 0, seen = await worker(); !seen.session; tries++, seen = await worker()) {
    assert.equal(seen.intervals, undefined)
    assert.ok(tries < 200, 'the seat to be openable')
    await pause(20)
  }
  await pause(30)
  runtime.emit({ type: 'error', sessionId: seat.session.sessionId, error: { message: 'No connection', code: 'unknown', retrying: true, retry: { offline: true } } })
  await pause(20)
  const stopped = await sum()
  assert.ok(stopped !== null && stopped >= 30, `the running turn is counted: ${stopped}`)
  await pause(60)
  assert.equal(await sum(), stopped, 'a running turn leaves its time without a connection out')
  live.finish()
  await pause(20)
  assert.equal(await sum(), (await desks()).workedMs, 'an ended turn adds up to the desk’s figure')

  // Past what a phone is sent, it is given none rather than the newest part of it.
  for (let n = 0; n < 64; n++) {
    const id = `more-${n}` as never
    runtime.emit({ type: 'turn/started', sessionId: seat.session.sessionId, turn: { id, items: [], status: 'inProgress', startedAt: Date.now() } })
    runtime.emit({ type: 'turn/completed', sessionId: seat.session.sessionId, turn: { id, items: [], status: 'completed', durationMs: 5, completedAt: Date.now() } })
  }
  await pause(20)
  assert.equal((await worker()).intervals, undefined)

  // A turn the desk never saw end: the desk says no time, and so does the phone.
  const project = seat.checkout.project
  const store = new EvidenceStore(join(root, 'evidence'))
  await running.dispose()
  await store.append(project, 'seats', [{ type: 'seat-turn', turn: { seat: seat.id, turn: 'lost', startedAt: Date.now(), endedAt: null, workedMs: null, on: [] } }])
  const restart = async (): Promise<void> => {
    running = new Host({ state: new StateStore(join(root, 'state.json')), logger: silent, builtinAgents: join(root, 'agents'), libraryHome: join(root, 'library') })
    running.register(new FakeRuntime({ capabilities: { archiveHistory: false } }))
    await running.start()
  }
  await restart()
  assert.equal((await desks()).workedMs, null)
  assert.equal((await worker()).intervals, undefined, 'after a crash')

  // A Seat from before turns were kept: none either, whatever its conversation's own turns say.
  await running.dispose()
  const file = join(store.folderOf(project), 'seats.ndjson')
  const lines = (await readFile(file, 'utf8')).split('\n').filter(line => !line.includes('"seat-turn"'))
  await writeFile(file, lines.join('\n').replace('"recordsTurns":true,', ''))
  await restart()
  assert.equal((await worker()).intervals, undefined, 'an older Seat')
})

test('a signed-out preferred agent is explained, never silently substituted on an explicit start', async t => {
  const { host, runtime, state } = await desk(t)
  const other = new FakeRuntime({ id: runtimeId('offline'), capabilities: { account: true } })
  other.signInDriveable = true
  other.loggedOut = true
  host.register(other)
  await state.setPreferences({ activeRuntime: other.info.id })
  await host.call('runtime/account', { runtime: other.info.id })
  const snapshot = await host.call('workspace/read', {})
  assert.equal(snapshot.agents?.find(a => a.default)?.id, runtime.info.id)
  assert.match(snapshot.agents?.find(a => a.id === other.info.id)?.unavailable ?? '', /sign in/i)
  const refused = await host.call('workspace/session/start', { agent: other.info.id, text: 'Test' })
  assert.equal(refused.id, '')
  assert.match(refused.problem ?? '', /sign in/i)
  assert.equal(other.lastCreateOptions, null)
  assert.equal(runtime.lastCreateOptions, null)
})

test('a phone team is a plan in an admitted folder, never a direct worker launch', async t => {
  const { host, root, runtime } = await desk(t)
  const path = join(root, 'notes')
  await mkdir(path)
  await host.call('workspace/open', { path })
  const params = { project: 'notes', goal: 'Review the docs', flow: 'plan' as const }
  const snapshot = await host.call('workspace/read', {})
  assert.equal(snapshot.capabilities.startTeam, true)
  await assert.rejects(host.call('workspace/team/start', { ...params, project: path }), /current project/)
  const { id } = await host.call('workspace/team/start', params)
  const team = (await host.call('workspace/read', {})).items.find(item => item.id === id)
  assert.equal(team?.kind, 'team')
  assert.equal(team?.project, 'notes')
  assert.match(team?.title ?? '', /^Phone · Review the docs/)
  assert.equal(runtime.lastCreateOptions, null)
})

test('a conversation marked unread shows unread on the phone, and opening it clears that', async t => {
  const { host, runtime, root } = await desk(t)
  const id = `${runtime.info.id}:free`
  runtime.minted.set('free', join(root, 'acme-api'))
  const unread = async () => (await phoneCall(host, 'workspace/sessions/list', {})).items.find((item: any) => item.id === id).unread
  await phoneCall(host, 'workspace/session/opened', { id })
  assert.equal(await unread(), false)
  await host.call('session/markUnread', { runtime: runtime.info.id, sessionId: sessionId('free') })
  assert.equal(await unread(), true)
  await phoneCall(host, 'workspace/session/opened', { id })
  assert.equal(await unread(), false)
})

test('the phone opens a change an agent made with a script, read from the session’s own checkout', async t => {
  const { host, root, runtime } = await desk(t)
  const repo = join(root, 'repo')
  await mkdir(repo)
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', ...args], { cwd: repo, stdio: 'pipe' })
  git('init', '-q'); await writeFile(join(repo, 'style.css'), 'a {}\n'); git('add', '.'); git('commit', '-qm', 'start')
  await host.call('workspace/open', { path: repo })
  const session = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: repo } })
  const id = `${runtime.info.id}:${session.id}`
  assert.deepEqual(await host.call('workspace/session/changes', { id }), { files: [] })
  await writeFile(join(repo, 'style.css'), 'a {}\nb {}\n')
  const changes = await host.call('workspace/session/changes', { id })
  assert.deepEqual(changes.files.map(file => [file.path, file.added, file.removed]), [['style.css', 1, 0]])
  assert.deepEqual(changes.files[0]!.hunks[0]!.lines.at(-1), { kind: 'add', number: 2, text: 'b {}' })
  assert.ok(!JSON.stringify(changes).includes(root))

  // One the desk has not opened since it started is read too, but never from another folder put in its place.
  const { folderBinding: _binding, ...kept } = host.registry.get(runtime.info.id, session.id)!.session
  runtime.readSession = async () => ({ ...kept, itemsLoaded: true })
  host.registry.delete(runtime.info.id, session.id)
  assert.equal((await host.call('workspace/session/changes', { id })).files.length, 1)
  await rename(repo, join(root, 'moved'))
  await mkdir(repo)
  git('init', '-q'); await writeFile(join(repo, 'private.txt'), 'other\n')
  await assert.rejects(host.call('workspace/session/changes', { id }), error => !String(error).includes('private.txt'))
})

// ------------------------------------------------------------------ a phone's later actions, on a real host (docs/phone-actions.md)

/** What the link adds to a call from a paired phone: the device it proved. */
const PHONE_CALLER = { phone: 'phone-1', device: { id: 'phone:phone-1', label: 'Jane’s phone' } }
const actKey = (n: number): string => `0b9d4c1e-3a7f-4e2b-8c55-91d2a6f7e0${String(n).padStart(2, '0')}`
const steerTexts = (live: { readonly steers: readonly { readonly input: readonly { type: string; text?: string }[]; readonly relayed: boolean }[] }) =>
  live.steers.map(one => [one.input[0]?.type === 'text' ? one.input[0].text : '', one.relayed])

test('a phone’s added words join the running turn through the real host, once per key, and start no turn when none is running', async t => {
  const { host, runtime } = await desk(t)
  const created = await host.call('workspace/session/start', { text: 'First' })
  const id = sessionId(created.id.split(':').slice(1).join(':'))
  const live = runtime.sessions.get(id)!
  const messages: string[] = []
  runtime.onSend = (_live, text) => { messages.push(text) }
  const steer = (n: number, text: string) => phoneCall(host, 'workspace/session/steer', { id: created.id, text, key: actKey(n), ...PHONE_CALLER })
  assert.deepEqual(await steer(1, 'Not that file'), { state: 'added' })
  assert.deepEqual(await steer(1, 'Not that file'), { state: 'added' }, 'the same key again answers the same')
  assert.deepEqual(steerTexts(live), [['Not that file', false]], 'the person’s own words, once, and not marked as relayed')
  assert.equal(host.registry.get(runtime.info.id, id)!.running.size, 1, 'the turn goes on')
  // The turn ends. Words added now join nothing, and start nothing: the phone keeps them.
  live.finish('Done')
  await until(() => host.registry.get(runtime.info.id, id)!.running.size === 0, 5_000, 'the turn to end')
  const idle = await steer(2, 'One more thing')
  assert.equal(idle.code, 'notRunning')
  assert.deepEqual([messages, live.steers.length], [[], 1], 'no turn was started and nothing was added')
  // The refusal did nothing, so its key is free: a later turn takes those words under it.
  assert.deepEqual(await host.call('workspace/session/send', { id: created.id, text: 'Next' }), {})
  await until(() => host.registry.get(runtime.info.id, id)!.running.size === 1, 5_000, 'the next turn to start')
  assert.deepEqual(await steer(2, 'One more thing'), { state: 'added' })
  assert.deepEqual(steerTexts(live).map(([text]) => text), ['Not that file', 'One more thing'])
  // A stale seat address and an archive are outside this phone's scope, as is an unpaired caller.
  for (const target of ['seat', 'shelved']) await assert.rejects(phoneCall(host, 'workspace/session/steer', { id: `${runtime.info.id}:${target}`, text: 'x', key: actKey(3), ...PHONE_CALLER }), /not a session this desk can show|archived/)
  await assert.rejects(phoneCall(host, 'workspace/session/steer', { id: created.id, text: 'x', key: actKey(4) }), /Only a paired phone/)
})

test('a phone’s “send now” joins the turn where the agent takes words, and never stops a turn where it cannot', async t => {
  const { host, runtime } = await desk(t)
  const created = await host.call('workspace/session/start', { text: 'First' })
  const id = sessionId(created.id.split(':').slice(1).join(':'))
  const live = runtime.sessions.get(id)!
  for (const text of ['Then run the tests', 'Then tidy up']) assert.deepEqual(await host.call('workspace/session/send', { id: created.id, text }), { queued: true })
  const [, second] = (await host.call('workspace/thread/read', { id: created.id })).queue!.replies
  assert.deepEqual(await phoneCall(host, 'workspace/session/queue', { id: created.id, action: 'now', reply: second!.id }), {})
  assert.deepEqual(steerTexts(live), [['Then tidy up', false]], 'that one reply, into the turn that is running')
  const record = host.registry.get(runtime.info.id, id)!
  await until(() => !record.queue.messages.some(message => message.state === 'sending'), 5_000, 'the reply to be handed over')
  assert.deepEqual([record.running.size, waitingTexts(record)], [1, ['Then run the tests']], 'the turn goes on, and the other reply still waits')
  // Already gone: no error, and nothing more is sent.
  assert.deepEqual(await phoneCall(host, 'workspace/session/queue', { id: created.id, action: 'now', reply: second!.id }), {})
  assert.equal(live.steers.length, 1)

  // An agent that takes no words while it works. The window's "send now" would stop its turn; a phone's leaves it.
  const waits = await waitingDesk(t)
  const other = await waits.host.call('workspace/session/start', { text: 'First' })
  const otherId = sessionId(other.id.split(':').slice(1).join(':'))
  assert.deepEqual(await waits.host.call('workspace/session/send', { id: other.id, text: 'Then run the tests' }), { queued: true })
  const [reply] = (await waits.host.call('workspace/thread/read', { id: other.id })).queue!.replies
  const refused = await phoneCall(waits.host, 'workspace/session/queue', { id: other.id, action: 'now', reply: reply!.id })
  assert.equal(refused.code, 'cannotSteer')
  const held = waits.host.registry.get(waits.runtime.info.id, otherId)!
  assert.deepEqual([held.running.size, waitingTexts(held)], [1, ['Then run the tests']], 'the turn was not stopped and the reply still waits')
  // Words added to that agent's turn are refused the same way, with nothing sent.
  const added = await phoneCall(waits.host, 'workspace/session/steer', { id: other.id, text: 'Not that file', key: actKey(5), ...PHONE_CALLER })
  assert.equal(added.code, 'cannotSteer')
  assert.equal(waits.runtime.sessions.get(otherId)!.steers.length, 0)
})

test('a phone’s queue says while a message is on its way, and “send now” waits for it in plain words', async t => {
  const { host, runtime } = await desk(t)
  const created = await host.call('workspace/session/start', { text: 'First' })
  const id = sessionId(created.id.split(':').slice(1).join(':'))
  const live = runtime.sessions.get(id)!
  const record = host.registry.get(runtime.info.id, id)!
  await until(() => record.running.size === 1, 5_000, 'the first turn to start')
  const send = live.send.bind(live)
  let go = (): void => {}
  let reached = false
  live.send = async (...args) => {
    await new Promise<void>(done => { go = done; reached = true })
    return send(...args)
  }
  live.finish('Done')
  await until(() => record.running.size === 0, 5_000, 'the turn to end')
  const next = host.call('workspace/session/send', { id: created.id, text: 'Next' })
  await until(() => reached, 5_000, 'the message to be on its way')
  assert.deepEqual(await host.call('workspace/session/send', { id: created.id, text: 'Then tidy up' }), { queued: true })
  const queue = (await host.call('workspace/thread/read', { id: created.id })).queue!
  assert.equal(queue.delivering, true)

  const refused = await phoneCall(host, 'workspace/session/queue', { id: created.id, action: 'now', reply: queue.replies[0]!.id })
  assert.deepEqual(refused, { code: 'notRunning', problem: 'A message is still on its way to the agent.' })
  assert.deepEqual([waitingTexts(record), live.steers.length], [['Then tidy up'], 0])

  go()
  await next
  await until(() => record.running.size === 1, 5_000, 'its turn to start')
  assert.equal((await host.call('workspace/thread/read', { id: created.id })).queue!.delivering, undefined)

  // A review takes no words: the phone is told so in the desk's sentence, and the agent is not asked.
  runtime.emit({ type: 'item/started', sessionId: id, turnId: [...record.running][0]!,
    item: { id: 'review-1' as never, type: 'review', phase: 'entered', review: 'uncommitted changes' } })
  const reviewing = await phoneCall(host, 'workspace/session/queue', { id: created.id, action: 'now', reply: queue.replies[0]!.id })
  assert.deepEqual(reviewing, { code: 'cannotSteer', problem: 'A review is running, and takes no message until it ends.' })
  assert.deepEqual([waitingTexts(record), live.steers.length], [['Then tidy up'], 0])
})

test('a phone lists and stops a session’s background tasks, and marks a session unread, through the desk’s own calls', async t => {
  const { host, runtime, root } = await desk(t)
  const created = await host.call('workspace/session/start', { text: 'First' })
  const session = created.id.split(':').slice(1).join(':')
  runtime.tasks.put(session, [
    { id: 'bash_1', label: 'Dev server', kind: 'command', state: 'running', command: `cd ${root}/acme-api && pnpm dev`, startedAt: 5, output: 'listening', stoppable: true },
    { id: 'bash_0', label: 'Unit tests', kind: 'command', state: 'completed', command: 'pnpm test', startedAt: 1, endedAt: 2, stoppable: false },
  ])
  const listed = await phoneCall(host, 'workspace/session/tasks', { id: created.id })
  assert.deepEqual(listed.tasks.map((task: any) => [task.id, task.state, task.canStop]), [['bash_1', 'running', true], ['bash_0', 'completed', false]])
  assert.ok(!JSON.stringify(listed).includes(root) && !JSON.stringify(listed).includes('listening'), 'no path of the desk and no output')
  // A token that is not that task's stops nothing; the task's own stops it, once.
  assert.equal((await phoneCall(host, 'workspace/session/task/stop', { id: created.id, task: 'bash_1', token: 't-0000000000000000' })).code, 'taskChanged')
  assert.equal((await runtime.tasks.list(sessionId(session))).find(task => task.id === 'bash_1')!.state, 'running')
  assert.deepEqual(await phoneCall(host, 'workspace/session/task/stop', { id: created.id, task: 'bash_1', token: listed.tasks[0].token }), { state: 'stopped' })
  assert.equal((await runtime.tasks.list(sessionId(session))).find(task => task.id === 'bash_1')!.state, 'stopped')
  assert.deepEqual(await phoneCall(host, 'workspace/session/task/stop', { id: created.id, task: 'bash_1', token: listed.tasks[0].token }), { state: 'gone' })
  await assert.rejects(phoneCall(host, 'workspace/session/tasks', { id: `${runtime.info.id}:seat` }), /not a session this desk can show/)

  // Unread is the opposite of opened, on the same list the desk shows.
  const id = `${runtime.info.id}:free`
  runtime.minted.set('free', join(root, 'acme-api'))
  const unread = async () => (await phoneCall(host, 'workspace/sessions/list', {})).items.find((item: any) => item.id === id).unread
  await phoneCall(host, 'workspace/session/opened', { id })
  assert.equal(await unread(), false)
  assert.equal(await phoneCall(host, 'workspace/session/unread', { id }), null)
  assert.equal(await unread(), true)
  await assert.rejects(phoneCall(host, 'workspace/session/unread', { id: `${runtime.info.id}:removed` }), /not a session this desk can show/)
})
