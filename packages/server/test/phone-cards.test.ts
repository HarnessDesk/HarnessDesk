import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { PhoneSim } from '@harnessdesk/phone-link/sim'
import { PHONE_CARD_ASK_MS, PHONE_CARD_MEDIA_PIECE_BYTES, type ConsentMode, type ConsentRecordEntry, type PhoneTier, type PluginInstance, type WireNotification } from '@harnessdesk/protocol'
import { CommandConsent } from '../src/consent/commands.js'
import { Logger } from '../src/log.js'
import { dispatch, type HostContext } from '../src/methods/index.js'
import { PhoneCards, phoneButtonName } from '../src/phone-cards.js'
import { PHONE_POLICY, startPhoneLink } from '../src/phone-link.js'

// ------------------------------------------------------------ fixtures

type Contribution = Record<string, unknown>

const permissions = (phone: boolean) => ({
  workspace: { read: false, write: false }, shell: false, network: { hosts: [] }, agents: { invoke: false },
  ui: { contribute: true, phone },
})

const plugin = (id: string, contributions: (owner: string) => readonly Contribution[], options: {
  readonly phone?: boolean
  readonly enabled?: boolean
  readonly name?: string
  readonly actions?: PluginInstance['actions']
} = {}): PluginInstance => {
  const owner = `${id}#1`
  return {
    instanceId: owner,
    identity: { id, name: options.name ?? id, source: { type: 'local', path: 'plugins/' + id } },
    state: { type: 'active' },
    revision: 1,
    permissions: permissions(options.phone ?? true),
    injects: [], provides: [],
    contributions: contributions(owner),
    enabled: options.enabled ?? true,
    ...(options.actions ? { actions: options.actions } : {}),
  } as unknown as PluginInstance
}

let ids = 0
const panel = (owner: string, label: string, data: unknown, extra: Contribution = {}): Contribution => ({
  kind: 'ui', id: `ui-${ids++}`, owner, revision: 1, scope: { kind: 'global' }, slot: 'sidebar.panel', label, order: 0, component: 'hd.panel',
  data, surfaces: ['desk', 'phone'], ...extra,
})
const command = (owner: string, name: string, action?: string): Contribution => ({
  kind: 'command', id: `cmd-${ids++}`, owner, revision: 1, scope: { kind: 'global' }, name, description: name, ...(action ? { action } : {}),
})

const STOP = { id: 'stop-trading', sentence: 'Close every open position', undoable: false, audience: 'public', defaultMode: 'ask', fromNowOn: false } as const

const arena = (overrides: { readonly data?: unknown; readonly extra?: Contribution } = {}) => plugin('acme-arena', owner => [
  panel(owner, 'Arena today', overrides.data ?? {
    title: 'Arena · day 3 of 5',
    blocks: [
      { type: 'keyValue', entries: [{ label: 'Profit', value: '+4.2%' }] },
      { type: 'chart', kind: 'line', label: 'Profit', points: [{ value: 1 }, { value: 3 }] },
      { type: 'table', columns: [{ key: 'who', label: 'Entrant' }, { key: 'p', label: 'Profit' }, { key: 't', label: 'Trades' }, { key: 'x', label: 'Extra' }],
        rows: [{ who: 'Jane Doe', p: '+6.1%', t: '41', x: 'hidden' }] },
      { type: 'image', artifact: 'artifact:abc123', alt: 'Equity curve' },
      { type: 'actions', actions: [{ label: 'Refresh', command: 'refresh' }, { label: 'Stop all trading', command: 'stop-all' }] },
    ],
  }, overrides.extra),
  command(owner, 'refresh'),
  command(owner, 'stop-all', 'stop-trading'),
], { name: 'Arena', actions: [STOP] })

interface Fake {
  plugins: PluginInstance[]
  ran: { name: string; argument: string; owner: string }[]
  records: ConsentRecordEntry[]
  now: number
  recordFails: boolean
  /** While set, writing an answer down waits for it. */
  recordHold: Promise<void> | null
  artifacts: Map<string, { mimeType: string; bytes: Uint8Array; plugin: string }>
  cards: PhoneCards
  commands: CommandConsent
  mode: ConsentMode | undefined
}

const fake = (plugins: PluginInstance[] = [arena()]): Fake => {
  const f = { plugins, ran: [], records: [], now: 1_000_000, recordFails: false, artifacts: new Map() } as unknown as Fake
  f.artifacts.set('artifact:abc123', { mimeType: 'image/png', bytes: new Uint8Array(PHONE_CARD_MEDIA_PIECE_BYTES + 10).fill(7), plugin: 'acme-arena#1' })
  f.commands = new CommandConsent({
    targetFor: (name, _scope, owner) => {
      for (const plugin of f.plugins) {
        const command = plugin.contributions.find(entry => entry.kind === 'command' && entry.name === name && (owner === undefined || entry.owner === owner))
        if (command?.kind !== 'command') continue
        const action = plugin.actions?.find(action => action.id === command.action)
        return { command, plugin: plugin.identity.id, name: plugin.identity.name, ...(action ? { action } : {}) }
      }
      return undefined
    },
    run: async (command, argument) => {
      const owner = String(command.owner)
      const has = f.plugins.some(plugin => plugin.instanceId === owner && plugin.contributions.some(entry => entry.id === command.id))
      if (has) f.ran.push({ name: command.name, argument, owner })
      return has
    },
    projectOf: async scope => scope.sessionId ? '/work/acme' : null,
    modeFor: async () => f.mode,
    record: async entry => { if (f.recordHold) await f.recordHold; if (f.recordFails) throw new Error('disk full'); f.records.push(entry) },
    now: () => f.now,
  })
  f.cards = new PhoneCards({
    plugins: () => f.plugins,
    commands: f.commands,
    readArtifact: async ({ owner, reference, offset, length }) => {
      const found = f.artifacts.get(reference)
      if (!found || found.plugin !== owner) throw new Error(`No artifact ${reference}.`)
      const piece = found.bytes.subarray(offset, offset + length)
      return {
        facts: { id: reference.slice(9), reference, kind: 'image', name: 'curve.png', mimeType: found.mimeType, size: found.bytes.length, sha256: 'ab'.repeat(32),
          plugin: owner.split('#')[0]!, project: '/home/dev/acme', createdAt: 0 } as never,
        offset, data: Buffer.from(piece).toString('base64'),
      }
    },
    now: () => f.now,
  })
  return f
}

