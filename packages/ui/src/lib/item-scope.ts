import { createContext, useContext, useMemo } from 'react'
import { splitSessionKey, stepWasStopped, type AgentItem, type SessionKey, type Turn } from '@harnessdesk/protocol'

import { useOptionalStore, useSessionKey } from '../state/context'
import type { AppSnapshot } from '../state/snapshot'
import type { AppStore } from '../state/store'
import { itemWords, type ItemScope } from './item-words'
import { ReadOnlyTranscriptContext } from './read-only-transcript'
import { FindQueryContext, textMatches } from './transcript-find'

/** The short names of the files a turn's steps speak of (`StepNameScope`). */
export const StepPathLabels = createContext<ReadonlyMap<string, string> | null>(null)

/**
 * The steps of the turn being drawn that the person's Stop cut
 * (`Turn.interruptedItems` on a stopped turn). Such a step reads Stopped, the
 * turn's own word, never failed (#2370).
 */
export const StoppedSteps = createContext<ReadonlySet<string>>(new Set())
export const stoppedSteps = (turn: Turn): ReadonlySet<string> =>
  new Set<string>(turn.items.filter(item => stepWasStopped(item, turn)).map(item => item.id))

const NOTHING_SENT: readonly string[] = []
const NONE: ReadonlySet<string> = new Set()
const sets = new WeakMap<readonly string[], ReadonlySet<string>>()
/** What the Lead sent a chat, as the host recorded it. */
export const leadSent = (store: AppStore | null, chat: SessionKey | null | undefined): ReadonlySet<string> => {
  const sent = store && chat ? leadSentList(store, chat) : NOTHING_SENT
  if (sent.length === 0) return NONE
  const known = sets.get(sent)
  if (known) return known
  const made = new Set(sent)
  sets.set(sent, made)
  return made
}
export const leadSentList = (store: AppStore, chat: SessionKey): readonly string[] => {
  const { runtime, id } = splitSessionKey(chat)
  return store.lead?.state.chats.find(one => one.id === `${runtime}:${id}`)?.sent ?? NOTHING_SENT
}

/**
 * What stands around an item being drawn, as the functions of `item-words.ts`
 * take it. A part that redraws with the desk passes the snapshot it has; for
 * any other it is read when it is asked for, so that an answer need not be
 * drawn again with everything the desk does.
 */
export const useItemScope = (root: string | undefined, desk?: AppSnapshot): ItemScope => {
  const store = useOptionalStore()
  const chat = useSessionKey()
  const labels = useContext(StepPathLabels)
  const stopped = useContext(StoppedSteps)
  const readOnly = useContext(ReadOnlyTranscriptContext)
  return useMemo(() => ({
    get desk() { return desk ?? store!.getSnapshot() },
    get leadSent() { return leadSent(store, chat) },
    root, chat, labels, stopped, readOnly,
  }), [desk, store, chat, labels, stopped, readOnly, root])
}

/**
 * Whether what a fold holds has the words a find looks for; the fold then
 * opens. It reads what the count reads, so a fold that opens has a match in it
 * and one that has a match opens.
 */
export const useFindHolds = (words: () => readonly string[], of: readonly unknown[]): boolean => {
  const query = useContext(FindQueryContext)
  // `of` is what the words are made from.
  return useMemo(() => query !== '' && words().some(text => textMatches(text, query)), [query, ...of])
}

/** True for the fold that holds the current query in one of its items. */
export const useFindReveal = (items: readonly AgentItem[], scope: ItemScope): boolean =>
  useFindHolds(() => items.flatMap(item => itemWords(item, scope)), [items, scope.root, scope.labels, scope.stopped, scope.chat])
