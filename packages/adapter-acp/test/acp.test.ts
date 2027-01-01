import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

import { describeAdapterConformance } from '@harnessdesk/adapter-testkit'
import {
  isFolderGone,
  isSessionGone,
  OptionRefusedError,
  sessionId,
  type AgentEvent,
  type Approval,
  type AgentRuntime,
  type Session,
  wrapContext,
  deskContextContent,
  recordDeskInput,
  splitContextContent,
  leadMessageEnvelope,
  leadMessageSource,
  leadMessageWords,
} from '@harnessdesk/protocol'

import { AcpRuntime, type AcpUsageRecord } from '../src/index.js'

/**
 * The ACP adapter against a scripted agent that is a real child process.
 * The conformance suite runs unmodified; the tests below cover what the suite
 * cannot know is ACP-specific — permissions, cancellation, dying agents, and
 * the `fs`/`terminal` refusals.
 */

const FAKE = fileURLToPath(new URL('./fixtures/fake-acp-agent.mjs', import.meta.url))

const make = (env: Record<string, string> = {}): AcpRuntime =>
  new AcpRuntime({
    id: 'fake-acp',
    name: 'Fake ACP Agent',
    command: process.execPath,
    args: [FAKE],
    env,
  })

describeAdapterConformance('adapter-acp', {
  create: make,
  sessionOptions: { cwd: '/tmp/acp-conformance' },
})

test('an ACP bridge without the read-ceiling handshake does not claim a held ceiling', async () => {
  const runtime = make()
  await runtime.start()
  try {
    assert.equal(runtime.info.ceilings, undefined)
  } finally {
    await runtime.dispose()
  }
})

const record = (runtime: AcpRuntime) => {
  const events: AgentEvent[] = []
  runtime.subscribe((event) => events.push(event))
  return {
    events,
    async until(predicate: (event: AgentEvent) => boolean, timeoutMs = 5000): Promise<AgentEvent> {
      const deadline = Date.now() + timeoutMs
      for (;;) {
        const found = events.find(predicate)
        if (found) return found
        if (Date.now() > deadline) {
          throw new Error(`timed out; saw ${events.map((e) => e.type).join(', ')}`)
        }
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
    },
  }
}

test('a prompt streams chunks, a plan, and completes', async () => {
  const runtime = make()
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    await session.send([{ type: 'text', text: 'hello there' }])
    const completed = await tape.until((event) => event.type === 'turn/completed')
    assert.equal((completed as Extract<AgentEvent, { type: 'turn/completed' }>).turn.status, 'completed')
    const items = (completed as Extract<AgentEvent, { type: 'turn/completed' }>).turn.items
    const message = items.find((item) => item.type === 'assistantMessage')
    assert.ok(message && message.type === 'assistantMessage')
    assert.match(message.text, /hearing: hello there/)
    assert.ok(tape.events.some((event) => event.type === 'turn/plan'))
  } finally {
    await runtime.dispose()
  }
})

test('a change of message id starts a new item, so two answers in one prompt are not spliced', async () => {
  const runtime = make()
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    await session.send([{ type: 'text', text: 'two messages by id' }])
    const completed = await tape.until((event) => event.type === 'turn/completed')
    const items = (completed as Extract<AgentEvent, { type: 'turn/completed' }>).turn.items
    const said = items.flatMap((item) =>
      item.type === 'assistantMessage' ? [`message: ${item.text}`]
        : item.type === 'reasoning' ? [`thought: ${item.content.join('')}`]
          : [])
    assert.deepEqual(said, [
      'thought: pondering',
      'message: Started a helper; waiting.',
      // A chunk that names no message continues the one before it, as before.
      'message: The helper reported. Done.',
      'thought: first',
      'thought: second',
    ])
    // Each new item is announced once, and every delta lands on the item it belongs to.
    const started = tape.events.filter((event) => event.type === 'item/started').map((event) => (event as Extract<AgentEvent, { type: 'item/started' }>).item.id)
    assert.equal(new Set(started).size, started.length)
    const ids = items.filter((item) => item.type === 'assistantMessage').map((item) => item.id)
    const deltas = tape.events.flatMap((event) => event.type === 'item/delta' && event.delta.kind === 'assistantText' ? [[event.itemId, event.delta.text]] : [])
    assert.deepEqual(deltas, [
      [ids[0], 'Started a helper; '], [ids[0], 'waiting.'],
      [ids[1], 'The helper reported.'], [ids[1], ' Done.'],
    ])
  } finally {
    await runtime.dispose()
  }
})

test('a live ACP user message peels the shared desk envelope around its typed sentence', async () => {
  const runtime = make()
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    await session.send([
      deskContextContent(wrapContext('Git', 'On branch main')),
      { type: 'text', text: 'Fix the stale branch filter.' },
    ])
    const completed = await tape.until((event) => event.type === 'turn/completed')
    const turn = (completed as Extract<AgentEvent, { type: 'turn/completed' }>).turn
    const user = turn.items.find((item) => item.type === 'userMessage')
    assert.ok(user && user.type === 'userMessage')
    assert.deepEqual(splitContextContent(user.content), {
      injections: [{ label: 'Git', text: 'On branch main' }],
      text: 'Fix the stale branch filter.',
    })
  } finally {
    await runtime.dispose()
  }
})

test('a prompt response with omitted stopReason completes cleanly without dropping the turn (#408)', async () => {
  const runtime = make()
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    await session.send([{ type: 'text', text: 'omit stop reason' }])
    const completed = await tape.until((event) => event.type === 'turn/completed')
    assert.equal((completed as Extract<AgentEvent, { type: 'turn/completed' }>).turn.status, 'completed')
    const idle = await tape.until(
      (event) => event.type === 'session/status' && (event as Extract<AgentEvent, { type: 'session/status' }>).status.type === 'idle',
    )
    assert.deepEqual((idle as Extract<AgentEvent, { type: 'session/status' }>).status, { type: 'idle' })

    await session.send([{ type: 'text', text: 'null stop reason' }])
    const completed2 = await tape.until(
      (event) => event.type === 'turn/completed' && tape.events.filter((e) => e.type === 'turn/completed').length === 2,
    )
    assert.equal((completed2 as Extract<AgentEvent, { type: 'turn/completed' }>).turn.status, 'completed')
  } finally {
    await runtime.dispose()
  }
})

test('one call announced twice is one row, and an unannounced completion still lands', async () => {
  const runtime = make()
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    await session.send([{ type: 'text', text: 'announce twice please' }])
    const completed = await tape.until((event) => event.type === 'turn/completed')
    const turn = (completed as Extract<AgentEvent, { type: 'turn/completed' }>).turn
    const calls = turn.items.filter(
      (item) => item.type === 'toolCall' || item.type === 'command',
    )
    // Claude Code's bridge announces one call twice — the permission flow
    // first with a bare title, the stream again with the real input. A second
    // row for the same id shows the call twice, and the copy the completion
    // never reaches sits "running" forever.
    assert.equal(calls.length, 2, `two calls, two rows: ${JSON.stringify(calls.map((call) => call.id))}`)
    const twice = calls.find((call) => String(call.id).includes('tc-twice'))
    assert.ok(twice?.type === 'command')
    assert.equal(twice.status, 'completed')
    assert.equal(twice.command, 'cat notes.txt', 'the later announcement supplies the command')
    assert.equal(twice.output, 'the notes')
    const orphan = calls.find((call) => String(call.id).includes('tc-orphan'))
    assert.ok(orphan?.type === 'toolCall', 'a completion with no announcement still makes a row')
    assert.equal(orphan.status, 'completed')
  } finally {
    await runtime.dispose()
  }
})

test('a call whose output arrives only as content blocks keeps that output', async () => {
  // DeepSeek Harness's own server sends no rawOutput: the output is text in
  // the completing update's `content`. Only rawOutput and images were kept,
  // so every DeepSeek step was stored with no result and drew an empty box.
  const runtime = make()
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    await session.send([{ type: 'text', text: 'output as content please' }])
    const completed = await tape.until((event) => event.type === 'turn/completed')
    const turn = (completed as Extract<AgentEvent, { type: 'turn/completed' }>).turn
    const call = turn.items.find((item) => item.type === 'toolCall' && String(item.id).includes('tc-content'))
    assert.ok(call && call.type === 'toolCall')
    assert.equal(call.status, 'completed')
    assert.deepEqual(call.result, [
      { type: 'text', text: '.\n..\nREADME.md\n' },
      { type: 'text', text: 'second block' },
    ])
  } finally {
    await runtime.dispose()
  }
})

test('a later update carrying only text does not replace an earlier structured result (#961 review)', async () => {
  const runtime = make()
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    await session.send([{ type: 'text', text: 'structured then text please' }])
    const completed = await tape.until((event) => event.type === 'turn/completed')
    const turn = (completed as Extract<AgentEvent, { type: 'turn/completed' }>).turn
    const call = turn.items.find((item) => item.type === 'toolCall' && String(item.id).includes('tc-structured-then-text'))
    assert.ok(call && call.type === 'toolCall')
    assert.equal(call.status, 'completed')
    assert.deepEqual(call.result, [{ type: 'json', value: { stdout: 'first, structured' } }], 'the structured result from the earlier update survives the later, text-only one')
  } finally {
    await runtime.dispose()
  }
})

test('a later update carrying only an image does not replace an earlier structured result, the same rule as text (#961 review)', async () => {
  const runtime = make()
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    await session.send([{ type: 'text', text: 'structured then image please' }])
    const completed = await tape.until((event) => event.type === 'turn/completed')
    const turn = (completed as Extract<AgentEvent, { type: 'turn/completed' }>).turn
    const call = turn.items.find((item) => item.type === 'toolCall' && String(item.id).includes('tc-structured-then-image'))
    assert.ok(call && call.type === 'toolCall')
    assert.equal(call.status, 'completed')
    assert.deepEqual(call.result, [{ type: 'json', value: { path: '/tmp/shot.png' } }], 'the structured result from the earlier update survives the later, image-only one')
  } finally {
    await runtime.dispose()
  }
})

test('an agent that can say what the context is made of gets it read, defensively', async () => {
  const runtime = make()
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    await session.send([{ type: 'text', text: 'compose for me' }])
    await tape.until((event) => event.type === 'turn/completed')
    const usage = (await runtime.readSession(session.id)).usage
    assert.ok(usage?.breakdown)
    assert.equal(usage.breakdown.source, 'a fake meter')
    assert.equal(usage.breakdown.approximate, true)
    // The zero-token row and the row with no id are gone: `_meta` is an open
    // slot, and a segment nobody measured must not become a row that says 0.
    assert.deepEqual(
      usage.breakdown.segments.map((segment) => [segment.id, segment.tokens, segment.count ?? null]),
      [
        ['system', 700, null],
        ['tools', 4300, 15],
      ],
    )
    // The later fill carried no composition; the composition still stands.
    assert.equal(usage.contextUsed, 4400)
    assert.equal(usage.breakdown.segments.length, 2)
  } finally {
    await runtime.dispose()
  }
})

test('a runtime that reports no composition has none, and nothing is invented for it', async () => {
  const runtime = make()
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    await session.send([{ type: 'text', text: 'count for me' }])
    await tape.until((event) => event.type === 'turn/completed')
    const usage = (await runtime.readSession(session.id)).usage
    assert.equal(usage?.breakdown ?? null, null)
  } finally {
    await runtime.dispose()
  }
})

test('the unstable usage shapes become the session usage: fill from the update, the turn from the reply', async () => {
  const runtime = make()
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    await session.send([{ type: 'text', text: 'count for me' }])
    await tape.until((event) => event.type === 'turn/completed')
    const usage = (await runtime.readSession(session.id)).usage
    assert.ok(usage)
    assert.equal(usage.contextUsed, 4321)
    assert.equal(usage.contextWindow, 32000)
    assert.deepEqual(usage.cost, { amount: 0.5, currency: 'EUR' })
    assert.deepEqual(usage.last, {
      totalTokens: 900,
      inputTokens: 800,
      cachedInputTokens: 600,
      outputTokens: 100,
      reasoningOutputTokens: 25,
    })
    assert.deepEqual(usage.total, usage.last)
    // Both landed before the turn closed, so the finished turn's tail has them.
    const types = tape.events.map((event) => event.type)
    assert.equal(types.filter((type) => type === 'usage/updated').length, 2)
    assert.ok(types.lastIndexOf('usage/updated') < types.indexOf('turn/completed'))

    await session.send([{ type: 'text', text: 'count again' }])
    await tape.until((event) => event.type === 'turn/completed' && tape.events.filter((e) => e.type === 'turn/completed').length === 2)
    const again = (await runtime.readSession(session.id)).usage
    assert.equal(again?.total.totalTokens, 1800, 'turns add up')
    assert.equal(again?.total.cachedInputTokens, 1200)
    assert.equal(again?.last.totalTokens, 900, 'last is one turn')
  } finally {
    await runtime.dispose()
  }
})

test('a turn counted in `_meta.quota` is the turn usage, with no window and no cache figure claimed', async () => {
  const runtime = make()
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    await session.send([{ type: 'text', text: 'quota for me' }])
    await tape.until((event) => event.type === 'turn/completed')
    const usage = (await runtime.readSession(session.id)).usage
    // Gemini CLI sends no `usage` and no `usage_update`; before this was
    // read, its sessions had no usage at all and the composer no ring.
    assert.ok(usage)
    assert.deepEqual(usage.last, {
      totalTokens: 12780,
      inputTokens: 12400,
      cachedInputTokens: 0,
      outputTokens: 380,
      reasoningOutputTokens: 0,
    })
    assert.equal(usage.contextUsed ?? null, null, 'nothing in the block says what is in the window')
    assert.equal(usage.contextWindow ?? null, null)
    const types = tape.events.map((event) => event.type)
    assert.ok(types.lastIndexOf('usage/updated') < types.indexOf('turn/completed'), 'in before the turn closes')

    await session.send([{ type: 'text', text: 'quota again' }])
    await tape.until((event) => event.type === 'turn/completed' && tape.events.filter((e) => e.type === 'turn/completed').length === 2)
    const again = (await runtime.readSession(session.id)).usage
    assert.equal(again?.total.totalTokens, 25560, 'turns add up')
    assert.equal(again?.last.totalTokens, 12780, 'last is one turn')
  } finally {
    await runtime.dispose()
  }
})

test('FAKE_ACP_USAGE=quota makes an ordinary turn answer as Gemini CLI does — the screenshot rig’s knob, held', async () => {
  const runtime = new AcpRuntime({
    id: 'fake-acp',
    name: 'Fake ACP Agent',
    command: process.execPath,
    args: [FAKE],
    env: { FAKE_ACP_USAGE: 'quota' },
  })
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    await session.send([{ type: 'text', text: 'hello there' }])
    await tape.until((event) => event.type === 'turn/completed')
    assert.deepEqual((await runtime.readSession(session.id)).usage?.last, {
      totalTokens: 15230,
      inputTokens: 14900,
      cachedInputTokens: 0,
      outputTokens: 330,
      reasoningOutputTokens: 0,
    })
  } finally {
    await runtime.dispose()
  }
})

/** The fake agent, with a usage record of its own — the way Antigravity keeps one. */
const withRecord = (usageRecord: AcpUsageRecord): AcpRuntime =>
  new AcpRuntime({ id: 'fake-acp', name: 'Fake ACP Agent', command: process.execPath, args: [FAKE], usageRecord })

test('an agent that says nothing about usage has its turn read from its own record', async () => {
  const asked: unknown[] = []
  const runtime = withRecord({
    mark(id) {
      asked.push(['mark', id])
      return 7
    },
    since(id, mark) {
      asked.push(['since', id, mark])
      return { totalTokens: 1000, inputTokens: 900, outputTokens: 100, cachedReadTokens: 600, thoughtTokens: 40 }
    },
  })
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    await session.send([{ type: 'text', text: 'hello there' }])
    await tape.until((event) => event.type === 'turn/completed')
    const usage = (await runtime.readSession(session.id)).usage
    assert.deepEqual(usage?.last, {
      totalTokens: 1000,
      inputTokens: 900,
      cachedInputTokens: 600,
      outputTokens: 100,
      reasoningOutputTokens: 40,
    })
    assert.deepEqual(
      asked,
      [
        ['mark', String(session.id)],
        ['since', String(session.id), 7],
      ],
      'marked before the turn and read after it, for this session',
    )
    const types = tape.events.map((event) => event.type)
    assert.ok(types.lastIndexOf('usage/updated') < types.indexOf('turn/completed'), 'in before the turn closes')
  } finally {
    await runtime.dispose()
  }
})

test('usage the agent put on the wire outranks its record, which is then not read', async () => {
  let reads = 0
  const runtime = withRecord({
    mark: () => 3,
    since: () => {
      reads += 1
      return { totalTokens: 1, inputTokens: 1, outputTokens: 0 }
    },
  })
  await runtime.start()
  const tape = record(runtime)
  const completed = (count: number) => (event: AgentEvent) =>
    event.type === 'turn/completed' && tape.events.filter((e) => e.type === 'turn/completed').length === count
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    await session.send([{ type: 'text', text: 'count for me' }])
    await tape.until(completed(1))
    assert.equal((await runtime.readSession(session.id)).usage?.last.totalTokens, 900)
    await session.send([{ type: 'text', text: 'quota for me' }])
    await tape.until(completed(2))
    assert.equal((await runtime.readSession(session.id)).usage?.last.totalTokens, 12780)
    assert.equal(reads, 0)
  } finally {
    await runtime.dispose()
  }
})

test('a turn its record cannot account for shows no last turn, rather than the one before it', async () => {
  let reads = 0
  const runtime = withRecord({
    mark: () => 0,
    since: () => (++reads === 1 ? { totalTokens: 150, inputTokens: 100, outputTokens: 50 } : null),
  })
  await runtime.start()
  const tape = record(runtime)
  const completed = (count: number) => (event: AgentEvent) =>
    event.type === 'turn/completed' && tape.events.filter((e) => e.type === 'turn/completed').length === count
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    await session.send([{ type: 'text', text: 'hello there' }])
    await tape.until(completed(1))
    assert.equal((await runtime.readSession(session.id)).usage?.last.totalTokens, 150)
    await session.send([{ type: 'text', text: 'hello again' }])
    await tape.until(completed(2))
    const usage = (await runtime.readSession(session.id)).usage
    assert.equal(usage?.last.totalTokens, 0, 'unknown, so nothing: not the first turn under the second one’s name')
    assert.equal(usage?.total.totalTokens, 150, 'and the total keeps what it knew')
  } finally {
    await runtime.dispose()
  }
})

test('a turn of no calls keeps a running cache-write count, because its zeros are known', async () => {
  let reads = 0
  const runtime = withRecord({
    mark: () => 0,
    since: () =>
      ++reads === 1
        ? { totalTokens: 150, inputTokens: 100, outputTokens: 50, cachedReadTokens: 20, cachedWriteTokens: 50 }
        : { totalTokens: 0, inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, cachedWriteTokens: 0, thoughtTokens: 0 },
  })
  await runtime.start()
  const tape = record(runtime)
  const completed = (count: number) => (event: AgentEvent) =>
    event.type === 'turn/completed' && tape.events.filter((e) => e.type === 'turn/completed').length === count
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    await session.send([{ type: 'text', text: 'hello there' }])
    await tape.until(completed(1))
    await session.send([{ type: 'text', text: 'hello again' }])
    await tape.until(completed(2))
    const usage = (await runtime.readSession(session.id)).usage
    assert.equal(usage?.last.totalTokens, 0)
    assert.equal(usage?.total.cacheWriteTokens, 50, 'the chain of known write counts is unbroken')
  } finally {
    await runtime.dispose()
  }
})

test('a turn that reports no usage at all shows no last turn, whatever the runtime keeps', async () => {
  // Only a runtime with a usage record withdrew the last turn, because only
  // that path knew it had asked and got nothing. An agent that reports usage
  // on some turns and not others left `last` holding the previous turn's
  // figures, and the tail draws `last` under the final turn as its own: turn
  // one's 900 tokens and its cache chip appeared under turn two (#159).
  const runtime = make()
  await runtime.start()
  const tape = record(runtime)
  const completed = (count: number) => (event: AgentEvent) =>
    event.type === 'turn/completed' && tape.events.filter((e) => e.type === 'turn/completed').length === count
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    await session.send([{ type: 'text', text: 'count for me' }])
    await tape.until(completed(1))
    assert.equal((await runtime.readSession(session.id)).usage?.last.totalTokens, 900, 'a turn that did report is read')
    await session.send([{ type: 'text', text: 'hello there' }])
    await tape.until(completed(2))
    const usage = (await runtime.readSession(session.id)).usage
    assert.equal(usage?.last.totalTokens, 0, 'unknown, so nothing: not the first turn under the second one’s name')
    assert.equal(usage?.total.totalTokens, 900, 'and the total keeps what it knew')
  } finally {
    await runtime.dispose()
  }
})

test('one turn nobody could account for makes the running cache-write count unknown from then on', async () => {
  // `#recordTurnUsage` states this rule and keeps it for a turn that reported
  // *zeros*; a turn that reported nothing at all never reached it, so the
  // total went on adding and claimed an exact write count for a conversation
  // with a hole in it (#159).
  let reads = 0
  const runtime = withRecord({
    mark: () => 0,
    since: () => {
      reads += 1
      if (reads === 1) return { totalTokens: 150, inputTokens: 100, outputTokens: 50, cachedReadTokens: 20, cachedWriteTokens: 50 }
      if (reads === 2) return null
      return { totalTokens: 60, inputTokens: 40, outputTokens: 20, cachedReadTokens: 10, cachedWriteTokens: 20 }
    },
  })
  await runtime.start()
  const tape = record(runtime)
  const completed = (count: number) => (event: AgentEvent) =>
    event.type === 'turn/completed' && tape.events.filter((e) => e.type === 'turn/completed').length === count
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    await session.send([{ type: 'text', text: 'turn one' }])
    await tape.until(completed(1))
    assert.equal(
      (await runtime.readSession(session.id)).usage?.total.cacheWriteTokens,
      50,
      'while every turn is accounted for the count is exact',
    )
    await session.send([{ type: 'text', text: 'turn two' }])
    await tape.until(completed(2))
    await session.send([{ type: 'text', text: 'turn three' }])
    await tape.until(completed(3))
    const usage = (await runtime.readSession(session.id)).usage
    assert.equal(usage?.total.totalTokens, 210, 'the turns that did report still add up')
    assert.equal(usage?.total.cacheWriteTokens, undefined, 'and the write total is unknown, permanently')
  } finally {
    await runtime.dispose()
  }
})

test('an unaccountable *first* turn is a gap too, not the start of a chain', async () => {
  // The chain reads an empty total as its own beginning, so without a flag of
  // its own the gap is invisible exactly when it comes first (#159).
  let reads = 0
  const runtime = withRecord({
    mark: () => 0,
    since: () =>
      ++reads === 1 ? null : { totalTokens: 60, inputTokens: 40, outputTokens: 20, cachedReadTokens: 10, cachedWriteTokens: 20 },
  })
  await runtime.start()
  const tape = record(runtime)
  const completed = (count: number) => (event: AgentEvent) =>
    event.type === 'turn/completed' && tape.events.filter((e) => e.type === 'turn/completed').length === count
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    await session.send([{ type: 'text', text: 'turn one' }])
    await tape.until(completed(1))
    await session.send([{ type: 'text', text: 'turn two' }])
    await tape.until(completed(2))
    const usage = (await runtime.readSession(session.id)).usage
    assert.equal(usage?.total.totalTokens, 60, 'the turn that did report is in the total')
    assert.equal(usage?.total.cacheWriteTokens, undefined, 'a chain that begins in a gap has no exact start')
  } finally {
    await runtime.dispose()
  }
})

test('a record that cannot be read leaves the turn without usage rather than a guess', async () => {
  for (const mark of [() => null, () => { throw new Error('locked') }]) {
    let reads = 0
    const runtime = withRecord({
      mark,
      since: () => {
        reads += 1
        return { totalTokens: 1, inputTokens: 1, outputTokens: 0 }
      },
    })
    await runtime.start()
    const tape = record(runtime)
    try {
      const session = await runtime.createSession({ cwd: '/tmp/w' })
      await session.send([{ type: 'text', text: 'hello there' }])
      await tape.until((event) => event.type === 'turn/completed')
      assert.equal((await runtime.readSession(session.id)).usage, null)
      assert.equal(reads, 0, 'no mark, no read: the turn cannot be told from the ones before it')
    } finally {
      await runtime.dispose()
    }
  }
})

/**
 * A greyed control still has a value, and leaving it where it is must work.
 *
 * An agent with one context window declares a disabled wide-window switch
 * that reads `false` —
 * and setting it to `false` was refused, because the check looked at
 * `disabled` before it looked at whether anything was actually changing. The
 * refusal then rode into the agent's stored picks and every later
 * `session/create` sent it again and died on it: an agent that could not open
 * a session because of a setting nobody had touched, with the only way back
 * being to change it on a session you could no longer open.
 */
test('a disabled option takes the value it already has, and refuses any other', async () => {
  const runtime = make()
  await runtime.start()
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    const wide = session.options().find((option) => option.id === 'wide')
    assert.ok(wide && wide.type === 'boolean' && wide.disabled, 'the fake declares it greyed')
    assert.equal(wide.currentValue, false)

    // Asking for what is already true changes nothing, so there is nothing to
    // refuse — even though the control cannot be moved.
    await session.setOption('wide', false)
    assert.equal(
      session.options().find((option) => option.id === 'wide')?.currentValue,
      false,
      'still off, and still declared',
    )

    // Asking for what the agent cannot do is still refused, in its own words.
    await assert.rejects(session.setOption('wide', true), /one window/)
  } finally {
    await runtime.dispose()
  }
})

