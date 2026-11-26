import { describe, expect, it } from 'vitest'

import { conflictSides, mergeSource, parseConflicts, resolveConflict } from './conflict-markers'

const TWO = [
  'export const a = 1',
  '<<<<<<< HEAD',
  'export const b = 2',
  '=======',
  'export const b = 3',
  '>>>>>>> feature',
  'export const c = 4',
  '<<<<<<< HEAD',
  'mine',
  '=======',
  'theirs',
  'theirs too',
  '>>>>>>> feature',
  '',
].join('\n')

describe('parseConflicts', () => {
  it('finds each block with its sides, labels and line', () => {
    const blocks = parseConflicts(TWO)
    expect(blocks).toHaveLength(2)
    expect(blocks[0]).toMatchObject({ index: 0, line: 2, currentLabel: 'HEAD', incomingLabel: 'feature', base: null, current: 'export const b = 2\n', incoming: 'export const b = 3\n' })
    expect(blocks[1]).toMatchObject({ index: 1, line: 8, current: 'mine\n', incoming: 'theirs\ntheirs too\n' })
    expect(TWO.slice(blocks[0]!.start, blocks[0]!.end)).toBe('<<<<<<< HEAD\nexport const b = 2\n=======\nexport const b = 3\n>>>>>>> feature\n')
  })

  it('finds nothing in a file without markers, or with only some of them', () => {
    expect(parseConflicts('plain\ntext\n')).toEqual([])
    expect(parseConflicts('')).toEqual([])
    expect(parseConflicts('<<<<<<< HEAD\nmine\n=======\ntheirs\n')).toEqual([])
    expect(parseConflicts('=======\n>>>>>>> feature\n')).toEqual([])
  })

  it('reads a diff3 base section', () => {
    const text = '<<<<<<< HEAD\nmine\n||||||| merged common ancestors\nbase\n=======\ntheirs\n>>>>>>> feature\n'
    const [block] = parseConflicts(text)
    expect(block).toMatchObject({ current: 'mine\n', base: 'base\n', baseLabel: 'merged common ancestors', incoming: 'theirs\n' })
  })

  it('reads a base marker with no label, and an empty side', () => {
    const [block] = parseConflicts('<<<<<<< HEAD\n|||||||\n=======\ntheirs\n>>>>>>>\n')
    expect(block).toMatchObject({ current: '', base: '', baseLabel: '', incoming: 'theirs\n', incomingLabel: '' })
  })

  it('keeps CRLF line endings in the sides and out of the labels', () => {
    const text = 'a\r\n<<<<<<< HEAD\r\nmine\r\n=======\r\ntheirs\r\n>>>>>>> feature\r\nz\r\n'
    const [block] = parseConflicts(text)
    expect(block).toMatchObject({ currentLabel: 'HEAD', incomingLabel: 'feature', current: 'mine\r\n', incoming: 'theirs\r\n', line: 2 })
    expect(resolveConflict(text, block!, 'incoming')).toBe('a\r\ntheirs\r\nz\r\n')
  })

  it('does not take marker-like text for a marker', () => {
    // Indented, longer than seven, or glued to a word: text, not a marker.
    const text = [
      '<<<<<<< HEAD',
      '  <<<<<<< not a marker',
      '<<<<<<<< eight',
      '======== eight',
      '=======',
      '>>>>>>>>> nine',
      '>>>>>>>x',
      '>>>>>>> feature',
      '',
    ].join('\n')
    const blocks = parseConflicts(text)
    expect(blocks).toHaveLength(1)
    expect(blocks[0]!.current).toBe('  <<<<<<< not a marker\n<<<<<<<< eight\n======== eight\n')
    expect(blocks[0]!.incoming).toBe('>>>>>>>>> nine\n>>>>>>>x\n')
  })

  it('takes a separator line inside the incoming side as text', () => {
    const [block] = parseConflicts('<<<<<<< HEAD\nmine\n=======\ntheirs\n=======\nmore\n>>>>>>> feature\n')
    expect(block!.incoming).toBe('theirs\n=======\nmore\n')
  })

  it('restarts at a second opening marker, leaving the unfinished one as text', () => {
    const text = '<<<<<<< stray\nnot closed\n<<<<<<< HEAD\nmine\n=======\ntheirs\n>>>>>>> feature\n'
    const [block] = parseConflicts(text)
    expect(block).toMatchObject({ line: 3, currentLabel: 'HEAD', current: 'mine\n' })
    expect(resolveConflict(text, block!, 'current')).toBe('<<<<<<< stray\nnot closed\nmine\n')
  })

  it('reads markers of the size the file is configured for (conflict-marker-size=32)', () => {
    const [open, separator, close] = ['<', '=', '>'].map((char) => char.repeat(32))
    const text = ['top', `${open} HEAD`, 'mine', '<<<<<<< HEAD', '=======', separator, 'theirs', '>>>>>>> feature', `${close} feature`, 'end', ''].join('\n')
    // At git's default size this file has no conflict in it at all: only a block of seven-long markers inside the real one.
    expect(parseConflicts(text).map((block) => block.line)).toEqual([4])
    const blocks = parseConflicts(text, 32)
    expect(blocks).toHaveLength(1)
    expect(blocks[0]).toMatchObject({ line: 2, currentLabel: 'HEAD', incomingLabel: 'feature', current: 'mine\n<<<<<<< HEAD\n=======\n', incoming: 'theirs\n>>>>>>> feature\n' })
    expect(resolveConflict(text, blocks[0]!, 'current')).toBe('top\nmine\n<<<<<<< HEAD\n=======\nend\n')
  })

  it('reads a diff3 block of size ten, CRLF and with no final newline, as git writes one', () => {
    const text = 'x\r\n<<<<<<<<<< HEAD\r\nmine\r\n|||||||||| 10f8644\r\nbase\r\n==========\r\ntheirs\r\n>>>>>>>>>> side'
    const [block] = parseConflicts(text, 10)
    expect(block).toMatchObject({ line: 2, current: 'mine\r\n', baseLabel: '10f8644', base: 'base\r\n', incoming: 'theirs\r\n', incomingLabel: 'side', end: text.length })
    expect(resolveConflict(text, block!, 'incoming')).toBe('x\r\ntheirs')
    // Seven, eleven or ten-and-glued is the file's own text at size ten.
    expect(parseConflicts('<<<<<<< HEAD\nmine\n=======\ntheirs\n>>>>>>> side\n', 10)).toEqual([])
    const [loose] = parseConflicts('<<<<<<<<<< HEAD\n<<<<<<<<<<< eleven\n<<<<<<<<<<x\n==========\n>>>>>>>>>>> eleven\n>>>>>>>>>> side\n', 10)
    expect(loose).toMatchObject({ current: '<<<<<<<<<<< eleven\n<<<<<<<<<<x\n', incoming: '>>>>>>>>>>> eleven\n' })
  })

  it('takes any size it is told as git does, and seven for one that is not a size', () => {
    expect(parseConflicts('<<< a\nmine\n===\ntheirs\n>>> b\n', 3)).toHaveLength(1)
    expect(parseConflicts(TWO, 0)).toHaveLength(2)
    expect(parseConflicts(TWO, Number.NaN)).toHaveLength(2)
  })

  it('reads a closing marker with no newline at the end of the file', () => {
    const text = 'top\n<<<<<<< HEAD\nmine\n=======\ntheirs\n>>>>>>> feature'
    const [block] = parseConflicts(text)
    expect(block).toMatchObject({ incomingLabel: 'feature', end: text.length })
  })
})

