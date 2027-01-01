import { useEffect, useRef, useState } from 'react'

import { splitSessionKey, type HostResult, type SessionKey } from '@harnessdesk/protocol'

import { splitByFile, type FileDiff } from '../editor'
import { useStore } from '../state/context'

/**
 * What a review of a conversation can be narrowed to: its commits
 * (`session/reviewParts`), and what is new since the person's last message
 * (`session/reviewSince`).
 *
 * The first reads no file and is there at once. For the second the host
 * compares the files with those it noted when that message went out, which costs
 * what a status costs, so it is asked when the page opens, when a turn starts or
 * ends, and when the tree the page reads anyway is another one: never on a
 * quiet poll.
 */
export type ReviewParts = HostResult<'session/reviewParts'>
export type SinceRead = HostResult<'session/reviewSince'>
export type CommitStanding = HostResult<'session/reviewCommit'>['standing']

/** What a host that cannot say answers with: the page then shows everything, as it always did. */
const partsOf = (answer: Partial<ReviewParts> | null): ReviewParts => ({
  head: typeof answer?.head === 'string' ? answer.head : null,
  started: answer?.started !== false,
  marked: answer?.marked === true,
  commits: Array.isArray(answer?.commits) ? answer.commits : [],
  rewritten: answer?.rewritten === true,
  shared: answer?.shared === true,
})
const sinceOf = (answer: Partial<SinceRead> | null): SinceRead => ({
  message: typeof answer?.message === 'number' ? answer.message : null,
  since: answer?.since?.state === 'mixed' || (answer?.since?.state === 'new' && typeof answer.since.diff === 'string') ? answer.since : null,
  merged: Array.isArray(answer?.merged) ? answer.merged : [],
  answers: Array.isArray(answer?.answers) ? answer.answers : [],
})

interface Found { readonly scope: string; readonly turn: string; readonly parts?: ReviewParts; readonly since?: SinceRead; /** The turn `since` is of. */ readonly sinceOf?: string }

/**
 * `turn` names the conversation's latest turn and whether it runs; `tree` is
 * the state of the folder as the page read it, null until it has. `pending` is
 * true until what is new is known for this very turn: what is shown until then
 * is of the one before. Each question names the message seen last, and the
 * answers between are collected: one that is passed over loses nothing.
 */
export const useReviewParts = (key: SessionKey | null, root: string | null, turn: string, tree: string | null, enabled: boolean): { readonly parts: ReviewParts | undefined; readonly since: SinceRead | undefined; readonly pending: boolean } => {
  const store = useStore()
  const scope = key && root ? JSON.stringify([key, root]) : null
  const [found, setFound] = useState<Found | null>(null)
  const seen = useRef<{ readonly scope: string; readonly message: number } | null>(null)
  const asked = useRef<{ scope: string; turn: string; tree: string | null; at: number } | null>(null)
  useEffect(() => {
    if (!enabled || !scope || !key) return
    const last = asked.current
    if (last?.scope === scope && last.turn === turn) {
      if (tree === null || tree === last.tree) return
      // The first read was out while the tree was still being read: this is the tree it saw.
      if (last.tree === null) { last.tree = tree; return }
    }
    const mine = { scope, turn, tree, at: (last?.at ?? 0) + 1 }
    asked.current = mine
    const { runtime, id: sessionId } = splitSessionKey(key)
    // Only the latest question's answer counts, whichever comes back first.
    const answer = (more: Partial<Found>): void => { if (asked.current?.at === mine.at) setFound(was => {
      const before = was?.scope === scope ? was : null
      return { ...before, scope, turn, ...more, ...(more.since ? { since: { ...more.since, answers: [...before?.since?.answers ?? [], ...more.since.answers] } } : {}) }
    }) }
    store.transport.request('session/reviewParts', { runtime, sessionId }).then(said => answer({ parts: partsOf(said) }), () => answer({ parts: partsOf(null) }))
    const after = seen.current?.scope === scope ? seen.current.message : undefined
    store.transport.request('session/reviewSince', { runtime, sessionId, ...(after === undefined ? {} : { after }) }).then(said => {
      const since = sinceOf(said)
      if (asked.current?.at === mine.at && since.message !== null) seen.current = { scope, message: since.message }
      answer({ since, sinceOf: turn })
    }, () => answer({ since: sinceOf(null), sinceOf: turn }))
  }, [enabled, key, scope, store, tree, turn])
  const here = found?.scope === scope ? found : null
  return { parts: here?.parts, since: here?.since, pending: scope !== null && here?.sinceOf !== turn }
}

/** What is known of a commit against the conversation; undefined while it is asked, or with no conversation to ask about. */
export const useCommitStanding = (key: SessionKey | null, sha: string | null, turn: string): CommitStanding | undefined => {
  const store = useStore()
  const [found, setFound] = useState<{ readonly of: string; readonly standing: CommitStanding } | null>(null)
  const of = key && sha ? JSON.stringify([key, sha]) : null
  useEffect(() => {
    if (!of || !key || !sha) return
    let live = true
    const { runtime, id: sessionId } = splitSessionKey(key)
    const answer = (standing: CommitStanding): void => { if (live) setFound({ of, standing }) }
    store.transport.request('session/reviewCommit', { runtime, sessionId, sha }).then(said => answer(said?.standing ?? null), () => answer(null))
    return () => { live = false }
  }, [of, key, sha, turn, store])
  return of && found?.of === of ? found.standing : undefined
}

export interface CommitRead { readonly subject: string; readonly files: readonly FileDiff[]; readonly failed?: true }

/** One commit's subject and patch. A commit never changes, so it is read once. */
export const useCommitPatch = (root: string | null, sha: string | null): CommitRead | undefined => {
  const store = useStore()
  const [found, setFound] = useState<{ readonly of: string; readonly read: CommitRead } | null>(null)
  const of = root && sha ? JSON.stringify([root, sha]) : null
  useEffect(() => {
    if (!of || !root || !sha) return
    let live = true
    store.transport.request('git/commitPatches', { root, shas: [sha], merges: true }).then(({ commits }) => {
      const one = commits[0]
      if (live) setFound({ of, read: one ? { subject: one.subject, files: splitByFile(one.diff).filter(file => file.path) } : { subject: '', files: [], failed: true } })
    }).catch(() => { if (live) setFound({ of, read: { subject: '', files: [], failed: true } }) })
    return () => { live = false }
  }, [of, root, sha, store])
  return of && found?.of === of ? found.read : undefined
}
