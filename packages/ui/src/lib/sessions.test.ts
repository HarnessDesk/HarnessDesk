import { describe, expect, it } from 'vitest'
import { wrapContext } from '@harnessdesk/protocol'

import { markOpeningCut, OPENING_CAP, repeatedLabelNumbers, sessionLabel, shortLabel } from './sessions'

describe('sessionLabel', () => {
  it('keeps words that only start with <context as the name (review of #207)', () => {
    // The bridge keeps such a name now, and this is where the row is drawn from it.
    expect(sessionLabel({ preview: '<context-free grammars, explained' })).toBe('<context-free grammars, explained')
    expect(sessionLabel({ title: '<context switching in Go' })).toBe('<context switching in Go')
  })

  it('keeps a prompt that is literally a <context> tag as its name (#224)', () => {
    // Nothing writes a bare `<context>`, so reading one as an envelope only
    // ever cost the user's own words their name: this row read "Untitled
    // session" and the next turn renamed the conversation for good.
    expect(sessionLabel({ preview: '<context> what does this tag do?' })).toBe('<context> what does this tag do?')
    // The control: the envelope a writer does produce still names nothing here.
    expect(sessionLabel({ preview: wrapContext('Uncommitted changes', 'Status: clean') })).toBe('Uncommitted changes')
  })

  it('prefers the title', () => {
    expect(sessionLabel({ title: 'Pong', preview: 'build pong' })).toBe('Pong')
  })
  it('names an untitled conversation by what the user wrote, not the context block', () => {
    expect(sessionLabel({ preview: '<context source="Handed off from X">\n## Goal\nx\n</context>\n\nAdd a New game button\nmore' })).toBe(
      'Add a New game button',
    )
  })
  it('cleans a title that was stored with the block in it', () => {
    expect(sessionLabel({ title: `${wrapContext('x', 'stuff')}\nReal title` })).toBe('Real title')
  })
  it('keeps a truncated, unterminated block as typed', () => {
    expect(sessionLabel({ title: '<context source="Uncommitted changes">' })).toBe('<context source="Uncommitted changes">')
    expect(sessionLabel({ title: '<context source="Uncommitted changes">', preview: 'hello there' })).toBe('<context source="Uncommitted changes">')
  })
  it('falls back when there is nothing to say', () => {
    expect(sessionLabel({ preview: '' })).toBe('Untitled session')
    expect(sessionLabel({ title: null }, 'an untitled conversation')).toBe('an untitled conversation')
  })
})

describe('shortLabel', () => {
  it('leaves a name that already fits alone', () => {
    expect(shortLabel('Pong')).toBe('Pong')
  })
  it('cuts a whole prompt down to its opening sentence', () => {
    const ask =
      'Build a small Tic-Tac-Toe web game in this folder: a single index.html with inline CSS and JS. ' +
      'Two players on one screen, win and draw detection, a status line, and a New Game button.'
    expect(shortLabel(ask)).toBe('Build a small Tic-Tac-Toe web game in this folder')
  })
  it('does not mistake a dot inside a filename or a version for a sentence end', () => {
    expect(shortLabel('Rewrite index.html and bump to v1.2 so the board resets')).toBe(
      'Rewrite index.html and bump to v1.2 so the board resets',
    )
  })
  it('ellipsises on a word boundary when there is no sentence to cut at', () => {
    expect(shortLabel('Add a New game button to the board and wire it up to reset the score and the status line')).toBe(
      'Add a New game button to the board and wire it up to reset…',
    )
  })
  it('ignores a leading interjection that names nothing', () => {
    expect(shortLabel('OK. Now add a New game button')).toBe('OK. Now add a New game button')
  })
  it('falls through to a word-boundary cut when the first sentence is itself too long', () => {
    const ask = `${'word '.repeat(20)}stops. And then some more.`
    const short = shortLabel(ask)
    expect(short.endsWith('…')).toBe(true)
    expect(short.length).toBeLessThanOrEqual(61)
    expect(short).not.toMatch(/\s…$/)
  })
  it('drops a trailing period so a one-sentence ask reads as a name', () => {
    expect(shortLabel('Fix the footer.')).toBe('Fix the footer')
  })
  it('honours a caller-supplied limit', () => {
    expect(shortLabel('Add a New game button to the board', 20)).toBe('Add a New game…')
  })
})

describe('sessionLabel, for a message that is only blocks', () => {
  it('is called by its first block, the hand-off, in the list and in the header alike (#186)', () => {
    // A hand-off sent with a context chip and nothing typed: the packet first, then the chip.
    const handOff = `${wrapContext('Handed off from Claude — “Migrate”', '## Goal\nMigrate')}\n${wrapContext('Git', 'On main')}`
    expect(sessionLabel({ preview: handOff })).toBe('Handed off from Claude — “Migrate”')
    expect(sessionLabel({ preview: handOff }, 'New session')).toBe('Handed off from Claude — “Migrate”')
  })
})

describe('repeatedLabelNumbers', () => {
  it('numbers later rows named alike from 2, in the order they started, ignoring case', () => {
    const numbers = repeatedLabelNumbers([
      { key: 'c', label: 'Sleep test', createdAt: 30 },
      { key: 'a', label: 'Sleep test', createdAt: 10 },
      { key: 'b', label: 'sleep test ', createdAt: 20 },
      { key: 'd', label: 'Other', createdAt: 1 },
    ])
    expect([...numbers.entries()].sort()).toEqual([['b', 2], ['c', 3]])
  })

  it('leaves conversations with no name of their own unnumbered', () => {
    expect(repeatedLabelNumbers([{ key: 'a', label: '', createdAt: 1 }, { key: 'b', label: ' ', createdAt: 2 }]).size).toBe(0)
  })
})

describe('markOpeningCut', () => {
  it('ends a label cut at the preview cap at its last whole word, with an ellipsis (kenji-45)', () => {
    const cut = `${'word '.repeat(23)}starting fr`.slice(0, OPENING_CAP)
    expect(cut).toHaveLength(OPENING_CAP)
    expect(markOpeningCut(cut)).toBe(`${'word '.repeat(23).trimEnd()}…`)
  })
  it('leaves a label shorter than the cap as it is', () => {
    expect(markOpeningCut('Fix the login form')).toBe('Fix the login form')
  })
})
