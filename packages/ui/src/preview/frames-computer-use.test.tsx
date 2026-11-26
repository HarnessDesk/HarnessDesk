import { expect, it } from 'vitest'
import { computerApprovalFixture } from './computer-fixture'
it.each(['View only', 'Click only', 'Full'] as const)('previews the actual %s approval question and conversation grant', tier => {
  const approval = computerApprovalFixture(tier)
  expect(approval.type).toBe('permission')
  if (approval.type !== 'permission') throw new Error('Expected the existing permission approval path.')
  expect(approval.facts?.find(fact => fact.label === 'Access')?.value).toContain(tier)
  expect(approval.options.map(option => option.label)).toEqual(['Allow for this conversation', 'Deny'])
})
it('shows click-tier approval limits matching the native command restrictions', () => {
  const approval = computerApprovalFixture('Click only')
  expect(approval.reason).toBe('Left clicks and scrolling only. Menu commands, dragging, typing, keys and modifier clicks are refused. Access lasts for this conversation.')
})
