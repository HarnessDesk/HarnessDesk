import { NO_LIMITS, within, type CapabilityGrant, type GrantControl, type GrantView } from '@harnessdesk/protocol'

export interface AccessFolder {
  readonly path: string
  readonly on: boolean
  /** The stored folder this one lies inside, where the list holds that one and not this: it is on by it, and cannot be turned off alone. */
  readonly within: string | null
  /** What turning it off does, in the adapter's words; null when it is off already, cannot be turned off alone, or nothing can be turned off. */
  readonly consequence: string | null
}

export interface AccessModel {
  readonly limited: boolean
  readonly editable: boolean
  /** Null where nobody has said yet what the agent may do: unknown is not unlimited. */
  readonly summary: string | null
  readonly from: string | null
  /** Why nothing can be changed, in the host's words, where it has a sentence for it. */
  readonly reason: string | null
  readonly hold: { readonly label: 'Held' | 'Asked, not held'; readonly detail: string | null } | null
  readonly folders: readonly AccessFolder[]
  readonly readsOnlyThese: boolean
  /** Agents it may ask, by name; null when not limited. */
  readonly asks: readonly string[] | null
  readonly facts: readonly string[]
}

const FROM: Readonly<Record<string, string>> = {
  seat: 'Set when this agent was seated. Change them where it was seated.',
  parent: 'Held to the conversation that started it.',
  consult: 'Opened to answer one question: it reads, and asks nobody.',
}

/** Where limits came from, and, where a person may lift them, how: a sentence that says they may be cleared is never shown where they cannot be. */
const origin = (source: string, editable: boolean): string | null =>
  source === 'carried' ? `Kept from the conversation this was copied from.${editable ? ' Clear the limits to lift them.' : ''}` : FROM[source] ?? null

/** What the fold says of a conversation nothing here limits, where its agent gives no word for its own permission setting. */
export const NO_EXTRA_LIMITS = 'No extra limits'

/** Said once inside that fold, so its one line is read as a layer over the agent's setting, not in place of it. */
export const ON_TOP_OF_PERMISSIONS = 'The agent’s own permission setting, the one the composer shows, still applies. Limits here narrow it further: they never widen it.'

const countOf = (count: number): string => count === 0 ? 'no folder' : count === 1 ? 'one folder' : `${count} folders`

/**
 * What the fold shows of the limits the host holds a conversation to. The folders a person may choose are the host's own, in the view,
 * spelled as its stored list is, so they are compared as they stand; what the agent announced of its folders is not asked.
 */
export const accessModel = (
  view: GrantView | undefined,
  control: GrantControl | undefined,
  names: (id: string) => string,
  /** The message box's word for the agent's own permission setting, where it has one; null until the agent has said. */
  word?: string | null,
): AccessModel | null => {
  if (!view) return null
  if (view.pending) {
    return { limited: true, editable: false, summary: 'Waiting to be placed under the conversation that started it', from: null, reason: null, hold: null, folders: [], readsOnlyThese: false, asks: null, facts: [] }
  }
  const grant = view.grant
  const offered = view.folders ?? []
  // Every limit a person can turn on is a list of the folders the host offers, so where it offers none there is nothing to turn on;
  // limits already held may still be changed.
  const editable = view.editable && (grant !== null || offered.length > 0)
  const reason = editable ? null : view.reason ?? null
  // Where nothing is laid over the agent's permission setting, that setting is the whole answer, so it is said in the message
  // box's word for it: one thing with two words read as two. Never "No limits", which contradicted a chip saying "Workspace write".
  if (!grant) return { limited: false, editable, summary: word === null ? null : word ?? NO_EXTRA_LIMITS, from: null, reason, hold: null, folders: [], readsOnlyThese: false, asks: null, facts: [] }
  const write = view.dims.write
  const list = grant.write === 'any' ? null : grant.write
  const roots = list ?? []
  const folders = (list ? [...new Set([...offered, ...list])] : []).map((path): AccessFolder => {
    const inside = roots.includes(path) ? null : roots.find((root) => within(path, root)) ?? null
    const on = roots.includes(path) || inside !== null
    return { path, on, within: inside, consequence: on && inside === null && editable ? control?.folderOff ?? null : null }
  })
  return {
    limited: true,
    editable,
    summary: list ? `Can change files in ${countOf(folders.filter((folder) => folder.on).length)}` : 'Limited',
    from: origin(view.source, editable),
    reason,
    hold: write ? { label: write.hold === 'held' ? 'Held' : 'Asked, not held', detail: write.hold === 'held' ? write.how : write.why } : null,
    folders,
    readsOnlyThese: grant.read === 'write',
    asks: grant.delegate === 'any' ? null : grant.delegate.map(names),
    facts: write?.temporary ? ['Temporary folders stay writable.'] : [],
  }
}

/** The grant with one folder switched; the list never grows past the folders shown. */
export const withFolder = (grant: CapabilityGrant | null, folders: readonly string[], folder: string, on: boolean): CapabilityGrant => {
  const base = grant ?? NO_LIMITS
  const list = base.write === 'any' ? [...folders] : [...base.write]
  const next = on ? [...new Set([...list, folder])].filter((path) => folders.includes(path) || list.includes(path)) : list.filter((path) => path !== folder)
  return { ...base, write: next }
}

/** Turning limits on starts from every folder the conversation has; off is no grant. */
export const limited = (on: boolean, folders: readonly string[]): CapabilityGrant | null =>
  on ? { ...NO_LIMITS, write: [...folders] } : null
