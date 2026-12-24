import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { resultText, startKit, type AgentTape } from '../src/index.js'

/**
 * The kit, tried on a plugin that does one of each thing: every test here
 * loads it into the real host, in a process of its own, and talks to it only
 * the way an agent and the person would.
 */

const SAMPLE = fileURLToPath(new URL('./fixtures/sample-plugin', import.meta.url))
const CALLED = fileURLToPath(new URL('./fixtures/called-plugin', import.meta.url))
const CALLING = fileURLToPath(new URL('./fixtures/calling-plugin', import.meta.url))
// Every test here runs on Node 22 and Node 26. Only confinement differs: the
// host confines a plugin's process only on a runtime whose permission model
// refuses the network, which Node 22's does not, so there the kit must say
// the plugin is not confined.
const NODE_MAJOR = Number(process.versions.node.split('.')[0])

const builder = { builder: (call: { args: readonly string[] }) => call.args[0] === '--version' ? { stdout: 'builder 2.1\n' } : undefined }

test('a plugin loaded by path runs in its own process, in a real checkout, with scripted programs', async (t) => {
  const kit = await startKit({ checkout: { files: { 'notes.txt': 'Ready\n' } }, programs: builder })
  t.after(() => kit.dispose())
  const plugin = await kit.load(SAMPLE)
  assert.equal(plugin.state.type, 'active')
  assert.equal(plugin.confined, NODE_MAJOR >= 26, 'its process runs under the permission model where the runtime can confine it')
  assert.ok(kit.tools().includes('sample_status'))
  assert.equal(kit.panels()[0]?.label, 'Sample')

  const result = await kit.callTool('sample_status')
  const head = (await kit.checkout.head()).slice(0, 7)
  assert.equal(resultText(result), `Ready at ${head}, builder 2.1`)
  assert.deepEqual(kit.ran, [{ program: 'builder', args: ['--version'], cwd: kit.checkout.root }], 'git is the real one; the builder is scripted, and ran in the checkout')
  const { title, blocks } = kit.panels()[0]?.data as { title: string; blocks: unknown[] }
  assert.deepEqual([title, blocks[0]], ['Sample', { type: 'markdown', text: `Ready at ${head}, builder 2.1` }], 'the panel shows what the call read')
})

