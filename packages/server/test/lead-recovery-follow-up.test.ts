import assert from 'node:assert/strict'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { runtimeId, sessionId } from '@harnessdesk/protocol'
import { until } from './fixtures/evidence-desk.js'
import { FakeRuntime, FakeSession } from './fixtures/fake-runtime.js'
import { after, handleOf, rig, signIn } from './fixtures/lead-recovery-rig.js'

test('an unconfirmed queued Lead follow-up stays readable and needs a fresh send', async t => {
  const r = await rig(t), created = await r.start()
  const target = { runtime: r.runtime.info.id, sessionId: sessionId(created.id.slice(created.id.indexOf(':') + 1)) }
  const session = r.runtime.sessions.get(String(target.sessionId))!
  const followUp = 'Preserve  these words.\nAnd this line.'
  const reply = { method: 'lead/chat/send', params: { id: created.id, text: followUp } } as const
  assert.deepEqual(await r.execute(reply), { queued: true })
  const record = r.host.registry.get(target.runtime, target.sessionId)!
  const waiting = record.queue.messages[0]!
  const attachments = ['Reference image', 'sketch.png', 'requirements.md', 'Review changes'] as const
  await r.host.call('turn/queue/update', { ...target, id: waiting.id, input: [
    ...waiting.input,
    { type: 'image', url: 'https://example.com/reference.png', name: attachments[0] },
    { type: 'localImage', path: join(r.repo.dir, attachments[1]) },
    { type: 'mention', path: join(r.repo.dir, attachments[2]), name: attachments[2] },
    { type: 'skill', path: join(r.repo.dir, 'SKILL.md'), name: attachments[3] },
  ] })

  const send = session.send.bind(session)
  let attempts = 0
  t.mock.method(session, 'send', async (...args: Parameters<typeof send>) => {
    if (args[0].some(part => part.type === 'text' && part.text.includes(followUp)) && ++attempts === 1) {
      // Delivery may already have happened even though neither an echo nor a receipt reached the host.
      throw new Error('Synthetic lost send confirmation')
    }
    return send(...args)
  })
  r.host.registry.pauseQueue(record, 'Waiting for explicit delivery')
  session.finish('The first turn finished')
  await r.host.call('turn/queue/flush', target)
  assert.equal(attempts, 1)
  await r.idle()
  assert.equal(record.queue.messages.length, 0)

  await t.test('the empty queue still needs the person', async () => {
    const work = await r.host.call('workspace/sessions/list', {})
    const chat = work.items.find(item => item.id === created.id)
    assert.deepEqual([chat?.stage, chat?.stageReason], ['you-blocked', 'queued-send-unconfirmed'])
    const activity = (await r.host.leadChatActivities()).find(item => item.id === created.id)
    assert.deepEqual([activity?.stage, activity?.state], ['you-blocked', 'waiting'])
    assert.ok(r.notifications.some(one => one.method === 'lead/chat/changed' && one.params.id === created.id &&
      one.params.stage === 'you-blocked' && one.params.state === 'waiting'))
  })

  await t.test('the phone and Lead read the kept words as a notice', async () => {
    const phone = await r.host.call('workspace/thread/read', { id: created.id })
    const lead = await r.execute({ method: 'lead/chat/read', params: { id: created.id } }) as typeof phone
    for (const thread of [phone, lead]) {
      const notice = thread.turns.find(row => row.type === 'agent' && row.notice && row.markdown.includes(followUp))
      assert.ok(notice?.type === 'agent')
      assert.match(notice.markdown, /queued message could not be confirmed/i)
      for (const name of attachments) assert.ok(notice.markdown.includes(name), name)
    }
  })

  await r.host.call('workspace/session/send', { id: created.id, text: 'A new person message' })
  await until(() => r.prompts.length > 1 ? true : null, 'the queue resumes after the person writes')
  assert.equal(attempts, 1, 'the next person message cannot replay the unconfirmed follow-up')
  assert.equal(r.prompts.at(-1), 'A new person message')
  assert.equal(record.queue.messages.length, 0)
  const transcript = await r.host.call('session/read', target)
  const notice = transcript.turns.flatMap(turn => turn.items).find(item => item.type === 'notice' && item.text.includes(followUp))
  assert.ok(notice?.type === 'notice', 'the transcript keeps the follow-up even without the agent echo')
  assert.match(notice.text, /queued message could not be confirmed/i)
  await t.test('the transcript names each attachment', () => {
    for (const name of attachments) assert.ok(notice.text.includes(name), name)
  })

  session.finish('The person message finished')
  const work = await r.host.call('workspace/sessions/list', {})
  assert.equal(work.items.find(item => item.id === created.id)?.stage, 'idle', 'a fresh person message resolves the hold')
  await r.execute(reply)
  assert.equal(attempts, 2, 'a fresh send can deliver those words again')

  session.finish('The fresh send finished')
  await r.stop()
  const reopened = await rig(t, r)
  const saved = await reopened.host.call('session/read', target)
  assert.ok(saved.turns.some(turn => turn.items.some(item => item.id === notice.id && item.type === 'notice' && item.text === notice.text)),
    'the unconfirmed message is still readable after reopening the desk')
})

