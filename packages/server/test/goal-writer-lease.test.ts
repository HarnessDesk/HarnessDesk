import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { acquireDeskWriter, onLocalDisk, processStart } from '../src/goals/writer-lease.js'
import { tempDir } from './scratch.js'

/** The number of a process that runs until the test is over, and no longer than this one. */
const running = async (t: TestContext): Promise<number> => {
  const child = spawn(process.execPath, ['-e', 'process.stdin.resume()'], { stdio: ['pipe', 'ignore', 'ignore'] })
  t.after(() => { child.kill() })
  await once(child, 'spawn')
  return child.pid!
}

test('a second writer refuses and an ordinary release admits the next one', async () => {
  const home = tempDir('hd-goal-writer-')
  const first = await acquireDeskWriter(home)
  await assert.rejects(acquireDeskWriter(home), /Another desk holds this state directory/)
  await first.release()
  const second = await acquireDeskWriter(home)
  await second.release()
})

test('release never removes a lock whose token changed', async () => {
  const home = tempDir('hd-goal-writer-token-')
  const first = await acquireDeskWriter(home)
  const file = join(home, 'desk-writer.lock')
  const owner = JSON.parse(await readFile(file, 'utf8'))
  await writeFile(file, JSON.stringify({ ...owner, token: 'replacement' }))
  await first.release()
  assert.equal(JSON.parse(await readFile(file, 'utf8')).token, 'replacement')
})

test('a demonstrably dead owner is recovered under the recovery directory', async () => {
  const home = tempDir('hd-goal-writer-dead-')
  await writeFile(join(home, 'desk-writer.lock'), JSON.stringify({ version: 1, pid: 2147483647, token: 'dead', startedAt: 1 }))
  const lease = await acquireDeskWriter(home)
  assert.equal(JSON.parse(await readFile(join(home, 'desk-writer.lock'), 'utf8')).pid, process.pid)
  await lease.release()
})

test('a lock is left over when its number means another process now, and only where that can be seen', async t => {
  const home = tempDir('hd-goal-writer-reused-')
  const file = join(home, 'desk-writer.lock')
  // The number is a running process's, as after a power cut.
  const pid = await running(t)
  const left = (start: unknown) => JSON.stringify({ version: 1, pid, token: 'left', startedAt: 1, start })
  const was = { space: 'machine', boot: 'boot-1', tick: '71', localDisk: true }
  const same = { ...was, boot: 'boot-2' }
  const now = { space: 'machine', boot: 'boot-2', tick: '80' }
  const me = { space: 'machine', boot: 'boot-2', tick: '90' }
  type Look = typeof now | null
  const acquire = (number: Look, { mine = me, disk = true }: { mine?: Look, disk?: boolean } = {}) =>
    acquireDeskWriter(home, undefined, async asked => asked === pid ? number : mine, async () => disk)
  const kept: readonly [string, unknown, Look, { mine?: Look, disk?: boolean }?][] = [
    ['its owner runs', same, { ...now, tick: '71' }],
    ['this boot, and the number cannot be looked up', same, null],
    ['another container, this boot', { ...same, space: 'container-1' }, now],
    ['another container, which says another boot', { ...was, space: 'container-1' }, now],
    ['another machine from the same image, both over the network', { ...was, localDisk: undefined }, now, { disk: false }],
    ['another machine from the same image, which has the folder from this file server over the network', { ...was, localDisk: undefined }, now],
    ['another machine from the same image, whose disk this one has over the network', was, now, { disk: false }],
    ['a lock from before locks said this', undefined, now],
    ['a start that is none', 'boot-1', now],
    ['an empty start', null, now],
    ['no boot', { ...was, boot: undefined }, now],
    ['an empty boot', { ...was, boot: '' }, now],
    ['a boot that is a number', { ...was, boot: 1 }, now],
    ['a boot that is an object', { ...was, boot: {} }, now],
    ['no tick', { ...was, tick: undefined }, now],
    ['an empty tick', { ...same, tick: '' }, now],
    ['a tick that is a number', { ...same, tick: 80 }, now],
    ...[undefined, null, false, 'true', 1, {}, [true]].map((localDisk): [string, unknown, Look] => [`a disk that is ${JSON.stringify(localDisk)}`, { ...was, localDisk }, now]),
    ['a machine that does not say', was, null, { mine: null }],
  ]
  for (const [why, start, number, here] of kept) {
    await writeFile(file, left(start))
    await assert.rejects(acquire(number, here), /Another desk holds this state directory/, why)
    assert.equal(await readFile(file, 'utf8'), left(start), why)
  }
  const taken: readonly [string, unknown, Look, { disk?: boolean }?][] = [
    ['another boot, and another process', was, now],
    ['another boot, and the number cannot be looked up', was, null],
    ['this boot, and another process', same, now],
    ['this boot needs no disk', { ...same, localDisk: undefined }, now, { disk: false }],
  ]
  for (const [why, start, number, here] of taken) {
    await writeFile(file, left(start))
    const next = await acquire(number, here)
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).start, here?.disk === false ? me : { ...me, localDisk: true }, why)
    // A second attempt of its own meets its own lock.
    await assert.rejects(acquire(number, here), /Another desk holds this state directory/, why)
    await next.release()
  }
})

