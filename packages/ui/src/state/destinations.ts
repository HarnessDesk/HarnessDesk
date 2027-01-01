import type { FlowOrigin, RuntimeId, SessionKey, StartContext } from '@harnessdesk/protocol'
import { readView, type PaneView } from './layout'

export const SETTINGS_SECTIONS = ['profile', 'general', 'appearance', 'notifications', 'shortcuts', 'workspaces', 'archive', 'history', 'storage', 'runtimes', 'models', 'skills', 'hooks', 'extensions', 'permissions', 'browser', 'computer', 'simulator', 'lead', 'phone', 'machines'] as const
export type SettingsSection = typeof SETTINGS_SECTIONS[number]
export type WorkView = Extract<PaneView, { kind: 'conversation' | 'room' }>
export interface FlowPageStart {
  readonly context: StartContext
  readonly goal?: { readonly id: string; readonly revision: number }
  readonly task?: string
  readonly done?: string
}
export type SettingsRoute =
  /** `nonce` is per click and never kept, as a Lead door's is: the same row's door clicked again shows it again. */
  | { readonly kind: 'section'; readonly section: SettingsSection; readonly focus: string | null; readonly nonce?: number }
  | { readonly kind: 'project'; readonly root: string }
  | { readonly kind: 'skill'; readonly name: string }
  | { readonly kind: 'add-runtime' }
  | { readonly kind: 'runtime'; readonly runtime: RuntimeId }
  | { readonly kind: 'account'; readonly runtime: RuntimeId; readonly key: string }
export type PageDestination =
  /** `nonce` is per click and never kept: a door opened again on the same row is a new request to show it. */
  | { readonly kind: 'lead'; readonly focus?: string; readonly nonce?: number }
  | { readonly kind: 'settings'; readonly route: SettingsRoute }
  | { readonly kind: 'dashboard'; readonly view: 'overview' | 'plans' | 'spend' | 'activity' | 'projects'; readonly scope: RuntimeId | null }
  | { readonly kind: 'agents'; readonly id: string | null }
  | { readonly kind: 'teams'; readonly filter: 'active' | 'needs-you' | 'settled' }
  | { readonly kind: 'flows'; readonly root: string | null; readonly id: string | null; readonly origin: FlowOrigin | null; readonly name?: string; readonly start?: FlowPageStart }
  | { readonly kind: 'library'; readonly section: 'skill'; readonly id?: string }
  | { readonly kind: 'library'; readonly section: 'mcp' | 'changes'; readonly id?: never }
  | { readonly kind: 'plugins'; readonly section: 'installed' | 'capabilities'; readonly id: string | null }
  /** `member`: opened from a Team, it is this member's changes, and its notes and questions go to that conversation.
      `whole`: opened from all that is not merged yet, which can be more than that conversation's. */
  | { readonly kind: 'changes-review'; readonly root: string | null; readonly returnTo: WorkView; readonly member?: SessionKey; readonly whole?: true; readonly commit?: string }
  /** A plugin's own screen, by plugin id (docs/plugin-isolation.md). */
  | { readonly kind: 'app'; readonly id: string }
export type Destination = PageDestination | { readonly kind: 'work'; readonly view: WorkView }
export interface DestinationHistory {
  readonly current: Destination
  readonly back: readonly Destination[]
  readonly forward: readonly Destination[]
}
export const destinationOf = (view: WorkView): Destination => ({ kind: 'work', view })
export const sameDestination = (a: Destination, b: Destination): boolean => JSON.stringify(readDestination(a, true)) === JSON.stringify(readDestination(b, true))
const nonceOf = (destination: Destination): number | undefined => destination.kind === 'lead' ? destination.nonce
  : destination.kind === 'settings' && destination.route.kind === 'section' ? destination.route.nonce : undefined
export const visitDestination = (history: DestinationHistory, target: Destination, replace = false): DestinationHistory =>
  sameDestination(history.current, target)
    // The same place asked for again by a door's new click: nothing is pushed, but the page hears the click.
    ? nonceOf(target) !== undefined && nonceOf(target) !== nonceOf(history.current) ? { ...history, current: target } : history
    : {
    current: target,
    back: replace ? history.back : [...history.back, history.current].slice(-50),
    forward: replace ? history.forward : [],
  }
export const stepDestination = (history: DestinationHistory, direction: 'back' | 'forward'): DestinationHistory | null => {
  const from = history[direction], target = from.at(-1)
  if (!target) return null
  const other = direction === 'back' ? 'forward' : 'back'
  return { ...history, current: target, [direction]: from.slice(0, -1), [other]: [...history[other], history.current].slice(-50) }
}