const codeOf = async (work: Promise<unknown>): Promise<string | null> => {
  try { await work; return null } catch (error) { return (error as { wireCode?: string }).wireCode ?? 'none' }
}

// ------------------------------------------------------------ the service

test('a phone panel of a plugin with the grant is listed, and read as the phone draws it', async () => {
  const f = fake()
  const list = await f.cards.list({})
  assert.equal(list.v, 1)
  assert.equal(list.blockSet, 1)
  assert.deepEqual(list.plugins.map(one => [one.plugin, one.name, one.cards.map(card => card.card)]), [['acme-arena', 'Arena', ['arena-today']]])
  const card = await f.cards.read({ plugin: 'acme-arena', card: 'arena-today' })
  assert.equal(card.title, 'Arena · day 3 of 5')
  assert.equal(card.omitted, 0)
  assert.deepEqual(card.blocks.map(block => block.type), ['keyValue', 'chart', 'table', 'media', 'actions'])
  const table = card.blocks[2] as Extract<typeof card.blocks[number], { type: 'table' }>
  assert.deepEqual(table.columns.map(column => column.label), ['Entrant', 'Profit', 'Trades'])
  assert.deepEqual(table.columns.map(column => column.key), ['c0', 'c1', 'c2'], 'the desk keys the columns')
  assert.deepEqual(table.rows, [{ c0: 'Jane Doe', c1: '+6.1%', c2: '41' }])
  assert.equal(table.moreColumns, 1)
  assert.equal(JSON.stringify(table.rows).includes('hidden'), false, 'a column past the third is not sent')
  const actions = card.blocks[4] as Extract<typeof card.blocks[number], { type: 'actions' }>
  assert.deepEqual(actions.actions, [
    { label: 'Refresh', button: phoneButtonName('refresh', ''), asks: false },
    { label: 'Stop all trading', button: phoneButtonName('stop-all', ''), asks: true },
  ])
  assert.equal(JSON.stringify(card).includes('stop-all'), false, 'a button carries no command')
  assert.equal(card.revision, list.plugins[0]!.cards[0]!.revision)
})

test('only a running, turned-on plugin that holds ui.phone shows cards, from panels that list the desk and the phone', async () => {
  const f = fake([
    arena(),
    plugin('no-grant', owner => [panel(owner, 'Quiet', { blocks: [] })], { phone: false }),
    plugin('turned-off', owner => [panel(owner, 'Off', { blocks: [] })], { enabled: false }),
    plugin('desk-only', owner => [panel(owner, 'Desk', { blocks: [] }, { surfaces: undefined })]),
    plugin('phone-only', owner => [panel(owner, 'Phone', { blocks: [] }, { surfaces: ['phone'] })]),
    plugin('not-a-panel', owner => [panel(owner, 'Odd', { blocks: [] }, { component: 'acme.widget' })]),
    plugin('twice', owner => [panel(owner, 'Same', { blocks: [{ type: 'markdown', text: 'first' }] }), panel(owner, 'Same', { blocks: [{ type: 'markdown', text: 'second' }] })]),
  ])
  const list = await f.cards.list({})
  assert.deepEqual(list.plugins.map(one => [one.plugin, one.cards.length]), [['acme-arena', 1], ['twice', 1]])
  const twice = await f.cards.read({ plugin: 'twice', card: 'same' })
  assert.deepEqual(twice.blocks, [{ type: 'markdown', text: 'first' }], 'a second panel with a card name already used is left out')
  for (const one of ['no-grant', 'turned-off', 'desk-only', 'phone-only', 'not-a-panel']) {
    assert.equal(await codeOf(f.cards.read({ plugin: one, card: one })), 'cardGone', one)
  }
})

test('a conversation-scoped phone panel is absent from the list and its card and media are gone', async () => {
  const f = fake([arena({ extra: { scope: { kind: 'session', sessionId: 'chat-a' } } })])
  const card = { plugin: 'acme-arena', card: 'arena-today' }
  const list = await f.cards.list({})
  const read = await codeOf(f.cards.read(card))
  const media = await codeOf(f.cards.media({ ...card, artifact: 'artifact:abc123', length: 1 }))
  assert.deepEqual({ plugins: list.plugins, read, media }, { plugins: [], read: 'cardGone', media: 'cardGone' })
})

test('a conversation-scoped panel cannot take the card name of a global panel', async () => {
  const f = fake([plugin('acme-arena', owner => [
    panel(owner, 'Conversation standings', { blocks: [] }, { card: 'standings', order: -1, scope: { kind: 'session', sessionId: 'chat-a' } }),
    panel(owner, 'Arena standings', { blocks: [] }, { card: 'standings' }),
  ])])
  const list = await f.cards.list({})
  const card = await f.cards.read({ plugin: 'acme-arena', card: 'standings' })
  assert.deepEqual(list.plugins.map(one => one.cards.map(({ card, label }) => [card, label])), [[['standings', 'Arena standings']]])
  assert.equal(card.label, 'Arena standings')
})

