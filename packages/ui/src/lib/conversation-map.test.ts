import { describe, expect, it } from 'vitest'

import { deskContextContent, wrapContext, type Turn } from '@harnessdesk/protocol'

import { buildMarks, PREVIEW_MAX, RAIL_HYSTERESIS, railFit, shouldRenderMap, spreadMarks, stripMarkdown } from './conversation-map'

const turn = (id: string, items: Turn['items']): Turn =>
  ({ id, items, startedAt: 0 }) as unknown as Turn

const asked = (text: string) => ({ id: `${text}-u`, type: 'userMessage', content: [{ type: 'text', text }] }) as never
const said = (text: string) => ({ id: `${text}-a`, type: 'assistantMessage', text }) as never
const aside = (text: string) => ({ id: `${text}-c`, type: 'assistantMessage', text, phase: 'commentary' }) as never
const ran = () => ({ id: 'cmd', type: 'command', command: 'ls' }) as never

describe('the conversation map', () => {
  it('marks what was asked and what came back, not every item in between', () => {
    const marks = buildMarks([turn('t1', [asked('why does checkout retry'), ran(), ran(), said('because 502 is not listed')])])
    expect(marks).toEqual([
      { turn: 't1', kind: 'prompt', preview: 'why does checkout retry' },
      { turn: 't1', kind: 'answer', preview: 'because 502 is not listed' },
    ])
  })

  it('previews a long growing fence from the first lines of code', () => {
    const source = 'const sample = 1;\n'.repeat(20_000)
    const turnWithCode = turn('long', [said('```js\n' + source)])
    expect(buildMarks([turnWithCode])[0]?.preview)
      .toBe('const sample = 1; '.repeat(20).slice(0, PREVIEW_MAX))
  })

  it.each([
    ['Read the sample.\n\n', '', 'Read the sample.'],
    ['1. Read the sample.\n\n', '   ', 'Read the sample.'],
    ['> Read the sample.\n>\n', '> ', 'Read the sample.'],
  ])('previews a long fence beneath %s', (heading, indent, expected) => {
    const source = (indent + 'const sample = 1;\n').repeat(20_000)
    const long = turn('long', [said(heading + indent + '```js\n' + source)])
    expect(buildMarks([long])[0]?.preview)
      .toBe((expected + ' ' + 'const sample = 1; '.repeat(20)).slice(0, PREVIEW_MAX))
  })

  it('previews the typed words after a composed hand-off packet', () => {
    const packet = deskContextContent(wrapContext('Handed off from Claude Code', '## Goal\ncontext-only-rail-marker'))
    const prompt = {
      id: 'handoff-user',
      type: 'userMessage',
      content: [packet, { type: 'text', text: 'Continue from the hand-off.' }],
    } as never
    expect(buildMarks([turn('handoff', [prompt])])).toEqual([
      { turn: 'handoff', kind: 'prompt', preview: 'Continue from the hand-off.' },
    ])
  })

  it('leaves no mark for a side that said nothing', () => {
    // A turn that only ran a command would otherwise contribute a mark whose
    // preview is empty — a place on the rail that previews nothing.
    expect(buildMarks([turn('t1', [asked('run the tests'), ran()])])).toEqual([
      { turn: 't1', kind: 'prompt', preview: 'run the tests' },
    ])
    expect(buildMarks([turn('t1', [ran()])])).toEqual([])
  })

  it('reads the answer and not the narration beside it', () => {
    const marks = buildMarks([turn('t1', [asked('go'), aside('thinking about it'), said('done')])])
    expect(marks.map((m) => m.preview)).toEqual(['go', 'done'])
  })

  it('carries a mention by its name, since that is what the reader saw', () => {
    const marks = buildMarks([
      turn('t1', [{ id: 'u', type: 'userMessage', content: [{ type: 'text', text: 'look at' }, { type: 'mention', name: 'retry.ts', path: '/a/retry.ts' }] } as never]),
    ])
    expect(marks[0]?.preview).toBe('look at retry.ts')
  })

  it('collapses the whitespace a transcript is full of', () => {
    const marks = buildMarks([turn('t1', [asked('  two\n\n  lines  ')])])
    expect(marks[0]?.preview).toBe('two lines')
  })

  it('previews plain words, not the markdown that produced them', () => {
    const marks = buildMarks([turn('t1', [asked('**caution**: run `npm test` first')])])
    expect(marks[0]?.preview).toBe('caution: run npm test first')
  })

  it('cuts a long message to the length a card can hold', () => {
    const long = 'x'.repeat(PREVIEW_MAX * 2)
    const marks = buildMarks([turn('t1', [asked(long), said(long)])])
    for (const mark of marks) expect(mark.preview).toHaveLength(PREVIEW_MAX)
  })

  it('stops joining answer parts once it has enough to preview', () => {
    const part = 'y'.repeat(PREVIEW_MAX)
    const marks = buildMarks([turn('t1', [said(part), said('never read')])])
    expect(marks[0]?.preview).toBe(part)
  })

  it('draws the rail only for a transcript that is both long and overflowing', () => {
    expect(shouldRenderMap({ marks: 4, overflows: true })).toBe(true)
    // One exchange has nowhere to go but where the reader already is.
    expect(shouldRenderMap({ marks: 1, overflows: true })).toBe(false)
    // A transcript on one screen has nothing to navigate.
    expect(shouldRenderMap({ marks: 9, overflows: false })).toBe(false)
  })
})

