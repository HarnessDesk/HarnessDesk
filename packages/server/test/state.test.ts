import assert from 'node:assert/strict'
import fs, { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { HOST_APPROVALS_FOLDERS_PREFERENCE } from '@harnessdesk/protocol'

import { StateStore } from '../src/state.js'

/**
 * Stable opaque ids and a versioned local store. The properties that matter:
 * an identity is minted once and then permanent — across restarts, across a
 * workspace being touched again — and a file from a newer format is refused
 * whole, never quietly rewritten as the older one. The ids exist for later
 * phases to attach things to; the refusal exists so a downgrade cannot
 * destroy exactly the state it was supposed to keep.
 */

const dirFor = () => mkdtemp(join(tmpdir(), 'hd-state-'))

test('the installation id is minted once and survives a reload', async (t) => {
  const dir = await dirFor()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'state.json')

  const first = new StateStore(file)
  await first.load()
  const minted = first.installId
  assert.match(minted, /[0-9a-f-]{36}/)

  // A different process, later: the same identity, read from disk.
  const second = new StateStore(file)
  await second.load()
  assert.equal(second.installId, minted)

  const raw = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
  assert.equal(raw['version'], 1)
  assert.equal(raw['installId'], minted)
})

test('a workspace keeps its id through touches, renames and restarts', async (t) => {
  const dir = await dirFor()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'state.json')

  const store = new StateStore(file)
  await store.load()
  const [entry] = await store.touchWorkspace({ path: '/repo/app', name: 'app', lastOpenedAt: 1 })
  assert.ok(entry?.id)

  // Touched again with a new display name and time: same identity.
  const [touched] = await store.touchWorkspace({ path: '/repo/app', name: 'renamed', lastOpenedAt: 2 })
  assert.equal(touched?.id, entry?.id)
  assert.equal(touched?.name, 'renamed')

  const reloaded = new StateStore(file)
  const state = await reloaded.load()
  assert.equal(state.workspaces[0]?.id, entry?.id)
})

test('rebinding an alias retains the previously opened physical folder in its original recent position', async t => {
  const dir = await dirFor()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'state.json'), store = new StateStore(file)
  await store.load()
  const alias = join(dir, 'chosen'), alpha = join(dir, 'alpha'), beta = join(dir, 'beta')
  const folder = (path: string, realPath: string, at: number) => ({
    path, realPath, name: 'chosen', lastOpenedAt: at,
    shellIdentity: { project: realPath, checkoutRoot: realPath, gitCommonDir: null },
  })
  const [original] = await store.touchWorkspace(folder(alias, alpha, 1))
  await store.touchWorkspace(folder(join(dir, 'other'), join(dir, 'other'), 2))
  const [fresh, other, kept] = await store.touchWorkspace(folder(alias, beta, 3))
  assert.deepEqual(kept, { ...original, path: alpha, name: 'alpha' })
  assert.equal(other?.name, 'chosen')
  assert.notEqual(fresh?.id, original?.id)
  assert.equal(fresh?.realPath, beta)
  assert.deepEqual((await new StateStore(file).load()).workspaces, [fresh, other, kept])
  await store.touchWorkspace(folder(alias, alpha, 4))
  const rows = await store.touchWorkspace(folder(alias, beta, 5))
  assert.equal(rows.filter(row => row.path === alpha).length, 1)
  assert.equal(new Set(rows.map(row => row.id)).size, rows.length)
})

