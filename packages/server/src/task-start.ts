import { createHash } from 'node:crypto'
import { lstat, readFile, readlink } from 'node:fs/promises'
import { resolve } from 'node:path'

import { movedFrom } from '@harnessdesk/protocol'

import { errnoOf, NOTHING_HERE } from './errno.js'
import { status } from './git.js'

/**
 * What already lay changed in a folder when a task began, so that its changes are told apart from the ones that were
 * there. Only a mark of each file is kept, never its text: whether one is still the same can be said for certain, and
 * what has changed in one that is not the same cannot.
 */
export interface TaskStart {
  /** By the path from the top of the repository. */
  readonly files: Readonly<Record<string, string>>
  /** There were more than are marked here. */
  readonly more?: true
}

export interface SinceStart<File> {
  readonly changed: readonly File[]
  /** Paths that already had changes, or were there without being in Git, and are different now: how much of it is the task's cannot be told. */
  readonly earlier: readonly string[]
}

const FILES = 2_000
const FILE_BYTES = 1024 * 1024
const TOTAL_BYTES = 32 * 1024 * 1024
const AT_ONCE = 8

const digest = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('base64url')

/** `read` is the most of a file that is read; a longer one is known by its size, its times and its place on the disk. */
const markOf = async (root: string, path: string, read: (size: number) => boolean): Promise<string> => {
  const full = resolve(root, path)
  try {
    const info = await lstat(full)
    if (info.isSymbolicLink()) return `link ${digest(await readlink(full))}`
    if (!info.isFile()) return 'other'
    if (!read(info.size)) return `long ${info.size} ${info.mtimeMs} ${info.ctimeMs} ${info.ino}`
    return `text ${info.mode & 0o111 ? 'x' : '-'} ${digest(await readFile(full))}`
  } catch (error) {
    if (NOTHING_HERE.has(errnoOf(error))) return 'none'
    throw error
  }
}

const each = async <T>(items: readonly T[], work: (item: T) => Promise<void>): Promise<void> => {
  let next = 0
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, items.length) }, async () => { while (next < items.length) await work(items[next++]!) }))
}

/** Null where the folder is not in Git. Read before the agent hears of the task. */
export async function readTaskStart(folder: string): Promise<TaskStart | null> {
  const git = await status(folder, undefined, true)
  if (!git) return null
  const paths = [...new Set(git.files.map(file => file.path))]
  const files: Record<string, string> = Object.create(null)
  let left = TOTAL_BYTES
  await each(paths.slice(0, FILES), async path => {
    files[path] = await markOf(git.root, path, size => size <= FILE_BYTES && (left -= size) >= 0)
  })
  return { files, ...(paths.length > FILES ? { more: true as const } : {}) }
}

/** A file that is still as it was marked. One that was read then is read now, whatever its size has become. */
const stillIs = async (root: string, path: string, mark: string): Promise<boolean> =>
  await markOf(root, path, size => !mark.startsWith('long ') && size <= FILE_BYTES).catch(() => null) === mark

/** Whether a file is one of these, moved: by its text, or for a long one by its size, its time and its place on the disk. */
const isOneOf = async (root: string, path: string, marks: readonly string[]): Promise<boolean> => {
  const placed = (mark: string) => mark.split(' ').filter((_part, index) => index !== 3).join(' ')
  const [long, short] = [marks.filter(mark => mark.startsWith('long ')), marks.filter(mark => !mark.startsWith('long '))]
  const now = (read: (size: number) => boolean) => markOf(root, path, read).catch(() => null)
  if (short.length > 0 && short.includes(await now(size => size <= FILE_BYTES) ?? '')) return true
  return long.length > 0 && long.map(placed).includes(placed(await now(() => false) ?? ''))
}

const isNew = (diff: string): boolean => /^new file mode /m.test(diff.slice(0, diff.indexOf('\n@@') + 1 || undefined))

/**
 * Splits what differs from the commit a task began on into what changed since it began and what it cannot say. `start`
 * is null for a task from before this was kept, or one whose folder did not answer in time: then a file Git had not
 * seen is the task's only when it was made after `began`.
 */
export async function sinceStart<File extends { readonly path: string; readonly diff: string }>(
  root: string, files: readonly File[], start: TaskStart | null, began: number,
): Promise<SinceStart<File>> {
  const earlier = new Set<string>(), theirs = new Set<string>()
  const listed = new Set(files.map(file => file.path)), from = new Map(files.map(file => [file.path, movedFrom(file.diff)]))
  // Put back as the commit has it, or taken away: no difference is left to show, and it is not as it was either.
  const gone: string[] = []
  await each(Object.entries(start?.files ?? {}).filter(([path]) => !listed.has(path)), async ([path, mark]) => {
    if (await stillIs(root, path, mark)) return
    earlier.add(path)
    if (await stillIs(root, path, 'none')) gone.push(mark)
  })
  await each([...listed], async path => {
    const mark = start && Object.hasOwn(start.files, path) ? start.files[path]! : null
    if (mark !== null) {
      if (await stillIs(root, path, mark)) return
      earlier.add(path)
      return
    }
    // Moved by the task, with what lay changed in it.
    const was = from.get(path) ?? null
    if (start && was !== null && Object.hasOwn(start.files, was) || gone.length > 0 && await isOneOf(root, path, gone)) { earlier.add(path); return }
    if ((!start || start.more) && (was !== null || files.some(file => file.path === path && isNew(file.diff)))) {
      // A disk that keeps no time of birth answers with none, or with an earlier one: never with one that is too late.
      const born = await lstat(resolve(root, path)).then(info => info.birthtimeMs, () => 0)
      if (born < began) { earlier.add(path); return }
    }
    theirs.add(path)
  })
  return { changed: files.filter(file => theirs.has(file.path)), earlier: [...earlier].sort() }
}
