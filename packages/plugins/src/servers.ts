import type { HarnessContext, HarnessPlugin, ServerRequest } from '@harnessdesk/cordis-host'

const name = { type: 'string', description: 'Server name in this checkout. Defaults to dev.' }

export const serversPlugin: HarnessPlugin = {
  manifest: {
    id: 'servers',
    name: 'Development servers',
    description: 'Start a local server, read its output and stop it from the conversation.',
    permissions: { shell: true },
  },
  plugin: {
    name: 'servers',
    inject: ['tools', 'servers'],
    apply(ctx: HarnessContext) {
      ctx.tools.register({
        name: 'server_start', title: 'Start a server',
        description: 'Start or reuse a server in this checkout. Wait for a loopback URL or readyPattern. Returns the address, port, ownership and process state. Check for an exit or timeout before opening the page.',
        inputSchema: { type: 'object', additionalProperties: false, properties: {
          name,
          command: { type: 'string', description: 'Shell line. Use PORT from the environment. Defaults to the saved or suggested run command.' },
          readyPattern: { type: 'string', description: 'Regular expression matching a ready message in the output.' },
          timeoutMs: { type: 'integer', minimum: 1, maximum: 180000, default: 60000 },
        } },
        execute: (args: Omit<Extract<ServerRequest, { action: 'start' }>, 'action'>, scope) => ctx.servers.manage({ ...args, action: 'start' }, scope),
      })
      ctx.tools.register({
        name: 'server_logs', title: 'Read server logs',
        description: 'Read recent output. Filter errors with a line of context on either side, or search for literal text.',
        inputSchema: { type: 'object', additionalProperties: false, properties: {
          name, errorsOnly: { type: 'boolean' }, search: { type: 'string' }, lines: { type: 'integer', minimum: 1, default: 100 },
        } },
        execute: (args: Omit<Extract<ServerRequest, { action: 'logs' }>, 'action'>, scope) => ctx.servers.manage({ ...args, action: 'logs' }, scope),
      })
      ctx.tools.register({
        name: 'server_stop', title: 'Stop a server',
        description: 'Stop a server this conversation started. Reusing a server does not transfer ownership.',
        inputSchema: { type: 'object', additionalProperties: false, properties: { name } },
        execute: (args: { name?: string }, scope) => ctx.servers.manage({ ...args, action: 'stop' }, scope),
      })
      ctx.tools.register({
        name: 'server_list', title: 'List servers',
        description: 'List this conversation’s servers and others running in this checkout. Check yours before stopping one.',
        inputSchema: { type: 'object', additionalProperties: false, properties: {} },
        execute: (_, scope) => ctx.servers.manage({ action: 'list' }, scope),
      })
    },
  },
}
