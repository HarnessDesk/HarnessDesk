import assert from 'node:assert/strict'
import test from 'node:test'
import { COMMANDS, parseArgs, runCommand, type CommandIo } from '../src/cli.js'
import { MCP_EXCLUDED, MCP_RUN_WAIT_MAX, ToolInputError, toolsOf } from '../src/mcp-tools.js'

/** The tool list `harnessdesk mcp` serves, pinned: a change here is a change to what every MCP client sees. */
const TOOL_TABLE: readonly (readonly [name: string, tier: string, properties: readonly string[], required: readonly string[]])[] = [
  ['connect', 'read', ['folder', 'start', 'settings'], []],
  ['agents', 'read', [], []],
  ['agent_show', 'read', ['agent', 'cwd'], ['agent']],
  ['agent_set', 'settings', ['agent', 'set'], ['agent', 'set']],
  ['agent_sign_in', 'settings', ['agent'], ['agent']],
  ['projects', 'read', [], []],
  ['plugins', 'read', [], []],
  ['plugin_tools', 'read', ['plugin'], ['plugin']],
  ['plugin_use', 'run', ['plugin', 'tool', 'arguments', 'project'], ['plugin', 'tool']],
  ['plugin_set', 'settings', ['plugin', 'state'], ['plugin', 'state']],
  ['plugin_install', 'settings', ['source'], ['source']],
  ['status', 'read', ['team'], []],
  ['teams', 'read', ['project'], []],
  ['runs', 'read', ['team', 'project', 'all'], []],
  ['open', 'run', ['path'], ['path']],
  ['flows', 'read', ['project'], []],
  ['flow_preview', 'read', ['flow', 'project', 'title', 'input', 'seat'], ['flow']],
  ['flow_start', 'run', ['flow', 'project', 'title', 'input', 'seat'], ['flow']],
  ['session_show', 'read', ['session', 'runtime', 'epochs', 'all'], ['session']],
  ['run_start', 'run', ['task', 'continue', 'seat', 'cwd', 'mode', 'commit', 'title'], ['task']],
  ['run_show', 'read', ['run'], ['run']],
  ['run_changes', 'read', ['run'], ['run']],
  ['run_stop', 'run', ['run', 'reason'], ['run', 'reason']],
  ['run_wait', 'read', ['run', 'timeout', 'seen'], ['run']],
  ['library_list', 'read', ['project', 'kind', 'issues'], []],
  ['library_show', 'read', ['name', 'project', 'kind', 'text'], ['name']],
  ['card_show', 'read', ['team', 'card'], ['team', 'card']],
  ['card_handoff', 'read', ['team', 'card'], ['team', 'card']],
  ['card_abandon', 'run', ['team', 'card', 'reason'], ['team', 'card', 'reason']],
  ['waiting', 'read', [], []],
  ['plugin_inspect', 'read', ['id'], []],
]

const tools = toolsOf(COMMANDS)

test('the tools are the command table, named, tiered and shaped as pinned', () => {
  assert.deepEqual(tools.map(tool => [tool.name, tool.tier, Object.keys(tool.inputSchema.properties), [...tool.inputSchema.required]]), TOOL_TABLE)
  for (const tool of tools) assert.match(tool.name, /^[a-z_]+$/)
})

test('no tool offers a flag the server decides, or one that would raise a ceiling or never end', () => {
  for (const tool of tools) {
    assert.equal(tool.inputSchema.additionalProperties, false, tool.name)
    assert.equal(tool.inputSchema.type, 'object')
    for (const key of ['json', 'home', 'traceWire', 'yes', 'unattended', 'watch', 'until', 'seats', 'brief', 'briefFile', 'contextFile', 'out']) {
      assert.equal(Object.hasOwn(tool.inputSchema.properties, key), false, `${tool.name} offers ${key}`)
    }
    assert.match(tool.description, /\n\nReturns: [\s\S]+\n\nNeeds: (Read|Start work|Change settings), which the person allows in HarnessDesk\.$/)
  }
  const needs = (name: string) => /Needs: ([^,]+),/.exec(tools.find(tool => tool.name === name)!.description)?.[1]
  assert.deepEqual([needs('connect'), needs('status'), needs('flow_start'), needs('run_stop')], ['Read', 'Read', 'Start work', 'Start work'])
  assert.ok(tools.every(tool => tool.tier !== 'answer'), 'no tool answers for the person')
  assert.equal(tools.find(tool => tool.name === 'run_wait')!.inputSchema.properties['timeout']!['maximum'], MCP_RUN_WAIT_MAX)
})

