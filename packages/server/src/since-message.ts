import { createHash, randomUUID } from 'node:crypto'
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, rm, stat, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'

import type { RuntimeId, SessionId } from '@harnessdesk/protocol'

import { gitMergeDriversOff } from './git-hardening.js'
import { readGit, withTree, type TreeView } from './git-read.js'
import { atomicJson } from './goals/store.js'
import { isCommitId } from './review-base.js'

/**
 * What a conversation did since the person's last message, committed or not,
 * and which commits are its own.
 *
 * A turn records the edits its agent reports, not what the folder held before
 * and after: a command that writes a file, or a commit, is in none of them. So
 * at the press of Send the desk notes the commit the folder is on and the files
 * as they are (`take`), and what is new is that against the files now (`read`).
 * What counts is the last message's mark; one that still waits in the queue has
 * its own beside it, and is the last once it goes. The few before it are kept
 * too, for a page that is open while messages go: what was done between two of
 * them would be in no comparison it can still ask for.
 *
 * **The message waits for the commit alone**, which is milliseconds. The files
 * are noted beside it, while the agent may be at work already: what was touched
 * since the press is not taken for how it was before. It counts as new, and the
 * answer says that edits from before the message can be among it.
 *
 * **Nothing is written into the person's repository.** The files are kept as a
 * Git tree, and the objects of it that the repository does not have go into a
 * folder of the desk's own. Only files that Git itself calls changed are read,
 * and new ones within a limit, so it costs what a status costs. Where even that
 * takes too long the commit alone is kept, and the answer says so the same way.
 *
 * **Work that came in is not the answer's.** The folder's own record of where
 * HEAD went (its reflog) says which commits were made here and which were
 * brought in: a rebase's new ground, a merge's other side, a fast-forward.
 * Those are merged into what the mark holds first, so both sides have them and
 * only the rest is new. An amend and a rebase's rewritten commits need nothing
 * more: files are compared, not commits. Where it cannot be told (a merge that
 * was settled by hand, another branch checked out, half a rebase) nothing is
 * claimed: `mixed`.
 */

export interface MarkAddress { readonly runtime: RuntimeId; readonly sessionId: SessionId }
export interface TakenMark {
  /** The message went out: this is the last one now. */
  keep(): Promise<void>
  /** It did not: the one before still is. */
  drop(): Promise<void>
}
/** What is quick to say of a conversation's work: no file is read for it. */
export interface OwnCommits {
  /** The commit the folder is on. */
  readonly head: string | null
  /** The commits made in the folder since the conversation began, newest first. */
  readonly commits: readonly { readonly sha: string; readonly subject: string }[]
  /** The commit the conversation began on is not behind the folder's own any more: nothing can be measured from it. */
  readonly rewritten: boolean
  /** Others may have made some of them. */
  readonly shared: boolean
}
export interface SinceRead {
  /** Which message it is measured from, null when none was marked. Another message has another one. */
  readonly message: number | null
  /** Null when nothing is new, or no message has been marked. */
  readonly since: { readonly state: 'new'; readonly diff: string; readonly unsure: boolean } | { readonly state: 'mixed' } | null
  /** What came in since and is left out of it: the branch where its name is known, and the merge commit where there is one. */
  readonly merged: readonly Came[]
  /** What was done between the message the page saw last and this one, a message at a time, oldest first. */
  readonly answers: readonly Answer[]
}
/** What was new after one message (`message`) when the next one was sent (`until`). */
export interface Answer extends Pick<SinceRead, 'since' | 'merged'> {
  readonly message: number
  readonly until: number
  /** All files of the later moment are known; where not, those in doubt are in what came after it. */
  readonly whole: boolean
}
/** One thing that came in: the merge commit where there is one, and the branch where its name is known. */
export interface Came { readonly sha: string | null; readonly name: string | null }
/**
 * What the folder's record knows of a commit: made here since the conversation
 * began (`own`), there before it began (`before`), made elsewhere and brought in
 * (`came-in`), not on the branch the folder is on (`gone`), or none of these.
 */
export type CommitStanding = 'own' | 'before' | 'came-in' | 'gone' | null
/** When the agent of the conversation was at work. */
export interface Worked { readonly from: number; readonly to: number | null }

interface Mark {
  readonly head: string
  /** The files at that moment; null where they took too long to read. */
  readonly tree: string | null
  /** The new files that are in `tree`, and whether some were left out of it. */
  readonly untracked: readonly string[]
  readonly partial: boolean
  /** Something was touched between the press and the look at the files, so `tree` has `doubted` as the commit does. */
  readonly touched?: boolean
  readonly doubted?: readonly string[]
  /** The other side of a merge that waited for its commit then: its files were there already. */
  readonly merging?: readonly string[]
  readonly at: number
  /** The folder beside this record with the objects of `tree`. */
  readonly objects: string
}
/** The last message's mark, and those before it, newest first. */
interface LastMark extends Mark { readonly earlier?: readonly Mark[] }

