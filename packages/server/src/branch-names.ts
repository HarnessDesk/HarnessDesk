import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { promisify } from 'node:util'

import { HARDENED_GIT_CONFIG } from './git-hardening.js'
import { atomicJson } from './goals/store.js'
import { repositoryRoot, samePath, shellCheckoutIdentity } from './worktree.js'

/**
 * What a branch the desk recorded is called now, after a person renamed it on the desk.
 *
 * A Seat, its lane, a finished card, a Run and every fact about them name a branch, each in a store of its own, and a
 * commit is held to that name (`card-commit.ts`). They stay as they were written. A rename is one entry here instead,
 * and whoever reads one of those names asks what it is called now: so the lane and its Seat never disagree, and the one
 * write that records the rename is the whole of it.
 *
 * Only a rename a person made in the desk's own Git screen is ever entered. What a folder, Git or an agent says a branch
 * is called changes nothing: Git is asked one thing only, after a stop in the middle — whether a rename this desk had
 * already written down was made.
 */

const run = promisify(execFile)

/** A rename that was made. It holds for what was recorded in these folders up to `at`, never for a later branch of the old name. */
interface Renamed { readonly id: string; readonly from: string; readonly to: string; readonly folders: readonly string[]; readonly at: number }
/** One written down before Git is asked for it, and gone once it is known whether Git made it. */
interface Asked { readonly id: string; readonly root: string; readonly from: string; readonly to: string; readonly folders: readonly string[] }

export interface BranchNamesPort {
  /** The project folder of everything on record that names this branch. */
  holding(branch: string): readonly string[]
  /** Every project folder on record, however it is spelled. */
  projects(): Promise<readonly string[]>
  /** Why this branch cannot be renamed at this moment, or null. */
  busy(branch: string, folders: ReadonlySet<string>): string | null
  /** Runs while no Seat opens or closes and no board is saved; rejects when it cannot begin soon. */
  still<T>(work: () => Promise<T>): Promise<T>
  /** Resolves once every Seat opening under way has read its branch and is recorded. */
  opened(): Promise<void>
  /** Carries the name in the list of conversations' worktrees; answers how to put it back. */
  carry(root: string, from: string, to: string): () => void
  log(message: string, details: Readonly<Record<string, unknown>>): void
}

const words = (error: unknown): string => (error instanceof Error ? error.message : String(error)).split('\n')[0]!.replace(/[.\s]+$/, '')
const texts = (value: unknown): value is string[] => Array.isArray(value) && value.every((one) => typeof one === 'string')
const named = (value: unknown): value is Omit<Asked, 'root'> => {
  const one = value as Partial<Asked> | null
  return typeof one === 'object' && one !== null && typeof one.id === 'string' && !!one.from && typeof one.from === 'string' &&
    !!one.to && typeof one.to === 'string' && texts(one.folders)
}

const git = async (root: string, args: readonly string[]): Promise<string> =>
  (await run('git', ['-C', root, ...HARDENED_GIT_CONFIG, ...args], { timeout: 20_000 })).stdout

/** Whether Git made this rename: the new name is there and the old one is not. Throws when Git cannot say. */
const made = async ({ root, from, to }: Pick<Asked, 'root' | 'from' | 'to'>): Promise<boolean> => {
  const refs = (await git(root, ['for-each-ref', '--format=%(refname)', `refs/heads/${from}`, `refs/heads/${to}`])).split('\n')
  return refs.includes(`refs/heads/${to}`) && !refs.includes(`refs/heads/${from}`)
}

export class BranchNames {
  #renames: readonly Renamed[] = []
  #asked: readonly Asked[] = []
  /** Why the file cannot be trusted: names then read as they were recorded, and nothing recorded is renamed. */
  #problem: string | null = null
  #moving: Promise<void> | null = null
  readonly #using = new Set<Promise<unknown>>()

  constructor(private readonly file: string, private readonly port: BranchNamesPort, private readonly write: typeof atomicJson = atomicJson) {}

