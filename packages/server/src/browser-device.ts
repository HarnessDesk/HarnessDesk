import { RUNTIME_BRAND_KEY } from '@harnessdesk/protocol'
import type { BrowserRunNeed, BrowserTeamRun, BrowserWorkItem, BrowserWorkSnapshot, PhoneAgentLabel, PhoneRunCheck, PhoneRunPathStep, PhoneRunPlan, PhoneRunReview, PhoneRunState, PhoneRunStep, PhoneWorkPhase } from '@harnessdesk/protocol'
import type { DeviceSurface } from '@harnessdesk/phone-link'

/**
 * A paired browser: a device that only reads, and reads less than a phone.
 *
 * The page a browser shows is served by the account's site, so its promise is weaker than a phone app's. The desk
 * therefore holds a browser to a table of its own, whatever tiers it carries: the work's rows, one Team's Flow run and
 * its change, and removing itself. And of the work's rows and of a Run's page it is sent only what is named here. A
 * browser is never sent the phone's snapshot, which also carries usage, the Lead's board, its autonomy table and
 * memory, model catalogues, agent catalogues and plugin jobs; nor the phone's run page, which also says who started the Run by name and
 * carries the ids the answer calls take. A field added to either later reaches no browser unless it is added here by
 * name. The one answer it gets whole is a Team's change (`workspace/team/changes`): that is content the person asked
 * to read, and it has no fields about anything else.
 */

const PHASES: ReadonlySet<string> = new Set<PhoneWorkPhase>(['running', 'needsYou', 'watching', 'done'])
const PATH_STATES = ['done', 'working', 'waiting', 'blocked', 'stopped', 'future'] as const
const STEP_KINDS = ['agent', 'check', 'person', 'host'] as const
const MAX_STEPS = 40
const MAX_LINKS = 120
const MAX_AGENTS = 8
const RUN_STATES: ReadonlySet<string> = new Set<PhoneRunState>(['running', 'needs-you', 'checks-failed', 'changes-requested', 'ready', 'stopped', 'done'])

const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
const words = (value: unknown, limit: number): string => typeof value === 'string' ? value.slice(0, limit) : ''

/**
 * An agent as a browser is told it. `name` can be one a person gave an account, so it is never read: a row that says
 * only that is an agent and no more.
 */
const agentName = (from: Record<string, unknown>): string => words(from['agent'], 120) || 'Agent'

const teamAgents = (workers: unknown) => {
  if (!Array.isArray(workers)) return undefined
  const agents: { name: string; brand?: string }[] = []
  const seen = new Set<string>()
  for (const worker of workers) {
    const seat = record(record(worker)?.['seat'])
    if (!seat) continue
    const name = agentName(seat)
    const key = seat['brand']
    const brand = typeof key === 'string' && RUNTIME_BRAND_KEY.test(key) ? key : undefined
    const identity = JSON.stringify([name, brand])
    if (seen.has(identity)) continue
    seen.add(identity)
    agents.push({ name, ...optional('brand', brand) })
    if (agents.length === MAX_AGENTS) break
  }
  return agents.length ? agents : undefined
}

const runPath = (value: unknown): PhoneRunPathStep[] | undefined =>
  Array.isArray(value) ? rows<PhoneRunPathStep>(value.slice(0, MAX_STEPS), step => {
    const name = words(step['name'], 120), state = oneOf(step['state'], PATH_STATES)
    return name && state ? { name, state } : null
  }) : undefined

/** One row, or null for anything that is not a row a browser can be shown. Every field is read by name and by type. */
export const browserItem = (value: unknown): BrowserWorkItem | null => {
  const item = record(value)
  if (!item) return null
  const id = words(item['id'], 300), kind = item['kind'], phase = item['phase']
  if (!id || (kind !== 'session' && kind !== 'team') || typeof phase !== 'string' || !PHASES.has(phase) || typeof item['updatedAt'] !== 'number') return null
  const project = words(item['project'], 120)
  const team = kind === 'team' ? record(item['team']) : null
  const agents = teamAgents(team?.['workers'])
  const run = record(team?.['run'])
  const runId = words(run?.['id'], 128), state = run?.['state'], needs = run?.['needs']
  const light = run && runId && typeof state === 'string' && RUN_STATES.has(state) && typeof needs === 'number' && Number.isSafeInteger(needs) && needs >= 0
    ? { id: runId, state: state as PhoneRunState, needs, ...optional('path', runPath(run['path'])) } : undefined
  return {
    id, kind, title: words(item['title'], 300), ...(project ? { project } : {}), ...(item['archived'] === true ? { archived: true } : {}),
    phase: phase as PhoneWorkPhase, line: words(item['line'], 120), updatedAt: item['updatedAt'],
    ...(light || agents ? { team: { ...optional('run', light), ...optional('agents', agents) } } : {}),
  }
}

