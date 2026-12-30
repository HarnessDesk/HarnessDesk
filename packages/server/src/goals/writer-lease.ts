import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import { link, lstat, mkdir, open, readdir, readFile, readlink, rename, rm, rmdir, type FileHandle } from 'node:fs/promises'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as wait } from 'node:timers/promises'

import { syncDirectory } from './store.js'
import { MAC_TICK, macStart, onMacDisk } from './writer-lease-mac.js'

/** What a process number leaves out: the machine and namespaces it was given in, the boot, and the tick its process started at. */
interface Start {
  space: string
  boot: string
  tick: string
}

interface Writer {
  version: 1
  pid: number
  token: string
  startedAt: number
  /** Where the machine says it. Read from a file, so any part can be missing or be something else. */
  start?: { readonly [part in keyof Start | 'localDisk']?: unknown } | null
}

const ownerOf = (text: string, repair?: string): Writer => {
  try {
    const value = JSON.parse(text) as Partial<Writer> | null
    if (!value || value.version !== 1 || !Number.isSafeInteger(value.pid) || Number(value.pid) < 1 ||
      typeof value.token !== 'string' || !value.token || !Number.isFinite(value.startedAt)) {
      throw new Error('invalid owner')
    }
    return value as Writer
  } catch {
    throw new Error(`The desk writer lock is unreadable. ${repair ?? 'Repair desk-writer.lock before opening this desk.'}`)
  }
}

const readOwner = async (lock: FileHandle, repair: string): Promise<Writer> => {
  const deadline = performance.now() + 2000
  for (;;) {
    const text = await lock.readFile('utf8')
    const remaining = deadline - performance.now()
    if (text !== '' || remaining <= 0) return ownerOf(text, repair)
    await wait(Math.min(40, remaining))
  }
}

const dead = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH'
  }
}

/** An older system has one clock for everything. One that has more and does not say which is not the same. */
const withoutTime = (error: unknown): string => {
  if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'one clock'
  throw error
}

/** Linux and macOS only, and null whenever something cannot be read: whoever asks then has the number alone. */
export const processStart = async (
  pid: number,
  platform: NodeJS.Platform = process.platform,
  read: (path: string) => Promise<string> = path => readFile(path, 'utf8'),
  follow: (path: string) => Promise<string> = path => readlink(path),
): Promise<Start | null> => {
  if (platform === 'darwin') return macStart().catch(() => null)
  if (platform !== 'linux') return null
  try {
    const [self, machine, numbers, ticks, boot, stat] = await Promise.all([follow('/proc/self'), read('/etc/machine-id'),
      follow('/proc/self/ns/pid'), follow('/proc/self/ns/time').catch(withoutTime), read('/proc/sys/kernel/random/boot_id'), read(`/proc/${pid}/stat`)])
    // The program's name is in brackets and may hold anything. The start is field 22, the twentieth after it.
    const tick = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]
    // A container can be given another machine's `/proc`, where the numbers are not the ones used here.
    if (self !== String(process.pid) || !machine.trim() || !boot.trim() || !tick) return null
    return { space: `${machine.trim()} ${numbers} ${ticks}`, boot: boot.trim(), tick: tick.trim() }
  } catch {
    return null
  }
}

/** Not overlay, which hides what lies below it. */
const LOCAL_DISKS: ReadonlySet<string | undefined> = new Set(['ext2', 'ext3', 'ext4', 'xfs', 'btrfs', 'zfs', 'f2fs'])

/** Longer than a disk that answers needs. Listing the mounts can wait for one that does not, which need not be this one. */
const DISK_ANSWER_MS = 1000

/**
 * Every mount as this kernel sees it, asked for by a program of its own. The list covers every disk of the machine, so
 * one that hangs can hold the read up for good. Here it would keep one of the few file threads, and keep the host from
 * ending. The other program is left to wait alone.
 */
export const listMounts = (limit = DISK_ANSWER_MS, program = 'cat', args: readonly string[] = ['/proc/self/mountinfo']): Promise<string> =>
  new Promise((resolve, reject) => {
    const child = execFile(program, args, { maxBuffer: 16 * 1024 * 1024 }, (error, text) => {
      clearTimeout(timer)
      if (error) reject(error)
      else resolve(text)
    })
    const timer = setTimeout(() => {
      reject(new Error('The list of mounts took too long.'))
      child.kill('SIGKILL')
      child.stdout?.destroy()
      child.stderr?.destroy()
      child.unref()
    }, limit)
  })

