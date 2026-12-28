import { hash } from 'fast-sha256'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { approvalId, canonicalTranscriptBody, itemId, reduceAll, runtimeId, sessionId, sessionKey, turnId, type AgentEvent, type AgentItem, type ItemDelta, type Session } from '@harnessdesk/protocol'
import type { TransportEvents } from '../lib/transport'
import { AppStore } from './store'

const digest = (body: Session) => Array.from(hash(new TextEncoder().encode(canonicalTranscriptBody(body.turns).canonical)), byte => byte.toString(16).padStart(2, '0')).join('')
const runtime = runtimeId('example')
const first = sessionId('first'), second = sessionId('second')
const fence = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
const body = (id: typeof first): Session => ({ id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] })

beforeEach(() => vi.stubGlobal('sessionStorage', undefined))
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('routes a fenced nested approval without invalidating an unrelated transcript', async () => {
  const store = new AppStore('ws://localhost:0/')
  await store.disableTranscriptCache()
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string, params: { sessionId: typeof first }) => {
    const session = body(params.sessionId)
    return method === 'session/cache-snapshot' ? { session, watermark: fence, identity: digest(session) } : null
  }) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: body(first) })
  handlers.onEvent(runtime, { type: 'session/started', session: body(second) })
  expect(await store.verifyTranscriptCache(runtime, second)).toBe(true)
  handlers.onEvent(runtime, { type: 'approval/requested', approval: { type: 'permission', id: approvalId('approval'), sessionId: first, requestedAt: 0, summary: 'Synthetic', options: [] } }, { ...fence, sequence: 2, revision: 2 })
  expect(store.getSnapshot().approvals).toHaveLength(1)
  expect(store.transcriptCacheVerified(runtime, second)).toBe(true)
})

it('restores a released body after a fenced title, status and turn start', async () => {
  const original = body(first), key = sessionKey(runtime, first)
  const turn = { id: turnId('new-turn'), status: 'inProgress' as const, items: [] }
  const updated: Session = { ...original, title: 'Synthetic title', status: { type: 'active' }, turns: [turn] }
  let release!: (value: unknown) => void, snapshots = 0
  const held = new Promise(resolve => { release = resolve })
  const store = new AppStore('ws://localhost:0/')
  await store.disableTranscriptCache()
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => {
    if (method === 'session/prepare-eviction') return { ...fence, identity: digest(original) }
    if (method === 'session/cache-snapshot') return ++snapshots === 1 ? { session: original, watermark: fence, identity: digest(original) } : held
    return null
  }) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: original })
  expect(await store.unloadTranscript(runtime, first)).toBe(true)
  handlers.onEvent(runtime, { type: 'session/title', sessionId: first, title: 'Synthetic title' }, { ...fence, sequence: 2, revision: 2 })
  handlers.onEvent(runtime, { type: 'session/status', sessionId: first, status: { type: 'active' } }, { ...fence, sequence: 3, revision: 3 })
  handlers.onEvent(runtime, { type: 'turn/started', sessionId: first, turn }, { ...fence, sequence: 4, revision: 4 })
  release({ session: updated, watermark: { ...fence, sequence: 4, revision: 4 }, identity: digest(updated) })
  await vi.waitFor(() => expect(store.getSnapshot().sessions.get(key)).toMatchObject({ itemsLoaded: true, title: 'Synthetic title', turns: [turn] }))
})

it('restores a completed assistant turn only when its full captured output is present', async () => {
  const original = body(first), key = sessionKey(runtime, first), turn = turnId('turn'), item = { id: itemId('item'), type: 'assistantMessage' as const, text: 'Synthetic output' }
  const started = { id: turn, status: 'inProgress' as const, items: [] }, completed = { id: turn, status: 'completed' as const, items: [item] }
  const updated: Session = { ...original, turns: [completed] }
  let release!: (value: unknown) => void, snapshots = 0
  const held = new Promise(resolve => { release = resolve })
  const store = new AppStore('ws://localhost:0/')
  await store.disableTranscriptCache()
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => {
    if (method === 'session/prepare-eviction') return { ...fence, identity: digest(original) }
    if (method === 'session/cache-snapshot') return ++snapshots === 1 ? { session: original, watermark: fence, identity: digest(original) } : held
    return null
  }) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: original })
  expect(await store.unloadTranscript(runtime, first)).toBe(true)
  handlers.onEvent(runtime, { type: 'turn/started', sessionId: first, turn: started }, { ...fence, sequence: 2, revision: 2 })
  handlers.onEvent(runtime, { type: 'item/started', sessionId: first, turnId: turn, item: { ...item, text: '' } }, { ...fence, sequence: 3, revision: 3 })
  handlers.onEvent(runtime, { type: 'item/delta', sessionId: first, turnId: turn, itemId: item.id, delta: { kind: 'assistantText', text: item.text } }, { ...fence, sequence: 4, revision: 4 })
  handlers.onEvent(runtime, { type: 'item/completed', sessionId: first, turnId: turn, item }, { ...fence, sequence: 5, revision: 5 })
  handlers.onEvent(runtime, { type: 'turn/completed', sessionId: first, turn: completed }, { ...fence, sequence: 6, revision: 6 })
  release({ session: updated, watermark: { ...fence, sequence: 6, revision: 6 }, identity: digest(updated) })
  await vi.waitFor(() => expect(store.getSnapshot().sessions.get(key)?.turns).toEqual([completed]))
})

it('reconciles a connected user and command turn from its full current snapshot', async () => {
  const original: Session = { ...body(first), turns: [{ id: turnId('old'), status: 'completed', items: [{ id: itemId('old-item'), type: 'assistantMessage', text: 'Synthetic existing history' }] }] }
  const key = sessionKey(runtime, first), turn = turnId('command-turn')
  const user = { id: itemId('user'), type: 'userMessage' as const, content: [{ type: 'text' as const, text: 'Synthetic question' }] }
  const started = { id: turn, status: 'inProgress' as const, items: [user] }
  const initialCommand = { id: itemId('command'), type: 'command' as const, command: 'synthetic', cwd: '/example', origin: 'agent' as const, status: 'inProgress' as const, actions: [], output: '' }
  const finalCommand = { ...initialCommand, status: 'completed' as const, output: 'Synthetic output', exitCode: 0 }
  const completed = { ...started, status: 'completed' as const, items: [user, finalCommand] }
  const updated: Session = { ...original, title: 'Synthetic title', turns: [...original.turns, completed] }
  let release!: (value: unknown) => void, snapshots = 0
  const held = new Promise(resolve => { release = resolve })
  const store = new AppStore('ws://localhost:0/')
  await store.disableTranscriptCache()
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => {
    if (method === 'session/prepare-eviction') return { ...fence, identity: digest(original) }
    if (method === 'session/cache-snapshot') return ++snapshots === 1 ? { session: original, watermark: fence, identity: digest(original) } : held
    return null
  }) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: original })
  expect(await store.unloadTranscript(runtime, first)).toBe(true)
  const emit = (event: Parameters<typeof handlers.onEvent>[1], sequence: number) => handlers.onEvent(runtime, event, { ...fence, sequence, revision: sequence })
  emit({ type: 'session/status', sessionId: first, status: { type: 'active' } }, 2)
  emit({ type: 'session/title', sessionId: first, title: 'Synthetic title' }, 3)
  emit({ type: 'turn/started', sessionId: first, turn: started }, 4)
  emit({ type: 'item/started', sessionId: first, turnId: turn, item: initialCommand }, 5)
  emit({ type: 'item/delta', sessionId: first, turnId: turn, itemId: initialCommand.id, delta: { kind: 'commandOutput', stream: 'stdout', chunk: 'Synthetic output' } }, 6)
  emit({ type: 'item/completed', sessionId: first, turnId: turn, item: finalCommand }, 7)
  emit({ type: 'turn/completed', sessionId: first, turn: completed }, 8)
  emit({ type: 'session/status', sessionId: first, status: { type: 'idle' } }, 9)
  release({ session: updated, watermark: { ...fence, sequence: 9, revision: 9 }, identity: digest(updated) })
  await vi.waitFor(() => expect(store.getSnapshot().sessions.get(key)?.turns).toEqual(updated.turns))
})

it.each([['wrong-generation', true], ['other-memory', true], ['out-of-order', true], ['sequence-gap', true], ['diff-left-out', true], ['missing-turn', false], ['wrong-item', false]] as const)(
  'puts a released body back after %s only when the copy has every message heard: %s', async (failure, opened) => {
    const original = body(first), key = sessionKey(runtime, first), turn = turnId('turn')
    const item = { id: itemId('item'), type: 'assistantMessage' as const, text: 'Synthetic output' }
    const started = { id: turn, status: 'inProgress' as const, items: [item] }
    const updated: Session = { ...original, ...(failure === 'other-memory' ? { memory: false } : { title: 'Synthetic title' }), turns: failure === 'missing-turn' ? [] : [{ ...started, items: failure === 'wrong-item' ? [{ ...item, text: 'Other' }] : [item] }] }
    let release!: (value: unknown) => void, snapshots = 0
    const held = new Promise(resolve => { release = resolve })
    const store = new AppStore('ws://localhost:0/')
    await store.disableTranscriptCache()
    vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => {
      if (method === 'session/prepare-eviction') return { ...fence, identity: digest(original) }
      if (method === 'session/cache-snapshot') return ++snapshots === 1 ? { session: original, watermark: fence, identity: digest(original) } : held
      return null
    }) as never)
    const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
    handlers.onEvent(runtime, { type: 'session/started', session: original })
    expect(await store.unloadTranscript(runtime, first)).toBe(true)
    handlers.onEvent(runtime, failure === 'other-memory' ? { type: 'session/memory', sessionId: first, enabled: true } : { type: 'session/title', sessionId: first, title: 'Synthetic title' }, { ...fence, sequence: 2, revision: 2 })
    handlers.onEvent(runtime, { type: 'turn/started', sessionId: first, turn: started }, { ...fence, sequence: failure === 'out-of-order' ? 2 : failure === 'sequence-gap' ? 4 : 3, revision: failure === 'out-of-order' ? 2 : failure === 'sequence-gap' ? 4 : 3 })
    if (failure === 'diff-left-out') handlers.onEvent(runtime, { type: 'turn/diff', sessionId: first, turnId: turn, diff: 'Synthetic diff' }, { ...fence, sequence: 4, revision: 4 })
    release({ session: updated, watermark: { ...fence, generation: failure === 'wrong-generation' ? 'other' : fence.generation, sequence: failure === 'missing-turn' ? 3 : 5, revision: failure === 'missing-turn' ? 3 : 5 }, identity: digest(updated) })
    await Promise.resolve()
    await store.restoreTranscript(runtime, first, false) // settle any response started before the final event
    expect(await store.restoreTranscript(runtime, first, false)).toBe(opened)
    expect(store.getSnapshot().sessions.get(key)).toMatchObject({ itemsLoaded: opened, turns: !opened ? [] : failure === 'diff-left-out' ? [{ ...started, diff: 'Synthetic diff' }] : updated.turns })
  },
)

