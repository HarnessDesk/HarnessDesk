import { randomUUID } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { connect, createServer, type Socket } from 'node:net'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'

import { lanePreferences, type Lane, type LanePreferences, type LaneUse } from '@harnessdesk/protocol'
import { withCanonicalPaths } from '../path-identity.js'
import { Serial } from './assignments.js'
import { atomicJson } from './store.js'

export { lanePreferences }
export type { Lane, LanePreferences }

const NO_BLOCK = 'No lane port block is free. Release a retained lane or change Workspaces › Lanes; no Seat was opened.'
const DEADLINE = 'The lane port scan took five seconds. Release a retained lane or change Workspaces › Lanes; no Seat was opened.'
const STILL_USED: Record<LaneUse, string> = {
  seat: 'Release this lane’s active Seat before releasing its ports.',
  busy: 'Wait for this conversation to finish its turn before releasing its ports.',
  running: 'Something still runs in this lane’s folder. Stop it before releasing the ports.',
  chat: 'A chat in this lane’s folder was given its ports. Archive it before releasing them.',
  listening: 'A port in this lane is still in use. Stop its server before releasing the ports.',
  unanswered: 'A port in this lane could not be checked in time, so the ports were kept. Try again.',
}

export function firstBlock(prefs: LanePreferences, leases: readonly Lane[]): Lane['ports'] | null {
  lanePreferences(prefs)
  for (let start = prefs.start; start + prefs.width - 1 <= 65535; start += prefs.width) {
    const end = start + prefs.width - 1
    if (!leases.some((lane) => lane.state !== 'released' && start <= lane.ports.end && lane.ports.start <= end)) return { start, end }
  }
  return null
}

export function laneEnvironment(lane: Lane): Readonly<Record<string, string>> {
  if (lane.state === 'released') throw new Error('This lane’s ports were released. Allocate a new lane before reopening its conversation.')
  if (lane.state === 'reserved' || !lane.cwd) throw new Error('This lane is not ready. Review its retained reservation first.')
  return {
    HARNESSDESK_GOAL_ID: lane.goal, HARNESSDESK_LANE_ID: lane.id,
    HARNESSDESK_PORT_START: String(lane.ports.start), HARNESSDESK_PORT_END: String(lane.ports.end),
    HARNESSDESK_PORT_COUNT: String(lane.ports.end - lane.ports.start + 1), PORT: String(lane.ports.start),
  }
}

export interface LanePort {
  list(): readonly Lane[]
  save(lane: Lane): Promise<void>
  /** Whether nothing listens on the block; it throws where that could not be found out. `taking` chooses a block for a new lane (`availablePorts`). */
  available(ports: Lane['ports'], deadline: number, taking?: boolean): Promise<boolean>
  /** `base`, when given, is the commit the lane's branch is cut from: a card handed one predecessor's finished work (#1053). */
  create(id: string, goal: string, base?: string): Promise<{ cwd: string; branch: string }>
  locate?(lane: Lane): Promise<{ cwd: string; branch: string } | null>
  active(lane: Lane): boolean
  busy(lane: Lane): boolean
  /** Something else runs in the lane's folder: a terminal at work, a background task, a message set for later. */
  runs?(lane: Lane): Promise<boolean>
  /** A chat in the lane's folder that was given its ports, however idle: it can use them at its next turn. */
  chat?(lane: Lane): boolean
  /** Its Team is wrapped, so nothing is left to keep its ports for. */
  over?(lane: Lane): Promise<boolean>
}

export class LaneAllocator {
  readonly #serial = new Serial()
  /** The look at every lane that is under way, which a second asker joins: two side by side would ask every port twice. */
  #freeing: Promise<ReadonlyMap<string, LaneUse>> | null = null
  constructor(private readonly port: LanePort, private readonly now: () => number = Date.now) {}
  list(): readonly Lane[] { return this.port.list().map((lane) => structuredClone(lane)) }
  listLanes(): readonly Lane[] { return this.list() }
  forSeat(seat: string): Lane | null { return this.list().find((lane) => lane.seat === seat) ?? null }

