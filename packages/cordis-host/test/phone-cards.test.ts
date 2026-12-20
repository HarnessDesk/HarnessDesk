import assert from 'node:assert/strict'
import { test } from 'node:test'

import { describePermissions, NO_PERMISSIONS, permissionHint, PHONE_CARD_MAX_BYTES, PHONE_CARDS_LINE, phoneCardForSet, phoneCardOf } from '@harnessdesk/protocol'

import { ExtensionKernel, PANEL_BLOCKS, readPermissions } from '../src/index.js'

/**
 * A panel marked for the phone, at the moment the plugin registers it: the
 * kernel reads it as a card with the protocol's one reading, and refuses it
 * to the plugin with the reason when a phone could not draw it. The host
 * reads it again before it serves a card (`packages/server`).
 */

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 60))

type Registered = { readonly surfaces?: readonly string[]; readonly card?: string; readonly data?: unknown }

/** Loads a plugin that registers one panel, and reports what was registered or what was thrown. */
const register = async (
  t: { after(fn: () => void): void },
  spec: Record<string, unknown>,
  permissions: Record<string, unknown> = { ui: { contribute: true, phone: true } },
): Promise<{ readonly panel: Registered | undefined; readonly error: string | null }> => {
  const kernel = new ExtensionKernel()
  t.after(() => void kernel.dispose())
  let error: string | null = null
  await kernel.load({
    manifest: { id: 'acme-arena', name: 'Arena', permissions },
    plugin: {
      name: 'acme-arena',
      inject: ['ui'],
      apply(ctx: any) {
        try {
          ctx.ui.register({ slot: 'sidebar.panel', label: 'Arena today', component: 'hd.panel', ...spec })
        } catch (thrown) {
          error = thrown instanceof Error ? thrown.message : String(thrown)
        }
      },
    },
  })
  await settle()
  return { panel: kernel.list('ui')[0] as Registered | undefined, error }
}

const { keyValue, chart, table, actions, progress, media, markdown, list } = PANEL_BLOCKS

test('a panel that lists the phone is registered with its card name, and its blocks are left as written', async (t) => {
  const blocks = [
    keyValue({ Profit: '+4.2%', 'Open positions': 12 }),
    chart({ kind: 'line', label: 'Profit', points: [0, 1.5, 4.2] }),
    table({ columns: ['Entrant', 'Profit'], rows: [['Jane Doe', '+6.1%']] }),
    actions([{ label: 'Stop all trading', command: 'stop-all' }]),
  ]
  const { panel, error } = await register(t, { surfaces: ['desk', 'phone'], data: { title: 'Arena · day 3 of 5', blocks } })
  assert.equal(error, null)
  assert.deepEqual(panel?.surfaces, ['desk', 'phone'])
  assert.equal(panel?.card, 'arena-today', 'the label, written as a card name')
  assert.deepEqual((panel?.data as { blocks: unknown }).blocks, blocks)
})

test('a panel that leaves the phone out is a desk panel, with no surfaces on it', async (t) => {
  const { panel, error } = await register(t, { data: { blocks: [markdown('Hello')] } })
  assert.equal(error, null)
  assert.equal(panel?.surfaces, undefined)
  assert.equal(panel?.card, undefined)
})

test('refusals: each names what a phone could not draw', async (t) => {
  const cases: readonly [string, Record<string, unknown>, RegExp, Record<string, unknown>?][] = [
    ['missing permission', { surfaces: ['desk', 'phone'], data: { blocks: [] } }, /ui\.phone/, { ui: { contribute: true } }],
    ['unknown block', { surfaces: ['desk', 'phone'], data: { blocks: [{ type: 'hologram' }] } }, /"hologram" block, which is not one a phone card can hold/],
    ['desk-only block', { surfaces: ['desk', 'phone'], data: { blocks: [{ type: 'code', text: 'x' }] } }, /code block, which is drawn on the desk only/],
    ['a job button', { surfaces: ['desk', 'phone'], data: { blocks: [{ type: 'actions', actions: [{ label: 'Render', job: 'render' }] }] } }, /starts a job/],
    ['too large', { surfaces: ['desk', 'phone'], data: { blocks: [markdown('x'.repeat(PHONE_CARD_MAX_BYTES))] } }, /over the 64 KB a phone card may weigh/],
    ['phone without desk', { surfaces: ['phone'], data: { blocks: [] } }, /must list 'desk'/],
    ['a surface no one knows', { surfaces: ['desk', 'watch'], data: { blocks: [] } }, /surfaces lists where a panel is drawn/],
    ['not a panel', { surfaces: ['desk', 'phone'], component: 'acme.widget', data: { blocks: [] } }, /only an hd\.panel can/],
    ['a bad card name', { surfaces: ['desk', 'phone'], card: 'Not A Name', data: { blocks: [] } }, /is not a card name/],
  ]
  for (const [name, spec, reason, permissions] of cases) {
    const { panel, error } = await register(t, spec, permissions)
    assert.match(error ?? '', reason, name)
    assert.equal(panel, undefined, `${name}: nothing was registered`)
  }
})

