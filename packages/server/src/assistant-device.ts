import { PHONE_FLOW_GOAL_CHARS, PHONE_START_KEY, PHONE_START_REFUSALS, type PhoneRunState, type PhoneStartRefusal, type PhoneTier, type PhoneWorkPhase } from '@harnessdesk/protocol'
import { PhoneCallError, type DeviceSurface } from '@harnessdesk/phone-link'

/**
 * An assistant connected through the person's account: a device that reads a little and, when the person ticked it,
 * starts a saved Flow.
 *
 * Unlike a phone, it is not end-to-end encrypted to a person. HarnessDesk's own service holds its key and passes on
 * what it is sent, so that service, and the assistant's company, can read every answer. The person agreed to four
 * kinds of words passing that way and no others: a project's name, a Flow's name, a Team's goal and the state of a
 * Run. The desk is what holds it to that. Every call is made anew from the few things named here, and so is every
 * answer: ids, times, counts and yes or no beside those four, and nothing that this file does not name. A field added
 * to a phone's answer later reaches no assistant. A saved Flow's own id is its file's name, which is none of the four:
 * the Flow door gives an assistant a word of its own for it.
 *
 * Never here: a conversation, code, a command, a check's name or output, a path, a file, a branch, a commit, a review, a
 * reason in words, an agent, a model, a seat, or the name of a computer, a phone or a person.
 *
 * `docs/device-kinds.md` holds the list as a table; `test/assistant-device.test.ts` fails when an answer, this file
 * and that table differ. A longer list is the person's decision before it is code.
 */
export const ASSISTANT_SURFACE: DeviceSurface = {
  methods: {
    'workspace/read': 'read',
    'workspace/team/flows': 'read',
    'workspace/team/receipt': 'read',
    'workspace/team/run/read': 'read',
    'workspace/team/preview': 'run',
    'workspace/team/start': 'run',
    'phone/unpair': 'read',
  },
  // It holds no connection open and hears nothing: it asks, once for each thing the person asked it.
  topics: {},
}

/** One Team, as an assistant is told of it. `title` is the goal's sentence. */
export interface AssistantTeam {
  readonly id: string
  readonly kind: 'team'
  readonly title: string
  readonly project?: string
  readonly phase: PhoneWorkPhase
  readonly updatedAt: number
  readonly team?: { readonly run: { readonly id: string; readonly state: PhoneRunState; readonly needs: number } }
}
export interface AssistantWork {
  readonly projects: readonly string[]
  readonly items: readonly AssistantTeam[]
  readonly capabilities: { readonly startFlow: boolean }
}
export interface AssistantFlows { readonly flows: readonly { readonly id: string; readonly revision: string; readonly name: string }[]; readonly code?: PhoneStartRefusal }
export type AssistantPreview =
  | { readonly key: string; readonly goal: string; readonly project: string; readonly flow: { readonly name: string }; readonly expiresAt: number; readonly startsLeft: number }
  | { readonly key: string; readonly code: PhoneStartRefusal }
export interface AssistantStart { readonly id: string; readonly run?: string; readonly code?: PhoneStartRefusal }
export interface AssistantReceipt { readonly state: 'unknown' | 'previewed' | 'starting' | 'started' | 'failed'; readonly id?: string; readonly run?: string; readonly code?: PhoneStartRefusal }
/** `needs` is how many things wait for the person, never what they are. */
export interface AssistantRun {
  readonly team: string
  readonly run: string
  readonly flow: { readonly name: string }
  readonly state: PhoneRunState | 'unknown'
  readonly needs: number
  readonly startedAt?: number
  readonly endedAt?: number
}

const PHASES: ReadonlySet<unknown> = new Set<PhoneWorkPhase>(['running', 'needsYou', 'watching', 'done'])
const RUN_STATES: ReadonlySet<unknown> = new Set<PhoneRunState>(['running', 'needs-you', 'checks-failed', 'changes-requested', 'ready', 'stopped', 'done'])
const RECEIPTS: ReadonlySet<unknown> = new Set<AssistantReceipt['state']>(['unknown', 'previewed', 'starting', 'started', 'failed'])
const REFUSALS: ReadonlySet<unknown> = new Set(PHONE_START_REFUSALS)
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const REVISION = /^[0-9a-f]{6,64}$/