  async load(): Promise<void> {
    try {
      const saved = await this.#read()
      this.#renames = saved.renames
      this.#asked = saved.asked
      this.#problem = null
    } catch (error) {
      this.#problem = words(error)
      this.#renames = []
      this.#asked = []
      this.port.log('the renamed branches could not be read, so branches keep the names they were recorded with', { error: this.#problem })
    }
  }

  /** What the branch recorded as `branch` in this folder, no earlier than `since`, is called now. */
  now<T extends string | null>(folder: string, branch: T, since: number): T | string {
    if (branch === null) return branch
    let name: string = branch
    for (const one of this.#renames) if (one.from === name && since <= one.at && one.folders.includes(folder)) name = one.to
    return name
  }

  /**
   * Work that reads a recorded name and acts on it — a commit, a finish — while no rename is under way. It must not
   * itself wait for a Goal or for another call of this.
   */
  async using<T>(work: () => Promise<T>): Promise<T> {
    if (this.#asked.length) await this.settle()
    while (this.#moving) await this.#moving
    const doing = work()
    this.#using.add(doing)
    try { return await doing } finally { this.#using.delete(doing) }
  }

  /** Finds out what became of a rename that was asked of Git when the desk stopped. One Git cannot answer for is asked about again. */
  settle(): Promise<void> {
    return this.#alone(async () => {
      for (const one of this.#asked) {
        try {
          if (await made(one)) {
            await this.port.opened()
            this.port.carry(one.root, one.from, one.to)
            await this.#keep(one)
          } else await this.#forget(one)
        } catch (error) {
          this.port.log('a renamed branch could not be recorded yet', { error: words(error) })
        }
      }
    })
  }

  /**
   * Renames a branch with `rename`, and the name on every record of it in the same step. A branch nothing on record
   * names is only renamed. When the record cannot be written, the branch keeps its name.
   */
  async rename(root: string, from: string, to: string, rename: () => Promise<void>): Promise<void> {
    if (from === to || !await this.#held(root, from)) return rename()
    const refuse = (why: string): Error => new Error(`${from} was not renamed: ${why}.`)
    if (this.#problem) throw refuse(`HarnessDesk cannot read its record of renamed branches (${this.#problem}), and a Team works on this one`)
    if (this.#asked.length) await this.settle()
    await this.port.still(() => this.#alone(async () => {
      const main = await repositoryRoot(root) ?? root
      const folders = new Set([main, ...await this.#here(root, [...await this.port.projects(), ...this.port.holding(from)])])
      const busy = this.port.busy(from, folders)
      if (busy) throw refuse(busy)
      const asked: Asked = { id: randomUUID(), root: main, from, to, folders: [...folders] }
      const cannot = (error: unknown): Error => refuse(`HarnessDesk could not record the new name for the Team that works on it (${words(error)})`)
      try { await this.#save(this.#renames, [...this.#asked, asked]) } catch (error) { throw cannot(error) }
      try {
        await rename()
      } catch (error) {
        // Git can fail after it moved the branch: it goes back, so that the name on record is the branch's.
        await this.#undo(asked)
        throw error
      }
      let putBack = (): void => {}
      try {
        await this.port.opened()
        putBack = this.port.carry(main, from, to)
        await this.#keep(asked)
      } catch (error) {
        putBack()
        if (await this.#undo(asked)) throw cannot(error)
        throw new Error(`${from} is now ${to}, but HarnessDesk could not record that (${words(error)}) and could not put the old name back. It tries again before the next commit of the Team.`)
      }
    }))
  }

  /** The branch under its old name again, and the entry gone; false when Git would not, and the entry then stays. */
  async #undo(asked: Asked): Promise<boolean> {
    try {
      if (await made(asked)) await git(asked.root, ['branch', '-m', asked.to, asked.from])
    } catch (error) {
      this.port.log('a branch could not be given its old name back', { error: words(error) })
      return false
    }
    // What is left on disk when this fails says a rename was asked for. The next start sees that Git did not make it.
    await this.#forget(asked).catch(() => { this.#asked = this.#asked.filter((one) => one.id !== asked.id) })
    return true
  }

  #keep({ root: _root, ...asked }: Asked): Promise<void> {
    // Later than every rename before it, whatever the clock does: they are read in this order.
    const at = Math.max(Date.now(), (this.#renames.at(-1)?.at ?? 0) + 1)
    return this.#save([...this.#renames, { ...asked, at }], this.#asked.filter((one) => one.id !== asked.id))
  }

  #forget(asked: Asked): Promise<void> {
    return this.#save(this.#renames, this.#asked.filter((one) => one.id !== asked.id))
  }

  async #held(root: string, branch: string): Promise<boolean> {
    return (await this.#here(root, this.port.holding(branch))).length > 0
  }

  /** Those of these folders that are checkouts of the repository at `root`. */
  async #here(root: string, folders: readonly string[]): Promise<readonly string[]> {
    const all = [...new Set(folders)]
    if (all.length === 0) return []
    const common = (await shellCheckoutIdentity(root))?.gitCommonDir
    if (!common) return []
    const found = await Promise.all(all.map(async (folder) => {
      const there = (await shellCheckoutIdentity(folder))?.gitCommonDir
      return there !== undefined && samePath(there, common)
    }))
    return all.filter((_folder, index) => found[index])
  }

  async #alone<T>(work: () => Promise<T>): Promise<T> {
    while (this.#moving) await this.#moving
    let done!: () => void
    this.#moving = new Promise((resolve) => { done = resolve })
    try {
      await Promise.allSettled([...this.#using])
      return await work()
    } finally {
      this.#moving = null
      done()
    }
  }

  async #read(): Promise<{ readonly renames: readonly Renamed[]; readonly asked: readonly Asked[] }> {
    let raw: string
    try { raw = await readFile(this.file, 'utf8') } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { renames: [], asked: [] }
      throw error
    }
    const saved = JSON.parse(raw) as { version?: unknown; renames?: unknown; asked?: unknown } | null
    if (saved?.version !== 1 || !Array.isArray(saved.renames) || !Array.isArray(saved.asked) ||
        !saved.renames.every((one) => named(one) && Number.isFinite((one as Partial<Renamed>).at)) ||
        !saved.asked.every((one) => named(one) && typeof (one as Partial<Asked>).root === 'string')) throw new Error('it is damaged')
    return { renames: saved.renames as Renamed[], asked: saved.asked as Asked[] }
  }

  async #save(renames: readonly Renamed[], asked: readonly Asked[]): Promise<void> {
    if (this.#problem) throw new Error(this.#problem)
    await mkdir(dirname(this.file), { recursive: true })
    try {
      await this.write(this.file, { version: 1, renames, asked })
    } catch (error) {
      // The file can be in place although the write reports a failure: what a start would read is what counts.
      const there = await this.#read().catch(() => null)
      if (JSON.stringify(there) !== JSON.stringify({ renames, asked })) throw error
    }
    this.#renames = renames
    this.#asked = asked
  }
}
