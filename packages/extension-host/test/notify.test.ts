import assert from 'node:assert/strict'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after as afterAll, test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

import type { PluginNote } from '@harnessdesk/cordis-host'
import type { ToolResult } from '@harnessdesk/protocol'

import { Hosts } from './hosts.js'

/**
 * `ctx.notify` from an installed plugin's own process: the note crosses to
 * the parent as `notify/send`, and the parent sends it for the process's own
 * plugin only, and only while the plugin holds `ui.phone` and names the
 * `notify` proposal in the manifest the person agreed to.
 */

const FIXTURES = fileURLToPath(new URL('./fixtures', import.meta.url))

const hosts = new Hosts()
afterAll(() => hosts.settle())

const text = (result: ToolResult): string => {
  assert.equal(result.ok, true, JSON.stringify(result))
  if (!result.ok) throw new Error('The tool did not run.')
  return (result.content[0] as { text: string }).text
}

const setup = async (t: TestContext, manifest: Record<string, unknown> = {}) => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-notify-'))
  const target = join(dir, 'plugins', 'noter')
  await cp(join(FIXTURES, 'plugin-noter'), target, { recursive: true })
  const path = join(target, 'harnessdesk.plugin.json')
  await writeFile(path, JSON.stringify({ ...JSON.parse(await readFile(path, 'utf8')), ...manifest }))
  const host = hosts.make('notify', { invokeTimeoutMs: 3000, env: { HARNESSDESK_PLUGINS: join(dir, 'plugins') }, proposedApiAllowed: () => true })
  t.after(async () => { await host.dispose(); await rm(dir, { recursive: true, force: true }) })
  const sent: { owner: string; note: PluginNote }[] = []
  host.setPluginNotes(async (owner, note) => {
    sent.push({ owner, note })
    return { status: 'sent' }
  })
  await host.loadInstalledPlugins()
  assert.equal(host.plugins().find((plugin) => plugin.identity.id === 'noter')?.state.type, 'active')
  const invoke = async (name: string, args: Record<string, unknown>) =>
    text(await host.invokeTool(host.list('tool').find((tool) => tool.name === name)!.id, args, {}))
  return { host, sent, note: (note: unknown) => invoke('note', { note }), raw: (params: unknown) => invoke('note_raw', { params }) }
}

test('a note crosses from the plugin\'s process and reaches the host under the plugin\'s own name', async (t) => {
  const f = await setup(t)
  assert.deepEqual(JSON.parse(await f.note({ title: 'Launch cut is ready', card: 'renders' })), { status: 'sent' })
  assert.deepEqual(f.sent, [{ owner: 'noter#installed', note: { title: 'Launch cut is ready', card: 'renders' } }])
})

test('a hand-written frame with odd params is refused by the parent, and nothing reaches the host', async (t) => {
  const f = await setup(t)
  for (const params of [null, 'Launch cut', { title: 42 }, { title: '' }, { title: 'x'.repeat(500) }, { title: 'Ready', card: '../../etc' }, { title: 'Ready', card: { name: 'renders' } }]) {
    assert.match(await f.raw(params), /"error"/, JSON.stringify(params))
  }
  assert.deepEqual(f.sent, [])
  // The frame names no plugin; whatever it claims, the note is the process's own plugin's.
  assert.match(await f.raw({ title: 'From someone else', plugin: 'arena', owner: 'arena#installed' }), /"status":"sent"/)
  assert.deepEqual(f.sent, [{ owner: 'noter#installed', note: { title: 'From someone else' } }])
})

test('without ui.phone, ctx.notify refuses and a hand-written frame is refused by the parent too', async (t) => {
  const f = await setup(t, { permissions: { ui: { contribute: true } } })
  assert.match(JSON.parse(await f.note({ title: 'Hello' })).refused, /cannot show cards on a phone/)
  assert.match(await f.raw({ title: 'Hello' }), /not granted notes on the phone/)
  assert.deepEqual(f.sent, [])
})

test('without the notify proposal, ctx.notify is absent and a hand-written frame is refused', async (t) => {
  const f = await setup(t, { proposedApi: [] })
  assert.match(JSON.parse(await f.note({ title: 'Hello' })).refused, /proposed API/)
  assert.match(await f.raw({ title: 'Hello' }), /Refused: .*notify/)
  assert.deepEqual(f.sent, [])
})
