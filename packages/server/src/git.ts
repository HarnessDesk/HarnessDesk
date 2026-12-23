import { createHash } from 'node:crypto'
import { access, lstat, readFile, readlink, stat } from 'node:fs/promises'
import { resolve } from 'node:path'

import { parsePorcelain } from './porcelain.js'
import type { GitConclusion, GitFileStatus, GitStatus } from '@harnessdesk/protocol'
import { readGit } from './git-read.js'

/** Git status and diffs for the changes view. Read-only: nothing here mutates a repo. */

/**
 * `signal`, when given, is on top of the 20s timeout below, never instead of
 * it: a caller bounding a read shorter than that (`workspace/recent`'s own
 * bound, #948) kills this process the moment its own deadline fires, rather
 * than leaving it to run for the full 20s regardless — `execFile` kills the
 * child on either the timeout or an aborted signal, so the only change here
 * is handing it one.
 */
const git = async (root: string, args: string[], signal?: AbortSignal): Promise<string> => {
  const { stdout } = await readGit(root, args, {
    timeout: 20_000,
    maxBuffer: 32 * 1024 * 1024,
    ...(signal ? { signal } : {}),
  })
  return stdout
}

/**
 * Which of these paths are gitlinks (mode 160000 in the index) — submodules, each its own
 * repository. Asked of `ls-files --stage`, in chunks so a long list stays inside an argument limit.
 */
export const gitlinkPaths = async (root: string, paths: readonly string[], signal?: AbortSignal): Promise<Set<string>> => {
  const found = new Set<string>()
  for (let at = 0; at < paths.length; at += 200) {
    const out = await git(root, ['ls-files', '--stage', '-z', '--', ...paths.slice(at, at + 200).map((path) => `:(literal)${path}`)], signal).catch(() => '')
    for (const record of out.split('\0')) {
      const tab = record.indexOf('\t')
      if (tab > 0 && record.startsWith('160000 ')) found.add(record.slice(tab + 1))
    }
  }
  return found
}

const STATUS_CODES: Record<string, GitFileStatus['status']> = {
  M: 'modified',
  A: 'added',
  D: 'deleted',
  R: 'renamed',
  C: 'added',
  U: 'conflicted',
  '?': 'untracked',
}

/** The states git reports while a merge is unresolved (git-status(1), "Short Format"). */
const UNMERGED = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'])

/**
 * The pseudo-refs `git commit` looks for, and what each says it is
 * concluding. In git's order: `determine_whence` reads `MERGE_HEAD` first
 * and asks the sequencer afterwards.
 */
const CONCLUSIONS = [
  ['MERGE_HEAD', 'merge'],
  ['CHERRY_PICK_HEAD', 'cherry-pick'],
  ['REVERT_HEAD', 'revert'],
] as const satisfies readonly (readonly [string, GitConclusion])[]

/**
 * What a commit in this repository would conclude, or `null` for an ordinary
 * one — the evidence a commit's *shape* is chosen on, so that the choice is
 * never inferred from something else.
 *
 * These are the files `git commit` itself consults to decide what it is
 * finishing, so asking the same question of the same files cannot disagree
 * with git about the answer. Asked through `rev-parse --git-path`, which
 * finds them where they actually are: inside a linked worktree `.git` is a
 * file, the pseudo-refs live in that worktree's own directory under the main
 * repository, and `<root>/.git/MERGE_HEAD` would miss every merge.
 *
 * Measured on git 2.50.1: a partial commit is refused outright while
 * `MERGE_HEAD` exists ("cannot do a partial commit during a merge") or
 * `CHERRY_PICK_HEAD` does ("… during a cherry-pick"). A revert's is not —
 * `git commit` never reads `REVERT_HEAD` — but the partial commit it takes
 * there clears the pseudo-ref and records a commit that says it is the
 * revert while holding only part of it, so all three are reported alike and
 * `commitAll` treats them alike.
 */