describe('resolveConflict', () => {
  it('keeps one side, the other, or both, and nothing else in the file moves', () => {
    const [first] = parseConflicts(TWO)
    const current = resolveConflict(TWO, first!, 'current')
    expect(current.startsWith('export const a = 1\nexport const b = 2\nexport const c = 4\n<<<<<<< HEAD\n')).toBe(true)
    expect(parseConflicts(current)).toHaveLength(1)
    expect(resolveConflict(TWO, first!, 'incoming').split('\n')[1]).toBe('export const b = 3')
    expect(resolveConflict(TWO, first!, 'both').split('\n').slice(0, 4)).toEqual(['export const a = 1', 'export const b = 2', 'export const b = 3', 'export const c = 4'])
  })

  it('drops the base of a diff3 block whichever side is kept', () => {
    const text = '<<<<<<< HEAD\nmine\n||||||| base\nbase\n=======\ntheirs\n>>>>>>> feature\n'
    const [block] = parseConflicts(text)
    expect(resolveConflict(text, block!, 'both')).toBe('mine\ntheirs\n')
    expect(resolveConflict(text, block!, 'current')).toBe('mine\n')
  })

  it('keeps a file without a final newline without one', () => {
    const text = 'top\n<<<<<<< HEAD\nmine\n=======\ntheirs\n>>>>>>> feature'
    const [block] = parseConflicts(text)
    expect(resolveConflict(text, block!, 'current')).toBe('top\nmine')
    expect(resolveConflict(text, block!, 'both')).toBe('top\nmine\ntheirs')
    expect(resolveConflict('<<<<<<< HEAD\r\nmine\r\n=======\r\ntheirs\r\n>>>>>>> feature', parseConflicts('<<<<<<< HEAD\r\nmine\r\n=======\r\ntheirs\r\n>>>>>>> feature')[0]!, 'incoming')).toBe('theirs')
  })

  it('removes the block when the kept side is empty', () => {
    const text = 'a\n<<<<<<< HEAD\n=======\ngone\n>>>>>>> feature\nb\n'
    expect(resolveConflict(text, parseConflicts(text)[0]!, 'current')).toBe('a\nb\n')
  })

  it('resolving every block in turn leaves a file with no markers', () => {
    let text = TWO
    while (parseConflicts(text).length > 0) text = resolveConflict(text, parseConflicts(text)[0]!, 'incoming')
    expect(text).toBe('export const a = 1\nexport const b = 3\nexport const c = 4\ntheirs\ntheirs too\n')
  })
})