  /** `cut.base`: the commit the lane's branch is cut from; `cut.reading`: marks a lane let go when its reading Seat closes (#1053). */
  allocate(goal: string, id: string, prefs: LanePreferences, cut: { readonly base?: string; readonly reading?: true } = {}): Promise<Lane> {
    return this.#serial.run(async () => {
      lanePreferences(prefs)
      if (!/^[A-Za-z0-9-]{1,100}$/.test(id)) throw new Error('The host did not name a lane.')
      if (!goal || goal.length > 4096) throw new Error('Choose an existing Goal.')
      if (this.port.list().some((lane) => lane.id === id)) throw new Error('This lane is already recorded. Review its retained allocation.')
      const deadline = this.now() + 5000
      const rejected: Lane[] = []
      for (;;) {
        if (this.now() >= deadline) throw new Error(DEADLINE)
        const ports = firstBlock(prefs, [...this.port.list(), ...rejected])
        if (!ports) throw new Error(NO_BLOCK)
        const reservation: Lane = { id, goal, seat: null, cwd: '', branch: '', ports,
          browserProfile: prefs.browserProfile ? `lane-${randomUUID()}` : null, state: 'reserved', createdAt: this.now(),
          ...(cut.reading ? { reading: true as const } : {}) }
        const available = await this.port.available(ports, deadline, true)
        if (this.now() >= deadline) throw new Error(DEADLINE)
        if (!available) { rejected.push(reservation); continue }
        await this.port.save(reservation)
        let result = reservation
        try {
          const checkout = await this.port.create(id, goal, cut.base)
          result = { ...reservation, ...checkout, state: 'active' }
          await this.port.save(result)
          return structuredClone(result)
        } catch (error) {
          try { await this.port.save({ ...result, state: 'retained' }) }
          catch (retention) { throw new AggregateError([error, retention], `Lane ${id} could not finish or record its retained state. Its reservation and any checkout were kept.`) }
          throw error
        }
      }
    })
  }

  bind(id: string, seat: string): Promise<void> { return this.#serial.run(async () => {
    const lane = this.#read(id); if (lane.seat === seat) return
    if (lane.seat !== null) throw new Error('This lane already belongs to another Seat.')
    if (lane.state !== 'active') throw new Error('Only a ready lane can be bound to a Seat.')
    if (this.port.list().some((one) => one.seat === seat)) throw new Error('This Seat already has a lane.')
    await this.port.save({ ...lane, seat })
  }) }

  /** A lane passes from a Seat to its replacement (carry-on): only from the Seat that holds it, to one that holds none. */
  rebind(id: string, from: string, to: string): Promise<void> { return this.#serial.run(async () => {
    const lane = this.#read(id); if (lane.seat === to) return
    if (lane.seat !== from) throw new Error('This lane belongs to another Seat.')
    if (lane.state !== 'active') throw new Error('Only a ready lane can pass to another Seat.')
    if (this.port.list().some((one) => one.seat === to)) throw new Error('This Seat already has a lane.')
    await this.port.save({ ...lane, seat: to })
  }) }

  retain(id: string): Promise<void> { return this.#serial.run(async () => {
    const lane = this.#read(id); if (lane.state === 'retained' || lane.state === 'released') return
    await this.port.save({ ...lane, state: 'retained' })
  }) }

  release(id: string): Promise<Lane> { return this.#serial.run(async () => {
    const lane = this.#read(id); if (lane.state === 'released') return structuredClone(lane)
    const use = await this.#use(lane)
    if (use) throw new Error(STILL_USED[use])
    const released: Lane = { ...lane, state: 'released', ...(await this.port.over?.(lane) ? { freed: true as const } : {}) }
    await this.port.save(released); return structuredClone(released)
  }) }

  /**
   * A new lane, once what nothing uses has given its block back — waited for
   * only so long: where an address swallows calls each old lane takes its
   * wait, and a Seat must not stand behind all of them. The look goes on behind
   * it, and only a range with no block left waits for the rest.
   */
  async allocateAfterReap(goal: string, id: string, prefs: LanePreferences,
    cut: { readonly base?: string; readonly reading?: true } = {}, wait = FREEING_WAIT_MS): Promise<Lane> {
    const freeing = this.reap()
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([freeing, new Promise<void>((resolve) => { timer = setTimeout(resolve, wait) })])
    clearTimeout(timer)
    try {
      return await this.allocate(goal, id, prefs, cut)
    } catch (error) {
      if (!(error instanceof Error) || error.message !== NO_BLOCK) throw error
      await freeing
      // A look joined part-way may have passed a lane before its Team was wrapped: one from here, before saying there is none.
      await this.#look()
      return this.allocate(goal, id, prefs, cut)
    }
  }

  /**
   * Frees what a wrapped Team still holds, where nothing uses it, and answers
   * what uses the rest. One that cannot be judged is kept.
   */
  reap(goal?: string): Promise<ReadonlyMap<string, LaneUse>> {
    if (goal !== undefined) return this.#look(goal)
    return this.#freeing ??= this.#look().finally(() => { this.#freeing = null })
  }

  async #look(goal?: string): Promise<ReadonlyMap<string, LaneUse>> {
    const used = new Map<string, LaneUse>()
    for (const listed of this.list()) {
      if (listed.state === 'released' || listed.state === 'reserved' || goal !== undefined && listed.goal !== goal) continue
      // One turn of the queue each, so an allocation waits for one look at most.
      await this.#serial.run(async () => {
        const lane = this.#read(listed.id)
        if (lane.state === 'released' || !await this.port.over?.(lane)) return
        const use = await this.#use(lane)
        if (!use) { await this.port.save({ ...lane, state: 'released', freed: true }); return }
        used.set(lane.id, use)
        // Listed as retained, so a person sees it. A Seat still open there keeps it as it is.
        if (use !== 'seat' && lane.state === 'active') await this.port.save({ ...lane, state: 'retained' })
      }).catch(() => { /* It stays, and is looked at again. */ })
    }
    return used
  }

  recover(seats: readonly { id: string; board: string | null; closed: unknown; restored?: unknown; checkout: { cwd: string } }[]): Promise<void> {
    return this.#serial.run(async () => {
      for (const saved of this.port.list()) {
        if (saved.state === 'released') continue
        const found = saved.cwd ? null : await this.port.locate?.(saved)
        const lane = found ? { ...saved, ...found } : saved
        const matching = seats.filter((seat) => !seat.restored && !seat.closed && seat.board === lane.goal && lane.cwd !== '' && seat.checkout.cwd === lane.cwd)
        if (matching.length > 1 || lane.seat !== null && matching.some((seat) => seat.id !== lane.seat)) throw new Error('A lane has conflicting Seat ownership. Repair it before dispatching work.')
        const seat = matching[0]?.id ?? lane.seat
        await this.port.save({ ...lane, seat, state: matching.length === 1 ? 'active' : 'retained' })
      }
    })
  }
  /** What keeps these ports from going. A process that only listens is found by the port it holds. */
  async #use(lane: Lane): Promise<LaneUse | null> {
    const held = withCanonicalPaths(() => this.port.active(lane) ? 'seat' : this.port.busy(lane) ? 'busy' : null)
    if (held) return held
    if (await this.port.runs?.(lane)) return 'running'
    if (withCanonicalPaths(() => this.port.chat?.(lane))) return 'chat'
    return this.port.available(lane.ports, this.now() + 5000).then((free) => free ? null : 'listening', () => 'unanswered')
  }
  #read(id: string): Lane { const lane = this.port.list().find((one) => one.id === id); if (!lane) throw new Error('This lane was not found. Read the Goal again.'); return lane }
}

