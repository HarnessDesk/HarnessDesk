import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { AgentEvent, AgentSession, WriteRootsReadback } from '@harnessdesk/protocol'
import { AcpRuntime, type AcpAgentConfig } from '../src/index.js'

/**
 * The folders a conversation may change reach an agent that guards them in the `_meta` of the request that opens the conversation,
 * and the agent says which it holds by echoing them in the reply. Only an agent that said it guards them at `initialize` is sent
 * any, and a conversation is read back as holding exactly what that echo says: the folders it was sent, and no others. The adapter
 * names a grant control only for such an agent, so that the host never reads back what an agent was never asked to hold.
 *
 * A list is the host's to say at an open: it names one, or says that no limits narrow the conversation, which takes the list away.
 * An open that says neither (the load behind a read, a stop's reopen) is sent the list the conversation was last opened with.
 */

const FAKE = fileURLToPath(new URL('./fixtures/fake-acp-agent.mjs', import.meta.url))
const VENDOR = /codex|openai|claude|cursor/i
const UNCONFIRMED = 'The agent did not confirm the folders it was given; they apply when the conversation is next opened.'

const until = async (predicate: () => boolean) => {
  for (const end = Date.now() + 5_000; !predicate();) {
    assert.ok(Date.now() < end, 'timed out waiting for the agent')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

interface Open {
  readonly method: string
  readonly sessionId: string
  readonly cwd: string
  readonly writeRoots?: unknown
}

/** What the agent was asked to open, off its own record. */
const opens = async (file: string): Promise<Open[]> =>
  (await readFile(file, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as Open)

/** Each open as the verb it came by and the folders it said the conversation may change, null where it said none. */
const carried = async (file: string) => (await opens(file)).map(open => [open.method, open.writeRoots ?? null])

/**
 * A started agent that keeps its conversations from the moment they are opened, and plays the guard (`FAKE_ACP_WRITE_ROOTS`).
 * `restart` is the host started again over the same agent store: the runtime it returns has never heard of the conversations
 * the one before it held, and the latest one before it is let go first.
 */
const rig = async (t: TestContext, env: Readonly<Record<string, string>> = {}, config: Partial<AcpAgentConfig> = {}) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'hd-acp-roots-')))
  const log = join(dir, 'opens.jsonl')
  const made: AcpRuntime[] = []
  const start = async () => {
    const runtime = new AcpRuntime({
      id: 'fake-acp', name: 'Fake', command: process.execPath, args: [FAKE],
      env: { FAKE_ACP_STORE: join(dir, 'store.json'), FAKE_ACP_STORE_DRAFTS: '1', FAKE_ACP_OPENS: log, FAKE_ACP_WRITE_ROOTS: '1', ...env },
      ...config,
    })
    made.push(runtime)
    await runtime.start()
    return runtime
  }
  // The agent goes before the folder it writes in.
  t.after(async () => {
    for (const runtime of made) await runtime.dispose()
    await rm(dir, { recursive: true, force: true })
  })
  const runtime = await start()
  return {
    dir, log, runtime,
    restart: async () => {
      await made[made.length - 1]!.dispose()
      return start()
    },
  }
}

const readBack = async (session: AgentSession): Promise<WriteRootsReadback> => {
  const readback = await session.writeRoots?.()
  assert.ok(readback, 'the handle reads its folders back')
  return readback
}

const held = (roots: readonly string[]): WriteRootsReadback => ({ roots, temporary: false, helpers: 'none', why: null })
const asked: WriteRootsReadback = { roots: [], temporary: false, helpers: 'none', why: UNCONFIRMED }

test('an agent that declares the guard names how it holds a write list, and in words that name no agent', async t => {
  const { runtime } = await rig(t)
  const write = runtime.info.grantControls?.write
  assert.ok(write, 'a grant control is named once the agent has said it guards folders')
  assert.deepEqual(write.settings, [], 'told as the folders of the open itself, never as a setting')
  assert.equal(write.includesCwd, true)
  assert.equal(write.how, 'A guard before each tool blocks file edits outside these folders; commands ask you')
  assert.equal(write.folderOff, 'Turning this off stops edits in this folder for this agent.')
  assert.doesNotMatch(`${write.how} ${write.folderOff}`, VENDOR)
})

