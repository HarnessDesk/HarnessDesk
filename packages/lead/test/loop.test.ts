import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as lead from '../src/index.js'
import * as protocol from '@harnessdesk/protocol'
import { WireCallError } from '@harnessdesk/client'
import { contract, evidence, exported, fixture, input } from './fixtures/loop.js'
import { message, tool } from './fixtures/fake-messages.js'

test('loop proposes a plan without starting before the authenticated approval', async () => {
  const create = exported('createLeadLoop')
  const s = await fixture([message([{ type: 'text', text: JSON.stringify({ version: 1, type: 'lead-output', plan: contract }) }])])
  const loop = create(s.options)
  await loop.request(input)
  assert.equal(loop.state.phase, 'awaiting-plan')
  assert.equal(s.journal.state.contract, null)
  assert.equal(s.calls.some(c => c.method === 'flow/start-goal'), false)
  assert.deepEqual(s.calls[0].params.topics, ['runs', 'cards', 'teams', 'waiting', 'notices', 'seats', 'reviews', 'chats'])
  await loop.close()
})

test('ordinary activity bursts cost at most one model request and gaps replace observations without restarting', async () => {
  const s = await fixture([message([tool('start', 'flow_start_goal', startCall().params)], { stop_reason: 'tool_use' }), message()]), loop = exported('createLeadLoop')(s.options)
  await s.approve(); s.setEvidence({ ...spendEvidence(), reviews: [] }); await loop.request(input)
  for (let i = 0; i < 20; i++) s.emit({ type: 'run.changed', run: 'run-1', team: 'team-1', state: 'running', flow: 'lead-reviewed-result', round: 1, reason: null })
  await s.drain(); await s.tick(); await loop.idle()
  assert.equal(s.fake.requests.length, 2)
  s.setReady(false); s.emit({ type: 'gap', reason: 'lost baseline' }); await s.drain()
  assert.equal(loop.state.synchronized, false)
  await loop.refresh(); assert.equal(loop.state.synchronized, false)
  assert.equal(s.fake.requests.length, 2)
  s.setSnapshot({ teams: [], runs: [], boards: [], seats: [], approvals: [], reviews: [], waiting: [] })
  s.setReady(true); await loop.refresh()
  assert.equal(loop.state.synchronized, true)
  assert.equal(s.calls.filter(c => c.method === 'flow/start-goal').length, 1)
  assert.equal(s.fake.requests.length, 2)
  await loop.close()
})

test('activity observations name each open worker request and each missing required check', async () => {
  const s = await fixture([message([tool('start', 'flow_start_goal', startCall().params)], { stop_reason: 'tool_use' }), message()])
  const loop = exported('createLeadLoop')(s.options)
  try {
    await s.approve()
    s.setEvidence({ ...spendEvidence(), reviews: [], personActions: [
      { kind: 'worker-approval', id: 'worker', runId: 'run-1', role: 'code reviewer', request: 'read the git log', choices: ['yes-once', 'no'] },
      { kind: 'check', id: 'check', runId: 'run-1', name: 'verify', command: 'node --test' },
    ] })
    await loop.request(input)
    s.emit({ type: 'run.changed', run: 'run-1', team: 'team-1', state: 'running', flow: 'lead-reviewed-result', round: 1, reason: null })
    await s.drain(); await s.tick(); await loop.idle()
    const body = JSON.parse(s.fake.requests.at(-1)!.body)
    const text = body.messages.at(-1).content.map((block: any) => block.text ?? '').join('\n')
    assert.match(text, /code reviewer/); assert.match(text, /read the git log/); assert.match(text, /verify/)
    assert.match(text, /on their cards, never by a chat reply/)
    assert.match(text, /Assertion verdicts/, 'the Lead receives internal acceptance observations independently of the person-facing run reason')
  } finally { await loop.close() }
})

test('uncertain requests and budget stops halt without another model call', async () => {
  for (const variant of ['uncertain', 'budget']) {
    const s = await fixture(variant === 'uncertain' ? [async () => { throw new Error('lost after send') }] : [message()])
    const loop = exported('createLeadLoop')(s.options)
    if (variant === 'budget') await s.journal.updateBudget({ version: 1, type: 'stop', now: 100, reason: 'budget' })
    await loop.request(input)
    for (let i = 0; i < 10; i++) s.emit({ type: 'notice', team: null, text: 'Activity' })
    await s.drain(); await s.tick(); await loop.request(input)
    assert.equal(s.fake.requests.length, variant === 'budget' ? 0 : 1)
    assert.equal(loop.state.phase, variant === 'budget' ? 'stopped' : 'waiting-for-user')
    assert.ok(loop.state.reason)
    await loop.close()
  }
})

test('a capacity refusal while running leaves a durable wait without stopping the budget', async () => {
  const s = await fixture()
  await s.approve()
  const update = s.journal.updateBudget.bind(s.journal)
  s.journal.updateBudget = async (event: Parameters<typeof update>[0], ...rest: [Parameters<typeof update>[1]?]) => {
    if (event.type === 'reserve') throw Object.assign(new Error('refused'), { wireCode: 'lead-budget-admission' })
    return update(event, ...rest)
  }
  const loop = exported('createLeadLoop')(s.options)
  try {
    await loop.request(input)
    assert.equal(s.journal.state.phase, 'waiting-for-user')
    assert.equal(s.journal.state.managementReason, 'lead-request-failed')
    assert.equal(s.journal.state.budget!.stop, null)
    assert.equal(s.journal.state.budget!.requests.length, 0)
    assert.equal(s.fake.requests.length, 0)
    const reopened = await lead.createLeadJournal(s.storage)
    assert.equal(reopened.state.phase, 'waiting-for-user')
    assert.equal(reopened.state.managementReason, 'lead-request-failed')
  } finally { await loop.close() }
})

test('replay converts a crash-mid-send reservation to uncertain without settling or retrying', async () => {
  const s = await fixture()
  await s.journal.updateBudget({ version: 1, type: 'reserve', now: 100, requestId: 'lost-request', inputTokens: 100, maxOutputTokens: 100,
    inputUsdMicrosPerMillion: 1_000_000, outputUsdMicrosPerMillion: 1_000_000, cacheReadUsdMicrosPerMillion: 1_000_000, cacheWriteUsdMicrosPerMillion: 1_000_000 })
  const recovered: any = await lead.createLeadJournal(s.storage)
  assert.equal(s.records.at(-1)!.type, 'budget')
  assert.equal(recovered.state.budget!.requests[0]!.uncertain, false)
  await recovered.recoverUnsettledRequests()
  assert.equal(recovered.state.budget!.requests[0]!.uncertain, true)
  assert.equal(recovered.state.budget!.reservedUsdMicros, 200)
  const count = s.records.length
  await lead.createLeadJournal(s.storage)
  assert.equal(s.records.length, count)
})

test('worker approval events only relay and model result-card prose cannot manufacture acceptance', async () => {
  const s = await fixture([message()]), loop = exported('createLeadLoop')(s.options)
  await s.approve(); await loop.request(input)
  s.setSnapshot({ teams: [], runs: [], boards: [], seats: [], approvals: [], reviews: [], waiting: [
    { id: 'approval-1', team: 'team-1', kind: 'approval', summary: 'Approve command', seat: 'seat-1' }] })
  s.emit({ type: 'waiting', id: 'approval-1', team: 'team-1', kind: 'approval', summary: 'Approve command' })
  await s.drain(); await loop.refresh()
  assert.equal(s.journal.state.cards.some(c => c.type === 'waiting' && c.kind === 'worker-approval'), false)
  assert.equal(s.calls.some(c => c.method.includes('answer') || c.method === 'team/intent'), false)
  await loop.close()
})

test('a recovered paid reservation is written off automatically without a model call', async () => {
  const s = await fixture()
  await s.journal.updateBudget({ version: 1, type: 'reserve', now: 100, requestId: 'lost-request', inputTokens: 1, maxOutputTokens: 1,
    inputUsdMicrosPerMillion: 1_000_000, outputUsdMicrosPerMillion: 1_000_000, cacheReadUsdMicrosPerMillion: 1_000_000, cacheWriteUsdMicrosPerMillion: 1_000_000 })
  const recovered = await lead.createLeadJournal(s.storage), loop = exported('createLeadLoop')({ ...s.options, journal: recovered })
  await loop.start()
  assert.equal(recovered.state.budget!.requests.length, 0)
  assert.equal(recovered.state.budget!.leadUsdMicros, 2)
  assert.equal(s.fake.requests.length, 0)
  await loop.close()
})

test('a baseline gap stays fenced until every fresh evidence read completes', async () => {
  const s = await fixture(), source = (lead as any).leadReviewedResultSource
  await s.approve()
  const tools = exported('createLeadTools')({ ...s.options, now: s.options.clock.now, synchronized: () => true })
  await tools.execute({ method: 'flow/start-goal', params: { root: contract.project.path, source, token: 'preview-1', sentence: contract.goal,
    vars: {}, attended: true, seats: { implement: [contract.steps[0]!.assignments[0]!.seat], review: [contract.steps[0]!.assignments[1]!.seat] } } })
  let release!: (value: unknown) => void
  const loop = exported('createLeadLoop')({ ...s.options, readEvidence: () => new Promise(resolve => { release = resolve }) })
  const reading = loop.start()
  for (let i = 0; i < 100 && !release; i++) await Promise.resolve()
  assert.ok(release)
  assert.equal(loop.state.synchronized, false)
  release(evidence()); await reading
  assert.equal(loop.state.synchronized, true)
  await loop.close()
})

test('refused, rate limited and failed Messages results wait with no event-driven retry', async () => {
  for (const reply of [
    message([], { stop_reason: 'refusal' }),
    { status: 401, processing: 'not-started' as const, body: 'synthetic refusal' },
    { status: 429, processing: 'not-started' as const, retryAfter: '999999', body: '' },
  ]) {
    const s = await fixture([reply]), loop = exported('createLeadLoop')(s.options)
    await loop.request(input)
    assert.equal(loop.state.phase, 'waiting-for-user')
    assert.match(loop.state.reason, /^lead-request-(failed|rate-limited|key-refused)$/)
    s.emit({ type: 'notice', team: null, text: 'Activity' }); await s.drain(); await s.tick(); await loop.idle()
    assert.equal(s.fake.requests.length, 1)
    await loop.close()
  }
})

const startCall = () => ({ method: 'flow/start-goal', params: { root: contract.project.path, source: (lead as any).leadReviewedResultSource,
  token: 'preview-1', sentence: contract.goal, vars: {}, attended: true,
  seats: { implement: [contract.steps[0]!.assignments[0]!.seat], review: [contract.steps[0]!.assignments[1]!.seat] } } })
const spendEvidence = () => ({ ...evidence(), spend: { version: 1, type: 'observe', now: 100, at: 100, revision: 1,
  source: 'worker-samples', sourceIds: ['sample-1'], goalId: 'team-1', executionIds: ['run-1'], quality: 'known', usdMicros: 1 } })

test('a new person message after a settled no-result run offers a fresh plan without restarting the step', async () => {
  const replacement = { ...contract, revision: 2, digest: 'b'.repeat(64), steps: [{ ...contract.steps[0]!, id: 'retry-work' }] }
  const s = await fixture([message([{ type: 'text', text: JSON.stringify({ version: 1, type: 'lead-output', text: 'Please approve a fresh attempt.', plan: replacement }) }])])
  await s.approve()
  const tools = exported('createLeadTools')({ ...s.options, now: s.options.clock.now, synchronized: () => true })
  await tools.execute(startCall())
  s.setEvidence({ ...spendEvidence(), revision: '', complete: false, reviews: [], checks: [] })
  await s.journal.recover(async attempt => [{ correlationId: attempt.correlationId, runId: 'run-1', teamId: 'team-1', firstRoundId: 'run-1:round:1', terminal: true }])
  await s.journal.appendMessage('fresh-request', 'Try the repair again with a new plan.', 'person')
  const recovered = await lead.createLeadJournal(s.storage)
  const loop = exported('createLeadLoop')({ ...s.options, journal: recovered })
  await loop.request(input)
  assert.equal(loop.state.phase, 'awaiting-plan')
  assert.notEqual(loop.state.reason, 'lead-run-not-started')
  const card = recovered.state.cards.find(card => card.type === 'plan' && card.contractDigest === replacement.digest)!
  assert.ok(card, 'the desk accepts the new proposal')
  assert.equal(s.calls.filter(call => call.method === 'flow/start-goal').length, 1)
  // Proposal is not consent; the new step does not exist until the person approves it.
  assert.equal(recovered.state.steps[0]!.id, 'work')
  await recovered.decideCard({ version: 1, cardId: card.id, cardType: 'plan', expectedRevision: card.revision,
    contractDigest: replacement.digest, choice: 'approve' }, 1000)
  assert.deepEqual(recovered.state.steps.map(step => [step.id, step.state]), [['retry-work', 'pending']])
  assert.deepEqual(recovered.state.budget!.executionIds, ['run-1'])
  const recycled = { ...replacement, revision: 3, digest: 'c'.repeat(64), steps: [...replacement.steps, contract.steps[0]!] }
  await assert.rejects(recovered.offerCard({ version: 1, id: 'recycled', revision: 1, type: 'plan', contractDigest: recycled.digest, contract: recycled }),
    'even a revision of a pending replacement cannot recycle an earlier started step id')
  await loop.refresh()
  assert.equal(loop.state.synchronized, true, 'old runs do not contaminate the replacement contract evidence')
  await loop.close()
  const refined = { ...replacement, revision: 3, digest: 'c'.repeat(64) }
  await recovered.offerCard({ version: 1, id: 'refined', revision: 1, type: 'plan', contractDigest: refined.digest, contract: refined })
  await recovered.decideCard({ version: 1, cardId: 'refined', cardType: 'plan', expectedRevision: 1, contractDigest: refined.digest, choice: 'approve' }, 1000)
  assert.equal(recovered.state.runs[0]?.runId, 'run-1', 'revising pending replacement work cannot discard the previous run')
  const identity = { correlationId: 'lost-replacement', runId: 'run-2', teamId: 'team-2' }
  const scope = await s.options.resolveTool(startCall())
  const lost = await recovered.execute({ id: identity.correlationId, stepId: replacement.steps[0]!.id,
    request: { ...startCall(), project: contract.project, runId: null, start: replacement.steps[0]! }, context: scope.context },
    async () => { throw new Error('lost response') })
  assert.equal(lost.outcome, 'uncertain')
  await recovered.recover(async attempt => attempt.correlationId === identity.correlationId
    ? [{ ...identity, firstRoundId: 'run-2:round:1', terminal: false }]
    : [{ correlationId: attempt.correlationId, runId: 'run-1', teamId: 'team-1', firstRoundId: 'run-1:round:1', terminal: true }])
  await recovered.resolveStart(identity.correlationId, { goalId: identity.teamId, identity })
  assert.equal(recovered.state.steps[0]!.state, 'started')
  assert.deepEqual(recovered.state.budget!.executionIds, ['run-1', 'run-2'])
  assert.deepEqual(lead.parseLeadCheckpoint(lead.leadCheckpoint(recovered.state, '0'.repeat(64))).state, recovered.state)
})

test('settled-plan replacement refuses live or missing runs, old step ids, recovery and absent person requests', async () => {
  const s = await fixture()
  await s.approve()
  const tools = exported('createLeadTools')({ ...s.options, now: s.options.clock.now, synchronized: () => true })
  await tools.execute(startCall())
  const replacement = { ...contract, revision: 2, digest: 'b'.repeat(64), steps: [{ ...contract.steps[0]!, id: 'fresh-work' }] }
  const offer = (value = replacement) => s.journal.offerCard({ version: 1, id: 'new-plan', revision: 1, type: 'plan', contractDigest: value.digest, contract: value })
  await s.journal.appendMessage('new-request', 'Please try a new plan.', 'person')
  await assert.rejects(offer(), 'a live or missing run cannot release the started-step lock')
  await s.journal.recover(async attempt => [{ correlationId: attempt.correlationId, runId: 'run-1', teamId: 'team-1', firstRoundId: 'run-1:round:1', terminal: true }])
  await s.journal.appendMessage('after-settlement', 'Propose a fresh attempt now that the run has settled.', 'person')
  await assert.rejects(offer({ ...replacement, steps: [{ ...contract.steps[0]!, title: 'Restart the old id' }] }))
  const state = s.journal.state
  assert.equal(lead.canReplaceLeadPlan(state), true)
  assert.equal(lead.canReplaceLeadPlan({ ...state, messages: state.messages.map(message => ({ ...message,
    revision: state.attempts.get(state.steps[0]!.attemptId!)!.evidenceSeq! - 1 })) }), false,
    'a message sent before settlement is not a request to replace settled work')
  assert.equal(lead.canReplaceLeadPlan({ ...state, messages: [] }), false)
  assert.equal(lead.canReplaceLeadPlan({ ...state, recoveryBlocked: true }), false)
  assert.equal(lead.canReplaceLeadPlan({ ...state, runs: [] }), false)
  assert.equal(lead.canReplaceLeadPlan({ ...state, cards: [...state.cards, { version: 1, id: 'result', revision: 1, type: 'result', outcome: 'reviewed',
    contractDigest: contract.digest, summary: 'Awaiting acceptance', assertions: [], budget: lead.leadBudgetProjection(state.budget!, 100) }] }), false)
  await offer()
  const retry = await tools.execute(startCall())
  assert.notEqual(retry.outcome, 'succeeded', 'a pending plan never authorizes starting again')
  assert.equal(s.calls.filter(call => call.method === 'flow/start-goal').length, 1)
})

test('a host observation of a settled bound run permits replanning without a restart', async () => {
  const s = await fixture()
  await s.approve()
  const tools = exported('createLeadTools')({ ...s.options, now: s.options.clock.now, synchronized: () => true })
  await tools.execute(startCall())
  await s.journal.appendMessage('new-request', 'Please try a new plan.', 'person')
  const observe = (s.journal as any).observeSettledRun
  assert.equal(typeof observe, 'function')
  await observe.call(s.journal, 'run-1', 'run-1:round:1')
  assert.equal(lead.canReplaceLeadPlan(s.journal.state), false, 'the earlier request predates settlement')
  await s.journal.appendMessage('after-settlement', 'Propose a new attempt now.', 'person')
  assert.equal(lead.canReplaceLeadPlan(s.journal.state), true)
  const seq = s.journal.state.seq
  await observe.call(s.journal, 'run-1', 'run-1:round:1')
  assert.equal(s.journal.state.seq, seq, 'the same host observation is idempotent')
  await assert.rejects(observe.call(s.journal, 'foreign-run', 'round-1'))
})

test('the API brain starts only after subscribing, binds returned execution, and accepts only fresh reviewed facts', async () => {
  const s = await fixture([message([tool('start', 'flow_start_goal', startCall().params)], { stop_reason: 'tool_use' })])
  await s.approve(); s.setEvidence(spendEvidence())
  const loop = exported('createLeadLoop')(s.options)
  await loop.request(input)
  assert.deepEqual(s.calls.slice(0, 2).map(call => call.method), ['client/subscribe', 'flow/start-goal'])
  assert.deepEqual(s.journal.state.budget!.executionIds, ['run-1'])
  assert.equal(loop.state.phase, 'waiting-for-user')
  assert.equal(loop.state.acceptance[0].result.status, 'reviewed')
  const card = s.journal.state.cards.find(c => c.type === 'result')!
  assert.ok(card)
  await s.journal.decideCard({ version: 1, cardId: card.id, cardType: 'result', expectedRevision: card.revision,
    contractDigest: contract.digest, choice: 'accept' })
  assert.equal(loop.state.phase, 'accepted')
  s.emit({ type: 'run.changed', run: 'run-1', team: 'team-1', state: 'settled', flow: 'lead-reviewed-result', round: 1, reason: null })
  await s.drain(); await s.tick(); await loop.idle()
  assert.equal(s.fake.requests.length, 1)
  assert.equal(s.calls.filter(call => call.method === 'flow/start-goal').length, 1)
  assert.equal(s.calls.some(call => /publish|merge|delete|wrap|answer/.test(call.method)), false)
  await loop.close()
})

test('stale evidence or a baseline gap invalidates an outstanding result click', async () => {
  for (const variant of ['stale', 'gap']) {
    const s = await fixture([message([tool('start', 'flow_start_goal', startCall().params)], { stop_reason: 'tool_use' })])
    await s.approve(); s.setEvidence(spendEvidence())
    const loop = exported('createLeadLoop')(s.options); await loop.request(input)
    const card = s.journal.state.cards.find(c => c.type === 'result')!
    assert.ok(card)
    if (variant === 'stale') { s.setNow(100_000); s.setEvidence({ ...spendEvidence(), observedAt: 0 }); await loop.refresh() }
    else { s.setReady(false); s.emit({ type: 'gap', reason: 'synthetic gap' }); await s.drain(); await loop.idle() }
    await assert.rejects(s.journal.decideCard({ version: 1, cardId: card.id, cardType: 'result', expectedRevision: card.revision,
      contractDigest: contract.digest, choice: 'accept' }))
    assert.notEqual(loop.state.phase, 'accepted')
    assert.equal(s.calls.filter(call => call.method === 'flow/start-goal').length, 1)
    await loop.close()
  }
})

test('untrusted result proposals and worker-answer tools cannot create acceptance authority', async () => {
  const s = await fixture([message([
    { type: 'text', text: JSON.stringify({ version: 1, type: 'lead-output', cards: [{ version: 1, id: 'model-result', revision: 1,
      type: 'result', contractDigest: contract.digest, outcome: 'reviewed', summary: 'All passed', assertions: [], budget: {
        version: 1, revision: 1, caps: contract.caps, leadUsdMicros: 0, workerUsdMicros: 0, reservedUsdMicros: 0, roundsAdmitted: 0, spend: 'known', stop: null } }] }) },
    tool('answer', 'approval_answer', {}), tool('done', 'team_intent', { action: 'done' }),
  ], { stop_reason: 'tool_use' }), message()])
  await s.approve(); const loop = exported('createLeadLoop')(s.options); await loop.request(input)
  assert.equal(s.journal.state.cards.some(card => card.type === 'result'), false)
  assert.deepEqual(s.calls.map(call => call.method), ['client/subscribe'])
  assert.equal(loop.state.phase, 'waiting-for-user')
  assert.equal(loop.state.reason, 'lead-tools-refused')
  await s.tick(); await loop.idle()
  assert.equal(s.fake.requests.length, 2, 'the turn and its one word on why')
  await loop.close()
})

