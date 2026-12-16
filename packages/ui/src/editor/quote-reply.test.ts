import { expect, it } from 'vitest'
import { quoteReply } from './quote'

it('quotes every line and ends with a blank line', () => {
  expect(quoteReply('a\nb')).toBe('> a\n> b\n\n')
  expect(quoteReply('a\n\nb')).toBe('> a\n> \n> b\n\n')
})
it('strips zero-width and control characters but keeps tabs and newlines', () => {
  expect(quoteReply('a\u200Bb\u0007\tc\r\nd')).toBe('> ab\tc\n> d\n\n')
})
it('refuses an empty pick and never truncates a long one', () => {
  expect(quoteReply(' \n\u200B ')).toBeNull()
  const long = 'x'.repeat(50_000)
  expect(quoteReply(long)).toBe(`> ${long}\n\n`)
})
it('turns line separators into newlines and drops bidi and tag characters', () => {
  expect(quoteReply('a\u2028b\u061cc\u{e0041}')).toBe('> a\n> bc\n\n')
})
