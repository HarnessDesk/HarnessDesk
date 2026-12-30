import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { canonicalTranscriptBody, itemId, reduceSession, runtimeId, sessionId, turnId, type Session, type WrapChoices } from '@harnessdesk/protocol'

import { Host } from '../src/host.js'
import { Logger } from '../src/log.js'
import { StateStore } from '../src/state.js'
import { TranscriptDatabase } from '../src/transcript-database.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { board, claimed, desk, person, review, settled, shipped, start, TASK, write } from './fixtures/flow-host-evidence.js'
import { silent } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

test('a wrapped writer and reviewer can replay their brief and steer after quitting', { timeout: 60_000 }, async t => {
  const conflicts: unknown[] = []
  t.mock.method(Logger.prototype, 'warn', (message: string, details: unknown) => {
    if (message === 'Conversation history pending' || message === 'The agent tells a conversation otherwise') conflicts.push(details)
  })
  const d = await desk(t, undefined, { beforeHost: async stateDir => {
    await writeFile(join(stateDir, 'agents', 'implementer', 'AGENT.md'),
      '---\nname: implementer\nceiling: edit\nanswers: [committed]\nproduces: [diff]\nprefer: [fake]\n---\nDo the writing.\n')
  } })
  const native = new Map<string, Session>()
  for (const runtime of d.runtimes) t.after(runtime.subscribe(event => {
    const id = event.type === 'session/started' ? event.session.id : 'sessionId' in event ? event.sessionId : undefined
    if (!id) return
    const key = `${runtime.info.id}:${id}`
    const previous = native.get(key)
    if (event.type === 'session/started') native.set(key, { ...event.session, runtime: runtime.info.id })
    else if (previous) native.set(key, reduceSession(previous, event))
  }))

  for (const runtime of d.runtimes) {
    runtime.onSend = (live, text, options) => {
      const active = native.get(`${runtime.info.id}:${live.id}`)!.turns.at(-1)!
      if (options?.recordAs === 'notice' && text.startsWith('Do the ')) {
        runtime.emit({ type: 'item/completed', sessionId: live.id, turnId: active.id,
          item: { type: 'toolCall', id: itemId('brief-tool'), tool: 'read', source: { kind: 'builtin' }, args: {},
            status: 'completed', result: [{ type: 'text', text: 'Example file.' }], startedAt: Date.now() } })
        // The live ACP adapter puts a steer accepted by the agent in its current turn.
        runtime.emit({ type: 'item/completed', sessionId: live.id, turnId: active.id,
          item: { type: 'userMessage', id: itemId('live-steer'), content: [{ type: 'text', text: 'Include a short summary.' }] } })
        runtime.emit({ type: 'item/completed', sessionId: live.id, turnId: active.id,
          item: { type: 'assistantMessage', id: itemId('reply-to-steer'), text: 'I will include that.' } })
      }
      live.finish()
    }
  }
  const flow = (await shipped(d, 'fix-and-review')).replace('messaging: board-only', 'messaging: members')
  const run = await start(d, flow, { work: TASK.task })
  const [writer] = await claimed(d, run.goal, 'writer', 1)
  const head = await write(d, writer!, 'Update the example', 'committed')
  const [reviewer] = await claimed(d, run.goal, 'reviewer', 1)
  await review(d, reviewer!, 'approve', head)
  await person(d, run.goal, 'referee', 'dropped')
  await settled(d, run.id)
  const choices: WrapChoices = { summary: 'Reviewed the example.', cards: (await board(d, run.goal)).map(card => ({ id: card.id, resolution: 'finished', reason: null })) }
  const preview = await d.host.call('goal/preview', { goal: run.goal, choices })
  const receipt = await d.host.call('goal/wrap', { goal: run.goal, stamp: preview.stamp, choices })
  assert.equal(receipt.answers.length, 2)
  assert.deepEqual(receipt.conversations, { archived: 2, stayed: 0 })

  // ACP replays the brief as input, starts a new turn at the steer, and
  // mints replay item IDs. Live observation times are not in its history.
  const copies = receipt.answers.map(({ session: address }) => {
    const held = native.get(`${address.runtime}:${address.sessionId}`)!
    const [first, ...rest] = held.turns
    assert.ok(first)
    assert.ok(rest.length > 0, 'the replay reuses the next turn number and shifts the later turns')
    const [brief, response, tool, steer, answer] = first.items
    assert.ok(brief?.type === 'notice' && response?.type === 'assistantMessage' && tool?.type === 'toolCall' &&
      steer?.type === 'userMessage' && answer?.type === 'assistantMessage')
    const replay: Session = { ...held, turns: [[brief, response, tool], [steer, answer], ...rest.map(turn => turn.items)].map((items, i) => ({
      id: turnId(`fake-turn-${i + 1}`), status: 'completed', items: items.map(item => {
        const { startedAt: _time, ...body } = item
        const promptId = itemId(`u-${i + 1}`)
        if (body.type === 'notice') return { type: 'userMessage', id: promptId, content: [{ type: 'text', text: body.text }] }
        if (body.type === 'userMessage') return { ...body, id: promptId }
        if (body.type === 'assistantMessage') return { ...body, id: itemId(`a-${i + 1}`) }
        return body
      }),
    })) }
    return { address: { runtime: runtimeId(address.runtime), sessionId: sessionId(address.sessionId) }, held, replay }
  })
  const scriptReplays = (runtimes: readonly FakeRuntime[]) => {
    for (const runtime of runtimes) {
      runtime.readSession = async id => {
        const { replay } = copies.find(copy => copy.address.runtime === runtime.info.id && copy.address.sessionId === id)!
        runtime.emit({ type: 'session/started', session: replay })
        return replay
      }
    }
  }
  /** The same turns, but for the line that says the agent tells them otherwise. */
  const sameTurns = (one: Pick<Session, 'turns'>, held: Pick<Session, 'turns'>) => canonicalTranscriptBody(one.turns.map(turn => ({ ...turn, items: turn.items.filter(item => item.id !== 'history-differs') }))).canonical === canonicalTranscriptBody(held.turns).canonical
  const said = (one: Session) => one.turns.flatMap(turn => turn.items).filter(item => item.id === 'history-differs').length
  const readBoth = async (host: Host) => {
    const shown = []
    for (const { address, held } of copies) {
      const session = await host.call('session/read', address)
      assert.equal(session.keptArchived, true)
      assert.ok(sameTurns(session, held),
        'the desk keeps the original turns and their items')
      shown.push(session.historyPending ?? false)
    }
    return shown
  }
  const quit = (host: Host) => host.dispose().then(() => null, (err: Error) => err.message)
  scriptReplays(d.runtimes)
  const beforeQuit = await readBoth(d.host)
  const firstQuit = await quit(d.host)

  const reopened = new Host({ logger: silent, state: new StateStore(join(d.stateDir, 'state.json')),
    builtinAgents: tempDir('hd-reopen-agents-'), catalogRefreshMs: 0 })
  t.after(() => reopened.dispose().catch(() => {}))
  const restarted = d.runtimes.map(runtime => new FakeRuntime({ id: runtime.info.id }))
  scriptReplays(restarted)
  for (const runtime of restarted) reopened.register(runtime)
  await reopened.start()
  const afterReopen = await readBoth(reopened)
  assert.deepEqual({ beforeQuit, firstQuit, afterReopen, conflicts }, {
    beforeQuit: [false, false], firstQuit: null, afterReopen: [false, false], conflicts: [],
  })

  const { address, held, replay } = copies[0]!
  const runtime = restarted.find(runtime => runtime.info.id === address.runtime)!
  const different: Session = { ...replay, turns: replay.turns.map(turn => ({ ...turn, items: turn.items.map(item =>
    item.type === 'assistantMessage' && item.id === itemId('a-2') ? { ...item, text: 'Different replayed answer.' } : item,
  ) })) }
  for (let i = 0; i < 2; i++) runtime.emit({ type: 'session/started', session: different })
  assert.deepEqual(await readBoth(reopened), [false, false], 'the chat goes on being saved')
  assert.equal(said(await reopened.call('session/read', address)), 1, 'and says once that the agent tells it otherwise')
  assert.deepEqual(conflicts, [{ reason: 'replay-conflict', ...address, kept: 'desk', differences: {
    deskTurns: held.turns.length, replayTurns: replay.turns.length, deskItems: { assistantMessage: 1 }, replayItems: { assistantMessage: 1 },
  } }])
  runtime.emit({ type: 'session/started', session: replay })
  assert.deepEqual(await readBoth(reopened), [false, false])
  assert.equal(await quit(reopened), null)

  const db = new TranscriptDatabase(join(d.stateDir, 'sessions.sqlite'))
  try {
    for (const { address, held } of copies) {
      const saved = db.read(address.runtime, address.sessionId)
      assert.ok(saved && sameTurns(saved, held),
        'the durable body keeps the original turns and their items')
    }
  } finally { db.close() }
})
