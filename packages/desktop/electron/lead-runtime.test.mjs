import assert from 'node:assert/strict'
import { readFile, mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { LEAD_NODE, LEAD_NODE_RESOURCE, leadNodeLayout, leadRuntimes } from './lead-runtime.mjs'

const versions = { node: '24.19.0', electron: '42.11.10' }

test("a packaged app offers its own runtime first, then the Node it bundles for the Lead", () => {
  assert.deepEqual(leadRuntimes({ execPath: '/Applications/HarnessDesk.app/Contents/MacOS/HarnessDesk', versions, resourcesPath: '/Applications/HarnessDesk.app/Contents/Resources', packaged: true, platform: 'darwin', arch: 'arm64' }), [
    { binary: '/Applications/HarnessDesk.app/Contents/MacOS/HarnessDesk', version: '24.19.0', electron: true, label: "this app's runtime" },
    { binary: `/Applications/HarnessDesk.app/Contents/Resources/${LEAD_NODE_RESOURCE}`, version: LEAD_NODE.version, electron: false, label: 'the bundled runtime' },
  ])
})

test('a development launch has no bundled Node to offer', () => {
  assert.deepEqual(leadRuntimes({ execPath: '/demo/electron', versions, resourcesPath: '/demo/resources', packaged: false, desktopPath: '/demo/desktop', platform: 'darwin', arch: 'arm64' }),
    [{ binary: '/demo/electron', version: '24.19.0', electron: true, label: "this app's runtime" }])
})

test('main hands the host these candidates', async () => {
  const source = await readFile(new URL('./main.mjs', import.meta.url), 'utf8')
  assert.match(source, /import\s*\{\s*leadRuntimes\s*\}\s*from ['"]\.\/lead-runtime\.mjs['"]/)
  assert.match(source, /leadRuntimes: leadRuntimes\(\{ execPath: process\.execPath, versions: process\.versions, resourcesPath: process\.resourcesPath, packaged: app\.isPackaged, arch: process\.arch \}\)/)
})


test('a development launch offers an existing fetched runtime after the app runtime', async t => {
  const desktopPath = await mkdtemp(join(tmpdir(), 'hd-lead-dev-'))
  t.after(() => rm(desktopPath, { recursive: true, force: true }))
  const binary = join(desktopPath, '.lead-node', 'arm64', 'bin', 'node')
  await mkdir(join(desktopPath, '.lead-node', 'arm64', 'bin'), { recursive: true })
  await writeFile(binary, 'fixture')
  const candidates = leadRuntimes({ execPath: '/demo/electron', versions, resourcesPath: '/demo/resources', packaged: false, desktopPath, platform: 'darwin', arch: 'arm64' })
  assert.equal(candidates.length, 2)
  assert.deepEqual(candidates[1], { binary, version: LEAD_NODE.version, electron: false, label: 'the fetched runtime' })
  assert.equal(leadRuntimes({ execPath: '/demo/electron', versions, packaged: false, desktopPath, platform: 'darwin', arch: 'x64' }).length, 1)
})

test('a packaged Windows app offers the node.exe it bundles beside its own runtime', () => {
  const resources = 'C:\\Users\\jane\\AppData\\Local\\Programs\\HarnessDesk\\resources'
  const [own, bundled] = leadRuntimes({ execPath: 'C:\\HarnessDesk.exe', versions, resourcesPath: resources, packaged: true, platform: 'win32', arch: 'x64' })
  assert.equal(own.binary, 'C:\\HarnessDesk.exe')
  assert.equal(bundled.label, 'the bundled runtime')
  assert.equal(bundled.version, LEAD_NODE.version)
  assert.match(bundled.binary, /lead-node[\\/]node\.exe$/)
  assert.equal(leadNodeLayout('win32', 'x64').resource, 'lead-node/node.exe')
})

test('a packaged Linux app offers the bin/node it bundles beside its own runtime', () => {
  const [own, bundled] = leadRuntimes({ execPath: '/opt/HarnessDesk/harnessdesk', versions, resourcesPath: '/opt/HarnessDesk/resources', packaged: true, platform: 'linux', arch: 'x64' })
  assert.equal(own.binary, '/opt/HarnessDesk/harnessdesk')
  assert.equal(bundled.label, 'the bundled runtime')
  assert.equal(bundled.binary, '/opt/HarnessDesk/resources/lead-node/bin/node')
  assert.deepEqual(leadNodeLayout('linux', 'x64'), { sha256: LEAD_NODE.linux.x64, folder: 'linux-x64', binary: 'bin/node', resource: 'lead-node/bin/node', archive: `node-v${LEAD_NODE.version}-linux-x64`, extension: 'tar.gz' })
})

test('a platform or architecture with no pinned Node offers only the app runtime', () => {
  assert.equal(leadNodeLayout('linux', 'arm64'), null)
  assert.equal(leadNodeLayout('win32', 'arm64'), null)
  assert.equal(leadNodeLayout('freebsd', 'x64'), null)
  assert.deepEqual(leadRuntimes({ execPath: '/usr/bin/harnessdesk', versions, resourcesPath: '/opt/resources', packaged: true, platform: 'linux', arch: 'arm64' }),
    [{ binary: '/usr/bin/harnessdesk', version: '24.19.0', electron: true, label: "this app's runtime" }])
})
