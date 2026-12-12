import { expect, it } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'

import conversationSource from '../components/Conversation.tsx?raw'
import teamActionsSource from '../components/TeamActions.tsx?raw'
import { selectOnFocus } from './select-on-focus'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

it('selects the whole name when the field takes focus', () => {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  act(() => root.render(<input defaultValue="Plan the launch" onFocus={selectOnFocus} autoFocus />))
  const input = host.querySelector('input')!
  expect([input.selectionStart, input.selectionEnd]).toEqual([0, 'Plan the launch'.length])
  act(() => root.unmount())
  host.remove()
})

it('is what the conversation and Team rename dialogs open with (#2352)', () => {
  for (const source of [conversationSource, teamActionsSource]) {
    expect(source).toMatch(/setRename\(event\.target\.value\)\} autoFocus onFocus=\{selectOnFocus\}/)
  }
})
