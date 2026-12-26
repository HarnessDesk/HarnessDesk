import assert from 'node:assert/strict'
import { test } from 'node:test'
import { leadProofCount, leadProofState, parseLeadProof, parseLeadProofAsks, type LeadProofLine } from '../src/lead-proof.js'
import { ValidationError } from '../src/validate.js'

const line = (id: string, mark?: LeadProofLine['mark']): LeadProofLine => ({ id, text: `Line ${id}`, need: 'check', ...(mark ? { mark } : {}) })
const passed = { kind: 'check', passed: true, name: 'test', version: 'a1', at: 1 } as const

test('a line nobody looked at is not shown, and finished work is counted line by line', () => {
  const lines = [line('1', passed), line('2'), line('3', { kind: 'opinion', yes: true, agent: 'Agent Two', version: 'a1', at: 1 }), line('4', { kind: 'person', version: 'a1', at: 1 }), line('5', { kind: 'waived', at: 1 })]
  assert.deepEqual(lines.map(one => leadProofState(one, 'a1')), ['shown', 'missing', 'opinion', 'person', 'waived'])
  assert.deepEqual(leadProofCount(lines, 'a1'), { shown: 2, of: 4, opinions: 1 }, 'an opinion is not proof')
  assert.deepEqual(leadProofCount([], 'a1'), { shown: 0, of: 0, opinions: 0 })
})

test('when the change moves on, every mark about the earlier files is old', () => {
  for (const mark of [passed, { ...passed, passed: false }, { kind: 'opinion', yes: false, agent: 'Agent Two', version: 'a1', at: 1 }, { kind: 'person', version: 'a1', at: 1 }] as const) {
    assert.equal(leadProofState(line('1', mark), 'b2'), 'old')
    assert.equal(leadProofState(line('1', mark), null), 'old', 'files the desk cannot read proves nothing')
  }
  assert.equal(leadProofState(line('1', { ...passed, passed: false }), 'a1'), 'failed')
  assert.equal(leadProofState(line('1', { kind: 'opinion', yes: false, agent: 'Agent Two', version: 'a1', at: 1 }), 'a1'), 'against')
  assert.equal(leadProofState(line('1', { kind: 'person', version: null, at: 1 }), null), 'person')
  assert.equal(leadProofState(line('1', { kind: 'waived', at: 1 }), 'b2'), 'waived')
})

test('the Lead can write a line and what it needs, never a mark', () => {
  assert.deepEqual(parseLeadProofAsks([{ text: ' Old orders keep their price ', need: 'check', check: 'test' }, { text: 'The page looks right', need: 'look' }]),
    [{ text: 'Old orders keep their price', need: 'check', check: 'test' }, { text: 'The page looks right', need: 'look' }])
  assert.deepEqual(parseLeadProofAsks([{ text: 'Only the page changed', need: 'files', paths: ['./src/refunds', 'README.md'] }]), [{ text: 'Only the page changed', need: 'files', paths: ['src/refunds', 'README.md'] }])
  for (const bad of [[], [{ text: 'x', need: 'check', mark: passed }], [{ text: 'x', need: 'look', check: 'test' }], [{ text: 'a\nb', need: 'look' }], [{ text: 'x', need: 'trust me' }],
    [{ text: 'x', need: 'files' }], [{ text: 'x', need: 'files', paths: [] }], [{ text: 'x', need: 'look', paths: ['a'] }], [{ text: 'x', need: 'files', paths: ['../other'] }], [{ text: 'x', need: 'files', paths: ['/etc'] }],
    [{ text: 'Same', need: 'look' }, { text: 'same', need: 'check' }], Array.from({ length: 13 }, (_, n) => ({ text: `Line ${n}`, need: 'look' }))])
    assert.throws(() => parseLeadProofAsks(bad), ValidationError, JSON.stringify(bad).slice(0, 80))
})

test('what the desk keeps reads back as it was written, and a mark that does not read is refused', () => {
  const kept = { version: 'aaaaaaa', lines: [{ id: 'line-1', text: 'Tests pass', need: 'check', check: 'test', mark: { kind: 'check', passed: false, name: 'test', version: 'aaaaaaa', at: 1 } },
    { id: 'line-2', text: 'Only the page changed', need: 'files', paths: ['src'], mark: { kind: 'files', passed: false, others: ['README.md'], version: 'aaaaaaa', at: 1 } },
    { id: 'line-3', text: 'Nothing else broke', need: 'opinion', mark: { kind: 'opinion', yes: true, agent: 'Agent Two', said: 'The change is small.', version: 'aaaaaaa', at: 1 } },
    { id: 'line-4', text: 'It looks right', need: 'look', why: 'It is for a person to look at.' }] }
  assert.deepEqual(parseLeadProof(kept), kept)
  assert.deepEqual(parseLeadProof(kept).lines.map(one => leadProofState(one, 'aaaaaaa')), ['failed', 'failed', 'opinion', 'missing'])
  for (const mark of [{ kind: 'check', passed: true, name: 'test', at: 1 }, { kind: 'check', passed: 'yes', name: 'test', version: 'aaaaaaa', at: 1 }, { kind: 'trust', at: 1 }])
    assert.throws(() => parseLeadProof({ version: null, lines: [{ id: 'line-1', text: 'x', need: 'look', mark }] }), ValidationError)
})
