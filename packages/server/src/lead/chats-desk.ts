import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { LeadProjectRefusedError, type LeadPermissionCall } from '@harnessdesk/lead'
import { runtimeId, sessionId, type HostParams, type HostResult, type LeadProject, type RuntimeId, type SessionId, type Turn } from '@harnessdesk/protocol'
import { leadProjectOf } from './assembly.js'
import { folderPlace, type FolderPlace } from '../folder-place.js'
import { LeadChatLane, type LeadChatActivity, type LeadChats } from './chats.js'

/** One of the person's projects, by the name the Lead calls it, and where its folder is now (`FolderPlace`). */
export interface LeadListedProject { readonly name: string; readonly root: string; readonly state: FolderPlace['state'] }

export interface LeadDeskChatsPorts {
  /** Where work goes when nobody names a project. Read at each use: a repeat or a trigger may move it. */
  readonly selected: () => LeadProject
  /** The person's list of projects, each name one real folder, the ones that are gone or do not answer included. */
  readonly projects: () => Promise<readonly LeadListedProject[]>
  /** The folder a chat belongs to: its own, or the checkout a test of it was made from. */
  readonly folder: (id: string) => string | null
  /** The folder a chat really works in, when that is not the project's: the checkout of a test. */
  readonly checkout?: (id: string) => string | null
  /** Where a folder is now, within a deadline: `folderPlace`, unless a test has a disk of its own. */
  readonly place?: (path: string) => Promise<FolderPlace>
  /** The projects whose chats the Lead followed before a restart. */
  readonly followed: () => Promise<readonly string[]>
  readonly open: (project: LeadProject, lane: LeadChatLane) => LeadChats
}

const refuse = (message: string): never => { throw new Error(message) }
const OUTSIDE = 'That session is outside the Lead project scope.'
/** A name as it is compared: the person's case and spaces are not part of it. */
const plain = (name: string): string => name.trim().toLowerCase().replace(/\s+/g, ' ')

/**
 * The Lead's ordinary chats in every project at once.
 *
 * Each open project has its own controller (`LeadChats`) with its own permission file, watch list and stuck-chat
 * record, so one project's rules never answer for another's. This class only decides which of them a call is for, and
 * keeps every one of them alive: work started in a second project does not stop the desk from watching the first.
 *
 * A project is reached by the name of one of the person's open projects, never by a path the model wrote; the host
 * turns the name into the folder in `target`, before any permission is decided. A project that cannot be worked in now
 * (its folder is gone, does not answer, or is not open here) is refused there too, by name (`LeadProjectRefusedError`).
 */