test('a card is read again on the desk: a desk-only block, an unknown block, odd data or a foreign button leaves it out', async () => {
  const getter = { blocks: [] as unknown[] }
  Object.defineProperty(getter, 'title', { enumerable: true, get() { throw new Error('boom') } })
  const cycle: Record<string, unknown> = { blocks: [] }
  ;(cycle['blocks'] as unknown[]).push(cycle)
  const hostile: readonly [string, unknown][] = [
    ['desk-only', { blocks: [{ type: 'code', code: 'x' }] }],
    ['unknown', { blocks: [{ type: 'iframe', src: 'https://acme.dev' }] }],
    ['getter', getter],
    ['cycle', cycle],
    ['nan', { blocks: [{ type: 'progress', label: 'x', fraction: Number.NaN }] }],
    ['string', 'not a panel'],
    ['huge', { blocks: [{ type: 'markdown', text: 'x'.repeat(70 * 1024) }] }],
    ['foreign', { blocks: [{ type: 'actions', actions: [{ label: 'Theirs', command: 'stop-all' }] }] }],
  ]
  const f = fake(hostile.map(([name, data]) => plugin(name, owner => [panel(owner, name, data)])))
  const list = await f.cards.list({})
  assert.deepEqual(list.plugins, [], 'no card from any of them')
  for (const [name] of hostile) assert.equal(await codeOf(f.cards.read({ plugin: name, card: name })), 'cardGone', name)
})

test('a field the phone does not know is never sent, and words are scrubbed as the phone\'s other text is', async () => {
  const f = fake([plugin('acme-notes', owner => [
    panel(owner, 'Notes', {
      title: 'Saved to /home/dev/acme/notes.txt',
      script: 'alert(1)',
      blocks: [
        { type: 'markdown', text: 'Mail dev@example.com about it', onClick: 'run()' },
        { type: 'list', items: [{ label: 'Open the books', done: true }, { label: 'Settle trades', done: false }, { label: 'A note' }] },
        { type: 'keyValue', entries: [{ label: 'Token', value: 'api_key=sk-12345678901234567890', style: 'red' }] }, // hd-secrets-ok: a lookalike the scrub must redact
      ],
    }),
  ])])
  const card = await f.cards.read({ plugin: 'acme-notes', card: 'notes' })
  const sent = JSON.stringify(card)
  for (const leak of ['script', 'alert', 'onClick', 'style', '/home/dev', 'dev@example.com', 'sk-1234']) assert.equal(sent.includes(leak), false, leak)
  assert.deepEqual(card.blocks[1], { type: 'list', items: [{ label: 'Open the books', done: true }, { label: 'Settle trades', done: false }, { label: 'A note' }] }, 'an open task stays one')
})

test('column keys the scrub would make alike stay apart: each cell stays under its own column', async () => {
  const f = fake([plugin('acme-arena', owner => [panel(owner, 'Arena today', { blocks: [
    { type: 'table', columns: [{ key: 'first@example.com', label: 'Revenue' }, { key: 'second@example.com', label: 'Cost' }, { key: '__proto__', label: 'Odd' }],
      rows: [{ 'first@example.com': '100', 'second@example.com': '20' }, { 'second@example.com': '7' }] },
  ] })], { name: 'Arena' })])
  const card = await f.cards.read({ plugin: 'acme-arena', card: 'arena-today' })
  const table = card.blocks[0] as Extract<typeof card.blocks[number], { type: 'table' }>
  assert.deepEqual(table.columns.map(column => [column.key, column.label]), [['c0', 'Revenue'], ['c1', 'Cost'], ['c2', 'Odd']])
  assert.deepEqual(table.rows, [{ c0: '100', c1: '20' }, { c1: '7' }])
  assert.equal(JSON.stringify(card).includes('example.com'), false, 'no key leaves the desk')
})

test('a phone that draws a newer set is sent the desk\'s own; one that says nothing draws the first', async () => {
  const f = fake()
  assert.equal((await f.cards.list({ blockSet: 7 })).blockSet, 1)
  assert.equal((await f.cards.read({ plugin: 'acme-arena', card: 'arena-today', blockSet: 7 })).blockSet, 1)
  assert.equal((await f.cards.read({ plugin: 'acme-arena', card: 'arena-today' })).blockSet, 1)
})

test('a press runs the plugin\'s own command, never another plugin\'s of the same name', async () => {
  const other = plugin('other', owner => [command(owner, 'refresh')])
  const f = fake([other, arena()])
  assert.deepEqual(await f.cards.press({ plugin: 'acme-arena', card: 'arena-today', button: phoneButtonName('refresh', '') }), { status: 'ran' })
  assert.deepEqual(f.ran, [{ name: 'refresh', argument: '', owner: 'acme-arena#1' }])
  assert.equal(await codeOf(f.cards.press({ plugin: 'acme-arena', card: 'arena-today', button: phoneButtonName('refresh', 'x') })), 'buttonGone')
  assert.equal(await codeOf(f.cards.press({ plugin: 'other', card: 'arena-today', button: phoneButtonName('refresh', '') })), 'cardGone')
})

