/**
 * Composer docks can live in separate panes, while Sonner lives beside them
 * at app level. Publish their greatest visible clearance on the app root (body)
 * so the floating stack clears every dock, including its inset from the window
 * bottom. Hidden, cached pages contribute no geometry. The gap remains a token.
 */
const docks = new Set<HTMLElement>()
let observer: ResizeObserver | undefined
let visibility: MutationObserver | undefined
let frame: number | undefined
/** How far an open dialog lifts the stack: to just above its footer (modal-toast-lift). */
let modalLift = 0

const publish = (): void => {
  let clearance = 0
  for (const dock of docks) {
    const rect = dock.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0 || getComputedStyle(dock).visibility === 'hidden') continue
    clearance = Math.max(clearance, window.innerHeight - rect.top)
  }
  // The composer's clearance stays the composer's own; the toast stands over
  // whichever of the two reaches higher.
  const lift = Math.max(clearance, modalLift)
  const value = lift > 0
    ? `calc(${lift}px + var(--hd-toast-gap))`
    : 'var(--hd-toast-gap)'
  const measured = `${clearance}px`
  if (document.body.style.getPropertyValue('--hd-composer-clearance') !== measured) {
    document.body.style.setProperty('--hd-composer-clearance', measured)
  }
  // Tokens live on body. Write only when changed so observing an ancestor's
  // style (including this one) cannot create a mutation-observer feedback loop.
  if (document.body.style.getPropertyValue('--hd-toast-bottom') !== value) {
    document.body.style.setProperty('--hd-toast-bottom', value)
  }
}

// Observer bursts during a pane drag need only one geometry read per frame.
const schedulePublish = (): void => {
  if (frame !== undefined) return
  frame = requestAnimationFrame(() => { frame = undefined; publish() })
}

// A newly shown toast needs current geometry before it is painted, even when
// the dock moved without any observable resize or attribute change.
export const refreshComposerToastOffset = (): void => {
  if (!docks.size) return
  if (frame !== undefined) cancelAnimationFrame(frame)
  frame = undefined
  publish()
}

// Retained work panes keep their size while hidden. Observe their ancestors'
// visibility attributes as well as size.
const watchVisibility = (): void => {
  visibility?.disconnect()
  for (const dock of docks) {
    for (let node: HTMLElement | null = dock; node && node !== document.documentElement; node = node.parentElement) {
      visibility?.observe(node, { attributes: true, attributeFilter: ['hidden', 'data-hidden', 'inert', 'class', 'style'] })
    }
  }
}

export const registerComposerDock = (dock: HTMLElement): (() => void) => {
  if (!observer) {
    observer = new ResizeObserver(schedulePublish)
    visibility = new MutationObserver(schedulePublish)
    window.addEventListener('resize', schedulePublish)
  }
  docks.add(dock)
  watchVisibility()
  observer.observe(dock, { box: 'border-box' })
  publish()
  return () => {
    observer?.unobserve(dock)
    docks.delete(dock)
    watchVisibility()
    publish()
    if (docks.size === 0) {
      observer?.disconnect()
      if (frame !== undefined) cancelAnimationFrame(frame)
      frame = undefined
      observer = undefined
      visibility = undefined
      window.removeEventListener('resize', schedulePublish)
    }
  }
}

/**
 * An open dialog's footer — its buttons, a palette's key hints — must stay
 * readable under a result raised before or while it is open (blind test
 * round 22). The dialog layer reports how far from the window's bottom that
 * footer begins; the stack stands above it.
 */
export const setModalToastLift = (lift: number): void => {
  const next = Math.max(0, Math.round(lift))
  if (next === modalLift) return
  modalLift = next
  publish()
}

/** Whether an open dialog holds the stack up, so the page lane under it is not re-measured. */
export const modalToastLifted = (): boolean => modalLift > 0
