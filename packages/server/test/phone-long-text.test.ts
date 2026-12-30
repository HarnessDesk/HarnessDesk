import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { test } from 'node:test'
import { deskContextContent, itemId, leadMessageEnvelope, leadMessageKey, runtimeId, sessionId, turnId, type AgentItem, type PhoneWorkTurn, type Session, type Turn } from '@harnessdesk/protocol'
import { browserDeskResult } from '../src/browser-desk.js'
import { cleanedOnce, endAtBlock, scrubWords } from '../src/phone-redact.js'
import { threadProjection } from '../src/phone-thread.js'
import { PhoneWork, type PhoneWorkPorts } from '../src/phone-work.js'

const RT = runtimeId('agent-a'), SID = sessionId('s1'), CWD = '/Users/jane/shop', HOME = '/Users/jane', key = `${RT}:${SID}`
const LIMIT = 32_000

/** The thread of one conversation as a phone reads it, through the desk's own read. */
const desk = (turns: readonly AgentItem[][], over: Partial<PhoneWorkPorts> = {}, status: Turn['status'] = 'completed') => {
  const session: Session = {
    id: SID, runtime: RT, title: 'Checkout', cwd: CWD, status: { type: 'idle' }, createdAt: 1, updatedAt: 2, itemsLoaded: true,
    turns: turns.map((items, index) => ({ id: turnId(`t${index}`), status, items })),
  }
  return new PhoneWork({
    workspace: { workItems: async () => [], workUsage: async () => undefined, workSessions: () => ({ items: [], nextCursor: null }) },
    deskName: () => 'Studio', home: HOME, seatName: () => 'Agent A', isOwn: () => true, summary: () => null, read: async () => session,
    live: () => ({ running: status === 'inProgress', pending: [], cwd: CWD }),
    defaultRuntime: () => RT, readyRuntimes: () => [RT], projectRoots: () => [], canInterrupt: () => true, models: async () => [], knownModels: async () => null,
    newSessionValues: async () => ({}), create: async () => session, send: async () => {}, queue: async () => ({ queuedId: null, sent: true }), interrupt: async () => {},
    respond: async () => {}, hasSecret: () => false, now: () => 1_000, ...over,
  } as PhoneWorkPorts)
}
const you = (text: string, id = 'you'): AgentItem => ({ id: itemId(id), type: 'userMessage', content: [{ type: 'text', text }] })
const said = (text: string, id = 'said'): AgentItem => ({ id: itemId(id), type: 'assistantMessage', text })
const read = async (items: AgentItem[], over?: Partial<PhoneWorkPorts>) => (await desk([items], over).threadReadForPhone({ id: key })).turns
type Said = PhoneWorkTurn & { readonly cut?: true }
const wordsOf = (turn: PhoneWorkTurn | undefined): string => turn?.type === 'you' ? turn.text : turn?.type === 'agent' ? turn.markdown : assert.fail('not words')
const cutOf = (turn: PhoneWorkTurn | undefined): true | undefined => (turn as Said | undefined)?.cut
const mine = async (text: string, over?: Partial<PhoneWorkPorts>): Promise<string> => wordsOf((await read([you(text)], over))[0])
const lines = (count: number, make: (index: number) => string): string => Array.from({ length: count }, (_, index) => make(index)).join('\n')

const table = `| Case | Result |\n|---|---|\n${lines(200, i => `| case ${i} | passed in ${i} ms |`)}`
const log = lines(300, i => `2026-12-29T09:00:43.224Z ${i === 280 ? 'ERROR' : 'INFO'} checkout-api GET /v1/orders/${97_000 + i} 200 59ms req=09707defb12b`)

test('a long answer reaches the phone and the browser whole, its table, list and link included', async () => {
  const answer = `${'A sentence that explains the change. '.repeat(110).trim()}\n\n${table}\n\n- first\n- last, see [the notes](https://example.com)`
  assert.ok(answer.length > 8_000)
  const thread = await desk([[you('Explain.'), said(answer)]]).threadReadForPhone({ id: key })
  assert.equal(wordsOf(thread.turns[1]), answer)
  assert.equal(cutOf(thread.turns[1]), undefined)
  assert.equal(wordsOf((browserDeskResult('workspace/thread/read', thread, ['read']) as typeof thread).turns[1]), answer)
})

