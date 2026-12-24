/** Counts words, for agents and for the plugins allowed to use it. */
const input = { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] }

export const plugin = {
  name: 'word-count',
  inject: ['tools', 'fs', 'hooks'],
  apply(ctx) {
    const count = async (path) => (await ctx.fs.read(path)).split(/\s+/).filter(Boolean).length
    ctx.tools.register({ name: 'count_words', description: 'Counts the words in a file.', inputSchema: input, execute: async ({ path }) => String(await count(path)) })
    ctx.tools.register({ name: 'publish_count', description: 'Publishes a count.', inputSchema: input, action: 'publish', execute: async ({ path }) => `published ${await count(path)}` })
    ctx.hooks.register({
      event: 'preToolUse',
      match: ['count_words'],
      handle: ({ arguments: args }) => args?.path === 'secret.txt' ? { decision: 'deny', reason: 'That file is not counted.' } : undefined,
    })
  },
}
