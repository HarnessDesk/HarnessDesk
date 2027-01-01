import type { MethodsUnder } from './context.js'

export const laneMethods = {
  'lane/preferences': (ctx) => ctx.laneSettings.read(),
  // A read frees first what nothing uses, so a row is only ever something a person can act on.
  'lane/list': async (ctx) => {
    const used = await ctx.lanes.reap()
    return ctx.lanes.listLanes().map((lane) => { const use = used.get(lane.id); return use ? { ...lane, use } : lane })
  },
  'lane/preferences/set': (ctx, params) => ctx.laneSettings.set(params),
  'lane/release': (ctx, params) => ctx.goals.serial.run(() => ctx.lanes.release(params.lane)),
} satisfies MethodsUnder<'lane/'>