test('a log the person pasted comes back whole, with the line that matters and its request paths', async () => {
  const pasted = `Why did the charge fail? Log:\n${log}`
  assert.ok(pasted.length > 20_000 && pasted.length < LIMIT)
  const [turn] = await read([you(pasted)])
  assert.equal(wordsOf(turn), pasted)
  assert.equal(cutOf(turn), undefined)
})

test('what is longer than a phone may send ends at a whole paragraph, table or code block, and says it goes on', async () => {
  const paragraph = 'One plain sentence of the report. '.repeat(20).trim()
  const code = `\`\`\`ts\n${lines(60, i => `const value${i} = ${i} // a line of the example`)}\n\`\`\``
  for (const [name, block] of [['table', table], ['code', code], ['list', lines(80, i => `- point ${i} of the list, with [a link](https://example.com)`)], ['paragraph', paragraph]] as const) {
    // Every place the limit can fall in the block.
    for (let before = LIMIT - block.length - 40; before < LIMIT; before += Math.ceil(block.length / 23)) {
      const lead = `${`${paragraph}\n\n`.repeat(60).slice(0, before - 40).replace(/\s*\S*$/, '')}\n\nHere it is:`
      const whole = `${lead}\n\n${block}\n\n${`${paragraph}\n\n`.repeat(60).trim()}`
      const [turn] = await read([said(whole)])
      const shown = wordsOf(turn)
      assert.equal(cutOf(turn), true, name)
      assert.ok(shown.length <= LIMIT && shown.length > LIMIT / 2, `${name} at ${before}: ${shown.length}`)
      assert.ok(whole.startsWith(shown), `${name} at ${before}: only the end is gone`)
      const kept = shown.slice(lead.length).trim()
      if (name === 'list') assert.ok(kept === '' || block.split('\n').includes(kept.split('\n').filter(line => line.startsWith('-')).at(-1)!), `${name} at ${before}`)
      else assert.ok(kept === '' || kept.startsWith(block), `${name} at ${before}: ${JSON.stringify(kept.slice(-60))}`)
      assert.match(whole.slice(shown.length), /^\n/, `${name} at ${before}: a whole line`)
    }
  }
})

test('one block longer than the limit ends at a line of it, and stays that block', async () => {
  // A log without an empty line is one paragraph.
  const long = lines(600, i => `2026-12-29T09:00:43Z INFO worker ${i} finished the job it had been given`)
  const [pasted] = await read([you(`Why?\n\n${long}`)])
  assert.equal(cutOf(pasted), true)
  assert.ok(wordsOf(pasted).length > LIMIT - 100 && long.split('\n').includes(wordsOf(pasted).split('\n').at(-1)!))
  const [fenced] = await read([said(`\`\`\`text\n${long}\n\`\`\``)])
  assert.ok(wordsOf(fenced).endsWith(' finished the job it had been given\n```') && wordsOf(fenced).length <= LIMIT)
  const rows = `| Worker | Result |\n|---|---|\n${lines(1200, i => `| worker ${i} | finished its job |`)}`
  const [tabled] = await read([said(rows)])
  assert.ok(wordsOf(tabled).endsWith(' finished its job |') && wordsOf(tabled).length > LIMIT - 100)
  // All one line: at a word, or in the word when there is no other place, and never inside a link or half a character.
  const line = `${'word '.repeat(6_390)}[a link that is not cut in two](https://example.com/) ${'word '.repeat(100)}`
  assert.equal(wordsOf((await read([said(line)]))[0]), `${'word '.repeat(6_390).trim()}…`)
  const [solid] = await read([you('🙂'.repeat(20_000))])
  assert.equal(wordsOf(solid), `${'🙂'.repeat(15_999)}…`)
})

