import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdir, writeFile, symlink, link } from 'node:fs/promises'
import { join } from 'node:path'
import { readChecks } from '../src/evidence/checks-file.js'
import { tempDir } from './scratch.js'
import { makeRepo } from './fixtures/evidence-desk.js'
import { LeadPersonActions } from '../src/lead/person-actions.js'
import { initialLeadState, reduceLeadRecord } from '@harnessdesk/lead'
import { leadApprovalCards } from '../src/lead/projection.js'

const digest = 'a'.repeat(64)
const rig = (role = 'review') => {
  const approval = { type: 'permission', id: 'approval', sessionId: 'session', requestedAt: 1, summary: 'mcp__harnessdesk__git_log', options: [
    { id: 'allow-once', label: 'Allow once', intent: 'approve' }, { id: 'always', label: 'Always', intent: 'approveAlways' }, { id: 'deny', label: 'Deny', intent: 'deny' },
  ] }
  const record = { runtime: 'fixture', session: { id: 'session' }, approvals: new Map([['approval', approval]]) }
  const state = { ...initialLeadState(), phase: 'running', contract: { digest, assertions: [] }, runs: [{ runId: 'run', teamId: 'team', correlationId: 'start' }], steps: [{ state: 'started', attemptId: 'start' }] }
  const calls: { method: string; params: any }[] = []
  const seat = { role, closed: null, session: { runtime: 'fixture', sessionId: 'session' }, board: 'team' }
  const actions = new LeadPersonActions({ get state() { return state } } as never, {
    registry: { all: () => [record] }, async call(method: string, params: any) { calls.push({ method, params }); record.approvals.delete(params.approvalId) },
  } as never, { seats: { all: () => [seat] } } as never, async value => { if (String(value).includes('synthetic-secret')) throw Error('secret') })
  return { actions, calls, approval, record, seat, state }
}

test('owned worker cards name their role and request, and only once/deny options reach the normal responder', async () => {
  for (const role of ['implement', 'review']) for (const choice of ['yes-once', 'no'] as const) {
    const s = rig(role), [action] = await s.actions.read()
    assert.ok(action?.kind === 'worker-approval')
    assert.equal(action.role, role === 'implement' ? 'implementer' : 'code reviewer')
    assert.match(leadApprovalCards([action], digest)[0]!.summary, /mcp__harnessdesk__git_log/)
    assert.deepEqual(action.choices, ['yes-once', 'no'])
    await s.actions.perform({ id: action.id, contractDigest: digest, choice })
    assert.deepEqual(s.calls, [{ method: 'approval/respond', params: { runtime: 'fixture', sessionId: 'session', approvalId: 'approval', decision: { type: 'option', optionId: choice === 'yes-once' ? 'allow-once' : 'deny' } } }])
    await assert.rejects(s.actions.perform({ id: action.id, contractDigest: digest, choice }), { wireCode: 'lead-card-stale' })
  }
})

test('a yes that lasts is not offered as yes once: it is answered where the request stands', async () => {
  for (const lasts of ['turn', 'conversation', 'project'] as const) {
    const s = rig()
    s.approval.options = [{ id: 'allow', label: 'Allow for longer', intent: 'approve', lasts }, { id: 'deny', label: 'Deny', intent: 'deny' }] as never
    const [action] = await s.actions.read()
    assert.ok(action?.kind === 'worker-approval')
    assert.deepEqual(action.choices, ['no'])
  }
})

test('approval descriptions are bounded and screened before truncation; hidden requests cannot be granted', async () => {
  for (const secret of ['synthetic-secret', 'sk-ant-synthetic-key', 'Authorization: Bearer demo-value', 'ghp_' + 'a'.repeat(36)]) {
    const s = rig(); s.approval.summary = `read ${'x'.repeat(300)} ${secret}`
    const [action] = await s.actions.read()
    assert.ok(action?.kind === 'worker-approval')
    assert.ok(action.request.length <= 240)
    assert.ok(!JSON.stringify(action).includes(secret))
    assert.deepEqual(action.choices, ['no'])
    await assert.rejects(s.actions.perform({ id: action.id, contractDigest: digest, choice: 'yes-once' }))
    assert.deepEqual(s.calls, [])
  }
  const s = rig(); s.approval.summary = `read\n${'x'.repeat(300)}`
  const [action] = await s.actions.read()
  assert.ok(action?.kind === 'worker-approval'); assert.ok(action.request.length <= 240); assert.ok(!action.request.includes('\n'))
})

