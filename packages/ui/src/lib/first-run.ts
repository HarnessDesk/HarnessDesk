import { useCallback, useEffect, useRef, useState } from 'react'
import { type AcpRegistryAgentInfo, type AgentTemplateInfo, type RuntimeId, type RuntimeInfo } from '@harnessdesk/protocol'
import { draftIdOf, type AppSnapshot } from '../state/snapshot'
import type { AppStore } from '../state/store'
import { newestRead } from './newest-read'
import { isBlocking, readinessOfRuntime } from './readiness'
import { onWindowReturn } from './window-return'

/** One offer on the strip: where it came from decides how it is added. */
export interface InstalledOffer {
  readonly key: string
  readonly name: string
  readonly brand?: string
  readonly alias?: string
  readonly source: 'template' | 'registry'
}

interface Scan {
  templates?: Promise<readonly AgentTemplateInfo[] | null>
  registry?: Promise<readonly AcpRegistryAgentInfo[] | null>
  readonly added: Set<string>
  /** The reading made on a return to the window, shared by every list that asks for it. */
  again?: Promise<void>
}

/** The answer, or null when the host errs or misses the deadline. */
const within = <T,>(ask: () => Promise<T>): Promise<T | null> =>
  new Promise<T | null>(resolve => {
    const deadline = setTimeout(() => resolve(null), 8_000)
    void Promise.resolve().then(ask).then(
      value => { clearTimeout(deadline); resolve(value ?? null) },
      () => { clearTimeout(deadline); resolve(null) },
    )
  })

/**
 * One background scan per window store until an agent is removed, shared
 * across StrictMode and pane remounts. Only a real answer is kept: a timeout or an unreadable registry
 * leaves the slot empty, so the next draft asks again instead of staying
 * blind until the window reloads.
 */
const scans = new WeakMap<AppStore, Scan>()

/** A removal invalidates both the catalogue's registered flags and earlier Add results. */
export const invalidateInstalledAgents = (store: AppStore): void => { scans.delete(store) }

const scan = (store: AppStore) => {
  let entry = scans.get(store)
  if (!entry) {
    entry = { added: new Set() }
    scans.set(store, entry)
  }
  const held = entry
  if (!held.templates) {
    const asked = within(() => store.agentCatalog())
    held.templates = asked
    void asked.then(answer => { if (answer === null && held.templates === asked) held.templates = undefined })
  }
  if (!held.registry) {
    // The host judges what is on this machine; the renderer only reads the
    // answer, so a registry agent on PATH arrives as `installed`.
    const asked = within(async () => {
      const catalog = await store.acpRegistry()
      return catalog.unavailable ? null : catalog.agents
    })
    held.registry = asked
    void asked.then(answer => { if (answer === null && held.registry === asked) held.registry = undefined })
  }
  return { templates: held.templates, registry: held.registry, added: held.added }
}

/** Reads this Mac again: the PATH first, then both lists. The lists on screen stand until the new ones are in. */
const rescan = (store: AppStore): Promise<ReturnType<typeof scan>> => {
  scan(store)
  const held = scans.get(store)!
  held.again ??= store.lookAgain().then(() => {
    held.templates = undefined
    held.registry = undefined
  }).finally(() => { held.again = undefined })
  return held.again.then(() => scan(store))
}

/**
 * What Add beside an agent found on this Mac does, for its hover. A bare
 * "Add" next to an installed agent read as installing it, not as choosing it
 * (blind test round 26). The button keeps its one word; the hover says that
 * the agent joins HarnessDesk, that it is already installed, and whose
 * sign-in it uses.
 */
export const addInstalledTitle = (name: string): string =>
  `Add ${name} to HarnessDesk. It is already installed on this Mac, so nothing is installed; it uses its own sign-in.`

/** The same hover for a runtime HarnessDesk carries a copy of: its program is not on this Mac, and does not have to be. */
export const addIncludedTitle = (name: string): string =>
  `Add ${name} to HarnessDesk. HarnessDesk comes with a copy of it, so there is nothing to install; it uses its own sign-in.`

/**
 * Uses exactly the Add a runtime page's detection and registration: a
 * template agent the host finds on this Mac, and a public-registry agent the
 * host reports as already installed. The two answers arrive independently, so
 * a slow registry never holds back the template agents.
 *
 * `offers` are on this Mac. `included` are not, and can be added all the same:
 * the host says this build carries a copy of the program for this computer.
 * That is asked for by name, since a template can also be available without its
 * program and without a copy, and then there is something to install. They are
 * kept apart because every list of `offers` calls them installed on this Mac. A
 * registry agent the host would have to download is neither.
 *
 * `readAgain` refreshes the catalogue on return to the window, when the person
 * may have installed a runtime. Other surfaces share the cached reading.
 */
