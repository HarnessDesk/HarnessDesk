export const plugin = {
  name: 'hook-outcomes',
  inject: ['hooks'],
  apply(ctx) {
    ctx.hooks.register({
      event: 'preToolUse',
      match: ['broken_tool'],
      handle: async () => { throw new Error('fixture review failed') },
    })
    ctx.hooks.register({
      event: 'preToolUse',
      match: ['slow_tool'],
      timeoutMs: 40,
      handle: () => new Promise(() => {}),
    })
    ctx.hooks.register({
      event: 'postToolUse',
      handle: () => { throw new Error('fixture observer failed') },
    })
  },
}