test('changed approvals, changed contracts and unowned or closed seats refuse person actions', async () => {
  const s = rig(), [action] = await s.actions.read(); assert.ok(action)
  await assert.rejects(s.actions.perform({ id: action.id, contractDigest: 'b'.repeat(64), choice: 'yes-once' }), { wireCode: 'lead-card-stale' })
  s.approval.summary = 'another command'
  await assert.rejects(s.actions.perform({ id: action.id, contractDigest: digest, choice: 'yes-once' }), { wireCode: 'lead-card-stale' })
  s.seat.board = 'another-team'; assert.deepEqual(await s.actions.read(), [])
  assert.deepEqual(s.calls, [])
})

test('requests with undisplayed text offer only No and direct the person to the desk', async () => {
  for (const summary of ['x'.repeat(241), 'read\nfiles', 'read \u202efiles']) {
    const s = rig(); s.approval.summary = summary
    const [action] = await s.actions.read()
    assert.ok(action?.kind === 'worker-approval')
    assert.deepEqual(action.choices, ['no'])
    assert.match(action.request, /full request is on the desk/)
    await assert.rejects(s.actions.perform({ id: action.id, contractDigest: digest, choice: 'yes-once' }))
    assert.deepEqual(s.calls, [])
  }
})

test('undisplayed permission scope and oversized file content cannot receive an affirmative', async () => {
  for (const details of [{ filesystem: ['/workspace/demo'] }, { network: ['example.com'] }, { type: 'fileChange', changes: [{ path: 'demo.ts', kind: { type: 'add' }, diff: 'x'.repeat(8001) }] }]) {
    const s = rig(); Object.assign(s.approval, details)
    const [action] = await s.actions.read()
    assert.ok(action?.kind === 'worker-approval')
    assert.deepEqual(action.choices, ['no'])
    assert.match(action.request, /full request is on the desk/)
  }
})

