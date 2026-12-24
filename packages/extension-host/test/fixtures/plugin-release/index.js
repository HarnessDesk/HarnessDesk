/** Uses another plugin's tools: `use` hands back exactly what `ctx.plugins.call` answered. */
const tool = (name, execute) => ({ name, description: name, inputSchema: { type: 'object', properties: {} }, execute })
let early, late

export const plugin = {
  name: 'release',
  inject: ['tools', 'fs'],
  apply(ctx) {
    // No tool call of this plugin's is running here.
    early = ctx.plugins.call('word-count', 'count_words', { path: 'notes.txt' })
    ctx.tools.register(tool('use', async ({ tool, args, plugin = 'word-count' }) => JSON.stringify(await ctx.plugins.call(plugin, tool, args))))
    ctx.tools.register(tool('status', async ({ plugin }) => {
      try { return JSON.stringify(await ctx.plugins.status(plugin)) } catch (error) { return JSON.stringify({ error: error.message }) }
    }))
    ctx.tools.register(tool('read_itself', async ({ path }) => ctx.fs.read(path)))
    ctx.tools.register(tool('early', async () => JSON.stringify(await early)))
    // Work a tool leaves running after it has answered.
    ctx.tools.register(tool('leave', () => {
      late = new Promise((resolve) => setTimeout(() => resolve(ctx.plugins.call('word-count', 'count_words', { path: 'notes.txt' })), 100))
      return 'left'
    }))
    ctx.tools.register(tool('late', async () => JSON.stringify(await late)))
  },
}
