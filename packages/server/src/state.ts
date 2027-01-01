import { randomUUID } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { gitWritePreferences, HOST_APPROVALS_FOLDERS_PREFERENCE, lanePreferences, type ApprovalsFoldersSnapshot } from '@harnessdesk/protocol'
import { withoutAccountRules } from './carry-on/retired-rules.js'
import { isManagedChatFolder } from './chats.js'
import { sameFolderIdentity, unpackedInto } from './folder-identity.js'
import { HomeFileReadError, readHomeFile, setFileAside, writeHomeFile } from './home-file.js'
import { isWithinPath } from './path-confinement.js'

/**
 * HarnessDesk-side persistence.
 *
 * Deliberately small. Codex owns thread history in `~/.codex`, and shadowing it
 * would mean two stores that can disagree. What lives here is only what Codex
 * has no opinion about: which workspaces the user opened, and UI preferences.
 *
 * The file is versioned and its objects carry stable opaque ids — the
 * installation and each workspace get one on first sight and keep it through
 * renames and edits. Nothing local uses the ids yet; they exist so that a
 * later phase attaching anything to "this install" or "this workspace" has a
 * name that survives a move, instead of a path that was never one. For the
 * same reason the store refuses to open a file stamped by a newer format:
 * proceeding would rewrite tomorrow's schema as today's, which is a quiet way
 * to destroy exactly the state a downgrade was supposed to keep.
 */

/**
 * The preferences with the folders remembered as Allow without asking held to
 * the saved projects. A project removed from the list (or dropped off its end)
 * forgets the choice, so adding it again starts asking; a write naming a
 * folder that is not a saved project keeps nothing for it.
 */
const keptApprovalsFolders = (preferences: Record<string, unknown>, workspaces: readonly { readonly path: string }[]): Record<string, unknown> => {
  const raw = preferences[HOST_APPROVALS_FOLDERS_PREFERENCE]
  if (raw === undefined) return preferences
  const listed = new Set(workspaces.map((entry) => entry.path))
  const kept = Array.isArray(raw) ? [...new Set(raw.filter((one): one is string => typeof one === 'string' && listed.has(one)))] : []
  return Array.isArray(raw) && kept.length === raw.length ? preferences : { ...preferences, [HOST_APPROVALS_FOLDERS_PREFERENCE]: kept }
}

/** A shell grant captured at workspace open; live Git metadata may only invalidate it. */
export interface ShellProjectIdentity {
  readonly project: string
  readonly checkoutRoot: string
  readonly gitCommonDir: string | null
}

export interface WorkspaceRecord {
  readonly path: string
  readonly name: string
  readonly lastOpenedAt: number
  /** Opaque and minted once; survives renames, moves and schema migrations. */
  readonly id?: string
  /**
   * `path`, with every symlink resolved, as `#openWorkspace` found it the
   * moment this folder was last opened — a comparison key (#907, #943)
   * and the opened location bound to `shellIdentity`. Recorded here, rather than
   * resolved again whenever the recent list is read, so `workspace/recent`
   * never has to make a filesystem call per remembered entry: absent on a
   * record from before this field existed. Recovery can fill it for the most
   * recent directly spelled directory; an old alias requires an explicit open.
   */
  readonly realPath?: string
  /** Filesystem object identity observed at the same open or direct-directory recovery. */
  readonly folderIdentity?: string
  /** Host-owned identity; old records need an explicit workspace open or Team start before granting shell access. */
  readonly shellIdentity?: ShellProjectIdentity
  /**
   * Listed by a restored backup and not opened on this machine since. Such a
   * row groups conversations in the sidebar and nothing more: it is never
   * recovered as the latest folder, never vouches for a linked repository, and
   * grants no folder or shell access until the person opens it, which replaces
   * the row with a measured one.
   */
  readonly fromBackup?: true
  /** The person added it as a project. Kept when a chat or a Team opens it again; it goes when the project is removed. */
  readonly added?: true
}

/** What a backup carries for one project: where it was, what it was called, when it was last opened. */
export interface PortableWorkspace {
  readonly path: string
  readonly name: string
  readonly lastOpenedAt: number
}

export interface AppState {
  workspaces: WorkspaceRecord[]
  preferences: Record<string, unknown>
}

