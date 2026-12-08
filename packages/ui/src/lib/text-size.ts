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
