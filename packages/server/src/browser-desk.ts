import {
  CEILING_LEVELS,
  PHONE_START_KEY,
  RUNTIME_BRAND_KEY,
  type BrowserAgent, type BrowserAgentChoice, type BrowserAgentModels, type BrowserAllowance, type BrowserCapabilities, type BrowserDeskItem, type BrowserDeskSnapshot, type BrowserDeskTeamRun,
  type BrowserFlowPreview, type BrowserFlowSeat, type BrowserGrants, type BrowserLead, type BrowserLeadAction, type BrowserLeadCard, type BrowserLeadMessage, type BrowserLeadPlan, type BrowserLeadSchedule, type BrowserSessionsPage,
  type BrowserTeamRun, type BrowserThread, type BrowserTurn, type LeadStage, type LeadThreadState, type PhoneApprovalState, type PhoneModelChoice, type PhonePermissionControl,
  type PhoneProjectChoice, type PhoneQuestionCard, type PhoneQueuedReply, type PhoneSessionModel, type PhoneSessionPermission, type PhoneStartDefaults, type PhoneTeamAsk, type PhoneTier, type PhoneWorkFileChange, type PhoneWorkQueue, type PhoneWorkStep, type UsageStandingStatus,
} from '@harnessdesk/protocol'
import type { Device, DeviceSurface } from '@harnessdesk/phone-link'

import { BROWSER_SURFACE, browserItem, browserTeamRun } from './browser-device.js'
import { scrub, scrubStrict } from './phone-redact.js'
import { TOOL_APPROVAL_TITLE } from './phone-thread.js'
import { scheduledLines } from './lead/scheduled-words.js'
import { bool, every, list, maybe, num, oneOf, orNull, record, shape, str, word, yes, type Cut } from './browser-shape.js'

/**
 * What a browser the person let read conversations may ask for, hear and do (docs/device-kinds.md).
 *
 * It asks through the phone's own calls, each at the tier it has for a phone, and its answers are cut from the phone's
 * by name (`browser-shape.ts`). It holds `read` when it is let in; `run` (Start work) and `answer` are turned on by the
 * person on its row, at the computer, and never more than those. What the page can ask for is narrower than a phone's:
 * it never makes a yes that stands beyond one request, never widens what an agent may do, and changes nothing of the
 * Lead's rules, limits, memory or settings (`browserRefusal`).
 */

const brand: Cut<string> = value => typeof value === 'string' && RUNTIME_BRAND_KEY.test(value) ? value : undefined
/** An agent by its own name. `name` on a phone's label can be one the person typed for an account, and is never read. */
const agent = (model: 'model' | 'runs'): Cut<BrowserAgent> => value => {
  const from = record(value)
  if (!from) return undefined
  const mark = brand(from['brand']), runs = str(from[model])
  return { name: str(from['agent']) || 'Agent', ...(mark ? { brand: mark } : {}), ...(runs ? { model: runs } : {}) }
}
/** A row whose name may be a typed one, given the agent's in its place before it is cut. */
const byAgent = <T>(cut: Cut<T>): Cut<T> => value => { const from = record(value); return from ? cut({ ...from, name: str(from['agent']) || 'Agent' }) : undefined }

const stage = word<LeadStage>('you-answer', 'you-review', 'you-blocked', 'working', 'queued', 'idle')
const effort = word('low', 'medium', 'high', 'extra')
const standing = word<UsageStandingStatus>('ready', 'low', 'short', 'out', 'overdrawn', 'unknown')

// ------------------------------------------------------------------- the snapshot and the lists

