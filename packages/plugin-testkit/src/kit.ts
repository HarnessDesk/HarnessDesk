import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, isAbsolute, join, resolve } from 'node:path'

import {
  ArtifactStore,
  ExtensionKernel,
  JobBoard,
  PluginStore,
  PluginWorkHost,
  setConsentPort,
  setHttpTransport,
  setPluginSecretVault,
  setPluginStore,
  type ConsentAnswer,
  type ConsentQuestion,
  type ConsentSpend,
} from '@harnessdesk/cordis-host'
import { SupervisedExtensionHost } from '@harnessdesk/extension-host'
import type { ArtifactFacts, PluginJob, PluginState, ToolResult, UiContribution } from '@harnessdesk/protocol'

import { KitAgent, ScriptedAgents, callThroughHooks, resultText, type AskRecord, type AskScript, type ToolPath } from './agents.js'
import { Checkout, GIT_ENVIRONMENT, type CheckoutSpec } from './checkout.js'
import { Commands, type Pressed, type PressOptions } from './commands.js'
import { Pages, type KitPage } from './page.js'
import { Programs, type ProgramCall, type ProgramScript } from './programs.js'
import { Secrets, type SecretEntry } from './secrets.js'
import { Services, type ServiceRequest, type ServiceScript } from './services.js'

/** How a step that waits for a person is answered: always the same, or from the question. */
export type ConsentScript =
  | 'yes'
  | 'no'
  | 'observe'
  | ((question: ConsentQuestion) => 'yes' | 'no' | 'observe' | ConsentAnswer | Promise<'yes' | 'no' | 'observe' | ConsentAnswer>)

export interface KitOptions {
  /** The scratch checkout the plugin's calls run in. An empty one on `main` when left out. */
  readonly checkout?: CheckoutSpec
  /** Programs the plugin's `ctx.shell` finds before the machine's own, scripted by the test. */
  readonly programs?: Readonly<Record<string, ProgramScript>>
  /**
   * The services the plugin's requests reach, by host, scripted by the test.
   * A request to any other is refused, except to this machine.
   */
  readonly services?: Readonly<Record<string, ServiceScript>>
  /** What answers the plugin's `ctx.agents.ask`. Left out, every ask is refused. */
  readonly agents?: AskScript
  /** How steps that wait for a person are answered. Left out, each is refused. */
  readonly consent?: ConsentScript
  /** The host's deadline for one call into the plugin's process. */
  readonly invokeTimeoutMs?: number
  /** Whether the proposed APIs a plugin names in `proposedApi` are allowed. On by default. */
  readonly proposedApi?: boolean
  /** Keep the scratch folder after `dispose`, to look at it. */
  readonly keep?: boolean
}

/** A plugin the kit installed and started. */
export interface LoadedPlugin {
  readonly id: string
  readonly state: PluginState
  /** Whether its process runs under the runtime's permission model (Node 26 and later). */
  readonly confined: boolean
}

/** The steps that waited for a person, and the answers the test gave. */
export interface KitConsent {
  /** Every question the host put, in order. */
  readonly asked: readonly ConsentQuestion[]
  /** Every yes a plugin spent with `ctx.consent.use`, in order. */
  readonly spent: readonly ConsentSpend[]
  /** Answers from now on with this. */
  answer(script: ConsentScript): void
}

const REFUSED_BY_DEFAULT = 'Refused: the test gave no answer for steps that wait for a person.'

const answerOf = async (script: ConsentScript | undefined, question: ConsentQuestion): Promise<ConsentAnswer> => {
  if (script === undefined) return { answer: 'no', mode: 'ask', reason: REFUSED_BY_DEFAULT }
  const said = typeof script === 'function' ? await script(question) : script
  if (said === 'yes') return { answer: 'yes', mode: 'ask' }
  if (said === 'observe') return { answer: 'observe', mode: 'observe' }
  if (said === 'no') return { answer: 'no', mode: 'ask', reason: `Refused by the person: ${question.sentence}. It was not done.` }
  return said
}

/** Takes back what a kit puts in place of the desk, for the whole process. */
const release = (): void => {
  setConsentPort(null)
  setPluginStore(null)
  setPluginSecretVault(null)
  setHttpTransport(null)
}

// The kit that holds this process's consent port, or `starting` while one is
// being made: the slot is taken before the first await, so two kits started at
// once cannot both pass the check and share one port.
let running: Kit | 'starting' | null = null

