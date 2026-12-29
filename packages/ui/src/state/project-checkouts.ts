import { useEffect, useRef } from 'react'
import type { ApprovalId, SessionKey } from '@harnessdesk/protocol'

import { conversationFolder } from '../lib/request-reach'
import { useStore } from './context'
import type { AppSnapshot } from './snapshot'

interface Ask {
  readonly key: SessionKey
  readonly approval: { readonly id: ApprovalId }
}

/**
 * Every checkout of the repository each request's conversation is in. The host is asked once for each request, so a
 * worktree made since the last one counts, and the last answer for the folder stands meanwhile. Null until there has
 * been one: the project is then not known, and a card marks no path.
 */
export const useProjectCheckouts = (
  snapshot: Pick<AppSnapshot, 'sessions' | 'history' | 'historyIdentity' | 'workspaces' | 'home' | 'projectCheckouts'>,
  asks: readonly Ask[],
): ((ask: Ask) => readonly string[] | null) => {
  const store = useStore()
  const asked = useRef(new Set<string>())

  useEffect(() => {
    for (const ask of asks) {
      const folder = conversationFolder(snapshot, ask.key)
      const name = JSON.stringify([ask.key, ask.approval.id, folder])
      if (folder === null || asked.current.has(name)) continue
      asked.current.add(name)
      void Promise.resolve().then(() => store.checkoutsOf(folder)).catch(() => {})
    }
  })

  return ask => {
    const folder = conversationFolder(snapshot, ask.key)
    return (folder === null ? undefined : snapshot.projectCheckouts.get(folder)) ?? null
  }
}
