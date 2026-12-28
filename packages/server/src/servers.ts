import { randomUUID } from 'node:crypto'
import { createServer } from 'node:net'
import { Script } from 'node:vm'
import { toolCallSignal, type ServerEngine, type ServerRequest } from '@harnessdesk/cordis-host'
import {
  firstLocalUrl, plainServerOutput, sessionKey,
  type BackgroundTask, type RuntimeId, type RuntimeProcess, type RuntimeProcesses, type SessionId, type TurnId,
} from '@harnessdesk/protocol'
import type { HostContext } from './methods/context.js'
import { terminalDirectory, terminalProvider } from './methods/terminals.js'
import { detectRunCommand, readProjectCommands } from './project-commands.js'
import type { SessionRecord } from './registry.js'
import { within } from './seat-reads.js'
import { serverCommand, stopProcess } from './server-process.js'

type Owner = { runtime: RuntimeId; sessionId: SessionId }
type Start = Extract<ServerRequest, { action: 'start' }>
type ServerPermission = 'always' | 'once' | false
export type ServerCaller = Owner & { turnId?: TurnId }
interface ServerQuestion {
  readonly controller: AbortController
  readonly name: string
  readonly command: string
  readonly answer: Promise<ServerPermission>
  waiters: number
}
const SERVER_CALL_ENDED = 'This call is no longer waiting for the server to start.'
const NO_SERVER_WAITERS = Symbol('no server waiters')
const key = (owner: Owner) => sessionKey(owner.runtime, owner.sessionId)
const cap = 64 * 1024
const errorLine = /error|exception|failed|fatal|^\s*at\s+\S|^\s*File ".+", line \d+/i

/** Ask the OS for an unused port. Hold the logical reservation through startup and until exit. */
const freePort = () => new Promise<number>((resolve, reject) => {
  const socket = createServer(connection => connection.destroy())
  socket.once('error', reject)
  socket.listen(0, '127.0.0.1', () => {
    const address = socket.address()
    socket.close(() => {
      if (address && typeof address !== 'string') resolve(address.port)
      else reject(new Error('No loopback port was available.'))
    })
  })
})

// Never run an unbounded agent-supplied pattern on the host event loop.
// Only data enters the expression, including the pattern itself.
const matchReady = new Script('new RegExp(pattern, "m").test(output)')

function tail(output: string, options: Extract<ServerRequest, { action: 'logs' }>): string {
  const { lines = 100, search, errorsOnly } = options
  if (!Number.isSafeInteger(lines) || lines < 1 || (search !== undefined && typeof search !== 'string')) throw new Error('Use a positive line count and plain search text.')
  const all = output.replace(/\n$/, '').split('\n')
  const errors = errorsOnly ? all.map(line => errorLine.test(line)) : undefined
  return all.filter((line, index) => (!errors || errors[index - 1] || errors[index] || errors[index + 1]) &&
    (!search || line.includes(search))).slice(-lines).join('\n')
}

function signal() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

class Server {
  readonly id = 'server:' + randomUUID()
  readonly startedAt = Date.now()
  readonly ready = signal()
  readonly exited = signal()
  port = 0
  url: string | null = null
  exitCode: number | null = null
  endedAt?: number
  error?: string
  stopRequested = false
  stopping?: Promise<void>
  child?: RuntimeProcess
  timeout?: NodeJS.Timeout
  refresh?: NodeJS.Timeout
  bytes = Buffer.alloc(0)
  truncated = false

  constructor(readonly owner: Owner, readonly cwd: string, readonly name: string, readonly command: string) {}

  get output() { return plainServerOutput(this.bytes.toString('utf8')).replace(/\r\n?/g, '\n') }
  get live() { return this.exitCode === null }

  append(data: Uint8Array) {
    const joined = Buffer.concat([this.bytes, data.subarray(-cap)])
    let start = Math.max(0, joined.length - cap)
    this.truncated ||= start > 0 || data.length > cap
    while (start < joined.length && (joined[start]! & 0xc0) === 0x80) start++
    this.bytes = joined.subarray(start)
  }

  get state() {
    if (!this.live) return this.stopRequested ? 'stopped' : 'exited'
    if (this.stopping) return 'stopping'
    return this.url ? 'running' : 'starting'
  }

  describe(owner: Owner) {
    return {
      name: this.name, url: this.url, port: this.port, yours: key(owner) === key(this.owner),
      state: this.state,
      exitCode: this.exitCode, error: this.error,
    }
  }

