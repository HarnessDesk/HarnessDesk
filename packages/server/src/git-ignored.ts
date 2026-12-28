import { createHash } from 'node:crypto'
import { basename, join } from 'node:path'

import { gitFiltersOff, gitMergeDriversOff } from './git-hardening.js'
import { readGit, streamGitFields } from './git-read.js'
import { GIT_REASON_NAMES } from './git-reason.js'
import { isSha } from './git-revision.js'
import { lstat, opendir } from './plain-fs.js'

export const MERGE_PREVIEW_FAILURE = 'Git could not preview the merge. No checkout files were changed.'
const IGNORED_CHECK_FAILURE = 'Git could not check for ignored files. No checkout files were changed.'

const git = async (root: string, args: readonly string[]): Promise<string> =>
  (await readGit(root, args, { timeout: 60_000 })).stdout

const listGit = (root: string, args: readonly string[], onField: Parameters<typeof streamGitFields>[2]): Promise<void> =>
  streamGitFields(root, args, onField, { timeout: 60_000 })

function* parents(path: string): Iterable<string> {
  for (let end = path.lastIndexOf('/'); end > 0; end = path.lastIndexOf('/', end - 1)) {
    yield path.slice(0, end)
  }
}

const absent = (error: NodeJS.ErrnoException): null => {
  if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
  throw error
}

const overwrittenInDirectory = async (root: string, directory: string, path: string): Promise<string | null> => {
  let entry = directory
  for (const segment of path.slice(directory.length + 1).split('/')) {
    entry += `/${segment}`
    const found = await lstat(join(root, entry)).catch(absent)
    if (!found) return null
    if (!found.isDirectory()) return entry
  }
  const dir = await opendir(join(root, path))
  try { return await dir.read() ? path : null }
  finally { await dir.close() }
}

async function* filesWithin(root: string, folder: string): AsyncGenerator<string> {
  for await (const entry of await opendir(join(root, folder))) {
    const path = `${folder}/${entry.name}`
    if (entry.isDirectory()) yield* filesWithin(root, path)
    else yield path
  }
}

/** What Git removes to write `path`: a file where one of its folders goes, or all that a folder of its own name holds. */
async function* filesInTheWay(root: string, path: string): AsyncGenerator<string> {
  const above = [...parents(path)].reverse()
  for (const at of [...above, path]) {
    const found = await lstat(join(root, at)).catch(absent)
    if (!found) return
    if (found.isDirectory()) continue
    if (at !== path) yield at
    return
  }
  yield* filesWithin(root, path)
}

const ancestor = async (root: string, from: string, to: string): Promise<boolean> =>
  git(root, ['merge-base', '--is-ancestor', from, to]).then(() => true, (error: unknown) => {
    if ((error as { code?: unknown }).code === 1) return false
    throw error
  })

/** ORT can put an incoming file at a new path when this side renamed its directory. */
const resultTree = async (root: string, from: string, to: string, base?: string): Promise<string | null> => {
  let tree: string | undefined
  try {
    const filters = await gitFiltersOff(root)
    const drivers = await gitMergeDriversOff(root)
    await listGit(root, [...filters, ...drivers, '-c', 'merge.renormalize=false',
      'merge-tree', '--write-tree', '--allow-unrelated-histories', '--name-only', '--no-messages', '-z',
      ...(base ? ['--merge-base', base] : []), from, to], field => { tree ??= field })
  } catch (error) {
    const failed = error as { code?: unknown; stderr?: string }
    // The direct incoming paths still protect Git versions without these options.
    if (failed.code === 129 && /unknown option [`'](?:write-tree|allow-unrelated-histories|merge-base|no-messages)['`]/.test(failed.stderr ?? '')) {
      return null
    }
    if (failed.code !== 1) throw new Error(MERGE_PREVIEW_FAILURE, { cause: error })
  }
  if (!tree || !isSha(tree)) throw new Error(MERGE_PREVIEW_FAILURE)
  return tree
}