/**
 * One stale pick must not cost the agent every future session.
 *
 * The draft probe has always dropped a refused *dimension* rather than
 * throwing — a standing preference the model just chosen has no use for is not
 * an error. `createSession` never learned the same split, so a pick stored
 * against the agent that the current family had no place for made every new
 * session throw for the life of the process.
 */
test('a stored pick the session cannot take is dropped, not fatal', async () => {
  const runtime = make()
  await runtime.start()
  try {
    const session = await runtime.createSession({
      cwd: '/tmp/w',
      options: { voice: 'pirate', wide: true },
    })
    // The session exists, and the picks it *could* take were taken.
    assert.equal(session.options().find((option) => option.id === 'voice')?.currentValue, 'pirate')
    assert.equal(session.options().find((option) => option.id === 'wide')?.currentValue, false)

    // A model or a mode is the caller's question answered wrongly, and still
    // fails the call — the split is between identity and preference.
    await assert.rejects(
      runtime.createSession({ cwd: '/tmp/w', options: { mode: 'operatic' } }),
      /operatic/,
    )

    // And so does a dimension carrying a value the option does not offer. That
    // is a typo or a stale preset, not a preference going spare, and quietly
    // dropping it would hide a real mistake — the distinction this rests on is
    // inapplicable versus wrong, not identity versus dimension.
    await assert.rejects(
      runtime.createSession({ cwd: '/tmp/w', options: { voice: 'operatic' } }),
      /not one of the values/,
    )
  } finally {
    await runtime.dispose()
  }
})

test('ACP modes and config options land on the capability surface unchanged', async () => {
  const runtime = make()
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    const options = session.options()
    const mode = options.find((option) => option.id === 'mode')
    assert.ok(mode && mode.type === 'select' && mode.category === 'mode')
    assert.deepEqual(mode.choices.map((choice) => choice.value), ['chatty', 'terse'])
    const voice = options.find((option) => option.id === 'voice')
    assert.ok(voice && voice.type === 'select')
    const verbose = options.find((option) => option.id === 'verbose')
    assert.ok(verbose && verbose.type === 'boolean')

    // Change one of each; the agent's own confirmation re-declares the list.
    await session.setOption('mode', 'terse')
    await session.setOption('voice', 'pirate')
    await tape.until(
      (event) =>
        event.type === 'session/options' &&
        event.options.some((option) => option.id === 'voice' && option.currentValue === 'pirate'),
    )
    // A refused value fails in the agent's own words, with nothing applied —
    // and as the typed `OptionRefusedError` a caller tells apart from a wire
    // failure by (#1013 finding 5): the real adapter throwing it for real,
    // not only a fake `ctx.seats.open` a seating test injects it into.
    await assert.rejects(session.setOption('voice', 'operatic'), (error: unknown) => {
      assert.ok(error instanceof OptionRefusedError, 'a typed OptionRefusedError, not a plain Error')
      assert.match(error.message, /not one of the values/)
      assert.equal(error.optionId, 'voice')
      assert.equal(error.value, 'operatic')
      assert.equal(error.unknownOption, false, 'the option exists — only the value was refused')
      return true
    })
    // The changed voice is visible in behaviour, not only in state.
    await session.send([{ type: 'text', text: 'ahoy' }])
    const completed = await tape.until((event) => event.type === 'turn/completed')
    const message = (completed as Extract<AgentEvent, { type: 'turn/completed' }>).turn.items.find(
      (item) => item.type === 'assistantMessage',
    )
    assert.ok(message && message.type === 'assistantMessage')
    assert.match(message.text, /yarr/)
  } finally {
    await runtime.dispose()
  }
})

test('a pick reads back as itself while the agent’s word on the pick before it is still coming', async () => {
  const runtime = make({ FAKE_ACP_LATE_WORD: '1' })
  await runtime.start()
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    const held = (id: string) => session.options().find((option) => option.id === id)?.currentValue
    for (const [id, first, second] of [['mode', 'terse', 'chatty'], ['model', 'large', 'small']] as const) {
      await session.setOption(id, first)
      assert.equal(held(id), first)
      await session.setOption(id, second)
      assert.equal(held(id), second, `the ${id}`)
      await session.setOption(id, first)
      assert.equal(held(id), first, `the ${id}, a third time`)
    }
  } finally {
    await runtime.dispose()
  }
})

test('an ACP config mode option is written through config options when native modes share its id', async () => {
  const runtime = make({ FAKE_ACP_CONFIG_MODE: '1' })
  await runtime.start()
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    const mode = session.options().find((option) => option.id === 'mode')
    assert.ok(mode && mode.type === 'select' && mode.category === 'mode')
    assert.equal(mode.currentValue, 'default')
    assert.deepEqual(mode.choices.map((choice) => choice.value), ['default', 'auto_edit', 'yolo'])

    await session.setOption('mode', 'auto_edit')

    const updated = session.options().find((option) => option.id === 'mode')
    assert.equal(updated?.currentValue, 'auto_edit')
  } finally {
    await runtime.dispose()
  }
})

test('Cline-style auto_approve is a permission option and round-trips as a boolean', async () => {
  const runtime = make()
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    const option = session.options().find((entry) => entry.id === 'auto_approve')
    assert.ok(option && option.type === 'boolean')
    assert.equal(option.category, '_permissions')
    assert.equal(option.currentValue, false)

    await session.setOption('auto_approve', true)
    const changed = await tape.until(
      (event) =>
        event.type === 'session/options' &&
        event.options.some((entry) => entry.id === 'auto_approve' && entry.currentValue === true),
    )
    const updated = (changed as Extract<AgentEvent, { type: 'session/options' }>).options.find(
      (entry) => entry.id === 'auto_approve',
    )
    assert.ok(updated && updated.type === 'boolean')
    assert.equal(updated.currentValue, true)

    await session.send([{ type: 'text', text: 'use the tool' }])
    const completed = await tape.until((event) => event.type === 'turn/completed')
    const turn = (completed as Extract<AgentEvent, { type: 'turn/completed' }>).turn
    assert.equal(turn.status, 'completed')
    assert.equal(tape.events.some((event) => event.type === 'approval/requested'), false)
    const tool = turn.items.find((item) => item.type === 'toolCall')
    assert.ok(tool && tool.type === 'toolCall' && tool.status === 'completed')
  } finally {
    await runtime.dispose()
  }
})

for (const control of [
  { id: 'voice', type: 'select', status: 'Auto voice', next: 'pirate' },
  { id: 'verbose', type: 'boolean', status: 'Auto detail', next: true },
] as const) {
  test(`a ${control.type} carries model status and drops cleared or malformed provenance (#1311)`, async () => {
    for (const status of [control.status, 42, null]) {
      const runtime = make({ FAKE_MODEL_STATUS: JSON.stringify(status) })
      await runtime.start()
      const tape = record(runtime)
      try {
        const session = await runtime.createSession({ cwd: '/tmp/w' })
        const option = () => session.options().find((option) => option.id === control.id)
        assert.equal(option()?.type, control.type)
        assert.equal(option()?.modelStatus, typeof status === 'string' ? status : undefined)
        await session.setOption(control.id, control.next)
        await tape.until((event) => event.type === 'session/options' && event.options.some((option) =>
          option.id === control.id && option.currentValue === control.next && option.modelStatus === undefined))
        assert.equal(option()?.currentValue, control.next)
        assert.equal(option()?.modelStatus, undefined, 'an empty status removes the report')
      } finally {
        await runtime.dispose()
      }
    }
  })
}

test('changing the model in ACP emits session/settings as well as session/options (#374)', async () => {
  const runtime = make()
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    assert.equal(session.settings().model, 'small')
    await session.setOption('model', 'large')
    const settingsEvent = await tape.until((event) => event.type === 'session/settings')
    assert.equal((settingsEvent as Extract<AgentEvent, { type: 'session/settings' }>).settings.model, 'large')
    assert.equal(session.settings().model, 'large')
  } finally {
    await runtime.dispose()
  }
})

test('a source-marked split usage response includes both cache halves in input totals', async () => {
  const runtime = make()
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    await session.send([{ type: 'text', text: 'split' }])
    const usage = (await tape.until((event) => event.type === 'usage/updated')) as Extract<AgentEvent, { type: 'usage/updated' }>
    assert.equal(usage.usage.last.inputTokens, 170)
    assert.equal(usage.usage.last.cachedInputTokens, 20)
    assert.equal(usage.usage.last.cacheWriteTokens, 50)
  } finally {
    await runtime.dispose()
  }
})

test('grouped choices are read as the choices inside them, by name', async () => {
  // ACP lets a select group its choices, and DeepSeek Harness's own server
  // does: one group per provider, each value an opaque `["provider","model"]`.
  // Read as a flat list, the picker offered one choice — the group's name,
  // with no value — and the seat and the model catalogue both printed the
  // raw pair where the model's name belonged.
  const runtime = make({ FAKE_ACP_GROUPED_MODELS: '1' })
  await runtime.start()
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    const model = session.options().find((option) => option.id === 'model')
    assert.ok(model && model.type === 'select')
    assert.deepEqual(
      model.choices.map((choice) => [choice.value, choice.label]),
      [['["house","small"]', 'Small'], ['["house","large"]', 'Large']],
      'the choices inside the group, never the group itself',
    )
    assert.equal(model.choices[1]?.description, 'The big one.')

    const catalog = await runtime.listModels()
    assert.deepEqual(
      catalog.map((entry) => [entry.id, entry.displayName]),
      [['["house","small"]', 'Small'], ['["house","large"]', 'Large']],
      'the catalogue names each model, not the group',
    )

    await session.setOption('model', '["house","large"]')
    assert.equal(session.settings().model, '["house","large"]', 'the opaque value is still what is sent and kept')
    const after = session.options().find((option) => option.id === 'model')
    assert.ok(after && after.type === 'select')
    assert.equal(after.choices.length, 2, "the agent's answer is flattened too")
  } finally {
    await runtime.dispose()
  }
})

test('the catalogue keeps a declared model alias distinct from its target', async () => {
  const runtime = make({ FAKE_ACP_CONFIG_MODEL_ONLY: '1', FAKE_ACP_MODEL_ALIAS: '1' })
  await runtime.start()
  try {
    const models = await runtime.listModels()
    assert.equal(models.find(model => model.id === 'default')?.aliasOf, 'large')
    assert.equal(models.find(model => model.id === 'large')?.aliasOf, undefined)
  } finally {
    await runtime.dispose()
  }
})

test('a model declared only through configOptions updates settings after selection', async () => {
  const runtime = make({ FAKE_ACP_CONFIG_MODEL_ONLY: '1' })
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    assert.equal(session.settings().model, 'small')
    await session.setOption('model', 'large')
    const settingsEvent = await tape.until((event) => event.type === 'session/settings')
    assert.equal((settingsEvent as Extract<AgentEvent, { type: 'session/settings' }>).settings.model, 'large')
    assert.equal(session.settings().model, 'large')
    assert.equal(session.options().find((option) => option.id === 'model')?.currentValue, 'large')
  } finally {
    await runtime.dispose()
  }
})

test('a model-select choice with no levels of its own is not handed another choice\'s levels unmarked (#1023)', async () => {
  const runtime = make({ FAKE_ACP_CONFIG_MODEL_ONLY: '1', FAKE_ACP_CONFIG_MODEL_EFFORT: '1' })
  await runtime.start()
  try {
    const models = await runtime.listModels()
    const small = models.find((model) => model.id === 'small')
    const large = models.find((model) => model.id === 'large')
    // `large` names its own levels on its own choice — never shared.
    assert.deepEqual(large?.reasoningLevels, [
      { id: 'brief', label: 'Brief' },
      { id: 'long', label: 'Long' },
      { id: 'eternal', label: 'Eternal' },
    ])
    assert.equal(large?.reasoningLevelsShared, undefined)
    // `small` names nothing of its own. Before the fix, `levelsOfModelOption`
    // handed it `large`'s levels as if they were its own — same list, but
    // unmarked, so a caller could wrongly refuse an effort against them.
    assert.notDeepEqual(small?.reasoningLevels, large?.reasoningLevels)
    assert.equal(small?.reasoningLevelsShared, true)
  } finally {
    await runtime.dispose()
  }
})

test('pluginTools is false for an agent that declares no tool server', async () => {
  const runtime = make()
  await runtime.start()
  try {
    assert.equal(runtime.info.capabilities.pluginTools, false, 'no toolServer means no plugin tools')
  } finally {
    await runtime.dispose()
  }
})