test('command/run holds a declared step for one answer to the original call', async () => {
  const f = fake()
  const ctx = { commands: f.commands } as unknown as HostContext
  const params = { name: 'stop-all', argument: 'all', owner: 'acme-arena#1' }
  const { ask } = await dispatch(ctx, 'command/run', params)
  assert.deepEqual(f.ran, [], 'a request alone runs nothing')
  assert.ok(ask)
  assert.equal(await codeOf(f.cards.answer({ ask: ask.ask, yes: true })), 'askGone', 'the phone cannot answer a desk question')
  const other = await dispatch(ctx, 'command/run', { ...params, argument: 'one' })
  assert.ok(other.ask)
  assert.notEqual(other.ask.ask, ask.ask)
  assert.deepEqual(await dispatch(ctx, 'command/answer', { ask: other.ask.ask, yes: false }), { handled: true })
  assert.deepEqual(f.ran, [])
  assert.deepEqual(await dispatch(ctx, 'command/answer', { ask: ask.ask, yes: true }), { handled: true })
  assert.equal(await codeOf(dispatch(ctx, 'command/answer', { ask: ask.ask, yes: true })), 'askGone')
  assert.deepEqual(f.ran, [params])
  assert.deepEqual(f.records.map(entry => [entry.answer, entry.by]), [['no', 'person'], ['yes', 'person']])
})

test('command/run applies project policy before asking', async () => {
  for (const mode of ['off', 'observe', 'act'] as const) {
    const f = fake([arena()])
    f.plugins = f.plugins.map(plugin => ({ ...plugin, actions: [{ ...STOP, fromNowOn: true, undoable: true }] }))
    f.mode = mode
    const ctx = { commands: f.commands } as unknown as HostContext
    const result = await dispatch(ctx, 'command/run', { name: 'stop-all', argument: 'all', sessionId: 'chat' as never })
    assert.deepEqual(result, mode === 'act' ? { handled: true } : {
      handled: true, refusal: `This step is set to ${mode === 'off' ? 'Off' : 'Observe'} in this project.`,
    })
    assert.equal(f.ran.length, mode === 'act' ? 1 : 0)
    assert.deepEqual(f.records.map(entry => [entry.project, entry.mode, entry.by]), [['/work/acme', mode, 'policy']])
  }
})

test('a policy approval is checked again after it is recorded', async () => {
  const f = fake()
  f.plugins = f.plugins.map(plugin => ({ ...plugin, actions: [{ ...STOP, fromNowOn: true }] }))
  f.mode = 'act'
  const ctx = { commands: f.commands } as unknown as HostContext
  let release = () => {}
  f.recordHold = new Promise<void>(resolve => { release = resolve })
  const pending = dispatch(ctx, 'command/run', { name: 'stop-all', argument: 'all', sessionId: 'chat' as never })
  await new Promise(resolve => setImmediate(resolve))
  f.mode = 'off'
  f.recordHold = null
  release()
  await pending
  assert.deepEqual(f.ran, [])
  assert.deepEqual(f.records.map(entry => entry.answer), ['yes', 'withdrawn'])
})

test('a button whose command is a declared step asks first; a yes runs it, a no does not, and each answer is recorded', async () => {
  const f = fake()
  const button = phoneButtonName('stop-all', '')
  const pressed = await f.cards.press({ plugin: 'acme-arena', card: 'arena-today', button })
  assert.equal(pressed.status, 'ask')
  if (pressed.status !== 'ask') return
  assert.equal(pressed.ask.sentence, 'Close every open position')
  assert.equal(pressed.ask.undoable, false)
  assert.equal(pressed.ask.name, 'Arena')
  assert.equal(pressed.ask.expiresAt, f.now + PHONE_CARD_ASK_MS)
  assert.deepEqual(f.ran, [], 'nothing runs before the answer')
  const again = await f.cards.press({ plugin: 'acme-arena', card: 'arena-today', button })
  assert.equal(again.status === 'ask' && again.ask.ask, pressed.ask.ask, 'the same question, not a second one')

  assert.deepEqual(await f.cards.answer({ ask: pressed.ask.ask, yes: false }), { status: 'declined' })
  assert.deepEqual(f.ran, [])
  assert.equal(await codeOf(f.cards.answer({ ask: pressed.ask.ask, yes: true })), 'askGone', 'an answered question is gone')

  const second = await f.cards.press({ plugin: 'acme-arena', card: 'arena-today', button })
  if (second.status !== 'ask') return assert.fail('asked')
  assert.deepEqual(await f.cards.answer({ ask: second.ask.ask, yes: true }), { status: 'ran' })
  assert.deepEqual(f.ran, [{ name: 'stop-all', argument: '', owner: 'acme-arena#1' }])
  assert.deepEqual(f.records.map(entry => [entry.plugin, entry.action, entry.answer, entry.by]), [
    ['acme-arena', 'stop-trading', 'no', 'person'],
    ['acme-arena', 'stop-trading', 'yes', 'person'],
  ])
})

