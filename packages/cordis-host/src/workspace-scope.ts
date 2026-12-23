import { AsyncLocalStorage } from 'node:async_hooks'
import { realpathSync } from 'node:fs'
import { isAbsolute } from 'node:path'

import type { CapabilityScope, ScopeQuery, WorkspaceAdmission } from '@harnessdesk/protocol'

/** A comparison key, never shell authority. Capture registration keys once so a moved alias cannot widen them. */
export const canonicalRoot = (root: string): string => {
  if (!isAbsolute(root)) return root
  try { return realpathSync.native(root) } catch {
    try { return realpathSync(root) } catch { return root }
  }
}

export const canonicalWorkspaceScope = (scope: CapabilityScope): CapabilityScope =>
  scope.kind === 'workspace' ? { ...scope, root: canonicalRoot(scope.root) } : scope

/** Listing may normalize a hint for comparison; execution must normalize only the host-admitted root. */
export const canonicalScopeQuery = (query: ScopeQuery): ScopeQuery =>
  query.workspaceRoot === undefined ? query : { ...query, workspaceRoot: canonicalRoot(query.workspaceRoot) }

export const TOOL_CHECKOUT_CHANGED = 'The tool checkout changed before the call could run.'

/** A host-resolved checkout held for one invocation, with a fresh admission check before use. */
export interface ToolWorkspace {
  readonly scope: ScopeQuery
  readonly changed: boolean
  readonly recheck: () => Promise<boolean>
}

export const admitToolWorkspace = async (
  input: ScopeQuery, resolve: (scope: ScopeQuery) => Promise<WorkspaceAdmission | undefined>,
): Promise<ToolWorkspace> => {
  const requested = Object.freeze({ ...input })
  const { workspaceRoot: _hint, enterCheckout: _mode, ...identity } = requested
  const admittedScope = async (): Promise<ScopeQuery> => {
    const admitted = await resolve(requested)
    const root = typeof admitted === 'string' ? admitted : admitted?.root
    return canonicalScopeQuery({
      ...identity,
      ...(root !== undefined ? { workspaceRoot: root } : {}),
      ...(typeof admitted === 'object' && admitted.enterCheckout ? { enterCheckout: true } : {}),
    })
  }
  const scope = Object.freeze(await admittedScope())
  let changed = false
  return {
    scope,
    get changed() { return changed },
    recheck: async () => {
      if (changed) return false
      try {
        const current = await admittedScope()
        changed ||= current.workspaceRoot !== scope.workspaceRoot || current.enterCheckout !== scope.enterCheckout
      } catch {
        changed = true
      }
      return !changed
    },
  }
}

const toolWorkspace = new AsyncLocalStorage<ToolWorkspace>()
export const withToolWorkspace = <T>(workspace: ToolWorkspace, run: () => T): T => toolWorkspace.run(workspace, run)
export const toolWorkspaceFor = (scope: ScopeQuery): ToolWorkspace | undefined => {
  const workspace = toolWorkspace.getStore()
  return workspace?.scope === scope ? workspace : undefined
}
