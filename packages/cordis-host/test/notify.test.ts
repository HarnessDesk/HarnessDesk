import assert from 'node:assert/strict'
import { test } from 'node:test'

import { PHONE_NOTE_TITLE_CHARS } from '@harnessdesk/protocol'

import { cleanNote, ExtensionKernel, type HarnessContext, type PluginNote } from '../src/index.js'

/**
 * `ctx.notify`, the `notify` proposal: a note on the person's phone, which the
 * kernel checks and hands to the host's sender. The hour's cap, folding and
 * mutes are the host's (`packages/server/src/phone-notes.ts`).
 */

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 30))

const load = async (t: { after(fn: () => void): void }, manifest: Record<string, unknown> = {}) => {
  const kernel = new ExtensionKernel({ proposedApiAllowed: () => true })
  t.after(() => void kernel.dispose())
  const sent: { owner: string; note: PluginNote }[] = []
  kernel.setPluginNotes(async (owner, note) => {
    sent.push({ owner, note })
    return { status: sent.length > 3 ? 'folded' : 'sent' }
  })
  let context: HarnessContext | null = null
  let touched: string | null = null
  await kernel.load({
    manifest: { id: 'acme-studio', name: 'Video Studio', permissions: { ui: { contribute: true, phone: true } }, proposedApi: ['notify'], ...manifest },
    plugin: {
      name: 'acme-studio',
      apply(ctx: HarnessContext) {
        context = ctx
        try { void ctx.notify } catch (error) { touched = error instanceof Error ? error.message : String(error) }
      },
    } as never,
  })
  await settle()
  return { kernel, sent, context: () => context!, touched: () => touched }
}

const refusal = async (work: Promise<unknown>): Promise<string> => {
  try { await work } catch (error) { return error instanceof Error ? error.message : String(error) }
  return 'not refused'
}

test('a note reaches the host with the plugin as its owner, and the host says whether it was sent or folded', async (t) => {
  const { sent, context } = await load(t)
  assert.deepEqual(await context().notify({ title: 'Launch cut is ready', card: 'renders' }), { status: 'sent' })
  assert.deepEqual(sent, [{ owner: 'acme-studio#1', note: { title: 'Launch cut is ready', card: 'renders' } }])
  for (let i = 0; i < 3; i++) await context().notify({ title: `Render ${i}` })
  assert.deepEqual(await context().notify({ title: 'One more' }), { status: 'folded' })
})

test('ctx.notify is a proposed API: a plugin that does not name it has none', async (t) => {
  const { touched, sent } = await load(t, { proposedApi: [] })
  assert.equal(touched(), 'ctx.notify is a proposed API. Add "notify" to proposedApi in harnessdesk.plugin.json to use it.')
  assert.equal(sent.length, 0)
})

test('a plugin without ui.phone is refused, and nothing reaches the host', async (t) => {
  const { context, sent } = await load(t, { permissions: { ui: { contribute: true } } })
  assert.match(await refusal(context().notify({ title: 'Hello' })), /cannot show cards on a phone/)
  assert.equal(sent.length, 0)
})

test('odd notes from a hostile plugin are refused before the host sees them', async (t) => {
  const { context, sent } = await load(t)
  const odd: unknown[] = [
    undefined, null, 'Launch cut', 42, [], ['title'],
    {}, { title: '' }, { title: '   ' }, { title: 7 }, { title: { toString: () => 'x' } },
    { title: 'x'.repeat(PHONE_NOTE_TITLE_CHARS + 1) },
    { title: 'Ready', card: 'Not A Name' }, { title: 'Ready', card: '../renders' }, { title: 'Ready', card: 3 }, { title: 'Ready', card: 'a'.repeat(49) },
  ]
  for (const note of odd) {
    assert.notEqual(await refusal(context().notify(note as PluginNote)), 'not refused', JSON.stringify(note) ?? String(note))
  }
  assert.equal(sent.length, 0)
})

test('a title is one line, and nothing the plugin adds beside title and card is passed on', async (t) => {
  const { context, sent } = await load(t)
  await context().notify({ title: '  Launch\n cut\tis   ready ', card: 'renders', priority: 'urgent', sound: 'siren' } as never)
  assert.deepEqual(sent[0]?.note, { title: 'Launch cut is ready', card: 'renders' })
  assert.deepEqual(cleanNote({ title: 'Ready' }), { title: 'Ready' })
  assert.deepEqual(cleanNote({ title: 'x'.repeat(PHONE_NOTE_TITLE_CHARS) }), { title: 'x'.repeat(PHONE_NOTE_TITLE_CHARS) })
})

test('a desk that sends no notes refuses, and a stopped plugin\'s ctx.notify refuses too', async (t) => {
  const { kernel, context, sent } = await load(t)
  const kept = context().notify
  kernel.setPluginNotes(null)
  assert.match(await refusal(kept({ title: 'Hello' })), /sends no notes/)
  kernel.setPluginNotes(async () => ({ status: 'sent' }))
  await kernel.setEnabled('acme-studio', false)
  assert.match(await refusal(kept({ title: 'Hello' })), /stopped/)
  assert.equal(sent.length, 0)
})
