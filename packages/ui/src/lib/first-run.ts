import { useEffect, useRef, useState } from 'react'
import type { AcpRegistryAgentInfo, AgentTemplateInfo, RuntimeInfo } from '@harnessdesk/protocol'
import type { AppStore } from '../state/store'

/** One offer on the strip: where it came from decides how it is added. */
export interface InstalledOffer {
  readonly key: string
  readonly name: string
  readonly source: 'template' | 'registry'
}

interface Scan {
  readonly templates: Promise<readonly AgentTemplateInfo[]>
  readonly registry: Promise<readonly AcpRegistryAgentInfo[]>
  readonly added: Set<string>
}

/** The answer, or `fallback` when the host errs or misses the deadline. */
const within = <T,>(ask: () => Promise<T>, fallback: T): Promise<T> =>
  new Promise<T>(resolve => {
    const deadline = setTimeout(() => resolve(fallback), 8_000)
    void Promise.resolve().then(ask).then(
      value => { clearTimeout(deadline); resolve(value ?? fallback) },
      () => { clearTimeout(deadline); resolve(fallback) },
    )
  })

/** One background scan per window store, including StrictMode and pane remounts. */
const scans = new WeakMap<AppStore, Scan>()
const scan = (store: AppStore): Scan => {
  let entry = scans.get(store)
  if (!entry) {
    entry = {
      templates: within(() => store.agentCatalog(), []),
      // The host judges what is on this machine; the renderer only reads the
      // answer, so a registry agent on PATH arrives as `installed`.
      registry: within(async () => (await store.acpRegistry()).agents, []),
      added: new Set(),
    }
    scans.set(store, entry)
  }
  return entry
}

/**
 * Uses exactly the Add a runtime page's detection and registration: a
 * template agent the host finds on this Mac, and a public-registry agent the
 * host reports as already installed. The two answers arrive independently, so
 * a slow registry never holds back the template agents.
 */
export const useInstalledAgents = (store: AppStore, runtimes: readonly RuntimeInfo[]) => {
  const [templates, setTemplates] = useState<readonly AgentTemplateInfo[]>([])
  const [registry, setRegistry] = useState<readonly AcpRegistryAgentInfo[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const pending = useRef(false)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    let cancelled = false
    const entry = scan(store)
    void entry.templates.then(loaded => {
      if (!cancelled && loaded.length > 0) setTemplates(loaded.filter(template => !entry.added.has(template.key)))
    })
    void entry.registry.then(loaded => {
      if (!cancelled && loaded.length > 0) setRegistry(loaded.filter(agent => !entry.added.has(agent.id)))
    })
    return () => { cancelled = true; mounted.current = false }
  }, [store])

  const fromTemplates = templates.filter(template => template.available && template.requires?.found && !template.registered
    && !runtimes.some(runtime => runtime.id === template.key))
  const offers: readonly InstalledOffer[] = [
    ...fromTemplates.map(template => ({ key: template.key, name: template.name, source: 'template' as const })),
    ...registry
      .filter(agent => agent.installed && !agent.registered
        && !runtimes.some(runtime => runtime.id === agent.id)
        && !templates.some(template => template.key === agent.id))
      .map(agent => ({ key: agent.id, name: agent.name, source: 'registry' as const })),
  ]

  const add = async (key: string) => {
    if (pending.current) return
    pending.current = true
    setBusy(key)
    try {
      const source = offers.find(offer => offer.key === key)?.source
      const added = await store.addAgent(source === 'registry' ? { registry: { id: key } } : { template: key })
      if (added) {
        scan(store).added.add(key)
        if (mounted.current) {
          setTemplates(current => current.filter(template => template.key !== key))
          setRegistry(current => current.filter(agent => agent.id !== key))
        }
      }
    } finally {
      pending.current = false
      if (mounted.current) setBusy(null)
    }
  }
  return { offers, busy, add }
}
