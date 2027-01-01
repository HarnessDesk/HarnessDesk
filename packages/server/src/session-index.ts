import type { DatabaseSync, StatementSync } from 'node:sqlite'

import { sameWorkspaceFolderIdentity, browserProfileStorageName, hasEveryWord, meaningfulWords, sessionIndexCompare, labelLines, sessionBrowserProfile, sessionIndexCursorOf, sessionLabel, type Titled, type HistoryImportState, type HistorySummary, type HostParams, type HostResult, type Page, type RepoInfo, type RuntimeId, type SessionId, type SessionSummary, type WorkspaceFolderBinding, type WorktreeChat } from '@harnessdesk/protocol'
import { otherFolderIdentity, unpackedInto } from './folder-identity.js'
import { arrayOf, isBoolean, isNumber, isString, literalUnion, optional, optionalNullable, shape, revisedQueued, tryParse, userContentValidator, type SessionQueue, type UserContent } from '@harnessdesk/protocol'

import { PICTURE_HELD } from './cut-turn.js'
import { answersKey, dropSessionBody, openSessionDatabase } from './session-database.js'

import { ConversationSegments, type CarriedGrant } from './conversation-segments.js'
import type { AnsweredQuestion } from './phone-thread.js'
import type { TaskStart } from './task-start.js'
import { seedSummaries } from './session-index-seed.js'
import { worktreePathKey, worktreePathWithin } from './path-identity.js'

export interface SessionIndexChange {
  readonly resolveRepos?: boolean
  readonly upserted: readonly SessionSummary[]
  /** `archived` where a row is still kept and it is known: a Team's member and imported history are not listed, and have an archive. */
  readonly removed: readonly { runtime: RuntimeId; id: SessionId; archived?: boolean }[]
}

export interface SessionIndexSeedOptions {
  readonly signal?: AbortSignal
  readonly teamOf?: (runtime: RuntimeId, id: SessionId) => string | null
  readonly archiveCapability?: (runtime: RuntimeId) => boolean | undefined
  readonly titleOf?: (runtime: RuntimeId, id: SessionId) => string | null
}

interface Row {
  simulator?: string | null
  from_phone?: number
  runtime: RuntimeId
  id: SessionId
  origin: 'desk' | 'imported'
  title: string | null
  preview: string | null
  cwd: string
  created_at: number
  updated_at: number
  archived: number | null
  removed_at: number | null
  team_id: string | null
  worktree_path: string | null
  worktree_branch: string | null
  worktree_state: SessionWorktreeRecord['state'] | null
  worktree_work: string | null
  worktree_branch_gone: number | null
  made_for: string | null
  status: string
  git: string | null
  folder_pending: number
  cached_root: string | null
  worktree: number | null
  origin_url: string | null
  exists: number | null
  available_project_folder: string | null
  unbound_alias: number
  folder_path: string | null
  folder_identity: string | null
  /** Set where another folder stands at the saved path: the repository there now, or '' outside one. */
  replaced_root: string | null
  measured_worktree: number | null
  folder_since: string | null
  last_opened_at: number | null
  last_completed_at: number | null
  pinned_order: number | null
  usage: string | null
  /** The main checkout a conversation's own worktree was cut from, when it has one. */
  worktree_root?: string | null
}

export interface TestCheckout {
  readonly hash: string
  readonly subject: string
  readonly source: string
  readonly path: string
  readonly identity: string
}

/**
 * What is known of the work in a worktree: the branch it was made from, the commit it was at with nothing uncommitted when
 * its last turn ended (null while a turn runs, and when that is not known), and whether that branch has that commit.
 */
export interface WorktreeWork { readonly from: string | null; readonly clean: string | null; readonly done: boolean }

export interface SessionWorktreeRecord {
  runtime: RuntimeId; id: SessionId; path: string; branch: string | null; root: string
  state: 'present' | 'removed' | 'kept'
}

interface StorageWorktreeOwner { runtime: RuntimeId; id: SessionId; updatedAt: number | null; pinned: number }
/** Whether somebody gave a chat the title it has (`SessionSummary.named`): the index keeps titles, not whose they are. */
export type NamedBy = (runtime: RuntimeId, id: SessionId, title: string | null, preview: string | null) => boolean
type NameRow = Pick<Row, 'runtime' | 'id' | 'title' | 'preview'>
export type IndexedWorktree = SessionWorktreeRecord & StorageWorktreeOwner & { title: string | null; hidden: boolean }
const windowsPaths = process.platform === 'win32'

interface RepoRow { physical_path: string | null; folder_identity: string | null; repo_root: string | null; worktree: number; origin_url: string | null; exists: number; checked_at: number; identity: string | null; available_project_folder: string | null }
export type CachedSessionRepo = { folder?: WorkspaceFolderBinding; repo: RepoInfo | null; exists: boolean; checkedAt: number; identity?: string; availableProjectFolder?: string }
interface PendingFacts { title?: string | null; archived?: boolean | null; teamId?: string | null }
const pendingKey = (runtime: RuntimeId, id: SessionId): string => `pending:${JSON.stringify([runtime, id])}`
const startCommitKey = (runtime: RuntimeId, id: SessionId): string => `start-commit:${JSON.stringify([runtime, id])}`
const unusedKey = (runtime: RuntimeId, id: SessionId): string => `start-unused:${JSON.stringify([runtime, id])}`
const taskStartKey = (runtime: RuntimeId, id: SessionId): string => `task-start:${JSON.stringify([runtime, id])}`
const placeKey = (runtime: RuntimeId, id: SessionId): string => `worktree-place:${JSON.stringify([runtime, id])}`
/** How many answered questions are kept with a conversation, the newest. */
const ANSWERS_KEPT = 100
/** A conversation that went on without its own worktree: what its window says of that, and what its agent has still to be told. */
export interface WorktreePlace { readonly warning: string | null; readonly tell: string | null }
const removalOriginKey = (runtime: RuntimeId, id: SessionId): string => `removed-origin:${JSON.stringify([runtime, id])}`
export const SESSION_REMOVE_UNDO_MS = 8_000
// Windows spells one folder with either separator and any letter case (#2595, #2601).
const [cwdKey, worktreeKey] = windowsPaths ? ['worktree_path_key(s.cwd)', 'worktree_path_key(s.worktree_path)'] : ['s.cwd', 's.worktree_path']
const worktreeRoot = `CASE WHEN w.root IS NOT NULL AND (${cwdKey}=${worktreeKey} OR
  substr(${cwdKey},1,length(${worktreeKey})+1)=${worktreeKey}||'/') THEN w.root END`
const listingRoot = `COALESCE(r.repo_root,${worktreeRoot},CASE WHEN f.path IS NULL AND raw.cwd IS NULL THEN s.repo_root END)`
// Bound conversations use their own physical measurement. Several conversations can share a former alias.
// A prompt without any other item, plan or diff has no recorded answer.
// A turn the app's quit cut is a stop, not a failure of the agent's.
const LAST_OUTCOME = `CASE WHEN json_valid(t.payload) THEN CASE
  WHEN json_extract(t.payload,'$.turn.status')='failed' AND json_extract(t.payload,'$.turn.error.code')='interrupted' THEN 'interrupted'
  WHEN json_extract(t.payload,'$.turn.status')='completed' AND json_extract(t.payload,'$.turn.plan') IS NULL
    AND json_extract(t.payload,'$.turn.diff') IS NULL AND
    (SELECT MAX(CASE WHEN i.kind='userMessage' THEN 0 ELSE 1 END) FROM items i
     WHERE i.runtime=t.runtime AND i.id=t.id AND i.turn_id=t.turn_id)=0 THEN 'no-reply'
  ELSE json_extract(t.payload,'$.turn.status') END END`

/**
 * A conversation's last activity, which every list of them and the clean-up of unused worktrees go by: the runtime's own
 * time, or the end of the last turn this desk saw finish, whichever is later. A runtime can keep the time a conversation
 * was opened, or a stored time older than its latest turns (#2747); the turn's end is the desk's own record, kept with
 * the row, so it outlasts a restart.
 * `updated_at` itself stays the runtime's, and `get` answers with that: a kept transcript's base is checked against it.
 */
const ACTIVITY = 'MAX(s.updated_at, COALESCE(s.last_completed_at, 0))'
const TOUCHED_SINCE = `s.origin='desk' AND s.removed_at IS NULL AND s.team_id IS NULL AND s.archived=0 AND ${ACTIVITY} >= ?`
export const lastActivity = (summary: Pick<SessionSummary, 'updatedAt' | 'lastCompletedAt'>): number =>
  Math.max(summary.updatedAt, summary.lastCompletedAt ?? 0)

/**
 * The conversation a worktree's path was made for: the first its mark named, whatever has become of its record there,
 * else the oldest still recorded there. A later one, a reader as often as not, never takes the name over.
 */
const CHATS = `SELECT o.runtime,o.id AS sessionId,COALESCE(n.title,o.title) AS title,n.preview,COALESCE(n.created_at,o.updated_at) AS createdAt
  FROM session_worktrees o LEFT JOIN sessions n USING(runtime,id) WHERE`
const MADE_FOR = `${CHATS} o.state<>'removed' AND`
const OLDEST = 'n.created_at IS NULL,n.created_at,o.rowid'
const FIRST_NAMED = `(SELECT json_extract(value,'$[0]') FROM meta WHERE key='worktree-names:'||s.worktree_path)`
const CHAT_OBJECT = `json_object('runtime',m.runtime,'sessionId',m.sessionId,'title',m.title,'preview',m.preview,'createdAt',m.createdAt)`

/** Whether a conversation's folder was there when last measured: 1, 0, or null where it never was. */
const FOLDER_EXISTS = `CASE WHEN f.path IS NULL THEN raw."exists"
    WHEN measured."exists"=0 THEN 0
    WHEN measured.physical_path IS NOT NULL THEN r.cwd IS NOT NULL END`
const FOLDER_JOINS = `LEFT JOIN session_folders f ON f.runtime=s.runtime AND f.id=s.id
  LEFT JOIN repos raw ON raw.cwd=s.cwd
  LEFT JOIN repos measured ON measured.cwd=f.path
  LEFT JOIN repos r ON r.cwd=COALESCE(f.path,s.cwd) AND (f.path IS NULL OR
    (r.physical_path=f.path AND (f.identity IS NULL OR r.folder_identity=f.identity OR same_folder_identity(f.identity,r.folder_identity))))`
/**
 * Whether a phone's open list has a conversation: not one whose folder is gone, unless it is pinned or named in the one
 * parameter, a JSON array of `runtime:session`. Read over `sessions s` with `FOLDER_JOINS`.
 */
const PHONE_LISTED = `((${FOLDER_EXISTS}) IS NOT 0
  OR EXISTS(SELECT 1 FROM session_pins p WHERE p.runtime=s.runtime AND p.id=s.id)
  OR s.runtime||':'||s.id IN (SELECT value FROM json_each(?)))`

const SELECT = `SELECT s.*,
  (SELECT value FROM meta WHERE key='worktree-work:'||${worktreeKey}) AS worktree_work,
  EXISTS(SELECT 1 FROM meta WHERE key='worktree-branch-gone:'||${worktreeKey}) AS worktree_branch_gone,
  COALESCE(
    (SELECT ${CHAT_OBJECT} FROM (${CHATS} o.runtime=json_extract(${FIRST_NAMED},'$[0]') AND o.id=json_extract(${FIRST_NAMED},'$[1]')) m),
    (SELECT ${CHAT_OBJECT} FROM (${MADE_FOR} o.path=s.worktree_path ORDER BY ${OLDEST} LIMIT 1) m)) AS made_for,
  (SELECT json_object('udid',c.udid,'name',c.name,'managed',json(CASE WHEN m.udid IS NULL THEN 'false' ELSE 'true' END),
      'count',(SELECT count(*) FROM simulator_claims n WHERE n.runtime=s.runtime AND n.id=s.id))
    FROM simulator_claims c LEFT JOIN created_simulators m ON m.udid=c.udid
    WHERE c.runtime=s.runtime AND c.id=s.id ORDER BY m.udid IS NULL,c.rowid LIMIT 1) AS simulator,
  EXISTS(SELECT 1 FROM phone_sessions m WHERE m.runtime=s.runtime AND m.id=s.id) AS from_phone, r.repo_root AS cached_root, r.worktree, r.origin_url,
  CASE WHEN f.path IS NULL THEN raw.cwd IS NULL ELSE measured.cwd IS NULL END AS folder_pending,
  ${FOLDER_EXISTS} AS "exists",
  CASE WHEN f.path IS NULL THEN raw.available_project_folder WHEN r."exists" AND f.path<>s.cwd THEN f.path END AS available_project_folder,
  (f.path IS NULL AND (raw.physical_path<>s.cwd OR raw.available_project_folder IS NOT NULL)) AS unbound_alias,
  CASE WHEN f.identity IS NOT NULL AND s.team_id IS NULL AND w.id IS NULL AND measured."exists" AND measured.physical_path=f.path
    AND measured.folder_identity IS NOT NULL AND NOT same_folder_identity(f.identity,measured.folder_identity)
    THEN COALESCE(measured.repo_root,'') END AS replaced_root, measured.worktree AS measured_worktree,
  (SELECT value FROM meta WHERE key='folder-since:'||s.runtime||':'||s.id) AS folder_since,
  f.path AS folder_path, f.identity AS folder_identity, p.position AS pinned_order, w.root AS worktree_root
  FROM sessions s ${FOLDER_JOINS}
  LEFT JOIN session_pins p ON p.runtime=s.runtime AND p.id=s.id
  LEFT JOIN session_worktrees w ON w.runtime=s.runtime AND w.id=s.id`
