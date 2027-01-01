import type { RuntimeId, SessionId } from '@harnessdesk/protocol'

import { readGit } from './git-read.js'
import type { SessionIndex } from './session-index.js'

/** Where a review's starting commit came from; the window words nothing differently for each. */
export type ReviewBaseSource = 'recorded' | 'agent' | 'merge-base' | 'none'

const git = async (cwd: string, args: readonly string[]): Promise<string> =>
  (await readGit(cwd, args, { timeout: 20_000, maxBuffer: 1024 * 1024 })).stdout.trim()

const head = (cwd: string): Promise<string | null> =>
  git(cwd, ['rev-parse', '--verify', '-q', 'HEAD^{commit}']).then(sha => sha || null, () => null)

const HEX_SHA = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i

/** A commit id, and nothing git could read as an option or a revision expression. */
export const isCommitId = (value: string | null | undefined): value is string => !!value && HEX_SHA.test(value)

const exists = (cwd: string, sha: string): Promise<boolean> =>
  isCommitId(sha) ? git(cwd, ['cat-file', '-e', `${sha}^{commit}`]).then(() => true, () => false) : Promise.resolve(false)

/** The longest a send waits for the starting commit to be read. */
export const REMEMBER_WAIT_MS = 2000

/** What of a conversation the gate below reads; a `SessionRecord` has all of it. */
export interface StartGateRecord {
  readonly transcriptIncomplete?: boolean
  readonly session: {
    readonly turns: readonly unknown[]
    readonly itemsLoaded: boolean
    readonly historyPending?: boolean
    readonly partialHistory?: boolean
    readonly deskCopy?: boolean
    readonly continueFromCopy?: boolean
  }
}

/**
 * Whether the host knows this conversation has no earlier turn.
 *
 * `turns` empty is not that: a conversation reopened after a restart holds
 * `turns: []` until its history loads, and HEAD today is not where it began.
 * Only a transcript that is loaded, whole and empty is proof.
 */
export const startsFresh = (record: StartGateRecord): boolean =>
  record.session.turns.length === 0 && record.session.itemsLoaded && !record.transcriptIncomplete &&
  !record.session.historyPending && !record.session.partialHistory && !record.session.deskCopy && !record.session.continueFromCopy

/**
 * The commit a conversation started on.
 *
 * Only some agents say one (Codex reports the commit its thread began at); the
 * rest leave `session.git` empty, and an agent that commits during its turn
 * moves HEAD under any value read afterwards. So the host reads HEAD itself
 * the moment the conversation's first message goes out and keeps it, and an
 * older conversation with none falls back to where its worktree branched from
 * the checkout it was cut from.
 *
 * It says what the conversation did, merged by now or not. What a merge would
 * bring is another question, with an answer of its own (`Worktrees.mergeBase`).
 */
export class ReviewBase {
  constructor(private readonly index: SessionIndex) {}

  /**
   * Called before a message is sent. Only a conversation known to have no
   * earlier turn records one: HEAD later is not its start. It never holds a
   * send for more than `waitMs`; a read that is still pending then is thrown
   * away, because by then the agent may already have moved HEAD.
   */
  async remember(runtime: RuntimeId, id: SessionId, cwd: string, record: StartGateRecord, waitMs = REMEMBER_WAIT_MS): Promise<void> {
    // Also the first turn in a folder opened again: what came before began in another.
    if ((!startsFresh(record) && this.index.folderSince(runtime, id) === undefined) || this.index.startCommit(runtime, id)) return
    let timer: ReturnType<typeof setTimeout> | undefined
    // The race decides: a read that loses it is never recorded, however it ends.
    const timeout = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), waitMs); timer.unref() })
    try {
      const sha = await Promise.race([head(cwd), timeout])
      if (isCommitId(sha)) this.index.rememberStartCommit(runtime, id, sha)
    } finally { clearTimeout(timer) }
  }

  async read(runtime: RuntimeId, id: SessionId, cwd: string, agentSha?: string): Promise<{ sha: string | null; source: ReviewBaseSource }> {
    const recorded = this.index.startCommit(runtime, id)
    if (isCommitId(recorded) && await exists(cwd, recorded)) return { sha: recorded, source: 'recorded' }
    // The agent's own start is of the folder before, even where this one has that commit.
    if (this.index.folderSince(runtime, id) !== undefined) return { sha: null, source: 'none' }
    if (isCommitId(agentSha) && await exists(cwd, agentSha)) return { sha: agentSha, source: 'agent' }
    const root = this.index.worktree(runtime, id)?.root
    if (root) {
      const [mine, theirs] = await Promise.all([head(cwd), head(root)])
      const base = mine && theirs ? await git(cwd, ['merge-base', mine, theirs]).catch(() => '') : ''
      if (base) return { sha: base, source: 'merge-base' }
    }
    return { sha: null, source: 'none' }
  }
}
