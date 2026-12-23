import type { GoalView } from '@harnessdesk/protocol'

import { goalViewForWire } from '../goals/wire.js'
import { withCanonicalPaths } from '../path-identity.js'
import type { MethodsUnder } from './context.js'

export { goalViewForWire }

export const goalMethods = {
  'goal/list': (ctx, params) => withCanonicalPaths(async () => (await ctx.goals.list(params.root)).map(goalViewForWire)),
  'goal/read': async (ctx, params) => goalViewForWire(await ctx.goals.view(params.goal)),
  'goal/seen': async (ctx, params) => goalViewForWire(await ctx.goals.seen(params.goal, params.newsAt)),
  'goal/create': async (ctx, params) => goalViewForWire(await ctx.goals.create(params)),
  'goal/start': async (ctx, { expectedFolder, ...input }) => {
    await ctx.workspaces.admitTeamProject(input.root, expectedFolder)
    return goalViewForWire(await ctx.goals.create({ ...input, root: expectedFolder?.path ?? input.root }, { expectedFolder }))
  },
  'goal/update': async (ctx, params) => goalViewForWire(await ctx.goals.update(params.goal, params.revision, {
    ...(params.sentence === undefined ? {} : { sentence: params.sentence }),
    ...(params.dependsOn === undefined ? {} : { dependsOn: params.dependsOn }),
  })),
  'goal/seat': (ctx, params) => ctx.goals.seat(params),
  'goal/assign': (ctx, params) => ctx.goals.assign(params.goal, params.card, params.session),
  'goal/release': async (ctx, params) => {
    await ctx.goals.release(params.goal, params.seat)
    return null
  },
  // Through the runs, not the Goal alone: a run whose card this Seat holds has to be told before its turn ends.
  'goal/seat/stop': async (ctx, params) => {
    await ctx.flows.stopSeat(params.goal, params.seat)
    return null
  },
  'goal/preview': (ctx, params) => ctx.goals.preview(params.goal, params.choices),
  'goal/wrap': async (ctx, params) => {
    const receipt = await ctx.goals.wrap(params.goal, params.stamp, params.choices)
    return await ctx.goals.receipt(params.goal) ?? receipt
  },
  'goal/receipt': (ctx, params) => ctx.goals.receipt(params.goal),
  'goal/cite': async (ctx, params) => {
    await ctx.goals.cite(params.goal, params.citation)
    return null
  },
  'goal/migration/ack': async (ctx) => {
    await ctx.goals.store.acknowledgeMigration()
    return null
  },
} satisfies MethodsUnder<'goal/'>
