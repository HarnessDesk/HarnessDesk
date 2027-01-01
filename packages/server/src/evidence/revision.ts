import { createHash } from 'node:crypto'
import { lstat, realpath, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import { COUNTED_COMMITS, type Freshness, type Sha } from '@harnessdesk/protocol'

import { isRevisionName } from '../git-revision.js'
import { repositoryRoot } from '../worktree.js'
import { isSha } from './records.js'
import { readGit } from '../git-read.js'
import { sameCanonicalPath } from '../path-identity.js'
import { ABSENT, keep, keptBetween, markFrom, partOf, sharedTip, type Asked, type Part } from './tips.js'

/**
 * What git says about a checkout, for evidence: which commit a fact is bound
 * to, and how far its branch has moved since.
 *
 * Read-only, and read the way a background reader should: through `execFile`,
 * never a shell, and with `GIT_OPTIONAL_LOCKS=0`, so a status taken while an
 * agent is committing never holds the index lock the commit wants.
 */

const git = async (cwd: string, args: readonly string[]): Promise<string> => {
  const { stdout } = await readGit(cwd, args, {
    timeout: 20_000,
    maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
  })
  return stdout
}

/** A command's answer, or null when git refused — not a repository, no such ref. */
const gitOr = async (cwd: string, args: readonly string[]): Promise<string | null> => {
  try {
    return await git(cwd, args)
  } catch {
    return null
  }
}

/**
 * A command's answer, and whether git gave one: exit status 1 — no such ref,
 * not an ancestor — is an answer; a timeout or a refusal of any other kind
 * is not, and is never kept as one.
 */
const asked = async (cwd: string, args: readonly string[]): Promise<Asked<string | null>> => {
  try {
    return { answer: await git(cwd, args), definite: true }
  } catch (error) {
    return { answer: null, definite: (error as { code?: unknown }).code === 1 }
  }
}

/**
 * Only checkout moves, from this worktree's own HEAD reflog. Ordinary commits
 * do not change the mark; a switch and return does, even at the same SHA.
 * The bounded Git reader returns null for unavailable or oversized history.
 */
export const checkoutMarkOf = async (cwd: string): Promise<string | null> => {
  if (await gitOr(cwd, ['reflog', 'exists', 'HEAD']) === null) return null
  const moves = await gitOr(cwd, ['reflog', 'show', '--format=%H%x00%gs', '--grep-reflog=^checkout: moving from ', 'HEAD'])
  return moves === null ? null : createHash('sha256').update(moves).digest('hex')
}

/** Where a checkout is: its commit, the branch it is on, and whether it holds changes not committed. */
export interface Revision {
  readonly head: Sha
  readonly branch: string | null
  readonly dirty: boolean
  /**
   * Tracked or untracked files not committed, never ignored — `git status`
   * omits those by default — counted from the same read `dirty` comes from.
   * Null when that read itself failed (git could not answer): unknown,
   * never zero, so a caller that needs a real count never treats a failed
   * read as a clean checkout. Real even past `DIRTY_PATHS_CAP`, where
   * `dirtyPaths` itself is dropped — the count is one number, never the
   * tens-of-thousands-of-lines problem the list itself can become.
   */
  readonly dirtyFiles: number | null
  /**
   * The same files, named, from the one `git status` read `dirty` and
   * `dirtyFiles` already come from — never a second probe. What lets a
   * caller tell a checkout's own pre-existing dirt apart from what a card's
   * own work added since a snapshot of this same list was taken at claim
   * (`pathsAddedSince`, `IntentClaim.dirtyPaths`). Null when the read itself
   * failed (`dirtyFiles` is null too then), and also past
   * `DIRTY_PATHS_CAP` — a checkout that never learned to ignore something
   * like `node_modules` can turn this into tens of thousands of strings, so
   * the list is dropped rather than carried in full; `dirtyFiles` still
   * names the real count. Either way, a caller that finds this null has
   * nothing to diff against and must never refuse on its account.
   */
  readonly dirtyPaths: readonly string[] | null
  /**
   * `dirtyPaths` by the files' own names, for a person to read, and null when it is. `dirtyPaths` keeps the
   * spelling claim snapshots on disk are compared in, which cuts a name that has ` -> ` in it.
   */
  readonly dirtyNames: readonly string[] | null
  /**
   * Beside each of `dirtyNames`, the name it was renamed from, which is not committed either; null for a file that
   * was not renamed (a copy's source stays where it was). Null as a whole when `dirtyNames` is.
   */
  readonly dirtyFrom: readonly (string | null)[] | null
  /** The renames among `dirtyPaths`, each as Git's own status line, which has both names whole. Null when `dirtyPaths` is. */
  readonly renames: readonly string[] | null
  /** Those of `dirtyPaths` with no file by that name any more, in the same spelling. Null when `dirtyPaths` is. */
  readonly gonePaths: readonly string[] | null
  /** Whether a file git tracks is changed, staged or not, from that same read. True when the read failed: unknown is never clean. */
  readonly trackedDirty: boolean
}

/**
 * What a claim keeps of a checkout as not its card's work (`IntentClaim.dirtyPaths`). A rename staged before the claim
 * is two paths of it, and `dirtyPaths` names only the new one, so its status line is kept beside them (`renamesAtClaim`).
 */
export const dirtyAtClaim = (revision: Pick<Revision, 'dirtyPaths' | 'renames'>): readonly string[] | null =>
  revision.dirtyPaths && [...revision.dirtyPaths, ...(revision.renames ?? [])]

/**
 * The renames in a claim's list, by both names as Git writes them. Unstaged later, the old name is a deletion and the
 * new one a file of its own, both still somebody else's. A file written at the old name since is the card's work.
 */
export const renamesAtClaim = (before: readonly string[]): readonly { readonly from: string; readonly to: string }[] =>
  before.flatMap((entry) => {
    const pair = /^(?:R.|.R) /.test(entry) ? PAIR.exec(entry.slice(3)) : null
    return pair ? [{ from: pair[1]!, to: pair[2]! }] : []
  })

/**
 * Past this many dirty paths, `revisionAt` drops the list to `null` rather
 * than building and carrying it in full. A repository with no `.gitignore`
 * entry for `node_modules`, or one with a large generated-output folder, can
 * turn one `git status` into tens of thousands of lines; every claim keeps
 * its own copy of this list for the life of the card (`IntentClaim.
 * dirtyPaths`), so an uncapped snapshot is a standing cost on every claim in
 * that checkout, not a one-time read. A `null` snapshot is read the same way
 * a failed read already is: never refused against (#1049).
 */
export const DIRTY_PATHS_CAP = 500

/** A status line's names in the spelling `dirtyPaths` keeps: what follows the first ` -> `, though that may be inside a name. */
const afterArrow = (shown: string): string => {
  const arrow = shown.indexOf(' -> ')
  return arrow === -1 ? shown : shown.slice(arrow + 4)
}

/**
 * One `git status --porcelain=v1` line's path — the part after its two
 * status letters and the space, and after a rename's ` -> ` when there is
 * one, since a rename's own new name is the path this checkout now holds.
 */
const pathOfStatusLine = (line: string): string => afterArrow(line.slice(3))

const ESCAPES: Readonly<Record<string, string>> = { a: '\x07', b: '\b', t: '\t', n: '\n', v: '\v', f: '\f', r: '\r' }

/** A name as it is, out of Git's C-style quoting. Octal escapes are the bytes of its UTF-8 spelling. */
const unquoted = (shown: string): string => !shown.startsWith('"') ? shown : shown.slice(1, -1).replace(
  /((?:\\[0-7]{3})+)|\\(.)/g,
  (_escape, octal: string | undefined, char: string) => octal === undefined
    ? ESCAPES[char] ?? char
    : Buffer.from(octal.split('\\').slice(1).map((byte) => parseInt(byte, 8))).toString('utf8'),
)

/**
 * Two names on one status line. Git quotes a name with a space in it, so an old name is one quoted string or holds
 * no space; any other blank in either name, a Unicode line separator too, is part of it.
 */
const PAIR = /^("(?:\\.|[^"\\])*"|[^ ]+) -> (.*)$/s

