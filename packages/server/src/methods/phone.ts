import type { MethodsUnder } from './context.js'

/** The window's side of the phone link: pair a phone, answer "Allow this phone?", remove one; and a phone removing itself. */
export const phoneMethods = {
  'phone/state': ctx => ctx.phone.state(),
  'phone/pairing': (ctx, params) => ctx.phone.pairing(params.kind),
  // The window only: whether a paired phone may start a saved Flow here, and how many a day.
  'phone/starts/get': ctx => ctx.phoneStarts.view(),
  'phone/starts/set': (ctx, params) => ctx.phoneStarts.set(params.revision, params),
  'phone/allow': (ctx, params) => ctx.phone.allow(params.id, params.tiers),
  'phone/deny': (ctx, params) => ctx.phone.deny(params.id),
  'phone/revoke': (ctx, params) => ctx.phone.revoke(params.device),
  // A phone's own Disconnect: the link names the caller, so a phone can only ever remove itself.
  'phone/unpair': async (ctx, params) => {
    const id = params.phone
    if (!params.device || !id) throw Object.assign(new Error('Only a paired phone can remove itself.'), { wireCode: 'badInput' })
    // Done means removed: a phone the desk does not hold is told so, never a quiet success.
    if (!ctx.phone.state().devices.some(device => device.id === id)) throw Object.assign(new Error('This phone is not paired with this computer.'), { wireCode: 'badInput' })
    const after = await ctx.phone.revoke(id)
    if (after.devices.some(device => device.id === id)) throw Object.assign(new Error('This phone could not be removed from this computer.'), { wireCode: 'badInput' })
    return {}
  },
  // A phone asks whether a notification can reach it while its app is closed; the link names the caller.
  'phone/alerts/read': async (ctx, params) => {
    if (!params.device || !params.phone) throw Object.assign(new Error('Only a paired phone can ask this.'), { wireCode: 'badInput' })
    // What the phone says of itself goes with the ask; an older phone sends nothing, and is answered without it.
    return ctx.phone.alerts(params.phone, { ...(params.notifications ? { notifications: params.notifications } : {}),
      ...(typeof params.registered === 'boolean' ? { registered: params.registered } : {}), ...(params.account ? { account: params.account } : {}) })
  },
  // The window only: Use apps on a phone's row grants or takes back the `screen` tier; a browser's row turns one switch.
  'phone/device/update': (ctx, params) => 'turn' in params ? ctx.phone.turnTier(params.device, params.turn.tier, params.turn.on)
    : 'agree' in params ? ctx.phone.agree(params.device) : ctx.phone.setTiers(params.device, params.tiers),
  'phone/sessions/list': (ctx, params) => ctx.phoneWorkspace.sessionsList(params),
  'phone/teams/list': (ctx, params) => ctx.phoneWorkspace.teamsList(params),
  'phone/dashboard/read': (ctx, params) => ctx.phoneWorkspace.dashboardRead(params),
  'phone/sessions/search': (ctx, params) => ctx.phoneWork.sessionsSearch(params),
  // Read only: what mention triage decided, as the phone lists it; every change to a trigger is the desk's.
  'phone/triage/list': async (ctx, params) => ({ rows: await ctx.intake.triage(params.limit ?? 50), triggers: await ctx.intake.triageTriggers(),
    ...await ctx.intake.triageStops(params.limit ?? 50) }),
} satisfies MethodsUnder<'phone/', 'phone/cards/' | 'phone/signin/'>
