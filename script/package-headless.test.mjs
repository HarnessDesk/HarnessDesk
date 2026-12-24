import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readlink, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

test('the archive carries none of the host\'s source, which is how a host knows it was installed rather than run from a checkout', async t => {
  const { stageHeadless } = await import('./package-headless.mjs')
  const fixture = await realpath(await mkdtemp(join(tmpdir(), 'hd-package-source-')))
  t.after(() => rm(fixture, { recursive: true, force: true }))
  const host = join(fixture, 'packages/server')
  const put = async (path, body) => {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, body)
  }
  // The real host's published files, so a change to them that would carry the source fails here.
  const { files } = JSON.parse(await readFile(new URL('../packages/server/package.json', import.meta.url), 'utf8'))
  await put(join(host, 'package.json'), JSON.stringify({ name: '@harnessdesk/server', type: 'module', files }))
  for (const file of files) await put(join(host, file, 'kept'), 'published')
  await put(join(host, 'dist/src/bin.js'), '')
  await put(join(host, 'src/bin.ts'), 'source')
  await put(join(fixture, 'packages/ui/dist/index.html'), 'interface')
  await put(join(fixture, 'packages/cli/package.json'), JSON.stringify({ name: '@harnessdesk/cli', files: [] }))
  const dest = join(fixture, 'stage')
  await stageHeadless({ root: fixture, destination: dest, version: '1.2.3', target: 'linux-x64' })
  assert.equal(await readFile(join(dest, 'packages/server/dist/src/bin.js'), 'utf8'), '')
  await assert.rejects(readFile(join(dest, 'packages/server/src/bin.ts')), { code: 'ENOENT' })
})

test('the headless staging tree contains UI and resolved production dependencies, excluding native and test artifacts', async t => {
  const { stageHeadless } = await import('./package-headless.mjs')
  const fixture = await realpath(await mkdtemp(join(tmpdir(), 'hd-package-test-')))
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
  // An agent bridge the host runs by path, not as a dependency.
  await put(fixture, 'packages/claude-acp/package.json', JSON.stringify({ name: '@harnessdesk/claude-acp', type: 'module', files: ['dist'] }))
  await put(fixture, 'packages/claude-acp/dist/src/main.js', 'bridge')
  await put(fixture, 'packages/cli/package.json', JSON.stringify({ name: '@harnessdesk/cli', files: [] }))
  await mkdir(join(host, 'node_modules/@harnessdesk'), { recursive: true })
  await symlink(dependency, join(host, 'node_modules/@harnessdesk/dep'))
  await stageHeadless({ root: fixture, destination: dest, version: '1.2.3', target: 'linux-arm64' })
  const server = join(dest, 'packages/server')
  assert.equal(await readFile(join(server, 'host-version'), 'utf8'), '1.2.3\n')
  assert.equal(await readFile(join(dest, 'packages/ui/dist/index.html'), 'utf8'), 'interface')
  assert.equal(execFileSync(process.execPath, [join(server, 'dist/src/bin.js')], { encoding: 'utf8' }), 'packaged\n')
  // The host finds its sibling packages at ../<package> from its own folder, as in the repository.
  assert.equal(await readFile(join(server, '../dep/dist/value.js'), 'utf8'), "export default 'packaged'")
  assert.equal(await readFile(join(server, '../claude-acp/dist/src/main.js'), 'utf8'), 'bridge')
  await assert.rejects(readFile(join(server, 'dist/test/example.js')), { code: 'ENOENT' })
  await assert.rejects(readFile(join(server, '../dep/dist/native/darwin-arm64/helper')), { code: 'ENOENT' })
})

