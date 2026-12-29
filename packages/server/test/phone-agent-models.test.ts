import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import { parseClientMessage, runtimeId, sessionId, type ConfigOption, type OptionValue, type Session } from '@harnessdesk/protocol'
import { browserDeskResult } from '../src/browser-desk.js'
import { asInProject } from '../src/careful-start.js'
import { PHONE_POLICY } from '../src/phone-link.js'
import { PhoneWork, phoneSessionValues, phoneStartDefaults, type PhoneWorkPorts } from '../src/phone-work.js'

const USUAL = runtimeId('agent-a'), OTHER = runtimeId('agent-b')
const model = (id: string) => ({ id, displayName: id.toUpperCase(), supportsImages: false, reasoningLevels: [{ id: 'high', label: 'High' }] })
const choice = (id: string) => ({ id, name: id.toUpperCase(), hint: '', efforts: ['high'], fast: false })
const soon = () => new Promise(resolve => setImmediate(resolve))

/** What each agent allows, by what a session of it opens on. The two name their choices differently, so one agent's rules cannot pass for the other's. */
const allows = (runtime: string, opens: string, values: Readonly<Record<string, unknown>> = {}): ConfigOption[] => [runtime === OTHER
  ? { id: 'mode', label: 'Permissions', type: 'select', category: '_permissions', currentValue: String(values['mode'] ?? opens), carefulOrder: ['read', 'ask', 'edits'],
    choices: [{ value: 'read', label: 'Read only' }, { value: 'ask', label: 'Ask first' }, { value: 'edits', label: 'Accept edits' }, { value: 'reviewed', label: 'Reviewed', risk: 'elevated' }, { value: 'all', label: 'Everything', risk: 'high' }] }
  : { id: 'approvals', label: 'Approvals', type: 'select', category: '_permissions', currentValue: String(values['approvals'] ?? 'never-mind'), carefulOrder: ['always', 'never-mind'],
    choices: [{ value: 'always', label: 'Always' }, { value: 'never-mind', label: 'Agent decides' }] }] as ConfigOption[]

const rig = (over: Partial<PhoneWorkPorts> = {}, on: { opens?: (cwd: string | undefined) => string; saved?: Readonly<Record<string, unknown>>; browser?: boolean } = {}) => {
  const seen = { opened: [] as string[], created: [] as { runtime: string; options: { cwd?: string; options?: Record<string, OptionValue> } }[], sent: 0, trees: 0, asked: new Set<string>() }
  const preferences = { draftValues: on.saved ?? {} }
  const resolve = async ({ runtime, cwd, values }: { runtime: string; cwd?: string; values?: Readonly<Record<string, unknown>> }) => {
    seen.asked.add(runtime)
    return allows(runtime, on.opens?.(cwd) ?? 'ask', values)
  }
  const work = new PhoneWork({
    workspace: { workItems: async () => [], workUsage: async () => undefined, workSessions: () => ({ items: [], nextCursor: null }) },
    deskName: () => 'Studio Mac', home: '/home/dev', seatName: runtime => runtime === USUAL ? 'Agent A' : runtime === OTHER ? 'Agent B' : null,
    isOwn: () => true, summary: () => null, read: async () => { throw new Error('unused') }, live: () => ({ running: false, pending: [], cwd: null }),
    defaultRuntime: () => USUAL, readyRuntimes: () => [USUAL, OTHER], projectRoots: () => ['/home/dev/acme-api', '/home/dev/notes'], canInterrupt: () => true,
    models: async runtime => { seen.opened.push(runtime); return runtime === USUAL ? [model('one')] : [model('two'), model('three')] },
    knownModels: async () => null,
    startDefaults: async (runtime, picked) => phoneStartDefaults(runtime, preferences, resolve as never, picked?.cwd),
    newSessionValues: async (runtime, cwd, choices, cautious, settled, careful) => phoneSessionValues(runtime, cwd, preferences, resolve as never, choices, cautious, settled, careful),
    worktrees: { available: async () => true, create: async root => { seen.trees++; return `${root}-tree` } },
    create: async params => { seen.created.push(params as never); return { id: sessionId('new'), runtime: params.runtime } as Session },
    send: async () => { seen.sent++ }, queue: async () => ({ queuedId: null, sent: true }), interrupt: async () => {}, respond: async () => {},
    hasSecret: () => false, now: () => 1_000,
    ...(on.browser ? { deviceKind: () => 'browser' as const } : {}),
    ...over,
  } as PhoneWorkPorts)
  return { work, seen }
}
const ASK = { agent: String(OTHER) }