test('a worker’s request that leaves out what it does offers only No, and a move says both its ends', async () => {
  const change = (over: object = {}) => ({ path: 'demo.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-a\n+b', ...over })
  const read = async (details: object) => {
    const s = rig(); Object.assign(s.approval, details)
    const [action] = await s.actions.read()
    assert.ok(action?.kind === 'worker-approval')
    return action
  }
  const run = { asks: 'command', summary: 'Tidy the folder', command: 'rm -rf build', cwd: '/workspace/demo' }
  for (const details of [{ type: 'command', command: '(unknown command)', unsaid: true, cwd: '/workspace/demo', actions: [] }, { type: 'fileChange', changes: [] }, { type: 'fileChange', changes: [change({ diff: '' })] }, { type: 'fileChange', changes: [change({ diff: '@@ -1 +1 @@\n' })] },
    { type: 'command', command: 'pnpm test', actions: [] }, { ...run, command: undefined }, { ...run, cwd: undefined }, { ...run, command: `echo ${'x'.repeat(8001)}` }, { ...run, command: 'echo synthetic-secret' },
    { unsaid: 'input' }, { facts: [{ label: 'Also', value: '3 more inputs are not shown here', full: 'Step 13: a' }] }]) {
    const action = await read(details)
    assert.deepEqual(action.choices, ['no'])
    assert.match(action.request, /full request is on the desk/)
  }
  // A command asked as a permission is a command: its line and its folder are under its sentence.
  const tidy = await read(run)
  assert.deepEqual([tidy.request, tidy.details, tidy.choices], ['Tidy the folder', 'Command: rm -rf build\nWorking folder: /workspace/demo', ['yes-once', 'no']])
  // So is what a tool is given. One that is cut, or a secret, leaves only No.
  const fetched = { summary: 'Fetch https://example.com/docs', facts: [{ label: 'Prompt', value: 'What changed?\nName the version.' }, { label: 'Filter', value: '(none)' }] }
  const fetch = await read(fetched)
  assert.deepEqual([fetch.request, fetch.details, fetch.choices], ['Fetch https://example.com/docs', 'Prompt: "What changed?\\nName the version."\nFilter: (none)', ['yes-once', 'no']])
  for (const [label, value, full = undefined] of [['Prompt', 'What…', 'What changed?'], ['Password', 'kite-blue'], ['Prompt', 'synthetic-secret'], ['Prompt', `Use ghp_${'a'.repeat(36)}`], ['Command', 'rm -rf build'], ['Prompt', 'a\u202eb']] as const) {
    const action = await read({ ...fetched, facts: [...fetched.facts, { label, value, ...(full ? { full } : {}) }] })
    assert.deepEqual([action.choices, action.details], [['no'], undefined], label)
    assert.match(action.request, /full request is on the desk/)
  }
  // A change to a file asked as a permission: its lines are not on this card, so there is no Yes, with them in the request or not.
  for (const details of [{ facts: [{ label: 'File', value: 'demo.ts' }] }, { facts: [{ label: 'File 1', value: 'demo.ts' }, { label: 'File 2', value: 'other.ts' }] }, { facts: [{ label: 'File', value: 'demo.ts' }], changes: [change()] }, { changes: [change()] }, { summary: 'Save an issue', facts: [{ label: 'Body', value: 'Notes:\nPIN: 481516' }] }]) {
    const action = await read({ summary: 'Edit demo.ts', ...details })
    assert.deepEqual([action.choices, action.details], [['no'], undefined], JSON.stringify(details))
  }
  for (const [kind, diff, request] of [['delete', '', 'delete demo.ts'], ['delete', 'old\n', 'delete demo.ts'], ['add', 'new\n', 'create demo.ts'], ['add', '', 'create demo.ts'], ['update', '@@ -1 +1 @@\n-a\n+b', 'change demo.ts']] as const) {
    const one = await read({ type: 'fileChange', changes: [change({ kind: { type: kind }, diff })] })
    assert.deepEqual([one.request, one.details, one.choices], [request, diff || undefined, ['yes-once', 'no']], request)
  }
  const moved = await read({ type: 'fileChange', changes: [change({ kind: { type: 'update', movePath: 'other.ts' } })] })
  assert.deepEqual([moved.request, moved.choices], ['change demo.ts and move it to other.ts', ['yes-once', 'no']])
  assert.equal((await read({ type: 'fileChange', changes: [change()], grantRoot: '/workspace/other' })).request, 'change demo.ts, and write anywhere in /workspace/other for this session')
})

test('credential-bearing check commands never reach the person action projection', async () => {
  const repo = await makeRepo('lead-check-screen-')
  await mkdir(join(repo.dir, '.harnessdesk'))
  const commands = ['printf "Authorization: Bearer demo-value"', 'echo ghp_' + 'a'.repeat(36)]
  await writeFile(join(repo.dir, '.harnessdesk/checks.yml'), commands.map((run, i) => `check${i}: { run: ${JSON.stringify(run)} }`).join('\n'))
  await repo.git('add', '.harnessdesk'); await repo.git('commit', '-qm', 'Declare demo checks')
  const at = await repo.git('rev-parse', 'HEAD')
  assert.equal((await readChecks(repo.dir)).checks.length, 2)
  const state = { ...initialLeadState(), phase: 'running', contract: { digest, project: { path: repo.dir }, assertions: [{ kind: 'check' }] },
    runs: [{ runId: 'run', teamId: 'team', correlationId: 'start' }], steps: [{ state: 'started', attemptId: 'start' }] }
  const actions = new LeadPersonActions({ state } as never, {
    registry: { all: () => [] }, flowsPlane: { executionOf: () => ({ state: 'running', rounds: [{ cards: [1] }] }) },
    teamPlane: { stateFor: () => ({ intents: [{ id: 1, role: 'implement', state: 'done' }] }) },
    call: async () => ({ cards: [{ card: 1, facts: [{ record: { fact: { kind: 'review', at, verdict: 'approve' } }, freshness: { state: 'fresh' } }], running: [] }] }),
  } as never, { seats: { all: () => [] } } as never, async () => {})
  assert.deepEqual(await actions.read(), [])
})