test('recovering a directory identity preserves concurrent preferences, newer opens and forgotten projects', async t => {
  const dir = await dirFor()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'state.json'), store = new StateStore(file)
  await store.load()
  const latest = { path: '/project', name: 'project', lastOpenedAt: 2 }
  const [old] = await store.touchWorkspace(latest)
  await Promise.all([store.rememberWorkspaceFolder(old!, latest.path, 'original'), store.setPreferences({ theme: 'dark' })])
  assert.deepEqual((await new StateStore(file).load()).workspaces[0], { ...old, realPath: latest.path, folderIdentity: 'original' })
  assert.equal((await new StateStore(file).load()).preferences['theme'], 'dark')

  const [reopened] = await store.touchWorkspace({ ...latest, lastOpenedAt: 3 })
  const replacement = store.touchWorkspace({ ...latest, lastOpenedAt: 4, realPath: latest.path, folderIdentity: 'replacement' })
  assert.equal(await store.rememberWorkspaceFolder(reopened!, latest.path, 'original'), undefined)
  await replacement
  assert.equal((await new StateStore(file).load()).workspaces[0]?.folderIdentity, 'replacement')
  const [forgotten] = await store.touchWorkspace({ ...latest, lastOpenedAt: 5 })
  const removed = store.forgetWorkspace(latest.path)
  assert.equal(await store.rememberWorkspaceFolder(forgotten!, latest.path, 'original'), undefined)
  await removed
  assert.deepEqual((await new StateStore(file).load()).workspaces, [])
})

test('a refused directory identity write stays unobserved and can be retried', async t => {
  const dir = await dirFor()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'state.json'), store = new StateStore(file)
  await store.load()
  const [old] = await store.touchWorkspace({ path: '/project', name: 'project', lastOpenedAt: 1 })
  await rm(file)
  await mkdir(file)
  await assert.rejects(store.rememberWorkspaceFolder(old!, old!.path, 'original'))
  assert.equal(store.state.workspaces[0], old)
  await rm(file, { recursive: true })
  await store.rememberWorkspaceFolder(old!, old!.path, 'original')
  assert.equal((await new StateStore(file).load()).workspaces[0]?.folderIdentity, 'original')
})

test('entries from before ids existed get theirs on first load, durably', async (t) => {
  const dir = await dirFor()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'state.json')
  await writeFile(
    file,
    JSON.stringify({
      workspaces: [{ path: '/old', name: 'old', lastOpenedAt: 1 }],
      preferences: { theme: 'dark' },
    }),
  )

  const store = new StateStore(file)
  const state = await store.load()
  const id = state.workspaces[0]?.id
  assert.ok(id, 'the pre-id entry was given one')
  assert.equal(state.preferences['theme'], 'dark', 'nothing else about the file changed')

  const raw = JSON.parse(await readFile(file, 'utf8')) as { workspaces: { id?: string }[] }
  assert.equal(raw.workspaces[0]?.id, id, 'the minted id was written, not held in memory')
})

test('a file from a newer format is refused whole and never written', async (t) => {
  const dir = await dirFor()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'state.json')
  const future = JSON.stringify({ version: 2, somethingNew: true, preferences: {} })
  await writeFile(file, future)

  const store = new StateStore(file)
  await assert.rejects(store.load(), /newer HarnessDesk/)
  await assert.rejects(store.setPreferences({ theme: 'dark' }), /refused/)
  assert.equal(await readFile(file, 'utf8'), future, 'the newer file is byte-for-byte untouched')
})

test('an unreadable state file keeps the installation id, workspaces and preferences', async (t) => {
  const dir = await dirFor()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'state.json')
  const installId = 'saved-installation'
  const workspaces = [{ id: 'project', path: '/repo/app', name: 'app', lastOpenedAt: 1 }]
  const preferences = { theme: 'dark' }
  const original = JSON.stringify({ installId, workspaces, preferences })
  await writeFile(file, original, { mode: 0o600 })

  const store = new StateStore(file)
  const realRead = fs.readFile
  const denied = Object.assign(new Error('Permission denied'), { code: 'EACCES' })
  const read = t.mock.method(fs, 'readFile', async (...args: Parameters<typeof realRead>) => {
    if (args[0] === file) throw denied
    return realRead(...args)
  })
  syncBuiltinESMExports()
  let failure: unknown
  try {
    await store.load().catch((error: unknown) => { failure = error })
  } finally {
    read.mock.restore()
    syncBuiltinESMExports()
  }

  assert.equal(await readFile(file, 'utf8'), original, 'startup left the saved state byte-for-byte intact')
  assert.ok(failure instanceof Error)
  assert.equal(failure.message, `HarnessDesk could not read ${file}. Give your user access to it, then try again.`)
  assert.equal((failure as NodeJS.ErrnoException).code, 'STATE_FILE_UNREADABLE')
  assert.equal(failure.cause, denied)
  await assert.rejects(store.setPreferences({ theme: 'light' }), /refused/)
  assert.equal(await readFile(file, 'utf8'), original, 'writes after refusal left the saved state intact')

  assert.deepEqual(await store.load(), { workspaces, preferences })
  assert.equal(store.installId, installId)
  await store.setPreferences({ theme: 'light' })
  assert.equal((await new StateStore(file).load()).preferences['theme'], 'light')
})

