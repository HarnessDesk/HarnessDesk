import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { WebSocketServer } from 'ws'
import { chmod, cp, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createLeadJournal } from '../src/journal.js'
import { cachedLeadRuntimeProbe, chooseLeadRuntime, hostLeadRuntime, leadChildEnv, probeLeadRuntime, type LeadRuntime } from '../src/supervisor.js'
import { CLIENT_METHODS } from '@harnessdesk/protocol'

const secret = 'sk-test-not-real-0000' // hd-secrets-ok: synthetic test credential
const descriptor = { home: '/demo/desk', pid: 123, startedAt: 1, hostVersion: 'test', protocolVersion: 1, socketPath: '/demo/desk/lead.sock' }
const module = () => import('../src/' + 'supervisor.js')
const frame = (value: unknown) => { const body = Buffer.from(JSON.stringify(value, (_key, item) => item instanceof Map ? { $leadMap: [...item] } : item)), head = Buffer.alloc(4); head.writeUInt32BE(body.length); return Buffer.concat([head, body]) }
const decode = (stream: PassThrough, receive: (value: any) => void) => {
  let buffer = Buffer.alloc(0)
  stream.on('data', data => { buffer = Buffer.concat([buffer, data]); while (buffer.length >= 4 && buffer.length >= buffer.readUInt32BE() + 4) {
    const size = buffer.readUInt32BE(); const body = buffer.subarray(4, size + 4); buffer = buffer.subarray(size + 4); receive(JSON.parse(body.toString()))
  } })
}
const fake = (respond?: (message: any, child: any) => void) => {
  const child: any = new EventEmitter()
  child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.pid = 4242; child.exitCode = null
  child.kill = () => { child.exitCode = 0; queueMicrotask(() => child.emit('exit', 0, null)); return true }
  decode(child.stdin, value => {
    if (respond) respond(value, child)
    else if (value.type === 'initialize') child.stdout.write(frame({ version: 1, type: 'ready' }))
    else if (value.type === 'shutdown') child.kill()
    else if (value.type === 'request') child.stdout.write(frame({ version: 1, type: 'response', id: value.id, result: { status: 'completed' } }))
  })
  return child
}
const fixture = async (extra: any = {}) => {
  const records: any[] = [], journal = await createLeadJournal({ read: async () => [], append: async record => { records.push(record) } })
  let spawns = 0, starts = 0, exits = 0, args: any[] = []
  const child = fake()
  const { LeadSupervisor } = await module()
  const supervisor = new LeadSupervisor({ journal, bootstrap: async () => ({ key: secret, descriptor, project: { id: 'project', path: '/demo/project' }, prices: {} }),
    connectDesk: async () => null,
    resolveTool: async () => { throw new Error('unused') }, freezePlan: async (value: unknown) => value,
    readEvidence: async () => { throw new Error('unused') }, onStarted: () => { starts++ }, onExit: () => { exits++ },
    spawn: (...value: any[]) => { spawns++; args = value; return child }, startupMs: 1000, shutdownMs: 30, ...extra })
  return { supervisor, child, journal, records, counts: () => ({ spawns, starts, exits }), args: () => args }
}
const request = { messages: [{ role: 'user', content: [{ type: 'text', text: 'Inspect desk' }] }], maxTokens: 32 }

test('a runtime that fails the probe refuses before bootstrap or spawn and repeated attempts stay unavailable', async () => {
  let bootstraps = 0, probes = 0
  const f = await fixture({ probeRuntime: async () => { probes++; return { supported: false, reason: 'rejected the Lead flags (exit 9)' } },
    runtimes: [{ binary: '/demo/node', version: '24.19.0', electron: true, label: "this app's runtime" }],
    bootstrap: async () => { bootstraps++; throw new Error('must not bootstrap') } })
  for (let attempt = 0; attempt < 2; attempt++) {
    await assert.rejects(f.supervisor.ensure(), (error: any) => error.message === 'lead-runtime-unsupported' && error.wireCode === 'lead-runtime-unsupported'
      && error.reason === "this app's runtime (Node 24.19.0) rejected the Lead flags (exit 9)")
  }
  assert.equal(probes, 2, 'the supervisor asks its prober each time; caching is the prober\'s job')
  assert.equal(bootstraps, 0)
  assert.deepEqual(f.counts(), { spawns: 0, starts: 0, exits: 0 })
  assert.equal(f.supervisor.live, false)
  await f.supervisor.stop()
})

test('synthetic key and descriptor use framed stdin only; argv, environment and stderr stay secret-free', async () => {
  const f = await fixture(); const logs: string[] = []
  const stderrWrite = process.stderr.write
  process.stderr.write = ((chunk: unknown) => { logs.push(String(chunk)); return true }) as typeof process.stderr.write
  process.env['LEAD_TEST_SECRET'] = secret; process.env['NODE_OPTIONS'] = '--inspect'
  try {
    await f.supervisor.ensure(); f.child.stderr.write(secret)
    assert.equal(JSON.stringify(f.args()).includes(secret), false)
    assert.equal(JSON.stringify(f.args()).includes(descriptor.socketPath), false)
    assert.equal(JSON.stringify(f.args()).includes('NODE_OPTIONS'), false)
    assert.equal(JSON.stringify(logs).includes(secret), false)
    assert.equal(JSON.stringify(f.supervisor).includes(secret), false)
    assert.equal(f.supervisor.live, true)
  } finally { process.stderr.write = stderrWrite; delete process.env['LEAD_TEST_SECRET']; delete process.env['NODE_OPTIONS']; await f.supervisor.stop() }
})

test('two simultaneous sends share one startup and one child', async () => {
  const f = await fixture()
  try { await Promise.all([f.supervisor.send(request), f.supervisor.send(request)]); assert.deepEqual(f.counts(), { spawns: 1, starts: 1, exits: 0 }) }
  finally { await f.supervisor.stop() }
})

test('stop waits for the old pid to exit and rejects startup during teardown', async () => {
  const f = await fixture(); await f.supervisor.ensure()
  const stopped = f.supervisor.stop('key-replaced')
  await assert.rejects(f.supervisor.ensure(), /stopping/)
  await stopped; assert.equal(f.supervisor.live, false); assert.equal(f.counts().exits, 1)
})

test('a captured child exit waits for the durable stop decision and keeps its own policy', async () => {
  const exits: unknown[] = []
  const f = await fixture({ onExit: (_reason: string, policy: unknown) => { exits.push(policy) },
    runtimes: [{ binary: '/synthetic/node', version: '26.0.0', electron: false, label: 'fake' }],
    probeRuntime: async () => ({ supported: true }) })
  await f.supervisor.ensure()
  const hold = f.supervisor.holdMentionExit()
  assert.ok(hold)
  try {
    f.child.kill()
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(exits, [], 'an exit cannot run cleanup while the stop write is undecided')
    hold.resolve('one-shot')
    await hold.done
    assert.deepEqual(exits, ['one-shot'], 'the old child carries the captured policy to its own exit')
  } finally {
    hold.resolve('ordinary')
    await f.supervisor.stop().catch(() => {})
  }
})

test('a proven uncommitted child hold can be taken again for a later attempt', async () => {
  const f = await fixture({ runtimes: [{ binary: '/synthetic/node', version: '26.0.0', electron: false, label: 'fake' }],
    probeRuntime: async () => ({ supported: true }) })
  await f.supervisor.ensure()
  const first = f.supervisor.holdMentionExit()
  assert.ok(first)
  first.resolve('ordinary')
  const later = f.supervisor.holdMentionExit()
  try { assert.ok(later, 'a confirmed no-commit does not hold the child forever') }
  finally { later?.resolve('ordinary'); await f.supervisor.stop().catch(() => {}) }
})

test('a captured child receives at most one shutdown only after one-shot authorization', async () => {
  const policies: unknown[] = []
  const f = await fixture({ onExit: (_reason: string, policy: unknown) => { policies.push(policy) },
    runtimes: [{ binary: '/synthetic/node', version: '26.0.0', electron: false, label: 'fake' }],
    probeRuntime: async () => ({ supported: true }) })
  await f.supervisor.ensure()
  const hold = f.supervisor.holdMentionExit()!
  try {
    assert.throws(() => hold.requestStop())
    hold.resolve('one-shot')
    assert.throws(() => hold.requestStop(), 'the durable marker and receipt must be authorized first')
    hold.authorizeStop()
    hold.requestStop()
    assert.throws(() => hold.requestStop(), 'the same child must not be signalled twice')
    await hold.done
    assert.deepEqual(policies, ['one-shot'])
  } finally { hold.resolve('ordinary'); await f.supervisor.stop().catch(() => {}) }
})

for (const reason of ['lead-host-shutdown', 'lead-request-cancelled']) test(`an undecided child hold keeps ${reason} bounded without ordinary cleanup`, async () => {
  const policies: unknown[] = []
  const f = await fixture({ onExit: (_reason: string, policy: unknown) => { policies.push(policy) },
    runtimes: [{ binary: '/synthetic/node', version: '26.0.0', electron: false, label: 'fake' }],
    probeRuntime: async () => ({ supported: true }) })
  await f.supervisor.ensure()
  const hold = f.supervisor.holdMentionExit()!
  try {
    await assert.rejects(f.supervisor.stop(reason), /shutdown-timeout/)
    assert.deepEqual(policies, [], 'an uncertain write never releases ordinary dynamic cleanup')
  } finally {
    hold.resolve('one-shot')
    await hold.done
  }
  assert.deepEqual(policies, ['one-shot'])
})

test('a child that exits while its marker is being saved receives no later shutdown', async () => {
  const policies: unknown[] = []
  const f = await fixture({ onExit: (_reason: string, policy: unknown) => { policies.push(policy) },
    runtimes: [{ binary: '/synthetic/node', version: '26.0.0', electron: false, label: 'fake' }],
    probeRuntime: async () => ({ supported: true }) })
  await f.supervisor.ensure()
  const hold = f.supervisor.holdMentionExit()!
  try {
    f.child.kill()
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(policies, [])
    hold.resolve('one-shot')
    hold.authorizeStop()
    assert.throws(() => hold.requestStop(), /child-changed/)
    await hold.done
    assert.deepEqual(policies, ['one-shot'])
  } finally { hold.resolve('ordinary'); await f.supervisor.stop().catch(() => {}) }
})

test('malformed or out-of-order framed child messages terminate its pid', async () => {
  const f = await fixture(); await f.supervisor.ensure()
  f.child.stdout.write(frame({ version: 1, type: 'rpc', id: 2, operation: 'recover', args: [] }))
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(f.supervisor.live, false); assert.equal(f.counts().exits, 1)
})

test('journal recovery is refused while the supervisor child is live', async () => {
  const f = await fixture(); await f.supervisor.ensure()
  try { await assert.rejects(f.journal.recover(async () => []), /live-child/) }
  finally { await f.supervisor.stop() }
  await f.journal.recover(async () => [])
})

test('runtime permission grants refuse spawning and opening an unrelated file', async () => {
  let diagnostics: any
  const f = await fixture({ spawn: (binary: string, args: string[], options: any) => {
    const child = spawn(binary, [...args.slice(0, -1), fileURLToPath(new URL('./fixtures/permission-probe.js', import.meta.url))], options)
    return child
  } })
  try { diagnostics = await f.supervisor.send(request); assert.deepEqual(diagnostics, { status: 'completed', text: 'spawn:ERR_ACCESS_DENIED;read:ERR_ACCESS_DENIED' }) }
  finally { await f.supervisor.stop() }
})