/** Collects the ignored files standing where Git is about to write, in the checkout whose top is `root`. */
const ignoredFiles = async (root: string) => {
  const ignoreCase = await git(root, ['config', '--bool', '--get', 'core.ignorecase']).then(out => out.trim() === 'true', (error: unknown) => {
    if ((error as { code?: unknown }).code === 1) return false
    throw error
  })
  const key = (path: string): string => ignoreCase ? path.toLowerCase() : path
  const entries = new Map<string, string>()
  const containsIgnored = new Map<string, string>()
  const collisions = new Set<string>()
  /** Reads what is ignored now; false when nothing is. */
  const look = async (): Promise<boolean> => {
    entries.clear()
    containsIgnored.clear()
    // Keep only ignored entries from status. With renames off, every record has one field.
    await listGit(root, ['status', '--porcelain=v1', '-z', '--ignored=matching',
      '--untracked-files=normal', '--ignore-submodules=all', '--no-renames'], field => {
      if (!field.startsWith('!! ')) return
      const path = field.slice(3)
      const at = key(path.replace(/\/$/, ''))
      entries.set(at, path)
      for (const parent of parents(at)) containsIgnored.set(parent, path)
    })
    return entries.size > 0
  }
  const inspect = (path: string): void | Promise<void> => {
    if (!path) return
    const at = key(path)
    const conflict = entries.get(at) ?? containsIgnored.get(at)
    if (conflict) collisions.add(conflict)
    for (const parent of parents(path)) {
      const ignoredParent = entries.get(key(parent))
      if (!ignoredParent) continue
      if (ignoredParent.endsWith('/')) {
        return overwrittenInDirectory(root, parent, path).then(overwritten => {
          if (overwritten) collisions.add(overwritten)
        })
      }
      collisions.add(ignoredParent)
      break
    }
  }
  /**
   * What a hard reset to `revision` writes back: every path it has that the
   * index or the disk no longer does. `index` leaves the disk out, as
   * `reset --merge` does. `stashed` is the reset inside a stash, which has just
   * put a file at such a path in the stash, so only other files are lost.
   */
  const inspectReset = (revision: string, how: { readonly index?: boolean; readonly stashed?: boolean } = {}): Promise<void> =>
    listGit(root, ['diff-index', ...(how.index ? ['--cached'] : []), '--no-renames', '--ignore-submodules=all',
      '--name-only', '--diff-filter=DU', '-z', revision, '--'], how.stashed
      ? async path => {
        const found = path ? await lstat(join(root, path)).catch(absent) : null
        if (!found || found.isDirectory()) await inspect(path)
      }
      : inspect)
  return { look, inspect, inspectReset, collisions }
}

const topOf = async (cwd: string): Promise<string> => (await git(cwd, ['rev-parse', '--show-toplevel'])).replace(/\r?\n$/, '')

/** Whether the person has Git move submodules along with the project (`submodule.recurse`). */
export const recursesSubmodules = (root: string): Promise<boolean> =>
  git(root, ['config', '--bool', '--get', 'submodule.recurse']).then(out => out.trim() === 'true', (error: unknown) => {
    if ((error as { code?: unknown }).code === 1) return false
    throw error
  })

/**
 * The ignored files inside the submodules that `tree` moves. Git has no guard
 * for them: `--no-overwrite-ignore` stops at the project's own files. A
 * submodule without the commit is left to Git, which cannot move it either,
 * unless `fetch` can bring the commit first.
 */
