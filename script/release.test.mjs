import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const scripts = dirname(fileURLToPath(import.meta.url))
const link = version => `const DOWNLOAD = 'https://github.com/HarnessDesk/HarnessDesk/releases/download/v${version}/HarnessDesk-${version}-arm64.dmg'\n`

/** `bump` writes beside its own folder, so it runs from a copy of the scripts over three small files. */
const bump = version => {
  const root = mkdtempSync(join(tmpdir(), 'hd-release-bump-'))
  try {
    mkdirSync(join(root, 'script'))
    for (const name of readdirSync(scripts)) if (name.endsWith('.mjs')) cpSync(join(scripts, name), join(root, 'script', name))
    const files = { app: 'package.json', desktop: 'packages/desktop/package.json', demo: 'packages/ui/site-demo/fake-host.ts' }
    const write = (path, text) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text) }
    write(files.app, '{\n  "version": "1.2.3"\n}\n')
    write(files.desktop, '{\n  "version": "1.2.3"\n}\n')
    write(files.demo, link('1.2.3'))
    const run = spawnSync(process.execPath, [join(root, 'script/release.mjs'), 'bump', version], { encoding: 'utf8' })
    assert.equal(run.status, 0, run.stderr)
    const read = path => readFileSync(join(root, path), 'utf8')
    return { app: JSON.parse(read(files.app)).version, desktop: JSON.parse(read(files.desktop)).version, demo: read(files.demo) }
  } finally { rmSync(root, { recursive: true, force: true }) }
}

test('a finished release moves both versions and the site demo\'s download link', () => {
  assert.deepEqual(bump('1.3.0'), { app: '1.3.0', desktop: '1.3.0', demo: link('1.3.0') })
})

test('a beta moves both versions and leaves the site offering the finished release', () => {
  assert.deepEqual(bump('1.3.0-beta.1'), { app: '1.3.0-beta.1', desktop: '1.3.0-beta.1', demo: link('1.2.3') })
})
