import { removalsWaiting } from '../worktree-removal.js'
import type { MethodsUnder } from './context.js'

export const storageMethods = {
  'storage/usage': ctx => ctx.storage.usage(),
  'storage/kept': ctx => ctx.sessionWorktrees.kept(),
  'storage/deletionsWaiting': () => removalsWaiting(),
  'storage/cleanupPreview': (ctx, params) => ctx.sessionWorktrees.cleanupPreview(params),
  'storage/cleanup': async (ctx, params) => {
    const result = await ctx.sessionWorktrees.cleanupInactive(params)
    ctx.storage.refresh()
    return result
  },
} satisfies MethodsUnder<'storage/'>
