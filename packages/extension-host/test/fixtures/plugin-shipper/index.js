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
    // A spend that cannot go ahead throws; the plugin reports what it said.
    const use = (token, step) => ctx.consent.use(token, step).catch((error) => String(error?.message ?? error))
    ctx.tools.register({
      name: 'release',
      description: 'Releases a build.',
      inputSchema: { type: 'object', properties: { build: { type: 'string' } } },
      execute: async (args) => {
        const step = { action: 'release', details: { build: args.build } }
        const said = await ctx.consent.request(step)
        // Handed back unspent, for another call to try.
        if (args.keep) return JSON.stringify({ answer: said.answer, token: said.token ?? null })
        // A token is good for the step it was asked about, and only once.
        const wrong = said.token
          ? [await use(said.token, { action: 'upload-testing', details: step.details }), await use(said.token, { action: 'release', details: { build: 'other' } })]
          : []
        const spent = said.token ? [await use(said.token, step), await use(said.token, step)] : []
        const forged = await use('hdc_' + 'A'.repeat(43), step)
        return JSON.stringify({ answer: said.answer, mode: said.mode, reason: said.reason ?? null, wrong, spent, forged })
      },
    })
    ctx.tools.register({
      name: 'spend',
      description: 'Spends a token it is handed.',
      inputSchema: { type: 'object', properties: { token: { type: 'string' }, build: { type: 'string' } } },
      execute: async (args) => JSON.stringify({ spent: await use(args.token, { action: 'release', details: { build: args.build } }) }),
    })
  },
}