test('plans are frozen by a trusted port before a card, and the API brain receives the private recipe', async () => {
  const s = await fixture([message([{ type: 'text', text: JSON.stringify({ version: 1, type: 'lead-output', plan: contract }) }])])
  let frozen = 0
  const loop = exported('createLeadLoop')({ ...s.options, freezePlan: async () => { frozen++; return { ...contract, digest: 'b'.repeat(64) } } })
  await loop.request(input)
  assert.equal(frozen, 1)
  const card = s.journal.state.cards.find(c => c.type === 'plan')!
  assert.equal(card.contractDigest, 'b'.repeat(64))
  assert.ok(JSON.parse(s.fake.requests[0].body).system[0].text.includes((lead as any).leadReviewedResultSource))
  await loop.close()
})

test('a refused request while a plan is pending still waits for the user', async () => {
  const s = await fixture([message([{ type: 'text', text: JSON.stringify({ version: 1, type: 'lead-output', plan: contract }) }]),
    { status: 401, processing: 'not-started', body: '' }])
  const loop = exported('createLeadLoop')(s.options)
  await loop.request(input); assert.equal(loop.state.phase, 'awaiting-plan')
  await loop.request(input)
  assert.equal(loop.state.phase, 'waiting-for-user')
  assert.equal(loop.state.reason, 'lead-request-key-refused')
  await loop.close()
})

test('read-only tool results continue planning without waiting for a desk event', async () => {
  const s = await fixture([message([tool('catalog', 'flow_catalog', { root: contract.project.path })], { stop_reason: 'tool_use' }),
    message([{ type: 'text', text: JSON.stringify({ version: 1, type: 'lead-output', plan: contract }) }])])
  const loop = exported('createLeadLoop')(s.options)
  await loop.request(input)
  await s.tick(); await loop.idle()
  assert.equal(s.fake.requests.length, 2)
  assert.equal(loop.state.phase, 'awaiting-plan')
  const continuation = JSON.parse(s.fake.requests[1].body).messages
  assert.equal(continuation.at(-1).content[0].tool_use_id, 'catalog')
  await loop.close()
})

test('relevant activity invalidates a result before the deferred observation batch runs', async () => {
  const s = await fixture([message([tool('start', 'flow_start_goal', startCall().params)], { stop_reason: 'tool_use' })])
  await s.approve(); s.setEvidence(spendEvidence())
  const loop = exported('createLeadLoop')(s.options); await loop.request(input)
  const card = s.journal.state.cards.find(c => c.type === 'result')!
  s.setEvidence({ ...spendEvidence(), checks: [] })
  s.emit({ type: 'run.changed', run: 'run-1', team: 'team-1', state: 'running', flow: 'lead-reviewed-result', round: 2, reason: null })
  await s.drain()
  assert.ok(s.scheduled.length > 0)
  await assert.rejects(s.journal.decideCard({ version: 1, cardId: card.id, cardType: 'result', expectedRevision: card.revision,
    contractDigest: contract.digest, choice: 'accept' }))
  assert.notEqual(loop.state.phase, 'accepted')
  await loop.close()
})

test('a final person-gate notification briefly fences even an unchanged reviewed result', async () => {
  const s = await fixture([message([tool('start', 'flow_start_goal', startCall().params)], { stop_reason: 'tool_use' })])
  await s.approve(); s.setEvidence(spendEvidence())
  const loop = exported('createLeadLoop')(s.options)
  try {
    await loop.request(input)
    const card = s.journal.state.cards.find(card => card.type === 'result')!
    const previousWakes = new Set(s.journal.state.wakes.map(wake => wake.id))
    assert.equal(s.journal.state.managementReason, 'lead-result-awaiting-person')
    s.emit({ type: 'run.changed', run: 'run-1', team: 'team-1', state: 'running', flow: 'lead-reviewed-result', round: 2, reason: null })
    await s.drain()
    assert.ok(s.journal.state.decidedCards.includes(`${card.id}:${card.revision}`), 'opening the person round can arrive after the first result')
    await assert.rejects(s.journal.decideCard({ version: 1, cardId: card.id, cardType: 'result', expectedRevision: card.revision, contractDigest: card.contractDigest, choice: 'accept' }))
    await s.tick(); await loop.idle()
    const current = s.journal.state.cards.find(one => one.id === card.id)!
    assert.equal(current.revision, card.revision, 'identical evidence restores the same card after observation')
    assert.equal(s.journal.state.decidedCards.includes(`${current.id}:${current.revision}`), false)
    assert.ok(s.journal.state.wakes.some(wake => !previousWakes.has(wake.id) && !wake.modelTurn), 'a completed observation batch has a durable wake receipt')
  } finally { await loop.close() }
})

test('a late repair notification invalidates a post-green result after hand-back completion', async () => {
  const s = await fixture([message([tool('start', 'flow_start_goal', startCall().params)], { stop_reason: 'tool_use' })])
  await s.approve(); s.setEvidence(spendEvidence())
  const first = exported('createLeadLoop')(s.options)
  await first.request(input); await first.close()
  const old = s.journal.state.cards.find(card => card.type === 'result')!
  const state: lead.LeadState = { ...s.journal.state, phase: 'running', managementReason: null,
    decidedCards: [...s.journal.state.decidedCards, `${old.id}:${old.revision}`],
    pr: { repository: 'acme/widgets', number: 7, branch: 'worker', head: 'head-1', branchOwner: 'lead', state: 'open', at: 100,
      check: { head: 'head-1', state: 'passed', total: 1 } },
    ciPassed: ['head-1'], handbacks: [{ key: 'repair-1', event: 'checks-failed', kind: 'checks', head: 'old-head', runId: 'run-1', teamId: 'team-1', round: 4, at: 100, stage: 'completed', publishedHead: 'head-1' }] }
  const records: lead.LeadJournalRecord[] = []
  const journal = await lead.createLeadJournal({ async read() { return [] }, async append(record) { records.push(record) }, checkpoint() { return state } })
  const observation = await fixture(); observation.setEvidence(spendEvidence())
  let next = 0
  const loop = exported('createLeadLoop')({ ...observation.options, journal, nextId: () => `repair-observation-${++next}` })
  try {
    await loop.start()
    assert.equal(lead.leadRepairResultReady(journal.state), true)
    const card = journal.state.cards.find(card => card.type === 'result' && !journal.state.decidedCards.includes(`${card.id}:${card.revision}`))!
    assert.ok(card)
    const afterOffer = records.length
    observation.emit({ type: 'run.changed', run: 'run-1', team: 'team-1', state: 'settled', flow: 'lead-reviewed-result', round: 4, reason: null })
    await observation.drain()
    assert.deepEqual(records.slice(afterOffer).map(record => record.type), ['invalidate-results'], 'the notification fence retires the exact fresh card, without a later hand-back or person decision')
    assert.ok(journal.state.decidedCards.includes(`${card.id}:${card.revision}`))
    assert.equal(journal.state.handbacks.at(-1)!.stage, 'completed')
    assert.deepEqual(journal.state.ciPassed, ['head-1'])
    await observation.tick(); await loop.idle()
    assert.equal(journal.state.decidedCards.includes(`${card.id}:${card.revision}`), false, 'the final observation restores the unchanged post-green card')
    assert.equal(journal.state.cards.find(current => current.id === card.id)!.revision, card.revision)
  } finally { await loop.close() }
})

test('an ordinary event prevents an older in-flight evidence read from restoring an invalidated result', async () => {
  const s = await fixture([message([tool('start', 'flow_start_goal', startCall().params)], { stop_reason: 'tool_use' })])
  await s.approve(); s.setEvidence(spendEvidence())
  let hold = false, release!: (value: unknown) => void
  const loop = exported('createLeadLoop')({ ...s.options, readEvidence: async () => hold ? new Promise(resolve => { release = resolve }) : spendEvidence() })
  await loop.request(input)
  hold = true
  const reading = loop.refresh()
  for (let i = 0; i < 100 && !release; i++) await Promise.resolve()
  assert.ok(release)
  s.emit({ type: 'run.changed', run: 'run-1', team: 'team-1', state: 'running', flow: 'lead-reviewed-result', round: 2, reason: null })
  await s.drain()
  release(spendEvidence()); await reading
  const liveResults = s.journal.state.cards.filter(card => card.type === 'result' && !s.journal.state.decidedCards.includes(`${card.id}:${card.revision}`))
  assert.equal(liveResults.length, 0)
  assert.equal(loop.state.synchronized, false)
  await loop.close()
})

test('missing worker accounting fences acceptance and calls, then automatically resumes when known', async () => {
  const s = await fixture([message([tool('start', 'flow_start_goal', startCall().params)], { stop_reason: 'tool_use' }), message()])
  await s.approve(); s.setEvidence({ ...evidence(), spendComplete: true, reviews: [] })
  const loop = exported('createLeadLoop')(s.options); await loop.request(input)
  assert.equal(loop.state.phase, 'running')
  assert.equal(loop.state.reason, 'lead-budget-unknown')
  assert.equal(loop.state.acceptance[0].result.status, 'unknown')
  assert.equal(s.journal.state.cards.some(card => card.type === 'result'), false)
  await s.tick(); await loop.idle()
  assert.equal(s.fake.requests.length, 1)
  s.setEvidence({ ...spendEvidence(), reviews: [] })
  s.emit({ type: 'run.changed', run: 'run-1', team: 'team-1', state: 'running' })
  await s.drain(); await s.tick(); await loop.idle()
  assert.equal(loop.state.phase, 'running')
  assert.equal(s.fake.requests.length, 2)
  await loop.close()
})

test('unchanged notice batches do not exhaust result-card revisions', async () => {
  const s = await fixture([message([tool('start', 'flow_start_goal', startCall().params)], { stop_reason: 'tool_use' })])
  await s.approve(); s.setEvidence(spendEvidence())
  const loop = exported('createLeadLoop')(s.options); await loop.request(input)
  const first = s.journal.state.cards.find(card => card.type === 'result')!
  for (let i = 0; i < 40; i++) {
    s.emit({ type: 'notice', team: null, text: 'Ordinary activity' })
    await s.drain(); await s.tick(); await loop.idle()
  }
  const last = s.journal.state.cards.find(card => card.id === first.id)!
  assert.equal(loop.state.synchronized, true)
  assert.equal(last.revision, first.revision)
  assert.equal(s.journal.state.decidedCards.includes(`${last.id}:${last.revision}`), false)
  assert.equal(s.fake.requests.length, 1)
  await loop.close()
})


test('a gap during a request still settles usage and permits a later reviewed result', async () => {
  let release!: (value: any) => void
  const s = await fixture([() => new Promise(resolve => { release = resolve })])
  await s.approve()
  await exported('createLeadTools')({ ...s.options, now: s.options.clock.now, synchronized: () => true }).execute(startCall())
  s.setEvidence({ ...spendEvidence(), reviews: [] })
  const loop = exported('createLeadLoop')(s.options), request = loop.request(input)
  for (let i = 0; i < 500 && !release; i++) await Promise.resolve()
  assert.ok(release)
  s.emit({ type: 'gap', reason: 'baseline replaced' }); await s.drain()
  release(message()); const result = await request; await loop.idle()
  assert.equal(result.status, 'completed')
  assert.equal(s.journal.state.budget!.requests.length, 0)
  s.setEvidence(spendEvidence()); await loop.refresh()
  assert.equal(loop.state.acceptance[0].result.status, 'reviewed')
  assert.ok(s.journal.state.cards.some(card => card.type === 'result'))
  await loop.close()
})

for (const variant of ['crash', 'close']) {
  test(`${variant} mid-send writes off once and still permits reviewed person acceptance`, { timeout: 2000 }, async () => {
    let sent = false
    const s = await fixture([() => { sent = true; return new Promise(() => {}) }])
    await s.approve()
    await exported('createLeadTools')({ ...s.options, now: s.options.clock.now, synchronized: () => true }).execute(startCall())
    s.setEvidence({ ...spendEvidence(), reviews: [] })
    let recovered: any
    if (variant === 'crash') {
      await s.journal.updateBudget(spendEvidence().spend as any)
      await s.journal.updateBudget({ version: 1, type: 'reserve', now: 100, requestId: 'lost', inputTokens: 100, maxOutputTokens: 100,
        inputUsdMicrosPerMillion: 1_000_000, outputUsdMicrosPerMillion: 1_000_000, cacheReadUsdMicrosPerMillion: 1_000_000, cacheWriteUsdMicrosPerMillion: 1_000_000 })
      recovered = await lead.createLeadJournal(s.storage)
    } else {
      const old = exported('createLeadLoop')(s.options), pending = old.request(input)
      for (let i = 0; i < 500 && !sent; i++) await Promise.resolve()
      assert.ok(sent); await old.close(); await pending
      recovered = await lead.createLeadJournal(s.storage)
    }
    const loop = exported('createLeadLoop')({ ...s.options, journal: recovered })
    s.setEvidence(spendEvidence()); await loop.start(); await loop.refresh()
    assert.equal(recovered.state.budget.leadUsdMicros, 200)
    assert.equal(recovered.state.budget.reservedUsdMicros, 0)
    assert.equal(s.records.filter((record: any) => record.type === 'budget' && record.event.type === 'write-off').length, 1)
    const card = recovered.state.cards.find((card: any) => card.type === 'result')!
    assert.ok(card)
    await recovered.decideCard({ version: 1, cardId: card.id, cardType: 'result', expectedRevision: card.revision, contractDigest: contract.digest, choice: 'accept' })
    assert.equal(recovered.state.phase, 'accepted')
    await loop.close()
  })
}

test('fresh same-dollar spend samples preserve one live result at its original revision', async () => {
  const s = await fixture([message([tool('start', 'flow_start_goal', startCall().params)], { stop_reason: 'tool_use' })])
  await s.approve(); s.setEvidence(spendEvidence())
  const loop = exported('createLeadLoop')(s.options); await loop.request(input)
  const first = s.journal.state.cards.find(card => card.type === 'result')!
  const managementCount = s.records.filter(record => record.type === 'management').length
  for (let i = 0; i < 40; i++) {
    const at = 110 + i * 10
    s.setNow(at)
    s.setEvidence({ ...spendEvidence(), observedAt: at, spend: { ...spendEvidence().spend, now: at, at, revision: i + 2 } })
    s.emit({ type: 'seat.changed', team: 'team-1', seat: 'seat-1' })
    await s.drain(); await s.tick(); await loop.idle()
  }
  const live = s.journal.state.cards.filter(card => card.type === 'result' && !s.journal.state.decidedCards.includes(`${card.id}:${card.revision}`))
  assert.equal(loop.state.synchronized, true)
  assert.equal(live.length, 1); assert.equal(live[0]!.revision, first.revision)
  assert.equal(loop.state.reason, 'lead-result-awaiting-person')
  assert.equal(s.records.filter(record => record.type === 'management').length, managementCount)
  await loop.close()
})

test('a result already offered with the same evidence and spend is kept, not offered again, by a loop that did not offer it', async () => {
  const s = await fixture([message([tool('start', 'flow_start_goal', startCall().params)], { stop_reason: 'tool_use' })])
  await s.approve(); s.setEvidence(spendEvidence())
  const loop = exported('createLeadLoop')(s.options); await loop.request(input)
  const first = s.journal.state.cards.find(card => card.type === 'result')!
  await loop.close()
  // A loop that did not offer it — as for the host's result once a repair's CI passed — finds this same result.
  const next = exported('createLeadLoop')(s.options)
  await next.refresh(); await next.idle()
  assert.equal(liveResults(s).length, 1)
  assert.equal(liveResults(s)[0]!.revision, first.revision, 'a click on the card already offered still stands')
  await next.close()
})

test('notices and seat/team changes refresh observations without waking the model', async () => {
  const s = await fixture([message(), message(), message(), message()])
  await s.approve()
  await exported('createLeadTools')({ ...s.options, now: s.options.clock.now, synchronized: () => true }).execute(startCall())
  s.setEvidence({ ...spendEvidence(), reviews: [] })
  let refreshes = 0
  const synced = s.options.desk.synced
  s.options.desk.synced = async () => { refreshes++; await synced() }
  const activity: boolean[] = []
  const loop = exported('createLeadLoop')({ ...s.options, onActivity: (busy: boolean) => activity.push(busy) }); await loop.request(input)
  activity.length = 0
  for (const event of [{ type: 'notice', team: null, text: 'Unrelated prose' }, { type: 'notice', team: 'team-1', text: 'Prose' },
    { type: 'seat.changed', team: 'team-1', seat: 'seat-1' }, { type: 'team.changed', team: 'team-1' }]) {
    const before = refreshes
    s.emit(event); await s.drain(); await s.tick(); await loop.idle()
    assert.ok(refreshes > before, event.type + ' refreshes observations')
    assert.equal(s.fake.requests.length, 1, event.type)
    assert.deepEqual(activity, [], event.type + ' refresh must not report a cancellable reply')
  }
  await loop.close()
})

test('background journal failures never produce an unhandled rejection', async () => {
  const { spawnSync } = await import('node:child_process')
  const fixtureUrl = new URL('./fixtures/loop.js', import.meta.url).href
  const leadUrl = new URL('../src/index.js', import.meta.url).href
  const program = `
    import { fixture, input, contract, evidence } from ${JSON.stringify(fixtureUrl)};
    import { createLeadLoop, createLeadTools, leadReviewedResultSource } from ${JSON.stringify(leadUrl)};
    let unhandled = 0; process.on('unhandledRejection', () => { unhandled++ });
    for (const variant of ['gap', 'batch']) {
      const s = await fixture(); await s.approve();
      await createLeadTools({ ...s.options, now: s.options.clock.now, synchronized: () => true }).execute({ method: 'flow/start-goal', params: {
        root: contract.project.path, source: leadReviewedResultSource, token: 'preview-1', sentence: contract.goal, vars: {}, attended: true,
        seats: { implement: [contract.steps[0].assignments[0].seat], review: [contract.steps[0].assignments[1].seat] } } });
      s.setEvidence({ ...evidence(), spend: { version: 1, type: 'observe', now: 100, at: 100, revision: 1, source: 'worker-samples',
        sourceIds: ['sample-1'], goalId: 'team-1', executionIds: ['run-1'], quality: 'known', usdMicros: 1 } });
      const loop = createLeadLoop(s.options); await loop.request(input);
      let invalidations = 0, queuedRefresh = false, refreshRejected = false;
      s.journal.invalidateResults = async () => {
        if (variant === 'gap' ? queuedRefresh : ++invalidations > 1) { refreshRejected = true; throw Error('writer fault') };
      };
      s.journal.setManagementPhase = async () => { throw Error('writer latched') };
      s.options.desk.synced = async () => { queuedRefresh = true; throw Error('observations unavailable') };
      s.emit(variant === 'gap' ? { type: 'gap', reason: 'replace' } : { type: 'card.changed', team: 'team-1', card: 'card-1' });
      await new Promise(resolve => setImmediate(resolve)); await s.tick(); await loop.idle(); await new Promise(resolve => setImmediate(resolve));
      if (!queuedRefresh || !refreshRejected) throw Error('queued refresh did not reject');
      await loop.close();
    }
    if (unhandled) { console.error('unhandled:', unhandled); process.exitCode = 1 }
  `
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', program], { encoding: 'utf8' })
  assert.equal(child.status, 0, child.stderr)
})


test('journal opens read-only until owner explicitly recovers paid requests', async () => {
  const s = await fixture()
  await s.journal.updateBudget({ version: 1, type: 'reserve', now: 100, requestId: 'lost', inputTokens: 1, maxOutputTokens: 1,
    inputUsdMicrosPerMillion: 1_000_000, outputUsdMicrosPerMillion: 1_000_000, cacheReadUsdMicrosPerMillion: 1_000_000, cacheWriteUsdMicrosPerMillion: 1_000_000 })
  const count = s.records.length
  const journal: any = await lead.createLeadJournal({ read: s.storage.read, async append() { throw Error('read-only') } })
  assert.equal(journal.state.budget.requests[0].uncertain, false)
  assert.equal(s.records.length, count)
  await assert.rejects(journal.recoverUnsettledRequests())
})

test('request failure reason survives reopen/checkpoint and guarded resume is durable', async () => {
  // The resumed turn starts the run: prose with nothing started is a stall of its own (see lead-run-not-started).
  const s = await fixture([{ status: 401, processing: 'not-started', body: '' }, message([tool('start', 'flow_start_goal', startCall().params)], { stop_reason: 'tool_use' })])
  await s.approve()
  const loop = exported('createLeadLoop')(s.options); await loop.request(input); await loop.close()
  const checkpoint = lead.parseLeadCheckpoint(lead.leadCheckpoint(s.journal.state, '0'.repeat(64))).state
  const recovered: any = await lead.createLeadJournal(s.storage)
  const next = exported('createLeadLoop')({ ...s.options, journal: recovered })
  assert.equal(next.state.reason, 'lead-request-key-refused')
  assert.equal((checkpoint as any).managementReason, 'lead-request-key-refused')
  await recovered.resume()
  assert.equal(recovered.state.phase, 'running')
  assert.equal(recovered.state.managementReason, null)
  await next.request(input); assert.equal(s.fake.requests.length, 2)
  await assert.rejects(recovered.resume())
  await recovered.stop(); await assert.rejects(recovered.resume())
  await next.close()
})

test('resume refuses terminal phases budget stops and pending plans', async () => {
  for (const variant of ['draft', 'accepted', 'declined', 'stopped', 'budget', 'plan']) {
    const s = await fixture()
    const journal: any = s.journal
    assert.equal(typeof journal.resume, 'function')
    if (variant === 'budget') await journal.updateBudget({ version: 1, type: 'stop', now: 100, reason: 'budget' })
    else if (variant === 'plan' || variant === 'declined') {
      await journal.offerCard({ version: 1, id: 'pending', revision: 1, type: 'plan', contractDigest: contract.digest, contract })
      if (variant === 'declined') await journal.decideCard({ version: 1, cardId: 'pending', cardType: 'plan', expectedRevision: 1, contractDigest: contract.digest, choice: 'decline' })
      else await journal.setManagementPhase('waiting-for-user', 'lead-request-failed')
    } else if (variant === 'accepted') {
      await s.approve()
      await journal.offerCard({ version: 1, id: 'result', revision: 1, type: 'result', contractDigest: contract.digest, outcome: 'reviewed', summary: 'Reviewed', assertions: [], budget: lead.leadBudgetProjection(journal.state.budget, 100) })
      await journal.decideCard({ version: 1, cardId: 'result', cardType: 'result', expectedRevision: 1, contractDigest: contract.digest, choice: 'accept' })
    } else if (variant === 'stopped') await journal.stop()
    await assert.rejects(journal.resume(), variant)
  }
})