const standingRig = async () => {
  const project = tempDir('lead-worker-rules-')
  const { createLeadJournal } = await import('@harnessdesk/lead')
  const { parseLeadAcceptanceContract } = await import('@harnessdesk/protocol')
  const journal = await createLeadJournal({ async read() { return [] }, async append() {} })
  const contract = parseLeadAcceptanceContract({ version: 1, revision: 1, digest, goal: 'Inspect demo', project: { id: 'demo', path: project }, policyRevision: 1,
    steps: [{ id: 'first', title: 'Inspect', flow: 'lead-reviewed-result', sourceRevision: 'source-1', variables: {}, attendance: 'attended', assignments: [{ role: 'implement', agent: 'builder', seat: { runtime: 'fixture' }, ceiling: 'edit' }] }],
    assertions: [{ id: 'diff', kind: 'diff', description: 'Reviewed' }], caps: { usdMicros: 500, rounds: 3 } })
  await journal.setPolicy({ version: 1, revision: 1, mode: 'manage', rules: [] })
  await journal.offerCard({ version: 1, id: 'plan', revision: 1, type: 'plan', contractDigest: digest, contract })
  await journal.decideCard({ version: 1, cardId: 'plan', cardType: 'plan', expectedRevision: 1, contractDigest: digest, choice: 'approve' }, 1000)
  const records = [
    { version: 1, seq: 4, type: 'attempt', id: 'start', correlationId: 'start', method: 'flow/start-goal', action: null,
      arguments: { type: 'object', size: 0, fields: [] }, kind: 'mutation', stepId: 'first', policyRevision: 1, projectPolicyRevision: null, contractRevision: 1 },
    { version: 1, seq: 5, type: 'decision', id: 'start', effect: 'allow', reason: 'policy', rule: null },
    { version: 1, seq: 6, type: 'dispatch-start', id: 'start', dispatched: true },
    { version: 1, seq: 7, type: 'result', id: 'start', outcome: 'succeeded', identity: { correlationId: 'start', runId: 'run', teamId: 'team' } },
  ]
  const state = records.reduce((state, event) => reduceLeadRecord(state, event), journal.state)
  const response: { fail: boolean; expired?: boolean; onAnswer?: () => Promise<void>; onDispatch?: () => Promise<void> } = { fail: false }
  const restored = await createLeadJournal({ async read() { return [] }, async append(record) { if (record.type === 'worker-rule-dispatch') await response.onDispatch?.() }, checkpoint() { return state } })
  const approval: any = { type: 'fileChange', id: 'first', sessionId: 'session', requestedAt: 1, changes: [{ path: join(project, 'demo.ts'), kind: { type: 'update' }, diff: 'export const demo = 1' }], options: [{ id: 'yes', label: 'Yes', intent: 'approve' }, { id: 'no', label: 'No', intent: 'deny' }] }
  const record = { runtime: 'fixture', session: { id: 'session' }, approvals: new Map([['first', approval]]) }
  const calls: unknown[] = []
  const seat = { role: 'review', closed: null, session: { runtime: 'fixture', sessionId: 'session' }, board: 'team' }
  const actions = new LeadPersonActions(restored, { registry: { all: () => [record] }, async call(method: string, params: any) {
    calls.push({ method, params })
    await response.onAnswer?.()
    if (response.fail) throw Error('fixture responder refused')
    record.approvals.delete(params.approvalId)
    if (response.expired) return { outcome: 'expired' }
  } } as never,
    { seats: { all: () => [seat] } } as never, async () => {})
  return { actions, journal: restored, record, approval, calls, seat, project, response }
}

