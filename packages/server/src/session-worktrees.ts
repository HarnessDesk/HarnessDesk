import { createHash, randomUUID } from 'node:crypto'
import { availableParallelism } from 'node:os'
import { join, resolve, relative, sep } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { findOption, sessionKey, SessionFolderGoneError, type AgentSession, type CeilingControl } from '@harnessdesk/protocol'
import type { HostParams, HostResult, RunsUnseen, RuntimeId, SessionBranches, SessionId, SessionReopenFolder, StorageCandidate, StorageCleanupPreview, StorageKeptWorktree, Worktree, WorktreeAfterRemove, WorktreeChanges, WorktreeCommit, WorktreeFate } from '@harnessdesk/protocol'
import { SessionIndex, type TestCheckout, type IndexedWorktree, type SessionWorktreeRecord } from './session-index.js'
import { assertOwnWorktree, clearHalfRestored, createDetached, goneProjectOf, testCommitOf, changesWithCommits, commitsOnlyAt, list, looseCommitAt, partlyInGitAt, remove, restore, repositoryRoot, samePath, shellCheckoutIdentity, worktreeEntryPath, worktreeMark, markWorktree, changes, withCommits, branchExists, deleteSessionBranch, sessionBranchFacts, WorktreePartlyInGitError, type WorktreeClaim } from './worktree.js'
import { dropBranch, type BranchGrounds } from './branch-removal.js'
import { holdCeiling } from './ceilings/hold.js'
import { folderAbsence } from './folder-absence.js'
import { gitCommandsOff } from './git-hardening.js'
import { withGitMutationAt } from './git-mutation.js'
import { diskBytes } from './storage-walk.js'
import { whyKept, WorktreeHeldError, worktreeContents, worktreeKey, worktreeLook, type WorktreeContents } from './worktree-contents.js'
import { inventory } from './git-worktree.js'
import { isMissingWorkspaceFileError, measureWorkspaceFolder, readWorkspaceFolder, sameWorkspaceFolder } from './workspace.js'
import { canonicalPath, pathWithin, worktreePathKey } from './path-identity.js'
import type { RunsHere } from './still-running.js'
import { access, lstat, readFile, realpath, stat } from './plain-fs.js'
import { worstFirst } from './worktree-output.js'
import { worktreeEntryOf, type Checkout } from './worktree-entry.js'
import { forgetGoneWorktree, goneWorktree, onlyInRecord, ownOf, WorktreeStaysAway } from './worktree-gone.js'
import { assertNoOtherDisk } from './worktree-mounts.js'
import { putBackAside, setAsideOf, WorktreeAsideError } from './worktree-removal.js'

/** Folders looked into, or removed, at the same time. Each is a few Git programs and a walk; half the processors stay with the person. */
const AT_ONCE = Math.min(6, Math.max(2, Math.floor(availableParallelism() / 2)))
/** Runs at most `most` at once; the others wait their turn. */
const atMost = (most: number) => {
  const waiting: (() => void)[] = []
  let running = 0
  return async <T>(work: () => Promise<T>): Promise<T> => {
    if (running >= most) await new Promise<void>(resolve => waiting.push(resolve))
    else running++
    // The place of one that ends goes to the next, so the count only moves when nobody waits.
    try { return await work() } finally { const next = waiting.shift(); if (next) next(); else running-- }
  }
}
const OWN_SHOWN = 20
/** So long a look into a worktree for a notice may take: its files within the first, all of it within the second. */
const LOOK_FILES_MS = 2_000
const LOOK_MS = 4_000

type Held = Pick<WorktreeFate, 'uncommitted' | 'files' | 'commits' | 'nothingToLose' | 'reports'>
/** How the contents name a commit that only the worktree has, among the files. */
const COMMIT = /^commit [0-9a-f]{7,}$/
const heldIn = ({ changed, own }: WorktreeContents): Held => ({
  ...(changed.length ? { uncommitted: true as const } : {}),
  ...(own.some(name => !COMMIT.test(name)) ? { files: true as const } : {}),
  ...(own.some(name => COMMIT.test(name)) ? { commits: true as const } : {}),
})

/** Git's own HEAD for a worktree: the branch it is on, or the commit it is at on none. Undefined when it cannot be read. */
const headAt = async (path: string): Promise<{ readonly branch: string } | { readonly branch: null; readonly commit: string } | undefined> => {
  try {
    const head = String(await readFile(join((await worktreeEntryOf(path)).entry, 'HEAD'), 'utf8')).trim()
    return head.startsWith('ref: refs/heads/') ? { branch: head.slice('ref: refs/heads/'.length) } : { branch: null, commit: head }
  } catch { return undefined }
}
/** The branch it is on now: null on none, undefined when that cannot be read. */
const branchAt = async (path: string): Promise<string | null | undefined> => (await headAt(path))?.branch

/** What a worktree holds that would go with its folder, and where it stands. Nothing is changed by looking. */
const lookInto = async (path: string, trash: boolean): Promise<{ readonly branch: string | null | undefined; readonly held: Held }> => {
  const branch = await branchAt(path)
  const [contents, loose] = await Promise.all([
    worktreeContents(path, { toShow: true, glance: true, deadlineMs: LOOK_FILES_MS, trash }).catch(() => null),
    // The contents leave out the commit it is at: on no branch, another one may or may not have it too.
    branch === null ? worktreeEntryOf(path).then(looseCommitAt).catch(() => null) : null])
  const read = contents && contents.holds !== 'unknown' ? contents : null
  const lost = loose !== null && !loose.on
  // Where it stands has to have been read: a commit can be only there, and the files do not show it.
  const safe = typeof branch === 'string' || branch === null && Boolean(loose?.on)
  return { branch, held: { ...(read ? heldIn(read) : {}), ...(lost ? { commits: true as const } : {}),
    ...(read?.holds === 'output' && safe ? { nothingToLose: true as const, ...(read.reports ? { reports: read.reports } : {}) } : {}) } }
}

/** `late` when `work` has not answered in time. It goes on, and nobody waits for it. */
const within = <T>(ms: number, work: Promise<T>, late: () => T): Promise<T> => new Promise((resolve, reject) => {
  const timer = setTimeout(() => resolve(late()), ms)
  work.then(resolve, reject).finally(() => clearTimeout(timer))
})

/** What became of a conversation's worktree, in sentences for a notice. */
export interface WorktreeCleanup { readonly warning?: string; readonly went?: string; /** Where its folder stands, when it could not be put back. */ readonly aside?: string; /** What was done with a folder that was there. */ readonly worktree?: WorktreeFate }
const kept = (why: string): WorktreeCleanup => ({ warning: `The session’s worktree was kept, because ${why}.` })

const isClean = ({ modified, untracked, ignoredCount, commits, commitsUnread }: WorktreeChanges): boolean =>
  !modified && !untracked && !ignoredCount && !commits?.length && commitsUnread === undefined
/** All the commits a question was about, to compare with those that would go now. */
const commitsMeant = ({ ids, unread }: Awaited<ReturnType<typeof commitsOnlyAt>>): string => JSON.stringify([ids, unread])

/** What the person was told of one on no branch still has to be so. */
const assertSameCommit = (told: WorktreeCommit | null, now: WorktreeCommit): void => {
  if (!isDeepStrictEqual(told, now)) throw new Error(`The commit ${now.id} of the worktree is on ${now.tag ? 'the tag ' : ''}${now.on} now. Review it again.`)
}

/** The stamp of a kept worktree whose folder is gone. It is good for nothing else: a folder that is there never has it. */
const GONE = 'gone'
const NOTHING: WorktreeChanges = { files: [], modified: 0, untracked: 0, unpushedCommits: 0, ignored: [], ignoredCount: 0 }

/** What a program says to a program: a failed read of the disk, or Git's own exit. */
const isRaw = (error: unknown): boolean => !(error instanceof Error) || typeof (error as { code?: unknown }).code === 'string' || 'cmd' in error
const plainly = (error: unknown): never => {
  if (!isRaw(error)) throw error
  throw new Error('The worktree could not be read. Look at its folder, then try again.', { cause: error })
}
const BACK = 'archive and restore it once that is settled to get its worktree back.'
const openedInMain = (because: string): string => `This conversation opens in the main checkout, because ${because}; ${BACK}`
/** Said of a conversation in the main checkout once the reason for it is over. Only archive and Restore move it. */
const SETTLED = 'This conversation works in the main checkout. Nothing keeps its worktree away any more: archive and restore it to go on there.'
/** What an answer about a return says: where the conversation opens, and in one sentence why that is not its worktree. */
interface Return { readonly cwd?: string; readonly warning?: string; readonly aside?: string }

/** A conversation, as a worktree's mark names it. */
const nameOf = (row: { runtime: RuntimeId; id: SessionId }): string => JSON.stringify([row.runtime, row.id])

