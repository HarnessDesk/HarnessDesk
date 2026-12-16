import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

test('the headless staging tree contains UI and resolved production dependencies, excluding native and test artifacts', async t => {
  const { stageHeadless } = await import('./package-headless.mjs')
  const fixture = await mkdtemp(join(tmpdir(), 'hd-package-test-'))
  t.after(() => rm(fixture, { recursive: true, force: true }))
  const host = join(fixture, 'packages/server')
  const dependency = join(fixture, 'packages/dep')
  const dest = join(fixture, 'stage')
  const put = async (base, path, body) => {
    const file = join(base, path)
    await mkdir(join(file, '..'), { recursive: true })
    await writeFile(file, body)
  }
  await put(host, 'package.json', JSON.stringify({ name: '@harnessdesk/server', type: 'module', files: ['dist'],
    dependencies: { '@harnessdesk/dep': 'workspace:*' }, optionalDependencies: { 'native-example': '*' } }))
  await put(host, 'dist/src/bin.js', "import value from '@harnessdesk/dep'; console.log(value)")
  await put(host, 'dist/test/example.js', 'test')
  await put(dependency, 'package.json', JSON.stringify({ name: '@harnessdesk/dep', type: 'module', files: ['dist'], exports: './dist/value.js' }))
  await put(dependency, 'dist/value.js', "export default 'packaged'")
  await put(dependency, 'dist/native/darwin-arm64/helper', 'native')
  await put(fixture, 'packages/ui/dist/index.html', 'interface')
  await mkdir(join(host, 'node_modules/@harnessdesk'), { recursive: true })
  await symlink(dependency, join(host, 'node_modules/@harnessdesk/dep'))
  await stageHeadless({ root: fixture, destination: dest, version: '1.2.3', target: 'linux-arm64' })
  assert.equal(await readFile(join(dest, 'host-version'), 'utf8'), '1.2.3\n')
  assert.equal(await readFile(join(dest, 'ui/index.html'), 'utf8'), 'interface')
  assert.equal(execFileSync(process.execPath, [join(dest, 'dist/src/bin.js')], { encoding: 'utf8' }), 'packaged\n')
  await assert.rejects(readFile(join(dest, 'dist/test/example.js')), { code: 'ENOENT' })
  await assert.rejects(readFile(join(dest, 'node_modules/@harnessdesk/dep/dist/native/darwin-arm64/helper')), { code: 'ENOENT' })
})
