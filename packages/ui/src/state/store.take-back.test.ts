import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runtimeId, sessionId, type HostMethodName, type SessionSummary, type WireNotification } from '@harnessdesk/protocol'
import { AppStore } from './store'
import type { TransportEvents } from '../lib/transport'

const runtime = runtimeId('agent')
const row = (id: string, patch: Partial<SessionSummary> = {}): SessionSummary => ({
  runtime, id: sessionId(id), title: id, cwd: '/repo', preview: null,
  status: { type: 'notLoaded' }, createdAt: 1, updatedAt: 2, ...patch,
})
let store: AppStore
let request: ReturnType<typeof vi.spyOn>
let answers: (method: HostMethodName, params: Record<string, unknown>) => unknown
const notify = (notification: unknown) =>
  (store.transport as unknown as { handlers: TransportEvents }).handlers.onNotification(notification as WireNotification)
/** What was asked of the host to take something back, in order. */
const asked = (): string[] => request.mock.calls.flatMap((call: readonly unknown[]) => {
  const [method, params] = call as [string, { sessionId: string; archived?: boolean; removed?: boolean }]
  return method === 'session/archive' && params.archived === false ? [`unarchive ${params.sessionId}`]
    : method === 'session/remove' && params.removed === false ? [`put back ${params.sessionId}`] : []
})
const settled = () => new Promise(resolve => setTimeout(resolve, 0))
const press = async (): Promise<boolean> => { const took = store.takeBackLast(); await settled(); return took }
const archive = (id: string) => store.archiveSession(sessionId(id), runtime, id)
const remove = (id: string) => store.removeSession(sessionId(id), runtime)

beforeEach(() => {
  store = new AppStore('ws://localhost:0/')
  answers = (method, params) => method === 'session/remove' ? { undoUntil: params['removed'] ? Date.now() + 8_000 : null } : null
  request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: Record<string, unknown>) =>
    method === 'session/index' ? { data: [], nextCursor: null } : answers(method, params)) as never)
})
afterEach(() => { vi.restoreAllMocks() })

it('takes back one action a press, the newest first, also after the notice has left', async () => {
  await archive('one')
  await remove('two')
  await archive('three')
  for (const notice of store.getSnapshot().notices) store.dismissNotice(notice.id)
  expect(await press()).toBe(true)
  expect(asked()).toEqual(['unarchive three'])
  expect(await press()).toBe(true)
  expect(await press()).toBe(true)
  expect(asked()).toEqual(['unarchive three', 'put back two', 'unarchive one'])
  expect(await press()).toBe(false)
})

it('moves on to the next one while the first is still on its way back', async () => {
  await archive('one')
  await archive('two')
  answers = () => new Promise(() => {})
  expect(store.takeBackLast()).toBe(true)
  expect(store.takeBackLast()).toBe(true)
  expect(store.takeBackLast()).toBe(false)
  expect(asked()).toEqual(['unarchive two', 'unarchive one'])
})

it('takes back several archived at once as one action', async () => {
  await archive('before')
  await store.archiveSessions([row('one'), row('two')])
  expect(await press()).toBe(true)
  expect(asked()).toEqual(['unarchive one', 'unarchive two'])
  expect(await press()).toBe(true)
  expect(asked()).toEqual(['unarchive one', 'unarchive two', 'unarchive before'])
})

it('leaves out of a batch what has come back to the list since', async () => {
  await store.archiveSessions([row('one'), row('two')])
  notify({ method: 'session/indexChanged', params: { upserted: [row('one', { archived: false })], removed: [] } })
  expect(await press()).toBe(true)
  expect(asked()).toEqual(['unarchive two'])
})

it('does not repeat what the notice’s own Undo already took back', async () => {
  await archive('one')
  await archive('two')
  await store.archiveSessions([row('three'), row('four')])
  const [, , batch] = store.getSnapshot().notices
  batch!.action!.run()
  // Pressed before the desk has answered the button.
  expect(store.takeBackLast()).toBe(true)
  await settled()
  expect(asked().sort()).toEqual(['unarchive four', 'unarchive three', 'unarchive two'])
})

it('does not repeat a removal the notice’s own Undo took back', async () => {
  await archive('one')
  await remove('two')
  store.getSnapshot().notices.at(-1)!.action!.run()
  await settled()
  expect(await press()).toBe(true)
  expect(asked()).toEqual(['put back two', 'unarchive one'])
})

it('takes the notice off when the key has used its Undo', async () => {
  await archive('one')
  await remove('two')
  const gone: string[] = []
  store.onNoticeWithdrawn(subject => gone.push(subject))
  await press()
  expect(store.getSnapshot().notices.map(notice => notice.message)).toEqual(['Archived "one".'])
  await press()
  expect(store.getSnapshot().notices).toEqual([])
  expect(gone.length).toBeGreaterThanOrEqual(2)
})

it('passes over a removal whose Undo has run out', async () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(1_000)
  await archive('other')
  await archive('gone')
  await remove('gone')
  now.mockReturnValue(9_000)
  expect(await press()).toBe(true)
  // Nor its earlier archive: that conversation is no longer the desk's to bring back.
  expect(asked()).toEqual(['unarchive other'])
  expect(await press()).toBe(false)
})

