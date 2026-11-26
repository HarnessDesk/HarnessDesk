import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  BROWSER_ALLOW_ALWAYS,
  BROWSER_ALLOW_CONVERSATION,
  BROWSER_ALLOW_TURN,
  BROWSER_CANCELLED,
  BROWSER_REFUSE,
  BROWSER_RETURNED,
} from '@harnessdesk/protocol'

import {
  BrowserAccessGate,
  BrowserRefusal,
  browserQuestionWords,
  type BrowserCaller,
  type BrowserQuestion,
} from '../src/browser-access.js'
import { tempDir } from './scratch.js'

/**
 * The site gate an agent's browser tools pass through: asked once per site,
 * an answer that lasts as long as the person said, refusals an agent can read,
 * the local default, the separate asks for downloads, uploads and developer
 * access, the browser handed to the person, and what the end of a turn takes
 * back. Fake asker only: no agent, no network.
 */

interface Asked {
  readonly caller: BrowserCaller
  readonly question: BrowserQuestion
  readonly signal: AbortSignal
  readonly waitMs: number
  answer(option: string | null): void
}

const rig = (options: { readonly ceilingMs?: number; readonly now?: () => number } = {}) => {
  const dir = tempDir('hd-browser-access-')
  const path = join(dir, 'browser-sites.json')
  const asked: Asked[] = []
  const waiting: Array<() => void> = []
  const gate = new BrowserAccessGate({
    path,
    ...(options.ceilingMs !== undefined ? { callCeilingMs: () => options.ceilingMs } : {}),
    ...(options.now ? { now: options.now } : {}),
    ask: (caller, question, signal, waitMs) =>
      new Promise<string | null>((resolve) => {
        signal.addEventListener('abort', () => resolve(null), { once: true })
        asked.push({ caller, question, signal, waitMs, answer: resolve })
        for (const wake of waiting.splice(0)) wake()
      }),
  })
  /** The next question the person is asked, or the `count`th. */
  let taken = 0
  const next = async (count?: number): Promise<Asked> => {
    const index = count ?? taken + 1
    taken = index
    while (asked.length < index) await new Promise<void>((resolve) => waiting.push(resolve))
    return asked[index - 1]!
  }
  return { gate, path, asked, next }
}

const jane: BrowserCaller = { runtime: 'fake', sessionId: 'jane-1' }
const other: BrowserCaller = { runtime: 'fake', sessionId: 'jane-2' }

const refusal = (pattern: RegExp) => (error: unknown) => error instanceof BrowserRefusal && pattern.test(error.message)

test('the first call on a site asks once; parallel calls share the question', async () => {
  const { gate, asked, next } = rig()
  const first = gate.admit(jane, 'site', 'https://example.com/a')
  const second = gate.admit(jane, 'site', 'https://example.com/b')
  const question = await next()
  assert.deepEqual(question.question, { kind: 'site', site: { key: 'example.com', label: 'example.com', local: false } })
  assert.equal(question.waitMs, 10 * 60_000)
  question.answer(BROWSER_ALLOW_TURN)
  await Promise.all([first, second])
  assert.equal(asked.length, 1)
  // Allowed for the turn: no second question.
  await gate.admit(jane, 'site', 'http://example.com/c')
  assert.equal(asked.length, 1)
})

test('local sites and files go through without asking, until the person turns that off', async () => {
  const { gate, asked, next } = rig()
  for (const address of ['http://localhost:5173/', 'http://127.0.0.1:3000/', 'http://[::1]:8080/', 'http://shop.localhost/', 'https://acme.test/', 'file:///tmp/a.html']) {
    await gate.admit(jane, 'site', address)
    await gate.admit(jane, 'devtools', address)
  }
  assert.equal(asked.length, 0)
  assert.equal((await gate.view()).allowLocal, true)
  await gate.change({ allowLocal: false })
  const pending = gate.admit(jane, 'site', 'http://localhost:5173/')
  ;(await next()).answer(BROWSER_ALLOW_TURN)
  await pending
  assert.equal(asked.length, 1)
})

test('pages that reach no site are never asked about', async () => {
  const { gate, asked } = rig()
  await gate.admit(jane, 'site', 'about:blank')
  await gate.admit(jane, 'site', 'data:text/html,hi')
  assert.equal(asked.length, 0)
})

test('allow once lasts the turn; allow in this conversation outlives it; neither reaches another conversation', async () => {
  const { gate, asked, next } = rig()
  let pending = gate.admit(jane, 'site', 'https://example.com/')
  ;(await next()).answer(BROWSER_ALLOW_TURN)
  await pending
  gate.endTurn(jane)
  pending = gate.admit(jane, 'site', 'https://example.com/')
  ;(await next(2)).answer(BROWSER_ALLOW_CONVERSATION)
  await pending
  gate.endTurn(jane)
  await gate.admit(jane, 'site', 'https://example.com/')
  assert.equal(asked.length, 2)
  pending = gate.admit(other, 'site', 'https://example.com/')
  const third = await next(3)
  assert.deepEqual(third.caller, other)
  third.answer(BROWSER_REFUSE)
  await assert.rejects(pending, refusal(/^The person did not allow example\.com\. If the task needs it, ask them in chat/))
  // A conversation that closes keeps nothing.
  gate.endConversation(jane)
  pending = gate.admit(jane, 'site', 'https://example.com/')
  ;(await next(4)).answer(BROWSER_ALLOW_TURN)
  await pending
})

