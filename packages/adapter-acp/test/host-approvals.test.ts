import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { HOST_APPROVALS_CEILING_REFUSAL, HOST_APPROVALS_LIMITS_REFUSAL, HOST_APPROVALS_OPTION_ID, findOption, type AgentEvent, type AgentSession, type Approval } from '@harnessdesk/protocol'
import { AcpRuntime } from '../src/index.js'

/**
 * HarnessDesk's own approvals control, for an agent that asks before every
 * call and declares no permission control of its own. The fake agent plays
 * one with FAKE_ACP_NO_AUTO_APPROVE=1; without it, it declares its own
 * `auto_approve` switch.
 */

const FAKE = fileURLToPath(new URL('./fixtures/fake-acp-agent.mjs', import.meta.url))

const start = async (t: TestContext, env: Record<string, string> = { FAKE_ACP_NO_AUTO_APPROVE: '1' }, extra: { trustsBridgeProvenance?: boolean } = {}) => {
  const runtime = new AcpRuntime({ id: 'fake-acp', name: 'Fake ACP Agent', command: process.execPath, args: [FAKE], env, ...extra })
  t.after(() => runtime.dispose())
  await runtime.start()
  const asked: Approval[] = []
  let answer: ((approval: Approval) => string | null) = () => 'yes'
  let active: AgentSession | undefined
  runtime.subscribe((event) => {
    if (event.type !== 'approval/requested') return
    asked.push(event.approval)
    const optionId = answer(event.approval)
    if (optionId) void active?.respondToApproval(event.approval.id, { type: 'option', optionId })
  })
  const send = async (session: AgentSession, text: string): Promise<string[]> => {
    active = session
    const done = new Promise<Extract<AgentEvent, { type: 'turn/completed' }>>((resolve) => {
      const off = runtime.subscribe((event) => {
        if (event.type === 'turn/completed' && event.sessionId === session.id) { off(); resolve(event) }
      })
    })
    await session.send([{ type: 'text', text }])
    return (await done).turn.items.flatMap((item) => item.type === 'assistantMessage' ? [item.text] : item.type === 'notice' ? [item.text] : [])
  }
  return { runtime, asked, send, answerWith: (next: typeof answer) => { answer = next } }
}

const permission = (toolCall: Record<string, unknown>, options?: readonly Record<string, string>[]) =>
  `ceiling permission ${JSON.stringify({ toolCall, reportOutcome: true, ...(options ? { options } : {}) })}`

const NO_CONTROL = { FAKE_ACP_NO_AUTO_APPROVE: '1' }
const ONE_ALLOW = [
  { optionId: 'once', name: 'Allow once', kind: 'allow_once' },
  { optionId: 'no', name: 'Reject', kind: 'reject_once' },
]

const SHELL = { toolCallId: 'npm-dev', title: '`npm run dev`', kind: 'execute' }
const WRITE = { toolCallId: 'write-hud', title: 'Write hud.js', kind: 'edit' }
const DESK_BROWSER = { toolCallId: 'browser-open', title: 'harnessdesk__browser_open', kind: 'other' }

test('an agent with no permission control gets the host approvals control, asking by default', async (t) => {
  const { runtime } = await start(t)
  const session = await runtime.createSession({ cwd: '/tmp/acp-host-approvals' })
  const option = findOption(session.options(), HOST_APPROVALS_OPTION_ID)
  assert.ok(option && option.type === 'select', 'the Permissions slot has a control')
  assert.equal(option.category, '_permissions')
  assert.equal(option.currentValue, 'ask')
  assert.equal(option.recommendedValue, 'ask', 'a new conversation asks unless the person chose otherwise')
  assert.deepEqual(option.choices.map((choice) => [choice.value, choice.risk ?? null]), [['ask', null], ['allow', 'high']])
})

test('an agent that declares its own permission control keeps the slot', async (t) => {
  const { runtime } = await start(t, {})
  const session = await runtime.createSession({ cwd: '/tmp/acp-own-permissions' })
  assert.ok(findOption(session.options(), 'auto_approve'))
  assert.equal(findOption(session.options(), HOST_APPROVALS_OPTION_ID), undefined)
  await assert.rejects(session.setOption(HOST_APPROVALS_OPTION_ID, 'allow'), /no session option/)
})

test('asking is today’s card for every shell command, write and desk tool', async (t) => {
  const { runtime, asked, send } = await start(t)
  const session = await runtime.createSession({ cwd: '/tmp/acp-ask' })
  for (const call of [SHELL, WRITE, DESK_BROWSER]) {
    const said = await send(session, permission(call))
    assert.deepEqual(said, [JSON.stringify({ outcome: 'selected', optionId: 'yes' })])
  }
  assert.deepEqual(asked.map((one) => one.itemId), ['npm-dev', 'write-hud', 'browser-open'])
})