const teamAsk = shape<Omit<PhoneTeamAsk, 'session' | 'request'>>({ member: str, title: str, detail: maybe(str) })
const teamAskAddress = shape<Required<Pick<PhoneTeamAsk, 'session' | 'request'>>>({ session: str, request: str })
const deskItem = (value: unknown, mayAnswer = false): BrowserDeskItem | undefined => {
  const row = browserItem(value), from = record(value)
  if (!row || !from) return undefined
  const more = shape<Pick<BrowserDeskItem, 'agent' | 'stage' | 'unread' | 'pinned' | 'canArchive' | 'startedAt'>>({
    agent: maybe(agent('model')), stage: maybe(stage), unread: maybe(bool), pinned: maybe(bool), canArchive: maybe(one => one === false ? false : undefined), startedAt: maybe(num),
  })(from)
  const preview = row.kind === 'team' && row.phase === 'needsYou' ? record(from['team'])?.['ask'] : undefined
  const ask = teamAsk(preview)
  const address = ask && mayAnswer ? teamAskAddress(preview) : undefined
  return { ...row, ...more, ...(ask ? { team: { ...row.team, ask: { ...ask, ...address } } } : {}) }
}
const model = shape<PhoneModelChoice>({ id: str, name: str, hint: str, efforts: list(effort), fast: bool })
const agentChoice = byAgent(shape<BrowserAgentChoice>({
  id: str, name: str, brand: maybe(brand), models: list(model), default: maybe(yes), loading: maybe(yes),
  // Why is a sentence of the agent's own, which can name an account.
  unavailable: maybe(value => typeof value === 'string' && value ? true : undefined),
}))
const permission = shape<Omit<PhonePermissionControl, 'careful'>>({
  id: str, name: str, hint: maybe(str), value: str, choices: list(shape<PhonePermissionControl['choices'][number]>({ value: str, name: str, hint: maybe(str) })),
})
/** Only what this browser may pick; a control that leaves it nothing to choose is not offered. */
const startPermission: Cut<Omit<PhonePermissionControl, 'careful'>> = value => {
  const from = record(value), may = list(str)(from?.['careful']) ?? [], made = permission(from)
  const choices = made?.choices.filter(choice => may.includes(choice.value)) ?? []
  return made && choices.length > 1 ? { ...made, choices } : undefined
}
const startDefaults = shape<NonNullable<BrowserDeskSnapshot['startDefaults']>>({ model: maybe(str), effort: maybe(effort), permissions: maybe(list(startPermission)) })
/** The agent being picked: its row, why it cannot start in the words of a refusal, and what a start on it begins with. */
const agentModels: Cut<BrowserAgentModels> = value => {
  const from = record(value), row = agentChoice(value)
  if (!from || !row) return undefined
  const { unavailable: _said, ...choice } = row
  const why = str(from['unavailable']), defaults = startDefaults(from['startDefaults'])
  return { ...choice, ...(why ? { unavailable: why } : {}), ...(defaults ? { startDefaults: defaults } : {}) }
}
const projectChoice = shape<PhoneProjectChoice>({ name: str, worktree: maybe(yes) })
const allowance = byAgent(shape<BrowserAllowance>({
  id: str, name: str, brand: maybe(brand), standing: maybe(standing),
  lanes: value => value === undefined ? [] : list(shape<BrowserAllowance['lanes'][number]>({ label: str, left: maybe(num), resetsAt: maybe(num) }))(value),
  readAt: maybe(num), stale: maybe(bool),
}))
const capabilities = shape<BrowserCapabilities>({
  startSession: bool, startFlow: maybe(bool), steer: maybe(bool), queueNow: maybe(bool), tasks: maybe(bool), markUnread: maybe(bool), findings: maybe(bool), checkRetry: maybe(bool),
  attach: bool, chooseModel: bool, chooseAgent: bool, choosePermissions: bool, changeModel: maybe(bool), agentModels: maybe(bool), denyWithReason: maybe(bool), cancelWithReason: maybe(bool), searchContent: maybe(bool), questionOptions: maybe(yes),
})

const grantsOf = (tiers: readonly PhoneTier[]): BrowserGrants => ({ start: tiers.includes('run'), answer: tiers.includes('answer') })

/** The phone's snapshot as this browser is sent it, with what the person has turned on for it. */
export const browserDeskSnapshot = (snapshot: unknown, tiers: readonly PhoneTier[]): BrowserDeskSnapshot => {
  const from = record(snapshot) ?? {}
  const may = grantsOf(tiers), able = capabilities(from['capabilities']) ?? { startSession: false, attach: false, chooseModel: false, chooseAgent: false, choosePermissions: false }
  const defaults = startDefaults(from['startDefaults']), usage = list(allowance)(record(from['usage'])?.['runtimes'])
  const projects = list(str)(from['projects']) ?? []
  const projectChoices = list(projectChoice)(from['projectChoices'])
  return {
    deskName: str(from['deskName']) ?? '', may, items: list(value => deskItem(value, may.answer))(from['items']) ?? [], projects,
    ...(projectChoices ? { projectChoices } : {}),
    agents: list(agentChoice)(from['agents']) ?? [], ...(defaults ? { startDefaults: defaults } : {}), ...(usage ? { usage } : {}), ...(from['usageLoading'] === true ? { usageLoading: true } : {}),
    // The phones' switch for starting a Flow is not this browser's: its own row says whether it may.
    // A reason goes to the agent as a message of its own, so a browser gives one only where it may do both.
    capabilities: { ...able, startFlow: projects.length > 0, denyWithReason: able.denyWithReason === true && may.start && may.answer,
      cancelWithReason: able.cancelWithReason === true && may.start && may.answer },
  }
}
const sessionsPage = shape<BrowserSessionsPage>({ items: list(deskItem), nextCursor: orNull(str) })

// ------------------------------------------------------------------- one conversation

