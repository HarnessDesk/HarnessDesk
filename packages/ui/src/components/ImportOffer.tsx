import { useEffect, useSyncExternalStore } from 'react'

import type { ImportableConfig } from '@harnessdesk/protocol'

import { useRuntime, useSnapshot, useStore } from '../state/context'
import type { AppSnapshot } from '../state/store'
import type { NoticeMessage } from '../design'
import { useShell } from '../panels/views'
import { isSilenced, type NoticeIdentity } from '../lib/notice-policy'
import { hasWorkedHere } from '../lib/first-run'

/**
 * The first-run pointer to the Library.
 *
 * The runtime's detection is still the trigger — it knows how to spot the
 * other agents' configuration on this machine — but the *action* is no
 * longer its one-shot migration. That button applied everything it detected
 * with no preview, no per-item outcome and no way back, which is exactly the
 * write this app promises never to make. What it offered is what Settings ›
 * Library now does properly: every skill and server, which agents can load
 * each one, and imports that are previewed as diffs, applied per item, and
 * recorded with their backups. So the banner has become a signpost, and
 * following it answers it.
 *
 * *Once* means once, not once per agent. This used to keep a flag per
 * runtime, so "no thanks" had to be said again for every agent on the roster
 * and again for each one registered later — four agents, four refusals of
 * one question. It is a `once` notice now, which is the lifetime that
 * answers a question for good and puts the way back on the Notifications
 * page rather than in a `localStorage` key nobody can see.
 *
 * It waits until a runtime has been set up and used here (`hasWorkedHere`):
 * a pointer to more setup is not what a person who has not sent a first
 * message needs first.
 *
 * It waits for a second runtime too (`canShare`). What is found can belong to
 * an agent that is on this machine and not on the desk, and the import it
 * leads to goes from one added runtime to another (#2933).
 *
 * What it found goes under the title rather than inside it, and by *kind*,
 * never by the detector's own label — those labels carry full absolute paths
 * (four lines of `/private/tmp/...` in one live run), and a banner that
 * cannot be read in a glance is a banner that gets dismissed unread. The
 * Library shows the paths; the banner only has to say what sort of thing is
 * waiting there.
 */
const OFFER: NoticeIdentity = { key: 'import:offer', kind: 'import:offer', lifetime: 'once' }

// The kinds the Library actually knows how to import. Detection reports more
// (agent instructions, hooks, subagents, commands), but the banner routes to a
// page that can only carry these two — advertising the rest would land the
// person on "Nothing to import".
const IMPORTABLE = new Set(['SKILLS', 'MCP_SERVER_CONFIG'])

const KIND_NOUN: Readonly<Record<string, string>> = {
  SKILLS: 'skills',
  MCP_SERVER_CONFIG: 'MCP servers',
}

const kindNoun = (kind: string): string =>
  KIND_NOUN[kind] ?? kind.toLowerCase().replace(/_/g, ' ')

/**
 * One detection, shared by every mounted caller.
 *
 * `useImportOffer` is called from `SidebarNotices` and every `NoticeStripOutlet`
 * — a split can mount more than one strip outlet at once — and each used to
 * run its own `runtime/imports/detect` the moment it rendered. The scan reads
 * every other agent's configuration on disk, so several callers meant several
 * passes over the same files for one answer. This runs it once per
 * `(runtime, folder)` and every caller reads the same result back.
 */
interface ImportCache {
  readonly key: string
  readonly items: readonly ImportableConfig[] | null
}

let importCache: ImportCache | null = null
const importListeners = new Set<() => void>()

const notifyImportCache = (): void => {
  for (const listener of importListeners) listener()
}

const subscribeImportCache = (listener: () => void): (() => void) => {
  importListeners.add(listener)
  return () => importListeners.delete(listener)
}

const readImportCache = (): ImportCache | null => importCache

/** Starts a detection for this key, unless one is already running or done for it. */
const ensureImportDetection = (key: string, detect: () => Promise<readonly ImportableConfig[]>): void => {
  if (importCache?.key === key) return
  importCache = { key, items: null }
  notifyImportCache()
  void detect().then((found) => {
    // A later call may have moved the cache on to a different key (the
    // runtime changed, or the workspace did) before this one answers; an
    // answer that no longer matches the current question is dropped.
    if (importCache?.key === key) {
      importCache = { key, items: found }
      notifyImportCache()
    }
  })
}

/** "skills", "skills and MCP servers", "skills, MCP servers and more". */
const whatWasFound = (items: readonly ImportableConfig[]): string => {
  const nouns = [...new Set(items.map((item) => kindNoun(item.kind)))]
  if (nouns.length === 1) return nouns[0] ?? ''
  return `${nouns.slice(0, -1).join(', ')} and ${nouns[nouns.length - 1] ?? ''}`
}

/** Two runtimes to share between. Accounts of one runtime keep the same skills and servers, so the host's import counts them as one, by brand; so does this. */
const canShare = ({ runtimes }: Pick<AppSnapshot, 'runtimes'>): boolean =>
  new Set(runtimes.map(({ presentation }) => presentation.brand ?? presentation.name.toLowerCase().replace(/\s+/g, ''))).size > 1

/**
 * The offer to import what the other agents on this machine already have, as
 * a message for whichever surface the person keeps it on. Detection runs only
 * once the host has said the offer was not already answered, and stops if it
 * is answered while a detection is in flight.
 */
export const useImportOffer = (): { readonly message: NoticeMessage; readonly dismiss: () => void } | null => {
  const store = useStore()
  const shell = useShell()
  const snapshot = useSnapshot()
  const runtime = useRuntime()
  // Not before a runtime has been used here: a newcomer's first card asked them to import skills before they had sent
  // anything (#2333). It is not answered, only not yet asked.
  const answered = !snapshot.preferencesLoaded || isSilenced(snapshot.noticePolicy, OFFER) || !hasWorkedHere(snapshot) || !canShare(snapshot)
  const cacheKey = `${runtime.id}:${snapshot.workspace?.path ?? ''}`

  useEffect(() => {
    if (!runtime.capabilities.extensionStore || answered) return
    ensureImportDetection(cacheKey, () => store.detectImports())
  }, [store, runtime.capabilities.extensionStore, answered, cacheKey])

  const cache = useSyncExternalStore(subscribeImportCache, readImportCache)
  const items =
    cache?.key === cacheKey && cache.items !== null ? cache.items.filter((item) => IMPORTABLE.has(item.kind)) : []

  if (items.length === 0 || answered) return null

  const dismiss = (): void => {
    store.dismissStanding(OFFER)
  }
  return {
    message: {
      id: OFFER.key,
      title: 'Skills and servers to share',
      body: `Your other runtimes have ${whatWasFound(items)} this machine could use. Nothing is copied until you confirm it.`,
      action: {
        label: 'Review in Customize',
        onSelect: () => {
          // Following the signpost answers the question: the Library is where
          // imports live from here on, so the offer never returns.
          dismiss()
          shell.reviewImports()
        },
      },
    },
    dismiss,
  }
}
