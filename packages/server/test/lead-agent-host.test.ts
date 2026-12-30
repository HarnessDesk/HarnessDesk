import assert from 'node:assert/strict'
import { test } from 'node:test'
import { leadAgentDesk } from './fixtures/lead-agent-desk.js'

test('without a key the Lead answers on the signed-in agent, uses the desk\'s tools, and picks up after a restart', { timeout: 180_000 }, async () => {
  const run = await leadAgentDesk({
    turns: [[{ call: 'desk_summary' }, { tokens: [900, 200, 40] }, { say: 'One project is open and nothing is running.' }], [{ say: 'Yes, still here.' }], [{ say: 'Back after the restart.' }]],
    script: `
      out.before = (await desk.call('lead/settings/read', {})).settings
      const first = await ask('What is on my desk?')
      out.first = first.thread.messages.map(one => [one.role, one.text])
      out.state = [first.thread.state, first.waitReason, first.failure ?? null]
      out.settings = first.settings
      out.budget = first.thread.budget
      out.room = readdirSync(join(stateDir, 'lead', 'room'))
      out.second = (await ask('Are you there?')).thread.messages.at(-1).text
      await close(made)
      made = await open(); desk = made.host
      out.third = (await ask('And now?')).thread.messages.map(one => one.text)
    `,
  })
  const { out, heard } = run
  assert.equal(out['before'].key.configured, true, 'nothing is missing for a reader that knows only keys')
  assert.equal(out['before'].runsOn.problem, undefined)
  assert.deepEqual(out['first'], [['user', 'What is on my desk?'], ['assistant', 'One project is open and nothing is running.']])
  assert.deepEqual(out['state'].slice(1), [null, null])
  assert.equal(out['settings'].runsOn.name, 'Codex')
  // What an older phone reads of it: a model by name, a key that is there, and none of its fields gone.
  assert.ok(typeof out['settings'].model === 'string' && out['settings'].model.length > 0)
  assert.deepEqual([out['settings'].key.configured, out['settings'].key.unreadable], [true, undefined])
  assert.deepEqual(out['room'], [], 'the folder it sits in stays empty')
  assert.equal(out['second'], 'Yes, still here.')
  assert.deepEqual(out['third'], ['What is on my desk?', 'One project is open and nothing is running.', 'Are you there?', 'Yes, still here.', 'And now?', 'Back after the restart.'])
  const threads = heard.filter(entry => entry.event === 'thread'), turns = heard.filter(entry => entry.event === 'turn')
  assert.equal(threads.length, 2, 'one session before the restart and one after')
  assert.match(threads[0]!['params'].cwd, /\/lead\/room$/)
  assert.match(threads[0]!['params'].developerInstructions, /ongoing conversation on their desk/)
  assert.ok(turns[0]!['text'].includes('What is on my desk?'))
  assert.ok(!turns[1]!['text'].includes('What is on my desk?'), 'a session hears only what is new')
  assert.ok(turns[2]!['text'].includes('Yes, still here.') && turns[2]!['text'].includes('And now?'), 'a new one hears what the desk kept')
  const answer = heard.find(entry => entry.event === 'answer')!
  assert.equal(answer['result'].success, true)
  assert.match(JSON.stringify(answer['result']), /projects?/)
})

