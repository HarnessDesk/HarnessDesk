export const MAX_DIAGRAM_SOURCE = 20_000

export interface DiagramPalette {
  dark: boolean
  background: string
  node: string
  ink: string
  line: string
  edge: string
  font: string
  size: string
}

export const readDiagramPalette = (element: Element, dark: boolean, authored: boolean): DiagramPalette => {
  const style = getComputedStyle(element)
  const token = (name: string) => style.getPropertyValue(name).trim()
  return {
    dark: dark && !authored,
    background: token(authored ? '--hd-diagram-light-fill' : '--hd-code-fill'),
    node: token(authored ? '--hd-diagram-light-node' : '--hd-background'),
    ink: token(authored ? '--hd-diagram-light-ink' : '--hd-foreground'),
    line: token(authored ? '--hd-diagram-light-line' : '--hd-tertiary-foreground'),
    edge: token(authored ? '--hd-diagram-light-edge' : '--hd-border-heavy'),
    font: token('--hd-font-activity'),
    size: token('--hd-text'),
  }
}

const diagramType = /^(?:flowchart(?:-elk)?|graph|sequenceDiagram|classDiagram(?:-v2)?|stateDiagram(?:-v2)?|erDiagram|gantt|pie)(?=[\s;]|$)/
const leadingMetadata = /^(?:[\t ]*\r?\n)*(?:([\t ]*)---[\t ]*\r?\n(?:[^\n]*\n)*?\1---[\t ]*(?:\r?\n|$)|[\t ]*%%(?:\{[\s\S]*?\}%%|(?!\{)[^\r\n]*))/

/** Inspect the prefix for routing. The drawing receives the source verbatim. */
export const supportsDiagram = (source: string): boolean => {
  if (source.length > MAX_DIAGRAM_SOURCE) return false
  let prefix = source
  while (true) {
    const metadata = leadingMetadata.exec(prefix)
    if (!metadata) return diagramType.test(prefix.trimStart())
    prefix = prefix.slice(metadata[0].length)
  }
}

export const hasDiagramColors = (source: string): boolean => /^[\t ]*(?:style|classDef|linkStyle)\s/im.test(source)
  || /;[\t ]*(?:style|classDef|linkStyle)\s/i.test(source)

export const diagramAlt = (source: string, svgTitle?: string): string => {
  const title = (svgTitle?.trim() || /^[\t ]*(?:(?:accTitle|title)[\t ]*:[\t ]*|title[\t ]+)([^\r\n]+)/im.exec(source)?.[1]?.trim())
    ?.split(/\r?\n/, 1)[0]?.slice(0, 160)
  const plain = title?.replace(/^(["'])(.+)\1$/, '$2')
  return plain && !/^["'|>]|["']$/.test(plain) ? 'Diagram: ' + plain : 'Diagram'
}
