import assert from 'node:assert/strict'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, before, test } from 'node:test'
import { COMPACTION_NOTICE, deskContextContent, itemId, sessionId, turnId, wrapContext, type AgentItem, type Session, type Turn } from '@harnessdesk/protocol'
import { Host } from '../src/host.js'
import { StateStore } from '../src/state.js'
import { TranscriptDatabase } from '../src/transcript-database.js'
import { FakeRuntime, FakeSession } from './fixtures/fake-runtime.js'
import { silent } from './fixtures/harness.js'

/*
 * Opening an old chat changes nothing of what the desk has of it; what the
 * agent's own record goes on with stands behind it (decisions, 2026-12-30).
 * Every case is a chat of its own, opened twice by the Host as an agent with
 * the adapter's turn numbers tells it, and looked up in the database after
 * each opening. Nearly all of them lost something once.
 */

type Row = AgentItem | string
type Content = Extract<AgentItem, { type: 'userMessage' }>['content']
const as = (item: object): AgentItem => item as unknown as AgentItem
const step = (command: string, id = `toolu_01${command.replace(/\W/g, '_')}`, more: object = {}): AgentItem =>
  as({ id: itemId(id), type: 'command', command, cwd: '/synthetic', origin: 'agent', actions: [], output: 'ok', status: 'completed', exitCode: 0, ...more })
const thought = (text: string): AgentItem => as({ id: itemId('thought'), type: 'reasoning', summary: [], content: [text] })
const message = (content: readonly object[], more: object = {}): AgentItem => as({ id: itemId('message'), type: 'userMessage', content, ...more })
const image = (name: string, more: object = {}) => ({ type: 'image', url: `data:image/png;base64,${name}`, ...more })
const text = (words: string) => ({ type: 'text', text: words })
const picture = (name: string, words = ''): AgentItem => message([image(name), ...(words ? [text(words)] : [])])
const order = (words: string): AgentItem => as({ id: itemId('order'), type: 'notice', kind: 'agentBrief', text: words })
/** A line of the desk's own, which no agent has. */
const own = (words: string): AgentItem => as({ id: itemId(`own-${words}`), type: 'notice', kind: 'conversation:warning', text: words })
const card = as({ id: itemId('card'), type: 'publication', reference: { kind: 'pullRequest', number: 7 } })

/** Turns under the adapter's numbers: what was typed (`you: …`), a line of the agent's own (`line: …`), what it said, and what it did. */
const told = (turns: readonly (readonly Row[])[]): Turn[] => turns.map((rows, i) => {
  const id = `turn-${i + 1}`
  return { id: turnId(id), status: 'completed', items: rows.map((row, at): AgentItem => {
    if (typeof row !== 'string') return row.type === 'userMessage' || (row.type === 'notice' && row.kind === 'agentBrief') ? { ...row, id: itemId(at ? `${id}-u${at}` : `${id}-user`) } : row.type === 'reasoning' ? { ...row, id: itemId(`${id}-r${at}`) } : row
    if (row.startsWith('you: ')) return { id: itemId(at ? `${id}-u${at}` : `${id}-user`), type: 'userMessage', content: [{ type: 'text', text: row.slice(5) }] }
    if (row.startsWith('line: ')) return { id: itemId(at ? `${id}-n${at}` : `${id}-notice`), type: 'notice', text: row.slice(6) }
    return { id: itemId(`${id}-a${at}`), type: 'assistantMessage', text: row }
  }) }
})
/** The same as the desk saw it happen: every row and turn has its times. */
const seen = (turns: readonly (readonly Row[])[], extra: Readonly<Record<number, Partial<Turn>>> = {}): Turn[] => told(turns).map((turn, i) => ({
  ...turn, startedAt: 1_000 * (i + 1), completedAt: 1_000 * (i + 1) + 500, durationMs: 500, ...extra[i],
  items: turn.items.map((item, at) => ({ ...item, startedAt: 1_000 * (i + 1) + at })),
}))
const wordsOf = (content: Content): string => content.map(part => part.type === 'text' ? part.text : part.type === 'image' ? `[${part.url.slice(22)}]` : '').join('')
const reads = (turns: readonly Turn[]): string[] => turns.map(turn => turn.items.map(item => item.type === 'userMessage' ? `you: ${wordsOf(item.content)}` : item.type === 'notice' ? `line: ${item.text}`
  : item.type === 'assistantMessage' ? item.text : item.type === 'command' ? `$ ${item.command}` : item.type === 'reasoning' ? `(${item.content.join('')})` : item.type).join(' | '))