const inSubmodules = async (root: string, tree: string, fetch?: () => Promise<void>): Promise<string[]> => {
  const links: { readonly path: string; readonly at: string }[] = []
  await listGit(root, ['ls-tree', '-r', '-z', tree], entry => {
    const link = /^160000 commit ([0-9a-f]+)\t([\s\S]+)$/.exec(entry)
    if (link) links.push({ at: link[1]!, path: link[2]! })
  })
  const found: string[] = []
  for (const { path, at } of links) {
    const inside = join(root, path)
    if (!await lstat(join(inside, '.git')).catch(absent)) continue
    const has = (): Promise<boolean> => git(inside, ['cat-file', '-e', `${at}^{commit}`]).then(() => true, () => false)
    if (!await has()) {
      if (!fetch) continue
      await fetch()
      if (!await has()) throw new Error(`The submodule ${path} does not have the commit this project needs. No checkout files were changed.`)
    }
    const files = await ignoredFiles(inside)
    if (await files.look()) await files.inspectReset(at)
    for (const name of [...files.collisions, ...await inSubmodules(inside, at, fetch)]) found.push(`${path}/${name}`)
  }
  return found
}

interface Writes {
  readonly merge?: boolean
  readonly changeFrom?: string | null
  readonly replay?: boolean
  /** Git sets local edits aside first (an automatic stash), which puts every tracked file back. */
  readonly stashes?: boolean
  /** Submodules follow the result; `fetch` brings a commit one of them lacks. */
  readonly submodules?: { readonly fetch: () => Promise<void> }
}

/**
 * Protect ignored files before a write Git cannot guard itself, or before
 * removing a worktree whose branch we are about to check out.
 */
const checkIgnoredPaths = async (root: string, revisions: readonly string[], options: Writes): Promise<readonly string[]> => {
  const files = await ignoredFiles(root)
  const { inspect, collisions } = files
  if (!await files.look() && !options.submodules) return []

  const head = await git(root, ['rev-parse', '-q', '--verify', 'HEAD']).then(out => out.trim(), (error: unknown) => {
    if ((error as { code?: unknown }).code === 1) return null
    throw error
  })

  const inspectWrites = (from: string | null, tree: string): Promise<void> => listGit(root, from
    ? ['diff-tree', '-r', '--no-commit-id', '--no-renames', '--ignore-submodules=none', '--name-only', '--diff-filter=ACMRT', '-z', from, tree, '--']
    : ['ls-tree', '-r', '--name-only', '-z', tree], inspect)

  for (const revision of revisions) {
    if (collisions.size > 0) break
    const from = options.changeFrom === undefined ? head : options.changeFrom
    const alreadyContains = head !== null && (options.merge || options.replay) && await ancestor(root, revision, head)
    if (alreadyContains && options.merge) continue
    // A rebase sets edits aside even when it then finds nothing to do.
    if (options.stashes && head) await files.inspectReset(head, { stashed: true })
    // Rebase can leave a linear history exactly where it is, even if the ancestor had other files.
    if (alreadyContains && options.replay && !(await git(root, ['rev-list', '--merges', '-1', `${revision}..${head}`])).trim()) continue
    const divergent = options.merge && head && revisions.length === 1 && !await ancestor(root, head, revision)
    const tree = divergent ? await resultTree(root, head, revision) : null
    const result = options.changeFrom && head && head !== options.changeFrom ? await resultTree(root, head, revision, options.changeFrom) : null
    // Previewing a merge takes a while, so the files are read again after it.
    if (tree || result) await files.look()
    await inspectWrites(from, tree ?? revision)
    if (result) await inspectWrites(head, result)
    if (options.submodules) for (const path of await inSubmodules(root, tree ?? revision, options.submodules.fetch)) collisions.add(path)
    if (!head || collisions.size > 0) continue
    if (options.replay && !alreadyContains) {
      // The replay can write an ignored path even when neither branch tip has it.
      await listGit(root, ['log', '--format=', '--right-only', '--cherry-pick', '--no-merges',
        '--no-renames', '--ignore-submodules=none', '--name-only', '--diff-filter=ACMRT', '-z', `${revision}...${head}`, '--'], inspect)
    }
  }
  return [...collisions]
}

