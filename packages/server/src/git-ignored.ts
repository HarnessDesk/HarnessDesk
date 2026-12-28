import { lstat, opendir } from 'node:fs/promises'
import { basename, join } from 'node:path'

import { gitFiltersOff, gitMergeDriversOff } from './git-hardening.js'
import { readGit, streamGitFields } from './git-read.js'
import { GIT_REASON_NAMES } from './git-reason.js'
import { isSha } from './git-revision.js'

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

const overwrittenInDirectory = async (root: string, directory: string, path: string): Promise<string | null> => {
  let entry = directory
  for (const segment of path.slice(directory.length + 1).split('/')) {
    entry += `/${segment}`
    const found = await lstat(join(root, entry)).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (!found) return null
    if (!found.isDirectory()) return entry
  }
  const dir = await opendir(join(root, path))
  try { return await dir.read() ? path : null }
  finally { await dir.close() }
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

/**
 * Protect ignored files before a write Git cannot guard itself, or before
 * removing a worktree whose branch we are about to check out.
 */
const checkIgnoredPaths = async (
  cwd: string, revisions: readonly string[],
  options: { readonly merge?: boolean; readonly changeFrom?: string | null; readonly replay?: boolean } = {},
): Promise<string | null> => {
  const root = (await git(cwd, ['rev-parse', '--show-toplevel'])).replace(/\r?\n$/, '')
  const ignoreCase = await git(root, ['config', '--bool', '--get', 'core.ignorecase']).then(out => out.trim() === 'true', (error: unknown) => {
    if ((error as { code?: unknown }).code === 1) return false
    throw error
  })
  const key = (path: string): string => ignoreCase ? path.toLowerCase() : path
  const entries = new Map<string, string>()
  const containsIgnored = new Map<string, string>()
  // Keep only ignored entries from status. With renames off, every record has one field.
  await listGit(root, ['status', '--porcelain=v1', '-z', '--ignored=matching',
    '--untracked-files=normal', '--ignore-submodules=all', '--no-renames'], field => {
    if (!field.startsWith('!! ')) return
    const path = field.slice(3)
    const at = key(path.replace(/\/$/, ''))
    entries.set(at, path)
    for (const parent of parents(at)) containsIgnored.set(parent, path)
  })
  if (entries.size === 0) return null

  const head = await git(root, ['rev-parse', '-q', '--verify', 'HEAD']).then(out => out.trim(), (error: unknown) => {
    if ((error as { code?: unknown }).code === 1) return null
    throw error
  })

  const collisions = new Set<string>()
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
  const inspectWrites = (from: string | null, tree: string): Promise<void> => listGit(root, from
    ? ['diff-tree', '-r', '--no-commit-id', '--no-renames', '--ignore-submodules=none', '--name-only', '--diff-filter=ACMRT', '-z', from, tree, '--']
    : ['ls-tree', '-r', '--name-only', '-z', tree], inspect)

  for (const revision of revisions) {
    if (collisions.size > 0) break
    const from = options.changeFrom === undefined ? head : options.changeFrom
    const alreadyContains = head !== null && (options.merge || options.replay) && await ancestor(root, revision, head)
    if (alreadyContains && options.merge) continue
    // Rebase can leave a linear history exactly where it is, even if the ancestor had other files.
    if (alreadyContains && options.replay && !(await git(root, ['rev-list', '--merges', '-1', `${revision}..${head}`])).trim()) continue
    const divergent = options.merge && head && revisions.length === 1 && !await ancestor(root, head, revision)
    const tree = divergent ? await resultTree(root, head, revision) : null
    await inspectWrites(from, tree ?? revision)
    if (!head || collisions.size > 0) continue
    if (options.changeFrom && head !== options.changeFrom) {
      const result = await resultTree(root, head, revision, options.changeFrom)
      if (result) await inspectWrites(head, result)
    }
    if (options.replay && !alreadyContains) {
      // The replay can write an ignored path even when neither branch tip has it.
      await listGit(root, ['log', '--format=', '--right-only', '--cherry-pick', '--no-merges',
        '--no-renames', '--ignore-submodules=none', '--name-only', '--diff-filter=ACMRT', '-z', `${revision}...${head}`, '--'], inspect)
    }
  }
  if (collisions.size > 0) {
    const shown = [...collisions].slice(0, GIT_REASON_NAMES).join(', ')
    const more = collisions.size - GIT_REASON_NAMES
    return `Ignored files in ${basename(root)} would be overwritten: ${shown}${more > 0 ? ` and ${more} more` : ''}. Move them before trying again.`
  }
  return null
}

export const assertIgnoredFilesPreserved = async (...args: Parameters<typeof checkIgnoredPaths>): Promise<void> => {
  const refusal = await checkIgnoredPaths(...args).catch((error: Error) => {
    if (error.message === MERGE_PREVIEW_FAILURE) throw error
    throw new Error(args[2]?.merge ? MERGE_PREVIEW_FAILURE : IGNORED_CHECK_FAILURE, { cause: error })
  })
  if (refusal) throw new Error(refusal)
}