const hunk = shape<PhoneWorkFileChange['hunks'][number]>({
  header: str, lines: list(shape<PhoneWorkFileChange['hunks'][number]['lines'][number]>({ kind: word('context', 'add', 'remove'), number: num, text: str })),
})
const change = shape<PhoneWorkFileChange>({ path: str, added: num, removed: num, hunks: list(hunk), hidden: maybe(yes) })
const step = shape<PhoneWorkStep>({
  id: str, kind: word('thought', 'read', 'todo', 'edit', 'run', 'search', 'agent'), title: str, detail: maybe(str), files: list(str), added: maybe(num), removed: maybe(num), failed: bool,
  command: maybe(str), output: list(str), exitCode: maybe(num), seconds: maybe(num), todos: list(shape<PhoneWorkStep['todos'][number]>({ text: str, done: bool, active: bool })),
})
type Turn<T extends BrowserTurn['type']> = Extract<BrowserTurn, { readonly type: T }>
const approvalTurn = shape<Turn<'approval'>>({
  type: word('approval'), id: str, title: str, command: str, why: str, highRisk: bool, caution: maybe(bool), state: word<PhoneApprovalState>('pending', 'allowed', 'allowedForSession', 'denied', 'answered'),
  allowAtDesk: maybe(yes), denyLabel: maybe(str), files: maybe(every(change)), requestedAt: maybe(num), decidedAt: maybe(num),
})
const turn = oneOf<BrowserTurn>('type', {
  you: shape<Turn<'you'>>({ type: word('you'), id: str, text: str, attachments: list(str), lead: maybe(shape<{ readonly name: string }>({ name: str })), cut: maybe(yes) }),
  agent: shape<Turn<'agent'>>({ type: word('agent'), id: str, markdown: str, notice: maybe(yes), cut: maybe(yes) }),
  work: shape<Turn<'work'>>({ type: word('work'), id: str, seconds: num, summary: str, steps: list(step), running: maybe(yes) }),
  changes: shape<Turn<'changes'>>({
    type: word('changes'), id: str, files: list(change),
    notes: maybe(list(shape<NonNullable<Turn<'changes'>['notes']>[number]>({ text: str, paths: list(str) }))),
  }),
  // What is asked is read whole here or the request is not offered at all: `command` and `why` are never shortened.
  approval: value => {
    const ask = approvalTurn(value)
    // The page supplies a command heading when it receives a command. Tool details use its wrapping text block.
    return ask?.title === TOOL_APPROVAL_TITLE
      ? { ...ask, command: '', why: [ask.command, ask.why].filter(Boolean).join('\n') }
      : ask
  },
})
const question = shape<PhoneQuestionCard>({
  id: str, canDecline: maybe(yes),
  questions: every(shape<PhoneQuestionCard['questions'][number]>({ prompt: str, options: every(str), multiple: bool, typed: bool, optional: maybe(yes) })),
})
const queue = shape<PhoneWorkQueue>({
  held: maybe(str), delivering: maybe(yes), more: maybe(num), replies: list(shape<PhoneQueuedReply>({ id: str, rev: maybe(str), text: str, photos: maybe(num), sendAt: maybe(num), sending: maybe(yes), canDiscard: maybe(yes) })),
})
const sessionPermission = shape<PhoneSessionPermission>({
  id: str, name: str, value: str, choices: list(shape<PhoneSessionPermission['choices'][number]>({ value: str, name: str, description: maybe(str), risky: maybe(yes) })),
})
const thread = shape<BrowserThread>({
  id: str, title: str, project: maybe(str), worktree: maybe(yes), branch: maybe(str), agent: agent('model'), status: word('done', 'running', 'asksYou'), turn: maybe(str), turns: list(turn), questions: maybe(list(question)),
  helpersOf: maybe(str), usedTokens: maybe(num),
  context: maybe(shape<{ readonly used: number; readonly size: number }>({ used: num, size: num })), historyPending: maybe(bool), leadChatHolder: maybe(word('lead', 'person')), teamSeat: maybe(yes),
  seatReplies: maybe(yes), permissions: maybe(list(sessionPermission)), model: maybe(shape<PhoneSessionModel>({ value: str, effort: maybe(effort), models: list(model) })), queue: maybe(queue),
})

// ------------------------------------------------------------------- a Team

/** What only this browser is told of a Run: why it stands still, and what may be done to it from here. */
const runAdded = shape<Omit<BrowserDeskTeamRun, keyof BrowserTeamRun>>({
  why: maybe(str), canStop: maybe(yes), canRunAgain: maybe(yes), again: maybe(shape<NonNullable<BrowserDeskTeamRun['again']>>({ project: str, flow: str, task: str })),
  round: maybe(shape<NonNullable<BrowserDeskTeamRun['round']>>({ now: num, of: num })),
})
/**
 * The Run as a browser already reads it, with that, and with the conversations it may read here: each step's own, and
 * the one each thing the Run waits for is answered in.
 */