/** The refusal's sentence: which files, and how many more. */
const inTheWay = (root: string, names: readonly string[], what = 'Ignored files'): string => {
  const more = names.length - GIT_REASON_NAMES
  return `${what} in ${basename(root)} would be overwritten: ${names.slice(0, GIT_REASON_NAMES).join(', ')}${more > 0 ? ` and ${more} more` : ''}.`
}

/** Stops, naming the files, when `find` finds any; stops as well when it cannot tell. */
const stopFor = async (cwd: string, find: (root: string) => Promise<readonly string[]>, unread = IGNORED_CHECK_FAILURE): Promise<void> => {
  let root = cwd
  const names = await topOf(cwd).then(top => find(root = top)).catch((error: Error) => {
    if (error.message.endsWith('No checkout files were changed.')) throw error
    throw new Error(unread, { cause: error })
  })
  if (names.length > 0) throw new Error(`${inTheWay(root, names)} Move them before trying again.`)
}

/** Without `options`, the write is a plain switch to the one revision, which can move submodules too. */
export const assertIgnoredFilesPreserved = async (cwd: string, revisions: readonly string[], options?: Writes): Promise<void> => {
  await stopFor(cwd, root => checkIgnoredPaths(root, revisions, options ?? {}), options?.merge ? MERGE_PREVIEW_FAILURE : undefined)
  if (!options) for (const revision of revisions) await assertSubmoduleFilesPreserved(cwd, revision)
}

/** Before Git moves the submodules to where `revision` has them. Nothing to do unless the person has it do so. */
export const assertSubmoduleFilesPreserved = async (cwd: string, revision: string, fetch?: () => Promise<void>): Promise<void> => {
  if (await recursesSubmodules(cwd)) await stopFor(cwd, root => inSubmodules(root, revision, fetch))
}

/** Before the reset inside another verb: the one that aborts a merge (`index`), or the one that ends a stash (`stashed`). */
export const assertResetKeepsIgnored = (cwd: string, how: { readonly index: true } | { readonly stashed: true }): Promise<void> =>
  stopFor(cwd, async root => {
    const files = await ignoredFiles(root)
    if (await files.look()) await files.inspectReset('HEAD', how)
    return [...files.collisions]
  })

/** Before putting tracked files back from the index. `leaving` are paths the same action moves away first. */
export const assertRestoreKeepsFiles = async (root: string, paths: readonly string[], leaving: ReadonlySet<string>): Promise<void> => {
  const names = new Set<string>()
  for (const path of paths) for await (const name of filesInTheWay(root, path)) if (!leaving.has(name)) names.add(name)
  if (names.size > 0) throw new Error(`${inTheWay(root, [...names], 'Files')} Move them before trying again.`)
}

/** A refusal the person can overrule: `seen` stands for exactly the files it names. */
export class IgnoredFilesInTheWayError extends Error {
  readonly wireCode = 'ignoredFilesInTheWay'
  constructor(message: string, readonly wireData: { readonly seen: string }) {
    super(message)
    this.name = 'IgnoredFilesInTheWayError'
  }
}

/** Before a hard reset, which has no guard in Git at all. `agreed` is the `seen` of the refusal the person said yes to. */
export const assertHardResetAgreed = async (cwd: string, revision: string, agreed?: string): Promise<void> => {
  const root = await topOf(cwd)
  const read = async (): Promise<string[]> => {
    const files = await ignoredFiles(root)
    if (await files.look()) await files.inspectReset(revision)
    return [...files.collisions, ...await recursesSubmodules(root) ? await inSubmodules(root, revision) : []].sort()
  }
  const names = await read().catch((error: unknown) => { throw new Error(IGNORED_CHECK_FAILURE, { cause: error }) })
  if (names.length === 0) return
  const seen = createHash('sha256').update(names.join('\0')).digest('hex')
  if (seen !== agreed) throw new IgnoredFilesInTheWayError(inTheWay(root, names), { seen })
}