test('a file in place of the state directory refuses startup', async (t) => {
  const dir = await dirFor()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const parent = join(dir, 'desk')
  await writeFile(parent, 'saved data')
  const file = join(parent, 'state.json')

  await assert.rejects(new StateStore(file).load(), { message: `HarnessDesk could not read ${file}. A file is where its folder belongs. Move that file away, then try again.` })
  assert.equal(await readFile(parent, 'utf8'), 'saved data')
})

test('a corrupt file is put aside under a dated name before a new one is started', async (t) => {
  const dir = await dirFor()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'state.json')
  await writeFile(file, '{ not json')
  const store = new StateStore(file)
  const state = await store.load()
  assert.deepEqual(state.workspaces, [])
  assert.ok(store.installId)
  const aside = (await readdir(dir)).filter(name => name.startsWith('state.json.damaged-'))
  assert.equal(aside.length, 1)
  assert.equal(await readFile(join(dir, aside[0]!), 'utf8'), '{ not json')
})

test('a preference is replaced whole — the merge is one level deep — and a reload reads the same', async (t) => {
  // The UI leans on this: the profile is written whole because a name sent
  // alone replaces the stored profile, and Reset writes `{}` because `{}`
  // replaces it. A merge one level deeper would keep a face the user reset.
  const dir = await dirFor()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'state.json')
  const store = new StateStore(file)
  await store.load()
  await store.setPreferences({ theme: 'dark', profile: { name: 'Jane', avatar: 'dj' } })
  await store.setPreferences({ profile: { name: 'JD' } })
  assert.deepEqual(store.state.preferences['profile'], { name: 'JD' })
  await store.setPreferences({ profile: {} })
  assert.deepEqual(store.state.preferences['profile'], {})
  // The control: a preference the patch does not name is untouched.
  assert.equal(store.state.preferences['theme'], 'dark')

  const again = new StateStore(file)
  await again.load()
  assert.deepEqual(again.state.preferences['profile'], {})
  assert.equal(again.state.preferences['theme'], 'dark')
})

test('a write failure rejects the caller, and the queue continues working for subsequent writes', async (t) => {
  const dir = await dirFor()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const sub = join(dir, 'sub')
  const saved = join(dir, 'saved')

  const store = new StateStore(join(sub, 'state.json'))
  await store.load()
  await rename(sub, saved)
  await writeFile(sub, 'blocking-file')

  // The write must reject when the filesystem write fails, not swallow it (#306)
  await assert.rejects(store.setPreferences({ theme: 'dark' }))

  // Once the obstruction is removed, the subsequent write must succeed and not be poisoned
  await rm(sub)
  await rename(saved, sub)
  await assert.doesNotReject(store.setPreferences({ theme: 'light' }))
  assert.equal(store.state.preferences['theme'], 'light')

  // The control: a newly loaded store from the written file reads back the state
  const reloaded = new StateStore(join(sub, 'state.json'))
  await reloaded.load()
  assert.equal(reloaded.state.preferences['theme'], 'light')
})

