import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { acquireDeskWriter, processStart } from '../src/goals/writer-lease.js'
import { tempDir } from './scratch.js'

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

test('a lock is left over when its number means another process now, and only where that can be seen', async () => {
  const home = tempDir('hd-goal-writer-reused-')
  const file = join(home, 'desk-writer.lock')
  const at = (text: string) => { const [space, boot, tick] = text.split(' ') as [string, string, string]; return { space, boot, tick } }
  // The number is a running process's, as after a power cut.
  const left = (start?: string) => JSON.stringify({ version: 1, pid: process.ppid, token: 'left', startedAt: 1, ...(start ? { start: at(start) } : {}) })
  const acquire = (now: string | null, mine: string | null = 'machine boot-2 90') => acquireDeskWriter(home, undefined, async pid => {
    const start = pid === process.ppid ? now : mine
    return start === null ? null : at(start)
  })
  const kept: readonly [string, string | undefined, string | null, (string | null)?][] = [
    ['its owner runs', 'machine boot-2 71', 'machine boot-2 71'],
    ['this boot, and the number cannot be looked up', 'machine boot-2 71', null],
    ['another container, this boot', 'container-1 boot-2 71', 'machine boot-2 80'],
    ['another container, which says another boot', 'container-1 boot-1 71', 'machine boot-2 80'],
    ['another machine on the same storage', 'machine-2 boot-1 71', 'machine boot-2 80'],
    ['a lock from before locks said this', undefined, 'machine boot-2 80'],
    ['a lock that leaves out the boot', 'machine  71', 'machine boot-2 80'],
    ['a lock that leaves out the tick', 'machine boot-1', 'machine boot-2 80'],
    ['a machine that does not say', 'machine boot-1 71', null, null],
  ]
  for (const [why, start, now, mine] of kept) {
    await writeFile(file, left(start))
    await assert.rejects(acquire(now, mine), /Another desk holds this state directory/, why)
    assert.equal(await readFile(file, 'utf8'), left(start), why)
  }
  for (const [start, now] of [['machine boot-1 71', 'machine boot-2 71'], ['machine boot-1 71', null], ['machine boot-2 71', 'machine boot-2 80']] as const) {
    await writeFile(file, left(start))
    const next = await acquire(now)
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).start, at('machine boot-2 90'))
    // A second attempt of its own meets its own lock.
    await assert.rejects(acquire(now), /Another desk holds this state directory/)
    await next.release()
  }
})

test('a lock that is replaced while its owner is looked up is left alone', async () => {
  const home = tempDir('hd-goal-writer-replaced-')
  const file = join(home, 'desk-writer.lock')
  const lock = (token: string, boot: string) => JSON.stringify({ version: 1, pid: process.ppid, token, startedAt: 1, start: { space: 'machine', boot, tick: '71' } })
  await writeFile(file, lock('left', 'boot-1'))
  let asked = 0
  await assert.rejects(acquireDeskWriter(home, undefined, async () => {
    // Asked for its own start first, then again to compare: by then another desk has the place.
    if (++asked === 2) await writeFile(file, lock('new', 'boot-2'))
    return { space: 'machine', boot: 'boot-2', tick: '90' }
  }), /changed during recovery/)
  assert.equal(JSON.parse(await readFile(file, 'utf8')).token, 'new')
  assert.deepEqual(await readdir(home), ['desk-writer.lock'])
})

test('a process start is read past the program\'s name, and is nothing where it cannot be trusted', async () => {
  const files: Record<string, string> = {
    '/etc/machine-id': 'aaaa\n', '/proc/self': String(process.pid), '/proc/self/ns/pid': 'pid:[1]', '/proc/self/ns/time': 'time:[2]', '/proc/sys/kernel/random/boot_id': 'b007\n',
    '/proc/71/stat': `71 (a ) b) S ${Array.from({ length: 48 }, (_, index) => index + 4).join(' ')}\n`,
    '/proc/72/stat': '72 (cut short) S 1\n',
  }
  const read = (all: Record<string, string>) => async (path: string) => { if (all[path] === undefined) throw new Error('ENOENT'); return all[path] }
  const startOf = (pid: number, platform: NodeJS.Platform = 'linux', all = files) => processStart(pid, platform, read(all), read(all))
  const without = (path: string) => Object.fromEntries(Object.entries(files).filter(([name]) => name !== path))
  assert.deepEqual(await startOf(71), { space: 'aaaa pid:[1] time:[2]', boot: 'b007', tick: '22' })
  // An older system has one clock for everything, and no name for it.
  assert.deepEqual(await startOf(71, 'linux', without('/proc/self/ns/time')), { space: 'aaaa pid:[1] one clock', boot: 'b007', tick: '22' })
  for (const path of ['/etc/machine-id', '/proc/self', '/proc/self/ns/pid', '/proc/sys/kernel/random/boot_id']) {
    assert.equal(await startOf(71, 'linux', without(path)), null, path)
  }
  assert.equal(await startOf(71, 'linux', { ...files, '/etc/machine-id': '\n' }), null)
  assert.equal(await startOf(72), null)
  assert.equal(await startOf(73), null)
  assert.equal(await startOf(71, 'darwin'), null)
  assert.equal(await startOf(71, 'linux', { ...files, '/proc/self': String(process.pid + 1) }), null)
})

test('on Linux a lock says which process really took it, and one with its number from another start is left over', { skip: process.platform !== 'linux' || !existsSync('/etc/machine-id') }, async () => {
  const home = tempDir('hd-goal-writer-start-')
  const file = join(home, 'desk-writer.lock')
  const first = await acquireDeskWriter(home)
  const owner = JSON.parse(await readFile(file, 'utf8'))
  assert.deepEqual(owner.start, await processStart(process.pid))
  assert.match(owner.start.boot, /^[0-9a-f-]{36}$/)
  assert.match(owner.start.tick, /^\d+$/)
  await assert.rejects(acquireDeskWriter(home), /Another desk holds this state directory/)
  await writeFile(file, JSON.stringify({ ...owner, token: 'left', start: { ...owner.start, tick: `${owner.start.tick}0` } }))
  const second = await acquireDeskWriter(home)
  await first.release()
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
