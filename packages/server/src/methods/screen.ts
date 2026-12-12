import type { ScreenState } from '@harnessdesk/protocol'
import type { HostContext, MethodsUnder } from './context.js'

/** What a host without the phone screen (a build with no stream helper wired in) reports. */
const UNAVAILABLE: ScreenState = { enabled: false, available: false, reason: 'off', permissions: { screenRecording: false, accessibility: false }, session: null }

const screen = (ctx: HostContext) => {
  if (!ctx.screen) throw Object.assign(new Error('This computer cannot share its apps with a phone.'), { wireCode: 'screenOff' })
  return ctx.screen
}

/**
 * This computer's apps on a paired phone (docs/phone-screen.md). The phone link adds the caller's `device`; the
 * window reaches only the state, the switch and Stop. Phone tiers are in `PHONE_POLICY`.
 */
export const screenMethods = {
  'screen/state': async (ctx, params) => ctx.screen ? ctx.screen.state(params) : UNAVAILABLE,
  'screen/windows': (ctx, params) => screen(ctx).windows(params),
  'screen/apps': (ctx, params) => screen(ctx).apps(params),
  'screen/icons': (ctx, params) => screen(ctx).icons(params),
  'screen/start': (ctx, params) => screen(ctx).start(params),
  'screen/viewport': (ctx, params) => screen(ctx).viewport(params),
  'screen/input': (ctx, params) => screen(ctx).input(params),
  'screen/keyframe': (ctx, params) => screen(ctx).keyframe(params),
  'screen/stats': (ctx, params) => screen(ctx).stats(params),
  'screen/stop': (ctx, params) => screen(ctx).stop(params),
  'screen/settings/update': (ctx, params) => screen(ctx).setEnabled(params.enabled),
} satisfies MethodsUnder<'screen/'>
