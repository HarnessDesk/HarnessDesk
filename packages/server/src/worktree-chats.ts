import type { Worktree } from '@harnessdesk/protocol'

import type { SessionIndex } from './session-index.js'
import { worktreeMark, Worktrees } from './worktree.js'

/**
 * The worktrees as a window lists them: each with the conversation it was made
 * for, so a person is shown a name rather than the id in its folder. The host's
 * own callers read the plain list, which costs no lookup.
 */
export class WorktreesWithChats extends Worktrees {
  constructor(stateDir: string, private readonly index: Pick<SessionIndex, 'worktreeChat' | 'endWorktrees'>) {
    super(stateDir, tree => index.endWorktrees(tree))
  }

  override async list(repoRoot: string): Promise<Worktree[]> {
    return Promise.all((await super.list(repoRoot)).map(async tree => {
      if (tree.isMain || !tree.managed) return tree
      // A mark that cannot be read says nothing about who was first.
      const first = (await worktreeMark(tree.path).catch(() => null))?.[0]
      const chat = this.index.worktreeChat(tree.path, first)
      return chat ? { ...tree, chat } : tree
    }))
  }
}
