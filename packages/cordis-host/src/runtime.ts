import { AsyncLocalStorage } from 'node:async_hooks'

import type { Context } from '@deepseek-ai/cordis'
import {
  pluginInstanceId,
  type PluginInstanceId,
  type PluginPermissions,
  type ScopeQuery,
} from '@harnessdesk/protocol'

import { PermissionGate } from './permissions.js'
import { inShellWorkspace } from './shell-workspace.js'
import type { ContributionStore } from './store.js'
import { canonicalRoot } from './workspace-scope.js'

/**
 * State every service shares, plus the answer to "which plugin is calling?".
 *
 * Ownership is carried on the context itself rather than inferred from the
 * fiber. Cordis contexts inherit prototypally from the context they were
 * extended from, so a plugin — and every child context it creates, including
 * sub-plugins it loads — reads back the same owner. Walking fibers instead
 * would race plugin startup, because `apply()` can run before the fiber handle
 * is returned to the loader.
 */

/** Own property planted on each plugin's context by the kernel. */
export const OWNER = Symbol.for('harnessdesk.plugin.owner')

export interface WorkspaceState {
  readonly root: string | null
  readonly branch: string | null
  /** The open folder's real path, when it was opened through a link: what a command and its jobs are held to. */
  readonly real?: string
  /**
   * The checkouts the host admits a conversation in this folder to, as real paths: the folder's own checkout, and its
   * project's main checkout, which is what a conversation with no checkout of its own is admitted to. A call admitted
   * to one of them runs in this workspace, as it was opened. The folder's own real path counts without being listed.
   */
  readonly admitted?: readonly string[]
  /** Why a call that has no folder has none. Set, `root` does not answer: it throws this. */
  readonly noPlace?: string
}

/** A call that has no folder asked for one. The message is the host's sentence for why, and what to do about it. */
export class NoPlace extends Error {
  override readonly name = 'NoPlace'
}

/** What a call without a folder works in. Its root cannot be read, so nothing takes "none" for the folder that is open. */
const placeless = (noPlace: string): WorkspaceState => Object.freeze({ get root(): never { throw new NoPlace(noPlace) }, branch: null, noPlace })

export interface RegisteredPlugin {
  readonly instanceId: PluginInstanceId
  readonly permissions: PluginPermissions
  readonly gate: PermissionGate
  /** The manifest's `toolsDescription`: what this plugin's tools are for, said to the agent. */
  readonly toolsDescription?: string
  /**
   * The proposed APIs the host gave this start of the plugin (`proposals.ts`).
   * A service that is part of a proposal but reached through a stable member,
   * as a signed request is through `ctx.http.fetch`, checks here.
   */
  readonly proposedApi: ReadonlySet<string>
  readonly actionIds: ReadonlySet<string>
}

export class HostRuntime {
  readonly #byInstance = new Map<string, RegisteredPlugin>()
  #workspace: WorkspaceState = { root: null, branch: null }
  /** The real paths a call may be admitted to and still run in the open workspace, resolved once. */
  #openCheckouts: readonly string[] = []
  /** The open folder itself, by its real path. */
  #openRoot: string | null = null
  readonly #contextWorkspace = new AsyncLocalStorage<WorkspaceState>()
  readonly #calledIn = new AsyncLocalStorage<ScopeQuery>()

  constructor(readonly store: ContributionStore) {}

  get workspace(): WorkspaceState {
    return this.#contextWorkspace.getStore() ?? this.#workspace
  }

  /** True while a call runs in a checkout other than the open workspace: a Seat's lane or another clone. */
  get inOtherCheckout(): boolean {
    const entered = this.#contextWorkspace.getStore()
    return entered !== undefined && entered !== this.#workspace && (entered.noPlace !== undefined || entered.root !== this.openFolder)
  }

  /** Why the call that runs has no folder; undefined for one that has one, and where none is open. */
  get noPlace(): string | undefined {
    return this.workspace.noPlace
  }

  /** The conversation and the project of the call that runs, or that began what runs: where a job it starts belongs. Never an authority. */
  get calledIn(): ScopeQuery | undefined {
    return this.#calledIn.getStore()
  }