describe('stripMarkdown', () => {
  it('drops a heading or list marker on every line, not only the first', () => {
    expect(stripMarkdown('# Title')).toBe('Title')
    expect(stripMarkdown('- first step')).toBe('first step')
    expect(stripMarkdown('1. first step')).toBe('first step')
    expect(stripMarkdown('> a quote')).toBe('a quote')
    // A second and third line each carry their own marker once the message
    // reaches this function before its newlines are collapsed away.
    expect(stripMarkdown('# Title\n- one\n- two')).toBe('Title one two')
  })

  it('unwraps bold, strikethrough and code, keeping only the words', () => {
    expect(stripMarkdown('this is **important**')).toBe('this is important')
    expect(stripMarkdown('this is __important__')).toBe('this is important')
    expect(stripMarkdown('~~old~~ new')).toBe('old new')
    expect(stripMarkdown('run `pnpm test` now')).toBe('run pnpm test now')
  })

  it('drops a fenced block\'s fence and language tag, keeping its body', () => {
    expect(stripMarkdown('before\n```ts\nconst x = 1\n```\nafter')).toBe('before const x = 1 after')
  })

  it('never touches emphasis syntax sitting inside a code span', () => {
    // The span's backticks go, as any code span's do — the `**` inside stays
    // exactly as written, because it was never a bold marker to begin with.
    expect(stripMarkdown('use `**not bold**` here')).toBe('use **not bold** here')
  })

  it('keeps a link\'s words and drops its target, parentheses in the URL included', () => {
    expect(stripMarkdown('see [the retry logic](./retry.ts) for it')).toBe('see the retry logic for it')
    expect(stripMarkdown('![a diagram](./diagram.png)')).toBe('a diagram')
    expect(stripMarkdown('see [wiki](https://en.wikipedia.org/wiki/Foo_(bar)) now')).toBe('see wiki now')
  })

  it('leaves a lone * or _ alone, so a glob or an identifier survives', () => {
    // The same trade `firstSentence` in group-items.ts makes: stripping a
    // single marker cannot tell "emphasis" from a name that just contains one.
    expect(stripMarkdown('run_tests failed')).toBe('run_tests failed')
    expect(stripMarkdown('packages/**/*.css matched')).toBe('packages/**/*.css matched')
  })

  it('never strips a double marker that opens or closes inside a word', () => {
    // `__init__.py`: the dot right after the closing `__` says this was
    // never emphasis, so both pairs stay exactly as written.
    expect(stripMarkdown('open __init__.py and check it')).toBe('open __init__.py and check it')
    // A glob with `**` hugged by `/` on both sides, same reasoning.
    expect(stripMarkdown('src/**/*.ts and lib/**/*.js both matched')).toBe('src/**/*.ts and lib/**/*.js both matched')
  })

  it('is idempotent on text with no markdown at all', () => {
    expect(stripMarkdown('why does checkout retry')).toBe('why does checkout retry')
  })
})

