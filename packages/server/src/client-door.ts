import { createHash, randomUUID } from 'node:crypto'
import { realpathSync, type Stats } from 'node:fs'
import * as fs from 'node:fs/promises'
import { createServer } from 'node:http'
import { connect as connectSocket } from 'node:net'
import { join } from 'node:path'
import {
  ASSISTANT_ONLY_METHODS, ASSISTANT_PERMISSIONS, ASSISTANT_TIERS, CLIENT_METHODS, PRIVATE_CLIENT_METHODS, CLI_ONLY_METHODS, NOT_FOR_LEAD_METHODS, CLIENT_PROTOCOL, clientTierFor, parseClientEnvelope, parseClientMessage,
  wireCodeOf, wireDataOf, wireError,
  type ClientTier, type ClientTopic, type ClientMethodName, type FlowExecutionSummary, type GoalView, type HostParams,
  type HostToClient, type WireNotification,
} from '@harnessdesk/protocol'
import { WebSocketServer, type WebSocket } from 'ws'
import { holdAssistant, noticeIsWork } from './assistant-door.js'
import { NOT_THE_COMMAND_LINE } from './assistants.js'
import type { Host } from './host.js'
import type { Logger } from './log.js'
import { sameCanonicalPath, withCanonicalPaths } from './path-identity.js'

export type ClientConnectionRequest = {
  [M in ClientMethodName]: { readonly id: number; readonly method: M; readonly params: HostParams<M> }
}[ClientMethodName]

/** Trusted host input only. No hello field can install or modify a policy. */
export interface ClientConnectionPolicy {
  readonly onWithdrawn?: (runId: string) => void
  readonly preview?: (params: HostParams<'flow/preview'>) => Promise<import('@harnessdesk/protocol').FlowPreview>
  readonly identity: string
  readonly maximumTiers: readonly ClientTier[]
  /** Called after wire validation and before host dispatch; null admits the call. */
  readonly authorize: (request: ClientConnectionRequest) => Promise<string | null>
}

export interface ClientDoorOptions {
  readonly host: Host
  readonly logger: Logger
  readonly home: string
  readonly directory?: string
  readonly hostVersion: string
  readonly policy?: ClientConnectionPolicy
  /** Private listeners return their descriptor to the host without publishing it. */
  readonly discovery?: false
}
export interface ClientDoor {
  readonly socketPath: string
  readonly descriptor: {
    readonly home: string
    readonly pid: number
    readonly startedAt: number
    readonly hostVersion: string
    readonly protocolVersion: number
    readonly socketPath: string
  }
  close(): Promise<void>
}

/** Home is canonicalized by the caller; hashing alone is a pure operation. */
export const clientDoorPaths = (home: string, directory: string): { socketPath: string; pointerPath: string } => {
  const hash = createHash('sha256').update(home).digest('hex').slice(0, 16)
  return { socketPath: join(directory, `${hash}.sock`), pointerPath: join(directory, `${hash}.json`) }
}

export const topicsOf = (notification: WireNotification): readonly ClientTopic[] => {
  switch (notification.method) {
    case 'lead/chat/changed': return ['chats']
    case 'flow/execution-changed': return ['runs']
    case 'team/changed': return ['cards']
    case 'goal/changed': case 'goal/activity': return ['teams']
    case 'person/notice': return ['notices']
    case 'seat/activity': return ['seats']
    case 'finding/changed': return ['reviews']
    case 'event': return notification.params.event.type === 'approval/requested' || notification.params.event.type === 'approval/resolved' ? ['waiting'] : []
    default: return []
  }
}

export const clientRefusal = (method: string, hello: boolean, tiers: readonly ClientTier[], params?: unknown, privateAccess = false): string | null => {
  const privateRequest = Object.hasOwn(PRIVATE_CLIENT_METHODS, method) ||
    method === 'client/subscribe' && typeof params === 'object' && params !== null &&
    'topics' in params && Array.isArray(params.topics) && params.topics.includes('chats')
  if (privateRequest && !privateAccess) return 'notOnClientSurface'
  const tier = clientTierFor(method, params)
  if (tier === null) return 'notOnClientSurface'
  if (!hello && method !== 'client/hello') return 'helloFirst'
  if (!tiers.includes(tier)) return 'tierNotGranted'
  return null
}

