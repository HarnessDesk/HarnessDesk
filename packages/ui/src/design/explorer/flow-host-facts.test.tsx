import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it } from 'vitest'
import { COMPOSITION_BOARDS } from './boards-compositions'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

it('lets the person try a pending Flow decision and reset the example', () => {
  const host = document.createElement('div')
  const root = createRoot(host)
  const button = (label: string) => Array.from(host.querySelectorAll('button')).find(one => one.textContent === label)
  try {
    act(() => root.render(COMPOSITION_BOARDS.find(board => board.id === 'flow-host-facts')!.render()))
    for (const label of ['Allow once', 'Refuse', 'From now on']) expect(button(label)).toBeDefined()
    act(() => button('Refuse')!.click())
    expect(button('Allow once')).toBeUndefined()
    expect(host.textContent).toContain('Refused')
    act(() => button('Reset example')!.click())
    expect(button('Allow once')).toBeDefined()
  } finally { act(() => root.unmount()) }
})
