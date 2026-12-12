import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

test('the synthetic desk is a development switch: a packaged app never takes it', async () => {
  const feature = await import('./synthetic-screen.mjs').catch(() => ({}))
  assert.equal(typeof feature.syntheticScreen, 'function', 'the desktop owns the development switch')
  assert.equal(feature.syntheticScreen({ packaged: false, env: { HD_SCREEN_SYNTHETIC: '1' } }), true)
  assert.equal(feature.syntheticScreen({ packaged: true, env: { HD_SCREEN_SYNTHETIC: '1' } }), false, 'a packaged app ignores it')
  for (const value of [undefined, '', '0', 'true', ' 1', '1 ', '01', 'yes']) {
    const env = value === undefined ? {} : { HD_SCREEN_SYNTHETIC: value }
    assert.equal(feature.syntheticScreen({ packaged: false, env }), false, JSON.stringify(value))
    assert.equal(feature.syntheticScreen({ packaged: true, env }), false, JSON.stringify(value))
  }
})

test('desktop startup passes the switch from app.isPackaged; bootstrap-synthetic-screen.test.ts covers the host side', async () => {
  const source = await readFile(new URL('./main.mjs', import.meta.url), 'utf8')
  assert.match(source, /import\s*\{\s*syntheticScreen\s*\}\s*from ['"]\.\/synthetic-screen\.mjs['"]/, 'main imports the desktop switch')
  assert.match(source, /syntheticScreen: syntheticScreen\(\{ packaged: app\.isPackaged, env: process\.env \}\)/, 'main decides it from app.isPackaged')
  assert.doesNotMatch(source, /syntheticScreen: process\.env/, 'never straight from the environment')
})
