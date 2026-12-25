import { useEffect, useState } from 'react'
import type { FindingPage } from '@harnessdesk/protocol'
import { useSnapshotSelector, useStore } from './context'

/** The findings one run still leaves open, as the host counts them for that run's own steps. */
export interface FindingsLeft {
  /** The last list read for this run. It stays while a newer one is read, and when that read fails. */
  readonly page: FindingPage | null
  readonly read: 'reading' | 'failed' | 'done'
  readonly again: () => void
}

/**
 * What a run leaves open, for the surfaces that ask a person to decide on it. Read apart from the Findings pane's own
 * list, which may be holding another filter and does not know the run's rule. Read again whenever the ledger, an
 * accepted attempt or the run's admitted findings move; an answer to an older question is dropped. Null without a run.
 */
export const useFindingsLeft = (goal: string, run: string | null): FindingsLeft | null => {
  const store = useStore()
  const revision = useSnapshotSelector(snapshot => snapshot.findingRevisions.get(goal) ?? 0)
  const admitted = useSnapshotSelector(snapshot => run === null ? '' : JSON.stringify(snapshot.flowExecutions.get(run)?.findings?.series ?? []))
  const status = useSnapshotSelector(snapshot => snapshot.status)
  const [asked, setAsked] = useState(0)
  const [kept, setKept] = useState<{ readonly of: string; readonly page: FindingPage | null; readonly read: FindingsLeft['read'] } | null>(null)
  const of = run === null ? null : JSON.stringify([goal, run])
  useEffect(() => {
    if (of === null || run === null) return
    let live = true
    setKept(was => ({ of, page: was?.of === of ? was.page : null, read: 'reading' }))
    void store.transport.request('finding/list', { goal, run, filter: 'open' }).then(
      page => { if (live) setKept({ of, page, read: 'done' }) },
      () => { if (live) setKept(was => ({ of, page: was?.of === of ? was.page : null, read: 'failed' })) },
    )
    return () => { live = false }
  }, [store, goal, run, of, revision, admitted, status, asked])
  if (of === null) return null
  const mine = kept?.of === of ? kept : null
  return { page: mine?.page ?? null, read: mine?.read ?? 'reading', again: () => setAsked(was => was + 1) }
}
