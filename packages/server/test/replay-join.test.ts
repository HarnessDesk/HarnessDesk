import assert from 'node:assert/strict'
import { replayDifferences } from '../src/reconcile-prose.js'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { COMPACTION_NOTICE, itemId, sessionId, turnId, type AgentItem, type Session, type Turn } from '@harnessdesk/protocol'
import { Host } from '../src/host.js'
import { StateStore } from '../src/state.js'
import { TranscriptDatabase } from '../src/transcript-database.js'
import { adoptNativeReplay, needsJoining } from '../src/adopt-replay.js'
import { FakeRuntime, FakeSession } from './fixtures/fake-runtime.js'
import { silent } from './fixtures/harness.js'

/*
 * A conversation the desk and the agent tell differently goes on being saved
 * (decisions, 2026-12-12, extended 2026-12-28). It used to be set aside: what
 * was written from then on was in memory only, and the next restart lost it.
 */

const ask = (id: string, text: string): AgentItem => ({ id: itemId(id), type: 'userMessage', content: [{ type: 'text', text }] })
const answer = (id: string, text: string): AgentItem => ({ id: itemId(id), type: 'assistantMessage', text })
const command = (id: string, line: string): AgentItem => ({ id: itemId(id), type: 'command', command: line, cwd: '/synthetic', origin: 'agent', actions: [], output: 'ok', status: 'completed', exitCode: 0 } as unknown as AgentItem)
const note = (id: string, text: string): AgentItem => ({ id: itemId(id), type: 'notice', kind: 'conversation:warning', text })
const turn = (id: string, items: AgentItem[], extra: Partial<Turn> = {}): Turn => ({ id: turnId(id), status: 'completed', items, ...extra })
const words = (turns: readonly Turn[]) => turns.flatMap(one => one.items.flatMap(item => item.type === 'userMessage'
  ? item.content.flatMap(part => part.type === 'text' ? [part.text] : [])
  : item.type === 'assistantMessage' ? [item.text] : item.type === 'command' ? [`$ ${item.command}`] : item.type === 'notice' ? [`notice: ${item.text}`] : []))
const ids = (turns: readonly Turn[]) => turns.flatMap(one => [String(one.id), ...one.items.map(item => String(item.id))])
const DIFFERS = 'The agent’s own history of this chat is different. HarnessDesk keeps showing and saving this copy.'

const base = (): Session => ({ ...new FakeSession(new FakeRuntime(), sessionId('join'), { cwd: '/synthetic', model: 'fake-1' }, {}).snapshot(), itemsLoaded: true })
/** What the desk shows once it has read the agent's record, and that reading it again changes nothing. */
const joined = (record: Turn[], held: Turn[]): readonly Turn[] => {
  const read = { ...base(), turns: record }, first = adoptNativeReplay(read, { turns: held })
  assert.ok(first, 'the two are joined')
  assert.equal(new Set(ids(first.turns)).size, ids(first.turns).length, 'no two rows share an ID')
  const again = adoptNativeReplay(structuredClone(read), { turns: first.turns })
  assert.deepEqual(again?.turns, first.turns, 'the next opening gives the same')
  // Where the host is told that nothing has to be joined, the record alone becomes the body.
  const written = (turns: readonly Turn[]) => turns.flatMap(one => one.items.flatMap(item => item.type === 'userMessage' || (item.type === 'notice' && item.kind === 'agentBrief') ? words([{ ...one, items: [item] }]).map(text => text.replace('notice: ', '')) : []))
  if (!needsJoining(read, first)) assert.deepEqual(written(first.turns).filter(text => !written(record).includes(text)), [], 'the next opening keeps what the record lacks')
  return first.turns
}

test('a message only the desk holds stays where it was, with its answer, and the rest is the record\'s', () => {
  const held = [
    turn('turn-1', [ask('turn-1-user', 'first'), answer('a1', 'one')]),
    turn('turn-2', [ask('turn-2-user', 'never reached the agent'), note('n', 'The agent stopped.')], { startedAt: 5 }),
    turn('turn-3', [ask('turn-3-user', 'third'), answer('a3', 'three')]),
  ]
  const record = [
    turn('turn-1', [ask('turn-1-user', 'first'), answer('b1', 'one')]),
    turn('turn-2', [ask('turn-2-user', 'third'), answer('b2', 'three')]),
    turn('turn-3', [ask('turn-3-user', 'fourth'), answer('b3', 'four')]),
  ]
  const turns = joined(record, held)
  assert.deepEqual(words(turns), ['first', 'one', 'never reached the agent', 'notice: The agent stopped.', 'third', 'three', 'fourth', 'four'])
  assert.equal(turns[1]!.startedAt, 5)
  assert.deepEqual(turns.map(one => String(one.id)).filter(id => id.startsWith('turn-') && !id.includes('desk')), ['turn-1', 'turn-2', 'turn-3'], 'the record\'s turns keep their IDs')
})

