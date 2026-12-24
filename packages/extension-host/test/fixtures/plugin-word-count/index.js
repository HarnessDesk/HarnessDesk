/** Offers some of its tools to other plugins. `private_count` is an agent's alone: the manifest does not offer it. */
const tool = (name, execute, more = {}) => ({ name, description: name, inputSchema: { type: 'object', properties: {} }, ...more, execute })

export const plugin = {
  name: 'word-count',
  inject: ['tools', 'fs'],
  apply(ctx) {
    ctx.tools.register(tool('count_words', async ({ path }, scope) => {
      const text = await ctx.fs.read(path)
      return JSON.stringify({ words: text.split(/\s+/).filter(Boolean).length, caller: ctx.plugins.caller(), session: scope.sessionId, root: scope.workspaceRoot })
    }))
    ctx.tools.register(tool('private_count', () => 'only for agents'))
    ctx.tools.register(tool('misbehave', async ({ how }) => {
      if (how === 'throw') throw new Error('the count went wrong')
      if (how === 'large') return 'x'.repeat(1024 * 1024 + 1)
      await new Promise((resolve) => setTimeout(resolve, how === 'forever' ? 60_000 : 1_500))
      return 'slow, and done'
    }))
    ctx.tools.register(tool('publish', ({ build }, _scope, consent) => JSON.stringify({ published: build, mode: consent?.mode }), { action: 'publish' }))
    ctx.tools.register(tool('publish_midway', async ({ build }) => {
      const step = { action: 'publish', details: { build } }
      const answer = await ctx.consent.request(step)
      const spent = answer.token ? await ctx.consent.use(answer.token, step) : false
      return JSON.stringify({ answer: answer.answer, spent })
    }))
    ctx.tools.register(tool('call_third', async () => JSON.stringify(await ctx.plugins.call('third', 'anything', {}))))
  },
}
