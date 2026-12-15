import { describe, expect, it } from 'vitest'

import { focusComposer, handOverToComposer, joinBlock } from './compose'

describe('handing a message to the composer', () => {
  it('is acknowledged the moment a composer is listening', async () => {
    let got: unknown = null
    const listener = (event: Event): void => {
      const detail = (event as CustomEvent<{ text: string; onReceived?: () => void }>).detail
      got = detail.text
      detail.onReceived?.()
    }
    window.addEventListener('harnessdesk:compose', listener)
    try {
      expect(await handOverToComposer({ text: 'hello' })).toBe(true)
      expect(got).toBe('hello')
    } finally {
      window.removeEventListener('harnessdesk:compose', listener)
    }
  })

  it('keeps asking for a few frames, then says nobody took it', async () => {
    // A composer that only turns up after a couple of frames — the effect
    // that registers its listener has not run yet.
    let dispatches = 0
    let late: ((event: Event) => void) | null = null
    const counter = (): void => {
      dispatches += 1
    }
    window.addEventListener('harnessdesk:compose', counter)
    const promise = handOverToComposer({ text: 'late' }, { frames: 8 })
    setTimeout(() => {
      late = (event: Event): void => {
        ;(event as CustomEvent<{ onReceived?: () => void }>).detail.onReceived?.()
      }
      window.addEventListener('harnessdesk:compose', late)
    }, 30)
    try {
      expect(await promise).toBe(true)
      expect(dispatches).toBeGreaterThan(1)
    } finally {
      window.removeEventListener('harnessdesk:compose', counter)
      if (late) window.removeEventListener('harnessdesk:compose', late)
    }
    expect(await handOverToComposer({ text: 'nobody' }, { frames: 3 })).toBe(false)
  })

  it('stops offering a request that no longer stands, before any composer can take it', async () => {
    let dispatches = 0
    let standing = true
    const counter = (): void => {
      dispatches += 1
      standing = false
    }
    window.addEventListener('harnessdesk:compose', counter)
    try {
      expect(await handOverToComposer({ text: 'overtaken' }, { frames: 8, live: () => standing })).toBe(false)
      expect(dispatches).toBe(1)
    } finally {
      window.removeEventListener('harnessdesk:compose', counter)
    }
  })
})

describe('going back to the message box (⌘J)', () => {
  it('focuses the focused pane’s composer, never one a page or a hidden layer covers', () => {
    document.body.innerHTML = `
      <div data-hidden=""><div data-pane-id="a"><textarea data-slot="composer-text" id="covered"></textarea></div></div>
      <div data-pane-id="b"><textarea data-slot="composer-text" id="other"></textarea></div>
      <div data-pane-id="c"><textarea data-slot="composer-text" id="focused"></textarea></div>
      <div data-terminal-frame=""><textarea id="shell"></textarea></div>`
    document.getElementById('shell')!.focus()
    expect(focusComposer('c')).toBe(true)
    expect(document.activeElement?.id).toBe('focused')
    // The focused pane is covered: the first composer on screen takes it.
    expect(focusComposer('a')).toBe(true)
    expect(document.activeElement?.id).toBe('other')
    document.body.innerHTML = '<div inert=""><textarea data-slot="composer-text"></textarea></div>'
    expect(focusComposer(null)).toBe(false)
    document.body.innerHTML = ''
  })
})

it('joins a block after a blank line however the draft ends', () => {
  expect(joinBlock('', '> a\n\n')).toBe('> a\n\n')
  expect(joinBlock('hi', '> a\n\n')).toBe('hi\n\n> a\n\n')
  expect(joinBlock('hi\n', '> a\n\n')).toBe('hi\n\n> a\n\n')
  expect(joinBlock('hi\n\n', '> a\n\n')).toBe('hi\n\n> a\n\n')
})