async function loseLeadFollowUp(t: TestContext, accepted = false) {
  const r = await rig(t), created = await r.start()
  const target = { runtime: r.runtime.info.id, sessionId: sessionId(created.id.slice(created.id.indexOf(':') + 1)) }
  const session = r.runtime.sessions.get(String(target.sessionId))!
  const record = r.host.registry.get(target.runtime, target.sessionId)!
  const reply = { method: 'lead/chat/send', params: { id: created.id, text: 'Check the second example' } } as const
  assert.deepEqual(await r.execute(reply), { queued: true })
  const send = session.send.bind(session)
  let attempts = 0
  t.mock.method(session, 'send', async (...args: Parameters<typeof send>) => {
    if (args[0].some(part => part.type === 'text' && part.text.includes(reply.params.text)) && ++attempts === 1) {
      if (accepted) await send(...args)
      throw new Error('Synthetic lost send confirmation')
    }
    return send(...args)
  })
  session.finish('The first turn finished')
  await until(() => record.queue.status === 'paused' && record.queue.messages.length === 0 ? true : null, 'unconfirmed follow-up retired')
  await r.idle()
  return { ...r, created, target, session, record, reply, attempts: () => attempts }
}

test('the Lead can send again after the person speaks while delivery is unconfirmed', async t => {
  const r = await loseLeadFollowUp(t)
  await r.journal.appendMessage('automatic-wake', 'Check work', 'automatic')
  await r.execute(r.reply, 'failed')
  assert.equal(r.attempts(), 1)
  await r.journal.appendMessage('try-again', 'Send that follow-up again', 'person')
  await r.execute(r.reply)
  assert.equal(r.attempts(), 2)
  assert.equal(r.record.queue.status, 'waiting')
})

test('a desktop reply typed while the unconfirmed turn runs goes after it cleanly ends', async t => {
  const r = await loseLeadFollowUp(t, true)
  assert.equal(r.session.busy, true)
  const result = await r.host.call('turn/queue', {
    ...r.target, input: [{ type: 'text', text: 'My next message' }],
  })
  assert.equal(result.sent, false)
  r.session.finish('The accepted turn finished')
  await r.idle()
  assert.equal(r.record.queue.status, 'waiting')
  await until(() => r.prompts.at(-1) === 'My next message' ? true : null, 'desktop reply delivered')
  assert.equal(r.attempts(), 1)
})

for (const action of ['desk', 'continue', 'discard'] as const) test(`the ${action} control can clear an unconfirmed send with no replies waiting`, async t => {
  const r = await loseLeadFollowUp(t)
  assert.ok(r.host.registry.queues().some(entry => entry.sessionId === r.target.sessionId), 'a reconnecting desk sees the hold')
  const thread = await r.host.call('workspace/thread/read', { id: r.created.id })
  assert.match(thread.queue?.held ?? '', /could not be confirmed/i)
  assert.deepEqual(thread.queue?.replies, [])
  if (action === 'desk') await r.host.call('turn/queue/clear', { ...r.target, onlyUnconfirmed: true })
  else await r.host.call('workspace/session/queue', { id: r.created.id, action })
  assert.equal(r.record.queue.status, 'waiting')
  assert.equal(r.attempts(), 1)
  const after = await r.host.call('workspace/thread/read', { id: r.created.id })
  assert.equal(after.queue, undefined)
  assert.ok(after.turns.some(row => row.type === 'agent' && row.notice && row.markdown.includes(r.reply.params.text)))
  const work = await r.host.call('workspace/sessions/list', {})
  assert.equal(work.items.find(item => item.id === r.created.id)?.stage, 'idle')
})

