import { EDIT_TEAM_START_POLICY } from '../preview/front-door-edit-fixture'
import { expect, it } from 'vitest'
import { runtimeId, type FlowEntry, type FlowPolicy, type FlowPreviewSeat, type ModelInfo, type RuntimeInfo, type SeatPlan } from '@harnessdesk/protocol'
import { TEAM_START_POLICIES } from '../preview/team-start-fixture'
import { CONTEST_START_POLICY } from './contest-start-fixture'
import { unheldChoice } from './agents'
import { ANSWER_FIRST, startRefusal, defaultAttemptSeats, firstUseDefaults, identicalAttempts, refusalAtSeat, sharedAttemptRuntime, startingModel, variedAttempt, varySharedAttempts, teamPlanCardHeight, withReviewHandoff, pickerSections, quickFlowChoices, shapeSummary, supportsComparisonJudge, withAttemptCheck, withComparisonJudge } from './team-start'

const entry = (id: string, over: Partial<FlowEntry> = {}): FlowEntry => ({
  id, name: id, origin: 'builtin', path: `${id}.yml`, description: 'First sentence. More details.',
  format: 'agents', problem: null, shadows: [], ...over,
})
const shapes = ['review', 'investigation', 'comparison', 'alignment', 'independent-review', 'fix-and-review'].map(id => entry(id))

it('bounds quick Flow choices to three project, recent and common options without losing the full catalogue', () => {
  const project = entry('local', { origin: 'project' })
  expect(quickFlowChoices(shapes, {}).map(one => one.id)).toEqual(['fix-and-review', 'comparison', 'independent-review'])
  const entries = [...shapes, project]
  expect(quickFlowChoices(entries, { alignment: 8 }).map(one => one.id)).toEqual(['local', 'alignment', 'fix-and-review'])
  expect(new Set(quickFlowChoices(entries, { 'fix-and-review': 2 }).map(one => one.id)).size).toBe(3)
  expect(pickerSections(entries, {}, '').project).toContain(project)
  expect(pickerSections(entries, {}, '').more).toHaveLength(shapes.length)
})

it('puts a plugin’s Flows after the project’s and before personal ones', () => {
  const entries = [...shapes, entry('a-personal', { origin: 'user' }), entry('z-plugin', { origin: 'plugin' }), entry('local', { origin: 'project' })]
  expect(quickFlowChoices(entries, {}).map(one => one.id)).toEqual(['local', 'z-plugin', 'a-personal'])
})

it('puts readable project Flows before personal and built-in Flows, including project Flows that need updating', () => {
  const broken = entry('broken', { origin: 'project', problem: 'Unknown Agent', format: null })
  const legacy = entry('old-fix', { origin: 'project', format: 'legacy' })
  const recentBroken = entry('recent-broken', { problem: 'Invalid policy' })
  const local = entry('local', { origin: 'project' })
  const added = entry('added', { origin: 'user' })
  const entries = [broken, legacy, recentBroken, ...shapes, local, added]
  expect(quickFlowChoices(entries, { 'recent-broken': 20, alignment: 10 }).map(one => one.id)).toEqual(['local', 'old-fix', 'added'])
  expect(quickFlowChoices([broken, legacy], {})).toEqual([legacy])
  expect(pickerSections(entries, {}, '').project).toEqual(expect.arrayContaining([broken, legacy, local]))
  expect(pickerSections(entries, {}, 'broken').more).toContain(recentBroken)
})

it('leaves a project comparison with a renamed person destination intact', () => {
  const base = TEAM_START_POLICIES.comparison
  const project: FlowPolicy = { ...base,
    roles: base.roles.map(role => role.id === 'referee' ? { ...role, id: 'merge' } : role),
    rules: base.rules.map(rule => ({ ...rule, on: rule.on === 'referee' ? 'merge' : rule.on,
      then: { ...rule.then, role: rule.then.role === 'referee' ? 'merge' : rule.then.role } })),
    complete: { merge: ['merged'] },
  }
  expect(supportsComparisonJudge(base)).toBe(true)
  expect(supportsComparisonJudge(project)).toBe(false)
  expect(withComparisonJudge(project, project, null)).toBe(project)
  expect(withComparisonJudge(project, project, { runtime: 'runtime-1' })).toBe(project)
})

