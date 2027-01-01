import { act, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { approvalId, sessionId, sessionKey, type AgentItemType, type Session, type Turn } from '@harnessdesk/protocol'

import { PaneProvider, StoreProvider, useSnapshot } from '../state/context'
import { AppStore, emptySnapshot, type AppSnapshot } from '../state/store'
import { findRanges, textsOf } from '../lib/transcript-find'
import { useTurnFacts } from '../lib/turn-facts'
import { countInTurn, forgetTurnWords, turnTexts, type TurnFacts } from '../lib/turn-words'
import type { ConversationHistoryHandle } from '../lib/use-conversation-history'
import { TranscriptTurns } from './TranscriptTurns'
import { CWD, ITEM_CASES, RETRIES, STOPPED, TURN_CASES, answered, asked, itemOf, turnOf } from './turn-words.cases'

/**
 * What a find counts in a turn out of sight is what the turn shows when it is
 * drawn. A turn of every kind and of every ending is drawn here, once with
 * every fold open and once for each word it has.
 */
const unfold = vi.hoisted(() => ({ all: false }))
vi.mock('../lib/item-scope', async original => {
  const own = await original<typeof import('../lib/item-scope')>()
  const useFindHolds: typeof own.useFindHolds = (words, of) => { const holds = own.useFindHolds(words, of); return unfold.all || holds }
  const useFindReveal: typeof own.useFindReveal = (items, scope) => { const holds = own.useFindReveal(items, scope); return unfold.all || holds }
  return { ...own, useFindHolds, useFindReveal }
})
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  unfold.all = false
  answers = {}
  forgetTurnWords()
})

const KEY = sessionKey('codex', sessionId('s-1'))
/** What the host and git answer; nothing, unless a test says. */
let answers: Readonly<Record<string, unknown>> = {}
const chatOf = (turns: readonly Turn[], more: Partial<AppSnapshot> = {}) => {
  const session = { id: sessionId('s-1'), runtime: 'codex', cwd: CWD, status: { type: 'idle' }, createdAt: 1, updatedAt: 2, itemsLoaded: true, turns } as unknown as Session
  const snapshot = {
    ...emptySnapshot(), status: 'open', home: '/work', workspace: { path: CWD, name: 'storefront', lastOpenedAt: 1 },
    runtimes: [{ id: 'codex', name: 'Codex', presentation: { name: 'Assistant' }, capabilities: { account: true, metered: true } }] as unknown as AppSnapshot['runtimes'],
    sessions: new Map([[KEY, session]]), activeSessionKey: KEY, ...more,
  } as unknown as AppSnapshot
  const store = {
    subscribe: () => () => {}, getSnapshot: () => snapshot, notice: vi.fn(),
    transport: { request: async (method: string) => { if (method in answers) return answers[method]; if (method === 'session/turnCommit') return { sha: null }; throw new Error('not here') } },
  } as unknown as AppStore
  return { store, session }
}

let facts: TurnFacts
const Chat = ({ session, query }: { session: Session; query: string }) => {
  const scroll = useRef<HTMLDivElement>(null), pinned = useRef(true), follow = useRef(() => {}), history = useRef<ConversationHistoryHandle>(null)
  facts = useTurnFacts(useSnapshot(), session, false)!
  return <div ref={scroll}><TranscriptTurns ref={history} session={session} sessionKey={KEY} facts={facts} query={query} streamingTurn={undefined} docked={false} scroll={scroll} pinned={pinned} follow={follow} busy={false} /></div>
}
const draw = async (turns: readonly Turn[], query = '', more: Partial<AppSnapshot> = {}): Promise<void> => {
  const { store, session } = chatOf(turns, more)
  await act(async () => root.render(
    <StoreProvider store={store}><PaneProvider scope={{ paneId: 'p1', view: { kind: 'conversation', session: KEY as never }, sessionKey: KEY as never }}>
      <Chat session={session} query={query} />
    </PaneProvider></StoreProvider>,
  ))
  // What a sub-agent was asked, and a provider's own words, open at a press or at a match in them.
  if (unfold.all) await act(async () => { for (const fold of container.querySelectorAll<HTMLElement>(':is([data-slot="agent-flow-child"], [data-slot="alert"]) [aria-expanded="false"]')) fold.click() })
}
const frame = (turn: Turn) => container.querySelector(`[data-conversation-segment][data-turn="${turn.id}"]`)!