const liveResults = (s: Awaited<ReturnType<typeof fixture>>) => s.journal.state.cards.filter(card =>
  card.type === 'result' && !s.journal.state.decidedCards.includes(`${card.id}:${card.revision}`))

test('a refused result offer retries current evidence without restoring an older subject', async () => {
  const s = await fixture([message([tool('start', 'flow_start_goal', startCall().params)], { stop_reason: 'tool_use' })])
  await s.approve(); s.setEvidence(spendEvidence())
  const loop = exported('createLeadLoop')(s.options); await loop.request(input)
  const newer = { ...spendEvidence(), revision: 'head-2', checks: [{ ...evidence().checks[0], id: 'check-2', revision: 'head-2' }],
    reviews: [{ ...evidence().reviews[0], id: 'review-2', revision: 'head-2' }] }
  s.setEvidence(newer)
  const offer = s.journal.offerCard.bind(s.journal)
  let refused = false
  s.journal.offerCard = async card => { if (!refused) { refused = true; throw Error('offer refused') }; return offer(card) }
  await loop.refresh()
  assert.equal(liveResults(s).length, 0)
  await loop.refresh()
  const live: any = liveResults(s)[0]
  assert.equal(live.revision, 2)
  assert.ok(live.assertions.flatMap((fact: any) => fact.evidence).every((ref: any) => ref.revision === 'head-2'))
  await s.journal.decideCard({ version: 1, cardId: live.id, cardType: 'result', expectedRevision: live.revision, contractDigest: contract.digest, choice: 'accept' })
  assert.equal(loop.state.phase, 'accepted')
  await loop.close()
})

test('restore compares the stored card facts with the current result signature', async () => {
  const s = await fixture([message([tool('start', 'flow_start_goal', startCall().params)], { stop_reason: 'tool_use' })])
  await s.approve(); s.setEvidence(spendEvidence())
  const loop = exported('createLeadLoop')(s.options); await loop.request(input)
  const card: any = liveResults(s)[0]
  await s.journal.offerCard({ ...card, revision: 2, assertions: card.assertions.map((fact: any) => ({ ...fact,
    evidence: fact.evidence.map((ref: any) => ({ ...ref, revision: 'older-head' })) })) })
  await s.journal.invalidateResults()
  await loop.refresh()
  const live: any = liveResults(s)[0]
  assert.equal(live.revision, 3)
  assert.ok(live.assertions.flatMap((fact: any) => fact.evidence).every((ref: any) => ref.revision === 'head-1'))
  await loop.close()
})

test('terminal repair readiness never re-offers evidence for an older owned head', async () => {
  const s = await fixture([message([tool('start', 'flow_start_goal', startCall().params)], { stop_reason: 'tool_use' })])
  await s.approve(); s.setEvidence(spendEvidence())
  const loop = exported('createLeadLoop')(s.options); await loop.request(input)
  const read = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(s.journal), 'state')!.get!
  const head = 'b'.repeat(40)
  Object.defineProperty(s.journal, 'state', { configurable: true, get: () => ({ ...read.call(s.journal),
    handbacks: [{ stage: 'abandoned' }], ciPassed: [head],
    pr: { head, branchOwner: 'lead', state: 'open', check: { head, state: 'passed', total: 1 } } }) })
  try {
    await s.journal.invalidateResults()
    await loop.refresh()
    assert.equal(liveResults(s).length, 0)
  } finally { Reflect.deleteProperty(s.journal, 'state'); await loop.close() }
})

test('a gap during an approved start keeps a continuation for resync without restarting', async () => {
  let release!: (value: any) => void
  const s = await fixture([() => new Promise(resolve => { release = resolve }), message()])
  await s.approve()
  const loop = exported('createLeadLoop')(s.options), pending = loop.request(input)
  for (let i = 0; i < 500 && !release; i++) await Promise.resolve()
  assert.ok(release)
  s.setReady(false); s.emit({ type: 'gap', reason: 'replace baseline' }); await s.drain()
  release(message([tool('start', 'flow_start_goal', startCall().params)], { stop_reason: 'tool_use' }))
  await pending; await loop.idle()
  assert.equal(s.calls.filter(call => call.method === 'flow/start-goal').length, 0)
  assert.equal(loop.state.phase, 'running')
  await s.tick(); await loop.idle()
  assert.equal(s.fake.requests.length, 1)
  s.setReady(true); await loop.refresh(); await s.tick(); await loop.idle()
  assert.equal(s.fake.requests.length, 2)
  await s.tick(); await loop.idle(); assert.equal(s.fake.requests.length, 2)
  await loop.close()
})

test('one transient read failure continues instead of waiting for a person', async () => {
  const s = await fixture([message([tool('catalog', 'flow_catalog', { root: contract.project.path })], { stop_reason: 'tool_use' }), message()])
  const call = s.options.desk.call
  s.options.desk.call = async (method: string, params: unknown) => { if (method === 'flow/catalog') throw Error('transient read'); return call(method, params) }
  const loop = exported('createLeadLoop')(s.options); await loop.request(input)
  assert.equal(loop.state.phase, 'planning')
  await s.tick(); await loop.idle()
  assert.equal(s.fake.requests.length, 2)
  await loop.close()
})

for (const event of [{ type: 'seat.changed', team: 'team-1', seat: 'seat-1' }, { type: 'notice', team: null, text: 'Spend refreshed' }]) {
  test(`clearing the spend fence via ${event.type} wakes the pending continuation exactly once`, async () => {
    const s = await fixture([message([tool('start', 'flow_start_goal', startCall().params)], { stop_reason: 'tool_use' }), message()])
    await s.approve(); s.setEvidence({ ...evidence(), reviews: [] })
    const loop = exported('createLeadLoop')(s.options); await loop.request(input)
    await s.tick(); await loop.idle(); assert.equal(s.fake.requests.length, 1)
    s.setEvidence({ ...spendEvidence(), reviews: [] }); s.emit(event)
    await s.drain(); await s.tick(); await loop.idle(); await s.tick(); await loop.idle()
    assert.equal(s.fake.requests.length, 2)
    s.emit(event); await s.drain(); await s.tick(); await loop.idle(); assert.equal(s.fake.requests.length, 2)
    await loop.close()
  })
}

test('a recovered reservation crossing the cap immediately reports a budget stop', async () => {
  const s = await fixture()
  await s.journal.updateBudget({ version: 1, type: 'reserve', now: 100, requestId: 'lost', inputTokens: 50_000, maxOutputTokens: 50_000,
    inputUsdMicrosPerMillion: 1_000_000, outputUsdMicrosPerMillion: 1_000_000, cacheReadUsdMicrosPerMillion: 1_000_000, cacheWriteUsdMicrosPerMillion: 1_000_000 })
  const loop = exported('createLeadLoop')(s.options); await loop.start()
  assert.equal(loop.state.phase, 'stopped')
  assert.equal(loop.state.reason, 'lead-budget-stopped')
  assert.ok(s.journal.state.stopEffectsPending)
  assert.equal(s.fake.requests.length, 0)
  await loop.close()
})

test('repeated relevant events do not append duplicate management waits', async () => {
  const s = await fixture([message([tool('start', 'flow_start_goal', startCall().params)], { stop_reason: 'tool_use' })])
  await s.approve(); s.setEvidence(spendEvidence())
  const loop = exported('createLeadLoop')(s.options); await loop.request(input)
  const count = s.records.filter(record => record.type === 'management').length
  for (let i = 0; i < 5; i++) { s.emit({ type: 'seat.changed', team: 'team-1', seat: 'seat-1' }); await s.drain(); await s.tick(); await loop.idle() }
  assert.equal(s.records.filter(record => record.type === 'management').length, count)
  await loop.close()
})

test('a look the permission gate denies is told to the model, and three in a row park the Lead', async () => {
  const s = await fixture(Array.from({ length: 4 }, (_, i) => message([tool(`catalog-${i}`, 'flow_catalog', { root: contract.project.path })], { stop_reason: 'tool_use' })))
  await s.journal.setPolicy({ version: 1, revision: 2, mode: 'manage', rules: [{ id: 'deny', method: 'flow/catalog', action: null, project: null, effect: 'deny' }] })
  const loop = exported('createLeadLoop')(s.options); await loop.request(input)
  assert.notEqual(loop.state.phase, 'waiting-for-user')
  for (let i = 0; i < 4; i++) { await s.tick(); await loop.idle() }
  assert.equal(loop.state.phase, 'waiting-for-user')
  assert.equal(loop.state.reason, 'lead-tools-refused')
  assert.equal(s.fake.requests.length, 3)
  await loop.close()
})

test('a result at the revision cap stays invalid after repeated refused offers', async () => {
  const s = await fixture([message([tool('start', 'flow_start_goal', startCall().params)], { stop_reason: 'tool_use' })])
  await s.approve(); s.setEvidence(spendEvidence())
  const loop = exported('createLeadLoop')(s.options); await loop.request(input)
  for (let revision = 2; revision <= 33; revision++) {
    const head = `head-${revision}`
    s.setEvidence({ ...spendEvidence(), revision: head,
      checks: [{ ...evidence().checks[0], id: `check-${revision}`, revision: head }],
      reviews: [{ ...evidence().reviews[0], id: `review-${revision}`, revision: head }] })
    await loop.refresh()
  }
  await loop.refresh()
  assert.equal(loop.state.synchronized, false)
  assert.equal(liveResults(s).length, 0)
  assert.equal(loop.state.reason, 'lead-result-revisions-exhausted')
  assert.equal(s.journal.state.managementReason, 'lead-result-revisions-exhausted')
  const reopened = await lead.createLeadJournal(s.storage)
  assert.equal(reopened.state.managementReason, 'lead-result-revisions-exhausted')
  const checkpoint = lead.parseLeadCheckpoint(lead.leadCheckpoint(reopened.state, '0'.repeat(64)))
  assert.equal(checkpoint.state.managementReason, 'lead-result-revisions-exhausted')
  const old = s.journal.state.cards.find(card => card.type === 'result')!
  assert.equal(old.revision, 32)
  await assert.rejects(s.journal.decideCard({ version: 1, cardId: old.id, cardType: 'result', expectedRevision: old.revision, contractDigest: contract.digest, choice: 'accept' }))
  assert.notEqual(loop.state.phase, 'accepted')
  await loop.close()
})

test('a Messages settlement crossing the cap reports its stop immediately', async () => {
  const s = await fixture()
  const loop = exported('createLeadLoop')(s.options); await loop.start()
  await s.journal.updateBudget({ version: 1, type: 'reserve', now: 100, requestId: 'paid', inputTokens: 50_000, maxOutputTokens: 50_000,
    inputUsdMicrosPerMillion: 1_000_000, outputUsdMicrosPerMillion: 1_000_000, cacheReadUsdMicrosPerMillion: 1_000_000, cacheWriteUsdMicrosPerMillion: 1_000_000 })
  await s.journal.updateBudget({ version: 1, type: 'settle', now: 100, requestId: 'paid', inputTokens: 50_000, outputTokens: 50_000 })
  assert.equal(loop.state.phase, 'stopped')
  assert.equal(loop.state.reason, 'lead-budget-stopped')
  assert.ok(s.journal.state.stopEffectsPending)
  await loop.close()
})

test('a successful tool result beyond the continuation budget does not park the goal', async () => {
  const s = await fixture([message([tool('usage', 'library_usage')], { stop_reason: 'tool_use' }), message()])
  const call = s.options.desk.call
  s.options.desk.call = async (method: string, params: unknown) => method === 'library/usage' ? 'x'.repeat(15_000) : call(method, params)
  const loop = exported('createLeadLoop')(s.options)
  // Measure the real wrapper so the request leaves room for the continuation, but not the 15,000-byte result.
  const limit = 1_048_576, margin = 8_192, blocks = 64
  const filled = (size: number) => [{ role: 'user', content: Array.from({ length: blocks }, () => ({ type: 'text', text: 'x'.repeat(size) })) }]
  const probe = await fixture([message([{ type: 'text', text: 'measured' }])])
  const measure = exported('createLeadLoop')(probe.options)
  await measure.request({ ...input, messages: filled(1) }); await measure.close()
  const base = Buffer.byteLength(probe.fake.requests[0].body) - blocks
  const size = Math.floor((limit - margin - base) / blocks)
  assert.ok(size > 0 && size <= 16_384, `filler ${size} fits a text block`)
  const result = await loop.request({ ...input, messages: filled(size) })
  assert.equal(result.status, 'completed')
  const room = limit - Buffer.byteLength(s.fake.requests[0].body)
  assert.ok(room >= margin && room < margin + blocks + 1024, `the first request leaves ${room} bytes`)
  assert.equal(s.fake.requests[0].body.includes('Desk clock: '), false, 'a full person turn goes without the clock, rather than carrying it inside its own words or being refused')
  assert.match(result.toolResults[0].content, /^Tool failed:.*result.*conversation limit/)
  assert.equal([...s.journal.state.attempts.values()].find(attempt => attempt.method === 'library/usage')!.outcome, 'succeeded')
  assert.equal(loop.state.phase, 'planning')
  await s.tick(); await loop.idle()
  assert.equal(s.fake.requests.length, 2)
  await loop.close()
})

test('a proactive turn one block under the cap keeps its automatic-wake instruction, and the clock is what yields', async () => {
  const s = await fixture([message([{ type: 'text', text: 'quiet' }])])
  const loop = exported('createLeadLoop')(s.options)
  const result = await loop.request({ ...input, proactive: true, messages: [{ role: 'user', content: Array.from({ length: 63 }, (_, n) => ({ type: 'text', text: `desk fact ${n}` })) }] })
  assert.notEqual(result.status, 'refused', 'never refused for the blocks the desk added')
  assert.equal(s.fake.requests.length, 1, 'the request went')
  const sent = JSON.parse(s.fake.requests[0].body), last = sent.messages.at(-1)
  assert.equal(last.content.length, 64)
  assert.match(last.content.at(-1).text, /^This is an automatic wake\./, 'the instruction is kept')
  assert.equal(s.fake.requests[0].body.includes('Desk clock: '), false, 'the clock gave way at the cap')
  // One block further from the cap, both go, and the clock is the request's last block.
  const t = await fixture([message([{ type: 'text', text: 'quiet' }])])
  const roomy = exported('createLeadLoop')(t.options)
  await roomy.request({ ...input, proactive: true, messages: [{ role: 'user', content: Array.from({ length: 62 }, (_, n) => ({ type: 'text', text: `desk fact ${n}` })) }] })
  const blocks = JSON.parse(t.fake.requests[0].body).messages.at(-1).content
  assert.match(blocks.at(-2).text, /^This is an automatic wake\./)
  assert.match(blocks.at(-1).text, /^Desk clock: /)
  await loop.close(); await roomy.close()
})

for (const variant of ['expired consent', 'wrong recipe', 'unknown tool', 'malformed arguments', 'host scope', 'dispatch scope']) {
  // A look, or words that fit no tool, did nothing: the model hears why and answers. A refused start ends the turn, after
  // one more reply for the reason, where no tool runs.
  const goesOn = ['malformed arguments', 'host scope', 'dispatch scope'].includes(variant)
  test(`${variant} ${goesOn ? 'is told to the model, which goes on' : 'parks after one refused tool turn and the word on why'}`, async () => {
    const use = variant === 'unknown tool' ? tool('refused', 'approval_answer', {})
      : variant === 'malformed arguments' ? tool('refused', 'flow_catalog', { root: 3 })
      : variant === 'host scope' || variant === 'dispatch scope' ? tool('refused', 'flow_catalog', { root: contract.project.path })
      : tool('refused', 'flow_start_goal', { ...startCall().params, ...(variant === 'wrong recipe' ? { source: 'wrong recipe' } : {}) })
    const s = await fixture([message([use], { stop_reason: 'tool_use' }), message()])
    await s.approve()
    if (variant === 'expired consent') s.setNow(2000)
    const resolve = s.options.resolveTool
    let resolutions = 0
    s.options.resolveTool = async (call: any) => {
      if (call.method === 'flow/catalog' && ++resolutions >= (variant === 'dispatch scope' ? 2 : 1)) throw Error('host scope refused')
      return resolve(call)
    }
    const loop = exported('createLeadLoop')(s.options); await loop.request(input)
    if (!goesOn) {
      assert.equal(loop.state.phase, 'waiting-for-user')
      assert.equal(loop.state.reason, 'lead-tools-refused')
    }
    await s.tick(); await loop.idle()
    assert.equal(s.fake.requests.length, 2)
    if (goesOn) assert.notEqual(loop.state.reason, 'lead-tools-refused')
    assert.equal(s.calls.filter(call => call.method === 'flow/start-goal' || call.method === 'flow/catalog').length, 0)
    await loop.close()
  })
}

for (const next of ['says why', 'tries again', 'says nothing', 'fails'] as const) test(`after a refused start the Lead has one reply for the reason: it ${next}`, async () => {
  const start = (id: string) => tool(id, 'flow_start_goal', startCall().params)
  const words = 'It was not started: the plan has not been approved for this. Approve it, then tell me to go on.'
  const s = await fixture([message([{ type: 'text', text: 'Starting it now.' }, start('refused')], { stop_reason: 'tool_use' }),
    next === 'says why' ? message([{ type: 'text', text: words }])
      : next === 'tries again' ? message([{ type: 'text', text: words }, start('again')], { stop_reason: 'tool_use' })
      : next === 'says nothing' ? message([{ type: 'text', text: '[quiet]' }]) : { status: 401, body: '', processing: 'not-started' as const }, message()])
  await s.approve(); s.setNow(2000)
  const resolve = s.options.resolveTool
  let asked = 0
  s.options.resolveTool = async (call: any) => { if (call.method === 'flow/start-goal') asked++; return resolve(call) }
  const loop = exported('createLeadLoop')(s.options); await loop.request(input)
  for (let i = 0; i < 4; i++) { await s.tick(); await loop.idle() }
  assert.equal(s.fake.requests.length, 2, 'one reply, whatever it does with it')
  const [first, second] = s.fake.requests.map((request: any) => JSON.parse(request.body))
  assert.deepEqual(second.tools, first.tools, 'the same request so far, so what was read is not paid for again')
  const last = second.messages.at(-1).content
  assert.equal(last[0].type, 'tool_result'); assert.match(last[0].content, /^Tool was not permitted/)
  assert.match(last.map((block: any) => block.text ?? '').join('\n'), /was refused, and this turn ends here.*why.*what they can do/s)
  assert.deepEqual(s.journal.state.messages.filter((one: any) => one.role === 'assistant').map((one: any) => one.text),
    ['Starting it now.', ...(next === 'says why' ? [words] : [])], 'words beside another try are not told as what happened')
  assert.equal(s.calls.filter(call => call.method === 'flow/start-goal').length, 0, 'what was refused stays refused')
  assert.equal(asked, 1, 'and is not even asked for again')
  assert.deepEqual([loop.state.phase, loop.state.reason], ['waiting-for-user', 'lead-tools-refused'])
  await loop.close()
})

test('why a chat call was refused reaches the model in words, for each reason the desk names', async () => {
  for (const [code, said] of [['leadChatHeld', /taken this chat over/], ['leadChatDeclined', /does not go on/], ['leadAnswerNeeded', /answer first/], ['leadPlanNotApproved', /not approved the plan/], ['leadAskOpen', /still open/]] as const) {
    const s = await fixture([message([tool('send', 'chat_send', { id: 'demo:one', text: 'Go on' })], { stop_reason: 'tool_use' }), message([{ type: 'text', text: 'It was not sent.' }])])
    await s.journal.setPolicy({ version: 1, revision: 2, mode: 'manage', rules: [] })
    const call = s.options.desk.call
    s.options.desk.call = async (method: string, params: unknown) => {
      if (method !== 'lead/chat/send') return call(method, params)
      // As the host does for every refusal before the message could have gone.
      for (const one of s.journal.state.attempts.values()) if (one.phase === 'started') s.journal.noteDispatchNotStarted(one.id)
      throw new WireCallError(code, 'synthetic detail')
    }
    const loop = exported('createLeadLoop')(s.options); await loop.request(input)
    const told = JSON.parse(s.fake.requests[1].body).messages.at(-1).content[0]
    assert.match(told.content, said, code); assert.match(told.content, /^Tool refused: /); assert.doesNotMatch(told.content, /synthetic/)
    assert.equal(told.is_error, true); assert.equal(loop.state.reason, 'lead-tools-refused')
    await loop.close()
  }
})

test('a reply nobody can read is asked for once more, and only once', async () => {
  const broken = message([{ type: 'text', text: JSON.stringify({ version: 1, type: 'lead-output', text: 'Ready.', surprise: true }) }])
  const s = await fixture([broken, message([{ type: 'text', text: 'Ready, in words.' }])])
  const loop = exported('createLeadLoop')(s.options); await loop.request(input)
  assert.equal(s.fake.requests.length, 2)
  assert.match(s.fake.requests[1].body, /Your last reply could not be read/)
  assert.equal(s.journal.state.messages.at(-1)!.text, 'Ready, in words.')
  await loop.close()
  const again = await fixture([broken, broken, message()])
  const second = exported('createLeadLoop')(again.options); await second.request(input)
  assert.equal(again.fake.requests.length, 2)
  assert.equal(second.state.reason, 'lead-request-invalid-response')
  await second.close()
})

test('three consecutive transient read failures park without a fourth request', async () => {
  const s = await fixture(Array.from({ length: 4 }, (_, i) => message([tool(`read-${i}`, 'flow_catalog', { root: contract.project.path })], { stop_reason: 'tool_use' })))
  const call = s.options.desk.call
  s.options.desk.call = async (method: string, params: unknown) => { if (method === 'flow/catalog') throw Error('read failed'); return call(method, params) }
  const loop = exported('createLeadLoop')(s.options); await loop.request(input)
  for (let i = 0; i < 4; i++) { await s.tick(); await loop.idle() }
  assert.equal(s.fake.requests.length, 3)
  assert.equal(loop.state.phase, 'waiting-for-user')
  assert.equal(loop.state.reason, 'lead-tools-refused')
  await loop.close()
})

