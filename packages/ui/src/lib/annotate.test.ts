import ts from '@typescript/typescript6'
import { describe, expect, it } from 'vitest'

import {
  ANNOTATE_ALIVE,
  ANNOTATE_SOURCE,
  annotateCall,
  annotationContext,
  annotationChipName,
  annotationSummary,
  readAnnotations,
  type PageAnnotation,
} from './annotate'

/** Every identifier the parsed source names — comments and strings are not code. */
const identifiersOf = (source: string): Set<string> => {
  const names = new Set<string>()
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) names.add(node.text)
    ts.forEachChild(node, visit)
  }
  visit(ts.createSourceFile('overlay.js', source, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS))
  return names
}

const page = { title: 'Example Domain', url: 'https://example.com/' }

const comment = (over: Partial<PageAnnotation> = {}): PageAnnotation => ({
  n: 1,
  kind: 'element',
  comment: 'make this heading larger',
  target: 'Example Domain',
  selector: 'body > div > h1',
  rect: { x: 560, y: 114, width: 200, height: 32 },
  viewport: { width: 720, height: 800 },
  ...over,
})

describe('the block that travels with the picture', () => {
  it('says what was pointed at, where it is, and what was said about it', () => {
    const text = annotationContext(page, [comment()])
    expect(text).toContain('# Page annotations:')
    expect(text).toContain('Page URL: https://example.com/')
    expect(text).toContain('## Comment 1')
    expect(text).toContain('Target: "Example Domain"')
    expect(text).toContain('Target selector: body > div > h1')
    expect(text).toContain('Node position: (560, 114) in 720x800 viewport')
    expect(text).toContain('make this heading larger')
  })

  it('numbers a region and a drawing as themselves', () => {
    const text = annotationContext(page, [
      comment({ n: 1 }),
      comment({ n: 2, kind: 'region', target: undefined, selector: undefined, comment: 'too tight' }),
      comment({ n: 3, kind: 'drawing', target: undefined, selector: undefined, comment: '', strokes: 4 }),
    ])
    expect(text).toContain('## Comment 2')
    expect(text).toContain('Region: 200 × 32 at (560, 114)')
    expect(text).toContain('## Drawing 3')
    expect(text).toContain('Freehand marks: 4 strokes')
    // A mark can speak for itself; an empty "Comment:" heading would only
    // promise a sentence that is not there.
    expect(text).not.toContain('Comment:\n\n')
  })

  it('says the picture is missing rather than pretending it is attached', () => {
    const text = annotationContext(page, [comment()], { withImage: false })
    expect(text).toContain('this runtime takes no images')
    expect(text).not.toContain('The attached image')
  })

  it('counts the marks the way the notice reads them', () => {
    expect(annotationSummary([comment()])).toBe('1 comment')
    expect(annotationSummary([comment(), comment({ n: 2 })])).toBe('2 comments')
    expect(annotationSummary([comment(), comment({ n: 2, kind: 'drawing' })])).toBe('1 comment and 1 drawing')
    // UX round 12-15: the chip says what will be sent, not only how much.
    expect(annotationChipName([comment()])).toBe('Page comment: “make this heading larger”')
    expect(annotationChipName([comment({ comment: 'two\n lines' }), comment({ n: 2, kind: 'drawing', comment: '' })])).toBe('Page comments: “two lines” and 1 more')
    expect(annotationChipName([comment({ kind: 'drawing', comment: '' })])).toBe('Page annotations — 1 drawing')
  })
})

