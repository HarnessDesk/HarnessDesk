import assert from 'node:assert/strict'
import { test } from 'node:test'
import { terminalsIn } from '../src/terminal-shells.js'

const BEGAN = 'Mon Dec 28 10:00:00 2026'
/** pid, parent, group, the group in front, terminal, program: one line as `ps` prints it. */
const table = (...rows: readonly (readonly [number, number, number, number, string, string])[]): string =>
  rows.map(([pid, parent, group, front, tty, name]) => `${pid} ${parent} ${group} ${front} ${tty} ${BEGAN} ${name}`).join('\n')
const desk = [100, 1, 100, 0, '??', '/opt/example/desk'] as const
const running = (...rows: readonly (readonly [number, number, number, number, string, string])[]) =>
  terminalsIn(table(desk, ...rows), 100, 'zsh').map(({ pid, running }) => ({ pid, running }))

test('a shell at its prompt runs nothing, its own helper included', () => {
  assert.deepEqual(running([200, 100, 200, 200, 'ttys001', '-zsh']), [{ pid: 200, running: [] }])
  assert.deepEqual(running([200, 100, 200, 200, 'ttys001', '-zsh'], [201, 200, 201, 200, 'ttys001', '/opt/example/gitstatusd-darwin-arm64']),
    [{ pid: 200, running: [] }])
})

test('what a shell runs is named once, by the command and not by what it starts', () => {
  assert.deepEqual(running([200, 100, 200, 210, 'ttys001', '-zsh'], [210, 200, 210, 210, 'ttys001', '/usr/bin/python3'],
    [211, 210, 210, 210, 'ttys001', '/usr/bin/python3'], [212, 210, 210, 210, 'ttys001', 'node']), [{ pid: 200, running: ['python3'] }])
})

test('a job in the background still counts while the shell is at its prompt', () => {
  assert.deepEqual(running([200, 100, 200, 200, 'ttys001', '-zsh'], [220, 200, 220, 200, 'ttys001', 'node']), [{ pid: 200, running: ['node'] }])
})

test('a sandbox between the terminal and its shell is not something that runs', () => {
  assert.deepEqual(running([200, 100, 200, 200, 'ttys001', '/usr/bin/sandbox-exec'], [201, 200, 200, 200, 'ttys001', '/bin/zsh']),
    [{ pid: 201, running: [] }])
})

test('a command that took the shell\'s place is what runs', () => {
  assert.deepEqual(running([200, 100, 200, 200, 'ttys001', '/usr/bin/python3']), [{ pid: 200, running: ['python3'] }])
})

test('terminals of other programs, and processes without one, are not ours', () => {
  assert.deepEqual(running([300, 1, 300, 310, 'ttys002', '-zsh'], [310, 300, 310, 310, 'ttys002', 'node'], [120, 100, 120, 0, '??', 'node']), [])
})