it.each(['comparison', 'mechanical-contest'] as const)('preserves separating spaces as %s’s project check is typed', id => {
  const template = id === 'mechanical-contest' ? CONTEST_START_POLICY : TEAM_START_POLICIES.comparison
  let flow: FlowPolicy = template
  let value = ''
  for (const character of 'node check.mjs') {
    flow = withAttemptCheck(flow, template, value + character)
    const check = flow.roles.find(role => role.kind === 'check')
    value = check?.kind === 'check' ? check.check.run : ''
  }
  expect(value).toBe('node check.mjs')
})

it('adds, skips and restores per-attempt checks before a contest’s person choice', () => {
  const template = CONTEST_START_POLICY
  const checked = withAttemptCheck(template, template, 'npm test')
  expect(checked.roles.find(role => role.id === 'verify')).toMatchObject({ kind: 'check', check: { run: 'npm test', onRequest: true, exits: { '0': 'pass' }, otherwise: 'fail' } })
  expect(checked.rules).toEqual([
    { id: 'to-verify', on: 'competitor', then: { role: 'verify', title: 'Check the attempt' } },
    { id: 'to-person', on: 'verify', when: { any: ['pass'] }, then: { role: 'referee', title: 'Choose and merge an attempt' } },
  ])
  expect(withAttemptCheck(checked, template, '   ')).toEqual(template)
  expect(withAttemptCheck(withAttemptCheck(checked, template, ''), template, 'npm test')).toEqual(checked)
})

const customComparison = (): FlowPolicy => {
  const base: FlowPolicy = TEAM_START_POLICIES.comparison
  return { ...base, roles: [base.roles[0]!, {
    id: 'verify', kind: 'check', check: { run: 'node original.mjs', onRequest: false, cwd: 'app', timeout: 37, exits: { '0': 'clean', '2': 'bad' }, otherwise: 'bad' },
  }, ...base.roles.slice(1)], rules: [
    { id: 'project-check', on: 'competitor', when: { every: ['published'] }, then: { role: 'verify', title: 'Run the project check' } },
    { id: 'retry-attempts', on: 'verify', when: { any: ['bad'] }, then: { role: 'competitor', title: 'Repair the attempts' } },
    { id: 'judge-clean-attempts', on: 'verify', when: { any: ['clean'] }, then: { role: 'judge', title: 'Choose from the checked attempts' } },
    ...base.rules.filter(rule => rule.on === 'judge'),
  ] }
}

it('editing a project comparison’s check command preserves its custom routes, exits and settings', () => {
  const original = customComparison()
  const changed = withAttemptCheck(original, original, 'node replacement.mjs')
  expect(changed.rules).toEqual(original.rules)
  expect(changed.roles).toEqual(original.roles.map(role => role.kind === 'check' ? { ...role, check: { ...role.check, run: 'node replacement.mjs' } } : role))
  expect(original.roles.find(role => role.kind === 'check')).toMatchObject({ check: { run: 'node original.mjs' } })
})

it('clearing a project comparison’s check removes custom entry and retry routes, and bridges attempts to the judge', () => {
  const original = customComparison()
  const changed = withAttemptCheck(original, original, '')
  expect(changed.roles.some(role => role.id === 'verify')).toBe(false)
  expect(changed.rules.some(rule => rule.on === 'verify' || rule.then.role === 'verify')).toBe(false)
  expect(changed.rules.find(rule => rule.then.role === 'judge')).toEqual({
    id: 'judge-clean-attempts', on: 'competitor', when: { every: ['published'] }, then: { role: 'judge', title: 'Choose from the checked attempts' },
  })
  expect(changed.rules.find(rule => rule.on === 'judge')).toEqual(original.rules.find(rule => rule.on === 'judge'))
  const roles = new Set(changed.roles.map(role => role.id))
  expect(changed.rules.every(rule => roles.has(rule.on) && roles.has(rule.then.role))).toBe(true)
})

it('restoring a cleared project check keeps its declared success guard, retry route and check configuration', () => {
  const original = customComparison()
  const cleared = withAttemptCheck(original, original, '')
  const restored = withAttemptCheck(cleared, original, 'node replacement.mjs')
  expect(restored.rules).toEqual(original.rules)
  expect(restored.roles).toEqual(original.roles.map(role => role.kind === 'check' ? { ...role, check: { ...role.check, run: 'node replacement.mjs' } } : role))
})

