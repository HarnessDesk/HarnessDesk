// `session/grant` and `session/grant/set` read their params as a grant and nothing else.
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { NO_LIMITS } from '../src/grant.js'
import { ValidationError } from '../src/validate.js'
import { parseClientMessage } from '../src/wire-validators.js'

const call = (method: string, params: unknown) => parseClientMessage({ id: 1, method, params }) as unknown as { params: { grant: { write: string[] } | null } }

test('session/grant/set takes a version 1 grant or null, and nothing else', () => {
  const at = { runtime: 'codex', sessionId: 's1' }
  assert.equal(call('session/grant/set', { ...at, grant: null }).params.grant, null)
  assert.deepEqual(call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'edit', write: ['/w/a/', '/w/a/b', '/w/c'] } }).params.grant?.write, ['/w/a', '/w/c'], 'read as a grant: canonical, with a nested folder dropped')
  const refused: unknown[] = [{}, { ...NO_LIMITS, v: 2 }, { ...NO_LIMITS, write: ['relative'] }, { ...NO_LIMITS, level: 'owner' }, 'any', 7]
  for (const grant of refused) assert.throws(() => call('session/grant/set', { ...at, grant }), ValidationError)
  assert.throws(() => call('session/grant/set', at), ValidationError, 'a missing grant is not a null one')
  assert.throws(() => call('session/grant', { runtime: 'codex' }), ValidationError)
})
