import { expect, it, vi } from 'vitest'
import { approvalId, runtimeId, sessionId, sessionKey, type AgentEvent } from '@harnessdesk/protocol'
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

it('refreshes a visible server request when the host withdraws its launch choices', () => {
  const store = new AppStore('ws://localhost:0/')
  const runtime = runtimeId('fixture')
  const session = sessionId('session')
  const original = {
    id: approvalId('held-server'), sessionId: session, requestedAt: 1, gateway: true,
    type: 'permission' as const, summary: 'Run this conversation’s servers outside its sandbox?',
    options: [{ id: 'allow', label: 'Allow once', intent: 'approve' as const }],
  }
  const updated = {
    ...original, summary: 'Server start is still waiting', reason: 'The agent has gone on. Dismiss to cancel this server start.',
    options: [{ id: 'refuse', label: 'Dismiss', intent: 'cancel' as const }],
  }
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'approval/requested', approval: original })
  handlers.onEvent(runtime, { type: 'approval/requested', approval: updated })
  expect(store.getSnapshot().approvals).toEqual([{ key: sessionKey(runtime, session), approval: updated }])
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
  expect(store.getSnapshot().inbox).toContainEqual(expect.objectContaining({ title: 'Approval expired', body: message,
    from: expect.objectContaining({ runtime: 'fixture', sessionId: 'session' }) }))
  expect(await store.respondToApproval(key, approval.id, { type: 'cancel' })).toEqual({ ok: false, message })
  expect(request.mock.calls.some(([method]) => method === 'approval/respond')).toBe(false)
  expect(store.getSnapshot().approvals).toHaveLength(0)
})

it('a stopped or elsewhere-answered request leaves no expiry warning', () => {
  const store = new AppStore('ws://localhost:0/')
  Object.assign(store.getSnapshot(), { preferencesLoaded: true })
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  for (const [id, resolution] of [
    ['stopped', { outcome: 'abandoned', reason: 'The turn was stopped before it was answered.' }],
    ['elsewhere', { outcome: 'abandoned', reason: 'Answered in another client.' }],
  ] as const) {
    const approval = { id: approvalId(id), sessionId: sessionId('session'), requestedAt: 1, type: 'userInput' as const, tool: 'question', questions: [] }
    handlers.onEvent(runtimeId('fixture'), { type: 'approval/requested', approval })
    handlers.onEvent(runtimeId('fixture'), { type: 'approval/resolved', sessionId: approval.sessionId, approvalId: approval.id, resolution })
  }
  expect(store.getSnapshot().approvals).toHaveLength(0)
  expect(store.getSnapshot().inbox.some(item => item.title === 'Approval expired')).toBe(false)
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
