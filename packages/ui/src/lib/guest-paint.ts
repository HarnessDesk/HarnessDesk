/**
 * Lays one of the pane's `<webview>` tabs out where it can draw, for as long
 * as a screenshot of it takes.
 *
 * A conversation that is not on screen keeps its browser mounted but parked:
 * its layer is translated off the window or hidden. Chromium draws no frame
 * for a guest parked either way, so a screenshot of it never answers. The tab
 * cannot be moved in the document (a moved `<webview>` reloads its page), so
 * its own box is pinned to the window's corner and whatever parks its
 * ancestors is lifted. Everything lifted is made transparent and takes no
 * pointer: the person sees and clicks exactly what they did before. A tab
 * that is already on screen is left alone.
 */

/** What parks a box, or makes it the containing block of the pinned tab. */
const LIFTED = {
  transform: 'none',
  translate: 'none',
  filter: 'none',
  'backdrop-filter': 'none',
  perspective: 'none',
  contain: 'none',
  'container-type': 'normal',
  'will-change': 'auto',
  transition: 'none',
} as const

/** A longer capture than the shell ever waits for: a release that never came. */
const FORGOTTEN_MS = 30_000

/** Whether any of the element is drawn inside the window and everything that clips it. */
const onScreen = (element: HTMLElement): boolean => {
  if (getComputedStyle(element).visibility === 'hidden') return false
  const rect = element.getBoundingClientRect()
  let left = Math.max(rect.left, 0)
  let top = Math.max(rect.top, 0)
  let right = Math.min(rect.right, window.innerWidth)
  let bottom = Math.min(rect.bottom, window.innerHeight)
  for (let above = element.parentElement; above && above !== document.body; above = above.parentElement) {
    const style = getComputedStyle(above)
    if ([style.overflow, style.overflowX, style.overflowY].every((value) => !value || value === 'visible')) continue
    const clip = above.getBoundingClientRect()
    left = Math.max(left, clip.left)
    top = Math.max(top, clip.top)
    right = Math.min(right, clip.right)
    bottom = Math.min(bottom, clip.bottom)
  }
  return right - left >= 1 && bottom - top >= 1
}

/** Sets inline styles over whatever is there, and returns what puts them back. */
const override = (element: HTMLElement, styles: Readonly<Record<string, string>>): (() => void) => {
  const before = Object.keys(styles).map((name) =>
    [name, element.style.getPropertyValue(name), element.style.getPropertyPriority(name)] as const)
  for (const [name, value] of Object.entries(styles)) element.style.setProperty(name, value, 'important')
  return () => {
    for (const [name, value, priority] of before) {
      if (value) element.style.setProperty(name, value, priority)
      else element.style.removeProperty(name)
    }
  }
}

const idOf = (element: Element): number | null => {
  try {
    return (element as Element & { getWebContentsId(): number }).getWebContentsId()
  } catch {
    // A guest that has not attached yet has no id to be asked for.
    return null
  }
}

/** Null when there is nothing to move: no such tab, or one already on screen. */
export const layOutGuest = (webContentsId: number): (() => void) | null => {
  const guest = [...document.querySelectorAll<HTMLElement>('webview')].find((one) => idOf(one) === webContentsId)
  if (!guest || onScreen(guest)) return null
  const box = guest.closest<HTMLElement>('[role="tabpanel"]') ?? guest
  // Its size where it is parked, so the page does not reflow for its picture.
  const width = box.offsetWidth || window.innerWidth
  const height = box.offsetHeight || window.innerHeight
  const restore: (() => void)[] = []
  // Read every ancestor before touching any: lifting one moves the rest.
  const above: { element: HTMLElement; parked: boolean }[] = []
  for (let element = box.parentElement; element && element !== document.body; element = element.parentElement) {
    const style = getComputedStyle(element)
    const lifts = Object.entries(LIFTED).some(([name, none]) => {
      if (name === 'transition') return false
      const value = style.getPropertyValue(name)
      return Boolean(value) && value !== none
    })
    const parked = !onScreen(element)
    if (lifts || parked) above.push({ element, parked })
  }
  for (const { element, parked } of above) {
    restore.push(override(element, { ...LIFTED, ...(parked ? { opacity: '0', 'pointer-events': 'none' } : {}) }))
  }
  restore.push(override(box, {
    position: 'fixed',
    left: '0px',
    top: '0px',
    right: 'auto',
    bottom: 'auto',
    width: `${width}px`,
    height: `${height}px`,
    margin: '0px',
    opacity: '0',
    visibility: 'visible',
    'pointer-events': 'none',
    'z-index': '-1',
  }))
  return () => { for (const put of restore.reverse()) put() }
}

/**
 * The tabs held for a picture, one hold each, released by the shell or by time.
 * `hold` says whether it moved a tab, which then has to be painted where it is.
 */
export const guestPainter = (): { hold(webContentsId: number, on: boolean): boolean; releaseAll(): void } => {
  const held = new Map<number, () => void>()
  const release = (webContentsId: number): void => {
    held.get(webContentsId)?.()
    held.delete(webContentsId)
  }
  return {
    hold(webContentsId, on) {
      release(webContentsId)
      if (!on) return false
      const restore = layOutGuest(webContentsId)
      if (!restore) return false
      const forgotten = setTimeout(() => release(webContentsId), FORGOTTEN_MS)
      held.set(webContentsId, () => {
        clearTimeout(forgotten)
        restore()
      })
      return true
    },
    releaseAll() {
      for (const webContentsId of [...held.keys()]) release(webContentsId)
    },
  }
}
