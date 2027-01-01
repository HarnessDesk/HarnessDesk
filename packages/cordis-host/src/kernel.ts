import { withIosScope } from './ios-invocation.js'
import { inShellWorkspace } from './shell-workspace.js'
import { randomUUID } from 'node:crypto'
import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'

import { Context } from '@deepseek-ai/cordis'

import { asActor } from './provenance.js'
import {
  copyToolArguments,
  NO_PERMISSIONS,
  pluginInstanceId,
  scopeApplies,
  type CapabilityContribution,
  type CapabilityRegistry,
  type ContextImage,
  type ContextSuggestion,
  type ContributionId,
  type ContributionKind,
  type ExtensionEvent,
  type HookContribution,
  type HookEvent,
  type HookInvocation,
  type HookVerdict,
  type HookAsk,
  type HookCheck,
  type JsonSchema,
  type PluginIdentity,
  type PluginInstance,
  type PluginInstanceId,
  type PluginPermissions,
  type PluginRequirements,
  type PluginSecretDeclaration,
  type PluginSource,
  type PluginState,
  type PluginUninstalled,
  type PluginUpdateReview,
  type ScopeQuery,
  type WorkspaceAdmission,
  type ToolResult,
  readPluginActions,
  type PluginAction,
  type PluginActionDeclaration,
} from '@harnessdesk/protocol'
import {
  consentLedger,
  consentResultNote,
  decideConsent,
  takeUpstreamConsent,
  toolCallSignal,
  toolCallWaiting,
  toolConsentQuestion,
  toolIsGated,
  CONSENT_WITHDRAWN,
  withConsentCall,
  withConsentNote,
  withConsentToken,
  type ConsentGrant,
  type ConsentOwner,
} from './consent.js'

import { FsService, HttpService, ShellService, WorkspaceService } from './capabilities.js'
import { browserAccess, BrowserService, setBrowserSettings, type BrowserSettings } from './browser.js'
import { inForgeInvocation } from './forge-invocation.js'
import { runBrowserInvocation, type BrowserIdentity } from './browser-scopes.js'
import { EditorService } from './editor.js'
import { TeamService } from './team.js'
import { AgentsService } from './agents.js'
import { PicturesService, type PictureEngine } from './pictures.js'
import { ServersService, type ServerEngine } from './servers.js'
import { ForgeService } from './forge.js'
import { ComputerService } from './computer.js'
import type { ComputerCapability } from '@harnessdesk/protocol'
import { IosService } from './ios.js'
import type { IosCapability } from './ios-types.js'
import { AndroidService } from './android.js'
import './flows.js'
import { attachJobWiring, JobWiring, keepsFolder, sameJobProject, type JobRunRequest, type PluginWork } from './jobs.js'
// Defines the `config` proposal, so every process that runs a plugin offers it.
import './config.js'
import { requirementsRefusal } from './requirements.js'
import { attachNotes, type PluginNotes } from './notify.js'
import { attachPluginCalls, type PluginCallEngine } from './plugin-calls.js'
// Defines the `runRecord` proposal wherever a kernel runs, as importing `consent.js` and `jobs.js` defines theirs.
import './run-record.js'
// And the `store` and `files` proposals.
import './plugin-store.js'
import './files.js'
import './binary.js'
import './programs.js'
import { install, inspect, listInstalled, loadInstalled, readInstalledForReview, uninstall } from './installer.js'
import { updateReview } from './plugin-updates.js'
import { manifestDigest as digestOf } from './plugin-consent.js'
import { MANIFEST_FILENAME, describePermissions, manifestActionsProblem } from './manifest.js'
import { PermissionDenied } from './permissions.js'
import { injectedProposalSentence, notNamedSentence, proposal, proposalsRefusedSentence, proposedApiProblem } from './proposals.js'
import { ALL_PERMISSIONS, HostRuntime, type RegisteredPlugin, type WorkspaceState } from './runtime.js'
import {
  CommandsService,
  ContextService,
  HooksService,
  PluginInfoService,
  ToolsService,
  UiService,
} from './services.js'
import { ContributionStore } from './store.js'
import { admissionOf, admittedScope, admitToolWorkspace, pluginScope, TOOL_CHECKOUT_CHANGED, toolWorkspaceFor } from './workspace-scope.js'

/**
 * The extension kernel.
 *
 * Owns one Cordis root context, installs HarnessDesk's services onto it, and
 * loads plugins as Cordis fibers. It implements `CapabilityRegistry` so the rest
 * of HarnessDesk can consume contributions without importing Cordis — the same
 * anti-corruption boundary `adapter-codex` draws around Codex.
 */

/** Cordis `FiberState`, which is a const enum and so not importable at runtime. */
const FIBER = {
  PENDING: 0,
  LOADING: 1,
  ACTIVE: 2,
  FAILED: 3,
  DISPOSED: 4,
  UNLOADING: 5,
} as const

export interface PluginManifest {
  readonly id: string
  readonly name: string
  readonly description?: string
  /**
   * What the plugin's tools are for, said to the agent once, above them: the
   * namespace description a runtime shows the model. `description` is for the
   * person choosing plugins; this one is for the model choosing tools.
   */
  readonly toolsDescription?: string
  readonly version?: string
  /**
   * The plugin API the plugin was made for, as a caret range (`^1.0`). The host
   * refuses a plugin whose range it does not satisfy (`plugin-api.ts`).
   */
  readonly engines?: { readonly harnessdesk: string }
  readonly source?: PluginSource
  /**
   * Anything not declared is denied. `secrets` takes the first shape too, a
   * bare name, as the manifest file does: it is read as a `bearer` token.
   */
  readonly permissions?: Partial<Omit<PluginPermissions, 'secrets'>> & {
    readonly secrets?: readonly (string | PluginSecretDeclaration)[]
  }
  readonly configSchema?: JsonSchema
  /** The screen it declares, under the `app` grant (`app.ts`). */
  readonly app?: PluginAppManifest
  /**
   * The steps the plugin can take that wait for a person's say
   * (`plugin-actions.ts`). Read with `readPluginActions` wherever the host
   * needs them; a list it cannot read in full gives the plugin none.
   */
  readonly actions?: readonly PluginActionDeclaration[]
  /** Proposed APIs the plugin uses, by name; see `proposals.ts`. */
  readonly proposedApi?: readonly string[]
  /** What it needs of the computer: checked at install and at every start (`requirements.ts`). */
  readonly requires?: PluginRequirements
  /** Its own tools other plugins may use (`plugin-calls.ts`). */
  readonly offers?: readonly string[]
}

/** A plugin's own screen: paths inside its folder, checked by `parseManifest`. */
export interface PluginAppManifest {
  /** The page, an `.html` file; its folder is everything the page's origin serves. */
  readonly entry: string
  /** An SVG or PNG the desk draws on the sidebar row in its own ink. */
  readonly icon?: string
}

/** A Cordis plugin plus the manifest that governs what it may do. */
export interface HarnessPlugin {
  readonly manifest: PluginManifest
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly plugin: any
  readonly config?: Readonly<Record<string, unknown>>
}

