import { access } from 'node:fs/promises'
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

/** Returns null when `root` is not inside a repository, which is not an error. */
export const status = async (root: string, signal?: AbortSignal): Promise<GitStatus | null> => {
  let top: string
  try {
    top = (await git(root, ['rev-parse', '--show-toplevel'], signal)).trim()
  } catch {
    return null
  }

  const [branch, porcelain, underway, headSha] = await Promise.all([
    git(top, ['symbolic-ref', '--short', '-q', 'HEAD'], signal).then((out) => out.trim()).catch(() => null),
    git(top, ['status', '--porcelain=v1', '-z', '--untracked-files=normal'], signal).catch(() => ''),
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
    if (entry.index !== ' ' && entry.index !== '?') {
      files.push({ path: entry.path, status: STATUS_CODES[entry.index] ?? 'modified', staged: true })
    }
    if (entry.worktree !== ' ') {
      files.push({ path: entry.path, status: STATUS_CODES[entry.worktree] ?? 'modified', staged: false })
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
  }
}

export const diff = async (
  root: string,
  options: { readonly path?: string; readonly staged?: boolean } = {},
): Promise<string> => {
  // The a/ and b/ every reader of a patch expects, whatever diff.noprefix or diff.mnemonicPrefix says (#171).
  const args = ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--src-prefix=a/', '--dst-prefix=b/']
  if (options.staged) args.push('--cached')
  if (options.path) args.push('--', options.path.replaceAll('\\', '/'))
  try {
    return await git(root, args)
  } catch {
    return ''
  }
}
