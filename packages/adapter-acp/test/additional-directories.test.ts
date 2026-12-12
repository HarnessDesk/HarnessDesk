import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { AgentEvent } from '@harnessdesk/protocol'
import { AcpRuntime, type AcpAgentConfig } from '../src/index.js'

/**
 * A project's repositories reach an agent as `additionalDirectories` on the request that opens its conversation, and
 * only an agent that said it takes them is sent any. What the conversation then says it holds is what it was sent,
 * working folder first: the desk judges a conversation by what its session reports, so a report of folders the agent was
 * never given would be a conversation said to run where it does not.
 *
 * ACP says what the list means: of `session/load` and `session/resume`, "When omitted or empty, no additional roots are
 * activated. When non-empty, this is the complete resulting additional-root list for the loaded session", and
 * `session/fork` says the same. An agent holds the folders its latest open of a conversation named and no others, so
 * every open an agent that takes folders is sent names them whole, or `[]` for none: a new session, a load, a resume, a
 * fork, the load behind a read, and the helper's own. The adapter sends what it is told, and the host tells it at every
 * one (`Host#withProjectRoots`). The fake peer follows the spec (`FAKE_ACP_ACTIVE`): it holds what the latest open of a
 * conversation named, so what a test sees of the agent is what an agent that follows ACP holds.
 *
 * A conversation is opened by reading it and then resuming it. The read is a load, so it names the folders the
 * conversation is to hold; the resume that names the same takes that handle over, so the conversation is loaded once,
 * and one that names others loads it again, naming them, which replaces the read's list.
 */

const FAKE = fileURLToPath(new URL('./fixtures/fake-acp-agent.mjs', import.meta.url))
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
  readonly additionalDirectories: readonly string[] | null
}

