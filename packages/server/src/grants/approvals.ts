import { isAbsolute, join, normalize } from 'node:path'

import { allowsWrite, isNarrowed, type Approval } from '@harnessdesk/protocol'

import type { GrantResolution } from './resolve.js'

/** What stands in a person's way when they change a setting that a conversation's limits hold. */
export const LIMITS_HOLD_SETTING = 'This conversation\'s limits hold this setting. Change the limits in Access first.'

/** What stands in a person's way when they move the folders of a conversation whose limits narrow it: the limits and what held them were made for these. */
export const LIMITS_HOLD_FOLDERS = 'This conversation\'s limits hold its folders. Change the limits in Access first.'

/** What a person is told when a conversation that stores limits was opened on Allow and its agent would not go back to asking, so it was closed. */
export const LIMITS_AGENT_WILL_NOT_ASK =
  'This conversation is held to limits, and its agent would not go back to asking before each request, so it was closed. Clear the limits in Access to open it without them.'

/**
 * What a Seat (and a consult) is told in place of the three sentences above, which send a person to Access: a Seat keeps the limits it
 * was opened with, and nobody changes them there.
 */
export const SEAT_LIMITS_HOLD_SETTING = 'This seat\'s limits hold this setting. A seat keeps the limits it was opened with.'
export const SEAT_LIMITS_HOLD_FOLDERS = 'This seat\'s limits hold its folders. A seat keeps the limits it was opened with.'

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
 *
 * Only limits that something stored are judged here. A Seat, a Flow seat or a consult that is held to what it was opened with has the
 * limit of its level and no other, and its approvals go where they went before limits could be stored: a rule may answer them.
 */
export const judgeApproval = (approval: Approval, resolution: GrantResolution, cwd: string | null): ApprovalVerdict => {
  if (resolution.kind === 'none') return { kind: 'rules' }
  if (resolution.kind === 'pending') return { kind: 'person' }
  const grant = resolution.grant
  if (!resolution.stored || !isNarrowed(grant)) return { kind: 'rules' }
  const paths = pathsOf(approval)
  if (paths.length && grant.level === 'read') return { kind: 'decline', reason: 'This conversation may only read.' }
  for (const path of paths) {
    // Where the file lands, not how the agent spelled it: a folder is a prefix of a path, and `/w/../x` begins with `/w`.
    const absolute = isAbsolute(path) ? normalize(path) : cwd ? join(cwd, path) : null
    if (absolute === null || !allowsWrite(grant, absolute)) return { kind: 'decline', reason: `${path} is outside the folders this conversation may change.` }
  }
  if (approval.type === 'command' || approval.type === 'permission' || approval.type === 'fileChange') return { kind: 'person' }
  return { kind: 'rules' }
}
