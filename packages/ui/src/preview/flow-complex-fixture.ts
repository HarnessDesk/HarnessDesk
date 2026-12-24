import type { CeilingLevel, FlowAgentRole, FlowPolicy, FlowPolicyRole, FlowPolicyRule } from '@harnessdesk/protocol'
import { flowModel, type FlowModel } from '../lib/flow-model'
import type { FlowOverlay, FlowRuleRun, FlowStepRun } from '../lib/flow-overlay'

/**
 * Flows with more in them than the shipped ones: more steps than a line
 * holds, several ways out of one step, loops inside loops and steps that open
 * many seats. The drawing is judged on these, since a small Flow is easy.
 */
export const COMPLEX_FLOWS = ['release', 'triage', 'migration', 'contest', 'incident', 'nested'] as const
export type ComplexFlow = (typeof COMPLEX_FLOWS)[number]

const agent = (id: string, grant: CeilingLevel, over: Partial<FlowAgentRole> = {}): FlowAgentRole => ({
  id, kind: 'agent', uses: [`${id}-agent`], seats: [], isolate: false, grant, independentOf: [], ...over,
})
const check = (id: string, run: string): FlowPolicyRole => ({ id, kind: 'check', check: { run, timeout: 600, exits: { 0: 'pass' }, otherwise: 'fail' } })
const person = (id: string, ...outcomes: string[]): FlowPolicyRole => ({ id, kind: 'person', outcomes })
/** `a > b : word` as a rule; the word is the outcome that takes it. */
const rules = (...lines: string[]): FlowPolicyRule[] => lines.map((line, index) => {
  const [road, word] = line.split(':').map(part => part.trim())
  const [on, to] = road!.split('>').map(part => part.trim())
  return { id: `r${index + 1}`, on: on!, ...(word ? { when: { every: [word] } } : {}), then: { role: to!, title: `Open ${to}` } }
})
const flow = (name: string, roles: FlowPolicyRole[], ...lines: string[]): FlowPolicy => ({
  version: 2, name, inputs: [], roles, rules: rules(...lines), seed: { role: roles[0]!.id, title: 'Start' }, messaging: 'board-only', wait: 240,
})

export const complexFlow = (scene: ComplexFlow): FlowPolicy => {
  switch (scene) {
    case 'release': return flow('Plan, build and ship', [
      agent('plan', 'read'), person('approve_plan', 'approved', 'rework'), agent('build', 'edit', { count: 2, isolate: true }), check('test', 'pnpm test'),
      agent('fix', 'edit'), agent('review', 'read', { count: 3, isolate: true }), agent('docs', 'edit'), check('package', 'pnpm build'), agent('smoke_test', 'read'), person('ship', 'shipped', 'held'),
    ], 'plan > approve_plan', 'approve_plan > build : approved', 'approve_plan > plan : rework', 'build > test', 'test > review : passes', 'test > fix : fails', 'fix > test',
      'review > docs : approve', 'review > build : request-changes', 'docs > package', 'package > smoke_test : passes', 'package > fix : fails', 'smoke_test > ship : pass')
    case 'triage': return flow('Sort and answer an issue', [
      agent('triage', 'read'), agent('reproduce', 'read'), agent('fix', 'edit'), agent('answer', 'read'), agent('design', 'read'), agent('review', 'read', { count: 2 }), person('close', 'closed'),
    ], 'triage > reproduce : bug', 'triage > answer : question', 'triage > design : feature', 'reproduce > fix : reproduced', 'reproduce > answer : not-reproduced', 'fix > review', 'review > fix : request-changes', 'review > close : approve', 'answer > close', 'design > close')
    case 'migration': return flow('Move a table without downtime', [
      agent('survey', 'read'), agent('draft', 'edit'), agent('security_review', 'read'), check('dry_run', 'pnpm db:dry-run'), person('approve', 'go', 'stop'), check('backup', 'pnpm db:backup'), agent('migrate', 'edit'),
      check('verify', 'pnpm db:verify'), agent('roll_back', 'edit'), agent('clean_up', 'edit'), person('sign_off', 'signed'),
    ], 'survey > draft', 'draft > security_review', 'security_review > dry_run : approve', 'security_review > draft : request-changes', 'dry_run > approve : passes', 'dry_run > draft : fails', 'approve > backup : go', 'backup > migrate', 'migrate > verify',
      'verify > clean_up : passes', 'verify > roll_back : fails', 'roll_back > draft', 'clean_up > sign_off')
    case 'contest': return flow('Four writers, one winner', [
      agent('brief', 'read'), agent('compete', 'edit', { count: 4, isolate: true }), check('score', 'pnpm bench'), agent('judge', 'read', { count: 3 }), agent('merge_best', 'edit'), check('verify', 'pnpm verify'), person('referee', 'merged', 'again'),
    ], 'brief > compete', 'compete > score', 'score > judge', 'judge > merge_best : agreed', 'judge > compete : no-winner', 'merge_best > verify', 'verify > referee : passes', 'verify > merge_best : fails', 'referee > compete : again')
    case 'incident': return flow('Find and stop an incident', [
      agent('watch', 'read'), agent('diagnose', 'read', { count: 3 }), agent('roll_back', 'edit'), agent('hotfix', 'edit'), check('canary', 'pnpm canary'), person('on_call', 'resolved', 'reopen'), agent('write_up', 'edit'),
    ], 'watch > diagnose : alert', 'diagnose > roll_back : bad-release', 'diagnose > hotfix : code-fault', 'roll_back > canary', 'hotfix > canary', 'canary > on_call : healthy', 'canary > diagnose : still-failing', 'on_call > write_up : resolved', 'on_call > diagnose : reopen')
    case 'nested': return flow('Loops inside loops', [
      agent('spec', 'read'), agent('write_tests', 'edit'), agent('write_code', 'edit'), check('unit', 'pnpm test'), agent('refactor', 'edit'), check('types', 'pnpm typecheck'), agent('review', 'read', { count: 2 }), person('accept', 'accepted', 'change-spec'),
    ], 'spec > write_tests', 'write_tests > write_code', 'write_code > unit', 'unit > refactor : passes', 'unit > write_code : fails', 'refactor > types', 'types > review : passes', 'types > refactor : fails', 'review > accept : approve', 'review > write_code : request-changes', 'accept > spec : change-spec')
  }
}