test('malformed or null workspace entries in state.json do not crash load (#498)', async (t) => {
  const dir = await dirFor()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'state.json')
  await writeFile(
    file,
    JSON.stringify({
      version: 1,
      installId: 'test-install',
      workspaces: [null, 123, 'str', { name: 'missing-path' }, { path: 456, name: 'num-path' }, { path: '', name: 'empty-path' }, { path: '/repo/valid', name: 'valid', lastOpenedAt: 1 }],
      preferences: {},
    }),
  )

  const store = new StateStore(file)
  const state = await store.load()
  assert.equal(state.workspaces.length, 1)
  assert.equal(state.workspaces[0]?.name, 'valid')
  assert.equal(state.workspaces[0]?.path, '/repo/valid')
  assert.ok(state.workspaces[0]?.id)
})



test('app icon choices and explicit reset survive disk reload without rewriting legacy preferences', async t => {
  const dir = await dirFor(); t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'state.json'); const state = new StateStore(file); await state.load()
  const profile = { name: 'Legacy Jane', avatar: 'wizard', future: { retain: true } }
  await state.setPreferences({ profile, futurePreference: { retain: true } })
  await state.setPreferences({ appIcon: 'dj' })
  const chosen = new StateStore(file); await chosen.load()
  assert.equal(chosen.state.preferences['appIcon'], 'dj')
  await chosen.setPreferences({ appIcon: null })
  const reset = new StateStore(file); await reset.load()
  assert.equal(Object.hasOwn(reset.state.preferences, 'appIcon'), true)
  assert.equal(reset.state.preferences['appIcon'], null)
  assert.deepEqual(reset.state.preferences['profile'], profile)
  assert.deepEqual(reset.state.preferences['futurePreference'], { retain: true })
})

test('the folders remembered as Allow without asking are held to the saved projects: removing one, or dropping it off the list, forgets it', async (t) => {
  const dir = await dirFor()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'state.json')
  const key = HOST_APPROVALS_FOLDERS_PREFERENCE

  const store = new StateStore(file)
  await store.load()
  await store.touchWorkspace({ path: '/repo/app', name: 'app', lastOpenedAt: 1 })
  await store.touchWorkspace({ path: '/repo/site', name: 'site', lastOpenedAt: 2 })

  // A write naming a folder that is not a saved project keeps nothing for it.
  await store.setPreferences({ [key]: ['/repo/app', '/repo/site', '/elsewhere', '/repo/app'] })
  assert.deepEqual(store.state.preferences[key], ['/repo/app', '/repo/site'])

  // Removing the project forgets its choice, and the forgetting is durable.
  await store.forgetWorkspace('/repo/app')
  assert.deepEqual(store.state.preferences[key], ['/repo/site'])
  const reloaded = new StateStore(file)
  assert.deepEqual((await reloaded.load()).preferences[key], ['/repo/site'])

  // Adding it again starts asking: nothing came back with it.
  await store.touchWorkspace({ path: '/repo/app', name: 'app', lastOpenedAt: 3 })
  assert.deepEqual(store.state.preferences[key], ['/repo/site'])

  // A project that falls off the end of the list forgets it too.
  for (let index = 0; index < 50; index += 1) await store.touchWorkspace({ path: `/repo/more-${index}`, name: `more-${index}`, lastOpenedAt: 10 + index })
  assert.equal(store.state.workspaces.some(entry => entry.path === '/repo/site'), false)
  assert.deepEqual(store.state.preferences[key], [])
})

