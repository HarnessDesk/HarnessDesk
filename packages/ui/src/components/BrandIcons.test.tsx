import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import codexColour from '@lobehub/icons-static-svg/icons/codex-color.svg?raw'
import kimiColour from '@lobehub/icons-static-svg/icons/kimi-color.svg?raw'

import { BRANDS } from '../lib/brands'
import { BrandMark, COLOUR_FIXES, GitHubMark, HarnessMark, BUNDLED_MARKS } from './BrandIcons'

/**
 * Every brand mark comes from lobe-icons through this one wrapper, on the
 * same terms as a Lucide glyph: inline, sized by a prop, hidden from readers
 * unless labelled, with a one-colour drawing on currentColor always there. These tests hold that line for all of
 * them at once, so a new key in `BRANDS` without a file fails here, not in
 * someone's sidebar.
 */

describe('BrandMark', () => {
  it.each(BRANDS)('%s is an inline mark on currentColor, hidden from readers', (brand) => {
    const markup = renderToStaticMarkup(<BrandMark brand={brand} />)
    expect(markup).toMatch(/^<svg /)
    // The wrapper gives width and height one `size`, so the box has to start
    // at the origin and be square, or the drawing is stretched — which the
    // backreference is saying. Nearly all of lobe-icons is the 24-grid; the
    // few that are not would fail here rather than in somebody's sidebar.
    expect(/viewBox="([^"]+)"/.exec(markup)?.[1]).toMatch(/^0 0 (\d+) \1$/)
    expect(markup).toContain('fill="currentColor"')
    expect(markup).toContain('aria-hidden="true"')
    expect(markup).toContain('focusable="false"')
    expect(markup).toContain(`class="brand brand-${brand}"`)
    // The file's own chrome is gone: its title would be read aloud, and the
    // `flex:none;line-height:1` it carries on its root tag would fight the
    // size prop. Only the root tag — a `style` *inside* the drawing is part
    // of the drawing, as Poolside's `mask-type:alpha` is.
    expect(markup).not.toContain('<title>')
    expect(/^<svg [^>]*>/.exec(markup)![0]).not.toContain('style=')
    // And there is a drawing left.
    expect(markup).toMatch(/<path/)
  })

  it('gives every id it inlines a name of its own, and still points at it', () => {
    // Two files in the collection define something and refer to it, and
    // OpenClaw calls its clip path `a`. Inlined, that id lands in the page's
    // own document, where `url(#a)` finds whichever `a` comes first.
    for (const brand of BRANDS) {
      const markup = renderToStaticMarkup(<BrandMark brand={brand} />)
      // A capture that somehow did not match reads as '', which fails both
      // assertions below rather than being filtered quietly out of them.
      const all = (pattern: RegExp) => [...markup.matchAll(pattern)].map((match) => match[1] ?? '')
      const ids = all(/id="([^"]*)"/g)
      const refs = all(/url\(#([^)]*)\)/g)
      for (const id of ids) expect(id.startsWith(`brand-${brand}-`)).toBe(true)
      for (const ref of refs) expect(ids).toContain(ref)
    }
  })

  it('is not vacuous about that — these two marks really do carry ids', () => {
    expect(renderToStaticMarkup(<BrandMark brand="openclaw" />)).toMatch(/id="brand-openclaw-a-/)
    expect(renderToStaticMarkup(<BrandMark brand="poolside" />)).toMatch(/id="brand-poolside-/)
  })

  it('gives each copy of a mark its own ids, so a copy in a hidden page never takes another copy\'s gradient', () => {
    // `url(#id)` resolves to the first element in the document with that id. When that first copy sits in a page
    // the app keeps mounted but hidden (display: none), its gradient paints nothing, and a later copy whose paths
    // point at the shared id drew nothing either (the Codex mark on Settings › Runtimes).
    const host = document.createElement('div')
    host.innerHTML = renderToStaticMarkup(<><BrandMark brand="codex" /><BrandMark brand="codex" /></>)
    const [first, second] = [...host.querySelectorAll('svg')].map((svg) => ({
      ids: [...svg.querySelectorAll('[id]')].map((node) => node.id),
      refs: [...svg.innerHTML.matchAll(/url\(#([^)]*)\)/g)].map((match) => match[1]),
    }))
    expect(first!.ids.length).toBeGreaterThan(0)
    expect(first!.ids.filter((id) => second!.ids.includes(id))).toEqual([])
    for (const mark of [first!, second!]) for (const ref of mark.refs) expect(mark.ids).toContain(ref)
  })

  it('draws each mark on the box its own file declares', () => {
    // Every mark this app ships is the 24-grid — but read from the file, not
    // asserted over it: the day one is not, it renders right instead of clipped.
    expect(renderToStaticMarkup(<BrandMark brand="codex" />)).toContain('viewBox="0 0 24 24"')
  })

  it('defaults to 16px and takes a size', () => {
    expect(renderToStaticMarkup(<BrandMark brand="codex" />)).toContain('width="16" height="16"')
    expect(renderToStaticMarkup(<BrandMark brand="codex" size={12} />)).toContain('width="12" height="12"')
  })

  it('speaks its name when labelled, for a mark that stands alone', () => {
    const markup = renderToStaticMarkup(<BrandMark brand="cursor" label="Cursor" />)
    expect(markup).toContain('role="img"')
    expect(markup).toContain('aria-label="Cursor"')
    expect(markup).not.toContain('aria-hidden')
  })

  it('passes className and other props through', () => {
    const markup = renderToStaticMarkup(<BrandMark brand="claude" className="avatar" data-x="" />)
    expect(markup).toContain('class="brand brand-claude avatar"')
    expect(markup).toContain('data-x=""')
  })

  it('draws different companies differently', () => {
    const paths = (brand: (typeof BRANDS)[number]) => renderToStaticMarkup(<BrandMark brand={brand} />).replace(/^<svg[^>]*>/, '')
    expect(paths('openai')).not.toBe(paths('codex'))
    expect(paths('claude')).not.toBe(paths('claudecode'))
    expect(paths('gemini')).not.toBe(paths('geminicli'))
  })

  it('draws a maker in its own colours beside its one-colour twin', () => {
    const markup = renderToStaticMarkup(<BrandMark brand="claude" />)
    expect(markup).toContain('<g data-ink="colour">')
    expect(markup).toContain('<g data-ink="mono" fill-rule="evenodd">')
    expect(markup).toContain('fill="#D97757"')
  })

  it('draws a maker the collection has no colours for in ink alone', () => {
    const markup = renderToStaticMarkup(<BrandMark brand="cursor" />)
    expect(markup).not.toContain('data-ink')
    expect(markup).toContain('<g fill-rule="evenodd">')
  })

  it('keeps the two drawings of one brand apart in their ids', () => {
    const markup = renderToStaticMarkup(<BrandMark brand="openclaw" />)
    expect(markup).toMatch(/id="brand-openclaw-a-/)
    expect(markup).toMatch(/id="brand-openclaw-colour-/)
  })

  it('takes the app-icon tile off Codex and gives Kimi its K in ink', () => {
    // Each fix has to find what it removes: a release of the collection that
    // redraws either file fails here rather than shipping a white square.
    expect(COLOUR_FIXES.codex!(codexColour)).not.toBe(codexColour)
    expect(COLOUR_FIXES.kimi!(kimiColour)).not.toBe(kimiColour)
    const colourOf = (brand: 'codex' | 'kimi') =>
      /<g data-ink="colour">([\s\S]*?)<\/g><g data-ink="mono"/.exec(renderToStaticMarkup(<BrandMark brand={brand} />))?.[1] ?? ''
    expect(colourOf('codex')).toMatch(/<path/)
    expect(colourOf('codex')).not.toContain('#fff')
    expect(colourOf('kimi')).not.toContain('#fff')
    expect(colourOf('kimi')).toContain('fill="currentColor"')
  })
})

describe('brand mark ids across React roots', () => {
  it('keeps two roots\' copies of a mark apart, since the preview mounts fixtures as second roots', () => {
    // Each renderToStaticMarkup call is a root of its own: useId would give both first marks the same suffix.
    const first = renderToStaticMarkup(<BrandMark brand="codex" />)
    const second = renderToStaticMarkup(<BrandMark brand="codex" />)
    const ids = (markup: string) => [...markup.matchAll(/id="([^"]*)"/g)].map((match) => match[1])
    expect(ids(first).length).toBeGreaterThan(0)
    expect(ids(first).filter((id) => ids(second).includes(id))).toEqual([])
  })
})

describe('bundled SVG drawings', () => {
  const tree = (parent: Element): unknown[] => Array.from(parent.childNodes, (node) => {
    if (!(node instanceof Element)) return [node.nodeType, node.nodeValue]
    const attributes = Object.fromEntries(Array.from(node.attributes, ({ name, value }) => [
      name,
      name === 'id'
        ? value.replace(/-[a-z0-9]+$/, '')
        : value.replace(/url\(#([^)]*)-[a-z0-9]+\)/g, 'url(#$1)'),
    ]))
    return [node.localName, node.namespaceURI, attributes, tree(node)]
  })

  it.each([...BRANDS, 'github' as const, 'harnessdesk' as const])('keeps the browser-parsed %s child tree', (brand) => {
    const host = document.createElement('div')
    host.innerHTML = renderToStaticMarkup(brand === 'github' ? <GitHubMark /> :
      brand === 'harnessdesk' ? <HarnessMark /> : <BrandMark brand={brand} />)
    const expected = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    expected.innerHTML = BUNDLED_MARKS[brand]
      .replace(/id="([^"]+)"/g, 'id="$1-reference"')
      .replace(/url\(#([^)]*)\)/g, 'url(#$1-reference)')
    expect(tree(host.firstElementChild!)).toEqual(tree(expected))
  })
})