test('a person saves an exact goal rule; later matching workers auto-answer and leave a thread line', async () => {
  const s = await standingRig(), [action] = await s.actions.read()
  assert.ok(action?.kind === 'worker-approval'); assert.ok(action.choices.includes('yes-goal'))
  await s.actions.perform({ id: action.id, contractDigest: digest, choice: 'yes-goal' })
  assert.equal(s.calls.length, 1); assert.equal(s.journal.state.workerApprovals.length, 1)
  const next = { ...s.approval, id: 'second' }; s.record.approvals.set('second', next)
  assert.deepEqual(await Promise.all([s.actions.autoAnswer('fixture', 'session', 'second'), s.actions.autoAnswer('fixture', 'session', 'second')]), [true, true])
  assert.equal(s.calls.length, 2); assert.equal(s.journal.state.workerApprovals[0]!.count, 1)
  assert.equal(s.journal.state.messages.length, 0)
  assert.equal(s.journal.state.workerApprovals[0]!.entries![0]!.diff, s.approval.changes[0].diff)
  for (const changed of [{ changes: [{ ...s.approval.changes[0], path: join(s.project, 'other.ts') }] }, { type: 'command', command: 'git status', cwd: s.project }, { type: 'command', kind: 'stdin', input: 'yes', command: 'demo', cwd: s.project }]) {
    s.record.approvals.set('second', { ...next, ...changed })
    assert.equal(await s.actions.autoAnswer('fixture', 'session', 'second'), false)
  }
  s.record.approvals.set('second', next)
  s.seat.board = 'elsewhere'; assert.equal(await s.actions.autoAnswer('fixture', 'session', 'second'), false)
  s.seat.board = 'team'
  await s.actions.revoke({ id: s.journal.state.workerApprovals[0]!.id, contractDigest: digest })
  assert.equal(await s.actions.autoAnswer('fixture', 'session', 'second'), false)
})

test('publication, free text and permission changes never offer Yes for this goal', async () => {
  const s = await standingRig()
  for (const details of [{ type: 'command', command: 'git push', cwd: s.project }, { type: 'command', kind: 'stdin', input: 'yes', command: 'demo', cwd: s.project }, { type: 'permission', summary: 'change permissions', gateway: true },
    { type: 'userInput', tool: 'question', questions: [] }, { type: 'elicitation', server: 'demo', message: 'Answer?', schema: {} }]) {
    s.record.approvals.set('first', { ...s.approval, ...details })
    const [action] = await s.actions.read()
    assert.ok(action?.kind === 'worker-approval'); assert.ok(!action.choices.includes('yes-goal'))
    await assert.rejects(s.actions.perform({ id: action.id, contractDigest: digest, choice: 'yes-goal' }))
  }
  assert.equal(s.journal.state.workerApprovals.length, 0)
})

test('linked folders and files cannot borrow authority outside the project or inside its permission storage', async () => {
  const s = await standingRig(), outside = tempDir('lead-worker-outside-')
  await symlink(outside, join(s.project, 'linked'))
  s.record.approvals.set('first', { ...s.approval, changes: [{ ...s.approval.changes[0], path: join(s.project, 'linked', 'demo.ts') }] })
  let [action] = await s.actions.read()
  assert.ok(action?.kind === 'worker-approval'); assert.ok(!action.choices.includes('yes-goal'))
  await mkdir(join(s.project, '.git')); await writeFile(join(s.project, '.git', 'config'), 'fixture')
  await symlink(join(s.project, '.git', 'config'), join(s.project, 'demo.ts'))
  s.record.approvals.set('first', { ...s.approval, type: 'fileChange', changes: [{ path: join(s.project, 'demo.ts'), kind: { type: 'update' }, diff: 'fixture' }] })
  ;[action] = await s.actions.read()
  assert.ok(action?.kind === 'worker-approval'); assert.ok(!action.choices.includes('yes-goal'))
})


test('a pending replacement plan suspends the reusable choice and automatic answers', async () => {
  const s = await standingRig(), [action] = await s.actions.read(); assert.ok(action)
  await s.actions.perform({ id: action.id, contractDigest: digest, choice: 'yes-goal' })
  s.record.approvals.set('first', s.approval)
  const contract = s.journal.state.contract!
  await s.journal.offerCard({ version: 1, id: 'plan', revision: 2, type: 'plan', contractDigest: digest, contract: { ...contract, revision: 2 } })
  const [pending] = await s.actions.read()
  assert.ok(pending?.kind === 'worker-approval'); assert.ok(!pending.choices.includes('yes-goal'))
  assert.equal(await s.actions.autoAnswer('fixture', 'session', 'first'), false)
})