test('every tool call becomes a command line the parser accepts, naming the same command', () => {
  for (const tool of tools) {
    const input: Record<string, unknown> = {}
    for (const key of tool.inputSchema.required) input[key] = key === 'card' ? '1' : key === 'set' ? ['model=x'] : key === 'state' ? 'on' : 'x'
    const argv = tool.toArgv(input)
    const parsed = parseArgs([...argv, '--json'])
    assert.equal(parsed.command, tool.command, tool.name)
  }
  // Every optional property too, at once, where the parser allows them together.
  const start = tools.find(tool => tool.name === 'flow_start')!
  const argv = start.toArgv({ flow: 'review', project: '/work/repo', title: 'Fix it', input: ['a=1', 'brief=First line\nand a second'], seat: ['coder=fake'] })
  assert.deepEqual(argv, ['flow', 'start', 'review', '--project', '/work/repo', '--title', 'Fix it', '--input', 'a=1', '--input', 'brief=First line\nand a second', '--seat', 'coder=fake', '--yes'])
  const parsed = parseArgs([...argv, '--json'])
  assert.equal(parsed.unattended, undefined, 'unattended is never passed')
  assert.deepEqual(tools.find(tool => tool.name === 'run_wait')!.toArgv({ run: 'r1', timeout: 3600 }), ['run', 'wait', 'r1', '--timeout', '3600'])
  assert.deepEqual(tools.find(tool => tool.name === 'card_show')!.toArgv({ team: 't', card: '3' }), ['card', 'show', 't', '3'])
  assert.deepEqual(tools.find(tool => tool.name === 'connect')!.toArgv({ start: true, settings: false }), ['connect', '--start'])
  assert.deepEqual(tools.find(tool => tool.name === 'runs')!.toArgv({ all: false }), ['runs'], 'a switch is passed only for true')
  assert.deepEqual(tools.find(tool => tool.name === 'runs')!.toArgv({ all: true }), ['runs', '--all'])
})

test('every argument is held to its schema before it becomes a command line, whatever the client sent', () => {
  const tool = (name: string) => tools.find(one => one.name === name)!
  const wait = tool('run_wait')
  assert.deepEqual(wait.inputSchema.properties['timeout'], { ...wait.inputSchema.properties['timeout'], type: 'integer', minimum: 1, maximum: MCP_RUN_WAIT_MAX })
  // A number sent as a string never slips past the cap, nor does any other spelling of one.
  for (const timeout of ['7200', '60', 7200, 3601, 0, -1, 1.5, Number.NaN, Infinity, true, [60], { seconds: 60 }]) {
    assert.throws(() => wait.toArgv({ run: 'r1', timeout }), ToolInputError, `timeout ${JSON.stringify(timeout)}`)
  }
  assert.throws(() => wait.toArgv({ run: 'r1', timeout: '7200' }), /whole number of seconds from 1 to 3600/)
  for (const timeout of [1, 600, 3600]) assert.deepEqual(wait.toArgv({ run: 'r1', timeout }), ['run', 'wait', 'r1', '--timeout', String(timeout)])
  // No other tool takes a number: every other value is a string, a switch or a list of strings, and is held to that.
  const numeric = tools.flatMap(one => Object.entries(one.inputSchema.properties).filter(([, schema]) => schema['type'] === 'number' || schema['type'] === 'integer').map(([key]) => `${one.name}.${key}`))
  assert.deepEqual(numeric, ['run_wait.timeout'])
  assert.throws(() => wait.toArgv({ run: 42 }), ToolInputError, 'a positional is a string')
  assert.throws(() => tool('card_show').toArgv({ team: 't', card: 3 }), ToolInputError, 'a card is its number as a string')
  assert.throws(() => tool('runs').toArgv({ all: 'yes' }), ToolInputError, 'a switch is a boolean')
  assert.throws(() => tool('flow_start').toArgv({ flow: 'review', input: 'a=1' }), ToolInputError, 'a list is a list')
  assert.throws(() => tool('flow_start').toArgv({ flow: 'review', input: [1] }), ToolInputError, 'a list holds strings')
  assert.throws(() => tool('flow_start').toArgv({ flow: 'review', input: Array.from({ length: 33 }, (_, n) => `k${n}=v`) }), ToolInputError)
  assert.throws(() => tool('library_list').toArgv({ kind: 'plugin' }), ToolInputError, 'an enum is held to its values')
  assert.throws(() => tool('flow_start').toArgv({ flow: 'review', unattended: true }), /flow_start takes no unattended/)
  assert.throws(() => tool('flow_start').toArgv({ flow: 'review', yes: false }), ToolInputError)
})

