import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import type { GoalView, Session, TeamState } from '@harnessdesk/protocol'

import { documentOf, goalFile } from '../src/goals/store.js'
import { evidenceDesk, until } from './fixtures/evidence-desk.js'

async function busySeat(t: TestContext) {
  const desk = await evidenceDesk(t)
  const { host, runtime } = desk
  const checkout = join(desk.stateDir, 'work')
  await desk.repo.git('worktree', 'add', '-b', 'review', checkout)
  await host.call('workspace/open', { path: checkout })
  const view = await host.call('goal/create', { root: desk.repo.dir, sentence: 'Review the changes' }) as GoalView
  const room = view.goal.id
  const session = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: checkout } }) as Session
  const to = { runtime: session.runtime, sessionId: session.id }
  const card = await host.call('team/add', { room, title: 'Review the changes once' }) as { id: number }
  await host.call('goal/assign', { goal: room, card: card.id, session: to })
  const live = runtime.sessions.get(session.id)!
  await live.send([{ type: 'text', text: 'Finish the current task.' }])
  const post = (text: string, on = host) => on.call('team/post', { room, to, text })
  const messages = async (on = host) => {
    const board = await on.call('team/state', { room }) as TeamState
    return board.channel.filter(entry => entry.kind === 'message')
  }
  return { ...desk, room, live, session, to, post, messages }
}

test('a Team restart keeps the receiving conversation for work the Seat may already have taken', async t => {
  const desk = await busySeat(t)
  const accepted = 'Review the changes once.'
  const unsent = 'Check the release notes.'
  await desk.post(accepted)
  await desk.post(unsent)
  assert.deepEqual((await desk.messages()).map(row => row.state), ['queued', 'queued'])

  const inputs: string[] = []
  const send = desk.live.send.bind(desk.live)
  desk.runtime.onSend = (_session, text) => { inputs.push(text) }
  // Stop at the crash boundary: the agent has taken the input, and the host
  // will never receive the acknowledgement from this send.
  desk.live.send = async input => {
    await send(input)
    return new Promise(() => {})
  }
  desk.live.finish()
  await until(() => inputs.includes(accepted) ? true : null, 'the Seat to take the first queued message')
  assert.deepEqual(inputs, [accepted])
  await desk.stop()

  const file = join(desk.stateDir, 'goals', goalFile(desk.room))
  const document = documentOf(JSON.parse(await readFile(file, 'utf8')))
  const waiting = document.board.channel.find(row => row.kind === 'message' && row.text === unsent)
  assert.ok(waiting?.kind === 'message')
  const older = { ...waiting, id: 'older-message', text: 'Review the earlier draft.', deliveryStarted: undefined }
  await writeFile(file, JSON.stringify({ ...document, board: { ...document.board, channel: [...document.board.channel, older] } }))

  const restarted = await evidenceDesk(t, {}, desk)
  restarted.runtime.onSend = (_session, text) => { inputs.push(text) }
  restarted.runtime.history.push(desk.session)
  const [first, second, beforeReceipts] = await desk.messages(restarted.host)
  assert.match(first?.reason ?? '', /delivery was not confirmed/i)
  assert.equal(first?.to?.runtime, desk.to.runtime)
  assert.equal(first?.to?.sessionId, desk.to.sessionId)
  assert.equal(second?.state, 'refused')
  assert.match(second?.reason ?? '', /restarted before the message was delivered/)
  assert.match(beforeReceipts?.reason ?? '', /delivery was not confirmed/i)

  await restarted.host.call('session/resume', desk.to)
  await desk.post(unsent, restarted.host)
  const reopened = restarted.runtime.sessions.get(desk.session.id)!
  reopened.finish()
  const messages = await desk.messages(restarted.host)
  assert.equal(messages.at(-1)?.state, 'delivered')
  assert.deepEqual(inputs, [accepted, unsent], 'only the message the person chose to send again reaches the Seat')
})

test('a busy Team Seat takes a queued instruction once when its turn ends', async t => {
  const desk = await busySeat(t)
  const inputs: string[] = []
  desk.runtime.onSend = (_session, text) => { inputs.push(text) }
  const text = 'Review the changes once.'
  await desk.post(text)
  assert.deepEqual((await desk.messages()).map(row => row.state), ['queued'])
  assert.deepEqual(inputs, [])
  desk.live.finish()
  await until(async () => (await desk.messages())[0]?.state === 'delivered' ? true : null, 'the Team delivery receipt')
  desk.live.finish()
  assert.deepEqual(inputs, [text])
})
