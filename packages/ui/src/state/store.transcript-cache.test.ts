import { hash } from 'fast-sha256'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { approvalId, canonicalTranscriptBody, itemId, runtimeId, sessionId, sessionKey, sessionLabel, splitSessionKey, turnId, type Session } from '@harnessdesk/protocol'
import type { TransportEvents } from '../lib/transport'
import { AppStore } from './store'
import { focusedPane, sessionOf } from './layout'
import { transcriptFingerprint } from './transcript-fingerprint'

// Browser-safe fixture hash; fixed SHA-256 vectors below independently pin its output.
const fixtureHash = (text: string): string => Array.from(hash(new TextEncoder().encode(text)), byte => byte.toString(16).padStart(2, '0')).join('')

beforeEach(() => vi.stubGlobal('sessionStorage', undefined))
afterEach(() => vi.unstubAllGlobals())

it('fingerprints UTF-8 with SHA-256 compatible with the Host', () => {
  for (const [input, expected] of [
    ['', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
    ['abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
    ['Synthetic 你好', '6ab4c44aff5957cf5b0f4faa8142f922c3be275b0fe14a06658f101814764285'],
  ]) {
    expect(fixtureHash(input!)).toBe(expected)
    expect(transcriptFingerprint(input!)).toBe(expected)
  }
})

it('matches browser Web Crypto for a canonical transcript fixture', async () => {
  const canonical = canonicalTranscriptBody([{ id: turnId('turn'), status: 'completed', items: [{ id: itemId('item'), type: 'assistantMessage', text: 'Synthetic 你好' }] }]).canonical
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical))
  const reference = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
  expect(fixtureHash(canonical)).toBe(reference)
  expect(transcriptFingerprint(canonical)).toBe(reference)
})

it('plans oldest eligible full bodies using canonical UTF-8 bytes without unloading them', async () => {
  const runtime = runtimeId('example'), first = sessionId('one'), second = sessionId('two')
  const session = (id: typeof first, text: string): Session => ({ id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true,
    turns: [{ id: turnId('turn'), status: 'completed', items: [{ id: itemId('item'), type: 'assistantMessage', text }] }] })
  const firstBody = session(first, 'é'), secondBody = session(second, 'Synthetic')
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string, params: { sessionId: typeof first }) => {
    const body = params.sessionId === first ? firstBody : secondBody
    const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
    if (method === 'session/cache-snapshot') return { session: body, watermark, identity }
    if (method === 'session/prepare-eviction') return { ...watermark, identity }
    return null
  }) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: firstBody })
  handlers.onEvent(runtime, { type: 'session/started', session: secondBody })
  expect(await store.verifyTranscriptCache(runtime, first)).toBe(true)
  expect(await store.verifyTranscriptCache(runtime, second)).toBe(true)
  const cache = store as unknown as { planTranscriptEvictions(limits: { count: number; bytes: number }): readonly string[] }
  expect(cache.planTranscriptEvictions({ count: 1, bytes: Number.MAX_SAFE_INTEGER })).toEqual([])
  expect(await store.prepareTranscriptEviction(runtime, first)).toBe(true)
  expect(await store.prepareTranscriptEviction(runtime, second)).toBe(true)
  expect(cache.planTranscriptEvictions({ count: 1, bytes: Number.MAX_SAFE_INTEGER })).toEqual([sessionKey(runtime, first)])
  const total = canonicalTranscriptBody(firstBody.turns).bytes + canonicalTranscriptBody(secondBody.turns).bytes
  expect(cache.planTranscriptEvictions({ count: 128, bytes: total - 1 })).toEqual([sessionKey(runtime, first)])
  expect(store.getSnapshot().sessions.get(sessionKey(runtime, first))?.turns).toEqual(firstBody.turns)
  const release = store.retainTranscript(runtime, first)
  expect(cache.planTranscriptEvictions({ count: 1, bytes: Number.MAX_SAFE_INTEGER })).toEqual([])
  release()
  expect(await store.prepareTranscriptEviction(runtime, first)).toBe(true)
  // Owner changes fence all outstanding receipts conservatively; re-prove the other body too.
  expect(await store.prepareTranscriptEviction(runtime, second)).toBe(true)
  expect(cache.planTranscriptEvictions({ count: 1, bytes: Number.MAX_SAFE_INTEGER })).toEqual([sessionKey(runtime, second)])
})

it('prepares storage receipts serially before planning pressure', async () => {
  const runtime = runtimeId('example'), first = sessionId('one'), second = sessionId('two')
  const session = (id: typeof first): Session => ({ id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] })
  const firstBody = session(first), secondBody = session(second)
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const identity = fixtureHash(canonicalTranscriptBody([]).canonical)
  let finish!: (value: unknown) => void
  const receipt = new Promise(resolve => { finish = resolve })
  const store = new AppStore('ws://localhost:0/')
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: string, params: { sessionId: typeof first }) => {
    if (method === 'session/cache-snapshot') return { session: params.sessionId === first ? firstBody : secondBody, watermark, identity }
    if (method === 'session/prepare-eviction') return params.sessionId === first ? receipt : { ...watermark, identity }
    return null
  }) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: firstBody })
  handlers.onEvent(runtime, { type: 'session/started', session: secondBody })
  const cache = store as unknown as { prepareTranscriptPressure(limits: { count: number; bytes: number }): Promise<readonly string[]> }
  const preparing = cache.prepareTranscriptPressure({ count: 1, bytes: Number.MAX_SAFE_INTEGER })
  const concurrent = cache.prepareTranscriptPressure({ count: 1, bytes: Number.MAX_SAFE_INTEGER })
  await vi.waitFor(() => expect(request).toHaveBeenCalledWith('session/prepare-eviction', { runtime, sessionId: first, identity }))
  expect(request).not.toHaveBeenCalledWith('session/cache-snapshot', { runtime, sessionId: second })
  expect(request.mock.calls.filter(([method]) => method === 'session/cache-snapshot')).toHaveLength(1)
  finish({ ...watermark, identity })
  expect(await preparing).toEqual([sessionKey(runtime, first)])
  expect(await concurrent).toEqual([sessionKey(runtime, first)])
  expect(store.getSnapshot().sessions.get(sessionKey(runtime, first))?.itemsLoaded).toBe(true)
})

it('bounds planning requests while every unload gets fresh Host proof', async () => {
  const runtime = runtimeId('example'), watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const body = (id: ReturnType<typeof sessionId>): Session => ({ id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] })
  const identity = fixtureHash(canonicalTranscriptBody([]).canonical)
  const store = new AppStore('ws://localhost:0/')
  await store.disableTranscriptCache()
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: string, params: { sessionId: ReturnType<typeof sessionId> }) => {
    if (method === 'session/cache-snapshot') return { session: body(params.sessionId), watermark, identity }
    if (method === 'session/prepare-eviction') return { ...watermark, identity }
    return null
  }) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  for (let i = 0; i < 132; i++) handlers.onEvent(runtime, { type: 'session/started', session: body(sessionId(`bounded-${i}`)) })
  for (let i = 0; i < 4; i++) {
    const planned = await store.prepareTranscriptPressure()
    expect(planned.length).toBe(1)
    const { id } = splitSessionKey(planned[0]!)
    const callsBefore = request.mock.calls.length
    expect(await store.unloadTranscript(runtime, id)).toBe(true)
    expect(request.mock.calls.slice(callsBefore).map(([method]) => method)).toEqual(['session/cache-snapshot', 'session/prepare-eviction'])
  }
  expect(store.transcriptCacheStats().releasedBodies).toBe(4)
  expect(request.mock.calls.filter(([method]) => method === 'session/cache-snapshot').length).toBeLessThanOrEqual(136)
  expect(request.mock.calls.filter(([method]) => method === 'session/prepare-eviction').length).toBeLessThanOrEqual(136)
})

it.each(['owner', 'draft', 'event', 'invalidation', 'layout', 'workbench', 'in-place'] as const)(
  '%s changes invalidate cached pressure planning proof', async kind => {
    const runtime = runtimeId('example'), ids = [sessionId('first'), sessionId('second')]
    const body = (id: ReturnType<typeof sessionId>): Session => ({ id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] })
    const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
    const identity = fixtureHash(canonicalTranscriptBody([]).canonical)
    const store = new AppStore('ws://localhost:0/')
    await store.disableTranscriptCache()
    const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: string, params: { sessionId: ReturnType<typeof sessionId> }) => {
      if (method === 'session/cache-snapshot') return { session: body(params.sessionId), watermark, identity }
      if (method === 'session/prepare-eviction') return { ...watermark, identity }
      if (method === 'session/read' || method === 'session/resume') return body(params.sessionId)
      return null
    }) as never)
    const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
    for (const id of ids) handlers.onEvent(runtime, { type: 'session/started', session: body(id) })
    const limits = { count: 1, bytes: Number.MAX_SAFE_INTEGER }
    expect(await store.prepareTranscriptPressure(limits)).toHaveLength(1)
    const before = request.mock.calls.filter(([method]) => method === 'session/cache-snapshot').length
    const key = sessionKey(runtime, ids[0]!)
    if (kind === 'owner') { const release = store.retainTranscript(runtime, ids[0]!); release() }
    else if (kind === 'draft') { store.drafts.setLive(key, { text: 'Synthetic', attachments: [] }); store.drafts.setLive(key, { text: '', attachments: [] }) }
    else if (kind === 'event') handlers.onEvent(runtime, { type: 'session/title', sessionId: ids[0]!, title: 'Synthetic changed' }, { ...watermark, revision: 2, sequence: 2 })
    else if (kind === 'invalidation') handlers.onNotification({ method: 'session/cache-invalidated', params: { runtime, sessionId: ids[0]!, watermark: { ...watermark, revision: 2, sequence: 2 } } })
    else if (kind === 'layout') { expect(await store.openSession(ids[0]!, { runtime })).toBe(true); store.closePane(store.getSnapshot().layout.focused) }
    else if (kind === 'workbench') store.toggleWorkRail()
    else (store.getSnapshot().sessions.get(key)! as { title?: string }).title = 'Synthetic local mutation'
    const planned = await store.prepareTranscriptPressure(limits)
    if (kind === 'invalidation') expect(planned).toEqual([])
    else expect(request.mock.calls.filter(([method]) => method === 'session/cache-snapshot').length).toBeGreaterThan(before)
  },
)

it('never unloads from a cached planning receipt when fresh Host proof is refused', async () => {
  const runtime = runtimeId('example'), ids = [sessionId('first'), sessionId('second')]
  const body = (id: ReturnType<typeof sessionId>): Session => ({ id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] })
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }, identity = fixtureHash(canonicalTranscriptBody([]).canonical)
  const store = new AppStore('ws://localhost:0/')
  await store.disableTranscriptCache()
  let refuse = false
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: string, params: { sessionId: ReturnType<typeof sessionId> }) => {
    if (method === 'session/cache-snapshot') return { session: body(params.sessionId), watermark, identity }
    if (method === 'session/prepare-eviction') return refuse ? null : { ...watermark, identity }
    return null
  }) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  for (const id of ids) handlers.onEvent(runtime, { type: 'session/started', session: body(id) })
  const [key] = await store.prepareTranscriptPressure({ count: 1, bytes: Number.MAX_SAFE_INTEGER })
  expect(key).toBeDefined()
  refuse = true
  const before = request.mock.calls.length
  expect(await store.unloadTranscript(runtime, splitSessionKey(key!).id)).toBe(false)
  expect(request.mock.calls.slice(before).map(([method]) => method)).toEqual(['session/cache-snapshot', 'session/prepare-eviction'])
  expect(store.getSnapshot().sessions.get(key!)?.itemsLoaded).toBe(true)
})

it('still prunes a genuinely removed session after a membership-preserving unload', async () => {
  const runtime = runtimeId('example'), first = sessionId('first'), second = sessionId('second')
  const body = (id: ReturnType<typeof sessionId>): Session => ({ id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] })
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }, identity = fixtureHash(canonicalTranscriptBody([]).canonical)
  const store = new AppStore('ws://localhost:0/')
  await store.disableTranscriptCache()
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string, params: { sessionId: ReturnType<typeof sessionId> }) => {
    if (method === 'session/cache-snapshot') return { session: body(params.sessionId), watermark, identity }
    if (method === 'session/prepare-eviction') return { ...watermark, identity }
    if (method === 'session/read' || method === 'session/resume') return body(params.sessionId)
    return null
  }) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: body(first) })
  handlers.onEvent(runtime, { type: 'session/started', session: body(second) })
  expect(await store.unloadTranscript(runtime, first)).toBe(true)
  expect(await store.openSession(second, { runtime })).toBe(true)
  expect(sessionOf(focusedPane(store.getSnapshot().layout))).toBe(sessionKey(runtime, second))
  handlers.onNotification({ method: 'session/removed', params: { runtime, sessionId: second, deleted: true } })
  expect(store.getSnapshot().sessions.has(sessionKey(runtime, second))).toBe(false)
  expect(sessionOf(focusedPane(store.getSnapshot().layout))).toBe(null)
})

it('a refused receipt never counts as released pressure', async () => {
  const runtime = runtimeId('example'), ids = [sessionId('one'), sessionId('two')]
  const body = (id: typeof ids[number]): Session => ({ id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] })
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const identity = fixtureHash(canonicalTranscriptBody([]).canonical)
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string, params: { sessionId: typeof ids[number] }) => {
    if (method === 'session/cache-snapshot') return { session: body(params.sessionId), watermark, identity }
    if (method === 'session/prepare-eviction') return params.sessionId === ids[0] ? null : { ...watermark, identity }
    return null
  }) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  for (const id of ids) handlers.onEvent(runtime, { type: 'session/started', session: body(id) })
  expect(await store.prepareTranscriptPressure({ count: 1, bytes: Number.MAX_SAFE_INTEGER })).toEqual([])
  for (const id of ids) expect(store.getSnapshot().sessions.get(sessionKey(runtime, id))?.itemsLoaded).toBe(true)
})

it('the default body-count target plans the oldest of 129 verified quiet bodies', async () => {
  const runtime = runtimeId('example')
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const identity = fixtureHash(canonicalTranscriptBody([]).canonical)
  const body = (id: ReturnType<typeof sessionId>): Session => ({ id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] })
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string, params: { sessionId: ReturnType<typeof sessionId> }) => {
    if (method === 'session/cache-snapshot') return { session: body(params.sessionId), watermark, identity }
    if (method === 'session/prepare-eviction') return { ...watermark, identity }
    return null
  }) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  for (let index = 0; index < 129; index++) handlers.onEvent(runtime, { type: 'session/started', session: body(sessionId(`s-${index}`)) })
  expect(await store.prepareTranscriptPressure()).toEqual([sessionKey(runtime, 's-0')])
  expect(store.planTranscriptEvictions()).toEqual([sessionKey(runtime, 's-0')])
  expect(store.getSnapshot().sessions.size).toBe(129)
})

it('the default byte target uses canonical UTF-8 rather than character count', async () => {
  const runtime = runtimeId('example'), id = sessionId('large')
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true,
    turns: [{ id: turnId('turn'), status: 'completed', items: [{ id: itemId('item'), type: 'assistantMessage', text: '界'.repeat(Math.ceil((8 * 1024 * 1024) / 3)) }] }] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/cache-snapshot' ? { session: body, watermark, identity } : method === 'session/prepare-eviction' ? { ...watermark, identity } : null) as never)
  ;(store.transport as unknown as { handlers: TransportEvents }).handlers.onEvent(runtime, { type: 'session/started', session: body })
  expect(await store.prepareTranscriptPressure()).toEqual([sessionKey(runtime, id)])
  expect(store.getSnapshot().sessions.get(sessionKey(runtime, id))?.itemsLoaded).toBe(true)
})

it('a fenced snapshot makes a repeated sequenced delta apply only once', async () => {
  const runtime = runtimeId('example'), id = sessionId('one'), key = sessionKey(runtime, id)
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true,
    turns: [{ id: turnId('turn'), status: 'completed', items: [{ id: itemId('item'), type: 'assistantMessage', text: 'start' }] }] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/cache-snapshot' ? { session: body, watermark, identity } : null) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: body })
  const cache = store as unknown as { verifyTranscriptCache(r: typeof runtime, s: typeof id): Promise<boolean> }
  expect(await cache.verifyTranscriptCache(runtime, id)).toBe(true)
  const event = { type: 'item/delta', sessionId: id, turnId: turnId('turn'), itemId: itemId('item'), delta: { kind: 'assistantText', text: '!' } } as const
  const fence = { ...watermark, revision: 2, sequence: 2 }
  handlers.onEvent(runtime, event, fence)
  handlers.onEvent(runtime, event, fence)
  expect(store.getSnapshot().sessions.get(key)?.turns[0]?.items[0]).toMatchObject({ text: 'start!' })
})