test('a message only the desk holds stays when it stood first, last, or inside a turn', () => {
  const record = [turn('turn-1', [ask('turn-1-user', 'kept'), answer('b1', 'one')])]
  assert.deepEqual(words(joined(record, [turn('turn-1', [ask('turn-1-user', 'before')]), turn('turn-2', [ask('turn-2-user', 'kept'), answer('a2', 'one')])])), ['before', 'kept', 'one'])
  assert.deepEqual(words(joined(record, [turn('turn-1', [ask('turn-1-user', 'kept'), answer('a1', 'one')]), turn('turn-2', [ask('turn-2-user', 'after'), answer('a2', 'two')])])), ['kept', 'one', 'after', 'two'])
  assert.deepEqual(words(joined(record, [turn('turn-1', [ask('turn-1-user', 'kept'), answer('a1', 'one'), ask('steer', 'and quickly'), answer('a2', 'Yes.')])])), ['kept', 'one', 'and quickly', 'Yes.'])
})

test('a word said many times is matched in its place, so no turn is shown twice', () => {
  const held = [
    turn('turn-1', [ask('u1', 'start'), answer('a1', 'one')]),
    turn('turn-2', [ask('u2', 'go on')]),
    turn('turn-3', [ask('u3', 'check it'), answer('a3', 'three')]),
    turn('turn-4', [ask('u4', 'ship it'), answer('a4', 'four')]),
  ]
  const record = [
    turn('turn-1', [ask('n1', 'start'), answer('b1', 'one')]),
    turn('turn-2', [ask('n2', 'check it'), answer('b2', 'three')]),
    turn('turn-3', [ask('n3', 'ship it'), answer('b3', 'four')]),
    turn('turn-4', [ask('n4', 'go on'), answer('b4', 'five')]),
  ]
  assert.deepEqual(words(joined(record, held)), ['start', 'one', 'go on', 'check it', 'three', 'ship it', 'four', 'go on', 'five'])
})

test('the same turn told in other words is shown once, in the words the person wrote', () => {
  const held = [turn('turn-1', [ask('u1', 'Look at “this”, please…'), command('toolu_1', 'ls'), answer('a1', 'Done.')]), turn('turn-2', [ask('u2', 'next'), answer('a2', 'two')])]
  // The marks only: letter for letter the same words.
  assert.deepEqual(words(joined([turn('turn-1', [ask('n1', 'Look at "this", please...'), answer('b1', 'Finished.')]), turn('turn-2', [ask('n2', 'next'), answer('b2', 'two')])], held)),
    ['Look at “this”, please…', 'Finished.', 'next', 'two'])
  // Other words, but the agent ran the very same step for them.
  assert.deepEqual(words(joined([turn('turn-1', [ask('n1', 'Expanded command text'), command('toolu_1', 'ls'), answer('b1', 'Done.')]), turn('turn-2', [ask('n2', 'next'), answer('b2', 'two')])], held)),
    ['Look at “this”, please…', '$ ls', 'Done.', 'next', 'two'])
})

test('an answer the record does not have at all stays under its question', () => {
  const held = [turn('turn-1', [ask('u1', 'first'), command('toolu_1', 'ls'), answer('a1', 'half an ans')]), turn('turn-2', [ask('u2', 'lost'), answer('a2', 'kept too')])]
  assert.deepEqual(words(joined([turn('turn-1', [ask('n1', 'first')])], held)), ['first', '$ ls', 'half an ans', 'lost', 'kept too'])
  // Where the record tells the work under the next question, it is not told twice.
  const queued = [turn('turn-1', [ask('u1', 'first'), command('toolu_1', 'ls'), ask('u2', 'second'), answer('a1', 'both done')]), turn('turn-2', [ask('u3', 'lost')])]
  assert.deepEqual(words(joined([turn('turn-1', [ask('n1', 'first'), ask('n2', 'second'), command('toolu_1', 'ls'), answer('b1', 'both done')])], queued)), ['first', 'second', '$ ls', 'both done', 'lost'])
})

test('the same short words written twice are told apart by the work after them', () => {
  const held = [turn('turn-1', [ask('u1', 'go on'), command('step-1', 'ls'), answer('a1', 'one')]), turn('turn-2', [ask('u2', 'go on'), note('n', 'The agent stopped.')]), turn('turn-3', [ask('u3', 'go on'), answer('a3', 'three')]), turn('turn-4', [ask('u4', 'thanks')])]
  const record = [turn('turn-1', [ask('v1', 'go on'), command('step-1', 'ls'), answer('b1', 'one')]), turn('turn-2', [ask('v3', 'go on'), answer('b3', 'three')])]
  assert.deepEqual(words(joined(record, held)), ['go on', '$ ls', 'one', 'go on', 'notice: The agent stopped.', 'go on', 'three', 'thanks'])
  assert.deepEqual(words(joined(record.slice(1), held)), ['go on', '$ ls', 'one', 'go on', 'notice: The agent stopped.', 'go on', 'three', 'thanks'])
})

test('what the agent did for a question the record has no answer to stays before the next question', () => {
  const held = [turn('turn-1', [ask('u1', 'first'), command('step-1', 'ls'), answer('a1', 'one'), ask('u2', 'second'), answer('a2', 'two')]), turn('turn-2', [ask('u3', 'only here')])]
  const record = [turn('turn-1', [ask('v1', 'first'), ask('v2', 'second'), answer('b2', 'two')])]
  assert.deepEqual(words(joined(record, held)), ['first', '$ ls', 'one', 'second', 'two', 'only here'])
})