/** The physical folder captured by a successful open, if this record has one. */
export const savedWorkspaceFolder = (entry: WorkspaceRecord): string | undefined =>
  typeof entry.realPath === 'string' && isAbsolute(entry.realPath) ? entry.realPath : undefined

/** A saved physical pathname can locate a directory. Its filesystem identity distinguishes a replacement. */
export const savedWorkspaceBinding = (entry: WorkspaceRecord) => {
  const path = savedWorkspaceFolder(entry)
  return path && typeof entry.folderIdentity === 'string' && entry.folderIdentity
    ? { path, identity: entry.folderIdentity } : undefined
}

/** Bumped only when an older build could no longer read the file truthfully. */
const FORMAT = 1

/** The most projects the list remembers; the managed chats folder is not counted, and this desk's own worktrees are counted apart. */
const WORKSPACE_LIMIT = 50

const EMPTY: AppState = { workspaces: [], preferences: {} }

export const defaultStateDir = (): string =>
  process.env['HARNESSDESK_HOME'] ?? join(homedir(), '.harnessdesk')

export class StateStore {
  #state: AppState = { workspaces: [], preferences: {} }
  // Only an explicit removal should stop the window from restoring its folder.
  readonly #forgottenWorkspaces = new Map<string, WorkspaceRecord>()
  // Pushed off the full list, not removed: a window can still be on one, under the name it was opened by.
  readonly #displacedWorkspaces = new Map<string, WorkspaceRecord>()
  #installId: string | null = null
  #loaded = false
  #refused = false
  #writes: Promise<void> = Promise.resolve()
  readonly #chatRootsEpoch = randomUUID()
  #chatRootsRevision = 0
  readonly #chatRootsListeners = new Set<(snapshot: { epoch: string; revision: number; roots: string[] }) => void>()

  chatRootsSnapshot(): { epoch: string; revision: number; roots: string[] } {
    const raw = this.#state.preferences['managedChatFolders']
    return { epoch: this.#chatRootsEpoch, revision: this.#chatRootsRevision,
      roots: Array.isArray(raw) ? [...new Set(raw.filter((root): root is string => typeof root === 'string'))] : [] }
  }

