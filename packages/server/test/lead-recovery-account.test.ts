import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { sessionId } from '@harnessdesk/protocol'
import { FakeSession } from './fixtures/fake-runtime.js'
import { namesChat } from '../src/lead/chat-handles.js'
import { after, handleOf, rig, signIn } from './fixtures/lead-recovery-rig.js'

const WHO_NOW: readonly (readonly [then: string | null, now: string | null, goes: boolean])[] = [
  ['one', 'one', true], [null, null, true], ['one', 'two', false], ['one', '?', false], ['?', 'one', false], [null, 'one', false], ['one', null, false],
]

test('after a reset the desk sends a Lead chat on only with the account that ran out, and asks at once otherwise', async t => {
  for (const [then, now, goes] of WHO_NOW) {
    const r = await rig(t), created = await r.start(), name = `${then} then, ${now} now`
    signIn(r.runtime, then)
    r.runtime.emit({ type: 'limits/updated', runtime: r.runtime.info.id, limits: { reached: 'weekly', windows: [{ label: 'Weekly', usedPercent: 100, windowMinutes: 10080, resetsAt: r.now() + 200 }] } })
    r.fail(created.id, 'rateLimit'); await r.idle()
    signIn(r.runtime, now)
    await r.nextRetry()
    assert.equal(r.prompts.length, goes ? 2 : 1, name)
    if (goes) continue
    const [record] = (await r.stored()).records
    assert.deepEqual([record.state, record.attempts, r.incident().length], ['asked', 0, 1], name)
    assert.match(record.lastError.message, /may not be the one that ran out/)
    assert.equal([...r.journal.state.attempts.values()].at(-1)!.outcome, 'failed', 'a message that never left is not an uncertain one')
    await r.journal.appendMessage('go-on', `Go on with ${handleOf(r, created.id)}`, 'person')
    await r.execute({ method: 'lead/chat/send', params: { id: created.id, text: 'Go on' } }, now === 'two' || now === 'one' ? 'succeeded' : 'failed')
    assert.equal(r.prompts.length, now === 'two' || now === 'one' ? 2 : 1, `${name}: and it goes on when the person says so, with an account that can be told`)
  }
})

test('a sign-in that changes as the turn ends leaves nothing to compare with', async t => {
  const r = await rig(t), created = await r.start()
  signIn(r.runtime, 'one')
  const read = r.runtime.getAccount
  r.runtime.getAccount = async () => { const answer = await read(); await new Promise(resolve => setTimeout(resolve, 30)); return answer }
  r.runtime.emit({ type: 'limits/updated', runtime: r.runtime.info.id, limits: { reached: 'weekly', windows: [{ label: 'Weekly', usedPercent: 100, windowMinutes: 10080, resetsAt: r.now() + 200 }] } })
  r.fail(created.id, 'rateLimit')
  r.runtime.emit({ type: 'account/changed', runtime: r.runtime.info.id })
  await r.idle()
  assert.deepEqual((await r.stored()).records[0].account, {})
  await r.nextRetry()
  assert.equal(r.prompts.length, 1)
})

test('a message the person sent on that waited behind a running turn is looked at again before it leaves', async t => {
  for (const [then, now, goes] of [['one', 'one', true], ['one', 'two', false], ['one', '?', false], [null, null, true]] as const) {
    const r = await rig(t), created = await r.start(), name = `${then} then, ${now} now`
    signIn(r.runtime, then)
    r.fail(created.id, 'credits'); await r.idle()
    await r.journal.appendMessage('go-on', 'Go on with it', 'person')
    await r.host.call('workspace/session/send', { id: created.id, text: 'Person turn still running' })
    await r.execute({ method: 'lead/chat/send', params: { id: created.id, text: 'Go on after this turn' } })
    signIn(r.runtime, now)
    const target = { runtime: r.runtime.info.id, sessionId: sessionId(created.id.slice(created.id.indexOf(':') + 1)) }
    r.runtime.emit({ type: 'session/detached', sessionId: target.sessionId }); await r.idle()
    const settings = r.runtime.sessions.get(String(target.sessionId))!.settings()
    r.runtime.sessions.set(String(target.sessionId), new FakeSession(r.runtime, target.sessionId, settings, { model: 'fake-1', tone: 'plain', uppercase: false }))
    await r.host.call('turn/queue/flush', target).catch(() => {}); await r.idle()
    assert.equal(r.prompts.length, goes ? 3 : 2, name)
    if (goes) continue
    const { queue } = r.host.registry.get(target.runtime, target.sessionId)!
    assert.deepEqual([queue.status, queue.messages.length], ['paused', 1], `${name}: it stays, and the queue stops`)
    assert.match(queue.reason!, /may not be the one that ran out/)
    await r.host.call('turn/queue/flush', target).catch(() => {}); await r.idle()
    assert.equal(r.prompts.length, 2, `${name}: sending the queue on is no word on the account`)
    if (now === '?') continue
    await r.journal.appendMessage('yes', `Yes, ${handleOf(r, created.id)}`, 'person'); await r.idle()
    await r.host.call('turn/queue/flush', target); await r.idle()
    assert.equal(r.prompts.length, 3, `${name}: and the word is`)
  }
})

