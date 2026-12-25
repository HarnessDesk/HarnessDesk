import { useEffect, useSyncExternalStore } from 'react'

import type { Library, LibraryKind } from '@harnessdesk/protocol'

import { useRuntime, useSnapshot, useStore } from '../state/context'
import type { AppSnapshot } from '../state/store'
import type { NoticeMessage } from '../design'
import { useShell } from '../panels/views'
import { isSilenced, type NoticeIdentity } from '../lib/notice-policy'
import { hasWorkedHere } from '../lib/first-run'
import { importable } from '../lib/library-import'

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
 * It waits for a second runtime too, and for something one added runtime
 * could take from another. What is detected can belong to an agent that is on
 * this machine and not on the desk, and the detection does not say whose it
 * is, so the desk's own reading of its runtimes decides (#2933).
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

const KIND_NOUN: Readonly<Record<LibraryKind, string>> = { skill: 'skills', mcp: 'MCP servers' }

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
  readonly kinds: readonly LibraryKind[] | null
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

/** Starts a detection for this key, unless one is already running or done for it. One that could not read (null) is not an answer, and is asked again. */
const ensureImportDetection = (key: string, detect: () => Promise<readonly LibraryKind[] | null>): void => {
  if (importCache?.key === key) return
  importCache = { key, kinds: null }
  notifyImportCache()
  void detect().then((found) => {
    // A later call may have moved the cache on to a different key (the
    // runtime changed, or the workspace did) before this one answers; an
    // answer that no longer matches the current question is dropped.
    if (importCache?.key === key) {
      importCache = found && { key, kinds: found }
      notifyImportCache()
    }
  })
}

/** What one added runtime loads and another could be given, in the order the card names it. */
const shareable = (library: Library): readonly LibraryKind[] =>
  (['skill', 'mcp'] as const).filter((kind) => library.runtimes.some((source) =>
    library.runtimes.some((target) => importable(library, source, target).some((entry) => entry.kind === kind))))

/** How many runtimes are added, by brand: accounts of one keep the same skills and servers, so the host's reading counts them as one, and so does this. */
const brandCount = ({ runtimes }: Pick<AppSnapshot, 'runtimes'>): number =>
  new Set(runtimes.map(({ presentation }) => presentation.brand ?? presentation.name.toLowerCase().replace(/\s+/g, ''))).size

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
  const answered = !snapshot.preferencesLoaded || isSilenced(snapshot.noticePolicy, OFFER) || !hasWorkedHere(snapshot) || brandCount(snapshot) < 2
  const cwd = snapshot.workspace?.path
  const cacheKey = `${runtime.id}:${snapshot.runtimes.map((one) => one.id).sort().join()}:${cwd ?? ''}`
  const open = snapshot.status === 'open'

  useEffect(() => {
    if (!runtime.capabilities.extensionStore || answered || !open) return
    ensureImportDetection(cacheKey, async () => {
      if (!(await store.detectImports()).some((item) => IMPORTABLE.has(item.kind))) return []
      return store.transport.request('library/read', cwd ? { cwd } : {}).then(shareable, () => null)
    })
  }, [store, runtime.capabilities.extensionStore, answered, open, cacheKey, cwd])

  const cache = useSyncExternalStore(subscribeImportCache, readImportCache)
  const kinds = cache?.key === cacheKey ? cache.kinds ?? [] : []

  if (kinds.length === 0 || answered) return null

  const dismiss = (): void => {
    store.dismissStanding(OFFER)
  }
  return {
    message: {
      id: OFFER.key,
      title: 'Skills and servers to share',
      body: `Your other runtimes have ${kinds.map((kind) => KIND_NOUN[kind]).join(' and ')} this machine could use. Nothing is copied until you confirm it.`,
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
