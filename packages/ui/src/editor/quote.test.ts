import { expect, it } from 'vitest'
import { quoteDiffLines, quoteSelection, previewSelection } from './quote'

it('quotes a one-based inclusive line range and the file language', () => {
  expect(quoteSelection('src/auth.ts', 'one\ntwo\nthree', 4, 8)).toBe('src/auth.ts:2\n```typescript\ntwo\n```\n')
  expect(quoteSelection('src/auth.ts', 'one\ntwo\nthree', 0, 8)).toBe('src/auth.ts:1–2\n```typescript\none\ntwo\n```\n')
})
it('uses a fence longer than every selected backtick run without changing bytes', () => {
  expect(quoteSelection('README.md', '```js\nx\n```', 0, 11)).toBe('README.md:1–3\n````markdown\n```js\nx\n```\n````\n')
})
it('maps only unique Preview source matches and otherwise quotes the path alone', () => {
  expect(previewSelection('README.md', '# Intro\n\nUnique words here.', 'Unique words')).toBe('README.md:3\n```markdown\nUnique words\n```\n')
  expect(previewSelection('README.md', 'same\nother\nsame', 'same')).toBe('README.md\n```markdown\nsame\n```\n')
  expect(previewSelection('README.md', '**formatted** words', 'formatted words')).toBe('README.md\n```markdown\nformatted words\n```\n')
})
it('does not quote an empty selection or invent a language for unknown extensions', () => {
  expect(quoteSelection('a.unknown', 'abc', 0, 0)).toBeNull()
  expect(quoteSelection('a.unknown', 'abc', 0, 1)).toBe('a.unknown:1\n```\na\n```\n')
})

it('quotes a supported 300 KB selection with many short backtick runs', () => {
  const selected = '`x'.repeat(150_000)
  expect(quoteSelection('large.ts', selected, 0, selected.length)).toBe(`large.ts:1\n\`\`\`typescript\n${selected}\n\`\`\`\n`)
})

it('quotes diff lines as a diff, numbered on the new side, and notes a removal-only quote as before the change', () => {
  const lines = [
    { kind: 'context' as const, text: 'const a = 1', oldNumber: 1, newNumber: 1 },
    { kind: 'remove' as const, text: 'const b = 2', oldNumber: 2, newNumber: null },
    { kind: 'add' as const, text: 'const b = 3', oldNumber: null, newNumber: 2 },
  ]
  expect(quoteDiffLines('src/cart.js', lines.slice(2))).toBe('src/cart.js:2\n```diff\n+const b = 3\n```\n')
  expect(quoteDiffLines('src/cart.js', lines)).toBe('src/cart.js:1–2\n```diff\n const a = 1\n-const b = 2\n+const b = 3\n```\n')
  expect(quoteDiffLines('src/cart.js', lines.slice(1, 2))).toBe('src/cart.js:2 (before the change)\n```diff\n-const b = 2\n```\n')
})
it('caps a long diff quote rather than pasting it whole', () => {
  const many = Array.from({ length: 400 }, (_, index) => ({ kind: 'add' as const, text: `line number ${index}`, oldNumber: null, newNumber: index + 1 }))
  const text = quoteDiffLines('a.ts', many)!
  expect(text.length).toBeLessThan(2_200)
  expect(text).toContain('\n…\n')
  expect(quoteDiffLines('a.ts', [])).toBeNull()
})
