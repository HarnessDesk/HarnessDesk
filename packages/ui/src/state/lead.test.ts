import { describe, expect, it, vi } from 'vitest'

const load = async () => {
  const modules = import.meta.glob('./lead.ts')
  expect(typeof modules['./lead.ts'], 'typed Lead facade must exist').toBe('function')
  return await modules['./lead.ts']!() as any
}
const settings = { version: 1, name: 'dex', model: 'fixture-model', key: { configured: false, protection: 'unavailable' },
  policy: { version: 1, revision: 1, mode: 'default', rules: [] }, caps: { usdMicros: 100, rounds: 3 } }
const thread = (revision = 1, state = 'draft', cards: unknown[] = []) => ({ version: 1, id: 'lead', revision, state,
  project: null, olderMessages: 0, messages: [], cards })
const projection = (revision: number, state = 'running', cards: unknown[] = []) => ({ version: 1, revision, thread: thread(revision, state, cards), settings, waitReason: state === 'waiting-for-user' ? 'lead-request-failed' : null, planConsentExpiresAt: null, requestInFlight: false, wayOut: state === 'stopped' ? null : cards.length ? 'decide-plan' : state === 'waiting-for-user' ? 'resume' : null })

it('sends person repeat controls and a revision-bound direct cap raise through their own methods', async () => {
  const { createLeadState } = await load()
  const schedule = { version: 1, tasks: [], quiet: null }
  const request = vi.fn(async (method: string) => method === 'lead/repeat/control' ? schedule : projection(8))
  const facade = createLeadState({ request }, () => true)
  facade.changed({ method: 'lead/changed', params: projection(7) })
  expect(await facade.controlRepeat('task-one', 'pause')).toEqual(schedule)
  const caps = { usdMicros: 6000000, rounds: 5 }
  await facade.raiseLimit('goal-one', caps)
  expect(request).toHaveBeenCalledWith('lead/repeat/control', { taskId: 'task-one', action: 'pause' })
  expect(request).toHaveBeenCalledWith('lead/budget/raise', { logicalGoalId: 'goal-one', caps, expectedRevision: 7 })
  expect(facade.state.revision).toBe(8)
})

describe('Lead state facade', () => {
  it('ignores a readThread response that arrives after availability is dropped', async () => {
    const { createLeadState } = await load()
    let available = true, resolve!: (value: unknown) => void
    const request = vi.fn(() => new Promise(done => { resolve = done }))
    const facade = createLeadState({ request }, () => available)
    const initial = facade.state, changed = vi.fn()
    facade.subscribe(changed)
    const pending = facade.readThread()
    expect(request).toHaveBeenCalledWith('lead/thread/read', {})
    available = false
    resolve(projection(7))
    await pending
    expect(facade.state).toBe(initial)
    expect(changed).not.toHaveBeenCalled()
  })
  it('gates every operation on capability and has a typed caller for all six controls', async () => {
    const { createLeadState } = await load()
    let available = false
    const request = vi.fn(async (method: string) => method === 'lead/thread/read' || method === 'lead/settings/read' ? projection(1, 'draft') :
      method === 'lead/thread/send' ? { messageId: 'message-1', revision: 2 } : projection(3))
    const facade = createLeadState({ request }, () => available)
    await expect(facade.readThread()).rejects.toMatchObject({ code: 'lead-unavailable' })
    expect(request).not.toHaveBeenCalled()
    available = true
    await facade.readThread(); await facade.readSettings()
    await facade.send('Inspect the check', 'send-1')
    await facade.decide({ version: 1, cardId: 'plan', cardType: 'plan', expectedRevision: 1, contractDigest: 'a'.repeat(64), choice: 'approve' })
    await facade.updateSettings({ credential: { provider: 'anthropic', key: 'sk-test-not-real-0000' } })
    await facade.resume()
    expect(new Set(request.mock.calls.map(call => call[0]))).toEqual(new Set(['lead/thread/read', 'lead/settings/read', 'lead/thread/send', 'lead/card/decide', 'lead/settings/read', 'lead/settings/update', 'lead/resume']))
    expect(request).toHaveBeenCalledWith('lead/resume', { expectedRevision: 3 })
    expect(JSON.stringify(facade.state)).not.toContain('sk-test-not-real-0000')
  })
  it('derives resume versus plan decision and ignores delayed projections', async () => {
    const { createLeadState } = await load()
    const facade = createLeadState({ request: vi.fn() }, () => true)
    facade.changed({ method: 'lead/changed', params: projection(3, 'waiting-for-user') })
    expect(facade.state.wayOut).toBe('resume')
    facade.changed({ method: 'lead/changed', params: projection(2, 'running') })
    expect(facade.state.revision).toBe(3)
    facade.changed({ method: 'lead/changed', params: projection(4, 'waiting-for-user', [{ type: 'plan', id: 'plan', revision: 1 }]) })
    expect(facade.state.wayOut).toBe('decide-plan')
    facade.changed({ method: 'lead/changed', params: projection(5, 'stopped') })
    expect(facade.state.wayOut).toBe(null)
  })
  it('keeps where a running goal stands only while the host reports it', async () => {
    const { createLeadState } = await load()
    const facade = createLeadState({ request: vi.fn() }, () => true)
    expect(facade.state.progress).toBe(null)
    facade.changed({ method: 'lead/changed', params: { ...projection(2, 'running'), progress: { step: 1, steps: 2, runs: 1 } } })
    expect(facade.state.progress).toEqual({ step: 1, steps: 2, runs: 1 })
    facade.changed({ method: 'lead/changed', params: projection(3, 'waiting-for-user') })
    expect(facade.state.progress).toBe(null)
  })
})