/**
 * The phone's snapshot of the work as a browser is sent it: the desk's name and each row's named fields, and nothing
 * else. Whatever it is handed that is not a snapshot comes out as an empty one, never as what it was.
 */
export const browserWorkSnapshot = (snapshot: unknown): BrowserWorkSnapshot => {
  const from = record(snapshot)
  const items = Array.isArray(from?.['items']) ? from['items'] : []
  return {
    deskName: words(from?.['deskName'], 60),
    items: items.flatMap(item => { const row = browserItem(item); return row ? [row] : [] }),
  }
}

const optional = <K extends string, T>(key: K, value: T | undefined | ''): { readonly [P in K]?: T } => (value === undefined || value === '' ? {} : { [key]: value }) as { readonly [P in K]?: T }
const number = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) ? value : undefined
const oneOf = <T extends string>(value: unknown, known: readonly T[]): T | null => typeof value === 'string' && (known as readonly string[]).includes(value) ? value as T : null
const rows = <T>(value: unknown, row: (one: Record<string, unknown>) => T | null): T[] =>
  Array.isArray(value) ? value.flatMap(one => { const from = record(one), made = from ? row(from) : null; return made ? [made] : [] }) : []
const label = (value: unknown): PhoneAgentLabel | null => {
  const from = record(value)
  return from ? { name: agentName(from), ...optional('model', words(from['runs'], 120)), ...optional('brand', words(from['brand'], 32)) } : null
}

const stepIndex = (value: unknown, length: number): number | undefined =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value < length ? value : undefined

const runPlan = (value: unknown): PhoneRunPlan | undefined => {
  const plan = record(value)
  const declared = plan?.['steps'], routes = plan?.['links']
  if (!Array.isArray(declared) || declared.length > MAX_STEPS || !Array.isArray(routes) || routes.length > MAX_LINKS) return undefined
  const start = stepIndex(plan?.['start'], declared.length)
  if (start === undefined) return undefined
  const steps = rows<PhoneRunPlan['steps'][number]>(declared, step => {
    const name = words(step['name'], 120), kind = oneOf(step['kind'], STEP_KINDS), count = step['count']
    return name && kind ? { name, kind, ...optional('count', typeof count === 'number' && Number.isSafeInteger(count) && count > 1 ? count : undefined) } : null
  })
  // An unreadable step would shift every subsequent index.
  if (steps.length !== declared.length) return undefined
  const links = rows<PhoneRunPlan['links'][number]>(routes, link => {
    const from = stepIndex(link['from'], steps.length), to = stepIndex(link['to'], steps.length)
    return from === undefined || to === undefined ? null : { from, to, ...optional('word', words(link['word'], 120)) }
  })
  return { steps, links, start }
}

/**
 * A Team's run page as a browser is sent it: the phone's page read field by field, each by name and by type. A row
 * it cannot read is left out, a word it does not know is not passed on, and what is no run page at all is refused:
 * nothing is ever sent on as it came.
 */
