import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, open, readFile, readlink, rm, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'

import { syncDirectory } from './store.js'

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

/** Linux only, and null whenever something cannot be read: whoever asks then has the number alone. */
export const processStart = async (
  pid: number,
  platform: NodeJS.Platform = process.platform,
  read: (path: string) => Promise<string> = path => readFile(path, 'utf8'),
  follow: (path: string) => Promise<string> = path => readlink(path),
): Promise<Start | null> => {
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
 * Every mount as this kernel sees it, asked for by a program of its own. The list covers every disk of the machine, so
 * one that hangs can hold the read up for good. Here it would keep one of the few file threads, and keep the host from
 * ending. The other program is left to wait alone.
 */
export const listMounts = (limit = 2_000, program = 'cat', args: readonly string[] = ['/proc/self/mountinfo']): Promise<string> =>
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
  handle: { readonly fd: number },
  platform: NodeJS.Platform = process.platform,
  read: (path: string) => Promise<string> = path => readFile(path, 'utf8'),
  mounts: () => Promise<string> = () => listMounts(),
): Promise<boolean> => {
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

/**
 * Whether the process that took a lock has certainly ended. A number alone comes back: after a power cut a machine
 * gives the same low ones out again, even to the host that then starts, which would meet its own old lock at every boot.
 * A number no process has here is taken as ended, as it always was, even when the lock is from another machine or
 * container. A number that is alive here counts as running unless the lock shows that it now means another process,
 * which can be told only on the same machine and in the same container, and only by a boot and a tick that are whole.
 */
const ended = async (
  owner: Writer,
  startOf: (pid: number) => Promise<Start | null>,
  localDisk: () => Promise<boolean>,
): Promise<false | 'free' | 'another'> => {
  if (dead(owner.pid)) return 'free'
  const { space, boot, tick, localDisk: ownersDisk } = owner.start ?? {}
  const here = await startOf(process.pid)
  if (!here || space !== here.space || typeof boot !== 'string' || !/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/.test(boot) ||
    typeof tick !== 'string' || !/^[1-9]\d*$/.test(tick)) return false
  // Two machines made from one image can have the same id, and their boots differ while both run. So another boot is an
  // earlier one only where both had this lock on a disk of their own: one that is local here can be shared from here.
  if (boot !== here.boot) return ownersDisk === true && await localDisk() && 'another'
  const now = await startOf(owner.pid)
  return now !== null && now.tick !== tick && 'another'
}

const HELD = 'Another desk holds this state directory. Close it before opening this desk.'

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
  const create = async (): Promise<void> => {
    const handle = await open(file, 'wx', 0o600)
    try {
      const said: Writer = start ? { ...mine, start: { ...start, ...(await localDisk(handle) ? { localDisk: true } : {}) } } : mine
      await write(handle, JSON.stringify(said))
    } catch (error) {
      await handle.close()
      await rm(file, { force: true })
      throw error
    }
    await handle.close()
    await syncDirectory(home)
  }
  try {
    await create()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    const lock = await open(file, 'r')
    let observed: Writer, number: Awaited<ReturnType<typeof ended>>
    try {
      observed = ownerOf(await lock.readFile('utf8'))
      number = await ended(observed, startOf, () => localDisk(lock))
      if (!number) throw new Error(HELD)
    } finally {
      await lock.close()
    }
    try {
      await mkdir(recovery)
    } catch {
      throw new Error('Desk writer recovery is already held. Repair desk-writer-recovery before retrying.')
    }
    try {
      // The same lock is still the same process's, and that one has ended. Nothing is waited for between this and its removal.
      const current = ownerOf(await readFile(file, 'utf8'))
      if (current.token !== observed.token) {
        throw new Error('The desk writer changed during recovery. Close the other desk and retry.')
      }
      // A number that was free was all there was to go by, so it has to be free still.
      if (number === 'free' && !dead(observed.pid)) throw new Error(HELD)
      await rm(file)
      await create()
    } finally {
      await rm(recovery, { recursive: true })
    }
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
