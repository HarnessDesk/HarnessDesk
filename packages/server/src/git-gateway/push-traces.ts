import { readFile, readdir, stat } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'

/** A push as it shows in the checkout it was made from. `branch` is the remote's branch with the remote's name before it, `at` when it was made, in milliseconds. */
export interface PushTrace { readonly branch: string; readonly sha: string; readonly at: number; readonly key: string }
/** The pushes a repository's logs showed when somebody looked, each with its time as it stood then; `at` is when what they looked for began. */
export interface PushesSeen { readonly at: number; readonly keys: ReadonlyMap<string, number> }
/** All of them at one look, and the time of each by its key. */
interface Pushes { readonly pushes: readonly PushTrace[]; readonly keys: ReadonlyMap<string, number> }
/** When a command ran, in milliseconds, and what the logs showed as it began, where somebody looked then. */
export interface Ran { readonly startedAt: number; readonly completedAt?: number; readonly before?: PushesSeen | null }

/** What Git writes when it moves its own copy of a remote's branch because it pushed there. A fetch writes other words. */
const BY_PUSH = 'update by push'
const second = (at: number): number => Math.floor(at / 1000)

/**
 * The pushes a repository's own logs of its remote branches show, whoever
 * started the Git that made them. A file is read again only when it changed.
 */
export class PushLog {
  readonly #files = new Map<string, { readonly mark: string; readonly pushes: readonly PushTrace[] }>()
  #all: Pushes = { pushes: [], keys: new Map() }
  constructor(private readonly commonDir: string) {}
  async read(): Promise<Pushes> {
    const logs = join(this.commonDir, 'logs', 'refs', 'remotes'), there = new Set<string>()
    let changed = false
    for (const entry of await readdir(logs, { recursive: true, withFileTypes: true }).catch(() => [])) {
      if (!entry.isFile()) continue
      const file = join(entry.parentPath, entry.name), now = await stat(file).catch(() => null)
      if (!now) continue
      there.add(file)
      const mark = `${now.ino} ${now.size} ${now.mtimeMs}`
      if (this.#files.get(file)?.mark === mark) continue
      this.#files.set(file, { mark, pushes: entries(await readFile(file, 'utf8').catch(() => ''), relative(logs, file).split(sep).join('/'), now.mtimeMs) })
      changed = true
    }
    for (const file of this.#files.keys()) if (!there.has(file)) { this.#files.delete(file); changed = true }
    if (changed) {
      const pushes = [...this.#files.values()].flatMap(file => file.pushes)
      this.#all = { pushes, keys: new Map(pushes.map(push => [push.key, push.at])) }
    }
    return this.#all
  }
}

function entries(text: string, branch: string, written: number): readonly PushTrace[] {
  const lines = text.trimEnd().split('\n'), found: PushTrace[] = []
  for (const [index, line] of lines.entries()) {
    const [, sha, seconds, why] = /^[0-9a-f]+ ([0-9a-f]+) .*> (\d+) [+-]\d+\t(.*)$/.exec(line) ?? []
    if (!sha || why !== BY_PUSH) continue
    // The entry's own time counts, never the file's, which Git writes anew when it tidies up. The file only says when
    // within that second the last entry came. The remote's name is no part of the key: renaming a remote moves its logs.
    const own = Number(seconds)
    found.push({ branch, sha, at: index === lines.length - 1 && second(written) === own ? written : own * 1000, key: `${sha} ${seconds} ${branch.slice(branch.indexOf('/') + 1)}` })
  }
  return found
}

/** Whether the time an entry gives is within what ran. */
export const datedWithin = (push: PushTrace, ran: Ran): boolean => second(push.at) >= second(ran.startedAt) && second(push.at) <= second(ran.completedAt ?? Date.now())
/**
 * Whether a push was made while something ran. One that was in the log as it
 * began was not, unless its time says that the look came a moment late. Where
 * nobody looked then, the entry's own time decides alone.
 */
export function madeWhile(push: PushTrace, ran: Ran): boolean {
  if (!ran.before) return datedWithin(push, ran)
  const then = ran.before.keys.get(push.key)
  if (then !== undefined) return then >= ran.before.at && datedWithin(push, ran)
  return datedWithin(push, ran) || push.at < ran.startedAt || push.at > Date.now()
}