for (const layout of ['nested', 'hoisted', 'ancestor-hoisted', 'archive-hoisted', 'archive-ancestor-hoisted', 'archive-only'] as const) test(`the restricted child loads ${layout} dependencies without reading neighbouring files`, async t => {
  const scratch = await realpath(await mkdtemp(join(tmpdir(), 'hd-lead-layout-')))
  t.after(() => rm(scratch, { recursive: true, force: true }))
  const archived = layout.startsWith('archive-'), archiveOnly = layout === 'archive-only'
  const modules = join(scratch, ...(archived ? [archiveOnly ? 'app.asar' : 'app.asar.unpacked'] : []), 'node_modules')
  const leadRelative = layout.endsWith('ancestor-hoisted') ? '@harnessdesk/server/node_modules/@harnessdesk/lead' : '@harnessdesk/lead'
  const leadRoot = join(modules, leadRelative)
  const dependencies = layout === 'nested' ? join(leadRoot, 'node_modules') : modules
  const ownRoot = fileURLToPath(new URL('../..', import.meta.url))
  await mkdir(leadRoot, { recursive: true })
  await cp(join(ownRoot, 'dist/src'), join(leadRoot, 'dist/src'), { recursive: true })
  await cp(join(ownRoot, 'package.json'), join(leadRoot, 'package.json'))
  for (const name of ['client', 'protocol']) {
    const source = join(ownRoot, `node_modules/@harnessdesk/${name}`), target = join(dependencies, `@harnessdesk/${name}`)
    await mkdir(target, { recursive: true })
    await cp(join(source, 'dist'), join(target, 'dist'), { recursive: true })
    await cp(join(source, 'package.json'), join(target, 'package.json'))
  }
  const wsRoot = dirname(fileURLToPath(import.meta.resolve('ws/package.json')))
  await cp(wsRoot, join(dependencies, 'ws'), { recursive: true })
  const unrelated = join(modules, 'unrelated/private.txt')
  await mkdir(dirname(unrelated), { recursive: true }); await writeFile(unrelated, 'private fixture')
  let supervisorRoot = leadRoot
  if (archived && !archiveOnly) {
    // Electron loads modules through its virtual archive path. Plain Node can only run the unpacked copy.
    const archivedModules = join(scratch, 'app.asar/node_modules')
    await cp(modules, archivedModules, { recursive: true })
    supervisorRoot = join(archivedModules, leadRelative)
    await rm(join(supervisorRoot, 'dist/src/child.js'))
  }
  const { leadChildArgs, probeLeadRuntime: probeLayout } = await import(pathToFileURL(join(supervisorRoot, 'dist/src/supervisor.js')).href)
  const args = leadChildArgs()
  assert.equal(args.at(-1), join(leadRoot, 'dist/src/child.js'), 'the child uses the unpacked twin only when it exists')
  if (archived && !archiveOnly) {
    const paths = [args.at(-1), ...args.filter((arg: string) => arg.startsWith('--allow-fs-read=')).map((arg: string) => arg.slice('--allow-fs-read='.length))]
    assert.equal(paths.some((path: string) => path.includes('/app.asar/') || path.includes('\\app.asar\\')), false, 'entry and read grants must use the physical package tree')
  }
  // The probe runs this layout's real child entry, so passing it proves the module graph loads under the grants.
  assert.deepEqual(await probeLayout(hostLeadRuntime()), { supported: true })
  const options = { encoding: 'utf8' as const, env: leadChildEnv(), timeout: 10_000 }
  const loaded = spawnSync(process.execPath, args, { ...options, input: frame({ version: 1, type: 'shutdown' }) })
  assert.equal(loaded.status, 0, `the real child must load before it can handle shutdown: ${loaded.stderr}`)
  const probe = join(leadRoot, 'dist/src/layout-permissions.js')
  await writeFile(probe, `import './child.js';
    import { readFileSync } from 'node:fs';
    import { spawnSync } from 'node:child_process';
    import { connect } from 'node:net';
    const denied = operation => { try { operation(); return 'allowed' } catch (error) { return error.code } };
    const network = await new Promise(resolve => {
      try { const socket = connect({ host: '127.0.0.1', port: 1 });
        socket.once('error', error => resolve(error.code));
        socket.once('connect', () => { socket.destroy(); resolve('allowed') });
      } catch (error) { resolve(error.code) }
    });
    console.log(JSON.stringify({
      read: denied(() => readFileSync(${JSON.stringify(unrelated)})),
      spawn: denied(() => spawnSync(process.execPath, ['--version'])),
      network,
    }));`)
  const restricted = spawnSync(process.execPath, [...args.slice(0, -1), probe], options)
  assert.equal(restricted.status, 0, restricted.stderr)
  assert.deepEqual(JSON.parse(restricted.stdout), { read: 'ERR_ACCESS_DENIED', spawn: 'ERR_ACCESS_DENIED', network: 'ERR_ACCESS_DENIED' })
})

const dispatchFixture = async (extra: any = {}) => {
  const { fixture: managementFixture, contract } = await import('./fixtures/loop.js')
  const { leadReviewedResultSource } = await import('../src/recipes/reviewed-result.js')
  const management = await managementFixture(); await management.approve()
  let dispatched!: (message: any) => void
  const dispatch = new Promise<any>(resolve => { dispatched = resolve })
  let rpcReply!: (message: any) => void
  const reply = new Promise<any>(resolve => { rpcReply = resolve })
  const input = { id: 'child-attempt', stepId: 'forged-step', context: { forged: true }, request: {
    method: 'flow/start-goal', params: { root: contract.project.path, source: leadReviewedResultSource, token: 'preview-1', sentence: contract.goal,
      vars: {}, attended: true, seats: { implement: [contract.steps[0]!.assignments[0]!.seat], review: [contract.steps[0]!.assignments[1]!.seat] } },
    project: null, runId: null, start: null } }
  const child = fake((message, child) => {
    if (message.type === 'initialize') child.stdout.write(frame({ version: 1, type: 'ready' }))
    if (message.type === 'request') child.stdout.write(frame({ version: 1, type: 'rpc', id: 1, operation: 'execute', args: [input] }))
    if (message.type === 'dispatch') dispatched(message)
    if (message.type === 'reply') rpcReply(message)
    if (message.type === 'shutdown') child.kill()
  })
  const f = await fixture({ journal: management.journal, resolveTool: management.options.resolveTool, spawn: () => child, ...extra })
  return { ...f, child, journal: management.journal, records: management.records, dispatch, reply }
}

test('child journal attempt and result reach the host writer while host budget updates complete mid-dispatch', async () => {
  const f = await dispatchFixture()
  const sent = f.supervisor.send(request).catch(() => {})
  const dispatched = await f.dispatch
  assert.equal(f.journal.state.attempts.get('child-attempt')?.phase, 'started')
  assert.equal(f.journal.state.attempts.get('child-attempt')?.stepId, 'work')
  await f.journal.updateBudget({ version: 1, type: 'tighten', now: 100, caps: { usdMicros: 90_000, rounds: 10 } })
  f.child.stdout.write(frame({ version: 1, type: 'dispatch-result', id: dispatched.id, ok: true,
    value: { value: { id: 'run-1' }, identity: { correlationId: 'child-attempt', runId: 'run-1', teamId: 'team-1' } } }))
  const reply = await f.reply
  assert.equal(reply.value.outcome, 'succeeded')
  assert.equal(f.records.some(record => record.type === 'attempt' && record.id === 'child-attempt'), true)
  assert.equal(f.records.some(record => record.type === 'result' && record.id === 'child-attempt' && record.outcome === 'succeeded'), true)
  await f.supervisor.stop(); await sent
})

test('malformed journal command kills a live dispatch and its host attempt becomes uncertain', async () => {
  const f = await dispatchFixture()
  const sent = f.supervisor.send(request).catch(() => {})
  await f.dispatch
  f.child.stdout.write(frame({ version: 1, type: 'rpc', id: 2, operation: 'execute', args: ['invalid'] }))
  await f.supervisor.stop(); await sent
  assert.equal(f.supervisor.live, false)
  assert.equal(f.journal.state.attempts.get('child-attempt')?.outcome, 'uncertain')
})

test('startup and shutdown deadlines terminate only their unresponsive child pid', async () => {
  let killed = 0
  const child = fake(() => {})
  child.kill = () => { killed++; queueMicrotask(() => child.emit('exit', 0, null)); return true }
  const f = await fixture({ spawn: () => child, startupMs: 15 })
  await assert.rejects(f.supervisor.ensure(), /startup/)
  await f.supervisor.stop(); assert.equal(killed > 0, true)
  const idle = fake((message, child) => { if (message.type === 'initialize') child.stdout.write(frame({ version: 1, type: 'ready' })) })
  let shutdownPid = 0
  idle.kill = () => { shutdownPid = idle.pid; queueMicrotask(() => idle.emit('exit', 0, null)); return true }
  const g = await fixture({ spawn: () => idle, shutdownMs: 15 }); await g.supervisor.ensure(); await g.supervisor.stop()
  assert.equal(shutdownPid, 4242)
})

test('an evidence burst without a run or card event makes the child read the desk once', async () => {
  const childModule = await import('../src/' + 'child.js')
  const { fixture: managementFixture } = await import('./fixtures/loop.js')
  const management = await managementFixture(), input = new PassThrough(), output = new PassThrough()
  const received: any[] = []
  // Answer the child's journal and desk calls as the host would, so its loop starts and can refresh.
  decode(output, message => {
    received.push(message)
    if (message.type === 'rpc') input.write(frame({ version: 1, type: 'reply', id: message.id, ok: true, value: null, state: management.journal.state }))
  })
  let reads = 0
  const runtime = childModule.runLeadChild({ input, output, connectDesk: async () => ({ ...management.options.desk,
    synced: async () => { reads++; await management.options.desk.synced() },
    close: async () => { await management.options.desk.events()[Symbol.asyncIterator]().return() } }), onExit: () => {} })
  input.write(frame({ version: 1, type: 'initialize', config: { key: secret, descriptor, project: { id: 'project', path: '/demo/project' }, model: 'fixture-model', prices: management.options.messages.prices }, state: management.journal.state }))
  for (let i = 0; i < 30; i++) await Promise.resolve()
  const before = reads
  // A check a person ran lands as evidence alone: nothing in the subscription wakes the loop.
  for (let i = 0; i < 20; i++) input.write(frame({ version: 1, type: 'evidence-changed' }))
  await new Promise(resolve => setTimeout(resolve, 80))
  assert.equal(reads - before, 1, 'evidence messages share the desk event coalescing window')
  assert.equal(received.some(message => message.type === 'desk-lost'), false)
  await runtime.close()
})

test('withdrawn ownership ends the actual child subscription wait with a typed reason', async () => {
  const childModule = await import('../src/' + 'child.js')
  const { fixture: managementFixture } = await import('./fixtures/loop.js')
  const management = await managementFixture(), input = new PassThrough(), output = new PassThrough()
  const received: any[] = []; decode(output, message => received.push(message))
  const exits: number[] = []
  const runtime = childModule.runLeadChild({ input, output, connectDesk: async () => ({ ...management.options.desk, close: async () => {
    await management.options.desk.events()[Symbol.asyncIterator]().return()
  } }), onExit: (code: number) => exits.push(code) })
  input.write(frame({ version: 1, type: 'initialize', config: { key: secret, descriptor, project: { id: 'project', path: '/demo/project' }, model: 'fixture-model', prices: management.options.messages.prices }, state: management.journal.state }))
  for (let i = 0; i < 30; i++) await Promise.resolve()
  input.write(frame({ version: 1, type: 'ownership-withdrawn', runId: 'run-1' }))
  for (let i = 0; i < 100; i++) await Promise.resolve()
  assert.equal(received.some(message => message.type === 'wait-ended' && message.runId === 'run-1' && message.reason === 'ownership-withdrawn'), true)
  assert.deepEqual(exits, [0]); await runtime.close()
})

test('shutdown abandons a hung host scope read and fences its late journal admission', async () => {
  let release!: (value: unknown) => void, resolved!: () => void
  const started = new Promise<void>(resolve => { resolved = resolve })
  const f = await fixture({ resolveTool: () => { resolved(); return new Promise(resolve => { release = resolve }) } })
  await f.supervisor.ensure()
  f.child.stdout.write(frame({ version: 1, type: 'rpc', id: 1, operation: 'execute', args: [{ id: 'late-attempt', context: {},
    request: { method: 'library/usage', params: {}, project: null, runId: null, start: null } }] }))
  await started
  const stopped = f.supervisor.stop()
  try {
    const result = await Promise.race([stopped.then(() => 'stopped'), new Promise(resolve => setTimeout(() => resolve('timeout'), 50))])
    assert.equal(result, 'stopped')
  } finally {
    release({ project: null, runId: null, start: null, context: {} }); await stopped
  }
  assert.equal(f.journal.state.attempts.has('late-attempt'), false)
})

test('a replacement waits until the departed child exit cleanup finishes', async () => {
  let release!: () => void, cleaning!: () => void, spawned = 0
  const cleanup = new Promise<void>(resolve => { release = resolve }), started = new Promise<void>(resolve => { cleaning = resolve })
  const children: any[] = []
  const f = await fixture({ spawn: () => { spawned++; const child = fake(); children.push(child); return child }, onExit: async () => { cleaning(); await cleanup } })
  await f.supervisor.ensure(); children[0].kill(); await started
  const next = f.supervisor.ensure()
  await new Promise(resolve => setTimeout(resolve, 20))
  try { assert.equal(spawned, 1) } finally { release(); await next; await f.supervisor.stop() }
})

