import assert from 'node:assert/strict'
import { test } from 'node:test'

import { executableEnvironment, resolveExecutable, versionAtLeast, versionIn } from '../src/executable.js'

/**
 * Finding the agent CLI a bridge should drive. The lookups are injected: the
 * test is about what the adapter does with an answer, not about PATH.
 */

test('versionIn pulls the release triple out of whatever --version printed', () => {
  assert.equal(versionIn('2.1.240 (Claude Code)'), '2.1.240')
  assert.equal(versionIn('codex-cli 0.149.0-alpha.4.1'), '0.149.0-alpha.4.1')
  assert.equal(versionIn('tool 1.0.0-alpha-1.'), '1.0.0-alpha-1')
  assert.equal(versionIn('agent 1.0.0-rc-2+build-10.'), '1.0.0-rc-2+build-10')
  assert.equal(versionIn('agent 1.0.0+build-10.'), '1.0.0+build-10')
  assert.equal(versionIn('2026.08.11-e8db854'), '2026.08.11-e8db854')
  // A version printed inside a sentence: the stop that ends it is not part of
  // the pre-release. GitHub Copilot prints exactly this.
  assert.equal(versionIn('GitHub Copilot CLI 1.0.84-5.'), '1.0.84-5')
  assert.equal(versionIn('opencode 1.18.29.'), '1.18.29')
  assert.equal(versionIn('nightly'), 'nightly')
  assert.equal(versionIn(''), null)
  assert.equal(versionIn(null), null)
})

test('versionAtLeast orders prereleases, which a bare triple comparison cannot', () => {
  const floor = '0.2.1-alpha.3'
  // The two builds either side of the line the DeepSeek Harness key order moved on.
  assert.equal(versionAtLeast('0.2.1-alpha.2', floor), false)
  assert.equal(versionAtLeast('0.2.1-alpha.3', floor), true)
  assert.equal(versionAtLeast('0.2.1-alpha.10', floor), true, 'alpha.10 is later than alpha.3, not earlier')
  assert.equal(versionAtLeast('0.2.1-rc.1', floor), true, 'rc sorts after alpha')
  assert.equal(versionAtLeast('0.2.1', floor), true, 'a release outranks its own prereleases')
  assert.equal(versionAtLeast('0.2.2-alpha.1', floor), true)
  assert.equal(versionAtLeast('1.0.0', floor), true)
  assert.equal(versionAtLeast('0.2.0', floor), false)
  assert.equal(versionAtLeast('0.2.0-rc.2', floor), false)
  assert.equal(versionAtLeast('0.1.7-rc.2', floor), false)
  // Identifier rules that the alpha.3 floor itself does not touch but a later floor would.
  assert.equal(versionAtLeast('0.2.1-1', floor), false, 'a numeric identifier is older than an alphanumeric one')
  assert.equal(versionAtLeast('0.2.1-alpha', floor), false, 'a longer prerelease outranks its own prefix, not the other way round')
  assert.equal(versionAtLeast('0.2.1-alpha.3.1', floor), true)
  // Against a release floor, any prerelease of that release is still short of it.
  assert.equal(versionAtLeast('0.2.1-alpha.3', '0.2.1'), false)
  assert.equal(versionAtLeast('0.2.1', '0.2.1'), true)
  // What `--version` printed is read the way `versionIn` reads it.
  assert.equal(versionAtLeast('dsh 0.2.1-alpha.3 (build 7)', floor), true)
  // Unreadable stays shut.
  for (const unknown of [null, undefined, '', 'nightly']) assert.equal(versionAtLeast(unknown, floor), false)
})

test('a CLI on PATH resolves to its path and version', async () => {
  const found = await resolveExecutable(
    { command: 'claude', env: 'CLAUDE_CODE_EXECUTABLE' },
    {
      which: async (command) => (command === 'claude' ? '/opt/bin/claude' : null),
      versionOf: async (path, args) => {
        assert.equal(path, '/opt/bin/claude')
        assert.deepEqual(args, ['--version'])
        return '2.1.240 (Claude Code)'
      },
    },
  )
  assert.deepEqual(found, { path: '/opt/bin/claude', version: '2.1.240' })
})

test('an absolute command skips the PATH lookup, and custom version arguments are passed', async () => {
  const found = await resolveExecutable(
    { command: '/usr/local/bin/agent', env: 'AGENT_BIN', versionArgs: ['version', '--short'] },
    {
      which: async () => {
        throw new Error('must not be consulted for an absolute path')
      },
      versionOf: async (_path, args) => (args.join(' ') === 'version --short' ? '3.0.0' : null),
    },
  )
  assert.deepEqual(found, { path: '/usr/local/bin/agent', version: '3.0.0' })
})

test('a CLI that is not installed is null, never a throw', async () => {
  const found = await resolveExecutable(
    { command: 'claude', env: 'CLAUDE_CODE_EXECUTABLE' },
    { which: async () => null, versionOf: async () => 'never' },
  )
  assert.equal(found, null)
})

test('a CLI that cannot print a version is still driven', async () => {
  const found = await resolveExecutable(
    { command: 'agent', env: 'AGENT_BIN' },
    { which: async () => '/x/agent', versionOf: async () => null },
  )
  assert.deepEqual(found, { path: '/x/agent', version: null })
})

// The fake CLI has no extension and is marked executable, and Windows reads neither: there the walk rightly
// looks only for PATHEXT names, as the server's own test of it says (review of #228, round 1).
test('with no lookup given, a CLI on PATH is found by walking PATH (#129)', { skip: process.platform === 'win32' }, async (t) => {
  const { chmodSync, mkdtempSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = mkdtempSync(join(tmpdir(), 'hd-which-'))
  const cli = join(dir, 'hd-fake-cli')
  writeFileSync(cli, '#!/bin/sh\necho 1.2.3\n')
  chmodSync(cli, 0o755)
  const path = process.env['PATH']
  process.env['PATH'] = dir
  t.after(() => {
    process.env['PATH'] = path
  })
  const found = await resolveExecutable({ command: 'hd-fake-cli', env: 'HD_FAKE_CLI_EXECUTABLE' }, { versionOf: async () => '1.2.3' })
  assert.deepEqual(found, { path: cli, version: '1.2.3' })
})

test('a bridge is told the CLI path, and the version when it asks for one', () => {
  const spec = { command: 'agent', env: 'AGENT_EXECUTABLE' }
  const resolved = { path: '/opt/agent', version: '2.1.332' }
  assert.deepEqual(executableEnvironment(spec, resolved), { AGENT_EXECUTABLE: '/opt/agent' })
  const versioned = { ...spec, versionEnv: 'AGENT_VERSION' }
  assert.deepEqual(executableEnvironment(versioned, resolved), { AGENT_EXECUTABLE: '/opt/agent', AGENT_VERSION: '2.1.332' })
  assert.deepEqual(executableEnvironment(versioned, { path: '/opt/agent', version: null }), { AGENT_EXECUTABLE: '/opt/agent', AGENT_VERSION: '' }, 'an unread version is cleared, never left from an earlier start')
  assert.deepEqual(executableEnvironment(versioned, null), { AGENT_VERSION: '' })
})