test('an agent that has not run is asked for its models when it is picked, and by no snapshot', async () => {
  const { work, seen } = rig()
  const snapshot = await work.snapshot()
  assert.equal(snapshot.capabilities.agentModels, true)
  assert.deepEqual(snapshot.agents?.find(one => one.id === ASK.agent), { id: ASK.agent, name: 'Agent B', models: [] })
  assert.deepEqual(seen.opened.filter(one => one === OTHER), [], 'a snapshot starts none')
  const made = await work.agentModels(ASK)
  assert.deepEqual({ ...made, startDefaults: undefined }, { id: ASK.agent, name: 'Agent B', models: [choice('two'), choice('three')], startDefaults: undefined })
  assert.deepEqual(made.startDefaults?.permissions?.map(({ id, value }) => [id, value]), [['mode', 'ask']])
  await assert.rejects(work.agentModels({ agent: 'someone-else' }), /not available on this desk/)
  await assert.rejects(work.agentModels({ ...ASK, project: 'someone-else' }), /project is not available/)
})

test('a slow agent is asked once, whoever picks it, says so after two seconds, and gives what it read to the next ask', async () => {
  let answer: (models: ReturnType<typeof model>[]) => void = () => {}, reads = 0, clock = 1_000
  const { work } = rig({ now: () => clock, models: () => { reads++; return new Promise(resolve => { answer = resolve }) } })
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const first = work.agentModels(ASK), second = work.agentModels(ASK)
    for (let i = 0; i < 5; i++) await soon()
    mock.timers.tick(2_000)
    const waiting = { id: ASK.agent, name: 'Agent B', models: [], loading: true }
    assert.deepEqual([await first, await second, reads], [waiting, waiting, 1])
    // Another project is another reading, made after this one and not beside it.
    const elsewhere = work.agentModels({ ...ASK, project: 'notes' })
    await soon()
    mock.timers.tick(2_000)
    assert.deepEqual([(await elsewhere).loading, reads], [true, 1])
    // A minute on it is said to have failed, and still no other is started beside it.
    clock += 61_000
    const hung = work.agentModels(ASK)
    await soon()
    mock.timers.tick(2_000)
    assert.match((await hung).unavailable ?? '', /^Agent B's models could not be read\./)
    assert.equal(reads, 1)
    answer([model('two')])
    assert.deepEqual((await work.agentModels(ASK)).models, [choice('two')])
    await work.agentModels(ASK)
    assert.equal(reads, 1, 'asked again a moment later, it is the same answer')
  } finally { mock.timers.reset() }
})

test('an agent that is signed out says that, and is not started to say it', async () => {
  for (const [why, over] of [
    ['its account says so', { agentProblem: (id: string) => id === OTHER ? 'Sign in on the computer.' : undefined }],
    ['it waits for a sign-in', { awaitsSignIn: (id: string) => id === OTHER }],
  ] as const) {
    const { work, seen } = rig(over as never)
    assert.deepEqual(await work.agentModels(ASK), { id: ASK.agent, name: 'Agent B', models: [], unavailable: 'Sign in on the computer.' }, why)
    assert.deepEqual([seen.opened, [...seen.asked]], [[], []], why)
  }
  // One that only says so once it is asked to open.
  let out = false
  const { work } = rig({ awaitsSignIn: () => out, models: async () => [], startDefaults: async () => { out = true; throw new Error('Authentication required') } })
  assert.equal((await work.agentModels(ASK)).unavailable, 'Sign in on the computer.')
})

