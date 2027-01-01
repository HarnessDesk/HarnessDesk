import { useLayoutEffect, useRef, useState } from 'react'

import { TYPING } from './typed-words'

const EVIDENCE = '[data-part="decision-evidence"]'

/** Where the first `count` lines of a part end. */
function linesEnd(part: HTMLElement, count: number): number {
  const rect = part.getBoundingClientRect()
  const style = getComputedStyle(part)
  const line = parseFloat(style.lineHeight) || 1.5 * parseFloat(style.fontSize)
  return rect.top + Math.min(rect.height - parseFloat(style.paddingBottom), parseFloat(style.paddingTop) + count * line)
}

/**
 * How far down the evidence goes what an open card must show with its answers.
 * A request that marks nothing has not said, so all of its evidence counts.
 */
function essentialBottom(evidence: HTMLElement): number {
  const start = evidence.getBoundingClientRect().top - evidence.scrollTop
  const parts = [...evidence.querySelectorAll<HTMLElement>('[data-approval-essential]')]
  if (parts.length === 0) return evidence.scrollHeight
  const first = new Set<string>()
  return Math.max(0, ...parts.map((part) => {
    const kind = part.dataset.approvalEssential!
    if (kind === 'title') return 0
    // The first file, and the first question with its choices, are what has to be in view of several.
    if (kind === 'diff' || kind === 'question') {
      if (first.has(kind)) return 0
      first.add(kind)
    }
    if (kind === 'command') return linesEnd(part, 2) - start
    if (kind === 'lines') return linesEnd(part, 4) - start
    if (kind === 'diff') {
      const rows = part.querySelectorAll('tr')
      const heading = rows[0]?.hasAttribute('data-current') ? 1 : 0
      const last = rows[Math.min(rows.length - 1, 3 + heading)]
      return (last ?? part).getBoundingClientRect().bottom - start
    }
    return part.getBoundingClientRect().bottom - start
  }))
}

/**
 * Fit the request in the space the conversation has after its other controls.
 * `compact` folds it to one line where what must be seen has no room. `unseen`
 * says that Review is open and its end was not in view yet: Review is there to
 * read all of it, so until then no answer that allows is the filled one or has a
 * key (`data-unseen`).
 *
 * A card somebody pressed or typed in never folds under their hand: where it
 * would, `open` gives it the pane, as Review does, until they go back. In a field
 * outside the card they are not at work in it any more, and it folds as any does.
 */
