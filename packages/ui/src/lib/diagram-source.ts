export const MAX_DIAGRAM_SOURCE = 20_000
export const DIAGRAM_LABEL_JOINER = '\u2060'

export interface DiagramPalette {
  dark: boolean
  background: string
  node: string
  ink: string
  line: string
  font: string
  size: string
}

export const readDiagramPalette = (element: Element, dark: boolean): DiagramPalette => {
  const style = getComputedStyle(element)
  const token = (name: string) => style.getPropertyValue(name).trim()
  return {
    dark,
    background: token('--hd-code-fill'),
    node: token('--hd-background'),
    ink: token('--hd-foreground'),
    line: token('--hd-secondary-foreground'),
    font: token('--hd-font-activity'),
    size: token('--hd-text'),
  }
}

const titleLine = /^[\t ]*(?:accTitle\s*:\s*|title(?:\s*:\s*|\s+))([^\n]+)/im
const diagramType = /^(flowchart(?:-elk)?|graph|sequenceDiagram|classDiagram(?:-v2)?|stateDiagram(?:-v2)?|erDiagram|gantt|pie)(?=\s|$)/
const styling = /^(style|classDef|linkStyle|click)\b/i
const linkStatement = /^(?:links?|href|call)\b/i
const unsafe = /<\/?[a-z][\w:-]*(?:\s+[^<>]*)?\/?>|<[!?/]|\]\s*\(|\b(?:url\s*\(|fab?:fa-|fa[klrs]:fa-)|@(?:import|font-face)\b|(?:&(?:lt\b|#(?:x0*3c|0*60)\b)|#(?:lt|60);)/i
const lineBreak = /^<br(?: ?\/)?>/
const flowLabelEnd: Readonly<Record<string, string>> = { '[': ']', '(': ')', '{': '}', '|': '|' }

const stripFrontMatter = (source: string): { code: string; title?: string } | undefined => {
  const code = source.replace(/^(?:[ \t]*\n)+/, '')
  const opening = /^([ \t]*)---[ \t]*(?:\n|$)/.exec(code)
  if (!opening) return { code }
  const indent = opening[1]!
  if (indent.includes('\t')) return undefined
  const lines = code.slice(opening[0].length).split('\n')
  const closing = lines.findIndex(line => line.trimEnd() === indent + '---')
  if (closing < 0 || lines.slice(0, closing).some(line =>
    (line.trim() !== '' && !line.startsWith(indent)) ||
    /^[ \t]*(?:---|\.\.\.)[ \t]*$/.test(line) && !line.startsWith(indent + ' '))) return undefined

  // YAML settings are discarded as a unit. Read only a simple top-level title
  // or the first content line of a block title for the image's alt text.
  const body = lines.slice(0, closing).map(line => line.slice(indent.length))
  const titleIndex = body.findIndex(line => /^(?:title|"title"|'title')\s*:/.test(line))
  let title = titleIndex === -1 ? '' : body[titleIndex]!.slice(body[titleIndex]!.indexOf(':') + 1).trim()
  if (/^[|>][+\-1-9]{0,2}(?:\s+#.*)?$/.test(title)) {
    const content = body.slice(titleIndex + 1).find(line => line.trim())
    title = content?.startsWith(' ') ? content.trim() : ''
  } else {
    const quoted = /^(["'])(.*?)\1(?:\s+#.*)?$/.exec(title)
    title = quoted?.[2] ?? title.replace(/\s+#.*$/, '')
  }
  return { code: lines.slice(closing + 1).join('\n'), title }
}

/** End of one complete directive, including its delimiter. */
const directiveEnd = (code: string, start: number): number => {
  if (!/^\s*\w+\s*(?::|\})/.test(code.slice(start + 3))) return -1
  let depth = 1
  let quote = ''
  for (let i = start + 3; i < code.length; i++) {
    const char = code[i]!
    if (quote) {
      if (char === '\\') i++
      else if (char === quote) quote = ''
      continue
    }
    if (char === '"' || char === "'") quote = char
    else if (char === '{') depth++
    else if (char === '}' && --depth === 0) return code.startsWith('}%%', i) ? i + 3 : -1
  }
  return -1
}

const completeStyle = (statement: string, keyword: string): boolean => {
  const args = statement.slice(keyword.length).trim()
  if (keyword === 'click') return /^\S+\s+\S/.test(args)
  if (keyword === 'linkstyle' && /^\S+\s+interpolate\s+[\w-]+$/i.test(args)) return true
  return /^\S+\s+[\w-]+\s*:/.test(args)
}

/** The plate keeps the original source. Only the drawing consumes this projection. */
export const prepareDiagram = (source: string): { code: string; alt: string } | undefined => {
  if (source.length > MAX_DIAGRAM_SOURCE || source.includes('\u0000') || source.includes(DIAGRAM_LABEL_JOINER)) return undefined
  const front = stripFrontMatter(source.replace(/\r\n?/g, '\n'))
  if (!front) return undefined
  const input = front.code
  let kind: string | undefined
  let flow = false
  const closers: string[] = []
  let quoted = false
  let textLabel = false
  let statement = ''
  let code = ''

  const finishStatement = (separator: string): boolean => {
    const line = statement.trimStart()
    if (!kind && line.trim()) {
      kind = diagramType.exec(line)?.[1]
      if (!kind) return false
      flow = kind === 'graph' || kind.startsWith('flowchart')
    }
    const keyword = styling.exec(line)?.[1]?.toLowerCase()
    if (keyword) {
      if (!completeStyle(line, keyword)) return false
    } else {
      const annotation = kind?.startsWith('classDiagram') && /^(?:class\s+[\w.]+\s+)?<<[a-z][\w-]*>>(?:\s+[\w.]+)?\s*$/i.test(line)
      if (line.startsWith('---') || linkStatement.test(line) || (!annotation && unsafe.test(statement))) return false
      if (line.trim()) code += statement + separator
    }
    textLabel = false
    statement = ''
    return true
  }

  for (let i = 0; i < input.length; i++) {
    const char = input[i]!
    const inLabel = quoted || textLabel || closers.length > 0
    if (char === '%' && input[i + 1] === '%') {
      if (inLabel) {
        // The library scans directives before it knows what is inside a label.
        // A word joiner protects the pair through parsing and has zero width
        // during layout. It is removed from the final SVG before display.
        statement += `%${DIAGRAM_LABEL_JOINER}%`
        i++
      } else if (input[i + 2] === '{') {
        const end = directiveEnd(input, i)
        if (statement.trim() || end === -1 || !/^[ \t]*(?:[;\n]|$)/.test(input.slice(end))) return undefined
        i = end - 1
      } else {
        const end = input.indexOf('\n', i)
        i = (end === -1 ? input.length : end) - 1
      }
      continue
    }
    if (char === '<' && inLabel) {
      const match = lineBreak.exec(input.slice(i))
      if (match) {
        // An internal marker keeps the general markup check strict. It is
        // converted only after the whole statement has passed validation.
        statement += '\u0000'
        i += match[0].length - 1
        continue
      }
    }
    if (char === '@' && input[i + 1] === '{' && !flow && !textLabel) return undefined
    if (quoted) {
      if (char === '\\' && input[i + 1] === '"') return undefined
      if (char === '"') quoted = false
      statement += char
      continue
    }
    if (textLabel) {
      if (char === '\n' || char === ';' && kind === 'sequenceDiagram') {
        if (!finishStatement(char)) return undefined
      } else {
        statement += char
      }
      continue
    }
    if (char === '"') quoted = true
    else if (char === '@' && input[i + 1] === '{' && !inLabel) {
      // Accept only an unambiguous shape mapping. Re-emit the decoded key and
      // value so no secondary YAML key, alias, tag or resource can reach layout.
      const metadata = /^@\{[ \t]*(?:shape|"shape"|'shape')[ \t]*:[ \t]*(?<quote>["']?)(?<shape>[a-z][a-z0-9-]*)\k<quote>[ \t]*\}/.exec(input.slice(i))
      const shape = metadata?.groups?.shape
      if (!metadata || !shape || /^(?:icon|image|img)(?:-|$)/.test(shape)) return undefined
      statement += `@{ shape: ${shape} }`
      i += metadata[0].length - 1
      continue
    } else if (closers.at(-1) === char) closers.pop()
    else if (flow && flowLabelEnd[char]) closers.push(flowLabelEnd[char]!)
    else if (flow && !inLabel && char === ':' && input.startsWith(':::', i)) {
      const suffix = /^:::[\w-]+/.exec(input.slice(i))
      if (!suffix) return undefined
      i += suffix[0].length - 1
      continue
    } else if (!inLabel && char === ':' && ['sequenceDiagram', 'stateDiagram', 'stateDiagram-v2'].includes(kind ?? '') &&
      !styling.test(statement.trimStart()) && !linkStatement.test(statement.trimStart())) {
      textLabel = true
    }
    if (!inLabel && (char === '\n' || char === ';')) {
      if (!finishStatement(char === ';' && flow ? '\n' : char)) return undefined
    } else {
      statement += char
    }
  }
  if (quoted || closers.length || !finishStatement('') || !kind) return undefined
  const title = (front.title || titleLine.exec(code)?.[1] || '').trim().replace(/^(["'])(.*)\1$/, '$2').slice(0, 120)
  return { code: code.replaceAll('\u0000', '<br/>'), alt: title ? `Diagram: ${title}` : 'Diagram' }
}
