import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildIosControl } from './build-ios-control.mjs'
test('non-macOS skips without running compiler', async () => {
  assert.equal(await buildIosControl({ platform: 'linux', run: () => { throw Error('must not run') } }), undefined)
})

test('rebuilding installs the executable on a new inode', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'hd-ios-build-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'compiled'))
  const output = join(root, 'hd-ios-control')
  writeFileSync(output, 'old executable', { mode: 0o755 })
  writeFileSync(join(root, 'compiled', 'hd-ios-control'), 'new executable')
  const before = statSync(output)
  await buildIosControl({
    platform: 'darwin', arch: 'arm64', required: true, output,
    run: async (bin, args) => ({
      stdout: bin === 'lipo' ? 'arm64' : args.includes('--show-bin-path') ? join(root, 'compiled') : '',
    }),
  })
  const after = statSync(output)
  assert.notEqual(after.ino, before.ino)
  assert.equal(after.mode & 0o777, 0o755)
  assert.equal(readFileSync(output, 'utf8'), 'new executable')
})
test('required build refuses missing or stale architecture output', async () => {
  for (const exists of [false, true]) {
    await assert.rejects(buildIosControl({ platform: 'darwin', arch: 'arm64', required: true, remove: () => {}, exists: () => exists, run: async (bin) => ({ stdout: bin === 'lipo' ? 'x86_64' : '' }) }), /architecture|output/)
  }
})