const deskTeamRun = (page: unknown): BrowserDeskTeamRun => {
  const run = browserTeamRun(page), from = record(page)
  // The same rows in the same order, each cut on its own: one that cannot be read is in neither.
  const rows = <K extends 'needs' | 'steps'>(key: K) => { const given = from?.[key]; return (Array.isArray(given) ? given : []).flatMap(row => {
    const kept = browserTeamRun({ ...from, needs: [], steps: [], checks: [], reviews: [], [key]: [row] })[key][0] as BrowserTeamRun[K][number] | undefined
    return kept ? [{ kept, session: str(row['session']), request: str(row['request']) }] : []
  }) }
  return { ...run, ...runAdded(page),
    needs: rows('needs').map(({ kept, session, request }) => ({ ...kept, ...(session && request && kept.kind !== 'desk' ? { session, request } : {}) })),
    steps: rows('steps').map(({ kept, session }) => ({ ...kept, ...(session ? { session } : {}) })) }
}

const flowSeat = shape<BrowserFlowSeat>({ role: str, kind: word('writer', 'reviewer', 'other'), independent: maybe(yes), grant: maybe(word('read', 'edit', 'publish', 'merge')), agent: maybe(agent('runs')) })
const flowPreview = shape<BrowserFlowPreview>({
  key: str, expiresAt: num, machine: str, project: str, goal: str, flow: shape<BrowserFlowPreview['flow']>({ id: str, revision: str, name: str }),
  // What a person agrees to is whole or not shown.
  seats: every(flowSeat), checks: every(shape<BrowserFlowPreview['checks'][number]>({ name: str, command: str })), person: every(str),
  budget: shape<BrowserFlowPreview['budget']>({ rounds: num, withoutProgress: num }), startsLeft: num, notes: list(str),
})
const refused = shape<{ readonly key: string; readonly problem: string; readonly code: string }>({ key: str, problem: str, code: str })
const problem = shape<{ readonly problem: string; readonly code: string }>({ problem: str, code: str })
/** What a start came to: its id, or none and why. */
const started = shape<{ readonly id: string; readonly run?: string; readonly problem?: string; readonly code?: string }>({ id: str, run: maybe(str), problem: maybe(str), code: maybe(str) })
const sent: Cut<unknown> = value => problem(value) ?? shape<{ readonly queued?: boolean }>({ queued: maybe(bool) })(value)
const steered: Cut<unknown> = value => shape<{ readonly state: 'added' }>({ state: word('added') })(value) ?? problem(value)
const retried: Cut<unknown> = value => shape<{ readonly key: string; readonly state: 'started'; readonly run: string }>({ key: str, state: word('started'), run: str })(value) ?? refused(value)
/** The Lead keeps its own record of a message's key, and answers a repeat from it. */
const told = shape<{ readonly messageId: string; readonly revision: number }>({ messageId: str, revision: num })
const stopped = shape<{ readonly state: 'stopped' | 'not-running' }>({ state: word('stopped', 'not-running') })
const receipt = shape<{ readonly state: string; readonly id?: string; readonly run?: string; readonly problem?: string; readonly code?: string }>({
  state: word('unknown', 'previewed', 'starting', 'started', 'failed'), id: maybe(str), run: maybe(str), problem: maybe(str), code: maybe(str),
})

// ------------------------------------------------------------------- the Lead