test('a project that cannot be worked in is told of once: the Lead goes on to the next, and asking again is no progress', async () => {
  const refused = async (names: readonly string[]) => {
    const s = await fixture([...names.map((project, i) => message([tool(`look-${i}`, 'chat_list', { project })], { stop_reason: 'tool_use' })), message()])
    const resolve = s.options.resolveTool
    s.options.resolveTool = async (call: any) => {
      if (call.method === 'lead/chat/list') throw Object.assign(new Error('synthetic'), { wireCode: 'lead-project-not-open' })
      return resolve(call)
    }
    const loop = exported('createLeadLoop')(s.options), first = await loop.request(input)
    for (let i = 0; i < names.length; i++) { await s.tick(); await loop.idle() }
    await loop.close()
    return { s, loop, first }
  }
  const several = await refused(['web', 'api', 'docs', 'site', 'ops'])
  assert.match(String(several.first.toolResults[0].content), /not open on this computer now.*Only the person can open it/)
  assert.equal(several.s.fake.requests.length, 6, 'five projects, five answers, one reply')
  assert.notEqual(several.loop.state.reason, 'lead-tools-refused')
  const twice = await refused(['web', 'web', 'api', 'api', 'docs', 'docs', 'site', 'site'])
  assert.equal(twice.s.fake.requests.length, 9, 'a look and then a start in each is one try too many each time, not a stop')
  assert.notEqual(twice.loop.state.reason, 'lead-tools-refused')
  const same = await refused(['web', ' WEB', 'web', 'web', 'web', 'web'])
  assert.equal(same.s.fake.requests.length, 4, 'told once, and three more tries at the same one')
  assert.equal(same.loop.state.reason, 'lead-tools-refused')
})

test('a successful tool resets the consecutive no-progress bound', async () => {
  const s = await fixture(Array.from({ length: 7 }, (_, i) => message([tool(`read-${i}`, 'flow_catalog', { root: contract.project.path })], { stop_reason: 'tool_use' })))
  const call = s.options.desk.call
  let reads = 0
  s.options.desk.call = async (method: string, params: unknown) => {
    if (method === 'flow/catalog' && ++reads !== 3) throw Error('read failed')
    return call(method, params)
  }
  const loop = exported('createLeadLoop')(s.options); await loop.request(input)
  for (let i = 0; i < 7; i++) { await s.tick(); await loop.idle() }
  assert.equal(s.fake.requests.length, 6)
  assert.equal(loop.state.reason, 'lead-tools-refused')
  await loop.close()
})

test('a fenced batch preserves a continuation until a notice clears the fence', async () => {
  const s = await fixture([message([tool('start', 'flow_start_goal', startCall().params)], { stop_reason: 'tool_use' }), message()])
  await s.approve(); s.setEvidence({ ...evidence(), reviews: [] })
  const loop = exported('createLeadLoop')(s.options); await loop.request(input)
  s.emit({ type: 'notice', team: null, text: 'Spend still missing' }); await s.drain(); await s.tick(); await loop.idle()
  assert.equal(s.fake.requests.length, 1)
  assert.equal(s.scheduled.length, 0)
  s.setEvidence({ ...spendEvidence(), reviews: [] }); s.emit({ type: 'notice', team: null, text: 'Fresh spend' })
  await s.drain(); await s.tick(); await loop.idle()
  assert.equal(s.fake.requests.length, 2)
  await loop.close()
})

for (const fence of ['batch', 'gap']) {
  test(`dirty activity survives a ${fence} without a pending tool continuation`, async () => {
    const s = await fixture([message(), message()])
    await s.approve(); s.setEvidence({ ...spendEvidence(), reviews: [] })
    const tools = exported('createLeadTools')({ ...s.options, now: s.options.clock.now, synchronized: () => true })
    assert.equal((await tools.execute(startCall())).outcome, 'succeeded')
    const loop = exported('createLeadLoop')(s.options); await loop.request(input)
    assert.equal(s.scheduled.length, 0)
    s.setReady(false); s.emit({ type: 'run.changed', run: 'run-1', team: 'team-1' }); await s.drain()
    if (fence === 'gap') { s.emit({ type: 'gap', reason: 'new baseline' }); await s.drain() }
    await s.tick(); await loop.idle()
    assert.equal(s.fake.requests.length, 1)
    assert.equal(s.scheduled.length, 0)
    s.setReady(true); s.emit({ type: 'notice', team: null, text: 'Baseline ready' })
    await s.drain(); await s.tick(); await loop.idle()
    assert.equal(s.fake.requests.length, 2)
    await loop.close()
  })
}

test('a pending continuation survives a gap before its batch runs', async () => {
  const s = await fixture([message([tool('catalog', 'flow_catalog', { root: contract.project.path })], { stop_reason: 'tool_use' }), message()])
  const loop = exported('createLeadLoop')(s.options); await loop.request(input)
  assert.equal(s.scheduled.length, 1)
  s.setReady(false); s.emit({ type: 'gap', reason: 'new baseline' }); await s.drain(); await loop.idle()
  assert.equal(s.scheduled.length, 0)
  assert.equal(s.fake.requests.length, 1)
  s.setReady(true); await loop.refresh(); await s.tick(); await loop.idle()
  assert.equal(s.fake.requests.length, 2)
  await s.tick(); await loop.idle(); assert.equal(s.fake.requests.length, 2)
  await loop.close()
})

test('refresh schedules no callbacks while a pending continuation is spend-fenced', async () => {
  const s = await fixture([message([tool('start', 'flow_start_goal', startCall().params)], { stop_reason: 'tool_use' }), message()])
  await s.approve(); s.setEvidence({ ...evidence(), reviews: [] })
  let scheduled = 0
  const schedule = s.options.clock.schedule
  s.options.clock.schedule = (callback: () => void) => { scheduled++; return schedule(callback) }
  const loop = exported('createLeadLoop')(s.options); await loop.request(input)
  for (let i = 0; i < 3; i++) { await loop.refresh(); await s.tick(); await loop.idle() }
  assert.equal(scheduled, 0)
  assert.equal(s.fake.requests.length, 1)
  s.setEvidence({ ...spendEvidence(), reviews: [] }); await loop.refresh()
  assert.equal(scheduled, 1)
  await s.tick(); await loop.idle(); assert.equal(s.fake.requests.length, 2)
  await loop.close()
})

test('a refused same-evidence offer resets the signature instead of restoring the stored card', async () => {
  const s = await fixture([message([tool('start', 'flow_start_goal', startCall().params)], { stop_reason: 'tool_use' })])
  await s.approve(); s.setEvidence(spendEvidence())
  const loop = exported('createLeadLoop')(s.options); await loop.request(input)
  const offer = s.journal.offerCard.bind(s.journal)
  let offers = 0
  s.journal.offerCard = async card => { if (++offers <= 2) throw Error('offer refused'); return offer(card) }
  s.setEvidence({ ...spendEvidence(), revision: 'head-2', checks: [{ ...evidence().checks[0], revision: 'head-2' }],
    reviews: [{ ...evidence().reviews[0], revision: 'head-2' }] })
  await loop.refresh(); assert.equal(liveResults(s).length, 0)
  s.setEvidence(spendEvidence())
  await loop.refresh(); assert.equal(liveResults(s).length, 0)
  await loop.refresh()
  assert.equal(offers, 3)
  assert.equal(liveResults(s)[0]!.revision, 2)
  await loop.close()
})

test('the result-revision exhaustion reason is shared by protocol, record and checkpoint parsing', async () => {
  const reasons = (protocol as Record<string, unknown>).LEAD_MANAGEMENT_REASONS
  assert.ok(Array.isArray(reasons) && reasons.includes('lead-result-revisions-exhausted'))
  const s = await fixture()
  await s.journal.setManagementPhase('waiting-for-user', 'lead-result-revisions-exhausted')
  const reopened = await lead.createLeadJournal(s.storage)
  assert.equal(reopened.state.managementReason, 'lead-result-revisions-exhausted')
  const checkpoint = lead.parseLeadCheckpoint(lead.leadCheckpoint(reopened.state, '0'.repeat(64)))
  assert.equal(checkpoint.state.managementReason, 'lead-result-revisions-exhausted')
})


test('text-only turns leave the no-progress counter alone', async () => {
  const s = await fixture([message(), message(), message([tool('read', 'flow_catalog', { root: contract.project.path })], { stop_reason: 'tool_use' }), message()])
  const call = s.options.desk.call
  s.options.desk.call = async (method: string, params: unknown) => { if (method === 'flow/catalog') throw Error('transient'); return call(method, params) }
  const loop = exported('createLeadLoop')(s.options)
  await loop.request(input); await loop.request(input); await loop.request(input)
  assert.equal(loop.state.phase, 'planning')
  await s.tick(); await loop.idle()
  assert.equal(s.fake.requests.length, 4)
  await loop.close()
})

test('ordinary chat work returns completion to the same Lead conversation without a reviewed plan', async () => {
  const report = { version: 1, type: 'lead-output', proactive: {
    finding: 'The screenshot is saved.', caveat: 'The worker reported the saved path.', ask: 'Open the chat to inspect the screenshot.', options: [{ id: 'open', label: 'Open the chat' }, { id: 'later', label: 'Not now' }], recommended: 'open' } }
  const s = await fixture([
    message([tool('capture', 'chat_start', { text: 'Capture a screenshot of the app and save it in this project.' })], { stop_reason: 'tool_use' }),
    message([{ type: 'text', text: 'I started a chat to capture it.' }]),
    message([{ type: 'text', text: JSON.stringify(report) }]),
  ])
  const call = s.options.desk.call
  s.options.desk.call = (method: string, params: unknown) => method === 'lead/chat/start' ? Promise.resolve({ id: 'fixture:capture' }) : call(method, params)
  const loop = exported('createLeadLoop')(s.options)
  await loop.request(input)
  await s.tick(); await loop.idle()
  assert.equal(s.journal.state.contract, null)
  assert.equal(s.journal.state.cards.length, 0)
  assert.notEqual(s.journal.state.phase, 'waiting-for-user')
  assert.equal(s.fake.requests.length, 2)
  s.emit({ type: 'chat.changed', id: 'fixture:capture', project: contract.project.path, state: 'running', stage: 'working' })
  await s.drain(); await s.tick(); await loop.idle()
  assert.equal(s.fake.requests.length, 2, 'starting work stays quiet')
  s.emit({ type: 'chat.changed', id: 'fixture:capture', project: contract.project.path, state: 'idle', stage: 'idle' })
  await s.drain(); await s.tick(); await loop.idle()
  assert.equal(s.fake.requests.length, 3, 'completion gets one automatic turn')
  assert.match(s.fake.requests.at(-1).body, /fixture:capture/)
  assert.match(s.journal.state.messages.at(-1)!.text, /screenshot is saved/)
  for (let i = 0; i < 8; i++) s.emit({ type: 'chat.changed', id: 'fixture:capture', project: contract.project.path, state: 'idle', stage: 'idle' })
  await s.drain(); await s.tick(); await loop.idle()
  assert.equal(s.fake.requests.length, 3, 'unchanged work stays quiet')
  await loop.close()
})

test('an ordinary reply does not pause a separate approved plan that has not started', async () => {
  const s = await fixture([message([{ type: 'text', text: 'The reviewed plan is still waiting to start. We can discuss the screenshot here.' }])])
  await s.approve()
  const loop = exported('createLeadLoop')(s.options)
  await loop.request({ ...input, conversation: true })
  assert.equal(loop.state.phase, 'running')
  assert.equal(loop.state.reason, null)
  assert.equal(s.journal.state.managementReason, null)
  await loop.close()
})

test('a person resume resets the no-progress bound', async () => {
  const s = await fixture([...Array.from({ length: 4 }, (_, i) => message([tool(`read-${i}`, 'flow_catalog', { root: contract.project.path })], { stop_reason: 'tool_use' })), message()])
  const call = s.options.desk.call
  s.options.desk.call = async (method: string, params: unknown) => { if (method === 'flow/catalog') throw Error('transient'); return call(method, params) }
  const loop = exported('createLeadLoop')(s.options); await loop.request(input)
  for (let i = 0; i < 3; i++) { await s.tick(); await loop.idle() }
  assert.equal(loop.state.phase, 'waiting-for-user')
  await s.journal.resume(); await loop.request(input)
  assert.equal(loop.state.phase, 'running')
  await s.tick(); await loop.idle()
  assert.equal(s.fake.requests.length, 5)
  await loop.close()
})

test('three oversized successful reads park without a fourth request', async () => {
  // The first request is filled to `margin` bytes under the request limit (`LIMIT.bytes` in messages.ts), measured from
  // the request this loop builds, so longer instructions or tool text shrink the filler instead of the room left. Each
  // round's continuation (a tool_use turn, its placeholder result and the reserved diagnostic space) costs a few hundred
  // bytes: 8 KiB holds three rounds and stays far below one 15,000-byte result, which therefore never fits and parks.
  const limit = 1_048_576, margin = 8_192, blocks = 64, result = 15_000
  const filled = (size: number) => [{ role: 'user', content: Array.from({ length: blocks }, () => ({ type: 'text', text: 'x'.repeat(size) })) }]
  const probe = await fixture([message([{ type: 'text', text: 'measured' }])])
  const measure = exported('createLeadLoop')(probe.options)
  await measure.request({ ...input, messages: filled(1) })
  await measure.close()
  const base = Buffer.byteLength(probe.fake.requests[0].body) - blocks
  const size = Math.floor((limit - margin - base) / blocks)
  assert.ok(size > 0 && size <= 16_384, `filler ${size} fits a text block`)
  const s = await fixture(Array.from({ length: 5 }, (_, i) => message([tool(`usage-${i}`, 'library_usage')], { stop_reason: 'tool_use' })))
  const call = s.options.desk.call
  s.options.desk.call = async (method: string, params: unknown) => method === 'library/usage' ? 'x'.repeat(result) : call(method, params)
  const loop = exported('createLeadLoop')(s.options)
  await loop.request({ ...input, messages: filled(size) })
  const room = limit - Buffer.byteLength(s.fake.requests[0].body)
  assert.ok(room >= margin && room < margin + blocks + 1024, `the first request leaves ${room} bytes`)
  for (let i = 0; i < 4; i++) { await s.tick(); await loop.idle() }
  assert.equal(s.fake.requests.length, 3)
  assert.equal(loop.state.reason, 'lead-tools-refused')
  await loop.close()
})

test('a permanent refusal counts as no progress even beside a successful tool', async () => {
  const s = await fixture(Array.from({ length: 5 }, (_, i) => message([tool(`read-${i}`, 'flow_catalog', { root: contract.project.path }), tool(`start-${i}`, 'flow_start_goal', startCall().params)], { stop_reason: 'tool_use' })))
  await s.approve(); s.setNow(2000)
  const loop = exported('createLeadLoop')(s.options); await loop.request(input)
  for (let i = 0; i < 4; i++) { await s.tick(); await loop.idle() }
  assert.equal(s.fake.requests.length, 3)
  assert.equal(loop.state.reason, 'lead-tools-refused')
  assert.equal(s.calls.filter(call => call.method === 'flow/start-goal').length, 0)
  await loop.close()
})


test('an oversized plan refusal parks with its typed reason rather than hanging', async () => {
  const s = await fixture([message([{ type: 'text', text: JSON.stringify({ version: 1, type: 'lead-output', plan: contract }) }])])
  s.journal.offerCard = async () => { throw Object.assign(new Error('lead-card-too-large'), { wireCode: 'lead-card-too-large' }) }
  const loop = exported('createLeadLoop')(s.options)
  try {
    await loop.request(input)
    assert.equal(loop.state.phase, 'waiting-for-user')
    assert.equal(loop.state.reason, 'lead-card-too-large')
    assert.equal(s.journal.state.managementReason, 'lead-card-too-large')
    assert.equal(s.journal.state.cards.length, 0)
  } finally { await loop.close() }
})

for (const code of ['lead-plan-unseatable', 'lead-plan-not-independent']) test(`a plan refused as ${code} parks with that reason and offers no card`, async () => {
  const s = await fixture([message([{ type: 'text', text: JSON.stringify({ version: 1, type: 'lead-output', plan: contract }) }])])
  const loop = exported('createLeadLoop')({ ...s.options, freezePlan: async () => { throw Object.assign(new Error(code), { wireCode: code }) } })
  try {
    await loop.request(input)
    assert.equal(loop.state.reason, code)
    assert.equal(s.journal.state.managementReason, code)
    assert.equal(s.journal.state.cards.length, 0)
  } finally { await loop.close() }
})

test('an oversized host result parks with the typed admission reason', async () => {
  const s = await fixture([message([tool('start', 'flow_start_goal', startCall().params)], { stop_reason: 'tool_use' })])
  await s.approve(); s.setEvidence(spendEvidence())
  const offer = s.journal.offerCard.bind(s.journal)
  s.journal.offerCard = async (card: any) => {
    if (card.type === 'result') throw Object.assign(new Error('lead-card-too-large'), { wireCode: 'lead-card-too-large' })
    return offer(card)
  }
  const loop = exported('createLeadLoop')(s.options)
  try {
    await loop.request(input)
    assert.equal(loop.state.phase, 'waiting-for-user')
    assert.equal(loop.state.reason, 'lead-card-too-large')
    assert.equal(s.journal.state.managementReason, 'lead-card-too-large')
    assert.equal(s.journal.state.cards.some(card => card.type === 'result'), false)
  } finally { await loop.close() }
})


test('a stale result offer discards the old refresh without parking the Lead', async () => {
  const s = await fixture([message([tool('start', 'flow_start_goal', startCall().params)], { stop_reason: 'tool_use' })])
  await s.approve(); s.setEvidence(spendEvidence())
  const offer = s.journal.offerCard.bind(s.journal)
  s.journal.offerCard = async (card: any) => {
    if (card.type === 'result') throw Object.assign(new Error('lead-card-stale'), { wireCode: 'lead-card-stale' })
    return offer(card)
  }
  const loop = exported('createLeadLoop')(s.options)
  try {
    await loop.request(input)
    assert.notEqual(loop.state.reason, 'lead-observations-unavailable')
    assert.notEqual(loop.state.reason, 'lead-card-stale')
    assert.notEqual(s.journal.state.managementReason, 'lead-card-stale')
    assert.equal(s.journal.state.cards.some(card => card.type === 'result'), false)
  } finally { await loop.close() }
})


test('the chosen Lead name enters the system prompt without changing authority', async () => {
  const s = await fixture([message()])
  await (s.journal as any).settingsChanged('lex')
  const before = s.journal.state.policy
  const loop = exported('createLeadLoop')(s.options)
  await loop.request(input)
  assert.match(JSON.stringify(s.fake.requests[0]), /Your name is Lex\./)
  assert.deepEqual(s.journal.state.policy, before)
  await loop.close()
})


test('a premature predecessor refusal stays transient without waiting for a person', async () => {
  const s = await fixture([message([tool('premature', 'flow_start_goal', startCall().params)], { stop_reason: 'tool_use' })])
  const second = { ...contract.steps[0]!, id: 'second' }
  const two = protocol.parseLeadAcceptanceContract({ ...contract, steps: [...contract.steps, second] })
  await s.journal.offerCard({ version: 1, id: 'plan', revision: 1, type: 'plan', contractDigest: two.digest, contract: two })
  await s.journal.decideCard({ version: 1, cardId: 'plan', cardType: 'plan', expectedRevision: 1, contractDigest: two.digest, choice: 'approve' }, 1000)
  const tools = exported('createLeadTools')({ ...s.options, now: s.options.clock.now, synchronized: () => true })
  await tools.execute(startCall())
  s.setEvidence({ ...spendEvidence(), reviews: [] })
  const resolve = s.options.resolveTool
  s.options.resolveTool = async (call: any) => ({ ...await resolve(call), stepId: 'second', start: second, predecessor: { runId: 'run-1', ready: false } })
  const loop = exported('createLeadLoop')(s.options)
  try {
    const result = await loop.request(input)
    const attempt = [...s.journal.state.attempts.values()].find(one => one.stepId === 'second' && one.method === 'flow/start-goal')!
    assert.equal(attempt.outcome, 'denied')
    assert.equal(attempt.dispatched, false)
    assert.deepEqual(result.transientTools, ['premature'])
    assert.equal(s.journal.state.phase, 'running')
    assert.equal(s.calls.filter(call => call.method === 'flow/start-goal').length, 1)
  } finally { await loop.close() }
})


for (const permanent of [false, true]) test(`a retrying premature start waits for desk activity without paid continuations${permanent ? ' while preserving unrelated permanent refusals' : ''}`, async () => {
  const retry = message([tool('status', 'flow_execution', { run: 'run-1' }), tool('premature', 'flow_start_goal', startCall().params),
    ...(permanent ? [tool('invalid', 'unknown_tool')] : [])], { stop_reason: 'tool_use' })
  const s = await fixture(Array.from({ length: 8 }, () => structuredClone(retry)))
  const second = { ...contract.steps[0]!, id: 'second' }
  const two = protocol.parseLeadAcceptanceContract({ ...contract, steps: [...contract.steps, second] })
  await s.journal.offerCard({ version: 1, id: 'plan', revision: 1, type: 'plan', contractDigest: two.digest, contract: two })
  await s.journal.decideCard({ version: 1, cardId: 'plan', cardType: 'plan', expectedRevision: 1, contractDigest: two.digest, choice: 'approve' }, 1000)
  const tools = exported('createLeadTools')({ ...s.options, now: s.options.clock.now, synchronized: () => true })
  await tools.execute(startCall()); s.setEvidence({ ...spendEvidence(), reviews: [] })
  let ready = false
  const resolve = s.options.resolveTool
  s.options.resolveTool = async (call: any) => ({ ...await resolve(call), stepId: 'second', start: second, predecessor: { runId: 'run-1', ready } })
  const call = s.options.desk.call
  s.options.desk.call = async (method: string, params: unknown) => method === 'flow/start-goal'
    ? { id: 'run-2', goal: 'team-2', rounds: [{ n: 1 }], state: 'running' } : call(method, params)
  const loop = exported('createLeadLoop')(s.options)
  try {
    await loop.start()
    const first = await loop.request(input)
    assert.equal(first.toolResults.find((tool: any) => tool.tool_use_id === 'premature').content, 'Tool was not permitted: step 1 is not yet awaiting acceptance; wait for desk activity.')
    for (let i = 0; i < 5; i++) await s.tick()
    assert.equal(s.fake.requests.length, 1, 'only one provider request between desk changes')
    assert.notEqual(s.journal.state.managementReason, 'lead-tools-refused')
    s.emit({ type: 'run.changed', run: 'run-1' }); await s.drain(); await s.tick(); await loop.idle()
    for (let i = 0; i < 5; i++) await s.tick()
    assert.equal(s.fake.requests.length, 2)
    assert.notEqual(s.journal.state.managementReason, 'lead-tools-refused')
    ready = !permanent
    s.emit({ type: 'run.changed', run: 'run-1' }); await s.drain(); await s.tick(); await loop.idle()
    if (permanent) { assert.equal(s.journal.state.managementReason, 'lead-tools-refused'); return }
    assert.equal(s.journal.state.steps[1]!.state, 'started')
    assert.equal(s.journal.state.runs[1]!.runId, 'run-2')
  } finally { await loop.close() }
})