test('a question is to the step it showed: a button whose step changes under it withdraws the question', async () => {
  const PREVIEW = { id: 'preview-close', sentence: 'Preview closing every position', undoable: true, audience: 'public', defaultMode: 'ask', fromNowOn: false } as const
  const withStep = (action: string, actions: PluginInstance['actions']) => plugin('acme-arena', owner => [
    panel(owner, 'Arena today', { blocks: [{ type: 'actions', actions: [{ label: 'Go', command: 'go' }] }] }),
    command(owner, 'go', action),
  ], { name: 'Arena', actions })
  const f = fake([withStep('preview-close', [PREVIEW, STOP])])
  const button = phoneButtonName('go', '')
  const asked = await f.cards.press({ plugin: 'acme-arena', card: 'arena-today', button })
  assert.equal(asked.status === 'ask' && asked.ask.sentence, 'Preview closing every position')
  // The plugin rebuilds its commands: the same button now performs another declared step.
  f.plugins = [withStep('stop-trading', [PREVIEW, STOP])]
  assert.equal(await codeOf(f.cards.answer({ ask: asked.status === 'ask' ? asked.ask.ask : '', yes: true })), 'askGone')
  assert.deepEqual(f.ran, [], 'the yes to the preview never runs the other step')
  assert.equal(f.records.at(-1)?.answer, 'withdrawn')
  // Pressed again, the person is asked about the step it performs now.
  const again = await f.cards.press({ plugin: 'acme-arena', card: 'arena-today', button })
  assert.equal(again.status === 'ask' && again.ask.sentence, 'Close every open position')
  // A question waiting while the step's own sentence or undo changes is withdrawn too, and pressing asks anew.
  f.plugins = [withStep('stop-trading', [PREVIEW, { ...STOP, sentence: 'Close every position and withdraw the funds' }])]
  const renewed = await f.cards.press({ plugin: 'acme-arena', card: 'arena-today', button })
  assert.ok(renewed.status === 'ask' && again.status === 'ask' && renewed.ask.ask !== again.ask.ask)
  assert.equal(renewed.status === 'ask' && renewed.ask.sentence, 'Close every position and withdraw the funds')
  assert.equal(await codeOf(f.cards.answer({ ask: again.status === 'ask' ? again.ask.ask : '', yes: true })), 'askGone')
  assert.deepEqual(f.ran, [])
  assert.equal((await f.cards.answer({ ask: renewed.status === 'ask' ? renewed.ask.ask : '', yes: true })).status, 'ran')
  assert.deepEqual(f.ran, [{ name: 'go', argument: '', owner: 'acme-arena#1' }])
})

test('a button is the command a press runs: the first of its name with no conversation, as the plugin host picks it', async () => {
  // A global command that asks, then one of the same name for one conversation only that does not: a phone press has
  // no conversation, so it runs the first, and the card must say it asks.
  const f = fake([plugin('acme-arena', owner => [
    panel(owner, 'Arena today', { blocks: [{ type: 'actions', actions: [{ label: 'Stop all trading', command: 'stop-all' }] }] }),
    command(owner, 'stop-all', 'stop-trading'),
    { ...command(owner, 'stop-all'), scope: { kind: 'session', sessionId: 'chat-a' } },
  ], { name: 'Arena', actions: [STOP] })])
  const card = await f.cards.read({ plugin: 'acme-arena', card: 'arena-today' })
  const block = card.blocks.find(one => one.type === 'actions')
  assert.deepEqual(block?.type === 'actions' && block.actions.map(one => one.asks), [true])
  const pressed = await f.cards.press({ plugin: 'acme-arena', card: 'arena-today', button: phoneButtonName('stop-all', '') })
  assert.equal(pressed.status, 'ask')
  assert.deepEqual(f.ran, [])
  // A button whose command only a conversation has cannot run from a phone, so its card is not served.
  const g = fake([plugin('acme-arena', owner => [
    panel(owner, 'Arena today', { blocks: [{ type: 'actions', actions: [{ label: 'Refresh', command: 'refresh' }] }] }),
    { ...command(owner, 'refresh'), scope: { kind: 'session', sessionId: 'chat-a' } },
  ], { name: 'Arena' })])
  assert.deepEqual((await g.cards.list({})).plugins, [])
})

test('a yes is checked again once it is written down: a step or button that changed meanwhile runs nothing', async () => {
  for (const change of ['step', 'button'] as const) {
    const f = fake()
    const button = phoneButtonName('stop-all', '')
    const pressed = await f.cards.press({ plugin: 'acme-arena', card: 'arena-today', button })
    if (pressed.status !== 'ask') return assert.fail('asked')
    let release = () => {}
    f.recordHold = new Promise<void>(resolve => { release = resolve })
    const answering = f.cards.answer({ ask: pressed.ask.ask, yes: true })
    await new Promise(resolve => setImmediate(resolve))
    // While the yes is being written down, the plugin changes the step, or takes the button off the card.
    f.plugins = change === 'step'
      ? [plugin('acme-arena', owner => arena().contributions.map(one => ({ ...one, owner })) as never, { name: 'Arena', actions: [{ ...STOP, sentence: 'Close every position and withdraw the funds' }] })]
      : [arena({ data: { blocks: [{ type: 'actions', actions: [{ label: 'Refresh', command: 'refresh' }] }] } })]
    f.recordHold = null
    release()
    assert.equal(await codeOf(answering), 'askGone', change)
    assert.deepEqual(f.ran, [], `nothing runs after the ${change} changed`)
    assert.deepEqual(f.records.map(entry => entry.answer), ['yes', 'withdrawn'], change)
  }
})

test('a question nobody answers in time is a no, and a yes that cannot be recorded is not acted on', async () => {
  const f = fake()
  const button = phoneButtonName('stop-all', '')
  const pressed = await f.cards.press({ plugin: 'acme-arena', card: 'arena-today', button })
  if (pressed.status !== 'ask') return assert.fail('asked')
  f.now += PHONE_CARD_ASK_MS
  assert.equal(await codeOf(f.cards.answer({ ask: pressed.ask.ask, yes: true })), 'askGone')
  assert.deepEqual(f.records.map(entry => [entry.answer, entry.by]), [['no', 'deadline']])
  assert.deepEqual(f.ran, [])

  const next = await f.cards.press({ plugin: 'acme-arena', card: 'arena-today', button })
  if (next.status !== 'ask') return assert.fail('asked')
  f.recordFails = true
  await assert.rejects(f.cards.answer({ ask: next.ask.ask, yes: true }), /disk full/)
  assert.deepEqual(f.ran, [], 'not run without its record')
})

