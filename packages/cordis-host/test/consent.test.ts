import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'

import { PLUGIN_ACTION_LIMITS, readPluginActions, runtimeId, sessionId, type ScopeQuery } from '@harnessdesk/protocol'

import {
  ConsentLedger,
  ExtensionKernel,
  parseManifest,
  setConsentPort,
  type ConsentAnswer,
  type ConsentQuestion,
  type ConsentResponse,
  type HarnessContext,
  type ToolConsent,
} from '../src/index.js'

/**
 * A plugin step that waits for a person reaches the plugin only with the
 * host's say: a single-use token the host issued for that call. These tests
 * hold the kernel to that, and to the manifest rule that a malformed list of
 * actions gives the plugin none.
 */

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 30))
const scope: ScopeQuery = { runtime: runtimeId('fixture'), sessionId: sessionId('s1'), workspaceRoot: '/work/acme' }

afterEach(() => setConsentPort(null))

const ACTIONS = [
  { id: 'upload-testing', sentence: 'Upload {build} of {app} to testing', undoable: true, audience: 'private', default: 'ask', fromNowOn: true },
  { id: 'release', sentence: 'Release {build} of {app} to everyone', undoable: false },
]

interface Loaded {
  readonly kernel: ExtensionKernel
  readonly ran: { name: string; consent: ToolConsent | undefined; args: unknown }[]
  readonly said: ConsentResponse[]
  readonly used: boolean[]
  context(): HarnessContext
  tool(name: string): Parameters<ExtensionKernel['invokeTool']>[0]
}

const load = async (): Promise<Loaded> => {
  const kernel = new ExtensionKernel()
  const ran: Loaded['ran'] = []
  const said: ConsentResponse[] = []
  const used: boolean[] = []
  let ctx: HarnessContext | undefined
  await kernel.load({
    manifest: { id: 'shipper', name: 'Shipper', actions: ACTIONS as never },
    plugin: {
      name: 'shipper',
      inject: ['tools', 'consent'],
      apply(context: HarnessContext) {
        ctx = context
        context.tools.register({
          name: 'upload', description: 'Uploads a build.', inputSchema: { type: 'object' }, action: 'upload-testing',
          execute: (args: unknown, _scope: ScopeQuery, consent?: ToolConsent) => {
            ran.push({ name: 'upload', consent, args })
            return consent?.mode === 'observe' ? 'would upload' : 'uploaded'
          },
        })
        context.tools.register({
          name: 'wipe', title: 'Wipe the cache', description: 'Asks every time.', inputSchema: { type: 'object' }, requiresApproval: true,
          execute: (args: unknown, _scope: ScopeQuery, consent?: ToolConsent) => {
            ran.push({ name: 'wipe', consent, args })
            return 'wiped'
          },
        })
        context.tools.register({
          name: 'mystery', description: 'Names an action the manifest lacks.', inputSchema: { type: 'object' }, action: 'not-declared',
          execute: () => {
            ran.push({ name: 'mystery', consent: undefined, args: null })
            return 'done'
          },
        })
        // Asks in the middle of its own work, and spends the token right before the irreversible part.
        context.tools.register({
          name: 'release', description: 'Releases a build.', inputSchema: { type: 'object' },
          execute: async (args: { build: string; deadline?: number; spend?: number; token?: string }) => {
            const answer = await context.consent.request({ action: 'release', details: { build: args.build, app: 'Notes' }, ...(args.deadline !== undefined ? { deadline: args.deadline } : {}) })
            said.push(answer)
            if (answer.token) for (let i = 0; i < (args.spend ?? 1); i += 1) used.push(await context.consent.use(answer.token))
            if (args.token !== undefined) used.push(await context.consent.use(args.token))
            return answer.answer
          },
        })
      },
    },
  })
  await settle()
  return {
    kernel, ran, said, used,
    context: () => ctx!,
    tool(name) {
      const found = kernel.list('tool').find((entry) => entry.name === name)
      assert.ok(found, `tool ${name}`)
      return found.id
    },
  }
}

const port = (decide: (question: ConsentQuestion) => ConsentAnswer | Promise<ConsentAnswer>) => {
  const asked: ConsentQuestion[] = []
  setConsentPort({ decide: async (question) => { asked.push(question); return decide(question) } })
  return asked
}

const text = (result: Awaited<ReturnType<ExtensionKernel['invokeTool']>>): string =>
  result.ok ? result.content.map((part) => part.type === 'text' ? part.text : '').join('\n') : `ERROR ${result.error}`

test('a gated tool is refused when nothing can ask the person, and its executor never runs', async (t) => {
  const { kernel, ran, tool } = await load()
  t.after(() => kernel.dispose())
  const result = await kernel.invokeTool(tool('upload'), { build: '42', app: 'Notes' }, scope)
  assert.equal(result.ok, false)
  assert.match(text(result), /waits for a person/)
  assert.deepEqual(ran, [])
})