/**
 * The names on one status line: the file's own, and the old one of a rename. Only a rename's line, and a copy's,
 * name two files: elsewhere ` -> ` is part of a name.
 */
const namesOfStatusLine = (line: string): { readonly name: string; readonly from: string | null } => {
  const status = line.slice(0, 2)
  const rest = line.slice(3)
  const pair = /[RC]/.test(status) ? PAIR.exec(rest) : null
  return pair
    ? { name: unquoted(pair[2]!), from: status.includes('R') ? unquoted(pair[1]!) : null }
    : { name: unquoted(rest), from: null }
}

/**
 * The paths with a deletion on their line, but for one that is back: as a new file beside its staged deletion, or as a
 * folder, whose files Git does not name while the deletion is unstaged.
 */
const goneIn = async (cwd: string, lines: readonly string[]): Promise<readonly string[]> => {
  const deleted = lines.filter((line) => line.slice(0, 2).includes('D'))
  if (deleted.length === 0) return []
  const there = new Set(lines.filter((line) => !line.slice(0, 2).includes('D')).map(pathOfStatusLine))
  const top = (await gitOr(cwd, ['rev-parse', '--show-toplevel']))?.replace(/\n$/, '') ?? cwd
  const folders = await Promise.all(deleted.map((line) => lstat(join(top, namesOfStatusLine(line).name)).then((at) => at.isDirectory(), () => false)))
  return deleted.filter((_line, index) => !folders[index]).map(pathOfStatusLine).filter((path) => !there.has(path))
}

