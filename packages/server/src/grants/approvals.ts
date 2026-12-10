import { isAbsolute, join } from 'node:path'

import { allowsWrite, isNarrowed, type Approval } from '@harnessdesk/protocol'

import type { GrantResolution } from './resolve.js'

/** What stands in a person's way when they change a setting that a conversation's limits hold. */
export const LIMITS_HOLD_SETTING = 'This conversation\'s limits hold this setting. Change the limits in Access first.'

/** What stands in a person's way when they turn Allow on in a conversation whose limits put every request to them. */
export const LIMITS_ASK_EVERY_TIME = 'This conversation\'s limits put every request to you.'

/**
 * Who answers an approval in a conversation with limits.
 *   - `rules`: today's path; the person's policy rules may answer it.
 *   - `person`: no rule may approve it. Deny rules and git steering still apply; everything else reaches the person.
 *   - `decline`: refused at once, said in the conversation and audited.
 */
export type ApprovalVerdict =
  | { readonly kind: 'rules' }
  | { readonly kind: 'person' }
  | { readonly kind: 'decline'; readonly reason: string }

/** An agent that asks leave to write a file names it as a change, or as a fact of a permission: `File`, or `File 2` of several. */
const FILE_FACT = /^File(?: \d+)?$/

const pathsOf = (approval: Approval): readonly string[] =>
  approval.type === 'fileChange'
    ? approval.changes.map((change) => change.path)
    : approval.type === 'permission'
      ? (approval.facts ?? []).filter((fact) => FILE_FACT.test(fact.label)).map((fact) => fact.value)
      : []

/**
 * Judge an approval against what its conversation may do. A change to a file the limits do not let it change is refused, whether or not
 * anyone would have said yes; what the limits do let it do is the person's to allow, not a rule's, and a conversation that cannot yet be
 * placed is a person's to decide too.
 */
export const judgeApproval = (approval: Approval, resolution: GrantResolution, cwd: string | null): ApprovalVerdict => {
  if (resolution.kind === 'none') return { kind: 'rules' }
  if (resolution.kind === 'pending') return { kind: 'person' }
  const grant = resolution.grant
  if (!isNarrowed(grant)) return { kind: 'rules' }
  const paths = pathsOf(approval)
  if (paths.length && grant.level === 'read') return { kind: 'decline', reason: 'This conversation may only read.' }
  for (const path of paths) {
    const absolute = isAbsolute(path) ? path : cwd ? join(cwd, path) : null
    if (absolute === null || !allowsWrite(grant, absolute)) return { kind: 'decline', reason: `${path} is outside the folders this conversation may change.` }
  }
  if (approval.type === 'command' || approval.type === 'permission' || approval.type === 'fileChange') return { kind: 'person' }
  return { kind: 'rules' }
}
