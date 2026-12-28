import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import fs, { lstat, mkdir, readFile, readdir, realpath, rename, stat, utimes, writeFile, type FileHandle } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'

import { macStart, onMacDisk } from '../src/goals/writer-lease-mac.js'
import { acquireDeskWriter, listMounts, onLocalDisk, processStart } from '../src/goals/writer-lease.js'
import { tempDir } from './scratch.js'

/** The number of a process that runs until the test is over, and no longer than this one. */
const running = async (t: TestContext): Promise<number> => {
  const child = spawn(process.execPath, ['-e', 'process.stdin.resume()'], { stdio: ['pipe', 'ignore', 'ignore'] })
  t.after(() => { child.kill() })
  await once(child, 'spawn')
  return child.pid!
}

/** Two boots, as the kernel writes them. */
const EARLIER = '0a1b2c3d-0000-4000-8000-000000000001', BOOT = '0a1b2c3d-0000-4000-8000-000000000002'

for (const stage of ['before writing without links', 'during a partial write without links', 'after publishing without links', 'during recovery']) {
  test(`a desk can reopen after startup is killed ${stage}`, { skip: process.platform === 'win32' }, async () => {
    const home = tempDir('hd-goal-writer-interrupted-')
    if (stage === 'during recovery') {
      await writeFile(join(home, 'desk-writer.lock'), JSON.stringify({ version: 1, pid: 2147483647, token: 'dead', startedAt: 1 }))
    }
    const child = spawn(process.execPath, ['--input-type=module', '-e', `
      import fs from 'node:fs/promises'
      import { syncBuiltinESMExports } from 'node:module'
      const stage = process.argv[2]
      const fallback = stage !== 'during recovery'
      let linkFailed = false
      if (fallback) fs.link = async () => {
        linkFailed = true
        throw Object.assign(new Error('No links'), { code: 'EPERM' })
      }
      syncBuiltinESMExports()
      const { acquireDeskWriter } = await import(${JSON.stringify(new URL('../src/goals/writer-lease.js', import.meta.url).href)})
      await acquireDeskWriter(process.argv[1], async (handle, owner) => {
        if (!fallback || (linkFailed && !stage.startsWith('after publishing'))) {
          if (stage.startsWith('during a partial')) await handle.writeFile(owner.slice(0, 10))
          await new Promise(() => process.send('interrupted', () => process.kill(process.pid, 'SIGSTOP')))
        }
        await handle.writeFile(owner)
        await handle.sync()
      })
      await new Promise(() => process.send('interrupted', () => process.kill(process.pid, 'SIGSTOP')))
    `, home, stage], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
    const exit = once(child, 'exit')
    try {
      assert.equal((await once(child, 'message', { signal: AbortSignal.timeout(5000) }))[0], 'interrupted')
      if (stage === 'during recovery') await stat(join(home, 'desk-writer-recovery'))
      if (stage === 'during recovery' || stage.startsWith('after publishing')) {
        await assert.rejects(acquireDeskWriter(home), /Another desk holds this state directory/)
      }
    } finally {
      child.kill('SIGKILL')
      assert.deepEqual(await exit, [null, 'SIGKILL'])
    }
    const retry = await acquireDeskWriter(home)
    await retry.release()
    await assert.rejects(stat(join(home, 'desk-writer.lock')), { code: 'ENOENT' })
  })
}

test('a failed final flush gives back the writer and leaves a replacement alone', async t => {
  const open = fs.open
  for (const replacement of [false, true]) {
    const home = tempDir('hd-goal-writer-flush-')
    const file = join(home, 'desk-writer.lock')
    const before = await lstat(home)
    const full = Object.assign(new Error('Final directory flush failed'), { code: 'ENOSPC' })
    const mock = t.mock.method(fs, 'open', async (...args: Parameters<typeof open>) => {
      const handle = await open(...args)
      if (args[0] === home && args[1] === 'r' && (await handle.stat()).ino === before.ino) {
        handle.sync = async () => {
          if (replacement) {
            const owner = JSON.parse(await readFile(file, 'utf8'))
            await writeFile(file, JSON.stringify({ ...owner, token: 'replacement' }))
          }
          throw full
        }
      }
      return handle
    })
    syncBuiltinESMExports()
    try { await assert.rejects(acquireDeskWriter(home), full) }
    finally { mock.mock.restore(); syncBuiltinESMExports() }
    if (replacement) assert.equal(JSON.parse(await readFile(file, 'utf8')).token, 'replacement')
    else {
      await assert.rejects(stat(file), { code: 'ENOENT' })
      const retry = await acquireDeskWriter(home)
      await retry.release()
    }
  }
})

test('a desk can reopen after startup is killed during the disk probe', { skip: process.platform === 'win32' }, async () => {
  const home = tempDir('hd-goal-writer-cut-')
  const start = { space: 'test machine', boot: BOOT, tick: '90' }
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    const { acquireDeskWriter } = await import(${JSON.stringify(new URL('../src/goals/writer-lease.js', import.meta.url).href)})
    await acquireDeskWriter(process.argv[1], undefined, async () => (${JSON.stringify(start)}), () => new Promise(() => {
      process.send('probing', () => process.kill(process.pid, 'SIGSTOP'))
    }))
  `, home], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
  const exit = once(child, 'exit')
  try {
    const [stage] = await once(child, 'message', { signal: AbortSignal.timeout(5000) })
    assert.equal(stage, 'probing')
  } finally {
    child.kill('SIGKILL')
    await exit
  }
  assert.deepEqual(await exit, [null, 'SIGKILL'])

  const next = await acquireDeskWriter(home, undefined, async () => start, async () => true)
  try { assert.deepEqual(await readdir(home), ['desk-writer.lock']) }
  finally { await next.release() }
  assert.deepEqual(await readdir(home), [])
})

test('a concurrent startup can take the lease during a pending write and keep it', async () => {
  const home = tempDir('hd-goal-writer-race-')
  let offer!: () => void
  let finish!: () => void
  const offered = new Promise<void>(resolve => { offer = resolve })
  const finishing = new Promise<void>(resolve => { finish = resolve })
  const first = acquireDeskWriter(home, async (handle, text) => {
    offer()
    await finishing
    await handle.writeFile(text)
    await handle.sync()
  })
  try {
    await Promise.race([offered, first])
    const second = await acquireDeskWriter(home)
    try {
      const lock = join(home, 'desk-writer.lock')
      const owner = await readFile(lock, 'utf8')
      finish()
      await assert.rejects(first, /Another desk holds this state directory/)
      assert.equal(await readFile(lock, 'utf8'), owner)
      assert.deepEqual(await readdir(home), ['desk-writer.lock'])
    } finally { await second.release() }
  } finally {
    finish()
    await first.then(lease => lease.release(), () => {})
  }
})

test('a second writer refuses and an ordinary release admits the next one', async () => {
  const home = tempDir('hd-goal-writer-')
  const first = await acquireDeskWriter(home)
  await assert.rejects(acquireDeskWriter(home), /Another desk holds this state directory/)
  await first.release()
  const second = await acquireDeskWriter(home)
  await second.release()
})

test('a home without hard links opens and keeps out a second writer', async t => {
  const unsupported = ['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EMLINK']
  if (process.platform === 'win32') unsupported.push('EISDIR')
  let linkError = ''
  const links = t.mock.method(fs, 'link', async () => {
    throw Object.assign(new Error('Link failed'), { code: linkError })
  })
  syncBuiltinESMExports()
  try {
    for (const code of unsupported) {
      linkError = code
      const home = tempDir('hd-goal-writer-no-links-')
      const file = join(home, 'desk-writer.lock')
      const start = { space: 'test machine', boot: BOOT, tick: '90' }
      let probes = 0
      const first = await acquireDeskWriter(home, undefined, async () => start, async () => {
        ++probes
        await assert.rejects(stat(file), { code: 'ENOENT' })
        return false
      })
      try {
        assert.equal(probes, 1, code)
        assert.deepEqual(await readdir(home), ['desk-writer.lock'], code)
        const ownerFile = join(file, 'owner')
        const owner = await readFile(ownerFile, 'utf8')
        assert.equal(JSON.parse(owner).pid, process.pid, code)
        await assert.rejects(acquireDeskWriter(home), /Another desk holds this state directory/, code)
        assert.equal(await readFile(ownerFile, 'utf8'), owner, code)
      } finally { await first.release() }
      assert.deepEqual(await readdir(home), [], code)
    }
    assert.equal(links.mock.callCount(), unsupported.length)
    const racing = tempDir('hd-goal-writer-no-links-race-')
    const attempts = await Promise.allSettled([acquireDeskWriter(racing), acquireDeskWriter(racing)])
    const winners = attempts.filter(result => result.status === 'fulfilled')
    try {
      assert.equal(winners.length, 1)
      const refusal = attempts.find(result => result.status === 'rejected')
      assert.match(String(refusal?.reason), /Another desk holds this state directory/)
    } finally { await Promise.all(winners.map(({ value }) => value.release())) }

    const contested = tempDir('hd-goal-writer-no-links-legacy-')
    const owner = JSON.stringify({ version: 1, pid: process.pid, token: 'other', startedAt: Date.now() })
    links.mock.mockImplementationOnce(async (_from, to) => {
      await writeFile(to, owner, { flag: 'wx' })
      throw Object.assign(new Error('Link failed'), { code: 'EPERM' })
    })
    await assert.rejects(acquireDeskWriter(contested), /Another desk holds this state directory/)
    assert.equal(await readFile(join(contested, 'desk-writer.lock'), 'utf8'), owner)
    assert.deepEqual(await readdir(contested), ['desk-writer.lock'])

    linkError = 'EIO'
    const broken = tempDir('hd-goal-writer-link-io-')
    await assert.rejects(acquireDeskWriter(broken), { code: 'EIO' })
    assert.deepEqual(await readdir(broken), [])
  } finally {
    links.mock.restore()
    syncBuiltinESMExports()
  }
})

test('a writer finishing an initially empty lock keeps its home', async () => {
  const home = tempDir('hd-goal-writer-filling-')
  const file = join(home, 'desk-writer.lock')
  await writeFile(file, '')
  const owner = JSON.stringify({ version: 1, pid: process.pid, token: 'running', startedAt: Date.now() })
  const published = wait(250).then(() => writeFile(file, owner))
  try { await assert.rejects(acquireDeskWriter(home, undefined, async () => null), /Another desk holds this state directory/) }
  finally { await published }
  assert.equal(await readFile(file, 'utf8'), owner)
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

test('release leaves a copy of the lock at the same path alone', async () => {
  const home = tempDir('hd-goal-writer-copy-')
  const lease = await acquireDeskWriter(home)
  const file = join(home, 'desk-writer.lock')
  const text = await readFile(file, 'utf8')
  await rename(file, join(home, 'aside'))
  await writeFile(file, text)
  await lease.release()
  assert.equal(await readFile(file, 'utf8'), text)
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
  const was = { space: 'machine', boot: EARLIER, tick: '71', localDisk: true }
  const same = { ...was, boot: BOOT }
  const now = { space: 'machine', boot: BOOT, tick: '80' }
  const me = { space: 'machine', boot: BOOT, tick: '90' }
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
    ['a start that is none', EARLIER, now],
    ['a boot that is not one', { ...was, boot: 'boot-1' }, now],
    ['a boot that only looks like one', { ...was, boot: '-'.repeat(36) }, now],
    ['a tick that is no number', { ...same, tick: 'unknown' }, now],
    ['a tick that is written another way', { ...same, tick: '080' }, now],
    ['a partial boot read here', same, now, { mine: { ...me, boot: 'partial' } }],
    ['an unreadable tick for the running process', same, { ...now, tick: 'unknown' }],
    ['a tick from a different boot', same, { ...now, boot: EARLIER }],
    ['a tick from another container', same, { ...now, space: 'container-2' }],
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
  await writeFile(file, lock('left', EARLIER))
  let asked = 0
  await assert.rejects(acquireDeskWriter(home, undefined, async () => {
    // Asked for its own start first, then again to compare: by then another desk has the place.
    if (++asked === 2) await writeFile(file, lock('new', BOOT))
    return { space: 'machine', boot: BOOT, tick: '90' }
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
  assert.equal(await startOf(71, 'win32'), null)
  assert.equal(await startOf(71, 'linux', { ...files, '/proc/self': String(process.pid + 1) }), null)
})

test('a free number that is given out again before the lock is taken over counts as running', async t => {
  const home = tempDir('hd-goal-writer-given-')
  const file = join(home, 'desk-writer.lock')
  // The owner may run where its number means nothing here, on a folder that both have.
  const text = JSON.stringify({ version: 1, pid: 999_999_999, token: 'left', startedAt: 1 })
  await writeFile(file, text)
  let asked = 0
  t.mock.method(process, 'kill', () => {
    if (++asked === 1) throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' })
    return true
  })
  await assert.rejects(acquireDeskWriter(home), /Another desk holds this state directory/)
  assert.equal(await readFile(file, 'utf8'), text)
  assert.deepEqual((await readdir(home)).sort(), ['.desk-writer-recovery.sqlite', 'desk-writer.lock'])
})

test('the disk is asked of the lock that is read, and of the one that is written before it says so', async t => {
  const home = tempDir('hd-goal-writer-disk-')
  const file = join(home, 'desk-writer.lock')
  const left = JSON.stringify({ version: 1, pid: await running(t), token: 'left', startedAt: 1, start: { space: 'machine', boot: EARLIER, tick: '71', localDisk: true } })
  await writeFile(file, left)
  const old = (await stat(file)).ino
  const asked: { ino: number, size: number }[] = []
  const lease = await acquireDeskWriter(home, undefined, async () => ({ space: 'machine', boot: BOOT, tick: '90' }), async lock => {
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
  const on = (changed: Partial<typeof files> = {}, platform: NodeJS.Platform = 'linux') => {
    const read = async (path: string) => {
      const text = { ...files, ...changed }[path as keyof typeof files]
      if (text === undefined) throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
      return text
    }
    return onLocalDisk({ fd: 7 } as FileHandle, platform, read, () => read('/proc/self/mountinfo'))
  }
  for (const name of ['ext2', 'ext3', 'ext4', 'xfs', 'btrfs', 'zfs', 'f2fs']) {
    assert.equal(await on({ '/proc/self/mountinfo': table(name) }), true, name)
    assert.equal(await on({ '/proc/self/mountinfo': table(name) }, 'win32'), false, name)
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

test('the mount reader times out after one second by default', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const mounts = listMounts(undefined, process.execPath, ['-e', 'setTimeout(() => {}, 10_000)'])
  try {
    t.mock.timers.tick(999)
    assert.equal(await Promise.race([mounts, 'pending']), 'pending')
    t.mock.timers.tick(1)
    await assert.rejects(Promise.race([mounts, 'pending']), /The list of mounts took too long/)
  } finally {
    t.mock.timers.runAll()
  }
})

test('a list of mounts that never comes is given up, and does not keep the host from ending', async () => {
  // The shell is killed. What it started goes on and holds the output, as a program does that waits for a broken disk.
  const { status, stdout } = spawnSync(process.execPath, ['--input-type=module', '-e', `
    const { listMounts } = await import(${JSON.stringify(new URL('../src/goals/writer-lease.js', import.meta.url).href)})
    console.log(await listMounts(200, 'sh', ['-c', 'sleep 20 & wait']).catch(error => error.message))
    console.log(await listMounts(20_000, 'sh', ['-c', 'echo mounts']))
    console.log(await listMounts(20_000, 'no-such-program').catch(error => error.code))`], { encoding: 'utf8', timeout: 15_000 })
  assert.deepEqual([status, stdout], [0, 'The list of mounts took too long.\nmounts\n\nENOENT\n'])
})

test('a copy of the lock in a folder swapped in during the disk check is not the lock that was checked', { skip: process.platform === 'win32' }, async () => {
  const root = tempDir('hd-goal-writer-swap-')
  const home = join(root, 'home'), other = join(root, 'other')
  const text = JSON.stringify({ version: 1, pid: process.pid, token: 'left', startedAt: 1,
    start: { space: 'machine', boot: EARLIER, tick: '71', localDisk: true } })
  for (const dir of [home, other]) {
    await mkdir(dir)
    await writeFile(join(dir, 'desk-writer.lock'), text)
  }
  await assert.rejects(acquireDeskWriter(home, undefined, async () => ({ space: 'machine', boot: BOOT, tick: '90' }), async lock => {
    if ((await lock.stat()).size) {
      await rename(home, join(root, 'aside'))
      await rename(other, home)
      return true
    }
    return false
  }), /changed during recovery/)
  assert.equal(await readFile(join(home, 'desk-writer.lock'), 'utf8'), text)
  assert.deepEqual(await readdir(home), ['desk-writer.lock'])
})

// Windows moves no folder with an open file in it.
test('another folder that comes in the place of this one while a lock is taken over keeps the lock that is in it', { skip: process.platform === 'win32' }, async t => {
  const root = tempDir('hd-goal-writer-mounted-')
  const home = join(root, 'home')
  await mkdir(home)
  const pid = await running(t)
  const file = join(home, 'desk-writer.lock')
  const lock = (token: string) => JSON.stringify({ version: 1, pid, token, startedAt: 1, start: { space: 'machine', boot: EARLIER, tick: '71', localDisk: true } })
  // A folder that is mounted over this one, as far as a path can tell. The same token gets it past the second look.
  for (const [why, theirs, inside, fail] of [
    ['its own lock', 'left', [], false],
    ['another lock', 'theirs', [], false],
    ['its own lock, and a recovery', 'left', ['desk-writer-recovery'], false],
    ['a recovery when the write fails', 'left', ['desk-writer-recovery'], true],
  ] as const) {
    const other = tempDir('hd-goal-writer-other-')
    await writeFile(file, lock('left'))
    await writeFile(join(other, 'desk-writer.lock'), lock(theirs))
    for (const name of inside) await mkdir(join(other, name))
    const aside = join(root, 'aside')
    await assert.rejects(acquireDeskWriter(home, async (handle, text) => {
      await handle.writeFile(text)
      await rename(home, aside)
      await rename(other, home)
      if (fail) throw new Error('disk full')
    }, async () => ({ space: 'machine', boot: BOOT, tick: '90' }), async () => true), fail ? /disk full/ : /changed during recovery/, why)
    assert.equal(await readFile(file, 'utf8'), lock(theirs), why)
    assert.deepEqual((await readdir(home)).sort(), ['desk-writer.lock', ...inside].sort(), why)
    await rename(home, other)
    await rename(aside, home)
    assert.equal(await readFile(file, 'utf8'), lock('left'), why)
    assert.ok((await readdir(home)).some(name => name.startsWith('.desk-writer-pending-')), why)
    await rename(join(home, 'desk-writer-recovery'), join(other, 'kept'))
  }
})

test('a lock is replaced in one step, and stays when the new one cannot be written', async () => {
  const home = tempDir('hd-goal-writer-step-')
  const file = join(home, 'desk-writer.lock')
  const left = JSON.stringify({ version: 1, pid: 2147483647, token: 'dead', startedAt: 1 })
  await writeFile(file, left)
  await assert.rejects(acquireDeskWriter(home, async () => { throw new Error('disk full') }), /disk full/)
  assert.deepEqual((await readdir(home)).sort(), ['.desk-writer-recovery.sqlite', 'desk-writer.lock'])
  assert.equal(await readFile(file, 'utf8'), left)
  const lease = await acquireDeskWriter(home, async (handle, text) => {
    assert.equal(await readFile(file, 'utf8'), left)
    await handle.writeFile(text)
  })
  assert.deepEqual((await readdir(home)).sort(), ['.desk-writer-recovery.sqlite', 'desk-writer.lock'])
  await lease.release()
  assert.deepEqual(await readdir(home), ['.desk-writer-recovery.sqlite'])
})

test('a disk that does not answer holds no start up, and is not a local one', { timeout: 20_000 }, async t => {
  const home = tempDir('hd-goal-writer-hung-')
  const file = join(home, 'desk-writer.lock')
  const start = async () => ({ space: 'machine', boot: BOOT, tick: '90' })
  const hung = () => new Promise<boolean>(() => {})
  const lease = await acquireDeskWriter(home, undefined, start, hung)
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).start, { space: 'machine', boot: BOOT, tick: '90' })
  await lease.release()
  const left = JSON.stringify({ version: 1, pid: await running(t), token: 'left', startedAt: 1, start: { space: 'machine', boot: EARLIER, tick: '71', localDisk: true } })
  await writeFile(file, left)
  await assert.rejects(acquireDeskWriter(home, undefined, start, hung), /Another desk holds this state directory/)
  assert.equal(await readFile(file, 'utf8'), left)
})

test('a refusal says which file to move when no desk is open', async () => {
  const home = tempDir('hd-goal-writer-says-')
  const lease = await acquireDeskWriter(home)
  await assert.rejects(acquireDeskWriter(home), (error: Error) =>
    error.message.startsWith('Another desk holds this state directory. Close it before opening this desk. ') && error.message.includes(join(home, 'desk-writer.lock')))
  await lease.release()
})

const MAC = '01234567-89AB-CDEF-0123-456789ABCDEF'
const MAC_BOOT = 'FEDCBA98-7654-3210-FEDC-BA9876543210'

test('a Mac says which one it is and which boot, or nothing', async () => {
  const says = (text: string) => macStart(async (program, ...args) => {
    assert.deepEqual([program, ...args], ['/usr/sbin/sysctl', '-n', 'kern.uuid', 'kern.bootsessionuuid'])
    return text
  })
  const first = await says(`${MAC}\n${MAC_BOOT}\n`)
  assert.equal(first?.boot, MAC_BOOT)
  // Its own id is not in the file.
  assert.ok(first && !first.space.includes(MAC) && /^mac [0-9a-f]{64}$/.test(first.space))
  assert.equal((await says(`${MAC}\n${MAC}\n`))?.space, first.space)
  assert.notEqual((await says(`${MAC_BOOT}\n${MAC_BOOT}\n`))?.space, first.space)
  // The same for every process of one boot, so a number that is alive in it counts as running.
  assert.equal((await says(`${MAC}\n${MAC_BOOT}\n`))?.tick, first.tick)
  for (const text of ['', '\n', `${MAC}\n`, `${MAC}\n\n`, `\n${MAC_BOOT}\n`, `${MAC}\n1\n`, `x${MAC}\n${MAC_BOOT}\n`]) assert.equal(await says(text), null, JSON.stringify(text))
})

test('a Mac needs a different valid boot on the same local disk, never a different tick', async () => {
  const home = tempDir('hd-goal-writer-mac-boot-')
  const file = join(home, 'desk-writer.lock')
  const here = await macStart(async () => `${MAC}\n${MAC_BOOT}\n`)
  assert.ok(here)
  const earlier = { ...here, boot: EARLIER.toUpperCase(), localDisk: true }
  const lock = (start: object) => JSON.stringify({ version: 1, pid: process.pid, token: 'left', startedAt: 1, start })
  const acquire = (local = true) => acquireDeskWriter(home, undefined, async () => here, async () => local)
  for (const [why, start] of Object.entries({
    'same boot in lowercase': { ...earlier, boot: MAC_BOOT.toLowerCase() },
    'numeric tick in this boot': { ...earlier, boot: MAC_BOOT.toLowerCase(), tick: '71' },
    'bad boot': { ...earlier, boot: 'an earlier one' },
    'bad tick': { ...earlier, tick: '71' },
    'unknown disk': { ...earlier, localDisk: undefined },
  })) {
    await writeFile(file, lock(start))
    await assert.rejects(acquire(), /Another desk holds/, why)
    assert.equal(await readFile(file, 'utf8'), lock(start), why)
  }
  await writeFile(file, lock(earlier))
  await assert.rejects(acquire(false), /Another desk holds/)
  await (await acquire()).release()
  assert.deepEqual(await readdir(home), ['.desk-writer-recovery.sqlite'])
})

test('on a Mac only a volume of a disk that it has itself is a local one', async () => {
  const mounts = `/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)
devfs on /dev (devfs, local, nobrowse)
/dev/disk3s5 on /System/Volumes/Data (apfs, local, journaled, nobrowse, protect, root data)
/dev/disk4s1 on /Volumes/Old (hfs, local, nodev, nosuid, journaled, noowners)
/dev/disk5s1 on /Volumes/a (apfs, local) b (msdos, local, nodev, nosuid, noowners)
/dev/disk6s1 on /Volumes/c (apfs, nodev, nosuid)
//dev@example.com/desk on /Volumes/desk (smbfs, nodev, nosuid, mounted by dev)
share on /Volumes/My Shared Files (virtiofs, automounted)
`
  const nodes: Record<string, number> = { '/dev/disk3s1s1': 31, '/dev/disk3s5': 35, '/dev/disk4s1': 41, '/dev/disk5s1': 51, '/dev/disk6s1': 61 }
  const on = (dev: number, text = mounts) => onMacDisk({ stat: async () => ({ dev }) }, async (program, ...args) => {
    assert.deepEqual([program, ...args], ['/sbin/mount'])
    return text
  }, async node => { if (nodes[node] === undefined) throw new Error('ENOENT'); return nodes[node] })
  for (const [name, dev] of Object.entries({ apfs: 35, 'the sealed system volume': 31, hfs: 41 })) assert.equal(await on(dev), true, name)
  for (const [name, dev] of Object.entries({ 'a folder of another machine': 99, 'msdos, with a name that reads like apfs': 51, 'not said to be local': 61 })) assert.equal(await on(dev), false, name)
  assert.equal(await on(35, ''), false)
  assert.equal(await on(77, '/dev/disk7s1 on /Volumes/gone (apfs, local)\n'), false)
})

test('on a Mac a lock from another boot is left over, and one from this boot is not', async t => {
  const start = process.platform === 'darwin' ? await processStart(process.pid) : null
  if (!start) return t.skip('Not a Mac, or one that does not say its boot.')
  const home = tempDir('hd-goal-writer-mac-')
  const file = join(home, 'desk-writer.lock')
  const pid = await running(t)
  const first = await acquireDeskWriter(home)
  const { localDisk, ...said } = JSON.parse(await readFile(file, 'utf8')).start
  assert.deepEqual(said, start)
  assert.deepEqual(await processStart(pid), start)
  if (localDisk !== true) { await first.release(); return t.skip('This folder is not on a disk of this Mac.') }
  await first.release()
  const lock = (changes: object) => JSON.stringify({ version: 1, pid, token: 'left', startedAt: 1, start: { ...start, localDisk: true, ...changes } })
  for (const [why, changes] of Object.entries({ 'this boot': {}, 'another Mac': { space: 'mac 0', boot: EARLIER.toUpperCase() }, 'a disk it did not call its own': { boot: EARLIER.toUpperCase(), localDisk: undefined } })) {
    await writeFile(file, lock(changes))
    await assert.rejects(acquireDeskWriter(home), /Another desk holds this state directory/, why)
    assert.equal(await readFile(file, 'utf8'), lock(changes), why)
  }
  await writeFile(file, lock({ boot: EARLIER.toUpperCase() }))
  await (await acquireDeskWriter(home)).release()
})

test('on Linux a lock says which process really took it, and one with its number from another start is left over', async t => {
  const start = process.platform === 'linux' ? await processStart(process.pid) : null
  if (!start) return t.skip('Not Linux, or one that does not say which start of a process has a number.')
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
    // The kernel writes a space, a tab, a line end and a backslash in a path as \\ and three octal digits.
    .map(([, at = '', type]) => ({ at: at.replace(/\\([0-7]{3})/g, (_, digits: string) => String.fromCharCode(parseInt(digits, 8))), type }))
    .filter(({ at }) => at && folder.startsWith(at === '/' ? at : `${at}/`)).sort((a, b) => a.at.length - b.at.length).at(-1)?.type ?? ''
  assert.ok(name, 'the kernel lists the mount containing the lock')
  t.diagnostic(`the lock is on ${name}`)
  assert.equal(localDisk, /^(ext[234]|xfs|btrfs|zfs|f2fs)$/.test(name) ? true : undefined, name)
  await assert.rejects(acquireDeskWriter(home), /Another desk holds this state directory/)
  await writeFile(file, JSON.stringify({ ...owner, token: 'left', start: { ...owner.start, tick: `${owner.start.tick}0` } }))
  const second = await acquireDeskWriter(home)
  await first.release()
  // An earlier boot counts on a disk of this machine's own, and on nothing else, whatever the lock says.
  await writeFile(file, JSON.stringify({ ...owner, token: 'left', start: { ...owner.start, boot: EARLIER, localDisk: true } }))
  if (localDisk) await (await acquireDeskWriter(home)).release()
  else await assert.rejects(acquireDeskWriter(home), /Another desk holds this state directory/)
  await second.release()
})

test('malformed ownership and an existing recovery directory are never removed on age', async () => {
  const home = tempDir('hd-goal-writer-bad-')
  const file = join(home, 'desk-writer.lock')
  for (const unreadable of ['', '{ broken']) {
    await writeFile(file, unreadable)
    await utimes(file, 1, 1)
    const began = performance.now()
    await assert.rejects(acquireDeskWriter(home, undefined, async () => null), {
      message: /The desk writer lock is unreadable\. If you are sure no desk uses this directory.*desk-writer\.lock/,
    })
    if (unreadable === '') assert.ok(performance.now() - began >= 1800, 'an empty lock gets time to finish writing')
    assert.equal(await readFile(file, 'utf8'), unreadable)
  }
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

test('a lock replaced during the initial write is neither claimed nor removed', { skip: process.platform === 'win32' }, async () => {
  for (const fail of [false, true]) {
    const home = tempDir('hd-goal-writer-initial-')
    const file = join(home, 'desk-writer.lock')
    const theirs = JSON.stringify({ version: 1, pid: process.pid, token: 'theirs', startedAt: 1 })
    await assert.rejects(acquireDeskWriter(home, async (handle, text) => {
      const [name] = await readdir(home)
      assert.ok(name && name.startsWith('.desk-writer-pending-'))
      const pending = join(home, name)
      await rename(pending, join(home, 'aside'))
      await writeFile(pending, 'Replacement staging file')
      await writeFile(file, theirs)
      if (fail) throw new Error('disk full')
      await handle.writeFile(text)
    }), fail ? /disk full/ : /changed/)
    assert.equal(await readFile(file, 'utf8'), theirs)
    const pending = (await readdir(home)).find(name => name.startsWith('.desk-writer-pending-'))
    assert.ok(pending)
    assert.equal(await readFile(join(home, pending), 'utf8'), 'Replacement staging file')
  }
})
