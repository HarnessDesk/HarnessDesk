import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

import { embeddedCopy } from '../../src/installs/embedded.js'

/**
 * A bridge and the SDK it depends on, laid out as npm or a packaged app lays them out: the SDK beside or under the
 * bridge, and the CLI in one sibling package per platform. Placeholder names throughout.
 */
const tree = async (t: { after(fn: () => Promise<void>): void }, platforms: readonly string[]) => {
  // The real folder: resolution follows links, and the temporary folder is one on macOS.
  const root = await realpath(await mkdtemp(join(tmpdir(), 'hd-embedded-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const put = async (path: string, text: string) => {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, text)
  }
  const bridge = join(root, 'node_modules', 'acme-bridge', 'dist', 'src', 'main.js')
  await put(bridge, '')
  // Only an exports map, as the real SDK has: no `./package.json` subpath, so its manifest is read beside its entry.
  const sdk = join(root, 'node_modules', 'acme-bridge', 'node_modules', '@acme', 'agent-sdk')
  await put(join(sdk, 'package.json'), JSON.stringify({ name: '@acme/agent-sdk', exports: { '.': { default: './sdk.mjs' } }, cliVersion: '2.1.334' }))
  await put(join(sdk, 'sdk.mjs'), '')
  const paths: Record<string, string> = {}
  for (const platform of platforms) {
    const binary = platform.startsWith('win32') ? 'acme.exe' : 'acme'
    const at = join(root, 'node_modules', '@acme', `agent-sdk-${platform}`)
    await put(join(at, 'package.json'), JSON.stringify({ name: `@acme/agent-sdk-${platform}` }))
    await put(join(at, binary), '')
    paths[platform] = join(at, binary)
  }
  return { bridge, paths }
}

const ACME = { package: '@acme/agent-sdk', binary: 'acme', versionField: 'cliVersion' }

test('the copy a bridge carries is found the way its SDK finds it, for this computer only (#2700)', async (t) => {
  const { bridge, paths } = await tree(t, ['win32-x64', 'darwin-arm64', 'linux-x64', 'linux-x64-musl'])
  assert.deepEqual(embeddedCopy(bridge, ACME, { platform: 'win32', arch: 'x64' }), { path: paths['win32-x64'], version: '2.1.334' })
  assert.deepEqual(embeddedCopy(bridge, ACME, { platform: 'darwin', arch: 'arm64' }), { path: paths['darwin-arm64'], version: '2.1.334' })
  assert.equal(embeddedCopy(bridge, ACME, { platform: 'linux', arch: 'x64', musl: false })?.path, paths['linux-x64'])
  assert.equal(embeddedCopy(bridge, ACME, { platform: 'linux', arch: 'x64', musl: true })?.path, paths['linux-x64-musl'])
  // No version field named: the copy without one.
  assert.deepEqual(embeddedCopy(bridge, { package: '@acme/agent-sdk', binary: 'acme' }, { platform: 'darwin', arch: 'arm64' }), { path: paths['darwin-arm64'], version: null })
})

test('a build that carries no copy for this computer names none, and the bridge keeps its own default', async (t) => {
  const { bridge } = await tree(t, ['darwin-arm64'])
  assert.equal(embeddedCopy(bridge, ACME, { platform: 'win32', arch: 'arm64' }), null, 'no package for this platform')
  assert.equal(embeddedCopy(bridge, { ...ACME, package: '@acme/missing-sdk' }, { platform: 'darwin', arch: 'arm64' }), null, 'no SDK')
  assert.equal(embeddedCopy(bridge, { ...ACME, binary: 'other' }, { platform: 'darwin', arch: 'arm64' }), null, 'no such file')
  assert.equal(embeddedCopy('acme-bridge/dist/src/main.js', ACME, { platform: 'darwin', arch: 'arm64' }), null, 'a relative entry')
})
