import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type RefObject } from 'react'

/**
 * A message box nobody writes in rests as one line (docs/decisions.md, "A box
 * nobody writes in is one line").
 *
 * It opens by a press anywhere in it but its one coin, and by the first letter,
 * a paste or a drop: whatever puts something in it. It stays open while it holds
 * something, and while the person is at it, at what stands over it or in a menu
 * of either. It rests again once they are somewhere else, or once what they
 * wrote was sent (`sent`); the keyboard stays in it then, so the next letter
 * opens it again. Having the keyboard alone does not open it: a chat that opens
 * gives it to the box.
 *
 * It never changes its height under a pointer that is down: what stands over it
 * would move before the press was over, and the press would land beside it.
 *
 * The field is the same element at rest and open, so an input method, the
 * caret and a letter typed on a card above it (`typed-words`) all land in it.
 */
export interface ComposerRest {
  readonly resting: boolean
  /** Opens the box without the keyboard, for a menu of its own that is about to open. */
  readonly wake: () => void
  /** What was in it has gone out: it rests, whatever the person does next. */
  readonly sent: () => void
  /** For `ComposerShell`. */
  readonly shell: {
    readonly ref: RefObject<HTMLDivElement | null>
    readonly resting: boolean
    readonly onMouseDown: (event: MouseEvent<HTMLDivElement>) => void
    readonly onClick: (event: MouseEvent<HTMLDivElement>) => void
  }
}

/* What has the keyboard while the person is still at the box: its own menus and dialogs stand outside it. */
const OVER = '[role="menu"], [role="listbox"], [role="dialog"], [role="alertdialog"], [data-slot="popover-surface"]'
/** The box with what stands over it. */
const DOCK = '[data-slot="conversation-dock"], [data-shared-composer], [data-slot="composer-dock"]'
/** The second half of a double press, on what has just come under the pointer. */
const OPENING_MS = 400

export const useComposerRest = ({ may, holds, chat, shell: given }: {
  /** Whether this box rests at all: a new chat's box is open, and so is one that says why nothing can be typed. */
  readonly may: boolean
  /** Whether something is in it that a send would take, or an open list. */
  readonly holds: boolean
  /** Which chat it writes to. Another chat's box starts at rest. */
  readonly chat: string | null
  readonly shell?: RefObject<HTMLDivElement | null>
}): ComposerRest => {
  const own = useRef<HTMLDivElement>(null), ref = given ?? own
  /** The chat it is open in. */
  const [asked, setAsked] = useState<string | null | undefined>(undefined)
  const open = asked === chat && asked !== undefined
  const resting = may && !holds && !open
  const wake = useCallback(() => setAsked(chat), [chat])
  const sent = useCallback(() => setAsked(undefined), [])

  useLayoutEffect(() => () => setAsked(undefined), [chat])
  const last = useRef(chat)
  useLayoutEffect(() => {
    // In the first drawing of another chat the words are still the last one's.
    const same = last.current === chat
    last.current = chat
    if (same && holds && !open) setAsked(chat)
  })

  useEffect(() => {
    if (!open || holds) return
    const dock = ref.current?.closest('[data-slot="conversation-dock"], [data-shared-composer]') ?? ref.current?.closest(DOCK) ?? ref.current
    let timer: ReturnType<typeof setTimeout> | undefined
    let down = false
    /** The last press was on the box or on something over it. */
    let here = false
    const look = (): void => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        const at = document.activeElement
        if (down || here || !dock || dock.contains(at) || ref.current?.querySelector('[aria-expanded="true"]') || at?.closest(OVER)) return
        setAsked(undefined)
      })
    }
    const press = (event: Event): void => {
      down = true
      const on = event.target instanceof Element ? event.target : null
      here = Boolean(on && (dock?.contains(on) || on.closest(OVER)))
    }
    // The click is delivered before the look is.
    const release = (): void => { down = false; look() }
    const moved = (event: Event): void => {
      if (!down && event.target instanceof Node && !dock?.contains(event.target)) here = false
      look()
    }
    document.addEventListener('pointerdown', press, true)
    for (const type of ['pointerup', 'pointercancel'] as const) document.addEventListener(type, release, true)
    window.addEventListener('blur', release)
    for (const type of ['focusin', 'focusout'] as const) document.addEventListener(type, moved, true)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('pointerdown', press, true)
      for (const type of ['pointerup', 'pointercancel'] as const) document.removeEventListener(type, release, true)
      window.removeEventListener('blur', release)
      for (const type of ['focusin', 'focusout'] as const) document.removeEventListener(type, moved, true)
    }
  }, [open, holds, ref])

  /* The second half of a double press on Send falls on a box that has just come to rest. It opens nothing, and leaves
     the keyboard where it is. */
  const onMouseDown = (event: MouseEvent<HTMLDivElement>): void => { if (resting && event.detail > 1) event.preventDefault() }
  const onClick = (event: MouseEvent<HTMLDivElement>): void => {
    const box = ref.current
    if (!resting || event.detail > 1 || !box || (event.target as Element).closest('[data-slot="composer-send"]')) return
    wake()
    box.dataset.opening = ''
    setTimeout(() => { delete box.dataset.opening }, OPENING_MS)
    box.querySelector<HTMLElement>('[data-slot="composer-text"]')?.focus({ preventScroll: true })
  }
  return { resting, wake, sent, shell: { ref, resting, onMouseDown, onClick } }
}