test('an agent that did not declare the guard is named no grant control, and is sent no list, whatever the host holds', async t => {
  const { dir, log, runtime } = await rig(t, { FAKE_ACP_WRITE_ROOTS: 'undeclared' })
  assert.equal(runtime.info.grantControls, undefined)
  const session = await runtime.createSession({ cwd: dir, narrowed: true, grantWrite: [dir] })
  await session.close()
  const reopened = await runtime.resumeSession(session.id, { narrowed: true, grantWrite: [dir] })
  assert.deepEqual(await carried(log), [['session/new', null], ['session/load', null]], 'nothing about folders reaches an agent that never said it guards them')
  assert.deepEqual(await readBack(reopened), asked)
})

test('an agent that says it guards in any way but a plain yes is named no grant control, and is sent no list', async t => {
  for (const declared of ['"yes"', '"true"', '1', '{}', '[true]', 'null', 'false']) {
    const { dir, log, runtime } = await rig(t, { FAKE_ACP_WRITE_ROOTS_DECLARED: declared })
    assert.equal(runtime.info.grantControls, undefined, declared)
    await runtime.createSession({ cwd: dir, narrowed: true, grantWrite: [dir] })
    assert.deepEqual(await carried(log), [['session/new', null]], declared)
  }
})

test('a list is sent when a conversation is created, and it is held once the agent echoes it', async t => {
  const { dir, log, runtime } = await rig(t)
  const other = join(dir, 'other')
  const session = await runtime.createSession({ cwd: dir, narrowed: true, grantWrite: [dir, other] })
  assert.deepEqual(await carried(log), [['session/new', [dir, other]]])
  const readback = await readBack(session)
  assert.deepEqual(readback, held([dir, other]))
  assert.equal('queued' in readback, false, 'its folders are in force from the open, never waiting for a turn')
})

test('a conversation created with no list, or an empty one, is sent none and holds none', async t => {
  const { dir, log, runtime } = await rig(t)
  const none = await runtime.createSession({ cwd: dir })
  const empty = await runtime.createSession({ cwd: dir, narrowed: true, grantWrite: [] })
  assert.deepEqual(await carried(log), [['session/new', null], ['session/new', null]])
  assert.deepEqual(await readBack(none), asked)
  assert.deepEqual(await readBack(empty), asked, 'an empty list is no list: nothing was given for the agent to confirm')
})

test('what the agent echoes is what it holds: other folders, more, fewer, or no list at all, are read back as asked', async t => {
  const a = '/folders/a'
  const b = '/folders/b'
  const cases: ReadonlyArray<readonly [what: string, sent: readonly string[], echo: string]> = [
    ['a folder it was not sent, beside the one it was', [a], JSON.stringify([a, b])],
    ['only some of what it was sent', [a, b], JSON.stringify([a])],
    ['other folders than it was sent', [a], JSON.stringify([b])],
    ['a repeated folder that hides one it was not sent', [a, a], JSON.stringify([a, b])],
    ['a string, not a list', [a], JSON.stringify(a)],
    ['an object, not a list', [a], JSON.stringify({ [a]: true })],
    ['nothing', [a], 'null'],
    ['an empty list', [a], '[]'],
    ['a list with something that is no folder in it', [a], JSON.stringify([a, 1])],
    ['a list of what is no folder', [a], JSON.stringify([1])],
  ]
  for (const [what, sent, echo] of cases) {
    const { dir, runtime } = await rig(t, { FAKE_ACP_WRITE_ROOTS_ECHO: echo })
    const session = await runtime.createSession({ cwd: dir, narrowed: true, grantWrite: sent })
    assert.deepEqual(await readBack(session), asked, `echoing ${what}`)
  }
  // And the agent that says what it holds when it was told nothing is not believed: there is nothing it could be confirming.
  const { dir, runtime } = await rig(t, { FAKE_ACP_WRITE_ROOTS_ECHO: JSON.stringify([a]) })
  assert.deepEqual(await readBack(await runtime.createSession({ cwd: dir })), asked)
  // An agent that declares the guard and never echoes holds none it can be shown to.
  const silent = await rig(t, { FAKE_ACP_WRITE_ROOTS: 'silent' })
  assert.deepEqual(await readBack(await silent.runtime.createSession({ cwd: silent.dir, narrowed: true, grantWrite: [a] })), asked)
})

