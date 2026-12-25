import { createElement, type ReactNode } from 'react'

// This is the grammar of the bundled drawings. Widen it explicitly when a drawing changes.
const attributes = {
  path: 'clip-rule d fill fill-opacity fill-rule opacity',
  g: 'clip-path data-ink fill-rule filter mask',
  defs: '',
  linearGradient: 'gradientUnits id x1 x2 y1 y2',
  radialGradient: 'cx cy gradientTransform gradientUnits id r',
  stop: 'offset stop-color stop-opacity',
  clipPath: 'id',
  mask: 'height id maskUnits style width x y',
  filter: 'color-interpolation-filters filterUnits height id width x y',
  feFlood: 'flood-opacity result',
  feBlend: 'in in2 result',
  feGaussianBlur: 'result stdDeviation',
} as const

interface DrawingNode {
  tag: keyof typeof attributes
  props: Record<string, string | { maskType: 'alpha' }>
  children: Array<DrawingNode | string>
}

/** Parse the children of a trusted build-time SVG. Every character must belong to the grammar. */
export const parseDrawing = (markup: string) => {
  const drawing: DrawingNode['children'] = []
  const stack: DrawingNode[] = []
  const token = /<\/([A-Za-z]+)>|<([A-Za-z]+)((?:[ \t\n]+[\w-]+="[^"<&]*")*)[ \t\n]*(\/?)>|[ \t\n]+/gy
  const attribute = /([\w-]+)="([^"]*)"/g
  const source = markup.replace(/\r\n?/g, '\n')
  while (token.lastIndex < source.length) {
    const offset = token.lastIndex
    const match = token.exec(source)
    if (!match) throw new Error(`Unexpected drawing markup at ${offset}`)
    const [raw, close, tag, attrs, selfClosing] = match
    if (close) {
      if (stack.pop()?.tag !== close) throw new Error(`Unexpected drawing end tag: ${close}`)
      continue
    }
    const children = stack.at(-1)?.children ?? drawing
    if (!tag) {
      children.push(raw)
      continue
    }
    if (!Object.hasOwn(attributes, tag)) throw new Error(`Unexpected drawing tag: ${tag}`)
    const name = tag as DrawingNode['tag']
    const props: DrawingNode['props'] = {}
    for (const [, key, value] of attrs!.matchAll(attribute)) {
      if (!attributes[name].split(' ').includes(key!)) throw new Error(`Unexpected attribute ${key} on ${name}`)
      const prop = key!.startsWith('data-') ? key! : key!.replace(/-([a-z])/g, (_, char: string) => char.toUpperCase())
      if (Object.hasOwn(props, prop)) throw new Error(`Duplicate drawing attribute: ${key}`)
      if (prop === 'style') {
        if (value !== 'mask-type:alpha') throw new Error('Unexpected drawing style')
        props.style = { maskType: 'alpha' }
      } else props[prop] = value!
    }
    const node: DrawingNode = { tag: name, props, children: [] }
    children.push(node)
    if (!selfClosing) stack.push(node)
  }
  if (stack.length) throw new Error(`Unclosed drawing tag: ${stack.at(-1)!.tag}`)
  return drawing
}

export const drawSvg = (drawing: ReturnType<typeof parseDrawing>, suffix?: string): ReactNode[] => {
  const draw = (node: DrawingNode | string, key: number): ReactNode => {
    if (typeof node === 'string') return node
    const props = { ...node.props, key }
    if (suffix) {
      for (const [name, value] of Object.entries(node.props)) {
        if (typeof value === 'string') {
          Object.assign(props, { [name]: name === 'id' ? `${value}-${suffix}` : value.replace(/url\(#([^)]*)\)/g, `url(#$1-${suffix})`) })
        }
      }
    }
    return createElement(node.tag, props, node.children.map(draw))
  }
  return drawing.map(draw)
}