test('dismissing an empty hold from a stale window keeps a newly queued reply', async t => {
  const r = await loseLeadFollowUp(t, true)
  const reply = await r.host.call('turn/queue', { ...r.target, input: [{ type: 'text', text: 'Keep this new reply' }] })
  await r.host.call('turn/queue/clear', { ...r.target, onlyUnconfirmed: true })
  assert.deepEqual(r.record.queue.messages.map(message => message.id), [reply.queuedId])
  assert.equal(r.attempts(), 1)
})

test('dismissing an unconfirmed send preserves the next reply and its scheduled time', async t => {
  const r = await rig(t), created = await r.start()
  const target = { runtime: r.runtime.info.id, sessionId: sessionId(created.id.slice(created.id.indexOf(':') + 1)) }
  const session = r.runtime.sessions.get(String(target.sessionId))!
  const record = r.host.registry.get(target.runtime, target.sessionId)!
  assert.deepEqual(await r.execute({ method: 'lead/chat/send', params: { id: created.id, text: 'Check the second example' } }), { queued: true })

  // A write the desk has put off by 0.8 s can only be called off by the clock it was set with: let those land first.
  await new Promise(resolve => setTimeout(resolve, 1_000))
  const now = Date.now(), sendAt = now + 60_000
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now })
  const timed = await r.host.call('turn/queue', {
    ...target, sendAt, input: [{ type: 'text', text: 'Send my scheduled reply' }],
  })
  const loss = t.mock.method(session, 'send', async () => { throw new Error('Synthetic lost send confirmation') })
  r.host.registry.pauseQueue(record, 'Waiting for explicit delivery')
  session.finish('The first turn finished')
  await r.host.call('turn/queue/flush', target)
  assert.equal(loss.mock.callCount(), 1)
  loss.mock.restore()
  assert.equal(record.queue.unconfirmedSend, true)
  const scheduled = record.queue.messages[0]!
  assert.equal(scheduled.id, timed.queuedId)
  assert.equal(scheduled.sendAt, sendAt)

  await r.host.call('turn/queue/clear', { ...target, onlyUnconfirmed: true })
  assert.deepEqual(record.queue, { status: 'waiting', reason: null, messages: [scheduled] })
  assert.equal(r.host.sendLaterAt, sendAt)
  t.mock.timers.tick(sendAt - now - 1)
  assert.equal(r.prompts.length, 1, 'the timed reply has not gone out early')
  t.mock.timers.tick(1)
  t.mock.timers.reset()
  await until(() => record.queue.messages.length === 0 ? true : null, 'scheduled reply delivered')
  assert.deepEqual(r.prompts.slice(1), ['Send my scheduled reply'])
})

test('a fresh send after an unconfirmed retry still checks the account that ran out', async t => {
  for (const [now, goes] of [['two', false], ['one', true]] as const) {
    const r = await rig(t), created = await r.start()
    signIn(r.runtime, 'one')
    r.fail(created.id, 'credits'); await r.idle()
    await r.journal.appendMessage('go-on', `Go on with ${handleOf(r, created.id)}`, 'person'); await r.idle()
    await r.host.call('workspace/session/send', { id: created.id, text: 'Person turn still running' })
    await r.execute({ method: 'lead/chat/send', params: { id: created.id, text: 'Go on after this turn' } })
    const target = { runtime: r.runtime.info.id, sessionId: sessionId(created.id.slice(created.id.indexOf(':') + 1)) }
    const held = r.host.registry.get(target.runtime, target.sessionId)!
    r.runtime.emit({ type: 'session/detached', sessionId: target.sessionId }); await r.idle()
    const again = new FakeSession(r.runtime, target.sessionId, r.runtime.sessions.get(String(target.sessionId))!.settings(), { model: 'fake-1', tone: 'plain', uppercase: false })
    r.runtime.sessions.set(String(target.sessionId), again)
    // Lose the queued retry's receipt without a successful turn that would clear the old account restriction.
    again.sendFailure = new Error('Synthetic lost send confirmation')
    await r.host.call('turn/queue/flush', target); await r.idle()
    const record = (await r.stored()).records[0]
    assert.deepEqual([record.kind, record.state, r.prompts.length], ['failed', 'asked', 2])
    await r.execute({ method: 'lead/chat/send', params: { id: created.id, text: 'Go on after this turn' } }, 'failed')
    await r.journal.appendMessage('retry-after-loss', `Try ${handleOf(r, created.id)} again`, 'person')
    await r.idle()
    // The person answered while the original account was signed in.
    signIn(r.runtime, now)
    await r.execute({ method: 'lead/chat/send', params: { id: created.id, text: 'Go on after this turn' } }, goes ? 'succeeded' : 'failed')
    assert.equal(r.prompts.length, goes ? 3 : 2, now)
    assert.equal(held.queue.status, goes ? 'waiting' : 'paused')
  }
})

