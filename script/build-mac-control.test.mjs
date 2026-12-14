import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildMacControl } from './build-mac-control.mjs'

test('computer helper build skips other platforms without invoking native tools', async () => {
  assert.equal(await buildMacControl({ platform: 'linux', run: () => { throw Error('must not run') } }), undefined)
})
test('required computer helper build removes stale output when architecture or policy resource is missing', async () => {
  for (const missing of ['binary', 'policy', 'arch']) {
    const removed = []
    await assert.rejects(buildMacControl({ platform: 'darwin', arch: 'arm64', required: true,
      run: async bin => ({ stdout: bin === 'lipo' ? missing === 'arch' ? 'x86_64' : 'arm64' : '/tmp/synthetic-mac-build' }),
      io: { existsSync: path => missing === 'binary' ? !path.endsWith('hd-mac-control') : missing === 'policy' ? !path.endsWith('.bundle') : true, rmSync: path => removed.push(path) },
    }), /architecture|output|policy/)
    assert.ok(removed.some(path => path.endsWith('hd-mac-control')))
    assert.ok(removed.some(path => path.endsWith('.bundle')))
  }
})
test('successful computer helper build copies binary and its single policy resource together', async () => {
  const copied = [], calls = [], renamed = []
  const result = await buildMacControl({ platform: 'darwin', arch: 'x64', required: true,
    run: async (bin, args) => { calls.push([bin, args]); return { stdout: bin === 'lipo' ? 'x86_64' : '/tmp/synthetic-mac-build' } },
    io: { existsSync: () => true, mkdirSync: () => {}, rmSync: () => {}, copyFileSync: (...args) => copied.push(args), cpSync: (...args) => copied.push(args), chmodSync: () => {}, renameSync: (...args) => renamed.push(args) },
  })
  assert.match(result, /darwin-x64\/hd-mac-control$/)
  assert.equal(copied.length, 2)
  assert.notEqual(copied[0][1], result)
  assert.deepEqual(renamed, [[copied[0][1], result]])
  assert.ok(copied[1][0].endsWith('MacControl_MacControlCore.bundle'))
  assert.ok(calls.some(([bin, args]) => bin === 'swift' && args.includes('x86_64')))
})
