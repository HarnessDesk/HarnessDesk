import { narrower, type AgentEntry, type CeilingLevel, type FlowAgentRole, type FlowEntry, type FlowPolicy, type FlowPreviewSeat, type FlowProblem, type FlowSeat, type ModelInfo, type RuntimeId, type RuntimeInfo } from '@harnessdesk/protocol'
import { raceRoleId } from './flows'
import { stepName } from './flow-model'
import { hasEveryWord, meaningfulWords } from './search-words'

export const supportsComparisonJudge = (flow: FlowPolicy): boolean =>
  flow.roles.some(role => role.id === 'competitor' && role.kind === 'agent') &&
  flow.roles.some(role => role.id === 'judge' && role.kind === 'agent') &&
  flow.roles.some(role => role.id === 'referee' && role.kind === 'person') &&
  flow.rules.some(rule => (rule.on === 'competitor' || rule.on === 'verify') && rule.then.role === 'judge') &&
  flow.rules.some(rule => rule.on === 'judge' && rule.then.role === 'referee')

/** Both entry points freeze the same optional judge and person-choice routes as ordinary policy data. */
export const withComparisonJudge = (flow: FlowPolicy, template: FlowPolicy, seat: FlowSeat | null): FlowPolicy => {
  if (!supportsComparisonJudge(template)) return flow
  const judge = flow.roles.find(role => role.id === 'judge' && role.kind === 'agent') ?? template.roles.find(role => role.id === 'judge' && role.kind === 'agent')
  if (!judge || judge.kind !== 'agent') return flow
  const before = flow.roles.some(role => role.id === 'verify' && role.kind === 'check') ? 'verify' : 'competitor'
  const incoming = flow.rules.find(rule => rule.on === before && (rule.then.role === 'judge' || rule.then.role === 'referee'))
  const roles = flow.roles.filter(role => role.id !== 'judge').map(role => {
    if (role.id !== 'referee' || role.kind !== 'person') return role
    const { review: _review, ...person } = role
    const declared = template.roles.find(one => one.id === role.id)
    return seat ? { ...person, ...(declared?.kind === 'person' && declared.review !== undefined ? { review: declared.review } : {}) } : { ...person, review: true }
  })
  if (!seat) return { ...flow, roles, rules: [
    ...flow.rules.filter(rule => rule.on !== 'judge' && rule.then.role !== 'judge' && rule.id !== incoming?.id),
    { id: 'to-person', on: before, ...(incoming?.when ? { when: incoming.when } : {}), then: { role: 'referee', title: 'Choose and merge an attempt' } },
  ] }
  roles.splice(roles.findIndex(role => role.id === 'referee'), 0, { ...judge, seats: [seat] })
  if (flow.roles.some(role => role.id === 'judge')) return { ...flow, roles }
  return { ...flow, roles, rules: [
    ...flow.rules.filter(rule => rule.id !== incoming?.id),
    ...template.rules.filter(rule => rule.on === 'judge' || rule.then.role === 'judge').map(rule => {
      if (rule.then.role !== 'judge') return rule
      const when = before === 'verify' ? (rule.on === 'verify' ? rule.when : { any: ['pass'] }) : incoming?.when
      return { ...rule, on: before, ...(when ? { when } : { when: undefined }) }
    }),
  ] }
}

/** Both attempt forms edit ordinary policy data; the engine receives only concrete commands and routes. */
export const supportsAttemptCheck = (flow: FlowPolicy): boolean =>
  flow.roles.some(role => role.id === 'competitor' && role.kind === 'agent') &&
  flow.rules.some(rule => (rule.on === 'competitor' || rule.on === 'verify') && (rule.then.role === 'judge' || rule.then.role === 'referee'))