test('an agent that could not be read says so instead of offering nothing, and the next ask looks again', async () => {
  let broken = true
  const { work } = rig({ models: async () => { if (broken) throw new Error('/home/dev/agent stopped'); return [model('two')] } })
  assert.equal((await work.agentModels(ASK)).unavailable, 'Agent B\'s models could not be read. Check that Agent B opens and is signed in on this computer, then try again.')
  broken = false
  assert.deepEqual((await work.agentModels(ASK)).models, [choice('two')])
  // It listed nothing because it could not be asked; one that answers and lists nothing has none.
  const unread = rig({ models: async () => [], startDefaults: async () => { throw new Error('stopped') } }).work
  assert.match((await unread.agentModels(ASK)).unavailable ?? '', /could not be read/)
  const none = await rig({ models: async () => [] }).work.agentModels(ASK)
  assert.deepEqual([none.models, none.unavailable, none.startDefaults?.permissions?.length], [[], undefined, 1])
  // Without its controls there is no permission to show, and nothing made up in its place.
  const bare = await rig({ startDefaults: async () => { throw new Error('stopped') } }).work.agentModels(ASK)
  assert.deepEqual([bare.models.length, 'startDefaults' in bare], [2, false])
})

test('what is shown of a picked agent is what a start on it goes ahead on, in the project it is for, from a phone and from a browser', async () => {
  const opens = (cwd: string | undefined) => cwd?.endsWith('notes') ? 'edits' : cwd ? 'all' : 'ask'
  for (const browser of [false, true]) for (const [project, value] of [[undefined, 'ask'], ['notes', 'edits'], ['acme-api', 'read']] as const) {
    const at = `${browser ? 'browser' : 'phone'}, ${project ?? 'no project'}`
    // A saved choice that lets the agent do the most is no start's from here, and not shown as one.
    const { work, seen } = rig({}, { opens, browser, saved: { [OTHER]: { mode: 'all' }, [USUAL]: { mode: 'edits' } } }), where = project ? { project } : {}
    const made = await work.agentModels({ ...ASK, ...where })
    const shown = (browser ? browserDeskResult('workspace/agent/models', made, ['read', 'run']) as typeof made : made).startDefaults?.permissions?.[0]?.value
    assert.equal(made.startDefaults?.permissions?.[0]?.value, value, at)
    // On its most careful choice a browser has nothing to choose, and the control is not offered.
    assert.equal(shown, browser && value === 'read' ? undefined : value, at)
    assert.equal((await work.sessionStart({ text: 'Hello', ...ASK, ...where })).problem, undefined, at)
    const options = seen.created[0]!.options
    assert.equal(options.options?.['mode'] ?? opens(options.cwd), value, at)
  }
})

test('a permission picked for another agent is held to that agent, by the rule the default one is held by', async () => {
  const start = async (picks: Record<string, string>, on: { browser?: boolean; opens?: string } = {}) => {
    const { work, seen } = rig({}, { opens: () => on.opens ?? 'ask', ...(on.browser ? { browser: true } : {}) })
    const { problem } = await work.startInProject({ text: 'Hello', ...ASK, permissions: picks, cautious: true, ...(on.browser ? { careful: true } : {}) })
    assert.equal(seen.created.length, problem ? 0 : 1)
    assert.equal(seen.sent, seen.created.length)
    assert.ok(!seen.asked.has(USUAL), 'the default agent is not asked')
    return problem ?? seen.created[0]!.options.options?.['mode']
  }
  // What the desk offers a phone of this agent, and nothing it marks as doing the most.
  assert.equal(await start({ mode: 'edits' }), 'edits')
  assert.match(String(await start({ mode: 'all' })), /not available on this desk/)
  // The default agent's own choice is not this one's.
  assert.match(String(await start({ approvals: 'always' })), /not available on this desk/)
  assert.match(String(await start({ mode: 'gone' })), /not available on this desk/)
  // From a browser, what it would open on by itself or more careful.
  assert.equal(await start({ mode: 'read' }, { browser: true }), 'read')
  assert.equal(await start({ mode: 'ask' }, { browser: true }), 'ask')
  for (const wider of ['edits', 'reviewed']) assert.match(String(await start({ mode: wider }, { browser: true })), /Choose this on the desk/, wider)
  assert.match(String(await start({ mode: 'all' }, { browser: true })), /not available on this desk/)
  // An agent of its own that opens on everything: the careful start is the measure, not what the agent would do.
  assert.match(String(await start({ mode: 'ask' }, { browser: true, opens: 'all' })), /Choose this on the desk/)
  assert.equal(await start({ mode: 'read' }, { browser: true, opens: 'all' }), 'read')
})