type Fields = Readonly<Record<string, unknown>>
const fields = (value: unknown): Fields => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Fields : {}
const list = (value: unknown): readonly unknown[] => Array.isArray(value) ? value : []
const words = (value: unknown, limit: number): string => typeof value === 'string' ? value.slice(0, limit) : ''
/** An id is letters and a few marks: it can hold no path and no sentence, whatever it was handed. */
const ident = (value: unknown): string => typeof value === 'string' && ID.test(value) ? value : ''
const requestKey = (value: unknown): string => typeof value === 'string' && PHONE_START_KEY.test(value) ? value : ''
const amount = (value: unknown): number => Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : 0
const moment = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
/** Why a start was refused, as its code. The sentence beside it can name an agent or a seat, so it stays here. */
const refusal = (value: unknown): PhoneStartRefusal => REFUSALS.has(value) ? value as PhoneStartRefusal : 'failed'
const refused = (from: Fields): boolean => from['code'] !== undefined || from['problem'] !== undefined

/** What an assistant's `workspace/read` is made with beside the phone's rows, from the host. */
export interface AssistantDesk {
  /** The Teams the person wrapped, which a phone's rows do not say: to a phone one is a Team that is done. */
  readonly wrapped: ReadonlySet<string>
  /** The names a call may use for a project (`AssistantProjects`). */
  readonly projects: readonly string[]
  /** What each Team's project is called to it, by the Team's id: none for a Team in a folder it may not work in. */
  readonly projectOf: ReadonlyMap<string, string>
}
/**
 * The projects it may work in, by name. A home folder opened as a project is not one of them, and its name is the
 * person's own: `offered` is what a call may name, and `of` is what the project a Team's folder is in is called to it,
 * or null when that is none of these.
 */
export interface AssistantProjects { readonly offered: readonly string[]; readonly of: (folder: string) => string | null }
/** The desk's part of an assistant's `workspace/read`, from its own list of Teams, which knows each one's folder. */
export const assistantDesk = (goals: readonly { readonly goal: { readonly id: unknown; readonly state: string; readonly root: string } }[], projects: AssistantProjects): AssistantDesk => ({
  wrapped: new Set(goals.flatMap(({ goal }) => goal.state === 'wrapped' ? [String(goal.id)] : [])),
  projects: projects.offered,
  projectOf: new Map(goals.flatMap(({ goal }) => { const name = projects.of(goal.root); return name === null ? [] : [[String(goal.id), name] as const] })),
})
const NOTHING: AssistantDesk = { wrapped: new Set(), projects: [], projectOf: new Map() }

const team = (value: unknown, { wrapped, projectOf }: AssistantDesk): AssistantTeam | null => {
  const item = fields(value), id = ident(item['id']), updatedAt = moment(item['updatedAt'])
  // A conversation's row carries a conversation's title: only Teams are told, and none the person wrapped.
  if (item['kind'] !== 'team' || !id || wrapped.has(id) || !PHASES.has(item['phase']) || updatedAt === undefined) return null
  // The row's own `project` is a folder's name, which can be the person's: what the desk calls it to an assistant is told instead.
  const project = words(projectOf.get(id), 120), run = fields(fields(item['team'])['run']), runId = ident(run['id'])
  return {
    id, kind: 'team', title: words(item['title'], 300), ...(project ? { project } : {}), phase: item['phase'] as PhoneWorkPhase, updatedAt,
    ...(runId && RUN_STATES.has(run['state']) ? { team: { run: { id: runId, state: run['state'] as PhoneRunState, needs: amount(run['needs']) } } } : {}),
  }
}