test('the same folders in another order, or with a repeat, are the same folders', async t => {
  const a = '/folders/a'
  const b = '/folders/b'
  const { dir, runtime } = await rig(t, { FAKE_ACP_WRITE_ROOTS_ECHO: JSON.stringify([b, a, a]) })
  assert.deepEqual(await readBack(await runtime.createSession({ cwd: dir, narrowed: true, grantWrite: [a, b] })), held([a, b]))
})

test('nothing a person read of why it is asked names an agent', async t => {
  const { dir, runtime } = await rig(t, { FAKE_ACP_WRITE_ROOTS: 'silent' })
  const session = await runtime.createSession({ cwd: dir, narrowed: true, grantWrite: [dir] })
  const readback = await readBack(session)
  assert.equal(readback.why, UNCONFIRMED)
  assert.doesNotMatch(readback.why ?? '', VENDOR)
})

test('a reopen sends the list the host names, and the one the conversation was last opened with when the host names none', async t => {
  const { dir, log, runtime } = await rig(t)
  const a = join(dir, 'a')
  const b = join(dir, 'b')
  const session = await runtime.createSession({ cwd: dir, narrowed: true, grantWrite: [a] })
  await session.close()
  // Said to be narrowed with no list named: what was last told stands, and it is not for a reopen to loosen it.
  const again = await runtime.resumeSession(session.id, { narrowed: true })
  assert.deepEqual(await readBack(again), held([a]))
  // Naming another replaces it, and it is the one that is remembered.
  await again.close()
  const named = await runtime.resumeSession(session.id, { narrowed: true, grantWrite: [b] })
  assert.deepEqual(await readBack(named), held([b]))
  await named.close()
  const last = await runtime.resumeSession(session.id, {})
  assert.deepEqual(await readBack(last), held([b]), 'an open that says nothing of limits is sent what it was last sent')
  assert.deepEqual(await carried(log), [['session/new', [a]], ['session/load', [a]], ['session/load', [b]], ['session/load', [b]]])
})

test('a reopen that says no limits narrow the conversation sends no list, and the conversation is not told one again', async t => {
  const { dir, log, runtime } = await rig(t)
  const session = await runtime.createSession({ cwd: dir, narrowed: true, grantWrite: [dir] })
  await session.close()
  const free = await runtime.resumeSession(session.id, { narrowed: false })
  assert.deepEqual(await readBack(free), asked, 'the limits are gone, so the agent is not asked to hold them, and says nothing of them')
  await free.close()
  const later = await runtime.resumeSession(session.id, {})
  assert.deepEqual(await readBack(later), asked, 'what was taken away is not given back by an open that names none')
  assert.deepEqual(await carried(log), [['session/new', [dir]], ['session/load', null], ['session/load', null]])
})

test('a reopen whose limits leave writes alone but narrow something else says so with an empty list, which takes the list away, and the conversation is not told one again', async t => {
  const { dir, log, runtime } = await rig(t)
  const a = join(dir, 'a')
  const session = await runtime.createSession({ cwd: dir, narrowed: true, grantWrite: [a] })
  await session.close()
  // Still narrowed (delegation, say), so an open that said no limits narrow it is not what the host says; the folders are not, and
  // the host says so by naming none. That is a list taken away, not a list left out, so the one the conversation had does not stand.
  const widened = await runtime.resumeSession(session.id, { narrowed: true, grantWrite: [] })
  assert.deepEqual(await readBack(widened), asked, 'the agent is not asked to hold folders, and says nothing of them')
  await widened.close()
  const later = await runtime.resumeSession(session.id, { narrowed: true })
  assert.deepEqual(await readBack(later), asked, 'what was taken away is not given back by an open that names none')
  assert.deepEqual(await carried(log), [['session/new', [a]], ['session/load', null], ['session/load', null]])
})