test('a plugin removed while its card is open takes the card, its media and its question with it', async () => {
  const f = fake()
  await f.cards.read({ plugin: 'acme-arena', card: 'arena-today' })
  const pressed = await f.cards.press({ plugin: 'acme-arena', card: 'arena-today', button: phoneButtonName('stop-all', '') })
  if (pressed.status !== 'ask') return assert.fail('asked')
  f.plugins = []
  assert.equal(await codeOf(f.cards.read({ plugin: 'acme-arena', card: 'arena-today' })), 'cardGone')
  assert.equal(await codeOf(f.cards.media({ plugin: 'acme-arena', card: 'arena-today', artifact: 'artifact:abc123' })), 'cardGone')
  assert.equal(await codeOf(f.cards.press({ plugin: 'acme-arena', card: 'arena-today', button: phoneButtonName('refresh', '') })), 'cardGone')
  assert.equal(await codeOf(f.cards.answer({ ask: pressed.ask.ask, yes: true })), 'askGone')
  assert.deepEqual(f.ran, [])
  assert.deepEqual(f.records.map(entry => [entry.answer, entry.by]), [['withdrawn', 'host']])
  assert.deepEqual((await f.cards.list({})).plugins, [])
})

test('the list withdraws the questions of a plugin that stopped', async () => {
  const f = fake()
  const pressed = await f.cards.press({ plugin: 'acme-arena', card: 'arena-today', button: phoneButtonName('stop-all', '') })
  if (pressed.status !== 'ask') return assert.fail('asked')
  f.plugins = [plugin('acme-arena', () => [], { enabled: false })]
  await f.cards.list({})
  assert.deepEqual(f.records.map(entry => [entry.answer, entry.by, entry.reason]), [['withdrawn', 'host', 'the plugin stopped']])
})

test('a question goes with its own card: taking that card away withdraws it, though the plugin shows another', async () => {
  const withCards = (cards: readonly string[]) => plugin('acme-arena', owner => [
    ...cards.map(label => panel(owner, label, { blocks: [{ type: 'actions', actions: [{ label: 'Stop all trading', command: 'stop-all' }] }] })),
    command(owner, 'stop-all', 'stop-trading'),
  ], { name: 'Arena', actions: [STOP] })
  const f = fake([withCards(['Arena today', 'Arena week'])])
  const button = phoneButtonName('stop-all', '')
  const pressed = await f.cards.press({ plugin: 'acme-arena', card: 'arena-today', button })
  if (pressed.status !== 'ask') return assert.fail('asked')
  // The card goes and comes back: the plugin still shows its other card the whole time.
  f.plugins = [withCards(['Arena week'])]
  await f.cards.list({})
  f.plugins = [withCards(['Arena today', 'Arena week'])]
  assert.equal(await codeOf(f.cards.answer({ ask: pressed.ask.ask, yes: true })), 'askGone')
  assert.deepEqual(f.ran, [], 'a card that came back does not bring the old question with it')
  assert.deepEqual(f.records.map(entry => [entry.answer, entry.by, entry.reason]), [['withdrawn', 'host', 'the card was taken away']])
  // A button that leaves its card withdraws its question the same way, with the card still shown.
  const again = await f.cards.press({ plugin: 'acme-arena', card: 'arena-week', button })
  if (again.status !== 'ask') return assert.fail('asked again')
  f.plugins = [plugin('acme-arena', owner => [
    panel(owner, 'Arena today', { blocks: [{ type: 'actions', actions: [{ label: 'Stop all trading', command: 'stop-all' }] }] }),
    panel(owner, 'Arena week', { blocks: [{ type: 'markdown', text: 'Closed for the week.' }] }),
    command(owner, 'stop-all', 'stop-trading'),
  ], { name: 'Arena', actions: [STOP] })]
  await f.cards.list({})
  assert.deepEqual(f.records.at(-1) && [f.records.at(-1)!.answer, f.records.at(-1)!.reason], ['withdrawn', 'the button left the card'])
})

test('a card is weighed as it is sent: button names, labels and titles count, and long words are cut', async () => {
  // Fifteen hundred short buttons: the plugin's data is under the limit, but each button sent as a name that says
  // whether it asks is heavier than the command it stands for.
  const buttons = Array.from({ length: 500 }, (_, index) => ({ label: `Button ${String(index).padStart(3, '0')}`, command: 'r' }))
  const heavy = plugin('acme-heavy', owner => [
    panel(owner, 'Heavy', { blocks: [0, 1, 2].map(() => ({ type: 'actions', actions: buttons })) }),
    command(owner, 'r'),
  ])
  const long = plugin('acme-long', owner => [
    panel(owner, 'L'.repeat(5000), { title: 'T'.repeat(5000), blocks: [{ type: 'markdown', text: 'Fine.' }] }, { card: 'long' }),
  ], { name: 'N'.repeat(5000) })
  const many = plugin('acme-many', owner => Array.from({ length: 20 }, (_, index) => panel(owner, `Card ${index}`, { blocks: [{ type: 'markdown', text: 'One.' }] }, { order: index })))
  const f = fake([heavy, long, many])
  const list = await f.cards.list({})
  assert.deepEqual(list.plugins.map(one => one.plugin), ['acme-long', 'acme-many'], 'the heavy card is left out')
  assert.equal(await codeOf(f.cards.read({ plugin: 'acme-heavy', card: 'heavy' })), 'cardGone')
  const shown = list.plugins[0]!
  assert.ok(shown.name.length <= 80 && shown.cards[0]!.label.length <= 80 && (shown.cards[0]!.title ?? '').length <= 120)
  const card = await f.cards.read({ plugin: 'acme-long', card: 'long' })
  assert.ok(card.name.length <= 80 && card.label.length <= 80 && (card.title ?? '').length <= 120)
  assert.deepEqual(list.plugins[1]!.cards.map(one => one.card), Array.from({ length: 16 }, (_, index) => `card-${index}`), 'a plugin shows its first sixteen')
  assert.ok(JSON.stringify(list).length < 64 * 1024)
})