test('a refused journal lifetime latch still observes the killed child exit', async () => {
  const f = await fixture({ startupMs: 15 })
  f.journal.setChildLive = (live: boolean) => { if (live) throw new Error('recovery-active') }
  await assert.rejects(f.supervisor.ensure())
  await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(f.supervisor.live, false)
})

test('a malformed successful dispatch result cannot record a succeeded attempt', async () => {
  const f = await dispatchFixture(), sent = f.supervisor.send(request).catch(() => {})
  const dispatched = await f.dispatch
  f.child.stdout.write(frame({ version: 1, type: 'dispatch-result', id: dispatched.id, ok: true,
    value: { value: 'forged', identity: { correlationId: 'child-attempt', runId: 'run-1', teamId: 'team-1' }, unexpected: true } }))
  await new Promise(resolve => setTimeout(resolve, 10)); await f.supervisor.stop(); await sent
  assert.equal(f.journal.state.attempts.get('child-attempt')?.outcome, 'uncertain')
})

test('journal refuses child admission as soon as recovery is queued', async () => {
  const journal = await createLeadJournal({ read: async () => [], append: async () => {} })
  const recovered = journal.recover(async () => [])
  try { assert.throws(() => journal.setChildLive(true), /recovery-active/) }
  finally { journal.setChildLive(false); await recovered }
  journal.setChildLive(true); journal.setChildLive(false)
})

test('malformed journal and a forged success in the same stdout chunk cannot overtake termination', async () => {
  const f = await dispatchFixture(), sent = f.supervisor.send(request).catch(() => {})
  const dispatched = await f.dispatch
  f.child.kill = () => { setTimeout(() => f.child.emit('exit', 0, null), 10); return true }
  f.child.stdout.write(Buffer.concat([
    frame({ version: 1, type: 'rpc', id: 2, operation: 'execute', args: ['invalid'] }),
    frame({ version: 1, type: 'dispatch-result', id: dispatched.id, ok: true,
      value: { value: {}, identity: { correlationId: 'child-attempt', runId: 'run-1', teamId: 'team-1' } } }),
  ]))
  await f.supervisor.stop(); await sent
  assert.equal(f.journal.state.attempts.get('child-attempt')?.outcome, 'uncertain')
})

test('actual child and all transitive modules load using only precise production read grants', async () => {
  const f = await fixture(); await f.supervisor.ensure()
  const [binary, args, options] = f.args()
  const entry = args.at(-1)
  const child = spawn(binary, [...args.slice(0, -1), '--input-type=module', '--eval',
    `await import(${JSON.stringify(new URL('file://' + entry).href)}); process.stdout.write('loaded')`], options)
  let stdout = '', stderr = ''
  child.stdout!.on('data', chunk => { stdout += chunk.toString() }); child.stderr!.on('data', chunk => { stderr += chunk.toString() })
  try {
    const exit = await new Promise(resolve => child.once('exit', code => resolve(code)))
    assert.equal(exit, 0, stderr); assert.equal(stdout, 'loaded')
  } finally { await f.supervisor.stop() }
})

test('stop retains its fence for an exited child until asynchronous cleanup completes', async () => {
  let release!: () => void, cleaning!: () => void
  const cleanup = new Promise<void>(resolve => { release = resolve }), began = new Promise<void>(resolve => { cleaning = resolve })
  const f = await fixture({ onExit: async () => { cleaning(); await cleanup } })
  await f.supervisor.ensure(); f.child.kill(); await began
  let stopped = false; const stop = f.supervisor.stop().then(() => { stopped = true })
  await new Promise(resolve => setTimeout(resolve, 5))
  try { assert.equal(stopped, false) } finally { release(); await stop }
})

test('a child that speaks after the host began stopping it exits for the stop, not for a broken protocol', async () => {
  const reasons: string[] = []
  const child = fake((message, self) => {
    if (message.type === 'initialize') self.stdout.write(frame({ version: 1, type: 'ready' }))
    // The cancelled loop still has one thing to say as it goes.
    if (message.type === 'shutdown') { self.stdout.write(frame({ version: 1, type: 'rpc', id: 1, operation: 'setManagementPhase', args: ['waiting-for-user', 'lead-request-failed'] })); setTimeout(() => self.kill(), 5) }
  })
  const f = await fixture({ spawn: () => child, onExit: (reason: string) => { reasons.push(reason) } })
  await f.supervisor.ensure()
  await f.supervisor.stop('lead-request-cancelled')
  assert.deepEqual(reasons, ['lead-request-cancelled'])
})

test('a hung exit hook hits the shutdown deadline while replacement remains fenced', async () => {
  let release!: () => void
  const cleanup = new Promise<void>(resolve => { release = resolve })
  const f = await fixture({ onExit: () => cleanup, shutdownMs: 10 })
  await f.supervisor.ensure()
  const stop = f.supervisor.stop()
  try {
    const result = await Promise.race([stop.then(() => 'resolved', () => 'rejected'), new Promise(resolve => setTimeout(() => resolve('timeout'), 80))])
    assert.equal(result, 'rejected')
    assert.equal(f.counts().spawns, 1)
  } finally { release(); await stop.catch(() => {}) }
})

test('a timed out bootstrap cannot launch a parallel replacement before its late settlement', async () => {
  let release!: (value: unknown) => void, bootstraps = 0
  const f = await fixture({ startupMs: 10, bootstrap: () => { bootstraps++; return new Promise(resolve => { release = resolve }) } })
  await assert.rejects(f.supervisor.ensure(), /startup-timeout/)
  const second = f.supervisor.ensure().catch(() => {})
  try { assert.equal(bootstraps, 1) }
  finally { release({ key: secret, descriptor, project: { id: 'project', path: '/demo/project' }, prices: {} }); await second; await f.supervisor.stop() }
})

test('the actual child survives a healthy subscription-changed gap', async () => {
  const { runLeadChild } = await import('../src/' + 'child.js')
  const { fixture: managementFixture, project } = await import('./fixtures/loop.js')
  const management = await managementFixture()
  const child: any = new EventEmitter()
  child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.pid = 4242
  const runtime = runLeadChild({ input: child.stdin, output: child.stdout,
    connectDesk: async () => ({ ...management.options.desk, call: async (method: string, params: unknown) => {
      if (method === 'client/subscribe') management.emit({ type: 'gap', reason: 'subscription-changed' })
      return management.options.desk.call(method, params)
    }, close: () => { void management.options.desk.events()[Symbol.asyncIterator]().return() } }), onExit: () => child.emit('exit', 0, null) })
  child.kill = () => { void runtime.close().then(() => child.emit('exit', 0, null)); return true }
  const f = await fixture({ journal: management.journal, resolveTool: management.options.resolveTool,
    bootstrap: async () => ({ key: secret, descriptor, project, model: 'fixture-model', prices: management.options.messages.prices }), spawn: () => child })
  try { await f.supervisor.ensure(); await new Promise(resolve => setTimeout(resolve, 20)); assert.equal(f.supervisor.live, true) }
  finally { await f.supervisor.stop(); await runtime.close() }
})

test('the child is granted no network; the desk arrives only as the socket the host hands over', async () => {
  const f = await fixture(); await f.supervisor.ensure()
  const [binary, args, options] = f.args()
  assert.ok(args.includes('--no-allow-net'), 'older runtimes must refuse an unknown deny flag instead of silently granting network')
  const child = spawn(binary, [...args.slice(0, -1), '--eval', "process.stdout.write(String(process.permission.has('net')))"], options)
  let stdout = ''
  child.stdout!.on('data', chunk => { stdout += chunk.toString() })
  try {
    const exit = await new Promise(resolve => child.once('exit', code => resolve(code)))
    assert.equal(exit, 0); assert.equal(stdout, 'false')
  } finally { await f.supervisor.stop() }
})

test('the actual child returns a typed refusal for a paused management request without exiting', async () => {
  const { runLeadChild } = await import('../src/' + 'child.js')
  const { fixture: managementFixture, project } = await import('./fixtures/loop.js')
  const management = await managementFixture()
  await management.journal.setManagementPhase('waiting-for-user', 'lead-request-refused')
  const child: any = new EventEmitter()
  child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.pid = 4242
  const runtime = runLeadChild({ input: child.stdin, output: child.stdout,
    connectDesk: async () => ({ ...management.options.desk, close: () => { void management.options.desk.events()[Symbol.asyncIterator]().return() } }),
    onExit: () => child.emit('exit', 0, null) })
  child.kill = () => { void runtime.close().then(() => child.emit('exit', 0, null)); return true }
  const f = await fixture({ journal: management.journal, resolveTool: management.options.resolveTool,
    bootstrap: async () => ({ key: secret, descriptor, project, model: 'fixture-model', prices: management.options.messages.prices }), spawn: () => child })
  try {
    assert.deepEqual(await f.supervisor.send(request), { status: 'refused', reason: 'lead-management-paused' })
    assert.equal(f.supervisor.live, true)
  } finally { await f.supervisor.stop(); await runtime.close() }
})

test('a child cannot attest that a dispatched start created nothing', async () => {
  const f = await dispatchFixture(), sent = f.supervisor.send(request).catch(() => {})
  const dispatched = await f.dispatch
  f.child.stdout.write(frame({ version: 1, type: 'dispatch-result', id: dispatched.id, ok: true,
    value: { value: {}, identity: null, created: false } }))
  await new Promise(resolve => setTimeout(resolve, 10)); await f.supervisor.stop(); await sent
  assert.equal(f.journal.state.attempts.get('child-attempt')?.outcome, 'uncertain')
})

test('the actual child tool proxy journals its subscription while host budget updates run during dispatch', async () => {
  const { runLeadChild } = await import('../src/' + 'child.js')
  const { fixture: managementFixture, project } = await import('./fixtures/loop.js')
  const management = await managementFixture()
  let announce!: () => void, release!: () => void
  const dispatched = new Promise<void>(resolve => { announce = resolve }), held = new Promise<void>(resolve => { release = resolve })
  const child: any = new EventEmitter()
  child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.pid = 4242
  const runtime = runLeadChild({ input: child.stdin, output: child.stdout,
    connectDesk: async () => ({ ...management.options.desk, call: async (method: string, params: unknown) => {
      if (method === 'client/subscribe') { announce(); await held }
      return management.options.desk.call(method, params)
    }, close: () => { void management.options.desk.events()[Symbol.asyncIterator]().return() } }),
    onExit: () => child.emit('exit', 0, null) })
  child.kill = () => { release(); void runtime.close().then(() => child.emit('exit', 0, null)); return true }
  const f = await fixture({ journal: management.journal, resolveTool: management.options.resolveTool,
    bootstrap: async () => ({ key: secret, descriptor, project, model: 'fixture-model', prices: management.options.messages.prices }), spawn: () => child })
  try {
    await f.supervisor.ensure(); await dispatched
    const attempt = [...management.journal.state.attempts.values()].find(attempt => attempt.method === 'client/subscribe')!
    assert.equal(attempt.phase, 'started')
    await management.journal.updateBudget({ version: 1, type: 'tighten', now: 100, caps: { usdMicros: 90_000, rounds: 10 } })
    release()
    for (let index = 0; index < 200; index++) await Promise.resolve()
    assert.equal(management.journal.state.attempts.get(attempt.id)?.outcome, 'succeeded')
    assert.equal(management.records.some(record => record.type === 'result' && record.id === attempt.id && record.outcome === 'succeeded'), true)
    assert.equal(management.journal.state.budget!.caps.usdMicros, 90_000)
    assert.equal(f.supervisor.live, true)
  } finally { release(); await f.supervisor.stop(); await runtime.close() }
})


test('initial stdin has neither the provider key nor a connectable desk descriptor', async () => {
  const received: any[] = []
  const child = fake((message, child) => {
    received.push(message)
    if (message.type === 'initialize') child.stdout.write(frame({ version: 1, type: 'ready' }))
    if (message.type === 'shutdown') child.kill()
  })
  const f = await fixture({ spawn: () => child })
  try {
    await f.supervisor.ensure()
    assert.equal(JSON.stringify(received).includes(secret), false)
    assert.equal(JSON.stringify(received).includes(descriptor.socketPath), false)
    assert.equal(Object.hasOwn(received[0].config, 'key'), false)
    assert.equal(Object.hasOwn(received[0].config, 'descriptor'), false)
  } finally { await f.supervisor.stop() }
})