const alive = (path: string): Promise<boolean> => new Promise((resolve, reject) => {
  const socket = connectSocket(path)
  const finish = (result: boolean) => { socket.destroy(); resolve(result) }
  socket.once('connect', () => finish(true))
  socket.once('error', (error: NodeJS.ErrnoException) => {
    socket.destroy()
    if (error.code === 'ECONNREFUSED' || error.code === 'ENOENT') resolve(false)
    else reject(error)
  })
  socket.setTimeout(500, () => finish(true))
})

export type ClientDoorFilesystem = Pick<typeof fs, 'realpath' | 'mkdir' | 'chmod' | 'unlink' | 'writeFile' | 'readFile' | 'rm' | 'rename'> & {
  lstat(path: string): Promise<Pick<Stats, 'uid' | 'mode' | 'isDirectory' | 'isSymbolicLink' | 'isSocket'>>
}

type Subscription = HostParams<'client/subscribe'>

const snapshotKey = (notification: WireNotification): string | null => {
  switch (notification.method) {
    case 'lead/chat/changed': return `chat:${notification.params.project}:${notification.params.id}`
    case 'seat/activity': return `seat:${notification.params.goal}:${notification.params.seat}`
    case 'flow/execution-changed': return `run:${notification.params.execution.id}`
    case 'team/changed': return `board:${notification.params.state.id}`
    case 'goal/changed': return `goal:${notification.params.view.goal.id}`
    case 'goal/activity': return `goal:${notification.params.goal}`
    default: return null
  }
}

const overlaySnapshot = (previous: WireNotification | undefined, next: WireNotification): WireNotification => {
  if (previous?.method === 'goal/changed' && next.method === 'goal/activity') {
    return { method: 'goal/changed', params: { view: { ...previous.params.view,
      activity: next.params.activity, goal: { ...previous.params.view.goal, sentence: next.params.sentence } } } }
  }
  return next
}

const viewsInScope = async (host: Host, scope: Subscription['scope']): Promise<readonly GoalView[]> => {
  const views = await host.call('goal/list', {})
  const runGoal = scope?.run ? (await host.call('flow/execution', { run: scope.run })).goal : null
  return withCanonicalPaths(() => views.filter(view =>
    (scope?.team === undefined || view.goal.id === scope.team) &&
    (runGoal === null || view.goal.id === runGoal) &&
    (scope?.project === undefined || sameCanonicalPath(view.goal.root, scope.project))))
}

type ScopeView = Pick<GoalView, 'goal' | 'members'> & { readonly board: Pick<GoalView['board'], 'id'> }
const scopeViews = async (host: Host, scope: Subscription['scope']): Promise<readonly ScopeView[]> => {
  const runGoal = scope?.run ? (await host.call('flow/execution', { run: scope.run })).goal : null
  return withCanonicalPaths(() => host.clientScopeViews().filter(view =>
    (scope?.team === undefined || view.goal.id === scope.team) &&
    (runGoal === null || view.goal.id === runGoal) &&
    (scope?.project === undefined || sameCanonicalPath(view.goal.root, scope.project))))
}

/** Every active Run and the newest one, whatever its state: a Team's starting state, read before its broadcasts. */
const activeAndNewest = (runs: readonly FlowExecutionSummary[]): FlowExecutionSummary[] => {
  const newest = runs.reduce<FlowExecutionSummary | null>((found, run) => found === null || run.startedAt > found.startedAt ? run : found, null)
  return runs.filter(run => run === newest || run.state === 'running' || run.state === 'stalled')
}

const approvalKey = (notification: WireNotification): string | null => {
  if (notification.method !== 'event') return null
  const event = notification.params.event
  if (event.type === 'approval/requested') return JSON.stringify([notification.params.runtime, event.approval.sessionId, event.approval.id])
  if (event.type === 'approval/resolved') return JSON.stringify([notification.params.runtime, event.sessionId, event.approvalId])
  return null
}

const inScope = (notification: WireNotification, views: readonly ScopeView[], scope: Subscription['scope']): boolean => {
  switch (notification.method) {
    case 'lead/chat/changed': {
      // Ordinary chats have no Team/Run membership. A missing or mixed scope
      // grants nothing, and aliases cannot stand in for the host's pinned root.
      if (!scope?.project || scope.team !== undefined || scope.run !== undefined || scope.chats !== 'desk' && scope.project !== notification.params.project) return false
      try { return realpathSync.native(notification.params.project) === notification.params.project } catch { return false }
    }
    case 'flow/execution-changed': return views.some(v => v.goal.id === notification.params.execution.goal) &&
      (scope?.run === undefined || notification.params.execution.id === scope.run)
    case 'team/changed': return views.some(v => v.board.id === notification.params.state.id)
    case 'goal/changed': return views.some(v => v.goal.id === notification.params.view.goal.id)
    case 'goal/activity': case 'seat/activity': case 'finding/changed': return views.some(v => v.goal.id === notification.params.goal)
    case 'event': {
      const event = notification.params.event
      const session = event.type === 'approval/requested' ? event.approval.sessionId : event.type === 'approval/resolved' ? event.sessionId : null
      return session !== null && views.some(v => v.members.some(s => s.session.runtime === notification.params.runtime && s.session.sessionId === session))
    }
    case 'person/notice': return (!scope?.team && !scope?.run && !scope?.project) || views.some(v => v.members.some(s => s.session.runtime === notification.params.notice.from.runtime && s.session.sessionId === notification.params.notice.from.sessionId))
    default: return false
  }
}

