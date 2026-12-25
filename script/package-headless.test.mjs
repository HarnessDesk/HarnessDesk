import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmod, cp, lstat, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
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
  await mkdir(join(fixture, 'packages/cli/dist/src'), { recursive: true })
  await writeFile(join(fixture, 'packages/cli/package.json'), JSON.stringify({ name: '@harnessdesk/cli', files: ['dist'] }))
  await writeFile(join(fixture, 'packages/cli/dist/src/bin.js'), '// The command.')
  const dest = join(fixture, 'stage')
  await stageHeadless({ root: fixture, destination: dest, version: '1.2.3', target: here })
  // Only the install shell knows the version manager's folder. An SSH command does not.
  const home = join(fixture, 'home')
  const system = join(fixture, 'system')
  await mkdir(home)
  await mkdir(system)
  for (const tool of ['dirname', 'readlink', 'uname', 'cat', 'mkdir', 'mv', 'ln', 'rm', 'sh']) {
    const path = execFileSync('/bin/sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).trim()
    await symlink(path, join(system, tool))
  }
  execFileSync('/bin/sh', [join(dest, 'install.sh')], { env: { HOME: home, PATH: `${dirname(process.execPath)}:${system}` } })
  const bare = { HOME: home, PATH: system }
  const launcher = join(home, '.local/bin/harnessdesk-host')
  assert.equal(execFileSync(launcher, ['status'], { env: bare, encoding: 'utf8' }).trim(), process.execPath)
  // Installed again from a shell with no Node, or with one that cannot run it: the one that works stays recorded.
  execFileSync('/bin/sh', [join(dest, 'install.sh')], { env: bare, stdio: 'pipe' })
  assert.equal(execFileSync(launcher, ['status'], { env: bare, encoding: 'utf8' }).trim(), process.execPath)
  const old = join(fixture, 'old')
  await mkdir(old)
  await writeFile(join(old, 'node'), '#!/bin/sh\nif [ "$1" = -p ]; then echo "$0"; else exit 69; fi\n', { mode: 0o755 })
  assert.throws(() => execFileSync('/bin/sh', [join(dest, 'install.sh')], { env: { HOME: home, PATH: `${old}:${system}` }, stdio: 'pipe' }), error => error.status === 69)
  assert.equal(execFileSync(launcher, ['status'], { env: bare, encoding: 'utf8' }).trim(), process.execPath)
  assert.deepEqual((await readdir(dest)).filter(name => name.startsWith('node-path')), ['node-path'])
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
  await put('packages/server/dist/src/bin.js', 'process.emitWarning("SQLite", "ExperimentalWarning"); console.log("host")')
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
  // Node's note about its own SQLite reads like a fault at every start, so neither program prints it.
  const host = spawnSync(join(home, '.local/bin/harnessdesk-host'), { env, encoding: 'utf8' })
  assert.deepEqual([host.stdout, host.stderr], ['host\n', ''])
  // Installing the same archive again changes nothing and still succeeds.
  install()
  assert.equal(await readlink(command), join(dest, 'bin/harnessdesk'))
})

test('an archive whose files were lost is named at the start instead of ending as if all were well', supported, async t => {
  const { dest, home, env, install, command } = await commandFixture(t, 'hd-empty-test-')
  const host = join(home, '.local/bin/harnessdesk-host')
  // An empty program runs, says nothing and succeeds. A power cut soon after unpacking leaves files like that.
  const flushed = join(home, 'flushed')
  await mkdir(join(home, 'tools'))
  await writeFile(join(home, 'tools/sync'), `#!/bin/sh\n[ -L "${host}" ] || : > "${flushed}"\n`, { mode: 0o755 })
  execFileSync('/bin/sh', [join(dest, 'install.sh')], { env: { ...env, PATH: `${join(home, 'tools')}:${env.PATH}` } })
  await readFile(flushed)
  for (const [link, program] of [[host, 'packages/server/dist/src/bin.js'], [command, 'packages/cli/dist/src/bin.js']]) {
    const body = await readFile(join(dest, program), 'utf8')
    await writeFile(join(dest, program), '')
    const { status, stdout, stderr } = spawnSync(link, ['status'], { env, encoding: 'utf8' })
    assert.deepEqual([status, stdout], [69, ''], program)
    assert.match(stderr, /This archive is not complete: .* is missing or empty\. Unpack it again/)
    assert.throws(install, error => error.status !== 0)
    await writeFile(join(dest, program), body)
  }
  // A launcher that is empty cannot speak for itself.
  for (const name of ['harnessdesk-host', 'harnessdesk']) {
    const body = await readFile(join(dest, 'bin', name), 'utf8')
    await writeFile(join(dest, 'bin', name), '')
    assert.throws(install, error => error.status === 1 && error.stderr.includes(`bin/${name} is missing or empty`), name)
    await writeFile(join(dest, 'bin', name), body)
  }
  install()
})