export const concluding = async (root: string, signal?: AbortSignal): Promise<GitConclusion | null> => {
  const args = CONCLUSIONS.flatMap(([file]) => ['--git-path', file])
  const printed = await git(root, ['rev-parse', ...args], signal).catch(() => '')
  const where = printed
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  if (where.length !== CONCLUSIONS.length) return null
  for (const [index, [, what]] of CONCLUSIONS.entries()) {
    const path = resolve(root, where[index] ?? '')
    const there = await access(path).then(
      () => true,
      () => false,
    )
    if (there) return what
  }
  return null
}

/**
 * Which attempt at a merge is underway, told apart from an earlier attempt at
 * the same merge: the identity of the `MERGE_HEAD` file itself. Git writes
 * that file when a merge stops and deletes it when the merge is concluded or
 * aborted, so merging the same commit into the same branch again writes a new
 * one, with a new change time (and usually a new inode), though the commit it
 * names is the same (#2558). Null with no merge underway, or when the file
 * cannot be read. Found through `rev-parse --git-path`, as `concluding` is.
 */
export const mergeAttempt = async (root: string, signal?: AbortSignal): Promise<string | null> => {
  const where = (await git(root, ['rev-parse', '--git-path', 'MERGE_HEAD'], signal).catch(() => '')).trim()
  if (!where) return null
  const file = await stat(resolve(root, where), { bigint: true }).catch(() => null)
  return file ? `${file.ino}:${file.ctimeNs}:${file.mtimeNs}` : null
}

/** `major.minor` of the git these reads run, or null when it cannot be told. */
export type GitVersion = readonly [major: number, minor: number]

/** The first git that reads `core.commentString`; an older one ignores the key. */
const COMMENT_STRING_SINCE: GitVersion = [2, 45]

const atLeast = (version: GitVersion, floor: GitVersion): boolean =>
  version[0] !== floor[0] ? version[0] > floor[0] : version[1] >= floor[1]

let versionRead: Promise<GitVersion | null> | null = null

/**
 * The installed git's version, asked once per process: every read here runs
 * the same `git` from the same `PATH`. A failed ask is not kept, so the next
 * caller asks again.
 */
const gitVersion = (root: string): Promise<GitVersion | null> => {
  versionRead ??= git(root, ['--version']).then(
    (out) => {
      const found = /^git version (\d+)\.(\d+)/.exec(out.trim())
      return found ? [Number(found[1]), Number(found[2])] as const : null
    },
    () => {
      versionRead = null
      return null
    },
  )
  return versionRead
}

/**
 * What starts a comment line, from the `core.comment*` entries in the order
 * git reads them (`<name>\n<value>` each) and the version of the git that
 * wrote the message. On git 2.45+ `core.commentChar` and `core.commentString`
 * are one setting under two names (a string of any length under either), so
 * the one set last wins. An older git does not know `core.commentString` and
 * ignores it, so it is passed over there: a repository that sets both for
 * old and new gits alike has its message written with `commentChar` (#2592).
 * An unknown version is taken to be a current one. `auto` picks a character
 * per message when `git commit` opens it; what git wrote into the file before
 * then used `#`.
 */
export const commentPrefixOf = (entries: readonly string[], version: GitVersion | null): string => {
  const honoured = version === null || atLeast(version, COMMENT_STRING_SINCE)
    ? entries
    : entries.filter((entry) => !entry.toLowerCase().startsWith('core.commentstring\n'))
  const last = honoured.at(-1)
  const value = last && last.includes('\n') ? last.slice(last.indexOf('\n') + 1) : ''
  return value.length === 0 || value.includes('\n') || value.toLowerCase() === 'auto' ? '#' : value
}

const commentPrefix = async (root: string, signal?: AbortSignal): Promise<string> => {
  // `-z` answers `<name>\n<value>\0` per entry, so a value is read whole.
  const entries = (await git(root, ['config', '-z', '--get-regexp', '^core\\.comment(char|string)$'], signal).catch(() => '')).split('\0').filter(Boolean)
  return commentPrefixOf(entries, entries.length > 0 ? await gitVersion(root) : null)
}

