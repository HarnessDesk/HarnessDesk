/** CSS pixels, per axis. Bound the guest surface even when it is fitted down. */
export const MAX_BROWSER_PAGE_DIMENSION = 4096

export interface BrowserPageSize {
  readonly width: number
  readonly height: number
}

export interface BrowserViewport extends BrowserPageSize {
  /** The compositor fit in the pane, when this page is embedded. */
  readonly scale?: number
}

export const isBrowserPageDimension = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_BROWSER_PAGE_DIMENSION

export const readBrowserPageSize = (value: unknown): BrowserPageSize | undefined => {
  if (typeof value !== 'object' || value === null) return
  const { width, height } = value as Partial<BrowserPageSize>
  if (isBrowserPageDimension(width) && isBrowserPageDimension(height)) return { width, height }
}
