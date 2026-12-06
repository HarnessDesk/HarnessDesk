import type { MethodsUnder } from './context.js'

/** The window's side of the phone link: pair a phone, answer "Allow this phone?", remove one. */
export const phoneMethods = {
  'phone/state': ctx => ctx.phone.state(),
  'phone/pairing': ctx => ctx.phone.pairing(),
  'phone/allow': (ctx, params) => ctx.phone.allow(params.id, params.tiers),
  'phone/deny': (ctx, params) => ctx.phone.deny(params.id),
  'phone/revoke': (ctx, params) => ctx.phone.revoke(params.device),
  // The window only: Use apps on a phone's row grants or takes back the `screen` tier.
  'phone/device/update': (ctx, params) => ctx.phone.setTiers(params.device, params.tiers),
  'phone/sessions/list': (ctx, params) => ctx.phoneWorkspace.sessionsList(params),
  'phone/teams/list': (ctx, params) => ctx.phoneWorkspace.teamsList(params),
  'phone/dashboard/read': (ctx, params) => ctx.phoneWorkspace.dashboardRead(params),
  // Read only: what mention triage decided, as the phone lists it; every change to a trigger is the desk's.
  'phone/triage/list': async (ctx, params) => ({ rows: await ctx.intake.triage(params.limit ?? 50), triggers: await ctx.intake.triageTriggers(),
    ...await ctx.intake.triageStops(params.limit ?? 50) }),
} satisfies MethodsUnder<'phone/'>