test('a start-only retry does not count refusals across three desk changes', async () => {
  const retry = message([tool('premature', 'flow_start_goal', startCall().params)], { stop_reason: 'tool_use' })
  const s = await fixture(Array.from({ length: 8 }, () => structuredClone(retry)))
  const second = { ...contract.steps[0]!, id: 'second' }
  const two = protocol.parseLeadAcceptanceContract({ ...contract, steps: [...contract.steps, second] })
  await s.journal.offerCard({ version: 1, id: 'plan', revision: 1, type: 'plan', contractDigest: two.digest, contract: two })
  await s.journal.decideCard({ version: 1, cardId: 'plan', cardType: 'plan', expectedRevision: 1, contractDigest: two.digest, choice: 'approve' }, 1000)
  const tools = exported('createLeadTools')({ ...s.options, now: s.options.clock.now, synchronized: () => true })
  await tools.execute(startCall()); s.setEvidence({ ...spendEvidence(), reviews: [] })
  let ready = false
  const resolve = s.options.resolveTool
  s.options.resolveTool = async (call: any) => ({ ...await resolve(call), stepId: 'second', start: second, predecessor: { runId: 'run-1', ready } })
  const call = s.options.desk.call
  s.options.desk.call = async (method: string, params: unknown) => method === 'flow/start-goal'
    ? { id: 'run-2', goal: 'team-2', rounds: [{ n: 1 }], state: 'running' } : call(method, params)
  const loop = exported('createLeadLoop')(s.options)
  try {
    await loop.start()
    const first = await loop.request(input)
    assert.equal(first.toolResults.find((tool: any) => tool.tool_use_id === 'premature').content, 'Tool was not permitted: step 1 is not yet awaiting acceptance; wait for desk activity.')
    for (let i = 0; i < 5; i++) await s.tick()
    assert.equal(s.fake.requests.length, 1, 'only one provider request between desk changes')
    assert.notEqual(s.journal.state.managementReason, 'lead-tools-refused')
    for (let change = 0; change < 3; change++) {
      s.emit({ type: 'run.changed', run: 'run-1' }); await s.drain(); await s.tick(); await loop.idle()
      for (let i = 0; i < 5; i++) await s.tick()
      assert.equal(s.fake.requests.length, change + 2)
      assert.notEqual(s.journal.state.managementReason, 'lead-tools-refused')
      assert.equal(s.journal.state.phase, 'running')
    }
    ready = true
    s.emit({ type: 'run.changed', run: 'run-1' }); await s.drain(); await s.tick(); await loop.idle()
    assert.equal(s.journal.state.steps[1]!.state, 'started')
    assert.equal(s.journal.state.runs[1]!.runId, 'run-2')
  } finally { await loop.close() }
})

for (const terminalReason of ['lead-predecessor-unavailable', 'lead-predecessor-unverifiable']) test(`${terminalReason} parks step 2 immediately with a specific tool result`, async () => {
  const s = await fixture([message([tool('premature', 'flow_start_goal', startCall().params)], { stop_reason: 'tool_use' })])
  const second = { ...contract.steps[0]!, id: 'second' }
  const two = protocol.parseLeadAcceptanceContract({ ...contract, steps: [...contract.steps, second] })
  await s.journal.offerCard({ version: 1, id: 'plan', revision: 1, type: 'plan', contractDigest: two.digest, contract: two })
  await s.journal.decideCard({ version: 1, cardId: 'plan', cardType: 'plan', expectedRevision: 1, contractDigest: two.digest, choice: 'approve' }, 1000)
  const tools = exported('createLeadTools')({ ...s.options, now: s.options.clock.now, synchronized: () => true })
  await tools.execute(startCall())
  s.setEvidence({ ...spendEvidence(), reviews: [] })
  const resolve = s.options.resolveTool
  s.options.resolveTool = async (call: any) => ({ ...await resolve(call), stepId: 'second', start: second, predecessor: { runId: 'run-1', ready: false, terminal: true, reason: terminalReason } })
  const loop = exported('createLeadLoop')(s.options)
  try {
    const result = await loop.request(input)
    const attempt = [...s.journal.state.attempts.values()].find(one => one.stepId === 'second' && one.method === 'flow/start-goal')!
    assert.equal(attempt.outcome, 'denied')
    assert.equal(attempt.dispatched, false)
    assert.deepEqual(result.deskActivityTools, [])
    assert.equal(s.journal.state.phase, 'waiting-for-user')
    assert.equal(s.journal.state.managementReason, terminalReason)
    assert.equal(result.toolResults[0].content, `Tool was not permitted: step 2 cannot start: step 1's result ${terminalReason === 'lead-predecessor-unavailable' ? 'was not accepted' : 'cannot be confirmed'}. Ask the person how to continue.`)
    assert.equal(s.calls.filter(call => call.method === 'flow/start-goal').length, 1)
  } finally { await loop.close() }
})

for (const terminalReason of ['lead-predecessor-unavailable', 'lead-predecessor-unverifiable']) test(`${terminalReason} keeps a revised plan proposed in the refused start turn`, async () => {
  const s = await fixture([message([{ type: 'text', text: JSON.stringify({ version: 1, type: 'lead-output', plan: { ...contract, revision: 2, digest: 'b'.repeat(64), goal: 'Revise the remaining work' } }) }, tool('premature', 'flow_start_goal', startCall().params)], { stop_reason: 'tool_use' })])
  const second = { ...contract.steps[0]!, id: 'second' }
  const two = protocol.parseLeadAcceptanceContract({ ...contract, steps: [...contract.steps, second] })
  await s.journal.offerCard({ version: 1, id: 'plan', revision: 1, type: 'plan', contractDigest: two.digest, contract: two })
  await s.journal.decideCard({ version: 1, cardId: 'plan', cardType: 'plan', expectedRevision: 1, contractDigest: two.digest, choice: 'approve' }, 1000)
  const tools = exported('createLeadTools')({ ...s.options, now: s.options.clock.now, synchronized: () => true })
  await tools.execute(startCall())
  s.setEvidence({ ...spendEvidence(), reviews: [] })
  const resolve = s.options.resolveTool
  s.options.resolveTool = async (call: any) => ({ ...await resolve(call), stepId: 'second', start: second, predecessor: { runId: 'run-1', ready: false, terminal: true, reason: terminalReason } })
  let refreshedWithPlan = false
  const synced = s.options.desk.synced
  s.options.desk.synced = async () => { await synced(); refreshedWithPlan ||= s.journal.state.cards.some(card => card.type === 'plan' && card.contract.goal === 'Revise the remaining work') }
  const loop = exported('createLeadLoop')(s.options)
  try {
    const result = await loop.request(input)
    const attempt = [...s.journal.state.attempts.values()].find(one => one.stepId === 'second' && one.method === 'flow/start-goal')!
    assert.equal(attempt.outcome, 'denied')
    assert.equal(attempt.dispatched, false)
    assert.deepEqual(result.deskActivityTools, [])
    assert.ok(s.journal.state.cards.some(card => card.type === 'plan' && card.contract.goal === 'Revise the remaining work'))
    assert.equal(refreshedWithPlan, true, 'refresh observes the proposal before parking')
    assert.equal(s.journal.state.phase, 'waiting-for-user')
    assert.equal(s.journal.state.managementReason, terminalReason)
    assert.equal(result.toolResults[0].content, `Tool was not permitted: step 2 cannot start: step 1's result ${terminalReason === 'lead-predecessor-unavailable' ? 'was not accepted' : 'cannot be confirmed'}. Ask the person how to continue.`)
    assert.equal(s.calls.filter(call => call.method === 'flow/start-goal').length, 1)
  } finally { await loop.close() }
})


// The system text is built once for a goal, from the loop's project and the journal's policy and caps.
const crew = { implement: [{ runtime: 'acme-writer', model: 'acme/writer-1' }, { runtime: 'acme-writer', model: 'acme/writer-2', thinking: true }],
  review: [{ runtime: 'acme-reviewer', model: 'acme/reviewer-1', effort: 'high' }, { runtime: 'acme-reviewer', model: 'acme/reviewer-2' }] }
/** The standing instructions arrive as one text block carrying the cache mark that ends them. */
const systemOf = (request: any): string => JSON.parse(request.body).system[0].text
const exampleLine = (system: string) => system.split('\n').find(line => line.startsWith('{"version":1,"type":"lead-output"'))
const exampleOf = (system: string): any => JSON.parse(exampleLine(system)!)

test('the system text gives the project root, the seats and one plan example, and never calls the goal approved', async () => {
  const s = await fixture([message()])
  const loop = exported('createLeadLoop')({ ...s.options, seats: crew })
  try {
    await loop.request(input)
    const system = systemOf(s.fake.requests[0])
    for (const needle of ['flow_preview', 'flow_start_goal', (lead as any).leadReviewedResultSource])
      assert.ok(system.includes(needle), `the system text must contain ${needle.slice(0, 40)}`)
    // The root and every seat are stated on their own lines, not only inside the example that repeats one of each.
    const lines = system.split('\n')
    assert.ok(lines.includes(`Project root: ${contract.project.path} (project id ${contract.project.id}).`))
    const offered = lines.find(line => line.startsWith('Seats a plan may name'))
    assert.ok(offered, 'the seats a plan may name are listed')
    for (const seat of [...crew.implement, ...crew.review]) assert.ok(offered.includes(JSON.stringify(seat)), `seat ${seat.model} is offered`)
    assert.match(system, /For software changes that need a formal plan, independent review/)
    assert.doesNotMatch(system, /Until a plan is approved, reply with ONLY/)
    // The private Flow's own seed title says "approved goal"; the instructions around it must not.
    assert.doesNotMatch(system.replace((lead as any).leadReviewedResultSource, ''), /approved goal/i)
    assert.ok(exampleLine(system), 'the system text carries one compact example plan')
    const example = exampleOf(system)
    assert.equal(example.version, 1); assert.equal(example.type, 'lead-output')
    assert.deepEqual(protocol.parseLeadAcceptanceContract(example.plan).project, s.options.project)
    assert.equal(example.plan.policyRevision, s.journal.state.policy!.revision)
    assert.deepEqual(example.plan.caps, s.journal.state.budget!.caps)
    assert.deepEqual(example.plan.steps[0].assignments.map((one: any) => [one.role, one.agent, one.ceiling, one.seat]),
      [['implement', 'implementer', 'edit', crew.implement[0]], ['review', 'code-reviewer', 'read', crew.review[0]]])
  } finally { await loop.close() }
})

test('the example plan in the system text is a plan the loop accepts as a card', async () => {
  const s = await fixture([async request => message([{ type: 'text', text: JSON.stringify(exampleOf(systemOf(request))) }])])
  const loop = exported('createLeadLoop')({ ...s.options, seats: crew })
  try {
    await loop.request(input)
    assert.equal(loop.state.phase, 'awaiting-plan')
    assert.ok(s.journal.state.cards.some(card => card.type === 'plan'), 'the example is offered as a plan card')
  } finally { await loop.close() }
})

test('the system text is the same bytes in the planning request, the post-approval continuation and a later turn', async () => {
  const reasoning = { type: 'thinking', thinking: '', signature: 'opaque-signature-A2' }
  const s = await fixture([
    async request => message([{ type: 'text', text: JSON.stringify(exampleOf(systemOf(request))) }]),
    message([reasoning, tool('catalog', 'flow_catalog', { root: contract.project.path })], { stop_reason: 'tool_use' }),
    message([{ type: 'text', text: 'Waiting for the first worker.' }]),
  ])
  const loop = exported('createLeadLoop')({ ...s.options, seats: crew })
  try {
    await loop.request(input)
    const offered = s.journal.state.cards.find(card => card.type === 'plan')!
    await s.journal.decideCard({ version: 1, cardId: offered.id, cardType: 'plan', expectedRevision: offered.revision, contractDigest: offered.contractDigest, choice: 'approve' }, 1000)
    await loop.request({ ...input, messages: [...input.messages, { role: 'assistant' as const, content: [{ type: 'text' as const, text: 'Here is the plan.' }] },
      { role: 'user' as const, content: [{ type: 'text' as const, text: 'The approved contract follows.' }] }] })
    await s.tick(); await loop.idle()
    assert.equal(s.fake.requests.length, 3)
    const [planning, approved, later] = s.fake.requests.map(systemOf)
    assert.equal(approved, planning); assert.equal(later, planning)
    // The later turn replays the tool turn, thinking included, behind a prefix that has not changed.
    const replayed = JSON.parse(s.fake.requests[2].body).messages
    assert.deepEqual(replayed.at(-2).content[0], reasoning)
  } finally { await loop.close() }
})

test('a rename in the middle of a goal waits for the next goal, so replayed reasoning keeps its prefix', async () => {
  const s = await fixture([message(), message()])
  await (s.journal as any).settingsChanged('lex')
  const loop = exported('createLeadLoop')({ ...s.options, seats: crew })
  try {
    await loop.request(input)
    await (s.journal as any).settingsChanged('dex')
    await loop.request(input)
    const [first, second] = s.fake.requests.map(systemOf) as [string, string]
    assert.match(first, /Your name is Lex\./)
    assert.equal(second, first)
  } finally { await loop.close() }
})

test('the project root in the system text is the loop project, nothing else', async () => {
  const acme = { id: 'acme', path: '/work/acme' }
  const s = await fixture([message()])
  const resolve = s.options.resolveTool
  const resolveTool = async (call: any) => { const resolved = await resolve(call); return { ...resolved, project: acme, context: { ...resolved.context, project: acme } } }
  const loop = exported('createLeadLoop')({ ...s.options, project: acme, resolveTool, seats: crew })
  try {
    await loop.request(input)
    const system = systemOf(s.fake.requests[0])
    assert.ok(system.includes('/work/acme'))
    assert.equal(system.includes(contract.project.path), false)
    assert.deepEqual(exampleOf(system).plan.project, acme)
  } finally { await loop.close() }
})

test('without a seat list the system text says so and offers no example plan to copy', async () => {
  const s = await fixture([message()])
  const loop = exported('createLeadLoop')(s.options)
  try {
    await loop.request(input)
    const system = systemOf(s.fake.requests[0])
    assert.match(system, /No seats are configured/)
    assert.equal(exampleLine(system), undefined)
    assert.ok(system.includes(contract.project.path))
  } finally { await loop.close() }
})

// What the model says is kept for the person in the order it was said, and a goal that has started nothing says so.
const said = (s: any): string[] => s.journal.state.messages.filter((one: any) => one.role === 'assistant').map((one: any) => one.text)
const planText = (text?: string) => message([{ type: 'text', text: JSON.stringify({ version: 1, type: 'lead-output', ...(text === undefined ? {} : { text }), plan: contract }) }])

test('a text that comes with a plan is stored before the plan card, and the result does not repeat it', async () => {
  const s = await fixture([planText('Here is the plan for the repair.')])
  const loop = exported('createLeadLoop')(s.options)
  try {
    const result = await loop.request(input)
    assert.deepEqual(said(s), ['Here is the plan for the repair.'])
    const card = s.journal.state.cards.find((one: any) => one.type === 'plan')!
    const reply = s.journal.state.messages.find((one: any) => one.role === 'assistant')!
    assert.ok(reply.revision < s.journal.state.cardPositions[card.id]!, 'the sentence comes before the card it introduces')
    assert.equal(result.text, undefined, 'a text kept in the journal is not delivered a second time')
    assert.equal(result.status, 'completed')
  } finally { await loop.close() }
})

test('a plan without a sentence stores no empty message', async () => {
  const s = await fixture([planText()])
  const loop = exported('createLeadLoop')(s.options)
  try {
    await loop.request(input)
    assert.deepEqual(said(s), [])
    assert.ok(s.journal.state.cards.some((one: any) => one.type === 'plan'))
  } finally { await loop.close() }
})

test('every step stores what the model said, including the steps the host never sees', async () => {
  const s = await fixture([
    message([{ type: 'text', text: 'Looking at the desk first.' }, tool('catalog', 'flow_catalog', { root: contract.project.path })], { stop_reason: 'tool_use' }),
    message([{ type: 'text', text: 'The catalog has nothing for this goal yet.' }]),
  ])
  const loop = exported('createLeadLoop')(s.options)
  try {
    await s.approve()
    const first = await loop.request(input)
    await s.tick(); await loop.idle()
    assert.equal(s.fake.requests.length, 2, 'the tool result went back for a second step')
    assert.deepEqual(said(s), ['Looking at the desk first.', 'The catalog has nothing for this goal yet.'])
    assert.equal(s.journal.state.messages.at(-1)?.proactive, undefined)
    assert.equal(first.text, undefined)
  } finally { await loop.close() }
})

test('a prose turn is stored as a message and a text the journal refuses stays in the result', async () => {
  const s = await fixture([message([{ type: 'text', text: 'Which part of the repair matters most?' }])])
  const journal = new Proxy(s.journal, { get(target, key) {
    if (key === 'appendReply') return async () => { throw Object.assign(new Error('lead-reply-refused'), { wireCode: 'lead-reply-refused' }) }
    const value = Reflect.get(target, key, target)
    return typeof value === 'function' ? value.bind(target) : value
  } })
  const loop = exported('createLeadLoop')({ ...s.options, journal })
  try {
    const result = await loop.request(input)
    assert.equal(result.text, 'Which part of the repair matters most?', 'the host sees a text that was not kept, and scans it itself')
    assert.deepEqual(said(s), [])
    assert.equal(s.journal.state.phase, 'waiting-for-user')
    assert.equal(s.journal.state.managementReason, 'lead-request-failed')
  } finally { await loop.close() }
})

test('the same sentence again, with nothing from the person between, is one standing line', async () => {
  const s = await fixture([
    message([{ type: 'text', text: 'Waiting for fresh worker checks and review.' }]),
    message([{ type: 'text', text: 'Waiting for fresh worker checks\nand review. ' }]),
    message([{ type: 'text', text: 'The review found one blocking finding.' }]),
    message([{ type: 'text', text: 'Waiting for fresh worker checks and review.' }]),
  ])
  const loop = exported('createLeadLoop')(s.options)
  try {
    for (let i = 0; i < 4; i++) {
      const result = await loop.request(input)
      assert.equal(result.text, undefined, 'a kept or repeated line is not handed back to the host')
    }
    assert.deepEqual(said(s), ['Waiting for fresh worker checks and review.', 'The review found one blocking finding.', 'Waiting for fresh worker checks and review.'])
  } finally { await loop.close() }
})

test('a text is not stored once the goal has ended', async () => {
  const s = await fixture([async () => { await s.journal.stop(); return message([{ type: 'text', text: 'Too late to say.' }]) }])
  const loop = exported('createLeadLoop')(s.options)
  try {
    await loop.request(input)
    assert.deepEqual(said(s), [])
  } finally { await loop.close() }
})

test('a turn that ends in prose with no run started parks the goal with a reason and a way on', async () => {
  const s = await fixture([message([{ type: 'text', text: 'I will think about how to start.' }]), message([{ type: 'text', text: 'Unexpected second request.' }])])
  const loop = exported('createLeadLoop')(s.options)
  try {
    await s.approve()
    assert.equal(s.journal.state.phase, 'running')
    const result = await loop.request(input)
    assert.equal(result.status, 'completed')
    assert.equal(s.journal.state.runs.length, 0)
    assert.equal(s.journal.state.phase, 'waiting-for-user')
    assert.equal(s.journal.state.managementReason, 'lead-run-not-started')
    assert.equal(loop.state.reason, 'lead-run-not-started')
    assert.deepEqual(said(s), ['I will think about how to start.'], 'the prose that ended the turn is in the thread')
    await s.tick(); await loop.idle()
    assert.equal(s.fake.requests.length, 1, 'a parked goal makes no request of its own')
    // The way on is the one every other wait has.
    await s.journal.resume()
    assert.equal(s.journal.state.phase, 'running')
    assert.equal(s.journal.state.managementReason, null)
  } finally { await loop.close() }
})

test('a tool turn followed by a prose turn with no run started parks the goal the same way', async () => {
  const s = await fixture([
    message([tool('catalog', 'flow_catalog', { root: contract.project.path })], { stop_reason: 'tool_use' }),
    message([{ type: 'text', text: 'Nothing in the catalog fits.' }]),
  ])
  const loop = exported('createLeadLoop')(s.options)
  try {
    await s.approve()
    await loop.request(input)
    assert.equal(s.journal.state.phase, 'running', 'the tool turn alone is progress')
    await s.tick(); await loop.idle()
    assert.equal(s.fake.requests.length, 2)
    assert.equal(s.journal.state.phase, 'waiting-for-user')
    assert.equal(s.journal.state.managementReason, 'lead-run-not-started')
  } finally { await loop.close() }
})

test('prose while a run is in flight, or before any plan is approved, is not a stall', async () => {
  const running = await fixture([message([tool('start', 'flow_start_goal', startCall().params)], { stop_reason: 'tool_use' }),
    message([{ type: 'text', text: 'Waiting for the worker.' }])])
  const loop = exported('createLeadLoop')(running.options)
  try {
    await running.approve(); running.setEvidence({ ...spendEvidence(), reviews: [] })
    await loop.request(input); await running.tick(); await loop.idle()
    assert.equal(running.journal.state.runs.length, 1)
    assert.equal(running.fake.requests.length, 2)
    assert.equal(running.journal.state.phase, 'running')
    assert.equal(running.journal.state.managementReason, null)
  } finally { await loop.close() }
  const planning = await fixture([message([{ type: 'text', text: 'What should the repair change?' }])])
  const asking = exported('createLeadLoop')(planning.options)
  try {
    await asking.request(input)
    assert.equal(planning.journal.state.phase, 'planning')
    assert.equal(planning.journal.state.managementReason, null)
  } finally { await asking.close() }
})