/**
 * Whether an open file is on a disk that one machine mounts at a time. False whenever that cannot be told. The name is
 * the one this kernel mounted it by: `statfs` can repeat what a file server says of its own disk. The file stays open
 * meanwhile, so its mount keeps its number, whatever is mounted over its folder.
 */
export const onLocalDisk = async (
  handle: Pick<FileHandle, 'fd' | 'stat'>,
  platform: NodeJS.Platform = process.platform,
  read: (path: string) => Promise<string> = path => readFile(path, 'utf8'),
  mounts: () => Promise<string> = () => listMounts(),
): Promise<boolean> => {
  if (platform === 'darwin') return onMacDisk(handle).catch(() => false)
  if (platform !== 'linux') return false
  try {
    const id = /^mnt_id:\t(\d+)$/m.exec(await read(`/proc/self/fdinfo/${handle.fd}`))?.[1]
    // Six fields, any number of optional ones, a dash, and the name. A space inside a path is written as \040.
    const mount = (await mounts()).split('\n').map(line => line.split(' ')).find(fields => fields[0] === id) ?? []
    return LOCAL_DISKS.has(mount[mount.indexOf('-', 6) + 1])
  } catch {
    return false
  }
}

/** What a disk says in time. Any other one is not a local one, and no start waits for it. */
const inTime = async (answer: Promise<boolean>): Promise<boolean> => {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<boolean>(resolve => { timer = setTimeout(resolve, DISK_ANSWER_MS, false) })
  try { return await Promise.race([answer, late]) } finally { clearTimeout(timer) }
}

const BOOT = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/
const TICK = /^[1-9]\d*$/

/**
 * Whether the process that took a lock has certainly ended. A number alone comes back: after a power cut a machine
 * gives the same low ones out again, even to the host that then starts, which would meet its own old lock at every boot.
 * A number no process has here is taken as ended, as it always was, even when the lock is from another machine or
 * container. A number that is alive here counts as running unless the lock shows that it now means another process,
 * which can be told only on the same machine and in the same container.
 */
const ended = async (
  owner: Writer,
  startOf: (pid: number) => Promise<Start | null>,
  localDisk: () => Promise<boolean>,
): Promise<'held' | 'unknown' | 'free' | 'another'> => {
  if (dead(owner.pid)) return 'free'
  if (owner.start === null) return 'held'
  const { space, boot, tick, localDisk: ownersDisk } = owner.start ?? {}
  const here = await startOf(process.pid)
  if (!here || space !== here.space || typeof boot !== 'string' || typeof tick !== 'string') return 'unknown'
  // Only the local probe decides which format to trust. A Mac reports UUIDs in upper case and has no start tick.
  const mac = here.tick === MAC_TICK
  const before = mac ? boot.toLowerCase() : boot
  const current = mac ? here.boot.toLowerCase() : here.boot
  if (!BOOT.test(before) || !BOOT.test(current)) return 'unknown'
  if (mac ? tick !== MAC_TICK : !TICK.test(tick) || !TICK.test(here.tick)) return 'unknown'
  // Two machines made from one image can have the same id, and their boots differ while both run. So another boot is an
  // earlier one only where both had this lock on a disk of their own: one that is local here can be shared from here.
  if (before !== current) return ownersDisk === true && await localDisk() ? 'another' : 'unknown'
  if (mac) return 'held'
  const now = await startOf(owner.pid)
  if (!now || now.space !== space || now.boot !== boot || !TICK.test(now.tick)) return 'unknown'
  return now.tick === tick ? 'held' : 'another'
}

const CHANGED = 'The desk writer changed during recovery. Close the other desk and retry.'
const LINK_UNAVAILABLE = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EMLINK'])

export interface DeskWriter {
  release(): Promise<void>
}

export class DeskWriterHeld extends Error {}