it('does not retire captured item order when a covering snapshot reverses it', async () => {
  const original = body(first), key = sessionKey(runtime, first)
  const firstItem = { id: itemId('first-item'), type: 'userMessage' as const, content: [{ type: 'text' as const, text: 'first' }] }
  const secondItem = { id: itemId('second-item'), type: 'userMessage' as const, content: [{ type: 'text' as const, text: 'second' }] }
  const turn = { id: turnId('turn'), status: 'inProgress' as const, items: [firstItem, secondItem] }
  const reversed: Session = { ...original, turns: [{ ...turn, items: [secondItem, firstItem] }] }
  let release!: (value: unknown) => void, snapshots = 0
  const held = new Promise(resolve => { release = resolve })
  const store = new AppStore('ws://localhost:0/')
  await store.disableTranscriptCache()
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => {
    if (method === 'session/prepare-eviction') return { ...fence, identity: digest(original) }
    if (method === 'session/cache-snapshot') return ++snapshots === 1 ? { session: original, watermark: fence, identity: digest(original) } : held
    return null
  }) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: original })
  expect(await store.unloadTranscript(runtime, first)).toBe(true)
  handlers.onEvent(runtime, { type: 'turn/started', sessionId: first, turn }, { ...fence, sequence: 2, revision: 2 })
  release({ session: reversed, watermark: { ...fence, sequence: 2, revision: 2 }, identity: digest(reversed) })
  expect(await store.restoreTranscript(runtime, first, false)).toBe(false)
  expect(store.getSnapshot().sessions.get(key)).toMatchObject({ itemsLoaded: false, turns: [] })
})

it('reconciles a full session-start replay before connected activity', async () => {
  const original: Session = { ...body(first), turns: [{ id: turnId('old'), status: 'completed', items: [{ id: itemId('old-item'), type: 'assistantMessage', text: 'Synthetic previous' }] }] }
  const key = sessionKey(runtime, first), updated: Session = { ...original, title: 'Synthetic resumed' }
  let release!: (value: unknown) => void, snapshots = 0
  const held = new Promise(resolve => { release = resolve })
  const store = new AppStore('ws://localhost:0/')
  await store.disableTranscriptCache()
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => {
    if (method === 'session/prepare-eviction') return { ...fence, identity: digest(original) }
    if (method === 'session/cache-snapshot') return ++snapshots === 1 ? { session: original, watermark: fence, identity: digest(original) } : held
    return null
  }) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: original })
  expect(await store.unloadTranscript(runtime, first)).toBe(true)
  handlers.onEvent(runtime, { type: 'session/started', session: original }, { ...fence, sequence: 2, revision: 2 })
  handlers.onEvent(runtime, { type: 'session/title', sessionId: first, title: 'Synthetic resumed' }, { ...fence, sequence: 3, revision: 3 })
  release({ session: updated, watermark: { ...fence, sequence: 3, revision: 3 }, identity: digest(updated) })
  await vi.waitFor(() => expect(store.getSnapshot().sessions.get(key)).toMatchObject({ itemsLoaded: true, title: 'Synthetic resumed', turns: original.turns }))
})

it('does not mistake text already in the released body for a newly observed delta', async () => {
  const original: Session = { ...body(first), turns: [{ id: turnId('turn'), status: 'completed', items: [{ id: itemId('item'), type: 'assistantMessage', text: 'Synthetic echo' }] }] }
  const key = sessionKey(runtime, first)
  let release!: (value: unknown) => void, snapshots = 0
  const held = new Promise(resolve => { release = resolve })
  const store = new AppStore('ws://localhost:0/')
  await store.disableTranscriptCache()
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => {
    if (method === 'session/prepare-eviction') return { ...fence, identity: digest(original) }
    if (method === 'session/cache-snapshot') return ++snapshots === 1 ? { session: original, watermark: fence, identity: digest(original) } : held
    return null
  }) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: original })
  expect(await store.unloadTranscript(runtime, first)).toBe(true)
  handlers.onEvent(runtime, { type: 'item/delta', sessionId: first, turnId: turnId('turn'), itemId: itemId('item'), delta: { kind: 'assistantText', text: 'echo' } }, { ...fence, sequence: 2, revision: 2 })
  release({ session: original, watermark: { ...fence, sequence: 2, revision: 2 }, identity: digest(original) })
  expect(await store.restoreTranscript(runtime, first, false)).toBe(false)
  expect(store.getSnapshot().sessions.get(key)).toMatchObject({ itemsLoaded: false, turns: [] })
})

it('does not replace the original released history with only a newly observed turn', async () => {
  const original: Session = { ...body(first), turns: [{ id: turnId('old'), status: 'completed', items: [{ id: itemId('old-item'), type: 'assistantMessage', text: 'Synthetic original' }] }] }
  const key = sessionKey(runtime, first), turn = { id: turnId('new'), status: 'inProgress' as const, items: [] }
  const truncated: Session = { ...original, turns: [turn] }
  let release!: (value: unknown) => void, snapshots = 0
  const held = new Promise(resolve => { release = resolve })
  const store = new AppStore('ws://localhost:0/')
  await store.disableTranscriptCache()
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => {
    if (method === 'session/prepare-eviction') return { ...fence, identity: digest(original) }
    if (method === 'session/cache-snapshot') return ++snapshots === 1 ? { session: original, watermark: fence, identity: digest(original) } : held
    return null
  }) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: original })
  expect(await store.unloadTranscript(runtime, first)).toBe(true)
  handlers.onEvent(runtime, { type: 'turn/started', sessionId: first, turn }, { ...fence, sequence: 2, revision: 2 })
  release({ session: truncated, watermark: { ...fence, sequence: 2, revision: 2 }, identity: digest(truncated) })
  expect(await store.restoreTranscript(runtime, first, false)).toBe(false)
  expect(store.getSnapshot().sessions.get(key)).toMatchObject({ itemsLoaded: false, turns: [] })
})

it('delivers a released session approval once while retaining its event fence', async () => {
  const original = body(first), key = sessionKey(runtime, first)
  let release!: (value: unknown) => void, snapshots = 0
  const held = new Promise(resolve => { release = resolve })
  const store = new AppStore('ws://localhost:0/')
  await store.disableTranscriptCache()
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => {
    if (method === 'session/prepare-eviction') return { ...fence, identity: digest(original) }
    if (method === 'session/cache-snapshot') return ++snapshots === 1 ? { session: original, watermark: fence, identity: digest(original) } : held
    return null
  }) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: original })
  expect(await store.unloadTranscript(runtime, first)).toBe(true)
  const event = { type: 'approval/requested' as const, approval: { type: 'permission' as const, id: approvalId('approval'), sessionId: first, requestedAt: 0, summary: 'Synthetic', options: [] } }
  const next = { ...fence, sequence: 2, revision: 2 }
  handlers.onEvent(runtime, event, next)
  handlers.onEvent(runtime, event, next)
  expect(store.getSnapshot().approvals).toHaveLength(1)
  release({ session: original, watermark: next, identity: digest(original) })
  await vi.waitFor(() => expect(store.getSnapshot().sessions.get(key)?.itemsLoaded).toBe(true))
  expect(store.getSnapshot().approvals).toHaveLength(1)
})

it('restores after valid Host read entry and exit invalidations surround a session replay', async () => {
  const original = body(first), key = sessionKey(runtime, first)
  let release!: (value: unknown) => void, snapshots = 0
  const held = new Promise(resolve => { release = resolve }), store = new AppStore('ws://localhost:0/')
  await store.disableTranscriptCache()
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/prepare-eviction' ? { ...fence, identity: digest(original) } : method === 'session/cache-snapshot' ? ++snapshots === 1 ? { session: original, watermark: fence, identity: digest(original) } : held : null) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: original })
  expect(await store.unloadTranscript(runtime, first)).toBe(true)
  handlers.onNotification({ method: 'session/cache-invalidated', params: { runtime, sessionId: first, watermark: { ...fence, sequence: 2, revision: 2 } } })
  handlers.onEvent(runtime, { type: 'session/started', session: original }, { ...fence, sequence: 3, revision: 3 })
  handlers.onNotification({ method: 'session/cache-invalidated', params: { runtime, sessionId: first, watermark: { ...fence, sequence: 4, revision: 4 } } })
  handlers.onEvent(runtime, { type: 'session/title', sessionId: first, title: 'Synthetic' }, { ...fence, sequence: 5, revision: 5 })
  const updated: Session = { ...original, title: 'Synthetic' }
  release({ session: updated, watermark: { ...fence, sequence: 5, revision: 5 }, identity: digest(updated) })
  await vi.waitFor(() => expect(store.getSnapshot().sessions.get(key)).toMatchObject({ itemsLoaded: true, title: 'Synthetic' }))
})

it('restores an old assistant item appended after a full session replay', async () => {
  const original: Session = { ...body(first), turns: [{ id: turnId('old'), status: 'completed', items: [{ id: itemId('item'), type: 'assistantMessage', text: 'old ' }] }] }
  const updated: Session = { ...original, turns: [{ ...original.turns[0]!, items: [{ id: itemId('item'), type: 'assistantMessage', text: 'old new' }] }] }
  const key = sessionKey(runtime, first); let release!: (value: unknown) => void, snapshots = 0
  const held = new Promise(resolve => { release = resolve }), store = new AppStore('ws://localhost:0/')
  await store.disableTranscriptCache()
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/prepare-eviction' ? { ...fence, identity: digest(original) } : method === 'session/cache-snapshot' ? ++snapshots === 1 ? { session: original, watermark: fence, identity: digest(original) } : held : null) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: original })
  expect(await store.unloadTranscript(runtime, first)).toBe(true)
  handlers.onEvent(runtime, { type: 'session/started', session: original }, { ...fence, sequence: 2, revision: 2 })
  handlers.onEvent(runtime, { type: 'item/delta', sessionId: first, turnId: turnId('old'), itemId: itemId('item'), delta: { kind: 'assistantText', text: 'new' } }, { ...fence, sequence: 3, revision: 3 })
  release({ session: updated, watermark: { ...fence, sequence: 3, revision: 3 }, identity: digest(updated) })
  await vi.waitFor(() => expect(store.getSnapshot().sessions.get(key)?.turns).toEqual(updated.turns))
})

it('covers ordinary memory and closed metadata from the complete snapshot', async () => {
  const original = body(first), updated: Session = { ...original, memory: true }, key = sessionKey(runtime, first)
  let release!: (value: unknown) => void, snapshots = 0
  const held = new Promise(resolve => { release = resolve }), store = new AppStore('ws://localhost:0/')
  await store.disableTranscriptCache()
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/prepare-eviction' ? { ...fence, identity: digest(original) } : method === 'session/cache-snapshot' ? ++snapshots === 1 ? { session: original, watermark: fence, identity: digest(original) } : held : null) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: original });expect(await store.unloadTranscript(runtime, first)).toBe(true)
  handlers.onEvent(runtime, { type: 'session/memory', sessionId: first, enabled: true }, { ...fence, sequence: 2, revision: 2 })
  handlers.onEvent(runtime, { type: 'session/closed', sessionId: first }, { ...fence, sequence: 3, revision: 3 })
  release({ session: updated, watermark: { ...fence, sequence: 3, revision: 3 }, identity: digest(updated) })
  await vi.waitFor(() => expect(store.getSnapshot().sessions.get(key)).toMatchObject({ itemsLoaded: true, memory: true }))
})

it('covers a complete reasoning item with exact snapshot fields', async () => {
  const original = body(first), key = sessionKey(runtime, first), tid = turnId('reason')
  const initial = { id: itemId('reason'), type: 'reasoning' as const, summary: [] as string[], content: [] as string[] }
  const complete = { ...initial, summary: ['Synthetic reasoning'], content: ['Synthetic detail'] }
  const updated: Session = { ...original, turns: [{ id: tid, status: 'completed', items: [complete] }] }
  let release!: (value: unknown) => void, snapshots = 0
  const held = new Promise(resolve => { release = resolve }), store = new AppStore('ws://localhost:0/')
  await store.disableTranscriptCache()
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/prepare-eviction' ? { ...fence, identity: digest(original) } : method === 'session/cache-snapshot' ? ++snapshots === 1 ? { session: original, watermark: fence, identity: digest(original) } : held : null) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: original });expect(await store.unloadTranscript(runtime, first)).toBe(true)
  handlers.onEvent(runtime, { type: 'turn/started', sessionId: first, turn: { id: tid, status: 'inProgress', items: [] } }, { ...fence, sequence: 2, revision: 2 })
  handlers.onEvent(runtime, { type: 'item/started', sessionId: first, turnId: tid, item: initial }, { ...fence, sequence: 3, revision: 3 })
  handlers.onEvent(runtime, { type: 'item/completed', sessionId: first, turnId: tid, item: complete }, { ...fence, sequence: 4, revision: 4 })
  handlers.onEvent(runtime, { type: 'turn/completed', sessionId: first, turn: updated.turns[0]! }, { ...fence, sequence: 5, revision: 5 })
  release({ session: updated, watermark: { ...fence, sequence: 5, revision: 5 }, identity: digest(updated) })
  await vi.waitFor(() => expect(store.getSnapshot().sessions.get(key)?.turns).toEqual(updated.turns))
})

