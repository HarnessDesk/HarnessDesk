import { beforeEach, expect, it, vi } from 'vitest'

import { runtimeId, sessionId, sessionKey, type HostMethodName, type WorktreeMergeAsked } from '@harnessdesk/protocol'

import { sessionVisible } from './session-visible'
import { AppStore } from './store'

vi.mock('./session-visible', () => ({ sessionVisible: vi.fn(() => false) }))

/**
 * A merge asked for ahead of a turn's end is the host's to make. A window asks for it, hears how it stands, also when it
 * connects after the fact, and says when the person has read it.
 */

const at = { runtime: runtimeId('codex'), sessionId: sessionId('s1') }
const KEY = sessionKey(at.runtime, at.sessionId)
const WAITING: WorktreeMergeAsked = { path: '/trees/parser', base: 'main', branch: 'harnessdesk/parser', phase: 'waiting', at: 1 }
const STOPPED: WorktreeMergeAsked = { ...WAITING, phase: 'stopped', at: 2, reason: 'Not merged into main: 1 file still had conflicts.' }

let store: AppStore
let request: ReturnType<typeof vi.fn>
beforeEach(() => {
  vi.mocked(sessionVisible).mockReturnValue(false)
  store = new AppStore('ws://localhost:0/')
  request = vi.fn(async (_method: HostMethodName, _params: unknown) => null)
  vi.spyOn(store.transport, 'request').mockImplementation(request as never)
})
const hear = (notification: unknown) =>
  (store.transport as unknown as { handlers: { onNotification(notification: unknown): void } }).handlers.onNotification(notification)

it('asks the host for the merge, and shows what the host says of it', async () => {
  const merge = { path: WAITING.path, base: 'main', branch: WAITING.branch }, input = [{ type: 'text' as const, text: 'Resolve it' }]
  expect(await store.queueAndMerge(input, KEY, merge)).toBe(true)
  expect(request).toHaveBeenCalledWith('turn/queue', { ...at, input, merge })
  request.mockClear()
  hear({ method: 'worktree/mergeAsked', params: { ...at, merge: WAITING } })
  expect(store.getSnapshot().merges.get(KEY)).toEqual(WAITING)

  // One that is still to be made is not answered away, but called off.
  store.answerMerge(KEY)
  expect(request).not.toHaveBeenCalled()
  await store.callOffMerge(KEY)
  expect(request).toHaveBeenCalledWith('worktree/mergeCallOff', { path: WAITING.path, ...at })
  hear({ method: 'worktree/mergeAsked', params: { ...at, merge: STOPPED } })
  store.answerMerge(KEY)
  expect(store.getSnapshot().merges.has(KEY)).toBe(false)
  expect(request).toHaveBeenLastCalledWith('worktree/mergeAnswered', { path: STOPPED.path, ...at })
})

it('asks the host again for one that was called off, and says when that is refused', async () => {
  await store.askMergeAgain(KEY)
  expect(request).not.toHaveBeenCalled()
  hear({ method: 'worktree/mergeAsked', params: { ...at, merge: { ...WAITING, phase: 'off', at: 2, reason: 'Not merged into main: you wrote since.' } } })
  await store.askMergeAgain(KEY)
  expect(request).toHaveBeenCalledWith('worktree/mergeAskAgain', { path: WAITING.path, ...at })
  // How it stands is the host's to say.
  expect(store.getSnapshot().merges.get(KEY)?.phase).toBe('off')
  request.mockRejectedValueOnce(new Error('What this branch changes could not be read.'))
  await store.askMergeAgain(KEY)
  expect(store.getSnapshot().notices.map(({ message }) => message)).toEqual(['The merge could not be asked for again. What this branch changes could not be read.'])
})

it('is told of one that ended while this window was not connected, and of one another window answered', () => {
  const sync = (merges: readonly unknown[]) => hear({ method: 'sync', params: { sessions: [], queues: [], tasks: [], merges, runtimes: [], plugins: [], contributions: [] } })
  sync([{ ...at, merge: STOPPED }])
  expect(store.getSnapshot().merges.get(KEY)).toEqual(STOPPED)
  sync([])
  expect(store.getSnapshot().merges.size).toBe(0)
})

it('says that one stopped on whatever page the person is, with the way there, and says nothing of one they called off', () => {
  const said = () => store.getSnapshot().notices.map(({ level, message, action }) => [level, message, action?.label])
  hear({ method: 'worktree/mergeAsked', params: { ...at, merge: { ...WAITING, phase: 'off', at: 2, reason: 'Not merged into main: you wrote since.' } } })
  expect(said()).toEqual([])
  hear({ method: 'worktree/mergeAsked', params: { ...at, merge: STOPPED } })
  expect(said()).toEqual([['warning', 'Not merged into main: 1 file still had conflicts.', 'Open']])
})

it('leaves it to the chat’s own notice where that is on screen', () => {
  vi.mocked(sessionVisible).mockReturnValue(true)
  hear({ method: 'worktree/mergeAsked', params: { ...at, merge: STOPPED } })
  expect(store.getSnapshot().notices).toEqual([])
})
