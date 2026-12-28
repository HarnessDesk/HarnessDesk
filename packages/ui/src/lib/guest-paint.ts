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
 * that is already on screen is left alone, and so is every ancestor that is
 * not itself parking it.
 *
 * Two tabs behind one closed panel share ancestors, and their pictures can be
 * taken at once. So a lift belongs to the element, not to the hold that made
 * it: it is counted, the element's own values are kept until the last hold
 * goes, and what parks a tab is judged with every lift set aside.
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

/** One element's styles while any hold wants it lifted. */
type Lift = {
  holds: number
  readonly styles: Readonly<Record<string, string>>
  /** What the element said for itself, before the first hold. */
  readonly own: readonly (readonly [name: string, value: string, priority: string])[]
}

const liftOf = (element: HTMLElement, styles: Readonly<Record<string, string>>): Lift => ({
  holds: 0,
  styles,
  own: Object.keys(styles).map((name) =>
    [name, element.style.getPropertyValue(name), element.style.getPropertyPriority(name)] as const),
})

const put = (element: HTMLElement, lift: Lift): void => {
  for (const [name, value] of Object.entries(lift.styles)) element.style.setProperty(name, value, 'important')
}

/** Puts the element's own values back, but for the names in `keep`. */
const takeBack = (element: HTMLElement, lift: Lift, keep?: string): void => {
  for (const [name, value, priority] of lift.own) {
    if (name === keep) continue
    if (value) element.style.setProperty(name, value, priority)
    else element.style.removeProperty(name)
  }
}

/** Whether an element hides what is inside it from being drawn. A box of no size that clips nothing does not. */
const parks = (element: HTMLElement): boolean => {
  const style = getComputedStyle(element)
  if (style.visibility === 'hidden') return true
  const rect = element.getBoundingClientRect()
  if (rect.width >= 1 && rect.height >= 1) return !onScreen(element)
  return [style.overflow, style.overflowX, style.overflowY].some((value) => Boolean(value) && value !== 'visible')
    || /paint|strict|content/.test(style.getPropertyValue('contain'))
}

const idOf = (element: Element): number | null => {
  try {
    return (element as Element & { getWebContentsId(): number }).getWebContentsId()
  } catch {
    // A guest that has not attached yet has no id to be asked for.
    return null
  }
}

const guestById = (id: number): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>('webview')].find(guest => idOf(guest) === id)

/** What to lift to draw this tab, read from the page as it is with nothing lifted. Null when nothing has to move. */
const liftsFor = (guest: HTMLElement): (readonly [HTMLElement, Readonly<Record<string, string>>])[] | null => {
  if (onScreen(guest)) return null
  const box = guest.closest<HTMLElement>('[role="tabpanel"]') ?? guest
  // Its size where it is parked, so the page does not reflow for its picture.
  const width = box.offsetWidth || window.innerWidth
  const height = box.offsetHeight || window.innerHeight
  const wanted: (readonly [HTMLElement, Readonly<Record<string, string>>])[] = []
  for (let element = box.parentElement; element && element !== document.body; element = element.parentElement) {
    if (parks(element)) wanted.push([element, { ...LIFTED, opacity: '0', 'pointer-events': 'none' }])
  }
  wanted.push([box, {
    position: 'fixed',
    left: '0px',
    top: '0px',
    right: 'auto',
    bottom: 'auto',
    width: `${width}px`,
    height: `${height}px`,
    opacity: '0',
    visibility: 'visible',
    'pointer-events': 'none',
    'z-index': '-1',
  }])
  return wanted
}

type Hold = { readonly guest: HTMLElement; readonly elements: readonly HTMLElement[]; readonly forgotten: ReturnType<typeof setTimeout> }

/**
 * The tabs held for a picture, one hold each, released by the shell, by time,
 * or when the tab or the page goes away. `hold` says whether the tab had to be
 * moved, which then has to be painted where it is.
 */
export const guestPainter = () => {
  const held = new Map<number, Hold>()
  const lifted = new Map<HTMLElement, Lift>()

  const release = (webContentsId: number): void => {
    const hold = held.get(webContentsId)
    if (!hold) return
    held.delete(webContentsId)
    clearTimeout(hold.forgotten)
    for (const element of hold.elements) {
      const lift = lifted.get(element)
      if (!lift || --lift.holds > 0) continue
      lifted.delete(element)
      // The transition last, after a style read: put back together, a parked layer would slide away.
      takeBack(element, lift, 'transition')
      void getComputedStyle(element).transform
      takeBack(element, lift)
    }
    if (held.size === 0) unwatch()
  }
  const releaseAll = (): void => {
    for (const webContentsId of [...held.keys()]) release(webContentsId)
  }
  // A closed tab or panel takes its guest with it, and no release may follow.
  const gone = new MutationObserver(() => {
    for (const [webContentsId, hold] of held) if (!hold.guest.isConnected) release(webContentsId)
  })
  const watch = (): void => {
    gone.observe(document.documentElement, { childList: true, subtree: true })
    window.addEventListener('pagehide', releaseAll)
  }
  const unwatch = (): void => {
    gone.disconnect()
    window.removeEventListener('pagehide', releaseAll)
  }

  return {
    placement(webContentsId: number): 'closed' | 'parked' | 'shown' {
      const guest = guestById(webContentsId)
      if (!guest) return 'closed'
      // A capture can temporarily lay a parked page out under the visible pane.
      for (let element: HTMLElement | null = guest; element; element = element.parentElement) {
        if (lifted.has(element)) return 'parked'
      }
      return onScreen(guest) ? 'shown' : 'parked'
    },
    hold(webContentsId: number, on: boolean): boolean {
      release(webContentsId)
      if (!on) return false
      const guest = guestById(webContentsId)
      if (!guest) return false
      // Set the other holds' lifts aside to read the page, then put them back,
      // all before anything is drawn. Their transitions stay off meanwhile.
      for (const [element, lift] of lifted) takeBack(element, lift, 'transition')
      let wanted: ReturnType<typeof liftsFor>
      try {
        wanted = liftsFor(guest)
      } finally {
        for (const [element, lift] of lifted) put(element, lift)
      }
      if (!wanted) return false
      for (const [element, styles] of wanted) {
        let lift = lifted.get(element)
        if (!lift) {
          lift = liftOf(element, styles)
          lifted.set(element, lift)
          put(element, lift)
        }
        lift.holds += 1
      }
      if (held.size === 0) watch()
      held.set(webContentsId, {
        guest,
        elements: wanted.map(([element]) => element),
        forgotten: setTimeout(() => release(webContentsId), FORGOTTEN_MS),
      })
      return true
    },
    releaseAll,
  }
}
