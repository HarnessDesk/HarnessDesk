import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { writeFile } from 'node:fs/promises'
import { connect, createServer, Socket } from 'node:net'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { Lane } from '@harnessdesk/protocol'
import { LaneAllocator, LaneStore, availablePorts, laneEnvironment } from '../src/goals/lanes.js'
import { Worktrees } from '../src/worktree.js'
import { makeRepo } from './fixtures/evidence-desk.js'
import { tempDir } from './scratch.js'

const fixture = `import http from 'node:http';const s=http.createServer((_q,r)=>r.end(JSON.stringify({lane:process.env.HARNESSDESK_LANE_ID,port:process.env.PORT,cwd:process.cwd()})));s.listen(Number(process.env.PORT),'127.0.0.1',()=>process.stdout.write('ready\\n'));process.on('SIGTERM',()=>s.close(()=>process.exit(0)))`

async function childFor(t: TestContext, file: string, lane: Lane): Promise<ChildProcess> {
  const child = spawn(process.execPath, [file], { cwd: lane.cwd, env: { ...process.env, ...laneEnvironment(lane) }, stdio: ['ignore', 'pipe', 'pipe'] })
  t.after(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return
    const exited = once(child, 'exit'); child.kill('SIGTERM'); await exited
  })
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('lane server did not start')), 5000)
    child.once('error', reject); child.stdout!.on('data', (chunk: Buffer) => { if (chunk.toString().includes('ready\n')) { clearTimeout(timer); resolve() } })
  })
  return child
}

test('two projects run the same server concurrently from distinct managed checkouts and ports', async (t) => {
  const left = await makeRepo('hd-lane-left-'); const right = await makeRepo('hd-lane-right-')
  const home = tempDir('hd-lane-desk-'); const file = join(home, 'server.mjs'); await writeFile(file, fixture)
  const store = new LaneStore(home); await store.load(); const worktrees = new Worktrees(home)
  const allocator = new LaneAllocator({
    list: () => store.list(), save: lane => store.save(lane), available: availablePorts,
    create: async (id, goal) => { const made = await worktrees.create(goal === 'g1' ? left.dir : right.dir, { name: `lane-${id}` }); assert.ok(made.branch); return { cwd: made.path, branch: made.branch } },
    active: () => false, busy: () => false,
  })
  const [a, b] = await Promise.all([allocator.allocate('g1', 'a', { start: 30000, width: 2, browserProfile: true }), allocator.allocate('g2', 'b', { start: 30000, width: 2, browserProfile: true })])
  await Promise.all([childFor(t, file, a), childFor(t, file, b)])
  const replies = await Promise.all([a, b].map(async lane => (await fetch(`http://127.0.0.1:${lane.ports.start}`)).json()))
  assert.deepEqual(replies, [{ lane: 'a', port: String(a.ports.start), cwd: a.cwd }, { lane: 'b', port: String(b.ports.start), cwd: b.cwd }])
  assert.notEqual(a.cwd, b.cwd); assert.ok(a.ports.end < b.ports.start || b.ports.end < a.ports.start)
  assert.equal(await availablePorts(a.ports, Date.now() + 5000), false)
})

test('an unrelated listener makes its block unavailable and probes leave no handles', async (t) => {
  const occupied = createServer(); occupied.listen(0, '127.0.0.1'); await once(occupied, 'listening')
  t.after(() => new Promise<void>(resolve => occupied.close(() => resolve())))
  const address = occupied.address(); assert.ok(address && typeof address !== 'string')
  const leases: Lane[] = []
  const allocator = new LaneAllocator({ list: () => leases, save: async lane => { const i = leases.findIndex(one => one.id === lane.id); if (i < 0) leases.push(lane); else leases[i] = lane }, available: availablePorts, create: async () => ({ cwd: '/work/lane', branch: 'harnessdesk/lane' }), active: () => false, busy: () => false })
  const lane = await allocator.allocate('g1', 'a', { start: address.port, width: 1, browserProfile: true })
  assert.ok(lane.ports.start > address.port); assert.equal(await availablePorts(lane.ports, Date.now() + 5000), true)
})

test('a server bound to every address, as most dev servers are, is seen', async (t) => {
  for (const options of [{ port: 0 }, { port: 0, host: '0.0.0.0' }, { port: 0, host: '::', ipv6Only: true }]) {
    const server = createServer(); server.listen(options); await once(server, 'listening')
    t.after(() => new Promise<void>(resolve => server.close(() => resolve())))
    const address = server.address(); assert.ok(address && typeof address !== 'string')
    assert.equal(await availablePorts({ start: address.port, end: address.port }, Date.now() + 5000), false, JSON.stringify(options))
  }
})

/** A port something listens on where `host` says, closed with the test. */
const listening = async (t: TestContext, host: string): Promise<{ start: number; end: number }> => {
  const server = createServer(); server.listen({ port: 0, host }); await once(server, 'listening')
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())))
  const address = server.address(); assert.ok(address && typeof address !== 'string')
  return { start: address.port, end: address.port }
}

test('a server is still seen when the desk was too busy to hear it in time', async (t) => {
  const ports = await listening(t, '0.0.0.0')
  const asked = availablePorts(ports, Date.now() + 5000)
  // The loop stalls past the wait for an answer, as on a busy machine: the timer is due before the answer is read.
  const until = Date.now() + 400
  while (Date.now() < until) { /* busy */ }
  assert.equal(await asked.catch(() => false), false)
})

/** Windows is slow to refuse a closed port, so there silence is how an empty one sounds. */
const HEARS_SILENCE = { skip: process.platform === 'win32' }

test('a call nobody answers does not say the port is empty', HEARS_SILENCE, async (t) => {
  const { start } = await listening(t, '127.0.0.1')
  const free = { start: start + 1, end: start + 1 }
  const silent = (): Socket => new Socket()
  await assert.rejects(availablePorts(free, Date.now() + 5000, false, silent), /did not answer/)
  // A new lane takes no block that loopback says nothing about.
  assert.equal(await availablePorts(free, Date.now() + 5000, true, silent), false)
})

test('a new lane is not refused because a network address says nothing', async (t) => {
  const { start } = await listening(t, '127.0.0.1')
  const free = { start: start + 1, end: start + 1 }
  // As a VPN that swallows calls to its own address does.
  const mute = (options: { host: string; port: number }): Socket => ['127.0.0.1', '::1'].includes(options.host) ? connect(options) : new Socket()
  assert.equal(await availablePorts(free, Date.now() + 5000, true, mute), true)
})

test('giving ports back stops at the first address that says nothing, and a new lane still asks every one', HEARS_SILENCE, async (t) => {
  const { start } = await listening(t, '127.0.0.1')
  const wide = { start: start + 1, end: start + 100 }
  let calls = 0
  // Whatever calls `::1` hears nothing back, and every other address answers that nobody is there.
  const dial = (options: { host: string; port: number }): Socket => {
    calls++
    const socket = new Socket()
    if (options.host !== '::1') queueMicrotask(() => socket.emit('error', Object.assign(new Error('refused'), { code: 'ECONNREFUSED' })))
    return socket
  }
  await assert.rejects(availablePorts(wide, Date.now() + 5000, false, dial), /did not answer/)
  assert.ok(calls <= 32, `one round of calls, then the lane is kept: ${calls}`)
  calls = 0
  assert.equal(await availablePorts(wide, Date.now() + 5000, true, dial), false)
  assert.ok(calls >= 200, `a block for a new lane is asked whole: ${calls}`)
})
