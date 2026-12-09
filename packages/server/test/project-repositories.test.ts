import assert from 'node:assert/strict'
import fsPromises, { lstat, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative } from 'node:path'
import { test } from 'node:test'
import { clientTierFor, parseClientMessage, ValidationError } from '@harnessdesk/protocol'
import { StateStore, type WorkspaceRecord } from '../src/state.js'
import { discoverRepositories, extraRoots, inDecidedProject, linkedMembers, openProjectLinks, projectRootsFor, projectRootsWith, readProjectRepositories, readProjectRoots, rememberedSpellings, requestedRoots, saveProjectRepositories, withoutGifts } from '../src/project-repositories.js'
import { workspaceMethods } from '../src/methods/workspace.js'
import type { HostContext } from '../src/methods/context.js'
import { confine, rootHeld } from '../src/workspace.js'

// Dynamic access lets the regression fail as an assertion on the old table.
const methods = workspaceMethods as unknown as Record<string, (ctx: HostContext, params: Record<string, unknown>) => Promise<unknown>>

const repo = async (path: string, head = 'ref: refs/heads/main\n') => {
  await mkdir(join(path, '.git'), { recursive: true })
  await writeFile(join(path, '.git', 'HEAD'), head)
}

/**
 * The deadline of a call whose answer rests on real disk reads as well as on one volume that never answers. It is given
 * room so that only the stalled read is late: a window of a few tens of milliseconds is missed by a disk that is merely
 * busy, and the test then fails for a reason that is not the code's. A call whose window holds nothing but the stalled
 * read, or whose answer is the same whether or not the disk is in time, keeps a short one.
 */
const ROOM = 2_000