/** Conversation-owned inventory survives removal of the conversation's body or row. */
export class SessionWorktrees {
  /** Everything asked for so far, and of that the last that has to be alone. */
  #tail: Promise<unknown> = Promise.resolve()
  #alone: Promise<unknown> = Promise.resolve()
  readonly #previews = new Map<string, { path: string; inventory: string; commits: string; partlyInGit: string | undefined; commit: WorktreeCommit | null; stamp: string }>()
  readonly #looks = atMost(AT_ONCE)
  readonly #discards = atMost(AT_ONCE)
  readonly #discarding = new Map<string, Promise<void>>()
  readonly #cleanups = new Map<string, { days: number; at: number; inventories: Map<string, { key: string; clean: boolean; bytes: number }> }>()
  constructor(private readonly index: SessionIndex, private readonly stateDir: string,
    /** What still runs in a folder (`StillRunning.in`). */
    private readonly running: (path: string) => readonly RunsHere[],
    private readonly live: (runtime: RuntimeId, id: SessionId) => boolean = () => false,
    private readonly removeWorktree: typeof remove = remove,
    private readonly liveAtPath: (path: string) => boolean = () => false,
    /** Whether a folder's terminals all wait at their prompt, and whether closing them lets Archive's own tidying take the folder. */
    private readonly terminals: { readonly idle: (path: string) => Promise<boolean>; readonly closingTakesFolder: () => boolean } =
      { idle: async () => false, closingTakesFolder: () => false },
    /** Tells the person what a return has to say when they did not press Restore, and so wait for no answer. */
    private readonly say: (runtime: RuntimeId, id: SessionId, message: string) => void = () => {},
    /** Moves a test report to the Trash (`HostOptions.trashPath`). Without it, one keeps its worktree. */
    private readonly trash?: (path: string) => Promise<void>) {}

