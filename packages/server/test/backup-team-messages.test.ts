import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'

import { ExtensionKernel } from '@harnessdesk/cordis-host'
import { filesPlugin } from '@harnessdesk/plugins'

import { evidenceDesk, makeRepo, type EvidenceDesk } from './fixtures/evidence-desk.js'

const backup = {
  kind: 'harnessdesk-backup',
  version: 1,
  hostVersion: '0.7.3',
  exportedAt: 1,
  agents: [],
  transcripts: [],
}

async function messageTeammate({ host, repo, runtime }: EvidenceDesk) {
  const { goal, board } = await host.call('goal/start', {
    root: repo.dir, sentence: 'Coordinate the work', checkout: 'shared',
  })
  assert.equal(goal.origin.kind, 'person')
  assert.equal(board.messaging, true)

  const seat = async (title: string) => {
    const card = await host.call('team/add', { room: goal.id, title })
    const session = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: repo.dir } })
    const address = { runtime: session.runtime, sessionId: session.id }
    await host.call('goal/assign', { goal: goal.id, card: card.id, session: address })
    return address
  }
  const sender = await seat('Write the change')
  const receiver = await seat('Review the change')
  const recipient = runtime.sessions.get(receiver.sessionId)
  assert.ok(recipient)
  assert.equal(recipient.busy, false)
  const to = host.teamPlane.nameOf(receiver.runtime, receiver.sessionId)
  assert.ok(to)

  const text = 'The change is ready for review.'
  const response = await host.teamPlane.send({ to, text }, sender)
  const { channel } = await host.call('team/state', { room: goal.id })
  const message = channel.find(entry => entry.kind === 'message' && entry.text === text)
  assert.ok(message?.kind === 'message', response)
  return { goal: goal.id, message, recipient }
}

test('a restored Team policy keeps a teammate idle until the person releases the message', async t => {
  const repo = await makeRepo('hd-backup-team-')
  const checkout = join(repo.dir, 'checkout')
  await repo.git('worktree', 'add', '--detach', checkout)
  const project = { ...repo, dir: checkout }
  const extensions = new ExtensionKernel()
  t.after(() => extensions.dispose())
  await extensions.load(filesPlugin)
  const first = await evidenceDesk(t, { extensions }, { stateDir: join(repo.dir, 'desk'), repo: project })

  const ordinary = await first.host.call('backup/import', { backup: { ...backup, preferences: { theme: 'dark' } } })
  assert.equal(ordinary.preferences, 1)
  const accepted = await messageTeammate(first)
  assert.equal(accepted.message.state, 'delivered')
  assert.equal(accepted.recipient.busy, true)
  accepted.recipient.finish()

  const team = { inboundDefault: 'hold' }
  const restored = await first.host.call('backup/import', { backup: {
    ...backup, preferences: { teamSettings: team, pluginSettings: { team, files: { maxBytes: 2_000 } } },
  } })
  assert.equal(restored.preferences, 2)

  const checkHeld = async (desk: EvidenceDesk) => {
    const { goal, message, recipient } = await messageTeammate(desk)
    assert.equal(message.state, 'held', 'the restored policy must hold the next message')
    assert.equal(recipient.busy, false, 'the held message must leave the recipient idle')
    await desk.host.call('team/deliver', { room: goal, entryId: message.id })
    assert.equal(recipient.busy, true, 'one release starts the turn')
    recipient.finish()
  }
  await checkHeld(first)
  const files = (await first.host.call('plugin/list', {})).find(entry => entry.identity.id === 'files')
  assert.equal(files?.config?.['maxBytes'], 2_000)

  const usedSessionIds = first.runtime.sessions.size
  await first.stop()
  const restarted = await evidenceDesk(t, {}, first)
  restarted.runtime.reserveSessionIds(usedSessionIds)
  await checkHeld(restarted)
})
