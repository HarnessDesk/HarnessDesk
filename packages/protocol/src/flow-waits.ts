import type { FlowExecution } from './flow-policy.js'

/** Findings waits that a person or reviewer can clear; host and clients share the wording. */
export const WAITING_FINDINGS = (count: number): string =>
  `Waiting for ${count} open blocking finding${count === 1 ? '' : 's'} to be confirmed resolved.`
export const WAITING_EXCEPTION = 'Waiting for a person to review a new regression or security finding.'

export const WAITING_LEDGER = 'Some findings could not be read, so this cannot be ready. A person has to look.'

/** The complete findings-wait vocabulary; count-bearing waits share their formatter. */
export const FINDINGS_WAITS = [WAITING_FINDINGS, WAITING_EXCEPTION, WAITING_LEDGER] as const

/** The execution reason may carry the routing rule before the recorded wait. */
export const isFindingsWait = (reason: string | null): boolean => {
  if (reason === null) return false
  // Waits contain no colons; the routing id is free text and may contain them.
  const wait = reason.startsWith('Rule ') ? reason.slice(reason.lastIndexOf(':') + 1).trimStart() : reason
  const count = /\d+/.exec(wait)?.[0]
  return FINDINGS_WAITS.some(finding => typeof finding === 'string'
    ? wait === finding
    : count !== undefined && wait === finding(Number(count)))
}

/** Recorded checkout waits from the evidence guard, including waits saved by older desks. */
const CHECKOUT_ACTIONS = [
  ['its checkout has changes that are not committed', 'Commit or discard the changes in that checkout.', true],
  ['its checkout has no commit to judge', 'Create a commit in that checkout.', true],
  ['its checkout switched branches after this card finished; return to its final branch before reviewing', 'Return to the branch the card finished on.'],
] as const

export type CheckoutWaitSurface = 'app' | 'cli'

/** A round waits before its next step opens, and also when the desk stopped while opening one that had its cards (#2945). */
const waits = (execution: FlowExecution): boolean => ['waiting-evidence', 'opening'].includes(execution.rounds.at(-1)?.state ?? '')

export function checkoutWait(execution: FlowExecution | null | undefined, surface: CheckoutWaitSurface = 'app'): { card: number; summary: string } | null {
  if (execution?.state !== 'running' || !waits(execution)) return null
  const match = /(?:^|: )Waiting for card #(\d+): (.+)\.$/.exec(execution.reason ?? '')
  if (!match) return null
  const action = CHECKOUT_ACTIONS.find(([reason]) => reason === match[2])
  if (!action) return null
  const [reason, fix, restart] = action
  const recovery = surface === 'cli'
    ? ` If the Run stays waiting, use harnessdesk run stop ${execution.id} --reason "Retry checkout", then start it again with harnessdesk flow start.`
    : ' If the Run stays waiting, stop it and choose Run again.'
  return { card: Number(match[1]), summary: `Card #${match[1]}: ${reason}. ${fix}${restart ? recovery : ''}` }
}

/** Pull request evidence a person can supply, with the host's recovery text. */
export function pullRequestWait(execution: FlowExecution | null | undefined): { card: number; summary: string } | null {
  if (execution?.state !== 'running' || !execution.reason || !waits(execution)) return null
  const card = execution.rounds.at(-1)?.pullRequestWait
  return card === undefined ? null : { card, summary: execution.reason }
}