/** A separate listener over the same envelopes and an explicitly tiered client surface. */
export const openClientDoor = async (options: ClientDoorOptions, filesystem: ClientDoorFilesystem = fs): Promise<ClientDoor | null> => {
  const logger = options.logger.child('client')
  const policy = options.policy === undefined ? undefined : Object.freeze({
    identity: options.policy.identity,
    preview: options.policy.preview,
    maximumTiers: Object.freeze([...options.policy.maximumTiers]),
    authorize: options.policy.authorize,
    onWithdrawn: options.policy.onWithdrawn,
  })
  const allowed = async (request: ClientConnectionRequest): Promise<boolean> => {
    if (!policy) return true
    try { return await policy.authorize(request) === null } catch { return false }
  }
  const filterAllowed = async <T>(items: readonly T[], request: (item: T) => ClientConnectionRequest): Promise<readonly T[]> => {
    if (!policy) return items
    const admitted = await Promise.all(items.map(item => allowed(request(item))))
    return items.filter((_item, index) => admitted[index])
  }
  const goalRequest = (view: ScopeView): ClientConnectionRequest => ({ id: 0, method: 'goal/read', params: { goal: view.goal.id } })
  const runRequest = (run: Pick<FlowExecutionSummary, 'id'>): ClientConnectionRequest => ({ id: 0, method: 'flow/execution', params: { run: run.id } })
  const connectionViews = async (scope: Subscription['scope']) => filterAllowed(await viewsInScope(options.host, scope), goalRequest)
  const observedRuns = new WeakMap<Subscription, { covered: Set<string>; withdrawn: Set<string> }>()
  const notificationAllowed = async (notification: WireNotification, selection: Subscription): Promise<boolean> => {
    if (!policy) return true
    // Scope and item authority are live host facts, including for a baseline
    // collected before ownership changed. A remembered approval is no exemption.
    let observed = observedRuns.get(selection)
    if (!observed) { observed = { covered: new Set(selection.scope?.run ? [selection.scope.run] : []), withdrawn: new Set() }; observedRuns.set(selection, observed) }
    const withdrawn = (runId: string) => {
      if (!observed.withdrawn.has(runId)) { observed.withdrawn.add(runId); policy.onWithdrawn?.(runId) }
    }
    if (!await allowed({ id: 0, method: 'client/subscribe', params: selection })) {
      for (const runId of observed.covered) withdrawn(runId)
      return false
    }
    if (notification.method === 'lead/chat/changed') {
      return inScope(notification, [], selection.scope) &&
        await allowed({ id: 0, method: 'lead/chat/read', params: { id: notification.params.id } }) &&
        inScope(notification, [], selection.scope)
    }
    if (notification.method === 'flow/execution-changed' && !await allowed(runRequest(notification.params.execution))) {
      const runId = notification.params.execution.id
      if (observed.covered.has(runId)) withdrawn(runId)
      return false
    }
    if (!inScope(notification, await filterAllowed(await scopeViews(options.host, selection.scope), goalRequest), selection.scope)) return false
    if (notification.method === 'flow/execution-changed') observed.covered.add(notification.params.execution.id)
    return true
  }
  /** Read for every request, so what the person changes applies to a connection already open. An assistant's come from its own record. */
  const effectiveTiers = (assistant: string | null): readonly ClientTier[] => {
    if (assistant !== null) {
      const may = options.host.assistants.may(assistant)
      return ASSISTANT_PERMISSIONS.filter(one => may[one]).map(one => ASSISTANT_TIERS[one])
    }
    return options.host.clientTiers().filter(tier => policy === undefined || policy.maximumTiers.includes(tier))
  }
  const publishDiscovery = options.discovery !== false
  if (process.platform === 'win32') {
    logger.info('client door is not available on this platform')
    return null
  }
  const directory = options.directory ?? process.env['HARNESSDESK_CLIENT_DIR'] ?? `/tmp/harnessdesk-${process.getuid!()}`
  let paths: ReturnType<typeof clientDoorPaths>
  let home: string
  try {
    home = await filesystem.realpath(options.home)
    paths = clientDoorPaths(home, directory)
    try { await filesystem.mkdir(directory, { mode: 0o700 }) }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
    const stat = await filesystem.lstat(directory)
    if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid!() || (stat.mode & 0o7777) !== 0o700) {
      throw new Error('The client directory must be owned by this user, mode 0700, and a directory without a link.')
    }
    let existing
    try { existing = await filesystem.lstat(paths.socketPath) }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
    if (existing) {
      if (!existing.isSocket()) throw new Error('The client socket path is occupied by another file.')
      if (await alive(paths.socketPath)) throw new Error('Another desk with this home is already listening.')
      await filesystem.unlink(paths.socketPath)
    }
  } catch (error) {
    logger.warn('client door was not opened', { reason: String(error) })
    return null
  }

  const http = createServer((_request, response) => response.writeHead(404).end())
  const sockets = new WebSocketServer({ noServer: true })
  const startedAt = Date.now()
  const greeted = new Set<WebSocket>()
  let closed: Promise<void> | null = null
  const closeListener = () => closed ??= (async () => {
    for (const ws of greeted) {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ method: 'host/shutdown', params: { reason: 'desk-closed' } }))
    }
    for (const ws of sockets.clients) {
      ws.close(1001, 'desk-closed')
      const timer = setTimeout(() => ws.terminate(), 1000)
      timer.unref()
      ws.once('close', () => clearTimeout(timer))
    }
    await new Promise<void>(resolve => sockets.close(() => resolve()))
    await new Promise<void>(resolve => http.close(() => resolve()))
  })()
  http.on('upgrade', (request, socket, head) => {
    if (request.url !== '/client' || closed !== null) { socket.destroy(); return }
    sockets.handleUpgrade(request, socket, head, ws => {
      sockets.emit('connection', ws, request)
      let hello = false
      /** Who a greeting said it is. Like the surface it says it serves, that is stated and never trusted. A host-policy door (the Lead's) is its own surface and states none. */
      interface Stated { readonly client: string; readonly pid: number | null; readonly surface: 'mcp' | undefined }
      /** Set by the greeting that was let in, and kept: a connection is one client for as long as it is open. */
      let who: Stated = { client: policy?.identity ?? 'unknown', pid: null, surface: undefined }
      /** The name an assistant was let in under, once it was. */
      let assistant: string | null = null
      let subscription: Subscription = { topics: [] }
      let proposal: { snapshots: WireNotification[] } | null = null
      const pendingSnapshots = new Set<WireNotification>()
      const consumedSnapshots = new Set<WireNotification>()
      let queue = Promise.resolve()
      const shownApprovals = new Set<string>()
      const send = (message: HostToClient) => {
        if (ws.readyState !== ws.OPEN) return
        if ('method' in message && message.method === 'event') {
          const key = approvalKey(message)
          if (key && message.params.event.type === 'approval/requested') shownApprovals.add(key)
          if (key && message.params.event.type === 'approval/resolved') shownApprovals.delete(key)
        }
        ws.send(JSON.stringify(message))
      }
      const audit = (entry: Omit<Parameters<Host['recordClientAudit']>[0], 'client' | 'statedPid' | 'surface'>, by = who) =>
        options.host.recordClientAudit({ ...entry, client: by.client, statedPid: by.pid, ...(by.surface ? { surface: by.surface } : {}) })
      /** A notice from the person's own chat stays theirs. */
      const forThisClient = (notification: WireNotification) =>
        assistant === null || notification.method !== 'person/notice' || noticeIsWork(options.host.assistantGround, notification.params.notice.from)
      const topics = (selection = subscription) => new Set<ClientTopic>(selection.topics.includes('waiting') ? [...selection.topics, 'runs', 'cards'] : selection.topics)
      const enqueue = (work: () => Promise<void>) => {
        queue = queue.then(work).catch(error => logger.warn('client notification failed', { error: String(error) }))
      }
      const detach = options.host.addBroadcaster(notification => {
        // Decide selection in queue order, after any preceding subscription.
        if (!hello || topicsOf(notification).length === 0) return
        if (snapshotKey(notification) !== null) {
          pendingSnapshots.add(notification)
          proposal?.snapshots.push(notification)
        }
        enqueue(async () => {
          pendingSnapshots.delete(notification)
          if (consumedSnapshots.delete(notification)) return
          if (!hello || (!policy && notification.method === 'lead/chat/changed') || !topicsOf(notification).some(t => topics().has(t))) return
          if (policy) {
            if (await notificationAllowed(notification, subscription)) send(notification)
            return
          }
          const resolved = notification.method === 'event' && notification.params.event.type === 'approval/resolved'
          const key = approvalKey(notification)
          if (!forThisClient(notification)) return
          if ((resolved && key !== null && shownApprovals.has(key)) ||
              inScope(notification, await scopeViews(options.host, subscription.scope), subscription.scope)) send(notification)
        })
      })
      // Taking Read away, or removing the assistant, ends what it has open.
      const detachAssistants = options.host.assistants.onChange(() => {
        if (assistant === null || options.host.assistants.may(assistant).look) return
        lifetime.abort(); ws.close(1008, 'assistant-not-allowed')
      })
      const lifetime = new AbortController()
      ws.on('message', raw => enqueue(async () => {
        // What a client asked before it left is not begun once it has.
        if (lifetime.signal.aborted) return
        let value: unknown
        let envelope: ReturnType<typeof parseClientEnvelope>
        let tier: ClientTier | null = null
        const refuse = (id: number | null, method: string | undefined, code: string, message: string, data?: unknown, by = who) => {
          audit({ kind: 'client/refused', method, outcome: 'refused', code, ...(tier !== null ? { tier } : {}) }, by)
          if (id !== null) send({ id, ok: false, error: wireError(code, message, null, data) })
        }
        try { value = JSON.parse(raw.toString()); envelope = parseClientEnvelope(value) }
        catch (error) {
          const id = typeof value === 'object' && value !== null && 'id' in value && typeof value.id === 'number' ? value.id : null
          refuse(id, undefined, 'badRequest', String(error)); return
        }
        const { id, method } = envelope
        const params = typeof value === 'object' && value !== null && 'params' in value ? value.params : undefined
        tier = clientTierFor(method, params)
        const refused = clientRefusal(method, hello, effectiveTiers(assistant), params, policy !== undefined)
        if (refused === 'tierNotGranted' && assistant !== null) {
          refuse(id, method, 'assistantNotAllowed', tier === 'answer'
            ? 'An assistant cannot answer for the person. Ask them to answer in HarnessDesk.'
            : `HarnessDesk does not let this assistant do that. The person can change it ${options.host.assistants.changedIn}. ${NOT_THE_COMMAND_LINE}`); return
        }
        if (refused) {
          const message = refused === 'tierNotGranted' && tier === 'answer'
            ? 'Enable Let command-line clients answer for me in Settings › Permissions.'
            : refused === 'tierNotGranted' && tier === 'settings'
            ? 'The command line does not change settings. Change them in HarnessDesk.'
            : `Client request refused: ${refused}.`
          refuse(id, method, refused, message); return
        }
        if (Object.hasOwn(CLI_ONLY_METHODS, method) && (assistant !== null || policy)) {
          refuse(id, method, 'notOnClientSurface', 'This method is available from the command line only.'); return
        }
        if (Object.hasOwn(ASSISTANT_ONLY_METHODS, method) && !policy && assistant === null) {
          refuse(id, method, 'tierNotGranted', 'The command line does not use a plugin’s tools. An assistant you allowed can, and so can an agent in a task.'); return
        }
        if (Object.hasOwn(NOT_FOR_LEAD_METHODS, method) && policy) {
          refuse(id, method, 'notOnClientSurface', 'This method is not one of this connection\'s own.'); return
        }
        let parsed
        try { parsed = parseClientMessage(value) }
        catch (error) { refuse(id, method, 'badRequest', String(error)); return }
        if (policy) {
          let denied: string | null
          try { denied = await policy.authorize(parsed as ClientConnectionRequest) }
          catch { denied = 'connectionPolicy' }
          if (denied !== null) { refuse(id, method, denied, `Client request refused: ${denied}.`); return }
          // Authorization can await host facts; a live desk revocation still wins.
          const revoked = clientRefusal(method, hello, effectiveTiers(null), params, true)
          if (revoked) { refuse(id, method, revoked, `Client request refused: ${revoked}.`); return }
        }
        if (parsed.method === 'client/hello') {
          const params = parsed.params as HostParams<'client/hello'>
          if (params.protocol !== CLIENT_PROTOCOL) {
            refuse(id, method, 'incompatible', 'The client and desk speak different protocol versions.', { clientProtocol: params.protocol, hostProtocol: CLIENT_PROTOCOL })
            ws.close(1002, 'incompatible'); return
          }
          const by: Stated = policy ? who : { client: `${params.client.name}@${params.client.version}`, pid: params.pid ?? null, surface: params.surface }
          if (hello && !policy && (by.surface !== who.surface || (assistant !== null && params.client.name !== assistant))) {
            refuse(id, method, 'refused', 'This connection has already said who it is. Open another one.'); return
          }
          const asking = by.surface === 'mcp' ? params.client.name : null
          // All that a name nobody has allowed learns beside the refusal: which desk software this is, never what is on it.
          const unknown = { protocolVersion: CLIENT_PROTOCOL, hostVersion: options.hostVersion }
          if (asking !== null) {
            // Asked before anything about this desk is read.
            try {
              await options.host.refuseOwnAgent(by.pid)
              await options.host.assistants.admit(asking, params.ask)
            } catch (error) {
              refuse(id, method, wireCodeOf(error) ?? 'methodFailed', error instanceof Error ? error.message : String(error), unknown, by); return
            }
          }
          try {
            const info = await options.host.call('host/hello', { clientVersion: params.client.version })
            const runtimes = await Promise.all(info.runtimes.map(async runtime => {
              const [health, models] = await Promise.all([
                options.host.call('runtime/health', { runtime: runtime.id }),
                options.host.clientRuntimeModels(runtime.id),
              ])
              return { id: runtime.id, name: runtime.presentation.name, metered: runtime.capabilities.metered, health, models }
            }))
            const about = asking !== null ? await options.host.assistantHello(asking) : null
            // The person can take it back while the desk is being read.
            if (asking !== null && !options.host.assistants.may(asking).look) {
              refuse(id, method, 'assistantNotAllowed', `The person does not let this assistant use HarnessDesk. They can change that ${options.host.assistants.changedIn}. ${NOT_THE_COMMAND_LINE}`, unknown, by); return
            }
            who = by
            assistant = asking
            hello = true
            greeted.add(ws)
            send({ id, ok: true, result: { protocolVersion: CLIENT_PROTOCOL, hostVersion: options.hostVersion,
              desk: { home, pid: process.pid, startedAt }, tiers: effectiveTiers(assistant),
              ...(about ? { assistant: about } : {}),
              methods: Object.keys(CLIENT_METHODS).filter(method =>
                (policy || !Object.hasOwn(PRIVATE_CLIENT_METHODS, method)) &&
                (!policy || !Object.hasOwn(NOT_FOR_LEAD_METHODS, method)) &&
                (assistant !== null || !Object.hasOwn(ASSISTANT_ONLY_METHODS, method)) &&
                (!(policy || assistant !== null) || !Object.hasOwn(CLI_ONLY_METHODS, method))), runtimes } })
            audit({ kind: 'client/connected', method, tier: 'read', outcome: 'ok' })
          } catch (error) {
            const code = wireCodeOf(error) ?? 'methodFailed'
            send({ id, ok: false, error: wireError(code, String(error), null, wireDataOf(error)) })
            audit({ kind: 'client/call', method, tier: tier!, outcome: 'failed', code }, by)
          }
          return
        }
        let request = parsed.params
        /** What let the request in, asked again: the person can take a permission back while it is on its way. */
        const stillAllowed = assistant === null ? undefined : () => {
          if (lifetime.signal.aborted) throw Object.assign(new Error('The assistant left before this was done.'), { wireCode: 'refused' })
          if (clientRefusal(method, hello, effectiveTiers(assistant), params) !== null) {
            throw Object.assign(new Error(`The person has just changed what this assistant may do. Call connect to see what is left. ${NOT_THE_COMMAND_LINE}`), { wireCode: 'assistantNotAllowed' })
          }
        }
        if (assistant !== null) {
          try {
            const { assistantGround } = options.host
            // `open` has looked at the folder by now, which takes a moment too.
            request = await holdAssistant({ ...assistantGround, show: page => { stillAllowed!(); assistantGround.show(page, assistant!) } }, parsed.method as ClientMethodName, parsed.params as never)
            // Looking at the folder takes a moment; a permission taken away in it still wins, and so does a client that left.
            stillAllowed!()
          } catch (error) {
            if (!lifetime.signal.aborted) refuse(id, method, wireCodeOf(error) ?? 'methodFailed', error instanceof Error ? error.message : String(error))
            return
          }
        }
        // Only the window's own press is the person's word that a folder is the project, or that they add it as one.
        if (parsed.method === 'workspace/open') {
          const { chosen: _mark, added: _added, ...plain } = request as HostParams<'workspace/open'>
          request = plain
        }
        try {
          if (parsed.method === 'client/subscribe') {
            const next = request as Subscription
            const collecting = proposal = { snapshots: [...pendingSnapshots] }
            const selectedTopics = topics(next)
            const viewsReadAt = collecting.snapshots.length
            const views = await connectionViews(next.scope)
            // A Team's newest Run stays part of that Team's state after it ends, as the window shows it,
            // so a Team scope also starts from that Run; otherwise only active Runs (or the named one) are read.
            const availableRuns = next.scope?.run ? await options.host.call('flow/executions', { active: false })
              : next.scope?.team ? activeAndNewest(await options.host.call('flow/executions', { team: next.scope.team, active: false }))
              : await options.host.call('flow/executions', { active: true })
            const runs = await filterAllowed(availableRuns, runRequest)
            const baseline = new Map<string, WireNotification>()
            const readAt = new Map<string, number>()
            const remember = (notification: WireNotification, sampledAt = viewsReadAt) => {
              const key = snapshotKey(notification)!
              baseline.set(key, notification)
              readAt.set(key, sampledAt)
            }
            if (selectedTopics.has('runs')) for (const run of runs) {
              const sampledAt = collecting.snapshots.length
              const execution = await options.host.call('flow/execution', { run: run.id })
              const notification: WireNotification = { method: 'flow/execution-changed', params: { execution } }
              if (inScope(notification, views, next.scope)) remember(notification, sampledAt)
            }
            if (selectedTopics.has('chats') && next.scope?.project !== undefined && next.scope.team === undefined && next.scope.run === undefined) {
              const sampledAt = collecting.snapshots.length
              for (const activity of await options.host.leadChatActivities()) {
                const notification: WireNotification = { method: 'lead/chat/changed', params: activity }
                if (inScope(notification, [], next.scope)) remember(notification, sampledAt)
              }
            }
            if (selectedTopics.has('cards')) for (const view of views) remember({ method: 'team/changed', params: { state: view.board } })
            if (selectedTopics.has('teams')) for (const view of views) remember({ method: 'goal/changed', params: { view } })
            if (selectedTopics.has('seats')) {
              const sampledAt = collecting.snapshots.length
              for (const activity of options.host.seatActivities()) {
                const notification: WireNotification = { method: 'seat/activity', params: activity }
                if (inScope(notification, views, next.scope)) remember(notification, sampledAt)
              }
            }
            // Queued state changes and changes during collection belong to this baseline.
            // Keep event notifications queued, and leave a refused proposal untouched.
            const consumed = new Set<WireNotification>()
            for (const [index, notification] of collecting.snapshots.entries()) {
              if (!topicsOf(notification).some(t => selectedTopics.has(t)) || !inScope(notification, views, next.scope)) continue
              const key = snapshotKey(notification)!
              if (index >= (readAt.get(key) ?? 0)) baseline.set(key, overlaySnapshot(baseline.get(key), notification))
              consumed.add(notification)
            }
            // Goal views carry the board too; keep both baseline forms consistent.
            for (const [key, notification] of baseline) {
              if (notification.method !== 'goal/changed') continue
              const board = baseline.get(`board:${notification.params.view.board.id}`)
              if (board?.method === 'team/changed') baseline.set(key, { method: 'goal/changed',
                params: { view: { ...notification.params.view, board: board.params.state } } })
            }
            const approvals: WireNotification[] = []
            if (selectedTopics.has('waiting')) for (const notification of options.host.pendingApprovalEvents()) {
              if (inScope(notification, views, next.scope)) approvals.push(notification)
            }
            if (policy) {
              for (const [key, notification] of baseline) {
                if (!await notificationAllowed(notification, next)) baseline.delete(key)
              }
              for (let index = approvals.length - 1; index >= 0; index--) {
                if (!await notificationAllowed(approvals[index]!, next)) approvals.splice(index, 1)
              }
            }
            for (const notification of consumed) consumedSnapshots.add(notification)
            subscription = next
            shownApprovals.clear()
            // ACK and the counted baseline remain contiguous in this queue step.
            // Live notifications run afterward; they cannot interleave these frames.
            send({ id, ok: true, result: { baseline: baseline.size + approvals.length } })
            for (const notification of baseline.values()) send(notification)
            for (const notification of approvals) send(notification)
          } else {
            const result = parsed.method === 'goal/list'
              ? await filterAllowed(await options.host.call('goal/list', request as HostParams<'goal/list'>), goalRequest)
              : parsed.method === 'flow/executions'
              ? await filterAllowed(await options.host.call('flow/executions', request as HostParams<'flow/executions'>), runRequest)
              : parsed.method === 'flow/start-goal' && stillAllowed
              ? await options.host.clientStart(request as HostParams<'flow/start-goal'>, who.client, stillAllowed)
              : parsed.method === 'brief/start' && stillAllowed
              ? await options.host.clientBriefStart(request as HostParams<'brief/start'>, stillAllowed)
              : parsed.method === 'workspace/open' && stillAllowed
              ? await options.host.clientProject((request as HostParams<'workspace/open'>).path)
              // Any other start through this door says it came from the command line; the Lead's door stamps nothing.
              : parsed.method === 'flow/start-goal' && !policy
              ? await options.host.clientFlowStart(request as HostParams<'flow/start-goal'>, who.client, 'cli')
              : parsed.method === 'flow/execution/stop'
              ? await options.host.clientFlowStop(request as HostParams<'flow/execution/stop'>,
                policy ? { via: 'lead' } : { via: who.surface === 'mcp' || assistant !== null ? 'mcp' : 'cli', client: who.client })
              : parsed.method === 'team/intent'
              ? await options.host.clientIntent(request as HostParams<'team/intent'>, who.client, who.surface)
              : parsed.method === 'flow/preview' && policy?.preview
              ? await policy.preview(request as HostParams<'flow/preview'>)
              : await options.host.call(parsed.method, request as never, lifetime.signal, stillAllowed && { name: assistant!, stillAllowed })
            send({ id, ok: true, result })
          }
          audit({ kind: 'client/call', method, tier: tier!, outcome: 'ok' })
        } catch (error) {
          const code = wireCodeOf(error) ?? 'methodFailed'
          send({ id, ok: false, error: wireError(code, error instanceof Error ? error.message : String(error),
            typeof (error as { details?: unknown })?.details === 'string' ? (error as { details: string }).details : null, wireDataOf(error)) })
          audit({ kind: 'client/call', method, tier: tier!, outcome: 'failed', code })
        } finally {
          proposal = null
        }
      }))
      ws.on('close', () => {
        lifetime.abort(); detach(); detachAssistants(); greeted.delete(ws)
        audit({ kind: 'client/closed' })
      })
      ws.on('error', error => logger.warn('client socket error', { error: String(error) }))
    })
  })
  const temporaryPointer = `${paths.pointerPath}.${randomUUID()}.tmp`
  let writingPointer = false
  try {
    await new Promise<void>((resolve, reject) => { http.once('error', reject); http.listen(paths.socketPath, resolve) })
    await filesystem.chmod(paths.socketPath, 0o600)
    if (publishDiscovery) {
      writingPointer = true
      await filesystem.writeFile(temporaryPointer, JSON.stringify({ home, pid: process.pid, hostVersion: options.hostVersion, protocolVersion: CLIENT_PROTOCOL, startedAt }), { mode: 0o600, flag: 'wx' })
      await filesystem.rename(temporaryPointer, paths.pointerPath)
    }
  } catch (error) {
    await closeListener()
    try { if (writingPointer && (error as NodeJS.ErrnoException).code !== 'EEXIST') await filesystem.rm(temporaryPointer, { force: true }) }
    catch (cleanupError) { logger.warn('client temporary pointer could not be removed', { reason: String(cleanupError) }) }
    logger.warn('client door was not opened', { reason: String(error) })
    return null
  }
  let cleanup: Promise<void> | null = null
  return {
    socketPath: paths.socketPath,
    descriptor: Object.freeze({ home, pid: process.pid, startedAt, hostVersion: options.hostVersion,
      protocolVersion: CLIENT_PROTOCOL, socketPath: paths.socketPath }),
    close: () => cleanup ??= (async () => {
      await closeListener()
      if (!publishDiscovery) {
        await filesystem.rm(paths.socketPath, { force: true })
        return
      }
      try {
        const pointer = JSON.parse(await filesystem.readFile(paths.pointerPath, 'utf8')) as { pid: number }
        if (pointer.pid === process.pid) {
          await filesystem.rm(paths.pointerPath, { force: true })
          await filesystem.rm(paths.socketPath, { force: true })
        }
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') logger.warn('client pointer could not be removed', { reason: String(error) }) }
    })(),
  }
}