/**
 * The message git has waiting for the commit that concludes what is underway
 * — `MERGE_MSG`, which a merge, a cherry-pick or a revert that stopped on a
 * conflict writes — as `git commit` would offer it to edit: its comment lines
 * (the "Conflicts:" list) taken out, in the comment character this
 * repository uses. Null with nothing underway, or nothing written.
 *
 * Found through `rev-parse --git-path`, for the same reason `concluding` is:
 * inside a linked worktree it is not under `<root>/.git`.
 */
export const concludingMessage = async (root: string, signal?: AbortSignal): Promise<string | null> => {
  if ((await concluding(root, signal)) === null) return null
  const where = (await git(root, ['rev-parse', '--git-path', 'MERGE_MSG'], signal).catch(() => '')).trim()
  if (!where) return null
  const text = await readFile(resolve(root, where), 'utf8').catch(() => null)
  if (text === null) return null
  const comment = await commentPrefix(root, signal)
  const kept = text.replace(/\r\n/g, '\n').split('\n').filter((line) => !line.startsWith(comment)).join('\n')
  const message = kept.replace(/\n{3,}/g, '\n\n').trim()
  return message.length > 0 ? message : null
}

/** What git writes a conflict's markers at when no attribute says otherwise. */
const DEFAULT_CONFLICT_MARKER_SIZE = 7

/**
 * How long the conflict markers git writes into `path` are: its
 * `conflict-marker-size` attribute, read as git's merge reads it — a positive
 * whole number at the front of the value, and anything else (unset, `set`,
 * a word, zero) the default seven. `path` is relative to the repository's
 * top, as `status` reports it, so the attributes are asked from there,
 * whichever folder of the repository `root` is. Outside a repository it is
 * the default.
 */
export const conflictMarkerSize = async (root: string, path: string, signal?: AbortSignal): Promise<number> => {
  const top = (await git(root, ['rev-parse', '--show-toplevel'], signal).catch(() => '')).trim()
  if (!top) return DEFAULT_CONFLICT_MARKER_SIZE
  // `-z` answers `<path>\0<attribute>\0<value>\0`, whatever the path holds.
  const answer = await git(top, ['check-attr', '-z', 'conflict-marker-size', '--', path.replaceAll('\\', '/')], signal).catch(() => '')
  const size = Number.parseInt(answer.split('\0')[2] ?? '', 10)
  return Number.isSafeInteger(size) && size > 0 ? size : DEFAULT_CONFLICT_MARKER_SIZE
}

