import { describe, expect, it } from 'vitest'

import { countTextChanges } from './counts'

const lines = (count: number, label = 'line'): string[] =>
  Array.from({ length: count }, (_, index) => `${label} ${index + 1}`)
const text = (rows: readonly string[]): string => `${rows.join('\n')}\n`

describe('countTextChanges', () => {
  it('counts nothing for identical text', () => {
    expect(countTextChanges('a\nb\n', 'a\nb\n')).toEqual({ added: 0, removed: 0 })
  })

  it('counts a one-line edit as one added and one removed', () => {
    const before = lines(10)
    const after = [...before]
    after[4] = 'changed'
    expect(countTextChanges(text(before), text(after))).toEqual({ added: 1, removed: 1 })
  })

  it('counts pure insertions and deletions', () => {
    const before = lines(10)
    expect(countTextChanges(text(before), text([...before.slice(0, 5), 'new', 'new 2', ...before.slice(5)])))
      .toEqual({ added: 2, removed: 0 })
    expect(countTextChanges(text(before), text([...before.slice(0, 3), ...before.slice(6)])))
      .toEqual({ added: 0, removed: 3 })
  })

  it('counts a changed final newline as a changed line', () => {
    expect(countTextChanges('a\nb\n', 'a\nb')).toEqual({ added: 1, removed: 1 })
  })

  it('counts scattered edits in a large file by the edits, not the span between them', () => {
    // Four one-line edits spread over 3,000 lines once read as ~2,900 changed lines.
    const before = lines(3_000)
    const after = [...before]
    for (const index of [100, 1_000, 2_000, 2_900]) after[index] = `edited ${index}`
    after.splice(1_500, 0, 'inserted')
    expect(countTextChanges(text(before), text(after))).toEqual({ added: 5, removed: 4 })
  })

  it('counts many interleaved edits exactly when the search budget runs out but the table fits', () => {
    // 1,001 replacements among 2,000 lines, the first and last included so
    // nothing trims: distance 2,002 against a band of 2,000, and 4,000,000
    // table cells, exactly the table's bound.
    const before = lines(2_000)
    const after = before.map((line, index) => (index % 2 === 0 || index === 1_999 ? `edited ${index}` : line))
    const replaced = after.filter((line, index) => line !== before[index]).length
    expect(countTextChanges(text(before), text(after))).toEqual({ added: replaced, removed: replaced })
  })

  it('still counts a large rewrite as every line, within bounded work', () => {
    const before = lines(3_000, 'old')
    const after = lines(3_000, 'new')
    expect(countTextChanges(text(before), text(after))).toEqual({ added: 3_000, removed: 3_000 })
  })
})
