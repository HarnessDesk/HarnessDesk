import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseClientMessage, ValidationError } from '../src/index.js'

for (const method of ['transcripts/search', 'transcripts/searchPage']) test(`${method} takes an optional boolean for tool output`, () => {
  const request = (params: unknown) => parseClientMessage({ id: 1, method, params })
  assert.deepEqual(request({ query: 'words' }).params, { query: 'words', includeTools: undefined })
  assert.deepEqual(request({ query: 'words', includeTools: true }).params, { query: 'words', includeTools: true })
  assert.deepEqual(request({ query: 'words', includeTools: false }).params, { query: 'words', includeTools: false })
  assert.equal((request({ query: 'words', includeTools: null }).params as { includeTools?: boolean }).includeTools, undefined)
  for (const includeTools of ['true', 1]) assert.throws(() => request({ query: 'words', includeTools }), ValidationError)
})
