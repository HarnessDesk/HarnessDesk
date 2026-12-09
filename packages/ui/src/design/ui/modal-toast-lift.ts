import { useCallback, useRef } from 'react'

import { setModalToastLift } from './composer-toast-offset'

/**
 * Open dialogs, measured for the result stack. Sonner draws its stack at the
 * window's bottom right, above every overlay, so a toast raised before a
 * palette opened sat over the palette's footer and cut its hints short. Each
 * open dialog reports where its footer begins, and the stack stands above
 * the highest one whose width it shares; a dialog the stack is clear of
 * beside it lifts nothing.
 */
const surfaces = new Set<HTMLElement>()
let resize: ResizeObserver | undefined

const FOOTER = '[data-slot="dialog-footer"], [data-slot="command-palette-footer"]'

export const publishModalToastLift = (): void => {
  let lift = 0
  const stack = document.querySelector<HTMLElement>('[data-sonner-toaster][data-y-position="bottom"]')?.getBoundingClientRect()
  for (const surface of surfaces) {
    const rect = surface.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) continue
    if (stack && stack.width > 0 && (rect.right <= stack.left || rect.left >= stack.right)) continue
    const footers = surface.querySelectorAll<HTMLElement>(FOOTER)
    const edge = footers.length > 0 ? footers[footers.length - 1]!.getBoundingClientRect().top : rect.bottom
    lift = Math.max(lift, window.innerHeight - edge)
  }
  setModalToastLift(lift)
}

const settle = (): void => publishModalToastLift()
// Transition and animation events bubble: only the surface's own end moves it.
const settleOwn = (event: Event): void => {
  if (event.target === event.currentTarget) settle()
}

/** A callback ref for a dialog's surface: registered while it is mounted. */
export const useModalToastLift = (): ((node: HTMLElement | null) => void) => {
  const current = useRef<HTMLElement | null>(null)
  return useCallback((node: HTMLElement | null) => {
    const previous = current.current
    if (previous && previous !== node) {
      surfaces.delete(previous)
      resize?.unobserve(previous)
      previous.removeEventListener('transitionend', settleOwn)
      previous.removeEventListener('animationend', settleOwn)
      if (surfaces.size === 0) {
        resize?.disconnect()
        resize = undefined
        window.removeEventListener('resize', settle)
      }
    }
    current.current = node
    if (node && node !== previous) {
      if (!resize && typeof ResizeObserver !== 'undefined') {
        resize = new ResizeObserver(settle)
        window.addEventListener('resize', settle)
      }
      surfaces.add(node)
      resize?.observe(node)
      // The surface opens with a scale; measure again once it has landed.
      node.addEventListener('transitionend', settleOwn)
      node.addEventListener('animationend', settleOwn)
    }
    publishModalToastLift()
  }, [])
}