/** A folder mounted over the original can contain a copy with the very same token. */
const sameFile = async (path: string, opened: BigIntStats): Promise<boolean> => {
  try {
    const named = await lstat(path, { bigint: true })
    return named.dev === opened.dev && named.ino === opened.ino
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

const missing = (error: NodeJS.ErrnoException): null => {
  if (error.code === 'ENOENT') return null
  throw error
}

const clearOwnerFolder = async (path: string): Promise<void> => {
  await rm(join(path, 'owner'), { force: true })
  await rmdir(path)
}

export async function acquireDeskWriter(
  home: string,
  write: (handle: FileHandle, text: string) => Promise<void> = async (handle, text) => {
    await handle.writeFile(text)
    await handle.sync()
  },
  startOf: (pid: number) => Promise<Start | null> = processStart,
  localDisk: (lock: FileHandle) => Promise<boolean> = onLocalDisk,
): Promise<DeskWriter> {
  await mkdir(home, { recursive: true })
  const file = join(home, 'desk-writer.lock')
  const repair = `If you are sure no desk uses this directory on any machine, move ${file} out of the directory and try again.`
  const held = `Another desk holds this state directory. Close it before opening this desk. ${repair}`
  const recovery = join(home, 'desk-writer-recovery')
  const start = await startOf(process.pid)
  const mine = { version: 1, pid: process.pid, token: randomUUID(), startedAt: Date.now(), start } satisfies Writer
  const space = createHash('sha256').update(start?.space ?? hostname()).digest('hex')
  const pendingPrefix = `.desk-writer-pending-${space}-`
  const next = join(home, `${pendingPrefix}${mine.pid}-${mine.token}`)
  const stagedFolder = `${next}-dir`
  const folderOwner = join(file, 'owner')
  const create = async (path: string, prepared?: string) => {
    const handle = await open(path, 'wx', 0o600)
    try {
      const text = prepared ?? JSON.stringify(start
        ? { ...mine, start: await inTime(localDisk(handle)) ? { ...start, localDisk: true } : start }
        : mine)
      await write(handle, text)
      return { identity: await handle.stat({ bigint: true }), text }
    } catch (error) {
      if (await sameFile(path, await handle.stat({ bigint: true }))) await rm(path, { force: true })
      throw error
    } finally {
      await handle.close()
    }
  }
  type Published = { path: string; identity: BigIntStats }
  let owned: Published | undefined
  const release = async () => {
    if (!owned || !await sameFile(owned.path, owned.identity)) return
    const text = await readFile(owned.path, 'utf8').catch(missing)
    if (text === null || ownerOf(text).token !== mine.token || !await sameFile(owned.path, owned.identity)) return
    if (owned.path === folderOwner) {
      // The published directory is always nonempty. Retire it in one move so
      // a cut while deleting its contents cannot leave an empty writer lock.
      await rename(file, stagedFolder)
      await clearOwnerFolder(stagedFolder)
    } else await rm(file)
    await syncDirectory(home)
  }
  const publish = async () => {
    const pending = await create(next)
    try {
      if (!await sameFile(next, pending.identity)) throw new Error(CHANGED)
      try {
        await link(next, file)
        owned = { path: file, identity: pending.identity }
        return
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code === 'EEXIST') {
          if (await sameFile(file, pending.identity)) owned = { path: file, identity: pending.identity }
          return
        }
        // Windows translates ERROR_INVALID_FUNCTION (including exFAT) to EISDIR.
        if (!LINK_UNAVAILABLE.has(code ?? '') && !(process.platform === 'win32' && code === 'EISDIR')) throw error
      }

      // A nonempty directory can be published by rename even without links.
      // It cannot replace an earlier version's regular file or another desk's
      // nonempty directory. The owner is complete before the name is visible.
      await mkdir(stagedFolder, { mode: 0o700 })
      const guard = await lstat(stagedFolder, { bigint: true })
      try {
        const member = join(stagedFolder, 'owner')
        const { identity } = await create(member, pending.text)
        await syncDirectory(stagedFolder)
        if (!await sameFile(member, identity) || !await sameFile(stagedFolder, guard)) throw new Error(CHANGED)
        try { await rename(stagedFolder, file) }
        catch (error) {
          if (await lstat(file).catch(missing)) return
          throw error
        }
        owned = { path: folderOwner, identity }
      } finally {
        if (await sameFile(stagedFolder, guard)) await clearOwnerFolder(stagedFolder)
      }
    } finally {
      await sameFile(next, pending.identity).then(ours => ours ? rm(next, { force: true }) : undefined).catch(() => {})
    }
  }

  const recover = async () => {
    const entry = await lstat(file)
    const path = entry.isDirectory() ? folderOwner : file
    const lock = await open(path, 'r')
    let observed: Writer, identity: BigIntStats, number: Awaited<ReturnType<typeof ended>>
    try {
      observed = await readOwner(lock, repair)
      identity = await lock.stat({ bigint: true })
      number = await ended(observed, startOf, () => inTime(localDisk(lock)))
      if (number === 'unknown') {
        throw new Error(`Another desk holds this state directory, or the owner of its writer lock cannot be verified. ${repair}`)
      }
      if (number === 'held') throw new DeskWriterHeld(held)
    } finally { await lock.close() }

    if (!await sameFile(path, identity) || ownerOf(await readFile(path, 'utf8')).token !== observed.token) {
      throw new Error(CHANGED)
    }

    // Keep this database's name stable. The OS drops its exclusive lock if a
    // recovering process dies, so the next process can reuse its fence.
    const gate = new DatabaseSync(join(home, '.desk-writer-recovery.sqlite'))
    try {
      try { gate.exec('BEGIN EXCLUSIVE') }
      catch (error) {
        if ((error as { errcode?: number }).errcode === 5) throw new DeskWriterHeld(held)
        throw error
      }

      // Older recoveries use mkdir at this name. A regular file keeps them
      // out while we replace the owner and can only belong to a recovery that
      // held the SQLite lock. An older directory has no such proof.
      const fence = await open(recovery, 'wx', 0o600).catch(async (error: NodeJS.ErrnoException) => {
        if (error.code !== 'EEXIST') throw error
        if (!(await lstat(recovery)).isFile()) {
          throw new Error(`Desk writer recovery is already held. Repair desk-writer-recovery before retrying. ${repair}`)
        }
        return open(recovery, 'r')
      })
      const guard = await fence.stat({ bigint: true })
      await fence.close()
      let pending: BigIntStats | undefined
      try {
        pending = (await create(next)).identity
        if (!await sameFile(recovery, guard) || !await sameFile(path, identity)) throw new Error(CHANGED)
        if (ownerOf(await readFile(path, 'utf8')).token !== observed.token) throw new Error(CHANGED)
        if (number === 'free' && !dead(observed.pid)) throw new DeskWriterHeld(held)
        if (!await sameFile(next, pending)) throw new Error(CHANGED)
        await rename(next, path).catch((error: NodeJS.ErrnoException) => {
          throw error.code === 'ENOENT' || error.code === 'EXDEV' ? new Error(CHANGED, { cause: error }) : error
        })
        owned = { path, identity: pending }
      } finally {
        if (pending && await sameFile(next, pending)) await rm(next)
        if (await sameFile(recovery, guard)) await rm(recovery)
      }
    } finally { gate.close() }
  }

  try {
    if (!await lstat(file).catch(missing)) await publish()
    if (!owned) await recover()
    if (!owned || !await sameFile(owned.path, owned.identity)) throw new Error(CHANGED)
    // A cut can leave private staging entries. Only collect our own naming
    // scope and only once the starting process is gone.
    const staged = await readdir(home, { withFileTypes: true }).catch(() => [])
    for (const entry of staged) {
      if (!entry.name.startsWith(pendingPrefix)) continue
      const prior = /^([1-9]\d{0,9})-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}(-dir)?$/.exec(entry.name.slice(pendingPrefix.length))
      if (!prior || (prior[2] ? !entry.isDirectory() : !entry.isFile())) continue
      const pid = Number(prior[1])
      if (pid > 2147483647 || !dead(pid)) continue
      const path = join(home, entry.name)
      await (prior[2] ? clearOwnerFolder(path) : rm(path, { force: true })).catch(() => {})
    }
    await syncDirectory(home)
    if (!await sameFile(owned.path, owned.identity)) throw new Error(CHANGED)
    return { release }
  } catch (error) {
    await release().catch(() => {}) // Report the acquisition failure even if cleanup cannot be flushed.
    throw error
  }
}