test('an agent that refuses the tool server says so, and says it out loud', async () => {
  // The refusal used to be learned only on the first real session, leaving
  // `pluginTools: true` on faith for as long as nobody talked to the agent.
  // The runtime now opens its own probe moments after start, so the claim
  // becomes an observation — accepted or refused — before anyone asks.
  const runtime = new AcpRuntime({
    id: 'refuser',
    name: 'Refuser',
    command: process.execPath,
    args: [FAKE],
    // The retry without the tool server answered late, as under load (#215).
    env: { FAKE_ACP_REFUSE_TOOLS: '1', FAKE_ACP_SLOW_OPEN_MS: '50' },
    toolServer: {
      name: 'harnessdesk',
      command: process.execPath,
      args: ['--version'],
      env: {},
    },
  })
  let announced = 0
  const off = runtime.onInfoChange?.(() => {
    announced += 1
  })
  // The probe's retry opens a session, which observes the sign-in and announces that too.
  let observed = false
  const unsubscribe = runtime.subscribe((event) => {
    if (event.type === 'account/changed') observed = true
  })
  await runtime.start()
  try {
    /* The eager probe observes the refusal without any session being asked
       for. Waited out to its end, the retry's sign-in included: settled on the
       refusal alone, the sign-in's announcement landed during the session
       below whenever the retry answered late, and read as the refusal
       announced twice (#215, 3 !== 2 under load). */
    const deadline = Date.now() + 5_000
    while ((runtime.info.capabilities.pluginTools || !observed) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    assert.equal(
      runtime.info.capabilities.pluginTools,
      false,
      'the refusal was observed eagerly, not left until the first conversation',
    )
    assert.ok(announced >= 2, 'the handshake and the refusal were both announced')
    const settled = announced

    // The retry without the server is what makes this succeed at all.
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    assert.ok(session, 'a refused tool server does not cost the session')
    assert.equal(runtime.info.capabilities.pluginTools, false, 'the refusal is remembered')
    assert.equal(announced, settled, 'a remembered refusal is not announced twice')
    off?.()
    unsubscribe()
  } finally {
    await runtime.dispose()
  }
})

test('a tool-server refusal in error.data retries without the bridge (#358)', async () => {
  const runtime = new AcpRuntime({
    id: 'refuser-data',
    name: 'Refuser Data',
    command: process.execPath,
    args: [FAKE],
    env: { FAKE_ACP_REFUSE_TOOLS: 'openclaw', FAKE_ACP_SLOW_OPEN_MS: '50' },
    toolServer: {
      name: 'harnessdesk',
      command: process.execPath,
      args: ['--version'],
      env: {},
    },
  })
  let observed = false
  const unsubscribe = runtime.subscribe((event) => {
    if (event.type === 'account/changed') observed = true
  })
  await runtime.start()
  try {
    const deadline = Date.now() + 5_000
    while ((runtime.info.capabilities.pluginTools || !observed) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    assert.equal(
      runtime.info.capabilities.pluginTools,
      false,
      'the refusal stated in error.data was observed eagerly',
    )
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    assert.ok(session, 'a tool server refused in error.data does not cost the session')
    assert.equal(runtime.info.capabilities.pluginTools, false, 'the refusal is remembered')
    unsubscribe()
  } finally {
    await runtime.dispose()
  }
})

test('a restart asks again: an agent upgraded to accept the tool server gets it, token and all', async (t) => {
  // The refusal was remembered for the life of the runtime object, and a
  // restart — Refresh models, a CLI that changed on disk, a crash — reuses
  // that object. So an agent upgraded to take a per-session tool server kept
  // being offered none until the whole app restarted, and every board call
  // its seats made arrived without a caller token and was refused.
  const { mkdtemp, readFile, rm, writeFile } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const dir = await mkdtemp(join(tmpdir(), 'hd-reask-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const refusing = join(dir, 'refusing')
  const dump = join(dir, 'servers.json')
  await writeFile(refusing, '')
  const claims: [string, string][] = []
  const runtime = new AcpRuntime({
    id: 'upgraded',
    name: 'Upgraded',
    command: process.execPath,
    args: [FAKE],
    env: { FAKE_ACP_REFUSE_TOOLS_WHILE: refusing, FAKE_ACP_DUMP_SERVERS: dump },
    toolServer: {
      name: 'harnessdesk',
      command: process.execPath,
      args: ['--version'],
      env: {},
      onSession: (token, session) => claims.push([token, session]),
    },
  })
  const settle = async (want: boolean): Promise<void> => {
    const deadline = Date.now() + 5_000
    while (runtime.info.capabilities.pluginTools !== want && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
  }
  await runtime.start()
  try {
    await settle(false)
    assert.equal(runtime.info.capabilities.pluginTools, false, 'the old agent refused, and that was learned')

    // The upgrade, then a restart of the same runtime.
    const { rm: remove } = await import('node:fs/promises')
    await remove(refusing)
    const refreshed = await runtime.refreshCatalog()
    assert.equal(refreshed.refreshed, true, 'nothing but the probe was open, so the agent restarted')
    assert.equal(runtime.info.capabilities.pluginTools, true, 'a fresh process is asked afresh')

    const session = await runtime.createSession({ cwd: '/tmp/w' })
    const claim = claims.find(([, id]) => id === String(session.id))
    assert.ok(claim, 'the upgraded agent was offered the tool server for this session')
    const dumped = JSON.parse(await readFile(dump, 'utf8')) as { env?: { name: string; value: string }[] }[]
    const carried = dumped.at(-1)?.env?.find((entry) => entry.name === 'HD_TOOLS_CALLER')
    assert.equal(carried?.value, claim[0], "the session's bridge carries its own caller token")
  } finally {
    await runtime.dispose()
  }
})

test('an agent that reports no version at all is still asked again on its next launch after refusing (#961 review)', async (t) => {
  // The version comparison that spares a steady refuser a repeat question
  // (above) has nothing to compare when the agent names no version at all:
  // `undefined !== undefined` reads as "unchanged" and would leave it refused
  // forever, never asked again until the whole app restarts — unlike a
  // versioned agent, which a fresh launch's differing version already re-asks.
  const { mkdtemp, rm, writeFile } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const dir = await mkdtemp(join(tmpdir(), 'hd-reask-noversion-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const refusing = join(dir, 'refusing')
  await writeFile(refusing, '')
  const runtime = new AcpRuntime({
    id: 'versionless-upgraded',
    name: 'Versionless Upgraded',
    command: process.execPath,
    args: [FAKE],
    env: { FAKE_ACP_REFUSE_TOOLS_WHILE: refusing, FAKE_ACP_NO_AGENT_VERSION: '1' },
    toolServer: { name: 'harnessdesk', command: process.execPath, args: ['--version'], env: {} },
  })
  const settle = async (want: boolean): Promise<void> => {
    const deadline = Date.now() + 5_000
    while (runtime.info.capabilities.pluginTools !== want && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
  }
  await runtime.start()
  try {
    await settle(false)
    assert.equal(runtime.info.capabilities.pluginTools, false, 'the versionless agent refused, and that was learned')

    await rm(refusing)
    const refreshed = await runtime.refreshCatalog()
    assert.equal(refreshed.refreshed, true, 'nothing but the probe was open, so the agent restarted')
    assert.equal(runtime.info.capabilities.pluginTools, true, 'a fresh launch is asked afresh even though it names no version to compare')
  } finally {
    await runtime.dispose()
  }
})

test('a build that refused the tool server is not asked again on every restart', async () => {
  const runtime = new AcpRuntime({
    id: 'steady-refuser',
    name: 'Steady Refuser',
    command: process.execPath,
    args: [FAKE],
    env: { FAKE_ACP_REFUSE_TOOLS: '1', FAKE_ACP_AGENT_VERSION: '2.0.0' },
    toolServer: { name: 'harnessdesk', command: process.execPath, args: ['--version'], env: {} },
  })
  await runtime.start()
  try {
    const deadline = Date.now() + 5_000
    while (runtime.info.capabilities.pluginTools && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    assert.equal(runtime.info.capabilities.pluginTools, false)
    const refreshed = await runtime.refreshCatalog()
    assert.equal(refreshed.refreshed, true)
    // Re-asked, the claim would read true until the probe was refused again.
    assert.equal(runtime.info.capabilities.pluginTools, false, 'the same build keeps its answer')
  } finally {
    await runtime.dispose()
  }
})

test('every open carries a caller token, and the map learns whose it is', async (t) => {
  // §25.3: `tools/invoke` used to carry no scope, so a tool called over MCP
  // could not say which session called it. The agent spawns the bridge from
  // the config it gets in session/new, so the token rides that bridge's env
  // — and the adapter tells whoever built it which session the token names.
  const { mkdtemp, readFile, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'hd-caller-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const dump = join(dir, 'servers.json')
  const opens = join(dir, 'opens.jsonl')
  const claims: [string, string][] = []
  const runtime = new AcpRuntime({
    id: 'fake-acp',
    name: 'Fake ACP Agent',
    command: process.execPath,
    args: [FAKE],
    env: { FAKE_ACP_DUMP_SERVERS: dump, FAKE_ACP_OPENS: opens },
    toolServer: {
      name: 'harnessdesk',
      command: process.execPath,
      args: ['--version'],
      env: { HD_TOOLS_SOCKET: '/tmp/hd.sock' },
      onSession: (token, session) => claims.push([token, session]),
    },
  })
  await runtime.start()
  try {
    const session = await runtime.createSession({ cwd: dir })
    const claim = claims.find(([, id]) => id === String(session.id))
    assert.ok(claim, 'the open announced which session its token names')

    const opened = (await readFile(opens, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { sessionId: string; cwd: string })
    assert.equal(
      opened.find((entry) => entry.sessionId === String(session.id))?.cwd,
      dir,
      'the peer receives the session working directory',
    )
    const tape = record(runtime)
    await session.send([{ type: 'text', text: 'run a tool in this session' }])
    const completed = await tape.until((event) => event.type === 'turn/completed')
    const turn = (completed as Extract<AgentEvent, { type: 'turn/completed' }>).turn
    assert.ok(
      turn.items.some((item) => item.type === 'assistantMessage' && item.text.includes(dir)),
      'the fake tool runs from the opened session directory',
    )

    const dumped = JSON.parse(await readFile(dump, 'utf8')) as {
      name: string
      command: string
      env?: { name: string; value: string }[]
    }[]
    const server = dumped.at(-1)
    assert.equal(server?.name, 'harnessdesk', 'the peer receives the board tools MCP server')
    assert.equal(server?.command, process.execPath)
    const env = server?.env ?? []
    const carried = env.find((entry) => entry.name === 'HD_TOOLS_CALLER')
    assert.equal(carried?.value, claim[0], 'the bridge env carries the very token that was claimed')
    assert.ok(
      env.some((entry) => entry.name === 'HD_TOOLS_SOCKET'),
      'the existing env still rides along',
    )

    // Two opens, two tokens: a probe and a session must not share a name.
    const tokens = new Set(claims.map(([token]) => token))
    assert.equal(tokens.size, claims.length, 'every open minted its own token')
  } finally {
    await runtime.dispose()
  }
})

test('an agent that never answered the handshake claims nothing', async () => {
  // Static defaults are how an agent that could not even launch came to
  // claim `interrupt`, `plans`, `reasoning` and `pluginTools`. Capabilities
  // are observations: before a handshake there are none.
  const runtime = new AcpRuntime({
    id: 'ghost',
    name: 'Ghost',
    command: '/nonexistent/ghost-agent',
    toolServer: { name: 'harnessdesk', command: process.execPath, args: ['--version'], env: {} },
    secrets: [{ env: 'GHOST_API_KEY', label: 'Ghost API key' }],
  })
  const before = runtime.info.capabilities
  assert.equal(before.interrupt, false)
  assert.equal(before.plans, false)
  assert.equal(before.reasoning, false)
  assert.equal(before.pluginTools, false)
  // The one truth that does not need a live process: the account surface is
  // answered by the credential broker, and the registry declares a secret.
  assert.equal(before.account, true)

  await assert.rejects(runtime.start())
  const after = runtime.info.capabilities
  assert.equal(after.interrupt, false, 'failing to start observed nothing new')
  assert.equal(after.pluginTools, false)
  assert.equal(runtime.health().state, 'unavailable')
  await runtime.dispose()
})

test('a configured agent that exits cleanly stays restart-recoverable', async () => {
  let repaired = false
  const runtime = new AcpRuntime({
    id: 'clean-exit',
    name: 'Clean Exit',
    command: process.execPath,
    args: ['-e', 'process.exit(0)'],
    resolveLaunch: async () => repaired
      ? { command: process.execPath, args: [FAKE], version: null }
      : null,
  })
  try {
    await assert.rejects(runtime.start(), (error: unknown) => {
      assert.match(String(error), /The agent exited \(code 0\) while requests were waiting/)
      assert.equal((error as { exitCode?: unknown }).exitCode, 0)
      return true
    })
    assert.deepEqual(runtime.health(), {
      state: 'unavailable',
      reason: 'crashed',
      message: 'Clean Exit exited cleanly before completing the ACP handshake. Check its command and configuration.',
      remediation: "Verify the agent's profile or configuration, then select it again.",
    })
    repaired = true
    assert.deepEqual(await runtime.refreshCatalog(), { refreshed: true })
    assert.equal(runtime.health().state, 'ready')
  } finally {
    await runtime.dispose()
  }
})

test('the handshake is what turns the protocol-level claims on', async () => {
  const runtime = make()
  assert.equal(runtime.info.capabilities.interrupt, false, 'nothing claimed before start')
  let announced = 0
  runtime.onInfoChange?.(() => {
    announced += 1
  })
  await runtime.start()
  try {
    assert.equal(runtime.info.capabilities.interrupt, true)
    assert.equal(runtime.info.capabilities.plans, true)
    assert.equal(runtime.info.capabilities.reasoning, true)
    assert.ok(announced >= 1, 'the flip was announced, so a drawn window redraws')
  } finally {
    await runtime.dispose()
  }
})

test('a permission request becomes an approval; the decision reaches the agent', async () => {
  const runtime = make()
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    await session.send([{ type: 'text', text: 'use the tool' }])
    const requested = await tape.until((event) => event.type === 'approval/requested')
    const approval = (requested as Extract<AgentEvent, { type: 'approval/requested' }>).approval
    assert.equal(approval.type, 'permission')
    assert.equal(approval.summary, 'poke_the_thing')
    // Why it is asking, not just what it is asking about. The agent attaches
    // that to the request's tool call; reading only the title left the user
    // approving a verb.
    assert.equal(approval.reason, 'the thing is outside the workspace')
    assert.deepEqual(
      approval.options.map((option) => option.intent),
      ['approve', 'approveAlways', 'deny'],
    )
    assert.deepEqual(approval.options.map((option) => option.description), [undefined, undefined, undefined])
    await session.respondToApproval(approval.id, { type: 'option', optionId: 'yes' })
    const completed = await tape.until((event) => event.type === 'turn/completed')
    const turn = (completed as Extract<AgentEvent, { type: 'turn/completed' }>).turn
    assert.equal(turn.status, 'completed')
    const tool = turn.items.find((item) => item.type === 'toolCall')
    assert.ok(tool && tool.type === 'toolCall' && tool.status === 'completed')
  } finally {
    await runtime.dispose()
  }
})

test('a request that runs a command beside its change names the command', async t => {
  const runtime = make()
  t.after(() => runtime.dispose())
  await runtime.start()
  const tape = record(runtime)
  const session = await runtime.createSession({ cwd: '/tmp/w' })
  await session.send([{ type: 'text', text: 'approve edits: request only, with a command' }])
  const event = await tape.until(e => e.type === 'approval/requested')
  assert.ok(event.type === 'approval/requested' && event.approval.type === 'permission')
  assert.equal(event.approval.summary, 'Edit src/data.js')
  assert.deepEqual(event.approval.facts?.at(-1), { label: 'Command', value: 'node tool.js' })
  await session.respondToApproval(event.approval.id, { type: 'option', optionId: 'edit/decline' })
  await tape.until(e => e.type === 'turn/completed')
})

for (const source of ['earlier tool call', 'request only']) {
  test(`an edit permission names its file targets from the ${source} and keeps the peer's decision`, async t => {
    const runtime = make()
    t.after(() => runtime.dispose())
    await runtime.start()
    const tape = record(runtime)
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    await session.send([{ type: 'text', text: `approve edits: ${source}` }])
    const event = await tape.until(e => e.type === 'approval/requested')
    assert.equal(event.type, 'approval/requested')
    const { approval } = event
    assert.equal(approval.type, 'permission')
    assert.equal(approval.itemId, 'edit-call-17')
    assert.equal(approval.cwd, '/tmp/w')
    assert.equal(approval.summary, 'Run edit_file?')
    assert.deepEqual(approval.facts, [
      { label: 'File 1', value: '/tmp/w/src/data.js' },
      { label: 'File 2', value: '/tmp/w/test/data.js' },
    ])
    // The lines too, where the agent sent them: a phone has no other way to see what it allows.
    assert.deepEqual(approval.changes?.map(change => change.path), ['/tmp/w/src/data.js', '/tmp/w/test/data.js'])
    assert.match(approval.changes![0]!.diff, /-const n = 1\n\+const n = 2/)
    assert.deepEqual(approval.options.map(({ id, intent }) => [id, intent]), [
      ['edit/allow-once', 'approve'], ['edit/decline', 'deny'],
    ])
    await session.respondToApproval(approval.id, { type: 'option', optionId: 'edit/decline' })
    const end = await tape.until(e => e.type === 'turn/completed')
    assert.equal(end.type, 'turn/completed')
    assert.ok(end.turn.items.some(item => item.type === 'assistantMessage' && item.text === 'edit/decline'))
  })
}

test('an edit the person declined stays declined when the agent then reports it failed', async t => {
  // Blind test, 2026-12-12: Grok answered a refused write with a failed tool call, and the turn read
  // "edited 1 file · 1 failed" for a file nobody wrote. Only the person's own deny turns failed into declined.
  const runtime = make()
  t.after(() => runtime.dispose())
  await runtime.start()
  const tape = record(runtime)
  const session = await runtime.createSession({ cwd: '/tmp/w' })
  await session.send([{ type: 'text', text: 'approve edits: fail on decline' }])
  const event = await tape.until(e => e.type === 'approval/requested')
  assert.equal(event.type, 'approval/requested')
  await session.respondToApproval(event.approval.id, { type: 'option', optionId: 'edit/decline' })
  const end = await tape.until(e => e.type === 'turn/completed')
  assert.equal(end.type, 'turn/completed')
  const edit = end.turn.items.find(item => item.id === 'edit-call-17')
  assert.ok(edit, JSON.stringify(end.turn.items.map(item => item.id)))
  assert.equal((edit as { status?: string }).status, 'declined')
})

test('an edit the person declined is declined too when its agent never says how it ended', async t => {
  // Left open, it counted as made: "3 files changed" stood under "Denied" for files nobody wrote.
  const runtime = make()
  t.after(() => runtime.dispose())
  await runtime.start()
  const tape = record(runtime)
  const session = await runtime.createSession({ cwd: '/tmp/w' })
  for (const [option, status] of [['edit/decline', 'declined'], ['edit/allow-once', 'inProgress']] as const) {
    const from = tape.events.length
    await session.send([{ type: 'text', text: 'approve edits' }])
    const event = await tape.until(e => e.type === 'approval/requested' && tape.events.indexOf(e) >= from)
    assert.equal(event.type, 'approval/requested')
    if (event.type !== 'approval/requested') return
    await session.respondToApproval(event.approval.id, { type: 'option', optionId: option })
    const end = await tape.until(e => e.type === 'turn/completed' && tape.events.indexOf(e) >= from)
    assert.equal(end.type, 'turn/completed')
    if (end.type !== 'turn/completed') return
    const states = Object.fromEntries(end.turn.items.flatMap(item => item.type === 'fileChange' ? [[String(item.id), item.status]] : []))
    // The one it was not asked about is as it was: nobody refused it.
    assert.deepEqual(states, { 'edit-call-17': status, unrelated: 'inProgress' })
    assert.equal(tape.events.slice(from).some(e => e.type === 'item/completed' && String(e.item.id) === 'edit-call-17'), status === 'declined')
  }
})

test('a tool titled by its wire name shows its input, and a decline that ends the turn is not read as the person\'s Stop', async t => {
  // Blind test K28: an external browser request read as its identifier alone,
  // and declining it ended the turn under a line that said the person stopped it.
  const runtime = make()
  t.after(() => runtime.dispose())
  await runtime.start()
  const tape = record(runtime)
  const session = await runtime.createSession({ cwd: '/tmp/w' })
  await session.send([{ type: 'text', text: 'ask for the browser' }])
  const event = await tape.until(e => e.type === 'approval/requested')
  assert.equal(event.type, 'approval/requested')
  assert.equal(event.approval.type, 'permission')
  if (event.approval.type !== 'permission') return
  assert.equal(event.approval.summary, 'page-tools__new_page')
  assert.deepEqual(event.approval.facts, [
    { label: 'Address', value: 'http://127.0.0.1:5173/' },
    { label: 'Isolated context', value: 'preview' },
    { label: 'Timeout', value: '5000' },
    { label: 'Pages', value: '["a"]' },
  ])
  await session.respondToApproval(event.approval.id, { type: 'option', optionId: 'deny' })
  const end = await tape.until(e => e.type === 'turn/completed')
  assert.equal(end.type, 'turn/completed')
  if (end.type !== 'turn/completed') return
  assert.equal(end.turn.status, 'failed')
  assert.equal(end.turn.error?.code, 'interrupted')
  assert.match(end.turn.error?.message ?? '', /ended its turn when a request was declined\. Send a message to continue\.$/)
})

test('the per-tool MCP adapter presents the session label and preserves each Gemini approval scope', async () => {
  const runtime = new AcpRuntime({
    id: 'gemini',
    name: 'Gemini CLI',
    command: process.execPath,
    args: [FAKE],
    perToolMcpApproval: { permanentApprovalSetting: 'security.enablePermanentToolApproval' },
  })
  await runtime.start()
  assert.deepEqual(runtime.info.presentation.boardToolApproval, {
    permanentApprovalSetting: 'security.enablePermanentToolApproval',
    sessionOptionLabel: 'Allow for this session',
    onceOptionLabel: 'Allow once',
  })
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    await session.send([{ type: 'text', text: 'use the Gemini board tool' }])
    const requested = await tape.until((event) => event.type === 'approval/requested')
    const approval = (requested as Extract<AgentEvent, { type: 'approval/requested' }>).approval
    assert.equal(approval.type, 'permission')
    // The adapter types each grant's scope from the agent's own option ids, so a card never parses its English.
    assert.deepEqual(approval.options.map(({ id, grant }) => [id, grant]), [
      ['proceed_always_server', 'session-server'],
      ['proceed_always_tool', 'session-tool'],
      ['proceed_always_and_save', 'permanent'],
      ['proceed_once', undefined],
      ['reject_once', undefined],
    ])
    assert.deepEqual(approval.options.map(({ label, description }) => [label, description]), [
      ['Allow all server tools for this session', 'Allows every tool from this server for this session.'],
      ['Allow tool for this session', 'Allows this tool for the rest of this session.'],
      ['Allow tool for all future sessions', 'Saves approval for this tool in future sessions.'],
      // A name that only repeats its kind reads as every runtime's card does;
      // the board card puts the presentation's own "Allow once" back.
      ['Allow', undefined],
      ['Deny', undefined],
    ])
    await session.respondToApproval(approval.id, { type: 'option', optionId: 'proceed_once' })
    await tape.until((event) => event.type === 'turn/completed')
  } finally {
    await runtime.dispose()
  }
})

const askForDeskTool = async (runtime: AcpRuntime) => {
  await runtime.start()
  const tape = record(runtime)
  const session = await runtime.createSession({ cwd: '/tmp/w' })
  await session.send([{ type: 'text', text: 'use the desk tool with provenance' }])
  const requested = await tape.until((event) => event.type === 'approval/requested')
  const approval = (requested as Extract<AgentEvent, { type: 'approval/requested' }>).approval
  await session.respondToApproval(approval.id, { type: 'option', optionId: 'yes' })
  await tape.until((event) => event.type === 'turn/completed')
  return approval
}

test('a desk tool marker from a peer that is not a shipped bridge is the agent\'s say-so, and is dropped', async () => {
  const runtime = make()
  try {
    const approval = await askForDeskTool(runtime)
    assert.equal(approval.type, 'permission')
    assert.equal(approval.flowBoardTool, undefined)
  } finally {
    await runtime.dispose()
  }
})

test('a bridge-proven desk tool permission keeps its structured provenance on the Approval', async () => {
  const runtime = new AcpRuntime({ id: 'fake-acp', name: 'Fake ACP Agent', command: process.execPath, args: [FAKE], trustsBridgeProvenance: true })
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    await session.send([{ type: 'text', text: 'use the desk tool with provenance' }])
    const requested = await tape.until((event) => event.type === 'approval/requested')
    const approval = (requested as Extract<AgentEvent, { type: 'approval/requested' }>).approval
    assert.equal(approval.type, 'permission')
    assert.deepEqual(approval.flowBoardTool, { server: 'harnessdesk', tool: 'mcp__harnessdesk__claim_next' })
    // A Lead's standing rule reads such a request only without facts.
    assert.equal(approval.facts, undefined)
    await session.respondToApproval(approval.id, { type: 'option', optionId: 'yes' })
    await tape.until((event) => event.type === 'turn/completed')
  } finally {
    await runtime.dispose()
  }
})

const askForSkillShell = async (runtime: AcpRuntime) => {
  await runtime.start()
  const tape = record(runtime)
  const session = await runtime.createSession({ cwd: '/tmp/w' })
  await session.send([{ type: 'text', text: 'run the skill shell line' }])
  const requested = await tape.until((event) => event.type === 'approval/requested')
  const approval = (requested as Extract<AgentEvent, { type: 'approval/requested' }>).approval
  await session.respondToApproval(approval.id, { type: 'option', optionId: 'yes' })
  await tape.until((event) => event.type === 'turn/completed')
  return approval
}

test('a skill shell command from a shipped bridge is presented as the skill\'s, with the skill and the command as facts', async () => {
  const runtime = new AcpRuntime({ id: 'fake-acp', name: 'Fake ACP Agent', command: process.execPath, args: [FAKE], trustsBridgeProvenance: true })
  try {
    const approval = await askForSkillShell(runtime)
    assert.equal(approval.type, 'permission')
    if (approval.type !== 'permission') return
    assert.equal(approval.summary, 'Run a command for the skill \u201cnotes\u201d?')
    assert.deepEqual(approval.facts, [{ label: 'Skill', value: 'notes' }, { label: 'Command', value: 'git log -1' }])
  } finally {
    await runtime.dispose()
  }
})

test('a skill shell claim from a peer that is not a shipped bridge earns no facts', async () => {
  const runtime = make()
  try {
    const approval = await askForSkillShell(runtime)
    assert.equal(approval.type, 'permission')
    if (approval.type !== 'permission') return
    assert.equal(approval.facts, undefined)
    assert.equal(approval.summary, 'Run a command for the skill \u201cnotes\u201d')
  } finally {
    await runtime.dispose()
  }
})

for (const [label, toolCall, asks, more] of [
  ['a shell command', { toolCallId: 'tc-run', title: '`npm test`', kind: 'execute', rawInput: { command: 'npm test' } }, 'command'],
  ['a wider sandbox', { toolCallId: 'tc-wide', title: 'Write outside the workspace', kind: 'other' }, undefined],
  // A command that asks to escalate is a wider grant, whatever its kind says:
  // "Run this command?" would understate it.
  ['a command that escalates', { toolCallId: 'tc-escalate', title: 'Escalate to run `npm publish`', kind: 'execute', rawInput: { command: 'npm publish' } }, undefined],
  ['a command outside the sandbox', { toolCallId: 'tc-unsandboxed', title: '`curl example.com`', kind: 'execute', rawInput: { command: ['curl', 'example.com'], sandbox_permissions: 'require_escalated', justification: 'needs the network' } }, undefined, ['Sandbox permissions: require_escalated', 'Justification: needs the network']],
  ['a command with full access', { toolCallId: 'tc-full', title: '`rm -rf build`', kind: 'execute', rawInput: { command: 'rm -rf build', reason: 'Needs full access to the disk' } }, undefined, ['Reason: Needs full access to the disk']],
  ['an execute call with no command', { toolCallId: 'tc-empty', title: 'Run something', kind: 'execute', rawInput: {} }, undefined],
  // Leaving plan mode is a review of the plan, titled as one (#2383).
  ['a plan to approve', { toolCallId: 'tc-plan', title: 'Approve Plan', kind: 'switch_mode', rawInput: { plan: '1. Add a cart page' } }, 'plan'],
] as const) {
  test(`a permission for ${label} ${asks === 'command' ? 'asks to run a command' : asks === 'plan' ? 'asks to approve a plan' : 'stays a grant of access'}`, async () => {
    const runtime = make()
    await runtime.start()
    const tape = record(runtime)
    try {
      const session = await runtime.createSession({ cwd: '/tmp/w' })
      await session.send([{ type: 'text', text: `ceiling permission ${JSON.stringify(toolCall)}` }])
      const requested = await tape.until((event) => event.type === 'approval/requested')
      const approval = (requested as Extract<AgentEvent, { type: 'approval/requested' }>).approval
      assert.equal(approval.type, 'permission')
      if (approval.type !== 'permission') return
      // The dialog titles a command "Run this command?"; only a request that
      // widens what the agent may do keeps "Grant additional access?".
      assert.equal(approval.asks, asks)
      assert.equal(approval.summary, toolCall.title)
      // One that asks for more says what it asks for, where its sentence does not.
      assert.deepEqual(approval.facts?.map(({ label, value }) => `${label}: ${value}`), more)
      await session.respondToApproval(approval.id, { type: 'option', optionId: 'yes' })
      await tape.until((event) => event.type === 'turn/completed')
    } finally {
      await runtime.dispose()
    }
  })
}

/** The permission approvals one turn's requests make, each answered Allow once in order; a `{ notice }` entry is a tool notice, not a request. */
const permissionsFor = async (sequence: readonly object[], cwd = '/tmp/w') => {
  const toolCalls = sequence.filter((entry) => !('notice' in entry))
  const runtime = make()
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd })
    await session.send([{ type: 'text', text: `ceiling permissions ${JSON.stringify(sequence)}` }])
    const approvals: Extract<Approval, { type: 'permission' }>[] = []
    for (let index = 0; index < toolCalls.length; index++) {
      const requested = await tape.until((event) => event.type === 'approval/requested' && !approvals.some((one) => one.id === event.approval.id))
      const approval = (requested as Extract<AgentEvent, { type: 'approval/requested' }>).approval
      assert.equal(approval.type, 'permission')
      if (approval.type !== 'permission') throw new Error('not a permission')
      approvals.push(approval)
      await session.respondToApproval(approval.id, { type: 'option', optionId: 'yes' })
    }
    await tape.until((event) => event.type === 'turn/completed')
    return approvals
  } finally {
    await runtime.dispose()
  }
}

test('a command permission carries the line as the agent sent it, line breaks and all, beside a summary that stays the title', async () => {
  const line = 'git add -A &&\n  git commit -m "Ship it"'
  const [approval] = await permissionsFor([{ toolCallId: 'tc-lines', title: 'Commit the change', kind: 'execute', rawInput: { command: line } }])
  assert.equal(approval!.asks, 'command')
  assert.equal(approval!.command, line)
  // Policy, a Lead and the phone still read the summary, and there are no facts.
  assert.equal(approval!.summary, 'Commit the change')
  assert.equal(approval!.facts, undefined)
  assert.equal(approval!.cwd, '/tmp/w')
})

test('a request to edit, delete or move that names no file says that it does not', async () => {
  const [bare, later, named, board, other, gone, moved, goneLater, goneNamed, movedNamed, issue] = await permissionsFor([
    { toolCallId: 'tc-bare', title: 'Edit a file', kind: 'edit' },
    { notice: { toolCallId: 'tc-later', title: 'Edit', kind: 'edit' } }, { toolCallId: 'tc-later', title: 'Edit a file' },
    { toolCallId: 'tc-named', title: 'Edit a file', kind: 'edit', rawInput: { file_path: 'a.ts', old_string: 'a', new_string: 'b' } },
    { toolCallId: 'tc-board', title: 'notes__edit_page', kind: 'edit', rawInput: { page: 'Plan' } },
    { toolCallId: 'tc-other', title: 'Write outside the workspace', kind: 'other' },
    { toolCallId: 'tc-gone', title: 'Delete a file', kind: 'delete' }, { toolCallId: 'tc-moved', title: 'Move a file', kind: 'move' },
    { notice: { toolCallId: 'tc-gone-later', title: 'Delete', kind: 'delete' } }, { toolCallId: 'tc-gone-later', title: 'Delete a file' },
    { toolCallId: 'tc-gone-named', title: 'Delete a file', kind: 'delete', locations: [{ path: 'old.ts' }] },
    { toolCallId: 'tc-moved-named', title: 'Move a file', kind: 'move', locations: [{ path: 'old.ts' }, { path: 'new.ts' }] },
    { toolCallId: 'tc-issue', title: 'tracker__delete_issue', kind: 'delete', rawInput: { issue: '12' } },
  ])
  // Another input beside it names no file either.
  assert.deepEqual([bare, later, named, board, other].map(one => one!.unsaid), [true, true, undefined, true, undefined])
  assert.deepEqual([gone, moved, goneLater, goneNamed, movedNamed, issue].map(one => one!.unsaid), [true, true, true, undefined, undefined, true])
  assert.deepEqual(board!.facts, [{ label: 'Page', value: 'Plan' }])
  // A repeat by its ID alone is still the same edit.
  const [, again] = await permissionsFor([{ toolCallId: 'tc-again', title: 'Edit a file', kind: 'edit' }, { toolCallId: 'tc-again', title: 'Edit a file' }])
  assert.equal(again!.unsaid, true)
})

test('a command longer than a card shows is said to be too long, not to be missing', async () => {
  const run = (command: string) => ({ toolCallId: `run-${command.length}`, kind: 'execute', title: 'Run the generated script', rawInput: { command } })
  const [whole, long] = await permissionsFor([run('x'.repeat(65_536)), run('x'.repeat(65_537))])
  assert.deepEqual([whole!.asks, whole!.command?.length, whole!.commandTooLong, whole!.unsaid], ['command', 65_536, undefined, undefined])
  assert.deepEqual([long!.asks, long!.command, long!.commandTooLong, long!.unsaid], ['command', undefined, true, undefined])
})

test('a request to run a command that does not carry it says that it does not', async () => {
  const [bare, quoted, again, server, wider, widerSaid, widerBare] = await permissionsFor([
    { toolCallId: 'tc-run', title: 'Run the deploy script', kind: 'execute' },
    { toolCallId: 'tc-quoted', title: '`npm run dev`', kind: 'execute', rawInput: { description: 'Start it' } },
    { toolCallId: 'tc-run', title: 'Run the deploy script' },
    { toolCallId: 'tc-server', title: 'shell__run_script', kind: 'execute', rawInput: { script: 'deploy' } },
    { toolCallId: 'tc-wider', title: 'Escalate to publish', kind: 'execute', rawInput: { command: 'npm publish' } },
    { toolCallId: 'tc-wider-said', title: 'Escalate to run `npm publish`', kind: 'execute', rawInput: { command: 'npm publish' } },
    { toolCallId: 'tc-wider-bare', title: 'Escalate to publish', kind: 'execute' },
  ])
  assert.deepEqual([bare, quoted, again, server, widerBare].map(one => [one!.unsaid, one!.asks, one!.command]), Array(5).fill(['command', undefined, undefined]))
  // A wider one that does carry its command stays a grant of access, and its card names the command where its sentence does not.
  assert.deepEqual([wider, widerSaid].map(one => [one!.unsaid, one!.asks, one!.facts]), [[undefined, undefined, [{ label: 'Command', value: 'npm publish' }]], [undefined, undefined, undefined]])
})

test('a command that asks for more says that it does and where it runs, or that it does not', async () => {
  const run = { command: 'pnpm test', sandbox_permissions: 'require_escalated' }
  const [bash, home, both, own, first, bare, notice] = await permissionsFor([
    { toolCallId: 'tc-more', title: 'Bash', kind: 'execute', rawInput: { ...run, workdir: 'packages/web' } },
    { toolCallId: 'tc-more-home', title: '`pnpm test`', kind: 'execute', rawInput: { ...run, workdir: '~/web' } },
    { toolCallId: 'tc-more-both', title: 'Bash', kind: 'execute', rawInput: { ...run, workdir: '/tmp/a', cwd: '/tmp/b' } },
    { toolCallId: 'tc-more-own', title: 'Bash', kind: 'execute', rawInput: run },
    // Said only in the title of an earlier request, or of the call's own notice.
    { toolCallId: 'tc-more-title', title: 'Escalate to run `pnpm test`', kind: 'execute', rawInput: { command: 'pnpm test' } }, { toolCallId: 'tc-more-title', title: '`pnpm test`' },
    { notice: { toolCallId: 'tc-more-notice', title: 'Escalate to run it', kind: 'execute', rawInput: { command: 'pnpm test' } } }, { toolCallId: 'tc-more-notice', title: 'Bash' },
  ])
  const said = (one: typeof bash) => [one!.facts?.map(({ label, value }) => `${label}: ${value}`), one!.cwd, one!.unsaid]
  assert.deepEqual(said(bash), [['Command: pnpm test', 'Sandbox permissions: require_escalated', 'Workdir: packages/web'], '/tmp/w/packages/web', undefined])
  // A folder this desk cannot place is not said, as with any other command.
  assert.deepEqual(said(home), [['Sandbox permissions: require_escalated', 'Workdir: ~/web'], undefined, 'input'])
  assert.deepEqual(said(both), [['Command: pnpm test', 'Sandbox permissions: require_escalated', 'Workdir: /tmp/a', 'Cwd: /tmp/b'], undefined, 'input'])
  assert.deepEqual(said(own), [['Command: pnpm test', 'Sandbox permissions: require_escalated'], '/tmp/w', undefined])
  assert.deepEqual([first, bare, notice].map(said), [[undefined, '/tmp/w', undefined], [undefined, '/tmp/w', 'input'], [['Command: pnpm test'], '/tmp/w', 'input']])
})

test('a server’s tool shows everything it is given, and says what its card leaves out', async () => {
  const inputs = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, at) => [`step_${at + 1}`, `do ${at + 1}`]))
  const long = 'word '.repeat(300).trim()
  const ask = (at: number, rawInput: unknown, over: object = {}) => ({ toolCallId: `tc-server-${at}`, title: 'tracker__save_issue', kind: 'other', rawInput, ...over })
  const [plain, parts, seven, twelve, thirteen, fifteen, cut, listed] = await permissionsFor([
    ask(1, { title: 'Fix the cart', priority: 2, notify: false }),
    ask(2, { filter: { state: 'open', labels: ['bug', 'p1'] }, assignee: null, labels: [], options: {}, body: ' ' }),
    ask(3, inputs(7)), ask(4, inputs(12)), ask(5, inputs(13)), ask(6, inputs(15)),
    ask(7, { body: long, rows: [long] }), ask(8, ['a', 'b']),
  ])
  assert.deepEqual(plain!.facts, [{ label: 'Title', value: 'Fix the cart' }, { label: 'Priority', value: '2' }, { label: 'Notify', value: 'false' }])
  assert.deepEqual(parts!.facts, [{ label: 'Filter', value: '{"state":"open","labels":["bug","p1"]}' }, { label: 'Assignee', value: '(none)' }, { label: 'Labels', value: '(empty)' }, { label: 'Options', value: '(empty)' }, { label: 'Body', value: '(empty)' }])
  assert.deepEqual([seven, twelve].map(one => [one!.facts!.length, one!.facts!.at(-1)]), [[7, { label: 'Step 7', value: 'do 7' }], [12, { label: 'Step 12', value: 'do 12' }]])
  assert.deepEqual([thirteen, fifteen].map(one => [one!.facts!.length, one!.facts!.at(-1)]), [
    [13, { label: 'Also', value: '1 more input is not shown here', full: 'Step 13: do 13' }],
    [13, { label: 'Also', value: '3 more inputs are not shown here', full: 'Step 13: do 13\nStep 14: do 14\nStep 15: do 15' }],
  ])
  // A long value is cut on the card, and whole behind it.
  assert.deepEqual(cut!.facts, [{ label: 'Body', value: `${long.slice(0, 500)}…`, full: long }, { label: 'Rows', value: `${JSON.stringify([long]).slice(0, 500)}…`, full: JSON.stringify([long]) }])
  assert.deepEqual(listed!.facts, [{ label: 'Input', value: '["a","b"]' }])
  // The spaces a value begins and ends with are a part of it.
  const [spaced] = await permissionsFor([ask(9, { body: '    first\n    second\n' })])
  assert.deepEqual(spaced!.facts, [{ label: 'Body', value: '    first\n    second\n' }])
  assert.deepEqual([plain, parts, seven, fifteen, cut, listed].map(one => one!.unsaid), Array(6).fill(undefined))
  // Titled as its server and its name, whatever kind it calls itself. A sentence with a colon in it is none.
  const titled = await permissionsFor(['tracker: save_issue', 'plugin_shop_tracker: save-issue', 'save_issue (tracker MCP Server)', 'mcp__tracker__save_issue', 'Fetch: the page', 'Save the issue'].map((title, at) => ask(20 + at, { title: 'Fix the cart' }, { title, kind: 'read' })))
  assert.deepEqual(titled.map(one => one.facts?.length), [1, 1, 1, 1, undefined, undefined])
  // A file it is given is not one it asks to change: limits decline a request by its `File` facts.
  const [file] = await permissionsFor([ask(30, { file: 'a.md', file_2: 'b.md' })])
  assert.deepEqual(file!.facts, [{ label: 'Input file', value: 'a.md' }, { label: 'Input file 2', value: 'b.md' }])
  // Said on the call before the request for it, or on an earlier request, and not only on this one.
  const [noticed, again] = await permissionsFor([
    { notice: { toolCallId: 'tc-noticed', title: 'tracker__save_issue', kind: 'other', rawInput: { title: 'Fix the cart', priority: 2 } } },
    ask(0, undefined, { toolCallId: 'tc-noticed' }), ask(0, { priority: 1 }, { toolCallId: 'tc-noticed' }),
  ])
  assert.deepEqual([noticed, again].map(one => one!.facts), [[{ label: 'Title', value: 'Fix the cart' }, { label: 'Priority', value: '2' }], [{ label: 'Title', value: 'Fix the cart' }, { label: 'Priority', value: '1' }]])
})

test('a tool titled in words shows what it is given, under its sentence', async () => {
  let at = 0
  const words = (title: string | undefined, rawInput: unknown, kind = 'other') => ({ toolCallId: `tc-words-${at++}`, ...(title === undefined ? {} : { title }), ...(kind ? { kind } : {}), rawInput })
  const factsOf = async (...asked: object[]) => (await permissionsFor(asked)).map(one => one.facts?.map(fact => `${fact.label}: ${fact.value}`))
  const input = { title: 'Fix the cart', labels: ['bug'], assignee: null }, shown = ['Title: Fix the cart', 'Labels: ["bug"]', 'Assignee: (none)']
  assert.deepEqual(await factsOf(words('Save an issue', input), words('Save an issue', input, ''), words(undefined, input)), [shown, shown, shown])
  const [other, many] = await permissionsFor([words('Save an issue', input), words('Save an issue', Object.fromEntries(Array.from({ length: 14 }, (_, step) => [`step_${step + 1}`, step])))])
  assert.deepEqual([other!.summary, other!.asks, other!.unsaid], ['Save an issue', undefined, undefined])
  assert.deepEqual([many!.facts?.length, many!.facts?.at(-1)?.value], [13, '2 more inputs are not shown here'])
  // What the sentence ends in is not said twice.
  const page = 'https://example.com/a?b=1'
  assert.deepEqual(await factsOf(
    words(`Fetch ${page}`, { url: page, prompt: 'List the prices' }, 'fetch'), words('Search "red carts"', { query: 'red carts' }, 'fetch'), words('Search "red carts"', { query: 'red carts', allowed_domains: ['example.com'] }, 'fetch'),
    words('Load skill: deploy', { skill: 'deploy', args: '--now' }), words('Fix the cart', { title: 'Fix the cart' }), words(`Open ${page}?`, { url: page }),
  ), [['Prompt: List the prices'], undefined, ['Allowed domains: ["example.com"]'], ['Args: --now'], undefined, undefined])
  // Anything it may mean something else by stays: a part of a longer one, a plain word, a name that says what is done with it, and what stands earlier in it.
  assert.deepEqual(await factsOf(
    words(`Fetch ${page}2`, { url: page }, 'fetch'), words('Delete the issue', { name: 'issue' }), words('Send to: jane', { remove: 'jane' }), words('Go to step: 2', { step: 2 }), words('Rename "b" to "a"', { path: 'b', title: 'c' }), words('Do not fix the cart', { title: 'fix the cart' }),
  ), [[`Address: ${page}`], ['Name: issue'], ['Remove: jane'], ['Step: 2'], ['Path: b', 'Title: c'], ['Title: fix the cart']])
  // Its kind may stand on the call's own notice. One that reads, searches or thinks says it in its sentence.
  const noticed = await permissionsFor([
    { notice: { toolCallId: 'tc-page', title: `Fetch ${page}`, kind: 'fetch' } }, { toolCallId: 'tc-page', title: `Fetch ${page}`, rawInput: { url: page, prompt: 'List the prices' } },
    { notice: { toolCallId: 'tc-read', title: 'Read a.ts', kind: 'read' } }, { toolCallId: 'tc-read', title: 'Read a.ts', rawInput: { file_path: '/tmp/w/a.ts' } },
    words('Find `*.ts`', { pattern: '*.ts' }, 'search'), words('Look around', { prompt: 'Look around the code' }, 'think'), words('Run it', { command: 'npm test' }, 'execute'), words('Edit a file', { file_path: 'a.ts' }, 'edit'),
  ])
  assert.deepEqual(noticed.map(one => one.facts?.map(fact => fact.label)), [['Prompt'], undefined, undefined, undefined, undefined, ['File']])
  // One word is the tool's name, not a sentence: a phone offers no Allow for it.
  assert.deepEqual(await factsOf(words('Monitor', { command: 'npm test' }), words('Look at the picture', { file: '/tmp/a.png' })), [undefined, ['Input file: /tmp/a.png']])
})

test('an agent that writes that it left out a part of an input has not said it', async () => {
  const omitted = '[Payload omitted due to length with parameters: command, body]'
  const [inText, inInput, deep, inTitle, words] = await permissionsFor([
    { toolCallId: 'tc-omitted-1', title: 'publish the notes', kind: 'other', content: [{ type: 'content', content: { type: 'text', text: omitted } }] },
    { toolCallId: 'tc-omitted-2', title: 'tracker__save_issue', kind: 'other', rawInput: { body: omitted } },
    { toolCallId: 'tc-omitted-3', title: 'tracker__save_issue', kind: 'other', rawInput: { issue: { body: ['[content truncated]'] } } },
    { toolCallId: 'tc-omitted-4', title: `save_issue(body: ${omitted})`, kind: 'other' },
    { toolCallId: 'tc-omitted-5', title: 'tracker__save_issue', kind: 'other', rawInput: { body: 'The list is truncated [see below], and the total was omitted.' } },
  ])
  assert.deepEqual([inText, inInput, deep, inTitle, words].map(one => one!.unsaid), ['input', 'input', 'input', 'input', undefined])
  assert.equal(inText!.reason, omitted)
  // A command and a change say so as well. The words of a change itself can hold such a mark, and are on its card.
  const edit = { toolCallId: 'tc-omitted-10', title: 'Edit a.ts', kind: 'edit' }
  const more = await permissionsFor([
    { toolCallId: 'tc-omitted-6', title: 'Bash', kind: 'execute', rawInput: { command: 'npm test', env: omitted } }, { toolCallId: 'tc-omitted-7', title: 'Bash', kind: 'execute', rawInput: { command: `npm test ${omitted}` } },
    { toolCallId: 'tc-omitted-8', title: 'Escalate to run it', kind: 'execute', rawInput: { command: 'npm test', env: omitted } }, { toolCallId: 'tc-omitted-9', title: 'Bash', kind: 'execute', rawInput: { env: omitted } },
    { ...edit, rawInput: { file_path: 'a.ts', old_string: 'a', new_string: 'b', note: omitted } }, { ...edit, toolCallId: 'tc-omitted-11', rawInput: { file_path: 'a.ts', content: omitted } }, { ...edit, toolCallId: 'tc-omitted-12', rawInput: { file_path: 'a.ts', edits: [{ old_string: 'a', new_string: omitted }] } },
    { ...edit, toolCallId: 'tc-omitted-13', rawInput: { file_path: 'a.ts', old_string: 'a', new_string: "say('[output truncated]')" } }, { ...edit, toolCallId: 'tc-omitted-14', content: [{ type: 'content', content: { type: 'text', text: omitted } }], rawInput: { file_path: 'a.ts' } },
    // The mark is all there is of the command, or stands in the reason.
    { toolCallId: 'tc-omitted-15', title: 'Run a command', kind: 'execute', rawInput: { command: '[Payload omitted due to length]' } }, { toolCallId: 'tc-omitted-16', title: 'Bash', kind: 'execute', content: [{ type: 'content', content: { type: 'text', text: omitted } }], rawInput: { command: 'npm test' } },
  ])
  assert.deepEqual(more.map(one => one.unsaid), ['input', 'input', 'input', 'command', 'input', 'input', 'input', undefined, 'input', 'input', 'input'])
})

test('a permission that is not only a command carries no line', async () => {
  const [approval] = await permissionsFor([{ toolCallId: 'tc-escalate', title: 'Escalate to run `npm publish`', kind: 'execute', rawInput: { command: 'npm publish' } }])
  assert.equal(approval!.asks, undefined)
  assert.equal(approval!.command, undefined)
})

for (const [label, rawInput, cwd] of [
  ['an absolute workdir', { command: 'git status', workdir: '/tmp/sibling' }, '/tmp/sibling'],
  ['a relative workdir, from the session folder', { command: 'git status', workdir: '../sibling' }, '/tmp/sibling'],
  ['a workdir with the same cwd beside it', { command: 'git status', workdir: '/tmp/sibling', cwd: '/tmp/sibling' }, '/tmp/sibling'],
  ['a workdir under the agent\'s own home', { command: 'git status', workdir: '~/elsewhere' }, undefined],
  ['a workdir and a cwd that disagree', { command: 'git status', workdir: '/tmp/sibling', cwd: '/tmp/w' }, undefined],
  ['a cwd and no workdir', { command: 'git status', cwd: '/tmp/other' }, '/tmp/other'],
  ['a relative cwd, from the session folder', { command: 'git status', cwd: 'packages/web' }, '/tmp/w/packages/web'],
  ['a cwd under the agent\'s own home', { command: 'git status', cwd: '~/elsewhere' }, undefined],
  ['an empty cwd', { command: 'git status', cwd: '' }, '/tmp/w'],
] as const) {
  test(`a command permission runs where the agent says: ${label}`, async () => {
    const [approval] = await permissionsFor([{ toolCallId: 'tc-folder', title: 'git status', kind: 'execute', rawInput }])
    assert.equal(approval!.asks, 'command')
    // A folder the desk cannot place is left unsaid rather than shown as the session's.
    assert.equal(approval!.cwd, cwd)
  })
}

test('a later permission request on the same call that leaves its input out keeps the line and folder the first one sent', async () => {
  const [first, second] = await permissionsFor([
    { toolCallId: 'tc-again', title: 'Check status', kind: 'execute', rawInput: { command: 'git status', workdir: '/tmp/sibling' } },
    { toolCallId: 'tc-again', title: 'Check status' },
  ])
  for (const approval of [first!, second!]) {
    assert.equal(approval.asks, 'command')
    assert.equal(approval.command, 'git status')
    assert.equal(approval.cwd, '/tmp/sibling')
  }
})

test('a request\'s input is newer than the tool notice before it, and a bare repeat keeps the request\'s', async () => {
  const [first, second] = await permissionsFor([
    { notice: { toolCallId: 'tc-newer', title: 'Check status', kind: 'execute', rawInput: { command: 'git status', workdir: '/tmp/old' } } },
    { toolCallId: 'tc-newer', title: 'Check status', kind: 'execute', rawInput: { command: 'git status --short', workdir: '/tmp/new' } },
    { toolCallId: 'tc-newer', title: 'Check status' },
  ])
  for (const approval of [first!, second!]) {
    assert.equal(approval.command, 'git status --short')
    assert.equal(approval.cwd, '/tmp/new')
  }
})

test('a request that leaves its kind to the tool notice is remembered as that kind, for a bare repeat', async () => {
  const [first, second] = await permissionsFor([
    { notice: { toolCallId: 'tc-inherit', title: 'Check status', kind: 'execute', rawInput: { command: 'git status', workdir: '/tmp/old' } } },
    { toolCallId: 'tc-inherit', title: 'Check status', rawInput: { command: 'git status --short', workdir: '/tmp/new' } },
    { toolCallId: 'tc-inherit', title: 'Check status' },
  ])
  for (const approval of [first!, second!]) {
    assert.equal(approval.command, 'git status --short')
    assert.equal(approval.cwd, '/tmp/new')
  }
})

test('a repeat that sends part of its input, then a bare one, both keep what the first request sent', async () => {
  const approvals = await permissionsFor([
    { toolCallId: 'tc-part', title: 'Check status', kind: 'execute', rawInput: { command: 'git status', workdir: '/tmp/sibling' } },
    { toolCallId: 'tc-part', title: 'Check status', rawInput: { command: 'git status --short' } },
    { toolCallId: 'tc-part', title: 'Check status' },
  ])
  assert.deepEqual(approvals.map((one) => [one.command, one.cwd]), [
    ['git status', '/tmp/sibling'],
    ['git status --short', '/tmp/sibling'],
    ['git status --short', '/tmp/sibling'],
  ])
})

test('a tool notice after a request is newer than it, for a bare repeat', async () => {
  const [first, second] = await permissionsFor([
    { toolCallId: 'tc-later', title: 'Check status', kind: 'execute', rawInput: { command: 'git status', workdir: '/tmp/old' } },
    { notice: { toolCallId: 'tc-later', title: 'Check status', kind: 'execute', rawInput: { command: 'git status --short', workdir: '/tmp/new' } } },
    { toolCallId: 'tc-later', title: 'Check status' },
  ])
  assert.equal(first!.cwd, '/tmp/old')
  assert.equal(second!.command, 'git status --short')
  assert.equal(second!.cwd, '/tmp/new')
})

test('a later permission request on the same call keeps an escalation the first one said only in its title', async () => {
  const [first, second] = await permissionsFor([
    { toolCallId: 'tc-wider', title: 'Escalate to run `npm publish`', kind: 'execute', rawInput: { command: 'npm publish' } },
    { toolCallId: 'tc-wider', title: '`npm publish`' },
  ])
  // "Run this command?" would understate either one.
  for (const approval of [first!, second!]) {
    assert.equal(approval.asks, undefined)
    assert.equal(approval.command, undefined)
  }
})

test('a later permission request on the same call that names another kind does not keep the earlier line', async () => {
  const [, second] = await permissionsFor([
    { toolCallId: 'tc-switch', title: 'Check status', kind: 'execute', rawInput: { command: 'git status' } },
    { toolCallId: 'tc-switch', title: 'Read the notes', kind: 'read' },
  ])
  assert.equal(second!.asks, undefined)
  assert.equal(second!.command, undefined)
  assert.equal(second!.cwd, '/tmp/w')
})

test('what one call\'s permission said is not borrowed by another call', async () => {
  const [, second] = await permissionsFor([
    { toolCallId: 'tc-one', title: 'Check status', kind: 'execute', rawInput: { command: 'git status' } },
    { toolCallId: 'tc-two', title: 'Run something' },
  ])
  assert.equal(second!.asks, undefined)
  assert.equal(second!.command, undefined)
})

test('a permission request with null/non-object blocks in content does not throw and becomes an approval', async () => {
  const runtime = make()
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    await session.send([{ type: 'text', text: 'use tool with malformed content' }])
    const requested = await tape.until((event) => event.type === 'approval/requested')
    const approval = (requested as Extract<AgentEvent, { type: 'approval/requested' }>).approval
    assert.equal(approval.type, 'permission')
    assert.equal(approval.summary, 'poke_with_null_block')
    assert.equal(approval.reason, 'reason despite null block')
    await session.respondToApproval(approval.id, { type: 'option', optionId: 'yes' })
    const completed = await tape.until((event) => event.type === 'turn/completed')
    const turn = (completed as Extract<AgentEvent, { type: 'turn/completed' }>).turn
    assert.equal(turn.status, 'completed')
  } finally {
    await runtime.dispose()
  }
})

test('a tool_call_update with null or malformed content blocks does not crash the host', async () => {
  const runtime = make()
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    await session.send([{ type: 'text', text: 'tool update with null content' }])
    const completed = await tape.until((event) => event.type === 'turn/completed')
    const turn = (completed as Extract<AgentEvent, { type: 'turn/completed' }>).turn
    assert.equal(turn.status, 'completed')
    const tool = turn.items.find((item) => item.type === 'toolCall')
    assert.ok(tool && tool.type === 'toolCall' && tool.status === 'completed')
  } finally {
    await runtime.dispose()
  }
})