const RESULTS: Readonly<Record<string, (from: Fields, tiers: readonly PhoneTier[], desk: AssistantDesk) => unknown>> = {
  'workspace/read': (from, tiers, desk): AssistantWork => ({
    projects: desk.projects.flatMap(name => { const said = words(name, 120); return said ? [said] : [] }),
    items: list(from['items']).flatMap(item => { const row = team(item, desk); return row ? [row] : [] }),
    // Its own permission, never the phones' switch: what it may do is on its own row.
    capabilities: { startFlow: tiers.includes('run') },
  }),
  'workspace/team/flows': (from): AssistantFlows => refused(from) ? { flows: [], code: refusal(from['code']) } : {
    flows: list(from['flows']).flatMap(value => {
      const flow = fields(value), id = ident(flow['id']), revision = words(flow['revision'], 64)
      return id && REVISION.test(revision) ? [{ id, revision, name: words(flow['name'], 80) }] : []
    }),
  },
  // The goal goes back whole, as the desk took it: the person agrees to exactly that sentence.
  'workspace/team/preview': (from): AssistantPreview => refused(from) ? { key: requestKey(from['key']), code: refusal(from['code']) } : {
    key: requestKey(from['key']), goal: words(from['goal'], PHONE_FLOW_GOAL_CHARS), project: words(from['project'], 120),
    flow: { name: words(fields(from['flow'])['name'], 80) }, expiresAt: moment(from['expiresAt']) ?? 0, startsLeft: amount(from['startsLeft']),
  },
  'workspace/team/start': (from): AssistantStart => {
    const id = ident(from['id']), run = ident(from['run'])
    return refused(from) || !id ? { id: '', code: refusal(from['code']) } : { id, ...(run ? { run } : {}) }
  },
  'workspace/team/receipt': (from): AssistantReceipt => {
    const state = RECEIPTS.has(from['state']) ? from['state'] as AssistantReceipt['state'] : 'unknown'
    const id = ident(from['id']), run = ident(from['run'])
    return { state, ...(state === 'started' && id ? { id } : {}), ...(state === 'started' && run ? { run } : {}), ...(state === 'failed' ? { code: refusal(from['code']) } : {}) }
  },
  'workspace/team/run/read': (from): AssistantRun => {
    const startedAt = moment(from['startedAt']), endedAt = moment(from['endedAt'])
    return {
      team: ident(from['team']), run: ident(from['run']), flow: { name: words(fields(from['flow'])['name'], 80) },
      state: RUN_STATES.has(from['state']) ? from['state'] as PhoneRunState : 'unknown', needs: list(from['needs']).length,
      ...(startedAt === undefined ? {} : { startedAt }), ...(endedAt === undefined ? {} : { endedAt }),
    }
  },
  'phone/unpair': () => ({}),
}

/**
 * An assistant's answer to a call in its table, made field by field. A call with no entry here answers nothing, and
 * the work read with no `desk` names no project.
 */
export const assistantResult = (method: string, result: unknown, tiers: readonly PhoneTier[], desk: AssistantDesk = NOTHING): unknown =>
  Object.hasOwn(RESULTS, method) ? RESULTS[method]!(fields(result), tiers, desk) : {}

const PARAMS: Readonly<Record<string, readonly string[]>> = {
  'workspace/read': [],
  'workspace/team/flows': ['project'],
  'workspace/team/receipt': ['key'],
  'workspace/team/run/read': ['id'],
  'workspace/team/preview': ['project', 'flow', 'revision', 'goal', 'key'],
  'workspace/team/start': ['project', 'flow', 'goal', 'key'],
  'phone/unpair': [],
}
const BAD_REQUEST = 'The request is not valid.'

/**
 * What an assistant's call is run with: the words its table names, each one there, and nothing else it sent. A start
 * without the key of a preview is no start here, though a phone has one (a Team the person plans at the desk).
 */
export const assistantParams = (method: string, params: unknown): Record<string, string> => {
  const from = fields(params), out: Record<string, string> = {}
  for (const name of PARAMS[method] ?? []) {
    const value = from[name]
    if (typeof value !== 'string') throw new PhoneCallError('badRequest', BAD_REQUEST)
    out[name] = value
  }
  return out
}

/** Codes an assistant's service reads. Any other is said as `methodFailed`. */
const ERRORS: Readonly<Record<string, string>> = {
  badRequest: BAD_REQUEST,
  'phone-link-unavailable': 'This computer is not taking calls now.',
}
/** A refusal as an assistant is told it: a code and our own sentence. The desk's own words can name anything. */
export const assistantError = (code: string): PhoneCallError =>
  Object.hasOwn(ERRORS, code) ? new PhoneCallError(code, ERRORS[code]!) : new PhoneCallError('methodFailed', 'The computer could not do that.')
