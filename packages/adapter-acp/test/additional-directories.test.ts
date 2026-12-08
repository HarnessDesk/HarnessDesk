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
 * A caller that names its folders and leaves none beyond the working one has said something an agent that keeps what it
 * was told needs to hear: it is how a repository that was unlinked is taken back. So the list is sent, empty, wherever
 * the caller named folders; where it named none, the field is left out and the agent goes on with what it holds.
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
 * of the runtime's.
 */
const rig = async (t: TestContext, env: Readonly<Record<string, string>> = {}, config: Partial<AcpAgentConfig> = {}) => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-acp-dirs-'))
  const log = join(dir, 'opens.jsonl')
  const runtime = new AcpRuntime({
    id: 'fake-acp', name: 'Fake', command: process.execPath, args: [FAKE],
    env: { FAKE_ACP_STORE: join(dir, 'store.json'), FAKE_ACP_STORE_DRAFTS: '1', FAKE_ACP_OPENS: log, ...env },
    ...config,
  })
  // The agent goes before the folder it writes in.
  t.after(async () => {
    await runtime.dispose()
    await rm(dir, { recursive: true, force: true })
  })
  await runtime.start()
  return { dir, log, runtime }
}

test('extra roots reach the agent on new and load when it advertises additional directories', async t => {
  const { dir, log, runtime } = await rig(t, { FAKE_ACP_ADDITIONAL_DIRECTORIES: '1' })
  assert.equal(runtime.info.capabilities.workspaceRoots, true)
  const session = await runtime.createSession({ cwd: dir, workspaceRoots: [dir, '/repos/api'] })
  assert.deepEqual(session.settings().workspaceRoots, [dir, '/repos/api'])
  await session.close()
  const reopened = await runtime.resumeSession(session.id, { workspaceRoots: [dir, '/repos/api'] })
  assert.notEqual(reopened, session, 'the closed handle was let go and a new one opened')
  assert.deepEqual(reopened.settings().workspaceRoots, [dir, '/repos/api'])
  assert.deepEqual(await sent(log), [['session/new', ['/repos/api']], ['session/load', ['/repos/api']]])
})

test('extra roots reach an agent that restores a conversation with session/resume alone', async t => {
  const { dir, log, runtime } = await rig(t, { FAKE_ACP_ADDITIONAL_DIRECTORIES: '1', FAKE_ACP_RESUME_ONLY: '1' })
  const session = await runtime.createSession({ cwd: dir, workspaceRoots: [dir, '/repos/api', '/repos/web'] })
  await session.close()
  const reopened = await runtime.resumeSession(session.id, { workspaceRoots: [dir, '/repos/api', '/repos/web'] })
  assert.deepEqual(reopened.settings().workspaceRoots, [dir, '/repos/api', '/repos/web'])
  assert.deepEqual(await sent(log), [['session/new', ['/repos/api', '/repos/web']], ['session/resume', ['/repos/api', '/repos/web']]])
})

