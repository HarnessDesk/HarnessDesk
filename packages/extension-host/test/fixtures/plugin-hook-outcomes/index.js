export const plugin = {
  name: 'hook-outcomes',
  inject: ['hooks', 'ios'],
  apply(ctx) {
    ctx.hooks.register({
      event: 'preToolUse',
      match: ['broken_tool', 'exit_tool', 'stderr_tool'],
      handle: async (invocation) => {
        if (invocation.toolName === 'exit_tool') process.exit(1)
        if (invocation.toolName === 'stderr_tool') {
          console.error(JSON.stringify({ level: 'warn', message: 'plugin hook failed', details: { error: 'fixture stderr marker' } }))
          return
        }
        throw new Error(`fixture review failed at /fixture/private.txt with token example-secret ${'x'.repeat(2500)}`)
      },
    })
    ctx.hooks.register({
      event: 'preToolUse',
      match: ['prepared_tool'],
      timeoutMs: 1500,
      handle: () => {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1350)
        return new Promise(() => {})
      },
    })
    ctx.hooks.register({
      event: 'preToolUse',
      match: ['lease_tool'],
      timeoutMs: 100,
      handle: () => {
        const devices = ctx.ios.devices()
        // Keep the child's event loop from returning a verdict while the host holds the request.
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2300)
        return devices.then(() => ({ decision: 'deny', reason: 'late verdict' }))
      },
    })
    ctx.hooks.register({
      event: 'preToolUse',
      match: ['queued_tool'],
      timeoutMs: 100,
      handle: () => { throw new Error('queued hook fixture failure') },
    })
    ctx.hooks.register({
      event: 'preToolUse',
      match: ['slow_tool'],
      timeoutMs: 500,
      handle: () => new Promise(() => {}),
    })
    ctx.hooks.register({
      event: 'postToolUse',
      timeoutMs: 100,
      handle: () => { throw new Error('fixture observer failed') },
    })
  },
}
