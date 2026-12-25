import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { promisify } from 'node:util'

import { ASSISTANT_PLACES, runtimeId, type FlowExecution, type PhoneDeviceKind, type PhoneTier, type RuntimeInfo } from '@harnessdesk/protocol'
import { ASSISTANT_SURFACE, assistantError, assistantParams, assistantResult, type AssistantDesk } from '../src/assistant-device.js'
import { AssistantStarts } from '../src/assistant-starts.js'
import { browserResult } from '../src/browser-device.js'
import { SeatBook } from '../src/evidence/seats.js'
import { GoalPlane } from '../src/goals/plane.js'
import type { AccountFactory } from '../src/host.js'
import { Host, StateStore } from '../src/index.js'
import { localDay, McpStarts } from '../src/mcp-starts.js'
import { PhoneFlowDoor } from '../src/phone-flow-door.js'
import { phoneLinkOff, type PhoneLinkControl } from '../src/phone-link.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { silent } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

/*
 * What an assistant connected through the account is told, and how it starts work. The first half holds the exact
 * list of fields the person agreed may be read on the way: a field added to an answer, to the code or to the page
 * that lists them fails here. The second half is a real Host with a real Flow.
 */

/** A word that must reach no assistant, in every field a phone's answer has or may one day have. */
const KEPT_BACK = 'NOT-FOR-AN-ASSISTANT'
const hidden = (name: string) => `${KEPT_BACK} ${name}`

/** Every answer as the desk makes it for a phone, with each field that is no assistant's holding the word above. */
const PHONE_ANSWERS: Readonly<Record<string, unknown>> = {
  'workspace/read': {
    deskName: hidden('desk'), projects: ['acme-app', hidden('home folder')], usage: { spent: hidden('usage') }, models: [{ name: hidden('model') }], agents: [{ name: hidden('agent') }],
    flows: [{ id: 'plan', name: hidden('plan') }], commands: [hidden('command')], threads: [hidden('thread')], work: { items: [{ title: hidden('work') }] },
    memory: { inbox: [{ text: hidden('memory') }] }, workWaiting: [{ id: 'w', title: hidden('waiting') }], pluginJobs: { rows: [{ title: hidden('job') }] },
    capabilities: { startFlow: false, startSession: true, delete: true },
    items: [
      { id: 'goal-1', kind: 'team', title: 'Fix the reconnect banner', project: 'acme-app', stage: 'working', stageReason: hidden('stage'), phase: 'needsYou', line: hidden('line'), updatedAt: 40,
        by: hidden('person'), agent: { name: hidden('agent') }, cost: { micros: 1200 }, unread: true, path: hidden('path'), branch: hidden('branch'), later: hidden('added later'),
        team: { stage: 'build', startedAt: 1, waiting: hidden('waiting'), roomId: hidden('room'), workers: [{ id: 's', title: hidden('seat'), seat: { name: hidden('worker agent'), brand: 'agentmark' } }], agents: [{ name: hidden('worker agent') }],
          run: { id: 'flow-1', state: 'needs-you', needs: 2, fromPhone: true, path: [{ name: hidden('path step'), state: 'working' }], reason: hidden('reason'), later: hidden('added later') } } },
      { id: 'agent-a:s1', kind: 'session', title: hidden('conversation'), project: 'acme-app', phase: 'running', line: hidden('line'), updatedAt: 30 },
      // A Team in a folder an assistant may not work in: its goal and state, and not what the folder is called.
      { id: 'goal-3', kind: 'team', title: 'Sort the notes', project: hidden('home folder'), phase: 'done', line: '', updatedAt: 20 },
      { id: 'goal-0', kind: 'team', title: hidden('wrapped'), project: 'acme-app', stage: 'idle', stageReason: 'idle', phase: 'done', line: '', updatedAt: 1 },
    ],
  },
  'workspace/team/flows': {
    flows: [{ id: 'write-check-review', name: 'Write, check and review', origin: 'project', summary: hidden('summary'), revision: 'a1b2c3d4e5f6', checks: [hidden('check')],
      person: [{ role: hidden('role'), outcomes: [] }], seats: [{ role: hidden('role'), kind: 'writer', grant: 'edit' }], later: hidden('added later') }],
    later: hidden('added later'),
  },
  'workspace/team/preview': {
    key: 'key-12345', goal: 'Fix the reconnect banner', project: 'acme-app', machine: hidden('machine'), expiresAt: 1_000, startsLeft: 7, checks: [{ name: hidden('check'), command: hidden('command') }],
    flow: { id: 'write-check-review', name: 'Write, check and review', revision: 'a1b2c3d4e5f6', summary: hidden('summary') }, seats: [{ role: hidden('role'), agent: { name: hidden('agent') } }],
    later: hidden('added later'),
  },
  'workspace/team/start': { id: 'goal-2', run: 'flow-2', later: hidden('added later') },
  'workspace/team/receipt': { state: 'started', id: 'goal-2', run: 'flow-2', later: hidden('added later') },
  'workspace/team/run/read': {
    run: 'flow-1', team: 'goal-1', flow: { name: 'Write, check and review', later: hidden('added later') }, startedBy: 'other', startedByName: hidden('phone'), startedAt: 10, endedAt: 20,
    state: 'checks-failed', reason: hidden('reason'), needs: [{ kind: 'approval', title: hidden('need'), detail: hidden('command'), session: hidden('session'), request: 'r1' }, { kind: 'desk', title: hidden('need') }],
    steps: [{ role: hidden('role'), at: 0 }], plan: { steps: [{ name: hidden('plan step'), kind: 'agent' }], links: [{ from: 0, to: 0, word: hidden('rule word') }], start: 0 }, subject: { commit: hidden('commit'), branch: hidden('branch'), candidates: 1 }, checks: [{ name: hidden('check'), tail: hidden('output') }],
    reviews: [{ role: hidden('role'), verdict: hidden('review') }], landing: 'not-ready', later: hidden('added later'),
  },
  'phone/unpair': { later: hidden('added later') },
}
/** The same calls when the desk says no: a code, and a sentence that stays here. */
const REFUSED: Readonly<Record<string, unknown>> = {
  'workspace/team/flows': { flows: [], problem: hidden('sentence'), code: 'projectGone' },
  'workspace/team/preview': { key: 'key-12345', problem: hidden('sentence'), code: 'agentUnavailable' },
  'workspace/team/start': { id: '', problem: hidden('sentence'), code: 'limitReached' },
  'workspace/team/receipt': { state: 'failed', problem: hidden('sentence'), code: 'failed' },
}

