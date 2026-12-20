/** A plugin with steps that wait for a person: one tool tied to a declared action, one that asks in the middle of its work. */
export const plugin = {
  name: 'shipper',
  inject: ['tools', 'consent'],
  apply(ctx) {
    ctx.tools.register({
      name: 'upload',
      description: 'Uploads a build for testing.',
      inputSchema: { type: 'object', properties: { build: { type: 'string' } } },
      action: 'upload-testing',
      execute: (args, _scope, consent) => JSON.stringify({ ran: true, build: args.build, mode: consent?.mode ?? null, sentence: consent?.sentence ?? null }),
    })
    ctx.tools.register({
      name: 'release',
      description: 'Releases a build.',
      inputSchema: { type: 'object', properties: { build: { type: 'string' } } },
      execute: async (args) => {
        const said = await ctx.consent.request({ action: 'release', details: { build: args.build } })
        const spent = said.token ? [await ctx.consent.use(said.token), await ctx.consent.use(said.token)] : []
        const forged = await ctx.consent.use('hdc_' + 'A'.repeat(43))
        return JSON.stringify({ answer: said.answer, mode: said.mode, reason: said.reason ?? null, spent, forged })
      },
    })
  },
}