test('media comes from the card\'s own artifacts, in bounded pieces, and only as the kind its block names', async () => {
  const f = fake()
  const facts = await f.cards.media({ plugin: 'acme-arena', card: 'arena-today', artifact: 'artifact:abc123' })
  assert.deepEqual({ ...facts }, { artifact: 'artifact:abc123', mimeType: 'image/png', size: PHONE_CARD_MEDIA_PIECE_BYTES + 10, sha256: 'ab'.repeat(32), offset: 0, data: '' })
  assert.equal(JSON.stringify(facts).includes('/home/dev'), false, 'no project path')
  const first = await f.cards.media({ plugin: 'acme-arena', card: 'arena-today', artifact: 'artifact:abc123', length: PHONE_CARD_MEDIA_PIECE_BYTES })
  assert.equal(Buffer.from(first.data, 'base64').length, PHONE_CARD_MEDIA_PIECE_BYTES)
  const rest = await f.cards.media({ plugin: 'acme-arena', card: 'arena-today', artifact: 'artifact:abc123', offset: PHONE_CARD_MEDIA_PIECE_BYTES, length: PHONE_CARD_MEDIA_PIECE_BYTES })
  assert.equal(Buffer.from(rest.data, 'base64').length, 10)
  assert.equal(await codeOf(f.cards.media({ plugin: 'acme-arena', card: 'arena-today', artifact: 'artifact:other' })), 'mediaGone', 'not on the card')
  f.artifacts.set('artifact:abc123', { mimeType: 'text/html', bytes: new Uint8Array(4), plugin: 'acme-arena#1' })
  assert.equal(await codeOf(f.cards.media({ plugin: 'acme-arena', card: 'arena-today', artifact: 'artifact:abc123', length: 4 })), 'mediaGone', 'an image block plays images only')
  f.artifacts.delete('artifact:abc123')
  assert.equal(await codeOf(f.cards.media({ plugin: 'acme-arena', card: 'arena-today', artifact: 'artifact:abc123' })), 'mediaGone', 'no longer kept')
})

test('a card\'s revision and changedAt move only when it does', async () => {
  const f = fake()
  const before = (await f.cards.list({})).plugins[0]!.cards[0]!
  f.now += 5000
  const same = (await f.cards.list({})).plugins[0]!.cards[0]!
  assert.deepEqual(same, before)
  f.plugins = [arena({ data: { title: 'Arena · day 4 of 5', blocks: [] } })]
  f.now += 5000
  const after = (await f.cards.list({})).plugins[0]!.cards[0]!
  assert.notEqual(after.revision, before.revision)
  assert.equal(after.changedAt, f.now)
})

// ------------------------------------------------------------ through the phone link

test('the policy gives reading cards the read tier, a press run and an answer the answer tier', () => {
  assert.deepEqual(['list', 'read', 'media', 'press', 'answer'].map(verb => PHONE_POLICY.methods[`phone/cards/${verb}`]), ['read', 'read', 'read', 'run', 'answer'])
  assert.equal(PHONE_POLICY.topics['cards'], 'read')
})

const door = async (f: Fake) => {
  const home = await mkdtemp(join(tmpdir(), 'hd-phone-cards-'))
  let broadcast: ((notification: WireNotification) => void) | null = null
  const ctx = { phoneCards: f.cards } as unknown as HostContext
  const host = {
    call: (method: string, params: unknown) => dispatch(ctx, method as never, params as never),
    addBroadcaster: (listener: (notification: WireNotification) => void) => { broadcast = listener; return () => { broadcast = null } },
    attachPhoneLink: () => {},
  }
  const running = await startPhoneLink(host as never, new Logger('test', { console: false }), { home, host: '127.0.0.1', includeLoopback: true, name: 'Test desk', cardsIntervalMs: 20 })
  const pair = async (tiers: readonly PhoneTier[]) => {
    const code = await running.control.pairing()
    const phone = await PhoneSim.fromCode(code.url)
    await phone.open(running.service.port, phone.offer!.deskPub)
    await phone.enroll(phone.offer!.enroll, 'Jane’s phone')
    for (let i = 0; i < 200 && running.control.state().pending.length === 0; i++) await new Promise(r => setTimeout(r, 10))
    running.control.allow(running.control.state().pending[0]!.id, tiers)
    await phone.next(m => m.t === 'enroll.ok')
    return phone
  }
  const changed = () => broadcast?.({ method: 'extension', params: { event: { type: 'plugin/removed', instanceId: 'acme-arena#1' } } } as never)
  return { pair, changed, done: async () => { await running.close(); await rm(home, { recursive: true, force: true }) } }
}

