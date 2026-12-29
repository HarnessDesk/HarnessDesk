import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { statSync } from 'node:fs'
import { mkdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { runtimeId, sessionId } from '@harnessdesk/protocol'

import { otherFolderIdentity } from '../src/folder-identity.js'
import { locateFolders } from '../src/folder-whereabouts.js'
import { SessionIndex } from '../src/session-index.js'
import { StateStore, type WorkspaceRecord } from '../src/state.js'
import { readWorkspaceFolder, sameWorkspaceFolder } from '../src/workspace.js'
import { evidenceDesk, until } from './fixtures/evidence-desk.js'
import { CHANGED, replacedChat } from './fixtures/replaced-folder.js'
import { tempDir } from './scratch.js'

/**
 * An older folder unpacked or copied into a project moves the project folder's birth time back on macOS. It is the
 * same folder. One made again at the path, or one given the inode of a deleted folder, is born later and is another.
 */

const mac = { skip: process.platform !== 'darwin' }
const FOLDER = '/work/storefront'
/** The disk the person's home folder is on, and one that can be taken out and have another put in its place. */
const HERE = statSync(homedir(), { bigint: true }).dev, AWAY = HERE + 1n

const onPlatform = (t: TestContext, platform: NodeJS.Platform): void => {
  const real = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', { ...real, value: platform })
  t.after(() => Object.defineProperty(process, 'platform', real))
}

/** What each place that recognises a folder says of one saved with `saved` and read now as `read`. */
const verdicts = async (t: TestContext, saved: string, read: string) => {
  const home = tempDir('hd-unpacked-')
  const index = new SessionIndex(join(home, 'sessions.sqlite'))
  t.after(() => index.close())
  const runtime = runtimeId('fake'), id = sessionId('s1')
  index.upsert({ runtime, id, cwd: FOLDER, title: 'Cart', preview: null, createdAt: 1, updatedAt: 1, status: { type: 'notLoaded' } }, { origin: 'desk', archived: false })
  index.captureFolder(runtime, id, FOLDER, { path: FOLDER, identity: saved })
  index.putRepo(FOLDER, { repo: null, exists: true, folder: { path: FOLDER, identity: read }, checkedAt: 1 })
  const row = index.get(runtime, id)!
  const state = new StateStore(join(home, 'state.json'))
  await state.load()
  const entry = (folderIdentity: string): WorkspaceRecord => ({ path: FOLDER, realPath: FOLDER, name: 'storefront', lastOpenedAt: 1, folderIdentity })
  await state.touchWorkspace(entry(saved))
  await state.rememberApprovalsFolder(FOLDER, true)
  const was = state.state.workspaces[0]!.id
  await state.touchWorkspace(entry(read))
  const [where] = await locateFolders([FOLDER], { home: '/home/jane', known: [{ path: FOLDER, identity: saved }], reader: async path => ({ path, identity: read }) })
  return {
    reply: !otherFolderIdentity(saved, read),
    list: row.folderGone === false && row.folderReplaced === undefined,
    project: sameWorkspaceFolder({ path: FOLDER, identity: read }, { path: FOLDER, identity: saved }),
    located: where!.state === 'present',
    keepsId: state.state.workspaces[0]!.id === was,
    keepsApprovals: state.approvalsSnapshot().folders.includes(FOLDER),
  }
}
const all = (same: boolean) => ({ reply: same, list: same, project: same, located: same, keepsId: same, keepsApprovals: same })

test('on macOS the same device and inode born earlier is the same folder, everywhere a folder is recognised', async t => {
  onPlatform(t, 'darwin')
  assert.deepEqual(await verdicts(t, `${HERE}:42:2000`, `${HERE}:42:1000`), all(true))
  // Not by how the numbers read as text.
  assert.deepEqual(await verdicts(t, `${HERE}:42:1000`, `${HERE}:42:999`), all(true))
})

test('a later birth on the same inode, no birth, another inode and another device are another folder', async t => {
  onPlatform(t, 'darwin')
  for (const [saved, read] of [[`${HERE}:42:1000`, `${HERE}:42:2000`], [`${HERE}:42:999`, `${HERE}:42:1000`], [`${HERE}:42:1000`, `${HERE}:42:0`], [`${HERE}:42:0`, `${HERE}:42:1000`], [`${HERE}:42:2000`, `${HERE}:43:1000`], [`${HERE}:42:2000`, '8:42:1000']] as const) {
    assert.deepEqual(await verdicts(t, saved, read), all(false), `${saved} then ${read}`)
  }
})

test('off macOS an earlier birth is another folder', async t => {
  onPlatform(t, 'linux')
  assert.deepEqual(await verdicts(t, `${HERE}:42:2000`, `${HERE}:42:1000`), all(false))
})

test('the earlier birth is saved with the conversation, and with nothing else', t => {
  onPlatform(t, 'darwin')
  const index = new SessionIndex(join(tempDir('hd-unpacked-index-'), 'sessions.sqlite'))
  t.after(() => index.close())
  const runtime = runtimeId('fake')
  const saved = { mine: `${HERE}:42:2000`, later: `${HERE}:42:500`, other: `${HERE}:43:2000` }
  for (const [name, identity] of Object.entries(saved)) {
    index.upsert({ runtime, id: sessionId(name), cwd: FOLDER, title: name, preview: null, createdAt: 1, updatedAt: 1, status: { type: 'notLoaded' } }, { origin: 'desk', archived: false })
    index.captureFolder(runtime, sessionId(name), FOLDER, { path: FOLDER, identity })
  }
  index.putRepo(FOLDER, { repo: null, exists: true, folder: { path: FOLDER, identity: `${HERE}:42:1000` }, checkedAt: 1 })
  const now = Object.fromEntries(Object.keys(saved).map(name => [name, index.folder(runtime, sessionId(name))!.binding.identity]))
  assert.deepEqual(now, { ...saved, mine: `${HERE}:42:1000` })
})

const WAYS: Record<string, (from: string, to: string) => void> = {
  'rsync -a': (from, to) => { execFileSync('rsync', ['-a', `${from}/`, `${to}/`]) },
  'cp -Rp': (from, to) => { execFileSync('cp', ['-Rp', `${from}/.`, `${to}/`]) },
  'tar -xf': (from, to) => {
    execFileSync('tar', ['-cf', `${from}.tar`, '-C', from, './'])
    execFileSync('tar', ['-xf', `${from}.tar`, '-C', to])
  },
}

for (const [name, unpack] of Object.entries(WAYS)) {
  test(`${name} of an older folder into the project leaves everything as it was`, mac, async t => {
    const state = new StateStore(join(tempDir('hd-unpacked-state-'), 'state.json'))
    const chat = await replacedChat(t, { state })
    await state.rememberApprovalsFolder(chat.path, true)
    const id = state.state.workspaces.find(one => one.path === chat.path)!.id
    const before = (await readWorkspaceFolder(chat.path)).identity!
    const older = join(chat.home, 'older')
    await mkdir(older)
    await writeFile(join(older, 'from-before.txt'), 'older\n')
    await utimes(older, new Date('2020-01-01'), new Date('2020-01-01'))
    unpack(older, chat.path)
    const after = (await readWorkspaceFolder(chat.path)).identity!
    assert.deepEqual(after.split(':').slice(0, 2), before.split(':').slice(0, 2))
    assert.ok(BigInt(after.split(':')[2]!) < BigInt(before.split(':')[2]!), 'the command moved the birth time back')

    // The project's own check, then a reply, then the list.
    const [where] = await chat.host.call('workspace/locate', { paths: [chat.path] })
    assert.equal(where!.state, 'present')
    assert.equal(await chat.host.call('workspace/verifyFolder', { folder: { path: chat.path, identity: before } }), true)
    await chat.say('after')
    assert.deepEqual(chat.heard, ['first', 'after'])
    const row = await chat.rowWhen(one => one.folderBinding?.identity === after, 'the earlier birth to be saved with the chat')
    assert.equal(row.folderGone, false)
    assert.equal(row.folderReplaced, undefined)
    assert.equal(row.folderSince, undefined, 'its turns are still of this folder')
    await until(() => state.state.workspaces.find(one => one.path === chat.path)!.folderIdentity === after || null, 'the earlier birth to be saved with the project', 15_000)
    await until(async () => (await readFile(join(state.directory, 'state.json'), 'utf8')).includes(after) || null, 'the project to be written')

    await chat.host.call('workspace/open', { path: chat.path })
    assert.equal(state.state.workspaces.find(one => one.path === chat.path)!.id, id)
    assert.ok(state.approvalsSnapshot().folders.includes(chat.path), 'its Approvals choice is still there')

    // Deleted and made again, it is another folder.
    chat.live().finish()
    await chat.replace()
    await assert.rejects(chat.say('later'), CHANGED)
  })
}

const measured = (stateDir: string, path: string): string | null => {
  const db = new DatabaseSync(join(stateDir, 'sessions.sqlite'))
  db.exec('PRAGMA busy_timeout = 2000')
  try { return (db.prepare('SELECT folder_identity FROM repos WHERE cwd=?').get(path)?.folder_identity ?? null) as string | null } finally { db.close() }
}

test('a refused reply has the folder measured again, so that a chat on screen says so at once', async t => {
  const chat = await replacedChat(t)
  await chat.rowWhen(one => one.folderGone === false, 'the folder to be measured')
  await chat.replace()
  const now = (await readWorkspaceFolder(chat.path)).identity!
  await assert.rejects(chat.say('sent'), CHANGED)
  // Read from the file: asking the host for the list could measure it as well.
  await until(() => measured(chat.stateDir, chat.path) === now || null, 'the folder to be measured again')
})

test('a phone that adds words to a turn in a replaced folder hears a refusal, and its key is free', async t => {
  const chat = await replacedChat(t)
  await chat.say('running')
  await chat.replace()
  const ask = { id: `${chat.at.runtime}:${chat.at.sessionId}`, text: 'and this', key: '0b9d4c1e-3a7f-4e2b-8c55-91d2a6f7e001', phone: 'phone-1', device: { id: 'phone:phone-1', label: 'Jane’s phone' } }
  const steer = () => chat.host.call('workspace/session/steer', ask as never) as Promise<{ state?: string; code?: string; problem?: string }>
  for (const time of ['first', 'second']) {
    const answer = await steer()
    assert.equal(answer.code, 'failed', time)
    assert.match(answer.problem ?? '', CHANGED)
  }
  assert.equal(chat.live().steers.length, 0)
  // Where the folder is no longer in the way, the same key adds the words.
  const db = new DatabaseSync(join(chat.stateDir, 'sessions.sqlite'))
  db.prepare('UPDATE session_folders SET identity=NULL').run()
  db.close()
  assert.deepEqual(await steer(), { state: 'added' })
  assert.equal(chat.live().steers.length, 1)
})

test('a phone whose words may have reached the agent is still told to look', async t => {
  const chat = await replacedChat(t)
  await chat.say('running')
  const live = chat.live()
  live.steer = async () => { throw new Error('The agent went away') }
  const answer = await chat.host.call('workspace/session/steer', { id: `${chat.at.runtime}:${chat.at.sessionId}`, text: 'and this',
    key: '0b9d4c1e-3a7f-4e2b-8c55-91d2a6f7e002', phone: 'phone-1', device: { id: 'phone:phone-1', label: 'Jane’s phone' } } as never) as { code?: string }
  assert.equal(answer.code, 'keyUsed')
})

test('a folder replaced while the agent is being opened takes no words', async t => {
  const chat = await replacedChat(t)
  await chat.stop()
  const desk = await evidenceDesk(t, {}, { stateDir: chat.stateDir, repo: chat.repo })
  const heard: string[] = []
  desk.runtime.onSend = (_session, text) => { heard.push(text) }
  const resume = desk.runtime.resumeSession.bind(desk.runtime)
  let opened = 0
  desk.runtime.resumeSession = async (id, options) => {
    if (id === chat.made.id && opened++ === 0) await chat.replace()
    return resume(id, options)
  }
  await assert.rejects(desk.host.call('turn/send', { ...chat.at, input: [{ type: 'text', text: 'after the restart' }] }), CHANGED)
  assert.equal(opened, 1, 'the agent was opened for it')
  assert.deepEqual(heard, [])
})

test('a worktree of another repository at the path is listed as the worktree it is', async t => {
  const chat = await replacedChat(t)
  const main = join(chat.home, 'main')
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.email=dev@example.com', '-c', 'user.name=Jane Doe', ...args])
  await mkdir(main)
  git(main, 'init', '-q', '-b', 'main')
  git(main, 'commit', '-q', '--allow-empty', '-m', 'first')
  await rm(chat.path, { recursive: true })
  git(main, 'worktree', 'add', '-q', chat.path)
  const row = await chat.rowWhen(one => one.folderReplaced === true, 'the replaced folder to be measured')
  assert.deepEqual(row.repo, { root: main, worktree: true })
})

test('on another disk an earlier birth is another folder: a disk put in its place has the same number and inodes', mac, async t => {
  // Two disks of one name, mounted one after the other, gave their `project` folders 16777283:16 both times.
  assert.deepEqual(await verdicts(t, `${AWAY}:16:2000`, `${AWAY}:16:1000`), all(false))
  assert.deepEqual(await verdicts(t, `${AWAY}:16:2000`, `${AWAY}:16:2000`), all(true))
})
