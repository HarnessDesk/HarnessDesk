import { describe, expect, it, vi } from 'vitest'
import { closeFocused, type CloseFocusedStore } from './close-focused'

const fakeStore = (adjacent = false) => ({
  getSnapshot: () => ({ adjacentSession: adjacent ? { key: 'a' } : null, layout: { focused: 'pane-1' } }),
  closeAdjacentSession: vi.fn(),
  closeWorkToolTab: vi.fn(),
  closePane: vi.fn(),
}) satisfies CloseFocusedStore

const mount = (html: string): HTMLElement => {
  document.body.innerHTML = html
  return document.body
}

describe('⌘W closes what the keyboard is in', () => {
  it('closes the right panel tab, not the conversation, when focus is in a docked terminal', () => {
    mount('<main data-pane-id="pane-1"><textarea id="composer"></textarea></main><aside data-fixed-tool-frame=""><div class="xterm"><textarea id="term"></textarea></div></aside>')
    const store = fakeStore()
    expect(closeFocused(store, document.getElementById('term'))).toBe('tool')
    expect(store.closeWorkToolTab).toHaveBeenCalledOnce()
    expect(store.closePane).not.toHaveBeenCalled()
  })

  it('closes the adjacent conversation when that is what the right panel holds', () => {
    mount('<aside data-fixed-tool-frame=""><button id="inside">x</button></aside>')
    const store = fakeStore(true)
    expect(closeFocused(store, document.getElementById('inside'))).toBe('adjacent')
    expect(store.closeAdjacentSession).toHaveBeenCalledOnce()
    expect(store.closeWorkToolTab).not.toHaveBeenCalled()
  })

  it('closes the focused pane when focus is in the conversation', () => {
    mount('<main data-pane-id="pane-1"><textarea id="composer"></textarea></main><aside data-fixed-tool-frame=""></aside>')
    const store = fakeStore()
    expect(closeFocused(store, document.getElementById('composer'))).toBe('pane')
    expect(store.closePane).toHaveBeenCalledWith('pane-1')
  })

  it('treats a hidden, inert tool layer as not holding the keyboard', () => {
    mount('<aside data-fixed-tool-frame=""><div inert><button id="hidden">x</button></div></aside>')
    const store = fakeStore()
    expect(closeFocused(store, document.getElementById('hidden'))).toBe('pane')
    expect(closeFocused(store, null)).toBe('pane')
  })
})