it.each([false, true])('a receipt %s a complete sequence is the only positive storage proof', async hasSequence => {
  const runtime = runtimeId('example'), id = sessionId('one'), key = sessionKey(runtime, id)
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/cache-snapshot' ? { session: body, watermark, identity } : method === 'session/prepare-eviction' ? { ...watermark, sequence: hasSequence ? 1 : undefined, identity } : null) as never)
  ;(store.transport as unknown as { handlers: TransportEvents }).handlers.onEvent(runtime, { type: 'session/started', session: body })
  const cache = store as unknown as { prepareTranscriptEviction(r: typeof runtime, s: typeof id): Promise<boolean> }
  expect(await cache.prepareTranscriptEviction(runtime, id)).toBe(hasSequence)
  expect(store.getSnapshot().sessions.get(key)?.turns).toEqual(body.turns)
})

it.each(['epoch', 'generation', 'revision', 'sequence', 'identity'] as const)(
  'a receipt with a different %s cannot authorize storage', async field => {
    const runtime = runtimeId('example'), id = sessionId('one')
    const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] }
    const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
    const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
    const receipt = { ...watermark, identity, [field]: field === 'revision' || field === 'sequence' ? 2 : field === 'identity' ? '0'.repeat(64) : 'different' }
    const store = new AppStore('ws://localhost:0/')
    vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/cache-snapshot' ? { session: body, watermark, identity } : method === 'session/prepare-eviction' ? receipt : null) as never)
    ;(store.transport as unknown as { handlers: TransportEvents }).handlers.onEvent(runtime, { type: 'session/started', session: body })
    expect(await store.prepareTranscriptEviction(runtime, id)).toBe(false)
  },
)

it.each(['owner', 'event', 'draft', 'pin-aba', 'remove', 'in-place'] as const)(
  'a receipt overtaken by %s cannot authorize the old body', async kind => {
    const runtime = runtimeId('example'), id = sessionId('one'), key = sessionKey(runtime, id)
    const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] }
    const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
    const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
    let finish!: (value: unknown) => void
    const held = new Promise(resolve => { finish = resolve })
    const store = new AppStore('ws://localhost:0/')
    vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/cache-snapshot' ? { session: body, watermark, identity } : method === 'session/prepare-eviction' ? held : null) as never)
    const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
    handlers.onEvent(runtime, { type: 'session/started', session: body })
    const preparing = store.prepareTranscriptEviction(runtime, id)
    await vi.waitFor(() => expect(store.transport.request).toHaveBeenCalledWith('session/prepare-eviction', { runtime, sessionId: id, identity }))
    let release: (() => void) | undefined
    if (kind === 'owner') release = store.retainTranscript(runtime, id)
    else if (kind === 'event') handlers.onEvent(runtime, { type: 'session/title', sessionId: id, title: 'new' }, { ...watermark, revision: 2, sequence: 2 })
    else if (kind === 'draft') store.drafts.setLive(key, { text: 'Synthetic', attachments: [] })
    else if (kind === 'pin-aba') { store.setListPrefs({ pinnedSessions: [key] }); store.setListPrefs({ pinnedSessions: [] }) }
    else if (kind === 'remove') handlers.onNotification({ method: 'session/removed', params: { runtime, sessionId: id, deleted: false } })
    else (body as { title?: string }).title = 'Synthetic changed in place'
    finish({ ...watermark, identity })
    expect(await preparing).toBe(false)
    if (kind !== 'remove') expect(store.getSnapshot().sessions.has(key)).toBe(true)
    release?.()
  },
)

it.each(['null', 'missing-sequence', 'wrong-key', 'wrong-identity', 'different-body', 'partial-host', 'active-host', 'richer-local-metadata'] as const)(
  '%s snapshot cannot authorize a transcript', async kind => {
    const runtime = runtimeId('example'), id = sessionId('one'), key = sessionKey(runtime, id)
    const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [], ...(kind === 'richer-local-metadata' ? { preview: 'Synthetic local opening' } : {}) }
    const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
    const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
    const other = { ...body, turns: [{ id: turnId('other'), status: 'completed' as const, items: [] }] }
    const response = kind === 'null' ? null : { session: kind === 'wrong-key' ? { ...body, id: sessionId('other') } : kind === 'different-body' ? other : kind === 'partial-host' ? { ...body, partialHistory: true } : kind === 'active-host' ? { ...body, status: { type: 'active' } } : kind === 'richer-local-metadata' ? { ...body, preview: undefined } : body,
      watermark: kind === 'missing-sequence' ? { epoch: 'epoch', generation: 'generation', revision: 1 } : watermark,
      identity: kind === 'wrong-identity' ? '0'.repeat(64) : identity }
    const store = new AppStore('ws://localhost:0/')
    vi.spyOn(store.transport, 'request').mockImplementation((async () => response) as never)
    ;(store.transport as unknown as { handlers: TransportEvents }).handlers.onEvent(runtime, { type: 'session/started', session: body })
    expect(await store.verifyTranscriptCache(runtime, id)).toBe(false)
    expect(store.getSnapshot().sessions.get(key)?.turns).toEqual(body.turns)
  },
)

it('a different event at the same cursor invalidates authority and preserves the body', async () => {
  const runtime = runtimeId('example'), id = sessionId('one'), key = sessionKey(runtime, id)
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true,
    turns: [{ id: turnId('turn'), status: 'completed', items: [{ id: itemId('item'), type: 'assistantMessage', text: 'start' }] }] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/cache-snapshot' ? { session: body, watermark, identity } : null) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: body })
  const cache = store as unknown as { verifyTranscriptCache(r: typeof runtime, s: typeof id): Promise<boolean>; transcriptCacheVerified(r: typeof runtime, s: typeof id): boolean }
  expect(await cache.verifyTranscriptCache(runtime, id)).toBe(true)
  const event = { type: 'item/delta', sessionId: id, turnId: turnId('turn'), itemId: itemId('item'), delta: { kind: 'assistantText', text: '!' } } as const
  const fence = { ...watermark, revision: 2, sequence: 2 }
  handlers.onEvent(runtime, event, fence)
  handlers.onEvent(runtime, { ...event, delta: { kind: 'assistantText', text: 'conflict' } }, fence)
  expect(store.getSnapshot().sessions.get(key)?.turns[0]?.items[0]).toMatchObject({ text: 'start!' })
  expect(cache.transcriptCacheVerified(runtime, id)).toBe(false)
})

it('a snapshot returned after a newer event cannot establish authority over it', async () => {
  const runtime = runtimeId('example'), id = sessionId('one'), key = sessionKey(runtime, id)
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true,
    turns: [{ id: turnId('turn'), status: 'completed', items: [{ id: itemId('item'), type: 'assistantMessage', text: 'start' }] }] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
  let answer!: (value: unknown) => void
  const pending = new Promise(resolve => { answer = resolve })
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/cache-snapshot' ? pending : null) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: body })
  const cache = store as unknown as { verifyTranscriptCache(r: typeof runtime, s: typeof id): Promise<boolean> }
  const verifying = cache.verifyTranscriptCache(runtime, id)
  handlers.onEvent(runtime, { type: 'item/delta', sessionId: id, turnId: turnId('turn'), itemId: itemId('item'), delta: { kind: 'assistantText', text: '!' } }, { ...watermark, revision: 2, sequence: 2 })
  answer({ session: body, watermark, identity })
  expect(await verifying).toBe(false)
  expect(store.getSnapshot().sessions.get(key)?.turns[0]?.items[0]).toMatchObject({ text: 'start!' })
})

it('a snapshot cannot authorize an in-place mutation during its request', async () => {
  const runtime = runtimeId('example'), id = sessionId('one')
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
  let finish!: (value: unknown) => void
  const held = new Promise(resolve => { finish = resolve })
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async () => held) as never)
  ;(store.transport as unknown as { handlers: TransportEvents }).handlers.onEvent(runtime, { type: 'session/started', session: body })
  const verifying = store.verifyTranscriptCache(runtime, id)
  ;(body as { title?: string }).title = 'Synthetic changed in place'
  finish({ session: body, watermark, identity })
  expect(await verifying).toBe(false)
})

it('an older concurrent snapshot cannot replace the newer cursor', async () => {
  const runtime = runtimeId('example'), id = sessionId('one')
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
  let older!: (value: unknown) => void
  const held = new Promise(resolve => { older = resolve })
  let calls = 0
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/cache-snapshot' ? ++calls === 1 ? held : { session: body, watermark: { ...watermark, revision: 2, sequence: 2 }, identity } : null) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: body })
  const first = store.verifyTranscriptCache(runtime, id)
  expect(await store.verifyTranscriptCache(runtime, id)).toBe(true)
  older({ session: body, watermark, identity })
  expect(await first).toBe(false)
})

it('a later response with an older cursor cannot replace current authority', async () => {
  const runtime = runtimeId('example'), id = sessionId('one')
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 2, sequence: 2 }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
  let calls = 0
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async () => ({ session: body, watermark: ++calls === 1 ? watermark : { ...watermark, revision: 1, sequence: 1 }, identity })) as never)
  ;(store.transport as unknown as { handlers: TransportEvents }).handlers.onEvent(runtime, { type: 'session/started', session: body })
  expect(await store.verifyTranscriptCache(runtime, id)).toBe(true)
  expect(await store.verifyTranscriptCache(runtime, id)).toBe(false)
})

it.each(['epoch', 'generation'] as const)('a snapshot with a changed %s cannot silently replace current authority', async field => {
  const runtime = runtimeId('example'), id = sessionId('one')
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
  let calls = 0
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async () => ({ session: body, watermark: ++calls === 1 ? watermark : { ...watermark, [field]: 'changed' }, identity })) as never)
  ;(store.transport as unknown as { handlers: TransportEvents }).handlers.onEvent(runtime, { type: 'session/started', session: body })
  expect(await store.verifyTranscriptCache(runtime, id)).toBe(true)
  expect(await store.verifyTranscriptCache(runtime, id)).toBe(false)
  expect(store.transcriptCacheVerified(runtime, id)).toBe(false)
})

it('independent owners acquired during a snapshot invalidate its result', async () => {
  const runtime = runtimeId('example'), id = sessionId('one')
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
  let answer!: (value: unknown) => void
  const pending = new Promise(resolve => { answer = resolve })
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/cache-snapshot' ? pending : null) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: body })
  const cache = store as unknown as { verifyTranscriptCache(r: typeof runtime, s: typeof id): Promise<boolean>; retainTranscript(r: typeof runtime, s: typeof id): () => void }
  const verifying = cache.verifyTranscriptCache(runtime, id)
  const first = cache.retainTranscript(runtime, id), second = cache.retainTranscript(runtime, id)
  first(); first()
  expect(await cache.verifyTranscriptCache(runtime, id)).toBe(false)
  answer({ session: body, watermark, identity })
  expect(await verifying).toBe(false)
  second()
  expect(await cache.verifyTranscriptCache(runtime, id)).toBe(true)
})

it('an in-flight real openSession read protects its transcript', async () => {
  const runtime = runtimeId('example'), id = sessionId('one')
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
  let finish!: (value: Session) => void
  const read = new Promise<Session>(resolve => { finish = resolve })
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/read' ? read : method === 'session/cache-snapshot' ? { session: body, watermark, identity } : body) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: body })
  const opening = store.openSession(id, { runtime, reveal: false })
  await vi.waitFor(() => expect(store.transport.request).toHaveBeenCalledWith('session/read', { runtime, sessionId: id, reopen: true }))
  expect(await store.verifyTranscriptCache(runtime, id)).toBe(false)
  finish(body)
  await opening
})

it('two overlapping opens retain independent read and resume owners', async () => {
  const runtime = runtimeId('example'), id = sessionId('one')
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [], archived: false }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
  const finishes: ((value: Session) => void)[] = []
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => {
    if (method === 'session/read') return new Promise<Session>(resolve => finishes.push(resolve))
    if (method === 'session/cache-snapshot') return { session: body, watermark, identity }
    return body
  }) as never)
  ;(store.transport as unknown as { handlers: TransportEvents }).handlers.onEvent(runtime, { type: 'session/started', session: body })
  const first = store.openSession(id, { runtime, reveal: false }), second = store.openSession(id, { runtime, reveal: false })
  await vi.waitFor(() => expect(finishes).toHaveLength(2))
  finishes[0]!(body); await first
  expect(await store.verifyTranscriptCache(runtime, id)).toBe(false)
  finishes[1]!(body); await second
  expect(store.getSnapshot().loadingSessions.size).toBe(0)
  expect(store.getSnapshot().sessions.get(sessionKey(runtime, id))).toEqual(body)
  expect(await store.verifyTranscriptCache(runtime, id)).toBe(true)
})

it('an in-flight handoff read protects its source transcript', async () => {
  const runtime = runtimeId('example'), id = sessionId('one')
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
  let finish!: (value: Session) => void
  const read = new Promise<Session>(resolve => { finish = resolve })
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/read' ? read : method === 'session/cache-snapshot' ? { session: body, watermark, identity } : null) as never)
  ;(store.transport as unknown as { handlers: TransportEvents }).handlers.onEvent(runtime, { type: 'session/started', session: body })
  const handoff = store.handoffPacket({ runtime, sessionId: id, carry: 'summary', agentName: 'Example', title: 'Example', cwd: '/example' })
  await vi.waitFor(() => expect(store.transport.request).toHaveBeenCalledWith('session/read', { runtime, sessionId: id }))
  expect(await store.verifyTranscriptCache(runtime, id)).toBe(false)
  finish(body)
  await handoff
})

it('a pending composer queue request protects its session before a queue event arrives', async () => {
  const runtime = runtimeId('example'), id = sessionId('one'), key = sessionKey(runtime, id)
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
  let finish!: () => void
  const held = new Promise<void>(resolve => { finish = resolve })
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'turn/queue' ? held : method === 'session/cache-snapshot' ? { session: body, watermark, identity } : null) as never)
  ;(store.transport as unknown as { handlers: TransportEvents }).handlers.onEvent(runtime, { type: 'session/started', session: body })
  const sending = store.queue([{ type: 'text', text: 'Synthetic' }], key)
  expect(await store.verifyTranscriptCache(runtime, id)).toBe(false)
  finish()
  await sending
})

it('real Transport owns addressed operations but does not self-own cache proof requests', async () => {
  class MockWebSocket {
    static OPEN = 1
    static instance: MockWebSocket
    readyState = 0
    listeners = new Map<string, (event: any) => void>()
    sent: { id: number; method: string }[] = []
    constructor(_url: string) { MockWebSocket.instance = this }
    addEventListener(type: string, callback: (event: any) => void) { this.listeners.set(type, callback) }
    send(frame: string) { this.sent.push(JSON.parse(frame)) }
    close() { this.readyState = 3 }
    open() { this.readyState = 1; this.listeners.get('open')?.({}) }
    message(value: unknown) { this.listeners.get('message')?.({ data: JSON.stringify(value) }) }
  }
  const original = globalThis.WebSocket
  globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket
  try {
    const runtime = runtimeId('example'), id = sessionId('one')
    const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] }
    const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
    const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
    const store = new AppStore('ws://example.test/')
    store.transport.connect(); const socket = MockWebSocket.instance; socket.open()
    socket.message({ method: 'event', params: { runtime, event: { type: 'session/started', session: body } } })
    const operation = store.transport.request('session/rollback', { runtime, sessionId: id, turns: 1 })
    expect(await store.verifyTranscriptCache(runtime, id)).toBe(false)
    expect(socket.sent.some(frame => frame.method === 'session/cache-snapshot')).toBe(false)
    const op = socket.sent.find(frame => frame.method === 'session/rollback')!
    socket.message({ id: op.id, ok: true, result: null }); await operation
    const verifying = store.verifyTranscriptCache(runtime, id)
    const snapshot = socket.sent.find(frame => frame.method === 'session/cache-snapshot')!
    socket.message({ id: snapshot.id, ok: true, result: { session: body, watermark, identity } })
    expect(await verifying).toBe(true)
    const preparing = store.prepareTranscriptEviction(runtime, id)
    const secondSnapshot = socket.sent.filter(frame => frame.method === 'session/cache-snapshot').at(-1)!
    expect(secondSnapshot.id).not.toBe(snapshot.id)
    socket.message({ id: secondSnapshot.id, ok: true, result: { session: body, watermark, identity } })
    await vi.waitFor(() => expect(socket.sent.some(frame => frame.method === 'session/prepare-eviction')).toBe(true))
    const receipt = socket.sent.find(frame => frame.method === 'session/prepare-eviction')!
    socket.message({ id: receipt.id, ok: true, result: { ...watermark, identity } })
    expect(await preparing).toBe(true)
    store.transport.close()
  } finally { globalThis.WebSocket = original }
})

