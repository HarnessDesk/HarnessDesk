import type { MethodsUnder } from './context.js'

/** The window's side of the phone link: pair a phone, answer "Allow this phone?", remove one; and a phone removing itself. */
export const phoneMethods = {
  'phone/state': ctx => ctx.phone.state(),
  'phone/pairing': ctx => ctx.phone.pairing(),
  'phone/allow': (ctx, params) => ctx.phone.allow(params.id, params.tiers),
  'phone/deny': (ctx, params) => ctx.phone.deny(params.id),
  'phone/revoke': (ctx, params) => ctx.phone.revoke(params.device),
  // A phone's own Disconnect: the link names the caller, so a phone can only ever remove itself.
  'phone/unpair': async (ctx, params) => {
    if (!params.device) throw Object.assign(new Error('Only a paired phone can remove itself.'), { wireCode: 'badInput' })
    const id = params.device.id.startsWith('phone:') ? params.device.id.slice('phone:'.length) : params.device.id
    await ctx.phone.revoke(id)
    return {}
  },
  // The window only: Use apps on a phone's row grants or takes back the `screen` tier.
  'phone/device/update': (ctx, params) => ctx.phone.setTiers(params.device, params.tiers),
  'phone/sessions/list': (ctx, params) => ctx.phoneWorkspace.sessionsList(params),
  'phone/teams/list': (ctx, params) => ctx.phoneWorkspace.teamsList(params),
  'phone/dashboard/read': (ctx, params) => ctx.phoneWorkspace.dashboardRead(params),
  // Read only: what mention triage decided, as the phone lists it; every change to a trigger is the desk's.
  'phone/triage/list': async (ctx, params) => ({ rows: await ctx.intake.triage(params.limit ?? 50), triggers: await ctx.intake.triageTriggers(),
    ...await ctx.intake.triageStops(params.limit ?? 50) }),
} satisfies MethodsUnder<'phone/'>