/**
 * Paths dirty now that were not already dirty in an earlier snapshot of the
 * same checkout — the comparison a completion gate and the board's own
 * staleness reading both need, so a shared checkout's own pre-existing dirt
 * is never blamed on a card that did not make it. A path already dirty in
 * `before` stays uncounted even if this card's own work touched it again:
 * the two reads cannot tell that apart, and this is that limit, stated
 * rather than hidden. The old name of a rename staged before the claim is
 * passed over only while no file is there (`gone`, `Revision.gonePaths`).
 */
export const pathsAddedSince = (now: readonly string[], before: readonly string[], gone?: readonly string[] | null): readonly string[] => {
  const renames = renamesAtClaim(before)
  const seen = new Set([...before, ...renames.map(({ to }) => afterArrow(to))])
  const left = new Set(renames.map(({ from }) => afterArrow(from)).filter((path) => gone?.includes(path)))
  return now.filter((path) => !seen.has(path) && !left.has(path))
}

/**
 * Whether a checkout's commit is all of a card's work, given what was dirty
 * when the card was claimed: nothing is dirty now, or the only leftovers are
 * untracked files that were already there. A tracked file with changes is
 * never passed over, even one already changed at claim, because the commit
 * and what the checkout shows are then two versions of the same file. With no
 * snapshot, or no list to hold against it, dirty stays dirty.
 */
export const committedSince = (
  now: { readonly dirty: boolean; readonly dirtyPaths?: readonly string[] | null; readonly gonePaths?: readonly string[] | null; readonly trackedDirty?: boolean },
  before: readonly string[] | null | undefined,
): boolean =>
  !now.dirty || (now.trackedDirty === false && !!now.dirtyPaths && !!before && pathsAddedSince(now.dirtyPaths, before, now.gonePaths).length === 0)

/**
 * The append-only Git logs whose unchanged identity proves a checkout did not
 * leave one HEAD and return to it. Null means that continuity cannot be
 * observed, so a run must fail closed rather than become revision evidence.
 */
export type HeadMark = string

