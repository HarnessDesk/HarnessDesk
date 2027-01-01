import * as gitService from '../git.js'
import * as gitOps from '../git-ops.js'
import * as gitHistory from '../git-history.js'
import * as gitActions from '../git-actions.js'
import * as gitWorktree from '../git-worktree.js'
import { diffWithout } from '../merge-back.js'
import { canonicalPath } from '../path-identity.js'
import { confineWorkspaceAction } from '../workspace.js'
import type { MethodsUnder } from './context.js'

/**
 * The git client in the pane. Every verb starts by confining the root the
 * renderer named to an open workspace, made real through symlinks, so the
 * one line each handler adds is the git move itself.
 */
export const gitMethods = {
  'git/record/list': async (ctx, params) => {
    const root = await ctx.workspaces.confineGitRoot(params.root)
    const repository = await ctx.gitGateway.pins.pinned(root)
    if (!repository) return { repository: null, entries: [], counts: { all: 0, outside: 0, refused: 0 } }
    const raw = await ctx.gitGateway.record({ repository, limit: Number.MAX_SAFE_INTEGER })
    // Intent and outcome share an id. A page presents the latest state of
    // each write, while the journal retains both physical entries.
    const latest = [...new Map([...raw].reverse().map(entry => [entry.id, entry])).values()].reverse()
    const branches = new Set([...(params.branch ? [params.branch] : []), ...latest.filter(entry => params.number !== undefined && entry.number === params.number && entry.branch).map(entry => entry.branch!)])
    const rows = latest.filter(entry => params.number !== undefined ? entry.number === params.number || entry.branch !== undefined && branches.has(entry.branch) : !params.branch || entry.branch === params.branch)
    const counts = { all: rows.length, outside: rows.filter(entry => entry.requester.kind === 'outside').length, refused: rows.filter(entry => entry.outcome === 'refused' || entry.outcome === 'rejected').length }
    const view = rows.filter(entry => params.view === 'outside' ? entry.requester.kind === 'outside' : params.view === 'refused' ? entry.outcome === 'refused' || entry.outcome === 'rejected' : true)
    const cursor = params.before ? view.findIndex(entry => entry.id === params.before) : -1
    const entries = (params.before && cursor < 0 ? [] : view.slice(cursor + 1)).slice(0, Math.min(params.limit ?? 50, 1000))
    return { repository, entries, counts }
  },
  'git/record/attribute': async (ctx, params) => {
    const root = await ctx.workspaces.confineGitRoot(params.root), repository = await ctx.gitGateway.pins.pinned(root)
    return repository ? ctx.gitGateway.attribute(repository, params.branch, params.sha) : 'outside'
  },
  'git/status': async (ctx, params) => {
    const resolvedRoot = await confineWorkspaceAction(params.root, params.expectedFolder, ctx.workspaces.confineGitRoot)
    const status = await gitService.status(resolvedRoot)
    return status ? { ...status, resolvedRoot } : null
  },

  'git/concludingMessage': async (ctx, params) => ({
    message: await gitService.concludingMessage(await ctx.workspaces.confineGitRoot(params.root)),
  }),

  'git/conflictMarkerSize': async (ctx, params) => ({
    size: await gitService.conflictMarkerSize(await ctx.workspaces.confineGitRoot(params.root), params.path),
  }),

  'git/branches': async (ctx, params) => {
    const root = await confineWorkspaceAction(params.root, params.expectedFolder, ctx.workspaces.confineGitRoot)
    return gitOps.listBranches(root, params.withBase ? { withBase: true } : {})
  },

  'git/checkout': async (ctx, params) => {
    const root = await ctx.workspaces.confineGitRoot(params.root)
    await gitOps.checkout(root, params.branch, { ...(params.create ? { create: true } : {}), ...(params.leave ? { leave: params.leave } : {}) })
    return { branch: params.branch }
  },

  'git/diff': async (ctx, params) => {
    const root = await ctx.workspaces.confineGitRoot(params.root)
    return { diff: await gitService.diff(root, {
      ...(params.path ? { path: params.path } : {}),
      ...(params.staged ? { staged: params.staged } : params.uncommitted ? { from: await gitHistory.lastCommit(root) } : {}),
    }) }
  },

  'git/log': async (ctx, params) =>
    gitHistory.log(await ctx.workspaces.confineGitRoot(params.root), {
      ...(params.scope ? { scope: params.scope } : {}),
      ...(params.skip !== undefined ? { skip: params.skip } : {}),
      ...(params.limit !== undefined ? { limit: params.limit } : {}),
      ...(params.query ? { query: params.query } : {}),
      ...(params.search ? { search: params.search } : {}),
    }),

  'git/refs': async (ctx, params) => gitHistory.refs(await ctx.workspaces.confineGitRoot(params.root)),

  'git/commit': async (ctx, params) => gitHistory.commit(await ctx.workspaces.confineGitRoot(params.root), params.sha),

  'git/fileAtRevision': async (ctx, params) => gitHistory.fileAtRevision(await ctx.workspaces.confineGitRoot(params.root), params.sha, params.path),

  'git/commitDiff': async (ctx, params) => ({
    diff: await gitHistory.commitDiff(await ctx.workspaces.confineGitRoot(params.root), params.sha, params.path),
  }),

  'git/commitPatches': async (ctx, params) => ({
    commits: await gitHistory.commitPatches(await ctx.workspaces.confineGitRoot(params.root), params.shas, params.merges),
  }),

  'git/createBranch': async (ctx, params) => {
    const root = await ctx.workspaces.confineGitRoot(params.root)
    // A refused checkout must leave the new branch name available for a retry.
    if (params.checkout) await gitOps.checkout(root, params.name, { create: true, at: params.at, ...(params.leave ? { leave: params.leave } : {}) })
    else await gitHistory.createBranch(root, params.name, params.at)
    return { branch: params.name }
  },

  'git/commitAll': async (ctx, params) =>
    gitActions.commitAll(
      await ctx.workspaces.confineGitRoot(params.root),
      params.message,
      params.paths ? [...params.paths] : undefined,
    ),

  'git/stage': async (ctx, params) => {
    await gitActions.stageFiles(await ctx.workspaces.confineGitRoot(params.root), params.paths)
    return null
  },

  'git/unstage': async (ctx, params) => {
    await gitActions.unstageFiles(await ctx.workspaces.confineGitRoot(params.root), params.paths)
    return null
  },

  'git/discard': async (ctx, params) =>
    gitActions.discardFiles(await ctx.workspaces.confineGitRoot(params.root), params.paths, ctx.options.trashPath),

  'git/pull': async (ctx, params) => gitActions.pull(await ctx.workspaces.confineGitRoot(params.root)),

  'git/push': async (ctx, params) => {
    const root = await ctx.workspaces.confineGitRoot(params.root)
    return ctx.personPushes(root, () => gitActions.push(root, params.branch === undefined ? {} : { branch: params.branch }))
  },

  'git/fetch': async (ctx, params) => gitActions.fetch(await ctx.workspaces.confineGitRoot(params.root)),

  'git/merge': async (ctx, params) => gitActions.merge(await ctx.workspaces.confineGitRoot(params.root), params.ref, params.expectedBranch),

  'git/mergeAbort': async (ctx, params) =>
    gitActions.mergeAbort(await ctx.workspaces.confineGitRoot(params.root), { mergeHead: params.mergeHead, ...(params.branch === undefined ? {} : { branch: params.branch }), ...(params.attempt === undefined ? {} : { attempt: params.attempt }) }),

  'git/rebase': async (ctx, params) => gitActions.rebase(await ctx.workspaces.confineGitRoot(params.root), params.onto),

  'git/checkoutCommit': async (ctx, params) => {
    const root = await ctx.workspaces.confineGitRoot(params.root)
    // The same dirty-tree refusal every checkout gets: carrying edits
    // onto a detached head silently is the worse surprise.
    await gitOps.assertCleanTree(root)
    await gitActions.checkoutCommit(root, params.sha, params.leave)
    return null
  },

  'git/renameBranch': async (ctx, params) => {
    await ctx.renameBranch(await ctx.workspaces.confineGitRoot(params.root), params.from, params.to)
    return null
  },

  'git/deleteBranch': async (ctx, params) => {
    await gitActions.deleteBranch(await ctx.workspaces.confineGitRoot(params.root), params.name, params.force === true)
    return null
  },

  'git/createTag': async (ctx, params) => {
    await gitActions.createTag(await ctx.workspaces.confineGitRoot(params.root), params.name, params.at, params.message)
    return null
  },

  'git/deleteTag': async (ctx, params) => {
    await gitActions.deleteTag(await ctx.workspaces.confineGitRoot(params.root), params.name)
    return null
  },

  'git/reset': async (ctx, params) => {
    await gitActions.reset(await ctx.workspaces.confineGitRoot(params.root), params.to, params.mode, params.overwriteIgnored)
    return null
  },

  'git/revert': async (ctx, params) =>
    gitActions.revertCommit(await ctx.workspaces.confineGitRoot(params.root), params.sha),

  'git/cherryPick': async (ctx, params) =>
    gitActions.cherryPick(await ctx.workspaces.confineGitRoot(params.root), params.sha),

  'git/stashSave': async (ctx, params) => {
    await gitActions.stashSave(await ctx.workspaces.confineGitRoot(params.root), params.message)
    return null
  },

  'git/stashApply': async (ctx, params) =>
    gitActions.stashApply(await ctx.workspaces.confineGitRoot(params.root), params.ref, params.pop === true, params.sha),

  'git/stashDrop': async (ctx, params) => {
    await gitActions.stashDrop(await ctx.workspaces.confineGitRoot(params.root), params.ref, params.sha)
    return null
  },

  'git/patch': async (ctx, params) => ({
    patch: await gitActions.patch(await ctx.workspaces.confineGitRoot(params.root), params.sha),
  }),

  'git/isAncestor': async (ctx, params) => ({
    ancestor: await gitActions.isAncestor(await ctx.workspaces.confineGitRoot(params.root), params.ancestor, params.descendant),
  }),

  'git/diffRange': async (ctx, params) => ({
    diff: params.without === undefined
      ? await gitActions.diffRange(await ctx.workspaces.confineGitRoot(params.root), params.from, params.to, false, params.fromMergeBase)
      : await diffWithout(await ctx.workspaces.confineGitRoot(params.root), params.from, params.to, params.without),
  }),

  'git/pullRequestUrl': async (ctx, params) => ({
    url: await gitActions.pullRequestUrl(await ctx.workspaces.confineGitRoot(params.root), params.branch),
  }),

  // The worktree paths below are never confined against open roots: a
  // worktree lives outside the repository by design. What confines them
  // is stricter — the verb acts only on a path git itself reports as a
  // worktree of a repository the user has open, and a new one may only
  // land beside that repository.
  'git/worktrees': async (ctx, params) => {
    const listed = await gitWorktree.list(await ctx.workspaces.confineGitRoot(params.root), ctx.state.directory)
    return gitWorktree.markOpen(listed, await ctx.workspaces.openRoots(), (path) => ctx.workspaces.realPath(path))
  },

  'git/worktreeAdd': async (ctx, params) =>
    gitWorktree.add(await ctx.workspaces.confineGitRoot(params.root), params.path, params.checkout, ctx.state.directory),

  'git/worktreeInventory': async (ctx, params) =>
    gitWorktree.inventoryOf(await ctx.workspaces.confineGitRoot(params.root), params.path, ctx.state.directory),

  'git/worktreeRemove': async (ctx, params) => {
    const target = canonicalPath(params.path)
    const root = await ctx.workspaces.confineGitRoot(params.root)
    const assertUnused = (path: string): void => ctx.stillRunning.assertQuiet(path, params.path, 'Remove it')
    assertUnused(target)
    const removed = await gitWorktree.remove(
      root,
      params.path,
      params.force === true,
      params.expect,
      ctx.state.directory,
      { assertUnused, ...(params.partlyInGit === undefined ? {} : { partlyInGit: params.partlyInGit }) },
    )
    await ctx.sessionWorktrees.removedByHand(target)
    return removed
  },

  'git/worktreePrune': async (ctx, params) =>
    gitWorktree.prune(await ctx.workspaces.confineGitRoot(params.root), ctx.state.directory),

  'git/worktreeLock': async (ctx, params) => {
    await gitWorktree.setLock(
      await ctx.workspaces.confineGitRoot(params.root),
      params.path,
      params.locked,
      params.reason,
      ctx.state.directory,
    )
    return null
  },

  'git/worktreeMove': async (ctx, params) =>
    gitWorktree.move(await ctx.workspaces.confineGitRoot(params.root), params.from, params.to, ctx.state.directory),
} satisfies MethodsUnder<'git/'>
