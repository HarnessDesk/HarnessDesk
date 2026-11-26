import { approvalId, sessionId, type Approval } from '@harnessdesk/protocol'

/** Synthetic native-app access; the same question path the host uses. */
export const computerApprovalFixture = (tier: 'View only' | 'Click only' | 'Full'): Approval => ({
  id: approvalId(`computer-${tier}`), sessionId: sessionId('computer-preview'), requestedAt: 0,
  type: 'permission', gateway: true,
  summary: `Allow computer use of ${tier === 'View only' ? 'Web browser' : tier === 'Click only' ? 'Code editor' : 'TextEdit'}?`,
  reason: `${tier === 'View only' ? 'View only. Use the browser tools to operate web pages.' : tier === 'Click only' ? 'Left clicks and scrolling only. Menu commands, dragging, typing, keys and modifier clicks are refused.' : 'Full access. The agent can see and operate this app.'} Access lasts for this conversation.`,
  facts: [{ label: 'App', value: tier === 'Full' ? 'com.apple.TextEdit' : 'com.acme.App' }, { label: 'Access', value: tier }],
  options: [{ id: 'allow', label: 'Allow for this conversation', intent: 'approve' }, { id: 'refuse', label: 'Deny', intent: 'deny' }],
})
