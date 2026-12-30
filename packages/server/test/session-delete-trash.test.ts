import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { AcpRuntime } from '@harnessdesk/adapter-acp'
import { itemId, sessionId, turnId, type Session } from '@harnessdesk/protocol'
import { Host } from '../src/host.js'
import { SessionIndex } from '../src/session-index.js'
import { StateStore } from '../src/state.js'
import { TranscriptStore } from '../src/transcripts.js'
import { silent, until } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

type Bridge = 'claude-acp' | 'cursor-acp'
type Fault = 'EXDEV' | 'EACCES' | 'sidecar' | 'rollback' | 'discovery' | 'absent' | 'fresh home' | 'vanished' | 'destination' | 'configured store' | 'private store' | 'missing metadata' | 'offline root' | 'offline bucket' | 'offline ancestor' | 'offline private link' | 'offline direct home' | 'earlier store' | 'unreadable sibling' | 'aliased bucket' | 'duplicate store' | 'slow writer' | 'fork writer' | 'stuck worker' | 'empty private store' | 'interrupted move'

const id = sessionId('19370365-37ce-46f0-be41-c15d3ef99105')
const answer = 'The retained answer'

const rig = async (t: TestContext, bridge: Bridge, fault: Fault) => {
  const root = tempDir('hd-session-trash-')
  const home = join(root, 'home')
  const state = join(root, 'desk')
  const native = fault === 'fresh home' ? join(home, '.claude') : join(root, 'native')
  const bridgeState = join(root, 'bridge')
  const repo = join(root, 'repo')
  const cwd = join(root, 'worktree')
  const deny = join(root, 'deny-rename')
  mkdirSync(home)
  mkdirSync(state)
  mkdirSync(bridgeState)
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, env: { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' }, stdio: 'pipe' })
  git('init', '--template=', repo)
  git('-C', repo, '-c', 'user.name=Dev', '-c', 'user.email=dev@example.com', 'commit', '--allow-empty', '-m', 'Demo')
  git('-C', repo, 'worktree', 'add', '--detach', cwd)

  const isClaude = bridge === 'claude-acp'
  const configuredHome = ['configured store', 'offline direct home', 'absent'].includes(fault)
  const cursorConfig = configuredHome ? native : join(home, '.cursor')
  const cursorChatConfig = join(bridgeState, 'cli-config', id)
  const projects = isClaude ? join(native, 'projects') : join(['private store', 'earlier store', 'offline private link', 'empty private store'].includes(fault) ? cursorChatConfig : cursorConfig, 'chats')
  const bucket = join(projects, isClaude ? cwd.replace(/[^a-zA-Z0-9]/g, '-') : createHash('md5').update(cwd).digest('hex'))
  const sidecar = join(bucket, id)
  const path = isClaude ? join(bucket, `${id}.jsonl`) : sidecar
  const data = isClaude ? path : join(path, 'meta.json')
  const metadata = { schemaVersion: 1, hasConversation: true, cwd, title: 'Example conversation' }
  const controls = join(bridgeState, isClaude ? 'options.json' : 'sessions.json')
  const scratch = isClaude ? null : join(cursorChatConfig, 'keep.json')
  writeFileSync(controls, JSON.stringify(isClaude ? { [id]: { effort: 'high' } } : { sessions: [{ sessionId: id, cwd, preview: 'Example conversation', updatedAt: new Date().toISOString() }] }))
  if (scratch) {
    mkdirSync(join(scratch, '..'), { recursive: true })
    writeFileSync(scratch, '{}')
  }
  const blockedBucket = join(projects, '-0-unreadable')
  const writer = join(root, 'writer-pid')
  const releaseWriter = join(root, 'release-writer')
  const slow = ['slow writer', 'fork writer', 'stuck worker'].includes(fault)
  if (fault === 'absent') mkdirSync(native)
  if (fault === 'empty private store') mkdirSync(bucket, { recursive: true })
  if (fault === 'unreadable sibling') mkdirSync(blockedBucket, { recursive: true })
  if (fault === 'offline root' || fault === 'offline private link') {
    mkdirSync(join(projects, '..'), { recursive: true })
    symlinkSync(join(root, 'unmounted', 'store'), projects)
  } else if (fault === 'offline ancestor') {
    symlinkSync(join(root, 'unmounted', 'store'), isClaude ? native : cursorConfig)
  } else if (fault === 'offline bucket') {
    mkdirSync(projects, { recursive: true })
    symlinkSync(join(root, 'unmounted', 'work'), bucket)
  } else if (!['absent', 'fresh home', 'empty private store'].includes(fault)) {
    if (fault === 'earlier store') {
      const earlier = join(root, 'earlier')
      mkdirSync(earlier)
      symlinkSync(earlier, projects)
    }
    mkdirSync(sidecar, { recursive: true })
    if (fault !== 'missing metadata') writeFileSync(data, JSON.stringify(isClaude ? {
      type: 'user', message: { role: 'user', content: 'Example conversation' }, cwd, sessionId: id,
      uuid: '22222222-2222-4222-8222-222222222222', parentUuid: null,
    } : metadata) + '\n')
    writeFileSync(join(sidecar, 'saved.txt'), 'Saved with the conversation')
    if (fault === 'aliased bucket') symlinkSync(bucket, join(projects, 'alias'))
    if (fault === 'duplicate store') mkdirSync(join(projects, 'other', id), { recursive: true })
    if (!slow && !['earlier store', 'unreadable sibling', 'aliased bucket', 'duplicate store', 'offline direct home', 'interrupted move'].includes(fault)) writeFileSync(deny, '')
  }
  // Inject inside the bridge process so the real ACP adapter and host receive its response.
  const preload = `
    import fs from 'node:fs';
    import { ChildProcess } from 'node:child_process';
    import { syncBuiltinESMExports } from 'node:module';
    const { renameSync, readdirSync, existsSync, lstatSync, statSync } = fs;
    const { TEST_DENY, TEST_TARGET, TEST_PROJECTS, TEST_FAULT, TEST_TRANSCRIPT } = process.env;
    const failure = code => Object.assign(new Error(code + ' while moving the conversation'), { code });
    for (const [name, original] of [['lstatSync', lstatSync], ['statSync', statSync]]) {
      fs[name] = (path, ...args) => {
        if (String(path).startsWith(process.env.TEST_BLOCKED_BUCKET)) throw failure('EACCES');
        return original(path, ...args);
      };
    }
    const kill = ChildProcess.prototype.kill;
    ChildProcess.prototype.kill = function (signal) {
      if (signal === 'SIGKILL' && existsSync(process.env.TEST_WRITER) && String(this.pid) === fs.readFileSync(process.env.TEST_WRITER, 'utf8')) return true;
      return kill.call(this, signal);
    };
    fs.readdirSync = (path, ...args) => {
      if (path === TEST_PROJECTS && TEST_FAULT === 'discovery' && existsSync(TEST_DENY)) throw failure('EACCES');
      return readdirSync(path, ...args);
    };
    fs.renameSync = (from, to) => {
      if (to === process.env.TEST_SIDECAR && TEST_FAULT === 'rollback' && existsSync(TEST_DENY)) throw failure('EACCES');
      if (from === TEST_TARGET && existsSync(TEST_DENY) && TEST_FAULT !== 'discovery') {
        if (TEST_FAULT === 'vanished') fs.rmSync(from, { recursive: true });
        if (TEST_FAULT === 'vanished' || TEST_FAULT === 'destination') throw failure('ENOENT');
        throw failure(TEST_FAULT === 'EXDEV' ? 'EXDEV' : 'EACCES');
      }
      const result = renameSync(from, to);
      if (TEST_FAULT === 'interrupted move' && (from === TEST_TARGET || from === process.env.TEST_SIDECAR)) process.exit(91);
      return result;
    };
    syncBuiltinESMExports();
  `
  const resolve = (path: string) => fileURLToPath(new URL(`../../../${bridge}/${path}`, import.meta.url))
  const fixture = resolve(isClaude ? 'test/fixtures/fake-claude.mjs' : 'test/fixtures/fake-cursor-agent.mjs')
  const executable = slow ? join(root, 'fake-writer.mjs') : fixture
  if (slow) writeFileSync(executable, `#!/usr/bin/env node
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
const target = process.env.TEST_LAST_WRITE;
const writer = process.argv.includes(${isClaude ? "'--input-format'" : "'--print'"});
const holdWriter = () => {
  const exit = process.exit.bind(process);
  setInterval(() => {}, 1000);
  let closing = false;
  const finish = () => {
    if (closing) return;
    closing = true;
    const save = () => {
      mkdirSync(dirname(target), { recursive: true });
      appendFileSync(target, 'Last write before shutdown');
      exit(0);
    };
    if (process.env.TEST_FAULT === 'stuck worker') {
      setInterval(() => { if (existsSync(process.env.TEST_RELEASE_WRITER)) save(); }, 20);
    } else {
      setTimeout(save, 3400);
    }
  };
  process.exit = code => { if (code === 0) finish(); else exit(code); };
  process.on('SIGTERM', finish);
  process.stdin.on('end', finish);
  // What it still had to say can find nobody left to read it. That must not end it: only this test does.
  process.stdout.on('error', () => {});
  writeFileSync(process.env.TEST_WRITER, String(process.pid));
  setTimeout(() => exit(1), 20000).unref();
};
if (writer && process.env.TEST_FAULT === 'slow writer') holdWriter();
if (writer && process.env.TEST_FAULT !== 'slow writer') {
  const onInput = chunk => {
    if (!/Finish this turn|bridge wait for steer|Save a last update/.test(chunk.toString())) return;
    process.stdin.off('data', onInput);
    holdWriter();
  };
  process.stdin.on('data', onInput);
}
if (!writer || ${isClaude}) await import(${JSON.stringify(pathToFileURL(fixture).href)});
`, { mode: 0o700 })
  const runtime = new AcpRuntime({ id: 'test', name: 'Agent', command: process.execPath,
    baseEnv: () => Object.fromEntries(Object.entries(process.env).filter(([key]) => !['CLAUDE_CONFIG_DIR', 'CURSOR_CONFIG_DIR'].includes(key))),
    ...(['fork writer', 'stuck worker'].includes(fault) ? { gitEnvironment: async () => ({ TEST_PROJECT_WORKER: '1' }) } : {}),
    args: [`--import=data:text/javascript;base64,${Buffer.from(preload).toString('base64')}`, resolve('dist/src/main.js')],
    env: { HOME: home, TMPDIR: root, TEST_DENY: deny, TEST_TARGET: fault === 'sidecar' ? sidecar : path,
      TEST_PROJECTS: projects, TEST_FAULT: fault, TEST_SIDECAR: sidecar, TEST_WRITER: writer, TEST_RELEASE_WRITER: releaseWriter,
      TEST_BLOCKED_BUCKET: fault === 'unreadable sibling' ? blockedBucket : 'unused:',
      TEST_LAST_WRITE: isClaude ? path : join(sidecar, 'last.txt'),
      ...(fault === 'fresh home' ? {} : { CLAUDE_CONFIG_DIR: native, CURSOR_CONFIG_DIR: cursorConfig }),
      CLAUDE_ACP_STATE_DIR: bridgeState, CLAUDECODE: '', CURSOR_ACP_STATE_DIR: bridgeState,
      ...(isClaude ? { CLAUDE_CODE_EXECUTABLE: executable }
        : { CURSOR_ACP_COMMAND: executable }),
    },
  })
  const at = { runtime: runtime.info.id, sessionId: id }
  const session: Session = { runtime: at.runtime, id, cwd, title: 'Example conversation', createdAt: 10, updatedAt: 20,
    status: { type: 'idle' }, itemsLoaded: true,
    turns: [{ id: turnId('turn'), status: 'completed', items: [{ id: itemId('answer'), type: 'assistantMessage', text: answer }] }],
  }
  const index = new SessionIndex(join(state, 'sessions.sqlite'))
  index.upsert(session)
  index.close()
  const transcripts = new TranscriptStore(join(state, 'transcripts'))
  transcripts.record(session, { now: true })
  await transcripts.close()
  const hash = createHash('sha256').update(JSON.stringify([at.runtime, id])).digest('hex')
  const picture = join(state, 'evidence', 'pictures', hash, 'picture.png')
  mkdirSync(join(picture, '..'), { recursive: true })
  writeFileSync(picture, 'Saved picture fixture')

  const host = new Host({ state: new StateStore(join(state, 'state.json')), logger: silent,
    builtinAgents: join(root, 'agents'), libraryHome: join(root, 'library') })
  host.register(runtime)
  t.after(() => host.dispose())
  await host.start()
  const db = new DatabaseSync(join(state, 'sessions.sqlite'))
  t.after(() => db.close())
  return { host, runtime, cwd, at, db, picture, data, sidecar, controls, scratch, deny, writer, releaseWriter, native,
    trash: join(home, '.Trash'),
    remove: () => host.call('session/delete', at) }
}

test('a failed transcript move identifies the sidecar in the Trash and leaves the transcript retryable', async t => {
  const r = await rig(t, 'claude-acp', 'rollback')
  const transcriptName = `${id}.jsonl`
  await assert.rejects(r.remove(), { message: new RegExp(`Some files stayed in the Trash: .*${id}\\.`) })
  assert.deepEqual(readdirSync(r.trash), [id])
  assert.ok(existsSync(r.data))
  assert.equal(readFileSync(join(r.trash, id, 'saved.txt'), 'utf8'), 'Saved with the conversation')
  assert.equal((await r.host.call('session/index', {})).data[0]?.id, id)
  assert.equal(r.db.prepare('SELECT * FROM items').all().length, 1)
  assert.ok(existsSync(r.picture))
  unlinkSync(r.deny)
  assert.deepEqual(await r.remove(), { disposition: 'trash', removed: 1 })
  assert.deepEqual(readdirSync(r.trash).sort(), [id, transcriptName])
  assert.equal(readFileSync(join(r.trash, id, 'saved.txt'), 'utf8'), 'Saved with the conversation')
})

test('a bridge exit between moves leaves the native transcript visible for retry', async t => {
  const r = await rig(t, 'claude-acp', 'interrupted move')
  await assert.rejects(r.remove())
  assert.ok(existsSync(r.data))
  assert.deepEqual(readdirSync(r.trash), [id])
  assert.ok(existsSync(r.picture))
  assert.equal((await r.host.call('session/index', {})).data[0]?.id, id)
})

for (const bridge of ['claude-acp', 'cursor-acp'] as const) {
  const faults: Fault[] = ['EXDEV', 'EACCES', 'discovery', 'destination']
  if (bridge === 'claude-acp') faults.push('sidecar')
  else faults.push('configured store', 'private store', 'missing metadata')
  for (const fault of faults) test(`${bridge}: a blocked move (${fault}) preserves the conversation, pictures and files for retry`, async t => {
    const r = await rig(t, bridge, fault)
    const originalControls = readFileSync(r.controls, 'utf8')
    const originalAnswer = r.db.prepare('SELECT * FROM items').all()
    assert.equal(originalAnswer.length, 1)
    // Inspect the effects even if the call incorrectly reported success.
    const outcome = await r.remove().catch((error: unknown) => error)
    assert.deepEqual({ rejected: outcome instanceof Error, listed: (await r.host.call('session/index', {})).data.some(row => row.id === id),
      hasBody: r.db.prepare('SELECT * FROM items').all().length === 1, hasPicture: existsSync(r.picture),
    }, { rejected: true, listed: true, hasBody: true, hasPicture: true })
    assert.match(String(outcome), /Trash|EACCES|EXDEV|ENOENT/)
    if (fault === 'EXDEV') assert.match(String(outcome), /another disk.*kept its copy.*Archive/)
    assert.deepEqual(r.db.prepare('SELECT * FROM items').all(), originalAnswer)
    if (fault !== 'missing metadata') assert.ok(existsSync(r.data), 'the native conversation stayed')
    assert.equal(readFileSync(join(r.sidecar, 'saved.txt'), 'utf8'), 'Saved with the conversation')
    assert.equal(readFileSync(r.controls, 'utf8'), originalControls)
    if (r.scratch) assert.ok(existsSync(r.scratch))
    if (existsSync(r.trash)) assert.deepEqual(readdirSync(r.trash), [])

    const resumed = await r.host.call('session/resume', r.at)
    assert.equal(resumed.id, id)
    // A live private store also survives the close that precedes a refused delete.
    if (fault === 'private store') {
      await assert.rejects(r.remove(), /Could not move the conversation to the Trash/)
      assert.equal(readFileSync(join(r.sidecar, 'saved.txt'), 'utf8'), 'Saved with the conversation')
    }
    unlinkSync(r.deny)
    const removed = bridge === 'claude-acp' ? 2 : 1
    assert.deepEqual(await r.remove(), { disposition: 'trash', removed })
    assert.equal(readdirSync(r.trash).length, removed)
    assert.equal(existsSync(r.data), false)
    assert.equal(existsSync(r.picture), false)
    assert.deepEqual(r.db.prepare('SELECT * FROM items').all(), [])
  })

  for (const fault of ['absent', 'fresh home', 'vanished'] as const) test(`${bridge}: deletion succeeds with ${fault === 'fresh home' ? 'a fresh installation' : fault === 'absent' ? 'an empty configured home' : 'a vanished native copy'}`, async t => {
    const r = await rig(t, bridge, fault)
    assert.deepEqual(await r.remove(), { disposition: 'trash', removed: fault === 'vanished' && bridge === 'claude-acp' ? 1 : 0 })
    assert.equal(existsSync(r.picture), false)
    assert.deepEqual((await r.host.call('session/index', {})).data, [])
  })
}

for (const bridge of ['claude-acp', 'cursor-acp'] as const) {
  const offline: Fault[] = ['offline root', 'offline bucket', 'offline ancestor']
  if (bridge === 'cursor-acp') offline.push('offline private link')
  for (const fault of offline) test(`${bridge}: an unavailable store link (${fault}) keeps the desk copy`, async t => {
    const r = await rig(t, bridge, fault)
    await assert.rejects(r.remove(), /Trash/)
    assert.ok(existsSync(r.picture))
    assert.equal(r.db.prepare('SELECT * FROM items').all().length, 1)
  })

  test(`${bridge}: the writer's last update reaches the Trash even after the close deadline`, async t => {
    const r = await rig(t, bridge, 'slow writer')
    await r.host.call('session/resume', r.at)
    await r.host.call('turn/send', { ...r.at, input: [{ type: 'text', text: 'Save a last update' }] })
    await until(() => existsSync(r.writer), 5_000, 'the fake writer')
    const removed = await r.remove()
    assert.equal(removed.removed, bridge === 'claude-acp' ? 2 : 1)
    const moved = bridge === 'claude-acp' ? join(r.trash, `${id}.jsonl`) : join(r.trash, id, 'last.txt')
    assert.match(readFileSync(moved, 'utf8'), /Last write before shutdown/)
  })
}

for (const bridge of ['claude-acp', 'cursor-acp'] as const) {
  test(`${bridge}: disconnecting the configured home keeps the conversation until its disk returns`, async t => {
    const r = await rig(t, bridge, 'offline direct home')
    const offline = r.native + '-offline'
    renameSync(r.native, offline)
    await assert.rejects(r.remove(), /Trash/)
    assert.ok(existsSync(r.picture))
    assert.equal(r.db.prepare('SELECT * FROM items').all().length, 1)
    renameSync(offline, r.native)
    assert.equal((await r.remove()).removed, bridge === 'claude-acp' ? 2 : 1)
  })
}

for (const finished of [false, true]) {
  test(`deleting the ${finished ? 'just-finished' : 'running'} source saves its last write and keeps its fork usable`, async t => {
    const r = await rig(t, 'claude-acp', 'fork writer')
    await r.host.call('session/resume', r.at)
    const sourceConnection = r.runtime.connectionFor(id)
    assert.notEqual(sourceConnection.processId, r.runtime.connectionFor(sessionId('unopened')).processId)
    const fork = await r.host.call('session/fork', r.at)
    assert.equal(r.runtime.connectionFor(fork.id), sourceConnection)
    const completed = new Set<string>()
    t.after(r.runtime.subscribe(event => {
      if (event.type === 'turn/completed' && event.turn.status === 'completed') completed.add(event.turn.id)
    }))
    const source = await r.runtime.resumeSession(id)
    const turn = await source.send([{ type: 'text', text: finished ? 'Finish this turn' : 'bridge wait for steer' }])
    await until(() => existsSync(r.writer), 5_000, 'the source writer')
    if (finished) {
      await until(() => completed.has(turn), 5_000, 'the finished turn')
      await r.host.call('session/close', r.at)
    } else {
      assert.equal(completed.has(turn), false)
    }
    assert.equal((await r.remove()).removed, 2)
    assert.match(readFileSync(join(r.trash, `${id}.jsonl`), 'utf8'), /Last write before shutdown/)
    const forkSession = await r.runtime.resumeSession(fork.id)
    const sent = await forkSession.send([{ type: 'text', text: 'Keep working on the fork' }])
    await until(() => completed.has(sent), 5_000, 'a completed turn in the fork')
    assert.equal(r.runtime.connectionFor(fork.id), sourceConnection)
  })
}

test('deleting and retrying preserve the conversation until its stopped worker has actually exited', async t => {
  const r = await rig(t, 'claude-acp', 'stuck worker')
  await r.host.call('session/resume', r.at)
  await r.host.call('turn/send', { ...r.at, input: [{ type: 'text', text: 'Save a last update' }] })
  await until(() => existsSync(r.writer), 5_000, 'the source writer')
  const worker = r.runtime.connectionFor(id).processId
  assert.ok(worker)
  assert.notEqual(worker, r.runtime.connectionFor(sessionId('unopened')).processId)
  const kill = process.kill
  t.mock.method(process, 'kill', (pid: number, signal?: NodeJS.Signals | number) =>
    pid === -worker && signal === 'SIGKILL' ? true : kill(pid, signal))
  const savedItems = r.db.prepare('SELECT * FROM items WHERE id = ?')
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      await assert.rejects(r.remove(), /still stopping|still shutting down/)
      assert.ok(existsSync(r.data))
      assert.ok(existsSync(r.picture))
      assert.ok(savedItems.all(id).length > 0)
      assert.ok((await r.host.call('session/index', {})).data.some(row => row.id === id))
    }
  } finally {
    writeFileSync(r.releaseWriter, '')
  }
  await until(() => {
    try { return !process.kill(-worker, 0) } catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH' }
  }, 5_000, 'the stopped worker group to exit')
  assert.equal((await r.remove()).removed, 2)
  assert.match(readFileSync(join(r.trash, `${id}.jsonl`), 'utf8'), /Last write before shutdown/)
  assert.deepEqual(savedItems.all(id), [])
  assert.equal(existsSync(r.picture), false)
})