test('a revised plan proposed after approval waits for the person, and is not taken for a stall', async () => {
  const revised = { ...contract, revision: 2, digest: 'b'.repeat(64), goal: 'Revise the remaining work' }
  const s = await fixture([message([{ type: 'text', text: JSON.stringify({ version: 1, type: 'lead-output', text: 'A better plan follows.', plan: revised }) }])])
  const loop = exported('createLeadLoop')(s.options)
  try {
    await s.approve()
    await loop.request(input)
    assert.equal(s.journal.state.runs.length, 0)
    assert.equal(s.journal.state.phase, 'awaiting-plan')
    assert.equal(s.journal.state.managementReason, null)
    assert.deepEqual(said(s), ['A better plan follows.'])
  } finally { await loop.close() }
})

test('prose after a resume that no plan preceded is a question for the person, not a stall', async () => {
  const s = await fixture([{ status: 401, processing: 'not-started', body: '' }, message([{ type: 'text', text: 'What should the repair change?' }])])
  const loop = exported('createLeadLoop')(s.options)
  try {
    await loop.request(input)
    assert.equal(s.journal.state.managementReason, 'lead-request-key-refused')
    await s.journal.resume()
    assert.equal(s.journal.state.phase, 'running')
    assert.equal(s.journal.state.contract, null)
    await loop.request(input)
    assert.equal(s.journal.state.phase, 'running')
    assert.equal(s.journal.state.managementReason, null)
    assert.deepEqual(said(s), ['What should the repair change?'])
  } finally { await loop.close() }
})

test('following is passive across refresh and desk activity without restoring a result or calling a provider', async () => {
  const s = await fixture(), state: any = { ...s.journal.state, phase: 'following', pr: {
    repository: 'acme/widgets', number: 7, head: 'a'.repeat(40), branch: 'worker', state: 'open', check: null, at: 100 } }
  const journal = await lead.createLeadJournal({ async read() { return [] }, async append() {}, checkpoint() { return state } })
  const loop = exported('createLeadLoop')({ ...s.options, journal })
  await loop.start()
  for (let i = 0; i < 4; i++) {
    s.emit({ type: 'notice', team: null, text: 'Desk activity' })
    await s.drain(); await s.tick(); await loop.refresh(); await loop.idle()
  }
  assert.equal(journal.state.phase, 'following')
  assert.equal(s.fake.requests.length, 0)
  assert.equal(s.calls.some(call => call.method === 'flow/start-goal'), false)
  assert.equal(journal.state.cards.some(card => card.type === 'result'), false)
  await loop.close()
})

test('a chat push proposal uses the existing output path and rebuilds its approval from fresh reviewed evidence', async () => {
  let proposed: any
  const s = await fixture([message([tool('start', 'flow_start_goal', startCall().params)], { stop_reason: 'tool_use' }),
    async () => message([{ type: 'text', text: JSON.stringify({ version: 1, type: 'lead-output', cards: [proposed] }) }])])
  await s.approve(); s.setEvidence(spendEvidence())
  const first = exported('createLeadLoop')(s.options)
  await first.request(input)
  const card = s.journal.state.cards.find(card => card.type === 'result')!
  proposed = { ...card, publication: 'push', assertions: [], summary: 'Untrusted proposed summary' }
  await first.close()
  const state: any = { ...s.journal.state, phase: 'following', decidedCards: [...s.journal.state.decidedCards, `${card.id}:${card.revision}`],
    pr: { repository: 'acme/widgets', number: 7, branch: 'worker', head: 'a'.repeat(40), state: 'open', check: null, at: 100 } }
  const journal = await lead.createLeadJournal({ async read() { return [] }, async append() {}, checkpoint() { return state } })
  const loop = exported('createLeadLoop')({ ...s.options, journal })
  try {
    await loop.request({ ...input, messages: [{ role: 'user', content: [{ type: 'text', text: 'Push the reviewed work' }] }] })
    const push = journal.state.cards.find(card => card.type === 'result' && card.publication === 'push')
    assert.ok(push && push.type === 'result')
    assert.equal(push.summary, 'Push the reviewed branch and open its pull request.')
    assert.equal((push as any).publicationSource?.reviewedHead, 'head-1')
    assert.equal(typeof (push as any).publicationSource?.evidenceRevision, 'string')
    assert.equal(push.assertions.length, contract.assertions.length)
    assert.ok(push.assertions.every(assertion => assertion.status === 'passed'))
    assert.equal(s.calls.filter(call => call.method === 'flow/start-goal').length, 1)
    assert.equal(s.fake.requests.length, 2)
  } finally { await loop.close() }
})

test('a push proposed with the quiet marker is still offered after the person is answered', async () => {
  let proposed: any
  const s = await fixture([message([tool('start', 'flow_start_goal', startCall().params)], { stop_reason: 'tool_use' }),
    async () => message([{ type: 'text', text: JSON.stringify({ version: 1, type: 'lead-output', text: lead.LEAD_QUIET, cards: [proposed] }) }]),
    message([{ type: 'text', text: 'The push card is ready for you.' }])])
  await s.approve(); s.setEvidence(spendEvidence())
  const first = exported('createLeadLoop')(s.options)
  await first.request(input)
  const card = s.journal.state.cards.find(card => card.type === 'result')!
  proposed = { ...card, publication: 'push', assertions: [], summary: 'Untrusted proposed summary' }
  await first.close()
  const state: any = { ...s.journal.state, phase: 'following', decidedCards: [...s.journal.state.decidedCards, `${card.id}:${card.revision}`],
    pr: { repository: 'acme/widgets', number: 7, branch: 'worker', head: 'a'.repeat(40), state: 'open', check: null, at: 100 } }
  const journal = await lead.createLeadJournal({ async read() { return [] }, async append() {}, checkpoint() { return state } })
  const loop = exported('createLeadLoop')({ ...s.options, journal })
  try {
    await journal.appendMessage('push', 'Push the reviewed work', 'person')
    await loop.request({ ...input, messages: [{ role: 'user', content: [{ type: 'text', text: 'Push the reviewed work' }] }] })
    const push = journal.state.cards.find(card => card.type === 'result' && card.publication === 'push')
    assert.ok(push && push.type === 'result')
    assert.equal(push.summary, 'Push the reviewed branch and open its pull request.')
    assert.equal((push as any).publicationSource?.reviewedHead, 'head-1')
    assert.equal(typeof (push as any).publicationSource?.evidenceRevision, 'string')
    assert.equal(push.assertions.length, contract.assertions.length)
    assert.ok(push.assertions.every(assertion => assertion.status === 'passed'))
    assert.equal(s.calls.filter(call => call.method === 'flow/start-goal').length, 1)
    assert.equal(s.fake.requests.length, 3)
    assert.equal(journal.state.messages.at(-1)?.text, 'The push card is ready for you.')
  } finally { await loop.close() }
})

test('a person turn that completes with no text at all is asked to answer', async () => {
  const s = await fixture([message([{ type: 'text', text: '' }]), message([{ type: 'text', text: 'Nothing has changed since your last look.' }])])
  const loop = exported('createLeadLoop')(s.options)
  try {
    await s.journal.appendMessage('ask', 'Status?', 'person')
    await loop.request({ ...input, wakeSource: 'person' })
    assert.equal(s.fake.requests.length, 2)
    assert.deepEqual(said(s), ['Nothing has changed since your last look.'])
  } finally { await loop.close() }
})

test('a person answered with the quiet marker twice waits for them, never silence', async () => {
  const s = await fixture([message([{ type: 'text', text: lead.LEAD_QUIET }]), message([{ type: 'text', text: lead.LEAD_QUIET }])])
  const loop = exported('createLeadLoop')(s.options)
  try {
    await s.journal.appendMessage('ask', 'Status?', 'person')
    await loop.request({ ...input, wakeSource: 'person' })
    assert.equal(s.fake.requests.length, 2)
    assert.deepEqual(said(s), [])
    assert.equal(loop.state.phase, 'waiting-for-user')
    assert.equal(loop.state.reason, 'lead-request-failed')
  } finally { await loop.close() }
})

test('an answer that fails after the quiet marker waits for the person, never silence', async () => {
  const s = await fixture([
    message([{ type: 'text', text: lead.LEAD_QUIET }]),
    { status: 429, processing: 'not-started' as const, retryAfter: '999999', body: '' },
  ])
  const loop = exported('createLeadLoop')(s.options)
  try {
    await s.journal.appendMessage('ask', 'Status?', 'person')
    await loop.request({ ...input, wakeSource: 'person' })
    assert.equal(s.fake.requests.length, 2)
    assert.equal(loop.state.phase, 'waiting-for-user')
    assert.match(loop.state.reason, /^lead-request-(rate-limited|failed)$/)
  } finally { await loop.close() }
})

test('an open PR stays passive after a request failure and Resume', async () => {
  const s = await fixture([message([tool('late', 'flow_start_goal', startCall().params)], { stop_reason: 'tool_use' })])
  await s.approve()
  const state: any = { ...s.journal.state, phase: 'following', pr: {
    repository: 'acme/widgets', number: 7, head: 'a'.repeat(40), branch: 'worker', state: 'open', check: null, at: 100 } }
  const journal = await lead.createLeadJournal({ async read() { return [] }, async append() {}, checkpoint() { return state } })
  await journal.setManagementPhase('waiting-for-user', 'lead-request-failed')
  await journal.resume()
  const loop = exported('createLeadLoop')({ ...s.options, journal })
  try {
    await loop.request(input)
    assert.equal(s.calls.some(call => call.method === 'flow/start-goal'), false)
  } finally { await loop.close() }
})

test('a released branch never re-offers a result on green refresh while Needs-you', async () => {
  const s = await fixture([message([tool('start', 'flow_start_goal', startCall().params)], { stop_reason: 'tool_use' }), message()])
  await s.approve(); s.setEvidence(spendEvidence())
  const first = exported('createLeadLoop')(s.options); await first.request(input); await first.close()
  const result = s.journal.state.cards.find(card => card.type === 'result')!
  const state: any = { ...s.journal.state, phase: 'waiting-for-user', managementReason: 'lead-pr-branch-rewritten',
    decidedCards: [...s.journal.state.decidedCards, `${result.id}:${result.revision}`],
    pr: { repository: 'acme/widgets', number: 7, branch: 'worker', head: 'a'.repeat(40), observedHead: 'b'.repeat(40), branchOwner: 'person', state: 'open', check: null, at: 100 } }
  const journal = await lead.createLeadJournal({ async read() { return [] }, async append() {}, checkpoint() { return state } })
  const loop = exported('createLeadLoop')({ ...s.options, journal })
  try {
    await loop.refresh()
    assert.equal(journal.state.cards.find(card => card.type === 'result')?.revision, result.revision)
    assert.ok(journal.state.decidedCards.includes(`${result.id}:${result.revision}`))
    assert.equal(journal.state.managementReason, 'lead-pr-branch-rewritten')
  } finally { await loop.close() }
})

test('desk checks that find nothing new pay for no turn and leave no ledger row (#2172)', async () => {
  const s = await fixture([message([tool('start', 'flow_start_goal', startCall().params)], { stop_reason: 'tool_use' }), message()])
  const loop = exported('createLeadLoop')(s.options)
  try {
    await s.approve(); s.setEvidence({ ...spendEvidence(), reviews: [] }); await loop.request({ ...input, wakeSource: 'person' })
    for (let i = 0; i < 3; i++) {
      s.emit({ type: 'run.changed', run: 'run-1', team: 'team-1', state: 'running', flow: 'lead-reviewed-result', round: 1, reason: null })
      await s.drain(); await s.tick(); await loop.idle()
    }
    const wakes = s.journal.state.wakes
    assert.ok(wakes.some((wake: any) => wake.source === 'person' && wake.modelTurn))
    assert.equal(wakes.some((wake: any) => wake.source === 'desk-change'), false, 'three checks of a desk the model already saw are not wakes')
    assert.equal(wakes.length, 2, 'the request and its tool continuation')
    assert.equal(s.fake.requests.length, 2)
  } finally { await loop.close() }
})

test('an unprompted reply after a failed desk read never presents model prose as a verified finding', async () => {
  const s = await fixture([async () => {
    s.setReady(false); s.emit({ type: 'gap', reason: 'lost baseline' }); await s.drain()
    return message([{ type: 'text', text: JSON.stringify({ version: 1, type: 'lead-output', proactive: { finding: 'The keyboard check passed.', caveat: 'Review is still pending.', ask: 'Inspect changes', action: 'changes', options: [{ id: 'inspect', label: 'Inspect changes' }, { id: 'later', label: 'Not now' }], recommended: 'inspect' } }) }])
  }])
  const loop = exported('createLeadLoop')(s.options)
  try {
    await loop.request({ ...input, proactive: true, wakeSource: 'schedule' })
    const reply = s.journal.state.messages.at(-1)!
    assert.match(reply.proactive!.finding, /^Unverified report:/)
    assert.match(reply.proactive!.caveat, /could not verify/)
    assert.match(reply.text, /The keyboard check passed/)
    assert.equal(s.journal.state.wakes[0]!.source, 'schedule')
  } finally { await loop.close() }
})

for (const source of ['schedule', 'trigger'] as const) test(`a ${source} wake preserves the model's validated three-part report`, async () => {
  const report = { finding: 'The keyboard check failed on the current head.', caveat: 'The remaining checks are still running.', ask: 'Inspect changes', action: 'changes', options: [{ id: 'inspect', label: 'Inspect changes' }, { id: 'later', label: 'Not now' }], recommended: 'inspect' }
  const s = await fixture([message([{ type: 'text', text: JSON.stringify({ version: 1, type: 'lead-output', proactive: report }) }])])
  const loop = exported('createLeadLoop')(s.options)
  try {
    await loop.request({ ...input, proactive: true, wakeSource: source })
    assert.deepEqual(s.journal.state.messages.at(-1)?.proactive, { ...report, startsMarked: true })
    assert.equal(s.journal.state.messages.at(-1)?.text, [report.finding, report.caveat, report.ask].join('\n'))
    assert.equal(s.records.filter(record => record.type === 'wake').length, 1)
  } finally { await loop.close() }
})

test('an automatic wake without a proactive envelope stays silent', async () => {
  const s = await fixture([message([{ type: 'text', text: 'An unsupported claim from the model.' }])])
  const loop = exported('createLeadLoop')(s.options)
  try {
    const result = await loop.request({ ...input, proactive: true, wakeSource: 'schedule' })
    assert.deepEqual(said(s), [])
    assert.equal(result.text, undefined)
    assert.equal(s.journal.state.wakes[0]!.decision, 'silent')
    assert.equal(s.records.filter(record => record.type === 'wake').length, 1)
  } finally { await loop.close() }
})

test('a desk notice outside the model-wake filter costs no turn and leaves no ledger row (#2172)', async () => {
  const s = await fixture([message([{ type: 'text', text: 'I am reading the desk.' }])])
  const loop = exported('createLeadLoop')(s.options)
  try {
    await loop.request(input)
    s.emit({ type: 'notice', team: null, text: 'A desk notice' }); await s.drain(); await s.tick(); await loop.idle()
    assert.equal(s.journal.state.wakes.length, 1, 'only the request')
    assert.equal(s.fake.requests.length, 1)
    assert.equal(s.records.filter(record => record.type === 'wake').length, 1)
  } finally { await loop.close() }
})

test('a person tool continuation stays a person reply when a notice coalesces with it', async () => {
  const s = await fixture([
    message([{ type: 'text', text: 'I will read the catalog.' }, tool('catalog', 'flow_catalog', { root: contract.project.path })], { stop_reason: 'tool_use' }),
    message([{ type: 'text', text: 'The catalog has nothing for this goal yet.' }]),
  ])
  const loop = exported('createLeadLoop')(s.options)
  try {
    await s.approve(); await loop.request({ ...input, wakeSource: 'person' })
    s.emit({ type: 'notice', team: null, text: 'Desk notice' }); await s.drain(); await s.tick(); await loop.idle()
    assert.deepEqual(said(s), ['I will read the catalog.', 'The catalog has nothing for this goal yet.'])
    assert.ok(s.journal.state.messages.every(message => !message.proactive))
    assert.ok(s.journal.state.wakes.every(wake => wake.source === 'person'))
    assert.equal(s.records.filter(record => record.type === 'wake').length, 2)
  } finally { await loop.close() }
})

test('a person whose turn ends in the quiet marker is answered all the same', async () => {
  const s = await fixture([
    message([tool('catalog', 'flow_catalog', { root: contract.project.path })], { stop_reason: 'tool_use' }),
    message([{ type: 'text', text: lead.LEAD_QUIET }]),
    async request => {
      const latest = JSON.stringify(JSON.parse(request.body).messages.at(-1).content)
      return message([{ type: 'text', text: latest.includes('has no reply yet') ? 'I read the catalog; nothing fits yet.' : 'unprompted' }])
    },
  ])
  const loop = exported('createLeadLoop')(s.options)
  try {
    await s.approve(); await s.journal.appendMessage('ask', 'What is in the catalog?', 'person')
    await loop.request({ ...input, wakeSource: 'person' })
    s.emit({ type: 'notice', team: null, text: 'Desk notice' }); await s.drain(); await s.tick(); await loop.idle()
    assert.deepEqual(said(s), ['I read the catalog; nothing fits yet.'])
    assert.equal(s.fake.requests.length, 3, 'one more request, only once')
  } finally { await loop.close() }
})

test('the quiet marker stays quiet once the person has their reply', async () => {
  const s = await fixture([message([{ type: 'text', text: lead.LEAD_QUIET }])])
  const loop = exported('createLeadLoop')(s.options)
  try {
    await s.approve(); await s.journal.appendMessage('ask', 'Status?', 'person')
    await s.journal.appendReply('Running.')
    await loop.request({ ...input, wakeSource: 'person' })
    assert.deepEqual(said(s), ['Running.'])
    assert.equal(s.fake.requests.length, 1)
  } finally { await loop.close() }
})

test('a quiet reply that proposes a plan is an answer, and asks nothing more', async () => {
  const s = await fixture([message([{ type: 'text', text: JSON.stringify({ version: 1, type: 'lead-output', text: lead.LEAD_QUIET, plan: contract }) }])])
  const loop = exported('createLeadLoop')(s.options)
  try {
    await s.journal.appendMessage('ask', 'Plan the fix.', 'person')
    await loop.request({ ...input, wakeSource: 'person' })
    assert.equal(s.fake.requests.length, 1)
    assert.ok(s.journal.state.cards.some(card => card.type === 'plan'))
  } finally { await loop.close() }
})

test('a quiet reply whose only card is a summary the host never offers is still asked to answer', async () => {
  const summary = { version: 1, id: 'model-result', revision: 1, type: 'result', contractDigest: contract.digest, outcome: 'reviewed', summary: 'All passed', assertions: [], budget: {
    version: 1, revision: 1, caps: contract.caps, leadUsdMicros: 0, workerUsdMicros: 0, reservedUsdMicros: 0, roundsAdmitted: 0, spend: 'known', stop: null } }
  const s = await fixture([
    message([{ type: 'text', text: JSON.stringify({ version: 1, type: 'lead-output', text: lead.LEAD_QUIET, cards: [summary] }) }]),
    message([{ type: 'text', text: 'The checks passed; nothing is pushed yet.' }]),
  ])
  const loop = exported('createLeadLoop')(s.options)
  try {
    await s.approve(); await s.journal.appendMessage('ask', 'Did it pass?', 'person')
    await loop.request({ ...input, wakeSource: 'person' })
    assert.equal(s.fake.requests.length, 2)
    assert.deepEqual(said(s), ['The checks passed; nothing is pushed yet.'])
    assert.ok(!s.journal.state.cards.some(card => card.id === 'model-result'))
  } finally { await loop.close() }
})

// Real preview tokens are UUIDs: any other value under a `token` field is credential-shaped and withheld before sending.
const previewToken = '123e4567-e89b-42d3-a456-426614174000' // hd-secrets-ok: a flow preview's UUID, not a credential
for (const coalesced of [false, true]) test(`a two-step goal starts step 2 through a desk-woken preview continuation${coalesced ? ' with another desk change' : ''}`, async () => {
  const s = await fixture([message(), message([tool('preview-second', 'flow_preview', {
    root: contract.project.path, source: lead.leadReviewedResultSource,
  })], { stop_reason: 'tool_use' }), async request => {
    const latest = JSON.parse(request.body).messages.at(-1).content
    const preview = latest.find((block: any) => block.type === 'tool_result' && block.tool_use_id === 'preview-second' && !block.is_error)
    return preview && JSON.parse(preview.content).token === previewToken
      ? message([tool('start-second', 'flow_start_goal', startCall().params)], { stop_reason: 'tool_use' })
      : message()
  }])
  const second = { ...contract.steps[0]!, id: 'second' }
  const two = protocol.parseLeadAcceptanceContract({ ...contract, steps: [...contract.steps, second] })
  await s.journal.offerCard({ version: 1, id: 'plan', revision: 1, type: 'plan', contractDigest: two.digest, contract: two })
  await s.journal.decideCard({ version: 1, cardId: 'plan', cardType: 'plan', expectedRevision: 1, contractDigest: two.digest, choice: 'approve' }, 1000)
  const tools = exported('createLeadTools')({ ...s.options, now: s.options.clock.now, synchronized: () => true })
  await tools.execute(startCall()); s.setEvidence({ ...spendEvidence(), reviews: [] })
  const resolve = s.options.resolveTool, call = s.options.desk.call
  const readings: string[] = []
  s.options.readEvidence = async (runId: string) => { readings.push(runId); return { ...spendEvidence(), runId, reviews: [] } }
  s.options.resolveTool = async (request: any) => ({ ...await resolve(request), stepId: 'second', start: second, predecessor: { runId: 'run-1', ready: true } })
  s.options.desk.call = async (method: string, params: unknown) => method === 'flow/preview' ? { token: previewToken }
    : method === 'flow/start-goal' ? { id: 'run-2', goal: 'team-2', rounds: [{ n: 1 }], state: 'running' } : call(method, params)
  const loop = exported('createLeadLoop')(s.options)
  try {
    await loop.request(input)
    s.emit({ type: 'run.changed', run: 'run-1' }); await s.drain(); await s.tick(); await loop.idle()
    if (coalesced) { s.emit({ type: 'run.changed', run: 'run-1' }); await s.drain() }
    await s.tick(); await loop.idle()
    assert.equal(s.journal.state.steps[1]!.state, 'started', 'the latest user turn must retain the correlated preview result')
    assert.equal(s.journal.state.runs[1]!.runId, 'run-2')
    assert.equal(s.fake.requests.length, 3)
    assert.deepEqual(readings.slice(-2), ['run-2', 'run-1'], 'the active step gets its evidence read before the older acceptance wait')
  } finally { await loop.close() }
})