export function laneOf(value: unknown): Lane {
  const bad = (): never => { throw new Error('The lane registry cannot be read. Its bytes and port ownership were kept.') }
  if (typeof value !== 'object' || value === null) return bad()
  const lane = value as Lane
  if (typeof lane.id !== 'string' || !/^[A-Za-z0-9-]{1,100}$/.test(lane.id) || typeof lane.goal !== 'string' || !lane.goal || lane.goal.length > 4096 ||
      !(lane.seat === null || typeof lane.seat === 'string' && lane.seat.length > 0 && lane.seat.length <= 200) || typeof lane.cwd !== 'string' || typeof lane.branch !== 'string' ||
      !['reserved', 'active', 'retained', 'released'].includes(lane.state) || !Number.isSafeInteger(lane.createdAt) || lane.createdAt < 0 ||
      !(lane.reading === undefined || lane.reading === true) || !(lane.freed === undefined || lane.freed === true) ||
      !(lane.browserProfile === null || typeof lane.browserProfile === 'string' && /^lane-[a-f0-9-]{36}$/.test(lane.browserProfile)) || !lane.ports) return bad()
  try { lanePreferences({ start: lane.ports.start, width: lane.ports.end - lane.ports.start + 1, browserProfile: true }) } catch { return bad() }
  if (lane.state === 'active' && (!lane.cwd || !lane.branch)) return bad()
  return structuredClone(lane)
}

