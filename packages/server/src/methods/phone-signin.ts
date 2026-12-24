import type { MethodsUnder } from './context.js'

/**
 * Signing this computer's agents in from a paired phone (`phone-signin.ts`, `docs/phone-sign-in.md`). The link's policy
 * gives all four the `signIn` tier, and names the calling phone in `phone`; a call without it is refused.
 */
export const phoneSignInMethods = {
  'phone/signin/list': (ctx, params) => ctx.phoneSignIns.list(params),
  'phone/signin/start': (ctx, params) => ctx.phoneSignIns.start(params),
  'phone/signin/code': (ctx, params) => ctx.phoneSignIns.code(params),
  'phone/signin/cancel': (ctx, params) => ctx.phoneSignIns.cancel(params),
} satisfies MethodsUnder<'phone/signin/'>
