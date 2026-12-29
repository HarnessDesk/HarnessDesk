import { expect, it } from 'vitest'
import { answerKeys, approvalChoiceOrder } from './approval-order'
import type { ApprovalOption } from '@harnessdesk/protocol'
it('a one-off alternative stays before the primary approval without being a standing grant', () => {
  const options: ApprovalOption[] = [{ id: 'allow', label: 'Push through HarnessDesk', intent: 'approve' }, { id: 'own', label: 'Let it use its own git', intent: 'alternative' }, { id: 'refuse', label: "Don't push", intent: 'deny' }]
  expect(approvalChoiceOrder(options).map(option => option.id)).toEqual(['refuse', 'own', 'allow'])
  expect(options[1]?.intent).not.toBe('approveAlways')
})

/*
 * Blind test, 2026-12-11: numbered in the agent's own order, one runtime put Allow on 1 and another put "Yes, and don't
 * ask again for bash commands" there, so a key learned on one card granted a standing permission on the next. Keys
 * follow the drawn order (#2388), and since 2026-12-29 an answer that lasts has none: words typed as a request came up
 * held its digit, and allowed every edit of the session.
 */
it('gives no key to an answer that lasts, and the others theirs in the order drawn, whatever order the agent gave', () => {
  const always = { id: 'always', label: "Yes, and don't ask again for bash commands", intent: 'approveAlways' as const }
  const once = { id: 'once', label: 'Yes, proceed', intent: 'approve' as const }
  const no = { id: 'no', label: 'No, and tell the agent what to do differently', intent: 'deny' as const }
  for (const given of [[always, once, no], [once, always, no], [no, always, once]]) {
    expect([...answerKeys(approvalChoiceOrder(given))]).toEqual([['no', 1], ['once', 2]])
  }
})

it('knows an answer that lasts by what the agent says of it, not only by its intent', () => {
  const lasting = [
    { id: 'tool', label: 'Allow this tool', intent: 'approve' as const, grant: 'session-tool' as const },
    { id: 'ever', label: 'Allow', intent: 'approve' as const, once: false },
    { id: 'never', label: 'No, never', intent: 'deny' as const, once: false },
    { id: 'own', label: 'Let it use its own git', intent: 'alternative' as const },
  ]
  expect([...answerKeys(lasting)]).toEqual([])
})
