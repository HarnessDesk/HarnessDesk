import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { test } from 'node:test'
import { deskContextContent, itemId, leadMessageEnvelope, leadMessageKey, runtimeId, sessionId, turnId, type AgentItem, type PhoneWorkTurn, type Session, type Turn } from '@harnessdesk/protocol'
import { browserDeskResult } from '../src/browser-desk.js'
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
  // After words of its own, neither is entered.
  assert.equal(wordsOf((await read([said(`The whole log:\n\n\`\`\`text\n${long}\n\`\`\``)]))[0]), 'The whole log:')
  assert.equal(wordsOf((await read([said(`The whole table:\n\n${rows}`)]))[0]), 'The whole table:')
  // All one line: at a word, or in the word when there is no other place, and never inside a link or half a character.
  const line = `${'word '.repeat(6_390)}[a link that is not cut in two](https://example.com/) ${'word '.repeat(100)}`
  assert.equal(wordsOf((await read([said(line)]))[0]), `${'word '.repeat(6_390).trim()}…`)
  const [solid] = await read([you('🙂'.repeat(20_000))])
  assert.equal(wordsOf(solid), `${'🙂'.repeat(15_999)}…`)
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

test('the person’s own words still hide every place on this computer', async () => {
  for (const [text, shown] of [
    [`Look in ${CWD}/src/app.ts`, 'Look in …'], ['/Users/someone/else/file.txt is wrong', '… is wrong'], ['see /home/jane/.ssh/id_rsa', 'see …'],
    ['~/notes/today.md and ~/.zshrc', '… and …'], ['C:\\Users\\Jane\\notes.txt', '…'], ['log: /var/log/system.log:12', 'log: …'], ['(/tmp/build/out.txt)', '(…)'],
    ['/private/etc/hosts, /etc/hosts and /opt/tools/bin/x', '…, … and …'], ['`/Volumes/Work/client/plan.md`', '`…`'], ['```\ncat /usr/local/etc/app.conf\n```', '```\ncat …\n```'],
    ['[open](/v1/orders/1)', '[open](…)'], ['![shot](/shots/one/two.png)', '![shot](…)'], ['/v1/orders/../../etc/passwd', '…'], ['/v1/orders/./x', '…'], ['/v1/a%2Fb/c', '…'],
    // Two paths written as one, a drive as a folder, and a route that carries a file's place.
    ['docker run -v /data-app/src:/Users/someone/shop x', 'docker run -v … x'], ['/c/Users/Jane/notes.txt', '…'], [`GET /files${CWD}/a.ts 200`, 'GET … 200'],
    [`GET /v1/open?file=${CWD}/a.ts 200`, 'GET /v1/open?… 200'],
    // The home folder and a real folder of this computer, whatever it is.
    [`${homedir()}/x/y`, '…'],
  ] as const) assert.equal(await mine(text), shown, text)
  // Folders no list knows: the project's, the main checkout's and the home's, wherever they are.
  const placed = { home: '/deskhome/jane', summary: () => ({ repo: { root: '/repos/shop' } }) as never, read: async () => ({ id: SID, runtime: RT, title: '', cwd: '/checkouts/shop', status: { type: 'idle' }, createdAt: 1, updatedAt: 1, itemsLoaded: true,
    turns: [{ id: turnId('t'), status: 'completed', items: [you('/checkouts/shop/a.ts /repos/shop/b.ts /deskhome/jane/c.txt /REPOS/Shop/d.ts /v1/orders')] }] }) as Session }
  assert.equal(await mine('', placed), '… … … … /v1/orders')
})

test('an answer’s inline route is held to the same: two paths in one, a drive and a file’s place are hidden', async () => {
  for (const path of ['/data-app/src:/Users/someone/shop', '/c/Users/Jane/notes.txt', `/files${CWD}/a.ts`]) assert.equal(wordsOf((await read([said(`See \`${path}\`.`)]))[0]), 'See `…`.', path)
})

test('the person’s own words still hide every key, token and address, in a path and beside one', async () => {
  const key24 = 'sk-abcdefghijklmnopqrstuvwx' // hd-secrets-ok: made up
  for (const [text, shown] of [
    [`GET /v1/keys/${key24} 200`, 'GET … 200'], [`GET /v1/${'a1B2'.repeat(12)}/x 200`, 'GET … 200'], ['GET /v1/users/jane@example.com 200', 'GET … 200'],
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