test('each way the agent can fail is said in plain words, and the person\'s message is kept', { timeout: 180_000 }, async () => {
  const { out, heard, log } = await leadAgentDesk({
    turns: [[{ fail: 'usageLimitExceeded' }], [{ say: 'I have room again.' }]],
    script: `
      const spent = await ask('Hello')
      out.limit = [spent.waitReason, spent.failure, spent.wayOut, spent.thread.messages.map(one => one.text), spent.settings.runsOn]
      out.budget = spent.thread.budget
      // Its rest is over: the same button that continues any stopped request continues this one.
      play({ turns: [[{ item: { type: 'commandExecution', id: 'c1', command: 'ls', cwd: project, processId: null, status: 'completed', commandActions: [], aggregatedOutput: '', exitCode: 0, durationMs: 1 } }, { say: 'I ran a command.' }]] })
      await desk.call('lead/agent/choose', { use: { kind: 'agent', agent: 'codex' } })
      const breach = await ask('Try again', window => window.waitReason)
      out.breach = [breach.waitReason, breach.failure, breach.wayOut, breach.thread.messages.map(one => one.text)]
      out.refused = await codes(() => say('And now?'))
    `,
  })
  const [reason, failure, wayOut, messages, runsOn] = out['limit']
  assert.equal(reason, 'lead-request-agent-limit')
  assert.equal(failure.detail, 'The agent that runs Dex has used up its allowance. Try again later, or choose another agent in Settings › Lead.')
  assert.equal(failure.cause, 'rate-limit')
  assert.equal(wayOut, 'resume')
  assert.deepEqual(messages, ['Hello'])
  assert.deepEqual(runsOn, { name: 'Codex', problem: 'limit' })
  assert.equal(out['breach'][0], 'lead-request-agent-breach')
  assert.equal(out['breach'][1].fix, 'agent')
  assert.equal(out['breach'][2], null, 'trying the same agent again is not offered')
  assert.ok(!out['breach'][3].includes('I ran a command.'), 'nothing it said after reaching past its tools is shown')
  assert.equal(out['refused'], 'lead-agent-stopped')
  assert.equal(heard.filter(entry => entry.event === 'thread').length, 2)
  assert.match(log, /commandExecution/, 'the log names what it did')
  assert.ok(!log.includes('I ran a command'), 'and nothing it said')
})

test('a stored key keeps the Lead on the key until the person chooses an agent', { timeout: 180_000 }, async () => {
  const { out, heard } = await leadAgentDesk({
    turns: [[{ say: 'From the agent.' }]],
    script: `
      await close(made)
      const requests = []
      made = await open({ leadMessagesTransport: { async send(request) { requests.push(request.headers['x-api-key'] ? 'key' : 'none')
        return { status: 200, body: JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model: 'm', content: [{ type: 'text', text: 'From the key.' }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 5 } }) } } } })
      desk = made.host
      const { revision } = await desk.call('lead/settings/read', {})
      await desk.call('lead/settings/update', { expectedRevision: revision, credential: { provider: 'anthropic', key: 'sk-ant-canary-not-a-real-key-0002' } }) // hd-secrets-ok: a stand-in
      out.key = (await ask('One')).thread.messages.at(-1).text
      out.keySettings = (await desk.call('lead/settings/read', {})).settings.runsOn ?? null
      await desk.call('lead/agent/choose', { use: { kind: 'agent', agent: 'codex' } })
      out.waiting = (await thread()).waitReason
      out.agent = (await ask('Two')).thread.messages.at(-1).text
      await desk.call('lead/agent/choose', { use: { kind: 'key' } })
      out.again = (await ask('Three')).thread.messages.at(-1).text
      out.requests = requests
      out.unknown = await codes(() => desk.call('lead/agent/choose', { use: { kind: 'agent', agent: 'nobody' } }))
    `,
  })
  assert.equal(out['key'], 'From the key.')
  assert.equal(out['keySettings'], null)
  assert.equal(out['waiting'], null, 'an idle Lead is not stopped by the change')
  assert.equal(out['agent'], 'From the agent.')
  assert.equal(out['again'], 'From the key.')
  assert.deepEqual(out['requests'], ['key', 'key'])
  assert.equal(out['unknown'], 'lead-agent-missing')
  assert.ok(heard.find(entry => entry.event === 'turn')!['text'].includes('From the key.'), 'the agent is told what was said on the key')
})

/**
 * A keystore of its own for the desk's script: it opens what it sealed and nothing sealed with another key, and while
 * `shut` it opens and seals nothing. `key` notes what reached the model service, as same, other or none.
 */
const KEYSTORE = `
const stored = 'sk-ant-canary-not-a-real-key-0003' // hd-secrets-ok: a stand-in
let shut = false
const keystore = id => ({ protection: 'synthetic keystore',
  encrypt: plain => { if (shut) throw new Error('shut'); return Buffer.from(id + '|' + plain) },
  decrypt: blob => { const [by, plain] = blob.toString().split('|'); if (shut || by !== id) throw new Error('not opened'); return plain } })
const requests = []
const transport = { async send(request) { const sent = request.headers['x-api-key']; requests.push(sent === stored ? 'same' : sent ? 'other' : 'none')
  return { status: 200, body: JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model: 'm', content: [{ type: 'text', text: 'From the key.' }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 5 } }) } } }
const start = async id => { await close(made); made = await open({ credentialCipher: keystore(id), leadMessagesTransport: transport }); desk = made.host }
const file = () => readFileSync(join(stateDir, 'credentials.json'), 'utf8')
/** A Lead that already ran on a saved model key, with one exchange in its thread. */
await start('old')
await desk.call('lead/settings/update', { expectedRevision: (await desk.call('lead/settings/read', {})).revision, credential: { provider: 'anthropic', key: stored } })
await ask('One')
const saved = file()
`

