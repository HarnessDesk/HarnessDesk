import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

import { PRODUCTION_CLOUD_URL, STAGING_CLOUD_URL, accountCloudUrl, accountSecretsFile, accountStayCloudUrl, runsFromCheckout } from '../src/cloud-origin.js'

test('a released desk signs in to production', () => {
  assert.equal(accountCloudUrl({ source: false, env: {} }), PRODUCTION_CLOUD_URL)
  assert.equal(PRODUCTION_CLOUD_URL, 'https://app.harnessdesk.app')
})

test('a desk run from source signs in to staging', () => {
  assert.equal(accountCloudUrl({ source: true, env: {} }), STAGING_CLOUD_URL)
  assert.equal(STAGING_CLOUD_URL, 'https://app-staging.harnessdesk.app')
})

test('HARNESSDESK_CLOUD_URL wins over either default', () => {
  const env = { HARNESSDESK_CLOUD_URL: 'https://cloud.example.com' }
  assert.equal(accountCloudUrl({ source: true, env }), 'https://cloud.example.com')
  assert.equal(accountCloudUrl({ source: false, env }), 'https://cloud.example.com')
})

test('only a desk run from source, with no service named, may stay on a production sign-in it already has', () => {
  assert.equal(accountStayCloudUrl({ source: true, env: {} }), PRODUCTION_CLOUD_URL)
  assert.equal(accountStayCloudUrl({ source: false, env: {} }), undefined, 'a released desk is on production already')
  assert.equal(accountStayCloudUrl({ source: true, env: { HARNESSDESK_CLOUD_URL: STAGING_CLOUD_URL } }), undefined, 'a named service is the one it uses')
  // One sealed file per service, whatever path the URL is given with.
  assert.equal(accountSecretsFile('/state', `${PRODUCTION_CLOUD_URL}/`), accountSecretsFile('/state', PRODUCTION_CLOUD_URL))
  assert.notEqual(accountSecretsFile('/state', STAGING_CLOUD_URL), accountSecretsFile('/state', PRODUCTION_CLOUD_URL))
})

test('the host knows it runs from a checkout by the source beside its compiled entry, which the archive leaves out', async t => {
  // This test is compiled into the checkout's dist/test, so the host's own entry folder is a checkout's.
  assert.equal(runsFromCheckout(fileURLToPath(new URL('../src', import.meta.url))), true)
  const archive = await mkdtemp(join(tmpdir(), 'hd-cloud-origin-'))
  t.after(() => rm(archive, { recursive: true, force: true }))
  await mkdir(join(archive, 'dist', 'src'), { recursive: true })
  await writeFile(join(archive, 'dist', 'src', 'bin.js'), '')
  assert.equal(runsFromCheckout(join(archive, 'dist', 'src')), false)
  // The archive copies the package's published files only (script/package-headless.mjs); none of them is the source.
  const manifest = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8')) as { files: string[] }
  assert.ok(manifest.files.every(file => file !== 'src' && !file.startsWith('src/')), manifest.files.join(', '))
})

test('both launchers run from source pass the origin they chose, so the environment still wins', async () => {
  const bin = await readFile(new URL('../../src/bin.ts', import.meta.url), 'utf8')
  assert.match(bin, /accountCloudUrl: accountCloudUrl\(\{ source: runsFromCheckout\(here\), env: process\.env \}\)/)
  assert.match(bin, /accountStayCloudUrl: accountStayCloudUrl\(\{ source: runsFromCheckout\(here\), env: process\.env \}\)/)
  const desktop = await readFile(new URL('../../../desktop/electron/main.mjs', import.meta.url), 'utf8')
  assert.match(desktop, /accountCloudUrl: accountCloudUrl\(\{ source: !app\.isPackaged, env: process\.env \}\)/)
  assert.match(desktop, /accountStayCloudUrl: accountStayCloudUrl\(\{ source: !app\.isPackaged, env: process\.env \}\)/)
  assert.doesNotMatch(bin + desktop, /app-staging\.harnessdesk\.app/, 'the staging origin is named once, in cloud-origin.ts')
})