it.each(['settings', 'title'] as const)('an in-flight session %s mutation protects its existing body', async kind => {
  const runtime = runtimeId('example'), id = sessionId('one'), key = sessionKey(runtime, id)
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
  let finish!: () => void
  const held = new Promise<void>(resolve => { finish = resolve })
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/settings' || method === 'session/setTitle' ? held : method === 'session/cache-snapshot' ? { session: body, watermark, identity } : null) as never)
  ;(store.transport as unknown as { handlers: TransportEvents }).handlers.onEvent(runtime, { type: 'session/started', session: body })
  const updating = kind === 'settings' ? store.updateSettings({ model: 'synthetic' }, key) : store.renameSession('Synthetic title', key)
  expect(await store.verifyTranscriptCache(runtime, id)).toBe(false)
  finish()
  await updating
})

it('a real visible conversation remains protected after its read and resume finish', async () => {
  const runtime = runtimeId('example'), id = sessionId('one')
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/cache-snapshot' ? { session: body, watermark, identity } : body) as never)
  expect(await store.openSession(id, { runtime })).toBe(true)
  expect(await store.verifyTranscriptCache(runtime, id)).toBe(false)
})

it('a pending close keeps the just-hidden transcript protected', async () => {
  const runtime = runtimeId('example'), id = sessionId('one')
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
  let finish!: () => void
  const close = new Promise<void>(resolve => { finish = resolve })
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/close' ? close : method === 'session/cache-snapshot' ? { session: body, watermark, identity } : body) as never)
  expect(await store.openSession(id, { runtime })).toBe(true)
  store.closePane(store.getSnapshot().layout.focused)
  await vi.waitFor(() => expect(store.transport.request).toHaveBeenCalledWith('session/close', { runtime, sessionId: id, keepWorking: true }))
  expect(await store.verifyTranscriptCache(runtime, id)).toBe(false)
  finish()
})

it('an optimistically hidden approval stays protected while its response is pending', async () => {
  const runtime = runtimeId('example'), id = sessionId('one'), key = sessionKey(runtime, id)
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
  const approval = { id: approvalId('approval'), sessionId: id, requestedAt: 1, type: 'command' as const, command: 'echo synthetic', cwd: '/example', actions: [], options: [{ id: 'yes', label: 'Allow', intent: 'approve' as const }] }
  let finish!: () => void
  const held = new Promise<void>(resolve => { finish = resolve })
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'approval/respond' ? held : method === 'session/cache-snapshot' ? { session: body, watermark, identity } : null) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: body })
  handlers.onEvent(runtime, { type: 'approval/requested', approval })
  const responding = store.respondToApproval(key, approval.id, { type: 'option', optionId: 'yes' })
  expect(await store.verifyTranscriptCache(runtime, id)).toBe(false)
  finish()
  await responding
})

it('an unsent draft protects a hidden conversation', async () => {
  const runtime = runtimeId('example'), id = sessionId('one'), key = sessionKey(runtime, id)
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/cache-snapshot' ? { session: body, watermark, identity } : null) as never)
  ;(store.transport as unknown as { handlers: TransportEvents }).handlers.onEvent(runtime, { type: 'session/started', session: body })
  store.drafts.setLive(key, { text: 'Synthetic unsent draft', attachments: [] })
  expect(await store.verifyTranscriptCache(runtime, id)).toBe(false)
})

it.each(['completed', 'failed', 'stopped'] as const)('protects running tasks but permits retained %s tasks to unload and restore', async state => {
  const runtime = runtimeId('example'), id = sessionId('one'), key = sessionKey(runtime, id)
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true,
    turns: [{ id: turnId('turn'), status: 'completed', items: [{ id: itemId('item'), type: 'assistantMessage', text: 'Synthetic saved answer' }] }] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => {
    if (method === 'session/cache-snapshot') return { session: body, watermark, identity }
    if (method === 'session/prepare-eviction') return { ...watermark, identity }
    if (method === 'session/read') return body
    return null
  }) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: body })
  const task = (state: 'running' | 'completed' | 'failed' | 'stopped') => ({ id: 'task', label: 'Synthetic', kind: 'other' as const, state, stoppable: false })
  handlers.onEvent(runtime, { type: 'session/tasks', sessionId: id, tasks: [task('running')] })
  expect(await store.verifyTranscriptCache(runtime, id)).toBe(false)
  handlers.onEvent(runtime, { type: 'session/tasks', sessionId: id, tasks: [task('completed'), { ...task('running'), id: 'active' }] })
  expect(await store.verifyTranscriptCache(runtime, id)).toBe(false)
  handlers.onEvent(runtime, { type: 'session/tasks', sessionId: id, tasks: [task(state)] })
  expect(await store.verifyTranscriptCache(runtime, id)).toBe(true)
  expect(await store.unloadTranscript(runtime, id)).toBe(true)
  expect(store.getSnapshot().tasks.get(key)).toEqual([task(state)])
  expect(await store.restoreTranscript(runtime, id)).toBe(true)
  expect(store.getSnapshot().sessions.get(key)?.turns).toEqual(body.turns)
  expect(store.getSnapshot().tasks.get(key)).toEqual([task(state)])
})

it.each([{}, { named: true as const }])('a copy that says less of the name is still the same body (%o)', async mark => {
  const runtime = runtimeId('example'), id = sessionId('one'), key = sessionKey(runtime, id)
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] }
  const next: Session = { ...body, turns: [{ id: turnId('turn'), status: 'completed', items: [{ id: itemId('item'), type: 'assistantMessage', text: 'Synthetic new text' }] }] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }, later = { ...watermark, sequence: 3, revision: 3 }
  const identity = (session: Session) => fixtureHash(canonicalTranscriptBody(session.turns).canonical)
  const store = new AppStore('ws://localhost:0/')
  let asked = 0
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method !== 'session/cache-snapshot' ? null
    : ++asked === 1 ? { session: body, watermark, identity: identity(body) } : { session: next, watermark: later, identity: identity(next) }) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: { ...body, title: 'Checkout total', ...mark } })
  expect(await store.verifyTranscriptCache(runtime, id)).toBe(true)
  // A piece of a message this window never saw begin: what it missed is read again.
  handlers.onEvent(runtime, { type: 'item/delta', sessionId: id, turnId: turnId('turn'), itemId: itemId('item'), delta: { kind: 'assistantText', text: 'Synthetic new text' } }, later)
  await vi.waitFor(() => expect(store.getSnapshot().sessions.get(key)?.turns).toEqual(next.turns))
  expect(store.getSnapshot().sessions.get(key)).toMatchObject({ title: 'Checkout total', ...mark })
})

it.each(['announced', 'restored'] as const)('an unloaded chat that is %s by another title keeps no mark of the one it had', async how => {
  const runtime = runtimeId('example'), id = sessionId('one'), key = sessionKey(runtime, id), preview = 'Release note for 2.14'
  const body: Session = { id, runtime, cwd: '/example', preview, title: 'Mine', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true,
    turns: [{ id: turnId('turn'), status: 'completed', items: [{ id: itemId('item'), type: 'assistantMessage', text: 'Synthetic saved answer' }] }] }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
  let told = { session: body, watermark: { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 } }
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/cache-snapshot' ? { ...told, identity }
    : method === 'session/prepare-eviction' ? { ...told.watermark, identity } : null) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: { ...body, named: true } })
  expect(await store.unloadTranscript(runtime, id)).toBe(true)
  told = { session: { ...body, title: `${preview} with every fix since the last one and the names of those who helped` }, watermark: { ...told.watermark, revision: 2, sequence: 2 } }
  if (how === 'announced') handlers.onEvent(runtime, { type: 'session/started', session: told.session }, told.watermark)
  else expect(await store.restoreTranscript(runtime, id)).toBe(true)
  const held = store.getSnapshot().sessions.get(key)!
  expect([held.title, held.named, sessionLabel(held)]).toEqual([told.session.title, undefined, preview])
})

it.each(['queue', 'task', 'pinned', 'recoverable'] as const)(
  'a hidden conversation with %s work remains protected', async kind => {
    const runtime = runtimeId('example'), id = sessionId('one'), key = sessionKey(runtime, id)
    const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] }
    const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
    const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
    const store = new AppStore('ws://localhost:0/')
    vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/cache-snapshot' ? { session: body, watermark, identity } : null) as never)
    const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
    handlers.onEvent(runtime, { type: 'session/started', session: body })
    expect(await store.verifyTranscriptCache(runtime, id)).toBe(true)
    if (kind === 'queue') handlers.onEvent(runtime, { type: 'session/queue', sessionId: id, queue: { status: 'waiting', messages: [{ id: 'q', input: [{ type: 'text', text: 'Synthetic' }], queuedAt: 1, state: 'queued' }] } })
    else if (kind === 'task') handlers.onEvent(runtime, { type: 'session/tasks', sessionId: id, tasks: [{ id: 'task', label: 'Synthetic', kind: 'other', state: 'running', stoppable: false }] })
    else if (kind === 'pinned') store.setListPrefs({ pinnedSessions: [key] })
    else store.drafts.addRecoverable(key, { text: 'Synthetic', attachments: [], detail: 'Saved' })
    expect(await store.verifyTranscriptCache(runtime, id)).toBe(false)
  },
)

it('a draft created and cleared while a snapshot is pending invalidates the snapshot', async () => {
  const runtime = runtimeId('example'), id = sessionId('one'), key = sessionKey(runtime, id)
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
  let finish!: (value: unknown) => void
  const held = new Promise(resolve => { finish = resolve })
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async () => held) as never)
  ;(store.transport as unknown as { handlers: TransportEvents }).handlers.onEvent(runtime, { type: 'session/started', session: body })
  const verifying = store.verifyTranscriptCache(runtime, id)
  store.drafts.setLive(key, { text: 'Synthetic draft', attachments: [] })
  store.drafts.setLive(key, { text: '', attachments: [] })
  finish({ session: body, watermark, identity })
  expect(await verifying).toBe(false)
})

it('a mounted Team protects each member even without opening its transcript pane', async () => {
  const runtime = runtimeId('example'), id = sessionId('one'), key = sessionKey(runtime, id)
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/cache-snapshot' ? { session: body, watermark, identity } : null) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: body })
  expect(await store.verifyTranscriptCache(runtime, id)).toBe(true)
  handlers.onNotification({ method: 'team/changed', params: { state: { id: 'team', name: 'Team', root: '/example', updatedAt: 0, members: [key], nicknames: {}, messaging: true, intents: [], channel: [] } } })
  store.openTeamRoom('team')
  expect(await store.verifyTranscriptCache(runtime, id)).toBe(false)
})

it('a direct remove response retires the old transcript cursor', async () => {
  const runtime = runtimeId('example'), id = sessionId('one')
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/cache-snapshot' ? { session: body, watermark, identity } : method === 'session/remove' ? { undoUntil: null } : null) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: body })
  expect(await store.verifyTranscriptCache(runtime, id)).toBe(true)
  await store.removeSession(id, runtime)
  expect(store.transcriptCacheVerified(runtime, id)).toBe(false)
})

it('a refused remove during a held snapshot invalidates its earlier admission', async () => {
  const runtime = runtimeId('example'), id = sessionId('one')
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
  let finish!: (value: unknown) => void
  const held = new Promise(resolve => { finish = resolve })
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => {
    if (method === 'session/cache-snapshot') return held
    if (method === 'session/remove') throw new Error('Synthetic refusal')
    return null
  }) as never)
  ;(store.transport as unknown as { handlers: TransportEvents }).handlers.onEvent(runtime, { type: 'session/started', session: body })
  const verifying = store.verifyTranscriptCache(runtime, id)
  await store.removeSession(id, runtime)
  finish({ session: body, watermark, identity })
  expect(await verifying).toBe(false)
})

it('a held snapshot cannot authorize a removed and recreated session with the same key', async () => {
  const runtime = runtimeId('example'), id = sessionId('one')
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] }
  const watermark = { epoch: 'epoch', generation: 'old', revision: 1, sequence: 1 }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
  let answer!: (value: unknown) => void
  const pending = new Promise(resolve => { answer = resolve })
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/cache-snapshot' ? pending : null) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: body })
  const verifying = store.verifyTranscriptCache(runtime, id)
  handlers.onNotification({ method: 'session/removed', params: { runtime, sessionId: id, deleted: false } })
  handlers.onEvent(runtime, { type: 'session/started', session: body })
  answer({ session: body, watermark, identity })
  expect(await verifying).toBe(false)
  expect(store.transcriptCacheVerified(runtime, id)).toBe(false)
})

it.each([undefined, true])('a gap followed by a delta for an unseen turn recovers the complete Host snapshot (archived: %s)', async archived => {
  const runtime = runtimeId('example'), id = sessionId('one'), key = sessionKey(runtime, id)
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] }
  const next: Session = { ...body, turns: [{ id: turnId('turn'), status: 'completed', items: [{ id: itemId('item'), type: 'assistantMessage', text: 'Synthetic new text' }] }] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const digest = (session: Session) => fixtureHash(canonicalTranscriptBody(session.turns).canonical)
  let calls = 0
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/cache-snapshot' ? ++calls === 1 ? { session: body, watermark, identity: digest(body) } : { session: next, watermark: { ...watermark, sequence: 3, revision: 3 }, identity: digest(next) } : null) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: { ...body, ...(archived ? { archived } : {}) } })
  expect(await store.verifyTranscriptCache(runtime, id)).toBe(true)
  handlers.onEvent(runtime, { type: 'item/delta', sessionId: id, turnId: turnId('turn'), itemId: itemId('item'), delta: { kind: 'assistantText', text: 'Synthetic new text' } }, { ...watermark, sequence: 3, revision: 3 })
  await vi.waitFor(() => expect(store.getSnapshot().sessions.get(key)?.turns).toEqual(next.turns))
  expect(store.getSnapshot().sessions.get(key)?.archived).toBe(archived)
})

it.each(['gap', 'missing', 'epoch', 'generation', 'regression', 'reconnect', 'invalidation'] as const)(
  '%s clears snapshot authority without discarding the loaded body', async (kind) => {
    const runtime = runtimeId('example'), id = sessionId('one'), key = sessionKey(runtime, id)
    const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true,
      turns: [{ id: turnId('turn'), status: 'completed', items: [{ id: itemId('item'), type: 'assistantMessage', text: 'start' }] }] }
    const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
    const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
    const store = new AppStore('ws://localhost:0/')
    vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/cache-snapshot' ? { session: body, watermark, identity } : null) as never)
    const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
    handlers.onEvent(runtime, { type: 'session/started', session: body })
    expect(await store.verifyTranscriptCache(runtime, id)).toBe(true)
    if (kind === 'gap' || kind === 'missing' || kind === 'epoch' || kind === 'generation' || kind === 'regression') {
      const fence = kind === 'missing' ? undefined : { ...watermark, sequence: kind === 'gap' ? 3 : 2,
        revision: kind === 'regression' ? 0 : 2, epoch: kind === 'epoch' ? 'other' : watermark.epoch,
        generation: kind === 'generation' ? 'other' : watermark.generation }
      handlers.onEvent(runtime, { type: 'session/title', sessionId: id, title: 'Updated' }, fence)
    } else if (kind === 'reconnect') handlers.onStatus('reconnecting')
    else handlers.onNotification({ method: 'session/cache-invalidated', params: { runtime, sessionId: id, watermark: { ...watermark, sequence: 2, revision: 2 } } })
    expect(store.transcriptCacheVerified(runtime, id)).toBe(false)
    expect(store.getSnapshot().sessions.get(key)?.turns).toEqual(body.turns)
  },
)

it('a later snapshot alone cannot erase an unresolved event gap', async () => {
  const runtime = runtimeId('example'), id = sessionId('one')
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
  let latest = body, stamp = watermark
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async () => ({ session: latest, watermark: stamp, identity })) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: body })
  expect(await store.verifyTranscriptCache(runtime, id)).toBe(true)
  handlers.onEvent(runtime, { type: 'session/title', sessionId: id, title: 'Updated' }, { ...watermark, sequence: 3, revision: 3 })
  latest = { ...body, title: 'Updated' }; stamp = { ...watermark, sequence: 3, revision: 3 }
  expect(await store.verifyTranscriptCache(runtime, id)).toBe(false)
})