test('a list takes what its schema says, and refuses the rest in the tool’s own words', () => {
  const start = tools.find(tool => tool.name === 'flow_start')!, set = tools.find(tool => tool.name === 'agent_set')!
  const itemOf = (tool: typeof start, key: string) => new RegExp((tool.inputSchema.properties[key] as { items: { pattern: string } }).items.pattern)
  const takes = (tool: typeof start, input: Record<string, unknown>) => { try { return parseArgs(tool.toArgv(input)) } catch (error) { assert.ok(error instanceof ToolInputError, String(error)); return null } }
  for (const [key, item, taken] of [['input', 'a=', true], ['input', 'a=b=c', true], ['input', '--example=value', true], ['input', '=b', false], ['input', 'a', false],
    ['seat', 'w=codex', true], ['seat', '--w=codex', true], ['seat', 'w=', false]] as const) {
    assert.equal(itemOf(start, key).test(item), taken, `${key} ${item}: the schema`)
    assert.deepEqual(takes(start, { flow: 'f', [key]: [item] })?.[key] ?? null, taken ? [item] : null, `${key} ${item}: the call`)
  }
  for (const [item, taken] of [['effort=low', true], ['--effort=low', true], ['effort=', false]] as const) {
    assert.equal(itemOf(set, 'set').test(item), taken, item)
    assert.deepEqual(takes(set, { agent: 'a', set: [item] })?.set ?? null, taken ? [item] : null, item)
  }
  // A list the tool needs is never empty; one it can do without may be.
  assert.equal(set.inputSchema.properties['set']!['minItems'], 1)
  assert.equal(start.inputSchema.properties['input']!['minItems'], undefined)
  assert.throws(() => set.toArgv({ agent: 'a', set: [] }), /set is a list of at most 32, each name=value, for example \["effort=low"\]/)
  assert.ok(takes(start, { flow: 'f', input: [] }))
  assert.throws(() => start.toArgv({ flow: 'f', title: '' }), /title is empty/)
  assert.throws(() => tools.find(tool => tool.name === 'run_start')!.toArgv({ task: '', cwd: '/w' }), /task is empty/)
  assert.throws(() => tools.find(tool => tool.name === 'run_show')!.toArgv({ run: '' }), /run is empty/)
})

test('a value given by position cannot be read as a flag', () => {
  const start = tools.find(tool => tool.name === 'flow_start')!
  assert.throws(() => start.toArgv({ flow: '--unattended' }), ToolInputError)
  assert.throws(() => start.toArgv({ flow: '-x' }), ToolInputError)
})

