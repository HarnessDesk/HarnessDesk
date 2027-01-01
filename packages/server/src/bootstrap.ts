import { createHash, randomUUID } from 'node:crypto'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chmodSync, existsSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'

import { AcpRuntime, geminiTrustsFolder, geminiTrustsFolderStatus, type AcpAgentConfig } from '@harnessdesk/adapter-acp'
import { SIMULATOR_UDID, leadDisplayName, runtimeId, sessionId, type AgentSession, type RuntimeInfo } from '@harnessdesk/protocol'
import { CODEX_ACCOUNT_LINKS, CodexRuntime, CODEX_RUNTIME_ID } from '@harnessdesk/adapter-codex'
import { ComputerEngine, ComputerHelper, computerPlatformProblem, IosEngine, iosPlatformProblem, ScreenStreams, ExtensionKernel, setBrowserAccess, setBrowserEngine, setConsentPort, PluginStore, setPluginSecretVault, setPluginStore, setRunRecordEngine, RUN_RECORD_NO_PROJECT, withToolCall, type BrowserEngine, type ComputerControl as ComputerLease } from '@harnessdesk/cordis-host'
import { SupervisedExtensionHost } from '@harnessdesk/extension-host'
import { bridgeToolView, invokeForBridge, TOOL_SOCKET_PATH_LIMIT, ToolGateway, type BridgeCaller } from './tool-gateway.js'
import { GatedRegistry } from './ceilings/gate.js'
import { ASSISTANTS_COMMAND } from './assistants.js'
import { attachmentGateway } from './attachments/wiring.js'
import { builtinPlugins } from '@harnessdesk/plugins'

import { repairConversationLinks, type AgentLinks } from './account-links.js'
import { AccountSlots, accountIdentity, codexPrimaryHome, writeGatewayConfig, type AccountSlot } from './accounts.js'
import { AcpAccounts } from './acp-accounts.js'
import { ACP_REGISTRY_URL, AcpRegistry, storedAgentPaths } from './acp-registry.js'
import { applyLoginShellPath } from './installs/shell-path.js'
import { developerToolsEnvironment, type DeveloperToolsOptions } from './installs/developer-tools.js'
import { knowledgeOverlay } from './installs/overlay.js'
import { agentSetup } from './installs/setup.js'
import { isUnifiedGrokVersion, type KnownAgent } from './installs/known-agents.js'
import { commandName, InstallService } from './installs/service.js'
import { AgentDirectory, AgentRegistryStore, packagedPath, templateBrandFor } from './agent-registry.js'
import { agentBaseEnvironment, agentEnvSettings, agentSettingsEnv } from './agent-env.js'
import { CredentialBroker, unavailableCipher } from './credentials.js'
import { pluginSecretVault } from './plugin-secrets.js'
import { consentProject } from './consent/policy.js'
import { ensureDirectory, syncDirectory } from './directory-sync.js'
import { Host, type AccountFactory, type HostOptions } from './host.js'
import { HomeFileReadError } from './home-file.js'
import { ClaudeFileMeter, claudeAccountFile } from './usage/claude-file.js'
import { corpusRoot, type CorpusKind, type RemoteEventsSource } from './ledger/index.js'
import { AgyMeter } from './usage/agy.js'
import { AmpMeter } from './usage/amp.js'
import { ClineMeter } from './usage/cline.js'
import { clineDataDirOverride } from './installs/identity.js'
import { CopilotMeter } from './usage/copilot.js'
import { CursorMeter } from './usage/cursor.js'
import { CursorEventsSource } from './usage/cursor-events.js'
import { DeepSeekMeter } from './usage/deepseek.js'
import { GeminiMeter } from './usage/gemini.js'
import { OpenRouterMeter } from './usage/openrouter.js'
import type { UsageMeter } from './usage/meter.js'
import { Logger } from './log.js'
import { StateStore, defaultStateDir } from './state.js'
import { ProposedApiSwitch } from './proposed-api.js'
import { PluginReloadSwitch } from './plugin-reload.js'
import { UpdateChecker } from './updates.js'
import { ComputerControl } from './computer-control.js'
import { ComputerSettingsStore } from './computer-settings.js'
import { PhoneScreen } from './phone-screen.js'
import { ComputerRegistry } from './computer-registry.js'
import { DeliveryRegistry } from './deliverables.js'

// The adapters clean a reason with the desk's rules, which they may not import.
import './reason-cleaner.js'

/**
 * The standard wiring: a host with the Codex runtime registered.
 *
 * Kept separate from `Host` so tests can register a fake runtime instead, and so
 * a future ACP runtime is one more `register` call rather than a change here.
 */

/**
 * A deep state directory can exceed the kernel's socket path limit. The
 * socket then lives in the system temp directory under a name derived from
 * the state directory, so two hosts with different homes get different sockets.
 */
export const toolSocketPath = (stateDir: string): string => {
  const preferred = join(stateDir, 'run', 'tools.sock')
  if (Buffer.byteLength(preferred) <= TOOL_SOCKET_PATH_LIMIT) return preferred
  const digest = createHash('sha256').update(stateDir).digest('hex').slice(0, 12)
  return join(tmpdir(), `harnessdesk-${digest}.sock`)
}

/**
 * The plugin-tool bridge: one more program, spawned by the *agent*.
 *
 * That is the whole reason this is not a plain relative path. The MCP server
 * rides to the agent in `session/new` and the agent starts it, so every
 * assumption the path makes has to hold for a process we do not control.
 * Electron reading its own archive is one such assumption — true today,
 * because the command is this process's `execPath`, but it is the agent's MCP
 * client that opens the path, and a client that checks a file exists before
 * spawning it would be right to fail on one inside an asar. The file is
 * therefore unpacked beside the archive and named where it landed.
 *
 * A bridge that is not there at all is a fact to state once, not a broken MCP
 * server handed to every agent for the life of the app.
 */
export const defaultToolBridgeEntry = (): string =>
  fileURLToPath(new URL('../../../mcp-tools/dist/src/main.js', import.meta.url))

export { packagedPath } from './agent-registry.js'

export const toolBridgeEntry = (entry = defaultToolBridgeEntry()): string | null => {
  const unpacked = packagedPath(entry)
  return existsSync(unpacked) ? unpacked : null
}

