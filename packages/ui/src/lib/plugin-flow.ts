import type { FlowEntry, FlowPolicy, FlowSeat, PluginFlowSource } from '@harnessdesk/protocol'
import type { AppStore } from '../state/store'

export const providerChanged = 'The plugin changed. Choose the Flow again to review its current steps.'

export const readPluginFlow = async (store: AppStore, root: string, entry: Pick<FlowEntry, 'id' | 'provider'>, expected?: PluginFlowSource) => {
  const document = await store.readAuthoring({ kind: 'flow', root, id: entry.id, origin: 'plugin' })
  const pin = document.pluginSource
  const provider = entry.provider
  if (!pin || pin.root !== root || pin.id !== entry.id || (!provider && !expected)
    || (provider && (pin.plugin !== provider.id || pin.contributionId !== provider.contributionId || pin.revision !== provider.revision))
    || (expected && (pin.plugin !== expected.plugin || pin.contributionId !== expected.contributionId || pin.revision !== expected.revision || pin.root !== expected.root || pin.id !== expected.id))) throw new Error(providerChanged)
  return { source: document.source, pluginSource: pin }
}

/** Who sits on each step for one Run, in the grammar of a role's `seats:`. */
export type RunSeats = Readonly<Record<string, readonly FlowSeat[]>>

/** A policy with a Run's seat choices in place, for showing it: the Flow's text is not touched. */
export const withSeats = (policy: FlowPolicy, seats: RunSeats): FlowPolicy => Object.keys(seats).length === 0 ? policy : {
  ...policy,
  roles: policy.roles.map(role => role.kind === 'agent' && Object.hasOwn(seats, role.id) ? { ...role, seats: seats[role.id]! } : role),
}

/**
 * The seats an edit chose, when choosing who sits is all it changed; null when
 * it changed a step — a plugin Flow takes the first and refuses the second.
 */
export const seatChoices = (before: FlowPolicy, after: FlowPolicy): RunSeats | null => {
  const sitting: Record<string, readonly FlowSeat[]> = {}
  const rest = {
    ...after,
    roles: after.roles.map((role, index) => {
      const was = before.roles[index]
      if (role.kind !== 'agent' || was?.kind !== 'agent' || role.id !== was.id) return role
      if (JSON.stringify(role.seats) !== JSON.stringify(was.seats)) sitting[role.id] = role.seats
      return { ...role, seats: was.seats }
    }),
  }
  return JSON.stringify(rest) === JSON.stringify(before) ? sitting : null
}