test('a card name the plugin gives is kept', async (t) => {
  const { panel, error } = await register(t, { surfaces: ['desk', 'phone'], card: 'renders', data: { blocks: [progress({ label: 'Launch cut', fraction: 0.42, value: '42%' })] } })
  assert.equal(error, null)
  assert.equal(panel?.card, 'renders')
})

test('the block calls write the JSON a panel holds, absent options left out', () => {
  assert.deepEqual(keyValue({ Profit: '+4.2%', Open: 12 }), { type: 'keyValue', entries: [{ label: 'Profit', value: '+4.2%' }, { label: 'Open', value: '12' }] })
  assert.deepEqual(list(['One', { label: 'Two', done: true, hint: 'today' }]), { type: 'list', items: [{ label: 'One' }, { label: 'Two', hint: 'today', done: true }] })
  // An item not yet done is a task still open, not a plain bullet: false is kept, on the desk and on the phone.
  const open = list([{ label: 'Pending step', done: false }])
  assert.deepEqual(open, { type: 'list', items: [{ label: 'Pending step', done: false }] })
  const card = phoneCardOf({ blocks: [open] })
  assert.ok(card.ok)
  assert.deepEqual(card.body.blocks, [{ type: 'list', items: [{ label: 'Pending step', done: false }] }])
  assert.deepEqual(table({ columns: ['A', { key: 'b', label: 'B', align: 'end' }], rows: [['1', 2], { A: 'x', b: 'y' }] }), {
    type: 'table',
    columns: [{ key: 'A', label: 'A' }, { key: 'b', label: 'B', align: 'end' }],
    rows: [{ A: '1', b: '2' }, { A: 'x', b: 'y' }],
  })
  assert.deepEqual(progress({ label: 'Render', fraction: null }), { type: 'progress', label: 'Render', fraction: null })
  assert.deepEqual(chart({ kind: 'bar', label: 'Runs', points: [1, { value: 2, label: 'Tue' }] }), { type: 'chart', kind: 'bar', label: 'Runs', points: [{ value: 1 }, { value: 2, label: 'Tue' }] })
  assert.deepEqual(media({ artifact: 'artifact:a1', alt: 'The cut' }), { type: 'image', artifact: 'artifact:a1', alt: 'The cut' })
  assert.deepEqual(media({ artifact: 'artifact:v1', kind: 'video', caption: '0:30' }), { type: 'video', artifact: 'artifact:v1', caption: '0:30' })
  assert.ok(Object.isFrozen(PANEL_BLOCKS))
})

test('ui.phone is read from the manifest and said once on the install sheet, with its hint', () => {
  assert.equal(readPermissions({ ui: { contribute: true, phone: true } }).ui.phone, true)
  assert.equal(readPermissions({ ui: { contribute: true, phone: 'yes' } }).ui.phone, undefined, 'anything but true is no')
  const lines = describePermissions({ ...NO_PERMISSIONS, ui: { contribute: true, phone: true } })
  assert.ok(lines.includes(PHONE_CARDS_LINE))
  assert.equal(PHONE_CARDS_LINE, 'Show cards on your phone')
  assert.match(permissionHint(PHONE_CARDS_LINE) ?? '', /You can mute it there/)
  assert.ok(!describePermissions({ ...NO_PERMISSIONS, ui: { contribute: true } }).includes(PHONE_CARDS_LINE), 'shown only when the manifest asks')
})

