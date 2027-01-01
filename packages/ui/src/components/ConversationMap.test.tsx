// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { itemId, turnId, type Turn } from '@harnessdesk/protocol'

import { ConversationMap } from './ConversationMap'

it('measures the gutter when scrolling first reveals a prompt', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const host = document.createElement('div')
  const scroller = document.createElement('div')
  scroller.innerHTML = '<div data-turn data-conversation-segment><div data-part><div></div></div></div>'
  const turnElement = scroller.firstElementChild!
  const item = turnElement.querySelector('[data-part] > div')!
  vi.spyOn(scroller, 'scrollHeight', 'get').mockReturnValue(900)
  vi.spyOn(scroller, 'clientHeight', 'get').mockReturnValue(300)
  vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 700, 300))
  vi.spyOn(item, 'getBoundingClientRect').mockReturnValue(new DOMRect(80, 0, 500, 100))
  const turnRect = vi.spyOn(turnElement, 'getBoundingClientRect').mockReturnValue(new DOMRect(80, -200, 500, 100))
  scroller.style.setProperty('--hd-space-1', '4px')
  scroller.style.setProperty('--hd-space-2', '8px')
  scroller.style.setProperty('--hd-space-3', '12px')
  scroller.style.setProperty('--hd-border-width', '1px')
  document.body.append(scroller, host)
  const root = createRoot(host)
  const turn: Turn = {
    id: turnId('turn'), status: 'completed', startedAt: 1, completedAt: 2,
    items: [
      { id: itemId('prompt'), type: 'userMessage', content: [{ type: 'text', text: 'Read this' }] },
      { id: itemId('answer'), type: 'assistantMessage', phase: 'final', text: 'The answer' },
    ],
  }
  try {
    const turns = [turn, ...Array.from({ length: 100 }, (_, index) =>
      ({ ...turn, id: turnId(`work-${index}`), items: [] }))]
    act(() => root.render(<ConversationMap turns={turns} scroll={{ current: scroller }} />))
    expect(host.querySelector('nav')).toBeNull()
    turnRect.mockReturnValue(new DOMRect(80, 0, 500, 100))
    act(() => scroller.dispatchEvent(new Event('scroll')))
    expect(host.querySelector('nav')).not.toBeNull()
  } finally {
    act(() => root.unmount())
    scroller.remove()
    host.remove()
    vi.unstubAllGlobals()
  }
})