const ask = shape<NonNullable<BrowserLeadMessage['ask']>>({ question: str, options: list(shape<{ readonly id: string; readonly label: string }>({ id: str, label: str })), recommended: maybe(str) })
const leadMessage = (scheduled: ReturnType<typeof scheduledLines>): Cut<BrowserLeadMessage> => value => {
  const whole = record(value), line = whole && scheduled(whole), from = line === null ? whole : { ...whole, text: line }, offered = record(from?.['proactive'])
  // What it offers unasked is an ask of the same form, kept under another name.
  const asked = from?.['ask'] ?? (Array.isArray(offered?.['options']) && offered['options'].length ? { question: offered['ask'], options: offered['options'], recommended: offered['recommended'] } : undefined)
  return from ? shape<BrowserLeadMessage>({ id: str, role: word('user', 'assistant', 'notice'), text: str, at: maybe(num), ask: maybe(ask), answers: maybe(str) })({ ...from, ask: asked }) : undefined
}
/** Which of the Lead's cards a browser decides. The rest change what the Lead may do or spend, and are the computer's. */
const CARDS_DECIDED: Readonly<Record<string, ReadonlySet<string>>> = { plan: new Set(['approve', 'decline']), waiting: new Set(['accept', 'decline']), result: new Set(['accept', 'decline']) }
const CARDS_AT_DESK: ReadonlySet<string> = new Set(['permission-change', 'budget-change', 'branch-ownership'])
const planShape = shape<BrowserLeadPlan>({
  project: str, steps: every(shape<BrowserLeadPlan['steps'][number]>({ title: str, seats: every(shape<BrowserLeadPlan['steps'][number]['seats'][number]>({ role: str, may: word(...CEILING_LEVELS) })) })),
  checks: every(str), rounds: num, repository: maybe(str),
})
/** A plan as the person agrees to it: every part of it read, or no plan. */
const leadPlan = (contract: Record<string, unknown> | null): BrowserLeadPlan | undefined => {
  const rows = (value: unknown, make: (one: Record<string, unknown>) => unknown) => Array.isArray(value) ? value.map(one => make(record(one) ?? {})) : undefined
  const made = planShape({
    // The folder's own name: where it is on the computer is not said.
    project: str(record(contract?.['project'])?.['path'])?.split(/[\\/]/).filter(Boolean).at(-1),
    steps: rows(contract?.['steps'], step => ({ title: step['title'], seats: rows(step['assignments'], seat => ({ role: seat['role'], may: seat['ceiling'] })) })),
    checks: rows(contract?.['assertions'], one => one['description']), rounds: record(contract?.['caps'])?.['rounds'], repository: contract?.['publicationRepository'] ?? undefined,
  })
  return made?.steps.length ? made : undefined
}
/** Whether a plan asks for more, in money or rounds, than the goal has now. What cannot be compared is more. */
const asksForMore = (contract: Record<string, unknown> | null, budget: Record<string, unknown> | null): boolean => {
  const asked = record(contract?.['caps']), has = record(budget?.['caps'])
  return ['usdMicros', 'rounds'].some(of => { const wants = num(asked?.[of]), holds = num(has?.[of]); return wants === undefined || holds === undefined || wants > holds })
}
const leadCard = (budget: Record<string, unknown> | null): Cut<BrowserLeadCard> => value => {
  const from = record(value), id = str(from?.['id']), revision = num(from?.['revision']), type = str(from?.['type'])
  if (!from || !id || revision === undefined || !type) return undefined
  // One already decided, and a worker's own request, which is among the `actions` as itself.
  if ((type === 'result' && from['outcome'] !== 'reviewed') || (type === 'waiting' && from['kind'] !== 'person')) return undefined
  const decided = Object.hasOwn(CARDS_DECIDED, type), contract = record(from['contract'])
  if (!decided && !CARDS_AT_DESK.has(type)) return undefined
  const at = num(from['at']), digest = str(from['contractDigest']) ?? null
  const base = { id, revision, contractDigest: digest, ...(at === undefined ? {} : { at }) }
  if (!decided) return { ...base, type: 'other', text: '', atDesk: true }
  const plan = type === 'plan' ? leadPlan(contract) : undefined
  const text = type === 'plan' ? str(contract?.['goal']) : str(from['summary'])
  // A plan that would repeat by itself outlasts the page, and one that raises the goal's limits is a change of them, which
  // no browser makes and the page does not say; accepting a result that is pushed on is publishing, as opening a
  // pull request is, and both are the computer's; and a card that cannot be read whole is not one to say yes to.
  const atDesk = text === undefined || digest === null || (type === 'plan' && (!plan || contract?.['repeat'] !== undefined || asksForMore(contract, budget))) || (type === 'result' && from['publication'] !== undefined)
  return { ...base, type: type as 'plan' | 'waiting' | 'result', text: text ?? '', ...(plan ? { plan } : {}), ...(atDesk ? { atDesk: true as const } : {}) }
}
const leadAction: Cut<BrowserLeadAction> = value => {
  const from = record(value)
  if (from?.['kind'] === 'check') return shape<BrowserLeadAction>({ kind: word('check'), id: str, request: str, role: str, details: maybe(str), requestedAt: maybe(num) })({ kind: 'check', id: from['id'], request: from['command'], role: from['name'] })
  return shape<BrowserLeadAction>({ kind: word('worker-approval'), id: str, request: str, role: str, details: maybe(str), requestedAt: maybe(num) })(from)
}
const leadState = word<LeadThreadState>('draft', 'planning', 'awaiting-plan', 'running', 'waiting-for-user', 'following', 'accepted', 'declined', 'stopped')
export const browserLead = (projection: unknown): BrowserLead | undefined => {
  const from = record(projection), held = record(from?.['thread']), settings = record(from?.['settings'])
  const state = leadState(held?.['state']), revision = num(from?.['revision'])
  if (!from || !held || !state || revision === undefined) return undefined
  const working = shape<NonNullable<BrowserLead['working']>>({ since: num, step: maybe(str) })(from['activity'])
  const digest = str(record(held['contract'])?.['digest']), at = stage(from['stage'])
  return {
    name: str(settings?.['name']) ?? 'dex', revision, ...(settings?.['unavailable'] !== undefined ? { unavailable: true } : {}), state, ...(at ? { stage: at } : {}),
    canStop: from['canStop'] === true, canResume: from['wayOut'] === 'resume', ...(working ? { working } : {}), olderMessages: num(held['olderMessages']) ?? 0,
    messages: list(leadMessage(scheduledLines()))(held['messages']) ?? [], cards: list(leadCard(record(held['budget'])))(held['cards']) ?? [], actions: list(leadAction)(from['personActions']) ?? [], ...(digest ? { contractDigest: digest } : {}),
  }
}
const schedule = shape<BrowserLeadSchedule>({
  tasks: list(shape<BrowserLeadSchedule['tasks'][number]>({ id: str, title: str, every: word('day', 'weekdays', 'mondays', 'fridays'), at: str, project: maybe(str), paused: maybe(bool), enabled: bool })),
})

