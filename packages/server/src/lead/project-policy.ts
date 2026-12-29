import { compareLeadPolicyAuthority, LeadProjectRefusedError } from '@harnessdesk/lead'
import { parseLeadPermissionPolicy, type LeadPermissionPolicy } from '@harnessdesk/protocol'
import { ConfinedTree } from '../confined-tree.js'
import { folderPlace } from '../folder-place.js'
import { within } from '../seat-reads.js'

/** Host-side only. Repository bytes are untrusted and never sent to the child.
 * ConfinedTree refuses links and bounds both the stat and descriptor read. */
export const loadLeadProjectPolicy = async (root: string, desk: LeadPermissionPolicy): Promise<LeadPermissionPolicy | null> => {
  const text = await (await ConfinedTree.open(root)).read('.harnessdesk/lead.json', 64 * 1024)
  if (text === null) return null
  let policy: LeadPermissionPolicy
  try { policy = parseLeadPermissionPolicy(JSON.parse(text) as unknown) }
  catch { throw new Error('Malformed Lead project policy blocks management.') }
  const change = compareLeadPolicyAuthority(desk, policy)
  if (change === 'widening' || change === 'mixed') throw new Error('A widening Lead project policy blocks management.')
  return policy
}

/** How long a call waits for a project's own rules. The folder itself is looked at first, with a deadline of its own. */
const RULES_MS = 3_000
/**
 * The rules one call goes by. A project that is gone, does not answer, or whose rules cannot be used refuses that call
 * by name (`LeadProjectRefusedError`). There is no answer that means "no rules" but a project that has none.
 */
export const leadCallPolicy = async (root: string, desk: LeadPermissionPolicy, own: boolean): Promise<LeadPermissionPolicy | null> => {
  const silent = () => new LeadProjectRefusedError(own ? 'lead-own-silent' : 'lead-project-silent')
  const there = async () => {
    const { state } = await folderPlace(root)
    if (state === 'gone') throw new LeadProjectRefusedError(own ? 'lead-project-closed' : 'lead-project-gone')
    if (state === 'silent') throw silent()
  }
  await there()
  const read = await within(() => loadLeadProjectPolicy(root, desk), RULES_MS)
  if (read.settled === 'value') return read.value
  if (read.settled === 'late') throw silent()
  // A folder that went while its rules were read has no rules to put right.
  await there()
  throw new LeadProjectRefusedError(own ? 'lead-own-rules' : 'lead-project-rules')
}
