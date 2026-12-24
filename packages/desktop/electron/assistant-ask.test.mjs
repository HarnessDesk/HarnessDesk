import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createAskFront } from './assistant-ask.mjs'

const changed = (...ids) => ({ method: 'assistants/changed', params: { assistants: [], everyone: false, asking: ids.map((id) => ({ id })) } })

test('each new question brings the window forward once', () => {
  let shown = 0
  const front = createAskFront(() => { shown++ })
  front(changed())
  front({ method: 'sync', params: {} })
  front(undefined)
  assert.equal(shown, 0)
  front(changed('one'))
  assert.equal(shown, 1)
  // Another assistant was changed in Settings, or one answer came in: the open question is not new.
  front(changed('one'))
  assert.equal(shown, 1)
  front(changed('one', 'two'))
  assert.equal(shown, 2)
  front(changed('two'))
  front(changed())
  assert.equal(shown, 2)
  front(changed('three'))
  assert.equal(shown, 3)
})
