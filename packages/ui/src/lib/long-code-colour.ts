import { loadCodeTokenizer, type CodeTokenizer } from './highlight'

let nextHighlight = 0

/**
 * Give visible pieces colour without touching their text nodes. Find, native
 * selection and copying can keep their ranges even while colour arrives.
 */
export const colourLongCode = (code: HTMLElement, dark: boolean): (() => void) | undefined => {
  const language = code.dataset.longCode
  const registry = globalThis.CSS?.highlights
  if (!language || !registry || typeof Highlight !== 'function' ||
    typeof IntersectionObserver !== 'function' || typeof requestIdleCallback !== 'function') return

  const palettes = new Map<string, Highlight>()
  const names: string[] = []
  const colours = document.createElement('style')
  const tokenized = new Map<Element, ReturnType<CodeTokenizer>>()
  const visible = new Set<Element>()
  const painted = new Map<Element, [Highlight, Range][]>()
  let disposed = false
  let idle = 0

  const paint = (chunk: Element) => {
    const tokens = tokenized.get(chunk)
    const text = chunk.firstChild
    if (!tokens || !text || painted.has(chunk)) return
    const ranges: [Highlight, Range][] = []
    for (const line of tokens) {
      for (const { color, content, offset } of line) {
        if (!color || !/^#[0-9a-f]{6}$/i.test(color) || !content.trim()) continue
        let highlight = palettes.get(color)
        if (!highlight) {
          const name = `hd-code-${nextHighlight++}`
          highlight = new Highlight()
          highlight.priority = -1
          palettes.set(color, highlight)
          names.push(name)
          if (!colours.isConnected) document.head.append(colours)
          colours.sheet?.insertRule(`::highlight(${name}) { color: ${color}; }`)
          registry.set(name, highlight)
        }
        const range = document.createRange()
        range.setStart(text, offset)
        range.setEnd(text, offset + content.length)
        highlight.add(range)
        ranges.push([highlight, range])
      }
    }
    painted.set(chunk, ranges)
  }

  const chunks = Array.from(code.children)
  let tokenize: CodeTokenizer | null = null
  let index = 0
  let furthest = -1
  const schedule = () => {
    const colour = tokenize
    if (disposed || idle || !colour || index > furthest) return
    idle = requestIdleCallback(() => {
      idle = 0
      if (!code.isConnected) return
      const stop = performance.now() + 5
      try {
        do {
          const chunk = chunks[index++]!
          tokenized.set(chunk, colour(chunk.textContent ?? ''))
          if (visible.has(chunk)) paint(chunk)
        } while (index <= furthest && performance.now() < stop)
      } catch {
        return // Plain code already contains the entire source.
      }
      schedule()
    }, { timeout: 32 })
  }

  const observer = new IntersectionObserver(entries => {
    if (disposed) return
    for (const entry of entries) {
      const chunk = entry.target
      if (entry.isIntersecting) {
        visible.add(chunk)
        furthest = Math.max(furthest, chunks.indexOf(chunk))
        paint(chunk)
      } else {
        visible.delete(chunk)
        for (const [highlight, range] of painted.get(chunk) ?? []) highlight.delete(range)
        painted.delete(chunk)
      }
    }
    schedule()
  }, { root: code.closest('[data-transcript]'), rootMargin: '240px 0px' })
  chunks.forEach(chunk => observer.observe(chunk))
  void loadCodeTokenizer(language, dark).then(loaded => {
    tokenize = loaded
    schedule()
  }).catch(() => {})

  return () => {
    disposed = true
    cancelIdleCallback(idle)
    observer.disconnect()
    for (const name of names) registry.delete(name)
    colours.remove()
  }
}
