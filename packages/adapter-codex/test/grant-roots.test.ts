import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

import { deskContextContent, wrapContext, type AgentEvent, type AgentSession, type UserContent } from '@harnessdesk/protocol'

import { CodexRuntime } from '../src/index.js'
import { CODEX_CEILINGS, CODEX_GRANT_CONTROLS, stateFromStartResponse, writeRootsReadback, type Catalog } from '../src/mapping/options.js'
import { testProcessEnv } from './fixtures/test-process-env.js'

/**
 * Which folders a Codex thread may change, as the thread tells it and as Codex reports it.
 *
 * Codex takes a thread's folders only with a turn, and reports the sandbox it keeps (while no profile is active) and no folders
 * of its own. So the folders told to a thread are read back as taken only once a turn has carried them, and what is read back
 * is the sandbox. These run the real adapter over its scripted fake, which completes a turn the moment it starts one.
 */

const FAKE = fileURLToPath(new URL('./fixtures/fake-codex.mjs', import.meta.url))

const typed = (text: string): UserContent[] => [{ type: 'text', text }]

/** A Codex whose fake keeps a real folder as its workspace, and a second folder to tell it of: a hold reads each one on the disk. */
const rig = async (t: TestContext, env: Record<string, string> = {}) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'hd-codex-grant-roots-')))
  const work = join(dir, 'work')
  const extra = join(dir, 'extra')
  mkdirSync(work)
  mkdirSync(extra)
  const runtime = new CodexRuntime({
    binaryPath: FAKE,
    clientName: 'harnessdesk-test',
    env: testProcessEnv({ OPENAI_BASE_URL: '', OPENAI_API_BASE: '', FAKE_CODEX_WORKSPACE: work, FAKE_CODEX_COMPLETE_ON_START: '1', ...env }),
  })
  const events: AgentEvent[] = []
  runtime.subscribe((event) => events.push(event))
  t.after(async () => {
    await runtime.dispose()
    await rm(dir, { recursive: true, force: true })
  })
  return { runtime, events, work, extra }
}

/** The parameters of every `turn/start` the session writes to the app-server while the test runs. */
const turnStarts = (session: AgentSession, t: TestContext): Record<string, unknown>[] => {
  const server = (session as unknown as { deps: { server: { request: (method: string, ...rest: unknown[]) => Promise<unknown> } } }).deps.server
  const original = server.request
  const seen: Record<string, unknown>[] = []
  server.request = function (this: unknown, method: string, ...rest: unknown[]) {
    if (method === 'turn/start') seen.push(rest[0] as Record<string, unknown>)
    return original.call(this, method, ...rest)
  }
  t.after(() => { server.request = original })
  return seen
}

/**
 * The parameters of every `turn/start` the session writes to the app-server. The first `lose` of them are never taken: the app-server
 * does not start those turns, and `whileLosing` runs as each one is refused.
 */
const turnStartsLosing = (session: AgentSession, t: TestContext, lose: number, whileLosing?: () => Promise<void>): Record<string, unknown>[] => {
  const server = (session as unknown as { deps: { server: { request: (method: string, ...rest: unknown[]) => Promise<unknown> } } }).deps.server
  const original = server.request
  const seen: Record<string, unknown>[] = []
  server.request = async function (this: unknown, method: string, ...rest: unknown[]) {
    if (method === 'turn/start') {
      seen.push(rest[0] as Record<string, unknown>)
      if (seen.length <= lose) {
        await whileLosing?.()
        throw new Error('the app-server did not start the turn')
      }
    }
    return original.call(this, method, ...rest)
  }
  t.after(() => { server.request = original })
  return seen
}