test('over the link: a phone that may only read cannot press or answer, and one that may run cannot answer', async () => {
  const f = fake()
  const d = await door(f)
  try {
    const reader = await d.pair(['read'])
    const list = await reader.request('phone/cards/list', { blockSet: 1 })
    assert.equal(list.ok, true, JSON.stringify(list))
    assert.equal(list.result.plugins[0].plugin, 'acme-arena')
    const card = await reader.request('phone/cards/read', { plugin: 'acme-arena', card: 'arena-today' })
    assert.equal(card.ok, true, JSON.stringify(card))
    const button = phoneButtonName('stop-all', '')
    assert.equal((await reader.request('phone/cards/press', { plugin: 'acme-arena', card: 'arena-today', button })).error.code, 'tierNotGranted')
    assert.equal((await reader.request('phone/cards/answer', { ask: 'x', yes: true })).error.code, 'tierNotGranted')
    reader.close()

    const runner = await d.pair(['read', 'run'])
    const pressed = await runner.request('phone/cards/press', { plugin: 'acme-arena', card: 'arena-today', button })
    assert.equal(pressed.ok, true, JSON.stringify(pressed))
    assert.equal(pressed.result.status, 'ask')
    assert.equal((await runner.request('phone/cards/answer', { ask: pressed.result.ask.ask, yes: true })).error.code, 'tierNotGranted')
    assert.deepEqual(f.ran, [])
    runner.close()

    const full = await d.pair(['read', 'run', 'answer'])
    const answered = await full.request('phone/cards/answer', { ask: pressed.result.ask.ask, yes: true })
    assert.equal(answered.ok, true, JSON.stringify(answered))
    assert.deepEqual(f.ran, [{ name: 'stop-all', argument: '', owner: 'acme-arena#1' }])
    full.close()
  } finally { await d.done() }
})

test('over the link: a refusal arrives as its code, and malformed requests are refused before any work', async () => {
  const f = fake()
  const d = await door(f)
  try {
    const phone = await d.pair(['read', 'run', 'answer'])
    assert.equal((await phone.request('phone/cards/read', { plugin: 'acme-arena', card: 'nothing-here' })).error.code, 'cardGone')
    assert.equal((await phone.request('phone/cards/press', { plugin: 'acme-arena', card: 'arena-today', button: '0'.repeat(16) })).error.code, 'buttonGone')
    assert.equal((await phone.request('phone/cards/answer', { ask: 'not-a-question', yes: true })).error.code, 'askGone')
    for (const [method, params] of [
      ['phone/cards/read', { plugin: 'acme-arena', card: 'Not A Name' }],
      ['phone/cards/read', { plugin: 'acme-arena', card: 'arena-today', extra: true }],
      ['phone/cards/press', { plugin: 'acme-arena', card: 'arena-today', button: 'stop-all' }],
      ['phone/cards/press', { plugin: 'acme-arena', card: 'arena-today', button: phoneButtonName('refresh', ''), command: 'stop-all' }],
      ['phone/cards/media', { plugin: 'acme-arena', card: 'arena-today', artifact: 'artifact:abc123', length: PHONE_CARD_MEDIA_PIECE_BYTES + 1 }],
      ['phone/cards/list', { blockSet: 0 }],
      ['phone/cards/answer', { ask: 'x', yes: 'yes' }],
    ] as const) {
      const reply = await phone.request(method, params)
      assert.equal(reply.ok, false, `${method} ${JSON.stringify(params)}`)
      assert.equal(reply.error.code, 'badRequest', `${method} ${JSON.stringify(params)}`)
    }
    assert.deepEqual(f.ran, [])
    phone.close()
  } finally { await d.done() }
})

test('over the link: a plugin change is said on the cards topic once, naming the plugin, and never its words', async () => {
  const f = fake()
  const d = await door(f)
  try {
    const phone = await d.pair(['read'])
    // The cards as they were when the link started are the baseline: a change that leaves them as they were says nothing.
    d.changed()
    await assert.rejects(phone.next(m => m.t === 'evt' && m.topic === 'cards', 200))
    // So the first change after the start is told, even when it takes the last card away.
    f.plugins = []
    for (let i = 0; i < 5; i++) d.changed()
    const gone = await phone.next(m => m.t === 'evt' && m.topic === 'cards')
    assert.deepEqual(gone.data, { v: 1, plugins: ['acme-arena'] }, 'many changes inside the second are said once')
    f.plugins = [arena()]
    d.changed()
    const back = await phone.next(m => m.t === 'evt' && m.topic === 'cards')
    assert.deepEqual(back.data, { v: 1, plugins: ['acme-arena'] })
    d.changed()
    await assert.rejects(phone.next(m => m.t === 'evt' && m.topic === 'cards', 200))
    phone.close()
  } finally { await d.done() }
})

test('Flow job rows carry only bounded Team and run attribution', async () => {
  const { cards } = fake()
  const job = { id: 'job_render', plugin: 'acme-arena', state: 'running', title: 'Export', createdAt: 1,
    project: '/home/dev/acme', artifacts: ['private bytes'], logs: ['private logs'],
    flow: { kind: 'job', operation: 'private operation', run: 'flow-1', role: 'render', card: 2 } }
  const rows = cards.jobRows([job as never], () => 'team-1')
  assert.deepEqual(rows?.rows[0]?.flow, { run: 'flow-1', team: 'team-1', role: 'render', card: 2 })
  const fixtures = JSON.parse(await readFile(new URL('../../../phone-link/test/fixtures/flow-consent.json', import.meta.url), 'utf8'))
  assert.deepEqual(rows, fixtures.jobRows)
  assert.doesNotMatch(JSON.stringify(rows), /home|private/)
  job.flow.run = '/home/dev/acme'
  assert.equal(cards.jobRows([job as never])?.rows[0]?.flow, undefined)
})