  #serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#tail.then(work)
    this.#alone = this.#tail = next.catch(() => {})
    return next
  }

  /** For removals of different folders, which may go on side by side. Whatever has to be alone waits for all of them. */
  #beside(path: string, work: () => Promise<void>): Promise<void> {
    const key = worktreePathKey(path), before = this.#discarding.get(key)
    const next = Promise.all([this.#alone, before?.catch(() => {})]).then(() => this.#discards(work))
    this.#discarding.set(key, next)
    const done = next.catch(() => {}).finally(() => { if (this.#discarding.get(key) === next) this.#discarding.delete(key) })
    this.#tail = Promise.all([this.#tail, done])
    return next
  }

  async settled(): Promise<void> { await this.#tail }

  test(runtime: string, id: string): TestCheckout | undefined {
    return this.index.testCheckout(runtime, id)
  }

  async createTest(source: string, ref?: string): Promise<TestCheckout> {
    const commit = await testCommitOf(source, ref)
    const path = await createDetached(source, { name: `test-${commit.hash.slice(0, 12)}`, at: commit.hash, stateDir: this.stateDir })
    const { identity } = await readWorkspaceFolder(path)
    if (!identity) throw new Error('The test checkout identity could not be verified.')
    return { ...commit, source, path, identity }
  }

  async abandonTest(test: TestCheckout): Promise<void> {
    await readWorkspaceFolder(test.path, test)
    await this.removeWorktree(test.path, { stateDir: this.stateDir, onlyOutput: true, testHash: test.hash,
      assertUnused: target => this.#assertUnused(test.path, target) })
  }

  pinTest(runtime: RuntimeId, id: SessionId, test: TestCheckout): void {
    this.index.pinTest(runtime, id, test)
  }

  async holdReadOnly(test: TestCheckout | undefined, live: AgentSession, control: CeilingControl | undefined): Promise<void> {
    if (!control) throw new Error('This agent cannot run a read-only test.')
    if (test) await this.verifyTest(test, live.settings().cwd)
    const options = live.options()
    if (control.settings.every(setting => findOption(options, setting.option)?.currentValue === setting.value)) return
    const held = await holdCeiling(live, 'read', control)
    if (held.ceiling.hold !== 'held') throw new Error(held.why ?? 'The agent must stay read-only.')
  }

  async verifyTest(test: TestCheckout, cwd: string): Promise<void> {
    await readWorkspaceFolder(cwd, test)
    const entry = (await list(test.path, this.stateDir)).find(tree => samePath(tree.path, test.path))
    if (!entry?.managed || entry.isMain || entry.branch !== null || entry.head !== test.hash)
      throw new Error('The test checkout changed. Start a new test at the intended commit.')
  }

  remember(runtime: RuntimeId, id: SessionId, refresh = false, check: () => void = () => {}): Promise<void> {
    return this.#serial(() => this.#remember(runtime, id, refresh, check))
  }

  async #remember(runtime: RuntimeId, id: SessionId, refresh = false, check: () => void = () => {}): Promise<void> {
    check()
    const row = this.index.get(runtime, id)
    if (!row || this.index.isRemoved(runtime, id)) return
    const previous = this.index.worktree(runtime, id)
    const started = this.index.folder(runtime, id)?.binding
    if (previous && (previous.state === 'removed' || !refresh && (samePath(row.cwd, previous.path) || row.cwd.startsWith(previous.path + sep)) &&
      !await this.#unsigned(previous))) return
    check()
    // Ordinary conversations pay no Git read for this inventory. A session's
    // folder is saved resolved and the state directory may be named through a
    // link, so both are compared resolved.
    const inside = relative(canonicalPath(join(this.stateDir, 'worktrees')), canonicalPath(row.cwd))
    if (!inside || inside === '..' || inside.startsWith(`..${sep}`) || resolve(inside) === inside) return
    const root = await repositoryRoot(row.cwd)
    check()
    if (!root) return
    const entry = (await list(root, this.stateDir)).find(tree => tree.managed &&
      (samePath(tree.path, row.cwd) || row.cwd.startsWith(tree.path + sep)))
    check()
    if (!entry) return
    const record: SessionWorktreeRecord = { runtime, id, root, path: entry.path, branch: entry.branch, state: 'present' }
    // Recorded for the first time, or not signed when it was, it adds itself to
    // the mark, but only when the folder is still the very one it started in: by
    // now another could be there. A disk that gives folders no identity cannot
    // show that, so there it signs only a mark nobody has signed, on the
    // worktree Git named after this folder.
    const startedHere = async (): Promise<boolean> => {
      if (started?.identity) await readWorkspaceFolder(row.cwd, started)
      else if (started && (await worktreeMark(entry.path))?.length === 0) await assertOwnWorktree(entry.path, { root, names: [] })
      else return false
      return true
    }
    const signs = !(previous && samePath(previous.path, entry.path)) || await this.#unsigned(record)
    if (signs && await startedHere().catch(() => false)) await this.#join(record).catch(() => {}) // Not marked, it is still recorded, and refused when it asks to delete.
    else {
      // Another worktree moved to its path must not lend this conversation its
      // branch. What is saved already stays as it is.
      const refused = await assertOwnWorktree(entry.path, this.#claim(record)).then(() => null, (error: unknown) => error)
      check()
      if (refused && previous) return
      // Without an identity there was nothing to compare: it is recorded, so that it is kept and listed.
      if (refused && (!started || started.identity)) throw refused
    }
    check()
    this.index.rememberWorktree(record)
  }

  /** The other conversations this path's worktree could belong to: not one whose own has ended, nor a deleted one. */
  #others(row: SessionWorktreeRecord): SessionWorktreeRecord[] {
    return this.index.worktreesAt(row.path).filter(other => nameOf(other) !== nameOf(row) && other.state !== 'removed' && !this.index.isDeleted(other.runtime, other.id))
  }

  /** Whether the worktree has a mark without this conversation. No Git read, so it can be asked at every record. */
  async #unsigned(row: SessionWorktreeRecord): Promise<boolean> {
    if (this.index.worktreeNames(row.path).includes(nameOf(row))) return false
    return worktreeMark(row.path).then(mark => mark !== null && !mark.includes(nameOf(row)), () => false)
  }

  #claim(row: SessionWorktreeRecord): WorktreeClaim {
    return { root: row.root, names: [nameOf(row)], contested: this.#others(row).length > 0 }
  }

  /**
   * For a removal that takes only packages and build output, which acts on the
   * folder and not on one conversation. A worktree several conversations used,
   * with nothing to say whose it is, counts when every one of them is done.
   */
  #folderClaim(row: SessionWorktreeRecord): WorktreeClaim {
    const rows = [row, ...this.#others(row)]
    return rows.length > 1 && this.#allDone(row) ? { root: row.root, names: rows.map(nameOf) } : this.#claim(row)
  }

  #allDone(row: SessionWorktreeRecord): boolean {
    return !this.index.worktreeInUse(row.path) && this.running(row.path).every(({ kind }) => kind === 'terminal') &&
      [row, ...this.#others(row)].every(({ runtime, id }) => this.index.get(runtime, id)?.archived === true || this.index.isRemoved(runtime, id) || this.index.isDeleted(runtime, id))
  }

  /** The folder of a conversation that is over, when no other conversation is still in it. */
  endingFolder(runtime: RuntimeId, id: SessionId): string | null {
    const record = this.index.worktree(runtime, id)
    return record && record.state !== 'removed' && !this.index.worktreeInUse(record.path) ? record.path : null
  }

  /** Something still runs for it, so its worktree stays. Whether it has one. */
  holdRunning(runtime: RuntimeId, id: SessionId): Promise<boolean> {
    return this.#serial(async () => {
      await this.#remember(runtime, id).catch(() => {})
      const record = this.index.worktree(runtime, id)
      if (!record || record.state === 'removed' || !await access(record.path).then(() => true, () => false)) return false
      this.index.worktreeState(record.path, 'kept')
      return true
    })
  }

  /** Adds a conversation that starts in a worktree to its mark. Several share one on purpose: Continue earlier work, a Team's seats. */
  async #join(record: SessionWorktreeRecord): Promise<void> {
    const mark = await worktreeMark(record.path)
    let names = [nameOf(record)]
    if (mark?.includes(names[0]!)) return
    if (!mark) {
      // Made before there were marks, or by the person. It is marked only when
      // it is certainly the one other conversation's, for both of them.
      const [owner, more] = this.#others(record)
      if (!owner || more || !await assertOwnWorktree(record.path, { root: owner.root, names: [nameOf(owner)] }).then(() => true, () => false)) return
      names = [nameOf(owner), ...names]
    }
    await markWorktree(record.path, names)
    this.index.nameWorktree(record.path, [...mark ?? [], ...names])
  }

  /** The conversations recorded at a path, as its worktree's mark names them (`worktree/bringHome`). */
  namesAt(path: string): Promise<readonly string[]> {
    return this.#serial(async () => this.index.worktreesAt(path).filter(row => row.state !== 'removed').map(nameOf))
  }

  /** Where the project of the worktree at `path` was, when it is not there any more. Only for a worktree some chat has here. */
  projectGone(path: string): string | null {
    const record = this.index.worktreesAt(path).find(row => row.state !== 'removed')
    return record ? goneProjectOf(record.path, record.root) : null
  }

  /** Whether the worktree a chat has at `path` is not there any more. A disk that cannot be read has not said so. */
  async folderGone(path: string): Promise<boolean> {
    if (!this.index.worktreesAt(path).some(row => row.state !== 'removed')) return false
    return lstat(path).then(() => false, error => folderAbsence(error) === 'missing')
  }

  /** A chat that never got its first message lets go of the worktree it was started in, which was there before it. */
  leave(runtime: RuntimeId, id: SessionId): Promise<void> {
    return this.#serial(async () => { if (!this.test(runtime, id)) this.index.forgetWorktree(runtime, id) })
  }

  /** The person removed the worktree at this path themselves, so every conversation it was kept for has none now. */
  removedByHand(path: string): Promise<void> {
    return this.#serial(async () => {
      for (const row of this.index.worktreesAt(path)) if (row.state === 'kept') this.index.rememberWorktree({ ...row, state: 'removed' })
    })
  }

  /** A removal that was cut off was finished at this start. A conversation still in the list keeps its record, as after a removal by hand. */
  removalFinished(path: string): Promise<void> {
    return this.#serial(async () => {
      for (const row of this.index.storageWorktrees(path)) {
        const record = row.hidden ? this.index.worktree(row.runtime, row.id) : null
        if (record && record.state !== 'removed') this.index.rememberWorktree({ ...record, state: 'removed' })
      }
    })
  }

  /**
   * Archive's keep setting leaves the worktree where it is, but one already
   * removed by hand (History › Worktrees › Remove does not touch this record)
   * is recorded as removed, as cleanup would, so the return puts it back.
   */
  reconcile(runtime: RuntimeId, id: SessionId): Promise<void> {
    return this.#serial(async () => {
      await this.#remember(runtime, id).catch(() => {})
      const record = this.index.worktree(runtime, id)
      if (!record || record.state === 'removed' || this.#stillKept(record) || await setAsideOf(record.path)) return
      if (!await access(record.path).then(() => true, () => false)) this.index.worktreeState(record.path, 'removed')
    })
  }

  /** Whether a removed conversation has a worktree of its own to speak of. From the record alone, so Remove waits for nothing. */
  has(runtime: RuntimeId, id: SessionId): boolean {
    const record = this.index.worktree(runtime, id)
    return !!record && record.state !== 'removed' && !this.test(runtime, id)
  }

  /**
   * What Remove leaves of a conversation's worktree, for its notice. It only looks: the removal itself comes once Undo
   * has ended (`cleanup`), and takes the same look then. Null when there is no worktree folder to speak of.
   */
  async afterRemove(runtime: RuntimeId, id: SessionId): Promise<WorktreeAfterRemove | null> {
    const record = this.index.worktree(runtime, id)
    if (!record || !this.has(runtime, id)) return null
    const shared = this.index.worktreeInUse(record.path)
    const unread = (): WorktreeAfterRemove => ({ project: record.root, branch: record.branch,
      folder: record.state === 'kept' || !record.branch || shared ? 'stays' : 'unknown', ...(shared ? { why: 'shared' as const } : {}) })
    return within<WorktreeAfterRemove | null>(LOOK_MS, (async () => {
      if (!await access(record.path).then(() => true, () => false)) return null
      const { branch = record.branch, held } = await lookInto(record.path, !!this.trash)
      // A terminal at its prompt ends with the conversation; anything else that runs holds the folder.
      const runs = this.running(record.path)
      const busy = runs.some(({ kind }) => kind !== 'terminal') || runs.length > 0 && !await this.terminals.idle(record.path)
      const stays = record.state === 'kept' || branch === null || shared || busy || held.uncommitted || held.files || held.commits
      return { project: record.root, branch, folder: stays ? 'stays' as const : held.nothingToLose ? 'goes' as const : 'unknown' as const,
        ...held, ...(shared ? { why: 'shared' as const } : busy ? { why: 'running' as const } : {}) }
    })(), unread)
  }

  /** A worktree an archive left where it was, without looking into it: by Settings › Archive, or because something runs. */
  async stays(runtime: RuntimeId, id: SessionId, why: 'setting' | 'running'): Promise<WorktreeFate | null> {
    const record = this.index.worktree(runtime, id)
    if (!record || record.state === 'removed' || !await access(record.path).then(() => true, () => false)) return null
    const branch = await branchAt(record.path)
    return { folder: 'stays', branch: branch === undefined ? record.branch : branch, why }
  }

  /** What can be said of these worktrees without looking into them. Only those a conversation is recorded in are read. */
  async facts(paths: readonly string[]): Promise<HostResult<'session/worktreeFacts'>> {
    const known = paths.filter(path => this.index.worktreesAt(path).length > 0)
    const branched: string[] = [], detached: string[] = [], tests: string[] = [], changed: string[] = []
    await Promise.all(known.map(async path => {
      const head = await headAt(path)
      if (!head) return
      const test = this.index.worktreesAt(path).map(row => this.test(row.runtime, row.id)).find(Boolean)
      // A Test checkout is on no branch by design. Still at its commit it goes; having left it, it is kept (`verifyTest`).
      if (test) (head.branch === null && head.commit === test.hash ? tests : changed).push(path)
      else (head.branch === null ? detached : branched).push(path)
    }))
    return { clean: known.filter(path => this.index.worktreeWork(path).clean !== null), branched, detached, tests, changed }
  }

  /**
   * `dropMerged`: the archive setting that also deletes the branch once the main checkout's branch has it.
   * `untold`: whoever asks is not shown what went to the Trash, so nothing goes there (`HostContext.untold`).
   */
  cleanup(runtime: RuntimeId, id: SessionId, unreadInventory = false, dropMerged = false, untold = false): Promise<WorktreeCleanup> {
    return this.#serial(async () => {
      await this.#remember(runtime, id).catch(() => { unreadInventory = true })
      const record = this.index.worktree(runtime, id)
      if (!record) return unreadInventory ? kept('the computer could not check what is in it') : {}
      if (record.state === 'removed') {
        // Removed while another conversation shared it: the last one archived settles the branch.
        if (dropMerged && record.branch && !this.index.worktreeInUse(record.path) && !await access(record.path).then(() => true, () => false)) {
          await this.#dropMerged(record.root, record.branch)
        }
        return {}
      }
      try { await putBackAside(record.path) } catch (error) { return this.#aside(record.path, error) }
      // Removed by hand while the conversation stayed (History › Worktrees ›
      // Remove): nothing is left to keep, and the branch is, so it is in the
      // state Archive itself would leave, and a return puts it back.
      if (!await access(record.path).then(() => true, () => false)) {
        if (this.#stillKept(record)) return {}
        this.index.worktreeState(record.path, 'removed')
        // A conversation still open on this worktree keeps its branch, and
        // with it the way back (Recreate), however merged it is.
        if (dropMerged && record.branch && !this.index.worktreeInUse(record.path)) await this.#dropMerged(record.root, record.branch)
        return {}
      }
      const runs = this.#runs(record.path)
      if (this.index.worktreeInUse(record.path) || runs) {
        this.index.worktreeState(record.path, 'kept')
        const branch = await branchAt(record.path)
        return { ...kept(runs === 'waits' ? 'a conversation in it waits for your answer' : runs === 'later' ? 'a conversation in it has a message set for later' :
          runs === 'task' ? 'a background task still runs in it' : runs === 'terminal' ? 'a terminal is still open in it' : 'another session still uses it'),
          worktree: { folder: 'stays' as const, branch: branch === undefined ? record.branch : branch, why: runs ? 'running' as const : 'shared' as const } }
      }
      try {
        const test = this.test(runtime, id)
        if (test) await this.verifyTest(test, record.path)
        const removed = await this.removeWorktree(record.path, { stateDir: this.stateDir, onlyOutput: true, trash: untold ? undefined : this.trash, keepDetached: true, dropsMerged: dropMerged,
          ...(test ? { testHash: test.hash } : {}),
          ...this.#asFolder(record) })
        this.index.worktreeState(record.path, 'removed', removed.branch)
        const merged = dropMerged && removed.branch !== null && await this.#dropMerged(record.root, removed.branch)
        const { reports = [] } = removed, worktree: WorktreeFate = { folder: 'removed', branch: removed.branch, ...(merged ? { branchDeleted: true as const } : {}), ...(reports.length ? { reports } : {}) }
        const went = `Its worktree was removed${removed.packages ? ' with its packages and build output' : ''}${merged || !removed.branch ? '' : '; the branch stays'}.`
        return removed.packages || reports.length ? { went: `${went}${reports.length ? ` Its test ${reports.length === 1 ? 'report' : 'reports'} (${reports.join(', ')}) ${reports.length === 1 ? 'is' : 'are'} in the Trash.` : ''}`, worktree } : { worktree }
      } catch (error) {
        // Git failures, unreadable folders and what is the person's own all keep the verb successful.
        if (error instanceof WorktreeAsideError) return { ...this.#aside(record.path, error), worktree: { folder: 'stays' as const, branch: record.branch } }
        this.index.worktreeState(record.path, 'kept')
        const because = error instanceof WorktreeHeldError ? `, because ${whyKept(error.contents)}` : ''
        let branch = await branchAt(record.path)
        // One on no branch is refused before anything in it is read, so it is read here for the notice.
        const held = error instanceof WorktreeHeldError ? heldIn(error.contents)
          : branch === null ? await within(LOOK_MS, lookInto(record.path, false).then(look => look.held), () => ({})) : {}
        if (branch === undefined) branch = record.branch
        return { warning: `The session’s worktree was kept${because}. Check it in Archive on the computer before deleting it.`,
          worktree: { folder: 'stays' as const, branch, ...held, ...(error instanceof WorktreeHeldError && error.trashed.length ? { reports: error.trashed } : {}) } }
      }
    }).finally(() => {
      if (this.index.isDeleted(runtime, id)) this.index.forgetTest(runtime, id)
    })
  }

  /** Its folder is under one of our names and cannot go back yet. It is kept, and the person is told where it is. */
  #aside(path: string, error: unknown): WorktreeCleanup {
    this.index.worktreeState(path, 'kept')
    return { warning: error instanceof Error ? error.message : String(error), ...(error instanceof WorktreeAsideError ? { aside: error.folder } : {}) }
  }

  /** The worktrees whose folder stands under another name, a conversation's in use as well as a kept one (`session/worktreesAside`). */
  async aside(): Promise<HostResult<'session/worktreesAside'>> {
    const found = new Map<string, HostResult<'session/worktreesAside'>[number]>()
    for (const row of this.index.storageWorktrees()) {
      if (row.state === 'removed' || found.has(row.path)) continue
      const folder = await setAsideOf(row.path)
      if (folder) found.set(row.path, { runtime: row.runtime, sessionId: row.id, title: row.title, path: row.path, folder })
    }
    return [...found.values()]
  }

  /** Where the folder of a conversation's worktree stands now. */
  async whereIs(runtime: RuntimeId, id: SessionId): Promise<string> {
    const record = this.index.worktree(runtime, id)
    if (!record || record.state === 'removed') throw new Error('That conversation has no worktree.')
    const folder = await setAsideOf(record.path) ?? await worktreeEntryPath(record.path)
    if (!await lstat(folder).then(info => info.isDirectory(), () => false)) throw new Error(`There is no folder at ${folder}.`)
    return folder
  }

  /**
   * The archive's own deletion: only a merged branch, never forced, and a
   * refusal of any kind (unmerged, checked out elsewhere, a detached main
   * checkout, a commit only its own history has) leaves it where it is without a word, as Archive's default does.
   */
  async #dropMerged(root: string, branch: string): Promise<boolean> {
    try {
      await deleteSessionBranch(root, { name: branch }, { stateDir: this.stateDir, keepsCommits: true, isSession: name => this.#sessionBranchNames(root).has(name) })
      this.#forget(root, branch)
      return true
    } catch { return false /* The branch stays. */ }
  }

  /**
   * The branches of a wrapped Team's lanes, each held to what it was decided on. Each takes its own turn, so that
   * whoever waits for a worktree or the repository meanwhile waits for one deletion. Where one is refused, `again` looks
   * at all that are left in that same turn, and it is tried once more if it still may go.
   */
  async dropLaneBranches(root: string, common: string, branches: readonly BranchGrounds[],
    again: (left: ReadonlySet<string>) => Promise<readonly BranchGrounds[]>): Promise<ReadonlySet<string>> {
    const gone = new Set<string>(), left = new Set(branches.map(({ name }) => name)), off = await gitCommandsOff(root)
    let may = branches
    for (const { name } of branches) {
      const drop = async (): Promise<void> => {
        const branch = may.find(one => one.name === name)
        if (!branch) return
        await dropBranch(root, common, branch, off)
        gone.add(name)
        this.#forget(root, name)
      }
      await this.#serial(() => withGitMutationAt(common, () => drop().catch(async () => { may = await again(left); await drop() })))
        .catch(() => { /* It stays, and the receipt says so. */ })
      left.delete(name)
    }
    return gone
  }

  /** What `cleanup` would find in the way at this folder once the Team's own idle members are archived. */
  async inUse(path: string, team: string): Promise<'conversation' | 'running' | null> {
    const own = new Set(this.index.teamMembers(team).map(row => sessionKey(row.runtime, row.id)))
    if (this.index.everIn(path).some(row => row.listed && !own.has(sessionKey(row.runtime, row.id)))) return 'conversation'
    return await this.runsIn(path) ? 'running' : null
  }

  /** Whether something runs in this folder. A terminal that waits at its prompt does not count: Archive closes it. */
  async runsIn(path: string): Promise<boolean> {
    const kinds = new Set(this.running(path).map(({ kind }) => kind))
    if (kinds.delete('terminal') && !await this.terminals.idle(path)) return true
    return kinds.size > 0
  }

  /** The branch a worktree was on when it was removed. */
  branchLeft(path: string): string | null {
    return this.index.worktreesAt(path).find(row => row.branch !== null)?.branch ?? null
  }

  /** The branches conversations' worktrees in this repository were cut on. */
  #sessionBranchNames(root: string): Map<string, string | null> {
    const names = new Map<string, string | null>()
    for (const row of this.index.storageWorktrees()) {
      if (row.branch && samePath(row.root, root) && !names.get(row.branch)) names.set(row.branch, row.title)
    }
    return names
  }

  #forget(root: string, branch: string): void {
    const roots = new Set(this.index.storageWorktrees().filter(row => row.branch === branch && samePath(row.root, root)).map(row => row.root))
    for (const own of roots) this.index.forgetWorktreeBranch(own, branch)
  }

  /** Session branches in the repository at `root` that no worktree has checked out (`worktree/sessionBranches`). */
  branches(root: string): Promise<SessionBranches> {
    return this.#serial(async () => {
      const main = await repositoryRoot(root)
      if (!main) throw new Error(`${root} is not a git repository.`)
      const names = this.#sessionBranchNames(main)
      const facts = await sessionBranchFacts(main, [...names.keys()], this.stateDir)
      return { root: facts.main, base: facts.base, branches: facts.branches.map(branch => ({ ...branch, conversation: names.get(branch.name) ?? null })) }
    })
  }

  /** `worktree/deleteSessionBranches`: each branch on its own, refusals in words. */
  deleteBranches(params: HostParams<'worktree/deleteSessionBranches'>): Promise<HostResult<'worktree/deleteSessionBranches'>> {
    return this.#serial(async () => {
      const main = await repositoryRoot(params.root)
      if (!main) throw new Error(`${params.root} is not a git repository.`)
      const deleted: string[] = [], refused: { branch: string; reason: string }[] = []
      for (const branch of params.branches) {
        try {
          await deleteSessionBranch(main, branch, { stateDir: this.stateDir, force: params.force === true,
            isSession: name => this.#sessionBranchNames(main).has(name) })
          this.#forget(main, branch.name)
          deleted.push(branch.name)
        } catch (error) { refused.push({ branch: branch.name, reason: error instanceof Error ? error.message : String(error) }) }
      }
      return { deleted, refused }
    })
  }

  /** Whatever became of its conversation: what is counted can be found. What each holds is for its review. */
  kept(): Promise<readonly StorageKeptWorktree[]> {
    return this.#serial(async () => this.index.storageWorktrees().filter(row => row.state === 'kept')
      .map(({ runtime, id, title, path }) => ({ runtime, sessionId: id, title, path })).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  }

  #eligible(params: HostParams<'storage/cleanupPreview'>) {
    const before = Date.now() - params.olderThanDays * 86_400_000
    const excluded = new Set(params.exclude.map(row => JSON.stringify([row.runtime, row.sessionId])))
    return (row: { runtime: RuntimeId; id: SessionId; updatedAt: number | null; pinned: number }) =>
      row.updatedAt !== null && row.updatedAt < before && !row.pinned && !this.live(row.runtime, row.id) &&
      !excluded.has(JSON.stringify([row.runtime, row.id]))
  }

  #inactive(params: HostParams<'storage/cleanupPreview'>, path?: string): IndexedWorktree[] {
    const eligible = this.#eligible(params)
    const byPath = new Map<string, IndexedWorktree | null>()
    for (const row of this.index.storageWorktrees(path)) {
      const key = worktreePathKey(row.path)
      if (row.state !== 'present' || !eligible(row)) byPath.set(key, null)
      else if (!byPath.has(key)) byPath.set(key, row)
    }
    return [...byPath.values()].filter((row): row is IndexedWorktree => row !== null &&
      !this.#runs(row.path) && !this.liveAtPath(row.path) && this.index.storageOwners(row.path).every(eligible))
  }

  cleanupPreview(params: HostParams<'storage/cleanupPreview'>): Promise<HostResult<'storage/cleanupPreview'>> {
    return this.#serial(async () => {
      const candidates: StorageCandidate[] = [], inventories = new Map<string, { key: string; clean: boolean; bytes: number }>()
      const kept: NonNullable<StorageCleanupPreview['kept']>[number][] = []
      await Promise.all(this.#inactive(params).map(row => this.#looks(async () => {
        // Another folder at its path is not this conversation's to offer.
        if (!await assertOwnWorktree(row.path, this.#claim(row)).then(() => true, () => false)) return
        const { runtime, id: sessionId, title, path } = row
        // What cannot be told is never offered, and holds up none of the others.
        try {
          // Taken first: whatever changes while the rest is read no longer fits it at the removal.
          const { contents, key } = await worktreeLook(path)
          if (contents.holds === 'unknown') throw new Error(`It could not be checked, because ${contents.reason}.`)
          const [pending, bytes] = await Promise.all([changesWithCommits(path), diskBytes(path)])
          const clean = isClean(pending)
          inventories.set(path, { key, clean, bytes })
          candidates.push({ runtime, sessionId, title, path, bytes, changes: pending, clean })
        } catch (error) {
          const { code, path: file, message } = error as NodeJS.ErrnoException, name = typeof file === 'string' ? relative(path, file) : ''
          kept.push({ runtime, sessionId, title, path, reason: code === undefined ? message
            : `It could not be checked, because ${name && !name.startsWith('..') ? name.replaceAll('\\', '/') : 'its files'} could not be read.` })
        }
      })))
      const byPath = (a: { path: string }, b: { path: string }): number => a.path < b.path ? -1 : a.path > b.path ? 1 : 0
      candidates.sort(byPath); kept.sort(byPath)
      const hash = createHash('sha256').update(randomUUID())
      for (const [path, inventory] of [...inventories].sort(([a], [b]) => a < b ? -1 : 1)) if (!inventory.clean) hash.update(JSON.stringify([path, inventory.key]))
      const inventoryToken = hash.digest('hex')
      // A token is a host-held confirmation, never an inventory supplied by a client.
      while (this.#cleanups.size >= 20) this.#cleanups.delete(this.#cleanups.keys().next().value!)
      this.#cleanups.set(inventoryToken, { days: params.olderThanDays, at: Date.now(), inventories })
      return { candidates, kept, cleanBytes: candidates.filter(row => row.clean).reduce((sum, row) => sum + row.bytes, 0), inventoryToken }
    })
  }

  cleanupInactive(params: HostParams<'storage/cleanup'>): Promise<HostResult<'storage/cleanup'>> {
    return this.#serial(async () => {
      const shown = this.#cleanups.get(params.inventoryToken)
      if (!shown || shown.days !== params.olderThanDays || Date.now() - shown.at > 15 * 60_000) throw new Error('Review the worktrees before removing them.')
      this.#cleanups.delete(params.inventoryToken)
      let removed = 0, kept = 0, freedBytes = 0
      const refused: { path: string; reason: string }[] = []
      for (const row of this.#inactive(params)) {
        const approved = shown.inventories.get(row.path)
        if (!approved) continue // A newly eligible tree was never shown.
        try {
          await assertOwnWorktree(row.path, this.#claim(row))
          if (!approved.clean && !params.includeDirty) { kept++; continue }
          const dirty = !isClean(await changesWithCommits(row.path))
          if (dirty && (approved.clean || !params.includeDirty)) { kept++; continue }
          const result = await this.removeWorktree(row.path, { stateDir: this.stateDir, keepDetached: true,
            // What goes is what was shown, to the last edit.
            verifyRemoval: async (_entry, at, look) => {
              if ((look?.key ?? await worktreeKey(at)) !== approved.key) throw new Error('The worktree changed since you looked. Review it again.')
              // This list does not name such files, so it is no yes to losing them.
              const partly = dirty ? await partlyInGitAt(at) : null
              if (partly) throw new WorktreePartlyInGitError(partly.files)
            },
            ...(dirty ? { force: true } : { onlyOutput: true }),
            ownedBy: this.#claim(row),
            assertUnused: target => {
              if (!samePath(target, row.path) || !this.#inactive(params, row.path).length) throw new Error('A conversation now uses this worktree.')
            } })
          this.index.worktreeState(row.path, 'removed', result.branch)
          // Every file is the one that was measured for the review.
          removed++; freedBytes += approved.bytes
        } catch (error) { kept++; refused.push({ path: row.path, reason: error instanceof Error ? error.message : String(error) }) }
      }
      refused.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
      return { removed, kept, freedBytes, refused }
    })
  }

  /** An ordinary conversation keeps the physical folder captured at creation; Recreate updates that same binding. */
  reopenFolder(runtime: RuntimeId, id: SessionId): SessionReopenFolder | undefined {
    const saved = this.index.folder(runtime, id)
    if (!saved) return undefined
    const { binding } = saved
    return { historyCwd: saved.cwd, path: binding.path, verify: async () => {
      const observed = await measureWorkspaceFolder(binding.path)
      if (observed.settled === 'value' && sameWorkspaceFolder(observed.value, binding)) return
      if (observed.settled === 'late' || (observed.settled === 'error' && !isMissingWorkspaceFileError(observed.error))) {
        throw new Error(`The conversation folder could not be checked. Try again when ${binding.path} is available.`)
      }
      throw new SessionFolderGoneError(`This conversation's original folder is no longer available (${binding.path}).`, binding.path)
    } }
  }

  prepare(runtime: RuntimeId, id: SessionId, check: () => void = () => {}, reopen?: { cwd?: string }): Promise<Return> {
    return this.#serial(async () => {
      check()
      const record = this.index.worktree(runtime, id)
      if (!record) return {}
      await this.#lookForBranch(record)
      check()
      // It goes on where it is. Only Restore looks for its worktree again: a chat at work is not moved by being opened.
      // The folder is always named, or the agent would go by its own record of where it was.
      const said = this.inMain(runtime, id), there = this.#opensInMain(record) && record.state !== 'removed' && await this.#hasManagedCheckout(record).catch(() => false)
      if (said || this.#opensInMain(record) && !there) {
        const none = record.state === 'removed' || !said ? await this.#noneToMake(record).catch(() => undefined) : there ? undefined : await this.#stillAway(record)
        check()
        const now = none ?? (said && (there || none === null) ? { warning: SETTLED } : null)
        if (now && now.warning !== said) this.#wentToMain(record, now.warning, none?.because)
        const warning = now?.warning ?? said
        return { cwd: record.root, ...(warning ? { warning } : {}) }
      }
      if (record.state === 'removed') {
        return await this.#comeBack(record, check, false).catch((error: unknown) => {
          // Only read, it is shown with the reason.
          if (reopen || !(error instanceof WorktreeStaysAway)) throw error
          return { warning: error.message }
        })
      }
      // It never opens in what else stands there, and says so instead of opening.
      await putBackAside(record.path)
      check()
      const test = this.test(runtime, id)
      if (test) {
        await this.verifyTest(test, reopen?.cwd ?? record.path)
        check()
        return { cwd: test.path }
      }
      if (record.state !== 'present' || !reopen) return {}
      // A reopened agent can still list an old subfolder even after Recreate.
      // Only the host's recorded directory on the same managed checkout may
      // override that listing, including on subsequent ordinary reopens.
      const verified = await this.#hasManagedCheckout(record).catch(() => false)
      check()
      if (!verified) {
        const exists = await access(record.path).then(() => true, () => false)
        check()
        if (!exists) throw new SessionFolderGoneError('The worktree folder no longer exists. Recreate it before reopening.', record.path)
        const gone = goneProjectOf(record.path, record.root)
        throw new Error(gone ? `The project is no longer at ${gone}. This chat’s files are still in ${record.path}.`
          : 'The managed worktree could not be verified. Review it before reopening.')
      }
      const saved = this.index.get(runtime, id)?.cwd
      // Until its agent has heard that it is back here, what it reports can still be the main checkout.
      const back = this.untold(runtime, id) !== null
      if (!back && (!saved || !pathWithin(record.path, saved))) return {}
      const cwd = saved && await this.#usableCwd(record.path, saved) ? saved : record.path
      if (!back && reopen.cwd !== undefined && !samePath(reopen.cwd, cwd)) return {}
      const safe = await this.#usableCwd(record.path, cwd)
      check()
      if (!safe) throw new Error('The managed worktree directory changed. Review it before reopening.')
      if (cwd !== saved) await this.#locate(runtime, id, cwd, check)
      return { cwd }
    })
  }

  /** Says with the conversation's row whether a worktree with no folder has lost its branch too, so none is offered from it. */
  async #lookForBranch({ root, path, branch }: SessionWorktreeRecord): Promise<void> {
    if (!branch) return
    const there = await stat(path).then(info => info.isDirectory(), () => false)
    // A repository that cannot be asked says nothing about its branches.
    this.index.setWorktreeBranchGone(path, !there && !await branchExists(root, branch).catch(() => true))
  }

  /**
   * Restore, and Undo after a removal: the conversation comes back whatever
   * became of its worktree. One that cannot be put back stays as it is, with
   * Git's entry for it, and the conversation opens in the main checkout. For
   * anything but those two presses `mayOpenInMain` is false: the agent would
   * begin to work among the person's own files, so it is refused with the reason.
   * An agent that is `atWork` stays in the folder it is in.
   */
  comeBack(runtime: RuntimeId, id: SessionId, check: () => void, atWork: () => boolean, mayOpenInMain = true): Promise<Return> {
    return this.#serial(async () => {
      check()
      const record = this.index.worktree(runtime, id)
      return record ? this.#comeBack(record, check, mayOpenInMain, atWork) : {}
    })
  }

  /** Why it goes on in the main checkout, as its return said it. */
  inMain(runtime: RuntimeId, id: SessionId): string | undefined {
    return this.index.worktreePlace(runtime, id)?.warning ?? undefined
  }

  /** What the agent of a conversation has to hear with its next message: that it works in another folder than before. */
  untold(runtime: RuntimeId, id: SessionId): string | null {
    return this.index.worktreePlace(runtime, id)?.tell ?? null
  }

  /** The agent has taken it. */
  told(runtime: RuntimeId, id: SessionId, text: string): void {
    const place = this.index.worktreePlace(runtime, id)
    if (place?.tell === text) this.index.setWorktreePlace(runtime, id, place.warning ? { ...place, tell: null } : null)
  }

  #wentToMain({ runtime, id, path, branch, root }: SessionWorktreeRecord, warning: string, because?: string): void {
    const before = this.index.worktreePlace(runtime, id)
    this.index.setWorktreePlace(runtime, id, { warning, tell: before?.warning && !before.tell ? null
      : `This conversation no longer works in its own worktree at ${path}${branch ? ` on the branch ${branch}` : ''}${because ? `, because ${because}` : ''}. It now works in the main checkout at ${root}, which the person and other conversations use too. Look at the branch and at what is changed there before you change, delete or commit anything.` })
  }

  #isBack({ runtime, id, path, branch, root }: SessionWorktreeRecord): void {
    const before = this.index.worktreePlace(runtime, id)
    // An agent that never heard that it was away has nothing to hear now.
    if (before?.warning) this.index.setWorktreePlace(runtime, id, before.tell ? null : { warning: null,
      tell: `This conversation works in its own worktree again, at ${path}${branch ? ` on the branch ${branch}` : ''}. What was changed in the main checkout at ${root} is still there.` })
  }

  async #comeBack(record: SessionWorktreeRecord, check: () => void, mayOpenInMain: boolean, atWork: () => boolean = () => false): Promise<Return> {
    const { runtime, id } = record, test = this.test(runtime, id)
    try {
      // Its agent would go on there and be told that it is in the worktree.
      if (this.inMain(runtime, id) && atWork()) throw new WorktreeStaysAway('its agent is still at work in the main checkout')
      if (record.state !== 'removed') {
        await putBackAside(record.path)
        check()
        if (!this.#opensInMain(record) && await access(record.path).then(() => true, () => false)) {
          if (test) await this.verifyTest(test, record.path)
          check()
          return test ? { cwd: test.path } : {}
        }
      }
      const { cwd, warning, hook, note } = await this.#putBack(runtime, id, record, check, mayOpenInMain && !atWork())
      if (hook && !mayOpenInMain) this.say(runtime, id, hook)
      const says = [warning, ...mayOpenInMain ? [hook, note && `Git’s record of its old folder was put aside. If that folder was only moved, ${note} says how to join the two again.`] : []].filter(Boolean).join(' ')
      return { cwd, ...(says ? { warning: says } : {}) }
    } catch (error) {
      check()
      const aside = error instanceof WorktreeAsideError ? { aside: error.folder } : {}
      const because = error instanceof WorktreeStaysAway ? error.because : error instanceof WorktreeAsideError ? `the files of its worktree are in ${error.folder}`
        : 'its worktree could not be read'
      if (!mayOpenInMain) {
        const archived = this.index.archived(runtime, id)
        throw new WorktreeStaysAway(because, `This conversation ${archived ? 'stays in the archive' : 'cannot go on'}, because ${because}.${
          test ? '' : ` ${archived ? 'Restore it in Settings › Archive' : 'Archive and restore it'} to go on in the main checkout.`}`, { cause: error })
      }
      // A test belongs to its commit and never opens anywhere else. Nor is there a main checkout while the project is away,
      // and an agent that is still at work stays in the folder it is in.
      if (!test && (this.inMain(runtime, id) || !atWork()) && await this.#locate(runtime, id, record.root, check).then(() => true, () => false)) {
        const warning = openedInMain(because)
        this.#wentToMain(record, warning, because)
        return { cwd: record.root, warning, ...aside }
      }
      check()
      return { warning: `This conversation is back without its worktree, because ${because}; ${BACK}`, ...aside }
    }
  }

  /** Its conversation came back without it. It may only be out of reach, so it stays on the list of the kept, where Clear takes one off that is gone. */
  #stillKept(record: SessionWorktreeRecord): boolean {
    return record.state === 'kept' && this.#opensInMain(record)
  }

  #opensInMain({ runtime, id, root }: SessionWorktreeRecord): boolean {
    if (this.test(runtime, id)) return false
    const cwd = this.index.get(runtime, id)?.cwd
    // The agent's own report can have replaced the folder in the index since.
    return this.inMain(runtime, id) !== undefined || !!cwd && samePath(cwd, root)
  }

  /** What keeps a worktree away whose folder is not to be seen, as far as that can be told without making it again. */
  #stillAway(record: SessionWorktreeRecord): Promise<{ readonly because: string; readonly warning: string } | undefined> {
    const away = (because: string) => ({ because, warning: openedInMain(because) })
    return goneWorktree(record.path, this.#claim(record), true).then(gone => gone && ownOf(gone).length ? away(onlyInRecord(ownOf(gone))) : undefined,
      (error: unknown) => error instanceof WorktreeStaysAway ? away(error.because) : undefined)
  }

  /** Why no worktree is to be made for it and the main checkout is its place: its branch is gone, or is checked out there. */
  async #noneToMake({ root, branch }: SessionWorktreeRecord): Promise<{ readonly because: string; readonly warning: string } | null> {
    if (!branch || !await branchExists(root, branch)) return { because: branch ? `its branch ${branch} is gone` : 'its worktree had no branch',
      warning: `The worktree ${branch ? 'branch is gone' : 'had no branch'}; this conversation opens in the main checkout.` }
    const holder = (await list(root, this.stateDir)).find(tree => tree.branch === branch)
    if (holder && !holder.isMain) throw new WorktreeStaysAway(`its branch ${branch} is checked out in ${holder.path}`)
    return holder ? { because: `its branch ${branch} is checked out in the main checkout`,
      warning: `Its branch ${branch} is checked out in the main checkout, so this conversation opens there.` } : null
  }

  async #hasManagedCheckout(record: SessionWorktreeRecord, expectedBranch?: string | null): Promise<boolean> {
    const target = await worktreeEntryPath(record.path)
    const registered = (await list(record.root, this.stateDir)).some(tree =>
      tree.managed && !tree.isMain && samePath(tree.path, target) &&
      (expectedBranch === undefined || tree.branch === expectedBranch))
    if (!registered) return false
    // Git can retain a registration even after the checkout's files are gone.
    const [checkout, project] = await Promise.all([shellCheckoutIdentity(record.path), shellCheckoutIdentity(record.root)])
    return !!checkout && !!project && samePath(checkout.checkoutRoot, target) &&
      samePath(checkout.gitCommonDir, project.gitCommonDir) && !samePath(checkout.gitDir, checkout.gitCommonDir)
  }

  /**
   * The person's own Recreate, for a worktree removed while its conversation
   * stayed (History › Worktrees › Remove): the same put-back an unarchive
   * makes, from the branch git kept, at the same path. Never automatic — a
   * read or a reopen leaves a hand removal alone — and refused, rather than
   * opened in the main checkout, when there is nothing to put back from or the
   * main checkout has the branch, as after Bring it back.
   */
  recreate(runtime: RuntimeId, id: SessionId, check: () => void = () => {}): Promise<{ cwd: string }> {
    return this.#serial(async () => {
      check()
      const record = this.index.worktree(runtime, id)
      if (!record) throw new Error('This conversation has no worktree of its own to recreate.')
      if (record.state !== 'removed') await putBackAside(record.path)
      // `lstat`: a link to nowhere stands there too.
      if (record.state !== 'removed' && await lstat(record.path).then(() => true, () => false)) {
        const own = await this.#hasManagedCheckout(record).catch(() => false) &&
          (!!this.test(runtime, id) || await assertOwnWorktree(record.path, this.#claim(record)).then(() => true, () => false))
        throw new Error(own ? 'The worktree is already there. Reopen the conversation to carry on.'
          : `The worktree cannot be recreated, because something else stands at ${record.path}. Move it, then try again.`)
      }
      check()
      await this.#lookForBranch(record)
      check()
      if (!this.test(runtime, id) && (!record.branch || !await branchExists(record.root, record.branch))) {
        throw new Error(record.branch
          ? `The branch ${record.branch} is gone, so the worktree cannot be recreated. Open a copy in another folder instead.`
          : 'The worktree had no branch, so it cannot be recreated. Open a copy in another folder instead.')
      }
      check()
      const { cwd, hook } = await this.#putBack(runtime, id, record, check, false).catch((error: unknown) => {
        if (!(error instanceof WorktreeStaysAway) || this.test(runtime, id)) return plainly(error)
        throw new Error(`The worktree cannot be recreated, because ${error.because}. Archive and restore this conversation to go on in the main checkout.`, { cause: error })
      })
      if (hook) this.say(runtime, id, hook)
      return { cwd }
    })
  }

  /**
   * Recreates a removed managed worktree from its retained branch; shared by every return path. `hook` says that the
   * project's own hook failed after that.
   */
  async #putBack(runtime: RuntimeId, id: SessionId, record: SessionWorktreeRecord, check: () => void, mayOpenInMain: boolean): Promise<{ readonly cwd: string; readonly warning?: string; readonly hook?: string; readonly note?: string }> {
    const test = this.test(runtime, id)
    let hook: string | undefined, note: string | undefined
    const exists = await access(record.path).then(() => true, () => false) && (!!test || !await clearHalfRestored(record.root, record.path))
    check()
    if (exists) {
      if (test) await this.verifyTest(test, record.path)
      // One that was only out of reach may be on another branch by now, and says itself whose it is.
      const matches = record.state === 'removed' ? await this.#hasManagedCheckout(record, record.branch)
        : await this.#hasManagedCheckout(record) && await assertOwnWorktree(record.path, this.#claim(record)).then(() => true, () => false)
      check()
      if (!matches) throw new WorktreeStaysAway(`something else stands at ${record.path}`, 'The managed worktree path is occupied. Review it before reopening.')
    } else if (test) {
      if (!samePath(record.path, test.path)) throw new Error('The test checkout path changed.')
      await createDetached(record.root, { name: 'test', at: test.hash, stateDir: this.stateDir, restorePath: test.path })
      const { identity } = await readWorkspaceFolder(test.path)
      if (!identity) throw new Error('The restored test checkout identity could not be verified.')
      this.index.restoredTest(runtime, id, identity)
      check()
    } else {
      // Git makes nothing at a path it still has an entry for, nor gives the branch of one to another.
      const takeBack = await forgetGoneWorktree(record.path, this.#claim(record), { toPutBack: true, dropped: record.state !== 'removed', ready: check })
      if (!takeBack) throw new WorktreeStaysAway(`something else stands at ${record.path}`)
      try {
        check()
        const none = await this.#noneToMake(record)
        check()
        if (none && !mayOpenInMain) throw new WorktreeStaysAway(none.because)
        if (none) {
          await this.#locate(runtime, id, record.root, check)
          this.index.rememberWorktree({ ...record, state: 'removed' })
          this.#wentToMain(record, none.warning, none.because)
          return { cwd: record.root, warning: none.warning, note: takeBack.note }
        }
        note = takeBack.note
        const failed = await restore(record.root, record.path, record.branch!, this.stateDir)
        // A hook can print pages, and says last what went wrong.
        if (failed !== null) hook = `Its worktree is back, but a hook of the project failed after that${/^(git did not say why|Command failed)/.test(failed) ? '.'
          : `: ${failed.length > 300 ? `…${failed.slice(-300)}` : failed}`}`
      } catch (error) {
        // Nothing was made, so everything is as it was.
        if (!await lstat(record.path).then(() => true, () => false)) takeBack()
        throw error
      }
      check()
    }
    const old = this.index.get(runtime, id)?.cwd ?? record.path
    // Git restores the branch, which may have never held the old subfolder.
    const cwd = await this.#usableCwd(record.path, old) ? old : record.path
    check()
    const own = nameOf(record), named = this.index.worktreeNames(record.path)
    const names = !exists && named.includes(own) ? named : [own]
    // Only a folder made just now is marked. One found there says itself whose it is.
    if (!exists) {
      await markWorktree(record.path, names)
      this.index.nameWorktree(record.path, names)
      check()
    }
    for (const row of this.index.worktreesAt(record.path)) if (names.includes(nameOf(row))) this.index.rememberWorktree({ ...row, state: 'present' })
    await this.#locate(runtime, id, cwd, check)
    this.#isBack(record)
    return { cwd, ...(hook ? { hook } : {}), ...(note ? { note } : {}) }
  }

  async #locate(runtime: RuntimeId, id: SessionId, cwd: string, check: () => void): Promise<void> {
    const folder = await readWorkspaceFolder(cwd)
    check()
    this.index.setCwd(runtime, id, cwd, folder)
  }

  async #usableCwd(path: string, cwd: string): Promise<boolean> {
    if (!pathWithin(path, cwd)) return false
    const [target, saved] = await Promise.all([worktreeEntryPath(path), realpath(cwd).catch(() => null)])
    return saved !== null && pathWithin(target, saved) && await stat(saved).then(info => info.isDirectory(), () => false)
  }

  preview(runtime: RuntimeId, id: SessionId): Promise<HostResult<'session/worktreePreview'>> {
    return this.#serial(() => this.#preview(this.#kept(runtime, id))).catch(plainly)
  }

  /** Archived, removed or deleted since, and of any agent: what says that it is in use is asked of the folder. */
  #keptRecord(runtime: RuntimeId, id: SessionId): SessionWorktreeRecord {
    const record = this.index.worktree(runtime, id)
    if (!record || record.state !== 'kept') throw new Error('That conversation has no kept worktree.')
    return record
  }

  #kept(runtime: RuntimeId, id: SessionId): SessionWorktreeRecord {
    const record = this.#keptRecord(runtime, id)
    this.#assertUnused(record.path)
    return record
  }

  /** `target` is the folder that would really go; through a link higher up, its conversations are saved under that name. */
  #assertUnused(path: string, target = path): void {
    const runs = this.#runs(path, target)
    if ([path, target].some(folder => this.index.worktreeInUse(folder))) throw new Error('A conversation still uses this worktree. Archive it before discarding.')
    if (runs === 'working') throw new Error('A conversation in this worktree is still working. Stop it before discarding.')
    if (runs === 'waits') throw new Error('A conversation in this worktree waits for your answer. Answer it or stop it before discarding.')
    if (runs === 'later') throw new Error('A conversation in this worktree has a message set for later. Take it back or stop it before discarding.')
    if (runs === 'task') throw new Error('A background task still runs in this worktree. Stop it before discarding.')
    if (runs === 'terminal') throw new Error('A terminal is still open in this worktree. Close it before discarding.')
  }

  /** The kind of what runs in any of these folders: what works first, what only waits next, a terminal last. */
  #runs(...folders: readonly string[]): RunsHere['kind'] | null {
    const kinds = new Set(folders.flatMap(folder => this.running(folder).map(({ kind }) => kind)))
    return (['working', 'waits', 'later', 'task', 'terminal'] as const).find(kind => kinds.has(kind)) ?? null
  }

  /**
   * The conversations a kept worktree is in use by. One on the lists can be
   * opened; what an archived one still runs can be stopped. A terminal of no
   * conversation, or of one that is gone, counts for the worktree's own: its Stop
   * closes the terminals of its folder. `idle`: the terminals there run nothing, so they are left out.
   */
  #usedBy(record: SessionWorktreeRecord, idle: boolean): HostResult<'session/keptWorktreeReview'>['usedBy'] {
    const found = new Map<string, HostResult<'session/keptWorktreeReview'>['usedBy'][number]>()
    const add = (runtime: RuntimeId, sessionId: SessionId, archived: boolean, run?: RunsHere): void => {
      const key = JSON.stringify([runtime, sessionId]), before = found.get(key)?.runs
      // A task or a terminal works, whatever its conversation has set for later. A question comes before all of it.
      const now: RunsUnseen | undefined = run && (run.kind === 'waits' ? { kind: 'waits' } : run.kind === 'later' ? { kind: 'later', at: run.at! } : { kind: 'working' })
      const runs = before && (before.kind === 'waits' || now?.kind !== 'waits' && before.kind === 'working') ? before : now ?? before
      found.set(key, { runtime, sessionId, title: this.index.called(runtime, sessionId), archived, ...(runs ? { runs } : {}) })
    }
    for (const folder of new Set([record.path, canonicalPath(record.path)])) {
      for (const { runtime, id, listed } of this.index.everIn(folder)) if (listed) add(runtime, id, false)
      for (const run of this.running(folder)) {
        if (idle && run.kind === 'terminal') continue
        const { chat } = run, archived = chat && this.index.archived(chat.runtime, chat.sessionId)
        if (chat && archived !== null) add(chat.runtime, chat.sessionId, archived, run)
        else add(record.runtime, record.id, true, run)
      }
    }
    return [...found.values()]
  }

  /** What the list counts by, asked again and again: the index and what runs, no look into a folder, and not in the line of what changes one. */
  keptInUse(): HostResult<'session/keptWorktreesInUse'> {
    const rows = new Map(this.index.storageWorktrees().filter(row => row.state === 'kept').map(row => [row.path, row]))
    return [...rows.values()].map(row => ({ path: row.path, usedBy: this.#usedBy(row, false) })).filter(({ usedBy }) => usedBy.length)
  }

  /** A removal that acts on the folder: whose it may be, and the last look at who is in it. */
  #asFolder(record: SessionWorktreeRecord) {
    const ownedBy = this.#folderClaim(record), shared = ownedBy.names.length > 1
    return { ownedBy, assertUnused: (target: string): void => {
      this.#assertUnused(record.path, target)
      if (shared && !this.#allDone(record)) throw new Error('Another conversation still uses this worktree.')
    } }
  }

  async #archiveEntry(record: SessionWorktreeRecord): Promise<Worktree> {
    const target = await worktreeEntryPath(record.path)
    const entry = (await list(record.root, this.stateDir)).find(tree =>
      tree.managed && !tree.isMain && samePath(tree.path, target))
    if (!entry?.head) throw new Error('The managed worktree could not be verified.')
    return entry
  }

  /** What the batch holds a folder to: this folder, on this branch and commit, with nothing of its own. */
  async #archiveFacts(entry: Worktree) {
    const [{ contents, key }, commit] = await Promise.all([worktreeLook(entry.path, { toShow: true, trash: !!this.trash }),
      // One that cannot be read does not take the rest of the answer with it.
      entry.branch === null ? worktreeEntryOf(entry.path).then(looseCommitAt).catch(() => undefined) : null])
    const own = worstFirst([...contents.changed].sort(), contents.own)
    const unread = contents.reason ?? (commit === undefined ? 'it could not be told which branch has its commit' : undefined)
    return {
      modified: contents.changed.length > 0, own: own.slice(0, OWN_SHOWN), ownCount: own.length, ...(contents.reports ? { reports: contents.reports } : {}),
      ...(unread ? { unread } : {}), ...(contents.otherDisk ? { otherDisk: true as const } : {}),
      holdsRepository: contents.repository, detached: entry.branch === null, ...(commit ? { commit } : {}),
      stamp: contents.holds === 'output' && (entry.branch !== null || commit?.on) ? await this.#stampOf(entry, entry.path, key, commit ?? null) : null,
    }
  }

  /**
   * What was seen, in one word: which folder, on which branch and commit, with
   * which files. It is worked out again at the removal and not looked up, so a
   * review is good for as long as nothing on the disk has changed, however
   * long the person takes, and whatever else was read since.
   */
  async #stampOf(entry: Worktree, folder: string, key: string, commit: WorktreeCommit | null): Promise<string> {
    const identity = await lstat(folder, { bigint: true })
    if (!identity.isDirectory()) throw new Error('The worktree folder changed. Review it again.')
    return createHash('sha256').update(JSON.stringify([entry.path, String(identity.dev), String(identity.ino), entry.head, entry.branch, key, ...(commit ? [commit.on, commit.tag] : [])])).digest('hex')
  }

  async reviewKept(runtime: RuntimeId, id: SessionId): Promise<HostResult<'session/keptWorktreeReview'>> {
    const record = this.#keptRecord(runtime, id)
    const aside = await setAsideOf(record.path)
    if (aside) return { modified: false, own: [], ownCount: 0, unread: `its folder could not be put back at ${record.path}. Its files are in ${aside}`, aside, holdsRepository: false, detached: false, usedBy: [], stamp: null }
    // Asked at every visit, not kept with the reading: another worktree can be put at its path since.
    await assertOwnWorktree(record.path, this.#folderClaim(record))
    // Asked again means looked again. Nothing read before is answered with.
    const facts = await this.#goneFacts(record) ?? await this.#looks(async () => this.#archiveFacts(await this.#archiveEntry(record)))
    if (!samePath(this.#keptRecord(runtime, id).path, record.path)) throw new Error('The worktree changed. Review it again.')
    const folder = canonicalPath(record.path), open = (): boolean => this.running(folder).some(({ kind }) => kind === 'terminal')
    const idle = open() && await this.terminals.idle(folder)
    const usedBy = this.#usedBy(record, idle)
    // Such a terminal is nothing at work, but the folder does not go under it unasked.
    if (!usedBy.length && open()) return { ...facts, usedBy, terminal: { goes: facts.stamp !== null && this.terminals.closingTakesFolder() }, stamp: null }
    return { ...facts, usedBy, stamp: usedBy.length ? null : facts.stamp }
  }

  /** What the review says of one whose folder is not there, or null while something is. */
  async #goneFacts(record: SessionWorktreeRecord): Promise<Omit<HostResult<'session/keptWorktreeReview'>, 'usedBy'> | null> {
    const facts = { modified: false, own: [] as readonly string[], ownCount: 0, holdsRepository: false, detached: false, stamp: null }
    try {
      const gone = await goneWorktree(record.path, this.#folderClaim(record))
      if (!gone) return null
      // The commit it was at is said by itself, as for any other.
      const { commit, own } = gone
      return { ...facts, gone: true as const, own: own.slice(0, OWN_SHOWN), ownCount: own.length, detached: !!commit, ...(commit ? { commit } : {}), stamp: ownOf(gone).length ? null : GONE }
    } catch (error) {
      if (!(error instanceof WorktreeStaysAway)) throw error
      return { ...facts, unread: error.because }
    }
  }

  /** Takes one whose folder is gone off the list, with Git's entry for it and nothing else. False while something stands there. */
  async #forgetGone(record: SessionWorktreeRecord): Promise<boolean> {
    const { ownedBy, assertUnused } = this.#asFolder(record)
    const went = await forgetGoneWorktree(record.path, ownedBy, { ready: () => {
      if (!samePath(this.#keptRecord(record.runtime, record.id).path, record.path)) throw new Error('The worktree changed.')
      assertUnused(record.path)
    } }).catch((error: unknown) => { throw error instanceof WorktreeStaysAway ? new Error(`The worktree stays in the list, because ${error.because}.`, { cause: error }) : error })
    if (went) this.index.worktreeState(record.path, 'removed')
    return went !== false
  }

  discardIgnored(runtime: RuntimeId, id: SessionId, stamp: string): Promise<void> {
    const asked = this.index.worktree(runtime, id)
    if (!asked) return Promise.reject(new Error('That conversation has no kept worktree.'))
    return this.#beside(asked.path, async () => {
      // Another window was quicker. Gone is what was asked for.
      const now = this.index.worktree(runtime, id)
      if (now?.state === 'removed' && !await access(now.path).then(() => true, () => false)) return
      const record = this.#keptRecord(runtime, id)
      this.#assertUnused(record.path)
      if (await this.#forgetGone(record)) return
      const { ownedBy, assertUnused } = this.#asFolder(record)
      let commit: WorktreeCommit | null = null
      const removed = await this.removeWorktree(record.path, { stateDir: this.stateDir, keepDetached: true, onlyOutput: true, trash: this.trash, ownedBy,
        // The first answer is held to the stamp, and the last one to the first.
        assertCommit: now => { assertSameCommit(commit ??= now, now) },
        verifyRemoval: async (entry, at, look) => {
          if (await this.#stampOf(entry, at.folder, look!.key, commit) !== stamp) throw new Error('The worktree changed. Review it again.')
        },
        assertUnused: target => {
          if (!samePath(this.#keptRecord(runtime, id).path, record.path)) throw new Error('The worktree changed.')
          assertUnused(target)
        },
      })
      this.index.worktreeState(record.path, 'removed', removed.branch)
    }).catch(plainly)
  }

  discardStatus(runtime: RuntimeId, id: SessionId, path: string): Promise<HostResult<'session/discardWorktreeStatus'>> {
    return this.#serial(async () => {
      const record = this.index.worktree(runtime, id)
      if (!record || !samePath(record.path, path)) return 'unknown'
      if (record.state === 'removed') return 'removed'
      return await access(record.path).then(() => 'kept', () => 'unknown')
    })
  }

  async #preview(record: SessionWorktreeRecord): Promise<HostResult<'session/worktreePreview'>> {
    await assertOwnWorktree(record.path, this.#claim(record))
    const gone = await this.#goneFacts(record)
    if (gone) {
      if (!gone.stamp) throw new Error(`The worktree stays in the list, because ${gone.unread ?? onlyInRecord(ownOf(gone))}.`)
      const stamp = randomUUID()
      this.#previews.set(JSON.stringify([record.runtime, record.id]), { path: record.path, inventory: GONE, commits: '', partlyInGit: undefined, commit: null, stamp })
      return { changes: NOTHING, stamp, holdsRepository: false, gone: true, ...(gone.commit ? { commit: gone.commit } : {}) }
    }
    await assertNoOtherDisk(record.path)
    // One reading for the question and its stamp: what the list names, files inside submodules
    // included, is what the discard is held to. A save after it no longer matches the stamp.
    const held = await inventory(record.path, { exactIgnored: true, allChanges: true, allIgnored: true })
    const at = await worktreeEntryOf(record.path)
    const [found, history, commit] = await Promise.all([changes(record.path, held, { toAsk: true }), commitsOnlyAt(at), looseCommitAt(at)]), pending = withCommits(found, history)
    const stamp = randomUUID()
    const approved = { path: record.path, inventory: held.stateId, commits: commitsMeant(history), partlyInGit: pending.partlyInGit?.id, commit, stamp }
    this.#previews.set(JSON.stringify([record.runtime, record.id]), approved)
    // Stamp is bound to the conversation as well as the full, uncapped inventory.
    return { changes: pending, stamp, holdsRepository: held.holdsRepository === true, ...(commit ? { commit } : {}) }
  }

  discard(runtime: RuntimeId, id: SessionId, stamp: string): Promise<HostResult<'session/discardWorktree'>> {
    return this.#serial(async () => {
      const record = this.#kept(runtime, id)
      const key = JSON.stringify([runtime, id])
      const approved = this.#previews.get(key)
      if (!approved || approved.stamp !== stamp || !samePath(approved.path, record.path)) throw new Error('Review the worktree before discarding it.')
      this.#previews.delete(key)
      if (await this.#forgetGone(record)) return { discarded: true }
      if (approved.inventory !== (await inventory(record.path, { exactIgnored: true })).stateId || approved.commits !== commitsMeant(await commitsOnlyAt(await worktreeEntryOf(record.path)))
        || !isDeepStrictEqual(approved.commit, await looseCommitAt(await worktreeEntryOf(record.path)))
        || (await partlyInGitAt(await worktreeEntryOf(record.path)))?.id !== approved.partlyInGit) {
        return { discarded: false, preview: await this.#preview(record) }
      }
      // Discard and confirmed dirty Storage cleanup are the two lifecycle paths that force removal.
      const removed = await this.removeWorktree(record.path, { stateDir: this.stateDir, force: true, keepDetached: true,
        ownedBy: this.#claim(record),
        assertCommit: now => { assertSameCommit(approved.commit, now) },
        verifyRemoval: async (_entry, at) => {
          if ((await inventory(at.folder, { exactIgnored: true, entry: at.entry })).stateId !== approved.inventory || commitsMeant(await commitsOnlyAt(at)) !== approved.commits || (await partlyInGitAt(at))?.id !== approved.partlyInGit) throw new Error('The worktree changed. Review it again before discarding.')
        },
        assertUnused: target => { this.#assertUnused(this.#kept(runtime, id).path, target) } })
      this.index.worktreeState(record.path, 'removed', removed.branch)
      return { discarded: true }
    }).catch(plainly)
  }
}
