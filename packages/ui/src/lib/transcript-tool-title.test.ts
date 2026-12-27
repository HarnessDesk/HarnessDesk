import { expect, it } from 'vitest'
import { transcriptToolTitle } from '@harnessdesk/protocol'

it('uses the same action for dynamic and MCP board tools, naming the MCP server', () => {
  expect(transcriptToolTitle({ tool: 'mcp__harnessdesk__claim_work', source: { kind: 'mcp', server: 'harnessdesk' } })).toBe('harnessdesk · Pick up a task')
  expect(transcriptToolTitle({ tool: 'claim_work', source: { kind: 'dynamic', namespace: 'hd_team' } })).toBe('Pick up a task')
})

it('preserves other servers’ tools even when their names match', () => {
  expect(transcriptToolTitle({ tool: 'claim_work', source: { kind: 'mcp', server: 'another' } })).toBe('another · Claim work')
  expect(transcriptToolTitle({ tool: 'mcp__server__do_thing', source: { kind: 'mcp', server: 'tracker' } })).toBe('tracker · Do thing')
})