/** What the agent was asked to open, off its own record. */
const opens = async (file: string): Promise<Open[]> =>
  (await readFile(file, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as Open)

/** Each open as the verb it came by and the folders beyond the working one it carried. */
const sent = async (file: string) => (await opens(file)).map(open => [open.method, open.additionalDirectories])

/**
 * A started agent that keeps its conversations from the moment they are opened, so that one closed before anyone said
 * anything in it can be opened again, in a folder of its own. `env` is more of the fake's switches and `config` more
 * of the runtime's. `restart` is the host started again over the same agent store: the runtime it returns has never
 * heard of the conversations the one before it held, and the latest one before it is let go first.
 */
const rig = async (t: TestContext, env: Readonly<Record<string, string>> = {}, config: Partial<AcpAgentConfig> = {}) => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-acp-dirs-'))
  const log = join(dir, 'opens.jsonl')
  const active = join(dir, 'active.json')
  const made: AcpRuntime[] = []
  const start = async () => {
    const runtime = new AcpRuntime({
      id: 'fake-acp', name: 'Fake', command: process.execPath, args: [FAKE],
      env: { FAKE_ACP_STORE: join(dir, 'store.json'), FAKE_ACP_STORE_DRAFTS: '1', FAKE_ACP_OPENS: log, FAKE_ACP_ACTIVE: active, ...env },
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
    /** What the agent holds of a conversation beyond its folder: what the latest open of it named, and nothing from before. */
    held: async (id: string): Promise<readonly string[] | undefined> =>
      (JSON.parse(await readFile(active, 'utf8')) as Record<string, string[]>)[id],
    restart: async () => {
      await made[made.length - 1]!.dispose()
      return start()
    },
  }
}

test('extra roots reach the agent on new and load when it advertises additional directories', async t => {
  const { dir, log, runtime, held } = await rig(t, { FAKE_ACP_ADDITIONAL_DIRECTORIES: '1' })
  assert.equal(runtime.info.capabilities.workspaceRoots, true)
  // A load or resume without the list activates none: the agent holds only the folders it is told in the list an open
  // carries, and a list replaces what it held. The host can take a repository back by telling it a list without it.
  assert.equal(runtime.info.capabilities.workspaceRootsOnlyTold, true)
  const session = await runtime.createSession({ cwd: dir, workspaceRoots: [dir, '/repos/api'] })
  assert.deepEqual(session.settings().workspaceRoots, [dir, '/repos/api'])
  assert.deepEqual(await held(session.id), ['/repos/api'])
  await session.close()
  const reopened = await runtime.resumeSession(session.id, { workspaceRoots: [dir, '/repos/api'] })
  assert.notEqual(reopened, session, 'the closed handle was let go and a new one opened')
  assert.deepEqual(reopened.settings().workspaceRoots, [dir, '/repos/api'])
  assert.deepEqual(await held(session.id), ['/repos/api'])
  assert.deepEqual(await sent(log), [['session/new', ['/repos/api']], ['session/load', ['/repos/api']]])
})

test('extra roots reach an agent that restores a conversation with session/resume alone', async t => {
  const { dir, log, runtime, held } = await rig(t, { FAKE_ACP_ADDITIONAL_DIRECTORIES: '1', FAKE_ACP_RESUME_ONLY: '1' })
  const session = await runtime.createSession({ cwd: dir, workspaceRoots: [dir, '/repos/api', '/repos/web'] })
  await session.close()
  const reopened = await runtime.resumeSession(session.id, { workspaceRoots: [dir, '/repos/api', '/repos/web'] })
  assert.deepEqual(reopened.settings().workspaceRoots, [dir, '/repos/api', '/repos/web'])
  assert.deepEqual(await held(session.id), ['/repos/api', '/repos/web'])
  assert.deepEqual(await sent(log), [['session/new', ['/repos/api', '/repos/web']], ['session/resume', ['/repos/api', '/repos/web']]])
})

test('an agent without the capability gets no additional directories and reports no workspaceRoots capability', async t => {
  const { dir, log, runtime } = await rig(t)
  assert.notEqual(runtime.info.capabilities.workspaceRoots, true)
  assert.notEqual(runtime.info.capabilities.workspaceRootsOnlyTold, true)
  const session = await runtime.createSession({ cwd: dir, workspaceRoots: [dir, '/repos/api'] })
  // Never reported either: the conversation was not given the folder, so it does not say it holds it.
  assert.equal(session.settings().workspaceRoots, undefined)
  await session.close()
  const reopened = await runtime.resumeSession(session.id, { workspaceRoots: [dir, '/repos/api'] })
  assert.equal(reopened.settings().workspaceRoots, undefined)
  // An agent that did not say it takes folders is not sent an empty list either: it has no list to take back from.
  await runtime.createSession({ cwd: dir, workspaceRoots: [dir] })
  await reopened.close()
  await runtime.resumeSession(session.id, { workspaceRoots: [dir] })
  assert.deepEqual(await sent(log), [['session/new', null], ['session/load', null], ['session/new', null], ['session/load', null]])
})

// Only an object is a yes. `null` is a no that is spelled out, and a boolean is not an object; either on the wire
// would send folders to an agent that did not say it takes them.
for (const spelling of ['null', 'true']) {
  test(`an agent that declares additional directories as ${spelling} is not one that takes them`, async t => {
    const { dir, log, runtime } = await rig(t, { FAKE_ACP_ADDITIONAL_DIRECTORIES: spelling })
    assert.notEqual(runtime.info.capabilities.workspaceRoots, true)
    assert.notEqual(runtime.info.capabilities.workspaceRootsOnlyTold, true)
    const session = await runtime.createSession({ cwd: dir, workspaceRoots: [dir, '/repos/api'] })
    assert.equal(session.settings().workspaceRoots, undefined)
    assert.deepEqual(await sent(log), [['session/new', null]])
  })
}

test('the working folder and repeats are not sent, and the conversation reports its folders working folder first', async t => {
  const { dir, log, runtime } = await rig(t, { FAKE_ACP_ADDITIONAL_DIRECTORIES: '1' })
  // The working folder is not first in what was asked, and two folders come twice.
  const session = await runtime.createSession({ cwd: dir, workspaceRoots: ['/repos/web', dir, '/repos/api', '/repos/web', dir] })
  assert.deepEqual(session.settings().workspaceRoots, [dir, '/repos/web', '/repos/api'])
  assert.deepEqual(await sent(log), [['session/new', ['/repos/web', '/repos/api']]])
})

test('where nothing is left beyond the working folder an empty list is sent and nothing is reported, and so is it where none was named', async t => {
  const { dir, log, runtime, held } = await rig(t, { FAKE_ACP_ADDITIONAL_DIRECTORIES: '1' })
  const alone = await runtime.createSession({ cwd: dir, workspaceRoots: [dir] })
  const empty = await runtime.createSession({ cwd: dir, workspaceRoots: [] })
  const none = await runtime.createSession({ cwd: dir })
  // An absent list is no list to a peer that follows the spec, and an empty one is: the field is never left out for an
  // agent that takes folders, and what none names it holds none of.
  assert.deepEqual(await sent(log), [['session/new', []], ['session/new', []], ['session/new', []]])
  // The conversation reports the folders it holds beyond its own, and an empty list holds none.
  for (const session of [alone, empty, none]) {
    assert.equal(session.settings().workspaceRoots, undefined)
    assert.deepEqual(await held(session.id), [])
  }
  // A conversation opened again with none named holds none of the folders it was once given: it is sent an empty list.
  const holding = await runtime.createSession({ cwd: dir, workspaceRoots: [dir, '/repos/api'] })
  await holding.close()
  const reopened = await runtime.resumeSession(holding.id)
  assert.equal(reopened.settings().workspaceRoots, undefined)
  assert.deepEqual((await sent(log)).slice(-2), [['session/new', ['/repos/api']], ['session/load', []]])
  assert.deepEqual(await held(holding.id), [], 'what the load did not name is not held, whatever it held before')
})

// How a repository that was unlinked is taken back from an agent: the open names the folders it is to hold, which is the
// working folder alone, and says so with an empty list, as an open that names none does.
for (const resumeOnly of [false, true]) {
  const verb = resumeOnly ? 'session/resume' : 'session/load'
  test(`a reopen with ${verb} names the complete list it is given, and an empty one where it names none`, async t => {
    const { dir, log, runtime, held } = await rig(t, { FAKE_ACP_ADDITIONAL_DIRECTORIES: '1', ...(resumeOnly ? { FAKE_ACP_RESUME_ONLY: '1' } : {}) })
    const session = await runtime.createSession({ cwd: dir, workspaceRoots: [dir, '/repos/api'] })
    await session.close()
    const taken = await runtime.resumeSession(session.id, { workspaceRoots: [dir] })
    assert.equal(taken.settings().workspaceRoots, undefined, 'it holds none now, and says so by saying nothing')
    assert.deepEqual(await held(session.id), [])
    await taken.close()
    const unnamed = await runtime.resumeSession(session.id)
    assert.equal(unnamed.settings().workspaceRoots, undefined)
    await unnamed.close()
    const named = await runtime.resumeSession(session.id, { workspaceRoots: [dir, '/repos/web'] })
    assert.deepEqual(named.settings().workspaceRoots, [dir, '/repos/web'])
    assert.deepEqual(await held(session.id), ['/repos/web'])
    assert.deepEqual(await sent(log), [['session/new', ['/repos/api']], [verb, []], [verb, []], [verb, ['/repos/web']]])
  })
}

// What the host cannot tell after it was restarted is what the agent holds, and the agent that was started again holds
// nothing it is not told: the adapter holds nothing of the conversation then, and sends what it is told.
for (const resumeOnly of [false, true]) {
  const verb = resumeOnly ? 'session/resume' : 'session/load'
  test(`a conversation opened with ${verb} after the runtime was started again holds what the open names, and no more`, async t => {
    const { dir, log, runtime, restart, held } = await rig(t, { FAKE_ACP_ADDITIONAL_DIRECTORIES: '1', ...(resumeOnly ? { FAKE_ACP_RESUME_ONLY: '1' } : {}) })
    const session = await runtime.createSession({ cwd: dir, workspaceRoots: [dir, '/repos/api'] })
    const restarted = await restart()
    assert.equal(restarted.info.capabilities.workspaceRoots, true)
    assert.equal(await held(session.id), undefined, 'the agent that was started again holds nothing of it')
    // Nothing named: the agent holds none, and the conversation says it holds none.
    const silent = await restarted.resumeSession(session.id)
    assert.equal(silent.settings().workspaceRoots, undefined)
    assert.deepEqual(await held(session.id), [])
    await silent.close()
    // The working folder alone named: the agent holds nothing beyond it.
    const taken = await restarted.resumeSession(session.id, { workspaceRoots: [dir] })
    assert.equal(taken.settings().workspaceRoots, undefined)
    await taken.close()
    // A folder named is the folder sent, and held.
    const named = await restarted.resumeSession(session.id, { workspaceRoots: [dir, '/repos/web'] })
    assert.deepEqual(named.settings().workspaceRoots, [dir, '/repos/web'])
    assert.deepEqual(await held(session.id), ['/repos/web'])
    assert.deepEqual(await sent(log), [['session/new', ['/repos/api']], [verb, []], [verb, []], [verb, ['/repos/web']]])
  })
}

// A conversation is opened by reading it and then resuming it, and the read is a load: it names the folders the
// conversation is to hold, as the host decides. The resume that names the same takes that handle over, so the
// conversation is loaded once, however the folders are ordered or repeated; one that names others loads it again, with
// the list it names, which is the complete list and replaces the read's.
for (const resumeOnly of [false, true]) {
  const verb = resumeOnly ? 'session/resume' : 'session/load'
  const env = { FAKE_ACP_ADDITIONAL_DIRECTORIES: '1', ...(resumeOnly ? { FAKE_ACP_RESUME_ONLY: '1' } : {}) }
  test(`an open that follows a read that named the same folders takes the handle over: ${verb} is sent once, and the agent holds them`, async t => {
    const { dir, log, runtime, restart, held } = await rig(t, env)
    const session = await runtime.createSession({ cwd: dir, workspaceRoots: [dir, '/repos/api'] })
    const restarted = await restart()
    const read = await restarted.readSession(session.id, { workspaceRoots: [dir, '/repos/web', '/repos/api'] })
    assert.equal(read.id, session.id)
    assert.deepEqual(read.settings?.workspaceRoots, [dir, '/repos/web', '/repos/api'], 'the read says what it was told')
    assert.deepEqual(await held(session.id), ['/repos/web', '/repos/api'])
    // The same folders in another order, the working folder repeated and spelled apart: the same list.
    const opened = await restarted.resumeSession(session.id, { workspaceRoots: ['/repos/api', dir, '/repos/web', '/repos/api'] })
    assert.equal(opened.id, session.id)
    assert.deepEqual(opened.settings().workspaceRoots, [dir, '/repos/web', '/repos/api'])
    assert.deepEqual(await sent(log), [['session/new', ['/repos/api']], [verb, ['/repos/web', '/repos/api']]])
    assert.deepEqual(await held(session.id), ['/repos/web', '/repos/api'])
    // And the handle is the conversation's now: it is handed back by the next open, which sends nothing more.
    assert.equal(await restarted.resumeSession(session.id, { workspaceRoots: [dir, '/repos/web', '/repos/api'] }), opened)
    assert.equal((await opens(log)).length, 2)
  })

  test(`an open that follows a read that named none takes the handle over when it names none: ${verb} is sent once`, async t => {
    const { dir, log, runtime, restart, held } = await rig(t, env)
    const session = await runtime.createSession({ cwd: dir, workspaceRoots: [dir, '/repos/api'] })
    const restarted = await restart()
    await restarted.readSession(session.id, { workspaceRoots: [dir] })
    const opened = await restarted.resumeSession(session.id, { workspaceRoots: [] })
    assert.equal(opened.settings().workspaceRoots, undefined)
    assert.deepEqual(await sent(log), [['session/new', ['/repos/api']], [verb, []]])
    assert.deepEqual(await held(session.id), [])
    // A read that was given no options names none, and an open that names none takes it over as well.
    const other = await restarted.createSession({ cwd: dir })
    const again = await restart()
    await again.readSession(other.id)
    await again.resumeSession(other.id)
    assert.deepEqual((await sent(log)).slice(-2), [['session/new', []], [verb, []]])
  })

  test(`an open that follows a read that named other folders loads it again with ${verb}, naming its own, which the agent holds and not the read's`, async t => {
    const { dir, log, runtime, restart, held } = await rig(t, env)
    const session = await runtime.createSession({ cwd: dir, workspaceRoots: [dir, '/repos/api'] })
    const restarted = await restart()
    await restarted.readSession(session.id, { workspaceRoots: [dir, '/repos/api'] })
    assert.deepEqual(await held(session.id), ['/repos/api'])
    const named = await restarted.resumeSession(session.id, { workspaceRoots: [dir, '/repos/web'] })
    assert.deepEqual(named.settings().workspaceRoots, [dir, '/repos/web'])
    assert.deepEqual(await sent(log), [['session/new', ['/repos/api']], [verb, ['/repos/api']], [verb, ['/repos/web']]])
    assert.deepEqual(await held(session.id), ['/repos/web'])
    // The handle is the conversation's now: opening it again is handed it back, and sends nothing more.
    assert.equal(await restarted.resumeSession(session.id, { workspaceRoots: [dir, '/repos/web'] }), named)
    assert.equal((await opens(log)).length, 3)
    // A read that named folders, opened with none: the agent is told it holds none, though the read gave it some.
    const other = await restarted.createSession({ cwd: dir, workspaceRoots: [dir, '/repos/docs'] })
    const again = await restart()
    await again.readSession(other.id, { workspaceRoots: [dir, '/repos/docs'] })
    const none = await again.resumeSession(other.id, { workspaceRoots: [dir] })
    assert.equal(none.settings().workspaceRoots, undefined)
    assert.deepEqual((await sent(log)).slice(-3), [['session/new', ['/repos/docs']], [verb, ['/repos/docs']], [verb, []]])
    assert.deepEqual(await held(other.id), [])
    // And one that named none, opened with folders.
    const third = await again.createSession({ cwd: dir })
    const last = await restart()
    await last.readSession(third.id)
    await last.resumeSession(third.id, { workspaceRoots: [dir, '/repos/docs'] })
    assert.deepEqual((await sent(log)).slice(-3), [['session/new', []], [verb, []], [verb, ['/repos/docs']]])
    assert.deepEqual(await held(third.id), ['/repos/docs'])
  })
}

// Nothing was said to an agent that does not take folders, so there is nothing to say again: the handle is taken over.
test('an open that follows a read of the conversation takes the handle over when the agent does not take folders', async t => {
  const { dir, log, runtime, restart } = await rig(t)
  const session = await runtime.createSession({ cwd: dir })
  const restarted = await restart()
  const read = await restarted.readSession(session.id, { workspaceRoots: [dir, '/repos/api'] })
  assert.equal(read.id, session.id)
  await restarted.resumeSession(session.id, { workspaceRoots: [dir, '/repos/web'] })
  assert.deepEqual(await sent(log), [['session/new', null], ['session/load', null]])
})

test('reading a conversation carries the list it is given, and the load a branch is made from carries the source\'s own list', async t => {
  const { dir, log, runtime, restart, held } = await rig(t, { FAKE_ACP_ADDITIONAL_DIRECTORIES: '1', FAKE_ACP_FORK: '1' })
  const session = await runtime.createSession({ cwd: dir, workspaceRoots: [dir, '/repos/api'] })
  const restarted = await restart()
  const read = await restarted.readSession(session.id, { workspaceRoots: [dir, '/repos/api'] })
  assert.equal(read.id, session.id)
  assert.deepEqual(await sent(log), [['session/new', ['/repos/api']], ['session/load', ['/repos/api']]])
  assert.deepEqual(await held(session.id), ['/repos/api'])
  // A branch of a conversation that is not open is made from it loaded with the folders it holds, which are its own, and
  // is itself told the folders it is asked for, which need not be them.
  const again = await restart()
  const fork = await again.forkSession(session.id, { workspaceRoots: [dir, '/repos/web'] }, { workspaceRoots: [dir, '/repos/api'] })
  assert.deepEqual(fork.settings().workspaceRoots, [dir, '/repos/web'])
  assert.deepEqual((await sent(log)).slice(-2), [['session/load', ['/repos/api']], ['session/fork', ['/repos/web']]])
  assert.deepEqual(await held(session.id), ['/repos/api'])
  assert.deepEqual(await held(fork.id), ['/repos/web'])
  // A source the caller names no folders of is loaded holding none.
  const last = await restart()
  await last.forkSession(session.id, { workspaceRoots: [dir, '/repos/web'] })
  assert.deepEqual((await sent(log)).slice(-2), [['session/load', []], ['session/fork', ['/repos/web']]])
})

test('a fork is sent the extra directories it is asked for, and reports its folders working folder first', async t => {
  const { dir, log, runtime, held } = await rig(t, { FAKE_ACP_ADDITIONAL_DIRECTORIES: '1', FAKE_ACP_FORK: '1' })
  const source = await runtime.createSession({ cwd: dir })
  // A branch is opened like any conversation: what it is asked to hold is what the agent is sent, the working folder
  // and a folder named twice not among it, and what it reports is what the agent was sent.
  const fork = await runtime.forkSession(source.id, { workspaceRoots: ['/repos/web', dir, '/repos/api', '/repos/web'] })
  assert.notEqual(fork.id, source.id)
  assert.deepEqual(fork.settings().workspaceRoots, [dir, '/repos/web', '/repos/api'])
  assert.deepEqual(await sent(log), [['session/new', []], ['session/fork', ['/repos/web', '/repos/api']]])
  assert.deepEqual(await held(fork.id), ['/repos/web', '/repos/api'])
  // The source was not changed by it: it was sent none and holds none.
  assert.equal(source.settings().workspaceRoots, undefined)
  assert.deepEqual(await held(source.id), [])
})

test('a fork is sent no additional directories by an agent that did not say it takes them', async t => {
  const { dir, log, runtime } = await rig(t, { FAKE_ACP_FORK: '1' })
  assert.notEqual(runtime.info.capabilities.workspaceRoots, true)
  const source = await runtime.createSession({ cwd: dir })
  const fork = await runtime.forkSession(source.id, { workspaceRoots: [dir, '/repos/api'] })
  // Never reported either: the branch was not given the folder, so it does not say it holds it.
  assert.equal(fork.settings().workspaceRoots, undefined)
  assert.deepEqual(await sent(log), [['session/new', null], ['session/fork', null]])
})

test('where a fork is asked for nothing beyond the working folder an empty list is sent and nothing is reported, and so is it where none was named', async t => {
  const { dir, log, runtime, held } = await rig(t, { FAKE_ACP_ADDITIONAL_DIRECTORIES: '1', FAKE_ACP_FORK: '1' })
  const source = await runtime.createSession({ cwd: dir, workspaceRoots: [dir, '/repos/api'] })
  const alone = await runtime.forkSession(source.id, { workspaceRoots: [dir] })
  const empty = await runtime.forkSession(source.id, { workspaceRoots: [] })
  const none = await runtime.forkSession(source.id)
  assert.deepEqual((await sent(log)).slice(1), [['session/fork', []], ['session/fork', []], ['session/fork', []]])
  // A branch of a conversation that holds folders holds none of them unless it is told: the agent was sent none.
  for (const fork of [alone, empty, none]) {
    assert.equal(fork.settings().workspaceRoots, undefined)
    assert.deepEqual(await held(fork.id), [])
  }
})

for (const resumeOnly of [false, true]) {
  const verb = resumeOnly ? 'session/resume' : 'session/load'
  test(`a stop that closes a conversation and opens it again with ${verb} sends its extra directories again`, async t => {
    const subagents = await mkdtemp(join(tmpdir(), 'hd-acp-dirs-subagents-'))
    const pids = join(subagents, 'subagents.txt')
    const { dir, log, runtime, held } = await rig(t, {
      FAKE_ACP_ADDITIONAL_DIRECTORIES: '1', FAKE_ACP_SUBAGENTS: pids, ...(resumeOnly ? { FAKE_ACP_RESUME_ONLY: '1' } : {}),
    }, { cancelLeavesSubagents: true })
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
    const session = await runtime.createSession({ cwd: dir, workspaceRoots: [dir, '/repos/api'] })
    await session.send([{ type: 'text', text: 'start a subagent' }])
    await until(() => events.some(event => JSON.stringify(event).includes('subagent still working')))
    await session.interrupt()
    // The same conversation, opened again in place on the same handle: it is given the folders it was given before, and
    // the agent holds them, which it would not had the reopen named none.
    assert.deepEqual(await sent(log), [['session/new', ['/repos/api']], [verb, ['/repos/api']]])
    assert.deepEqual(session.settings().workspaceRoots, [dir, '/repos/api'])
    assert.deepEqual(await held(session.id), ['/repos/api'])
  })
}

test('every open an agent that takes folders is sent names the list, the helper\'s own included', async t => {
  const { dir, log, runtime } = await rig(t, { FAKE_ACP_ADDITIONAL_DIRECTORIES: '1', FAKE_ACP_FORK: '1' })
  // The runtime's own draft probe, which reads what the agent offers, is a session it opens like any other.
  await runtime.defaultSessionOptions?.(dir, {})
  const session = await runtime.createSession({ cwd: dir })
  await runtime.forkSession(session.id)
  await session.close()
  await runtime.resumeSession(session.id)
  for (const open of await opens(log)) assert.ok(Array.isArray(open.additionalDirectories), `${open.method} names the list it holds`)
  // The probe and the conversation: two new sessions, which is what makes the first a case of its own.
  assert.equal((await opens(log)).filter(open => open.method === 'session/new').length, 2, 'the probe opened a session of its own')
})
