import { Marked } from 'marked'
import { sanitizeHtml } from './sanitize'

const marked = new Marked({ gfm: true, async: false })

/** Short descriptions use the document renderer's parser and sanitizer. */
const inlineContent = (text: string): HTMLTemplateElement => {
  const template = document.createElement('template')
  template.innerHTML = sanitizeHtml(marked.parseInline(text, { async: false }) as string)
  // Descriptions live inside row buttons; links keep their words, not another focus target.
  for (const link of template.content.querySelectorAll('a')) link.replaceWith(...Array.from(link.childNodes))
  return template
}

export const inlineMarkdown = (text: string): string => inlineContent(text).innerHTML

/** The catalogue summary carries the words from inline Markdown. */
export const inlineMarkdownText = (text: string): string => inlineContent(text).content.textContent ?? ''