test('a lock that is replaced while its owner is looked up is left alone', async t => {
  const home = tempDir('hd-goal-writer-replaced-')
  const file = join(home, 'desk-writer.lock')
  const pid = await running(t)
  const lock = (token: string, boot: string) => JSON.stringify({ version: 1, pid, token, startedAt: 1, start: { space: 'machine', boot, tick: '71', localDisk: true } })
  await writeFile(file, lock('left', 'boot-1'))
  let asked = 0
  await assert.rejects(acquireDeskWriter(home, undefined, async () => {
    // Asked for its own start first, then again to compare: by then another desk has the place.
    if (++asked === 2) await writeFile(file, lock('new', 'boot-2'))
    return { space: 'machine', boot: 'boot-2', tick: '90' }
  }, async () => true), /changed during recovery/)
  assert.equal(JSON.parse(await readFile(file, 'utf8')).token, 'new')
  assert.deepEqual(await readdir(home), ['desk-writer.lock'])
})

test('a process start is read past the program\'s name, and is nothing where it cannot be trusted', async () => {
  const files: Record<string, string> = {
    '/etc/machine-id': 'aaaa\n', '/proc/self': String(process.pid), '/proc/self/ns/pid': 'pid:[1]', '/proc/self/ns/time': 'time:[2]', '/proc/sys/kernel/random/boot_id': 'b007\n',
    '/proc/71/stat': `71 (a ) b) S ${Array.from({ length: 48 }, (_, index) => index + 4).join(' ')}\n`,
    '/proc/72/stat': '72 (cut short) S 1\n',
  }
  const read = (all: Record<string, string>, code = 'ENOENT') => async (path: string) => {
    if (all[path] === undefined) throw Object.assign(new Error(code), { code })
    return all[path]
  }
  const startOf = (pid: number, platform: NodeJS.Platform = 'linux', all = files, code?: string) => processStart(pid, platform, read(all), read(all, code))
  const without = (path: string) => Object.fromEntries(Object.entries(files).filter(([name]) => name !== path))
  assert.deepEqual(await startOf(71), { space: 'aaaa pid:[1] time:[2]', boot: 'b007', tick: '22' })
  // An older system has one clock for everything, and no name for it. One that will not say which it is may have several.
  assert.deepEqual(await startOf(71, 'linux', without('/proc/self/ns/time')), { space: 'aaaa pid:[1] one clock', boot: 'b007', tick: '22' })
  for (const code of ['EACCES', 'EPERM', 'EIO']) assert.equal(await startOf(71, 'linux', without('/proc/self/ns/time'), code), null, code)
  for (const path of ['/etc/machine-id', '/proc/self', '/proc/self/ns/pid', '/proc/sys/kernel/random/boot_id']) {
    assert.equal(await startOf(71, 'linux', without(path)), null, path)
  }
  for (const path of ['/etc/machine-id', '/proc/sys/kernel/random/boot_id']) assert.equal(await startOf(71, 'linux', { ...files, [path]: '\n' }), null, `empty ${path}`)
  assert.equal(await startOf(72), null)
  assert.equal(await startOf(73), null)
  assert.equal(await startOf(71, 'darwin'), null)
  assert.equal(await startOf(71, 'linux', { ...files, '/proc/self': String(process.pid + 1) }), null)
})

