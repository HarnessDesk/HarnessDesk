import assert from 'node:assert/strict'
import test from 'node:test'
import { CLIENT_METHODS, clientTierFor, isLeadTier, NOT_FOR_LEAD_METHODS, parseClientMessage, ValidationError } from '../src/index.js'

const request = (method: string, params: unknown) => parseClientMessage({ id: 1, method, params })

test('client hello validates bounded identity and subscribe validates topics and scope', () => {
  assert.doesNotThrow(() => request('client/hello', { client: { name: 'test', version: '1' }, protocol: 1 }))
  for (const field of ['name', 'version']) {
    assert.throws(() => request('client/hello', { client: { name: 'test', version: '1', [field]: 'x'.repeat(65) }, protocol: 1 }), ValidationError)
  }
  assert.doesNotThrow(() => request('client/subscribe', { topics: ['runs', 'cards', 'teams', 'waiting', 'notices'], scope: { run: 'r1' } }))
  assert.throws(() => request('client/subscribe', { topics: ['sessions'] }), ValidationError)
  assert.throws(() => request('client/subscribe', { topics: [], scope: { run: '' } }), ValidationError)
})

test('execution listing validates its optional filters', () => {
  assert.doesNotThrow(() => request('flow/executions', {}))
  assert.doesNotThrow(() => request('flow/executions', { team: 'g1', project: '/repo', active: false }))
  assert.throws(() => request('flow/executions', { active: 'yes' }), ValidationError)
})

test('pull request looks take a boolean on a named run and person card details are read-only', () => {
  assert.equal(clientTierFor('flow/execution'), 'read')
  assert.doesNotThrow(() => request('flow/execution', { run: 'r1', lookForPullRequest: true }))
  assert.throws(() => request('flow/execution', { run: 'r1', lookForPullRequest: 'yes' }), ValidationError)
  assert.throws(() => request('flow/execution', { run: 'r1', lookForPullRequest: true, branch: 'work' }), ValidationError)
  assert.equal(clientTierFor('flow/person-card'), 'read')
  assert.doesNotThrow(() => request('flow/person-card', { room: 'g1', card: 5 }))
  assert.throws(() => request('flow/person-card', { room: 'g1', card: '5' }), ValidationError)
})

test('seat and review subscriptions and read-only review rounds validate', () => {
  assert.doesNotThrow(() => request('client/subscribe', { topics: ['seats', 'reviews'] }))
  assert.doesNotThrow(() => request('finding/run', { goal: 'demo-team', run: 'demo-run' }))
  assert.throws(() => request('finding/run', { goal: 'demo-team', run: '' }), ValidationError)
})

test('a check’s recorded attempts are a window read, so the client door does not answer them at any tier', () => {
  assert.equal(clientTierFor('flow/check/attempts'), null)
  assert.equal(clientTierFor('flow/check/attempts', { run: 'r1', card: 1 }), null)
  assert.equal(Object.hasOwn(CLIENT_METHODS, 'flow/check/attempts'), false)
})

test('library reads are on the read tier while plan and apply stay off the client surface', () => {
  for (const method of ['library/read', 'library/definition', 'library/usage']) {
    assert.equal(clientTierFor(method), 'read', method)
  }
  for (const method of ['library/plan', 'library/apply', 'library/sources/check']) {
    assert.equal(clientTierFor(method), null, method)
    assert.equal(Object.hasOwn(CLIENT_METHODS, method), false, method)
  }
})

test('session loadout is a read with a required session and optional runtime', () => {
  assert.equal(clientTierFor('session/loadout'), 'read')
  assert.doesNotThrow(() => request('session/loadout', { session: 'demo' }))
  assert.doesNotThrow(() => request('session/loadout', { session: 'demo', runtime: 'fake' }))
  for (const params of [{}, { session: 1 }, { session: 'demo', runtime: false }]) {
    assert.throws(() => request('session/loadout', params), ValidationError)
  }
})

test('historical Seat evidence is available at the client read tier', () => {
  assert.equal(clientTierFor('evidence/seat'), 'read')
  assert.doesNotThrow(() => request('evidence/seat', { runtime: 'fake', sessionId: 'demo' }))
})

test('Seat attachment readback is available at the client read tier', () => {
  assert.equal(clientTierFor('attachment/seat'), 'read')
  assert.doesNotThrow(() => request('attachment/seat', { seat: 'seat-demo' }))
  assert.throws(() => request('attachment/seat', { seat: '' }), ValidationError)
})


test('Team read marks stay off the client door until a client command sets one', () => {
  assert.equal(clientTierFor('goal/seen'), null)
})

test('an agent’s settings are named values, and changing them is not a read or a start', () => {
  assert.equal(clientTierFor('client/agent/set'), 'settings')
  assert.equal(isLeadTier(clientTierFor('client/agent/set')), false)
  assert.equal(clientTierFor('client/agent/signIn'), 'settings', 'it brings up a page')
  for (const method of ['client/agents', 'client/agent', 'client/projects', 'client/project/show', 'brief/changes']) assert.equal(clientTierFor(method), 'read', method)
  for (const method of Object.keys(NOT_FOR_LEAD_METHODS)) assert.ok(Object.hasOwn(CLIENT_METHODS, method), method)
  assert.doesNotThrow(() => request('client/agent/set', { runtime: 'fake', set: { model: 'large', fast: true } }))
  for (const params of [{ runtime: 'fake', set: {} }, { runtime: 'fake', set: { model: 3 } }, { runtime: '', set: { model: 'a' } }, { set: { model: 'a' } },
    { runtime: 'fake', set: Object.fromEntries(Array.from({ length: 33 }, (_, at) => [`o${at}`, true])) }]) {
    assert.throws(() => request('client/agent/set', params), ValidationError, JSON.stringify(params).slice(0, 80))
  }
  assert.throws(() => request('client/agent', {}), ValidationError)
  assert.doesNotThrow(() => request('client/agent', { runtime: 'fake', cwd: '/work' }))
  for (const cwd of ['', 3, 'x'.repeat(4097)]) assert.throws(() => request('client/agent', { runtime: 'fake', cwd }), ValidationError)
  assert.deepEqual(['client/plugins', 'client/plugin', 'client/plugin/use', 'client/plugin/set', 'client/plugin/install'].map(method => clientTierFor(method)), ['read', 'read', 'run', 'settings', 'settings'])
  assert.doesNotThrow(() => request('client/plugin/use', { plugin: 'files', tool: 'read_file', arguments: { path: 'a', deep: { list: [1, null] } }, project: '/work' }))
  for (const params of [{ plugin: 'files', tool: 'read_file' }, { plugin: 'files', tool: '', arguments: {} }, { plugin: 'files', tool: 'a', arguments: [] }, { plugin: 'files', tool: 'a', arguments: 'x' }]) {
    assert.throws(() => request('client/plugin/use', params), ValidationError, JSON.stringify(params))
  }
  assert.throws(() => request('client/plugin/set', { plugin: 'files', enabled: 'off' }), ValidationError)
  assert.throws(() => request('client/plugin/install', { source: '' }), ValidationError)
  assert.throws(() => request('brief/changes', { run: '' }), ValidationError)
  assert.equal(clientTierFor('assistants/pageOpened'), null, 'the window’s own')
})