it.each(['null', 'error'] as const)('keeps an unseen delta protected through a %s snapshot until a covering snapshot arrives', async (failure) => {
  const runtime = runtimeId('example'), id = sessionId('one'), key = sessionKey(runtime, id)
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] }
  const recovered: Session = { ...body, turns: [{ id: turnId('turn'), status: 'completed', items: [{ id: itemId('item'), type: 'assistantMessage', text: 'Synthetic new text' }] }] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const digest = (session: Session) => fixtureHash(canonicalTranscriptBody(session.turns).canonical)
  let calls = 0
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => {
    if (method !== 'session/cache-snapshot') return null
    calls++
    if (calls === 1) return { session: body, watermark, identity: digest(body) }
    if (calls === 2) { if (failure === 'error') throw new Error('Synthetic unavailable snapshot'); return null }
    return { session: recovered, watermark: { ...watermark, sequence: 4, revision: 4 }, identity: digest(recovered) }
  }) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: body })
  expect(await store.verifyTranscriptCache(runtime, id)).toBe(true)
  handlers.onEvent(runtime, { type: 'item/delta', sessionId: id, turnId: turnId('turn'), itemId: itemId('item'), delta: { kind: 'assistantText', text: 'Synthetic new text' } }, { ...watermark, sequence: 3, revision: 3 })
  await vi.waitFor(() => expect(calls).toBe(2))
  expect(store.getSnapshot().sessions.get(key)?.turns).toEqual([])
  expect(store.transcriptCacheVerified(runtime, id)).toBe(false)
  handlers.onEvent(runtime, { type: 'session/status', sessionId: id, status: { type: 'idle' } }, { ...watermark, sequence: 4, revision: 4 })
  await vi.waitFor(() => expect(store.getSnapshot().sessions.get(key)?.turns).toEqual(recovered.turns))
  expect(store.getSnapshot().sessions.get(key)?.turns[0]?.items).toHaveLength(1)
})

it('does not adopt a gap snapshot overtaken by another event while its response is pending', async () => {
  const runtime = runtimeId('example'), id = sessionId('one'), key = sessionKey(runtime, id)
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] }
  const complete: Session = { ...body, turns: [{ id: turnId('turn'), status: 'completed', items: [{ id: itemId('item'), type: 'assistantMessage', text: 'Synthetic first and second' }] }] }
  const old: Session = { ...body, turns: [{ id: turnId('turn'), status: 'completed', items: [{ id: itemId('item'), type: 'assistantMessage', text: 'Synthetic first' }] }] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const response = (session: Session, sequence: number) => ({ session, watermark: { ...watermark, sequence, revision: sequence }, identity: fixtureHash(canonicalTranscriptBody(session.turns).canonical) })
  let release!: (value: unknown) => void
  const held = new Promise(resolve => { release = resolve })
  let calls = 0
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => {
    if (method !== 'session/cache-snapshot') return null
    calls++
    return calls === 1 ? response(body, 1) : calls === 2 ? held : response(complete, 4)
  }) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: body })
  expect(await store.verifyTranscriptCache(runtime, id)).toBe(true)
  const emit = (text: string, sequence: number) => handlers.onEvent(runtime, { type: 'item/delta', sessionId: id, turnId: turnId('turn'), itemId: itemId('item'), delta: { kind: 'assistantText', text } }, { ...watermark, sequence, revision: sequence })
  emit('Synthetic first', 3)
  await vi.waitFor(() => expect(calls).toBe(2))
  emit(' and second', 4)
  release(response(old, 3))
  await vi.waitFor(() => expect(store.getSnapshot().sessions.get(key)?.turns).toEqual(complete.turns))
  expect(calls).toBe(3)
})

it('keeps the managed cursor when a contiguous event makes the session active before a later gap', async () => {
  const runtime = runtimeId('example'), id = sessionId('one'), key = sessionKey(runtime, id)
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] }
  const active: Session = { ...body, status: { type: 'active' } }
  const recovered: Session = { ...active, turns: [{ id: turnId('turn'), status: 'inProgress', items: [{ id: itemId('item'), type: 'assistantMessage', text: 'Synthetic active text' }] }] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const digest = (session: Session) => fixtureHash(canonicalTranscriptBody(session.turns).canonical)
  let calls = 0
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => {
    if (method !== 'session/cache-snapshot') return null
    calls++
    return calls === 1 ? { session: body, watermark, identity: digest(body) } : { session: recovered, watermark: { ...watermark, sequence: 4, revision: 4 }, identity: digest(recovered) }
  }) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: body })
  expect(await store.verifyTranscriptCache(runtime, id)).toBe(true)
  handlers.onEvent(runtime, { type: 'session/status', sessionId: id, status: { type: 'active' } }, { ...watermark, sequence: 2, revision: 2 })
  handlers.onEvent(runtime, { type: 'item/delta', sessionId: id, turnId: turnId('turn'), itemId: itemId('item'), delta: { kind: 'assistantText', text: 'Synthetic active text' } }, { ...watermark, sequence: 4, revision: 4 })
  await vi.waitFor(() => expect(store.getSnapshot().sessions.get(key)?.turns).toEqual(recovered.turns))
})

it.each(['old', 'wrong-key', 'wrong-identity'] as const)('keeps unseen data protected when the recovery snapshot has %s', async (failure) => {
  const runtime = runtimeId('example'), id = sessionId('one'), key = sessionKey(runtime, id)
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] }
  const recovered: Session = { ...body, turns: [{ id: turnId('turn'), status: 'completed', items: [{ id: itemId('item'), type: 'assistantMessage', text: 'Synthetic pending text' }] }] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const digest = (session: Session) => fixtureHash(canonicalTranscriptBody(session.turns).canonical)
  let calls = 0
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => {
    if (method !== 'session/cache-snapshot') return null
    if (++calls === 1) return { session: body, watermark, identity: digest(body) }
    return { session: failure === 'wrong-key' ? { ...recovered, id: sessionId('other') } : recovered,
      watermark: { ...watermark, sequence: failure === 'old' ? 2 : 3, revision: failure === 'old' ? 2 : 3 },
      identity: failure === 'wrong-identity' ? '0'.repeat(64) : digest(recovered) }
  }) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: body })
  expect(await store.verifyTranscriptCache(runtime, id)).toBe(true)
  handlers.onEvent(runtime, { type: 'item/delta', sessionId: id, turnId: turnId('turn'), itemId: itemId('item'), delta: { kind: 'assistantText', text: 'Synthetic pending text' } }, { ...watermark, sequence: 3, revision: 3 })
  await vi.waitFor(() => expect(calls).toBe(2))
  await Promise.resolve()
  expect(store.getSnapshot().sessions.get(key)?.turns).toEqual([])
  expect(store.transcriptCacheVerified(runtime, id)).toBe(false)
})

it('does not fold a duplicate or conflicting pending cursor twice after a gap', async () => {
  const runtime = runtimeId('example'), id = sessionId('one'), key = sessionKey(runtime, id)
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true,
    turns: [{ id: turnId('turn'), status: 'completed', items: [{ id: itemId('item'), type: 'assistantMessage', text: 'base' }] }] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async () => ({ session: body, watermark, identity })) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: body })
  expect(await store.verifyTranscriptCache(runtime, id)).toBe(true)
  const fence = { ...watermark, sequence: 3, revision: 3 }
  const event = { type: 'item/delta' as const, sessionId: id, turnId: turnId('turn'), itemId: itemId('item'), delta: { kind: 'assistantText' as const, text: ' one' } }
  handlers.onEvent(runtime, event, fence)
  handlers.onEvent(runtime, event, fence)
  handlers.onEvent(runtime, { ...event, delta: { kind: 'assistantText', text: ' conflict' } }, fence)
  expect(store.getSnapshot().sessions.get(key)?.turns[0]?.items[0]).toMatchObject({ text: 'base one' })
  expect(store.transcriptCacheVerified(runtime, id)).toBe(false)
})

it('keeps the held transcript visible when sync replaces a session with unresolved pending data', async () => {
  const runtime = runtimeId('example'), id = sessionId('one'), key = sessionKey(runtime, id)
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true,
    turns: [{ id: turnId('turn'), status: 'completed', items: [{ id: itemId('item'), type: 'assistantMessage', text: 'Synthetic held text' }] }] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async () => ({ session: body, watermark, identity })) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: body })
  expect(await store.verifyTranscriptCache(runtime, id)).toBe(true)
  handlers.onEvent(runtime, { type: 'item/delta', sessionId: id, turnId: turnId('turn'), itemId: itemId('item'), delta: { kind: 'assistantText', text: ' plus pending' } }, { ...watermark, sequence: 3, revision: 3 })
  handlers.onNotification({ method: 'sync', params: { sessions: [{ ...body, turns: [] }], runtimes: [] } } as never)
  expect(store.getSnapshot().sessions.get(key)?.turns[0]?.items[0]).toMatchObject({ text: 'Synthetic held text plus pending' })
  expect(store.transcriptCacheVerified(runtime, id)).toBe(false)
})

it('does not apply an old recovery response to a removed and recreated session', async () => {
  const runtime = runtimeId('example'), id = sessionId('one'), key = sessionKey(runtime, id)
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] }
  const old: Session = { ...body, turns: [{ id: turnId('turn'), status: 'completed', items: [{ id: itemId('item'), type: 'assistantMessage', text: 'Synthetic old owner' }] }] }
  const replacement: Session = { ...body }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const response = (session: Session, sequence: number) => ({ session, watermark: { ...watermark, sequence, revision: sequence }, identity: fixtureHash(canonicalTranscriptBody(session.turns).canonical) })
  let release!: (value: unknown) => void
  const held = new Promise(resolve => { release = resolve })
  let calls = 0
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async () => ++calls === 1 ? response(body, 1) : held) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: body })
  expect(await store.verifyTranscriptCache(runtime, id)).toBe(true)
  handlers.onEvent(runtime, { type: 'item/delta', sessionId: id, turnId: turnId('turn'), itemId: itemId('item'), delta: { kind: 'assistantText', text: 'Synthetic old owner' } }, { ...watermark, sequence: 3, revision: 3 })
  await vi.waitFor(() => expect(calls).toBe(2))
  handlers.onNotification({ method: 'session/removed', params: { runtime, sessionId: id, deleted: false } })
  handlers.onEvent(runtime, { type: 'session/started', session: replacement })
  release(response(old, 3))
  await Promise.resolve(); await Promise.resolve()
  expect(store.getSnapshot().sessions.get(key)?.id).toBe(id)
  expect(store.getSnapshot().sessions.get(key)?.turns).toEqual([])
})

it('does not adopt a recovery snapshot after a transcript owner enters and leaves while it is pending', async () => {
  const runtime = runtimeId('example'), id = sessionId('one'), key = sessionKey(runtime, id)
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] }
  const recovered: Session = { ...body, turns: [{ id: turnId('turn'), status: 'completed', items: [{ id: itemId('item'), type: 'assistantMessage', text: 'Synthetic pending' }] }] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const response = (session: Session, sequence: number) => ({ session, watermark: { ...watermark, sequence, revision: sequence }, identity: fixtureHash(canonicalTranscriptBody(session.turns).canonical) })
  let release!: (value: unknown) => void
  const held = new Promise(resolve => { release = resolve })
  let calls = 0
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async () => ++calls === 1 ? response(body, 1) : held) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: body })
  expect(await store.verifyTranscriptCache(runtime, id)).toBe(true)
  handlers.onEvent(runtime, { type: 'item/delta', sessionId: id, turnId: turnId('turn'), itemId: itemId('item'), delta: { kind: 'assistantText', text: 'Synthetic pending' } }, { ...watermark, sequence: 3, revision: 3 })
  await vi.waitFor(() => expect(calls).toBe(2))
  const leave = store.retainTranscript(runtime, id); leave()
  release(response(recovered, 3))
  await Promise.resolve(); await Promise.resolve()
  expect(store.getSnapshot().sessions.get(key)?.turns).toEqual([])
  expect(store.transcriptCacheVerified(runtime, id)).toBe(false)
})