const shellQuote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`

/**
 * Agent MCP clients may filter ELECTRON_RUN_AS_NODE (the Gemini CLI drops
 * it), so the launcher sets it itself before executing Electron as Node.
 * Without it the bridge runs as an Electron app, with a Dock icon (#1155).
 * It lives in this desk's own `run/` directory, never beside the socket:
 * the socket can fall back to the shared temporary directory when its path
 * is too long, and a fixed launcher name there would be one desk's
 * overwriting another's.
 */
export const writeToolLauncher = (directory: string, execPath: string, entry: string): string => {
  const launcher = join(directory, 'hd-mcp-tools')
  const temporary = join(directory, `.hd-mcp-tools.${process.pid}.${randomUUID()}.tmp`)
  mkdirSync(directory, { recursive: true })
  try {
    writeFileSync(
      temporary,
      `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec ${shellQuote(execPath)} ${shellQuote(entry)} "$@"\n`,
      { mode: 0o755 },
    )
    chmodSync(temporary, 0o755)
    renameSync(temporary, launcher)
  } catch (error) {
    try {
      unlinkSync(temporary)
    } catch {
      // The write may have failed before a temp file existed.
    }
    throw error
  }
  return launcher
}

/** A bridge reads only the checkout the host assigned, never the peer's cwd. */
export const bridgeCallerFor = (host: Pick<Host, 'registry'>, runtime: string, id: string, isAttached?: () => boolean): BridgeCaller => ({
  runtime, sessionId: id,
  get attached() { return isAttached?.() ?? true },
  get workspaceRoot() { return host.registry.get(runtimeId(runtime), sessionId(id))?.shellCheckout?.cwd },
  get turnId() {
    const running = host.registry.get(runtimeId(runtime), sessionId(id))?.running
    return running ? [...running].at(-1) : undefined
  },
})

export interface ToolServerOptions {
  readonly electron?: boolean
  readonly execPath?: string
  readonly log?: (message: string) => void
}

export const createToolServer = (
  socketPath: string,
  bridgeEntry: string,
  /** This desk's own `run/` directory: see `writeToolLauncher`. */
  launcherDir: string,
  options: ToolServerOptions = {},
): { name: string; command: string; args: string[]; env: Record<string, string> } => {
  const electron = options.electron ?? Boolean(process.versions.electron)
  const execPath = options.execPath ?? process.execPath
  const env = {
    HD_TOOLS_SOCKET: socketPath,
    ...(electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
  }

  // Windows has no sh launcher, and the Dock issue this handles is macOS-only.
  if (!electron || process.platform === 'win32') {
    return { name: 'harnessdesk', command: execPath, args: [bridgeEntry], env }
  }

  try {
    return {
      name: 'harnessdesk',
      command: writeToolLauncher(launcherDir, execPath, bridgeEntry),
      args: [],
      env,
    }
  } catch {
    options.log?.('could not write the MCP tool launcher; using the direct Electron command')
    return { name: 'harnessdesk', command: execPath, args: [bridgeEntry], env }
  }
}

/**
 * The environment an ACP agent process starts with. The gateway's socket is
 * named in the agent's own environment, not only in the MCP server's: an
 * agent that composes its tool clients itself (DeepSeek Harness, whose
 * `dsh-mcp-client` composition entry spawns the mcp-tools bridge) can only
 * hand the path down through ambient env, because its composition file
 * cannot know which host is launching it. Filesystem permissions are the
 * auth, so the path is not a secret; an entry that sets its own value wins.
 */
export const agentEnvironment = (
  socketPath: string,
  agentEnv: Readonly<Record<string, string>> | undefined,
  agent?: string,
  developerEnv: Readonly<Record<string, string>> = {},
): Readonly<Record<string, string>> => ({
  ...developerEnv,
  HD_TOOLS_SOCKET: socketPath,
  // Which agent a composition-spawned bridge came from. It is said only by a
  // bridge no conversation offered — one with no caller token — so the desk
  // can point at the agent whose configuration still carries it.
  ...(agent ? { HD_TOOLS_AGENT: agent } : {}),
  ...agentEnv,
})

/** What the desk says, once per agent, about a tool server its own configuration composed. */
export const TOKENLESS_BRIDGE_NOTICE =
  "This agent's own configuration starts a HarnessDesk tool server of its own. Each conversation " +
  'already brings one, so remove that entry: its calls cannot say which conversation made them, ' +
  'and the board refuses them.'

export interface BootstrapOptions {
  readonly deskWriter?: HostOptions['deskWriter']
  /** Launch defaults from the shell; saved feature choices override these. */
  readonly leadEnabled?: boolean
  readonly mobileEnabled?: boolean
  readonly headlessMachine?: boolean
  readonly phoneLink?: HostOptions['phoneLink']
  /** Test seam: a scripted provider for the Lead's model requests. */
  readonly leadMessagesTransport?: HostOptions['leadMessagesTransport']
  /** Test seam: how long after a look or a touch the desk takes somebody to be there. */
  readonly leadHereMs?: number
  /** The desktop shell's candidates for the Lead's child, in order; absent is this host's own runtime. */
  readonly leadRuntimes?: HostOptions['leadRuntimes']
  /** Injectable selection and filesystem probes for the opt-in macOS workaround. */
  readonly developerTools?: DeveloperToolsOptions
  readonly logLevel?: 'debug' | 'info' | 'warn' | 'error'
  /** How stored credentials are protected at rest; the desktop shell passes safeStorage. */
  readonly credentialCipher?: HostOptions['credentialCipher']
  readonly accountOpenExternal?: HostOptions['accountOpenExternal']
  readonly accountCloudUrl?: HostOptions['accountCloudUrl']
  readonly accountStayCloudUrl?: HostOptions['accountStayCloudUrl']
  readonly deskName?: HostOptions['deskName']
  readonly stateDir?: string
  readonly codexBinaryPath?: string | null
  readonly codexHome?: string | null
  readonly version?: string
  readonly pickDirectory?: HostOptions['pickDirectory']
  readonly revealPath?: HostOptions['revealPath']
  readonly trashPath?: HostOptions['trashPath']
  readonly console?: boolean
  /**
   * Where browser tools find their page. Absent, the plugin host starts the
   * user's Chrome; the desktop shell passes its own pane. See
   * `BrowserEngine` in `@harnessdesk/cordis-host`.
   */
  readonly iosHelperPath?: string
  readonly macHelperPath?: string
  /**
   * The phone screen's synthetic desk (docs/phone-screen.md), for development and test rigs: the helper draws a pattern
   * and the host treats the macOS grants as given. The desktop passes it only when it is not packaged; the host never
   * reads `HD_SCREEN_SYNTHETIC` itself.
   */
  readonly syntheticScreen?: boolean
  /** Shows or withdraws the stop indicator; control waits for a returned promise. */
  readonly onComputerControl?: (control: ComputerLease | null) => unknown
  /** The window numbers of the shell's computer-control indicator as shown now, for the phone screen's cover check. */
  readonly computerIndicatorWindows?: () => readonly number[]
  readonly browserEngine?: BrowserEngine
  /**
   * False for a build run from source, which always lets plugins use proposed
   * APIs; a released build does only with Allow proposed APIs on. Absent is a
   * released build.
   */
  readonly packaged?: boolean
}

export const createDefaultHost = (
  options: BootstrapOptions = {},
): {
  host: Host
  logger: Logger
  extensions: SupervisedExtensionHost
  /** The login shell's PATH, once it has answered. Nobody has to await it. */
  pathReady: Promise<unknown>
} => {
  const stateDir = options.stateDir ?? defaultStateDir()
  const native = !options.headlessMachine
  setBrowserEngine(options.browserEngine ?? null)
  const logger = new Logger('harnessdesk', {
    level: options.logLevel ?? 'info',
    file: join(stateDir, 'logs', 'host.ndjson'),
    console: options.console ?? true,
  })
  const developerEnv = developerToolsEnvironment({
    ...options.developerTools,
    log: (message) => logger.child('developer-tools').info(message),
  })

  if (process.env['HARNESSDESK_MCP_MAY_START'] === '1') {
    logger.warn('HARNESSDESK_MCP_MAY_START no longer does anything. A scripted host allows every assistant with HARNESSDESK_ASSISTANTS=1.')
  }
  if (!native && process.env['HARNESSDESK_ASSISTANTS'] === '1') {
    logger.warn(`HARNESSDESK_ASSISTANTS does nothing on a host with no window. The person allows each assistant with: ${ASSISTANTS_COMMAND}.`)
  }

  // Before any runtime exists: the app opened from the Dock has launchd's
  // PATH, which names nothing the person installed, and a runtime built
  // against that PATH has already looked for its agent and found nothing.
  // See `installs/shell-path.ts` for what is asked and in which order.
  const pathReady = applyLoginShellPath({
    stateDir,
    log: (message, details) => logger.child('path').info(message, details),
  }).settled
  // What the process has now, before any runtime has been asked anything: if the
  // shell's answer changes it, the runtimes asked in the meantime looked at a
  // different machine. See where `pathReady` is used at the end.
  const pathAtStart = process.env['PATH']

  // The extension surface comes up first: runtimes are handed the registry at
  // construction, and a session started before plugins exist would carry an
  // empty tool set for its whole life.
  // Built-in plugins are deliberately *not* trusted. They declare manifests and
  // are held to them exactly like third-party plugins, which is the only way the
  // permission model gets exercised often enough to stay correct. What *is*
  // different about them is the process: built-ins run in this one, everything
  // installed runs in the supervised plugin host child — third-party code never
  // shares a process with the window, the wire server, or a credential.
  const state = new StateStore(join(stateDir, 'state.json'))
  const defaultDevice = () => {
    const saved = state.state.preferences['iosDefaultDevice']
    return typeof saved === 'string' && SIMULATOR_UDID.test(saved) ? saved.toUpperCase() : null
  }
  const iosEngine = new IosEngine({
    ...(options.iosHelperPath ? { helperPath: options.iosHelperPath } : {}),
    getDefaultDevice: defaultDevice,
    buildRoot: join(stateDir, 'simulator-builds'),
    claims: scope => host.simulatorClaims(scope),
  })
  const computerSettings = new ComputerSettingsStore(join(stateDir, 'computer-use.json'))
  const computerEngine = new ComputerEngine({
    helper: new ComputerHelper(options.macHelperPath ? { executable: options.macHelperPath } : {}),
    getSettings: () => computerSettings.read(),
    approve: request => host.approveComputer(request),
    ...(options.onComputerControl ? { onControl: options.onComputerControl } : {}),
  })
  const computer = new ComputerControl(computerEngine, computerSettings, options.accountOpenExternal)
  // A phone using this computer's apps holds the same lease, indicator and grants as computer use, through the same
  // bundled helper in its stream mode. The helper's synthetic desk (`syntheticScreen`, docs/phone-screen.md) streams
  // a drawn pattern and needs no macOS grant, so a development rig checks the phone end to end without them; computer
  // use still asks macOS. Only an unpackaged build turns it on.
  const syntheticScreen = options.syntheticScreen === true
  const phoneScreen = new PhoneScreen({
    stateDir,
    streams: new ScreenStreams({ ...(options.macHelperPath ? { executable: options.macHelperPath } : {}), synthetic: syntheticScreen }),
    lease: {
      holder: () => computerEngine.holder(),
      claimExternal: (control, lost) => computerEngine.claimExternal(control, lost),
      releaseExternal: id => computerEngine.releaseExternal(id),
      permissions: () => syntheticScreen ? Promise.resolve({ accessibility: true, screenRecording: true }) : computerEngine.permissions(),
    },
    takeOver: id => host.stopComputerUse(id),
    ...(options.computerIndicatorWindows ? { indicatorWindows: options.computerIndicatorWindows } : {}),
    logger: logger.child('phone-screen'),
  })
  // One answer for built-ins and installed plugins alike.
  const proposedApi = new ProposedApiSwitch({
    ...(options.packaged === false ? { packaged: false } : {}),
    preferences: () => state.state.preferences,
    save: (patch) => state.setPreferences(patch),
    reconsider: () => extensions.reconsiderProposedApis(),
  })
  const proposedApiAllowed = () => proposedApi.allowed()
  // Reload from the command line: on in a build run from source, the person's in a released one.
  const pluginReload = new PluginReloadSwitch({
    ...(options.packaged === false ? { packaged: false } : {}),
    preferences: () => state.state.preferences,
    save: (patch) => state.setPreferences(patch),
  })
  const extensions = new SupervisedExtensionHost(
    new ExtensionKernel({ logger: logger.child('extensions'), proposedApiAllowed, ...(native ? { iosEngine, computerEngine } : {}) }),
    {
      logger: logger.child('plugin-host'),
      proposedApiAllowed,
      ...(native ? { iosEngine, computerEngine } : {}),
      // Installed plugins' browser tools reach the same page the built-ins do.
      ...(options.browserEngine ? { browserEngine: options.browserEngine } : {}),
      // Each installed plugin's process runs under the Node permission model
      // on the first of these that holds it there — the Lead's candidates.
      ...(options.leadRuntimes ? { runtimes: options.leadRuntimes } : {}),
    },
  )
  // Every runtime sees the same capability surface; the gate consults the
  // host only when a tool is invoked, after the host below exists.
  const gated = new GatedRegistry(new DeliveryRegistry(new ComputerRegistry(
    extensions,
    scope => host.computerInvocation(scope)),
    // The desk's own `deliver_files`, for every runtime whose sessions take the desk's tools; none until the host below exists.
    () => { try { return host.deliveries } catch { return null } }), () => host.ceilingGate, {
    consent: () => host.hookApproval.consent(),
    workspace: scope => host.hookApproval.workspace(scope),
    refusal: (id, scope) => host.hookApproval.refusal(id, scope),
    signalFor: (scope, delegated) => host.hookApproval.signalFor(scope, delegated),
    live: scope => host.hookApproval.live(scope),
    unattended: scope => host.hookApproval.unattended(scope),
  })
  // A plugin's call to another plugin's tool takes the same way in as an agent's, and is on record.
  extensions.setPluginCallGate({
    invoke: (id, args, scope) => gated.invokePluginTool(id, args, scope),
    record: call => host.recordPluginCall(call),
  })

  // Whether a newer build of an agent is published: one registry read a day
  // per package, cached here, and off entirely with HARNESSDESK_NO_UPDATE_CHECK.
  // Advisory — see docs/runtimes.md for why it exists at all.
  const updates =
    process.env['HARNESSDESK_NO_UPDATE_CHECK'] === '1'
      ? undefined
      : new UpdateChecker({
          cachePath: join(stateDir, 'update-checks.json'),
          log: (message, details) => logger.child('updates').debug(message, details),
        })

  // More than one account of one agent. Codex holds a single credential in
  // its home, so a second account is a second process over a credential home
  // of its own — a symlink farm that keeps the sessions, the config and the
  // state database shared and only `auth.json` apart. See `accounts.ts`; the
  // host knows none of this, which is why the factory is built out here.
  const codexHome = codexPrimaryHome(options.codexHome)
  const codexLinks: AgentLinks = { home: codexHome, ...CODEX_ACCOUNT_LINKS }
  const slots = new AccountSlots(join(stateDir, 'accounts.json'), (message, details) =>
    logger.child('accounts').info(message, details), new Map([[CODEX_RUNTIME_ID, codexLinks]]))
  // A removal the last desk was cut off in comes first of all.
  try { slots.finishRemovals() }
  catch (error) { logger.child('accounts').warn('removals that were cut off could not be finished', { error: String(error) }) }
  // A missing auth file cannot establish that a slot is empty: the agent may
  // keep its credential elsewhere, or the slot may need to be signed in again.
  // Retain it until the person explicitly removes it.
  // Fold only the ones that were finished as somebody the user is already
  // signed in as. A second sign-in cannot be refused at the door in every
  // case — one may have been made by an older build, or by signing the same
  // account in again outside a flow we drive — so the roster is swept here
  // too, before any of it becomes a runtime with a row of its own.
  try { slots.pruneDuplicates(CODEX_RUNTIME_ID, codexHome) }
  catch (error) {
    if (!(error instanceof HomeFileReadError)) throw error
    logger.child('accounts').warn(error.message)
  }
  slots.relink(CODEX_RUNTIME_ID, codexHome)
  // Only a slot whose exact runtime was registered owns its account metadata.
  // A configured row skipped for a duplicate id must not describe the survivor.
  type OwnedSlot = { slot: AccountSlot; runtime: CodexRuntime }
  const codexSlots = new Map<string, OwnedSlot>()
  // Pending slots are visible only to their own allocation during gateway setup.
  const pendingCodexSlots = new Map<string, OwnedSlot>()
  const codexSlotOf = (info: RuntimeInfo): AccountSlot | undefined => {
    const owned = codexSlots.get(info.id)
    return owned && host.ownsRuntime(owned.runtime) ? owned.slot : undefined
  }

  const codexAccount = (id: ReturnType<typeof runtimeId>, home: string, gateway: boolean): CodexRuntime =>
    new CodexRuntime({
      id,
      sharesHistory: true,
      unverifiedIdleAccount: !gateway,
      clientName: 'harnessdesk',
      clientVersion: options.version ?? '0.1.0',
      binaryPath: options.codexBinaryPath ?? process.env['HARNESSDESK_CODEX_BINARY'] ?? null,
      codexHome: home,
      env: developerEnv,
      // Codex sees its own variables and the machine's, not other vendors' keys.
      baseEnv: () => agentBaseEnvironment(process.env, { brand: 'codex' }),
      gitEnvironment: (cwd, caller, path) => host.gitSteering.environment(cwd, caller, path).then(env => env ? { ...env, HD_TOOLS_SOCKET: toolSocketPath(stateDir) } : undefined),
      onGitSession: (caller, session) => claimSteeringCaller(String(id))(caller, session),
      logger: logger.child(id),
      capabilities: gated,
      instructions: () => host.forgePlane.instructions(),
    })

  const accounts: AccountFactory = {
    canAdd: (info, requireReadable) => isCodex(info) || acpAccounts.canAdd(info.id, requireReadable),
    slotOf: (info, allocation, requireReadable) => {
      const pending = pendingCodexSlots.get(info.id)
      const slot = pending && pending.runtime === allocation ? pending.slot : codexSlotOf(info)
      if (info.id !== CODEX_RUNTIME_ID && !slot) {
        const slot = acpAccounts.slotOf(info.id, requireReadable)
        return slot ? { ...slot, asksName: true, ownSessions: true } : null
      }
      return slot
        ? {
            agent: slot.agent,
            home: slot.home,
            removable: true,
            gateways: true,
            ...(!slot.gateway ? { forgetUnknown: true as const } : {}),
            ...(slot.gateway ? { gateway: { ...slot.gateway } } : {}),
          }
        : { agent: CODEX_RUNTIME_ID, home: codexHome, removable: false, gateways: true }
    },
    isAccountRow: info => acpAccounts.isAccountRow(info.id),
    add: async (info, gateway, name) => {
      // An ACP agent has no gateway story: an account of one is a signed-in
      // Google account over its own home, and there is no endpoint of the
      // user's own it could be pointed at instead.
      if (!isCodex(info)) {
        if (gateway) {
          throw new Error(`${info.presentation.name} accounts have no gateway.`)
        }
        const config = acpAccounts.add(info.id, name)
        // Count this row's turns from the desk's transcript. The agy CLI's
        // quota belongs to its own sign-in, not this account's GEMINI_HOME.
        const local = localUsageFor(
          { ...config, accountOf: agentRegistry.entry(config.id)?.['accountOf'] },
          installs.knowledgeFor(config),
          (agentId, envName) => host.credentials.peek(CredentialBroker.secretName(agentId, envName)),
          (agentId) => acpRuntimes.get(agentId)?.launchedVersion,
        )
        if (local) host.bindUsage(runtimeId(config.id), local)
        return buildAcpRuntime(config)
      }
      const agent = codexSlotOf(info)?.agent ?? info.id
      const slot = slots.add(agent, codexHome, stateDir, gateway, id =>
        !host.hasRuntime(id) && !pendingCodexSlots.has(id) && agentRegistry.entry(id) === null)
      try {
        const runtime = codexAccount(slot.id, slot.home, !!slot.gateway)
        pendingCodexSlots.set(slot.id, { slot, runtime })
        return runtime
      } catch (error) {
        slots.discard(slot)
        throw error
      }
    },
    commitAdd: (runtime) => {
      const pending = pendingCodexSlots.get(runtime.info.id)
      if (pending?.runtime !== runtime) return
      codexSlots.set(runtime.info.id, pending)
      pendingCodexSlots.delete(runtime.info.id)
    },
    rollbackAdd: async (runtime) => {
      const owned = pendingCodexSlots.get(runtime.info.id) ?? codexSlots.get(runtime.info.id)
      if (owned?.runtime !== runtime) return
      try { slots.discard(owned.slot) } finally {
        if (pendingCodexSlots.get(runtime.info.id)?.runtime === runtime) pendingCodexSlots.delete(runtime.info.id)
        if (codexSlots.get(runtime.info.id)?.runtime === runtime) codexSlots.delete(runtime.info.id)
      }
    },
    prepareRemove: (runtime, clears) => {
      const owned = codexSlots.get(runtime.info.id)
      if (!owned || owned.runtime !== runtime) return null
      const position = slots.positionOf(owned.slot)
      slots.forgetDurably(runtime.info.id, owned.slot, clears)
      const releaseHome = slots.holdHome(owned.slot)
      const finish = (purge: boolean, stopped: boolean) => {
        // Keep an unknown credential home, or any home whose owner did not
        // stop, protected from another removal for this host's lifetime.
        if (purge && stopped) releaseHome()
        if (codexSlots.get(runtime.info.id) !== owned) return
        codexSlots.delete(runtime.info.id)
        if (purge && !host.hasRuntime(runtime.info.id)) slots.purge(owned.slot)
      }
      return Object.assign(finish, { rollback: () => {
        try { slots.restoreDurably(owned.slot, position) } finally { releaseHome() }
      } })
    },
    remove: async (id) => {
      // The host has unregistered the runtime. Its native ownership wins over
      // an ignored ACP row, and ends even if persisting slot removal fails.
      const owned = codexSlots.get(id)
      if (owned) {
        try { slots.remove(id, true, owned.slot) } finally { codexSlots.delete(id) }
        return
      }
      // An Antigravity account is a registry row, so it is forgotten by
      // `acp-accounts.ts` — which also moves its folder to the Trash.
      if (acpAccounts.slotOf(id)?.removable) {
        await acpAccounts.remove(id)
        return
      }
      throw new Error('This runtime has no registered extra account to remove.')
    },
    // Read off the credential rather than asked of Codex: `account/read`
    // answers an email and a plan, and one email can hold two ChatGPT
    // workspaces — which are two accounts, with two limits, and must keep two
    // rows. The identity is the person *and* the workspace, and only
    // `auth.json` carries both.
    identityOf: (info) => {
      if (!isCodex(info)) return null
      const slot = codexSlotOf(info)
      if (slot?.gateway) return null // Its key is the broker's, not a home's.
      return accountIdentity(slot?.home ?? codexHome)
    },
    ownsSlot: (runtime) => {
      if (!host.ownsRuntime(runtime)) return false
      if (runtime.info.id === CODEX_RUNTIME_ID) return true
      const owned = codexSlots.get(runtime.info.id)
      return owned?.runtime === runtime && slots.find(runtime.info.id) === owned.slot
    },
    identityOrder: (info) => {
      const slot = codexSlotOf(info)
      if (!slot) return null
      const index = slots.of(slot.agent).findIndex(other => other === slot)
      return index < 0 ? null : index
    },
    // The host has resolved the credential and started the loopback gateway;
    // all that is left is telling this account's Codex to use it, which is a
    // file in a home only this module knows the shape of.
    prepare: async (id, resolved) => {
      const slot = codexSlots.get(id)?.slot ?? pendingCodexSlots.get(id)?.slot
      if (!slot?.gateway) return
      writeGatewayConfig(slot.home, resolved.name, resolved.endpoint)
    },
  }
  const isCodex = (info: RuntimeInfo): boolean =>
    info.id === CODEX_RUNTIME_ID || codexSlotOf(info) !== undefined

  // The tool gateway: plugin tools for out-of-process projections (the MCP
  // bridge ACP agents receive). Unix socket; filesystem permissions are the
  // auth. Resolution is by name against the registry as it is now.
  //
  // `callers` is the other half of the correlation token the adapter mints
  // into each bridge's environment: token → the session whose `session/new`
  // spawned that bridge. It is what lets a tool called over MCP say which
  // conversation called it — the same scope Codex's dynamic-tool path has
  // always carried. Only the bridge of the current attachment has its scope.
  // Limits apply to opens that never finish; they cannot evict live callers.
  const callers = new Map<string, BridgeCaller>()
  const callerByHandle = new Map<AgentSession, string>()
  const pendingCallers = new Set<AgentSession>()
  const steeringCallers = new Map<string, BridgeCaller>()
  const claimSteeringCaller = (runtime: string) => (token: string, id: string) => { steeringCallers.set(token, bridgeCallerFor(host, runtime, id)); bounded(steeringCallers) }
  const bounded = <V>(map: Map<string, V>): void => {
    if (map.size > 2000) {
      const oldest = map.keys().next().value
      if (oldest !== undefined) map.delete(oldest)
    }
  }
  const retireCaller = (handle: AgentSession): void => {
    const token = callerByHandle.get(handle)
    if (!token) return
    callerByHandle.delete(handle)
    pendingCallers.delete(handle)
    callers.delete(token)
    gateway.toolsChanged(token)
  }
  const claimCaller = (runtime: string) => (token: string, id: string, handle: AgentSession) => {
    const runtimeKey = runtimeId(runtime)
    const session = sessionId(id)
    retireCaller(handle)
    callerRuntimes.delete(token)
    callerByHandle.set(handle, token)
    const attached = () => callerByHandle.get(handle) === token && host.registry.get(runtimeKey, session)?.live === handle
    callers.set(token, bridgeCallerFor(host, runtime, id, attached))
    if (attached()) {
      gateway.toolsChanged(token)
    } else {
      pendingCallers.add(handle)
      if (pendingCallers.size > 2000) {
        const oldest = pendingCallers.values().next().value
        if (oldest !== undefined) retireCaller(oldest)
      }
    }
  }
  // Which runtime a bridge's token belongs to, known from the moment the
  // open is sent — before the session has an id. The agent spawns the bridge
  // while `session/new` is still in flight, and the bridge asks the gateway
  // for its instructions at its own handshake, so the session-level claim
  // above arrives too late for that question.
  const callerRuntimes = new Map<string, string>()
  const claimOpen = (runtime: string) => (token: string) => {
    callerRuntimes.set(token, runtime)
    bounded(callerRuntimes)
  }
  // Phase 12's own gateway: a Seat's approved external MCP servers, reached
  // through the very same socket and the very same correlation token as the
  // desk's own plugin tools — but gated by `host.ceilingGate`, the identical
  // gate every other tool call answers to, and resolved to a Seat through
  // the registry alone, never inferred from anything a call itself says.
  const mcpBackend = attachmentGateway(() => host, (token) => {
    const caller = callers.get(token)
    return caller?.attached ? caller : undefined
  })
  const socketPath = toolSocketPath(stateDir)
  const gateway = new ToolGateway(socketPath, {
    steerGit: async (caller, params, signal) => {
      const scope = caller ? steeringCallers.get(caller) : undefined
      if (!scope) return host.gitSteering.unclaimed(params)
      return host.gitSteering.handle(scope.runtime, scope.sessionId, params, signal)
    },
    listTools: (caller) => {
      const scope = caller === undefined ? undefined : callers.get(caller)
      if (caller !== undefined && !scope) return []
      return bridgeToolView(gated, scope, host.withheldTools(scope)).tools
    },
    // Read at each bridge's handshake rather than fixed at start: whether
    // the sentence applies depends on which plugins are enabled right now.
    // Nothing for a bridge whose agent's runtime carries the sentence in an
    // instruction layer of its own — Claude Code heard it twice otherwise,
    // once appended to its system prompt and once as the server's own.
    instructions: (caller) => {
      const runtime = caller !== undefined ? (callers.get(caller)?.runtime ?? callerRuntimes.get(caller)) : undefined
      if (caller !== undefined && runtime === undefined) return ''
      if (runtime !== undefined && host.runtimeInfo(runtime)?.capabilities.instructions) return ''
      return host.forgePlane.instructions()
    },
    // Said once per agent per launch: the entry stays until the person removes it.
    tokenless: (agent) => {
      if (agent === undefined || tokenlessWarned.has(agent)) return
      const runtime = acpRuntimes.get(agent)
      if (!runtime) return
      tokenlessWarned.add(agent)
      logger.warn('a tool bridge started from an agent configuration, not a conversation', { agent })
      runtime.emit({ type: 'notice', class: 'info', kind: 'runtime:warning', level: 'warning', message: TOKENLESS_BRIDGE_NOTICE })
    },
    invokeByName: (namespace, name, args, caller, owner, signal, waiting) => caller && steeringCallers.has(caller)
      ? Promise.resolve({ ok: false, error: 'A steering-only caller cannot invoke general tools.' })
      // The bridge's own call: gone when the agent cancels it, the bridge gives up, or its socket closes; and told
      // while a card of the person's for it is open, so the bridge's clock waits only for that.
      : withToolCall({ ...(signal ? { signal } : {}), ...(waiting ? { waiting } : {}) }, () => invokeForBridge(gated, callers, { namespace, name, args, caller, owner }, {
        withheldTools: (scope) => host.withheldTools(scope),
        log: (message, details) => logger.debug(message, details),
      })),
    ...mcpBackend,
  })
  const bridgeEntry = toolBridgeEntry()
  if (bridgeEntry === null) {
    logger.warn('the plugin tool bridge is missing; ACP agents will run without HarnessDesk tools', {
      expected: packagedPath(defaultToolBridgeEntry()),
    })
  }
  if (!gateway.listens) logger.warn('the tool gateway does not listen on this platform yet; agents will run without HarnessDesk tools')
  const toolServer = bridgeEntry && gateway.listens
    ? createToolServer(socketPath, bridgeEntry, join(stateDir, 'run'), {
        log: (message) => logger.warn(message),
      })
    : null

  // The agent registry. `agents.json` in the state directory names ACP
  // agents; each becomes one more runtime in the picker, through the same
  // interface as everything else. Installation and versions belong to the
  // user's package manager — the registry points at a command, it does not
  // manage software. `AgentDirectory` is the same file writable from the
  // interface: the templates it can register are the bridges this build
  // carries and the CLIs that speak ACP themselves.
  const registryUrl = process.env['HARNESSDESK_ACP_REGISTRY_URL'] || ACP_REGISTRY_URL
  const agentRegistry = new AgentRegistryStore(
    join(stateDir, 'agents.json'), (message, details) => logger.child('agents').warn(message, details), registryUrl,
  )
  // Secrets an agent declares are read from the broker when its process
  // starts, so a key stored from the sign-in screen reaches the next run
  // without a restart and never sits in `agents.json`.
  // The public ACP registry: the document is cached beside `agents.json`,
  // and a binary entry's download lands under the same state directory.
  // The env override is for tests and for anyone running a registry of
  // their own.
  const acpRegistry = new AcpRegistry({
    stateDir,
    url: registryUrl,
    warn: (message, details) => logger.child('acp-registry').warn(message, details),
  })
  // An update that could not restart a busy agent leaves its old download
  // behind; so does any update made outside `acp/update`. Nothing runs yet,
  // so every version no row names is collected here, once per start.
  try {
    const removed = acpRegistry.pruneSuperseded(storedAgentPaths(agentRegistry.entries(true), join(stateDir, 'acp-agents')))
    if (removed.length > 0) logger.child('acp-registry').info('superseded agent downloads removed', { removed })
  } catch (error) {
    logger.child('acp-registry').warn('superseded agent downloads were not collected', { error: String(error) })
  }
  // Which copy of each agent answers: the newest on the machine that is new
  // enough, or the pinned one, with the row's own command as the fallback.
  // See `installs/service.ts` for why the row is not trusted to know.
  const installs = new InstallService({
    stateDir,
    store: agentRegistry,
    registryVersion: (id) => acpRegistry.currentVersion(id),
    log: (message, details) => logger.child('installs').info(message, details),
  })
  // More than one account of an ACP agent that keeps one credential — today
  // Antigravity. Unlike Codex this is not a slot under `accounts.ts`: the
  // server keeps its Google token in the keychain unless
  // `AGY_ACP_FORCE_FILE_STORAGE=1` and a `GEMINI_HOME` of its own move it to a
  // file, so an extra account is a second agent row over a folder of its own.
  // See `acp-accounts.ts` for the measurement behind it.
  const acpAccounts = new AcpAccounts({
    store: agentRegistry,
    stateDir,
    ...(options.trashPath ? { trash: options.trashPath } : {}),
    log: (message, details) => logger.child('accounts').info(message, details),
  })
  // The latest runtime built for each agent, so a notice about one of them —
  // a tool server its own configuration composed — reaches its window.
  const acpRuntimes = new Map<string, AcpRuntime>()
  const tokenlessWarned = new Set<string>()
  const buildAcpRuntime = (agent: AcpAgentConfig): AcpRuntime => {
    const executable = installs.executableSpecFor(agent)
    const log = logger.child(agent.id)
    const built = new AcpRuntime({
      ...agent,
      probeSessionsFile: join(stateDir, 'option-probes', `${encodeURIComponent(agent.id)}.jsonl`),
      // Today's name for a row still carrying a retired one, who the agent is
      // signed in as, and where it keeps usage it puts none of on the wire.
      // See `installs/overlay.ts`.
      ...knowledgeOverlay(agent, installs.knowledgeFor(agent), {
        warn: (message, details) => log.warn(message, details),
      }),
      ...unattendedFor(agent, installs.knowledgeFor(agent)),
      // The row as it is stored, so one removed and added again under the same name is another set-up.
      resolveSetup: (cwd) => agentSetup(agentRegistry.entry(agent.id) ?? { ...agent }, installs.knowledgeFor(agent), { env: { ...process.env, ...agent.env } }, cwd),
      // Entries written before templates carried brands have none; the
      // template's is what they would say today. See `templateBrandFor`.
      ...(agent.brand ? {} : templateBrandFor(agent.id) ? { brand: templateBrandFor(agent.id) } : {}),
      ...(agent.id === 'gemini'
        ? {
            pluginToolsAvailableAt: (cwd: string) => geminiTrustsFolder(cwd, { env: { ...process.env, ...agent.env } }),
            pluginToolsProblemAt: (cwd: string) => geminiTrustsFolderStatus(cwd, { env: { ...process.env, ...agent.env } }).unavailable
              ? "Gemini can't read its trusted-folders file, so it can't use board tools. Fix that file and start again."
              : null,
            pluginToolsUnavailable: "Gemini doesn't trust this folder, so it can't use the board. Open Gemini here, run /permissions trust, and start again.",
          }
        : {}),
      ...(executable ? { executable } : {}),
      env: agentEnvironment(socketPath, agent.env, agent.id, developerEnv),
      ...(agentRegistry.managedLaunch(agent.id) ? { launchBaseEnv: agentEnvironment(socketPath, undefined, agent.id, developerEnv) } : {}),
      // Of the desk's own environment, only what this agent may see: no other
      // vendor's keys. Read at every spawn, so the login shell's PATH and an
      // edit to the row's `envAllow` reach the next process. Claude Code's own
      // settings files can choose its provider, so they are read then too.
      // See `agent-env.ts`.
      baseEnv: () => {
        const brand = agent.brand ?? templateBrandFor(agent.id)
        return agentBaseEnvironment(process.env, {
          brand,
          ...agentEnvSettings(agentRegistry.entry(agent.id)),
          agentEnv: agent.env,
          settingsEnv: agentSettingsEnv(brand, { ...process.env, ...agent.env }),
        })
      },
      gitEnvironment: (cwd, caller, path) => host.gitSteering.environment(cwd, caller, path),
      onGitSession: (caller, session) => claimSteeringCaller(agent.id)(caller, session),
      ...(toolServer
        ? { toolServer: {
            ...toolServer,
            onOpen: claimOpen(agent.id),
            onSession: claimCaller(agent.id),
            onRetire: retireCaller,
          } }
        : {}),
      instructions: () => host.forgePlane.instructions(),
      logger: log,
      resolveSecret: (env) => host.credentials.peek(CredentialBroker.secretName(agent.id, env)),
      resolveLaunch: (occasion) => installs.launchFor(agent, occasion, built),
      resolveExecutable: (spec) => installs.executableFor(agent, spec, built),
    })
    acpRuntimes.set(agent.id, built)
    return built
  }
  const agents = new AgentDirectory({
    store: agentRegistry,
    ownsRuntime: (id) => {
      const runtime = acpRuntimes.get(String(id))
      return runtime !== undefined && host.ownsRuntime(runtime)
    },
    build: buildAcpRuntime,
    usageFor: (agent) =>
      localUsageFor(
        { ...agent, accountOf: agentRegistry.entry(agent.id)?.['accountOf'] },
        installs.knowledgeFor(agent),
        (agentId, envName) => host.credentials.peek(CredentialBroker.secretName(agentId, envName)),
        (agentId) => acpRuntimes.get(agentId)?.launchedVersion,
      ),
    registry: acpRegistry,
    installs,
  })

  const host: Host = new Host({
    ...(options.deskWriter ? { deskWriter: options.deskWriter } : {}),
    // Quiet: it is read each time the person comes back, and what it finds is logged by the look that follows.
    refreshPath: (agentMissing) => applyLoginShellPath({ stateDir, agentMissing }).settled,
    ...(native ? { computer, phoneScreen, simulator: {
      diagnose: () => iosEngine.diagnose(),
      devices: () => iosEngine.devices(),
      boot: udid => iosEngine.boot(udid),
      remove: device => iosEngine.remove(device),
      defaultDevice,
      showFrame: udid => iosEngine.frame(udid),
      tapFrame: (udid, x, y, frameId) => iosEngine.tapFrame(udid, x, y, frameId),
    } } : {}),
    leadEnabled: options.leadEnabled === true,
    mobileEnabled: options.mobileEnabled === true,
    headlessMachine: options.headlessMachine === true,
    ...(options.phoneLink ? { phoneLink: options.phoneLink } : {}),
    ...(options.leadMessagesTransport ? { leadMessagesTransport: options.leadMessagesTransport } : {}),
    ...(options.leadHereMs === undefined ? {} : { leadHereMs: options.leadHereMs }),
    ...(options.leadRuntimes ? { leadRuntimes: options.leadRuntimes } : {}),
    logger,
    accounts,
    agents,
    installs,
    state,
    version: options.version ?? '0.1.0',
    extensions,
    proposedApi,
    pluginReload,
    startToolGateway: () => gateway.start(),
    noWindow: !native,
    ...(updates ? { updates } : {}),
    // Minutes between re-asking each agent what it offers; 0 turns the timer
    // off. Cursor adds models server-side; this is how a long-open window
    // hears about them. See docs/runtimes.md.
    ...(process.env['HARNESSDESK_CATALOG_REFRESH_MINUTES'] !== undefined
      ? { catalogRefreshMs: Math.max(0, Number(process.env['HARNESSDESK_CATALOG_REFRESH_MINUTES']) || 0) * 60_000 }
      : {}),
    // A machine with no desktop never falls back to clear bytes: without a cipher of its own it stores nothing.
    ...(options.credentialCipher ? { credentialCipher: options.credentialCipher } : native ? {} : { credentialCipher: unavailableCipher }),
    ...(options.accountOpenExternal ? { accountOpenExternal: options.accountOpenExternal } : {}),
    ...(options.accountCloudUrl ? { accountCloudUrl: options.accountCloudUrl } : {}),
    ...(options.accountStayCloudUrl ? { accountStayCloudUrl: options.accountStayCloudUrl } : {}),
    ...(options.deskName ? { deskName: options.deskName } : {}),
    ...(options.pickDirectory ? { pickDirectory: options.pickDirectory } : {}),
    ...(options.revealPath ? { revealPath: options.revealPath } : {}),
    ...(options.trashPath ? { trashPath: options.trashPath } : {}),
  })

  // The editor plane exists only now, because it needs the host's own roots
  // and broadcasters — and the extension surface had to be built first, so a
  // session started early is not born with an empty tool set. Both halves are
  // told: built-ins run in this process, installed plugins run in the child.
  extensions.setEditorEngine(host.editorPlane)
  // The team plane rides the same wiring: built-ins reach it through the
  // module-level engine, installed plugins by forwarding from the child.
  extensions.setTeamEngine(host.teamPlane)
  // And the forge plane: the seat a publication is signed as, the record of
  // it in the transcript, and the one sentence that tells an agent so.
  extensions.setForgeEngine(host.forgePlane)
  // And the consult plane: `ctx.agents.ask`, one read-only question from a
  // Flow seat to another agent, answered in a hidden conversation.
  extensions.setAgentsEngine(host.consultPlane)
  // And the site gate: an agent's browser call asks the person about a site
  // once, through the host's approvals. Built-ins reach it here; a plugin's
  // own process asks its parent, which answers from this same gate.
  setBrowserAccess(host.browserAccess)
  host.onDispose(() => setBrowserAccess(null))
  // A plugin step that waits for a person is decided by the host's gate, in this process and for every plugin's own.
  setConsentPort(host.consentPort)
  host.onDispose(() => setConsentPort(null))
  // And plugin secrets: the host signs a plugin's request with a secret the
  // person stored for it, for built-ins here and for a plugin's process in
  // the parent that serves its calls. The Lead's name is its presentation's.
  setPluginSecretVault(pluginSecretVault(() => host.credentials, async () => {
    const name = (await host.call('lead/thread/read', {})).settings?.name
    return name ? leadDisplayName(name) : null
  }))
  host.onDispose(() => setPluginSecretVault(null))
  // `ctx.store`: what plugins keep between runs, in the desk's data folder,
  // one store for each project and shared by the project's worktrees.
  setPluginStore(new PluginStore({
    directory: join(stateDir, 'plugin-store'),
    projectOf: consentProject,
    syncDirectory,
    ensureDirectory: (directory) => ensureDirectory(directory),
    onDamaged: (report) => logger.warn('what a plugin kept could not be read; a copy is beside it and the store starts again empty', { ...report }),
  }))
  host.onDispose(() => setPluginStore(null))
  // `ctx.runRecord` reads the record of the project the plugin's call runs in.
  setRunRecordEngine({ read: (query, root) => root ? host.runRecord.read(root, query) : Promise.reject(new Error(RUN_RECORD_NO_PROJECT)) })
  host.onDispose(() => setRunRecordEngine(null))

  // Codex writes its rollouts where the ledger can read them, and meters
  // itself over its own API — so it needs a corpus and no meter.
  // Closed when the desk quits, like everything else it owns: no bridge
  // reaches a Seat's server through a socket the desk has left behind.
  host.onDispose(() => gateway.stop())
  host.registry.onLiveChanged((previous, next) => {
    if (previous) retireCaller(previous)
    if (next && pendingCallers.delete(next)) {
      const token = callerByHandle.get(next)
      if (token) gateway.toolsChanged(token)
    }
  })
  // A plugin enabled, disabled, reloaded or updated while a conversation is
  // open: tell its bridge, which tells the agent (MCP `tools/list_changed`).
  // `extension/log` is chatter, not a change to the tool set. The Seat
  // external-MCP backend has no change signal of its own to hook, so a Seat's
  // approval change still reaches an open conversation only at its next list.
  const unsubscribeToolsChanged = extensions.subscribe((event) => {
    if (
      event.type === 'plugin/added' || event.type === 'plugin/updated' ||
      event.type === 'plugin/removed' || event.type === 'contributions/changed'
    ) gateway.toolsChanged()
  })
  host.onDispose(() => unsubscribeToolsChanged())
  host.bindUsage(runtimeId('codex'), { corpus: 'codex' })

  host.register(
    new CodexRuntime({
      clientName: 'harnessdesk',
      clientVersion: options.version ?? '0.1.0',
      // An explicit path beats discovery; the env form is for shells that
      // start the host for you, the desktop app included.
      binaryPath: options.codexBinaryPath ?? process.env['HARNESSDESK_CODEX_BINARY'] ?? null,
      codexHome: options.codexHome ?? null,
      env: developerEnv,
      baseEnv: () => agentBaseEnvironment(process.env, { brand: 'codex' }),
      gitEnvironment: (cwd, caller, path) => host.gitSteering.environment(cwd, caller, path).then(env => env ? { ...env, HD_TOOLS_SOCKET: toolSocketPath(stateDir) } : undefined),
      onGitSession: (caller, session) => claimSteeringCaller(String(CODEX_RUNTIME_ID))(caller, session),
      logger: logger.child('codex'),
      capabilities: gated,
      instructions: () => host.forgePlane.instructions(),
    }),
  )

  // Every other account of the same Codex. Deliberately no usage corpus: the
  // rollouts under a slot's home ARE the primary's rollouts, one symlink away,
  // and binding the same files twice would bill every session to two accounts.
  // What is genuinely per-account — the rate limits — comes over each
  // process's own `account/rateLimits/read`.
  const agentsLog = logger.child('agents')
  for (const slot of slots.of(CODEX_RUNTIME_ID)) {
    if (host.hasRuntime(runtimeId(slot.id))) {
      agentsLog.warn('an account in accounts.json was ignored', {
        agent: slot.id,
        reason: 'runtime id is already registered',
      })
      continue
    }
    const runtime = codexAccount(slot.id, slot.home, !!slot.gateway)
    host.register(runtime)
    codexSlots.set(slot.id, { slot, runtime })
  }

  // An older version deleted a removed account's folder whole, and Codex then
  // refused every conversation it had recorded through it. Looked for once,
  // beside everything else, and silent when there is nothing to do.
  let stopped = false
  host.onDispose(() => { stopped = true })
  void repairConversationLinks({
    agent: CODEX_RUNTIME_ID, links: codexLinks, stateDir, log: logger.child('accounts'), stopped: () => stopped,
    restore: names => slots.restoreConversations(CODEX_RUNTIME_ID, names),
  }).catch((error: unknown) => {
    if (!stopped) logger.child('accounts').warn('Conversations of removed accounts may still not open. HarnessDesk tries again at the next start.', { error: String(error) })
  })

  // Said again, with the file and what to do, by whatever needs a key.
  void host.credentials.warm().catch(error => agentsLog.warn('saved keys could not be read', { reason: String(error) }))
  for (const agent of agentRegistry.configs()) {
    if (host.hasRuntime(runtimeId(agent.id))) {
      agentsLog.warn('an agent in agents.json was ignored', {
        agent: agent.id,
        reason: 'runtime id is already registered',
      })
      continue
    }
    const local = localUsageFor(
      { ...agent, accountOf: agentRegistry.entry(agent.id)?.['accountOf'] },
      installs.knowledgeFor(agent),
      (agentId, envName) => host.credentials.peek(CredentialBroker.secretName(agentId, envName)),
      (agentId) => acpRuntimes.get(agentId)?.launchedVersion,
    )
    if (local) host.bindUsage(runtimeId(agent.id), local)
    host.register(buildAcpRuntime(agent))
  }

  // The shell's PATH lands after the first ask, and an agent installed where
  // only that PATH looks would stay "not installed" until the app restarted. So
  // when it changes anything, the runtimes that could not find their program, or
  // found it and could not run it, are asked once more. Nothing awaits this;
  // `retryProgramLookup` says why it is safe to run whenever the PATH lands.
  void pathReady.then(() => {
    if (process.env['PATH'] !== pathAtStart) void host.retryProgramLookup().catch((error: unknown) => {
      logger.child('path').warn('asking the missing agents again failed', { error: String(error) })
    })
  })

  // Windows a phone session left fitted when the host or its helper stopped
  // without putting them back go back now. Nothing waits on it.
  if (native) void phoneScreen.restoreLeftovers()

  // Nothing waits on this; it is returned so a test can, and so the shape of
  // the promise is visible to whoever reads the wiring. See `shell-path.ts`.
  return { host, logger, extensions, pathReady }
}

/**
 * Where a registered agent's own numbers sit on this machine.
 *
 * Bound to the CLI the entry actually drives rather than to its id, because
 * the id is the user's to choose — someone who calls their entry `anthropic`
 * still gets a meter, and someone who names an unrelated agent `claude-code`
 * does not get the wrong one.
 *
 * Three fields can say which CLI that is, and only the first two were read
 * here until now: a bridge row names it (`executable`), a row with a sign-in
 * names it (`account.status`), and a row for a CLI that speaks ACP itself
 * names *neither* — its `command` is the CLI, and which agent that is, is
 * the knowledge table's question. So a Gemini registered from a template and
 * a Copilot registered from the registry both came up with a meter case
 * written for them that nothing ever reached, and reported as unmetered with
 * nothing to say why. The knowledge is the same lookup the launch decision
 * makes, so a row cannot be metered as one agent and started as another;
 * `commandName` because the row may spell any of them absolutely, or with
 * Windows's `.exe`.
 *
 * And a row the table has no entry for — Amp's registry adapter, Qwen Code
 * through `npx` — is named by the program it runs (`ownCli`), last, so the
 * table still decides wherever it has something to say.
 */
/**
 * The env var every OpenRouter integration reads its key from. What decides
 * a row gets the OpenRouter meter is that row's *own* configuration — the
 * desk's broker, then the row's own declared environment — never
 * HarnessDesk's own shell: a key exported where the desk itself launched
 * from is not this row's, and treating it as one would attribute one
 * account's spend to every agent that carries no key of its own
 * (docs/usage-dashboard.md, "Where the numbers come from"). Bound to every
 * row that has no stronger meter of its own (Cline's own balance is
 * Cline's, whatever key it also holds), whether or not it has a key yet:
 * the key itself is asked fresh on every read, so a key stored in the
 * broker after this bound — or cleared from it — is honoured on the next
 * read without a rebind, and a row with none makes no request at all.
 */
const OPENROUTER_SECRET_ENV = 'OPENROUTER_API_KEY'

/** The CLI a registered row drives, by the program it names; null when it names none this desk knows how to read. */
const drives = (agent: AcpAgentConfig, known?: Pick<KnownAgent, 'cli'>): string | null => {
  const named = agent.executable?.command ?? agent.account?.status?.command ?? known?.cli.commands[0] ?? ownCli(agent)
  return named ? commandName(named) : null
}
/**
 * Whether the desk may offer an agent for work it starts by itself while nobody is there. Not offered for Claude Code.
 * Told by the program the row drives, never by the name the person gave the row, so a second account is held the same.
 */
export const unattendedFor = (agent: AcpAgentConfig, known?: Pick<KnownAgent, 'cli'>): { readonly unattended?: 'never' } =>
  drives(agent, known) === 'claude' ? { unattended: 'never' } : {}

export const localUsageFor = (
  agent: AcpAgentConfig & { readonly accountOf?: unknown },
  known?: Pick<KnownAgent, 'cli'> | undefined,
  /**
   * The desk's own stored copy of a row's secret, when it has one — the
   * broker `resolveSecret` on the runtime hands the process at launch,
   * asked here the same way so a meter reads exactly what the agent itself
   * would start with, never a value this function invents or asks the
   * person for.
   */
  resolveSecret?: (agentId: string, envName: string) => string | undefined,
  /**
   * The version of a row's agent that will run, asked fresh by the meters
   * whose key lookup depends on it — the runtime's own `launchedVersion`,
   * which is set once the host has read the copy it will start.
   */
  launchedVersion?: (agentId: string) => string | null | undefined,
): { meter?: UsageMeter; corpus?: CorpusKind; root?: string; remote?: RemoteEventsSource; deskTurns?: boolean } | null => {
  // Extra accounts isolate credentials the vendor CLI's meter cannot read.
  // Returning here also avoids binding the fallback OpenRouter meter.
  if (typeof agent.accountOf === 'string') return { deskTurns: true }
  // Where the agent keeps its records is decided by its own environment — a
  // row can move an agent's home to hold a second account — so paths are
  // resolved against what the row adds to the desk's.
  const env = { ...process.env, ...agent.env }
  // A row that isolates an agent with a bare `HOME` — the ordinary way, ahead
  // of any bespoke variable — moves every one of these fallbacks with it: it
  // is what the row's own process resolves `homedir()` to, so it is what
  // reading the row's files by hand has to match (review round 5).
  const home = env['HOME']?.trim() || homedir()
  const records = (corpus: CorpusKind) => ({ corpus, root: corpusRoot(corpus, env, home) })
  const base = ((): { meter?: UsageMeter; corpus?: CorpusKind; root?: string; remote?: RemoteEventsSource; deskTurns?: boolean } => {
  switch (drives(agent, known)) {
    case 'agy_acp_server':
    case 'agy_acp_server.par':
    case 'antigravity':
    case 'agy':
      return {
        meter: new AgyMeter(() => Boolean((resolveSecret?.(agent.id, 'GEMINI_API_KEY') ?? env['GEMINI_API_KEY'])?.trim())),
        deskTurns: true,
      }
    case 'claude':
      return { meter: new ClaudeFileMeter(claudeAccountFile(env['CLAUDE_CONFIG_DIR']?.trim() || home)), ...records('claude') }
    case 'cursor-agent': {
      // Cursor keeps no local transcript (rule 3): its tokens, requests and
      // Value come from its own account-wide usage events, not a corpus. Its
      // events carry no turn boundary at all — a request is not a turn — so
      // turns are the desk's own transcript instead (`deskTurns`).
      // The unified binary may use a different sign-in from the Cursor IDE.
      // Preserve legacy usage through an inconclusive probe or before first launch.
      const usesCursorAccount = () => !isUnifiedGrokVersion(launchedVersion?.(agent.id))
      return { meter: new CursorMeter({ usesCursorAccount }), remote: new CursorEventsSource(agent.id, { usesCursorAccount }), deskTurns: true }
    }
    case 'gemini':
      // A Code Assist sign-in has a quota to read; an API key has none, and
      // what its calls cost is in the chat logs either way.
      return { meter: new GeminiMeter({ env, home }), ...records('gemini') }
    case 'copilot':
      // No corpus reads Copilot's own history; its turns are the desk's own transcript.
      return { meter: new CopilotMeter(), deskTurns: true }
    case 'cline': {
      // `--data-dir` moves Cline's folder; there is no environment variable
      // for it, so a row that runs `cline --data-dir <dir> --acp` is read
      // from there — sign-in and spend together — rather than from whatever
      // `CLINE_DATA_DIR` or the process home holds. `CLINE_DB_DATA_DIR` still
      // wins for the database alone, exactly as `corpusRoot` gives it
      // precedence when there is no override: the two flags name different
      // things, and a row can set one without the other (review round 4).
      const override = clineDataDirOverride({ args: agent.args, cwd: agent.cwd, home })
      if (override === null) return { meter: new ClineMeter({ env }), ...records('cline') }
      const dbDataDir = env['CLINE_DB_DATA_DIR']?.trim()
      return {
        meter: new ClineMeter({ env, dataDir: override }),
        corpus: 'cline',
        root: join(dbDataDir || join(override, 'db'), 'sessions.db'),
      }
    }
    case 'opencode':
      // Zen's balance has no endpoint an API key can read (asked upstream,
      // anomalyco/opencode#10448). Go's limits do — `GET /zen/go/v1/usage`
      // with the Go key — and are not read here yet: that needs a Go
      // subscription to measure against. What OpenCode priced each session
      // at is in its own database either way.
      return records('opencode')
    case 'qwen':
    case 'qwen-code':
      return records('qwen')
    // The registry's `amp-acp` wraps the `amp` CLI, whose own `amp usage`
    // answers for the account both of them are signed in as.
    case 'amp':
    case 'amp-acp':
      return { meter: new AmpMeter({ env }), deskTurns: true }
    // DeepSeek Harness authenticates with a provider key, never a browser
    // sign-in (`agent-registry.ts`'s `dsh` entry); its prepaid balance is
    // DeepSeek's own API, kept a separate meter from any local records
    // because none exist here yet for it. Bound by runtime, not by a base
    // URL check.
    case 'dsh':
      return {
        meter: new DeepSeekMeter({
          env,
          key: () => resolveSecret?.(agent.id, 'DEEPSEEK_API_KEY'),
          version: () => launchedVersion?.(agent.id),
          alsoAt: agent.secrets?.find((secret) => secret.env === 'DEEPSEEK_API_KEY')?.alsoAt ?? [],
        }),
        deskTurns: true,
      }
    default:
      // No meter, no corpus — this agent has nothing else here at all. Its
      // turns are still worth knowing, and the desk's own transcript is the
      // one source that never needed to know which CLI this was.
      return { deskTurns: true }
  }
  })()
  // OpenRouter is never a CLI of its own — any agent above can be pointed at
  // it — so this is decided after the switch, and only fills in where
  // nothing above already found a stronger, agent-specific source: a row
  // whose own meter is Cline's or Amp's balance keeps that meter even when
  // the same row also carries an OpenRouter key for its model calls, because
  // that balance is a different account's money than the key's.
  if (!base.meter) {
    return {
      ...base,
      meter: new OpenRouterMeter({
        key: () => (resolveSecret?.(agent.id, OPENROUTER_SECRET_ENV) ?? agent.env?.[OPENROUTER_SECRET_ENV])?.trim(),
      }),
    }
  }
  return base
}

/**
 * The CLI a row runs when nothing else names it: the program itself, or — for
 * a registry row that runs its agent through a package runner — the package.
 * `npx -y @qwen-code/qwen-code@0.24.0 --acp` runs `qwen-code`. The knowledge
 * table is asked first; this is for the agents it has no entry for, whose
 * meter would otherwise be written and never reached.
 */
export const ownCli = (agent: Pick<AcpAgentConfig, 'command' | 'args'>): string | null => {
  const program = commandName(agent.command)
  if (!RUNNERS.has(program)) return program || null
  const args = agent.args ?? []
  const spec = args.find((arg, index) => !arg.startsWith('-') && !(index === 0 && (arg === 'dlx' || arg === 'exec')))
  if (!spec) return null
  // `@scope/name@1.2.3` and `name@1.2.3` both name the package before the version.
  const unversioned = spec.startsWith('@') ? spec.replace(/^(@[^/]+\/[^@]+)@.*$/, '$1') : spec.replace(/@.*$/, '')
  return unversioned.split('/').pop() || null
}

const RUNNERS = new Set(['npx', 'bunx', 'pnpx', 'pnpm', 'yarn', 'bun'])

/**
 * Loads the built-in plugins and schedules installed ones for `Host.start()`.
 *
 * Separate from construction so tests can skip it, and ordered so a built-in id
 * cannot be shadowed by an installed plugin claiming the same name.
 */
export const loadBuiltinPlugins = async ({ host, extensions, platform = process.platform, release }: {
  readonly host: Pick<Host, 'loadInstalledPluginsOnStart'>
  readonly extensions: SupervisedExtensionHost
  readonly platform?: string
  readonly release?: string
}): Promise<void> => {
  const platformProblems = new Map([
    ['computer', computerPlatformProblem(platform, release)],
    ['simulator', iosPlatformProblem(platform)],
  ])
  for (const plugin of builtinPlugins) {
    await extensions.loadBuiltin(plugin, platformProblems.get(plugin.manifest.id))
  }
  host.loadInstalledPluginsOnStart((configFor) => extensions.loadInstalledPlugins(configFor))
}