test('one file path can be remembered with its complete diff, but another file does not match', async () => {
  const s = await standingRig(), path = join(s.project, 'demo.ts')
  const file = { ...s.approval, type: 'fileChange', changes: [{ path, kind: { type: 'add' }, diff: 'export const demo = 1' }] }
  s.record.approvals.set('first', file)
  const [action] = await s.actions.read()
  assert.ok(action?.kind === 'worker-approval'); assert.equal(action.details, file.changes[0]!.diff); assert.ok(action.choices.includes('yes-goal'))
  await s.actions.perform({ id: action.id, contractDigest: digest, choice: 'yes-goal' })
  s.record.approvals.set('next', { ...file, id: 'next', changes: [{ ...file.changes[0], path: join(s.project, 'other.ts') }] })
  assert.equal(await s.actions.autoAnswer('fixture', 'session', 'next'), false)
  s.record.approvals.set('next', { ...file, id: 'next', changes: [{ path, kind: { type: 'update' }, diff: 'export const demo = 2' }] })
  assert.equal(await s.actions.autoAnswer('fixture', 'session', 'next'), true)
  assert.equal(s.journal.state.workerApprovals[0]!.count, 1)
})

test('a multiply linked regular file never offers a goal rule', async () => {
  const s = await standingRig()
  const path = s.approval.changes[0].path
  await writeFile(path, 'fixture')
  await link(path, join(s.project, 'alias.ts'))
  const [action] = await s.actions.read()
  assert.ok(action?.kind === 'worker-approval'); assert.ok(!action.choices.includes('yes-goal'))
})

test('an automatic answer records acknowledged rule history with the exact bounded diff', async () => {
  const s = await standingRig(), [first] = await s.actions.read(); assert.ok(first)
  await s.actions.perform({ id: first.id, contractDigest: digest, choice: 'yes-goal' })
  const diff = 'export const demo = 2 // worker-chosen text'
  s.record.approvals.set('next', { ...s.approval, id: 'next', changes: [{ ...s.approval.changes[0], diff }] })
  s.response.onAnswer = async () => { assert.equal(s.journal.state.workerApprovals[0]!.entries, undefined, 'no grant claimed before acknowledgement') }
  assert.equal(await s.actions.autoAnswer('fixture', 'session', 'next'), true)
  assert.equal(s.journal.state.messages.length, 0)
  assert.equal(s.journal.state.workerApprovals[0]!.entries![0]!.diff, diff)
  assert.equal(s.journal.state.workerApprovals[0]!.target, s.approval.changes[0].path)
})

test('a failed automatic responder leaves no allowed notice or count', async () => {
  const s = await standingRig(), [first] = await s.actions.read(); assert.ok(first)
  await s.actions.perform({ id: first.id, contractDigest: digest, choice: 'yes-goal' })
  s.record.approvals.set('next', { ...s.approval, id: 'next' }); s.response.fail = true
  await assert.rejects(s.actions.autoAnswer('fixture', 'session', 'next'))
  assert.equal(s.journal.state.messages.some(message => message.text.includes('Allowed under your rule')), false)
  assert.equal(s.journal.state.workerApprovals[0]!.count, 0)
})

test('an expired response does not count as using a saved approval', async () => {
  const s = await standingRig(), [first] = await s.actions.read()
  assert.ok(first)
  await s.actions.perform({ id: first.id, contractDigest: digest, choice: 'yes-goal' })
  s.record.approvals.set('next', { ...s.approval, id: 'next' })
  s.response.expired = true
  await assert.rejects(s.actions.autoAnswer('fixture', 'session', 'next'), { approvalNotDelivered: true })
  assert.equal(s.journal.state.workerApprovals[0]!.count, 0)
  assert.equal(s.journal.state.workerApprovals[0]!.dispatch, undefined)
  assert.equal(s.journal.state.phase, 'running')
})

test('one-time command cards show extra grants and never offer a goal rule', async () => {
  for (const fact of [{ label: 'Additional permissions', value: '{"network":{"enabled":true},"fileSystem":{"write":["/"]}}' }, { label: 'Network approval context', value: '{"host":"example.com","protocol":"https"}' }]) {
    const s = await standingRig()
    s.record.approvals.set('first', { ...s.approval, type: 'command', command: 'git status', cwd: s.project, actions: [], extraGrants: [fact] })
    const [action] = await s.actions.read()
    assert.ok(action?.kind === 'worker-approval'); assert.deepEqual(action.choices, ['yes-once', 'no'])
    assert.ok(action.details?.includes(fact.value)); assert.ok(action.details?.includes(fact.label))
  }
})