describe('the overlay, as source', () => {
  it('installs itself in a document, and answers before anything is marked', () => {
    // The real risk in shipping a function as its own text is that it stops
    // being one: this evaluates the actual string the pane injects.
    const value = window.eval(ANNOTATE_SOURCE) as unknown
    expect(value).toBe(true)
    expect(window.eval(ANNOTATE_ALIVE)).toBe(true)
    expect(window.eval(annotateCall('list'))).toEqual([])
    // A second injection is a restart, not a second overlay: the three
    // layers it puts on the body stay three.
    window.eval(ANNOTATE_SOURCE)
    const layers = [...document.body.children].filter((node) => node.hasAttribute('data-hd-annotate'))
    expect(layers.length).toBe(3)
  })

  it('switches tool, clears, and comes down again', () => {
    window.eval(ANNOTATE_SOURCE)
    expect(() => window.eval(annotateCall('setMode', 'draw'))).not.toThrow()
    expect(() => window.eval(annotateCall('clear'))).not.toThrow()
    window.eval(annotateCall('stop'))
    expect(window.eval(ANNOTATE_ALIVE)).toBe(false)
  })

  it('opens the comment field above a mark near the bottom edge, inside the window', () => {
    const height = window.innerHeight
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 600 })
    // A page can size its root past the window; what is visible is the window.
    Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: 900 })
    try {
      window.eval(ANNOTATE_SOURCE)
      window.eval(annotateCall('setMode', 'comment'))
      const layer = [...document.body.children].find((node) => node.hasAttribute('data-hd-annotate')) as HTMLElement
      const at = (type: string, x: number, y: number) =>
        layer.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y }))
      // A region dragged just above the bottom edge: no room below for the field.
      at('mousedown', 40, 556)
      at('mouseup', 160, 590)
      const field = document.querySelector<HTMLTextAreaElement>('textarea[placeholder="Add a comment…"]')!
      const bubble = field.closest<HTMLElement>('[data-hd-annotate-comment]')!
      expect(bubble.style.display).toBe('flex')
      const top = parseFloat(bubble.style.top)
      expect(top).toBeLessThan(556)
      expect(top).toBeGreaterThanOrEqual(8)
      // A region with room under it still gets the field below.
      window.eval(annotateCall('clear'))
      at('mousedown', 40, 100)
      at('mouseup', 160, 140)
      expect(parseFloat(bubble.style.top)).toBe(148)
    } finally {
      window.eval(annotateCall('stop'))
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: height })
      delete (document.documentElement as unknown as Record<string, unknown>)['clientHeight']
    }
  })

  // UX round 12-15: Enter in the comment field saved the pin and started the game under it.
  it('keeps the keys and clicks it handles from the page', () => {
    const heard: string[] = []
    const listen = (event: Event) => heard.push(`${event.type}${event instanceof KeyboardEvent ? `:${event.key}` : ''}`)
    const types = ['keydown', 'keyup', 'keypress', 'mousedown', 'mouseup', 'click']
    for (const type of types) { window.addEventListener(type, listen); document.addEventListener(type, listen) }
    try {
      window.eval(ANNOTATE_SOURCE)
      window.eval(annotateCall('setMode', 'comment'))
      const layer = [...document.body.children].find((node) => node.hasAttribute('data-hd-annotate')) as HTMLElement
      const at = (type: string, x: number, y: number) =>
        layer.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y }))
      at('mousedown', 40, 100)
      at('mouseup', 160, 140)
      at('click', 160, 140)
      const field = document.querySelector<HTMLTextAreaElement>('textarea[placeholder="Add a comment…"]')!
      field.value = 'Title is clipped'
      const key = (type: string, target: EventTarget, name: string) =>
        target.dispatchEvent(new KeyboardEvent(type, { key: name, bubbles: true, cancelable: true }))
      key('keydown', field, 'x')
      key('keyup', field, 'x')
      key('keydown', field, 'Enter')
      // The field has closed; the key-up lands on the page.
      key('keyup', document.body, 'Enter')
      expect(window.eval(annotateCall('list'))).toHaveLength(1)
      expect(heard).toEqual([])

      // The save button, too.
      at('mousedown', 40, 300)
      at('mouseup', 160, 340)
      const accept = [...field.closest('[data-hd-annotate-comment]')!.querySelectorAll('button')].find(node => node.textContent === 'Add comment')!
      for (const type of ['mousedown', 'mouseup', 'click']) accept.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }))
      expect(window.eval(annotateCall('list'))).toHaveLength(2)
      expect(heard).toEqual([])

      // Only that one key-up: the page's own keys after it reach the page.
      key('keyup', document.body, 'Enter')
      expect(heard).toEqual(['keyup:Enter', 'keyup:Enter'])
    } finally {
      window.eval(annotateCall('stop'))
      for (const type of types) { window.removeEventListener(type, listen); document.removeEventListener(type, listen) }
    }
  })

  // UX round 12-15: in the Desktop preview the field shrank with the fitted page to a few pixels of text.
  it('keeps the field and the numbers at interface size on a page shown smaller', () => {
    try {
      window.eval(ANNOTATE_SOURCE)
      window.eval(annotateCall('setMode', 'comment'))
      window.eval(annotateCall('setScale', '0.5'))
      const layer = [...document.body.children].find((node) => node.hasAttribute('data-hd-annotate')) as HTMLElement
      const at = (type: string, x: number, y: number) =>
        layer.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y }))
      at('mousedown', 40, 100)
      at('mouseup', 160, 140)
      const field = document.querySelector<HTMLTextAreaElement>('textarea[placeholder="Add a comment…"]')!
      const bubble = field.closest<HTMLElement>('[data-hd-annotate-comment]')!
      expect(bubble.style.transform).toBe('scale(2)')
      expect(bubble.style.transformOrigin).toMatch(/^0(px)? 0(px)?/)
      field.value = 'Too small'
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      const number = [...document.querySelectorAll<HTMLElement>('[data-hd-annotate]')].find(node => node.childElementCount === 0 && node.textContent === '1' && !node.closest('[data-hd-annotate-comment]'))!
      expect(number.style.transform).toBe('scale(2)')
      // Shown at its own size again, everything goes back to its own size.
      window.eval(annotateCall('setScale', '1'))
      expect(bubble.style.transform).toBe('')
      expect(number.style.transform).toBe('')
    } finally {
      window.eval(annotateCall('stop'))
    }
  })

  // UX round 12-15: a one-line box showed only the tail of a longer comment, beside an unlabelled ↵.
  it('takes a comment of several lines and says what its button does', () => {
    try {
      window.eval(ANNOTATE_SOURCE)
      window.eval(annotateCall('setMode', 'comment'))
      const layer = [...document.body.children].find((node) => node.hasAttribute('data-hd-annotate')) as HTMLElement
      const at = (type: string, x: number, y: number) =>
        layer.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y }))
      at('mousedown', 40, 100)
      at('mouseup', 160, 140)
      const field = document.querySelector<HTMLTextAreaElement>('textarea[placeholder="Add a comment…"]')!
      const accept = [...field.closest('[data-hd-annotate-comment]')!.querySelectorAll('button')].find(node => node.textContent === 'Add comment')!
      expect(accept.textContent).toBe('Add comment')
      expect(accept.title).toContain('Enter')
      expect(field.style.overflowY).toBe('hidden')
      expect(field.closest<HTMLElement>('[data-hd-annotate-comment]')!.style.colorScheme).toBe('light')
      // Shift+Enter is a new line, not a save.
      field.value = 'The helper text wraps badly.'
      const shifted = new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true })
      field.dispatchEvent(shifted)
      expect(shifted.defaultPrevented).toBe(false)
      expect(window.eval(annotateCall('list'))).toHaveLength(0)
      field.value = 'The helper text wraps badly.\nKeep it to one line.'
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      expect(window.eval(annotateCall('list'))[0].comment).toBe('The helper text wraps badly.\nKeep it to one line.')
    } finally {
      window.eval(annotateCall('stop'))
    }
  })

  // UX round 12-16: the box gave no hint of what was being commented on, and no way out but Escape.
  it('says what the comment is about, numbers it, and can be cancelled', () => {
    try {
      window.eval(ANNOTATE_SOURCE)
      window.eval(annotateCall('setMode', 'comment'))
      const layer = [...document.body.children].find((node) => node.hasAttribute('data-hd-annotate')) as HTMLElement
      const at = (type: string, x: number, y: number) =>
        layer.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y }))
      at('mousedown', 40, 100)
      at('mouseup', 160, 140)
      const field = document.querySelector<HTMLTextAreaElement>('textarea[placeholder="Add a comment…"]')!
      const card = field.closest<HTMLElement>('[data-hd-annotate-comment]')!
      expect(card.textContent).toContain('Comment on this area')
      expect(card.textContent).toContain('Shift+Enter for a new line')
      const buttons = [...card.querySelectorAll('button')].map(node => node.textContent)
      expect(buttons).toEqual(['Cancel', 'Add comment'])
      // The card names the number the mark will wear.
      expect([...card.querySelectorAll('span')].some(node => node.textContent === '1')).toBe(true)
      field.value = 'Not this one'
      const cancel = [...card.querySelectorAll('button')].find(node => node.textContent === 'Cancel')!
      cancel.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      expect(card.style.display).toBe('none')
      expect(field.value).toBe('')
      expect(window.eval(annotateCall('list'))).toHaveLength(0)
    } finally {
      window.eval(annotateCall('stop'))
    }
  })

  // UX round 12-16: the card's button was its own blue, not the app's filled action.
  it('draws the card and marks in the colours the app hands it', () => {
    try {
      window.eval(ANNOTATE_SOURCE)
      window.eval(annotateCall('setMode', 'comment'))
      const theme = JSON.stringify({ action: 'rgb(20, 20, 20)', 'action-ink': 'rgb(250, 250, 250)', surface: 'rgb(30, 30, 30)', accent: 'rgb(229, 229, 229)', 'accent-ink': 'rgb(23, 23, 23)', scheme: 'dark', ink: 'url(https://example.com/x)' })
      window.eval(annotateCall('setTheme', theme))
      const layer = [...document.body.children].find((node) => node.hasAttribute('data-hd-annotate')) as HTMLElement
      const at = (type: string, x: number, y: number) =>
        layer.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y }))
      at('mousedown', 40, 100)
      at('mouseup', 160, 140)
      const card = document.querySelector<HTMLElement>('[data-hd-annotate-comment]')!
      const holder = card.parentElement!
      expect(holder.style.getPropertyValue('--hda-action')).toBe('rgb(20, 20, 20)')
      expect(holder.style.getPropertyValue('--hda-accent')).toBe('rgb(229, 229, 229)')
      // A light accent carries dark numbers: the number is drawn in the theme's ink for the accent.
      expect(holder.style.getPropertyValue('--hda-accent-ink')).toBe('rgb(23, 23, 23)')
      const numeral = [...card.querySelectorAll<HTMLElement>('span')].find(node => node.textContent === '1')!
      expect(numeral.style.color).toContain('--hda-accent-ink')
      // A value that is not a colour is never set.
      expect(holder.style.getPropertyValue('--hda-ink')).toBe('')
      expect(card.style.colorScheme).toBe('dark')
      const accept = [...card.querySelectorAll('button')].find(node => node.textContent === 'Add comment')!
      expect(accept.style.background).toContain('--hda-action')
      // Its size comes from the app's small-button tokens too.
      expect(accept.style.height).toContain('--hda-button-height')
      expect(accept.style.fontSize).toContain('--hda-button-text')
    } finally {
      window.eval(annotateCall('stop'))
    }
  })

  it('reaches for nothing this module holds', () => {
    // It is stringified, so anything it did not bring with it is a reference
    // to nothing once it lands in the guest. Read the identifiers, not the
    // text: the transform may keep the function's comments, and prose in a
    // comment is no reference.
    const names = identifiersOf(ANNOTATE_SOURCE)
    expect(names.size).toBeGreaterThan(0)
    for (const name of ['ANNOTATION_LABEL', 'annotationContext', 'annotationSummary', 'place', 'lines']) {
      expect(names.has(name), name).toBe(false)
    }
  })

  it('reads a reference in code and not one in a comment or a string', () => {
    const names = identifiersOf("(function () { /* place */ const s = 'lines'; return place })()")
    expect(names.has('place')).toBe(true)
    expect(names.has('lines')).toBe(false)
    expect(identifiersOf('// place\n1').has('place')).toBe(false)
  })
})

