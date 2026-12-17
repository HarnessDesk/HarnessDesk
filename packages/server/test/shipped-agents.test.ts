import assert from 'node:assert/strict'
import { readdir } from 'node:fs/promises'
import { test, type TestContext } from 'node:test'

import { narrower, runtimeId, type CeilingLevel, type SeatPlan, type Session } from '@harnessdesk/protocol'

import { Agents } from '../src/agents.js'
import { builtinAgentRoot } from '../src/host.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { Client, start, stop } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

/**
 * The Agents that ship with the app, each held to what a person relies on: it
 * parses with nothing wrong — not even a warning — it names runtimes and never
 * a model, its ceiling is the one this phase gives it, its brief says how it
 * reports and what it must never do, and it seats on the runtimes a desk
 * registers under those ids.
 */

/** What a shipped Agent is pinned to: the ceiling this phase gives it, and the words the flows that use it branch on. */
interface Shipped {
  readonly ceiling: CeilingLevel
  readonly answers: readonly string[]
}

const SHIPPED: Readonly<Record<string, Shipped>> = {
  'api-reviewer': { ceiling: 'read', answers: ['approve', 'request-changes'] },
  'code-reviewer': { ceiling: 'read', answers: ['approve', 'request-changes'] },
  implementer: { ceiling: 'publish', answers: ['published', 'committed', 'disagree', 'agreed'] },
  judge: { ceiling: 'read', answers: ['picked', 'neither'] },
  merger: { ceiling: 'merge', answers: ['merged', 'refused'] },
  'performance-reviewer': { ceiling: 'edit', answers: ['approve', 'request-changes'] },
  'requirements-analyst': { ceiling: 'edit', answers: ['agreed', 'disagree', 'met', 'not-met'] },
  researcher: { ceiling: 'edit', answers: ['gathered'] },
  'security-reviewer': { ceiling: 'read', answers: ['approve', 'request-changes'] },
  'test-reviewer': { ceiling: 'edit', answers: ['approve', 'request-changes'] },
}

/** No shipped Agent's description or brief may name a vendor, a product or a model — only `prefer` names runtimes. */
const NAMES_A_VENDOR = /\b(claude|codex|cursor|opencode|gemini|gpt|opus|sonnet)\b/i

test('the ten ship, and nothing else does', async () => {
  const folders = (await readdir(builtinAgentRoot(), { withFileTypes: true }))
    .filter((one) => one.isDirectory())
    .map((one) => one.name)
    .sort()
  assert.deepEqual(folders, Object.keys(SHIPPED).sort())
})

test('each parses with nothing wrong, names runtimes and not models, and says how it reports and what it never does', async () => {
  const agents = new Agents({ user: tempDir('hd-shipped-user-'), builtin: builtinAgentRoot() })
  for (const [id, { ceiling, answers }] of Object.entries(SHIPPED)) {
    const entry = await agents.read(id)
    assert.ok(entry, `${id} is listed`)
    assert.deepEqual(entry.problems, [], `${id} has nothing wrong with it`)
    assert.equal(entry.origin, 'builtin')
    const definition = entry.definition
    assert.ok(definition, `${id} parsed`)
    assert.equal(definition.ceiling, ceiling, `${id}'s ceiling`)
    assert.equal(definition.ceilingFrom, 'ceiling', `${id} is written with the key this build writes`)
    assert.deepEqual(
      definition.prefer,
      [{ runtime: 'claude-code' }, { runtime: 'codex' }, { runtime: 'cursor' }, { runtime: 'opencode' }],
      `${id} names runtimes, in the one order every shipped Agent uses`,
    )
    assert.ok(definition.description && definition.description.length <= 120, `${id} says what it is for in one line`)
    assert.doesNotMatch(
      `${definition.description ?? ''}\n${definition.brief}`,
      NAMES_A_VENDOR,
      `${id} names no vendor, product or model — only \`prefer\` names a runtime`,
    )
    assert.deepEqual(definition.answers, answers, `${id} answers what the flows that use it depend on`)
    for (const word of answers) {
      // With its closing backtick: without it, `Verdict: approved` would pass for "approve", and
      // `Verdict: picked <branch> at <commit>` for "picked". Every answer word sits in a closed code span.
      assert.ok(
        definition.brief.includes('`Verdict: ' + word + '`'),
        `${id}'s brief ends a report on its own answer word, verbatim and nothing after it: \`Verdict: ${word}\``,
      )
    }
    assert.ok(definition.brief.includes('## How to report'), `${id}'s brief says how it reports`)
    // A report ends on its `Verdict:` line for a conversation, which has no board; this sentence carries that word
    // onto a flow's card. The judge's was lost once, in a rewrite of its last lines, while every other check here
    // stayed green.
    assert.ok(
      definition.brief.includes('On a board card, finish the card with'),
      `${id}'s brief says what to finish a board card with`,
    )
    assert.ok(definition.brief.includes('## What you never do'), `${id}'s brief says what it must never do`)
    assert.ok(/Verdict:/.test(definition.brief), `${id}'s brief ends a report on a verdict line`)
  }
})

/**
 * Issue #1082: a Seat's own sandbox may refuse a child process a listening
 * socket, and a reviewer took that for a broken change. Every Agent that
 * verifies someone else's work is told to run a declared check through the
 * desk instead, and that a refusal from its own sandbox is never a verdict.
 */