test('a pick that is refused leaves no worktree behind', async () => {
  for (const agent of [ASK.agent, String(USUAL)]) {
    const { work, seen } = rig()
    const start = (permissions: Record<string, string>) => work.sessionStart({ text: 'Fix it', agent, project: 'notes', worktree: true, permissions })
    assert.match((await start({ mode: 'gone' })).problem ?? '', /not available on this desk/)
    assert.deepEqual([seen.trees, seen.created.length], [0, 0], agent)
    assert.equal((await start(agent === USUAL ? { approvals: 'always' } : { mode: 'read' })).problem, undefined)
    assert.deepEqual([seen.trees, seen.created[0]?.options.cwd], [1, '/home/dev/notes-tree'], agent)
  }
})

test('a start the project itself cannot make is refused before a worktree, whatever it asks for', async () => {
  const start = { text: 'Fix it', project: 'notes', worktree: true } as const
  // An effort its model has no more.
  const effort = rig()
  assert.match((await effort.work.sessionStart({ ...start, ...ASK, effort: 'high' })).problem ?? '', /effort is not available/)
  // Nothing is asked for, and what is saved is no choice any more.
  const saved = rig({}, { saved: { [OTHER]: { mode: 'gone' } } })
  await assert.rejects(saved.work.sessionStart({ ...start, ...ASK }), /Saved new-session choices need attention/)
  for (const { seen } of [effort, saved]) assert.deepEqual([seen.trees, seen.created.length], [0, 0])
})

test('a control freer in a worktree is put on the project\'s value, one that this frees as well, and what cannot be ends the start', async () => {
  const list = (id: string, currentValue: string, values: readonly string[], over: object = {}) => ({ id, label: id, type: 'select', category: '_permissions', currentValue, carefulOrder: ['ask', 'edits', 'more'], choices: values.map(value => ({ value, label: value })), ...over }) as ConfigOption
  const all = ['ask', 'edits', 'more'], project = [list('mode', 'ask', all), list('net', 'edits', all)]
  const put = async (answer: (values: Readonly<Record<string, OptionValue>>) => readonly ConfigOption[], from: readonly ConfigOption[] = project) => {
    const reads: unknown[] = []
    try { return [(await asInProject(from, { model: 'one' }, answer({}), async values => { reads.push(values); return answer(values) })).values, reads.length] } catch (error) { return [(error as Error).message, reads.length] }
  }
  // More careful, or the same: left as it is, and not asked again.
  assert.deepEqual(await put(() => [list('mode', 'ask', all), list('net', 'ask', all)]), [{ model: 'one' }, 0])
  assert.deepEqual(await put(values => [list('mode', String(values['mode'] ?? 'edits'), all), list('net', 'edits', all)]), [{ model: 'one', mode: 'ask' }, 1])
  // Asking for more before it runs opens the network there.
  assert.deepEqual(await put(values => [list('mode', String(values['mode'] ?? 'edits'), all), list('net', String(values['net'] ?? (values['mode'] ? 'more' : 'edits')), all)]), [{ model: 'one', mode: 'ask', net: 'edits' }, 2])
  const ended = /^mode cannot be on “ask” in a new worktree, as it is in the project\. Nothing was sent, and no chat was kept/
  for (const [why, answer, reads] of [
    ['it is not offered there', () => [list('mode', 'edits', ['edits', 'more']), list('net', 'edits', all)], 0],
    ['it is not taken there', () => [list('mode', 'edits', all), list('net', 'edits', all)], 1],
    ['the control is not there', () => [list('net', 'edits', all)], 0],
    ['the same value does more there', () => [list('mode', 'ask', all, { choices: [{ value: 'ask', label: 'ask', risk: 'elevated' }] }), list('net', 'edits', all)], 0],
  ] as const) { const [said, count] = await put(answer); assert.match(String(said), ended, why); assert.equal(count, reads, why) }
  // A permission the project does not have cannot be compared with it. Only its own most careful choice goes ahead.
  const alone = [list('mode', 'ask', all)]
  for (const [why, extra] of [
    ['a choice nobody marks', list('net', 'edits', all)], ['one its order leaves out', list('net', 'other', ['other', ...all])], ['a list nobody ranks', list('net', 'ask', all, { category: 'mode', carefulOrder: undefined })],
    ['one marked as doing more', list('net', 'more', all, { choices: [{ value: 'more', label: 'more', risk: 'elevated' }] })],
  ] as const) {
    const [said, count] = await put(() => [...alone, extra], alone)
    assert.match(String(said), /^net is on “(edits|other|ask|more)” in a new worktree, and the project has no such setting to go by\. Nothing was sent, and no chat was kept/, why)
    assert.equal(count, 0, why)
  }
  assert.deepEqual(await put(() => [...alone, list('net', 'ask', all)], alone), [{ model: 'one' }, 0])
  // How well or how long it works is no permission: another model or effort is the worktree's own.
  const effort = (value: string) => ({ id: 'effort', label: 'Effort', type: 'select', category: 'thought_level', currentValue: value, recommendedValue: 'low', choices: [{ value: 'low', label: 'Low' }, { value: 'high', label: 'High' }] }) as ConfigOption
  assert.deepEqual(await put(() => [effort('high')], [effort('low')]), [{ model: 'one' }, 0])
  assert.deepEqual(await put(() => [], [effort('low')]), [{ model: 'one' }, 0])
  assert.deepEqual(await put(() => [effort('high')], []), [{ model: 'one' }, 0])
})

