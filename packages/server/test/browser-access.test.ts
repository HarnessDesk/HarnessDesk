import assert from 'node:assert/strict'
import { readFile, readdir, writeFile } from 'node:fs/promises'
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
  PAGE_MADE_FILE,
  browserQuestionWords,
  EXPRESSION_SHOWN,
  shownExpression,
  type BrowserCaller,
  type BrowserQuestion,
} from '../src/browser-access.js'
import { CredentialBroker } from '../src/credentials.js'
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

const rig = (options: { readonly credentials?: CredentialBroker; readonly ceilingMs?: number; readonly now?: () => number; readonly turnRunning?: (caller: BrowserCaller) => boolean; readonly file?: string } = {}) => {
  const dir = tempDir('hd-browser-access-')
  const path = join(dir, options.file ?? 'browser-sites.json')
  const asked: Asked[] = []
  const logged: string[] = []
  const waiting: Array<() => void> = []
  const gate = new BrowserAccessGate({
    path,
    ...(options.credentials ? { credentials: options.credentials } : {}),
    ...(options.ceilingMs !== undefined ? { callCeilingMs: () => options.ceilingMs } : {}),
    ...(options.now ? { now: options.now } : {}),
    ...(options.turnRunning ? { turnRunning: options.turnRunning } : {}),
    log: (message) => logged.push(message),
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
  return { gate, dir, path, asked, logged, next }
}

const jane: BrowserCaller = { runtime: 'fake', sessionId: 'jane-1' }
const other: BrowserCaller = { runtime: 'fake', sessionId: 'jane-2' }

const refusal = (pattern: RegExp) => (error: unknown) => error instanceof BrowserRefusal && pattern.test(error.message)

test('saved sign-ins recheck standing access and keep filled secrets private across turns and removal', async () => {
  const credentials = new CredentialBroker(join(tempDir('hd-sign-in-'), 'credentials.json'), {
    protection: 'test', encrypt: text => Buffer.from(text).reverse(), decrypt: blob => blob.reverse().toString(),
  })
  const { gate, next, asked } = rig({ credentials, now: () => 59_000 })
  const site = 'localhost:3000'
  const password = 'fake password'
  const account = await credentials.addSignIn({ site, username: 'dev@example.com', password, seed: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ' })
  const use = () => gate.signIn(jane, {
    url: 'http://' + site,
    async fill(values) {
      values.beforeInput(values.password)
      const code = values.code!()
      assert.equal(code, '287082')
      values.beforeInput(code)
      return ['password', 'one-time code']
    },
  })
  await assert.rejects(use(), refusal(/run code/))
  assert.equal(asked.length, 0)
  await gate.change({ allowLocal: false })
  const pending = use()
  const question = await next()
  await gate.change({ add: { site, kind: 'devtools', decision: 'allow' } })
  question.answer(BROWSER_ALLOW_CONVERSATION)
  await assert.rejects(pending, refusal(/run code/))
  // The answer was the person's and stands; the developer-access check is made again on every use.
  await gate.change({ remove: { site, kind: 'devtools' } })
  await use()
  gate.endTurn(jane)
  await use()
  assert.equal(asked.length, 1)
  await credentials.removeSignIn(account.items[0]!.id)
  const echo = password + ' 287082'
  assert.equal(gate.redactor(jane)(echo), '•••• ••••')
  assert.equal(gate.redactor(other)(echo), echo)
  gate.endConversation(jane)
  assert.equal(gate.redactor(jane)(echo), echo)
})

test('a sign-in question outlives a call the client gives up on, and allow once is used once', async () => {
  const credentials = new CredentialBroker(join(tempDir('hd-sign-in-'), 'credentials.json'), {
    protection: 'test', encrypt: text => Buffer.from(text).reverse(), decrypt: blob => blob.reverse().toString(),
  })
  const { gate, next, asked } = rig({ credentials, ceilingMs: 20 })
  await gate.change({ allowLocal: false })
  const site = 'localhost:3000'
  await credentials.addSignIn({ site, username: 'dev@example.com', password: 'fake password' })
  let fills = 0
  const use = () => gate.signIn(jane, { url: 'http://' + site, async fill(values) { values.beforeInput(values.password); fills++; return ['password'] } })
  await assert.rejects(use(), refusal(/^Still waiting for the person to allow signing in/))
  const question = await next()
  assert.equal(question.signal.aborted, false)
  // Asking again joins the same card rather than refusing or asking twice.
  await assert.rejects(use(), refusal(/^Still waiting/))
  assert.equal(asked.length, 1)
  // Other access waits for the sign-in.
  await assert.rejects(gate.admit(jane, 'site', 'http://localhost:3000/'), refusal(/sign-in is in progress/))
  // Answered between calls: the next call signs in without a second card.
  question.answer(BROWSER_ALLOW_TURN)
  await new Promise(resolve => setImmediate(resolve))
  await use()
  assert.equal(fills, 1)
  // Allow once was used: the next sign-in asks again, and a refusal stands for the turn.
  await assert.rejects(use(), refusal(/^Still waiting/))
  ;(await next()).answer(BROWSER_REFUSE)
  await new Promise(resolve => setImmediate(resolve))
  await assert.rejects(use(), refusal(/did not allow/))
  assert.equal(asked.length, 2)
  gate.endTurn(jane)
  await assert.rejects(use(), refusal(/^Still waiting/))
  assert.equal(asked.length, 3)
  assert.equal(fills, 1)
})

test('code the agent ran in a site keeps a saved sign-in refused after its grant ends', async () => {
  const credentials = new CredentialBroker(join(tempDir('hd-sign-in-'), 'credentials.json'), {
    protection: 'test', encrypt: text => Buffer.from(text).reverse(), decrypt: blob => blob.reverse().toString(),
  })
  const { gate, next, asked } = rig({ credentials })
  await gate.change({ allowLocal: false })
  for (const site of ['localhost:3000', 'localhost:4000']) await credentials.addSignIn({ site, username: 'dev@example.com', password: 'fake password' })
  let fills = 0
  const use = (site: string, caller = jane) => gate.signIn(caller, { url: 'http://' + site, async fill(values) { values.beforeInput(values.password); fills++; return ['password'] } })
  const ran = gate.admit(jane, 'devtools', 'http://localhost:3000/')
  ;(await next()).answer(BROWSER_ALLOW_TURN)
  await ran
  gate.endTurn(jane)
  await assert.rejects(use('localhost:3000'), refusal(/has run code in localhost:3000/))
  // Another site is unaffected, and so is another conversation.
  const elsewhere = use('localhost:4000')
  ;(await next()).answer(BROWSER_ALLOW_TURN)
  await elsewhere
  const fresh = use('localhost:3000', other)
  ;(await next()).answer(BROWSER_ALLOW_TURN)
  await fresh
  // The whole browser covers every site.
  const whole = gate.admit(jane, 'browser', '')
  ;(await next()).answer(BROWSER_ALLOW_TURN)
  await whole
  gate.endTurn(jane)
  await assert.rejects(use('localhost:4000'), refusal(/has run code/))
  assert.equal(fills, 2)
  assert.equal(asked.length, 4)
})

test('a call that waited while the person took the browser does nothing, whatever the answer', async () => {
  const { gate, asked, next } = rig()
  // Waiting on a question: a parallel call hands the browser over, then the question is answered.
  const waiting = gate.admit(jane, 'site', 'https://example.com/')
  const question = await next()
  const handoff = gate.handoff(jane, 'Sign in')
  const held = await next(2)
  question.answer(BROWSER_ALLOW_TURN)
  await assert.rejects(waiting, refusal(/^The person has the browser right now/))
  // The answer still stands once the browser is back: example.com is not asked about again this turn.
  held.answer(BROWSER_RETURNED)
  await handoff
  await gate.admit(jane, 'site', 'https://example.com/again')
  assert.equal(asked.length, 2)
  // Waiting on the rules: a site allowed for good, and the hand-off starts while they are read.
  await gate.change({ add: { site: 'acme.dev', kind: 'site', decision: 'allow' } })
  const reading = gate.admit(jane, 'site', 'https://acme.dev/')
  const again = gate.handoff(jane, 'Sign in again')
  await assert.rejects(reading, refusal(/^The person has the browser right now/))
  gate.endTurn(jane)
  await assert.rejects(again)
})

test('full access to the browser is held only once given, by its own conversation, and never while the person has it', async () => {
  const { gate, next } = rig()
  assert.equal(gate.holdsBrowser(jane), false)
  // Allow once lasts the turn.
  const once = gate.admit(jane, 'browser', '')
  ;(await next()).answer(BROWSER_ALLOW_TURN)
  await once
  assert.equal(gate.holdsBrowser(jane), true)
  assert.equal(gate.holdsBrowser(other), false)
  gate.endTurn(jane)
  assert.equal(gate.holdsBrowser(jane), false)
  // Allow in this conversation outlasts it, except while the browser is the person's.
  const kept = gate.admit(jane, 'browser', '')
  ;(await next()).answer(BROWSER_ALLOW_CONVERSATION)
  await kept
  gate.endTurn(jane)
  assert.equal(gate.holdsBrowser(jane), true)
  const handoff = gate.handoff(jane, 'Sign in')
  const held = await next()
  assert.equal(gate.holdsBrowser(jane), false)
  held.answer(BROWSER_RETURNED)
  await handoff
  assert.equal(gate.holdsBrowser(jane), true)
})

test('a turn that ends or is stopped while the rules are read asks nothing, so no answer can reach the next turn', async () => {
  for (const [end, words] of [['endTurn', 'ended before'], ['stopTurn', 'was stopped before']] as const) {
    const { gate, asked, next } = rig()
    // The first call reads the rules from disk; the turn goes before that read returns.
    const late = gate.admit(jane, 'site', 'https://example.com/')
    gate[end](jane)
    await assert.rejects(late, refusal(new RegExp(`^The turn ${words} the person answered about example\\.com\\.$`)))
    assert.equal(asked.length, 0, end)
    // The next turn is asked afresh, and only its own answer counts.
    const again = gate.admit(jane, 'site', 'https://example.com/')
    ;(await next()).answer(BROWSER_ALLOW_TURN)
    await again
  }
})

test('an answer that arrives after its question was withdrawn grants nothing', async () => {
  const answers: Array<(value: string | null) => void> = []
  // An asker that does not drop the question on abort: the person's click was already on its way.
  const gate = new BrowserAccessGate({ path: join(tempDir('hd-browser-access-'), 'browser-sites.json'), log: () => {}, ask: () => new Promise((resolve) => answers.push(resolve)) })
  const settled = async (count: number) => { while (answers.length < count) await new Promise((resolve) => setImmediate(resolve)) }
  const first = gate.admit(jane, 'site', 'https://example.com/')
  await settled(1)
  gate.stopTurn(jane)
  answers[0]!(BROWSER_ALLOW_CONVERSATION)
  await assert.rejects(first, refusal(/^The turn was stopped before the person answered about example\.com\.$/))
  // Nothing was kept for the conversation: the next call is asked again.
  const second = gate.admit(jane, 'site', 'https://example.com/')
  await settled(2)
  answers[1]!(BROWSER_REFUSE)
  await assert.rejects(second, refusal(/^The person did not allow example\.com\./))
})

test('the first call on a site asks once; parallel calls share the question', async () => {
  const { gate, asked, next } = rig()
  const first = gate.admit(jane, 'site', 'https://example.com/a')
  const second = gate.admit(jane, 'site', 'https://example.com/b')
  const question = await next()
  assert.deepEqual(question.question, { kind: 'site', site: { key: 'example.com', label: 'example.com', local: false }, address: 'https://example.com/a' })
  assert.equal(question.waitMs, 10 * 60_000)
  question.answer(BROWSER_ALLOW_TURN)
  await Promise.all([first, second])
  assert.equal(asked.length, 1)
  // Allowed for the turn: no second question.
  await gate.admit(jane, 'site', 'http://example.com/c')
  assert.equal(asked.length, 1)
})

test('local sites are used, and run code in, without asking, until the person turns that off', async () => {
  const { gate, asked, next } = rig()
  for (const address of ['http://localhost:5173/', 'http://127.0.0.1:3000/', 'http://[::1]:8080/', 'http://shop.localhost/', 'https://acme.test/']) {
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

test('the local default does not cover files, uploads, downloads or the whole browser', async () => {
  const { gate, asked, next } = rig({ turnRunning: () => true })
  // Files on this computer are asked about once, as files.
  const files = gate.admit(jane, 'site', 'file:///tmp/a.html')
  const filesQuestion = await next()
  assert.deepEqual(filesQuestion.question, { kind: 'site', site: { key: 'file:', label: 'Files on this computer', local: false }, address: 'file:///tmp/a.html' })
  filesQuestion.answer(BROWSER_ALLOW_CONVERSATION)
  await files
  await gate.admit(jane, 'site', 'file:///tmp/other/b.html')
  assert.equal(asked.length, 1)
  // An upload to, or a download from, a local site moves files: asked.
  const upload = gate.admit(jane, 'upload', 'http://localhost:5173/')
  const uploadQuestion = await next(2)
  assert.equal(uploadQuestion.question.kind, 'upload')
  uploadQuestion.answer(BROWSER_ALLOW_TURN)
  await upload
  const download = gate.download(jane, 'http://localhost:5173/report.csv')
  assert.ok(download)
  const downloadQuestion = await next(3)
  assert.equal(downloadQuestion.question.kind, 'download')
  downloadQuestion.answer(BROWSER_ALLOW_TURN)
  assert.equal(await download, true)
  // Full developer access to the browser, on a local page, still asks.
  const cdp = gate.admit(jane, 'browser', 'http://localhost:5173/')
  const question = await next(4)
  assert.deepEqual(question.question, { kind: 'browser', address: 'http://localhost:5173/' })
  question.answer(BROWSER_ALLOW_TURN)
  await cdp
})

test('pages that reach no site are used freely, and nothing past using them is allowed', async () => {
  const { gate, asked } = rig({ turnRunning: () => true })
  await gate.admit(jane, 'site', 'about:blank')
  await gate.admit(jane, 'site', 'about:srcdoc')
  await gate.admit(jane, 'site', 'data:text/html,hi')
  for (const kind of ['devtools', 'upload', 'download'] as const) {
    for (const address of ['about:blank', 'data:text/html,hi']) {
      await assert.rejects(
        gate.admit(jane, kind, address),
        refusal(/^Open a site first: developer access, uploads and downloads need a site the person can answer for\.$/),
      )
    }
  }
  assert.equal(asked.length, 0)
})

test("only page addresses are opened; the browser's own pages and code addresses are refused with a sentence", async () => {
  const { gate, asked } = rig()
  for (const [address, words] of [
    ['view-source:https://example.com/', /do not open view-source: addresses/],
    ['\x01javascript:alert(1)', /javascript: address runs code/],
    ['JAVA\tSCRIPT:alert(1)', /javascript: address runs code/],
    ['chrome://settings', /chrome: address is one of the browser's own pages/],
    ['chrome-extension://abc/popup.html', /chrome-extension: address is one of the browser's own pages/],
    ['devtools://devtools/bundled/inspector.html', /devtools: address is one of the browser's own pages/],
    ['about:version', /about: page is one of the browser's own/],
    ['ftp://example.com/file', /do not open ftp: addresses/],
    ['gopher://example.com/', /do not open gopher: addresses/],
    ['not an address', /not an address the browser can open/],
  ] as const) {
    await assert.rejects(gate.admit(jane, 'site', address), refusal(words), address)
  }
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

test('Stop withdraws open questions and the hand-off at once; the turn\'s answers lapse only when the turn ends', async () => {
  const { gate, asked, next } = rig()
  const allowed = gate.admit(jane, 'site', 'https://example.com/')
  ;(await next()).answer(BROWSER_ALLOW_TURN)
  await allowed
  const open = gate.admit(jane, 'site', 'https://acme.dev/')
  const question = await next(2)
  gate.stopTurn(jane)
  assert.equal(question.signal.aborted, true)
  await assert.rejects(open, refusal(/^The turn was stopped before the person answered about acme\.dev\.$/))
  const handoff = gate.handoff(jane, 'Sign in')
  await next(3)
  gate.stopTurn(jane)
  await assert.rejects(handoff, refusal(/^The turn was stopped before the person returned control\.$/))
  // The agent did not stop: what the turn was allowed still holds, unasked.
  await gate.admit(jane, 'site', 'https://example.com/again')
  assert.equal(asked.length, 3)
  // The turn really ends: it lapses.
  gate.endTurn(jane)
  const after = gate.admit(jane, 'site', 'https://example.com/')
  await next(4)
  gate.endTurn(jane)
  await assert.rejects(after, refusal(/^The turn ended before the person answered about example\.com\.$/))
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

test('removing an always-allow rule takes it back from the conversation that answered it, too', async () => {
  const { gate, asked, next } = rig()
  const pending = gate.admit(jane, 'site', 'https://example.com/')
  ;(await next()).answer(BROWSER_ALLOW_ALWAYS)
  await pending
  await gate.change({ remove: { site: 'example.com', kind: 'site' } })
  gate.endTurn(jane)
  const again = gate.admit(jane, 'site', 'https://example.com/next')
  ;(await next(2)).answer(BROWSER_REFUSE)
  await assert.rejects(again, BrowserRefusal)
  assert.equal(asked.length, 2, 'asked again once the rule was gone')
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
  for (const [kind, words] of [['upload', /file uploads to example\.com/], ['devtools', /developer access on example\.com/]] as const) {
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

test('a download is asked about only while a turn of its conversation is running', async () => {
  let running = false
  const { gate, next } = rig({ turnRunning: (caller) => running && caller.sessionId === jane.sessionId })
  // The person's own download, with no turn running, is theirs.
  assert.equal(gate.download(jane, 'https://example.com/file.zip'), null)
  running = true
  assert.equal(gate.download(other, 'https://example.com/file.zip'), null)
  const decided = gate.download(jane, 'https://example.com/file.zip')
  assert.ok(decided)
  const question = await next()
  assert.deepEqual(question.question, { kind: 'download', site: { key: 'example.com', label: 'example.com', local: false }, address: 'https://example.com/file.zip' })
  question.answer(BROWSER_REFUSE)
  assert.equal(await decided, false)
  // While the person has the browser, a download is theirs too.
  const handoff = gate.handoff(jane, 'Sign in')
  await next(2)
  assert.equal(gate.download(jane, 'https://acme.dev/file.zip'), null)
  gate.endTurn(jane)
  await assert.rejects(handoff)
})

test('a download names where it comes from: the address, the site that made a blob, or a file the page made', async () => {
  const { gate, next } = rig({ turnRunning: () => true })
  const blob = gate.download(jane, 'blob:https://acme.dev/7d1c-55')!
  const blobQuestion = await next()
  assert.deepEqual(blobQuestion.question, { kind: 'download', site: { key: 'acme.dev', label: 'acme.dev', local: false }, address: 'blob:https://acme.dev/7d1c-55' })
  blobQuestion.answer(BROWSER_ALLOW_TURN)
  assert.equal(await blob, true)
  const made = gate.download(jane, 'data:text/csv;base64,YSxi')!
  const madeQuestion = await next(2)
  assert.equal(madeQuestion.question.kind, 'download')
  const words = browserQuestionWords('Jane Doe', madeQuestion.question)
  assert.equal(words.summary, 'Allow Jane Doe to download a file the page made?')
  assert.deepEqual(words.options.map((option) => option.label), ['Allow for this turn', 'Allow in this conversation', "Don't allow"])
  madeQuestion.answer(BROWSER_ALLOW_ALWAYS)
  assert.equal(await made, true)
  // Nothing about a file a page made is kept as a site rule.
  assert.deepEqual((await gate.view()).rules, [])
  // An address the browser tools would refuse is not downloaded.
  assert.equal(await gate.download(jane, 'chrome://downloads/x')!, false)
})

test("a held download waits as long as the question is open, and its own end or the turn's settles it", async () => {
  const { gate, next } = rig({ ceilingMs: 20, turnRunning: () => true })
  let settled: boolean | undefined
  const decided = gate.download(jane, 'https://example.com/a.zip')!
  void decided.then((value) => { settled = value })
  const question = await next()
  await new Promise((resolve) => setTimeout(resolve, 60))
  // Well past the agent client's ceiling: still waiting, not a no.
  assert.equal(settled, undefined)
  question.answer(BROWSER_ALLOW_TURN)
  assert.equal(await decided, true)
  // The download going away first settles it as no, and leaves the question.
  const gone = new AbortController()
  const second = gate.download(jane, 'https://acme.dev/b.zip', gone.signal)!
  const secondQuestion = await next(2)
  gone.abort()
  assert.equal(await second, false)
  assert.equal(secondQuestion.signal.aborted, false)
  // The end of the turn withdraws the question: no.
  const third = gate.download(jane, 'https://acme.dev/c.zip')!
  gate.endTurn(jane)
  assert.equal(secondQuestion.signal.aborted, true)
  assert.equal(await third, false)
})

test('full developer access is the whole browser: asked apart, for the conversation at most, never kept', async () => {
  const { gate, asked, next } = rig()
  await gate.change({ add: { site: 'example.com', kind: 'devtools', decision: 'allow' } })
  // Developer access on a site does not reach the whole browser.
  await gate.admit(jane, 'devtools', 'https://example.com/')
  const pending = gate.admit(jane, 'browser', '')
  const question = await next()
  assert.deepEqual(question.question, { kind: 'browser' })
  const words = browserQuestionWords('Jane Doe', question.question)
  assert.equal(words.summary, "Allow Jane Doe full developer access to this conversation's browser?")
  assert.equal(words.reason, 'It can read and change every site open in it, including sign-ins.')
  assert.deepEqual(words.options.map((option) => option.label), ['Allow for this turn', 'Allow in this conversation', "Don't allow"])
  // Even an "always" answer lasts the conversation and is never written down.
  question.answer(BROWSER_ALLOW_ALWAYS)
  await pending
  assert.deepEqual((await gate.view()).rules.map((rule) => rule.kind), ['devtools'])
  await gate.admit(jane, 'browser', '')
  assert.equal(asked.length, 1)
  // Another conversation is asked for itself.
  const theirs = gate.admit(other, 'browser', '')
  ;(await next(2)).answer(BROWSER_REFUSE)
  await assert.rejects(theirs, refusal(/did not allow full developer access to this conversation's browser/))
  // It is no way around a hand-off.
  const handoff = gate.handoff(jane, 'Sign in')
  await next(3)
  await assert.rejects(gate.admit(jane, 'browser', ''), refusal(/The person has the browser right now/))
  gate.endTurn(jane)
  await assert.rejects(handoff)
})

test('a site refused this turn is refused for every kind, without asking again', async () => {
  const { gate, asked, next } = rig()
  const pending = gate.admit(jane, 'site', 'https://example.com/')
  ;(await next()).answer(BROWSER_REFUSE)
  await assert.rejects(pending)
  await assert.rejects(gate.admit(jane, 'devtools', 'https://example.com/'), refusal(/^The person did not allow example\.com\./))
  await assert.rejects(gate.admit(jane, 'upload', 'https://example.com/x'), refusal(/^The person did not allow example\.com\./))
  assert.equal(asked.length, 1)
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

test('an unreadable rules file is set aside, said, and never read as the defaults in silence', async () => {
  const damagedFiles = [
    '{ not json',
    JSON.stringify({ version: 1, allowLocal: true, rules: [{ site: 'example.com', label: 'example.com', kind: 'everything', decision: 'allow', at: 1 }] }),
  ]
  for (const damaged of damagedFiles) {
    const { gate, dir, path, logged, next } = rig({ now: () => 1_764_190_000_000 })
    await writeFile(path, damaged)
    const view = await gate.view()
    // Nothing standing survives, the local default included: the damaged file may have turned it off.
    assert.deepEqual(view, { allowLocal: false, rules: [], reset: { at: 1_764_190_000_000, file: 'browser-sites.json.corrupt-1764190000000' } })
    // Kept beside it, as it was, for whoever wants to look.
    assert.equal(await readFile(join(dir, 'browser-sites.json.corrupt-1764190000000'), 'utf8'), damaged)
    assert.deepEqual((await readdir(dir)).sort(), ['browser-sites.json', 'browser-sites.json.corrupt-1764190000000'])
    assert.equal(logged.length, 1)
    assert.match(logged[0]!, /could not be read; it was set aside/)
    // A local site is asked about like any other until the switch is turned back on.
    const local = gate.admit(jane, 'site', 'http://localhost:5173/')
    const question = await next()
    assert.deepEqual(question.question, { kind: 'site', site: { key: 'localhost:5173', label: 'localhost:5173', local: true }, address: 'http://localhost:5173/' })
    question.answer(BROWSER_REFUSE)
    await assert.rejects(local, refusal(/did not allow/))
    // Said until the person dismisses it; dismissing keeps what they chose since.
    await gate.change({ add: { site: 'acme.dev', kind: 'site', decision: 'block' } })
    assert.ok((await gate.view()).reset)
    const dismissed = await gate.change({ dismissReset: true })
    assert.equal(dismissed.reset, undefined)
    assert.deepEqual(dismissed.rules.map((rule) => rule.site), ['acme.dev'])
    assert.equal(JSON.parse(await readFile(path, 'utf8')).reset, undefined)
  }
})

test('a reset that cannot be written leaves the damaged file where it was, so nothing is read as a first run', async () => {
  // A name its copy aside fits and the reset's temporary file does not: the
  // reset fails to write, as on a full disk, after the damaged file was kept.
  const file = `${'b'.repeat(219)}.json`
  const { gate, dir, path, logged } = rig({ now: () => 1_764_190_000_000, file })
  const damaged = JSON.stringify({ version: 1, allowLocal: false, rules: 'cut short' })
  await writeFile(path, damaged)
  await assert.rejects(gate.view())
  // Asked again, it is the damaged file again, never a missing one: local
  // sites are not let through as on a first run.
  await assert.rejects(gate.view())
  await assert.rejects(gate.admit(jane, 'site', 'http://localhost:5173/'))
  assert.equal(await readFile(path, 'utf8'), damaged)
  // Kept aside once, however often the reset is tried.
  assert.deepEqual((await readdir(dir)).sort(), [file, `${file}.corrupt-1764190000000`])
  assert.equal(await readFile(join(dir, `${file}.corrupt-1764190000000`), 'utf8'), damaged)
  assert.equal(logged.length, 1)
})

test('the question reads as the person will see it', () => {
  const site = { key: 'example.com', label: 'example.com', local: false }
  assert.equal(browserQuestionWords('Jane Doe', { kind: 'site', site }).summary, 'Allow Jane Doe to use example.com?')
  assert.deepEqual(
    browserQuestionWords('Jane Doe', { kind: 'site', site }).options.map((option) => option.label),
    ['Allow for this turn', 'Allow in this conversation', 'Always allow example.com', "Don't allow"],
  )
  assert.equal(browserQuestionWords('Jane Doe', { kind: 'devtools', site }).summary, 'Allow Jane Doe developer access on example.com?')
  assert.equal(
    browserQuestionWords('Jane Doe', { kind: 'site', site: { key: 'file:', label: 'Files on this computer', local: false } }).summary,
    'Allow Jane Doe to open files on this computer?',
  )
  assert.equal(browserQuestionWords('Jane Doe', { kind: 'browser' }).summary, "Allow Jane Doe full developer access to this conversation's browser?")
  const handoff = browserQuestionWords('Jane Doe', { kind: 'handoff', reason: 'Sign in' })
  assert.equal(handoff.summary, 'Jane Doe needs you')
  assert.deepEqual(handoff.options.map((option) => option.label), ['Return control', 'Cancel'])
})

// Blind tests K13 and S22: the full-access card warned about every site
// without naming the page, a file request named no file, and "Always allow
// this site" named no site. Each card now names what it lets in.
test('full browser access puts the query and fragment behind a page disclosure', () => {
  const address = 'https://example.com/settings?key=placeholder#activity'
  const words = browserQuestionWords('Jane Doe', { kind: 'browser', address })
  assert.deepEqual(words.facts, [{ label: 'Page', value: 'https://example.com/settings', full: address }])
})

test('a question names the page, the file or the protocol call it is asked for', () => {
  const site = { key: 'example.com', label: 'example.com', local: false }
  const files = { key: 'file:', label: 'Files on this computer', local: false }
  const whole = browserQuestionWords('Jane Doe', { kind: 'browser', address: 'http://127.0.0.1:8000/', method: 'Target.createTarget' })
  assert.deepEqual(whole.facts, [{ label: 'Page', value: 'http://127.0.0.1:8000/' }, { label: 'Call', value: 'Target.createTarget' }])
  assert.deepEqual(whole.options.map((option) => option.label), ['Allow for this turn', 'Allow in this conversation', "Don't allow"])
  assert.deepEqual(browserQuestionWords('Jane Doe', { kind: 'browser' }).facts, [])
  const evaluating = browserQuestionWords('Jane Doe', {
    kind: 'browser', method: 'Runtime.evaluate', expression: 'document.title',
  })
  assert.deepEqual(evaluating.facts, [
    { label: 'Requested action', value: 'Run JavaScript in the page' },
    { label: 'Expression', value: 'document.title' },
  ])

  // The question is audited and sent to paired phones: a long page script is cut, and says so.
  assert.equal(shownExpression('document.title'), 'document.title')
  const long = 'x'.repeat(EXPRESSION_SHOWN + 25)
  assert.equal(shownExpression(long), `${'x'.repeat(EXPRESSION_SHOWN)}… (25 more characters not shown)`)

  // A file inside the conversation's folder by its relative path; outside it, whole.
  const inside = browserQuestionWords('Jane Doe', { kind: 'site', site: files, address: 'file:///work/kite-run/dist/index.html' }, '/work/kite-run')
  assert.deepEqual(inside.facts, [{ label: 'File', value: 'dist/index.html' }])
  assert.equal(inside.options.find((option) => option.id === BROWSER_ALLOW_ALWAYS)?.label, 'Always allow files on this computer')
  const outside = browserQuestionWords('Jane Doe', { kind: 'site', site: files, address: 'file:///notes/plan.html' }, '/work/kite-run')
  assert.deepEqual(outside.facts, [{ label: 'File', value: '/notes/plan.html' }])

  const page = browserQuestionWords('Jane Doe', { kind: 'devtools', site, address: 'https://example.com/account' })
  assert.deepEqual(page.facts, [{ label: 'Address', value: 'https://example.com/account' }])
  assert.equal(page.options.find((option) => option.id === BROWSER_ALLOW_ALWAYS)?.label, 'Always allow example.com')
  // A page that reaches no site names nothing.
  assert.deepEqual(browserQuestionWords('Jane Doe', { kind: 'download', site: PAGE_MADE_FILE, address: 'data:text/plain,hi' }).facts, [])
})

test('the gate carries the whole browser call\'s page and method onto its question', async () => {
  const { gate, next } = rig()
  const admitted = gate.admit(jane, 'browser', 'http://127.0.0.1:8000/', undefined, {
    method: 'Runtime.evaluate', expression: 'document.title',
  })
  const question = await next()
  assert.deepEqual(question.question, {
    kind: 'browser', address: 'http://127.0.0.1:8000/', method: 'Runtime.evaluate', expression: 'document.title',
  })
  question.answer(BROWSER_ALLOW_TURN)
  await admitted
})

test('a resize request gives the requested viewport alongside the scope of full access', async () => {
  const { gate, next } = rig()
  const admitted = gate.admit(jane, 'browser', 'http://127.0.0.1:8000/', undefined, {
    method: 'Emulation.setDeviceMetricsOverride', viewport: { width: 375, height: 812 },
  })
  const question = await next()
  const words = browserQuestionWords('Jane Doe', question.question)
  question.answer(BROWSER_ALLOW_TURN)
  await admitted
  assert.deepEqual(words.facts, [
    { label: 'Page', value: 'http://127.0.0.1:8000/' },
    { label: 'Requested action', value: 'Resize the page to 375 × 812 px' },
  ])
  assert.equal(words.summary, "Allow Jane Doe full developer access to this conversation's browser?")
  assert.equal(words.reason, 'It can read and change every site open in it, including sign-ins.')
})

/** One plugin's call to another's tool, made in Jane's conversation, and how it ends. */
const pluginCall = () => {
  const over = new AbortController()
  const behind = Object.freeze({ caller: { id: 'release', name: 'Release' }, called: { id: 'word-count', name: 'Word count' }, over: over.signal })
  return { caller: { ...jane, behind } satisfies BrowserCaller, end: () => over.abort() }
}
/** Whether this resolves without anybody being asked: a question would leave it open. */
const goesThrough = async (asked: readonly Asked[], work: Promise<unknown>): Promise<boolean> => {
  const before = asked.length
  await Promise.race([work.catch(() => {}), new Promise((resolve) => setTimeout(resolve, 60))])
  return asked.length === before
}

test('a call one plugin makes to another is asked about whatever the agent was allowed, and its yes is for that call', async () => {
  const { gate, asked, next } = rig()
  const url = 'https://example.com/a'
  // Every way an agent has of not being asked again: for the turn, for the conversation, and for good.
  await gate.change({ add: { site: 'example.com', kind: 'site', decision: 'allow' } })
  await gate.admit(jane, 'site', url)
  assert.equal(asked.length, 0)
  const one = pluginCall()
  const first = gate.admit(one.caller, 'site', url)
  const question = await next()
  assert.equal(question.caller.behind, one.caller.behind, 'the card is told whose call it is')
  question.answer(BROWSER_ALLOW_TURN)
  await first
  await gate.admit(one.caller, 'site', url)
  assert.equal(asked.length, 1, 'once for the one call')

  const two = pluginCall()
  const second = gate.admit(two.caller, 'site', url)
  ;(await next()).answer(BROWSER_ALLOW_TURN)
  await second
  for (const answer of [BROWSER_ALLOW_TURN, BROWSER_ALLOW_CONVERSATION]) {
    const own = gate.admit(jane, 'devtools', url)
    ;(await next()).answer(answer)
    await own
    const again = pluginCall(), work = gate.admit(again.caller, 'devtools', url)
    ;(await next()).answer(BROWSER_ALLOW_TURN)
    await work
    gate.endTurn(jane)
  }
  assert.equal(asked.length, 6)
  await gate.admit(jane, 'devtools', url)
  assert.equal(asked.length, 6, 'the conversation’s own yes still answers the agent')
})

test('a yes to a plugin’s call is not the conversation’s, and ends with the call', async () => {
  const { gate, asked, next } = rig()
  const call = pluginCall()
  const work = gate.admit(call.caller, 'browser', 'https://example.com/')
  ;(await next()).answer(BROWSER_ALLOW_CONVERSATION)
  await work
  assert.equal(gate.holdsBrowser(call.caller), true)
  assert.equal(gate.holdsBrowser(jane), false, 'the agent holds nothing by it')
  assert.equal(gate.holdsBrowser(pluginCall().caller), false, 'nor does another call')
  const own = gate.admit(jane, 'site', 'https://example.com/')
  ;(await next()).answer(BROWSER_ALLOW_TURN)
  await own
  assert.equal(asked.length, 2)
  call.end()
  assert.equal(gate.holdsBrowser(call.caller), false)
  await assert.rejects(gate.admit(call.caller, 'site', 'https://example.com/'), refusal(/whose call is over/))
  assert.equal(asked.length, 2)
})

test('what was blocked or refused holds for a plugin’s call, and a no to one holds for the next until the turn ends', async () => {
  const { gate, asked, next } = rig()
  await gate.change({ add: { site: 'blocked.example.com', kind: 'site', decision: 'block' } })
  await assert.rejects(gate.admit(pluginCall().caller, 'site', 'https://blocked.example.com/'), refusal(/block/i))
  assert.equal(asked.length, 0)
  const own = gate.admit(jane, 'site', 'https://example.com/')
  ;(await next()).answer(BROWSER_REFUSE)
  await assert.rejects(own, refusal(/did not allow/))
  await assert.rejects(gate.admit(pluginCall().caller, 'site', 'https://example.com/'), refusal(/did not allow/))
  assert.equal(asked.length, 1)

  const url = 'https://acme.dev/'
  const first = gate.admit(pluginCall().caller, 'site', url)
  ;(await next()).answer(BROWSER_REFUSE)
  await assert.rejects(first, refusal(/did not allow/))
  await assert.rejects(gate.admit(pluginCall().caller, 'site', url), refusal(/did not allow/))
  assert.equal(asked.length, 2)
  // It was said of a plugin's call, so the agent itself is still asked about.
  const agent = gate.admit(jane, 'site', url)
  ;(await next()).answer(BROWSER_ALLOW_TURN)
  await agent
  gate.endTurn(jane)
  const later = gate.admit(pluginCall().caller, 'site', url)
  ;(await next()).answer(BROWSER_ALLOW_TURN)
  await later
  assert.equal(asked.length, 4)
  // A page on this computer needs no question, for a plugin's call as for an agent's.
  assert.equal(await goesThrough(asked, gate.admit(pluginCall().caller, 'site', 'http://localhost:3000/')), true)
})

test('a question for a plugin’s call is withdrawn when the call is over, and only that one', async () => {
  const { gate, asked, next } = rig()
  const one = pluginCall(), two = pluginCall(), url = 'https://example.com/'
  const first = gate.admit(one.caller, 'site', url)
  const question = await next()
  const second = gate.admit(two.caller, 'site', url)
  const other = await next()
  const own = gate.admit(jane, 'site', url)
  await next()
  assert.equal(asked.length, 3, 'three questions: none answers for another')
  one.end()
  await assert.rejects(first, refusal(/The call ended before the person answered/))
  assert.deepEqual([question.signal.aborted, other.signal.aborted, asked[2]!.signal.aborted], [true, false, false])
  other.answer(BROWSER_ALLOW_TURN)
  asked[2]!.answer(BROWSER_ALLOW_TURN)
  await Promise.all([second, own])
  // An end of the turn takes the open question of a call that is still running too.
  const three = pluginCall(), third = gate.admit(three.caller, 'devtools', url)
  const last = await next()
  gate.endTurn(jane)
  await assert.rejects(third, refusal(/turn ended before the person answered/))
  assert.equal(last.signal.aborted, true)
})

test('a download while a plugin’s call uses the browser, or just after it, is asked about as that call’s and allowed once', async () => {
  let at = 1_000
  const { gate, asked, next } = rig({ turnRunning: () => true, now: () => at })
  const url = 'https://example.com/report.csv'
  await gate.change({ add: { site: 'example.com', kind: 'download', decision: 'allow' } })
  assert.equal(await gate.download(jane, url), true)
  assert.equal(asked.length, 0, 'the agent’s own needs no question')

  const call = pluginCall()
  await gate.admit(call.caller, 'site', 'http://localhost:3000/')
  const file = gate.download(jane, url)
  const question = await next()
  assert.equal(question.caller.behind, call.caller.behind)
  // The file is on its way after the click that asked for it is done, so its question stays.
  call.end()
  assert.equal(question.signal.aborted, false)
  question.answer(BROWSER_ALLOW_CONVERSATION)
  assert.equal(await file, true)

  at += 9_000
  const next1 = gate.download(jane, url)
  const second = await next()
  assert.equal(second.caller.behind, call.caller.behind, 'one just after it is still taken for its')
  second.answer(BROWSER_REFUSE)
  assert.equal(await next1, false)
  at += 1_500
  assert.equal(await gate.download(jane, url), true, 'and one later is the agent’s own')
  assert.equal(asked.length, 2)
})

test('a yes to one file a plugin’s call downloads is for no other file, and for no other call', async () => {
  const { gate, asked, next } = rig({ turnRunning: () => true })
  const one = pluginCall(), two = pluginCall()
  const first = gate.download(one.caller, 'https://example.com/one.zip')
  const card = await next()
  const others = [gate.download(one.caller, 'https://example.com/other.zip'), gate.download(two.caller, 'https://example.com/one.zip')]
  const cards = [await next(), await next()]
  assert.deepEqual(cards.map(({ caller, question }) => [caller.behind, 'address' in question && question.address]),
    [[one.caller.behind, 'https://example.com/other.zip'], [two.caller.behind, 'https://example.com/one.zip']])
  card.answer(BROWSER_ALLOW_TURN)
  assert.equal(await first, true)
  assert.deepEqual(cards.map(({ signal }) => signal.aborted), [false, false])
  // An address can answer with another file the second time, so each download has its own question.
  const again = gate.download(two.caller, 'https://example.com/one.zip')
  const last = await next()
  cards[1]!.answer(BROWSER_ALLOW_TURN)
  assert.equal(await others[1], true)
  assert.equal(last.signal.aborted, false)
  last.answer(BROWSER_REFUSE)
  cards[0]!.answer(BROWSER_REFUSE)
  assert.deepEqual([await others[0], await again], [false, false])
  assert.equal(await gate.download(two.caller, 'https://example.com/one.zip'), false, 'refused for the site, for every call like it')
  assert.equal(asked.length, 4)
})

test('a no to one download a plugin’s call started takes back the questions about its others from that site', async () => {
  const { gate, asked, next } = rig({ turnRunning: () => true })
  const one = pluginCall(), two = pluginCall()
  const files = [gate.download(one.caller, 'https://example.com/one.zip'), gate.download(two.caller, 'https://example.com/two.zip')]
  const cards = [await next(), await next()]
  const elsewhere = gate.download(one.caller, 'https://acme.dev/three.zip')
  const third = await next()
  cards[0]!.answer(BROWSER_REFUSE)
  assert.deepEqual(await Promise.all(files), [false, false])
  assert.deepEqual([cards[1]!.signal.aborted, third.signal.aborted], [true, false])
  third.answer(BROWSER_ALLOW_TURN)
  assert.equal(await elsewhere, true)
  assert.equal(asked.length, 3)
})

test('a page cannot open question after question by starting downloads in a plugin’s call', async () => {
  const { gate, asked, next } = rig({ turnRunning: () => true })
  const call = pluginCall()
  const files = Array.from({ length: 5 }, (_, at) => gate.download(call.caller, `https://example.com/${at}.zip`))
  const cards = []
  for (const _ of files) cards.push(await next())
  assert.equal(await gate.download(call.caller, 'https://acme.dev/six.zip'), false, 'no more are asked about while five wait')
  assert.equal(asked.length, 5)
  cards[0]!.answer(BROWSER_ALLOW_TURN)
  assert.equal(await files[0], true)
  const later = gate.download(call.caller, 'https://acme.dev/six.zip')
  const card = await next()
  card.answer(BROWSER_ALLOW_TURN)
  assert.equal(await later, true, 'one answered makes room for one more')
})

test('a download that goes away takes the question about it along', async () => {
  const { gate, next } = rig({ turnRunning: () => true })
  const call = pluginCall(), gone = new AbortController()
  const file = gate.download(call.caller, 'https://example.com/one.zip', gone.signal)
  const card = await next()
  gone.abort()
  assert.equal(await file, false)
  assert.equal(card.signal.aborted, true)
})

test('a call that is over asks nothing, whoever it was made for', async () => {
  const { gate, asked } = rig()
  const over = AbortSignal.abort()
  // What is left of a plugin's call says no more which one it was, and would be asked about as the agent's own.
  for (const caller of [jane, pluginCall().caller]) {
    await assert.rejects(gate.admit(caller, 'site', 'https://example.com/', over), refusal(/call ended/))
    await assert.rejects(gate.handoff(caller, 'Finish the check.', over), refusal(/call ended/))
  }
  assert.equal(gate.handedOff(jane), false)
  assert.equal(asked.length, 0)
})

test('a no to one plugin’s call holds for another that was allowed the same before it', async () => {
  const { gate, asked, next } = rig()
  const allowed = pluginCall(), url = 'https://example.com/'
  for (const kind of ['site', 'browser'] as const) {
    const yes = gate.admit(allowed.caller, kind, url)
    ;(await next()).answer(BROWSER_ALLOW_TURN)
    await yes
    assert.equal(gate.holdsBrowser(allowed.caller), kind === 'browser')
    const no = gate.admit(pluginCall().caller, kind, url)
    ;(await next()).answer(BROWSER_REFUSE)
    await assert.rejects(no, refusal(/did not allow/))
    await assert.rejects(gate.admit(allowed.caller, kind, url), refusal(/did not allow/))
    assert.equal(gate.holdsBrowser(allowed.caller), false)
  }
  assert.equal(asked.length, 4)
})

test('the browser a plugin’s call handed over comes back when that call is over, and nobody else waits on its card', async () => {
  const { gate, asked, next } = rig()
  const call = pluginCall()
  const given = gate.handoff(call.caller, 'Finish the check.')
  const card = await next()
  assert.equal(card.caller.behind, call.caller.behind)
  for (const someone of [jane, pluginCall().caller]) await assert.rejects(gate.handoff(someone, 'Another reason.'), refusal(/has the browser/))
  const again = gate.handoff(call.caller, 'Finish the check.')
  assert.equal(asked.length, 1)
  call.end()
  for (const wait of [given, again]) await assert.rejects(wait, refusal(/The call ended before the person returned control/))
  assert.deepEqual([card.signal.aborted, gate.handedOff(jane)], [true, false])
  assert.equal(await goesThrough(asked, gate.admit(jane, 'site', 'http://localhost:3000/')), true)
  await gate.admit(jane, 'site', 'http://localhost:3000/')
  await assert.rejects(gate.handoff(call.caller, 'Once more.'), refusal(/whose call is over/))

  // The agent's own is not joined by a plugin's call either, and stays when that call ends.
  const own = gate.handoff(jane, 'Sign in.')
  const mine = await next()
  const other = pluginCall()
  await assert.rejects(gate.handoff(other.caller, 'Finish the check.'), refusal(/has the browser/))
  other.end()
  assert.equal(mine.signal.aborted, false)
  mine.answer(BROWSER_RETURNED)
  assert.equal(await own, 'The person returned control.')
})

test('a sign-in for a plugin’s call is asked about each time, and allowed for nothing else', async () => {
  const credentials = new CredentialBroker(join(tempDir('hd-sign-in-'), 'credentials.json'), {
    protection: 'test', encrypt: text => Buffer.from(text).reverse(), decrypt: blob => blob.reverse().toString(),
  })
  const { gate, asked, next } = rig({ credentials })
  await gate.change({ allowLocal: false })
  await credentials.addSignIn({ site: 'localhost:3000', username: 'dev@example.com', password: 'fake password' })
  const filled: string[] = []
  const use = (caller: BrowserCaller) => gate.signIn(caller, { url: 'http://localhost:3000', async fill() { filled.push(caller.behind ? 'plugin' : 'agent'); return ['password'] } })
  // The agent's own, allowed for the conversation.
  const own = use(jane)
  ;(await next()).answer(BROWSER_ALLOW_CONVERSATION)
  await own
  await use(jane)
  assert.equal(asked.length, 1)
  const call = pluginCall()
  for (const nth of [2, 3]) {
    const work = use(call.caller)
    const question = await next()
    assert.equal(question.question.kind, 'signIn')
    question.answer(BROWSER_ALLOW_CONVERSATION)
    await work
    assert.equal(asked.length, nth, 'every sign-in is its own question, in one call too')
  }
  const refused = use(call.caller)
  ;(await next()).answer(BROWSER_REFUSE)
  await assert.rejects(refused, refusal(/did not allow this sign-in/))
  await assert.rejects(use(pluginCall().caller), refusal(/did not allow this sign-in/))
  assert.equal(asked.length, 4)
  await use(jane)
  assert.deepEqual(filled, ['agent', 'agent', 'plugin', 'plugin', 'agent'])
})

test('a plugin’s call that nobody answered in time is told so, not to come back', async () => {
  const { gate, next } = rig({ ceilingMs: 20 })
  const work = gate.admit(pluginCall().caller, 'site', 'https://example.com/')
  await next()
  await assert.rejects(work, refusal(/^Nobody answered in time whether you may use/))
})

test('the words of a question for a plugin’s call name both plugins, and offer a yes for that call alone', () => {
  const { behind } = pluginCall().caller
  const site = { key: 'example.com', label: 'example.com', local: false }
  const questions: BrowserQuestion[] = [
    { kind: 'site', site, address: 'https://example.com/a' }, { kind: 'devtools', site, address: 'https://example.com/a' },
    { kind: 'download', site, address: 'https://example.com/a' }, { kind: 'upload', site, address: 'https://example.com/a' },
    { kind: 'browser', address: 'https://example.com/a', method: 'Runtime.evaluate' }, { kind: 'signIn', site, username: 'dev@example.com' },
  ]
  for (const question of questions) {
    const plain = browserQuestionWords('Assistant', question), words = browserQuestionWords('Assistant', question, undefined, behind)
    assert.equal(words.reason, `Asked by Release, through Word count. ${plain.reason}`)
    assert.deepEqual([words.summary, words.facts], [plain.summary, plain.facts])
    assert.equal(words.options.some((option) => option.intent === 'approveAlways'), false, question.kind)
    assert.deepEqual(words.options.map((option) => option.intent), ['approve', 'deny'], question.kind)
  }
  const handoff = browserQuestionWords('Assistant', { kind: 'handoff', reason: 'Finish the check.' }, undefined, behind)
  assert.equal(handoff.reason, 'Asked by Release, through Word count. Finish the check.')
})