it.each(['key-order', 'array-order'] as const)('uses canonical wire equality for %s', async kind => {
  const one = { type: 'text' as const, text: 'first' }, two = { type: 'text' as const, text: 'second' }
  const reordered = { text: 'first', type: 'text' as const }
  const original: Session = { ...body(first), turns: [{ id: turnId('turn'), status: 'completed', items: [{ id: itemId('item'), type: 'userMessage', content: [one, two] }] }] }
  const observed: Session = { ...original, turns: [{ ...original.turns[0]!, items: [{ id: itemId('item'), type: 'userMessage', content: [reordered, two] }] }] }
  const snapshot: Session = kind === 'key-order' ? original : { ...original, turns: [{ ...original.turns[0]!, items: [{ id: itemId('item'), type: 'userMessage', content: [two, one] }] }] }
  const key = sessionKey(runtime, first); let release!: (value: unknown) => void, snapshots = 0
  const held = new Promise(resolve => { release = resolve }), store = new AppStore('ws://localhost:0/')
  await store.disableTranscriptCache()
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/prepare-eviction' ? { ...fence, identity: digest(original) } : method === 'session/cache-snapshot' ? ++snapshots === 1 ? { session: original, watermark: fence, identity: digest(original) } : held : null) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: original });expect(await store.unloadTranscript(runtime, first)).toBe(true)
  handlers.onEvent(runtime, { type: 'session/started', session: observed }, { ...fence, sequence: 2, revision: 2 })
  release({ session: snapshot, watermark: { ...fence, sequence: 2, revision: 2 }, identity: digest(snapshot) })
  expect(await store.restoreTranscript(runtime, first, false)).toBe(kind === 'key-order')
  expect(store.getSnapshot().sessions.get(key)?.itemsLoaded).toBe(kind === 'key-order')
})

it.each(['stale', 'wrong-generation', 'gap'] as const)('puts a whole copy back after a %s exit invalidation', async failure => {
  const original = body(first), key = sessionKey(runtime, first); let release!: (value: unknown) => void, snapshots = 0
  const held = new Promise(resolve => { release = resolve }), store = new AppStore('ws://localhost:0/')
  await store.disableTranscriptCache()
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/prepare-eviction' ? { ...fence, identity: digest(original) } : method === 'session/cache-snapshot' ? ++snapshots === 1 ? { session: original, watermark: fence, identity: digest(original) } : held : null) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: original }); expect(await store.unloadTranscript(runtime, first)).toBe(true)
  handlers.onEvent(runtime, { type: 'session/started', session: original }, { ...fence, sequence: 2, revision: 2 })
  handlers.onNotification({ method: 'session/cache-invalidated', params: { runtime, sessionId: first, watermark: { ...fence, generation: failure === 'wrong-generation' ? 'other' : fence.generation, sequence: failure === 'stale' ? 2 : failure === 'gap' ? 4 : 3, revision: 3 } } })
  release({ session: original, watermark: { ...fence, sequence: 5, revision: 5 }, identity: digest(original) })
  await store.restoreTranscript(runtime, first) // settle the earlier in-flight read
  expect(await store.restoreTranscript(runtime, first)).toBe(true)
  expect(store.getSnapshot().sessions.get(key)).toMatchObject({ itemsLoaded: true })
})

it('covers usage, settings, options, memory and goal only when all snapshot fields agree', async () => {
  const original = body(first), key = sessionKey(runtime, first)
  const tokens = { totalTokens: 3, inputTokens: 1, cachedInputTokens: 0, outputTokens: 2, reasoningOutputTokens: 0 }
  const usage = { total: tokens, last: tokens }, settings = { cwd: '/example', model: 'synthetic' }, goal = { objective: 'Synthetic', status: 'active' as const, tokensUsed: 0, timeUsedSeconds: 0 }
  const updated: Session = { ...original, usage, settings, options: [], memory: true, goal }
  let release!: (value: unknown) => void, snapshots = 0
  const held = new Promise(resolve => { release = resolve }), store = new AppStore('ws://localhost:0/')
  await store.disableTranscriptCache()
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/prepare-eviction' ? { ...fence, identity: digest(original) } : method === 'session/cache-snapshot' ? ++snapshots === 1 ? { session: original, watermark: fence, identity: digest(original) } : held : null) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: original }); expect(await store.unloadTranscript(runtime, first)).toBe(true)
  handlers.onEvent(runtime, { type: 'usage/updated', sessionId: first, usage }, { ...fence, sequence: 2, revision: 2 })
  handlers.onEvent(runtime, { type: 'session/settings', sessionId: first, settings }, { ...fence, sequence: 3, revision: 3 })
  handlers.onEvent(runtime, { type: 'session/options', sessionId: first, options: [] }, { ...fence, sequence: 4, revision: 4 })
  handlers.onEvent(runtime, { type: 'session/memory', sessionId: first, enabled: true }, { ...fence, sequence: 5, revision: 5 })
  handlers.onEvent(runtime, { type: 'session/goal', sessionId: first, goal }, { ...fence, sequence: 6, revision: 6 })
  release({ session: updated, watermark: { ...fence, sequence: 6, revision: 6 }, identity: digest(updated) })
  await vi.waitFor(() => expect(store.getSnapshot().sessions.get(key)).toMatchObject({ itemsLoaded: true, usage, settings, options: [], memory: true, goal }))
})

it('opens a reasoning turn when the final turn status is unobserved', async () => {
  const original = body(first), key = sessionKey(runtime, first), tid = turnId('turn'), iid = itemId('reason')
  const item = { id: iid, type: 'reasoning' as const, summary: ['Synthetic'], content: [] as string[] }
  const updated: Session = { ...original, turns: [{ id: tid, status: 'completed', items: [item] }] }
  let release!: (value: unknown) => void, snapshots = 0
  const held = new Promise(resolve => { release = resolve }), store = new AppStore('ws://localhost:0/')
  await store.disableTranscriptCache()
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/prepare-eviction' ? { ...fence, identity: digest(original) } : method === 'session/cache-snapshot' ? ++snapshots === 1 ? { session: original, watermark: fence, identity: digest(original) } : held : null) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: original }); expect(await store.unloadTranscript(runtime, first)).toBe(true)
  handlers.onEvent(runtime, { type: 'turn/started', sessionId: first, turn: { id: tid, status: 'inProgress', items: [] } }, { ...fence, sequence: 2, revision: 2 })
  handlers.onEvent(runtime, { type: 'item/delta', sessionId: first, turnId: tid, itemId: iid, delta: { kind: 'reasoningSummary', index: 0, text: 'Synthetic' } }, { ...fence, sequence: 3, revision: 3 })
  handlers.onEvent(runtime, { type: 'item/completed', sessionId: first, turnId: tid, item }, { ...fence, sequence: 4, revision: 4 })
  release({ session: updated, watermark: { ...fence, sequence: 4, revision: 4 }, identity: digest(updated) })
  await store.restoreTranscript(runtime, first) // settle the earlier in-flight read
  expect(await store.restoreTranscript(runtime, first)).toBe(true)
  expect(store.getSnapshot().sessions.get(key)).toMatchObject({ itemsLoaded: true, turns: updated.turns })
})

it('opens with any kind of item that the snapshot contains', async () => {
  const original = body(first), key = sessionKey(runtime, first), tid = turnId('turn')
  const item = { id: itemId('tool'), type: 'subagent' as const, action: 'synthetic', status: 'completed' as const, members: [] }
  const updated: Session = { ...original, turns: [{ id: tid, status: 'completed', items: [item] }] }
  let release!: (value: unknown) => void, snapshots = 0
  const held = new Promise(resolve => { release = resolve }), store = new AppStore('ws://localhost:0/')
  await store.disableTranscriptCache()
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/prepare-eviction' ? { ...fence, identity: digest(original) } : method === 'session/cache-snapshot' ? ++snapshots === 1 ? { session: original, watermark: fence, identity: digest(original) } : held : null) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: original }); expect(await store.unloadTranscript(runtime, first)).toBe(true)
  handlers.onEvent(runtime, { type: 'turn/started', sessionId: first, turn: { id: tid, status: 'inProgress', items: [] } }, { ...fence, sequence: 2, revision: 2 })
  handlers.onEvent(runtime, { type: 'item/completed', sessionId: first, turnId: tid, item }, { ...fence, sequence: 3, revision: 3 })
  handlers.onEvent(runtime, { type: 'turn/completed', sessionId: first, turn: updated.turns[0]! }, { ...fence, sequence: 4, revision: 4 })
  release({ session: updated, watermark: { ...fence, sequence: 4, revision: 4 }, identity: digest(updated) })
  await store.restoreTranscript(runtime, first) // settle the snapshot started before the later events
  expect(await store.restoreTranscript(runtime, first)).toBe(true)
  expect(store.getSnapshot().sessions.get(key)).toMatchObject({ itemsLoaded: true, turns: updated.turns })
})

it.each([
  { name: 'reasoning summary', initial: { type: 'reasoning', summary: [], content: [] }, delta: { kind: 'reasoningSummary', index: 0, text: 'old' }, final: { type: 'reasoning', summary: ['full'], content: [] } },
  { name: 'reasoning summary part', initial: { type: 'reasoning', summary: [], content: [] }, delta: { kind: 'reasoningSummaryPart', index: 0 }, final: { type: 'reasoning', summary: ['full'], content: [] }, nothingToLose: true },
  { name: 'reasoning detail', initial: { type: 'reasoning', summary: [], content: [] }, delta: { kind: 'reasoningText', index: 0, text: 'old' }, final: { type: 'reasoning', summary: [], content: ['full'] } },
  { name: 'plan text', initial: { type: 'plan', text: '' }, delta: { kind: 'planText', text: 'old' }, final: { type: 'plan', text: 'full' } },
  { name: 'file change', initial: { type: 'fileChange', changes: [], status: 'inProgress' }, delta: { kind: 'fileChangePatch', changes: [{ path: '/example/a', kind: { type: 'add' }, diff: 'old' }] }, final: { type: 'fileChange', changes: [{ path: '/example/a', kind: { type: 'add' }, diff: 'full' }], status: 'completed' } },
  { name: 'tool progress', initial: { type: 'toolCall', tool: 'synthetic', source: { kind: 'builtin' }, status: 'inProgress', args: {} }, delta: { kind: 'toolProgress', message: 'old' }, final: { type: 'toolCall', tool: 'synthetic', source: { kind: 'builtin' }, status: 'completed', args: {} }, nothingToLose: true },
])('waits for matching full item completion for $name', async fixture => {
  const original = body(first), key = sessionKey(runtime, first), tid = turnId('turn'), iid = itemId('item')
  const initial = { id: iid, ...fixture.initial } as AgentItem, completed = { id: iid, ...fixture.final } as AgentItem
  const updated: Session = { ...original, turns: [{ id: tid, status: 'inProgress', items: [completed] }] }
  let snapshots = 0; const store = new AppStore('ws://localhost:0/')
  await store.disableTranscriptCache()
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/prepare-eviction' ? { ...fence, identity: digest(original) } : method === 'session/cache-snapshot' ? ++snapshots === 1 ? { session: original, watermark: fence, identity: digest(original) } : { session: updated, watermark: { ...fence, sequence: 5, revision: 5 }, identity: digest(updated) } : null) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: original }); expect(await store.unloadTranscript(runtime, first)).toBe(true)
  handlers.onEvent(runtime, { type: 'turn/started', sessionId: first, turn: { id: tid, status: 'inProgress', items: [] } }, { ...fence, sequence: 2, revision: 2 })
  handlers.onEvent(runtime, { type: 'item/started', sessionId: first, turnId: tid, item: initial }, { ...fence, sequence: 3, revision: 3 })
  handlers.onEvent(runtime, { type: 'item/delta', sessionId: first, turnId: tid, itemId: iid, delta: fixture.delta as ItemDelta }, { ...fence, sequence: 4, revision: 4 })
  await store.restoreTranscript(runtime, first, false)
  expect(await store.restoreTranscript(runtime, first, false)).toBe(fixture.nothingToLose ?? false)
  expect(store.getSnapshot().sessions.get(key)?.itemsLoaded).toBe(fixture.nothingToLose ?? false)
  handlers.onEvent(runtime, { type: 'item/completed', sessionId: first, turnId: tid, item: completed }, { ...fence, sequence: 5, revision: 5 })
  await store.restoreTranscript(runtime, first)
  expect(store.getSnapshot().missingFromCopy.size).toBe(0)
  await vi.waitFor(() => expect(store.getSnapshot().sessions.get(key)?.turns).toEqual(updated.turns))
})

