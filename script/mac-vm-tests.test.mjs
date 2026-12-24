import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { NotProven, installScript, parseArgs, runOnMac, verdict } from './mac-vm-tests.mjs'

const sha = 'a'.repeat(40)
const other = 'b'.repeat(40)
const environment = '00000000-0000-4000-8000-000000000000'

/** A stand-in for the service: one environment, and builds that run its script. */
const service = async (t, over = {}) => {
  const state = { version: 1, config: { install: 'old', xcodeVersion: '27' }, builds: [], calls: [], auth: new Set(), ...over }
  const server = createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    const path = request.url.split('?')[0]
    const send = (status, value, headers = {}) => { response.writeHead(status, headers); response.end(value === undefined ? '' : JSON.stringify(value)) }
    state.calls.push(`${request.method} ${path.split('/').slice(4).join('/').replace(/bld-\d+/, 'bld')}`)
    state.auth.add(request.headers.authorization)
    const refused = state.refuse?.(request, state)
    if (refused) return send(...refused)
    if (request.method === 'PATCH') {
      if (request.headers['if-match'] !== `"${state.version}"`) return send(412, { error: 'version_conflict' })
      state.version++
      state.config = JSON.parse(JSON.parse(body).environmentJson)
      state.afterPatch?.(state)
      return send(204, undefined, { etag: `"${state.version}"` })
    }
    if (request.method === 'POST') {
      assert.deepEqual(JSON.parse(body), { draft: true })
      state.builds.push(state.config.install.match(/^COMMIT=(.*)$/m)[1])
      return send(202, { id: `bld-${state.builds.length}` })
    }
    const build = path.match(/bld-(\d+)/)
    if (!build) return send(200, { environmentJson: JSON.stringify(state.config) }, { etag: `"${state.version}"` })
    if (path.endsWith('/logs')) {
      const commit = state.builds[build[1] - 1]
      const cursor = new URL(request.url, 'http://localhost').searchParams.get('cursor')
      if (!cursor) return send(200, { text: `Command: install - ${state.config.install}\nHDCOMMIT ${commit}\n`, nextCursor: 'two', complete: false, status: 'IN_PROGRESS' })
      return send(200, { text: state.end === undefined ? `HDRESULT pass sha=${commit} steps=none\n` : state.end, nextCursor: 'end', complete: true, status: 'FAILED' })
    }
    return send(200, { status: 'FAILED', failure: { type: 'TERMINAL_FAILURE' } })
  })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  t.after(() => server.close())
  const lines = []
  const run = () => runOnMac({ sha, environment, key: 'test-key', api: `http://127.0.0.1:${server.address().port}`, wait: async () => {}, print: line => lines.push(line) })
  return { state, run, lines }
}

test('the VM script is valid shell, names the commit once and cannot be read as its own verdict', () => {
  const script = installScript(sha)
  assert.equal(script.split(sha).length, 2)
  assert.equal(verdict(script), null)
  assert.equal(spawnSync('bash', ['-n'], { input: script }).status, 0)
  assert.throws(() => installScript('main; rm -rf ~'), NotProven)
})

test('the last verdict in a log is the one that counts', () => {
  assert.equal(verdict('no verdict here'), null)
  assert.deepEqual(verdict(`HDRESULT pass sha=${sha} steps=none\n[time] HDRESULT fail sha=${sha} steps=build,smoke\n`), { passed: false, sha, steps: 'build,smoke' })
})

test('a pass is read from the log even when the build itself ends as failed', async t => {
  const { state, run, lines } = await service(t)
  assert.deepEqual(await run(), { build: 'bld-1', passed: true, sha, steps: 'none' })
  assert.equal(state.config.xcodeVersion, '27', 'the rest of the configuration is kept')
  assert.deepEqual([...state.auth], ['Bearer test-key'])
  assert.doesNotMatch(lines.join('\n'), /test-key/)
})

test('a failed test step is a failure, not an unproven run', async t => {
  const { run } = await service(t, { end: `HDRESULT fail sha=${sha} steps=swift-mac\n` })
  assert.deepEqual(await run(), { build: 'bld-1', passed: false, sha, steps: 'swift-mac' })
})

