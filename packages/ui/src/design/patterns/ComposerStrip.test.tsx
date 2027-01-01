import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import css from './ComposerStrip.module.css?raw'
import { ComposerStrip } from './ComposerStrip'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLElement, root: Root
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove() })
const strip = () => host.querySelector<HTMLElement>('[data-slot="composer-strip"]')!

test('one line says what it is in full, and the rest of it is whole on hover', () => {
  const words = 'Retry the checkout call on a 502 and keep the original error for the person who reads it'
  act(() => root.render(<ComposerStrip name="Goal" words={words}><button>Clear</button></ComposerStrip>))
  expect(strip().textContent).toBe(`Goal${words}Clear`)
  const rest = [...strip().querySelectorAll('[data-slot="text"]')].at(-1)!
  expect(rest.getAttribute('title')).toBe(words)
  expect(rest.className).toContain('truncate')
})

test('a sentence that has to be read is not cut: the shell grows', () => {
  act(() => root.render(<ComposerStrip whole name="Message not sent." words="The agent is signed out." />))
  expect(strip().hasAttribute('data-whole')).toBe(true)
  expect(strip().querySelector('.truncate')).toBeNull()
})

test('every one of them has the one shell: a floor and not a height, one corner, the reading measure', () => {
  expect(css).toMatch(/\.line\s*\{[^}]*min-height:\s*var\(--line-h, var\(--hd-strip-h\)\)/)
  expect(css).toMatch(/\.strip\s*\{[^}]*border-radius:\s*var\(--hd-notice-radius\)/)
  expect(css).toMatch(/\.strip\s*\{[^}]*max-width:\s*var\(--box-measure, var\(--hd-column\)\)/)
})
