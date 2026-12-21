import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import type { PluginInstance } from '@harnessdesk/protocol'

import { Hosts } from './hosts.js'

/**
 * The restart ladder of an installed plugin's process: three restarts, then
 * it waits for the person. Only a run that lasted clears the ladder; a
 * plugin's own events do not, since loading it produces them.
 */

const hosts = new Hosts()
after(() => hosts.settle())

const until = async (check: () => boolean | Promise<boolean>, ms: number, what: string): Promise<void> => {
  const end = Date.now() + ms
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`timed out waiting: ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

/** Loads, adds a tool a moment later (an event after it loaded), then exits. */
const plugin = (crashAfterMs: number): string => `export const plugin = {
  name: 'flaky', inject: ['tools'],
  apply(ctx) {
    const tool = (name) => ({ name, description: 'Answers.', inputSchema: { type: 'object', properties: {} }, execute: () => name })
    ctx.tools.register(tool('first'))
    setTimeout(() => ctx.tools.register(tool('second')), 200)
    setTimeout(() => process.exit(1), ${crashAfterMs})
  },
}`

const setup = async (t: { after(fn: () => Promise<void>): void }, crashAfterMs: number, healthyRunMs?: number) => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'hd-backoff-')))
  const directory = join(base, 'plugins', 'flaky')
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'harnessdesk.plugin.json'), JSON.stringify({
    id: 'flaky', name: 'Flaky', version: '1.0.0', main: './index.js', permissions: {},
  }))
  await writeFile(join(directory, 'index.js'), plugin(crashAfterMs))
  const host = hosts.make('backoff', {
    env: { HARNESSDESK_PLUGINS: join(base, 'plugins') },
    limits: null,
    ...(healthyRunMs !== undefined ? { healthyRunMs } : {}),
  })
  t.after(async () => {
    await host.dispose()
    await rm(base, { recursive: true, force: true })
  })
  await host.loadInstalledPlugins()
  const flaky = (): PluginInstance | undefined => host.plugins().find((entry) => entry.identity.id === 'flaky')
  const pids = new Set<number>()
  const seen = async (): Promise<number> => {
    for (const entry of (await host.stats()).processes ?? []) if (entry.plugin === 'flaky' && entry.pid) pids.add(entry.pid)
    return pids.size
  }
  return { host, flaky, seen }
}

test('a plugin that crashes soon after it loads, each time, uses up its restarts and waits', async (t) => {
  const { host, flaky, seen } = await setup(t, 800)
  await until(async () => { await seen(); return flaky()?.state.type === 'failed' }, 20_000,
    'the plugin stops after its fourth crash, though each run sent events before it crashed')
  const state = flaky()?.state
  assert.match(state?.type === 'failed' ? state.message : '', /^Flaky crashed repeatedly and has been stopped\./)
  assert.equal(await seen(), 4, 'it started once and was restarted three times')
  assert.equal(((await host.stats()).processes ?? []).filter((entry) => entry.plugin === 'flaky').length, 0, 'and no process is left')
})

test('a plugin whose runs each last past the healthy mark is restarted after every crash', async (t) => {
  const { flaky, seen } = await setup(t, 900, 500)
  await until(async () => (await seen()) >= 6, 20_000, 'a sixth process')
  assert.notEqual(flaky()?.state.type, 'failed', 'each crash came after a run that lasted, so none is the next step')
})