/** Returns null when `root` is not inside a repository, which is not an error. */
export const status = async (root: string, signal?: AbortSignal, strict = false): Promise<GitStatus | null> => {
  let top: string
  try {
    top = (await git(root, ['rev-parse', '--show-toplevel'], signal)).trim()
  } catch {
    return null
  }

  const [branch, porcelain, underway, headSha] = await Promise.all([
    git(top, ['symbolic-ref', '--short', '-q', 'HEAD'], signal).then((out) => out.trim()).catch(() => null),
    // `all`, not `normal`: a new folder is one `?? dir/` row under `normal`, while the
    // review's patches (`diff`) are built per file, and the two are joined by exact path.
    git(top, ['status', '--porcelain=v1', '-z', '--untracked-files=all'], signal).catch(error => { if (strict) throw error; return '' }),
    concluding(top, signal),
    git(top, ['rev-parse', '--verify', 'HEAD'], signal).then((out) => out.trim()).catch(() => null),
  ])

  const files: GitFileStatus[] = []
  for (const entry of parsePorcelain(porcelain)) {
    /* One entry per column that says something. A file can be in both at
       once — `MM` is a change staged and another made on top of it, `AM` a
       new file edited after `git add` — and read as one entry the index
       letter won, so the working tree's change was in no view at all (#31). */
    if (UNMERGED.has(entry.index + entry.worktree)) {
      /* A merge's own states. The conflict is resolved in the working tree,
         so that is where the file is, once: read by its index letter it was
         listed as staged, whose diff for it is only "* Unmerged path". */
      files.push({ path: entry.path, status: 'conflicted', staged: false })
      continue
    }
    /* A rename is only ever in the index column (see `porcelain.ts`), and the
       working tree's change on top of it is the moved file's content. Both
       entries carry the origin, so neither view reads a move as an edit of a
       file that was always there (#2455). */
    const origin = entry.index === 'R' && entry.origin ? { origin: entry.origin } : {}
    if (entry.index !== ' ' && entry.index !== '?') {
      files.push({ path: entry.path, status: STATUS_CODES[entry.index] ?? 'modified', staged: true, ...origin })
    }
    if (entry.worktree !== ' ') {
      files.push({ path: entry.path, status: STATUS_CODES[entry.worktree] ?? 'modified', staged: false, ...origin })
    }
  }

  const candidates = files.filter((file) => !file.staged && (file.status === 'modified' || file.status === 'added' || file.status === 'deleted'))
  if (candidates.length > 0) {
    const links = await gitlinkPaths(top, candidates.map((file) => file.path), signal)
    if (links.size > 0) {
      files.forEach((file, index) => { if (!file.staged && links.has(file.path)) files[index] = { ...file, submodule: true } })
    }
  }

  let ahead = 0
  let behind = 0
  try {
    const counts = await git(top, ['rev-list', '--left-right', '--count', '@{upstream}...HEAD'], signal)
    const [behindText, aheadText] = counts.trim().split(/\s+/)
    behind = Number(behindText ?? 0)
    ahead = Number(aheadText ?? 0)
  } catch {
    // No upstream configured; leaving both at zero is the honest answer.
  }

  return {
    root: top,
    headSha,
    branch: branch && branch !== 'HEAD' ? branch : null,
    ahead,
    behind,
    files,
    concluding: underway,
    mergeHead: underway === 'merge' ? (await git(top, ['rev-parse', '-q', '--verify', 'MERGE_HEAD'], signal).catch(() => '')).trim() || null : null,
    mergeAttempt: underway === 'merge' ? await mergeAttempt(top, signal) : null,
  }
}

/** An untracked file larger than this is listed but not read into a diff. */
const UNTRACKED_DIFF_BYTES = 1024 * 1024
/** At most this many untracked files, and this many bytes in all, are read for one diff; the rest are listed with no content. */
const UNTRACKED_DIFF_FILES = 200
const UNTRACKED_DIFF_TOTAL_BYTES = 4 * 1024 * 1024
const UNTRACKED_READ_CONCURRENCY = 8

const C_QUOTES: Readonly<Record<number, string>> = { 7: 'a', 8: 'b', 9: 't', 10: 'n', 11: 'v', 12: 'f', 13: 'r', 34: '"', 92: '\\' }
/** A path as git writes it in a header: quoted, with octal bytes, when it holds a control character, quote, backslash or non-ASCII byte. */
export const quoteGitPath = (path: string): string => {
  const bytes = Buffer.from(path, 'utf8')
  if (!bytes.some((byte) => byte < 0x20 || byte === 34 || byte === 92 || byte >= 0x7f)) return path
  let out = '"'
  for (const byte of bytes) {
    const named = C_QUOTES[byte]
    out += named ? `\\${named}` : byte < 0x20 || byte >= 0x7f ? `\\${byte.toString(8).padStart(3, '0')}` : String.fromCharCode(byte)
  }
  return `${out}"`
}

/** What git writes above a new file's hunk; alone, it is a file listed with no content. */
const newFileHeader = (path: string): string => {
  const a = quoteGitPath(`a/${path}`)
  const b = quoteGitPath(`b/${path}`)
  // A name with a space ends its +++ line with a tab, so patch(1) finds where it ends.
  const named = b.startsWith('"') || !b.includes(' ') ? b : `${b}\t`
  return `diff --git ${a} ${b}\nnew file mode 100644\n--- /dev/null\n+++ ${named}\n`
}