/** Without the space around it, which markup puts between its blocks. */
const tidy = (texts: readonly string[]) => texts.map(text => text.trim()).filter(Boolean).sort()

/** Every text the drawn turn has with its folds open is one the find reads, and the other way round. */
const sameTexts = async (turns: readonly Turn[], turn = turns[0]!, more: Partial<AppSnapshot> = {}): Promise<void> => {
  unfold.all = true
  await draw(turns, '', more)
  const { outside, work } = turnTexts(turn, facts)
  expect(tidy([...outside, ...work])).toEqual(tidy(textsOf(frame(turn))))
}

const items = Object.entries(ITEM_CASES).flatMap(([kind, cases]) => Object.entries(cases).map(([name, of]) => [`${kind}, ${name}`, kind as AgentItemType, of as object] as const))
it.each(items)('%s: the find reads what is drawn', async (_name, kind, of) => {
  await sameTexts([turnOf('one', [asked(), itemOf(kind, of), answered()])])
})

it.each([...Object.entries(TURN_CASES), ['stopped by the person', STOPPED] as const])('a turn that ends %s: the find reads what is drawn', async (name, ending) => {
  const steps = [itemOf('command', ITEM_CASES.command.completed!), itemOf('command', ITEM_CASES.command.exit!), itemOf('toolCall', ITEM_CASES.toolCall.declined!)]
  const items = name === 'silent' ? [asked()] : [asked(), ...steps, answered(), ...(name === 'wentOn' ? [itemOf('carryOn', ITEM_CASES.carryOn.left!)] : [])]
  const before = turnOf('before', [asked(), answered()], name === 'failedAgain' ? ending : undefined)
  const turn = turnOf('one', items, ending), after = turnOf('after', [asked(), answered()])
  await sameTexts([before, turn], turn)
  await sameTexts([before, turn, after], turn)
  // Somebody signed in since: the way on is another.
  if (ending.error?.code === 'auth') await sameTexts([before, turn], turn, { signedInSince: new Set(['codex']) as never })
})

it.each(Object.entries(RETRIES))('a turn whose agent tries again, %s: the find reads what is drawn', async (_name, retry) => {
  const turn = turnOf('one', [asked(), itemOf('command', ITEM_CASES.command.completed!)], { status: 'inProgress', startedAt: Date.now(), completedAt: null, durationMs: null })
  await sameTexts([turn], turn, { retries: new Map([[KEY, retry]]) })
  expect(turnTexts(turn, facts).outside.join()).toContain('Trying again')
})

it('a turn that waits for the person: the find reads what is drawn', async () => {
  const turn = turnOf('one', [asked(), itemOf('command', ITEM_CASES.command.completed!)], { status: 'inProgress', startedAt: Date.now(), completedAt: null, durationMs: null })
  await sameTexts([turn], turn, { approvals: [{ key: KEY, approval: { id: approvalId('a'), sessionId: sessionId('s-1'), turnId: turn.id, type: 'permission', summary: 'May I?', options: [], requestedAt: 1 } }] as never })
  expect(turnTexts(turn, facts).outside).toContain('Work paused')
})

