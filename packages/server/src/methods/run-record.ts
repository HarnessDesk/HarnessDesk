import type { MethodsUnder } from './context.js'

/**
 * A project's run record, at the command line (`run-record.ts`). Read-only:
 * the wire has no verb that rewrites or removes an entry. A folder the desk
 * has not opened is refused the way a flow's is, naming the folder to open;
 * an admitted one is then confined to its project, as provenance's reads are.
 */
export const runRecordMethods = {
  'runRecord/read': async (ctx, params) => {
    const { root, ...query } = params
    await ctx.workspaces.confineRoom(root)
    return ctx.runRecord.read(await ctx.workspaces.confineProjectRoot(root), query)
  },
} satisfies MethodsUnder<'runRecord/'>