test('the open that follows a read that held a list loads the conversation again without it when the host names an empty one', async t => {
  const { dir, log, runtime } = await rig(t)
  const a = join(dir, 'a')
  const session = await runtime.createSession({ cwd: dir, narrowed: true, grantWrite: [a] })
  await session.close()
  await runtime.readSession(session.id)
  const widened = await runtime.resumeSession(session.id, { narrowed: true, grantWrite: [] })
  assert.deepEqual(await carried(log), [['session/new', [a]], ['session/load', [a]], ['session/load', null]])
  assert.deepEqual(await readBack(widened), asked, 'the guard the read held is not left on a conversation whose writes nothing limits')
})

test('a handle that is live is handed back as it is, and reads back what it was opened with, not what was asked since', async t => {
  const { dir, log, runtime } = await rig(t)
  const a = join(dir, 'a')
  const b = join(dir, 'b')
  const session = await runtime.createSession({ cwd: dir, narrowed: true, grantWrite: [a] })
  const same = await runtime.resumeSession(session.id, { narrowed: true, grantWrite: [b] })
  assert.equal(same, session)
  assert.deepEqual(await carried(log), [['session/new', [a]]], 'a live conversation is not opened again to be told others')
  assert.deepEqual(await readBack(same), held([a]))
})

test('a conversation opened from nothing is read back as holding nothing until an open tells its agent', async t => {
  const { dir, log, runtime, restart } = await rig(t)
  const session = await runtime.createSession({ cwd: dir, narrowed: true, grantWrite: [dir] })
  const restarted = await restart()
  // Nothing is remembered across a process, and a host that names no list at an open has none to give.
  const reopened = await restarted.resumeSession(session.id, { narrowed: true })
  assert.deepEqual(await readBack(reopened), asked)
  assert.deepEqual(await carried(log), [['session/new', [dir]], ['session/load', null]])
})

test('the open that follows a read that held no list loads the conversation again with the list it names', async t => {
  const { dir, log, runtime, restart } = await rig(t)
  const a = join(dir, 'a')
  const session = await runtime.createSession({ cwd: dir })
  const restarted = await restart()
  await restarted.readSession(session.id)
  // The read was a load that named no list, so its handle holds none, and an agent holds what its latest open named.
  const opened = await restarted.resumeSession(session.id, { narrowed: true, grantWrite: [a] })
  assert.deepEqual(await carried(log), [['session/new', null], ['session/load', null], ['session/load', [a]]])
  assert.deepEqual(await readBack(opened), held([a]))
  // The handle is the conversation's now: opening it again is handed it back, and sends nothing more.
  assert.equal(await restarted.resumeSession(session.id, { narrowed: true, grantWrite: [a] }), opened)
  assert.equal((await opens(log)).length, 3)
})

test('the open that follows a read of a conversation that was opened with a list takes the read\'s handle over: it is one load', async t => {
  const { dir, log, runtime } = await rig(t)
  const a = join(dir, 'a')
  const session = await runtime.createSession({ cwd: dir, narrowed: true, grantWrite: [a] })
  await session.close()
  // The read names no list of its own and is sent the one the conversation was last opened with.
  await runtime.readSession(session.id)
  const taken = await runtime.resumeSession(session.id, { narrowed: true, grantWrite: [a] })
  assert.deepEqual(await carried(log), [['session/new', [a]], ['session/load', [a]]])
  assert.deepEqual(await readBack(taken), held([a]))
})

test('the open that follows a read that held a list loads the conversation again without it when limits no longer narrow it', async t => {
  const { dir, log, runtime } = await rig(t)
  const a = join(dir, 'a')
  const session = await runtime.createSession({ cwd: dir, narrowed: true, grantWrite: [a] })
  await session.close()
  await runtime.readSession(session.id)
  const free = await runtime.resumeSession(session.id, { narrowed: false })
  assert.deepEqual(await carried(log), [['session/new', [a]], ['session/load', [a]], ['session/load', null]])
  assert.deepEqual(await readBack(free), asked, 'the guard the read held is not left on a conversation nothing limits')
})