describe('what came back from the page', () => {
  it('keeps a well-formed list exactly, order and all', () => {
    const list = [comment({ n: 1 }), comment({ n: 2, kind: 'drawing', comment: '', strokes: 3 })]
    expect(readAnnotations(list)).toEqual(list)
  })

  it('is not a list, is not annotations', () => {
    expect(readAnnotations(null)).toEqual([])
    expect(readAnnotations('The page says hi')).toEqual([])
    expect(readAnnotations({ length: 2 })).toEqual([])
  })

  it('drops what is malformed and keeps what is not', () => {
    const kept = comment()
    const out = readAnnotations([
      kept,
      { ...comment({ n: 2 }), kind: 'script' },
      { ...comment({ n: 3 }), rect: { x: Number.NaN, y: 0, width: 1, height: 1 } },
      { ...comment({ n: 0 }) },
      'not an object',
    ])
    expect(out).toEqual([kept])
  })

  it('caps what a guest can say, in count and in length', () => {
    const flood = Array.from({ length: 500 }, (_, index) =>
      comment({ n: index + 1, comment: 'x'.repeat(100_000), selector: 'y'.repeat(10_000) }),
    )
    const out = readAnnotations(flood)
    expect(out.length).toBe(100)
    expect(out[0]!.comment.length).toBe(4000)
    expect(out[0]!.selector!.length).toBe(500)
  })

  it('rounds coordinates to integers on the way in', () => {
    const out = readAnnotations([comment({ rect: { x: 1.4, y: 2.6, width: 3.5, height: 4.4 } })])
    expect(out[0]!.rect).toEqual({ x: 1, y: 3, width: 4, height: 4 })
  })
})
