import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { SessionKey } from '@harnessdesk/protocol'

import { Drafts, draftsOf, LEAD_DRAFT_KEY, UNSCOPED_RECOVERY_KEY } from './drafts'
import { interruptedStarts, keepStart } from './failed-start-cache'

const a = 'codex\u0000a' as SessionKey
const b = 'claude\u0000b' as SessionKey

describe('the live draft a conversation keeps', () => {
  it('holds each conversation’s words apart, and forgets an emptied one', () => {
    const drafts = new Drafts()
    drafts.setLive(a, { text: 'half a sentence', attachments: [] })
    drafts.setLive(b, { text: 'another', attachments: [] })
    expect(drafts.live(a)?.text).toBe('half a sentence')
    expect(drafts.live(b)?.text).toBe('another')
    drafts.setLive(a, { text: '   ', attachments: [] })
    expect(drafts.live(a)).toBeNull()
  })

  it('keeps a draft that is only chips', () => {
    const drafts = new Drafts()
    drafts.setLive(a, { text: '', attachments: [{ id: '1', name: 'a.ts', path: '/repo/a.ts', kind: 'file' }] })
    expect(drafts.live(a)?.attachments).toHaveLength(1)
  })

  it('forgets a conversation outright', () => {
    const drafts = new Drafts()
    drafts.setLive(a, { text: 'gone soon', attachments: [] })
    drafts.forget(a)
    expect(drafts.live(a)).toBeNull()
  })

  it('does not let a late refusal recreate drafts for a deleted conversation', () => {
    const drafts = new Drafts()
    drafts.setLive(a, { text: 'being sent', attachments: [] })
    drafts.forget(a)

    const late = drafts.addRecoverable(a, {
      text: 'being sent',
      attachments: [],
      detail: 'Restore it.',
    })

    expect(late).toBeNull()
    expect(drafts.live(a)).toBeNull()
    expect(drafts.recoverable(a)).toEqual([])
    expect(new Drafts().recoverable(a)).toEqual([])
  })

  it('gives a store without its own drafts one of its own, never shared with another store', () => {
    const one = {}
    const two = {}
    draftsOf(one).setLive(a, { text: 'only here', attachments: [] })
    expect(draftsOf(one).live(a)?.text).toBe('only here')
    expect(draftsOf(two).live(a)).toBeNull()
    const own = new Drafts()
    expect(draftsOf({ drafts: own })).toBe(own)
  })
})

