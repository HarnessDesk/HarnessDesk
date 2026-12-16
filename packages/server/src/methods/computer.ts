import type { HostContext, MethodsUnder } from './context.js'

const computer = (ctx: HostContext) => {
  if (!ctx.computer) throw new Error('Computer use is not available on this machine.')
  return ctx.computer
}

/** Local settings only: agents use the manifest-gated computer capability. */
export const computerMethods = {
  'computer/state': ctx => computer(ctx).state(),
  'computer/configure': (ctx, params) => computer(ctx).configure(params.settings),
  'computer/requestPermissions': ctx => computer(ctx).requestPermissions(),
  'computer/openPermissionSettings': (ctx, params) => computer(ctx).openPermissionSettings(params.permission),
} satisfies MethodsUnder<'computer/'>