const LONG = 'The repository has three packages and each of them builds without a warning today. '.repeat(4).trim(), READY = 'Build completed successfully and the new package is ready.'
const GO = ['you: Go', 'Started.'], FIRED = 'line: A scheduled wakeup fired'
const DIFFERS = 'line: The agent’s own history of this chat is different. HarnessDesk keeps showing and saving this copy.'

interface Case { readonly name: string; readonly desk: Turn[]; readonly record: Turn[]; readonly behind: readonly string[]; readonly differs?: true }
const cases: Case[] = []
const chat = (name: string, desk: Turn[] | readonly (readonly Row[])[], record: readonly (readonly Row[])[], behind: readonly string[] = [], more: { differs?: true } = {}): void => {
  cases.push({ name, desk: desk.length && Array.isArray(desk[0]) ? seen(desk as readonly (readonly Row[])[]) : desk as Turn[], record: told(record), behind, ...more })
}

// A record that ends at a step whose number proves nothing, a short one or one the desk has twice, tells that step once more: better twice than lost.
const ONCE_MORE = (line: string) => [`$ ${line}`]

// ---- The third read (Astra), 2026-12-30.
chat('3.1 another message over a step that has the number of an earlier one',
  [['you: continue', step('npm test', 'toolu_01long'), 'OK'], ['you: no more changes', step('npm test', 'toolu_01long'), 'OK']], [['you: no more changes', step('npm test', 'toolu_01long'), 'OK']])
const again = (...more: readonly Row[]) => ['you: go', ...more]
chat('3.2 the second telling has the whole answer',
  [again(step('npm test'), 'The build'), again(step('npm test'), 'The build failed. Do not ship.')], [again(step('npm test'), 'The build')])
chat('3.2 the second telling has the output', [again(step('npm test', undefined, { output: '' }), 'Ran.'), again(step('npm test', undefined, { output: 'only here' }), 'Ran.')], [again(step('npm test'), 'Ran.')])
const change = (id: string, diff: string) => as({ id: itemId(id), type: 'fileChange', status: 'completed', changes: [{ path: 'a.ts', kind: { type: 'update' }, diff }] })
chat('3.2 the second telling has the change', [again(change('toolu_01edit', ''), 'Changed.'), again(change('toolu_01edit', '+the only copy'), 'Changed.')], [again(change('toolu_01edit', ''), 'Changed.')])
const child = (id: string, members: readonly object[]) => as({ id: itemId(id), type: 'subagent', action: 'spawn', status: 'completed', members })
chat('3.2 the second telling has the child and that it was stopped', [again(child('toolu_01task', []), 'Sent.'), again(child('toolu_01task', [{ sessionId: 'child', state: 'stopped' }]), 'Sent.')], [again(child('toolu_01task', []), 'Sent.')])
chat('3.2 the second telling has the failure and the changes of the turn', seen([again(step('npm test'), 'Working.'), again(step('npm test'), 'Working.')], { 1: { status: 'failed', error: { message: 'out of space' }, diff: '+a line' } }), [again(step('npm test'), 'Working.')])
chat('3.2 the second telling has the picture', [['you: look', step('npm test'), 'Seen.'], [picture('CAT', 'look'), step('npm test'), 'Seen.']], [['you: look', step('npm test'), 'Seen.']])
chat('3.3 a message that is only a picture', [[picture('CAT')]], [[picture('CAT')]])
chat('3.3 a picture that was answered, after a turn of its own that the record lacks', [GO, ['I went on by myself.'], [picture('CAT'), 'A cat.']], [GO, [picture('CAT'), 'A cat.']])
const cat = (more: object) => step('cat report', 'toolu_01cat', { exitCode: null, ...more })
const cut = { status: 'interrupted', interruptedItems: [itemId('toolu_01cat')] } as const
chat('3.4 what a stopped command had said', seen([['you: read it', cat({ status: 'inProgress', output: 'partial log' })]], { 0: cut }), [['you: read it', cat({ status: 'failed', output: 'cancelled by user' })]])
chat('3.4 what a stopped command had said, told as a call', seen([['you: read it', cat({ status: 'inProgress', output: 'partial log' })]], { 0: cut }),
  [['you: read it', as({ id: itemId('toolu_01cat'), type: 'toolCall', tool: 'Bash', source: { kind: 'builtin' }, status: 'failed', args: null, result: [{ type: 'text', text: 'cancelled by user' }] })]])
