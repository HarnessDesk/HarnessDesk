import { fileLink, windowsFileHref } from './file-link'

/**
 * HTML sanitisation for agent output.
 *
 * Agent transcripts are not trusted input. The text comes from a model, and tool
 * results come from whatever an MCP server or shell command returned — a web
 * page, a file, a build log. Any of those can contain markup, and a renderer
 * that trusts it hands script execution to whatever the agent happened to read.
 *
 * The policy is an allowlist rather than a blocklist: unknown tags are unwrapped
 * (keeping their text), unknown attributes are dropped, and URL-bearing
 * attributes must match a safe scheme. Losing formatting is acceptable; losing
 * content is not, and executing content is never.
 */

const ALLOWED_TAGS = new Set([
  'p', 'br', 'hr', 'strong', 'em', 'del', 's', 'code', 'pre', 'span',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'ul', 'ol', 'li', 'blockquote',
  'table', 'thead', 'tbody', 'tr', 'th', 'td',
  'a', 'img',
])

const ALLOWED_ATTRIBUTES: Record<string, ReadonlySet<string>> = {
  a: new Set(['href', 'title']),
  img: new Set(['src', 'alt', 'title']),
  // Shiki emits inline `style` for token colours and `class` for its wrapper.
  span: new Set(['style', 'class']),
  code: new Set(['class']),
  pre: new Set(['class', 'style']),
  th: new Set(['align']),
  td: new Set(['align']),
}

/**
 * Tags whose *contents* are dangerous, not just the element. Unwrapping a
 * `<script>` would paste its source into the document as visible text, so these
 * are removed whole.
 */
const DROP_WITH_CONTENT = new Set(['script', 'style', 'iframe', 'object', 'embed', 'noscript'])

/* Built once. The sweep below asks for it at every element past the depth
   cap, and the set never changes (round 2 of #216). */
const DROP_SELECTOR = [...DROP_WITH_CONTENT].join(',')

const SAFE_URL = /^(?:https?:|mailto:|file:|#|\/)/i

/** Blocks `expression()`, `url(javascript:…)`, and CSS-driven navigation. */
const UNSAFE_STYLE = /(?:expression|javascript:|@import|behavior\s*:|url\s*\()/i

/**
 * Depth cap. Deeply nested markup — accidental or adversarial — would otherwise
 * recurse until the stack gives out. Anything past this is unwrapped to text.
 */
const MAX_DEPTH = 100

/**
 * `chatFolder` is the folder of the chat the markup is read in. All it adds is
 * that in a Windows one, a path with a drive letter or with backslashes names
 * a file.
 */
export const sanitizeHtml = (html: string, chatFolder?: string): string => {
  const template = document.createElement('template')
  template.innerHTML = html

  const walk = (node: ParentNode, depth: number): void => {
    for (const child of [...node.children]) {
      const tag = child.tagName.toLowerCase()

      if (DROP_WITH_CONTENT.has(tag)) {
        child.remove()
        continue
      }

      // Sanitise the subtree *before* deciding whether to unwrap this element.
      // Unwrapping hoists children into a list this loop has already passed, so
      // cleaning them afterwards would never happen — which is exactly how an
      // unknown wrapper could smuggle an event handler through.
      /* Past the depth cap nothing below is walked, so nothing below may stay
         an element. Hoisting its children kept them whole, attributes and
         all, in a list this loop had already passed: an `<img onerror>` at
         depth 101 went through (#38). Its text is all that is kept. */
      if (depth >= MAX_DEPTH) {
        /* The text of what may be read, and not the source of what may not: a
           script's or a style's content went into the document as visible
           text, the one thing DROP_WITH_CONTENT is there to prevent (review of
           #216). */
        for (const dropped of child.querySelectorAll(DROP_SELECTOR)) dropped.remove()
        child.replaceWith(document.createTextNode(child.textContent ?? ''))
        continue
      }
      walk(child, depth + 1)

      if (!ALLOWED_TAGS.has(tag)) {
        // Keep the text, drop the element. Moved one at a time: a spread of
        // every child as arguments overflows the stack when there are many.
        const kept = document.createDocumentFragment()
        while (child.firstChild) kept.append(child.firstChild)
        child.replaceWith(kept)
        continue
      }

      const allowed = ALLOWED_ATTRIBUTES[tag] ?? new Set<string>()
      for (const attribute of [...child.attributes]) {
        const name = attribute.name.toLowerCase()
        if (!allowed.has(name)) {
          child.removeAttribute(attribute.name)
          continue
        }
        /* Judging a value must not take the window with it: whatever it says,
           one that cannot be judged is taken off like one that is refused. */
        try {
          const value = attribute.value.trim()
          const onDrive = name === 'href' ? windowsFileHref(value, chatFolder) : null
          if (onDrive) {
            child.setAttribute('href', onDrive)
            continue
          }
          if ((name === 'href' || name === 'src') && !SAFE_URL.test(value) && !(name === 'href' && fileLink(value))) {
            child.removeAttribute(attribute.name)
            continue
          }
          // A bare filename followed by a colon looks like a custom URL scheme.
          // Preserve its local meaning even for an ordinary modified click.
          if (name === 'href' && !SAFE_URL.test(value) && fileLink(value) && !fileLink(value)!.path.includes('/')) child.setAttribute('href', `./${value}`)
          if (name === 'style' && UNSAFE_STYLE.test(value)) {
            child.removeAttribute(attribute.name)
          }
        } catch {
          child.removeAttribute(attribute.name)
        }
      }

      if (tag === 'a') {
        // Opening in the same view would navigate away from the app; `noopener`
        // keeps the destination from reaching back through `window.opener`.
        child.setAttribute('target', '_blank')
        child.setAttribute('rel', 'noopener noreferrer')
      }
    }
  }

  walk(template.content, 0)
  return template.innerHTML
}

export { sanitizeText } from './sanitize-text'