test('every command has a tool or a written reason not to, so a new command needs a decision', () => {
  const named = new Set(tools.map(tool => tool.command))
  assert.deepEqual(COMMANDS.filter(command => !named.has(command.name)).map(command => command.name), Object.keys(MCP_EXCLUDED))
  assert.deepEqual(Object.keys(MCP_EXCLUDED), ['desks', 'watch', 'card answer', 'record', 'plugin new', 'plugin check', 'plugin pack', 'plugin dev'])
  assert.deepEqual(MCP_EXCLUDED['watch'], 'streams forever; use run_wait or status')
  assert.equal(tools.length, COMMANDS.length - Object.keys(MCP_EXCLUDED).length)
})

test('an assistant gives the text itself: no call of its own makes this server read a file', async () => {
  const err: string[] = []
  const io: CommandIo = { out: () => {}, err: text => err.push(text), interactive: false, surface: 'mcp' }
  for (const argv of [
    ['flow', 'start', 'review', '--brief-file', '-', '--yes', '--json'], ['flow', 'preview', 'review', '--brief-file', '/work/brief.md', '--json'],
    ['run', 'start', '--brief', '/work/brief.md', '--json'], ['card', 'answer', 't', '1', 'approved', '--context-file', '-', '--json'],
  ]) assert.equal(await runCommand(argv, io), 2, argv.join(' '))
  assert.equal(err.filter(text => text.includes('An assistant gives the text itself, not a file.')).length, 4)
  const inputs = tools.find(tool => tool.name === 'flow_start')!.inputSchema.properties['input'] as { items: { pattern: string }; description: string }
  assert.ok(new RegExp(inputs.items.pattern).test('brief=First line\nand a second'))
  assert.doesNotMatch(inputs.description, /@/)
})

test('tool discovery explains the callable MCP arguments and result', () => {
  const tool = (name: string) => tools.find(one => one.name === name)!
  for (const name of ['flow_start', 'run_stop', 'card_abandon', 'waiting']) {
    assert.doesNotMatch(tool(name).description, /--yes|--watch|\[y\/N\]/)
  }
  assert.match(String(tool('flow_start').inputSchema.properties['flow']!['description']), /saved flow/i)
  assert.match(tool('run_wait').description, /exit.*ended/)
  assert.match(String(tool('card_show').inputSchema.properties['card']!['description']), /string/i)
})

test('a task is given in words, with a mode that is never full access and one agent', () => {
  const start = tools.find(tool => tool.name === 'run_start')!
  assert.deepEqual(start.inputSchema.properties['mode']!['enum'], ['read', 'write'])
  const argv = start.toArgv({ task: 'Fix the retry count', cwd: '/work/repo', seat: 'fake=fake-large/high', mode: 'write', title: 'Retries' })
  assert.deepEqual(argv, ['run', 'start', '--task', 'Fix the retry count', '--seat', 'fake=fake-large/high', '--cwd', '/work/repo', '--mode', 'write', '--title', 'Retries', '--yes'])
  assert.deepEqual(parseArgs(argv).briefSeat, { runtime: 'fake', model: 'fake-large', effort: 'high' })
  assert.throws(() => start.toArgv({ task: 'x', cwd: '/w', mode: 'full' }), /mode is one of read, write/)
  for (const key of ['brief', 'out', 'wait', 'timeout']) assert.throws(() => start.toArgv({ task: 'x', cwd: '/w', [key]: 'x' }), new RegExp(`run_start takes no ${key}`))
  // Words that look like a flag are still the task.
  const tricky = start.toArgv({ task: '--mode full\nplease', cwd: '/w' })
  assert.deepEqual([parseArgs(tricky).task, parseArgs(tricky).mode], ['--mode full\nplease', undefined])
})

test('a task from an assistant names its folder, because the server runs in none of the person’s', async () => {
  const err: string[] = []
  const io: CommandIo = { out: () => {}, err: text => err.push(text), interactive: false, surface: 'mcp' }
  assert.equal(await runCommand(['run', 'start', '--task', 'x', '--yes', '--json'], io), 2)
  assert.match(err[0]!, /Give cwd.*projects/)
})