test('a summary of the agent\'s own is no message of the person\'s, also beside one only the desk holds', () => {
  const summary = 'This session is being continued from a previous conversation that ran out of context.\n\nSummary:\n1. Primary Request…'
  const held = [turn('turn-1', [ask('u1', 'first'), answer('a1', 'one')]), turn('turn-2', [ask('u2', summary), answer('a2', 'two')]), turn('turn-3', [ask('u3', 'only here')]), turn('turn-4', [ask('u4', 'last'), answer('a4', 'four')])]
  const record = [turn('turn-1', [ask('n1', 'first'), answer('b1', 'one')]), turn('turn-2', [{ id: itemId('n2'), type: 'notice', text: COMPACTION_NOTICE }, answer('b2', 'two')]), turn('turn-3', [ask('n3', 'last'), answer('b3', 'four')])]
  assert.deepEqual(words(joined(record, held)), ['first', 'one', `notice: ${COMPACTION_NOTICE}`, 'two', 'only here', 'last', 'four'])
})

test('whatever the two histories are, nothing written is missing, nothing is there twice, and a second opening changes nothing', () => {
  let seed = 20_261_228
  const next = (n: number) => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return seed % n }
  const said = ['go on', 'why?', 'fix it', 'and the tests?', 'yes', 'ship it']
  for (let round = 0; round < 600; round++) {
    // One true history: its asks may be said again. Each side lacks some of it and numbers it in its own way.
    const truth = Array.from({ length: 1 + next(8) }, (_, i) => ({ text: said[next(said.length)]!, answer: `answer ${i}`, steer: next(5) === 0 }))
    const side = (mark: string, drop: number) => {
      const turns: Turn[] = []
      truth.forEach((one, i) => {
        if (next(10) < drop) return
        const items = [ask(`turn-${turns.length + 1}-user-${i}`, one.text), ...(next(6) ? [answer(`${mark}${i}`, one.answer)] : [])]
        const last = turns.at(-1)
        if (one.steer && last) turns[turns.length - 1] = { ...last, items: [...last.items, ...items] }
        else turns.push(turn(`turn-${turns.length + 1}`, items))
      })
      return turns
    }
    const held = side('a', 3), record = side('b', 3)
    if (!record.length) continue
    const count = (turns: readonly Turn[], text: string) => words(turns).filter(one => one === text).length
    const both = joined(record, held)
    for (const text of said) {
      assert.ok(count(both, text) >= Math.max(count(held, text), count(record, text)), `round ${round}: “${text}” is missing`)
      assert.ok(count(both, text) <= count(truth.map((one, i) => turn(`${i}`, [ask(`${i}`, one.text)])), text) + Math.min(count(held, text), count(record, text)), `round ${round}: “${text}” is there too often`)
    }
    for (const one of truth) assert.ok(count(both, one.answer) <= 1, `round ${round}: ${one.answer} is there twice`)
    for (const one of words(record)) assert.ok(words(both).includes(one))
  }
})

test('a standing order the agent never got does not stand in for the ask that has its number there', () => {
  const order = (id: string): AgentItem => ({ id: itemId(id), type: 'notice', kind: 'agentBrief', text: 'Standing order: do the review' })
  const start = turn('turn-1', [ask('turn-1-user', 'first'), answer('a1', 'one')])
  const record = [turn('turn-1', [ask('turn-1-user', 'first'), answer('b1', 'one')]), turn('turn-2', [ask('turn-2-user', 'my question'), answer('b2', 'my answer')])]
  assert.deepEqual(words(joined(record, [start, turn('turn-2', [order('turn-2-user')]), turn('turn-r-2', [ask('turn-r-2-user', 'my question'), answer('a2', 'my answer')])])),
    ['first', 'one', 'notice: Standing order: do the review', 'my question', 'my answer'])
  // An ask typed in the agent's own window has that number: it is shown, and the order stays too.
  const held = [start, turn('turn-2', [order('turn-2-user')])]
  assert.ok(needsJoining({ ...base(), turns: record }, { turns: held }), 'nothing disagrees, and the ask would still be lost')
  assert.deepEqual(words(joined(record, held)), ['first', 'one', 'notice: Standing order: do the review', 'my question', 'my answer'])
  // What the desk saw the agent do for the order stays under it.
  assert.deepEqual(words(joined(record, [start, turn('turn-2', [order('turn-2-user'), answer('a2', 'did it')])])), ['first', 'one', 'notice: Standing order: do the review', 'did it', 'my question', 'my answer'])
  // Where the agent did get it, it comes back as an ask in the same words, and stays the order.
  const got = [record[0]!, turn('turn-2', [ask('turn-2-user', 'Standing order: do the review'), answer('b2', 'did it')])]
  assert.deepEqual(words(joined(got, held)), ['first', 'one', 'notice: Standing order: do the review', 'did it'])
})

test('a standing order told in slightly other words, or known by the same step, is one order still', () => {
  const held = [turn('turn-1', [{ id: itemId('turn-1-user'), type: 'notice', kind: 'agentBrief', text: 'Do the “review”…' }, command('toolu_1', 'ls'), answer('a1', 'did it')])]
  for (const text of ['Do the "review"...', 'Expanded words of the order']) for (const id of ['turn-1-user', 'other']) {
    const shown = words(joined([turn('turn-1', [ask(id, text), command('toolu_1', 'ls'), answer('b1', 'did it')])], held))
    assert.deepEqual(shown, ['notice: Do the “review”…', '$ ls', 'did it'], `${text}, ${id}`)
  }
})

