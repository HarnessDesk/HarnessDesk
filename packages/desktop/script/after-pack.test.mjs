import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

const mode = (path) => statSync(path).mode & 0o777

test('every packed file and folder can be read by everyone, and only what could run still can', { skip: process.platform === 'win32' }, async (t) => {
  const { afterPack } = await import('./after-pack.mjs')
  const top = mkdtempSync(join(tmpdir(), 'hd-after-pack-'))
  t.after(() => rmSync(top, { recursive: true, force: true }))
  const outside = join(top, 'outside')
  const out = join(top, 'app')
  const folder = join(out, 'HarnessDesk.app/Contents/Resources')
  mkdirSync(folder, { recursive: true })
  writeFileSync(outside, '')
  chmodSync(outside, 0o600)
  for (const [name, bits] of [['private.js', 0o600], ['tool', 0o700], ['public.js', 0o644]]) {
    writeFileSync(join(folder, name), '')
    chmodSync(join(folder, name), bits)
  }
  symlinkSync(outside, join(folder, 'link'))
  chmodSync(folder, 0o700)
  await afterPack({ appOutDir: out })
  assert.equal(mode(join(folder, 'private.js')), 0o644)
  assert.equal(mode(join(folder, 'tool')), 0o755)
  assert.equal(mode(join(folder, 'public.js')), 0o644)
  assert.equal(mode(folder), 0o755)
  assert.equal(mode(outside), 0o600, 'a link is not followed out of the app')
})

test('electron-builder runs it, after the files are copied and before the app is signed', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(manifest.build.afterPack, './script/after-pack.mjs')
})