test('two devices that look at an agent in two projects each keep their answer, and it is not read without end', async () => {
  let clock = 1_000
  const { work, seen } = rig({ now: () => clock })
  const opens = async (project: string) => (await work.agentModels({ ...ASK, project })).models.length
  for (let i = 0; i < 4; i++) for (const project of ['notes', 'acme-api']) { assert.equal(await opens(project), 2); clock += 1_000 }
  assert.equal(seen.opened.length, 2)
  clock += 15_000
  await opens('notes')
  assert.equal(seen.opened.length, 3, 'an old answer is read again')
})

test('a project name that two projects share is refused in the words a start has for it', async () => {
  const { work } = rig({ projectRoots: () => ['/home/dev/one/notes', '/home/dev/two/notes'] })
  const words = async (ask: Promise<unknown>) => ask.then(() => 'taken', (error: Error) => error.message)
  const start = await words(work.sessionStart({ text: 'Hello', ...ASK, project: 'notes' }))
  assert.match(start, /More than one project has that name/)
  assert.equal(await words(work.agentModels({ ...ASK, project: 'notes' })), start)
})

test('a browser is sent the same row, with only what it may pick and the reason in its own words', async () => {
  const cut = (made: unknown) => browserDeskResult('workspace/agent/models', made, ['read', 'run'], [{ typed: 'Private Client', agent: 'Agent B 2' }])
  const made = await rig().work.agentModels(ASK)
  assert.deepEqual(made.startDefaults?.permissions?.[0]?.choices.map(one => one.value), ['read', 'ask', 'edits', 'reviewed'], 'a phone is offered what it is of the default agent')
  assert.deepEqual(cut({ ...made, name: 'Private Client', agent: 'Agent B 2', later: 'dev@example.com' }), {
    id: ASK.agent, name: 'Agent B 2', models: [choice('two'), choice('three')],
    startDefaults: { permissions: [{ id: 'mode', name: 'Permissions', value: 'ask', choices: [{ value: 'read', name: 'Read only' }, { value: 'ask', name: 'Ask first' }] }] },
  })
  assert.deepEqual(cut({ id: ASK.agent, name: 'Private Client', agent: 'Agent B 2', models: [], unavailable: 'Private Client has no models. This phone cannot start it.' }),
    { id: ASK.agent, name: 'Agent B 2', models: [], unavailable: 'Agent B 2 has no models. This browser cannot start it.' })
  assert.deepEqual(cut({ id: ASK.agent, name: 'Private Client', models: [], loading: true }), { id: ASK.agent, name: 'Agent', models: [], loading: true })
})

test('the ask is Run, and names an agent and at most a project', () => {
  assert.equal(PHONE_POLICY.methods['workspace/agent/models'], 'run')
  const parse = (params: unknown) => parseClientMessage({ id: 1, method: 'workspace/agent/models', params })
  assert.ok(parse(ASK) && parse({ ...ASK, project: 'notes' }))
  for (const bad of [{}, { agent: '' }, { agent: 'a'.repeat(121) }, { ...ASK, project: '' }, { ...ASK, cwd: '/home/dev' }]) assert.throws(() => parse(bad), JSON.stringify(bad))
})

