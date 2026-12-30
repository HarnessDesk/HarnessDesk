import { access, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import type { Worktree, WorktreeMergeBack } from '@harnessdesk/protocol'

import { readGit } from './git-read.js'
import type { SessionIndex, SessionWorktreeRecord } from './session-index.js'
import { repositoryRoot, startBranchOf, worktreeMark, Worktrees } from './worktree.js'

const git = async (cwd: string, ...args: string[]): Promise<string> => (await readGit(cwd, args)).stdout.trim()

/** The branches a listing asks about. With the listing's own two that is four git processes, whatever it lists. */
const TARGETS = 2

const there = (path: string): Promise<boolean> => access(path).then(() => true, () => false)

const gitFolder = async (root: string): Promise<string> => {
  const link = /^gitdir: (.+)/.exec(await readFile(join(root, '.git'), 'utf8').catch(() => ''))?.[1]
  return link ? resolve(root, link) : join(root, '.git')
}

/** A repository's default branch, and the one it has checked out: a worktree nobody named a base for was cut from that one. */
const usualBranches = async (root: string): Promise<string[]> => {
  const dir = await gitFolder(root)
  const names = await Promise.all([['refs/remotes/origin/HEAD', 'refs/remotes/origin/'], ['HEAD', 'refs/heads/']].map(async ([file, to]) => {
    const at = /^ref: (.+)/.exec(await readFile(join(dir, file!), 'utf8').catch(() => ''))?.[1]
    return at?.startsWith(to!) ? at.slice(to!.length) : null
  }))
  return [...new Set(names)].filter(name => typeof name === 'string')
}

/**
 * Which of these branches a repository still has. Read from the files git keeps them in, so that it starts no git; where
 * they are kept some other way every one counts, and asking git about one that is gone only finds nothing merged.
 */
const branchesKept = async (root: string, names: readonly string[]): Promise<ReadonlySet<string>> => {
  const dir = await gitFolder(root)
  if (!await there(join(dir, 'refs', 'heads')) || await there(join(dir, 'reftable'))) return new Set(names)
  const packed = new Set((await readFile(join(dir, 'packed-refs'), 'utf8').catch(() => '')).split('\n').map(line => line.slice(line.indexOf(' ') + 1)))
  const kept = await Promise.all(names.map(name => packed.has(`refs/heads/${name}`) || there(join(dir, 'refs', 'heads', name))))
  return new Set(names.filter((_, at) => kept[at]))
}

/** One run at a time for each key. Whoever asks while one runs shares the next: what they asked about may be newer than the running one saw. */
const sharing = <T>(work: (key: string) => Promise<T>): ((key: string) => Promise<T>) => {
  const running = new Map<string, { readonly now: Promise<T>; next?: Promise<T> }>()
  const ask = (key: string): Promise<T> => {
    const at = running.get(key)
    if (at) return at.next ??= at.now.then(() => {}, () => {}).then(() => ask(key))
    const now = work(key).finally(() => running.delete(key))
    running.set(key, { now })
    return now
  }
  return ask
}

/**
 * The worktrees as a window lists them: each with the conversation it was made
 * for, so a person is shown a name rather than the id in its folder.
 *
 * It also keeps what is known of the work in each, for the list of
 * conversations: done when its last turn left nothing uncommitted and the
 * branch it was made from has its commits. Where no start is on
 * record, the branch the project has checked out or its default one will do. Anything else is not known to be
 * done, a squash merge included. No listing looks inside a worktree or compares
 * contents: a worktree is asked for uncommitted files once, when a turn in it
 * ends. The host's own callers read the plain list.
 */
export class WorktreesWithChats extends Worktrees {
  readonly #list = sharing((root) => this.#named(root))
  readonly #settle = sharing((root) => this.#merged(root))
  /** How many turns began in each worktree: one that began while the last was looked at makes the answer old. */
  readonly #turns = new Map<string, number>()

  constructor(stateDir: string, private readonly index: SessionIndex) {
    super(stateDir, tree => index.endWorktrees(tree))
  }

  override list(repoRoot: string): Promise<Worktree[]> {
    return this.#list(repoRoot)
  }

  async #named(repoRoot: string): Promise<Worktree[]> {
    const trees = await super.list(repoRoot)
    // The names are the answer; what is merged reaches the list of conversations when it is known.
    void this.settled(repoRoot)
    return Promise.all(trees.map(async tree => {
      if (tree.isMain) return tree
      // A mark that cannot be read says nothing about who was first.
      const first = (await worktreeMark(tree.path).catch(() => null))?.[0]
      // Outside the desk's own folder only a mark says that it was made here, and then moved.
      if (!tree.managed && !first) return tree
      const chat = this.index.worktreeChat(tree.path, first)
      return chat ? { ...tree, chat } : tree
    }))
  }

  override async create(...[repoRoot, options]: Parameters<Worktrees['create']>): Promise<Worktree> {
    const tree = await super.create(repoRoot, options)
    // A named start is recorded with the branch. One cut from where the main checkout stood, or from a commit, is recorded here.
    if (!options.fromDefault && (!options.base || /^[0-9a-f]{40,64}$/.test(options.base))) {
      const main = await repositoryRoot(repoRoot).catch(() => null)
      // Its full name: a tag of the same name changes the short one.
      const from = main && (await git(main, 'symbolic-ref', '--quiet', 'HEAD').catch(() => '')).replace(/^refs\/heads\//, '')
      if (from) this.index.setWorktreeWork(tree.path, { from })
    }
    return tree
  }

  override async mergeBack(...asked: Parameters<Worktrees['mergeBack']>): Promise<WorktreeMergeBack> {
    const [path] = asked
    try {
      return await super.mergeBack(...asked)
    } finally {
      // Bringing the branch up to date first moves it past the commit its last turn ended on, so this one is looked at again.
      const tree = this.index.worktreesAt(path).find(one => one.state === 'present')
      if (tree) await this.turnEnded(tree)
    }
  }

  turnStarted({ path }: Pick<SessionWorktreeRecord, 'path'>): void {
    this.#turns.set(path, (this.#turns.get(path) ?? 0) + 1)
    this.index.setWorktreeWork(path, { clean: null, done: false })
  }

  async turnEnded(tree: Pick<SessionWorktreeRecord, 'path' | 'branch' | 'root'>): Promise<void> {
    const seen = await this.#look(tree)
    if (!seen) return
    this.index.setWorktreeWork(tree.path, { from: seen.from, clean: seen.files === '' ? seen.head : null })
    await this.settled(tree.root)
  }

  /** Where a worktree stands: null when a turn began in it meanwhile. */
  async #look({ path, branch, root }: Pick<SessionWorktreeRecord, 'path' | 'branch' | 'root'>): Promise<{ head: string | null; files: string | null; from: string | null } | null> {
    const turn = this.#turns.get(path)
    const head = await git(path, 'rev-parse', '--verify', 'HEAD').catch(() => null)
    const files = head && await git(path, 'status', '--porcelain', '--untracked-files=normal').catch(() => null)
    const from = this.index.worktreeWork(path).from ?? (branch && await startBranchOf(root, branch).catch(() => null))
    return this.#turns.get(path) === turn ? { head, files, from } : null
  }

  /**
   * Worktrees from before any of this was kept have nothing on record, and
   * their conversations would stay in view for good. Each is looked at once,
   * one after another, so that nobody waits for it, and every project with work
   * not known to be done is asked once more: a merge can have come while the
   * desk was closed, or a quit before the question. What git cannot read is not
   * written down, and the next start looks again.
   */
  async lookAtOlder(stopped: () => boolean): Promise<void> {
    const open = this.index.worktreesNotDone()
    for (const root of new Set(open.map(tree => tree.root))) {
      for (const tree of open.filter(one => one.root === root && !one.seen)) {
        if (stopped()) return
        // A turn began in it since the start: its end is what looks.
        if (this.#turns.has(tree.path)) continue
        const seen = await this.#look(tree)
        if (stopped()) return
        if (seen && seen.files !== null) this.index.setWorktreeWork(tree.path, { from: seen.from, clean: seen.files === '' ? seen.head : null }, true)
      }
      if (stopped()) return
      await this.settled(root)
    }
  }

  /** Asks which of a repository's worktrees are merged, and keeps the answer. No answer leaves what was known. */
  settled(root: string): Promise<void> {
    return this.#settle(root).catch(() => {})
  }

  async #merged(root: string): Promise<void> {
    const trees = this.index.worktreesOf(root).map(tree => ({ ...tree, ...this.index.worktreeWork(tree.path) }))
    const targets = new Map<string, number>()
    // With no start on record either of these will do, and the one that has the commits is the start from then on.
    const usual = trees.some(({ branch, from, clean }) => branch && clean && !from) ? await usualBranches(root) : []
    for (const { branch, from, clean } of trees) if (branch && clean) for (const name of from ? [from] : usual) targets.set(name, (targets.get(name) ?? 0) + 1)
    // A repository with worktrees from more branches than this keeps the rest in view.
    const kept = await branchesKept(root, [...targets.keys()])
    const asked = [...targets].filter(([from]) => kept.has(from)).sort((a, b) => b[1] - a[1]).slice(0, TARGETS).map(([from]) => from)
    const merged = new Set((await Promise.all(asked.map(async from => {
      const refs = await git(root, 'for-each-ref', `--merged=refs/heads/${from}`, '--format=%(objectname) %(refname)', 'refs/heads/harnessdesk/').catch(() => '')
      return refs.split('\n').filter(Boolean).map(line => `${from} ${line}`)
    }))).flat())
    for (const { path, branch, from, clean } of trees) {
      // What a turn changed while git answered is not what it answered about.
      if (this.index.worktreeWork(path).clean !== clean) continue
      const start = (from ? [from] : usual).find(name => merged.has(`${name} ${clean} refs/heads/${branch}`))
      this.index.setWorktreeWork(path, start ? { from: start, done: true } : { done: false })
    }
  }
}