it('reads and sets which agents may work alone with the Lead off, and nothing else of it', async () => {
  const { createLeadState } = await load()
  const agents = (away: string) => ({ agents: [{ id: 'alpha', name: 'Alpha', away }] })
  const request = vi.fn(async (method: string) => method === 'lead/agent/away' ? agents('on') : agents('off'))
  const facade = createLeadState({ request }, () => false)
  await facade.readAgent()
  expect(facade.state.agent).toEqual(agents('off'))
  await facade.setAgentAway('alpha', true)
  expect(facade.state.agent).toEqual(agents('on'))
  facade.changed({ method: 'lead/agent/changed', params: {} })
  await vi.waitFor(() => expect(facade.state.agent).toEqual(agents('off')))
  await expect(facade.chooseAgent({ use: { kind: 'key' } })).rejects.toMatchObject({ code: 'lead-unavailable' })
  expect(request.mock.calls.map(call => call[0])).not.toContain('lead/agent/choose')
})

it('returns one stable snapshot object per revision', async () => {
  const { createLeadState } = await load()
  const facade = createLeadState({ request: vi.fn() }, () => true)
  expect(facade.state).toBe(facade.state)
  facade.changed({ method: 'lead/changed', params: projection(2) })
  const snapshot = facade.state
  facade.changed({ method: 'lead/changed', params: projection(2) })
  expect(facade.state).toBe(snapshot)
  facade.changed({ method: 'lead/changed', params: projection(3) })
  expect(facade.state).not.toBe(snapshot)
})
it('refuses settings update and resume locally before the first read', async () => {
  const { createLeadState } = await load(), request = vi.fn()
  const facade = createLeadState({ request }, () => true)
  await expect(facade.updateSettings({ credential: { provider: 'anthropic', key: null } })).rejects.toMatchObject({ code: 'lead-unavailable' })
  await expect(facade.resume()).rejects.toMatchObject({ code: 'lead-unavailable' })
  expect(request).not.toHaveBeenCalled()
})
it('keeps a typed projection failure from changed notifications', async () => {
  const { createLeadState } = await load()
  const facade = createLeadState({ request: vi.fn() }, () => true)
  facade.changed({ method: 'lead/changed', params: projection(2) })
  facade.changed({ method: 'lead/changed', params: { version: 1, revision: 3, error: 'lead-projection-failed' } })
  expect(facade.state.error).toBe('lead-projection-failed')
  expect(facade.state.wayOut).toBe(null)
  facade.changed({ method: 'lead/changed', params: projection(2) })
  expect(facade.state.error).toBe('lead-projection-failed')
  facade.changed({ method: 'lead/changed', params: projection(4) })
  expect(facade.state.error).toBe(null)
})

it('a successful projection at the error revision clears the error and allows credential deletion', async () => {
  const { createLeadState } = await load()
  const request = vi.fn(async () => projection(7))
  const facade = createLeadState({ request }, () => true)
  facade.changed({ method: 'lead/changed', params: { version: 1, revision: 7, error: 'lead-projection-failed' } })
  expect(facade.state.error).toBe('lead-projection-failed')
  await facade.readThread()
  expect(facade.state.error).toBeNull()
  await facade.updateSettings({ credential: { provider: 'anthropic', key: null } })
  expect(request).toHaveBeenLastCalledWith('lead/settings/update', { expectedRevision: 7, credential: { provider: 'anthropic', key: null } })
})