it('explicitly unloads only after a closed receipt and restores the exact body by cache snapshot', async () => {
  const runtime = runtimeId('example'), id = sessionId('one'), key = sessionKey(runtime, id)
  const body: Session = { id, runtime, cwd: '/example', title: 'Synthetic title', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true,
    turns: [{ id: turnId('turn'), status: 'completed', items: [{ id: itemId('item'), type: 'assistantMessage', text: 'Synthetic saved text' }] }] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
  const store = new AppStore('ws://localhost:0/')
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/cache-snapshot' ? { session: body, watermark, identity } : method === 'session/prepare-eviction' ? { ...watermark, identity } : null) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: body })
  const cache = store as unknown as { unloadTranscript(r: typeof runtime, i: typeof id): Promise<boolean>; restoreTranscript(r: typeof runtime, i: typeof id): Promise<boolean> }
  expect(await cache.unloadTranscript(runtime, id)).toBe(true)
  expect(store.getSnapshot().sessions.get(key)).toMatchObject({ title: 'Synthetic title', itemsLoaded: false, turns: [] })
  expect(await cache.restoreTranscript(runtime, id)).toBe(true)
  expect(store.getSnapshot().sessions.get(key)?.turns).toEqual(body.turns)
  expect(request.mock.calls.some(([method]) => method === 'session/read' || method === 'session/resume')).toBe(false)
})

it('never unloads when the Host receipt has no sequence even if the session is idle', async () => {
  const runtime = runtimeId('example'), id = sessionId('one'), key = sessionKey(runtime, id)
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true,
    turns: [{ id: turnId('turn'), status: 'completed', items: [{ id: itemId('item'), type: 'assistantMessage', text: 'Synthetic saved text' }] }] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/cache-snapshot' ? { session: body, watermark, identity } : method === 'session/prepare-eviction' ? { epoch: watermark.epoch, generation: watermark.generation, revision: watermark.revision, identity } : null) as never)
  ;(store.transport as unknown as { handlers: TransportEvents }).handlers.onEvent(runtime, { type: 'session/started', session: body })
  const cache = store as unknown as { unloadTranscript(r: typeof runtime, i: typeof id): Promise<boolean> }
  expect(await cache.unloadTranscript(runtime, id)).toBe(false)
  expect(store.getSnapshot().sessions.get(key)?.turns).toEqual(body.turns)
})

it('does not resume an unloaded session when the host has no snapshot and a read lacks its messages', async () => {
  const runtime = runtimeId('example'), id = sessionId('one'), key = sessionKey(runtime, id)
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true,
    turns: [{ id: turnId('turn'), status: 'completed', items: [{ id: itemId('item'), type: 'assistantMessage', text: 'Synthetic saved text' }] }] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
  let snapshots = 0
  const store = new AppStore('ws://localhost:0/')
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/cache-snapshot' ? ++snapshots === 1 ? { session: body, watermark, identity } : null : method === 'session/prepare-eviction' ? { ...watermark, identity } : method === 'session/read' ? { ...body, turns: [] } : null) as never)
  ;(store.transport as unknown as { handlers: TransportEvents }).handlers.onEvent(runtime, { type: 'session/started', session: body })
  const cache = store as unknown as { unloadTranscript(r: typeof runtime, i: typeof id): Promise<boolean> }
  expect(await cache.unloadTranscript(runtime, id)).toBe(true)
  expect(await store.openSession(id, { runtime, reveal: false })).toBe(false)
  expect(request.mock.calls.some(([method]) => method === 'session/resume')).toBe(false)
  expect(store.getSnapshot().sessions.get(key)).toMatchObject({ itemsLoaded: false, turns: [] })
})

it('does not fold a late event into an unloaded body or adopt an overtaken restore response', async () => {
  const runtime = runtimeId('example'), id = sessionId('one'), key = sessionKey(runtime, id)
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true,
    turns: [{ id: turnId('turn'), status: 'completed', items: [{ id: itemId('item'), type: 'assistantMessage', text: 'Synthetic saved text' }] }] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
  let snapshots = 0, release!: (value: unknown) => void
  const held = new Promise(resolve => { release = resolve })
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/cache-snapshot' ? ++snapshots === 1 ? { session: body, watermark, identity } : held : method === 'session/prepare-eviction' ? { ...watermark, identity } : null) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: body })
  const cache = store as unknown as { unloadTranscript(r: typeof runtime, i: typeof id): Promise<boolean>; restoreTranscript(r: typeof runtime, i: typeof id): Promise<boolean> }
  expect(await cache.unloadTranscript(runtime, id)).toBe(true)
  const restoring = cache.restoreTranscript(runtime, id)
  handlers.onEvent(runtime, { type: 'item/delta', sessionId: id, turnId: turnId('turn'), itemId: itemId('item'), delta: { kind: 'assistantText', text: ' and late text' } }, { ...watermark, revision: 2, sequence: 2 })
  release({ session: body, watermark, identity })
  expect(await restoring).toBe(false)
  expect(store.getSnapshot().sessions.get(key)).toMatchObject({ itemsLoaded: false, turns: [] })
})

it('restores a released body from a newer covering snapshot after a sequenced assistant event', async () => {
  const runtime = runtimeId('example'), id = sessionId('one'), key = sessionKey(runtime, id)
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true,
    turns: [{ id: turnId('turn'), status: 'completed', items: [{ id: itemId('item'), type: 'assistantMessage', text: 'Synthetic saved text' }] }] }
  const newer: Session = { ...body, updatedAt: 2, status: { type: 'active' }, turns: [{ ...body.turns[0]!, items: [{ id: itemId('item'), type: 'assistantMessage', text: 'Synthetic saved text and late text' }] }] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const digest = (session: Session) => fixtureHash(canonicalTranscriptBody(session.turns).canonical)
  let snapshots = 0
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/cache-snapshot' ? ++snapshots === 1 ? { session: body, watermark, identity: digest(body) } : { session: newer, watermark: { ...watermark, revision: 2, sequence: 2 }, identity: digest(newer) } : method === 'session/prepare-eviction' ? { ...watermark, identity: digest(body) } : null) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: body })
  const cache = store as unknown as { unloadTranscript(r: typeof runtime, i: typeof id): Promise<boolean> }
  expect(await cache.unloadTranscript(runtime, id)).toBe(true)
  handlers.onEvent(runtime, { type: 'item/delta', sessionId: id, turnId: turnId('turn'), itemId: itemId('item'), delta: { kind: 'assistantText', text: ' and late text' } }, { ...watermark, revision: 2, sequence: 2 })
  await vi.waitFor(() => expect(store.getSnapshot().sessions.get(key)?.turns).toEqual(newer.turns))
  expect(store.getSnapshot().sessions.get(key)).toMatchObject({ updatedAt: 2, status: { type: 'active' } })
  expect(snapshots).toBe(2)
})

it.each(['null', 'old', 'wrong-identity', 'missing-delta'] as const)('keeps a released body protected when a late-event snapshot is %s', async (failure) => {
  const runtime = runtimeId('example'), id = sessionId('one'), key = sessionKey(runtime, id)
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true,
    turns: [{ id: turnId('turn'), status: 'completed', items: [{ id: itemId('item'), type: 'assistantMessage', text: 'Synthetic saved text' }] }] }
  const newer: Session = { ...body, turns: [{ ...body.turns[0]!, items: [{ id: itemId('item'), type: 'assistantMessage', text: 'Synthetic saved text and late text' }] }] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const digest = (session: Session) => fixtureHash(canonicalTranscriptBody(session.turns).canonical)
  let snapshots = 0
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => {
    if (method === 'session/prepare-eviction') return { ...watermark, identity: digest(body) }
    if (method !== 'session/cache-snapshot') return null
    if (++snapshots === 1) return { session: body, watermark, identity: digest(body) }
    if (failure === 'null') return null
    const session = failure === 'missing-delta' ? body : newer
    return { session, watermark: { ...watermark, sequence: failure === 'old' ? 1 : 2, revision: failure === 'old' ? 1 : 2 }, identity: failure === 'wrong-identity' ? '0'.repeat(64) : digest(session) }
  }) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: body })
  const cache = store as unknown as { unloadTranscript(r: typeof runtime, i: typeof id): Promise<boolean> }
  expect(await cache.unloadTranscript(runtime, id)).toBe(true)
  handlers.onEvent(runtime, { type: 'item/delta', sessionId: id, turnId: turnId('turn'), itemId: itemId('item'), delta: { kind: 'assistantText', text: ' and late text' } }, { ...watermark, revision: 2, sequence: 2 })
  await vi.waitFor(() => expect(snapshots).toBe(2))
  await Promise.resolve()
  expect(store.getSnapshot().sessions.get(key)).toMatchObject({ itemsLoaded: false, turns: [] })
  expect(store.transcriptCacheVerified(runtime, id)).toBe(false)
})

it.each(['missing-fence', 'conflict', 'reconnect'] as const)('keeps an unloaded body protected after %s', async (kind) => {
  const runtime = runtimeId('example'), id = sessionId('one'), key = sessionKey(runtime, id)
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true,
    turns: [{ id: turnId('turn'), status: 'completed', items: [{ id: itemId('item'), type: 'assistantMessage', text: 'Synthetic saved' }] }] }
  const newer: Session = { ...body, turns: [{ ...body.turns[0]!, items: [{ id: itemId('item'), type: 'assistantMessage', text: 'Synthetic saved late' }] }] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const digest = (session: Session) => fixtureHash(canonicalTranscriptBody(session.turns).canonical)
  let snapshots = 0, release!: (value: unknown) => void
  const held = new Promise(resolve => { release = resolve })
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/cache-snapshot' ? ++snapshots === 1 ? { session: body, watermark, identity: digest(body) } : held : method === 'session/prepare-eviction' ? { ...watermark, identity: digest(body) } : null) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: body })
  const cache = store as unknown as { unloadTranscript(r: typeof runtime, i: typeof id): Promise<boolean> }
  expect(await cache.unloadTranscript(runtime, id)).toBe(true)
  const event = { type: 'item/delta' as const, sessionId: id, turnId: turnId('turn'), itemId: itemId('item'), delta: { kind: 'assistantText' as const, text: ' late' } }
  const fence = { ...watermark, sequence: 2, revision: 2 }
  handlers.onEvent(runtime, event, kind === 'missing-fence' ? undefined : fence)
  if (kind === 'conflict') handlers.onEvent(runtime, { ...event, delta: { kind: 'assistantText', text: ' conflict' } }, fence)
  if (kind === 'reconnect') handlers.onStatus('reconnecting')
  release({ session: newer, watermark: fence, identity: digest(newer) })
  await Promise.resolve(); await Promise.resolve()
  expect(store.getSnapshot().sessions.get(key)).toMatchObject({ itemsLoaded: false, turns: [] })
  expect(store.transcriptCacheVerified(runtime, id)).toBe(false)
})

it('runs default pressure after a real pane close and unloads the oldest confirmed closed body', async () => {
  const runtime = runtimeId('example'), watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const body = (id: ReturnType<typeof sessionId>): Session => ({ id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] })
  const identity = fixtureHash(canonicalTranscriptBody([]).canonical)
  const store = new AppStore('ws://localhost:0/')
  let closed = false
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: string, params: { sessionId: ReturnType<typeof sessionId> }) => {
    if (method === 'session/read' || method === 'session/resume') return body(params.sessionId)
    if (method === 'session/cache-snapshot') return { session: store.getSnapshot().sessions.get(sessionKey(runtime, params.sessionId)), watermark, identity }
    if (method === 'session/close') { closed = true; return null }
    if (method === 'session/prepare-eviction') return params.sessionId === sessionId('pressure-128') && !closed ? null : { ...watermark, identity }
    return null
  }) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  for (let i = 0; i < 129; i++) handlers.onEvent(runtime, { type: 'session/started', session: body(sessionId(`pressure-${i}`)) })
  const opened = sessionId('pressure-128')
  expect(await store.openSession(opened, { runtime })).toBe(true)
  expect(store.transcriptCacheStats().enabled).toBe(true)
  store.closePane(store.getSnapshot().layout.focused)
  await vi.waitFor(() => expect(store.transcriptCacheStats()).toMatchObject({ loadedFullBodies: 32, releasedBodies: 97, pressureRunning: false }), { timeout: 3000 })
  expect(request.mock.calls.some(([method]) => method === 'session/close')).toBe(true)
  expect(store.getSnapshot().sessions.get(sessionKey(runtime, sessionId('pressure-0')))?.itemsLoaded).toBe(false)
  expect(request.mock.calls.filter(([method, params]) => method === 'session/cache-snapshot' && params && 'sessionId' in params && params.sessionId === sessionId('pressure-0')).length).toBeGreaterThanOrEqual(2)
  expect(request.mock.calls.filter(([method, params]) => method === 'session/prepare-eviction' && params && 'sessionId' in params && params.sessionId === sessionId('pressure-0')).length).toBeGreaterThanOrEqual(2)
})

it('restores an unloaded session before a queued person operation', async () => {
  const runtime = runtimeId('example'), id = sessionId('one'), key = sessionKey(runtime, id)
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true,
    turns: [{ id: turnId('turn'), status: 'completed', items: [{ id: itemId('item'), type: 'assistantMessage', text: 'Synthetic saved' }] }] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
  const store = new AppStore('ws://localhost:0/')
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/cache-snapshot' ? { session: body, watermark, identity } : method === 'session/prepare-eviction' ? { ...watermark, identity } : null) as never)
  ;(store.transport as unknown as { handlers: TransportEvents }).handlers.onEvent(runtime, { type: 'session/started', session: body })
  expect(await store.unloadTranscript(runtime, id)).toBe(true)
  await store.send([{ type: 'text', text: 'Synthetic question' }], key)
  expect(store.getSnapshot().sessions.get(key)?.turns).toEqual(body.turns)
  expect(request.mock.calls.findIndex(([method]) => method === 'turn/send')).toBeGreaterThan(request.mock.calls.map(([method]) => method).lastIndexOf('session/cache-snapshot'))
})

it('restores a released conversation exposed through the workbench without a direct openSession call', async () => {
  const runtime = runtimeId('example'), id = sessionId('one'), key = sessionKey(runtime, id)
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true,
    turns: [{ id: turnId('turn'), status: 'completed', items: [{ id: itemId('item'), type: 'assistantMessage', text: 'Synthetic saved' }] }] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
  const store = new AppStore('ws://localhost:0/')
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/cache-snapshot' ? { session: body, watermark, identity } : method === 'session/prepare-eviction' ? { ...watermark, identity } : null) as never)
  ;(store.transport as unknown as { handlers: TransportEvents }).handlers.onEvent(runtime, { type: 'session/started', session: body })
  expect(await store.unloadTranscript(runtime, id)).toBe(true)
  expect(store.selectWork({ kind: 'conversation', session: key })).toBe(true)
  expect(store.getSnapshot().activeSessionKey).toBe(key)
  await vi.waitFor(() => expect(store.getSnapshot().sessions.get(key)?.turns).toEqual(body.turns))
  expect(request.mock.calls.some(([method]) => method === 'session/read' || method === 'session/resume')).toBe(false)
})

it('opens a released conversation without competing visibility and read restorations', async () => {
  const runtime = runtimeId('example'), id = sessionId('one'), key = sessionKey(runtime, id)
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true,
    turns: [{ id: turnId('turn'), status: 'completed', items: [{ id: itemId('item'), type: 'assistantMessage', text: 'Synthetic saved' }] }] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
  const store = new AppStore('ws://localhost:0/')
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/cache-snapshot' ? { session: body, watermark, identity } : method === 'session/prepare-eviction' ? { ...watermark, identity } : method === 'session/read' || method === 'session/resume' ? body : null) as never)
  ;(store.transport as unknown as { handlers: TransportEvents }).handlers.onEvent(runtime, { type: 'session/started', session: body })
  expect(await store.unloadTranscript(runtime, id)).toBe(true)
  expect(await store.openSession(id, { runtime })).toBe(true)
  expect(store.getSnapshot().sessions.get(key)?.turns).toEqual(body.turns)
  expect(request.mock.calls.filter(([method]) => method === 'session/cache-snapshot')).toHaveLength(2)
})

it('exposes only scalar body counts while leaving eligibility and bytes unknown', async () => {
  const runtime = runtimeId('example'), id = sessionId('one')
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true,
    turns: [{ id: turnId('turn'), status: 'completed', items: [{ id: itemId('item'), type: 'assistantMessage', text: 'Synthetic saved' }] }] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/cache-snapshot' ? { session: body, watermark, identity } : method === 'session/prepare-eviction' ? { ...watermark, identity } : null) as never)
  await store.disableTranscriptCache()
  ;(store.transport as unknown as { handlers: TransportEvents }).handlers.onEvent(runtime, { type: 'session/started', session: body })
  expect(store.transcriptCacheStats()).toEqual({ loadedFullBodies: 1, releasedBodies: 0, trackedRecoveryRecords: 0, enabled: false, pressureRunning: false, pressureDirty: false, eligibleBodies: null, eligibleBytes: null })
  expect(await store.unloadTranscript(runtime, id)).toBe(true)
  expect(store.transcriptCacheStats()).toEqual({ loadedFullBodies: 0, releasedBodies: 1, trackedRecoveryRecords: 0, enabled: false, pressureRunning: false, pressureDirty: false, eligibleBodies: null, eligibleBytes: null })
})

it('restores an unchanged released body with a fresh exact snapshot after reconnect', async () => {
  const runtime = runtimeId('example'), id = sessionId('one'), key = sessionKey(runtime, id)
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true,
    turns: [{ id: turnId('turn'), status: 'completed', items: [{ id: itemId('item'), type: 'assistantMessage', text: 'Synthetic saved' }] }] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
  const store = new AppStore('ws://localhost:0/')
  let snapshotWatermark = watermark
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/cache-snapshot' ? { session: body, watermark: snapshotWatermark, identity } : method === 'session/prepare-eviction' ? { ...watermark, identity } : null) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: body })
  expect(await store.unloadTranscript(runtime, id)).toBe(true)
  handlers.onStatus('reconnecting')
  handlers.onStatus('open')
  snapshotWatermark = { epoch: 'new-epoch', generation: 'new-generation', revision: 1, sequence: 1 }
  expect(await store.restoreTranscript(runtime, id)).toBe(true)
  expect(store.getSnapshot().sessions.get(key)?.turns).toEqual(body.turns)
})

it('rejects a pre-reconnect restore response before allowing a fresh retry', async () => {
  const runtime = runtimeId('example'), id = sessionId('one'), key = sessionKey(runtime, id)
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true,
    turns: [{ id: turnId('turn'), status: 'completed', items: [{ id: itemId('item'), type: 'assistantMessage', text: 'Synthetic saved' }] }] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
  let release!: (value: unknown) => void, calls = 0
  const held = new Promise(resolve => { release = resolve })
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => {
    if (method === 'session/prepare-eviction') return { ...watermark, identity }
    if (method !== 'session/cache-snapshot') return null
    return ++calls === 2 ? held : { session: body, watermark, identity }
  }) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: body })
  expect(await store.unloadTranscript(runtime, id)).toBe(true)
  const old = store.restoreTranscript(runtime, id)
  handlers.onStatus('reconnecting'); handlers.onStatus('open')
  release({ session: body, watermark, identity })
  expect(await old).toBe(false)
  expect(store.getSnapshot().sessions.get(key)?.itemsLoaded).toBe(false)
  expect(await store.restoreTranscript(runtime, id)).toBe(true)
  expect(store.getSnapshot().sessions.get(key)?.turns).toEqual(body.turns)
})

it('serially re-proves each candidate when pressure requires multiple unloads', async () => {
  const runtime = runtimeId('example'), watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const body = (id: ReturnType<typeof sessionId>): Session => ({ id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] })
  const identity = fixtureHash(canonicalTranscriptBody([]).canonical)
  const store = new AppStore('ws://localhost:0/')
  let inFlight = 0, maxInFlight = 0
  const receipts = new Map<string, number>()
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string, params: { sessionId: ReturnType<typeof sessionId> }) => {
    if (method === 'session/cache-snapshot') return { session: body(params.sessionId), watermark, identity }
    if (method === 'session/prepare-eviction') {
      inFlight++; maxInFlight = Math.max(maxInFlight, inFlight)
      receipts.set(params.sessionId, (receipts.get(params.sessionId) ?? 0) + 1)
      await Promise.resolve(); inFlight--
      return { ...watermark, identity }
    }
    return null
  }) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  for (let i = 0; i < 130; i++) handlers.onEvent(runtime, { type: 'session/started', session: body(sessionId(`multi-${i}`)) })
  await Promise.all([store.enableTranscriptCache(), store.enableTranscriptCache()])
  expect(store.transcriptCacheStats()).toMatchObject({ loadedFullBodies: 32, releasedBodies: 98, pressureRunning: false })
  expect(maxInFlight).toBe(1)
  expect(receipts.get('multi-0')).toBeGreaterThanOrEqual(2)
  expect(receipts.get('multi-1')).toBeGreaterThanOrEqual(2)
})

