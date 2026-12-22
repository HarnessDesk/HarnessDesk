import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

import { agentSdkPin, fetchAgentSdk } from './fetch-agent-sdk.mjs'

const write = (path, content) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, content) }

/** A stand-in repository pinning one SDK version, and the registry tarball its lockfile vouches for. */
const rig = (t, { binary = 'x64 binary' } = {}) => {
  const root = mkdtempSync(join(tmpdir(), 'hd-agent-sdk-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  write(join(root, 'tar/package/claude'), binary)
  write(join(root, 'tar/package/package.json'), '{}')
  assert.equal(spawnSync('tar', ['-czf', join(root, 'x64.tgz'), '-C', join(root, 'tar'), 'package']).status, 0)
  const archive = readFileSync(join(root, 'x64.tgz'))
  const integrity = `sha512-${createHash('sha512').update(archive).digest('base64')}`
  write(join(root, 'packages/claude-acp/package.json'), JSON.stringify({ dependencies: { '@anthropic-ai/claude-agent-sdk': '1.2.3' } }))
  write(join(root, 'pnpm-lock.yaml'), ['arm64', 'x64'].map((arch) => `  '@anthropic-ai/claude-agent-sdk-darwin-${arch}@1.2.3':\n    resolution: {integrity: ${arch === 'x64' ? integrity : 'sha512-other'}}\n`).join('\n'))
  const asked = []
  const fetch = async (url) => { asked.push(url); return { ok: true, status: 200, arrayBuffer: async () => archive } }
  return { root, into: join(root, 'staged'), fetch, asked, log: () => {} }
}

const installArm64 = (root) => {
  const dir = join(root, 'node_modules/.pnpm/@anthropic-ai+claude-agent-sdk-darwin-arm64@1.2.3/node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64')
  write(join(dir, 'claude'), 'arm64 binary')
  write(join(dir, 'package.json'), '{}')
}

test('the pin is the version claude-acp names and the integrity the lockfile records for that architecture', (t) => {
  const { root } = rig(t)
  assert.deepEqual(agentSdkPin({ arch: 'arm64', root }), {
    name: 'claude-agent-sdk-darwin-arm64', full: '@anthropic-ai/claude-agent-sdk-darwin-arm64', version: '1.2.3', integrity: 'sha512-other',
  })
})

test('the real repository has a pin for both macOS architectures', () => {
  for (const arch of ['arm64', 'x64']) assert.match(agentSdkPin({ arch }).integrity, /^sha512-/)
})

test("packing x64 where only arm64 is installed stages the registry's x64 package, once", async (t) => {
  const { root, into, fetch, asked, log } = rig(t)
  installArm64(root)
  const dest = await fetchAgentSdk({ arch: 'x64', root, into, fetch, log, downloads: true, registry: 'https://registry.example.com' })
  assert.equal(dest, join(into, 'darwin-x64'))
  assert.equal(readFileSync(join(dest, 'claude'), 'utf8'), 'x64 binary')
  assert.deepEqual(asked, ['https://registry.example.com/@anthropic-ai/claude-agent-sdk-darwin-x64/-/claude-agent-sdk-darwin-x64-1.2.3.tgz'])
  await fetchAgentSdk({ arch: 'x64', root, into, fetch, log, downloads: true })
  assert.equal(asked.length, 1, 'a staged copy for the same pin is kept')
})

test('an installed package for the target is copied without asking the network', async (t) => {
  const { root, into, fetch, asked, log } = rig(t)
  installArm64(root)
  const dest = await fetchAgentSdk({ arch: 'arm64', root, into, fetch, log, downloads: false })
  assert.equal(readFileSync(join(dest, 'claude'), 'utf8'), 'arm64 binary')
  assert.deepEqual(asked, [])
})

test('bytes the lockfile does not vouch for are refused and nothing is staged', async (t) => {
  const { root, into, log } = rig(t)
  const fetch = async () => ({ ok: true, status: 200, arrayBuffer: async () => Buffer.from('not the package') })
  await assert.rejects(fetchAgentSdk({ arch: 'x64', root, into, fetch, log, downloads: true }), /integrity mismatch/)
  assert.throws(() => readFileSync(join(into, 'darwin-x64', 'claude')), { code: 'ENOENT' })
})

test('with downloads disabled and nothing installed, packing is refused', async (t) => {
  const { root, into, fetch, asked, log } = rig(t)
  await assert.rejects(fetchAgentSdk({ arch: 'x64', root, into, fetch, log, downloads: false }), /downloads are disabled/)
  assert.deepEqual(asked, [])
})