it('copies requestInFlight into state and clears it on the next idle projection', async () => {
  const { createLeadState } = await load()
  const facade = createLeadState({ request: vi.fn() }, () => true)
  facade.changed({ method: 'lead/changed', params: { ...projection(1), requestInFlight: true } })
  expect(facade.state.requestInFlight).toBe(true)
  facade.changed({ method: 'lead/changed', params: projection(2) })
  expect(facade.state.requestInFlight).toBe(false)
})

it('updates recorded-step readiness independently at the same revision and accepts old hosts', async () => {
  const { createLeadState } = await load()
  const facade = createLeadState({ request: vi.fn() }, () => true)
  facade.changed({ method: 'lead/changed', params: projection(1) })
  expect(facade.state.recordedStepInFlight).toBeUndefined()
  facade.changed({ method: 'lead/changed', params: { ...projection(1), recordedStepInFlight: true } })
  expect(facade.state.recordedStepInFlight).toBe(true)
  expect(facade.state.requestInFlight).toBe(false)
  facade.changed({ method: 'lead/changed', params: projection(1) })
  expect(facade.state.recordedStepInFlight).toBeUndefined()
})

it('does not read again after an accepted Send loses the capability', async () => {
  const { createLeadState } = await load()
  let available = true
  const request = vi.fn(async () => { available = false; return { messageId: 'message-1', revision: 1 } })
  const facade = createLeadState({ request }, () => available)
  await expect(facade.send('Inspect', 'send-1')).rejects.toMatchObject({ code: 'lead-unavailable' })
  expect(request).toHaveBeenCalledTimes(1)
  expect(request).toHaveBeenCalledWith('lead/thread/send', { text: 'Inspect', idempotencyKey: 'send-1', ask: null, queue: true, device: expect.objectContaining({ id: expect.stringMatching(/^window:/), label: 'Desktop' }) })
})

it('shows what waits when only that changed, and an answer to a tapped option never waits', async () => {
  const { createLeadState } = await load()
  const request = vi.fn(async (method: string) => method === 'lead/thread/send' ? { messageId: 'm', revision: 1 } : { ...projection(3), waiting })
  const waiting = { messages: [{ id: 'next', text: 'Then this', at: 1, rev: 0 }] }
  const facade = createLeadState({ request: request as never }, () => true)
  facade.changed({ method: 'lead/changed', params: projection(3) })
  facade.changed({ method: 'lead/changed', params: { ...projection(3), waiting } as never })
  expect(facade.state.waiting).toEqual(waiting)
  facade.changed({ method: 'lead/changed', params: projection(3) })
  expect(facade.state.waiting).toBeUndefined()
  await facade.changeWaiting({ action: 'move', id: 'next', to: 0 })
  expect(request).toHaveBeenLastCalledWith('lead/thread/waiting', { action: 'move', id: 'next', to: 0 })
  expect(facade.state.waiting).toEqual(waiting)
  await facade.send('Both', 'send-2', 'ask-1')
  expect(request.mock.calls.find(([method]) => method === 'lead/thread/send')?.[1 as never]).not.toHaveProperty('queue')
})

it.each(['code', 'wireCode'])('retries a stale name-only update once using a fresh read (%s)', async field => {
  const { createLeadState } = await load()
  const request = vi.fn().mockRejectedValueOnce({ [field]: 'lead-revision-stale' }).mockResolvedValueOnce(projection(9)).mockResolvedValueOnce({ ...projection(10), settings: { ...settings, name: 'lex' } })
  const facade = createLeadState({ request }, () => true)
  facade.changed({ method: 'lead/changed', params: projection(2) })
  await facade.updateSettings({ name: 'lex' })
  expect(request.mock.calls).toEqual([['lead/settings/update', { expectedRevision: 2, name: 'lex' }], ['lead/settings/read', {}], ['lead/settings/update', { expectedRevision: 9, name: 'lex' }]])
  expect(facade.state.settings.name).toBe('lex')
})
it('applies a name-only receipt without replacing scanned thread or settings facts', async () => {
  const { createLeadState } = await load()
  const request = vi.fn().mockResolvedValue({ version: 1, revision: 3, settings: { name: 'lex' } })
  const facade = createLeadState({ request }, () => true)
  facade.changed({ method: 'lead/changed', params: projection(2) })
  const before = facade.state
  await facade.updateSettings({ name: 'lex' })
  expect(facade.state.settings).toEqual({ ...before.settings, name: 'lex', nameChosen: true })
  expect(facade.state.thread).toEqual(before.thread)
  expect(facade.state.revision).toBe(before.revision)
  expect(request).toHaveBeenCalledOnce()
})
it.each([{ credential: { provider: 'anthropic', key: null } }, { name: 'lex', caps: settings.caps }])('never retries a credential or invalid combined update %j', async update => {
  const { createLeadState } = await load(), request = vi.fn().mockRejectedValue({ code: 'lead-revision-stale' })
  const facade = createLeadState({ request }, () => true); facade.changed({ method: 'lead/changed', params: projection(2) })
  await expect(facade.updateSettings(update)).rejects.toMatchObject({ code: 'lead-revision-stale' }); expect(request).toHaveBeenCalledOnce()
})