test('always allow is kept on disk, listed, and removable', async () => {
  const { gate, path, asked, next } = rig()
  const pending = gate.admit(jane, 'site', 'https://example.com:8443/x')
  ;(await next()).answer(BROWSER_ALLOW_ALWAYS)
  await pending
  const view = await gate.view()
  assert.deepEqual(view.rules.map(({ site, kind, decision }) => ({ site, kind, decision })), [{ site: 'example.com:8443', kind: 'site', decision: 'allow' }])
  const stored = JSON.parse(await readFile(path, 'utf8'))
  assert.equal(stored.rules[0].site, 'example.com:8443')
  // Another conversation, another day: still allowed.
  gate.endConversation(jane)
  await gate.admit(other, 'site', 'https://example.com:8443/')
  assert.equal(asked.length, 1)
  await gate.change({ remove: { site: 'example.com:8443', kind: 'site' } })
  assert.deepEqual((await gate.view()).rules, [])
  const again = gate.admit(other, 'site', 'https://example.com:8443/')
  ;(await next(2)).answer(BROWSER_REFUSE)
  await assert.rejects(again, BrowserRefusal)
})

test("don't allow refuses for the rest of the turn without asking again, then lapses", async () => {
  const { gate, asked, next } = rig()
  const pending = gate.admit(jane, 'site', 'https://example.com/')
  ;(await next()).answer(BROWSER_REFUSE)
  await assert.rejects(pending, refusal(/did not allow example\.com/))
  await assert.rejects(gate.admit(jane, 'site', 'https://example.com/other'), refusal(/did not allow example\.com/))
  assert.equal(asked.length, 1)
  gate.endTurn(jane)
  const after = gate.admit(jane, 'site', 'https://example.com/')
  ;(await next(2)).answer(BROWSER_ALLOW_TURN)
  await after
})

test('a blocked site is refused outright, for every kind, even when local', async () => {
  const { gate, asked } = rig()
  await gate.change({ add: { site: 'example.com', kind: 'site', decision: 'block' } })
  await gate.change({ add: { site: 'localhost:5173', kind: 'site', decision: 'block' } })
  await assert.rejects(gate.admit(jane, 'site', 'https://example.com/'), refusal(/^The person does not allow example\.com\./))
  await assert.rejects(gate.admit(jane, 'upload', 'https://example.com/'), refusal(/does not allow file uploads to example\.com/))
  await assert.rejects(gate.admit(jane, 'site', 'http://localhost:5173/'), refusal(/does not allow localhost:5173/))
  assert.equal(asked.length, 0)
  await assert.rejects(gate.change({ add: { site: 'about:blank', kind: 'site', decision: 'allow' } }), /is not a site/)
})

test('downloads, uploads and developer access are asked apart from using the site', async () => {
  const { gate, asked, next } = rig()
  let pending = gate.admit(jane, 'site', 'https://example.com/')
  ;(await next()).answer(BROWSER_ALLOW_CONVERSATION)
  await pending
  for (const [kind, words] of [['upload', /file uploads to example\.com/], ['devtools', /full developer access on example\.com/]] as const) {
    pending = gate.admit(jane, kind, 'https://example.com/')
    const question = await next(asked.length + 1)
    assert.equal(question.question.kind, kind)
    question.answer(BROWSER_REFUSE)
    await assert.rejects(pending, refusal(words))
  }
  // Developer access granted covers using the site; using it never covers developer access.
  pending = gate.admit(other, 'devtools', 'https://acme.dev/')
  ;(await next(asked.length + 1)).answer(BROWSER_ALLOW_CONVERSATION)
  await pending
  const before = asked.length
  await gate.admit(other, 'site', 'https://acme.dev/')
  assert.equal(asked.length, before)
})

test('a download is asked about only right after the agent acted, and only for its conversation', async () => {
  let now = 1_000_000
  const { gate, next } = rig({ now: () => now })
  assert.equal(gate.download(jane, 'https://example.com/file.zip'), null)
  await gate.change({ add: { site: 'example.com', kind: 'site', decision: 'allow' } })
  await gate.admit(jane, 'site', 'https://example.com/')
  const decided = gate.download(jane, 'https://example.com/file.zip')
  assert.ok(decided)
  const question = await next()
  assert.equal(question.question.kind, 'download')
  question.answer(BROWSER_REFUSE)
  assert.equal(await decided, false)
  now += 16_000
  // The person's own download, long after the agent's last step, is theirs.
  assert.equal(gate.download(jane, 'https://example.com/file.zip'), null)
})

