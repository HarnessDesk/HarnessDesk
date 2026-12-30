import { useCallback, useEffect, useRef, useState } from 'react'
import type { Approval, SessionKey } from '@harnessdesk/protocol'

import { conversationFolder } from '../lib/request-reach'
import { useStore } from './context'
import type { AppSnapshot } from './snapshot'

interface Ask {
  readonly key: SessionKey
  readonly approval: Approval
}

/**
 * Every checkout of the repository each request's conversation is in, as the host answers that request's own question.
 * Nothing is remembered between requests, so a checkout made since the last one is never missed. Null until the answer,
 * and when the question fails: the project is then not known, and a card marks no path.
 */
export const useProjectCheckouts = (
  snapshot: Pick<AppSnapshot, 'sessions' | 'history' | 'historyIdentity' | 'workspaces' | 'home'>,
  asks: readonly Ask[],
): ((ask: Ask) => readonly string[] | null) => {
  const store = useStore()
  const [answers, setAnswers] = useState<ReadonlyMap<Approval, readonly string[] | null>>(new Map())
  const asked = useRef(new WeakSet<Approval>())

  useEffect(() => {
    for (const { key, approval } of asks) {
      const folder = conversationFolder(snapshot, key)
      if (folder === null || asked.current.has(approval)) continue
      asked.current.add(approval)
      void Promise.resolve()
        .then(() => store.checkoutsOf(folder))
        .catch(() => null)
        .then(listed => setAnswers(before => new Map(before).set(approval, listed ?? null)))
    }
  })

  return useCallback((ask: Ask) => answers.get(ask.approval) ?? null, [answers])
}
