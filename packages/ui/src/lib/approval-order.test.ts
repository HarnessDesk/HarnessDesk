import { expect, it } from 'vitest'
import { approvalChoiceOrder, approvalShortcuts } from './approval-order'
import type { ApprovalOption } from '@harnessdesk/protocol'
it('a one-off alternative stays before the primary approval without being a standing grant', () => {
  const options: ApprovalOption[] = [{ id: 'allow', label: 'Push through HarnessDesk', intent: 'approve' }, { id: 'own', label: 'Let it use its own git', intent: 'alternative' }, { id: 'refuse', label: "Don't push", intent: 'deny' }]
  expect(approvalChoiceOrder(options).map(option => option.id)).toEqual(['refuse', 'own', 'allow'])
  expect(options[1]?.intent).not.toBe('approveAlways')
})

it('puts the plain yes on 1 and the yes that stops asking after it, whatever order the agent gave', () => {
  const always = { id: 'always', label: "Yes, and don't ask again for bash commands", intent: 'approveAlways' as const }
  const once = { id: 'once', label: 'Yes, proceed', intent: 'approve' as const }
  const no = { id: 'no', label: 'No, and tell the agent what to do differently', intent: 'deny' as const }
  const keys = approvalShortcuts([always, once, no])
  expect([keys.get(once), keys.get(always), keys.get(no)]).toEqual([1, 2, 3])
})
