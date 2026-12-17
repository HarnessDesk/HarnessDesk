import type { MethodsUnder } from './context.js'

/**
 * The findings ledger, read and decided by a person.
 *
 * A Seat's own scoped read and its raise/repair/verdict tools stay behind the
 * Team capability — `readForSeat` in the findings plane, reached through the
 * extension protocol, never through a wire method. Play decisions are also available to
 * the Lead through its private, run-scoped client door.
 */
export const findingMethods = {
  'finding/picture': async (ctx, { id, reveal }) => {
    const picture = await ctx.pictures.read(id, reveal)
    if (reveal) {
      if (!ctx.options.revealPath) throw new Error('Showing a file in the file browser needs the desktop app.')
      await ctx.options.revealPath(picture.path)
    }
    return { name: picture.name, url: reveal ? '' : picture.url }
  },
  'finding/conversation': (ctx, input) => ctx.pictures.findings(input),
  'finding/play': (ctx, input) => ctx.findings.play(input),
  'finding/list': (ctx, params) => ctx.findings.list(params),
  'finding/read': (ctx, params) => ctx.findings.read(params),
  'finding/carry': (ctx, params) => ctx.findings.carry(params),
  'finding/publication': (ctx, params) => ctx.findings.setPublication(params.goal, params.revision, params.enabled),

  'finding/run': async (ctx, params) => {
    const view = await ctx.findings.run(params)
    if (view.goal !== params.goal) throw new Error('That run does not belong to this Goal.')
    return view
  },

  'finding/decide': (ctx, params) => ctx.findings.decide(params),

  'finding/publications': (ctx, params) => ctx.findings.publications(params),
  'finding/publish': (ctx, params) => ctx.findings.publish(params),
} satisfies MethodsUnder<'finding/'>
