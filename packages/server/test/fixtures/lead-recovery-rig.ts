import assert from 'node:assert/strict'
import { readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { createLeadJournal, initialLeadState, type LeadJournal, type LeadPermissionCall, type LeadPermissionContext } from '@harnessdesk/lead'
import { sessionId, type AgentError, type WireNotification } from '@harnessdesk/protocol'
import { LeadFileJournal } from '../../src/lead/journal.js'
import { evidenceDesk, personLooks } from './evidence-desk.js'
import { FakeRuntime, FakeSession } from './fake-runtime.js'

export const policySnapshot = (r: { journal: { state: { policy: unknown; budget: { caps: unknown } | null; workerApprovals: unknown } } }) => JSON.stringify([r.journal.state.policy, r.journal.state.budget?.caps, r.journal.state.workerApprovals])

export const deferred = () => { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done }); return { promise, resolve } }
export const after = async (r: { idle(): Promise<void> }, probe: () => unknown | Promise<unknown>, label: string) => { await r.idle(); assert.ok(await probe(), label) }

export const rig = async (t: TestContext, previous?: Awaited<ReturnType<typeof evidenceDesk>> & { journal?: LeadJournal; now?: () => number; signedIn?: string }, durable = false) => {
  let clock = previous?.now?.() ?? 1_800_000_000_000
  const scheduled = new Map<() => void, number>()
  const now = () => clock
  const recovery = { now, schedule: (run: () => void, delay: number) => { scheduled.set(run, clock + delay); return () => { scheduled.delete(run) } } }
  const desk = await evidenceDesk(t, { leadEnabled: true }, previous)
  if (previous?.signedIn) signIn(desk.runtime, previous.signedIn)
  if (previous) for (const [id, cwd] of previous.runtime.minted) {
    desk.runtime.minted.set(id, cwd)
    desk.runtime.sessions.set(id, new FakeSession(desk.runtime, sessionId(id), { cwd, model: 'fake-1' }, { model: 'fake-1', tone: 'plain', uppercase: false }))
  }
  const project = { id: 'fixture-project', path: await realpath(desk.repo.dir) }
  const disk = durable ? await LeadFileJournal.open(desk.stateDir, 'recovery-test') : null
  if (disk) t.after(() => disk.close())
  const journal = await createLeadJournal(disk ?? { read: async () => [], append: async () => {}, checkpoint: () => previous?.journal?.state ?? ({ ...initialLeadState(), workerApprovals: [{ id: 'saved-rule', contractDigest: 'a'.repeat(64), goalStartedSeq: 1, key: { kind: 'tool', tool: 'read' }, target: 'Read files', count: 4 }] }) })
  if (!previous?.journal) {
  await journal.setPolicy({ version: 1, revision: 1, mode: 'manage', rules: [] })
  await journal.updateBudget({ version: 1, type: 'initialize', logicalGoalId: 'recovery-fixture', now: now(), caps: { usdMicros: 100000, rounds: 3 }, freshnessMs: 60000 })
  await journal.appendMessage('request', 'Keep  these exact words.\nAnd this line.', 'person')
  }
  const context = (): LeadPermissionContext => ({ desk: journal.state.policy!, projectPolicy: null, project, approved: null, budget: null, now: now(), policyInterpretation: 'idle' })
  let modelRequests = 0, attempt = journal.state.seq
  let resolveHook: ((call: LeadPermissionCall) => Promise<void>) | undefined
  const initialPolicy = policySnapshot({ journal })
  const service = desk.host.createLeadService({ journal, project, prices: {}, recovery,
    resolveTool: async call => { await resolveHook?.(call); return { project, runId: null, start: null, stepId: null, context: context() } },
    freezePlan: async proposal => proposal, readEvidence: async () => { throw new Error('unused') },
    createSupervisor: () => ({ live: false, ensure: async () => {}, send: async () => { modelRequests++; return { status: 'completed', text: '' } }, stop: async () => {}, ownershipWithdrawn() {} }),
  })
  await service.setEnabled(true)
  await personLooks(desk.host)
  // These chats go on by themselves after a reset, which an agent does only when the person switched it on for that.
  await desk.host.call('lead/agent/away', { agent: String(desk.runtime.info.id), on: true })
  const notifications: WireNotification[] = [], prompts: string[] = []
  desk.host.addBroadcaster(notification => { notifications.push(notification) })
  desk.runtime.onSend = (_session, text) => { prompts.push(text) }
  const idle = () => desk.host.leadChats.idle()
  await idle()
  const advance = async (ms: number) => { clock += ms; for (const [run, at] of [...scheduled]) if (at <= clock) { scheduled.delete(run); run() }; await idle() }
  const nextRetry = async () => { await idle(); assert.ok(scheduled.size, 'one retry is scheduled'); await advance(Math.max(0, Math.min(...scheduled.values()) - clock)) }
  const execute = async (call: LeadPermissionCall, expected: 'succeeded' | 'uncertain' | 'failed' = 'succeeded') => {
    const result = await journal.execute({ id: `fixture-${++attempt}`, request: { ...call, project, runId: null, start: null }, context: context() },
      async parsed => ({ value: await desk.host.call(parsed.method, parsed.params as never), identity: null }))
    assert.equal(result.decision.effect, 'allow', result.decision.reason)
    assert.equal(result.outcome, expected, JSON.stringify(result))
    await idle()
    return result.value as any
  }
  const incident = () => notifications.filter(one => one.method === 'lead/chat/changed' && one.params.incident)
  const start = () => execute({ method: 'lead/chat/start', params: { text: 'Add the helper\n\nPreserve its API.' } })
  const fail = (id: string, code: AgentError['code']) => desk.runtime.sessions.get(id.slice(id.indexOf(':') + 1))!.fail('Synthetic provider failure', code)
  const stored = async () => JSON.parse(await readFile(join(desk.stateDir, 'lead', 'incidents', `${project.id}.json`), 'utf8'))
  return { ...desk, now, idle, advance, nextRetry, initialPolicy, onResolve: (hook: typeof resolveHook) => { resolveHook = hook }, project, journal, service, notifications, prompts, execute, start, fail, incident, stored, disk, models: () => modelRequests }
}

/** Who the fake agent says is signed in: a name, nobody it can tell ('?'), or no account at all (null). */
export const signIn = (runtime: FakeRuntime, who: string | null) => {
  Object.assign(runtime.info, { capabilities: { ...runtime.info.capabilities, account: who !== null } })
  runtime.getAccount = async () => ({ accounts: who && who !== '?' ? [{ kind: 'apiKey', label: who }] : [], signInMethods: [], ...(who === '?' ? { unchecked: true } : {}) })
}
export const handleOf = (r: Awaited<ReturnType<typeof rig>>, id: string) => r.journal.state.chatHandles.entries.find(one => one.id === id)!.handle
