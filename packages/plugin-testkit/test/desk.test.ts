import assert from 'node:assert/strict'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

import { resultText, startKit, type KitOptions } from '../src/index.js'

/**
 * The parts of the desk around a plugin: the services it reaches, the secrets
 * a person entered, the buttons on its panel and its own page, each tried on
 * the sample plugin with what it was granted and without.
 */

const SAMPLE = fileURLToPath(new URL('./fixtures/sample-plugin', import.meta.url))
const KEY = 'example-images-key-0123456789' // hd-secrets-ok: a stand-in generated for this test
const PICTURE = new Uint8Array([137, 80, 78, 71, 0, 255, 1, 2, 3, 4])

const started = async (t: TestContext, options: KitOptions = {}) => {
  const kit = await startKit(options)
  t.after(() => kit.dispose())
  return kit
}

/** The sample plugin with its manifest changed: the same code, granted something else. */
const changed = async (t: TestContext, change: (manifest: { permissions: Record<string, unknown> } & Record<string, unknown>) => void): Promise<string> => {
  const folder = await mkdtemp(join(tmpdir(), 'hd-kit-sample-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  await cp(SAMPLE, folder, { recursive: true })
  const path = join(folder, 'harnessdesk.plugin.json')
  const manifest = JSON.parse(await readFile(path, 'utf8')) as Parameters<typeof change>[0]
  change(manifest)
  await writeFile(path, JSON.stringify(manifest))
  return folder
}

test('a scripted service gets the request with the key the host added, and the plugin keeps the bytes it answers', async (t) => {
  const kit = await started(t, { services: { 'images.acme.dev': (request) => request.method === 'POST' ? { headers: { 'content-type': 'image/png' }, body: PICTURE } : undefined } })
  await kit.load(SAMPLE, { secrets: { images: KEY } })
  const done = await kit.settled(await kit.startJob('draw', { prompt: 'a lighthouse' }))
  assert.equal(done.state, 'succeeded', done.error ?? 'it failed')
  assert.deepEqual([...await kit.readArtifact(kit.artifacts({ job: done.id })[0]!.id)], [...PICTURE])

  const [request] = kit.requests
  assert.equal(request?.url, 'https://images.acme.dev/v1/draw')
  assert.equal(request?.headers['x-api-key'], KEY)
  assert.deepEqual(JSON.parse(request!.body.toString()), { prompt: 'a lighthouse' })
  assert.deepEqual(kit.unexpectedRequests, [])
})

test('a request without its key, to a host nobody scripted or outside the grant, does not go out', async (t) => {
  const kit = await started(t)
  await kit.load(SAMPLE)
  const draw = async () => (await kit.settled(await kit.startJob('draw', { prompt: 'a lighthouse' }))).error ?? 'it ran'

  assert.match(await draw(), /images/i, 'the secret is not entered')
  assert.equal(kit.requests.length, 0, 'nothing was sent without it')

  kit.secret('sample', 'images', KEY)
  assert.match(await draw(), /Nothing in this test answers for images\.acme\.dev/)
  kit.service('images.acme.dev', () => undefined)
  assert.match(await draw(), /Nothing is scripted for POST https:\/\/images\.acme\.dev\/v1\/draw/)
  assert.equal(kit.unexpectedRequests.length, 2)
  kit.service('images.acme.dev', { status: 503 })
  assert.match(await draw(), /the service answered 503/)

  // Scripted, and still refused by the grant: a script opens nothing the manifest did not.
  kit.service('acme.dev', { json: { ok: true } })
  assert.match(resultText(await kit.callTool('sample_fetch')), /Permission denied: network/)
  assert.ok(kit.requests.every((request) => request.service === 'images.acme.dev'))
})

test('a job’s Stop reaches a service that has not answered', async (t) => {
  const kit = await started(t, { services: { 'images.acme.dev': () => new Promise(() => {}) } })
  await kit.load(SAMPLE, { secrets: { images: KEY } })
  const id = await kit.startJob('draw', { prompt: 'a lighthouse' })
  while (kit.requests.length === 0) await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(kit.requests[0]?.stopped, false)
  assert.equal(kit.stopJob(id), true)
  assert.equal((await kit.settled(id)).state, 'cancelled')
  assert.equal(kit.requests[0]?.stopped, true)
})

test('a secret is held to the manifest and to what the settings page takes', async (t) => {
  const kit = await started(t)
  await assert.rejects(kit.load(SAMPLE, { secrets: { other: KEY } }), /sample declares no secret "other"/)
  await assert.rejects(kit.load(SAMPLE, { secrets: { images: { kind: 'basic', username: 'dev', password: KEY } } }), /declares "images" as bearer, and this is basic/)
  await assert.rejects(kit.load(SAMPLE, { secrets: { images: '' } }), /cannot be stored/)
  await kit.load(SAMPLE, { secrets: { images: KEY } })
  kit.secret('sample', 'images', null)
  const page = await kit.page('sample')
  await assert.rejects(page.app.call('draw', { prompt: 'a lighthouse' }), /Enter the Images API key first/)
})

test('a service is named by its host alone', async (t) => {
  const kit = await started(t)
  for (const name of ['https://acme.dev', 'acme.dev/v1', 'dev@acme.dev', '']) assert.throws(() => kit.service(name, {}), /named by its host/)
  kit.service('ACME.dev:8443', {})
})

test('a button runs what its panel says: a command at once, a step after the person’s yes, a job as theirs', async (t) => {
  const kit = await started(t, { services: { 'images.acme.dev': { body: PICTURE } } })
  await kit.load(SAMPLE, { secrets: { images: KEY } })
  const shown = () => (kit.panels()[0]?.data as { blocks: { text?: string }[] }).blocks[0]?.text

  assert.deepEqual(await kit.press('Clear'), { ran: true })
  assert.equal(shown(), 'Nothing')
  assert.equal(kit.consent.asked.length, 0, 'a command with no step of its own runs without a question')

  assert.deepEqual(await kit.press('Publish'), { ran: false, refusal: 'Refused: the test gave no answer for steps that wait for a person.' })
  assert.equal(shown(), 'Nothing')
  kit.consent.answer('yes')
  assert.deepEqual(await kit.press('Publish'), { ran: true })
  assert.equal(shown(), 'Published the cut')
  const [asked] = kit.consent.asked
  assert.equal(asked?.action?.id, 'publish')
  assert.deepEqual(asked?.details.map((detail) => detail.value), ['/publish', 'the cut'])
  kit.consent.answer('observe')
  await assert.rejects(kit.press('Publish'), /answered yes or no/)

  const { job } = await kit.press('Draw')
  const done = await kit.settled(job!)
  assert.equal(done.state, 'succeeded', done.error ?? 'it failed')
  assert.equal(done.startedBy, 'person')

  await assert.rejects(kit.press('Erase'), /No panel shows a button "Erase"; they show "Clear", "Publish", "Draw"/)
  await assert.rejects(kit.press('Clear', { plugin: 'other' }), /No panel shows a button "Clear"\./)
})

test('a page calls its plugin, hears it, and shows what it made', async (t) => {
  const kit = await started(t, { services: { 'images.acme.dev': { headers: { 'content-type': 'image/png' }, body: PICTURE } } })
  await kit.load(SAMPLE, { secrets: { images: KEY } })
  const page = await kit.page('sample')
  assert.match(await (await page.get('/')).text(), /<title>Sample<\/title>/)
  assert.equal((await page.get('/.harnessdesk/kit/1/kit.js')).status, 200)
  assert.equal((await page.get('/index.js')).status, 404, 'the plugin’s code is not in its page’s folder')

  const { reference } = await page.app.call('draw', { prompt: 'a lighthouse' }) as { reference: string }
  const picture = await page.get(page.app.artifact(reference))
  assert.equal(picture.headers.get('content-type'), 'image/png')
  assert.deepEqual([...new Uint8Array(await picture.arrayBuffer())], [...PICTURE])
  const part = await page.get(page.app.artifact(reference), { headers: { range: 'bytes=2-4' } })
  assert.equal(part.status, 206)
  assert.deepEqual([...new Uint8Array(await part.arrayBuffer())], [78, 71, 0])
  assert.equal((await page.get(page.app.artifact('artifact:nothing-there'))).status, 404)
  await assert.rejects(page.app.call('erase'), /erase/)

  const heard: unknown[] = []
  const looks = new Promise<unknown>((resolve) => page.app.onDesk(resolve))
  page.app.on('published', (data) => heard.push(data))
  assert.equal(page.app.scheme, 'light')
  page.desk({ scheme: 'dark' })
  assert.deepEqual(await looks, { online: true, scheme: 'dark' })
  kit.consent.answer('yes')
  await kit.press('Publish')
  while (heard.length === 0) await new Promise((resolve) => setTimeout(resolve, 10))
  assert.deepEqual(heard, [{ build: 'the cut' }])
})

test('a page asks to run a command only after a press, only one it was granted, and only a yes runs it', async (t) => {
  const kit = await started(t, { consent: 'yes' })
  await kit.load(SAMPLE)
  const page = await kit.page('sample')
  await assert.rejects(page.app.run('publish', 'the cut'), /only just after you press something/)
  assert.equal(kit.consent.asked.length, 0)

  assert.equal(await page.press(() => page.app.run('publish', 'the cut')), true)
  assert.equal(kit.consent.asked[0]?.sentence, 'Publish build')
  assert.deepEqual(kit.consent.asked[0]?.details.map((detail) => detail.value), ['/publish', 'the cut'])
  await assert.rejects(page.app.run('publish', 'again'), /only just after you press something/, 'a press asks once')

  kit.consent.answer('no')
  assert.equal(await page.press(() => page.app.run('publish', 'the cut')), false)
  const asked = kit.consent.asked.length
  await assert.rejects(page.press(() => page.app.run('clear')), /Permission denied: appCommands/)
  assert.equal(kit.consent.asked.length, asked, 'nobody was asked about a command the page was not granted')
})

test('a page that is closed takes its question with it, and one whose plugin was turned off is closed', async (t) => {
  let asked = (): void => {}
  let answer = (): void => {}
  const question = new Promise<void>((resolve) => { asked = resolve })
  const answered = new Promise<void>((resolve) => { answer = resolve })
  const kit = await started(t, { consent: async () => { asked(); await answered; return 'yes' as const } })
  await kit.load(SAMPLE)
  const page = await kit.page('sample')
  void page.press(() => page.app.run('publish', 'the cut'))
  await question
  page.close()
  assert.equal(page.closed, 'closed')
  answer()
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal((kit.panels()[0]?.data as { blocks: { text?: string }[] }).blocks[0]?.text, 'Not read yet', 'the yes that came too late ran nothing')

  const next = await kit.page('sample')
  assert.equal(next.closed, null)
  await kit.host.setEnabled('sample', false)
  while (next.closed === null) await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(next.closed, 'stale')
})

test('what the manifest leaves out stays refused, whatever the test scripts and enters', async (t) => {
  const services = { 'images.acme.dev': { body: PICTURE } }
  const draw = async (change: Parameters<typeof changed>[1]) => {
    const kit = await startKit({ services })
    try {
      await kit.load(await changed(t, change), { secrets: { images: KEY } })
      const { error } = await kit.settled(await kit.startJob('draw', { prompt: 'a lighthouse' }))
      assert.equal(kit.requests.length, 0)
      return error ?? 'it ran'
    } finally {
      await kit.dispose()
    }
  }
  assert.match(await draw(({ permissions }) => { permissions['network'] = { hosts: ['127.0.0.1'] } }), /Permission denied: network/)
  assert.match(await draw((manifest) => { manifest['proposedApi'] = (manifest['proposedApi'] as string[]).filter((name) => name !== 'secrets') }), /is a proposed API/)

  const kit = await started(t, { consent: 'yes' })
  await kit.load(await changed(t, ({ permissions }) => { delete permissions['appCommands'] }))
  const page = await kit.page('sample')
  await assert.rejects(page.press(() => page.app.run('publish', 'the cut')), /Permission denied: appCommands/)
  assert.equal(kit.consent.asked.length, 0)
  await assert.rejects(kit.page('other'), /./)
})