test('a question with a tag typed in it, which the agent tells only up to there, is one turn, whole', () => {
  // Claude Code wrote a reminder of its own after it, and the typed tag took everything up to the end of that one.
  const typed = 'Why does the log contain <system-reminder> before my request?', cut = 'Why does the log contain'
  const held = (id = 'turn-2-user') => [turn('turn-1', [ask('turn-1-user', 'first'), answer('a1', 'one')]), turn('turn-2', [ask(id, typed), answer('a2', 'Hooks.')])]
  for (const id of ['turn-2-user', 'turn-3-user']) {
    const record = (said = 'Hooks.') => [turn('turn-1', [ask('turn-1-user', 'first'), answer('b1', 'one')]), turn('turn-3', [ask(id, cut), answer('b2', said)])]
    assert.deepEqual(words(joined(record(), held())), ['first', 'one', typed, 'Hooks.'], id)
    assert.deepEqual(words(joined(record('Something else.'), held())).filter(text => text === typed || text === cut).sort(), [cut, typed], 'another answer: another question')
  }
  const pair = (desk: string, record: string) => words(joined([turn('turn-1', [ask('turn-1-user', record), answer('b1', 'Done.')])], [turn('turn-1', [ask('turn-1-user', desk), answer('a1', 'Done.')])]))
  const closed = 'Explain <system-reminder>foo</system-reminder> to me'
  assert.deepEqual(pair(closed, 'Explain to me'), [closed, 'Done.'], 'a closed tag inside it')
  assert.ok(pair('Fix the header <nav> on phones too', 'Fix the header').includes('Fix the header'), 'any other tag is a word')
})

test('a message with a file, or with only a picture, is one turn in both records', () => {
  // The desk names the picture and holds the file beside the words; the agent has the bytes, and a link in the text.
  const png = { type: 'image' as const, url: 'data:image/png;base64,AAA' }, other = { ...png, url: 'data:image/png;base64,BBB' }
  const text = (said: string) => ({ type: 'text' as const, text: said })
  const said = (id: string, content: Extract<AgentItem, { type: 'userMessage' }>['content']): AgentItem => ({ id: itemId(id), type: 'userMessage', content })
  const file = { type: 'mention' as const, name: 'a.ts', path: '/w/a.ts' }, link = text('[@a.ts](file:///w/a.ts)')
  const both = (desk: Extract<AgentItem, { type: 'userMessage' }>['content'], record: typeof desk, id = 'turn-2-user', wants = true) => {
    const held = [turn('turn-1', [ask('turn-1-user', 'first'), answer('a1', 'one')]), turn('turn-2', [said('turn-2-user', desk), answer('a2', 'Yes.')])]
    const read = [turn('turn-1', [ask('turn-1-user', 'first'), answer('b1', 'one')]), turn('turn-3', [said(id, record), answer('b2', 'Yes.')])]
    assert.equal(needsJoining({ ...base(), turns: read }, { turns: held }), wants, 'whether the record alone would tell it with less')
    return joined(read, held).flatMap(one => one.items).flatMap(item => item.type === 'userMessage' ? [item.content] : []).slice(1)
  }
  for (const id of ['turn-2-user', 'turn-3-user']) {
    assert.deepEqual(both([{ ...png, name: 'Pasted image' }], [png], id), [[{ ...png, name: 'Pasted image' }]], 'a picture alone')
    assert.deepEqual(both([file, text('explain')], [link, text('explain')], id), [[file, text('explain')]], 'a file and words')
    assert.deepEqual(both([text('Look at'), file, text('please')], [text('Look at'), link, text('please')], id), [[text('Look at'), file, text('please')]], 'a file between words')
    assert.deepEqual(both([file], [link], id), [[file]], 'a file alone')
  }
  // An agent can keep a large picture smaller than it was sent: other bytes are no other message.
  for (const id of ['turn-2-user', 'turn-3-user']) {
    assert.deepEqual(both([{ ...png, name: 'Photo 1' }, text('What is this?')], [other, text('What is this?')], id), [[{ ...png, name: 'Photo 1' }, text('What is this?')]], 'a smaller picture and words')
    assert.deepEqual(both([{ ...png, name: 'Photo 1' }], [other], id), [[{ ...png, name: 'Photo 1' }]], 'a smaller picture alone')
  }
  // The same words about two pictures: each keeps its own, whichever side lacks one, and also where one was made smaller.
  const about = (list: readonly (readonly [string, string])[], id: string, from = 2) => [turn('turn-1', [ask('turn-1-user', 'first'), answer(`${id}1`, 'one')]),
    ...list.map(([url, reply], i) => turn(`turn-${i + from}`, [said(`turn-${i + from}-user`, [{ type: 'image', url }, text('What is this?')]), ...(reply ? [answer(`${id}${i + from}`, reply)] : [])]))]
  const seen = (turns: readonly Turn[]) => turns.slice(1).map(one => one.items.map(item => item.type === 'userMessage' ? item.content.flatMap(part => part.type === 'image' ? [part.url] : [])[0] : item.type === 'assistantMessage' ? item.text : ''))
  const cat = ['data:,cat', 'A cat.'] as const, cow = ['data:,cow', 'A cow.'] as const, small = ['data:,cat-small', 'A cat.'] as const
  for (const from of [2, 3]) {
    assert.deepEqual(seen(joined(about([cow, cat], 'b'), about([cat], 'a', from))), [cow, cat], 'the desk lacks the first')
    assert.deepEqual(seen(joined(about([cow, small], 'b'), about([cat], 'a', from))), [cow, cat], 'and the agent made the second smaller')
    assert.deepEqual(seen(joined(about([small], 'b', from), about([cow, cat], 'a'))), [cow, cat], 'the agent lacks the first')
  }
  assert.deepEqual(seen(joined(about([cow], 'b'), about([cat], 'a'))).sort(), [cat, cow], 'each has one the other lacks')
  assert.deepEqual(seen(joined(about([small], 'b'), about([['data:,cat', 'A c']], 'a'))), [cat], 'an answer the desk has the start of')
  assert.deepEqual(both([text('What is this?')], [png, text('What is this?')]), [[png, text('What is this?')]], 'a picture only the agent has stays')
  assert.deepEqual(both([text('/review\nthe last commit')], [text('/review the last commit')]), [[text('/review\nthe last commit')]], 'the spacing the agent lost stays')
  assert.deepEqual(both([text('if a: b()')], [text('if a:\n    b()')], 'turn-2-user', false), [[text('if a:\n    b()')]], 'the spacing an earlier copy lost comes back')
})

