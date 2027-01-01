import assert from 'node:assert/strict'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import type { Turn } from '@harnessdesk/protocol'

import { acp, begin, chatOn, codex, desk, locked, said, type Agent, type Chat, type Desk } from './fixtures/chats.js'
import { until } from './fixtures/harness.js'

/*
 * A chat is opened while what is saved of it cannot be read. Once it can, the chat is what it would be if it could have
 * been read all the time: the saved copy as it is, what its agent has behind it, and what was said since.
 *
 * Every agent here records less than it said. Its record must not take the place of one row.
 */

const recordOf = (at: Desk, chat: Chat): string => String(chat.address.runtime) === 'codex'
  ? join(at.root, 'codex', 'sessions', `rollout-${chat.address.sessionId}.jsonl`) : join(at.root, 'acp', `${chat.address.sessionId}.jsonl`)
/** The agent's record loses the exchange that was answered with `words`: a crash, a file cleaned up. */
const forgets = (at: Desk, chat: Chat, words: string) => {
  const file = recordOf(at, chat), exchanges: string[][] = []
  for (const line of readFileSync(file, 'utf8').split('\n').filter(Boolean)) {
    const entry = JSON.parse(line)
    if (entry.began || entry.sessionUpdate === 'user_message_chunk') exchanges.push([])
    exchanges.at(-1)!.push(line)
  }
  const left = exchanges.filter(lines => !lines.some(line => line.includes(`Heard: ${words}`)))
  assert.equal(left.length, exchanges.length - 1)
  writeFileSync(file, left.flat().map(line => `${line}\n`).join(''))
}

/** The person goes on with it in the agent's own window: only the agent's record has that. */
const goesOn = (at: Desk, chat: Chat, words: string) => {
  const id = String(chat.address.sessionId), n = readFileSync(recordOf(at, chat), 'utf8').split('\n').length, now = Math.floor(Date.now() / 1000), turn = `${id}-turn-elsewhere`
  const entries = String(chat.address.runtime) === 'codex' ? [{ began: turn, at: now },
    { item: { type: 'userMessage', id: `${turn}-item-0`, clientId: null, content: [{ type: 'text', text: words, text_elements: [] }] } },
    { item: { type: 'agentMessage', id: `${turn}-item-1`, text: `Heard: ${words}`, phase: 'final_answer', memoryCitation: null, delivery: null } }, { ended: turn, at: now, durationMs: 5 }]
    : [{ sessionUpdate: 'user_message_chunk', messageId: `m-${n}`, content: { type: 'text', text: words } }, { sessionUpdate: 'agent_message_chunk', messageId: `a-${n}`, content: { type: 'text', text: `Heard: ${words}` } }]
  appendFileSync(recordOf(at, chat), entries.map(entry => `${JSON.stringify(entry)}\n`).join(''))
}

const AGENTS: Record<string, { readonly agent: Agent; readonly first: (chat: Chat) => Promise<void> }> = {
  'an agent with a whole record': { agent: acp(false, true), first: async chat => { await chat.write('plain words'); await chat.heard('plain words') } },
  'an agent with none': { agent: acp(true, true), first: async chat => { await chat.write('plain words'); await chat.heard('plain words') } },
  Codex: { agent: codex, first: async chat => { await chat.write('Ask for permission first'); await chat.answer('approve'); await chat.heard('yes') } },
}
const OPENED: Record<string, (chat: Chat, at: Desk) => Promise<unknown>> = {
  'a window': chat => chat.read(),
  'a phone': chat => chat.thread(),
  'a message': async (chat, at) => {
    await chat.write('said meanwhile')
    await until(() => readFileSync(recordOf(at, chat), 'utf8').includes('Heard: said meanwhile'), 15_000, 'the answer')
    await new Promise(resolve => setTimeout(resolve, 20))
    await chat.over()
  },
}
const THEN: Record<string, (chat: Chat) => Promise<unknown>> = {
  'the next words': async chat => { await chat.write('said after'); await chat.heard('said after') },
  'a read': chat => chat.read(),
  'the quit': async () => {},
}
/** All that is known of a row, whatever the agent says of it later. */
const rows = (turns: readonly Turn[]) => turns.map(({ id, status, items }) => ({ id, status, items }))
/** The same without what differs from one run to the next. */
const told = (turns: readonly Turn[]) => turns.map(turn => [turn.status, ...turn.items.map(item => item.type === 'command' ? `$ ${item.command}: ${item.output ?? ''} (${item.status})`
  : item.type === 'reasoning' ? [...item.summary, ...item.content].join('') : item.type === 'notice' ? item.text : said([{ ...turn, items: [item] }]).join('') || item.type)])