it('passes over what was restored elsewhere or deleted', async () => {
  await archive('kept')
  await archive('restored')
  await archive('deleted')
  await remove('put-back')
  await store.unarchiveSession(sessionId('restored'), runtime)
  notify({ method: 'session/indexChanged', params: { upserted: [row('put-back')], removed: [] } })
  notify({ method: 'session/removed', params: { runtime, sessionId: sessionId('deleted'), deleted: true } })
  request.mockClear()
  expect(await press()).toBe(true)
  expect(asked()).toEqual(['unarchive kept'])
  expect(await press()).toBe(false)
})

it('has nothing to take back where the notice offers no Undo', async () => {
  answers = () => ({ aside: true, warning: 'Some files were set aside.' })
  await archive('one')
  expect(store.getSnapshot().notices.at(-1)?.action?.label).not.toBe('Undo')
  expect(await press()).toBe(false)
  answers = () => { throw new Error('busy') }
  await archive('two')
  await remove('three')
  expect(await press()).toBe(false)
})

/** Holds the desk's answers to putting these away, until each is let go. */
const hold = (...ids: string[]) => {
  const waiting = new Map<string, (fails: boolean) => void>()
  const usual = answers
  answers = (method, params) => {
    const id = params['sessionId'] as string
    if (!ids.includes(id) || (params['archived'] !== true && params['removed'] !== true)) return usual(method, params)
    return new Promise((resolve, reject) => waiting.set(id, fails => fails ? reject(new Error('busy')) : resolve(usual(method, params))))
  }
  const answer = async (id: string, fails: boolean) => { waiting.get(id)!(fails); await settled() }
  return { done: (id: string) => answer(id, false), fail: (id: string) => answer(id, true) }
}
const said = () => store.getSnapshot().notices.map(notice => notice.message)

it('waits for an archive still on its way, and never reaches past it', async () => {
  await archive('older')
  const desk = hold('one')
  const going = archive('one')
  expect(store.takeBackLast()).toBe(true)
  // Nothing shows yet, so a second press is for the same one.
  expect(store.takeBackLast()).toBe(true)
  expect(asked()).toEqual([])
  await desk.done('one')
  await going
  expect(asked()).toEqual(['unarchive one'])
  expect(said()).toEqual(['Archived "older".'])
  expect(await press()).toBe(true)
  expect(asked()).toEqual(['unarchive one', 'unarchive older'])
})

it('waits for a removal still on its way', async () => {
  await archive('older')
  const desk = hold('one')
  const going = remove('one')
  // Still listed while the desk ends its turn, and said so again.
  notify({ method: 'session/indexChanged', params: { upserted: [row('one')], removed: [] } })
  expect(store.takeBackLast()).toBe(true)
  expect(asked()).toEqual([])
  await desk.done('one')
  await going
  expect(asked()).toEqual(['put back one'])
})

it('waits for all of several archived at once, and takes back those that went', async () => {
  await archive('older')
  const desk = hold('one', 'two', 'three')
  const going = store.archiveSessions([row('one'), row('two'), row('three')])
  expect(store.takeBackLast()).toBe(true)
  await desk.done('one')
  await desk.fail('two')
  expect(asked()).toEqual([])
  await desk.done('three')
  await going
  await settled()
  expect(asked()).toEqual(['unarchive one', 'unarchive three'])
})

it.each([
  ['an archive', () => archive('one')],
  ['a removal', () => remove('one')],
  ['several archived at once', () => store.archiveSessions([row('one')])],
])('takes nothing back when %s that ⌘Z waited for fails', async (_, putAway) => {
  await archive('older')
  const desk = hold('one')
  const going = putAway()
  expect(store.takeBackLast()).toBe(true)
  await desk.fail('one')
  await going
  expect(asked()).toEqual([])
  // Only a press made after that is for the one before.
  expect(await press()).toBe(true)
  expect(asked()).toEqual(['unarchive older'])
})

it('takes nothing back when what ⌘Z waited for turns out to have no Undo', async () => {
  await archive('older')
  answers = () => ({ aside: true, warning: 'Some files were set aside.' })
  const desk = hold('one')
  const going = archive('one')
  expect(store.takeBackLast()).toBe(true)
  await desk.done('one')
  await going
  expect(asked()).toEqual([])
})

it('calls newest what was asked for last, not what finished last', async () => {
  const desk = hold('slow')
  const going = archive('slow')
  await archive('quick')
  expect(await press()).toBe(true)
  expect(asked()).toEqual(['unarchive quick'])
  expect(store.takeBackLast()).toBe(true)
  // Another put away while the slow one is waited for is now the newest.
  await archive('later')
  expect(await press()).toBe(true)
  expect(asked()).toEqual(['unarchive quick', 'unarchive later'])
  await desk.done('slow')
  await going
  expect(asked()).toEqual(['unarchive quick', 'unarchive later', 'unarchive slow'])
})