test('the host decides each gated call with the declared sentence, filled from the call', async (t) => {
  const { kernel, ran, tool } = await load()
  t.after(() => kernel.dispose())
  const before = Date.now()
  const asked = port(() => ({ answer: 'yes', mode: 'ask' }))
  const result = await kernel.invokeTool(tool('upload'), { build: '42', app: 'Notes' }, scope)
  assert.equal(text(result), 'uploaded')
  assert.equal(asked.length, 1)
  assert.equal(asked[0]!.sentence, 'Upload 42 of Notes to testing')
  assert.equal(asked[0]!.action?.id, 'upload-testing')
  assert.equal(asked[0]!.plugin, 'shipper')
  assert.deepEqual(asked[0]!.details, [{ label: 'Build', value: '42' }, { label: 'App', value: 'Notes' }])
  // Unless the step names one, an unanswered question stands for 24 hours.
  assert.ok(asked[0]!.deadlineAt >= before + PLUGIN_ACTION_LIMITS.defaultWaitMs && asked[0]!.deadlineAt <= Date.now() + PLUGIN_ACTION_LIMITS.defaultWaitMs)
  assert.deepEqual(ran.map((entry) => [entry.name, entry.consent?.mode]), [['upload', 'act']])
})

test('each mode: off and no refuse, observe hands the executor a dry run, act goes ahead and says so', async (t) => {
  const { kernel, ran, tool } = await load()
  t.after(() => kernel.dispose())
  let answer: ConsentAnswer = { answer: 'no', mode: 'off', reason: 'Refused: Off in this project.' }
  port(() => answer)
  const off = await kernel.invokeTool(tool('upload'), { build: '1', app: 'Notes' }, scope)
  assert.equal(text(off), 'ERROR Refused: Off in this project.')
  assert.equal(ran.length, 0)

  answer = { answer: 'observe', mode: 'observe' }
  const observed = await kernel.invokeTool(tool('upload'), { build: '2', app: 'Notes' }, scope)
  assert.match(text(observed), /^would upload\nObserved, not done: Upload 2 of Notes to testing\./)
  assert.equal(ran.at(-1)!.consent?.mode, 'observe')

  answer = { answer: 'yes', mode: 'act' }
  const acted = await kernel.invokeTool(tool('upload'), { build: '3', app: 'Notes' }, scope)
  assert.match(text(acted), /^uploaded\nDone under this project’s policy \(Act\): Upload 3 of Notes to testing\./)
  assert.equal(ran.at(-1)!.consent?.mode, 'act')

  answer = { answer: 'yes', mode: 'ask' }
  assert.equal(text(await kernel.invokeTool(tool('upload'), { build: '4', app: 'Notes' }, scope)), 'uploaded', 'a person’s yes adds nothing to the result')
  assert.equal(ran.length, 3)
})

test('a tool that asks before every call, or names an action its manifest lacks, is asked about as an undeclared step', async (t) => {
  const { kernel, ran, tool } = await load()
  t.after(() => kernel.dispose())
  const asked = port(() => ({ answer: 'yes', mode: 'ask' }))
  assert.equal(text(await kernel.invokeTool(tool('wipe'), {}, scope)), 'wiped')
  assert.equal(asked[0]!.action, null)
  assert.equal(asked[0]!.sentence, 'Run Wipe the cache')
  assert.equal(text(await kernel.invokeTool(tool('mystery'), {}, scope)), 'done')
  assert.equal(asked[1]!.action, null)
  assert.equal(asked[1]!.named, 'not-declared')
  assert.equal(ran.length, 2)
})

test('a port that fails is a no, never a yes', async (t) => {
  const { kernel, ran, tool } = await load()
  t.after(() => kernel.dispose())
  setConsentPort({ decide: async () => { throw new Error('disk gone') } })
  const result = await kernel.invokeTool(tool('upload'), { build: '1', app: 'Notes' }, scope)
  assert.match(text(result), /^ERROR Refused: the step could not be put to the person \(disk gone\)/)
  assert.equal(ran.length, 0)
})

test('ctx.consent: a yes carries a token that spends once, for this plugin only; a forged one spends never', async (t) => {
  const { kernel, said, used, tool } = await load()
  t.after(() => kernel.dispose())
  const asked = port(() => ({ answer: 'yes', mode: 'ask' }))
  assert.equal(text(await kernel.invokeTool(tool('release'), { build: '7', spend: 2, token: 'hdc_forged' }, scope)), 'yes')
  assert.equal(asked[0]!.sentence, 'Release 7 of Notes to everyone')
  assert.equal(asked[0]!.action?.undoable, false)
  assert.equal(asked[0]!.scope.sessionId, scope.sessionId, 'asked in the calling conversation')
  assert.match(said[0]!.token ?? '', /^hdc_[A-Za-z0-9_-]{43}$/)
  assert.deepEqual(used, [true, false, false], 'used once, then reused, then forged')
})