/** What the desk says beside the rows, since no row says it: the Teams the person wrapped, and the projects an assistant may work in. */
const OF_THE_DESK: AssistantDesk = { wrapped: new Set(['goal-0']), projects: ['acme-app'], projectOf: new Map([['goal-0', 'acme-app'], ['goal-1', 'acme-app']]) }

const pathsOf = (value: unknown, at = ''): string[] =>
  Array.isArray(value) ? value.flatMap(one => pathsOf(one, `${at}[]`))
    : value !== null && typeof value === 'object' ? Object.entries(value).flatMap(([key, one]) => pathsOf(one, at ? `${at}.${key}` : key))
      : [at]
const unique = (list: readonly string[]) => [...new Set(list)].sort()

/** The page's table: what each call needs, what it is asked with, and what it answers. */
const listed = async () => {
  const page = await readFile(new URL('../../../../docs/device-kinds.md', import.meta.url), 'utf8')
  const table = page.split('<!-- assistant-fields -->')[1]?.split('<!-- /assistant-fields -->')[0] ?? ''
  const names = (cell: string) => [...cell.matchAll(/`([^`]+)`/g)].map(match => match[1]!)
  return new Map(table.split('\n').filter(line => line.startsWith('| `')).map(line => {
    const [, call, needs, asked, answered] = line.split('|')
    return [names(call!)[0]!, { needs: names(needs!)[0]!, asked: unique(names(asked!)), answered: unique(names(answered!)) }] as const
  }))
}

test('the page about what leaves this computer says who can read it, in the words the person allows it on', async () => {
  const page = await readFile(new URL('../../../../docs/data-boundaries.md', import.meta.url), 'utf8')
  assert.ok(page.replace(/\s+/g, ' ').includes(ASSISTANT_PLACES.account.reads!), 'docs/data-boundaries.md and ASSISTANT_PLACES.account.reads differ')
})

test('an assistant is told exactly the fields the page lists, and nothing else a phone is told', async () => {
  const table = await listed()
  assert.deepEqual([...table.keys()].sort(), Object.keys(ASSISTANT_SURFACE.methods).sort(), 'the page lists every call an assistant has, and no other')
  assert.deepEqual(Object.keys(PHONE_ANSWERS).sort(), Object.keys(ASSISTANT_SURFACE.methods).sort(), 'and every one of them is answered here')
  for (const [method, row] of table) {
    assert.equal(ASSISTANT_SURFACE.methods[method], row.needs, method)
    const answers = [PHONE_ANSWERS[method], REFUSED[method]].filter(one => one !== undefined).map(one => assistantResult(method, one, ['read', 'run'], OF_THE_DESK))
    assert.deepEqual(unique(answers.flatMap(one => pathsOf(one))), row.answered, `${method} answers a field the page does not list, or leaves out one it does`)
    assert.ok(!JSON.stringify(answers).includes(KEPT_BACK), `${method} passes on something of the desk's`)
    // What is asked: only the named words go on, and a caller cannot say who it is.
    const sent = Object.fromEntries([...row.asked, 'phone', 'device', 'refreshUsage', 'later'].map(name => [name, 'given']))
    assert.deepEqual(unique(Object.keys(assistantParams(method, sent))), row.asked, method)
    if (row.asked.length > 0) assert.throws(() => assistantParams(method, {}), { code: 'badRequest' }, method)
  }
  assert.deepEqual(ASSISTANT_SURFACE.topics, {}, 'and it hears nothing')
})