for (const [ending, extra] of [['a stop', cut], ['a quit', { status: 'failed', error: { message: 'Stopped when HarnessDesk quit.', code: 'interrupted' }, interruptedItems: [itemId('toolu_01cat')] }]] as const) {
  chat(`3.5 the end of a turn by ${ending}, where the record has a report the desk had not`, seen([['you: go', 'Starting.', cat({ status: 'inProgress' })]], { 0: extra }), [['you: go', 'Starting.'], ['line: Test ended', cat({ status: 'failed' })]])
  chat(`3.5 the same with an answer both have, after ${ending}`, seen([['you: go', 'Starting.', cat({ status: 'inProgress' }), 'I look.']], { 0: extra }), [['you: go', 'Starting.'], ['line: Test ended', cat({ status: 'failed' }), 'I look.']])
}
chat('3.6 a thought in the second telling', [['you: go', 'Started.'], ['line: job ended', step('cat log')], ['line: job ended', thought('check staging first'), step('cat log')]], [['you: go', 'Started.'], ['line: job ended', thought('check staging first'), step('cat log')]], ONCE_MORE('cat log'))
chat('3.7 a picture under words that are spaced otherwise', [[picture('A', 'find error'), 'Done.']], [['you: find  error', 'Done.']])
chat('3.7 two pictures, of which the record has one and two others', [[message([image('A'), image('B'), text('find error')]), 'Done.']], [[message([image('A'), image('C'), image('D'), text('find error')]), 'Done.']])
chat('3.8 a finished answer that the record has as two pieces around a step', [['you: how many?', 'The result is 10']], [['you: how many?', 'The result is 1', step('npm test'), '0 failed.']], ['The result is 1 | $ npm test | 0 failed.'])

// ---- The first read by Astra.
chat('1.1 the same message with the same long answer, over other work', [['you: continue', step('npm test'), LONG], ['you: continue', step('npm run build'), LONG]], [['you: continue', step('npm run build'), LONG]])
chat('1.2 two steps with one number under one message', [['you: yes', step('npm test', '1')], ['you: yes', step('npm run lint', '1')]], [['you: yes', step('npm test', '1')]], ONCE_MORE('npm test'))
chat('1.2 two steps with one number under two messages', [GO, ['line: The build ended', step('npm run build', '1')], ['you: Test it', step('npm test', '1')]], [GO, ['you: Test it', step('npm test', '1')]], ONCE_MORE('npm test'))
chat('1.3 two reports with one answer, the second without its step', [GO, ['line: Report A', 'Done.'], ['line: Report B', 'Done.', step('deploy')]], [GO, ['line: Report A', 'Done.'], ['line: Report B', 'Done.']])
chat('1.4 a report the record has without its work', [GO, ['line: Build finished', step('read log'), 'passed']], [GO, ['line: Build finished']])
chat('1.4 a compaction the record has without what followed', [GO, [`line: ${COMPACTION_NOTICE}`, 'I go on.']], [GO, [`line: ${COMPACTION_NOTICE}`]])
chat('1.5 a message sent elsewhere, before a report that both have', [GO, ['line: Build finished', step('read log'), 'Finished.']], [GO, ['you: And the notes?'], ['line: Build finished', step('read log'), 'Finished.']])
chat('1.6 a chat that stands there twice, with a report the record lacks', [GO, ['line: Report', step('read log'), 'No issues.'], GO, ['line: Report', step('read log'), 'No issues.']], [GO])
chat('1.7 an answer that begins a longer one of another report', [GO, ['line: Report A', READY], ['line: Report B', `${READY} Here are the notes.`]], [GO, ['line: Report A'], ['line: Report B', `${READY} Here are the notes.`]])
chat('1.7 one long answer under two reports, of which the record has one', [GO, ['line: Report A', LONG], ['line: Report B', LONG]], [GO, ['line: Report A'], ['line: Report B', LONG]])
chat('1.7 an answer cut in the first word, which an earlier one begins with', seen([['you: Go', 'Checking the build now.'], ['line: Build finished', 'Checking']], { 1: { status: 'interrupted' } }), [['you: Go', 'Checking the build now.']])
chat('1.8 a line whose number another line has in the record', [GO, ['line: build failed', 'debugging'], ['line: tests done', 'fixed']], [GO, ['line: tests done', 'fixed']])
chat('1.9 a thought and an answer after the last step the record has', [GO, ['line: Build finished', step('read log'), thought('all of it?'), 'passed']], [GO, ['line: Build finished', step('read log')]])
chat('1.9 a turn of its own that was cut at a step, of which the record has the answer', seen([GO, ['line: Build finished', 'I look.', cat({ status: 'inProgress' })]], { 1: cut }), [GO, ['line: Build finished', 'I look.']])