test('a chat that ran out and then failed for another reason is still for the account that ran out', async t => {
  for (const code of ['network', 'unknown'] as const) for (const [now, goes] of [['two', false], ['one', true]] as const) {
    const r = await rig(t), created = await r.start(), name = `${code}, then ${now}`
    signIn(r.runtime, 'one')
    r.fail(created.id, 'credits'); await r.idle()
    await r.journal.appendMessage('go-on', `Go on with ${handleOf(r, created.id)}`, 'person'); await r.idle()
    await r.execute({ method: 'lead/chat/send', params: { id: created.id, text: 'Go on' } })
    r.fail(created.id, code); await r.idle()
    signIn(r.runtime, now)
    // After a network failure the desk tries again by itself; after another one the Lead does, on a word about something else.
    if (code === 'network') await r.nextRetry()
    else {
      await r.journal.appendMessage('next', 'And the menu, please', 'person'); await r.idle()
      await r.execute({ method: 'lead/chat/send', params: { id: created.id, text: 'Go on again' } }, goes ? 'succeeded' : 'failed')
    }
    assert.equal(r.prompts.length, goes ? 3 : 2, name)
  }
})

test('after Stop a chat goes on nowhere, on its own agent or another, until the person has it go on', async t => {
  for (const [said, goes] of [['Stop', false], ['And the menu, please', false], ['go', true]] as const) for (const where of ['same', 'moved', 'reset'] as const) {
    const r = await rig(t), second = new FakeRuntime({ id: runtimeId('second') }), created = await r.start(), handle = handleOf(r, created.id)
    Object.assign(second.info, { presentation: { ...second.info.presentation, name: 'Agent Two' } })
    r.host.register(second); await second.start()
    r.fail(created.id, 'credits'); await r.idle()
    const options = [{ id: 'go', label: 'Go on', starts: true as const }, { id: 'stop', label: 'Stop' }]
    await r.journal.appendReply('It stopped.', undefined, { question: `${handle} ran out. Go on with it?`, options, recommended: 'go', startsMarked: true })
    await r.journal.appendMessage('picked', 'Stop', 'person')
    if (said !== 'Stop') await r.journal.appendMessage('next', said === 'go' ? `Do go on with ${handle}` : said, 'person')
    await r.idle()
    await r.execute(where === 'moved' ? { method: 'lead/chat/start', params: { text: 'Finish the helper', agent: 'Agent Two', moveFrom: created.id } }
      : { method: 'lead/chat/send', params: { id: created.id, text: 'Go on', ...(where === 'reset' ? { retryAt: 'reset' as const } : {}) } }, goes ? 'succeeded' : 'failed')
    const state = (await r.stored()).records[0].state
    assert.deepEqual([r.prompts.length, second.sessions.size, state], !goes ? [1, 0, 'asked'] : where === 'moved' ? [1, 1, 'moved'] : where === 'reset' ? [1, 0, 'waiting-reset'] : [2, 0, 'retrying'], `${said}, ${where}`)
  }
})

test('only an answer that starts the chat is a word on the account', async t => {
  for (const [picked, goes] of [['Go on', true], ['When it resets', true], ['Stop', false], ['Leave it', false]] as const) {
    const r = await rig(t), created = await r.start(), handle = handleOf(r, created.id)
    signIn(r.runtime, 'one')
    r.fail(created.id, 'credits'); await r.idle()
    signIn(r.runtime, 'two')
    const options = [{ id: 'go', label: 'Go on', starts: true as const }, { id: 'reset', label: 'When it resets', starts: true as const }, { id: 'stop', label: 'Stop' }, { id: 'leave', label: `Leave ${handle}` }]
    await r.journal.appendReply('It stopped.', undefined, { question: `Go on with ${handle}?`, options, recommended: 'go' })
    await r.journal.appendMessage('picked', picked === 'Leave it' ? `Leave ${handle}` : picked, 'person'); await r.idle()
    if (!goes) await r.journal.appendMessage('next', 'And the menu, please', 'person')
    await r.execute({ method: 'lead/chat/send', params: { id: created.id, text: 'Go on' } }, goes ? 'succeeded' : 'failed')
    assert.equal(r.prompts.length, goes ? 2 : 1, picked)
  }
})