const HAPPENED: Record<string, (at: Desk, chat: Chat) => void> = {
  'as it was': () => {},
  'gone on elsewhere': (at, chat) => goesOn(at, chat, 'said elsewhere'),
  'without the last exchange': (at, chat) => forgets(at, chat, 'three'),
  'without one in the middle': (at, chat) => forgets(at, chat, 'two'),
}
/** A chat of three exchanges, let go of, `opens` while nothing saved of it can be read (or while it can), then `follows`. Answers what was saved of it before and after. */
async function run(t: TestContext, { agent, first }: (typeof AGENTS)[string], happened: string, opens: (typeof OPENED)[string], follows: (typeof THEN)[string], away = true) {
  const at = await desk(t, agent), chat = await begin(at)
  await first(chat)
  for (const words of ['two', 'three']) { await chat.write(words); await chat.heard(words) }
  await until(() => said(chat.saved()?.turns ?? []).at(-1) === 'Heard: three', 15_000, 'the words to be saved')
  await chat.letGo()
  HAPPENED[happened]!(at, chat)
  const before = chat.saved()!.turns, unlock = away ? locked(t, 'observe', 'read') : () => {}
  await opens(chat, at).catch(() => { /* A read may be refused while nothing can be read. */ })
  unlock()
  await follows(chat)
  await at.end()
  return { at, chat, before, after: chat.saved()!.turns }
}

for (const [name, agent] of Object.entries(AGENTS)) for (const [by, opens] of Object.entries(OPENED)) for (const [then, follows] of Object.entries(THEN)) {
  test(`${name}: opened by ${by} while the saved copy cannot be read, then ${then}: every saved row is as it was`, async t => {
    const { at, chat, before, after } = await run(t, agent, 'as it was', opens, follows)
    assert.deepEqual(rows(after.slice(0, before.length)), rows(before))
    assert.deepEqual(said(after.slice(before.length)), [...by === 'a message' ? ['you: said meanwhile', 'Heard: said meanwhile'] : [], ...then === 'the next words' ? ['you: said after', 'Heard: said after'] : []],
      'and what was said since is behind them')
    const next = await desk(t, agent.agent, at.root), again = chatOn(next, chat.address.sessionId)
    assert.deepEqual(said((await again.read()).turns), said(after), 'the next start shows the same')
    await next.end()
    assert.deepEqual(rows(again.saved()!.turns.slice(0, before.length)), rows(before))
  })
}

for (const [name, agent] of Object.entries(AGENTS)) for (const happened of ['gone on elsewhere', 'without the last exchange', 'without one in the middle']) for (const [by, opens] of Object.entries(OPENED)) {
  if (happened === 'without one in the middle' && by === 'a phone') continue
  test(`${name}, its record ${happened}: opened by ${by} while the saved copy cannot be read, it is what it is when it can be`, async t => {
    const then = THEN[by === 'a phone' ? 'the quit' : 'a read']!
    const blind = await run(t, agent, happened, opens, then), seen = await run(t, agent, happened, opens, then, false)
    assert.deepEqual(told(blind.after), told(seen.after))
    // Any other agent takes an exchange back by leaving it out of its record (rollback), at every opening.
    if (name === 'an agent with a whole record') assert.deepEqual(rows(blind.after.slice(0, blind.before.length)), rows(blind.before), 'no opening changes a saved row')
    if (happened === 'gone on elsewhere') assert.ok(said(blind.after).includes('Heard: said elsewhere'), 'and what was said elsewhere is there')
  })
}

for (const name of ['an agent with a whole record', 'an agent with none']) test(`${name}: the saved copy can be read again while a turn runs, and that turn and the next are saved`, async t => {
  const { agent, first } = AGENTS[name]!, at = await desk(t, agent), chat = await begin(at)
  await first(chat)
  for (const words of ['two', 'three']) { await chat.write(words); await chat.heard(words) }
  await until(() => said(chat.saved()?.turns ?? []).at(-1) === 'Heard: three', 15_000, 'the words to be saved')
  await chat.letGo()
  const before = chat.saved()!.turns, unlock = locked(t, 'observe', 'read')
  await chat.write('answer slowly')
  // Not while it is still being opened: there the save is put off anyway.
  await until(() => readFileSync(recordOf(at, chat), 'utf8').includes('run answer slowly'), 15_000, 'the turn to be at work')
  assert.equal(chat.record()!.transcriptIncomplete, true)
  unlock()
  // Nobody looks at the chat meanwhile: a read puts the save off, and would hide a wrong one.
  const answered = async (words: string) => { await until(() => readFileSync(recordOf(at, chat), 'utf8').includes(`Heard: ${words}`), 15_000, `the answer to ${words}`); await chat.over() }
  await answered('answer slowly')
  await chat.write('said after'); await answered('said after')
  await until(() => said(chat.saved()!.turns).at(-1) === 'Heard: said after', 15_000, 'what was said since to be saved')
  await at.end()
  const after = chat.saved()!.turns
  assert.deepEqual(rows(after.slice(0, before.length)), rows(before))
  assert.deepEqual(said(after.slice(before.length)), ['you: answer slowly', 'Heard: answer slowly', 'you: said after', 'Heard: said after'])
})