it('does not treat a failed close as evidence of an eligible body or spin on refusal', async () => {
  const runtime = runtimeId('example'), watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const body = (id: ReturnType<typeof sessionId>): Session => ({ id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] })
  const identity = fixtureHash(canonicalTranscriptBody([]).canonical)
  const store = new AppStore('ws://localhost:0/')
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: string, params: { sessionId: ReturnType<typeof sessionId> }) => {
    if (method === 'session/read' || method === 'session/resume') return body(params.sessionId)
    if (method === 'session/close') throw new Error('Synthetic close refusal')
    if (method === 'session/cache-snapshot') return { session: store.getSnapshot().sessions.get(sessionKey(runtime, params.sessionId)), watermark, identity }
    if (method === 'session/prepare-eviction') return params.sessionId === sessionId('refusal-128') ? null : { ...watermark, identity }
    return null
  }) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  for (let i = 0; i < 129; i++) handlers.onEvent(runtime, { type: 'session/started', session: body(sessionId(`refusal-${i}`)) })
  expect(await store.openSession(sessionId('refusal-128'), { runtime })).toBe(true)
  store.enableTranscriptCache(); store.closePane(store.getSnapshot().layout.focused)
  await vi.waitFor(() => expect(request.mock.calls.some(([method]) => method === 'session/prepare-eviction')).toBe(true))
  await vi.waitFor(() => expect(store.transcriptCacheStats().pressureRunning).toBe(false))
  expect(store.transcriptCacheStats().releasedBodies).toBe(0)
  expect(store.transcriptCacheStats().loadedFullBodies).toBe(129)
})

it.each([[undefined, false], [false, undefined]] as const)('accepts archive defaults on local %s and Host %s through unload and restore', async (localArchive, hostArchive) => {
  const runtime = runtimeId('example'), id = sessionId('one'), key = sessionKey(runtime, id)
  const base: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true,
    turns: [{ id: turnId('turn'), status: 'completed', items: [{ id: itemId('item'), type: 'assistantMessage', text: 'Synthetic saved' }] }] }
  const local = localArchive === undefined ? base : { ...base, archived: localArchive }
  const remote = hostArchive === undefined ? base : { ...base, archived: hostArchive }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const identity = fixtureHash(canonicalTranscriptBody(base.turns).canonical)
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/cache-snapshot' ? { session: remote, watermark, identity } : method === 'session/prepare-eviction' ? { ...watermark, identity } : null) as never)
  ;(store.transport as unknown as { handlers: TransportEvents }).handlers.onEvent(runtime, { type: 'session/started', session: local })
  expect(await store.unloadTranscript(runtime, id)).toBe(true)
  expect(await store.restoreTranscript(runtime, id)).toBe(true)
  expect(store.getSnapshot().sessions.get(key)?.turns).toEqual(base.turns)
})

/** One conversation of a window, its body held by a Host whose snapshot leaves the archive out, as the real one does, and a name the agent was not told. */
const archivable = (mark?: boolean) => {
  const runtime = runtimeId('example'), id = sessionId('one'), key = sessionKey(runtime, id)
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true,
    turns: [{ id: turnId('turn'), status: 'completed', items: [{ id: itemId('item'), type: 'assistantMessage', text: 'Synthetic saved text' }] }] }
  const host = { session: body, watermark: { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 } }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/cache-snapshot' ? { ...host, identity }
    : method === 'session/prepare-eviction' ? { ...host.watermark, identity } : method === 'session/index' ? { data: [], nextCursor: null } : null) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: mark === undefined ? body : { ...body, archived: mark } })
  const { turns: _turns, itemsLoaded: _loaded, ...row } = body
  return { store, handlers, runtime, id, key, body, row, host, held: () => store.getSnapshot().sessions.get(key),
    /** The index names a row it lists in full, and any other as removed. */
    said: (kind: 'a listed chat' | 'a Team member', archived: boolean) => handlers.onNotification({ method: 'session/indexChanged', params: kind === 'a listed chat'
      ? { upserted: [{ ...row, archived }], removed: [] } : { upserted: [], removed: [{ runtime, id, archived }] } } as never) }
}

it.each(['a listed chat', 'a Team member'] as const)('opens the messages of %s archived, or restored, after they were unloaded', async kind => {
  const { store, runtime, id, body, held, said } = archivable()
  for (const archived of [true, false]) {
    expect(await store.unloadTranscript(runtime, id)).toBe(true)
    said(kind, archived)
    expect(held()).toMatchObject({ archived, itemsLoaded: false })
    expect(await store.restoreTranscript(runtime, id)).toBe(true)
    expect(held()).toMatchObject({ archived, itemsLoaded: true, turns: body.turns })
  }
})

it('unloads the messages of an archived conversation and keeps it archived when they are put back', async () => {
  const { store, runtime, id, body, held } = archivable(true)
  expect(await store.unloadTranscript(runtime, id)).toBe(true)
  expect(held()).toMatchObject({ archived: true, itemsLoaded: false })
  expect(await store.restoreTranscript(runtime, id)).toBe(true)
  expect(held()).toMatchObject({ archived: true, itemsLoaded: true, turns: body.turns })
})

it('an unloaded conversation archived elsewhere while the window was away is archived here, and still opens', async () => {
  const { store, handlers, runtime, id, body, held } = archivable(false)
  expect(await store.unloadTranscript(runtime, id)).toBe(true)
  handlers.onStatus('reconnecting')
  handlers.onStatus('open')
  handlers.onNotification({ method: 'sync', params: { runtimes: [], sessions: [{ ...body, turns: [], itemsLoaded: false, archived: true }] } } as never)
  expect(held()).toMatchObject({ archived: true, itemsLoaded: false })
  expect(await store.restoreTranscript(runtime, id)).toBe(true)
  expect(held()).toMatchObject({ archived: true, turns: body.turns })
})

it.each(['the person', 'another window', 'the agent'] as const)('opens the messages of a chat renamed by %s after they were unloaded', async who => {
  const { store, handlers, runtime, id, key, body, row, held, host } = archivable()
  expect(await store.unloadTranscript(runtime, id)).toBe(true)
  if (who === 'the person') await store.renameSession('Renamed', key)
  handlers.onNotification({ method: 'session/indexChanged', params: { upserted: [{ ...row, title: 'Renamed' }], removed: [] } } as never)
  if (who === 'the agent') {
    // It keeps its own names: the list says it first, and the host's copy of the body has it too.
    host.session = { ...body, title: 'Renamed' }
    host.watermark = { ...host.watermark, revision: 2, sequence: 2 }
    handlers.onEvent(runtime, { type: 'session/title', sessionId: id, title: 'Renamed' }, host.watermark)
  }
  expect(await store.restoreTranscript(runtime, id)).toBe(true)
  expect(held()).toMatchObject({ title: 'Renamed', itemsLoaded: true, turns: body.turns })
  // And again: the host's copy may never learn the name.
  expect(await store.unloadTranscript(runtime, id)).toBe(true)
  expect(await store.restoreTranscript(runtime, id)).toBe(true)
  expect(held()).toMatchObject({ title: 'Renamed', itemsLoaded: true, turns: body.turns })
})

it('keeps the name a person gave when the conversation is announced again while its messages are unloaded', async () => {
  const { store, handlers, runtime, id, body, row, held, host } = archivable()
  expect(await store.unloadTranscript(runtime, id)).toBe(true)
  handlers.onNotification({ method: 'session/indexChanged', params: { upserted: [{ ...row, title: 'Renamed', quietSince: 5 }], removed: [] } } as never)
  host.watermark = { ...host.watermark, revision: 2, sequence: 2 }
  handlers.onEvent(runtime, { type: 'session/started', session: { ...body, title: 'Renamed', quietSince: 5 } }, host.watermark)
  await vi.waitFor(() => expect(held()).toMatchObject({ title: 'Renamed', quietSince: 5, itemsLoaded: true, turns: body.turns }))
})

it('opens the messages of a chat that went quiet, or stopped being quiet, after they were unloaded', async () => {
  const { store, handlers, runtime, id, body, held } = archivable()
  for (const quietSince of [5, null]) {
    expect(await store.unloadTranscript(runtime, id)).toBe(true)
    handlers.onNotification({ method: 'session/quietChanged', params: { runtime, sessionId: id, quietSince } } as never)
    expect(await store.restoreTranscript(runtime, id)).toBe(true)
    expect(held()).toMatchObject({ itemsLoaded: true, turns: body.turns })
    expect(held()?.quietSince).toBe(quietSince ?? undefined)
  }
})

it('an unloaded chat renamed, and no longer quiet, while the window was away says so here and still opens', async () => {
  const { store, handlers, runtime, id, body, held } = archivable()
  handlers.onNotification({ method: 'session/quietChanged', params: { runtime, sessionId: id, quietSince: 5 } } as never)
  expect(await store.unloadTranscript(runtime, id)).toBe(true)
  handlers.onStatus('reconnecting')
  handlers.onStatus('open')
  handlers.onNotification({ method: 'sync', params: { runtimes: [], sessions: [{ ...body, title: 'Renamed', turns: [], itemsLoaded: false }] } } as never)
  expect(held()).toMatchObject({ title: 'Renamed', itemsLoaded: false })
  expect(held()?.quietSince).toBeUndefined()
  expect(await store.restoreTranscript(runtime, id)).toBe(true)
  expect(held()).toMatchObject({ title: 'Renamed', itemsLoaded: true, turns: body.turns })
})

it.each(['pin', 'preview', 'folder', 'settings', 'usage'] as const)('opens the messages of a chat whose %s changed after they were unloaded', async field => {
  const { store, handlers, runtime, id, key, body, row, held, host } = archivable()
  expect(await store.unloadTranscript(runtime, id)).toBe(true)
  if (field === 'pin') store.toggleSessionPinned(key)
  else if (field === 'preview' || field === 'folder') {
    // The list's row has these too, but the held conversation does not take them from it.
    handlers.onNotification({ method: 'session/indexChanged', params: { upserted: [{ ...row, ...(field === 'preview' ? { preview: 'Synthetic opening' } : { cwd: '/moved', folderBinding: { path: '/moved' } }) }], removed: [] } } as never)
  } else {
    host.watermark = { ...host.watermark, revision: 2, sequence: 2 }
    const settings = { cwd: '/example', model: 'example-two' }, usage = { total: { totalTokens: 5 } }
    host.session = { ...body, ...(field === 'settings' ? { settings } : { usage }) } as Session
    handlers.onEvent(runtime, (field === 'settings' ? { type: 'session/settings', sessionId: id, settings } : { type: 'usage/updated', sessionId: id, usage }) as never, host.watermark)
  }
  expect(await store.restoreTranscript(runtime, id)).toBe(true)
  expect(held()).toMatchObject({ itemsLoaded: true, turns: body.turns })
})

it('unloads a body whose Host snapshot differs only in the archive', async () => {
  const runtime = runtimeId('example'), id = sessionId('one'), key = sessionKey(runtime, id)
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/cache-snapshot' ? { session: { ...body, archived: true }, watermark, identity } : method === 'session/prepare-eviction' ? { ...watermark, identity } : null) as never)
  ;(store.transport as unknown as { handlers: TransportEvents }).handlers.onEvent(runtime, { type: 'session/started', session: body })
  expect(await store.unloadTranscript(runtime, id)).toBe(true)
  expect(store.getSnapshot().sessions.get(key)?.itemsLoaded).toBe(false)
})

it('rejects an in-place local archive change while a Host snapshot is pending', async () => {
  const runtime = runtimeId('example'), id = sessionId('one'), key = sessionKey(runtime, id)
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
  let finish!: (value: unknown) => void
  const pending = new Promise(resolve => { finish = resolve })
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/cache-snapshot' ? pending : method === 'session/prepare-eviction' ? { ...watermark, identity } : null) as never)
  ;(store.transport as unknown as { handlers: TransportEvents }).handlers.onEvent(runtime, { type: 'session/started', session: body })
  const task = store.unloadTranscript(runtime, id)
  const held = store.getSnapshot().sessions.get(key)!
  ;(held as { archived?: boolean }).archived = false
  finish({ session: body, watermark, identity })
  expect(await task).toBe(false)
  expect(store.getSnapshot().sessions.get(key)?.itemsLoaded).toBe(true)
})

it('restores a released body announced again as not archived, which its snapshot leaves unsaid', async () => {
  const runtime = runtimeId('example'), id = sessionId('one'), key = sessionKey(runtime, id)
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true,
    turns: [{ id: turnId('turn'), status: 'completed', items: [{ id: itemId('item'), type: 'assistantMessage', text: 'Synthetic saved text' }] }] }
  let watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/cache-snapshot' ? { session: body, watermark, identity } : method === 'session/prepare-eviction' ? { ...watermark, identity } : null) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: body })
  expect(await store.unloadTranscript(runtime, id)).toBe(true)
  watermark = { ...watermark, revision: 2, sequence: 2 }
  handlers.onEvent(runtime, { type: 'session/started', session: { ...body, archived: false } }, watermark)
  await vi.waitFor(() => expect(store.getSnapshot().sessions.get(key)?.turns).toEqual(body.turns))
})

it('restores an unchanged body whose Host snapshot differs in the archive, and keeps the window’s mark', async () => {
  const runtime = runtimeId('example'), id = sessionId('one'), key = sessionKey(runtime, id)
  const body: Session = { id, runtime, cwd: '/example', archived: false, status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
  let reads = 0
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/cache-snapshot' ? { session: ++reads === 1 ? body : { ...body, archived: true }, watermark, identity } : method === 'session/prepare-eviction' ? { ...watermark, identity } : null) as never)
  ;(store.transport as unknown as { handlers: TransportEvents }).handlers.onEvent(runtime, { type: 'session/started', session: body })
  expect(await store.unloadTranscript(runtime, id)).toBe(true)
  expect(await store.restoreTranscript(runtime, id)).toBe(true)
  expect(store.getSnapshot().sessions.get(key)).toMatchObject({ archived: false, itemsLoaded: true })
})

it('starts the transcript pressure scheduler enabled by default', () => {
  const store = new AppStore('ws://localhost:0/')
  expect(store.transcriptCacheStats().enabled).toBe(true)
})

it('an explicitly disabled scheduler leaves 129 closed bodies loaded', async () => {
  const runtime = runtimeId('example'), watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const body = (id: ReturnType<typeof sessionId>): Session => ({ id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] })
  const identity = fixtureHash(canonicalTranscriptBody([]).canonical)
  const store = new AppStore('ws://localhost:0/')
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: string, params: { sessionId: ReturnType<typeof sessionId> }) => {
    if (method === 'session/read' || method === 'session/resume') return body(params.sessionId)
    if (method === 'session/cache-snapshot') return { session: body(params.sessionId), watermark, identity }
    if (method === 'session/prepare-eviction') return { ...watermark, identity }
    return null
  }) as never)
  await store.disableTranscriptCache()
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  for (let i = 0; i < 129; i++) handlers.onEvent(runtime, { type: 'session/started', session: body(sessionId(`disabled-${i}`)) })
  expect(await store.openSession(sessionId('disabled-128'), { runtime })).toBe(true)
  store.closePane(store.getSnapshot().layout.focused)
  await Promise.resolve(); await Promise.resolve(); await store.disableTranscriptCache()
  expect(store.transcriptCacheStats()).toMatchObject({ enabled: false, pressureRunning: false, releasedBodies: 0, loadedFullBodies: 129 })
  expect(request.mock.calls.some(([method]) => method === 'session/prepare-eviction')).toBe(false)
})

it('disable waits for a held receipt, starts no unload, and re-enable performs a serial pass', async () => {
  const runtime = runtimeId('example'), watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const body = (id: ReturnType<typeof sessionId>): Session => ({ id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] })
  const identity = fixtureHash(canonicalTranscriptBody([]).canonical)
  let release!: (value: unknown) => void, heldOnce = false, resolved = false, firstReceipts = 0
  const held = new Promise(resolve => { release = resolve })
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string, params: { sessionId: ReturnType<typeof sessionId> }) => {
    if (method === 'session/cache-snapshot') return { session: body(params.sessionId), watermark, identity }
    if (method === 'session/prepare-eviction') { if (params.sessionId === sessionId('held-0') && ++firstReceipts === 2) { heldOnce = true; return held }; return { ...watermark, identity } }
    return null
  }) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  for (let i = 0; i < 129; i++) handlers.onEvent(runtime, { type: 'session/started', session: body(sessionId(`held-${i}`)) })
  store.enableTranscriptCache()
  await vi.waitFor(() => expect(heldOnce).toBe(true))
  const disabling = store.disableTranscriptCache().then(() => { resolved = true })
  await Promise.resolve()
  expect(resolved).toBe(false)
  release({ ...watermark, identity })
  await disabling
  expect(store.transcriptCacheStats()).toMatchObject({ enabled: false, pressureRunning: false, releasedBodies: 0 })
  await store.enableTranscriptCache()
  expect(store.transcriptCacheStats()).toMatchObject({ loadedFullBodies: 32, releasedBodies: 97, pressureRunning: false })
})