export const useInstalledAgents = (store: AppStore, runtimes: readonly RuntimeInfo[], { readAgain = false } = {}) => {
  const [templates, setTemplates] = useState<readonly AgentTemplateInfo[]>([])
  const [registry, setRegistry] = useState<readonly AcpRegistryAgentInfo[]>([])
  const [reads] = useState(() => ({ templates: newestRead(), registry: newestRead() }))
  const [busy, setBusy] = useState<string | null>(null)
  /** The runtime just picked by Add or Use, while the desk asks it whether it can run. */
  const [checking, setChecking] = useState<RuntimeId | null>(null)
  const pending = useRef(false)
  const mounted = useRef(false)
  // Rescan when the roster changes, not whenever a new array carries the same agents.
  const runtimeIds = runtimes.map(runtime => runtime.id).join('\n')
  // A reading that failed says nothing about this Mac, so what is on screen stays.
  const show = useCallback((entry: ReturnType<typeof scan>, current: () => boolean): void => {
    const templatesRead = reads.templates.begin(), registryRead = reads.registry.begin()
    void entry.templates.then(loaded => {
      if (current() && Array.isArray(loaded) && loaded.length > 0) templatesRead.show(() => setTemplates(loaded.filter(template => !entry.added.has(template.key))))
    })
    void entry.registry.then(loaded => {
      if (current() && Array.isArray(loaded)) registryRead.show(() => setRegistry(loaded.filter(agent => !entry.added.has(agent.id))))
    })
  }, [reads])
  useEffect(() => {
    mounted.current = true
    let cancelled = false
    const entry = scan(store)
    show(entry, () => !cancelled)
    return () => { cancelled = true; mounted.current = false }
  }, [show, store, runtimeIds])
  useEffect(() => {
    if (!readAgain) return
    let cancelled = false
    const off = onWindowReturn(() => {
      void rescan(store).then(entry => {
        if (!cancelled) show(entry, () => !cancelled)
      })
    })
    return () => { cancelled = true; off() }
  }, [show, store, readAgain])

  const addable = templates.filter(template => template.available && !template.registered
    && !runtimes.some(runtime => runtime.id === template.key || template.catalogAliases?.includes(runtime.id)))
  const fromTemplates = addable.filter(template => template.requires?.found)
  const offerOf = (template: AgentTemplateInfo): InstalledOffer => ({
    key: template.key, name: template.name, ...(template.alias ? { alias: template.alias } : {}), ...(template.brand ? { brand: template.brand } : {}), source: 'template',
  })
  const included: readonly InstalledOffer[] = addable.filter(template => template.requires?.found === false && template.requires.carried).map(offerOf)
  const aliases = new Set(templates.flatMap(template => template.catalogAliases ?? []))
  const offers: readonly InstalledOffer[] = [
    ...fromTemplates.map(offerOf),
    ...registry
      .filter(agent => agent.installed && !agent.registered && !aliases.has(agent.id)
        && !runtimes.some(runtime => runtime.id === agent.id || agent.catalogAliases?.includes(runtime.id))
        && !fromTemplates.some(template => template.key === agent.id))
      .map(agent => ({ key: agent.id, name: agent.name, ...(agent.alias ? { alias: agent.alias } : {}), ...(agent.brand ? { brand: agent.brand } : {}), source: 'registry' as const })),
  ]

  /**
   * Asks the runtime just picked now, not on the first send, and names it in
   * `checking` until it answers: a row that said "Not checked yet" for as long
   * as nobody sent anything read as an agent that was stuck.
   */
  const check = (id: RuntimeId): void => {
    if (mounted.current) setChecking(id)
    void store.checkRuntime(id).finally(() => {
      if (mounted.current) setChecking(current => current === id ? null : current)
    })
  }

  /** Adds the offer and answers the runtime it became, or null when nothing was added. */
  const add = async (key: string, { selectForDraft = false }: { selectForDraft?: boolean | 'welcome' } = {}): Promise<RuntimeId | null> => {
    if (pending.current) return null
    const subject = selectForDraft ? store.workSubject() : null
    const draft = subject ? draftIdOf(store.getSnapshot()) : null
    const stillHere = (): boolean => draft !== null && mounted.current &&
      store.workSubject() === subject && draftIdOf(store.getSnapshot()) === draft
    pending.current = true
    setBusy(key)
    try {
      const offer = [...offers, ...included].find(offer => offer.key === key)
      const added = await store.addAgent(offer?.source === 'registry' ? { registry: { id: key } } : { template: key })
      if (added) {
        // The draft's runtime cannot run (out of its window, signed out, broken), or the desk had none at all:
        // the one just added is why the person pressed Add, so new drafts run on it (#2333). Not saved, like any
        // pick the desk makes for them.
        const snapshot = store.getSnapshot()
        const current = snapshot.runtimes.find(runtime => runtime.id === snapshot.activeRuntime)
        const hadNone = !snapshot.runtimes.some(runtime => runtime.id !== added)
        const cannotRun = hadNone || (current !== undefined && isBlocking(readinessOfRuntime(current, snapshot)))
        if (selectForDraft === 'welcome') {
          // An agent the person picked on this page stays. Otherwise the one just added is chosen: for new drafts too
          // when the default cannot run, and for this draft alone when it can.
          const here = stillHere()
          const picked = here && draft !== null && snapshot.draftRuntimeChoices.get(draft) === 'person'
          if (!picked && cannotRun) void store.selectRuntime(added, { remember: false, background: false, ...(here ? { welcomeAdd: true } : {}) })
          else if (!picked && here) void store.selectRuntime(added, { thisChat: true, remember: false, background: false, welcomeAdd: true })
        } else if (selectForDraft) {
          if (stillHere()) void store.selectRuntime(added, { thisChat: true })
          if (offer) store.notice('info', `${offer.name} was added to HarnessDesk.`)
        } else if (cannotRun) {
          void store.selectRuntime(added, { remember: false, background: false })
        }
        check(added)
        const ids = new Set([key, ...(templates.find(template => template.key === key)?.catalogAliases ?? [])])
        const scan = scans.get(store)
        for (const id of ids) scan?.added.add(id)
        if (mounted.current) {
          setTemplates(current => current.filter(template => !ids.has(template.key)))
          setRegistry(current => current.filter(agent => !ids.has(agent.id)))
        }
      }
      return added
    } finally {
      pending.current = false
      if (mounted.current) setBusy(null)
    }
  }
  // An agent can still be named when its program is no longer on this Mac.
  const nameOf = (key: string) => templates.find(template => template.key === key)?.name
    ?? registry.find(agent => agent.id === key)?.name
  return { offers, included, busy, checking, check, add, nameOf }
}