test('what an assistant is told reads as the desk has it', () => {
  assert.deepEqual(assistantResult('workspace/read', PHONE_ANSWERS['workspace/read'], ['read'], OF_THE_DESK), {
    projects: ['acme-app'],
    items: [{ id: 'goal-1', kind: 'team', title: 'Fix the reconnect banner', project: 'acme-app', phase: 'needsYou', updatedAt: 40, team: { run: { id: 'flow-1', state: 'needs-you', needs: 2 } } },
      { id: 'goal-3', kind: 'team', title: 'Sort the notes', phase: 'done', updatedAt: 20 }],
    capabilities: { startFlow: false },
  }, 'no conversation, no Team the person wrapped, and no name of a folder it may not work in')
  assert.deepEqual((assistantResult('workspace/read', PHONE_ANSWERS['workspace/read'], ['read', 'run']) as { capabilities: unknown }).capabilities, { startFlow: true },
    'its own permission, whatever the phones’ switch says')
  assert.deepEqual(assistantResult('workspace/team/run/read', PHONE_ANSWERS['workspace/team/run/read'], ['read']),
    { team: 'goal-1', run: 'flow-1', flow: { name: 'Write, check and review' }, state: 'checks-failed', needs: 2, startedAt: 10, endedAt: 20 })
  assert.deepEqual(assistantResult('workspace/team/start', REFUSED['workspace/team/start'], ['read', 'run']), { id: '', code: 'limitReached' })
  // An id is no place for a sentence or a path, a state is one of ours, and an answer that cannot be read says nothing.
  assert.deepEqual(assistantResult('workspace/read', { projects: ['a', 4], items: [{ id: '/home/dev/app', kind: 'team', title: 'T', phase: 'running', updatedAt: 1 }, { id: 'g', kind: 'team', title: 'T', phase: KEPT_BACK, updatedAt: 1 }, null] }, ['read']),
    { projects: [], items: [], capabilities: { startFlow: false } })
  assert.equal((assistantResult('workspace/team/run/read', { state: KEPT_BACK }, ['read']) as { state: string }).state, 'unknown')
  assert.deepEqual(assistantResult('workspace/team/flows', { flows: [], problem: KEPT_BACK, code: KEPT_BACK }, ['read']), { flows: [], code: 'failed' })
  assert.deepEqual(assistantResult('workspace/thread/read', { turns: [KEPT_BACK] }, ['read']), {}, 'a call with no entry answers nothing')
  // What a saved Flow goes by is a word, and never a file's name in the person's own letters, a path or two lines.
  const flows = (ids: readonly string[]) => (assistantResult('workspace/team/flows', { flows: ids.map(id => ({ id, name: 'Named', revision: 'a1b2c3d4e5f6' })) }, ['read', 'run']) as { flows: { id: string }[] }).flows.map(one => one.id)
  assert.deepEqual(flows(['0123456789abcdef01234567', 'a'.repeat(128)]), ['0123456789abcdef01234567', 'a'.repeat(128)])
  assert.deepEqual(flows(['修复 横幅', 'corrige l’état', 'Fix & check (v2)', '.quick', '../secrets', 'a/b', 'a\\b', 'one\ntwo', 'one\u2028two', 'nul\0', '', '  ', 'a'.repeat(129)]), [])
  // A key goes back only in the shape a key has.
  const key = (given: unknown) => (assistantResult('workspace/team/preview', { key: given, code: 'keyUsed' }, ['read', 'run']) as { key: string }).key
  assert.deepEqual(['key-12345', '-key.123:4', 'short', 'k'.repeat(65), '/home/dev/app', 7].map(key), ['key-12345', '-key.123:4', '', '', '', ''])
  assert.deepEqual(assistantResult('workspace/read', KEPT_BACK, ['read']), { projects: [], items: [], capabilities: { startFlow: false } })
})

test('a failure reaches an assistant as a code and our own sentence', () => {
  for (const [code, said] of [['badRequest', 'badRequest'], ['phone-link-unavailable', 'phone-link-unavailable'], ['methodFailed', 'methodFailed'], ['agentUnavailable', 'methodFailed'], ['toString', 'methodFailed']] as const) {
    const error = assistantError(code)
    assert.equal(error.code, said, code)
    assert.match(error.message, /^The request is not valid\.$|^This computer is not taking calls now\.$|^The computer could not do that\.$/)
  }
})