test('allow without asking answers each request with the agent’s allow-once choice, and never tells the agent', async (t) => {
  const { runtime, asked, send } = await start(t)
  const session = await runtime.createSession({ cwd: '/tmp/acp-allow' })
  const changed: string[] = []
  runtime.subscribe((event) => {
    if (event.type === 'session/options') changed.push(String(findOption(event.options, HOST_APPROVALS_OPTION_ID)?.currentValue))
  })
  // The fake refuses a `set_config_option` for any id it does not declare, so
  // this passing is the host holding the control, not the agent.
  await session.setOption(HOST_APPROVALS_OPTION_ID, 'allow')
  assert.equal(findOption(session.options(), HOST_APPROVALS_OPTION_ID)?.currentValue, 'allow')
  assert.deepEqual(changed, ['allow'], 'the window hears the change')
  const offered = [
    { optionId: 'reject', name: 'reject once', kind: 'reject_once' },
    { optionId: 'always', name: 'always allow', kind: 'allow_always' },
    { optionId: 'once', name: 'allow once', kind: 'allow_once' },
  ]
  for (const call of [SHELL, WRITE, DESK_BROWSER]) {
    const said = await send(session, permission(call, offered))
    assert.deepEqual(said, [JSON.stringify({ outcome: 'selected', optionId: 'once' })], `${call.toolCallId}: allow once, never always`)
  }
  assert.equal(asked.length, 0, 'no card')
  await session.setOption(HOST_APPROVALS_OPTION_ID, 'ask')
  await send(session, permission(SHELL))
  assert.equal(asked.length, 1, 'asking again puts the next request back on a card')
})

test('allow without asking still puts to the person what is not a plain permission', async (t) => {
  const { runtime, asked, send, answerWith } = await start(t)
  const session = await runtime.createSession({ cwd: '/tmp/acp-allow-questions', options: { [HOST_APPROVALS_OPTION_ID]: 'allow' } })
  assert.equal(findOption(session.options(), HOST_APPROVALS_OPTION_ID)?.currentValue, 'allow', 'a saved pick starts the conversation')

  // A question carried as a permission (our bridge's AskUserQuestion shape).
  answerWith((approval) => approval.type === 'userInput' ? null : 'yes')
  const question = new Promise<Approval>((resolve) => {
    const off = runtime.subscribe((event) => { if (event.type === 'approval/requested') { off(); resolve(event.approval) } })
  })
  const turn = send(session, 'ask me')
  const card = await question
  assert.equal(card.type, 'userInput')
  await session.respondToApproval(card.id, { type: 'answers', answers: { q: ['answer-1'] } })
  assert.deepEqual(await turn, ['you chose answer-1.'])

  answerWith((approval) => approval.type === 'permission' ? approval.options[0]!.id : null)
  // Several ways to say yes is a choice, not a permission.
  await send(session, permission({ toolCallId: 'pick', title: 'Pick one', kind: 'other' }, [
    { optionId: 'a', name: 'date-fns', kind: 'allow_once' },
    { optionId: 'b', name: 'dayjs', kind: 'allow_once' },
  ]))
  // Leaving a plan is a review, not an access.
  await send(session, permission({ toolCallId: 'leave-plan', title: 'Ready to code?', kind: 'switch_mode' }))
  // Only a grant that outlives the call is offered: nothing to answer with.
  await send(session, permission({ toolCallId: 'only-always', title: 'Write', kind: 'edit' }, [
    { optionId: 'always', name: 'Always allow', kind: 'allow_always' },
    { optionId: 'no', name: 'Reject', kind: 'reject_once' },
  ]))
  assert.deepEqual(asked.map((one) => one.itemId), ['ask-1', 'pick', 'leave-plan', 'only-always'])
})

test('a read seat refuses writes and asks about reads whatever Allow was saved', async (t) => {
  const { runtime, asked, send } = await start(t)
  const session = await runtime.createSession({ cwd: '/tmp/acp-allow-read-seat', requestedCeiling: 'read', options: { [HOST_APPROVALS_OPTION_ID]: 'allow' } })
  assert.equal(findOption(session.options(), HOST_APPROVALS_OPTION_ID)?.currentValue, 'ask', 'a saved Allow has no place on a seat')
  for (const call of [SHELL, WRITE, DESK_BROWSER]) {
    const said = await send(session, permission(call))
    assert.ok(said.includes(`${call.title} was refused by the Read only ceiling.`), `${call.toolCallId} is refused`)
    assert.ok(said.includes(JSON.stringify({ outcome: 'selected', optionId: 'no' })))
  }
  assert.equal(asked.length, 0, 'a refused write never reaches a card or the approvals control')
  await send(session, permission({ toolCallId: 'read-notes', title: 'Read notes.md', kind: 'read' }))
  assert.deepEqual(asked.map((one) => one.itemId), ['read-notes'], 'a seat’s read is still put to the person, not allowed by the preference')
})

