import assert from 'node:assert/strict'
import { test } from 'node:test'
import { approvalId, sessionId, type Approval, type LeadSettingsChange } from '@harnessdesk/protocol'
import { approvalLine } from '../src/phone-push.js'
import { commandTitle, phoneAppliesAtDesk, phoneProposalLine } from '../src/phone-redact.js'
import { assessApproval, questionCard } from '../src/phone-thread.js'
import { phoneConsentCall } from '../src/phone-work.js'

/*
 * A long word in prose is shown; what a phone may answer did not grow with it. Every request a phone allows only when
 * it shows all of it is judged as a command is: a run of 40 characters is a key there, whatever it reads as.
 */
const LONG = 'the-staging-bucket-of-the-checkout-service-for-orders'
const context = { home: '/Users/jane', seat: 'Agent' }
const asked = (approval: object) => assessApproval({ id: approvalId('ask'), sessionId: sessionId('s'), requestedAt: 1, options: [{ id: 'yes', label: 'Allow', intent: 'approve' }, { id: 'no', label: 'Deny', intent: 'deny' }], ...approval } as unknown as Approval, '/Users/jane/shop', context)!

test('a tool call with a long word in its arguments is answered at the desk, as before', () => {
  const tool = (value: string) => asked({ type: 'permission', asks: 'tool', summary: 'Use a tool', facts: [{ label: 'Server', value: 'files' }, { label: 'Tool', value: 'upload' }, { label: 'Arguments', value }] })
  assert.equal(tool('bucket: "orders"').readable, true)
  for (const word of [LONG, 'x'.repeat(48), LONG.replaceAll('-', '_').toUpperCase()]) {
    const one = tool(`bucket: "${word}"`)
    assert.equal(one.readable, false, word)
    assert.equal(one.turn.allowAtDesk, true)
    assert.ok(!JSON.stringify(one.turn).includes(word))
  }
})

test('a plugin’s step with a long word in a value is answered at the desk, and the word is not on the card', () => {
  const step = (value: string) => asked({ type: 'permission', asks: 'action', summary: `Upload to ${value}`, facts: [{ label: 'Where', value }] })
  assert.equal(step('orders').readable, true)
  const one = step(LONG)
  assert.equal(one.readable, false)
  assert.equal(one.turn.allowAtDesk, true)
  assert.equal(one.turn.command, 'Upload to …\nWhere: …\n(cut short: review it on the desk)')
})

test('a Flow’s step with a long word in it continues on the desk', async () => {
  const step = (value: string) => ({
    id: 'a'.repeat(64), revision: 2, run: 'flow-1', team: 'release', card: 1, role: 'ask', target: 'upload', job: 'upload', input: { build: value }, plugin: 'release', pluginName: 'Release', action: 'publish',
    sentence: `Upload “${value}”`, parts: [{ text: 'Upload ' }, { name: 'build', value }], details: [{ key: 'build', label: 'Build', value }], undoable: true, fromNowOn: false, createdAt: 100, deadlineAt: 4102444800000,
  })
  const read = async (value: string) => ((await phoneConsentCall({ read: async () => [step(value)], answer: async () => ({ recorded: true }) } as never, ['read'], 'consent/pending/read', {})) as { deskOnly: boolean }[])[0]!.deskOnly
  assert.equal(await read('42'), false)
  assert.equal(await read(LONG), true)
})

test('a line the Lead proposes with a long word in it is applied at the desk', () => {
  const change = (add: string): LeadSettingsChange => ({ kind: 'rules', section: 'talk', fromVersion: 0, text: add, add })
  assert.equal(phoneAppliesAtDesk(change('Conclusion first.')), false)
  assert.equal(phoneAppliesAtDesk(change(`Watch ${LONG} first.`)), true)
  assert.equal(phoneProposalLine(`Watch ${LONG} first.`), 'Watch … first.')
})

test('a question whose choices differ only in a long word is answered at the desk', () => {
  const card = (...labels: string[]) => questionCard({ id: approvalId('q'), sessionId: sessionId('s'), requestedAt: 1, type: 'userInput', options: [],
    questions: [{ id: 'one', question: 'Which bucket?', multiSelect: false, options: labels.map((label, index) => ({ id: `o${index}`, label })) }] } as unknown as Approval)
  assert.equal(card(LONG, `${LONG}-two`), null)
  assert.equal(card(`${LONG.toUpperCase()}_PASSPHRASE=a`, LONG), null, 'nor in what is left of one')
  assert.deepEqual(card(LONG, 'orders')?.questions[0]?.options, [LONG, 'orders'])
  assert.deepEqual(card('https://example.com/a', 'https://acme.dev/a')?.questions[0]?.options, ['https://example.com/…', 'https://acme.dev/…'])
})

test('a command is hidden as it was: in a step’s title and in the note that asks', () => {
  assert.equal(commandTitle(`deploy ${LONG}`), 'deploy …')
  assert.equal(approvalLine({ id: approvalId('c'), sessionId: sessionId('s'), requestedAt: 1, type: 'command', command: `deploy ${LONG}`, cwd: '/', actions: [], options: [] } as unknown as Approval), 'Asks to run deploy …')
})