test('desk events during a slow evidence refresh coalesce into one following batch', async () => {
  const s = await fixture([message()])
  await s.approve()
  const tools = exported('createLeadTools')({ ...s.options, now: s.options.clock.now, synchronized: () => true })
  await tools.execute(startCall()); s.setEvidence({ ...spendEvidence(), reviews: [] })
  const read = s.options.readEvidence
  let hold = false, reads = 0, release: (() => void) | undefined
  s.options.readEvidence = async () => {
    reads++
    if (hold) { hold = false; await new Promise<void>(resolve => { release = resolve }) }
    return read()
  }
  const loop = exported('createLeadLoop')(s.options)
  try {
    await loop.request(input); reads = 0; hold = true
    const changed = () => s.emit({ type: 'seat.changed', team: 'team-1' })
    changed(); await s.drain(); await s.tick()
    assert.ok(release, 'the evidence read is in flight')
    for (let i = 0; i < 20; i++) { changed(); await s.drain(); await s.tick() }
    release(); await loop.idle(); await s.tick(); await loop.idle()
    assert.ok(reads <= 2, `a burst during a slow read needs at most two refreshes, got ${reads}`)
    assert.equal(s.fake.requests.length, 1, 'seat activity without an actionable change costs no model turn')
  } finally { release?.(); await loop.close() }
})

test('a tool continuation reuses the preceding fresh observation until a desk event arrives', async () => {
  const s = await fixture([message([tool('catalog', 'flow_catalog', { root: contract.project.path })], { stop_reason: 'tool_use' }), message()])
  let reads = 0
  const synced = s.options.desk.synced
  s.options.desk.synced = async () => { reads++; await synced() }
  const loop = exported('createLeadLoop')(s.options)
  try {
    await loop.request(input)
    const before = reads
    await s.tick(); await loop.idle()
    assert.equal(reads - before, 1, 'only the observation after the continuation needs another read')
    assert.equal(s.fake.requests.length, 2)
  } finally { await loop.close() }
})

test('a successful preview does not repeat the same observation before its start continuation', async () => {
  const s = await fixture([message([tool('preview', 'flow_preview', { root: contract.project.path, source: lead.leadReviewedResultSource })], { stop_reason: 'tool_use' })])
  let reads = 0
  const synced = s.options.desk.synced
  s.options.desk.synced = async () => { reads++; await synced() }
  const loop = exported('createLeadLoop')(s.options)
  try {
    await loop.request(input)
    assert.equal(reads, 1, 'a preview with no intervening desk change reuses the initial observation')
    assert.equal(s.fake.requests.length, 1)
  } finally { await loop.close() }
})

test('private activity stays busy between a tool result and its scheduled continuation then clears at idle', async () => {
  let release!: (value: ReturnType<typeof message>) => void
  const held = new Promise<ReturnType<typeof message>>(resolve => { release = resolve })
  const s = await fixture([message([tool('catalog', 'flow_catalog', { root: contract.project.path })], { stop_reason: 'tool_use' }), async () => held])
  const activity: boolean[] = []
  const loop = exported('createLeadLoop')({ ...s.options, onActivity: (busy: boolean) => { activity.push(busy) } })
  try {
    await loop.request(input)
    assert.deepEqual(activity, [true], 'the deferred tool continuation is still cancellable after the first request resolves')
    await s.tick(); await s.drain()
    assert.equal(s.fake.requests.length, 2)
    assert.deepEqual(activity, [true], 'provider retries and continuation keep the same busy interval')
    release(message())
    await loop.idle()
    assert.deepEqual(activity, [true, false])
  } finally { release(message()); await loop.close() }
})

test('closing a pending continuation clears private activity and cancels its scheduled turn', async () => {
  const s = await fixture([message([tool('catalog', 'flow_catalog', { root: contract.project.path })], { stop_reason: 'tool_use' })])
  const activity: boolean[] = []
  const loop = exported('createLeadLoop')({ ...s.options, onActivity: (busy: boolean) => { activity.push(busy) } })
  await loop.request(input)
  await loop.close(); await s.tick()
  assert.deepEqual(activity, [true, false])
  assert.equal(s.fake.requests.length, 1)
})


for (const name of ['chat_start', 'chat_send'] as const) test(`loop tools-refused fallback preserves specific ${name} uncertainty`, async () => {
  const s = await fixture([message([tool('chat', name, name === 'chat_start' ? { text: 'Inspect' } : { id: 'fixture:chat', text: 'Inspect' })], { stop_reason: 'tool_use' })])
  const original = s.options.desk.call
  let effects = 0
  s.options.desk.call = async (method: string, params: unknown) => {
    if (method === 'lead/chat/start' || method === 'lead/chat/send') { effects++; throw new Error('Lost effect response') }
    return original(method, params)
  }
  const loop = lead.createLeadLoop(s.options)
  try {
    await loop.request(input)
    assert.equal(effects, 1)
    assert.equal(s.journal.state.managementReason, 'lead-chat-effect-uncertain')
    assert.equal(s.journal.state.phase, 'waiting-for-user')
    await s.tick(); await loop.idle()
    assert.equal(effects, 1)
    assert.equal(s.fake.requests.length, 1)
  } finally { await loop.close() }
})

for (const variant of ['proposal', 'frozen contract']) test(`a new recipe-1 ${variant} is refused before a plan card`, async () => {
  const legacy = { ...contract, steps: contract.steps.map(step => ({ ...step, sourceRevision: 'recipe-1' })) }
  const s = await fixture([message([{ type: 'text', text: JSON.stringify({ version: 1, type: 'lead-output', plan: variant === 'proposal' ? legacy : contract }) }])])
  let freezes = 0
  const loop = exported('createLeadLoop')({ ...s.options, freezePlan: async () => { freezes++; return legacy } })
  try {
    await loop.request(input)
    assert.equal(s.journal.state.cards.some(card => card.type === 'plan'), false)
    assert.equal(loop.state.reason, 'lead-plan-refused')
    assert.equal(freezes, variant === 'proposal' ? 0 : 1)
    assert.equal(s.calls.some(call => call.method === 'flow/start-goal'), false)
  } finally { await loop.close() }
})

test('a Team stage-only change reaches a wake observation and an unchanged stage stays quiet', async () => {
  const s = await fixture([message([tool('start', 'flow_start_goal', startCall().params)], { stop_reason: 'tool_use' }), message(), message()])
  const loop = exported('createLeadLoop')(s.options)
  try {
    await s.approve(); s.setEvidence({ ...spendEvidence(), reviews: [] }); await loop.request(input)
    const stage = (value: string) => {
      s.setSnapshot({ teams: [{ goal: { id: 'team-1' }, stage: value }], runs: [], boards: [], seats: [], approvals: [], reviews: [], waiting: [] })
      s.emit({ type: 'team.changed', team: 'team-1', activity: 'working', sentence: 'Work', stage: value })
    }
    const requests = s.fake.requests.length
    stage('you-answer'); await s.drain(); await s.tick(); await loop.idle()
    assert.equal(s.fake.requests.length, requests + 1)
    assert.match(s.fake.requests.at(-1).body, /Team stages:.*you-answer/)
    stage('you-answer'); await s.drain(); await s.tick(); await loop.idle()
    assert.equal(s.fake.requests.length, requests + 1)
  } finally { await loop.close() }
})

test('ordinary chat working and queued transitions stay quiet, while person waits and completion wake', async () => {
  const s = await fixture(Array.from({ length: 8 }, () => message([{ type: 'text', text: 'Acknowledged.' }])))
  const activity: boolean[] = []
  s.options.onActivity = (busy: boolean) => activity.push(busy)
  const loop = exported('createLeadLoop')(s.options)
  const change = async (stage: string) => {
    s.emit({ type: 'chat.changed', id: 'fixture:chat', project: contract.project.path,
      state: stage.startsWith('you-') ? 'waiting' : stage === 'working' ? 'running' : 'idle', stage })
    await s.drain(); await s.tick(); await loop.idle()
  }
  try {
    await loop.request({ ...input, conversation: true })
    const initial = s.fake.requests.length
    activity.length = 0
    for (const stage of ['working', 'queued', 'working']) await change(stage)
    assert.equal(s.fake.requests.length, initial, 'background activity never pays for a model turn')
    assert.ok(!activity.includes(true), 'background stages do not schedule a model wake')
    await change('idle')
    assert.equal(s.fake.requests.length, initial + 1, 'finishing work wakes once')
    await change('you-answer')
    assert.equal(s.fake.requests.length, initial + 2, 'a new person wait wakes')
    await change('working')
    assert.equal(s.fake.requests.length, initial + 2, 'returning to work stays quiet')
    await change('queued'); await change('working')
    assert.equal(s.fake.requests.length, initial + 2)
    loop.poke(); await s.drain(); await s.tick(); await loop.idle()
    assert.equal(s.fake.requests.length, initial + 2, 'quiet stage changes do not become delayed fingerprint wakes')
  } finally { await loop.close() }
})

test('a repeated Team stage refreshes observations without scheduling a model wake', async () => {
  const s = await fixture([message([tool('start', 'flow_start_goal', startCall().params)], { stop_reason: 'tool_use' }), message(), message()])
  const activity: boolean[] = []
  s.options.onActivity = (busy: boolean) => activity.push(busy)
  const loop = exported('createLeadLoop')(s.options)
  try {
    await s.approve(); s.setEvidence({ ...spendEvidence(), reviews: [] }); await loop.request(input)
    s.setSnapshot({ teams: [{ goal: { id: 'team-1' }, stage: 'you-answer' }], runs: [], boards: [], seats: [], approvals: [], reviews: [], waiting: [] })
    s.emit({ type: 'team.changed', team: 'team-1', stage: 'you-answer', activity: 'needs-you', sentence: 'Work' })
    await s.drain(); await s.tick(); await loop.idle()
    const requests = s.fake.requests.length
    activity.length = 0
    const checked = loop.state.wakes.checked
    s.emit({ type: 'team.changed', team: 'team-1', stage: 'you-answer', activity: 'needs-you', sentence: 'Renamed work' })
    await s.drain(); await s.tick(); await loop.idle()
    assert.equal(loop.state.wakes.checked, checked, 'same-stage metadata never enters the model wake gate')
    assert.ok(!activity.includes(true), 'same-stage metadata is a refresh, not a model wake')
    assert.equal(s.fake.requests.length, requests)
  } finally { await loop.close() }
})

test('quiet chat cache eviction does not become a delayed wake', async () => {
  const s = await fixture([message([tool('start', 'flow_start_goal', startCall().params)], { stop_reason: 'tool_use' }), ...Array.from({ length: 4 }, () => message())])
  const loop = exported('createLeadLoop')(s.options)
  const change = async (id: string, stage: string) => {
    s.emit({ type: 'chat.changed', id, project: contract.project.path, state: stage.startsWith('you-') ? 'waiting' : 'running', stage })
    await s.drain()
  }
  try {
    await s.approve(); s.setEvidence({ ...spendEvidence(), reviews: [] }); await loop.request(input)
    await change('first', 'you-answer'); await s.tick(); await loop.idle()
    await change('first', 'working'); await s.tick(); await loop.idle()
    const requests = s.fake.requests.length
    for (let i = 0; i < 64; i++) await change(`quiet-${i}`, 'working')
    loop.poke(); await s.drain(); await s.tick(); await loop.idle()
    assert.equal(loop.state.phase, 'running', 'the clock poke exercises the active wake gate')
    assert.equal(s.fake.requests.length, requests, 'evicting a quiet chat stays quiet on the next check')
  } finally { await loop.close() }
})

for (const stage of ['working', 'queued']) test(`returning to ${stage} cancels a pending chat person wake`, async () => {
  const s = await fixture([message(), message(), message()])
  const loop = exported('createLeadLoop')(s.options)
  const change = async (value: string) => {
    s.emit({ type: 'chat.changed', id: 'fixture:chat', project: contract.project.path,
      state: value.startsWith('you-') ? 'waiting' : value === 'working' ? 'running' : 'idle', stage: value })
    await s.drain()
  }
  try {
    await loop.request({ ...input, conversation: true })
    // Establish a shown baseline before the coalesced person/work transitions.
    await change('working'); await change('idle'); await s.tick(); await loop.idle()
    const requests = s.fake.requests.length
    await change('you-answer'); await change(stage)
    await s.tick(); await loop.idle()
    assert.equal(s.fake.requests.length, requests, 'attention that cleared before its batch costs no model turn')
  } finally { await loop.close() }
})

for (const afterGap of [false, true]) test(`a first idle chat event wakes the Lead${afterGap ? ' after a gap' : ''}`, async () => {
  const s = await fixture([message(), message()])
  const loop = exported('createLeadLoop')(s.options)
  try {
    await loop.request({ ...input, conversation: true })
    if (afterGap) {
      s.emit({ type: 'chat.changed', id: 'fixture:chat', project: contract.project.path, state: 'running', stage: 'working' })
      await s.drain()
      s.emit({ type: 'gap', reason: 'lost baseline' }); await s.drain(); await loop.refresh()
      assert.equal(loop.state.synchronized, true)
    }
    const requests = s.fake.requests.length
    s.emit({ type: 'chat.changed', id: 'fixture:chat', project: contract.project.path, state: 'idle', stage: 'idle' })
    await s.drain(); await s.tick(); await loop.idle()
    assert.equal(s.fake.requests.length, requests + 1, 'the host publishes a real completion even without a remembered working event')
    assert.match(s.fake.requests.at(-1).body, /Ordinary chat states changed:.*idle/)
  } finally { await loop.close() }
})

test('Team working and queued churn stays quiet, person waits and completion wake', async () => {
  const s = await fixture([message([tool('start', 'flow_start_goal', startCall().params)], { stop_reason: 'tool_use' }), ...Array.from({ length: 6 }, () => message())])
  const loop = exported('createLeadLoop')(s.options)
  const stage = async (value: string) => {
    s.setSnapshot({ teams: [{ goal: { id: 'team-1' }, stage: value }], runs: [], boards: [], seats: [], approvals: [], reviews: [], waiting: [] })
    s.emit({ type: 'team.changed', team: 'team-1', activity: 'working', sentence: 'Work', stage: value })
    await s.drain(); await s.tick(); await loop.idle()
  }
  try {
    await s.approve(); s.setEvidence({ ...spendEvidence(), reviews: [] }); await loop.request(input)
    await stage('you-answer'); await stage('working')
    const requests = s.fake.requests.length
    const checked = loop.state.wakes.checked
    await stage('queued'); await stage('working')
    assert.equal(loop.state.wakes.checked, checked, 'background Team churn never schedules a wake check')
    loop.poke(); await s.drain(); await s.tick(); await loop.idle()
    assert.equal(s.fake.requests.length, requests, 'background Team churn cannot become a delayed fingerprint wake')
    await stage('idle')
    assert.equal(s.fake.requests.length, requests + 1, 'working to idle reports completion')
    await stage('working')
    loop.poke(); await s.drain(); await s.tick(); await loop.idle()
    assert.equal(s.fake.requests.length, requests + 1, 'idle to working stays quiet')
    await stage('queued'); await stage('idle')
    assert.equal(s.fake.requests.length, requests + 2, 'queued to idle reports completion')
    await stage('you-answer')
    assert.equal(s.fake.requests.length, requests + 3, 'new person attention wakes')
    await stage('you-review')
    loop.poke(); await s.drain(); await s.tick(); await loop.idle()
    assert.equal(s.fake.requests.length, requests + 3, 'the person predicate staying true is not a new wake')
  } finally { await loop.close() }
})

test('an initial baseline of idle chats seeds observations without a model wake', async () => {
  const s = await fixture([message(), message()])
  const original = s.options.desk.call
  s.options.desk.call = async (method: string, params: unknown) => {
    const result = await original(method, params)
    if (method === 'client/subscribe') for (const id of ['first', 'second', 'third'])
      s.emit({ type: 'chat.changed', id, project: contract.project.path, state: 'idle', stage: 'idle', baseline: true })
    return result
  }
  const loop = lead.createLeadLoop(s.options)
  try {
    await loop.request({ ...input, conversation: true })
    await s.drain(); await s.tick(); await loop.idle()
    assert.equal(s.fake.requests.length, 1, 'only the explicit person request uses the model')
  } finally { await loop.close() }
})

test('a reconnect baseline of unchanged idle chats stays quiet', async () => {
  const s = await fixture([message(), message(), message()]), loop = lead.createLeadLoop(s.options)
  const replay = async () => {
    for (const id of ['first', 'second', 'third'])
      s.emit({ type: 'chat.changed', id, project: contract.project.path, state: 'idle', stage: 'idle', baseline: true })
    await s.drain(); await s.tick(); await loop.idle()
  }
  try {
    await loop.request({ ...input, conversation: true }); await replay()
    const requests = s.fake.requests.length
    s.emit({ type: 'gap', reason: 'disconnected' }); await s.drain(); await loop.refresh()
    await replay()
    assert.equal(s.fake.requests.length, requests)
  } finally { await loop.close() }
})

test('a chat working before a gap and idle in the replay wakes once', async () => {
  const s = await fixture([message(), message(), message()]), loop = lead.createLeadLoop(s.options)
  const chat = (stage: 'working' | 'idle') => s.emit({ type: 'chat.changed', id: 'fixture:chat',
    project: contract.project.path, state: stage === 'working' ? 'running' : 'idle', stage, baseline: true })
  try {
    await loop.request({ ...input, conversation: true })
    chat('working'); await s.drain(); await s.tick(); await loop.idle()
    const requests = s.fake.requests.length
    s.emit({ type: 'gap', reason: 'disconnected' }); await s.drain(); await loop.refresh()
    chat('idle'); await s.drain(); await s.tick(); await loop.idle()
    assert.equal(s.fake.requests.length, requests + 1)
    chat('idle'); await s.drain(); await s.tick(); await loop.idle()
    assert.equal(s.fake.requests.length, requests + 1, 'the replayed completion is said once')
  } finally { await loop.close() }
})

test('a new idle chat after the baseline still wakes once', async () => {
  const s = await fixture([message(), message(), message()]), loop = lead.createLeadLoop(s.options)
  try {
    await loop.request({ ...input, conversation: true })
    s.emit({ type: 'chat.changed', id: 'baseline', project: contract.project.path, state: 'idle', stage: 'idle', baseline: true })
    await s.drain(); await s.tick(); await loop.idle()
    const requests = s.fake.requests.length
    const completed = { type: 'chat.changed', id: 'new', project: contract.project.path, state: 'idle', stage: 'idle' }
    s.emit(completed); await s.drain(); await s.tick(); await loop.idle()
    assert.equal(s.fake.requests.length, requests + 1)
    s.emit(completed); await s.drain(); await s.tick(); await loop.idle()
    assert.equal(s.fake.requests.length, requests + 1)
  } finally { await loop.close() }
})

test('a baseline chat waiting on the person wakes the Lead', async () => {
  const s = await fixture([message(), message()])
  const original = s.options.desk.call
  s.options.desk.call = async (method: string, params: unknown) => {
    const result = await original(method, params)
    if (method === 'client/subscribe') s.emit({ type: 'chat.changed', id: 'waiting', project: contract.project.path,
      state: 'waiting', stage: 'you-answer', baseline: true })
    return result
  }
  const loop = lead.createLeadLoop(s.options)
  try {
    await loop.request({ ...input, conversation: true })
    await s.drain(); await s.tick(); await loop.idle()
    assert.equal(s.fake.requests.length, 2)
    assert.match(s.fake.requests.at(-1)!.body, /Ordinary chat states changed:.*you-answer/)
  } finally { await loop.close() }
})

test('a full reconnect baseline preserves working stages while admitting new chats', async () => {
  const s = await fixture([message(), message()]), loop = lead.createLeadLoop(s.options)
  const replay = async (id: string, stage: 'working' | 'idle') => {
    s.emit({ type: 'chat.changed', id, project: contract.project.path, state: stage === 'working' ? 'running' : 'idle', stage, baseline: true })
    await s.drain()
  }
  try {
    await loop.request({ ...input, conversation: true })
    for (let i = 0; i < 64; i++) await replay(`old-${i}`, i === 0 ? 'working' : 'idle')
    await s.tick(); await loop.idle()
    const requests = s.fake.requests.length
    s.emit({ type: 'gap', reason: 'disconnected' }); await s.drain(); await loop.refresh()
    // A new snapshot entry can evict the oldest cached chat before its replay.
    await replay('new', 'idle')
    for (let i = 0; i < 63; i++) await replay(`old-${i}`, 'idle')
    await s.tick(); await loop.idle()
    assert.equal(s.fake.requests.length, requests + 1)
    assert.match(s.fake.requests.at(-1)!.body, /old-0/)
  } finally { await loop.close() }
})

test('an ordinary ask is journaled once and counted as a decision without a question mark', async () => {
  const ask = { question: 'Choose a next step', options: [{ id: 'start', label: 'Start it' }, { id: 'later', label: 'Not now' }], recommended: 'start' }
  const s = await fixture([message([{ type: 'text', text: JSON.stringify({ version: 1, type: 'lead-output', text: 'A decision.', ask }) }])])
  const loop = exported('createLeadLoop')(s.options)
  try {
    await loop.request(input)
    assert.deepEqual(s.journal.state.messages.at(-1)?.ask, { ...ask, startsMarked: true })
    assert.equal(s.journal.state.wakes.at(-1)?.decision, 'asked')
  } finally { await loop.close() }
})

