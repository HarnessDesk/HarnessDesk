export const plugin = {
  name: 'hook-outcomes',
  inject: ['hooks'],
  apply(ctx) {
    ctx.hooks.register({
      event: 'preToolUse',
      match: ['broken_tool', 'exit_tool'],
      handle: async (invocation) => {
        if (invocation.toolName === 'exit_tool') process.exit(1)
        throw new Error('fixture review failed at /fixture/private.txt with token example-secret')
      },
    })
    ctx.hooks.register({
      event: 'preToolUse',
      match: ['slow_tool'],
      timeoutMs: 500,
      handle: () => new Promise(() => {}),
    })
    ctx.hooks.register({
      event: 'postToolUse',
      handle: () => { throw new Error('fixture observer failed') },
    })
  },
}