it('takes the kind an item was completed as over a reasoning delta before it', async () => {
  const original = body(first), key = sessionKey(runtime, first), tid = turnId('turn'), iid = itemId('item')
  const item: AgentItem = { id: iid, type: 'command', command: 'synthetic', cwd: '/example', origin: 'agent', status: 'completed', actions: [] }
  const updated: Session = { ...original, turns: [{ id: tid, status: 'inProgress', items: [item] }] }
  let snapshots = 0; const store = new AppStore('ws://localhost:0/')
  await store.disableTranscriptCache()
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/prepare-eviction' ? { ...fence, identity: digest(original) } : method === 'session/cache-snapshot' ? ++snapshots === 1 ? { session: original, watermark: fence, identity: digest(original) } : { session: updated, watermark: { ...fence, sequence: 4, revision: 4 }, identity: digest(updated) } : null) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: original }); expect(await store.unloadTranscript(runtime, first)).toBe(true)
  handlers.onEvent(runtime, { type: 'turn/started', sessionId: first, turn: { id: tid, status: 'inProgress', items: [] } }, { ...fence, sequence: 2, revision: 2 })
  handlers.onEvent(runtime, { type: 'item/delta', sessionId: first, turnId: tid, itemId: iid, delta: { kind: 'reasoningSummary', index: 0, text: 'Synthetic' } }, { ...fence, sequence: 3, revision: 3 })
  handlers.onEvent(runtime, { type: 'item/completed', sessionId: first, turnId: tid, item }, { ...fence, sequence: 4, revision: 4 })
  await store.restoreTranscript(runtime, first, false); expect(await store.restoreTranscript(runtime, first, false)).toBe(true)
  expect(store.getSnapshot().sessions.get(key)?.turns).toEqual(updated.turns)
})

it('restores observed turn diff and plan only when the snapshot contains them', async () => {
  const original = body(first), key = sessionKey(runtime, first), tid = turnId('turn')
  const steps = [{ step: 'Synthetic step', status: 'inProgress' as const }]
  const updated: Session = { ...original, turns: [{ id: tid, status: 'inProgress', items: [], diff: 'Synthetic diff', plan: steps }] }
  let snapshots = 0; const store = new AppStore('ws://localhost:0/')
  await store.disableTranscriptCache()
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/prepare-eviction' ? { ...fence, identity: digest(original) } : method === 'session/cache-snapshot' ? ++snapshots === 1 ? { session: original, watermark: fence, identity: digest(original) } : { session: updated, watermark: { ...fence, sequence: 4, revision: 4 }, identity: digest(updated) } : null) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: original }); expect(await store.unloadTranscript(runtime, first)).toBe(true)
  handlers.onEvent(runtime, { type: 'turn/started', sessionId: first, turn: { id: tid, status: 'inProgress', items: [], diff: 'Old diff', plan: [{ step: 'Old step', status: 'pending' }] } }, { ...fence, sequence: 2, revision: 2 })
  handlers.onEvent(runtime, { type: 'turn/diff', sessionId: first, turnId: tid, diff: 'Synthetic diff' }, { ...fence, sequence: 3, revision: 3 })
  handlers.onEvent(runtime, { type: 'turn/plan', sessionId: first, turnId: tid, steps }, { ...fence, sequence: 4, revision: 4 })
  await vi.waitFor(() => expect(store.getSnapshot().sessions.get(key)?.turns).toEqual(updated.turns))
})

it('notifies publication listeners once for a released duplicate event', async () => {
  const original = body(first), key = sessionKey(runtime, first), tid = turnId('turn'), listener = vi.fn()
  const publication = { id: itemId('publication'), type: 'publication', reference: { kind: 'branch', repo: 'example/project', url: 'https://example.com', title: null, state: null, author: null, additions: null, deletions: null, files: null, excerpt: null, via: 'gh', signature: null, ref: 'synthetic', sha: 'abc', previousSha: null } } as AgentItem
  const updated: Session = { ...original, turns: [{ id: tid, status: 'inProgress', items: [publication] }] }
  let snapshots = 0; const store = new AppStore('ws://localhost:0/')
  await store.disableTranscriptCache(); store.onGitRecordChange(listener)
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/prepare-eviction' ? { ...fence, identity: digest(original) } : method === 'session/cache-snapshot' ? ++snapshots === 1 ? { session: original, watermark: fence, identity: digest(original) } : { session: updated, watermark: { ...fence, sequence: 3, revision: 3 }, identity: digest(updated) } : null) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: original }); expect(await store.unloadTranscript(runtime, first)).toBe(true)
  handlers.onEvent(runtime, { type: 'turn/started', sessionId: first, turn: { id: tid, status: 'inProgress', items: [] } }, { ...fence, sequence: 2, revision: 2 })
  const event = { type: 'item/completed' as const, sessionId: first, turnId: tid, item: publication }, next = { ...fence, sequence: 3, revision: 3 }
  handlers.onEvent(runtime, event, next); handlers.onEvent(runtime, event, next)
  expect(listener).toHaveBeenCalledTimes(1)
  await vi.waitFor(() => expect(store.getSnapshot().sessions.get(key)?.turns).toEqual(updated.turns))
})

it('does not treat turn completion as a rich item completion barrier', async () => {
  const original = body(first), key = sessionKey(runtime, first), tid = turnId('turn'), iid = itemId('reason')
  const item: AgentItem = { id: iid, type: 'reasoning', summary: ['full'], content: [] }
  const updated: Session = { ...original, turns: [{ id: tid, status: 'completed', items: [item] }] }
  let snapshots = 0; const store = new AppStore('ws://localhost:0/')
  await store.disableTranscriptCache()
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/prepare-eviction' ? { ...fence, identity: digest(original) } : method === 'session/cache-snapshot' ? ++snapshots === 1 ? { session: original, watermark: fence, identity: digest(original) } : { session: updated, watermark: { ...fence, sequence: 4, revision: 4 }, identity: digest(updated) } : null) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: original }); expect(await store.unloadTranscript(runtime, first)).toBe(true)
  handlers.onEvent(runtime, { type: 'turn/started', sessionId: first, turn: { id: tid, status: 'inProgress', items: [] } }, { ...fence, sequence: 2, revision: 2 })
  handlers.onEvent(runtime, { type: 'item/delta', sessionId: first, turnId: tid, itemId: iid, delta: { kind: 'reasoningSummary', index: 0, text: 'old' } }, { ...fence, sequence: 3, revision: 3 })
  handlers.onEvent(runtime, { type: 'turn/completed', sessionId: first, turn: updated.turns[0]! }, { ...fence, sequence: 4, revision: 4 })
  await store.restoreTranscript(runtime, first, false); expect(await store.restoreTranscript(runtime, first, false)).toBe(false)
  expect(store.getSnapshot().sessions.get(key)?.itemsLoaded).toBe(false)
})

it('protects an old replay item when the later delta has a different family', async () => {
  const tid = turnId('old'), iid = itemId('item')
  const original: Session = { ...body(first), turns: [{ id: tid, status: 'completed', items: [{ id: iid, type: 'assistantMessage', text: 'Synthetic original' }] }] }
  const key = sessionKey(runtime, first); let snapshots = 0; const store = new AppStore('ws://localhost:0/')
  await store.disableTranscriptCache()
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/prepare-eviction' ? { ...fence, identity: digest(original) } : method === 'session/cache-snapshot' ? ++snapshots === 1 ? { session: original, watermark: fence, identity: digest(original) } : { session: original, watermark: { ...fence, sequence: 4, revision: 4 }, identity: digest(original) } : null) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: original }); expect(await store.unloadTranscript(runtime, first)).toBe(true)
  handlers.onEvent(runtime, { type: 'session/started', session: original }, { ...fence, sequence: 2, revision: 2 })
  handlers.onEvent(runtime, { type: 'item/delta', sessionId: first, turnId: tid, itemId: iid, delta: { kind: 'reasoningSummary', index: 0, text: 'Synthetic conflict' } }, { ...fence, sequence: 3, revision: 3 })
  handlers.onEvent(runtime, { type: 'item/completed', sessionId: first, turnId: tid, item: { id: iid, type: 'reasoning', summary: ['Synthetic conflict'], content: [] } }, { ...fence, sequence: 4, revision: 4 })
  await store.restoreTranscript(runtime, first, false); expect(await store.restoreTranscript(runtime, first, false)).toBe(false)
  expect(store.getSnapshot().sessions.get(key)?.itemsLoaded).toBe(false)
})

it('notifies only once for an exact duplicate quarantined publication completion', async () => {
  const original = body(first), tid = turnId('turn'), iid = itemId('publication'), listener = vi.fn()
  const publication = { id: iid, type: 'publication', reference: { kind: 'branch', repo: 'example/project', url: 'https://example.com', title: null, state: null, author: null, additions: null, deletions: null, files: null, excerpt: null, via: 'gh', signature: null, ref: 'synthetic', sha: 'abc', previousSha: null } } as AgentItem
  const store = new AppStore('ws://localhost:0/'); await store.disableTranscriptCache(); store.onGitRecordChange(listener)
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/prepare-eviction' ? { ...fence, identity: digest(original) } : method === 'session/cache-snapshot' ? { session: original, watermark: fence, identity: digest(original) } : null) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: original }); expect(await store.unloadTranscript(runtime, first)).toBe(true)
  handlers.onEvent(runtime, { type: 'turn/started', sessionId: first, turn: { id: tid, status: 'inProgress', items: [] } }, { ...fence, sequence: 2, revision: 2 })
  handlers.onEvent(runtime, { type: 'item/delta', sessionId: first, turnId: tid, itemId: iid, delta: { kind: 'reasoningSummary', index: 0, text: 'Synthetic' } }, { ...fence, sequence: 3, revision: 3 })
  const event = { type: 'item/completed' as const, sessionId: first, turnId: tid, item: publication }, next = { ...fence, sequence: 4, revision: 4 }
  handlers.onEvent(runtime, event, next); handlers.onEvent(runtime, event, next)
  expect(listener).toHaveBeenCalledTimes(1)
})

