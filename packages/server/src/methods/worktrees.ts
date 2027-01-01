import { resolve, sep } from 'node:path'

import { isBusy, type HostParams, type HostResult, type RuntimeId, type SessionId } from '@harnessdesk/protocol'

import type { EffectStarted } from '../dispatch-admission.js'
import { inventory, WorktreeInventoryChanged } from '../git-worktree.js'
import { assertWorktreeInPlace, confineToOpenRepository, openRepositoryRoot, repositoryRoot, worktreeRemovalBlock } from '../worktree.js'
import { canonicalPath } from '../path-identity.js'
import { shownAt } from '../worktree-contents.js'
import { worktreeEntryOf } from '../worktree-entry.js'
import { makeForStart } from '../failed-starts.js'
import { draftWorktreeState, dropDraftWorktree, noteMadeWorktree } from '../start-take-back.js'
import { assertAbsolute, confineWorkspaceAction, workspaceActionPath } from '../workspace.js'
import type { HostContext, MethodsUnder } from './context.js'
import { takeAwayLate } from './sessions.js'

export const createSessionWorktree = async (ctx: HostContext, params: HostParams<'worktree/create'>, effectStarted?: EffectStarted) => {
  const root = await confineWorkspaceAction(params.root, params.expectedFolder, ctx.workspaces.confineGitRoot)
  return noteMadeWorktree(ctx, root, await ctx.worktrees.create(root, {
    name: params.name,
    ...(params.base ? { base: params.base } : {}),
    ...(params.fromDefault ? { fromDefault: true } : {}),
    ...(effectStarted ? { beforeAdd: effectStarted } : {}),
  }))
}

/**
 * Holds `path` to the repositories opened here, as every verb below does. Without its project a worktree is in no
 * repository: for one a chat has here, that answers where the project was instead of a refusal.
 */
const openOrGone = async (ctx: HostContext, path: string): Promise<string | null> => {
  try {
    await confineToOpenRepository(path, await ctx.workspaces.openRoots(path, 'repository'))
    return null
  } catch (error) {
    const gone = ctx.sessionWorktrees.projectGone(path)
    if (gone === null) throw error
    return gone
  }
}

/**
 * Held while a conversation in the worktree is working, as bringing it
 * home is: a turn writing files there would race the merge's read of them.
 * So is one working in the main checkout, where a clean merge writes. A
 * conversation in another worktree nested under it is not in the way.
 */
export const mergeWorktreeBack = async (ctx: HostContext, params: HostParams<'worktree/mergeBack'>): Promise<HostResult<'worktree/mergeBack'>> => {
  const gone = await openOrGone(ctx, params.path)
  if (gone) throw new Error(`Nothing was committed or merged: the project is no longer at ${gone}. This chat’s files are still in ${params.path}.`)
  const target = resolve(params.path)
  const inside = (cwd: string, root: string): boolean => cwd === root || cwd.startsWith(root + sep)
  const busy = ctx.registry.snapshot().filter(isBusy).map((session) => resolve(session.cwd))
  if (busy.some((cwd) => inside(cwd, target))) {
    throw new Error(`A conversation in ${params.path} is still working. Merge it back once its turn ends.`)
  }
  const main = await repositoryRoot(params.path)
  if (main !== null) {
    const home = resolve(main)
    const others = (await ctx.worktrees.list(home)).filter((entry) => !entry.isMain).map((entry) => resolve(entry.path))
    if (busy.some((cwd) => inside(cwd, home) && !others.some((other) => inside(cwd, other)))) {
      throw new Error(`A conversation in ${home} is still working, and the merge writes there. Merge it back once its turn ends.`)
    }
  }
  return ctx.worktrees.mergeBack(params.path, params.base, params.commit, params.seen)
}

/** What stands between a worktree's work and the branch it merges into, or that its folder or its project is gone. */
export const readMergeState = async (ctx: HostContext, path: string): Promise<HostResult<'worktree/mergeState'>> => {
  const nothing = { base: null, branch: null, tip: null, baseTip: null, ahead: 0, behind: 0, uncommitted: [], merging: false, mergeHead: null, conflicts: [] }
  // Git answers from inside the folder, so its absence is said before anything is asked of Git.
  if (await ctx.sessionWorktrees.folderGone(path)) return { ...nothing, folderGone: true }
  const gone = await openOrGone(ctx, path)
  if (gone) return { ...nothing, projectGone: gone }
  return ctx.worktrees.mergeState(path)
}

