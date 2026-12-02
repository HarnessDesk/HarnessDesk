import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseClientMessage, ValidationError } from '../src/index.js'
const parse = (params: unknown) => parseClientMessage({ id: 1, method: 'workspace/browse', params })
test('folder-picker browse remains optional and entries mode requires an explicit root', () => {
  assert.doesNotThrow(() => parse({}))
  assert.doesNotThrow(() => parse({ path: '/project', runtime: 'agent' }))
  assert.doesNotThrow(() => parse({ mode: 'entries', root: '/project', path: '/project/src', runtime: 'agent' }))
  assert.throws(() => parse({ mode: 'entries', path: '/project' }), ValidationError)
  assert.throws(() => parse({ mode: 'unknown', root: '/project' }), ValidationError)
})

test('Agent seat checks can identify the preflight for a conversation start', () => {
  const check = (intent?: unknown) => parseClientMessage({ id: 1, method: 'agent/seat/dry', params: { ids: ['reader'], intent } })
  assert.doesNotThrow(() => check())
  assert.doesNotThrow(() => check('start'))
  assert.throws(() => check('unknown'), ValidationError)
})

test('workspace actions accept a physical directory binding and refuse malformed captures', () => {
  const folder = { path: '/project/package', identity: 'directory' }
  const actions = [
    ['workspace/open', { path: folder.path }],
    ['git/status', { root: folder.path }],
    ['git/branches', { root: folder.path }],
    ['goal/start', { root: folder.path, sentence: 'Inspect the package' }],
    ['flow/start-goal', { root: folder.path, source: 'source', token: 'preview', sentence: 'Inspect the package' }],
    ['worktree/list', { root: folder.path }],
    ['worktree/create', { root: folder.path, name: 'topic' }],
    ['agent/list', { project: folder.path }],
    ['agent/read', { id: 'reader', project: folder.path }],
    ['agent/seat/dry', { ids: ['reader'], project: folder.path }],
    ['agent/seat', { id: 'reader', cwd: folder.path, project: folder.path }],
    ['agent/create', { name: 'Reader', ceiling: 'read', seat: { runtime: 'fixture' }, to: 'project', project: folder.path }],
    ['agent/copy', { id: 'reader', from: 'builtin', to: 'project', project: folder.path }],
    ['agent/remove', { id: 'reader', origin: 'project', project: folder.path }],
    ['agent/reveal', { id: 'reader', origin: 'project', project: folder.path }],
    ['agent/ceiling/preview', { id: 'reader', origin: 'project', project: folder.path, level: 'read' }],
    ['agent/ceiling/write', { id: 'reader', origin: 'project', project: folder.path, level: 'read', digest: 'd' }],
    ['attachment/agent', { id: 'reader', origin: 'project', project: folder.path }],
    ['attachment/notes', { id: 'reader', origin: 'project', project: folder.path }],
    ['attachment/notes/clear', { id: 'reader', origin: 'project', project: folder.path, digest: 'd' }],
    ['attachment/edit/preview', { id: 'reader', origin: 'project', project: folder.path, skills: [], mcp: [] }],
    ['attachment/edit/write', { id: 'reader', origin: 'project', project: folder.path, skills: [], mcp: [], digest: 'd' }],
    ['attachment/review', { id: 'reader', origin: 'project', root: folder.path }],
    ['authoring/read', { target: { kind: 'agent', origin: 'project', id: 'reader', root: '/project' } }],
    ['authoring/agent/patch', { target: { kind: 'agent', origin: 'project', id: 'reader', root: '/project' }, expected: 'a'.repeat(64), edit: { key: 'ceiling', value: 'read' } }],
    ['authoring/save/preview', { target: { kind: 'agent', origin: 'project', id: 'reader', root: '/project' }, expected: null, source: 'fixture' }],
    ['session/create', { runtime: 'agent', options: { cwd: folder.path } }],
    ['terminal/open', { runtime: 'agent', cwd: folder.path, size: { rows: 24, cols: 80 } }],
  ] as const
  for (const [method, params] of actions) {
    const read = (expectedFolder: unknown) => parseClientMessage({ id: 1, method, params: { ...params, expectedFolder } })
    assert.deepEqual((read(folder) as { params: { expectedFolder: unknown } }).params.expectedFolder, folder, method)
    assert.doesNotThrow(() => read({ path: folder.path }))
    assert.throws(() => read({ identity: 'directory' }), ValidationError)
    assert.throws(() => read({ ...folder, identity: 7 }), ValidationError)
  }
  const verify = (folder: unknown) => parseClientMessage({ id: 1, method: 'workspace/verifyFolder', params: { folder } })
  assert.doesNotThrow(() => verify(folder))
  assert.throws(() => verify({}), ValidationError)
})