// A turn's end that lists no more than was heard leaves the item as it was; the others put the new kind in its place.
it.each([['item-start', true], ['item-complete', true], ['turn-complete', false], ['session-replay', true]] as const)('takes a copy with the kind an item was last told as: %s', async (kind, opened) => {
  const original = body(first), key = sessionKey(runtime, first), tid = turnId('turn'), iid = itemId('item')
  const user: AgentItem = { id: iid, type: 'userMessage', content: [{ type: 'text', text: 'Synthetic user' }] }
  const command: AgentItem = { id: iid, type: 'command', command: 'synthetic', cwd: '/example', origin: 'agent', status: 'completed', actions: [] }
  const initial = { id: tid, status: 'inProgress' as const, items: [user] }
  const final = { id: tid, status: kind === 'turn-complete' ? 'completed' as const : 'inProgress' as const, items: [command] }
  const updated: Session = { ...original, turns: [final] }; let snapshots = 0
  const store = new AppStore('ws://localhost:0/'); await store.disableTranscriptCache()
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/prepare-eviction' ? { ...fence, identity: digest(original) } : method === 'session/cache-snapshot' ? ++snapshots === 1 ? { session: original, watermark: fence, identity: digest(original) } : { session: updated, watermark: { ...fence, sequence: 3, revision: 3 }, identity: digest(updated) } : null) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: original }); expect(await store.unloadTranscript(runtime, first)).toBe(true)
  handlers.onEvent(runtime, { type: 'turn/started', sessionId: first, turn: initial }, { ...fence, sequence: 2, revision: 2 })
  if (kind === 'item-start' || kind === 'item-complete') handlers.onEvent(runtime, { type: kind === 'item-start' ? 'item/started' : 'item/completed', sessionId: first, turnId: tid, item: command }, { ...fence, sequence: 3, revision: 3 })
  else if (kind === 'turn-complete') handlers.onEvent(runtime, { type: 'turn/completed', sessionId: first, turn: final }, { ...fence, sequence: 3, revision: 3 })
  else handlers.onEvent(runtime, { type: 'session/started', session: updated }, { ...fence, sequence: 3, revision: 3 })
  await store.restoreTranscript(runtime, first, false); expect(await store.restoreTranscript(runtime, first, false)).toBe(opened)
  expect(store.getSnapshot().sessions.get(key)?.itemsLoaded).toBe(opened)
})

it.each(['notice', 'preview', 'both'] as const)('restores a released replay with a covered %s change', async kind => {
  const notice = { id: itemId('notice'), type: 'notice' as const, kind: 'conversation:warning' as const, text: 'Synthetic warning', count: 1 }
  const oldCommand = { id: itemId('command'), type: 'command' as const, command: 'synthetic', cwd: '/example', origin: 'agent' as const, status: 'completed' as const, actions: [], output: 'old output' }
  const old = { id: turnId('old'), status: 'completed' as const, items: kind !== 'preview' ? [notice, oldCommand] : [oldCommand] }
  const settings = { cwd: '/example', model: 'synthetic' }, options: NonNullable<Session['options']> = []
  const original: Session = { ...body(first), preview: null, settings, options, turns: [old] }
  const command = { id: itemId('command'), type: 'command' as const, command: 'synthetic', cwd: '/example', origin: 'agent' as const, status: 'completed' as const, actions: [], output: 'done', startedAt: 10 }
  const started = { id: turnId('new'), status: 'inProgress' as const, items: [] }
  const completed = { ...started, status: 'completed' as const }
  const updated: Session = { ...original, preview: kind !== 'notice' ? 'Synthetic opening' : null, turns: [old, { ...completed, items: [command] }] }
  const key = sessionKey(runtime, first), store = new AppStore('ws://localhost:0/')
  await store.disableTranscriptCache()
  let resolve!: (value: unknown) => void, count = 0
  const deferred = new Promise(r => { resolve = r })
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/prepare-eviction' ? { ...fence, identity: digest(original) } : method === 'session/cache-snapshot' ? ++count === 1 ? { session: original, watermark: fence, identity: digest(original) } : deferred : null) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: original })
  expect(await store.unloadTranscript(runtime, first)).toBe(true)
  const emit = (event: Parameters<typeof handlers.onEvent>[1], n: number) => handlers.onEvent(runtime, event, { ...fence, sequence: n, revision: n })
  const invalidate = (n: number) => handlers.onNotification({ method: 'session/cache-invalidated', params: { runtime, sessionId: first, watermark: { ...fence, sequence: n, revision: n } } })
  invalidate(2)
  emit({ type: 'session/started', session: original }, 3)
  invalidate(4)
  emit({ type: 'session/settings', sessionId: first, settings }, 5)
  emit({ type: 'session/options', sessionId: first, options }, 6)
  emit({ type: 'turn/started', sessionId: first, turn: started }, 7)
  emit({ type: 'session/status', sessionId: first, status: { type: 'active' } }, 8)
  emit({ type: 'item/started', sessionId: first, turnId: started.id, item: { ...command, status: 'inProgress', output: '' } }, 9)
  const { startedAt: _startedAt, ...completedCommand } = command
  emit({ type: 'item/completed', sessionId: first, turnId: started.id, item: completedCommand }, 10)
  emit({ type: 'turn/completed', sessionId: first, turn: completed }, 11)
  emit({ type: 'session/status', sessionId: first, status: { type: 'idle' } }, 12)
  invalidate(13)
  resolve({ session: updated, watermark: { ...fence, sequence: 13, revision: 13 }, identity: digest(updated) })
  await vi.waitFor(() => expect(store.getSnapshot().sessions.get(key)).toEqual(updated))
})

it('takes a changed preview from the copy', async () => {
  const original: Session = { ...body(first), preview: null, turns: [{ id: turnId('old'), status: 'completed', items: [] }] }
  const updated = { ...original, preview: 'Other opening' }, key = sessionKey(runtime, first)
  const store = new AppStore('ws://localhost:0/')
  await store.disableTranscriptCache()
  let resolve!: (value: unknown) => void, count = 0
  const deferred = new Promise(r => { resolve = r })
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/prepare-eviction' ? { ...fence, identity: digest(original) } : method === 'session/cache-snapshot' ? ++count === 1 ? { session: original, watermark: fence, identity: digest(original) } : deferred : null) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: original })
  expect(await store.unloadTranscript(runtime, first)).toBe(true)
  handlers.onEvent(runtime, { type: 'session/started', session: original }, { ...fence, sequence: 2, revision: 2 })
  resolve({ session: updated, watermark: { ...fence, sequence: 2, revision: 2 }, identity: digest(updated) })
  expect(await store.restoreTranscript(runtime, first)).toBe(true)
  expect(store.getSnapshot().sessions.get(key)).toMatchObject({ itemsLoaded: true, preview: 'Other opening' })
})

it.each(['notice', 'existing preview'] as const)('compares the notices of a copy, and takes its preview: %s', async mismatch => {
  const notice = { id: itemId('notice'), type: 'notice' as const, kind: 'conversation:warning' as const, text: 'Original warning', count: 1 }
  const old = { id: turnId('old'), status: 'completed' as const, items: [notice] }
  const original: Session = { ...body(first), preview: 'Original opening', turns: [old] }
  const added = { id: turnId('new'), status: 'completed' as const, items: [] }
  const updated: Session = { ...original, preview: mismatch === 'existing preview' ? 'Other opening' : original.preview,
    turns: [{ ...old, items: [{ ...notice, text: mismatch === 'notice' ? 'Other warning' : notice.text }] }, added] }
  const store = new AppStore('ws://localhost:0/'), key = sessionKey(runtime, first)
  await store.disableTranscriptCache()
  let resolve!: (value: unknown) => void, count = 0
  const deferred = new Promise(r => { resolve = r })
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/prepare-eviction' ? { ...fence, identity: digest(original) } : method === 'session/cache-snapshot' ? ++count === 1 ? { session: original, watermark: fence, identity: digest(original) } : deferred : null) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: original })
  expect(await store.unloadTranscript(runtime, first)).toBe(true)
  handlers.onEvent(runtime, { type: 'session/started', session: original }, { ...fence, sequence: 2, revision: 2 })
  handlers.onEvent(runtime, { type: 'turn/started', sessionId: first, turn: { ...added, status: 'inProgress' } }, { ...fence, sequence: 3, revision: 3 })
  handlers.onEvent(runtime, { type: 'turn/completed', sessionId: first, turn: added }, { ...fence, sequence: 4, revision: 4 })
  resolve({ session: updated, watermark: { ...fence, sequence: 4, revision: 4 }, identity: digest(updated) })
  expect(await store.restoreTranscript(runtime, first, false)).toBe(mismatch === 'existing preview')
  expect(store.getSnapshot().sessions.get(key)?.itemsLoaded).toBe(mismatch === 'existing preview')
})

/**
 * Another window runs a turn on a chat unloaded here, and it ends before the host's copy arrives. `kept` is the copy
 * the host then has, folded from the same events as the real one folds them.
 */
const turnElsewhere = async (events: readonly AgentEvent[], amend: (kept: Session) => Session = kept => kept, after = 0) => {
  const original: Session = { ...body(first), turns: [{ id: turnId('old'), status: 'completed', items: [{ id: itemId('old'), type: 'assistantMessage', text: 'Saved' }] }] }
  const kept = amend(reduceAll(original, events)), key = sessionKey(runtime, first)
  const end = events.length + 1, store = new AppStore('ws://localhost:0/')
  let release!: (value: unknown) => void, snapshots = 0
  const slow = new Promise(resolve => { release = resolve }), covering = { session: kept, watermark: { ...fence, sequence: end + after, revision: end + after }, identity: digest(kept) }
  await store.disableTranscriptCache()
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/prepare-eviction' ? { ...fence, identity: digest(original) } :
    method !== 'session/cache-snapshot' ? null : ++snapshots === 1 ? { session: original, watermark: fence, identity: digest(original) } : snapshots === 2 ? slow : covering) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: original })
  expect(await store.unloadTranscript(runtime, first)).toBe(true)
  events.forEach((event, at) => handlers.onEvent(runtime, event, { ...fence, sequence: at + 2, revision: at + 2 }))
  release(covering)
  await store.restoreTranscript(runtime, first, false) // settle the read the first event asked for
  return { opened: await store.restoreTranscript(runtime, first, false), kept, store, held: () => store.getSnapshot().sessions.get(key) }
}
const ranTurn = (...middle: AgentEvent[]): AgentEvent[] => [
  { type: 'turn/started', sessionId: first, turn: { id: turnId('new'), status: 'inProgress', items: [] } }, ...middle]
const endedTurn = (...items: AgentItem[]): AgentEvent => ({ type: 'turn/completed', sessionId: first, turn: { id: turnId('new'), status: 'completed', items } })
const answer = (text: string, more: object = {}): AgentItem => ({ id: itemId('answer'), type: 'assistantMessage', text, ...more })
const about = (type: 'item/started' | 'item/completed', item: AgentItem): AgentEvent => ({ type, sessionId: first, turnId: turnId('new'), item })
const said = (text: string): AgentEvent => ({ type: 'item/delta', sessionId: first, turnId: turnId('new'), itemId: itemId('answer'), delta: { kind: 'assistantText', text } })
const thought = (more: object = {}): AgentItem => ({ id: itemId('thought'), type: 'reasoning', summary: [], content: [], ...more })

it.each<[string, AgentEvent[]]>([
  ['whose closing summary times the answer a moment later', ranTurn(about('item/completed', answer('Answer', { completedAt: 5 })), endedTurn(answer('Answer', { completedAt: 6 })))],
  ['whose closing summary has more than was streamed', ranTurn(about('item/completed', answer('Answer', { completedAt: 5 })), endedTurn(answer('Answer', { completedAt: 6 }), { id: itemId('more'), type: 'assistantMessage', text: 'More' }))],
  ['whose answer is completed only by its closing summary', ranTurn(about('item/started', answer('')), said('Ans'), said('wer'), endedTurn(answer('Answer')))],
  ['whose closing summary has more, and the answer without its last line break', ranTurn(about('item/started', answer('')), said('Answer\n'), endedTurn(answer('Answer'), { id: itemId('more'), type: 'assistantMessage', text: 'More' }))],
  ['whose thinking is completed only by its closing summary', ranTurn(about('item/started', thought()), { type: 'item/delta', sessionId: first, turnId: turnId('new'), itemId: itemId('thought'), delta: { kind: 'reasoningText', index: 0, text: 'Thought' } }, endedTurn(thought({ content: ['Thought'] })))],
])('opens with the newer messages after a turn elsewhere %s', async (_name, events) => {
  const { opened, kept, held } = await turnElsewhere(events)
  expect(opened).toBe(true)
  expect(held()).toMatchObject({ itemsLoaded: true, turns: kept.turns })
})