  task(): BackgroundTask {
    return {
      id: this.id, label: this.name,
      server: { name: this.name, url: this.url }, kind: 'command', command: this.command, cwd: this.cwd,
      state: this.live ? 'running' : this.state === 'stopped' ? 'stopped' : this.error || this.exitCode !== 0 ? 'failed' : 'completed',
      startedAt: this.startedAt, endedAt: this.endedAt, exitCode: this.exitCode, stoppable: this.live && !this.stopping,
      output: this.output, outputTruncated: this.truncated, summary: this.error,
    }
  }
}

export class DevelopmentServers {
  readonly #servers = new Map<string, Server>()
  readonly #closed = new WeakSet<SessionRecord>()
  readonly #questions = new Map<SessionRecord, ServerQuestion>()
  #disposed = false

  constructor(private readonly context: () => HostContext) {}

  #closedFor(record: SessionRecord): boolean {
    return this.#disposed || this.#closed.has(record) || this.context().registry.get(record.runtime, record.session.id) !== record
  }

  async #permission(record: SessionRecord, caller: ServerCaller, name: string, command: string, call?: AbortSignal): Promise<boolean> {
    // One card at a time. An allow for the conversation answers everyone who waits; an allow for one start is for
    // the start on the card, and a different one waiting behind it asks in its turn.
    while (!this.#closedFor(record)) {
      if (call?.aborted) throw new Error(SERVER_CALL_ENDED)
      const pending = this.#questions.get(record) ?? this.#askPermission(record, caller, name, command)
      const matches = pending.name === name && pending.command === command
      const said = await this.#waitForPermission(record, pending, matches, call)
      // A different start waiting behind a withdrawn card can ask for its own permission.
      if (pending.controller.signal.reason === NO_SERVER_WAITERS) continue
      if (said !== 'once' || matches) return said !== false
    }
    return false
  }

  #askPermission(record: SessionRecord, caller: ServerCaller, name: string, command: string): ServerQuestion {
    const controller = new AbortController()
    const answer = this.context().allowServersOutsideSandbox(caller, command, controller.signal)
      .finally(() => { if (this.#questions.get(record) === question) this.#questions.delete(record) })
    const question = { controller, name, command, answer, waiters: 0 }
    this.#questions.set(record, question)
    return question
  }

  async #waitForPermission(record: SessionRecord, question: ServerQuestion, matches: boolean, call?: AbortSignal): Promise<ServerPermission> {
    // Only starts named on this card keep it alive. Other commands wait their turn without owning the question.
    if (matches) question.waiters++
    let active = true
    const leave = () => {
      if (!active) return
      active = false
      if (matches && --question.waiters === 0 && this.#questions.get(record) === question) {
        this.#questions.delete(record)
        question.controller.abort(NO_SERVER_WAITERS)
      }
    }
    let abort: (() => void) | undefined
    try {
      if (!call) return await question.answer
      const cancelled = new Promise<never>((_, reject) => {
        abort = () => { leave(); reject(new Error(SERVER_CALL_ENDED)) }
        if (call.aborted) abort()
        else call.addEventListener('abort', abort, { once: true })
      })
      return await Promise.race([question.answer, cancelled])
    } finally {
      if (abort) call?.removeEventListener('abort', abort)
      leave()
    }
  }

  #owned(owner: Owner) {
    return [...this.#servers.values()].filter(server => key(server.owner) === key(owner))
  }

  merge(owner: Owner, tasks: readonly BackgroundTask[]): readonly BackgroundTask[] {
    const owned = this.#owned(owner)
    if (!owned.length && !tasks.some(task => task.server)) return tasks
    return [...tasks.filter(task => !task.server), ...owned.map(server => server.task())]
  }

  #publish(owner: Owner) {
    const ctx = this.context()
    const record = ctx.registry.get(owner.runtime, owner.sessionId)
    if (!record || this.#disposed) return
    record.tasks = this.merge(owner, record.tasks)
    ctx.push({ method: 'event', params: { runtime: owner.runtime, event: { type: 'session/tasks', sessionId: owner.sessionId, tasks: record.tasks } } })
  }

  readonly manage: ServerEngine = async (request, scope) => {
    const { runtime, sessionId } = scope
    if (!runtime || !sessionId) throw new Error('Choose a conversation first.')
    const ctx = this.context()
    const record = ctx.registry.get(runtime, sessionId)
    if (!record) throw new Error('This conversation is no longer open.')
    const owner = { runtime, sessionId }
    const caller = { ...owner, turnId: scope.turnId ?? [...record.running].at(-1) }
    const cwd = await terminalDirectory(ctx, { ...owner, cwd: record.live?.settings().cwd || record.session.cwd })
    const here = () => [...this.#servers.values()].filter(server => server.cwd === cwd)
    if (request.action === 'list') {
      return { servers: [...this.#owned(owner), ...here().filter(server => server.live && key(server.owner) !== key(owner))].map(server => server.describe(owner)) }
    }
    const name = request.name ?? 'dev'
    if (typeof name !== 'string' || !name.trim() || name.length > 100 || /[\x00-\x1f\x7f]/.test(name)) throw new Error('Give the server a name of 1 to 100 printable characters.')
    const running = () => here().find(server => server.name === name && server.live)
    const own = this.#owned(owner).find(server => server.name === name && server.cwd === cwd)
    if (request.action === 'logs' || request.action === 'stop') {
      const server = running() ?? own
      if (!server) throw new Error('No server named ' + name + ' was found.')
      if (request.action === 'logs') return { ...server.describe(owner), output: tail(server.output, request), truncated: server.truncated }
      if (key(server.owner) !== key(owner)) throw new Error('That server belongs to another conversation.')
      await this.#stop(server)
      return server.describe(owner)
    }
    if (request.action !== 'start') throw new Error('Unknown server action.')
    const call = toolCallSignal()
    if (call?.aborted) throw new Error(SERVER_CALL_ENDED)
    const timeoutMs = request.timeoutMs ?? 60000
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new Error('Use a positive timeout in milliseconds.')
    let server = running()
    let launched = false
    if (!server) {
      let line = request.command
      if (line === undefined) {
        const project = await ctx.workspaces.realPath(await ctx.workspaces.confineProjectRoot(cwd))
        line = readProjectCommands(ctx.state, project).run ?? await detectRunCommand(project) ?? undefined
      }
      if (typeof line !== 'string' || !line.trim() || line.length > 16384 || line.includes('\0')) throw new Error('No valid run command. Save one or pass a shell line.')
      const { readyPattern } = request
      if (readyPattern !== undefined) {
        if (typeof readyPattern !== 'string' || !readyPattern || readyPattern.length > 1024) throw new Error('Use a ready pattern of 1 to 1024 characters.')
        new RegExp(readyPattern, 'm')
      }
      // Only the conversation's own provider would receive its profile. Wait
      // for consent before publishing a task or starting its readiness clock.
      const processes = ctx.runtimes.resolve(owner).processes
      let approved: RuntimeProcesses | undefined
      if (processes?.blocksListening && await processes.blocksListening(sessionId) && !running()) {
        if (this.#closedFor(record)) throw new Error('This conversation has closed.')
        if (!await this.#permission(record, caller, name, line, call)) throw new Error('Servers need permission to run outside this conversation’s sandbox.')
        approved = processes
      }
      if (this.#closedFor(record)) throw new Error('This conversation has closed.')
      if (call?.aborted) throw new Error(SERVER_CALL_ENDED)
      // Claim the name before the first await in launch. A concurrent caller joins the same wait.
      server = running()
      if (!server) {
        if (own && !own.live) this.#servers.delete(own.id)
        server = new Server(owner, cwd, name, line)
        this.#servers.set(server.id, server)
        this.#publish(owner)
        launched = true
        void this.#launch(server, request, approved)
      }
    }
    // The starter owns the process deadline. A caller joining it can only
    // time out its own wait, even if it asks for a much shorter one.
    const ready = server.ready.promise
    if (launched) await ready
    else if ((await within(() => ready, Math.min(timeoutMs, 180000))).settled === 'late') {
      return { ...server.describe(owner), error: 'Timed out waiting for the existing server.', output: tail(server.output, { action: 'logs', lines: 20 }) }
    }
    return { ...server.describe(owner), ...(!server.live || server.error ? { output: tail(server.output, { action: 'logs', lines: 20 }) } : {}) }
  }

  #held(port: number, except: Server) {
    return [...this.#servers.values()].some(other => other !== except && other.live && other.port === port)
  }

  async #launch(server: Server, options: Start, approved?: RuntimeProcesses) {
    const ctx = this.context()
    server.timeout = setTimeout(() => this.#fail(server, 'Timed out waiting for the server to be ready.'), Math.min(options.timeoutMs ?? 60000, 180000))
    try {
      const provider = await terminalProvider(ctx, server.owner)
      // Provider selection and permission can both wait. Recheck the saved
      // folder identity just before handing it to the process provider.
      await terminalDirectory(ctx, { ...server.owner, cwd: server.cwd })
      do { server.port = await freePort() } while (this.#held(server.port, server))
      if (server.stopping) { this.#finish(server, -1); return }
      const child = await provider.processes.spawn({
        cwd: server.cwd, command: serverCommand(server.command), tty: false,
        // Python holds back what it prints to a pipe, and the address with it, until its buffer fills.
        env: { PORT: String(server.port), PYTHONUNBUFFERED: '1', ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}) },
        ...(approved && provider.processes === approved ? { outsideSandbox: true } : provider.own ? { session: server.owner.sessionId } : {}),
      })
      const cancelled = Boolean(server.stopping)
      server.child = child
      child.onOutput((_, data) => this.#output(server, data, options.readyPattern))
      child.onExit(code => this.#finish(server, code))
      if (cancelled && server.live) await stopProcess(child, server.exited.promise)
    } catch (error) {
      server.error = String(error)
      this.#finish(server, -1)
    }
  }

  #output(server: Server, data: Uint8Array, pattern?: string) {
    // A runtime can replay all of startup in one chunk. Look before the
    // log rolls over and keep enough overlap for a split address.
    while (!server.url && server.live && !server.stopping && data.length > cap / 2) {
      this.#output(server, data.subarray(0, cap / 2), pattern)
      data = data.subarray(cap / 2)
    }
    server.append(data)
    if (!server.live || server.stopping) return
    if (!server.url) {
      const output = server.output
      // A cut through the middle of a remote URL is not a word boundary.
      const url = firstLocalUrl(server.truncated ? 'x' + output : output)
      try {
        if (url || (pattern && matchReady.runInNewContext({ pattern, output }, { timeout: 30 }))) {
          const address = new URL(url ?? 'http://127.0.0.1:' + server.port + '/')
          const port = Number(address.port || (address.protocol === 'https:' ? 443 : 80))
          if (this.#held(port, server)) return this.#fail(server, 'Port ' + port + ' is already in use by another server.')
          server.port = port
          server.url = address.href
          clearTimeout(server.timeout)
          server.ready.resolve()
          this.#publish(server.owner)
          return
        }
      } catch { return this.#fail(server, 'The ready pattern took too long to match.') }
    }
    server.refresh ??= setTimeout(() => { server.refresh = undefined; this.#publish(server.owner) }, 250)
  }

  #finish(server: Server, code: number) {
    if (!server.live) return
    clearTimeout(server.timeout)
    clearTimeout(server.refresh)
    server.exitCode = code
    server.endedAt = Date.now()
    server.child = undefined
    if (server.stopRequested) server.error = undefined
    else if (!server.url) server.error ??= 'The server exited before it was ready.'
    server.exited.resolve()
    server.ready.resolve()
    this.#publish(server.owner)
  }

  #fail(server: Server, error: string) {
    server.error = error
    // A runtime may not have acknowledged spawn yet. Keep the reservation
    // and stop the late handle, but never hold the tool past that wait.
    if (!server.child) server.ready.resolve()
    void this.#stop(server, 'launch failure').catch(() => server.ready.resolve())
  }

  #stop(server: Server, reason: 'requested' | 'launch failure' = 'requested'): Promise<void> {
    if (!server.live) return Promise.resolve()
    clearTimeout(server.timeout)
    if (server.stopping) return server.child ? server.stopping : this.#waitForLaunch(server)
    // A runtime can report exit inside write(), before the stop promise exists.
    server.stopRequested = reason === 'requested'
    if (!server.child) {
      server.stopping = server.exited.promise
      return this.#waitForLaunch(server)
    }
    server.stopping = stopProcess(server.child, server.exited.promise).catch(error => {
      server.stopping = undefined
      server.stopRequested = false
      this.#publish(server.owner)
      throw error
    })
    return server.stopping
  }

  async #waitForLaunch(server: Server) {
    if ((await within(() => server.exited.promise, 3000)).settled === 'late') {
      throw new Error('Still waiting for the runtime to acknowledge the server.')
    }
  }

  hasTask(id: string) { return this.#servers.has(id) }

  async stopTask(owner: Owner, id: string) {
    const server = this.#servers.get(id)
    if (!server?.live || key(server.owner) !== key(owner)) return false
    await this.#stop(server)
    return true
  }

  clear(owner: Owner) {
    for (const server of this.#owned(owner)) if (!server.live) this.#servers.delete(server.id)
  }

  async close(owner: Owner, closed = true) {
    const record = this.context().registry.get(owner.runtime, owner.sessionId)
    if (!closed) { if (record) this.#closed.delete(record); return }
    if (record) {
      this.#closed.add(record)
      this.#questions.get(record)?.controller.abort()
    }
    const owned = this.#owned(owner)
    if (!owned.length) return
    await Promise.all(owned.map(server => this.#stop(server)))
    this.clear(owner)
    this.#publish(owner)
  }

  async dispose() {
    this.#disposed = true
    for (const question of this.#questions.values()) question.controller.abort()
    await Promise.allSettled([...this.#servers.values()].map(server => this.#stop(server)))
    this.#servers.clear()
  }
}
