import { Marked, type TokenizerAndRendererExtension } from 'marked'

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

export const marked = new Marked({ gfm: true, breaks: true, async: false }).use({ extensions: [bracketHostLink] })

/** The same GFM, reading newlines the way a Markdown file means them. */
export const markedDocument = new Marked({ gfm: true, breaks: false, async: false }).use({ extensions: [bracketHostLink] })

/** What stands over a block of code: its language, or what it draws. */
export const codeLabel = (language: string): string => language.toLowerCase() === 'mermaid' ? 'Diagram' : language