interface Journey {
  /** The steps the Run opened, in order; the last one is where it stands. */
  readonly road: readonly string[]
  readonly state: FlowStepRun['state']
  readonly minutes: number
  /** Answers in, for a step that asked several Seats. */
  readonly done?: number
}

const JOURNEYS: Readonly<Record<ComplexFlow, Journey>> = {
  release: { road: ['plan', 'approve_plan', 'plan', 'approve_plan', 'build', 'test', 'fix', 'test', 'review'], state: 'working', minutes: 6, done: 1 },
  triage: { road: ['triage', 'reproduce', 'fix', 'review', 'fix'], state: 'working', minutes: 4 },
  migration: { road: ['survey', 'draft', 'security_review', 'draft', 'security_review', 'dry_run', 'approve'], state: 'waiting', minutes: 12 },
  contest: { road: ['brief', 'compete'], state: 'working', minutes: 9, done: 2 },
  incident: { road: ['watch', 'diagnose', 'roll_back', 'canary', 'diagnose', 'hotfix', 'canary'], state: 'working', minutes: 1 },
  nested: { road: ['spec', 'write_tests', 'write_code', 'unit', 'write_code', 'unit', 'refactor', 'types', 'review', 'accept'], state: 'done', minutes: 3 },
}

/** Two makers of Agent stand in the seats, turn about, as a Team that mixes them does: `alpha-1`, `beta-2`, `alpha-3`. */
const MAKERS = ['alpha', 'beta'] as const

/** The Flow with a Run partway along it. */
export const complexFlowRun = (scene: ComplexFlow, now: number): { readonly model: FlowModel; readonly overlay: FlowOverlay } => {
  const policy = complexFlow(scene), model = flowModel(policy), { road, state, minutes, done } = JOURNEYS[scene]
  const steps = new Map(model.steps.map((step, index): [string, FlowStepRun] => {
    const visits = road.filter(id => id === step.id).length, last = road.at(-1) === step.id, next = road[road.lastIndexOf(step.id) + 1]
    if (visits === 0) return [step.id, { state: 'future', runs: 0, durationMs: null, since: null, line: null, seats: [] }]
    const word = model.rules.find(rule => rule.on === step.id && rule.to === next)?.word ?? null
    const seats = step.kind === 'agent' ? Array.from({ length: step.count }, (_, seat) => `${MAKERS[(index + seat) % 2]!}-${step.id}-${seat + 1}`) : []
    return [step.id, last && state !== 'done'
      ? { state, runs: visits, durationMs: 0, since: now - minutes * 60_000, line: null, seats, ...(done === undefined ? {} : { answers: { done, total: step.count } }) }
      : { state: 'done', runs: visits, durationMs: (2 + index % 4) * 60_000, since: null, line: last ? 'accepted' : word, seats }]
  }))
  const rules = new Map(model.rules.map((rule): [string, FlowRuleRun] => {
    const at = road.flatMap((id, index) => (index > 0 && road[index - 1] === rule.on && id === rule.to ? [index] : []))
    return [rule.id, { count: at.length, current: state !== 'done' && at.includes(road.length - 1) }]
  }))
  return { model, overlay: { steps, rules } }
}