test('ctx.consent: a no carries no token, and a deadline already gone is refused without asking', async (t) => {
  const { kernel, said, tool } = await load()
  t.after(() => kernel.dispose())
  const asked = port(() => ({ answer: 'no', mode: 'ask', reason: 'No answer by Fri 9:00 AM, so it was not done.' }))
  assert.equal(text(await kernel.invokeTool(tool('release'), { build: '7' }, scope)), 'no')
  assert.equal(said[0]!.token, undefined)
  assert.match(said[0]!.reason ?? '', /No answer by/)
  const named = Date.now() + 60_000
  await kernel.invokeTool(tool('release'), { build: '8', deadline: named }, scope)
  assert.equal(asked[1]!.deadlineAt, named, 'a named deadline is the one the person sees')
  await kernel.invokeTool(tool('release'), { build: '9', deadline: Date.now() - 1 }, scope)
  assert.equal(asked.length, 2, 'a past deadline never reaches the person')
  assert.match(said[2]!.reason ?? '', /deadline/)
})

test('ctx.consent asks only during one of the plugin’s own tool calls', async (t) => {
  const { kernel, context } = await load()
  t.after(() => kernel.dispose())
  const asked = port(() => ({ answer: 'yes', mode: 'ask' }))
  const answer = await context().consent.request({ action: 'release' })
  assert.equal(answer.answer, 'no')
  assert.equal(asked.length, 0)
})

test('the ledger redeems a token once, for its owner and target, before it expires', () => {
  let now = 1_000
  const ledger = new ConsentLedger(() => now)
  const grant = { owner: 'a', target: 'tool-1', answer: 'yes' as const, mode: 'ask' as const, action: null, sentence: 'x', details: [] }
  const token = ledger.issue(grant)
  assert.equal(ledger.redeem(token, 'b', 'tool-1'), null, 'another plugin cannot spend it')
  assert.equal(ledger.redeem(token, 'a', 'tool-2'), null, 'nor can it be spent on another call')
  assert.equal(ledger.redeem(token, 'a', 'tool-1')?.sentence, 'x')
  assert.equal(ledger.redeem(token, 'a', 'tool-1'), null, 'spent')
  assert.equal(ledger.redeem(undefined, 'a'), null)
  assert.equal(ledger.redeem(`hdc_${'A'.repeat(43)}`, 'a'), null, 'forged')
  const stale = ledger.issue(grant, 50)
  now += 50
  assert.equal(ledger.redeem(stale, 'a', 'tool-1'), null, 'expired')
  assert.equal(ledger.size, 0)
})

test('a manifest’s actions are read in full or not at all, and a lasting yes needs an action that allows one', () => {
  const read = (actions: unknown) => parseManifest({ id: 'p', name: 'P', main: './index.js', actions }, { directory: '/plugins/p', path: '/plugins/p/harnessdesk.plugin.json' } as never).manifest
  const good = read(ACTIONS)
  assert.equal(good.actionsProblem, undefined)
  const actions = readPluginActions(good.actions).actions
  assert.deepEqual(actions.map((action) => [action.id, action.audience, action.defaultMode, action.fromNowOn]), [
    ['upload-testing', 'private', 'ask', true],
    ['release', 'public', 'ask', false],
  ])
  // One thing wrong and the plugin has none — never a looser default.
  for (const broken of [
    [{ id: 'release', sentence: 'Release', undoable: false, colour: 'red' }],
    [{ id: 'release', sentence: 'Release' }],
    [{ id: 'Release!', sentence: 'Release', undoable: false }],
    [{ id: 'a', sentence: 'A', undoable: true }, { id: 'a', sentence: 'A again', undoable: true }],
    'release',
  ]) {
    const manifest = read(broken)
    assert.deepEqual(manifest.actions, [], JSON.stringify(broken))
    assert.ok(manifest.actionsProblem, JSON.stringify(broken))
  }
  // A public step that cannot be undone never gets a lasting yes, whatever it declares.
  const [risky] = readPluginActions([{ id: 'post', sentence: 'Post it', undoable: false, audience: 'public', default: 'act', fromNowOn: true }]).actions
  assert.equal(risky!.fromNowOn, false)
  assert.equal(risky!.defaultMode, 'ask', 'a default of Act it may not have is read as Ask')
  const [kept] = readPluginActions([{ id: 'archive', sentence: 'Archive it', undoable: true, default: 'act', fromNowOn: true }]).actions
  assert.equal(kept!.fromNowOn, true)
  assert.equal(kept!.defaultMode, 'act')
})