test('what the manifest did not grant is refused at the gate, and the refusal is the tool’s answer', async (t) => {
  const kit = await startKit({ checkout: { files: { 'notes.txt': 'Ready\n' } }, programs: { builder: () => undefined } })
  t.after(() => kit.dispose())
  await kit.load(SAMPLE)

  const write = await kit.callTool('sample_write')
  assert.equal(write.ok, false)
  assert.match(resultText(write), /Permission denied: workspace\.write/)
  assert.equal(await kit.checkout.read('notes.txt'), 'Ready\n', 'nothing was written')

  const fetch = await kit.callTool('sample_fetch')
  assert.equal(fetch.ok, false)
  assert.match(resultText(fetch), /Permission denied: network — acme\.dev is not in this plugin's allowed hosts/)

  const unscripted = await kit.callTool('sample_status')
  assert.equal(unscripted.ok, false)
  assert.match(resultText(unscripted), /nothing is scripted for builder --version/)
  assert.deepEqual(kit.unexpected.map((call) => call.program), ['builder'])
})

test('a step that waits for a person is put to the test, and a plugin’s hook can refuse it first', async (t) => {
  const kit = await startKit()
  t.after(() => kit.dispose())
  await kit.load(SAMPLE)

  const refused = await kit.callTool('sample_publish', { build: '7' })
  assert.deepEqual(refused, { ok: false, error: 'Refused: the test gave no answer for steps that wait for a person.' })
  assert.equal(kit.consent.asked[0]?.sentence, 'Publish “7”')
  assert.equal(kit.consent.asked[0]?.action?.id, 'publish')

  kit.consent.answer('no')
  assert.deepEqual(await kit.callTool('sample_publish', { build: '8' }), { ok: false, error: 'Refused by the person: Publish “8”. It was not done.' })
  kit.consent.answer('yes')
  assert.equal(resultText(await kit.callTool('sample_publish', { build: '9' })), 'published 9 (act)')
  kit.consent.answer((question) => question.sentence.includes('10') ? 'observe' : 'no')
  assert.match(resultText(await kit.callTool('sample_publish', { build: '10' })), /^published 10 \(observe\)\nSent to the plugin as a dry run/)

  const asked = kit.consent.asked.length
  assert.deepEqual(await kit.callTool('sample_publish', { build: '0' }), { ok: false, error: 'Build 0 is never published.' })
  assert.equal(kit.consent.asked.length, asked, 'the hook refused it before anyone was asked')
})

test('a job runs in the plugin’s process, and what it makes lands in the host', async (t) => {
  const kit = await startKit({ programs: { builder: (call) => call.args[0] === 'render' ? { stdout: `frames of ${call.args[1]}\n` } : undefined } })
  t.after(() => kit.dispose())
  await kit.load(SAMPLE)

  const id = await kit.startJob('render', { name: 'intro' })
  const done = await kit.settled(id)
  assert.equal(done.state, 'succeeded', done.error ?? 'it failed')
  assert.equal(done.plugin, 'sample')
  assert.equal(done.startedBy, 'agent')
  assert.match(await kit.jobLog(id), /rendering intro/)
  const made = kit.artifacts({ job: id })
  assert.deepEqual(made.map((facts) => facts.name), ['intro.txt'])
  assert.equal((await kit.readArtifact(made[0]!.id)).toString(), 'frames of intro\n')
  assert.deepEqual(done.result, { reference: made[0]!.reference })
})

test('what the plugin keeps is there on its next call, and goes with the kit', async (t) => {
  const kit = await startKit()
  t.after(() => kit.dispose())
  await kit.load(SAMPLE)
  assert.equal(resultText(await kit.callTool('sample_count')), 'asked 1')
  assert.equal(resultText(await kit.callTool('sample_count')), 'asked 2')
  await kit.dispose()

  const next = await startKit()
  t.after(() => next.dispose())
  await next.load(SAMPLE)
  assert.equal(resultText(await next.callTool('sample_count')), 'asked 1')
})

test('a job writes bytes into its own folder, with no permission to change the project', async (t) => {
  const kit = await startKit()
  t.after(() => kit.dispose())
  await kit.load(SAMPLE)
  const done = await kit.settled(await kit.startJob('pack', { name: 'clip', bytes: [0, 255, 128] }))
  assert.equal(done.state, 'succeeded', done.error ?? 'it failed')
  const made = kit.artifacts({ job: done.id })
  assert.deepEqual(made.map((facts) => facts.name), ['clip.bin'])
  assert.deepEqual([...await kit.readArtifact(made[0]!.id)], [0, 255, 128])
  assert.deepEqual(done.result, { reference: made[0]!.reference, byteLength: 3 })
})

test('a job sends and keeps bytes from a service, and refuses more of them than it asked for', async (t) => {
  const server = createServer((request, response) => {
    response.setHeader('content-type', 'image/png')
    request.pipe(response)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve) }))
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1/images`
  const kit = await startKit()
  t.after(() => kit.dispose())
  await kit.load(SAMPLE)
  const done = await kit.settled(await kit.startJob('fetch', { url, bytes: [137, 80, 0, 255], most: 4 }))
  assert.equal(done.state, 'succeeded', done.error ?? 'it failed')
  const [made] = kit.artifacts({ job: done.id })
  assert.deepEqual([...await kit.readArtifact(made!.id)], [137, 80, 0, 255])
  assert.deepEqual(done.result, { status: 200, type: 'image/png', reference: made!.reference })
  const more = await kit.settled(await kit.startJob('fetch', { url, bytes: [137, 80, 0, 255], most: 3 }))
  assert.equal(more.state, 'failed')
  assert.match(more.error ?? '', /longer than 3 bytes/)
})

test('a job runs a program in its own folder, with a variable of its own, and hears what it says', async (t) => {
  let ranIn = ''
  const kit = await startKit({ programs: { builder: (call, env) => {
    ranIn = call.cwd
    return env['QUALITY'] === 'low' ? { stderr: 'too low\n', exitCode: 2 } : { stdout: `wrote ${call.args[1]} at ${env['QUALITY']}\n` }
  } } })
  t.after(() => kit.dispose())
  await kit.load(SAMPLE)
  const done = await kit.settled(await kit.startJob('export', { name: 'poster', quality: 'high' }))
  assert.equal(done.state, 'succeeded', done.error ?? 'it failed')
  assert.deepEqual(done.result, { bytes: 21 })
  assert.match(await kit.jobLog(done.id), /wrote poster at high/)
  assert.notEqual(ranIn, kit.checkout.root)
  const failed = await kit.settled(await kit.startJob('export', { name: 'poster', quality: 'low' }))
  assert.match(failed.error ?? '', /too low/)
})

test('another agent the plugin asks answers from a recording, and an ask the recording does not have is refused', async (t) => {
  const kit = await startKit({ agents: [{ agent: 'reviewer', question: 'notes.txt', text: 'Looks right.', agentName: 'Reviewer' }] })
  t.after(() => kit.dispose())
  await kit.load(SAMPLE)

  assert.equal(resultText(await kit.callTool('sample_ask')), 'Reviewer says: Looks right.')
  assert.equal(kit.asks[0]?.input.agent, 'reviewer')
  assert.equal(kit.asks[0]?.scope.sessionId, String(kit.defaultAgent.scope.sessionId), 'asked on behalf of the calling conversation')

  const again = await kit.callTool('sample_ask')
  assert.equal(again.ok, false)
  assert.match(resultText(again), /recorded answers ran out/)
})

test('a sitting recorded as a tape replays, and says which answers moved', async (t) => {
  const kit = await startKit({ checkout: { files: { 'notes.txt': 'Ready\n' } }, programs: builder })
  t.after(() => kit.dispose())
  await kit.load(SAMPLE)

  const first = kit.agent({ runtime: 'fake-agent' })
  await first.call('sample_status')
  await first.call('sample_write')
  const tape = JSON.parse(JSON.stringify(first.tape())) as AgentTape
  assert.deepEqual(tape.steps.map((step) => [step.tool, step.expect?.ok]), [['sample_status', true], ['sample_write', false]])

  assert.deepEqual((await kit.agent().replay(tape)).differences, [], 'the same checkout answers the same')

  await kit.checkout.write('notes.txt', 'Changed\n')
  await kit.checkout.commit('Change the notes')
  const moved = await kit.agent().replay(tape)
  assert.equal(moved.differences.length, 1)
  assert.match(moved.differences[0]!, /^step 1 \(sample_status\): the text is not the recorded one/)
})

test('one kit runs at a time in a process', async (t) => {
  const kit = await startKit()
  t.after(() => kit.dispose())
  await assert.rejects(startKit(), /already running/)
  await kit.dispose()
  const next = await startKit()
  await next.dispose()

  const both = await Promise.allSettled([startKit(), startKit()])
  assert.deepEqual(both.map((one) => one.status).sort(), ['fulfilled', 'rejected'], 'two kits started at once: one of them is refused')
  const refused = both.find((one) => one.status === 'rejected')
  assert.match(String((refused as PromiseRejectedResult).reason), /already running/)
  await (both.find((one) => one.status === 'fulfilled') as PromiseFulfilledResult<Awaited<ReturnType<typeof startKit>>>).value.dispose()
  await assert.rejects(startKit({ checkout: { files: { '../outside.txt': 'no' } } }))
  const after = await startKit()
  await after.dispose()
})

test('a plugin that uses another’s tools is tested beside it, through its hooks and the person', async (t) => {
  const kit = await startKit({ checkout: { files: { 'notes.txt': 'one two three\n', 'secret.txt': 'four\n' } }, consent: 'no' })
  t.after(() => kit.dispose())
  await kit.load(CALLING)
  assert.equal(resultText(await kit.callTool('release_note', { path: 'notes.txt' })), 'Ready, not counted', 'the plugin it calls is not there')

  await kit.load(CALLED)
  assert.equal(resultText(await kit.callTool('release_note', { path: 'notes.txt' })), 'Ready, 3')
  assert.equal(resultText(await kit.callTool('release_note', { path: 'secret.txt' })), 'Ready, That file is not counted.', 'a hook refuses it as it would an agent')

  assert.equal(resultText(await kit.callTool('release_publish', { path: 'notes.txt' })), 'Refused by the person: Publish the count of “notes.txt”. It was not done.')
  assert.deepEqual(kit.consent.asked.map((question) => [question.pluginName, question.callingPlugin?.name]), [['Word count', 'Release']])
  kit.consent.answer('yes')
  assert.equal(resultText(await kit.callTool('release_publish', { path: 'notes.txt' })), 'published 3')

  await kit.host.setEnabled('word-count', false)
  assert.equal(resultText(await kit.callTool('release_note', { path: 'notes.txt' })), 'Ready, not counted')
})