/** Waits for what a call coming back lets go of, and says what it waited for when that does not happen. */
const until = async (check: () => boolean, what: string): Promise<void> => {
  const stop = Date.now() + 5_000
  while (!check()) {
    assert.ok(Date.now() < stop, `timed out waiting for ${what}`)
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

const fixture = async (t: { after: (fn: () => Promise<void>) => void }) => {
  // Where it really is: a linked repository is kept there, and so is the project that links it.
  const root = await realpath(await mkdtemp(join(tmpdir(), 'hd-repos-test-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const anchor = join(root, 'acme')
  await repo(join(anchor, 'web'))
  await repo(join(anchor, 'api'), 'ref: refs/heads/feature/login\n')
  await repo(join(anchor, 'services', 'billing'), '0123456789abcdef0123456789abcdef01234567\n')
  await mkdir(join(anchor, 'docs'))
  await repo(join(anchor, '.hidden'))
  await repo(join(anchor, 'node_modules', 'pkg'))
  await mkdir(join(anchor, 'linked'), { recursive: true })
  await writeFile(join(anchor, 'linked', '.git'), 'gitdir: /elsewhere\n')
  const state = new StateStore(join(root, 'state.json')); await state.load()
  return { root, anchor, state }
}

test('discovery finds child repositories one level deep inside plain folders, sorted by folder', async t => {
  const { anchor } = await fixture(t)
  assert.deepEqual(await discoverRepositories(anchor), [
    { path: join(anchor, 'api'), folder: 'api', branch: 'feature/login' },
    { path: join(anchor, 'services', 'billing'), folder: 'services/billing', branch: null },
    { path: join(anchor, 'web'), folder: 'web', branch: 'main' },
  ])
})

test('an anchor that is itself a repository has kind repository and no members', async t => {
  const { anchor, state } = await fixture(t)
  await repo(anchor)
  const read = await readProjectRepositories(state, anchor)
  assert.equal(read.kind, 'repository')
  assert.deepEqual(read.members, [])
  assert.deepEqual(read.found, [])
})

test('saving links members, survives a reload, and an empty save still counts as decided', async t => {
  const { root, anchor, state } = await fixture(t)
  assert.equal((await readProjectRepositories(state, anchor)).decided, false)
  await saveProjectRepositories(state, anchor, [join(anchor, 'web'), join(anchor, 'api')])
  const reloaded = new StateStore(join(root, 'state.json')); await reloaded.load()
  const read = await readProjectRepositories(reloaded, anchor)
  assert.equal(read.decided, true)
  assert.deepEqual(read.members, [{ path: join(anchor, 'web'), folder: 'web' }, { path: join(anchor, 'api'), folder: 'api' }])
  assert.deepEqual(linkedMembers(reloaded), [{ anchor, path: join(anchor, 'web') }, { anchor, path: join(anchor, 'api') }])
  await saveProjectRepositories(reloaded, anchor, [])
  const cleared = await readProjectRepositories(reloaded, anchor)
  assert.equal(cleared.decided, true)
  assert.deepEqual(cleared.members, [])
})

test('a linked repository outside the anchor keeps its own folder name', async t => {
  const { root, anchor, state } = await fixture(t)
  const outside = join(root, 'shared-ui'); await repo(outside)
  const saved = await saveProjectRepositories(state, anchor, [outside])
  assert.deepEqual(saved.members, [{ path: outside, folder: 'shared-ui' }])
})

test('saving refuses relative paths, non-repositories, worktree files, duplicate names and too many members', async t => {
  const { root, anchor, state } = await fixture(t)
  await assert.rejects(saveProjectRepositories(state, anchor, ['web']), /absolute/)
  await assert.rejects(saveProjectRepositories(state, anchor, [join(anchor, 'docs')]), /not a git repository/)
  await assert.rejects(saveProjectRepositories(state, anchor, [join(anchor, 'linked')]), /not a git repository/)
  const other = join(root, 'other', 'web'); await repo(other)
  await assert.rejects(saveProjectRepositories(state, anchor, [join(anchor, 'web'), other]), /same name/)
  await assert.rejects(saveProjectRepositories(state, anchor, Array.from({ length: 65 }, (_, i) => join(anchor, `r${i}`))), /at most 64/)
})

test('the wire reads and saves repositories for an open anchor and refuses an unopened one', async t => {
  const { anchor, state } = await fixture(t)
  let refreshed = 0
  const refreshRoots = () => { refreshed += 1 }
  const ctx = { state, workspaces: { confineProjectRoot: async (path: string) => { await confine(path, [anchor]); return anchor }, openRoots: () => [anchor], realPath: async (path: string) => path, refreshRoots } } as unknown as HostContext
  const read = await methods['workspace/repositories/read']!(ctx, { root: anchor }) as { found: unknown[]; decided: boolean }
  assert.equal(read.found.length, 3)
  assert.equal(read.decided, false)
  assert.equal(refreshed, 0)
  const saved = await methods['workspace/repositories/set']!(ctx, { root: anchor, paths: [join(anchor, 'web')] }) as { members: unknown[] }
  assert.deepEqual(saved.members, [{ path: join(anchor, 'web'), folder: 'web' }])
  assert.equal(refreshed, 1)
  const closed = { state, workspaces: { confineProjectRoot: async (path: string) => confine(path, []), openRoots: () => [], realPath: async (path: string) => path, refreshRoots } } as unknown as HostContext
  await assert.rejects(methods['workspace/repositories/read']!(closed, { root: '/closed' }), /outside every open workspace/)
  await assert.rejects(methods['workspace/repositories/set']!(closed, { root: '/closed', paths: [join(anchor, 'api')] }), /outside every open workspace/)
  assert.deepEqual(linkedMembers(state), [{ anchor, path: join(anchor, 'web') }])
  assert.equal(refreshed, 1)
})

test('a read that asks for no discovery answers from what is saved and walks no folder', async t => {
  const { anchor, state } = await fixture(t)
  await saveProjectRepositories(state, anchor, [join(anchor, 'web'), join(anchor, 'api')])
  const listed: string[] = []
  const read = fsPromises.readdir
  const hook = t.mock.method(fsPromises, 'readdir', async (...args: Parameters<typeof read>) => {
    listed.push(String(args[0]))
    return (read as (...more: unknown[]) => unknown)(...args)
  })
  syncBuiltinESMExports()
  t.after(() => { hook.mock.restore(); syncBuiltinESMExports() })
  const light = await readProjectRepositories(state, anchor, false)
  assert.equal(listed.length, 0, 'a discovery-free read listed a folder')
  assert.deepEqual(light, { anchor, kind: 'folder', decided: true, found: [], members: [{ path: join(anchor, 'web'), folder: 'web' }, { path: join(anchor, 'api'), folder: 'api' }] })
  // It still knows an anchor that is itself a repository, and a project nobody has answered for.
  assert.equal((await readProjectRepositories(new StateStore(join(anchor, '..', 'other.json')), anchor, false)).decided, false)
  await repo(anchor)
  assert.deepEqual(await readProjectRepositories(state, anchor, false), { anchor, kind: 'repository', members: [], found: [], decided: true })
  assert.equal(listed.length, 0)
  // Asking for discovery, as before, does walk.
  await rm(join(anchor, '.git'), { recursive: true })
  assert.equal((await readProjectRepositories(state, anchor)).found.length, 3)
  assert.ok(listed.includes(anchor))
})

test('the wire reads without discovery only when asked to', async t => {
  const { anchor, state } = await fixture(t)
  const ctx = { state, workspaces: { confineProjectRoot: async (path: string) => { await confine(path, [anchor]); return anchor }, openRoots: () => [anchor], realPath: async (path: string) => path, refreshRoots: () => {} } } as unknown as HostContext
  const found = async (params: Record<string, unknown>) => ((await methods['workspace/repositories/read']!(ctx, params)) as { found: unknown[] }).found.length
  assert.equal(await found({ root: anchor }), 3)
  assert.equal(await found({ root: anchor, discover: true }), 3)
  assert.equal(await found({ root: anchor, discover: false }), 0)
  const request = (params: unknown) => parseClientMessage({ id: 1, method: 'workspace/repositories/read', params })
  assert.doesNotThrow(() => request({ root: '/project', discover: false }))
  assert.doesNotThrow(() => request({ root: '/project', discover: true }))
  for (const discover of ['no', 0, 1, {}]) assert.throws(() => request({ root: '/project', discover }), ValidationError)
})

test('the wire checks the root and the list of paths before a handler sees them, and keeps both methods off the client door', () => {
  const request = (method: string, params: unknown) => parseClientMessage({ id: 1, method, params })
  assert.doesNotThrow(() => request('workspace/repositories/read', { root: '/project' }))
  assert.doesNotThrow(() => request('workspace/repositories/set', { root: '/project', paths: [] }))
  assert.doesNotThrow(() => request('workspace/repositories/set', { root: '/project', paths: ['/project/web', '/project/api'] }))
  for (const params of [{}, { root: 42 }, { root: null }]) assert.throws(() => request('workspace/repositories/read', params), ValidationError)
  assert.throws(() => request('workspace/repositories/set', { paths: [] }), ValidationError)
  for (const paths of [undefined, null, 'web', [42], [null], {}, { length: 0 }]) assert.throws(() => request('workspace/repositories/set', { root: '/project', paths }), ValidationError)
  for (const method of ['workspace/repositories/read', 'workspace/repositories/set']) assert.equal(clientTierFor(method), null)
})

test('stored links read back only absolute paths, at most 64, whatever a backup wrote', async t => {
  const { anchor, state } = await fixture(t)
  const members = [{ path: 'relative/web', folder: 'web' }, ...Array.from({ length: 70 }, (_, i) => ({ path: join(anchor, `r${i}`), folder: `r${i}` }))]
  await state.setPreferences({ projectRepositories: { [anchor]: { members } } })
  const read = await readProjectRepositories(state, anchor)
  assert.equal(read.members.length, 64)
  assert.ok(read.members.every(member => member.path.startsWith(anchor)))
  assert.equal(linkedMembers(state).length, 64)
})

const record = (path: string, extra: Partial<WorkspaceRecord> = {}): WorkspaceRecord => ({ path, name: 'acme', lastOpenedAt: 1, ...extra })

test('a remembered project is known by the folder it was opened at and by its path, and its path alone is enough', () => {
  assert.deepEqual(rememberedSpellings(record('/opened/acme', { realPath: '/real/acme' })), ['/real/acme', '/opened/acme'])
  // A record from before the host noted where the folder really is: its path is all it has.
  assert.deepEqual(rememberedSpellings(record('/opened/acme')), ['/opened/acme'])
  // Only an absolute spelling is a folder: a relative one is read against wherever the app was started.
  assert.deepEqual(rememberedSpellings(record('acme', { realPath: '/real/acme' })), ['/real/acme'])
  assert.deepEqual(rememberedSpellings(record('/opened/acme', { realPath: 'real/acme' })), ['/opened/acme'])
  assert.deepEqual(rememberedSpellings(record('acme')), [])
  // Whatever a damaged state file holds.
  for (const damaged of [undefined, null, {}, { path: 42 }]) assert.deepEqual(rememberedSpellings(damaged as unknown as WorkspaceRecord), [])
})

test('links count only under a project the person has open, however it is remembered', async t => {
  const { root, anchor, state } = await fixture(t)
  const away = join(root, 'away'); await repo(away)
  const stranger = join(root, 'stranger'); await mkdir(stranger)
  await saveProjectRepositories(state, anchor, [join(anchor, 'web'), away])
  await saveProjectRepositories(state, stranger, [join(anchor, 'api')])
  const links = [{ anchor, path: join(anchor, 'web') }, { anchor, path: away }]
  assert.deepEqual(openProjectLinks(state, []), [])
  assert.deepEqual(openProjectLinks(state, rememberedSpellings(record('/opened/acme', { realPath: anchor }))), links)
  // A record that has only its path is as much a project as any other.
  assert.deepEqual(openProjectLinks(state, rememberedSpellings(record(anchor))), links)
  // A linked repository is an open folder, but it does not vouch for links recorded under its own path.
  assert.deepEqual(openProjectLinks(state, [away, join(anchor, 'web')]), [])
  // Nor does a folder that holds the project, or a folder inside it.
  assert.deepEqual(openProjectLinks(state, [root, join(anchor, 'web')]), [])
})

/** A project at its physical folder, remembered as a folder the host opened, with `web` and `api` inside it and `away` beside it. */
const project = async (t: { after: (fn: () => Promise<void>) => void }) => {
  const made = await fixture(t)
  const anchor = await realpath(made.anchor)
  const away = join(await realpath(made.root), 'away'); await repo(away)
  await made.state.touchWorkspace(record(anchor, { realPath: anchor }))
  return { ...made, anchor, away, web: join(anchor, 'web'), api: join(anchor, 'api') }
}

test('a folder in a project reaches the repositories linked into it that lie outside the folder', async t => {
  const { root, anchor, away, web, api, state } = await project(t)
  await saveProjectRepositories(state, anchor, [web, api, away])
  // Inside the project folder the repositories are reachable already, so only the one outside is told.
  assert.deepEqual(await projectRootsFor(state, realpath, anchor), [{ path: away, real: away }])
  // From one repository, the others are outside it.
  assert.deepEqual(await projectRootsFor(state, realpath, web), [{ path: api, real: api }, { path: away, real: away }])
  // A folder that holds the project, or a folder that is not in it, belongs to no project.
  assert.deepEqual(await projectRootsFor(state, realpath, root), [])
  assert.deepEqual(await projectRootsFor(state, realpath, away), [])
})

test('a stored link whose spelling leads somewhere else is left out, as it is not the folder that was linked', async t => {
  const { root, anchor, away, web, state } = await project(t)
  const alias = join(root, 'alias'); await symlink(away, alias, 'dir')
  // Save keeps where a repository really is; a backup, or an earlier version, can hold a spelling that only leads there.
  const members = [web, alias, away].map(path => ({ path, folder: basename(path) }))
  await state.setPreferences({ projectRepositories: { [anchor]: { members } } })
  assert.deepEqual(await projectRootsFor(state, realpath, anchor), [{ path: away, real: away }])
})

test('a stored link to a repository that has come to hold the project is not handed to an agent in it, however the project is reached', async t => {
  const { root, anchor, away, web, state } = await project(t)
  // Saving refuses a repository that holds the project (below), but a backup, or a version from before the refusal, can
  // carry one: a link saved where the repository really was, which is the folder around the project and everything in it.
  await repo(root)
  await state.setPreferences({ projectRepositories: { [anchor]: { members: [web, away, root].map(path => ({ path, folder: basename(path) })) } } })
  // The folder around the project is left out as a link that was never saved, and what lies beside the project is not.
  assert.deepEqual(await readProjectRoots(state, realpath, anchor), { project: [{ path: away, real: away }], settled: true })
  assert.deepEqual(await readProjectRoots(state, realpath, web), { project: [{ path: away, real: away }], settled: true })
  assert.deepEqual((await projectRootsWith(state, realpath, anchor, undefined)).roots, [anchor, away])
  // The project reached through a link to it is where it really is, and what holds it still holds it.
  const outside = await realpath(await mkdtemp(join(tmpdir(), 'hd-repos-via-')))
  t.after(() => rm(outside, { recursive: true, force: true }))
  const via = join(outside, 'via'); await symlink(anchor, via, 'dir')
  assert.deepEqual(await projectRootsFor(state, realpath, via), [{ path: away, real: away }])
  // A link that was re-pointed since it was saved, to a folder that holds the project, is no longer the folder that was linked.
  const alias = join(root, 'alias'); await symlink(root, alias, 'dir')
  await state.setPreferences({ projectRepositories: { [anchor]: { members: [{ path: alias, folder: 'alias' }] } } })
  assert.deepEqual(await readProjectRoots(state, realpath, anchor), { project: [], settled: true })
  // Where the folder around the project is all that a project links, an agent in it is handed nothing at all.
  await state.setPreferences({ projectRepositories: { [anchor]: { members: [{ path: root, folder: basename(root) }] } } })
  assert.deepEqual(await readProjectRoots(state, realpath, anchor), { project: [], settled: true })
  assert.equal((await projectRootsWith(state, realpath, anchor, undefined)).roots, undefined)
})

test('a conversation inside a linked repository is handed that repository too, which holds its working folder and not the project', async t => {
  const { anchor, away, web, state } = await project(t)
  await saveProjectRepositories(state, anchor, [web, away])
  const src = join(web, 'src'); await mkdir(src)
  // The working folder is a folder of a repository the project links: that repository is a folder of its own, beside the project's.
  assert.deepEqual(await readProjectRoots(state, realpath, src), { project: [{ path: web, real: web }, { path: away, real: away }], settled: true })
  assert.deepEqual((await projectRootsWith(state, realpath, src, undefined)).roots, [src, web, away])
  // Where the repository itself is the working folder, it reaches it already, and it is not repeated.
  assert.deepEqual(await readProjectRoots(state, realpath, web), { project: [{ path: away, real: away }], settled: true })
})

test('a project whose own folder the disk does not place is not read for what it links, and is not said to be read to the end', async t => {
  const { anchor, away, web, state } = await project(t)
  await saveProjectRepositories(state, anchor, [web, away])
  let release!: () => void
  const hung = new Promise<string>(resolve => { release = () => resolve(anchor) })
  t.after(async () => release())
  const started = Date.now()
  // Only the stalled read is inside this window: the working folder and each repository are placed. Whether a repository holds
  // the project's folder cannot be said, so none is handed over, and nothing is concluded from their being absent.
  assert.deepEqual(await readProjectRoots(state, path => path === anchor ? hung : realpath(path), web, ROOM), { project: [], settled: false })
  assert.ok(Date.now() - started < 5_000, 'the answer waited for the volume')
})

test('a repository linked through a folder that is a link is saved where it really is, and is given to an agent from then on', async t => {
  const { root, anchor, state } = await project(t)
  // As a person's own `code` folder can lead to another volume: the repository is reached through a link to its parent.
  const shared = join(root, 'volume', 'shared'), ui = join(shared, 'ui'); await repo(ui)
  const code = join(root, 'code'); await symlink(shared, code, 'dir')
  const saved = await saveProjectRepositories(state, anchor, [join(code, 'ui')])
  assert.deepEqual(saved.members, [{ path: ui, folder: 'ui' }])
  assert.deepEqual(linkedMembers(state), [{ anchor, path: ui }])
  // What was saved is what an agent is handed, not a spelling that reads back as another folder and is dropped.
  assert.deepEqual(await projectRootsFor(state, realpath, anchor), [{ path: ui, real: ui }])
})

test('a repository linked by a link to it is saved where the link leads, and two spellings of one repository are one member', async t => {
  const { root, anchor, away, web, state } = await project(t)
  const alias = join(root, 'alias'); await symlink(away, alias, 'dir')
  const inside = join(root, 'inside'); await symlink(web, inside, 'dir')
  assert.deepEqual((await saveProjectRepositories(state, anchor, [alias])).members, [{ path: away, folder: 'away' }])
  // The first spelling keeps its place, and a repository is one member however many ways it is reached.
  const saved = await saveProjectRepositories(state, anchor, [alias, web, away, inside])
  assert.deepEqual(saved.members, [{ path: away, folder: 'away' }, { path: web, folder: 'web' }])
  assert.deepEqual(await projectRootsFor(state, realpath, anchor), [{ path: away, real: away }])
})

test('a folder that is not a repository where it leads is refused, however it is spelled, and nothing is saved', async t => {
  const { root, anchor, web, state } = await project(t)
  await saveProjectRepositories(state, anchor, [web])
  const plain = join(root, 'deep', 'plain'); await mkdir(plain, { recursive: true })
  const worktree = join(root, 'worktree'); await mkdir(worktree); await writeFile(join(worktree, '.git'), 'gitdir: /elsewhere\n')
  const toPlain = join(root, 'to-plain'), toWorktree = join(root, 'to-worktree'), hop = join(root, 'hop')
  await symlink(plain, toPlain, 'dir'); await symlink(worktree, toWorktree, 'dir'); await symlink(plain, hop, 'dir')
  // `..` is followed through a link: the folder that holds `hop` is a repository, the folder that holds where it leads is not.
  await repo(root)
  for (const spelled of [toPlain, toWorktree, `${hop}/..`]) {
    await assert.rejects(saveProjectRepositories(state, anchor, [web, spelled]), /not a git repository/, spelled)
  }
  assert.deepEqual((await readProjectRepositories(state, anchor)).members, [{ path: web, folder: 'web' }])
})

test('a folder is held to where it leads, not to how it is spelled, and one that cannot be read is not a repository', async t => {
  const { anchor, web, state } = await project(t)
  // The spelling is a repository; where it leads is not.
  await assert.rejects(saveProjectRepositories(state, anchor, [web], async path => path === web ? join(anchor, 'docs') : path), /not a git repository/)
  await assert.rejects(saveProjectRepositories(state, anchor, [web], async () => { throw new Error('unreadable') }), /not a git repository/)
  assert.equal((await readProjectRepositories(state, anchor)).decided, false)
})

test('a repository that holds the project folder is refused, however it is spelled, and nothing is saved', async t => {
  const { root, anchor, web, state } = await project(t)
  await saveProjectRepositories(state, anchor, [web])
  // A folder kept under version control whole, a home folder of dotfiles or a monorepo, holds the project. It lies
  // outside the project's own folder, so an agent would be handed all of it as a folder of its own.
  await repo(root)
  await assert.rejects(saveProjectRepositories(state, anchor, [web, root]), /holds the project/)
  // Held to where each leads: a link to the repository is the repository, and a project reached through a link from
  // outside it is where it really is.
  const elsewhere = await realpath(await mkdtemp(join(tmpdir(), 'hd-repos-link-')))
  t.after(() => rm(elsewhere, { recursive: true, force: true }))
  const toRoot = join(elsewhere, 'to-root'), spelled = join(elsewhere, 'acme-link')
  await symlink(root, toRoot, 'dir'); await symlink(anchor, spelled, 'dir')
  await assert.rejects(saveProjectRepositories(state, anchor, [web, toRoot]), /holds the project/)
  await assert.rejects(saveProjectRepositories(state, spelled, [root]), /holds the project/)
  if (process.platform === 'darwin' && /^\/private\/(?:var|tmp|etc)\//.test(anchor)) {
    // Where the project's folder is given under the system folders' other name, the repository still holds it.
    const other = anchor.replace(/^\/private/, '')
    await assert.rejects(saveProjectRepositories(state, anchor, [root], async path => path === anchor ? other : realpath(path)), /holds the project/)
  }
  // A project's own folder that is a repository is the project, and has nothing to link to itself.
  await assert.rejects(saveProjectRepositories(state, root, [root]), /holds the project/)
  assert.deepEqual((await readProjectRepositories(state, anchor)).members, [{ path: web, folder: 'web' }])
  assert.deepEqual(linkedMembers(state), [{ anchor, path: web }])
  // A folder whose name is only the start of the project's is beside it, not around it.
  const beside = join(root, 'acm'); await repo(beside)
  assert.deepEqual((await saveProjectRepositories(state, anchor, [web, beside])).members, [{ path: web, folder: 'web' }, { path: beside, folder: 'acm' }])
})

test('the wire refuses a repository that holds the project, and has no folder to open for it', async t => {
  const { root, anchor, web, state } = await project(t)
  await repo(root)
  let refreshed = 0
  const ctx = { state, workspaces: { confineProjectRoot: async (path: string) => { await confine(path, [anchor]); return anchor }, openRoots: () => [anchor], realPath: (path: string) => realpath(path), refreshRoots: () => { refreshed += 1 } } } as unknown as HostContext
  await assert.rejects(methods['workspace/repositories/set']!(ctx, { root: anchor, paths: [web, root] }), /holds the project/)
  assert.equal(refreshed, 0)
  assert.deepEqual(linkedMembers(state), [])
})

test('a repository is named by where it is in the project as it really is, when the project is spelled through a link', async t => {
  const { root, anchor, state } = await project(t)
  const spelled = join(root, 'acme-link'); await symlink(anchor, spelled, 'dir')
  const saved = await saveProjectRepositories(state, spelled, [join(spelled, 'web'), join(spelled, 'services', 'billing')])
  assert.deepEqual(saved.members, [{ path: join(anchor, 'web'), folder: 'web' }, { path: join(anchor, 'services', 'billing'), folder: 'services/billing' }])
})

test('repositories whose volume does not answer are refused when the deadline comes, together, and are not asked again while a call is out', async t => {
  const { root, anchor, web, state } = await project(t)
  const slow = join(root, 'slow'), slower = join(root, 'slower')
  for (const path of [slow, slower]) await repo(path)
  await saveProjectRepositories(state, anchor, [web])
  const asked: string[] = []
  let release!: () => void
  const hung = new Promise<void>(resolve => { release = resolve })
  t.after(async () => release())
  // Each of these only answers once it is let go.
  const realPath = async (path: string): Promise<string> => { if (path !== slow && path !== slower) return realpath(path); asked.push(path); await hung; return path }
  const started = Date.now()
  await assert.rejects(saveProjectRepositories(state, anchor, [web, slow, slower], realPath, ROOM), /did not answer in time/)
  assert.ok(Date.now() - started < 5_000, 'the save waited for the volume')
  assert.deepEqual(asked.sort(), [slow, slower])
  // Nothing was saved: the links the person had are as they were.
  assert.deepEqual((await readProjectRepositories(state, anchor)).members, [{ path: web, folder: 'web' }])
  // A volume that has not come back is not asked again: this answers at once rather than at its deadline.
  const again = Date.now()
  await assert.rejects(saveProjectRepositories(state, anchor, [web, slow], realPath, 2_000), /did not answer in time/)
  assert.equal(asked.length, 2, 'a volume that had not answered was asked again')
  assert.ok(Date.now() - again < 1_500, 'the save waited for a volume that was already known to be silent')
  // Once the calls have come back, they are asked about again.
  release()
  await until(() => !rootHeld(slow) && !rootHeld(slower), 'the volumes that came back to be let go')
  const saved = await saveProjectRepositories(state, anchor, [web, slow, slower], realPath, ROOM)
  assert.deepEqual(saved.members.map(member => member.path), [web, slow, slower])
  assert.equal(asked.length, 4)
})

test('the repositories of a save are asked about together, so that a slow one does not hold up the next', async t => {
  const { root, anchor, state } = await project(t)
  const first = join(root, 'first'), second = join(root, 'second')
  for (const path of [first, second]) await repo(path)
  let askedSecond!: () => void
  const secondAsked = new Promise<void>(resolve => { askedSecond = resolve })
  // The first answers only once the second has been asked, which a save that asked one volume after another would not reach.
  const realPath = async (path: string): Promise<string> => { if (path === first) await secondAsked; if (path === second) askedSecond(); return path }
  const saved = await saveProjectRepositories(state, anchor, [first, second], realPath, 2_000)
  assert.deepEqual(saved.members.map(member => member.path), [first, second])
})

test('a linked repository that the wire is asked to save is saved where the host says it really is', async t => {
  const { anchor, web, state } = await project(t)
  const alias = join(anchor, 'alias')
  const ctx = { state, workspaces: { confineProjectRoot: async () => anchor, realPath: async (path: string) => path === alias ? web : path, refreshRoots: () => {} } } as unknown as HostContext
  const saved = await methods['workspace/repositories/set']!(ctx, { root: anchor, paths: [alias] }) as { members: unknown[] }
  assert.deepEqual(saved.members, [{ path: web, folder: 'web' }])
})

test('a linked repository replaced by a link to a wider folder is left out, even where that folder is a repository too', async t => {
  const { root, anchor, away, web, state } = await project(t)
  await saveProjectRepositories(state, anchor, [web, away])
  assert.deepEqual(await projectRootsFor(state, realpath, anchor), [{ path: away, real: away }])
  // The folder that holds it is a repository as well, so only where the link now leads can say the folder changed.
  await repo(dirname(away))
  await rm(away, { recursive: true })
  await symlink(dirname(away), away, 'dir')
  assert.equal((await lstat(away)).isSymbolicLink(), true)
  assert.equal(dirname(away), await realpath(root))
  assert.deepEqual(await projectRootsFor(state, realpath, anchor), [])
})

test('a linked repository that has stopped being a repository is left out, as it is when it is saved', async t => {
  const { anchor, away, web, state } = await project(t)
  await saveProjectRepositories(state, anchor, [web, away])
  assert.deepEqual(await projectRootsFor(state, realpath, anchor), [{ path: away, real: away }])
  await rm(join(away, '.git'), { recursive: true })
  assert.deepEqual(await projectRootsFor(state, realpath, anchor), [])
  // A `.git` file, which a linked worktree or a submodule has, is not a repository here either.
  await writeFile(join(away, '.git'), 'gitdir: /elsewhere\n')
  assert.deepEqual(await projectRootsFor(state, realpath, anchor), [])
  // It is a repository again once it has its directory back.
  await rm(join(away, '.git'))
  await repo(away)
  assert.deepEqual(await projectRootsFor(state, realpath, anchor), [{ path: away, real: away }])
})

test('a project nobody has open reaches nothing, and the disk is not asked', async t => {
  const { anchor, away, web, state } = await project(t)
  await saveProjectRepositories(state, anchor, [web, away])
  await state.forgetWorkspace(anchor)
  const asked: string[] = []
  assert.deepEqual(await projectRootsFor(state, async path => { asked.push(path); return path }, anchor), [])
  assert.deepEqual(asked, [])
})

test('a working folder that is not spelled absolutely is in no project, and the disk is not asked', async t => {
  const { anchor, away, web, state } = await project(t)
  await saveProjectRepositories(state, anchor, [web, away])
  const asked: string[] = []
  // Whatever the process was started in, a relative spelling must not lead into the project from there.
  const here = async (path: string) => { asked.push(path); return anchor }
  for (const cwd of ['', '.', 'acme', '../acme']) assert.deepEqual(await projectRootsFor(state, here, cwd), [])
  assert.deepEqual(asked, [])
})

test('a linked repository that is no longer a folder is left out', async t => {
  const { root, anchor, away, web, state } = await project(t)
  const gone = join(await realpath(root), 'gone'), swapped = join(await realpath(root), 'swapped')
  for (const path of [gone, swapped]) await repo(path)
  await saveProjectRepositories(state, anchor, [web, away, gone, swapped])
  await rm(gone, { recursive: true })
  await rm(swapped, { recursive: true })
  await writeFile(swapped, 'a file where the repository was')
  assert.deepEqual(await projectRootsFor(state, realpath, anchor), [{ path: away, real: away }])
  // Whatever answers for the path, a failure leaves the repository out as well.
  const failing = async (path: string) => { if (path === away) throw new Error('unreadable'); return path }
  assert.deepEqual(await projectRootsFor(state, failing, anchor), [])
})

test('a linked repository whose volume does not answer is left out when the deadline comes, and is not asked again while the call is out', async t => {
  const { root, anchor, away, web, state } = await project(t)
  const slow = join(await realpath(root), 'slow'); await repo(slow)
  await saveProjectRepositories(state, anchor, [web, away, slow])
  let calls = 0
  let release!: () => void
  const hung = new Promise<string>(resolve => { release = () => resolve(slow) })
  const realPath = (path: string): Promise<string> => { if (path !== slow) return realpath(path); calls += 1; return hung }
  t.after(async () => release())
  const started = Date.now()
  assert.deepEqual(await projectRootsFor(state, realPath, anchor, ROOM), [{ path: away, real: away }])
  assert.ok(Date.now() - started < 5_000, 'the answer waited for the volume')
  assert.equal(calls, 1)
  // A volume that has not come back is not asked again: this answers at once rather than at its deadline.
  const again = Date.now()
  assert.deepEqual(await projectRootsFor(state, realPath, anchor, 2_000), [{ path: away, real: away }])
  assert.equal(calls, 1, 'a volume that had not answered was asked again')
  assert.ok(Date.now() - again < 1_500, 'the answer waited for a volume that was already known to be silent')
  // Once the call has come back the repository is asked about again.
  release()
  await until(() => !rootHeld(slow), 'the volume that came back to be let go')
  assert.deepEqual(await projectRootsFor(state, realPath, anchor, ROOM), [{ path: away, real: away }, { path: slow, real: slow }])
  assert.equal(calls, 2)
})

test('a folder whose volume does not answer is in no project', async t => {
  const { anchor, away, web, state } = await project(t)
  await saveProjectRepositories(state, anchor, [web, away])
  let release!: () => void
  const hung = new Promise<string>(resolve => { release = () => resolve(anchor) })
  t.after(async () => release())
  const started = Date.now()
  // Only the stalled read is inside this window: the folder is placed first, and nothing else is read until it is.
  assert.deepEqual(await projectRootsFor(state, path => path === anchor ? hung : realpath(path), anchor, 50), [])
  assert.ok(Date.now() - started < 5_000, 'the answer waited for the volume')
})

test('a folder says whether it is in a project, what the project reaches from it, and that the disk answered for all of it', async t => {
  const { root, anchor, away, web, api, state } = await project(t)
  await saveProjectRepositories(state, anchor, [web, api, away])
  assert.deepEqual(await readProjectRoots(state, realpath, anchor), { project: [{ path: away, real: away }], settled: true })
  assert.deepEqual(await readProjectRoots(state, realpath, web), { project: [{ path: api, real: api }, { path: away, real: away }], settled: true })
  // A folder that holds the project, or one that is not in it, is in no project.
  assert.deepEqual(await readProjectRoots(state, realpath, root), { project: [], settled: true })
  assert.deepEqual(await readProjectRoots(state, realpath, away), { project: [], settled: true })
  // What an agent is handed is the same, and the merge says as much.
  assert.deepEqual((await projectRootsWith(state, realpath, web, undefined)).roots, [web, api, away])
  assert.equal((await projectRootsWith(state, realpath, root, undefined)).roots, undefined)
})

test('a project whose repositories were all unlinked has nothing left to reach, and is read to the end as before', async t => {
  const { root, anchor, away, web, state } = await project(t)
  await saveProjectRepositories(state, anchor, [web, away])
  await saveProjectRepositories(state, anchor, [])
  assert.deepEqual(await readProjectRoots(state, realpath, anchor), { project: [], settled: true })
  assert.deepEqual(await readProjectRoots(state, realpath, web), { project: [], settled: true })
  // The folder that holds it is still no part of it.
  assert.deepEqual(await readProjectRoots(state, realpath, root), { project: [], settled: true })
  // Its links were decided, so where a folder is is still read, and a disk that will not say is not taken for none left.
  const missing = async () => { throw Object.assign(new Error('no such file or directory'), { code: 'ENOENT' }) }
  assert.deepEqual(await readProjectRoots(state, missing, anchor), { project: [], settled: false })
})

test('a project nobody decided links for, or nobody has open, is not one a folder is in, and the disk is not asked', async t => {
  const { anchor, away, web, state } = await project(t)
  const asked: string[] = []
  const spy = async (path: string) => { asked.push(path); return path }
  // Open, and nothing was ever decided about its links.
  assert.deepEqual(await readProjectRoots(state, spy, anchor), { project: [], settled: true })
  // A record that holds no list of links, as a damaged or an older state can, is no decision either.
  await state.setPreferences({ projectRepositories: { [anchor]: { members: 'not a list' } } })
  assert.deepEqual(await readProjectRoots(state, spy, anchor), { project: [], settled: true })
  // Decided, and then closed: the links are kept with it, and count again when it is opened.
  await saveProjectRepositories(state, anchor, [web, away])
  await state.forgetWorkspace(anchor)
  assert.deepEqual(await readProjectRoots(state, spy, anchor), { project: [], settled: true })
  assert.deepEqual(asked, [])
})

test('a folder says whether it is in a project whose links were ever decided, open or closed, and the disk is not asked while none was', async t => {
  const { root, anchor, away, web, state } = await project(t)
  const asked: string[] = []
  const spy = async (path: string) => { asked.push(path); return realpath(path) }
  // Nobody decided anything for any project: no folder is in one that was, and none is read.
  assert.equal(await inDecidedProject(state, spy, anchor), false)
  assert.equal(await inDecidedProject(state, spy, web), false)
  // A record that holds no list of links is no decision either.
  await state.setPreferences({ projectRepositories: { [anchor]: { members: 'not a list' } } })
  assert.equal(await inDecidedProject(state, spy, anchor), false)
  assert.deepEqual(asked, [])
  // Decided: the project and what is inside it are in it, and what holds it, what lies beside it, and a linked repository
  // outside it are not.
  await saveProjectRepositories(state, anchor, [web, away])
  for (const [folder, inside] of [[anchor, true], [web, true], [join(anchor, 'docs'), true], [root, false], [away, false]] as const) {
    assert.equal(await inDecidedProject(state, realpath, folder), inside, folder)
  }
  // Reached through a link to the project, a folder is where it really is.
  const outside = await realpath(await mkdtemp(join(tmpdir(), 'hd-repos-decided-')))
  t.after(() => rm(outside, { recursive: true, force: true }))
  const via = join(outside, 'via'); await symlink(anchor, via, 'dir')
  assert.equal(await inDecidedProject(state, realpath, join(via, 'web')), true)
  // Closed, the links are kept with it, and the host may have given a repository from it: unlike what is handed to an
  // agent, which is only from an open project, this is where it may have to be taken back.
  await state.forgetWorkspace(anchor)
  assert.equal(await inDecidedProject(state, realpath, web), true)
  assert.deepEqual(await readProjectRoots(state, realpath, web), { project: [], settled: true })
  // And with none left: a link was decided, so one that was given earlier may still be held.
  await saveProjectRepositories(state, anchor, [])
  assert.equal(await inDecidedProject(state, realpath, anchor), true)
})

test('a folder that is not spelled absolutely, or that the disk will not place in time, is not said to be in a project or out of one', async t => {
  const { anchor, away, web, state } = await project(t)
  await saveProjectRepositories(state, anchor, [web, away])
  const asked: string[] = []
  const here = async (path: string) => { asked.push(path); return anchor }
  for (const cwd of ['', '.', 'acme', '../acme']) assert.equal(await inDecidedProject(state, here, cwd), undefined, cwd)
  assert.deepEqual(asked, [])
  // A folder that is not there, or that the disk fails for, says nothing either way.
  const missing = async () => { throw Object.assign(new Error('no such file or directory'), { code: 'ENOENT' }) }
  const failing = async () => { throw Object.assign(new Error('input/output error'), { code: 'EIO' }) }
  assert.equal(await inDecidedProject(state, missing, anchor), undefined)
  assert.equal(await inDecidedProject(state, failing, anchor), undefined)
  assert.equal(await inDecidedProject(state, async () => { throw new Error('unreadable') }, anchor), undefined)
  // A volume that does not answer when the deadline comes is not waited for.
  let release!: () => void
  const hung = new Promise<string>(resolve => { release = () => resolve(anchor) })
  t.after(async () => release())
  const started = Date.now()
  assert.equal(await inDecidedProject(state, path => path === anchor ? hung : realpath(path), anchor, 50), undefined)
  assert.ok(Date.now() - started < 5_000, 'the answer waited for the volume')
})

test('a project recorded under a folder that is not spelled absolutely is no project a folder is in', async t => {
  const { anchor, web, state } = await project(t)
  // As a damaged or an edited state can hold: a relative name is read against wherever the app was started, which is no folder anybody opened.
  const relativeAnchor = relative(process.cwd(), anchor)
  assert.notEqual(relativeAnchor, anchor)
  await state.setPreferences({ projectRepositories: { [relativeAnchor]: { members: [] }, '': { members: [] } } })
  assert.equal(await inDecidedProject(state, realpath, anchor), false)
  assert.equal(await inDecidedProject(state, realpath, web), false)
})

test('a working folder that is not spelled absolutely, or that the disk will not place, is not judged', async t => {
  const { anchor, away, web, state } = await project(t)
  await saveProjectRepositories(state, anchor, [web, away])
  const asked: string[] = []
  const here = async (path: string) => { asked.push(path); return anchor }
  for (const cwd of ['', '.', 'acme', '../acme']) assert.deepEqual(await readProjectRoots(state, here, cwd), { project: [], settled: false })
  assert.deepEqual(asked, [])
  // A folder that is not there, or that the disk fails for, is not said to be in no project.
  const missing = async () => { throw Object.assign(new Error('no such file or directory'), { code: 'ENOENT' }) }
  const failing = async () => { throw Object.assign(new Error('input/output error'), { code: 'EIO' }) }
  assert.deepEqual(await readProjectRoots(state, missing, anchor), { project: [], settled: false })
  assert.deepEqual(await readProjectRoots(state, failing, anchor), { project: [], settled: false })
  assert.deepEqual(await readProjectRoots(state, async () => { throw new Error('unreadable') }, anchor), { project: [], settled: false })
})

test('a working folder whose volume does not answer is not judged, and is not said to be in no project', async t => {
  const { anchor, away, web, state } = await project(t)
  await saveProjectRepositories(state, anchor, [web, away])
  let release!: () => void
  const hung = new Promise<string>(resolve => { release = () => resolve(anchor) })
  t.after(async () => release())
  const started = Date.now()
  // Only the stalled read is inside this window, as above.
  assert.deepEqual(await readProjectRoots(state, path => path === anchor ? hung : realpath(path), anchor, 50), { project: [], settled: false })
  assert.ok(Date.now() - started < 5_000, 'the answer waited for the volume')
})

test('a linked repository that is not there is an answer, and one the disk fails or does not answer for is not', async t => {
  const { root, anchor, away, web, state } = await project(t)
  const gone = join(root, 'gone'), swapped = join(root, 'swapped'), emptied = join(root, 'emptied'), unread = join(root, 'unread'), slow = join(root, 'slow')
  for (const path of [gone, swapped, emptied, unread, slow]) await repo(path)
  await saveProjectRepositories(state, anchor, [web, away, gone, swapped, emptied, unread, slow])
  await rm(gone, { recursive: true })
  await rm(swapped, { recursive: true })
  await writeFile(swapped, 'a file where the repository was')
  await rm(join(emptied, '.git'), { recursive: true })
  // Each of those is plainly not a repository now: the project reaches the others, and the disk has said all it can.
  const everyOneElse = [{ path: away, real: away }, { path: unread, real: unread }, { path: slow, real: slow }]
  assert.deepEqual(await readProjectRoots(state, realpath, anchor), { project: everyOneElse, settled: true })
  // The disk failing for one is no answer: it is left out, and what was left out is not known to be gone.
  const failing = async (path: string) => { if (path === unread) throw Object.assign(new Error('input/output error'), { code: 'EIO' }); return realpath(path) }
  assert.deepEqual(await readProjectRoots(state, failing, anchor), { project: [{ path: away, real: away }, { path: slow, real: slow }], settled: false })
  // Nor is a failure that names no errno, or a volume that does not answer when the deadline comes.
  const unreadable = async (path: string) => { if (path === unread) throw new Error('unreadable'); return realpath(path) }
  assert.deepEqual(await readProjectRoots(state, unreadable, anchor), { project: [{ path: away, real: away }, { path: slow, real: slow }], settled: false })
  let release!: () => void
  const hung = new Promise<string>(resolve => { release = () => resolve(slow) })
  t.after(async () => release())
  const started = Date.now()
  assert.deepEqual(await readProjectRoots(state, path => path === slow ? hung : realpath(path), anchor, ROOM),
    { project: [{ path: away, real: away }, { path: unread, real: unread }], settled: false })
  assert.ok(Date.now() - started < 5_000, 'the answer waited for the volume')
})

test('a linked repository whose .git the disk fails to read is not taken for one that stopped being a repository', async t => {
  const { anchor, away, web, state } = await project(t)
  await saveProjectRepositories(state, anchor, [web, away])
  const read = fsPromises.lstat
  const hook = t.mock.method(fsPromises, 'lstat', async (...args: Parameters<typeof read>) => {
    if (String(args[0]) === join(away, '.git')) throw Object.assign(new Error('input/output error'), { code: 'EIO' })
    return read(...args)
  })
  syncBuiltinESMExports()
  t.after(() => { hook.mock.restore(); syncBuiltinESMExports() })
  assert.deepEqual(await readProjectRoots(state, realpath, anchor), { project: [], settled: false })
  // It is left out of what an agent is handed, as it always was; only what the host may conclude from that differs.
  assert.deepEqual(await projectRootsFor(state, realpath, anchor), [])
  hook.mock.restore()
  syncBuiltinESMExports()
  assert.deepEqual(await readProjectRoots(state, realpath, anchor), { project: [{ path: away, real: away }], settled: true })
})

test('the folders asked for are those beyond the working folder that the host would not have given itself', () => {
  const cwd = '/w/acme'
  const derived = [{ path: '/shared/link', real: '/shared/ui' }, { path: '/shared/api', real: '/shared/api' }]
  assert.deepEqual(extraRoots(undefined, cwd), [])
  assert.deepEqual(extraRoots([cwd, '/shared/api', '/'], cwd), ['/shared/api', '/'])
  assert.deepEqual(requestedRoots(undefined, cwd, derived), [])
  assert.deepEqual(requestedRoots([cwd], cwd, derived), [])
  // The project's own, as it was linked and as it leads.
  assert.deepEqual(requestedRoots([cwd, '/shared/link', '/shared/ui', '/shared/api'], cwd, derived), [])
  // Anything else is a caller's: a folder beyond them, one inside a linked repository, one that holds it, a relative one.
  assert.deepEqual(requestedRoots([cwd, '/shared/api', '/'], cwd, derived), ['/'])
  assert.deepEqual(requestedRoots([cwd, '/shared/ui/inner', '/shared', 'shared/api'], cwd, derived), ['/shared/ui/inner', '/shared', 'shared/api'])
  // With nothing derived, every folder beyond the working one is asked for.
  assert.deepEqual(requestedRoots([cwd, '/shared/api'], cwd, []), ['/shared/api'])
})

test('of the folders a conversation holds, the ones the host could have given are the repositories linked under any project, open or closed', async t => {
  const { root, anchor, away, web, api, state } = await project(t)
  const notes = join(root, 'notes'); await mkdir(notes)
  await saveProjectRepositories(state, anchor, [web, api, away])
  // A link as it was saved is the host's, and any other folder is not; what is left keeps the order it came in.
  assert.deepEqual(await withoutGifts(state, realpath, [notes, web, away, api]), [notes])
  assert.deepEqual(await withoutGifts(state, realpath, [notes]), [notes])
  assert.deepEqual(await withoutGifts(state, realpath, []), [])
  // Closing the project keeps its links, which are as much the host's to take back as they were.
  await state.forgetWorkspace(anchor)
  assert.deepEqual(await withoutGifts(state, realpath, [web, notes, away]), [notes])
})

test('a repository unlinked since is saved under no project, and is the host\'s only where the host remembers having given it', async t => {
  const { root, anchor, away, web, state } = await project(t)
  const notes = join(root, 'notes'); await mkdir(notes)
  await saveProjectRepositories(state, anchor, [web, away])
  await saveProjectRepositories(state, anchor, [web])
  // Saved nowhere, it is the same as a folder the person added.
  assert.deepEqual(await withoutGifts(state, realpath, [away, notes]), [away, notes])
  // Remembered as a gift, it is the host's again, and the folder the person added is still not.
  assert.deepEqual(await withoutGifts(state, realpath, [away, notes], [away]), [notes])
  // And so it is where nothing at all is saved: a project whose links were all taken away.
  await saveProjectRepositories(state, anchor, [])
  assert.deepEqual(await withoutGifts(state, realpath, [web, away, notes], [web, away]), [notes])
})

test('a folder is the host\'s by where it leads when its spelling names none, and by the system folders\' two names as everywhere', async t => {
  const { root, anchor, away, web, state } = await project(t)
  const notes = join(root, 'notes'); await mkdir(notes)
  await saveProjectRepositories(state, anchor, [web, away])
  const toAway = join(root, 'to-away'), toNotes = join(root, 'to-notes')
  await symlink(away, toAway, 'dir')
  await symlink(notes, toNotes, 'dir')
  // A link to a repository that is linked is that repository; a link to a folder that is not stays the person's.
  assert.deepEqual(await withoutGifts(state, realpath, [toAway, toNotes, notes]), [toNotes, notes])
  // Where the host remembers having given the folder it leads to, it is the host's too.
  assert.deepEqual(await withoutGifts(state, realpath, [toAway, toNotes], [notes]), [])
  if (process.platform === 'darwin') {
    const spelled = away.replace(/^\/private/, '')
    assert.notEqual(spelled, away)
    // Named by spelling alone: the disk is not asked where this leads.
    assert.deepEqual(await withoutGifts(state, async () => { throw new Error('asked') }, [spelled]), [])
  }
})

test('a folder the disk will not place in time, or at all, is left in, and is not waited for or asked about again while its call is out', async t => {
  const { root, anchor, away, web, state } = await project(t)
  const notes = join(root, 'notes'), slow = join(root, 'slow'), unread = join(root, 'unread')
  for (const path of [notes, slow, unread]) await mkdir(path)
  await saveProjectRepositories(state, anchor, [web, away])
  // A folder that is not there, one the disk fails for, and one that fails with no errno: none is known to be the host's.
  for (const failure of [Object.assign(new Error('no such file or directory'), { code: 'ENOENT' }), Object.assign(new Error('input/output error'), { code: 'EIO' }), new Error('unreadable')]) {
    const failing = async (path: string) => { if (path === unread) throw failure; return realpath(path) }
    assert.deepEqual(await withoutGifts(state, failing, [unread, notes, away]), [unread, notes], String(failure))
  }
  let calls = 0
  let release!: () => void
  const hung = new Promise<string>(resolve => { release = () => resolve(away) })
  t.after(async () => release())
  const realPath = (path: string): Promise<string> => { if (path !== slow) return realpath(path); calls += 1; return hung }
  const started = Date.now()
  // A folder the disk does not place in time is left in, as one it places and finds is not the host's is, and a saved
  // link is named by its spelling: a busy disk cannot change this answer, only the stalled read is waited out.
  assert.deepEqual(await withoutGifts(state, realPath, [slow, notes, web], [], 50), [slow, notes])
  assert.ok(Date.now() - started < 5_000, 'the answer waited for the volume')
  assert.equal(calls, 1)
  // Held until its call has come back: this answers at once, without asking again, and with it left in.
  const again = Date.now()
  assert.deepEqual(await withoutGifts(state, realPath, [slow, notes], [], 2_000), [slow, notes])
  assert.equal(calls, 1, 'a volume that had not answered was asked again')
  assert.ok(Date.now() - again < 1_500, 'the answer waited for a volume that was already known to be silent')
})

test('nothing is asked of the disk where nothing is linked or given, nor for a folder that is not spelled absolutely', async t => {
  const { root, anchor, away, web, state } = await project(t)
  const notes = join(root, 'notes'); await mkdir(notes)
  const asked: string[] = []
  const spy = async (path: string) => { asked.push(path); return realpath(path) }
  // Nothing is saved, nor remembered: nothing could have been the host's, and no folder needs placing.
  assert.deepEqual(await withoutGifts(state, spy, [notes, 'shared/api']), [notes, 'shared/api'])
  assert.deepEqual(asked, [])
  await saveProjectRepositories(state, anchor, [web, away])
  // A relative spelling is read against wherever the app was started, which is no folder anybody opened.
  assert.deepEqual(await withoutGifts(state, spy, ['shared/api', '../away', notes, '']), ['shared/api', '../away', notes, ''])
  assert.deepEqual(asked, [notes])
})