describe('draft reload storage', () => {
  const storageKey = 'harnessdesk:drafts:v1'

  beforeEach(() => {
    vi.useFakeTimers()
    sessionStorage.clear()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('offers an older unassigned New session draft for explicit recovery after an upgrade', () => {
    const legacy = '\u0000new-session-live' as SessionKey
    sessionStorage.setItem(storageKey, JSON.stringify({
      [legacy]: { live: { text: 'Unsent before the upgrade', attachments: [] }, recoverable: [] },
    }))
    const drafts = new Drafts()
    expect(drafts.live(legacy)).toBeNull()
    expect(drafts.recoverable(UNSCOPED_RECOVERY_KEY)).toMatchObject([{ text: 'Unsent before the upgrade', reason: 'saved' }])
    expect(new Drafts().recoverable(UNSCOPED_RECOVERY_KEY)).toHaveLength(1)
  })

  it('keeps the Lead composer\'s draft across a reload, and a cleared one stays cleared (#2091)', () => {
    const drafts = new Drafts()
    drafts.setLive(LEAD_DRAFT_KEY, { text: 'Check the stalled task', attachments: [] })
    window.dispatchEvent(new Event('pagehide'))
    expect(new Drafts().live(LEAD_DRAFT_KEY)?.text).toBe('Check the stalled task')
    drafts.setLive(LEAD_DRAFT_KEY, { text: '', attachments: [] })
    const reloaded = new Drafts()
    expect(reloaded.live(LEAD_DRAFT_KEY)).toBeNull()
    window.dispatchEvent(new Event('pagehide'))
    expect(new Drafts().live(LEAD_DRAFT_KEY)).toBeNull()
  })

  it('flushes the newest live and recoverable drafts on pagehide', () => {
    const drafts = new Drafts()
    drafts.setLive(a, { text: 'newest', attachments: [] })
    drafts.addRecoverable(a, { text: 'refused', attachments: [], detail: 'Restore it.' })
    window.dispatchEvent(new Event('pagehide'))

    const restored = new Drafts()
    expect(restored.live(a)?.text).toBe('newest')
    expect(restored.recoverable(a)[0]?.text).toBe('refused')
  })

  it('removes restored and emptied drafts synchronously before a fresh store reads', () => {
    const drafts = new Drafts()
    const entry = drafts.addRecoverable(a, { text: 'refused', attachments: [], detail: 'Restore it.' })
    drafts.restore(a, entry!.id)
    const afterRestore = new Drafts()
    expect(afterRestore.recoverable(a)).toEqual([])

    drafts.setLive(a, { text: '', attachments: [] })
    const afterSend = new Drafts()
    expect(afterSend.live(a)).toBeNull()
  })

  it('swaps the restored entry with the current live draft', () => {
    const drafts = new Drafts()
    drafts.setLive(a, { text: 'typed meanwhile', attachments: [] })
    const entry = drafts.addRecoverable(a, { text: 'failed send', attachments: [], detail: 'Restore it.' })
    const restored = drafts.restore(a, entry!.id)
    expect(restored?.text).toBe('failed send')
    expect(drafts.live(a)?.text).toBe('failed send')
    expect(drafts.recoverable(a).map((item) => item.text)).toEqual(['typed meanwhile'])
  })

  it('restores an unscoped recovery into another conversation and persists its displaced draft', () => {
    const drafts = new Drafts()
    drafts.setLive(a, { text: 'newer', attachments: [{ id: 'file', kind: 'file', name: 'new.md', path: '/repo/new.md' }] })
    const entry = drafts.addRecoverable(UNSCOPED_RECOVERY_KEY, { text: 'old', attachments: [], detail: 'Restore it.' })!
    drafts.restore(UNSCOPED_RECOVERY_KEY, entry.id, { key: a, draft: drafts.live(a) })
    const reloaded = new Drafts()
    expect(reloaded.live(a)?.text).toBe('old')
    expect(reloaded.live(UNSCOPED_RECOVERY_KEY)).toBeNull()
    const displaced = reloaded.recoverable(a)[0]!
    expect(displaced.text).toBe('newer')
    expect(displaced.attachments[0]?.name).toBe('new.md')
    expect(reloaded.restore(a, displaced.id)?.text).toBe('newer')
    expect(reloaded.recoverable(a).map((draft) => draft.text)).toEqual(['old'])
  })

  it('saves a fresh composer draft on Restore without creating a phantom live owner', () => {
    const drafts = new Drafts()
    const entry = drafts.addRecoverable(UNSCOPED_RECOVERY_KEY, { text: 'old', attachments: [], detail: 'Restore it.' })!
    drafts.restore(UNSCOPED_RECOVERY_KEY, entry.id, { key: null, draft: {
      text: 'newer', attachments: [{ id: 'file', kind: 'file', name: 'new.md', path: '/repo/new.md' }],
    } })
    const reloaded = new Drafts()
    expect(reloaded.live(UNSCOPED_RECOVERY_KEY)).toBeNull()
    expect(reloaded.recoverable(UNSCOPED_RECOVERY_KEY)[0]?.text).toBe('newer')
    expect(reloaded.recoverable(UNSCOPED_RECOVERY_KEY)[0]?.attachments[0]?.name).toBe('new.md')
  })

  it('mirrors text and path chips but never image data URLs', () => {
    const drafts = new Drafts()
    const imagePath = `data:image/png;base64,${'A'.repeat(2 * 1024 * 1024)}`
    drafts.setLive(a, {
      text: 'keep this text',
      attachments: [
        { id: 'file', name: 'a.ts', path: '/repo/a.ts', kind: 'file' },
        { id: 'image', name: 'paste.png', path: imagePath, kind: 'image' },
      ],
    })
    drafts.addRecoverable(a, {
      text: 'refused text',
      attachments: [{ id: 'image', name: 'paste.png', path: imagePath, kind: 'image' }],
      detail: 'Restore the refused message.',
    })
    vi.advanceTimersByTime(300)
    const raw = sessionStorage.getItem(storageKey) ?? ''
    expect(raw).toContain('keep this text')
    expect(raw).toContain('/repo/a.ts')
    expect(raw).not.toContain('data:image')
    const restored = new Drafts()
    expect(restored.live(a)?.attachments.map((item) => item.kind)).toEqual(['file'])
    expect(restored.recoverable(a)[0]?.detail).toContain('Images are not kept across a reload.')
    expect(restored.recoverable(a)[0]?.attachments).toEqual([])
  })

  it('keeps a visible warning when a restored image is omitted from the reload mirror', () => {
    const drafts = new Drafts()
    const imagePath = 'data:image/png;base64,abc123'
    const entry = drafts.addRecoverable(a, {
      text: 'send this with the image',
      attachments: [{ name: 'paste.png', path: imagePath, kind: 'image' }],
      detail: 'Restore the refused message.',
    })

    const restored = drafts.restore(a, entry!.id)
    const afterReload = new Drafts()

    expect(restored?.imagesWillBeLostOnReload).toBe(true)
    expect(afterReload.live(a)?.attachments).toEqual([])
    expect(afterReload.live(a)?.imagesWillBeLostOnReload).toBe(true)
  })

  it('keeps what was stored when a newer write does not fit, and says the new one is only in memory', () => {
    const older = JSON.stringify({ [b]: { live: { text: 'older', attachments: [] }, recoverable: [] } })
    const memory = new Map<string, string>([[storageKey, older]])
    const storage = {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (value.length > older.length) throw new Error('quota')
        memory.set(key, value)
      },
      removeItem: (key: string) => { memory.delete(key) },
    }
    const drafts = new Drafts(storage)
    drafts.addRecoverable(a, { text: 'a sufficiently large draft that cannot fit', attachments: [], detail: 'Restore it.' })
    window.dispatchEvent(new Event('pagehide'))
    expect(memory.get(storageKey)).toBe(older)
    expect(new Drafts(storage).live(b)?.text).toBe('older')
    expect(drafts.recoverable(a)[0]?.detail).toContain('Not saved for a reload — it stays only while this window is open.')
  })

  it('flushes on visibilitychange when the document becomes hidden', () => {
    const drafts = new Drafts()
    drafts.setLive(a, { text: 'hidden latest', attachments: [] })
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
    expect(new Drafts().live(a)?.text).toBe('hidden latest')
  })
})

describe('a refused message in its conversation', () => {
  it('keeps the refusal beside the live draft so Restore can swap them', () => {
    const drafts = new Drafts()
    drafts.setLive(a, { text: 'typed since', attachments: [] })
    drafts.putBack(a, { text: 'the failed one', attachments: [{ id: '1', name: 'a.ts', path: '/a.ts', kind: 'file' }] })
    expect(drafts.live(a)?.text).toBe('typed since')
    expect(drafts.recoverable(a)).toHaveLength(1)
    const restored = drafts.restore(a, drafts.recoverable(a)[0]!.id)
    expect(restored?.text).toBe('the failed one')
    expect(drafts.recoverable(a).map((item) => item.text)).toEqual(['typed since'])
  })
})

it('an absent live draft cleared again keeps the revision while flushing the mirror', () => {
  const values = new Map<string, string>()
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value) },
    removeItem: (key: string) => { values.delete(key) },
  }
  const drafts = new Drafts(storage)
  drafts.addRecoverable(a, { text: 'Keep this recovery', attachments: [], detail: 'Restore it.' })
  drafts.setLive(b, { text: 'Keep this live draft', attachments: [] })
  const revision = drafts.revision
  drafts.setLive(a, { text: '  ', attachments: [] })
  expect(drafts.revision).toBe(revision)
  expect(drafts.live(a)).toBeNull()
  expect(drafts.recoverable(a)).toHaveLength(1)
  const mirror = JSON.parse(values.get('harnessdesk:drafts:v1')!)
  expect(mirror[a].recoverable[0].text).toBe('Keep this recovery')
  expect(mirror[b].live.text).toBe('Keep this live draft')
})