it('reads what is said under a commit as it is drawn, once git has told of it, and not what is only on hover', async () => {
  const sha = 'a'.repeat(40), next = 'b'.repeat(40)
  const change = (path: string) => itemOf('fileChange', { status: 'completed', changes: [{ path, kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-a\n+b' }] })
  const file = (path: string, more: object = {}) => ({ path, status: 'modified', added: 4, removed: 2, ...more })
  const status = { root: CWD, branch: 'main', files: [{ path: 'src/made.ts', status: 'modified' }] }
  const drawn = async (): Promise<string> => {
    const turn = turnOf('one', [asked(), itemOf('command', { ...ITEM_CASES.command.completed!, command: 'touch src/made.ts' }), change('src/a.ts'), change('src/b.ts'), answered()])
    await sameTexts([turn])
    return turnTexts(turn, facts).outside.slice(-24).join('\n')
  }
  const title = (words: string) => [...container.querySelectorAll('[title]')].some(one => one.getAttribute('title')!.includes(words))
  answers = { 'git/status': status }
  // Which files a command changed too is in Undo's own words, on hover: nothing to find.
  const open = await drawn()
  expect(title('A shell command also changed made.ts')).toBe(true)
  for (const gone of ['shell command', 'made.ts']) expect(open).not.toContain(gone)
  answers = { 'git/status': status, 'session/turnCommit': { sha, commits: [sha], uncommitted: ['src/b.ts'], before: ['src/a.ts'] },
    'git/commit': { files: [file('src/a.ts'), file('notes/other.md', { status: 'added' }), file('src/moved.ts', { status: 'renamed', oldPath: 'src/old.ts' }), file('logo.png', { added: null, removed: null })] } }
  const committed = await drawn()
  for (const words of ['Committed aaaaaaa', 'Not in the commit: b.ts', 'In the commit, changed before this turn: a.ts']) expect(committed).toContain(words)
  expect(title('The desk cannot tell whether this turn changed it.')).toBe(true)
  for (const gone of ['The desk cannot tell', 'edits that are not committed', 'not among the edits']) expect(committed).not.toContain(gone)
  answers = { ...answers, 'session/turnCommit': { sha: next, commits: [sha, next] } }
  const quiet = await drawn()
  expect(quiet).toContain('Committed in 2 commits')
  for (const gone of ['Not in the commit', 'changed before this turn']) expect(quiet).not.toContain(gone)
  answers = { 'git/status': status, 'session/turnCommit': { sha: null, reverted: true } }
  expect((await drawn()).split('\n')).toEqual(expect.arrayContaining(['put back', 'Redo']))
})

it('reads the card of a chat whose folder is gone as it is drawn: its line, and no Undo or Review', async () => {
  const change = (path: string) => itemOf('fileChange', { status: 'completed', changes: [{ path, kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-a\n+b' }] })
  const files = ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts', 'src/e.ts', 'src/f.ts']
  const words = async (more: Partial<AppSnapshot>) => {
    const turn = turnOf('one', [asked(), ...files.map(change), answered()])
    await sameTexts([turn], turn, more)
    return turnTexts(turn, facts).outside
  }
  const line = 'Undo and Review need this chat’s folder, which is gone.'
  const there = await words({})
  expect(there).toEqual(expect.arrayContaining(['Undo', 'Review']))
  expect(there).not.toContain(line)
  const gone = await words({ foldersGone: new Map([[CWD, 'The folder is gone.']]) })
  expect(gone).toContain(line)
  for (const button of ['Undo', 'Review']) expect(gone).not.toContain(button)
})

it('has a turn that is out of sight counted again when its chat’s folder goes', async () => {
  const turn = turnOf('one', [asked(), answered()])
  const { store, session } = chatOf([turn])
  let desk = store.getSnapshot()
  const listeners = new Set<() => void>()
  Object.assign(store, { subscribe: (heard: () => void) => { listeners.add(heard); return () => listeners.delete(heard) }, getSnapshot: () => desk })
  const change = async (more: object) => act(async () => { desk = { ...desk, ...more } as AppSnapshot; for (const heard of listeners) heard() })
  await act(async () => root.render(
    <StoreProvider store={store}><PaneProvider scope={{ paneId: 'p1', view: { kind: 'conversation', session: KEY as never }, sessionKey: KEY as never }}>
      <Chat session={session} query="" />
    </PaneProvider></StoreProvider>,
  ))
  const before = facts
  await change({ usage: null })
  expect(facts).toBe(before)
  await change({ foldersGone: new Map([[CWD, 'The folder is gone.']]) })
  expect(facts).not.toBe(before)
})

it('reads the minutes without a connection where the head shows them, not where they are on hover', async () => {
  const at = Date.UTC(2026, 11, 30, 12), minute = 60_000
  const turn = turnOf('one', [asked(), itemOf('command', ITEM_CASES.command.completed!), answered()], {
    status: 'completed', startedAt: at, completedAt: at + 6 * minute, durationMs: 6 * minute, connectionGaps: [{ wentAt: at + minute, backAt: at + 5 * minute }],
  })
  await sameTexts([turn])
  const { outside } = turnTexts(turn, facts)
  expect(outside.join('\n').match(/4m 0s without a connection/g)).toHaveLength(1)
  expect(outside.join('\n')).not.toContain('6m')
})

it('reads the lines that stand for several steps, the plan, the files and the notes as they are drawn', async () => {
  const command = ITEM_CASES.command, call = ITEM_CASES.toolCall, note = ITEM_CASES.notice.folded!
  const page = (tool: string, args: object, text: string) => itemOf('toolCall', { tool, source: { kind: 'mcp', server: 'harnessdesk' }, status: 'completed', args, result: [{ type: 'text', text }] })
  await sameTexts([turnOf('one', [
    asked(), itemOf('command', command.read!), itemOf('command', command.search!), itemOf('toolCall', call.edit!), itemOf('assistantMessage', { text: 'Now the page.', phase: 'commentary' }),
    page('browser_open', { url: 'http://localhost:5173' }, 'Cart — http://localhost:5173/cart'), page('browser_click', { target: 'Pay' }, 'Paid — http://localhost:5173/cart'),
    itemOf('subagent', ITEM_CASES.subagent.completed!), itemOf('subagent', ITEM_CASES.subagent.wait!), answered(), itemOf('notice', note), itemOf('notice', { ...note, text: 'Checked the tree at two' }),
  ], { status: 'completed', plan: [{ step: 'Feed the giraffe', status: 'completed', priority: 'high' }, { step: 'Close the gate', status: 'pending' }] })])

  const change = (path: string, type = 'update') => itemOf('fileChange', { status: 'completed', changes: [{ path, kind: { type }, diff: '@@ -1 +1 @@\n-a\n+b' }] })
  await sameTexts([turnOf('one', [asked(), ...['src/a.ts', 'src/b.ts', '/elsewhere/c.ts', 'd.ts', 'e.ts'].map(path => change(path)), answered()])])
  await sameTexts([turnOf('one', [asked(), change('src/a.ts'), answered()], { status: 'completed', diff: 'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-a\n+b\n' })])
})

it('counts each word as often as the turn shows it when the find looks for it', async () => {
  const turn = turnOf('one', [
    asked(), itemOf('command', ITEM_CASES.command.read!), itemOf('command', ITEM_CASES.command.exit!), itemOf('toolCall', ITEM_CASES.toolCall.error!), itemOf('toolCall', ITEM_CASES.toolCall.completed!),
    itemOf('fileChange', ITEM_CASES.fileChange.completed!), itemOf('notice', ITEM_CASES.notice.longWarning!), answered('The cart **total** is `right`.'),
  ], { status: 'failed', error: { message: 'The upstream zebra gateway refused.', code: 'unknown' } })
  const quiet = turnOf('two', [asked(), itemOf('command', ITEM_CASES.command.completed!), itemOf('command', ITEM_CASES.command.read!), answered()])
  await draw([turn, quiet])
  // Folded, the head has the count of the steps. Open, it has not: both are looked for.
  const words = new Set([turn, quiet].flatMap(one => { const texts = turnTexts(one, facts); return [...texts.outside, ...texts.work, ...texts.receipt] })
    .flatMap(text => text.toLowerCase().match(/[\w./-]{2,}/g) ?? []))
  for (const query of [...words, 'const total = sum(', 'exit code 1', 'worked for', 'src', CWD, 'file_path', 'okapi"', 'nowhere at all']) {
    await draw([turn, quiet], query)
    for (const one of [turn, quiet]) expect([query, one.id, countInTurn(one, query, facts)]).toEqual([query, one.id, findRanges(frame(one), query).length])
  }
})
