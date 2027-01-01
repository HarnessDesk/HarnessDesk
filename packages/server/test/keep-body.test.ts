import assert from 'node:assert/strict'
import { test } from 'node:test'
import { itemId, turnId, type AgentItem, type Turn } from '@harnessdesk/protocol'
import { hasCopy, keepBody } from '../src/adopt-replay.js'

/*
 * The one rule of opening an old chat (decisions, 2026-12-30), on chats made up
 * at random: the desk's turns stay the very same objects, and only what the
 * record has behind the last row the desk has too is added. `replay-append`
 * says the same of named chats, through the Host.
 */

const as = (item: object): AgentItem => item as unknown as AgentItem
const START = 20_261_230
let seed = START
const next = (n: number): number => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return Math.floor(seed / 65_536) % n }
const pick = <T>(list: readonly T[]): T => list[next(list.length)]!

/** A row of the true chat: few words, so that the same ones are said again and again. */
interface Fact { readonly kind: 'you' | 'said' | 'line' | 'thought' | 'step'; readonly words: string; readonly number: string }
const WORDS = { you: ['continue', 'yes', 'Now “deploy” it…', 'why?'], said: ['Done.', 'OK', 'No issues.', 'The build failed. Do not ship.'], line: ['A scheduled wakeup fired', 'Build finished', 'Interrupted'], thought: ['Nothing yet.', 'check staging first'], step: ['npm test', 'cat log'] }
let steps = 0
const fact = (kind: Fact['kind'], short: boolean): Fact => ({ kind, words: pick(WORDS[kind]), number: kind !== 'step' ? '' : short ? String(1 + next(3)) : `toolu_${10_000 + steps++}` })
/** The turns of a true chat: what opens each, and what the agent did for it. In one turn a number is given once. */
const truth = (turns: number, short: boolean): Fact[][] => Array.from({ length: turns }, () => [fact(next(3) ? 'you' : 'line', short), ...Array.from({ length: next(4) }, () => fact(pick(['said', 'said', 'thought', 'step']), short))]
  .filter((row, i, rows) => row.kind !== 'step' || rows.findIndex(one => one.number === row.number) === i))

/** A side's own telling of it: under its own numbers, the desk with times, the record with the quotes and the spacing an agent keeps. */
const tell = (turns: readonly (readonly Fact[])[], desk: boolean): Turn[] => turns.filter(rows => rows.length).map((rows, t) => {
  const id = `turn-${t + 1}`, at = desk ? { startedAt: 1_000 * t } : {}
  return { id: turnId(id), status: desk && next(6) === 0 ? 'interrupted' : 'completed', ...at, items: rows.map((row, i): AgentItem => {
    const own = itemId(row.kind === 'step' ? row.number : i ? `${id}-a${i}` : `${id}-user`)
    const words = desk ? row.words : row.words.replace(/[“”]/g, '"').replace('…', '... ')
    return as(row.kind === 'you' ? { id: own, type: 'userMessage', content: [{ type: 'text', text: words }], ...at } : row.kind === 'said' ? { id: own, type: 'assistantMessage', text: words, ...at }
      : row.kind === 'line' ? { id: own, type: 'notice', text: words, ...at } : row.kind === 'thought' ? { id: own, type: 'reasoning', summary: [], content: [words], ...at }
        : { id: own, type: 'command', command: words, cwd: '/w', origin: 'agent', actions: [], status: 'completed', output: desk ? 'live' : 'replayed', ...at })
  }) }
})
/** What a side lacks: a turn, or a row of one. */
const thinned = (turns: readonly (readonly Fact[])[], one: number): Fact[][] => turns.filter(() => next(one)).map(rows => rows.filter(() => next(one * 2)))
/** A row by what it says, without its number and what each side adds. */
const plain = (item: AgentItem): string => item.type === 'userMessage' ? `you ${item.content.map(part => part.type === 'text' ? part.text : '').join('')}` : item.type === 'assistantMessage' ? `said ${item.text}`
  : item.type === 'notice' ? `line ${item.text}` : item.type === 'reasoning' ? `thought ${item.content.join('')}` : item.type === 'command' ? `step ${item.command}` : item.type
const rowsOf = (turns: readonly Turn[]): AgentItem[] => turns.flatMap(turn => turn.items)
const letters = (item: AgentItem): string => plain(item).replace(/[“”]/g, '"').replace('…', '...').replace(/ /g, '')

/** The place told the slow way: the last row of the record that the desk has, each as often as it has it. */
const placeIn = (record: readonly AgentItem[], desk: readonly AgentItem[]): number => record.findLastIndex((item, n) => item.type === 'command'
  ? String(item.id).length >= 8 && [record, desk].every(side => side.filter(one => one.type === 'command' && one.id === item.id).length === 1)
  : record.slice(0, n + 1).filter(one => letters(one).replace(/^(you|line)/, '') === letters(item).replace(/^(you|line)/, '')).length <= desk.filter(one => letters(one).replace(/^(you|line)/, '') === letters(item).replace(/^(you|line)/, '')).length)