test('interrupt cancels a slow turn as interrupted, not failed', async () => {
  const runtime = make()
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    await session.send([{ type: 'text', text: 'slow' }])
    await new Promise((resolve) => setTimeout(resolve, 100))
    await session.interrupt()
    const completed = await tape.until((event) => event.type === 'turn/completed')
    assert.equal((completed as Extract<AgentEvent, { type: 'turn/completed' }>).turn.status, 'interrupted')
  } finally {
    await runtime.dispose()
  }
})

/**
 * The splice that put an agent's answer in a room twice.
 *
 * ACP's `session/update` names a session and not a prompt, so two prompts in
 * flight are unattributable: the second `send` overwrote the one turn slot,
 * stranded the first turn `inProgress` for ever, and folded both answers into
 * the newest turn's single message item — end to end, no separator. The room
 * shows the last thing a woken conversation said, so it showed both.
 *
 * A turn in flight and a second send is all it takes, which is a room post and
 * a prompt typed in the same second.
 */
test('one prompt at a time: a second send is refused, never spliced onto the turn in flight', async () => {
  const runtime = make()
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    // `slow` holds its turn open until something interrupts it.
    await session.send([{ type: 'text', text: 'slow' }])
    await tape.until((event) => event.type === 'turn/started')

    await assert.rejects(
      () => session.send([{ type: 'text', text: 'hello there' }]),
      /still working on the last message/,
    )
    // Refused before the wire: no second turn to strand, and nothing of the
    // second prompt for the first turn's message to absorb.
    assert.equal(
      tape.events.filter((event) => event.type === 'turn/started').length,
      1,
      'the refused prompt started no turn',
    )

    await session.interrupt()
    const completed = await tape.until((event) => event.type === 'turn/completed')
    const turn = (completed as Extract<AgentEvent, { type: 'turn/completed' }>).turn
    assert.equal(turn.status, 'interrupted')
    const said = turn.items
      .filter((item) => item.type === 'assistantMessage')
      .map((item) => (item.type === 'assistantMessage' ? item.text : ''))
      .join('')
    assert.ok(!said.includes('hearing: hello there'), `one turn, one answer: ${JSON.stringify(said)}`)
    assert.equal(
      tape.events.filter((event) => event.type === 'turn/completed').length,
      1,
      'the turn that was in flight is the one that ended',
    )
  } finally {
    await runtime.dispose()
  }
})

test('an agent dying mid-turn fails the turn cleanly — never hangs', async () => {
  const runtime = make()
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    await session.send([{ type: 'text', text: 'slow' }])
    await new Promise((resolve) => setTimeout(resolve, 100))
    // Kill the agent out from under the adapter.
    runtime.connection.kill()
    const completed = await tape.until((event) => event.type === 'turn/completed')
    const turn = (completed as Extract<AgentEvent, { type: 'turn/completed' }>).turn
    assert.equal(turn.status, 'failed')
    assert.ok(turn.error, 'the turn carries why')
    assert.equal(turn.error?.code, 'runtimeUnavailable', 'and what kind of failure it was')
    assert.equal(typeof turn.durationMs, 'number', 'a failed live turn still carries its wall time')
    assert.equal(runtime.health().state, 'unavailable')
  } finally {
    await runtime.dispose()
  }
})

test('a provider that rejects the configured API key leaves a readable sign-in action', async () => {
  const runtime = make()
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    await session.send([{ type: 'text', text: 'use the rejected key' }])
    const completed = await tape.until((event) => event.type === 'turn/completed')
    const { error } = (completed as Extract<AgentEvent, { type: 'turn/completed' }>).turn
    assert.equal(error?.code, 'auth')
    assert.equal(error.message, 'The provider rejected the configured API key.')
  } finally {
    await runtime.dispose()
  }
})

test('a model refused by provider policy records the selected model and a readable reason', async () => {
  const runtime = make()
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    const knownModel = session.settings().model
    assert.ok(knownModel)
    await session.send([{ type: 'text', text: 'use a model blocked by data policy' }])
    const event = await tape.until((entry) => entry.type === 'turn/completed')
    const { turn } = event as Extract<AgentEvent, { type: 'turn/completed' }>
    assert.equal(turn.model, knownModel)
    assert.equal(turn.status, 'failed')
    assert.equal(turn.error?.code, 'modelUnavailable')
    assert.equal(turn.error?.message, 'This model is not available to your account.')
    assert.match(turn.error?.providerReason ?? '', /current data policy/)
    assert.doesNotMatch(JSON.stringify(turn.error), /https:\/\/|400|Internal error/)
  } finally {
    await runtime.dispose()
  }
})

test('a spent window fails the turn as a limit and carries the reset its refusal states (#2331)', async () => {
  const runtime = make()
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    const before = Date.now()
    await session.send([{ type: 'text', text: 'spend the window' }])
    const completed = await tape.until((event) => event.type === 'turn/completed')
    const turn = (completed as Extract<AgentEvent, { type: 'turn/completed' }>).turn
    assert.equal(turn.status, 'failed')
    assert.equal(turn.error?.code, 'credits')
    const resetsAt = turn.error?.resetsAt ?? 0
    assert.ok(resetsAt >= before + 6_840_000 && resetsAt <= Date.now() + 6_840_000, `the stated reset, ${resetsAt}`)
    // The refusal is a provider's JSON under "Internal error": the turn says it in the host's words instead (#2317).
    assert.match(turn.error?.message ?? '', /reached its usage limit\.$/)
    assert.doesNotMatch(turn.error?.message ?? '', /Internal error|GoUsageLimitError|[{}]/)
  } finally {
    await runtime.dispose()
  }
})

for (const field of ['message', 'details']) for (const reset of ['relative', 'absolute']) {
  test(`a top-level ${field} preserves a sibling ${reset} reset through the transport`, async () => {
    const runtime = make()
    await runtime.start()
    const tape = record(runtime)
    try {
      const session = await runtime.createSession({ cwd: '/tmp/w' })
      const before = Date.now()
      await session.send([{ type: 'text', text: `spend the window top-level ${field} ${reset} reset` }])
      const completed = await tape.until(event => event.type === 'turn/completed')
      const turn = (completed as Extract<AgentEvent, { type: 'turn/completed' }>).turn
      assert.equal(turn.error?.code, 'credits')
      assert.ok((turn.error?.resetsAt ?? 0) >= before + 6_840_000)
      assert.ok((turn.error?.resetsAt ?? Infinity) <= Date.now() + 6_840_000)
      assert.match(turn.error?.message ?? '', /reached its usage limit\.$/)
    } finally {
      await runtime.dispose()
    }
  })
}

test('the client declines fs and terminal, and the agent can tell', async () => {
  // The fake refuses any client that offers fs or terminal capabilities, so
  // this passing start IS the proof of the refusals, from both sides of the wire.
  const runtime = make()
  await runtime.start()
  assert.equal(runtime.health().state, 'ready')
  await runtime.dispose()
})

