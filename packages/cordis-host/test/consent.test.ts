import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'

import { PLUGIN_ACTION_LIMITS, readPluginActions, runtimeId, sessionId, type ScopeQuery } from '@harnessdesk/protocol'

import {
  CONSENT_NOT_RECORDED,
  ConsentLedger,
  ExtensionKernel,
  manifestActionsProblem,
  parseManifest,
  setConsentPort,
  withToolCall,
  withToolCallSignal,
  type ConsentAnswer,
  toolConsentQuestion,
  type ConsentQuestion,
  type ConsentResponse,
  type ConsentSpend,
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
  /** Each spend: true or false, or the message a spend that could not go ahead threw. */
  readonly used: (boolean | string)[]
  context(): HarnessContext
  tool(name: string): Parameters<ExtensionKernel['invokeTool']>[0]
}

const load = async (): Promise<Loaded> => {
  const kernel = new ExtensionKernel({ proposedApiAllowed: () => true })
  const ran: Loaded['ran'] = []
  const said: ConsentResponse[] = []
  const used: (boolean | string)[] = []
  let ctx: HarnessContext | undefined
  await kernel.load({
    manifest: { id: 'shipper', name: 'Shipper', actions: ACTIONS as never, proposedApi: ['consent'] },
    plugin: {
      name: 'shipper',
      inject: ['tools'],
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
        // Asks in the middle of its own work, and spends the token right before the irreversible part — first on any
        // other steps it is told to try, in this same call, then on the step it asked about.
        const spend = async (token: string, step: { action: string; details?: Record<string, string> }): Promise<void> => {
          used.push(await context.consent.use(token, step).catch((error: unknown) => error instanceof Error ? error.message : String(error)))
        }
        context.tools.register({
          name: 'release', description: 'Releases a build.', inputSchema: { type: 'object' },
          execute: async (args: { build: string; deadline?: number; spend?: number; token?: string; tries?: { action: string; details?: Record<string, string> }[] }) => {
            const step = { action: 'release', details: { build: args.build, app: 'Notes' } }
            const answer = await context.consent.request({ ...step, ...(args.deadline !== undefined ? { deadline: args.deadline } : {}) })
            said.push(answer)
            if (answer.token) for (const other of args.tries ?? []) await spend(answer.token, other)
            if (answer.token) for (let i = 0; i < (args.spend ?? 1); i += 1) await spend(answer.token, step)
            if (args.token !== undefined) await spend(args.token, step)
            return answer.answer
          },
        })
        // Spends a token it is handed, on whatever step it names.
        context.tools.register({
          name: 'spend', description: 'Spends a token.', inputSchema: { type: 'object' },
          execute: async (args: { token: string; action: string; details?: Record<string, string> }) => {
            const ok = await context.consent.use(args.token, { action: args.action, ...(args.details ? { details: args.details } : {}) })
            used.push(ok)
            return String(ok)
          },
        })
        // Asks about anything it is told to, in whatever shape.
        context.tools.register({
          name: 'ask', description: 'Asks about a step.', inputSchema: { type: 'object' },
          execute: async (args: { request: unknown }) => {
            const answer = await context.consent.request(args.request as never)
            said.push(answer)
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

const port = (decide: (question: ConsentQuestion) => ConsentAnswer | Promise<ConsentAnswer>, spent: ConsentSpend[] = []) => {
  const asked: ConsentQuestion[] = []
  setConsentPort({ decide: async (question) => { asked.push(question); return decide(question) }, spent: async (spend) => { spent.push(spend) } })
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
  assert.equal(asked[0]!.sentence, 'Upload “42” of “Notes” to testing')
  assert.deepEqual(asked[0]!.parts, [{ text: 'Upload ' }, { name: 'build', value: '42' }, { text: ' of ' }, { name: 'app', value: 'Notes' }, { text: ' to testing' }])
  assert.equal(asked[0]!.action?.id, 'upload-testing')
  assert.equal(asked[0]!.plugin, 'shipper')
  assert.deepEqual(asked[0]!.details, [{ key: 'build', label: 'Build', value: '42' }, { key: 'app', label: 'App', value: 'Notes' }])
  // Unless the step names one, an unanswered question stands for 24 hours.
  const deadline = asked[0]?.deadlineAt
  assert.ok(deadline !== undefined && deadline >= before + PLUGIN_ACTION_LIMITS.defaultWaitMs && deadline <= Date.now() + PLUGIN_ACTION_LIMITS.defaultWaitMs)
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
  assert.match(text(observed), /^would upload\nSent to the plugin as a dry run \(`consent\.mode: observe`\): Upload “2” of “Notes” to testing\./)
  assert.equal(ran.at(-1)!.consent?.mode, 'observe')

  answer = { answer: 'yes', mode: 'act' }
  const acted = await kernel.invokeTool(tool('upload'), { build: '3', app: 'Notes' }, scope)
  assert.match(text(acted), /^uploaded\nDone under this project’s policy \(Act\): Upload “3” of “Notes” to testing\./)
  assert.equal(ran.at(-1)!.consent?.mode, 'act')

  answer = { answer: 'yes', mode: 'ask' }
  assert.equal(text(await kernel.invokeTool(tool('upload'), { build: '4', app: 'Notes' }, scope)), 'uploaded', 'a person’s yes adds nothing to the result')
  assert.equal(ran.length, 3)
})

test('a plugin step whose title starts with Run says the verb once', () => {
  const question = toolConsentQuestion({
    plugin: 'browser', pluginName: 'Browser', actions: [], tool: { name: 'browser_evaluate', title: 'Run page script' },
    args: {}, scope: {}, now: 0,
  })
  assert.ok('sentence' in question)
  assert.equal(question.sentence, 'Run page script')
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
  setConsentPort({ decide: async () => { throw new Error('disk gone') }, spent: async () => {} })
  const result = await kernel.invokeTool(tool('upload'), { build: '1', app: 'Notes' }, scope)
  assert.match(text(result), /^ERROR Refused: the step could not be put to the person \(disk gone\)/)
  assert.equal(ran.length, 0)
})

test('ctx.consent: a yes carries a token that spends once, for this plugin only; a forged one spends never', async (t) => {
  const { kernel, said, used, tool } = await load()
  t.after(() => kernel.dispose())
  const asked = port(() => ({ answer: 'yes', mode: 'ask' }))
  assert.equal(text(await kernel.invokeTool(tool('release'), { build: '7', spend: 2, token: 'hdc_forged' }, scope)), 'yes')
  assert.equal(asked[0]!.sentence, 'Release “7” of “Notes” to everyone')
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

test('ctx.consent is a proposed API: only a plugin that names it gets it, and a stopped plugin’s answers no', async (t) => {
  const unnamed = new ExtensionKernel({ proposedApiAllowed: () => true })
  t.after(() => unnamed.dispose())
  let touched = ''
  await unnamed.load({
    manifest: { id: 'quiet', name: 'Quiet', actions: ACTIONS as never },
    plugin: {
      name: 'quiet',
      apply(context: HarnessContext) {
        try { void context.consent } catch (error) { touched = error instanceof Error ? error.message : String(error) }
      },
    } as never,
  })
  assert.equal(touched, 'ctx.consent is a proposed API. Add "consent" to proposedApi in harnessdesk.plugin.json to use it.')

  const refused = new ExtensionKernel()
  t.after(() => refused.dispose())
  await refused.load({ manifest: { id: 'shipper', name: 'Shipper', actions: ACTIONS as never, proposedApi: ['consent'] }, plugin: { name: 'shipper', apply() {} } as never })
  assert.match((refused.plugins()[0]!.state as { message?: string }).message ?? '', /Allow proposed APIs/, 'a host that allows no proposals runs no plugin naming one')

  const { kernel, context, tool, said } = await load()
  t.after(() => kernel.dispose())
  const asked = port(() => ({ answer: 'yes', mode: 'ask' }))
  const kept = context().consent
  await kernel.setEnabled('shipper', false)
  assert.equal((await kept.request({ action: 'release' })).answer, 'no', 'the service it was given before it stopped')
  assert.equal(await kept.use('token', { action: 'release' }), false)
  await kernel.setEnabled('shipper', true)
  await settle()
  await kernel.invokeTool(tool('release'), { build: '7' }, scope)
  assert.equal(said.at(-1)?.answer, 'yes', 'started again, it is given a fresh one')
  assert.equal(asked.length, 1)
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
  // A token issued to one call is spent in that call or not at all.
  const asking = {}, other = {}
  const bound = ledger.issue({ ...grant, call: asking })
  assert.equal(ledger.redeem(bound, 'a', { target: 'tool-1', call: other }), null, 'another call')
  assert.equal(ledger.redeem(bound, 'a', { target: 'tool-1' }), null, 'no call at all')
  assert.equal(ledger.redeem(bound, 'a', { target: 'tool-1', call: asking })?.sentence, 'x')
  // Taken and handed back, it is good again, once.
  const back = ledger.issue({ ...grant, call: asking })
  ledger.take(back, 'a', { target: 'tool-1', call: asking })!.putBack()
  assert.equal(ledger.redeem(back, 'a', { target: 'tool-1', call: asking })?.sentence, 'x')
  assert.equal(ledger.redeem(back, 'a', { target: 'tool-1', call: asking }), null)
})

test('a manifest’s actions are read in full or not at all, and a lasting yes needs an action that allows one', () => {
  const read = (actions: unknown) => parseManifest({ id: 'p', name: 'P', main: './index.js', actions }, { directory: '/plugins/p', path: '/plugins/p/harnessdesk.plugin.json' } as never).manifest
  const good = read(ACTIONS)
  assert.equal(manifestActionsProblem(good), undefined)
  assert.equal('actionsProblem' in good, false, 'the reason is the host’s: it is kept beside the manifest, never on it')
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
    assert.ok(manifestActionsProblem(manifest), JSON.stringify(broken))
    assert.deepEqual(Object.keys(manifest).filter((key) => key.startsWith('actions')), ['actions'], JSON.stringify(broken))
  }
  // A public step that cannot be undone never gets a lasting yes, whatever it declares.
  const [risky] = readPluginActions([{ id: 'post', sentence: 'Post it', undoable: false, audience: 'public', default: 'act', fromNowOn: true }]).actions
  assert.equal(risky!.fromNowOn, false)
  assert.equal(risky!.defaultMode, 'ask', 'a default of Act it may not have is read as Ask')
  const [kept] = readPluginActions([{ id: 'archive', sentence: 'Archive it', undoable: true, default: 'act', fromNowOn: true }]).actions
  assert.equal(kept!.fromNowOn, true)
  assert.equal(kept!.defaultMode, 'act')
})

test('ctx.consent: a token spends only on the step it was given for — its action, every one of its details', async (t) => {
  const { kernel, used, tool } = await load()
  t.after(() => kernel.dispose())
  const spent: ConsentSpend[] = []
  port(() => ({ answer: 'yes', mode: 'ask' }), spent)
  // Two builds the card would show alike: the same length, the same first 200 characters, a different end.
  const head = 'b'.repeat(PLUGIN_ACTION_LIMITS.detailValueChars + 40)
  await kernel.invokeTool(tool('release'), {
    build: `${head}1`, spend: 2, tries: [
      { action: 'upload-testing', details: { build: `${head}1`, app: 'Notes' } },
      { action: 'release', details: { build: `${head}2`, app: 'Notes' } },
      { action: 'release', details: { build: `${head}1` } },
    ],
  }, scope)
  // None of those used it up: the step it was given for still can, once.
  assert.deepEqual(used, [false, false, false, true, false], 'another action, a value differing only past the cut, fewer details; then the step, once')
  assert.equal(spent.length, 1)
  assert.deepEqual(spent.map((one) => [one.plugin, one.action, one.scope.sessionId]), [['shipper', 'release', scope.sessionId]])
})

test('ctx.consent: a token is spent in the call that asked for it, never in another — even in the same conversation', async (t) => {
  const { kernel, said, used, tool } = await load()
  t.after(() => kernel.dispose())
  const spent: ConsentSpend[] = []
  port(() => ({ answer: 'yes', mode: 'ask' }), spent)
  await kernel.invokeTool(tool('release'), { build: '7', spend: 0 }, scope)
  const token = said[0]!.token!
  const step = { action: 'release', details: { build: '7', app: 'Notes' } }
  const elsewhere: ScopeQuery = { ...scope, sessionId: sessionId('s2') }
  assert.equal(text(await kernel.invokeTool(tool('spend'), { token, ...step }, scope)), 'false', 'another call in the same conversation')
  assert.equal(text(await kernel.invokeTool(tool('spend'), { token, ...step }, elsewhere)), 'false', 'another conversation')
  assert.deepEqual(used, [false, false])
  assert.equal(spent.length, 0)
})

test('ctx.consent: a spend the host cannot record is refused, and the token stays unspent', async (t) => {
  const { kernel, used, tool } = await load()
  t.after(() => kernel.dispose())
  const spent: ConsentSpend[] = []
  let failing = true
  setConsentPort({
    decide: async () => ({ answer: 'yes', mode: 'ask' }),
    spent: async (spend) => {
      if (failing) { failing = false; throw new Error('disk full') }
      spent.push(spend)
    },
  })
  await kernel.invokeTool(tool('release'), { build: '7', spend: 3 }, scope)
  assert.deepEqual(used, [CONSENT_NOT_RECORDED, true, false], 'refused while it cannot be recorded; then spent, once')
  assert.equal(spent.length, 1)
})

test('ctx.consent.use refuses a spend when Stop lands during its record write', async t => {
  const { kernel, used, tool } = await load()
  t.after(() => kernel.dispose())
  const stopped = new AbortController()
  let start = () => {}, finishWrite = () => {}
  const writing = new Promise<void>(resolve => { start = resolve })
  const written = new Promise<void>(resolve => { finishWrite = resolve })
  setConsentPort({
    decide: async () => ({ answer: 'yes', mode: 'ask' }),
    spent: async () => { start(); await written },
  })
  const pending = withToolCallSignal(stopped.signal, () => kernel.invokeTool(tool('release'), { build: '7' }, scope))
  await writing
  stopped.abort()
  finishWrite()
  await pending
  assert.deepEqual(used, [false])
})

test('a step too large to show in full is refused unasked: a gated call’s arguments, or a request’s details', async (t) => {
  const { kernel, ran, said, tool } = await load()
  t.after(() => kernel.dispose())
  const asked = port(() => ({ answer: 'yes', mode: 'ask' }))
  const huge = 'x'.repeat(PLUGIN_ACTION_LIMITS.shownBytes)
  assert.match(text(await kernel.invokeTool(tool('upload'), { build: huge, app: 'Notes' }, scope)), /^ERROR Refused: this step’s values are too large to show the person in full/)
  assert.equal(ran.length, 0)
  await kernel.invokeTool(tool('ask'), { request: { action: 'release', details: { build: huge } } }, scope)
  assert.equal(said[0]!.answer, 'no')
  assert.match(said[0]!.reason ?? '', /too large to show the person in full/)
  assert.equal(asked.length, 0)
})

test('a long value is shown short with the whole of it beside, and the question’s digest is of every character', async (t) => {
  const { kernel, tool } = await load()
  t.after(() => kernel.dispose())
  const asked = port(() => ({ answer: 'no', mode: 'ask', reason: 'Refused.' }))
  const head = 'b'.repeat(PLUGIN_ACTION_LIMITS.detailValueChars + 40)
  await kernel.invokeTool(tool('upload'), { build: `${head}1`, app: 'Notes\u202e' }, scope)
  await kernel.invokeTool(tool('upload'), { build: `${head}2`, app: 'Notes\u202e' }, scope)
  const [first, second] = asked
  const build = first!.details.find((detail) => detail.key === 'build')!
  assert.ok(build.value.length < head.length, 'the card shows it short')
  assert.equal(build.full, `${head}1`, 'and the whole of it on request')
  assert.equal(first!.details.find((detail) => detail.key === 'app')!.full, 'Notes\\u202e', 'nothing invisible left hidden')
  assert.equal(first!.details.find((detail) => detail.key === 'build')!.value, second!.details.find((detail) => detail.key === 'build')!.value, 'two that read alike on the card')
  assert.notEqual(first!.digest, second!.digest, 'are two steps')
})

test('the call’s card is told to its caller: the question carries how to say it is open', async (t) => {
  const { kernel, tool } = await load()
  t.after(() => kernel.dispose())
  const opened: boolean[] = []
  const asked = port((question) => { question.waiting?.(true); question.waiting?.(false); return { answer: 'yes', mode: 'ask' } })
  await withToolCall({ waiting: (open) => opened.push(open) }, () => kernel.invokeTool(tool('upload'), { build: '1', app: 'Notes' }, scope))
  await withToolCall({ waiting: (open) => opened.push(open) }, () => kernel.invokeTool(tool('release'), { build: '2' }, scope))
  assert.equal(asked.length, 2)
  assert.deepEqual(opened, [true, false, true, false], 'a gated call and a plugin asking partway through alike')
})

test('a call that is gone before the answer comes back runs nothing, and its question is withdrawn with it', async (t) => {
  const { kernel, ran, said, tool } = await load()
  t.after(() => kernel.dispose())
  const call = new AbortController()
  let seen: AbortSignal | undefined
  port(async (question) => {
    seen = question.signal
    call.abort()
    return { answer: 'yes', mode: 'ask' }
  })
  const result = await withToolCallSignal(call.signal, () => kernel.invokeTool(tool('upload'), { build: '1', app: 'Notes' }, scope))
  assert.match(text(result), /^ERROR Not done: the call was gone/)
  assert.equal(ran.length, 0)
  assert.ok(seen, 'the question carries the call’s life')
  // The same for a plugin asking mid-call: no token for nobody.
  const again = new AbortController()
  port(() => { again.abort(); return { answer: 'yes', mode: 'ask' } })
  await withToolCallSignal(again.signal, () => kernel.invokeTool(tool('release'), { build: '2' }, scope))
  assert.equal(said.at(-1)!.answer, 'no')
  assert.equal(said.at(-1)!.token, undefined)
})

test('ctx.consent refuses a step it cannot show in full: a name too long, or details that are not plain values', async (t) => {
  const { kernel, said, tool } = await load()
  t.after(() => kernel.dispose())
  const asked = port(() => ({ answer: 'yes', mode: 'ask' }))
  await kernel.invokeTool(tool('ask'), { request: { action: 'x'.repeat(PLUGIN_ACTION_LIMITS.namedChars + 1) } }, scope)
  await kernel.invokeTool(tool('ask'), { request: { action: 'release', details: { build: { nested: true } } } }, scope)
  await kernel.invokeTool(tool('ask'), { request: { action: 'release', details: ['7'] } }, scope)
  assert.equal(asked.length, 0)
  assert.deepEqual(said.map((one) => one.answer), ['no', 'no', 'no'])
  assert.match(said[0]!.reason ?? '', /1 to 80 characters/)
  // An undeclared name within bounds is asked, as a value, never as the plugin's own words.
  await kernel.invokeTool(tool('ask'), { request: { action: 'tidy up' } }, scope)
  assert.equal(asked[0]!.sentence, 'Take the step “tidy up”')
  assert.equal(asked[0]!.named, 'tidy up')
})

test('the facts for a gated call follow the tool’s own parameter order and show every argument', async (t) => {
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  await kernel.load({
    manifest: { id: 'poster', name: 'Poster', actions: [{ id: 'post', sentence: 'Post to {channel}', undoable: true }] as never },
    plugin: {
      name: 'poster', inject: ['tools'],
      apply(context: HarnessContext) {
        context.tools.register({
          name: 'post', description: 'Posts.', action: 'post',
          inputSchema: { type: 'object', properties: { channel: { type: 'string' }, text: { type: 'string' }, attachments: { type: 'array' } } },
          execute: () => 'posted',
        })
      },
    },
  })
  await settle()
  const asked = port(() => ({ answer: 'yes', mode: 'ask' }))
  const id = kernel.list('tool').find((entry) => entry.name === 'post')!.id
  await kernel.invokeTool(id, { zz: 1, attachments: ['a.png'], text: 'hello', channel: 'news' }, scope)
  assert.deepEqual(asked[0]!.details.map((detail) => [detail.key, detail.value]), [
    ['channel', 'news'], ['text', 'hello'], ['attachments', '["a.png"]'], ['zz', '1'],
  ])
})
