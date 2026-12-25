import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { appendFile, chmod, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { leadWorkDiff, leadWorkFiles, leadWorkInside, leadWorkStart, leadWorkVersion } from '../src/lead/work-version.js'

test('a version is one state of the files: the commit when clean, another for each change, and the same again when undone', async t => {
  const cwd = await mkdtemp('/tmp/hd-lead-version-')
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', ...args], { cwd, encoding: 'utf8' }).trim()
  assert.equal(await leadWorkVersion(cwd), null, 'no repository')
  git('init', '-q'); assert.equal(await leadWorkVersion(cwd), null, 'no commit yet')
  await writeFile(join(cwd, 'price.js'), 'one\n'); await writeFile(join(cwd, '.gitignore'), 'out\n'); git('add', '-A'); git('commit', '-qm', 'First')
  const clean = await leadWorkVersion(cwd)
  assert.equal(clean, git('rev-parse', 'HEAD'))
  await writeFile(join(cwd, 'out'), 'built'); assert.equal(await leadWorkVersion(cwd), clean, 'an ignored file is no change')
  await appendFile(join(cwd, 'price.js'), 'two\n')
  const edited = await leadWorkVersion(cwd)
  assert.match(edited!, /^[0-9a-f]{64}$/)
  assert.equal(await leadWorkVersion(cwd), edited, 'a second look at the same files agrees')
  await appendFile(join(cwd, 'price.js'), 'three\n')
  assert.notEqual(await leadWorkVersion(cwd), edited, 'the same file changed again')
  await writeFile(join(cwd, 'price.js'), 'one\ntwo\n'); assert.equal(await leadWorkVersion(cwd), edited)
  await writeFile(join(cwd, 'new file.js'), 'x'); assert.notEqual(await leadWorkVersion(cwd), edited, 'a new file counts')
  await rm(join(cwd, 'new file.js')); await rm(join(cwd, 'price.js'))
  const removed = await leadWorkVersion(cwd); assert.ok(removed && removed !== edited && removed !== clean)
  await mkdir(join(cwd, 'price.js')); await writeFile(join(cwd, 'price.js', 'index.js'), 'one\n')
  const folder = await leadWorkVersion(cwd); assert.ok(folder && folder !== removed, 'a folder where a file was is a state like any other')
  await appendFile(join(cwd, 'price.js', 'index.js'), 'two\n'); assert.notEqual(await leadWorkVersion(cwd), folder)
  await rm(join(cwd, 'price.js'), { recursive: true })
  git('checkout', '-q', '--', 'price.js'); assert.equal(await leadWorkVersion(cwd), clean)
})

test('the files a piece of work changed leave out what was changed before it, and count what it committed', async t => {
  const cwd = await mkdtemp('/tmp/hd-lead-files-')
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', ...args], { cwd, encoding: 'utf8' }).trim()
  git('init', '-q')
  for (const name of ['a.js', 'b.js', 'mine.js']) await writeFile(join(cwd, name), 'one\n')
  git('add', '-A'); git('commit', '-qm', 'First')
  await appendFile(join(cwd, 'mine.js'), 'the person\n'); await writeFile(join(cwd, 'notes.txt'), 'x')
  const start = (await leadWorkStart(cwd))!
  assert.deepEqual(start.dirty.map(([path]) => path), ['mine.js', 'notes.txt'])
  assert.deepEqual(await leadWorkFiles(cwd, start), [])
  await appendFile(join(cwd, 'a.js'), 'two\n'); git('commit', '-qm', 'Second', 'a.js')
  await appendFile(join(cwd, 'b.js'), 'two\n'); await writeFile(join(cwd, 'new file.js'), 'y')
  assert.deepEqual(await leadWorkFiles(cwd, start), ['a.js', 'b.js', 'new file.js'])
  const diff = await leadWorkDiff(cwd, start, ['a.js', 'b.js'], 10_000)
  assert.match(diff, /\+two/); assert.doesNotMatch(diff, /the person/)
  assert.match(await leadWorkDiff(cwd, start, ['a.js', 'b.js'], 20), /cut here/)
  // The person's own unsaved change is theirs; changed again, or thrown away, it is this work's.
  await appendFile(join(cwd, 'mine.js'), 'and the agent\n'); await rm(join(cwd, 'notes.txt'))
  assert.deepEqual(await leadWorkFiles(cwd, start), ['a.js', 'b.js', 'mine.js', 'new file.js', 'notes.txt'])
  git('checkout', '-q', '--', 'mine.js'); assert.ok((await leadWorkFiles(cwd, start))!.includes('mine.js'))
})

test('a project that is a folder in a repository names its own files, and a repository inside it is read too', async t => {
  const top = await mkdtemp('/tmp/hd-lead-inside-'), cwd = join(top, 'app')
  t.after(() => rm(top, { recursive: true, force: true }))
  const git = (at: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', ...args], { cwd: at, encoding: 'utf8' }).trim()
  await mkdir(join(cwd, 'src'), { recursive: true }); git(top, 'init', '-q')
  await writeFile(join(cwd, 'src/a.js'), 'one\n'); await writeFile(join(top, 'other.js'), 'one\n'); git(top, 'add', '-A'); git(top, 'commit', '-qm', 'First')
  const start = (await leadWorkStart(cwd))!
  await appendFile(join(cwd, 'src/a.js'), 'two\n')
  const edited = await leadWorkVersion(cwd); assert.match(edited!, /^[0-9a-f]{64}$/)
  await appendFile(join(cwd, 'src/a.js'), 'three\n'); assert.notEqual(await leadWorkVersion(cwd), edited)
  await appendFile(join(top, 'other.js'), 'two\n')
  assert.deepEqual(await leadWorkFiles(cwd, start), ['src/a.js', '../other.js'])
  assert.match(await leadWorkDiff(cwd, start, ['src/a.js'], 10_000), /\+three/)
  assert.doesNotMatch(await leadWorkDiff(cwd, start, ['src/a.js', '../other.js'], 10_000), /other\.js/, 'another project beside it is not shown to anybody')
  assert.deepEqual(leadWorkInside(['src/a.js', '../other.js', '..', '..a.js']), ['src/a.js', '..a.js'])
  const inner = join(cwd, 'lib'); await mkdir(inner); git(inner, 'init', '-q'); await writeFile(join(inner, 'x.js'), 'one\n'); git(inner, 'add', '-A'); git(inner, 'commit', '-qm', 'Inner')
  const nested = await leadWorkVersion(cwd); assert.ok(nested)
  await appendFile(join(inner, 'x.js'), 'two\n'); assert.notEqual(await leadWorkVersion(cwd), nested, 'a change in it is a change')
})

test('a submodule whose own files changed is among the files the work changed', async t => {
  const root = await mkdtemp('/tmp/hd-lead-sub-'), cwd = join(root, 'app'), lib = join(root, 'lib')
  t.after(() => rm(root, { recursive: true, force: true }))
  const git = (at: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', '-c', 'protocol.file.allow=always', ...args], { cwd: at, encoding: 'utf8', stdio: 'pipe' }).trim()
  for (const at of [cwd, lib]) { await mkdir(at); git(at, 'init', '-q'); await writeFile(join(at, 'a.js'), 'one\n'); git(at, 'add', '-A'); git(at, 'commit', '-qm', 'First') }
  git(cwd, 'submodule', '--quiet', 'add', lib, 'lib'); git(cwd, 'commit', '-qm', 'Lib')
  const start = (await leadWorkStart(cwd))!
  assert.deepEqual(await leadWorkFiles(cwd, start), [])
  await appendFile(join(cwd, 'lib', 'a.js'), 'two\n')
  assert.deepEqual(await leadWorkFiles(cwd, start), ['lib'])
  // Also when the project's own settings say to look past it: the work could have written those.
  const plain = await leadWorkVersion(cwd)
  git(cwd, 'config', '-f', '.gitmodules', 'submodule.lib.ignore', 'all'); git(cwd, 'config', 'submodule.lib.ignore', 'all')
  assert.deepEqual(await leadWorkFiles(cwd, start), ['.gitmodules', 'lib'])
  const hidden = await leadWorkVersion(cwd); assert.notEqual(hidden, plain)
  await appendFile(join(cwd, 'lib', 'a.js'), 'three\n'); assert.notEqual(await leadWorkVersion(cwd), hidden)
})

test('a submodule inside a submodule is read as well, whatever either is set to ignore', async t => {
  const root = await mkdtemp('/tmp/hd-lead-deep-'), cwd = join(root, 'app'), lib = join(root, 'lib'), deep = join(root, 'deep')
  t.after(() => rm(root, { recursive: true, force: true }))
  const git = (at: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', '-c', 'protocol.file.allow=always', ...args], { cwd: at, encoding: 'utf8', stdio: 'pipe' }).trim()
  for (const at of [cwd, lib, deep]) { await mkdir(at); git(at, 'init', '-q'); await writeFile(join(at, 'a.js'), 'one\n'); git(at, 'add', '-A'); git(at, 'commit', '-qm', 'First') }
  git(lib, 'submodule', '--quiet', 'add', deep, 'deep'); git(lib, 'config', '-f', '.gitmodules', 'submodule.deep.ignore', 'all'); git(lib, 'add', '-A'); git(lib, 'commit', '-qm', 'Deep')
  git(cwd, 'submodule', '--quiet', 'add', lib, 'lib'); git(cwd, 'submodule', '--quiet', 'update', '--init', '--recursive'); git(cwd, 'commit', '-qm', 'Lib')
  const start = (await leadWorkStart(cwd))!
  assert.deepEqual(await leadWorkFiles(cwd, start), [])
  await appendFile(join(cwd, 'lib', 'deep', 'a.js'), 'two\n')
  assert.deepEqual(await leadWorkFiles(cwd, start), ['lib'])
})

test('reading the files never runs a program the repository names', async t => {
  const cwd = await mkdtemp('/tmp/hd-lead-safe-'), out = await mkdtemp('/tmp/hd-lead-ran-')
  t.after(async () => { await rm(cwd, { recursive: true, force: true }); await rm(out, { recursive: true, force: true }) })
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', ...args], { cwd, encoding: 'utf8' }).trim()
  git('init', '-q'); await writeFile(join(cwd, 'a.js'), 'one\n'); git('add', '-A'); git('commit', '-qm', 'First')
  const start = (await leadWorkStart(cwd))!
  const trap = join(out, 'trap.sh')
  await writeFile(trap, `#!/bin/sh\necho ran >> ${join(out, 'ran')}\ncat\n`); await chmod(trap, 0o755)
  for (const [key, value] of [['core.fsmonitor', trap], ['diff.external', trap], ['filter.trap.clean', trap], ['diff.trap.textconv', trap]] as const) git('config', key, value)
  await writeFile(join(cwd, '.gitattributes'), '*.js filter=trap diff=trap\n'); await appendFile(join(cwd, 'a.js'), 'two\n')
  await leadWorkVersion(cwd); await leadWorkFiles(cwd, start); await leadWorkDiff(cwd, start, ['a.js'], 1000)
  assert.deepEqual(await readdir(out), ['trap.sh'])
})