test('the disk is asked of the lock that is read, and of the one that is written before it says so', async t => {
  const home = tempDir('hd-goal-writer-disk-')
  const file = join(home, 'desk-writer.lock')
  const left = JSON.stringify({ version: 1, pid: await running(t), token: 'left', startedAt: 1, start: { space: 'machine', boot: 'boot-1', tick: '71', localDisk: true } })
  await writeFile(file, left)
  const old = (await stat(file)).ino
  const asked: { ino: number, size: number }[] = []
  const lease = await acquireDeskWriter(home, undefined, async () => ({ space: 'machine', boot: 'boot-2', tick: '90' }), async lock => {
    const { ino, size } = await lock.stat()
    return asked.push({ ino, size }) > 0
  })
  assert.deepEqual(asked, [{ ino: old, size: left.length }, { ino: (await stat(file)).ino, size: 0 }])
  await lease.release()
})

test('only a file system that this kernel has on a disk of its own is a local one', async () => {
  const table = (name: string, path = '/srv', optional = '') => `21 1 254:1 / / rw,relatime shared:1 - ext4 /dev/vda1 rw
46 21 0:40 / ${path} rw,relatime ${optional}- ${name} share rw
146 21 0:41 / /mnt rw,relatime - tmpfs shm rw
`
  const files = { '/proc/self/fdinfo/7': 'pos:\t0\nflags:\t02400001\nmnt_id:\t46\nino:\t12\n', '/proc/self/mountinfo': table('ext4') }
  const on = (changed: Partial<typeof files> = {}, platform: NodeJS.Platform = 'linux') => onLocalDisk({ fd: 7 }, platform, async path => {
    const text = { ...files, ...changed }[path as keyof typeof files]
    if (text === undefined) throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
    return text
  })
  for (const name of ['ext2', 'ext3', 'ext4', 'xfs', 'btrfs', 'zfs', 'f2fs']) {
    assert.equal(await on({ '/proc/self/mountinfo': table(name) }), true, name)
    assert.equal(await on({ '/proc/self/mountinfo': table(name) }, 'darwin'), false, name)
  }
  // A 9p server says `ext4` of its own disk where it is asked for the type. This kernel still calls the mount 9p.
  for (const name of ['9p', 'nfs', 'nfs4', 'cifs', 'smb3', 'virtiofs', 'fuse', 'fuse.sshfs', 'fuse.ext4', 'fuseblk', 'ceph', 'gfs2', 'ocfs2', 'overlay', 'tmpfs', 'EXT4', '']) {
    assert.equal(await on({ '/proc/self/mountinfo': table(name) }), false, name)
  }
  // The kernel writes a space in a path as \\040, so what looks like the end of the fields there is not one.
  for (const optional of ['', 'shared:5 ', 'shared:5 master:2 ']) {
    assert.equal(await on({ '/proc/self/mountinfo': table('xfs', '/a\\040-\\0409p\\040b', optional) }), true, optional)
    assert.equal(await on({ '/proc/self/mountinfo': table('9p', '/a\\040-\\040ext4\\040b', optional) }), false, optional)
  }
  for (const [why, changed] of Object.entries({
    'no line for the mount': { '/proc/self/fdinfo/7': 'mnt_id:\t4\n' },
    'a file that does not say its mount': { '/proc/self/fdinfo/7': 'pos:\t0\n' },
    'a mount that is no number': { '/proc/self/fdinfo/7': 'mnt_id:\t\n' },
    'a dash before the optional fields': { '/proc/self/mountinfo': '46 21 0:40 - ext4 rw,relatime - 9p share rw\n' },
    'a line without a name': { '/proc/self/mountinfo': '46 21 0:40 / /srv rw,relatime ext4 share rw\n' },
    'a line that is cut short': { '/proc/self/mountinfo': '46 21 0:40 / /srv rw,relatime -' },
    'no mounts': { '/proc/self/mountinfo': '' },
    'a file that cannot be looked up': { '/proc/self/fdinfo/7': undefined },
    'mounts that cannot be read': { '/proc/self/mountinfo': undefined },
  })) assert.equal(await on(changed), false, why)
})