const reflogMark = async (cwd: string, name: string): Promise<string | null> => {
  const path = (await gitOr(cwd, ['rev-parse', '--git-path', `logs/${name}`]))?.trim()
  if (!path) return null
  try {
    const info = await stat(resolve(cwd, path), { bigint: true })
    if (!info.isFile()) return null
    return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`
  } catch {
    return null
  }
}

/**
 * A monotonic mark for this worktree's HEAD and, when attached, its branch.
 * Ordinary Git ref moves append to one or both reflogs. Comparing the marks
 * therefore catches a move away and back that two SHA point samples cannot.
 */
export const headMarkOf = async (cwd: string, branch: string | null): Promise<HeadMark | null> => {
  const [head, attached] = await Promise.all([
    reflogMark(cwd, 'HEAD'),
    branch === null ? Promise.resolve(null) : reflogMark(cwd, `refs/heads/${branch}`),
  ])
  if (head === null || (branch !== null && attached === null)) return null
  return `${head}|${attached ?? 'detached'}`
}

/** The checkout's commit now, read once. Null outside a repository or before its first commit. */
export const headOf = async (cwd: string): Promise<Sha | null> => {
  const head = (await gitOr(cwd, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']))?.trim() ?? ''
  return isSha(head) ? head : null
}

/** The rest of a revision's evidence metadata, bound to a commit already chosen by the caller. */
export const revisionAt = async (cwd: string, head: Sha): Promise<Revision> => {
  const branch = (await gitOr(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD']))?.trim() || null
  const status = await gitOr(cwd, ['status', '--porcelain=v1', '--untracked-files=normal'])
  const lines = status === null ? null : status.split('\n').filter((line) => line.trim() !== '')
  const paths = lines && lines.map(pathOfStatusLine)
  const names = lines === null || lines.length > DIRTY_PATHS_CAP ? null : lines.map(namesOfStatusLine)
  return {
    head,
    branch,
    dirty: paths === null || paths.length > 0,
    dirtyFiles: paths?.length ?? null,
    // Past the cap, the count above stays real; only the list itself is dropped (DIRTY_PATHS_CAP).
    dirtyPaths: paths === null || paths.length > DIRTY_PATHS_CAP ? null : paths,
    dirtyNames: names && names.map(({ name }) => name),
    dirtyFrom: names && names.map(({ from }) => from),
    renames: names && lines!.filter((line) => line.slice(0, 2).includes('R')),
    gonePaths: names && await goneIn(cwd, lines!),
    trackedDirty: lines === null || lines.some((line) => !line.startsWith('??')),
  }
}

/** Null outside a repository, or in one with no commit yet: there is no revision to bind a fact to. */
export const revisionOf = async (cwd: string): Promise<Revision | null> => {
  const head = await headOf(cwd)
  return head === null ? null : revisionAt(cwd, head)
}

/**
 * Where a fact's branch is now in its checkout — or HEAD, for a fact observed
 * on a detached HEAD. Null when the branch is gone, or the folder is not a
 * repository any more. A branch name read back from a record is checked before
 * git sees it.
 *
 * Asked of git once per move of the ref, however many readers ask between
 * (`sharedTip`): every evidence read measures every fact against it.
 */
export const tipOf = async (cwd: string, branch: string | null): Promise<Sha | null> => {
  if (branch !== null && !isRevisionName(branch)) return null
  const ref = branch === null ? 'HEAD^{commit}' : `refs/heads/${branch}^{commit}`
  return sharedTip(cwd, branch, async () => {
    const read = await asked(cwd, ['rev-parse', '--verify', '--quiet', ref])
    const tip = read.answer?.trim() ?? ''
    return { answer: isSha(tip) ? tip : null, definite: read.definite }
  })
}

/** A path as the filesystem resolves it, or as written when it is not there. */
export const canonical = async (path: string): Promise<string> => {
  try {
    return await realpath(path)
  } catch {
    return resolve(path)
  }
}

/** Folders being asked about now, so callers asking at once share one answer. */
const asking = new Map<string, Promise<string>>()

/** Checkout roots' answers, each with the mark it stands on (`checkoutMarkAt`); bounded by `keep`. */
const kept = new Map<string, { readonly answer: string; readonly mark: string }>()

/**
 * The project a folder belongs to: its repository's main checkout, or the
 * folder itself when it is in no repository. The key a store is kept under.
 * A Team may supply its root as a fallback when its checkout has gone.
 *
 * Each read of a Team's review asks this several times, and a page reads
 * every open Team's at once, mostly about the same few project folders: a
 * question already being asked shares its answer rather than starting git
 * again. A folder that is gone uses the fallback, or answers as written
 * without asking git — a wrapped Team's checkout is usually in the Trash.
 *
 * A folder that is the root of a checkout of its own — a project, or a Team's
 * worktree — keeps its answer while its mark reads the same, and the mark is
 * read on every call: a stat of what git itself reads to give that answer,
 * never the folder's path alone, since a folder can gain or lose a `.git`
 * without moving. Any other folder, and a root whose mark is too new to vouch
 * for it (`RACY_MS`), is asked afresh each time.
 */
export const projectOf = (folder: string, fallback?: string): Promise<string> => {
  // Lexical normalisation erases symlink traversal before `..`.
  const key = JSON.stringify([folder, fallback])
  const known = asking.get(key)
  if (known) return known
  const answer = (async () => {
    const real = await realpath(folder).catch(() => null)
    if (real === null) {
      kept.delete(key)
      return fallback !== undefined && fallback !== folder ? projectOf(fallback) : resolve(folder)
    }
    const was = kept.get(key)
    if (was) {
      const now = await checkoutMarkAt(real, was.answer)
      if (now?.trusted && now.text === was.mark) return was.answer
      kept.delete(key)
    }
    const before = await checkoutMarkAt(real)
    // Asked of the path the mark describes, never through a link that could point elsewhere while git answers.
    const root = await repositoryRoot(real)
    if (root === null) return real
    // Read again once git has answered: a checkout made or moved meanwhile must not leave a mark of after on an answer of before.
    if (before?.trusted) {
      const after = await checkoutMarkAt(real, root)
      if (after?.trusted && after.text.startsWith(`${before.text}|`)) keep(kept, key, { answer: root, mark: after.text })
    }
    return root
  })().finally(() => asking.delete(key))
  asking.set(key, answer)
  return answer
}

/** A part whose text is identity alone — a directory, a pointer read whole — has no time to be racy about. */
const still = (part: Part | null): Part | null => part === null ? null : { ...part, changed: 0 }

/**
 * Whether git trusts these folders on their owner alone. A checkout another
 * user owns is trusted only through `safe.directory`, read from configuration
 * outside the checkout and outside any mark here, so it is never kept: it is
 * asked every time. Without a user id to compare (Windows), nothing is kept.
 */
const ownedHere = async (paths: readonly string[]): Promise<boolean> => {
  if (typeof process.getuid !== 'function') return false
  const uid = process.getuid()
  const owners = await Promise.all(paths.map((path) => stat(path).then((info) => info.uid, () => null)))
  return owners.every((owner) => owner === uid)
}

/**
 * What git reads, from a folder that is the root of its own checkout, to say
 * which repository it is in: the folder; its `.git`, a directory or a
 * `gitdir:` file read whole; that git directory and its `commondir`; the
 * common directory; and the configuration that can move or empty its working
 * tree (`core.worktree`, `core.bare`). With `root`, the answer's own side is
 * added: the main checkout is still where git named it, with the same
 * `.git`. Null when the folder has no `.git` of its own — a subfolder, or no
 * checkout — when another user owns any of it (`ownedHere`), or when anything
 * in it cannot be read.
 */
const checkoutMarkAt = async (real: string, root?: string): Promise<{ readonly text: string; readonly trusted: boolean } | null> => {
  // Taken before any file is read, so a write after this moment is always in a later tick than a trusted part's.
  const since = Date.now()
  const dot = join(real, '.git')
  const [here, own] = await Promise.all([partOf(real, false, true), partOf(dot, true, true)])
  if (own === null || own === ABSENT) return null
  const pointer = own.text.startsWith('d:') ? null : /^gitdir: (.+?)\r?\n?$/.exec(own.body)?.[1]
  if (pointer === undefined) return null
  const gitDir = pointer === null ? dot : resolve(real, pointer)
  const [dir, commondir] = await Promise.all([partOf(gitDir, false, true), partOf(join(gitDir, 'commondir'), true, true)])
  const commonDir = commondir === null || commondir === ABSENT ? gitDir : resolve(gitDir, commondir.body.replace(/\r?\n$/, ''))
  if (!await ownedHere([real, gitDir, commonDir, ...(root === undefined ? [] : [root])])) return null
  const parts = [still(here), still(own), still(dir), still(commondir), ...await Promise.all([
    partOf(commonDir, false, true).then(still),
    partOf(join(commonDir, 'config'), false),
    partOf(join(commonDir, 'config.worktree'), false),
    ...(gitDir !== commonDir ? [partOf(join(gitDir, 'config.worktree'), false)] : []),
  ])]
  if (root !== undefined) {
    if (await realpath(root).catch(() => null) !== root) return null
    const rootDot = await partOf(join(root, '.git'), true, true)
    if (rootDot === null || rootDot === ABSENT) return null
    parts.push({ text: root, body: '', changed: 0 }, still(rootDot))
  }
  return markFrom(parts, since)
}
/**
 * How a fact bound to `at` stands now, against its branch in its checkout.
 *
 * `dirty` is the fact's own: a check that ran on changes never committed is
 * about no commit at all, so it is stale however the branch moves. A checkout
 * that has gone, a branch that has gone, or a folder that is no longer a
 * checkout of the fact's project is `unknown` — and says which, because unknown
 * is not zero.
 *
 * `merged` is for the one fact that can be the last word on its branch: a
 * pull request that was merged. When its branch is gone — deleted after the
 * merge, as a forge usually does — nothing can land on it any more, and the
 * fact is `final` rather than unknown. Every other way it can stand is the same
 * as any fact's: commits after the merge leave it behind, and a rewrite moves it.
 */
export const freshnessOf = async (
  checkout: { readonly cwd: string; readonly branch: string | null },
  at: Sha,
  options: {
    readonly dirty?: boolean; readonly project?: string; readonly merged?: boolean
    /** Where the branch stands now; a caller judging many facts in one read passes one it shares. */
    readonly tip?: (cwd: string, branch: string | null) => Promise<Sha | null>
  } = {},
): Promise<Freshness> => {
  const there = await stat(checkout.cwd).then((info) => info.isDirectory(), () => false)
  if (!there) return { state: 'unknown', why: 'its checkout is gone' }
  if (options.project !== undefined && !sameCanonicalPath(await projectOf(checkout.cwd), options.project)) {
    return { state: 'unknown', why: 'its checkout is no longer part of this project' }
  }
  if (options.dirty) return { state: 'uncommitted' }
  const tip = await (options.tip ?? tipOf)(checkout.cwd, checkout.branch)
  if (tip === null) {
    if (options.merged && checkout.branch !== null && (await revisionOf(checkout.cwd)) !== null) return { state: 'final' }
    return { state: 'unknown', why: checkout.branch === null ? 'it is not a repository any more' : `the branch ${checkout.branch} is gone` }
  }
  if (tip === at) return { state: 'fresh' }
  // Two commits stand the same way to each other until history between them is replaced: kept, per repository, until then.
  return keptBetween(checkout.cwd, at, tip, async (): Promise<Asked<Freshness>> => {
    const ancestor = await asked(checkout.cwd, ['merge-base', '--is-ancestor', at, tip])
    if (ancestor.answer === null) return { answer: { state: 'moved' }, definite: ancestor.definite }
    const counted = await asked(checkout.cwd, ['rev-list', '--count', `${at}..${tip}`])
    const count = Number(counted.answer?.trim())
    return {
      answer: Number.isInteger(count) && count > 0 ? { state: 'behind', commits: count } : { state: 'moved' },
      definite: counted.answer !== null,
    }
  })
}

/** Whether `commit` is `head` or lies under it, as Git in that checkout has them. */
export const containsCommit = async (cwd: string, commit: Sha, head: Sha): Promise<boolean> =>
  commit === head || await gitOr(cwd, ['--no-replace-objects', 'merge-base', '--is-ancestor', commit, head]) !== null

/**
 * Whether a commit is itself what was taken into what a checkout holds: it is
 * what is checked out, or everything there that was built on it merged it in as
 * the tip of a side branch. A commit with more on top of it is not, merged or not.
 */
export const mergedAsItStands = async (cwd: string, sha: Sha): Promise<boolean> => {
  const head = await tipOf(cwd, null)
  if (head === null) return false
  if (head === sha) return true
  // Every read of a board asks this of each card whose branch is gone, so it is kept while HEAD and history stand.
  return keptBetween(cwd, sha, head, async (): Promise<Asked<boolean>> => {
    const after = await asked(cwd, ['--no-replace-objects', 'rev-list', '--parents', '--ancestry-path', `${sha}..${head}`])
    // Each line is a commit and its parents: those that name this one are what was built on it.
    const children = (after.answer ?? '').split('\n').map((line) => line.trim().split(' ').slice(1)).filter((parents) => parents.includes(sha))
    return { answer: children.length > 0 && children.every((parents) => parents.length > 1 && parents[0] !== sha), definite: after.definite }
  }, 'merged as it stands')
}

/**
 * The branch a checkout's work is measured from: the remote's default branch
 * when the repository names one, else a local `main` or `master`. Null when
 * there is none of them — then there is nothing to measure a diff from.
 */
export const baseOf = async (cwd: string): Promise<string | null> => {
  const remote = (await gitOr(cwd, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']))?.trim()
  if (remote && isRevisionName(remote)) return remote
  for (const name of ['main', 'master']) {
    if (await gitOr(cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}^{commit}`])) return `refs/heads/${name}`
  }
  return null
}