export const withAttemptCheck = (flow: FlowPolicy, template: FlowPolicy, command: string): FlowPolicy => {
  const run = command.trim() ? command : ''
  const previous = flow.roles.find(role => role.id === 'verify' && role.kind === 'check')
  if (run && previous?.kind === 'check') return { ...flow, roles: flow.roles.map(role => role === previous ? { ...previous, check: { ...previous.check, run } } : role) }
  const fallback = template.roles.find(role => role.id === 'verify' && role.kind === 'check')
  const destination = flow.rules.find(rule => (rule.on === 'competitor' || rule.on === 'verify') && (rule.then.role === 'judge' || rule.then.role === 'referee'))
  if (!destination) return flow
  const entryWhen = flow.rules.find(rule => rule.on === 'competitor' && rule.then.role === 'verify')?.when
    ?? (destination.on === 'competitor' ? destination.when : undefined)
  const rules = flow.rules.filter(rule => rule.on !== 'verify' && rule.then.role !== 'verify' && rule.id !== destination.id)
  const roles = flow.roles.filter(role => role.id !== 'verify')
  if (!run) return { ...flow, roles, rules: [{ id: destination.id, on: 'competitor', ...(entryWhen ? { when: entryWhen } : {}), then: destination.then }, ...rules] }
  const check = previous?.kind === 'check' ? previous.check : fallback?.kind === 'check' ? fallback.check
    : { onRequest: true, timeout: 900, exits: { '0': 'pass' }, otherwise: 'fail' }
  const before = roles.findIndex(role => role.id === destination.then.role)
  roles.splice(before < 0 ? roles.length : before, 0, { id: 'verify', kind: 'check', check: { ...check, run } })
  const declared = fallback?.kind === 'check' ? template.rules.filter(rule => rule.on === 'verify' || rule.then.role === 'verify') : []
  const handoff = declared.find(rule => rule.on === 'verify' && (rule.then.role === 'judge' || rule.then.role === 'referee'))
  if (handoff) return { ...flow, roles, rules: [
    ...declared.map(rule => rule === handoff ? { ...rule, id: destination.id, then: destination.then } : rule),
    ...rules,
  ] }
  return { ...flow, roles, rules: [
    { id: 'to-verify', on: 'competitor', ...(entryWhen ? { when: entryWhen } : {}), then: { role: 'verify', title: 'Check the attempt' } },
    { ...destination, on: 'verify', when: { any: ['pass'] } },
    ...rules,
  ] }
}

/**
 * The ceiling a role's seats must hold: the role's grant, narrowed by its Agent's own ceiling when the roster has read
 * it. The same `ceilingWithin` the host's dry run weighs each candidate against.
 */
export const roleCeiling = (role: FlowAgentRole, roster: ReadonlyMap<string, AgentEntry>): CeilingLevel => {
  const own = role.uses.map(id => roster.get(id)?.definition?.ceiling).find(level => level !== undefined)
  return own ? narrower(own, role.grant) : role.grant
}

/**
 * The runtimes a race's attempts start on when the person has chosen none. Each is signed in and able to hold the
 * ceiling the step needs — a front-door start refuses one that cannot, so preselecting it only to show "cannot
 * enforce" and offer the other attempt's runtime was a default nobody could start (UX round 12-15). Attempts take
 * different runtimes while there are enough, and share one only when one is all that can hold. With nothing able to
 * hold, the signed-in runtimes are still offered, so the dry run says why.
 */
export const defaultAttemptSeats = (runtimes: readonly RuntimeInfo[], signedIn: (id: RuntimeId) => boolean, level: CeilingLevel, count = 2): FlowSeat[] | null => {
  const ready = runtimes.filter(one => signedIn(one.id))
  if (!ready.length) return null
  const holding = ready.filter(one => one.ceilings?.[level])
  const pool = holding.length ? holding : ready
  return Array.from({ length: count }, (_, index) => ({ runtime: pool[index % pool.length]!.id }))
}

/**
 * A shape's first-use defaults, in one place for both of its drawings: the plan drawn while the agents are still
 * being checked and the form that replaces it. The two once drew different graphs — the catalogue's two cards and
 * a judge, then one card holding both attempts with a check — and the dialog jumped between them (UX round 12-15).
 * The project's check command comes from the host's first dry run; until it answers, pass none.
 */
export const firstUseDefaults = (policy: FlowPolicy, inputs: {
  readonly runtimes: readonly RuntimeInfo[]
  readonly signedIn: (id: RuntimeId) => boolean
  readonly roster: ReadonlyMap<string, AgentEntry>
  readonly checkCommand?: string | null
}): FlowPolicy => {
  let next = supportsComparisonJudge(policy) ? withComparisonJudge(policy, policy, null) : policy
  const attemptRole = raceRoleId(policy)
  if (attemptRole) {
    const roles = next.roles.map(role => {
      if (role.id !== attemptRole || role.kind !== 'agent' || role.seats.length > 0) return role
      const seats = defaultAttemptSeats(inputs.runtimes, inputs.signedIn, roleCeiling(role, inputs.roster))
      return seats ? { ...role, count: seats.length, seats } : role
    })
    if (roles.some((role, index) => role !== next.roles[index])) next = { ...next, roles }
  }
  if (inputs.checkCommand && supportsAttemptCheck(next) && !next.roles.some(role => role.kind === 'check')) next = withAttemptCheck(next, policy, inputs.checkCommand)
  return next
}

/** Two seats that would run the same agent, model, effort and thinking: one setup, sampled twice. */
const sameSeat = (a: FlowSeat, b: FlowSeat): boolean =>
  a.runtime === b.runtime && (a.model || null) === (b.model || null) && (a.effort || null) === (b.effort || null) && Boolean(a.thinking) === Boolean(b.thinking)

