import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ExtensionKernel, setTeamEngine, type HarnessContext } from '@harnessdesk/cordis-host'
import { teamPlugin } from '@harnessdesk/plugins'

import { invokeForBridge } from '../src/tool-gateway.js'
import { evidenceDesk } from './fixtures/evidence-desk.js'

const NO_TEAM = 'This conversation is not on a Team. Continue without the board, or ask to join a Team.'

test('board attachments and the agent tool refuse in the same words after a conversation leaves its Team', async t => {
  const extensions = new ExtensionKernel()
  const { host, runtime, repo: { dir: root } } = await evidenceDesk(t, { extensions })
  setTeamEngine(host.teamPlane)
  t.after(async () => {
    await extensions.dispose()
    setTeamEngine(null)
  })
  await extensions.load(teamPlugin)
  await extensions.load({
    manifest: { id: 'board-fixture', name: 'Board fixture', permissions: { team: true } },
    plugin: {
      name: 'board-fixture',
      inject: ['context', 'team'],
      apply(ctx: HarnessContext) {
        ctx.context.register({
          label: 'Fixture board',
          chip: { description: 'Read the board through the plugin API.' },
          resolve: scope => ctx.team.board(scope),
        })
      },
    },
  })
  const session = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: root } })
  const scope = { runtime: runtime.info.id, sessionId: session.id }
  const chips = extensions.list('context', scope)
  const chip = chips.find(entry => entry.label === 'Team board')
  const thirdPartyChip = chips.find(entry => entry.label === 'Fixture board')
  const tool = extensions.list('tool', scope).find(entry => entry.name === 'list_intents')
  assert.ok(chip)
  assert.ok(thirdPartyChip)
  assert.ok(tool)

  const resolveBoard = () => host.call('context/resolve', { id: chip.id, ...scope })
  const resolveThirdPartyBoard = () => host.call('context/resolve', { id: thirdPartyChip.id, ...scope })
  const readBoard = () => invokeForBridge(
    extensions, new Map([['fake-caller', { ...scope, workspaceRoot: root }]]),
    { namespace: tool.namespace, name: tool.name, args: {}, caller: 'fake-caller' },
  )

  const { goal } = await host.call('goal/create', { root, sentence: 'Fixture Team', checkout: 'shared' })
  const card = await host.call('team/add', { room: goal.id, title: 'Check the fixture' })
  const seat = await host.call('goal/assign', { goal: goal.id, card: card.id, session: scope })
  assert.match((await resolveBoard()).text, /Check the fixture/)
  const failure = t.mock.method(host.teamPlane, 'board', async () => { throw new Error('The Team board could not be read.') })
  await assert.rejects(resolveBoard, /The Team board could not be read/)
  failure.mock.restore()

  await host.call('goal/release', { goal: goal.id, seat: seat.id })
  await assert.rejects(resolveThirdPartyBoard, { message: NO_TEAM })
  await assert.rejects(resolveBoard, { message: NO_TEAM })
  assert.deepEqual(await readBoard(), { ok: false, error: NO_TEAM })
})