const here = `${process.platform}-${process.arch}`
test('the launcher keeps using the Node it was installed with when PATH has none', {
  skip: !['linux-x64', 'linux-arm64', 'darwin-arm64'].includes(here),
}, async t => {
  const { stageHeadless } = await import('./package-headless.mjs')
  const fixture = await realpath(await mkdtemp(join(tmpdir(), 'hd-launcher-test-')))
  t.after(() => rm(fixture, { recursive: true, force: true }))
  const host = join(fixture, 'packages/server')
  await mkdir(join(host, 'dist/src'), { recursive: true })
  await mkdir(join(fixture, 'packages/ui/dist'), { recursive: true })
  await writeFile(join(host, 'package.json'), JSON.stringify({ name: '@harnessdesk/server', type: 'module', files: ['dist'] }))
  await writeFile(join(host, 'dist/src/bin.js'), 'console.log(process.execPath)')
  await writeFile(join(fixture, 'packages/ui/dist/index.html'), 'interface')
  await mkdir(join(fixture, 'packages/cli'))
  await writeFile(join(fixture, 'packages/cli/package.json'), JSON.stringify({ name: '@harnessdesk/cli', files: [] }))
  const dest = join(fixture, 'stage')
  await stageHeadless({ root: fixture, destination: dest, version: '1.2.3', target: here })
  // Only the install shell knows the version manager's folder. An SSH command does not.
  const home = join(fixture, 'home')
  const system = join(fixture, 'system')
  await mkdir(home)
  await mkdir(system)
  for (const tool of ['dirname', 'readlink', 'uname', 'cat', 'mkdir', 'ln', 'rm', 'sh']) {
    const path = execFileSync('/bin/sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).trim()
    await symlink(path, join(system, tool))
  }
  execFileSync('/bin/sh', [join(dest, 'install.sh')], { env: { HOME: home, PATH: `${dirname(process.execPath)}:${system}` } })
  const bare = { HOME: home, PATH: system }
  const launcher = join(home, '.local/bin/harnessdesk-host')
  assert.equal(execFileSync(launcher, ['status'], { env: bare, encoding: 'utf8' }).trim(), process.execPath)
  // A Node that has since been removed falls back to PATH, and says so when there is none.
  await writeFile(join(dest, 'node-path'), join(fixture, 'gone') + '\n')
  assert.throws(() => execFileSync(launcher, ['status'], { env: bare, stdio: 'pipe' }), error => error.status === 69)
})

/** A host and a command in one fixture tree, each printing what it was started with. */
const commandFixture = async (t, name) => {
  const { stageHeadless } = await import('./package-headless.mjs')
  const fixture = await realpath(await mkdtemp(join(tmpdir(), name)))
  t.after(() => rm(fixture, { recursive: true, force: true }))
  const put = async (path, body) => {
    await mkdir(dirname(join(fixture, path)), { recursive: true })
    await writeFile(join(fixture, path), body)
  }
  const { bin, files } = JSON.parse(await readFile(new URL('../packages/cli/package.json', import.meta.url), 'utf8'))
  await put('packages/server/package.json', JSON.stringify({ name: '@harnessdesk/server', type: 'module', files: ['dist'] }))
  await put('packages/server/dist/src/bin.js', 'console.log("host")')
  // The real command's entry and published files, so moving either fails here and not on a person's server.
  await put('packages/cli/package.json', JSON.stringify({ name: '@harnessdesk/cli', type: 'module', files, bin }))
  await put(join('packages/cli', bin.harnessdesk), 'console.log(JSON.stringify([process.env.HARNESSDESK_HOME, ...process.argv.slice(2)]))')
  await put('packages/cli/src/bin.ts', 'source')
  await put('packages/ui/dist/index.html', 'interface')
  await put('home/keep', '')
  const dest = join(fixture, 'stage'), home = join(fixture, 'home')
  await stageHeadless({ root: fixture, destination: dest, version: '1.2.3', target: here })
  const env = { HOME: home, PATH: `${dirname(process.execPath)}:/usr/bin:/bin` }
  const install = () => execFileSync('/bin/sh', [join(dest, 'install.sh')], { env, encoding: 'utf8' })
  return { dest, home, env, install, command: join(home, '.local/bin/harnessdesk') }
}

const supported = { skip: !['linux-x64', 'linux-arm64', 'darwin-arm64'].includes(here) }
test('the archive installs the harnessdesk command beside the host, and it talks to the background host', supported, async t => {
  const { dest, home, env, install, command } = await commandFixture(t, 'hd-command-test-')
  await assert.rejects(readFile(join(dest, 'packages/cli/src/bin.ts')), { code: 'ENOENT' })
  install()
  const ask = extra => JSON.parse(execFileSync(command, ['sessions', '--json'], { env: { ...env, ...extra }, encoding: 'utf8' }))
  // The host keeps a home of its own. Without this the command would look for the app's and find no desk.
  assert.deepEqual(ask({}), [join(home, '.harnessdesk-host'), 'sessions', '--json'])
  assert.deepEqual(ask({ HARNESSDESK_HOME: '/srv/desk' }), ['/srv/desk', 'sessions', '--json'])
  assert.equal(execFileSync(join(home, '.local/bin/harnessdesk-host'), { env, encoding: 'utf8' }), 'host\n')
  // Installing the same archive again changes nothing and still succeeds.
  install()
  assert.equal(await readlink(command), join(dest, 'bin/harnessdesk'))
})

test('installing the host leaves a harnessdesk command that is already there alone, and says so', supported, async t => {
  const { home, env, install, command } = await commandFixture(t, 'hd-command-kept-')
  await mkdir(dirname(command), { recursive: true })
  await writeFile(command, 'theirs', { mode: 0o755 })
  assert.match(install(), /harnessdesk is already there and was left alone/)
  assert.equal(await readFile(command, 'utf8'), 'theirs')
  assert.equal(execFileSync(join(home, '.local/bin/harnessdesk-host'), { env, encoding: 'utf8' }), 'host\n')
})

test('archives carry no metadata that other systems would warn about', async () => {
  const { archiveArgs } = await import('./package-headless.mjs')
  const args = archiveArgs('/tmp/out.tar.gz', '/tmp/stage')
  assert.deepEqual(args.slice(-5), ['-czf', '/tmp/out.tar.gz', '-C', '/tmp/stage', 'harnessdesk-host'])
  assert.deepEqual(args.slice(0, -5), process.platform === 'darwin' ? ['--no-xattrs', '--no-mac-metadata'] : [])
})
