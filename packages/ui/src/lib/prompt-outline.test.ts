import { describe, expect, it } from 'vitest'

import { itemId, turnId, type Turn } from '@harnessdesk/protocol'

import { neighbourPrompt, OUTLINE_MIN, promptOutline, showsOutline } from './prompt-outline'

const turn = (id: string, text: string | null, startedAt?: number): Turn => ({
  id: turnId(id),
  status: 'completed',
  startedAt,
  items: [
    ...(text === null ? [] : [{ id: itemId(`${id}-u`), type: 'userMessage' as const, content: [{ type: 'text' as const, text }] }]),
    { id: itemId(`${id}-a`), type: 'assistantMessage' as const, text: 'Done.' },
  ],
}) as Turn

describe('promptOutline', () => {
  it('lists the person\'s messages in order, by first line, with their time', () => {
    const entries = promptOutline([
      turn('t1', 'Plan the migration\nwith details below', 1_800_000_000_000),
      turn('t2', '   \n  Second ask  '),
    ])
    expect(entries).toEqual([
      { turnId: 't1', firstLine: 'Plan the migration', at: 1_800_000_000_000 },
      { turnId: 't2', firstLine: 'Second ask', at: undefined },
    ])
  })

  it('skips turns the person did not write and turns with no words', () => {
    expect(promptOutline([turn('t1', null), turn('t2', '  \n '), turn('t3', 'Real')]).map(entry => entry.turnId)).toEqual(['t3'])
  })

  it('names a message that is only a mention or a skill by it', () => {
    const only: Turn = { id: turnId('t1'), status: 'completed', items: [
      { id: itemId('u'), type: 'userMessage', content: [{ type: 'mention', name: 'README.md', path: '/repo/README.md' }] },
    ] } as unknown as Turn
    expect(promptOutline([only])[0]?.firstLine).toBe('README.md')
  })

  it('cuts a very long first line', () => {
    expect(promptOutline([turn('t1', 'x'.repeat(500))])[0]!.firstLine.length).toBeLessThanOrEqual(200)
  })
})

describe('showsOutline', () => {
  it('needs six messages', () => {
    expect(OUTLINE_MIN).toBe(6)
    const many = (n: number) => promptOutline(Array.from({ length: n }, (_, index) => turn(`t${index}`, `ask ${index}`)))
    expect(showsOutline(many(5))).toBe(false)
    expect(showsOutline(many(6))).toBe(true)
  })
})

describe('neighbourPrompt', () => {
  // `top` is the message's distance from the top of the viewport.
  const tops = [
    { turnId: 'a', top: -900 }, { turnId: 'b', top: -400 }, { turnId: 'c', top: 300 }, { turnId: 'd', top: 800 },
  ]
  it('steps to the message above the one nearest the top, and below it', () => {
    expect(neighbourPrompt(tops, 'previous')).toBe('b')
    expect(neighbourPrompt(tops, 'next')).toBe('c')
  })
  it('treats a message sitting at the top as the current one', () => {
    const here = [{ turnId: 'a', top: -500 }, { turnId: 'b', top: 2 }, { turnId: 'c', top: 600 }]
    expect(neighbourPrompt(here, 'previous')).toBe('a')
    expect(neighbourPrompt(here, 'next')).toBe('c')
  })
  it('answers null at either end', () => {
    expect(neighbourPrompt([{ turnId: 'a', top: 0 }, { turnId: 'b', top: 500 }], 'previous')).toBeNull()
    expect(neighbourPrompt([{ turnId: 'a', top: -500 }, { turnId: 'b', top: -10 }], 'next')).toBeNull()
    expect(neighbourPrompt([], 'next')).toBeNull()
  })
})