test('a stored conversation survives the agent and this process', async (t) => {
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'hd-acp-store-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = join(dir, 'store.json')
  const withStore = (): AcpRuntime =>
    new AcpRuntime({
      id: 'fake-acp',
      name: 'Fake ACP Agent',
      command: process.execPath,
      args: [FAKE],
      env: { FAKE_ACP_STORE: store },
    })

  const first = withStore()
  await first.start()
  const tapeA = record(first)
  let sessionId: string
  try {
    // A real folder: a stored conversation can only be reopened where it ran.
    const session = await first.createSession({ cwd: dir })
    sessionId = String(session.id)
    // Three blocks — a context chip, an image, and the ask — the way the
    // composer sends them.
    await session.send([
      { type: 'text', text: wrapContext('x', 'ctx') },
      { type: 'image', url: 'data:image/png;base64,AAAA', name: 'dot.png' },
      { type: 'text', text: 'remember me' },
    ])
    await tapeA.until((event) => event.type === 'turn/completed')
  } finally {
    await first.dispose() // the agent process dies with it
  }

  const second = withStore()
  await second.start()
  try {
    assert.equal(second.info.capabilities.listHistory, true)
    const listed = await second.listSessions()
    const row = listed.data.find((entry) => String(entry.id) === sessionId)
    assert.ok(row, 'the stored conversation is listed by a fresh process')
    assert.match(row.title ?? '', /remember me/)

    // Reading loads it: the transcript is there, and the session takes turns.
    const read = await second.readSession(row.id)
    assert.equal(read.turns.length, 1, 'one prompt is one turn, however many blocks it had')
    const user = read.turns[0]!.items.find((item) => item.type === 'userMessage')
    assert.ok(user, 'the replayed turn carries the original user message')
    assert.equal(user.type === 'userMessage' ? user.content.length : 0, 2, 'the envelope is removed; image and typed ask remain')
    assert.deepEqual(user.type === 'userMessage' ? user.context : [], [{ label: 'x', text: 'ctx' }])
    // The image comes back as the bytes that were sent, renderable again —
    // the name was never the agent's to keep.
    assert.deepEqual(user.type === 'userMessage' ? user.content.find((part) => part.type === 'image') : null, {
      type: 'image',
      url: 'data:image/png;base64,AAAA',
    })
    assert.ok(read.turns[0]!.items.some((item) => item.type === 'assistantMessage'), 'and the answer')
  } finally {
    await second.dispose()
  }
})

test("a client's own wrapper comes back folded beside the words, not inside them", async (t) => {
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'hd-acp-envelope-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = join(dir, 'store.json')
  const withStore = (): AcpRuntime =>
    new AcpRuntime({
      id: 'fake-acp',
      name: 'Fake ACP Agent',
      command: process.execPath,
      args: [FAKE],
      env: { FAKE_ACP_STORE: store },
    })

  // Verbatim from a transcript on disk: what Claude Code's desktop app pins
  // to a screenshot someone drew on, inside the message it stores as theirs.
  const annotation =
    "<preview-annotation-context>The attached image is a screenshot of the Browser pane's page with the user's freehand annotations drawn on top. Use the Claude_Browser tools to inspect or interact with the live page.</preview-annotation-context>"

  const first = withStore()
  await first.start()
  const tape = record(first)
  let sessionId: string
  try {
    const session = await first.createSession({ cwd: dir })
    sessionId = String(session.id)
    await session.send([
      { type: 'text', text: `${annotation}\n\ntoo big …` },
      { type: 'image', url: 'data:image/png;base64,AAAA', name: 'shot.png' },
      { type: 'text', text: '<context source="Git">\nOn branch main\n</context>\n\nFix the stale branch filter.' },
    ])
    await tape.until((event) => event.type === 'turn/completed')
  } finally {
    await first.dispose()
  }

  const second = withStore()
  await second.start()
  try {
    const listed = await second.listSessions()
    const row = listed.data.find((entry) => String(entry.id) === sessionId)
    assert.ok(row, 'the conversation is there to reopen')
    const read = await second.readSession(row.id)
    const user = read.turns[0]!.items.find((item) => item.type === 'userMessage')
    assert.ok(user, 'the replayed turn carries the user message')
    const content = user.type === 'userMessage' ? user.content : []
    const context = user.type === 'userMessage' ? user.context ?? [] : []
  // The bubble is what the person typed; the picture is still beside it, and
  // both the client's annotation and the desk's Git envelope are rows of their own.
    assert.deepEqual(content[0], { type: 'text', text: 'too big …' })
    assert.deepEqual(content[2], { type: 'text', text: 'Fix the stale branch filter.' })
    assert.equal(content.length, 3, 'both typed sentences and the image remain')
    assert.equal(context.length, 2)
    assert.equal(context[0]?.label, 'Annotated screenshot')
    assert.match(context[0]?.text ?? '', /freehand annotations/, 'folded whole, not summarised away')
    assert.deepEqual(context[1], { label: 'Git', text: 'On branch main' })
  } finally {
    await second.dispose()
  }
})

test('the catalogue is the agent\'s models, each with the levels it declared', async () => {
  const runtime = make()
  await runtime.start()
  try {
    // Nobody has opened a conversation: ACP declares models per session, so
    // the catalogue is what the draft probe hears — and it is heard here.
    const models = await runtime.listModels()
    assert.deepEqual(
      models.map((model) => model.id),
      ['small', 'large'],
    )
    const small = models.find((model) => model.id === 'small')
    const large = models.find((model) => model.id === 'large')
    assert.equal(small?.isDefault, true, 'the model the agent started on is the default')
    assert.equal(large?.description, 'Slower, wiser.')
    // `small` says nothing of its own, so the session's thought-level option
    // answers for it — without the choice that only means "leave it alone".
    // Marked shared (#1013): a caller must not refuse an effort against this
    // list, since it is only known to be true of whatever model the probe
    // itself was actually on, not necessarily `small`.
    assert.deepEqual(small?.reasoningLevels, [
      { id: 'brief', label: 'Brief' },
      { id: 'long', label: 'Long' },
    ])
    assert.equal(small?.reasoningLevelsShared, true)
    // `large` names its own, and they win — never marked shared.
    assert.deepEqual(large?.reasoningLevels, [
      { id: 'brief', label: 'Brief' },
      { id: 'long', label: 'Long' },
      { id: 'eternal', label: 'Eternal' },
    ])
    assert.equal(large?.reasoningLevelsShared, undefined)
    // A draft pick moves the probe's model; the agent's default does not move.
    await runtime.defaultSessionOptions('/tmp/acp-catalog', { model: 'large' })
    const after = await runtime.listModels()
    assert.equal(after.find((model) => model.id === 'small')?.isDefault, true)
  } finally {
    await runtime.dispose()
  }
})

/*
 * Two questions about the catalogue, with different answers when it could not
 * be read. The picker's — what is there to draw — is answered with what is
 * known, which is nothing, exactly as it always was. A seating's — does this
 * agent offer that model — must not take "could not say" for "offers none",
 * so `knownModels` answers null until the agent has declared its models once.
 */

test('a catalogue the agent never managed to declare is unknown, though the picker still draws it empty', async () => {
  // Every conversation this agent is asked to open fails, the draft probe included.
  const runtime = make({ FAKE_ACP_SERVER_ERROR: '1' })
  await runtime.start()
  try {
    assert.deepEqual(await runtime.listModels(), [], 'the picker is answered as it always was')
    const asked: AgentRuntime = runtime
    assert.equal(await asked.knownModels?.(), null, 'and a seating is told nothing is known')
  } finally {
    await runtime.dispose()
  }
})

test('an agent waited for in vain is not waited for again, and is asked afresh after a sign-in or a restart', async t => {
  let probes = 0
  const logger = { debug: (message: string) => { if (message.includes('would not open a probe')) probes += 1 }, info() {}, warn() {}, error() {} }
  const runtime: AgentRuntime = new AcpRuntime({
    id: 'fake-acp', name: 'Fake ACP Agent', command: process.execPath, args: [FAKE], env: { FAKE_ACP_SERVER_ERROR: '1', FAKE_ACP_SLOW_OPEN_MS: '1100' }, logger,
  })
  await runtime.start()
  try {
    assert.equal(await runtime.knownModels?.(), null)
    assert.equal(await runtime.knownModels?.(), null)
    assert.deepEqual(await runtime.listModels(), [])
    assert.equal(probes, 1, 'one failed opening answers the asks right after it')
    ;(runtime as AcpRuntime).emit({ type: 'account/changed', runtime: runtime.info.id })
    assert.equal(await runtime.knownModels?.(), null)
    assert.equal(probes, 2, 'another account is asked for itself')
    await runtime.start()
    assert.equal(await runtime.knownModels?.(), null)
    assert.equal(probes, 3, 'a new process is asked again')
    const now = Date.now
    t.mock.method(Date, 'now', () => now() + 61_000)
    const from = performance.now()
    assert.equal(await runtime.knownModels?.(), null)
    assert.ok(performance.now() - from < 900, 'a minute later it is asked behind the answer')
    for (let i = 0; i < 100 && probes < 4; i++) await new Promise(resolve => setTimeout(resolve, 50))
    assert.equal(probes, 4)
  } finally {
    await runtime.dispose()
  }
})

test('a catalogue the agent declared is known — and one that declares no models is known to have none', async () => {
  const declared: AgentRuntime = make()
  const none: AgentRuntime = new AcpRuntime({
    id: 'variant',
    name: 'Variant',
    command: process.execPath,
    args: [fileURLToPath(new URL('./fixtures/variant-acp-agent.mjs', import.meta.url))],
    env: { VARIANT_NO_MODELS: '1' },
  })
  await Promise.all([declared.start(), none.start()])
  try {
    assert.deepEqual((await declared.knownModels?.())?.map((model) => model.id), ['small', 'large'])
    assert.deepEqual(await none.knownModels?.(), [], 'it opened a conversation and named no model: that is an answer')
    assert.deepEqual(await none.listModels(), [])
  } finally {
    await Promise.all([declared.dispose(), none.dispose()])
  }
})

test('two questions about a draft on the same tick open one probe, not two', async () => {
  // The composer asking what a draft would start with, and the settings
  // screen asking the same, arrive together — and on start the adapter is
  // already opening a probe of its own to see whether tools reach the agent.
  // Each open that loses this race used to become a registered session that
  // nothing would ever prompt or name: an "Untitled session" in the agent's
  // list, one per race, for the life of the process.
  const runtime = make()
  await runtime.start()
  try {
    const [first, second] = await Promise.all([
      runtime.defaultSessionOptions('/tmp/acp-probe'),
      runtime.defaultSessionOptions('/tmp/acp-probe', { model: 'large' }),
    ])
    assert.deepEqual(
      first.map((option) => option.id),
      second.map((option) => option.id),
      'both callers were answered by the same session',
    )
    const listed = await runtime.listSessions()
    assert.deepEqual(listed.data, [], 'and there is exactly one probe to hide')
  } finally {
    await runtime.dispose()
  }
})

test("the agent's own commands are its skills, listed but not switchable", async () => {
  const runtime = make()
  await runtime.start()
  try {
    assert.equal(runtime.info.capabilities.skills, false, 'nothing has been declared yet')
    const skills = await runtime.listSkills()
    assert.deepEqual(
      skills.map((skill) => skill.name),
      ['forget', 'rehearse'],
    )
    assert.equal(skills[1]?.description, 'Practises the answer first.')
    // ACP has no way to turn one off, so the interface is told not to offer it.
    assert.ok(skills.every((skill) => skill.toggleable === false))
    assert.equal(runtime.info.capabilities.skills, true, 'and now the agent has some')
  } finally {
    await runtime.dispose()
  }
})

test('a session whose opening options are refused leaves nothing behind', async () => {
  const runtime = make()
  await runtime.start()
  try {
    const before = (await runtime.listSessions()).data.length
    await assert.rejects(
      runtime.createSession({ cwd: '/tmp/w', options: { voice: 'operatic' } }),
      /not one of the values/,
    )
    const after = await runtime.listSessions()
    assert.equal(after.data.length, before, 'no untitled, turnless session is left in the list')
  } finally {
    await runtime.dispose()
  }
})

test("a session open here wears the agent's own name, not the first thing typed", async (t) => {
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'hd-acp-name-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = join(dir, 'store.json')
  const runtime = new AcpRuntime({
    id: 'fake-acp',
    name: 'Fake ACP Agent',
    command: process.execPath,
    args: [FAKE],
    env: { FAKE_ACP_STORE: store },
  })
  const tape = record(runtime)
  await runtime.start()
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    await session.send([{ type: 'text', text: 'name this one' }])
    await tape.until((event) => event.type === 'turn/completed')

    const listed = await runtime.listSessions()
    const row = listed.data.find((entry) => entry.id === session.id)
    assert.ok(row, 'the open session is in the list once, as itself')
    // The agent named it; the client shows that name even though this
    // session is live here and was never re-read from the store.
    assert.equal(row.title, 'A chat about name this one')
    assert.match(row.preview ?? '', /name this one/, 'the first message stays the preview')
    assert.equal(
      listed.data.filter((entry) => entry.id === session.id).length,
      1,
      'the stored row does not double the live one',
    )
  } finally {
    await runtime.dispose()
  }
})

test('an ACP placeholder title leaves the opening ask available to the sidebar (#667)', async (t) => {
  const { mkdtemp, readFile, rm, writeFile } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'hd-acp-placeholder-title-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = join(dir, 'store.json')
  const runtime = new AcpRuntime({
    id: 'antigravity-acp',
    name: 'Antigravity',
    command: process.execPath,
    args: [FAKE],
    env: { FAKE_ACP_STORE: store, FAKE_ACP_PLACEHOLDER_TITLE: '1' },
  })
  const tape = record(runtime)
  await runtime.start()
  try {
    const session = await runtime.createSession({ cwd: dir })
    await session.send([{ type: 'text', text: 'Fix the Antigravity session title' }])
    await tape.until((event) => event.type === 'turn/completed')

    const saved = JSON.parse(await readFile(store, 'utf8')) as Record<string, { title: string }>
    saved[String(session.id)]!.title = `Session ${String(session.id)}`
    await writeFile(store, JSON.stringify(saved))

    const row = (await runtime.listSessions()).data.find((entry) => entry.id === session.id)
    assert.ok(row)
    assert.equal(row.title, null, 'the machine placeholder is not a conversation name')
    assert.equal(row.preview, 'Fix the Antigravity session title')
  } finally {
    await runtime.dispose()
  }
})

test('an ACP placeholder title using Antigravity\'s own short id is still recognized', async (t) => {
  // Measured on the real, signed-in Antigravity binary (2026-09-25, recording
  // UC3): its own store stamped an unnamed session's title as `Session
  // a5b55539` while HarnessDesk's own id for that same session was the full
  // `a5b55539-b2f3-415b-8dc0-6546bb707217` — only the first UUID segment, not
  // `row.sessionId` in full. The `===` check this guards against only ever
  // matched the full-id shape the fake agent below produces by default, so
  // the placeholder was never recognized and "Session a5b55539" leaked onto
  // the board and the sidebar as if it were a real conversation name.
  const { mkdtemp, readFile, rm, writeFile } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'hd-acp-placeholder-short-id-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = join(dir, 'store.json')
  const runtime = new AcpRuntime({
    id: 'antigravity-acp',
    name: 'Antigravity',
    command: process.execPath,
    args: [FAKE],
    env: { FAKE_ACP_STORE: store },
  })
  const tape = record(runtime)
  await runtime.start()
  try {
    const session = await runtime.createSession({ cwd: dir })
    await session.send([{ type: 'text', text: 'Review the refill fix' }])
    await tape.until((event) => event.type === 'turn/completed')

    // Beside it, a stored conversation with the real agent's UUID-shaped id,
    // titled with only that id's first segment.
    const uuid = 'a5b55539-b2f3-415b-8dc0-6546bb707217'
    const saved = JSON.parse(await readFile(store, 'utf8')) as Record<string, Record<string, unknown>>
    saved[uuid] = { ...saved[String(session.id)]!, sessionId: uuid, title: 'Session a5b55539', turns: [] }
    await writeFile(store, JSON.stringify(saved))

    const row = (await runtime.listSessions()).data.find((entry) => String(entry.id) === uuid)
    assert.ok(row)
    assert.equal(row.title, null, 'the truncated machine placeholder is not a conversation name either')
  } finally {
    await runtime.dispose()
  }
})

test('an id placeholder is recognised by its shape on any ACP agent, and a session-shaped name that is not the id is kept', async (t) => {
  // Rule 8: never gated on which agent is running. A title that is only the
  // conversation's own id names nothing whoever wrote it; one that merely
  // starts with "Session" — or names a prefix too short to be an id's own
  // segment — is somebody's name.
  const { mkdtemp, readFile, rm, writeFile } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'hd-acp-session-shaped-title-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = join(dir, 'store.json')
  const runtime = new AcpRuntime({
    id: 'fake-acp',
    name: 'Fake ACP Agent',
    command: process.execPath,
    args: [FAKE],
    env: { FAKE_ACP_STORE: store, FAKE_ACP_PLACEHOLDER_TITLE: '1' },
  })
  const tape = record(runtime)
  await runtime.start()
  try {
    const session = await runtime.createSession({ cwd: dir })
    await session.send([{ type: 'text', text: 'Keep this provider title' }])
    await tape.until((event) => event.type === 'turn/completed')

    const titled = async (id: string, title: string): Promise<string | null | undefined> => {
      const saved = JSON.parse(await readFile(store, 'utf8')) as Record<string, Record<string, unknown>>
      saved[id] = { ...saved[String(session.id)]!, sessionId: id, title, turns: [] }
      await writeFile(store, JSON.stringify(saved))
      return (await runtime.listSessions()).data.find((entry) => String(entry.id) === id)?.title
    }

    assert.equal(await titled(String(session.id), `Session ${String(session.id)}`), null, 'its own full id')
    assert.equal(await titled('1b2c3d4e-0000-4000-8000-000000000000', 'Session 1'), 'Session 1', 'a short prefix is a name')
    assert.equal(await titled('2b2c3d4e-0000-4000-8000-000000000000', 'Session planning'), 'Session planning')
    assert.equal(await titled('3b2c3d4e-0000-4000-8000-000000000000', 'Session 3b2c3d4e'), null, 'a UUID id\'s first segment')
  } finally {
    await runtime.dispose()
  }
})

test('refreshCatalog restarts an idle agent and picks up what it now declares', async () => {
  const runtime = make()
  const { until } = record(runtime)
  await runtime.start()
  const saved = process.env['FAKE_ACP_EXTRA_MODEL']
  try {
    const bridgeBefore = runtime.info.version
    const before = await runtime.defaultSessionOptions('/tmp/acp-refresh')
    const modelsBefore = before.find((option) => option.id === 'model')
    assert.equal(modelsBefore?.type, 'select')
    assert.ok(!(modelsBefore?.type === 'select' && modelsBefore.choices.some((c) => c.value === 'newer')))

    // The vendor adds a model: only a process started from now on declares it.
    process.env['FAKE_ACP_EXTRA_MODEL'] = 'newer'
    assert.deepEqual(await runtime.refreshCatalog(), { refreshed: true })
    await until((event) => event.type === 'catalog/changed')
    assert.notEqual(runtime.info.version, bridgeBefore, 'a fresh process answered')
    assert.equal(runtime.health().state, 'ready')
    const after = await runtime.defaultSessionOptions('/tmp/acp-refresh')
    const models = after.find((option) => option.id === 'model')
    assert.ok(models?.type === 'select' && models.choices.some((c) => c.value === 'newer'), 'the new model is offered')
  } finally {
    if (saved === undefined) delete process.env['FAKE_ACP_EXTRA_MODEL']
    else process.env['FAKE_ACP_EXTRA_MODEL'] = saved
    await runtime.dispose()
  }
})

test('refreshCatalog leaves an agent that keeps no sessions alone while one is open', async () => {
  // This fake, without a store, cannot load a session back: a restart would
  // lose the conversation, so none happens while it is open.
  const runtime = make()
  await runtime.start()
  try {
    // The agent declares its commands just after a session exists, and a
    // first declaration is a catalogue change of its own — one that lands
    // whenever the pipe hands it over, which under load is inside the
    // `session/new` reply's own read. Learn them here, where the wait is
    // deliberate, so that below the only thing left that could announce a
    // change is the restart this test says must not happen.
    assert.equal((await runtime.listSkills()).length, 2, 'the agent has declared its commands')
    const { events } = record(runtime)
    const pidBefore = runtime.info.version
    const session = await runtime.createSession({ cwd: '/tmp/acp-busy' })
    const verdict = await runtime.refreshCatalog()
    assert.equal(runtime.info.version, pidBefore, 'the same process is still answering')
    assert.ok(!events.some((event) => event.type === 'catalog/changed'))
    // And it says so. The call resolving is not the same as the agent having
    // looked again — a caller that reads "it resolved" as "it re-read" tells
    // somebody a refusal was a success.
    assert.equal(verdict.refreshed, false)
    assert.match(verdict.reason ?? '', /keeps no conversations/)
    // The session is untouched and still usable.
    await session.send([{ type: 'text', text: 'hello' }])
  } finally {
    await runtime.dispose()
  }
})

