import assert from 'node:assert/strict'
import { mkdir, realpath, rm, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { NO_LIMITS, sessionId, type AgentEvent, type GrantView, type SessionId } from '@harnessdesk/protocol'

import { FAKE_RUNTIME_ID } from './fixtures/fake-runtime.js'
import { Client, start, stop, until, type Harness } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

/**
 * What a window is offered to limit a conversation to is the host's own list of the folders it works in (`GrantView.folders`), as the
 * real paths a stored list is made of, and never what its agent says of itself: the list a person chooses from and the list the host
 * stores must be spelled the same way, or a window cannot tell which of the folders it shows are on.
 */
const NO_FOLDER = 'This desk did not open this conversation in a folder, so it has no folder to limit it to. Start a new conversation in a project folder to limit it.'

/** A conversation opened in `cwd`, asked to work in `asked` as well, with the views the host gives of it. */
const open = async (t: TestContext, folders: { readonly cwd: string; readonly asked?: readonly string[] }) => {
  const h = await start()
  t.after(() => stop(h))
  const chat = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: folders.cwd, ...(folders.asked ? { workspaceRoots: [...folders.asked] } : {}) } })
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: chat.id }
  return { h, host: h.host, chat, at, view: () => h.host.call('session/grant', at) }
}

/** The agent registers a conversation the desk did not open, as an agent does that was started elsewhere: where it says it works is its word alone. */
const announced = async (h: Harness, id: SessionId, cwd: string): Promise<{ readonly runtime: typeof FAKE_RUNTIME_ID; readonly sessionId: SessionId }> => {
  h.runtime.emit({
    type: 'session/started',
    session: { id, runtime: FAKE_RUNTIME_ID, title: null, cwd, status: { type: 'idle' }, createdAt: 0, updatedAt: 0, settings: { cwd, model: 'fake-1' }, options: [], turns: [], itemsLoaded: true },
  })
  await until(() => h.host.registry.get(FAKE_RUNTIME_ID, id)?.session.cwd === cwd, 5_000, 'the desk to hold the folder the agent announced')
  return { runtime: FAKE_RUNTIME_ID, sessionId: id }
}

test('a conversation that works in nested folders lists each as a real path, the one it was opened in first; a limit naming them all is stored as the one that holds the rest', async (t) => {
  const base = await realpath(tempDir('grant-folders-nested-'))
  const work = join(base, 'p'), first = join(work, 'a'), second = join(work, 'b')
  for (const folder of [first, second]) await mkdir(folder, { recursive: true })
  const g = await open(t, { cwd: work, asked: [first, second] })
  const before = await g.view()
  assert.equal(before.editable, true)
  assert.equal(before.reason, undefined)
  assert.deepEqual(before.folders, [work, first, second], 'every folder the host gave it, though two lie inside the third')
  const set = await g.host.call('session/grant/set', { ...g.at, grant: { ...NO_LIMITS, write: [...before.folders!] } })
  assert.deepEqual(set.grant?.write, [work], 'the list the host stores holds the folders that hold the others')
  assert.deepEqual(set.folders, [work, first, second], 'and the others are still folders it may be limited to')
  assert.deepEqual((await g.view()).folders, [work, first, second])
  // What is offered is what is taken: each folder the view lists is one a limit naming it is stored for.
  for (const folder of before.folders!) {
    assert.deepEqual((await g.host.call('session/grant/set', { ...g.at, grant: { ...NO_LIMITS, write: [folder] } })).grant?.write, [folder])
  }
})

test('a conversation opened through a link lists its folder once, as the real path, whatever its agent calls it', async (t) => {
  const base = await realpath(tempDir('grant-folders-link-'))
  const real = join(base, 'real'), link = join(base, 'link')
  await mkdir(real)
  await symlink(real, link)
  // Opened through the link, and asked for the same folder by its real name.
  const g = await open(t, { cwd: link, asked: [real] })
  assert.deepEqual((await g.view()).folders, [real])
  // The agent says it works in the link, and in the real folder: neither is a second row.
  await g.h.runtime.sessions.get(String(g.chat.id))!.updateSettings({ workspaceRoots: [link, real] })
  await until(() => (g.host.registry.get(FAKE_RUNTIME_ID, g.chat.id)?.session.settings?.workspaceRoots ?? []).includes(link), 5_000, 'the folders the agent announced, told')
  assert.deepEqual((await g.view()).folders, [real])
})

