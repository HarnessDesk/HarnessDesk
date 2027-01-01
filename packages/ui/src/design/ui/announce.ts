/**
 * Tells a screen reader of something that came by itself, once.
 *
 * One region for the window, and it stands there before anything is said in it:
 * a region that comes with its words is not read. What is on the page says it to
 * everybody else, so the words here are for the ear alone, and leave again.
 */
const REGION = '[data-slot="announcer"]'
/** Long enough for the region to stand there first, and for the focus to have moved. */
const AFTER_MS = 200
const STAYS_MS = 10_000

const region = (): HTMLElement => {
  const there = document.querySelector<HTMLElement>(REGION)
  if (there) return there
  const made = document.createElement('div')
  made.dataset['slot'] = 'announcer'
  made.className = 'sr-only'
  // A log is polite, and reads what is added to it.
  made.setAttribute('role', 'log')
  return document.body.appendChild(made)
}

/** What has been told, by name. The newest are kept: a request answered long ago does not come back. */
const told = new Set<string>()
const KEPT = 200

/**
 * `name` is told once however often it is drawn. `read` says whether the focus
 * has read it already. Returns how to take it back while it has not been said.
 */
export const announceOnce = (name: string, words: string, read: () => boolean): (() => void) => {
  if (told.has(name)) return () => {}
  const into = region()
  const timer = setTimeout(() => {
    told.add(name)
    for (const old of told) { if (told.size <= KEPT) break; told.delete(old) }
    if (read()) return
    const line = document.createElement('p')
    line.textContent = words
    const at = into.isConnected ? into : region()
    at.appendChild(line)
    setTimeout(() => line.remove(), STAYS_MS)
  }, AFTER_MS)
  return () => clearTimeout(timer)
}