test('an older Node is told which one is needed, not which option it does not know', supported, async t => {
  const { dest, home, env } = await commandFixture(t, 'hd-old-node-')
  await mkdir(join(home, 'old'))
  for (const [version, refused] of [['v18.19.1', true], ['v20.10.0', true], ['v22.19.0', false], ['v26.0.0', false]]) {
    // It answers for its version, and stops at an option as Node 18 does.
    await writeFile(join(home, 'old/node'), `#!/bin/sh\ncase "$2" in process.version) echo ${version}; exit ;; esac\n${refused ? 'echo "bad option: $1" >&2; exit 9' : `exec "${process.execPath}" "$@"`}\n`, { mode: 0o755 })
    const { status, stderr } = spawnSync('/bin/sh', [join(dest, 'install.sh')], { env: { ...env, PATH: `${join(home, 'old')}:${env.PATH}` }, encoding: 'utf8' })
    assert.equal(status, refused ? 69 : 0, version + stderr)
    if (refused) assert.match(stderr, /^HarnessDesk host requires Node\.js 22\.19 or later\..*\n$/)
  }
})

test('installing the host leaves a harnessdesk command that is already there alone, and says so', supported, async t => {
  const { home, env, install, command } = await commandFixture(t, 'hd-command-kept-')
  await mkdir(dirname(command), { recursive: true })
  await writeFile(command, 'theirs', { mode: 0o755 })
  assert.match(install(), /harnessdesk is already there and was left alone/)
  assert.equal(await readFile(command, 'utf8'), 'theirs')
  assert.equal(execFileSync(join(home, '.local/bin/harnessdesk-host'), { env, encoding: 'utf8' }), 'host\n')
})

/** Two unpacked archives and one person's account; a host holds the data directory while `up` is there. */
const replaceFixture = async t => {
  const first = await commandFixture(t, 'hd-replace-')
  const { home, env } = first
  const older = first.dest, newer = join(dirname(older), 'newer'), up = join(home, 'up')
  await cp(older, newer, { recursive: true, verbatimSymlinks: true })
  for (const [archive, version] of [[older, '1.2.3'], [newer, '1.3.0']]) {
    await writeFile(join(archive, 'packages/server/host-version'), version + '\n')
    await writeFile(join(archive, 'packages/server/dist/src/bin.js'), `import { existsSync } from 'node:fs'
if (process.argv[2] === '__can-start') process.exit(process.env.HARNESSDESK_HOME !== ${JSON.stringify(join(home, '.harnessdesk-host'))} ? 9 : existsSync(${JSON.stringify(up)}) ? 1 : 0)
console.log(${JSON.stringify(version)})`)
  }
  const install = (archive, ...args) => spawnSync('/bin/sh', [join(archive, 'install.sh'), ...args], { env, encoding: 'utf8' })
  const links = async () => [await readlink(join(home, '.local/bin/harnessdesk-host')), await readlink(join(home, '.local/bin/harnessdesk')).catch(() => null)]
  const of = archive => [join(archive, 'bin/harnessdesk-host'), join(archive, 'bin/harnessdesk')]
  await mkdir(join(home, '.harnessdesk-host'))
  assert.equal(install(older).status, 0)
  return { ...first, older, newer, up, install, links, of }
}