test('provider-send round-trips only the bounded body through the host operation', async () => {
  let reply!: (message: any) => void
  const received = new Promise<any>(resolve => { reply = resolve })
  const child = fake((message, child) => {
    if (message.type === 'initialize') child.stdout.write(frame({ version: 1, type: 'ready' }))
    if (message.type === 'request') child.stdout.write(frame({ version: 1, type: 'rpc', id: 1, operation: 'provider-send', args: ['fixture-request', '{"model":"fixture"}'] }))
    if (message.type === 'reply') reply(message)
    if (message.type === 'shutdown') child.kill()
  })
  const calls: unknown[] = []
  const f = await fixture({ spawn: () => child, providerSend: async (requestId: string, body: string) => {
    assert.equal(requestId, 'fixture-request')
    calls.push(body); return { status: 200, body: 'synthetic reply' }
  } })
  const sent = f.supervisor.send(request).catch(() => {})
  try {
    const message = await Promise.race([received, new Promise(resolve => setTimeout(() => resolve(null), 100))])
    assert.ok(message, 'provider operation was rejected instead of answered')
    assert.deepEqual(calls, ['{"model":"fixture"}'])
    assert.deepEqual(message.value, { status: 200, body: 'synthetic reply' })
  } finally { await f.supervisor.stop(); await sent }
})

test('extended permission probe refuses writes, workers, addons and both Unix and TCP connects', async () => {
  const f = await fixture({ spawn: (binary: string, args: string[], options: any) => spawn(binary,
    [...args.slice(0, -1), fileURLToPath(new URL('./fixtures/permission-probe.js', import.meta.url))], options) })
  try {
    const result = await f.supervisor.send({ ...request, system: 'permission-extended' })
    assert.equal(result.status, 'completed')
    assert.deepEqual(JSON.parse((result as any).text), { write: 'ERR_ACCESS_DENIED', worker: 'ERR_ACCESS_DENIED',
      addon: 'ERR_DLOPEN_DISABLED', unix: 'ERR_ACCESS_DENIED', tcp: 'ERR_ACCESS_DENIED' })
  } finally { await f.supervisor.stop() }
})

test('well-formed forged result identity kills the child and leaves the attempt uncertain', async () => {
  const f = await dispatchFixture(), sent = f.supervisor.send(request).catch(() => {})
  try {
    const dispatched = await f.dispatch
    f.child.stdout.write(frame({ version: 1, type: 'dispatch-result', id: dispatched.id, ok: true,
      value: { value: { id: 'run-1' }, identity: { correlationId: 'another-attempt', runId: 'run-1', teamId: 'team-1' } } }))
    await new Promise(resolve => setTimeout(resolve, 30))
    assert.equal(f.supervisor.live, false)
    assert.equal(f.child.exitCode, 0)
    assert.equal(f.journal.state.attempts.get('child-attempt')?.outcome, 'uncertain')
  } finally { await f.supervisor.stop(); await sent }
})

test('valid execute with id 2 first kills the child without admitting an attempt', async () => {
  const child = fake((message, child) => {
    if (message.type === 'initialize') child.stdout.write(frame({ version: 1, type: 'ready' }))
    if (message.type === 'request') child.stdout.write(frame({ version: 1, type: 'rpc', id: 2, operation: 'execute',
      args: [{ id: 'skipped-attempt', request: { method: 'client/subscribe', params: { topics: ['runs'], scope: { run: 'run-1' } } }, context: {} }] }))
    if (message.type === 'dispatch') child.stdout.write(frame({ version: 1, type: 'dispatch-result', id: message.id, ok: true, value: { value: {}, identity: null } }))
    if (message.type === 'shutdown') child.kill()
  })
  const f = await fixture({ spawn: () => child, resolveTool: async () => ({ project: null, runId: 'run-1', start: null,
    context: { desk: { version: 1, revision: 1, mode: 'manage', rules: [] }, synchronized: true } }) })
  const sent = f.supervisor.send(request).catch(() => {})
  try {
    await new Promise(resolve => setTimeout(resolve, 40))
    assert.equal(f.supervisor.live, false)
    assert.equal(child.exitCode, 0)
    const attempt = f.journal.state.attempts.get('skipped-attempt')
    assert.equal(attempt === undefined || attempt.outcome === 'uncertain', true)
  } finally { await f.supervisor.stop(); await sent }
})

test('permission-restricted actual child round-trips the desk on a handed-over socket and Messages through provider-send', async t => {
  const { fixture: managementFixture, project } = await import('./fixtures/loop.js')
  const { message } = await import('./fixtures/fake-messages.js')
  const management = await managementFixture()
  const journal = await createLeadJournal({ read: async () => [], append: async () => {} })
  await journal.setPolicy({ version: 1, revision: 1, mode: 'manage', rules: [] })
  await journal.updateBudget({ version: 1, type: 'initialize', now: Date.now(), logicalGoalId: 'fd-roundtrip',
    caps: { usdMicros: 100_000, rounds: 10 }, freshnessMs: 60_000 })
  const permission = spawnSync(process.execPath, ['--eval', "const s = require('node:net').createServer(); s.on('error', e => { process.stderr.write(e.code); process.exitCode = 1 }); s.listen('/tmp/hd-lead-listen-' + process.pid + '.sock', () => s.close())"], { encoding: 'utf8' })
  assert.equal(permission.status, 0, `Unix listener unavailable in this environment: ${permission.stderr}`)
  const directory = await mkdtemp('/tmp/hd-lead-fd-'), socketPath = `${directory}/desk.sock`
  t.after(() => rm(directory, { recursive: true, force: true }))
  const server = createServer(), websocket = new WebSocketServer({ server })
  const deskCalls: string[] = [], providerCalls: string[] = []
  websocket.on('connection', peer => peer.on('message', raw => {
    const call = JSON.parse(raw.toString()); deskCalls.push(call.method)
    const result = call.method === 'client/hello' ? { protocolVersion: 1, hostVersion: 'test', desk: 'synthetic', tiers: ['read', 'run'], methods: Object.keys(CLIENT_METHODS) }
      : call.method === 'client/subscribe' ? { baseline: 0 }
      : call.method === 'flow/executions' || call.method === 'goal/list' ? [] : {}
    peer.send(JSON.stringify({ id: call.id, ok: true, result }))
  }))
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(socketPath, resolve) })
  t.after(async () => { for (const peer of websocket.clients) peer.terminate(); websocket.close(); await new Promise<void>(resolve => server.close(() => resolve())) })
  const { LeadSupervisor } = await module()
  const supervisor = new LeadSupervisor({ journal, bootstrap: async () => ({ key: secret, descriptor: { ...descriptor, socketPath }, project,
    model: 'fixture-model', prices: management.options.messages.prices }),
    resolveTool: management.options.resolveTool, freezePlan: async (value: unknown) => value, readEvidence: async () => { throw new Error('unused') },
    providerSend: async (requestId: string, body: string) => {
      assert.ok(journal.state.budget?.requests.some(item => item.reservation.requestId === requestId))
      providerCalls.push(body); return message()
    }, startupMs: 2000, shutdownMs: 100 })
  t.after(() => supervisor.stop())
  const result = await supervisor.send(request)
  assert.equal(result.status, 'completed')
  assert.ok(deskCalls.includes('client/hello'))
  assert.ok(deskCalls.includes('client/subscribe'))
  assert.equal(providerCalls.length, 1)
  assert.equal(providerCalls[0]!.includes(secret), false)
  for (const peer of websocket.clients) peer.terminate()
  for (let i = 0; i < 100 && supervisor.live; i++) await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(supervisor.live, false, 'loss of inherited fd must end the child')
})

test('actual child sends Messages through the host port with a key-free memory-visible config', async () => {
  const { runLeadChild } = await import('../src/' + 'child.js')
  const { fixture: managementFixture, project } = await import('./fixtures/loop.js')
  const { message } = await import('./fixtures/fake-messages.js')
  const management = await managementFixture()
  const journal = await createLeadJournal({ read: async () => [], append: async () => {} })
  await journal.setPolicy({ version: 1, revision: 1, mode: 'manage', rules: [] })
  await journal.updateBudget({ version: 1, type: 'initialize', now: Date.now(), logicalGoalId: 'provider-roundtrip',
    caps: { usdMicros: 100_000, rounds: 10 }, freshnessMs: 60_000 })
  const child: any = new EventEmitter()
  child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.pid = 4242
  let config: unknown, calls = 0
  const runtime = runLeadChild({ input: child.stdin, output: child.stdout, connectDesk: async (value: unknown) => {
    config = value
    return { ...management.options.desk, close: () => { void management.options.desk.events()[Symbol.asyncIterator]().return() } }
  }, onExit: () => child.emit('exit', 0, null) })
  child.kill = () => { void runtime.close().then(() => child.emit('exit', 0, null)); return true }
  const f = await fixture({ journal, spawn: () => child, bootstrap: async () => ({ key: secret, descriptor, project,
    model: 'fixture-model', prices: management.options.messages.prices }), resolveTool: management.options.resolveTool,
    providerSend: async (requestId: string, body: string) => {
      assert.ok(journal.state.budget?.requests.some(item => item.reservation.requestId === requestId))
      calls++; assert.equal(body.includes(secret), false); return message()
    } })
  try {
    const result = await f.supervisor.send(request)
    assert.equal(result.status, 'completed')
    assert.equal(calls, 1)
    assert.equal(JSON.stringify(config).includes(secret), false)
    assert.equal(Object.hasOwn(config as object, 'key'), false)
    assert.equal(Object.hasOwn(config as object, 'descriptor'), false)
  } finally { await f.supervisor.stop(); await runtime.close() }
})


for (const [name, args] of [
  ['arity', ['body-only']], ['request id', [1, '{}']], ['body', ['reserved', 1]],
  ['byte bound', ['reserved', '界'.repeat(350_000)]],
] as const) test(`malformed provider-send ${name} terminates the child without a provider call`, async () => {
  let calls = 0
  const f = await fixture({ providerSend: async () => { calls++; return { status: 200, body: '{}' } } })
  try {
    await f.supervisor.ensure()
    f.child.stdout.write(frame({ version: 1, type: 'rpc', id: 1, operation: 'provider-send', args }))
    for (let i = 0; i < 100 && f.supervisor.live; i++) await new Promise(resolve => setTimeout(resolve, 5))
    assert.equal(f.supervisor.live, false)
    assert.equal(calls, 0)
  } finally { await f.supervisor.stop() }
})


// #2085: after a soft summary the next request opens a new epoch, and the child journals the memory Core that epoch's
// instructions read (`memoryEpoch`, three arguments) before it reserves. The frame check allowed two, so the host
// stopped the child as a protocol break: no reserve, `lead-request-failed`, then `lead-child-exited`, on every Resume.
test('the first request after a summary reaches the provider: the child journals its epoch memory without being stopped', async () => {
  const { runLeadChild } = await import('../src/' + 'child.js')
  const { fixture: managementFixture, project } = await import('./fixtures/loop.js')
  const { message } = await import('./fixtures/fake-messages.js')
  const management = await managementFixture()
  const records: any[] = []
  const journal = await createLeadJournal({ read: async () => [], append: async record => { records.push(record) } })
  await journal.setPolicy({ version: 1, revision: 1, mode: 'manage', rules: [] })
  await journal.updateBudget({ version: 1, type: 'initialize', now: Date.now(), logicalGoalId: 'lead-goal',
    caps: { usdMicros: 100_000, rounds: 10 }, freshnessMs: 60_000 })
  // The journal shape the desk showed: a kept memory, a normal exchange, a soft summary applied, then a person message.
  await journal.memoryCore({ revision: 5, entries: [{ id: 'm1', text: 'Reply in short sentences.', kind: 'preference', by: 'person' }] })
  await journal.appendMessage('person-1', 'Check the build.', 'person')
  await journal.appendReply('The build is green.')
  await journal.contextCompactionStarted('context-1', Date.now(), 'soft')
  await journal.contextCompactionApplied({ id: 'context-1', at: Date.now(), fromSeq: 6, toSeq: 1325, beforeTokens: 60_876, afterTokens: 55_468,
    model: 'fixture-model', usdMicros: 0, fallback: false })
  await journal.appendMessage('person-2', 'Only note desk changes from now on.', 'person')
  assert.equal(journal.state.context.epoch, 1)
  const child: any = new EventEmitter()
  child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.pid = 4242
  const runtime = runLeadChild({ input: child.stdin, output: child.stdout, connectDesk: async () => ({ ...management.options.desk,
    close: () => { void management.options.desk.events()[Symbol.asyncIterator]().return() } }), onExit: () => child.emit('exit', 0, null) })
  child.kill = () => { void runtime.close().then(() => child.emit('exit', 0, null)); return true }
  let calls = 0
  const exits: string[] = [], failures: unknown[] = []
  const f = await fixture({ journal, spawn: () => child, bootstrap: async () => ({ key: secret, descriptor, project,
    model: 'fixture-model', prices: management.options.messages.prices }), resolveTool: management.options.resolveTool,
    onExit: (reason: string) => { exits.push(reason) }, onFailure: (failure: unknown) => { failures.push(failure) },
    providerSend: async () => { calls++; return message([{ type: 'text', text: 'Noted.' }]) } })
  try {
    const result = await f.supervisor.send({ ...request, epoch: 1 })
    assert.equal(result.status, 'completed')
    assert.equal(calls, 1, 'the request reached the provider')
    assert.ok(records.some(record => record.type === 'budget' && record.event.type === 'reserve'), 'the request was reserved')
    // The rules the epoch holds ride as a fourth argument, through the same frame check (#2165).
    assert.deepEqual(journal.state.memoryEpoch, { goal: 'lead-goal', epoch: 1, memory: journal.state.memory, rules: {} })
    assert.equal(f.supervisor.live, true); assert.deepEqual(exits, []); assert.deepEqual(failures, [])
    assert.equal(journal.state.managementReason, null)
  } finally { await f.supervisor.stop(); await runtime.close() }
})

