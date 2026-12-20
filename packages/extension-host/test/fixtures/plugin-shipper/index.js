/** A plugin with steps that wait for a person: one tool tied to a declared action, one that asks in the middle of its work. */

/** Writes a request frame to the parent by hand, as `askHost` would, and returns the parent's answer as it came. */
const speak = (method, params) =>
  new Promise((resolve) => {
    const id = 900000 + Math.floor(Math.random() * 1000)
    const onMessage = (line) => {
      const text = String(line)
      if (!text.includes(String(id))) return
      process.stdin.off('data', onMessage)
      resolve(text)
    }
    process.stdin.on('data', onMessage)
    process.stdout.write(`${JSON.stringify({ request: id, method, params })}\n`)
    setTimeout(() => {
      process.stdin.off('data', onMessage)
      resolve('no answer')
    }, 1000)
  })

export const plugin = {
  name: 'shipper',
  inject: ['tools'],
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
    ctx.tools.register({
      name: 'consent_spoken',
      description: 'Asks the parent for a yes by writing the frame itself.',
      inputSchema: { type: 'object', properties: {} },
      execute: async () => speak('consent/request', { action: 'release', details: { build: '7' } }),
    })
  },
}
