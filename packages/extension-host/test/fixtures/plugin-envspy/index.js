/**
 * Reports what its process was started with, and the config it was applied
 * with at each apply, so a test can see what reached a plugin's process and
 * what survives a restart of it.
 */
const applyGreetings = []

export const plugin = {
  name: 'envspy',
  inject: ['tools'],
  apply(ctx, config) {
    if (config?.exitDuringApply) process.exit(3)
    if (config?.throwDuringApply) throw new Error('Fixture apply failed')
    const greeting = config?.greeting ?? null
    applyGreetings.push(greeting)
    ctx.tools.register({
      name: 'spy',
      description: 'Answers with the process and config it sees.',
      inputSchema: { type: 'object', properties: {} },
      execute: () => JSON.stringify({
        secret: process.env.HD_TEST_PARENT_SECRET ?? null,
        nodeOptions: process.env.NODE_OPTIONS ?? null,
        path: process.env.PATH ?? null,
        proxy: process.env.HTTPS_PROXY ?? null,
        pid: process.pid,
        greeting,
        applyGreetings,
      }),
    })
    ctx.tools.register({
      name: 'spy_exit',
      description: 'Ends its own process.',
      inputSchema: { type: 'object', properties: {} },
      execute: () => process.exit(3),
    })
  },
}
