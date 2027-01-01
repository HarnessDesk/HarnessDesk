import { separateListReferences } from './markdown-list-references'
import { codeLabel, marked, markedDocument } from './markdown-parser'
import { sanitizeHtml } from './sanitize'

/**
 * The texts a drawn Markdown shows, read from the markup `Markdown.tsx` mounts:
 * the same parser writes it, and what its sanitiser takes away is not here
 * either. Markup of the parser's own is cut at its tags, which costs a fraction
 * of building the elements; anything else a reply wrote as HTML goes the way
 * the screen goes.
 */
export const markdownWords = (text: string, isDocument = false): string[] => {
  // A plain sentence has nothing to parse.
  if (/^[a-z][a-z0-9 .,;:?'"()/-]*$/i.test(text) && !/https?:|www\./i.test(text)) return [text.trimEnd()]
  const html = (isDocument ? markedDocument : marked).parse(separateListReferences(text), { async: false })
  return ownMarkup(html) ?? textsOf(sanitizeHtml(html))
}

/** What the parser writes by itself. A checkbox is dropped by the sanitiser, and its line goes on. */
const OWN = new Set('p br hr strong em del code pre h1 h2 h3 h4 h5 h6 ul ol li blockquote table thead tbody tr th td a img'.split(' '))
const TAG = /<(\/?)([a-z][a-z0-9]*)(?:\s+(?:[a-z-]+="[^"<>]*"\s*)*)?\/?>/g
const ENTITY: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': '\'' }

const ownMarkup = (html: string): string[] | null => {
  const texts: string[] = []
  let from = 0, kept = '', inCode = false
  const close = (): void => {
    if (kept.trim() !== '') texts.push(kept)
    kept = ''
  }
  const read = (to: number): boolean => {
    const piece = html.slice(from, to)
    if (piece.includes('<')) return false
    const plain = piece.includes('&') ? piece.replace(/&(?:amp|lt|gt|quot|#39);/g, one => ENTITY[one]!) : piece
    // Any other name of a letter is one only the browser can spell out.
    if (piece.includes('&') && /&#?\w+;/.test(piece.replace(/&(?:amp|lt|gt|quot|#39);/g, ' '))) return false
    kept += plain
    return true
  }
  for (const match of html.matchAll(TAG)) {
    const name = match[2]!
    if (name === 'input') {
      if (!read(match.index)) return null
      from = match.index + match[0].length
      continue
    }
    if (!OWN.has(name) || !read(match.index)) return null
    close()
    from = match.index + match[0].length
    if (name === 'pre') inCode = match[1] === ''
    else if (name === 'code' && inCode && match[1] === '') {
      const language = /class="language-([^"\s]*)/.exec(match[0])?.[1]
      if (language) {
        // The label is written over the plate from the class, so it is spelt as the class is.
        if (language.includes('&')) return null
        texts.push(codeLabel(language))
      }
    }
  }
  if (!read(html.length)) return null
  close()
  return texts
}

const textsOf = (html: string): string[] => {
  const template = document.createElement('template')
  template.innerHTML = html
  const texts: string[] = []
  const walk = (node: Node): void => {
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) { if (child.nodeValue!.trim() !== '') texts.push(child.nodeValue!) }
      else if (child instanceof Element && child.matches('pre')) {
        const code = child.querySelector(':scope > code')
        const language = [...code?.classList ?? []].find(name => name.startsWith('language-'))?.slice('language-'.length)
        if (language) texts.push(codeLabel(language))
        if (code) texts.push(code.textContent ?? '')
        else walk(child)
      } else walk(child)
    }
  }
  walk(template.content)
  return texts
}