// ---- The read by Opus.
chat('O1.1 a turn of its own whose line has the number of the next', [['you: Test and deploy', 'On it.'], ['line: "npm test" completed', step('cat test.log'), 'All 214 tests pass.'], ['line: "deploy" completed', step('cat deploy.log'), 'The shop is live.']],
  [['you: Test and deploy', 'On it.'], ['line: "deploy" completed', step('cat deploy.log'), 'The shop is live.']])
chat('O1.1 two lines in the same words, the first of which the record lacks', [GO, [FIRED, 'No change yet.'], ['you: Write the notes', 'Written.'], [FIRED, 'It is live.']], [GO, ['you: Write the notes', 'Written.'], [FIRED, 'It is live.']])
const shop = [['you: Make the shop build', step('npm run build'), 'It builds.'], ['you: And the notes?', step('cat notes.md'), 'Written.']], half = ['you: Make the shop build', step('npm run build')]
chat('O1.2 a message that never reached the agent, after a second telling that was cut', [...shop, half, ['you: Now deploy it']], shop)
chat('O1.2 a turn of its own after a second telling that was cut', [...shop, half, ['line: The nightly check ended', 'All green.']], shop)
const thrice = [['you: yes', step('npm test')], ['you: continue', 'Done.'], ['you: continue', step('npm run build'), 'Done.']]
chat('O2.1 a message the record lacks, in a chat that stands there twice', [...thrice, ['you: yes', step('npm test')], ['you: continue', 'Done.'], ['you: continue', step('npm run build'), 'Done.']], [thrice[0]!, thrice[2]!])
chat('O2.2 a turn of its own with only a thought', [GO, [FIRED, thought('Nothing yet.')], ['you: Write the notes', 'Written.']], [GO, [FIRED, thought('Nothing yet.')], ['you: Write the notes', 'Written.']])
chat('O2.2 a thought at the very end', [GO, [FIRED, thought('Nothing yet.')]], [GO, [FIRED, thought('Nothing yet.')]])
chat('O2.3 one long answer in two turns of its own, and one after them', [GO, [FIRED, LONG], [FIRED, LONG], [FIRED, 'Both are green.']], [GO, [FIRED, LONG], [FIRED, 'Both are green.']])
chat('O2.4 a chat that stands there twice and ends unanswered, and a turn of its own', [['you: Build it', step('npm run build')], ['you: thanks'], ['you: Build it', step('npm run build')], ['you: thanks'], [FIRED, 'All green.']], [['you: Build it', step('npm run build')], ['you: thanks']])
chat('O2.5 three turns of its own with one short answer, of which the record has the last', [GO, ['line: lint', 'Done.'], ['line: test', 'Done.'], ['line: build', 'Done.']], [GO, ['line: build', 'Done.']])
chat('O2.6 two answers that ran into one, before a turn the record lacks', [GO, ['The tests pass.Now the build.'], ['line: Build finished', step('cat build.log')]], [GO, ['The tests pass.', 'Now the build.']], ['The tests pass. | Now the build.'])
chat('O2.7 an answer that also stands inside a longer one', [['you: Go', `First the tests. ${READY} Then the notes.`], ['line: Build finished', READY]], [['you: Go', `First the tests. ${READY} Then the notes.`]])
chat('O2.8 one message with one long answer three times, of which the record has two', [['you: check it', LONG], ['you: check it', LONG], ['you: check it', LONG]], [['you: check it', LONG], ['you: check it', LONG]])
chat('O3 a turn of its own that the record has the short start of', [GO, ['line: Build finished', 'OK.', 'I read the log.', 'It passed.']], [GO, ['line: Build finished', 'OK.']])
chat('O3 a turn of its own that the record has after a later message', [GO, ['line: Build finished', step('cat build.log'), 'Fine.'], ['you: Write the notes', 'Written.']], [GO, ['you: Write the notes', 'Written.'], ['line: Build finished', step('cat build.log'), 'Fine.']])
chat('O3 an answer that was cut to a word an earlier one begins with', seen([['you: Go', 'The build runs.'], ['you: And now?', 'The']], { 1: { status: 'interrupted' } }), [['you: Go', 'The build runs.'], ['you: And now?']])