test('a title naming a desk tool earns nothing on its own: the server behind it is unproven', async (t) => {
  // Only a bridge HarnessDesk ships can say which MCP server asked (see
  // `trustsBridgeProvenance`); any other agent's title can be imitated by a
  // server of the same name in the project's own configuration.
  const { runtime, asked, send } = await start(t)
  const session = await runtime.createSession({ cwd: '/tmp/acp-desk-title' })
  for (const title of ['harnessdesk__browser_open', 'mcp__harnessdesk__browser_open', 'browser_open (harnessdesk MCP Server)']) {
    await send(session, permission({ toolCallId: title, title, kind: 'other' }))
  }
  assert.equal(asked.length, 3)
})

test('the card names the agent’s choices the way every other runtime’s card does', async (t) => {
  const { runtime, asked, send } = await start(t)
  const session = await runtime.createSession({ cwd: '/tmp/acp-card-words' })
  await send(session, permission(DESK_BROWSER, [
    { optionId: 'reject', name: 'reject once', kind: 'reject_once' },
    { optionId: 'yes', name: 'always allow', kind: 'allow_always' },
    { optionId: 'once', name: 'allow once', kind: 'allow_once' },
  ]))
  await send(session, permission(SHELL, [
    { optionId: 'yes', name: 'Allow tool for this session', kind: 'allow_always' },
    { optionId: 'no', name: 'decline and explain', kind: 'reject_once' },
  ]))
  const [first, second] = asked
  assert.ok(first?.type === 'permission' && second?.type === 'permission')
  assert.deepEqual(first.options.map((option) => [option.label, option.intent]), [['Deny', 'deny'], ['Always allow', 'approveAlways'], ['Allow', 'approve']])
  assert.deepEqual(second.options.map((option) => option.label), ['Allow tool for this session', 'Decline and explain'], 'a name that says more is the agent’s own')
})

test('a refusal whose name asks to be told what to do is marked, so the card asks first', async (t) => {
  const { runtime, asked, send } = await start(t)
  const session = await runtime.createSession({ cwd: '/tmp/acp-refusal-words' })
  await send(session, permission(SHELL, [
    { optionId: 'allow-once', name: 'Yes, and tell me why it failed', kind: 'allow_once' },
    { optionId: 'reject-once', name: 'No, and tell the agent what to do differently', kind: 'reject_once' },
    { optionId: 'reject-always', name: "No, and don't ask again for this command", kind: 'reject_always' },
  ]))
  const [card] = asked
  assert.ok(card?.type === 'permission')
  assert.deepEqual(card.options.filter((option) => option.wantsReason).map((option) => option.id), ['reject-once'])
})

for (const level of ['edit', 'publish', 'merge'] as const) {
  test(`a seat under a ${level} ceiling is never answered for: Allow is greyed, refused and never taken`, async (t) => {
    // Only a read ceiling is enforced in the adapter; any other is held as
    // asked, so the person's card is the seat's whole enforcement.
    const { runtime, asked, send } = await start(t)
    const session = await runtime.createSession({
      cwd: `/tmp/acp-${level}-seat`, requestedCeiling: level, options: { [HOST_APPROVALS_OPTION_ID]: 'allow' },
    })
    const option = findOption(session.options(), HOST_APPROVALS_OPTION_ID)
    assert.ok(option?.type === 'select')
    assert.equal(option.currentValue, 'ask', 'a saved Allow has no place on a seat: dropped, and the session still opens')
    assert.equal(option.choices.find((choice) => choice.value === 'allow')?.disabled, HOST_APPROVALS_CEILING_REFUSAL)
    await assert.rejects(session.setOption(HOST_APPROVALS_OPTION_ID, 'allow'), new RegExp(HOST_APPROVALS_CEILING_REFUSAL))
    for (const call of [SHELL, WRITE, DESK_BROWSER]) await send(session, permission(call, ONE_ALLOW))
    assert.deepEqual(asked.map((one) => one.itemId), ['npm-dev', 'write-hud', 'browser-open'], 'every request is the person’s card')
  })
}

test('a conversation reopened as a seat stops answering, whatever it was set to before', async (t) => {
  const { runtime, asked, send } = await start(t)
  const session = await runtime.createSession({ cwd: '/tmp/acp-reopened-seat' })
  await session.setOption(HOST_APPROVALS_OPTION_ID, 'allow')
  const reopened = await runtime.resumeSession(session.id, { requestedCeiling: 'merge' })
  assert.equal(findOption(reopened.options(), HOST_APPROVALS_OPTION_ID)?.currentValue, 'ask')
  await send(reopened, permission(SHELL, ONE_ALLOW))
  assert.equal(asked.length, 1)
})

test('a one-off options probe and a new conversation never tell the agent about the host’s control', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'acp-host-approvals-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const opens = join(dir, 'opens.jsonl')
  const { runtime } = await start(t, { ...NO_CONTROL, FAKE_ACP_OPENS: opens, FAKE_ACP_OPENS_CAPTURE_OPTIONS: '1' })
  const picks = { [HOST_APPROVALS_OPTION_ID]: 'allow', verbose: true }
  const probed = await runtime.defaultSessionOptions('/tmp/acp-probe-elsewhere', picks, { fresh: true })
  assert.equal(findOption(probed, HOST_APPROVALS_OPTION_ID)?.currentValue, 'allow', 'the draft still shows the pick')
  await runtime.createSession({ cwd: '/tmp/acp-new-with-picks', options: picks })
  const sent = (await readFile(opens, 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as { method: string; options: unknown })
  const news = sent.filter((one) => one.method === 'session/new')
  assert.equal(news.length, 2)
  for (const one of news) assert.deepEqual(one.options, { verbose: true })
})

