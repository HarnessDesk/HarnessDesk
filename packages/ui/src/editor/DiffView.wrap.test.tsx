import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { DiffView } from './DiffView'
import diffCss from './DiffView.module.css?raw'

const DIFF = [
  '--- ~/.cursor/skills/code-review/SKILL.md',
  '+++ ~/.cursor/skills/code-review/SKILL.md',
  '@@ -1,2 +1,2 @@',
  '-was',
  '+is',
].join('\n')

describe('DiffView wrapping', () => {
  it('renders blank gutters for input-only lines and numbers real hunks', () => {
    const markup = renderToStaticMarkup(<DiffView diff={'-old\n+new\n@@ -5 +7 @@\n-before\n+after'} options={false} />)
    const rows = [...markup.matchAll(/<tr[^>]*>(.*?)<\/tr>/g)].map(match => [...match[1]!.matchAll(/<td[^>]*>(.*?)<\/td>/g)].map(cell => cell[1]))
    expect(rows[0]?.slice(0, 2)).toEqual(['', ''])
    expect(rows[1]?.slice(0, 2)).toEqual(['', ''])
    expect(rows.at(-2)?.slice(0, 2)).toEqual(['5', ''])
    expect(rows.at(-1)?.slice(0, 2)).toEqual(['', '7'])
  })
  it('wraps by default in every pane', () => {
    expect(renderToStaticMarkup(<DiffView diff={DIFF} />)).toContain('data-wrap')
  })

  it('allows an explicit unwrapped view', () => {
    expect(renderToStaticMarkup(<DiffView diff={DIFF} wrap={false} />)).not.toContain('data-wrap')
  })

  it('marks the table when asked, which is what the stylesheet keys on', () => {
    const markup = renderToStaticMarkup(<DiffView diff={DIFF} wrap />)
    expect(markup).toContain('data-wrap')
    // On the table, not the scroller: `table-layout: fixed` and the gutter
    // width both belong to the table, and putting the hook anywhere else
    // makes them silently not apply.
    expect(markup).toMatch(/<table[^>]*data-wrap/)
  })

  it('keeps a line number whole: its column is as wide as the longest one, and it never wraps', () => {
    const at = (line: number) => renderToStaticMarkup(<DiffView diff={`@@ -${line},1 +${line},1 @@\n-was\n+is`} wrap />)
    expect(at(4408)).not.toContain('--diff-gutter')
    expect(at(12044)).toMatch(/--diff-gutter: ?calc\(5ch \+ 16px\)/)
    expect(diffCss).toMatch(/\.table\[data-wrap\] \.gutter \{[^}]*var\(--diff-gutter, calc\(4ch \+ 16px\)\)[^}]*white-space: nowrap/)
  })

  it('renders the same rows either way — wrapping is presentation, not content', () => {
    const rows = (markup: string) => (markup.match(/<tr/g) ?? []).length
    expect(rows(renderToStaticMarkup(<DiffView diff={DIFF} wrap />))).toBe(
      rows(renderToStaticMarkup(<DiffView diff={DIFF} wrap={false} />)),
    )
  })
})

it('keeps patch rows horizontally contained by their own scroll box', () => {
  expect(diffCss).toMatch(/\.scroll\s*\{[^}]*overflow-x:\s*auto/s)
})

describe('DiffView in a narrow pane (M14)', () => {
  const added = ['@@ -0,0 +1,3 @@', '+def run():', '+    return subprocess.run(', '+\t\tcwd=tmp_path)'].join('\n')

  it("draws no blank column for the side a new file does not have", () => {
    const markup = renderToStaticMarkup(<DiffView diff={added} options={false} />)
    const cells = [...markup.matchAll(/<tr[^>]*>(.*?)<\/tr>/g)].at(-1)![1]!.match(/<td/g)!
    // One line-number column and the code.
    expect(cells).toHaveLength(2)
  })

  it('keeps both columns when a hunk has both sides', () => {
    const markup = renderToStaticMarkup(<DiffView diff={'@@ -1 +1 @@\n-was\n+is'} options={false} />)
    expect([...markup.matchAll(/<tr[^>]*>(.*?)<\/tr>/g)].at(-1)![1]!.match(/<td/g)!).toHaveLength(3)
  })

  it("hangs a wrapped line's continuation under its own indentation", () => {
    const markup = renderToStaticMarkup(<DiffView diff={added} options={false} wrap />)
    expect(markup).toContain('--diff-hang:4ch')
    expect(markup).toContain('--diff-hang:8ch')
    // Unwrapped, nothing hangs.
    expect(renderToStaticMarkup(<DiffView diff={added} options={false} wrap={false} />)).not.toContain('--diff-hang')
    expect(diffCss).toMatch(/\.table\[data-wrap\] \.codeLine\s*\{[^}]*text-indent/s)
  })
})

