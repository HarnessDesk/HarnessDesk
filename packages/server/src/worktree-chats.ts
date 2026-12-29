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

/**
 * Which of these branches a repository still has. Read from the files git keeps them in, so that it starts no git; where
 * they are kept some other way every one counts, and asking git about one that is gone only finds nothing merged.
 */
const branchesKept = async (root: string, names: readonly string[]): Promise<ReadonlySet<string>> => {
  const link = /^gitdir: (.+)/.exec(await readFile(join(root, '.git'), 'utf8').catch(() => ''))?.[1]
  const dir = link ? resolve(root, link) : join(root, '.git')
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
 * branch it was made from has its commits. Where no base was named, that is the
 * branch the project has checked out, or its default one. Anything else is not known to be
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
      const from = main && await git(main, 'symbolic-ref', '--quiet', '--short', 'HEAD').catch(() => '')
      if (from) this.index.setWorktreeWork(tree.path, { from })
    }
    return tree
  }

  override async mergeBack(path: string, base?: string): Promise<WorktreeMergeBack> {
    try {
      return await super.mergeBack(path, base)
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
    const from = this.index.worktreeWork(path).from ?? (branch && head ? await startBranchOf(root, branch).catch(() => null) ?? await this.#likelyStart(root, branch, head) : null)
    return this.#turns.get(path) === turn ? { head, files, from } : null
  }

  /**
   * Where a worktree with no recorded start came from: nobody named a base, so
   * it was cut from the branch the project had checked out. That can be another
   * one by now, so the default branch is taken where only it has the commits.
   */
  async #likelyStart(root: string, branch: string, head: string): Promise<string | null> {
    const [open, usual] = await Promise.all(['HEAD', 'refs/remotes/origin/HEAD'].map(ref => git(root, 'symbolic-ref', '--quiet', '--short', ref).catch(() => '')))
    const names = [...new Set([open!, usual!.replace(/^origin\//, '')])].filter(name => name && name !== branch)
    for (const name of names) if (await git(root, 'merge-base', '--is-ancestor', head, `refs/heads/${name}`).then(() => true, () => false)) return name
    return names[0] ?? null
  }

  /**
   * Worktrees from before any of this was kept have nothing on record, and
   * their conversations would stay in view for good. Each is looked at once,
   * one after another, so that nobody waits for it. What git cannot tell is not
   * written down: that conversation stays, and the next start asks again.
   */
  async lookAtOlder(stopped: () => boolean): Promise<void> {
    const unseen = this.index.worktreesUnseen()
    for (const root of new Set(unseen.map(tree => tree.root))) {
      for (const tree of unseen.filter(one => one.root === root)) {
        if (stopped()) return
        // A turn began in it since the start: its end is what looks.
        if (this.#turns.has(tree.path)) continue
        const seen = await this.#look(tree)
        if (stopped()) return
        if (seen && seen.files !== null) this.index.setWorktreeWork(tree.path, { from: seen.from, clean: seen.files === '' ? seen.head : null })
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
    for (const { branch, from, clean } of trees) if (branch && from && clean) targets.set(from, (targets.get(from) ?? 0) + 1)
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
      this.index.setWorktreeWork(path, { done: clean !== null && merged.has(`${from} ${clean} refs/heads/${branch}`) })
    }
  }
}