test('every operation the child may call passes the frame check at its full arity, and one argument more does not', async () => {
  const ipc: any = await import('../src/child-ipc.js'), { LEAD_RPC_ARGS, LEAD_RPC_OPERATIONS, parseLeadIpc } = ipc
  assert.deepEqual(Object.keys(LEAD_RPC_ARGS).sort(), [...LEAD_RPC_OPERATIONS].sort())
  for (const operation of LEAD_RPC_OPERATIONS as string[]) {
    const [, most] = LEAD_RPC_ARGS[operation] as [number, number]
    assert.doesNotThrow(() => parseLeadIpc({ version: 1, type: 'rpc', id: 1, operation, args: Array(most).fill(null) }), operation)
    assert.throws(() => parseLeadIpc({ version: 1, type: 'rpc', id: 1, operation, args: Array(most + 1).fill(null) }), /lead-ipc-invalid/, operation)
  }
})

test('the child reads the desk\'s memory status through the host: the text, or null when the host has none or answers with something else', async () => {
  for (const [answer, expected] of [['<desk-memory-status>\n- kept as tag m2\n</desk-memory-status>', '<desk-memory-status>\n- kept as tag m2\n</desk-memory-status>'], [null, null], [undefined, null], [42, null]] as const) {
    let replied!: (message: any) => void
    const reply = new Promise<any>(resolve => { replied = resolve })
    let asked = 0
    const child = fake((value, child) => {
      if (value.type === 'initialize') child.stdout.write(frame({ version: 1, type: 'ready' }))
      if (value.type === 'request') { asked = value.id; child.stdout.write(frame({ version: 1, type: 'rpc', id: 1, operation: 'readMemoryStatus', args: [] })) }
      if (value.type === 'reply') { replied(value); child.stdout.write(frame({ version: 1, type: 'response', id: asked, result: { status: 'completed' } })) }
      if (value.type === 'shutdown') child.kill()
    })
    const f = await fixture({ spawn: () => child, ...(answer === undefined ? {} : { readMemoryStatus: async () => answer }) })
    void f.supervisor.send(request).catch(() => {})
    const message = await reply
    assert.equal(message.ok, true)
    assert.equal(message.value, expected, String(answer))
    await f.supervisor.stop()
  }
})

test('a memory status the host cannot read answers null and leaves the child running: the wake goes on without the block', async () => {
  let replied!: (message: any) => void
  const reply = new Promise<any>(resolve => { replied = resolve })
  let asked = 0
  let killed = false
  const warnings: string[] = []
  const failures: unknown[] = []
  const child = fake((value, child) => {
    if (value.type === 'initialize') child.stdout.write(frame({ version: 1, type: 'ready' }))
    if (value.type === 'request') { asked = value.id; child.stdout.write(frame({ version: 1, type: 'rpc', id: 1, operation: 'readMemoryStatus', args: [] })) }
    if (value.type === 'reply') { replied(value); child.stdout.write(frame({ version: 1, type: 'response', id: asked, result: { status: 'completed' } })) }
    if (value.type === 'shutdown') { killed = true; child.kill() }
  })
  const f = await fixture({ spawn: () => child, readMemoryStatus: async () => { throw new Error('memory store unreadable') },
    onWarning: (code: string) => { warnings.push(code) }, onFailure: (failure: unknown) => { failures.push(failure) } })
  const sent = f.supervisor.send(request)
  const message = await reply
  assert.equal(message.ok, true)
  assert.equal(message.value, null)
  assert.equal((await sent as any).status, 'completed')
  assert.equal(killed, false)
  assert.deepEqual(failures, [])
  assert.deepEqual(warnings, ['lead-memory-status-unavailable'])
  await f.supervisor.stop()
})

test('a child stopped for a broken frame, and a failure it caught, both reach the host by stage and code alone', async () => {
  const failures: any[] = []
  const child = fake((value, child) => {
    if (value.type === 'initialize') child.stdout.write(frame({ version: 1, type: 'ready' }))
    else if (value.type === 'request') {
      child.stdout.write(frame({ version: 1, type: 'failure', stage: 'appendReply', code: 'lead-journal-busy' }))
      child.stdout.write(frame({ version: 1, type: 'rpc', id: 1, operation: 'recordWake', args: [{ text: 'Keep this private.' }, 2] }))
    }
  })
  const f = await fixture({ spawn: () => child, onFailure: (failure: unknown) => { failures.push(failure) } })
  await assert.rejects(f.supervisor.send(request), /lead-child-protocol-invalid/)
  assert.deepEqual(failures, [{ stage: 'child appendReply', code: 'lead-journal-busy', stopped: false }, { stage: 'frame rpc recordWake', code: 'lead-ipc-invalid', stopped: true }])
  assert.ok(!JSON.stringify(failures).includes('private'))
  await f.supervisor.stop()
})

test('a failure report is a diagnostic: malformed ones are dropped, repeats are logged once and a run is capped, and the child keeps working', async () => {
  const failures: any[] = []
  const { LEAD_CHILD_FAILURES_PER_RUN } = await module()
  const child = fake((value, child) => {
    if (value.type === 'initialize') child.stdout.write(frame({ version: 1, type: 'ready' }))
    else if (value.type === 'request') {
      const report = (stage: unknown, code: unknown) => child.stdout.write(frame({ version: 1, type: 'failure', stage, code }))
      // Prose, a path, an unknown stage and a code past the length a child can produce: none is fatal, each is dropped.
      report('appendReply', 'could not open /demo/desk/lead for Jane Doe')
      report('read the person\'s notes', 'lead-journal-busy')
      report('appendReply', `lead-${'x'.repeat(61)}`)
      report('appendReply', 42)
      // A loop failing every tick says it once.
      for (let tick = 0; tick < 5; tick++) report('activity', 'lead-child-operation-failed')
      for (let n = 0; n < LEAD_CHILD_FAILURES_PER_RUN + 5; n++) report('messages', `lead-step-${n}`)
      child.stdout.write(frame({ version: 1, type: 'response', id: value.id, result: { status: 'completed' } }))
    }
  })
  const f = await fixture({ spawn: () => child, onFailure: (failure: unknown) => { failures.push(failure) } })
  assert.equal((await f.supervisor.send(request)).status, 'completed')
  assert.equal(f.supervisor.live, true, 'no diagnostic stops the child')
  assert.deepEqual(failures.slice(0, 2), [{ stage: 'child', code: 'lead-failure-invalid', stopped: false }, { stage: 'child activity', code: 'lead-child-operation-failed', stopped: false }])
  assert.equal(failures.length, LEAD_CHILD_FAILURES_PER_RUN + 1)
  assert.deepEqual(failures.at(-1), { stage: 'child', code: 'lead-failures-suppressed', stopped: false })
  assert.ok(!JSON.stringify(failures).match(/Jane|demo|notes/))
  await f.supervisor.stop()
})

test('a logged code is only ever a name the host accepts back', async () => {
  const { leadFailureCode, leadFailureCodeValid } = await import('../src/child-ipc.js')
  assert.equal(leadFailureCode(new Error('could not open /demo/desk/lead')), 'Error')
  assert.equal(leadFailureCode(Object.assign(new Error('read /demo/desk'), { code: 'ENOENT' })), 'ENOENT')
  assert.equal(leadFailureCode(Object.assign(new Error('x'), { wireCode: 'lead-card-stale' })), 'lead-card-stale')
  assert.equal(leadFailureCode(new Error(`lead-${'x'.repeat(80)}`)), 'Error', 'a lead code too long for the host is never sent')
  for (const failure of [new Error(`lead-${'x'.repeat(60)}`), new TypeError('x'), { wireCode: 'lead-a' }, 'text', null, { name: 'Has space' }, { code: 'econn' }])
    assert.ok(leadFailureCodeValid(leadFailureCode(failure)), String(leadFailureCode(failure)))
  for (const code of ['has space', 'lead-UPPER', '/demo/desk', '', 'x'.repeat(41)]) assert.equal(leadFailureCodeValid(code), false, code)
})

// #2085 came from a child call that drifted from the host's table. Every call the child can make is driven here and
// checked against the same table the host reads, at every argument shape the call can take.
test('every call the child makes to the host sends an argument count the table allows', async () => {
  const { leadChildRpcPorts } = await import('../src/' + 'child.js')
  const { LEAD_RPC_OPERATIONS, leadRpcArgsFit } = await import('../src/child-ipc.js')
  const sent: { operation: string; count: number }[] = []
  const rpc = async (operation: any, args: unknown[]) => { sent.push({ operation, count: args.length }); return operation === 'readContext' ? null : operation === 'compactContext' ? true : {} }
  const journal = await createLeadJournal({ read: async () => [], append: async () => {} })
  const ports = leadChildRpcPorts(rpc, () => journal.state)
  const ask = { question: 'Start the review?', options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }], recommended: 'yes' }
  const proactive = { finding: 'The build is red.', caveat: 'Nothing restarted.', ask: 'Look now?' }
  const refs = [{ kind: 'chat', id: 'chat-1' }]
  const port = ports.journal
  await port.execute({} as any); await port.updateBudget({} as any); await port.setManagementPhase('running'); await port.setManagementPhase('waiting-for-user', 'lead-request-failed')
  await port.invalidateResults(); await port.offerCard({} as any); await port.restoreResult('result-1', 1); await port.recoverUnsettledRequests()
  await port.recordWake({} as any); await port.memoryEpoch('lead-goal', 1, journal.state.memory)
  await port.appendReply('Done.'); await port.appendReply('Found.', proactive as any); await port.appendReply('Which?', undefined, ask as any)
  await port.appendReply('See the chat.', undefined, undefined, refs as any); await port.appendReply('See the chat. Which?', undefined, ask as any, refs as any)
  await ports.resolveTool({} as any); await ports.freezePlan({}); await ports.readEvidence('run-1')
  await ports.transport.send({ requestId: 'request-1', body: '{}' } as any); await ports.transport.send({ requestId: 'request-1', body: '{}', withheld: [{}] } as any)
  await ports.context.record({} as any); await ports.context.read(1); await ports.context.compact('due'); await ports.context.memoryStatus()
  await ports.context.mayWake()
  for (const call of sent) assert.ok(leadRpcArgsFit(call.operation as any, call.count), `${call.operation} sent ${call.count}`)
  assert.deepEqual([...new Set(sent.map(call => call.operation))].sort(), [...LEAD_RPC_OPERATIONS].sort(), 'every operation was driven')
  assert.ok(sent.some(call => call.operation === 'appendReply' && call.count === 4))
  assert.ok(sent.some(call => call.operation === 'provider-send' && call.count === 3))
})