export interface KernelLogger {
  debug?(message: string, details?: unknown): void
  info?(message: string, details?: unknown): void
  warn?(message: string, details?: unknown): void
  error?(message: string, details?: unknown): void
}

export interface KernelOptions {
  readonly computerEngine?: ComputerCapability
  readonly iosEngine?: IosCapability
  readonly logger?: KernelLogger
  /** Plugins listed here run fully trusted. Reserved for HarnessDesk's own features. */
  readonly trusted?: readonly string[]
  /**
   * Whether a plugin that names proposed APIs may run (`proposals.ts`), asked
   * at each start. Absent, none may: the host has to say so.
   */
  readonly proposedApiAllowed?: () => boolean
}

interface Loaded {
  readonly instanceId: PluginInstanceId
  readonly identity: PluginIdentity
  readonly permissions: PluginPermissions
  readonly configSchema?: JsonSchema
  config: Readonly<Record<string, unknown>>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  definition: HarnessPlugin
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  fiber: any | null
  enabled: boolean
  injects: string[]
  provides: string[]
  /** The manifest's actions as the host read them; empty when it declares none, or none the host could read. */
  readonly actions: readonly PluginAction[]
  /** Its tools other plugins may use, by the manifest. */
  readonly offers: readonly string[]
  /** The host's platform refusal, set before any of the plugin's code runs. */
  readonly unavailableReason?: string
  /** Why the kernel did not start it, listed as its failure; set at each start. */
  refused?: string | null
  /** What its `apply` threw at its last start, which its failure names; cleared at each start. */
  loadFailure?: string | null
  /** What the proposed APIs it was given asked to run when it stops. */
  proposalDisposers?: (() => void | Promise<void>)[]
}

export const mergePermissions = (
  requested: PluginManifest['permissions'],
): PluginPermissions => ({
  workspace: { ...NO_PERMISSIONS.workspace, ...requested?.workspace },
  shell: requested?.shell ?? false,
  network: { hosts: requested?.network?.hosts ?? [] },
  agents: { invoke: requested?.agents?.invoke ?? false },
  ui: { contribute: requested?.ui?.contribute ?? false, ...(requested?.ui?.phone === true ? { phone: true } : {}) },
  browser: requested?.browser ?? false,
  computer: requested?.computer ?? false,
  ios: requested?.ios ?? false,
  android: requested?.android ?? false,
  editor: requested?.editor ?? false,
  team: requested?.team ?? false,
  forge: requested?.forge ?? false,
  // A built-in written for the first shape lists names: each is a bearer token.
  secrets: (requested?.secrets ?? []).map((one) => typeof one === 'string' ? { name: one, label: one, kind: 'bearer' as const } : one),
  app: requested?.app ?? false,
  ...(requested?.appCommands?.length ? { appCommands: requested.appCommands } : {}),
  ...(requested?.storage === true ? { storage: true } : {}),
  ...(requested?.calls?.length ? { calls: requested.calls } : {}),
})