/** A merge asked for with a message (`turn/queue`): held to the same repositories as a press, and to the chat's own worktree. */
export const assertMayAskMerge = async (ctx: HostContext, params: { readonly runtime: RuntimeId; readonly sessionId: SessionId }, path: string): Promise<void> => {
  await confineToOpenRepository(path, await ctx.workspaces.openRoots(path, 'repository'))
  const cwd = ctx.registry.get(params.runtime, params.sessionId)?.session.cwd
  if (cwd === undefined || resolve(cwd) !== resolve(path)) throw new Error('This conversation does not work in that worktree, so nothing will be merged when it is done.')
}

/**
 * The managed worktrees a conversation can run in — the session plane's
 * worktrees, kept in the state directory. The git client's own worktree verbs
 * (`git/worktree*`) live with the rest of git.
 */
export const worktreeMethods = {
  // Held to the repositories opened here, as the verbs below are, rather than
  // to open folders as `git/worktrees` is: after a refused bring-back the store
  // lists the main checkout, which that dialog also reads through
  // `worktree/changes`, and which is outside every open folder when the one
  // open is a linked worktree. A folder in no repository answers an empty
  // list, not a refusal: the store asks this of every folder it opens.
  'worktree/list': async (ctx, params) => {
    const target = await workspaceActionPath(params.root, params.expectedFolder)
    const main = await openRepositoryRoot(target, await ctx.workspaces.openRoots(target, 'repository', params.root))
    return main === null ? [] : ctx.worktrees.list(main)
  },

  // Held to open folders, as `git/worktreeAdd` is, with real paths on both
  // sides. The lexical check before it could not see a link: with A open,
  // `A/elsewhere -> B` passed as inside A, and `git -C` followed the link and
  // cut a worktree and a branch in B, which nobody opened. Not the repository
  // rule the verbs around it use: the store asks this only of the open folder
  // itself, which this rule admits without running git anywhere but in the
  // open roots. That rule runs git in the path it judges, and admits every
  // checkout of a repository open here. Git then runs in the path that was
  // judged, not in the wire's spelling resolved again.
  'worktree/create': (ctx, params) => makeForStart(ctx.state.directory, params.start, ctx.clientSignal, () => createSessionWorktree(ctx, params),
    tree => ({ place: { cwd: tree.path, whole: true } }), tree => takeAwayLate(ctx, { worktree: tree.path })),

  // The worktree made for a draft that has no chat yet (`start-take-back.ts`).
  'worktree/draftState': (ctx, params) => {
    assertAbsolute(params.path)
    return draftWorktreeState(ctx, params)
  },

  'worktree/draftDrop': (ctx, params) => {
    assertAbsolute(params.path)
    assertAbsolute(params.root)
    return dropDraftWorktree(ctx, params)
  },

  // The verbs that change a repository, and the read their dialogs make
  // first, are held to repositories opened here (the projects the desk
  // remembers, the folders of live conversations, and what sits inside or
  // around them), as `worktree/create` is to its open roots.
  'worktree/startingPoint': async (ctx, params) => {
    assertAbsolute(params.root)
    await confineToOpenRepository(params.root, await ctx.workspaces.openRoots(params.root, 'repository'))
    return ctx.worktrees.startingPoint(params.root, {
      ...(params.base ? { base: params.base } : {}),
      ...(params.fromDefault ? { fromDefault: true } : {}),
    })
  },

  'worktree/changes': async (ctx, params): Promise<HostResult<'worktree/changes'>> => {
    await confineToOpenRepository(params.path, await ctx.workspaces.openRoots(params.path, 'repository'))
    if (params.forRemoval) {
      assertWorktreeInPlace(params.path)
      const held = await inventory(params.path, { allChanges: true, allIgnored: true })
      const removalBlocked = await worktreeRemovalBlock(params.path, canonicalPath(params.path), ctx.state.directory)
      const { commits, commitCount, commitsUnread, submoduleCommits, stateId } = held
      return { ...await ctx.worktrees.changes(params.path, held, { toAsk: true }), ...(commits ? { commits } : {}), ...(commitCount === undefined ? {} : { commitCount }), ...(commitsUnread === undefined ? {} : { commitsUnread }), ...(submoduleCommits ? { submoduleCommits } : {}), stateId, removalBlocked }
    }
    // Read first: what comes in between is then in the answer and not in the id, and the press asks again.
    const shown = await worktreeEntryOf(params.path).then(shownAt).catch(() => null)
    return { ...await ctx.worktrees.changes(params.path, undefined, { toAsk: true }), ...(shown ? { branch: shown.branch, stateId: shown.id, ...(shown.whole ? {} : { ignoredUnread: true as const }) } : {}) }
  },

  'worktree/remove': async (ctx, params) => {
    assertAbsolute(params.path)
    const target = canonicalPath(params.path)
    await confineToOpenRepository(target, await ctx.workspaces.openRoots(target, 'repository', params.path))
    // A conversation mid-turn in the worktree would lose whatever it writes after
    // the folder goes, so the removal is held while any session in it is working.
    const assertUnused = (path: string): void => {
      // `target` is already resolved, so the path the person was shown is checked here.
      assertWorktreeInPlace(params.path, target)
      ctx.stillRunning.assertQuiet(path, params.path, 'Remove it')
    }
    assertUnused(target)
    const removed = await ctx.worktrees.remove(target, {
      force: params.force,
      ...(params.partlyInGit === undefined ? {} : { partlyInGit: params.partlyInGit }),
      assertUnused,
      reviewedInventory: async ({ folder, entry }) => {
        const held = await inventory(folder, { allChanges: true, entry })
        if (params.expect === undefined) {
          if (params.force || held.changeCount > 0 || held.ignoredCount > 0) {
            throw new Error('Reload the window and try again.')
          }
        } else if (params.expect !== held.stateId) {
          throw new WorktreeInventoryChanged('The worktree changed. Review it again before removing it.')
        }
        return held
      },
    })
    await ctx.sessionWorktrees.removedByHand(target)
    return removed
  },

  'worktree/bringHome': async (ctx, params) => {
    await confineToOpenRepository(params.path, await ctx.workspaces.openRoots(params.path, 'repository'))
    // The dialog holds the move while a conversation in the worktree is
    // working, but a turn can start after it, also while this waits behind
    // another worktree's removal. So the host asks its own record of every
    // live session now, and again right before the folder goes.
    const assertUnused = (path: string): void => {
      ctx.stillRunning.assertQuiet(path, params.path, 'Bring it back')
    }
    const target = canonicalPath(params.path)
    assertUnused(target)
    return ctx.worktrees.bringHome(params.path, await ctx.sessionWorktrees.namesAt(target), assertUnused, { ...params, expect: params.expect || null })
  },

  'worktree/mergeState': (ctx, params) => readMergeState(ctx, params.path),

  'worktree/mergeBack': mergeWorktreeBack,

  'worktree/mergeAskAgain': async (ctx, params) => {
    assertAbsolute(params.path)
    await ctx.mergesWhenDone.askAgain(params, params.path, () => assertMayAskMerge(ctx, params, params.path))
    return null
  },

  // Neither of these reads or writes anything in the worktree, which can be gone by now.
  'worktree/mergeCallOff': async (ctx, params) => {
    assertAbsolute(params.path)
    ctx.mergesWhenDone.callOff(params.runtime, params.sessionId)
    return null
  },

  'worktree/mergeAnswered': async (ctx, params) => {
    assertAbsolute(params.path)
    await ctx.mergesWhenDone.answered(params.runtime, params.sessionId)
    return null
  },

  // Branches a conversation's own worktree was cut on and no worktree has
  // out: what archiving and removal leave behind. Held to repositories
  // opened here, as every verb above is; the host keeps to session branches
  // and to `git branch -d`'s refusals unless the person confirmed `force`.
  'worktree/sessionBranches': async (ctx, params) => {
    await confineToOpenRepository(params.root, await ctx.workspaces.openRoots(params.root, 'repository'))
    return ctx.sessionWorktrees.branches(params.root)
  },

  'worktree/deleteSessionBranches': async (ctx, params) => {
    await confineToOpenRepository(params.root, await ctx.workspaces.openRoots(params.root, 'repository'))
    return ctx.sessionWorktrees.deleteBranches(params)
  },
} satisfies MethodsUnder<'worktree/'>