it('restoring a cleared custom check sends its declared success to the current person destination', () => {
  const original = customComparison()
  const cleared = withAttemptCheck(original, original, '')
  const noJudge: FlowPolicy = { ...cleared, roles: cleared.roles.filter(role => role.id !== 'judge'), rules: [
    { id: 'to-person', on: 'competitor', when: { every: ['published'] }, then: { role: 'referee', title: 'Choose and merge an attempt' } },
  ] }
  const restored = withAttemptCheck(noJudge, original, 'node replacement.mjs')
  expect(restored.rules.find(rule => rule.id === 'to-person')).toEqual({
    id: 'to-person', on: 'verify', when: { any: ['clean'] }, then: { role: 'referee', title: 'Choose and merge an attempt' },
  })
  expect(restored.rules.find(rule => rule.id === 'retry-attempts')).toEqual(original.rules.find(rule => rule.id === 'retry-attempts'))
  expect(restored.rules.some(rule => rule.then.role === 'judge' || rule.on === 'judge')).toBe(false)
})

it('prefers a summary, otherwise the first complete description sentence', () => {
  expect(shapeSummary(entry('one', { summary: 'Short version.' }))).toBe('Short version.')
  expect(shapeSummary(entry('one'))).toBe('First sentence.')
  expect(shapeSummary(entry('one', { description: null }))).toBe('')
})

it('keeps a fresh desk unranked and puts project flows in their own section', () => {
  expect(pickerSections(shapes, {}, '').most).toEqual([])
  const sections = pickerSections([...shapes, entry('local', { origin: 'project' })], {}, '')
  expect(sections.project.map(one => one.id)).toEqual(['local'])
  expect(sections.more.map(one => one.id)).toEqual(['alignment', 'comparison', 'fix-and-review', 'independent-review', 'investigation', 'review'])
  expect(pickerSections(shapes, {}, '').project).toEqual([])
})

it('ranks actual starts, breaks ties by the fresh order, and searches names and summaries', () => {
  expect(pickerSections(shapes, { alignment: 8, review: 4, comparison: 4 }, '').most.map(one => one.id)).toEqual(['alignment', 'comparison', 'review'])
  expect(pickerSections([entry('one', { name: 'Read code', summary: 'Security specialists.' }), entry('two')], {}, 'SECURITY').more.map(one => one.id)).toEqual(['one'])
})


it('restores the local merge for a person after changing the review outcome option', () => {
  const automatic = withReviewHandoff(EDIT_TEAM_START_POLICY, 'merge')
  const waiting = withReviewHandoff(automatic, 'wait')
  expect(waiting.roles.find(role => role.id === 'writer')).toMatchObject({ grant: 'edit' })
  expect(waiting.roles.find(role => role.id === 'referee')).toEqual(EDIT_TEAM_START_POLICY.roles.find(role => role.id === 'referee'))
  expect(waiting.roles.find(role => role.id === 'referee')).toMatchObject({ kind: 'person', review: true })
  expect(waiting.rules.find(rule => rule.then.role === 'referee')?.then).toMatchObject({
    title: 'Merge the reviewed change into {{merge.into}}',
    detail: EDIT_TEAM_START_POLICY.rules.find(rule => rule.then.role === 'referee')!.then.detail,
  })
  // Each choice tells one story: the person's merge is local, the merging agent's is the pull request's (sam-72).
  const said = (flow: typeof waiting) => { const then = flow.rules.find(rule => rule.then.role === 'referee')!.then; return `${then.title} ${then.detail}` }
  expect(said(waiting)).not.toMatch(/publish|push|pull request/i)
  expect(said(automatic)).toContain('Merge the reviewed pull request')
})

it('does not rank zero starts or usage of shapes absent from this catalogue', () => {
  expect(pickerSections(shapes, { comparison: 0, missing: 3 }, '').most).toEqual([])
  expect(pickerSections(shapes, { comparison: 1 }, '').most.map(one => one.id)).toEqual(['comparison'])
})

it('finds a reviewing shape by what the person wants, not by its name (blind test round 4, G10)', () => {
  const flows = (Object.entries(TEAM_START_POLICIES) as [string, FlowPolicy][]).map(([id, policy]) => entry(id, { name: id === 'fix-and-review' ? 'Write and review' : id, description: null, summary: null, policy }))
  const found = (query: string) => {
    const sections = pickerSections(flows, {}, query)
    return [...sections.project, ...sections.most, ...sections.more].map(one => one.id)
  }
  expect(found('have another agent review the work')).toContain('fix-and-review')
  expect(found('second opinion')).toContain('fix-and-review')
  // A word nothing says keeps every shape out.
  expect(found('have another agent paint the work')).toEqual([])
  expect(found('write and review')).toEqual(['fix-and-review'])
})

const runtime = (id: string, holds: readonly string[]): RuntimeInfo => ({
  id: runtimeId(id), name: id, capabilities: {} as RuntimeInfo['capabilities'], presentation: { name: id } as RuntimeInfo['presentation'],
  ceilings: Object.fromEntries(holds.map(level => [level, { settings: [], how: '' }])),
})