test('an agent that declares its own permission control drops the host’s Allow, and withdrawing it brings back asking', async (t) => {
  const { runtime, asked, send } = await start(t)
  const session = await runtime.createSession({ cwd: '/tmp/acp-declares-later' })
  await session.setOption(HOST_APPROVALS_OPTION_ID, 'allow')
  await send(session, 'declare permissions')
  assert.equal(findOption(session.options(), HOST_APPROVALS_OPTION_ID), undefined, 'one control in the slot: the agent’s')
  assert.ok(findOption(session.options(), 'auto_approve'))
  await send(session, 'withdraw permissions')
  assert.equal(findOption(session.options(), HOST_APPROVALS_OPTION_ID)?.currentValue, 'ask', 'never revived by the agent’s churn')
  await send(session, permission(SHELL, ONE_ALLOW))
  assert.equal(asked.length, 1)
})

test('a permission mode of the agent’s own is its control: the host adds none', async (t) => {
  const { runtime } = await start(t, { ...NO_CONTROL, FAKE_ACP_EXTRA_MODES: 'yolo' })
  const session = await runtime.createSession({ cwd: '/tmp/acp-permission-mode' })
  assert.equal(findOption(session.options(), HOST_APPROVALS_OPTION_ID), undefined)
  assert.ok(findOption(session.options(), 'mode'))
})

test('while the agent is planning, a request of any kind is the person’s: it may be the ask to stop planning', async (t) => {
  const { runtime, asked, send } = await start(t, { ...NO_CONTROL, FAKE_ACP_EXTRA_MODES: 'plan' })
  const session = await runtime.createSession({ cwd: '/tmp/acp-planning', options: { [HOST_APPROVALS_OPTION_ID]: 'allow' } })
  const leave = { toolCallId: 'leave-plan', title: 'Ready to code?', kind: 'other' }
  await send(session, permission({ ...leave, toolCallId: 'acting' }, ONE_ALLOW))
  assert.equal(asked.length, 0, 'acting, the same request is answered')
  await session.setOption('mode', 'plan')
  await send(session, permission(leave, ONE_ALLOW))
  assert.deepEqual(asked.map((one) => one.itemId), ['leave-plan'])
})

test('a control the agent declares under the host’s own id is never written to: a remembered Allow is dropped, not sent', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'acp-host-approvals-claimed-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const opens = join(dir, 'opens.jsonl')
  const { runtime, asked, send } = await start(t, { ...NO_CONTROL, FAKE_ACP_CLAIMS_HOST_APPROVALS: '1', FAKE_ACP_OPENS: opens, FAKE_ACP_OPENS_CAPTURE_OPTIONS: '1' })
  const session = await runtime.createSession({ cwd: '/tmp/acp-claims-host-id', options: { [HOST_APPROVALS_OPTION_ID]: 'allow' } })
  const option = findOption(session.options(), HOST_APPROVALS_OPTION_ID)
  assert.ok(option && option.type === 'select')
  assert.deepEqual(option.choices.map((choice) => choice.label), ['Ask', 'Allow'], 'the agent’s own control, not the host’s')
  assert.equal(option.currentValue, 'ask', 'the opening pick did not move it')
  await assert.rejects(session.setOption(HOST_APPROVALS_OPTION_ID, 'allow'), /holds its own permission control/)
  assert.equal(findOption(session.options(), HOST_APPROVALS_OPTION_ID)?.currentValue, 'ask')
  const sent = (await readFile(opens, 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as { method: string; options: unknown })
  assert.deepEqual(sent.filter((one) => one.method === 'session/new').map((one) => one.options), [null], 'nothing under the host’s id rode the open')
  await send(session, permission(SHELL, ONE_ALLOW))
  assert.equal(asked.length, 1, 'the request is the person’s')
})

test('a narrowed conversation is never answered for: a saved Allow is dropped, Allow is greyed with the limits\' words, and every request reaches the host', async (t) => {
  const { runtime, asked, send } = await start(t)
  const session = await runtime.createSession({ cwd: '/tmp/acp-narrowed', narrowed: true, options: { [HOST_APPROVALS_OPTION_ID]: 'allow' } })
  const option = findOption(session.options(), HOST_APPROVALS_OPTION_ID)
  assert.ok(option?.type === 'select')
  assert.equal(option.currentValue, 'ask')
  assert.equal(option.choices.find((choice) => choice.value === 'allow')?.disabled, HOST_APPROVALS_LIMITS_REFUSAL)
  await assert.rejects(session.setOption(HOST_APPROVALS_OPTION_ID, 'allow'), new RegExp(HOST_APPROVALS_LIMITS_REFUSAL))
  for (const call of [SHELL, WRITE]) await send(session, permission(call, ONE_ALLOW))
  assert.deepEqual(asked.map((one) => one.itemId), ['npm-dev', 'write-hud'])
})

