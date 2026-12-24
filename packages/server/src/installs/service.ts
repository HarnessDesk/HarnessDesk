import { extendedArgs } from './args.js'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, isAbsolute, join, posix, sep, win32 } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

import type {
  AcpAgentConfig,
  AcpExecutableSpec,
  AcpLaunchDecision,
  ResolvedExecutable,
} from '@harnessdesk/adapter-acp'
import type { InstallCopy, InstallInfo } from '@harnessdesk/protocol'

import { isEnv } from '../acp-registry.js'
import { bundledBridgePath, type AgentRegistryStore } from '../agent-registry.js'
import { channelLabel } from './channels.js'
import { embeddedCopy, type EmbeddedCli } from './embedded.js'
import { KNOWN_AGENTS, knownAgent, knownAgentByCommand, isUnifiedGrokVersion, unifiedGrokSignIn, type CommandSpec, type KnownAgent } from './known-agents.js'
import { expandHome, findInstalls, judgeInstalls, realpathOrSelf, type JudgedInstall, type LocateOptions } from './locate.js'

/**
 * Why the launch is being decided: a start settles every question the agent
 * has about itself, a re-check only asks whether a different copy should be
 * answering now.
 */
export type LaunchOccasion = 'start' | 'recheck'

/** What one scan concluded: every copy, and the one that answers. */
type Judgement = ReturnType<typeof judgeInstalls>
type CopyLocation = Pick<JudgedInstall, 'path' | 'version' | 'managed'>
import { runForOutput } from './run.js'

/**
 * Which copy of an agent answers, decided from the machine, not from the row.
 *
 * A row in `agents.json` names one command. On a real machine the same
 * agent is often present two or three times — the copy `brew install` put
 * in the Cellar, the one `npm i -g` put beside node, the one the desk
 * downloaded from the registry, the one a vendor installer dropped into a
 * dot-folder — and each is a different version with a different model list.
 * The row's command was right the day it was written and is a coin toss
 * after that.
 *
 * So the row's command is the *fallback*. Before every start this service
 * looks for every copy the agent's knowledge names, asks each for its
 * version, and hands the runtime the newest one that is new enough — or
 * the one the person pinned. When nothing installed qualifies, the row runs
 * as written: a package runner fetches its pinned version, a download the
 * desk made answers. The person's own install always wins over ours, and a
 * copy that arrives or leaves is noticed on the next check.
 *
 * Two more things the row cannot know are decided here, because only the
 * machine can answer them: whether a service the agent needs is running
 * (OpenClaw's bridge is mute without its Gateway), and whether the agent's
 * own validator accepts its own configuration (a file written by another
 * version of the same agent is the commonest way an install that *looks*
 * fine refuses to start). Both become the runtime's health, in the agent's
 * own words, instead of a handshake that times out.
 */

type Log = (message: string, details?: Record<string, unknown>) => void

export interface InstallServiceOptions {
  readonly stateDir: string
  readonly store: Pick<AgentRegistryStore, 'entry' | 'patch' | 'managedLaunch'>
  /** The registry's current version of an entry, for the update advisory. */
  readonly registryVersion?: (id: string) => Promise<string | null>
  readonly locate?: Partial<LocateOptions>
  /** Runs a check command; exit 0 is a pass. Injectable for tests. */
  readonly check?: (spec: CommandSpec) => Promise<{ ok: boolean; output: string }>
  readonly now?: () => number
  readonly log?: Log
  /** The copy of a CLI a bridge carries, by the bridge's command; injectable for tests. */
  readonly embeddedCopy?: (bridge: string, embedded: EmbeddedCli) => ResolvedExecutable | null
}

const runCheck = async (spec: CommandSpec): Promise<{ ok: boolean; output: string }> => {
  const result = await runForOutput(spec.command, spec.args ?? [], {
    timeoutMs: 20_000,
    ...(spec.env ? { env: spec.env } : {}),
  })
  const output = `${result.stdout}${result.stderr}`.trim()
  if (result.timedOut) return { ok: false, output: output || `${spec.command} did not answer within 20 seconds.` }
  return { ok: result.ok, output }
}

/** The first few lines that carry the reason, for a health sentence. */
const gist = (output: string, lines = 6): string =>
  output
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .slice(0, lines)
    .join('\n')

const isPathAbsolute = (p: string): boolean => isAbsolute(p) || win32.isAbsolute(p)

