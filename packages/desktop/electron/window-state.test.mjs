import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'

import { DEFAULT_BOUNDS, isVisibleOn, readWindowState, writeWindowState } from './window-state.mjs'

const laptop = { workArea: { x: 0, y: 25, width: 1512, height: 907 } }
const external = { workArea: { x: 1512, y: 0, width: 2560, height: 1440 } }

test('a window fully on a display is restored', () => {
  assert.equal(isVisibleOn({ x: 100, y: 100, width: 1200, height: 700 }, [laptop]), true)
})

test('a window on a display that is no longer attached is refused', () => {
  const onExternal = { x: 2000, y: 200, width: 1200, height: 800 }
  assert.equal(isVisibleOn(onExternal, [laptop, external]), true)
  assert.equal(isVisibleOn(onExternal, [laptop]), false, 'external display unplugged')
})

test('a window with only a sliver on screen is refused', () => {
  // The user could not grab the title bar to move it back.
  assert.equal(isVisibleOn({ x: 1480, y: 500, width: 1200, height: 800 }, [laptop]), false)
})

test('nonsense geometry is refused', () => {
  assert.equal(isVisibleOn(null, [laptop]), false)
  assert.equal(isVisibleOn({ x: 0, y: 0, width: 10, height: 10 }, [laptop]), false)
  assert.equal(isVisibleOn({ x: NaN, y: 0, width: 800, height: 600 }, [laptop]), false)
})

test('state round-trips and falls back cleanly', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'harnessdesk-window-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'window.json')

  const missing = await readWindowState(file, [laptop])
  assert.deepEqual(missing.bounds, DEFAULT_BOUNDS)

  writeWindowState(file, {
    bounds: { x: 40, y: 60, width: 1100, height: 720 },
    maximized: true,
  })
  const restored = await readWindowState(file, [laptop])
  assert.deepEqual(restored.bounds, { x: 40, y: 60, width: 1100, height: 720 })
  assert.equal(restored.maximized, true)
})

test('the place a window had at the quit is kept, though the app exits at once', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'harnessdesk-window-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'window.json')
  writeWindowState(file, { bounds: { x: 40, y: 60, width: 1100, height: 720 }, maximized: false })
  const before = await stat(file)
  // The quit: the window's last word on where it is, and the end of the process right behind it.
  const quit = `import { writeWindowState } from ${JSON.stringify(new URL('./window-state.mjs', import.meta.url).href)}
    writeWindowState(${JSON.stringify(file)}, { bounds: { x: 200, y: 80, width: 1240, height: 810 }, maximized: false })
    process.exit(0)`
  await promisify(execFile)(process.execPath, ['--input-type=module', '-e', quit])
  assert.deepEqual((await readWindowState(file, [laptop])).bounds, { x: 200, y: 80, width: 1240, height: 810 })
  // Put in its place whole: an exit can only find the place before it or this one, never an emptied file.
  assert.notEqual((await stat(file)).ino, before.ino)
  assert.deepEqual(await readdir(dir), ['window.json'])
})

test('a corrupt state file falls back to defaults rather than failing to launch', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'harnessdesk-window-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'window.json')
  const { writeFile } = await import('node:fs/promises')
  await writeFile(file, '{ not json')
  const state = await readWindowState(file, [laptop])
  assert.deepEqual(state.bounds, DEFAULT_BOUNDS)
})

test('a window whose title bar is above the display is refused, however much of it hangs below', () => {
  // #50: the overlap was measured over the whole window, so 90px hanging below the top edge passed.
  const display = { workArea: { x: 0, y: 0, width: 1920, height: 1080 } }
  assert.equal(isVisibleOn({ x: 100, y: -750, width: 800, height: 840 }, [display]), false)
  assert.equal(isVisibleOn({ x: 100, y: -10, width: 800, height: 840 }, [display]), true, 'a bar mostly on screen is enough')
  assert.equal(isVisibleOn({ x: 100, y: 1070, width: 800, height: 840 }, [display]), false, 'and one below the bottom edge is refused too')
})

test('under a menu bar, a title bar half on the work area is enough and less is not', () => {
  // Round 1 of #165: the laptop's work area starts 25px down, below the menu bar.
  assert.equal(isVisibleOn({ x: 100, y: 25, width: 800, height: 600 }, [laptop]), true)
  assert.equal(isVisibleOn({ x: 100, y: 5, width: 800, height: 600 }, [laptop]), true, '20 of its 40px below the menu bar')
  assert.equal(isVisibleOn({ x: 100, y: 4, width: 800, height: 600 }, [laptop]), false, '19px is not enough')
})

test('a display above or to the left of the main one is a display like any other (#175)', () => {
  // Negative coordinates were handled by the arithmetic, and no fixture had one.
  const left = { workArea: { x: -1920, y: 0, width: 1920, height: 1080 } }
  const above = { workArea: { x: 0, y: -1440, width: 2560, height: 1440 } }
  assert.equal(isVisibleOn({ x: -1500, y: 100, width: 1200, height: 800 }, [laptop, left]), true)
  assert.equal(isVisibleOn({ x: 200, y: -1300, width: 1200, height: 800 }, [laptop, above]), true)
  assert.equal(isVisibleOn({ x: -1500, y: 100, width: 1200, height: 800 }, [laptop]), false, 'the display on the left unplugged')
})
