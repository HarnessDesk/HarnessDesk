import type { Worktree } from '@harnessdesk/protocol'

import { readGit } from './git-read.js'
import type { SessionIndex } from './session-index.js'
import { worktreeMark, Worktrees } from './worktree.js'

const git = async (cwd: string, ...args: string[]): Promise<string> => (await readGit(cwd, args)).stdout.trim()

/** Folders read at once: a project of forty worktrees must not start forty of git. */
const AT_ONCE = 4

/**
 * The worktrees whose work the main checkout's branch does not have, by path.
 * Its remote counts as having it: work merged there is merged, fetched into
 * the main checkout or not. So does a squash, which leaves the commits
 * themselves behind: what merging them would still change is asked, not which
 * commits are whose. What git cannot answer says nothing.
 */
const unmergedPaths = async (trees: readonly Worktree[]): Promise<ReadonlySet<string>> => {
  const main = trees.find(tree => tree.isMain)
  const lanes = trees.filter(tree => tree.managed && !tree.isMain && tree.head)
  const unmerged = new Set<string>()
  if (!main || lanes.length === 0) return unmerged
  const bases = (await Promise.all(['HEAD', 'HEAD@{upstream}'].map(ref =>
    git(main.path, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`).catch(() => '')))).filter(Boolean)
  if (bases.length === 0) return unmerged
  const heads = [...new Set(lanes.map(tree => tree.head!))]
  const apart = new Set((await git(main.path, 'rev-list', ...heads, '--not', ...bases).catch(() => '')).split('\n'))
  const holds = async (tree: Worktree): Promise<boolean> => {
    if (apart.has(tree.head!)) {
      const landed = await Promise.all(bases.map(async base => {
        const [merged, has] = await Promise.all([
          // Conflicts are an exit code, and are something to merge.
          git(main.path, 'merge-tree', '--write-tree', base, tree.head!).catch(() => null), git(main.path, 'rev-parse', `${base}^{tree}`),
        ])
        return merged === has
      }))
      if (!landed.includes(true)) return true
    }
    return (await git(tree.path, 'status', '--porcelain', '--untracked-files=normal')) !== ''
  }
  const waiting = [...lanes]
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, waiting.length) }, async () => {
    for (let tree = waiting.shift(); tree; tree = waiting.shift()) if (await holds(tree).catch(() => false)) unmerged.add(tree.path)
  }))
  return unmerged
}

/**
 * The worktrees as a window lists them: each with the conversation it was made
 * for, so a person is shown a name rather than the id in its folder, and
 * whether its work is still only there. The host's own callers read the plain
 * list, which costs neither.
 */
export class WorktreesWithChats extends Worktrees {
  constructor(stateDir: string, private readonly index: Pick<SessionIndex, 'worktreeChat' | 'endWorktrees'>) {
    super(stateDir, tree => index.endWorktrees(tree))
  }

  override async list(repoRoot: string): Promise<Worktree[]> {
    const trees = await super.list(repoRoot)
    const unmerged = await unmergedPaths(trees)
    return Promise.all(trees.map(async tree => {
      if (tree.isMain || !tree.managed) return tree
      // A mark that cannot be read says nothing about who was first.
      const first = (await worktreeMark(tree.path).catch(() => null))?.[0]
      const chat = this.index.worktreeChat(tree.path, first)
      return { ...tree, ...(chat ? { chat } : {}), ...(unmerged.has(tree.path) ? { unmerged: true as const } : {}) }
    }))
  }
}