const completed = (events: readonly AgentEvent[]): number => events.filter((event) => event.type === 'turn/completed').length
const until = async (condition: () => boolean, what: string): Promise<void> => {
  const deadline = Date.now() + 5_000
  while (!condition()) {
    assert.ok(Date.now() < deadline, `timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

const KEPT = (work: string) => ({ roots: [work], temporary: true, helpers: 'none', why: null })

test('a Codex that has come up names how it holds a write list, with its ceilings; one that has not claims neither', async (t) => {
  const { runtime } = await rig(t)
  assert.equal(runtime.info.grantControls, undefined, 'nothing is claimed of an agent that has not answered')
  assert.equal(runtime.info.ceilings, undefined)
  await runtime.start()
  assert.deepEqual(runtime.info.grantControls, CODEX_GRANT_CONTROLS)
  assert.deepEqual(runtime.info.ceilings, CODEX_CEILINGS, 'and what it claimed of its ceilings is as it was')
})

test('holding an edit seat or its write folders overrides Never ask and reads back Agent decides', async (t) => {
  const { runtime, work } = await rig(t)
  await runtime.start()
  for (const control of [runtime.info.ceilings!.edit!, runtime.info.grantControls!.write!]) {
    const session = await runtime.createSession({ cwd: work, options: { approvals: 'never' } })
    assert.equal(session.options().find((option) => option.id === 'approvals')?.currentValue, 'never')
    for (const setting of control.settings) await session.setOption(setting.option, setting.value)
    assert.equal(session.options().find((option) => option.id === 'approvals')?.currentValue, 'on-request')
  }
})

test('an explicitly full-access brief keeps Full access and Never ask through its turn', async (t) => {
  const { runtime, events, work } = await rig(t)
  await runtime.start()
  const session = await runtime.createSession({ cwd: work })
  for (const setting of runtime.info.briefModes!.full!.settings) await session.setOption(setting.option, setting.value)
  await session.send(typed('Describe the layout'))
  await until(() => completed(events) === 1, 'the full-access turn')
  assert.equal(session.options().find((option) => option.id === 'permissions')?.currentValue, ':danger-full-access')
  assert.equal(session.options().find((option) => option.id === 'approvals')?.currentValue, 'never')
})

test('the folders a thread is told ride on its next turn alone, and are read back as taken once a turn has carried them', async (t) => {
  const { runtime, events, work, extra } = await rig(t)
  await runtime.start()
  const session = await runtime.createSession({ cwd: work })
  const starts = turnStarts(session, t)
  assert.deepEqual(await session.writeRoots!(), KEPT(work), 'a thread nothing was told reads back the sandbox Codex keeps: the working folder')

  await session.updateSettings({ workspaceRoots: [work, extra] })
  const queued = await session.writeRoots!()
  assert.match(queued.why ?? '', /next turn/, 'the folders are taken with a turn, so until then they are asked')
  assert.deepEqual(queued.roots, [])
  assert.deepEqual(session.settings().workspaceRoots, [work, extra], 'what the thread reports of its folders is what it was told')

  await session.send(typed('Describe the layout'))
  await until(() => completed(events) === 1, 'the turn that carries the folders')
  assert.deepEqual(starts.map((start) => start['runtimeWorkspaceRoots']), [[work, extra]], 'the turn carried them')
  assert.deepEqual(await session.writeRoots!(), KEPT(work), 'and they are read back from the sandbox once it has')

  await session.send(typed('And once more'))
  await until(() => completed(events) === 2, 'the next turn')
  assert.deepEqual(starts.map((start) => start['runtimeWorkspaceRoots']), [[work, extra], undefined], 'which no other turn carries again')
})

test('a thread nothing was told its folders is untouched: none ride on its turns, and none are waiting', async (t) => {
  const { runtime, events, work } = await rig(t)
  await runtime.start()
  const session = await runtime.createSession({ cwd: work })
  const starts = turnStarts(session, t)
  await session.send(typed('Describe the layout'))
  await until(() => completed(events) === 1, 'the turn')
  assert.deepEqual(starts.map((start) => start['runtimeWorkspaceRoots']), [undefined])
  assert.deepEqual(await session.writeRoots!(), KEPT(work))
})

test('a thread under a permission profile asks: Codex reports no folders for one, whatever it was told', async (t) => {
  const { runtime, events, work, extra } = await rig(t)
  await runtime.start()
  const session = await runtime.createSession({ cwd: work })
  await session.setOption('permissions', ':workspace')
  await session.updateSettings({ workspaceRoots: [work, extra] })
  await session.send(typed('Describe the layout'))
  await until(() => completed(events) === 1, 'the turn')
  const read = await session.writeRoots!()
  assert.match(read.why ?? '', /permission profile/)
  assert.deepEqual(read.roots, [], 'a profile is asked, and no folders are claimed for it')
})

test('folders told to a thread whose turn was lost are still waiting: they are asked, ride on the next turn, and are read back as taken once it has carried them', async (t) => {
  const { runtime, events, work, extra } = await rig(t)
  await runtime.start()
  const session = await runtime.createSession({ cwd: work })
  const starts = turnStartsLosing(session, t, 1)
  await session.updateSettings({ workspaceRoots: [work, extra] })
  await assert.rejects(session.send(typed('Describe the layout')), /did not start the turn/)

  // The app-server never had them, and what the thread reports of its folders is what it was told: neither is a reading of them.
  const waiting = await session.writeRoots!()
  assert.match(waiting.why ?? '', /next turn/, 'they still wait for a turn')
  assert.equal(waiting.queued, true, 'and it is said outright')
  assert.deepEqual(waiting.roots, [])
  assert.deepEqual(session.settings().workspaceRoots, [work, extra])

  await session.send(typed('And once more'))
  await until(() => completed(events) === 1, 'the turn that carries the folders')
  assert.deepEqual(starts.map((start) => start['runtimeWorkspaceRoots']), [[work, extra], [work, extra]], 'the turn that was lost was to carry them, and the next one did')
  assert.deepEqual(await session.writeRoots!(), KEPT(work), 'and they are read back from the sandbox once it has')

  await session.send(typed('And one more'))
  await until(() => completed(events) === 2, 'the turn after it')
  assert.deepEqual(starts.map((start) => start['runtimeWorkspaceRoots']), [[work, extra], [work, extra], undefined], 'which no other turn carries again')
})

test('folders told while the turn that was to carry the last were being lost are the ones that ride on the next turn', async (t) => {
  const { runtime, events, work, extra } = await rig(t)
  await runtime.start()
  const session = await runtime.createSession({ cwd: work })
  const starts = turnStartsLosing(session, t, 1, () => session.updateSettings({ workspaceRoots: [work] }))
  await session.updateSettings({ workspaceRoots: [work, extra] })
  await assert.rejects(session.send(typed('Describe the layout')), /did not start the turn/)
  assert.deepEqual(session.settings().workspaceRoots, [work], 'the thread reports the newer list')
  const waiting = await session.writeRoots!()
  assert.match(waiting.why ?? '', /next turn/, 'and it waits')
  assert.equal(waiting.queued, true)

  await session.send(typed('And once more'))
  await until(() => completed(events) === 1, 'the turn that carries the folders')
  assert.deepEqual(starts.map((start) => start['runtimeWorkspaceRoots']), [[work, extra], [work]], 'the newer list rides on it, never the one it replaced')
})

test('a message whose turn was lost did not open the conversation, and the one that does names it', async (t) => {
  const { runtime, events, work } = await rig(t)
  await runtime.start()
  const titles = () => events.flatMap((event) => event.type === 'session/title' ? [event.title] : [])
  const asked = (text: string) => [deskContextContent(wrapContext('Git', 'on branch main')), ...typed(text)]

  const session = await runtime.createSession({ cwd: work })
  turnStartsLosing(session, t, 1)
  await assert.rejects(session.send(asked('Describe the layout')), /did not start the turn/)
  await session.send(asked('Describe the tests'))
  await until(() => completed(events) === 1, 'the turn that opens it')
  assert.equal(titles().at(-1), 'Describe the tests')
  await session.send(asked('And the docs'))
  await until(() => completed(events) === 2, 'the turn after it')
  assert.equal(titles().at(-1), 'Describe the tests', 'which names nothing again')
})

test('a message whose turn was lost does not leave its name on a conversation that a plain message opens', async (t) => {
  const { runtime, events, work } = await rig(t)
  await runtime.start()
  const title = () => events.flatMap((event) => event.type === 'session/title' ? [event.title] : []).at(-1)
  const session = await runtime.createSession({ cwd: work })
  turnStartsLosing(session, t, 1)
  await assert.rejects(session.send([deskContextContent(wrapContext('Git', 'on branch main')), ...typed('Describe the layout')]), /did not start the turn/)
  await until(() => title() === 'Describe the layout', 'the name that went out just before the turn that was lost')
  await session.send(typed('Describe the tests'))
  await until(() => completed(events) === 1, 'the turn that opens it')
  assert.equal(title(), 'Describe the tests')
})

test('a message stopped before its turn is asked for names nothing, and the one that opens the conversation does', async (t) => {
  const { runtime, events, work } = await rig(t)
  await runtime.start()
  const titles = () => events.flatMap((event) => event.type === 'session/title' ? [event.title] : [])
  const asked = (text: string) => [deskContextContent(wrapContext('Git', 'on branch main')), ...typed(text)]
  const session = await runtime.createSession({ cwd: work })
  const starts = turnStarts(session, t)
  const stop = new AbortController()
  const sending = session.send(asked('Describe the layout'), { signal: stop.signal })
  stop.abort(new Error('stopped by the person'))
  await assert.rejects(sending, /stopped by the person/)
  assert.equal(starts.length, 0, 'no turn was asked for')
  await session.send(asked('Describe the tests'))
  await until(() => completed(events) === 1, 'the turn that opens it')
  assert.ok(!titles().includes('Describe the layout'), 'the stopped message never named it')
  assert.equal(titles().at(-1), 'Describe the tests')
})

test('a name given while a turn was being lost is the last word', async (t) => {
  const { runtime, events, work } = await rig(t)
  await runtime.start()
  const session = await runtime.createSession({ cwd: work })
  turnStartsLosing(session, t, 1, () => session.setTitle('My name for it'))
  await assert.rejects(session.send([deskContextContent(wrapContext('Git', 'on branch main')), ...typed('Describe the layout')]), /did not start the turn/)
  await session.send([deskContextContent(wrapContext('Git', 'on branch main')), ...typed('Describe the tests')])
  await until(() => completed(events) === 1, 'the turn that opens it')
  assert.equal(events.flatMap((event) => event.type === 'session/title' ? [event.title] : []).at(-1), 'My name for it')
})

const started = (over: Partial<Parameters<typeof stateFromStartResponse>[0]> = {}) => stateFromStartResponse({
  cwd: '/w', runtimeWorkspaceRoots: ['/w'], model: 'gpt-6.2-sol', modelProvider: 'openai', serviceTier: null,
  approvalPolicy: 'on-request', approvalsReviewer: 'user',
  sandbox: { type: 'workspaceWrite', writableRoots: ['/w/extra'], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: true },
  activePermissionProfile: null, reasoningEffort: null, ...over,
})
const single = { models: [{ id: 'gpt-6.2-sol', multiAgentVersion: null }] } as unknown as Pick<Catalog, 'models'>

test('only a list that waits for a turn says so outright: no other reason a list is asked for does, and a reading of the sandbox says nothing of waiting', () => {
  assert.equal(writeRootsReadback(started(), single, true).queued, true)
  const otherwise = [
    writeRootsReadback(started({ activePermissionProfile: { id: ':workspace' } as never }), single, false),
    writeRootsReadback(started({ approvalsReviewer: 'auto_review' as never }), single, false),
    writeRootsReadback(started({ approvalPolicy: 'never' }), single, false),
    writeRootsReadback(started({ sandbox: { type: 'dangerFullAccess' } }), single, false),
  ]
  for (const read of otherwise) assert.notEqual(read.queued, true, `${read.why} is not a list that waits for a turn`)
  assert.equal(writeRootsReadback(started(), single, false).queued, undefined)
})

test('no reason a list is asked for names the agent: the reasons are shown to a person, and the interface names no agent', () => {
  const asked = {
    waiting: writeRootsReadback(started(), single, true),
    profile: writeRootsReadback(started({ activePermissionProfile: { id: ':workspace' } as never }), single, false),
    reviewer: writeRootsReadback(started({ approvalsReviewer: 'auto_review' as never }), single, false),
    never: writeRootsReadback(started({ approvalPolicy: 'never' }), single, false),
    anyFolder: writeRootsReadback(started({ sandbox: { type: 'dangerFullAccess' } }), single, false),
  }
  for (const [name, read] of Object.entries(asked)) {
    assert.ok(read.why, `${name} says why`)
    assert.doesNotMatch(read.why, /codex|openai|claude|cursor/i, `${name} names no agent`)
  }
})