test('a message about another chat is no word on the one that ran out: it stays with the account that ran out', async t => {
  for (const [now, goes] of [['two', false], ['one', true]] as const) for (const first of ['signs in', 'writes'] as const) {
    const r = await rig(t), created = await r.start()
    signIn(r.runtime, 'one')
    r.fail(created.id, 'credits'); await r.idle()
    if (first === 'signs in') signIn(r.runtime, now)
    await r.journal.appendMessage('other', 'How is the chat about the menu doing? Tell it to go on.', 'person'); await r.idle()
    signIn(r.runtime, now)
    await r.execute({ method: 'lead/chat/send', params: { id: created.id, text: 'Go on' } }, goes ? 'succeeded' : 'failed')
    assert.equal(r.prompts.length, goes ? 2 : 1, `${first} first, then ${now}`)
    assert.equal((await r.stored()).records[0].state, goes ? 'retrying' : 'asked')
  }
})

test('the person’s word on a chat is for the account signed in as they wrote it, not as the Lead acts on it', async t => {
  for (const [wrote, acts, goes] of [['one', 'two', false], ['two', 'two', true], ['two', 'three', false], ['?', 'two', false], ['?', 'one', true]] as const) {
    const r = await rig(t), created = await r.start()
    signIn(r.runtime, 'one')
    r.fail(created.id, 'credits'); await r.idle()
    signIn(r.runtime, wrote)
    await r.journal.appendMessage('go-on', `Please go on with ${handleOf(r, created.id)}.`, 'person')
    await r.idle()
    signIn(r.runtime, acts)
    await r.execute({ method: 'lead/chat/send', params: { id: created.id, text: 'Go on' } }, goes ? 'succeeded' : 'failed')
    assert.equal(r.prompts.length, goes ? 2 : 1, `wrote on ${wrote}, acts on ${acts}`)
  }
})

test('an answer to the Lead’s question about the chat sends it on with the account signed in as it was given', async t => {
  for (const [about, goes] of [[true, true], [false, false]] as const) {
    const r = await rig(t), created = await r.start()
    signIn(r.runtime, 'one')
    r.fail(created.id, 'credits'); await r.idle()
    signIn(r.runtime, 'two')
    await r.journal.appendMessage('other', 'What else is running?', 'person')
    await r.execute({ method: 'lead/chat/send', params: { id: created.id, text: 'Go on' } }, 'failed')
    const options = [{ id: 'go', label: 'Go on', starts: true as const }, { id: 'stop', label: 'Stop' }]
    await r.journal.appendReply('It stopped.', undefined, { question: about ? `Go on with ${handleOf(r, created.id)}, on the account signed in now?` : `Go on with ${handleOf(r, created.id)}-9?`, options, recommended: 'go' })
    await r.journal.appendMessage('picked', 'Go on', 'person')
    await r.execute({ method: 'lead/chat/send', params: { id: created.id, text: 'Go on' } }, goes ? 'succeeded' : 'failed')
    assert.equal(r.prompts.length, goes ? 2 : 1, String(about))
  }
})

test('a message names a chat by its whole handle, in any language around it, or by its id', () => {
  const named = (text: string) => namesChat(text, 'fake:one', 'web-opus-2')
  for (const text of ['Go on with web-opus-2.', 'WEB-OPUS-2', '让web-opus-2继续吧', '(web-opus-2)', 'fake:one please']) assert.ok(named(text), text)
  for (const text of ['Go on with web-opus-21', 'web-opus-2-b', 'my-web-opus-2', 'web-opus', 'the other one', '']) assert.ok(!named(text), text)
  assert.ok(!namesChat('Go on with web-opus-2', 'fake:two', 'web-opus'), 'another chat of the same name with a number')
  assert.ok(!namesChat('Go on', 'fake:three', undefined))
})

