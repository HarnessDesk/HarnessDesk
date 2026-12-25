import { withComputerRemoteInvocations, currentComputerRemoteInvocation } from '@harnessdesk/cordis-host'
import { isObject, type ComputerCapability } from '@harnessdesk/protocol'
import { AsyncLocalStorage } from 'node:async_hooks'
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { createInterface } from 'node:readline'
import { dirname } from 'node:path'

import {
  ExtensionKernel,
  install,
  uninstall,
  rollback,
  checkInstalled,
  fetchPluginIndex,
  iosReplyTimeoutMs, computerReplyTimeoutMs, currentIosInvocation, withIosInvocation, type IosCapability,
  setBrowserEngine,
  setBrowserSettings,
  setSystemHandOff,
  setBrowserFiles,
  setBrowserAccess,
  currentBrowserIdentity,
  setEditorEngine,
  setAppEngine,
  answerAppCall,
  setTeamEngine,
  setAgentsEngine,
  setForgeEngine,
  setCapabilityBroker,
  setConsentEngine,
  setProjectConfigEngine,
  setRunRecordEngine,
  withCallingPlugin,
  withUpstreamConsent,
  capabilityWorkMs,
  runBrowserInvocation,
  PermissionDenied,
  type BrowserEngine,
  type CapabilityRequest,
  type ProgramOutput,
  type EditorEngine,
  type TeamEngine,
  type AgentsEngine,
  type ForgeEngine,
  type ForgeScope,
} from '@harnessdesk/cordis-host'
import {
  boundHookFailure,
  EXTENSION_PROTOCOL_VERSION,
  isHostRequest,
  isHostResponse,
  type ChildToHostMessage,
  type ChildToHostMethods,
  type PluginHostMethods,
  type PluginHostNotification,
} from '@harnessdesk/extension-protocol'
import type { PluginPermissions } from '@harnessdesk/protocol'
import { consentDeadline } from '@harnessdesk/protocol'
import type { PluginWork } from '@harnessdesk/cordis-host'

/**
 * A plugin host process.
 *
 * This is the only place third-party plugin code ever runs, and each process
 * runs exactly one plugin: `host/hello` binds it, and it refuses to load
 * anything else. It owns a real `ExtensionKernel`, serves the extension
 * protocol over stdio, and holds nothing else: no window, no wire server, no
 * credential, no path to one. A plugin that calls `process.exit` takes this
 * process down and nothing more — the parent notices the exit and restarts.
 *
 * One process is never bound: the installer. It inspects, installs and
 * removes packages, which never imports their code, and it refuses to load a
 * plugin. See docs/plugin-isolation.md.
 *
 * stdout carries protocol lines only; the kernel's own logging goes to
 * stderr, where the parent forwards it to the diagnostics log.
 */

/**
 * Probe mode: the parent asking whether this runtime confines a plugin
 * (`probePluginRuntime` in confinement.ts). Everything above has loaded, so
 * the grants cover the whole module graph; what follows tries the three
 * things a confined process must be refused, answers in one line, and exits.
 */
const probeAt = process.argv.indexOf('--probe')
if (probeAt !== -1) {
  const errorCode = (error: unknown): string => String((error as { code?: unknown } | null)?.code ?? 'ERR')
  const report: Record<string, string> = { version: process.version }
  try {
    readFileSync(process.argv[probeAt + 2] ?? '')
    report['fs'] = 'read'
  } catch (error) {
    report['fs'] = errorCode(error)
  }
  try {
    execFileSync(process.execPath, ['--version'], { stdio: 'ignore' })
    report['spawn'] = 'ran'
  } catch (error) {
    report['spawn'] = errorCode(error)
  }
  // The sandbox probe (sandbox.ts) also asks for a write, a listing of a
  // folder outside the grants and a signal to the parent: the permission
  // model's probe never passes the write target and ignores the rest.
  if (process.argv[probeAt + 3]) {
    try {
      writeFileSync(process.argv[probeAt + 3]!, 'written')
      report['write'] = 'wrote'
    } catch (error) {
      report['write'] = errorCode(error)
    }
    try {
      readdirSync(dirname(process.argv[probeAt + 2] ?? ''))
      report['list'] = 'listed'
    } catch (error) {
      report['list'] = errorCode(error)
    }
    try {
      process.kill(process.ppid, 0)
      report['signal'] = 'sent'
    } catch (error) {
      report['signal'] = errorCode(error)
    }
  }
  report['net'] = await new Promise<string>((resolve) => {
    try {
      const socket = connect(Number(process.argv[probeAt + 1]), '127.0.0.1')
      socket.once('connect', () => {
        socket.destroy()
        resolve('connected')
      })
      socket.once('error', (error) => resolve(errorCode(error)))
    } catch (error) {
      resolve(errorCode(error))
    }
  })
  process.stdout.write(`HARNESSDESK_PLUGIN_PROBE ${JSON.stringify(report)}\n`)
  process.exit(0)
}