test('a copy that differs only in spacing or in what a picture is called is not said to be different', () => {
  const picture = (name?: string): AgentItem => ({ id: itemId('turn-2-user'), type: 'userMessage', content: [{ type: 'image', url: 'data:image/png;base64,AAA', ...(name ? { name } : {}) }] })
  const differs = (desk: AgentItem, record: AgentItem) => { const found = replayDifferences([turn('turn-2', [desk])], [turn('turn-2', [record])]); return [found.deskItems, found.replayItems] }
  assert.deepEqual(differs(ask('turn-2-user', 'if a:\n    b()'), ask('turn-2-user', 'if a: b()')), [{}, {}])
  assert.deepEqual(differs(picture('Pasted image'), picture()), [{}, {}])
  assert.deepEqual(differs(ask('turn-2-user', 'if a: b()'), ask('turn-2-user', 'if a: c()')), [{ userMessage: 1 }, { userMessage: 1 }])
})

test('two asks are not taken for one because their answers or their letters are the same', () => {
  const start = (id: string) => turn('turn-1', [ask(`${id}1`, 'start'), answer(`${id}2`, 'ok')])
  const both = (mine: string, theirs: string, my: string, their = my) => words(joined([start('n'), turn('turn-2', [ask('n3', theirs), answer('n4', their)])], [start('u'), turn('turn-2', [ask('u3', mine), answer('u4', my)])]))
  const limit = 'You’ve hit your session limit · resets 11:30pm'
  assert.deepEqual(both('delete the old exports', 'write the release notes', limit), ['start', 'ok', 'delete the old exports', limit, 'write the release notes', limit])
  assert.deepEqual(both('is a < b', 'is a > b', 'No.', 'Yes.'), ['start', 'ok', 'is a < b', 'No.', 'is a > b', 'Yes.'])
  assert.deepEqual(both('is 1.5 enough?', 'is 15 enough?', 'No.', 'Yes.'), ['start', 'ok', 'is 1.5 enough?', 'No.', 'is 15 enough?', 'Yes.'])
})

test('a turn known by its long answer stays one turn when the agent says more later', () => {
  const long = 'The review found nothing that stops the release. '.repeat(6).trim()
  const held = [turn('turn-1', [ask('u1', '/review'), answer('a1', long)])]
  const record = [turn('turn-1', [ask('n1', 'Review the change on this branch.'), answer('b1', long)])]
  const first = joined(record, held)
  assert.deepEqual(words(first), ['/review', long])
  assert.deepEqual(words(joined([turn('turn-1', [...record[0]!.items, answer('b2', 'And a report.')])], [...first])), ['/review', long, 'And a report.'])
})

test('two long chats with nothing in common are joined without holding up the desk', () => {
  const long = (side: string) => Array.from({ length: 1_000 }, (_, i) => turn(`turn-${i + 1}`, [ask(`${side}u${i}`, `${side} ${i} ${'the quick “brown” fox jumps over it, again. '.repeat(20)}`), answer(`${side}a${i}`, `${side} answer ${i}`)]))
  const record = long('r'), held = long('h'), began = performance.now()
  assert.equal(adoptNativeReplay({ ...base(), turns: record }, { turns: held })?.turns.length, 2_000)
  // It took 51 s; well under one now.
  assert.ok(performance.now() - began < 10_000)
})

test('a long question full of opened tags does not hold up the desk', () => {
  for (const opened of ['<system-reminder> ', '<system-reminder ', '<command-name>x']) {
    const long = `look here ${opened.repeat(30_000)}`, began = performance.now()
    assert.deepEqual(words(joined([turn('r1', [ask('n1', 'look here'), answer('b1', 'a short answer')])], [turn('t1', [ask('u1', long), answer('a1', 'a short answer')])])).at(-1), 'a short answer')
    assert.ok(performance.now() - began < 1_500, `${opened}: ${Math.round(performance.now() - began)} ms`)
  }
})