test('a hostile panel: odd data is refused with a reason, never thrown, and nothing unnamed reaches the card', () => {
  const getter = { get blocks(): never { throw new Error('boom') } }
  const cycle: Record<string, unknown> = { blocks: [] }
  ;(cycle['blocks'] as unknown[]).push(cycle)
  const odd: readonly unknown[] = [
    null, 'text', [], { blocks: 'none' }, getter, cycle,
    { blocks: [{ type: 'progress', label: 'x', fraction: Number.NaN }] },
    { blocks: [{ type: 'progress', label: 'x', fraction: 2 }] },
    { blocks: [{ type: 'chart', kind: 'pie', label: 'x', points: [] }] },
    { blocks: [{ type: 'chart', kind: 'line', label: 'x', points: [{ value: Number.POSITIVE_INFINITY }] }] },
    { blocks: [{ type: 'keyValue', entries: [{ label: 1, value: 'x' }] }] },
    { blocks: [{ type: 'image', artifact: 'https://acme.dev/a.png' }] },
    { blocks: Array.from({ length: 65 }, () => ({ type: 'markdown', text: 'x' })) },
    { blocks: [{ type: 'list', items: Array.from({ length: 501 }, () => ({ label: 'x' })) }] },
    { blocks: [{ type: { toString: () => 'markdown' } }] },
  ]
  for (const [index, data] of odd.entries()) {
    const read = phoneCardOf(data)
    assert.equal(read.ok, false, `odd value ${index}`)
    assert.ok(read.ok === false && read.reason.length > 0)
  }
  const extra = phoneCardOf({
    title: 'Arena',
    script: 'alert(1)',
    blocks: [
      { type: 'markdown', text: 'Hi', onClick: 'x', __proto__: { polluted: true } },
      { type: 'table', columns: [{ key: 'a', label: 'A' }, { key: 'b', label: 'B' }, { key: 'c', label: 'C' }, { key: 'd', label: 'D' }], rows: [{ a: '1', d: '4', e: '5' }] },
      { type: 'actions', actions: [{ label: 'Go', command: 'go', href: 'https://acme.dev' }] },
    ],
  })
  assert.ok(extra.ok)
  assert.deepEqual(extra.body, {
    title: 'Arena',
    blocks: [
      { type: 'markdown', text: 'Hi' },
      { type: 'table', columns: [{ key: 'a', label: 'A' }, { key: 'b', label: 'B' }, { key: 'c', label: 'C' }], rows: [{ a: '1' }], moreColumns: 1 },
      { type: 'actions', actions: [{ label: 'Go', command: 'go' }] },
    ],
  })
})

test('a button must name one of the plugin\'s own commands when the commands are known', () => {
  const data = { blocks: [actions([{ label: 'Stop', command: 'stop-all' }])] }
  assert.ok(phoneCardOf(data, { commands: new Set(['stop-all']) }).ok)
  const other = phoneCardOf(data, { commands: new Set(['refresh']) })
  assert.equal(other.ok, false)
  assert.match(other.ok === false ? other.reason : '', /names \/stop-all, which is not one of this plugin's commands/)
})

test('a phone that draws an older block set is sent the blocks it draws and told how many it is not', () => {
  const read = phoneCardOf({ blocks: [markdown('Hi'), progress({ label: 'x', fraction: 0.5 })] })
  assert.ok(read.ok)
  assert.deepEqual(phoneCardForSet(read.body, 1).omitted, 0)
  assert.deepEqual(phoneCardForSet(read.body, undefined).blocks.length, 2, 'a phone that says nothing draws the first set')
  assert.deepEqual(phoneCardForSet(read.body, 0).omitted, 0, 'an impossible set reads as the first')
})

test('a plugin reaches the block calls as ctx.ui.blocks', async (t) => {
  const kernel = new ExtensionKernel()
  t.after(() => void kernel.dispose())
  let seen: unknown
  await kernel.load({
    manifest: { id: 'acme-blocks', name: 'Blocks', permissions: { ui: { contribute: true } } },
    plugin: {
      name: 'acme-blocks',
      inject: ['ui'],
      apply(ctx: any) {
        seen = ctx.ui.blocks.markdown('Hi')
        ctx.ui.register({ slot: 'sidebar.panel', label: 'Blocks', component: 'hd.panel', data: { blocks: [ctx.ui.blocks.progress({ label: 'x', fraction: 1 })] } })
      },
    },
  })
  await settle()
  assert.deepEqual(seen, { type: 'markdown', text: 'Hi' })
  assert.equal(kernel.list('ui').length, 1)
})

test('a command keeps the declared action it names, and a run can name whose command it is', async (t) => {
  const kernel = new ExtensionKernel({ trusted: ['acme-one', 'acme-two'] })
  t.after(() => void kernel.dispose())
  const ran: string[] = []
  for (const id of ['acme-one', 'acme-two']) {
    await kernel.load({
      manifest: { id, name: id },
      plugin: {
        name: id,
        inject: ['commands'],
        apply(ctx: any) {
          ctx.commands.register({ name: 'stop-all', description: 'Stop', action: id === 'acme-one' ? 'stop-trading' : '', run: () => { ran.push(id) } })
        },
      },
    })
  }
  await settle()
  const commands = kernel.list('command') as readonly { owner: unknown; action?: string }[]
  assert.deepEqual(commands.map((entry) => entry.action), ['stop-trading', undefined], 'an empty action is none')
  const second = String(commands[1]!.owner)
  assert.equal(await kernel.runCommand('stop-all', '', {}, second), true)
  assert.deepEqual(ran, ['acme-two'], 'the named plugin\'s command ran, not the first of that name')
  assert.equal(await kernel.runCommand('stop-all', '', {}, 'acme-three#1'), false, 'a plugin with no such command runs nothing')
  assert.deepEqual(ran, ['acme-two'])
})
