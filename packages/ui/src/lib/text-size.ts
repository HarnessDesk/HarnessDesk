/**
 * How large the whole window draws, as a zoom factor.
 *
 * A zoom rather than bigger type tokens: the type scale, the row heights and
 * the composer's fold widths are all measured in the same pixels, and scaling
 * only the text would push words out of rows sized for the old ones. The
 * desktop shell zooms the page as Chromium's own ⌘+ would; the browser build
 * scales the document. The steps are the ones a browser offers.
 */
export const TEXT_SIZES = [0.8, 0.9, 1, 1.1, 1.25, 1.5] as const
export type TextSize = (typeof TEXT_SIZES)[number]
export const DEFAULT_TEXT_SIZE: TextSize = 1

export const isTextSize = (value: unknown): value is TextSize =>
  typeof value === 'number' && (TEXT_SIZES as readonly number[]).includes(value)

/** The next step up or down, holding at either end; 0 is the default. */
export const stepTextSize = (current: TextSize, direction: -1 | 0 | 1): TextSize => {
  if (direction === 0) return DEFAULT_TEXT_SIZE
  const index = TEXT_SIZES.indexOf(current)
  return TEXT_SIZES[Math.min(TEXT_SIZES.length - 1, Math.max(0, index + direction))]!
}

export const textSizeLabel = (size: TextSize): string =>
  size === DEFAULT_TEXT_SIZE ? 'Default' : `${Math.round(size * 100)}%`

/**
 * The last size this window drew at, kept in the renderer's own storage.
 *
 * Preferences arrive from the host after the first frame; reading the size
 * from there alone drew every launch at 100% and then jumped. The host copy
 * stays the one a backup carries; this one only spares the first paint.
 */
const CACHE_KEY = 'hd-text-size'

export const cachedTextSize = (): TextSize => {
  try {
    const kept = Number(globalThis.localStorage?.getItem(CACHE_KEY))
    return isTextSize(kept) ? kept : DEFAULT_TEXT_SIZE
  } catch {
    return DEFAULT_TEXT_SIZE
  }
}

export const cacheTextSize = (size: TextSize): void => {
  try {
    if (size === DEFAULT_TEXT_SIZE) globalThis.localStorage?.removeItem(CACHE_KEY)
    else globalThis.localStorage?.setItem(CACHE_KEY, String(size))
  } catch { /* Storage can be unavailable; the host copy still applies once loaded. */ }
}