test('a build that ends without a verdict proves nothing', async t => {
  const { run } = await service(t, { end: '' })
  await assert.rejects(run(), error => error instanceof NotProven && /TERMINAL_FAILURE/.test(error.message))
})

test('skipped Mac tests are not a pass', async t => {
  const { run } = await service(t, { end: `Skipping iOS control tests\nHDRESULT skipped sha=${sha} steps=none\n` })
  await assert.rejects(run(), NotProven)
})

test('the VM script calls a skipped suite skipped', () => {
  for (const file of ['test-ios-control.mjs', 'test-mac-control.mjs']) {
    assert.match(readFileSync(new URL(file, import.meta.url), 'utf8'), /log\('Skipping /, 'the word the VM script looks for')
  }
  const script = installScript(sha)
  const tail = script.slice(script.indexOf('if [ -n "$FAILED" ]'), script.indexOf('cd "$HOME"'))
  const say = (failed, skipped) => spawnSync('bash', [], { input: `COMMIT=${sha}\nFAILED="${failed}"\nSKIPPED="${skipped}"\n${tail}`, encoding: 'utf8' }).stdout
  assert.equal(verdict(say('', '')).passed, true)
  assert.equal(verdict(say('', 'Skipping iOS')), null)
  assert.equal(verdict(say('build', 'Skipping iOS')).passed, false)
})

test('a build that tested another commit is never taken for this one', async t => {
  let raced = false
  const once = await service(t, { afterPatch: state => {
    if (raced) return
    raced = true
    state.config = { ...state.config, install: installScript(other) }
    state.version++
  } })
  assert.equal((await once.run()).sha, sha)
  assert.deepEqual(once.state.builds, [other, sha])

  const always = await service(t, { end: `HDRESULT pass sha=${other} steps=none\n` })
  await assert.rejects(always.run(), /another commit/)
})

test('a conflicting save is read again; a busy service is waited for', async t => {
  let conflicts = 1
  let busy = 2
  const { state, run } = await service(t, { refuse: request => {
    if (request.method === 'PATCH' && conflicts-- > 0) return [412, {}]
    if (request.method === 'POST' && busy-- > 0) return [429, {}]
    return null
  } })
  assert.equal((await run()).passed, true)
  assert.equal(state.builds.length, 1)
})

test('a start that may have worked is not sent twice', async t => {
  const { state, run } = await service(t, { refuse: request => request.method === 'POST' ? [503, {}] : null })
  await assert.rejects(run(), /503/)
  assert.equal(state.calls.filter(call => call.startsWith('POST')).length, 1)
})

test('arguments name one full commit and one environment', () => {
  assert.deepEqual(parseArgs(['--sha', sha, '--environment', environment]), { sha, environment, minutes: 45 })
  for (const args of [[], ['--sha', 'main', '--environment', environment], ['--sha', sha], ['--sha', sha, '--environment', 'x'], ['--key', 'x']]) {
    assert.throws(() => parseArgs(args), NotProven)
  }
})

test('run through a linked folder it still runs, instead of exiting 0 in silence', t => {
  const folder = mkdtempSync(join(tmpdir(), 'mac-vm-link-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  symlinkSync(fileURLToPath(new URL('.', import.meta.url)), join(folder, 'script'))
  const result = spawnSync(process.execPath, [join(folder, 'script', 'mac-vm-tests.mjs')], { encoding: 'utf8' })
  assert.equal(result.status, 3)
  assert.match(result.stderr, /NOT PROVEN/)
})

test('the workflow gives the key only to this repository and never blocks a merge', () => {
  const workflow = readFileSync(new URL('../.github/workflows/mac-vm.yml', import.meta.url), 'utf8')
  assert.match(workflow, /github\.event\.pull_request\.head\.repo\.full_name == github\.repository/)
  assert.doesNotMatch(workflow, /pull_request_target/)
  assert.equal(workflow.match(/secrets\./g).length, 1, 'the key reaches one step')
  assert.match(workflow, /^permissions:\n  contents: read$/m)
})
