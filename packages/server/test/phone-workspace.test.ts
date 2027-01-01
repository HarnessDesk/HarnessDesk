import { leadInbox } from '../src/lead/inbox.js'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { PhoneSim } from '@harnessdesk/phone-link/sim'
import { runtimeId, sessionId, burn, type GoalView, type LedgerQuery, type LedgerReport, type PhoneTier, type PhoneWorkAllowance, type SessionSummary, type UsageReport } from '@harnessdesk/protocol'
import { Logger } from '../src/log.js'
import { dispatch, type HostContext } from '../src/methods/index.js'
import { phoneLinkOff, startPhoneLink, type PhoneLinkControl } from '../src/phone-link.js'
import { PhoneWorkspace, phoneSubject, scrub, type PhoneLiveSession, type PhoneTeamInput } from '../src/phone-workspace.js'
import { PhoneWork } from '../src/phone-work.js'
import { UsageService } from '../src/usage/service.js'
import { SessionIndex } from '../src/session-index.js'

const agent = runtimeId('fake-agent')
/** The agent's second and third accounts, on a desk that has them (`Fixture.accounts`). */
const second = runtimeId('fake-agent-2b'), third = runtimeId('fake-agent-3c')
const stranger = runtimeId('unregistered-agent')
const NOW = new Date(2026, 9, 23, 18, 0, 0).getTime()
const midnight = (daysAgo: number): number => { const date = new Date(NOW); date.setHours(0, 0, 0, 0); date.setDate(date.getDate() - daysAgo); return date.getTime() }
const HOUR = 60 * 60 * 1000