it('defaults each attempt to a signed-in runtime that can hold the step, distinct while there are enough', () => {
  const alpha = runtime('runtime-alpha', ['read', 'edit'])
  const beta = runtime('runtime-beta', ['read'])
  const gamma = runtime('runtime-gamma', ['read', 'edit'])
  const all = () => true
  // Beta cannot hold edit, so the second attempt goes to Gamma rather than to a runtime the start would refuse.
  expect(defaultAttemptSeats([alpha, beta, gamma], all, 'edit')).toEqual([{ runtime: 'runtime-alpha' }, { runtime: 'runtime-gamma' }])
  // Only one runtime can hold it: both attempts take it rather than one taking a runtime that cannot.
  expect(defaultAttemptSeats([beta, alpha], all, 'edit')).toEqual([{ runtime: 'runtime-alpha' }, { runtime: 'runtime-alpha' }])
  // None can: the signed-in runtimes are still offered, so the dry run says why.
  expect(defaultAttemptSeats([beta], all, 'edit')).toEqual([{ runtime: 'runtime-beta' }, { runtime: 'runtime-beta' }])
  expect(defaultAttemptSeats([alpha, gamma], id => id === 'runtime-gamma', 'edit')).toEqual([{ runtime: 'runtime-gamma' }, { runtime: 'runtime-gamma' }])
  expect(defaultAttemptSeats([alpha], () => false, 'edit')).toBeNull()
})

it('draws the pending plan and the form from the same first-use defaults', () => {
  const base = TEAM_START_POLICIES.comparison
  const inputs = { runtimes: [runtime('runtime-alpha', ['edit']), runtime('runtime-beta', ['read']), runtime('runtime-gamma', ['edit'])], signedIn: () => true, roster: new Map() }
  const pending = firstUseDefaults(base, inputs)
  expect(pending.roles.map(role => role.id)).not.toContain('judge')
  const attempts = pending.roles.find(role => role.id === 'competitor')
  expect(attempts?.kind === 'agent' && attempts.seats).toEqual([{ runtime: 'runtime-alpha' }, { runtime: 'runtime-gamma' }])
  expect(pending.roles.some(role => role.kind === 'check')).toBe(false)
  const checked = firstUseDefaults(base, { ...inputs, checkCommand: 'npm test' })
  expect(checked.roles.find(role => role.id === 'verify')).toMatchObject({ kind: 'check', check: { run: 'npm test' } })
  // The roles the two share are the same, so only the check step is added once the host reports it.
  expect(checked.roles.filter(role => role.id !== 'verify')).toEqual(pending.roles)
  expect(teamPlanCardHeight(1)).toBe(132)
  expect(teamPlanCardHeight(2)).toBe(198)
})

it('gives the last of two attempts on one runtime another model, else another effort, and says when nothing can vary', () => {
  const model = (id: string, over: Partial<ModelInfo> = {}): ModelInfo => ({ id, displayName: id, reasoningLevels: [], supportsImages: false, ...over })
  const base = TEAM_START_POLICIES.comparison
  const only = firstUseDefaults(base, { runtimes: [runtime('runtime-alpha', ['edit'])], signedIn: () => true, roster: new Map() })
  expect(sharedAttemptRuntime(only)).toBe('runtime-alpha')
  const varied = varySharedAttempts(only, [model('large', { isDefault: true }), model('hidden', { hidden: true }), model('small')])
  const attempts = varied.roles.find(role => role.id === 'competitor')
  expect(attempts?.kind === 'agent' && attempts.seats).toEqual([{ runtime: 'runtime-alpha' }, { runtime: 'runtime-alpha', model: 'small' }])
  expect(sharedAttemptRuntime(varied)).toBeNull()
  // One model with efforts: the default model at another effort.
  expect(variedAttempt({ runtime: 'r' }, [model('one', { isDefault: true, reasoningLevels: [{ id: 'low', label: 'Low' }, { id: 'high', label: 'High' }] })]))
    .toEqual({ runtime: 'r', model: 'one', effort: 'high' })
  // Nothing to vary: unchanged, and the form says so.
  expect(variedAttempt({ runtime: 'r' }, [model('one')])).toBeNull()
  expect(varySharedAttempts(only, [model('one')])).toBe(only)
  expect(identicalAttempts([{ runtime: 'r' }, { runtime: 'r', model: null }])).toBe(true)
  expect(identicalAttempts([{ runtime: 'r' }, { runtime: 'r', effort: 'high' }])).toBe(false)
  expect(identicalAttempts([{ runtime: 'r' }, undefined])).toBe(false)
})