const hosts = new WeakMap<TestContext, Host[]>()
async function makeHost(t: TestContext, dir: string, runtime: FakeRuntime): Promise<Host> {
  const host = new Host({ logger: silent, state: new StateStore(join(dir, 'state.json')), builtinAgents: dir, catalogRefreshMs: 0, idleStopMs: 0 })
  hosts.get(t)?.push(host)
  host.register(runtime); await host.start()
  return host
}
async function scratch(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'hd-join-')), started: Host[] = []
  hosts.set(t, started)
  t.after(async () => { for (const host of started) await host.dispose().catch(() => {}); await rm(dir, { recursive: true, force: true }) })
  return dir
}
const stored = (dir: string, id: Session['id']): readonly Turn[] => {
  const db = new TranscriptDatabase(join(dir, 'sessions.sqlite'))
  try { return db.read(new FakeRuntime().info.id, id)!.turns } finally { db.close() }
}
const say = (runtime: FakeRuntime, id: Session['id'], one: Turn) => {
  runtime.emit({ type: 'turn/started', sessionId: id, turn: { ...one, status: 'inProgress', items: [] } })
  for (const item of one.items) runtime.emit({ type: 'item/completed', sessionId: id, turnId: one.id, item })
  runtime.emit({ type: 'turn/completed', sessionId: id, turn: one })
}
const make = (complete: boolean) => new FakeRuntime({ capabilities: complete ? { completeReplay: true } : {} })
const deskTurns = () => [turn('t1', [ask('u1', 'first'), answer('a1', 'one')]), turn('t2', [ask('u2', 'only here'), answer('a2', 'two')])]
const agentTurns = () => [turn('r1', [ask('n1', 'first'), answer('b1', 'one')]), turn('r2', [ask('n2', 'only there'), answer('b2', 'three')])]

for (const complete of [true, false]) for (const announces of [true, false]) test(`a chat the ${complete ? 'complete' : 'lossy'} record tells otherwise saves what comes after a restart (${announces ? 'announced' : 'silent'} read)`, async t => {
  const dir = await scratch(t), sid = sessionId('restart')
  const first = make(complete), before = await makeHost(t, dir, first)
  const start: Session = { ...new FakeSession(first, sid, { cwd: dir, model: 'fake-1' }, {}).snapshot(), itemsLoaded: true }
  first.emit({ type: 'session/started', session: { ...start, turns: deskTurns() } })
  await before.dispose()
  const record: Session = { ...start, turns: agentTurns() }
  const shown = complete ? ['first', 'one', 'only here', 'two', 'only there', 'three'] : ['first', 'one', 'only here', 'two', `notice: ${DIFFERS}`]
  const open = async (): Promise<{ host: Host; runtime: FakeRuntime; read: Session }> => {
    const runtime = make(complete)
    runtime.readSession = async () => { if (announces) runtime.emit({ type: 'session/started', session: structuredClone(record) }); return structuredClone(record) }
    const host = await makeHost(t, dir, runtime)
    return { host, runtime, read: await host.call('session/read', { runtime: runtime.info.id, sessionId: sid }) as Session }
  }
  const second = await open()
  assert.notEqual(second.read.historyPending, true)
  assert.deepEqual(words(second.read.turns), shown)
  say(second.runtime, sid, turn('t9', [ask('u9', 'after the restart'), answer('a9', 'saved')]))
  await second.host.dispose()
  assert.deepEqual(words(stored(dir, sid)), [...shown, 'after the restart', 'saved'], 'what came after is saved')
  // The agent has the new turn too, under its own numbers.
  ;(record as { turns: readonly Turn[] }).turns = [...agentTurns(), turn('r3', [ask('n3', 'after the restart'), answer('b3', 'saved')])]
  const third = await open()
  assert.deepEqual(words(third.read.turns), [...shown, 'after the restart', 'saved'], 'nothing twice, nothing gone')
  await third.host.dispose()
  assert.deepEqual(words(stored(dir, sid)), [...shown, 'after the restart', 'saved'])
})

for (const complete of [true, false]) for (const renumbered of [true, false]) test(`a file, a picture and an indent are shown once and saved as they were sent (${complete ? 'complete' : 'lossy'} record, ${renumbered ? 'other' : 'the same'} numbers)`, async t => {
  type Content = Extract<AgentItem, { type: 'userMessage' }>['content']
  const dir = await scratch(t), sid = sessionId('attached'), first = make(complete), before = await makeHost(t, dir, first)
  const text = (said: string) => ({ type: 'text' as const, text: said }), png = { type: 'image' as const, url: 'data:image/png;base64,AAA' }
  const history = (id: string, told: readonly Content[]) => told.map((content, i) => turn(`${id}${i}`, [{ id: itemId(`${id}u${i}`), type: 'userMessage', content }, answer(`${id}a${i}`, `Answer ${i}.`)]))
  const sent: Content[] = [[text('first')], [{ ...png, name: 'Pasted image' }], [{ type: 'mention', name: 'a.ts', path: '/w/a.ts' }, text('explain')], [text('if a:\n    b()')]]
  const told: Content[] = [[text('first')], [png], [text('[@a.ts](file:///w/a.ts)'), text('explain')], [text('if a: b()')]]
  const start: Session = { ...new FakeSession(first, sid, { cwd: dir, model: 'fake-1' }, {}).snapshot(), itemsLoaded: true }
  first.emit({ type: 'session/started', session: { ...start, turns: history('t', sent) } })
  await before.dispose()
  const asked = (turns: readonly Turn[]) => turns.flatMap(one => one.items.flatMap((item): readonly unknown[] => item.type === 'userMessage' ? [item.content] : item.type === 'notice' ? [item.text] : []))
  for (const opening of ['first', 'second']) {
    const runtime = make(complete), record: Session = { ...start, turns: history(renumbered ? 'r' : 't', told) }
    runtime.readSession = async () => { runtime.emit({ type: 'session/started', session: structuredClone(record) }); return structuredClone(record) }
    const host = await makeHost(t, dir, runtime), read = await host.call('session/read', { runtime: runtime.info.id, sessionId: sid }) as Session
    await host.dispose()
    assert.deepEqual([asked(read.turns), asked(stored(dir, sid))], [sent, sent], `the ${opening} opening`)
  }
})