export class ExtensionKernel implements CapabilityRegistry {
  readonly #root: Context
  readonly #store = new ContributionStore()
  readonly #runtime: HostRuntime
  readonly #plugins = new Map<string, Loaded>()
  /** The host's own services, in the order they were installed. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly #services: any[] = []
  readonly #logger: KernelLogger
  readonly #trusted: Set<string>
  readonly #proposedApiAllowed: () => boolean
  #counter = 0

  /** One host service on the root, kept so that `dispose` can stop it. */
  #install(service: Parameters<Context['plugin']>[0]): void {
    this.#services.push(this.#root.plugin(service))
  }

  constructor(options: KernelOptions = {}) {
    this.#logger = options.logger ?? {}
    this.#trusted = new Set(options.trusted ?? [])
    this.#proposedApiAllowed = options.proposedApiAllowed ?? (() => false)
    this.#root = new Context()
    this.#runtime = new HostRuntime(this.#store)

    // Services are installed on the root, so every plugin can inject them.
    const runtime = this.#runtime
    this.#install(class extends ToolsService {
      constructor(ctx: Context) {
        super(ctx, runtime)
      }
    })
    this.#install(class extends HooksService {
      constructor(ctx: Context) {
        super(ctx, runtime)
      }
    })
    this.#install(class extends ContextService {
      constructor(ctx: Context) {
        super(ctx, runtime)
      }
    })
    this.#install(class extends CommandsService {
      constructor(ctx: Context) {
        super(ctx, runtime)
      }
    })
    this.#install(class extends UiService {
      constructor(ctx: Context) {
        super(ctx, runtime)
      }
    })
    this.#install(class extends FsService {
      constructor(ctx: Context) {
        super(ctx, runtime)
      }
    })
    this.#install(class extends HttpService {
      constructor(ctx: Context) {
        super(ctx, runtime)
      }
    })
    this.#install(class extends ShellService {
      constructor(ctx: Context) {
        super(ctx, runtime)
      }
    })
    const pictures = () => {
      if (!this.#pictures) throw new Error('Pictures need a running host.')
      return this.#pictures
    }
    this.#install(class extends PicturesService {
      constructor(ctx: Context) { super(ctx, runtime, pictures) }
    })
    const manage: ServerEngine = (request, scope) => this.#serverEngine(request, scope)
    this.#install(class extends ServersService {
      constructor(ctx: Context) { super(ctx, runtime, manage) }
    })
    this.#install(class extends BrowserService {
      constructor(ctx: Context) {
        super(ctx, runtime)
      }
    })
    this.#install(class extends EditorService {
      constructor(ctx: Context) {
        super(ctx, runtime)
      }
    })
    this.#install(class extends TeamService {
      constructor(ctx: Context) {
        super(ctx, runtime)
      }
    })
    this.#install(class extends AgentsService {
      constructor(ctx: Context) {
        super(ctx, runtime)
      }
    })
    this.#install(class extends ForgeService {
      constructor(ctx: Context) {
        super(ctx, runtime)
      }
    })
    this.#install(class extends ComputerService {
      constructor(ctx: Context) { super(ctx, runtime, options.computerEngine) }
    })
    this.#install(class extends IosService {
      constructor(ctx: Context) {
        super(ctx, runtime, options.iosEngine ? { engine: options.iosEngine } : {})
      }
    })
    this.#install(class extends AndroidService {
      constructor(ctx: Context) {
        super(ctx, runtime)
      }
    })
    this.#install(class extends WorkspaceService {
      constructor(ctx: Context) {
        super(ctx, runtime)
      }
    })
    this.#install(class extends PluginInfoService {
      constructor(ctx: Context) {
        super(ctx, runtime)
      }
    })
    // Plugin jobs and artifacts: the host's record behind `setPluginWork`,
    // which the `jobs` and `artifacts` proposals reach through this runtime.
    attachJobWiring(runtime, this.#jobs)
    // Notes on the person's phone: the host's sender behind `setPluginNotes`, which the `notify` proposal reaches.
    attachNotes(runtime, this.#notes)
    // Tools of other plugins: the host's side behind `setPluginCalls`, which the `plugins` proposal reaches.
    attachPluginCalls(runtime, this.#calls)
    this.#jobs.openProject = async () => {
      const { workspaceRoot, noPlace } = await this.#shellScope({})
      if (noPlace !== undefined) throw new Error(noPlace)
      return workspaceRoot === undefined ? undefined : { workspaceRoot }
    }

    // Proposed APIs. One a plugin named is an own property of its scope
    // (`#grantProposals`), so reading it never gets here; one it did not name
    // is absent, and reading it says how to ask for it.
    this.#root.on('internal/get', (_ctx, name, _error, next) => {
      if (proposal(name)) throw new Error(notNamedSentence(name))
      return next()
    })
  }

  /** The Cordis root. Exposed for tests and for hosting sub-kernels. */
  get context(): Context {
    return this.#root
  }

  setWorkspace(state: WorkspaceState): void {
    this.#runtime.setWorkspace(state)
  }

  /** See `ContributionStore.resolveRoots`: a confined process's parent resolving what it cannot. */
  resolveWorkspaceRoots(resolved: Readonly<Record<string, { readonly from: string; readonly to: string }>>): void {
    this.#store.resolveRoots(resolved)
  }

  /**
   * Where an agent's pages open. The browser service is module state — one
   * driven browser per process — so this is a process-wide answer, which is
   * exactly right: two plugins pointing at two different browsers would be
   * two answers to a question the user asked once.
   */
  setBrowserSettings(settings: BrowserSettings): void {
    setBrowserSettings(settings)
  }

  // ------------------------------------------------------------ plugin lifecycle

  async load(definition: HarnessPlugin, unavailableReason?: string): Promise<PluginInstanceId> {
    const manifest = definition.manifest
    if (this.#plugins.has(manifest.id)) {
      throw new Error(`A plugin with id ${JSON.stringify(manifest.id)} is already loaded.`)
    }

    const instanceId = pluginInstanceId(`${manifest.id}#${++this.#counter}`)
    const permissions = this.#trusted.has(manifest.id)
      ? ALL_PERMISSIONS
      : mergePermissions(manifest.permissions)

    const entry: Loaded = {
      instanceId,
      identity: {
        id: manifest.id,
        name: manifest.name,
        ...(manifest.description ? { description: manifest.description } : {}),
        ...(manifest.version ? { version: manifest.version } : {}),
        source: manifest.source ?? { kind: 'builtin' },
      },
      permissions,
      ...(manifest.configSchema ? { configSchema: manifest.configSchema } : {}),
      config: definition.config ?? {},
      definition,
      fiber: null,
      enabled: unavailableReason === undefined,
      injects: normaliseInject(definition.plugin),
      provides: normaliseProvide(definition.plugin),
      actions: this.#readActions(manifest),
      offers: manifest.offers ?? [],
      ...(unavailableReason !== undefined ? { unavailableReason } : {}),
    }
    this.#plugins.set(manifest.id, entry)

    // Every agent's tool list draws from this store. A built-in that cannot
    // run here stays visible in the plugin roster without registering tools.
    if (entry.enabled) await this.#start(entry)
    this.#store.emit({ type: 'plugin/added', plugin: this.#describe(entry) })
    return instanceId
  }

  /** A built-in's actions are read by the same rule as an installed plugin's: one it cannot read in full gives none. */
  #readActions(manifest: PluginManifest): readonly PluginAction[] {
    const read = readPluginActions(manifest.actions)
    const problem = manifestActionsProblem(manifest) ?? read.problem
    if (problem) this.#logger.warn?.('a plugin declares actions the host cannot read, so it has none', { plugin: manifest.id, problem })
    return read.actions
  }

  async #start(entry: Loaded): Promise<void> {
    entry.loadFailure = null
    // A plugin that names proposed APIs this host may not run is refused
    // before anything of it runs, and listed as failed with the reason. So is
    // a built-in that needs a program or a system this computer does not
    // have; an installed plugin's needs are checked by the host before its
    // process is started, where the host's own PATH is the one looked at.
    const manifest = entry.definition.manifest
    const builtin = !manifest.source || manifest.source.kind === 'builtin'
    entry.refused = (builtin ? requirementsRefusal(manifest.name, manifest.requires) : null) ??
      this.#proposalRefusal(manifest, entry.definition.plugin)
    if (entry.refused) {
      this.#logger.warn?.('plugin not started', { plugin: entry.identity.id, error: entry.refused })
      return
    }

    this.#store.beginRevision(entry.instanceId)

    // Ownership is planted on the plugin's own context before it is loaded, so
    // the first thing `apply()` registers is already attributed correctly.
    // Every child context the plugin creates inherits it.
    const { entry: registered, meta } = this.#runtime.register(
      entry.instanceId,
      entry.permissions,
      entry.definition.manifest.toolsDescription,
      entry.definition.manifest.proposedApi,
      entry.actions.map(action => action.id),
    )
    // The proposed APIs it named are planted beside the owner, the same way.
    let granted: Record<string, unknown>
    try {
      granted = this.#grantProposals(entry, registered)
    } catch (error) {
      entry.refused = `A proposed API it names did not start: ${error instanceof Error ? error.message : String(error)}`
      await this.#disposeProposals(entry)
      this.#runtime.forget(entry.instanceId)
      this.#store.commit(entry.instanceId)
      return
    }
    const scope = this.#root.extend({ ...meta, ...granted })

    try {
      const fiber = scope.plugin(entry.definition.plugin, entry.config as never)
      entry.fiber = fiber
      await Promise.resolve(fiber)
    } catch (error) {
      // Kept for its failure: the fiber does not always hold the error, and
      // "failed to load" alone sends the person hunting for the reason.
      entry.loadFailure = error instanceof Error ? error.message : String(error)
      this.#logger.error?.('plugin failed to load', {
        plugin: entry.identity.id,
        error: String(error),
      })
    }
    this.#store.commit(entry.instanceId)
  }

  async unload(id: string): Promise<void> {
    const entry = this.#plugins.get(id)
    if (!entry) return
    await this.#stop(entry)
    this.#plugins.delete(id)
    this.#store.emit({ type: 'plugin/removed', instanceId: entry.instanceId })
  }

  async #stop(entry: Loaded): Promise<void> {
    const fiber = entry.fiber
    entry.fiber = null
    if (fiber) {
      // Observers must withdraw work before the plugin can yield during disposal.
      this.#store.emit({ type: 'plugin/updated', plugin: this.#describe(entry) })
      try {
        await fiber.dispose()
      } catch (error) {
        this.#logger.warn?.('plugin disposal threw', {
          plugin: entry.identity.id,
          error: String(error),
        })
      }
    }
    await this.#disposeProposals(entry)
    // Cordis withdraws effect-bound registrations on its own; this catches
    // anything a plugin registered outside an effect.
    this.#store.removeOwner(entry.instanceId)
    this.#runtime.forget(entry.instanceId)
  }

  // ------------------------------------------------------------ proposed APIs

  /** The reconsideration under way, which the next one waits for. */
  #reconsidering: Promise<void> | null = null

  /**
   * Asks again, for every plugin that names proposed APIs, whether it may
   * run: called when the answer `proposedApiAllowed` gives has changed. One
   * that now may is started, one that no longer may is stopped, and each is
   * listed as it now stands. Plugins that name none are not touched.
   *
   * One runs at a time, each looking at the plugins as the one before left
   * them, so two overlapping asks never start the same plugin twice.
   */
  async reconsiderProposedApis(): Promise<void> {
    const previous = this.#reconsidering
    let release!: () => void
    const settled = new Promise<void>(resolve => { release = resolve })
    this.#reconsidering = settled
    try {
      if (previous) await previous
      await this.#reconsiderProposedApis()
    } finally {
      release()
      if (this.#reconsidering === settled) this.#reconsidering = null
    }
  }

  async #reconsiderProposedApis(): Promise<void> {
    const changed = [...this.#plugins.values()].filter(entry => entry.enabled && entry.definition.manifest.proposedApi?.length &&
      (this.#proposalRefusal(entry.definition.manifest, entry.definition.plugin) === null) === Boolean(entry.refused))
    // Fence all providers before waiting for any one plugin's disposal.
    await Promise.all(changed.map(entry => this.#stop(entry)))
    for (const entry of changed) {
      // Turned off or removed while it stopped: left as that left it.
      if (this.#plugins.get(entry.identity.id) !== entry || !entry.enabled) continue
      await this.#start(entry)
      this.#store.emit({ type: 'plugin/updated', plugin: this.#describe(entry) })
    }
  }

  /** Why a plugin may not run for the proposed APIs it names, or null. */
  #proposalRefusal(manifest: PluginManifest, plugin: unknown): string | null {
    // A proposed API is on `ctx` from the start, not a service Cordis can
    // wait for: one listed in `inject` would leave the plugin pending for good.
    const injected = normaliseInject(plugin).filter((name) => proposal(name) !== undefined)
    if (injected.length) return injectedProposalSentence(manifest.name, injected)
    const named = manifest.proposedApi ?? []
    if (named.length === 0) return null
    // Checked here too: a built-in's manifest is never parsed from a file.
    const problem = proposedApiProblem(named)
    if (problem) return problem
    return this.#proposedApiAllowed() ? null : proposalsRefusedSentence(manifest.name, named)
  }

  /** Each named proposal's service for this start of the plugin, by member name. */
  #grantProposals(entry: Loaded, registered: RegisteredPlugin): Record<string, unknown> {
    const disposers: (() => void | Promise<void>)[] = []
    entry.proposalDisposers = disposers
    const granted: Record<string, unknown> = {}
    for (const name of entry.definition.manifest.proposedApi ?? []) {
      const offered = proposal(name)
      if (!offered) throw new Error(`${name} is not offered.`)
      granted[name] = offered.create({
        pluginId: entry.identity.id,
        instanceId: entry.instanceId,
        permissions: entry.permissions,
        gate: registered.gate,
        onDispose: (dispose) => { disposers.push(dispose) },
        runtime: this.#runtime,
        registered,
        ...(entry.configSchema ? { configSchema: entry.configSchema } : {}),
      })
    }
    return granted
  }

  async #disposeProposals(entry: Loaded): Promise<void> {
    for (const dispose of (entry.proposalDisposers ?? []).splice(0).reverse()) {
      try {
        await dispose()
      } catch (error) {
        this.#logger.warn?.('proposed API disposal threw', { plugin: entry.identity.id, error: String(error) })
      }
    }
  }

  /** Disabling stops the fiber but keeps the plugin listed, so it can come back. */
  async setEnabled(id: string, enabled: boolean): Promise<void> {
    const entry = this.#plugins.get(id)
    if (!entry || entry.unavailableReason !== undefined || entry.enabled === enabled) return
    entry.enabled = enabled
    if (enabled) await this.#start(entry)
    else await this.#stop(entry)
    this.#store.emit({ type: 'plugin/updated', plugin: this.#describe(entry) })
  }

  /** Reloads with new config. The contribution set swaps as one revision. */
  async reconfigure(id: string, config: Readonly<Record<string, unknown>>): Promise<void> {
    const entry = this.#plugins.get(id)
    if (!entry) return
    entry.config = config
    if (!entry.enabled) return
    await this.#stop(entry)
    await this.#start(entry)
    this.#store.emit({ type: 'plugin/updated', plugin: this.#describe(entry) })
  }

  async dispose(): Promise<void> {
    for (const entry of [...this.#plugins.values()]) await this.#stop(entry)
    this.#plugins.clear()
    /* Then the host's own services, newest first. Stopping only the plugins
       left every effect a service registered on its own scope running past
       the quit, the browser's shutdown among them: the one that ends the CDP
       connection and removes a profile that was never meant to be kept. */
    for (const fiber of this.#services.splice(0).reverse()) {
      try {
        await fiber.dispose()
      } catch (error) {
        this.#logger.warn?.('service disposal threw', { error: String(error) })
      }
    }
  }

  // ------------------------------------------------------- CapabilityRegistry

  list<K extends ContributionKind>(
    kind: K,
    query: ScopeQuery = {},
  ): readonly Extract<CapabilityContribution, { kind: K }>[] {
    return this.#store.list(kind, query)
  }

  plugins(): readonly PluginInstance[] {
    return [...this.#plugins.values()].map((entry) => this.#describe(entry))
  }

  #pictures?: PictureEngine
  setPictureEngine(engine: PictureEngine): void { this.#pictures = engine }

  #serverEngine: ServerEngine = async () => { throw new Error('Development servers need a running host.') }

  setServerEngine(engine: ServerEngine): void { this.#serverEngine = engine }

  // ------------------------------------------------------------ plugin jobs

  readonly #jobs = new JobWiring()

  /** The host's record of jobs and artifacts. Until it is set, `ctx.jobs` and `ctx.artifacts` refuse. */
  setPluginWork(work: PluginWork | null): void { this.#jobs.work = work }

  readonly #notes: { notes: PluginNotes | null } = { notes: null }

  /** What a plugin's `ctx.notify` becomes. Until it is set, `ctx.notify` refuses. */
  setPluginNotes(notes: PluginNotes | null): void { this.#notes.notes = notes }

  readonly #calls: { engine: PluginCallEngine | null } = { engine: null }

  /** What a plugin's `ctx.plugins` asks. Until it is set, `ctx.plugins.call` refuses. */
  setPluginCalls(engine: PluginCallEngine | null): void { this.#calls.engine = engine }

  /** True when a plugin loaded here defines the kind: the host asks before it runs a job here. */
  definesJob(plugin: string, kind: string): boolean {
    return this.#jobs.kinds.has(JobWiring.key(plugin, kind))
  }

  /**
   * Runs a job's code, for a job the host started. It runs where the plugin's
   * tool calls run — the checkout the host admits for the job's scope — as
   * the person or the agent that started it, and only until its signal.
   */
  async runJob(request: JobRunRequest, signal: AbortSignal): Promise<unknown> {
    // A command's job keeps the folder the host recorded for it, which whoever asked for the run has just compared.
    const folder = keepsFolder(request) ? request.scope.workspaceRoot ?? null : undefined
    const placed = folder === undefined ? await this.#shellScope(request.scope) : request.scope
    sameJobProject(request.scope, placed)
    const actor = request.startedBy === 'agent' ? 'agent' : request.startedBy === 'person' ? 'human' : 'plugin'
    const { enterCheckout: _mode, ...scope } = placed
    return this.#jobs.run({ ...request, scope: folder === undefined ? Object.freeze(scope) : request.scope }, signal, async (root, body) => {
      const run = () => asActor(actor, () => body(this.#runtime.noPlace === undefined ? this.#runtime.workspace.root ?? undefined : undefined))
      return folder === undefined ? this.#runtime.withPlace(placed, run) : this.#runtime.withFolder(folder, () => inShellWorkspace(root, run))
    })
  }

  #shellWorkspaceResolver: (scope: ScopeQuery) => Promise<WorkspaceAdmission | undefined> = async (scope) => admissionOf(scope)

  /** Host-only admission, applied before any plugin sees the invocation scope. */
  setShellWorkspaceResolver(resolve: (scope: ScopeQuery) => Promise<WorkspaceAdmission | undefined>): void {
    this.#shellWorkspaceResolver = resolve
  }

  /** A call's scope with its place in it, for `withPlace`. A plugin is handed `pluginScope` of it. */
  async #shellScope(scope: ScopeQuery, verified?: WorkspaceAdmission): Promise<ScopeQuery> {
    return Object.freeze(admittedScope(scope, verified ?? await this.#shellWorkspaceResolver(scope)))
  }

  #browserResolver: (scope: ScopeQuery) => string | undefined = () => 'default'
  readonly #invocations = new Map<string, number>()

  setBrowserResolver(resolve: (scope: ScopeQuery) => string | undefined): void {
    this.#browserResolver = resolve
  }

  /** Tool invocations served per plugin instance: the isolation accounting. */
  invocationCounts(): Readonly<Record<string, number>> {
    return Object.fromEntries(this.#invocations)
  }

  async invokeTool(
    id: ContributionId,
    args: unknown,
    scope: ScopeQuery,
    inherited?: BrowserIdentity | null,
  ): Promise<ToolResult> {
    const reviewedCheckout = toolWorkspaceFor(scope)
    const checkout = reviewedCheckout ?? await admitToolWorkspace(scope, this.#shellWorkspaceResolver)
    const placed = checkout.scope
    scope = pluginScope(placed)
    const entry = this.#store.get(id)
    if (!entry?.executor) {
      return { ok: false, error: `No tool is registered with id ${String(id)}` }
    }
    /* `list` has always applied the contribution's scope; invoking one by id
       did not, so a tool scoped to one conversation or workspace answered for
       whoever held the id. Nothing offers it out of scope now, and this is the
       half that does not depend on the caller having asked the right question. */
    if (!scopeApplies(entry.contribution.scope, scope)) {
      return { ok: false, error: 'That tool is not available in this scope.' }
    }
    const owner = String(entry.contribution.owner)
    // A step that waits for a person is decided before the plugin sees it:
    // with the say its parent sent, in a plugin's own process, or by the
    // host's port here. No yes, no call (`consent.ts`).
    let consent: { readonly token: string; readonly grant: ConsentGrant } | undefined
    if (entry.contribution.kind === 'tool' && toolIsGated(entry.contribution)) {
      const decided = await this.#decideToolConsent(owner, entry.contribution, id, args, placed, checkout.recheck)
      if ('error' in decided) return { ok: false, error: decided.error }
      consent = decided
    }
    if ((reviewedCheckout || consent) && !await checkout.recheck()) return { ok: false, error: TOOL_CHECKOUT_CHANGED }
    if (toolCallSignal()?.aborted || this.#store.get(id) !== entry) return { ok: false, error: CONSENT_WITHDRAWN }
    let redact: ((text: string) => string) | undefined
    this.#invocations.set(owner, (this.#invocations.get(owner) ?? 0) + 1)
    try {
      // Tools are what agents call — nothing else reaches this method — so the
      // cause travels with the call and `ctx.editor` can refuse a write that
      // is really an agent's. See `provenance.ts` and the editor-plane decision.
      const profile = inherited === undefined ? this.#browserResolver(scope) : inherited?.profile
      // The conversation is the host's word, from the call's own scope: the
      // site gate asks the person on that conversation's behalf.
      const caller = scope.runtime !== undefined && scope.sessionId !== undefined
        ? { caller: { runtime: String(scope.runtime), sessionId: String(scope.sessionId) } }
        : {}
      const identity = inherited ?? (profile ? { invocation: randomUUID(), profile, ...caller } : null)
      // Every workspace capability follows the calling conversation's checkout, exactly as context resolution does
      // below: `ctx.fs` paths and their boundary, `ctx.workspace` (whose branch is unknown for any checkout but the
      // open one) and `ctx.shell`. With several Teams open, a relative read resolved against the open folder read
      // another Team's files.
      const consentOwner = () => this.#store.get(id) === entry ? this.#consentOwner(owner) : undefined
      // A call that has no folder runs too: whatever of these it asks for answers with why there is none.
      const execute = () => this.#runtime.withPlace(placed, () =>
        asActor('agent', () => inForgeInvocation(owner, scope, () => withIosScope(placed, () =>
          withConsentCall(owner, scope, consentOwner, () => withConsentToken(consent?.token, () => entry.executor!(args, scope)))))))
      // Mask the final serialization, including nested steps, protocol JSON and
      // thrown errors, before either the logger or an adapter receives text.
      if (identity && owner.startsWith('browser#')) redact = browserAccess()?.redactor?.(identity)
      const ran = identity ? await runBrowserInvocation(identity, execute) : await execute()
      const result = consent ? withConsentNote(ran, consentResultNote(consent.grant)) : ran
      if (!redact) return result
      if (!result.ok) return { ok: false, error: redact(result.error) }
      return { ok: true, content: result.content.map(part => part.type === 'text' ? { ...part, text: redact!(part.text) } : part) }
    } catch (error) {
      if (redact) return { ok: false, error: redact(failureText(error)) }
      if (error instanceof PermissionDenied || saysNoPlace(placed, error)) {
        return { ok: false, error: failureText(error) }
      }
      this.#logger.warn?.('plugin tool threw', { id: String(id), error: failureText(error) })
      return { ok: false, error: failureText(error) }
    }
  }

  /**
   * Runs matching hooks in priority order. A deny ends the check; otherwise
   * the asking registrations are returned together. A hook works where the
   * call it is about does: in the checkout the host admits for its scope.
   */
  async runHooks(invocation: HookInvocation): Promise<HookCheck> {
    const matching = this.#store
      .list('hook', invocation.scope)
      .filter((hook) => hook.event === invocation.event)
      .filter((hook) => !hook.match || (invocation.toolName && hook.match.includes(invocation.toolName)))
      .sort((a, b) => a.priority - b.priority)

    const asks: HookAsk[] = []
    for (const hook of matching) {
      const verdict = await this.#invokeHook(hook, invocation)
      if (verdict.decision === 'deny') return verdict
      if (verdict.decision === 'ask') asks.push({ hook, reason: verdict.reason })
    }
    const [first] = asks
    return first ? { decision: 'ask', ...first, ...(asks.length > 1 ? { asks } : {}) } : { decision: 'allow' }
  }

  /**
   * One hook, by id. A plugin host that runs one plugin per process cannot
   * order hooks across plugins itself, so the host orders them and asks each
   * process for one verdict at a time.
   */
  async runHook(id: ContributionId, invocation: HookInvocation, onFailure?: (detail: string) => void): Promise<HookVerdict> {
    const hook = this.#store.list('hook', invocation.scope).find((entry) => entry.id === id)
    return hook ? this.#invokeHook(hook, invocation, onFailure) : { decision: 'allow' }
  }

  async #invokeHook(hook: HookContribution, invocation: HookInvocation, onFailure?: (detail: string) => void): Promise<HookVerdict> {
    const handler = this.#store.get(hook.id)?.hook
    if (!handler) return { decision: 'allow' }
    // The call's own look at its checkout serves its hooks too; without one the host is asked here, and its refusal is the check's.
    const placed = toolWorkspaceFor(invocation.scope)?.scope ?? await this.#shellScope(invocation.scope ?? {})
    const timeout = new CallbackTimeout(`timed out after ${hook.timeoutMs}ms`)
    try {
      const started = performance.now()
      const result = this.#runtime.withPlace(placed, () =>
        handler({ ...invocation, scope: pluginScope(placed), arguments: copyToolArguments(invocation.arguments) }))
      const remaining = hook.timeoutMs - (performance.now() - started)
      // After synchronous preparation spends the budget, an already settled
      // result gets the first microtask. A pending result gets no extra time.
      const expired = Symbol()
      const verdict = remaining <= 0
        ? await Promise.race([Promise.resolve(result), Promise.resolve<typeof expired>(expired)])
        : await withTimeout(result, remaining, timeout)
      if (verdict === expired) throw timeout
      if (!verdict || verdict.decision === 'allow') return { decision: 'allow' }
      return verdict.decision === 'deny'
        ? { decision: 'deny', reason: verdict.reason }
        : { decision: 'ask', reason: verdict.reason }
    } catch (error) {
      const timedOut = error === timeout
      const message = failureText(error)
      const plugin = [...this.#plugins.values()].find((entry) => entry.instanceId === hook.owner)?.identity.id ?? hook.owner
      this.#logger.warn?.(timedOut ? 'plugin hook timed out' : 'plugin hook failed', {
        plugin, hook: hook.id, event: hook.event, error: message,
      })
      if (!timedOut) onFailure?.(message)
      // Callers ignore postToolUse verdicts, and preTurn and postTurn have no
      // production callers today. Only preToolUse decides whether a tool runs.
      if (!timedOut && hook.event === 'preToolUse') {
        // A guard that could not look for want of a folder says so: the person can do something about that.
        return { decision: 'deny', reason: `${hookFailureReason(plugin, hook.event)}${saysNoPlace(placed, error) ? ` ${placed.noPlace}` : ''}` }
      }
      return { decision: 'allow' }
    }
  }

  async resolveContext(query: ScopeQuery): Promise<readonly { label: string; text: string }[]> {
    const placed = await this.#shellScope(query), scope = pluginScope(placed)
    const out: { label: string; text: string }[] = []
    for (const contribution of this.#store.list('context', scope)) {
      // A chip is attached on purpose; it does not ride every turn.
      if (contribution.chip) continue
      const resolver = this.#store.get(contribution.id)?.resolver
      if (!resolver) continue
      try {
        // Scope every workspace capability to the host-admitted checkout, never the caller's hint.
        const text = await inForgeInvocation(String(contribution.owner), scope, () => withTimeout(this.#runtime.withPlace(placed, async () =>
          await resolver(Object.freeze({ ...scope }))), 5_000))
        if (typeof text === 'string' && text.trim().length > 0) {
          out.push({ label: contribution.label, text })
        }
      } catch (error) {
        // A chat without a folder has nothing to say of one with each message.
        if (!saysNoPlace(placed, error)) this.#logger.warn?.('context provider failed', {
          label: contribution.label,
          error: String(error),
        })
      }
    }
    return out
  }

  /** One context provider, resolved because the user attached its chip. */
  async resolveOne(
    id: ContributionId,
    ref: string | undefined,
    scope: ScopeQuery,
  ): Promise<{ label: string; text: string; image?: ContextImage } | null> {
    const placed = await this.#shellScope(scope)
    scope = pluginScope(placed)
    const entry = this.#store.get(id)
    if (!entry || entry.contribution.kind !== 'context' || !entry.resolver) return null
    /* `list` has always applied the contribution's scope; resolving one by id
       did not, so a chip scoped to one conversation answered for whoever asked.
       Nothing offers it out of scope now, and this is the half that does not
       depend on the caller having asked the right question. */
    if (!scopeApplies(entry.contribution.scope, scope)) return null
    const value = await inForgeInvocation(String(entry.contribution.owner), scope, () => withTimeout(this.#runtime.withPlace(placed, async () =>
      await entry.resolver!(scope, ref)), 30_000))
    if (typeof value === 'string') return { label: entry.contribution.label, text: value }
    return {
      label: entry.contribution.label,
      text: value?.text ?? '',
      ...(value?.image ? { image: value.image } : {}),
    }
  }

  async suggest(id: ContributionId, query: string, scope: ScopeQuery, verified?: WorkspaceAdmission): Promise<readonly ContextSuggestion[] | null> {
    const placed = await this.#shellScope(scope, verified)
    scope = pluginScope(placed)
    const entry = this.#store.get(id)
    if (entry?.contribution.kind !== 'context' || !entry.contribution.chip?.suggests || !entry.suggest ||
        !scopeApplies(entry.contribution.scope, scope)) return null
    const { suggest } = entry
    const rows = await inForgeInvocation(String(entry.contribution.owner), scope, () => withTimeout(
      this.#runtime.withPlace(placed, async () => await suggest(scope, query)),
      10_000,
    ))
    return this.#store.get(id) === entry ? rows : null
  }

  /** Runs the command called `name`; with `owner`, a plugin's instance id, only that plugin's. */
  async runCommand(
    name: string,
    argument: string,
    scope: ScopeQuery,
    owner?: string,
    expected?: { readonly id: string },
    /** The folder the command runs in, for as long as it runs. Left out: the conversation's own, or, in none, the one that is open now. */
    given?: string | null,
  ): Promise<boolean> {
    const open = this.#runtime.openFolder
    const found = this.#store.list('command', scope).find((entry) => entry.name === name && (owner === undefined || String(entry.owner) === owner))
    if (!found || (expected && found.id !== expected.id) || toolCallSignal()?.aborted) return false
    const handler = this.#store.get(found.id)?.command
    if (!handler) return false
    // The conversation's own place, or none and why: from the parent, in a plugin's own process and where it chose the folder.
    const placed = scope.noPlace !== undefined ? scope : given === undefined && scope.sessionId !== undefined ? await this.#shellScope(scope) : undefined
    const none = placed?.noPlace !== undefined, folder = none ? null : given !== undefined ? given : placed?.workspaceRoot ?? open
    scope = pluginScope(scope)
    // The look at the conversation's folder takes a moment, in which the plugin can go.
    if (this.#store.get(found.id)?.command !== handler || toolCallSignal()?.aborted) return false
    try {
      // A command is a person: they typed it, or pressed a control that names
      // it. An agent's slash commands go to the agent, never here.
      const run = () => asActor('human', () => inForgeInvocation(String(found.owner), scope, () => handler(argument, scope), folder))
      await (none ? this.#runtime.withPlace(placed, run) : this.#runtime.withFolder(folder, run))
    } catch (error) {
      // A command that exists and fails is not "unhandled" — it failed, and
      // the person who typed it deserves the reason, named.
      throw new Error(
        `/${name} failed: ${failureText(error)}`,
      )
    }
    return true
  }

  subscribe(listener: (event: ExtensionEvent) => void): () => void {
    return this.#store.subscribe(listener)
  }

  // ------------------------------------------------------------- installation

  /**
   * Reads a manifest so the user can see what a plugin asks for.
   *
   * Nothing from the plugin is imported: the manifest is data, and the decision
   * to run its code comes after this, not before it.
   */
  /** `packageDigest`: the package must have it (an install from the index, which the host resolves before it gets here). */
  async inspectPlugin(specifier: string, expect: { readonly packageDigest?: string; readonly gitCommit?: string; readonly index?: string | null } = {}): Promise<{
    id: string
    name: string
    description?: string
    version?: string
    source: PluginSource
    permissions: readonly string[]
    alreadyInstalled: boolean
    manifestDigest: string
    requires?: PluginRequirements
    packageDigest?: string
    update?: PluginUpdateReview
    baselineDigest?: string
    proposedApi?: readonly string[]
    actions?: readonly PluginAction[]
    stepsUnread?: true
    secrets?: readonly { name: string; label: string; kind: string }[]
    calls?: readonly string[]
    offers?: readonly string[]
  }> {
    const pkg = await inspect(specifier, expect)
    try {
      const manifest = pkg.manifest
      // A plugin with this id already installed: the dialog shows only what this package changes in its grants.
      const installed = await readInstalledForReview(manifest.id)
      const bytes = installed?.manifest ? await readFile(join(pkg.directory, MANIFEST_FILENAME)) : null
      const permissions = mergePermissions(manifest.permissions)
      return {
        id: manifest.id,
        name: manifest.name,
        ...(manifest.description ? { description: manifest.description } : {}),
        ...(manifest.version ? { version: manifest.version } : {}),
        source: manifest.source ?? { kind: 'local', path: pkg.directory },
        permissions: describePermissions(permissions),
        alreadyInstalled: this.#plugins.has(manifest.id),
        manifestDigest: pkg.manifestDigest,
        ...(manifest.requires ? { requires: manifest.requires } : {}),
        ...(pkg.packageDigest ? { packageDigest: pkg.packageDigest } : {}),
        ...(installed && bytes ? { update: updateReview(installed, { manifest, bytes }) } : {}),
        // What the review compared with, so the host can keep it only while that is the manifest agreed to.
        ...(installed?.bytes ? { baselineDigest: digestOf(installed.bytes) } : {}),
        // The review says so before it is agreed to: the plugin starts only where they are allowed.
        ...(manifest.proposedApi?.length ? { proposedApi: [...manifest.proposedApi] } : {}),
        // The steps, as the host will hold them, so it can say how each would start before the plugin is agreed to.
        ...(manifest.actions?.length ? { actions: readPluginActions(manifest.actions).actions } : {}),
        // A list it cannot read gives the plugin none, which is not the same as declaring none.
        ...(manifestActionsProblem(manifest) ? { stepsUnread: true as const } : {}),
        // So the host can say which secrets kept for this id it would sign with.
        ...(permissions.secrets.length ? { secrets: permissions.secrets.map(({ name, label, kind }) => ({ name, label, kind })) } : {}),
        // So the host can say which plugins those are, what they reach, and which of them would call this one.
        ...(permissions.calls?.length ? { calls: permissions.calls } : {}),
        ...(manifest.offers?.length ? { offers: manifest.offers } : {}),
      }
    } finally {
      // Read for the dialog and no longer needed: the install that follows fetches it again and is held to what was shown.
      if (pkg.fetched) await rm(pkg.directory, { recursive: true, force: true })
    }
  }

  /**
   * Installs and loads in one step; the consent decision happened already,
   * over the manifest whose digest is `manifestDigest`, and a package whose
   * manifest is no longer that one is refused, and so is a package whose
   * digest is not `packageDigest`, when it is given.
   */
  async installPlugin(specifier: string, manifestDigest: string, options: { readonly packageDigest?: string; readonly gitCommit?: string } = {}): Promise<string> {
    const installed = await install(specifier, manifestDigest, options)
    // Replacing an existing plugin means unloading the old one first, or two
    // revisions of the same id would both be live.
    if (this.#plugins.has(installed.id)) await this.unload(installed.id)
    const definition = await loadInstalled(installed.directory)
    await this.load(definition)
    return installed.id
  }

  async uninstallPlugin(pluginId: string): Promise<PluginUninstalled> {
    await this.unload(pluginId)
    await uninstall(pluginId)
    return {}
  }

  /**
   * Loads exactly one installed plugin, the one this process was started for.
   * A directory whose manifest names another id is refused: the host chose
   * the plugin, and the directory does not get to change its mind.
   */
  async loadInstalledPlugin(
    directory: string,
    expectedId: string,
    permissions?: PluginPermissions,
    config?: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    // A repeated load should leave the running instance in place.
    if (this.#plugins.has(expectedId)) return
    const definition = await loadInstalled(directory)
    if (definition.manifest.id !== expectedId) {
      throw new Error(`${directory} holds ${JSON.stringify(definition.manifest.id)}, not ${JSON.stringify(expectedId)}.`)
    }
    // When the host says what the plugin may do, that is what it may do: the
    // host checked those permissions against what the person agreed to, and
    // the manifest on disk may have changed since.
    await this.load({
      ...definition,
      ...(permissions ? { manifest: { ...definition.manifest, permissions } } : {}),
      ...(config === undefined ? {} : { config }),
    })
  }

  /** Loads everything already installed. Called once at startup. */
  async loadInstalledPlugins(): Promise<void> {
    for (const entry of await listInstalled()) {
      if (this.#plugins.has(entry.id)) continue
      if (entry.problem) {
        this.#logger.error?.('installed plugin failed to load', { plugin: entry.id, error: entry.problem })
        continue
      }
      try {
        await this.load(await loadInstalled(entry.directory))
      } catch (error) {
        // One broken plugin must not stop the others from loading.
        this.#logger.error?.('installed plugin failed to load', {
          plugin: entry.id,
          error: String(error),
        })
      }
    }
  }

  // ------------------------------------------------------------------ private

  /** The plugin an instance id names, as `ctx.consent` and the gate need it: its id, its name and its actions. */
  #consentOwner(owner: string): ConsentOwner | undefined {
    const entry = [...this.#plugins.values()].find((loaded) => String(loaded.instanceId) === owner)
    return entry?.enabled ? { plugin: entry.identity.id, pluginName: entry.identity.name, actions: entry.actions } : undefined
  }

  /**
   * One gated call's decision and the token for it. In a plugin's own
   * process the parent decided and sent its say with the frame; here, where
   * there is no parent, the host's port decides. Either way the token is this
   * process's own, issued for this contribution and spent by its executor.
   */
  async #decideToolConsent(
    owner: string,
    tool: Extract<CapabilityContribution, { kind: 'tool' }>,
    id: ContributionId,
    args: unknown,
    scope: ScopeQuery,
    recheck: () => Promise<boolean>,
  ): Promise<{ readonly token: string; readonly grant: ConsentGrant } | { readonly error: string }> {
    const upstream = takeUpstreamConsent()
    let decided: Omit<ConsentGrant, 'owner' | 'target'>
    if (upstream) {
      decided = upstream
    } else {
      const known = this.#consentOwner(owner)
      if (!known) return { error: 'Refused: the plugin that owns this step is not loaded.' }
      const signal = toolCallSignal(), waiting = toolCallWaiting()
      const question = toolConsentQuestion({ ...known, tool, args, scope, now: Date.now(), ...(signal ? { signal } : {}), ...(waiting ? { waiting } : {}) })
      if ('refused' in question) return { error: question.refused }
      const answer = await decideConsent({ ...question, recheck })
      if (answer.answer === 'no') return { error: answer.reason ?? 'Refused.' }
      // A yes that came after its call was gone runs nothing: nobody is waiting for the step.
      if (signal?.aborted) return { error: CONSENT_WITHDRAWN }
      decided = { answer: answer.answer, mode: answer.mode, action: question.action?.id ?? null, sentence: question.sentence, details: question.details }
    }
    const grant: ConsentGrant = { ...decided, owner, target: String(id), scope }
    return { token: consentLedger.issue(grant), grant }
  }

  #describe(entry: Loaded): PluginInstance {
    return {
      instanceId: entry.instanceId,
      identity: entry.identity,
      state: this.#stateOf(entry),
      revision: this.#store.revisionOf(entry.instanceId),
      permissions: entry.permissions,
      injects: entry.injects,
      provides: entry.provides,
      contributions: this.#store.forOwner(entry.instanceId),
      enabled: entry.enabled,
      ...(entry.configSchema ? { configSchema: entry.configSchema } : {}),
      config: entry.config,
      ...(entry.actions.length ? { actions: entry.actions } : {}),
      ...(entry.offers.length ? { offers: entry.offers } : {}),
    }
  }

  #stateOf(entry: Loaded): PluginState {
    if (entry.unavailableReason !== undefined) return { type: 'unavailable', reason: entry.unavailableReason }
    if (!entry.enabled) return { type: 'disposed' }
    if (entry.refused) return { type: 'failed', message: entry.refused }
    const fiber = entry.fiber
    if (!fiber) return { type: 'disposed' }
    switch (fiber.state) {
      case FIBER.PENDING:
        // Cordis holds a fiber pending until every injected service exists;
        // naming them is the difference between "broken" and "waiting".
        return { type: 'pending', waitingFor: missingInjects(entry, fiber) }
      case FIBER.LOADING:
        return { type: 'loading' }
      case FIBER.ACTIVE:
        return { type: 'active' }
      case FIBER.FAILED:
        return { type: 'failed', message: String(fiber.error ?? (entry.loadFailure ? `It failed to load: ${entry.loadFailure}` : 'plugin failed to load')) }
      case FIBER.UNLOADING:
        return { type: 'unloading' }
      default:
        return { type: 'disposed' }
    }
  }
}

const missingInjects = (entry: Loaded, fiber: { ctx?: Context }): string[] => {
  const ctx = fiber.ctx
  if (!ctx) return entry.injects
  return entry.injects.filter((name) => {
    try {
      return ctx.get(name) === undefined
    } catch {
      return true
    }
  })
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const normaliseInject = (plugin: any): string[] => {
  const inject = plugin?.inject
  if (!inject) return []
  if (Array.isArray(inject)) return inject.map(String)
  return Object.keys(inject)
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const normaliseProvide = (plugin: any): string[] => {
  const provide = plugin?.provide
  if (!provide) return []
  return Array.isArray(provide) ? provide.map(String) : [String(provide)]
}

/**
 * What went wrong, as one line. Cordis runs every listener of an event and
 * throws their failures together as one `AggregateError`, whose own message
 * names only the event; each listener's reason follows it here, so the agent
 * and the log still read why.
 */
export function failureText(error: unknown): string {
  try {
    if (error instanceof AggregateError && error.errors.length > 0) {
      return `${error.message}: ${error.errors.map(failureText).join('; ')}`
    }
    return String(error instanceof Error ? error.message : error)
  } catch {
    return 'The error could not be read.'
  }
}

/** The tool result names the check. The exception belongs in the logs. */
export const hookFailureReason = (plugin: string, event: HookEvent): string =>
  `The ${plugin} plugin’s ${event} hook could not run, so this tool call was stopped.`

class CallbackTimeout extends Error {}

/** Whether what went wrong is that the call has no folder: also where a plugin's own process heard so from its parent, as words. */
const saysNoPlace = ({ noPlace }: ScopeQuery, error: unknown): boolean => noPlace !== undefined && failureText(error).includes(noPlace)

/**
 * Bound a callback the host does not own.
 *
 * The timer is deliberately *not* unref'd. An unref'd timer cannot fire once
 * the thing it is racing is the only work left: the event loop drains, the
 * timeout never arrives, and the promise stays pending forever — precisely the
 * hang this exists to prevent. Clearing it when the race settles is what keeps
 * a resolved call from holding the process open instead.
 */
const withTimeout = <T>(promise: Promise<T> | T, ms: number, timeout?: CallbackTimeout): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    Promise.resolve(promise),
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(timeout ?? new CallbackTimeout(`timed out after ${ms}ms`)), ms)
    }),
  ]).finally(() => clearTimeout(timer))
}
