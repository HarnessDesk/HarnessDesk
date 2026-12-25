import { randomUUID } from 'node:crypto'
import { mkdir, open, readFile, readlink, rename, rm, rmdir, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'

import { syncDirectory } from './store.js'
import { macStart, onMacDisk } from './writer-lease-mac.js'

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

const ownerOf = (text: string): Writer => {
  try {
    const value = JSON.parse(text) as Partial<Writer> | null
    if (!value || value.version !== 1 || !Number.isSafeInteger(value.pid) || Number(value.pid) < 1 ||
      typeof value.token !== 'string' || !value.token || !Number.isFinite(value.startedAt)) {
      throw new Error('invalid owner')
    }
    return value as Writer
  } catch {
    throw new Error('The desk writer lock is unreadable. Repair desk-writer.lock before opening this desk.')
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

/**
 * Whether an open file is on a disk that one machine mounts at a time. False whenever that cannot be told. The name is
 * the one this kernel mounted it by: `statfs` can repeat what a file server says of its own disk. The file stays open
 * meanwhile, so its mount keeps its number, whatever is mounted over its folder.
 */
export const onLocalDisk = async (
  handle: Pick<FileHandle, 'fd' | 'stat'>,
  platform: NodeJS.Platform = process.platform,
  read: (path: string) => Promise<string> = path => readFile(path, 'utf8'),
): Promise<boolean> => {
  if (platform === 'darwin') return onMacDisk(handle).catch(() => false)
  if (platform !== 'linux') return false
  try {
    const id = /^mnt_id:\t(\d+)$/m.exec(await read(`/proc/self/fdinfo/${handle.fd}`))?.[1]
    // Six fields, any number of optional ones, a dash, and the name. A space inside a path is written as \040.
    const mount = (await read('/proc/self/mountinfo')).split('\n').map(line => line.split(' ')).find(fields => fields[0] === id) ?? []
    return LOCAL_DISKS.has(mount[mount.indexOf('-', 6) + 1])
  } catch {
    return false
  }
}

/** Longer than a disk that answers needs. Listing the mounts can wait for one that does not, which need not be this one. */
const DISK_ANSWER_MS = 1000

/** What a disk says in time. Any other one is not a local one, and no start waits for it. */
const inTime = async (answer: Promise<boolean>): Promise<boolean> => {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<boolean>(resolve => { timer = setTimeout(resolve, DISK_ANSWER_MS, false) })
  try { return await Promise.race([answer, late]) } finally { clearTimeout(timer) }
}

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
): Promise<boolean> => {
  if (dead(owner.pid)) return true
  const { space, boot, tick, localDisk: ownersDisk } = owner.start ?? {}
  const here = await startOf(process.pid)
  if (!here || space !== here.space || typeof boot !== 'string' || !boot || typeof tick !== 'string' || !tick) return false
  // Two machines made from one image can have the same id, and their boots differ while both run. So another boot is an
  // earlier one only where both had this lock on a disk of their own: one that is local here can be shared from here.
  if (boot !== here.boot) return ownersDisk === true && await localDisk()
  const now = await startOf(owner.pid)
  return now !== null && now.tick !== tick
}

const CHANGED = 'The desk writer changed during recovery. Close the other desk and retry.'

export async function acquireDeskWriter(
  home: string,
  write: (handle: FileHandle, text: string) => Promise<void> = async (handle, text) => {
    await handle.writeFile(text)
    await handle.sync()
  },
  startOf: (pid: number) => Promise<Start | null> = processStart,
  localDisk: (lock: FileHandle) => Promise<boolean> = onLocalDisk,
): Promise<{ release(): Promise<void> }> {
  await mkdir(home, { recursive: true })
  const file = join(home, 'desk-writer.lock')
  const recovery = join(home, 'desk-writer-recovery')
  const start = await startOf(process.pid)
  const mine = { version: 1, pid: process.pid, token: randomUUID(), startedAt: Date.now() } satisfies Writer
  const create = async (at: string): Promise<void> => {
    const handle = await open(at, 'wx', 0o600)
    try {
      const said: Writer = start ? { ...mine, start: { ...start, ...(await inTime(localDisk(handle)) ? { localDisk: true } : {}) } } : mine
      await write(handle, JSON.stringify(said))
    } catch (error) {
      await handle.close()
      await rm(at, { force: true })
      throw error
    }
    await handle.close()
  }
  try {
    await create(file)
    await syncDirectory(home)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    const lock = await open(file, 'r')
    let observed: Writer
    try {
      observed = ownerOf(await lock.readFile('utf8'))
      if (!await ended(observed, startOf, () => inTime(localDisk(lock)))) {
        throw new Error(`Another desk holds this state directory. Close it before opening this desk. If no desk uses it, on this machine or another, move ${file} out of there and try again.`)
      }
    } finally {
      await lock.close()
    }
    try {
      await mkdir(recovery)
    } catch {
      throw new Error('Desk writer recovery is already held. Repair desk-writer-recovery before retrying.')
    }
    // Named by this attempt's own token, so no other folder has it.
    const next = join(recovery, mine.token)
    let written = false
    try {
      await create(next)
      written = true
      // The same lock is still the same process's, and that one has ended. Nothing is asked between this and its end.
      const current = ownerOf(await readFile(file, 'utf8'))
      if (current.token !== observed.token) throw new Error(CHANGED)
      // In one step, and only in the folder that was looked at: another one mounted over it since has no `next` in it,
      // so the lock that is there stays.
      await rename(next, file).catch((error: NodeJS.ErrnoException) => {
        throw error.code === 'ENOENT' || error.code === 'EXDEV' ? new Error(CHANGED, { cause: error }) : error
      })
      await syncDirectory(home)
    } catch (error) {
      // Where `next` is gone this is another folder now, and the recovery in it is another desk's.
      if (!written || await rm(next).then(() => true, () => false)) await rmdir(recovery).catch(() => {})
      throw error
    }
    // Never with what is in it, which would be another desk's.
    await rmdir(recovery)
  }
  return {
    async release(): Promise<void> {
      let current: Writer
      try {
        current = ownerOf(await readFile(file, 'utf8'))
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
        throw error
      }
      if (current.token !== mine.token) return
      await rm(file)
      await syncDirectory(home)
    },
  }
}