// ------------------------------------------------------------------- the table

/**
 * An answer passed on as the phone has it: its whole type is about the one thing asked for, made field by field for a
 * phone already, with no account, no money and no name a person typed for an agent. Never one the desk keeps under a
 * key and may answer from its record: those are cut by name, whatever is in the record.
 */
const WHOLE: Cut<unknown> = value => value ?? null
/** Nothing of the answer is the page's: it reads the state again. */
const DONE: Cut<unknown> = () => ({})
const lead: Cut<unknown> = browserLead

interface Call { readonly tier: PhoneTier; readonly cut: Cut<unknown> }
const read = (cut: Cut<unknown>): Call => ({ tier: 'read', cut }), run = (cut: Cut<unknown>): Call => ({ tier: 'run', cut }), answer = (cut: Cut<unknown>): Call => ({ tier: 'answer', cut })

const CALLS: Readonly<Record<string, Call>> = {
  // `workspace/read` is cut with the browser's own grants (`browserDeskResult`).
  'workspace/read': read(() => undefined),
  'workspace/sessions/list': read(sessionsPage),
  'phone/sessions/search': read(WHOLE),
  'workspace/thread/read': read(thread),
  'workspace/thread/photos': read(WHOLE),
  'workspace/session/changes': read(WHOLE),
  'workspace/session/tasks': read(WHOLE),
  'workspace/session/opened': read(DONE),
  'workspace/session/unread': read(DONE),
  'workspace/team/run/read': read(deskTeamRun),
  'workspace/team/changes': read(WHOLE),
  'workspace/team/findings': read(WHOLE),
  'workspace/team/flows': read(WHOLE),
  'workspace/team/receipt': read(receipt),
  'consent/pending/read': read(WHOLE),
  'lead/thread/read': read(lead),
  'lead/schedule/read': read(schedule),
  'phone/cards/list': read(WHOLE),
  'phone/cards/read': read(WHOLE),
  'phone/cards/media': read(WHOLE),
  'phone/unpair': read(DONE),

  'workspace/session/start': run(started),
  'workspace/agent/models': run(agentModels),
  'workspace/session/send': run(sent),
  'workspace/session/continueInCopy': run(started),
  'workspace/session/steer': run(steered),
  'workspace/session/queue': run(WHOLE),
  'workspace/session/option': run(DONE),
  'workspace/session/model': run(DONE),
  'workspace/session/rename': run(DONE),
  'workspace/session/pin': run(DONE),
  'workspace/session/archive': run(DONE),
  'workspace/session/task/stop': run(WHOLE),
  'workspace/stop': run(WHOLE),
  'workspace/team/preview': run(value => flowPreview(value) ?? refused(value)),
  'workspace/team/start': run(started),
  'workspace/team/stop': run(stopped),
  'workspace/team/check/preview': run(WHOLE),
  'workspace/team/check/retry': run(retried),
  'workspace/team/findings/decide': run(value => shape({ state: word('decided') })(value) ?? shape({ problem: str, code: str })(value)),
  'lead/thread/send': run(told),
  'lead/stop': run(lead),
  'lead/resume': run(lead),
  'phone/cards/press': run(WHOLE),

  'workspace/approval/decide': answer(WHOLE),
  'workspace/question/answer': answer(DONE),
  'consent/pending/answer': answer(WHOLE),
  'lead/action/perform': answer(lead),
  'lead/card/decide': answer(lead),
  'phone/cards/answer': answer(WHOLE),
}

/** The words a browser is let in under now: 1 said the list of work, 2 also what was said and done in it. */
export const BROWSER_AGREEMENT = 2

/** What a browser hears, its `workspace` cut with its own grants. `thread`, `cards` and `presence` say only that something moved. */
const event = (topic: string, data: unknown, device: Device): unknown =>
  topic === 'workspace' ? browserDeskSnapshot(data, device.tiers)
    : topic === 'lead' ? browserLead(data)
    : topic === 'thread' ? shape<{ readonly v: 1; readonly id: string }>({ v: value => value === 1 ? 1 : undefined, id: str })(data)
    : topic === 'cards' ? shape<{ readonly v: 1; readonly plugins: readonly string[] }>({ v: value => value === 1 ? 1 : undefined, plugins: list(str) })(data)
    : topic === 'presence' ? { v: 1 } : undefined