test('a message from before a restart is not read as if it came now', async t => {
  const r = await rig(t), created = await r.start()
  signIn(r.runtime, 'one')
  r.fail(created.id, 'credits'); await r.idle()
  const handle = handleOf(r, created.id)
  await r.journal.appendMessage('go-on', `Go on with ${handle}`, 'person')
  await r.idle(); await r.stop()
  const file = join(r.stateDir, 'lead', 'incidents', `${r.project.id}.json`), disk = await r.stored()
  delete disk.records[0].said // The desk quit before it was kept.
  await writeFile(file, JSON.stringify(disk))
  const next = await rig(t, { ...r, signedIn: 'two' })
  await next.journal.appendReply('Welcome back.'); await next.idle()
  await next.execute({ method: 'lead/chat/send', params: { id: created.id, text: 'Go on' } }, 'failed')
  assert.equal(next.prompts.length, 0)
  await next.journal.appendMessage('again', `Go on with ${handle}`, 'person')
  await next.execute({ method: 'lead/chat/send', params: { id: created.id, text: 'Go on' } })
  assert.equal(next.prompts.length, 1)
})

test('a request that is over does not free the chat that ran out: a later message about something else still leaves it with that account', async t => {
  for (const [now, names, goes] of [['two', false, false], ['one', false, true], ['two', true, true], ['?', true, false]] as const) {
    const r = await rig(t), created = await r.start()
    signIn(r.runtime, 'one')
    r.fail(created.id, 'credits'); await r.idle()
    await r.journal.stop(); await r.idle()
    signIn(r.runtime, now)
    await r.journal.beginGoal('next-request', Date.now())
    await r.journal.appendMessage('next', names ? `Go on with ${handleOf(r, created.id)}` : 'Look at the menu instead', 'person')
    await r.execute({ method: 'lead/chat/send', params: { id: created.id, text: 'Go on' } }, goes ? 'succeeded' : 'failed')
    assert.equal(r.prompts.length, goes ? 2 : 1, `${now}, ${names ? 'named' : 'not named'}`)
  }
})

test('a message the desk refused does not let the Lead’s next one through', async t => {
  const r = await rig(t), created = await r.start()
  signIn(r.runtime, 'one')
  r.fail(created.id, 'credits'); await r.idle()
  await r.journal.appendMessage('go-on', `Go on with ${handleOf(r, created.id)}`, 'person'); await r.idle()
  signIn(r.runtime, 'two')
  for (const text of ['Go on', 'Go on again', 'And again']) await r.execute({ method: 'lead/chat/send', params: { id: created.id, text } }, 'failed')
  assert.equal(r.prompts.length, 1)
  // The person's word, once more and by name, is what sends it on.
  await r.journal.appendMessage('yes', `Yes, ${handleOf(r, created.id)}, with the new one`, 'person')
  await r.execute({ method: 'lead/chat/send', params: { id: created.id, text: 'Go on now' } })
  assert.equal(r.prompts.length, 2)
})

test('a chat that has worked again since is compared no more, whoever held it and whether or not the Lead was looking', async t => {
  for (const how of ['taken over', 'the request over', 'the Lead off'] as const) for (const then of ['works', 'is stopped', 'runs out again'] as const) {
    const r = await rig(t), created = await r.start(), name = `${how}, ${then}`
    signIn(r.runtime, 'one')
    r.fail(created.id, 'credits'); await r.idle()
    if (how === 'taken over') await r.host.call('lead/chat/takeOver', { id: created.id })
    if (how === 'the request over') { await r.journal.stop(); await r.idle() }
    if (how === 'the Lead off') await r.service.setEnabled(false)
    signIn(r.runtime, 'two')
    // The person's own message, in the chat itself.
    await r.host.call('turn/send', { runtime: r.runtime.info.id, sessionId: sessionId(created.id.slice(created.id.indexOf(':') + 1)), input: [{ type: 'text', text: 'Go on, this is mine' }] })
    const session = r.runtime.sessions.get(created.id.slice(created.id.indexOf(':') + 1))!
    if (then === 'works') session.finish('Done'); else if (then === 'is stopped') await session.interrupt(); else session.fail('Synthetic provider failure', 'credits')
    await r.host.leadChats?.idle()
    if (how === 'taken over') await r.host.call('lead/chat/handBack', { id: created.id })
    if (how === 'the request over') await r.journal.beginGoal('next-request', Date.now())
    if (how === 'the Lead off') await r.service.setEnabled(true)
    await r.idle()
    await r.journal.appendMessage('next', 'And the menu, please', 'person'); await r.idle()
    // The desk still hears of the chat while a stop holds, so it knows the account the person went on with ran out too.
    const goes = then === 'works' || how === 'the request over' && then === 'runs out again'
    await r.execute({ method: 'lead/chat/send', params: { id: created.id, text: 'One more thing' } }, goes ? 'succeeded' : 'failed')
    assert.equal(r.prompts.length, goes ? 3 : 2, name)
  }
})

