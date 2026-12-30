import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  isNoticeTurn,
  runtimeId,
  SessionArchivedError,
  sessionId,
  type Page,
  type Session,
  type SessionDeletion,
  type SessionSummary,
} from '@harnessdesk/protocol'

import { Host, Logger, StateStore, serve, type RunningServer } from '../src/index.js'
import { SessionArchive } from '../src/archive.js'
import { FakeRuntime, type FakeSession } from './fixtures/fake-runtime.js'
import { Client } from './fixtures/harness.js'

/**
 * Archiving and deleting, from the wire down.
 *
 * The property that matters: *every* agent can archive, whether or not it has
 * an archive. A runtime that keeps one is asked; a runtime that does not gets
 * the host's own mark, and its listings are filtered by it. Nothing is ever
 * written down for a runtime that has its own — two archives disagreeing is
 * worse than one.
 */

const silent = new Logger('test', { level: 'error', console: false })

const summary = (id: string, cwd = '/w'): SessionSummary => ({
  id: sessionId(id),
  runtime: runtimeId('fake'),
  title: `session ${id}`,
  preview: null,
  cwd,
  status: { type: 'idle' },
  createdAt: 1,
  updatedAt: 2,
})

interface Rig {
  readonly host: Host
  readonly runtime: FakeRuntime
  readonly client: Client
  readonly server: RunningServer
  readonly stateDir: string
  close(): Promise<void>
}

const start = async (capabilities?: { archiveHistory?: boolean; deleteHistory?: false | 'trash' | 'erase'; resume?: boolean }, name?: string): Promise<Rig> => {
  const stateDir = await mkdtemp(join(tmpdir(), 'hd-archive-'))
  const runtime = new FakeRuntime({ ...(capabilities ? { capabilities } : {}), ...(name ? { name } : {}) })
  const host = new Host({
    logger: silent,
    state: new StateStore(join(stateDir, 'state.json')),
    version: '9.9.9',
  })
  host.register(runtime)
  await host.start()
  const server = await serve({ host, logger: silent, port: 0 })
  const client = await Client.connect(server)
  return {
    host,
    runtime,
    client,
    server,
    stateDir,
    close: async () => {
      client.close()
      await server.close()
      await host.dispose()
      await rm(stateDir, { recursive: true, force: true })
    },
  }
}

const list = (client: Client, archived?: 'only'): Promise<Page<SessionSummary>> =>
  client.call('session/list', {
    runtime: 'fake',
    ...(archived ? { archived } : {}),
  }) as Promise<Page<SessionSummary>>

test('an agent with no archive of its own still archives, and the host holds the mark', async () => {
  const rig = await start({ archiveHistory: false })
  try {
    rig.runtime.history.push(summary('a'), summary('b'))

    await rig.client.call('session/archive', { runtime: 'fake', sessionId: 'a', archived: true })

    const open = await list(rig.client)
    assert.deepEqual(open.data.map((row) => String(row.id)), ['b'])

    const archived = await list(rig.client, 'only')
    assert.deepEqual(archived.data.map((row) => String(row.id)), ['a'])
    // The flag is filled in, so a screen showing the archive does not have to
    // infer it from the fact that it asked.
    assert.equal(archived.data[0]?.archived, true)

    // The runtime was never asked: it has no archive, and being asked would
    // have thrown.
    assert.deepEqual([...rig.runtime.archived], [])

    // And it survives a restart, because it is on disk.
    const stored = JSON.parse(await readFile(join(rig.stateDir, 'archive.json'), 'utf8')) as {
      entries: readonly { runtime: string; sessionId: string }[]
    }
    assert.deepEqual(stored.entries.map((entry) => entry.sessionId), ['a'])
  } finally {
    await rig.close()
  }
})

test('unarchiving puts it straight back in the ordinary list', async () => {
  const rig = await start({ archiveHistory: false })
  try {
    rig.runtime.history.push(summary('a'))
    await rig.client.call('session/archive', { runtime: 'fake', sessionId: 'a', archived: true })
    assert.equal((await list(rig.client)).data.length, 0)

    await rig.client.call('session/archive', { runtime: 'fake', sessionId: 'a', archived: false })
    assert.deepEqual((await list(rig.client)).data.map((row) => String(row.id)), ['a'])
    assert.equal((await list(rig.client, 'only')).data.length, 0)
  } finally {
    await rig.close()
  }
})

test("an agent with its own archive is the authority, and nothing is written down here", async () => {
  const rig = await start({ archiveHistory: true })
  try {
    rig.runtime.history.push(summary('a'), summary('b'))

    await rig.client.call('session/archive', { runtime: 'fake', sessionId: 'a', archived: true })

    assert.deepEqual([...rig.runtime.archived], ['a'])
    assert.deepEqual((await list(rig.client)).data.map((row) => String(row.id)), ['b'])
    assert.deepEqual((await list(rig.client, 'only')).data.map((row) => String(row.id)), ['a'])

    // No shadow copy: the runtime's answer is the whole answer.
    await assert.rejects(readFile(join(rig.stateDir, 'archive.json'), 'utf8'))
  } finally {
    await rig.close()
  }
})