it('serializes re-enable behind an older held disable drain', async () => {
  const runtime = runtimeId('example'), watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const body = (id: ReturnType<typeof sessionId>): Session => ({ id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] })
  const identity = fixtureHash(canonicalTranscriptBody([]).canonical)
  let release!: (value: unknown) => void, markFirst!: () => void, receipts = 0, pending = 0, maximum = 0
  const held = new Promise(resolve => { release = resolve })
  const firstReceipt = new Promise<void>(resolve => { markFirst = resolve })
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string, params: { sessionId: ReturnType<typeof sessionId> }) => {
    if (method === 'session/cache-snapshot') return { session: body(params.sessionId), watermark, identity }
    if (method === 'session/prepare-eviction') {
      pending++; maximum = Math.max(maximum, pending)
      try {
        if (++receipts === 1) {
          markFirst()
          return await held
        }
        return { ...watermark, identity }
      } finally { pending-- }
    }
    return null
  }) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  for (let i = 0; i < 129; i++) handlers.onEvent(runtime, { type: 'session/started', session: body(sessionId(`reenable-${i}`)) })
  await firstReceipt
  const disabling = store.disableTranscriptCache()
  store.enableTranscriptCache()
  await Promise.resolve()
  expect(pending).toBe(1)
  const drained = new Promise<void>(resolve => {
    const off = store.subscribe(() => {
      if (store.transcriptCacheStats().releasedBodies < 97) return
      off()
      resolve()
    })
  })
  release({ ...watermark, identity })
  await Promise.all([disabling, drained])
  expect(store.transcriptCacheStats()).toMatchObject({ loadedFullBodies: 32, releasedBodies: 97, pressureRunning: false })
  expect(maximum).toBe(1)
})

it.each(['reconnect', 'invalidation'] as const)('restores an unmodified released body from a newer same-Host snapshot after %s', async (cause) => {
  const runtime = runtimeId('example'), id = sessionId('one'), key = sessionKey(runtime, id)
  const body: Session = { id, runtime, cwd: '/example', title: 'Synthetic old', status: { type: 'idle' }, createdAt: 0, updatedAt: 1, itemsLoaded: true,
    turns: [{ id: turnId('old'), status: 'completed', items: [{ id: itemId('old-item'), type: 'assistantMessage', text: 'Synthetic old text' }] }] }
  const newer: Session = { ...body, title: 'Synthetic new', updatedAt: 2, turns: [...body.turns, { id: turnId('new'), status: 'completed', items: [{ id: itemId('new-item'), type: 'assistantMessage', text: 'Synthetic remote text' }] }] }
  const oldWatermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }, newWatermark = { ...oldWatermark, revision: 2, sequence: 2 }
  const digest = (session: Session) => fixtureHash(canonicalTranscriptBody(session.turns).canonical)
  let reads = 0
  const store = new AppStore('ws://localhost:0/')
  await store.disableTranscriptCache()
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/cache-snapshot' ? ++reads === 1 ? { session: body, watermark: oldWatermark, identity: digest(body) } : { session: newer, watermark: newWatermark, identity: digest(newer) } : method === 'session/prepare-eviction' ? { ...oldWatermark, identity: digest(body) } : null) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: body })
  expect(await store.unloadTranscript(runtime, id)).toBe(true)
  if (cause === 'reconnect') { handlers.onStatus('reconnecting'); handlers.onStatus('open') }
  else handlers.onNotification({ method: 'session/cache-invalidated', params: { runtime, sessionId: id, watermark: newWatermark } })
  expect(await store.restoreTranscript(runtime, id)).toBe(true)
  expect(store.getSnapshot().sessions.get(key)).toMatchObject({ title: 'Synthetic new', turns: newer.turns })
})

it.each([['cross-generation', true], ['stale-invalidation', true], ['missing-sequence', true], ['local-metadata', true], ['cross-generation-loss', false], ['pending-event', false]] as const)(
  'adopts an advanced released snapshot after %s only when nothing is lost: %s', async (cause, opened) => {
    const runtime = runtimeId('example'), id = sessionId('one'), key = sessionKey(runtime, id)
    const body: Session = { id, runtime, cwd: '/example', title: 'Synthetic original', status: { type: 'idle' }, createdAt: 0, updatedAt: 1, itemsLoaded: true,
      turns: [{ id: turnId('old'), status: 'completed', items: [{ id: itemId('item'), type: 'assistantMessage', text: 'Synthetic saved' }] }] }
    const newer: Session = { ...body, title: 'Synthetic remote', updatedAt: 2, turns: [...(cause === 'cross-generation-loss' ? [] : body.turns), { id: turnId('new'), status: 'completed', items: [] }] }
    const oldWatermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }, next = { ...oldWatermark, revision: 2, sequence: 2 }
    const digest = (session: Session) => fixtureHash(canonicalTranscriptBody(session.turns).canonical)
    let reads = 0, finish!: (value: unknown) => void
    const held = new Promise(resolve => { finish = resolve })
    const store = new AppStore('ws://localhost:0/')
    await store.disableTranscriptCache()
    vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/cache-snapshot' ? ++reads === 1 ? { session: body, watermark: oldWatermark, identity: digest(body) } : held : method === 'session/prepare-eviction' ? { ...oldWatermark, identity: digest(body) } : null) as never)
    const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
    handlers.onEvent(runtime, { type: 'session/started', session: body })
    expect(await store.unloadTranscript(runtime, id)).toBe(true)
    if (cause.startsWith('cross-generation')) { handlers.onStatus('reconnecting'); handlers.onStatus('open') }
    if (cause === 'stale-invalidation') handlers.onNotification({ method: 'session/cache-invalidated', params: { runtime, sessionId: id, watermark: oldWatermark } })
    if (cause === 'missing-sequence') handlers.onNotification({ method: 'session/cache-invalidated', params: { runtime, sessionId: id, watermark: { epoch: 'epoch', generation: 'generation', revision: 2 } } } as never)
    if (cause === 'pending-event') handlers.onEvent(runtime, { type: 'item/delta', sessionId: id, turnId: turnId('old'), itemId: itemId('item'), delta: { kind: 'assistantText', text: 'Synthetic unacknowledged' } }, undefined)
    const restoring = store.restoreTranscript(runtime, id, opened) // unasked, a copy that lost something stays away
    if (cause === 'local-metadata') (store.getSnapshot().sessions.get(key)! as { preview?: string | null }).preview = 'Synthetic local edit'
    finish({ session: newer, watermark: cause.startsWith('cross-generation') ? { ...next, generation: 'other' } : next, identity: digest(newer) })
    expect(await restoring).toBe(opened)
    expect(store.getSnapshot().sessions.get(key)?.itemsLoaded).toBe(opened)
    if (cause === 'local-metadata') expect(store.getSnapshot().sessions.get(key)?.preview).toBe('Synthetic local edit')
  },
)

it.each(['snapshot-before-invalidation', 'event-at-invalidation'] as const)('refuses a copy older than the last invalidation, and takes one that has what was heard: %s', async (cause) => {
  const runtime = runtimeId('example'), id = sessionId('one'), key = sessionKey(runtime, id)
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] }
  const newer: Session = { ...body, updatedAt: 1, turns: [{ id: turnId('new'), status: 'completed', items: [{ id: itemId('item'), type: 'assistantMessage', text: 'Synthetic remote' }] }] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }, next = { ...watermark, revision: 2, sequence: 2 }
  const digest = (session: Session) => fixtureHash(canonicalTranscriptBody(session.turns).canonical)
  let reads = 0
  const store = new AppStore('ws://localhost:0/')
  await store.disableTranscriptCache()
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/cache-snapshot' ? ++reads === 1 ? { session: body, watermark, identity: digest(body) } : { session: newer, watermark: cause === 'snapshot-before-invalidation' ? watermark : next, identity: digest(newer) } : method === 'session/prepare-eviction' ? { ...watermark, identity: digest(body) } : null) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: body })
  expect(await store.unloadTranscript(runtime, id)).toBe(true)
  handlers.onNotification({ method: 'session/cache-invalidated', params: { runtime, sessionId: id, watermark: next } })
  if (cause === 'event-at-invalidation') handlers.onEvent(runtime, { type: 'item/delta', sessionId: id, turnId: turnId('new'), itemId: itemId('item'), delta: { kind: 'assistantText', text: 'Synthetic remote' } }, next)
  expect(await store.restoreTranscript(runtime, id)).toBe(cause === 'event-at-invalidation')
  expect(store.getSnapshot().sessions.get(key)?.itemsLoaded).toBe(cause === 'event-at-invalidation')
})

it.each([false, true])('opens a released conversation while an empty composer draft is saved: write=%s', async writeDraft => {
  const runtime = runtimeId('example'), id = sessionId('draft-fence'), key = sessionKey(runtime, id)
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true,
    turns: [{ id: turnId('turn'), status: 'completed', items: [{ id: itemId('item'), type: 'assistantMessage', text: 'Synthetic saved' }] }] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
  let release!: (value: unknown) => void, reads = 0
  const blocked = new Promise(resolve => { release = resolve })
  const store = new AppStore('ws://localhost:0/')
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => {
    if (method === 'session/cache-snapshot') return ++reads === 1 ? { session: body, watermark, identity } : blocked
    if (method === 'session/prepare-eviction') return { ...watermark, identity }
    if (method === 'session/read' || method === 'session/resume') return body
    return null
  }) as never)
  ;(store.transport as unknown as { handlers: TransportEvents }).handlers.onEvent(runtime, { type: 'session/started', session: body })
  expect(await store.unloadTranscript(runtime, id)).toBe(true)
  const opening = store.openSession(id, { runtime })
  await vi.waitFor(() => expect(reads).toBe(2))
  expect(store.getSnapshot().activeSessionKey).toBe(key)
  if (writeDraft) store.drafts.setLive(key, { text: '', attachments: [] })
  release({ session: body, watermark, identity })
  expect(await opening).toBe(true)
  expect(store.getSnapshot().sessions.get(key)?.turns).toEqual(body.turns)
  expect(request.mock.calls.some(([method]) => method === 'session/read')).toBe(true)
})

it.each(['target-held', 'target-released', 'other-held', 'other-released'] as const)(
  'opens a released conversation while a %s owner changes', async variation => {
    const runtime = runtimeId('example'), id = sessionId('owner-fence'), key = sessionKey(runtime, id)
    const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true,
      turns: [{ id: turnId('turn'), status: 'completed', items: [{ id: itemId('item'), type: 'assistantMessage', text: 'Synthetic saved' }] }] }
    const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
    const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
    let finish!: (value: unknown) => void, reads = 0
    const blocked = new Promise(resolve => { finish = resolve })
    const store = new AppStore('ws://localhost:0/')
    const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => {
      if (method === 'session/cache-snapshot') return ++reads === 1 ? { session: body, watermark, identity } : blocked
      if (method === 'session/prepare-eviction') return { ...watermark, identity }
      if (method === 'session/read' || method === 'session/resume') return body
      return null
    }) as never)
    ;(store.transport as unknown as { handlers: TransportEvents }).handlers.onEvent(runtime, { type: 'session/started', session: body })
    expect(await store.unloadTranscript(runtime, id)).toBe(true)
    const opening = store.openSession(id, { runtime })
    await vi.waitFor(() => expect(reads).toBe(2))
    const release = store.retainTranscript(runtime, variation.startsWith('target') ? id : sessionId('another'))
    if (variation.endsWith('released')) { release(); release() } // A duplicate release is a no-op.
    finish({ session: body, watermark, identity })
    const opened = await opening
    release()
    expect(opened).toBe(true)
    expect(store.getSnapshot().sessions.get(key)?.turns).toEqual(body.turns)
    expect(request.mock.calls.some(([method]) => method === 'session/read')).toBe(true)
  },
)

it.each([['invalidation', false], ['gap', false], ['removal', false], ['connection', false], ['metadata', true], ['draft-aba', true]] as const)(
  'puts a copy back after %s only when it is still of this chat as it is: %s', async (cause, opened) => {
    const runtime = runtimeId('example'), id = sessionId('material-fence'), key = sessionKey(runtime, id)
    const body: Session = { id, runtime, cwd: '/example', title: 'Synthetic original', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true,
      turns: [{ id: turnId('turn'), status: 'completed', items: [{ id: itemId('item'), type: 'assistantMessage', text: 'Synthetic saved' }] }] }
    const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
    const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
    let finish!: (value: unknown) => void, reads = 0
    const blocked = new Promise(resolve => { finish = resolve })
    const store = new AppStore('ws://localhost:0/')
    await store.disableTranscriptCache()
    vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => {
      if (method === 'session/cache-snapshot') return ++reads === 1 ? { session: body, watermark, identity } : reads === 2 ? blocked : { session: body, watermark, identity }
      if (method === 'session/prepare-eviction') return { ...watermark, identity }
      return null
    }) as never)
    const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
    handlers.onEvent(runtime, { type: 'session/started', session: body })
    expect(await store.unloadTranscript(runtime, id)).toBe(true)
    const restoring = store.restoreTranscript(runtime, id)
    await vi.waitFor(() => expect(reads).toBe(2))
    const release = store.retainTranscript(runtime, id)
    if (cause === 'invalidation') handlers.onNotification({ method: 'session/cache-invalidated', params: { runtime, sessionId: id, watermark: { ...watermark, revision: 2, sequence: 2 } } })
    if (cause === 'gap') handlers.onEvent(runtime, { type: 'session/title', sessionId: id, title: 'Synthetic newer' }, { ...watermark, revision: 3, sequence: 3 })
    if (cause === 'removal') handlers.onNotification({ method: 'session/removed', params: { runtime, sessionId: id, deleted: true } })
    if (cause === 'connection') handlers.onStatus('reconnecting')
    if (cause === 'metadata') (store.getSnapshot().sessions.get(key)! as { preview?: string }).preview = 'Synthetic local edit'
    if (cause === 'draft-aba') { store.drafts.setLive(key, { text: 'Synthetic draft', attachments: [] }); store.drafts.setLive(key, { text: '', attachments: [] }) }
    release()
    finish({ session: body, watermark, identity })
    expect(await restoring).toBe(opened)
    expect(store.getSnapshot().sessions.get(key)?.itemsLoaded ?? false).toBe(opened)
    if (cause === 'metadata') expect(store.getSnapshot().sessions.get(key)?.preview).toBe('Synthetic local edit')
  },
)

it('keeps a captured event through an owner change and a stale in-flight restore', async () => {
  const runtime = runtimeId('example'), id = sessionId('captured-owner'), key = sessionKey(runtime, id)
  const body: Session = { id, runtime, cwd: '/example', title: 'Synthetic original', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true,
    turns: [{ id: turnId('turn'), status: 'completed', items: [{ id: itemId('item'), type: 'assistantMessage', text: 'Synthetic saved' }] }] }
  const newer = { ...body, title: 'Synthetic newer' }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }, next = { ...watermark, revision: 2, sequence: 2 }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
  let finish!: (value: unknown) => void, reads = 0
  const blocked = new Promise(resolve => { finish = resolve })
  const store = new AppStore('ws://localhost:0/')
  await store.disableTranscriptCache()
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => {
    if (method === 'session/cache-snapshot') return ++reads === 1 ? { session: body, watermark, identity } : reads === 2 ? blocked : { session: newer, watermark: next, identity }
    if (method === 'session/prepare-eviction') return { ...watermark, identity }
    return null
  }) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: body })
  expect(await store.unloadTranscript(runtime, id)).toBe(true)
  const restoring = store.restoreTranscript(runtime, id)
  await vi.waitFor(() => expect(reads).toBe(2))
  const release = store.retainTranscript(runtime, id)
  handlers.onEvent(runtime, { type: 'session/title', sessionId: id, title: newer.title! }, next)
  release()
  finish({ session: body, watermark, identity })
  expect(await restoring).toBe(true)
  expect(store.getSnapshot().sessions.get(key)).toMatchObject({ itemsLoaded: true, title: newer.title, turns: body.turns })
})

