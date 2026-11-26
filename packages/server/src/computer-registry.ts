import { withComputerInvocation, type ComputerInvocation } from '@harnessdesk/cordis-host'
import type { CapabilityContribution, CapabilityRegistry, ContributionId, ContributionKind, ExtensionEvent, HookInvocation, HookVerdict, PluginInstance, ScopeQuery, ToolResult } from '@harnessdesk/protocol'

/** Authority is minted from the host's live session, never tool arguments or a bridge claim. */
export class ComputerRegistry implements CapabilityRegistry {
  constructor(private readonly inner: CapabilityRegistry, private readonly caller: (scope: ScopeQuery) => ComputerInvocation | undefined) {}
  list<K extends ContributionKind>(kind: K, query?: ScopeQuery): readonly Extract<CapabilityContribution, { kind: K }>[] { return this.inner.list(kind, query) }
  plugins(): readonly PluginInstance[] { return this.inner.plugins() }
  invokeTool(id: ContributionId, args: unknown, scope: ScopeQuery): Promise<ToolResult> {
    const invocation = this.caller(scope)
    return invocation ? withComputerInvocation(invocation, () => this.inner.invokeTool(id, args, scope)) : this.inner.invokeTool(id, args, scope)
  }
  runHooks(invocation: HookInvocation): Promise<HookVerdict> { return this.inner.runHooks(invocation) }
  resolveContext(query: ScopeQuery): Promise<readonly { label: string; text: string }[]> { return this.inner.resolveContext(query) }
  subscribe(listener: (event: ExtensionEvent) => void): () => void { return this.inner.subscribe(listener) }
}