export const BROWSER_DESK_SURFACE: DeviceSurface = {
  methods: Object.fromEntries(Object.entries(CALLS).map(([method, call]) => [method, call.tier])),
  topics: { workspace: 'read', thread: 'read', lead: 'read', cards: 'read', presence: 'read' },
  event, signals: new Set(['thread', 'cards', 'presence']), agreement: BROWSER_AGREEMENT,
}

/**
 * The phone's sentences, said to a browser: they are the desk's own, written for a phone, and a page that said "this
 * phone" would be wrong about itself.
 */
export const browserWords = (text: string): string => text
  .replace(/\b(this|a|the|that) phone\b(?! (?:number|app|call|screen))/gi, (_all, article: string) => `${article} browser`)
  .replace(/\bphones\b/g, 'phones and browsers').replace(/phones and browsers and browsers/g, 'phones and browsers').replace(/\bon (this|a) browser\b/g, 'in $1 browser')
/** The names a person typed for accounts, which can say whose they are, each with the name a browser is given for it. */
export type AccountNames = readonly { readonly typed: string; readonly agent: string }[]
const SHORTEST_CUT = 4
const LONGEST_SCRUBBED = 400
const LETTER = /[\p{L}\p{N}]/u
/** What a name must have some of. One made of marks alone ("-") would stand all over a sentence. */
const NAMING = /[\p{L}\p{N}\p{Extended_Pictographic}]/u
/** The words the desk's own sentences are made of. An account called one of them names nobody, and replacing it would spoil the sentence. */
const PLAIN_WORDS: ReadonlySet<string> = new Set((
  'a again already an and another answer answered any approval are as at available be been before being but by change changed check checks choice choices choose chosen code confirm confirmed created conversation desk ended failed ' +
  'file files finish finished first folder found free full goes going kind know left level list look made make means message messages mode model models moved must name named need needs next offered original permission photo photos ' +
  'press project question read ready reason refresh refused request run running say sending sign signed step take taken taking their thing time under wait waiting what work working wrong yet ' +
  'by can cannot could did do does for from had has have here if in into is it its later may message more new no not nothing now of off on once one only open or other out ' +
  'over read reply run same see send sent session set should so start started still stop stopped team than that the then there these they this to too try turn turned until up use used was were what when where which ' +
  'while will with work you your account agent browser check command computer flow phone settings'
).split(' '))
/**
 * A sentence with each of those names replaced (as typed, and as the phone's own scrub leaves one with an address or a
 * path in it), whole or cut short with "…" to fit; the longest that stands at a place
 * is the one meant. A name is compared and never made into a pattern: it is whatever somebody typed, of any length.
 */
const withoutAccounts = (text: string, names: AccountNames): string => {
  const spelled = names.flatMap(({ typed, agent }) => [...new Set([typed, typed.trim(), typed.replace(/\s+/g, ' ').trim(), scrub(typed.slice(0, LONGEST_SCRUBBED), LONGEST_SCRUBBED), scrubStrict(typed.slice(0, LONGEST_SCRUBBED), LONGEST_SCRUBBED)])].map(name => ({ name, agent })))
    .filter(({ name }) => NAMING.test(name) && !PLAIN_WORDS.has(name.toLowerCase())).sort((a, b) => b.name.length - a.name.length)
  if (spelled.length === 0) return text
  /** How much of the sentence from here on is this name, or 0. */
  const standsAt = (at: number, name: string): number => {
    let same = 0
    while (same < name.length && text[at + same] === name[same]) same++
    if (same === name.length) return LETTER.test(text[at + same] ?? '') ? 0 : same
    // Cut short, the blanks before the "…" go too.
    return text[at + same] === '…' && same > 0 && same >= name.slice(0, SHORTEST_CUT).trimEnd().length ? same + 1 : 0
  }
  let made = ''
  for (let at = 0; at < text.length;) {
    const inside = at > 0 && LETTER.test(text[at - 1]!) && LETTER.test(text[at]!)
    let found = 0, by = ''
    // An agent's own name that is there already stays whole: an account's may be the first word of it.
    const given = inside ? undefined : names.find(({ agent }) => text.startsWith(agent, at) && !LETTER.test(text[at + agent.length] ?? ''))?.agent
    if (!inside) for (const { name, agent } of spelled) { const length = standsAt(at, name); if (length > found) { found = length; by = agent } }
    // And the other way round: an account's name that begins with its agent's own goes whole.
    if (given !== undefined && given.length >= found) { made += given; at += given.length; continue }
    if (found) { made += by; at += found } else { made += text[at]; at++ }
  }
  return made
}
/**
 * Any sentence that says why something was refused, as a browser is sent it: in a browser's words, and an account by
 * its agent's own name. Every refusal goes through here, one that was answered and one that was thrown.
 */