/** Command name without directory and without Windows executable extension. */
export const commandName = (command: string): string =>
  basename(command.replaceAll('\\', '/')).replace(/\.(?:exe|cmd|bat|com)$/i, '')

export const matchesCommand = (command: string, commands: readonly string[] | undefined): boolean => {
  if (!commands) return false
  const name = commandName(command).toLowerCase()
  return commands.some((cmd) => cmd.toLowerCase() === name)
}

export class InstallService {
  readonly #last = new Map<string, { info: InstallInfo; pin: string | null }>()
  readonly #registrations = new Map<string, { owner: object; launchBaseEnv: AcpAgentConfig['env'] }>()
  readonly #descriptions = new Map<string, { read: Promise<InstallInfo | null>; selecting: boolean }>()
  /** The copy each bridge carries, by the bridge's command; null when this build has none for this computer. */
  readonly #embedded = new Map<string, ResolvedExecutable | null>()
  readonly #managedDir: string

  constructor(private readonly options: InstallServiceOptions) {
    this.#managedDir = join(options.stateDir, 'acp-agents')
  }

  /** What the desk knows about the agent a row names, if anything. */
  knowledgeFor(config: Pick<AcpAgentConfig, 'id' | 'command' | 'executable'>): KnownAgent | undefined {
    const row = this.options.store.entry(config.id) ?? {}
    const byField = [row['agent'], (row['registry'] as { id?: unknown } | undefined)?.id, row['template'], config.id]
      .filter((value): value is string => typeof value === 'string')
      .map(knownAgent)
      .find((known) => known !== undefined)
    if (byField) return byField
    const cli = config.executable?.command ?? config.command
    return knownAgentByCommand(commandName(cli))
  }

  /**
   * The row's own command, when it is a copy of *this agent* on disk.
   *
   * A row that names the agent's own CLI — a registry download, a path
   * someone wrote — is a copy the scan should count. A bridge row is not:
   * its command is the interpreter (`process.execPath`, which is Electron
   * in the app), and offering that path to the scan had it probed for a
   * version and listed as a copy of Claude. The name decides, because the
   * name is what the knowledge table is written against.
   */
  #storedCopy(config: Pick<AcpAgentConfig, 'command'>, known: KnownAgent | undefined): readonly string[] {
    if (!isPathAbsolute(config.command)) return []
    const named = matchesCommand(config.command, known?.cli.commands)
    // A managed download is ours and is named by its folder, not by the
    // command inside it, so it counts however the vendor spelled the file.
    const managed = config.command.startsWith(this.#managedDir + sep)
    return named || managed ? [config.command] : []
  }

