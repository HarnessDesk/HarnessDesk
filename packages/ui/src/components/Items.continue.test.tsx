import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { CONTINUE_STOPPED_SOURCE, continueStoppedTurnContent, itemId, recordDeskInput, type ThreadItem } from '@harnessdesk/protocol'
import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppStore } from '../state/store'
import { ItemView } from './Items'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let container: HTMLDivElement
let root: Root
beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

it('Continue after a stop reads "Continue" in the person\'s bubble; the resume request stays folded', () => {
  const snapshot = emptySnapshot()
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore
  // As the host records it: the desk marks the typed part as having no prefix.
  const item = { id: itemId('u1'), type: 'userMessage', content: recordDeskInput(continueStoppedTurnContent('1. Lanterns glow over the bay')) } as ThreadItem
  act(() => root.render(<StoreProvider store={store}><ItemView item={item} /></StoreProvider>))
  const text = container.textContent ?? ''
  expect(text).toContain('Continue')
  expect(text).toContain(CONTINUE_STOPPED_SOURCE)
  expect(text).not.toContain('Lanterns glow')
  expect(text).not.toContain('do not start over')
})