it('applies live worker approval changes without advancing the journal revision', async () => {
  const { createLeadState } = await load()
  const facade = createLeadState({ request: vi.fn() }, () => true)
  facade.changed({ method: 'lead/changed', params: projection(2) })
  const card = { version: 1, id: 'worker-live', revision: 1, type: 'waiting', kind: 'worker-approval' }
  facade.changed({ method: 'lead/changed', params: projection(2, 'running', [card]) })
  expect(facade.state.thread.cards).toEqual([card])
  expect(facade.state.revision).toBe(2)
  facade.changed({ method: 'lead/changed', params: projection(2) })
  expect(facade.state.thread.cards).toEqual([])
})

it('applies a wait shown under another cause, and what the key is known to be, without the journal moving', async () => {
  const { createLeadState } = await load()
  const facade = createLeadState({ request: vi.fn() }, () => true)
  const waiting = (waitReason: string, wayOut: string | null, unreadable?: true) => ({ ...projection(5, 'waiting-for-user'), stage: 'you-blocked', stageReason: 'you-blocked', waitReason, wayOut,
    settings: { ...settings, key: { configured: true, protection: 'encrypted', ...(unreadable ? { unreadable } : {}) } } })
  facade.changed({ method: 'lead/changed', params: waiting('lead-request-key-locked', 'resume') })
  facade.changed({ method: 'lead/changed', params: waiting('lead-request-key-unreadable', null, true) })
  expect(facade.state.waitReason).toBe('lead-request-key-unreadable'); expect(facade.state.wayOut).toBeNull()
  facade.changed({ method: 'lead/changed', params: waiting('lead-request-key-unreadable', null) })
  expect(facade.state.settings.key.unreadable).toBeUndefined()
})
it('a delayed read cannot undo a newer live approval projection at the same journal revision', async () => {
  const { createLeadState } = await load()
  let resolve!: (value: unknown) => void
  const facade = createLeadState({ request: () => new Promise(done => { resolve = done }) }, () => true)
  facade.changed({ method: 'lead/changed', params: projection(2) })
  const pending = facade.readThread()
  const card = { version: 1, id: 'worker-live', revision: 1, type: 'waiting', kind: 'worker-approval' }
  facade.changed({ method: 'lead/changed', params: projection(2, 'running', [card]) })
  resolve(projection(2))
  await pending
  expect(facade.state.thread.cards).toEqual([card])
})


it.each([{ caps: { usdMicros: 90, rounds: 2 } }, { policy: { ...settings.policy, revision: 2, mode: 'plan' } },
  { caps: { usdMicros: 90, rounds: 2 }, policy: { ...settings.policy, revision: 2, mode: 'plan' } }])('retries a stale authority save once after an internal bump %j', async update => {
  const { createLeadState } = await load()
  const request = vi.fn().mockRejectedValueOnce({ code: 'lead-revision-stale' }).mockResolvedValueOnce(projection(9))
    .mockResolvedValueOnce({ ...projection(10), settings: { ...settings, ...update } })
  const facade = createLeadState({ request }, () => true)
  facade.changed({ method: 'lead/changed', params: projection(2) })
  await facade.updateSettings(update)
  expect(request.mock.calls).toEqual([['lead/settings/update', { ...update, expectedRevision: 2 }], ['lead/settings/read', {}], ['lead/settings/update', { ...update, expectedRevision: 9 }]])
  expect(facade.state.settings).toMatchObject(update)
})
it('shows a second stale authority refusal without another retry', async () => {
  const { createLeadState } = await load()
  const request = vi.fn().mockRejectedValueOnce({ wireCode: 'lead-revision-stale' }).mockResolvedValueOnce(projection(9)).mockRejectedValueOnce({ code: 'lead-revision-stale' })
  const facade = createLeadState({ request }, () => true); facade.changed({ method: 'lead/changed', params: projection(2) })
  await expect(facade.updateSettings({ caps: settings.caps })).rejects.toMatchObject({ code: 'lead-revision-stale' })
  expect(request).toHaveBeenCalledTimes(3)
})