it('keeps captured streamed output through an owner change and a stale in-flight restore', async () => {
  const runtime = runtimeId('example'), id = sessionId('captured-output-owner'), key = sessionKey(runtime, id)
  const body: Session = { id, runtime, cwd: '/example', title: 'Synthetic original', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true,
    turns: [{ id: turnId('turn'), status: 'completed', items: [{ id: itemId('item'), type: 'assistantMessage', text: 'Synthetic saved' }] }] }
  const newer: Session = { ...body, turns: [{ ...body.turns[0]!, items: [{ id: itemId('item'), type: 'assistantMessage', text: 'Synthetic saved later' }] }] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }, next = { ...watermark, revision: 2, sequence: 2 }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical), nextIdentity = fixtureHash(canonicalTranscriptBody(newer.turns).canonical)
  let finish!: (value: unknown) => void, reads = 0
  const blocked = new Promise(resolve => { finish = resolve })
  const store = new AppStore('ws://localhost:0/')
  await store.disableTranscriptCache()
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => {
    if (method === 'session/cache-snapshot') return ++reads === 1 ? { session: body, watermark, identity } : reads === 2 ? blocked : { session: newer, watermark: next, identity: nextIdentity }
    if (method === 'session/prepare-eviction') return { ...watermark, identity }
    return null
  }) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: body })
  expect(await store.unloadTranscript(runtime, id)).toBe(true)
  const restoring = store.restoreTranscript(runtime, id)
  await vi.waitFor(() => expect(reads).toBe(2))
  const release = store.retainTranscript(runtime, id)
  handlers.onEvent(runtime, { type: 'item/delta', sessionId: id, turnId: turnId('turn'), itemId: itemId('item'), delta: { kind: 'assistantText', text: ' later' } }, next)
  release()
  finish({ session: body, watermark, identity })
  expect(await restoring).toBe(true)
  expect(store.getSnapshot().sessions.get(key)).toMatchObject({ itemsLoaded: true, turns: newer.turns })
})

it('defers same-session seat and task reads until the existing restore settles', async () => {
  const runtime = runtimeId('example'), id = sessionId('metadata-wait'), key = sessionKey(runtime, id)
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true,
    turns: [{ id: turnId('turn'), status: 'completed', items: [{ id: itemId('item'), type: 'assistantMessage', text: 'Synthetic saved' }] }] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical), seat = { id: 'synthetic-seat' }
  let finish!: (value: unknown) => void, snapshots = 0
  const blocked = new Promise(resolve => { finish = resolve })
  const store = new AppStore('ws://localhost:0/')
  await store.disableTranscriptCache()
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => {
    if (method === 'session/cache-snapshot') return ++snapshots === 1 ? { session: body, watermark, identity } : blocked
    if (method === 'session/prepare-eviction') return { ...watermark, identity }
    if (method === 'evidence/seat') return seat
    if (method === 'tasks/list') return []
    return null
  }) as never)
  ;(store.transport as unknown as { handlers: TransportEvents }).handlers.onEvent(runtime, { type: 'session/started', session: body })
  expect(await store.unloadTranscript(runtime, id)).toBe(true)
  const restoring = store.restoreTranscript(runtime, id)
  await vi.waitFor(() => expect(snapshots).toBe(2))
  const seatRead = store.seatRecord(runtime, id), taskRead = store.refreshTasks(key)
  await Promise.resolve()
  expect(request.mock.calls.some(([method]) => method === 'evidence/seat' || method === 'tasks/list')).toBe(false)
  finish({ session: body, watermark, identity })
  expect(await restoring).toBe(true)
  expect(await seatRead).toBe(seat)
  expect(await taskRead).toBe('loaded')
  expect(request.mock.calls.filter(([method]) => method === 'evidence/seat' || method === 'tasks/list').map(([method]) => method)).toEqual(['evidence/seat', 'tasks/list'])
  expect(request).toHaveBeenCalledWith('evidence/seat', { runtime, sessionId: id })
  expect(request).toHaveBeenCalledWith('tasks/list', { runtime, sessionId: id })
})

it.each(['loaded', 'released'] as const)('reads seat and tasks from a %s body without starting restoration', async state => {
  const runtime = runtimeId('example'), id = sessionId('metadata-no-wait'), key = sessionKey(runtime, id)
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }, identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
  const seat = { id: 'synthetic-seat' }, store = new AppStore('ws://localhost:0/')
  await store.disableTranscriptCache()
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => {
    if (method === 'session/cache-snapshot') return { session: body, watermark, identity }
    if (method === 'session/prepare-eviction') return { ...watermark, identity }
    if (method === 'evidence/seat') return seat
    if (method === 'tasks/list') return []
    return null
  }) as never)
  ;(store.transport as unknown as { handlers: TransportEvents }).handlers.onEvent(runtime, { type: 'session/started', session: body })
  if (state === 'released') expect(await store.unloadTranscript(runtime, id)).toBe(true)
  const priorSnapshots = request.mock.calls.filter(([method]) => method === 'session/cache-snapshot').length
  expect(await store.seatRecord(runtime, id)).toBe(seat)
  expect(await store.refreshTasks(key)).toBe('loaded')
  expect(request.mock.calls.filter(([method]) => method === 'session/cache-snapshot')).toHaveLength(priorSnapshots)
  expect(store.getSnapshot().sessions.get(key)?.itemsLoaded).toBe(state === 'loaded')
})

it('continues metadata reads after a refused restore without losing captured transcript activity', async () => {
  const runtime = runtimeId('example'), id = sessionId('metadata-refusal'), key = sessionKey(runtime, id)
  const body: Session = { id, runtime, cwd: '/example', title: 'Synthetic original', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true,
    turns: [{ id: turnId('turn'), status: 'completed', items: [{ id: itemId('item'), type: 'assistantMessage', text: 'Synthetic saved' }] }] }
  const newer = { ...body, title: 'Synthetic newer' }, watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }, next = { ...watermark, revision: 2, sequence: 2 }
  const identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical), seat = { id: 'synthetic-seat' }
  let firstFinish!: (value: unknown) => void, secondFinish!: (value: unknown) => void, snapshots = 0
  const first = new Promise(resolve => { firstFinish = resolve }), second = new Promise(resolve => { secondFinish = resolve })
  const store = new AppStore('ws://localhost:0/')
  await store.disableTranscriptCache()
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => {
    if (method === 'session/cache-snapshot') return ++snapshots === 1 ? { session: body, watermark, identity } : snapshots === 2 ? first : snapshots === 3 ? second : { session: newer, watermark: next, identity }
    if (method === 'session/prepare-eviction') return { ...watermark, identity }
    if (method === 'evidence/seat') return seat
    if (method === 'tasks/list') return []
    return null
  }) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onEvent(runtime, { type: 'session/started', session: body })
  expect(await store.unloadTranscript(runtime, id)).toBe(true)
  const restoring = store.restoreTranscript(runtime, id)
  await vi.waitFor(() => expect(snapshots).toBe(2))
  const seatRead = store.seatRecord(runtime, id), taskRead = store.refreshTasks(key)
  await Promise.resolve()
  expect(request.mock.calls.some(([method]) => method === 'evidence/seat' || method === 'tasks/list')).toBe(false)
  handlers.onEvent(runtime, { type: 'session/title', sessionId: id, title: newer.title! }, next)
  firstFinish({ session: body, watermark, identity }) // Taken before the name was told: asked for again.
  await vi.waitFor(() => expect(snapshots).toBe(3))
  secondFinish({ session: { ...newer, turns: [] }, watermark: next, identity: fixtureHash(canonicalTranscriptBody([]).canonical) })
  expect(await restoring).toBe(false)
  expect(await seatRead).toBe(seat)
  expect(await taskRead).toBe('loaded')
  expect(store.getSnapshot().sessions.get(key)?.itemsLoaded).toBe(false)
  expect(await store.restoreTranscript(runtime, id)).toBe(true)
  expect(store.getSnapshot().sessions.get(key)).toMatchObject({ itemsLoaded: true, title: newer.title, turns: body.turns })
})

it('preserves seat and task error behavior after waiting for a restore', async () => {
  const runtime = runtimeId('example'), id = sessionId('metadata-errors'), key = sessionKey(runtime, id)
  const body: Session = { id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] }
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }, identity = fixtureHash(canonicalTranscriptBody(body.turns).canonical)
  const error = new Error('Synthetic refusal')
  let finish!: (value: unknown) => void, snapshots = 0
  const blocked = new Promise(resolve => { finish = resolve })
  const store = new AppStore('ws://localhost:0/')
  await store.disableTranscriptCache()
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => {
    if (method === 'session/cache-snapshot') return ++snapshots === 1 ? { session: body, watermark, identity } : blocked
    if (method === 'session/prepare-eviction') return { ...watermark, identity }
    if (method === 'evidence/seat' || method === 'tasks/list') throw error
    return null
  }) as never)
  ;(store.transport as unknown as { handlers: TransportEvents }).handlers.onEvent(runtime, { type: 'session/started', session: body })
  expect(await store.unloadTranscript(runtime, id)).toBe(true)
  const restoring = store.restoreTranscript(runtime, id)
  await vi.waitFor(() => expect(snapshots).toBe(2))
  const seatRead = store.seatRecord(runtime, id), taskRead = store.refreshTasks(key)
  const seatRefusal = expect(seatRead).rejects.toBe(error)
  finish({ session: body, watermark, identity })
  expect(await restoring).toBe(true)
  await seatRefusal
  expect(await taskRead).toBe('failed')
})

it('reuses other planning proofs after a contiguous invalidation of a known session', async () => {
  const runtime = runtimeId('example'), ids = ['first', 'second', 'other'].map(sessionId)
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }
  const body = (id: typeof ids[number]): Session => ({ id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] })
  const identity = fixtureHash(canonicalTranscriptBody([]).canonical)
  const store = new AppStore('ws://localhost:0/')
  await store.disableTranscriptCache()
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: string, params: { sessionId: typeof ids[number] }) => {
    if (method === 'session/cache-snapshot') return { session: body(params.sessionId), watermark, identity }
    if (method === 'session/prepare-eviction') return { ...watermark, identity }
    return null
  }) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  for (const id of ids) handlers.onEvent(runtime, { type: 'session/started', session: body(id!) })
  expect(await store.prepareTranscriptEviction(runtime, ids[2]!)).toBe(true)
  const limits = { count: 1, bytes: Number.MAX_SAFE_INTEGER }
  expect((await store.prepareTranscriptPressure(limits)).length).toBeGreaterThan(0)
  const before = request.mock.calls.length
  handlers.onNotification({ method: 'session/cache-invalidated', params: { runtime, sessionId: ids[2]!, watermark: { ...watermark, revision: 2, sequence: 2 } } })
  handlers.onNotification({ method: 'session/cache-invalidated', params: { runtime, sessionId: ids[2]!, watermark: { ...watermark, revision: 3, sequence: 3 } } })
  expect((await store.prepareTranscriptPressure(limits)).length).toBeGreaterThan(0)
  expect(request.mock.calls.length - before).toBe(0)
})

it.each(['owner', 'draft', 'layout'] as const)('does not revive stale planning proofs after a %s ABA followed by an unrelated invalidation', async cause => {
  const runtime = runtimeId('example'), ids = ['first', 'second', 'other'].map(sessionId)
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }, identity = fixtureHash(canonicalTranscriptBody([]).canonical)
  const body = (id: typeof ids[number]): Session => ({ id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] })
  const store = new AppStore('ws://localhost:0/'); await store.disableTranscriptCache()
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: string, params: { sessionId: typeof ids[number] }) => method === 'session/cache-snapshot' ? { session: body(params.sessionId), watermark, identity } : method === 'session/prepare-eviction' ? { ...watermark, identity } : null) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  for (const id of ids) handlers.onEvent(runtime, { type: 'session/started', session: body(id!) })
  expect(await store.prepareTranscriptEviction(runtime, ids[2]!)).toBe(true)
  const limits = { count: 1, bytes: Number.MAX_SAFE_INTEGER }
  expect((await store.prepareTranscriptPressure(limits)).length).toBeGreaterThan(0)
  if (cause === 'owner') { const release = store.retainTranscript(runtime, sessionId('another')); release() }
  else if (cause === 'draft') { const key = sessionKey(runtime, ids[0]!); store.drafts.setLive(key, { text: 'Synthetic', attachments: [] }); store.drafts.setLive(key, { text: '', attachments: [] }) }
  else { store.toggleWorkRail(); store.toggleWorkRail() }
  const before = request.mock.calls.length
  handlers.onNotification({ method: 'session/cache-invalidated', params: { runtime, sessionId: ids[2]!, watermark: { ...watermark, revision: 2, sequence: 2 } } })
  expect((await store.prepareTranscriptPressure(limits)).length).toBeGreaterThan(0)
  expect(request.mock.calls.length - before).toBeGreaterThan(0)
})

it('refuses an actual unload when an unrelated invalidation crosses its fresh Host receipt', async () => {
  const runtime = runtimeId('example'), id = sessionId('first'), other = sessionId('other'), key = sessionKey(runtime, id)
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }, identity = fixtureHash(canonicalTranscriptBody([]).canonical)
  const body = (sid: typeof id): Session => ({ id: sid, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] })
  const store = new AppStore('ws://localhost:0/'); await store.disableTranscriptCache()
  let finish!: (value: unknown) => void, hold = false
  const blocked = new Promise(resolve => { finish = resolve })
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string, params: { sessionId: typeof id }) => method === 'session/cache-snapshot' ? { session: body(params.sessionId), watermark, identity } : method === 'session/prepare-eviction' ? hold && params && 'sessionId' in params && params.sessionId === id ? blocked : { ...watermark, identity } : null) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  for (const sid of [id, other]) handlers.onEvent(runtime, { type: 'session/started', session: body(sid) })
  expect(await store.prepareTranscriptEviction(runtime, other)).toBe(true)
  hold = true
  const unloading = store.unloadTranscript(runtime, id)
  await vi.waitFor(() => expect(store.transport.request).toHaveBeenCalledWith('session/prepare-eviction', { runtime, sessionId: id, identity }))
  handlers.onNotification({ method: 'session/cache-invalidated', params: { runtime, sessionId: other, watermark: { ...watermark, revision: 2, sequence: 2 } } })
  finish({ ...watermark, identity })
  expect(await unloading).toBe(false)
  expect(store.getSnapshot().sessions.get(key)?.itemsLoaded).toBe(true)
})

it.each(['unknown', 'gap', 'wrong-generation', 'malformed'] as const)('keeps the global planning fence for %s invalidation', async cause => {
  const runtime = runtimeId('example'), ids = ['first', 'second', 'other'].map(sessionId)
  const watermark = { epoch: 'epoch', generation: 'generation', revision: 1, sequence: 1 }, identity = fixtureHash(canonicalTranscriptBody([]).canonical)
  const body = (id: typeof ids[number]): Session => ({ id, runtime, cwd: '/example', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, itemsLoaded: true, turns: [] })
  const store = new AppStore('ws://localhost:0/'); await store.disableTranscriptCache()
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: string, params: { sessionId: typeof ids[number] }) => method === 'session/cache-snapshot' ? { session: body(params.sessionId), watermark, identity } : method === 'session/prepare-eviction' ? { ...watermark, identity } : null) as never)
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  for (const id of ids) handlers.onEvent(runtime, { type: 'session/started', session: body(id!) })
  expect(await store.prepareTranscriptEviction(runtime, ids[2]!)).toBe(true)
  const limits = { count: 1, bytes: Number.MAX_SAFE_INTEGER }
  expect((await store.prepareTranscriptPressure(limits)).length).toBeGreaterThan(0)
  const before = request.mock.calls.length
  const fence = cause === 'gap' ? { ...watermark, sequence: 4, revision: 4 } : cause === 'wrong-generation' ? { ...watermark, generation: 'other', sequence: 2, revision: 2 } : cause === 'malformed' ? { ...watermark, sequence: -1 } : { ...watermark, sequence: 2, revision: 2 }
  handlers.onNotification({ method: 'session/cache-invalidated', params: { runtime, sessionId: cause === 'unknown' ? sessionId('unknown') : ids[2]!, watermark: fence } })
  expect((await store.prepareTranscriptPressure(limits)).length).toBeGreaterThan(0)
  expect(request.mock.calls.length - before).toBeGreaterThan(0)
})