it('opens after a turn elsewhere when a later read left the settings out of the saved copy, and keeps them', async () => {
  const settings = { cwd: '/example', model: 'example' }
  const events: AgentEvent[] = [{ type: 'session/settings', sessionId: first, settings }, { type: 'session/options', sessionId: first, options: [] }, ...ranTurn(about('item/completed', answer('Answer')), endedTurn())]
  const silent = ({ settings: _settings, options: _options, ...rest }: Session): Session => rest
  const { opened, kept, held } = await turnElsewhere(events, silent, 1)
  expect(opened).toBe(true)
  expect(held()).toMatchObject({ settings, options: [], itemsLoaded: true, turns: kept.turns })
})

it('opens after a turn elsewhere that named the chat when a later read left the name out of the saved copy, and keeps it', async () => {
  const events: AgentEvent[] = [{ type: 'session/title', sessionId: first, title: 'Named' }, ...ranTurn(about('item/completed', answer('Answer')), endedTurn())]
  const { opened, kept, held } = await turnElsewhere(events, ({ title: _title, ...rest }) => rest, 1)
  expect(opened).toBe(true)
  expect(held()).toMatchObject({ title: 'Named', itemsLoaded: true, turns: kept.turns })
})

it.each<[string, AgentEvent[], (item: AgentItem) => AgentItem]>([
  ['lost the end of the answer', ranTurn(about('item/started', answer('')), said('Ans'), said('wer'), endedTurn(answer('Answer'))), item => ({ ...item, text: 'Ans' }) as AgentItem],
  ['has another answer', ranTurn(about('item/completed', answer('Answer', { completedAt: 5 })), endedTurn(answer('Answer', { completedAt: 6 }))), item => ({ ...item, text: 'Other' }) as AgentItem],
  ['lost what was written after the turn closed', ranTurn(about('item/started', answer('')), said('Answer'), endedTurn(answer('Answer')), said(' and more')), item => ({ ...item, text: 'Answer' }) as AgentItem],
  ['lost the thinking', ranTurn(about('item/started', thought()), { type: 'item/delta', sessionId: first, turnId: turnId('new'), itemId: itemId('thought'), delta: { kind: 'reasoningText', index: 0, text: 'Thought' } }, endedTurn(thought({ content: ['Thought'] }))), item => ({ ...item, content: [] }) as AgentItem],
])('still refuses a copy of a turn elsewhere that %s', async (_name, events, damage) => {
  const { opened, held } = await turnElsewhere(events, kept => ({ ...kept, turns: kept.turns.map(turn => turn.id === turnId('new') ? { ...turn, items: turn.items.map(damage) } : turn) }), 1)
  expect(opened).toBe(false)
  expect(held()).toMatchObject({ itemsLoaded: false, turns: [] })
})

it('still refuses a copy older than the turn this window saw end', async () => {
  const events = ranTurn(about('item/completed', answer('Answer')), endedTurn(answer('Answer')))
  expect((await turnElsewhere(events, undefined, -1)).opened).toBe(false)
})

const lookedUp = (output: string): AgentItem => ({ id: itemId('command'), type: 'command', command: 'synthetic', cwd: '/example', origin: 'agent', status: 'completed', actions: [], output })
const asked = (...content: Extract<AgentItem, { type: 'userMessage' }>['content']): AgentItem => ({ id: itemId('question'), type: 'userMessage', content })
const called = (more: object): AgentItem => ({ id: itemId('tool'), type: 'toolCall', tool: 'synthetic', source: { kind: 'builtin' }, status: 'completed', args: {}, ...more } as AgentItem)
const more: AgentItem = { id: itemId('more'), type: 'assistantMessage', text: 'More' }

// The host folds a turn's end the same way: when it lists more than was streamed, its items take the place of those.
it.each<[string, AgentItem, AgentItem]>([
  ["a command's output", lookedUp('Output'), lookedUp('')],
  ['the words of the answer', answer('Answer'), answer('')],
  ['an image', asked({ type: 'text', text: 'Look' }, { type: 'image', url: 'data:image/png;base64,AA==' } as never), asked({ type: 'text', text: 'Look' })],
  ["a tool's result", called({ result: [{ type: 'text', text: 'Result' }] }), called({})],
])('refuses a copy that lost %s to a turn end listing more than was streamed', async (_name, whole, poorer) => {
  const { opened, held } = await turnElsewhere(ranTurn(about('item/completed', whole), endedTurn(poorer, more)))
  expect(opened).toBe(false)
  expect(held()).toMatchObject({ itemsLoaded: false, turns: [] })
})

it('opens with the settings and the name that were told last, by an event or by an announcement', async () => {
  const original: Session = { ...body(first), turns: [{ id: turnId('old'), status: 'completed', items: [{ id: itemId('old'), type: 'assistantMessage', text: 'Saved' }] }] }
  const model = (name: string) => ({ cwd: '/example', model: name })
  const events: AgentEvent[] = [
    { type: 'session/settings', sessionId: first, settings: model('example-two') }, { type: 'session/title', sessionId: first, title: 'First name' },
    { type: 'session/started', session: { ...original, settings: model('example-one'), title: 'Second name' } }, ...ranTurn(about('item/completed', answer('Answer')), endedTurn())]
  const { opened, held } = await turnElsewhere(events, ({ settings: _settings, title: _title, ...rest }) => rest, 1)
  expect(opened).toBe(true)
  expect(held()).toMatchObject({ settings: model('example-one'), title: 'Second name' })
})

it('takes the settings of the saved copy over those it heard before', async () => {
  const { opened, held } = await turnElsewhere([{ type: 'session/settings', sessionId: first, settings: { cwd: '/example', model: 'example-two' } }],
    kept => ({ ...kept, settings: { cwd: '/example', model: 'example-one' } }), 1)
  expect(opened).toBe(true)
  expect(held()?.settings?.model).toBe('example-one')
})

it.each<[string, AgentEvent]>([
  ['a warning', { type: 'notice', class: 'conversation', level: 'warning', sessionId: first, message: 'Synthetic warning' }],
  ['a rate limit', { type: 'notice', class: 'conversation', level: 'warning', sessionId: first, kind: 'runtime:rateLimit', message: 'Synthetic limit' } as never],
  ['a notice nobody keeps', { type: 'notice', class: 'info', level: 'info', sessionId: first, message: 'Synthetic information' }],
  ['an error', { type: 'error', sessionId: first, error: { message: 'Synthetic error', retrying: true } } as never],
  ['a disconnect', { type: 'session/detached', sessionId: first } as never],
])('opens after a turn elsewhere that met %s', async (_name, event) => {
  const { opened, kept, held } = await turnElsewhere(ranTurn(about('item/completed', answer('Answer')), event, endedTurn()))
  expect(opened).toBe(true)
  expect(held()).toMatchObject({ itemsLoaded: true, turns: kept.turns })
})

it('opens when a read dropped the settings and the chat was then renamed', async () => {
  const settings = { cwd: '/example', model: 'example' }
  const { opened, held } = await turnElsewhere([{ type: 'session/settings', sessionId: first, settings }, ...ranTurn(about('item/completed', answer('Answer')), endedTurn()),
    { type: 'session/title', sessionId: first, title: 'Renamed' }], ({ settings: _settings, ...rest }) => rest)
  expect(opened).toBe(true)
  expect(held()).toMatchObject({ settings, title: 'Renamed' })
})

/** A chat unloaded here, and a host whose copy of it `ask` answers for each time it is asked. */
const unloaded = async (ask: (nth: number) => unknown, other: (method: string, params: never) => unknown = () => null) => {
  const original: Session = { ...body(first), turns: [{ id: turnId('old'), status: 'completed', items: [{ id: itemId('old'), type: 'assistantMessage', text: 'Saved' }] }] }
  const store = new AppStore('ws://localhost:0/')
  let asked = -1
  await store.disableTranscriptCache()
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string, params: never) => method === 'session/prepare-eviction' ? { ...fence, identity: digest(original) } :
    method !== 'session/cache-snapshot' ? other(method, params) : ++asked === 0 ? { session: original, watermark: fence, identity: digest(original) } : Promise.resolve(asked).then(ask)) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: original })
  expect(await store.unloadTranscript(runtime, first)).toBe(true)
  const copy = (session: Session, sequence: number) => ({ session, watermark: { ...fence, sequence, revision: sequence }, identity: digest(session) })
  const emit = (event: AgentEvent, sequence: number) => handlers.onEvent(runtime, event, { ...fence, sequence, revision: sequence })
  return { store, handlers, original, copy, emit, asked: () => asked, held: () => store.getSnapshot().sessions.get(sessionKey(runtime, first)) }
}

it('opens at the first try while another chat streams and a draft is written', async () => {
  const here: Awaited<ReturnType<typeof unloaded>> = await unloaded(() => {
    here.handlers.onEvent(runtime, { type: 'item/delta', sessionId: second, turnId: turnId('new'), itemId: itemId('answer'), delta: { kind: 'assistantText', text: 'Word' } }, { ...fence, sequence: 9, revision: 9 })
    here.store.drafts.setLive(sessionKey(runtime, second), { text: 'Synthetic draft', attachments: [] })
    return here.copy(here.original, 1)
  })
  expect(await here.store.restoreTranscript(runtime, first)).toBe(true)
  expect(here.asked()).toBe(1)
})

it.each([[2, true, 2], [3, true, 3], [4, false, 3]] as const)('asks again when the chat itself moved: caught up at try %i, opened %s', async (caughtUp, opened, times) => {
  const named = (at: number): AgentEvent => ({ type: 'session/title', sessionId: first, title: `Name ${at}` })
  const here: Awaited<ReturnType<typeof unloaded>> = await unloaded(nth => {
    if (nth >= caughtUp) return here.copy({ ...here.original, title: `Name ${nth}` }, nth + 1)
    here.emit(named(nth + 1), nth + 1) // The chat moves on after this copy was taken.
    return here.copy(here.original, nth)
  })
  expect(await here.store.restoreTranscript(runtime, first)).toBe(opened)
  expect(here.asked()).toBe(times)
})

it('does not ask again for a copy whose content does not match', async () => {
  const here: Awaited<ReturnType<typeof unloaded>> = await unloaded(() => here.copy({ ...here.original, turns: [] }, 1))
  expect(await here.store.restoreTranscript(runtime, first)).toBe(false)
  expect(here.asked()).toBe(1)
})

it('sends into an unloaded chat whose saved copy the host holds back, and shows the message and the running turn at once', async () => {
  const question = asked({ type: 'text', text: 'Synthetic question' })
  const here: Awaited<ReturnType<typeof unloaded>> = await unloaded(() => null, method => {
    if (method === 'session/read') return { ...here.original, historyPending: true }
    if (method === 'turn/send') ranTurn(about('item/completed', question)).forEach((event, at) => here.emit(event, at + 2))
    return null
  })
  await here.store.send([{ type: 'text', text: 'Synthetic question' }], sessionKey(runtime, first))
  expect(here.held()?.turns).toMatchObject([{ id: 'old' }, { id: 'new', status: 'inProgress', items: [question] }])
})