it('retains revoked approval history separately from active rules', async () => {
  const { createLeadState } = await load(), facade = createLeadState({ request: vi.fn() }, () => true)
  const row = { id: 'old', target: '/workspace/demo/demo.ts', count: 1, entries: [{ id: 'audit-3', number: 1, diff: '+retained' }] }
  facade.changed({ method: 'lead/changed', params: { ...projection(4), savedApprovals: [], revokedApprovals: [row] } })
  expect(facade.state.revokedApprovals).toEqual([row])
})


import { createLeadState } from './lead'

describe('Lead chat control', () => {
  const list = (holder: 'lead' | 'person') => ({ project: '/w', chats: [{ id: 'codex:s1', holder, sent: ['a'.repeat(64)] }] })

  it('reads, takes over, hands back, and follows the notification', async () => {
    const request = vi.fn(async (method: string) =>
      method === 'lead/chats/control' ? list('lead') : method === 'lead/chat/takeOver' ? list('person') : list('lead'))
    const lead = createLeadState({ request } as never, () => true)
    await lead.readChatControl()
    expect(lead.state.chats[0]!.holder).toBe('lead')
    await lead.takeOverChat('codex:s1')
    expect(request).toHaveBeenLastCalledWith('lead/chat/takeOver', { id: 'codex:s1' })
    expect(lead.state.chats[0]!.holder).toBe('person')
    lead.changed({ method: 'lead/chats/controlChanged', params: list('lead') } as never)
    expect(lead.state.chats[0]!.holder).toBe('lead')
  })

  it('stays empty while the Lead is unavailable', async () => {
    const lead = createLeadState({ request: vi.fn() } as never, () => false)
    lead.changed({ method: 'lead/chats/controlChanged', params: list('person') } as never)
    expect(lead.state.chats).toEqual([])
  })
})

for (const source of ['wire', 'connect', 'push'] as const) it(`retries a transient ${source} control failure once and retains holders`, async () => {
  vi.useFakeTimers()
  try {
    const good = { project: '/w', chats: [{ id: 'fixture:s1', holder: 'person', sent: [] }] }
    const bad = { ...good, problem: { kind: 'transient', message: 'Synthetic I/O failure' } }
    const request = vi.fn().mockResolvedValue(good)
    const lead = createLeadState({ request } as never, () => true)
    await lead.readChatControl()
    if (source === 'connect') {
      request.mockRejectedValueOnce(new Error('Synthetic connect failure'))
      await expect(lead.readChatControl()).rejects.toThrow('Synthetic connect failure')
    } else if (source === 'wire') { request.mockResolvedValueOnce(bad); await lead.readChatControl() }
    else lead.changed({ method: 'lead/chats/controlChanged', params: bad } as never)
    expect(lead.state.chatControlProblem).toMatchObject({ kind: 'transient' })
    expect(lead.state.chats[0]!.holder).toBe('person')
    const before = request.mock.calls.length
    request.mockResolvedValue(bad)
    await vi.advanceTimersByTimeAsync(1000)
    expect(request).toHaveBeenCalledTimes(before + 1)
    await vi.advanceTimersByTimeAsync(10000)
    expect(request).toHaveBeenCalledTimes(before + 1)
    request.mockResolvedValue(good)
    await lead.readChatControl()
    expect(lead.state.chatControlProblem).toBeNull()
    lead.reset()
  } finally { vi.useRealTimers() }
})

it('does not retry invalid control data or let a pending retry outlive reset', async () => {
  vi.useFakeTimers()
  try {
    const request = vi.fn()
    const lead = createLeadState({ request } as never, () => true)
    lead.changed({ method: 'lead/chats/controlChanged', params: { project: '/w', chats: [], problem: { kind: 'invalid', message: 'Reset required' } } } as never)
    await vi.advanceTimersByTimeAsync(1000)
    expect(request).not.toHaveBeenCalled()
    lead.changed({ method: 'lead/chats/controlChanged', params: { project: '/w', chats: [], problem: { kind: 'transient', message: 'Try later' } } } as never)
    lead.reset()
    await vi.advanceTimersByTimeAsync(1000)
    expect(request).not.toHaveBeenCalled()
  } finally { vi.useRealTimers() }
})