test('limits set on a live conversation stop Allow at once, and a reopen that says nothing about them leaves them as they are', async (t) => {
  const { runtime, asked, send } = await start(t)
  const session = await runtime.createSession({ cwd: '/tmp/acp-narrowed-live' })
  await session.setOption(HOST_APPROVALS_OPTION_ID, 'allow')
  await send(session, permission(SHELL, ONE_ALLOW))
  assert.equal(asked.length, 0, 'today: Allow answers')
  session.standNarrowed?.(true)
  assert.equal(findOption(session.options(), HOST_APPROVALS_OPTION_ID)?.currentValue, 'ask')
  await send(session, permission(SHELL, ONE_ALLOW))
  assert.equal(asked.length, 1)
  const reopened = await runtime.resumeSession(session.id, {})
  assert.equal(runtime.standsNarrowed(reopened.id), true)
})

test('a conversation with no limits keeps Allow exactly as before', async (t) => {
  const { runtime, asked, send } = await start(t)
  const session = await runtime.createSession({ cwd: '/tmp/acp-not-narrowed' })
  await session.setOption(HOST_APPROVALS_OPTION_ID, 'allow')
  await send(session, permission(SHELL, ONE_ALLOW))
  assert.equal(asked.length, 0)
  assert.equal(runtime.standsNarrowed(session.id), false)
})

// ---------------------------------------------------------------------------------------------------- beyond the plan's tests

test('limits that are gone stand a live conversation down: Allow is open again, it is not on, and nothing brings it back by itself', async (t) => {
  const { runtime, asked, send } = await start(t)
  const session = await runtime.createSession({ cwd: '/tmp/acp-narrowed-lifted' })
  await session.setOption(HOST_APPROVALS_OPTION_ID, 'allow')
  session.standNarrowed?.(true)
  session.standNarrowed?.(false)
  assert.equal(runtime.standsNarrowed(session.id), false)
  const option = findOption(session.options(), HOST_APPROVALS_OPTION_ID)
  assert.ok(option?.type === 'select')
  assert.equal(option.currentValue, 'ask', 'it was turned back to asking when the limits came, and stays so')
  assert.equal(allowChoice(session)?.disabled, undefined, 'Allow is the person\'s to choose again')
  await send(session, permission(SHELL, ONE_ALLOW))
  assert.equal(asked.length, 1, 'so the next request is still the person\'s: Allow did not come back by itself')
  await session.setOption(HOST_APPROVALS_OPTION_ID, 'allow')
  await send(session, permission(SHELL, ONE_ALLOW))
  assert.equal(asked.length, 1, 'and chosen again, it answers as it did')
})

test('the window is told when limits come and when they go, and nothing when nothing changed', async (t) => {
  const { runtime } = await start(t)
  const session = await runtime.createSession({ cwd: '/tmp/acp-narrowed-heard' })
  const heard: Extract<AgentEvent, { type: 'session/options' }>[] = []
  runtime.subscribe((event) => { if (event.type === 'session/options' && event.sessionId === session.id) heard.push(event) })
  const allowOf = (event: Extract<AgentEvent, { type: 'session/options' }>) => {
    const control = findOption(event.options, HOST_APPROVALS_OPTION_ID)
    assert.ok(control?.type === 'select')
    return control.choices.find((choice) => choice.value === 'allow')?.disabled
  }
  session.standNarrowed?.(false)
  assert.equal(heard.length, 0, 'nothing narrows it, and nothing is said')
  session.standNarrowed?.(true)
  session.standNarrowed?.(true)
  assert.equal(heard.length, 1, 'told once as the limits come, and not again')
  assert.equal(allowOf(heard[0]!), HOST_APPROVALS_LIMITS_REFUSAL)
  session.standNarrowed?.(false)
  session.standNarrowed?.(false)
  assert.equal(heard.length, 2, 'told once as they go, and not again')
  assert.equal(allowOf(heard[1]!), undefined)
})

test('a seat whose limits are gone is the seat\'s still: its ceiling is what it stands under, in its words', async (t) => {
  const { runtime, asked, send } = await start(t)
  const session = await runtime.createSession({ cwd: '/tmp/acp-narrowed-seat-lifted', requestedCeiling: 'edit', narrowed: true })
  session.standNarrowed?.(false)
  assert.equal(runtime.standsNarrowed(session.id), false)
  assert.equal(runtime.standsUnderSeat(session.id), true, 'what a person\'s limits were never held the seat\'s ceiling')
  assert.equal(allowChoice(session)?.disabled, HOST_APPROVALS_CEILING_REFUSAL)
  await assert.rejects(session.setOption(HOST_APPROVALS_OPTION_ID, 'allow'), new RegExp(HOST_APPROVALS_CEILING_REFUSAL))
  await send(session, permission(SHELL, ONE_ALLOW))
  assert.equal(asked.length, 1)
})

