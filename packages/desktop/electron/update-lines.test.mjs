import assert from 'node:assert/strict'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { betaFeed, compareVersions, createUpdateLine, newerVersions } from './update-lines.mjs'

const feed = (...versions) => versions.map((version) => `<entry><link rel="alternate" href="https://github.com/HarnessDesk/HarnessDesk/releases/tag/v${version}"/></entry>`).join('')
/** A release list, and the versions that have an update file. */
const github = (versions, published = versions, status = 200, missing = 404) => {
  const asked = []
  return { asked, fetch: async (url, options) => {
    asked.push([options?.method ?? 'GET', url])
    if (url.endsWith('.atom')) return { ok: status === 200, status, text: async () => feed(...versions) }
    const there = published.some((version) => url.includes(`/v${version}/`))
    return { ok: there, status: there ? 200 : missing }
  } }
}

test('a finished release is above its betas, and betas count by number', () => {
  const order = ['0.7.3', '0.7.4', '0.8.0-beta.2', '0.8.0-beta.10', '0.8.0', '0.9.0-beta.1']
  assert.deepEqual([...order].reverse().sort(compareVersions), order)
})

test('the newest is the highest version, not the last one published', () => {
  // A repair to the finished line came out after the beta did.
  assert.deepEqual(newerVersions(feed('0.7.4', '0.8.0-beta.2', '0.8.0-beta.1', '0.7.3'), '0.8.0-beta.1'), ['0.8.0-beta.2'])
  assert.deepEqual(newerVersions(feed('0.8.0', '0.8.0-beta.3'), '0.8.0-beta.2'), ['0.8.0', '0.8.0-beta.3'])
  assert.deepEqual(newerVersions(feed('nightly', '0.8.0-rc.1', '1.0'), '0.7.3'), [], 'only what this app is released as')
})

test('the beta line points at one release, passes over one with nothing to install, and says when there is none', async () => {
  const both = github(['0.8.0-beta.3', '0.8.0-beta.2'], ['0.8.0-beta.2'])
  assert.deepEqual(await betaFeed({ current: '0.8.0-beta.1', fetch: both.fetch }),
    { provider: 'generic', url: 'https://github.com/HarnessDesk/HarnessDesk/releases/download/v0.8.0-beta.2', useMultipleRangeRequest: false })
  assert.deepEqual(both.asked.map(([method]) => method), ['GET', 'HEAD', 'HEAD'])
  assert.equal(await betaFeed({ current: '0.8.0-beta.3', fetch: both.fetch }), null)
  await assert.rejects(betaFeed({ current: '0.7.3', fetch: github([], [], 503).fetch }), /answered 503/)
  await assert.rejects(betaFeed({ current: '0.7.3', fetch: github(['0.8.0-beta.1'], [], 200, 429).fetch }), /answered 429/, 'a refusal is not an absent file')
})

test('installing a beta is a choice that the finished release after it does not undo', async (t) => {
  const directory = join(await mkdtemp(join(tmpdir(), 'hd-update-line-')), 'not-made-yet')
  t.after(() => rm(join(directory, '..'), { recursive: true, force: true }))
  await createUpdateLine({ directory, version: '0.8.0' }).keep()
  await assert.rejects(readFile(join(directory, 'update-line.json')), { code: 'ENOENT' })
  await createUpdateLine({ directory, version: '0.8.0-beta.1' }).keep()
  assert.equal(createUpdateLine({ directory, version: '0.8.0' }).get(), 'beta')
  const left = createUpdateLine({ directory, version: '0.8.0-beta.1' })
  await left.set('stable')
  await left.keep()
  assert.equal(createUpdateLine({ directory, version: '0.8.0-beta.1' }).get(), 'stable')
})

test('a choice that cannot be read is not replaced by the app itself', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'hd-update-line-')), file = join(directory, 'update-line.json')
  t.after(() => rm(directory, { recursive: true, force: true }))
  await createUpdateLine({ directory, version: '0.8.0' }).set('stable')
  const saved = await readFile(file, 'utf8')
  await chmod(file, 0)
  await createUpdateLine({ directory, version: '0.8.0-beta.1' }).keep()
  await chmod(file, 0o600)
  assert.equal(await readFile(file, 'utf8'), saved)
})

test('the choice is kept on this computer; without one a beta follows the betas and everything else the finished releases', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'hd-update-line-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  assert.equal(createUpdateLine({ directory, version: '0.8.0' }).get(), 'stable')
  assert.equal(createUpdateLine({ directory, version: '0.8.0-beta.1' }).get(), 'beta')
  const line = createUpdateLine({ directory, version: '0.8.0-beta.1' })
  await line.set('stable')
  assert.equal(line.get(), 'stable')
  assert.equal(createUpdateLine({ directory, version: '0.8.0-beta.1' }).get(), 'stable', 'leaving the beta holds after a restart')
  await assert.rejects(line.set('nightly'), /not an update line/)
  assert.deepEqual(JSON.parse(await readFile(join(directory, 'update-line.json'), 'utf8')), { line: 'stable' })
  const logged = []
  await writeFile(join(directory, 'update-line.json'), 'not json')
  assert.equal(createUpdateLine({ directory, version: '0.8.0', log: (message) => logged.push(message) }).get(), 'stable')
  assert.equal(logged.length, 1)
})
