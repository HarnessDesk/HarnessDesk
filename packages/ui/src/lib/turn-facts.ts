import { useMemo, useRef } from 'react'
import type { Session } from '@harnessdesk/protocol'

import { useSessionKey, useStore } from '../state/context'
import type { AppSnapshot } from '../state/snapshot'
import { leadSent } from './item-scope'
import { folderRefusal } from './session-folders'
import type { TurnFacts } from './turn-words'

/**
 * What a chat's turns say depends on, for a find and for a screen reader.
 *
 * It is a new object only when something in it changes what every turn says: a
 * folder, or that it is gone, a plugin's sentences, which notes are shown. The rest is read as it
 * stands when a turn is read, or each word of an answer would have a whole
 * chat counted again.
 */
export const useTurnFacts = (desk: AppSnapshot, session: Session | null, canChooseModel: boolean): TurnFacts | null => {
  const store = useStore()
  const chat = useSessionKey()
  const live = useRef(session)
  live.current = session
  const { home, runtimes, contributions, noticePolicy, diffPrefs, closedTurnFiles, signedInSince } = desk
  const open = session !== null, cwd = session?.cwd
  const gone = folderRefusal(desk, session) !== null
  return useMemo(() => open ? {
    get desk() { return store.getSnapshot() },
    get session() { return live.current! },
    get leadSent() { return leadSent(store, chat) },
    chat, canChooseModel,
  } : null, [store, chat, open, cwd, gone, canChooseModel, home, runtimes, contributions, noticePolicy, diffPrefs, closedTurnFiles, signedInSince])
}