test('a link a caller names for a conversation is listed as the real folder, once, and a folder that is no longer on the disk is not listed', async (t) => {
  const base = await realpath(tempDir('grant-folders-named-'))
  const work = join(base, 'work'), real = join(base, 'real'), link = join(base, 'link'), later = join(base, 'later')
  for (const folder of [work, real, later]) await mkdir(folder)
  await symlink(real, link)
  // The caller names the link, then the folder it leads to, then one that is there for now.
  const g = await open(t, { cwd: work, asked: [link, real, later] })
  assert.deepEqual((await g.view()).folders, [work, real, later])
  await rm(later, { recursive: true })
  assert.deepEqual((await g.view()).folders, [work, real], 'a folder that is gone holds nothing, so it is not one to limit the conversation to')
})

test('a folder its agent says it works in, and no one gave it, is not offered', async (t) => {
  const base = await realpath(tempDir('grant-folders-own-word-'))
  const work = join(base, 'work'), elsewhere = join(base, 'elsewhere')
  for (const folder of [work, elsewhere]) await mkdir(folder)
  const g = await open(t, { cwd: work })
  await g.h.runtime.sessions.get(String(g.chat.id))!.updateSettings({ workspaceRoots: [work, elsewhere, '/'] })
  await until(() => (g.host.registry.get(FAKE_RUNTIME_ID, g.chat.id)?.session.settings?.workspaceRoots ?? []).includes(elsewhere), 5_000, 'the folders the agent announced, told')
  assert.deepEqual((await g.view()).folders, [work])
})

test('a conversation the desk has no folder for cannot be limited here, and says why; one that is limited may have its limits cleared, and offers no folder', async (t) => {
  const h = await start()
  t.after(() => stop(h))
  const work = await realpath(tempDir('grant-folders-none-'))
  const at = await announced(h, sessionId('announced-without-folder'), work)
  const expected: GrantView = { grant: null, source: 'none', editable: false, reason: NO_FOLDER, pending: false, dims: {} }
  assert.deepEqual(await h.host.call('session/grant', at), expected)
  // A limit that names no folder is still one the host takes for it (`session/grant/set` does not need a folder for that).
  const limited = await h.host.call('session/grant/set', { ...at, grant: { ...NO_LIMITS, level: 'read' } })
  assert.equal(limited.source, 'person')
  // What is stored for it may be cleared whatever folder it has (the final review): a clear names none. There is nothing to choose
  // from, so no folder is offered, and a window is not told why a set cannot be made, which it cannot offer.
  assert.deepEqual([limited.editable, limited.reason, limited.folders], [true, undefined, []])
  assert.deepEqual(await h.host.call('session/grant', at), limited, 'as it is read')
  // And it is cleared: the host takes what the view offered, and the conversation reads as one it will not limit again.
  assert.deepEqual(await h.host.call('session/grant/set', { ...at, grant: null }), expected)
})

test('the limits a window is told of a conversation, in its settings and in what it is read, carry the same folders', async (t) => {
  const base = await realpath(tempDir('grant-folders-told-'))
  const work = join(base, 'work'), added = join(base, 'added')
  for (const folder of [work, added]) await mkdir(folder)
  const g = await open(t, { cwd: work, asked: [added] })
  // An agent whose read reports its settings, as its live conversation holds them.
  const readOf = g.h.runtime.readSession.bind(g.h.runtime)
  g.h.runtime.readSession = async (id, options) => {
    const session = await readOf(id, options)
    const live = g.h.runtime.sessions.get(id)
    return live ? { ...session, settings: live.settings() } : session
  }
  const client = await Client.connect(g.h.server)
  t.after(() => client.close())
  const set = await g.host.call('session/grant/set', { ...g.at, grant: { ...NO_LIMITS, write: [work] } })
  assert.deepEqual(set.folders, [work, added])
  const settingsOf = (events: readonly AgentEvent[]) => events.filter((e): e is Extract<AgentEvent, { type: 'session/settings' }> => e.type === 'session/settings' && e.sessionId === g.chat.id).at(-1)
  await g.h.runtime.sessions.get(String(g.chat.id))!.updateSettings({ model: 'fake-2' })
  await until(() => settingsOf(client.events) !== undefined, 5_000, 'a settings event')
  assert.deepEqual(settingsOf(client.events)?.settings.grant?.folders, [work, added], 'in what an event tells')
  assert.deepEqual((await g.host.call('session/read', g.at)).settings?.grant?.folders, [work, added], 'in what a conversation is read as')
})