test('actual child forwards the durable Messages request id with its reserved body', async () => {
  const { runLeadChild } = await import('../src/' + 'child.js')
  const { fixture: managementFixture, project } = await import('./fixtures/loop.js')
  const { message } = await import('./fixtures/fake-messages.js')
  const management = await managementFixture()
  const journal = await createLeadJournal({ read: async () => [], append: async () => {} })
  await journal.setPolicy({ version: 1, revision: 1, mode: 'manage', rules: [] })
  await journal.updateBudget({ version: 1, type: 'initialize', now: Date.now(), logicalGoalId: 'reserved-child',
    caps: { usdMicros: 100_000, rounds: 10 }, freshnessMs: 60_000 })
  const child: any = new EventEmitter()
  child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough()
  const runtime = runLeadChild({ input: child.stdin, output: child.stdout, connectDesk: async () => ({ ...management.options.desk,
    close: () => { void management.options.desk.events()[Symbol.asyncIterator]().return() } }), onExit: () => child.emit('exit', 0, null) })
  child.kill = () => { void runtime.close().then(() => child.emit('exit', 0, null)); return true }
  let calls = 0
  const f = await fixture({ journal, spawn: () => child, bootstrap: async () => ({ key: secret, descriptor, project,
    model: 'fixture-model', prices: management.options.messages.prices }), resolveTool: management.options.resolveTool,
    providerSend: async (requestId: string, body: string) => {
      calls++
      const reservation = journal.state.budget?.requests.find(item => item.reservation.requestId === requestId)
      assert.ok(reservation, 'the forwarded request id must already be durable')
      assert.equal(reservation.uncertain, false)
      assert.equal(Buffer.byteLength(body) + 1024, reservation.reservation.inputTokens)
      assert.equal(JSON.parse(body).max_tokens, reservation.reservation.maxOutputTokens)
      assert.equal(body.includes(secret), false)
      return message()
    } })
  try {
    assert.equal((await f.supervisor.send(request)).status, 'completed')
    assert.equal(calls, 1)
  } finally { await f.supervisor.stop(); await runtime.close() }
})

test('host budget admission refusal kills a live dispatch before journaling and leaves its attempt uncertain', async () => {
  const admitted: unknown[] = []
  const f = await dispatchFixture({ admitBudgetEvent: (event: unknown) => { admitted.push(event); throw new Error('synthetic host refusal') } })
  const sent = f.supervisor.send(request).catch(() => {})
  try {
    await f.dispatch
    const event = { version: 1, type: 'reserve', now: 100, requestId: 'refused', inputTokens: 1, maxOutputTokens: 1,
      inputUsdMicrosPerMillion: 0, outputUsdMicrosPerMillion: 0, cacheReadUsdMicrosPerMillion: 0, cacheWriteUsdMicrosPerMillion: 0 }
    f.child.stdout.write(frame({ version: 1, type: 'rpc', id: 2, operation: 'updateBudget', args: [event] }))
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.deepEqual(admitted, [event], 'host must verify the parsed event')
    assert.equal(f.supervisor.live, false)
    assert.equal(f.journal.state.budget?.requests.some(item => item.reservation.requestId === 'refused'), false)
    assert.equal(f.journal.state.attempts.get('child-attempt')?.outcome, 'uncertain')
  } finally { await f.supervisor.stop(); await sent }
})

test('child RPC and window-shaped click frames cannot invoke human decisions', async () => {
  const { parseLeadIpc } = await import('../src/child-ipc.js')
  for (const operation of ['saveWorkerApproval', 'revokeWorkerApproval', 'useWorkerApproval', 'lead/approval/revoke', 'lead/action/perform', 'decideCard', 'resume', 'setPolicy', 'appendMessage', 'lead/card/decide'])
    assert.throws(() => parseLeadIpc({ version: 1, type: 'rpc', id: 1, operation, args: [] }), /lead-ipc-invalid/)
  assert.throws(() => parseLeadIpc({ version: 1, type: 'lead/card/decide', params: {} }), /lead-ipc-invalid/)
})

test('a framed child click terminates its synthetic pid without invoking a journal decision', async () => {
  for (const payload of [
    { version: 1, type: 'rpc', id: 1, operation: 'saveWorkerApproval', args: [] },
    { version: 1, type: 'rpc', id: 1, operation: 'revokeWorkerApproval', args: [] },
    { version: 1, type: 'lead/action/perform', params: { choice: 'yes-goal' } },
    { version: 1, type: 'lead/approval/revoke', params: { id: 'rule' } },
    { version: 1, type: 'rpc', id: 1, operation: 'decideCard', args: [] },
    { version: 1, type: 'lead/card/decide', params: { choice: 'accept' } },
  ]) {
    const f = await fixture(); await f.supervisor.ensure()
    const before = f.journal.state
    f.child.stdout.write(frame(payload))
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(f.supervisor.live, false)
    assert.equal(f.counts().exits, 1)
    assert.deepEqual(f.journal.state, before)
    assert.equal(f.records.some(record => record.type === 'card-decision'), false)
  }
})


test('send deadline is 180 seconds above the 30-second transport total and kills uncertain attempts', async t => {
  const moduleValue: any = await module()
  assert.equal(moduleValue.LEAD_SEND_DEADLINE_MS, 180000)
  const f = await dispatchFixture({ onExit: async (reason: string) => {
    assert.equal(reason, 'lead-send-deadline')
    await f.journal.setManagementPhase('waiting-for-user', 'lead-send-deadline')
  } })
  await f.supervisor.ensure()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const sent = f.supervisor.send(request)
  const rejected = assert.rejects(sent, /send-deadline/)
  await f.dispatch
  t.mock.timers.tick(180000)
  await rejected
  await f.supervisor.stop()
  assert.equal(f.journal.state.attempts.get('child-attempt')?.outcome, 'uncertain')
  assert.equal(f.supervisor.live, false)
  assert.equal(f.journal.state.phase, 'waiting-for-user')
})
for (const code of ['lead-card-too-large', 'lead-card-stale']) test(`card admission ${code} is an RPC refusal without killing the child or appending the card`, async () => {
  const { contract } = await import('./fixtures/loop.js')
  let reply!: (value: any) => void
  const replied = new Promise<any>(resolve => { reply = resolve })
  const child = fake((message, child) => {
    if (message.type === 'initialize') child.stdout.write(frame({ version: 1, type: 'ready' }))
    if (message.type === 'request') child.stdout.write(frame({ version: 1, type: 'rpc', id: 1, operation: 'offerCard', args: [{ version: 1, id: 'large', revision: 1, type: 'plan', contractDigest: contract.digest, contract }] }))
    if (message.type === 'reply') reply(message)
    if (message.type === 'shutdown') child.kill()
  })
  const f = await fixture({ spawn: () => child, admitCardOffer: () => { throw Object.assign(new Error(code), { wireCode: code }) } })
  const sent = f.supervisor.send(request).catch((error: unknown) => { reply({ error: String(error) }) })
  try {
    const response = await replied
    assert.equal(response.ok, false); assert.equal(response.value, code)
    assert.equal(f.supervisor.live, true); assert.equal(f.journal.state.cards.length, 0)
  } finally { await f.supervisor.stop(); await sent }
})

test('a plan whose seats cannot hold comes back to the child as its code, and the Lead stays live', async () => {
  const { contract } = await import('./fixtures/loop.js')
  let reply!: (value: any) => void
  const replied = new Promise<any>(resolve => { reply = resolve })
  const child = fake((message, child) => {
    if (message.type === 'initialize') child.stdout.write(frame({ version: 1, type: 'ready' }))
    if (message.type === 'request') child.stdout.write(frame({ version: 1, type: 'rpc', id: 1, operation: 'freezePlan', args: [contract] }))
    if (message.type === 'reply') reply(message)
    if (message.type === 'shutdown') child.kill()
  })
  const f = await fixture({ spawn: () => child, freezePlan: async () => { throw Object.assign(new Error('lead-plan-unseatable'), { wireCode: 'lead-plan-unseatable' }) } })
  const sent = f.supervisor.send(request).catch(() => {})
  try {
    const response = await replied
    assert.equal(response.ok, false); assert.equal(response.value, 'lead-plan-unseatable')
    assert.equal(f.supervisor.live, true)
  } finally { await f.supervisor.stop(); await sent }
})


test('a chat handle nobody holds is an RPC refusal by name, never a broken child; a handle sent to execute is', async () => {
  for (const operation of ['resolveTool', 'execute'] as const) {
    let reply!: (value: any) => void
    const replied = new Promise<any>(resolve => { reply = resolve })
    const call = { method: 'lead/chat/read', params: { id: 'demo-opus' } }
    const child = fake((message, child) => {
      if (message.type === 'initialize') child.stdout.write(frame({ version: 1, type: 'ready' }))
      if (message.type === 'request') child.stdout.write(frame({ version: 1, type: 'rpc', id: 1, operation,
        args: operation === 'resolveTool' ? [call] : [{ id: 'attempt-1', request: { ...call, project: null, runId: null, start: null }, context: {} }] }))
      if (message.type === 'reply') reply(message)
      if (message.type === 'shutdown') child.kill()
    })
    const f = await fixture({ spawn: () => child, resolveTool: async () => {
      if (operation === 'resolveTool') throw Object.assign(new Error('lead-chat-unknown'), { wireCode: 'lead-chat-unknown' })
      // Execution only ever sees an id: a call the host had to resolve again means the child skipped resolution.
      return { project: null, runId: null, start: null, context: {}, call: { method: 'lead/chat/read', params: { id: 'claude:a' } } }
    } })
    const sent = f.supervisor.send(request).catch(() => {})
    try {
      if (operation === 'resolveTool') {
        const response = await replied
        assert.equal(response.ok, false); assert.equal(response.value, 'lead-chat-unknown')
        assert.equal(f.supervisor.live, true)
      } else {
        await sent
        assert.equal(f.supervisor.live, false, 'a handle reaching execution is a protocol failure')
      }
    } finally { await f.supervisor.stop(); await sent }
  }
})

test('a project the desk does not take a call to is an RPC refusal by name at both steps; any other failure still ends the child', async () => {
  for (const operation of ['resolveTool', 'execute'] as const) for (const code of ['lead-project-gone', 'lead-project-rules', 'lead-own-rules', 'ENOENT', null]) {
    let reply!: (value: any) => void
    const replied = new Promise<any>(resolve => { reply = resolve })
    const call = { method: 'lead/chat/list', params: { project: 'web' } }
    const child = fake((message, child) => {
      if (message.type === 'initialize') child.stdout.write(frame({ version: 1, type: 'ready' }))
      if (message.type === 'request') child.stdout.write(frame({ version: 1, type: 'rpc', id: 1, operation,
        args: operation === 'resolveTool' ? [call] : [{ id: 'attempt-1', request: { ...call, project: null, runId: null, start: null }, context: {} }] }))
      if (message.type === 'reply') reply(message)
      if (message.type === 'shutdown') child.kill()
    })
    const f = await fixture({ spawn: () => child, resolveTool: async () => { throw Object.assign(new Error('synthetic'), code === null ? {} : { wireCode: code }) } })
    const sent = f.supervisor.send(request).catch(() => {})
    try {
      if (code?.startsWith('lead-')) {
        const response = await replied
        assert.equal(response.ok, false); assert.equal(response.value, code, operation)
        assert.equal(f.supervisor.live, true); assert.equal(f.journal.state.attempts.size, 0, 'nothing was admitted')
      } else { await sent; assert.equal(f.supervisor.live, false, `${operation} ${code}`) }
    } finally { await f.supervisor.stop(); await sent }
  }
})

const crew = { implement: [{ runtime: 'acme-writer', model: 'acme/writer-1' }], review: [{ runtime: 'acme-reviewer', model: 'acme/reviewer-1', effort: 'high' }] }
/** The real child, wired in-process to a supervisor over framed streams, with the provider answered by the host seam. */
const childRig = async (bootstrapExtra: Record<string, unknown>, providerSend: (requestId: string, body: string) => Promise<unknown>, extra: Record<string, unknown> = {}) => {
  const { runLeadChild } = await import('../src/' + 'child.js')
  const { fixture: managementFixture, project } = await import('./fixtures/loop.js')
  const management = await managementFixture()
  const journal = await createLeadJournal({ read: async () => [], append: async () => {} })
  await journal.setPolicy({ version: 1, revision: 1, mode: 'manage', rules: [] })
  await journal.updateBudget({ version: 1, type: 'initialize', now: Date.now(), logicalGoalId: 'child-rig', caps: { usdMicros: 100_000, rounds: 10 }, freshnessMs: 60_000 })
  const child: any = new EventEmitter()
  child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.pid = 4242
  const runtime = runLeadChild({ input: child.stdin, output: child.stdout, connectDesk: async () => ({ ...management.options.desk,
    close: () => { void management.options.desk.events()[Symbol.asyncIterator]().return() } }), onExit: (code: number) => child.emit('exit', code, null) })
  child.kill = () => { void runtime.close().then(() => child.emit('exit', 0, null)); return true }
  const f = await fixture({ journal, spawn: () => child, bootstrap: async () => ({ key: secret, descriptor, project, model: 'fixture-model',
    prices: management.options.messages.prices, ...bootstrapExtra }), resolveTool: management.options.resolveTool, providerSend, ...extra })
  return { ...f, child, journal, project, management, runtime, async finish() { await f.supervisor.stop(); await runtime.close() } }
}