it('material live draft writes and clears advance the revision', () => {
  const drafts = new Drafts(null)
  const initial = drafts.revision
  drafts.setLive(a, { text: 'typed', attachments: [] })
  expect(drafts.revision).toBe(initial + 1)
  drafts.setLive(a, { text: '', attachments: [] })
  expect(drafts.revision).toBe(initial + 2)
  drafts.setLive(a, { text: '', attachments: [], imagesWillBeLostOnReload: true })
  expect(drafts.revision).toBe(initial + 3)
  expect(drafts.live(a)?.imagesWillBeLostOnReload).toBe(true)
})

it('an empty flush still reports storage failure and advances the recoverable revision', () => {
  const values = new Map<string, string>()
  let fail = false
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { if (fail) throw new Error('quota'); values.set(key, value) },
    removeItem: (key: string) => { values.delete(key) },
  }
  const memoryOnly = vi.fn(), drafts = new Drafts(storage, { onMemoryOnly: memoryOnly })
  drafts.addRecoverable(a, { text: 'Keep this recovery', attachments: [], detail: 'Restore it.' })
  const revision = drafts.revision
  fail = true
  drafts.setLive(b, { text: '', attachments: [] })
  expect(drafts.revision).toBe(revision + 1)
  expect(memoryOnly).toHaveBeenCalledOnce()
  expect(values.has('harnessdesk:drafts:v1')).toBe(false)
  expect(drafts.recoverable(a)[0]?.detail).toContain('Not saved for a reload')
})