/**
 * A race whose attempts all run one setup: the same agent with the same model and effort. It still starts, but it
 * compares two samples of one model, which the form says in words rather than racing it silently (UX round 12-15).
 * `seats` are the attempts as they will run: the configured seat, else the one the dry run picked.
 */
export const identicalAttempts = (seats: readonly (FlowSeat | undefined)[]): boolean =>
  seats.length > 1 && seats.every((one): one is FlowSeat => one !== undefined) && seats.every(one => sameSeat(one, seats[0]!))

/**
 * Another setup of the same agent for a race's later attempt: a model other than the catalogue's default, else the
 * default model at an effort other than the first it offers. Null when the agent offers nothing to vary.
 */
export const variedAttempt = (seat: FlowSeat, models: readonly ModelInfo[]): FlowSeat | null => {
  const shown = models.filter(one => !one.hidden)
  const current = shown.find(one => one.id === seat.model) ?? shown.find(one => one.isDefault) ?? shown[0]
  const other = shown.find(one => one !== current)
  if (other) return { runtime: seat.runtime, model: other.id }
  const levels = current?.reasoningLevels ?? []
  const effort = levels.find(one => one.id !== (seat.effort || levels[0]?.id))
  return current && effort ? { runtime: seat.runtime, model: current.id, effort: effort.id } : null
}

/** The one runtime a race's attempts all share with nothing else told apart, if they do: the agent whose models to read. */
export const sharedAttemptRuntime = (policy: FlowPolicy): string | null => {
  const role = policy.roles.find(one => one.id === raceRoleId(policy))
  return role?.kind === 'agent' && identicalAttempts(role.seats) ? role.seats[0]!.runtime : null
}

/**
 * First-use attempts that landed on one runtime (the only one able to hold the step) differ by model instead: the
 * last attempt takes another model, or another effort, of that runtime. A policy whose attempts already differ, or
 * whose agent offers nothing else, is returned unchanged.
 */
export const varySharedAttempts = (policy: FlowPolicy, models: readonly ModelInfo[]): FlowPolicy => {
  const attemptRole = raceRoleId(policy)
  const role = policy.roles.find(one => one.id === attemptRole)
  if (role?.kind !== 'agent' || !identicalAttempts(role.seats)) return policy
  const last = role.seats.at(-1)!
  const varied = variedAttempt(last, models)
  if (!varied) return policy
  return { ...policy, roles: policy.roles.map(one => one === role ? { ...role, seats: [...role.seats.slice(0, -1), varied] } : one) }
}

/** A Team plan's card height: one shared measure keeps parallel steps aligned and leaves each seat editable. */
export const teamPlanCardHeight = (mostSeats: number): number => Math.max(132, 32 + Math.max(1, mostSeats) * 76)

const FRESH = ['fix-and-review', 'comparison', 'independent-review', 'investigation']
const USAGE = 'hd-team-shape-starts'

export const shapeSummary = (entry: FlowEntry): string =>
  entry.summary ?? entry.description?.match(/^.*?[.!?](?:\s|$)/s)?.[0].trim() ?? entry.description ?? ''

export const readShapeStarts = (): Readonly<Record<string, number>> => {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(USAGE) ?? '{}')
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
    return Object.fromEntries(Object.entries(value).filter(([, count]) => typeof count === 'number' && Number.isSafeInteger(count) && count > 0))
  } catch { return {} }
}

export const recordShapeStart = (id: string): void => {
  try {
    const starts = readShapeStarts()
    localStorage.setItem(USAGE, JSON.stringify({ ...starts, [id]: (starts[id] ?? 0) + 1 }))
  } catch { /* An unavailable preference store never refuses a Team start. */ }
}

/**
 * What a shape can be found by beyond its name: its whole description, the
 * Agents its roles use, and — in the words of someone who does not know the
 * catalogue's nouns — what its roles add up to. A shape with two Agent roles
 * brings another agent; one whose role must be independent of another, or
 * uses a reviewer, has that agent review the work.
 */
const searchText = (one: FlowEntry): string => {
  const roles = one.policy?.roles ?? []
  const agents = roles.filter(role => role.kind === 'agent')
  const reviews = agents.some(role => role.independentOf.length > 0 || role.uses.some(use => /review/i.test(use)))
  return [
    one.name, one.summary ?? '', one.description ?? '',
    ...agents.flatMap(role => [role.id, ...role.uses]),
    agents.length > 1 ? 'another agent second agent several agents' : '',
    reviews ? 'review reviewer reviews the work second opinion check' : '',
  ].join(' ').toLocaleLowerCase()
}