for (const name of ['AGENTſ.md', 'gulpﬁle.js', 'SKILL.md', '目录/panel.tsx']) test(`new Unicode file stays a one-time person decision: ${name}`, async () => {
  const s = await standingRig()
  if (name.includes('/')) await mkdir(join(s.project, '目录'))
  s.record.approvals.set('first', { ...s.approval, changes: [{ path: join(s.project, name), kind: { type: 'add' }, diff: '+demo' }] })
  const [action] = await s.actions.read()
  assert.ok(action?.kind === 'worker-approval'); assert.deepEqual(action.choices, ['yes-once', 'no'])
})

test('granting the same target after revocation preserves its older evidence under a distinct rule id', async () => {
  const s = await standingRig(), [first] = await s.actions.read(); assert.ok(first)
  await s.actions.perform({ id: first.id, contractDigest: digest, choice: 'yes-goal' })
  const oldId = s.journal.state.workerApprovals[0]!.id
  s.record.approvals.set('next', { ...s.approval, id: 'next' })
  await s.actions.autoAnswer('fixture', 'session', 'next')
  await s.actions.revoke({ id: oldId, contractDigest: digest })
  s.record.approvals.set('third', { ...s.approval, id: 'third' })
  const [third] = await s.actions.read(); assert.ok(third)
  await s.actions.perform({ id: third.id, contractDigest: digest, choice: 'yes-goal' })
  const rules = s.journal.state.workerApprovals as any[]
  assert.equal(rules.length, 2)
  assert.ok(rules.find(rule => rule.id === oldId)?.revoked)
  assert.ok(rules.find(rule => !rule.revoked)?.id !== oldId)
})

for (const cause of ['person answered', 'worker withdrew', 'path became unsafe']) test(`automatic answers cancel an unsent intent when ${cause}`, async () => {
  const s = await standingRig(), [first] = await s.actions.read(); assert.ok(first)
  await s.actions.perform({ id: first.id, contractDigest: digest, choice: 'yes-goal' })
  s.record.approvals.set('next', { ...s.approval, id: 'next' })
  s.response.onDispatch = async () => {
    if (cause === 'path became unsafe') await symlink(join(s.project, 'authority.ts'), s.approval.changes[0].path)
    else if (cause === 'person answered') {
      s.record.approvals.delete('next') // The normal person answer settles the host's pending copy.
    } else s.record.approvals.clear() // The worker's resolution event withdraws the request.
  }
  await assert.rejects(s.actions.autoAnswer('fixture', 'session', 'next'))
  assert.equal(s.calls.length, 1, 'no automatic response reached the runtime')
  assert.equal(s.journal.state.phase, 'running')
  assert.equal(s.journal.state.workerApprovals[0]!.dispatch, undefined)
})

for (const cause of ['missing request', 'session unavailable', 'settled while reopening']) test(`approval response proves non-delivery for ${cause}`, async () => {
  const { turnMethods } = await import('../src/methods/turns.js')
  let pending = cause !== 'missing request', deliveries = 0
  const ctx: any = { ceilings: { answerHeld: () => false }, questions: { answerStopped: async () => false },
    registry: { approvalExpired: () => false, hasApproval: () => pending }, sessions: { live: async () => {
      if (cause === 'session unavailable') throw Error('fixture unavailable')
      if (cause === 'settled while reopening') pending = false
      return { respondToApproval: async () => { deliveries++ } }
    } } }
  await assert.rejects(turnMethods['approval/respond'](ctx, { runtime: 'fixture', sessionId: 'session', approvalId: 'request', decision: { type: 'option', optionId: 'yes' } } as any),
    (error: any) => error.approvalNotDelivered === true)
  assert.equal(deliveries, 0)
})

test('approval preflight preserves the original refusal and its host error code', async () => {
  const { turnMethods } = await import('../src/methods/turns.js')
  const refusal = Object.assign(Error('fixture unavailable'), { wireCode: 'session-unavailable' })
  const ctx: any = { ceilings: { answerHeld: () => false }, questions: { answerStopped: async () => false },
    registry: { approvalExpired: () => false, hasApproval: () => true }, sessions: { live: async () => { throw refusal } } }
  await assert.rejects(turnMethods['approval/respond'](ctx, { runtime: 'fixture', sessionId: 'session', approvalId: 'request', decision: { type: 'option', optionId: 'yes' } } as any),
    (error: any) => error === refusal && error.wireCode === 'session-unavailable' && error.approvalNotDelivered === true)
})