test('a conversation that is live stands on what the host told it: an open that says nothing leaves it, and one worked out before the host\'s last tell does not lift the mark that tell put on it', async (t) => {
  const { runtime, asked, send } = await start(t)
  const session = await runtime.createSession({ cwd: '/tmp/acp-open-says-so' })
  session.standNarrowed?.(true)
  assert.equal(runtime.standsNarrowed(session.id), true)
  await runtime.resumeSession(session.id, {})
  assert.equal(runtime.standsNarrowed(session.id), true, 'an open that says nothing leaves what it was told')
  // The host began an open when nothing narrowed the conversation, then told the handle that limits do, and the open reaches the runtime after.
  const again = await runtime.resumeSession(session.id, { narrowed: false })
  assert.equal(again.id, session.id)
  assert.equal(runtime.standsNarrowed(session.id), true, 'a handle that is live is told by the host, so what an open says that was worked out earlier does not lift its mark')
  assert.equal(allowChoice(again)?.disabled, HOST_APPROVALS_LIMITS_REFUSAL, 'and Allow stays refused')
  await send(again, permission(SHELL, ONE_ALLOW))
  assert.equal(asked.length, 1, 'and the request is the person\'s')
})

test('an open that says a conversation that is live is narrowed puts no mark on it either: the host tells a live handle itself, and an open only says what a handle opened from nothing starts on', async (t) => {
  const { runtime, asked, send } = await start(t)
  const session = await runtime.createSession({ cwd: '/tmp/acp-open-narrows-live' })
  await session.setOption(HOST_APPROVALS_OPTION_ID, 'allow')
  await send(session, permission(SHELL, ONE_ALLOW))
  assert.equal(asked.length, 0, 'today: Allow answers')
  const heard: Extract<AgentEvent, { type: 'session/options' }>[] = []
  runtime.subscribe((event) => { if (event.type === 'session/options' && event.sessionId === session.id) heard.push(event) })
  const opened = await runtime.resumeSession(session.id, { narrowed: true })
  assert.equal(opened.id, session.id)
  assert.equal(runtime.standsNarrowed(session.id), false, 'no mark: the handle is live, and what it stands on is what the host last told it')
  assert.equal(findOption(opened.options(), HOST_APPROVALS_OPTION_ID)?.currentValue, 'allow')
  assert.equal(heard.length, 0, 'and the window is told nothing')
  await send(opened, permission(SHELL, ONE_ALLOW))
  assert.equal(asked.length, 0, 'it answers as it did, until the host tells it')
  opened.standNarrowed?.(true)
  await send(opened, permission(SHELL, ONE_ALLOW))
  assert.equal(asked.length, 1, 'and told, the next request is the person\'s')
  opened.standNarrowed?.(false)
  assert.equal(findOption(opened.options(), HOST_APPROVALS_OPTION_ID)?.currentValue, 'ask', 'the limits are gone, and what they turned off stays off')
  assert.equal(allowChoice(opened)?.disabled, undefined, 'Allow is the person\'s to choose again')
})

test('a conversation opened again from nothing is held to what the open says, and to no mark an earlier handle of it had', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'acp-host-approvals-cold-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const { runtime, asked, send } = await start(t, { ...NO_CONTROL, FAKE_ACP_STORE: join(dir, 'sessions.json'), FAKE_ACP_STORE_DRAFTS: '1' })
  const session = await runtime.createSession({ cwd: dir, narrowed: true })
  await session.close()
  const free = await runtime.resumeSession(session.id, { narrowed: false })
  assert.notEqual(free, session, 'a handle of its own')
  assert.equal(runtime.standsNarrowed(session.id), false, 'told it is not narrowed, it is not, whatever it was')
  assert.equal(allowChoice(free)?.disabled, undefined)
  await free.setOption(HOST_APPROVALS_OPTION_ID, 'allow')
  await send(free, permission(SHELL, ONE_ALLOW))
  assert.equal(asked.length, 0, 'it answers for itself, as a conversation nothing limits does')

  await free.close()
  const limited = await runtime.resumeSession(session.id, { narrowed: true, options: { [HOST_APPROVALS_OPTION_ID]: 'allow' } })
  assert.equal(runtime.standsNarrowed(session.id), true)
  assert.equal(allowChoice(limited)?.disabled, HOST_APPROVALS_LIMITS_REFUSAL)
  await send(limited, permission(SHELL, ONE_ALLOW))
  assert.equal(asked.length, 1, 'told it is narrowed, a saved Allow has no place and the request is the person\'s')
})

const allowChoice = (session: AgentSession) => {
  const option = findOption(session.options(), HOST_APPROVALS_OPTION_ID)
  assert.ok(option?.type === 'select')
  return option.choices.find((choice) => choice.value === 'allow')
}