test('a chat the person took to another account belongs to that one once it ran out too, with a stop holding as without', async t => {
  for (const stopped of [false, true]) for (const [now, goes] of [['two', true], ['one', false], ['three', false], ['?', false]] as const) {
    const r = await rig(t), created = await r.start(), id = created.id.slice(created.id.indexOf(':') + 1), name = `${stopped ? 'stopped' : 'not stopped'}, ${now} now`
    signIn(r.runtime, 'one')
    r.fail(created.id, 'credits'); await r.idle()
    if (stopped) { await r.journal.stop(); await r.idle() }
    signIn(r.runtime, 'two')
    await r.host.call('turn/send', { runtime: r.runtime.info.id, sessionId: sessionId(id), input: [{ type: 'text', text: 'Go on, this is mine' }] })
    r.fail(created.id, 'credits'); await r.idle()
    if (stopped) await r.journal.beginGoal('next-request', Date.now())
    await r.idle()
    assert.equal(r.incident().length, stopped ? 1 : 2, `${name}: under the stop nobody is asked`)
    await r.journal.appendMessage('next', 'And the menu, please', 'person'); await r.idle()
    assert.equal(r.incident().length, 2, `${name}: back again, the person is asked, once`)
    signIn(r.runtime, now)
    await r.execute({ method: 'lead/chat/send', params: { id: created.id, text: 'One more thing' } }, goes ? 'succeeded' : 'failed')
    assert.equal(r.prompts.length, goes ? 3 : 2, name)
  }
})

test('a chat that worked again before its body left memory, or before the desk was closed, is compared no more', async t => {
  for (const what of ['the chat', 'the desk'] as const) for (const works of [true, false]) {
    const r = await rig(t), created = await r.start(), target = { runtime: r.runtime.info.id, sessionId: sessionId(created.id.slice(created.id.indexOf(':') + 1)) }
    signIn(r.runtime, 'one')
    r.fail(created.id, 'credits'); await r.idle()
    await r.host.call('lead/chat/takeOver', { id: created.id })
    signIn(r.runtime, 'two')
    await r.host.call('turn/send', { ...target, input: [{ type: 'text', text: 'Go on, this is mine' }] })
    const session = r.runtime.sessions.get(String(target.sessionId))!
    if (works) session.finish('Done'); else await session.interrupt()
    await r.idle()
    await r.host.call('lead/chat/handBack', { id: created.id })
    const sent = r.prompts.length
    if (what === 'the chat') {
      await r.host.call('session/close', target)
      assert.equal(r.host.registry.get(target.runtime, target.sessionId)!.session.itemsLoaded, false)
    } else await r.stop()
    const next = what === 'the chat' ? r : await rig(t, { ...r, signedIn: 'two' })
    await next.journal.appendMessage('next', 'And the menu, please', 'person'); await next.idle()
    await next.execute({ method: 'lead/chat/send', params: { id: created.id, text: 'One more thing' } }, works ? 'succeeded' : 'failed')
    assert.equal(next.prompts.length, (what === 'the chat' ? sent : 0) + (works ? 1 : 0), `${what}, ${works}`)
  }
})

test('a message that waited behind a turn leaves when that turn went well, each time, and not when it was stopped', async t => {
  for (const [works, times] of [[true, 3], [false, 1]] as const) for (let time = 0; time < times; time++) {
    const r = await rig(t), created = await r.start()
    signIn(r.runtime, 'one')
    r.fail(created.id, 'credits'); await r.idle()
    await r.host.call('workspace/session/send', { id: created.id, text: 'Go on, this is mine' })
    await r.execute({ method: 'lead/chat/send', params: { id: created.id, text: 'One more thing' } })
    signIn(r.runtime, 'two')
    const session = r.runtime.sessions.get(created.id.slice(created.id.indexOf(':') + 1))!
    if (works) session.finish('Done'); else await session.interrupt()
    await r.idle(); await new Promise(resolve => setTimeout(resolve, 100)); await r.idle()
    if (!works) await r.host.call('turn/queue/flush', { runtime: r.runtime.info.id, sessionId: session.id }).catch(() => {})
    await r.idle()
    assert.equal(r.prompts.length, works ? 3 : 2, String(works))
  }
})
