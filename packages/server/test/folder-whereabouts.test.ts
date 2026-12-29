import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { chmod, mkdir, mkdtemp, realpath, rename, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'

import { FolderAbsentError, folderAbsence } from '../src/folder-absence.js'
import { locateFolders, samePlaceUnderHome } from '../src/folder-whereabouts.js'
import * as gitOps from '../src/git-ops.js'
import { readWorkspaceFolder } from '../src/workspace.js'
import { Client, start, stop } from './fixtures/harness.js'

/**
 * A project folder that moved — the person changed macOS accounts, so the
 * home folder changed and the same projects sit at the same place under the
 * new one. The desk still knows each project by its old absolute path, and it
 * must say the folder is not there, never that Git failed, and offer the
 * folder at the same place under the current home.
 */

const gitIn = (cwd: string, ...args: string[]) => promisify(execFile)('git', ['-C', cwd, ...args])

/** Two homes side by side under a temporary `Users`: the old account's and the current one. */
const homes = async (t: { after: (fn: () => Promise<void>) => void }) => {
  const scratch = await realpath(await mkdtemp(join(tmpdir(), 'hd-moved-home-')))
  t.after(async () => {
    await chmod(join(scratch, 'Users', 'old'), 0o755).catch(() => undefined)
    await rm(scratch, { recursive: true, force: true })
  })
  const users = join(scratch, 'Users')
  const old = join(users, 'old')
  const home = join(users, 'new')
  await mkdir(home, { recursive: true })
  return { scratch, users, old, home }
}

test('the same place under the current home is a sibling home with the same rest', () => {
  assert.equal(samePlaceUnderHome('/Users/user/code/app', '/Users/user2'), '/Users/user2/code/app')
  assert.equal(samePlaceUnderHome('/home/user/src/app', '/home/user2'), '/home/user2/src/app')
  // Under the current home already: nothing moved with the home.
  assert.equal(samePlaceUnderHome('/Users/user2/code/app', '/Users/user2'), null)
  // Another account's home itself, and a path outside every home, are no place.
  assert.equal(samePlaceUnderHome('/Users/user', '/Users/user2'), null)
  assert.equal(samePlaceUnderHome('/opt/code/app', '/Users/user2'), null)
  assert.equal(samePlaceUnderHome('relative/app', '/Users/user2'), null)
})

test('a missing folder is missing, not a folder outside any repository', async (t) => {
  const { scratch, old, home } = await homes(t)
  const plain = join(scratch, 'plain')
  await mkdir(plain)
  const gone = join(old, 'code', 'app')

  const [missing, notRepository] = await locateFolders([gone, plain], { home })
  assert.deepEqual(missing, { path: gone, state: 'missing', message: `app isn't at ${gone} anymore.`, found: null })
  assert.deepEqual(notRepository, { path: plain, state: 'present' })

  // The Git reads keep their answers: a plain folder and a missing one have no repository,
  // and Git is not asked about the missing one.
  const signal = AbortSignal.timeout(10_000)
  assert.equal(await gitOps.checkedTopLevel(plain, signal), null)
  assert.equal(await gitOps.checkedTopLevel(gone, signal), null)
})

test('a moved home offers the folder at the same place under the current home', async (t) => {
  const { old, home } = await homes(t)
  const gone = join(old, 'code', 'app')
  const copy = join(home, 'code', 'app')
  await mkdir(copy, { recursive: true })

  const [where] = await locateFolders([gone], { home, known: [{ path: gone, name: 'Storefront' }] })
  assert.deepEqual(where, { path: gone, state: 'missing', message: `Storefront isn't at ${gone} anymore.`, found: copy })
})

test('another account’s home is unreachable, said without Git, and still offers the same place', async (t) => {
  const { old, home } = await homes(t)
  const kept = join(old, 'code', 'app')
  await mkdir(kept, { recursive: true })
  await gitIn(kept, 'init', '-q')
  await mkdir(join(home, 'code', 'app'), { recursive: true })
  await chmod(old, 0o000)

  const [where] = await locateFolders([kept], { home })
  assert.equal(where?.state, 'unreachable')
  assert.equal(where?.state === 'unreachable' && where.message, `app at ${kept} can't be opened from this account.`)
  assert.equal(where?.state === 'unreachable' && where.found, join(home, 'code', 'app'))

  // The repository lookup refuses in the disk's terms, not as a Git failure.
  await assert.rejects(() => gitOps.commonDir(kept, AbortSignal.timeout(10_000)), (error: unknown) =>
    error instanceof FolderAbsentError && error.absence === 'unreachable' && !/Git/.test(error.message))
})

test('a folder moved to another known place is found by its recorded identity', async (t) => {
  const { scratch, home } = await homes(t)
  const before = join(scratch, 'projects', 'app')
  const after = join(scratch, 'archive', 'app-renamed')
  await mkdir(before, { recursive: true })
  await mkdir(join(scratch, 'archive'))
  const identity = (await readWorkspaceFolder(before)).identity
  assert.ok(identity, 'this volume reports a directory identity')
  await rename(before, after)

  const [where] = await locateFolders([before], {
    home,
    known: [{ path: before, identity, name: 'app' }, { path: after, name: 'app-renamed' }],
  })
  assert.equal(where?.state === 'missing' && where.found, after)
})

test('a folder that is there and is another one now is changed, not missing and not unmarked', async (t) => {
  const { scratch, home } = await homes(t)
  const first = join(scratch, 'first'), second = join(scratch, 'second'), kept = join(scratch, 'kept'), linked = join(scratch, 'linked')
  for (const path of [first, second, kept]) await mkdir(path)
  await symlink(second, linked)
  const known = await Promise.all([first, second, kept].map(async path => ({ path, realPath: path, name: `The ${path.split('/').at(-1)}`, identity: (await readWorkspaceFolder(path)).identity! })))
  // Two saved folders come back from a copy of the disk: the same paths, other folders.
  for (const path of [first, second]) { await rename(path, `${path}-before`); await mkdir(path) }

  const changed = (path: string, name: string) => ({ path, state: 'changed', message: `${name} at ${path} changed since you opened it. Open it again to use it.`, found: path })
  assert.deepEqual(await locateFolders([first, second, kept, scratch], { home, known }),
    [changed(first, 'The first'), changed(second, 'The second'), { path: kept, state: 'present' }, { path: scratch, state: 'present' }])

  // One row of two that matches is enough, and a folder with no recorded identity says nothing.
  const now = (await readWorkspaceFolder(first)).identity!
  assert.deepEqual(await locateFolders([first], { home, known: [...known, { path: first, identity: now }] }), [{ path: first, state: 'present' }])
  assert.deepEqual(await locateFolders([first], { home, known: [{ path: first }] }), [{ path: first, state: 'present' }])

  // Opened through a link that leads elsewhere now: the folder behind it is gone, the one the person chose is there.
  const [behind] = await locateFolders([`${second}-gone`], { home, known: [{ path: linked, realPath: `${second}-gone`, name: 'Shop', identity: '1:2:3' }] })
  assert.deepEqual(behind, { path: `${second}-gone`, state: 'changed', message: `Shop at ${linked} changed since you opened it. Open it again to use it.`, found: linked })
})

test('a moved folder is offered over a copy of its disk, and neither is offered when the two cannot be told apart', async () => {
  const gone = '/work/app', moved = '/work/app-renamed', copy = '/Volumes/copy/app'
  const disk = (numbers: Record<string, number>) => async (path: string) => {
    if (numbers[path] === undefined) throw Object.assign(new Error('gone'), { code: 'ENOENT' })
    return { path, identity: `${numbers[path]}:42:1700000000000000000` }
  }
  const look = async (numbers: Record<string, number>) => {
    const [where] = await locateFolders([gone], {
      home: '/Users/dev', reader: disk(numbers),
      known: [{ path: gone, identity: '16777233:42:1700000000000000000', name: 'app' }, { path: copy, name: 'app' }, { path: moved, name: 'app' }],
    })
    return where && 'found' in where ? where.found : undefined
  }
  assert.equal(await look({ [copy]: 16777240, [moved]: 16777233 }), moved)
  assert.equal(await look({ [copy]: 16777240, [moved]: 16777234 }), null)
  assert.equal(await look({ [moved]: 16777234 }), moved)
})

test('folderAbsence reads only the disk failures that mean gone or not ours', () => {
  assert.equal(folderAbsence(Object.assign(new Error('x'), { code: 'ENOENT' })), 'missing')
  assert.equal(folderAbsence(Object.assign(new Error('x'), { code: 'ENOTDIR' })), 'missing')
  assert.equal(folderAbsence(Object.assign(new Error('x'), { code: 'EACCES' })), 'unreachable')
  assert.equal(folderAbsence(Object.assign(new Error('x'), { code: 'EIO' })), null)
  assert.equal(folderAbsence(new Error('Git could not confirm which repository this folder belongs to. Try again.')), null)
})

test('over the wire: locate names the folder found, and opening a missing folder says it is missing', async (t) => {
  const { old, home } = await homes(t)
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())

  const before = join(old, 'code', 'app')
  await mkdir(before, { recursive: true })
  await client.call('workspace/open', { path: before })
  // The account moved: the project now sits at the same place under the new home.
  await mkdir(join(home, 'code'), { recursive: true })
  await rename(before, join(home, 'code', 'app'))

  const previousHome = process.env['HOME']
  process.env['HOME'] = home
  t.after(() => { if (previousHome === undefined) delete process.env['HOME']; else process.env['HOME'] = previousHome })

  const where = await client.call('workspace/locate', { paths: [before] }) as readonly unknown[]
  assert.deepEqual(where, [{ path: before, state: 'missing', message: `app isn't at ${before} anymore.`, found: join(home, 'code', 'app') }])

  await assert.rejects(() => client.call('workspace/open', { path: before }), (error: Error & { code?: string }) =>
    error.message === `app isn't at ${before} anymore.` && error.code === 'folderAbsent')
  // Using the folder found is an ordinary open.
  const opened = await client.call('workspace/open', { path: join(home, 'code', 'app') }) as { path: string }
  assert.equal(opened.path, join(home, 'code', 'app'))
})

test('over the wire: a project whose folder is another one now is changed until it is opened again', async (t) => {
  const { scratch } = await homes(t)
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const folder = join(scratch, 'shop')
  await mkdir(folder)
  await client.call('workspace/open', { path: folder })
  await rename(folder, `${folder}-before`)
  await mkdir(folder)
  const state = async () => (await client.call('workspace/locate', { paths: [folder] }) as readonly { state: string }[])[0]!.state
  assert.equal(await state(), 'changed')
  await client.call('workspace/open', { path: folder })
  assert.equal(await state(), 'present')
})