/** The longest a message waits for the commit; without it nothing is claimed of that message. */
const HEAD_WAIT_MS = 500
/** How long the files may take, beside the message. */
const FILES_LIMIT_MS = 20_000
/** A file's time comes from a coarser clock than the desk's own, and may be a little behind it. */
const CLOCK_MS = 20
/** How long a folder that took longer than that is not asked again. */
const SLOW_FOR_MS = 10 * 60_000
const READ_TIMEOUT_MS = 20_000
/** The same limits a review has for the new files it draws (`git.ts`). */
const NEW_FILES = 200
const NEW_FILE_BYTES = 1024 * 1024
const NEW_FILES_BYTES = 4 * 1024 * 1024
/** How far back the folder's record is read, and how many commits a menu lists. */
const MOVES = 1000
const LISTED_COMMITS = 50
/** How many messages before the last keep their mark. */
const EARLIER = 5
/** More files in doubt than this are not told one by one. */
const DOUBTED = 500

const lines = (text: string): string[] => text.split('\0').filter(Boolean)
const git = async (cwd: string, args: readonly string[], timeout = READ_TIMEOUT_MS): Promise<string> =>
  (await readGit(cwd, args, { timeout, maxBuffer: 8 * 1024 * 1024 })).stdout
const headOf = (cwd: string, timeout?: number): Promise<string | null> =>
  git(cwd, ['rev-parse', '--verify', '-q', 'HEAD^{commit}'], timeout).then(said => said.trim() || null, () => null)

/**
 * The commit a folder is on, from Git's own files: a message waits for this, and
 * starting a program for it is most of the time it takes. Null where they do not
 * say it plainly (another way to keep refs, say), and then Git is asked.
 */
export const headInFiles = async (cwd: string): Promise<string | null> => {
  const text = (path: string): Promise<string | null> => readFile(path, 'utf8').then(said => said.trim(), () => null)
  for (let at = cwd; ; at = dirname(at)) {
    const own = join(at, '.git'), info = await lstat(own).catch(() => null)
    if (!info) { if (dirname(at) === at) return null; continue }
    const link = info.isFile() ? /^gitdir: (.+)$/.exec(await text(own) ?? '')?.[1] : undefined
    if (!info.isDirectory() && !link) return null
    const dir = link ? resolve(at, link) : own
    const said = await text(join(dir, 'HEAD'))
    if (isCommitId(said)) return said
    const ref = /^ref: (refs\/heads\/.+)$/.exec(said ?? '')?.[1]
    if (!ref) return null
    const shared = resolve(dir, await text(join(dir, 'commondir')) ?? '.')
    const loose = await text(join(shared, ref))
    if (loose !== null) return isCommitId(loose) ? loose : null
    const packed = (await text(join(shared, 'packed-refs')))?.split('\n').find(row => row.endsWith(` ${ref}`))?.split(' ')[0]
    return isCommitId(packed) ? packed : null
  }
}

// ---------------------------------------------------------------- the files

