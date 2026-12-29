import { useCallback, useEffect, useRef, useState } from 'react'
import type { ApprovalId, SessionKey } from '@harnessdesk/protocol'

import { conversationFolder } from '../lib/request-reach'
import { useStore } from './context'
import type { AppSnapshot } from './snapshot'

interface Ask {
  readonly key: SessionKey
  readonly approval: { readonly id: ApprovalId }
}

/**
 * Every checkout of the repository each request's conversation is in, asked of the host for that conversation's own
 * folder, once for each request so a worktree made since the last one counts. Null until the host answers, and when
 * it cannot: the project is then not known, and a card marks no path.
 */
export const useProjectCheckouts = (
  snapshot: Pick<AppSnapshot, 'sessions' | 'history' | 'historyIdentity' | 'workspaces' | 'home'>,
  asks: readonly Ask[],
): ((ask: Ask) => readonly string[] | null) => {
  const store = useStore()
  const [listed, setListed] = useState<ReadonlyMap<string, readonly string[] | null>>(new Map())
  const asked = useRef(new Set<string>())
  const { sessions, history, historyIdentity, workspaces, home } = snapshot
  const nameOf = useCallback((ask: Ask) => {
    const folder = conversationFolder({ sessions, history, historyIdentity, workspaces, home }, ask.key)
    return folder === null ? null : { folder, name: JSON.stringify([ask.key, ask.approval.id, folder]) }
  }, [sessions, history, historyIdentity, workspaces, home])

  useEffect(() => {
    for (const ask of asks) {
      const one = nameOf(ask)
      if (!one || asked.current.has(one.name)) continue
      asked.current.add(one.name)
      void Promise.resolve()
        .then(() => store.checkoutsOf(one.folder))
        .catch(() => null)
        .then(folders => setListed(before => new Map(before).set(one.name, folders ?? null)))
    }
  })

  return useCallback((ask: Ask) => {
    const one = nameOf(ask)
    return (one && listed.get(one.name)) ?? null
  }, [nameOf, listed])
}
