// A plugin with a screen of its own: it answers its page, and tells it things.
export const plugin = {
  name: 'fixture',
  inject: ['app'],
  apply(ctx) {
    ctx.app.onMessage('ping', params => ({ pong: params, by: '__NAME__' }))
    ctx.app.onMessage('poke', async () => ({ delivered: await ctx.app.post('pinged', { from: 'plugin' }) }))
  },
}
