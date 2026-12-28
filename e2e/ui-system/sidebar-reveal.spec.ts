import { expect, test, type Page } from '@playwright/test'
import type { AppSnapshot } from '../../packages/ui/src/state/store'

/**
 * Sixty chats in one project, long enough that only the rows near the window
 * are drawn. The list comes to a chat when that chat is opened and at no other
 * time: it used to jump back to the open row as the wheel rolled it out and in.
 */

type Rig = { store: { getSnapshot(): AppSnapshot; patch(value: Partial<AppSnapshot>): void } }

const sixtyChats = async (page: Page) => {
  await page.goto('/preview.html')
  await page.waitForFunction(() => '__hdPreview' in window)
  await page.evaluate(() => {
    const { store } = (window as unknown as { __hdPreview: Rig }).__hdPreview
    const snapshot = store.getSnapshot()
    const seed = snapshot.history[0]!
    const root = '/work/atlas'
    const history = Array.from({ length: 60 }, (_, index) => ({ ...seed, id: `chat-${index + 1}` as typeof seed.id,
      title: `Chat ${index + 1}`, preview: `Chat ${index + 1}`, cwd: root, repo: undefined, git: undefined,
      worktree: undefined, conversation: undefined, folderBinding: { path: root },
      status: { type: index === 6 ? 'active' as const : 'idle' as const }, updatedAt: 1000 - index }))
    const workspace = { path: root, name: 'atlas', lastOpenedAt: 1 }
    store.patch({ history, historyIdentity: history, historyCursor: null, historyLoading: false, sessions: new Map(),
      approvals: [], queues: new Map(), teams: new Map(), goals: new Map(), flowExecutions: new Map(), foldersGone: new Map(),
      workspace, workspaces: [workspace], activeSessionKey: `${seed.runtime}\u0000chat-2` as AppSnapshot['activeSessionKey'],
      listPrefs: { ...snapshot.listPrefs, pinnedSessions: [], pinned: [], collapsed: [], expandedProjects: [root], agent: null },
    })
  })
  const column = page.locator('[data-frame-id="sidebar-column"]')
  const body = column.locator('[data-region="sidebar-content"]')
  await body.scrollIntoViewIfNeeded()
  const row = (title: string) => column.getByRole('button', { name: title, exact: true })
  await expect(row('Chat 2')).toBeInViewport()
  return { body, row }
}

const openChat = (page: Page, id: string) => page.evaluate((id) => {
  const { store } = (window as unknown as { __hdPreview: Rig }).__hdPreview
  const runtime = store.getSnapshot().history[0]!.runtime
  store.patch({ activeSessionKey: `${runtime}\u0000${id}` as AppSnapshot['activeSessionKey'] })
}, id)

/** Two frames: whatever a scroll or a change of the list sets off has run. */
const settled = (page: Page) => page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))

test('the wheel reaches the last chat, and only opening a chat moves the list', async ({ page }) => {
  const { body, row } = await sixtyChats(page)
  const top = () => body.evaluate(element => Math.round(element.scrollTop))

  const box = (await body.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  let reached = await top()
  for (let turn = 0; turn < 40; turn += 1) {
    await page.mouse.wheel(0, 180)
    await settled(page)
    await page.waitForTimeout(100)
    const next = await top()
    expect(next, `after turn ${turn + 1} of the wheel`).toBeGreaterThanOrEqual(reached)
    reached = next
  }
  await expect(row('Chat 60')).toBeInViewport()

  // Back up to the middle. A chat above goes while the pointer is on the list, then one
  // starts above: each time the row the person is looking at stays where it is.
  for (let turn = 0; turn < 6; turn += 1) {
    await page.mouse.wheel(0, -180)
    await settled(page)
    await page.waitForTimeout(100)
  }
  const firstRow = () => body.evaluate(element => {
    const edge = element.getBoundingClientRect().top
    const found = [...element.querySelectorAll('[data-session-key]')].find(one => one.getBoundingClientRect().top >= edge)!
    return { chat: found.getAttribute('data-session-key')!.split('\u0000')[1], at: Math.round(found.getBoundingClientRect().top - edge) }
  })
  const listed = body.locator('[data-virtual-count]').first()
  const change = (kind: 'start' | 'end') => page.evaluate((kind) => {
    const { store } = (window as unknown as { __hdPreview: Rig }).__hdPreview
    const current = store.getSnapshot().history
    const history = kind === 'end' ? current.filter(one => one.id !== 'chat-1')
      : [{ ...current[0]!, id: 'started' as (typeof current)[number]['id'], title: 'Started elsewhere', updatedAt: 2000 }, ...current]
    store.patch({ history, historyIdentity: history })
  }, kind)

  let before = await firstRow()
  await change('end')
  await expect(listed).toHaveAttribute('data-virtual-count', '59')
  await settled(page)
  expect(await firstRow()).toEqual(before)

  // Off the list, so the new chat is not made to wait for the pointer to leave.
  await page.mouse.move(box.x + box.width + 300, box.y + 20)
  await page.evaluate(() => window.dispatchEvent(new Event('blur')))
  await settled(page)
  before = await firstRow()
  await change('start')
  await expect(listed).toHaveAttribute('data-virtual-count', '60')
  await settled(page)
  expect(await firstRow()).toEqual(before)

  // Opening a chat whose row is far from the window brings it in.
  await openChat(page, 'chat-58')
  await expect(row('Chat 58')).toBeInViewport()
  await openChat(page, 'chat-3')
  await expect(row('Chat 3')).toBeInViewport()

  // The keys still take the list with them, to rows that were not drawn.
  await row('Chat 3').focus()
  await page.keyboard.press('End')
  await expect(row('Chat 60')).toBeFocused()
  await expect(row('Chat 60')).toBeInViewport()
  await page.keyboard.press('Home')
  await expect(row('Started elsewhere')).toBeFocused()
  await expect(row('Started elsewhere')).toBeInViewport()
})