test('an assistant’s starts come out of the one number of every assistant, and a repeat costs nothing', async () => {
  const dir = tempDir('hd-assistant-starts-')
  const count = new McpStarts(join(dir, 'client-starts.json'))
  await count.set((await count.view()).revision, 3)
  let may = true
  const open = () => new AssistantStarts(join(dir, 'assistant-starts.json'), count, () => may)
  const starts = open()
  const left = async () => (await count.view()).remaining
  // One start here, one on this computer: the same number.
  const claim = await starts.claim('device-1', 'key-00001', 'flow')
  assert.equal(claim.state, 'claimed')
  assert.ok((await count.admit()).ok)
  assert.deepEqual([await left(), (await starts.view()).remaining], [1, 1])
  // The same key again is answered from what is kept, before anything is counted; so is one asked twice at once.
  assert.equal((await starts.claim('device-1', 'key-00001', 'flow')).state, 'used')
  const both = await Promise.all([starts.claim('device-1', 'key-00002', 'flow'), starts.claim('device-1', 'key-00002', 'flow')])
  assert.deepEqual(both.map(one => one.state).sort(), ['claimed', 'used'])
  assert.equal(await left(), 0)
  // Used up: refused with the code, and the key is not spent.
  const over = await starts.claim('device-1', 'key-00003', 'flow')
  assert.deepEqual([over.state, over.state === 'refused' && over.code], ['refused', 'limitReached'])
  assert.equal(await starts.record('device-1', 'key-00003'), null)
  // A start that failed gives its place back, once.
  assert.ok(claim.state === 'claimed')
  await starts.settle('device-1', 'key-00001', { problem: 'No.', code: 'failed' }, claim.ticket)
  assert.equal(await left(), 1)
  // Without its permission nothing is claimed or counted, and another device's key is its own.
  may = false
  const off = await starts.claim('device-1', 'key-00004', 'flow')
  assert.deepEqual([off.state, off.state === 'refused' && off.code, await left()], ['refused', 'off', 1])
  assert.equal(await starts.enabled('device-1'), false)
  may = true
  assert.equal((await starts.claim('device-2', 'key-00001', 'flow')).state, 'claimed')
  // What became of a key is on disk, and this file holds no switch or number of its own that anything reads.
  assert.equal((await open().record('device-1', 'key-00001'))?.kind, 'start')
  assert.equal((JSON.parse(await readFile(join(dir, 'assistant-starts.json'), 'utf8')) as { started: number }).started, 0)
})

test('a start the desk’s restart cut short gives its place back once, and a damaged file of requests is moved aside', async () => {
  const dir = tempDir('hd-assistant-starts-'), file = join(dir, 'assistant-starts.json')
  const count = new McpStarts(join(dir, 'client-starts.json')), open = () => new AssistantStarts(file, count, () => true)
  const left = async () => (await count.view()).remaining, before = await left()
  for (const key of ['key-00001', 'key-00002']) assert.equal((await open().claim('device-1', key, 'flow')).state, 'claimed')
  assert.equal(await left(), before - 2)
  // The desk that held the ticket is gone. Two answers at once settle it, and one of them gives the place back.
  const after = open(), failed = { problem: 'Nothing was started.', code: 'failed' } as const
  const both = await Promise.all([after.settle('device-1', 'key-00001', failed, 'claimed'), after.settle('device-1', 'key-00001', failed, 'claimed')])
  assert.deepEqual(both.map(one => one?.kind === 'start' && one.state), ['failed', 'failed'])
  await after.settle('device-1', 'key-00001', failed, 'claimed')
  assert.equal(await left(), before - 1)
  // One that made its Run keeps its place.
  await after.settle('device-1', 'key-00002', { id: 'goal-2', run: 'run-2' }, 'claimed')
  assert.equal(await left(), before - 1)
  // There is no switch here for the person to set again, so a file that cannot be read does not stop every start after it.
  await writeFile(file, '{ "version": 1, "keys": [')
  const again = open()
  assert.equal(await again.record('device-1', 'key-00002'), null)
  assert.equal((await again.claim('device-1', 'key-00003', 'flow')).state, 'claimed')
  assert.equal((await open().record('device-1', 'key-00003'))?.kind, 'start')
  const kept = (await readdir(dir)).filter(name => name.startsWith('assistant-starts.json.damaged-'))
  assert.equal(kept.length, 1)
  assert.equal(await readFile(join(dir, kept[0]!), 'utf8'), '{ "version": 1, "keys": [')
})

test('a start counted just before midnight is never given back to the next day', async () => {
  const dir = tempDir('hd-assistant-starts-'), file = join(dir, 'assistant-starts.json')
  // The count is taken in the day's last moment, and the key is written in the next day's first.
  let day = '2000-01-01'
  const count = new McpStarts(join(dir, 'client-starts.json'), { now: () => Date.now(), localDay: () => day })
  await count.set((await count.view()).revision, 1)
  const open = () => new AssistantStarts(file, count, () => true)
  assert.equal((await open().claim('device-1', 'key-00001', 'flow')).state, 'claimed')
  day = localDay(Date.now())
  // The desk stopped there. Today's one start is taken, and only then is the old request settled.
  assert.equal((await open().claim('device-2', 'key-00002', 'flow')).state, 'claimed')
  assert.equal((await open().settle('device-1', 'key-00001', { problem: 'Nothing was started.', code: 'failed' }, 'claimed'))?.kind, 'start')
  assert.equal((await count.view()).remaining, 0)
  const over = await open().claim('device-2', 'key-00003', 'flow')
  assert.deepEqual([over.state, over.state === 'refused' && over.code], ['refused', 'limitReached'])
  // Today's own goes back to today.
  await open().settle('device-2', 'key-00002', { problem: 'Nothing was started.', code: 'failed' }, 'claimed')
  assert.equal((await count.view()).remaining, 1)
})