export function useApprovalRoom(card: HTMLElement | null, request: string, reviewing: boolean, open: () => void) {
  /** The request on the card that the person is at work in. */
  const engaged = useRef<string | null>(null)
  const read = useRef<string | null>(null)
  const grow = useRef(open)
  useLayoutEffect(() => { grow.current = open })
  useLayoutEffect(() => {
    if (!card) return
    const work = (): void => { engaged.current = request }
    for (const type of ['pointerdown', 'input'] as const) card.addEventListener(type, work)
    // A button pressed by key is a press too, such as the one that opens the reason's field.
    const click = (event: MouseEvent): void => { if (event.detail === 0) work() }
    card.addEventListener('click', click)
    const elsewhere = (event: FocusEvent): void => {
      if (event.target instanceof Element && event.target.closest(TYPING) && !card.contains(event.target)) engaged.current = null
    }
    window.addEventListener('focusin', elsewhere)
    return () => {
      window.removeEventListener('focusin', elsewhere)
      for (const type of ['pointerdown', 'input'] as const) card.removeEventListener(type, work)
      card.removeEventListener('click', click)
    }
  }, [card, request])
  const [compact, setCompact] = useState(false)
  const [unseen, setUnseen] = useState(false)
  useLayoutEffect(() => {
    const wrapper = card?.closest<HTMLElement>('[data-approval-room]')
    const dock = wrapper?.closest<HTMLElement>('[data-slot="conversation-dock"]')
    const shell = dock?.closest<HTMLElement>('[data-dock-in-flow]')
    if (!card || !wrapper || !dock || !shell || typeof ResizeObserver === 'undefined') return

    // What stands around the card is laid out by these (ConversationShell.module.css).
    const tile = shell.closest<HTMLElement>('[data-slot="side-by-side-tile"]')
    const around = tile ? [shell, dock, tile] : [shell, dock]
    shell.setAttribute('data-request', '')
    for (const one of around) one.toggleAttribute('data-request-reviewing', reviewing)
    const compacted = (compact: boolean): void => {
      wrapper.toggleAttribute('data-approval-compact', compact)
      shell.toggleAttribute('data-request-compact', compact)
    }
    let frame = 0
    const bars = dock.querySelector<HTMLElement>('[data-inset="bars"]')
    const evidence = card.querySelector<HTMLElement>(EVIDENCE)
    const summary = wrapper.querySelector<HTMLButtonElement>('[data-slot="approval-review"]')
    // Read from the start, but where the person was at work in it the place is theirs.
    if (evidence && !(read.current === request && engaged.current === request)) evidence.scrollTop = 0
    read.current = request
    let seen = 0
    const markOverflow = () => {
      seen = evidence ? Math.max(seen, evidence.scrollTop + evidence.clientHeight) : 0
      const left = reviewing && evidence !== null && evidence.scrollHeight > seen + 1
      card.toggleAttribute('data-unseen', left)
      setUnseen(left)
      card.toggleAttribute('data-more-evidence', Boolean(evidence && evidence.scrollHeight - evidence.clientHeight - evidence.scrollTop > 1))
    }
    const fit = () => {
      frame = 0
      const focused = document.activeElement
      const barsTop = bars?.scrollTop ?? 0
      const wasCompact = wrapper.hasAttribute('data-approval-compact')
      compacted(false)
      dock.removeAttribute('data-folded-bars')

      let needed = false
      if (!reviewing && shell.clientHeight > 0 && card.getClientRects().length) {
        const clipped = () => Boolean(evidence && evidence.scrollHeight > evidence.clientHeight + 1)
        const footer = card.querySelector('[data-part="decision-actions"]')
        const answersFit = () => !footer || footer.getBoundingClientRect().bottom <= card.getBoundingClientRect().bottom
        if (clipped() || !answersFit()) dock.setAttribute('data-folded-bars', '')
        const minimum = evidence && clipped() ? essentialBottom(evidence) : 0
        const fade = evidence ? parseFloat(getComputedStyle(evidence).getPropertyValue('--hd-space-2')) : 0
        needed = !answersFit() || Boolean(evidence && minimum && evidence.clientHeight < minimum + fade)
      }

      if (needed && engaged.current === request) {
        grow.current()
        return
      }
      compacted(needed)
      card.toggleAttribute('inert', needed)
      if (needed && bars?.clientHeight) {
        if (wasCompact) bars.scrollTop = barsTop
        else bars.scrollTop = bars.querySelector('[data-queue]') ? bars.scrollHeight : 0
      }
      setCompact(needed)
      if (needed && !wasCompact && card.contains(focused)) summary?.focus({ preventScroll: true })
      if (!needed && wasCompact && focused === summary && !reviewing) card.focus({ preventScroll: true })
      markOverflow()
    }
    const schedule = () => { if (!frame) frame = requestAnimationFrame(fit) }
    const size = new ResizeObserver(schedule)
    size.observe(shell)
    const observeContents = () => {
      for (const child of dock.children) {
        if (!child.contains(wrapper)) size.observe(child)
      }
      card.querySelectorAll('[data-approval-evidence-content], [data-part="decision-actions"], header, [data-slot="approval-deny-reason"]')
        .forEach(node => size.observe(node))
      schedule()
    }
    const edits = new MutationObserver(observeContents)
    edits.observe(dock, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-expanded'] })
    evidence?.addEventListener('scroll', markOverflow, { passive: true })
    observeContents()
    cancelAnimationFrame(frame)
    fit()
    return () => {
      cancelAnimationFrame(frame)
      size.disconnect()
      edits.disconnect()
      evidence?.removeEventListener('scroll', markOverflow)
      dock.removeAttribute('data-folded-bars')
      for (const name of ['data-request', 'data-request-compact']) shell.removeAttribute(name)
      for (const one of around) one.removeAttribute('data-request-reviewing')
    }
  }, [card, request, reviewing])
  /** The person went back: the card may fold again. */
  const leave = (): void => { engaged.current = null }
  return { compact, unseen, leave }
}