for (const upgrade of [false, true]) it(`automatically re-reads an escalated I/O state once (transient upgrade=${upgrade})`, async () => {
  vi.useFakeTimers()
  try {
    const good = { project: '/w', chats: [{ id: 'fixture:s1', holder: 'person', sent: [] }] }
    const escalated = { ...good, problem: { kind: 'invalid', retryable: true, message: 'Try again, or confirm Reset.' } }
    const request = vi.fn().mockResolvedValue(upgrade ? { ...good, problem: { kind: 'transient', message: 'Read failed' } } : escalated)
    const lead = createLeadState({ request } as never, () => true)
    if (upgrade) {
      lead.changed({ method: 'lead/chats/controlChanged', params: { ...good, problem: { kind: 'transient', message: 'Read failed' } } } as never)
      await vi.advanceTimersByTimeAsync(1000)
      expect(request).toHaveBeenCalledOnce()
    }
    request.mockResolvedValue(escalated)
    lead.changed({ method: 'lead/chats/controlChanged', params: escalated } as never)
    const before = request.mock.calls.length
    await vi.advanceTimersByTimeAsync(1000)
    expect(request).toHaveBeenCalledTimes(before + 1)
    await vi.advanceTimersByTimeAsync(5000)
    expect(request).toHaveBeenCalledTimes(before + 1)
    request.mockResolvedValue(good)
    await lead.readChatControl()
    expect(lead.state.chatControlProblem).toBeNull()
    expect(lead.state.chats[0]?.holder).toBe('person')
    lead.reset()
  } finally { vi.useRealTimers() }
})

it('tracks manual stop capability across projections at the same revision and clears it when omitted', async () => {
  const { createLeadState } = await load()
  const facade = createLeadState({ request: vi.fn() }, () => true)
  const stopped = projection(7, 'stopped')
  facade.changed({ method: 'lead/changed', params: stopped })
  expect(facade.state.canStop).toBeUndefined()
  facade.changed({ method: 'lead/changed', params: { ...stopped, canStop: true } })
  expect(facade.state.canStop).toBe(true)
  facade.changed({ method: 'lead/changed', params: { ...stopped, canStop: false } })
  expect(facade.state.canStop).toBe(false)
  facade.changed({ method: 'lead/changed', params: stopped })
  expect(facade.state.canStop).toBeUndefined()
  facade.changed({ method: 'lead/changed', params: { ...stopped, canStop: true } })
  facade.changed({ method: 'lead/changed', params: { version: 1, revision: 8, error: 'lead-projection-failed' } })
  expect(facade.state.canStop).toBeUndefined()
})
it('shows the read a locked keystore refused once an agent runs the Lead, also when the desk only said it could not be read', async () => {
  const { createLeadState } = await load()
  const view = { version: 1, use: { kind: 'agent', agent: 'alpha' }, next: { kind: 'auto' }, runs: 'agent', keyStored: true, current: 'alpha', model: null, agents: [] }
  let shut = true, answer!: (value: unknown) => void
  const request = vi.fn((method: string) => method === 'lead/thread/read'
    ? shut ? Promise.reject(Object.assign(new Error('locked'), { wireCode: 'lead-key-locked' })) : new Promise(done => { answer = done })
    : Promise.resolve(view))
  const facade = createLeadState({ request }, () => true)
  facade.changed({ method: 'lead/changed', params: { version: 1, revision: 4, error: 'lead-projection-failed' } })
  await expect(facade.readThread()).rejects.toMatchObject({ wireCode: 'lead-key-locked' })
  expect(facade.state.keyLocked).toBe(true)
  shut = false
  await facade.chooseAgent({ use: { kind: 'agent', agent: 'alpha' } })
  // Who runs it is read again while that answer is on its way, as the desk's own word of the change makes a window do.
  await facade.readAgent()
  answer(projection(4))
  await vi.waitFor(() => expect(facade.state.settings).not.toBeNull())
  expect(facade.state.keyLocked).toBeUndefined()
  expect(facade.state.error).toBeNull()
  expect(request.mock.calls.filter(([method]) => method === 'lead/thread/read')).toHaveLength(2)
})