/** Every string a phone must never be able to read, planted where a careless projection would copy it. */
const HOSTILE = { path: '/Users/jane/code/acme-api', email: 'jane@example.com', transcript: 'the secret transcript line', origin: 'git@github.com:jane/acme-api.git', token: ['sk', 'live', '0123456789abcdefghijkl'].join('-') }
const leaks = (value: unknown): string[] => {
  const text = JSON.stringify(value)
  return [/\/Users\//, /@/, /github\.com/, /secret transcript/, /sk-live/, /\\\\/].filter(pattern => pattern.test(text)).map(String)
}

const summary = (id: string, over: Partial<SessionSummary> = {}): SessionSummary => ({
  runtime: agent, id: sessionId(id), title: id, cwd: HOSTILE.path, createdAt: NOW - 30 * HOUR, updatedAt: NOW - HOUR, status: { type: 'notLoaded' }, archived: false, ...over,
})

const usageJson = (amount: number, currency = 'USD'): string =>
  JSON.stringify({ total: { total: 10 }, last: { total: 1 }, cost: { amount, currency } })

interface Fixture {
  signedIn?: boolean
  readonly workspace: PhoneWorkspace
  readonly index: SessionIndex
  readonly db: DatabaseSync
  live: PhoneLiveSession[]
  stopped?: Set<string>
  waitingTeams?: Set<string>
  teams: PhoneTeamInput[]
  reports: UsageReport[]
  /** The agent's accounts, in the desk's order. */
  accounts: readonly import('@harnessdesk/protocol').RuntimeId[]
  ledger: (query: LedgerQuery) => LedgerReport
  lead: { name: string; ids: Set<string>; teams?: Map<string, { step: string | null; accepted: boolean }>; wrapsOnDesk?: (team: string) => boolean } | null
  knowsStart: boolean
  brand: string | null
  waiting: Record<string, string>
  readonly done: () => Promise<void>
}

const fixture = async (now: () => number = () => NOW): Promise<Fixture> => {
  const root = await mkdtemp(join(tmpdir(), 'hd-phone-workspace-'))
  const file = join(root, 'sessions.sqlite')
  const index = new SessionIndex(file)
  const db = new DatabaseSync(file)
  const state: Fixture = {
    index, db, live: [], teams: [], reports: [], accounts: [agent], lead: null, knowsStart: true, brand: null, waiting: {}, ledger: () => ({ totalCost: null, scannedAt: null, rows: [], daily: [] } as unknown as LedgerReport),
    workspace: undefined as never, done: async () => { db.close(); index.close(); await rm(root, { recursive: true, force: true }) },
  }
  const workspace = new PhoneWorkspace({
    accountState: () => state.signedIn === undefined ? {} : { signedIn: state.signedIn },
    now,
    sessions: {
      page: options => index.phoneList(options),
      isOwn: (runtime, id) => index.isOwn(runtime, id),
      counts: keep => index.phoneCounts(keep),
      touchedSince: since => index.touchedSince(since),
      isTouchedSince: (runtime, id, since) => index.isTouchedSince(runtime, id, since),
      coldStoppedSince: (since, live) => index.coldStoppedSince(since, live),
      costliestSince: (since, limit) => index.costliestSince(since, limit),
    },
    live: () => state.live,
    seatName: (runtime: import('@harnessdesk/protocol').RuntimeId) => state.accounts.includes(runtime) ? 'Fake Agent' : null,
    accountNumber: runtime => state.accounts.length < 2 ? null : state.accounts.indexOf(runtime) + 1,
    seatBrand: (runtime: import('@harnessdesk/protocol').RuntimeId) => runtime === agent ? state.brand : null,
    knowsStart: () => state.knowsStart,
    flowConsentTeams: () => state.waitingTeams ?? new Set(),
    teams: async () => state.teams,
    teamWaiting: goal => state.waiting[goal] ?? null,
    reports: async () => state.reports,
    ledger: async query => state.ledger(query),
    leadChats: () => state.lead,
    stopped: (runtime, id) => state.stopped?.has(`${runtime}:${id}`) === true,
  })
  return Object.assign(state, { workspace })
}

/** A desk with the same sessions in every shape the list tells apart. */
const populated = async (): Promise<Fixture> => {
  const f = await fixture()
  f.db.prepare('INSERT INTO repos(cwd, repo_root, origin_url, worktree, "exists", checked_at) VALUES (?,?,?,0,1,0)').run(HOSTILE.path, HOSTILE.path, HOSTILE.origin)
  const add = (id: string, over: Partial<SessionSummary>, options: { archived?: boolean; teamId?: string; usage?: string } = {}): void => {
    f.index.upsert(summary(id, over), { archived: options.archived ?? false, ...(options.teamId ? { teamId: options.teamId } : {}) })
    if (options.usage) f.db.prepare('UPDATE sessions SET usage=?, preview=? WHERE runtime=? AND id=?').run(options.usage, HOSTILE.transcript, agent, id)
  }
  add('running', { title: `Fix login for ${HOSTILE.email} in ${HOSTILE.path}/src/auth.ts with ${HOSTILE.token}`, updatedAt: NOW - 1 * HOUR }, { usage: usageJson(1.239) })
  add('waiting', { title: 'Approve the migration', updatedAt: NOW - 2 * HOUR })
  add('done-new', { title: 'Tidy the settings page', updatedAt: NOW - 3 * HOUR }, { usage: usageJson(0.4) })
  add('done-old', { title: 'Rename the export', updatedAt: NOW - 40 * HOUR }, { usage: usageJson(7.5) })
  add('foreign-money', { title: 'Priced in another currency', updatedAt: NOW - 4 * HOUR }, { usage: usageJson(99, 'EUR') })
  add('archived', { title: 'Old idea', updatedAt: NOW - 90 * HOUR }, { archived: true })
  add('team-seat', { title: 'A Team’s seat', updatedAt: NOW - 1 * HOUR }, { teamId: 'team-1' })
  f.live = [
    { runtime: agent, id: sessionId('running'), running: true, waiting: false, cost: 2.5 },
    { runtime: agent, id: sessionId('waiting'), running: false, waiting: true, cost: null },
  ]
  return f
}

// ------------------------------------------------------------------- sessions

test('an unloaded untitled session uses its scrubbed indexed opening as the desktop does', async () => {
  const f = await fixture()
  try {
    f.index.upsert(summary('opening', { title: '', preview: 'Fix /Users/jane/proj/src/a.ts for dev@example.com\nSecond line' }))
    assert.equal(f.workspace.sessionsList({}).rows[0]?.title, 'Fix a.ts for …')
  } finally { await f.done() }
})

test('chats named alike in one project are numbered on the phone in the order they began, as in the sidebar', async () => {
  const f = await fixture()
  try {
    const ask = 'can you please fix the checkout total'
    const add = (id: string, cwd: string, createdAt: number, over: Partial<SessionSummary> = {}): void => f.index.upsert(summary(id, { title: null, preview: ask, cwd, createdAt, updatedAt: NOW - 10 * HOUR + createdAt, ...over }))
    add('third', '/work/shop', 3)
    add('first', '/work/shop', 1)
    add('second', '/work/shop', 2)
    add('elsewhere', '/work/site', 4)
    add('other', '/work/shop', 5, { title: 'Checkout total' })
    const titles: Record<string, string> = Object.fromEntries(f.workspace.sessionsList({}).rows.map(row => [row.id.slice('fake-agent:'.length), row.title]))
    assert.deepEqual({ ...titles }, { third: 'Fix the checkout total (3)', second: 'Fix the checkout total (2)', first: 'Fix the checkout total', elsewhere: 'Fix the checkout total', other: 'Checkout total' })
    assert.deepEqual(new Set(f.workspace.workSessions({}).items.map(item => item.title)), new Set(Object.values(titles)))
    // The numbers belong to the lists: a second page goes on from the first.
    const page = f.workspace.sessionsList({ limit: 2 })
    const rest = f.workspace.sessionsList({ limit: 5, cursor: page.next! })
    for (const row of [...page.rows, ...rest.rows]) assert.equal(row.title, titles[row.id.slice('fake-agent:'.length)])
  } finally { await f.done() }
})

test('a chat the Lead directs says so, by the Lead\'s name, and the person\'s own chats stay unmarked', async () => {
  const f = await populated()
  try {
    f.lead = { name: 'Lex', ids: new Set(['fake-agent:done-new']) }
    const rows = f.workspace.sessionsList({}).rows
    assert.equal(rows.find(row => row.id === 'fake-agent:done-new')?.startedBy, 'lead')
    assert.equal(rows.find(row => row.id === 'fake-agent:running')?.startedBy, 'you')
    const items = f.workspace.workSessions({}).items
    assert.equal(items.find(item => item.id === 'fake-agent:done-new')?.by, 'Lex')
    assert.equal(items.find(item => item.id === 'fake-agent:running')?.by, undefined, 'the person themselves is left out')
    f.lead = null
    assert.equal(f.workspace.workSessions({}).items.find(item => item.id === 'fake-agent:done-new')?.by, undefined, 'no Lead, no claim')
  } finally { await f.done() }
})

test('a phone work item says when its session began, and leaves it out when the desk does not know', async () => {
  const f = await populated()
  try {
    const items = f.workspace.workSessions({}).items
    assert.equal(items.find(item => item.id === 'fake-agent:running')?.startedAt, NOW - 30 * HOUR)
    f.index.upsert(summary('no-start', { createdAt: 0, updatedAt: NOW - HOUR }), { archived: false })
    f.index.upsert(summary('late-start', { createdAt: NOW, updatedAt: NOW - HOUR }), { archived: false })
    const rows = f.workspace.sessionsList({}).rows
    const after = f.workspace.workSessions({}).items
    for (const id of ['fake-agent:no-start', 'fake-agent:late-start']) {
      const row = rows.find(r => r.id === id)
      const item = after.find(i => i.id === id)
      assert.ok(row && item, `${id} is listed`)
      assert.ok(!('startedAt' in row), `${id}: an unknown or impossible start is left out of the row, never zero`)
      assert.ok(!('startedAt' in item), `${id}: and out of the work item`)
    }
    // An agent that lists only its last activity hands back that time as `createdAt`; it is not a start.
    f.knowsStart = false
    assert.ok(f.workspace.sessionsList({}).rows.every(row => !('startedAt' in row)), 'a runtime without measured starts reports none')
    assert.ok(f.workspace.workSessions({}).items.every(item => !('startedAt' in item)))
  } finally { await f.done() }
})

test('a session row carries only the redacted fields, and the live figure beats the stored one', async () => {
  const f = await populated()
  try {
    const list = f.workspace.sessionsList({})
    assert.deepEqual(list.rows.map(row => row.id), ['fake-agent:running', 'fake-agent:waiting', 'fake-agent:done-new', 'fake-agent:foreign-money', 'fake-agent:done-old'])
    const [running, waiting, doneNew, foreign] = list.rows
    assert.deepEqual(Object.keys(running!).sort(), ['archived', 'canDelete', 'cost', 'id', 'lastActivityAt', 'pinned', 'project', 'seat', 'startedAt', 'startedBy', 'state', 'title', 'unread'])
    assert.deepEqual({ project: running!.project, state: running!.state, startedBy: running!.startedBy, seat: running!.seat, cost: running!.cost, pinned: running!.pinned },
      { project: 'acme-api', state: 'running', startedBy: 'you', seat: 'Fake Agent', cost: 2.5, pinned: false })
    assert.equal(running!.lastActivityAt, NOW - HOUR)
    assert.equal(running!.startedAt, NOW - 30 * HOUR, 'the phone reads how long a session has been open from when it began')
    f.index.completed(agent, sessionId('running'), NOW - 5 * 60_000, 'later-turn')
    assert.equal(f.workspace.sessionsList({}).rows[0]!.lastActivityAt, NOW - 5 * 60_000, 'a turn that ended on the desk is its last activity')
    assert.equal((await f.workspace.deskSummary({ limit: 20 })).recent.find(one => one.id === running!.id)?.updatedAt, NOW - 5 * 60_000, 'for the Lead too')
    assert.equal(waiting!.state, 'needs-you')
    assert.equal(waiting!.cost, null, 'no figure is zero, not invented')
    assert.equal(doneNew!.cost, 0.4, 'a finished session shows what the desk stored for it')
    assert.equal(foreign!.cost, null, 'money in another currency is not shown as dollars')
    assert.deepEqual(list.counts, { running: 1, needsYou: 1, done: 3, archived: 1 })
    assert.equal(list.next, null)
    assert.deepEqual(leaks(list), [])
  } finally { await f.done() }
})

test('a Team’s seats, archived rows and unknown agents stay out of the open list', async () => {
  const f = await populated()
  try {
    f.index.upsert(summary('stranger', { runtime: stranger, updatedAt: NOW }), { archived: false })
    const ids = f.workspace.sessionsList({}).rows.map(row => row.id)
    assert.ok(!ids.includes('fake-agent:team-seat'))
    assert.ok(!ids.includes('fake-agent:archived'))
    assert.ok(!ids.some(id => id.startsWith('unregistered-agent')), 'a row that cannot be labelled by the desk’s own presentation is left out')
    assert.deepEqual(f.workspace.sessionsList({ state: 'archived' }).rows.map(row => [row.id, row.state]), [['fake-agent:archived', 'archived']])
  } finally { await f.done() }
})

test('every count the desk gives (the phone\'s list, its counts and the Lead\'s summary) leaves out agents the desk cannot show', async () => {
  const f = await populated()
  try {
    f.index.upsert(summary('stranger', { runtime: stranger, updatedAt: NOW }), { archived: false })
    const list = f.workspace.sessionsList({ limit: 100 })
    const counts = list.counts
    assert.equal(counts.running + counts.needsYou + counts.done, list.rows.length, 'the counts add up to the rows the phone lists')
    const desk = await f.workspace.deskSummary({})
    const chats = desk.totals.chats.running + desk.totals.chats.needsYou + desk.totals.chats.idle
    assert.equal(chats, list.rows.length, 'and the Lead counts the same conversations')
    assert.equal(desk.sessionsScanned, list.rows.length)
    assert.ok(!desk.recent.some(item => item.id.startsWith('unregistered-agent')))
  } finally { await f.done() }
})

test('the list pages newest first, repeats nothing and ends', async () => {
  const f = await populated()
  try {
    const seen: string[] = []
    let cursor: string | undefined
    let pages = 0
    do {
      const page = f.workspace.sessionsList({ limit: 2, cursor })
      seen.push(...page.rows.map(row => row.id))
      cursor = page.next ?? undefined
      pages++
    } while (cursor && pages < 10)
    assert.deepEqual(seen, f.workspace.sessionsList({}).rows.map(row => row.id))
    assert.equal(new Set(seen).size, seen.length)
    assert.ok(pages >= 3)
  } finally { await f.done() }
})

test('a state filter returns that state only, even when its rows are far down the list', async () => {
  const f = await populated()
  try {
    assert.deepEqual(f.workspace.sessionsList({ state: 'running' }).rows.map(row => row.id), ['fake-agent:running'])
    assert.deepEqual(f.workspace.sessionsList({ state: 'needs-you' }).rows.map(row => row.id), ['fake-agent:waiting'])
    assert.deepEqual(f.workspace.sessionsList({ state: 'done' }).rows.map(row => row.id), ['fake-agent:done-new', 'fake-agent:foreign-money', 'fake-agent:done-old'])
    const first = f.workspace.sessionsList({ state: 'done', limit: 1 })
    assert.equal(first.rows.length, 1)
    assert.ok(first.next)
    assert.deepEqual(f.workspace.sessionsList({ state: 'done', limit: 5, cursor: first.next! }).rows.map(row => row.id), ['fake-agent:foreign-money', 'fake-agent:done-old'])
  } finally { await f.done() }
})

test('a limit is clamped and a bad cursor is refused rather than guessed at', async () => {
  const f = await populated()
  try {
    assert.equal(f.workspace.sessionsList({ limit: 0 }).rows.length, 1)
    assert.equal(f.workspace.sessionsList({ limit: 10_000 }).rows.length, 5)
    assert.throws(() => f.workspace.sessionsList({ cursor: 'not-a-cursor' }), /Invalid session index cursor/)
  } finally { await f.done() }
})

test('free text loses paths, addresses and keys before it leaves the desk', () => {
  assert.equal(scrub(`Fix login for ${HOSTILE.email} in ${HOSTILE.path}/src/auth.ts with ${HOSTILE.token}`), 'Fix login for … in … with …')
  assert.equal(scrub('open ~/notes/todo.md and C:\\Users\\jane\\file.txt'), 'open … and …')
  assert.equal(scrub('use a/b and/or c'), 'use a/b and/or c', 'ordinary prose with a slash is left alone')
  assert.equal(scrub('  many   spaces\nand lines '), 'many spaces and lines')
  assert.equal(scrub('word '.repeat(80)).length, 120)
  assert.equal(scrub('12ab'.repeat(50)), '…', 'a long run of letters and digits is key-shaped, not prose')
  assert.equal(scrub('x'.repeat(200)), `${'x'.repeat(119)}…`, 'one letter again and again is only long')
})

// ------------------------------------------------------------ folders that are gone

const GONE = '/gone/tree', HERE = '/kept/tree'
/** What the index holds once a folder has been measured; a folder never measured has no row. */
const measured = (f: Fixture, cwd: string, exists: boolean): void => f.index.putRepo(cwd, { repo: null, exists, checkedAt: NOW })
const chat = (f: Fixture, id: string, cwd: string, updatedAt = NOW - HOUR, archived = false): void =>
  f.index.upsert(summary(id, { cwd, updatedAt }), { archived })
const at = (id: string, over: Partial<PhoneLiveSession> & { unheld?: true } = {}): PhoneLiveSession =>
  ({ runtime: agent, id: sessionId(id), running: false, waiting: false, cost: null, ...over })
const listed = (f: Fixture, params: Parameters<PhoneWorkspace['sessionsList']>[0] = {}): string[] =>
  f.workspace.sessionsList({ limit: 100, ...params }).rows.map(row => row.id.slice(row.id.indexOf(':') + 1))

test('a chat whose folder is gone is in no open list and no count, unless pinned, live or waiting for the person', async () => {
  const f = await fixture()
  try {
    measured(f, GONE, false)
    measured(f, HERE, true)
    chat(f, 'here', HERE)
    chat(f, 'unmeasured', '/never/measured')
    for (const id of ['gone', 'gone-copy', 'gone-pinned', 'gone-running', 'gone-waiting', 'gone-queued', 'gone-failed', 'gone-held']) chat(f, id, GONE)
    chat(f, 'gone-archived', GONE, NOW - HOUR, true)
    f.index.setPinned(agent, sessionId('gone-pinned'), true)
    f.live = [
      at('gone-running', { running: true }), at('gone-waiting', { waiting: true }), at('gone-queued', { queued: true }),
      at('gone-failed', { failed: true, unheld: true }),
      // An agent has this one open; of `gone-copy` the desk only holds the transcript somebody read.
      at('gone-held'), at('gone-copy', { unheld: true }),
    ]
    const open = ['gone-failed', 'gone-held', 'gone-pinned', 'gone-queued', 'gone-running', 'gone-waiting', 'here', 'unmeasured']
    assert.deepEqual(listed(f).sort(), open)
    assert.deepEqual(f.workspace.sessionsList({}).counts, { running: 1, needsYou: 2, done: 4, archived: 1 })
    // A row's state says waiting or running; a failed or queued chat is drawn as done, as it was before.
    assert.deepEqual(listed(f, { state: 'done' }).sort(), ['gone-failed', 'gone-held', 'gone-pinned', 'gone-queued', 'here', 'unmeasured'])
    assert.deepEqual(listed(f, { state: 'archived' }), ['gone-archived'], 'the archive still has it')
    for (const items of [f.workspace.workSessions({}).items, await f.workspace.workItems()])
      assert.deepEqual(items.map(item => item.id.slice(item.id.indexOf(':') + 1)).sort(), open)
    const desk = await f.workspace.deskSummary({ limit: 20 })
    assert.deepEqual(desk.totals.chats, { running: 1, needsYou: 2, idle: 5 }, 'the Lead counts the same conversations')
    assert.equal(desk.sessionsScanned, open.length)
    assert.deepEqual(desk.recent.map(item => item.id.slice(item.id.indexOf(':') + 1)).sort(), open)
    assert.equal(desk.olderCount, 0)
  } finally { await f.done() }
})

test('a chat comes into the list when it is pinned, live or waiting, and leaves it when its folder is measured gone', async () => {
  const f = await fixture()
  try {
    measured(f, GONE, false)
    measured(f, HERE, true)
    chat(f, 'old', GONE)
    chat(f, 'new', HERE)
    assert.deepEqual(listed(f), ['new'])
    f.index.setPinned(agent, sessionId('old'), true)
    assert.deepEqual(listed(f), ['new', 'old'])
    f.index.setPinned(agent, sessionId('old'), false)
    assert.deepEqual(listed(f), ['new'])
    f.live = [at('old', { waiting: true })]
    assert.deepEqual(listed(f), ['new', 'old'])
    f.live = [at('old', { running: true })]
    assert.deepEqual(listed(f), ['new', 'old'])
    f.live = []
    // A request the Lead is trying again is drawn as running, so it is listed.
    f.lead = { name: 'Lex', ids: new Set(['fake-agent:old']), retrying: new Set(['fake-agent:old']) } as Fixture['lead']
    assert.deepEqual(listed(f, { state: 'running' }), ['old'])
    f.lead = null
    measured(f, HERE, false)
    assert.deepEqual(listed(f), [])
    assert.deepEqual(f.workspace.sessionsList({}).counts, { running: 0, needsYou: 0, done: 0, archived: 0 })
    measured(f, HERE, true)
    assert.deepEqual(listed(f), ['new'])
  } finally { await f.done() }
})

/** Many chats in one write, so that more of them than one read may scan costs the test no time. */
const many = (f: Fixture, count: number, cwd: string, prefix: string, updatedAt: number): void => {
  f.db.exec('BEGIN')
  const insert = f.db.prepare(`INSERT INTO sessions(runtime,id,origin,cwd,created_at,updated_at,archived) VALUES(?,?,'desk',?,?,?,0)`)
  for (let i = 0; i < count; i++) insert.run(agent, `${prefix}-${i}`, cwd, updatedAt, updatedAt)
  f.db.exec('COMMIT')
}

test('what is left out neither makes a page short nor ends the list early, however much of it there is', async () => {
  const f = await fixture()
  try {
    measured(f, GONE, false)
    measured(f, HERE, true)
    // More newer chats than one read may scan stand between the phone and the ones it can continue.
    many(f, 2_100, GONE, 'newer', NOW - HOUR)
    for (const [i, id] of ['a', 'b', 'c'].entries()) chat(f, id, HERE, NOW - (i + 2) * HOUR)
    many(f, 250, GONE, 'between', NOW - 5 * HOUR)
    for (const [i, id] of ['d', 'e', 'f'].entries()) chat(f, id, HERE, NOW - (i + 6) * HOUR)
    many(f, 250, GONE, 'older', NOW - 20 * HOUR)
    for (const state of [undefined, 'done'] as const) {
      const first = f.workspace.sessionsList({ limit: 3, ...(state ? { state } : {}) })
      assert.deepEqual(first.rows.map(row => row.id), ['fake-agent:a', 'fake-agent:b', 'fake-agent:c'], `first page, ${state ?? 'all'}`)
      assert.ok(first.next)
      const second = f.workspace.sessionsList({ limit: 3, cursor: first.next!, ...(state ? { state } : {}) })
      assert.deepEqual(second.rows.map(row => row.id), ['fake-agent:d', 'fake-agent:e', 'fake-agent:f'], `second page, ${state ?? 'all'}`)
      assert.equal(second.next, null, 'nothing that can be listed is left, so no empty page follows')
    }
    const desk = await f.workspace.deskSummary({})
    assert.equal(desk.countsPartial, false)
    assert.equal(desk.sessionsScanned, 6)
  } finally { await f.done() }
})

test('a chat finished since the time given, its folder gone, still counts as finished and is not in the list', async () => {
  const f = await fixture()
  try {
    measured(f, GONE, false)
    for (const id of ['tidied', 'cut', 'stopped']) chat(f, id, GONE)
    // Neither of these two finished anything: the app's quit cut one, and the desk holds a stopped copy of the other.
    f.db.prepare('INSERT INTO turns(runtime,id,turn_id,seq,payload,fingerprint) VALUES(?,?,?,1,?,?)')
      .run(agent, 'cut', 'turn', JSON.stringify({ turn: { status: 'failed', error: { code: 'interrupted' } } }), 'x')
    f.live = [at('stopped', { stopped: true, unheld: true })]
    assert.deepEqual(listed(f), [])
    const dashboard = await f.workspace.dashboardRead({})
    assert.equal(dashboard.counts.doneToday, 1)
    assert.equal(dashboard.period.finished, 1)
  } finally { await f.done() }
})

// ---------------------------------------------------------------------- teams

const team = (id: string, over: { sentence?: string; state?: 'open' | 'wrapping' | 'wrapped'; activity?: GoalView['activity']; role?: string | null; run?: 'running' | 'stopped'; cards?: ('open' | 'done' | 'abandoned')[]; seats?: string[]; costs?: (number | null)[]; updatedAt?: number } = {}): PhoneTeamInput => ({
  view: {
    goal: { id, root: HOSTILE.path, cwd: HOSTILE.path, sentence: over.sentence ?? 'Ship the importer', state: over.state ?? 'open', updatedAt: over.updatedAt ?? NOW - HOUR },
    activity: over.activity === undefined ? 'working' : over.activity,
    members: (over.seats ?? ['Reviewer', 'Frontend Builder']).map(name => ({ agent: { name }, role: null, seatLabel: `Fake Agent on ${name}`, session: { runtime: 'fake-agent', sessionId: name } })),
    board: { id: `room-${id}`, intents: (over.cards ?? ['done', 'open', 'abandoned']).map((state, index) => ({ id: index + 1, title: `Card ${index + 1} in ${HOSTILE.path}`, state })) },
    waitingOn: [], receipt: null, problem: null,
  } as unknown as GoalView,
  execution: over.run === undefined && over.role === undefined ? null : { state: over.run ?? 'running', role: over.role ?? null },
  costs: over.costs ?? [1.25, 0.5],
})

test('Team lists use the scrubbed first line of the task, capped at 80 characters', async () => {
  const f = await fixture()
  try {
    const title = 'Fix sign-in for …'
    const long = 'A long Team task '.repeat(8)
    f.teams = [
      team('short', { sentence: 'Fix sign-in for dev@example.com\r\nLeave this detail in the task' }),
      team('long', { sentence: long + '\nMore details' }),
    ]
    const expected = { short: title, long: long.slice(0, 79).trimEnd() + '…' }
    for (const rows of [await f.workspace.workItems(), (await f.workspace.teamsList({})).rows, (await f.workspace.deskSummary({})).recent]) {
      assert.equal(rows.find(row => row.id === 'short')?.title, expected.short)
      assert.equal(rows.find(row => row.id === 'long')?.title, expected.long)
    }
  } finally { await f.done() }
})

test('a Team that needs its person says why, and each worker names the conversation the phone opens for it', async () => {
  const f = await fixture()
  try {
    const seat = { seat: 'reviewer', session: { runtime: agent, id: sessionId('team-seat') }, title: 'Review the importer', role: 'code-reviewer', model: null, holding: true, cost: null }
    f.teams = [
      { ...team('t-ask', { activity: 'needs-you' }), members: [seat] },
      { ...team('t-work'), members: [{ ...seat, seat: 'builder' }] },
    ]
    f.waiting = { 't-ask': `Reviewer is waiting for your approval in ${HOSTILE.path}.`, 't-work': 'Never shown: this Team is working.' }
    const items = await f.workspace.workItems()
    const ask = items.find(one => one.id === 't-ask')!.team!, work = items.find(one => one.id === 't-work')!.team!
    assert.match(ask.waiting ?? '', /^Reviewer is waiting for your approval in /)
    assert.equal(work.waiting, undefined, 'only a Team waiting on its person says what it waits for')
    assert.deepEqual(ask.workers.map(one => one.session), [`${agent}:team-seat`])
    assert.deepEqual(leaks(items), [])
  } finally { await f.done() }
})

test('a seat that asks is waiting, a stopped seat of an unfinished Team is idle beside done, and a finished Team\'s seat is just done', async () => {
  const f = await fixture()
  try {
    const seat = { seat: 'fixer', session: { runtime: agent, id: sessionId('team-seat') }, title: 'fixer', role: 'fixer', model: null, holding: false, cost: null }
    f.teams = [
      { ...team('t-open'), members: [{ ...seat, teamUnfinished: true }, { ...seat, seat: 'asker', waiting: true, teamUnfinished: true }, { ...seat, seat: 'busy', running: true, teamUnfinished: true }] },
      { ...team('t-closed'), members: [{ ...seat, teamUnfinished: false }] },
      { ...team('t-set-aside'), members: [{ ...seat, holding: true, running: false, teamUnfinished: true }, { ...seat, seat: 'older-host', holding: true }] },
      { ...team('t-stalled', { activity: 'needs-you' }), members: [{ ...seat, holding: true, running: false, teamUnfinished: true }, { ...seat, seat: 'free', running: false, teamUnfinished: true }] },
    ]
    const items = await f.workspace.workItems()
    const open = items.find(one => one.id === 't-open')!.team!, closed = items.find(one => one.id === 't-closed')!.team!
    assert.deepEqual(open.workers.map(one => [one.status, one.idle ?? null]), [['done', true], ['waiting', null], ['running', null]])
    assert.deepEqual(closed.workers.map(one => [one.status, one.idle ?? null]), [['done', null]])
    // Set aside with its card still held: stopped, not spinning. A host that sends no live state still guesses from the card.
    assert.deepEqual(items.find(one => one.id === 't-set-aside')!.team!.workers.map(one => [one.status, one.idle ?? null]), [['done', true], ['running', null]])
    // The same seat while its Team waits on the person asks nothing, so it is idle, not waiting: the phone says
    // "answer" for a waiting seat, and there is nothing to answer (blind test, 2026-12-12).
    assert.deepEqual(items.find(one => one.id === 't-stalled')!.team!.workers.map(one => [one.status, one.idle ?? null]), [['done', true], ['done', true]])
  } finally { await f.done() }
})

test('a parked team with idle seats has no action in the summary, dashboard or task details', async () => {
  const f = await fixture()
  try {
    const parked = team('parked', { activity: 'needs-you', cards: [] })
    f.teams = [{ ...parked, members: [{ seat: '1', session: { runtime: agent, id: sessionId('seat') },
      title: 'Seat', role: null, model: null, holding: true, activity: 'idle', cost: null }] }]
    assert.equal((await f.workspace.deskSummary({})).totals.teams.needsYou, 0)
    assert.equal((await f.workspace.workItems())[0]?.line, 'Idle')
    assert.equal((await f.workspace.dashboardRead({})).counts.needsYou, 0)
  } finally { await f.done() }
})

test('a Team item carries its room id, so a Lead ref of kind team resolves to the item listed by goal id', async () => {
  const f = await fixture()
  try {
    f.teams = [team('goal-docs'), team('goal-game')]
    const items = await f.workspace.workItems()
    assert.deepEqual(items.filter(item => item.kind === 'team').map(item => [item.id, item.team?.roomId]),
      [['goal-docs', 'room-goal-docs'], ['goal-game', 'room-goal-game']])
    assert.equal(items.find(item => item.team?.roomId === 'room-goal-game')?.id, 'goal-game')
  } finally { await f.done() }
})

test('a Team row says stage, progress, who works on it and what it cost, and nothing about where', async () => {
  const f = await fixture()
  try {
    f.teams = [
      team('t-build', { role: 'implementer' }),
      team('t-review', { role: 'code-reviewer', activity: 'needs-you', updatedAt: NOW - 2 * HOUR }),
      team('t-plan', { role: 'planner', seats: [], cards: [], costs: [], updatedAt: NOW - 3 * HOUR }),
      team('t-ready', { activity: 'ready-to-wrap', cards: ['done', 'done'], updatedAt: NOW - 4 * HOUR }),
      team('t-stopped', { run: 'stopped', role: 'implementer', updatedAt: NOW - 5 * HOUR }),
      team('t-done', { state: 'wrapped', activity: null, cards: ['done'], updatedAt: NOW - 6 * HOUR }),
      team('t-unpriced', { costs: [null, null], updatedAt: NOW - 7 * HOUR }),
    ]
    const { rows } = await f.workspace.teamsList({})
    const by = Object.fromEntries(rows.map(row => [row.id, row]))
    assert.deepEqual(rows.map(row => row.id), ['t-build', 't-review', 't-plan', 't-ready', 't-stopped', 't-done', 't-unpriced'], 'newest first')
    assert.deepEqual(Object.keys(rows[0]!).sort(), ['cost', 'id', 'progress', 'project', 'stage', 'status', 'title', 'updatedAt', 'workers'])
    assert.deepEqual({ ...by['t-build']!, updatedAt: 0 }, { id: 't-build', title: 'Ship the importer', project: 'acme-api', stage: 'build', progress: { done: 1, total: 2 },
      workers: { count: 2, initials: ['R', 'FB'] }, cost: 1.75, status: 'working', updatedAt: 0 })
    assert.equal(by['t-review']!.stage, 'review')
    assert.equal(by['t-review']!.status, 'needs-you')
    assert.equal(by['t-plan']!.stage, 'plan')
    assert.equal(by['t-ready']!.stage, 'land')
    assert.equal(by['t-ready']!.status, 'ready')
    assert.equal(by['t-stopped']!.status, 'stopped')
    assert.equal(by['t-done']!.status, 'done')
    assert.equal(by['t-done']!.stage, 'land')
    assert.equal(by['t-unpriced']!.cost, null)
    assert.deepEqual(leaks({ rows }), [])
    assert.equal((await f.workspace.teamsList({ limit: 2 })).rows.length, 2)
  } finally { await f.done() }
})

// ------------------------------------------------------------------ dashboard

test('a snapshot session cap never hides Teams, including older Teams', async () => {
  const f = await populated()
  try {
    f.teams = Array.from({ length: 105 }, (_, i) => team(`team-${i}`, { updatedAt: NOW - (i + 2) * HOUR }))
    const items = await f.workspace.workItems(2)
    assert.equal(items.filter(item => item.kind === 'session').length, 2)
    assert.equal(items.filter(item => item.kind === 'team').length, 105)
  } finally { await f.done() }
})

const report = (account: string, over: Partial<UsageReport> = {}): UsageReport => ({
  runtime: agent, account, plan: 'Pro', lanes: [
    { id: 'session', label: '5-hour', usedPercent: 42.4, windowMinutes: 300, resetsAt: NOW + 2 * HOUR },
    { id: 'weekly', label: 'Weekly', usedPercent: 61.2, windowMinutes: 10080, resetsAt: NOW + 70 * HOUR },
    { id: 'weekly:fable', label: 'Weekly (one model)', usedPercent: 99, windowMinutes: 10080, resetsAt: null, scope: 'one model' },
  ], credits: null, spend: null, reached: null, source: { kind: 'runtime' }, fetchedAt: NOW, staleAfterMs: 1000, error: null, ...over,
} as unknown as UsageReport)

const ledgerOf = (rows: { key: string; cost: number | null }[], total: number | null, daily: { day: number; cost: number }[] = []): LedgerReport =>
  ({ totalCost: total, scannedAt: NOW - HOUR, rows: rows.map(row => ({ ...row, label: row.key, runtime: null, tokens: 1, hasUnpriced: false })), daily: daily.map(day => ({ ...day, runtime: agent, tokens: 1 })) } as unknown as LedgerReport)

test('phone and Lead omit desktop-only earlier readings and keep current standing unknown', async () => {
  const a = await fixture(), b = await fixture()
  try {
    const current = report('', { plan: null, lanes: [], credits: null, fetchedAt: NOW, error: { code: 'needsSignIn', message: 'Sign in' } as never })
    const historical = { fetchedAt: NOW - HOUR, lanes: [{ id: 'saved-history-sentinel', label: 'saved-history-sentinel', usedPercent: 91.91, windowMinutes: 300, resetsAt: NOW + HOUR }], credits: null }
    a.reports = [current]; b.reports = [{ ...current, historical }]
    a.ledger = b.ledger = () => ledgerOf([], 0)
    const project = async (f: Fixture) => ({ phone: await f.workspace.workUsage(), dashboard: await f.workspace.dashboardRead({}), lead: await f.workspace.usageSummary(f.reports) })
    const before = await project(a), after = await project(b)
    assert.deepEqual(after, before)
    assert.equal(after.phone!.runtimes[0]!.standing, 'unknown')
    assert.deepEqual(after.lead.accounts[0]!.windows, [])
    assert.doesNotMatch(JSON.stringify(after), /historical|saved-history-sentinel|91\.91/)
  } finally { await Promise.all([a.done(), b.done()]) }
})

test('the dashboard shows today’s spend, seats, counts, the week and the range, with no account in sight', async () => {
  const f = await populated()
  try {
    f.accounts = [agent, second]
    f.reports = [report(HOSTILE.email), report('john@example.com', { runtime: second, billing: { kinds: ['windows'], budget: { amount: 100, currency: 'USD', period: 'month' } } as never })]
    f.teams = [team('t-work'), team('t-wait', { activity: 'needs-you' }), team('t-done', { state: 'wrapped', activity: null, updatedAt: NOW - HOUR })]
    const queries: LedgerQuery[] = []
    f.ledger = query => {
      queries.push(query)
      if (query.groupBy === 'project') return ledgerOf([{ key: HOSTILE.path, cost: 12 }, { key: '/Users/jane/code/site', cost: 6 }, { key: '/Users/jane/work/site', cost: 2 }, { key: '/Users/jane/code/idle', cost: null }], 20)
      if (query.days === 7) return ledgerOf([], 20, [{ day: midnight(0), cost: 1.5 }, { day: midnight(0) + 1, cost: 2 }, { day: midnight(1), cost: 2 }, { day: midnight(6), cost: 4 }])
      if (query.days === 14) return ledgerOf([], 30)
      if (query.days === 23) return ledgerOf([], 15)
      return ledgerOf([], 0)
    }
    const week = await f.workspace.dashboardRead({ range: '7d' })
    assert.deepEqual(week.daily.map(day => day.day), [6, 5, 4, 3, 2, 1, 0].map(midnight))
    assert.deepEqual(week.daily.map(day => day.spent), [4, 0, 0, 0, 0, 2, 3.5])
    assert.deepEqual(week.today, { spent: 3.5 })
    assert.deepEqual(week.counts, { running: 1 + 1, needsYou: 1 + 1, doneToday: week.counts.doneToday })
    assert.deepEqual(week.seats, [
      { label: 'Fake Agent 1', windowPercent: 42, resetsAt: NOW + 2 * HOUR, weekPercent: 61 },
      { label: 'Fake Agent 2', windowPercent: 42, resetsAt: NOW + 2 * HOUR, weekPercent: 61 },
    ])
    assert.deepEqual(week.allowance, { amount: 100, spent: 15, resetsAt: new Date(2026, 10, 1).getTime() })
    assert.equal(week.period.range, '7d')
    assert.equal(week.period.spent, 20)
    assert.equal(week.period.spentPrevious, 10)
    assert.equal(week.period.spentVsPrevious, 100)
    assert.deepEqual(week.period.byProject, [{ project: 'acme-api', spent: 12, share: 0.6 }, { project: 'site', spent: 8, share: 0.4 }], 'two folders of one name are one project, and an unpriced one is left out')
    assert.deepEqual(week.period.mostExpensive.map(one => [one.id, one.cost]), [['fake-agent:done-old', 7.5], ['fake-agent:running', 1.24], ['fake-agent:done-new', 0.4]])
    assert.deepEqual(week.period.mostExpensive.map(one => one.project), ['acme-api', 'acme-api', 'acme-api'])
    // The Work tab's Spend names the same conversations, each with the id that opens it (blind test, 2026-12-12).
    const work = await f.workspace.workUsage()
    if (work) assert.deepEqual(work.week.mostExpensive.map(one => one.id), ['fake-agent:done-old', 'fake-agent:running', 'fake-agent:done-new'])
    assert.equal(week.period.waitedOnYou, null)
    assert.equal(week.period.ruleBreaks, null)
    assert.deepEqual(leaks(week), [])
    assert.ok(queries.every(query => query.days > 0))
  } finally { await f.done() }
})

test('the dashboard says null for what the desk cannot know, and nothing for what was never set', async () => {
  const f = await fixture()
  try {
    const fresh = await f.workspace.dashboardRead({})
    assert.equal(fresh.period.range, 'today')
    assert.equal(fresh.today.spent, null, 'a machine that never scanned has no spend, not zero')
    assert.equal(fresh.allowance, null)
    assert.deepEqual(fresh.seats, [])
    assert.deepEqual(fresh.counts, { running: 0, needsYou: 0, doneToday: 0 })
    assert.equal(fresh.period.spent, null)
    assert.equal(fresh.period.spentVsPrevious, null)
    assert.deepEqual(fresh.period.byProject, [])
    assert.deepEqual(fresh.period.mostExpensive, [])
    assert.equal(fresh.daily.length, 7)
    assert.ok(fresh.daily.every(day => day.spent === null))
  } finally { await f.done() }
})

test('a plan with no short window shows a seat with no bar, and an agent the desk does not know shows nothing', async () => {
  const f = await fixture()
  try {
    f.reports = [report('a', { lanes: [] }), report('b', { runtime: stranger })]
    assert.deepEqual((await f.workspace.dashboardRead({})).seats, [{ label: 'Fake Agent', windowPercent: null, resetsAt: null, weekPercent: null }])
  } finally { await f.done() }
})

test('every row the phone draws an agent beside carries its mark\'s key, and a key that is not one is never sent (#2150)', async () => {
  const f = await populated()
  try {
    f.brand = 'claudecode'
    f.ledger = () => ledgerOf([], 0)
    f.reports = [report('a@example.com', { lanes: [{ id: 'session', label: '5-hour', usedPercent: 40, windowMinutes: 300, resetsAt: NOW + HOUR }] })]
    f.teams = [{ ...team('t-build', { role: 'implementer' }), members: [{ seat: 'builder', session: { runtime: agent, id: sessionId('team-seat') }, title: 'Builder', role: 'implementer', model: null, holding: true, cost: null }] }]
    const brands = (rows: readonly { brand?: string }[]) => [...new Set(rows.map(row => row.brand))]
    assert.deepEqual(brands(f.workspace.sessionsList({}).rows), ['claudecode'], 'Sessions rows')
    const items = await f.workspace.workItems()
    assert.deepEqual(brands(items.filter(one => one.kind === 'session').map(one => one.agent!)), ['claudecode'], 'the work list\'s session rows')
    assert.deepEqual(brands(items.find(one => one.kind === 'team')!.team!.workers.map(one => one.seat)), ['claudecode'], 'a Team\'s workers')
    assert.deepEqual(brands((await f.workspace.workUsage())!.runtimes), ['claudecode'], 'allowance tiles and Accounts')
    assert.deepEqual(brands((await f.workspace.dashboardRead({})).seats), ['claudecode'], 'the dashboard\'s seats')
    // An agent with no mark sends no key, and anything not shaped like one is dropped rather than sent.
    for (const bad of [null, 'Claude Code', 'claude-code', '', 'x'.repeat(33)]) {
      f.brand = bad
      assert.deepEqual(brands(f.workspace.sessionsList({}).rows), [undefined], String(bad))
      assert.deepEqual(brands((await f.workspace.dashboardRead({})).seats), [undefined], String(bad))
    }
  } finally { await f.done() }
})

test('the phone says what today’s spend counts: every agent on this Mac, and whether it is a price or a bill', async () => {
  const f = await fixture()
  try {
    f.ledger = () => ({ ...ledgerOf([], 3, [{ day: NOW, cost: 3 }]), provenance: 'listPrice' }) as LedgerReport
    const listed = (await f.workspace.workUsage())!
    assert.match(listed.spentTodaySaid ?? '', /every agent ran on this Mac today, in HarnessDesk or not/)
    assert.match(listed.spentTodaySaid ?? '', /public API rates\. An estimate, not a bill\./)
    // iOS hands-on 12-17: "Spend · last 7 days" on a subscription read as money paid; the week says it is a price.
    assert.equal(listed.week.spentBasis, 'listPrice')
    assert.match(listed.week.spentSaid ?? '', /^Everything every agent ran on this Mac in the last 7 days, in HarnessDesk or not, priced at public API rates\. An estimate, not a bill: a subscription is billed its plan's fee\.$/)
    const g = await fixture()
    try {
      // The week mixes list prices in; today alone is what the agents recorded.
      g.ledger = query => ({ ...ledgerOf([], 3), provenance: query.days === 1 ? 'vendorMetered' : 'mixed' }) as LedgerReport
      const metered = (await g.workspace.workUsage())!
      assert.match(metered.spentTodaySaid ?? '', /at the cost each agent recorded\.$/)
      // The ranges say their own pricing: mixed here, so not all of it is a bill.
      assert.equal(metered.week.spentBasis, 'mixed')
      assert.match(metered.week.spentSaid ?? '', /in the last 7 days, .*Not all of it is a bill\.$/)
      assert.equal(metered.month.spentBasis, 'mixed')
      assert.match(metered.month.spentSaid ?? '', /in the last 30 days/)
    } finally { await g.done() }
  } finally { await f.done() }
})

test('a phone allowance says the desk’s own standing, counts down to times and names no account', async () => {
  const f = await fixture()
  try {
    f.ledger = () => ledgerOf([], 0)
    f.accounts = [agent, second, third]
    f.reports = [
      // Never read: a failed refresh with no earlier figures to keep. A kept reading is the #2094 test below.
      report(HOSTILE.email, { lanes: [], fetchedAt: NOW - 5000, error: { message: `token refused for ${HOSTILE.email}` } } as never),
      report('john@example.com', { runtime: second, lanes: [{ id: 'session', label: '5-hour', usedPercent: 100, windowMinutes: 300, resetsAt: NOW + HOUR }] }),
      report('kim@example.com', { runtime: third, lanes: [], credits: { remaining: -2.15, unit: 'USD' } }),
    ]
    const rows = (await f.workspace.workUsage())!.runtimes
    assert.deepEqual(rows.map(row => row.id), ['fake-agent', 'fake-agent-2b', 'fake-agent-3c'], 'each account sends its own id, with no number in it')
    assert.deepEqual(rows.map(row => [row.standing, row.status]), [['unknown', 'Unknown'], ['out', 'Out'], ['overdrawn', 'Overdrawn']])
    const [failed, out, overdrawn] = rows as [typeof rows[0], typeof rows[0], typeof rows[0]]
    assert.equal(failed.stale, true)
    assert.equal(failed.readAt, NOW - 5000)
    assert.equal(failed.problem, 'token refused for …')
    assert.equal(failed.plan, 'Pro')
    assert.equal(failed.lanes, undefined)
    assert.equal(failed.refreshFailed, undefined, 'nothing was kept, so nothing is said to be stale figures')
    assert.deepEqual([failed.left, failed.used, failed.weekUsed, failed.balance], [undefined, undefined, undefined, undefined])
    assert.equal(out.backAt, NOW + HOUR)
    assert.equal(out.left, 0)
    assert.equal(out.resetsIn, '1h 00m', 'an older phone still reads the string')
    assert.deepEqual(overdrawn.balance, { amount: -2.15, unit: 'USD' })
    assert.equal(overdrawn.lanes, undefined)
    assert.deepEqual([overdrawn.used, overdrawn.weekUsed, overdrawn.resetsIn], [undefined, undefined, undefined])
    assert.deepEqual(leaks(rows), [])
  } finally { await f.done() }
})

test('a spent model says when it is back only while that time is ahead', async () => {
  const f = await fixture()
  try {
    f.ledger = () => ledgerOf([], 0)
    const spentModel = (resetsAt: number) => report('dev@example.com', { lanes: [
      { id: 'session', label: '5-hour', usedPercent: 10, windowMinutes: 300, resetsAt: NOW + HOUR },
      { id: 'weekly:opus', label: 'Weekly', scope: 'Opus', usedPercent: 100, windowMinutes: 10_080, resetsAt },
    ] })
    f.reports = [spentModel(NOW + 3 * HOUR), spentModel(NOW - HOUR)]
    const [ahead, passed] = (await f.workspace.workUsage())!.runtimes as [PhoneWorkAllowance, PhoneWorkAllowance]
    assert.deepEqual(ahead.scopedOut, { scope: 'Opus', backAt: NOW + 3 * HOUR })
    assert.deepEqual(passed.scopedOut, { scope: 'Opus' }, 'a cached read past its reset promises no time already gone')
  } finally { await f.done() }
})

test('a balance that is not a finite number is left off the phone row', async () => {
  const f = await fixture()
  try {
    f.ledger = () => ledgerOf([], 0)
    const odd = (remaining: number) => report('dev@example.com', { lanes: [], credits: { remaining, unit: 'USD' } })
    f.reports = [odd(Number.NaN), odd(Number.POSITIVE_INFINITY), odd(4.5)]
    const rows = (await f.workspace.workUsage())!.runtimes as PhoneWorkAllowance[]
    assert.deepEqual(rows.map(row => row.balance), [undefined, undefined, { amount: 4.5, unit: 'USD' }])
  } finally { await f.done() }
})

// -------------------------------------------------------------- the phone door

/** A paired phone, and the real link, over a desk that answers only the three reads. */
const door = async (workspace: PhoneWorkspace, extra: Partial<HostContext> = {}) => {
  const home = await mkdtemp(join(tmpdir(), 'hd-phone-door-'))
  let attached: PhoneLinkControl | null = null
  const ctx = {
    sessions: {
      archive: (params: Parameters<HostContext['sessions']['archive']>[0]) => dispatch(ctx, 'session/archive', params),
      delete: (params: Parameters<HostContext['sessions']['delete']>[0]) => dispatch(ctx, 'session/delete', params),
    },
    phone: { state: () => attached?.state() ?? phoneLinkOff, pairing: () => attached!.pairing(), allow: (...a: never[]) => (attached!.allow as any)(...a),
      deny: (id: string) => attached!.deny(id), revoke: (d: string) => attached!.revoke(d) },
    phoneWorkspace: workspace,
    ...extra,
  } as unknown as HostContext
  const host = {
    call: (method: string, params: unknown) => dispatch(ctx, method as never, params as never),
    addBroadcaster: () => () => {},
    attachPhoneLink: (control: PhoneLinkControl) => { attached = control },
  }
  const running = await startPhoneLink(host as never, new Logger('test', { console: false }), { home, host: '127.0.0.1', includeLoopback: true, name: 'Test desk' })
  const pair = async (tiers?: readonly PhoneTier[]) => {
    const code = await running.control.pairing()
    const phone = await PhoneSim.fromCode(code.url)
    await phone.open(running.service.port, phone.offer!.deskPub)
    await phone.enroll(phone.offer!.enroll, 'Jane’s phone')
    for (let i = 0; i < 200 && running.control.state().pending.length === 0; i++) await new Promise(r => setTimeout(r, 10))
    running.control.allow(running.control.state().pending[0]!.id, tiers)
    await phone.next(m => m.t === 'enroll.ok')
    return phone
  }
  return { pair, done: async () => { await running.close(); await rm(home, { recursive: true, force: true }) } }
}

test('a phone that may read gets the three projections, and no response holds a path, an address or a key', async () => {
  const f = await populated()
  f.reports = [report(HOSTILE.email)]
  f.teams = [team('t-work', { sentence: `Ship ${HOSTILE.path} for ${HOSTILE.email}` })]
  f.ledger = query => query.groupBy === 'project' ? ledgerOf([{ key: HOSTILE.path, cost: 3 }], 3) : ledgerOf([], 3, [{ day: midnight(0), cost: 3 }])
  const d = await door(f.workspace)
  try {
    const phone = await d.pair(['read'])
    const sessions = await phone.request('phone/sessions/list', { state: 'done', limit: 2 })
    assert.equal(sessions.ok, true, JSON.stringify(sessions))
    assert.equal(sessions.result.rows.length, 2)
    assert.ok(sessions.result.next)
    const teams = await phone.request('phone/teams/list', {})
    assert.equal(teams.ok, true, JSON.stringify(teams))
    assert.equal(teams.result.rows[0].title, 'Ship … for …')
    const dashboard = await phone.request('phone/dashboard/read', { range: '30d' })
    assert.equal(dashboard.ok, true, JSON.stringify(dashboard))
    assert.equal(dashboard.result.period.range, '30d')
    for (const [name, reply] of Object.entries({ sessions, teams, dashboard })) assert.deepEqual(leaks(reply.result), [], name)
    phone.close()
  } finally { await d.done(); await f.done() }
})

test('a phone without the read tier is refused all three, and bad params are refused before any work', async () => {
  const f = await populated()
  const d = await door(f.workspace)
  try {
    const runOnly = await d.pair(['run'])
    for (const method of ['phone/sessions/list', 'phone/teams/list', 'phone/dashboard/read', 'phone/sessions/search']) {
      const reply = await runOnly.request(method, method === 'phone/sessions/search' ? { v: 1, query: 'sign-in' } : {})
      assert.equal(reply.ok, false, method)
      assert.equal(reply.error.code, 'tierNotGranted', method)
    }
    runOnly.close()
    const reader = await d.pair(['read'])
    for (const [method, params] of [['phone/sessions/list', { state: 'everything' }], ['phone/sessions/list', { limit: 'ten' }], ['phone/dashboard/read', { range: '1y' }], ['phone/teams/list', { limit: {} }],
      ['phone/sessions/search', { v: 1, query: 'a' }], ['phone/sessions/search', { query: 'sign-in' }]] as const) {
      const reply = await reader.request(method, params)
      assert.equal(reply.error.code, 'badRequest', `${method} ${JSON.stringify(params)}`)
    }
    const stale = await reader.request('phone/sessions/list', { cursor: 'not-a-cursor' })
    assert.equal(stale.ok, false)
    assert.equal(stale.error.code, 'methodFailed', 'a cursor the desk did not issue is refused, not guessed at')
    for (const method of ['sessions/list', 'session/index', 'usage/reports', 'usage/ledger', 'flow/executions', 'goal/list', 'insight/goal', 'transcripts/search', 'session/search']) {
      const reply = await reader.request(method, {})
      assert.equal(reply.error.code, 'notOnPhoneSurface', `${method}: the raw method stays behind the window`)
    }
    reader.close()
  } finally { await d.done(); await f.done() }
})

test('work stages carry host waits and both counts use the same waiting predicate', async () => {
  const f = await populated()
  try {
    f.teams = [team('answer', { activity: 'needs-you' }), team('review', { activity: 'ready-to-wrap' }),
      team('blocked', { run: 'stopped' }), team('working'), team('done', { state: 'wrapped', activity: null })]
    const items = await f.workspace.workItems()
    const stages = Object.fromEntries(items.map(item => [item.id, (item as any).stage]))
    assert.equal(stages['fake-agent:waiting'], 'you-answer')
    assert.equal(stages['fake-agent:running'], 'working')
    assert.equal(stages.answer, 'you-answer'); assert.equal(stages.review, 'you-review'); assert.equal(stages.blocked, 'you-blocked')
    assert.equal(stages.working, 'working'); assert.equal(stages.done, 'idle')
    assert.ok(items.every(item => typeof (item as any).stageReason === 'string' && (item as any).stageReason.length > 0))
    const waiting = (item: any) => item.stage.startsWith('you-')
    assert.equal((await f.workspace.dashboardRead({})).counts.needsYou, items.filter(waiting).length)
    assert.equal(f.workspace.sessionsList({}).counts.needsYou, items.filter(item => item.kind === 'session').filter(waiting).length)
    assert.equal((f.workspace.workSessions({ archived: true }).items[0] as any).stage, 'idle')
  } finally { await f.done() }
})

test('a stopped session still says Stopped after a desk restart, when the host no longer holds it', async () => {
  const f = await fixture()
  try {
    f.index.upsert(summary('stopped', { updatedAt: NOW - HOUR }))
    f.index.upsert(summary('finished', { updatedAt: NOW - HOUR }))
    f.live = []
    f.stopped = new Set([`${agent}:stopped`])
    const items = Object.fromEntries(f.workspace.workSessions({}).items.map(item => [item.id.split(':')[1], item]))
    assert.equal(items.stopped!.stageReason, 'stopped')
    assert.equal(items.stopped!.line, 'Stopped')
    assert.equal(items.finished!.line, 'Done')
  } finally { await f.done() }
})

test('a session stopped with a message still in its queue says Stopped, whatever its queue waits for', async () => {
  const f = await fixture()
  try {
    const queues = { held: { queued: true, queuePaused: true }, waiting: { queued: true }, unconfirmed: { queued: true, unconfirmedSend: true } }
    for (const id of Object.keys(queues)) f.index.upsert(summary(id, { updatedAt: NOW - HOUR }))
    f.live = Object.entries(queues).map(([id, queue]) => ({ runtime: agent, id: sessionId(id), running: false, waiting: false, cost: null, stopped: true, ...queue }))
    const items = Object.fromEntries(f.workspace.workSessions({}).items.map(item => [item.id.split(':')[1], [item.stageReason, item.line]]))
    assert.deepEqual(items, { held: ['queue-paused', 'Stopped'], waiting: ['send-queued', 'Stopped'], unconfirmed: ['queued-send-unconfirmed', 'Stopped'] })
  } finally { await f.done() }
})

test('failed sessions carry the failure line while stages preserve the actual wait', async () => {
  const f = await fixture()
  try {
    for (const id of ['queued', 'failed', 'paused']) f.index.upsert(summary(id))
    f.live = ['queued', 'failed', 'paused'].map(id => ({ runtime: agent, id: sessionId(id), running: false, waiting: false, cost: null,
      queued: id !== 'failed', failed: id === 'failed', queuePaused: id === 'paused' }))
    const items = f.workspace.workSessions({}).items
    assert.deepEqual(Object.fromEntries(items.map(item => [item.id.split(':')[1], item.stage])), { queued: 'queued', failed: 'you-blocked', paused: 'you-blocked' })
    assert.ok(items.every(item => item.phase === 'done' && item.line === (item.stageReason === 'failed' ? 'Failed' : 'Done')))
    assert.equal(f.workspace.sessionsList({}).counts.needsYou, 2)
    const input = team('reserved', { run: 'stopped' })
    f.teams = [{ ...input, view: { ...input.view, stage: 'queued', stageReason: 'start-queued' } }]
    const one = (await f.workspace.workItems()).find(item => item.id === 'reserved')!
    assert.equal(one.stage, 'queued', 'the authoritative host stage wins over an older run used by legacy phone words')
  } finally { await f.done() }
})

test('a session the person stopped says Stopped with its own stage reason, and is not counted done today', async () => {
  const f = await fixture()
  try {
    f.index.upsert(summary('stopped', { updatedAt: NOW - HOUR }))
    f.index.upsert(summary('finished', { updatedAt: NOW - HOUR }))
    f.live = [{ runtime: agent, id: sessionId('stopped'), running: false, waiting: false, cost: null, stopped: true }]
    const items = Object.fromEntries(f.workspace.workSessions({}).items.map(item => [item.id.split(':')[1], item]))
    assert.equal(items.stopped!.stage, 'idle')
    assert.equal(items.stopped!.stageReason, 'stopped')
    assert.equal(items.stopped!.line, 'Stopped')
    assert.equal(items.finished!.stageReason, 'idle')
    assert.equal(items.finished!.line, 'Done')
    const board = await f.workspace.dashboardRead({ range: '7d' })
    assert.equal(board.counts.doneToday, 1, 'only the finished one is done today')
  } finally { await f.done() }
})

test('a scan replaces the cached spend even when an older read finishes after invalidation', async () => {
  const f = await fixture()
  try {
    assert.equal(await f.workspace.workUsage(), undefined)
    let price = 2
    f.ledger = () => ledgerOf([], price, [{ day: NOW, cost: price }])
    const first = f.workspace.workUsage()
    f.workspace.invalidateUsage()
    price = 7
    assert.equal((await first)!.spentToday.micros, 2_000_000)
    const next = (await f.workspace.workUsage())!
    assert.deepEqual([next.spentToday, next.week.spent, next.month.spent].map(x => x.micros), [7_000_000, 7_000_000, 7_000_000])
    price = 8
    assert.equal(await f.workspace.workUsage(), next)
    const fresh = await f.workspace.workUsage(true)
    assert.equal(fresh!.spentToday.micros, 8_000_000)
    assert.equal(await f.workspace.workUsage(), fresh)
    f.workspace.invalidateUsage()
    assert.equal((await f.workspace.workUsage())!.spentToday.micros, 8_000_000)
  } finally { await f.done() }
})

test('cold stopped work is excluded from both dashboard and work usage periods', async () => {
  const f = await fixture()
  try {
    f.index.upsert(summary('stopped')); f.index.upsert(summary('finished'))
    f.db.prepare("INSERT INTO turns(runtime,id,turn_id,seq,payload,fingerprint) VALUES(?,?,?,?,?,'synthetic')").run(agent, 'stopped', 't1', 1, JSON.stringify({ turn: { status: 'interrupted' } }))
    f.stopped = new Set([`${agent}:stopped`])
    f.ledger = () => ledgerOf([], 0)
    const dashboard = await f.workspace.dashboardRead({ range: '7d' })
    assert.equal(dashboard.counts.doneToday, 1)
    assert.equal(dashboard.period.finished, 1)
    const usage = (await f.workspace.workUsage())!
    assert.equal(usage.week.finished, 1)
    assert.equal(usage.month.finished, 1)
    assert.equal((await f.workspace.workItems()).find(item => item.id.endsWith(':stopped'))?.line, 'Stopped')
  } finally { await f.done() }
})

test('finished counts subtract busy conversations in the indexed activity window', async t => {
  const older = midnight(32)
  const recent = NOW - HOUR
  for (const [name, indexedUpdatedAt, lastCompletedAt, liveUpdatedAt] of [
    ['live update ahead of indexed activity', older, older - HOUR, recent],
    ['indexed update newer than the last completion', recent, older, recent],
    ['last completion newer than the live and indexed updates', older, recent, older],
  ] as const) {
    await t.test(name, async () => {
      const f = await fixture()
      try {
        const busy = summary('busy', { createdAt: midnight(33), updatedAt: indexedUpdatedAt })
        f.index.upsert(busy)
        f.index.completed(busy.runtime, busy.id, lastCompletedAt, 'previous-turn')
        f.index.upsert(summary('finished', { updatedAt: recent }))
        // Model a live record whose update time may disagree with the index.
        const live = { runtime: busy.runtime, id: busy.id, running: true, waiting: false, cost: null, updatedAt: liveUpdatedAt }
        f.live = [live]
        f.ledger = () => ledgerOf([], 0)
        const dashboard = await f.workspace.dashboardRead({ range: '7d' })
        const usage = (await f.workspace.workUsage())!
        assert.deepEqual({
          doneToday: dashboard.counts.doneToday,
          dashboardFinished: dashboard.period.finished,
          weekFinished: usage.week.finished,
          monthFinished: usage.month.finished,
        }, { doneToday: 1, dashboardFinished: 1, weekFinished: 1, monthFinished: 1 })
      } finally { await f.done() }
    })
  }
})

test('ready Teams, stopped Teams and failed sessions now count as needing you', async () => {
  const f = await fixture()
  try {
    f.index.upsert(summary('failed'))
    f.live = [{ runtime: agent, id: sessionId('failed'), running: false, waiting: false, failed: true, cost: null }]
    f.teams = [team('ready', { activity: 'ready-to-wrap' }), team('stopped', { run: 'stopped' })]
    const items = await f.workspace.workItems()
    assert.deepEqual(Object.fromEntries(items.map(item => [item.id, item.stage])), {
      'fake-agent:failed': 'you-blocked', ready: 'you-review', stopped: 'you-blocked',
    })
    assert.equal((await f.workspace.dashboardRead({})).counts.needsYou, 3)
    assert.equal(f.workspace.sessionsList({}).counts.needsYou, 1)
    assert.equal(items.find(item => item.kind === 'session')!.phase, 'done')
    assert.equal(items.find(item => item.kind === 'session')!.line, 'Failed')
    assert.ok(items.filter(item => item.kind === 'team').every(item => item.phase === 'needsYou'))
  } finally { await f.done() }
})

test('a Team the person stopped says Stopped and is counted nowhere as needing them', async () => {
  const f = await fixture()
  try {
    const mine = team('mine', { run: 'stopped' })
    f.teams = [{ ...mine, view: { ...mine.view, stage: 'idle', stageReason: 'stopped' } }, team('other', { run: 'stopped' })]
    const items = Object.fromEntries((await f.workspace.workItems()).map(item => [item.id, item]))
    assert.deepEqual([items['mine']!.phase, items['mine']!.line], ['done', 'Stopped'])
    assert.deepEqual([items['other']!.phase, items['other']!.line], ['needsYou', 'Stopped'])
    assert.equal((await f.workspace.dashboardRead({})).counts.needsYou, 1)
    assert.equal((await f.workspace.deskSummary({})).totals.teams.needsYou, 1)
  } finally { await f.done() }
})

test('a Lead Team offers Wrap once accepted and ready, and not while a posting waits on the desk', async () => {
  const f = await fixture()
  try {
    const unsettled = new Set<string>()
    f.lead = { name: 'Dex', ids: new Set(), wrapsOnDesk: team => unsettled.has(team),
      teams: new Map([['ready', { step: 'Fix the bug', accepted: true }], ['open', { step: null, accepted: false }], ['posting', { step: null, accepted: true }]]) }
    unsettled.add('posting')
    f.teams = [team('ready', { activity: 'ready-to-wrap' }), team('open', { activity: 'ready-to-wrap' }), team('posting', { activity: 'ready-to-wrap' })]
    const wraps = async () => Object.fromEntries((await f.workspace.workItems()).map(item => [item.id, item.team?.canWrap ?? false]))
    assert.deepEqual(await wraps(), { ready: true, open: false, posting: false })
    unsettled.delete('posting')
    assert.deepEqual(await wraps(), { ready: true, open: false, posting: true })
  } finally { await f.done() }
})

test('phone running, needsYou and done counts partition work by host stage', async () => {
  const f = await fixture()
  try {
    for (const id of ['paused', 'failed', 'working', 'done']) f.index.upsert(summary(id))
    f.live = [
      { runtime: agent, id: sessionId('paused'), running: true, waiting: false, queuePaused: true, cost: null },
      { runtime: agent, id: sessionId('failed'), running: false, waiting: false, failed: true, cost: null },
      { runtime: agent, id: sessionId('working'), running: true, waiting: false, cost: null },
    ]
    const stalled = team('stalled', { run: 'stopped' })
    f.teams = [team('stopped', { run: 'stopped' }), { ...stalled, execution: { state: 'stalled', role: null } }, team('working')]
    const counts = f.workspace.sessionsList({}).counts
    assert.deepEqual(counts, { running: 1, needsYou: 2, done: 1, archived: 0 })
    assert.equal(counts.running + counts.needsYou + counts.done, 4)
    const items = await f.workspace.workItems(), dashboard = await f.workspace.dashboardRead({})
    assert.equal(dashboard.counts.running, 2)
    assert.equal(dashboard.counts.running, items.filter(item => item.stage === 'working').length)
    assert.equal(dashboard.counts.needsYou, 4)
    assert.equal(dashboard.counts.needsYou, items.filter(item => item.stage.startsWith('you-')).length)
  } finally { await f.done() }
})

test('queued sessions count as neither running nor done', async () => {
  const f = await fixture()
  try {
    for (const id of ['queued', 'working', 'waiting', 'done']) f.index.upsert(summary(id))
    f.live = [
      { runtime: agent, id: sessionId('queued'), running: false, waiting: false, queued: true, cost: null },
      { runtime: agent, id: sessionId('working'), running: true, waiting: false, cost: null },
      { runtime: agent, id: sessionId('waiting'), running: false, waiting: true, cost: null },
    ]
    assert.deepEqual(f.workspace.sessionsList({}).counts, { running: 1, needsYou: 1, done: 1, archived: 0 })
    f.live.push({ runtime: agent, id: sessionId('no-longer-indexed'), running: false, waiting: false, queued: true, cost: null })
    f.live.push({ runtime: agent, id: sessionId('also-no-longer-indexed'), running: false, waiting: false, queued: true, cost: null })
    assert.deepEqual(f.workspace.sessionsList({}).counts, { running: 1, needsYou: 1, done: 1, archived: 0 },
      'a live session the index no longer lists is no one of the person\'s, so it moves no count')
  } finally { await f.done() }
})


test('the phone’s session counts and the Lead’s desk summary count the same own sessions (#2150)', async () => {
  const f = await fixture()
  try {
    for (const id of ['working', 'waiting', 'idle-1', 'idle-2']) f.index.upsert(summary(id))
    // A Team's seat is listed under its Team, not as one of the person's sessions, wherever it is counted.
    f.index.upsert(summary('team-seat'), { archived: false, teamId: 'team-1' })
    f.live = [
      { runtime: agent, id: sessionId('working'), running: true, waiting: false, cost: null },
      { runtime: agent, id: sessionId('waiting'), running: false, waiting: true, cost: null },
      { runtime: agent, id: sessionId('team-seat'), running: false, waiting: true, cost: null },
    ]
    const phone = f.workspace.sessionsList({}).counts
    const desk = (await f.workspace.deskSummary({})).totals.chats
    assert.deepEqual(phone, { running: 1, needsYou: 1, done: 2, archived: 0 })
    assert.deepEqual(desk, { running: 1, needsYou: 1, idle: 2 })
    assert.equal(phone.running + phone.needsYou + phone.done, desk.running + desk.needsYou + desk.idle)
  } finally { await f.done() }
})

test('the inbox lists what waits on the person by the board’s account, named, and says why', async () => {
  const f = await fixture()
  try {
    // A Team that finished is Ready to wrap on the Teams board, not something that waits on the person.
    f.teams = [team('finished', { activity: 'ready-to-wrap' }), team('asking', { sentence: 'Approve the plan', activity: 'needs-you' })]
    f.index.upsert(summary('untitled', { title: undefined, preview: 'Read the README and list its sections' }), { archived: false })
    f.index.upsert(summary('bare', { title: undefined, preview: undefined }), { archived: false })
    f.live = [
      { runtime: agent, id: sessionId('untitled'), running: false, waiting: true, cost: null },
      { runtime: agent, id: sessionId('bare'), running: false, waiting: false, failed: true, cost: null },
    ]
    const result = await f.workspace.deskSummary({})
    assert.deepEqual(result.needsYou.map(item => [item.id, item.title, item.reason]).sort(), [
      ['asking', 'Approve the plan', 'needs-you'],
      [`${agent}:bare`, 'Fake Agent conversation', 'failed'],
      [`${agent}:untitled`, 'Read the README and list its sections', 'worker-approval'],
    ])
    assert.equal(result.needsYou.some(item => item.id === 'finished'), false)
    assert.equal(result.needsYou.some(item => item.title === 'Untitled'), false)
  } finally { await f.done() }
})

test('Lead summary counts every project, keeps old attention items, and bounds only recents', async () => {
  const f = await fixture()
  try {
    for (const project of ['alpha', 'beta']) {
      const root = `/workspace/${project}`
      f.db.prepare('INSERT INTO repos(cwd, repo_root, origin_url, worktree, "exists", checked_at) VALUES (?,?,NULL,0,1,0)').run(root, root)
      for (let n = 0; n < 15; n++) f.index.upsert(summary(`${project}-${n}`, {
        title: n === 0 ? `Build ${root}/src/main.ts` : `Task ${project} ${n}`, cwd: root,
        preview: HOSTILE.transcript, updatedAt: NOW - n * HOUR,
      }), { archived: false })
    }
    f.index.upsert(summary('team-seat'), { archived: false, teamId: 'old-team' })
    f.index.upsert(summary('archived'), { archived: true })
    f.live = [{ runtime: agent, id: sessionId('alpha-0'), running: true, waiting: false, cost: null }]
    const old = team('old-team', { activity: 'needs-you', updatedAt: NOW - 1000 * HOUR })
    f.teams = [{ ...old, view: { ...old.view, goal: { ...old.view.goal, root: '/workspace/beta' } } }]
    // Dynamic lookup permits the missing feature to fail as an assertion before its contract exists.
    const summarize = (f.workspace as unknown as { deskSummary?: (params: { limit?: number }) => Promise<any> }).deskSummary
    assert.equal(typeof summarize, 'function', 'a desk-wide projection must exist')
    const result = await summarize!.call(f.workspace, { limit: 2 })
    assert.deepEqual(result.totals, { chats: { running: 1, needsYou: 0, idle: 29 }, teams: { running: 0, needsYou: 1, idle: 0 } })
    assert.deepEqual(result.projects, [
      { project: 'alpha', chats: { running: 1, needsYou: 0, idle: 14 }, teams: { running: 0, needsYou: 0, idle: 0 } },
      { project: 'beta', chats: { running: 0, needsYou: 0, idle: 15 }, teams: { running: 0, needsYou: 1, idle: 0 } },
    ])
    assert.equal(result.recent.length, 2)
    assert.equal(result.olderCount, 29)
    assert.deepEqual(result.needsYou, [{ id: 'old-team', title: 'Ship the importer', project: 'beta', state: 'needs-you', reason: 'needs-you', kind: 'team', updatedAt: NOW - 1000 * HOUR }])
    assert.ok(result.recent[0].updatedAt >= result.recent[1].updatedAt)
    assert.equal((await summarize!.call(f.workspace, {})).recent.length, 8)
    assert.equal((await summarize!.call(f.workspace, { limit: 100 })).recent.length, 20)
    assert.equal(JSON.stringify(result).includes(HOSTILE.transcript), false)
    assert.equal(JSON.stringify(result).includes('/workspace/'), false)
    assert.deepEqual(Object.keys(result.recent[0]).sort(), ['id', 'kind', 'project', 'state', 'title', 'updatedAt'])
    const phone = await f.workspace.workItems(100)
    assert.equal(phone.filter(item => item.stage === 'working').length, result.totals.chats.running + result.totals.teams.running)
    assert.equal(phone.filter(item => item.stage?.startsWith('you-')).length, result.needsYou.length)
    const wired = await dispatch({ leadDeskSummary: (params: { limit?: number }) => summarize!.call(f.workspace, params) } as unknown as HostContext,
      'lead/desk/summary' as never, { limit: 2 } as never)
    assert.deepEqual(wired, result)
  } finally { await f.done() }
})

test('Lead allowance is private, cached, account-distinct and counts running chats across projects', async () => {
  const f = await fixture()
  try {
    for (const [id, cwd] of [['alpha-chat', '/workspace/alpha'], ['beta-chat', '/workspace/beta']] as const) {
      f.db.prepare('INSERT INTO repos(cwd, repo_root, origin_url, worktree, "exists", checked_at) VALUES (?,?,NULL,0,1,0)').run(cwd, cwd)
      f.index.upsert(summary(id, { cwd }))
      f.live.push({ runtime: agent, id: sessionId(id), running: true, waiting: false, cost: null })
    }
    // Neither archived chats nor Team seats are ordinary running chats in desk_summary.
    for (const id of ['archived', 'team-seat']) {
      f.index.upsert(summary(id), id === 'archived' ? { archived: true } : { teamId: 'team-1' })
      f.live.push({ runtime: agent, id: sessionId(id), running: true, waiting: false, cost: null })
    }
    const lane = { id: 'session', label: '5-hour', usedPercent: 80, windowMinutes: 300, resetsAt: NOW + 2 * HOUR }
    const reports = [report('dev@example.com', { lanes: [lane], credits: { remaining: 12, unit: 'USD' },
      spend: { currency: 'USD', todayCost: 2, windowCost: 30, windowDays: 30, provenance: 'listPrice' } as UsageReport['spend'] }),
      report('Jane Doe', { runtime: second, planLabel: 'Team', fetchedAt: NOW - HOUR, reached: 'session',
        error: { message: `Jane Doe dev@example.com: API_KEY=${HOSTILE.token} failed` } })]
    Object.assign(reports[0]!, { apiKey: HOSTILE.token, userName: 'Jane Doe' })
    f.accounts = [agent, second]
    // Ignore the normal reports port: Lead passes already cached reports explicitly.
    f.reports = [report('not a cached account')]
    const result = await f.workspace.usageSummary(reports)
    assert.deepEqual(result.runtimes, [{ name: 'Fake Agent', runningSessions: 2 }])
    const desk = await f.workspace.deskSummary({})
    assert.deepEqual(desk.projects.map(project => [project.project, project.chats.running]), [['alpha', 1], ['beta', 1]])
    assert.equal(result.accounts[0]!.runningSessions, desk.totals.chats.running)
    assert.deepEqual(result.accounts.map(account => account.label), ['Fake Agent · Pro · account 1', 'Fake Agent · Team · account 2'])
    assert.deepEqual(result.accounts.map(account => [account.stale, account.reached]), [[false, false], [true, true]])
    assert.match(result.accounts[1]!.error!, /failed/)
    const text = JSON.stringify(result)
    for (const forbidden of ['@', 'Jane Doe', HOSTILE.token, 'not a cached account']) assert.equal(text.includes(forbidden), false, forbidden)
    const window = result.accounts[0]!.windows[0]!
    assert.equal(window.remainingPercent, 20)
    assert.equal(window.kind, '5h')
    assert.deepEqual(window.projection, { kind: 'runs-out', at: NOW + 0.75 * HOUR,
      basis: 'average consumption since window start', since: NOW - 3 * HOUR, asOf: NOW })
    assert.equal(window.projection!.at, NOW + burn(lane, NOW)!.etaMs!)
    assert.equal(result.accounts[1]!.windows[0]!.projection, null, 'failed readings cannot forecast')
    assert.deepEqual(result.accounts[0]!.spend, { currency: 'USD', today: 2, last30Days: 30, provenance: 'listPrice' })
    assert.equal(result.accounts[0]!.windows[1]!.kind, 'balance')
    assert.equal(result.accounts[0]!.windows[1]!.remaining, 12)
    assert.equal(result.accounts[0]!.windows[1]!.resetsAt, null)
    const wired = await dispatch({ leadUsageSummary: () => f.workspace.usageSummary(reports) } as unknown as HostContext,
      'lead/usage/summary', {})
    assert.deepEqual(wired, result)
  } finally { await f.done() }
})

test('Lead allowance names an unknown observation time instead of an age since the epoch', async () => {
  const f = await fixture()
  try {
    for (const fetchedAt of [0, NaN, NOW + 1]) {
      const other = report('other@example.com', { fetchedAt })
      const result = await f.workspace.usageSummary([report('dev@example.com', { fetchedAt,
        unverified: { ...other, whose: 'Another sign-in' } })])
      const account = result.accounts[0]!
      assert.equal(account.readAgeMinutes, null)
      assert.equal(account.readAge, 'read time unknown')
      assert.equal(account.stale, true)
      assert.ok(account.windows.every(window => window.projection === null))
      assert.equal(account.unverified?.readAgeMinutes, null)
      assert.equal(account.unverified?.readAge, 'read time unknown')
      assert.equal(account.unverified?.stale, true)
      assert.ok(account.unverified?.windows.every(window => window.projection === null))
    }
  } finally { await f.done() }
})

test('Lead allowance keeps unknown figures unknown and shares the Dashboard lasts-to-reset projection', async () => {
  const f = await fixture()
  try {
    const value = report('dev@example.com', { credits: { remaining: null, unit: 'USD', unlimited: true }, lanes: [
      { id: 'weekly', label: 'Weekly', usedPercent: 20, windowMinutes: 10080, resetsAt: NOW + 84 * HOUR },
      { id: 'monthly', label: 'Monthly', usedPercent: 60, used: 60, limit: 100, unit: 'requests', windowMinutes: 43200, resetsAt: NOW + 240 * HOUR },
      { id: 'unknown', label: 'Unknown', usedPercent: 0, usageKnown: false, windowMinutes: null, resetsAt: null },
    ] })
    const result = await f.workspace.usageSummary([value])
    assert.equal(result.accounts[0]!.windows[0]!.projection?.kind, 'lasts-to-reset')
    assert.equal(result.accounts[0]!.windows[0]!.projection?.at, NOW + 84 * HOUR)
    assert.equal(result.accounts[0]!.windows[1]!.remaining, 40)
    assert.equal(result.accounts[0]!.windows[1]!.kind, 'monthly')
    assert.equal(result.accounts[0]!.windows[2]!.remainingPercent, null)
    assert.equal(result.accounts[0]!.windows[2]!.projection, null)
    assert.equal(result.accounts[0]!.spend, null)
    assert.equal(result.accounts[0]!.windows[3]!.unlimited, true)
  } finally { await f.done() }
})

test('Lead allowance emits only closed error words and preserves ordinary words around short identities', async () => {
  const f = await fixture()
  try {
    const result = await f.workspace.usageSummary([
      report('dev@example.com', { error: { message: 'jane-d at Acme Example Org: token xy failed' } }),
      report('other@example.com', { error: { message: 'jane-d at Acme Example Org', needsSignIn: true } }),
      report('a', { planLabel: 'Standard', fetchedAt: NOW - 1000 }),
    ])
    assert.deepEqual(result.accounts.map(account => account.error), ['reading failed', 'sign-in needed', null])
    assert.equal(result.accounts[2]!.plan, 'Standard')
    assert.equal(result.accounts[2]!.stale, true, 'the Dashboard marks a reading stale at its TTL')
    assert.ok(!JSON.stringify(result).includes('jane-d'))
    assert.ok(!JSON.stringify(result).includes('Acme Example Org'))
  } finally { await f.done() }
})

test('Lead allowance redacts one- and two-character account identities in report labels', async () => {
  const f = await fixture()
  try {
    for (const account of ['a', 'xy']) {
      const result = await f.workspace.usageSummary([report(account, {
        planLabel: `${account} Standard`,
        lanes: [{ id: 'short', label: `Plan for ${account}`, scope: account, windowMinutes: 300, usedPercent: 10, resetsAt: NOW + HOUR }],
      })])
      assert.equal(result.accounts[0]!.plan, '… Standard')
      assert.equal(result.accounts[0]!.windows[0]!.label, 'Plan for … · …')
      assert.equal(result.runtimes[0]!.name, 'Fake Agent')
    }
  } finally { await f.done() }
})

test('Lead summary caps running and attention lists while keeping exact totals and omitted counts', async () => {
  const f = await fixture()
  try {
    for (let n = 0; n < 120; n++) {
      const id = `chat-${n}`
      f.index.upsert(summary(id, { updatedAt: NOW - n }))
      f.live.push({ runtime: agent, id: sessionId(id), running: n < 60, waiting: n >= 60, cost: null })
    }
    const result = await f.workspace.deskSummary({})
    assert.deepEqual(result.totals.chats, { running: 60, needsYou: 60, idle: 0 })
    assert.equal(result.running.length, 20)
    assert.equal(result.runningMore, 40)
    assert.equal(result.needsYou.length, 20)
    assert.equal(result.needsYouMore, 40)
    assert.equal(result.countsPartial, false)
  } finally { await f.done() }
})

test('Lead summary scans stop at the Sessions paging bound and expose partial counts', async () => {
  const f = await fixture()
  try {
    for (let n = 0; n < 2001; n++) f.index.upsert(summary(`chat-${n}`, { updatedAt: NOW - n }))
    f.live.push({ runtime: agent, id: sessionId('chat-2000'), running: true, waiting: false, cost: null })
    const result = await f.workspace.deskSummary({})
    assert.equal(result.sessionsScanned, 2000)
    assert.equal(result.countsPartial, true)
    assert.deepEqual(result.totals.chats, { running: 1, needsYou: 0, idle: 2000 })
    assert.equal(result.runningMore, 1, 'exact live totals include old items outside the scan')
    const usage = await f.workspace.usageSummary([report('dev@example.com')])
    assert.equal(usage.sessionsScanned, 2000)
    assert.equal(usage.countsPartial, true)
    assert.equal(usage.accounts[0]!.runningSessions, 0, 'a partial count is explicitly marked, never presented as exact')
  } finally { await f.done() }
})

test('#2029: a partial scan can omit a visible recent chat behind unknown runtimes', async () => {
  const f = await fixture()
  try {
    for (let n = 0; n < 2000; n++) f.index.upsert(summary(`hidden-${n}`, { runtime: stranger, updatedAt: NOW - n }))
    f.index.upsert(summary('visible', { updatedAt: NOW - 2001 }))
    const result = await f.workspace.deskSummary({})
    assert.equal(result.countsPartial, true)
    assert.equal(result.sessionsScanned, 0)
    assert.equal(result.totals.chats.idle, 1, 'the known-runtime aggregate remains exact')
    assert.deepEqual(result.recent, [], 'recent is drawn from the scanned rows, not all visible chats')
  } finally { await f.done() }
})


for (const [verb, params] of [
  ['rename', { title: 'New title' }], ['archive', { archived: true }], ['pin', { pinned: true }], ['delete', {}],
] as const) test(`phone session ${verb} requires run and rejects unknown ids`, async () => {
  const f = await populated()
  const work = new PhoneWork({ seatName: (runtime: import('@harnessdesk/protocol').RuntimeId) => runtime === agent ? 'Agent' : null,
    isOwn: (runtime: import('@harnessdesk/protocol').RuntimeId, id: import('@harnessdesk/protocol').SessionId, archived = false) => f.index.isOwn(runtime, id, archived) } as never)
  const d = await door(f.workspace, { phoneWork: work, sessionIndex: {
    setPinned: (runtime: ReturnType<typeof runtimeId>, id: ReturnType<typeof sessionId>, pinned: boolean) => f.index.setPinned(runtime, id, pinned),
    setTitle: (runtime: ReturnType<typeof runtimeId>, id: ReturnType<typeof sessionId>, title: string | null) => f.index.setTitle(runtime, id, title),
    setArchived: (runtime: ReturnType<typeof runtimeId>, id: ReturnType<typeof sessionId>, archived: boolean) => f.index.setArchived(runtime, id, archived),
    flush: () => {},
  } as unknown as HostContext['sessionIndex'], registry: { get: () => undefined } as unknown as HostContext['registry'], conversations: { read: at => f.index.conversations.read(at) } as HostContext['conversations'], runtimes: {
    resolve: () => ({ info: { id: agent, capabilities: { deleteHistory: 'erase' }, presentation: { name: 'Agent' } } }),
    ensureStarted: async () => {},
  } as unknown as HostContext['runtimes'], names: { set: async () => {} } as unknown as HostContext['names'], chatNames: { settle: async () => {}, give: async () => {} } as unknown as HostContext['chatNames'],
    archive: { requireReadable: async () => {}, set: async () => {} } as unknown as HostContext['archive'],
    servers: { close: async () => {} } as unknown as HostContext['servers'], sessionWorktrees: {
      remember: async () => {}, prepare: async () => ({}), comeBack: async () => ({}), endingFolder: () => null, cleanup: async () => ({}),
    } as unknown as HostContext['sessionWorktrees'],
    // Archive says what still runs; here nothing is open.
    stillRunning: { of: async () => ({ terminals: [] }) } as unknown as HostContext['stillRunning'],
    // Archive reads the worktree setting; none stored is the default.
    state: { state: { preferences: {} } } as unknown as HostContext['state'] })
  try {
    const reader = await d.pair(['read'])
    const method = `workspace/session/${verb}`
    assert.equal((await reader.request(method, { id: 'fake-agent:done-new', ...params })).error.code, 'tierNotGranted')
    reader.close()
    const runner = await d.pair(['read', 'run'])
    const unknown = await runner.request(method, { id: 'fake-agent:unknown', ...params })
    assert.equal(unknown.ok, false)
    assert.match(unknown.error.message, /not a session/)
    if (verb === 'rename' || verb === 'archive') {
      assert.equal((await runner.request(method, { id: 'fake-agent:done-new', ...params })).ok, true)
      const updated = f.index.get(agent, sessionId('done-new'))!
      if (verb === 'rename') assert.equal(updated.title, 'New title')
      else {
        assert.equal(updated.archived, true)
        assert.equal((await runner.request(method, { id: 'fake-agent:done-new', archived: false })).ok, true)
        assert.equal(f.index.get(agent, sessionId('done-new'))?.archived, false)
      }
    }
    if (verb === 'delete') {
      const refused = await runner.request(method, { id: 'fake-agent:done-new' })
      assert.equal(refused.error.message, 'Agent erases conversations for good, so delete it on the computer.')
    }
    if (verb === 'pin') {
      assert.equal((await runner.request(method, { id: 'fake-agent:done-new', pinned: true })).ok, true)
      assert.equal(f.index.get(agent, sessionId('done-new'))?.pinned, true)
      const list = await runner.request('phone/sessions/list', {})
      assert.equal(list.result.rows.find((row: any) => row.id === 'fake-agent:done-new').pinned, true)
      assert.equal(f.workspace.workSessions({}).items.find(row => row.id === 'fake-agent:done-new')?.pinned, true)
    }
    runner.close()
  } finally { await d.done(); await f.done() }
})

test('phone session lists carry host pins and archive state', async () => {
  const f = await populated()
  try {
    f.index.setPinned(agent, sessionId('archived'), true)
    const row = f.workspace.sessionsList({ state: 'archived' }).rows[0]!
    assert.equal(row.pinned, true)
    assert.equal(row.archived, true)
    assert.deepEqual(f.workspace.workSessions({ archived: true }).items.map(row => [row.pinned, row.archived]), [[true, true]])
  } finally { await f.done() }
})

test('the phone and the Lead both learn which allowance is about to expire unspent, and only then', async () => {
  const f = await fixture()
  try {
    f.ledger = () => ledgerOf([], 0)
    const lane = (usedPercent: number, resetsIn: number) => ({ id: 'session', label: '5-hour', usedPercent, windowMinutes: 300, resetsAt: NOW + resetsIn })
    f.reports = [
      report('john@example.com', { lanes: [lane(30, HOUR)] }),
      report('kim@example.com', { lanes: [lane(30, 3 * HOUR)] }),
      report('lee@example.com', { lanes: [lane(60, HOUR)] }),
      report('max@example.com', { lanes: [lane(30, HOUR)], fetchedAt: NOW - 10 * HOUR }),
    ]
    const rows = (await f.workspace.workUsage())!.runtimes
    assert.deepEqual(rows.map(row => row.useFirst), [true, undefined, undefined, undefined])
    const summary = await f.workspace.usageSummary(f.reports)
    assert.deepEqual(summary.accounts.map(one => one.useFirst), [true, undefined, undefined, undefined])
  } finally { await f.done() }
})

test('a refresh that fails after a good reading keeps the figures and their read time on the phone and for the Lead (#2094)', async () => {
  // The good reading goes through the desk's own usage service, then its refresh fails; what the service keeps is
  // what the phone and the Lead are given.
  let failing = false
  const runtime = {
    info: { id: agent, name: 'fake', capabilities: { metered: true }, presentation: { name: 'Fake Agent' } },
    health: () => ({ state: 'ready' }),
    getRateLimits: async () => {
      if (failing) throw new Error('the provider is down for dev@example.com')
      return { planType: 'Pro', lanes: [{ id: 'weekly', label: 'Weekly', usedPercent: 38, windowMinutes: 10080, resetsAt: NOW + 100 * HOUR }] }
    },
    getAccount: async () => ({ accounts: [], signInMethods: [] }),
  } as unknown as import('@harnessdesk/protocol').AgentRuntime
  let clock = NOW - 25 * 60_000
  const service = new UsageService({ runtimes: () => [runtime], meters: new Map(), onReport: () => undefined, now: () => clock })
  const good = await service.refresh()
  clock = NOW
  failing = true
  const failed = await service.refresh()
  service.dispose()

  const before = await fixture(), after = await fixture()
  try {
    for (const f of [before, after]) f.ledger = () => ledgerOf([], 0)
    before.reports = [...good]
    after.reports = [...failed]
    const goodRow = (await before.workspace.workUsage())!.runtimes[0]!
    const row = (await after.workspace.workUsage())!.runtimes[0]!
    assert.equal(goodRow.left, 0.62)
    assert.equal(goodRow.refreshFailed, undefined)
    assert.equal(row.standing, 'ready', 'not unknown: the last good reading still stands')
    assert.equal(row.status, 'Ready')
    assert.equal(row.left, 0.62, 'the figures survive')
    assert.deepEqual(row.lanes, [{ label: 'Weekly', deciding: true, left: 0.62, resetsAt: NOW + 100 * HOUR }])
    assert.equal(row.readAt, NOW - 25 * 60_000, 'and so does the time they were read')
    assert.equal(row.refreshFailed, true, 'the phone is told the refresh failed')
    assert.equal(row.stale, true)
    assert.ok(row.problem?.startsWith('the provider is down'))
    assert.deepEqual(leaks(row), [])

    const lead = (await after.workspace.usageSummary(failed)).accounts[0]!
    assert.equal(lead.windows[0]!.remainingPercent, 62)
    assert.equal(lead.fetchedAt, NOW - 25 * 60_000)
    assert.equal(lead.readAgeMinutes, 25)
    assert.equal(lead.refreshFailed, true)
    assert.equal(lead.error, 'reading failed')
    const fresh = (await before.workspace.usageSummary(good)).accounts[0]!
    assert.equal(fresh.refreshFailed, undefined)
  } finally { await before.done(); await after.done() }
})

const summaryLabel = (summary: { pacing: { account: string } | null }): string | undefined => summary.pacing?.account

test('the phone and the Lead are told which account to use first, with its reset time and read time (Q15)', async () => {
  const f = await fixture()
  try {
    f.ledger = () => ledgerOf([], 0)
    const weekly = (usedPercent: number, resetsIn: number) => [{ id: 'weekly', label: 'Weekly', usedPercent, windowMinutes: 10080, resetsAt: NOW + resetsIn }]
    f.accounts = [agent, second]
    // The first account has more left, but the second's week refills in 20 hours with 70% unspent.
    f.reports = [
      report('dev@example.com', { lanes: weekly(10, 6 * 24 * HOUR), fetchedAt: NOW - 2 * 60_000, staleAfterMs: HOUR }),
      report('team@acme.dev', { runtime: second, lanes: weekly(30, 20 * HOUR), fetchedAt: NOW - 3 * 60_000, staleAfterMs: HOUR }),
    ]
    const usage = (await f.workspace.workUsage())!
    assert.deepEqual(usage.pacing, { id: usage.runtimes[1]!.id, name: usage.runtimes[1]!.name, label: 'Fake Agent · Pro · account 2', window: 'Weekly', left: 0.7, resetsAt: NOW + 20 * HOUR, readAt: NOW - 3 * 60_000 })
    // #2103: the phone names the account as the Lead does, so two accounts on one agent can be told apart without an address.
    assert.equal(usage.pacing?.label, summaryLabel(await f.workspace.usageSummary(f.reports)))
    assert.equal(usage.runtimes[1]!.useFirst, true)
    assert.deepEqual(leaks(usage.pacing), [])

    const summary = await f.workspace.usageSummary(f.reports)
    const { resetsAtLocal, said, ...pacing } = summary.pacing!
    // The Lead repeats a sentence the desk wrote, so the reason reads the same wherever it is said.
    assert.equal(said, `Use Fake Agent · Pro · account 2 first: its Weekly has 70% left and resets ${resetsAtLocal}, so the rest would go unused.`)
    assert.deepEqual(pacing, {
      account: 'Fake Agent · Pro · account 2', reason: 'use-first', window: 'Weekly', remainingPercent: 70,
      resetsAt: NOW + 20 * HOUR, readAgeMinutes: 3,
    })
    // The desk's clock names its zone, and the time reads with a plain space before AM/PM.
    assert.match(resetsAtLocal, /^[A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d{2} [AP]M [A-Z][A-Za-z0-9+:\-]+$/)
    assert.equal(resetsAtLocal.includes('\u202f'), false)
    assert.deepEqual(summary.accounts.map(one => one.readAgeMinutes), [2, 3])

    // With nothing about to be lost, the phone shows no note, and the Lead still learns which resets soonest.
    const calm = await fixture()
    try {
      calm.ledger = () => ledgerOf([], 0)
      calm.accounts = [agent, second]
      calm.reports = [report('dev@example.com', { lanes: weekly(40, 5 * 24 * HOUR), staleAfterMs: HOUR }), report('team@acme.dev', { runtime: second, lanes: weekly(40, 3 * 24 * HOUR), staleAfterMs: HOUR })]
      assert.equal((await calm.workspace.workUsage())!.pacing, undefined)
      const quiet = await calm.workspace.usageSummary(calm.reports)
      assert.equal(quiet.pacing?.reason, 'resets-soonest')
      assert.equal(quiet.pacing?.account, 'Fake Agent · Pro · account 2')
      // Resetting soonest is only an order to use accounts in: the sentence says so, rather than reading as a note
      // some screen is hiding.
      assert.match(quiet.pacing?.said ?? '', /^Nothing is about to go unused\. Of the accounts with room, Fake Agent · Pro · account 2 resets soonest/)
      // Said to the person as it stands, so it says nothing about screens or notes.
      assert.doesNotMatch(quiet.pacing?.said ?? '', /screen|note|suggest/i)
    } finally { await calm.done() }

    // With one account there is no "first": neither the phone nor the Lead names one, as on the desktop.
    const single = await fixture()
    try {
      single.ledger = () => ledgerOf([], 0)
      single.reports = [report('team@acme.dev', { lanes: weekly(30, 20 * HOUR), fetchedAt: NOW - 60_000, staleAfterMs: HOUR })]
      assert.equal((await single.workspace.workUsage())!.pacing, undefined)
      assert.equal((await single.workspace.usageSummary(single.reports)).pacing, null)
    } finally { await single.done() }
  } finally { await f.done() }
})

test('phone and Lead mark a recent pre-reset observation stale without discarding its figures', async () => {
  const f = await fixture()
  try {
    f.ledger = () => ledgerOf([], 0)
    const expired = { id: 'weekly', label: 'Weekly', usedPercent: 30, windowMinutes: 10080, resetsAt: NOW - 1 }
    const borrowed = { whose: 'CLI sign-in', reached: null, fetchedAt: NOW - 60_000, staleAfterMs: HOUR, lanes: [expired] }
    f.reports = [report('dev@example.com', { lanes: [expired], fetchedAt: NOW - 60_000, staleAfterMs: HOUR, unverified: borrowed })]
    const phone = (await f.workspace.workUsage())!.runtimes[0]!
    const lead = (await f.workspace.usageSummary(f.reports)).accounts[0]!
    assert.equal(phone.stale, true, 'the current phone reading predates its reset')
    assert.equal(phone.unverified?.stale, true, 'the other sign-in predates its reset')
    assert.equal(lead.stale, true, 'the current Lead reading predates its reset')
    assert.equal(lead.unverified?.stale, true, 'the other sign-in predates its reset')
    assert.equal(phone.lanes?.[0]?.left, 0.7, 'the last figures remain visible')
    assert.equal(phone.unverified?.lanes[0]?.left, 0.7)
    assert.equal(lead.windows[0]?.remainingPercent, 70)
    assert.equal(lead.windows[0]?.resetPassed, true)
    assert.equal(phone.refreshFailed, undefined)
    assert.equal(lead.refreshFailed, undefined)
  } finally { await f.done() }
})

for (const surface of ['phone borrowed', 'Lead current', 'Lead borrowed'] as const) test(`${surface} marks a recently read reset-passed window stale`, async () => {
  const f = await fixture()
  try {
    f.ledger = () => ledgerOf([], 0)
    const lane = { id: 'weekly', label: 'Weekly', usedPercent: 30, windowMinutes: 10080, resetsAt: NOW - 1 }
    const borrowed = { whose: 'CLI sign-in', reached: null, fetchedAt: NOW - 60_000, staleAfterMs: HOUR, lanes: [lane] }
    f.reports = [report('dev@example.com', { lanes: [lane], fetchedAt: NOW - 60_000, staleAfterMs: HOUR, unverified: borrowed })]
    const phone = (await f.workspace.workUsage())!.runtimes[0]!, lead = (await f.workspace.usageSummary(f.reports)).accounts[0]!
    const stale = surface === 'phone borrowed' ? phone.unverified?.stale : surface === 'Lead current' ? lead.stale : lead.unverified?.stale
    assert.equal(stale, true)
  } finally { await f.done() }
})

for (const [label, readAt, reset, expected] of [
  ['fresh', NOW - 60_000, NOW + HOUR, false],
  ['expired TTL', NOW - HOUR, NOW + HOUR, true],
  ['unknown time', 0, NOW + HOUR, true],
  ['future time', NOW + 1, NOW + HOUR, true],
] as const) test(`phone and Lead apply the same ${label} reading freshness`, async () => {
  const f = await fixture()
  try {
    f.ledger = () => ledgerOf([], 0)
    const lane = { id: 'weekly', label: 'Weekly', usedPercent: 30, windowMinutes: 10080, resetsAt: reset }
    const borrowed = { whose: 'CLI sign-in', reached: null, fetchedAt: readAt, staleAfterMs: HOUR, lanes: [lane] }
    f.reports = [report('dev@example.com', { lanes: [lane], fetchedAt: readAt, staleAfterMs: HOUR, unverified: borrowed })]
    const phone = (await f.workspace.workUsage())!.runtimes[0]!, lead = (await f.workspace.usageSummary(f.reports)).accounts[0]!
    assert.equal(phone.stale === true, expected)
    assert.equal(phone.unverified?.stale === true, expected)
    assert.equal(lead.stale, expected)
    assert.equal(lead.unverified?.stale, expected)
  } finally { await f.done() }
})

test('another sign-in\'s figures reach the phone apart from the agent\'s own, under whose they are', async () => {
  const f = await fixture()
  try {
    f.ledger = () => ledgerOf([], 0)
    const borrowed = { whose: 'agy CLI sign-in', reached: null, fetchedAt: NOW - 60_000, staleAfterMs: HOUR,
      lanes: [{ id: 'gemini', label: 'Gemini 3 Pro', usedPercent: 25, windowMinutes: 300, resetsAt: NOW + HOUR }, { id: 'ghost', label: 'Unread', usedPercent: 0, windowMinutes: null, resetsAt: null, placeholder: true }] }
    f.reports = [
      report('jane.doe@example.com', { lanes: [], unverified: borrowed } as never),
      report('dev@example.com', { lanes: [], unverified: { ...borrowed, fetchedAt: NOW - 2 * HOUR } } as never),
      report('team@acme.dev'),
    ]
    const rows = (await f.workspace.workUsage())!.runtimes
    assert.deepEqual(rows[0]!.unverified, { whose: 'agy CLI sign-in', readAt: NOW - 60_000, lanes: [{ label: 'Gemini 3 Pro', left: 0.75, resetsAt: NOW + HOUR }] })
    assert.equal(rows[0]!.lanes, undefined, 'the borrowed figures are never the agent\'s own lanes')
    assert.equal(rows[1]!.unverified?.stale, true)
    assert.equal(rows[2]!.unverified, undefined)
    assert.ok(!JSON.stringify(rows).includes('@'), 'no account leaves the desk')
  } finally { await f.done() }
})

test('the Lead reads another sign-in’s figures where the Dashboard draws them, never as no data (#2150)', async () => {
  const f = await fixture()
  try {
    // The agent's own sign-in reports nothing; a separate CLI sign-in has a fresh, full weekly window per model group.
    const borrowed = report('dev@example.com', { plan: null, lanes: [], unverified: {
      whose: 'CLI sign-in', reached: null, fetchedAt: NOW - 60_000, staleAfterMs: 5 * 60_000, lanes: [
        { id: 'gemini:weekly', label: 'Weekly', scope: 'Gemini Models', usedPercent: 0, windowMinutes: 10_080, resetsAt: null },
        { id: 'other:weekly', label: 'Weekly', scope: 'Other models', usedPercent: 25, windowMinutes: 10_080, resetsAt: NOW + 30 * HOUR },
      ] } })
    const [account] = (await f.workspace.usageSummary([borrowed])).accounts
    assert.equal(account!.notReporting, undefined)
    assert.deepEqual(account!.windows, [], 'the agent’s own account is still not claimed to have figures')
    assert.deepEqual(account!.unverified, {
      whose: 'CLI sign-in', readAgeMinutes: 1, readAge: '1m ago', stale: false, windows: [
        { label: 'Weekly · Gemini Models', kind: 'weekly', windowMinutes: 10_080, remainingPercent: 100, remaining: null, unit: null, resetsAt: null, resetsIn: null, reached: false, projection: null },
        { label: 'Weekly · Other models', kind: 'weekly', windowMinutes: 10_080, remainingPercent: 75, remaining: null, unit: null, resetsAt: NOW + 30 * HOUR, resetsIn: '1 d 6 h', reached: false,
          // The Dashboard's own projection, as for the agent's own windows.
          projection: { kind: 'lasts-to-reset', at: NOW + 30 * HOUR, basis: 'average consumption since window start', since: NOW + 30 * HOUR - 10_080 * 60_000, asOf: NOW } },
      ],
    })
  } finally { await f.done() }
})

test('the phone separates verified sign-in and key billing without disclosing account details', async () => {
  const f = await fixture()
  try {
    f.ledger = () => ledgerOf([], 0)
    f.signedIn = true
    f.reports = [report('dev@example.com', { lanes: [], plan: null, billing: { kinds: ['metered'] } })]
    const [row] = (await f.workspace.workUsage())!.runtimes
    assert.equal(row!.signedIn, true)
    assert.equal(row!.status, 'Pay as you go')
    assert.equal(row!.left, undefined)
    assert.equal(row!.resetsAt, undefined)
    assert.ok(!JSON.stringify(row).includes('@'))
    f.signedIn = false
    f.workspace.invalidateUsage()
    assert.equal((await f.workspace.workUsage())!.runtimes[0]?.signedIn, false)
  } finally { await f.done() }
})

test('a ready account without a plan meter is distinguished from a silent account', async () => {
  const f = await fixture()
  try {
    f.ledger = () => ledgerOf([], 0)
    // Spend alone, no window, balance or billing shape: the desktop Plans row says "plan usage unavailable · Not reporting".
    f.reports = [report('dev@example.com', { plan: null, lanes: [], spend: { currency: 'USD', todayCost: 1, windowCost: 4, windowDays: 30, provenance: 'ledger' } } as never)]
    const [row] = (await f.workspace.workUsage())!.runtimes
    assert.deepEqual([row!.status, row!.standing, row!.notReporting], ['Ready, not metered', 'ready', undefined])
    const [account] = (await f.workspace.usageSummary(f.reports)).accounts
    assert.equal(account!.notReporting, true)
    assert.equal(account!.spend?.today, 1, 'what it spent is still said')
  } finally { await f.done() }
})

test('#2174: Lead allowance says each reset and read age in the Dashboard\'s words, and marks a reset already past', async () => {
  const f = await fixture()
  try {
    const result = await f.workspace.usageSummary([report('dev@example.com', { fetchedAt: NOW - 12_251 * 60_000, staleAfterMs: 1000, lanes: [
      { id: 'monthly', label: 'Monthly', usedPercent: 40, windowMinutes: 43200, resetsAt: NOW + 21.14 * 24 * HOUR },
      { id: 'weekly', label: 'Weekly', usedPercent: 10, windowMinutes: 10080, resetsAt: NOW - 37 * HOUR },
      { id: 'session', label: '5-hour', usedPercent: 10, windowMinutes: 300, resetsAt: null },
    ] })])
    const account = result.accounts[0]!
    assert.equal(account.readAge, '8d ago', '12,251 minutes is eight and a half days, said as eight')
    assert.equal(account.readAgeMinutes, 12_251)
    const [monthly, weekly, session] = account.windows
    assert.equal(monthly!.resetsIn, '21 d 3 h', 'the Dashboard\'s countdown, never rounded up to 22 days')
    assert.equal(monthly!.resetPassed, undefined)
    assert.equal(weekly!.resetsIn, null)
    assert.equal(weekly!.resetPassed, true, 'the stored reset is in the past: these figures are from before it')
    assert.equal(session!.resetsIn, null)
    assert.equal(session!.resetPassed, undefined)
  } finally { await f.done() }
})

test('a reading whose window refilled since it was read goes to the phone as when it was read, never as a share left (owner, 2026-12-09)', async () => {
  const read = NOW - 7 * 24 * HOUR
  const runtime = {
    info: { id: agent, name: 'fake', capabilities: { metered: true }, presentation: { name: 'Fake Agent' } },
    health: () => ({ state: 'ready' }),
    getRateLimits: async () => ({ planType: 'Max', fetchedAt: read, staleAfterMs: 120_000,
      lanes: [{ id: 'weekly', label: 'Weekly', usedPercent: 3, windowMinutes: 10080, resetsAt: NOW - 24 * HOUR }] }),
    getAccount: async () => ({ accounts: [], signInMethods: [] }),
  } as unknown as import('@harnessdesk/protocol').AgentRuntime
  const service = new UsageService({ runtimes: () => [runtime], meters: new Map(), onReport: () => undefined, now: () => NOW })
  const reports = await service.refresh()
  service.dispose()
  const f = await fixture()
  try {
    f.ledger = () => ledgerOf([], 0)
    f.reports = [...reports]
    const row = (await f.workspace.workUsage())!.runtimes[0]!
    assert.equal(row.resetSinceRead, true)
    assert.equal(row.standing, 'unknown', 'never Ready on last cycle\'s figures')
    assert.equal(row.left, undefined, 'no 97% left')
    assert.equal(row.used, undefined)
    assert.deepEqual(row.lanes, [{ label: 'Weekly', resetSinceRead: true }])
    assert.equal(row.readAt, read, 'it says when it was read')
    assert.equal(row.stale, true)
    assert.equal(row.refreshFailed, undefined)
    const lead = (await f.workspace.usageSummary(reports)).accounts[0]!
    assert.equal(lead.windows[0]!.remainingPercent, null)
    assert.equal(lead.windows[0]!.resetPassed, true)
  } finally { await f.done() }
})

test('a short window that refilled since the reading goes to the phone as that lane alone, the Weekly keeping its share (review, 2026-12-09)', async () => {
  const read = NOW - 3 * HOUR
  const runtime = {
    info: { id: agent, name: 'fake', capabilities: { metered: true }, presentation: { name: 'Fake Agent' } },
    health: () => ({ state: 'ready' }),
    getRateLimits: async () => ({ planType: 'Max', fetchedAt: read, staleAfterMs: 120_000, lanes: [
      { id: 'session', label: 'Session', usedPercent: 100, windowMinutes: 300, resetsAt: NOW - HOUR },
      { id: 'weekly', label: 'Weekly', usedPercent: 30, windowMinutes: 10080, resetsAt: NOW + 72 * HOUR },
    ] }),
    getAccount: async () => ({ accounts: [], signInMethods: [] }),
  } as unknown as import('@harnessdesk/protocol').AgentRuntime
  const service = new UsageService({ runtimes: () => [runtime], meters: new Map(), onReport: () => undefined, now: () => NOW })
  const reports = await service.refresh()
  service.dispose()
  const f = await fixture()
  try {
    f.ledger = () => ledgerOf([], 0)
    f.reports = [...reports]
    const row = (await f.workspace.workUsage())!.runtimes[0]!
    assert.equal(row.resetSinceRead, undefined, 'the Weekly is still inside its window')
    assert.equal(row.standing, 'ready')
    assert.equal(row.left, 0.7)
    assert.equal(row.used, undefined, 'no old share of the refilled Session for an older phone')
    assert.equal(row.weekUsed, 0.3)
    assert.deepEqual(row.lanes, [{ label: 'Session', resetSinceRead: true }, { label: 'Weekly', deciding: true, left: 0.7, resetsAt: NOW + 72 * HOUR }])
  } finally { await f.done() }
})

// Blind review, round 28: the phone drew "Ready" and "48% left" over "Monthly credits 0% left" and had to invent a
// sentence for why. The desk names the window that decided, marks extra credit as such, and says what an empty one means.
test('an agent that is ready on its plan names the deciding window, and an empty credit cap says it stops nothing', async () => {
  const weekly = { id: 'weekly', label: 'Weekly', usedPercent: 52, windowMinutes: 10080, resetsAt: NOW + 50 * HOUR }
  const credits = { id: 'credits', label: 'Monthly credits', usedPercent: 100, windowMinutes: null, resetsAt: NOW + 500 * HOUR, beyondPlan: true }
  // The workspace keeps a reading for a minute, so each case reads through a desk of its own.
  const read = async (lanes: readonly object[]) => {
    const f = await populated()
    try {
      f.ledger = () => ledgerOf([], 0)
      f.reports = [report('a@example.com', { lanes } as never)]
      return (await f.workspace.workUsage())!.runtimes[0]!
    } finally { await f.done() }
  }
  const ready = await read([weekly, credits])
  assert.deepEqual([ready.standing, ready.window, ready.left], ['ready', 'Weekly', 0.48])
  assert.equal(ready.standingSaid, 'Weekly is the window that limits work now, with 48% left.')
  assert.deepEqual(ready.lanes, [
    { label: 'Weekly', deciding: true, left: 0.48, resetsAt: weekly.resetsAt },
    { label: 'Monthly credits', extra: true, note: 'Extra credit on top of the plan. None is left, which stops nothing while the plan still has room.', left: 0, resetsAt: credits.resetsAt },
  ])
  // Credit with room, the plan still open: it is not what work runs on yet.
  assert.equal((await read([weekly, { ...credits, usedPercent: 10 }])).lanes![1]!.note, 'Extra credit on top of the plan. It is used only after the plan runs out.')
  // The plan spent and the credit empty: the agent is out, and the sentence no longer says nothing stops.
  const out = await read([{ ...weekly, usedPercent: 100 }, credits])
  assert.equal(out.standing, 'out')
  // Both are used up: the hold lasts until the later of them refills, so that one is named.
  assert.equal(out.standingSaid, 'Monthly credits is used up, and work waits until it refills.')
  assert.deepEqual(out.lanes!.map(lane => lane.blocks), [true, true], 'the plan window and the empty credit both hold it')
  assert.deepEqual(ready.lanes!.map(lane => lane.blocks), [undefined, undefined], 'an empty credit cap under a plan with room blocks nothing')
  assert.match(out.lanes![1]!.note!, /the plan is used up too, so work waits/)
  // A window with nothing to explain carries no note, and a cap that is the whole allowance none either.
  assert.deepEqual(Object.keys((await read([weekly])).lanes![0]!).sort(), ['deciding', 'label', 'left', 'resetsAt'])
  assert.equal((await read([credits])).lanes![0]!.note, undefined)
})

/*
 * 12-12 tester finding: a Team whose card its seat released as waiting for a person showed Needs you on its board and
 * on the phone's Team row, yet the Inbox (the bell and phone pushes) did not list it. Ordered by the Team's own edit
 * time, a Team that just began to wait sorted under twenty older waits and was cut: counted, never listed.
 */
test('a Team whose card just began waiting on its person is listed first in the Inbox, with the card\'s own ask', async () => {
  const f = await fixture()
  try {
    const older = Array.from({ length: 20 }, (_, n) => team(`older-${n}`, { activity: 'needs-you', updatedAt: NOW - HOUR - n }))
    const tally = team('line-tally', { updatedAt: NOW - 3 * HOUR, sentence: 'Tally the lines' })
    const cards = [
      { id: 1, title: 'Count the lines', state: 'claimed', updatedAt: NOW - 2 * HOUR },
      { id: 2, title: 'Write the release note', state: 'blocked', blockedBy: 'hand', updatedAt: NOW - 60_000,
        blockedReason: `Need the release note text from the owner in ${HOSTILE.path}.`, blockedByAgent: { runtime: 'fake-agent', sessionId: 'seat-a', forPerson: true } },
    ]
    // The host's own stage for it: the card waiting on the person, while another seat still works (goal-plane.test.ts).
    f.teams = [...older, { ...tally, view: { ...tally.view, activity: 'needs-you', stage: 'you-answer', stageReason: 'needs-you',
      board: { ...tally.view.board, intents: cards } } as unknown as GoalView }]
    const desk = await f.workspace.deskSummary({})
    assert.equal(desk.needsYou[0]?.id, 'line-tally', 'the Team that just began to wait is the newest wait')
    assert.match(desk.needsYou[0]?.detail ?? '', /^Card #2 is waiting for you: Need the release note text from the owner in /)
    assert.equal(desk.needsYou.slice(1).some(item => item.detail !== undefined), false, 'a Team with nothing to say says nothing')
    const row = leadInbox({ window: null, desk, kept: [], now: NOW }).items.find(item => item.id === 'team:line-tally')
    assert.match(row?.detail ?? '', /^Card #2 is waiting for you: /)
    // The phone's own Team row says the same thing.
    const item = (await f.workspace.workItems(100)).find(one => one.id === 'line-tally')
    assert.match(item?.team?.waiting ?? '', /^Card #2 is waiting for you: /)
    assert.deepEqual(leaks({ desk, row, item }), [])
  } finally { await f.done() }
})

test('a team without a run, seats or cards stays idle', async () => {
  const f = await fixture()
  try {
    f.teams = [team('draft', { cards: [], seats: [] })]
    assert.equal((await f.workspace.workItems())[0]?.stage, 'idle')
    assert.equal((await f.workspace.dashboardRead({})).counts.running, 0)
  } finally { await f.done() }
})

test('finished counts follow each time window and exclude cold failures', async () => {
  const f = await fixture()
  try {
    for (const age of [0, 3, 10, 33]) f.index.upsert(summary(String(age), { updatedAt: NOW - age * 24 * HOUR }))
    f.index.upsert(summary('rejected', { updatedAt: NOW }))
    f.db.prepare("INSERT INTO turns(runtime,id,turn_id,seq,payload,fingerprint) VALUES(?,?,?,?,?,'synthetic')").run(agent, 'rejected', 't1', 1, JSON.stringify({ turn: { status: 'failed' } }))
    assert.equal(f.index.lastTurnIssue(agent, sessionId('rejected')), 'failed')
    f.index.upsert(summary('cut', { updatedAt: NOW }))
    f.db.prepare("INSERT INTO turns(runtime,id,turn_id,seq,payload,fingerprint) VALUES(?,?,?,?,?,'synthetic')").run(agent, 'cut', 't1', 1, JSON.stringify({ turn: { status: 'failed', error: { code: 'interrupted' } } }))
    assert.equal(f.index.lastTurnIssue(agent, sessionId('cut')), 'stopped', 'the quit cut it; the agent did not fail (#2701)')
    f.ledger = () => ledgerOf([], 0)
    const report = (await f.workspace.workUsage())!
    assert.equal((await f.workspace.dashboardRead({})).counts.doneToday, 1)
    assert.equal(report.week.finished, 2)
    assert.equal(report.month.finished, 3)
  } finally { await f.done() }
})

test('only unsupported automatic classifications fall back to a phone request', () => {
  const row = summary('subject', { fromPhone: true, title: 'Policy violation', preview: 'Greet the team' })
  assert.equal(phoneSubject(row, false).title, 'Greet the team')
  assert.equal(phoneSubject(row, true), row)
  assert.equal(phoneSubject({ ...row, preview: 'Review a policy violation' }, false).title, row.title)
})

test('Flow consent with no seat or Lead needs attention once, independently of another Team wait', async () => {
  const f = await fixture()
  try {
    f.teams = [team('release', { run: 'running', seats: [] })]
    f.waitingTeams = new Set(['release'])
    const item = (await f.workspace.workItems()).find(row => row.id === 'release')!
    assert.equal(item.phase, 'needsYou')
    assert.equal(item.stage, 'you-answer')
    assert.match(item.team!.waiting!, /Continue on desktop/)
    const consent = [{ id: 'abc', team: 'release', sentence: 'Upload', createdAt: NOW }]
    const read = async () => leadInbox({ window: null, desk: await f.workspace.deskSummary({}), kept: [], now: NOW, consent })
    assert.equal((await f.workspace.deskSummary({})).totals.teams.needsYou, 1)
    assert.equal((await read()).needsYou, 1)
    assert.equal((await read()).items[0]?.kind, 'consent')
    f.teams = [team('release', { activity: 'needs-you' })]
    assert.equal((await read()).needsYou, 2)
    f.teams = Array.from({ length: 23 }, (_, i) => team('team-' + i, { run: 'running', seats: [] }))
    f.waitingTeams = new Set(f.teams.map(t => t.view.goal.id))
    const all = f.teams.map(t => ({ ...consent[0]!, team: t.view.goal.id, id: 'request-' + t.view.goal.id }))
    const summary = await f.workspace.deskSummary({})
    assert.equal(summary.needsYouMore, 3)
    assert.equal(leadInbox({ window: null, desk: summary, kept: [], now: NOW, consent: all }).needsYou, 23)
  } finally { await f.done() }
})

test('only the Inbox dates chats and Teams by their open requests', async () => {
  const f = await fixture()
  try {
    for (const [id, updatedAt, requestAt] of [
      ['older-chat', NOW - HOUR, NOW - 1_000],
      ['newer-chat', NOW - 20_000, NOW - 10_000],
    ] as const) {
      f.index.upsert(summary(id, { updatedAt }))
      f.live.push({ runtime: agent, id: sessionId(id), running: true, waiting: true, asking: true, cost: null, requestAt })
    }
    const seat = { seat: 'reviewer', session: { runtime: agent, id: sessionId('team-seat') }, title: 'Review the importer', role: 'code-reviewer', model: null, holding: true, cost: null, waiting: true, requestAt: NOW - HOUR }
    f.teams = [{ ...team('team-ask', { activity: 'needs-you', updatedAt: NOW - 500 }), members: [
      seat, { ...seat, seat: 'second', requestAt: NOW - 5_000 },
    ] }]
    const desk = await f.workspace.deskSummary({})
    assert.deepEqual(desk.recent.filter(one => one.state === 'needs-you').map(one => [one.id, one.updatedAt]), [
      ['team-ask', NOW - 500], [`${agent}:newer-chat`, NOW - 20_000], [`${agent}:older-chat`, NOW - HOUR],
    ])
    const rows = leadInbox({ window: null, desk, kept: [], now: NOW }).items
    assert.deepEqual(rows.map(one => [one.target, one.at]), [
      [`${agent}:older-chat`, NOW - 1_000], [`${agent}:newer-chat`, NOW - 10_000], ['team-ask', NOW - HOUR],
    ])
  } finally { await f.done() }
})

test('undated waits keep the earlier activity date while a dated Seat request comes and goes', async () => {
  let now = NOW
  const f = await fixture(() => now)
  try {
    const changedAt = NOW - HOUR
    f.index.upsert(summary('paused', { updatedAt: changedAt }))
    f.live = [{ runtime: agent, id: sessionId('paused'), queued: true, queuePaused: true, running: false, waiting: false, cost: null }]
    const base = team('release', { activity: 'needs-you', updatedAt: changedAt })
    const blocker = { id: 1, title: 'Write the release note', state: 'blocked', blockedBy: 'hand', updatedAt: changedAt,
      blockedByAgent: { runtime: agent, sessionId: 'seat', forPerson: true } }
    const blocked = { ...base, view: { ...base.view, board: { ...base.view.board, intents: [blocker] } } as unknown as GoalView }
    f.teams = [blocked]
    const dates = async () => (await f.workspace.deskSummary({})).inboxDates!
    assert.equal((await dates()).get('team:release'), changedAt)
    assert.equal((await dates()).get(`chat:${agent}:paused`), changedAt)

    now += 60_000
    f.teams = [{ ...blocked, members: [{ seat: 'reviewer', session: { runtime: agent, id: sessionId('reviewer') },
      title: 'Review', role: 'reviewer', model: null, holding: true, cost: null, waiting: true, requestAt: now }] }]
    assert.equal((await dates()).get('team:release'), changedAt)
    now += 60_000
    f.teams = [{ ...blocked, view: { ...blocked.view, goal: { ...blocked.view.goal, updatedAt: now } } }]
    assert.equal((await dates()).get('team:release'), changedAt)

    const request = { runtime: agent, id: sessionId('ask'), running: false, waiting: true, cost: null }
    f.index.upsert(summary('ask', { updatedAt: changedAt }))
    f.live = [request]
    assert.equal((await dates()).get(`chat:${agent}:ask`), changedAt)
    f.live = [{ ...request, requestAt: now }]
    assert.equal((await dates()).get(`chat:${agent}:ask`), changedAt, 'a date learned later cannot move a continuing wait forward')
  } finally { await f.done() }
})