test('an agent without the capability gets no additional directories and reports no workspaceRoots capability', async t => {
  const { dir, log, runtime } = await rig(t)
  assert.notEqual(runtime.info.capabilities.workspaceRoots, true)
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

test('where nothing is left beyond the working folder an empty list is sent and nothing is reported, and where none was named the field is left out', async t => {
  const { dir, log, runtime } = await rig(t, { FAKE_ACP_ADDITIONAL_DIRECTORIES: '1' })
  const alone = await runtime.createSession({ cwd: dir, workspaceRoots: [dir] })
  const empty = await runtime.createSession({ cwd: dir, workspaceRoots: [] })
  const none = await runtime.createSession({ cwd: dir })
  // A list that is empty is a list: the caller named its folders and none is left. A list that is absent is not.
  assert.deepEqual(await sent(log), [['session/new', []], ['session/new', []], ['session/new', null]])
  // The conversation reports the folders it holds beyond its own, and an empty list holds none.
  for (const session of [alone, empty, none]) assert.equal(session.settings().workspaceRoots, undefined)
  // A conversation opened again with none named is not said to hold the folders it was once given: it was sent none.
  const holding = await runtime.createSession({ cwd: dir, workspaceRoots: [dir, '/repos/api'] })
  await holding.close()
  const reopened = await runtime.resumeSession(holding.id)
  assert.equal(reopened.settings().workspaceRoots, undefined)
  assert.deepEqual((await sent(log)).slice(-2), [['session/new', ['/repos/api']], ['session/load', null]])
})

// How a repository that was unlinked is taken back from an agent that keeps what it was told: the open names the
// folders it is to hold, which is the working folder alone, and says so with an empty list.
for (const resumeOnly of [false, true]) {
  const verb = resumeOnly ? 'session/resume' : 'session/load'
  test(`a reopen with ${verb} that names only the working folder sends an empty list, and one that names none sends no field`, async t => {
    const { dir, log, runtime } = await rig(t, { FAKE_ACP_ADDITIONAL_DIRECTORIES: '1', ...(resumeOnly ? { FAKE_ACP_RESUME_ONLY: '1' } : {}) })
    const session = await runtime.createSession({ cwd: dir, workspaceRoots: [dir, '/repos/api'] })
    await session.close()
    const taken = await runtime.resumeSession(session.id, { workspaceRoots: [dir] })
    assert.equal(taken.settings().workspaceRoots, undefined, 'it holds none now, and says so by saying nothing')
    await taken.close()
    const unnamed = await runtime.resumeSession(session.id)
    assert.equal(unnamed.settings().workspaceRoots, undefined)
    assert.deepEqual(await sent(log), [['session/new', ['/repos/api']], [verb, []], [verb, null]])
  })
}

test('a fork is sent the extra directories it is asked for, and reports its folders working folder first', async t => {
  const { dir, log, runtime } = await rig(t, { FAKE_ACP_ADDITIONAL_DIRECTORIES: '1', FAKE_ACP_FORK: '1' })
  const source = await runtime.createSession({ cwd: dir })
  // A branch is opened like any conversation: what it is asked to hold is what the agent is sent, the working folder
  // and a folder named twice not among it, and what it reports is what the agent was sent.
  const fork = await runtime.forkSession(source.id, { workspaceRoots: ['/repos/web', dir, '/repos/api', '/repos/web'] })
  assert.notEqual(fork.id, source.id)
  assert.deepEqual(fork.settings().workspaceRoots, [dir, '/repos/web', '/repos/api'])
  assert.deepEqual(await sent(log), [['session/new', null], ['session/fork', ['/repos/web', '/repos/api']]])
  // The source was not changed by it: it was sent none and holds none.
  assert.equal(source.settings().workspaceRoots, undefined)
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

test('where a fork is asked for nothing beyond the working folder an empty list is sent and nothing is reported, and where none was named the field is left out', async t => {
  const { dir, log, runtime } = await rig(t, { FAKE_ACP_ADDITIONAL_DIRECTORIES: '1', FAKE_ACP_FORK: '1' })
  const source = await runtime.createSession({ cwd: dir, workspaceRoots: [dir, '/repos/api'] })
  const alone = await runtime.forkSession(source.id, { workspaceRoots: [dir] })
  const empty = await runtime.forkSession(source.id, { workspaceRoots: [] })
  const none = await runtime.forkSession(source.id)
  assert.deepEqual((await sent(log)).slice(1), [['session/fork', []], ['session/fork', []], ['session/fork', null]])
  // A branch of a conversation that holds folders holds none of them unless it is told: the agent was sent none.
  for (const fork of [alone, empty, none]) assert.equal(fork.settings().workspaceRoots, undefined)
})

for (const resumeOnly of [false, true]) {
  const verb = resumeOnly ? 'session/resume' : 'session/load'
  test(`a stop that closes a conversation and opens it again with ${verb} sends its extra directories again`, async t => {
    const subagents = await mkdtemp(join(tmpdir(), 'hd-acp-dirs-subagents-'))
    const pids = join(subagents, 'subagents.txt')
    const { dir, log, runtime } = await rig(t, {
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
    // The same conversation, opened again in place on the same handle: it is given the folders it was given before.
    assert.deepEqual(await sent(log), [['session/new', ['/repos/api']], [verb, ['/repos/api']]])
    assert.deepEqual(session.settings().workspaceRoots, [dir, '/repos/api'])
  })
}