test('a few words and then one block that does not fit: the block is ended at a line of it, never left out', async () => {
  const line = (i: number) => `const value${i} = ${i} // a line of the file`
  const code = lines(1_500, line), rows = lines(1_500, i => `| worker ${i} | finished its job |`)
  const shapes: Record<string, { readonly text: string; readonly last: RegExp }> = {
    'a code block': { text: `Here is the file:\n\n\`\`\`ts\n${code}\n\`\`\``, last: /\nconst value\d+ = \d+ \/\/ a line of the file\n```$/ },
    'a longer fence': { text: `Here is the file:\n\n~~~~md\n${code}\n~~~~`, last: /\nconst value\d+ = \d+ \/\/ a line of the file\n~~~~$/ },
    'a code block in a list item': { text: `Here is the file:\n\n- first\n- second:\n\n  \`\`\`ts\n${code.replace(/^/gm, '  ')}\n  \`\`\``, last: /\n {2}const value\d+ = \d+ \/\/ a line of the file\n {2}```$/ },
    'a code block that opens a numbered item': { text: `Here is the file:\n\n1. \`\`\`ts\n${code.replace(/^/gm, '   ')}\n   \`\`\``, last: /\n {3}const value\d+ = \d+ \/\/ a line of the file\n {3}```$/ },
    'a code block in a quote': { text: `Here is the file:\n\n> \`\`\`ts\n${code.replace(/^/gm, '> ')}\n> \`\`\``, last: /\n> const value\d+ = \d+ \/\/ a line of the file\n> ```$/ },
    'indented code': { text: `Here is the file:\n\n${code.replace(/^/gm, '    ')}`, last: /\n {4}const value\d+ = \d+ \/\/ a line of the file$/ },
    'a table': { text: `Here it is:\n\n| Worker | Result |\n|---|---|\n${rows}`, last: /\n\| worker \d+ \| finished its job \|$/ },
    'a table in a list item': { text: `- Here it is:\n\n  | Worker | Result |\n  |---|---|\n${rows.replace(/^/gm, '  ')}`, last: /\n {2}\| worker \d+ \| finished its job \|$/ },
    'an HTML block': { text: `Here it is:\n\n<div>\n${code}\n</div>`, last: /\nconst value\d+ = \d+ \/\/ a line of the file$/ },
    // One short line and then a very long one, in every block that can have it.
    'a code block of one line': { text: `Here it is:\n\n\`\`\`json\n${'{"a": 1}, '.repeat(6_000)}\n\`\`\``, last: /"a":( 1\},)?…\n```$/ },
    'a code block of one word': { text: `Here it is:\n\n\`\`\`json\n${'"a":1,'.repeat(9_000)}\n\`\`\``, last: /[^\n]{500}…\n```$/ },
    'a paragraph of a short line and a long one': { text: `Here it is:\n${'word '.repeat(12_000).trim()}`, last: /word word…$/ },
    'a paragraph of a short line and one word': { text: `Here it is:\n${'word,'.repeat(12_000)}`, last: /word,[word,]*…$/ },
    'one very long link after a few words': { text: `Here it is: [the notes](https://example.com/${'notes,'.repeat(9_000)})`, last: /…$/ },
  }
  for (const [name, { text, last }] of Object.entries(shapes)) for (const limit of [LIMIT, 4_000]) {
    const shown = endAtBlock(text, limit)
    assert.ok(shown.length <= limit && shown.length > limit / 2, `${name} at ${limit}: ${shown.length}`)
    assert.match(shown.slice(-600), last, `${name} at ${limit}`)
    assert.ok(text.startsWith(shown.replace(/…?(\n[> ]*(```|~~~~))?$/, '')), `${name} at ${limit}: only the end is gone`)
  }
  // The same words as a phone reads them: an answer, and what the desk wrote to a Team seat.
  const [answer] = await read([said(shapes['a code block']!.text)])
  assert.ok(wordsOf(answer).length > LIMIT - 100 && cutOf(answer) === true)
  const [order] = await read([you(shapes['a code block in a list item']!.text)], { isOwn: () => false, isSeat: () => true })
  assert.ok(wordsOf(order).length > 3_900 && wordsOf(order).length <= 4_000 && wordsOf(order).endsWith('a line of the file\n  ```') && cutOf(order) === true)
})

test('wherever the limit falls, at least half of what fits is shown and every code block is closed', () => {
  const blocks = ['Some words of the answer.', '## A heading', '---', '- one\n- two\n  - three', `\`\`\`ts\n${lines(40, i => `const value${i} = ${i}`)}\n\`\`\``, `| A | B |\n|---|---|\n${lines(40, i => `| ${i} | b |`)}`,
    `1. first\n\n   \`\`\`\n${lines(30, i => `   line ${i}`)}\n   \`\`\``, `> quoted\n>\n> ~~~\n${lines(30, i => `> line ${i}`)}\n> ~~~`, lines(30, i => `INFO line ${i} of a log`), '中文的一段说明。'.repeat(40), '\`\`\`\n\`\`\`']
  let seed = 7
  const next = (below: number): number => (seed = (seed * 16_807) % 2_147_483_647) % below
  for (let round = 0; round < 400; round++) {
    const text = Array.from({ length: 12 }, () => blocks[next(blocks.length)]!).join('\n\n')
    const limit = 60 + next(1_500)
    const shown = endAtBlock(text, limit)
    if (text.length <= limit) { assert.equal(shown, text); continue }
    assert.ok(shown.length <= limit && shown.length >= limit / 2 - 10, `${round}: ${shown.length} of ${limit}`)
    let open: string | null = null
    for (const row of shown.split('\n')) {
      const mark = /^(?:> ?|\d+\. | )*(```|~~~)/.exec(row)?.[1]
      if (mark) open = open === null ? mark : open === mark ? null : open
    }
    assert.equal(open, null, `${round}: ${JSON.stringify(shown.slice(-80))}`)
  }
})

test('everything the person wrote is theirs to read, except keys, addresses and places on this computer', async () => {
  for (const text of [
    'GET /v1/orders/97566 200', 'curl -X POST /api/v2/refunds, then /healthz/ready.', 'Is it `/v2/headers` or "/v3/headers"?', 'at /srv-app/src/index.js:10:5',
    '```\nPUT /v1/carts/7/items 409\n```', '1. DELETE /v1/orders/1\n2. GET /v1/orders/1', 'The route is /v1/orders/{id}/refund.',
  ]) assert.equal(await mine(text), text)
  // As a link does, a route keeps where it points and loses what follows, which can hold a token.
  assert.equal(await mine('GET /v1/orders?cursor=abc123&limit=20 200'), 'GET /v1/orders?… 200')
  assert.equal(await mine(`GET /oauth/callback#id=abc123, ok`), 'GET /oauth/callback#…, ok')
  // Cleaned once more, it is the same.
  assert.equal(await mine('GET /v1/orders?… 200'), 'GET /v1/orders?… 200')
})

test('the person’s own words say a place on this computer from the project, or by its last name, and no more', async () => {
  for (const [text, shown] of [
    [`Look in ${CWD}/src/app.ts`, 'Look in src/app.ts'], ['/Users/someone/else/file.txt is wrong', '…/file.txt is wrong'], ['see /home/jane/.ssh/id_rsa', 'see …'],
    ['~/notes/today.md and ~/.zshrc', '…/today.md and …/.zshrc'], ['C:\\Users\\Jane\\notes.txt', '…/notes.txt'], ['log: /var/log/system.log:12', 'log: …/system.log:12'], ['(/tmp/build/out.txt)', '(…/out.txt)'],
    ['/private/etc/hosts, /etc/hosts and /opt/tools/bin/x', '/private/etc/hosts, /etc/hosts and …'], ['`/Volumes/Work/client/plan.md`', '`…/plan.md`'], ['```\ncat /usr/local/etc/app.conf\n```', '```\ncat /usr/local/etc/app.conf\n```'],
    ['[open](/v1/orders/1)', '[open](…)'], ['![shot](/shots/one/two.png)', '![shot](…)'], ['/v1/orders/../../etc/passwd', '…'], ['/v1/orders/./x', '…'], ['/v1/a%2Fb/c', '…'],
    // Two paths written as one, a drive as a folder, and a route that carries a file's place.
    ['docker run -v /data-app/src:/Users/someone/shop x', 'docker run -v … x'], ['/c/Users/Jane/notes.txt', '…'], [`GET /files${CWD}/a.ts 200`, 'GET … 200'],
    [`GET /v1/open?file=${CWD}/a.ts 200`, 'GET /v1/open?… 200'],
    // The home folder and a real folder of this computer, whatever it is.
    [`${homedir()}/x/y`, '…'], [homedir(), '…'],
  ] as const) assert.equal(await mine(text), shown, text)
  // Folders no list knows: the project's, the main checkout's and the home's, wherever they are.
  const placed = { home: '/deskhome/jane', summary: () => ({ repo: { root: '/repos/shop' } }) as never, read: async () => ({ id: SID, runtime: RT, title: '', cwd: '/checkouts/shop', status: { type: 'idle' }, createdAt: 1, updatedAt: 1, itemsLoaded: true,
    turns: [{ id: turnId('t'), status: 'completed', items: [you('/checkouts/shop/a.ts /repos/shop/b.ts /deskhome/jane/c.txt /REPOS/Shop/d.ts /v1/orders')] }] }) as Session }
  assert.equal(await mine('', placed), 'a.ts …/b.ts …/c.txt …/d.ts /v1/orders')
})

test('a part of a request path that could be a token, or a sign-in, is hidden, and the rest of the path is shown', async () => {
  for (const [text, shown] of [
    ['GET /v1/invites/a8f3k2m9q4w7e1r5 200', 'GET /v1/invites/… 200'], ['GET /hooks/T024BE7LH/B0X4KQ1ZP2/a8f3k2m9q4w7e1r5t6y8 200', 'GET … 200'],
    ['GET /reset/0123456789abcdef/done 200', 'GET /reset/…/… 200'], ['POST /admin:pass/login', 'POST …'], ['GET /a8f3k2m9q4w7e1r5/done', 'GET …'], ['GET /v1/jane:hunter2 200', 'GET /v1/… 200'], ['GET /v1/admin:1234 200', 'GET /v1/… 200'],
    // Letters alone, when they are no words, and a number as long as a card's.
    ['GET /v1/invites/qzxjvkwqpzxjgkvq 200', 'GET /v1/invites/… 200'], ['GET /v1/invites/AbXkQzRtLmNpVwYs 200', 'GET /v1/invites/… 200'], ['GET /v1/cards/4111111111111111 200', 'GET /v1/cards/… 200'],
    // A UUID is what a link that needs no sign-in carries, and an order's: nothing tells the two apart.
    ['GET /v1/orders/0b5c1e6e-2f4a-4c3d-9a51-7d0e4f6b8a12 200', 'GET /v1/orders/… 200'],
    ['GET /v1/organizations/0B5C1E6E-2F4A-4C3D-9A51-7D0E4F6B8A12/invoices/507f1f77bcf86cd799439011 200', 'GET /v1/organizations/…/invoices/… 200'],
  ] as const) {
    assert.equal(await mine(text), shown, text)
    assert.equal(await mine(shown), shown, 'cleaned once more, it is the same')
  }
  for (const text of [
    'GET /v1/orders/97566/items/12 200', 'GET /v1/orders/1767000000 200', 'GET /v2/notification-preferences/organizationMembers 200', 'The routes are /v1/orders/:orderId and /v1/{organizationIdentifier}/users.',
    'at /srv-app/src/index.js:10:5', 'GET /v1/orders/a1b2c3 404',
  ]) assert.equal(await mine(text), text)
})

test('an answer’s inline route is held to the same: two paths in one, a drive and a file’s place are hidden', async () => {
  for (const path of ['/data-app/src:/Users/someone/shop', '/c/Users/Jane/notes.txt', `/files${CWD}/a.ts`]) assert.equal(wordsOf((await read([said(`See \`${path}\`.`)]))[0]), 'See `…`.', path)
})

test('the person’s own words still hide every key, token and address, in a path and beside one', async () => {
  const key24 = 'sk-abcdefghijklmnopqrstuvwx' // hd-secrets-ok: made up
  for (const [text, shown] of [
    [`GET /v1/keys/${key24} 200`, 'GET … 200'], [`GET /v1/${'x7Q2'.repeat(12)}/x 200`, 'GET … 200'], [`GET /v1/${'a1B2'.repeat(12)}/x 200`, 'GET /v1/…/x 200'], ['GET /v1/users/jane@example.com 200', 'GET … 200'],
    [`key ${key24} for /v1/orders/1`, 'key … for /v1/orders/1'], ['token=/v1/orders/1', 'token=…'], ['Authorization: Bearer abc GET /v1/orders/1', 'Authorization: …'],
    ['Cookie: a=/v1/x; b=2', 'Cookie: …'], ['mail jane@example.com about /v1/orders/1', 'mail … about /v1/orders/1'],
    ['https://jane:hunter2@example.com/v1/orders/1', 'https://example.com/…'], ['https://example.com/v1/orders/1?token=abc', 'https://example.com/…'],
    ['GET /v1/orders?token=abc123 200', 'GET /v1/orders?…'],
  ] as const) assert.equal(await mine(text), shown, text)
})

test('what the desk wrote to a Team seat, and what the Lead reads, are as short and as closely hidden as before', async () => {
  const brief = `Card #1 is yours: GET /v1/orders\n\n${`${'One sentence of the brief. '.repeat(12).trim()}\n\n`.repeat(40).trim()}`
  const seat = desk([[you(brief), said(brief)]], { isOwn: () => false, isSeat: () => true })
  const [order, answer] = (await seat.threadReadForPhone({ id: key })).turns
  assert.ok(wordsOf(order).length <= 4_000 && wordsOf(order).startsWith('Card #1 is yours: GET …\n') && wordsOf(order).endsWith('sentence of the brief.'))
  assert.equal(cutOf(order), true)
  assert.ok(wordsOf(answer).length > 12_000, 'the seat’s own answer is an answer')
  const lead = await desk([[you(brief), said(brief)]]).threadRead({ id: key })
  for (const turn of lead.turns) assert.ok(wordsOf(turn).length === 4_000 || wordsOf(turn).endsWith('…'), 'the Lead’s view is unchanged')
  assert.ok(lead.turns.every(turn => wordsOf(turn).length <= 4_000 && !wordsOf(turn).includes('/v1/orders') && cutOf(turn) === undefined))
})

test('in a chat of many long texts the older ones get short before any turn is left out, and say so', async () => {
  // Chinese takes three bytes a character: thirty of the longest answers are far past what one read may weigh.
  const long = `${'这一段说明了修改的原因和验证的方法。'.repeat(20)}\n\n`.repeat(80).trim()
  assert.ok(long.length > 28_000 && long.length < LIMIT)
  const chat = (count: number) => desk(Array.from({ length: count }, (_, i) => [you(`Question ${i}`, `q${i}`), said(long, `a${i}`)])).threadReadForPhone({ id: key })
  const thread = await chat(30)
  assert.ok(Buffer.byteLength(JSON.stringify(thread)) <= 512 * 1024)
  const answers = thread.turns.filter(turn => turn.type === 'agent')
  assert.equal(answers.length, 30, 'no turn is left out')
  assert.ok(wordsOf(answers.at(-1)) === long)
  const cut = answers.filter(turn => cutOf(turn) === true)
  assert.ok(cut.length > 25 && cut.every(turn => long.startsWith(wordsOf(turn)) && wordsOf(turn).length <= 4_000 && wordsOf(turn).endsWith('。')))
  assert.deepEqual(answers.slice(cut.length).map(cutOf), Array.from({ length: 30 - cut.length }, () => undefined), 'the newest are the whole ones')
  assert.equal(threadProjection(thread)?.truncated, true)
  // Past even that, the oldest turns give way, never the newest answer.
  const most = await chat(40)
  assert.ok(Buffer.byteLength(JSON.stringify(most)) <= 512 * 1024)
  assert.ok(wordsOf(most.turns.at(-1)) === long && most.turns.filter(turn => turn.type === 'agent').length > 30)
})

test('Dex’s words to a chat come back as written, and only the ones the desk vouches for', async () => {
  const envelope = leadMessageEnvelope('Dex', `Check GET /v1/orders/7.\n\n${log.slice(0, 9_000)}`)
  const turns = await read([{ id: itemId('lead'), type: 'userMessage', content: [deskContextContent(envelope)] }],
    { chatControl: async () => ({ id: key, holder: 'lead', sent: [leadMessageKey(key, envelope)] }) } as never)
  assert.ok(wordsOf(turns[0]).startsWith('Check GET /v1/orders/7.') && wordsOf(turns[0]).length > 8_900)
  // Not one of the desk's: nothing of it is shown.
  const unsent = await read([{ id: itemId('lead'), type: 'userMessage', content: [deskContextContent(envelope)] }])
  assert.ok(unsent.every(turn => turn.type !== 'you') && !JSON.stringify(unsent).includes('orders'))
})


test('a message is cleaned once, and again when its words, the project’s folders or the disk changed', () => {
  const message = {}, text = 'GET /v1/orders/7 and /pages/a'
  const present = new Set<string>()
  let asked = 0, cleaned = 0
  const lstat = (path: string): void => { asked++; if (!present.has(path)) throw Object.assign(new Error(), { code: 'ENOENT' }) }
  const how: typeof scrubWords = (...given) => { cleaned++; return scrubWords(...given) }
  const read = (words = text, folders: string[] = ['/checkouts/shop']) => cleanedOnce(message, how, words, folders, lstat).markdown
  assert.deepEqual([read(), cleaned], [text, 1])
  assert.deepEqual([read(), cleaned], [text, 1], 'nothing changed: not cleaned again')
  assert.ok(asked > 0)
  // The project moved, or another of its folders is one of the path's.
  assert.deepEqual([read(text, ['/pages']), cleaned], ['GET /v1/orders/7 and a', 2])
  assert.deepEqual([read(), cleaned], [text, 3])
  assert.deepEqual([read(`${text}!`), cleaned], [`${text}!`, 4], 'the answer grew')
  // A folder of that name appeared, as a volume does; and stays one of this computer's when it is gone.
  read()
  present.add('/pages')
  assert.deepEqual([read(), cleaned], ['GET /v1/orders/7 and …', 6])
  present.clear()
  assert.equal(read(), 'GET /v1/orders/7 and …')
  // Seen by another message first.
  const other = {}, words = 'GET /shelves/1'
  assert.equal(cleanedOnce(other, how, words, [], lstat).markdown, words)
  present.add('/shelves')
  scrubWords(words, [], lstat)
  present.clear()
  assert.equal(cleanedOnce(other, how, words, [], lstat).markdown, 'GET …')
})

test('a long conversation is not cleaned anew at every read, and reads the same', async () => {
  const items = (count: number) => Array.from({ length: count }, (_, i) => [you(`${log.slice(0, 9_000)} ${i}`, `q${i}`), said(`${table}\n\nDone ${i}.`, `a${i}`)])
  const kept = desk(items(30)), first = await kept.threadReadForPhone({ id: key })
  const time = async (read: () => Promise<unknown>): Promise<number> => { const from = performance.now(); await read(); return performance.now() - from }
  const again: number[] = [], anew: number[] = []
  for (let at = 0; at < 5; at++) { again.push(await time(() => kept.threadReadForPhone({ id: key }))); anew.push(await time(() => desk(items(30)).threadReadForPhone({ id: key }))) }
  assert.deepEqual(await kept.threadReadForPhone({ id: key }), first)
  assert.ok(Math.min(...again) * 2 < Math.min(...anew), `${Math.min(...again)} ms again, ${Math.min(...anew)} ms anew`)
})