test('a key sealed by another key reads as unreadable, and the Lead goes on with a signed-in agent', { timeout: 180_000 }, async () => {
  const { out, heard } = await leadAgentDesk({
    turns: [[{ say: 'From the agent.' }]],
    script: KEYSTORE + `
      await start('new')
      const settings = (await desk.call('lead/settings/read', {})).settings
      out.settings = [settings.key.configured, settings.key.unreadable, settings.runsOn ?? null]
      out.thread = (await thread()).thread.messages.map(one => one.text)
      const view = await desk.call('lead/agent/read', {})
      out.view = [view.runs, view.keyStored, view.keyUnreadable, view.agents.map(one => one.name)]
      const chosen = await desk.call('lead/agent/choose', { use: { kind: 'agent', agent: 'codex' } })
      out.chosen = [chosen.runs, chosen.keyStored, chosen.keyUnreadable]
      const answered = await ask('Two')
      out.answered = [answered.thread.messages.map(one => one.text), answered.waitReason, answered.settings.runsOn.name]
      out.requests = requests
      out.untouched = file() === saved
    `,
  })
  assert.deepEqual(out['settings'], [true, true, null], 'the key is there and cannot be read, and the Lead is still set to it')
  assert.deepEqual(out['thread'], ['One', 'From the key.'])
  assert.deepEqual(out['view'], ['key', true, true, ['Codex']])
  assert.deepEqual(out['chosen'], ['agent', true, true], 'on an agent the saved key is still said to be one this computer cannot read')
  assert.deepEqual(out['answered'], [['One', 'From the key.', 'Two', 'From the agent.'], null, 'Codex'])
  assert.deepEqual(out['requests'], ['same'], 'nothing was asked of the model service after the key was lost')
  assert.equal(out['untouched'], true, 'nothing is written over the key')
  assert.ok(heard.find(entry => entry.event === 'turn')!['text'].includes('Two'))
})

test('with the keystore locked the Lead can be moved to an agent, and back to the same key once it opens', { timeout: 180_000 }, async () => {
  const { out } = await leadAgentDesk({
    turns: [[{ say: 'From the agent.' }]],
    script: KEYSTORE + `
      await start('old')
      shut = true
      const reads = async () => [await codes(() => desk.call('lead/thread/read', {})), await codes(() => desk.call('lead/settings/read', {}))]
      out.locked = await reads()
      const view = await desk.call('lead/agent/read', {})
      out.view = [view.runs, view.keyStored, view.agents.map(one => one.name)]
      out.chosen = (await desk.call('lead/agent/choose', { use: { kind: 'agent', agent: 'codex' } })).runs
      out.open = await reads()
      out.thread = (await thread()).thread.messages.map(one => one.text)
      out.agent = (await ask('Two')).thread.messages.at(-1).text
      out.back = (await desk.call('lead/agent/choose', { use: { kind: 'key' } })).runs
      out.again = await reads()
      out.refused = await codes(() => say('Three'))
      out.untouched = file() === saved
      shut = false
      out.unlocked = (await ask('Four')).thread.messages.map(one => one.text)
      out.requests = requests
      out.kept = file() === saved
    `,
  })
  assert.deepEqual(out['locked'], ['lead-key-locked', 'lead-key-locked'])
  assert.deepEqual(out['view'], ['key', true, ['Codex']], 'who runs it needs neither the key nor the thread')
  assert.equal(out['chosen'], 'agent')
  assert.deepEqual(out['open'], [null, null])
  assert.deepEqual(out['thread'], ['One', 'From the key.'])
  assert.equal(out['agent'], 'From the agent.')
  assert.equal(out['back'], 'key')
  assert.deepEqual(out['again'], ['lead-key-locked', 'lead-key-locked'])
  assert.equal(out['refused'], 'lead-key-locked')
  assert.equal(out['untouched'], true, 'nothing is written over a locked key')
  assert.deepEqual(out['unlocked'], ['One', 'From the key.', 'Two', 'From the agent.', 'Four', 'From the key.'])
  assert.deepEqual(out['requests'], ['same', 'same'], 'the key that answers afterwards is the one saved before')
  assert.equal(out['kept'], true)
})