test('refreshCatalog restarts an agent that keeps sessions when none has a turn in flight', async (t) => {
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = mkdtempSync(join(tmpdir(), 'acp-store-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = join(dir, 'sessions.json')
  const runtime = new AcpRuntime({
    id: 'fake-acp-stored',
    name: 'Fake ACP Agent',
    command: process.execPath,
    args: [FAKE],
    env: { FAKE_ACP_STORE: store },
  })
  const { until } = record(runtime)
  await runtime.start()
  try {
    assert.equal(runtime.info.capabilities.resume, true)
    const session = await runtime.createSession({ cwd: '/tmp/acp-stored' })
    const pidBefore = runtime.info.version

    // A turn in flight holds the restart back — and the answer names it,
    // rather than resolving like a refresh that happened.
    await session.send([{ type: 'text', text: 'slow' }])
    await until((event) => event.type === 'turn/started')
    const busy = await runtime.refreshCatalog()
    assert.equal(runtime.info.version, pidBefore, 'not while a turn runs')
    assert.equal(busy.refreshed, false)
    assert.match(busy.reason ?? '', /turn is in flight/)
    await session.interrupt()
    await until((event) => event.type === 'turn/completed')

    // Idle with a session open: the agent keeps it, so the restart goes ahead.
    const done = await runtime.refreshCatalog()
    assert.equal(done.refreshed, true)
    assert.equal(done.reason, undefined)
    assert.notEqual(runtime.info.version, pidBefore, 'a fresh process answers')
    await until((event) => event.type === 'catalog/changed')
    assert.equal(runtime.health().state, 'ready')
  } finally {
    await runtime.dispose()
  }
})

test('checkInstallation without an executable has nothing to compare', async () => {
  const runtime = make()
  await runtime.start()
  try {
    assert.deepEqual(await runtime.checkInstallation(), { changed: false })
  } finally {
    await runtime.dispose()
  }
})

test('a recheck compares the full launch, and a null decision restores the configured command and environment', async t => {
  const selectedArgs = ['--import=data:text/javascript,process.env.FAKE_ACP_AGENT_VERSION%3D%272.1.0%27', FAKE]
  const config = { id: 'fixture-launch', name: 'Fixture', command: process.execPath, args: [FAKE], env: { FAKE_ACP_AGENT_VERSION: '1.0.0' } }
  let choice: { command: string; args: string[]; version: string; env?: Record<string, string> } | null = {
    command: process.execPath, args: selectedArgs, version: '2.0.0', env: { FAKE_ACP_AGENT_VERSION: '2.2.0' },
  }
  const runtime = new AcpRuntime({ ...config, resolveLaunch: async () => choice })
  t.after(() => runtime.dispose())
  await runtime.start()
  assert.equal(runtime.info.version, '2.1.0')
  choice = { ...choice, args: [FAKE] }
  assert.equal((await runtime.checkInstallation()).changed, true)
  assert.equal(runtime.info.version, '2.2.0')
  choice = { ...choice, env: { FAKE_ACP_AGENT_VERSION: '2.3.0' } }
  assert.equal((await runtime.checkInstallation()).changed, true)
  assert.equal(runtime.info.version, '2.3.0')
  choice = null
  assert.equal((await runtime.checkInstallation()).changed, true)
  assert.equal(runtime.info.version, '1.0.0')
  assert.deepEqual(await runtime.checkInstallation(), { changed: false })
})

test('each registry release supplies its complete environment over the host values', async t => {
  const observe = "process.env.FAKE_ACP_AGENT_VERSION = [process.env.FIXTURE_ACP_HOST, process.env.FIXTURE_ACP_OLD ?? 'absent', process.env.FIXTURE_ACP_NEW ?? 'absent'].join('-')"
  const args = [`--import=data:text/javascript,${encodeURIComponent(observe)}`, FAKE]
  const host = { FIXTURE_ACP_HOST: 'host' }
  let choice = { command: process.execPath, args, env: { FIXTURE_ACP_OLD: 'one' } as Record<string, string>, version: '1.0.0' }
  const runtime = new AcpRuntime({ id: 'fixture-env', name: 'Fixture', command: process.execPath, args,
    env: { ...host, ...choice.env }, launchBaseEnv: host, resolveLaunch: async () => choice })
  t.after(() => runtime.dispose())
  await runtime.start()
  assert.equal(runtime.info.version, 'host-one-absent')
  choice = { ...choice, env: { FIXTURE_ACP_NEW: 'two' }, version: '2.0.0' }
  assert.equal((await runtime.checkInstallation()).changed, true)
  assert.equal(runtime.info.version, 'host-absent-two')
})

test('checkInstallation notices the driven CLI changing and restarts when idle', async (t) => {
  // The "CLI" is a file whose --version output we control.
  const { mkdtempSync, rmSync, writeFileSync, chmodSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = mkdtempSync(join(tmpdir(), 'acp-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const cli = join(dir, 'agent-cli')
  const write = (version: string) => {
    writeFileSync(cli, `#!/bin/sh\necho "${version} (Agent)"\n`)
    chmodSync(cli, 0o755)
  }
  write('1.0.0')
  const runtime = new AcpRuntime({
    id: 'fake-acp-driven',
    name: 'Fake ACP Agent',
    command: process.execPath,
    args: [FAKE],
    executable: { command: cli, env: 'FAKE_AGENT_CLI' },
  })
  const { until } = record(runtime)
  await runtime.start()
  try {
    assert.deepEqual(runtime.info.drives, { command: cli, version: '1.0.0' })
    assert.deepEqual(await runtime.checkInstallation(), { changed: false })
    const pidBefore = runtime.info.version
    write('1.1.0')
    const moved = await runtime.checkInstallation()
    assert.deepEqual(moved, { changed: true, from: '1.0.0', to: '1.1.0', restarted: true })
    assert.deepEqual(runtime.info.drives, { command: cli, version: '1.1.0' })
    assert.notEqual(runtime.info.version, pidBefore)
    await until((event) => event.type === 'catalog/changed')
    assert.deepEqual(await runtime.checkInstallation(), { changed: false })
  } finally {
    await runtime.dispose()
  }
})

test('a conversation whose folder is gone says so, rather than failing inside the agent', async (t) => {
  const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = mkdtempSync(join(tmpdir(), 'acp-gone-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = join(dir, 'sessions.json')
  // A stored conversation that worked in a folder which has since been
  // deleted — a scratch directory, a cleaned-up worktree, a removed clone.
  const gone = join(dir, 'went-away')
  mkdirSync(gone)
  writeFileSync(
    store,
    JSON.stringify({
      ghost: { sessionId: 'ghost', cwd: gone, title: 'Gone', updatedAt: new Date().toISOString(), turns: [] },
    }),
  )
  rmSync(gone, { recursive: true })

  const runtime = new AcpRuntime({
    id: 'fake-acp',
    name: 'Fake ACP Agent',
    command: process.execPath,
    args: [FAKE],
    env: { FAKE_ACP_STORE: store },
  })
  await runtime.start()
  try {
    // The folder is named, so the person reading it knows which one to blame.
    await assert.rejects(() => runtime.resumeSession(sessionId('ghost')), (error: Error) => {
      assert.match(error.message, /folder no longer exists/)
      assert.match(error.message, new RegExp(gone.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
      /* Named on the wire, and the folder carried as a field. The sentence is
         for the person; these two are what let the interface offer the way
         out — a copy somewhere that exists — without recognising English.
         Still a `SessionGoneError`, so "will asking again help" is unchanged. */
      assert.equal((error as { wireCode?: string }).wireCode, 'sessionFolderGone')
      assert.equal((error as { folder?: string }).folder, gone)
      assert.ok(isSessionGone(error))
      assert.ok(isFolderGone(error))
      return true
    })
    // Nothing was registered for a session that never opened.
    assert.equal(await runtime.readSession(sessionId('ghost')).then(() => 'read', () => 'refused'), 'refused')
  } finally {
    await runtime.dispose()
  }
})

test('an agent error keeps the detail it arrived with', async (t) => {
  const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = mkdtempSync(join(tmpdir(), 'acp-detail-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = join(dir, 'sessions.json')
  // Listed, in a folder that is there, so the load is the agent's to refuse.
  writeFileSync(
    store,
    JSON.stringify({
      unreadable: { sessionId: 'unreadable', cwd: dir, title: 'Unreadable', updatedAt: new Date().toISOString(), turns: [] },
    }),
  )
  const runtime = new AcpRuntime({
    id: 'fake-acp',
    name: 'Fake ACP Agent',
    command: process.execPath,
    args: [FAKE],
    env: { FAKE_ACP_STORE: store, FAKE_ACP_UNLOADABLE: 'unreadable' },
  })
  await runtime.start()
  try {
    // The fake refuses this load the way Claude Code does: a terse message
    // with the reason in `data`. Losing that half was what left the UI
    // showing "Internal error" and nothing else.
    await assert.rejects(() => runtime.resumeSession(sessionId('unreadable')), (error: Error) => {
      assert.equal(error.message, 'Internal error')
      assert.equal((error as { details?: string }).details, 'the transcript could not be read')
      return true
    })

    // Prompt failure also folds data.details into the turn error message (#358)
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    const tape = record(runtime)
    await session.send([{ type: 'text', text: 'fail with detail' }])
    const completed = await tape.until((event) => event.type === 'turn/completed')
    const turn = (completed as { turn?: { error?: { message?: string } } }).turn
    assert.match(turn?.error?.message ?? '', /the session is owned by another process/)
  } finally {
    await runtime.dispose()
  }
})

/**
 * Where a stored conversation is reopened, and what happens when its agent
 * does not say.
 *
 * The folder comes from the agent's own `session/list`, and every reopen is a
 * `session/load` in it. Where the listing had no row for the conversation it
 * used to be this process's working directory — the dev checkout under `pnpm
 * dev`, `/` from Finder — and the agent loaded the conversation there. The
 * host then held a conversation whose folder was its own working directory,
 * and a conversation's folder is an open root. So these read what the agent
 * was asked to open, off the agent's own record (`FAKE_ACP_OPENS`): a refusal
 * is told apart from a load that happened somewhere else.
 */
interface StoredConversation {
  readonly cwd: string
  readonly title?: string
  readonly preview?: string
  readonly turns?: readonly (readonly string[])[]
}

interface Opened {
  readonly method: string
  readonly sessionId: string
  readonly cwd: string
}

/**
 * An agent keeping the conversations `stored` names, each in its folder. The
 * callback is handed a scratch folder of the test's own to make those in.
 */
const storedAgent = async (
  t: TestContext,
  stored: (dir: string) => Readonly<Record<string, StoredConversation>>,
  env: Readonly<Record<string, string>> = {},
  sharedSessionProcess = false,
  withSecret = false,
  withTools = false,
): Promise<{ runtime: AcpRuntime; opened: () => Opened[] }> => {
  const { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  // The real path, so a folder is compared as the agent is handed it.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'acp-where-')))
  const store = join(dir, 'sessions.json')
  const opens = join(dir, 'opens.jsonl')
  const at = new Date().toISOString()
  writeFileSync(
    store,
    JSON.stringify(
      Object.fromEntries(
        Object.entries(stored(dir)).map(([id, { cwd, title = id, preview, turns = [] }]) => [
          id,
          { sessionId: id, cwd, title, preview, updatedAt: at, turns },
        ]),
      ),
    ),
  )
  const runtime = new AcpRuntime({
    id: 'fake-acp',
    name: 'Fake ACP Agent',
    command: process.execPath,
    args: [FAKE],
    env: { FAKE_ACP_STORE: store, FAKE_ACP_OPENS: opens, ...env },
    ...(sharedSessionProcess ? { sharedSessionProcess: true } : {}),
    ...(withSecret ? { secrets: [{ env: 'HD_FAKE_ONLY_KEY', label: 'Fake key', optional: true }] } : {}),
    ...(withTools ? { toolServer: { name: 'harnessdesk', command: process.execPath, args: ['--version'], env: {} } } : {}),
  })
  // The agent goes before the folder it writes in.
  t.after(async () => {
    await runtime.dispose()
    rmSync(dir, { recursive: true, force: true })
  })
  await runtime.start()
  const opened = (): Opened[] => {
    let text = ''
    try {
      text = readFileSync(opens, 'utf8')
    } catch {
      // Nothing opened yet.
    }
    // What these tests ask of an open is the folder it was for. The record
    // carries more (the extra directories an agent was sent, which
    // additional-directories.test.ts reads off the same file), so only the
    // fields `Opened` names are kept, and an open compares whole.
    return text
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const { method, sessionId, cwd } = JSON.parse(line) as Opened
        return { method, sessionId, cwd }
      })
  }
  return { runtime, opened }
}

/** A folder made inside `dir`, for a conversation to have run in. */
const folderIn = (dir: string, name: string): string => {
  const path = join(dir, name)
  mkdirSync(path)
  return path
}

/** What a reopen came to: the folder it answered in, or the refusal. */
const reopening = (runtime: AcpRuntime, id: string) =>
  runtime.resumeSession(sessionId(id)).then(
    (session) => ({ cwd: session.settings().cwd }),
    (error: Error) => ({ refused: error.message, gone: isSessionGone(error) }),
  )

test('a conversation its agent does not list is refused by name, and loaded nowhere', async (t) => {
  // Both ran in a folder that is still there, so nothing but the listing
  // tells them apart. The agent serves both and lists one — as Claude Code's
  // bridge leaves out a conversation its own listing has no folder for, and
  // Cursor's lists only the workspaces it has been shown.
  let listedAt = ''
  const { runtime, opened } = await storedAgent(
    t,
    (dir) => {
      listedAt = folderIn(dir, 'listed')
      return {
        listed: { cwd: listedAt, turns: [['in the listing']] },
        hidden: { cwd: folderIn(dir, 'hidden'), turns: [['out of it']] },
      }
    },
    { FAKE_ACP_UNLISTED: 'hidden' },
  )

  // The control: listed, it reopens in the folder it ran in, with its turn.
  assert.deepEqual(await reopening(runtime, 'listed'), { cwd: listedAt })
  assert.equal((await runtime.readSession(sessionId('listed'))).turns.length, 1)

  // Not listed, it is refused by name, and as gone: asking again asks the
  // same listing.
  const refusal = 'Fake ACP Agent does not list conversation hidden, so the folder it worked in is not known.'
  assert.deepEqual(await reopening(runtime, 'hidden'), { refused: refusal, gone: true })
  // A read is a load too.
  assert.equal(
    await runtime.readSession(sessionId('hidden')).then(
      () => 'read',
      (error: Error) => error.message,
    ),
    refusal,
  )
  // The agent was never asked to load it, anywhere — least of all here.
  assert.deepEqual(opened(), [{ method: 'session/load', sessionId: 'listed', cwd: listedAt }])
})

test("a conversation on a later page of its agent's listing reopens where it ran", async (t) => {
  // One row a page, and a fourth conversation on none of them.
  let thirdAt = ''
  const { runtime, opened } = await storedAgent(
    t,
    (dir) => {
      thirdAt = folderIn(dir, 'third')
      return {
        first: { cwd: folderIn(dir, 'first') },
        second: { cwd: folderIn(dir, 'second') },
        third: { cwd: thirdAt },
        unlisted: { cwd: thirdAt },
      }
    },
    { FAKE_ACP_LIST_PAGE: '1', FAKE_ACP_UNLISTED: 'unlisted' },
  )

  // Found on the third page, in its own folder.
  assert.deepEqual(await reopening(runtime, 'third'), { cwd: thirdAt })
  // Every page read and still no row: refused, and the walk ends.
  assert.deepEqual(await reopening(runtime, 'unlisted'), {
    refused: 'Fake ACP Agent does not list conversation unlisted, so the folder it worked in is not known.',
    gone: true,
  })
  assert.deepEqual(opened(), [{ method: 'session/load', sessionId: 'third', cwd: thirdAt }])
})

/**
 * What a listing answers when the agent pages it.
 *
 * Every page, in one answer. It used to read the first page and drop the
 * agent's cursor, so nothing older was ever listed. Handing the cursor on, as
 * the Codex adapter does, would reach the older pages only where the
 * interface follows `nextCursor`: the sidebar does for the agent it pages and
 * for no other, and the archive reads one page per agent. ACP keeps no
 * archive, so the host takes archived rows out of each answer itself, and a
 * conversation archived past the first page would have been in neither list.
 * Every agent measured so far answers in one page anyway (claude-agent-acp
 * 0.77.0, the Cursor bridge, OpenCode 1.18.30, Antigravity 1.1.1 with 665
 * rows).
 */
test('a paged listing is listed whole, each conversation once, the draft probe on none of it', async (t) => {
  // Two rows a page, five conversations: three pages.
  const { runtime } = await storedAgent(
    t,
    (dir) => ({
      first: { cwd: folderIn(dir, 'first') },
      second: { cwd: folderIn(dir, 'second') },
      third: { cwd: folderIn(dir, 'third') },
      fourth: { cwd: folderIn(dir, 'fourth') },
      fifth: { cwd: folderIn(dir, 'fifth'), turns: [['on the last page']] },
    }),
    { FAKE_ACP_LIST_PAGE: '2' },
  )
  // One of them open here, from the last page, and the draft probe beside it.
  await runtime.resumeSession(sessionId('fifth'))
  await runtime.defaultSessionOptions()

  const listed = await runtime.listSessions()
  assert.deepEqual(
    listed.data.map((row) => [String(row.id), row.title, row.status.type]).sort(),
    [
      // Open here, so listed as open — once — under the name its row on the
      // last page gives it.
      ['fifth', 'fifth', 'idle'],
      ['first', 'first', 'notLoaded'],
      ['fourth', 'fourth', 'notLoaded'],
      ['second', 'second', 'notLoaded'],
      ['third', 'third', 'notLoaded'],
    ],
  )
  // Nothing left to ask for.
  assert.equal(listed.nextCursor, null)
})

test('search walks listed history, matches title and preview, and excludes the draft probe', async (t) => {
  const { runtime } = await storedAgent(t, (dir) => Object.fromEntries(Array.from({ length: 60 }, (_, index) => {
    const id = `search-${index + 1}`
    return [id, {
      cwd: folderIn(dir, id),
      title: index === 44 ? 'Retry 45 from title' : id,
      ...(index === 19 ? { preview: 'a preview-only phrase' } : {}),
    }]
  })), { FAKE_ACP_LIST_PAGE: '7' })
  assert.equal(runtime.info.capabilities.listHistory, true)
  assert.equal(runtime.info.capabilities.searchHistory, true)
  await runtime.defaultSessionOptions()

  const title = await runtime.searchSessions('rEtRy 45')
  assert.deepEqual(title.data.map((row) => row.title), ['Retry 45 from title'])
  const preview = await runtime.searchSessions('PREVIEW-ONLY')
  assert.deepEqual(preview.data.map((row) => String(row.id)), ['search-20'])
  const all = await runtime.searchSessions('')
  assert.equal(all.data.length, 60)
})

test('search finds titles beyond the former history row cap', async (t) => {
  const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const dir = mkdtempSync(join(tmpdir(), 'acp-search-bound-'))
  const store = join(dir, 'store.json')
  const at = new Date().toISOString()
  writeFileSync(store, JSON.stringify(Object.fromEntries(Array.from({ length: 2005 }, (_, index) => {
    const id = `bounded-${String(index + 1).padStart(4, '0')}`
    const cwd = folderIn(dir, id)
    const title = index === 2004 ? 'Needle beyond the former cap' : id
    return [id, { sessionId: id, cwd, title, updatedAt: at, turns: [] }]
  }))))
  const runtime = new AcpRuntime({
    id: 'fake-acp', name: 'Fake ACP Agent', command: process.execPath, args: [FAKE],
    env: { FAKE_ACP_STORE: store, FAKE_ACP_LIST_PAGE: '250' },
  })
  t.after(async () => { await runtime.dispose(); rmSync(dir, { recursive: true, force: true }) })
  await runtime.start()
  assert.deepEqual((await runtime.searchSessions('needle beyond')).data.map((row) => row.title), ['Needle beyond the former cap'])
})

/**
 * A listing that cannot be read to its end is a failure, not a shorter list.
 * The sidebar keeps the list it has when a listing fails, and the archive
 * names an agent that did not answer; a shorter list was taken for the whole
 * one by both.
 */
const unlistable = (why: string): string => `Fake ACP Agent could not list its conversations (${why}).`

test('a listing that fails on any page is a failure, not a shorter list', async (t) => {
  for (const fails of ['1', 'later']) {
    await t.test(fails === '1' ? 'on the first page' : 'past the first page', async (t) => {
      const { runtime } = await storedAgent(
        t,
        (dir) => ({
          first: { cwd: folderIn(dir, 'first') },
          second: { cwd: folderIn(dir, 'second') },
          third: { cwd: folderIn(dir, 'third') },
        }),
        { FAKE_ACP_LIST_PAGE: '2', FAKE_ACP_LIST_FAILS: fails },
      )
      await assert.rejects(runtime.listSessions(), { message: unlistable('Internal error: the index is locked') })
    })
  }
})

// A bound of its own: `pnpm verify` runs with no test timeout, and a walk that
// never ends would hang the gate rather than fail it.
test('a cursor the agent hands back twice ends the walk, as a failure', { timeout: 30_000 }, async (t) => {
  // Every page names itself as the next one: without an end, a listing and a
  // reopen would ask for it forever, and what was read by then is not the list.
  const { runtime } = await storedAgent(
    t,
    (dir) => ({
      first: { cwd: folderIn(dir, 'first') },
      second: { cwd: folderIn(dir, 'second') },
      third: { cwd: folderIn(dir, 'third') },
    }),
    { FAKE_ACP_LIST_PAGE: '2', FAKE_ACP_LIST_STUCK: '1' },
  )
  await assert.rejects(runtime.listSessions(), { message: unlistable('it named the same next page twice') })
  assert.deepEqual(await reopening(runtime, 'third'), {
    refused:
      'Fake ACP Agent could not list its conversations (it named the same next page twice), so the folder conversation third worked in is not known.',
    gone: false,
  })
})

test('a listing that names a new next page every time is given up at a bound, not read forever', { timeout: 60_000 }, async (t) => {
  // Every cursor fresh, so no repeat ever ends it: only a bound on the pages does.
  const { runtime } = await storedAgent(
    t,
    (dir) => ({ first: { cwd: folderIn(dir, 'first') }, unlisted: { cwd: folderIn(dir, 'unlisted') } }),
    { FAKE_ACP_LIST_PAGE: '1', FAKE_ACP_LIST_ENDLESS: '1', FAKE_ACP_UNLISTED: 'unlisted' },
  )
  await assert.rejects(runtime.listSessions(), {
    message: unlistable('it named a next page 1000 times without an end'),
  })
  assert.deepEqual(await reopening(runtime, 'unlisted'), {
    refused:
      'Fake ACP Agent could not list its conversations (it named a next page 1000 times without an end), so the folder conversation unlisted worked in is not known.',
    gone: false,
  })
})

test('a listing asked for the page after a cursor it never gave answers with nothing', async (t) => {
  // It hands out no cursor — every page is in its one answer — so a cursor
  // is another listing's, and the page after the whole list is empty.
  const { runtime } = await storedAgent(t, (dir) => ({ first: { cwd: folderIn(dir, 'first') } }), {
    FAKE_ACP_LIST_PAGE: '2',
  })
  assert.deepEqual(await runtime.listSessions({ cursor: 'from-somewhere-else' }), { data: [], nextCursor: null })
  // The control: without one, the conversation is there.
  assert.deepEqual((await runtime.listSessions()).data.map((row) => String(row.id)), ['first'])
})

/** The refusal for a conversation an agent with no listing cannot place. */
const unplaced = (id: string): string =>
  `Fake ACP Agent keeps no list of its conversations, and conversation ${id} has not been opened since HarnessDesk started, so the folder it worked in is not known.`

test('an agent that keeps no listing cannot say where a conversation not opened here worked, so it is not reopened', async (t) => {
  // Gemini CLI 0.59.0, measured: `loadSession: true`, no `sessionCapabilities`,
  // and `session/list` answered with -32601. It keeps its conversations by
  // folder, so a load anywhere else finds nothing — or, where that folder is
  // this process's own, finds one and runs it there.
  const { runtime, opened } = await storedAgent(
    t,
    (dir) => ({ stored: { cwd: folderIn(dir, 'stored'), turns: [['kept']] } }),
    { FAKE_ACP_NO_LIST: '1' },
  )
  // The control: it declared that it reopens conversations, and no listing.
  assert.equal(runtime.info.capabilities.resume, true)
  assert.equal(runtime.info.capabilities.listHistory, false)
  assert.equal(runtime.info.capabilities.searchHistory, false)

  assert.deepEqual(await reopening(runtime, 'stored'), { refused: unplaced('stored'), gone: true })
  assert.deepEqual(opened(), [])
})

test('an agent that keeps no listing reopens a conversation opened here in its own folder, after a restart', async (t) => {
  // The one word on where a conversation works that an agent with no listing
  // gives is the folder it accepted in `session/new`, and this process was
  // there to hear it. A catalogue refresh restarts the agent under an open
  // conversation, and the host reopens it on its next use.
  let here = ''
  const { runtime, opened } = await storedAgent(
    t,
    (dir) => {
      here = folderIn(dir, 'here')
      // Kept by the agent from an earlier run, and never opened in this one.
      return { earlier: { cwd: folderIn(dir, 'earlier'), turns: [['from before']] } }
    },
    { FAKE_ACP_NO_LIST: '1' },
  )
  const session = await runtime.createSession({ cwd: here })
  const tape = record(runtime)
  await session.send([{ type: 'text', text: 'remember where' }])
  await tape.until((event) => event.type === 'turn/completed')
  // The draft probe beside it: a session the agent counts, and no conversation.
  await runtime.defaultSessionOptions()
  const probe = opened().find((open) => open.method === 'session/new' && open.sessionId !== String(session.id))
  assert.ok(probe, 'the probe was opened')

  assert.deepEqual(await runtime.refreshCatalog(), { refreshed: true })

  // Reopened where it was opened, with its turn.
  assert.deepEqual(await reopening(runtime, String(session.id)), { cwd: here })
  assert.equal((await runtime.readSession(session.id)).turns.length, 1)
  // The controls: one from an earlier run is still refused, and so is the
  // probe, whose option-only identity survives the helper restart.
  assert.deepEqual(await reopening(runtime, 'earlier'), { refused: unplaced('earlier'), gone: true })
  assert.deepEqual(await reopening(runtime, probe.sessionId), { refused: `Fake ACP Agent has no conversation ${probe.sessionId}.`, gone: true })
  // The agent was asked to load one conversation, in its own folder.
  assert.deepEqual(
    opened().filter((open) => open.method === 'session/load'),
    [{ method: 'session/load', sessionId: String(session.id), cwd: here }],
  )
})

test('where an agent keeps a listing, the listing is the one word asked, over the folder a conversation was opened in', async (t) => {
  // The folder a conversation was opened in is the agent's word then; its
  // listing is its word now. Both are read off the store the fake agent keeps,
  // which is edited below to make them differ.
  const { readFileSync, writeFileSync } = await import('node:fs')
  let openedAt = ''
  let movedTo = ''
  let store = ''
  const { runtime, opened } = await storedAgent(t, (dir) => {
    openedAt = folderIn(dir, 'opened')
    movedTo = folderIn(dir, 'moved')
    store = join(dir, 'sessions.json')
    return {}
  })
  const tape = record(runtime)
  const moved = await runtime.createSession({ cwd: openedAt })
  await moved.send([{ type: 'text', text: 'moved later' }])
  await tape.until((event) => event.type === 'turn/completed' && event.sessionId === moved.id)
  const dropped = await runtime.createSession({ cwd: openedAt })
  await dropped.send([{ type: 'text', text: 'dropped later' }])
  await tape.until((event) => event.type === 'turn/completed' && event.sessionId === dropped.id)
  // Now its listing puts one in another folder, and no longer has the other.
  const kept = JSON.parse(readFileSync(store, 'utf8')) as Record<string, { cwd: string }>
  kept[String(moved.id)]!.cwd = movedTo
  delete kept[String(dropped.id)]
  writeFileSync(store, JSON.stringify(kept))

  assert.deepEqual(await runtime.refreshCatalog(), { refreshed: true })
  assert.deepEqual(await reopening(runtime, String(moved.id)), { cwd: movedTo })
  assert.deepEqual(await reopening(runtime, String(dropped.id)), {
    refused: `Fake ACP Agent does not list conversation ${dropped.id}, so the folder it worked in is not known.`,
    gone: true,
  })
  assert.deepEqual(
    opened().filter((open) => open.method === 'session/load'),
    [{ method: 'session/load', sessionId: String(moved.id), cwd: movedTo }],
  )
})

test('resumeSession trusts only the host-only knownCwd over the listing, never a caller-supplied cwd (#uc3)', async (t) => {
  // Measured on the real, signed-in Google Antigravity binary: a flow's
  // freshly opened Seat, still inside its first turn, was not yet answered
  // back by the agent's own `session/list` — "Antigravity does not list
  // conversation …, so the folder it worked in is not known" — even though
  // this desk had just opened that exact conversation in that exact folder.
  // The host passes the Seat's own durable record as `knownCwd`, a field the
  // wire refuses; `cwd` is one a renderer can write, so it is never trusted.
  let hiddenAt = ''
  const { runtime, opened } = await storedAgent(
    t,
    (dir) => {
      hiddenAt = folderIn(dir, 'hidden')
      return { hidden: { cwd: hiddenAt } }
    },
    { FAKE_ACP_UNLISTED: 'hidden' },
  )

  // Nothing the host knows: the listing is the only word, and it refuses.
  await assert.rejects(() => runtime.resumeSession(sessionId('hidden')), (error: Error) => {
    assert.match(error.message, /does not list conversation/)
    return true
  })
  // A caller's own `cwd` changes nothing — it is the open-root risk itself.
  await assert.rejects(() => runtime.resumeSession(sessionId('hidden'), { cwd: hiddenAt }), (error: Error) => {
    assert.match(error.message, /does not list conversation/)
    return true
  })

  // The host's own record opens it without the listing at all — the agent
  // still serves `session/load` for it.
  const resumed = await runtime.resumeSession(sessionId('hidden'), { knownCwd: hiddenAt })
  assert.equal(resumed.settings().cwd, hiddenAt)
  assert.deepEqual(
    opened().filter((open) => open.method === 'session/load'),
    [{ method: 'session/load', sessionId: 'hidden', cwd: hiddenAt }],
  )
})

test('only a conversation handed out, in a folder named in full, is remembered, and only until it is deleted', async (t) => {
  let refusedAt = ''
  let deletedAt = ''
  const { runtime, opened } = await storedAgent(
    t,
    (dir) => {
      refusedAt = folderIn(dir, 'refused')
      deletedAt = folderIn(dir, 'deleted')
      return {}
    },
    { FAKE_ACP_NO_LIST: '1', FAKE_ACP_DELETE: '1' },
  )
  // Opened by the agent and then refused here, for a voice it does not have:
  // nobody was handed it, so nobody holds its folder open.
  await assert.rejects(runtime.createSession({ cwd: refusedAt, options: { voice: 'operatic' } }))
  const refused = opened().find((open) => open.cwd === refusedAt)
  assert.ok(refused, 'the agent opened it before the refusal')
  // Opened in a folder spelled relative, which the agent reads against its
  // own working directory: this process's.
  const relative = await runtime.createSession({ cwd: 'relative-folder' })
  // Opened, and then deleted from the agent's store.
  const deleted = await runtime.createSession({ cwd: deletedAt })
  const tape = record(runtime)
  await deleted.send([{ type: 'text', text: 'soon gone' }])
  await tape.until((event) => event.type === 'turn/completed')
  await runtime.deleteSession(deleted.id)

  assert.deepEqual(await runtime.refreshCatalog(), { refreshed: true })
  for (const id of [refused.sessionId, String(relative.id), String(deleted.id)]) {
    assert.deepEqual(await reopening(runtime, id), { refused: unplaced(id), gone: true })
  }
  // None of them was loaded, anywhere.
  assert.deepEqual(opened().filter((open) => open.method === 'session/load'), [])
})

test('a listing that fails refuses the reopen as one that may pass, not with a guess', async (t) => {
  const { runtime, opened } = await storedAgent(
    t,
    (dir) => ({ stored: { cwd: folderIn(dir, 'stored') } }),
    { FAKE_ACP_LIST_FAILS: '1' },
  )
  assert.deepEqual(await reopening(runtime, 'stored'), {
    refused:
      'Fake ACP Agent could not list its conversations (Internal error: the index is locked), so the folder conversation stored worked in is not known.',
    gone: false,
  })
  assert.deepEqual(opened(), [])
})

test("a listed folder that is not absolute is not read against this process's", async (t) => {
  // ACP says a listed cwd is absolute. One that is not would be resolved —
  // by the folder check here, and by the agent's own load — against the
  // working directory both have, which is this process's.
  const { runtime, opened } = await storedAgent(t, () => ({ dotted: { cwd: '.' }, empty: { cwd: '' } }))
  assert.deepEqual(await reopening(runtime, 'dotted'), {
    refused: 'Fake ACP Agent lists conversation dotted as working in ".", which is not an absolute path.',
    gone: true,
  })
  assert.deepEqual(await reopening(runtime, 'empty'), {
    refused: 'Fake ACP Agent lists conversation empty as working in "", which is not an absolute path.',
    gone: true,
  })
  assert.deepEqual(opened(), [])
})

test('the draft probe opens in the home folder, and is never handed out as a conversation', async (t) => {
  const { homedir } = await import('node:os')
  const { runtime, opened } = await storedAgent(t, () => ({}))
  // Named no folder, the draft is opened in the user's own — not in this
  // process's working directory, which depends on how the app was started.
  await runtime.defaultSessionOptions()
  const drafts = opened()
  assert.equal(drafts.length, 1)
  assert.equal(drafts[0]!.method, 'session/new')
  assert.equal(drafts[0]!.cwd, homedir())
  const probe = drafts[0]!.sessionId

  // A real session, but no conversation: not listed, not found by a search
  // for anything, and neither read nor reopened by its id.
  assert.deepEqual((await runtime.listSessions()).data, [])
  assert.deepEqual((await runtime.searchSessions('')).data, [])
  const refusal = `Fake ACP Agent has no conversation ${probe}.`
  assert.deepEqual(await reopening(runtime, probe), { refused: refusal, gone: true })
  assert.equal(
    await runtime.readSession(sessionId(probe)).then(
      () => 'read',
      (error: Error) => error.message,
    ),
    refusal,
  )
  // And it is still the probe: the next question about a draft is answered by
  // it, without a second one being opened.
  await runtime.defaultSessionOptions()
  assert.deepEqual(opened(), drafts)
})

/**
 * `SessionOptions.model` is a request, not a decoration.
 *
 * `SessionOptions` is `Partial<SessionSettings> & …`, so `model` is legal to
 * write — and the adapter read it nowhere, which made "start this conversation
 * on that model" a request that was accepted and silently dropped.
 *
 * It cost a live run to find. Three conversations were opened asking for three
 * different models; all three came up on the first one's, and the room named
 * them after their agent because `settings().model` had nothing else to report.
 * The bug looked like two unrelated ones — "models don't apply" and "everyone
 * is called Cursor" — and was this.
 */
test('a session opened with a model starts on it', async () => {
  const runtime = make()
  await runtime.start()
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w', model: 'large' })
    assert.equal(session.settings().model, 'large', 'the asked-for model is what it runs')

    // An explicit option wins: a caller who wrote both meant the specific one.
    const both = await runtime.createSession({
      cwd: '/tmp/w',
      model: 'large',
      options: { model: 'small' },
    })
    assert.equal(both.settings().model, 'small')

    // And a model the agent does not offer is still refused rather than
    // half-applied — the session does not survive as an untitled ghost.
    await assert.rejects(
      runtime.createSession({ cwd: '/tmp/w', model: 'imaginary' }),
      /not one of the values/,
    )
  } finally {
    await runtime.dispose()
  }
})

test('direct ACP: falls back to launched CLI version when agentInfo version is placeholder (#354)', async () => {
  const runtime = new AcpRuntime({
    id: 'fake-acp',
    name: 'Fake ACP Agent',
    command: process.execPath,
    args: [FAKE],
    env: { FAKE_ACP_AGENT_VERSION: '0.0.0-dev' },
    resolveLaunch: async () => ({ command: process.execPath, args: [FAKE], version: '3000.10.21' }),
  })
  try {
    await runtime.start()
    assert.equal(runtime.launchedVersion, '3000.10.21')
    assert.equal(runtime.info.version, '3000.10.21')
    assert.equal(runtime.info.drives, null)
  } finally {
    await runtime.dispose()
  }
})

test('a question carried as a permission request is a question, and the answer reaches the agent', async () => {
  const runtime = make()
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    await session.send([{ type: 'text', text: 'ask me' }])
    const requested = await tape.until((event) => event.type === 'approval/requested')
    const approval = (requested as Extract<AgentEvent, { type: 'approval/requested' }>).approval
    // Drawn as a permission this read "Grant additional access?" over a list
    // of libraries; the bridge said it was a question, so it is one.
    assert.equal(approval.type, 'userInput')
    if (approval.type !== 'userInput') return
    assert.equal(approval.tool, 'AskUserQuestion')
    assert.equal(approval.questions[0]?.question, 'Which library should we use?')
    assert.equal(approval.questions[0]?.header, 'Library')
    assert.deepEqual(
      approval.questions[0]?.options.map((option) => [option.id, option.label, option.description]),
      [['answer-0', 'date-fns', 'Small, tree-shakeable.'], ['answer-1', 'dayjs', 'Moment-compatible API.']],
    )
    // The card answers with option ids per question; the agent hears the option.
    await session.respondToApproval(approval.id, { type: 'answers', answers: { q: ['answer-1'] } })
    const completed = await tape.until((event) => event.type === 'turn/completed')
    const turn = (completed as Extract<AgentEvent, { type: 'turn/completed' }>).turn
    const said = turn.items.find((item) => item.type === 'assistantMessage')
    assert.ok(said && said.type === 'assistantMessage' && said.text.includes('you chose answer-1'))
  } finally {
    await runtime.dispose()
  }
})

test('a form the agent sends is the question card, and the answers go back as the form', async () => {
  const runtime = make()
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    await session.send([{ type: 'text', text: 'ask by form' }])
    const requested = await tape.until((event) => event.type === 'approval/requested')
    const approval = (requested as Extract<AgentEvent, { type: 'approval/requested' }>).approval
    assert.equal(approval.type, 'userInput')
    if (approval.type !== 'userInput') return
    assert.equal(approval.canDecline, true)
    assert.deepEqual(approval.questions.map(question => question.optional), [undefined, true, true, true])
    // One question per field with choices. q0 is required, so its "Other"
    // is not folded into it (a typed answer alone would leave q0 out of the
    // content): it is a question of its own, answered by typing.
    assert.deepEqual(
      approval.questions.map((question) => [question.id, question.question, question.header, question.multiSelect, question.text]),
      [
        ['q0', 'What should minus do at quantity 1?', 'Quantity', false, undefined],
        ['q0_other', 'Type your own answer', 'Quantity (other)', false, true],
        ['q1', 'Which checks should run?', 'Checks', true, undefined],
        ['q2', 'Commit when done?', undefined, false, undefined],
      ],
    )
    assert.deepEqual(
      approval.questions[0]?.options.map((option) => [option.label, option.description]),
      [['Stop at 1', 'Remove stays the only way out.'], ['Remove the line', undefined]],
    )
    assert.deepEqual(approval.questions[3]?.options.map((option) => option.label), ['Yes', 'No'])
    await session.respondToApproval(approval.id, { type: 'answers', answers: { q0: ['1'], q1: ['0', '1'], q2: ['0'] } })
    const completed = await tape.until((event) => event.type === 'turn/completed')
    const turn = (completed as Extract<AgentEvent, { type: 'turn/completed' }>).turn
    const said = turn.items.find((item) => item.type === 'assistantMessage')
    assert.ok(
      said && said.type === 'assistantMessage' &&
        said.text.includes('form {"action":"accept","content":{"q0":"remove","q1":["unit","browser"],"q2":true}}'),
      said && said.type === 'assistantMessage' ? said.text : 'no answer',
    )
  } finally {
    await runtime.dispose()
  }
})

test('a typed answer to a form question goes back in its free-text field', async () => {
  const runtime = make()
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    await session.send([{ type: 'text', text: 'ask by form' }])
    const requested = await tape.until((event) => event.type === 'approval/requested')
    const approval = (requested as Extract<AgentEvent, { type: 'approval/requested' }>).approval
    // Typed for q0's "Other" beside the required choice; typed for q1, which takes none, is dropped.
    await session.respondToApproval(approval.id, { type: 'answers', answers: { q0: ['1'], q2: ['1'] }, text: { q0_other: 'Ask Jane Doe first', q1: 'typed anyway' } })
    const completed = await tape.until((event) => event.type === 'turn/completed')
    const turn = (completed as Extract<AgentEvent, { type: 'turn/completed' }>).turn
    const said = turn.items.find((item) => item.type === 'assistantMessage')
    assert.ok(
      said && said.type === 'assistantMessage' &&
        said.text.includes('form {"action":"accept","content":{"q0":"remove","q0_other":"Ask Jane Doe first","q2":false}}'),
      said && said.type === 'assistantMessage' ? said.text : 'no answer',
    )
  } finally {
    await runtime.dispose()
  }
})

test('a form asked outside any conversation is declined, and the Inbox says why', async () => {
  const runtime = make()
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    await session.send([{ type: 'text', text: 'ask outside a session' }])
    const completed = await tape.until((event) => event.type === 'turn/completed')
    const turn = (completed as Extract<AgentEvent, { type: 'turn/completed' }>).turn
    assert.equal(tape.events.some((event) => event.type === 'approval/requested'), false, 'no card: there is no conversation to put it on')
    const said = turn.items.find((item) => item.type === 'assistantMessage')
    assert.ok(said && said.type === 'assistantMessage' && said.text.includes('form {"action":"decline"}'), JSON.stringify(turn.items))
    const notice = tape.events.find((event) => event.type === 'notice')
    assert.ok(notice && notice.type === 'notice' && notice.sessionId === undefined && notice.class === 'info' && notice.level === 'warning' &&
      notice.message.includes('asked a question outside any conversation'), JSON.stringify(notice))
  } finally {
    await runtime.dispose()
  }
})

test('dismissing a form question cancels it, as Esc does in the agent’s own terminal', async () => {
  const runtime = make()
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    await session.send([{ type: 'text', text: 'ask by form' }])
    const requested = await tape.until((event) => event.type === 'approval/requested')
    const approval = (requested as Extract<AgentEvent, { type: 'approval/requested' }>).approval
    await session.respondToApproval(approval.id, { type: 'cancel' })
    const completed = await tape.until((event) => event.type === 'turn/completed')
    const turn = (completed as Extract<AgentEvent, { type: 'turn/completed' }>).turn
    const said = turn.items.find((item) => item.type === 'assistantMessage')
    assert.ok(said && said.type === 'assistantMessage' && said.text.includes('form {"action":"cancel"}'))
  } finally {
    await runtime.dispose()
  }
})

test('a stop answers an open form with a cancel at once, and a later decision only closes its card', async () => {
  const runtime = make()
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    await session.send([{ type: 'text', text: 'ask by form' }])
    const requested = await tape.until((event) => event.type === 'approval/requested')
    const approval = (requested as Extract<AgentEvent, { type: 'approval/requested' }>).approval
    // An ordinary stop: no close and reopen, only the cancel.
    await session.interrupt()
    const completed = await tape.until((event) => event.type === 'turn/completed')
    const turn = (completed as Extract<AgentEvent, { type: 'turn/completed' }>).turn
    const said = turn.items.find((item) => item.type === 'assistantMessage')
    assert.ok(said && said.type === 'assistantMessage' && said.text.includes('form {"action":"cancel"}'), JSON.stringify(turn.items))
    assert.equal(tape.events.some((event) => event.type === 'approval/resolved'), false, 'the card stays the desk’s after the stop')
    await session.respondToApproval(approval.id, { type: 'answers', answers: { q0: ['1'] } })
    const resolved = await tape.until((event) => event.type === 'approval/resolved')
    assert.equal((resolved as Extract<AgentEvent, { type: 'approval/resolved' }>).approvalId, approval.id)
  } finally {
    await runtime.dispose()
  }
})

test('a form the card cannot draw is withdrawn with a notice, never left waiting', async () => {
  const runtime = make()
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    await session.send([{ type: 'text', text: 'ask an unshowable form' }])
    const completed = await tape.until((event) => event.type === 'turn/completed')
    const turn = (completed as Extract<AgentEvent, { type: 'turn/completed' }>).turn
    assert.equal(tape.events.some((event) => event.type === 'approval/requested'), false)
    const notice = turn.items.find((item) => item.type === 'notice')
    assert.ok(notice && notice.type === 'notice' && notice.text.includes('cannot show'), JSON.stringify(turn.items))
    const said = turn.items.find((item) => item.type === 'assistantMessage')
    assert.ok(said && said.type === 'assistantMessage' && said.text.includes('form {"action":"cancel"}'))
  } finally {
    await runtime.dispose()
  }
})

test('a user-role chunk the agent marks as a notice is a notice on the live turn, never the person', async () => {
  const runtime = make()
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    await session.send([{ type: 'text', text: 'notice me' }])
    const completed = await tape.until((event) => event.type === 'turn/completed')
    const turn = (completed as Extract<AgentEvent, { type: 'turn/completed' }>).turn
    const notice = turn.items.find((item) => item.type === 'notice')
    assert.ok(notice && notice.type === 'notice' && notice.text.includes('Agent child-1 sent a message'))
    // Exactly one user message on the turn: the prompt. The relay is not a
    // second one.
    assert.equal(turn.items.filter((item) => item.type === 'userMessage').length, 1)
  } finally {
    await runtime.dispose()
  }
})

test('refreshCatalog restarts an agent that crashed — the restart its own remediation promises', async () => {
  const runtime = make()
  await runtime.start()
  try {
    const bridgeBefore = runtime.info.version
    // Kill the agent out from under the adapter, as a real exit would.
    runtime.connection.kill()
    // Health is not an event on the tape; the exit lands on the next tick or two.
    for (let i = 0; i < 100 && runtime.health().state !== 'unavailable'; i++) await new Promise((r) => setTimeout(r, 20))
    const down = runtime.health()
    assert.equal(down.state, 'unavailable')
    assert.equal((down as { reason?: string }).reason, 'crashed')

    // Before this, the answer here was { refreshed: false, reason: 'It is not running.' }.
    assert.deepEqual(await runtime.refreshCatalog(), { refreshed: true })
    assert.equal(runtime.health().state, 'ready')
    assert.notEqual(runtime.info.version, bridgeBefore, 'a fresh process answered')
  } finally {
    await runtime.dispose()
  }
})

test('refreshCatalog still leaves an agent that is merely starting or blocked alone', async () => {
  const runtime = make()
  // Never started: not ready, and not crashed either.
  assert.deepEqual(await runtime.refreshCatalog(), { refreshed: false, reason: 'It is not running.' })
  await runtime.dispose()
})

/**
 * The token's runtime is told before the open is sent. The agent spawns the
 * bridge while `session/new` is still in flight, and the bridge asks the
 * gateway a question at its own handshake that only the runtime can answer —
 * so the session-level claim, which arrives when the open answers, is too
 * late for it. Same token, in that order.
 */
test('a bridge token is claimed for its runtime before the open, and for its session after', async () => {
  const order: string[] = []
  const tokens: string[] = []
  const runtime = new AcpRuntime({
    id: 'fake-acp',
    name: 'Fake ACP Agent',
    command: process.execPath,
    args: [FAKE],
    toolServer: {
      name: 'harnessdesk',
      command: process.execPath,
      args: ['--version'],
      env: { HD_TOOLS_SOCKET: '/tmp/hd.sock' },
      onOpen: (token) => {
        order.push('open')
        tokens.push(token)
      },
      onSession: (token) => {
        order.push('session')
        tokens.push(token)
      },
    },
  })
  await runtime.start()
  try {
    await runtime.createSession({ cwd: '/tmp/w' })
    // The eager probe opens one session at start and the create another; each
    // is told twice, open first. The control is the order itself: a claim
    // made only at the answer would put every 'session' before its 'open'.
    assert.ok(order.length >= 2)
    assert.equal(order[0], 'open', 'the runtime is claimed before the open is sent')
    const opened = tokens.filter((_token, index) => order[index] === 'open')
    const named = tokens.filter((_token, index) => order[index] === 'session')
    for (const token of named) assert.ok(opened.includes(token), 'every session claim names a token that was opened first')
  } finally {
    await runtime.dispose()
  }
})

test('a conversation opened with only context blocks is called by the first one, not cut short (#186)', async (t) => {
  // The preview was the raw message cut at 120 characters, so no block arrived whole and the row read "Untitled session".
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'hd-acp-opening-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const runtime = new AcpRuntime({
    id: 'fake-acp',
    name: 'Fake ACP Agent',
    command: process.execPath,
    args: [FAKE],
    env: { FAKE_ACP_STORE: join(dir, 'store.json') },
  })
  const tape = record(runtime)
  await runtime.start()
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    const handoff = wrapContext('Handed off from Claude Code', `## Goal\nfinish the migration\n${'- a step taken\n'.repeat(20)}`)
    const git = wrapContext('Git', `On branch main.\n${'M  src/file.ts\n'.repeat(20)}`)
    await session.send([deskContextContent(handoff), deskContextContent(git)])
    await tape.until((event) => event.type === 'turn/completed')
    const row = (await runtime.listSessions()).data.find((entry) => entry.id === session.id)
    assert.equal(row?.preview, 'Handed off from Claude Code')
    const completed = tape.events.find((event) => event.type === 'turn/completed')
    assert.ok(completed && completed.type === 'turn/completed')
    const user = completed.turn.items.find((item) => item.type === 'userMessage')
    assert.ok(user && user.type === 'userMessage')
    assert.deepEqual(splitContextContent(user.content).injections.map((block) => block.label), [
      'Handed off from Claude Code',
      'Git',
    ])
  } finally {
    await runtime.dispose()
  }
})

