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
  /** Where the machine says it. Read from a file, so any part can be missing. */
  start?: Partial<Start> | null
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
      follow('/proc/self/ns/pid'), follow('/proc/self/ns/time').catch(() => 'one clock'), read('/proc/sys/kernel/random/boot_id'), read(`/proc/${pid}/stat`)])
    // The program's name is in brackets and may hold anything. The start is field 22, the twentieth after it.
    const tick = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]
    // A container can be given another machine's `/proc`, where the numbers are not the ones used here.
    if (self !== String(process.pid) || !machine.trim() || !boot.trim() || !tick) return null
    return { space: `${machine.trim()} ${numbers} ${ticks}`, boot: boot.trim(), tick: tick.trim() }
  } catch {
    return null
  }
}

/**
 * Whether the process that took a lock has certainly ended. A number alone comes back: after a power cut a machine
 * gives the same low ones out again, even to the host that then starts, which would meet its own old lock at every boot.
 * Whatever cannot be told counts as running, and so does everything on another machine or in another container, whose
 * processes cannot be seen from here.
 */
const ended = async (owner: Writer, startOf: (pid: number) => Promise<Start | null>): Promise<boolean> => {
  if (dead(owner.pid)) return true
  const { space, boot, tick } = owner.start ?? {}
  const here = await startOf(process.pid)
  if (!here || !boot || !tick || space !== here.space) return false
  if (boot !== here.boot) return true
  const now = await startOf(owner.pid)
  return now !== null && now.tick !== tick
}

export async function acquireDeskWriter(
  home: string,
  write: (handle: FileHandle, text: string) => Promise<void> = async (handle, text) => {
    await handle.writeFile(text)
    await handle.sync()
  },
  startOf: (pid: number) => Promise<Start | null> = processStart,
): Promise<{ release(): Promise<void> }> {
  await mkdir(home, { recursive: true })
  const file = join(home, 'desk-writer.lock')
  const recovery = join(home, 'desk-writer-recovery')
  const start = await startOf(process.pid)
  const mine: Writer = { version: 1, pid: process.pid, token: randomUUID(), startedAt: Date.now(), ...(start ? { start } : {}) }
  const create = async (): Promise<void> => {
    const handle = await open(file, 'wx', 0o600)
    try {
      await write(handle, JSON.stringify(mine))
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
    const observed = ownerOf(await readFile(file, 'utf8'))
    if (!await ended(observed, startOf)) {
      throw new Error('Another desk holds this state directory. Close it before opening this desk.')
    }
    try {
      await mkdir(recovery)
    } catch {
      throw new Error('Desk writer recovery is already held. Repair desk-writer-recovery before retrying.')
    }
    try {
      // The same lock is still the same process's, and that one has ended. Nothing is asked between this and its removal.
      const current = ownerOf(await readFile(file, 'utf8'))
      if (current.token !== observed.token) {
        throw new Error('The desk writer changed during recovery. Close the other desk and retry.')
      }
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