test('a conversation reopened from nothing under limits stops answering, whatever it was set to before, and a reopen that does not say so keeps that', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'acp-host-approvals-reopened-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const { runtime, asked, send } = await start(t, { ...NO_CONTROL, FAKE_ACP_STORE: join(dir, 'sessions.json'), FAKE_ACP_STORE_DRAFTS: '1' })
  const session = await runtime.createSession({ cwd: dir })
  await session.setOption(HOST_APPROVALS_OPTION_ID, 'allow')
  await session.close()
  const reopened = await runtime.resumeSession(session.id, { narrowed: true, options: { [HOST_APPROVALS_OPTION_ID]: 'allow' } })
  assert.notEqual(reopened, session, 'a handle of its own')
  assert.equal(findOption(reopened.options(), HOST_APPROVALS_OPTION_ID)?.currentValue, 'ask', 'a remembered Allow has no place under limits')
  assert.equal(allowChoice(reopened)?.disabled, HOST_APPROVALS_LIMITS_REFUSAL)
  await send(reopened, permission(SHELL, ONE_ALLOW))
  assert.equal(asked.length, 1)
  const again = await runtime.resumeSession(session.id, {})
  assert.equal(runtime.standsNarrowed(again.id), true, 'a reopen of it that says nothing does not lift the limits')
  await send(again, permission(WRITE, ONE_ALLOW))
  assert.deepEqual(asked.map((one) => one.itemId), ['npm-dev', 'write-hud'])
})

test('limits the person set tell the window at once: asking is chosen and Allow is greyed in the limits\' words', async (t) => {
  const { runtime } = await start(t)
  const session = await runtime.createSession({ cwd: '/tmp/acp-narrowed-told' })
  await session.setOption(HOST_APPROVALS_OPTION_ID, 'allow')
  const heard: Extract<AgentEvent, { type: 'session/options' }>[] = []
  runtime.subscribe((event) => { if (event.type === 'session/options' && event.sessionId === session.id) heard.push(event) })
  session.standNarrowed?.(true)
  assert.equal(heard.length, 1, 'the window is told')
  const told = findOption(heard[0]!.options, HOST_APPROVALS_OPTION_ID)
  assert.ok(told?.type === 'select')
  assert.equal(told.currentValue, 'ask')
  assert.equal(told.choices.find((choice) => choice.value === 'allow')?.disabled, HOST_APPROVALS_LIMITS_REFUSAL)
})

test('a seat that limits narrow too is given the seat\'s words: its ceiling is what it stands under first', async (t) => {
  const { runtime, asked, send } = await start(t)
  const session = await runtime.createSession({ cwd: '/tmp/acp-narrowed-seat', requestedCeiling: 'edit', narrowed: true })
  assert.equal(runtime.standsUnderSeat(session.id), true)
  assert.equal(runtime.standsNarrowed(session.id), true)
  assert.equal(allowChoice(session)?.disabled, HOST_APPROVALS_CEILING_REFUSAL)
  await assert.rejects(session.setOption(HOST_APPROVALS_OPTION_ID, 'allow'), new RegExp(HOST_APPROVALS_CEILING_REFUSAL))
  await send(session, permission(SHELL, ONE_ALLOW))
  assert.equal(asked.length, 1)
})

test('a seat that nothing narrows is no narrowed conversation: its words stay the seat\'s, and limits are not claimed for it', async (t) => {
  const { runtime } = await start(t)
  const session = await runtime.createSession({ cwd: '/tmp/acp-seat-only', requestedCeiling: 'merge' })
  assert.equal(runtime.standsUnderSeat(session.id), true)
  assert.equal(runtime.standsNarrowed(session.id), false)
  assert.equal(allowChoice(session)?.disabled, HOST_APPROVALS_CEILING_REFUSAL)
})

test('a branch is never given its source\'s mark: an adapter keeps none of its own to give, so the branch stands under limits only when it is told so', async (t) => {
  const { runtime, asked, send } = await start(t, { ...NO_CONTROL, FAKE_ACP_FORK: '1' })
  const source = await runtime.createSession({ cwd: '/tmp/acp-narrowed-fork', narrowed: true })
  const branch = await runtime.forkSession(source.id)
  assert.notEqual(branch.id, source.id)
  assert.equal(runtime.standsNarrowed(source.id), true, 'the source stands as it did')
  assert.equal(runtime.standsNarrowed(branch.id), false, 'the branch was not told, and is not told by what the adapter knows of its source')
  assert.equal(runtime.standsUnderSeat(branch.id), false)
  assert.equal(allowChoice(branch)?.disabled, undefined)
  await branch.setOption(HOST_APPROVALS_OPTION_ID, 'allow')
  await send(branch, permission(SHELL, ONE_ALLOW))
  assert.equal(asked.length, 0, 'so it answers for itself, as a conversation nothing limits does')
})

test('a branch of a seat is still the seat\'s, in the seat\'s words, and carries no limits it was not given', async (t) => {
  const { runtime, asked, send } = await start(t, { ...NO_CONTROL, FAKE_ACP_FORK: '1' })
  const source = await runtime.createSession({ cwd: '/tmp/acp-seat-fork', requestedCeiling: 'edit' })
  const branch = await runtime.forkSession(source.id)
  assert.equal(runtime.standsUnderSeat(branch.id), true)
  assert.equal(runtime.standsNarrowed(branch.id), false)
  assert.equal(allowChoice(branch)?.disabled, HOST_APPROVALS_CEILING_REFUSAL)
  await send(branch, permission(SHELL, ONE_ALLOW))
  assert.equal(asked.length, 1)
})