const ROUNDS = 6_000
test('whatever the two are, the desk keeps every turn as it is, and only the end of the record is added, once', () => {
  let grew = 0, kept = 0, apart = 0, again = 0
  for (let round = 0; round < ROUNDS; round++) {
    const where = `seed ${START}, round ${round}`, short = next(4) === 0
    const all = truth(1 + next(7), short), more = truth(next(4), short)
    // The desk can have a chat twice, whole or up to a point, as an earlier version left it, and messages that never reached the agent.
    const desk = [...thinned(all, pick([3, 8, 1_000])), ...(next(5) ? [] : all.slice(0, 1 + next(all.length))), ...(next(4) ? [] : truth(1, short))]
    const held = { turns: tell(desk, true) }, read = { turns: tell([...thinned(all, pick([3, 8, 1_000])), ...more], false) }
    if (!hasCopy(held) || !read.turns.length) continue
    const before = structuredClone(held.turns), first = keepBody(read, held)
    const same = (turns: readonly Turn[], of: readonly Turn[], what: string): void => { assert.ok(of.every((turn, i) => turns[i] === turn), `${where}: ${what}`) }
    same(first.turns, held.turns, 'the desk’s turns are the same objects, in front')
    assert.deepEqual(held.turns, before, `${where}: and nothing in them was written`)

    const record = rowsOf(read.turns), place = placeIn(record, rowsOf(held.turns)), behind = record.slice(place + 1), tail = rowsOf(first.turns.slice(held.turns.length))
    // A turn that only says that the one before it was stopped is the one thing left out.
    const lines = (items: readonly AgentItem[]) => items.map(plain).filter(row => row !== 'line Interrupted')
    assert.deepEqual(lines(tail), place < 0 ? [] : lines(behind), `${where}: what is added is what the record has behind the last row the desk has too`)
    assert.equal(first.differs, place < 0, where)
    assert.equal(first.added, tail.length > 0, where)
    if (!first.added) assert.equal(first.turns, held.turns, `${where}: nothing added, nothing new`)
    const numbers = (turns: readonly Turn[]) => turns.flatMap(turn => [String(turn.id), ...turn.items.map(item => String(item.id))]), own = numbers(first.turns.slice(held.turns.length)), theirs = new Set(numbers(held.turns))
    assert.ok(new Set(own).size === own.length && !own.some(id => theirs.has(id)), `${where}: what is added has numbers of its own`)

    assert.equal(keepBody(structuredClone(read), first).turns, first.turns, `${where}: a second opening adds nothing`)
    if (first.differs) apart++; else if (first.added) grew++; else kept++

    // The desk goes on with the chat, and so does somebody in a terminal.
    const live = tell(truth(next(3), short), false).map((turn): Turn => ({ ...turn, id: turnId(`live-${turn.id}`), items: turn.items.map(item => item.type === 'command' ? item : { ...item, id: itemId(`live-${item.id}`) }) }))
    const then = { turns: [...first.turns, ...live] }, later = { turns: [...read.turns, ...live, ...tell(truth(next(3), short), false).map((turn): Turn => ({ ...turn, id: turnId(`later-${turn.id}`), items: turn.items.map(item => item.type === 'command' ? item : { ...item, id: itemId(`later-${item.id}`) }) }))] }
    if (!later.turns.length) continue
    const third = keepBody(later, then)
    same(third.turns, then.turns, 'nor does a later opening change a turn')
    const last = lines(rowsOf(third.turns.slice(then.turns.length)))
    assert.deepEqual(last, last.length ? lines(rowsOf(later.turns)).slice(-last.length) : [], `${where}: and what it adds is the end of the record`)
    assert.equal(keepBody(later, third).turns, third.turns, `${where}: once`)
    again++
  }
  assert.ok(grew > ROUNDS / 10 && kept > ROUNDS / 10 && apart > ROUNDS / 100 && again > ROUNDS / 2, `${grew} grew, ${kept} stayed, ${apart} have nothing in common`)
})

test('a very long chat of the same few words is opened at once', () => {
  const long = (desk: boolean, n: number): Turn[] => tell(Array.from({ length: n }, (_, i): Fact[] => [{ kind: 'line', words: 'Build finished', number: '' }, { kind: 'step', words: 'cat log', number: `toolu_long_${i}` }, { kind: 'said', words: 'Done.', number: '' }]), desk)
  const held = { turns: long(true, 8_000) }, began = performance.now(), kept = keepBody({ turns: long(false, 16_000) }, held)
  assert.equal(kept.turns.length, 16_000)
  assert.equal(keepBody({ turns: long(false, 16_000) }, kept).turns, kept.turns)
  assert.ok(performance.now() - began < 5_000, `${Math.round(performance.now() - began)} ms`)
})
