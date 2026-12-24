// A plugin with a screen of its own: it answers its page, and tells it things.
export const plugin = {
  name: 'fixture',
  apply(ctx) {
    ctx.app.onMessage('ping', params => ({ pong: params, by: '__NAME__' }))
    // A picture two pixels wide, kept as this plugin's artifact.
    ctx.app.onMessage('keep', async () => (await ctx.artifacts.put({
      name: 'cut.svg', kind: 'image', mimeType: 'image/svg+xml',
      bytes: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="2" height="1"><rect width="2" height="1"/></svg>'),
    })).reference)
    ctx.app.onMessage('poke', async () => ({ delivered: await ctx.app.post('pinged', { from: 'plugin' }) }))
  },
}