test('a record that comes while a turn runs does not stop the saving', async t => {
  const dir = await scratch(t), runtime = make(false), host = await makeHost(t, dir, runtime)
  const created = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: dir } }) as Session
  runtime.emit({ type: 'session/started', session: { ...created, turns: deskTurns(), itemsLoaded: true } })
  const running = turn('t3', [ask('u3', 'third'), answer('a3', 'four')])
  runtime.emit({ type: 'turn/started', sessionId: created.id, turn: { ...running, status: 'inProgress', items: [running.items[0]!] } })
  runtime.emit({ type: 'session/started', session: { ...created, itemsLoaded: true, turns: [...agentTurns(), turn('t3', [ask('u3', 'something else')])] } })
  runtime.emit({ type: 'item/completed', sessionId: created.id, turnId: running.id, item: running.items[1]! })
  runtime.emit({ type: 'turn/completed', sessionId: created.id, turn: running })
  assert.deepEqual(words(host.registry.get(created.runtime, created.id)!.session.turns), ['first', 'one', 'only here', 'two', 'third', 'four'])
  await host.dispose()
  assert.deepEqual(words(stored(dir, created.id)), ['first', 'one', 'only here', 'two', 'third', 'four'])
})

for (const announces of [true, false]) test(`a message the complete record lacks is not dropped where all else agrees (${announces ? 'announced' : 'silent'} read)`, async t => {
  const dir = await scratch(t), sid = sessionId('lacks')
  const first = make(true), before = await makeHost(t, dir, first)
  const start: Session = { ...new FakeSession(first, sid, { cwd: dir, model: 'fake-1' }, {}).snapshot(), itemsLoaded: true }
  const answered = turn('turn-1', [ask('turn-1-user', 'first'), answer('a1', 'one')])
  first.emit({ type: 'session/started', session: { ...start, turns: [answered, turn('turn-2', [ask('turn-2-user', 'never reached the agent')])] } })
  await before.dispose()
  const next = make(true), record: Session = { ...start, turns: [answered] }
  next.readSession = async () => { if (announces) next.emit({ type: 'session/started', session: structuredClone(record) }); return structuredClone(record) }
  const after = await makeHost(t, dir, next)
  const read = await after.call('session/read', { runtime: next.info.id, sessionId: sid }) as Session
  assert.deepEqual(words(read.turns), ['first', 'one', 'never reached the agent'])
  await after.dispose()
  assert.deepEqual(words(stored(dir, sid)), ['first', 'one', 'never reached the agent'])
})

test('a turn that starts while the record is read costs nothing the desk holds', async t => {
  const dir = await scratch(t), sid = sessionId('meanwhile')
  const first = make(true), before = await makeHost(t, dir, first)
  const start: Session = { ...new FakeSession(first, sid, { cwd: dir, model: 'fake-1' }, {}).snapshot(), itemsLoaded: true }
  const known = turn('turn-1', [ask('turn-1-user', 'first'), answer('a1', 'one')])
  first.emit({ type: 'session/started', session: { ...start, turns: [known, turn('turn-2', [ask('turn-2-user', 'only on the desk'), answer('a2', 'saw this')])] } })
  await before.dispose()
  const next = make(true), host = await makeHost(t, dir, next), runtime = next.info.id
  let answerRead = (): void => {}
  const slow = new Promise<void>(resolve => { answerRead = resolve })
  let reads = 0
  next.readSession = async () => { if (++reads === 1) await slow; return structuredClone({ ...start, turns: [known] }) }
  const reading = host.call('session/read', { runtime, sessionId: sid }) as Promise<Session>
  while (reads === 0) await new Promise(resolve => setTimeout(resolve, 5))
  await host.call('session/resume', { runtime, sessionId: sid })
  const third = turn('turn-r-2', [ask('turn-r-2-user', 'third'), answer('a3', 'done')])
  next.emit({ type: 'turn/started', sessionId: sid, turn: { ...third, status: 'inProgress', items: [third.items[0]!] } })
  answerRead()
  const shown = ['first', 'one', 'only on the desk', 'saw this', 'third']
  assert.deepEqual(words((await reading).turns), shown)
  // The agent announces the chat again while the turn goes on.
  next.emit({ type: 'session/started', session: structuredClone({ ...start, turns: [known, { ...third, status: 'inProgress', items: [third.items[0]!] }] }) })
  assert.deepEqual(words(host.registry.get(runtime, sid)!.session.turns), shown)
  next.emit({ type: 'item/completed', sessionId: sid, turnId: third.id, item: third.items[1]! })
  next.emit({ type: 'turn/completed', sessionId: sid, turn: third })
  await host.dispose()
  assert.deepEqual(words(stored(dir, sid)), [...shown, 'done'])
})

