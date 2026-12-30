import { listMounts } from './goals/writer-lease.js'
import { realpath } from './plain-fs.js'

/** As long as a look at a worktree may take: a busy computer is no reason to say that this could not be told. */
const LIST_MS = 20_000

/** The end of "because …", for a list that failed, hung or came back empty. */
export const MOUNTS_UNTOLD = 'it could not be told whether another disk is mounted in it'
export class MountsUntold extends Error {
  /** A batch asks for it once more at its end, as for one that was not read in time. */
  readonly wireCode = 'worktreeLate'
  constructor(cause: unknown) { super(`The worktree was kept, because ${MOUNTS_UNTOLD}.`, { cause }) }
}

/**
 * Where in a folder something else is mounted, by names inside it: another
 * disk, or a folder from elsewhere. Asked of the system's own list, since a look
 * does not go through every package. Throws `MountsUntold` when there is no
 * answer, and an empty list is none: the disk the system runs from is always on
 * it. Windows has no such list; there only the deletion itself tells (`worktree-removal.ts`).
 */
export const mountedIn = async (folder: string, platform: NodeJS.Platform = process.platform,
  list = (): Promise<string> => platform === 'darwin' ? listMounts(LIST_MS, '/sbin/mount', []) : listMounts(LIST_MS)): Promise<readonly string[]> => {
  if (platform !== 'darwin' && platform !== 'linux') return []
  const text = await list().catch((error: unknown) => { throw new MountsUntold(error) })
  if (!text.trim()) throw new MountsUntold('The list was empty.')
  const inside = `${folder}/`, lines = text.split('\n')
  const places = platform === 'linux'
    // The fifth field, with a space in it written as \040.
    ? lines.map(line => (line.split(' ')[4] ?? '').replace(/\\([0-7]{3})/g, (_, code: string) => String.fromCharCode(parseInt(code, 8))))
    // `<disk> on <place> (<kind>, …)`, and either name may hold anything.
    : lines.map(line => line.slice(Math.max(0, line.indexOf(` on ${inside}`)) + 4, line.lastIndexOf(' (')))
  return places.filter(place => place.startsWith(inside)).map(place => place.slice(inside.length))
}

/** Refuses to remove a worktree that has another disk in it: once its folder moved, that disk could not even be taken out. */
export const assertNoOtherDisk = async (path: string): Promise<void> => {
  const [place] = await mountedIn(await realpath(path))
  if (place !== undefined) throw new Error(`The worktree was kept, because ${otherDiskAt(place)}.`)
}
export const otherDiskAt = (place: string): string => `another disk is mounted in it, at ${place}`
