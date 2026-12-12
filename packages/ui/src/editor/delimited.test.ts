import { describe, expect, it } from 'vitest'
import { parseDelimited } from './delimited'

describe('parseDelimited', () => {
  it('reads plain rows and the widest row', () => {
    const table = parseDelimited('a,b,c\n1,2\n')
    expect(table.rows).toEqual([['a', 'b', 'c'], ['1', '2']])
    expect(table.columns).toBe(3)
    expect(table.omitted).toBe(0)
  })
  it('reads quoted commas, doubled quotes and embedded newlines', () => {
    expect(parseDelimited('"a,b","say ""hi""","line1\nline2"\nx,y,z').rows).toEqual([['a,b', 'say "hi"', 'line1\nline2'], ['x', 'y', 'z']])
  })
  it('treats CRLF, CR and LF as one record break each', () => {
    expect(parseDelimited('a,b\r\nc,d\re,f\ng,h').rows).toEqual([['a', 'b'], ['c', 'd'], ['e', 'f'], ['g', 'h']])
  })
  it('keeps empty cells and blank records, and ignores a final line break', () => {
    expect(parseDelimited('a,,c\n\nd,e,\n').rows).toEqual([['a', '', 'c'], [''], ['d', 'e', '']])
  })
  it('drops a BOM and reads tabs', () => {
    expect(parseDelimited('﻿a\tb\n"x\ty"\tz', '\t').rows).toEqual([['a', 'b'], ['x\ty', 'z']])
  })
  it('keeps the rest of the text as one cell when a quote never closes', () => {
    expect(parseDelimited('a,"b,c\nd').rows).toEqual([['a', 'b,c\nd']])
  })
  it('returns no rows for empty text', () => {
    expect(parseDelimited('').rows).toEqual([])
  })
  it('caps rows and counts what was left out', () => {
    const table = parseDelimited(Array.from({ length: 10 }, (_, i) => `r${i},x`).join('\n'), ',', 4)
    expect(table.rows).toHaveLength(4)
    expect(table.omitted).toBe(6)
  })
  it('does not treat a quote inside an unquoted field as the start of a quoted one', () => {
    expect(parseDelimited('ab"c,d').rows).toEqual([['ab"c', 'd']])
  })
  it('counts columns over kept rows only and caps them', () => {
    const wide = Array(5000).fill('x').join(',')
    const later = parseDelimited(`a,b\n1,2\n${wide}`, ',', 2)
    expect(later.columns).toBe(2)
    expect(later.omitted).toBe(1)
    const capped = parseDelimited(`${wide}\n1`, ',', 10, 200)
    expect(capped.columns).toBe(200)
    expect(capped.rows[0]).toHaveLength(200)
    expect(capped.omittedColumns).toBe(4800)
  })
  it('bounds the total number of cells', () => {
    const table = parseDelimited(Array(100).fill('a,b,c,d').join('\n'), ',', 1000, 200, 40)
    expect(table.rows).toHaveLength(10)
    expect(table.omitted).toBe(90)
  })
})