/**
 * The remote's copy of the branch a checkout works on, when there is one:
 * what a pull brings into it. The branch's own configured upstream, whatever
 * it is called; else the remote's default branch as `origin/HEAD` — or any
 * remote's — names it. A local branch is never it.
 */
const upstreamOf = async (cwd: string): Promise<string | null> => {
  const tracked = (await gitOr(cwd, ['rev-parse', '--symbolic-full-name', '--verify', '--quiet', '@{upstream}']))?.trim()
  if (tracked && tracked.startsWith('refs/remotes/') && isRevisionName(tracked)) return tracked
  const heads = (await gitOr(cwd, ['for-each-ref', '--format=%(refname) %(symref)', 'refs/remotes/*/HEAD'])) ?? ''
  const named = heads.split('\n').map((line) => line.trim().split(' ')).filter((parts) => parts.length === 2 && parts[1])
  const origin = named.find((parts) => parts[0] === 'refs/remotes/origin/HEAD') ?? named[0]
  return origin && isRevisionName(origin[1]!) ? origin[1]! : null
}

/** Where the remote's copy of a checkout's branch stands now, as git last fetched it; null when there is none. */
export const upstreamTipOf = async (cwd: string): Promise<Sha | null> => {
  const upstream = await upstreamOf(cwd)
  if (!upstream) return null
  const tip = (await gitOr(cwd, ['rev-parse', '--verify', '--quiet', `${upstream}^{commit}`]))?.trim() ?? ''
  return isSha(tip) ? tip : null
}

