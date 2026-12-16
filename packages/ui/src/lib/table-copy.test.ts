import { describe, expect, it } from 'vitest'

import { tableToTsv } from './table-copy'

const parse = (html: string): HTMLTableElement => {
  const host = document.createElement('div')
  host.innerHTML = html
  return host.querySelector('table')!
}

describe('tableToTsv', () => {
  it('writes the header first, then one line per row', () => {
    const table = parse(
      '<table><thead><tr><th>Name</th><th>Size</th></tr></thead><tbody><tr><td>a.ts</td><td>3</td></tr><tr><td>b.ts</td><td>9</td></tr></tbody></table>',
    )
    expect(tableToTsv(table)).toBe('Name\tSize\na.ts\t3\nb.ts\t9')
  })

  it('keeps empty cells so the columns stay aligned', () => {
    const table = parse('<table><tr><td>a</td><td></td><td>c</td></tr></table>')
    expect(tableToTsv(table)).toBe('a\t\tc')
  })

  it('treats a merged cell as one cell and repeats nothing', () => {
    const table = parse('<table><tr><td colspan="2">wide</td><td>x</td></tr><tr><td>1</td><td>2</td><td>3</td></tr></table>')
    expect(tableToTsv(table)).toBe('wide\tx\n1\t2\t3')
  })

  it('replaces tabs and line breaks inside a cell with a space, and trims', () => {
    const table = parse('<table><tr><td>  one\ttwo\nthree  </td><td>x</td></tr></table>')
    expect(tableToTsv(table)).toBe('one two three\tx')
  })

  it('reduces inline code and links to their text', () => {
    const table = parse('<table><tr><td><code>pnpm test</code></td><td><a href="https://example.com">docs</a></td></tr></table>')
    expect(tableToTsv(table)).toBe('pnpm test\tdocs')
  })
})