/**
 * Signals are outside Node's permission model, so a confined process could
 * still stop or kill any other process of the same user. Before any plugin
 * code loads, a confined process may signal only itself; asking whether a
 * process exists (signal 0) stays allowed, since it changes nothing.
 * `process.kill` reaches the system through `process._kill`, so guarding that
 * one covers both, and it can be neither reassigned nor redefined. The
 * permission model already refuses `process.binding`, the other way in.
 */
if ((process as { permission?: unknown }).permission) {
  const signalling = process as unknown as { _kill: (pid: number, signal: number) => number }
  const raw = signalling._kill
  Object.defineProperty(process, '_kill', {
    value: (pid: number, signal: number): number => {
      if (Number(pid) !== process.pid && signal !== 0) {
        throw Object.assign(new Error('A plugin process cannot signal another process.'), { code: 'ERR_ACCESS_DENIED' })
      }
      return raw.call(process, pid, signal)
    },
    writable: false,
    configurable: false,
    enumerable: false,
  })
}

const log = (level: string, message: string, details?: unknown): void => {
  process.stderr.write(
    `${JSON.stringify({ level, message, ...(details === undefined ? {} : { details }) })}\n`,
  )
}

const iosArguments = <T extends readonly unknown[]>(input: T): T => {
  const args = [...input]
  while (args.length && args.at(-1) === undefined) args.pop()
  return args as unknown as T
}
const remoteIos: IosCapability = {
  devices: (...args) => askHost('ios/call', { invocation: currentIosInvocation(), call: { method: 'devices', args: iosArguments(args) } }) as ReturnType<IosCapability['devices']>,
  diagnose: (...args) => askHost('ios/call', { invocation: currentIosInvocation(), call: { method: 'diagnose', args: iosArguments(args) } }) as ReturnType<IosCapability['diagnose']>,
  frame: (...args) => askHost('ios/call', { invocation: currentIosInvocation(), call: { method: 'frame', args: iosArguments(args) } }) as ReturnType<IosCapability['frame']>,
  getAppearance: (...args) => askHost('ios/call', { invocation: currentIosInvocation(), call: { method: 'getAppearance', args: iosArguments(args) } }) as ReturnType<IosCapability['getAppearance']>,
  setAppearance: (...args) => askHost('ios/call', { invocation: currentIosInvocation(), call: { method: 'setAppearance', args: iosArguments(args) } }) as ReturnType<IosCapability['setAppearance']>,
  booted: (...args) => askHost('ios/call', { invocation: currentIosInvocation(), call: { method: 'booted', args: iosArguments(args) } }) as ReturnType<IosCapability['booted']>,
  boot: (...args) => askHost('ios/call', { invocation: currentIosInvocation(), call: { method: 'boot', args: iosArguments(args) } }) as ReturnType<IosCapability['boot']>,
  install: (...args) => askHost('ios/call', { invocation: currentIosInvocation(), call: { method: 'install', args: iosArguments(args) } }) as ReturnType<IosCapability['install']>,
  launch: (...args) => askHost('ios/call', { invocation: currentIosInvocation(), call: { method: 'launch', args: iosArguments(args) } }) as ReturnType<IosCapability['launch']>,
  terminate: (...args) => askHost('ios/call', { invocation: currentIosInvocation(), call: { method: 'terminate', args: iosArguments(args) } }) as ReturnType<IosCapability['terminate']>,
  openUrl: (...args) => askHost('ios/call', { invocation: currentIosInvocation(), call: { method: 'openUrl', args: iosArguments(args) } }) as ReturnType<IosCapability['openUrl']>,
  screenshot: (...args) => askHost('ios/call', { invocation: currentIosInvocation(), call: { method: 'screenshot', args: iosArguments(args) } }) as ReturnType<IosCapability['screenshot']>,
  tap: (...args) => askHost('ios/call', { invocation: currentIosInvocation(), call: { method: 'tap', args: iosArguments(args) } }) as ReturnType<IosCapability['tap']>,
  interact: (...args) => askHost('ios/call', { invocation: currentIosInvocation(), call: { method: 'interact', args: iosArguments(args) } }) as ReturnType<IosCapability['interact']>,
}
const remoteComputer: ComputerCapability = {
  apps:(...args)=>askHost('computer/call',{invocation:currentComputerRemoteInvocation(),call:{method:'apps',args:iosArguments(args)}}) as ReturnType<ComputerCapability['apps']>,
  open:(...args)=>askHost('computer/call',{invocation:currentComputerRemoteInvocation(),call:{method:'open',args:iosArguments(args)}}) as ReturnType<ComputerCapability['open']>,
  screenshot:(...args)=>askHost('computer/call',{invocation:currentComputerRemoteInvocation(),call:{method:'screenshot',args:iosArguments(args)}}) as ReturnType<ComputerCapability['screenshot']>,
  read:(...args)=>askHost('computer/call',{invocation:currentComputerRemoteInvocation(),call:{method:'read',args:iosArguments(args)}}) as ReturnType<ComputerCapability['read']>,
  interact:(...args)=>askHost('computer/call',{invocation:currentComputerRemoteInvocation(),call:{method:'interact',args:iosArguments(args)}}) as ReturnType<ComputerCapability['interact']>,
}
const kernel = new ExtensionKernel({
  computerEngine: remoteComputer,
  iosEngine: remoteIos,
  // The parent decided before it started this process; this is the same
  // answer, held here too.
  proposedApiAllowed: () => bound?.proposedApi === true,
  logger: {
    debug: (message, details) => log('debug', message, details),
    info: (message, details) => log('info', message, details),
    warn: (message, details) => log('warn', message, details),
    error: (message, details) => log('error', message, details),
  },
})