export class LaneStore {
  readonly #file: string; readonly #serial = new Serial(); #lanes: Lane[] = []; #loaded = false; #revision = 0
  constructor(home: string, private readonly write: typeof atomicJson = atomicJson) { this.#file = join(home, 'lanes', 'index.json') }
  async load(): Promise<void> {
    let raw: string
    try { raw = await readFile(this.#file, 'utf8') } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; this.#loaded = true; this.#revision++; return }
    if (Buffer.byteLength(raw) > 8 * 1024 * 1024) throw new Error('The lane registry is larger than 8 MiB.')
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null || (parsed as { version?: unknown }).version !== 1 || !Array.isArray((parsed as { lanes?: unknown }).lanes)) throw new Error('The lane registry version cannot be read. Update the desk before allocating a lane.')
    const lanes = (parsed as { lanes: unknown[] }).lanes.map(laneOf); const ids = new Set<string>(); const seats = new Set<string>(); const intervals: Lane[] = []
    for (const lane of lanes) {
      if (ids.has(lane.id) || lane.seat !== null && seats.has(lane.seat)) throw new Error('The lane registry names an owner twice. Repair it before allocating a lane.')
      ids.add(lane.id); if (lane.seat !== null) seats.add(lane.seat); if (lane.state === 'released') continue
      if (intervals.some((one) => lane.ports.start <= one.ports.end && one.ports.start <= lane.ports.end)) throw new Error('The lane registry has overlapping port leases. Repair it before allocating a lane.')
      intervals.push(lane)
    }
    this.#lanes = lanes; this.#loaded = true; this.#revision++
  }
  get loaded(): boolean { return this.#loaded }
  /** Changes only after a successful load or durable write. */
  get revision(): number { return this.#revision }
  list(): readonly Lane[] { if (!this.#loaded) throw new Error('Read the lane registry before allocating a lane.'); return this.#lanes.map((lane) => structuredClone(lane)) }
  save(lane: Lane): Promise<void> { return this.#serial.run(async () => {
    this.list(); const next = [...this.#lanes.filter((one) => one.id !== lane.id), laneOf(lane)]
    await mkdir(join(this.#file, '..'), { recursive: true }); await this.write(this.#file, { version: 1, lanes: next }); this.#lanes = next; this.#revision++
  }) }
}

const CALLS_AT_ONCE = 32
const LOOPBACK: readonly string[] = ['127.0.0.1', '::1']
const UNANSWERED = 'A port did not answer in time, so whether it is free is not known.'
/** How long a new lane waits for unused ports to come back before it takes a block beside them. */
const FREEING_WAIT_MS = 1000
type Dial = (options: { host: string; port: number }) => Socket
type Heard = 'taken' | 'nobody' | 'silent'
/* Windows tries a closed port again for about two seconds before it says it is refused, while a server answers at
   once: there, silence after the wait is how an empty port sounds. */
const SILENCE: Heard = process.platform === 'win32' ? 'nobody' : 'silent'

/**
 * Whether nothing listens on any port of the block. Taking a port on loopback
 * does not tell: macOS lets a second socket take 127.0.0.1 beside a server
 * bound to every address, which is how most dev servers bind. So each address
 * of this machine is also called, and one that answers holds the port. Calling,
 * unlike binding them, has the desk listen nowhere but on loopback.
 *
 * A call nobody answers in time says nothing either way, and this throws rather
 * than answer — at the first such address, since the ports are then kept
 * whatever the rest say and each further one is another wait. `taking`, a block
 * for a new lane, asks every one: a network address that says nothing is passed
 * over there, since a VPN that swallows the call would otherwise stop every
 * isolated Seat, and a block loopback says nothing about is not taken.
 */
export async function availablePorts(ports: Lane['ports'], deadline: number, taking = false, dial: Dial = connect): Promise<boolean> {
  const own = Object.values(networkInterfaces()).flatMap((one) => one ?? [])
    // A link-local address is only an address together with its interface.
    .filter((one) => !one.internal && !one.address.startsWith('fe80:')).map((one) => one.address)
  const calls = Array.from({ length: ports.end - ports.start + 1 }, (_, at) => ports.start + at)
    .flatMap((port) => [...LOOPBACK, ...own].map((host) => ({ host, port })))
  let unanswered = false
  // Some at once: an address that says nothing takes its whole wait, and there are only five seconds for all.
  for (let at = 0; at < calls.length; at += CALLS_AT_ONCE) {
    if (Date.now() >= deadline) throw new Error(DEADLINE)
    const heard = await Promise.all(calls.slice(at, at + CALLS_AT_ONCE)
      .map(async ({ host, port }) => ({ host, said: await ask(host, port, deadline, dial) })))
    if (heard.some(({ said }) => said === 'taken')) return false
    // Giving ports back, one silent address already keeps them.
    if (!taking && heard.some(({ said }) => said === 'silent')) throw new Error(UNANSWERED)
    if (heard.some(({ host, said }) => said === 'silent' && LOOPBACK.includes(host))) unanswered = true
  }
  if (unanswered) return false
  const held: ReturnType<typeof createServer>[] = []
  try {
    for (let port = ports.start; port <= ports.end; port++) {
      for (const host of LOOPBACK) {
        if (Date.now() >= deadline) throw new Error(DEADLINE)
        const server = createServer(); held.push(server)
        const free = await new Promise<boolean>((resolve, reject) => {
          const timer = setTimeout(() => { server.close(); reject(new Error(DEADLINE)) }, Math.max(1, deadline - Date.now()))
          server.once('error', (error: NodeJS.ErrnoException) => { clearTimeout(timer); if (error.code === 'EADDRINUSE') resolve(false); else if (host === '::1' && ['EAFNOSUPPORT', 'EADDRNOTAVAIL'].includes(error.code ?? '')) resolve(true); else reject(error) })
          server.listen({ host, port, exclusive: true, ipv6Only: host === '::1' }, () => { clearTimeout(timer); resolve(true) })
        })
        if (!free) return false
      }
    }
    return true
  } finally { await Promise.all(held.map((server) => new Promise<void>((resolve) => server.close(() => resolve())))) }
}

/** What an address says to a call on this port. */
function ask(host: string, port: number, deadline: number, dial: Dial, again = 2): Promise<Heard> {
  return new Promise<Heard>((resolve) => {
    const socket = dial({ host, port })
    const done = (heard: Heard): void => { clearTimeout(timer); socket.destroy(); resolve(heard) }
    // A busy desk can find the wait over before it has read an answer that is already there. One more turn of the
    // loop reads it first, and only then was there none.
    const timer = setTimeout(() => setImmediate(() => done(SILENCE)), Math.min(250, Math.max(1, deadline - Date.now())))
    // Refused, or no such address here: nobody. Anything else, the question was not answered. macOS hands out ports
    // in order, so a call can be given the very port it calls and be refused as `EINVAL`: it is made again.
    socket.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'EINVAL' && again > 0) { clearTimeout(timer); socket.destroy(); resolve(ask(host, port, deadline, dial, again - 1)); return }
      done(['ECONNREFUSED', 'EADDRNOTAVAIL', 'EAFNOSUPPORT', 'ENETUNREACH', 'EHOSTUNREACH'].includes(error.code ?? '') ? 'nobody' : 'silent')
    })
    // A port in the range the system hands out can be answered by the caller's own socket.
    socket.once('connect', () => done(socket.localPort === port && socket.localAddress === socket.remoteAddress ? 'nobody' : 'taken'))
  })
}
