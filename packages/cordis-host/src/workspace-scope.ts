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

/** The scope of a call once the host has said where it works. What the caller said of a folder is dropped. */
export const admittedScope = (input: ScopeQuery, admission: WorkspaceAdmission | undefined): ScopeQuery => {
  const { workspaceRoot: _hint, enterCheckout: _mode, noPlace: _why, ...identity } = input
  if (admission === undefined) return identity
  if (typeof admission === 'string') return canonicalScopeQuery({ ...identity, workspaceRoot: admission })
  if ('noPlace' in admission) return { ...identity, noPlace: admission.noPlace }
  return canonicalScopeQuery({ ...identity, workspaceRoot: admission.root, ...(admission.enterCheckout ? { enterCheckout: true } : {}) })
}

/** What a scope says for itself of where it works: in a plugin's own process, whose parent has asked the host already. */
export const admissionOf = (scope: ScopeQuery): WorkspaceAdmission | undefined =>
  scope.noPlace !== undefined ? { noPlace: scope.noPlace }
    : scope.workspaceRoot === undefined ? undefined : { root: scope.workspaceRoot, enterCheckout: scope.enterCheckout === true }

/** The scope a plugin is handed: without what the host says to itself. */
export const pluginScope = ({ enterCheckout: _mode, noPlace: _why, ...scope }: ScopeQuery): ScopeQuery => Object.freeze(scope)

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
  const look = async (): Promise<ScopeQuery> => admittedScope(requested, await resolve(requested))
  const scope = Object.freeze(await look())
  let changed = false
  return {
    scope,
    get changed() { return changed },
    recheck: async () => {
      if (changed) return false
      try {
        const current = await look()
        changed ||= current.workspaceRoot !== scope.workspaceRoot || current.enterCheckout !== scope.enterCheckout
          || (current.noPlace === undefined) !== (scope.noPlace === undefined)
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
