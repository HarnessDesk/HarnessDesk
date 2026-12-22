/** Values handed to xterm, which cannot resolve CSS variables on its canvas. */
export type TerminalAppearance = {
  readonly fontFamily: string
  readonly theme: {
    readonly background: string
    readonly foreground: string
    readonly cursor: string
    readonly selectionBackground: string
  }
  /** The find highlight, as xterm's search decorations take it. */
  readonly find: TerminalFindColors
}

/** Translate the resolved One UI System foundation into xterm options. */
export const terminalAppearance = (root: Element = document.body): TerminalAppearance => {
  const style = getComputedStyle(root)
  const read = (name: string, fallback: string): string =>
    style.getPropertyValue(name).trim() || fallback
  const codeFace = read('--hd-font-code', 'Menlo, monospace')
  return {
    fontFamily: `${codeFace}, Menlo, monospace`,
    theme: {
      background: read('--hd-surface-fill', '#ffffff'),
      foreground: read('--hd-foreground', '#1f1f1f'),
      cursor: read('--hd-accent', '#5676e8'),
      selectionBackground: read('--hd-accent-dim', 'rgba(86, 118, 232, 0.2)'),
    },
    find: findColors(root),
  }
}

/** The colours xterm's search decorations take: `#RRGGBB` only, no alpha. */
export type TerminalFindColors = {
  readonly matchBackground: string
  readonly matchOverviewRuler: string
  readonly activeMatchBackground: string
  readonly activeMatchBorder: string
  readonly activeMatchColorOverviewRuler: string
}

type Rgba = readonly [number, number, number, number]

/** `#rgb`, `#rrggbb`, `rgb(…)` or `rgba(…)`, whatever the computed style gave. */
const parseColor = (value: string): Rgba | null => {
  const text = value.trim().toLowerCase()
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(text)?.[1]
  if (hex) {
    const full = hex.length === 3 ? [...hex].map((digit) => digit + digit).join('') : hex
    const channel = (at: number): number => Number.parseInt(full.slice(at, at + 2), 16)
    return [channel(0), channel(2), channel(4), 1]
  }
  const parts = /^rgba?\(([^)]+)\)$/.exec(text)?.[1]?.split(/[\s,/]+/).filter(Boolean)
  if (!parts || parts.length < 3) return null
  const [r, g, b, a] = parts.map((part) => part.endsWith('%') ? Number.parseFloat(part) / 100 : Number.parseFloat(part))
  if ([r, g, b].some((channel) => channel === undefined || Number.isNaN(channel))) return null
  return [r!, g!, b!, a === undefined || Number.isNaN(a) ? 1 : a]
}

/** A colour as the browser resolves it: a token may be a `var()` chain or a name. */
const resolveColor = (value: string, root: Element): Rgba | null => {
  const direct = parseColor(value)
  if (direct || !value) return direct
  const probe = document.createElement('span')
  probe.style.color = value
  root.appendChild(probe)
  const resolved = getComputedStyle(probe).color
  probe.remove()
  return parseColor(resolved)
}

const hexOf = ([r, g, b]: Rgba): string =>
  `#${[r, g, b].map((channel) => Math.round(Math.min(255, Math.max(0, channel))).toString(16).padStart(2, '0')).join('')}`

/** `color` laid over `ground` at `weight` of its own alpha: the flat colour the eye sees. */
const over = (color: Rgba, ground: Rgba, weight: number): Rgba => {
  const alpha = color[3] * weight
  const mix = (at: 0 | 1 | 2): number => color[at] * alpha + ground[at] * (1 - alpha)
  return [mix(0), mix(1), mix(2), 1]
}

/**
 * The find highlight, from the same warning tokens a conversation's find
 * paints with, flattened onto the terminal's own ground because xterm draws
 * decorations as opaque cells. Every match is the faint wash; the current one
 * is a stronger wash with a full-strength edge, so the shell's own text stays
 * readable on it in either theme.
 */
const findColors = (root: Element): TerminalFindColors => {
  const style = getComputedStyle(root)
  const read = (name: string, fallback: string): Rgba =>
    resolveColor(style.getPropertyValue(name).trim(), root) ?? parseColor(fallback)!
  const ground = over(read('--hd-surface-fill', '#ffffff'), [255, 255, 255, 1], 1)
  const warning = read('--hd-warning', '#f0a51b')
  const match = hexOf(over(warning, ground, 0.22))
  const active = hexOf(over(warning, ground, 0.5))
  const edge = hexOf(over(warning, ground, 1))
  return {
    matchBackground: match,
    matchOverviewRuler: match,
    activeMatchBackground: active,
    activeMatchBorder: edge,
    activeMatchColorOverviewRuler: edge,
  }
}