test('every reviewing and accepting Agent runs server checks through run_check, and never fails a change for its own sandbox', async () => {
  const agents = new Agents({ user: tempDir('hd-shipped-user-'), builtin: builtinAgentRoot() })
  for (const id of ['api-reviewer', 'code-reviewer', 'performance-reviewer', 'requirements-analyst', 'security-reviewer', 'test-reviewer']) {
    const brief = (await agents.read(id))?.definition?.brief ?? ''
    assert.ok(brief.includes('`run_check`'), `${id}'s brief names run_check`)
    assert.ok(brief.includes('`EPERM`'), `${id}'s brief names the refusal it may see`)
    assert.ok(brief.includes('never answer a failing verdict for that reason alone'), `${id}'s brief keeps its sandbox out of its verdict`)
    assert.ok(brief.includes('nothing the repository ignores'), `${id}'s brief says run_check's checkout lacks ignored files`)
    assert.ok(brief.includes('on the committed change your card was handed'), `${id}'s brief says run_check checks the committed change, not its edits`)
  }
})

// #1089/#1090: the same workflow applies to every review card. The tool
// describes which decisions it accepts and whose card may submit them.
test('every finding-raising Agent is directed to the shared finding tools and ownership rules', async () => {
  const agents = new Agents({ user: tempDir('hd-shipped-user-'), builtin: builtinAgentRoot() })
  for (const id of ['api-reviewer', 'code-reviewer', 'performance-reviewer', 'security-reviewer', 'test-reviewer']) {
    const brief = (await agents.read(id))?.definition?.brief ?? ''
    assert.match(brief, /`list_findings` and `review_candidates`/, id)
    assert.match(brief, /tool’s ownership and decision rules before you finish/, id)
    assert.match(brief, /`raise_finding` for new findings/, id)
  }
})

/** A desk with the four runtimes the shipped Agents name, each a fake registered under its real id. */
const desk = async (t: TestContext, ids: readonly string[] = ['claude-code', 'codex', 'cursor', 'opencode']) => {
  const harness = await start()
  t.after(() => stop(harness))
  const fakes = ids.map((id) => new FakeRuntime({ id: runtimeId(id), name: id }))
  for (const fake of fakes) {
    harness.host.register(fake)
    await fake.start()
  }
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const work = tempDir('hd-shipped-work-')
  await client.call('workspace/open', { path: work })
  return { fakes, client, work }
}

test('each would sit on the first runtime it names, and seats there, holding read', async (t) => {
  const { fakes, client, work } = await desk(t)
  const plans = (await client.call('agent/seat/dry', { ids: Object.keys(SHIPPED) })) as SeatPlan[]
  // By id, not by count: a verb that drops one plan and repeats another still returns ten.
  assert.deepEqual(
    plans.map((plan) => plan.id).sort(),
    Object.keys(SHIPPED).sort(),
    'a plan for every one of the ten shipped Agents, none dropped and none duplicated',
  )
  for (const plan of plans) {
    assert.equal(plan.blocked, null, `${plan.id} can be weighed`)
    assert.equal(plan.winner, 0, `${plan.id} would sit on the first runtime it names`)
  }
  for (const id of Object.keys(SHIPPED)) {
    const session = (await client.call('agent/seat', { id, cwd: work })) as Session
    assert.equal(session.settings?.agent, id)
    assert.equal(String(session.runtime), 'claude-code')
    // Seated with no grant, so each holds edit here whatever its ceiling: a ceiling is never a grant.
    assert.deepEqual(session.settings?.ceiling, { level: narrower(SHIPPED[id]!.ceiling, 'edit'), hold: 'asked' })
  }
  assert.equal(fakes[0]?.sessions.size, Object.keys(SHIPPED).length)
})

test('with the first runtime not on this desk, each of the ten moves down its own list and says why', async (t) => {
  const { client, work } = await desk(t, ['codex', 'cursor'])
  for (const id of Object.keys(SHIPPED)) {
    const session = (await client.call('agent/seat', { id, cwd: work })) as Session
    assert.equal(String(session.runtime), 'codex', `${id} sits on the next runtime it names`)
    assert.deepEqual(
      session.settings?.passedOver?.map((one) => [one.runtimeName, one.reason?.kind, one.fix?.kind]),
      [['Claude', 'notInstalled', 'add']],
      `${id} says why it passed over the first runtime it names`,
    )
  }
})

test('a shipped Agent accepts the only available runtime’s default model and effort', async (t) => {
  const { client, work } = await desk(t, ['opencode'])
  const [plan] = (await client.call('agent/seat/dry', { ids: ['implementer'] })) as SeatPlan[]
  assert.equal(plan?.winner, 3)
  assert.deepEqual(plan.candidates[3]?.seat, { runtime: 'opencode' })
  const session = (await client.call('agent/seat', { id: 'implementer', cwd: work })) as Session
  assert.equal(session.runtime, 'opencode')
  assert.equal(session.settings?.model, 'fake-1')
  assert.equal(session.settings?.passedOver?.length, 3)
})

test('with nothing added, the first candidate still explains why a shipped Agent cannot sit', async (t) => {
  const { client } = await desk(t, [])
  const [plan] = (await client.call('agent/seat/dry', { ids: ['implementer'] })) as SeatPlan[]
  assert.equal(plan?.winner, null)
  assert.equal(plan.candidates[0]?.runtimeName, 'Claude')
  assert.deepEqual(plan.candidates[0]?.reason, { kind: 'notInstalled', added: false })
})