/**
 * How a reflog entry says a commit was made in this checkout, rather than
 * brought into it: committed (a cherry-pick or revert finished by hand after
 * a conflict reads `commit (cherry-pick)`), picked, reverted, rebased, or a
 * patch applied with `git am`. A commit written by `commit-tree` and moved in
 * by `update-ref` leaves no such line, or only the one its caller wrote, so
 * it is not counted: the `diff` fact then reads short, never long.
 */
const MADE_HERE = /^(commit( \((amend|initial|merge|cherry-pick)\))?|cherry-pick|revert|am|[a-z -]*\((pick|reword|edit|squash|fixup)\)):/

/**
 * The commits this checkout's HEAD record says were made here — committed,
 * amended, picked, reworded — as opposed to brought in by a pull, a reset or
 * a checkout. Null when there is no such record to read.
 */
const madeHere = async (cwd: string): Promise<ReadonlySet<string> | null> => {
  const log = await gitOr(cwd, ['log', '-g', '--format=%H%x09%gs', '-n', '10000', 'HEAD', '--'])
  if (log === null || log.trim() === '') return null
  const out = new Set<string>()
  for (const line of log.split('\n')) {
    const tab = line.indexOf('\t')
    if (tab > 0 && MADE_HERE.test(line.slice(tab + 1))) out.add(line.slice(0, tab))
  }
  return out
}

