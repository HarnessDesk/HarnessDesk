import {
  useCallback,
  useContext,
  createContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Lexer, Marked, Renderer, type TokenizerAndRendererExtension, type Tokens } from 'marked'

import { Button, CopyButton, Lightbox, RadioGroup, RadioGroupItem, Text, copyButtonIconMarkup, renderShellSlot } from '../design'
import { diagramAlt, hasDiagramColors, readDiagramPalette, supportsDiagram, type DiagramPalette } from '../lib/diagram-source'
import { ensureHighlighter, highlight, onHighlighterReady } from '../lib/highlight'
import { separateListReferences } from '../lib/markdown-list-references'
import { sanitizeHtml } from '../lib/sanitize'
import { tableToTsv } from '../lib/table-copy'
import { FindQueryContext, textMatches } from '../lib/transcript-find'
import { keepFocusVisible, transcriptKeyboardFocus } from '../lib/transcript-focus'
import { useStore } from '../state/context'
import { useTheme } from '../state/theme'
import { CopyIcon } from './Icons'
import styles from './Markdown.module.css'

/**
 * Assistant markdown.
 *
 * Agent output is not trusted input: it can contain anything the model or a tool
 * produced. Raw HTML is disabled at the parser, and the sanitiser below strips
 * anything that could execute or navigate somewhere unexpected — a transcript
 * must be safe to render even when the model was asked to output HTML.
 */

/**
 * Two parsers, and the difference is one option that matters a lot.
 *
 * `breaks: true` turns every single newline into a `<br>`. That is right for
 * an agent's output, which is streamed prose where a lone newline is meant as
 * a line break — without it, a model's carefully laid-out list runs together.
 *
 * It is wrong for a **file**. A `SKILL.md` is written by a person in an
 * editor and hard-wrapped at seventy or eighty columns, so every paragraph in
 * it contains newlines that mean nothing at all. Rendered with `breaks`, a
 * wrapped sentence comes out broken at the author's column width — which is
 * what the skill page showed the first time a real definition went through
 * it, and it reads as a bug in the document rather than in the renderer.
 */
/**
 * A bare address on a bracketed IPv6 host, as a link.
 *
 * GFM's autolink stops at the bracket, so the `http://[::1]:5173/` an agent
 * gives for a dev server bound to IPv6 came out as plain text: clicking it
 * did nothing, and the page had to be typed into the Browser pane by hand
 * (UX round 12-15). Read as a link, it opens there like any local address
 * (`loopbackUrl`). Trailing punctuation and emphasis marks stay text.
 */
