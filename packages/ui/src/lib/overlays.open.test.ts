import { afterEach, expect, it } from 'vitest'
import { overlayOpen } from './overlays'

afterEach(() => { document.body.innerHTML = '' })
const add = (html: string) => { document.body.insertAdjacentHTML('beforeend', html) }

it('is false with nothing open', () => { expect(overlayOpen()).toBe(false) })
it('is true for a dialog, an alert dialog, a modal and a menu', () => {
  for (const html of ['<div role="dialog"></div>', '<div role="alertdialog"></div>', '<div aria-modal="true"></div>', '<div role="menu"></div>']) {
    document.body.innerHTML = ''; add(html)
    expect(overlayOpen(), html).toBe(true)
  }
})
it('does not count a hidden, inert or aria-hidden dialog, or the floating sidebar', () => {
  add('<div hidden><div role="dialog"></div></div><div inert><div role="menu"></div></div><div aria-hidden="true" role="dialog"></div><div data-floating role="dialog"></div>')
  expect(overlayOpen()).toBe(false)
  add('<div role="dialog"></div>')
  expect(overlayOpen()).toBe(true)
})