for (const stage of ['held', 'stopped']) test(`approval ${stage} preflight failures prove non-delivery`, async () => {
  const { turnMethods } = await import('../src/methods/turns.js')
  let responses = 0
  const refusal = Error('fixture preflight refused')
  const ctx: any = { ceilings: { answerHeld: () => { if (stage === 'held') throw refusal; return false } },
    questions: { answerStopped: async () => { if (stage === 'stopped') throw refusal; return false } },
    registry: { approvalExpired: () => false, hasApproval: () => true }, sessions: { live: async () => ({ respondToApproval: async () => { responses++ } }) } }
  await assert.rejects(turnMethods['approval/respond'](ctx, { runtime: 'fixture', sessionId: 'session', approvalId: 'request', decision: { type: 'option', optionId: 'yes' } } as any),
    (error: any) => error === refusal && error.approvalNotDelivered === true)
  assert.equal(responses, 0)
  const uncertain = Error('fixture failed after delivery began')
  const begin = (...args: any[]) => { args[4](); throw uncertain }
  if (stage === 'held') ctx.ceilings.answerHeld = begin
  else ctx.questions.answerStopped = begin
  await assert.rejects(turnMethods['approval/respond'](ctx, { runtime: 'fixture', sessionId: 'session', approvalId: 'request', decision: { type: 'option', optionId: 'yes' } } as any),
    (error: any) => error === uncertain && error.approvalNotDelivered === undefined)
})


test('a counted check without a verdict can be run again through the existing person action', async () => {
  const repo = await makeRepo('lead-errored-check-')
  await mkdir(join(repo.dir, '.harnessdesk'))
  await writeFile(join(repo.dir, '.harnessdesk/checks.yml'), 'unit: { run: node unit.mjs }\n')
  await repo.git('add', '.harnessdesk'); await repo.git('commit', '-qm', 'Declare demo check')
  const at = await repo.git('rev-parse', 'HEAD'), file = await readChecks(repo.dir)
  const state = { ...initialLeadState(), phase: 'running', contract: { digest, project: { path: repo.dir }, assertions: [{ kind: 'check' }] },
    runs: [{ runId: 'run', teamId: 'team', correlationId: 'start' }], steps: [{ state: 'started', attemptId: 'start' }] }
  for (const reviewVerdict of ['approve', 'request-changes']) for (const verdict of [{ exit: null, timedOut: false }, { exit: 1, timedOut: true }, { exit: 0, timedOut: false }, { exit: 1, timedOut: false }]) {
    const actions = new LeadPersonActions({ state } as never, {
      registry: { all: () => [] }, flowsPlane: { executionOf: () => ({ state: 'running', rounds: [{ n: 2, role: 'review', cards: [1] }], operations: [{ key: 'lead-check-wait:2', kind: 'round', state: 'finished' }] }) },
      teamPlane: { stateFor: () => ({ intents: [{ id: 1, role: 'implement', state: 'done' }] }) },
      call: async () => ({ cards: [{ card: 1, facts: [
        { record: { fact: { kind: 'review', at, verdict: reviewVerdict } }, freshness: { state: 'fresh' } },
        { record: { fact: { kind: 'check', at, name: 'unit', run: 'node unit.mjs', digest: file.digest, counted: true, ...verdict } }, freshness: { state: 'fresh' } },
      ], running: [] }] }),
    } as never, { seats: { all: () => [] } } as never, async () => {})
    assert.equal((await actions.read()).length, verdict.exit === null || verdict.timedOut ? 1 : 0)
  }
})

test('a worker approval carries the time the agent asked, and none when the approval has no time', async () => {
  const s = rig(), [action] = await s.actions.read()
  assert.ok(action?.kind === 'worker-approval')
  assert.equal(action.requestedAt, 1)
  const t = rig(); delete (t.approval as { requestedAt?: number }).requestedAt
  const [untimed] = await t.actions.read()
  assert.ok(untimed?.kind === 'worker-approval')
  assert.equal(Object.hasOwn(untimed, 'requestedAt'), false)
})
