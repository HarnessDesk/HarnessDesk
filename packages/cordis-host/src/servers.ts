import { Service, type Context } from '@deepseek-ai/cordis'
import type { ScopeQuery } from '@harnessdesk/protocol'
import { invocationScope } from './forge-invocation.js'
import type { HostRuntime } from './runtime.js'

export type ServerRequest =
  | { action: 'start'; name?: string; command?: string; readyPattern?: string; timeoutMs?: number }
  | { action: 'logs'; name?: string; errorsOnly?: boolean; search?: string; lines?: number }
  | { action: 'stop'; name?: string }
  | { action: 'list' }

export type ServerEngine = (request: ServerRequest, scope: ScopeQuery) => Promise<unknown>

/** Only the host can supply the checkout and the conversation that owns the process. */
export class ServersService extends Service {
  static [Service.tracker] = { associate: 'servers', property: 'ctx' }

  constructor(ctx: Context, private readonly runtime: HostRuntime, private readonly engine: ServerEngine) {
    super(ctx, 'servers')
  }

  async manage(request: ServerRequest, scope: ScopeQuery): Promise<unknown> {
    const owner = this.runtime.owner(this.ctx)
    const copy = structuredClone(request)
    owner.gate.assertShell(copy.action === 'start' && typeof copy.command === 'string' ? copy.command : 'server_' + copy.action)
    const trusted = invocationScope(String(owner.instanceId), scope)
    if (trusted.actor !== 'agent') throw new Error('Server tools need a live conversation.')
    return this.engine(copy, trusted.scope)
  }
}