test('a second archive takes the place of the first only when asked, and can be put back', supported, async t => {
  const { home, env, older, newer, install, links, of } = await replaceFixture(t)
  const plain = install(newer)
  assert.equal(plain.status, 1)
  assert.match(plain.stderr, /1\.2\.3/)
  assert.match(plain.stderr, /install\.sh" --replace/)
  assert.deepEqual(await links(), of(older))
  const replaced = install(newer, '--replace')
  assert.equal(replaced.status, 0, replaced.stderr)
  assert.match(replaced.stdout, /Host 1\.2\.3 was replaced with 1\.3\.0/)
  // A host with its data somewhere else is not looked for, and the person is told where was.
  assert.ok(replaced.stdout.includes(`Only ${join(home, '.harnessdesk-host')} was checked for a running host`), replaced.stdout)
  // Said before the new host first starts, which is the last moment the copy is worth anything. It is run as printed,
  // on a data directory that is a link, and a second time: neither may end up inside the first copy.
  const data = join(home, '.harnessdesk-host')
  await rename(data, join(home, 'disk'))
  await symlink(join(home, 'disk'), data)
  await chmod(join(home, 'disk'), 0o700)
  await writeFile(join(data, 'kept'), 'work')
  const copy = /mkdir -m 700 .*/.exec(replaced.stdout)?.[0] ?? ''
  assert.match(copy, /\.harnessdesk-host\.before-1\.3\.0-\d{8}-\d{6}"$/)
  execFileSync('/bin/sh', ['-c', copy], { env })
  const made = /"([^"]*)"$/.exec(copy)[1]
  assert.equal((await lstat(made)).isSymbolicLink(), false)
  assert.equal((await lstat(made)).mode & 0o777, 0o700)
  assert.deepEqual(await readdir(made), ['kept'])
  assert.throws(() => execFileSync('/bin/sh', ['-c', copy], { env, stdio: 'pipe' }))
  assert.deepEqual(await readdir(made), ['kept'])
  assert.deepEqual(await links(), of(newer))
  assert.equal(execFileSync(join(home, '.local/bin/harnessdesk-host'), { env, encoding: 'utf8' }), '1.3.0\n')
  assert.deepEqual((await readdir(join(home, '.local/bin'))).sort(), ['harnessdesk', 'harnessdesk-host'])
  assert.equal(install(older, '--replace').status, 0)
  assert.deepEqual(await links(), of(older))
})

test('a host that is running is never replaced, because stopping it ends its work', supported, async t => {
  const { older, newer, up, install, links, of } = await replaceFixture(t)
  await writeFile(up, '')
  const refused = install(newer, '--replace')
  assert.equal(refused.status, 1)
  assert.match(refused.stderr, /Nothing was changed/)
  assert.match(refused.stderr, /harnessdesk-host stop/)
  assert.deepEqual(await links(), of(older))
})

test('an archive that cannot run here never takes the place of one that can', supported, async t => {
  const { older, newer, install, links, of } = await replaceFixture(t)
  await writeFile(join(newer, 'packages/server/dist/src/bin.js'), 'process.exit(9)')
  assert.notEqual(install(newer, '--replace').status, 0)
  assert.deepEqual(await links(), of(older))
  // Half an archive: the entry answers, and what a host needs next is not there.
  await cp(join(older, 'packages/server/dist'), join(newer, 'packages/server/dist'), { recursive: true })
  for (const part of ['packages/ui/dist/index.html', 'packages/cli/dist', 'packages/server/host-version']) {
    await rename(join(newer, part), join(newer, 'part'))
    const refused = install(newer, '--replace')
    assert.equal(refused.status, 1, part)
    assert.match(refused.stderr, /not complete/)
    await rename(join(newer, 'part'), join(newer, part))
  }
  assert.deepEqual(await links(), of(older))
  // The host answers, and the command beside it does not.
  const cli = join(newer, 'packages/cli/dist/src/bin.js')
  await writeFile(cli, 'process.exit(9)')
  assert.equal(install(newer, '--replace').status, 9)
  await rm(cli)
  await cp(join(older, 'packages/cli/dist'), join(newer, 'packages/cli/dist'), { recursive: true })
  assert.deepEqual(await links(), of(older))
  await writeFile(join(newer, 'target'), 'another-machine\n')
  assert.notEqual(install(newer, '--replace').status, 0)
  assert.deepEqual(await links(), of(older))
})

test('replacing leaves commands that are not this product alone, and mends a link to a removed archive', supported, async t => {
  const { home, older, newer, install, links, of } = await replaceFixture(t)
  const host = join(home, '.local/bin/harnessdesk-host'), command = join(home, '.local/bin/harnessdesk')
  await rm(command)
  await writeFile(command, 'theirs')
  const kept = install(newer, '--replace')
  assert.equal(kept.status, 0, kept.stderr)
  assert.match(kept.stdout, /harnessdesk is already there and was left alone/)
  assert.equal(await readFile(command, 'utf8'), 'theirs')
  // The archive in use was deleted by hand: nothing can be running from its launcher, so there is nothing to ask it.
  await rm(newer, { recursive: true })
  assert.equal(install(older).status, 1)
  assert.equal(install(older, '--replace').status, 0)
  assert.equal(await readlink(host), of(older)[0])
  await rm(host)
  await writeFile(host, 'theirs')
  for (const args of [[], ['--replace']]) {
    const refused = install(older, ...args)
    assert.equal(refused.status, 1)
    assert.match(refused.stderr, /is not a HarnessDesk host launcher/)
    assert.equal(await readFile(host, 'utf8'), 'theirs')
  }
  assert.equal(install(older, '--force').status, 2)
  // Another program, and one that only has the same name and folder.
  const namesake = join(home, 'elsewhere/bin/harnessdesk-host')
  await mkdir(dirname(namesake), { recursive: true })
  await writeFile(namesake, 'theirs', { mode: 0o755 })
  for (const theirs of ['/usr/bin/true', namesake]) {
    await rm(host)
    await symlink(theirs, host)
    assert.equal(install(older, '--replace').status, 1)
    assert.equal(await readlink(host), theirs)
  }
})

