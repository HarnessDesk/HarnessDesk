import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import fsPromises from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { lstat } from '../src/plain-fs.js'
import { tempDir } from './scratch.js'

/** Runs a module's text in Node as it is inside Electron, and returns what it printed. */
const inElectron = (text: string): unknown => JSON.parse(execFileSync(process.execPath, [
  '--require', fileURLToPath(new URL('../../test/fixtures/asar-fs.cjs', import.meta.url)), '--input-type=module', '--eval', text,
], { encoding: 'utf8' }))
const built = (name: string): string => new URL(`../src/${name}.js`, import.meta.url).href

test('a packed `.asar` file is one file, and the same one each time, inside the app', () => {
  const dir = tempDir('hd-plain-fs-'), file = join(dir, 'app.asar')
  writeFileSync(file, 'packed')
  assert.deepEqual(inElectron(`
    import { lstat as patched } from 'node:fs/promises'
    import { lstat } from '${built('plain-fs')}'
    const file = ${JSON.stringify(file)}
    const first = await lstat(file), second = await lstat(file)
    console.log(JSON.stringify({ patched: (await patched(file)).isDirectory(), folder: first.isDirectory(), same: first.ino === second.ino}))
  `), { patched: true, folder: false, same: true })
})

test('a folder that holds a packed app is measured by what is on the disk, though the app file is broken', () => {
  const dir = tempDir('hd-plain-fs-')
  mkdirSync(join(dir, 'release'))
  writeFileSync(join(dir, 'release', 'app.asar'), 'packed')
  writeFileSync(join(dir, 'readme'), 'text')
  assert.equal(inElectron(`
    import { diskBytes } from '${built('storage-walk')}'
    console.log(JSON.stringify(await diskBytes(${JSON.stringify(dir)})))
  `), 10)
})

test('a worktree that holds a packed app can be read, so that it can be discarded', () => {
  const dir = tempDir('hd-plain-fs-'), git = (...args: string[]): string => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' })
  git('init', '-q', '-b', 'main')
  writeFileSync(join(dir, '.gitignore'), 'release/\n')
  git('add', '-A')
  git('-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', 'commit', '-qm', 'Start')
  mkdirSync(join(dir, 'release'))
  writeFileSync(join(dir, 'release', 'app.asar'), 'packed')
  const read = inElectron(`
    import { inventory } from '${built('git-worktree')}'
    const read = () => inventory(${JSON.stringify(dir)}, { exactIgnored: true })
    const first = await read(), second = await read()
    console.log(JSON.stringify({ ignored: first.ignored, same: first.stateId === second.stateId }))
  `)
  assert.deepEqual(read, { ignored: ['release/'], same: true })
})

test('an ignored packed app that a branch would overwrite is named', () => {
  const dir = tempDir('hd-plain-fs-'), git = (...args: string[]): string => execFileSync('git', ['-C', dir,
    '-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', ...args], { encoding: 'utf8' })
  git('init', '-q', '-b', 'main')
  writeFileSync(join(dir, '.gitignore'), 'release/\n')
  git('add', '-A')
  git('commit', '-qm', 'Start')
  mkdirSync(join(dir, 'release'))
  writeFileSync(join(dir, 'release', 'app.asar'), 'theirs')
  git('checkout', '-qb', 'packed')
  git('add', '-f', 'release/app.asar')
  git('commit', '-qm', 'Pack')
  git('checkout', '-q', 'main')
  mkdirSync(join(dir, 'release'), { recursive: true })
  writeFileSync(join(dir, 'release', 'app.asar'), 'ours')
  assert.match(String(inElectron(`
    import { assertIgnoredFilesPreserved } from '${built('git-ignored')}'
    const said = await assertIgnoredFilesPreserved(${JSON.stringify(dir)}, ['packed']).then(() => 'nothing', error => error.message)
    console.log(JSON.stringify(said))
  `)), /would be overwritten: release\/app\.asar\./)
})

test('a test that replaces a function of `node:fs/promises` is seen', async t => {
  const refusal = new Error('replaced')
  t.mock.method(fsPromises, 'lstat', async () => { throw refusal })
  await assert.rejects(lstat('/'), refusal)
})

test('a new packed app can be discarded from Changes, since it is one file', () => {
  const dir = tempDir('hd-plain-fs-'), git = (...args: string[]): string => execFileSync('git', ['-C', dir,
    '-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', ...args], { encoding: 'utf8' })
  git('init', '-q', '-b', 'main')
  git('commit', '-qm', 'Start', '--allow-empty')
  writeFileSync(join(dir, 'app.asar'), 'packed')
  assert.deepEqual(inElectron(`
    import { discardFiles } from '${built('git-actions')}'
    const said = await discardFiles(${JSON.stringify(dir)}, ['app.asar'], async () => {}).catch(error => error.message)
    console.log(JSON.stringify(said))
  `), { restored: [], trashed: ['app.asar'] })
})