for (const resumeOnly of [false, true]) {
  const verb = resumeOnly ? 'session/resume' : 'session/load'
  test(`a stop that closes a conversation and opens it again with ${verb} sends its list again, and it is held again`, async t => {
    const subagents = await mkdtemp(join(tmpdir(), 'hd-acp-roots-subagents-'))
    const pids = join(subagents, 'subagents.txt')
    const { dir, log, runtime } = await rig(t, { FAKE_ACP_SUBAGENTS: pids, ...(resumeOnly ? { FAKE_ACP_RESUME_ONLY: '1' } : {}) }, { cancelLeavesSubagents: true })
    t.after(async () => {
      if (existsSync(pids)) {
        for (const pid of (await readFile(pids, 'utf8')).split('\n').filter(Boolean)) {
          try { process.kill(Number(pid), 'SIGKILL') } catch { /* already gone */ }
        }
      }
      await rm(subagents, { recursive: true, force: true })
    })
    const events: AgentEvent[] = []
    runtime.subscribe(event => events.push(event))
    const a = join(dir, 'a')
    const session = await runtime.createSession({ cwd: dir, narrowed: true, grantWrite: [a] })
    await session.send([{ type: 'text', text: 'start a subagent' }])
    await until(() => events.some(event => JSON.stringify(event).includes('subagent still working')))
    await session.interrupt()
    // The same conversation, opened again in place on the same handle: an agent that was not told its folders again would hold
    // none, and the guard it had is a process that was ended.
    assert.deepEqual(await carried(log), [['session/new', [a]], [verb, [a]]])
    assert.deepEqual(await readBack(session), held([a]))
  })
}

for (const resumeOnly of [false, true]) {
  const verb = resumeOnly ? 'session/resume' : 'session/load'
  test(`a stop's reopen with ${verb} that the agent does not echo is read back as asked, whatever the open before it said`, async t => {
    const subagents = await mkdtemp(join(tmpdir(), 'hd-acp-roots-subagents-'))
    const pids = join(subagents, 'subagents.txt')
    const { dir, log, runtime } = await rig(t, { FAKE_ACP_WRITE_ROOTS: 'new-only', FAKE_ACP_SUBAGENTS: pids, ...(resumeOnly ? { FAKE_ACP_RESUME_ONLY: '1' } : {}) }, { cancelLeavesSubagents: true })
    t.after(async () => {
      if (existsSync(pids)) {
        for (const pid of (await readFile(pids, 'utf8')).split('\n').filter(Boolean)) {
          try { process.kill(Number(pid), 'SIGKILL') } catch { /* already gone */ }
        }
      }
      await rm(subagents, { recursive: true, force: true })
    })
    const events: AgentEvent[] = []
    runtime.subscribe(event => events.push(event))
    const a = join(dir, 'a')
    const session = await runtime.createSession({ cwd: dir, narrowed: true, grantWrite: [a] })
    assert.deepEqual(await readBack(session), held([a]), 'the open that made it was answered')
    await session.send([{ type: 'text', text: 'start a subagent' }])
    await until(() => events.some(event => JSON.stringify(event).includes('subagent still working')))
    await session.interrupt()
    // The reopen told it the list again, and nothing said it holds it: what an earlier open's reply said is not that.
    assert.deepEqual(await carried(log), [['session/new', [a]], [verb, [a]]])
    assert.deepEqual(await readBack(session), asked)
  })
}

test('a branch is never told its source\'s list: it holds none it can be shown to', async t => {
  const { dir, log, runtime } = await rig(t, { FAKE_ACP_FORK: '1' })
  const source = await runtime.createSession({ cwd: dir, narrowed: true, grantWrite: [dir] })
  const fork = await runtime.forkSession(source.id)
  assert.notEqual(fork.id, source.id)
  assert.deepEqual(await carried(log), [['session/new', [dir]], ['session/fork', null]])
  assert.deepEqual(await readBack(fork), asked)
  assert.deepEqual(await readBack(source), held([dir]), 'and the source is as it was')
})