test('an assistant’s request answers with the Run it made, however long ago, when the desk has no record of it', async () => {
  const dir = tempDir('hd-assistant-lost-'), now = Date.now(), unused = async (): Promise<never> => { throw new Error('not part of this test') }
  const made = [{ id: 'run-1', goal: 'goal-1', running: false, at: now - 30 * 24 * 60 * 60 * 1000 }]
  const door = (via: 'phone' | 'assistant') => new PhoneFlowDoor({
    via, starts: new AssistantStarts(join(dir, `${via}.json`), new McpStarts(join(dir, 'client-starts.json')), () => true), now: () => now, deskName: () => 'Studio',
    catalog: async () => [], preview: unused, start: unused, paired: () => true, connected: () => true,
    runOfRequest: (_device, key, since) => key === 'key-00001' ? made.findLast(run => run.at >= since) ?? null : null,
  })
  const device = { id: 'device-1', name: 'Example Assistant' }, asked = { flow: 'f', goal: 'Fix it', key: 'key-00001' }
  assert.deepEqual(await door('assistant').start(device, '/work/acme-app', 'acme-app', asked), { id: 'goal-1', run: 'run-1' })
  assert.deepEqual(await door('assistant').receipt(device, 'key-00001'), { state: 'started', id: 'goal-1', run: 'run-1' })
  assert.equal((await door('assistant').preview(device, '/work/acme-app', 'acme-app', { ...asked, revision: 'abcdef' }) as { code?: string }).code, 'keyUsed')
  assert.deepEqual(await door('assistant').receipt(device, 'key-00002'), { state: 'unknown' })
  // A phone's key is forgotten after its two days, and may be used again.
  assert.equal((await door('phone').start(device, '/work/acme-app', 'acme-app', asked)).code, 'previewGone')
})

const exec = promisify(execFile)
const git = async (cwd: string, ...args: string[]): Promise<string> =>
  (await exec('git', ['-C', cwd, '-c', 'user.email=dev@example.com', '-c', 'user.name=Jane Doe', ...args])).stdout.trim()
const FLOW = [
  'version: 2', 'name: Fix and check', 'summary: One writes in its own checkout, then the checks run.',
  'inputs:', '  task: { label: Task }',
  'roles:',
  '  fixer: { kind: agent, uses: [implementer], isolate: true, grant: edit, independentOf: [] }',
  '  verify: { kind: check, run: "node -e 0", exits: { "0": pass }, otherwise: fail, timeout: 60 }',
  'seed: { role: fixer, title: "{{task}}" }',
  'rules:', '  - { id: to-verify, on: fixer, then: { role: verify, title: Check the fix } }',
  'messaging: board-only', 'wait: 240', '',
].join('\n')
const ASSISTANT = { phone: 'assistant-device-1', device: { id: 'phone:assistant-device-1', label: 'Example Assistant' } }
const PHONE = { phone: 'phone-device-1', device: { id: 'phone:phone-device-1', label: 'Jane’s phone' } }

const desk = async (t: TestContext, agent: { readonly runtime?: FakeRuntime; readonly accounts?: AccountFactory; readonly prefer?: string } = {}) => {
  const stateDir = tempDir('hd-assistant-device-state-')
  const host = new Host({ logger: silent, state: new StateStore(join(stateDir, 'state.json')), builtinAgents: tempDir('hd-assistant-device-builtins-'), catalogRefreshMs: 0, ...(agent.accounts ? { accounts: agent.accounts } : {}) })
  host.register(new FakeRuntime())
  if (agent.runtime) host.register(agent.runtime)
  await host.start()
  t.after(() => host.dispose())
  await mkdir(join(stateDir, 'agents', 'implementer'), { recursive: true })
  await writeFile(join(stateDir, 'agents', 'implementer', 'AGENT.md'), `---\nname: Implementer\nceiling: edit\nanswers: [committed]\nprefer: [${agent.prefer ?? 'fake'}]\n---\nDo the work.\n`, 'utf8')
  const work = tempDir('hd-assistant-device-repo-')
  await git(work, 'init', '-q', '-b', 'main')
  await mkdir(join(work, '.harnessdesk', 'flows'), { recursive: true })
  await writeFile(join(work, '.harnessdesk', 'flows', 'fix-and-check.yml'), FLOW)
  await git(work, 'add', '.')
  await git(work, 'commit', '-q', '-m', 'first')
  await host.call('workspace/open', { path: work })
  let tiers: readonly PhoneTier[] = ['read', 'run'], paired = 1, kind: PhoneDeviceKind = 'assistant'
  const control = {
    state: () => ({ ...phoneLinkOff, enabled: true, deskName: 'Studio', deskId: 'desk-1', devices: [
      { id: ASSISTANT.phone, kind, name: 'Example Assistant', tiers, createdAt: paired, lastSeenAt: null, route: 'account' },
      { id: PHONE.phone, name: 'Jane’s phone', tiers: ['read', 'run', 'answer'], createdAt: 1, lastSeenAt: null, route: 'nearby' },
    ] }),
    onChange: () => () => {}, refresh: () => {},
    signIns: { device: () => null, onDevicesChanged: () => () => {}, publish: () => {} },
  } as unknown as PhoneLinkControl
  let detach = host.attachPhoneLink(control)
  return { host, work, project: basename(work), closeLink: () => detach(), openLink: () => { detach = host.attachPhoneLink(control) }, setTiers: (next: readonly PhoneTier[]) => { tiers = next }, pairAgain: () => { paired++ }, setKind: (next: PhoneDeviceKind) => { kind = next } }
}
type Listed = { readonly flows: readonly { readonly id: string; readonly name: string; readonly revision: string }[] }
/** The Flow of that name, as an assistant is listed it. */
const flowNamed = (listed: Listed, name = 'Fix and check') => {
  const flow = listed.flows.find(one => one.name === name)
  assert.ok(flow, JSON.stringify(listed))
  return flow
}

