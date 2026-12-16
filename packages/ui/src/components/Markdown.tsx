import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Marked, Renderer, type TokenizerAndRendererExtension, type Tokens } from 'marked'

import { Button, CopyButton, Lightbox, RadioGroup, RadioGroupItem, Text, copyButtonIconMarkup, renderShellSlot } from '../design'
import { prepareDiagram, readDiagramPalette } from '../lib/diagram-source'
import { ensureHighlighter, highlight, onHighlighterReady } from '../lib/highlight'
import { separateListReferences } from '../lib/markdown-list-references'
import { sanitizeHtml } from '../lib/sanitize'
import { tableToTsv } from '../lib/table-copy'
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
  const opening = /^ {0,3}(`{3,}|~{3,})[^\n]*\n/.exec(raw)
  if (!opening) return undefined
  const closing = /(?:^|\n) {0,3}(`+|~+)[ \t]*\n*$/.exec(raw.slice(opening[0].length))
  if (!closing?.[1]?.startsWith(opening[1]!)) return undefined
  // The token excludes the newline immediately before the closing marker.
  return closing[0].startsWith('\n') ? `${text}\n` : text
}

const diagramViews = [
  { value: 'diagram', label: 'Diagram' },
  { value: 'code', label: 'Code' },
] as const

const MarkdownDiagram = ({ source, dark, onCopyError }: {
  source: string
  dark: boolean
  onCopyError: () => void
}) => {
  const plate = useRef<HTMLDivElement>(null)
  const prepared = useMemo(() => prepareDiagram(source), [source])
  const [near, setNear] = useState(false)
  const [view, setView] = useState<'diagram' | 'code'>('diagram')
  const [larger, setLarger] = useState(false)
  const [result, setResult] = useState<{ dark: boolean; url: string | null }>()

  useEffect(() => {
    if (!plate.current || !prepared || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(([entry]) => {
      setNear(Boolean(entry?.isIntersecting))
    }, { rootMargin: '240px' })
    observer.observe(plate.current)
    return () => observer.disconnect()
  }, [prepared])

  useEffect(() => {
    const element = plate.current
    if (!prepared || !element || !near) return
    const controller = new AbortController()
    const { signal } = controller
    const finish = (url: string | null) => {
      if (!signal.aborted) setResult({ dark, url })
    }
    void import('../lib/diagram-renderer')
      .then(({ renderDiagram }) => {
        signal.throwIfAborted()
        return renderDiagram(prepared.code, readDiagramPalette(element, dark), signal)
      })
      .then(finish, () => finish(null))
    return () => controller.abort()
  }, [dark, near, prepared])

  const url = result?.dark === dark ? result.url : undefined
  const failed = !prepared || url === null
  const drawing = url && view === 'diagram'
  const alt = prepared?.alt ?? 'Diagram'

  return (
    <div ref={plate} className={styles.codeBlock} data-code-block="">
      <div className={styles.codeHeader}>
        {url ? (
          <RadioGroup variant="choice" className="flex gap-1" aria-label="Diagram view" value={view} onValueChange={setView}>
            {diagramViews.map(option => (
              <RadioGroupItem
                key={option.value}
                nativeButton
                variant="choice"
                value={option.value}
                render={<Button size="sm" variant={view === option.value ? 'outline' : 'quiet'} />}
              >
                {option.label}
              </RadioGroupItem>
            ))}
          </RadioGroup>
        ) : <span data-code-language="">Diagram</span>}
        <CopyButton text={source} label="Copy this code" className={styles.codeCopy} onError={onCopyError} />
      </div>
      {failed && <Text as="div" role="muted" className={styles.diagramFailure}>This diagram could not be drawn.</Text>}
      <div className={failed ? undefined : styles.diagramStage}>
        {drawing
          ? <div className={styles.diagramImage}>
            <Button variant="ghost" size="fill" aria-label={`Enlarge ${alt}`} aria-haspopup="dialog" onClick={() => setLarger(true)}>
              <img src={url} alt={alt} onError={() => { setLarger(false); setResult({ dark, url: null }) }} />
            </Button>
          </div>
          : <pre><code>{source}</code></pre>}
      </div>
      {larger && drawing && <Lightbox images={[{ url, name: alt }]} index={0} onClose={() => setLarger(false)} />}
    </div>
  )
}

/** Replaces fenced blocks with highlighted markup and gives each one its plate chrome. */
const renderCodeBlocks = (html: string, dark: boolean, marker?: string) => {
  const template = document.createElement('template')
  template.innerHTML = html
  const diagrams: string[] = []
  const blocks = template.content.querySelectorAll('pre > code')
  for (const block of blocks) {
    if (marker && block.classList.contains(`language-${marker}`) && block.parentElement) {
      diagrams.push(block.textContent ?? '')
      const slot = document.createElement('div')
      slot.dataset.diagramSlot = marker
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

    const plate = document.createElement('div')
    plate.className = styles.codeBlock!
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
        <CopyIcon size={13} />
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

/** Gives each table a plate with one copy control, the way a code block has. */
const renderTables = (html: string): string => {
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
        <CopyIcon size={13} />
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
  return template.innerHTML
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

export const Markdown = ({
  text,
  chat = false,
  document = false,
}: {
  text: string
  chat?: boolean
  /**
   * The text came from a file rather than from an agent, so a lone newline
   * is the author's line wrap and not a line break. See the parsers above.
   */
  document?: boolean
}) => {
  const store = useStore()
  const theme = useTheme()
  const [grammars, setGrammars] = useState(0)
  const prose = useRef<HTMLDivElement>(null)
  const keptMounts = useRef<HTMLDivElement[]>([])
  const [mounts, setMounts] = useState<HTMLDivElement[]>([])

  useEffect(() => {
    ensureHighlighter()
    // Re-render once grammars land so code that painted plain gets colour.
    return onHighlighterReady(() => setGrammars((value) => value + 1))
  }, [])

  const { markup, diagrams } = useMemo(() => {
    let marker: string | undefined
    let renderer: Renderer | undefined
    if (/mermaid/i.test(text)) {
      // Only the parser can mark a completed fence. Raw reply HTML cannot
      // mint the per-parse class or the post-sanitization portal slots.
      const language = marker = `diagram-${crypto.getRandomValues(new Uint32Array(4)).join('-')}`
      renderer = new Renderer()
      renderer.code = function (token) {
        const source = closedDiagramSource(token)
        if (source === undefined) return Renderer.prototype.code.call(this, token)
        const escaped = source.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
        return `<pre><code class="language-${language}">${escaped}</code></pre>\n`
      }
    }
    const parsed = (document ? markedDocument : marked).parse(separateListReferences(text), { async: false, renderer }) as string
    const rendered = renderCodeBlocks(sanitizeHtml(parsed), theme === 'dark', marker)
    return { markup: { __html: renderTables(rendered.html) }, diagrams: rendered.diagrams }
    /* `grammars` is read by nothing here, and it is the point: a grammar that
       lands after the first paint has to rebuild this HTML, or a finished
       message — whose text never changes again — keeps its code plain. */
  }, [text, theme, document, grammars])

  useLayoutEffect(() => {
    const slots = prose.current?.querySelectorAll<HTMLDivElement>('[data-diagram-slot]')
    if (!slots) return
    const previous = keptMounts.current
    const next = [...slots].map((slot, index) => {
      const mount = previous[index] ?? slot.ownerDocument.createElement('div')
      mount.className = styles.diagramMount!
      if (slot !== mount) {
        mount.dataset.diagramSlot = slot.dataset.diagramSlot!
        slot.replaceWith(mount)
      }
      return mount
    })
    // Keeping the portal targets lets a closed fence hold its drawing and
    // selection while prose after it streams or other grammars arrive.
    if (next.length !== previous.length) {
      keptMounts.current = next
      setMounts(next)
    }
  }, [markup])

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
        dangerouslySetInnerHTML={markup}
      />
      {diagrams.map((source, index) => mounts[index] && renderShellSlot(
        <MarkdownDiagram
          key={source}
          source={source}
          dark={theme === 'dark'}
          onCopyError={() => store.notice('warning', 'Could not copy to the clipboard.')}
        />,
        mounts[index],
        String(index),
      ))}
    </>
  )
}