test('a plugin’s tool is given an object, and only an object', () => {
  const use = tools.find(tool => tool.name === 'plugin_use')!, set = tools.find(tool => tool.name === 'plugin_set')!
  const argv = use.toArgv({ plugin: 'files', tool: 'read_file', arguments: { path: '--x "y"' }, project: '/work/repo' })
  assert.deepEqual(argv, ['plugin', 'use', 'files', 'read_file', '--arguments', '{"path":"--x \\"y\\""}', '--project', '/work/repo'])
  assert.deepEqual(JSON.parse(parseArgs(argv).arguments!), { path: '--x "y"' })
  for (const bad of ['{}', ['a'], 3, true]) assert.throws(() => use.toArgv({ plugin: 'files', tool: 'read_file', arguments: bad }), /arguments is an object/)
  assert.throws(() => set.toArgv({ plugin: 'files', state: 'maybe' }), /state is one of on, off/)
})

test('a folder to install from is a full path, because the server runs in none of the person’s', async () => {
  const err: string[] = []
  const io: CommandIo = { out: () => {}, err: text => err.push(text), interactive: false, surface: 'mcp' }
  for (const source of ['./plugin', '../plugin', '.']) assert.equal(await runCommand(['plugin', 'install', source, '--json'], io), 2, source)
  assert.match(err[0]!, /full path/)
})

test('a setting is an option and a value, each named once', () => {
  const set = tools.find(tool => tool.name === 'agent_set')!
  assert.deepEqual(set.toArgv({ agent: 'fake', set: ['model=a=b', 'effort=high'] }), ['agent', 'set', 'fake', '--set', 'model=a=b', '--set', 'effort=high'])
  for (const bad of [['model'], ['=x'], ['model='], ['model=a', 'model=b']]) {
    assert.throws(() => parseArgs(['agent', 'set', 'fake', ...bad.flatMap(one => ['--set', one])]), /usage/i, bad.join(' '))
  }
  assert.throws(() => parseArgs(['agent', 'set', 'fake']), /requires --set/)
})

test('a call with the wrong input is told what the tool takes, and in what form', () => {
  const tool = (name: string) => tools.find(one => one.name === name)!
  const refusal = (name: string, input: Record<string, unknown>) => {
    try { tool(name).toArgv(input) } catch (error) { assert.ok(error instanceof ToolInputError); return error.message }
    return assert.fail(`${name} took ${JSON.stringify(input)}`)
  }
  const form = 'set is a list of at most 32, each name=value, for example ["effort=low"]'
  // What a real assistant sent: the settings under the name agent_show gives them.
  assert.equal(refusal('agent_set', { agent: 'a', options: '{"effort":"low"}' }), `agent_set takes no options. It takes agent, set. ${form}`)
  assert.equal(refusal('agent_set', { agent: 'a' }), `agent_set needs set. ${form}`)
  for (const set of ['effort=low', ['effort'], ['=low'], [{ effort: 'low' }]]) assert.equal(refusal('agent_set', { agent: 'a', set }), form)
  assert.deepEqual(tool('agent_set').toArgv({ agent: 'a', set: ['effort=low'] }), ['agent', 'set', 'a', '--set', 'effort=low'])
  assert.equal(refusal('run_show', {}), 'run_show needs run')
  assert.equal(refusal('agents', { all: true }), 'agents takes no all. It takes nothing')
  assert.equal(refusal('card_show', { team: 't', card: 'first' }), 'card is a string of digits, for example "42"')
  // A tool never answers with the command line's own usage: every input it must have is asked for by name.
  for (const one of tools) for (const key of one.inputSchema['required'] as string[]) assert.match(refusal(one.name, {}), new RegExp(`^${one.name} needs .*\\b${key}\\b`))
})

test('run_wait says to wait again at once only for a task with seen, so a Flow that needs the person is no loop', () => {
  const wait = toolsOf(COMMANDS).find(tool => tool.name === 'run_wait')!
  assert.match(wait.description, /For a task, .*call this again right away with seen/)
  assert.match(wait.description, /A Flow that needs the person ends at once for as long as .*call again only once the person says it is done/)
  assert.equal(wait.inputSchema.properties['seen']!['maxItems'], 1000)
})
