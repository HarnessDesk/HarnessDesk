import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

import { PRODUCTION_CLOUD_URL, STAGING_CLOUD_URL, accountCloudUrl, accountSecretsFile, runsFromCheckout } from '../src/cloud-origin.js'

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

test('a desk run from source that is signed in to production already stays there, until it signs in to staging or out', async t => {
  const stateDir = await mkdtemp(join(tmpdir(), 'hd-cloud-origin-'))
  t.after(() => rm(stateDir, { recursive: true, force: true }))
  const choose = (source = true, env: Record<string, string> = {}) => accountCloudUrl({ source, env, stateDir })
  assert.equal(choose(), STAGING_CLOUD_URL, 'signed in nowhere: staging')
  await writeFile(accountSecretsFile(stateDir, PRODUCTION_CLOUD_URL), 'sealed')
  assert.equal(choose(), PRODUCTION_CLOUD_URL, 'its sign-in and its phone links are on production')
  assert.equal(choose(true, { HARNESSDESK_CLOUD_URL: STAGING_CLOUD_URL }), STAGING_CLOUD_URL, 'the environment still wins')
  assert.equal(choose(false), PRODUCTION_CLOUD_URL)
  await writeFile(accountSecretsFile(stateDir, STAGING_CLOUD_URL), 'sealed')
  assert.equal(choose(), STAGING_CLOUD_URL, 'once it has signed in to staging, it stays there')
  await rm(accountSecretsFile(stateDir, STAGING_CLOUD_URL))
  await rm(accountSecretsFile(stateDir, PRODUCTION_CLOUD_URL))
  assert.equal(choose(), STAGING_CLOUD_URL, 'signed out of production, it starts on staging')
  // The file it looks for is the one the account keeps for that service, whatever path the URL is given with.
  assert.equal(accountSecretsFile(stateDir, `${PRODUCTION_CLOUD_URL}/`), accountSecretsFile(stateDir, PRODUCTION_CLOUD_URL))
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
  assert.match(bin, /accountCloudUrl: accountCloudUrl\(\{ source: runsFromCheckout\(here\), env: process\.env, stateDir: home \}\)/)
  assert.match(bin, /stateDir: home,/, 'the state folder it looks in is the one the host keeps its state in')
  const desktop = await readFile(new URL('../../../desktop/electron/main.mjs', import.meta.url), 'utf8')
  assert.match(desktop, /accountCloudUrl: accountCloudUrl\(\{ source: !app\.isPackaged, env: process\.env, stateDir \}\)/)
  assert.match(desktop, /^    stateDir,$/m, 'the state folder it looks in is the one the host keeps its state in')
  assert.doesNotMatch(bin + desktop, /app-staging\.harnessdesk\.app/, 'the staging origin is named once, in cloud-origin.ts')
})