test('deleting reports what happened and clears the mark the host was holding', async () => {
  const rig = await start({ archiveHistory: false })
  try {
    rig.runtime.history.push(summary('a'))
    await rig.client.call('session/archive', { runtime: 'fake', sessionId: 'a', archived: true })

    const outcome = (await rig.client.call('session/delete', {
      runtime: 'fake',
      sessionId: 'a',
    })) as SessionDeletion
    assert.equal(outcome.disposition, 'trash')
    assert.deepEqual(rig.runtime.deleted, ['a'])

    // Gone from both sides. A mark left behind would hide the next session
    // that happened to be given the same id.
    assert.equal((await list(rig.client, 'only')).data.length, 0)
    const archive = new SessionArchive(join(rig.stateDir, 'archive.json'))
    await archive.load()
    assert.equal(archive.has(runtimeId('fake'), sessionId('a')), false)
  } finally {
    await rig.close()
  }
})

test('deleting tells every window to drop it, not only the one that asked', async () => {
  const rig = await start({ archiveHistory: false })
  // A second window, drawing the same conversation, that asked for nothing.
  const other = await Client.connect(rig.server)
  try {
    rig.runtime.history.push(summary('a'))
    await rig.client.call('session/delete', { runtime: 'fake', sessionId: 'a' })
    await other.until(
      () =>
        other.notifications.some(
          (one) =>
            'method' in one &&
            one.method === 'session/removed' &&
            String(one.params.runtime) === 'fake' &&
            String(one.params.sessionId) === 'a',
        ),
      2_000,
      'session/removed in the window that did not ask',
    )
  } finally {
    other.close()
    await rig.close()
  }
})

test('an agent that cannot delete is refused before anything is thrown away', async () => {
  // #102: the refusal named the runtime by its internal name.
  const rig = await start({ archiveHistory: false, deleteHistory: false }, 'fake-internal')
  try {
    rig.runtime.history.push(summary('a'))
    await assert.rejects(rig.client.call('session/delete', { runtime: 'fake', sessionId: 'a' }), (error: Error) => {
      assert.match(error.message, /Fake Runtime cannot move a stored conversation to the Trash/)
      assert.doesNotMatch(error.message, /fake-internal/)
      return true
    })
    assert.deepEqual(rig.runtime.deleted, [])
    assert.deepEqual((await list(rig.client)).data.map((row) => String(row.id)), ['a'])
  } finally {
    await rig.close()
  }
})

test('saved archive marks survive when the archive file cannot be read', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-archive-store-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'archive.json')
  const runtime = runtimeId('fake')
  const saved = sessionId('saved')
  const added = sessionId('added')
  const original = JSON.stringify({ version: 1, entries: [{ runtime, sessionId: saved, archivedAt: 123 }] }) + '\n'
  await writeFile(file, original)
  const realRead = fs.readFile
  let denied = true
  const read = t.mock.method(fs, 'readFile', async (...args: Parameters<typeof realRead>) => {
    if (denied && args[0] === file) throw Object.assign(new Error('Permission denied'), { code: 'EACCES' })
    return realRead(...args)
  })
  syncBuiltinESMExports()
  try {
    const archive = new SessionArchive(file)
    assert.equal(await archive.load(), false, 'an unreadable archive cannot confirm index marks')
    assert.equal(archive.count(runtime), 0)
    const failure = await archive.set(runtime, added, true).catch((error: unknown) => error)
    assert.equal(await realRead(file, 'utf8'), original)
    const message = { message: `HarnessDesk could not read ${file}. Give your user access to it, then try again.` }
    assert.equal((failure as Error | undefined)?.message, message.message)
    assert.equal(archive.has(runtime, added), false)

    denied = false
    assert.equal(await archive.load(), true, 'a successful retry can confirm index marks')
    assert.equal(archive.archivedAt(runtime, saved), 123)
    denied = true
    await assert.rejects(archive.forget(runtime, saved), message)
    assert.equal(await realRead(file, 'utf8'), original)
    denied = false
    await archive.set(runtime, added, true)
    const reopened = new SessionArchive(file)
    await reopened.load()
    assert.equal(reopened.archivedAt(runtime, saved), 123)
    assert.equal(reopened.has(runtime, added), true)
  } finally {
    read.mock.restore()
    syncBuiltinESMExports()
  }
})