/** The Lead asked something on its key and was stopped by the key; what the service answers next is the test's own. */
const STOPPED = KEYSTORE.replace("const start = async id", `let answer = null
const usual = transport.send
transport.send = async request => answer ? answer(request) : usual(request)
const start = async id`) + `
/** A reply that calls a tool: the request that carries its result needs the key once more. */
const callsTool = () => ({ status: 200, body: JSON.stringify({ id: 'msg_2', type: 'message', role: 'assistant', model: 'm', content: [{ type: 'tool_use', id: 'toolu_1', name: 'desk_summary', input: {} }], stop_reason: 'tool_use', usage: { input_tokens: 10, output_tokens: 5 } }) })
// Written, and nothing more written since: a line is in the file a moment before the desk goes by it.
const journalled = reason => { let last = '', since = 0; return until(() => {
  const now = readFileSync(join(stateDir, 'lead', 'desk.ndjson'), 'utf8')
  if (now !== last) { last = now; since = Date.now() }
  return now.includes(reason) && Date.now() - since > 400
}) }
const look = window => [window.waitReason, window.wayOut, window.failure ?? null]
const toAgent = async () => {
  await desk.call('lead/agent/choose', { use: { kind: 'agent', agent: 'codex' } })
  const moved = await thread()
  out.moved = look(moved); out.record = moved.thread.messages.at(-1)
  await desk.call('lead/resume', { expectedRevision: moved.revision })
  const answered = await settled(window => !window.requestInFlight && window.thread.messages.at(-1)?.role === 'assistant')
  out.answered = [answered.thread.messages.at(-1).text, answered.waitReason]
}
`
const STOPS: Readonly<Record<string, readonly [script: string, before: string | null, record: RegExp]>> = {
  refused: [`answer = () => ({ status: 401, processing: 'not-started', body: '' })
      out.before = look(await ask('Two', window => window.waitReason))`, 'lead-request-key-refused', /refused the saved model key/],
  // A desk never calls a key it has read lost, so here the store of saved keys itself says so from the second request on.
  unreadable: [`const { CredentialBroker } = await import(new URL('./credentials.js', process.env.HD_BOOTSTRAP).href)
      answer = () => {
        mock.method(CredentialBroker.prototype, 'leadStatus', async () => ({ configured: true, protection: 'synthetic keystore', readable: false }))
        mock.method(CredentialBroker.prototype, 'resolveLead', async () => { throw Object.assign(new Error('lost'), { leadKey: 'unreadable' }) })
        return callsTool()
      }
      out.before = look(await ask('Two', window => window.waitReason))`, 'lead-request-key-unreadable', /can't read the saved model key/],
  locked: [`answer = () => { shut = true; return callsTool() }
      await say('Two'); out.locked = await journalled('lead-request-key-locked')`, null, /did not release the model key/],
  'locked, and by now known to be unreadable': [`answer = () => { shut = true; return callsTool() }
      await say('Two'); out.locked = await journalled('lead-request-key-locked')
      shut = false; await start('new')
      out.before = look(await thread())`, 'lead-request-key-unreadable', /did not release the model key/],
}
for (const [name, [script, before, record]] of Object.entries(STOPS)) test(`a Lead stopped by its key (${name}) goes on from an agent with Resume`, { timeout: 180_000 }, async () => {
  const { out, heard } = await leadAgentDesk({ turns: [[{ say: 'From the agent.' }]], script: `${STOPPED}\n${script}\nawait toAgent()` })
  if (before) assert.deepEqual([out['before'][0], out['before'][1]], [before, null])
  else assert.equal(out['locked'], true)
  assert.deepEqual(out['moved'], ['lead-agent-changed', 'resume', null], 'the wait is for the person to go on, and no key is asked for')
  assert.equal(out['record'].role, 'system'); assert.match(out['record'].text, record, 'the thread keeps what stopped it')
  assert.deepEqual(out['answered'], ['From the agent.', null])
  const turns = heard.filter(entry => entry.event === 'turn')
  assert.equal(turns.length, 1); assert.ok(turns[0]!['text'].includes('Two'), 'Resume sent what was left unanswered')
})

test('a Lead whose agent was stopped goes on from another agent with Resume, and not from the same one', { timeout: 180_000 }, async () => {
  const { out } = await leadAgentDesk({
    turns: [[{ item: { type: 'commandExecution', id: 'c1', command: 'ls', cwd: '/', processId: null, status: 'completed', commandActions: [], aggregatedOutput: '', exitCode: 0, durationMs: 1 } }, { say: 'I ran a command.' }]],
    script: `
      const look = window => [window.waitReason, window.wayOut]
      out.breach = look(await ask('Go on', window => window.waitReason))
      await desk.call('lead/agent/choose', { use: { kind: 'agent', agent: 'codex' } })
      out.same = look(await thread())
      const { AcpRuntime } = await import(process.env.HD_ACP), other = name => join(stateDir, name)
      writeFileSync(other('other.json'), JSON.stringify({ turns: [[{ say: 'From the other one.' }]] }))
      desk.register(new AcpRuntime({ id: 'other', name: 'Other', command: process.execPath, args: [process.env.HD_BRIDGE], trustsBridgeProvenance: true, unattended: 'never',
        env: { CLAUDECODE: '', CLAUDE_CODE_EXECUTABLE: program(other('claude'), process.env.HD_FAKE_OTHER, { FAKE_CLAUDE_MANAGER: other('other.json'), FAKE_CLAUDE_MANAGER_LOG: other('other.jsonl') }), CLAUDE_ACP_CLI_VERSION: '2.1.334', CLAUDE_CONFIG_DIR: other('other-config'), CLAUDE_ACP_STATE_DIR: other('other-state') } }))
      await desk.call('lead/agent/choose', { use: { kind: 'agent', agent: 'other' } })
      const moved = await thread()
      out.moved = look(moved)
      await desk.call('lead/resume', { expectedRevision: moved.revision })
      out.answered = (await settled(window => !window.requestInFlight && window.thread.messages.at(-1)?.role === 'assistant')).thread.messages.at(-1).text
    `,
  })
  assert.deepEqual(out['breach'], ['lead-request-agent-breach', null])
  assert.deepEqual(out['same'], ['lead-request-agent-breach', null], 'the stopped agent is not offered again')
  assert.deepEqual(out['moved'], ['lead-agent-changed', 'resume'])
  assert.equal(out['answered'], 'From the other one.')
})

test('with nobody there the Lead sleeps until somebody is back, unless its agent was switched on for that', { timeout: 180_000 }, async () => {
  const { out, heard } = await leadAgentDesk({
    env: { HD_HERE_MS: '1500' }, workers: [{ steps: [{ wait: 3000 }, { say: 'Counted: 3 files.' }] }],
    turns: [[{ call: 'chat_start', input: { text: 'Count the files' } }, { say: 'A chat is counting.' }], [{ say: '[quiet]' }]],
    script: `
      const look = () => desk.call('app/here', {})
      const chats = async () => (await desk.call('lead/chat/list', {})).items
      const done = async count => (await chats()).filter(one => one.stage === 'idle').length >= count
      out.away = (await desk.call('lead/agent/read', {})).agents.map(one => [one.name, one.away])
      await ask('Count the files, please')
      const before = turns()
      out.finished = await until(() => done(1))
      await sleep(2500)
      out.slept = turns() - before
      await look()
      out.woke = await until(() => turns() > before, 10_000)
      await settled()
      // Now the person lets this agent work while they are away.
      out.on = (await desk.call('lead/agent/away', { agent: 'codex', on: true })).agents.map(one => one.away)
      const again = turns()
      play({ turns: [...Array.from({ length: again }, () => []), [{ call: 'chat_start', input: { text: 'Count them once more' } }, { say: 'Counting again.' }], [{ say: '[quiet]' }]] })
      await ask('And once more')
      const asked = turns()
      out.second = await until(() => done(2))
      out.alone = await until(() => turns() > asked, 15_000)
    `,
  })
  assert.deepEqual(out['away'], [['Codex', 'off']])
  assert.equal(out['finished'], true, 'the chat the person asked for is finished whether or not they stay')
  assert.equal(out['slept'], 0, 'and nothing was asked of the agent that runs the Lead')
  assert.equal(out['woke'], true, 'the first use of a window wakes it')
  assert.deepEqual(out['on'], ['on'])
  assert.equal(out['second'], true)
  assert.equal(out['alone'], true, 'switched on, it hears of the end with nobody there')
  assert.ok(heard.filter(entry => entry.event === 'turn').some(entry => String(entry['text']).includes('Ordinary chat states changed')))
})

test('when the agent that runs the Lead has nothing left, another vendor\'s goes on with the conversation', { timeout: 180_000 }, async () => {
  const { out, heard } = await leadAgentDesk({
    turns: [[{ say: 'One project is open.' }], [{ fail: 'usageLimitExceeded' }]],
    script: `
      // Added by hand, so nothing on this machine is looked for: the only agent program it can start is the scripted one.
      const { AcpRuntime } = await import(process.env.HD_ACP), other = name => join(stateDir, name)
      writeFileSync(other('other.json'), JSON.stringify({ turns: [[{ call: 'desk_summary' }, { say: 'Going on from there.' }]] }))
      desk.register(new AcpRuntime({ id: 'other', name: 'Other', command: process.execPath, args: [process.env.HD_BRIDGE], trustsBridgeProvenance: true, unattended: 'never',
        env: { CLAUDECODE: '', CLAUDE_CODE_EXECUTABLE: program(other('claude'), process.env.HD_FAKE_OTHER, { FAKE_CLAUDE_MANAGER: other('other.json'), FAKE_CLAUDE_MANAGER_LOG: other('other.jsonl') }), CLAUDE_ACP_CLI_VERSION: '2.1.334', CLAUDE_CONFIG_DIR: other('other-config'), CLAUDE_ACP_STATE_DIR: other('other-state') } }))
      out.first = (await ask('What is open?')).thread.messages.at(-1).text
      const second = await ask('And then?')
      out.second = second.thread.messages.map(one => one.text)
      out.runsOn = second.settings.runsOn
      out.agents = (await desk.call('lead/agent/read', {})).agents.map(one => [one.name, one.manages ?? null, one.away, one.problem ?? null])
      out.heard = readFileSync(other('other.jsonl'), 'utf8').trim().split('\\n').map(line => JSON.parse(line)).filter(entry => entry.event !== 'open' && entry.event !== 'tools')
      out.refused = await codes(() => desk.call('lead/agent/away', { agent: 'other', on: true }))
    `,
  })
  assert.equal(out['first'], 'One project is open.')
  assert.deepEqual(out['second'], ['What is open?', 'One project is open.', 'And then?', 'Going on from there.'])
  assert.equal(out['runsOn'].name, 'Other', 'the page says who answers now')
  assert.deepEqual(out['agents'], [['Codex', true, 'off', 'limit'], ['Other', true, 'never', null]])
  assert.equal(out['refused'], 'lead-agent-missing', 'and that one cannot be let to work alone')
  const [turn, answer] = out['heard'] as { event: string; text?: string; composed?: boolean; answer?: { isError?: boolean; content: { text: string }[] } }[]
  assert.ok(turn!.composed && turn!.text!.includes('One project is open.') && turn!.text!.includes('And then?'), 'it hears what the desk kept')
  assert.equal(answer!.answer!.isError, undefined)
  assert.match(answer!.answer!.content[0]!.text, /projects?/)
  assert.equal(heard.filter(entry => entry.event === 'turn').length, 2)
})

test('another account at the agent that runs the Lead holds what waits for it', { timeout: 180_000 }, async () => {
  const { out } = await leadAgentDesk({
    turns: [[{ wait: 3000 }, { say: 'Done.' }], [{ say: 'The second too.' }]],
    script: `
      await thread()
      await say('First')
      await until(() => turns() === 1)
      await say('Second', { queue: true })
      out.before = (await thread()).waiting.held ?? null
      await desk.call('runtime/logout', { runtime: 'codex' })
      await until(async () => (await thread()).waiting?.held)
      out.held = (await thread()).waiting?.held ?? null
      const done = await settled()
      out.said = done.thread.messages.filter(one => one.role === 'user').map(one => one.text)
    `,
  })
  assert.equal(out['before'], null)
  assert.equal(out['held'], 'runner')
  assert.deepEqual(out['said'], ['First'])
})
