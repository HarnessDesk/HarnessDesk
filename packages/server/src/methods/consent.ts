import type { MethodsUnder } from './context.js'

/**
 * Each project's table of modes for the steps installed plugins declare
 * (`consent/policy.ts`). Read, set and decline are the person's; propose is
 * how a Lead suggests a mode, which changes nothing until the person applies
 * it.
 */
export const consentMethods = {
  'consent/pending/read': (ctx, params) => ctx.pendingConsent.read(params.run),
  'consent/pending/answer': (ctx, params) => ctx.pendingConsent.answer(params),
  'consent/policy/read': (ctx, params) => ctx.consent.view(params.project),
  'consent/policy/set': (ctx, params) => ctx.consent.set(params),
  'consent/policy/propose': (ctx, params) => ctx.consent.propose(params),
  'consent/policy/decline': (ctx, params) => ctx.consent.decline(params),
} satisfies MethodsUnder<'consent/'>
