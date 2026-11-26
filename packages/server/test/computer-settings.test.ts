import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ComputerSettingsStore } from '../src/computer-settings.js'

test('computer settings default off, persist atomically and never grant from damaged data', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-computer-settings-'))
  try {
    const path = join(dir, 'computer.json')
    const store = new ComputerSettingsStore(path)
    assert.deepEqual(store.read(), { enabled: false, alwaysAllow: [], alwaysDeny: [] })
    await store.write({ enabled: true, alwaysAllow: ['com.example.Notes'], alwaysDeny: ['com.example.Mail'] })
    assert.equal(new ComputerSettingsStore(path).read().enabled, true)
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), store.read())
    await writeFile(path, '{damaged')
    assert.throws(() => new ComputerSettingsStore(path).read(), /cannot be read/)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('invalid rules are refused, returned settings cannot widen access, failed save never grants', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-computer-settings-'))
  try {
    const path = join(dir, 'computer.json')
    const store = new ComputerSettingsStore(path)
    await assert.rejects(store.write({ enabled: true, alwaysAllow: ['bad app'], alwaysDeny: [] }), /bundle/)
    assert.equal(store.read().enabled, false)
    const copy = store.read()
    ;(copy.alwaysAllow as string[]).push('com.example.App')
    assert.deepEqual(store.read().alwaysAllow, [])
    await mkdir(path)
    await assert.rejects(store.write({ enabled: true, alwaysAllow: [], alwaysDeny: [] }))
    assert.equal(store.read().enabled, false)
  } finally { await rm(dir, { recursive: true, force: true }) }
})
