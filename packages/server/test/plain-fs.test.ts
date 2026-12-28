import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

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
