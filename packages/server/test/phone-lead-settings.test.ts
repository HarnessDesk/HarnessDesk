import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { PhoneSim } from '@harnessdesk/phone-link/sim'
import { LEAD_AUTONOMY_DEFAULTS, LEAD_REQUEST_FAILURES, leadRequestFailure, parseLeadSettingsProposal, type LeadAutonomyView, type LeadSettingsChange, type PhoneLeadMemory, type WireNotification } from '@harnessdesk/protocol'
import { Logger } from '../src/log.js'
import { startPhoneLink } from '../src/phone-link.js'
import { phoneAutonomy, phoneMemory } from '../src/phone-work.js'

/** The real link, asked the way a phone asks; the host behind it records what reaches it. */
const door = async (answer: (method: string, params: unknown) => unknown = () => null) => {
  const home = await mkdtemp(join(tmpdir(), 'hd-phone-settings-'))
  const reached: { method: string; params: unknown }[] = []
  const host = {
    call: async (method: string, params: unknown) => {
      // The link reads the plugins' cards once as it starts, so it can tell the first change; that is no phone's request.
      if (method === 'phone/cards/list') return { v: 1, blockSet: 1, plugins: [] }
      reached.push({ method, params })
      return answer(method, params)
    },
    addBroadcaster: (_listener: (notification: WireNotification) => void) => () => {},
    attachPhoneLink: () => {},
  }
  const running = await startPhoneLink(host as never, new Logger('test', { console: false }), { home, host: '127.0.0.1', includeLoopback: true, name: 'Test desk', workspaceDelayMs: 25 })
  const code = await running.control.pairing()
  const phone = await PhoneSim.fromCode(code.url)
  await phone.open(running.service.port, phone.offer!.deskPub)
  await phone.enroll(phone.offer!.enroll, 'Jane’s phone')
  for (let i = 0; i < 200 && running.control.state().pending.length === 0; i++) await new Promise(resolve => setTimeout(resolve, 10))
  running.control.allow(running.control.state().pending[0]!.id, ['read', 'run', 'answer'])
  await phone.next(message => message.t === 'enroll.ok')
  return { phone, reached, done: async () => { phone.close(); await running.close(); await rm(home, { recursive: true, force: true }) } }
}

test('#2106 review: a phone\'s answer on a settings card reaches the desk under the phone\'s own name, whatever the request says', async () => {
  const d = await door()
  try {
    const forged = { id: 'window:forged', label: 'Forged desktop' }
    assert.equal((await d.phone.request('lead/settings/decide', { id: 's1', decision: 'apply', device: forged })).ok, true)
    assert.equal((await d.phone.request('lead/settings/decide', { id: 's2', decision: 'decline' })).ok, true)
    assert.equal(d.reached.length, 2)
    for (const call of d.reached) assert.match((call.params as { device: { id: string } }).device.id, /^phone:/, 'the desk can tell a phone\'s Apply from the window\'s')
  } finally { await d.done() }
})