export const pickerSections = (entries: readonly FlowEntry[], starts: Readonly<Record<string, number>>, query: string) => {
  const rank = (id: string): number => FRESH.indexOf(id) < 0 ? FRESH.length : FRESH.indexOf(id)
  const ordered = [...entries].sort((a, b) => (a.frontDoor?.order ?? Infinity) - (b.frontDoor?.order ?? Infinity) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
  const project = ordered.filter(one => one.origin === 'project')
  const other = ordered.filter(one => one.origin !== 'project')
  const most = other.filter(one => (starts[one.id] ?? 0) > 0).sort((a, b) => (starts[b.id] ?? 0) - (starts[a.id] ?? 0) || rank(a.id) - rank(b.id) || ordered.indexOf(a) - ordered.indexOf(b)).slice(0, 4)
  const needle = query.trim().toLocaleLowerCase()
  const words = meaningfulWords(needle)
  const matches = (one: FlowEntry): boolean => {
    if (!needle || `${one.name} ${shapeSummary(one)}`.toLocaleLowerCase().includes(needle)) return true
    // A sentence of what the person wants: each word that means something is somewhere in what the shape does.
    return hasEveryWord(searchText(one), words)
  }
  return { project: project.filter(matches), most: most.filter(matches), more: other.filter(one => !most.includes(one)).filter(matches) }
}

/** A small front door; the searchable catalogue remains the complete source of choices. */
export const quickFlowChoices = (entries: readonly FlowEntry[], starts: Readonly<Record<string, number>>): readonly FlowEntry[] => {
  const ready = entries.filter(entry => entry.problem === null && entry.format === 'agents')
  const sections = pickerSections(ready, starts, '')
  const candidates = [
    ...sections.project.slice(0, 1), ...sections.most.slice(0, 2),
    ...FRESH.flatMap(id => ready.filter(entry => entry.id === id && entry.origin !== 'project')),
    ...sections.project, ...sections.more,
  ]
  return candidates.filter((entry, index) => candidates.findIndex(one => one.id === entry.id && one.origin === entry.origin) === index).slice(0, 3)
}

/** Keep the edit-first publication handoff when the review option is toggled. */
export const withReviewHandoff = (flow: FlowPolicy, value: string): FlowPolicy => {
  const editFirst = flow.roles.some(role => role.id === flow.seed.role && role.kind === 'agent' && role.grant === 'edit')
  const publish = value !== 'merge' && editFirst
  return { ...flow,
    roles: flow.roles.map(one => one.id !== 'referee' ? one : value === 'merge'
      ? { id: 'referee', kind: 'agent', uses: ['merger'], seats: [], isolate: false, grant: 'merge', independentOf: [] }
      : { id: 'referee', kind: 'person', outcomes: ['merged', 'dropped'], review: true }),
    rules: flow.rules.map(rule => rule.then.role !== 'referee' ? rule : {
      ...rule,
      when: value === 'merge' ? { evidence: [{ review: 'approve' }, { pr: 'open' }] } : { every: ['approve'], evidence: [{ review: 'approve' }] },
      then: { ...rule.then,
        title: value === 'merge' ? 'Merge the reviewed pull request' : publish ? 'Approve publishing the reviewed change' : 'Merge it — the reviewer approved',
        detail: value === 'merge' ? 'Merge only the approved revision after its required checks pass.' : publish
          ? 'Review and approve publishing revision {{evidence.review.short}} on {{evidence.review.branch}}. You decide whether to push that branch and open a pull request, then merge after its checks pass, or drop the change. Findings still open: {{findings.open}}. No agent in this Team may push or merge.'
          : 'Merging is yours; no agent in this Team may do it.',
      },
    }),
  }
}

/** What the start form calls one seat of a step: the words of its row, its card and its refusal. */
export const seatLabel = (flow: FlowPolicy, role: string, index: number): string => {
  const hasReviewLoop = flow.rules.some(rule => rule.on === 'reviewer' && rule.then.role === flow.seed.role)
  return role === flow.seed.role && hasReviewLoop ? 'Writes' : role === 'reviewer' ? 'Reviews'
    : role === 'competitor' ? `Attempt ${String.fromCharCode(65 + index)}` : role === 'judge' ? 'Judge' : stepName(role)
}

/**
 * The seat a refusal is about, when that seat's own row already says it: no runtime could be opened for it now, and
 * the row lists why under its name. Such a refusal is said once, there, rather than again above the roles and in
 * the footer (UX round 12-15); null for any other refusal.
 */
export const refusalAtSeat = (problem: FlowProblem, flow: FlowPolicy, seats: readonly FlowPreviewSeat[]): { readonly role: string; readonly index: number; readonly label: string } | null => {
  const at = /^roles\.([^.[\]]+)\.seat\[(\d+)\]$/.exec(problem.at)
  if (!problem.availability || !at) return null
  const role = at[1]!, index = Number(at[2])
  const seat = seats.find(one => one.role === role && one.index === index)
  if (!seat || seat.plan.winner !== null || !flow.roles.some(one => one.id === role && one.kind === 'agent')) return null
  return { role, index, label: seatLabel(flow, role, index) }
}