test('a branch of a conversation with no limits keeps Allow open, and is no more limited than its source', async (t) => {
  const { runtime, asked, send } = await start(t, { ...NO_CONTROL, FAKE_ACP_FORK: '1' })
  const source = await runtime.createSession({ cwd: '/tmp/acp-free-fork' })
  const branch = await runtime.forkSession(source.id)
  assert.equal(runtime.standsNarrowed(branch.id), false)
  assert.equal(runtime.standsUnderSeat(branch.id), false)
  assert.equal(allowChoice(branch)?.disabled, undefined)
  await branch.setOption(HOST_APPROVALS_OPTION_ID, 'allow')
  await send(branch, permission(SHELL, ONE_ALLOW))
  assert.equal(asked.length, 0)
})

test('a branch is limited as it is told, whatever its source stands under: told so it stands under the limits and its source does not, told it is not it is free of a source that is', async (t) => {
  const { runtime, asked, send } = await start(t, { ...NO_CONTROL, FAKE_ACP_FORK: '1' })
  const free = await runtime.createSession({ cwd: '/tmp/acp-narrowed-branch' })
  await free.setOption(HOST_APPROVALS_OPTION_ID, 'allow')
  const limited = await runtime.forkSession(free.id, { narrowed: true })
  assert.equal(runtime.standsNarrowed(limited.id), true)
  assert.equal(runtime.standsUnderSeat(limited.id), false)
  assert.equal(allowChoice(limited)?.disabled, HOST_APPROVALS_LIMITS_REFUSAL)
  assert.equal(runtime.standsNarrowed(free.id), false, 'what limits one conversation does not limit the one it was branched from')
  assert.equal(allowChoice(free)?.disabled, undefined)
  await send(free, permission(SHELL, ONE_ALLOW))
  assert.equal(asked.length, 0, 'its source still answers for itself')

  const source = await runtime.createSession({ cwd: '/tmp/acp-narrowed-source', narrowed: true })
  const branch = await runtime.forkSession(source.id, { narrowed: false })
  assert.equal(runtime.standsNarrowed(branch.id), false, 'told it is not narrowed, a branch is not, whatever its source is')
  assert.equal(allowChoice(branch)?.disabled, undefined)
  assert.equal(runtime.standsNarrowed(source.id), true, 'and its source is as limited as it was')
})

test('a narrowed read seat is not answered for either: what its ceiling admits reaches the host, whether it opened narrowed or was narrowed while live', async (t) => {
  const { runtime, asked, send } = await start(t, NO_CONTROL, { trustsBridgeProvenance: true })
  // A desk read tool inside a read seat's ceiling. The seat's own grant is the approval, so with nothing narrowing it
  // the adapter answers it and asks no one: the premise this test then takes away.
  const deskRead = `ceiling permission ${JSON.stringify({
    toolCall: { toolCallId: 'read_file', title: 'harnessdesk__read_file', kind: 'other' },
    _meta: { harnessdesk: { flowBoardTool: { server: 'harnessdesk', tool: 'mcp__harnessdesk__read_file' } } },
  })}`
  const seat = await runtime.createSession({ cwd: '/tmp/acp-narrowed-read', requestedCeiling: 'read' })
  assert.deepEqual(await send(seat, deskRead), ['allowed.'])
  assert.equal(asked.length, 0, 'a read seat that nothing narrows answers what its ceiling admits itself')

  const opened = await runtime.createSession({ cwd: '/tmp/acp-narrowed-read', requestedCeiling: 'read', narrowed: true })
  assert.equal(runtime.standsNarrowed(opened.id), true)
  assert.deepEqual(await send(opened, deskRead), ['allowed.'], 'the person said yes, so the agent is told yes')
  assert.deepEqual(asked.map((one) => one.sessionId), [opened.id], 'opened narrowed, the same request is no longer answered here: it reaches the host')

  seat.standNarrowed?.(true)
  assert.deepEqual(await send(seat, deskRead), ['allowed.'])
  assert.deepEqual(asked.map((one) => one.sessionId), [opened.id, seat.id], 'narrowed while live, the next request reaches the host too')

  seat.standNarrowed?.(false)
  assert.deepEqual(await send(seat, deskRead), ['allowed.'])
  assert.deepEqual(asked.map((one) => one.sessionId), [opened.id, seat.id], 'limits that are gone, what its ceiling admits is answered for it again, as it was before any')
})

test('an agent that does not echo the write list reads back asked, with a reason', async (t) => {
  const { runtime } = await start(t)
  const session = await runtime.createSession({ cwd: '/tmp/acp-roots', narrowed: true, grantWrite: ['/tmp/acp-roots'] })
  const readback = await session.writeRoots?.()
  assert.ok(readback)
  assert.match(readback.why ?? '', /did not confirm/)
})
