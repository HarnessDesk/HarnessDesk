import type { Token, Tokens } from 'marked'

type FenceContainer = 'root' | 'quote' | 'list'
export type GrowingFence = { prefix: string; container: FenceContainer }

const lastBlock = (tokens: readonly Token[]): Token | undefined => {
  for (let index = tokens.length - 1; index >= 0; index--) {
    const token = tokens[index]
    if (token?.type !== 'space') return token
  }
}

/**
 * Only keep a fence the lexer put last. Check its exact text against the
 * source, since a container can strip indentation or stop before the end.
 */
export const growingFence = (tokens: readonly Token[], text: string, displayed: string): GrowingFence | undefined => {
  let last = lastBlock(tokens)
  let container: FenceContainer = 'root'
  if (last?.type === 'blockquote') {
    container = 'quote'
    last = lastBlock((last as Tokens.Blockquote).tokens)
  } else if (last?.type === 'list') {
    container = 'list'
    last = lastBlock((last as Tokens.List).items.at(-1)?.tokens ?? [])
  }
  if (last?.type !== 'code' || /[\r\0]/.test(text)) return
  const opening = /^(?:`{3,}|~{3,})[^\n]*\n/.exec(last.raw)?.[0]
  if (!opening) return
  const from = text.lastIndexOf(opening)
  if (from < 0) return
  const prefix = text.slice(text.lastIndexOf('\n', from - 1) + 1, from)
  if (container === 'root' && prefix !== '') return
  if (container === 'quote' && !/^ {0,3}> ?$/.test(prefix)) return
  if (container === 'list' && !/^ {1,32}$/.test(prefix)) return
  if (container !== 'root') {
    const end = text.endsWith('\n') ? text.length - 1 : text.length
    const line = text.slice(text.lastIndexOf('\n', end - 1) + 1, end)
    if (!line.slice(prefix.length).trim() || (container === 'list' && /[ \t]$/.test(line))) return
  }
  const fence = { prefix, container }
  const body = stripPrefix(text.slice(from + opening.length), fence, false)
  if (body !== undefined && !body.endsWith('\n\n') && displayed === body.replace(/\n$/, '') + '\n') return fence
}

const stripPrefix = (text: string, { prefix, container }: GrowingFence, checkingAppend: boolean): string | undefined => {
  if (!prefix) return text
  const lines = text.split('\n')
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!
    if (!line && index === lines.length - 1) break
    if (!checkingAppend && (container === 'list' && !line.trim() || container === 'quote' && line === prefix.trimEnd())) {
      lines[index] = ''
      continue
    }
    if (!line.startsWith(prefix) || (container === 'quote' && !prefix.endsWith(' ') && line.startsWith(prefix + ' '))) return
    const code = line.slice(prefix.length)
    // A blank line or tab can change how the container reads its indentation.
    // The list lexer can also treat a block marker at its indent as a sibling.
    if (checkingAppend && (!code.trim() || code.includes('\t') ||
      (container === 'list' && /^ *(?:[~`]{3}|[#<>*+-]|\d{1,9}[.)]|_{3})/.test(code)))) return
    lines[index] = code
  }
  return lines.join('\n')
}

/** Return only new code text. Reparse if the increment can change any block. */
export const appendToFence = (before: string, after: string, fence: GrowingFence): string | undefined => {
  if (after === before || !after.startsWith(before) || before.endsWith('\n\n') || after.endsWith('\n\n')) return
  const from = before.lastIndexOf('\n') + 1
  const tail = after.slice(from)
  if (/[\r\0\uD800-\uDFFF]|\]:/.test(tail)) return
  const code = stripPrefix(tail, fence, true)
  if (code === undefined || /(?:^|\n) {0,3}[`~]{3}/.test(code)) return
  if (fence.container === 'list' && /[^\S\n]\n?$/.test(code)) return
  const previousLineLength = before.length - from
  return code.slice(previousLineLength > 0 ? previousLineLength - fence.prefix.length : 0)
}

/** Definitions and raw HTML can affect markup on either side of a split. */
export const canReuseMarkdown = (source: string): boolean => !/[<\r\0]|\]:/.test(source)

/**
 * A complete, blank-separated line starts the mutable suffix. A paragraph
 * cannot extend past that blank. Containers can reach across this boundary,
 * so only seal blocks with an independent end.
 */
export const settledMarkdown = (tokens: readonly Token[], text: string): { blocks: number; offset: number } | undefined => {
  const tail = lastBlock(tokens)
  if (!tail || !canReuseMarkdown(text)) return
  const blocks = tokens.lastIndexOf(tail)
  const prefix = tokens.slice(0, blocks)
  const end = lastBlock(prefix)
  if (!end || ['list', 'blockquote', 'html'].includes(end.type)) return
  const raw = prefix.map(token => token.raw).join('')
  if (!raw.endsWith('\n\n') || !text.startsWith(raw) || !text.slice(raw.length).includes('\n')) return
  return { blocks, offset: raw.length }
}
