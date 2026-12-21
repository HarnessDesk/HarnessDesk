import assert from 'node:assert/strict'
import { test } from 'node:test'

import { contributionsOf, differences, stagedManifest } from './plugins-out-of-process.mjs'

test('contributions compare by kind and the first name each carries, in order', () => {
  const instance = { contributions: [
    { kind: 'tool', name: 'git_status' },
    { kind: 'ui', label: 'Changes' },
    { kind: 'hook', event: 'preToolUse' },
    { kind: 'command', id: 'git.refresh' },
  ] }
  assert.deepEqual(contributionsOf(instance), ['command:git.refresh', 'hook:preToolUse', 'tool:git_status', 'ui:Changes'])
  assert.deepEqual(contributionsOf(undefined), [])
  assert.deepEqual(contributionsOf({}), [])
})

test('differences name what only one side offers', () => {
  assert.deepEqual(differences(['tool:a', 'tool:b'], ['tool:a', 'tool:b']), [])
  assert.deepEqual(differences(['tool:a', 'tool:b'], ['tool:b', 'tool:c']), ['only in process: tool:a', 'only installed: tool:c'])
})

test('a staged built-in keeps its manifest and gains what installing needs', () => {
  const manifest = { id: 'git', name: 'Git', permissions: ['workspace.read'] }
  assert.deepEqual(stagedManifest(manifest, '1.3.0'), {
    id: 'git', name: 'Git', permissions: ['workspace.read'], version: '0.0.0', engines: { harnessdesk: '^1.3' }, main: './index.js',
  })
  assert.deepEqual(manifest, { id: 'git', name: 'Git', permissions: ['workspace.read'] }, 'the built-in’s own manifest is untouched')
})