test('an assistant starts a saved Flow by its own permission and the assistants’ count, and the Run says so', async t => {
  const { host, project, setTiers } = await desk(t)
  const goal = 'Fix the reconnect banner'
  // It is in the one list of assistants, by the window's own call, and the phone is not.
  assert.deepEqual((await host.call('assistants/state', {})).assistants.map(one => [one.name, one.where, one.look, one.start, one.settings]), [['Example Assistant', 'account', true, true, false]])
  // The phones' switch is off here and stays off: it says nothing about an assistant, and an assistant's says nothing about a phone.
  assert.equal(((await host.call('workspace/team/flows', { project, ...PHONE })) as { code?: string }).code, 'off')
  const flows = await host.call('workspace/team/flows', { project, ...ASSISTANT })
  const flow = flowNamed(flows)
  const asked = { project, flow: flow.id, goal }
  const before = await host.call('app/mcpStarts/get', {})
  const preview = await host.call('workspace/team/preview', { ...asked, revision: flow.revision, key: 'key-00001', ...ASSISTANT })
  assert.ok(!('code' in preview), JSON.stringify(preview))
  assert.equal(preview.startsLeft, before.remaining)
  const started = await host.call('workspace/team/start', { ...asked, key: 'key-00001', ...ASSISTANT })
  assert.equal(started.code, undefined, JSON.stringify(started))
  const run = await host.call('flow/execution', { run: started.run! }) as FlowExecution
  assert.deepEqual(run.startedBy, { via: 'assistant', client: ASSISTANT.phone, name: 'Example Assistant', request: 'key-00001' })
  assert.equal(run.attended, true)
  // Again, and by receipt: the same Run, and one start counted. The phones' count did not move.
  assert.deepEqual(await host.call('workspace/team/start', { ...asked, key: 'key-00001', ...ASSISTANT }), { id: started.id, run: started.run })
  assert.deepEqual(await host.call('workspace/team/receipt', { key: 'key-00001', ...ASSISTANT }), { state: 'started', id: started.id, run: started.run })
  assert.equal((await host.call('app/mcpStarts/get', {})).remaining, before.remaining - 1)
  assert.equal((await host.call('phone/starts/get', {})).started, 0)
  // A phone reads the Run as one it did not start.
  const read = await host.call('workspace/team/run/read', { id: started.id })
  assert.deepEqual([read.startedBy, read.startedByName], ['other', undefined])
  // Start work taken back: listing, previewing and starting are off at once, whatever was previewed before.
  assert.ok(!('code' in await host.call('workspace/team/preview', { ...asked, revision: flow.revision, key: 'key-00002', ...ASSISTANT })))
  setTiers(['read'])
  assert.equal(((await host.call('workspace/team/flows', { project, ...ASSISTANT })) as { code?: string }).code, 'off')
  assert.equal(((await host.call('workspace/team/preview', { ...asked, revision: flow.revision, key: 'key-00003', ...ASSISTANT })) as { code?: string }).code, 'off')
  assert.equal((await host.call('workspace/team/start', { ...asked, key: 'key-00002', ...ASSISTANT })).code, 'off')
  assert.equal((await host.call('flow/executions', { active: false })).length, 1)
  assert.equal((await host.call('app/mcpStarts/get', {})).remaining, before.remaining - 1)
})

