import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ExtensionKernel, currentComputerInputSignal, withComputerInvocation } from '@harnessdesk/cordis-host'
import type { ComputerCapability } from '@harnessdesk/protocol'
import { SupervisedExtensionHost } from '../src/index.js'

async function fixture(t: TestContext, engine: ComputerCapability, finish = () => {}) {
  const dir = await mkdtemp(join(tmpdir(), 'hd-computer-deadline-')), store = join(dir, 'plugins'), plugin = join(store, 'computer-deadline')
  await mkdir(plugin, { recursive: true })
  await writeFile(join(plugin, 'harnessdesk.plugin.json'), JSON.stringify({ id: 'computer-deadline', name: 'Synthetic computer deadline', version: '1.0.0', main: './index.js', permissions: { computer: true } }))
  await writeFile(join(plugin, 'index.js'), `export const plugin={name:'computer-deadline',inject:['tools','computer'],apply(ctx){
    ctx.tools.register({name:'computer_deadline',description:'Synthetic computer call.',inputSchema:{type:'object',properties:{}},execute:async()=>JSON.stringify(await ctx.computer.read('com.apple.TextEdit'))})
  }}`)
  // Scale the shared request clock (a generic child request now waits 600 ms);
  // leave the outer invocation deadline at one second.
  const host = new SupervisedExtensionHost(new ExtensionKernel(), { env: { HARNESSDESK_PLUGINS: store }, computerEngine: engine, confine: false, invokeTimeoutMs: 1000, requestTimeoutScale: 0.02 })
  t.after(async () => { finish(); await host.dispose(); await rm(dir, { recursive: true, force: true }) })
  await host.loadInstalledPlugins()
  const pid = (await host.stats()).pid
  const tool = host.list('tool').find(entry => entry.name === 'computer_deadline')!
  return { host, pid, invoke: () => withComputerInvocation({ conversationId: 'host-conversation', agentName: 'Assistant' }, () => host.invokeTool(tool.id, {}, {})) }
}

test('a computer call waiting on the person outlives the generic request and invocation timers', async t => {
  let timer: ReturnType<typeof setTimeout> | undefined, finish = () => {}
  // An approval answered after both generic clocks would have given up.
  const engine = { read: async () => {
    await new Promise<void>(resolve => { finish = resolve; timer = setTimeout(resolve, 1400) })
    return { outline: 'window ref_1' }
  } } as unknown as ComputerCapability
  const f = await fixture(t, engine, () => { clearTimeout(timer); finish() })
  const result = await f.invoke()
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal((await f.host.stats()).pid, f.pid)
})

test('a computer call past its end-to-end bound is stopped and reports the deadline', async t => {
  let finish = () => {}, aborted = false
  const engine = { read: () => new Promise((_, reject) => {
    const signal = currentComputerInputSignal()
    finish = () => reject(new Error('finished'))
    signal?.addEventListener('abort', () => { aborted = true; reject(new Error('Stopped by the person.')) }, { once: true })
  }) } as unknown as ComputerCapability
  const f = await fixture(t, engine, () => finish())
  const result = await f.invoke()
  assert.equal(result.ok, false)
  if (!result.ok) assert.match(result.error, /exceeded its bounded work deadline/)
  assert.equal(aborted, true)
  assert.equal((await f.host.stats()).pid, f.pid)
})