/** Leave the Settings section stack in one move while retaining each route for Forward. */
export const leaveSettingsDestination = (history: DestinationHistory): DestinationHistory | null => {
  if (history.current.kind !== 'settings') return null
  let destinationIndex = -1
  for (let index = history.back.length - 1; index >= 0; index--) {
    if (history.back[index]?.kind !== 'settings') { destinationIndex = index; break }
  }
  if (destinationIndex < 0) return null
  return {
    current: history.back[destinationIndex]!,
    back: history.back.slice(0, destinationIndex),
    forward: [...history.forward, history.current, ...history.back.slice(destinationIndex + 1).reverse()].slice(-50),
  }
}

/**
 * Where **Back to Library** goes from the Changes page.
 *
 * Step back when a Library page is directly behind it, so the section — and a
 * skill detail — is restored exactly as it was left. Changes can also be
 * reached from a toast raised elsewhere, with no Library page in history at
 * all; then the fallback visits the Library section the person last used,
 * falling back to Skills. This reads the store's one history; it adds none.
 */
export const libraryBack = (history: DestinationHistory): { readonly step: true } | { readonly step: false; readonly section: 'skill' | 'mcp' } => {
  const previous = history.back.at(-1)
  if (previous?.kind === 'library' && previous.section !== 'changes') return { step: true }
  for (let index = history.back.length - 1; index >= 0; index--) {
    const entry = history.back[index]
    if (entry?.kind === 'library' && entry.section !== 'changes') return { step: false, section: entry.section }
  }
  return { step: false, section: 'skill' }
}

/** What leaving a page needs from the store, named here so this file stays free of it. */
interface DestinationStore {
  getSnapshot(): { readonly workbench: { readonly navigation: DestinationHistory } }
  navigateBack(): unknown
  openDestination(destination: { readonly kind: 'library'; readonly section: 'skill' }): unknown
}

/** Back from a skill detail returns to the skills catalogue. */
export const leaveSkillDetail = (store: DestinationStore): void => {
  const previous = store.getSnapshot().workbench.navigation.back.at(-1)
  if (previous?.kind === 'library' && previous.section === 'skill' && previous.id === undefined) void store.navigateBack()
  else store.openDestination({ kind: 'library', section: 'skill' })
}

const object = (raw: unknown): Record<string, unknown> | null =>
  typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? raw as Record<string, unknown> : null
const string = (raw: unknown): raw is string => typeof raw === 'string' && raw.length > 0
const nullable = (raw: unknown): raw is string | null => raw === null || string(raw)
const oneOf = <T extends string>(raw: unknown, values: readonly T[]): raw is T => typeof raw === 'string' && values.includes(raw as T)
const flowPageStart = (raw: unknown, root: string | null): FlowPageStart | null => {
  const data = object(raw), input = object(data?.context)
  if (!root || !data || !input || input.root !== root) return null
  let context: StartContext
  switch (input.kind) {
    case 'project': case 'working-diff': context = { kind: input.kind, root }; break
    case 'branch': if (!string(input.branch)) return null; context = { kind: input.kind, root, branch: input.branch }; break
    case 'diff': if (!string(input.from) || !string(input.to)) return null; context = { kind: input.kind, root, from: input.from, to: input.to }; break
    case 'pull-request': if (typeof input.number !== 'number' || !Number.isSafeInteger(input.number) || input.number < 1) return null; context = { kind: input.kind, root, number: input.number }; break
    default: return null
  }
  const goal = object(data.goal)
  if (data.goal !== undefined && (!goal || !string(goal.id) || typeof goal.revision !== 'number' || !Number.isSafeInteger(goal.revision) || goal.revision < 0)) return null
  if ((data.task !== undefined && typeof data.task !== 'string') || (data.done !== undefined && typeof data.done !== 'string')) return null
  return { context, ...(goal ? { goal: { id: goal.id as string, revision: goal.revision as number } } : {}),
    ...(typeof data.task === 'string' ? { task: data.task } : {}), ...(typeof data.done === 'string' ? { done: data.done } : {}) }
}
const workView = (raw: unknown): WorkView | null => {
  const record = object(raw)
  if (!record || !oneOf(record.kind, ['conversation', 'room'])) return null
  if (record.kind === 'room' && !string(record.room)) return null
  if (record.kind === 'conversation' && !nullable(record.session)) return null
  const view = readView(raw)
  return view.kind === 'conversation' || view.kind === 'room' ? view : null
}
export const destinationAvailable = (destination: Destination, leadAvailable = false): boolean => destination.kind !== 'lead' || leadAvailable