// ---- What the agent went on with.
chat('what was typed in a terminal afterwards', [GO], [GO, ['you: And the notes?', step('cat notes.md'), 'Written.'], ['line: Build finished', 'It passed.']], ['you: And the notes? | $ cat notes.md | Written.', 'line: Build finished | It passed.'])
chat('one word more often than the desk has it', [['you: start', 'One.'], ['you: continue', 'Two.'], ['you: continue', 'Three.']], [['you: start', 'One.'], ['you: continue', 'Two.'], ['you: continue', 'Three.'], ['you: continue', 'Four.']], ['you: continue | Four.'])
chat('an answer the desk has only the start of', seen([['you: Go', 'The build']], { 0: { status: 'interrupted' } }), [['you: Go', 'The build failed. Do not ship.']], ['The build failed. Do not ship.'])
chat('an answer the desk has only the start of, and what came after it', [['you: Go', 'The build']], [['you: Go', 'The build failed. Do not ship.', step('cat build.log')], ['you: Why?', 'No space.']], ['The build failed. Do not ship. | $ cat build.log', 'you: Why? | No space.'])
chat('a message that never reached the agent, and what was typed elsewhere', [GO, ['you: Now deploy it']], [GO, ['you: And the notes?', 'Written.']], ['you: And the notes? | Written.'])
chat('what goes on under numbers the desk has for other turns', [GO, ['you: Only here', 'Yes.']], [GO, ['you: Elsewhere', step('cat notes.md'), 'No.']], ['you: Elsewhere | $ cat notes.md | No.'])
chat('a stop that the record tells in a line of its own', seen([['you: Go', 'Half']], { 0: { status: 'interrupted' } }), [['you: Go', 'Half'], ['line: Interrupted']])
chat('a stop that the record tells in a line of its own, and what came after it', seen([['you: Go', 'Half']], { 0: { status: 'interrupted' } }), [['you: Go', 'Half'], ['line: Interrupted'], ['you: Go on', 'Whole.']], ['you: Go on | Whole.'])

// ---- What the joins before this one were told by.
const LAST = ['you: And now?', 'Nothing.']
chat('a message only the desk has, with a line of its own, between two that both have', [GO, ['you: Only here', own('The agent stopped.')], LAST], [GO, LAST, ['you: More', 'Yes.']], ['you: More | Yes.'])
chat('a word added to a running turn that only the desk has', [['you: Go', 'Started.', 'you: and quickly', 'Yes.']], [GO])
chat('a word that never reached the agent and was said again in a terminal', [GO, ['you: go on'], LAST], [GO, LAST, ['you: go on', 'Five.']], ['Five.'])
chat('a card and a line of the desk’s own', [[...GO, card, own('Kept only on the desk')], [own('And this one')]], [GO, LAST], ['you: And now? | Nothing.'])
chat('words told with other quotes, dots and spacing', [GO, ['you: Look at “this”,\n    please…']], [GO, ['you: Look at "this", please...']])
chat('a question the record has no answer to', [['you: Go', step('npm test'), 'half an ans'], ['you: Lost', 'Kept too.']], [['you: Go']])
chat('the agent’s own summary, saved as if it had been typed', [GO, ['you: This session is being continued from a previous conversation that ran out of context.\n\nSummary:\n1. All', 'I go on.'], ['you: Only here'], LAST], [GO, [`line: ${COMPACTION_NOTICE}`, 'I go on.'], LAST])
chat('a standing order that never reached the agent, under the number of a question typed elsewhere', [GO, [order('Do the review')]], [GO, ['you: My question', 'My answer.']], ['you: My question | My answer.'])
chat('a standing order that did, and what it did for it', [GO, [order('Do the “review”…')]], [GO, ['you: Do the "review"...', 'Did it.']], ['Did it.'])
chat('a question the record has only up to a tag typed in it', [GO, ['you: Why does the log contain <system-reminder> before my request?', 'Hooks.']], [GO, ['you: Why does the log contain', 'Hooks.']])
chat('a file, beside the words or as a link', [GO, [message([{ type: 'mention', name: 'a.ts', path: '/w/a.ts' }, text('explain')])]], [GO, [message([text('[@a.ts](file:///w/a.ts)'), text('explain')])]])
chat('what the desk sent around the words', [GO, [message([deskContextContent(wrapContext('Git', 'On main.')), { ...text('Continue'), deskContext: { prefixLength: 0 } }])]], [GO, [message([text('Continue')], { context: [{ label: 'Git', text: 'On main.' }] })]])
chat('a picture the desk has a name for', [GO, [message([image('CAT', { name: 'Pasted image' })])]], [GO, [picture('CAT')]])
chat('an unanswered picture that the agent keeps smaller, which is told once more', [GO, [picture('CAT')]], [GO, [picture('SMALL')]], ['you: [SMALL]'])
chat('a command told in the words it stands for, and a report after it', [['you: /review', LONG]], [['you: Review the change on this branch.', LONG, 'And a report.']], ['And a report.'])