  #locateOptions(
    config: Pick<AcpAgentConfig, 'command'>,
    known: KnownAgent | undefined,
  ): LocateOptions {
    return {
      managedDir: this.#managedDir,
      also: this.#storedCopy(config, known),
      ...this.options.locate,
    }
  }

  #pinOf(id: string): string | null {
    const install = this.options.store.entry(id)?.['install']
    const pin = typeof install === 'object' && install !== null ? (install as { pin?: unknown })['pin'] : undefined
    return typeof pin === 'string' ? pin : null
  }

  async #judge(config: AcpAgentConfig, known: KnownAgent) {
    const spec = {
      ...known.cli,
      publish: {
        npmPackage: known.publish.npm ?? null,
        brewFormula: known.publish.brew ?? null,
        pypiPackage: known.publish.pypi ?? null,
        selfUpdate: known.publish.selfUpdate ?? null,
      },
    }
    const options = this.#locateOptions(config, known)
    const configured = known.cli.unifiedAlias ? [
      config.executable?.command,
      config.env?.['CURSOR_ACP_COMMAND'],
      ...(config.executable || ['npx', 'uvx', 'node', 'electron'].includes(commandName(config.command)) ? [] : [config.command]),
    ].find(value => value && isPathAbsolute(value)) : undefined
    const pin = this.#pinOf(config.id)
    const also = [...(options.also ?? []), ...(configured ? [configured] : []), ...(pin && known.cli.unifiedAlias ? [pin] : [])]
    const found = await findInstalls(spec, { ...options, also })
    const preferred = pin ?? configured
    return judgeInstalls(found, {
      ...(known.cli.minVersion ? { minVersion: known.cli.minVersion } : {}),
      pinnedPath: preferred && known.cli.unifiedAlias ? (options.realpath ?? realpathOrSelf)(preferred) : preferred ?? null,
    })
  }

  /**
   * The whole picture for the interface: every copy, the one that answers,
   * the fallback, and what the knowledge says about updating, homes and
   * signing in. A registry entry without a known profile still has a managed
   * fallback and update advisory. Remembered,
   * so `RuntimeInfo` can carry it without a scan per read.
   */
  async describe(config: AcpAgentConfig, judged: Judgement | undefined, owner: object): Promise<InstallInfo | null> {
    if (!owner) return null
    return this.#describe(config, judged, owner)
  }

  /** Bind scans to the runtime registered by the host, before it can start. */
  register(id: string, owner: object): void {
    let base = 'launchBaseEnv' in owner ? owner.launchBaseEnv : undefined
    if (base === undefined) {
      const env = this.options.store.entry(id)?.['env']
      if (env && !this.options.store.managedLaunch(id)) base = env
    }
    this.#registrations.set(id, { owner, launchBaseEnv: isEnv(base) ? base : undefined })
    this.#last.delete(id)
    this.#descriptions.delete(id)
  }

  /** Retire this registration and all descriptions that began under it. */
  forget(id: string): void {
    this.#registrations.delete(id)
    this.#last.delete(id)
    this.#descriptions.delete(id)
  }

  async #describe(config: AcpAgentConfig, judged: Judgement | undefined, owner: object, reuse?: Pick<InstallInfo, 'copies' | 'chosen'>): Promise<InstallInfo | null> {
    if (!owner || this.#registrations.get(config.id)?.owner !== owner) return null
    const pin = this.#pinOf(config.id)
    const read: Promise<InstallInfo | null> = Promise.resolve().then(() => this.#readDescription(config, judged, owner, reuse, pin, () => {
      const latest = this.#descriptions.get(config.id)?.read
      return latest === read ? undefined : latest
    }))
    const description = { read, selecting: reuse === undefined }
    this.#descriptions.set(config.id, description)
    try {
      return await read
    } finally {
      description.selecting = false
    }
  }

  async #readDescription(config: AcpAgentConfig, judged: Judgement | undefined, owner: object,
    reuse: Pick<InstallInfo, 'copies' | 'chosen'> | undefined, pin: string | null,
    newer: () => Promise<InstallInfo | null> | undefined): Promise<InstallInfo | null> {
    if (this.#registrations.get(config.id)?.owner !== owner) return null
    const next = newer()
    if (next) return next
    const known = this.knowledgeFor(config)
    const managed = this.options.store.managedLaunch(config.id)
    if (!known && !managed) return null
    // Handed the judgement its caller already made, when there is one. Every
    // scan spawns one `--version` per copy on the machine, and describing a
    // decision by making it again doubled that for every agent start — ten
    // agents coming up at once meant twenty machine-wide scans, the second
    // ten racing the starts they were describing.
    const current = managed ? { ...config, command: managed.command, args: managed.args } : config
    const { chosen, copies } = reuse ?? copyInfo(judged ?? (known ? await this.#judge(current, known) : { chosen: null, copies: [] }))
    if (this.#registrations.get(config.id)?.owner !== owner) return null
    const afterScan = newer()
    if (afterScan) return afterScan
    // The same runtime can outlive a registry update. A scan of the old
    // archive cannot describe or choose the newly installed package runner.
    if (pin !== this.#pinOf(config.id) || !isDeepStrictEqual(managed, this.options.store.managedLaunch(config.id))) return this.#describe(config, undefined, owner)
    const row = this.options.store.entry(config.id) ?? {}
    const provenance = row['registry'] as { id?: string; version?: string } | undefined
    const fallback = managed ? this.#managedFallback(managed, copies) : this.#bundledFallback(known) ?? this.#fallbackOf(config, copies)
    const advisory = this.last(config.id)?.registryUpdate
    // Settings reads today's registry row. A runtime registered while its
    // download was deferred still launches with its original home override.
    const launchBaseEnv = this.#registrations.get(config.id)?.launchBaseEnv
    const unified = known?.cli.unifiedAlias && isUnifiedGrokVersion(chosen?.version)
    const rowEnv: AcpAgentConfig['env'] = {
      ...(managed ? launchBaseEnv : config.env), ...managed?.env,
      ...(chosen && known && !known.acp.bridge ? known.acp.env : undefined),
    }
    // The home the variable moves it to: the variable's own folder, or the agent's folder inside it.
    const movedBase = known?.home.env ? rowEnv?.[known.home.env] || undefined : undefined
    const movedTo = movedBase && known?.home.envSubpath ? posix.join(movedBase, known.home.envSubpath) : movedBase
    const info: InstallInfo = {
      copies,
      chosen,
      policy: pin ? 'pinned' : 'newest',
      fallback,
      ...(known?.cli.minVersion ? { minVersion: known.cli.minVersion } : {}),
      ...(known?.cli.minVersionReason ? { minVersionReason: known.cli.minVersionReason } : {}),
      registryUpdate: advisory && provenance?.version && isNewer(advisory.version, provenance.version) ? advisory : null,
      ...(known ? {
        home: {
          ...(unified ? { path: '~/.grok', env: 'GROK_HOME', ...(rowEnv?.['GROK_HOME'] ? { movedTo: rowEnv['GROK_HOME'] } : {}) } : {
            path: known.home.path,
            ...(known.home.env ? { env: known.home.env } : {}),
            ...(movedTo ? { movedTo } : {}),
            ...(known.home.note ? { note: known.home.note } : {}),
          }),
        },
        signIn: unified ? { note: unifiedGrokSignIn } : signInFor(known, rowEnv),
        installCommand: known.publish.installCommand,
      } : {}),
      checkedAt: (this.options.now ?? Date.now)(),
    }
    if (provenance?.id && provenance.version && this.options.registryVersion) {
      // Replace an already displayed managed release immediately. A new
      // registration publishes its first description after its lookup settles.
      if (managed && this.#last.has(config.id)) this.#last.set(config.id, { info, pin })
      const latest = await this.options.registryVersion(provenance.id).catch(() => null)
      if (this.#registrations.get(config.id)?.owner !== owner) return null
      // A newer description may already have published an updated install
      // while this advisory was travelling to the registry.
      const afterLookup = newer()
      if (afterLookup) return afterLookup
      if (pin !== this.#pinOf(config.id) || !isDeepStrictEqual(managed, this.options.store.managedLaunch(config.id))) return this.#describe(config, undefined, owner)
      const refreshed = { ...info, registryUpdate: latest && isNewer(latest, provenance.version) ? { version: latest } : null }
      this.#last.set(config.id, { info: refreshed, pin })
      return refreshed
    }
    this.#last.set(config.id, { info, pin })
    return info
  }

  /** The last description, without a scan. */
  last(id: string): InstallInfo | null {
    return this.#last.get(id)?.info ?? null
  }

  /** The scan keeps the first path to each executable, including a PATH link to a registry download. */
  #copyOf(command: string, copies: readonly CopyLocation[]): CopyLocation | undefined {
    if (!isPathAbsolute(command)) return undefined
    const realpath = this.options.locate?.realpath ?? realpathOrSelf
    const target = realpath(command)
    return copies.find(copy => copy.path === command || realpath(copy.path) === target)
  }

  #managedFallback(launch: Extract<AcpLaunchDecision, { command: string }>, copies: readonly CopyLocation[]): NonNullable<InstallInfo['fallback']> {
    // Settings matches an archive to its listed copy. A package runner is identified by its arguments.
    const command = isPathAbsolute(launch.command) ? this.#copyOf(launch.command, copies)?.path ?? launch.command : [launch.command, ...launch.args].join(' ')
    return { command, version: launch.version, managed: true }
  }

  /**
   * The copy a bridge carries, as what runs when no installed copy is chosen: the program that answers, not the
   * bridge in front of it, so Settings names the same copy that signs in (#2700).
   */
  #bundledFallback(known: KnownAgent | undefined): InstallInfo['fallback'] {
    const copy = known && !known.cli.unifiedAlias ? this.#embeddedOf(known) : null
    return copy ? { command: copy.path, version: copy.version, managed: false, bundled: true } : null
  }

  /**
   * What the row itself runs when no installed copy is chosen. A download
   * the desk made is `managed` (the desk may replace it); so is a package
   * runner, whose pinned version the desk wrote and may rewrite.
   */
  #fallbackOf(config: AcpAgentConfig, copies: readonly CopyLocation[]): InstallInfo['fallback'] {
    const command = config.command
    const stored = this.#copyOf(command, copies)
    if (stored) {
      return { command: stored.path, version: stored.version, managed: stored.managed }
    }
    const runner = commandName(command)
    if (runner === 'npx' || runner === 'uvx') {
      const pkg = (config.args ?? []).find((arg) => !arg.startsWith('-')) ?? ''
      const at = pkg.lastIndexOf('@')
      const version = at > 0 ? pkg.slice(at + 1) : pkg.includes('==') ? pkg.split('==')[1] ?? null : null
      return { command: [command, ...(config.args ?? [])].join(' '), version, managed: true }
    }
    if (isPathAbsolute(command) && !existsSync(command)) return null
    return { command: [command, ...(config.args ?? [])].join(' '), version: null, managed: false }
  }

  /**
   * The launch decision for a direct agent — one whose CLI speaks ACP
   * itself. The chosen copy runs with the knowledge's ACP arguments; the
   * agent's own checks run first. Null means "run the row as written":
   * either the desk has no knowledge of this agent, or nothing installed
   * qualifies and the row's fallback is the right answer.
   */
  async launchFor(config: AcpAgentConfig, occasion: LaunchOccasion, owner: object): Promise<AcpLaunchDecision | null> {
    if (!owner || this.#registrations.get(config.id)?.owner !== owner) return null
    const known = this.knowledgeFor(config)
    const managed = this.options.store.managedLaunch(config.id)
    if (!known || (known.acp.bridge && !known.cli.unifiedAlias)) {
      const cached = this.#last.get(config.id)
      // The bridge's own executable scan publishes the current selection.
      // A wrapper refresh may reuse a settled scan only for the pin it judged.
      const canRefresh = !known || (cached && !this.#descriptions.get(config.id)?.selecting)
      if (managed && canRefresh && !isDeepStrictEqual(cached?.info.fallback, this.#managedFallback(managed, cached?.info.copies ?? []))) {
        const reuse = cached?.pin === this.#pinOf(config.id) ? cached.info : undefined
        void this.#describe(config, undefined, owner, reuse)
      }
      return managed
    }
    const current = managed ? { ...config, command: managed.command, args: managed.args } : config
    const pin = this.#pinOf(config.id)
    const judged = await this.#judge(current, known)
    if (this.#registrations.get(config.id)?.owner !== owner) return null
    const stillCurrent = () => pin === this.#pinOf(config.id) && isDeepStrictEqual(managed, this.options.store.managedLaunch(config.id))
    if (!stillCurrent()) return this.launchFor(config, occasion, owner)
    const { chosen, copies } = judged
    if (!chosen) {
      const fallback = this.#fallbackOf(current, copies)
      // Which fallbacks are worth running when nothing qualified.
      //
      // A package runner is: it fetches its own pinned version, which is not
      // a copy on this machine and was never judged. A row that *names the
      // agent's CLI* is not — whether by a bare name the scan could not find
      // (spawning it only produces ENOENT a moment later) or by an absolute
      // path the scan found and rejected. That second case is the one that
      // mattered: with the row at `/usr/local/bin/gemini` and that copy below
      // the floor, `chosen` was null but the fallback looked runnable, so the
      // start went ahead on the very binary the floor exists to refuse.
      const rowNamesTheCli = matchesCommand(current.command, known.cli.commands)
      const rowWasJudged = this.#copyOf(current.command, copies) !== undefined
      const ambiguousAgent = !isPathAbsolute(current.command) && matchesCommand(current.command, ['agent'])
      if (fallback && !rowNamesTheCli && !rowWasJudged && !(known.cli.unifiedAlias && (known.acp.bridge || ambiguousAgent))) {
        void this.#describe(config, judged, owner)
        // A registry release carries its version even when the publisher
        // kept the same package command. A custom row still runs as written.
        return managed
      }
      const tooOld = copies.find((copy) => copy.standing === 'too-old')
      void this.#describe(config, judged, owner)
      return {
        blocked: tooOld
          ? {
              reason: 'versionTooOld',
              // The knowledge's own reason is a written sentence and ends
              // like one; only the stand-in needs a full stop adding, or the
              // message ends "…started with the old flag.." — the same slip
              // the copy in `lib/installs.ts` had.
              message: `${known.name} ${tooOld.version} at ${tooOld.path} is too old: ${
                known.cli.minVersionReason ?? `${known.cli.minVersion} or newer is needed.`
              }`,
              // The road it came by, when that road has an update verb;
              // otherwise the vendor's own install line, because a copy
              // someone put on the machine by hand still has to be replaced
              // somehow and a refusal with no way forward is a dead end.
              remediation: tooOld.updateCommand
                ? `Update it with \`${tooOld.updateCommand}\`.`
                : `Install a newer one with \`${known.publish.installCommand}\`.`,
            }
          : {
              reason: 'notInstalled',
              message: `${known.name} is not installed on this machine.`,
              remediation: `Install it with \`${known.publish.installCommand}\`.`,
            },
      }
    }
    const cli = chosen.path
    const rowCwd = managed ? managed.cwd : config.cwd
    const cwd = !managed || cli === this.#copyOf(managed.command, copies)?.path ? rowCwd : undefined
    if (known.cli.unifiedAlias && isUnifiedGrokVersion(chosen.version)) {
      void this.#describe(config, judged, owner)
      return {
        command: cli, args: ['agent', 'stdio'], version: chosen.version,
        ...(managed?.env ? { env: managed.env } : {}),
        ...(cwd ? { cwd } : {}),
        unified: {
          account: {
            status: { command: cli, args: ['whoami', '--format', 'json'] },
            statusFallback: { command: cli, args: ['status', '--format', 'json'] },
            login: { command: cli, args: ['login', '--device-auth'], deviceCode: true },
            logout: { command: cli, args: ['logout'] },
          },
          secrets: [
            { env: 'XAI_API_KEY', label: 'xAI API key', optional: true },
            { env: 'CURSOR_API_KEY', label: 'Cursor API key', optional: true },
            { env: 'GROK_BUILD_API_KEY', label: 'Grok Build API key', optional: true },
          ],
        },
      }
    }
    if (known.acp.bridge) {
      void this.#describe(config, judged, owner)
      if (matchesCommand(current.command, ['agent']) && !isPathAbsolute(current.command)) return { blocked: { reason: 'unknown', message: 'Configure the Cursor bridge or a unified CLI executable.' } }
      const executable = { path: cli, version: chosen.version }
      // A row can name the CLI itself, including a configured path. Calendar builds
      // speak the old command protocol and always need a bridge in front of them.
      const dateVersion = /^\d{4}[.-]\d{2}[.-]\d{2}/.test(chosen.version ?? '')
      if (matchesCommand(current.command, known.cli.commands) || (dateVersion && this.#copyOf(current.command, copies))) {
        const bridge = bundledBridgePath(known.acp.bridge.command)
        if (!bridge) return { blocked: { reason: 'notInstalled', message: 'This build does not carry the legacy Cursor bridge.' } }
        return {
          command: process.execPath, args: [bridge], version: null, executable,
          ...(process.versions.electron ? { env: { ...managed?.env, ELECTRON_RUN_AS_NODE: '1' } } : managed?.env ? { env: managed.env } : {}),
          ...(rowCwd ? { cwd: rowCwd } : {}),
        }
      }
      return {
        ...(managed ?? { command: config.command, args: config.args ?? [], version: null, ...(config.cwd ? { cwd: config.cwd } : {}) }),
        executable,
      }
    }
    const withCli = (spec: CommandSpec): CommandSpec =>
      matchesCommand(spec.command, known.cli.commands) ? { ...spec, command: cli } : spec
    const check = this.options.check ?? runCheck
    // The agent's own checks answer "should this start?", and that question
    // is settled once it has. A re-check asks something narrower — is a
    // different copy the one that should answer now — so it does not shell
    // out to `config validate` and a daemon probe again. Without this the
    // refresher's half-hourly tick, and every focus return, ran two
    // 20-second-budget commands per known agent for the life of the app.
    if (occasion === 'start' && known.preflight) {
      const result = await check(withCli(known.preflight.command))
      if (this.#registrations.get(config.id)?.owner !== owner) return null
      if (!stillCurrent()) return this.launchFor(config, occasion, owner)
      if (!result.ok) {
        void this.#describe(config, judged, owner)
        return {
          blocked: {
            reason: 'unknown',
            message: `${known.name} refuses its own configuration:\n${gist(result.output)}`,
            remediation: known.preflight.remediation,
          },
        }
      }
    }
    if (occasion === 'start' && known.daemon) {
      const result = await check(withCli(known.daemon.check))
      if (this.#registrations.get(config.id)?.owner !== owner) return null
      if (!stillCurrent()) return this.launchFor(config, occasion, owner)
      if (!result.ok) {
        void this.#describe(config, judged, owner)
        return {
          blocked: {
            reason: 'unknown',
            message: `${known.daemon.name} is not running.`,
            remediation: `${known.daemon.note} Start it with \`${known.daemon.start}\`.`,
          },
        }
      }
    }
    void this.#describe(config, judged, owner)
    return {
      command: cli,
      args: extendedArgs(known.acp.args, current.args),
      ...(cwd ? { cwd } : {}),
      ...(managed?.env || known.acp.env ? { env: { ...managed?.env, ...known.acp.env } } : {}),
      version: chosen?.version ?? null,
    }
  }

  /**
   * The CLI a bridge should drive, from the same scan: the newest copy that
   * is new enough, or the pinned one. Absent knowledge, a plain PATH lookup
   * through the same probe, so a bridge for an unknown CLI still works.
   */
  async executableFor(config: AcpAgentConfig, spec: AcpExecutableSpec, owner: object): Promise<ResolvedExecutable | null> {
    if (!owner || this.#registrations.get(config.id)?.owner !== owner) return null
    const known = this.knowledgeFor(config)
    if (known?.cli.unifiedAlias) {
      const judged = await this.#judge({ ...config, executable: spec }, known)
      if (this.#registrations.get(config.id)?.owner !== owner) return null
      void this.#describe(config, judged, owner)
      return judged.chosen ? { path: judged.chosen.path, version: judged.chosen.version } : null
    }
    const found = await findInstalls(
      {
        commands: known && matchesCommand(spec.command, known.cli.commands) ? known.cli.commands : [spec.command],
        ...(known?.cli.paths ? { paths: known.cli.paths } : {}),
        ...(known?.cli.versionDirectory && matchesCommand(spec.command, known.cli.commands) ? { versionDirectory: known.cli.versionDirectory } : {}),
        ...(spec.versionArgs ? { versionArgs: spec.versionArgs } : known?.cli.versionArgs ? { versionArgs: known.cli.versionArgs } : {}),
        publish: known
          ? {
              npmPackage: known.publish.npm ?? null,
              brewFormula: known.publish.brew ?? null,
              pypiPackage: known.publish.pypi ?? null,
              selfUpdate: known.publish.selfUpdate ?? null,
            }
          : {},
      },
      { ...this.#locateOptions(config, known), also: isPathAbsolute(spec.command) ? [spec.command] : [] },
    )
    if (this.#registrations.get(config.id)?.owner !== owner) return null
    const judged = judgeInstalls(found, {
      ...(known?.cli.minVersion ? { minVersion: known.cli.minVersion } : {}),
      pinnedPath: this.#pinOf(config.id),
    })
    // The same scan, described rather than repeated.
    if (known) void this.#describe(config, judged, owner)
    if (judged.chosen) return { path: judged.chosen.path, version: judged.chosen.version }
    // Nothing installed qualifies, so the bridge runs the copy it carries: named here, so the agent's own sign-in,
    // sign-out and status run that copy too, rather than a bare name nothing on this computer answers (#2700).
    return known && matchesCommand(spec.command, known.cli.commands) ? this.#embeddedOf(known) : null
  }

  /** Whether this build carries a copy of a known agent's CLI for this computer: what its row may promise without one installed. */
  carriesCopyOf(known: KnownAgent): boolean {
    return this.#embeddedOf(known) !== null
  }

  /**
   * The copy of the agent's CLI its bridge carries, when this build has one for this computer. Looked up once: it
   * ships with the build, so it cannot change while the desk runs.
   */
  #embeddedOf(known: KnownAgent): ResolvedExecutable | null {
    const bridge = known.acp.bridge
    if (!bridge?.embedded) return null
    if (!this.#embedded.has(bridge.command)) {
      const entry = this.options.embeddedCopy ? null : bundledBridgePath(bridge.command)
      this.#embedded.set(bridge.command, this.options.embeddedCopy
        ? this.options.embeddedCopy(bridge.command, bridge.embedded)
        : entry ? embeddedCopy(entry, bridge.embedded) : null)
    }
    return this.#embedded.get(bridge.command) ?? null
  }

  /**
   * The executable a bridge row should be told to drive, when the row does
   * not say and the knowledge does — a registry entry for an adapter that
   * reads the CLI's path from the environment.
   */
  executableSpecFor(config: AcpAgentConfig): AcpExecutableSpec | null {
    if (config.executable) return config.executable
    const known = this.knowledgeFor(config)
    if (!known?.acp.bridge) return null
    return {
      // The table is hand-transcribed vendor facts; an entry that lost its
      // command names should degrade to the row's own, not throw while the
      // host is being built.
      command: known.cli.commands[0] ?? config.command,
      env: known.acp.bridge.executableEnv,
      ...(known.acp.bridge.executableVersionEnv ? { versionEnv: known.acp.bridge.executableVersionEnv } : {}),
      ...(known.cli.versionArgs ? { versionArgs: known.cli.versionArgs } : {}),
    }
  }

  /** Pins one copy, or clears the pin. The next start honours it. */
  pin(id: string, path: string | null): void {
    const current = this.options.store.entry(id)?.['install']
    const kept = typeof current === 'object' && current !== null ? (current as Record<string, unknown>) : {}
    const next = { ...kept, pin: path ?? undefined }
    const install = Object.fromEntries(Object.entries(next).filter(([, value]) => value !== undefined))
    this.options.store.patch(id, { install: Object.keys(install).length > 0 ? install : undefined })
  }

  /**
   * Whether a known agent has a usable copy on this machine right now —
   * what the add page asks before offering a download, and what the
   * template rows say beside their names.
   */
  async installedCopyOf(known: KnownAgent, configured?: AcpAgentConfig): Promise<JudgedInstall | null> {
    if (configured) return (await this.#judge(configured, known)).chosen
    const found = await findInstalls(known.cli, { managedDir: this.#managedDir, ...this.options.locate })
    return judgeInstalls(found, { ...(known.cli.minVersion ? { minVersion: known.cli.minVersion } : {}) }).chosen
  }

  /** The home the knowledge names, expanded for this machine. */
  homeOf(known: KnownAgent): string {
    return expandHome(known.home.path, this.options.locate?.home ?? homedir())
  }

  static get known(): readonly KnownAgent[] {
    return KNOWN_AGENTS
  }
}

const toCopy = (copy: JudgedInstall): InstallCopy => ({
  path: copy.path,
  version: copy.version,
  channel: copy.channel,
  channelLabel: channelLabel(copy.channel),
  standing: copy.standing,
  managed: copy.managed,
  updateCommand: copy.updateCommand,
})

const copyInfo = ({ copies, chosen }: Judgement): Pick<InstallInfo, 'copies' | 'chosen'> => ({
  copies: copies.map(toCopy),
  chosen: chosen ? toCopy(chosen) : null,
})

const isNewer = (latest: string, running: string): boolean => {
  const parse = (raw: string) => {
    const match = /(\d+)\.(\d+)\.(\d+)/.exec(raw)
    return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null
  }
  const a = parse(latest)
  const b = parse(running)
  if (!a || !b) return false
  return (a[0]! - b[0]! || a[1]! - b[1]! || a[2]! - b[2]!) > 0
}

/**
 * The sign-in a row's page offers. It is typed in a terminal, outside the
 * row's environment, so for a row that moves the agent's home the plain
 * command signed in the default home instead (#1776). That row is offered the
 * command with its home in front — or, where it is measured that the agent
 * ignores the variable for a sign-in, told so instead of offered a command
 * that cannot sign it in.
 */
const signInFor = (known: KnownAgent, env: AcpAgentConfig['env']): NonNullable<InstallInfo['signIn']> => {
  const terminal = known.auth.terminal
  const variable = known.home.env
  const moved = variable ? env?.[variable] : undefined
  if (!terminal) return { note: known.auth.note }
  if (!variable || !moved) return { terminal, note: known.auth.note }
  if (known.auth.terminalIgnoresHome) return { note: known.auth.terminalIgnoresHome }
  return { terminal: `${variable}=${shellWord(moved)} ${terminal}`, note: known.auth.note }
}

/**
 * A value as one word for a POSIX shell: as it is when that is safe,
 * single-quoted otherwise. A leading `~` is quoted too: the shell would
 * expand it, and the row holds it literally.
 */
const shellWord = (value: string): string =>
  /^[\w@%+=:,./-][\w@%+=:,./~-]*$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`