test('a phone’s Run page and list say the agent beside its account, and which seat waits with no request open', async t => {
  const second = runtimeId('fake-2')
  const account = new FakeRuntime({ id: second })
  // The name the person gave this account, as an agent's own account rows carry it.
  Object.assign(account.info, { presentation: { ...account.info.presentation, name: 'Fake · Jane Doe' } })
  let readable = true, seats: SeatBook | undefined
  const { all } = SeatBook.prototype
  t.mock.method(SeatBook.prototype, 'all', function (this: SeatBook) { seats = this; return all.call(this) })
  const { host, project } = await desk(t, { prefer: 'fake-2', runtime: account, accounts: { canAdd: () => false, isAccountRow: (info: RuntimeInfo) => info.id === second,
    slotOf: (info: RuntimeInfo) => readable ? { agent: runtimeId('fake'), home: null, removable: info.id === second, asksName: info.id === second } : null } as unknown as AccountFactory })
  const flow = flowNamed(await host.call('workspace/team/flows', { project, ...ASSISTANT }))
  await host.call('workspace/team/preview', { project, flow: flow.id, goal: 'Fix it', revision: flow.revision, key: 'key-00001', ...ASSISTANT })
  const started = await host.call('workspace/team/start', { project, flow: flow.id, goal: 'Fix it', key: 'key-00001', ...ASSISTANT })
  assert.ok(started.run, JSON.stringify(started))
  const read = () => host.call('workspace/team/run/read', { id: started.id })
  const page = await read(), agent = page.steps[0]?.agent
  assert.deepEqual([agent?.name, agent?.agent, agent?.runs], ['Fake · Jane Doe', 'Fake Runtime', undefined])
  const row = async () => (await host.call('workspace/read', {})).items.find(item => item.id === started.id)
  assert.deepEqual((await row())?.team?.workers.map(worker => [worker.seat.name, worker.seat.agent]), [['Fake · Jane Doe', 'Fake Runtime']])
  for (const sent of [browserResult('workspace/team/run/read', page), browserResult('workspace/read', await host.call('workspace/read', {}))]) assert.doesNotMatch(JSON.stringify(sent), /Jane/)
  assert.equal(page.path?.[0]?.state, 'working')
  // Its seat blocks the card by hand and asks nothing: the step waits for the person, as it does on the desk.
  const run = await host.call('flow/execution', { run: started.run }) as FlowExecution
  const card = run.rounds[0]!.cards[0]!
  await host.call('team/intent', { room: started.id, id: card, action: 'block', reason: 'Which key do I use?' })
  assert.equal((await read()).path?.[0]?.state, 'waiting')
  // A usage limit gave its card to a replacement: the old seat waits for nobody.
  await seats!.closeId(run.rounds[0]!.seats[0] as Parameters<SeatBook['closeId']>[0], 'limit')
  assert.notEqual((await read()).path?.[0]?.state, 'waiting')
  // The account's own record cannot be read any more: it is an agent and no more, never the name typed for it.
  readable = false
  const unread = await read()
  assert.equal(unread.steps[0]?.agent?.agent, 'Agent')
  assert.doesNotMatch(JSON.stringify(browserResult('workspace/team/run/read', unread)), /Jane/)
})

test('the desk knows the name typed for an account, and says which agent it is', async t => {
  const second = runtimeId('fake-2'), account = new FakeRuntime({ id: second })
  Object.assign(account.info, { presentation: { ...account.info.presentation, name: 'Private Client' } })
  let readable = true
  const { host } = await desk(t, { runtime: account, accounts: { canAdd: () => false, isAccountRow: (info: RuntimeInfo) => info.id === second,
    slotOf: (info: RuntimeInfo) => readable ? { agent: runtimeId('fake'), home: null, removable: info.id === second, asksName: info.id === second } : null } as unknown as AccountFactory })
  assert.deepEqual(host.accountNames(), [{ typed: 'Private Client', agent: 'Fake Runtime 2' }])
  readable = false
  assert.deepEqual(host.accountNames(), [{ typed: 'Private Client', agent: 'Agent' }], 'an account whose record cannot be read is an agent and no more')
})