test('closing keeps the link to the only copy of a conversation for Delete everywhere', async t => {
  const r = await rig(t, 'cursor-acp', 'earlier store')
  await r.host.call('session/resume', r.at)
  assert.deepEqual(await r.remove(), { disposition: 'trash', removed: 1 })
  assert.equal(readFileSync(join(r.trash, id, 'saved.txt'), 'utf8'), 'Saved with the conversation')
})

test('replay finds a readable transcript past a project it cannot inspect', async t => {
  const r = await rig(t, 'claude-acp', 'unreadable sibling')
  await r.host.call('session/resume', r.at)
  const items = (await r.runtime.readSession(id)).turns.flatMap(turn => turn.items)
  assert.ok(items.some(item => item.type === 'userMessage' && JSON.stringify(item).includes('Example conversation')))
  await assert.rejects(r.remove(), /Trash/)
})

test('two paths to one conversation folder can be moved once', async t => {
  const r = await rig(t, 'cursor-acp', 'aliased bucket')
  assert.deepEqual(await r.remove(), { disposition: 'trash', removed: 1 })
  assert.deepEqual(readdirSync(r.trash), [id])
})

test('two separate copies stay where they are with instructions to resolve them', async t => {
  const r = await rig(t, 'cursor-acp', 'duplicate store')
  await assert.rejects(r.remove(), /copies.*Choose which copy to keep/)
  assert.ok(existsSync(r.picture))
  assert.equal(existsSync(r.trash), false)
})

test('closing a conversation cleans up an empty private store', async t => {
  const r = await rig(t, 'cursor-acp', 'empty private store')
  await r.host.call('session/resume', r.at)
  await r.host.call('session/close', r.at)
  assert.ok(r.scratch)
  assert.equal(existsSync(r.scratch), false)
})