test('a standing order the agent never got is there at every opening, with what followed it', async t => {
  const dir = await scratch(t), sid = sessionId('order')
  const first = make(true), before = await makeHost(t, dir, first)
  const start: Session = { ...new FakeSession(first, sid, { cwd: dir, model: 'fake-1' }, {}).snapshot(), itemsLoaded: true }
  const order = (id: string, text: string): AgentItem => ({ id: itemId(id), type: 'notice', kind: 'agentBrief', text })
  const known = turn('turn-1', [ask('turn-1-user', 'first'), answer('a1', 'one')]), mine = [ask('turn-2-user', 'my question'), answer('a2', 'my answer')]
  first.emit({ type: 'session/started', session: { ...start, turns: [known, turn('turn-2', [order('turn-2-user', 'Do the review')]), turn('turn-r-2', [ask('turn-r-2-user', 'my question'), mine[1]!]), turn('turn-4', [order('turn-4-user', 'Do it again'), note('n', 'The agent stopped.')])] } })
  const expected = ['first', 'one', 'notice: Do the review', 'my question', 'my answer', 'notice: Do it again', 'notice: The agent stopped.']
  await before.dispose()
  for (let opening = 1; opening <= 3; opening++) {
    const next = make(true), host = await makeHost(t, dir, next)
    // Slow enough that nothing of the desk's copy is still waiting to be saved.
    next.readSession = async () => { await new Promise(resolve => setTimeout(resolve, 1_500)); return structuredClone({ ...start, turns: [known, turn('turn-2', mine)] }) }
    assert.deepEqual(words((await host.call('session/read', { runtime: next.info.id, sessionId: sid }) as Session).turns), expected, `opening ${opening}`)
    await host.dispose()
    assert.deepEqual(words(stored(dir, sid)), expected, `saved after opening ${opening}`)
  }
})

test('a steer in the running turn stays when a record without it is read meanwhile', async t => {
  const dir = await scratch(t), runtime = make(true), host = await makeHost(t, dir, runtime)
  const created = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: dir } }) as Session
  await host.call('session/close', { runtime: created.runtime, sessionId: created.id }).catch(() => {})
  let answerRead = (): void => {}
  const slow = new Promise<void>(resolve => { answerRead = resolve })
  let reads = 0
  runtime.readSession = async () => { reads++; await slow; return { ...created, itemsLoaded: true, turns: [{ ...turn('t1', [ask('u1', 'first'), command('c1', 'ls'), command('c2', 'ls'), answer('a1', 'one')]), status: 'inProgress' }] } }
  const reading = host.call('session/read', { runtime: created.runtime, sessionId: created.id }) as Promise<Session>
  while (reads === 0) await new Promise(resolve => setTimeout(resolve, 5))
  runtime.emit({ type: 'session/started', session: { ...created, itemsLoaded: true, turns: [] } })
  runtime.emit({ type: 'turn/started', sessionId: created.id, turn: { ...turn('t1', [ask('u1', 'first')]), status: 'inProgress' } })
  runtime.emit({ type: 'item/completed', sessionId: created.id, turnId: turnId('t1'), item: ask('steer', 'and quickly') })
  answerRead()
  assert.ok(words((await reading).turns).includes('and quickly'))
  assert.ok(words(host.registry.get(created.runtime, created.id)!.session.turns).includes('and quickly'))
})

test('two histories too long to compare keep the desk\'s copy, and the chat says so', async t => {
  const dir = await scratch(t), sid = sessionId('too-long'), size = 3_001
  const first = make(true), before = await makeHost(t, dir, first)
  const start: Session = { ...new FakeSession(first, sid, { cwd: dir, model: 'fake-1' }, {}).snapshot(), itemsLoaded: true }
  const many = (side: string) => Array.from({ length: size }, (_, i) => turn(`${side}${i}`, [ask(`${side}u${i}`, `${side} ask ${i}`)]))
  first.emit({ type: 'session/started', session: { ...start, turns: many('desk') } })
  await before.dispose()
  const next = make(true), after = await makeHost(t, dir, next)
  // Slow enough that nothing of the desk's copy is still waiting to be saved.
  next.readSession = async () => { await new Promise(resolve => setTimeout(resolve, 2_000)); return { ...start, turns: many('agent') } }
  const read = await after.call('session/read', { runtime: next.info.id, sessionId: sid }) as Session
  const expected = [...words(many('desk')), `notice: ${DIFFERS}`]
  assert.deepEqual(words(read.turns), expected)
  await after.dispose()
  assert.deepEqual(words(stored(dir, sid)), expected)
})

test('a record that differs in its timings only is not said to be different', async t => {
  const dir = await scratch(t), runtime = make(false), host = await makeHost(t, dir, runtime)
  const created = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: dir } }) as Session
  const done = turn('t1', [ask('u1', 'first'), { ...command('c1', 'ls'), durationMs: 12, completedAt: 5 } as AgentItem, answer('a1', 'one')])
  say(runtime, created.id, done)
  runtime.emit({ type: 'session/started', session: { ...created, itemsLoaded: true, turns: [turn('t1', [ask('u1', 'first'), command('c1', 'ls'), answer('a1', 'one')])] } })
  assert.deepEqual(words(host.registry.get(created.runtime, created.id)!.session.turns), ['first', '$ ls', 'one'])
  await host.dispose()
  assert.deepEqual(words(stored(dir, created.id)), ['first', '$ ls', 'one'])
})
