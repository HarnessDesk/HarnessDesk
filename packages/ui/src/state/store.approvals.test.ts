import { expect, it, vi } from 'vitest'
import { approvalId, runtimeId, sessionId, sessionKey, type AgentEvent, type Approval } from '@harnessdesk/protocol'
import { labelInWindow } from '../lib/sessions'
import type { TransportEvents } from '../lib/transport'
import { AppStore } from './store'

it('returns the transport refusal after restoring the pending approval', async () => {
  const store = new AppStore('ws://localhost:0/')
  const key = sessionKey('acp', 'session-1')
  const approval = {
    id: approvalId('approval-1'), sessionId: sessionId('session-1'), requestedAt: 1,
    type: 'command' as const, command: 'pnpm verify', cwd: '/work', actions: [],
    options: [{ id: 'yes', label: 'Allow', intent: 'approve' as const }, { id: 'no', label: 'Deny', intent: 'deny' as const }],
  }
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtimeId('acp'), { type: 'approval/requested', approval } as AgentEvent)
  vi.spyOn(store.transport, 'request').mockRejectedValue(new Error('The approval was already answered.'))

  const result = await store.respondToApproval(key, approval.id, { type: 'option', optionId: 'yes' })

  expect(result).toEqual({ ok: false, message: 'The approval was already answered.' })
  expect(store.getSnapshot().approvals).toEqual([{ key, approval }])
})

it('does not restore a pending approval over a newer request with the same id', async () => {
  const store = new AppStore('ws://localhost:0/')
  const key = sessionKey('acp', 'session-1')
  const original = {
    id: approvalId('approval-1'), sessionId: sessionId('session-1'), requestedAt: 1,
    type: 'command' as const, command: 'pnpm verify', cwd: '/work', actions: [],
    options: [{ id: 'yes', label: 'Allow', intent: 'approve' as const }, { id: 'no', label: 'Deny', intent: 'deny' as const }],
  }
  const fresh = { ...original, requestedAt: 2 }
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtimeId('acp'), { type: 'approval/requested', approval: original } as AgentEvent)
  let refuse!: (error: Error) => void
  vi.spyOn(store.transport, 'request').mockReturnValue(new Promise((_, reject) => { refuse = reject }))

  const answering = store.respondToApproval(key, original.id, { type: 'option', optionId: 'yes' })
  handlers.onEvent(runtimeId('acp'), { type: 'approval/requested', approval: fresh } as AgentEvent)
  refuse(new Error('The earlier request was already answered.'))

  const result = await answering
  expect(result).toEqual({ ok: false, message: 'The earlier request was already answered.' })
  expect(store.getSnapshot().approvals).toEqual([{ key, approval: fresh }])
})

it('keeps an expired request in the inbox and a late answer cannot send or restore it', async () => {
  const store = new AppStore('ws://localhost:0/')
  Object.assign(store.getSnapshot(), { preferencesLoaded: true })
  const request = vi.spyOn(store.transport, 'request').mockResolvedValue({} as never)
  const key = sessionKey('fixture', 'session')
  const approval = { id: approvalId('ask'), sessionId: sessionId('session'), requestedAt: 1,
    type: 'userInput' as const, tool: 'question', questions: [] }
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtimeId('fixture'), { type: 'approval/requested', approval })
  handlers.onEvent(runtimeId('fixture'), { type: 'approval/resolved', sessionId: approval.sessionId, approvalId: approval.id, resolution: { outcome: 'expired' } })
  const message = 'Expired — the agent stopped waiting for an answer.'
  expect(store.getSnapshot().inbox).toContainEqual(expect.objectContaining({ title: 'Question expired', body: message,
    from: expect.objectContaining({ runtime: 'fixture', sessionId: 'session' }) }))
  expect(await store.respondToApproval(key, approval.id, { type: 'cancel' })).toEqual({ ok: false, message })
  expect(request.mock.calls.some(([method]) => method === 'approval/respond')).toBe(false)
  expect(store.getSnapshot().approvals).toHaveLength(0)
})

it('an expired request says what it was and which chat it was in, though this window never opened that chat', () => {
  const store = new AppStore('ws://localhost:0/')
  const row = { id: sessionId('session'), runtime: runtimeId('fixture'), preview: 'Which players?', cwd: '/game', createdAt: 1, updatedAt: 1, status: { type: 'idle' as const }, archived: false }
  Object.assign(store.getSnapshot(), { preferencesLoaded: true, historyIdentity: [row] })
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  const expire = (approval: Approval) => {
    handlers.onEvent(runtimeId('fixture'), { type: 'approval/requested', approval })
    handlers.onEvent(runtimeId('fixture'), { type: 'approval/resolved', sessionId: approval.sessionId, approvalId: approval.id, resolution: { outcome: 'expired' } })
  }
  expire({ id: approvalId('ask'), sessionId: row.id, requestedAt: 1, type: 'userInput', tool: 'question', questions: [] })
  expire({ id: approvalId('run'), sessionId: row.id, requestedAt: 2, type: 'permission', summary: 'Run the build?', options: [] } as unknown as Approval)
  expect(store.getSnapshot().inbox.map(item => [item.title, item.from?.name]).sort()).toEqual([['Approval expired', 'Which players?'], ['Question expired', 'Which players?']])
})