describe('mergeSource', () => {
  it("reads the name git's own merge message gives", () => {
    expect(mergeSource("Merge branch 'feature/login' into main\n\n# Conflicts:\n#\tsrc/a.ts\n")).toBe('feature/login')
    expect(mergeSource("Merge branch 'feature'")).toBe('feature')
    expect(mergeSource("Merge remote-tracking branch 'origin/main'\n")).toBe('origin/main')
    expect(mergeSource("Merge tag 'v1.2'\n")).toBe('v1.2')
  })

  it('has no name for a commit id, a hand-written message or none', () => {
    expect(mergeSource(`Merge commit '${'a'.repeat(40)}'`)).toBeNull()
    expect(mergeSource('Bring the parser in')).toBeNull()
    expect(mergeSource(null)).toBeNull()
  })
})

describe('conflictSides', () => {
  it('names HEAD by the branch checked out, and a commit id by the merge message', () => {
    expect(conflictSides({ currentLabel: 'HEAD', incomingLabel: 'a'.repeat(40) }, { branch: 'main', mergeMessage: "Merge branch 'feature' into main" }))
      .toEqual({ current: 'main', incoming: 'feature' })
  })

  it('keeps a name git already wrote, and shortens a bare commit id', () => {
    expect(conflictSides({ currentLabel: 'main', incomingLabel: 'feature' }, { branch: 'other', mergeMessage: "Merge branch 'x'" }))
      .toEqual({ current: 'main', incoming: 'feature' })
    expect(conflictSides({ currentLabel: 'HEAD', incomingLabel: 'b'.repeat(40) }, { branch: null, mergeMessage: null }))
      .toEqual({ current: null, incoming: 'bbbbbbb' })
  })

  it('says nothing for an empty label', () => {
    expect(conflictSides({ currentLabel: '', incomingLabel: '' }, { branch: null, mergeMessage: null })).toEqual({ current: null, incoming: null })
  })
})