const send = (message: ChildToHostMessage): void => {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

const notify = (notification: PluginHostNotification): void => {
  send({ notification })
}

// ------------------------------------------------------- asking the parent

const hostPending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>()
let nextHostRequest = 0
const HOST_REQUEST_TIMEOUT_MS = 30_000
/**
 * The browser requests that may wait on the person, not on the parent: an
 * answer about a site, the browser handed back, and every page operation of
 * an agent's call, which the parent holds to the person's say itself. The
 * parent holds each to its own deadline and holds the call's open meanwhile;
 * this one only has to outlast it.
 */
const PERSON_METHODS: ReadonlySet<string> = new Set([
  'browser/access',
  'browser/takeover',
  'browser/ensure',
  'browser/send',
  'browser/events',
  'browser/close',
  'browser/handoff',
])
const PERSON_REPLY_TIMEOUT_MS = 35 * 60_000
/** Copying a large file into the artifact store is the host's work, and can take minutes. */
const ARTIFACT_PUT_TIMEOUT_MS = 15 * 60_000
let requestTimeoutScale = 1

const askHost = <M extends keyof ChildToHostMethods>(
  method: M,
  params: ChildToHostMethods[M]['params'],
): Promise<ChildToHostMethods[M]['result']> =>
  new Promise((resolve, reject) => {
    const id = ++nextHostRequest
    // These speak for the conversation of a call the host made, so they say which call: what one left running when it
    // ended is told from the next one's.
    const lease = /^(?:agents|forge|team)\//.test(method) ? capabilityLease.getStore() : undefined
    if (lease !== undefined) params = { ...params, lease }
    const ios = method === 'ios/call' ? params as ChildToHostMethods['ios/call']['params'] : undefined
    const computer = method === 'computer/call' ? params as ChildToHostMethods['computer/call']['params'] : undefined
    const capability = method === 'capability/call' ? (params as ChildToHostMethods['capability/call']['params']).call : undefined
    // A computer call can wait for the person's approval before it works, so
    // it is held to its own end-to-end bound rather than the generic one.
    const consent = method === 'consent/request' ? params as ChildToHostMethods['consent/request']['params'] : undefined
    // Another plugin's tool is held to its own deadline by the parent, and any step of it may wait on the person: with a
    // deadline of its own here, a call answered late would read as one that never ran.
    if (method === 'plugins/call') {
      hostPending.set(id, { resolve: resolve as (value: unknown) => void, reject })
      send({ request: id, method, params })
      return
    }
    const timeoutMs = (ios ? iosReplyTimeoutMs(ios.call) : computer ? computerReplyTimeoutMs(computer.call) : capability ? capabilityReplyTimeoutMs(capability) : consent ? consentReplyTimeoutMs(consent.deadline) : PERSON_METHODS.has(method) ? PERSON_REPLY_TIMEOUT_MS : method === 'artifacts/put' ? ARTIFACT_PUT_TIMEOUT_MS : HOST_REQUEST_TIMEOUT_MS) * requestTimeoutScale
    const timer = setTimeout(() => {
      hostPending.delete(id)
      reject(new Error(`The host did not answer ${method} in time.`))
    }, timeoutMs)
    hostPending.set(id, {
      resolve: (value) => {
        clearTimeout(timer)
        resolve(value as ChildToHostMethods[M]['result'])
      },
      reject: (error) => {
        clearTimeout(timer)
        reject(error)
      },
    })
    send({ request: id, method, params })
  })

/**
 * A consent request waits on the person until the step's deadline, which the
 * parent holds it to; this end only has to outlast that.
 */
const consentReplyTimeoutMs = (deadline: number | string | undefined): number => {
  const until = (consentDeadline(deadline, Date.now()) ?? Date.now()) - Date.now()
  return Math.max(0, until) + 60_000
}

/**
 * How long a plugin's own reach may take before this process stops waiting.
 * The parent holds each operation to its own deadline; this one only has to
 * outlast it, so a command given a long timeout is not cut off here first.
 */
const capabilityReplyTimeoutMs = (call: CapabilityRequest): number =>
  call.kind === 'fs' ? HOST_REQUEST_TIMEOUT_MS : capabilityWorkMs(call) + 15_000

/**
 * A command or a context read runs with the browser identity the parent
 * minted for it, as a tool call does, so a page it opens goes through the
 * parent like any other. Without one it runs as before.
 */
const withBrowser = <T>(identity: { readonly invocation: string; readonly profile: string } | undefined, run: () => Promise<T>): Promise<T> =>
  identity ? runBrowserInvocation(identity, run) : run()

/**
 * The lease of the invocation a plugin's code is running for, minted by the
 * parent and handed in with the invocation. Background work carries none, or
 * one that has ended, and the parent serves it in the open workspace.
 */
const capabilityLease = new AsyncLocalStorage<string | undefined>()
const withCapabilityLease = <T>(lease: string | undefined, body: () => T): T => capabilityLease.run(lease, body)
/** Page calls under way, by the host's name for each: `app/cancel` aborts one. */
const appCalls = new Map<string, AbortController>()

/** Who takes what a program writes, by the name its call was given (`program/output`). */
const programOutputs = new Map<string, ProgramOutput>()
let nextProgramOutput = 0

const DENIED = /^Permission denied: ([^\n]+?) — ([\s\S]*)$/

/**
 * `ctx.fs`, `ctx.http`, `ctx.shell` and `ctx.android` for the plugin in this
 * process. This process has no disk, network or programs of its own: the
 * parent runs every call with the grants the person agreed to. A refusal
 * comes back as the same `PermissionDenied` the host would have thrown, so
 * a tool's caller reads it exactly as before.
 */
setCapabilityBroker({
  async call(call, take) {
    const lease = capabilityLease.getStore()
    const output = take && call.kind === 'programs' ? `output-${++nextProgramOutput}` : undefined
    if (output !== undefined) programOutputs.set(output, take!)
    try {
      return await askHost('capability/call', { ...(lease === undefined ? {} : { lease }), call: call.kind === 'programs' && output !== undefined ? { ...call, output } : call })
    } catch (error) {
      const denied = error instanceof Error ? DENIED.exec(error.message) : null
      if (denied) throw new PermissionDenied(denied[1]!, denied[2]!)
      throw error
    } finally {
      if (output !== undefined) programOutputs.delete(output)
    }
  },
})

/**
 * `ctx.browser` for plugins in this process, when the parent has a page of
 * its own: every DevTools call is forwarded, so the tool drives the pane in
 * the window. Installed only when `host/hello` says the parent can.
 */
const remoteBrowserEngine: BrowserEngine = {
  async ensure(identity) {
    if (!identity) throw new Error('A browser request needs a live invocation.')
    const invocation = identity.invocation
    await askHost('browser/ensure', { invocation })
    return {
      send: (method, params) =>
        askHost('browser/send', { invocation, method, ...(params ? { params } : {}) }),
      // Console and network are events, and events are pulled across this
      // boundary rather than pushed — see `ChildToHostMethods`.
      drain: () => askHost('browser/events', { invocation }),
    }
  },
  async close(identity) {
    if (identity?.invocation === 'host-shutdown') return
    if (!identity) throw new Error('A browser request needs a live invocation.')
    await askHost('browser/close', { invocation: identity.invocation })
  },
}

/**
 * `ctx.editor` for plugins in this process: every verb forwarded to the
 * parent, which owns the plane and pushes it to whatever windows exist.
 *
 * Unlike the browser engine there is no local alternative to fall back to
 * and no `inlineBrowser`-style flag gating it. A plugin host always has a
 * parent — that is what it is — and a parent that cannot serve these answers
 * with an error the plugin can read, rather than this end pretending.
 */
const remoteEditorEngine: EditorEngine = {
  // The `null` these resolve to is the protocol's "nothing to say", not a
  // value: swallowed here so the engine's own signature stays `void`.
  open: async (path, pluginId) => void (await askHost('editor/open', { path, pluginId })),
  applyEdits: (path, edits, pluginId) => askHost('editor/applyEdits', { path, edits, pluginId }),
  decorate: async (path, decorations, pluginId) =>
    void (await askHost('editor/decorate', { path, decorations, pluginId })),
  close: async (path) => void (await askHost('editor/close', { path })),
  // Pulled across this boundary for the reason browser events are, and per
  // caller for the reason on `EditorEngine.drain`.
  drain: (pluginId) => askHost('editor/events', { pluginId }),
}

setEditorEngine(remoteEditorEngine)

/**
 * `ctx.app.post` in this process: the event goes to the parent, which knows
 * which pages are open and delivers it to this plugin's alone. The plugin it
 * names is ignored there; the pipe says who is speaking.
 */
setAppEngine({
  post: async (_pluginId, name, data) => (await askHost('app/post', { name, data })).delivered,
})

/**
 * `ctx.team` for plugins in this process: every verb forwarded to the
 * parent, which owns the board and routes the messages. Like the editor
 * plane there is no local fallback and no flag — a claim decided in this
 * process would be exactly the lock-file race the host exists to prevent.
 */
const remoteTeamEngine: TeamEngine = {
  board: (scope) => askHost('team/board', { scope }),
  addIntent: (args, scope) => askHost('team/addIntent', { scope, ...args }),
  claim: (intent, scope, files) => askHost('team/claim', { scope, intent, ...(files ? { files } : {}) }),
  claimNext: (scope, files) => askHost('team/claimNext', { scope, ...(files ? { files } : {}) }),
  awaitWork: (scope, options) => askHost('team/awaitWork', { scope, ...options }),
  awaitMember: (scope, options) => askHost('team/awaitMember', { scope, ...options }),
  conflicts: (paths, scope) => askHost('team/conflicts', { scope, paths }),
  complete: (intent, args, scope) => askHost('team/complete', { scope, intent, ...args }),
  commitWork: (intent, message, scope) => askHost('team/commitWork', { scope, intent, message }),
  runCheck: (intent, args, scope) => askHost('team/runCheck', { scope, intent, ...args }),
  release: (intent, args, scope) => askHost('team/release', { scope, intent, ...args }),
  handoff: (intent, scope) => askHost('team/handoff', { scope, intent }),
  status: (scope) => askHost('team/status', { scope }),
  send: (args, scope) => askHost('team/send', { scope, ...args }),
  reviewCandidates: (intent, scope) => askHost('team/reviewCandidates', { scope, intent }),
  recordReview: (input, scope) => askHost('team/recordReview', { scope, ...input }),
  // The input crosses whole: the parent's engine is the one that refuses a key it may not carry.
  raiseFinding: (input, scope) => askHost('team/raiseFinding', { scope, input }),
  repairFinding: (input, scope) => askHost('team/repairFinding', { scope, input }),
  decideFinding: (input, scope) => askHost('team/decideFinding', { scope, input }),
  listFindings: (input, scope) => askHost('team/listFindings', { scope, input }),
  notify: (input, scope) => askHost('team/notify', { scope, ...input }),
}

setTeamEngine(remoteTeamEngine)

/**
 * `ctx.agents` for plugins in this process: the question crosses to the
 * parent, which owns the seats, the Flow gate and the asked conversation. The
 * scope's `signal` stays behind (it is non-enumerable); the parent cancels the
 * consult by the invocation it dispatched.
 */
const remoteAgentsEngine: AgentsEngine = {
  ask: (input, scope) => askHost('agents/ask', { scope, agent: input.agent, question: input.question, context: input.context }),
}

setAgentsEngine(remoteAgentsEngine)

/**
 * `ctx.consent` for the plugin in this process. The person's say, the
 * project's policy and every token live with the parent, which answers for
 * the tool call the lease names; this process only carries the question and
 * the token. With no lease there is no call to answer for, and the parent
 * says no.
 */
setConsentEngine({
  request: (input) => {
    const lease = capabilityLease.getStore()
    return askHost('consent/request', { ...(lease === undefined ? {} : { lease }), ...input })
  },
  use: (token, spend) => {
    const lease = capabilityLease.getStore()
    return askHost('consent/use', { ...(lease === undefined ? {} : { lease }), token, ...spend })
  },
})

/**
 * `ctx.config` for the plugin in this process. The parent knows which copy
 * is installed and which project the call runs in, so it reads the project's
 * file and answers; this process is told only the settings.
 */
setProjectConfigEngine({
  get: () => {
    const lease = capabilityLease.getStore()
    return askHost('config/get', lease === undefined ? {} : { lease })
  },
})

/**
 * `ctx.runRecord` for the plugin in this process. The record lives with the
 * host; the parent checks the proposal and the grant again and reads the
 * project the lease's call runs in, so the folder this side saw is not sent.
 */
setRunRecordEngine({
  read: (query) => {
    const lease = capabilityLease.getStore()
    return askHost('runRecord/read', { ...(lease === undefined ? {} : { lease }), query })
  },
})

/** `ctx.forge` for plugins in this process: the seat and the record live with the host, so every verb crosses. */
const suggestionForgeLease = new AsyncLocalStorage<string | undefined>()
const forgeScope = (scope: ForgeScope) => {
  const forgeLease = suggestionForgeLease.getStore()
  return forgeLease === undefined ? scope : { ...scope, forgeLease }
}
const remoteForgeEngine: ForgeEngine = {
  push: (args, scope) => askHost('forge/push', { args, scope: forgeScope(scope) }),
  pullRequest: {
    create: (args, scope) => askHost('forge/create', { args, scope: forgeScope(scope) }),
    update: (args, scope) => askHost('forge/update', { args, scope: forgeScope(scope) }),
    merge: (args, scope) => askHost('forge/merge', { args, scope: forgeScope(scope) }),
  },
  review: (args, scope) => askHost('forge/review', { args, scope: forgeScope(scope) }),
  comment: (args, scope) => askHost('forge/comment', { args, scope: forgeScope(scope) }),
  repository: scope => askHost('forge/repository', { args: {}, scope: forgeScope(scope) }),
  associatedPullRequest: scope => askHost('forge/associatedPullRequest', { args: {}, scope: forgeScope(scope) }),
  record: (args, scope) => askHost('forge/record', { args, scope: forgeScope(scope) }),
  attribute: (args, scope) => askHost('forge/attribute', { args, scope: forgeScope(scope) }),
  reviewThreads: (args, scope) => askHost('forge/reviewThreads', { args, scope: forgeScope(scope) }),
  settleThread: (args, scope) => askHost('forge/settleThread', { args, scope: forgeScope(scope) }),
  seat: (scope) => askHost('forge/seat', { scope: forgeScope(scope) }),
  identity: (scope) => askHost('forge/identity', { scope: forgeScope(scope) }),
  publish: async (reference, scope) => void (await askHost('forge/publish', { scope: forgeScope(scope), reference })),
  publicationAllowed: (scope) => askHost('forge/publicationAllowed', { scope: forgeScope(scope) }),
}

setForgeEngine(remoteForgeEngine)

// ------------------------------------------------------- jobs and artifacts

/**
 * `ctx.jobs` and `ctx.artifacts` in this process: forwarded, holding no
 * policy. The parent answers for this process's own plugin, whatever the
 * plugin argument here says, and takes a start's conversation and starter
 * from the lease of the call it belongs to.
 */
const leaseParams = (): { lease?: string } => {
  const lease = capabilityLease.getStore()
  return lease === undefined ? {} : { lease }
}
const remoteWork: PluginWork = {
  startJob: (_plugin, request) => askHost('jobs/start', {
    ...leaseParams(), kind: request.kind,
    ...(request.input !== undefined ? { input: request.input } : {}),
    ...(request.waitMs !== undefined ? { waitMs: request.waitMs } : {}),
  }),
  // An agent's read names its lease, and the parent takes the reader from there: the reader given here is not sent.
  jobStatus: (_plugin, jobId, read) => askHost('jobs/status', {
    jobId,
    ...(read ? { ...leaseParams(), agent: true } : {}),
    ...(read?.waitMs !== undefined ? { waitMs: read.waitMs } : {}),
    ...(read?.wholeLog ? { wholeLog: true } : {}),
  }),
  listJobs: () => askHost('jobs/list', {}),
  stopJob: (_plugin, jobId, agent) => askHost('jobs/stop', { jobId, ...(agent ? { ...leaseParams(), agent: true } : {}) }),
  jobProgress: async (_plugin, jobId, progress) => { await askHost('jobs/progress', { jobId, progress }) },
  jobLog: async (_plugin, jobId, line) => { await askHost('jobs/log', { jobId, line }) },
  putArtifact: (_plugin, request) => {
    const { bytes, ...rest } = request
    return askHost('artifacts/put', {
      ...leaseParams(),
      spec: { ...rest, ...(bytes ? { bytes: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64') } : {}) },
    })
  },
  listArtifacts: (_plugin, filter) => askHost('artifacts/list', { ...(filter?.kind ? { kind: filter.kind } : {}), ...(filter?.job ? { job: filter.job } : {}) }),
  openArtifact: async (_plugin, reference, range) =>
    new Uint8Array(Buffer.from(await askHost('artifacts/open', { reference, ...(range?.offset !== undefined ? { offset: range.offset } : {}), ...(range?.length !== undefined ? { length: range.length } : {}) }), 'base64')),
}
kernel.setPluginWork(remoteWork)

/** `ctx.notify` for the plugin in this process: the note crosses to the parent, which sends it under the plugin's name. */
kernel.setPluginNotes((_owner, note) => askHost('notify/send', note))

/** `ctx.plugins` for the plugin in this process: the parent makes the call, or says why not. */
kernel.setPluginCalls({
  call: (_owner, request) => askHost('plugins/call', { ...leaseParams(), ...request }),
  status: (_owner, plugin) => askHost('plugins/status', { plugin }),
})

/** The jobs this process runs now, by id, so `job/cancel` reaches the right signal. */
const runningJobs = new Map<string, AbortController>()

const snapshot = (): void => {
  const plugins = kernel.plugins()
  notify({
    kind: 'snapshot',
    plugins,
    contributions: plugins.flatMap((plugin) => plugin.contributions),
  })
}

// Every kernel event travels up, followed by the new complete truth, so the
// parent's synchronous `list()` cache can never drift for more than a frame.
kernel.subscribe((event) => {
  notify({ kind: 'event', event })
  snapshot()
})

/** The plugin this process runs; null until `host/hello`, and for the installer. */
interface Bound {
  readonly id: string
  readonly directory: string
  readonly permissions?: PluginPermissions
  readonly proposedApi?: boolean
}
let bound: Bound | null = null
let greeted = false

const onlyInstaller = (what: string): void => {
  if (bound) throw new Error(`This process runs ${bound.id}; it does not ${what}.`)
}
const onlyBound = (pluginId?: string): Bound => {
  if (!bound) throw new Error('The installer process runs no plugin.')
  if (pluginId !== undefined && pluginId !== bound.id) throw new Error(`This process runs ${bound.id}, not ${pluginId}.`)
  return bound
}

type Handlers = {
  [K in keyof PluginHostMethods]: (
    params: PluginHostMethods[K]['params'],
  ) => Promise<PluginHostMethods[K]['result']> | PluginHostMethods[K]['result']
}

const handlers: Handlers = {
  'host/hello': (params) => {
    if (params.protocolVersion !== EXTENSION_PROTOCOL_VERSION) {
      throw new Error(
        `This plugin host speaks extension protocol ${EXTENSION_PROTOCOL_VERSION}, ` +
          `not ${params.protocolVersion}. The build is inconsistent; reinstall.`,
      )
    }
    if (greeted) throw new Error('This plugin host has already been greeted.')
    greeted = true
    if (params.plugin) bound = params.plugin
    if (params.confined) {
      // Under the permission model this process can start no Chrome and
      // hand nothing to the OS: the parent does both, for every placement.
      setBrowserEngine(remoteBrowserEngine, { everyPlacement: true })
      setSystemHandOff(async (url) => {
        const identity = currentBrowserIdentity(true)!
        await askHost('browser/handoff', { invocation: identity.invocation, url })
      })
      setBrowserFiles({
        savePdf: (data, name) => askHost('browser/savePdf', { invocation: currentBrowserIdentity(true)!.invocation, data, name }),
        missing: (paths) => askHost('browser/missing', { invocation: currentBrowserIdentity(true)!.invocation, paths }),
      })
    } else if (params.inlineBrowser) {
      setBrowserEngine(remoteBrowserEngine)
    }
    // Which sites an agent's call may act on is the parent's to ask, for the
    // conversation its own lease names; this process never learns which.
    setBrowserAccess({
      admit: async ({ kind, url, method }, identity) => {
        // The desk asks about a download itself, when one starts.
        if (kind === 'download') throw new Error('A plugin does not ask about a download: HarnessDesk does, when one starts.')
        await askHost('browser/access', { invocation: identity.invocation, kind, url, ...(method ? { method } : {}) })
      },
      handoff: (reason, identity) => askHost('browser/takeover', { invocation: identity.invocation, reason }),
    })
    requestTimeoutScale = params.requestTimeoutScale ?? 1
    // A restarted child is told again, because it starts on the defaults.
    if (params.browser) setBrowserSettings(params.browser)
    return { protocolVersion: EXTENSION_PROTOCOL_VERSION, pid: process.pid }
  },
  'browser/settings': (params) => {
    setBrowserSettings(params.settings)
    return null
  },
  'plugins/loadInstalled': async (params) => {
    const plugin = onlyBound()
    const { config } = isObject(params, 'params')
    await kernel.loadInstalledPlugin(plugin.directory, plugin.id, plugin.permissions,
      config === undefined ? undefined : isObject(config, 'config'))
    snapshot()
    return null
  },
  'plugin/inspect': ({ specifier, ...expect }) => {
    onlyInstaller('inspect packages')
    return kernel.inspectPlugin(specifier, expect)
  },
  // Copies the package into place and nothing more: the plugin's own process imports it.
  'plugin/install': async (params) => {
    onlyInstaller('install packages')
    return {
      id: (await install(params.specifier, params.manifestDigest, {
        ...(params.packageDigest !== undefined ? { packageDigest: params.packageDigest } : {}),
        ...(params.gitCommit !== undefined ? { gitCommit: params.gitCommit } : {}),
        ...(params.index !== undefined ? { index: params.index } : {}),
        ...(params.source !== undefined ? { source: params.source } : {}),
      })).id,
    }
  },
  'plugin/rollback': async (params) => {
    onlyInstaller('roll packages back')
    return rollback(params.pluginId, params.expect)
  },
  // The host's fetches for plugins happen here, as installs do: the update check and the index.
  'plugin/updates': async (params) => {
    onlyInstaller('check packages for updates')
    return checkInstalled(params.plugins, params.index)
  },
  'plugin/index/fetch': async (params) => {
    onlyInstaller('read the plugin index')
    return { entries: await fetchPluginIndex(params.url) }
  },
  'plugin/uninstall': async (params) => {
    onlyInstaller('remove packages')
    await uninstall(params.pluginId)
    return null
  },
  'plugin/setEnabled': async (params) => {
    await kernel.setEnabled(onlyBound(params.pluginId).id, params.enabled)
    return null
  },
  'plugin/reconfigure': async (params) => {
    await kernel.reconfigure(onlyBound(params.pluginId).id, isObject(params.config, 'config'))
    return null
  },
  'command/run': async (params) => ({
    handled: typeof params.registrationId === 'string' && await withBrowser(params.browser, () => withCapabilityLease(params.capabilityLease, () =>
      withIosInvocation(params.iosInvocations, () => withComputerRemoteInvocations(params.computerInvocations, () => kernel.runCommand(params.name, params.argument, params.scope, undefined, { id: params.registrationId }, params.folder))))),
  }),
  'tool/invoke': (params) => withCapabilityLease(params.capabilityLease, () =>
    withIosInvocation(params.iosInvocations, () => withComputerRemoteInvocations(params.computerInvocations, () =>
      withUpstreamConsent(params.consent, () => withCallingPlugin(params.calledBy === undefined ? null : { id: params.calledBy, name: params.calledBy },
        () => kernel.invokeTool(params.id as never, params.args, params.scope, params.browser ?? null)))))),
  'hooks/run': (params) => withCapabilityLease(params.capabilityLease, () =>
    withIosInvocation(params.iosInvocations, () => withComputerRemoteInvocations(params.computerInvocations, () => kernel.runHooks(params.invocation)))),
  'hooks/runOne': async (params) => {
    // The host routes only hooks this process announced. One it no longer
    // has was lost with a reload, and the kernel would read it as `allow`:
    // refused here, the host fails the check closed instead.
    const known = kernel.plugins().some((plugin) =>
      plugin.contributions.some((entry) => entry.kind === 'hook' && entry.id === params.id))
    if (!known) throw new Error('This plugin no longer has that hook.')
    let failure: string | undefined
    const verdict = await withCapabilityLease(params.capabilityLease, () =>
      withIosInvocation(params.iosInvocations, () => withComputerRemoteInvocations(params.computerInvocations, () => kernel.runHook(params.id as never, params.invocation, (detail) => {
        failure = boundHookFailure(detail)
      }))))
    return { ...verdict, ...(failure === undefined ? {} : { failure }) }
  },
  'context/resolve': (params) => withBrowser(params.browser, () => withCapabilityLease(params.capabilityLease, () =>
    withIosInvocation(params.iosInvocations, () => withComputerRemoteInvocations(params.computerInvocations, () => kernel.resolveContext(params.query))))),
  'context/resolveOne': (params) => withBrowser(params.browser, () => withCapabilityLease(params.capabilityLease, () =>
    withIosInvocation(params.iosInvocations, () => withComputerRemoteInvocations(params.computerInvocations, () => kernel.resolveOne(params.id as never, params.ref, params.scope))))),
  'scopes/resolved': (params) => {
    kernel.resolveWorkspaceRoots(params.roots)
    return null
  },
  'context/suggest': (params) => suggestionForgeLease.run(params.forgeLease, () =>
    withBrowser(params.browser, () => withCapabilityLease(params.capabilityLease, () =>
      withIosInvocation(params.iosInvocations, () => withComputerRemoteInvocations(params.computerInvocations, () => kernel.suggest(params.id as never, params.query, params.scope)))))),
  // A page's call. The parent sends only calls from this plugin's own page;
  // the process answers only with the plugin it is bound to.
  'app/call': async (params) => {
    // The host names each page call, so it can abort the handler once the
    // page has stopped waiting; the handler reads that as `call.signal`.
    const controller = new AbortController()
    const call = typeof params.call === 'string' ? params.call : undefined
    if (call) appCalls.set(call, controller)
    try {
      return await withCapabilityLease(params.capabilityLease, () => answerAppCall(onlyBound().id, params.method, params.params, controller.signal))
    } finally {
      if (call && appCalls.get(call) === controller) appCalls.delete(call)
    }
  },
  'app/cancel': (params) => {
    const controller = appCalls.get(params.call)
    appCalls.delete(params.call)
    controller?.abort(new Error('The page stopped waiting for this call.'))
    return null
  },
  'program/output': async (params) => {
    await programOutputs.get(params.output)?.(params.text, params.stream)
    return null
  },
  'workspace/set': (params) => {
    kernel.setWorkspace({ root: params.root, branch: params.branch, ...(params.real === undefined ? {} : { real: params.real }), ...(params.admitted ? { admitted: params.admitted } : {}) })
    return null
  },
  'job/run': async (params) => {
    const plugin = onlyBound()
    if (typeof params.registrationId !== 'string' || !params.registrationId) throw new Error('A job run needs its registration.')
    if (runningJobs.has(params.jobId)) throw new Error(`This process already runs ${params.jobId}.`)
    const controller = new AbortController()
    runningJobs.set(params.jobId, controller)
    try {
      const value = await withCapabilityLease(params.capabilityLease, () => kernel.runJob({
        plugin: plugin.id,
        kind: params.kind,
        registrationId: params.registrationId,
        jobId: params.jobId,
        input: params.input,
        scope: params.scope,
        workDir: params.workDir,
        startedBy: params.startedBy,
      }, controller.signal))
      return value === undefined ? {} : { value }
    } finally {
      runningJobs.delete(params.jobId)
    }
  },
  'job/cancel': (params) => {
    runningJobs.get(params.jobId)?.abort(new Error('Stopped.'))
    return null
  },
  'host/stats': () => ({
    pid: process.pid,
    rssBytes: process.memoryUsage().rss,
    // Timers, sockets, file handles — everything keeping this process busy.
    // A plugin that leaks shows up here as a count that only ever grows.
    activeHandles: process.getActiveResourcesInfo().length,
    invocations: kernel.invocationCounts(),
  }),
}

const rl = createInterface({ input: process.stdin })
rl.on('line', (line) => {
  if (line.trim().length === 0) return
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch {
    log('warn', 'unparseable line from host', { line: line.slice(0, 200) })
    return
  }
  if (isHostResponse(parsed)) {
    const pending = hostPending.get(parsed.response)
    if (!pending) return
    hostPending.delete(parsed.response)
    if ('error' in parsed) pending.reject(new Error(parsed.error.message))
    else pending.resolve(parsed.result)
    return
  }
  if (!isHostRequest(parsed)) {
    log('warn', 'unrecognised message from host')
    return
  }
  const { id, method, params } = parsed
  const handler = handlers[method as keyof PluginHostMethods] as
    | ((value: unknown) => unknown)
    | undefined
  if (!handler) {
    send({ id, error: { message: `The plugin host has no method ${JSON.stringify(method)}.` } })
    return
  }
  void (async () => {
    try {
      const result = await handler(params)
      send({ id, result: result ?? null })
    } catch (error) {
      send({ id, error: { message: error instanceof Error ? error.message : String(error) } })
    }
  })()
})

// The parent closing stdin is the shutdown signal: no message to race with.
rl.on('close', () => {
  void kernel.dispose().finally(() => process.exit(0))
})