  onChatRootsChanged(listener: (snapshot: { epoch: string; revision: number; roots: string[] }) => void): () => void {
    this.#chatRootsListeners.add(listener)
    return () => { this.#chatRootsListeners.delete(listener) }
  }

  readonly #approvalsEpoch = randomUUID()
  #approvalsRevision = 0
  readonly #approvalsListeners = new Set<(snapshot: ApprovalsFoldersSnapshot) => void>()

  /**
   * The saved projects whose next conversation from the composer starts on
   * Allow without asking, ordered within one store lifetime so a window can
   * tell a newer answer from an older one.
   */
  approvalsSnapshot(): ApprovalsFoldersSnapshot {
    const raw = this.#state.preferences[HOST_APPROVALS_FOLDERS_PREFERENCE]
    return { epoch: this.#approvalsEpoch, revision: this.#approvalsRevision,
      folders: Array.isArray(raw) ? raw.filter((one): one is string => typeof one === 'string') : [] }
  }

  onApprovalsChanged(listener: (snapshot: ApprovalsFoldersSnapshot) => void): () => void {
    this.#approvalsListeners.add(listener)
    return () => { this.#approvalsListeners.delete(listener) }
  }

  /** Tells every window when a change of any kind moved the list. */
  #announceApprovals(before: readonly string[]): void {
    const after = this.approvalsSnapshot().folders
    if (before.length === after.length && before.every((one, index) => one === after[index])) return
    this.#approvalsRevision += 1
    const snapshot = this.approvalsSnapshot()
    for (const listener of this.#approvalsListeners) {
      try { listener(snapshot) } catch { /* Observers cannot refuse the change. */ }
    }
  }

  /**
   * Adds or removes one saved project, read and changed in one step so two
   * windows changing different projects (or the same one) never write over
   * each other. A folder that is not a saved project is not kept.
   */
  async rememberApprovalsFolder(path: string, allow: boolean): Promise<ApprovalsFoldersSnapshot> {
    const before = this.approvalsSnapshot().folders
    const others = before.filter((one) => one !== path)
    const next = allow && this.#state.workspaces.some((entry) => entry.path === path) ? [...others, path] : others
    this.#state = { ...this.#state, preferences: keptApprovalsFolders({ ...this.#state.preferences, [HOST_APPROVALS_FOLDERS_PREFERENCE]: next }, this.#state.workspaces) }
    this.#announceApprovals(before)
    // The answer is this change's own list; a later one is told separately.
    const changed = this.approvalsSnapshot()
    await this.#persist()
    return changed
  }

  constructor(private readonly file: string = join(defaultStateDir(), 'state.json')) {}
  /** Where this desk makes worktrees, by every name it has: one is listed by its physical path, and either folder may be a link. */
  #worktreeRoots: readonly string[] = []

  /** The directory everything HarnessDesk persists lives under — worktrees included. */
  get directory(): string {
    return dirname(this.file)
  }

  /**
   * Whether a folder is a worktree this desk made for a conversation. Opening
   * one lists it, as opening a project does, but it is never a project of the
   * person's: counted as one, fifty conversations pushed out every project
   * they had not opened since, and its Approvals choice with it.
   */
  #ownWorktree(path: string): boolean {
    return [join(this.directory, 'worktrees'), ...this.#worktreeRoots].some(root => path !== root && isWithinPath(root, path))
  }

  /**
   * What a window is told of a saved folder that is one of this desk's worktrees, by either name it was saved
   * with: it stays in the list, for its folder's sake, and is no project. Answered, never saved. One the person
   * added as a project is theirs wherever it lies.
   */
  deskWorktreeMark(entry: Pick<WorkspaceRecord, 'path' | 'realPath' | 'added'>): { readonly deskWorktree?: true } {
    if (entry.added) return {}
    const folder = savedWorkspaceFolder(entry as WorkspaceRecord)
    return this.#ownWorktree(entry.path) || (folder !== undefined && this.#ownWorktree(folder)) ? { deskWorktree: true } : {}
  }

  /** This installation's opaque name, minted on first load and then permanent. */
  get installId(): string {
    if (!this.#installId) throw new Error('The state store has not been loaded yet.')
    return this.#installId
  }

  async load(): Promise<AppState> {
    if (this.#loaded) return this.#state
    // A desk that could not read its settings does not start: everything it showed would be a guess.
    const unreadable = (error: unknown): Error => {
      this.#refused = true
      return Object.assign(error instanceof Error ? error : new HomeFileReadError(this.file, error), { code: 'STATE_FILE_UNREADABLE' })
    }
    const raw = await readHomeFile(this.file).catch(error => { throw unreadable(error) })
    this.#refused = false
    this.#worktreeRoots = await Promise.all([
      realpath(this.directory).then(home => join(home, 'worktrees')), realpath(join(this.directory, 'worktrees')),
    ].map(root => root.catch(() => join(this.directory, 'worktrees'))))
    let minted = false
    try {
      const parsed = (raw === undefined ? EMPTY : JSON.parse(raw)) as Partial<AppState> & {
        version?: unknown
        installId?: unknown
      } | null
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new TypeError('Not the settings')
      if (typeof parsed.version === 'number' && parsed.version > FORMAT) {
        // Refusing is the point: opening would rewrite tomorrow's schema as
        // today's on the next persist. The file is left exactly as it is.
        this.#refused = true
        throw new Error(
          `${this.file} was written by a newer HarnessDesk (format ${parsed.version}; this build reads ${FORMAT}). ` +
            'Update HarnessDesk, or move the file aside to start fresh — opening it here would rewrite it as the older format.',
        )
      }
      // Every settings file has held one or the other from the first. One with neither, or with something else in their
      // place, is another file: to read it as no projects and no settings would write exactly that over it.
      const list = parsed.workspaces as unknown, chosen = parsed.preferences as unknown
      if ((list === undefined && chosen === undefined) || (list !== undefined && !Array.isArray(list)) ||
        (chosen !== undefined && (typeof chosen !== 'object' || chosen === null || Array.isArray(chosen)))) throw new TypeError('Not the settings')
      this.#installId = typeof parsed.installId === 'string' && parsed.installId !== '' ? parsed.installId : null
      const rawWorkspaces = Array.isArray(parsed.workspaces) ? parsed.workspaces : []
      const workspaces: WorkspaceRecord[] = rawWorkspaces.filter(
        (entry): entry is WorkspaceRecord =>
          typeof entry === 'object' &&
          entry !== null &&
          typeof (entry as { path?: unknown }).path === 'string' &&
          (entry as { path: string }).path !== '',
      )
      // Archiving a conversation removes its worktree and Restore makes it again. Nothing of a removed one is left to
      // list, except where the window was left: it says there that the folder is gone.
      const left = await Promise.all(workspaces.map(async (entry, index) => index === 0 || entry.added || !this.#ownWorktree(entry.path) ||
        await lstat(entry.path).then(() => true, (error: NodeJS.ErrnoException) => error.code !== 'ENOENT')))
      const listed = workspaces.filter((_, index) => left[index])
      const preferences = typeof parsed.preferences === 'object' && parsed.preferences !== null
        ? withoutAccountRules(parsed.preferences as Record<string, unknown>)
        : {}
      this.#state = { workspaces: listed, preferences: listed.length < workspaces.length ? keptApprovalsFolders(preferences, listed) : preferences }
    } catch (error) {
      if (this.#refused) throw error
      // Damaged: the desk starts new, and what the file held stays beside it.
      try { setFileAside(this.file) } catch (failure) { throw unreadable(failure) }
      this.#state = { ...EMPTY, workspaces: [], preferences: {} }
    }
    if (!this.#installId) {
      this.#installId = randomUUID()
      minted = true
    }
    // Entries from before ids existed get theirs on first load.
    if (this.#state.workspaces.some((entry) => typeof entry.id !== 'string' || entry.id === '')) {
      this.#state = {
        ...this.#state,
        workspaces: this.#state.workspaces.map((entry) =>
          typeof entry.id === 'string' && entry.id !== '' ? entry : { ...entry, id: randomUUID() },
        ),
      }
      minted = true
    }
    this.#loaded = true
    // One write makes every minted id durable; without it each launch would
    // mint anew, which is the opposite of an identity.
    if (minted) await this.#persist().catch(() => {})
    return this.#state
  }