/** What a resting box asks for, without the hints about how to type it. */
export const restingWords = (placeholder: string): string => placeholder.split(' — ')[0]!

/* One canvas for the window: measuring words draws nothing. */
let pen: CanvasRenderingContext2D | null | undefined
const wide = (field: HTMLElement, words: string): number => {
  pen ??= document.createElement('canvas').getContext('2d')
  if (!pen) return 0
  pen.font = getComputedStyle(field).font
  return pen.measureText(words).width
}

/**
 * The words an empty box shows: its request, with the hints about how to type
 * it while they fit on the one line, open or narrow, and never cut within one.
 */
export const useComposerPrompt = (field: RefObject<HTMLTextAreaElement | null>, words: string, resting: boolean): string => {
  const [cramped, setCramped] = useState(false)
  useLayoutEffect(() => {
    const box = field.current
    if (!box || typeof ResizeObserver === 'undefined') return
    const look = (): void => {
      if (box.clientWidth === 0) return
      const css = getComputedStyle(box), start = Number.parseFloat(css.paddingLeft) || 0
      setCramped(wide(box, words) > box.clientWidth - start - (Number.parseFloat(css.paddingRight) || 0))
      // At rest the facts beside them give way before these words do.
      box.style.setProperty('--rest-words', `${Math.ceil(wide(box, restingWords(words)) + start)}px`)
    }
    look()
    const size = new ResizeObserver(look)
    size.observe(box)
    return () => size.disconnect()
  }, [field, words])
  return resting || cramped ? restingWords(words) : words
}

/** How long a just-shown Stop ignores the pointer: the tail of the click that sent. */
export const STOP_SETTLE_MS = 400

/**
 * For a Stop that takes Send's place. The second half of a double press on Send
 * is not meant for it: it stops nothing, and it leaves the keyboard in the
 * words, or the next space would press Stop. One that stands already when the
 * chat is opened can be pressed at once.
 */
export const useStopPress = (shown: boolean, stop: () => void, chat: string | null = null): {
  readonly onMouseDown: (event: MouseEvent) => void
  readonly onClick: (event: MouseEvent) => void
} => {
  const at = useRef(0), was = useRef({ shown, chat })
  useLayoutEffect(() => {
    if (shown && !was.current.shown && was.current.chat === chat) at.current = Date.now()
    was.current = { shown, chat }
  }, [shown, chat])
  const tail = (event: MouseEvent): boolean => event.detail > 1 || Date.now() - at.current < STOP_SETTLE_MS
  return {
    onMouseDown: event => { if (tail(event)) event.preventDefault() },
    onClick: event => { if (!tail(event)) stop() },
  }
}
