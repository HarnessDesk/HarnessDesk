import { describe, expect, it } from 'vitest'
import { hasEveryWord, meaningfulWords } from './search-words'

describe('a sentence of what someone wants', () => {
  it('keeps only the words that say which thing is meant', () => {
    expect(meaningfulWords('  Have another Agent review the work ')).toEqual(['another', 'agent', 'review', 'work'])
    expect(meaningfulWords('how do I')).toEqual([])
    expect(meaningfulWords('')).toEqual([])
  })

  it('matches when every meaningful word is somewhere in the text, in any order', () => {
    const words = meaningfulWords('have another agent review the work')
    expect(hasEveryWord('Write and review: another agent reviews the WORK', words)).toBe(true)
    expect(hasEveryWord('another agent writes', words)).toBe(false)
    // A sentence of filler alone matches nothing rather than everything.
    expect(hasEveryWord('anything at all', meaningfulWords('how do I'))).toBe(false)
  })
})