/** Dollars from the usage the desk stored with a session; null when the agent did not price it or priced it in another currency. */
const storedDollars = (usage: string | null): number | null => {
  if (!usage) return null
  try {
    const cost = (JSON.parse(usage) as { cost?: { amount?: unknown; currency?: unknown } | null }).cost
    return cost && cost.currency === 'USD' && typeof cost.amount === 'number' && Number.isFinite(cost.amount) ? cost.amount : null
  } catch { return null }
}
const worktreeOf = (row: Row, path: string, state: SessionWorktreeRecord['state']): SessionSummary['worktree'] => {
  const madeFor = row.made_for ? JSON.parse(row.made_for) as WorktreeChat : null
  return { path, branch: row.worktree_branch, state,
    ...(row.worktree_branch && row.worktree_branch_gone ? { branchGone: true as const } : {}),
    ...(row.worktree_work && (JSON.parse(row.worktree_work) as WorktreeWork).done ? { done: true as const } : {}),
    ...(madeFor && (madeFor.runtime !== row.runtime || madeFor.sessionId !== row.id) ? { madeFor } : {}) }
}
const eligible = (row: Row): boolean => row.origin === 'desk' && row.removed_at === null && row.team_id === null
const summaryOf = (row: Row): SessionSummary => ({
  ...(row.simulator ? { simulator: JSON.parse(row.simulator) as SessionSummary['simulator'] } : {}),
  ...(row.from_phone ? { fromPhone: true as const } : {}),
  runtime: row.runtime, id: row.id, title: row.title, preview: row.preview, cwd: row.cwd,
  createdAt: row.created_at, updatedAt: row.updated_at, status: JSON.parse(row.status) as SessionSummary['status'],
  ...(row.git ? { git: JSON.parse(row.git) as SessionSummary['git'] } : {}),
  repo: row.unbound_alias ? null : row.cached_root ? { root: row.cached_root, worktree: Boolean(row.worktree), ...(row.origin_url ? { origin: row.origin_url } : {}) }
    // A worktree folder that is gone answers git nothing, but the conversation's
    // own worktree record still names the repository it was cut from, so the
    // row stays under that project rather than one named after the folder.
    : row.worktree_root && row.worktree_path && worktreePathWithin(row.worktree_path, row.cwd)
      ? { root: row.worktree_root, worktree: true }
      // Another folder at the saved path: the conversation stays under the project that is at that path.
      : row.replaced_root ? { root: row.replaced_root, worktree: Boolean(row.measured_worktree) }
      : null,
  ...(row.worktree_path && row.worktree_state ? { worktree: worktreeOf(row, row.worktree_path, row.worktree_state) } : {}),
  ...(row.last_opened_at === null ? {} : { lastOpenedAt: row.last_opened_at }),
  ...(row.last_completed_at === null ? {} : { lastCompletedAt: row.last_completed_at }),
  pinned: row.pinned_order !== null,
  archived: Boolean(row.archived), ...(row.exists === null ? {} : { folderGone: !row.exists }),
  ...(row.replaced_root === null ? {} : { folderReplaced: true }),
  ...(row.folder_since === null ? {} : { folderSince: Number(row.folder_since) }),
  ...(row.folder_path ? { folderBinding: { path: row.folder_path, ...(row.folder_identity ? { identity: row.folder_identity } : {}) } } : row.unbound_alias ? { folderBinding: null } : {}),
  ...(row.available_project_folder ? { availableProjectFolder: row.available_project_folder } : {}),
})

/** Where the phone's next page starts: after this row, by last activity. */
export const phoneCursorOf = (summary: Pick<SessionSummary, 'runtime' | 'id' | 'updatedAt' | 'lastCompletedAt'>, archived: boolean): string =>
  sessionIndexCursorOf({ updatedAt: lastActivity(summary), runtime: summary.runtime, id: summary.id }, archived ? 'only' : 'exclude')

const savedQueue = shape({
  status: literalUnion('paused', 'waiting'),
  reason: optionalNullable(isString),
  unconfirmedSend: optional(isBoolean),
  messages: arrayOf(shape({
    id: isString,
    input: arrayOf(userContentValidator),
    queuedAt: isNumber,
    sendAt: optional(isNumber),
    state: literalUnion('queued'),
    person: isBoolean,
    fixed: optional(isBoolean),
    held: optionalNullable(isString),
    rev: optional(isNumber),
  })),
  held: optional(arrayOf(shape({ id: isString, sender: optional(isString) }))),
})
/** A picture longer than this is written once, beside its queue: a queue is written at each change of it. */
const LARGE_PICTURE = 16_384
const PICTURE_KEY = 'kept:'

/** A reply a paired device sent, and which one: it alone may answer for it after a restart. */
export interface HeldReply { readonly id: string; readonly sender?: string }

/** Where a turn's work was in commits when it was last looked at; `sha` is null where none of it was. */
export interface KeptTurnCommits {
  readonly sha: string | null
  readonly commits?: readonly string[]
  readonly uncommitted?: readonly string[]
  readonly before?: readonly string[]
  /** The HEAD it was read at: it is read again only once HEAD has moved. */
  readonly head: string | null
  /** What the turn's own end said of its commit, for when that commit is back after a switch of branch. */
  readonly said?: { readonly sha: string; readonly uncommitted?: readonly string[]; readonly before?: readonly string[] }
}

/** One turn of a conversation: when it ran by this computer's clock, what was changed before it, and what its commits came to. */
export interface TurnWork {
  readonly turn: string
  readonly began: number
  /** When it and its background work were done; null while they go on. */
  readonly ended: number | null
  /** Files that held changes when it began and were not this conversation's own, from the repository's top. */
  readonly before: readonly string[]
  /** The commit HEAD was on as it began. */
  readonly base: string | null
  /** Null while it has never been looked at. */
  readonly answer: KeptTurnCommits | null
}

/** The local conversation index. Queries never read a transcript or ask an agent or Git. */
export class SessionIndex {
  readonly conversations: ConversationSegments
  readonly #db: DatabaseSync
  #browserProfiles: Map<string, { runtime: RuntimeId; id: SessionId }> | undefined
  readonly #get: StatementSync
  /** What a row says of itself alone. A list asks this of every row it shows, and the whole row costs many times as much. */
  readonly #own: StatementSync
  readonly #write: StatementSync
  readonly #onChange: ((change: SessionIndexChange) => void) | undefined
  readonly #namedBy: NamedBy
  readonly #pending = new Map<string, { runtime: RuntimeId; id: SessionId; summary: SessionSummary | null; archived: boolean | null; resolveRepos: boolean }>()
  #scheduled = false
  #closed = false
  #seeding: Promise<void> | null = null

