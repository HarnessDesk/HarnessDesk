import { HOST_APPROVALS_OPTION_ID, hostApprovalsOption, type ConfigOption } from '@harnessdesk/protocol'
import type { SessionPicksEntry } from './session-picks.js'

/**
 * The controls of a conversation that was read from the desk's own copy, where no agent listed any: what the desk
 * keeps for it across a restart and puts back when the next message opens it (`#restoreRestedPicks`), each with its
 * one value. The model by the name it had, unless the agent is known to offer it no more. The desk's own Approvals,
 * unless something stands over the conversation that decides it (`held`). An agent's own permission mode is left out:
 * it is put back only where that is known not to widen what the agent brings the conversation back on, and only the
 * open can tell (`widening`).
 */
export const keptOptions = (saved: SessionPicksEntry | null, offered: readonly { readonly id: string }[] | null | undefined, held: boolean): ConfigOption[] => {
  const picks = saved?.picks ?? {}, id = Object.keys(picks).find(one => one === 'model' || saved?.categories?.[one] === 'model')
  const model = id === undefined ? undefined : picks[id], label = id === undefined ? undefined : saved?.labels[id]
  const approvals = picks[HOST_APPROVALS_OPTION_ID]
  return [
    ...(id !== undefined && model !== undefined && label && (!offered || offered.some(one => one.id === model))
      ? [{ type: 'select', id, category: 'model', label: 'Model', currentValue: model, choices: [{ value: model, label }] } as const] : []),
    ...(!held && (approvals === 'ask' || approvals === 'allow') ? [hostApprovalsOption(approvals)] : []),
  ]
}