it('says a chat is working, and no longer, while its messages are unloaded', async () => {
  const here = await unloaded(() => null)
  here.emit({ type: 'session/status', sessionId: first, status: { type: 'active' } }, 2)
  expect(here.held()).toMatchObject({ status: { type: 'active' }, itemsLoaded: false })
  here.emit({ type: 'session/status', sessionId: first, status: { type: 'idle' } }, 3)
  expect(here.held()?.status.type).toBe('idle')
})

it('opens after the host was started again and another window went on in the chat', async () => {
  const here: Awaited<ReturnType<typeof unloaded>> = await unloaded(() => {
    const session = reduceAll(here.original, events)
    return { session, watermark: { epoch: 'later', generation: 'later', revision: 3, sequence: 3 }, identity: digest(session) }
  })
  const events = ranTurn(about('item/completed', answer('Answer')))
  here.handlers.onStatus('reconnecting'); here.handlers.onStatus('open')
  events.forEach((event, at) => here.handlers.onEvent(runtime, event, { epoch: 'later', generation: 'later', revision: at + 2, sequence: at + 2 }))
  expect(await here.store.restoreTranscript(runtime, first)).toBe(true)
  expect(here.held()?.turns).toMatchObject([{ id: 'old' }, { id: 'new', items: [{ text: 'Answer' }] }])
})

it('opens a renamed chat whose items another read named otherwise, and refuses it when one of them says something else', async () => {
  const again = (text: string) => ({ session: reworded(text), watermark: { ...fence, sequence: 2, revision: 2 }, identity: digest(reworded(text)) })
  const reworded = (text: string): Session => ({ ...body(first), title: 'Renamed', turns: [{ id: turnId('old'), status: 'completed', items: [{ id: itemId('item-1'), type: 'assistantMessage', text }] }] })
  const here = await unloaded(nth => again(nth === 1 ? 'Other' : 'Saved'))
  here.emit({ type: 'session/title', sessionId: first, title: 'Renamed' }, 2)
  expect(await here.store.restoreTranscript(runtime, first, false)).toBe(false)
  expect(await here.store.restoreTranscript(runtime, first)).toBe(true)
  expect(here.store.getSnapshot().missingFromCopy.size).toBe(0)
  expect(here.held()).toMatchObject({ title: 'Renamed', turns: [{ id: 'old', items: [{ id: 'item-1', text: 'Saved' }] }] })
})

/** A chat pressed in the sidebar while its messages are here: what the press asks the host for is answered when the test says. */
const pressed = async () => {
  const original: Session = { ...body(first), turns: [{ id: turnId('old'), status: 'completed', items: [{ id: itemId('old'), type: 'assistantMessage', text: 'Saved' }] }] }
  const answers = new Map<string, (value: unknown) => void>(), sent: string[] = []
  const store = new AppStore('ws://localhost:0/')
  await store.disableTranscriptCache()
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => {
    if (method === 'turn/send') sent.push(method)
    return method === 'session/read' || method === 'session/resume' ? new Promise(resolve => answers.set(method, resolve)) : null
  }) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: original }, fence)
  let sequence = 1
  const emit = (event: AgentEvent) => { sequence++; handlers.onEvent(runtime, event, { ...fence, sequence, revision: sequence }) }
  const opening = store.openSession(first, { runtime })
  await vi.waitFor(() => expect(answers.has('session/read')).toBe(true))
  return { store, original, emit, sent, opening, answer: async (method: string, session: Session = original) => { answers.get(method)!(session); await new Promise(resolve => setTimeout(resolve)) },
    held: () => store.getSnapshot().sessions.get(sessionKey(runtime, first)) }
}

it.each([['session/read', 0], ['session/read', 2], ['session/read', 5], ['session/read', 7], ['session/resume', 0], ['session/resume', 2], ['session/resume', 5], ['session/resume', 7]] as const)(
  'keeps a turn sent while the chat was still opening: %s answers with the chat as it was after %i of its events', async (late, before) => {
    const here = await pressed(), question = asked({ type: 'text', text: 'Synthetic question' })
    if (late === 'session/resume') await here.answer('session/read')
    await here.store.send([{ type: 'text', text: 'Synthetic question' }])
    expect(here.sent).toHaveLength(1)
    const events: AgentEvent[] = [{ type: 'session/status', sessionId: first, status: { type: 'active' } }, ...ranTurn(about('item/completed', question), about('item/started', answer('')), said('Answer')),
      endedTurn(), { type: 'session/status', sessionId: first, status: { type: 'idle' } }]
    for (const event of events.slice(0, before)) here.emit(event)
    await here.answer(late)
    const upTo = (count: number) => reduceAll(here.original, events.slice(0, count))
    expect(here.held()).toMatchObject({ status: upTo(before).status, turns: upTo(before).turns })
    for (const event of events.slice(before)) here.emit(event)
    if (late === 'session/read') await here.answer('session/resume', upTo(events.length)) // Asked for only after the read.
    await here.opening
    expect(here.held()).toMatchObject({ status: { type: 'idle' }, turns: upTo(events.length).turns })
  })

it('keeps the words that a running turn wrote while the chat was still opening', async () => {
  const here = await pressed(), begun = ranTurn(about('item/started', answer('')), said('One'))
  await here.answer('session/read', reduceAll(here.original, begun))
  here.emit(said(' two'))
  await here.answer('session/resume', reduceAll(here.original, begun))
  here.emit(said(' three'))
  await here.opening
  expect(here.held()?.turns.at(-1)).toMatchObject({ id: 'new', status: 'inProgress', items: [{ text: 'One two three' }] })
})

const tick = () => new Promise(resolve => setTimeout(resolve))

it('asks once for a refused copy while its turn runs, once more when it has ended, and again when somebody asks', async () => {
  const here: Awaited<ReturnType<typeof unloaded>> = await unloaded(() => here.copy({ ...here.original, turns: [{ ...here.original.turns[0]!, items: [answer('Other')] }] }, sequence))
  let sequence = 1
  const tell = async (event: AgentEvent) => { here.emit(event, ++sequence); await tick() }
  for (const event of ranTurn(about('item/started', answer('')))) await tell(event)
  for (let word = 0; word < 100; word++) await tell(said('word '))
  here.handlers.onNotification({ method: 'session/cache-invalidated', params: { runtime, sessionId: first, watermark: { ...fence, sequence: ++sequence, revision: sequence } } })
  await tick()
  expect(here.asked()).toBe(1)
  await tell(endedTurn())
  await tell({ type: 'session/status', sessionId: first, status: { type: 'idle' } })
  expect(here.asked()).toBe(2)
  await here.store.restoreTranscript(runtime, first)
  expect(here.asked()).toBe(3)
})

it('asks once more when the turn ended while a copy that is refused was on its way', async () => {
  let release!: () => void
  const slow = new Promise<void>(resolve => { release = resolve })
  const here: Awaited<ReturnType<typeof unloaded>> = await unloaded(async nth => {
    if (nth === 1) { await slow; return here.copy({ ...here.original, turns: [] }, 4) }
    return here.copy(reduceAll(here.original, events), 4)
  })
  const events = [...ranTurn(about('item/completed', answer('Answer'))), endedTurn()]
  events.forEach((event, at) => here.emit(event, at + 2))
  release()
  await vi.waitFor(() => expect(here.held()?.turns).toMatchObject([{ id: 'old' }, { id: 'new', items: [{ text: 'Answer' }] }]))
  expect(here.asked()).toBe(2)
})

it('goes on asking while the host has no settled copy to give', async () => {
  const here: Awaited<ReturnType<typeof unloaded>> = await unloaded(nth => nth < 4 ? null : here.copy(reduceAll(here.original, events), 4))
  const events = [...ranTurn(about('item/completed', answer('Answer'))), endedTurn()]
  for (const [at, event] of events.entries()) { here.emit(event, at + 2); await tick() }
  expect(here.held()?.itemsLoaded).toBe(false)
  here.handlers.onNotification({ method: 'session/cache-invalidated', params: { runtime, sessionId: first, watermark: { ...fence, sequence: 4, revision: 4 } } })
  await vi.waitFor(() => expect(here.held()?.itemsLoaded).toBe(true))
})

const calling = (more: object = {}) => ({ ...called({ status: 'inProgress', args: null, ...more }), id: itemId('command') }) as AgentItem
const changed = (diff: string): AgentItem => ({ id: itemId('command'), type: 'fileChange', status: 'completed', changes: [{ path: '/example/a', kind: { type: 'update' }, diff }] })
const reply = (text: string) => ({ args: { command: 'synthetic' }, result: [{ type: 'text', text }] })
const chunk = (text: string): AgentEvent => ({ type: 'item/delta', sessionId: first, turnId: turnId('new'), itemId: itemId('command'), delta: { kind: 'commandOutput', stream: 'stdout', chunk: text } })

it.each<[string, AgentEvent[]]>([
  ['a command', [about('item/started', calling()), about('item/started', lookedUp('')), about('item/completed', lookedUp('Output'))]],
  ['a command that prints what the call had answered', [about('item/started', calling(reply('```console\nOutput\n```'))), about('item/completed', lookedUp('Output'))]],
  ['a command that prints something else than the call had said', [about('item/started', calling(reply('Running it'))), about('item/completed', lookedUp('Output'))]],
  ['a call that nothing of another kind can be added to', [about('item/started', calling()), chunk('Output')]],
  ['a file change', [about('item/started', calling()), about('item/completed', changed('+new'))]],
  ['a file change, after a reply that no file change shows', [about('item/completed', calling(reply('The file was updated'))), about('item/completed', changed('+new'))]],
  ['a command and then a file change', [about('item/started', calling()), about('item/started', lookedUp('')), about('item/completed', changed('+new'))]],
  ['a command, and back to a call that holds its output', [about('item/completed', lookedUp('Output')), about('item/completed', calling(reply('Output')))]],
])('opens a chat where one item was told as a tool call and then as %s', async (_name, events) => {
  const { opened, kept, held } = await turnElsewhere(ranTurn(...events, endedTurn()))
  expect(opened).toBe(true)
  expect(held()?.turns).toEqual(kept.turns)
})

it.each<[string, AgentEvent[], AgentItem]>([
  ['the kind told last', [about('item/started', calling()), about('item/completed', lookedUp('Output'))], calling()],
  ['the content told last', [about('item/started', calling()), about('item/completed', lookedUp('Output'))], lookedUp('')],
])('refuses a copy of an item told as two kinds that lacks %s', async (_name, events, item) => {
  const { opened } = await turnElsewhere(ranTurn(...events, endedTurn()), kept => ({ ...kept, turns: kept.turns.map(turn => turn.id === turnId('new') ? { ...turn, items: [item] } : turn) }))
  expect(opened).toBe(false)
})

const taken = (text: string): AgentItem => ({ id: itemId(`asked-${text}`), type: 'userMessage', content: [{ type: 'text', text }] })
const wholeTurn = (id: string, question: string, text: string): AgentEvent[] => {
  const turn = turnId(id)
  return [{ type: 'turn/started', sessionId: first, turn: { id: turn, status: 'inProgress', items: [] } }, { type: 'item/completed', sessionId: first, turnId: turn, item: { ...taken(question), id: itemId(`${id}-asked`) } as AgentItem },
    { type: 'item/completed', sessionId: first, turnId: turn, item: { id: itemId(`${id}-answer`), type: 'assistantMessage', text } }, { type: 'turn/completed', sessionId: first, turn: { id: turn, status: 'completed', items: [] } }]
}
const without = (session: Session, ...ids: string[]): Session => ({ ...session, turns: session.turns.filter(turn => !ids.includes(turn.id)) })

it.each(['Fixed', 'Typo'])('opens a chat whose message was taken back and sent again as "%s" while its copy was slow', async again => {
  const one = wholeTurn('typo', 'Typo', 'First'), original: Session = { ...body(first), turns: [{ id: turnId('old'), status: 'completed', items: [{ id: itemId('old'), type: 'assistantMessage', text: 'Saved' }] }] }
  const { opened, kept, held } = await turnElsewhere([...one, { type: 'session/started', session: original }, ...wholeTurn('sent', again, 'Second')])
  expect(opened).toBe(true)
  expect(held()?.turns).toEqual(kept.turns)
  expect(kept.turns.map(turn => turn.id)).toEqual(['old', 'sent'])
})