/** The window loses its host while something is being taken back. */
const losing = (...ids: string[]) => {
  const usual = answers, lost = new Set(ids)
  answers = (method, params) => {
    const back = params['archived'] === false || params['removed'] === false
    if (back && lost.has(params['sessionId'] as string)) throw new Error('The connection to HarnessDesk was lost.')
    return usual(method, params)
  }
  return { found: () => lost.clear() }
}
const last = () => store.getSnapshot().notices.at(-1)!
const tryAgain = async () => {
  const notice = last()
  expect(notice.action?.label).toBe('Try again')
  // The toast goes with the press.
  store.dismissNotice(notice.id)
  notice.action!.run()
  await settled()
}

it.each([
  ['an archive', () => archive('one'), 'unarchive one', '"one" could not be brought back.'],
  ['a removal', () => remove('one'), 'put back one', 'The removal could not be undone.'],
])('keeps %s that could not be taken back as the next one for ⌘Z', async (_, putAway, call, message) => {
  await archive('older')
  await putAway()
  const host = losing('one')
  await press()
  expect(last()).toMatchObject({ level: 'error', message: `${message} The connection to HarnessDesk was lost.` })
  host.found()
  request.mockClear()
  expect(await press()).toBe(true)
  expect(asked()).toEqual([call])
  // The message about the failure goes with it.
  expect(said()).toEqual(['Archived "older".'])
  expect(await press()).toBe(true)
  expect(asked()).toEqual([call, 'unarchive older'])
})

it.each([
  ['an archive', () => archive('one'), 'unarchive one'],
  ['a removal', () => remove('one'), 'put back one'],
])('offers %s again on the message that says taking it back failed', async (_, putAway, call) => {
  await archive('older')
  await putAway()
  const host = losing('one')
  last().action!.run()
  await settled()
  // And once more, while the host is still away.
  await tryAgain()
  host.found()
  request.mockClear()
  await tryAgain()
  expect(asked()).toEqual([call])
  // Done: what is left for the key is the one before.
  expect(await press()).toBe(true)
  expect(asked()).toEqual([call, 'unarchive older'])
  expect(await press()).toBe(false)
})

it('gives a removal’s second try only the time the first had', async () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(1_000)
  await archive('older')
  await remove('one')
  losing('one')
  await press()
  expect(last().action?.expiresAt).toBe(9_000)
  now.mockReturnValue(9_000)
  request.mockClear()
  expect(await press()).toBe(true)
  expect(asked()).toEqual(['unarchive older'])
})

it('offers no second try for a removal that failed after its time', async () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(1_000)
  await remove('one')
  answers = () => { now.mockReturnValue(9_000); throw new Error('The Undo window has ended.') }
  await press()
  expect(last()).toMatchObject({ level: 'error', message: 'The Undo window has ended.' })
  expect(last().action).toBeUndefined()
  expect(await press()).toBe(false)
})

it('asks again only for those of several that are still archived', async () => {
  await archive('older')
  await store.archiveSessions([row('one'), row('two'), row('three')])
  const host = losing('two', 'three')
  await press()
  expect(last().message).toBe('2 sessions could not be brought back. The connection to HarnessDesk was lost.')
  // One is restored from somewhere else before the second try.
  notify({ method: 'session/indexChanged', params: { upserted: [row('two', { archived: false })], removed: [] } })
  host.found()
  request.mockClear()
  await tryAgain()
  expect(asked()).toEqual(['unarchive three'])
  expect(await press()).toBe(true)
  expect(asked()).toEqual(['unarchive three', 'unarchive older'])
})

it.each([
  ['an archive', () => archive('one'), { upserted: [row('one', { archived: false })], removed: [] }],
  ['a removal', () => remove('one'), { upserted: [row('one')], removed: [] }],
])('takes the failure of %s off once it is back anyway', async (_, putAway, params) => {
  await putAway()
  losing('one')
  await press()
  expect(said().at(-1)).toContain('could not')
  notify({ method: 'session/indexChanged', params })
  expect(said()).toEqual([])
  expect(await press()).toBe(false)
})

it('says only what went wrong when it had come back before the answer', async () => {
  await archive('one')
  answers = () => {
    notify({ method: 'session/indexChanged', params: { upserted: [row('one', { archived: false })], removed: [] } })
    throw new Error('Its worktree could not be put back.')
  }
  await press()
  expect(last()).toMatchObject({ level: 'error', message: 'Its worktree could not be put back.' })
  expect(last().action).toBeUndefined()
  expect(await press()).toBe(false)
})

it.each([
  ['an archive', () => archive('one')],
  ['a removal', () => remove('one')],
])('puts away what said %s could not be taken back once it is asked again', async (_, putAway) => {
  await putAway()
  const host = losing('one')
  await press()
  const failed = last().subject
  const gone: (string | undefined)[] = []
  store.onNoticeWithdrawn(subject => gone.push(subject))
  host.found()
  // Its copy among the notifications goes with it, from the button too.
  await tryAgain()
  expect(gone).toContain(failed)
})