  /** Runs in the place the host gave a call (`admittedScope`), or in none. */
  withPlace<T>({ runtime, sessionId, workspaceRoot, enterCheckout, noPlace }: ScopeQuery, run: () => T): T {
    const called = { ...(runtime ? { runtime } : {}), ...(sessionId ? { sessionId } : {}), ...(workspaceRoot === undefined ? {} : { workspaceRoot }) }
    return this.#calledIn.run(called, () => noPlace === undefined
      ? this.withContextWorkspace(workspaceRoot, () => inShellWorkspace(workspaceRoot, run), enterCheckout === true)
      : this.#contextWorkspace.run(placeless(noPlace), () => inShellWorkspace(undefined, run)))
  }

  setWorkspace(state: WorkspaceState): void {
    this.#workspace = state
    this.#openCheckouts = state.root === null ? [] : [state.root, ...(state.admitted ?? [])].map(canonicalRoot)
    this.#openRoot = state.root === null ? null : canonicalRoot(state.real ?? state.root)
  }

  /**
   * Context resolution and tool calls run in the checkout the host admitted for the conversation they serve. A call
   * admitted to the open workspace's own checkout runs in the open workspace as it was opened — a subfolder, a linked
   * worktree, a folder reached through a link — with its branch. Any other checkout, a Seat's lane or another clone, is
   * entered as it is, and its branch is unknown here. Host admission can require entering the checkout itself, a chat's
   * own or a Seat's, even when the open workspace is another folder of the same project. Entering the very folder that
   * is open is being in the open workspace.
   */
  withContextWorkspace<T>(root: string | undefined, run: () => T, enterCheckout = false): T {
    const at = root === undefined ? undefined : canonicalRoot(root)
    const workspace = root === undefined || at === this.#openRoot || (!enterCheckout && this.#openCheckouts.includes(at!))
      ? this.#workspace
      : { root, branch: null }
    return this.#contextWorkspace.run(workspace, run)
  }

  /**
   * The folder open now, whatever folder the call that asks runs in, as the folder it is: a link opened as the project
   * can lead elsewhere later.
   */
  get openFolder(): string | null {
    return this.#workspace.real ?? this.#workspace.root
  }

  /**
   * A command runs in the folder that was open when it started, and keeps it: the open workspace while that is still
   * the folder, and the folder itself, its branch no longer known, once the person has opened another.
   */
  withFolder<T>(folder: string | null, run: () => T): T {
    const open = this.#workspace
    return this.#contextWorkspace.run(folder !== this.openFolder ? { root: folder, branch: null }
      : folder === open.root ? open : { root: folder, branch: open.branch }, run)
  }

  /** Records a plugin and returns the context metadata that identifies it. */
  register(
    instanceId: PluginInstanceId,
    permissions: PluginPermissions,
    toolsDescription?: string,
    proposedApi: readonly string[] = [],
    actionIds: readonly string[] = [],
  ): { entry: RegisteredPlugin; meta: Record<symbol, unknown> } {
    const entry: RegisteredPlugin = {
      instanceId,
      permissions,
      gate: new PermissionGate(permissions, () => this.workspace.root, () => this.inOtherCheckout),
      ...(toolsDescription ? { toolsDescription } : {}),
      proposedApi: new Set(proposedApi),
      actionIds: new Set(actionIds),
    }
    this.#byInstance.set(instanceId, entry)
    return { entry, meta: { [OWNER]: instanceId } }
  }

  forget(instanceId: PluginInstanceId): void {
    this.#byInstance.delete(instanceId)
  }

  /**
   * The plugin that owns a context.
   *
   * Falls back to a fully trusted host identity for contributions made directly
   * on the root — HarnessDesk's own built-in features — so every contribution
   * still has an owner and a revision.
   */
  owner(ctx: Context): RegisteredPlugin {
    const instanceId = (ctx as unknown as Record<symbol, unknown>)[OWNER] as
      | PluginInstanceId
      | undefined
    const found = instanceId ? this.#byInstance.get(instanceId) : undefined
    if (found) return found
    return this.#host()
  }

  #host(): RegisteredPlugin {
    const id = pluginInstanceId('harnessdesk:host')
    const existing = this.#byInstance.get(id)
    if (existing) return existing
    return this.register(id, ALL_PERMISSIONS).entry
  }
}

/** Built-in features run fully trusted; third-party plugins never do. */
export const ALL_PERMISSIONS: PluginPermissions = {
  workspace: { read: true, write: true },
  shell: true,
  network: { hosts: ['*'] },
  agents: { invoke: true },
  ui: { contribute: true, phone: true },
  browser: true,
  computer: true,
  ios: true,
  android: true,
  editor: true,
  team: true,
  forge: { publish: true, write: true },
  secrets: [],
  storage: true,
}