it.each<[string, AgentEvent[], string[], boolean]>([
  ['a turn it held', [], ['old'], true],
  ['a turn it had heard', wholeTurn('typo', 'Typo', 'First'), ['typo'], true],
])('opens a chat after this window slept while %s was taken back', async (_name, before, gone) => {
  const here: Awaited<ReturnType<typeof unloaded>> = await unloaded(nth => nth < 2 && before.length ? null : here.copy(now, 20))
  const status: AgentEvent = { type: 'session/status', sessionId: first, status: { type: 'idle' } }
  const later = wholeTurn('later', 'Later', 'Last')
  const now = without(reduceAll(here.original, [...before, ...later]), ...gone)
  before.forEach((event, at) => here.emit(event, at + 2))
  await tick()
  here.handlers.onStatus('reconnecting'); here.handlers.onStatus('open')
  here.emit(status, 20)
  expect(await here.store.restoreTranscript(runtime, first)).toBe(true)
  expect(here.held()?.turns).toEqual(now.turns)
  expect(here.store.getSnapshot().missingFromCopy.size).toBe(0)
})

it('opens a chat after a turn it had heard was taken back while this window slept, though nothing was said since', async () => {
  const before = wholeTurn('typo', 'Typo', 'First')
  const here: Awaited<ReturnType<typeof unloaded>> = await unloaded(nth => nth === 1 ? null : here.copy(here.original, 9))
  before.forEach((event, at) => here.emit(event, at + 2))
  await tick()
  here.handlers.onStatus('reconnecting'); here.handlers.onStatus('open')
  expect(await here.store.restoreTranscript(runtime, first)).toBe(true)
  expect(here.store.getSnapshot().missingFromCopy.size).toBe(0)
})

it.each<[string, (turn: Session['turns'][number]) => Session['turns'][number]]>([
  ['lost a message of a turn it still names', turn => ({ ...turn, items: turn.items.slice(0, 1) })],
  ['lost the question of a turn it names otherwise', turn => ({ ...turn, id: turnId('renamed'), items: turn.items.slice(1).map(item => ({ ...item, id: itemId('renamed') })) })],
])('says so after a sleep when the copy %s', async (_name, damage) => {
  const before = wholeTurn('typo', 'Typo', 'First')
  const here: Awaited<ReturnType<typeof unloaded>> = await unloaded(nth => { const whole = reduceAll(here.original, before); return nth === 1 ? null : here.copy({ ...whole, turns: whole.turns.map(turn => turn.id === 'typo' ? damage(turn) : turn) }, 20) })
  before.forEach((event, at) => here.emit(event, at + 2))
  await tick()
  here.emit({ type: 'session/status', sessionId: first, status: { type: 'idle' } }, 20)
  await tick()
  expect(here.held()?.itemsLoaded).toBe(false)
  expect(await here.store.restoreTranscript(runtime, first)).toBe(true)
  expect(here.store.getSnapshot().missingFromCopy.size).toBe(1)
})

/** The unloaded chat again, with a turn as the test wants it. */
const unloadedAs = async (held: Session['turns'][number], copied: Session['turns'][number]) => {
  const original: Session = { ...body(first), turns: [held] }, now: Session = { ...body(first), turns: [copied] }, store = new AppStore('ws://localhost:0/')
  let asked = 0
  await store.disableTranscriptCache()
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/prepare-eviction' ? { ...fence, identity: digest(original) } :
    method !== 'session/cache-snapshot' ? null : ++asked === 1 ? { session: original, watermark: fence, identity: digest(original) } : { session: now, watermark: { ...fence, sequence: 2, revision: 2 }, identity: digest(now) }) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: original })
  expect(await store.unloadTranscript(runtime, first)).toBe(true)
  handlers.onEvent(runtime, { type: 'session/status', sessionId: first, status: { type: 'idle' } }, { ...fence, sequence: 2, revision: 2 })
  return store.restoreTranscript(runtime, first, false)
}
const old = (more: object = {}): Session['turns'][number] => ({ id: turnId('old'), status: 'completed', items: [answer('Saved')], ...more })

it.each<[string, object, object, boolean]>([
  ['the changes', { diff: '+held' }, {}, false],
  ['the steps', { plan: [{ step: 'Held', status: 'pending' }] }, {}, false],
  ['neither, and has newer ones', { diff: '+held', plan: [{ step: 'Held', status: 'pending' }] }, { diff: '+newer', plan: [{ step: 'Newer', status: 'pending' }] }, true],
])('looks for the changes and the steps a turn had when its messages were unloaded: the copy lacks %s', async (_name, held, copied, opened) => {
  expect(await unloadedAs(old(held), old(copied))).toBe(opened)
})

it.each<[string, AgentItem[], boolean]>([
  ['both', [answer('One'), answer('Two')], true],
  ['one of them twice', [answer('One'), answer('One')], false],
  ['one of them', [answer('Two')], false],
])('opens a chat that has one id for two items when the copy has %s', async (_name, items, opened) => {
  expect(await unloadedAs(old({ items: [answer('One'), answer('Two')] }), old({ items }))).toBe(opened)
})

it('shows what the host has when somebody asks, and keeps the words that are not in there to be copied', async () => {
  const here: Awaited<ReturnType<typeof unloaded>> = await unloaded(() => here.copy(kept, 5))
  const events = [...ranTurn(about('item/completed', asked({ type: 'text', text: 'Question' })), about('item/completed', answer('Answer'))), endedTurn()]
  const whole = reduceAll(here.original, events), kept: Session = { ...whole, turns: whole.turns.map(turn => ({ ...turn, items: turn.items.filter(item => item.id !== itemId('answer')) })) }
  events.forEach((event, at) => here.emit(event, at + 2))
  await tick()
  expect(here.held()).toMatchObject({ itemsLoaded: false, turns: [] })
  expect(await here.store.restoreTranscript(runtime, first)).toBe(true)
  expect(here.held()?.turns).toEqual(kept.turns)
  const key = sessionKey(runtime, first)
  expect(here.store.getSnapshot().missingFromCopy.get(key)).toEqual({ words: 'Answer', after: 'new' })
  here.store.dismissMissingFromCopy(key)
  expect(here.store.getSnapshot().missingFromCopy.size).toBe(0)
})

it('says that something is gone when only its fingerprint was kept, and nothing when only the order differs', async () => {
  const gone = await unloaded(() => gone.copy({ ...gone.original, turns: [{ ...gone.original.turns[0]!, items: [answer('Other')] }] }, 2))
  gone.emit({ type: 'session/status', sessionId: first, status: { type: 'idle' } }, 2)
  expect(await gone.store.restoreTranscript(runtime, first)).toBe(true)
  expect([...gone.store.getSnapshot().missingFromCopy.values()]).toEqual([{ words: '', after: 'old' }])
  const here: Awaited<ReturnType<typeof unloaded>> = await unloaded(() => here.copy({ ...here.original, turns: [...here.original.turns, { id: turnId('new'), status: 'inProgress', items: [more, answer('Answer')] }] }, 4))
  ranTurn(about('item/completed', answer('Answer')), about('item/completed', more)).forEach((event, at) => here.emit(event, at + 2))
  await tick()
  expect(here.held()?.itemsLoaded).toBe(false)
  expect(await here.store.restoreTranscript(runtime, first)).toBe(true)
  expect(here.store.getSnapshot().missingFromCopy.size).toBe(0)
})

it('refuses an older copy and an empty one, whoever asks', async () => {
  const here: Awaited<ReturnType<typeof unloaded>> = await unloaded(nth => nth === 1 ? here.copy(here.original, 1) : here.copy({ ...here.original, turns: [] }, 2))
  here.emit({ type: 'session/status', sessionId: first, status: { type: 'idle' } }, 2)
  expect(await here.store.restoreTranscript(runtime, first)).toBe(false)
  expect(await here.store.restoreTranscript(runtime, first)).toBe(false)
  expect(here.held()).toMatchObject({ itemsLoaded: false, turns: [] })
})

/** A chat somebody opened though its copy had lost the answer of the turn heard here. */
const openedWithout = async (...told: AgentEvent[]) => {
  const here: Awaited<ReturnType<typeof unloaded>> = await unloaded(() => here.copy(poorer, events.length + 1))
  const events = [...ranTurn(about('item/completed', asked({ type: 'text', text: 'Question' })), about('item/completed', answer('The answer'))), endedTurn(), ...told]
  const whole = reduceAll(here.original, ranTurn(about('item/completed', asked({ type: 'text', text: 'Question' })), about('item/completed', answer('The answer')), endedTurn()))
  const poorer: Session = { ...whole, turns: whole.turns.map(turn => turn.id === 'new' ? { ...turn, items: turn.items.filter(item => item.id !== 'answer') } : turn) }
  events.forEach((event, at) => here.emit(event, at + 2))
  await tick()
  expect(await here.store.restoreTranscript(runtime, first)).toBe(true)
  return { ...here, whole, poorer, missing: () => here.store.getSnapshot().missingFromCopy.get(sessionKey(runtime, first)) }
}

it('takes the sentence away when a later copy holds everything, and not before', async () => {
  const here = await openedWithout()
  let sequence = 5 // the last event it heard
  expect(here.missing()).toEqual({ words: 'The answer', after: 'new' })
  wholeTurn('later', 'Later', 'Last').forEach(event => here.emit(event, ++sequence))
  here.emit({ type: 'session/started', session: here.poorer }, ++sequence)
  expect(here.missing()).toEqual({ words: 'The answer', after: 'new' })
  here.emit({ type: 'session/started', session: here.whole }, ++sequence)
  expect(here.missing()).toBeUndefined()
})

it('keeps the sentence where it was when its turn is taken back or named otherwise', async () => {
  const here = await openedWithout()
  here.emit({ type: 'session/started', session: { ...here.poorer, turns: here.poorer.turns.map(turn => ({ ...turn, id: turnId(`${turn.id}-again`) })) } }, 6)
  expect(here.missing()?.after).toBe('new-again')
  here.emit({ type: 'session/started', session: here.original }, 7)
  wholeTurn('later', 'Later', 'Last').forEach((event, at) => here.emit(event, at + 8))
  expect(here.missing()).toEqual({ words: 'The answer', after: 'old' })
})

it('does not count what was taken back after the chat was opened as missing', async () => {
  const here = await openedWithout()
  here.emit({ type: 'session/started', session: here.original }, 6)
  expect(here.held()?.turns).toEqual(here.original.turns)
  expect(here.missing()?.words).toBe('The answer')
})

it.each<[string, (poorer: Session) => AgentEvent[]]>([
  ['after the chat was announced with less', poorer => [{ type: 'session/started', session: poorer }]],
  ['after it was announced with less twice', poorer => [{ type: 'session/started', session: poorer }, { type: 'session/started', session: poorer }]],
])('keeps no words twice to be copied %s', async (_name, announced) => {
  const original = (await unloaded(() => null)).original
  const cut = (text: string) => reduceAll(original, [...ranTurn(about('item/completed', answer(text))), endedTurn()])
  const events = [...ranTurn(about('item/completed', answer('The answer'))), endedTurn(), ...announced(cut('The'))]
  const here: Awaited<ReturnType<typeof unloaded>> = await unloaded(() => here.copy(cut('The'), events.length + 1))
  events.forEach((event, at) => here.emit(event, at + 2))
  await tick()
  expect(await here.store.restoreTranscript(runtime, first)).toBe(true)
  expect([...here.store.getSnapshot().missingFromCopy.values()]).toEqual([{ words: 'The answer', after: 'new' }])
})
