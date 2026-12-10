import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { DiffView } from './DiffView'
import { lookalikeParts } from './lookalikes'

describe('characters that pass for a plain one', () => {
  it('cuts the text around each one and leaves plain runs whole', () => {
    expect(lookalikeParts('# Lantern Drift - beta')).toEqual(['# Lantern Drift - beta'])
    expect(lookalikeParts('# Lantern Drift — beta')).toEqual([
      '# Lantern Drift ',
      { char: '—', name: 'Em dash (U+2014), not a hyphen' },
      ' beta',
    ])
    expect(lookalikeParts('– ')).toEqual([
      { char: '–', name: 'En dash (U+2013), not a hyphen' },
      { char: ' ', name: 'Non-breaking space (U+00A0), not a space' },
    ])
    // Curly quotes are prose, not lookalikes.
    expect(lookalikeParts('it’s “fine”')).toEqual(['it’s “fine”'])
  })

  // Blind tests rounds 21–25 (G4/G5): the agent replaced an em dash with a
  // hyphen, the diff was current, and the line still read as an em dash,
  // because a code face draws both one cell wide. The em dash is marked and
  // named where it is drawn; the hyphen is not.
  it('marks an em dash in a diff and leaves a hyphen plain, in changed words too', () => {
    const before = renderToStaticMarkup(<DiffView diff={'@@ -1 +1 @@\n-# Lantern Drift\n+# Lantern Drift — beta'} />)
    expect(before).toMatch(/<span data-lookalike="" class="[^"]*" title="Em dash \(U\+2014\), not a hyphen">—<\/span>/)
    const after = renderToStaticMarkup(<DiffView diff={'@@ -1 +1 @@\n-# Lantern Drift — beta\n+# Lantern Drift - beta'} />)
    expect(after.match(/data-lookalike/g)).toHaveLength(1)
    expect(after.replace(/<!-- -->|<[^>]+>/g, '')).toContain('Lantern Drift - beta')
    // Only a line the change touched is marked: prose that keeps its em
    // dashes would otherwise be covered in outlines.
    const unchanged = renderToStaticMarkup(<DiffView diff={'@@ -1,2 +1,2 @@\n a — b\n-old\n+new'} />)
    expect(unchanged).not.toContain('data-lookalike')
    expect(unchanged.replace(/<!-- -->|<[^>]+>/g, '')).toContain('a — b')
  })
})