it('a failed write costs no other draft, also when images of a starting message fill the storage', () => {
  sessionStorage.clear()
  const drafts = new Drafts()
  drafts.setLive(a, { text: 'words of another chat', attachments: [] })
  window.dispatchEvent(new Event('pagehide'))
  const start = { id: '56f3096a-7ed6-4e92-9a29-960c25149567', text: 'Fix the parser', runtime: 'test-agent' as never, routeId: null, place: { cwd: '/project-a' }, detail: 'It was cut short.',
    input: [{ type: 'text', text: 'Fix the parser' }, { type: 'image', name: 'Parser output', url: `data:image/png;base64,${'A'.repeat(4_900_000)}` }] } as const
  keepStart(start)
  keepStart({ ...start, id: '56f3096a-7ed6-4e92-9a29-960c25149568', input: [start.input[0], { type: 'image', name: 'Small one', url: 'data:image/png;base64,iVBORw0KGgo=' }] })
  drafts.setLive(b, { text: 'and then the tests '.repeat(2_000), attachments: [] })
  window.dispatchEvent(new Event('pagehide'))
  const after = new Drafts()
  expect(after.live(a)?.text).toBe('words of another chat')
  expect(after.live(b)?.text).toContain('and then the tests')
  const [large, small] = interruptedStarts().sort((one, two) => one.id.localeCompare(two.id))
  expect(large).toMatchObject({ text: 'Fix the parser', input: [{ type: 'text' }], detail: 'It was cut short. Too large to keep: Parser output. Add it again to send this.', needs: 'picture' })
  expect(small!.input).toHaveLength(2)
  sessionStorage.clear(); localStorage.clear()
})

it('keeps the reason a message was not sent with it, through a reload, a move and Restore', () => {
  sessionStorage.clear()
  const drafts = new Drafts(), refusal = 'Your message may have arrived.'
  drafts.setLive(a, { text: 'Fix the parser', attachments: [], refusal })
  window.dispatchEvent(new Event('pagehide'))
  const after = new Drafts()
  expect(after.live(a)?.refusal).toBe(refusal)
  after.moveLive(a, b)
  expect(after.live(b)?.refusal).toBe(refusal)
  after.addRecoverable(b, { text: 'Newer words', attachments: [], detail: 'Restore it.' })
  expect(after.restore(b, after.recoverable(b)[0]!.id)?.refusal).toBeUndefined()
  expect(after.recoverable(b)).toMatchObject([{ text: 'Fix the parser', detail: refusal }])
  expect(after.restore(b, after.recoverable(b)[0]!.id)?.refusal).toBe(refusal)
  sessionStorage.clear()
})