export const browserRefusalWords = (text: string, names: AccountNames): string => browserWords(withoutAccounts(text, names))
/** An answer's own sentences, a refusal's, a preview's and a Run's, in those words. What agents and people wrote is left alone. */
const inBrowserWords = (made: unknown, names: AccountNames): unknown => {
  const from = record(made)
  const said = ['problem', 'unavailable', 'why'].filter(key => typeof from?.[key] === 'string')
  if (!from || (!said.length && !Array.isArray(from['notes']))) return made
  return { ...from, ...Object.fromEntries(said.map(key => [key, browserRefusalWords(from[key] as string, names)])),
    ...(Array.isArray(from['notes']) ? { notes: from['notes'].map(one => typeof one === 'string' ? browserRefusalWords(one, names) : one) } : {}) }
}

/** A browser's answer to a call in its table. One that cannot be read is said to be, never passed on. */
export const browserDeskResult = (method: string, result: unknown, tiers: readonly PhoneTier[], names: AccountNames = []): unknown => {
  if (method === 'workspace/read') return browserDeskSnapshot(result, tiers)
  const made = Object.hasOwn(CALLS, method) ? CALLS[method]!.cut(result) : undefined
  if (made === undefined) throw new Error('That cannot be shown in a browser. Open it on the computer.')
  return inBrowserWords(made, names)
}

/** The calls that happen once per key. A page's link can drop between a press and its answer, so it always sends one. */
const KEYED: ReadonlySet<string> = new Set(['workspace/session/start', 'workspace/session/send', 'workspace/session/continueInCopy', 'workspace/session/steer', 'workspace/team/start', 'workspace/team/stop', 'workspace/team/check/retry', 'workspace/team/findings/decide'])
const isKey = (value: unknown): boolean => typeof value === 'string' && PHONE_START_KEY.test(value)

/**
 * What a browser may not ask for in a call it may make, as the sentence the page shows; null lets the call through.
 * Each is held here and not only left off the page: the page is served by our site, and the computer does not take
 * its word for what it leaves off.
 */
export const browserRefusal = (method: string, params: unknown, tiers: readonly PhoneTier[]): string | null => {
  const asked = record(params) ?? {}
  // The one start without a key is a plan made at the desk, which a page does not offer.
  if (method === 'workspace/team/start' && (!isKey(asked['key']) || asked['flow'] === 'plan')) return 'Look at the Flow before you start it.'
  if (KEYED.has(method) && !isKey(asked['key'])) return 'Send a key with this, so it happens once.'
  if (method === 'workspace/approval/decide') {
    // The reason follows the refusal as a message to the agent.
    if (asked['reason'] !== undefined && asked['reason'] !== null && !tiers.includes('run')) return 'Refuse this without a reason, or turn on Start work for this browser at the computer.'
    if (asked['scope'] !== undefined && asked['scope'] !== 'once') return 'From a browser, a command is allowed once. Choose more on the computer.'
    if (asked['notice'] !== undefined) return 'That is not something a browser can send.'
  }
  if (method === 'consent/pending/answer' && asked['fromNowOn'] !== undefined && asked['fromNowOn'] !== false) return 'From a browser, a step is allowed once. Choose more on the computer.'
  if (method === 'lead/action/perform' && asked['choice'] === 'yes-goal') return 'From a browser, a request is allowed once. Choose more on the computer.'
  if (method === 'lead/card/decide') {
    const type = str(asked['cardType']) ?? '', choices = Object.hasOwn(CARDS_DECIDED, type) ? CARDS_DECIDED[type]! : undefined
    if (!choices?.has(str(asked['choice']) ?? '')) return DECIDE_AT_DESK
  }
  return null
}
export const DECIDE_AT_DESK = 'Decide this on the computer.'

/** Whether the Lead's card a browser decides is one it was offered: `projection` is the Lead as it is now. */
export const browserMayDecide = (projection: unknown, params: unknown): boolean => {
  const asked = record(params), card = browserLead(projection)?.cards.find(one => one.id === asked?.['cardId'])
  return card !== undefined && !card.atDesk && card.type === asked?.['cardType'] && card.revision === asked['expectedRevision'] && card.contractDigest === asked['contractDigest']
}

/** Whether the person let this browser in, or allowed it again, under words that say it reads conversations. */
export const readsConversations = (device: Pick<Device, 'agreed'>): boolean => (device.agreed ?? 0) >= BROWSER_AGREEMENT

/**
 * The table a browser is held to. One let in under older words keeps what they said, the list of work and nothing
 * done, whatever is turned on beside it, until the person allows it again at the computer.
 */
export const browserSurface = (device: Pick<Device, 'agreed'>): DeviceSurface => readsConversations(device) ? BROWSER_DESK_SURFACE : { ...BROWSER_SURFACE, agreement: BROWSER_AGREEMENT }