export const browserTeamRun = (page: unknown): BrowserTeamRun => {
  const from = record(page)
  const run = words(from?.['run'], 128), team = words(from?.['team'], 300), state = oneOf<PhoneRunState>(from?.['state'], [...RUN_STATES] as PhoneRunState[])
  if (!from || !run || !team || !state) throw new Error('That Run cannot be shown here.')
  const subject = record(from['subject'])
  const commit = words(subject?.['commit'], 64)
  const plan = runPlan(from['plan'])
  return {
    run, team, flow: { name: words(record(from['flow'])?.['name'], 200) },
    startedBy: oneOf(from['startedBy'], ['phone', 'desk', 'other'] as const) ?? 'other',
    ...optional('startedAt', number(from['startedAt'])), ...optional('endedAt', number(from['endedAt'])),
    state, ...optional('stoppedBy', oneOf(from['stoppedBy'], ['person', 'assistant', 'lead', 'desk'] as const) ?? undefined),
    needs: rows<BrowserRunNeed>(from['needs'], need => {
      const kind = oneOf(need['kind'], ['approval', 'question', 'desk'] as const)
      return kind ? { kind, title: words(need['title'], 300), ...optional('detail', kind === 'desk' ? '' : words(need['detail'], 2000)), ...optional('risk', oneOf(need['risk'], ['low', 'high'] as const) ?? undefined) } : null
    }),
    ...optional('plan', plan),
    steps: rows<PhoneRunStep>(from['steps'], step => {
      const n = number(step['n']), kind = oneOf(step['kind'], STEP_KINDS), stands = oneOf(step['state'], ['running', 'waiting', 'done', 'stopped'] as const)
      return n !== undefined && kind && stands
        ? { n, role: words(step['role'], 120), kind, state: stands, ...optional('at', stepIndex(step['at'], plan?.steps.length ?? 0)), ...optional('outcome', words(step['outcome'], 120)), ...optional('agent', label(step['agent']) ?? undefined) } : null
    }),
    subject: { commit: commit || null, ...optional('branch', words(subject?.['branch'], 300)), candidates: number(subject?.['candidates']) ?? 0 },
    checks: rows<PhoneRunCheck>(from['checks'], check => {
      const stands = oneOf(check['state'], ['not-run', 'running', 'passed', 'failed', 'stale'] as const), name = words(check['name'], 120)
      return stands && name && typeof check['command'] === 'string' ? {
        name, command: words(check['command'], 4000), state: stands, exit: number(check['exit']) ?? null, ...(check['timedOut'] === true ? { timedOut: true as const } : {}),
        ...optional('outcome', words(check['outcome'], 120)), commit: words(check['commit'], 64) || null, ...optional('at', number(check['at'])),
      } : null
    }),
    reviews: rows<PhoneRunReview>(from['reviews'], review => {
      const reviewer = label(review['reviewer']), at = number(review['at']), read = words(review['commit'], 64)
      return reviewer && at !== undefined && read && typeof review['approves'] === 'boolean' ? {
        role: words(review['role'], 120), reviewer, independent: review['independent'] === true, verdict: words(review['verdict'], 120), approves: review['approves'], commit: read, at, stale: review['stale'] === true,
      } : null
    }),
    landing: oneOf(from['landing'], ['not-ready', 'waiting-for-you', 'landed'] as const) ?? 'not-ready',
    ...(from['landedInPlace'] === true ? { landedInPlace: true as const } : {}),
  }
}

/**
 * What a browser may ask for and hear. `workspace/read` and the `workspace` event are both the projection of the
 * rows above, and `workspace/team/run/read` the one of the run page; `workspace/team/changes` is the change itself;
 * `phone/unpair` removes the browser that asks and no other. Everything else is not on a browser's surface.
 */
export const BROWSER_SURFACE: DeviceSurface = {
  methods: {
    'workspace/read': 'read',
    'workspace/team/run/read': 'read',
    'workspace/team/changes': 'read',
    'phone/unpair': 'read',
  },
  topics: { workspace: 'read' },
  event: (topic, data) => topic === 'workspace' ? browserWorkSnapshot(data) : undefined,
}

/** A browser's answer to a call in its table, where a phone's answer holds more than a browser is sent. */
export const browserResult = (method: string, result: unknown): unknown =>
  method === 'workspace/read' ? browserWorkSnapshot(result) : method === 'workspace/team/run/read' ? browserTeamRun(result) : result

/**
 * What a browser's call is run with. `workspace/read` takes nothing from a browser: its one option, `refreshUsage`,
 * has the desk ask every agent for its usage again, and a page is sent what the desk last read.
 */
export const browserParams = (method: string, params: unknown): unknown => method === 'workspace/read' ? {} : params