test('an invalid archive file is put aside, and a mark made afterwards is saved', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-archive-store-'))
  try {
    const file = join(dir, 'archive.json')
    await writeFile(file, 'not json at all')

    const broken = new SessionArchive(file)
    await broken.load()
    assert.equal(broken.count(runtimeId('claude-code')), 0)

    const aside = (await readdir(dir)).filter(name => name.startsWith('archive.json.damaged-'))
    assert.equal(aside.length, 1)
    assert.equal(await readFile(join(dir, aside[0]!), 'utf8'), 'not json at all')
    await broken.set(runtimeId('claude-code'), sessionId('x'), true)
    // Setting the same mark twice is not two entries.
    await broken.set(runtimeId('claude-code'), sessionId('x'), true)

    const reopened = new SessionArchive(file)
    await reopened.load()
    assert.equal(reopened.has(runtimeId('claude-code'), sessionId('x')), true)
    assert.equal(reopened.count(runtimeId('claude-code')), 1)
    assert.equal(reopened.has(runtimeId('cursor'), sessionId('x')), false, 'ids are per agent')
    assert.notEqual(reopened.archivedAt(runtimeId('claude-code'), sessionId('x')), null)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('concurrent load calls both await reading and observe populated entries', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-archive-load-'))
  try {
    const file = join(dir, 'archive.json')
    const initial = {
      version: 1,
      entries: [
        { runtime: 'fake', sessionId: 's1', archivedAt: 123 },
        { runtime: 'fake', sessionId: 's2', archivedAt: 456 },
      ],
    }
    await writeFile(file, JSON.stringify(initial))

    const archive = new SessionArchive(file)
    let secondSawCount = -1
    const p1 = archive.load()
    const p2 = (async () => {
      await archive.load()
      secondSawCount = archive.count(runtimeId('fake'))
    })()

    await Promise.all([p1, p2])
    assert.equal(secondSawCount, 2, 'the concurrent load caller saw the populated archive entries')
    assert.equal(archive.has(runtimeId('fake'), sessionId('s1')), true)
    assert.equal(archive.has(runtimeId('fake'), sessionId('s2')), true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a write failure in session archive rejects the caller and does not poison subsequent writes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-archive-fail-'))
  try {
    const file = join(dir, 'archive.json')
    const archive = new SessionArchive(file)
    await archive.load()

    await chmod(dir, 0o500)
    await assert.rejects(archive.set(runtimeId('fake'), sessionId('s1'), true))
    assert.equal(archive.has(runtimeId('fake'), sessionId('s1')), false)

    await chmod(dir, 0o700)
    await assert.doesNotReject(archive.set(runtimeId('fake'), sessionId('s2'), true))
    assert.equal(archive.has(runtimeId('fake'), sessionId('s2')), true)

    // The control: a reloaded archive reads back the successfully written entry
    const reloaded = new SessionArchive(file)
    await reloaded.load()
    assert.equal(reloaded.has(runtimeId('fake'), sessionId('s2')), true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('session/archive wire call rejects when host archive cannot be persisted', async () => {
  const rig = await start({ archiveHistory: false })
  try {
    rig.runtime.history.push(summary('a'))
    // Obstruct persistence by placing a directory at archive.json path
    const archivePath = join(rig.stateDir, 'archive.json')
    await mkdir(archivePath)

    await assert.rejects(
      rig.client.call('session/archive', { runtime: 'fake', sessionId: 'a', archived: true }),
    )
  } finally {
    await rig.close()
  }
})



const until = async (check: () => boolean): Promise<void> => {
  const deadline = Date.now() + 3_000
  while (!check()) {
    assert.ok(Date.now() < deadline, 'the host did not settle')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

/** A conversation the agent has been prompted in, with that turn finished: quiet, and one a reopen can find. */
const openWithATurn = async (rig: Rig, cwd = '/tmp') => {
  const opened = await rig.client.call('session/create', { runtime: 'fake', options: { cwd } }) as { id: string }
  const params = { runtime: 'fake', sessionId: opened.id }
  await rig.client.call('turn/send', { ...params, input: [{ type: 'text', text: 'First' }] })
  const record = rig.host.registry.get(runtimeId('fake'), sessionId(opened.id))!
  const live = record.live as FakeSession
  await until(() => record.session.turns.length > 0)
  live.finish('Done')
  await until(() => record.running.size === 0)
  return { params, record, live }
}

const heldPicks = (options: Session['options']): Record<string, unknown> =>
  Object.fromEntries((options ?? []).filter(option => ['model', 'tone'].includes(option.id))
    .map(option => [option.id, option.currentValue]))

/** An agent that keeps its own archive refuses to open what is in it, as Codex does. */
const refusesArchived = (rig: Rig) => {
  const resume = rig.runtime.resumeSession.bind(rig.runtime)
  rig.runtime.resumeSession = async (id, options) => {
    if (rig.runtime.archived.has(String(id))) throw new SessionArchivedError('This conversation is archived in Fake Runtime. Unarchive it to continue it.')
    return resume(id, options)
  }
}

for (const own of [true, false]) {
  test(`showing an archived conversation leaves it in the archive, and going back to work in it takes it out (${own ? 'the agent’s archive' : 'kept here'})`, async () => {
    const rig = await start({ archiveHistory: own })
    try {
      const { params, record } = await openWithATurn(rig)
      refusesArchived(rig)
      const archive = () => rig.client.call('session/archive', { ...params, archived: true })
      const isArchived = async () => {
        const row = await rig.client.call('session/index', { archived: 'only' }) as Page<SessionSummary>
        if (own) assert.equal(rig.runtime.archived.has(params.sessionId), row.data.length === 1, 'the agent’s archive and the list agree')
        return row.data.length === 1
      }
      await archive()
      // A window that comes back, a Team that draws its members: nobody chose it.
      const shown = await rig.client.call('session/read', params) as Session & { keptArchived?: true }
      assert.equal(shown.keptArchived, true)
      assert.equal(shown.turns.length > 0, true, 'its messages are there to read')
      assert.equal(await isArchived(), true)
      assert.equal(record.live, null)

      const reopened = await rig.client.call('session/read', { ...params, reopen: true }) as Session & { keptArchived?: true }
      assert.equal(reopened.keptArchived, undefined)
      assert.equal(await isArchived(), false)

      await archive()
      await rig.client.call('session/resume', params)
      assert.equal(await isArchived(), false)

      // Words sent before its agent is back do not wait for it to be taken out by hand.
      await archive()
      const [first] = await Promise.all([
        rig.client.call('turn/queue', { ...params, input: [{ type: 'text', text: 'And the docs' }] }) as Promise<{ sent: boolean }>,
        rig.client.call('session/resume', params),
      ])
      assert.equal(first.sent, true)
      assert.equal(await isArchived(), false)
    } finally { await rig.close() }
  })
}

test('opening an archived conversation and writing in it at once takes it out of the agent’s archive once', async () => {
  const rig = await start({ archiveHistory: true })
  try {
    const { params } = await openWithATurn(rig)
    await rig.client.call('session/archive', { ...params, archived: true })
    refusesArchived(rig)
    const own = rig.runtime.archiveSession.bind(rig.runtime)
    let asked = 0, release!: () => void, entered!: () => void
    const gate = new Promise<void>(resolve => { release = resolve }), began = new Promise<void>(resolve => { entered = resolve })
    rig.runtime.archiveSession = async (id, archived) => { if (!archived) { asked++; entered(); await gate } return own(id, archived) }
    const opened = rig.client.call('session/read', { ...params, reopen: true })
    await began
    const sent = rig.client.call('turn/queue', { ...params, input: [{ type: 'text', text: 'And the docs' }] }) as Promise<{ sent: boolean }>
    await new Promise(resolve => setTimeout(resolve, 50))
    release()
    await opened
    assert.equal((await sent).sent, true)
    assert.equal(asked, 1)
  } finally { await rig.close() }
})

test('a conversation archived in the agent’s own window leaves the list once opening it says so', async () => {
  const rig = await start({ archiveHistory: true })
  try {
    const { params } = await openWithATurn(rig)
    refusesArchived(rig)
    await rig.client.call('session/close', params)
    rig.runtime.archived.add(params.sessionId)
    const ids = async (archived: 'only' | 'exclude') => (await rig.client.call('session/index', { archived }) as Page<SessionSummary>).data.map(row => String(row.id))
    assert.deepEqual(await ids('exclude'), [params.sessionId])
    await assert.rejects(rig.client.call('session/resume', params), /archived in Fake Runtime/)
    assert.deepEqual([await ids('exclude'), await ids('only')], [[], [params.sessionId]])
  } finally { await rig.close() }
})

test('a conversation the desk holds is listed on one side only, the one it was archived to', async () => {
  for (const archiveHistory of [true, false]) {
    const rig = await start({ archiveHistory })
    try {
      const { params } = await openWithATurn(rig)
      // One the agent does not list by itself: the desk adds it.
      rig.runtime.history.length = 0
      const both = async () => [(await list(rig.client)).data.map(row => String(row.id)), (await list(rig.client, 'only')).data.map(row => String(row.id))]
      assert.deepEqual(await both(), [[params.sessionId], []])
      await rig.client.call('session/archive', { ...params, archived: true })
      assert.deepEqual(await both(), [[], [params.sessionId]])
      await rig.client.call('session/archive', { ...params, archived: false })
      assert.deepEqual(await both(), [[params.sessionId], []])
    } finally { await rig.close() }
  }
})

test('archiving a resumable conversation releases its handle and leaves a sibling open', async () => {
  const rig = await start({ archiveHistory: false })
  try {
    const { params, record } = await openWithATurn(rig)
    const sibling = await rig.client.call('session/create', { runtime: 'fake', options: { cwd: '/tmp' } }) as { id: string }
    await rig.client.call('session/archive', { ...params, archived: true })
    assert.equal(record.live, null)
    assert.equal(record.detached, false)
    assert.ok(rig.host.registry.get(runtimeId('fake'), sessionId(sibling.id))?.live)
    await rig.client.call('session/archive', { ...params, archived: false })
    await rig.client.call('session/resume', params)
    assert.ok(record.live, 'opening after unarchive resumes the stored conversation')
  } finally { await rig.close() }
})

test('an archive that was stored succeeds even if its quiet handle refuses close', async () => {
  const rig = await start({ archiveHistory: false })
  try {
    const { params, record } = await openWithATurn(rig)
    record.live!.close = async () => { throw new Error('close refused') }
    await rig.client.call('session/archive', { ...params, archived: true })
    assert.equal(record.live, null)
    assert.equal((await list(rig.client, 'only')).data[0]?.id, params.sessionId)
  } finally { await rig.close() }
})

test('archive preserves work, approvals, queued input and running tasks', async () => {
  const rig = await start({ archiveHistory: false })
  try {
    for (const busy of ['turn', 'approval', 'queue', 'task'] as const) {
      const { params, record, live } = await openWithATurn(rig)
      let closes = 0
      live.close = async () => { closes++ }
      if (busy === 'turn') record.running.add('working' as never)
      if (busy === 'approval') record.approvals.set('approval', {} as never)
      if (busy === 'queue') record.queue = { ...record.queue, messages: [{ id: 'queued' } as never] }
      if (busy === 'task') record.tasks = [{ id: 'task', kind: 'command', label: 'npm run dev', state: 'running' } as never]
      await rig.client.call('session/archive', { ...params, archived: true })
      assert.equal(closes, 0, busy)
      assert.equal(record.live, live, busy)
    }
  } finally { await rig.close() }
})

test('archive leaves a conversation the agent was never prompted in alone, which it could not reopen', async () => {
  const rig = await start({ archiveHistory: false })
  try {
    const opened = await rig.client.call('session/create', { runtime: 'fake', options: { cwd: '/tmp' } }) as { id: string }
    const record = rig.host.registry.get(runtimeId('fake'), sessionId(opened.id))!
    const live = record.live
    let closes = 0
    live!.close = async () => { closes++ }
    await rig.client.call('session/archive', { runtime: 'fake', sessionId: opened.id, archived: true })
    assert.equal(closes, 0)
    assert.equal(record.live, live)
  } finally { await rig.close() }
})

test('archive leaves a conversation whose first prompt the agent rejected alone, which it could not reopen', async () => {
  const rig = await start({ archiveHistory: false })
  try {
    const opened = await rig.client.call('session/create', { runtime: 'fake', options: { cwd: '/tmp' } }) as { id: string }
    const params = { runtime: 'fake', sessionId: opened.id }
    const record = rig.host.registry.get(runtimeId('fake'), sessionId(opened.id))!
    const live = record.live as FakeSession
    await rig.client.call('turn/send', { ...params, input: [{ type: 'text', text: 'First' }] })
    await until(() => record.session.turns.length > 0)
    // The turn is on the record, and the conversation is not on the agent: it refused the prompt.
    live.fail('The model backend timed out.')
    await until(() => record.running.size === 0)
    assert.deepEqual(record.session.turns.map(turn => turn.status), ['failed'])
    let closes = 0
    live.close = async () => { closes++ }
    await rig.client.call('session/archive', { ...params, archived: true })
    assert.equal(closes, 0)
    assert.equal(record.live, live)
  } finally { await rig.close() }
})

test('archive leaves a conversation whose only turn is a warning alone, which the agent was never prompted in', async () => {
  const rig = await start({ archiveHistory: false })
  try {
    const opened = await rig.client.call('session/create', { runtime: 'fake', options: { cwd: '/tmp' } }) as { id: string }
    const id = sessionId(opened.id)
    const record = rig.host.registry.get(runtimeId('fake'), id)!
    const live = record.live
    // A warning given while the conversation opens is the host's, not a prompt the agent took.
    rig.runtime.emit({ type: 'notice', sessionId: id, class: 'conversation', level: 'warning', message: 'No tools declared', id: 'tools-1' })
    await until(() => record.session.turns.length > 0)
    assert.ok(record.session.turns.every(isNoticeTurn), 'the warning is all the record holds')
    let closes = 0
    live!.close = async () => { closes++ }
    await rig.client.call('session/archive', { runtime: 'fake', sessionId: opened.id, archived: true })
    assert.equal(closes, 0)
    assert.equal(record.live, live)
  } finally { await rig.close() }
})

test('archive keeps the picks a quiet conversation held, as the rest does', async () => {
  const rig = await start({ archiveHistory: false })
  try {
    const { params, record } = await openWithATurn(rig)
    await rig.client.call('session/options/set', { ...params, optionId: 'model', value: 'fake-2' })
    await rig.client.call('session/options/set', { ...params, optionId: 'tone', value: 'cheerful' })
    await rig.client.call('session/archive', { ...params, archived: true })
    assert.equal(record.live, null)
    // The agent forgets what it was told while the conversation rests, so the
    // handle it hands back answers with its own defaults.
    rig.runtime.sessions.delete(params.sessionId)
    await rig.client.call('session/archive', { ...params, archived: false })
    const resumed = await rig.client.call('session/resume', params) as Session
    assert.deepEqual(heldPicks(resumed.options), { model: 'fake-2', tone: 'cheerful' })
  } finally { await rig.close() }
})

test('closing a pane keeps the picks a conversation held, as archive does', async () => {
  const rig = await start({ archiveHistory: false })
  try {
    const { params, record } = await openWithATurn(rig)
    await rig.client.call('session/options/set', { ...params, optionId: 'model', value: 'fake-2' })
    await rig.client.call('session/options/set', { ...params, optionId: 'tone', value: 'cheerful' })
    await rig.client.call('session/close', params)
    // Another window closing the same pane finds no handle, and must not lose what the first held.
    await rig.client.call('session/close', params)
    assert.equal(record.live, null)
    // The agent forgets what it was told while the pane is closed, so the
    // handle it hands back answers with its own defaults.
    rig.runtime.sessions.delete(params.sessionId)
    const resumed = await rig.client.call('session/resume', params) as Session
    assert.deepEqual(heldPicks(resumed.options), { model: 'fake-2', tone: 'cheerful' })
  } finally { await rig.close() }
})

test('closing a pane holds no picks for an agent that cannot reopen the conversation', async () => {
  const rig = await start({ archiveHistory: false, resume: false })
  try {
    const { params, record } = await openWithATurn(rig)
    await rig.client.call('session/options/set', { ...params, optionId: 'model', value: 'fake-2' })
    await rig.client.call('session/close', params)
    assert.equal(record.live, null)
    assert.equal(record.restedOptions, undefined, 'there is no reopen to put them back')
  } finally { await rig.close() }
})

test('archive does not release a conversation while a send is on its way to the agent', async () => {
  const rig = await start({ archiveHistory: false })
  try {
    const { params, record, live } = await openWithATurn(rig)
    const send = live.send.bind(live)
    let arrived!: () => void
    const reached = new Promise<void>(resolve => { arrived = resolve })
    let proceed!: () => void
    const gate = new Promise<void>(resolve => { proceed = resolve })
    live.send = async (input, options) => { arrived(); await gate; return send(input, options) }
    const sending = rig.client.call('turn/send', { ...params, input: [{ type: 'text', text: 'Next' }] })
    await reached
    await rig.client.call('session/archive', { ...params, archived: true })
    assert.equal(record.live, live, 'the handle the send is using is still the conversation\'s')
    proceed()
    await sending
  } finally { await rig.close() }
})

const allPicks = (options: Session['options']): Record<string, unknown> =>
  Object.fromEntries((options ?? []).map(option => [option.id, option.currentValue]))

/** The agent forgot what it was told while the conversation rested, and hands back a fresh handle, shaped by `shape`. */
const reopenAs = (rig: Rig, shape: (live: FakeSession) => void): void => {
  const resume = rig.runtime.resumeSession.bind(rig.runtime)
  rig.runtime.resumeSession = async (id, options) => {
    const live = await resume(id, options) as FakeSession
    shape(live)
    return live
  }
}

test('a held pick the agent now refuses is dropped, and the rest of the picks still come back', async () => {
  const rig = await start({ archiveHistory: false })
  try {
    const { params, record } = await openWithATurn(rig)
    for (const [optionId, value] of [['model', 'fake-2'], ['tone', 'cheerful'], ['uppercase', true]] as const) {
      await rig.client.call('session/options/set', { ...params, optionId, value })
    }
    await rig.client.call('session/archive', { ...params, archived: true })
    rig.runtime.sessions.delete(params.sessionId)
    reopenAs(rig, live => {
      const options = live.options.bind(live)
      live.options = () => options().map(option => option.id === 'tone' ? { ...option, disabled: 'Tone is unavailable.' } : option)
    })
    const resumed = await rig.client.call('session/resume', params) as Session
    assert.deepEqual(allPicks(resumed.options), { model: 'fake-2', tone: 'plain', uppercase: true })
    assert.equal(record.restedOptions, undefined)
    assert.ok(record.live)
  } finally { await rig.close() }
})

test('a reopen that still fails lets go of the handle it resumed and spends the picks it tried', async () => {
  const rig = await start({ archiveHistory: false })
  try {
    const { params, record } = await openWithATurn(rig)
    await rig.client.call('session/options/set', { ...params, optionId: 'model', value: 'fake-2' })
    await rig.client.call('session/archive', { ...params, archived: true })
    rig.runtime.sessions.delete(params.sessionId)
    let closes = 0
    let failing = true
    reopenAs(rig, live => {
      const close = live.close.bind(live)
      // A handle the agent has let go of is one it no longer hands out.
      live.close = async () => { closes++; rig.runtime.sessions.delete(live.id); await close() }
      if (failing) live.setOption = async () => { throw new Error('the agent went away') }
    })
    await assert.rejects(rig.client.call('session/resume', params))
    assert.equal(closes, 1, 'the handle the failed reopen resumed is closed')
    assert.equal(record.live, null)
    assert.equal(record.restedOptions, undefined, 'the picks it tried are spent')
    failing = false
    const resumed = await rig.client.call('session/resume', params) as Session
    // The picks held in memory are spent, so a write that fails once cannot fail every open after it; what the person
    // chose is still the conversation's (it is kept as it is set), and the next open asks for it again.
    assert.equal(allPicks(resumed.options)['model'], 'fake-2', 'a retry asks again for what was chosen')
    assert.ok(record.live)
  } finally { await rig.close() }
})

test('the resume of a released conversation that cannot be reopened gives its reason once', async () => {
  const rig = await start({ archiveHistory: false })
  try {
    const { params } = await openWithATurn(rig)
    await rig.client.call('session/archive', { ...params, archived: true })
    rig.runtime.resumeFailure = new Error('the agent is gone')
    await assert.rejects(rig.client.call('session/resume', params), (error: Error) => {
      assert.equal(error.message.match(/could not reopen this conversation/g)?.length, 1, error.message)
      assert.ok(error.message.endsWith('the agent is gone'), error.message)
      return true
    })
  } finally { await rig.close() }
})

for (const ownership of ['shared', 'unknown'] as const) test(`failed pick restoration preserves a ${ownership} reopened handle`, async () => {
  const rig = await start({ archiveHistory: false })
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  try {
    const opened = await openWithATurn(rig)
    const params = { runtime: runtimeId(opened.params.runtime), sessionId: sessionId(opened.params.sessionId) }
    await rig.client.call('session/options/set', { ...params, optionId: 'model', value: 'fake-2' })
    await rig.client.call('session/archive', { ...params, archived: true })
    rig.runtime.sessions.delete(params.sessionId)
    let entered!: () => void, closes = 0
    const began = new Promise<void>(resolve => { entered = resolve })
    reopenAs(rig, live => {
      const close = live.close.bind(live)
      live.close = async () => { closes++; await close() }
      live.setOption = async () => { entered(); await gate; throw new Error('pick refusal') }
    })
    if (ownership === 'unknown') {
      const begin = rig.runtime.beginResumeAttempt.bind(rig.runtime)
      rig.runtime.beginResumeAttempt = (...args: Parameters<typeof begin>) => { const attempt = begin(...args); return { result: attempt.result, retire: attempt.retire } }
    }
    const first = rig.host.call('session/resume', params)
    const firstRefused = assert.rejects(first, /pick refusal/)
    await began
    let secondRefused: Promise<void> | undefined
    if (ownership === 'shared') {
      const second = rig.host.call('session/resume', params)
      secondRefused = assert.rejects(second, /pick refusal/)
      for (let i = 0; i < 100 && rig.host.registry.opens(params.runtime, params.sessionId).pending < 2; i++) await new Promise(resolve => setTimeout(resolve, 10))
      assert.equal(rig.host.registry.opens(params.runtime, params.sessionId).pending, 2)
    }
    release()
    await firstRefused
    if (secondRefused) await secondRefused
    assert.equal(closes, 0)
    await new Promise(resolve => setImmediate(resolve))
    await new Promise(resolve => setImmediate(resolve))
    await assert.rejects(rig.host.call('session/resume', params), /earlier open/)
  } finally { release(); await rig.close() }
})

test('revoking a reopen during archive preparation prevents a later unarchive effect', async () => {
  const { archiveConversation } = await import('../src/methods/sessions.js')
  let release!: () => void, entered!: () => void, current = true, effects = 0
  const gate = new Promise<void>(resolve => { release = resolve }), began = new Promise<void>(resolve => { entered = resolve })
  const runtime = { info: { id: runtimeId('fake'), capabilities: { archiveHistory: false } } }
  const ctx = {
    runtimes: { resolve: () => runtime },
    sessionWorktrees: { remember: async () => { entered(); await gate }, prepare: async () => ({}) },
    archive: { requireReadable: async () => {}, set: async () => { effects++ } },
    sessionIndex: { setArchived: () => { effects++ } },
  } as unknown as import('../src/methods/context.js').HostContext
  const operation = archiveConversation(ctx, { runtime: runtimeId('fake'), sessionId: sessionId('old'), archived: false }, () => { if (!current) throw new Error('revoked') })
  const refused = assert.rejects(operation, /revoked/)
  try { await began; current = false; release(); await refused; assert.equal(effects, 0) }
  finally { release(); await refused }
})

/** What a window that connects now is told is open: the whole of what a reload starts from. */
const reloaded = async (rig: Rig): Promise<ReadonlyMap<string, Session>> => {
  const window = await Client.connect(rig.server)
  try {
    const sync = () => window.notifications.find(message => 'method' in message && message.method === 'sync') as { params: { sessions: readonly Session[] } } | undefined
    await window.until(() => sync() !== undefined, 5_000, 'what is open')
    return new Map(sync()!.params.sessions.map(session => [String(session.id), session]))
  } finally { window.close() }
}

for (const own of [true, false]) {
  test(`a window that connects is told which open conversations are archived (${own ? 'the agent’s archive' : 'kept here'})`, async () => {
    const rig = await start({ archiveHistory: own })
    try {
      const chats = []
      for (let count = 0; count < 6; count++) chats.push(await openWithATurn(rig))
      const kept = await openWithATurn(rig)
      for (const { params } of chats) await rig.client.call('session/archive', { ...params, archived: true })

      const shown = await reloaded(rig)
      assert.deepEqual(chats.map(({ params }) => shown.get(params.sessionId)?.archived), chats.map(() => true))
      assert.notEqual(shown.get(kept.params.sessionId)?.archived, true)

      // Brought back, it is open again for the next window too, and listed once.
      const [first] = chats
      await rig.client.call('session/archive', { ...first!.params, archived: false })
      const again = await reloaded(rig)
      assert.notEqual(again.get(first!.params.sessionId)?.archived, true)
      assert.equal(again.get(chats[1]!.params.sessionId)?.archived, true)
      const listed = await rig.client.call('session/index', {}) as Page<SessionSummary>
      assert.equal(listed.data.filter(row => String(row.id) === first!.params.sessionId).length, 1)
    } finally { await rig.close() }
  })
}

test('a conversation archived while it works stays archived as it is named, announced again and finished', async () => {
  const rig = await start({ archiveHistory: false })
  try {
    const { params, record, live } = await openWithATurn(rig)
    await rig.client.call('turn/send', { ...params, input: [{ type: 'text', text: 'Second' }] })
    await until(() => record.running.size === 1)
    await rig.client.call('session/archive', { ...params, archived: true })
    assert.equal(record.live, live, 'its work goes on')
    assert.equal((await reloaded(rig)).get(params.sessionId)?.archived, true, 'while it works')

    // An agent announces a conversation again when one it already announced has changed.
    const before = rig.client.events.length
    await live.setTitle('A name from the agent')
    rig.runtime.emit({ type: 'session/started', session: live.snapshot() })
    const announced = () => rig.client.events.slice(before).find(event => event.type === 'session/started')
    await rig.client.until(() => announced() !== undefined, 5_000, 'the announcement')
    const event = announced()
    assert.equal(event?.type === 'session/started' && event.session.archived, true, 'announced again')

    live.finish('Done')
    await until(() => record.running.size === 0)
    assert.equal((await reloaded(rig)).get(params.sessionId)?.archived, true, 'once finished')
    const listed = await rig.client.call('session/index', {}) as Page<SessionSummary>
    assert.deepEqual(listed.data, [])
  } finally { await rig.close() }
})

test('an archived conversation read after a restart still says it is archived', async () => {
  const rig = await start({ archiveHistory: false })
  let host: Host | undefined, server: RunningServer | undefined
  try {
    const { params } = await openWithATurn(rig)
    await rig.client.call('session/archive', { ...params, archived: true })
    rig.client.close()
    await rig.server.close()
    await rig.host.dispose()

    host = new Host({ logger: silent, state: new StateStore(join(rig.stateDir, 'state.json')), version: '9.9.9' })
    host.register(rig.runtime)
    await host.start()
    server = await serve({ host, logger: silent, port: 0 })
    const client = await Client.connect(server)
    try {
      // A window that comes back with it on screen reads it where it is.
      const shown = await client.call('session/read', params) as Session
      assert.equal(shown.archived, true)
      assert.equal((await reloaded({ ...rig, server })).get(params.sessionId)?.archived, true)
    } finally { client.close() }
  } finally {
    await server?.close()
    await host?.dispose()
    await rig.close()
  }
})

/** What the index last said to this window of a conversation it does not list. */
const saidOf = (client: Client, id: string): boolean | undefined => client.notifications.flatMap(message =>
  'method' in message && message.method === 'session/indexChanged' ? message.params.removed.filter(row => String(row.id) === id) : []).at(-1)?.archived

for (const kind of ['a Goal’s conversation', 'one from the agent’s own history'] as const) {
  test(`${kind} restored from the archive is no longer archived in a window that connected meanwhile`, async () => {
    const rig = await start({ archiveHistory: false })
    let window: Client | undefined
    try {
      let params: { runtime: string; sessionId: string }
      if (kind === 'a Goal’s conversation') {
        const work = join(rig.stateDir, 'work')
        await mkdir(work)
        await rig.client.call('workspace/open', { path: work })
        const { goal } = await rig.client.call('goal/create', { root: work, sentence: 'Check the export' }) as { goal: { id: string } }
        const card = await rig.client.call('team/add', { room: goal.id, title: 'Check it' }) as { id: number }
        params = (await openWithATurn(rig, work)).params
        await rig.client.call('goal/assign', { goal: goal.id, card: card.id, session: params })
      } else {
        const external = await rig.runtime.createSession({ cwd: '/tmp' })
        params = { runtime: 'fake', sessionId: String(external.id) }
        await rig.client.call('session/read', params)
      }
      await rig.client.call('session/archive', { ...params, archived: true })
      window = await Client.connect(rig.server)
      assert.equal((await window.call('session/read', params) as Session).archived, true)

      await rig.client.call('session/archive', { ...params, archived: false })
      assert.equal((await window.call('session/read', params) as Session).archived, false)
      // And without a read: every window hears both as they happen.
      const told = window
      await told.until(() => saidOf(told, params.sessionId) === false, 2_000, 'word that it was restored')
      await rig.client.call('session/archive', { ...params, archived: true })
      await told.until(() => saidOf(told, params.sessionId) === true, 2_000, 'word that it was archived')
      await rig.client.call('session/archive', { ...params, archived: false })
      assert.equal((await reloaded(rig)).get(params.sessionId)?.archived, false)
      // It belongs to its Goal, or to the agent: neither is a row of the desk's own list.
      assert.deepEqual((await window.call('session/index', {}) as Page<SessionSummary>).data, [])
    } finally { window?.close(); await rig.close() }
  })
}