it('reads a seat that names no model as the model its agent starts with, which the catalogue default need not be', () => {
  const model = (id: string, over: Partial<ModelInfo> = {}): ModelInfo => ({ id, displayName: id, reasoningLevels: [], supportsImages: false, ...over })
  const models = [model('large', { isDefault: true }), model('small')]
  const only = firstUseDefaults(TEAM_START_POLICIES.comparison, { runtimes: [runtime('runtime-alpha', ['edit'])], signedIn: () => true, roster: new Map() })
  // The agent starts with 'small': the varied attempt takes 'large', not 'small' again.
  const varied = varySharedAttempts(only, models, 'small')
  const attempts = varied.roles.find(role => role.id === 'competitor')
  expect(attempts?.kind === 'agent' && attempts.seats).toEqual([{ runtime: 'runtime-alpha' }, { runtime: 'runtime-alpha', model: 'large' }])
  expect(variedAttempt({ runtime: 'r' }, models, 'small')).toEqual({ runtime: 'r', model: 'large' })
  // "Default model" beside the very model it starts with is one setup; beside another, two.
  expect(identicalAttempts([{ runtime: 'r' }, { runtime: 'r', model: 'small' }], () => 'small')).toBe(true)
  expect(identicalAttempts([{ runtime: 'r' }, { runtime: 'r', model: 'large' }], () => 'small')).toBe(false)
  expect(identicalAttempts([{ runtime: 'r' }, { runtime: 'r', model: 'small' }])).toBe(false)
  expect(startingModel({ model: 'small', note: null, effort: null, effortLabel: null }, models)).toBe('small')
  expect(startingModel(null, models)).toBe('large')
  expect(startingModel(null, [])).toBeNull()
})

it('says a seat no runtime can take at that seat only, and marks a runtime that cannot hold the access it needs', () => {
  const flow = TEAM_START_POLICIES.comparison
  const plan = (winner: number | null) => ({ id: 'competitor', from: 'prefer', winner, blocked: null, ceiling: null, candidates: [] }) as unknown as SeatPlan
  const seats = [0, 1].map(index => ({ role: 'competitor', index, agent: 'competitor', isolate: false, reviews: false, plan: plan(index === 1 ? null : 0) }) as FlowPreviewSeat)
  const refusal = { level: 'error' as const, at: 'roles.competitor.seat[1]', text: 'No seat could be opened for “competitor”.\nDelta: Delta cannot enforce editing.', availability: true as const }
  expect(refusalAtSeat(refusal, flow, seats)).toEqual({ role: 'competitor', index: 1, label: 'Attempt B' })
  // A seat that can be taken, a refusal about the Flow itself, or one with no seat named stays in the list.
  expect(refusalAtSeat({ ...refusal, at: 'roles.competitor.seat[0]' }, flow, seats)).toBeNull()
  expect(refusalAtSeat({ level: 'error', at: 'roles.competitor.seat[1]', text: 'A tool problem' }, flow, seats)).toBeNull()
  expect(refusalAtSeat({ ...refusal, at: 'roles.competitor' }, flow, seats)).toBeNull()
  expect(unheldChoice({ ceilings: { read: {} as never } }, 'edit')).toBe('Can’t write here: HarnessDesk can’t keep its changes inside this project')
  expect(unheldChoice({ ceilings: { read: {} as never, edit: {} as never } }, 'edit')).toBeNull()
  expect(unheldChoice({}, null)).toBeNull()
  // A runtime that has not started yet has claimed nothing, so the host's own check decides.
  expect(unheldChoice({}, 'edit')).toBeNull()
  expect(unheldChoice({ attachments: {} as never }, 'edit')).toBe('Can’t write here: HarnessDesk can’t keep its changes inside this project')
})

it('says beside Start the first refusal, and names the independence question rather than repeating it', () => {
  const question = { level: 'error', at: 'roles.reviewer', text: 'Should the agent that reviews be a different kind?', confirm: { kind: 'independent' } }
  const refusal = { level: 'error', at: 'roles.writer', text: 'The writer cannot edit here.\nAlpha: passed over' }
  expect(startRefusal([question])).toBe(ANSWER_FIRST)
  expect(startRefusal([question, refusal])).toBe('The writer cannot edit here.')
  expect(startRefusal([{ level: 'warning', text: 'Heads up.' }])).toBeNull()
})