/**
 * A plugin under test, in the host it ships into.
 *
 * The kit starts the real plugin host with no built-in plugins: each plugin
 * loaded runs in a process of its own, confined where the runtime can confine
 * it, behind the permission gate its manifest declares. It installs the plugin
 * through the real installer, gives it a real Git checkout in a scratch folder
 * as its workspace, scripts the programs, services and agents it talks to,
 * answers for the person when a step waits for one, and drives its panel and
 * its own page. A refusal reaches the test the way it reaches an agent: as
 * the tool's answer.
 *
 * The consent port, the secret store and what answers requests are the host's
 * own, one per process, so one kit runs at a time; `dispose` it when the test ends.
 */
export class Kit {
  readonly host: SupervisedExtensionHost
  readonly checkout: Checkout
  readonly consent: KitConsent
  /** The conversation `callTool` speaks for. */
  readonly defaultAgent: KitAgent
  readonly #root: string
  readonly #programs: Programs
  readonly #agents: ScriptedAgents
  readonly #services: Services
  readonly #secrets: Secrets
  readonly #commands: Commands
  #pages: Pages | null = null
  readonly #board: JobBoard
  readonly #store: ArtifactStore
  readonly #keep: boolean
  readonly #loaded: string[] = []
  #sessions = 0
  #disposed = false

  private constructor(parts: {
    root: string
    host: SupervisedExtensionHost
    checkout: Checkout
    programs: Programs
    agents: ScriptedAgents
    services: Services
    secrets: Secrets
    commands: Commands
    board: JobBoard
    store: ArtifactStore
    consent: KitConsent
    keep: boolean
  }) {
    this.#root = parts.root
    this.host = parts.host
    this.checkout = parts.checkout
    this.#programs = parts.programs
    this.#agents = parts.agents
    this.#services = parts.services
    this.#secrets = parts.secrets
    this.#commands = parts.commands
    this.#board = parts.board
    this.#store = parts.store
    this.consent = parts.consent
    this.#keep = parts.keep
    this.defaultAgent = this.agent()
  }

  static async start(options: KitOptions = {}): Promise<Kit> {
    if (running) throw new Error('A test kit is already running in this process; dispose it before starting another.')
    running = 'starting'
    let root: string | null = null
    let programs: Programs | null = null
    let host: SupervisedExtensionHost | null = null
    let board: JobBoard | null = null
    try {
      root = await realpath(await mkdtemp(join(tmpdir(), 'hd-plugin-kit-')))
      programs = new Programs(join(root, 'bin'))
      const checkout = await Checkout.create(join(root, 'checkout'), options.checkout)
      await programs.start(options.programs ?? {})
      const agents = new ScriptedAgents(options.agents)
      const asked: ConsentQuestion[] = []
      const spent: ConsentSpend[] = []
      let script = options.consent
      const decide = async (question: ConsentQuestion): Promise<ConsentAnswer> => {
        asked.push(question)
        return answerOf(script, question)
      }
      setConsentPort({
        decide,
        spent: async (spend) => {
          spent.push(spend)
        },
      })
      const services = new Services(options.services)
      setHttpTransport(services.send)
      const secrets = new Secrets()
      setPluginSecretVault(secrets)
      board = new JobBoard({ directory: join(root, 'state', 'jobs') })
      const store = new ArtifactStore({ directory: join(root, 'state', 'artifacts') })
      await Promise.all([board.load(), store.load()])
      setPluginStore(new PluginStore({ directory: join(root, 'state', 'plugin-store') }))
      const made = new SupervisedExtensionHost(new ExtensionKernel(), {
        env: {
          HARNESSDESK_HOME: join(root, 'home'),
          HARNESSDESK_PLUGINS: join(root, 'plugins'),
          PATH: `${programs.directory}${delimiter}${process.env['PATH'] ?? ''}`,
          ...GIT_ENVIRONMENT,
        },
        ...(options.invokeTimeoutMs ? { invokeTimeoutMs: options.invokeTimeoutMs } : {}),
        proposedApiAllowed: () => options.proposedApi !== false,
        agentsEngine: agents,
      })
      host = made
      const jobs = board
      const work = new PluginWorkHost({
        board: jobs,
        store,
        describeKind: (plugin, kind) => made.definesJob(plugin, kind) ? { title: made.list('job').find((entry) => entry.name === kind)?.title ?? kind } : null,
        commitOf: async () => checkout.head(),
      })
      made.setPluginWork(work)
      // A plugin's call to another it was loaded beside passes the hooks and the person, as an agent's does.
      made.setPluginCallGate({
        invoke: async (id, args, scope) => {
          const path = made as unknown as ToolPath
          const tool = path.list('tool', scope).find((entry) => entry.id === id)
          return tool ? callThroughHooks(path, tool, args, scope) : { ok: false, error: 'That tool is no longer here.' }
        },
      })
      jobs.setRunner((run) => made.runJob({
        plugin: run.job.plugin, kind: run.job.kind, jobId: run.job.id, input: run.input, scope: run.scope, workDir: run.workDir, startedBy: run.job.startedBy,
      }, run.signal))
      made.setWorkspace({ root: checkout.root, branch: checkout.branch })
      const consent: KitConsent = { asked, spent, answer: (next) => { script = next } }
      const commands = new Commands({ host: made, work, project: checkout.root, decide })
      const kit = new Kit({ root, host: made, checkout, programs, agents, services, secrets, commands, board: jobs, store, consent, keep: options.keep === true })
      running = kit
      return kit
    } catch (error) {
      release()
      await board?.dispose().catch(() => undefined)
      await host?.dispose().catch(() => undefined)
      await programs?.stop()
      if (root) await rm(root, { recursive: true, force: true })
      running = null
      throw error
    }
  }