test('a wrapper copied into a newly sent message remains the person\'s words', async () => {
  const runtime = make()
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    const pasted = wrapContext('Pasted elsewhere', 'these words were copied into the prompt')
    await session.send(recordDeskInput([{ type: 'text', text: pasted }]))
    const completed = await tape.until((event) => event.type === 'turn/completed')
    const user = (completed as Extract<AgentEvent, { type: 'turn/completed' }>).turn.items.find((item) => item.type === 'userMessage')
    assert.ok(user && user.type === 'userMessage')
    assert.deepEqual(splitContextContent(user.content), { injections: [], text: pasted })
  } finally {
    await runtime.dispose()
  }
})

/**
 * An agent that compacts replaces the head of its transcript with a summary of
 * it, in the user's seat, and a client that names a conversation after its
 * first message — or takes whatever name the agent hands it — names it
 * `<summary> ## 1. Primary Request and Intent …`. Whichever agent wrote one,
 * it is the agent's own words: the row says what the person asked, or nothing.
 */
test('a summary the agent wrote of its own history is neither a conversation’s name nor its ask', async (t) => {
  const summary = '<summary> ## 1. Primary Request and Intent The user asked for a retry on a 502. ## 2. Key Technical Concepts'
  const { runtime } = await storedAgent(t, (dir) => ({
    'summary-title': { cwd: dir, title: summary, preview: 'Retry the checkout call on a 502' },
    'summary-preview': { cwd: dir, title: '', preview: '<summary> 1. Primary Request and Intent: Worker 4 was asked to' },
    'continued': { cwd: dir, title: 'This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation.' },
    'named': { cwd: dir, title: 'Retry the checkout call', preview: 'Retry the checkout call on a 502' },
  }))
  const rows = new Map((await runtime.listSessions()).data.map((row) => [String(row.id), row]))
  assert.equal(rows.get('summary-title')?.title, null, 'the summary is not a name')
  assert.equal(rows.get('summary-title')?.preview, 'Retry the checkout call on a 502', 'and the ask is still there to name it')
  assert.equal(rows.get('summary-preview')?.preview, null, 'a summary is not an ask either')
  assert.equal(rows.get('continued')?.title, null, 'the agent’s continuation message is not a name')
  assert.equal(rows.get('named')?.title, 'Retry the checkout call', 'a real name is kept')
})

test('a conversation replayed from the agent is called by the first thing a person said, past its own summary', async (t) => {
  const { runtime } = await storedAgent(t, (dir) => ({
    compacted: {
      cwd: dir,
      title: '',
      turns: [
        ['<summary> 1. Primary Request and Intent: Worker 4 was asked to retry the checkout call.\n2. Key Technical Concepts: backoff\n</summary>'],
        ['Now add the jitter'],
      ],
    },
  }))
  const read = await runtime.readSession(sessionId('compacted'))
  assert.equal(read.preview, 'Now add the jitter')
  assert.equal(read.turns.length, 2, 'the summary is still in the transcript, as what the agent said it was')
})

test('a replay that hands back a stop marker ahead of the Lead\'s message still reads the message as the Lead\'s (#2090)', async (t) => {
  // A peer that replays its stop marker unmarked, as one more user chunk in
  // front of what the desk sent next: the two chunks merge into one bubble.
  const envelope = leadMessageEnvelope('Dex', 'Fix the stalled task.')
  const { runtime } = await storedAgent(t, (dir) => ({
    interrupted: { cwd: dir, title: '', turns: [['Build a game'], ['[Request interrupted by user]', envelope]] },
  }))
  const read = await runtime.readSession(sessionId('interrupted'))
  const users = read.turns.flatMap((turn) => turn.items).filter((item) => item.type === 'userMessage')
  const last = users.at(-1)
  assert.ok(last && last.type === 'userMessage')
  const split = splitContextContent(last.content)
  assert.deepEqual(split.injections.map((block) => block.label), [leadMessageSource('Dex')])
  assert.equal(leadMessageWords(split.injections[0]!.text), 'Fix the stalled task.')
  assert.equal(split.text, '', 'no envelope or marker is left as text')
})

test('an unclosed context lookalike remains the person\'s words (review of #231)', async (t) => {
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'hd-acp-cut-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const runtime = new AcpRuntime({
    id: 'fake-acp',
    name: 'Fake ACP Agent',
    command: process.execPath,
    args: [FAKE],
    env: { FAKE_ACP_STORE: join(dir, 'store.json') },
  })
  const tape = record(runtime)
  await runtime.start()
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    await session.send([{ type: 'text', text: '<context source="Handed off from Claude Code — “Migrate the web' }])
    await tape.until((event) => event.type === 'turn/completed')
    const row = (await runtime.listSessions()).data.find((entry) => entry.id === session.id)
    assert.ok(row)
    assert.equal(row.preview, '<context source="Handed off from Claude Code — “Migrate the web')
  } finally {
    await runtime.dispose()
  }
})

test('AcpSession send preserves localImage and http image inputs in prompt (#415)', async (t) => {
  const { writeFileSync, unlinkSync, openSync, closeSync, ftruncateSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { pathToFileURL } = await import('node:url')

  const imgFile = join(tmpdir(), `test-img-${Date.now()}.png`)
  writeFileSync(imgFile, Buffer.from('fake-png-bytes'))

  const spaceFile = join(tmpdir(), `my space img-${Date.now()}.png`)
  writeFileSync(spaceFile, Buffer.from('space-bytes'))

  const svgFile = join(tmpdir(), `test-${Date.now()}.svg`)
  writeFileSync(svgFile, '<svg></svg>')

  const largeFile = join(tmpdir(), `large-${Date.now()}.png`)
  const fd = openSync(largeFile, 'w')
  ftruncateSync(fd, 11 * 1024 * 1024)
  closeSync(fd)

  t.after(() => {
    for (const f of [imgFile, spaceFile, svgFile, largeFile]) {
      try {
        unlinkSync(f)
      } catch {}
    }
  })

  const runtime = make()
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    await session.send([
      { type: 'text', text: 'echo blocks' },
      { type: 'localImage', path: imgFile },
      { type: 'image', url: 'https://example.com/diagram.png', name: 'diagram.png' },
      { type: 'localImage', path: '/nonexistent/missing.jpg' },
      { type: 'image', url: pathToFileURL(spaceFile).href },
      { type: 'localImage', path: svgFile },
      { type: 'localImage', path: largeFile },
    ])
    const completed = await tape.until((event) => event.type === 'turn/completed')
    const items = (completed as Extract<AgentEvent, { type: 'turn/completed' }>).turn.items
    const message = items.find((item) => item.type === 'assistantMessage')
    assert.ok(message && message.type === 'assistantMessage')
    const blocks = JSON.parse(message.text)
    assert.equal(blocks.length, 7, 'all 7 prompt blocks were sent to ACP agent')
    assert.deepEqual(blocks[0], { type: 'text', text: 'echo blocks' })
    assert.deepEqual(blocks[1], {
      type: 'image',
      data: Buffer.from('fake-png-bytes').toString('base64'),
      mimeType: 'image/png',
    })
    assert.deepEqual(blocks[2], {
      type: 'resource_link',
      uri: 'https://example.com/diagram.png',
      name: 'diagram.png',
    })
    assert.deepEqual(blocks[3], {
      type: 'resource_link',
      uri: 'file:///nonexistent/missing.jpg',
      name: 'missing.jpg',
    })
    // Percent-encoded file:// URL correctly decoded and read
    assert.deepEqual(blocks[4], {
      type: 'image',
      data: Buffer.from('space-bytes').toString('base64'),
      mimeType: 'image/png',
    })
    // SVG is non-raster; degrades to resource_link
    assert.equal(blocks[5].type, 'resource_link')
    assert.ok(blocks[5].uri.endsWith('.svg'))
    // Oversize file exceeds MAX_IMAGE_BYTES; degrades to resource_link without inlining bytes
    assert.equal(blocks[6].type, 'resource_link')
    assert.ok(blocks[6].uri.includes(largeFile))
  } finally {
    await runtime.dispose()
  }
})