test('a different folder put at a remembered path starts asking again: the Allow belonged to the folder that was there', async (t) => {
  const dir = await dirFor()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const key = HOST_APPROVALS_FOLDERS_PREFERENCE
  const store = new StateStore(join(dir, 'state.json'))
  await store.load()
  await store.touchWorkspace({ path: '/repo/app', name: 'app', lastOpenedAt: 1, realPath: '/repo/app', folderIdentity: 'disk:1' })
  await store.rememberApprovalsFolder('/repo/app', true)

  // Opening the same folder again keeps its choice.
  await store.touchWorkspace({ path: '/repo/app', name: 'app', lastOpenedAt: 2, realPath: '/repo/app', folderIdentity: 'disk:1' })
  assert.deepEqual(store.state.preferences[key], ['/repo/app'])

  // Another repository cloned into the path is another folder: it gets a new id and asks.
  const before = store.state.workspaces.find((entry) => entry.path === '/repo/app')?.id
  await store.touchWorkspace({ path: '/repo/app', name: 'app', lastOpenedAt: 3, realPath: '/repo/app', folderIdentity: 'disk:2' })
  assert.notEqual(store.state.workspaces.find((entry) => entry.path === '/repo/app')?.id, before)
  assert.deepEqual(store.state.preferences[key], [])
})

test('remembering one project is one step on the host: a removal in one window and an addition in another both land, and every listener hears each change in order', async (t) => {
  const dir = await dirFor()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'state.json')
  const key = HOST_APPROVALS_FOLDERS_PREFERENCE
  const store = new StateStore(file)
  await store.load()
  await store.touchWorkspace({ path: '/repo/app', name: 'app', lastOpenedAt: 1 })
  await store.touchWorkspace({ path: '/repo/site', name: 'site', lastOpenedAt: 2 })
  await store.rememberApprovalsFolder('/repo/app', true)

  const heard: Array<{ revision: number; folders: readonly string[] }> = []
  const stop = store.onApprovalsChanged((snapshot) => heard.push({ revision: snapshot.revision, folders: snapshot.folders }))
  const start = store.approvalsSnapshot().revision

  // Both windows act at once, each having read the list before the other wrote.
  const [removed, added] = await Promise.all([
    store.rememberApprovalsFolder('/repo/app', false),
    store.rememberApprovalsFolder('/repo/site', true),
  ])
  assert.deepEqual(store.state.preferences[key], ['/repo/site'])
  assert.deepEqual(removed.folders, [])
  assert.deepEqual(added.folders, ['/repo/site'])
  assert.deepEqual(heard, [{ revision: start + 1, folders: [] }, { revision: start + 2, folders: ['/repo/site'] }])
  assert.deepEqual((await new StateStore(file).load()).preferences[key], ['/repo/site'])

  // A folder that is not a saved project is never kept, and an unchanged list is not announced.
  await store.rememberApprovalsFolder('/elsewhere', true)
  await store.rememberApprovalsFolder('/repo/site', true)
  assert.deepEqual(store.state.preferences[key], ['/repo/site'])
  assert.equal(heard.length, 2)
  stop()
})

test('a saved rule that switched accounts by itself loads as asking, and says so once', async (t) => {
  const dir = await dirFor()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'state.json')
  const earlier = { id: 'earlier', title: 'Earlier', at: 1, read: true }
  await writeFile(file, JSON.stringify({ version: 1, workspaces: [], preferences: {
    theme: 'dark', carryOn: { onLimit: 'switch', otherAgents: false }, inbox: [earlier],
    accountPools: { alpha: { order: ['alpha-2', 'alpha'], whenOut: 'next' }, beta: { whenOut: 'stop' }, gamma: 'unreadable' },
  } }))
  const said = (store: StateStore) => (store.state.preferences['inbox'] as { id: string; read: boolean; title: string }[]).filter(row => row.id !== 'earlier')

  const store = new StateStore(file)
  await store.load()
  const { preferences } = store.state
  assert.deepEqual(preferences['carryOn'], { onLimit: 'ask', otherAgents: false })
  assert.deepEqual(preferences['accountPools'], { alpha: { order: ['alpha-2', 'alpha'], whenOut: 'ask' }, beta: { whenOut: 'stop' }, gamma: 'unreadable' })
  assert.equal(preferences['theme'], 'dark')
  assert.deepEqual((preferences['inbox'] as unknown[])[1], earlier)
  assert.deepEqual(said(store).map(row => [row.read, row.title]), [[false, 'The desk now asks you at a usage limit']], 'one row, for the desk’s rule and an agent’s together')

  // Clearing it saves the changed rule with it: nothing is left to say after a restart.
  await store.setPreferences({ inbox: [earlier] })
  const later = new StateStore(file)
  await later.load()
  assert.deepEqual(said(later), [])
  assert.deepEqual(later.state.preferences['carryOn'], { onLimit: 'ask', otherAgents: false })

  // A backup from before brings the rule back: read the same way, and said again.
  await later.setPreferences({ carryOn: { onLimit: 'switch', otherAgents: true } })
  assert.deepEqual(later.state.preferences['carryOn'], { onLimit: 'ask', otherAgents: true })
  assert.equal(said(later).length, 1)
})