/**
 * The commits made in this checkout between two of its revisions, newest
 * first, with when each was made; `base` null for all there are. A pull, a
 * reset or a switch makes none. Null when the checkout keeps no such record,
 * or Git could not say.
 */
export const commitsMadeIn = async (cwd: string, base: Sha | null, head: Sha): Promise<readonly { readonly commit: Sha; readonly at: number }[] | null> => {
  const [log, range] = await Promise.all([
    gitOr(cwd, ['log', '-g', '--date=unix', '--format=%H%x09%gd%x09%gs', '-n', '10000', 'HEAD', '--']),
    gitOr(cwd, ['rev-list', '-n', '10000', base === null ? head : `${base}..${head}`, '--']),
  ])
  if (log === null || log.trim() === '' || range === null) return null
  const within = new Set(range.split('\n'))
  const out = new Map<string, { commit: Sha; at: number }>()
  for (const line of log.split('\n')) {
    const [commit = '', when = '', ...said] = line.split('\t')
    const at = Number(/@\{(\d+)/.exec(when)?.[1])
    if (within.has(commit) && MADE_HERE.test(said.join('\t')) && Number.isFinite(at) && !out.has(commit)) out.set(commit, { commit, at: at * 1000 })
  }
  return [...out.values()]
}

/**
 * What a checkout's work changes, committed work only: the `diff` fact.
 *
 * Measured from `since` when it is given and the checkout's history leads
 * from it — the commit the card's holder was at when it took the card — as
 * the card's own work: the non-merge commits on the checkout's first-parent
 * line since then that were made in this checkout, as its own record of
 * HEAD's moves says. So a pull is not the step's work whether or not the
 * step has pushed since, a merge brings nothing of its own, and a Seat's
 * second card is measured from where that card began. With no such record
 * (reflogs off, or removed), what the remote's copy of the branch held when
 * the card was taken (`upstream`) is set aside instead — which keeps a push
 * of the step's own commits and cannot tell a later pull apart. What neither
 * can tell apart is whose commit it is: on a checkout several Seats share,
 * every commit made in it while the card was held counts. With no usable
 * `since`, what the branch changes against the base branch it came from —
 * nothing, on the base branch itself.
 *
 * Measured up to `until` when it is given, never to HEAD as the checkout
 * stands now: `until` is where a card's own checkout stood the moment it
 * stopped being held (finished, released or abandoned), recorded once, at
 * that moment. A card still held passes no `until`, and is measured all the
 * way to HEAD, because its own work is still landing. A card that has
 * stopped is measured to `until` on every later look, whatever else has
 * since been committed on a checkout the next card goes on to share — so its
 * diff never picks up work it never touched. When `until` is given and
 * `since..until` cannot be computed at all (history rewritten, an object
 * gone), the answer is null, never a diff against the base branch instead:
 * a bound that was asked for and could not be kept is not answered with a
 * different question in the same shape.
 *
 * The first measure names the commits it counted (`commits`), because its range
 * also holds the ones it left out. The second is of its whole range.
 */
export const diffOf = async (
  cwd: string,
  since: Sha | null = null,
  options: { readonly upstream?: Sha | null; readonly until?: Sha | null } = {},
): Promise<{ readonly files: number; readonly added: number; readonly removed: number; readonly from: Sha; readonly to: Sha; readonly commits?: readonly Sha[] } | null> => {
  const revision = await revisionOf(cwd)
  if (!revision) return null
  const end = options.until ?? revision.head
  const began = since !== null && isSha(since) && (since === end || (await gitOr(cwd, ['merge-base', '--is-ancestor', since, end])) !== null)
    ? since : null
  if (began !== null) {
    const here = await madeHere(cwd)
    // Without the record, the remote as it stood when the card was taken; a card from before that was kept, the remote now.
    const setAside = here ? null
      : options.upstream !== undefined ? (options.upstream !== null && isSha(options.upstream) ? options.upstream : null)
        : await upstreamOf(cwd)
    const log = await gitOr(cwd, [
      'log', '--first-parent', '--no-merges', '--no-ext-diff', '--no-textconv', '--numstat', '--format=%x00%H', `${began}..${end}`,
      ...(setAside ? ['--not', setAside] : []), '--',
    ])
    if (log === null) return null
    const files = new Set<string>()
    let added = 0
    let removed = 0
    const commits: Sha[] = []
    for (const commit of log.split('\0').slice(1)) {
      const [sha, ...lines] = commit.split('\n')
      if (here && !here.has(sha!.trim())) continue
      commits.push(sha!.trim())
      for (const line of lines) {
        const found = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line)
        if (!found) continue
        files.add(found[3]!)
        added += found[1] === '-' ? 0 : Number(found[1])
        removed += found[2] === '-' ? 0 : Number(found[2])
      }
    }
    return { files: files.size, added, removed, from: began, to: end, ...(commits.length > 0 && commits.length <= COUNTED_COMMITS ? { commits } : {}) }
  }
  /* `until` was given, so a bound was asked for — this card has stopped,
     never diffed against a live HEAD again. When the range to it cannot be
     computed (history rewritten out from under it, an object gone), there is
     no bound left to keep: falling back to a diff against the base branch
     would be answering a different question with the same shape, silently.
     No fact is better than a fact that looks like the one asked for. */
  if (options.until !== undefined && options.until !== null) return null
  const base = await baseOf(cwd)
  if (!base) return null
  const from = (await gitOr(cwd, ['merge-base', base, revision.head]))?.trim() ?? ''
  if (!isSha(from)) return null
  const shortstat = (await gitOr(cwd, ['diff', '--no-ext-diff', '--no-textconv', '--shortstat', from, revision.head])) ?? ''
  const number = (pattern: RegExp): number => Number(pattern.exec(shortstat)?.[1] ?? 0)
  return {
    files: number(/(\d+) files? changed/),
    added: number(/(\d+) insertions?\(\+\)/),
    removed: number(/(\d+) deletions?\(-\)/),
    from,
    to: revision.head,
  }
}