test('the actual child names the host project root and seats to the model', async () => {
  const { message } = await import('./fixtures/fake-messages.js')
  let body = ''
  const f = await childRig({ seats: crew }, async (_requestId, sent) => { body = sent; return message() })
  try {
    assert.equal((await f.supervisor.send(request)).status, 'completed')
    const system: string = JSON.parse(body).system[0].text
    assert.ok(system.split('\n').includes(`Project root: ${f.project.path} (project id ${f.project.id}).`))
    const offered = system.split('\n').find(line => line.startsWith('Seats a plan may name'))!
    for (const seat of [...crew.implement, ...crew.review]) assert.ok(offered.includes(JSON.stringify(seat)))
  } finally { await f.finish() }
})

for (const [name, seats] of [
  ['an empty role', { implement: [], review: crew.review }],
  ['no seat at all', { implement: [], review: [] }],
  ['a missing role', { implement: crew.implement }],
  ['an unknown role', { ...crew, publish: crew.review }],
  ['a seat that is not an object', { implement: ['acme-writer'], review: crew.review }],
  ['a seat with an unknown field', { implement: [{ runtime: 'acme-writer', secret: 'x' }], review: crew.review }],
  ['a seat without a runtime', { implement: [{ model: 'acme/writer-1' }], review: crew.review }],
  ['a seat with a control character', { implement: [{ runtime: 'acme\nwriter' }], review: crew.review }],
  ['too many seats', { implement: Array.from({ length: 9 }, (_, index) => ({ runtime: `acme-${index}` })), review: crew.review }],
  ['a list that is not a list', { implement: crew.implement[0], review: crew.review }],
] as const) test(`the actual child refuses a bootstrap with ${name} in the seat list, before any model request`, async () => {
  let calls = 0
  const f = await childRig({ seats }, async () => { calls++; throw new Error('unreachable') })
  try {
    await assert.rejects(f.supervisor.send(request))
    assert.equal(calls, 0)
    assert.equal(f.supervisor.live, false)
  } finally { await f.finish() }
})

/** A scripted child that asks the host to write one model reply down, then answers its request. */
const replyRig = async (args: unknown[], extra: Record<string, unknown> = {}) => {
  let answered!: (value: any) => void
  const replied = new Promise<any>(resolve => { answered = resolve })
  let requestId = 0
  const child = fake((message, child) => {
    if (message.type === 'initialize') child.stdout.write(frame({ version: 1, type: 'ready' }))
    if (message.type === 'request') { requestId = message.id; child.stdout.write(frame({ version: 1, type: 'rpc', id: 1, operation: 'appendReply', args })) }
    if (message.type === 'reply') { answered(message); child.stdout.write(frame({ version: 1, type: 'response', id: requestId, result: { status: 'completed' } })) }
    if (message.type === 'shutdown') child.kill()
  })
  const f = await fixture({ spawn: () => child, ...extra })
  return { ...f, replied, assistant: () => f.journal.state.messages.filter(one => one.role === 'assistant').map(one => one.text) }
}

test('the host writes a model reply the child asks for, as the assistant message it is', async () => {
  const asked: string[] = []
  const f = await replyRig(['The first worker has started.'], { admitReply: async (text: string) => { asked.push(text) } })
  try {
    assert.equal((await f.supervisor.send(request)).status, 'completed')
    assert.equal((await f.replied).ok, true)
    assert.deepEqual(f.assistant(), ['The first worker has started.'])
    assert.deepEqual(asked, ['The first worker has started.'], 'the host admitted the exact text before it was written')
    assert.equal(f.supervisor.live, true)
  } finally { await f.supervisor.stop() }
})

test('a reply still carrying protocol JSON is written as its prose, with a warning that names no content', async () => {
  const warnings: string[] = [], asked: string[] = []
  const raw = 'Which one?\n\n{"version":1,"type":"lead-output","text":"Pick","ask":{"question":"secret-ish words","options":[{"id":"a","label":"A"}],"recommended":"zz"}}'
  const f = await replyRig([raw], { admitReply: async (text: string) => { asked.push(text) }, onWarning: (code: string) => { warnings.push(code) } })
  try {
    await f.supervisor.send(request)
    assert.equal((await f.replied).ok, true)
    assert.deepEqual(f.assistant(), ['Which one?'])
    assert.deepEqual(asked, ['Which one?'])
    assert.deepEqual(warnings, ['lead-reply-envelope-dropped'])
  } finally { await f.supervisor.stop() }
})

test('a reply at the largest size a model text can have is written, and one more character is a broken child', async () => {
  const largest = 'a'.repeat(16_384)
  const fits = await replyRig([largest])
  try {
    await fits.supervisor.send(request)
    assert.deepEqual(fits.assistant(), [largest])
  } finally { await fits.supervisor.stop() }
  const over = await replyRig([largest + 'a'])
  try {
    await assert.rejects(over.supervisor.send(request), /protocol/)
    assert.equal(over.supervisor.live, false)
    assert.deepEqual(over.assistant(), [])
  } finally { await over.supervisor.stop() }
})

for (const [name, args] of [
  ['no text', []],
  ['an empty text', ['']],
  ['empty text with no ask', ['', null]],
  ['a text that is not a string', [{ text: 'x' }]],
  ['two arguments', ['one', 'two']],
] as const) test(`a reply request with ${name} breaks the child protocol and writes nothing`, async () => {
  const f = await replyRig([...args])
  try {
    await assert.rejects(f.supervisor.send(request), /protocol/)
    assert.equal(f.supervisor.live, false)
    assert.deepEqual(f.assistant(), [])
  } finally { await f.supervisor.stop() }
})

test('a reply the host refuses is an RPC refusal that neither kills the child nor writes the text', async () => {
  let asked = 0
  const f = await replyRig([`The key is ${secret}.`], { admitReply: async () => { asked++; throw new Error('lead-secret-refused') } })
  try {
    assert.equal((await f.supervisor.send(request)).status, 'completed')
    const response = await f.replied
    assert.equal(response.ok, false); assert.equal(response.value, 'lead-reply-refused')
    assert.equal(asked, 1)
    assert.equal(f.supervisor.live, true)
    assert.deepEqual(f.assistant(), [])
    assert.equal(JSON.stringify(f.records).includes(secret), false)
  } finally { await f.supervisor.stop() }
})

test('a reply the journal could not hold is refused the same way, before the host is asked about it', async () => {
  let asked = 0
  const f = await replyRig(['A reply with a \u0000 control character.'], { admitReply: async () => { asked++ } })
  try {
    await f.supervisor.send(request)
    const response = await f.replied
    assert.equal(response.ok, false); assert.equal(response.value, 'lead-reply-refused')
    assert.equal(asked, 0)
    assert.equal(f.supervisor.live, true)
    assert.deepEqual(f.assistant(), [])
  } finally { await f.supervisor.stop() }
})

test('a reply that arrives after the goal ended is accepted and dropped', async () => {
  let asked = 0
  const f = await replyRig(['Too late to say.'], { admitReply: async () => { asked++ } })
  try {
    await f.journal.stop()
    await f.supervisor.send(request)
    assert.equal((await f.replied).ok, true)
    assert.equal(asked, 0)
    assert.deepEqual(f.assistant(), [])
    assert.equal(f.supervisor.live, true)
  } finally { await f.supervisor.stop() }
})

test('a Stop that lands while a reply is being scanned ends the goal quietly and does not break the child', async () => {
  let journal: { stop(): Promise<unknown> } | null = null
  const f = await replyRig(['Said just as the person stopped.'], { admitReply: async () => { await journal!.stop() } })
  journal = f.journal
  try {
    assert.equal((await f.supervisor.send(request)).status, 'completed')
    assert.equal((await f.replied).ok, true)
    assert.deepEqual(f.assistant(), [])
    assert.equal(f.supervisor.live, true, 'a cancellation is not a protocol failure, so no cleanup runs as one')
  } finally { await f.supervisor.stop() }
})

test('the actual child writes the model reply into the host journal before it answers, and the answer does not repeat it', async () => {
  const { message } = await import('./fixtures/fake-messages.js')
  const f = await childRig({}, async () => message([{ type: 'text', text: 'Which part of the repair matters most?' }]))
  try {
    const result = await f.supervisor.send(request)
    assert.equal(result.status, 'completed')
    assert.equal(result.text, undefined)
    assert.deepEqual(f.journal.state.messages.map(one => [one.role, one.text]), [['assistant', 'Which part of the repair matters most?']])
  } finally { await f.finish() }
})

test('the actual child leaves a reply the host refuses in its answer, and waits for the person', async () => {
  const { message } = await import('./fixtures/fake-messages.js')
  const f = await childRig({}, async () => message([{ type: 'text', text: 'Here is a reply the desk will not show.' }]), { admitReply: async () => { throw new Error('lead-secret-refused') } })
  try {
    const result = await f.supervisor.send(request)
    assert.equal(result.text, 'Here is a reply the desk will not show.')
    assert.deepEqual(f.journal.state.messages, [])
    assert.equal(f.journal.state.phase, 'waiting-for-user')
    assert.equal(f.journal.state.managementReason, 'lead-request-failed')
    assert.equal(f.supervisor.live, true)
  } finally { await f.finish() }
})

test('the child runs as Node inside the desktop app, and nothing else crosses', () => {
  const source = { LANG: 'en_US.UTF-8', NODE_OPTIONS: '--inspect', PATH: '/usr/bin', LEAD_TEST_SECRET: secret }
  assert.deepEqual(leadChildEnv(source, true), { LANG: 'en_US.UTF-8', ELECTRON_RUN_AS_NODE: '1' })
  assert.deepEqual(leadChildEnv(source, false), { LANG: 'en_US.UTF-8' })
})

/** A scripted stand-in for a Node binary: `body` is the shell it runs instead. */
const fakeRuntime = async (t: { after(fn: () => Promise<void>): void }, body: string, version = process.versions.node): Promise<LeadRuntime> => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-lead-runtime-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const binary = join(dir, 'node')
  await writeFile(binary, `#!/bin/sh\n${body}\n`); await chmod(binary, 0o755)
  return { binary, version, electron: false, label: 'the test runtime' }
}
const shellQuote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`

test('the probe passes the Node this suite runs on: its permission model refuses a loopback connect', async () => {
  assert.deepEqual(await probeLeadRuntime(hostLeadRuntime()), { supported: true })
})

test('the probe reports a runtime that ignores --permission as unsupported, saying the network was not blocked', async t => {
  // Drops every flag, then runs the probe entry on this Node with no permission model at all.
  const runtime = await fakeRuntime(t, `while [ $# -gt 0 ]; do case "$1" in --*) shift;; *) break;; esac; done\nexec ${shellQuote(process.execPath)} "$@"`)
  assert.deepEqual(await probeLeadRuntime(runtime), { supported: false, reason: 'network not blocked by the permission model (loopback connect succeeded)' })
})

test('the probe reports a runtime that rejects the Lead flags as unsupported', async t => {
  const runtime = await fakeRuntime(t, `echo "node: bad option: --no-allow-net" >&2\nexit 9`)
  assert.deepEqual(await probeLeadRuntime(runtime), { supported: false, reason: 'rejected the Lead flags (exit 9)' })
})

test('the probe reports a runtime that crashes before answering as unsupported', async t => {
  const runtime = await fakeRuntime(t, 'kill -SEGV $$')
  assert.deepEqual(await probeLeadRuntime(runtime), { supported: false, reason: 'exited on SIGSEGV before the probe ran' })
})

test('the probe reports a runtime that never answers as unsupported once its deadline passes', async t => {
  const runtime = await fakeRuntime(t, 'exec /bin/sleep 30')
  const started = Date.now()
  assert.deepEqual(await probeLeadRuntime(runtime, { timeoutMs: 300 }), { supported: false, reason: 'the probe gave no answer within 0.3s' })
  assert.ok(Date.now() - started < 5000, 'the deadline, not the stand-in, ends the probe')
})

