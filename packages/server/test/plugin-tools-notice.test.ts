import assert from 'node:assert/strict'
import { realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { ExtensionKernel, type HarnessContext } from '@harnessdesk/cordis-host'
import type { AgentItem, SessionId } from '@harnessdesk/protocol'

import { Host, StateStore } from '../src/index.js'
import { PLUGIN_TOOLS_NOTICE, PLUGIN_TOOLS_NOTICE_KIND } from '../src/plugin-tools-notice.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { silent, until } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

/**
 * A plugin installed while a conversation is open, for an agent whose tool
 * list was fixed when its conversation opened: the conversation says, once,
 * that the new tools arrive in the next conversation — and a conversation
 * whose agent hears of the change itself is left alone.
 */

const rig = async (t: TestContext) => {
  const cwd = await realpath(tempDir('hd-tools-notice-project-'))
  const runtime = new FakeRuntime()
  const kernel = new ExtensionKernel()
  const host = new Host({ logger: silent, state: new StateStore(join(tempDir('hd-tools-notice-state-'), 'state.json')), extensions: kernel })
  host.register(runtime)
  t.after(async () => {
    await host.dispose()
    await kernel.dispose()
  })
  await host.start()
  await host.call('workspace/open', { path: cwd })
  const open = async () => (await host.call('session/create', { runtime: runtime.info.id, options: { cwd } })).id as SessionId
  const notes = (id: SessionId) => host.registry.get(runtime.info.id, id)!.session.turns
    .flatMap((turn) => turn.items)
    .filter((item): item is Extract<AgentItem, { type: 'notice' }> => item.type === 'notice' && item.kind === PLUGIN_TOOLS_NOTICE_KIND)
  const install = async (id: string, tool?: string) => {
    await kernel.load({
      manifest: { id, name: id },
      plugin: { name: id, inject: ['tools'], apply: (ctx: HarnessContext) => { if (tool) ctx.tools.register({ name: tool, description: '', inputSchema: { type: 'object' }, execute: () => 'ok' }) } },
    })
  }
  // The person says something and the agent answers: the conversation has moved on.
  const personTurn = async (id: SessionId) => {
    const turns = () => host.registry.get(runtime.info.id, id)!.session.turns
    const { turnId } = await host.call('turn/send', { runtime: runtime.info.id, sessionId: id, input: [{ type: 'text', text: 'Carry on.' }] })
    await until(() => turns().at(-1)?.id === turnId, 5_000, 'the person’s turn')
    runtime.sessions.get(id)!.answer('Done.')
    await until(() => turns().at(-1)?.status === 'completed', 5_000, 'the turn to end')
  }
  return { kernel, runtime, open, notes, install, personTurn }
}

const settle = (ms = 600) => new Promise((resolve) => setTimeout(resolve, ms))

test('a plugin installed while a conversation is open puts one note in it when its agent cannot be handed the new tools', async (t) => {
  const { runtime, open, notes, install, kernel, personTurn } = await rig(t)
  const fixed = await open()
  const keepsUp = await open()
  // The first agent took its tools as its conversation opened; the second
  // learns of a change by itself, so its runtime has nothing to answer.
  let unoffered: string[] = []
  runtime.sessions.get(fixed)!.unofferedTools = () => unoffered
  const sent: string[] = []
  runtime.onSend = (_live, text) => { sent.push(text) }
  const sends = () => sent.length

  unoffered = ['hd_late/wave']
  await install('late', 'wave')
  await until(() => notes(fixed).length === 1, 5_000, 'the note in the open conversation')
  assert.equal(notes(fixed)[0]!.text, PLUGIN_TOOLS_NOTICE)
  assert.equal(sends(), 0, 'a note for the person, not a turn for the agent')

  // Another change that leaves the same tool missing says nothing new.
  await install('quiet')
  await settle()
  assert.equal(notes(fixed).length, 1, 'said once for the tools it already named')

  // Another plugin straight after: the line still standing covers it.
  unoffered = ['hd_late/wave', 'hd_later/nod']
  await install('later', 'nod')
  await settle()
  assert.equal(notes(fixed).length, 1, 'nothing has happened since the line that says it')
  assert.equal(notes(fixed)[0]!.count, 1)

  // After the conversation has moved on, another plugin's tools are news again.
  await personTurn(fixed)
  unoffered = ['hd_late/wave', 'hd_later/nod', 'hd_last/bow']
  await install('last', 'bow')
  await until(() => notes(fixed).length === 2, 5_000, 'the note for the third plugin')

  // Back within what it was offered, a later install is told afresh.
  unoffered = []
  await kernel.unload('late')
  await kernel.unload('later')
  await kernel.unload('last')
  await settle()
  await personTurn(fixed)
  unoffered = ['hd_late/wave']
  await install('late', 'wave')
  await until(() => notes(fixed).length === 3, 5_000, 'the note after the conversation caught up')

  assert.deepEqual(notes(keepsUp), [], 'a conversation whose agent hears of the change is not told it')
  assert.equal(sends(), 2, 'only the person’s own two messages reached the agent')
})