/**
 * The patch git would write for a new file, built here because `git diff`
 * never sees an untracked path. Null for what is not a file; a header alone
 * for one with nothing to show or past the caps. `reserve` says whether this
 * file may still be read.
 */
const untrackedPatch = async (root: string, path: string, reserve: (size: number) => boolean, strict = false): Promise<string | null> => {
  try {
    const full = resolve(root, path)
    const info = await lstat(full)
    const header = newFileHeader(path)
    // Opaque files have no lines for the reader, but the comparison still needs
    // an identity. Keep the read cap for large untracked files.
    const opaque = (identity: Buffer | string) => strict ? `index ${createHash('sha256').update(identity).digest('hex')}\n` : ''
    if (!info.isFile()) {
      return strict && info.isSymbolicLink() ? header + opaque(await readlink(full)) : null
    }
    if (info.size === 0) return header
    if (info.size > UNTRACKED_DIFF_BYTES || !reserve(info.size)) {
      return header + opaque(JSON.stringify([info.size, info.ino, info.mtimeMs, info.ctimeMs]))
    }
    const bytes = await readFile(full)
    // What git itself writes for a new binary file once it is added, so the file reads as binary, not as empty (#2453).
    if (bytes.includes(0)) return `${header}${opaque(bytes)}Binary files /dev/null and ${quoteGitPath(`b/${path}`)} differ\n`
    const text = bytes.toString('utf8')
    const lines = text.split('\n')
    const endsWithNewline = text.endsWith('\n')
    if (endsWithNewline) lines.pop()
    const body = lines.map((line) => `+${line}`).join('\n')
    return `${header}@@ -0,0 +1,${lines.length} @@\n${body}\n${endsWithNewline ? '' : '\\ No newline at end of file\n'}`
  } catch {
    return null
  }
}

/** Every untracked patch, read a few at a time and within the caps. */
const untrackedPatches = async (root: string, names: readonly string[], strict?: boolean): Promise<string[]> => {
  let files = 0
  let total = 0
  const reserve = (size: number): boolean => {
    if (files >= UNTRACKED_DIFF_FILES || total + size > UNTRACKED_DIFF_TOTAL_BYTES) return false
    files += 1
    total += size
    return true
  }
  const out: (string | null)[] = new Array(names.length).fill(null)
  let next = 0
  const worker = async (): Promise<void> => {
    for (let at = next++; at < names.length; at = next++) out[at] = await untrackedPatch(root, names[at]!, reserve, strict)
  }
  await Promise.all(Array.from({ length: Math.min(UNTRACKED_READ_CONCURRENCY, names.length) }, worker))
  return out.filter((patch): patch is string => patch !== null)
}

export const diff = async (
  root: string,
  /** `from` compares the working tree with that commit, what is staged included, rather than with the index. */
  options: { readonly path?: string; readonly staged?: boolean; readonly strict?: boolean; readonly from?: string } = {},
): Promise<string> => {
  // The a/ and b/ every reader of a patch expects, whatever diff.noprefix or diff.mnemonicPrefix says (#171).
  const args = ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--src-prefix=a/', '--dst-prefix=b/']
  if (options.strict) args.push('--full-index')
  if (options.staged) args.push('--cached')
  if (options.from) args.push(options.from)
  if (options.path) args.push('--', options.path.replaceAll('\\', '/'))
  let tracked = ''
  try {
    tracked = await git(root, args)
  } catch (error) {
    if (options.strict) throw error
    tracked = ''
  }
  if (options.staged) return tracked
  // A new file is not in git's diff until it is added, so it would be listed
  // with no count and no content (#2343). It reads as added, like a staged one.
  try {
    const listing = ['ls-files', '--others', '--exclude-standard', '-z']
    if (options.path) listing.push('--', options.path.replaceAll('\\', '/'))
    const names = (await git(root, listing)).split('\0').filter(Boolean)
    return tracked + (await untrackedPatches(root, names, options.strict)).join('')
  } catch (error) {
    if (options.strict) throw error
    return tracked
  }
}