// ---- A turn that failed keeps its failure, and with it its Try again, whatever the record says in its place.
const NO_NET = 'The agent could not reach its service. Check the connection.', CERT = 'API Error: unable to verify the first certificate'
const failed = { status: 'failed', error: { message: NO_NET, code: 'network' } } as unknown as Partial<Turn>
const ship = ['you: Ship it']
chat('a turn that gave up without a connection, whose sentence the record has as the answer', seen([GO, ship], { 1: failed }), [GO, [...ship, NO_NET]])
chat('the same, and the chat went on in a terminal meanwhile', seen([GO, ship], { 1: failed }), [GO, [...ship, NO_NET], ['you: And now?', 'Shipped.']], ['you: And now? | Shipped.'])
chat('the same with a picture in the ask', seen([GO, [picture('CAT', 'Ship it')]], { 1: failed }), [GO, [picture('CAT', 'Ship it'), NO_NET]])
chat('the same with nothing in the record but the ask', seen([GO, ship], { 1: failed }), [GO, ship, ['you: And now?', 'Shipped.']], ['you: And now? | Shipped.'])
chat('a failure over a certificate, which the record tells in other words and so once more', seen([GO, ship], { 1: failed }), [GO, [...ship, CERT]], [CERT])
const asItCame = { status: 'failed', error: { message: `Internal error: ${CERT}`, code: 'other' } } as unknown as Partial<Turn>
chat('the same where the failure says it in the agent’s own words', seen([GO, ship], { 1: asItCame }), [GO, [...ship, CERT]])
chat('the same where the desk has those words as the answer too', seen([GO, [...ship, CERT]], { 1: asItCame }), [GO, [...ship, CERT], ['you: And now?', 'Shipped.']], ['you: And now? | Shipped.'])
chat('the same failure twice, and an answer after it', seen([ship, ship], { 0: failed, 1: failed }), [[...ship, NO_NET], [...ship, NO_NET], [...ship, 'Shipped.']], ['you: Ship it | Shipped.'])

// ---- Turns that an earlier version left so, and that a fold with themselves would put right.
chat('a failure that also stands in a row of its own', seen([GO, [...ship, as({ id: itemId('gave-up'), type: 'error', message: NO_NET })]], { 1: failed }), [GO, ship])
chat('a line of the desk’s own under the number of the message', seen([GO, [own('The model was changed.'), ...ship]]).map((turn, i) => i ? { ...turn, items: turn.items.map(item => ({ ...item, id: itemId('turn-2-user') })) } : turn), [GO, ship])
chat('nothing in common', [['you: mine', 'Yours.']], [['you: theirs', 'Ours.']], [], { differs: true })

const RUNTIME = new FakeRuntime().info.id
/**
 * How a chat is opened. `file` is a read from an agent that names the file behind a chat, as the Claude Code bridge does:
 * one that changed is read again. `open` resumes it so, reads it twice more with the file unchanged, and goes on with it.
 * `cut` quits right after the first opening, and the record has lost what was added by the second. `old` was saved by a
 * version that kept neither the dates nor the folder with it.
 */
