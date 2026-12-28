import { expect, it, vi } from 'vitest'

import { cutName, whereNamesDiffer } from './name-cut'

/** One unit a character, so a width is a number of letters. */
const cut = (name: string, width: number, differs = 0) => cutName(name, width, text => [...text].length, differs)

it('leaves a name that fits whole, and otherwise ends it at a whole word', () => {
  expect(cut('Browser zoom and terminal find', 30)).toBe('Browser zoom and terminal find')
  expect(cut('Browser zoom and terminal find', 29)).toBe('Browser zoom and terminal…')
  expect(cut('Browser zoom and terminal find', 20)).toBe('Browser zoom and…')
  // Nothing hangs before the ellipsis.
  expect(cut('Round the total, then tax it', 20)).toBe('Round the total…')
})

it('shows the part that differs where names start alike, from a whole word', () => {
  const names = ['Checkout summary on small phones held upright', 'Checkout summary on small phones held sideways']
  const differs = whereNamesDiffer(names)
  expect(names.map((name, index) => name.slice(differs[index]))).toEqual(['upright', 'sideways'])
  expect(cut(names[0]!, 30, differs[0])).toBe('Checkout summary on … upright')
  expect(cut(names[1]!, 30, differs[1])).toBe('Checkout summary on … sideways')
  expect(cut(names[1]!, 12, differs[1])).toBe('… sideways')
  // A long remainder is itself ended at a whole word.
  const long = ['Browser zoom and terminal find in every pane', 'Browser zoom and keyboard shortcuts in every pane']
  expect(cut(long[0]!, 20, whereNamesDiffer(long)[0])).toBe('… terminal find in…')
})

it('keeps the plain ending while it already tells two names apart', () => {
  const names = ['Review the cart before the release goes out', 'Review the search before the release goes out']
  const differs = whereNamesDiffer(names)
  expect(cut(names[0]!, 24, differs[0])).toBe('Review the cart before…')
})

it('counts only whole words as shared, whatever their case', () => {
  expect(whereNamesDiffer(['Fix the parser', 'fix THE parsing', 'Write notes'])).toEqual([8, 8, 0])
  // One name that is the start of another differs from it nowhere, and the same name twice does not differ at all.
  expect(whereNamesDiffer(['Fix the cart', 'Fix the cart again'])).toEqual([0, 13])
  expect(whereNamesDiffer(['Fix the cart', 'Fix the cart'])).toEqual([0, 0])
  // The number that tells a repeat apart is its difference.
  expect(whereNamesDiffer(['Fix the cart', 'Fix the cart (2)'])).toEqual([0, 13])
})

it('cuts inside a word only when not one word fits, and never inside a letter', () => {
  expect(cut('Internationalisation', 8)).toBe('Interna…')
  expect(cut('👩‍👩‍👧 family', 1)).toBe('…')
})

it('ends a name written without spaces between its words', () => {
  expect(cut('发布前检查目录兼容性说明', 7)).toMatch(/^发布前检查?…$|^发布前检查目?录?…$/)
})

it('measures little of a name nobody could read whole', () => {
  const long = Array.from({ length: 1500 }, (_, index) => `word${index}`).join(' ')
  let measured = 0, letters = 0
  const measure = (text: string) => { measured += 1; letters += text.length; return text.length }
  expect(cutName(long, 30, measure)).toBe('word0 word1 word2 word3 word4…')
  expect(cutName(`${long} one`, 30, measure, long.length + 1)).toBe('word0 word1 word2 word3 … one')
  expect(cutName('x'.repeat(10_000), 30, measure)).toBe(`${'x'.repeat(29)}…`)
  expect(measured).toBeLessThan(120)
  expect(letters).toBeLessThan(20_000)
})

it('splits no more of a long name than it can show to find where two differ', () => {
  const long = 'a word '.repeat(1500)
  const split = vi.spyOn(Intl.Segmenter.prototype, 'segment')
  expect(whereNamesDiffer([`${long}one`, `${long}two`])).toEqual([0, 0])
  expect(split.mock.calls.every(([text]) => text.length <= 400)).toBe(true)
  split.mockRestore()
})