it('a chat that changed agents is called by its row\'s name, not by its newest part\'s', () => {
  const row = (id: string, title: string) => ({ id: sessionId(id), runtime: runtimeId('fixture'), title, preview: title, cwd: '/game', createdAt: 1, updatedAt: 1, status: { type: 'idle' as const }, archived: false })
  const segments = ['first', 'second'].map(id => ({ runtime: runtimeId('fixture'), sessionId: sessionId(id) }))
  const lineage = { conversationId: 'one', segments } as never
  const snapshot = { ...new AppStore('ws://localhost:0/').getSnapshot(), historyIdentity: [row('first', 'Snake game'), row('second', 'Continue the work')],
    conversationLineages: new Map(segments.map(one => [sessionKey(one.runtime, one.sessionId), lineage])) }
  expect(labelInWindow(snapshot, 'fixture', 'second')).toBe('Snake game')
})

it('a stopped or elsewhere-answered request leaves no expiry warning', () => {
  const store = new AppStore('ws://localhost:0/')
  Object.assign(store.getSnapshot(), { preferencesLoaded: true })
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  for (const [id, resolution] of [
    ['stopped', { outcome: 'abandoned', reason: 'The turn was stopped before it was answered.' }],
    ['elsewhere', { outcome: 'abandoned', reason: 'Answered in another client.' }],
    ['beside a declined one', { outcome: 'expired', besideDecline: true }],
  ] as const) {
    const approval = { id: approvalId(id), sessionId: sessionId('session'), requestedAt: 1, type: 'userInput' as const, tool: 'question', questions: [] }
    handlers.onEvent(runtimeId('fixture'), { type: 'approval/requested', approval })
    handlers.onEvent(runtimeId('fixture'), { type: 'approval/resolved', sessionId: approval.sessionId, approvalId: approval.id, resolution })
  }
  expect(store.getSnapshot().approvals).toHaveLength(0)
  expect(store.getSnapshot().inbox.some(item => item.title.endsWith('expired'))).toBe(false)
})

it('does not revive a card when expiry crosses an in-flight refusal', async () => {
  const store = new AppStore('ws://localhost:0/')
  const key = sessionKey('fixture', 'session')
  const approval = { id: approvalId('site'), sessionId: sessionId('session'), requestedAt: 2,
    type: 'permission' as const, summary: 'Allow access to example.com?', networkAccess: { host: 'example.com' }, options: [] }
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtimeId('fixture'), { type: 'approval/requested', approval })
  let reject!: (error: Error) => void
  vi.spyOn(store.transport, 'request').mockReturnValue(new Promise((_, fail) => { reject = fail }))
  const sent = store.respondToApproval(key, approval.id, { type: 'cancel' })
  handlers.onEvent(runtimeId('fixture'), { type: 'approval/resolved', sessionId: approval.sessionId, approvalId: approval.id, resolution: { outcome: 'expired' } })
  reject(new Error('No approval is pending'))
  expect(await sent).toEqual({ ok: false, message: 'Expired — the agent stopped waiting for an answer.' })
  expect(store.getSnapshot().approvals).toHaveLength(0)
  expect(store.getSnapshot().notices.some(notice => notice.level === 'error')).toBe(false)
})

it.each([false, true])('keeps a still-pending question after an expired receipt (settled during send: %s)', async settled => {
  const store = new AppStore('ws://localhost:0/')
  const key = sessionKey('fixture', 'session')
  const approval = { id: approvalId('ask'), sessionId: sessionId('session'), requestedAt: 1,
    type: 'userInput' as const, tool: 'question', questions: [] }
  const runtime = runtimeId('fixture')
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'approval/requested', approval })
  const decision = { type: 'answers' as const, answers: { q: ['one'] } }
  let finish!: (receipt: never) => void
  vi.spyOn(store.transport, 'request').mockReturnValue(new Promise(resolve => { finish = resolve }))
  const result = store.respondToApproval(key, approval.id, decision)
  if (settled) handlers.onEvent(runtime, { type: 'approval/resolved', sessionId: approval.sessionId, approvalId: approval.id,
    resolution: { outcome: 'decided', decision } })
  finish({ outcome: 'expired', pending: true } as never)
  expect(await result).toMatchObject({ ok: false })
  expect(store.getSnapshot().approvals).toEqual(settled ? [] : [{ key, approval }])
})
