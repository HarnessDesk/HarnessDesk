import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { StoreProvider, isFocusedPane } from '../state/context'
import { MainPages } from '../app/MainPages'
import { TopBarProvider, TopBarOutlet } from '../panels/top-bar'
import { dockViews } from '../state/workbench'
import { reviewPageStore } from './review-page-fixture'

/**
 * "Revise this hunk…" hands its quote to the composer, and the composer takes a
 * hand-over only while its own pane holds the window's focus (#2337). A review
 * opened from the Changes panel leaves that docked panel holding the focus, so
 * going back to the conversation must give the focus back too.
 */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let container: HTMLDivElement, root: Root
beforeEach(() => { container = document.createElement('div'); document.body.append(container); root = createRoot(container) })
afterEach(() => { act(() => root.unmount()); container.remove() })

it('revise this hunk gives the conversation the focus, even when a docked panel held it', async () => {
  const store = reviewPageStore('tree')
  store.openReview()
  const review = store.getSnapshot().workbench.navigation.current
  if (review.kind !== 'changes-review') throw new Error('review expected')
  await act(async () => root.render(<StoreProvider store={store}><TopBarProvider>
    <MainPages onNewTeam={() => {}} libraryImportIntent={0} onSignIn={() => {}} />
    <TopBarOutlet owner="destination:changes-review" fallback={{ place: 'Fallback', more: () => null }} />
  </TopBarProvider></StoreProvider>))
  act(() => store.showView('changes'))
  const docked = dockViews(store.getSnapshot().workbench.right)[0]
  expect(docked).toBeTruthy()
  act(() => store.focusView(docked!.id))
  expect(store.getSnapshot().workbench.focus).toBe(docked!.id)

  const takers: boolean[] = []
  const listen = (event: Event) => {
    // The composer's own predicate, the one `useIsFocusedPane` answers with:
    // it takes the hand-over only while its pane holds the focus.
    const { workbench } = store.getSnapshot()
    const taken = isFocusedPane({ paneId: workbench.main.focused, view: review.returnTo, sessionKey: null }, workbench)
    takers.push(taken)
    if (taken) (event as CustomEvent<{ onReceived: () => void }>).detail.onReceived()
  }
  window.addEventListener('harnessdesk:compose', listen)
  try {
    const button = [...container.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === 'Revise this hunk…')!
    await act(async () => button.click())
    expect(takers.length).toBeGreaterThan(0)
    expect(takers.at(-1)).toBe(true)
    expect(store.getSnapshot().workbench.focus ?? null).toBeNull()
    expect(store.getSnapshot().workbench.navigation.current).toEqual({ kind: 'work', view: review.returnTo })
  } finally { window.removeEventListener('harnessdesk:compose', listen) }
})
