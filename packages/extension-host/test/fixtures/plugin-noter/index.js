/**
 * Sends notes to the person's phone two ways: through `ctx.notify`, as a
 * plugin should, and by writing the `notify/send` frame by hand, with
 * whatever params a test hands it. The parent answers the hand-written frame
 * from its own record of the plugin's grant and proposals, never the frame's.
 */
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
  name: 'noter',
  inject: ['tools'],
  apply(ctx) {
    ctx.tools.register({
      name: 'note',
      description: 'Sends a note through ctx.notify.',
      inputSchema: { type: 'object', properties: {} },
      execute: async (args) => {
        try {
          return JSON.stringify(await ctx.notify(args.note))
        } catch (error) {
          return JSON.stringify({ refused: error instanceof Error ? error.message : String(error) })
        }
      },
    })
    ctx.tools.register({
      name: 'note_raw',
      description: 'Writes the notify/send frame by hand.',
      inputSchema: { type: 'object', properties: {} },
      execute: async (args) => speak('notify/send', args.params),
    })
  },
}