test('#2106 review: the Lead\'s proposal words reach the phone through the same scrub as the work board', () => {
  const view: LeadAutonomyView = { version: 1, modes: LEAD_AUTONOMY_DEFAULTS, observed: [], rules: [], deadline: null, proposals: [
    { id: 's1', state: 'pending', proposedAt: 1, afterSeq: 1, history: [{ what: 'proposed', at: 1 }],
      change: { kind: 'rules', section: 'talk', fromVersion: 0, text: 'Keep it short.\nMail dev@example.com the notes in /srv/acme/private/notes.txt', add: 'Mail dev@example.com the notes in /srv/acme/private/notes.txt' } },
    { id: 's2', state: 'pending', proposedAt: 1, afterSeq: 1, history: [{ what: 'proposed', at: 1 }],
      change: { kind: 'rules', section: 'done', fromVersion: 0, text: 'Line one.\nToken pk_fixture_placeholder goes here.' } },
    { id: 's3', state: 'pending', proposedAt: 1, afterSeq: 1, history: [{ what: 'proposed', at: 1 }],
      change: { kind: 'autonomy', autonomy: 'stuck', from: 'act', to: 'off' } },
  ] }
  const out = phoneAutonomy(view).proposals!
  const [add, whole, mode] = out.map(one => one.change)
  assert.ok(add?.kind === 'rules' && whole?.kind === 'rules')
  for (const text of [add.add!, add.text, whole.text]) {
    assert.doesNotMatch(text, /dev@example\.com|\/srv\/acme|pk_fixture_placeholder/, text)
  }
  assert.match(add.text, /^Keep it short\.\n/, 'a section keeps its lines')
  assert.match(whole.text, /^Line one\.\n/)
  assert.deepEqual(mode, view.proposals![2]!.change, 'a mode card carries no words to scrub')
  const memory: PhoneLeadMemory = { revision: 1, core: 0, archive: 0, auto: false,
    inbox: [{ id: 'c1', text: 'Notes live in /srv/acme/private/notes.txt', kind: 'fact', afterSeq: 1, proposedAt: 1 } as never] }
  assert.doesNotMatch(phoneMemory(memory).inbox[0]!.text, /\/srv\/acme/)
})

test('#2117 review 2: the phone is told outright which cards it answers No only, never left to infer it from a missing line', () => {
  const card = (id: string, change: LeadSettingsChange) => ({ id, state: 'pending' as const, proposedAt: 1, afterSeq: 1, history: [{ what: 'proposed' as const, at: 1 }], change })
  const view: LeadAutonomyView = { version: 1, modes: LEAD_AUTONOMY_DEFAULTS, observed: [], rules: [], deadline: null, proposals: [
    card('s1', { kind: 'rules', section: 'talk', fromVersion: 0, text: 'Keep it short.\nSend review notes to ops@acme.dev', add: 'Send review notes to ops@acme.dev' }),
    card('s2', { kind: 'rules', section: 'talk', fromVersion: 0, text: 'Keep it short.\n \u3000 ', add: ' \u3000 ' }),
    card('s3', { kind: 'rules', section: 'done', fromVersion: 0, text: 'Whole new words.' }),
    card('s4', { kind: 'rules', section: 'delegate', fromVersion: 0, text: 'Keep it short.\nConclusion first.', add: 'Conclusion first.' }),
    card('s5', { kind: 'autonomy', autonomy: 'stuck', from: 'act', to: 'off' }),
  ] }
  const out = phoneAutonomy(view).proposals!
  assert.deepEqual(out.map(one => [one.id, one.deskOnly ?? false]), [['s1', true], ['s2', true], ['s3', true], ['s4', false], ['s5', false]])
  const [hidden, empty, , shown] = out.map(one => one.change)
  assert.ok(hidden?.kind === 'rules' && empty?.kind === 'rules' && shown?.kind === 'rules')
  assert.doesNotMatch(hidden.add!, /ops@acme\.dev/, 'the phone still never sees the address')
  assert.equal(empty.add, undefined, 'a line the scrub empties is not sent')
  assert.equal(shown.add, 'Conclusion first.', 'a line shown exactly applies from the phone')
  for (const one of out) assert.deepEqual(parseLeadSettingsProposal(one), one, 'the phone\'s copy is a valid proposal')
})

