import type { MethodsUnder } from './context.js'

/** The app's account, kept apart from runtime account and sign-out methods. */
export const harnessDeskAccountMethods = {
  // Every answer is the account's status, and each goes to the window the same way: with what this computer holds
  // each linked device as (`accountForWindow`), since the account's own list does not say which is a phone.
  'account/status': async (ctx) => ctx.accountForWindow(await ctx.harnessDeskAccount.status()),
  'account/signIn': async (ctx) => ctx.accountForWindow(await ctx.harnessDeskAccount.signIn()),
  'account/recoverStorage': async (ctx) => ctx.accountForWindow(await ctx.harnessDeskAccount.recoverStorage()),
  'account/openSignIn': async (ctx) => ctx.accountForWindow(await ctx.harnessDeskAccount.openSignIn()),
  'account/cancel': async (ctx) => ctx.accountForWindow(await ctx.harnessDeskAccount.cancel()),
  'account/delete': async (ctx, confirmation) => ctx.accountForWindow(await ctx.harnessDeskAccount.deleteAccount(confirmation)),
  'account/signOut': async (ctx, params) => ctx.accountForWindow(await ctx.harnessDeskAccount.signOut(params.localOnly)),
  'account/unlinkPhone': async (ctx, params) => ctx.accountForWindow(await ctx.harnessDeskAccount.unlinkPhone(params.deviceId)),
  'account/updateProfile': async (ctx, params) => ctx.accountForWindow(await ctx.harnessDeskAccount.updateProfile(params.nickname)),
  'account/renameDesk': async (ctx, params) => ctx.accountForWindow(await ctx.harnessDeskAccount.renameDesk(params.name)),
  'account/setReachable': async (ctx, params) => ctx.accountForWindow(await ctx.harnessDeskAccount.setReachable(params.reachable)),
} satisfies MethodsUnder<'account/'>