/** Withdrawing a capability removes its visits, including dormant Back/Forward entries. */
export const availableDestinationHistory = (history: DestinationHistory, fallback: () => Destination, leadAvailable = false): DestinationHistory => {
  const keep = (entry: Destination) => destinationAvailable(entry, leadAvailable)
  if (keep(history.current) && history.back.every(keep) && history.forward.every(keep)) return history
  return { current: keep(history.current) ? history.current : fallback(), back: history.back.filter(keep), forward: history.forward.filter(keep) }
}

export const readDestination = (raw: unknown, leadAvailable = false): Destination | null => {
  const data = object(raw)
  if (!data) return null
  switch (data.kind) {
    case 'lead': return leadAvailable ? { kind: 'lead', ...(typeof data.focus === 'string' ? { focus: data.focus } : {}) } : null
    case 'work': { const view = workView(data.view); return view ? destinationOf(view) : null }
    case 'settings': {
      const route = object(data.route)
      if (!route) return null
      switch (route.kind) {
        case 'section':
          return oneOf(route.section, SETTINGS_SECTIONS) && nullable(route.focus)
          ? { kind: 'settings', route: { kind: 'section', section: route.section, focus: route.focus } } : null
        case 'project': return string(route.root) ? { kind: 'settings', route: { kind: 'project', root: route.root } } : null
        case 'skill': return string(route.name) ? { kind: 'settings', route: { kind: 'skill', name: route.name } } : null
        case 'add-runtime': return { kind: 'settings', route: { kind: 'add-runtime' } }
        case 'runtime': return string(route.runtime) ? { kind: 'settings', route: { kind: 'runtime', runtime: route.runtime as RuntimeId } } : null
        case 'account': return string(route.runtime) && string(route.key)
          ? { kind: 'settings', route: { kind: 'account', runtime: route.runtime as RuntimeId, key: route.key } } : null
        default: return null
      }
    }
    case 'dashboard': return oneOf(data.view, ['overview', 'plans', 'spend', 'activity', 'projects']) && nullable(data.scope)
      ? { kind: 'dashboard', view: data.view, scope: data.scope as RuntimeId | null } : null
    case 'agents': return nullable(data.id) ? { kind: 'agents', id: data.id } : null
    case 'teams': return oneOf(data.filter, ['active', 'needs-you', 'settled']) ? { kind: 'teams', filter: data.filter } : null
    case 'flows': {
      if (!(nullable(data.root) && nullable(data.id)
      && (data.origin === null || oneOf(data.origin, ['project', 'user', 'plugin', 'builtin']))
      && (data.id === null ? data.origin === null : data.root !== null && data.origin !== null))) return null
      const start = data.start === undefined ? undefined : flowPageStart(data.start, data.root)
      if (start === null) return null
      return { kind: 'flows', root: data.root, id: data.id, origin: data.origin, ...(string(data.name) ? { name: data.name } : {}), ...(start ? { start } : {}) }
    }
    case 'library': {
      if (data.section === 'skill') return data.id === undefined ? { kind: 'library', section: 'skill' }
        : string(data.id) ? { kind: 'library', section: 'skill', id: data.id } : null
      return oneOf(data.section, ['mcp', 'changes']) && data.id === undefined ? { kind: 'library', section: data.section } : null
    }
    case 'plugins': return oneOf(data.section, ['installed', 'capabilities']) && nullable(data.id)
      ? { kind: 'plugins', section: data.section, id: data.id } : null
    case 'changes-review': { const view = workView(data.returnTo); return nullable(data.root) && view
      ? { kind: 'changes-review', root: data.root, returnTo: view, ...(view.kind === 'room' && string(data.member) ? { member: data.member as SessionKey } : {}), ...(data.whole === true ? { whole: true as const } : {}),
        ...(string(data.commit) && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(data.commit) ? { commit: data.commit } : {}) } : null }
    case 'app': return string(data.id) && /^[a-z0-9][a-z0-9-]{0,62}$/.test(data.id) ? { kind: 'app', id: data.id } : null
    default: return null
  }
}
export const readDestinationHistory = (raw: unknown, fallback: Destination, leadAvailable = false): DestinationHistory => {
  const record = object(raw)
  const entries = (value: unknown): Destination[] => Array.isArray(value)
    ? value.flatMap(item => { const read = readDestination(item, leadAvailable); return read ? [read] : [] }).slice(-50) : []
  return { current: readDestination(record?.current, leadAvailable) ?? fallback, back: entries(record?.back), forward: entries(record?.forward) }
}