test('an agent that can resume but not load is reopened with session/resume, tool server and all', async (t) => {
  // DeepSeek Harness's own server keeps its conversations and offers
  // `session/resume`, and has no `session/load`. The capability was read as
  // "can reopen", and then `session/load` was sent anyway — "Method not
  // found" — so every reopened DeepSeek conversation failed. HarnessDesk
  // keeps its own transcript, so a resume that replays nothing loses nothing.
  const { mkdtemp, readFile, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const dir = await mkdtemp(join(tmpdir(), 'acp-resume-only-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = join(dir, 'store.json')
  const opens = join(dir, 'opens.ndjson')
  const dump = join(dir, 'servers.json')
  const claims: [string, string][] = []
  const withStore = (): AcpRuntime =>
    new AcpRuntime({
      id: 'resume-only',
      name: 'Resume Only',
      command: process.execPath,
      args: [FAKE],
      env: { FAKE_ACP_STORE: store, FAKE_ACP_RESUME_ONLY: '1', FAKE_ACP_OPENS: opens, FAKE_ACP_DUMP_SERVERS: dump },
      toolServer: {
        name: 'harnessdesk',
        command: process.execPath,
        args: ['--version'],
        env: {},
        onSession: (token, session) => claims.push([token, session]),
      },
    })

  const first = withStore()
  await first.start()
  const tapeA = record(first)
  let savedId: string
  try {
    const session = await first.createSession({ cwd: dir })
    savedId = String(session.id)
    await session.send([{ type: 'text', text: 'remember me' }])
    await tapeA.until((event) => event.type === 'turn/completed')
  } finally {
    await first.dispose()
  }

  const second = withStore()
  await second.start()
  const tapeB = record(second)
  try {
    assert.equal(second.info.capabilities.resume, true)
    const resumed = await second.resumeSession(sessionId(savedId))
    assert.equal(String(resumed.id), savedId)
    const methods = (await readFile(opens, 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as { method: string; sessionId: string })
    assert.deepEqual(
      methods.filter((open) => open.sessionId === savedId).map((open) => open.method),
      ['session/new', 'session/resume'],
      'reopened with the verb the agent offers',
    )
    const claim = claims.find(([, id]) => id === savedId)
    assert.ok(claim, "the resumed conversation's token names it")
    const dumped = JSON.parse(await readFile(dump, 'utf8')) as { env?: { name: string; value: string }[] }[]
    assert.equal(
      dumped.at(-1)?.env?.find((entry) => entry.name === 'HD_TOOLS_CALLER')?.value,
      claims.at(-1)?.[0],
      'the bridge mounted on resume carries that token',
    )
    await resumed.send([{ type: 'text', text: 'and again' }])
    await tapeB.until((event) => event.type === 'turn/completed')
  } finally {
    await second.dispose()
  }
})

test('a load that replays nothing numbers its next turn apart from the first, and reads as beginning at the reopen once it does', async (t) => {
  // An agent whose transcript cannot be read back declares `loadSession` and
  // opens the conversation empty. The follow-up was numbered `turn-1` again,
  // the id of the turn the desk already held, so the reply ran under the
  // earlier prompt and replaced the earlier answer.
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const dir = await mkdtemp(join(tmpdir(), 'acp-load-empty-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = join(dir, 'store.json')
  const withStore = (): AcpRuntime =>
    new AcpRuntime({
      id: 'load-empty',
      name: 'Load Empty',
      command: process.execPath,
      args: [FAKE],
      env: { FAKE_ACP_STORE: store, FAKE_ACP_LOAD_REPLAYS_NOTHING: '1' },
    })

  const first = withStore()
  await first.start()
  const tapeA = record(first)
  let savedId: string
  let firstTurn: string
  try {
    const session = await first.createSession({ cwd: dir })
    savedId = String(session.id)
    firstTurn = String(await session.send([{ type: 'text', text: 'first words' }]))
    await tapeA.until((event) => event.type === 'turn/completed')
  } finally {
    await first.dispose()
  }

  const second = withStore()
  await second.start()
  const tapeB = record(second)
  try {
    const resumed = await second.resumeSession(sessionId(savedId))
    const opened = tapeB.events.find((event) => event.type === 'session/started' && String(event.session.id) === savedId)
    assert.ok(opened?.type === 'session/started')
    const read = opened.session
    assert.equal(read.turns.length, 0, 'nothing was replayed')
    assert.equal(read.partialHistory, undefined, 'an empty read, which the desk fills from what it holds')
    const next = String(await resumed.send([{ type: 'text', text: 'second words' }]))
    await tapeB.until((event) => event.type === 'turn/completed')
    assert.notEqual(next, firstTurn, 'the follow-up is a turn of its own')
    const after = (resumed as unknown as { snapshot(): Session }).snapshot()
    assert.equal(after.partialHistory, true, 'from its first turn the read begins at the reopen, silent about the turns before it')
    const started = tapeB.events.find((event) => event.type === 'turn/started')
    assert.ok(started?.type === 'turn/started')
    assert.ok(started.turn.items.every((item) => !String(item.id).startsWith(`${firstTurn}-`)), 'no item reuses the first turn\'s ids')
  } finally {
    await second.dispose()
  }
})

test('a resumed session skips turn identities retained by the host beyond its replay', async t => {
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const dir = await mkdtemp(join(tmpdir(), 'acp-retained-turns-'))
  const runtime = new AcpRuntime({
    id: 'replayed', name: 'Replay Agent', command: process.execPath, args: [FAKE],
    env: { FAKE_ACP_STORE: join(dir, 'store.json') },
  })
  t.after(async () => { await runtime.dispose(); await rm(dir, { recursive: true, force: true }) })
  await runtime.start()
  const tape = record(runtime)
  const live = await runtime.createSession({ cwd: dir })
  const first = await live.send([{ type: 'text', text: 'First prompt' }])
  await tape.until(event => event.type === 'turn/completed')
  await live.close()
  const resumed = await runtime.resumeSession(live.id)
  const replay = tape.events.findLast(event => event.type === 'session/started')
  assert.ok(replay?.type === 'session/started')
  assert.deepEqual(replay.session.turns.map(turn => turn.id), [first])
  const held = 'turn-2' as typeof first
  resumed.reserveTurnIds?.([first, held])
  const next = await resumed.send([{ type: 'text', text: 'Follow-up' }])
  assert.notEqual(next, held)
  assert.notEqual(next, first)
})

test('concurrent resumeSession deduplicates in-flight resume and returns same instance (#416)', async (t) => {
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'acp-concurrent-resume-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = join(dir, 'store.json')
  const withStore = (): AcpRuntime =>
    new AcpRuntime({
      id: 'fake-acp',
      name: 'Fake ACP Agent',
      command: process.execPath,
      args: [FAKE],
      env: { FAKE_ACP_STORE: store },
    })

  const first = withStore()
  await first.start()
  const tapeA = record(first)
  let savedId: string
  try {
    const session = await first.createSession({ cwd: dir })
    savedId = String(session.id)
    await session.send([{ type: 'text', text: 'remember me' }])
    await tapeA.until((event) => event.type === 'turn/completed')
  } finally {
    await first.dispose()
  }

  const second = withStore()
  await second.start()
  try {
    const [resumed1, resumed2] = await Promise.all([
      second.resumeSession(sessionId(savedId)),
      second.resumeSession(sessionId(savedId)),
    ])
    assert.strictEqual(resumed1, resumed2, 'concurrent resumeSession must return the exact same instance')
    const read = await second.readSession(resumed1.id)
    assert.equal(read.turns.length, 1, 'replayed session has the stored turn')

    // Concurrent failing calls clean up #resuming and permit subsequent retries
    await assert.rejects(() => Promise.all([
      second.resumeSession(sessionId('ghost-fail')),
      second.resumeSession(sessionId('ghost-fail')),
    ]))
    await assert.rejects(() => second.resumeSession(sessionId('ghost-fail')))
  } finally {
    await second.dispose()
  }
})

test('a marked Agent brief remains a notice with its kind when the turn completes', async (t) => {
  const runtime = make()
  t.after(() => runtime.dispose())
  await runtime.start()
  const tape = record(runtime)
  const session = await runtime.createSession({ cwd: '/tmp/w' })
  const text = '## Brief\n\n- Read the task.'
  const options = { recordAs: 'notice' as const, noticeKind: 'agentBrief' as const }
  await session.send([{ type: 'text', text }], options)
  const completed = await tape.until(event => event.type === 'turn/completed')
  assert.ok(completed.type === 'turn/completed')
  const notice = completed.turn.items[0]
  assert.ok(notice?.type === 'notice')
  assert.equal(notice.text, text)
  assert.equal(notice.kind, 'agentBrief')
  const from = tape.events.length
  await session.send([{ type: 'text', text: 'An ordinary notice after the brief.' }], { recordAs: 'notice' })
  const next = tape.events.slice(from).find(event => event.type === 'turn/started')
  assert.ok(next?.type === 'turn/started')
  assert.ok(next.turn.items[0]?.type === 'notice')
  assert.equal(next.turn.items[0].kind, undefined)
})

test('ACP presentation uses only a co-author supplied by the agent row', async (t) => {
  const supplied = { name: 'Preview Agent', email: 'agent@example.com' }
  const configured = {
    id: 'preview-agent', name: 'Preview Agent', command: process.execPath, args: [FAKE], coAuthor: supplied,
  }
  const runtime = new AcpRuntime(configured)
  t.after(() => runtime.dispose())
  assert.deepEqual(runtime.info.presentation.coAuthor, supplied)

  for (const id of ['cursor', 'constructor', 'claude-code']) {
    const unconfigured = new AcpRuntime({ id, name: 'Preview Agent', command: process.execPath, args: [FAKE] })
    t.after(() => unconfigured.dispose())
    assert.equal(unconfigured.info.presentation.coAuthor, null, `${id} does not identify what command the row runs`)
  }
})

test('an agent without status metadata does not acquire a model report from its controls', async () => {
  const runtime = make()
  await runtime.start()
  try {
    const session = await runtime.createSession({ cwd: '/tmp/w' })
    assert.ok(session.options().every((option) => option.modelStatus === undefined))
    await session.setOption('ponder', 'long')
    assert.ok(session.options().every((option) => option.modelStatus === undefined))
  } finally {
    await runtime.dispose()
  }
})

test('retired ACP resume discards a gated replay without touching a sibling', async t => {
  const { mkdtemp, rm, writeFile } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const dir = await mkdtemp(join(tmpdir(), 'acp-retired-open-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const gate = join(dir, 'continue')
  const { runtime, opened } = await storedAgent(t, root => ({ target: { cwd: root, turns: [['old']] }, sibling: { cwd: root } }), { FAKE_ACP_LOAD_GATE: gate }, true)
  const events: AgentEvent[] = []
  runtime.subscribe(event => events.push(event))
  const sibling = await runtime.createSession({ cwd: dir })
  const owner = runtime.resumeOwner(sessionId('target'))
  const attempt = runtime.beginResumeAttempt(sessionId('target'), {}, owner)
  const rejected = assert.rejects(attempt.result, /given up|retired/)
  for (let n = 0; n < 500 && !opened().some(one => one.method === 'session/load' && one.sessionId === 'target'); n++) await new Promise(resolve => setTimeout(resolve, 10))
  assert.ok(opened().some(one => one.method === 'session/load' && one.sessionId === 'target'), 'load reached the gated peer')
  const retirement = attempt.retire({ published: false })
  await writeFile(gate, 'go'); await rejected
  assert.equal(events.some(event => event.type === 'session/started' && String(event.session.id) === 'target'), false)
  // The rejected result has removed the replay from the adapter's session map.
  // This same-peer response follows the notification in the input stream.
  await runtime.connectionFor(sessionId('target')).request('_test/push-tasks', { sessionId: 'target' })
  assert.equal(events.some(event => event.type === 'session/tasks' && String(event.sessionId) === 'target'), false,
    'late tasks stay fenced after the abandoned replay is removed')
  await runtime.connectionFor(sibling.id).request('_test/push-tasks', { sessionId: sibling.id })
  assert.ok(events.some(event => event.type === 'session/tasks' && event.sessionId === sibling.id), 'the sibling still receives tasks')
  await sibling.send([{ type: 'text', text: 'still available' }])
  await runtime.dispose(); await retirement
})

test('an open the ACP agent refused is over at once, and can be asked again on the same connection', async t => {
  const { runtime } = await storedAgent(t, root => ({ target: { cwd: root }, sibling: { cwd: root } }), { FAKE_ACP_UNLOADABLE: 'target' }, true)
  const sibling = await runtime.resumeSession(sessionId('sibling'))
  const id = sessionId('target'), owner = runtime.resumeOwner(id), pids = runtime.resourceProcessIds()
  for (const ask of ['first', 'second']) {
    const attempt = runtime.beginResumeAttempt(id, {}, owner)
    await assert.rejects(attempt.result, /could not be read|Internal error/, ask)
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([attempt.retire({ published: false }), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`the ${ask} refused open never ended`)), 1000) })])
    } finally { clearTimeout(timer) }
  }
  assert.equal(runtime.resumeOwner(id), owner)
  assert.deepEqual(runtime.resourceProcessIds(), pids)
  await sibling.send([{ type: 'text', text: 'still available' }])
})

test('retirement preserves events from an already published ACP handle', async t => {
  const { runtime } = await storedAgent(t, root => ({ target: { cwd: root } }), {}, true)
  const tape = record(runtime), id = sessionId('target'), owner = runtime.resumeOwner(id)
  const attempt = runtime.beginResumeAttempt(id, {}, owner)
  const handle = await attempt.result
  const retirement = attempt.retire({ published: true })
  await handle.send([{ type: 'text', text: 'keep working' }])
  await tape.until(event => event.type === 'item/delta' && event.sessionId === id && event.delta.kind === 'assistantText')
  await runtime.dispose(); await retirement
})

test('idle stop retires the exact abandoned ACP resume owner and a new connection reopens the same session', async t => {
  const { mkdtemp, rm, writeFile } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const dir = await mkdtemp(join(tmpdir(), 'acp-idle-retired-open-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const gate = join(dir, 'continue')
  const { runtime, opened } = await storedAgent(t, root => ({ target: { cwd: root, turns: [['old']] } }), { FAKE_ACP_LOAD_GATE: gate }, true)
  const sibling = await runtime.createSession({ cwd: dir }), id = sessionId('target')
  const owner = runtime.resumeOwner(id), deaths = new Map<object, unknown>()
  runtime.onResumeOwnerDied((value, release) => { deaths.set(value, release) })
  const attempt = runtime.beginResumeAttempt(id, {}, owner)
  const refused = assert.rejects(attempt.result, /given up|retired/)
  for (let n = 0; n < 500 && !opened().some(one => one.method === 'session/load' && one.sessionId === 'target'); n++) await new Promise(resolve => setTimeout(resolve, 10))
  assert.ok(opened().some(one => one.method === 'session/load' && one.sessionId === 'target'))
  const retirement = attempt.retire({ published: false })
  await writeFile(gate, 'go'); await refused
  assert.equal(await runtime.stopForIdle(), false, 'a live sibling prevents idle stop')
  await sibling.send([{ type: 'text', text: 'still available' }])
  await sibling.close()
  const before = runtime.resourceProcessIds()
  assert.equal(await runtime.stopForIdle(), true)
  assert.deepEqual(deaths.get(owner), { sessionId: id }, 'confirmed idle release names the exact retired conversation')
  await retirement
  await runtime.start()
  const next = runtime.resumeOwner(id)
  assert.notEqual(next, owner)
  const reopened = await runtime.beginResumeAttempt(id, {}, next).result
  assert.equal(reopened.id, id)
  assert.ok(runtime.resourceProcessIds().some(pid => !before.includes(pid)), 'the reopen uses a new connection process')
})

test('ACP idle-stop death notifications cannot retire a replacement owner created reentrantly', async t => {
  const { runtime } = await storedAgent(t, () => ({}), {}, true)
  const id = sessionId('idle-replacement'), owner = runtime.resumeOwner(id), deaths: object[] = []
  let replacement: object | undefined
  runtime.onResumeOwnerDied(value => { deaths.push(value); if (value === owner) replacement = runtime.resumeOwner(id) })
  assert.equal(await runtime.stopForIdle(), true)
  assert.ok(replacement)
  assert.notEqual(replacement, owner)
  assert.deepEqual(deaths, [owner])
  assert.equal(runtime.resumeOwner(id), replacement)
})

test('catalog restart retires the exact ACP owner and permits a replacement reopen', async t => {
  const { runtime } = await storedAgent(t, root => ({ target: { cwd: root } }), {}, true)
  const id = sessionId('target'), owner = runtime.resumeOwner(id), deaths: object[] = []
  let replacement: object | undefined
  runtime.onResumeOwnerDied(value => { deaths.push(value); if (value === owner) replacement = runtime.resumeOwner(id) })
  assert.deepEqual(await runtime.refreshCatalog(), { refreshed: true })
  assert.deepEqual(deaths, [owner])
  assert.ok(replacement)
  assert.equal(runtime.resumeOwner(id), replacement)
  const attempt = runtime.beginResumeAttempt(id, {}, replacement)
  const handle = await attempt.result
  assert.equal(attempt.ownsHandle?.(handle), true)
})

test('ACP resume ownership excludes a cached handle', async t => {
  const { runtime } = await storedAgent(t, root => ({ target: { cwd: root } }), {}, true)
  const id = sessionId('target')
  const first = await runtime.resumeSession(id)
  const attempt = runtime.beginResumeAttempt(id, {}, runtime.resumeOwner(id))
  const cached = await attempt.result
  assert.equal(cached, first)
  assert.equal(attempt.ownsHandle?.(cached), false)
})


test('secret reload retires the exact ACP owner and preserves a replacement', async t => {
  const { runtime } = await storedAgent(t, root => ({ target: { cwd: root } }), {}, true, true)
  const id = sessionId('target'), owner = runtime.resumeOwner(id), deaths: object[] = []
  let replacement: object | undefined
  runtime.onResumeOwnerDied(value => { deaths.push(value); if (value === owner) replacement = runtime.resumeOwner(id) })
  assert.equal(await runtime.reloadSecrets(), 'restarted')
  assert.deepEqual(deaths, [owner])
  assert.ok(replacement)
  assert.equal(runtime.resumeOwner(id), replacement)
  const attempt = runtime.beginResumeAttempt(id, {}, replacement)
  const handle = await attempt.result
  assert.equal(attempt.ownsHandle?.(handle), true)
})

for (const published of [false, true]) test(`closing a dedicated ACP worker retires its ${published ? 'published' : 'unpublished'} resume owner`, async t => {
  const { runtime } = await storedAgent(t, root => ({ target: { cwd: root }, sibling: { cwd: root } }), { FAKE_ACP_NO_CLOSE: '1' })
  const id = sessionId('target'), siblingId = sessionId('sibling')
  const siblingOwner = runtime.resumeOwner(siblingId)
  const sibling = await runtime.beginResumeAttempt(siblingId, {}, siblingOwner).result
  const owner = runtime.resumeOwner(id), deaths: object[] = []
  let replacement: object | undefined
  runtime.onResumeOwnerDied(dead => { deaths.push(dead); if (dead === owner) replacement = runtime.resumeOwner(id) })
  const attempt = runtime.beginResumeAttempt(id, {}, owner)
  const handle = await attempt.result
  assert.equal(attempt.ownsHandle?.(handle), true)
  const retirement = attempt.retire({ published })
  await handle.close()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([retirement, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('dedicated owner did not retire')), 1000) })])
  } finally { clearTimeout(timer) }
  assert.deepEqual(deaths, [owner])
  assert.ok(replacement)
  assert.equal(runtime.resumeOwner(id), replacement)
  assert.equal(runtime.resumeOwner(siblingId), siblingOwner)
  await sibling.send([{ type: 'text', text: 'sibling remains available' }])
  const fresh = await runtime.beginResumeAttempt(id, {}, replacement).result
  assert.equal(fresh.id, id)
})


test('an abandoned gated ACP tool refusal cannot retry or change capability', async t => {
  const { mkdtemp, rm, writeFile } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const dir = await mkdtemp(join(tmpdir(), 'acp-refusal-retired-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const gate = join(dir, 'continue')
  const { runtime, opened } = await storedAgent(t, root => ({ target: { cwd: root }, sibling: { cwd: root } }),
    { FAKE_ACP_LOAD_GATE: gate, FAKE_ACP_LOAD_REFUSE_TOOLS: '1' }, true, false, true)
  const sibling = await runtime.createSession({ cwd: dir })
  const owner = runtime.resumeOwner(sessionId('target'))
  const attempt = runtime.beginResumeAttempt(sessionId('target'), {}, owner)
  const rejected = assert.rejects(attempt.result, /given up|retired/)
  for (let n = 0; n < 500 && !opened().some(one => one.method === 'session/load' && one.sessionId === 'target'); n++) await new Promise(resolve => setTimeout(resolve, 10))
  assert.ok(opened().some(one => one.method === 'session/load' && one.sessionId === 'target'))
  const retirement = attempt.retire({ published: false })
  await writeFile(gate, 'go'); await rejected
  assert.equal(opened().filter(one => one.method === 'session/load' && one.sessionId === 'target').length, 1, 'no fallback request after abandonment')
  assert.equal(runtime.info.capabilities.pluginTools, true, 'abandoned refusal does not change capability')
  await sibling.send([{ type: 'text', text: 'still available' }])
  await runtime.dispose(); await retirement
})

test('an active ACP tool refusal still retries without the bridge', async t => {
  const { runtime, opened } = await storedAgent(t, root => ({ target: { cwd: root } }),
    { FAKE_ACP_LOAD_REFUSE_TOOLS: '1' }, true, false, true)
  const live = await runtime.resumeSession(sessionId('target'))
  assert.equal(live.id, sessionId('target'))
  assert.equal(opened().filter(one => one.method === 'session/load' && one.sessionId === 'target').length, 2)
  assert.equal(runtime.info.capabilities.pluginTools, false)
})


test('an abandoned fallback authentication refusal cannot change account state', async t => {
  const { mkdtemp, rm, writeFile } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const dir = await mkdtemp(join(tmpdir(), 'acp-fallback-auth-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const gate = join(dir, 'auth-reply')
  const { runtime, opened } = await storedAgent(t, root => ({ target: { cwd: root } }),
    { FAKE_ACP_LOAD_REFUSE_TOOLS: '1', FAKE_ACP_FALLBACK_AUTH_GATE: gate }, true, false, true)
  const attempt = runtime.beginResumeAttempt(sessionId('target'), {}, runtime.resumeOwner(sessionId('target')))
  const rejected = assert.rejects(attempt.result)
  for (let n = 0; n < 500 && opened().filter(one => one.method === 'session/load' && one.sessionId === 'target').length < 2; n++) await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(opened().filter(one => one.method === 'session/load' && one.sessionId === 'target').length, 2, 'fallback reached the gated peer')
  const before = await runtime.getAccount()
  const retirement = attempt.retire({ published: false })
  await writeFile(gate, 'go'); await rejected
  assert.deepEqual(await runtime.getAccount(), before)
  await runtime.dispose(); await retirement
})

test('a failed dedicated ACP worker stop does not retire its owner', async t => {
  const { AcpConnection } = await import('@harnessdesk/transport-acp')
  const { runtime } = await storedAgent(t, root => ({ target: { cwd: root } }), { FAKE_ACP_NO_CLOSE: '1' })
  const id = sessionId('target'), owner = runtime.resumeOwner(id), deaths: object[] = []
  runtime.onResumeOwnerDied(value => deaths.push(value))
  const attempt = runtime.beginResumeAttempt(id, {}, owner)
  const handle = await attempt.result
  const retirement = attempt.retire({ published: false })
  const original = AcpConnection.prototype.stop, worker = runtime.connectionFor(id)
  const failed = t.mock.method(AcpConnection.prototype, 'stop', function (this: InstanceType<typeof AcpConnection>) {
    if (this === worker) return Promise.reject(new Error('synthetic stop failure'))
    return original.call(this)
  })
  try {
    await handle.close().catch(() => {})
    assert.ok(failed.mock.calls.length > 0, 'the dedicated stop was attempted')
    assert.deepEqual(deaths, [], 'a rejected stop is not owner death')
    assert.equal(runtime.resumeOwner(id), owner)
    assert.throws(() => runtime.beginResumeAttempt(id, {}, owner), /retired/)
  } finally {
    failed.mock.restore()
    await runtime.dispose()
    await retirement
  }
  assert.deepEqual(deaths, [owner], 'successful disposal retires the original owner')
})
