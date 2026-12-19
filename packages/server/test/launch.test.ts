import assert from 'node:assert/strict'
import test from 'node:test'

import { endTree, launchFor } from '../src/installs/launch.js'

const windows = { platform: 'win32' as const, env: { ComSpec: 'C:\\Windows\\system32\\cmd.exe' } }

test('a program, and any command off Windows, is started as it came', () => {
  assert.deepEqual(launchFor('/usr/local/bin/codex', ['app-server'], { platform: 'darwin' }), { command: '/usr/local/bin/codex', args: ['app-server'] })
  assert.deepEqual(launchFor('/opt/agent.cmd', ['x'], { platform: 'linux' }), { command: '/opt/agent.cmd', args: ['x'] })
  assert.deepEqual(launchFor('C:\\tools\\codex.exe', ['--version'], windows), { command: 'C:\\tools\\codex.exe', args: ['--version'] })
})

test('a batch file on Windows runs through cmd.exe as one line Node does not quote again', () => {
  const launch = launchFor('C:\\Program Files\\nodejs\\codex.cmd', ['app-server', '-c', 'model="o4"'], windows)
  assert.equal(launch.command, 'C:\\Windows\\system32\\cmd.exe')
  assert.equal(launch.windowsVerbatimArguments, true)
  assert.deepEqual(launch.args.slice(0, 3), ['/d', '/s', '/c'])
  assert.equal(launch.args[3], '"C:\\Program^ Files\\nodejs\\codex.cmd ^"app-server^" ^"-c^" ^"model=\\^"o4\\^"^""')
  assert.equal(launchFor('C:\\x\\RUN.BAT', [], windows).windowsVerbatimArguments, true, 'the extension is matched without regard to case')
})

test('every character cmd.exe acts on is escaped, so an argument cannot become a second command', () => {
  const line = launchFor('C:\\npm\\npx.cmd', ['a & calc', '%PATH%', 'x|y', 'trailing\\'], windows).args[3]!
  assert.match(line, /\^"a\^ \^&\^ calc\^"/, 'an ampersand is data')
  assert.match(line, /\^"\^%PATH\^%\^"/, 'a variable is not expanded')
  assert.match(line, /\^"x\^\|y\^"/, 'a pipe is data')
  assert.match(line, /\^"trailing\\\\\^"/, 'a trailing backslash is doubled so it cannot escape the closing quote')
})

test('a shim under node_modules/.bin passes %* on, so its arguments are escaped twice', () => {
  const line = launchFor('C:\\work\\node_modules\\.bin\\agent.cmd', ['a&b'], windows).args[3]!
  assert.match(line, /\^\^\^"a\^\^\^&b\^\^\^"/)
})

test('without ComSpec the shell is cmd.exe from the PATH', () => {
  assert.equal(launchFor('C:\\npm\\npx.cmd', [], { platform: 'win32', env: {} }).command, 'cmd.exe')
})

test('on Windows a launched process is ended with everything under it, and elsewhere nothing runs', async () => {
  const ran: string[][] = []
  const run = async (file: string, args: readonly string[]) => { ran.push([file, ...args]); return true }
  assert.equal(await endTree(4242, { platform: 'darwin', run }), false, 'off Windows the caller signals its own group')
  assert.equal(await endTree(4242, { platform: 'linux', run }), false)
  assert.deepEqual(ran, [])
  assert.equal(await endTree(4242, { platform: 'win32', env: { SystemRoot: 'D:\\Win' }, run }), true)
  assert.deepEqual(ran, [['D:\\Win\\System32\\taskkill.exe', '/pid', '4242', '/t', '/f']], 'the tree, by parent, from the system folder')
  assert.equal(await endTree(7, { platform: 'win32', env: {}, run: async () => false }), false, 'a refused taskkill leaves the caller its own signal')
})
