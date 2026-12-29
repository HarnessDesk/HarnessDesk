import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { runtimeId, sessionId, type RuntimeInfo, type SessionSummary } from '@harnessdesk/protocol'
import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppStore } from '../state/store'
import { DeleteSession } from './DeleteSession'

const inDialog = async (deleteSession: AppStore['deleteSession'], check: (view: {
  confirm: () => HTMLButtonElement
  dialog: Element
  notice: ReturnType<typeof vi.fn>
  onClose: ReturnType<typeof vi.fn>
  summary: SessionSummary
}) => Promise<void>, over: Partial<SessionSummary> = {}) => {
  const runtime = { id: runtimeId('agent'), presentation: { name: 'Agent' }, capabilities: { deleteHistory: 'trash' } } as unknown as RuntimeInfo
  const summary: SessionSummary = { id: sessionId('synthetic'), runtime: runtime.id, title: 'Synthetic task', cwd: '/repo', createdAt: 1, updatedAt: 2, status: { type: 'notLoaded' }, ...over }
  const snapshot = { ...emptySnapshot(), runtimes: [runtime] }
  const notice = vi.fn()
  const onClose = vi.fn()
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, deleteSession, notice } as unknown as AppStore
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  try {
    await act(async () => root.render(<StoreProvider store={store}><DeleteSession summary={summary} onClose={onClose} /></StoreProvider>))
    const dialog = document.querySelector('[role="alertdialog"]')!
    expect(dialog).not.toBeNull()
    const confirm = () => [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(entry => entry.textContent === 'Move to Trash')!
    await check({ confirm, dialog, notice, onClose, summary })
  } finally { act(() => root.unmount()); host.remove() }
}

it.each([1, 0])('deletes a conversation with %i native files after one confirmation', async removed => {
  const deleteSession = vi.fn<AppStore['deleteSession']>().mockResolvedValue({ disposition: 'trash', removed })
  await inDialog(deleteSession, async ({ confirm, dialog, notice, onClose, summary }) => {
    expect(dialog.textContent).toContain('Delete "Synthetic task" everywhere?')
    expect(dialog.textContent).toContain('It moves to the Trash, and Agent can no longer resume it.')
    expect(deleteSession).not.toHaveBeenCalled()
    await act(async () => confirm().click())
    expect(deleteSession).toHaveBeenCalledExactlyOnceWith(summary.id, summary.runtime)
    expect(notice).toHaveBeenCalledWith('info', 'Moved to the Trash')
    expect(onClose).toHaveBeenCalledOnce()
  })
})

it('shows how a chat nobody named opened, so two named alike are told apart before one goes', async () => {
  const preview = 'can you please fix the checkout total, it rounds twice when a coupon and a gift card meet on one order'
  await inDialog(vi.fn(), async ({ dialog }) => {
    expect(dialog.textContent).toContain('Delete "Fix the checkout total, it rounds twice" everywhere?')
    expect(dialog.textContent).toContain(preview)
  }, { title: null, preview })
  await inDialog(vi.fn(), async ({ dialog }) => { expect(dialog.textContent).not.toContain(preview) }, { title: 'Checkout total', preview })
})

it('says what went with its worktree', async () => {
  const went = 'Its worktree was removed with its packages and build output; the branch stays.'
  await inDialog(vi.fn<AppStore['deleteSession']>().mockResolvedValue({ disposition: 'trash', removed: 1, went }), async ({ confirm, notice }) => {
    await act(async () => confirm().click())
    expect(notice).toHaveBeenCalledWith('info', `Moved to the Trash. ${went}`)
  })
})

it('shows the refusal in the same dialog and announces success only after retry succeeds', async () => {
  // The host suite covers the move itself. This checks what the window does with a rejection.
  const message = 'Could not move the conversation to the Trash. Its files are on another disk. HarnessDesk kept its copy. Archive hides the conversation.'
  const deleteSession = vi.fn<AppStore['deleteSession']>()
    .mockRejectedValueOnce(new Error(message))
    .mockResolvedValueOnce({ disposition: 'trash', removed: 1 })
  await inDialog(deleteSession, async ({ dialog, confirm, notice, onClose }) => {
    await act(async () => confirm().click())
    expect(dialog.textContent).toContain(message)
    expect(notice).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    expect(confirm().disabled).toBe(false)
    await act(async () => confirm().click())
    expect(deleteSession).toHaveBeenCalledTimes(2)
    expect(dialog.textContent).not.toContain(message)
    expect(notice).toHaveBeenCalledExactlyOnceWith('info', 'Moved to the Trash')
    expect(onClose).toHaveBeenCalledOnce()
  })
})