  /** The scratch folder everything lives in. */
  get root(): string {
    return this.#root
  }

  /** Every run of a scripted program, in order. */
  get ran(): readonly ProgramCall[] {
    return this.#programs.ran
  }

  /** Runs of a scripted program its script did not expect. */
  get unexpected(): readonly ProgramCall[] {
    return this.#programs.unexpected
  }

  /** Every `ctx.agents.ask` a plugin made, and what came of it. */
  get asks(): readonly AskRecord[] {
    return this.#agents.asks
  }

  /** Scripts a program, or scripts it again, mid-test. */
  program(name: string, script: ProgramScript): Promise<void> {
    return this.#programs.set(name, script)
  }

  /** Every request that reached a scripted service, in order, as the service got it. */
  get requests(): readonly ServiceRequest[] {
    return this.#services.requests
  }

  /** Requests no script expected, or to a host the test gave none. */
  get unexpectedRequests(): readonly ServiceRequest[] {
    return this.#services.unexpected
  }

  /** Scripts a service, or scripts it again, mid-test. `host` is as the address has it, with a port if it names one. */
  service(host: string, script: ServiceScript): void {
    this.#services.set(host, script)
  }

  /** Enters one of a plugin's secrets as the person would in its settings, or takes it away with null. */
  secret(plugin: string, name: string, entry: SecretEntry | null): void {
    this.#secrets.set(plugin, name, entry)
  }

  /**
   * Installs a plugin and starts it, as a person adding it from a path would:
   * the installer reads its manifest without running it, copies it into the
   * host's plugin folder, and the host starts it in a process of its own.
   * `source` is the plugin's folder, or `file:` and a packed `.tgz`.
   * `secrets` are entered before it starts, each by the name its manifest gives it.
   * A plugin that calls another's tools (`permissions.calls`) is loaded beside
   * that one, or beside a stand-in with the same id that offers the same tools.
   * Throws, with the plugin's own log, when it does not come up.
   */
  async load(source: string, options: { readonly config?: Readonly<Record<string, unknown>>; readonly secrets?: Readonly<Record<string, SecretEntry>> } = {}): Promise<LoadedPlugin> {
    const specifier = source.startsWith('file:') || isAbsolute(source) ? source : resolve(source)
    const inspected = await this.host.inspectPlugin(specifier)
    this.#secrets.declare(inspected.id, inspected.secrets ?? [])
    for (const [name, entry] of Object.entries(options.secrets ?? {})) this.#secrets.set(inspected.id, name, entry)
    const id = await this.host.installPlugin(specifier, inspected.manifestDigest, { review: inspected.review })
    this.#loaded.push(id)
    if (options.config) await this.host.reconfigure(id, options.config)
    const plugin = await this.plugin(id)
    if (plugin.state.type !== 'active') {
      const log = this.host.pluginLog(id).slice(-20).join('\n')
      throw new Error(`${id} did not start: ${'message' in plugin.state ? plugin.state.message : plugin.state.type}${log ? `\n${log}` : ''}`)
    }
    return plugin
  }

