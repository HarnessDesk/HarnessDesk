import { expect, it, vi } from 'vitest'
import { runtimeId, sessionId, sessionKey, type HostMethodName } from '@harnessdesk/protocol'
import { AppStore } from './store'

const key = sessionKey(runtimeId('test-agent'), sessionId('s1'))

const rig = (stopped: Record<string, boolean>) => {
  const store = new AppStore('ws://localhost:0/')
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: { taskId?: string }) =>
    method === 'tasks/stop' ? { stopped: stopped[params.taskId ?? ''] ?? false } : []) as never)
  const notice = vi.spyOn(store, 'resultNotice').mockImplementation(() => {})
  const refresh = vi.spyOn(store, 'refreshTasks').mockResolvedValue('loaded')
  return { store, request, notice, refresh }
}

it('stopping several tasks that had already ended says so once, and re-reads the list once', async () => {
  const { store, request, notice, refresh } = rig({})
  await store.stopTasks(['t1', 't2', 't3'], key)
  expect(request.mock.calls.filter(([method]) => method === 'tasks/stop')).toHaveLength(3)
  expect(notice).toHaveBeenCalledTimes(1)
  expect(notice).toHaveBeenCalledWith('info', 'Those tasks had already finished.')
  expect(refresh).toHaveBeenCalledTimes(1)
})

it('says nothing when every task stops, and names a mix as some', async () => {
  const all = rig({ t1: true, t2: true })
  await all.store.stopTasks(['t1', 't2'], key)
  expect(all.notice).not.toHaveBeenCalled()

  const mixed = rig({ t1: true })
  await mixed.store.stopTasks(['t1', 't2'], key)
  expect(mixed.notice).toHaveBeenCalledTimes(1)
  expect(mixed.notice).toHaveBeenCalledWith('info', 'Some of those tasks had already finished.')
})

it('one task keeps its own wording', async () => {
  const { store, notice } = rig({})
  await store.stopTask('t1', key)
  expect(notice).toHaveBeenCalledWith('info', 'That task had already finished.')
})
