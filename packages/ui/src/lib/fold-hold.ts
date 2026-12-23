import { useLayoutEffect, useRef, useState, type RefObject } from 'react'

/**
 * Whether a transcript fold is in front of someone reading it: on screen in a
 * transcript the person has scrolled away from its end.
 *
 * A transcript that follows its end is not being read at any one place — the
 * newest line is, and it moves — so a fold there may close as its work ends.
 * One the person scrolled back to, with a fold in view, is: that fold closing
 * takes away the very lines they are reading, and the content under it jumps.
 */
export const beingRead = (node: HTMLElement | null): boolean => {
  const scroller = node?.closest<HTMLElement>('[data-live-transcript]')
  if (!node || !scroller || scroller.hasAttribute('data-following-end')) return false
  const box = node.getBoundingClientRect(), view = scroller.getBoundingClientRect()
  return box.bottom > view.top && box.top < view.bottom
}

/**
 * Keeps a fold that opened itself for running work open after the work ends,
 * where closing it would pull the page out from under its reader.
 *
 * The fold stays open for the one commit in which the work ends, so the
 * decision is made with it still drawn, and before paint (a layout effect):
 * held, when `keep` says its work went wrong or someone is reading it
 * (`beingRead`); otherwise it closes as it always has, and what sits above the
 * reader's viewport keeps its place by the browser's own scroll anchoring.
 * Work that starts again lets go of the hold, so the next end decides afresh.
 *
 * Attach bodyRef to the part that disappears. Keep a keyboard user's
 * place even when tabbing there did not scroll. A click can leave focus
 * on a row without a focus ring and should still allow it to fold.
 */
export const useSettledHold = (
  ref: RefObject<HTMLElement | null>,
  running: boolean,
  { auto, keep = false }: { readonly auto: boolean; readonly keep?: boolean },
) => {
  const bodyRef = useRef<HTMLDivElement>(null)
  const [was, setWas] = useState(running)
  const [settling, setSettling] = useState(false)
  const [held, setHeld] = useState(false)
  if (was !== running) {
    setWas(running)
    if (running) setHeld(false)
    else if (auto) setSettling(true)
  }
  useLayoutEffect(() => {
    if (!settling) return
    setSettling(false)
    const body = bodyRef.current
    const focused = body?.ownerDocument.activeElement
    if (keep || (focused && body?.contains(focused) && focused.matches(':focus-visible')) || beingRead(ref.current)) setHeld(true)
  }, [settling, keep, ref])
  return { held: settling || held, bodyRef }
}