test('an answer slower than the agent client allows returns, and the question stays up', async () => {
  const { gate, asked, next } = rig({ ceilingMs: 20 })
  const first = gate.admit(jane, 'site', 'https://example.com/')
  await assert.rejects(first, refusal(/^Still waiting for the person to say whether you may use example\.com\. Call the tool again/))
  const again = gate.admit(jane, 'site', 'https://example.com/')
  ;(await next(1)).answer(BROWSER_ALLOW_TURN)
  await again
  assert.equal(asked.length, 1)
})

test('a call that is stopped stops waiting; the end of the turn withdraws the question', async () => {
  const { gate, next } = rig()
  const controller = new AbortController()
  const pending = gate.admit(jane, 'site', 'https://example.com/', controller.signal)
  const question = await next()
  controller.abort()
  await assert.rejects(pending, refusal(/call ended before the person answered/))
  assert.equal(question.signal.aborted, false)
  const waiting = gate.admit(jane, 'site', 'https://example.com/')
  gate.endTurn(jane)
  assert.equal(question.signal.aborted, true)
  await assert.rejects(waiting, refusal(/turn ended before the person answered about example\.com/))
})

test('the hand-off waits for the person, and other browser calls are refused meanwhile', async () => {
  const { gate, next } = rig()
  const handoff = gate.handoff(jane, 'Sign in to example.com')
  const question = await next()
  assert.deepEqual(question.question, { kind: 'handoff', reason: 'Sign in to example.com' })
  assert.equal(question.waitMs, 30 * 60_000)
  assert.equal(gate.handedOff(jane), true)
  await assert.rejects(gate.admit(jane, 'site', 'http://localhost:5173/'), refusal(/The person has the browser right now/))
  // Another conversation is not held up by it.
  await gate.admit(other, 'site', 'http://localhost:5173/')
  // Calling again attaches to the same hand-off rather than asking twice.
  const second = gate.handoff(jane, 'Sign in again')
  question.answer(BROWSER_RETURNED)
  assert.equal(await handoff, 'The person returned control.')
  assert.equal(await second, 'The person returned control.')
  assert.equal(gate.handedOff(jane), false)
  await gate.admit(jane, 'site', 'http://localhost:5173/')
})

test('a cancelled hand-off is a refusal the agent reads', async () => {
  const { gate, next } = rig()
  const handoff = gate.handoff(jane, 'Enter the code')
  ;(await next()).answer(BROWSER_CANCELLED)
  await assert.rejects(handoff, refusal(/^The person cancelled\.$/))
  assert.equal(gate.handedOff(jane), false)
})

test('the end of a turn, finished or stopped, releases the hand-off as cancelled', async () => {
  const { gate, next } = rig()
  const handoff = gate.handoff(jane, 'Solve the check')
  const question = await next()
  gate.endTurn(jane)
  assert.equal(question.signal.aborted, true)
  await assert.rejects(handoff, refusal(/turn ended before the person returned control/))
  assert.equal(gate.handedOff(jane), false)
})

test('a hand-off that outlasts the client returns, and the person keeps the browser', async () => {
  const { gate, asked, next } = rig({ ceilingMs: 20 })
  assert.match(await gate.handoff(jane, 'Pay for the order'), /still has the browser\. Call browser_handoff again/)
  assert.equal(gate.handedOff(jane), true)
  const again = gate.handoff(jane, 'Pay for the order')
  ;(await next(1)).answer(BROWSER_RETURNED)
  assert.equal(await again, 'The person returned control.')
  assert.equal(asked.length, 1)
})

test('a damaged rules file reads as the defaults, never as an allow', async () => {
  const { gate, path } = rig()
  await writeFile(path, '{ not json')
  assert.deepEqual(await gate.view(), { allowLocal: true, rules: [] })
})

test('the question reads as the person will see it', () => {
  const site = { key: 'example.com', label: 'example.com', local: false }
  assert.equal(browserQuestionWords('Jane Doe', { kind: 'site', site }).summary, 'Allow Jane Doe to use example.com?')
  assert.deepEqual(
    browserQuestionWords('Jane Doe', { kind: 'site', site }).options.map((option) => option.label),
    ['Allow once', 'Allow in this conversation', 'Always allow this site', "Don't allow"],
  )
  assert.equal(browserQuestionWords('Jane Doe', { kind: 'devtools', site }).summary, 'Allow Jane Doe full developer access on example.com?')
  assert.equal(browserQuestionWords('Jane Doe', { kind: 'site', site: { key: 'file:', label: 'Files on this computer', local: true } }).summary, 'Allow Jane Doe to open files on this computer?')
  const handoff = browserQuestionWords('Jane Doe', { kind: 'handoff', reason: 'Sign in' })
  assert.equal(handoff.summary, 'Jane Doe needs you')
  assert.deepEqual(handoff.options.map((option) => option.label), ['Return control', 'Cancel'])
})