export const bracketHostLink: TokenizerAndRendererExtension = {
  name: 'bracketHostLink',
  level: 'inline',
  start: (source: string) => /https?:\/\/\[/i.exec(source)?.index,
  tokenizer(source: string) {
    const match = /^https?:\/\/\[[0-9a-f:.]+\](?::\d{1,5})?(?:[/?#][^\s<>"'`]*)?/i.exec(source)
    if (!match) return undefined
    const raw = match[0].replace(/[.,;:!?)*_~]+$/, '')
    return { type: 'link', raw, href: raw, title: null, text: raw, tokens: [{ type: 'text', raw, text: raw, escaped: false }] }
  },
}

const marked = new Marked({ gfm: true, breaks: true, async: false }).use({ extensions: [bracketHostLink] })

/** The same GFM, reading newlines the way a Markdown file means them. */
const markedDocument = new Marked({ gfm: true, breaks: false, async: false }).use({ extensions: [bracketHostLink] })

const copiedTimers = new WeakMap<HTMLButtonElement, number>()

const closedDiagramSource = ({ lang, raw, text }: Tokens.Code): string | undefined => {
  if (lang?.trim().split(/\s+/, 1)[0]?.toLowerCase() !== 'mermaid') return undefined
  // Marked emits a code token even for an unclosed fence. A following
  // line stays outside a closed token and is absorbed by an open one.
  const probe = '\nDiagram fence probe'
  const next = Lexer.lex(raw + probe)[0]
  if (next?.type !== 'code' || next.raw.length >= raw.length + probe.length) return undefined
  return text || raw.trimEnd().split('\n').length > 2 ? `${text}\n` : text
}

const diagramViews = [
  { value: 'diagram', label: 'Diagram' },
  { value: 'code', label: 'Code' },
] as const

let diagramRenderer: Promise<typeof import('../lib/diagram-renderer')> | undefined
const loadDiagramRenderer = () => diagramRenderer ??= import('../lib/diagram-renderer').catch(error => {
  diagramRenderer = undefined
  throw error
})

const MarkdownDiagram = ({ source, dark, holdCode, onCopyError }: {
  source: string
  dark: boolean
  holdCode: boolean
  onCopyError: () => void
}) => {
  const plate = useRef<HTMLDivElement>(null)
  const query = useContext(FindQueryContext)
  const supported = supportsDiagram(source)
  const authored = hasDiagramColors(source)
  const [held, setHeld] = useState(holdCode)
  const restoreAfterFailure = useRef<(() => void) | undefined>(undefined)
  const [near, setNear] = useState(false)
  const visibleNow = useRef(false)
  const [view, setView] = useState<'diagram' | 'code'>('diagram')
  const [larger, setLarger] = useState(false)
  const [palette, setPalette] = useState<{ key: string; value: DiagramPalette }>()
  const [result, setResult] = useState<{ url?: string | null; title?: string }>()

  useEffect(() => {
    const element = plate.current
    if (!element || !supported || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(([entry]) => {
      const visible = Boolean(entry?.isIntersecting)
      visibleNow.current = visible
      setNear(visible)
      if (!visible) {
        setLarger(false)
        setResult(previous => previous?.url ? {} : previous)
      }
    }, { rootMargin: '240px' })
    observer.observe(element)
    return () => observer.disconnect()
  }, [supported])

  useEffect(() => {
    const element = plate.current
    if (!supported || !element || !near) return
    let watching = true
    const read = () => {
      if (!watching) return
      const value = readDiagramPalette(element, dark, authored)
      const key = JSON.stringify(value)
      setPalette(previous => previous?.key === key ? previous : { key, value })
    }
    const observer = new MutationObserver(read)
    queueMicrotask(read)
    observer.observe(document.body, { attributes: true })
    observer.observe(document.documentElement, { attributes: true })
    return () => { watching = false; observer.disconnect() }
  }, [dark, near, supported, authored])

  useEffect(() => {
    if (!supported || !near || !palette) return
    const controller = new AbortController()
    const { signal } = controller
    const finish = (image: { url: string; title?: string } | null) => {
      if (signal.aborted || !visibleNow.current) return
      if (!image && plate.current?.hasAttribute('data-diagram-held')) {
        const markdown = plate.current?.closest<HTMLElement>('[data-slot="markdown"]')
        if (markdown) restoreAfterFailure.current = keepReadingPosition(markdown)
      }
      setResult(image ?? { url: null })
    }
    void loadDiagramRenderer()
      .then(({ renderDiagram }) => {
        signal.throwIfAborted()
        return visibleNow.current ? renderDiagram(source, palette.value, signal) : null
      })
      .then(finish, () => finish(null))
    return () => controller.abort()
  }, [near, palette, source, supported])

  useEffect(() => {
    const element = plate.current
    if (!held || !element || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(([entry]) => {
      if (entry && !entry.isIntersecting) setHeld(false)
    }, { root: element.closest('[data-transcript]') })
    observer.observe(element)
    return () => observer.disconnect()
  }, [held])

  const shownView = held || textMatches(source, query) ? 'code' : view
  const url = result?.url
  const failed = !supported || url === null
  useLayoutEffect(() => {
    if (failed) restoreAfterFailure.current?.()
    restoreAfterFailure.current = undefined
  }, [failed])
  const drawing = near && url && shownView === 'diagram'
  const alt = diagramAlt(source, result?.title)
  const failure = failed && <Text as="div" role="muted" className={styles.diagramFailure}>This diagram could not be drawn.</Text>

  return (
    <div ref={plate} className={`${styles.codeBlock} ${styles.diagramPlate}`} data-code-block="" data-diagram-held={held ? '' : undefined}>
      <div className={styles.codeHeader}>
        {result && !failed ? (
          <RadioGroup variant="choice" className="flex gap-1" aria-label="Diagram view" value={shownView} onValueChange={value => { setHeld(false); setView(value) }}>
            {diagramViews.map(option => (
              <RadioGroupItem
                key={option.value}
                nativeButton
                variant="choice"
                value={option.value}
                render={<Button size="sm" variant={shownView === option.value ? 'outline' : 'quiet'} />}
              >
                {option.label}
              </RadioGroupItem>
            ))}
          </RadioGroup>
        ) : <span data-code-language="">Diagram</span>}
        <CopyButton text={source} label="Copy this code" className={styles.codeCopy} onError={onCopyError} />
      </div>
      <div data-diagram-stage="" className={supported && !held ? styles.diagramStage + (drawing && authored ? ' ' + styles.authoredDiagram : '') : undefined}>
        {!held && failure}
        {drawing
          ? <div className={styles.diagramImage}>
            <Button variant="ghost" size="fill" aria-label={`Enlarge ${alt}`} aria-haspopup="dialog" onClick={() => setLarger(true)}>
              <img src={url} alt={alt} onError={() => {
                setLarger(false)
                setResult(current => current?.url === url ? { url: null } : current)
              }} />
            </Button>
          </div>
          : (failed || shownView === 'code' || near || !result) && <pre data-scroll-affordance=""><code>{source}</code></pre>}
        {held && failure}
      </div>
      {larger && drawing && <Lightbox images={[{ url, name: alt }]} index={0} onClose={() => setLarger(false)} />}
    </div>
  )
}

/** Replaces fenced blocks with highlighted markup and gives each one its plate chrome. */
const renderCodeBlocks = (html: string, dark: boolean, marker?: string) => {
  const template = document.createElement('template')
  template.innerHTML = html
  const diagrams: { source: string; blockIndex: number }[] = []
  const blocks = Array.from(template.content.querySelectorAll('pre > code'))
  for (const [blockIndex, block] of blocks.entries()) {
    if (marker && block.classList.contains(`language-${marker}`) && block.parentElement) {
      diagrams.push({ source: block.textContent ?? '', blockIndex })
      const slot = document.createElement('div')
      slot.dataset.diagramSlot = String(diagrams.length - 1)
      slot.className = styles.diagramMount!
      block.parentElement.replaceWith(slot)
      continue
    }
    const language = [...block.classList]
      .find((name) => name.startsWith('language-'))
      ?.slice('language-'.length)
    let pre = block.parentElement
    const highlighted = highlight(block.textContent ?? '', language, dark)
    if (highlighted) {
      const wrapper = document.createElement('template')
      wrapper.innerHTML = highlighted
      const shiki = wrapper.content.firstElementChild
      if (shiki instanceof HTMLElement && pre) {
        // The plate owns its ground; keep Shiki's foreground and token colours.
        shiki.style.removeProperty('background')
        shiki.style.removeProperty('background-color')
        pre.replaceWith(shiki)
        pre = shiki
      }
    }
    if (!pre) continue
    pre.dataset.scrollAffordance = ''

    const plate = document.createElement('div')
    plate.className = language?.toLowerCase() === 'mermaid'
      ? `${styles.codeBlock} ${styles.diagramPlate}`
      : styles.codeBlock!
    plate.dataset.codeBlock = ''
    const header = document.createElement('div')
    header.className = styles.codeHeader!
    if (language) {
      const label = document.createElement('span')
      label.dataset.codeLanguage = ''
      label.textContent = language.toLowerCase() === 'mermaid' ? 'Diagram' : language
      header.append(label)
    }
    const copyMarkup = document.createElement('template')
    copyMarkup.innerHTML = renderToStaticMarkup(
      <Button
        variant="quiet"
        size="icon-xs"
        title="Copy"
        aria-label="Copy this code"
        data-copy-code=""
        className={styles.codeCopy}
      >
        <CopyIcon />
      </Button>,
    )
    const copy = copyMarkup.content.firstElementChild
    if (!(copy instanceof HTMLButtonElement)) continue
    header.append(copy)
    pre.replaceWith(plate)
    plate.append(header, pre)
  }
  return { html: template.innerHTML, diagrams }
}

/** Add the table copy controls and collect link identities in final DOM order. */
const finishMarkup = (html: string, linkSources: ReadonlyMap<string, string>) => {
  const template = document.createElement('template')
  template.innerHTML = html
  for (const table of template.content.querySelectorAll('table')) {
    const plate = document.createElement('div')
    plate.className = styles.tableBlock!
    plate.dataset.tableBlock = ''
    const header = document.createElement('div')
    header.className = styles.tableHeader!
    const copyMarkup = document.createElement('template')
    copyMarkup.innerHTML = renderToStaticMarkup(
      <Button
        variant="quiet"
        size="icon-xs"
        title="Copy table"
        aria-label="Copy this table"
        data-copy-table=""
      >
        <CopyIcon />
      </Button>,
    )
    const copy = copyMarkup.content.firstElementChild
    if (!(copy instanceof HTMLButtonElement)) continue
    header.append(copy)
    const scroll = document.createElement('div')
    scroll.className = styles.tableScroll!
    scroll.dataset.tableScroll = ''
    table.replaceWith(plate)
    scroll.append(table)
    plate.append(header, scroll)
  }
  // Only surviving anchors count. An HTML link has no Markdown source,
  // and text in a comment or a discarded subtree has no anchor at all.
  const links = Array.from(template.content.querySelectorAll('a'), anchor => {
    const marker = anchor.previousSibling
    if (marker?.nodeType !== Node.COMMENT_NODE) return ''
    const source = linkSources.get(marker.nodeValue ?? '')
    if (source === undefined) return ''
    marker.remove()
    return source
  })
  return { markup: template.innerHTML, links }
}

/**
 * Leave equal blocks and live diagram slots where they are. The previous
 * template describes the static HTML, independently of what a portal or the
 * copy control has since put inside it.
 */
const patchMarkdown = (host: ParentNode, before: ParentNode, after: ParentNode): void => {
  const current = Array.from(host.childNodes)
  const previous = Array.from(before.childNodes)
  const next = Array.from(after.childNodes)
  for (const [index, target] of next.entries()) {
    const node = current[index]
    const old = previous[index]
    if (!node) host.append(target.cloneNode(true))
    else if (old?.isEqualNode(target)) continue
    else if (node instanceof Element && old instanceof Element && target instanceof Element &&
      old.cloneNode(false).isEqualNode(target.cloneNode(false))) {
      patchMarkdown(node, old, target)
    } else {
      node.parentNode!.replaceChild(target.cloneNode(true), node)
    }
  }
  for (const extra of current.slice(next.length)) extra.parentNode!.removeChild(extra)
}

// A blank line between bullets can wrap prose in a paragraph and shift
// every following block in that item. Identify the action by what it
// opens or copies, independently of links resolved elsewhere in the reply.
const markdownFocusTarget = (
  host: HTMLElement, focused: Element, beforeLinks: readonly string[], afterLinks: readonly string[], appending: boolean,
): (() => HTMLElement | undefined) | undefined => {
  let selector: string
  let matches: (candidate: HTMLElement) => boolean
  let action: string | undefined
  const codeCopy = `button.${styles.codeCopy}`
  if (focused.matches('a[href]')) {
    selector = 'a[href]'
    const href = focused.getAttribute('href')
    const label = focused.textContent
    matches = candidate => candidate.getAttribute('href') === href && candidate.textContent === label
    // Resolving an earlier reference can reuse this very node for a
    // different link, even one with the same destination and label.
    // Count occurrences of the original Markdown spelling in source order.
    const anchors = Array.from(host.querySelectorAll('a'))
    const index = anchors.findIndex(anchor => anchor === focused)
    const raw = anchors.length === beforeLinks.length ? beforeLinks[index] : undefined
    if (raw !== undefined) {
      const occurrence = beforeLinks.slice(0, index).filter(link => link === raw).length
      return () => {
        const links = host.querySelectorAll('a')
        const target = Array.from(links).filter((_, i) => afterLinks[i] === raw)[occurrence]
        return target && matches(target) ? target : undefined
      }
    }
  } else if (focused.matches(`${codeCopy}, pre[data-scroll-affordance]`)) {
    // Match the plate before its action. A diagram is still one fence,
    // even when it no longer shows a scrollable code sample.
    selector = '[data-code-block]'
    action = focused.matches(codeCopy) ? codeCopy : 'pre[data-scroll-affordance]'
    const source = (plate: Element) => plate.querySelector('pre code')?.textContent
    const code = focused.closest(selector)?.querySelector('pre code')?.textContent
    matches = candidate => appending || (code != null && source(candidate) === code)
  } else if (focused.matches('button[data-copy-table], [data-table-scroll]')) {
    selector = '[data-table-block]'
    action = focused.matches('[data-table-scroll]') ? '[data-table-scroll]' : 'button[data-copy-table]'
    const original = focused.closest(selector)?.querySelector('table')
    matches = candidate => appending || original?.isEqualNode(candidate.querySelector('table')) === true
  } else return undefined

  // Appending to the same source preserves the order of the blocks in
  // each item. A table can gain rows in the very update that rewraps it.
  const item = focused.closest('li')
  const itemIndex = item ? Array.from(host.querySelectorAll('li')).indexOf(item) : -1
  const controls = (scope: HTMLElement) => Array.from(scope.querySelectorAll<HTMLElement>(selector))
    .filter(control => control.closest('li') === scope.closest('li') && matches(control))
  const original = focused.closest(selector)
  const index = controls(item && host.contains(item) ? item : host).findIndex(control => control === original)
  return () => {
    const scope = itemIndex < 0 ? host : host.querySelectorAll('li')[itemIndex]
    const match = scope && controls(scope)[index]
    return action ? match?.querySelector<HTMLElement>(action) ?? undefined : match
  }
}

/**
 * A completing reply can replace the node Chromium chose to anchor on.
 * Remember a visible point in the surrounding transcript until the new
 * plates have mounted. The conversation still owns following the end.
 */
const keepReadingPosition = (markdown: HTMLElement): (() => void) | undefined => {
  const scroll = markdown.closest<HTMLElement>('[data-transcript]')
  if (!scroll || scroll.hasAttribute('data-following-end')) return undefined
  const { left, right, top, bottom } = scroll.getBoundingClientRect()
  const x = (left + right) / 2
  const viewportEnd = Math.min(bottom, window.innerHeight)
  for (let y = Math.max(0, top) + 1; y < viewportEnd; y += 12) {
    const anchor = scroll.ownerDocument.elementFromPoint(x, y)
    if (!anchor || !scroll.contains(anchor) || anchor.contains(markdown) || anchor.closest(`.${styles.diagramPlate}`)) continue
    const position = anchor.getBoundingClientRect().top
    return () => {
      if (anchor.isConnected) scroll.scrollTop += anchor.getBoundingClientRect().top - position
    }
  }
  return undefined
}

/** The icon flips to a check for a moment, then back. */
const flashCopied = (button: HTMLButtonElement): void => {
  button.dataset.copied = ''
  button.innerHTML = copyButtonIconMarkup(true)
  const previous = copiedTimers.get(button)
  if (previous !== undefined) window.clearTimeout(previous)
  copiedTimers.set(button, window.setTimeout(() => {
    delete button.dataset.copied
    button.innerHTML = copyButtonIconMarkup(false)
    copiedTimers.delete(button)
  }, 1500))
}

/**
 * Plain tab-separated text for a sheet, and the table's own markup for an
 * editor that takes one. The markup is the sanitised table again, never the
 * source it came from.
 */
const writeTable = (table: HTMLTableElement): Promise<void> => {
  const tsv = tableToTsv(table)
  if (typeof ClipboardItem === 'undefined' || typeof navigator.clipboard.write !== 'function') {
    return navigator.clipboard.writeText(tsv)
  }
  const html = sanitizeHtml(table.outerHTML)
  return navigator.clipboard.write([
    new ClipboardItem({
      'text/plain': new Blob([tsv], { type: 'text/plain' }),
      'text/html': new Blob([html], { type: 'text/html' }),
    }),
  ])
}

/**
 * The folder of the chat this Markdown is read in, where there is one. The
 * transcript's items provide it, so a file link written the way that folder's
 * system writes paths stays a link.
 */
export const MarkdownFolder = createContext<string | undefined>(undefined)

export const Markdown = ({
  text,
  chat = false,
  document = false,
  streaming = false,
}: {
  text: string
  chat?: boolean
  streaming?: boolean
  /**
   * The text came from a file rather than from an agent, so a lone newline
   * is the author's line wrap and not a line break. See the parsers above.
   */
  document?: boolean
}) => {
  const store = useStore()
  const theme = useTheme()
  const folder = useContext(MarkdownFolder)
  const [grammars, setGrammars] = useState(0)
  const prose = useRef<HTMLDivElement>(null)
  const previousMarkup = useRef<{ text: string; html: string; links: string[]; hasDiagrams: boolean; streaming: boolean } | undefined>(undefined)
  const restoreAfterMount = useRef<(() => void) | undefined>(undefined)
  const [mounts, setMounts] = useState<HTMLDivElement[]>([])
  const mountedSlots = useRef(mounts)
  const heldSlots = useRef(new Set<number>())

  useEffect(() => {
    ensureHighlighter()
    // Re-render once grammars land so code that painted plain gets colour.
    return onHighlighterReady(() => setGrammars((value) => value + 1))
  }, [])

  const { markup, diagrams, links } = useMemo(() => {
    let marker: string | undefined
    const renderer = new Renderer()
    const linkSources = new Map<string, string>()
    let linkPrefix: string | undefined
    renderer.link = function (token) {
      // Carry an opaque key through sanitization, never the source text.
      // Remove it before comparing or mounting the finished markup.
      const link = Renderer.prototype.link.call(this, token)
      if (!link.startsWith('<a ')) return link
      linkPrefix ??= `link-${crypto.getRandomValues(new Uint32Array(4)).join('-')}`
      const key = `${linkPrefix}-${linkSources.size}`
      linkSources.set(key, token.raw)
      return `<!--${key}-->${link}`
    }
    if (!streaming && /mermaid/i.test(text)) {
      // Only the parser can mark a completed fence. Raw reply HTML cannot
      // mint the per-parse class or the post-sanitization portal slots.
      const language = marker = `diagram-${crypto.getRandomValues(new Uint32Array(4)).join('-')}`
      renderer.code = function (token) {
        const source = closedDiagramSource(token)
        if (source === undefined) return Renderer.prototype.code.call(this, token)
        const escaped = source.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
        return `<pre><code class="language-${language}">${escaped}</code></pre>\n`
      }
    }
    const parsed = (document ? markedDocument : marked).parse(separateListReferences(text), { async: false, renderer }) as string
    const rendered = renderCodeBlocks(sanitizeHtml(parsed, folder), theme === 'dark', marker)
    return { ...finishMarkup(rendered.html, linkSources), diagrams: rendered.diagrams }
    /* `grammars` is read by nothing here, and it is the point: a grammar that
       lands after the first paint has to rebuild this HTML, or a finished
       message — whose text never changes again — keeps its code plain. */
  }, [text, theme, document, grammars, streaming, folder])

  useLayoutEffect(() => {
    const host = prose.current
    if (!host) return
    const previous = previousMarkup.current
    previousMarkup.current = { text, html: markup, links, hasDiagrams: diagrams.length > 0, streaming }
    if (previous?.html === markup) return
    const focused = transcriptKeyboardFocus(host)
    let restorePosition: (() => void) | undefined
    if (previous?.streaming && !streaming && diagrams.length > 0) {
      restorePosition = keepReadingPosition(host)
      const transcript = host.closest<HTMLElement>('[data-transcript]')
      const viewportTop = Math.max(0, transcript?.getBoundingClientRect().top ?? 0)
      const oldPlates = host.querySelectorAll('[data-code-block]')
      heldSlots.current = new Set(diagrams.flatMap(({ blockIndex }, index) => {
        const plate = oldPlates[blockIndex]
        if (!plate?.classList.contains(styles.diagramPlate!)) return []
        if (focused?.matches('pre') && plate.contains(focused)) return [index]
        const { top, bottom } = plate.getBoundingClientRect()
        return top < viewportTop && bottom > viewportTop ? [index] : []
      }))
      if (transcript && heldSlots.current.size > 0) {
        const position = transcript.scrollTop
        restorePosition ??= () => { transcript.scrollTop = position }
      }
    }
    // Replacing the whole reply would discard keyboard focus on an
    // unchanged link or copy button when the next paragraph arrives.
    let restoreFocus: (() => void) | undefined
    if (previous && (previous.hasDiagrams || diagrams.length > 0 || focused)) {
      const before = host.ownerDocument.createElement('template')
      const after = host.ownerDocument.createElement('template')
      before.innerHTML = previous.html
      after.innerHTML = markup
      const findTarget = focused && markdownFocusTarget(host, focused, previous.links, links, text.startsWith(previous.text))
      const reveal = focused && findTarget && keepFocusVisible(focused)
      patchMarkdown(host, before.content, after.content)
      if (findTarget) restoreFocus = () => {
        const active = host.ownerDocument.activeElement
        if (active !== focused && active !== host.ownerDocument.body) return
        const target = findTarget()
        if (target) {
          if (target !== active) target.focus({ preventScroll: true })
          reveal?.(target)
        }
      }
    } else {
      host.innerHTML = markup
    }

    const slots = diagrams.length ? Array.from(host.querySelectorAll<HTMLDivElement>('[data-diagram-slot]')) : []
    if (slots.length !== mountedSlots.current.length || slots.some((slot, index) => slot !== mountedSlots.current[index])) {
      // Resolve the fence position only after every diagram has its copy
      // button and the surrounding transcript has regained its position.
      restoreAfterMount.current = () => {
        restorePosition?.()
        restoreFocus?.()
      }
      mountedSlots.current = slots
      setMounts(slots)
    } else restoreFocus?.()
  }, [text, markup, diagrams.length, streaming, links])

  useLayoutEffect(() => {
    if (mounts !== mountedSlots.current) return
    restoreAfterMount.current?.()
    restoreAfterMount.current = undefined
  }, [mounts])

  const copyCode = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    const target = event.target instanceof Element ? event.target : null
    const tableButton = target?.closest<HTMLButtonElement>('button[data-copy-table]')
    if (tableButton && event.currentTarget.contains(tableButton)) {
      const table = tableButton.closest<HTMLElement>('[data-table-block]')?.querySelector('table')
      if (!table) return
      void writeTable(table).then(() => flashCopied(tableButton))
        .catch(() => store.notice('warning', 'Could not copy to the clipboard.'))
      return
    }
    const button = target?.closest<HTMLButtonElement>('button[data-copy-code]')
    if (!button || !event.currentTarget.contains(button)) return
    const code = button.closest<HTMLElement>('[data-code-block]')?.querySelector('pre code')?.textContent
    if (code === undefined) return
    void navigator.clipboard.writeText(code).then(() => flashCopied(button))
      .catch(() => store.notice('warning', 'Could not copy to the clipboard.'))
  }, [store])

  /* `chat` is the same prose at a message's size and rhythm — a channel line is
     read in a column of other people's lines, not as a document. */
  return (
    <>
      <div
        ref={prose}
        data-slot="markdown"
        className={chat ? `${styles.markdown} ${styles.chat}` : styles.markdown}
        onClick={copyCode}
      />
      {diagrams.map(({ source }, index) => mounts[index] && renderShellSlot(
        <MarkdownDiagram
          key={source}
          source={source}
          dark={theme === 'dark'}
          holdCode={heldSlots.current.has(index)}
          onCopyError={() => store.notice('warning', 'Could not copy to the clipboard.')}
        />,
        mounts[index],
        String(index),
      ))}
    </>
  )
}
