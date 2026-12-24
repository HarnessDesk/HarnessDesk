import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { nextVersion } from './next-version.mjs'

const scripts = dirname(fileURLToPath(import.meta.url))
const link = version => `const DOWNLOAD = 'https://github.com/HarnessDesk/HarnessDesk/releases/download/v${version}/HarnessDesk-${version}-arm64.dmg'\n`

/** `bump` writes beside its own folder, so it runs from a copy of the scripts over three small files. */
const bump = (version, tags = ['v1.2.3']) => {
  const root = mkdtempSync(join(tmpdir(), 'hd-release-bump-'))
  try {
    mkdirSync(join(root, 'script'))
    for (const name of readdirSync(scripts)) if (name.endsWith('.mjs')) cpSync(join(scripts, name), join(root, 'script', name))
    const files = { app: 'package.json', desktop: 'packages/desktop/package.json', demo: 'packages/ui/site-demo/fake-host.ts' }
    const write = (path, text) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text) }
    write(files.app, '{\n  "version": "1.2.3"\n}\n')
    write(files.desktop, '{\n  "version": "1.2.3"\n}\n')
    write(files.demo, link('1.2.3'))
    const git = (...args) => assert.equal(spawnSync('git', ['-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], { cwd: root }).status, 0, args.join(' '))
    git('init', '-q')
    git('add', '.')
    git('commit', '-qm', 'one')
    for (const tag of tags) git('tag', tag)
    git('remote', 'add', 'origin', root)
    const run = spawnSync(process.execPath, [join(root, 'script/release.mjs'), 'bump', ...(version ? [version] : [])], { encoding: 'utf8' })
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

test('bump with nothing said takes the next beta', () => {
  assert.equal(bump(undefined, ['v1.2.3', 'v1.3.0-beta.9']).app, '1.3.0-beta.10')
})

test('the next version follows what is published', () => {
  const published = ['0.7.3', '0.8.0-beta.2', '0.8.0-beta.10', '0.7.2', 'not-a-version']
  assert.equal(nextVersion(undefined, published), '0.8.0-beta.11')
  assert.equal(nextVersion('beta', ['0.8.0', '0.8.0-beta.3']), '0.9.0-beta.1')
  assert.equal(nextVersion('stable', published), '0.8.0')
  assert.equal(nextVersion('patch', published), '0.7.4')
  assert.equal(nextVersion('minor', published), '0.8.0')
  assert.equal(nextVersion('major', published), '1.0.0')
})

test('a version said by hand wins, unless updates could not go forward to it', () => {
  const published = ['0.7.3', '0.8.0-beta.1']
  assert.equal(nextVersion('0.9.0-beta.1', published), '0.9.0-beta.1')
  assert.equal(nextVersion('0.7.4', published), '0.7.4')
  assert.throws(() => nextVersion('0.8.0-beta.1', published), /already published/)
  assert.throws(() => nextVersion('0.7.2', published), /older than 0\.7\.3/)
  assert.throws(() => nextVersion('0.7.4-beta.1', published), /older than 0\.8\.0-beta\.1/)
  assert.throws(() => nextVersion('stable', ['0.8.0']), /no beta/)
  assert.throws(() => nextVersion('v0.9', published), /doesn't look like/)
})