test('settings that never held such a rule load untouched', async (t) => {
  const dir = await dirFor()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'state.json')
  const preferences = { carryOn: { onLimit: 'handoff', otherAgents: true }, accountPools: { alpha: { order: ['alpha'] } } }
  await writeFile(file, JSON.stringify({ version: 1, installId: 'desk', workspaces: [], preferences }))
  const store = new StateStore(file)
  await store.load()
  assert.deepEqual(store.state.preferences, preferences)
})

test("the desk's own worktrees never push a project off the list, and a removed one is not listed again", async (t) => {
  const dir = await dirFor()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'state.json'), key = HOST_APPROVALS_FOLDERS_PREFERENCE
  const store = new StateStore(file)
  await store.load()
  // As the desk names one: by the physical folder.
  const home = join(await realpath(dir), 'worktrees', 'app-0123456789')
  const worktree = (index: number): string => join(home, `chat-${index}`)
  for (const path of ['/repo/site', '/repo/app']) await store.touchWorkspace({ path, name: path, lastOpenedAt: 1 })
  await store.setPreferences({ [key]: ['/repo/site'] })
  for (let index = 0; index < 60; index += 1) await store.touchWorkspace({ path: worktree(index), name: `chat-${index}`, lastOpenedAt: 2 + index })
  const paths = (from = store): string[] => from.state.workspaces.map(entry => entry.path)
  assert.deepEqual(paths().filter(path => path.startsWith('/repo/')), ['/repo/app', '/repo/site'])
  assert.equal(paths().length, 52, 'fifty worktrees and two projects')
  assert.deepEqual(store.state.preferences[key], ['/repo/site'])
  assert.deepEqual(store.portableWorkspaces().map(entry => entry.path), ['/repo/app', '/repo/site'], 'a backup carries projects')

  // Most were archived, and their folders removed. The window was left at one of those.
  await mkdir(worktree(30), { recursive: true })
  const again = new StateStore(file)
  await again.load()
  assert.deepEqual(paths(again), [worktree(59), worktree(30), '/repo/app', '/repo/site'])
  assert.deepEqual(again.state.preferences[key], ['/repo/site'])
})

test('worktrees kept on another disk through a link are the desk\'s own too', async (t) => {
  const dir = await dirFor(), disk = await realpath(await dirFor())
  t.after(() => Promise.all([dir, disk].map(one => rm(one, { recursive: true, force: true }))))
  await symlink(disk, join(dir, 'worktrees'))
  const store = new StateStore(join(dir, 'state.json'))
  await store.load()
  await store.touchWorkspace({ path: '/repo/site', name: 'site', lastOpenedAt: 1 })
  for (let index = 0; index < 55; index += 1) await store.touchWorkspace({ path: join(disk, 'app-0123456789', `chat-${index}`), name: 'chat', lastOpenedAt: 2 + index })
  assert.ok(store.state.workspaces.some(entry => entry.path === '/repo/site'))
  assert.deepEqual(store.portableWorkspaces().map(entry => entry.path), ['/repo/site'])
})
