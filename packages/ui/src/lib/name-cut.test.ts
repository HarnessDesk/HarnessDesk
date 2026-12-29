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
  // A long remainder is itself ended at a whole word.
  const long = ['Browser zoom and terminal find in every pane', 'Browser zoom and keyboard shortcuts in every pane']
  expect(cut(long[0]!, 20, whereNamesDiffer(long)[0])).toBe('Browser … terminal…')
})

it('keeps the beginning of a name at every width, so a row still says what it is', () => {
  const names = [
    'HarnessDesk worktree removal safety',
    'HarnessDesk worktree deletion review',
    'Review of commit 25747c16d and merge it',
    'Review of commit 9b0e44f21 and merge it',
  ]
  const differs = whereNamesDiffer(names)
  const at = (width: number) => names.map((name, index) => cut(name, width, differs[index]))
  // While the plain ending shows what differs, it stays.
  expect(at(32)).toEqual([
    'HarnessDesk worktree removal…', 'HarnessDesk worktree deletion…',
    'Review of commit 25747c16d and…', 'Review of commit 9b0e44f21 and…',
  ])
  expect(at(25)).toEqual(['HarnessDesk … removal…', 'HarnessDesk … deletion…', 'Review of … 25747c16d…', 'Review of … 9b0e44f21…'])
  // Not one word of what differs fits whole: it is cut into, rather than leaving two rows that read the same.
  expect(at(19)).toEqual(['HarnessDesk … remo…', 'HarnessDesk … dele…', 'Review … 25747c16d…', 'Review … 9b0e44f21…'])
  // Two letters still tell these rows apart.
  expect(at(17)).toEqual(['HarnessDesk … re…', 'HarnessDesk … de…', 'Review … 25747c1…', 'Review … 9b0e44f…'])
  // With room for less than that, the name is cut only at its end.
  expect(at(13)).toEqual(['HarnessDesk…', 'HarnessDesk…', 'Review … 257…', 'Review … 9b0…'])
  for (let width = 12; width <= 40; width += 1) {
    for (const [index, drawn] of at(width).entries()) {
      expect(drawn.startsWith(names[index]!.split(' ')[0]!), `${width}: ${drawn}`).toBe(true)
      expect([...drawn].length, `${width}: ${drawn}`).toBeLessThanOrEqual(width)
    }
  }
})

it('cuts into the word that differs when it comes right after the only shared one, with nothing left out between', () => {
  const names = ['HarnessDesk removal safety', 'HarnessDesk deletion review']
  const differs = whereNamesDiffer(names)
  expect(cut(names[0]!, 16, differs[0])).toBe('HarnessDesk rem…')
  expect(cut(names[1]!, 16, differs[1])).toBe('HarnessDesk del…')
})

it('does not let an article or another short word stand for the beginning', () => {
  const names = ['The checkout page on a phone held upright', 'The checkout page on a phone held sideways']
  const differs = whereNamesDiffer(names)
  expect(cut(names[0]!, 24, differs[0])).toBe('The checkout … upright')
  // It does where more of the beginning would leave two rows that read the same.
  expect([16, 13].map(width => names.map((name, index) => cut(name, width, differs[index])))).toEqual([
    ['The … upright', 'The … sideways'], ['The … upright', 'The … sidewa…'],
  ])
})

it('tells two names apart by a short first word where a longer beginning leaves no room for the difference', () => {
  const names = ['Fix checkout.ts in the order service', 'Fix checkout.ts in the invoice service']
  const differs = whereNamesDiffer(names)
  const at = (width: number) => names.map((name, index) => cut(name, width, differs[index]))
  expect(at(30)).toEqual(['Fix checkout.ts in the order…', 'Fix checkout.ts in … invoice…'])
  expect(at(19)).toEqual(['Fix … order service', 'Fix … invoice…'])
  for (let width = 9; width <= 40; width += 1) {
    const [order, invoice] = at(width)
    expect(order, `${width}`).not.toBe(invoice)
    expect(order!.startsWith('Fix') && invoice!.startsWith('Fix'), `${width}: ${order} / ${invoice}`).toBe(true)
  }
})

it('cuts a name no other row resembles only at its end', () => {
  const names = ['HarnessDesk worktree removal safety', 'Browser zoom and terminal find']
  expect(whereNamesDiffer(names)).toEqual([0, 0])
  expect(cut(names[0]!, 25, 0)).toBe('HarnessDesk worktree…')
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

it('goes into the next word of a name like no other where a whole word would leave much of the row empty', () => {
  const name = 'Explain the discount rules on the receipt'
  expect(cut(name, 18)).toBe('Explain the disco…')
  // More than a quarter of the row, and four letters: one unit less of either and the whole word stands.
  expect(cut(name, 17)).toBe('Explain the disc…')
  expect(cut(name, 16)).toBe('Explain the…')
  expect(cut('Browser terminal', 13)).toBe('Browser term…')
  expect(cut('Browser terminal', 12)).toBe('Browser…')
  // Room for more letters, but not a quarter of the row.
  expect(cut('Compare the browser zoom with internationalisation', 36)).toBe('Compare the browser zoom with…')
  // A mark is not a letter, and nothing hangs before the ellipsis.
  expect(cut('Browser “terminal”', 13)).toBe('Browser…')
  expect(cut('Browser “terminal”', 14)).toBe('Browser “term…')
  expect(cut('Browser term-inal', 14)).toBe('Browser term…')
  expect(cut('Browser - terminal', 15)).toBe('Browser - term…')
})

it('keeps to whole words for a name that is told apart from another', () => {
  const names = ['Explain the discount rules on the receipt', 'Explain the refund']
  const differs = whereNamesDiffer(names)
  expect(cut(names[0]!, 24, differs[0])).toBe('Explain the discount…')
  // The plain ending already tells these two apart at this width, and a quarter of the row is empty.
  const long = ['Explain cart internationalisation', 'Explain search']
  expect(cut(long[0]!, 20, whereNamesDiffer(long)[0])).toBe('Explain cart…')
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
