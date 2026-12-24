/** Writes a release note with a count from another plugin, or without one where that plugin is not there. */
const input = { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] }

export const plugin = {
  name: 'release',
  inject: ['tools'],
  apply(ctx) {
    const text = (answer) => answer.ok ? answer.content[0].text : answer.error
    ctx.tools.register({
      name: 'release_note',
      description: 'Writes the release note.',
      inputSchema: input,
      async execute({ path }) {
        const { on } = await ctx.plugins.status('word-count')
        if (!on) return 'Ready, not counted'
        return `Ready, ${text(await ctx.plugins.call('word-count', 'count_words', { path }))}`
      },
    })
    ctx.tools.register({
      name: 'release_publish',
      description: 'Publishes the count.',
      inputSchema: input,
      execute: async ({ path }) => text(await ctx.plugins.call('word-count', 'publish_count', { path })),
    })
  },
}