const ROUTES = ['resume', 'read', 'file', 'open', 'cut', 'old'] as const
const hasFile = (route: string): boolean => route === 'file' || route === 'open'
/** The record without what was added from it. */
const cutShort = (one: Case): Turn[] => {
  let left = one.behind.flatMap(turn => turn.split(' | ')).length
  const turns = one.record.map(turn => ({ ...turn, items: [...turn.items] }))
  for (const turn of turns.toReversed()) while (left > 0 && turn.items.length) { const row = turn.items.pop()!; if (row.type !== 'notice' || row.text !== 'Interrupted') left-- }
  return turns.filter(turn => turn.items.length)
}
interface Opening { readonly shown?: readonly Turn[]; readonly error?: string; saved: readonly Turn[]; savedAt: number; updatedAt: number }
const found = new Map<string, { readonly before: Omit<Opening, 'shown' | 'error'>; readonly openings: Opening[] }>()
const dirs: string[] = []
let launches = 0

const idOf = (one: Case): Session['id'] => sessionId(`chat-${cases.indexOf(one)}`)
const saved = (dir: string, one: Case): Omit<Opening, 'shown' | 'error'> => {
  const store = new TranscriptDatabase(join(dir, 'sessions.sqlite')), db = new DatabaseSync(join(dir, 'sessions.sqlite'), { readOnly: true })
  try {
    const row = db.prepare('SELECT saved_at,updated_at FROM sessions WHERE id=?').get(idOf(one)) as { saved_at: number; updated_at: number }
    return { saved: store.read(RUNTIME, idOf(one))!.turns, savedAt: row.saved_at, updatedAt: row.updated_at }
  } finally { store.close(); db.close() }
}

before(async () => {
  for (const route of ROUTES) {
    const dir = await mkdtemp(join(tmpdir(), 'hd-append-'))
    dirs.push(dir)
    const launch = async () => {
      const runtime = new FakeRuntime({ capabilities: { completeReplay: true, ...(hasFile(route) ? { sourceTranscript: true } : {}) } }), host = new Host({ logger: silent, state: new StateStore(join(dir, 'state.json')), builtinAgents: dir, catalogRefreshMs: 0, idleStopMs: 0 })
      if (hasFile(route)) {
        const path = join(dir, 'record.jsonl')
        await writeFile(path, `${launches++}`.repeat(launches))
        Object.assign(runtime, { sourceOf: async () => { const { mtimeMs, size } = await stat(path); return { path, mtimeMs, size } } })
      }
      host.register(runtime); await host.start()
      // As the adapter tells a chat it loads: whole, and dated by the moment of the loading.
      const recordOf = (id: Session['id'], cut = false): Session => ({ ...new FakeSession(runtime, id, { cwd: dir, model: 'fake-1' }, {}).snapshot(), createdAt: Date.now(), updatedAt: Date.now(), itemsLoaded: true,
        turns: structuredClone(cut ? cutShort(cases.find(one => idOf(one) === id)!) : cases.find(one => idOf(one) === id)!.record) })
      return { host, runtime, recordOf }
    }
    const first = await launch()
    for (const one of cases) first.runtime.emit({ type: 'session/started', session: { ...first.recordOf(idOf(one)), createdAt: 10, updatedAt: 100, turns: structuredClone(one.desk) } })
    await first.host.dispose()
    if (route === 'old') {
      const db = new DatabaseSync(join(dir, 'sessions.sqlite'))
      for (const { id, payload } of db.prepare('SELECT id,payload FROM bodies').all() as { id: string; payload: string }[]) {
        const { createdAt: _made, updatedAt: _changed, cwd: _folder, ...facts } = JSON.parse(payload) as Record<string, unknown>
        db.prepare('UPDATE bodies SET payload=? WHERE id=?').run(JSON.stringify(facts), id)
      }
      db.close()
    }
    for (const one of cases) found.set(`${route} ${one.name}`, { before: saved(dir, one), openings: [] })
    for (const opening of [1, 2]) {
      const { host, runtime, recordOf } = await launch()
      const cut = route === 'cut' && opening === 2, resumes = route === 'resume' || route === 'open' || route === 'cut'
      const announce = (id: Session['id']): void => runtime.emit({ type: 'session/started', session: recordOf(id, cut) })
      runtime.resumeSession = async id => {
        const live = new FakeSession(runtime, id, { cwd: dir, model: 'fake-1' }, {})
        runtime.sessions.set(id, live); announce(id)
        return live
      }
      const asked = new Set<Session['id']>()
      runtime.readSession = async id => { asked.add(id); if (!resumes && opening === 2) announce(id); return recordOf(id, cut) }
      const results: Pick<Opening, 'shown' | 'error'>[] = []
      for (const one of cases) {
        const chat = { runtime: RUNTIME, sessionId: idOf(one) }
        try {
          let shown = await host.call(resumes ? 'session/resume' : 'session/read', { ...chat, ...(resumes ? { reading: true } : {}) }) as Session
          if (route === 'open') {
            for (const _again of [1, 2]) shown = await host.call('session/read', chat) as Session
            const said: Turn = { id: turnId(`live-${opening}`), status: 'completed', items: [{ id: itemId(`live-${opening}-user`), type: 'userMessage', content: [{ type: 'text', text: `Said in between, ${opening}.` }] }] }
            runtime.emit({ type: 'turn/started', sessionId: idOf(one), turn: { ...said, status: 'inProgress' } })
            runtime.emit({ type: 'turn/completed', sessionId: idOf(one), turn: said })
          }
          results.push({ shown: shown.turns })
        }
        catch (error) { results.push({ error: String(error) }) }
      }
      await host.dispose()
      assert.equal(asked.size, cases.length, 'the agent was asked for every record')
      cases.forEach((one, i) => found.get(`${route} ${one.name}`)!.openings.push({ ...results[i], ...saved(dir, one) }))
    }
  }
})
after(async () => { for (const dir of dirs) await rm(dir, { recursive: true, force: true }) })

