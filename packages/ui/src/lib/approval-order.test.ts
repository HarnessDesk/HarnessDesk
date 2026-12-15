import { expect, it } from 'vitest'
import { approvalChoiceOrder } from './approval-order'
import type { ApprovalOption } from '@harnessdesk/protocol'
it('a one-off alternative stays before the primary approval without being a standing grant', () => {
  const options: ApprovalOption[] = [{ id: 'allow', label: 'Push through HarnessDesk', intent: 'approve' }, { id: 'own', label: 'Let it use its own git', intent: 'alternative' }, { id: 'refuse', label: "Don't push", intent: 'deny' }]
  expect(approvalChoiceOrder(options).map(option => option.id)).toEqual(['refuse', 'own', 'allow'])
  expect(options[1]?.intent).not.toBe('approveAlways')
})

/*
 * Blind test, 2026-12-11: numbered in the agent's own order, one runtime put Allow on 1 and another put "Yes, and don't
 * ask again for bash commands" there, so a key learned on one card granted a standing permission on the next. Keys now
 * follow the drawn order (#2388): refusals first, the plain yes last and the yes that stops asking just before it.
 */
it('never puts the yes that stops asking on 1, and keeps the plain yes on the last key, whatever order the agent gave', () => {
  const always = { id: 'always', label: "Yes, and don't ask again for bash commands", intent: 'approveAlways' as const }
  const once = { id: 'once', label: 'Yes, proceed', intent: 'approve' as const }
  const no = { id: 'no', label: 'No, and tell the agent what to do differently', intent: 'deny' as const }
  for (const given of [[always, once, no], [once, always, no], [no, always, once]]) {
    const keys = new Map(approvalChoiceOrder(given).map((option, index) => [option, index + 1]))
    expect([keys.get(no), keys.get(always), keys.get(once)]).toEqual([1, 2, 3])
  }
})