test('#2117 review 4: every phone answer that carries the autonomy view is the phone\'s copy: words scrubbed, deskOnly set', async () => {
  const card = (id: string, change: LeadSettingsChange) => ({ id, state: 'pending' as const, proposedAt: 1, afterSeq: 1, history: [{ what: 'proposed' as const, at: 1 }], change })
  const raw: LeadAutonomyView = { version: 1, modes: LEAD_AUTONOMY_DEFAULTS, observed: [], rules: [], deadline: null, proposals: [
    card('s1', { kind: 'rules', section: 'talk', fromVersion: 0, text: 'Keep it short.\nSend review notes to ops@acme.dev', add: 'Send review notes to ops@acme.dev' }),
    card('s2', { kind: 'rules', section: 'done', fromVersion: 0, text: 'Check /srv/acme/private/notes.txt first.' }),
    card('s3', { kind: 'rules', section: 'delegate', fromVersion: 0, text: 'Keep it short.\nConclusion first.', add: 'Conclusion first.' }),
  ] }
  const d = await door(() => structuredClone(raw))
  try {
    for (const [method, params] of [['lead/autonomy/read', {}], ['lead/settings/decide', { id: 's9', decision: 'decline' }], ['lead/autonomy/set', { kind: 'stuck', mode: 'off' }]] as const) {
      const reply = await d.phone.request(method, params)
      assert.equal(reply.ok, true, method)
      const view = (reply as { result: LeadAutonomyView }).result
      const text = JSON.stringify(view)
      assert.doesNotMatch(text, /ops@acme\.dev|\/srv\/acme/, `${method} carries no address or path`)
      assert.deepEqual(view.proposals!.map(one => [one.id, one.deskOnly ?? false]), [['s1', true], ['s2', true], ['s3', false]], `${method} marks the desk-only cards`)
    }
  } finally { await d.done() }
})

/** What the phone app published before agents ran the Lead makes of a failure: it shows `detail`, and picks the header's words from `fix` and `cause`. */
const olderHeader = ({ fix, cause }: { readonly fix?: string; readonly cause?: string }): string =>
  fix === 'model-key' || cause === 'auth' ? 'needs a model key' : cause === 'provider' ? 'model service error' : cause === 'rate-limit' ? 'asked to wait' : 'couldn’t answer'

test('a phone from before agents ran the Lead is never told to look for a key, and shows why a message was not taken', async () => {
  const agent = LEAD_REQUEST_FAILURES.filter(reason => reason.startsWith('lead-request-agent-'))
  assert.equal(agent.length, 6)
  for (const reason of agent) {
    const failure = leadRequestFailure(reason, 'Dex')!
    assert.notEqual(olderHeader(failure), 'needs a model key', reason)
    assert.match(failure.detail, /^[A-Z].* .*\.$/, `${reason} comes with its sentence`)
  }
  assert.equal(olderHeader(leadRequestFailure('lead-request-key-missing', 'Dex')!), 'needs a model key')
  const codes = ['lead-agent-missing', 'lead-agent-signed-out', 'lead-agent-stopped']
  let next = ''
  const d = await door(() => { throw Object.assign(new Error(next), { wireCode: next }) })
  try {
    for (next of codes) {
      const answer = await d.phone.request('lead/thread/send', { idempotencyKey: `say-${next}`, text: 'Hello' })
      assert.equal(answer.ok, false)
      assert.equal(answer.error.code, next, 'a newer phone words the code itself')
      assert.match(answer.error.message, /\bagent (that answers|on your computer)\b/)
      assert.doesNotMatch(answer.error.message, /lead-|\bkey\b/)
    }
  } finally { await d.done() }
})

test('a phone says whose project folder needs opening, and why a message was not taken', async () => {
  const failure = leadRequestFailure('lead-request-project-closed', 'Dex')!
  assert.deepEqual(failure, { reason: 'lead-request-project-closed', detail: "Dex's project folder needs to be opened again on this computer." })
  const d = await door(() => { throw Object.assign(new Error('lead-project-closed'), { wireCode: 'lead-project-closed' }) })
  try {
    for (const [method, params] of [['lead/thread/send', { idempotencyKey: 'say-1', text: 'Hello' }], ['lead/resume', { expectedRevision: 1 }]] as const) {
      const answer = await d.phone.request(method, params)
      assert.equal(answer.error.code, 'lead-project-closed')
      assert.equal(answer.error.message, 'The project folder needs to be opened again on your computer. Then send this again.')
    }
  } finally { await d.done() }
})
