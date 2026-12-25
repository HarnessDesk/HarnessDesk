import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { AccountStatus, ConfigOption } from '@harnessdesk/protocol'
import { RuntimeCache } from '../src/runtime-cache.js'

test('option recommendations survive observation writes and reloads, including false', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-recommendations-cache-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'runtime-cache.json')
  const cache = new RuntimeCache(path, error => { throw error })
  const options: ConfigOption[] = [
    { id: 'model', label: 'Model', category: 'model', type: 'select', currentValue: 'large',
      recommendedValue: 'small', choices: [{ value: 'small', label: 'Small' }, { value: 'large', label: 'Large' }] },
    { id: 'auto_approve', label: 'Auto approve', type: 'boolean', currentValue: true, recommendedValue: false },
    { id: 'plain', label: 'Plain', type: 'boolean', currentValue: false },
  ]
  cache.update('demo', { options, sessionOptions: options })
  assert.deepEqual(cache.get('demo').options, options)
  await cache.flush()
  const restored = new RuntimeCache(path, error => { throw error })
  await restored.load()
  assert.deepEqual(restored.get('demo').options, options)
  assert.deepEqual(restored.get('demo').sessionOptions, options)
})

test('mixed permission collaboration survives cache updates and reload without extra fields', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-collaboration-cache-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'runtime-cache.json')
  const collaboration = { planValue: 'plan', actValue: 'manual', extra: 'synthetic-extra' }
  const option: ConfigOption = {
    id: 'mode', label: 'Mode', type: 'select', category: '_permissions', currentValue: 'plan',
    choices: [{ value: 'manual', label: 'Manual' }, { value: 'plan', label: 'Plan' }],
    collaboration,
    notes: ['calendar / create_event: You'],
  }
  const expected = { ...option, collaboration: { planValue: 'plan', actValue: 'manual' } }
  const cache = new RuntimeCache(path, error => { throw error })
  cache.update('one', { options: [option], sessionOptions: [option] })
  assert.deepEqual(cache.get('one').options, [expected])
  assert.deepEqual(cache.get('one').sessionOptions, [expected])
  await cache.flush()
  assert.ok(!(await readFile(path, 'utf8')).includes('synthetic-extra'))
  const again = new RuntimeCache(path, error => { throw error })
  await again.load()
  assert.deepEqual(again.get('one').options, [expected])
  assert.deepEqual(again.get('one').sessionOptions, [expected])
  // Loading also projects the nested metadata rather than trusting disk fields.
  await writeFile(path, JSON.stringify({ version: 1, runtimes: { one: { options: [option], sessionOptions: [option] } } }))
  await again.load()
  assert.deepEqual(again.get('one').options, [expected])
  assert.deepEqual(again.get('one').sessionOptions, [expected])
})

test('atomic queued observations survive reload and exclude extra account fields and sign-in payloads', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-display-cache-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'runtime-cache.json')
  const failures: unknown[] = []
  const cache = new RuntimeCache(path, error => failures.push(error))
  await cache.load()
  const secret = 'synthetic-token'
  cache.update('one', { account: { accounts: [{ kind: 'subscription', label: 'Jane Doe', planType: 'Demo', email: 'dev@example.com', token: secret }], signInMethods: [{ id: secret, label: 'Sign in', flow: 'external', key: secret }] } as unknown as AccountStatus })
  cache.update('two', { models: [], commands: [], start: { readyMs: 200, modelsMs: 350 } })
  await cache.flush()
  const text = await readFile(path, 'utf8')
  assert.ok(!text.includes(secret))
  assert.ok(!text.includes('dev@example.com'))
  const again = new RuntimeCache(path, error => failures.push(error))
  await again.load()
  assert.deepEqual(again.get('one').account, { accounts: [{ kind: 'subscription', label: 'Jane Doe', planType: 'Demo' }], signInMethods: [], signInFlows: ['external'] })
  assert.deepEqual(again.get('two').start, { readyMs: 200, modelsMs: 350 })
  assert.deepEqual(again.get('two').models, [])
  assert.deepEqual(again.get('missing'), {})
  assert.deepEqual(failures, [])
})

test('cached sign-in policy retains only known flow kinds when writing and loading', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-signin-policy-cache-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'runtime-cache.json')
  const cache = new RuntimeCache(path, error => { throw error })
  const account = { accounts: [], signInMethods: [], signInFlows: ['browser', 'synthetic-secret', 'browser', 'deviceCode', 'external', 'apiKey'], token: 'synthetic-secret' }
  cache.update('one', { account: account as unknown as AccountStatus })
  await cache.flush()
  assert.ok(!(await readFile(path, 'utf8')).includes('synthetic-secret'))
  await writeFile(path, JSON.stringify({ version: 1, runtimes: { one: { account } } }))
  const restored = new RuntimeCache(path, error => { throw error })
  await restored.load()
  assert.deepEqual(restored.get('one').account, {
    accounts: [], signInMethods: [], signInFlows: ['browser', 'deviceCode', 'external', 'apiKey'],
  })
})

test('an agent that needs no sign-in still reads so after a restart, and one that is signed out does not', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-no-signin-cache-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'runtime-cache.json')
  const cache = new RuntimeCache(path, error => { throw error })
  cache.update('free', { account: { accounts: [], signInMethods: [], signInNotRequired: true } })
  cache.update('out', { account: { accounts: [], signInMethods: [] } })
  await cache.flush()
  const again = new RuntimeCache(path, error => { throw error })
  await again.load()
  assert.equal(again.get('free').account?.signInNotRequired, true)
  assert.equal(again.get('out').account?.signInNotRequired, undefined)
})

test('invalid costs and unreadable cache do not prevent launch or become measured-fast', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-display-cache-bad-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'runtime-cache.json')
  const failures: unknown[] = []
  await writeFile(path, JSON.stringify({ version: 1, runtimes: { bad: { start: { readyMs: -1, modelsMs: 0 } }, good: { start: { readyMs: 500, modelsMs: null } } } }))
  const cache = new RuntimeCache(path, error => failures.push(error))
  await cache.load()
  assert.deepEqual(cache.get('bad'), {})
  assert.deepEqual(cache.get('good').start, { readyMs: 500, modelsMs: null })
  await writeFile(path, 'partial bytes')
  await new RuntimeCache(path, error => failures.push(error)).load()
  assert.equal(failures.length, 2)
})

test('the version last launched and what a key account says about its copy survive a restart, and nothing else rides along', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-launched-version-cache-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'runtime-cache.json')
  const cache = new RuntimeCache(path, error => { throw error })
  cache.update('one', {
    launchedVersion: '0.2.1-alpha.3',
    account: { accounts: [{ kind: 'externalKey', label: 'DeepSeek API key', planType: "DeepSeek's own store", storedCopy: true, outranksHandedKey: true }], signInMethods: [] },
  })
  cache.update('two', { launchedVersion: 7 as unknown as string })
  await cache.flush()
  const again = new RuntimeCache(path, error => { throw error })
  await again.load()
  assert.equal(again.get('one').launchedVersion, '0.2.1-alpha.3')
  assert.deepEqual(again.get('one').account?.accounts, [{ kind: 'externalKey', label: 'DeepSeek API key', planType: "DeepSeek's own store", storedCopy: true, outranksHandedKey: true }])
  assert.equal(again.get('two').launchedVersion, undefined, 'only a string is a version')
})