describe('railFit', () => {
  const tokens = { gap: 4, step: 8, stroke: 12 }

  it('keeps the full push where the gutter is wide', () => {
    expect(railFit({ gutter: 335, ...tokens })).toEqual({ fit: 'roomy', reach: 12, cap: null })
    // Exactly enough: three insets, a 24px peak and the gap.
    expect(railFit({ gutter: 24 + 24 + 4, ...tokens })).toEqual({ fit: 'roomy', reach: 12, cap: null })
  })

  it('moves to the edge and cuts the push to what fits before the text', () => {
    // A 640 pane: the column starts 32px in.
    expect(railFit({ gutter: 32, ...tokens })).toEqual({ fit: 'tight', reach: 8, cap: 20 })
    // One pixel short of roomy.
    expect(railFit({ gutter: 51, ...tokens })).toEqual({ fit: 'tight', reach: 12, cap: 39 })
  })

  it('measures from where the dash is drawn, the hairline of a mark included', () => {
    // A 1px border inside the mark moves every dash a pixel right.
    expect(railFit({ gutter: 32, ...tokens, inset: 9 })).toEqual({ fit: 'tight', reach: 7, cap: 19 })
    expect(railFit({ gutter: 52, ...tokens, inset: 9 })).toEqual({ fit: 'tight', reach: 12, cap: 39 })
    expect(railFit({ gutter: 53, ...tokens, inset: 9 })).toEqual({ fit: 'roomy', reach: 12, cap: null })
  })

  it('holds even a resting prompt short of the text, and draws nothing when an answer cannot fit', () => {
    expect(railFit({ gutter: 22, ...tokens })).toEqual({ fit: 'tight', reach: 0, cap: 10 })
    expect(railFit({ gutter: 19, ...tokens })).toBeNull()
  })

  it('guesses the drawn inset, a step and a hairline, before there is a mark to read it from', () => {
    const drawn = railFit({ gutter: 32, ...tokens, inset: 9, shown: true })
    expect(railFit({ gutter: 32, ...tokens, hairline: 1 })).toEqual(drawn)
  })

  it('does not flip on and off around the threshold: it needs a band either side', () => {
    // Hidden: exactly enough for an answer is not enough to appear.
    const edge = 8 + 9 + 4 // a resting answer, the inset, the gap
    expect(railFit({ gutter: edge, ...tokens, hairline: 1 })).toBeNull()
    expect(railFit({ gutter: edge + RAIL_HYSTERESIS, ...tokens, hairline: 1 })).not.toBeNull()
    // Shown: it stays through the same pixel, and a band below it.
    expect(railFit({ gutter: edge, ...tokens, hairline: 1, shown: true })).not.toBeNull()
    expect(railFit({ gutter: edge - RAIL_HYSTERESIS, ...tokens, hairline: 1, shown: true })).not.toBeNull()
    expect(railFit({ gutter: edge - RAIL_HYSTERESIS - 1, ...tokens, hairline: 1, shown: true })).toBeNull()
    // A measure that disagrees with the guess by a pixel settles, whichever it starts from.
    let fit = railFit({ gutter: edge, ...tokens, hairline: 1 })
    for (let round = 0; round < 4; round += 1) {
      fit = railFit({ gutter: edge, ...tokens, ...(fit ? { inset: 10, shown: true } : { hairline: 1 }) })
    }
    expect(fit).toBeNull()
  })
})


it('previews a recorded wrapper lookalike as typed words', () => {
  const raw = `${wrapContext('Other', 'Pasted rail words')}\n\nExplain it`
  const prompt = { id: 'typed', type: 'userMessage', content: [
    { type: 'text', text: raw, deskContext: { prefixLength: 0 } },
  ] } as never
  expect(buildMarks([turn('typed', [prompt])])[0]?.preview).toContain('Pasted rail words')
})

it('reads a turn once, so a streamed word does not read the whole chat again', () => {
  let reads = 0
  const counted = (id: string): Turn => ({ id, status: 'completed', get items() { reads++; return [asked('why'), said('because')] } }) as unknown as Turn
  const settled = [counted('t1'), counted('t2')]
  const first = buildMarks([...settled, turn('live', [said('one')])])
  const before = reads
  const next = buildMarks([...settled, turn('live', [said('one more')])])
  expect(reads).toBe(before)
  expect(next.slice(0, 4)).toEqual(first.slice(0, 4))
  expect(next.at(-1)?.preview).toBe('one more')
})

it('spreads a long chat over the dashes that fit, its first and last words included', () => {
  const marks = buildMarks(Array.from({ length: 500 }, (_, index) => turn(`t${index}`, [asked(`ask ${index}`), said(`answer ${index}`)])))
  const shown = spreadMarks(marks, 80)
  expect(shown).toHaveLength(80)
  expect(shown[0]?.preview).toBe('ask 0')
  expect(shown.at(-1)?.preview).toBe('answer 499')
  const places = shown.map(mark => marks.indexOf(mark))
  expect(Math.max(...places.slice(1).map((place, index) => place - places[index]!))).toBeLessThanOrEqual(13)
  // What fits is drawn as it always was.
  expect(spreadMarks(marks.slice(0, 80), 80)).toEqual(marks.slice(0, 80))
})
