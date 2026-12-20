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
        const step = { action: 'release', details: { build: args.build } }
        const said = await ctx.consent.request(step)
        // A token is good for the step it was asked about, and only once.
        const wrong = said.token
          ? [await ctx.consent.use(said.token, { action: 'upload-testing', details: step.details }), await ctx.consent.use(said.token, { action: 'release', details: { build: 'other' } })]
          : []
        const spent = said.token ? [await ctx.consent.use(said.token, step), await ctx.consent.use(said.token, step)] : []
        const forged = await ctx.consent.use('hdc_' + 'A'.repeat(43), step)
        return JSON.stringify({ answer: said.answer, mode: said.mode, reason: said.reason ?? null, wrong, spent, forged })
      },
    })
  },
}