test('another disk that hangs does not keep a host from starting', { timeout: 10_000 }, async () => {
  // The list of mounts covers every disk, so reading it can wait for one that has nothing to do with this folder.
  const asked: string[] = []
  assert.equal(await onLocalDisk({ fd: 7 }, 'linux', path => {
    asked.push(path)
    return path === '/proc/self/fdinfo/7' ? Promise.resolve('mnt_id:\t46\n') : new Promise(() => {})
  }, 20), false)
  assert.deepEqual(asked, ['/proc/self/fdinfo/7', '/proc/self/mountinfo'])
})

test('on Linux a lock says which process really took it, and one with its number from another start is left over', async t => {
  const start = await processStart(process.pid)
  if (!start) return t.skip('This machine does not say which start of a process has a number.')
  const home = tempDir('hd-goal-writer-start-')
  const file = join(home, 'desk-writer.lock')
  const first = await acquireDeskWriter(home)
  const owner = JSON.parse(await readFile(file, 'utf8'))
  const { localDisk, ...said } = owner.start
  assert.deepEqual(said, start)
  assert.match(owner.start.boot, /^[0-9a-f-]{36}$/)
  assert.match(owner.start.tick, /^\d+$/)
  // By the folder: the last of the mounts that lie closest above it.
  const folder = `${await realpath(home)}/`
  const name = (await readFile('/proc/self/mounts', 'utf8')).split('\n').map(line => line.split(' '))
    .map(([disk, at = '', ...rest]) => [disk, at.replace(/\\(\d{3})/g, (_, code: string) => String.fromCharCode(parseInt(code, 8))), ...rest])
    .filter(([, at]) => at && folder.startsWith(at === '/' ? at : `${at}/`)).sort((a, b) => a[1]!.length - b[1]!.length).at(-1)![2]!
  t.diagnostic(`the lock is on ${name}`)
  assert.equal(localDisk, /^(ext[234]|xfs|btrfs|zfs|f2fs)$/.test(name) ? true : undefined, name)
  await assert.rejects(acquireDeskWriter(home), /Another desk holds this state directory/)
  await writeFile(file, JSON.stringify({ ...owner, token: 'left', start: { ...owner.start, tick: `${owner.start.tick}0` } }))
  const second = await acquireDeskWriter(home)
  await first.release()
  // An earlier boot counts on a disk of this machine's own, and on nothing else, whatever the lock says.
  await writeFile(file, JSON.stringify({ ...owner, token: 'left', start: { ...owner.start, boot: 'an earlier one', localDisk: true } }))
  if (localDisk) await (await acquireDeskWriter(home)).release()
  else await assert.rejects(acquireDeskWriter(home), /Another desk holds this state directory/)
  await second.release()
})

test('malformed ownership and an existing recovery directory are never removed on age', async () => {
  const home = tempDir('hd-goal-writer-bad-')
  const file = join(home, 'desk-writer.lock')
  await writeFile(file, '{ broken')
  await assert.rejects(acquireDeskWriter(home))
  assert.equal(await readFile(file, 'utf8'), '{ broken')
  const stale = JSON.stringify({ version: 1, pid: 2147483647, token: 'dead', startedAt: 1 })
  await writeFile(file, stale)
  await mkdir(join(home, 'desk-writer-recovery'))
  await assert.rejects(acquireDeskWriter(home), /Repair desk-writer-recovery/)
  assert.equal(await readFile(file, 'utf8'), stale)
})

test('a failed initial write removes only the lock this acquisition created', async () => {
  const home = tempDir('hd-goal-writer-write-')
  await assert.rejects(acquireDeskWriter(home, async () => { throw new Error('lock write failed') }), /lock write failed/)
  assert.deepEqual(await readdir(home), [])
  const retry = await acquireDeskWriter(home)
  await retry.release()
})