  get state(): AppState {
    return this.#state
  }

  /** Add the first measured directory identity without reopening a recent project or changing its recency. */
  async rememberWorkspaceFolder(entry: WorkspaceRecord, path: string, identity: string): Promise<WorkspaceRecord | undefined> {
    let saved: WorkspaceRecord | undefined
    await this.#enqueue(async () => {
      if (this.#state.workspaces[0] !== entry || entry.folderIdentity) return
      const restored = { ...entry, realPath: path, folderIdentity: identity }
      const withFolder = (): AppState => ({
        ...this.#state, workspaces: this.#state.workspaces.map(row => row === entry ? restored : row),
      })
      await this.#write(withFolder())
      // A different window may have explicitly reopened or forgotten this exact row during the write.
      if (this.#state.workspaces[0] === entry) {
        this.#state = withFolder()
        saved = restored
      }
    })
    return saved
  }

  /** An older folder was unpacked into a project's own: its earlier birth is saved, so that a later one is another folder. */
  async keepFolderBirth({ path, identity }: { readonly path: string; readonly identity?: string }): Promise<void> {
    const moved = this.#state.workspaces.filter(entry => savedWorkspaceFolder(entry) === path && unpackedInto(entry.folderIdentity, identity))
    if (moved.length === 0) return
    // In place: it is the same project, and whoever is reading it now must still find it.
    for (const entry of moved) Object.assign(entry, { folderIdentity: identity })
    await this.#persist()
  }

  /** A project that was opened without Git has been given its own: it is saved with that. In place, for the reason above. */
  async keepProjectGit(entry: WorkspaceRecord, now: ShellProjectIdentity): Promise<void> {
    if (!this.#state.workspaces.includes(entry)) return
    Object.assign(entry, { shellIdentity: now })
    await this.#persist()
  }

  async setPreferences(patch: Record<string, unknown>): Promise<void> {
    const checked = Object.hasOwn(patch, 'lanes') ? { ...patch, lanes: lanePreferences(patch['lanes']) } : patch
    if (Object.hasOwn(checked, 'gitWrites')) {
      const raw = { ...(this.#state.preferences['gitWrites'] as object ?? {}), ...(checked['gitWrites'] as object ?? {}) } as { projects?: unknown }
      const projects = raw?.projects && typeof raw.projects === 'object' && !Array.isArray(raw.projects)
        ? Object.fromEntries(Object.entries(raw.projects).filter(([, value]) => ['inherit', 'ask', 'redirect', 'off'].includes(String(value)))) : {}
      checked['gitWrites'] = { ...gitWritePreferences(raw), projects }
    }
    const before = this.chatRootsSnapshot().roots
    const approvals = this.approvalsSnapshot().folders
    const merged = withoutAccountRules({ ...this.#state.preferences, ...checked })
    this.#state = { ...this.#state, preferences: Object.hasOwn(checked, HOST_APPROVALS_FOLDERS_PREFERENCE) ? keptApprovalsFolders(merged, this.#state.workspaces) : merged }
    this.#announceApprovals(approvals)
    const after = this.chatRootsSnapshot().roots
    if (before.length !== after.length || before.some((root, index) => root !== after[index])) {
      this.#chatRootsRevision += 1
      const snapshot = this.chatRootsSnapshot()
      for (const listener of this.#chatRootsListeners) {
        try { listener(snapshot) } catch { /* Observers cannot refuse the preference write. */ }
      }
    }
    await this.#persist()
  }

  /**
   * Records a workspace as most-recently-opened, keeping the list deduped.
   * The entry's id outlives the touch: a re-opened folder keeps the identity
   * it was first given, whatever else about the record changed.
   */
  async touchWorkspace(record: WorkspaceRecord): Promise<WorkspaceRecord[]> {
    this.#forgottenWorkspaces.delete(resolve(savedWorkspaceFolder(record) ?? record.path))
    const existing = this.#state.workspaces.find((entry) => entry.path === record.path)
    const previous = existing && savedWorkspaceFolder(existing)
    const destination = savedWorkspaceFolder(record)
    const rebound = previous !== undefined && destination !== undefined && relative(previous, destination) !== ''
    const replaced = existing?.folderIdentity && record.folderIdentity && !sameFolderIdentity(existing.folderIdentity, record.folderIdentity)
    const id = record.id ?? (rebound || replaced ? undefined : existing?.id) ?? randomUUID()
    // Other windows may still have the old target open. Keep its original admission, id and recency.
    const retain = rebound && previous !== existing?.path && !this.#state.workspaces.some(entry => entry.path === previous)
    const others = this.#state.workspaces.flatMap(entry => {
      if (entry.path !== record.path) return [entry]
      return entry === existing && retain ? [{ ...entry, path: previous, name: basename(previous) || previous }] : []
    })
    // A different folder at this path (another clone, or the path now leading
    // elsewhere) is given a new id, and is not the one the person chose Allow
    // for: the Approvals choice goes with the old id. An entry saved before ids
    // existed is given its first one without being a different folder.
    const replacedFolder = existing !== undefined && (Boolean(rebound || replaced) || (existing.id !== undefined && id !== existing.id))
    let keptChat = false, projects = 0, worktrees = 0
    const added = record.added ?? existing?.added
    const workspaces = [{ ...record, id, ...(added ? { added } : {}) }, ...others].filter(entry => {
      if (!entry.added && this.#ownWorktree(entry.path)) return ++worktrees <= WORKSPACE_LIMIT
      if (!isManagedChatFolder(this, entry.path)) return ++projects <= WORKSPACE_LIMIT
      if (keptChat) return false
      keptChat = true
      return true
    })
    this.#displacedWorkspaces.delete(record.path)
    for (const entry of others) {
      if (workspaces.includes(entry) || isManagedChatFolder(this, entry.path)) continue
      this.#displacedWorkspaces.delete(entry.path)
      this.#displacedWorkspaces.set(entry.path, entry)
    }
    const approvals = this.approvalsSnapshot().folders
    const kept = replacedFolder ? workspaces.filter((entry) => entry.path !== record.path) : workspaces
    this.#state = { ...this.#state, workspaces, preferences: keptApprovalsFolders(this.#state.preferences, kept) }
    this.#announceApprovals(approvals)
    await this.#persist()
    return this.#state.workspaces
  }

  /**
   * The projects list as a backup carries it: path, name and recency only.
   * The folder identity, physical path and shell grant were measured on this
   * machine and mean nothing on another; the managed chats folder and the
   * desk's worktrees are this machine's own.
   */
  portableWorkspaces(): PortableWorkspace[] {
    return this.#state.workspaces
      .filter(entry => isAbsolute(entry.path) && !isManagedChatFolder(this, entry.path) && !this.#ownWorktree(entry.path))
      .map(({ path, name, lastOpenedAt }) => ({
        path,
        name: typeof name === 'string' && name !== '' ? name : basename(path) || path,
        lastOpenedAt: typeof lastOpenedAt === 'number' && Number.isFinite(lastOpenedAt) ? lastOpenedAt : 0,
      }))
  }

  /**
   * Adds the projects a backup listed, after every project already here, and
   * never over one: a path this machine already lists is skipped, as is
   * anything that is not an absolute path, and anything past the list's cap.
   * Each restored row is marked `fromBackup`, so it lists conversations but
   * grants nothing until the person opens it.
   */
  async restoreWorkspaces(raw: unknown): Promise<{ restored: number; skipped: number }> {
    const entries = Array.isArray(raw) ? raw : []
    let skipped = 0
    const listed = this.#state.workspaces.filter(entry => !isManagedChatFolder(this, entry.path) && (entry.added || !this.#ownWorktree(entry.path))).length
    const added: WorkspaceRecord[] = []
    for (const entry of entries) {
      const { path, name, lastOpenedAt } = (entry ?? {}) as Partial<Record<keyof PortableWorkspace, unknown>>
      if (typeof path !== 'string' || path === '' || path.length > 4096 || path.includes('\0') || !isAbsolute(path) ||
        isManagedChatFolder(this, path) ||
        this.#state.workspaces.some(row => row.path === path) || added.some(row => row.path === path) ||
        listed + added.length >= WORKSPACE_LIMIT) {
        skipped += 1
        continue
      }
      added.push({
        path,
        name: typeof name === 'string' && name.trim() !== '' && name.length <= 1_000 ? name : basename(path) || path,
        lastOpenedAt: typeof lastOpenedAt === 'number' && Number.isFinite(lastOpenedAt) ? lastOpenedAt : 0,
        id: randomUUID(),
        fromBackup: true,
      })
    }
    if (added.length > 0) {
      this.#state = { ...this.#state, workspaces: [...this.#state.workspaces, ...added] }
      await this.#persist()
    }
    const restored = added.length
    return { restored, skipped }
  }

  forgottenWorkspace(path: string): WorkspaceRecord | undefined {
    return this.#forgottenWorkspaces.get(resolve(path))
  }

  /** The projects a window can still be on: those listed, then those the full list pushed off, latest first. */
  knownWorkspaces(): WorkspaceRecord[] {
    return [...this.#state.workspaces, ...[...this.#displacedWorkspaces.values()].reverse()]
  }

  /** Drops a folder from the opened list. The folder itself is untouched. */
  async forgetWorkspace(path: string): Promise<WorkspaceRecord[]> {
    // One the full list pushed off can still be removed by a window that shows it.
    const removed = this.knownWorkspaces().find(entry => entry.path === path) ?? { path, name: basename(path) || path, lastOpenedAt: 0 }
    this.#displacedWorkspaces.delete(path)
    const workspaces = this.#state.workspaces.filter((entry) => entry.path !== path)
    const folderOf = (entry: WorkspaceRecord) => resolve(savedWorkspaceFolder(entry) ?? entry.path)
    const folder = folderOf(removed)
    // Listed under another name too, the folder is still a project.
    if (!workspaces.some(entry => folderOf(entry) === folder)) this.#forgottenWorkspaces.set(folder, removed)
    const approvals = this.approvalsSnapshot().folders
    this.#state = {
      ...this.#state,
      workspaces,
      // Removing the project forgets its Approvals choice.
      preferences: keptApprovalsFolders(this.#state.preferences, workspaces),
    }
    this.#announceApprovals(approvals)
    await this.#persist()
    return this.#state.workspaces
  }

  #enqueue(write: () => Promise<void>): Promise<void> {
    const next = this.#writes.then(write)
    this.#writes = next.catch(() => {})
    return next
  }

  #persist(): Promise<void> {
    return this.#enqueue(() => this.#write(this.#state))
  }

  async #write(state: AppState): Promise<void> {
    if (this.#refused) throw new Error('The state file was refused at load and will not be written.')
    const snapshot = JSON.stringify(
      { version: FORMAT, installId: this.#installId, ...state },
      null,
      2,
    )
    await writeHomeFile(this.file, `${snapshot}\n`)
  }
}
