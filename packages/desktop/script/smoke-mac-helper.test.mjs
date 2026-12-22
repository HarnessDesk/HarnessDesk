import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn, spawnSync } from 'node:child_process'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const helper = resolve(root, `packages/cordis-host/dist/native/darwin-${process.arch}/hd-mac-control`)
const built = process.platform === 'darwin' && existsSync(helper)

test('computer helper package ships one native executable and its policy resource', () => {
  const manifest = JSON.parse(readFileSync(resolve(root, 'packages/desktop/package.json'), 'utf8'))
  const entry = manifest.build.mac.extraResources.find(resource => resource.to === 'native/mac')
  assert.ok(entry?.filter.includes('hd-mac-control'))
  assert.ok(entry?.filter.includes('MacControl_MacControlCore.bundle/**'))
  assert.ok(manifest.build.mac.binaries.includes('Contents/Resources/native/mac/hd-mac-control'))
})
test('built macOS computer helper reports protocol version without inspecting or operating the desktop', { skip: !built }, () => {
  assert.ok(existsSync(resolve(dirname(helper), 'MacControl_MacControlCore.bundle')))
  const result = spawnSync(helper, ['--version'], { encoding: 'utf8', timeout: 5000 })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), { protocolVersion: 1, name: 'hd-mac-control' })
})
test('built helper rejects malformed requests without any desktop call', { skip: !built }, () => {
  const result = spawnSync(helper, [], { encoding: 'utf8', timeout: 5000, input: '{"protocolVersion":2,"id":"safe-smoke","operation":"permissions"}\n' })
  assert.equal(result.status, 0, result.stderr)
  const reply = JSON.parse(result.stdout)
  assert.equal(reply.id, 'safe-smoke')
  assert.equal(reply.error.code, 'version')
})
test('built helper honours stop while waiting on stdin without inspecting the desktop', { skip: !built }, async () => {
  const child = spawn(helper, [], { stdio: ['pipe', 'pipe', 'pipe'] })
  const result = new Promise((resolve, reject) => { child.once('exit', (code, signal) => resolve({ code, signal })); child.once('error', reject) })
  await new Promise(resolve => child.once('spawn', resolve))
  const started = performance.now()
  child.kill('SIGTERM')
  const timer = setTimeout(() => child.kill('SIGKILL'), 1000)
  try { assert.equal((await result).signal === 'SIGKILL', false); assert.ok(performance.now() - started < 500) }
  finally { clearTimeout(timer); child.stdin.destroy() }
})