  constructor(file: string, onChange?: (change: SessionIndexChange) => void, namedBy: NamedBy = () => false) {
    this.#onChange = onChange
    this.#namedBy = namedBy
    this.#db = openSessionDatabase(file)
    this.#db.exec(`CREATE TABLE IF NOT EXISTS paused_replies (
      runtime TEXT NOT NULL, id TEXT NOT NULL, queue TEXT NOT NULL, PRIMARY KEY(runtime,id),
      FOREIGN KEY(runtime,id) REFERENCES sessions(runtime,id) ON DELETE CASCADE)`)
    this.#db.exec(`CREATE TABLE IF NOT EXISTS paused_pictures (
      runtime TEXT NOT NULL, id TEXT NOT NULL, key TEXT NOT NULL, url TEXT NOT NULL, PRIMARY KEY(runtime,id,key),
      FOREIGN KEY(runtime,id) REFERENCES paused_replies(runtime,id) ON DELETE CASCADE)`)
    this.#db.exec(`CREATE TABLE IF NOT EXISTS reverted_turns (
      runtime TEXT NOT NULL, id TEXT NOT NULL, turn TEXT NOT NULL, PRIMARY KEY(runtime,id,turn),
      FOREIGN KEY(runtime,id) REFERENCES sessions(runtime,id) ON DELETE CASCADE)`)
    this.#db.exec(`CREATE TABLE IF NOT EXISTS turn_work (
      runtime TEXT NOT NULL, id TEXT NOT NULL, turn TEXT NOT NULL, began INTEGER NOT NULL, ended INTEGER, before TEXT, answer TEXT,
      PRIMARY KEY(runtime,id,turn), FOREIGN KEY(runtime,id) REFERENCES sessions(runtime,id) ON DELETE CASCADE)`)
    this.#db.exec(`CREATE TABLE IF NOT EXISTS phone_sessions (
      runtime TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY(runtime,id),
      FOREIGN KEY(runtime,id) REFERENCES sessions(runtime,id) ON DELETE CASCADE)`)
    this.#db.exec(`CREATE TABLE IF NOT EXISTS chat_senders (
      runtime TEXT NOT NULL, id TEXT NOT NULL, surface TEXT NOT NULL, PRIMARY KEY(runtime,id),
      FOREIGN KEY(runtime,id) REFERENCES sessions(runtime,id) ON DELETE CASCADE)`)
    this.#db.exec(`CREATE TABLE IF NOT EXISTS server_permissions (
      runtime TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY(runtime,id),
      FOREIGN KEY(runtime,id) REFERENCES sessions(runtime,id) ON DELETE CASCADE);
      CREATE TRIGGER IF NOT EXISTS forget_server_permission AFTER UPDATE OF archived, removed_at ON sessions
        WHEN NEW.archived=1 OR NEW.removed_at IS NOT NULL BEGIN
          DELETE FROM server_permissions WHERE runtime=NEW.runtime AND id=NEW.id;
        END;`)
    this.#db.exec(`CREATE TABLE IF NOT EXISTS created_simulators (udid TEXT PRIMARY KEY COLLATE NOCASE);
      CREATE TABLE IF NOT EXISTS simulator_claims (
      udid TEXT PRIMARY KEY COLLATE NOCASE, runtime TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL,
      FOREIGN KEY(runtime,id) REFERENCES sessions(runtime,id) ON DELETE CASCADE);
      CREATE INDEX IF NOT EXISTS simulator_owner ON simulator_claims(runtime,id);
      CREATE TRIGGER IF NOT EXISTS release_simulators AFTER UPDATE OF archived, removed_at ON sessions
        WHEN NEW.archived=1 OR NEW.removed_at IS NOT NULL BEGIN
          DELETE FROM simulator_claims WHERE runtime=NEW.runtime AND id=NEW.id;
        END;`)
    this.conversations = new ConversationSegments(this.#db, (runtime, id) => this.#notify(runtime, id, false))
    if (windowsPaths) this.#db.function('worktree_path_key', { deterministic: true }, path => worktreePathKey(String(path)))
    this.#db.function('same_folder_identity', { deterministic: true }, (saved, read) =>
      // The rule the check before a reply uses, so the list never calls replaced what a reply is taken by.
      Number(typeof saved === 'string' && typeof read === 'string' && !otherFolderIdentity(saved, read)))
    this.#get = this.#db.prepare(`${SELECT} WHERE s.runtime = ? AND s.id = ?`)
    this.#own = this.#db.prepare('SELECT title,preview,archived,removed_at FROM sessions WHERE runtime = ? AND id = ?')
    this.#write = this.#db.prepare(`INSERT INTO sessions
      (runtime,id,origin,title,preview,cwd,repo_root,created_at,updated_at,archived,team_id,status,git)
      VALUES (?,?,?,?,?,?,(SELECT repo_root FROM repos WHERE cwd = ?),?,?,?,?,?,?)
      ON CONFLICT(runtime,id) DO UPDATE SET title=COALESCE(sessions.title,excluded.title),preview=excluded.preview,
        cwd=excluded.cwd,repo_root=excluded.repo_root,
        created_at=CASE WHEN sessions.created_at>0 AND excluded.created_at>0 THEN MIN(sessions.created_at,excluded.created_at) ELSE MAX(sessions.created_at,excluded.created_at) END,
        updated_at=MAX(sessions.updated_at,excluded.updated_at),
        archived=COALESCE(?,sessions.archived),team_id=CASE WHEN ? THEN excluded.team_id ELSE sessions.team_id END,
        status=excluded.status,git=excluded.git`)
  }

  #transaction<T>(write: () => T): T {
    this.#db.exec('BEGIN IMMEDIATE')
    try { const result = write(); this.#db.exec('COMMIT'); return result }
    catch (error) { this.#takeBack('ROLLBACK'); throw error }
  }

  /** SQLite may have ended the transaction itself, as it does on a full disk. Then this has nothing to undo, and the first error is the one to tell. */
  #takeBack(sql: string): void {
    try { this.#db.exec(sql) } catch { /* Undone already. */ }
  }

  #row(runtime: RuntimeId, id: SessionId): Row | undefined { return this.#get.get(runtime, id) as Row | undefined }

  /** What a chat is called by, as every row of it says. */
  #titled({ runtime, id, title, preview }: NameRow): Titled {
    return { title, preview, ...(this.#namedBy(runtime, id, title, preview) ? { named: true as const } : {}) }
  }
  #nameOf(row: NameRow): string | null { return sessionLabel(this.#titled(row), '') || null }
  /** A row as a list has it: dated by the activity it is ordered by. */
  #listedOf(row: Row): SessionSummary { const summary = this.#summaryOf(row); return { ...summary, updatedAt: lastActivity(summary) } }
  #summaryOf(row: Row): SessionSummary { return this.#namedBy(row.runtime, row.id, row.title, row.preview) ? { ...summaryOf(row), named: true } : summaryOf(row) }
  #withCost(row: Row): { summary: SessionSummary; cost: number | null } { return { summary: this.#summaryOf(row), cost: storedDollars(row.usage) } }

  #facts(runtime: RuntimeId, id: SessionId): PendingFacts {
    const row = this.#db.prepare('SELECT value FROM meta WHERE key=?').get(pendingKey(runtime, id))
    return row ? JSON.parse(String(row.value)) as PendingFacts : {}
  }

  #saveFacts(runtime: RuntimeId, id: SessionId, patch: PendingFacts): void {
    this.#db.prepare('INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
      .run(pendingKey(runtime, id), JSON.stringify({ ...this.#facts(runtime, id), ...patch }))
  }

  #clearFacts(runtime: RuntimeId, id: SessionId): void {
    this.#db.prepare('DELETE FROM meta WHERE key=?').run(pendingKey(runtime, id))
  }

  serversAllowed(runtime: RuntimeId, id: SessionId): boolean {
    return !!this.#db.prepare('SELECT 1 FROM server_permissions WHERE runtime=? AND id=?').get(runtime, id)
  }

  allowServers(runtime: RuntimeId, id: SessionId): boolean {
    this.#db.prepare(`INSERT OR IGNORE INTO server_permissions
      SELECT runtime,id FROM sessions WHERE runtime=? AND id=? AND archived=0 AND removed_at IS NULL`).run(runtime, id)
    return this.serversAllowed(runtime, id)
  }

  // Creation survives the end of a conversation. A reservation alone never proves creation.
  readonly #removingSimulators = new Set<string>()

  #createdSimulator(udid: string): boolean {
    return !!this.#db.prepare('SELECT 1 FROM created_simulators WHERE udid=?').get(udid)
  }

  simulatorStatus(udid: string) {
    return {
      managed: this.#createdSimulator(udid),
      held: !!this.#db.prepare('SELECT 1 FROM simulator_claims WHERE udid=?').get(udid),
    }
  }

  async removeSimulator(udid: string, remove: () => Promise<void>): Promise<void> {
    const key = udid.toUpperCase()
    const { managed, held } = this.simulatorStatus(key)
    if (!managed) throw new Error('Only simulators created by HarnessDesk can be removed here.')
    if (held) throw new Error('This simulator is reserved by a conversation.')
    if (this.#removingSimulators.has(key)) throw new Error('This simulator is already being removed.')
    this.#removingSimulators.add(key)
    try {
      await remove()
      this.#db.prepare('DELETE FROM created_simulators WHERE udid=?').run(key)
    } finally { this.#removingSimulators.delete(key) }
  }

  /** The unique device key arbitrates simultaneous requests, including across a restart. */
  simulators(runtime: RuntimeId, id: SessionId, approve?: (name: string, udid: string, signal?: AbortSignal) => Promise<boolean>) {
    const owner = (udid: string) => this.#db.prepare('SELECT runtime,id FROM simulator_claims WHERE udid=?').get(udid) as
      { runtime: RuntimeId; id: SessionId } | undefined
    const taken = (udid: string) => {
      const other = owner(udid)
      return !!other && (other.runtime !== runtime || other.id !== id)
    }
    const hold = (device: { udid: string; name: string }, prior?: ReturnType<typeof owner>) => {
      this.#transaction(() => {
        const row = this.#row(runtime, id)
        if (!row || row.archived || row.removed_at !== null) throw new Error('This conversation has closed.')
        if (this.#removingSimulators.has(device.udid.toUpperCase())) throw new Error('This simulator is being removed.')
        if (prior && !this.#db.prepare('DELETE FROM simulator_claims WHERE udid=? AND runtime=? AND id=?')
          .run(device.udid, prior.runtime, prior.id).changes) throw new Error('The simulator reservation changed. Try again.')
        if (taken(device.udid)) throw new Error('This simulator is held by another conversation.')
        this.#db.prepare('INSERT OR IGNORE INTO simulator_claims VALUES (?,?,?,?)').run(device.udid, runtime, id, device.name)
      })
      if (prior) this.#notify(prior.runtime, prior.id, false)
      this.#notify(runtime, id, false)
    }
    return {
      created: (udid: string) => this.#createdSimulator(udid),
      recordCreated: (udid: string) => {
        this.#db.prepare('INSERT OR IGNORE INTO created_simulators VALUES (?)').run(udid)
      },
      held: () => this.#db.prepare('SELECT udid FROM simulator_claims WHERE runtime=? AND id=? ORDER BY rowid').all(runtime, id).map(r => String(r.udid)),
      taken, hold,
      release: (udid: string) => {
        this.#db.prepare('DELETE FROM simulator_claims WHERE runtime=? AND id=? AND udid=?').run(runtime, id, udid)
        this.#notify(runtime, id, false)
      },
      request: async (device: { udid: string; name: string }, signal?: AbortSignal) => {
        const prior = owner(device.udid)
        if (!prior || !await approve?.(device.name, device.udid, signal)) throw new Error('This simulator is held by another conversation. Choose a different device.')
        signal?.throwIfAborted()
        hold(device, prior)
      },
    }
  }

  markPhone(runtime: RuntimeId, id: SessionId): void {
    this.#db.prepare('INSERT OR IGNORE INTO phone_sessions(runtime,id) VALUES (?,?)').run(runtime, id)
    this.#notify(runtime, id, false)
  }

  /** Last admitted message from the person. Older chats have no known sender. */
  chatSender(runtime: RuntimeId, id: SessionId): 'phone' | 'desktop' | null {
    const row = this.#db.prepare('SELECT surface FROM chat_senders WHERE runtime=? AND id=?').get(runtime, id)
    return row?.surface === 'phone' || row?.surface === 'desktop' ? row.surface : null
  }

  noteChatSender(runtime: RuntimeId, id: SessionId, surface: 'phone' | 'desktop'): void {
    this.#db.prepare(`INSERT INTO chat_senders(runtime,id,surface)
      SELECT runtime,id,? FROM sessions WHERE runtime=? AND id=?
      ON CONFLICT(runtime,id) DO UPDATE SET surface=excluded.surface`).run(surface, runtime, id)
  }

  #notify(runtime: RuntimeId, id: SessionId, resolveRepos = true): void {
    if (this.#closed) return
    const row = this.#row(runtime, id)
    if (row) this.#browserProfiles?.set(browserProfileStorageName(sessionBrowserProfile(runtime, id)), { runtime, id })
    if (!this.#onChange) return
    this.#pending.set(JSON.stringify([runtime, id]), { runtime, id, resolveRepos, archived: this.#archivedOf(row), summary: row && eligible(row) && row.archived !== null ? this.#listedOf(row) : null })
    if (this.#scheduled) return
    this.#scheduled = true
    queueMicrotask(() => {
      this.#scheduled = false
      if (this.#closed) return
      const changes = [...this.#pending.values()]
      this.#pending.clear()
      this.#onChange?.({ resolveRepos: changes.some(change => change.resolveRepos), upserted: changes.flatMap((change) => change.summary ? [change.summary] : []),
        removed: changes.filter((change) => !change.summary).map(({ runtime, id, archived }) => ({ runtime, id, ...(archived === null ? {} : { archived }) })) })
    })
  }

  upsert(summary: SessionSummary, options: { origin?: 'desk' | 'imported'; archived?: boolean | null; teamId?: string | null } = {}): void {
    if (this.isRemoved(summary.runtime, summary.id)) return
    this.#transaction(() => {
      // A deferred metadata observation can predate activity already recorded
      // by another writer. It must not make a conversation older for cleanup.
      const facts = this.#facts(summary.runtime, summary.id)
      const archived = options.archived === undefined ? facts.archived : options.archived
      const teamId = options.teamId === undefined ? facts.teamId : options.teamId
      if (facts.title !== undefined) this.#db.prepare('UPDATE sessions SET title=? WHERE runtime=? AND id=? AND removed_at IS NULL')
        .run(facts.title, summary.runtime, summary.id)
      this.#write.run(summary.runtime, summary.id, options.origin ?? 'desk', facts.title === undefined ? summary.title ?? null : facts.title,
        summary.preview ?? null, summary.cwd, summary.cwd, summary.createdAt, summary.updatedAt,
        archived === null ? null : Number(archived ?? summary.archived ?? false), teamId ?? null, JSON.stringify(summary.status),
        summary.git ? JSON.stringify(summary.git) : null,
        archived == null ? null : Number(archived), Number(teamId !== undefined))
      this.#clearFacts(summary.runtime, summary.id)
    })
    this.#notify(summary.runtime, summary.id)
  }

  /** Create/fork and the first new turn are the only adoption seams. */
  promote(runtime: RuntimeId, id: SessionId): void {
    const result = this.#db.prepare("UPDATE sessions SET origin='desk',body=CASE WHEN body='cached' THEN 'full' ELSE body END WHERE runtime=? AND id=? AND origin='imported' AND removed_at IS NULL").run(runtime, id)
    if (result.changes) this.#notify(runtime, id)
  }

  isImported(runtime: RuntimeId, id: SessionId): boolean {
    return this.#row(runtime, id)?.origin === 'imported'
  }

  /**
   * Where the desk keeps a conversation of its own, also one it removed, whose row says `imported` until it is opened again.
   * One only in the agent's list is the agent's to place.
   */
  deskFolder(runtime: RuntimeId, id: SessionId): string | undefined {
    const row = this.#row(runtime, id)
    const origin = row?.removed_at == null ? row?.origin : this.#removedFrom(runtime, id)
    return origin === 'imported' ? undefined : row?.cwd || undefined
  }

  /** What a removed row was before it was removed. */
  #removedFrom(runtime: RuntimeId, id: SessionId): string {
    return String(this.#db.prepare('SELECT value FROM meta WHERE key=?').get(removalOriginKey(runtime, id))?.value ?? 'desk')
  }

  /** One ordered pin list shared by every window and paired phone. */
  pins(): string[] {
    return (this.#db.prepare('SELECT runtime,id FROM session_pins ORDER BY position').all() as { runtime: string; id: string }[])
      .map(row => `${row.runtime}:${row.id}`)
  }

  #pinPlan(): { version: 1; ceiling: number; pending: [RuntimeId, SessionId, number][] } | null {
    const value = this.#db.prepare("SELECT value FROM meta WHERE key='session-pins:plan:v1'").get()?.value
    if (value === undefined) return null
    const plan = JSON.parse(String(value)) as { version: number; ceiling: number; pending: [RuntimeId, SessionId, number][] }
    if (plan.version !== 1 || !Number.isSafeInteger(plan.ceiling) || !Array.isArray(plan.pending) ||
      !plan.pending.every(item => Array.isArray(item) && item.length === 3 && typeof item[0] === 'string' && typeof item[1] === 'string' && Number.isSafeInteger(item[2]))) {
      throw new Error('Invalid session pin migration plan')
    }
    return plan as { version: 1; ceiling: number; pending: [RuntimeId, SessionId, number][] }
  }

  #writePinPlan(plan: { version: 1; ceiling: number; pending: [RuntimeId, SessionId, number][] }): void {
    this.#db.prepare("INSERT INTO meta(key,value) VALUES('session-pins:plan:v1',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify(plan))
  }

  // Called under the caller's transaction, including imported-session removal.
  #setPinned(runtime: RuntimeId, id: SessionId, pinned: boolean): void {
    const plan = this.#pinPlan()
    if (plan) {
      plan.pending = plan.pending.filter(item => item[0] !== runtime || item[1] !== id)
      this.#writePinPlan(plan)
    }
    if (pinned) this.#db.prepare(`INSERT OR IGNORE INTO session_pins(runtime,id,position)
      VALUES(?,?,(SELECT MAX(COALESCE(MAX(position),-1),?)+1 FROM session_pins))`).run(runtime, id, plan?.ceiling ?? -1)
    else this.#db.prepare('DELETE FROM session_pins WHERE runtime=? AND id=?').run(runtime, id)
    this.#notify(runtime, id, false)
  }

  setPinned(runtime: RuntimeId, id: SessionId, pinned: boolean): void {
    this.#transaction(() => this.#setPinned(runtime, id, pinned))
  }

  /** Persist the first pass and its reserved positions together. Once a plan
   * exists it is authoritative, even if the window replaced the preference. */
  migratePins(keys: readonly string[], final = true): string[] {
    return this.#transaction(() => {
      if (this.#db.prepare("SELECT 1 FROM meta WHERE key='session-pins:migrated'").get()) return []
      let plan = this.#pinPlan()
      if (!plan) {
        let ceiling = Number(this.#db.prepare('SELECT COALESCE(MAX(position),-1) AS maximum FROM session_pins').get()!.maximum)
        const pending: [RuntimeId, SessionId, number][] = []
        const seen = new Set<string>()
        for (const key of keys) {
          const at = key.includes('\u0000') ? key.indexOf('\u0000') : key.indexOf(':')
          if (at <= 0 || at === key.length - 1) continue
          const runtime = key.slice(0, at) as RuntimeId, id = key.slice(at + 1) as SessionId
          const identity = JSON.stringify([runtime, id])
          if (seen.has(identity)) continue
          seen.add(identity)
          const position = ++ceiling
          if (this.#row(runtime, id) && !this.isRemoved(runtime, id)) {
            this.#db.prepare('INSERT OR IGNORE INTO session_pins(runtime,id,position) VALUES(?,?,?)').run(runtime, id, position)
            this.#notify(runtime, id, false)
          } else pending.push([runtime, id, position])
        }
        plan = { version: 1, ceiling, pending }
        if (!final) this.#writePinPlan(plan)
      } else {
        const pending: [RuntimeId, SessionId, number][] = []
        for (const [runtime, id, position] of plan.pending) {
          if (this.#row(runtime, id) && !this.isRemoved(runtime, id)) {
            this.#db.prepare('INSERT OR IGNORE INTO session_pins(runtime,id,position) VALUES(?,?,?)').run(runtime, id, position)
            this.#notify(runtime, id, false)
          } else pending.push([runtime, id, position])
        }
        plan.pending = pending
        if (!final) this.#writePinPlan(plan)
      }
      if (final) {
        this.#db.prepare("INSERT INTO meta(key,value) VALUES('session-pins:migrated','1')").run()
        this.#db.prepare("DELETE FROM meta WHERE key='session-pins:plan:v1'").run()
      }
      return plan.pending.map(([runtime, id]) => `${runtime}\u0000${id}`)
    })
  }

  opened(runtime: RuntimeId, id: SessionId): void {
    this.#db.prepare('UPDATE sessions SET last_opened_at=MAX(?,COALESCE(last_completed_at,0)) WHERE runtime=? AND id=?').run(Date.now(), runtime, id)
    this.#notify(runtime, id, false)
  }

  /**
   * Keeps the "New" mark of a conversation the person has seen: the open time goes just below the last finished turn,
   * so the usual unread test holds again and the next open clears it as always. A conversation that has finished no
   * turn has nothing to be new about, and one already unread is left as it is.
   */
  markUnread(runtime: RuntimeId, id: SessionId): void {
    const row = this.#row(runtime, id)
    if (!row || this.isRemoved(runtime, id)) throw new Error('That conversation was not found.')
    if (row.last_completed_at === null) throw new Error('This conversation has no finished turn to mark as new.')
    if (row.last_completed_at > (row.last_opened_at ?? 0)) return
    this.#db.prepare('UPDATE sessions SET last_opened_at=? WHERE runtime=? AND id=?').run(row.last_completed_at - 1, runtime, id)
    this.#notify(runtime, id, false)
  }

  /** Observation order uses the host clock, never a provider's rounded timestamp. Replay of the same turn is inert. */
  completed(runtime: RuntimeId, id: SessionId, at: number, turn: string): void {
    const result = this.#db.prepare(`UPDATE sessions SET last_completed_at=MAX(?,COALESCE(last_opened_at,0)+1),last_completed_turn=?
      WHERE runtime=? AND id=? AND last_completed_turn IS NOT ?`).run(at, turn, runtime, id, turn)
    if (result.changes) this.#notify(runtime, id, false)
  }

  /** Something else of a conversation is new since it was opened: what was asked for ahead of its turn's end is done. */
  news(runtime: RuntimeId, id: SessionId, at: number): void {
    const result = this.#db.prepare('UPDATE sessions SET last_completed_at=MAX(?,COALESCE(last_opened_at,0)+1) WHERE runtime=? AND id=?').run(at, runtime, id)
    if (result.changes) this.#notify(runtime, id, false)
  }

  /**
   * Whether any of the person's own conversations has finished a turn: the rows `list` would show, unarchived and
   * archived, but with no runtime filter, so a runtime since unregistered still counts (#2553).
   */
  worked(): boolean {
    return this.#db.prepare(`SELECT 1 AS worked FROM sessions WHERE origin='desk' AND removed_at IS NULL
      AND (archived = 1 OR team_id IS NULL) AND last_completed_at IS NOT NULL LIMIT 1`).get() !== undefined
  }

  list(options: HostParams<'session/index'> = {}): HostResult<'session/index'> {
    const pageSize = Math.min(500, Math.max(1, Math.floor(options.pageSize ?? 50)))
    const archived = options.archived === 'only' ? 1 : 0
    const params: (string | number)[] = [archived || Number(options.includeTeamSeats === true), archived]
    let after = ''
    if (options.cursor) {
      let cursor: unknown
      try { cursor = JSON.parse(Buffer.from(options.cursor, 'base64url').toString('utf8')) }
      catch { throw new Error('Invalid session index cursor') }
      if (!Array.isArray(cursor) || cursor.length !== 4 || !Number.isFinite(cursor[0]) || typeof cursor[1] !== 'string' ||
        typeof cursor[2] !== 'string' || cursor[3] !== archived) throw new Error('Invalid session index cursor')
      after = ` AND (${ACTIVITY} < ? OR (${ACTIVITY} = ? AND (s.runtime > ? OR (s.runtime = ? AND s.id > ?))))`
      params.push(cursor[0] as number, cursor[0] as number, cursor[1], cursor[1], cursor[2])
    }
    if (options.runtimes !== undefined) {
      if (options.runtimes.length === 0) return { data: [], nextCursor: null }
      after += ` AND s.runtime IN (${options.runtimes.map(() => '?').join(',')})`
      params.push(...options.runtimes)
    }
    const rows = this.#db.prepare(`${SELECT} WHERE s.origin='desk' AND s.removed_at IS NULL AND (? = 1 OR s.team_id IS NULL)
      AND s.archived = ?${after} ORDER BY ${ACTIVITY} DESC,s.runtime,s.id LIMIT ?`).all(...params, pageSize + 1) as unknown as Row[]
    const data = rows.slice(0, pageSize)
    const last = data.at(-1)
    return {
      data: data.map(row => ({
        ...this.#listedOf(row),
        ...(options.includeTeamSeats && row.team_id ? { teamId: row.team_id } : {}),
        ...(options.includeTeamSeats && (row.folder_path || row.cwd) && row.folder_pending ? { folderPending: true } : {}),
      })),
      nextCursor: rows.length > pageSize && last
        ? sessionIndexCursorOf(this.#listedOf(last), options.archived) : null,
    }
  }

  /**
   * The conversations `list` would page whose name matches, however far down they are: an exact name first, then one
   * that begins with the words, one that holds them, and one with each of them somewhere; newest first within each.
   * A later part of a conversation that changed agents goes by its first part's name, as its row does.
   * With `includeTeamSeats` a Team's conversations are named too, up to `limit` of their own, so they take no other's place.
   */
  named(query: string, runtimes: readonly RuntimeId[], limit: number, includeTeamSeats = false): { data: SessionSummary[]; complete: boolean } {
    const needle = query.trim().toLocaleLowerCase()
    if (!needle || !runtimes.length) return { data: [], complete: true }
    const words = meaningfulWords(needle)
    const rows = this.#db.prepare(`SELECT s.runtime, s.id, ${ACTIVITY} AS activity, s.team_id,
        COALESCE(r.runtime,s.runtime) AS named_runtime, COALESCE(r.id,s.id) AS named_id,
        CASE WHEN r.id IS NULL THEN s.title ELSE r.title END AS title,
        CASE WHEN r.id IS NULL THEN s.preview ELSE r.preview END AS preview
      FROM sessions s
      LEFT JOIN conversation_segments m ON m.runtime=s.runtime AND m.id=s.id
      LEFT JOIN conversation_segments o ON o.conversation_id=m.conversation_id AND o.position=0
      LEFT JOIN sessions r ON r.runtime=o.runtime AND r.id=o.id
      WHERE s.origin='desk' AND s.removed_at IS NULL AND (? = 1 OR s.team_id IS NULL) AND s.archived=0
        AND s.runtime IN (${runtimes.map(() => '?').join(',')})`).iterate(Number(includeTeamSeats), ...runtimes) as Iterable<NameRow & Pick<Row, 'team_id'> & { activity: number } & { named_runtime: RuntimeId; named_id: SessionId }>
    const found: { rank: number; runtime: RuntimeId; id: SessionId; updatedAt: number; seat: boolean }[] = []
    for (const row of rows) {
      // A short name leaves words of the first message out, so the whole line is searched beside it.
      const rank = Math.min(Infinity, ...labelLines(this.#titled({ ...row, runtime: row.named_runtime, id: row.named_id })).map(line => line.toLocaleLowerCase()).map(text =>
        text === needle ? 0 : text.startsWith(needle) ? 1 : text.includes(needle) ? 2 : words.length > 1 && hasEveryWord(text, words) ? 3 : Infinity))
      if (rank !== Infinity) found.push({ rank, runtime: row.runtime, id: row.id, updatedAt: row.activity, seat: row.team_id !== null })
    }
    found.sort((a, b) => a.rank - b.rank || sessionIndexCompare(a, b))
    // One query for the rows that go back, then in the order found above: a query each costs twenty times that.
    let loose = limit, seats = limit
    const first = found.filter(one => one.seat ? seats-- > 0 : loose-- > 0)
    const read = new Map((this.#db.prepare(`${SELECT} WHERE (s.runtime,s.id) IN
        (SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]') FROM json_each(?))`)
      .all(JSON.stringify(first.map(one => [one.runtime, one.id]))) as unknown as Row[]).map(row => [JSON.stringify([row.runtime, row.id]), row]))
    return { data: first.flatMap(one => { const row = read.get(JSON.stringify([one.runtime, one.id])); return row ? [{ ...this.#listedOf(row), ...(row.team_id ? { teamId: row.team_id } : {}) }] : [] }),
      complete: first.length === found.length }
  }

  /**
   * The phone's list: the person's own conversations (never a Team's seats), by last activity, newest first, each with
   * the dollars the desk stored for it. Same cursor shape as `list`, with the last activity in place of `updated_at`;
   * the archived flag is part of it so a cursor never crosses lists. The open list leaves out a chat whose folder is
   * gone (`PHONE_LISTED`, with `keep`) before the page is cut, so a page is short only when nothing more is listed.
   */
  phoneList(options: { archived: boolean; cursor?: string; pageSize: number; keep?: readonly string[] }): { rows: { summary: SessionSummary; cost: number | null }[]; nextCursor: string | null } {
    const flag = options.archived ? 1 : 0
    const params: (string | number)[] = [flag]
    let after = ''
    if (options.cursor) {
      let cursor: unknown
      try { cursor = JSON.parse(Buffer.from(options.cursor, 'base64url').toString('utf8')) }
      catch { throw new Error('Invalid session index cursor') }
      if (!Array.isArray(cursor) || cursor.length !== 4 || !Number.isFinite(cursor[0]) || typeof cursor[1] !== 'string' ||
        typeof cursor[2] !== 'string' || cursor[3] !== flag) throw new Error('Invalid session index cursor')
      after = ` AND (${ACTIVITY} < ? OR (${ACTIVITY} = ? AND (s.runtime > ? OR (s.runtime = ? AND s.id > ?))))`
      params.push(cursor[0] as number, cursor[0] as number, cursor[1], cursor[1], cursor[2])
    }
    const pageSize = Math.min(200, Math.max(1, Math.floor(options.pageSize)))
    // The page is chosen first, then joined to what a row shows, so that join runs for one page rather than for every
    // conversation the order has to sort. The open list reads folders while choosing: what it leaves out takes no place.
    let joins = ''
    if (!options.archived) {
      joins = FOLDER_JOINS
      after += ` AND ${PHONE_LISTED}`
      params.push(JSON.stringify(options.keep ?? []))
    }
    const rows = this.#db.prepare(`WITH page AS (SELECT s.runtime, s.id, ${ACTIVITY} AS activity FROM sessions s ${joins}
      WHERE s.origin='desk' AND s.removed_at IS NULL AND s.team_id IS NULL AND s.archived = ?${after}
      ORDER BY activity DESC, s.runtime, s.id LIMIT ?)
      ${SELECT} JOIN page ON page.runtime=s.runtime AND page.id=s.id ORDER BY page.activity DESC, s.runtime, s.id`).all(...params, pageSize + 1) as unknown as Row[]
    const data = rows.slice(0, pageSize).map(row => this.#withCost(row))
    const last = data.at(-1)?.summary
    return {
      rows: data,
      nextCursor: rows.length > pageSize && last ? phoneCursorOf(last, options.archived) : null,
    }
  }

  /**
   * How many of the person's own conversations are open and how many archived; a Team's seats count in neither. The
   * open ones are those `phoneList` lists, by the same `keep`.
   */
  phoneCounts(keep: readonly string[] = []): { active: number; archived: number; byRuntime: readonly { runtime: RuntimeId; active: number; archived: number }[] } {
    const rows = this.#db.prepare(`SELECT s.runtime, s.archived, COUNT(*) AS n FROM sessions s ${FOLDER_JOINS}
      WHERE s.origin='desk' AND s.removed_at IS NULL AND s.team_id IS NULL AND (s.archived IS NOT 0 OR ${PHONE_LISTED})
      GROUP BY s.runtime, s.archived`).all(JSON.stringify(keep)) as unknown as { runtime: string; archived: number | null; n: number }[]
    const byRuntime = new Map<string, { runtime: RuntimeId; active: number; archived: number }>()
    for (const row of rows) {
      const one = byRuntime.get(row.runtime) ?? { runtime: row.runtime as RuntimeId, active: 0, archived: 0 }
      if (row.archived === 0) one.active += row.n; else if (row.archived === 1) one.archived += row.n
      byRuntime.set(row.runtime, one)
    }
    const all = [...byRuntime.values()]
    return { active: all.reduce((sum, one) => sum + one.active, 0), archived: all.reduce((sum, one) => sum + one.archived, 0), byRuntime: all }
  }

  /** The folders of the open chats a phone's list may leave out, to measure again: one put back brings its chats back. */
  phoneGoneFolders(): readonly string[] {
    const rows = this.#db.prepare(`SELECT DISTINCT s.cwd, f.path FROM sessions s ${FOLDER_JOINS}
      WHERE s.origin='desk' AND s.removed_at IS NULL AND s.team_id IS NULL AND s.archived=0 AND (${FOLDER_EXISTS}) IS 0`)
      .all() as unknown as { cwd: string; path: string | null }[]
    return [...new Set(rows.flatMap(row => row.path === null ? [row.cwd] : [row.cwd, row.path]))]
  }

  /** How many of the person's own open conversations were touched since a time. */
  touchedSince(since: number): number {
    return (this.#db.prepare(`SELECT COUNT(*) AS n FROM sessions s WHERE ${TOUCHED_SINCE}`).get(since) as unknown as { n: number }).n
  }

  /** Whether this conversation is included in touchedSince. */
  isTouchedSince(runtime: RuntimeId, id: SessionId, since: number): boolean {
    return this.#db.prepare(`SELECT 1 FROM sessions s WHERE ${TOUCHED_SINCE} AND s.runtime=? AND s.id=?`).get(since, runtime, id) !== undefined
  }

  /** Read only the terminal state for a cold conversation, without loading its transcript. */
  lastTurnIssue(runtime: RuntimeId, id: SessionId): 'failed' | 'no-reply' | 'stopped' | undefined {
    const row = this.#db.prepare(`SELECT ${LAST_OUTCOME} AS status
      FROM turns t WHERE runtime=? AND id=? ORDER BY seq DESC LIMIT 1`).get(runtime, id)
    if (row?.status === 'interrupted') return 'stopped'
    return row?.status === 'failed' || row?.status === 'no-reply' ? row.status : undefined
  }

  /** Cold own conversations that stopped or failed in the window. */
  coldStoppedSince(since: number, live: readonly { readonly runtime: RuntimeId; readonly id: SessionId }[]): number {
    const excluded = JSON.stringify(live.map(one => [one.runtime, one.id]))
    const row = this.#db.prepare(`SELECT COUNT(*) AS n FROM sessions s
      WHERE ${TOUCHED_SINCE}
      AND NOT EXISTS (SELECT 1 FROM json_each(?) x WHERE json_extract(x.value,'$[0]')=s.runtime AND json_extract(x.value,'$[1]')=s.id)
      AND (SELECT ${LAST_OUTCOME} FROM turns t WHERE t.runtime=s.runtime AND t.id=s.id ORDER BY t.seq DESC LIMIT 1) IN ('interrupted','failed','no-reply')`).get(since, excluded) as unknown as { n: number }
    return row.n
  }

  /** Whether this is one of the person's own conversations; archives are admitted only for explicit reads. */
  /** Read only timing fields. A dashboard refresh should not hydrate conversation bodies. */
  recentTurnTimes(runtime: RuntimeId, id: SessionId) {
    try {
      return this.#db.prepare("SELECT json_extract(payload,'$.turn.startedAt') AS startedAt, json_extract(payload,'$.turn.completedAt') AS completedAt, json_extract(payload,'$.turn.durationMs') AS durationMs, json_extract(payload,'$.turn.status') AS status FROM turns WHERE runtime=? AND id=? ORDER BY seq DESC LIMIT 64")
        .all(runtime, id) as unknown as { startedAt: number | null; completedAt: number | null; durationMs: number | null; status: string }[]
    } catch { return [] }
  }

  activeSeat(runtime: RuntimeId, id: SessionId): string | null {
    const row = this.#row(runtime, id)
    return row && row.origin === 'desk' && row.removed_at === null && !row.archived ? row.team_id : null
  }

  isOwn(runtime: RuntimeId, id: SessionId, includeArchived = false): boolean {
    return this.#db.prepare(`SELECT 1 AS own FROM sessions WHERE runtime=? AND id=? AND origin='desk' AND removed_at IS NULL AND team_id IS NULL
      AND (archived=0 OR (?=1 AND archived=1))`).get(runtime, id, includeArchived ? 1 : 0) !== undefined
  }

  /** Dollars the desk stored for one conversation (a Team's seat included); null when it priced none. */
  storedCost(runtime: RuntimeId, id: SessionId): number | null {
    const row = this.#db.prepare('SELECT usage FROM sessions WHERE runtime=? AND id=?').get(runtime, id) as { usage: string | null } | undefined
    return storedDollars(row?.usage ?? null)
  }

  /** The costliest of the person's own conversations touched since a time, by the lifetime dollars stored for them. */
  costliestSince(since: number, limit: number): { summary: SessionSummary; cost: number }[] {
    const rows = this.#db.prepare(`${SELECT} WHERE s.origin='desk' AND s.removed_at IS NULL AND s.team_id IS NULL AND ${ACTIVITY} >= ?
      AND json_extract(s.usage,'$.cost.currency') = 'USD' AND json_extract(s.usage,'$.cost.amount') > 0
      ORDER BY json_extract(s.usage,'$.cost.amount') DESC LIMIT ?`).all(since, Math.max(1, Math.floor(limit))) as unknown as Row[]
    return rows.flatMap(row => { const cost = storedDollars(row.usage); return cost === null ? [] : [{ summary: this.#summaryOf(row), cost }] })
  }

  /** One page, one transaction. Desk metadata/body and removal tombstones win. */
  importPage(rows: readonly SessionSummary[], archivedOf: (row: SessionSummary) => boolean | null): void {
    const changed: { runtime: RuntimeId; id: SessionId }[] = []
    this.#transaction(() => {
      const write = this.#db.prepare(`INSERT INTO sessions(runtime,id,origin,title,cwd,repo_root,created_at,updated_at,archived)
        VALUES(?,?,'imported',?,?,(SELECT repo_root FROM repos WHERE cwd=?),?,?,?)
        ON CONFLICT(runtime,id) DO UPDATE SET
          title=COALESCE(sessions.title,excluded.title),
          cwd=CASE WHEN sessions.origin='imported' THEN excluded.cwd ELSE sessions.cwd END,
          repo_root=CASE WHEN sessions.origin='imported' THEN excluded.repo_root ELSE sessions.repo_root END,
          created_at=CASE WHEN sessions.origin='imported' THEN excluded.created_at ELSE sessions.created_at END,
          updated_at=CASE WHEN sessions.origin='imported' THEN excluded.updated_at ELSE sessions.updated_at END,
          archived=COALESCE(excluded.archived,sessions.archived) WHERE sessions.removed_at IS NULL`)
      for (const row of rows) {
        const previous = this.#row(row.runtime, row.id)
        if (this.isRemoved(row.runtime, row.id)) continue
        const { archived: pendingArchive, title: pendingTitle, ...pending } = this.#facts(row.runtime, row.id)
        // A null observation is stale. Keep an action on an existing row or
        // the pending mark for a conversation this page has not inserted yet.
        const observed = archivedOf(row) ?? previous?.archived ?? pendingArchive ?? null
        const archived = observed === null ? null : Number(observed)
        write.run(row.runtime, row.id, pendingTitle === undefined ? row.title ?? null : pendingTitle,
          row.cwd, row.cwd, row.createdAt, row.updatedAt, archived)
        if (pendingTitle !== undefined) this.#db.prepare('UPDATE sessions SET title=? WHERE runtime=? AND id=?')
          .run(pendingTitle, row.runtime, row.id)
        // The row now owns the name and archive state; leave Team facts for upsert.
        if (pendingArchive !== undefined || pendingTitle !== undefined) {
          this.#clearFacts(row.runtime, row.id)
          if (Object.keys(pending).length) this.#saveFacts(row.runtime, row.id, pending)
        }
        if (previous?.origin === 'desk' && previous.archived !== archived) changed.push(row)
      }
    })
    for (const row of changed) this.#notify(row.runtime, row.id, false)
  }

  importedCount(runtime: RuntimeId): number {
    return Number(this.#db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE runtime=? AND origin='imported' AND removed_at IS NULL").get(runtime)?.n)
  }

  importStatus(runtime: RuntimeId): HistoryImportState | null {
    const row = this.#db.prepare('SELECT * FROM imports WHERE runtime=?').get(runtime)
    return row ? { state: row.state as HistoryImportState['state'], count: Number(row.count),
      importedAt: row.imported_at == null ? null : Number(row.imported_at), lastScanAt: Number(row.last_scan_at),
      ...(row.error == null ? {} : { error: String(row.error) }) } : null
  }

  saveImport(runtime: RuntimeId, value: HistoryImportState): void {
    this.#db.prepare(`INSERT INTO imports(runtime,imported_at,count,last_scan_at,state,error) VALUES(?,?,?,?,?,?)
      ON CONFLICT(runtime) DO UPDATE SET imported_at=excluded.imported_at,count=excluded.count,
        last_scan_at=excluded.last_scan_at,state=excluded.state,error=excluded.error`)
      .run(runtime, value.importedAt, value.count, value.lastScanAt, value.state, value.error ?? null)
  }

  interruptImports(): void {
    this.#db.prepare("UPDATE imports SET state='cancelled' WHERE state='running'").run()
  }

  removeImported(runtime: RuntimeId): readonly { runtime: RuntimeId; id: SessionId }[] {
    return this.#transaction(() => {
      const rows = this.#db.prepare("SELECT runtime,id FROM sessions WHERE runtime=? AND origin='imported' AND removed_at IS NULL").all(runtime) as unknown as { runtime: RuntimeId; id: SessionId }[]
      for (const row of rows) {
        this.#setPinned(row.runtime, row.id, false)
        dropSessionBody(this.#db, row.runtime, row.id)
        this.#db.prepare('DELETE FROM sessions WHERE runtime=? AND id=?').run(row.runtime, row.id)
        this.#clearFacts(row.runtime, row.id)
        this.forgetStartCommit(row.runtime, row.id)
        this.setWorktreePlace(row.runtime, row.id, null)
        this.#forgetAnswers(row.runtime, row.id)
      }
      this.#db.prepare('DELETE FROM imports WHERE runtime=?').run(runtime)
      return rows
    })
  }

  history(options: HostParams<'history/list'> = {}): Page<HistorySummary> {
    const params: (string | number)[] = []
    let where = "s.origin='imported'"
    if (!options.includeHidden) where += ' AND s.removed_at IS NULL'
    if (options.runtimes !== undefined) {
      if (!options.runtimes.length) return { data: [], nextCursor: null }
      where += ` AND s.runtime IN (${options.runtimes.map(() => '?').join(',')})`
      params.push(...options.runtimes)
    }
    if (options.repoRoot !== undefined) { where += ` AND ${listingRoot}=? AND NOT (f.path IS NULL AND raw.physical_path IS NOT NULL AND raw.physical_path<>s.cwd)`; params.push(options.repoRoot) }
    if (options.query) {
      where += " AND COALESCE(NULLIF(s.title,''),s.preview) LIKE ? ESCAPE '\\'"
      params.push(`%${options.query.replace(/[\\%_]/g, '\\$&')}%`)
    }
    if (options.cursor) {
      let cursor: unknown
      try { cursor = JSON.parse(Buffer.from(options.cursor, 'base64url').toString('utf8')) }
      catch { throw new Error('Invalid history cursor') }
      if (!Array.isArray(cursor) || cursor.length !== 4 || !Number.isFinite(cursor[0]) || typeof cursor[1] !== 'string' ||
        typeof cursor[2] !== 'string' || cursor[3] !== Boolean(options.includeHidden)) throw new Error('Invalid history cursor')
      where += ' AND (s.updated_at < ? OR (s.updated_at = ? AND (s.runtime > ? OR (s.runtime = ? AND s.id > ?))))'
      params.push(cursor[0] as number, cursor[0] as number, cursor[1], cursor[1], cursor[2])
    }
    const size = Math.min(500, Math.max(1, Math.floor(options.pageSize ?? 50)))
    const rows = this.#db.prepare(`${SELECT} WHERE ${where} ORDER BY s.updated_at DESC,s.runtime,s.id LIMIT ?`).all(...params, size + 1) as unknown as Row[]
    const data = rows.slice(0, size), last = data.at(-1)
    return { data: data.map(row => ({ ...this.#summaryOf(row), hidden: row.removed_at !== null })), nextCursor: rows.length > size && last
      ? Buffer.from(JSON.stringify([last.updated_at, last.runtime, last.id, Boolean(options.includeHidden)])).toString('base64url') : null }
  }

  /** Only an explicit create/fork may admit a newly minted reuse of a deleted id. */
  admitCreated(runtime: RuntimeId, id: SessionId): void {
    this.#db.prepare('DELETE FROM meta WHERE key=?').run(`deleted:${JSON.stringify([runtime, id])}`)
  }

  isRemoved(runtime: RuntimeId, id: SessionId): boolean {
    return this.#row(runtime, id)?.removed_at != null || this.isDeleted(runtime, id)
  }

  /** Confirmed agent deletion, independent of reversible local removal. */
  isDeleted(runtime: RuntimeId, id: SessionId): boolean {
    return !!this.#db.prepare('SELECT 1 FROM meta WHERE key=?').get(`deleted:${JSON.stringify([runtime, id])}`)
  }

  /** A successful explicit open admits a removed row even after Undo expires. */
  admitReopened(runtime: RuntimeId, id: SessionId): boolean {
    if (this.#row(runtime, id)?.removed_at == null) return false
    this.#transaction(() => {
      this.#db.prepare("UPDATE sessions SET origin='desk',removed_at=NULL WHERE runtime=? AND id=? AND removed_at IS NOT NULL").run(runtime, id)
      this.#db.prepare('DELETE FROM meta WHERE key=?').run(removalOriginKey(runtime, id))
    })
    return true
  }

  remove(runtime: RuntimeId, id: SessionId): number {
    const row = this.#row(runtime, id)
    if (row?.removed_at != null) return row.removed_at + SESSION_REMOVE_UNDO_MS
    const at = Date.now()
    this.#transaction(() => {
      this.#db.prepare('INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT DO NOTHING')
        .run(removalOriginKey(runtime, id), row?.origin ?? 'desk')
      // A tombstone also covers a file the background seed has not reached yet.
      this.#db.prepare(`INSERT INTO sessions(runtime,id,origin,cwd,created_at,updated_at,removed_at)
        VALUES (?,?,'imported','',0,0,?) ON CONFLICT(runtime,id) DO UPDATE SET origin='imported',removed_at=excluded.removed_at`).run(runtime, id, at)
      this.#clearFacts(runtime, id)
    })
    this.#notify(runtime, id)
    return at + SESSION_REMOVE_UNDO_MS
  }

  /** A stopped start took this chat back before anything was said in it: no removal counts it as having been anywhere. */
  takeBackUnused(runtime: RuntimeId, id: SessionId): void {
    this.#db.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES (?,'')").run(unusedKey(runtime, id))
  }

  private takenBackUnused(runtime: RuntimeId, id: SessionId): boolean {
    return this.#db.prepare('SELECT 1 FROM meta WHERE key=?').get(unusedKey(runtime, id)) !== undefined
  }

  undoRemove(runtime: RuntimeId, id: SessionId): void {
    const row = this.#row(runtime, id)
    if (!row || row.removed_at === null) return
    if (Date.now() >= row.removed_at + SESSION_REMOVE_UNDO_MS) throw new Error('The Undo window has ended.')
    this.#transaction(() => {
      this.#db.prepare('UPDATE sessions SET origin=?,removed_at=NULL WHERE runtime=? AND id=?').run(this.#removedFrom(runtime, id), runtime, id)
      this.#db.prepare('DELETE FROM meta WHERE key=?').run(removalOriginKey(runtime, id))
      this.#db.prepare('DELETE FROM meta WHERE key=?').run(unusedKey(runtime, id))
    })
    this.#notify(runtime, id)
  }

  /**
   * The body writer deleted the row and body in one transaction. Says which helpers were left a row of their own by what the
   * conversation held (`ConversationSegments.forget`).
   */
  deleted(runtime: RuntimeId, id: SessionId, carry: readonly CarriedGrant[] = []): CarriedGrant['at'][] {
    this.#db.prepare('DELETE FROM simulator_claims WHERE runtime=? AND id=?').run(runtime, id)
    this.setPinned(runtime, id, false)
    this.forgetStartCommit(runtime, id)
    this.#db.prepare('DELETE FROM meta WHERE key=?').run(unusedKey(runtime, id))
    this.setWorktreePlace(runtime, id, null)
    this.#forgetAnswers(runtime, id)
    this.#db.prepare('DELETE FROM brief_runs WHERE runtime=? AND id=?').run(runtime, id)
    // What limited the conversation, and the helpers it started, are gone with it: a removal keeps them, as it can be undone.
    return this.conversations.forget(runtime, id, carry)
  }

  /** IDs the desk knew before asking an adapter to allocate a new conversation, including hidden history. */
  knownIds(runtime: RuntimeId): Set<SessionId> {
    return new Set(this.#db.prepare('SELECT id FROM sessions WHERE runtime=?').all(runtime).map(row => row.id as SessionId))
  }

  /** The opening of a row that has neither a title nor an opening; any other row is left as it is. */
  fillOpening(runtime: RuntimeId, id: SessionId, opening: string): void {
    const result = this.#db.prepare('UPDATE sessions SET preview=? WHERE runtime=? AND id=? AND title IS NULL AND preview IS NULL AND removed_at IS NULL')
      .run(opening, runtime, id)
    if (result.changes) this.#notify(runtime, id, false)
  }

  setTitle(runtime: RuntimeId, id: SessionId, title: string | null): void {
    this.#transaction(() => {
      if (!this.#row(runtime, id)) this.#saveFacts(runtime, id, { title })
      else this.#db.prepare('UPDATE sessions SET title=? WHERE runtime=? AND id=? AND removed_at IS NULL').run(title, runtime, id)
    })
    this.#notify(runtime, id)
    const line = this.conversations.read({ runtime, sessionId: id })
    if (line?.segments[0]?.runtime === runtime && line.segments[0].sessionId === id)
      for (const segment of line.segments.slice(1)) this.#notify(segment.runtime, segment.sessionId, false)
    // Those that came to its worktree later name the worktree by it.
    const own = this.worktree(runtime, id)
    if (own) for (const other of this.worktreesAt(own.path)) if (other.id !== id || other.runtime !== runtime) this.#notify(other.runtime, other.id, false)
  }

  setArchived(runtime: RuntimeId, id: SessionId, archived: boolean, resolveRepos = true): void {
    this.#transaction(() => {
      if (!this.#row(runtime, id)) this.#saveFacts(runtime, id, { archived })
      else this.#db.prepare('UPDATE sessions SET archived=? WHERE runtime=? AND id=? AND removed_at IS NULL').run(Number(archived), runtime, id)
    })
    this.#notify(runtime, id, resolveRepos)
  }

  #archivedOf(row: Pick<Row, 'archived' | 'removed_at'> | undefined): boolean | null {
    return row && row.removed_at === null && row.archived !== null ? Boolean(row.archived) : null
  }

  /** Null where the index keeps no such conversation, or its agent has not said yet. */
  archived(runtime: RuntimeId, id: SessionId): boolean | null {
    return this.#archivedOf(this.#own.get(runtime, id) as Pick<Row, 'archived' | 'removed_at'> | undefined)
  }

  /** Only an already indexed, retained conversation can receive authority facts. */
  confirmArchived(runtime: RuntimeId, id: SessionId, archived: boolean): void {
    const row = this.#row(runtime, id)
    if (!row || row.removed_at !== null || row.archived === Number(archived)) return
    this.setArchived(runtime, id, archived, false)
  }

  unresolvedArchive(runtime: RuntimeId): readonly SessionId[] {
    return (this.#db.prepare('SELECT id FROM sessions WHERE runtime=? AND archived IS NULL AND removed_at IS NULL').all(runtime) as { id: SessionId }[]).map(row => row.id)
  }

  archiveError(runtime: RuntimeId, error: string): void {
    this.#db.prepare('INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
      .run(`archive-error:${runtime}`, error)
  }

  clearArchiveError(runtime: RuntimeId): void {
    this.#db.prepare('DELETE FROM meta WHERE key=?').run(`archive-error:${runtime}`)
  }

  setTeam(runtime: RuntimeId, id: SessionId, teamId: string | null): void {
    this.#transaction(() => {
      if (!this.#row(runtime, id)) this.#saveFacts(runtime, id, { teamId })
      else this.#db.prepare('UPDATE sessions SET team_id=? WHERE runtime=? AND id=? AND removed_at IS NULL').run(teamId, runtime, id)
    })
    this.#notify(runtime, id)
  }

  /** Lazy reverse lookup for a restored hashed browser partition. Membership is checked on every read. */
  browserProfileOwner(storageName: string): { runtime: RuntimeId; id: SessionId } | null {
    if (!this.#browserProfiles) {
      const rows = this.#db.prepare('SELECT runtime,id FROM sessions').all() as unknown as { runtime: RuntimeId; id: SessionId }[]
      this.#browserProfiles = new Map(rows.map(({ runtime, id }) => [browserProfileStorageName(sessionBrowserProfile(runtime, id)), { runtime, id }]))
    }
    const owner = this.#browserProfiles.get(storageName)
    return owner && this.get(owner.runtime, owner.id) && !this.isRemoved(owner.runtime, owner.id) ? owner : null
  }

  get(runtime: RuntimeId, id: SessionId): SessionSummary | null {
    const row = this.#row(runtime, id)
    return row ? this.#summaryOf(row) : null
  }

  /** The name saved with a conversation, or null where it has none or is not kept here. */
  title(runtime: RuntimeId, id: SessionId): string | null {
    return (this.#own.get(runtime, id) as Pick<Row, 'title'> | undefined)?.title ?? null
  }

  /** That name with whether somebody gave it, or null where the conversation has none or is not kept here. */
  titled(runtime: RuntimeId, id: SessionId): Titled | null {
    const row = this.#own.get(runtime, id) as Pick<Row, 'title' | 'preview'> | undefined
    return row?.title == null ? null : this.#titled({ runtime, id, title: row.title, preview: row.preview })
  }

  /** What the list calls a conversation: its title, or its first message. Null when it has neither. */
  called(runtime: RuntimeId, id: SessionId): string | null {
    const row = this.#row(runtime, id)
    return row ? this.#nameOf(row) : null
  }

  /** A turn has begun. False when it was known already: the first word of its start is the one kept. */
  turnBegan(runtime: RuntimeId, id: SessionId, turn: string, began: number): boolean {
    return this.#db.prepare('INSERT INTO turn_work(runtime,id,turn,began) VALUES(?,?,?,?) ON CONFLICT DO NOTHING')
      .run(runtime, id, turn, began).changes > 0
  }

  setTurnBefore(runtime: RuntimeId, id: SessionId, turn: string, files: readonly string[], base: string | null): void {
    this.#db.prepare('UPDATE turn_work SET before=? WHERE runtime=? AND id=? AND turn=?').run(JSON.stringify({ base, files }), runtime, id, turn)
  }

  turnEnded(runtime: RuntimeId, id: SessionId, turn: string, ended: number): void {
    this.#db.prepare('UPDATE turn_work SET ended=? WHERE runtime=? AND id=? AND turn=?').run(ended, runtime, id, turn)
  }

  /** A turn from before the desk kept any has no row yet: it gets one, with the times the chat itself has for it. */
  keepTurnCommits(runtime: RuntimeId, id: SessionId, turn: string, answer: KeptTurnCommits,
    times: { readonly startedAt?: number | null; readonly completedAt?: number | null } = {}): void {
    const { startedAt = null, completedAt = null } = times
    this.#db.prepare(`INSERT INTO turn_work(runtime,id,turn,began,ended,answer) VALUES(?,?,?,?,?,?)
      ON CONFLICT(runtime,id,turn) DO UPDATE SET answer=excluded.answer`)
      .run(runtime, id, turn, startedAt ?? 0, startedAt === null ? null : completedAt, JSON.stringify(answer))
  }

  /** What each turn that was looked at came to, and nothing else of it. */
  turnAnswers(runtime: RuntimeId, id: SessionId): ReadonlyMap<string, KeptTurnCommits> {
    const rows = this.#db.prepare('SELECT turn,answer FROM turn_work WHERE runtime=? AND id=? AND answer IS NOT NULL').all(runtime, id)
    return new Map(rows.map((row) => [String(row.turn), JSON.parse(String(row.answer)) as KeptTurnCommits]))
  }

  /** What is kept of a conversation's turns, or of one of them. */
  turnWork(runtime: RuntimeId, id: SessionId, turn?: string): readonly TurnWork[] {
    const rows = this.#db.prepare(`SELECT turn,began,ended,before,answer FROM turn_work WHERE runtime=? AND id=?${turn === undefined ? '' : ' AND turn=?'}`)
      .all(runtime, id, ...turn === undefined ? [] : [turn])
    return rows.map((row) => {
      const read = row.before === null ? {} : JSON.parse(String(row.before)) as { base?: string | null; files?: string[] }
      return {
        turn: String(row.turn),
        began: Number(row.began),
        ended: row.ended === null ? null : Number(row.ended),
        before: read.files ?? [],
        base: read.base ?? null,
        answer: row.answer === null ? null : JSON.parse(String(row.answer)) as KeptTurnCommits,
      }
    })
  }

  turnReverted(runtime: RuntimeId, id: SessionId, turn: string): boolean {
    return this.#db.prepare('SELECT 1 FROM reverted_turns WHERE runtime=? AND id=? AND turn=?').get(runtime, id, turn) !== undefined
  }

  setTurnReverted(runtime: RuntimeId, id: SessionId, turn: string, reverted: boolean): void {
    const sql = reverted
      ? 'INSERT INTO reverted_turns(runtime,id,turn) VALUES(?,?,?) ON CONFLICT DO NOTHING'
      : 'DELETE FROM reverted_turns WHERE runtime=? AND id=? AND turn=?'
    this.#db.prepare(sql).run(runtime, id, turn)
  }

  /** Several writes as one: one wait for the file, and all of them or none. */
  together<T>(write: () => T): T { return this.#transaction(write) }

  /**
   * Keep a person's waiting replies with their conversation (the host's `#saveReplies` says which). `held` names those a
   * device sent. A version that kept only held queues leaves one that waits alone: it reads no row but a `paused` one.
   */
  saveReplies(runtime: RuntimeId, id: SessionId, queue: SessionQueue, held: readonly HeldReply[] = []): void {
    if (queue.messages.length === 0) {
      this.#db.prepare('DELETE FROM paused_replies WHERE runtime=? AND id=?').run(runtime, id)
      return
    }
    // `rev` counts every change of a message, so a picture under its key never changes.
    const pictures = new Map<string, string>()
    const messages = queue.messages.map(message => ({ ...message, input: message.input.map((part, at) => {
      if (part.type !== 'image' || part.url.length <= LARGE_PICTURE) return part
      const key = `${PICTURE_KEY}${message.id}:${message.rev ?? 0}:${at}`
      pictures.set(key, part.url)
      return { ...part, url: key }
    }) }))
    const kept = { ...queue, messages, ...(held.length > 0 ? { held } : {}) }
    // A savepoint, because a quit writes every queue in one transaction (`together`). Alone it is the transaction itself.
    const alone = !this.#db.isTransaction
    this.#db.exec('SAVEPOINT replies')
    try {
      this.#db.prepare(`INSERT INTO paused_replies(runtime,id,queue) VALUES(?,?,?)
        ON CONFLICT(runtime,id) DO UPDATE SET queue=excluded.queue`)
        // Under a name of its own: a version that knows no pictures beside a queue reads none here, and leaves it alone.
        .run(runtime, id, JSON.stringify(pictures.size > 0 ? { withPictures: kept } : kept))
      const known = this.#db.prepare('SELECT key FROM paused_pictures WHERE runtime=? AND id=?').all(runtime, id).map(row => String(row['key']))
      for (const key of known) if (!pictures.delete(key)) this.#db.prepare('DELETE FROM paused_pictures WHERE runtime=? AND id=? AND key=?').run(runtime, id, key)
      for (const [key, url] of pictures) this.#db.prepare('INSERT INTO paused_pictures(runtime,id,key,url) VALUES(?,?,?,?)').run(runtime, id, key, url)
      this.#db.exec('RELEASE replies')
    } catch (error) {
      this.#takeBack(alone ? 'ROLLBACK' : 'ROLLBACK TO replies; RELEASE replies')
      throw error
    }
  }

  /**
   * A kept queue with its pictures in their places again. A message whose picture is gone comes back without it, held, and
   * the queue with it: only the person can say whether what is left is still worth sending.
   */
  #withPictures(runtime: RuntimeId, id: SessionId, stored: unknown): unknown {
    const kept = (stored as { readonly withPictures?: SessionQueue } | null)?.withPictures
    if (!kept) return stored
    const urls = new Map(this.#db.prepare('SELECT key,url FROM paused_pictures WHERE runtime=? AND id=?').all(runtime, id)
      .map(row => [String(row['key']), String(row['url'])]))
    let lost = false
    const messages = kept.messages.map(message => {
      const input = message.input.flatMap((part): UserContent[] => {
        if (part.type !== 'image' || !part.url.startsWith(PICTURE_KEY)) return [part]
        const url = urls.get(part.url)
        return url === undefined ? [] : [{ ...part, url }]
      })
      if (input.length === message.input.length) return { ...message, input }
      lost = true
      // Changed, so under a new number: the pictures that are left stand in other places, and a press for the whole is late.
      return revisedQueued({ ...message, input, held: PICTURE_HELD })
    })
    return { ...kept, messages, ...(lost && !kept.unconfirmedSend ? { status: 'paused', reason: PICTURE_HELD } : {}) }
  }

  /** What is kept, for a start to put back. A conversation that was removed took its replies with it. */
  savedReplies(): { runtime: RuntimeId; id: SessionId; queue: SessionQueue; held: readonly HeldReply[] }[] {
    try {
      this.#db.exec(`DELETE FROM paused_replies WHERE EXISTS(SELECT 1 FROM sessions s
        WHERE s.runtime=paused_replies.runtime AND s.id=paused_replies.id AND s.removed_at IS NOT NULL)`)
    } catch { /* Not read below either way; the next start takes them away. */ }
    const rows = this.#db.prepare(`SELECT p.runtime,p.id,p.queue FROM paused_replies p
      JOIN sessions s ON s.runtime=p.runtime AND s.id=p.id WHERE s.removed_at IS NULL`).all() as
      { runtime: RuntimeId; id: SessionId; queue: string }[]
    return rows.flatMap(({ runtime, id, queue }) => {
      try {
        const raw = this.#withPictures(runtime, id, JSON.parse(queue))
        const checked = tryParse(savedQueue, raw)
        if (checked.ok && checked.value.unconfirmedSend !== false && checked.value.messages.length > 0 &&
            checked.value.messages.every(message => message.person && message.fixed === undefined)) {
          const { held = [], ...queue } = raw as SessionQueue & { held?: readonly HeldReply[] }
          return [{ runtime, id, queue, held }]
        }
      } catch { /* A damaged queue must never dispatch. */ }
      return []
    })
  }

  /** Keep the directory verified at creation or first use of an older conversation across index refreshes. */
  captureFolder(runtime: RuntimeId, id: SessionId, cwd: string, folder: WorkspaceFolderBinding): void {
    const saved = this.#db.prepare('INSERT INTO session_folders(runtime,id,cwd,path,identity) VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING')
      .run(runtime, id, cwd, folder.path, folder.identity ?? null)
    // A new conversation publishes its folder with its first visible row.
    if (!saved.changes) return
    const row = this.#row(runtime, id)
    if (row && eligible(row) && row.archived !== null) this.#notify(runtime, id)
  }

  folder(runtime: RuntimeId, id: SessionId): { cwd: string; binding: WorkspaceFolderBinding } | null {
    const row = this.#db.prepare('SELECT cwd,path,identity FROM session_folders WHERE runtime=? AND id=?').get(runtime, id) as
      { cwd: string; path: string; identity: string | null } | undefined
    return row ? { cwd: row.cwd, binding: { path: row.path, ...(row.identity ? { identity: row.identity } : {}) } } : null
  }

  /** An older folder was unpacked into this one: its earlier birth is saved with its conversations, so that a later one is another folder. */
  keepFolderBirth({ path, identity }: WorkspaceFolderBinding): void {
    if (!identity) return
    const moved = (this.#db.prepare('SELECT runtime,id,identity FROM session_folders WHERE path=?').all(path) as unknown as { runtime: RuntimeId; id: SessionId; identity: string | null }[])
      .filter(row => unpackedInto(row.identity ?? undefined, identity))
    if (moved.length === 0) return
    this.#transaction(() => {
      for (const { runtime, id } of moved) {
        this.#db.prepare('UPDATE session_folders SET identity=? WHERE runtime=? AND id=?').run(identity, runtime, id)
        this.conversations.moveScope({ runtime, sessionId: id }, path, identity)
      }
      // The last reading with it, or the list would call this folder another one until it is measured again.
      for (const row of this.#db.prepare('SELECT cwd,folder_identity FROM repos WHERE physical_path=?').all(path) as { cwd: string; folder_identity: string | null }[]) {
        if (unpackedInto(row.folder_identity ?? undefined, identity)) this.#db.prepare('UPDATE repos SET folder_identity=? WHERE cwd=?').run(identity, row.cwd)
      }
    })
    for (const { runtime, id } of moved) this.#notify(runtime, id, false)
  }

  /** Conversations saved at a folder or inside it, but for a Team's and those with a worktree of their own. */
  foldersUnder(path: string): readonly { readonly runtime: RuntimeId; readonly id: SessionId; readonly path: string; readonly identity: string }[] {
    const column = windowsPaths ? 'worktree_path_key(f.path)' : 'f.path', key = worktreePathKey(path)
    return this.#db.prepare(`SELECT f.runtime,f.id,f.path,f.identity FROM session_folders f JOIN sessions s USING(runtime,id)
      LEFT JOIN session_worktrees w USING(runtime,id)
      WHERE f.identity IS NOT NULL AND s.team_id IS NULL AND w.id IS NULL AND (${column}=? OR (${column}>=? AND ${column}<?))`)
      .all(key, key + '/', key + '0') as unknown as { runtime: RuntimeId; id: SessionId; path: string; identity: string }[]
  }

  /**
   * The conversations go on in the folder now at their saved path, from now. What was noted or allowed of the folder
   * before ends: the servers allowance, the reported branch and commit, and the review's start.
   */
  moveToFolder(rows: readonly { readonly runtime: RuntimeId; readonly id: SessionId; readonly identity: string }[]): void {
    const since = Date.now()
    this.#transaction(() => {
      for (const { runtime, id, identity } of rows) {
        this.#db.prepare('UPDATE session_folders SET identity=? WHERE runtime=? AND id=?').run(identity, runtime, id)
        this.#db.prepare('DELETE FROM server_permissions WHERE runtime=? AND id=?').run(runtime, id)
        this.#db.prepare('UPDATE sessions SET git=NULL WHERE runtime=? AND id=?').run(runtime, id)
        this.forgetStartCommit(runtime, id)
        this.#saveFolderSince(runtime, id, since)
      }
    })
    for (const row of rows) this.#notify(row.runtime, row.id)
  }

  #saveFolderSince(runtime: RuntimeId, id: SessionId, since: number): void {
    this.#db.prepare('INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
      .run(`folder-since:${runtime}:${id}`, String(since))
  }

  /** When the folder now at a conversation's saved path was opened for it; undefined while it is the one it began in. */
  folderSince(runtime: RuntimeId, id: SessionId): number | undefined {
    const row = this.#db.prepare('SELECT value FROM meta WHERE key=?').get(`folder-since:${runtime}:${id}`)
    return row ? Number(row.value) : undefined
  }

  /** A copy of a conversation holds its turns, and so where one folder ends and the next begins. */
  copyFolderSince(from: { readonly runtime: RuntimeId; readonly id: SessionId }, to: { readonly runtime: RuntimeId; readonly id: SessionId }): void {
    const since = this.folderSince(from.runtime, from.id)
    if (since === undefined) return
    this.#saveFolderSince(to.runtime, to.id, since)
    this.#notify(to.runtime, to.id)
  }

  storageWorktrees(path?: string): readonly IndexedWorktree[] {
    const indexedPath = windowsPaths ? 'worktree_path_key(w.path)' : 'w.path'
    const rows = this.#db.prepare(`SELECT w.runtime,w.id,w.path,w.branch,w.root,w.state,COALESCE(s.title,w.title) AS title,s.preview,
      MAX(COALESCE(s.updated_at,w.updated_at),COALESCE(s.last_completed_at,0)) AS updatedAt,(s.id IS NULL OR s.removed_at IS NOT NULL) AS hidden,(p.id IS NOT NULL) AS pinned
      FROM session_worktrees w LEFT JOIN sessions s USING(runtime,id) LEFT JOIN session_pins p ON p.runtime=w.runtime AND p.id=w.id
      ${path === undefined ? '' : `WHERE ${indexedPath}=?`}`)
      .all(...(path === undefined ? [] : [worktreePathKey(path)])) as unknown as (IndexedWorktree & { preview: string | null })[]
    return rows.map(({ preview, ...row }) => ({ ...row, title: this.#nameOf({ ...row, preview }) }))
  }

  storageCache(): { count: number; bytes: number } {
    return { ...this.#db.prepare("SELECT COUNT(*) AS count,COALESCE(SUM(body_bytes),0) AS bytes FROM sessions WHERE body='cached'").get() } as unknown as { count: number; bytes: number }
  }

  /** Include conversations in subfolders even if their managed inventory is still being recorded. */
  storageOwners(path: string): readonly StorageWorktreeOwner[] {
    const cwd = windowsPaths ? 'worktree_path_key(s.cwd)' : 's.cwd'
    const key = worktreePathKey(path)
    // In SQLite's binary ordering, '0' immediately follows '/'. The range
    // selects only this path's children and uses the cwd index on POSIX.
    return this.#db.prepare(`SELECT s.runtime,s.id,${ACTIVITY} AS updatedAt,(p.id IS NOT NULL) AS pinned
      FROM sessions s LEFT JOIN session_pins p USING(runtime,id)
      WHERE ${cwd}=? OR (${cwd}>=? AND ${cwd}<?)`)
      .all(key, key + '/', key + '0') as unknown as StorageWorktreeOwner[]
  }

  /**
   * Every conversation ever recorded in a folder, also a removed one. `listed`: it is on the lists now. One a stopped
   * start took back before anything was said in it was never there.
   */
  everIn(path: string): readonly { readonly runtime: RuntimeId; readonly id: SessionId; readonly listed: 0 | 1 }[] {
    const cwd = windowsPaths ? 'worktree_path_key(cwd)' : 'cwd'
    const key = worktreePathKey(path)
    return (this.#db.prepare(`SELECT runtime,id,(removed_at IS NULL AND (archived IS NULL OR archived=0)) AS listed FROM sessions
        WHERE ${cwd}=? OR (${cwd}>=? AND ${cwd}<?)
      UNION SELECT runtime,id,0 FROM session_worktrees WHERE path=?`)
      .all(key, key + '/', key + '0', path) as unknown as { runtime: RuntimeId; id: SessionId; listed: 0 | 1 }[])
      .filter(row => row.listed === 1 || !this.takenBackUnused(row.runtime, row.id))
  }

  /** The commit HEAD pointed at when the conversation's first message went out; kept once, never moved. */
  startCommit(runtime: RuntimeId, id: SessionId): string | null {
    const row = this.#db.prepare('SELECT value FROM meta WHERE key=?').get(startCommitKey(runtime, id))
    return row ? String(row.value) : null
  }

  rememberStartCommit(runtime: RuntimeId, id: SessionId, sha: string): void {
    this.#db.prepare('INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO NOTHING').run(startCommitKey(runtime, id), sha)
  }

  /** The conversation is gone for good (or its Undo window ended): so is what is kept of where it began. */
  forgetStartCommit(runtime: RuntimeId, id: SessionId): void {
    this.#db.prepare('DELETE FROM meta WHERE key IN (?,?)').run(startCommitKey(runtime, id), taskStartKey(runtime, id))
  }

  /** What already lay changed in a task's folder as it began (`task-start.ts`). The first one stands: a message that goes on with the task begins no other. */
  rememberTaskStart(runtime: RuntimeId, id: SessionId, start: TaskStart): void {
    this.#db.prepare('INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO NOTHING').run(taskStartKey(runtime, id), JSON.stringify(start))
  }

  taskStart(runtime: RuntimeId, id: SessionId): TaskStart | null {
    const row = this.#db.prepare('SELECT value FROM meta WHERE key=?').get(taskStartKey(runtime, id))
    return row ? JSON.parse(String(row.value)) as TaskStart : null
  }

  worktreePlace(runtime: RuntimeId, id: SessionId): WorktreePlace | null {
    const row = this.#db.prepare('SELECT value FROM meta WHERE key=?').get(placeKey(runtime, id))
    return row ? JSON.parse(String(row.value)) as WorktreePlace : null
  }

  setWorktreePlace(runtime: RuntimeId, id: SessionId, place: WorktreePlace | null): void {
    if (place) this.#db.prepare('INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(placeKey(runtime, id), JSON.stringify(place))
    else this.#db.prepare('DELETE FROM meta WHERE key=?').run(placeKey(runtime, id))
  }

  /** The questions the person answered in a conversation, oldest first: what the agent's own history says of them is the agent's to word. */
  answers(runtime: RuntimeId, id: SessionId): readonly AnsweredQuestion[] {
    const row = this.#db.prepare('SELECT value FROM meta WHERE key=?').get(answersKey(runtime, id))
    return row ? JSON.parse(String(row.value)) as AnsweredQuestion[] : []
  }

  addAnswer(runtime: RuntimeId, id: SessionId, answer: AnsweredQuestion): void {
    this.#db.prepare('INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
      .run(answersKey(runtime, id), JSON.stringify([...this.answers(runtime, id), answer].slice(-ANSWERS_KEPT)))
  }

  #forgetAnswers(runtime: RuntimeId, id: SessionId): void {
    this.#db.prepare('DELETE FROM meta WHERE key=?').run(answersKey(runtime, id))
  }

  /** A run identifies one accepted turn. The brief and answer stay in the conversation transcript. */
  beginBrief({ run, runtime, sessionId, mode }: HostResult<'brief/start'>, turn: string | null = null): void {
    this.#db.prepare('INSERT INTO brief_runs(run,runtime,id,mode,turn) VALUES(?,?,?,?,?)').run(run, runtime, sessionId, mode, turn)
  }

  acceptBrief(run: string, turn: string): void {
    this.#db.prepare('UPDATE brief_runs SET turn=? WHERE run=?').run(turn, run)
  }

  brief(run: string): (HostResult<'brief/start'> & { turn: string }) | undefined {
    const row = this.#db.prepare(`SELECT run,runtime,id AS sessionId,mode,turn FROM brief_runs WHERE run=? AND turn IS NOT NULL`).get(run)
    return row as unknown as (HostResult<'brief/start'> & { turn: string }) | undefined
  }

  /** Accepted turns only. Read their recorded state without hydrating transcripts. */
  listBriefs(): readonly (NonNullable<ReturnType<SessionIndex['brief']>> & {
    cwd: string; project: string; startedAt: number; status: string | null; stopped: 0 | 1 | null
  })[] {
    return this.#db.prepare(`SELECT b.run,b.runtime,b.id AS sessionId,b.mode,b.turn,s.cwd,
      COALESCE(s.repo_root,s.cwd) AS project,
      COALESCE(json_extract(t.payload,'$.turn.startedAt'),s.created_at) AS startedAt,
      json_extract(t.payload,'$.turn.status') AS status,
      (json_extract(t.payload,'$.turn.status')='interrupted' OR
        (json_extract(t.payload,'$.turn.status')='failed' AND json_extract(t.payload,'$.turn.error.code')='interrupted')) AS stopped
      FROM brief_runs b JOIN sessions s ON s.runtime=b.runtime AND s.id=b.id
      LEFT JOIN turns t ON t.runtime=b.runtime AND t.id=b.id AND t.turn_id=b.turn
      WHERE b.turn IS NOT NULL AND s.origin='desk' AND s.removed_at IS NULL AND s.team_id IS NULL`)
      .all() as unknown as ReturnType<SessionIndex['listBriefs']>
  }

  readOnly(runtime: string, id: string): boolean {
    return !!this.testCheckout(runtime, id) || this.readOnlyBrief(runtime, id)
  }

  readOnlyBrief(runtime: string, id: string): boolean {
    return !!this.#db.prepare("SELECT 1 FROM brief_runs WHERE runtime=? AND id=? AND mode='read' LIMIT 1").get(runtime, id)
  }

  testCheckout(runtime: string, id: string): TestCheckout | undefined {
    return this.#db.prepare('SELECT hash,subject,source,path,identity FROM session_tests WHERE runtime=? AND id=?')
      .get(runtime, id) as unknown as TestCheckout | undefined
  }

  pinTest(runtime: RuntimeId, id: SessionId, test: TestCheckout): void {
    this.#db.prepare('INSERT INTO session_tests(runtime,id,hash,subject,source,path,identity) VALUES(?,?,?,?,?,?,?)')
      .run(runtime, id, test.hash, test.subject, test.source, test.path, test.identity)
  }

  forgetTest(runtime: RuntimeId, id: SessionId): void {
    this.#db.prepare('DELETE FROM session_tests WHERE runtime=? AND id=?').run(runtime, id)
  }

  restoredTest(runtime: RuntimeId, id: SessionId, identity: string): void {
    this.#db.prepare('UPDATE session_tests SET identity=? WHERE runtime=? AND id=?').run(identity, runtime, id)
  }

  worktree(runtime: RuntimeId, id: SessionId): SessionWorktreeRecord | null {
    return this.#db.prepare('SELECT * FROM session_worktrees WHERE runtime=? AND id=?').get(runtime, id) as unknown as SessionWorktreeRecord ?? null
  }

  rememberWorktree(record: SessionWorktreeRecord): void {
    const previous = this.worktree(record.runtime, record.id)
    if (previous && previous.path === record.path && previous.branch === record.branch && previous.root === record.root && previous.state === record.state) return
    this.#transaction(() => {
      this.#db.prepare(`INSERT INTO session_worktrees(runtime,id,path,branch,root,state) VALUES(?,?,?,?,?,?)
        ON CONFLICT(runtime,id) DO UPDATE SET path=excluded.path,branch=excluded.branch,root=excluded.root,state=excluded.state`)
        .run(record.runtime, record.id, record.path, record.branch, record.root, record.state)
      this.#db.prepare(`UPDATE session_worktrees SET title=(SELECT title FROM sessions WHERE runtime=? AND id=?),
        updated_at=(SELECT updated_at FROM sessions WHERE runtime=? AND id=?) WHERE runtime=? AND id=? AND EXISTS(SELECT 1 FROM sessions WHERE runtime=? AND id=?)`)
        .run(record.runtime,record.id,record.runtime,record.id,record.runtime,record.id,record.runtime,record.id)
      this.#db.prepare('UPDATE sessions SET worktree_path=?,worktree_branch=?,worktree_state=? WHERE runtime=? AND id=?')
        .run(record.path, record.branch, record.state, record.runtime, record.id)
    })
    this.#notify(record.runtime, record.id, false)
  }

  /** The conversation no longer counts as one of its worktree's: nothing that happens to it touches the folder. */
  forgetWorktree(runtime: RuntimeId, id: SessionId): void {
    this.#transaction(() => {
      this.#db.prepare('DELETE FROM session_worktrees WHERE runtime=? AND id=?').run(runtime, id)
      this.#db.prepare('UPDATE sessions SET worktree_path=NULL,worktree_branch=NULL,worktree_state=NULL WHERE runtime=? AND id=?').run(runtime, id)
    })
  }

  /** Every conversation recorded at a worktree's path, also those whose own worktree there has ended. */
  worktreesAt(path: string): readonly SessionWorktreeRecord[] {
    return this.#db.prepare('SELECT * FROM session_worktrees WHERE path=?').all(path) as unknown as SessionWorktreeRecord[]
  }

  /**
   * The conversation the worktree at a path was made for, archived or deleted
   * ones too. `first` is the conversation its mark names first, and it is that
   * one wherever it is recorded: the mark moves with the folder, and a record
   * may have ended while the folder stood. Without one, the oldest still
   * recorded there is taken for it.
   */
  worktreeChat(path: string, first?: string): WorktreeChat | undefined {
    const indexedPath = windowsPaths ? 'worktree_path_key(o.path)' : 'o.path'
    const named = first ? this.#db.prepare(`${CHATS} json_array(o.runtime,o.id)=?`).get(first) : undefined
    const found = (named ?? this.#db.prepare(`${MADE_FOR} ${indexedPath}=? ORDER BY ${OLDEST} LIMIT 1`).get(worktreePathKey(path))) as unknown as WorktreeChat | undefined
    return found && { ...found }
  }

  /** Every conversation still in the worktree moves together. One whose worktree has ended is not in it, even at the same path. */
  worktreeState(path: string, state: SessionWorktreeRecord['state'], branch?: string | null): void {
    for (const record of this.worktreesAt(path)) if (record.state !== 'removed') this.rememberWorktree({ ...record, state, ...(branch === undefined ? {} : { branch }) })
  }

  /**
   * A worktree was just made here, so whatever was recorded at its path has
   * ended, and so has a branch of its name: a new worktree only takes free ones.
   */
  endWorktrees(tree: { readonly path: string; readonly branch: string | null }): void {
    this.#db.prepare('DELETE FROM meta WHERE key=?').run(`worktree-work:${worktreePathKey(tree.path)}`)
    this.#db.prepare('DELETE FROM meta WHERE key=?').run(`worktree-branch-gone:${worktreePathKey(tree.path)}`)
    // The old worktree's names go with it: the new one's first chat is its own.
    this.#db.prepare('DELETE FROM meta WHERE key=?').run(`worktree-names:${tree.path}`)
    for (const record of this.worktreesAt(tree.path)) this.rememberWorktree({ ...record, state: 'removed', branch: record.branch === tree.branch ? null : record.branch })
  }

  /** The worktrees that conversations of one repository are in, each once. */
  worktreesOf(root: string): readonly Pick<SessionWorktreeRecord, 'path' | 'branch'>[] {
    return this.#db.prepare(`SELECT DISTINCT path,branch FROM session_worktrees WHERE root=? AND state='present'`).all(root) as unknown as Pick<SessionWorktreeRecord, 'path' | 'branch'>[]
  }

  /** The worktrees of conversations still listed whose work is not known to be done. `seen`: one was looked at, or has had a turn, since that is kept. */
  worktreesNotDone(): readonly (Pick<SessionWorktreeRecord, 'path' | 'branch' | 'root'> & { readonly seen: boolean })[] {
    const rows = this.#db.prepare(`SELECT w.path,w.branch,w.root FROM session_worktrees w JOIN sessions s USING(runtime,id)
      WHERE w.state='present' AND s.removed_at IS NULL AND COALESCE(s.archived,0)=0 GROUP BY w.path ORDER BY MAX(s.updated_at) DESC`)
      .all() as unknown as Pick<SessionWorktreeRecord, 'path' | 'branch' | 'root'>[]
    return rows.flatMap(row => { const work = this.#worktreeWork(row.path); return work?.done ? [] : [{ ...row, seen: work !== null }] })
  }

  worktreeWork(path: string): WorktreeWork {
    return this.#worktreeWork(path) ?? { from: null, clean: null, done: false }
  }

  #worktreeWork(path: string): WorktreeWork | null {
    const value = this.#db.prepare('SELECT value FROM meta WHERE key=?').get(`worktree-work:${worktreePathKey(path)}`)?.['value']
    return typeof value === 'string' ? JSON.parse(value) as WorktreeWork : null
  }

  /** Kept with the index, so the list says it after a restart without asking git. */
  setWorktreeWork(path: string, change: Partial<WorktreeWork>, looked = false): void {
    const kept = this.#worktreeWork(path), before = kept ?? { from: null, clean: null, done: false }, work = { ...before, ...change }
    // That one was looked at is worth a line even where there was nothing to say, so that it is not looked at again.
    if ((kept || !looked) && work.from === before.from && work.clean === before.clean && work.done === before.done) return
    this.#db.prepare('INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
      .run(`worktree-work:${worktreePathKey(path)}`, JSON.stringify(work))
    if (work.done !== before.done) for (const record of this.worktreesAt(path)) if (record.state !== 'removed') this.#notify(record.runtime, record.id, false)
  }

  /** Whether a worktree with no folder has lost its branch as well. Kept, so the list says it after a restart. */
  setWorktreeBranchGone(path: string, gone: boolean): void {
    const key = `worktree-branch-gone:${worktreePathKey(path)}`
    const { changes } = gone ? this.#db.prepare('INSERT OR IGNORE INTO meta(key,value) VALUES(?,?)').run(key, '1')
      : this.#db.prepare('DELETE FROM meta WHERE key=?').run(key)
    if (changes) for (const record of this.worktreesAt(path)) this.#notify(record.runtime, record.id, false)
  }

  /** The conversations the mark of the last worktree at this path named, kept for when that worktree is put back. */
  worktreeNames(path: string): readonly string[] {
    const value = this.#db.prepare('SELECT value FROM meta WHERE key=?').get(`worktree-names:${path}`)?.['value']
    return typeof value === 'string' ? JSON.parse(value) as string[] : []
  }

  nameWorktree(path: string, names: readonly string[]): void {
    this.#db.prepare('INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
      .run(`worktree-names:${path}`, JSON.stringify(names))
  }

  /** What each worktree folder took when it was last measured. `folder` tells it from a later one at the same path. */
  worktreeSizes(): ReadonlyMap<string, { readonly folder: string; readonly bytes: number; readonly at: number }> {
    const rows = this.#db.prepare("SELECT key,value FROM meta WHERE key>='worktree-size:' AND key<'worktree-size;'").all() as unknown as { key: string; value: string }[]
    return new Map(rows.map(({ key, value }) => [key.slice('worktree-size:'.length), JSON.parse(value) as { folder: string; bytes: number; at: number }]))
  }

  sizeWorktree(path: string, size: { readonly folder: string; readonly bytes: number; readonly at: number } | null): void {
    if (this.#closed) return
    if (!size) this.#db.prepare('DELETE FROM meta WHERE key=?').run(`worktree-size:${path}`)
    else this.#db.prepare('INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(`worktree-size:${path}`, JSON.stringify(size))
  }

  /** A branch git no longer has: the worktree records that named it name none, so nothing offers to restore from it. */
  forgetWorktreeBranch(root: string, branch: string): void {
    const records = this.#db.prepare('SELECT * FROM session_worktrees WHERE root=? AND branch=?').all(root, branch) as unknown as SessionWorktreeRecord[]
    for (const record of records) this.rememberWorktree({ ...record, branch: null })
  }

  worktreeInUse(path: string): boolean {
    const cwd = windowsPaths ? 'worktree_path_key(cwd)' : 'cwd'
    const key = worktreePathKey(path)
    return !!this.#db.prepare(`SELECT 1 FROM sessions WHERE (${cwd}=? OR (${cwd}>=? AND ${cwd}<?))
      AND removed_at IS NULL AND (archived IS NULL OR archived=0) LIMIT 1`).get(key, key + '/', key + '0')
  }

  managedCandidates(stateDir: string): readonly { runtime: RuntimeId; id: SessionId }[] {
    const prefix = stateDir.replace(/\/$/, '') + '/worktrees/'
    return this.#db.prepare('SELECT runtime,id FROM sessions WHERE removed_at IS NULL AND substr(cwd,1,length(?))=?')
      .all(prefix, prefix) as unknown as { runtime: RuntimeId; id: SessionId }[]
  }

  removalTime(runtime: RuntimeId, id: SessionId): number | null { return this.#row(runtime, id)?.removed_at ?? null }

  expiredWorktrees(before: number): readonly { runtime: RuntimeId; id: SessionId }[] {
    return this.#db.prepare(`SELECT s.runtime,s.id FROM sessions s JOIN session_worktrees w USING(runtime,id)
      WHERE removed_at<=? AND w.state='present'`).all(before) as unknown as { runtime: RuntimeId; id: SessionId }[]
  }

  teamMembers(team: string): readonly SessionSummary[] {
    return (this.#db.prepare(`${SELECT} WHERE s.team_id=? AND s.removed_at IS NULL`).all(team) as unknown as Row[]).map(summaryOf)
  }

  setCwd(runtime: RuntimeId, id: SessionId, cwd: string, folder: WorkspaceFolderBinding): void {
    this.#transaction(() => {
      this.#db.prepare('UPDATE sessions SET cwd=? WHERE runtime=? AND id=?').run(cwd, runtime, id)
      this.#db.prepare(`INSERT INTO session_folders(runtime,id,cwd,path,identity) VALUES(?,?,?,?,?)
        ON CONFLICT(runtime,id) DO UPDATE SET cwd=excluded.cwd,path=excluded.path,identity=excluded.identity`)
        .run(runtime, id, cwd, folder.path, folder.identity ?? null)
    })
    this.#notify(runtime, id)
  }

  hasMissingFolders(runtime: RuntimeId): boolean {
    return !!this.#db.prepare("SELECT 1 FROM sessions WHERE runtime=? AND cwd='' AND removed_at IS NULL LIMIT 1").get(runtime)
  }

  /** Agent observations repair old metadata; they never rename or move known rows. */
  fillMissingMetadata(row: Pick<SessionSummary, 'runtime' | 'id' | 'cwd' | 'title'>): boolean {
    const previous = this.#row(row.runtime, row.id)
    if (!previous || previous.removed_at !== null || previous.cwd !== '') return false
    const title = this.#facts(row.runtime, row.id).title
    const result = this.#db.prepare(`UPDATE sessions SET cwd=?,repo_root=(SELECT repo_root FROM repos WHERE cwd=?),
      title=COALESCE(title,?) WHERE runtime=? AND id=? AND cwd='' AND removed_at IS NULL`)
      .run(row.cwd, row.cwd, title === undefined ? row.title ?? null : title, row.runtime, row.id)
    if (result.changes) this.#notify(row.runtime, row.id)
    return result.changes > 0 && row.cwd !== ''
  }

  repo(cwd: string): CachedSessionRepo | null {
    const row = this.#db.prepare('SELECT * FROM repos WHERE cwd=?').get(cwd) as unknown as RepoRow | undefined
    return row ? { repo: row.repo_root ? { root: row.repo_root, worktree: Boolean(row.worktree),
      ...(row.origin_url ? { origin: row.origin_url } : {}) } : null, exists: Boolean(row.exists), checkedAt: row.checked_at, ...(row.identity ? { identity: row.identity } : {}),
      ...(row.physical_path ? { folder: { path: row.physical_path, ...(row.folder_identity ? { identity: row.folder_identity } : {}) } } : {}),
      ...(row.available_project_folder ? { availableProjectFolder: row.available_project_folder } : {}) } : null
  }

  putRepo(cwd: string, value: CachedSessionRepo): void {
    const previous = this.repo(cwd)
    this.#transaction(() => {
      this.#db.prepare(`INSERT INTO repos(cwd,repo_root,origin_url,worktree,"exists",checked_at,identity,available_project_folder,physical_path,folder_identity) VALUES (?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(cwd) DO UPDATE SET repo_root=excluded.repo_root,origin_url=excluded.origin_url,worktree=excluded.worktree,
          "exists"=excluded."exists",checked_at=excluded.checked_at,identity=excluded.identity,available_project_folder=excluded.available_project_folder,
          physical_path=excluded.physical_path,folder_identity=excluded.folder_identity`).run(cwd, value.repo?.root ?? null, value.repo?.origin ?? null,
        Number(value.repo?.worktree ?? false), Number(value.exists), value.checkedAt, value.identity ?? null, value.availableProjectFolder ?? null, value.folder?.path ?? null, value.folder?.identity ?? null)
      this.#db.prepare('UPDATE sessions SET repo_root=? WHERE cwd=?').run(value.repo?.root ?? null, cwd)
    })
    if (value.folder) this.keepFolderBirth(value.folder)
    if (previous && previous.exists === value.exists && previous.folder?.path === value.folder?.path && sameWorkspaceFolderIdentity(previous.folder?.identity, value.folder?.identity) && previous.availableProjectFolder === value.availableProjectFolder && JSON.stringify(previous.repo) === JSON.stringify(value.repo)) return
    for (const row of this.#db.prepare(`${SELECT} WHERE (s.cwd=? OR f.path=?) AND s.origin='desk' AND s.removed_at IS NULL AND s.team_id IS NULL`).all(cwd, cwd) as unknown as Row[]) {
      this.#notify(row.runtime, row.id)
    }
  }

  forFolder(cwd: string): readonly SessionSummary[] {
    return (this.#db.prepare(`${SELECT} WHERE s.cwd=? AND s.origin='desk' AND s.removed_at IS NULL AND s.team_id IS NULL`).all(cwd) as unknown as Row[]).map(summaryOf)
  }

  seed(stateDir: string, options: SessionIndexSeedOptions = {}): Promise<void> {
    if (this.#closed || options.signal?.aborted || this.#db.prepare("SELECT 1 FROM meta WHERE key='seed:transcripts:previews:v1'").get()) return Promise.resolve()
    if (this.#seeding) return this.#seeding
    this.#seeding = this.#seed(stateDir, options).finally(() => { this.#seeding = null })
    return this.#seeding
  }

  async #seed(stateDir: string, options: SessionIndexSeedOptions): Promise<void> {
    const seeded = !!this.#db.prepare("SELECT 1 FROM meta WHERE key='seed:transcripts:v1'").get()
    for await (const batch of seedSummaries(stateDir)) {
      if (this.#closed || options.signal?.aborted) return
      const inserted: SessionSummary[] = []
      this.#transaction(() => {
        for (const summary of batch) {
          // Live writes, prior batches and deletion tombstones always win.
          if (this.isRemoved(summary.runtime, summary.id)) continue
          const previous = this.#row(summary.runtime, summary.id)
          if (previous) {
            if (previous.title === null && previous.preview === null && summary.preview) {
              this.#db.prepare('UPDATE sessions SET preview=? WHERE runtime=? AND id=? AND title IS NULL AND preview IS NULL AND removed_at IS NULL')
                .run(summary.preview, summary.runtime, summary.id)
              inserted.push(summary)
            }
            continue
          }
          if (seeded) continue
          const facts = this.#facts(summary.runtime, summary.id)
          const title = facts.title === undefined ? options.titleOf?.(summary.runtime, summary.id) ?? summary.title ?? null : facts.title
          const teamId = facts.teamId === undefined ? options.teamOf?.(summary.runtime, summary.id) ?? null : facts.teamId
          this.#write.run(summary.runtime, summary.id, 'desk', title, summary.preview ?? null, summary.cwd, summary.cwd,
            summary.createdAt, summary.updatedAt, facts.archived === undefined && options.archiveCapability && options.archiveCapability(summary.runtime) !== false
              ? null : Number(facts.archived ?? summary.archived ?? false), teamId,
            JSON.stringify(summary.status), null, null, 0)
          this.#clearFacts(summary.runtime, summary.id)
          inserted.push(summary)
        }
      })
      for (const summary of inserted) this.#notify(summary.runtime, summary.id)
    }
    if (!this.#closed && !options.signal?.aborted) this.#transaction(() => {
      this.#db.prepare("INSERT INTO meta(key,value) VALUES('seed:transcripts:v1','1') ON CONFLICT DO NOTHING").run()
      this.#db.prepare("INSERT INTO meta(key,value) VALUES('seed:transcripts:previews:v1','1') ON CONFLICT DO NOTHING").run()
    })
  }

  close(): void {
    if (this.#closed) return
    this.#closed = true
    this.#pending.clear()
    this.#db.close()
  }
}