/**
 * Whether a runtime has been set up and used on this desk: a conversation here
 * finished a turn. The index marks one the desk saw finish (`lastCompletedAt`). A conversation only
 * read from an agent's own history, never run here, is not use of the desk.
 *
 * What waits on it is what asks a newcomer to act before they have done
 * anything: the offer to share skills and servers came before a first message
 * had been sent (#2333).
 */
export const hasWorkedHere = (snapshot: Pick<AppSnapshot, 'history'>): boolean =>
  snapshot.history.some(row => row.lastCompletedAt !== undefined)

type FirstRunSnapshot = Pick<AppSnapshot, 'history' | 'historyIdentity' | 'historyLoaded' | 'deskWorked' | 'teams'>

const activeIndexWorked = (snapshot: FirstRunSnapshot): boolean =>
  hasWorkedHere(snapshot) || hasWorkedHere({ history: snapshot.historyIdentity })
  || [...snapshot.teams.values()].some(team => team.members.length > 0 || team.intents.some(card => card.state === 'done'))

/**
 * Whether a new draft opens on the welcome rather than the plain empty pane:
 * the desk's index has answered, no conversation in it has finished a turn
 * (in the page the sidebar shows or anywhere else it has read, so a sidebar
 * filtered to one agent does not bring the welcome back), and none has among
 * the archived ones either. Until all of that is known the plain pane stands,
 * so a desk that has worked never flashes the welcome.
 */
export const isFirstRun = (snapshot: FirstRunSnapshot): boolean =>
  snapshot.historyLoaded && snapshot.deskWorked === false && !activeIndexWorked(snapshot)

/** The sidebar index shows no finished turn, so only the archived conversations can still say whether the desk is new. */
export const needsDeskWorkedCheck = (snapshot: FirstRunSnapshot): boolean =>
  snapshot.historyLoaded && snapshot.deskWorked === null && !activeIndexWorked(snapshot)