for (const one of cases) for (const route of ROUTES) test(`${one.name} (${route})`, () => {
  const { before, openings } = found.get(`${route} ${one.name}`)!, live = (turn: Turn): boolean => String(turn.id).startsWith('live-')
  assert.deepEqual(reads(before.saved), reads(one.desk), 'the desk has it')
  // The chat says that the two differ in a line of its own, under the last turn.
  const held = one.differs ? before.saved.map((turn, i) => i === before.saved.length - 1 ? { ...turn, items: [...turn.items, 'said'] } : turn) : before.saved
  const plain = (turns: readonly Turn[]) => turns.map(turn => ({ ...turn, items: turn.items.map(item => one.differs && item.type === 'notice' && `line: ${item.text}` === DIFFERS ? 'said' : item) }))
  for (const [i, { shown: whole, error, saved: all }] of openings.entries()) {
    const name = `the ${['first', 'second'][i]} opening`
    assert.equal(error, undefined, name)
    const shown = whole!.filter(turn => !live(turn)), saved = all.filter(turn => !live(turn))
    if (route === 'open') assert.deepEqual(all.filter(live).map(turn => String(turn.id)), ['live-1', 'live-2'].slice(0, i + 1), 'what was said since is saved')
    assert.deepEqual(plain(shown!.slice(0, held.length)), held, `${name} changes nothing of the desk's copy`)
    assert.deepEqual(reads(shown!.slice(held.length)), one.behind, `${name}: what stands behind it`)
    assert.deepEqual(saved, shown, `${name} saves what it shows`)
    // A step of the desk's can stand there twice under one number, as an earlier version left it. What is added has numbers of its own.
    const numbers = (turns: readonly Turn[]) => turns.flatMap(turn => [String(turn.id), ...turn.items.map(item => String(item.id))]), added = numbers(shown!.slice(held.length))
    assert.equal(new Set([...added, ...numbers(before.saved)]).size, added.length + new Set(numbers(before.saved)).size, 'what is added has numbers of its own')
  }
  assert.deepEqual(openings[1]!.saved.filter(turn => !live(turn)), openings[0]!.saved.filter(turn => !live(turn)), 'opening it again adds nothing')
})

for (const route of ROUTES.filter(one => one !== 'open')) {
  if (route !== 'old') test(`a chat that got nothing more is no younger (${route})`, () => {
    const moved = cases.filter(one => !one.behind.length && found.get(`${route} ${one.name}`)!.openings.some(opening => opening.updatedAt !== 100)).map(one => one.name)
    assert.deepEqual(moved, [])
  })
  test(`the saved copy of a chat that got nothing more is no newer (${route})`, () => {
    const written = cases.filter(one => { const { before, openings } = found.get(`${route} ${one.name}`)!; return openings[1]!.savedAt !== openings[0]!.savedAt || (!one.behind.length && !one.differs && openings[0]!.savedAt !== before.savedAt) }).map(one => one.name)
    assert.deepEqual(written, [])
  })
}