export class LeadDeskChats {
  readonly #lane = new LeadChatLane()
  readonly #rooms = new Map<string, LeadChats>()
  readonly #names = new Map<string, string>()
  readonly #homes = new Map<string, string>()
  #closed = false
  /** Projects with a followed chat that are not open now: opened again, they are watched again. */
  readonly #away = new Set<string>()
  #ready: Promise<void>
  constructor(private readonly ports: LeadDeskChatsPorts) {
    const selected = this.#room(ports.selected())
    this.#ready = this.#restore(selected)
    void this.#ready.catch(() => {})
  }
  async #restore(selected: LeadChats): Promise<void> {
    const followed = await this.ports.followed().catch(() => [])
    // A folder the person has closed since keeps its record and is not watched.
    const open = new Set((await this.#projects()).filter(one => one.state !== 'gone').map(one => one.root))
    if (!this.#closed) for (const root of followed) if (open.has(root)) this.#room(leadProjectOf(root)); else this.#away.add(root)
    await selected.restore()
    await Promise.all([...this.#rooms.values()].map(room => room.restore()))
  }
  restore(): Promise<void> { return this.#ready }

  #room(project: LeadProject): LeadChats {
    let room = this.#rooms.get(project.path)
    // Its own copy: the selected project is one object the desk moves, and a controller is for one project for good.
    if (!room) this.#rooms.set(project.path, room = this.ports.open({ ...project }, this.#lane))
    return room
  }
  get #selected(): LeadChats { return this.#room(this.ports.selected()) }
  /** The desk moved the selected project. The earlier one is watched as before. */
  select(): void { if (!this.#closed) this.#room(this.ports.selected()) }

  async #projects(): Promise<readonly LeadListedProject[]> {
    const listed = await this.ports.projects()
    for (const { name, root } of listed) this.#names.set(root, name)
    return listed
  }

  /** The project on the list a chat is in, or the selected one, with where its folder is now. Null for a chat in any other folder. */
  async #listed(id: string): Promise<{ readonly project: LeadProject; readonly state: FolderPlace['state'] } | null> {
    const folder = this.ports.folder(id)
    if (!folder) return null
    const { state, path } = await (this.ports.place ?? folderPlace)(folder), selected = this.ports.selected()
    if (path === selected.path) return { project: selected, state }
    const listed = (await this.#projects()).find(one => one.root === path)
    return listed ? { project: leadProjectOf(path), state: listed.state } : null
  }
  /** The project a chat is in, while its folder is there. */
  async #home(id: string): Promise<LeadProject | null> {
    const listed = await this.#listed(id)
    return listed?.state === 'there' ? listed.project : null
  }
  /** Another project than the selected one is worked in only while its folder is there and open here. Why not is said by name. */
  async #workable(project: LeadProject, state: FolderPlace['state']): Promise<LeadProject> {
    if (state !== 'there') throw new LeadProjectRefusedError(state === 'gone' ? 'lead-project-gone' : 'lead-project-silent')
    if (!await this.#room(project).inScope()) throw new LeadProjectRefusedError('lead-project-not-open')
    return project
  }
  /** The project a call about a chat is for. The selected one answers for itself, and for a chat in no project. */
  async #chatHome(id: string): Promise<LeadProject | null> {
    const listed = await this.#listed(id)
    if (!listed || listed.project.path === this.ports.selected().path) return listed?.project ?? null
    return this.#workable(listed.project, listed.state)
  }
  /** The folder a chat works in, only while that is an open project or the selected one. */
  async folderOf(id: string): Promise<string | null> { return await this.#home(id) ? this.ports.checkout?.(id) ?? this.ports.folder(id) : null }
  #remember(id: string, root: string): void {
    this.#homes.delete(id); this.#homes.set(id, root)
    while (this.#homes.size > 256) this.#homes.delete(this.#homes.keys().next().value!)
  }

  /**
   * The project a call is about, and the call with that project as its folder. A call that names none is about the
   * selected project; one about a chat is about the chat's own. Resolving a resolved call changes nothing, because the
   * desk asks again at every step. Null for a name no project on the list has; a project that is on it and cannot be
   * worked in now is refused by name.
   */
  async target(call: LeadPermissionCall): Promise<{ readonly project: LeadProject; readonly call: LeadPermissionCall } | null> {
    const selected = this.ports.selected(), params = call.params as Record<string, unknown>
    const about = (project: LeadProject, next: Record<string, unknown> = params) => {
      this.#room(project)
      return { project, call: next === params ? call : { method: call.method, params: next } as unknown as LeadPermissionCall }
    }
    switch (call.method) {
      case 'lead/chat/read': case 'lead/chat/send': case 'lead/chat/stop': {
        const id = String(params['id'] ?? ''), home = await this.#chatHome(id)
        if (home) this.#remember(id, home.path)
        // The controller of the selected project refuses a chat in no project, in its own words.
        return about(home ?? selected)
      }
      case 'lead/chat/list': case 'lead/chat/start': {
        const { project: named, ...rest } = params
        // A moved chat stays in the project the work is in, whatever else was said.
        if (typeof params['moveFrom'] === 'string') {
          const home = await this.#chatHome(params['moveFrom']) ?? selected
          if (home.path === selected.path) return about(selected, named === undefined ? params : rest)
          return about(home, named === home.path ? params : { ...rest, project: home.path })
        }
        if (typeof named !== 'string') return about(selected)
        if (named === selected.path) return about(selected, rest)
        const listed = await this.#projects(), wanted = plain(named), alike = listed.filter(one => plain(one.name) === wanted)
        // A name with another spelling is the project that is there before it is one that is gone.
        const found = listed.find(one => one.root === named) ?? listed.find(one => one.name === named) ??
          only(alike.filter(one => one.state !== 'gone')) ?? only(alike)
        if (!found) return null
        const { root } = found
        if (root === selected.path) return about(selected, rest)
        return about(await this.#workable(leadProjectOf(root), found.state), root === named ? params : { ...rest, project: root })
      }
      // A look that names no project is about the selected one: a refusal would teach the model nothing.
      case 'goal/list': return about(selected, params['root'] === undefined ? { ...params, root: selected.path } : params)
      case 'flow/executions': return about(selected, params['project'] === undefined && params['team'] === undefined ? { ...params, project: selected.path } : params)
      case 'library/read': return about(selected, params['cwd'] === undefined ? { ...params, cwd: selected.path } : params)
      default: return about(selected)
    }
  }

  /** The controller that holds a chat, without waiting: by its folder, else by where it was last found. */
  #holding(id: string): LeadChats | undefined {
    const folder = this.ports.folder(id)
    return (folder === null ? undefined : this.#rooms.get(folder)) ?? this.#rooms.get(this.#homes.get(id) ?? '')
  }
  #named(params: { readonly project?: string; readonly moveFrom?: string }): LeadChats {
    if (params.project !== undefined) return this.#rooms.get(params.project) ?? refuse('Lead project is outside the selected scope.')
    return (params.moveFrom === undefined ? undefined : this.#holding(params.moveFrom)) ?? this.#selected
  }
  list(params: HostParams<'lead/chat/list'>): Promise<HostResult<'lead/chat/list'>> { return this.#named(params).list(params) }
  async read(params: HostParams<'lead/chat/read'>): Promise<HostResult<'lead/chat/read'>> { return (this.#holding(params.id) ?? this.#selected).read(params) }
  async start(params: HostParams<'lead/chat/start'>): Promise<HostResult<'lead/chat/start'>> {
    const room = this.#named(params), result = await room.start(params)
    const name = params.project === undefined || !result.id ? undefined : this.#names.get(params.project)
    return name ? { ...result, project: name } : result
  }
  send(...args: Parameters<LeadChats['send']>): ReturnType<LeadChats['send']> { return (this.#holding(args[0].id) ?? this.#selected).send(...args) }
  stop(params: HostParams<'lead/chat/stop'>): Promise<HostResult<'lead/chat/stop'>> { return (this.#holding(params.id) ?? this.#selected).stop(params) }

  /** What a chat did, told to the controller that follows it. The state is read here, while the host handles the event. */
  changed(...[runtime, session, turn, ranOutOn]: Parameters<LeadChats['changed']>): Promise<void> {
    const id = `${runtime}:${session}`, room = this.#holding(id)
    if (!room && this.#away.has(this.ports.folder(id) ?? '')) return this.#back(id).then(found => found?.changed(runtime, session, turn, ranOutOn))
    return room ? room.changed(runtime, session, turn, ranOutOn)
      : Promise.all([...this.#rooms.values()].map(one => one.changed(runtime, session, turn, ranOutOn))).then(() => {})
  }
  /** The person wrote to the Lead, about a chat of any project. */
  personWrote(): void { for (const room of this.#rooms.values()) room.personWrote() }
  /** A followed chat of a project the person has opened again: its controller takes up its list. */
  async #back(id: string): Promise<LeadChats | undefined> {
    const home = await this.#home(id)
    if (!home || this.#closed) return undefined
    this.#away.delete(home.path)
    const room = this.#room(home)
    await room.restore()
    return room
  }
  /** Every followed chat's state, for a connection that begins: at most 64, taken from the newest of each project in turn. */
  async activities(): Promise<readonly LeadChatActivity[]> {
    await this.#ready.catch(() => {})
    const lists = await Promise.all([...this.#rooms.values()].map(room => room.activities())), taken: LeadChatActivity[] = []
    for (let back = 1; taken.length < 64 && lists.some(list => list.length >= back); back++)
      for (const list of lists) if (list.length >= back && taken.length < 64) taken.push(list.at(-back)!)
    return taken.reverse()
  }
  async canRead(id: string): Promise<boolean> {
    const home = await this.#home(id)
    if (!home) return false
    this.#remember(id, home.path)
    return this.#room(home).canRead(id)
  }
  async recovers(id: string): Promise<boolean> {
    const room = this.#holding(id)
    if (room) return room.recovers(id)
    for (const one of this.#rooms.values()) if (await one.recovers(id)) return true
    return false
  }
  workingTitle(id: string): string | null { return (this.#holding(id) ?? this.#selected).workingTitle(id) }
  workState(id: string): ReturnType<LeadChats['workState']> { return (this.#holding(id) ?? this.#selected).workState(id) }
  liveHeld(include?: (id: string) => boolean): number { return [...this.#rooms.values()].reduce((sum, room) => sum + room.liveHeld(include), 0) }
  get effectsQueued(): boolean { return this.#selected.effectsQueued }
  clearEffects(): void { this.#lane.clear() }

  /** The stuck chats of every project. */
  readonly incidents = {
    waiting: (id: string): boolean => [...this.#rooms.values()].some(room => room.incidents?.waiting(id)),
    stop: async (id: string): Promise<boolean> => (await Promise.all([...this.#rooms.values()].map(room => room.incidents?.stop(id) ?? false))).some(Boolean),
    cancel: (heldToo = false): void => { for (const room of this.#rooms.values()) room.incidents?.cancel(heldToo) },
    idle: async (): Promise<void> => { await Promise.all([...this.#rooms.values()].map(room => room.incidents?.idle())) },
  }
  async idle(retries = true): Promise<void> { await this.#ready.catch(() => {}); await Promise.all([...this.#rooms.values()].map(room => room.idle(retries))) }
  async close(): Promise<void> {
    this.#closed = true
    await this.#ready.catch(() => {})
    await Promise.all([...this.#rooms.values()].map(room => room.close()))
  }
}
const only = <T>(items: readonly T[]): T | undefined => items.length === 1 ? items[0] : undefined

/** Each project's stuck chats are its own file. */
export const leadIncidentFile = (directory: string, project: LeadProject): string => join(directory, 'incidents', `${project.id}.json`)
/** The one file an earlier desk kept, for whichever project was selected, becomes that project's. Once, at start. */
export const adoptLeadIncidents = (directory: string): void => {
  const before = join(directory, 'incidents.json')
  try {
    const stat = lstatSync(before)
    if (!stat.isFile() || stat.size > 1024 * 1024) return
    const project = (JSON.parse(readFileSync(before, 'utf8')) as { project?: unknown } | null)?.project
    if (typeof project !== 'string') return
    const after = leadIncidentFile(directory, leadProjectOf(project))
    if (existsSync(after)) return
    mkdirSync(join(directory, 'incidents'), { recursive: true, mode: 0o700 })
    renameSync(before, after)
  } catch { /* None, or one that cannot be read: the project starts with an empty record, as it did before. */ }
}
/** A chat's runtime and session, or null for a reference that is no chat id. */
export const leadChatAddress = (id: string): { readonly runtime: RuntimeId; readonly session: SessionId } | null => {
  const at = id.indexOf(':')
  return at < 1 || at === id.length - 1 ? null : { runtime: runtimeId(id.slice(0, at)), session: sessionId(id.slice(at + 1)) }
}
