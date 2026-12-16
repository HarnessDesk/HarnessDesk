export const MAX_DIAGRAM_SOURCE = 20_000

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

const frontMatter = /^---[ \t]*\n([\s\S]*?)^\s*---[ \t]*(?:\n|$)/m
const directive = /%%\{[\s\S]*?\}%%/g
const titleLine = /^[\t ]*(?:accTitle\s*:\s*|title(?:\s*:\s*|\s+))([^\n]+)/im
const activeContent = /<[/!]?[a-z]|(?:^|[;\n])\s*(?:click|links?|linkStyle|style|classDef)\b|(?:^|[\s,{])(?:img|icon|href)\s*:|@(?:import|font-face)\b|\burl\s*\(/i

/** The plate keeps the original source. Only drawing consumes these restrictions. */
export const prepareDiagram = (source: string): { code: string; alt: string } | undefined => {
  if (source.length > MAX_DIAGRAM_SOURCE) return undefined
  let code = source.replace(directive, '').trimStart()
  let title = ''
  if (code.startsWith('---')) {
    const front = frontMatter.exec(code)
    if (!front || front.index !== 0) return undefined
    title = titleLine.exec(front[1] ?? '')?.[1] ?? ''
    code = code.slice(front[0].length).trimStart()
  }
  if (!code || code.startsWith('---') || code.includes('%%{') || activeContent.test(code)) return undefined
  title = (title || titleLine.exec(code)?.[1] || '').trim().replace(/^(["'])(.*)\1$/, '$2').slice(0, 120)
  return { code, alt: title ? `Diagram: ${title}` : 'Diagram' }
}
