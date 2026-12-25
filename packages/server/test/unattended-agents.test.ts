import assert from 'node:assert/strict'
import { test } from 'node:test'
import { unattendedFor } from '../src/bootstrap.js'

const row = (over: Record<string, unknown>) => ({ id: 'mine', name: 'Mine', command: process.execPath, args: [], ...over }) as unknown as Parameters<typeof unattendedFor>[0]

test('the desk never offers Claude Code for work with nobody there, whatever the row is called', () => {
  assert.deepEqual(unattendedFor(row({ executable: { command: 'claude', env: 'X' } })), { unattended: 'never' })
  assert.deepEqual(unattendedFor(row({ id: 'work', name: 'Work', accountOf: 'mine', executable: { command: '/opt/bin/claude', env: 'X' } })), { unattended: 'never' })
  assert.deepEqual(unattendedFor(row({ account: { status: { command: 'claude', args: ['auth', 'status'] } } })), { unattended: 'never' })
  assert.deepEqual(unattendedFor(row({}), { cli: { commands: ['claude'] } } as unknown as Parameters<typeof unattendedFor>[1]), { unattended: 'never' })
  assert.deepEqual(unattendedFor(row({ id: 'claude-code', name: 'Claude', command: '/opt/bin/other' })), {}, 'a name is not the program')
})
