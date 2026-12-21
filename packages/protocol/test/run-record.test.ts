import assert from 'node:assert/strict'
import { test } from 'node:test'

import { parseClientMessage, runRecordPage, ValidationError, type RunRecordEntry } from '../src/index.js'

const request = (params: unknown) => parseClientMessage({ id: 1, method: 'runRecord/read', params })

test('runRecord/read takes a folder and a strict query', () => {
  assert.doesNotThrow(() => request({ root: '/work/acme' }))
  assert.doesNotThrow(() => request({ root: '/work/acme', limit: 500, before: 0, kinds: ['job', 'consent', 'publication', 'delivered', 'turn'], sessionId: 's1', turnId: 't1' }))
  for (const params of [
    {},
    { root: '' },
    { root: '/work/acme', limit: 0 },
    { root: '/work/acme', limit: 501 },
    { root: '/work/acme', limit: 1.5 },
    { root: '/work/acme', before: -1 },
    { root: '/work/acme', kinds: [] },
    { root: '/work/acme', kinds: ['rewrite'] },
    { root: '/work/acme', turnId: '' },
    { root: '/work/acme', sessionId: 'x'.repeat(201) },
    // A read names nothing else: no project of its own, nothing to rewrite or delete.
    { root: '/work/acme', project: '/elsewhere' },
    { root: '/work/acme', delete: true },
  ]) assert.throws(() => request(params), ValidationError, JSON.stringify(params))
})

test('a page is newest first and never splits entries made in the same millisecond', () => {
  const turn = (at: number, turnId: string): RunRecordEntry => ({ kind: 'turn', at, turn: { runtime: 'fake', sessionId: 's1', turnId }, changed: [] })
  const entries = [turn(1, 'a'), turn(2, 'b'), turn(2, 'c'), turn(3, 'd')]
  const first = runRecordPage('/work/acme', entries, { limit: 2 })
  assert.deepEqual(first.entries.map((entry) => entry.kind === 'turn' && entry.turn.turnId), ['d', 'c', 'b'], 'the later of a tie first, and the tie whole')
  assert.equal(first.more, true)
  const rest = runRecordPage('/work/acme', entries, { limit: 2, before: 2 })
  assert.deepEqual(rest.entries.map((entry) => entry.kind === 'turn' && entry.turn.turnId), ['a'])
  assert.equal(rest.more, false)
  assert.deepEqual(runRecordPage('/work/acme', entries, { turnId: 'b' }).entries.length, 1)
  assert.deepEqual(runRecordPage('/work/acme', entries, { kinds: ['job'] }).entries, [])
})