  /** A loaded plugin as the host sees it now. */
  async plugin(id: string): Promise<LoadedPlugin> {
    const found = this.host.plugins().find((entry) => entry.identity.id === id)
    if (!found) throw new Error(`No plugin ${id} is loaded.`)
    const stats = await this.host.stats()
    const confined = (stats.processes ?? []).some((process) => process.plugin === id && process.confinement?.confined === true)
    return { id, state: found.state, confined }
  }

  /** What the plugin's process wrote to its log. */
  log(id: string): readonly string[] {
    return this.host.pluginLog(id)
  }

  /** Another conversation, by another agent if `runtime` says so. */
  agent(options: { readonly runtime?: string; readonly session?: string } = {}): KitAgent {
    this.#sessions += 1
    return new KitAgent(this.host as unknown as ConstructorParameters<typeof KitAgent>[0], {
      runtime: options.runtime ?? 'fake-agent',
      session: options.session ?? `kit-session-${this.#sessions}`,
      workspaceRoot: this.checkout.root,
    })
  }

  /** Calls a tool as the default conversation's agent would. */
  callTool(name: string, args: unknown = {}): Promise<ToolResult> {
    return this.defaultAgent.call(name, args)
  }

  /** The tools the loaded plugins offer the default conversation. */
  tools(): readonly string[] {
    return this.host.list('tool', this.defaultAgent.scope).map((tool) => tool.name)
  }

  /** The panels and other UI the loaded plugins contribute now, with the data each renders. */
  panels(): readonly UiContribution[] {
    return this.host.list('ui')
  }

  /**
   * Presses the button of that name on a loaded plugin's panel, as the person.
   * A command that waits for them is answered by the kit's `consent`; a job
   * starts as the person's.
   */
  press(label: string, options: PressOptions = {}): Promise<Pressed> {
    return this.#commands.press(label, options.agent === undefined ? this.defaultAgent : options.agent, options.plugin)
  }

  /** Opens a loaded plugin's own page, on the desk's own code for one. Throws with the desk's reason when it may not be shown. */
  page(plugin: string): Promise<KitPage> {
    this.#pages ??= new Pages(this.host, this.#commands)
    return this.#pages.open(plugin)
  }

  /**
   * Starts a job the way an agent does, through the `start_<kind>` tool the
   * host offers for each kind a plugin defines; answers the job's id.
   */
  async startJob(kind: string, input: Readonly<Record<string, unknown>> = {}, agent: KitAgent = this.defaultAgent): Promise<string> {
    const result = await agent.call(`start_${kind}`, input)
    if (!result.ok) throw new Error(`start_${kind} was refused: ${result.error}`)
    let said: { job?: unknown } = {}
    try {
      said = JSON.parse(resultText(result)) as { job?: unknown }
    } catch {
      // Not the host's answer; said below.
    }
    if (typeof said.job !== 'string') throw new Error(`start_${kind} answered no job: ${resultText(result)}`)
    return said.job
  }

  job(id: string): PluginJob | undefined {
    return this.#board.get(id)
  }

  /** The job once it has ended, however it ended. */
  settled(id: string): Promise<PluginJob> {
    return this.#board.settled(id)
  }

  /** Stops a job as the person would; `settled` says how it ended. False when it was already over. */
  stopJob(id: string): boolean {
    return this.#board.stop(id)
  }

  /** What the job wrote to its log. */
  async jobLog(id: string): Promise<string> {
    return (await this.#board.readLog(id)).text
  }

  /** The artifacts the loaded plugins made. */
  artifacts(filter: { readonly job?: string; readonly plugin?: string } = {}): readonly ArtifactFacts[] {
    return this.#store.list(filter)
  }

  async readArtifact(id: string): Promise<Buffer> {
    return Buffer.from(await this.#store.read(id))
  }

  /** Stops every plugin process and the programs, clears what the kit installed in this process, and removes the scratch folder. */
  async dispose(): Promise<void> {
    if (this.#disposed) return
    this.#disposed = true
    try {
      this.#pages?.dispose()
      await this.#board.dispose()
      await this.host.dispose()
      await this.#programs.stop()
    } finally {
      release()
      if (running === this) running = null
      if (!this.#keep) await rm(this.#root, { recursive: true, force: true })
    }
  }
}

/** Starts a kit; see `Kit`. */
export const startKit = (options: KitOptions = {}): Promise<Kit> => Kit.start(options)