test('the probe reports a missing binary, and a binary that is not the version it claims, as unsupported', async t => {
  assert.deepEqual(await probeLeadRuntime({ binary: join(tmpdir(), 'hd-lead-no-such-node'), version: '26.0.0', electron: false, label: 'missing' }),
    { supported: false, reason: 'could not start (ENOENT)' })
  const runtime = await fakeRuntime(t, `exec ${shellQuote(process.execPath)} "$@"`, '99.0.0')
  assert.deepEqual(await probeLeadRuntime(runtime), { supported: false, reason: `reported ${process.version}, expected v99.0.0` })
})

test('a probe runs once per binary and version, shared by concurrent callers', async t => {
  const runtime = await fakeRuntime(t, `echo probed >> "$0.count"\nexit 9`)
  const [first, second] = await Promise.all([cachedLeadRuntimeProbe(runtime), cachedLeadRuntimeProbe(runtime)])
  assert.deepEqual(first, second)
  assert.deepEqual(await cachedLeadRuntimeProbe(runtime), first)
  const { readFile } = await import('node:fs/promises')
  assert.equal((await readFile(`${runtime.binary}.count`, 'utf8')).trim().split('\n').length, 1)
  await cachedLeadRuntimeProbe({ ...runtime, version: '99.0.0' })
  assert.equal((await readFile(`${runtime.binary}.count`, 'utf8')).trim().split('\n').length, 2, 'another version is another probe')
})

test('the first runtime that passes is chosen, in order; when none does, every reason is kept', async () => {
  const own: LeadRuntime = { binary: '/demo/electron', version: '24.19.0', electron: true, label: "this app's runtime" }
  const bundled: LeadRuntime = { binary: '/demo/lead-node/bin/node', version: '26.12.1', electron: false, label: 'the bundled runtime' }
  const asked: string[] = []
  const passes = (binary: string) => async (runtime: LeadRuntime) => { asked.push(runtime.binary); return runtime.binary === binary ? { supported: true } as const : { supported: false, reason: 'rejected the Lead flags (exit 9)' } as const }
  assert.deepEqual(await chooseLeadRuntime([own, bundled], passes(own.binary)), { runtime: own })
  assert.deepEqual(asked, [own.binary], 'a passing runtime of its own means the bundled one is never probed')
  asked.length = 0
  assert.deepEqual(await chooseLeadRuntime([own, bundled], passes(bundled.binary)), { runtime: bundled })
  assert.deepEqual(asked, [own.binary, bundled.binary])
  assert.deepEqual(await chooseLeadRuntime([own, bundled], passes('/demo/none')), { runtime: null,
    reason: "this app's runtime (Node 24.19.0) rejected the Lead flags (exit 9); the bundled runtime (Node 26.12.1) rejected the Lead flags (exit 9)" })
})

test('the desk socket crosses the IPC channel once, when asked; anything else on the channel ends the child', async t => {
  const directory = await mkdtemp('/tmp/hd-lead-hand-'), socketPath = `${directory}/desk.sock`
  t.after(() => rm(directory, { recursive: true, force: true }))
  const { createServer: createNetServer, connect: connectNet } = await import('node:net')
  const server = createNetServer(peer => peer.on('error', () => {}))
  await new Promise<void>(resolve => server.listen(socketPath, resolve))
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())))
  for (const first of [{ type: 'desk' }, { type: 'something-else' }]) {
    const socket = connectNet(socketPath); await new Promise(resolve => socket.once('connect', resolve))
    const child = fake(), sent: any[] = [], kills: unknown[] = []
    child.connected = true; child.disconnect = () => { child.connected = false }
    child.send = (message: unknown, handle: unknown, _options: unknown, callback: () => void) => { sent.push([message, handle]); queueMicrotask(callback); return true }
    const kill = child.kill; child.kill = (signal?: unknown) => { kills.push(signal); return kill() }
    const f = await fixture({ connectDesk: async () => socket, spawn: (_binary: string, _args: string[], options: any) => { assert.deepEqual(options.stdio, ['pipe', 'pipe', 'pipe', 'ipc']); return child } })
    try {
      await f.supervisor.ensure()
      assert.equal(socket.destroyed, false, 'the host keeps the desk until the child asks')
      child.emit('message', first)
      await new Promise(resolve => setImmediate(resolve))
      if (first.type === 'desk') {
        assert.deepEqual(sent, [[{ type: 'desk' }, socket]])
        child.emit('message', { type: 'desk' })
        assert.equal(sent.length, 1, 'one handoff only')
        assert.deepEqual(kills, [])
      } else {
        assert.deepEqual(sent, [])
        assert.deepEqual(kills, ['SIGKILL'])
      }
      assert.equal(socket.destroyed, true, 'the host keeps no copy of the desk')
      assert.equal(child.connected, false, 'the channel closes after the handoff')
    } finally { await f.supervisor.stop(); socket.destroy() }
  }
})

test('the supervisor starts the child on the chosen runtime, with that runtime\'s environment', async () => {
  const own: LeadRuntime = { binary: '/demo/electron', version: '24.19.0', electron: true, label: "this app's runtime" }
  const bundled: LeadRuntime = { binary: '/demo/lead-node/bin/node', version: '26.12.1', electron: false, label: 'the bundled runtime' }
  const f = await fixture({ runtimes: [own, bundled], probeRuntime: async (runtime: LeadRuntime) => runtime === bundled ? { supported: true } : { supported: false, reason: 'rejected the Lead flags (exit 9)' } })
  try {
    await f.supervisor.ensure()
    const [binary, args, options] = f.args()
    assert.equal(binary, bundled.binary)
    assert.ok(args.includes('--permission') && args.includes('--no-allow-net'))
    assert.equal(options.env['ELECTRON_RUN_AS_NODE'], undefined, 'a plain Node needs no Electron switch')
  } finally { await f.supervisor.stop() }
})

test('private child activity is validated, distinct from presence and cleared when the child exits', async () => {
  const { parseLeadIpc } = await import('../src/child-ipc.js')
  assert.throws(() => parseLeadIpc({ version: 1, type: 'activity', busy: 'yes' }), /lead-ipc-invalid/)
  assert.throws(() => parseLeadIpc({ version: 1, type: 'activity', busy: true, presence: {} }), /lead-ipc-invalid/)
  assert.doesNotThrow(() => parseLeadIpc({ version: 1, type: 'activity', busy: true }))
  const activity: boolean[] = []
  const f = await fixture({ onActivity: (busy: boolean) => { activity.push(busy) } })
  await f.supervisor.ensure()
  f.child.stdout.write(frame({ version: 1, type: 'activity', busy: true }))
  f.child.stdout.write(frame({ version: 1, type: 'activity', busy: true }))
  assert.deepEqual(activity, [true])
  await f.supervisor.stop()
  assert.deepEqual(activity, [true, false])
})

test('the host admits and stores the child ordinary ask across appendReply IPC', async () => {
  const ask = { question: 'Choose a next step', options: [{ id: 'start', label: 'Start it' }, { id: 'later', label: 'Not now' }], recommended: 'start' }
  const admitted: string[] = []
  const f = await replyRig(['A decision.', null, ask], { admitReply: async (text: string) => { admitted.push(text) } })
  try {
    await f.supervisor.send(request)
    assert.equal((await f.replied).ok, true)
    assert.deepEqual(f.journal.state.messages.at(-1)?.ask, ask)
    assert.deepEqual(admitted, ['A decision.', JSON.stringify(ask)])
  } finally { await f.supervisor.stop() }
})

test('the work items a reply names cross appendReply IPC as refs, scanned like the words, with or without an ask', async () => {
  const refs = [{ kind: 'team', id: 'goal-7', title: 'Build a game' }, { kind: 'session', id: 'codex:thread-1' }]
  const admitted: string[] = []
  const f = await replyRig(['The Team is running.', null, null, refs], { admitReply: async (text: string) => { admitted.push(text) } })
  try {
    await f.supervisor.send(request)
    assert.equal((await f.replied).ok, true)
    assert.deepEqual(f.journal.state.messages.at(-1)?.refs, refs)
    assert.deepEqual(admitted, ['The Team is running.', JSON.stringify(refs)])
  } finally { await f.supervisor.stop() }
  // A ref beside a proactive report is not an ordinary reply's: the frame is refused.
  const bad = await replyRig(['A finding.', { finding: 'x', caveat: 'y', ask: 'z' }, null, refs])
  try {
    await bad.supervisor.send(request).catch(() => {})
    assert.deepEqual(bad.assistant(), [])
  } finally { await bad.supervisor.stop().catch(() => {}) }
})

test('an ask-only appendReply frame keeps the child alive and retains the decision in history', async () => {
  const ask = { question: 'Choose a next step', options: [{ id: 'start', label: 'Start it' }, { id: 'later', label: 'Not now' }], recommended: 'start' }
  const admitted: string[] = []
  const f = await replyRig(['', null, ask], { admitReply: async (text: string) => { admitted.push(text) } })
  try {
    assert.equal((await f.supervisor.send(request)).status, 'completed')
    assert.equal((await f.replied).ok, true)
    assert.equal(f.supervisor.live, true)
    const reply = f.journal.state.messages.at(-1)!
    assert.equal(reply.text, '')
    assert.deepEqual(reply.ask, ask)
    assert.deepEqual(admitted, ['', JSON.stringify(ask)])
    const { leadHistory } = await import('../src/messages.js')
    const history = leadHistory([{ role: 'user', text: 'Help me choose' }, reply, { role: 'user', text: 'Start it' }])
    assert.ok(history[1]!.content.every(block => 'text' in block && block.text.trim().length > 0))
    assert.match(JSON.stringify(history[1]), /Choose a next step/)
  } finally { await f.supervisor.stop() }
})


test('appendReply refuses an ask together with a proactive report without writing either', async () => {
  const ask = { question: 'Choose a next step', options: [{ id: 'start', label: 'Start it' }, { id: 'later', label: 'Not now' }], recommended: 'start' }
  const proactive = { finding: 'A check is missing.', caveat: 'No work has started.', ask: ask.question, options: ask.options, recommended: ask.recommended }
  const admitted: string[] = []
  const f = await replyRig(['A decision.', proactive, ask], { admitReply: async (text: string) => { admitted.push(text) } })
  try {
    assert.equal((await f.supervisor.send(request)).status, 'completed')
    const response = await f.replied
    assert.equal(response.ok, false)
    assert.equal(response.value, 'lead-reply-refused')
    assert.equal(f.supervisor.live, true)
    assert.deepEqual(f.assistant(), [])
    assert.deepEqual(admitted, [])
  } finally { await f.supervisor.stop() }
})

test('the host hears that the reply is being written when the child hands it over, before it is kept', async () => {
  const order: string[] = []
  const child = fake((message, child) => {
    if (message.type === 'initialize') child.stdout.write(frame({ version: 1, type: 'ready' }))
    if (message.type === 'request') child.stdout.write(frame({ version: 1, type: 'rpc', id: 1, operation: 'appendReply', args: ['The build is green.'] }))
    if (message.type === 'reply') { order.push('reply'); child.stdout.write(frame({ version: 1, type: 'response', id: 1, result: { status: 'completed' } })) }
    if (message.type === 'shutdown') child.kill()
  })
  const f = await fixture({ spawn: () => child, onReplying: () => order.push('replying'), admitReply: async () => { order.push('admitted') } })
  const sent = f.supervisor.send(request).catch(() => {})
  for (let waited = 0; !order.includes('reply') && waited < 5000; waited += 20) await new Promise(resolve => setTimeout(resolve, 20))
  assert.deepEqual(order, ['admitted', 'replying', 'reply'])
  await f.supervisor.stop(); await sent
})

test('a context record failure terminates the child before publishing its reply', async () => {
  const { message } = await import('./fixtures/fake-messages.js')
  let sends = 0, records = 0
  const f = await childRig({}, async () => { sends++; return message([{ type: 'text', text: 'Must not be published.' }]) },
    { recordContext: async () => { records++; throw new Error('synthetic uncertain write') } })
  let kills = 0
  const kill = f.child.kill
  f.child.kill = (...args: unknown[]) => { kills++; return kill(...args) }
  try {
    await assert.rejects(f.supervisor.send(request))
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(kills, 1)
    assert.equal(records, 1)
    assert.equal(sends, 1)
    assert.deepEqual(f.journal.state.messages, [])
  } finally { await f.finish() }
})