test('replacing asks for the data directory of the host that starts by itself', supported, async t => {
  const { home, env, older, newer, links, of } = await replaceFixture(t)
  const unit = join(home, '.config/systemd/user/harnessdesk-host.service')
  await mkdir(dirname(unit), { recursive: true })
  await writeFile(unit, '[Service]\nEnvironment="HARNESSDESK_HOME=/srv/my desk"\n')
  const install = extra => spawnSync('/bin/sh', [join(newer, 'install.sh'), '--replace'], { env: { ...env, ...extra }, encoding: 'utf8' })
  const refused = install({})
  assert.equal(refused.status, 1)
  assert.match(refused.stderr, /HARNESSDESK_HOME="\/srv\/my desk" sh /)
  assert.deepEqual(await links(), of(older))
  // The fixture's host is only in the default directory, so it answers 9 for any other: this one gets as far as asking.
  const other = join(home, 'my desk')
  await mkdir(other)
  await writeFile(unit, `[Service]\nEnvironment="HARNESSDESK_HOME=${other}"\n`)
  assert.match(install({ HARNESSDESK_HOME: `${other}//` }).stderr, /Nothing was changed\. If a host is running/)
  assert.deepEqual(await links(), of(older))
  await writeFile(unit, `[Service]\nEnvironment="HARNESSDESK_HOME=${join(home, '.harnessdesk-host')}"\n`)
  // Set but empty is not set: the default directory is asked about, not the folder the person stands in.
  assert.equal(install({ HARNESSDESK_HOME: '' }).status, 0)
  assert.deepEqual(await links(), of(newer))
})

test('a file that has the name of the installer\'s own is not removed', supported, async t => {
  const { home, env, older, newer, links, of } = await replaceFixture(t)
  for (const name of ['harnessdesk', 'harnessdesk-host']) {
    const theirs = join(home, '.local/bin', name)
    // `exec` keeps the process number the installer puts in the name.
    const refused = spawnSync('/bin/sh', ['-c', `printf theirs > "${theirs}.$$"; exec /bin/sh "${join(newer, 'install.sh')}" --replace`], { env, encoding: 'utf8' })
    assert.notEqual(refused.status, 0)
    assert.equal(await readFile(`${theirs}.${refused.pid}`, 'utf8'), 'theirs')
    assert.deepEqual(await links(), of(older))
    await rm(`${theirs}.${refused.pid}`)
    assert.deepEqual((await readdir(join(home, '.local/bin'))).sort(), ['harnessdesk', 'harnessdesk-host'])
  }
})

test('replacing leaves a harnessdesk command that leads somewhere else alone', supported, async t => {
  const { home, newer, install, links, of } = await replaceFixture(t)
  const command = join(home, '.local/bin/harnessdesk')
  await rm(command)
  await symlink('/usr/bin/true', command)
  const replaced = install(newer, '--replace')
  assert.equal(replaced.status, 0, replaced.stderr)
  assert.match(replaced.stdout, /harnessdesk is already there and was left alone/)
  assert.deepEqual(await links(), [of(newer)[0], '/usr/bin/true'])
})

test('archives carry no metadata that other systems would warn about', async () => {
  const { archiveArgs } = await import('./package-headless.mjs')
  const args = archiveArgs('/tmp/out.tar.gz', '/tmp/stage')
  assert.deepEqual(args.slice(-5), ['-czf', '/tmp/out.tar.gz', '-C', '/tmp/stage', 'harnessdesk-host'])
  assert.deepEqual(args.slice(0, -5), process.platform === 'darwin' ? ['--no-xattrs', '--no-mac-metadata'] : [])
})
