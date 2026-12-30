import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseClientMessage, ValidationError } from '../src/index.js'

for (const method of ['transcripts/search', 'transcripts/searchPage']) test(`${method} takes an optional boolean for tool output`, () => {
  const request = (params: unknown) => parseClientMessage({ id: 1, method, params })
  // The paged search also takes `namesOnly` and `includeTeamSeats`, so absent ones are listed beside the query there.
  const names = method === 'transcripts/searchPage' ? { namesOnly: undefined, includeTeamSeats: undefined } : {}
  assert.deepEqual(request({ query: 'words' }).params, { query: 'words', includeTools: undefined, ...names })
  assert.deepEqual(request({ query: 'words', includeTools: true }).params, { query: 'words', includeTools: true, ...names })
  assert.deepEqual(request({ query: 'words', includeTools: false }).params, { query: 'words', includeTools: false, ...names })
  assert.equal((request({ query: 'words', includeTools: null }).params as { includeTools?: boolean }).includeTools, undefined)
  for (const includeTools of ['true', 1]) assert.throws(() => request({ query: 'words', includeTools }), ValidationError)
})

for (const option of ['namesOnly', 'includeTeamSeats']) test(`transcripts/searchPage takes an optional boolean for ${option}`, () => {
  const request = (params: unknown) => parseClientMessage({ id: 1, method: 'transcripts/searchPage', params })
  assert.equal((request({ query: 'words', [option]: true }).params as Record<string, unknown>)[option], true)
  for (const value of ['true', 1]) assert.throws(() => request({ query: 'words', [option]: value }), ValidationError)
})
