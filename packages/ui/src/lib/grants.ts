import { NO_LIMITS, type CapabilityGrant, type GrantControl, type GrantView } from '@harnessdesk/protocol'

export interface AccessFolder {
  readonly path: string
  readonly on: boolean
  /** What turning it off does, in the adapter's words; null when it is off already. */
  readonly consequence: string | null
}

export interface AccessModel {
  readonly limited: boolean
  readonly editable: boolean
  readonly summary: string
  readonly from: string | null
  readonly hold: { readonly label: 'Held' | 'Asked, not held'; readonly detail: string | null } | null
  readonly folders: readonly AccessFolder[]
  readonly readsOnlyThese: boolean
  /** Agents it may ask, by name; null when not limited. */
  readonly asks: readonly string[] | null
  readonly facts: readonly string[]
}

const FROM: Readonly<Record<string, string>> = {
  carried: 'Kept from the conversation this was copied from. Clear the limits to lift them.',
  seat: 'Set when this agent was seated. Change them where it was seated.',
  parent: 'Held to the conversation that started it.',
  consult: 'Opened to answer one question: it reads, and asks nobody.',
}

export const accessModel = (
  view: GrantView | undefined,
  folders: readonly string[],
  control: GrantControl | undefined,
  names: (id: string) => string,
): AccessModel | null => {
  if (!view) return null
  if (view.pending) {
    return { limited: true, editable: false, summary: 'Waiting to be placed under the conversation that started it', from: null, hold: null, folders: [], readsOnlyThese: false, asks: null, facts: [] }
  }
  const grant = view.grant
  if (!grant) return { limited: false, editable: view.editable, summary: 'No limits', from: null, hold: null, folders: [], readsOnlyThese: false, asks: null, facts: [] }
  const write = view.dims.write
  const list = grant.write === 'any' ? null : grant.write
  const shown = list ? [...new Set([...folders, ...list])] : []
  return {
    limited: true,
    editable: view.editable,
    summary: list ? `Can change files in ${list.length === 1 ? 'one folder' : `${list.length} folders`}` : 'Limited',
    from: FROM[view.source] ?? null,
    hold: write ? { label: write.hold === 'held' ? 'Held' : 'Asked, not held', detail: write.hold === 'held' ? write.how : write.why } : null,
    folders: shown.map((path) => {
      const on = list?.includes(path) ?? false
      return { path, on, consequence: on ? control?.folderOff ?? null : null }
    }),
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