test('an ask-only ordinary reply answers the person without a silent-turn retry', async () => {
  const ask = { question: 'Choose a next step', options: [{ id: 'start', label: 'Start it' }, { id: 'later', label: 'Not now' }], recommended: 'start' }
  const s = await fixture([message([{ type: 'text', text: JSON.stringify({ version: 1, type: 'lead-output', ask }) }])])
  await s.journal.appendMessage('person', 'Help me choose', 'person')
  const loop = exported('createLeadLoop')(s.options)
  try {
    const result = await loop.request(input)
    assert.equal(result.status, 'completed')
    assert.equal(s.fake.requests.length, 1)
    assert.deepEqual(s.journal.state.messages.at(-1)?.ask, { ...ask, startsMarked: true })
  } finally { await loop.close() }
})

test('a stuck-chat observation wakes once with candidates and uses the existing structured ask', async () => {
  const report = { version: 1, type: 'lead-output', proactive: { finding: 'The helper chat ran out of credit.', caveat: 'It has not finished.',
    ask: 'Move the helper work?', options: [{ id: 'retry', label: 'Retry when it resets' }, { id: 'move', label: 'Move to Agent Two' }, { id: 'stop', label: 'Stop' }], recommended: 'move' } }
  const s = await fixture([message(), message([{ type: 'text', text: JSON.stringify(report) }])])
  const loop = exported('createLeadLoop')(s.options)
  try {
    await loop.request(input)
    const incident = { chatId: 'fixture:helper', kind: 'credits', state: 'asked', attempts: 0, firstAt: 1, lastAt: 1, resetsAt: null,
      lastError: { code: 'credits', message: 'No credit' }, candidates: [{ key: 'opaque-agent', name: 'Agent Two' }] }
    const event = { type: 'chat.changed', id: 'fixture:helper', project: contract.project.path, state: 'waiting', incident } as any
    s.emit(event); await s.drain(); await s.tick(); await loop.idle()
    assert.equal(s.fake.requests.length, 2)
    assert.match(s.fake.requests[1]!.body, /Agent Two/)
    assert.match(s.fake.requests[1]!.body, /credits/)
    assert.equal(s.journal.state.messages.at(-1)?.proactive?.recommended, 'move')
    s.emit(structuredClone(event)); await s.drain(); await s.tick(); await loop.idle()
    assert.equal(s.fake.requests.length, 2, 'the same incident cannot buy a second model turn')
  } finally { await loop.close() }
})

test('a request the desk refused before sending waits as unsent, costs nothing, records a failed wake, and the next one goes', async () => {
  for (const [wireCode, reason] of [['lead-provider-refused', 'lead-request-unsent'], ['lead-provider-withheld', 'lead-request-held']] as const) {
    const s = await fixture([async () => { throw Object.assign(new Error(wireCode), { wireCode }) }, message()])
    const loop = exported('createLeadLoop')(s.options)
    try {
      const spent = s.journal.state.budget?.leadUsdMicros ?? 0
      await loop.request({ ...input, wakeSource: 'desk-change' })
      assert.equal(s.journal.state.phase, 'waiting-for-user')
      assert.equal(s.journal.state.managementReason, reason)
      assert.equal(protocol.leadStage({ kind: 'lead', state: s.journal.state.phase, pendingPersonCard: null, resultReady: false, workerApproval: false,
        checkToRun: false, waitReason: reason, requestInFlight: false, chatEffectQueued: false }).stage, 'idle', 'not sent is not waiting on the person')
      const budget = s.journal.state.budget
      assert.equal(budget?.requests.length ?? 0, 0); assert.equal(budget?.leadUsdMicros ?? 0, spent)
      assert.ok(!s.records.some(record => record.type === 'budget' && (record.event.type === 'uncertain' || record.event.type === 'write-off')))
      const wake = s.journal.state.wakes.at(-1)!
      assert.equal(wake.decision, 'failed'); assert.equal(wake.modelTurn, false)
      await s.journal.resume()
      await loop.request({ ...input, wakeSource: 'person' })
      assert.equal(s.fake.requests.length, 2)
      assert.equal(s.journal.state.managementReason, null)
    } finally { await loop.close() }
  }
})

test('a second refusal before sending in a row says so, and one that completes in between starts over', async () => {
  const refused = async () => { throw Object.assign(new Error('lead-provider-refused'), { wireCode: 'lead-provider-refused' }) }
  const s = await fixture([refused, refused, message(), refused])
  const loop = exported('createLeadLoop')(s.options)
  try {
    const reasons: (string | null)[] = []
    for (let i = 0; i < 4; i++) {
      await loop.request({ ...input, wakeSource: 'person' })
      reasons.push(s.journal.state.managementReason)
      if (s.journal.state.phase === 'waiting-for-user') await s.journal.resume()
    }
    assert.deepEqual(reasons, ['lead-request-unsent', 'lead-request-unsent-again', null, 'lead-request-unsent'])
    assert.equal(s.fake.requests.length, 4)
  } finally { await loop.close() }
})

test('a second hold of the conversation in a row says so, and one that completes in between starts over', async () => {
  const held = async () => { throw Object.assign(new Error('lead-provider-withheld'), { wireCode: 'lead-provider-withheld' }) }
  const refused = async () => { throw Object.assign(new Error('lead-provider-refused'), { wireCode: 'lead-provider-refused' }) }
  const s = await fixture([held, held, message(), held, refused, held])
  const loop = exported('createLeadLoop')(s.options)
  try {
    const reasons: (string | null)[] = []
    for (let i = 0; i < 6; i++) {
      await loop.request({ ...input, wakeSource: 'person' })
      reasons.push(s.journal.state.managementReason)
      if (s.journal.state.phase === 'waiting-for-user') await s.journal.resume()
    }
    // A different refusal in between is not the same part held again.
    assert.deepEqual(reasons, ['lead-request-held', 'lead-request-held-again', null, 'lead-request-held', 'lead-request-unsent', 'lead-request-held'])
  } finally { await loop.close() }
})

test('a wake whose request was sent and lost is recorded as failed, not as silence', async () => {
  const s = await fixture([async () => { throw new Error('lost after send') }])
  const loop = exported('createLeadLoop')(s.options)
  try {
    await loop.request({ ...input, wakeSource: 'desk-change' })
    assert.equal(s.journal.state.managementReason, 'lead-request-uncertain')
    const wake = s.journal.state.wakes.at(-1)!
    assert.equal(wake.decision, 'failed'); assert.equal(wake.modelTurn, true)
  } finally { await loop.close() }
})

// Each cause is its own wait, so the person reads what went wrong and what to do, never "the request was interrupted".
test('a failed request waits under its own cause, and one that cost nothing is recorded with a known cost of nothing', async () => {
  const unsent = (wireCode: string) => async () => { throw Object.assign(new Error(wireCode), { wireCode }) }
  const envelope = '{"type":"error","error":{"type":"api_error","message":"synthetic"}}'
  for (const [reply, reason, spent] of [
    [unsent('lead-provider-key-missing'), 'lead-request-key-missing', 'nothing'],
    [unsent('lead-provider-key-unreadable'), 'lead-request-key-unreadable', 'nothing'],
    [unsent('lead-provider-key-locked'), 'lead-request-key-locked', 'nothing'],
    [unsent('lead-provider-unreachable'), 'lead-request-unreachable', 'nothing'],
    ...(['missing', 'signed-out', 'limit', 'breach', 'failed'] as const).map(kind => [unsent(`lead-provider-agent-${kind}`), `lead-request-agent-${kind}`, 'nothing'] as const),
    [{ status: 401, processing: 'not-started', body: '' }, 'lead-request-key-refused', 'nothing'],
    [{ status: 403, processing: 'not-started', body: '' }, 'lead-request-key-refused', 'nothing'],
    [{ status: 400, processing: 'not-started', body: 'synthetic invalid request' }, 'lead-request-rejected', 'nothing'],
    [{ status: 400, processing: 'not-started', body: 'prompt is too long: 250000 tokens' }, 'lead-request-too-long', 'nothing'],
    [{ status: 404, processing: 'not-started', body: 'synthetic not found' }, 'lead-request-rejected', 'nothing'],
    // A server error may follow a request that was run: named for the person, never settled at zero.
    [{ status: 500, processing: 'not-started', body: envelope }, 'lead-request-provider-error', 'unknown'],
    [{ status: 504, body: envelope }, 'lead-request-provider-error', 'unknown'],
    [{ status: 429, processing: 'not-started', retryAfter: '600', body: '' }, 'lead-request-rate-limited', 'nothing'],
    [unsent('lead-provider-timeout'), 'lead-request-timed-out', 'unknown'],
    [{ status: 500, body: 'no evidence' }, 'lead-request-provider-error', 'unknown'],
    [{ status: 408, body: envelope }, 'lead-request-uncertain', 'unknown'],
    [async () => { throw new Error('lost after send') }, 'lead-request-uncertain', 'unknown'],
  ] as const) {
    const s = await fixture([reply as any]), loop = exported('createLeadLoop')(s.options)
    try {
      await loop.request({ ...input, wakeSource: 'person' })
      assert.equal(s.journal.state.phase, 'waiting-for-user', reason)
      assert.equal(s.journal.state.managementReason, reason)
      const wake = s.journal.state.wakes.at(-1)!, budget = s.journal.state.budget!
      assert.equal(wake.decision, 'failed', reason)
      if (spent === 'nothing') {
        // Never uncertain, never written off: the goal's allowance is untouched and the ledger says so.
        assert.equal(budget.leadUsdMicros, 0, reason); assert.equal(budget.requests.length, 0, reason)
        assert.ok(!s.records.some((record: any) => record.type === 'budget' && ['uncertain', 'write-off'].includes(record.event.type)), reason)
        assert.equal(wake.modelTurn, false, `${reason}: no model turn happened`); assert.equal(wake.usdMicros, 0, `${reason}: the cost is known`)
      } else {
        assert.ok(budget.leadUsdMicros > 0, `${reason}: the reservation is counted`)
        assert.equal(wake.modelTurn, true, reason); assert.equal(wake.usdMicros, null, `${reason}: the cost is unknown, and says so`)
      }
    } finally { await loop.close() }
  }
})

test('trying a request that was never sent again costs nothing again; trying against a failing service is counted each time', async () => {
  const unreachable = async () => { throw Object.assign(new Error('lead-provider-unreachable'), { wireCode: 'lead-provider-unreachable' }) }
  const s = await fixture([unreachable, unreachable, unreachable, unreachable]), loop = exported('createLeadLoop')(s.options)
  try {
    for (let attempt = 0; attempt < 4; attempt++) {
      await loop.request({ ...input, wakeSource: 'person' })
      assert.equal(s.journal.state.managementReason, 'lead-request-unreachable')
      assert.equal(s.journal.state.budget!.leadUsdMicros, 0, `attempt ${attempt + 1} spent nothing`)
      await s.journal.resume()
    }
  } finally { await loop.close() }
  // No retry loop exists: each try against a service that keeps failing is the person's own Resume, each one's
  // reservation is counted, and each wake says its cost is unknown.
  const failing = { status: 500, body: '{"type":"error","error":{"type":"api_error","message":"synthetic"}}' }
  const f = await fixture([failing, failing, failing]), again = exported('createLeadLoop')(f.options)
  try {
    let spent = 0
    for (let attempt = 0; attempt < 3; attempt++) {
      await again.request({ ...input, wakeSource: 'person' })
      assert.equal(f.journal.state.managementReason, 'lead-request-provider-error')
      assert.ok(f.journal.state.budget!.leadUsdMicros > spent, `attempt ${attempt + 1} is counted`)
      spent = f.journal.state.budget!.leadUsdMicros
      assert.equal(f.journal.state.wakes.at(-1)!.usdMicros, null)
      await f.journal.resume()
    }
    assert.equal(f.fake.requests.length, 3, 'one request per try, never a retry of its own')
  } finally { await again.close() }
})

test('with nobody there a wake waits with everything that changed, and goes once somebody is back', async () => {
  const s = await fixture(Array.from({ length: 4 }, () => message([{ type: 'text', text: 'Acknowledged.' }])))
  let may = false, asked = 0, compacted = 0
  s.options.context = { record: async () => {}, read: async () => null, compact: async () => { compacted++; return false }, mayWake: async () => { asked++; return may } }
  const loop = exported('createLeadLoop')(s.options)
  const turn = async () => { await s.drain(); await s.tick(); await loop.idle() }
  const change = (id: string) => s.emit({ type: 'chat.changed', id, project: contract.project.path, state: 'idle', stage: 'idle' })
  try {
    await loop.request({ ...input, conversation: true })
    const answered = s.fake.requests.length, wakes = s.journal.state.wakes.length
    assert.equal(asked, 0, 'a message of the person is answered without asking')
    change('fixture:one'); await turn()
    change('fixture:two'); await turn()
    loop.poke(); await turn()
    assert.equal(s.fake.requests.length, answered, 'nothing is sent to the agent')
    assert.equal(compacted, 0, 'and nothing is summed up by it either')
    assert.equal(s.journal.state.wakes.length, wakes, 'a wake that has not happened leaves no row')
    may = true
    loop.refreshSoon(); await turn()
    assert.equal(s.fake.requests.length, answered + 1, 'one wake for all of it')
    const said = JSON.stringify(s.fake.requests.at(-1))
    assert.ok(said.includes('fixture:one') && said.includes('fixture:two'), 'and it hears of both')
  } finally { await loop.close() }
})

test('what the person asked for is finished with nobody there, and an answer that cannot be read keeps the Lead asleep', async () => {
  const s = await fixture([message([tool('look', 'desk_summary', {})], { stop_reason: 'tool_use' }), message([{ type: 'text', text: 'Two chats are done.' }]), message([{ type: 'text', text: 'Woken.' }])])
  s.options.context = { record: async () => {}, read: async () => null, mayWake: async () => { throw new Error('unreadable') } }
  const loop = exported('createLeadLoop')(s.options)
  try {
    await loop.request({ ...input, conversation: true, wakeSource: 'person' })
    await s.drain(); await s.tick(); await loop.idle()
    assert.equal(s.fake.requests.length, 2, 'the tool result went back and the answer came')
    s.emit({ type: 'chat.changed', id: 'fixture:one', project: contract.project.path, state: 'idle', stage: 'idle' })
    await s.drain(); await s.tick(); await loop.idle()
    assert.equal(s.fake.requests.length, 2)
  } finally { await loop.close() }
})

test('#2172: the minute tick over an unchanged desk records no wake, while a desk change the gate lets pass records one wake', async () => {
  const s = await fixture([message([tool('start', 'flow_start_goal', startCall().params)], { stop_reason: 'tool_use' }), message(), message(), message()])
  const loop = exported('createLeadLoop')(s.options)
  try {
    await s.approve(); s.setEvidence({ ...spendEvidence(), reviews: [] }); await loop.request({ ...input, wakeSource: 'person' })
    // The request's tool continuation runs first, and the first look at the started run: both are wakes with a cause.
    await s.drain(); await s.tick(); await loop.idle()
    loop.poke(); await s.drain(); await s.tick(); await loop.idle()
    assert.equal(loop.state.phase, 'running')
    const before = s.journal.state.wakes.length
    for (let minute = 1; minute <= 3; minute++) { loop.poke(); await s.drain(); await s.tick(); await loop.idle() }
    assert.equal(s.journal.state.wakes.length, before, 'three ticks that found nothing left no row')
    // The Team turns to the person: the look finds a change, and that wake is one row.
    s.setSnapshot({ teams: [{ goal: { id: 'team-1' }, stage: 'you-answer' }], runs: [], boards: [], seats: [], approvals: [], reviews: [], waiting: [] })
    s.emit({ type: 'team.changed', team: 'team-1', stage: 'you-answer', activity: 'needs-you', sentence: 'Work' })
    await s.drain(); await s.tick(); await loop.idle()
    const added = s.journal.state.wakes.slice(before)
    assert.equal(added.length, 1, 'the desk change is one row')
    assert.equal(added[0]!.source, 'desk-change')
    // Evidence that reached the desk with no run or card event (a check a person ran) keeps its one row on purpose: the
    // host's publication walk waits on it as the sign the child read the desk again.
    loop.refreshSoon(); await s.drain(); await s.tick(); await loop.idle()
    assert.equal(s.journal.state.wakes.length, before + 2, 'the evidence change is one row')
  } finally { await loop.close() }
})

test('#2172: prose notices and a team change that wakes nothing add no row to the wake ledger', async () => {
  const s = await fixture([message([tool('start', 'flow_start_goal', startCall().params)], { stop_reason: 'tool_use' }), message(), message(), message()])
  const loop = exported('createLeadLoop')(s.options)
  try {
    await s.approve(); s.setEvidence({ ...spendEvidence(), reviews: [] }); await loop.request({ ...input, wakeSource: 'person' })
    await s.drain(); await s.tick(); await loop.idle()
    loop.poke(); await s.drain(); await s.tick(); await loop.idle()
    assert.equal(loop.state.phase, 'running')
    const before = s.journal.state.wakes.length
    for (let n = 1; n <= 5; n++) {
      s.emit({ type: 'notice', team: null, text: `Ordinary activity ${n}` }); await s.drain(); await s.tick(); await loop.idle()
    }
    s.emit({ type: 'team.changed', team: 'team-1', activity: 'working', sentence: 'Work', stage: 'working' }); await s.drain(); await s.tick(); await loop.idle()
    assert.equal(s.journal.state.wakes.length, before, 'a chatty run leaves the ledger as it was')
  } finally { await loop.close() }
})

for (const stale of [null, 'reserve', 'send', 'full-turn'] as const) test(`two simultaneous worker completions yield to the person's queued turn${stale ? ` (${stale})` : ''}`, async () => {
  const s = await fixture([message(), message(), message()])
  await s.approve()
  await exported('createLeadTools')({ ...s.options, now: s.options.clock.now, synchronized: () => true }).execute(startCall())
  s.setEvidence({ ...spendEvidence(), reviews: [] })
  const run = { id: 'run-1', goal: 'team-1', state: 'running', operations: [], rounds: [{ n: 1, role: 'implement', state: 'running', cards: [1, 2, 3] }] }
  const call = s.options.desk.call
  s.options.desk.call = (method: string, params: unknown) => method === 'flow/execution' ? run : call(method, params)
  const snapshot = (done: boolean, reopened = false) => ({ teams: [], runs: [run], boards: [{ id: 'team-1', channel: [], intents: [
    ...[1, 2].map(id => ({ id, state: done && !(reopened && id === 1) ? 'done' : 'open', ...(done ? { workerCompletion: `notice-${id}` } : {}) })),
    { id: 3, state: 'done' }, { id: 99, state: 'done', workerCompletion: 'other-run' },
  ] }], seats: [], approvals: [], reviews: [], waiting: [] })
  s.setSnapshot(snapshot(false))
  const loop = exported('createLeadLoop')(s.options)
  try {
    await loop.request(input)
    s.setSnapshot(snapshot(true))
    for (const card of [1, 2]) s.emit({ type: 'card.changed', team: 'team-1', card, state: 'done' })
    await s.drain()
    const rawSend = s.fake.send.bind(s.fake)
    let refused = false
    s.options.messages.transport.send = async (request: any) => {
      if (stale === 'send' && !refused && request.body.includes('Desk record: worker cards finished')) {
        refused = true
        s.setSnapshot(snapshot(true, true))
        throw Object.assign(new Error('card reopened'), { wireCode: 'lead-completion-stale' })
      }
      return rawSend(request)
    }
    if (stale === 'reserve') {
      const update = s.journal.updateBudget.bind(s.journal)
      s.journal.updateBudget = (event, ...rest) => {
        if (!refused && event.type === 'reserve' && event.workerCompletions) {
          refused = true
          s.setSnapshot(snapshot(true, true))
          return Promise.reject(Object.assign(new Error('card reopened'), { wireCode: 'lead-completion-stale' }))
        }
        return update(event, ...rest)
      }
    }
    const content = Array.from({ length: stale === 'full-turn' ? 64 : 1 }, () => ({ type: 'text', text: 'Answer this question first.' }))
    const person = loop.request({ ...input, wakeSource: 'person', messages: [{ role: 'user', content }] })
    await s.tick(); await person; await loop.idle(); await s.tick(); await loop.idle()
    const answer = s.fake.requests[1].body
    assert.ok(answer.includes('Answer this question first.'))
    assert.equal(answer.includes('Desk record: worker cards finished'), !stale)
    assert.equal(s.fake.requests.length, stale ? 3 : 2)
    if (stale) {
      const last = JSON.parse(s.fake.requests[2].body).messages.at(-1).content
      const notice = last.find((block: any) => block.text?.startsWith('Desk record: worker cards finished'))
      assert.match(notice.text, /"card":2/)
      if (stale === 'full-turn') assert.match(notice.text, /"card":1/)
      else assert.doesNotMatch(notice.text, /"card":1/)
    }
    assert.equal(refused, stale === 'reserve' || stale === 'send')
    assert.deepEqual(s.journal.state.workerCompletions.map(notice => notice.id), stale === 'reserve' || stale === 'send' ? ['notice-2'] : ['notice-1', 'notice-2'])
    const reservations = s.records.flatMap(record => record.type === 'budget' && record.event.type === 'reserve' && record.event.workerCompletions ? [record.event] : [])
    assert.equal(reservations.length, stale === 'send' ? 2 : 1)
  } finally { await loop.close() }
})

test('an uncapped finished run offers a reviewed result with unreadable worker spend', async t => {
  const s = await fixture([message([tool('start', 'flow_start_goal', startCall().params)], { stop_reason: 'tool_use' })],
    { ...contract.caps, usdMicros: protocol.LEAD_LIMITS.maxUsdMicros })
  await s.approve()
  s.setEvidence({ ...evidence(), spendComplete: false })
  const loop = exported('createLeadLoop')(s.options)
  t.after(() => loop.close())
  await loop.request(input)
  assert.equal(s.journal.state.budget!.caps.usdMicros, protocol.LEAD_LIMITS.maxUsdMicros)
  assert.equal(s.journal.state.budget!.spend, 'unknown')
  assert.equal(loop.state.acceptance[0].result.status, 'reviewed')
  const card = s.journal.state.cards.find(card => card.type === 'result')!
  assert.ok(card)
  await s.journal.decideCard({ version: 1, cardId: card.id, cardType: 'result', expectedRevision: card.revision, contractDigest: contract.digest, choice: 'accept' })
  assert.equal(loop.state.phase, 'accepted')
})