test('taking Start work or Read away, or closing the project, stops an assistant’s Flow before its Team is made', async t => {
  const { host, work, project, setTiers, pairAgain, setKind, closeLink, openLink } = await desk(t)
  const flows = await host.call('workspace/team/flows', { project, ...ASSISTANT })
  const { id: flow, revision } = flowNamed(flows)
  const before = (await host.call('app/mcpStarts/get', {})).remaining, web = join(work, 'web')
  await mkdir(web)
  // The last moment: the Run is journaled, and its Team is about to be kept.
  const { create } = GoalPlane.prototype
  let atLast: () => unknown = () => {}
  t.mock.method(GoalPlane.prototype, 'create', async function (this: GoalPlane, ...given: Parameters<typeof create>) {
    await atLast()
    return await create.apply(this, given)
  })
  let n = 0
  const start = async (then: () => unknown, who = ASSISTANT) => {
    const asked = { project, flow, goal: 'Fix the reconnect banner', key: `key-0000${++n}`, ...who }
    const preview = await host.call('workspace/team/preview', { ...asked, revision })
    assert.ok(!('code' in preview), JSON.stringify(preview))
    atLast = then
    const { goal: _goal, project: _project, flow: _flow, ...key } = asked
    return { started: await host.call('workspace/team/start', asked), receipt: () => host.call('workspace/team/receipt', key) }
  }
  for (const [why, then] of [
    ['Start work', () => setTiers(['read'])], ['Read', () => setTiers(['run'])], ['everything', () => setTiers([])],
    // Removed and let in again while its start was under way, with the same permissions: that is another pairing.
    ['the pairing', pairAgain],
    // Held as another kind by then, with the same permissions on its row: only an assistant starts through this door.
    ['the kind', () => setKind('phone')],
    // Another folder of its repository is still open: that is not the project the assistant was let work in.
    ['the folder', async () => { await host.call('workspace/open', { path: web }); await host.call('workspace/forget', { path: work }) }],
    ['the project', () => host.call('workspace/forget', { path: work })],
  ] as const) {
    const { started, receipt } = await start(then)
    assert.deepEqual([started.id, started.code], ['', 'failed'], `${why}: ${JSON.stringify(started)}`)
    setTiers(['read', 'run']); setKind('assistant')
    assert.equal((await receipt()).state, 'failed', why)
    assert.deepEqual(await host.call('goal/list', {}), [], why)
    assert.equal((await host.call('app/mcpStarts/get', {})).remaining, before, `${why}: the start is given back`)
    for (const run of await host.call('flow/executions', {})) assert.equal(run.state, 'stopped', why)
    if (why === 'the folder') {
      assert.deepEqual((await host.call('workspace/recent', {})).map(one => basename(one.path)), ['web'], 'and it is not opened again')
      await host.call('workspace/open', { path: work })
      await host.call('workspace/forget', { path: web })
    }
    if (why === 'the project') assert.deepEqual(await host.call('workspace/recent', {}), [], 'and it is not opened again')
  }
  await host.call('workspace/open', { path: work })
  const opened = async () => (await host.call('workspace/recent', {})).map(one => one.lastOpenedAt), last = await opened()
  const { started } = await start(() => {})
  assert.deepEqual(await opened(), last, 'an assistant’s start is not the person opening the project')
  assert.equal(started.code, undefined, JSON.stringify(started))
  assert.deepEqual((await host.call('goal/list', {})).map(one => String(one.goal.id)), [started.id])
  // The desktop is quitting, or Mobile was turned off: its connections close first. That is the reason given, and not
  // that the assistant may no longer start work, which it still may.
  const cut = await start(closeLink)
  assert.deepEqual([cut.started.id, cut.started.code, cut.started.problem], ['', 'failed', 'The computer closed its connections before this start finished. Nothing was started.'])
  openLink()
  assert.equal((await cut.receipt()).state, 'failed')
  // Start work alone, with Read taken away, is nothing.
  setTiers(['run'])
  assert.equal(((await host.call('workspace/team/flows', { project, ...ASSISTANT })) as { code?: string }).code, 'off')
})

test('a Flow is told to an assistant by its name and a word of its own, never by its file’s name', async t => {
  const { host, work, project } = await desk(t)
  await writeFile(join(work, '.harnessdesk', 'flows', '修复 横幅.yml'), FLOW.replace('Fix and check', '修复横幅'))
  await git(work, 'add', '.')
  await git(work, 'commit', '-q', '-m', 'second')
  const told = assistantResult('workspace/team/flows', await host.call('workspace/team/flows', { project, ...ASSISTANT }), ['read', 'run']) as { flows: { id: string; name: string; revision: string }[] }
  const flow = flowNamed(told, '修复横幅'), files = ['修复 横幅', 'fix-and-check']
  assert.equal(new Set(told.flows.map(one => one.id)).size, told.flows.length, 'each has its own')
  // The same word each time it is asked, whatever is edited, and one that opens nothing on a phone. A phone is told the file's, as before.
  assert.equal(flowNamed(await host.call('workspace/team/flows', { project, ...ASSISTANT }), '修复横幅').id, flow.id)
  await host.call('phone/starts/set', { revision: (await host.call('phone/starts/get', {})).revision, mayStart: true })
  assert.ok(files.every(id => told.flows.every(one => one.id !== id)))
  assert.ok((await host.call('workspace/team/flows', { project, ...PHONE })).flows.some(one => one.id === 'fix-and-check'))
  const answers: unknown[] = [await host.call('workspace/team/flows', { project, ...ASSISTANT })]
  // Asked for by its file's name it is not there, and the refusal does not say why.
  for (const id of files) {
    const refused = await host.call('workspace/team/preview', { project, flow: id, revision: flow.revision, goal: 'Fix it', key: 'key-00009', ...ASSISTANT })
    assert.equal((refused as { code?: string }).code, 'flowGone')
  }
  const asked = { project, flow: flow.id, goal: 'Fix the reconnect banner', key: 'key-00001', ...ASSISTANT }
  const preview = await host.call('workspace/team/preview', { ...asked, revision: flow.revision })
  assert.ok(!('code' in preview), JSON.stringify(preview))
  const started = await host.call('workspace/team/start', asked)
  assert.equal(started.code, undefined, JSON.stringify(started))
  answers.push(preview, started, await host.call('workspace/team/receipt', { key: 'key-00001', ...ASSISTANT }), await host.call('workspace/team/run/read', { id: started.id }))
  for (const file of files) assert.ok(!JSON.stringify(answers).includes(file), `${file} is in ${JSON.stringify(answers)}`)
})