/** The object folders of one read: new ones go to `store`, and the others are looked in. */
const objectsIn = (store: string, others: readonly string[]): NodeJS.ProcessEnv => ({
  GIT_OBJECT_DIRECTORY: store,
  GIT_ALTERNATE_OBJECT_DIRECTORIES: others.map(path => /["\\]/.test(path) || path.includes(delimiter) ? JSON.stringify(path) : path).join(delimiter),
})

/** The checkout's files as a tree, tracked and new, without touching its index or its objects. */
export const filesNow = async (view: TreeView, env: NodeJS.ProcessEnv, index: string, known: readonly string[] = []): Promise<{ readonly tree: string; readonly untracked: readonly string[]; readonly partial: boolean }> => {
  const own = join(view.gitDir, 'index')
  const written = await stat(own).catch(() => null)
  if (written) {
    await copyFile(own, index)
    // Git compares a file's time with its index's own to see an edit made right after it: a copy must not look newer.
    await utimes(index, written.atime, Math.floor(written.mtimeMs / 1000))
  }
  const run = (args: readonly string[], input?: string) => view.run(args, input, { ...env, GIT_INDEX_FILE: index })
  const [changed, loose] = await Promise.all([
    run(['diff-files', '--name-status', '--no-renames', '-z', '--ignore-submodules=all']).then(lines),
    run(['ls-files', '--others', '--exclude-standard', '-z']).then(lines),
  ])
  const gone: string[] = [], read: string[] = []
  for (let at = 0; at + 1 < changed.length; at += 2) (changed[at] === 'D' ? gone : read).push(changed[at + 1]!)
  // What the mark had is read again whatever the limits say, or it would look taken away.
  const before = new Set(known)
  const untracked: string[] = []
  let partial = false, bytes = 0, files = 0
  // A folder with a repository of its own is listed by its name and a slash, and is not this one's.
  for (const path of loose.filter(name => !name.endsWith('/')).sort((a, b) => Number(before.has(b)) - Number(before.has(a)))) {
    if (!before.has(path)) {
      if (files >= NEW_FILES) { partial = true; break }
      const info = await lstat(join(view.root, path)).catch(() => null)
      if (!info || (!info.isFile() && !info.isSymbolicLink())) continue
      if (info.size > NEW_FILE_BYTES || bytes + info.size > NEW_FILES_BYTES) { partial = true; continue }
      files += 1
      bytes += info.size
    }
    untracked.push(path)
  }
  if (gone.length > 0) await run(['update-index', '--force-remove', '-z', '--stdin'], gone.join('\0') + '\0')
  const taken = [...new Set([...read, ...untracked])]
  if (taken.length > 0) await run(['update-index', '--add', '--remove', '--replace', '-z', '--stdin'], taken.join('\0') + '\0')
  return { tree: (await run(['write-tree', '--missing-ok'])).trim(), untracked, partial }
}

/**
 * `tree` without what was touched since `pressed`: that stands in it as the
 * commit has it. A file's own time says it, and for one that is gone the time of
 * the folder it was in. What Git was asked meanwhile can hide an edit that was
 * taken back, so a new index is a touch too.
 */
const asPressed = async (view: TreeView, env: NodeJS.ProcessEnv, index: string, head: string, tree: string, pressed: number): Promise<{ readonly tree: string; readonly touched: boolean; readonly doubted: readonly string[] }> => {
  const since = async (path: string): Promise<boolean | null> => lstat(path).then(info => info.ctimeMs >= pressed - CLOCK_MS, () => null)
  const run = (args: readonly string[], input?: string) => view.run(args, input, { ...env, GIT_INDEX_FILE: index })
  const back: string[] = [], doubted: string[] = []
  // `:mode mode id id status` and then the path, for each that is not as the commit has it.
  const rows = lines(await run(['--no-replace-objects', 'diff-tree', '-r', '--no-renames', '--raw', '--no-abbrev', '-z', head, tree, '--']))
  for (let row = 0; row + 1 < rows.length; row += 2) {
    const [mode = '', , id = ''] = rows[row]!.slice(1).split(' '), path = rows[row + 1]!
    let at = join(view.root, path), late = await since(at)
    while (late === null && at !== view.root && dirname(at) !== at) { at = dirname(at); late = await since(at) }
    if (late === false) continue
    doubted.push(path)
    back.push(`${/^0+$/.test(mode) ? '0' : mode} ${id}\t${path}\0`)
  }
  const staged = await since(join(view.gitDir, 'index')) === true
  if (back.length === 0) return { tree, touched: staged, doubted }
  // What goes makes room first: a folder may stand where a file was.
  await run(['update-index', '--add', '--replace', '-z', '--index-info'], back.sort((a, b) => Number(b.startsWith('0 ')) - Number(a.startsWith('0 '))).join(''))
  return { tree: (await run(['write-tree', '--missing-ok'])).trim(), touched: true, doubted }
}

// ------------------------------------------------------- where HEAD has been

interface Move { readonly sha: string; readonly parents: readonly string[]; readonly at: number; readonly said: string }

/** Where HEAD has been in this folder, newest first. Git keeps one such record for each worktree. */
const movesOf = async (cwd: string): Promise<readonly Move[]> => {
  const said = await git(cwd, ['reflog', 'show', '-n', String(MOVES), '--date=unix', '--format=%H%x1f%P%x1f%gd%x1f%gs%x00', 'HEAD', '--']).catch(() => '')
  return said.split('\0').flatMap(row => {
    const [sha, parents = '', selector = '', message = ''] = row.replace(/^\n/, '').split('\x1f')
    return isCommitId(sha) ? [{ sha, parents: parents.split(' ').filter(Boolean), at: Number(/\{(\d+)\}/.exec(selector)?.[1] ?? 0), said: message }] : []
  })
}

type Kind = 'made' | 'forward' | 'onto' | 'landed' | 'given-up' | 'moved'
const kindOf = (move: Move, from: string | undefined): Kind => {
  const step = /^(?:rebase|pull)\b.*? \(([a-z -]+)\)(?::|$)/.exec(move.said)?.[1]
  if (step === 'start') return 'onto'
  if (step === 'finish') return 'landed'
  if (step === 'abort') return 'given-up'
  if (step) return 'made'
  if (/^(?:merge|pull)\b.*: Fast-forward$/.test(move.said)) return 'forward'
  if (/^(?:commit|cherry-pick|revert|am)\b/.test(move.said) || /^(?:merge|pull)\b.*: Merge made\b/.test(move.said)) return 'made'
  if (/^(?:checkout|reset|clone|branch)\b/.test(move.said)) return 'moved'
  // Written by something that says nothing of it: a commit right on top of where the folder was is one made here.
  return from !== undefined && move.parents[0] === from ? 'made' : 'moved'
}

/** The branch a move of HEAD names as the one it took in. */
const branchOf = (move: Move): string | null =>
  (/^merge (\S+): /.exec(move.said) ?? /^rebase\b.*\(start\): checkout (\S+)$/.exec(move.said) ?? /^commit \(merge\): Merge (?:remote-tracking )?branch '([^']+)'/.exec(move.said))?.[1]?.replace(/^(?=[a-f0-9]{40}).*$/, '') || null

/** The other side of a merge that stopped, or waits for its commit. */
const mergingIn = async (view: TreeView): Promise<readonly string[]> =>
  (await readFile(join(view.gitDir, 'MERGE_HEAD'), 'utf8').catch(() => '')).split('\n').filter(isCommitId)

const isAncestorIn = (run: (args: readonly string[]) => Promise<unknown>) => (older: string, newer: string): Promise<boolean> =>
  run(['--no-replace-objects', 'merge-base', '--is-ancestor', older, newer]).then(() => true, (error: { code?: unknown }) => {
    if (error.code === 1) return false
    throw error
  })

/**
 * The commits brought in between the mark and now, or null where that cannot be
 * told. Each place HEAD has been keeps its own answer, so one gone back to (a
 * rebase given up, a look at another branch) has the one it had.
 */
const broughtIn = async (view: TreeView, mark: Pick<Mark, 'head' | 'at'>, head: string, moves: readonly Move[], merging: readonly string[]): Promise<{ readonly tips: readonly string[]; readonly merged: readonly Came[] } | null> => {
  const isAncestor = isAncestorIn(args => view.run(args))
  /** How each of them came in, for the page to say. */
  const how = new Map<string, Came>()
  const places = new Map<string, readonly string[] | null>([[mark.head, []]])
  const made = new Set<string>()
  let outside: readonly string[] | null = []
  let from = mark.head
  let replaying = false
  if (head !== mark.head) {
    // A folder that keeps no such record says nothing of how it came here.
    if (moves[0]?.sha !== head) return null
    // The mark's own second can hold a move made just before it, never one made after under the same commit.
    const start = moves.findIndex(move => move.sha === mark.head && move.at <= Math.ceil(mark.at / 1000))
    if (start < 0) return null
    for (const move of moves.slice(0, start).reverse()) {
      const { sha } = move
      const kind = kindOf(move, from)
      const plus = (more: readonly string[]): readonly string[] | null => outside && [...new Set([...outside, ...more])]
      if (kind === 'onto') {
        replaying = true
        how.set(sha, { sha: null, name: branchOf(move) })
        const there = places.get(sha)
        outside = there === undefined ? plus([sha]) : there && plus(there)
      } else if (kind === 'made') {
        made.add(sha)
        for (const parent of move.parents.slice(1)) how.set(parent, { sha, name: branchOf(move) ?? how.get(parent)?.name ?? null })
        outside = plus(move.parents.slice(1).filter(parent => !places.has(parent)))
      } else {
        if (kind === 'landed' || kind === 'given-up') replaying = false
        if (!how.has(sha)) how.set(sha, { sha: null, name: branchOf(move) })
        if (places.has(sha)) outside = kind === 'landed' ? outside : places.get(sha)!
        else if (kind === 'forward') outside = plus([sha])
        else if (await isAncestor(sha, mark.head)) outside = []
        else outside = await isAncestor(mark.head, sha) ? [sha] : null
      }
      places.set(sha, outside)
      from = sha
    }
  }
  if (replaying || !outside) return null
  // Before a merge has its commit, the other side's files are here already.
  const tips = [...new Set([...outside, ...merging.filter(sha => !places.has(sha))])]
  // Work that came back with this chat's own new commits in it holds both.
  if (tips.length > 0 && made.size > 0) {
    const held = (await view.run(['--no-replace-objects', 'rev-list', ...tips, '--not', mark.head, '--'])).split('\n')
    if (held.some(sha => made.has(sha))) return null
  }
  // A rebase within the branch goes back to one of its own commits first: nothing came in with that.
  const merged: Came[] = []
  for (const tip of tips) if (!await isAncestor(tip, mark.head)) merged.push(how.get(tip) ?? { sha: null, name: null })
  return { tips, merged }
}

const AUTHOR = { GIT_AUTHOR_NAME: 'HarnessDesk', GIT_AUTHOR_EMAIL: 'desk@example.invalid', GIT_COMMITTER_NAME: 'HarnessDesk', GIT_COMMITTER_EMAIL: 'desk@example.invalid' }

/** `tree`, which stood on `head`, with each of `tips` merged into it; null where one of them conflicts with it. */
const withWork = async (view: TreeView, env: NodeJS.ProcessEnv, tree: string, head: string, tips: readonly string[]): Promise<string | null> => {
  if (tips.length === 0) return tree
  const plain = ['-c', 'merge.renormalize=false', ...await gitMergeDriversOff(view.root), '--no-replace-objects']
  const commit = async (parents: readonly string[]): Promise<string> =>
    (await view.run(['commit-tree', tree, ...parents.flatMap(parent => ['-p', parent]), '-m', 'before'], '', { ...env, ...AUTHOR })).trim()
  let at = await commit([head])
  for (const tip of tips) {
    try { tree = (await view.run([...plain, 'merge-tree', '--write-tree', '--no-messages', at, tip], undefined, env)).trim() }
    catch (error) {
      if ((error as { code?: unknown }).code === 1) return null
      throw error
    }
    at = await commit([at, tip])
  }
  return tree
}

// -------------------------------------------------------------- the commits

/**
 * The commits between the conversation's start and now that were made in this
 * folder. What a merge or a pull brought in is in the folder's record as that,
 * not as made here. A rebase makes the earlier commits of the branch anew: those
 * that stood before the start are known by who wrote them, when and as what.
 */
const commitsSince = async (cwd: string, start: string, met: string | undefined, moves: readonly Move[]): Promise<readonly { readonly sha: string; readonly subject: string }[]> => {
  const list = async (args: readonly string[]): Promise<readonly { sha: string; subject: string; key: string }[]> =>
    (await git(cwd, ['--no-replace-objects', 'log', '--no-color', '--format=%H%x1f%s%x1f%at%x1f%ae%x00', '--no-merges', ...args, '--'])).split('\0').flatMap(row => {
      const [sha, subject = '', at, author] = row.replace(/^\n/, '').split('\x1f')
      return isCommitId(sha) ? [{ sha, subject, key: JSON.stringify([subject, at, author]) }] : []
    })
  // A record that begins after the conversation does cannot say it of every commit; a worktree of the desk's is the chat's own.
  const whole = moves.some(move => move.sha === start)
  if (!whole && !met) return []
  const [found, replaced] = await Promise.all([
    list([...(whole ? ['-n', '2000'] : ['--first-parent', '-n', String(LISTED_COMMITS)]), 'HEAD', `^${start}`, ...(met ? [`^${met}`] : [])]),
    list(['-n', '500', start, '^HEAD']),
  ])
  const made = new Set(moves.filter((move, at) => kindOf(move, moves[at + 1]?.sha) === 'made').map(move => move.sha))
  const earlier = new Set(replaced.map(one => one.key))
  return found.filter(one => (!whole || made.has(one.sha)) && !earlier.has(one.key))
    .slice(0, LISTED_COMMITS).map(({ sha, subject }) => ({ sha, subject }))
}

// ----------------------------------------------------------------- the marks

/** A message's own record, from the press until it went or was taken back. */
interface Taking {
  readonly home: string
  /** The queued message it is of; one sent at once has none. */
  readonly waiting: string | undefined
  at: number
  readonly stop: AbortController
  /** The whole of it, once the files are noted. Null in a folder that has no commit to note. */
  readonly noted: Promise<Mark | null>
}
const RECORD = 'mark.json'

export class SinceMessage {
  /** Folders whose files took too long, and until when they are not tried again. */
  readonly #slow = new Map<string, number>()

  /** What is still being written for a conversation. A review waits for it; no message does. */
  readonly #writing = new Map<string, Promise<void>>()

  /** Messages that have neither gone nor been taken back, by the folder of their objects. */
  readonly #taken = new Map<string, Taking>()

  #closed = false

  constructor(private readonly directory: string, private readonly files: typeof filesNow = filesNow) {}

  /** The desk is quitting: files not noted by now stay unknown, and what is being written is waited for. */
  async close(): Promise<void> {
    this.#closed = true
    for (const one of this.#taken.values()) one.stop.abort()
    await Promise.allSettled([...this.#taken.values()].map(one => one.noted))
    await Promise.allSettled([...this.#writing.values()])
  }

  #write(home: string, work: () => Promise<void>): Promise<void> {
    const done = (this.#writing.get(home) ?? Promise.resolve()).catch(() => {}).then(work)
    this.#writing.set(home, done)
    const clear = () => { if (this.#writing.get(home) === done) this.#writing.delete(home) }
    done.then(clear, clear)
    return done
  }

  #home(address: MarkAddress): string {
    return join(this.directory, createHash('sha256').update(JSON.stringify([address.runtime, address.sessionId])).digest('hex'))
  }

  /**
   * Called at the person's press. Resolves once the commit is known, and never
   * throws; the files are noted meanwhile. `waiting` names a message that goes
   * later: its mark is written down, and `waiting()` finds it, after a restart too.
   */
  async take(address: MarkAddress, cwd: string, filesLimitMs = FILES_LIMIT_MS, waiting?: string): Promise<TakenMark> {
    const home = this.#home(address), objects = randomUUID(), stop = new AbortController(), pressed = Date.now()
    const head = headInFiles(cwd).catch(() => null).then(sha => sha ?? headOf(cwd, HEAD_WAIT_MS))
    const noted = head.then(async (sha): Promise<Mark | null> => {
      if (!sha) return null
      // Where HEAD goes from here is the answer's.
      const at = taking.at = Date.now()
      const files = await this.#files(cwd, sha, pressed, join(home, objects), filesLimitMs, stop.signal)
      const mark: Mark = { head: sha, tree: null, untracked: [], partial: false, ...files, at, objects }
      if (waiting !== undefined) {
        await mkdir(home, { recursive: true, mode: 0o700 })
        await atomicJson(join(home, `${objects}.json`), { ...mark, waiting })
      }
      return mark
    })
    noted.catch(() => {})
    const taking: Taking = { home, waiting, at: pressed, stop, noted }
    this.#taken.set(objects, taking)
    await head
    return { keep: () => this.#keep(address, objects, taking), drop: () => this.#drop(objects, taking) }
  }

  async #files(cwd: string, head: string, pressed: number, store: string, limitMs: number, stop: AbortSignal): Promise<Pick<Mark, 'tree' | 'untracked' | 'partial' | 'touched' | 'doubted' | 'merging'> | null> {
    if (limitMs <= 0 || this.#closed || (this.#slow.get(cwd) ?? 0) > pressed) return null
    const limit = AbortSignal.timeout(limitMs), signal = AbortSignal.any([limit, stop])
    const given = new Promise<never>((_, reject) => { signal.addEventListener('abort', () => reject(signal.reason as Error), { once: true }) })
    given.catch(() => {})
    try {
      await mkdir(store, { recursive: true, mode: 0o700 })
      const scratch = await mkdtemp(join(tmpdir(), 'hd-since-'))
      try {
        return await Promise.race([given, withTree(cwd, { signal, timeout: limitMs }, async view => {
          const env = objectsIn(store, [view.objects]), index = join(scratch, 'index')
          const merging = await mergingIn(view)
          const files = await this.files(view, env, index)
          return { ...files, merging, ...await asPressed(view, env, index, head, files.tree, pressed) }
        })])
      } finally { await rm(scratch, { recursive: true, force: true }) }
    } catch {
      if (limit.aborted) this.#slow.set(cwd, Date.now() + SLOW_FOR_MS)
      await rm(store, { recursive: true, force: true }).catch(() => {})
      return null
    }
  }

  /** The mark of a message that waited, for when it goes or is taken back. One that has none moves nothing. */
  waiting(address: MarkAddress, id: string): TakenMark {
    const home = this.#home(address)
    const held = [...this.#taken].find(([, one]) => one.home === home && one.waiting === id)
    if (held) return { keep: () => this.#keep(address, ...held), drop: () => this.#drop(...held) }
    const settle = (how: (objects: string, taking: Taking) => Promise<void>) => async (): Promise<void> => {
      for (const [objects, mark] of await this.#waitingIn(home)) {
        if (mark.waiting === id) await how(objects, { home, waiting: id, at: mark.at, stop: new AbortController(), noted: Promise.resolve(mark) })
      }
    }
    return { keep: settle((objects, taking) => this.#keep(address, objects, taking)), drop: settle((objects, taking) => this.#drop(objects, taking)) }
  }

  async #waitingIn(home: string): Promise<readonly (readonly [string, Mark & { readonly waiting: string }])[]> {
    const names = (await readdir(home).catch(() => [] as string[])).filter(name => /^[0-9a-f-]{36}\.json$/.test(name))
    return (await Promise.all(names.map(async name => {
      const mark = await recordAt(join(home, name))
      return mark ? [[name.slice(0, -5), mark as Mark & { readonly waiting: string }] as const] : []
    }))).flat()
  }

  /** The message went. A mark never goes back: one of a message that was written before the last one that went is let go. */
  #keep(address: MarkAddress, objects: string, taking: Taking): Promise<void> {
    const { home } = taking
    return this.#write(home, async () => {
      try {
        const mark = await taking.noted
        if (!mark) { await this.#clear(address); return }
        const last = await recordAt(join(home, RECORD))
        if (last && last.at > mark.at) { await this.#remove(home, objects); return }
        await mkdir(home, { recursive: true, mode: 0o700 })
        const { earlier: before = [], ...previous } = last ?? { at: null }
        const earlier = previous.at === null ? [] : [previous as Mark, ...before].slice(0, EARLIER)
        await atomicJson(join(home, RECORD), { ...mark, earlier })
        const later = new Set([objects, ...earlier.map(one => one.objects), ...(await this.#waitingIn(home)).filter(([, one]) => one.at > mark.at).map(([id]) => id),
          // Also an older one: it may still be writing its note, and it clears itself away when its message goes or is taken back.
          ...[...this.#taken].filter(([, one]) => one.home === home).map(([id]) => id)])
        await rm(join(home, `${objects}.json`), { force: true })
        for (const name of await readdir(home)) if (name !== RECORD && !later.has(name.slice(0, 36))) await rm(join(home, name), { recursive: true, force: true })
      } finally { this.#taken.delete(objects) }
    })
  }

  #drop(objects: string, taking: Taking): Promise<void> {
    taking.stop.abort()
    this.#taken.delete(objects)
    return this.#write(taking.home, async () => {
      await taking.noted.catch(() => null)
      await this.#remove(taking.home, objects)
    })
  }

  async #remove(home: string, objects: string): Promise<void> {
    await rm(join(home, `${objects}.json`), { force: true })
    await rm(join(home, objects), { recursive: true, force: true })
  }

  async #clear(address: MarkAddress): Promise<void> {
    await rm(this.#home(address), { recursive: true, force: true })
  }

  forget(address: MarkAddress): Promise<void> {
    const home = this.#home(address)
    const taken = [...this.#taken].filter(([, one]) => one.home === home)
    for (const [objects, one] of taken) { one.stop.abort(); this.#taken.delete(objects) }
    return this.#write(home, async () => {
      await Promise.allSettled(taken.map(([, one]) => one.noted))
      await this.#clear(address)
    })
  }

  async #mark(address: MarkAddress, notBefore: number): Promise<LastMark | null> {
    await this.#writing.get(this.#home(address))?.catch(() => {})
    const mark = await recordAt(join(this.#home(address), RECORD))
    return mark && mark.at >= notBefore ? mark : null
  }

  /** Whether there is a message to measure from. Quick: what is still being noted counts, and is not waited for. */
  async marked(address: MarkAddress, notBefore = 0): Promise<boolean> {
    const home = this.#home(address)
    return this.#writing.has(home) || ((await recordAt(join(home, RECORD)))?.at ?? -1) >= notBefore
  }

  /**
   * The commits made in the folder since `start`, the commit the conversation
   * began on. `met` is where its branch and the one it goes to last met. They
   * are surely its own only where nobody else works (`alone`) and none was made
   * while its agent was not at work.
   */
  async commits(cwd: string, { start, met, alone = false, turns = [] }: { readonly start: string | null; readonly met?: string; readonly alone?: boolean; readonly turns?: readonly Worked[] }): Promise<OwnCommits> {
    const [moves, head] = await Promise.all([movesOf(cwd), headOf(cwd)])
    if (!head || !start || start === head) return { head, commits: [], rewritten: false, shared: false }
    const [commits, behind] = await Promise.all([
      commitsSince(cwd, start, met, moves).catch(() => []),
      isAncestorIn(args => git(cwd, args))(start, head).catch(() => true),
    ])
    const made = new Map(moves.map(move => [move.sha, move.at * 1000]))
    const began = turns.reduce((first, turn) => Math.min(first, turn.from), Infinity)
    // The record has whole seconds.
    const idle = (at: number | undefined): boolean => at !== undefined && at >= began && !turns.some(turn => at >= turn.from - 1000 && at <= (turn.to ?? Infinity) + 1000)
    return { head, commits, rewritten: !behind, shared: commits.length > 0 && (!alone || commits.some(one => idle(made.get(one.sha)))) }
  }

  async standing(cwd: string, { start, sha }: { readonly start: string | null; readonly sha: string }): Promise<CommitStanding> {
    const isAncestor = isAncestorIn(args => git(cwd, args))
    try {
      const [moves, head] = await Promise.all([movesOf(cwd), headOf(cwd)])
      if (!head) return null
      if (!await isAncestor(sha, head)) return 'gone'
      if (!start) return null
      if (await isAncestor(sha, start)) return 'before'
      const began = moves.findLastIndex(move => move.sha === start)
      if (began < 0) return null
      if (!moves.some((move, at) => at < began && move.sha === sha && kindOf(move, moves[at + 1]?.sha) === 'made')) return 'came-in'
      // A rebase makes the commits from before the start anew, and then the record says they were made here.
      const [mine, before] = await Promise.all([
        git(cwd, ['--no-replace-objects', 'log', '-1', '--format=%s%x1f%at%x1f%ae', sha, '--']),
        git(cwd, ['--no-replace-objects', 'log', '-n', '500', '--format=%s%x1f%at%x1f%ae', start, '^HEAD', '--']),
      ])
      return before.split('\n').includes(mine.trimEnd()) ? null : 'own'
    } catch { return null }
  }

  /**
   * What is new since the last message that went. A mark from before `notBefore` is of a folder that was replaced
   * since. `after` is the message a page saw last: what was done between that one and the last is told as well.
   */
  async read(address: MarkAddress, cwd: string, { notBefore = 0, after }: { readonly notBefore?: number; readonly after?: number } = {}): Promise<SinceRead> {
    const mark = await this.#mark(address, notBefore)
    if (!mark) return { message: null, since: null, merged: [], answers: [] }
    const [moves, head] = await Promise.all([movesOf(cwd), headOf(cwd)])
    const passed = after === undefined ? [] : [mark, ...mark.earlier ?? []].filter(one => one.at >= Math.max(after, notBefore)).reverse()
    const answers: Answer[] = []
    for (const [at, from] of passed.slice(0, -1).entries()) {
      const to = passed[at + 1]!
      answers.push({ message: from.at, until: to.at, whole: to.tree !== null && !to.touched && !to.partial,
        ...await this.#between(this.#home(address), cwd, from, to, moves).catch(() => ({ since: { state: 'mixed' } as const, merged: [] })) })
    }
    // What cannot be read is not said to be nothing: it is what cannot be told.
    const said = head ? await this.#since(this.#home(address), cwd, mark, head, moves).catch(() => ({ since: { state: 'mixed' } as const, merged: [] })) : { since: null, merged: [] }
    return { message: mark.at, ...said, answers }
  }

  /**
   * What was new after `from` when `to` was sent. Both are kept as trees, so no file is read. A file that was in doubt
   * at `to` is left out: it would look as if it had been taken back, and it counts as new after `to`.
   */
  async #between(home: string, cwd: string, from: Mark, to: Mark, moves: readonly Move[]): Promise<Pick<SinceRead, 'since' | 'merged'>> {
    const scratch = await mkdtemp(join(tmpdir(), 'hd-since-'))
    try {
      return await withTree(cwd, { timeout: READ_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 }, async view => {
        const then = moves.findIndex(move => move.sha === to.head && move.at <= Math.ceil(to.at / 1000))
        const came = await broughtIn(view, from, to.head, then < 0 ? [] : moves.slice(then), to.merging ?? [])
        if (!came) return { since: { state: 'mixed' }, merged: [] }
        const store = join(scratch, 'objects')
        await mkdir(store)
        const env = objectsIn(store, [view.objects, ...[from, to].filter(one => one.tree).map(one => join(home, one.objects))])
        const treeOf = async (mark: Mark, files: boolean): Promise<string> => (files && mark.tree) || (await view.run(['rev-parse', '--verify', `${mark.head}^{tree}`])).trim()
        // Without the files of the later moment only the commits can be compared; the rest counts as new after it.
        const now = await treeOf(to, true), before = await withWork(view, env, await treeOf(from, to.tree !== null), from.head, came.tips)
        const kept = new Set(to.untracked)
        const doubted = [...to.doubted ?? [], ...(to.partial ? from.untracked.filter(path => !kept.has(path)) : [])]
        if (!before || doubted.length > DOUBTED) return { since: { state: 'mixed' }, merged: came.merged }
        const diff = before === now ? '' : await view.run(['--no-replace-objects', 'diff', '--no-color', '--no-ext-diff', '--no-textconv',
          '--submodule=short', '--src-prefix=a/', '--dst-prefix=b/', before, now, '--', ...(doubted.length > 0 ? [':(top)', ...doubted.map(path => `:(top,exclude,literal)${path}`)] : [])], undefined, env)
        return { merged: came.merged, since: diff ? { state: 'new', diff, unsure: from.tree === null || to.tree === null || from.partial || from.touched === true } : null }
      })
    } finally { await rm(scratch, { recursive: true, force: true }) }
  }

  async #since(home: string, cwd: string, mark: Mark, head: string, moves: readonly Move[]): Promise<Pick<SinceRead, 'since' | 'merged'>> {
    const scratch = await mkdtemp(join(tmpdir(), 'hd-since-'))
    try {
      return await withTree(cwd, { timeout: READ_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 }, async view => {
        const came = await broughtIn(view, mark, head, moves, await mergingIn(view))
        if (!came) return { since: { state: 'mixed' }, merged: [] }
        const store = join(scratch, 'objects')
        await mkdir(store)
        const env = objectsIn(store, [view.objects, ...(mark.tree ? [join(home, mark.objects)] : [])])
        const now = await filesNow(view, env, join(scratch, 'index'), mark.untracked)
        const held = mark.tree ?? (await view.run(['rev-parse', '--verify', `${mark.head}^{tree}`])).trim()
        const before = await withWork(view, env, held, mark.head, came.tips)
        if (!before) return { since: { state: 'mixed' }, merged: [] }
        const diff = before === now.tree ? '' : await view.run(['--no-replace-objects', 'diff', '--no-color', '--no-ext-diff', '--no-textconv',
          '--submodule=short', '--src-prefix=a/', '--dst-prefix=b/', before, now.tree, '--'], undefined, env)
        return { merged: came.merged, since: diff ? { state: 'new', diff, unsure: mark.tree === null || mark.partial || mark.touched === true || now.partial } : null }
      })
    } finally { await rm(scratch, { recursive: true, force: true }) }
  }
}

/** A record as it was written, or null: nothing is taken from one that is damaged. */
const recordAt = async (file: string): Promise<LastMark | null> => {
  try {
    const mark = JSON.parse(await readFile(file, 'utf8')) as LastMark
    const good = (one: Mark): boolean => isCommitId(one.head) && (one.tree === null || isCommitId(one.tree)) && Array.isArray(one.untracked) &&
      typeof one.at === 'number' && /^[0-9a-f-]{36}$/.test(one.objects)
    return good(mark) ? { ...mark, earlier: Array.isArray(mark.earlier) ? mark.earlier.filter(good) : [] } : null
  } catch { return null }
}
