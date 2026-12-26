import { describe, expect, it } from 'vitest'

import { runOrigin } from './run-origin'

describe('runOrigin', () => {
  const intake = { key: 'k', trigger: 'review-pr', closureDigest: 'd', dispatchHeld: false, again: null }
  it('names the trigger, then an MCP client, then the person, and nothing else', () => {
    expect(runOrigin({ intake }, 'trigger')).toBe('From trigger review-pr')
    expect(runOrigin({ startedBy: { via: 'mcp', client: 'example-client@1.0.0' } }, 'person')).toBe('From an MCP client · example-client')
    expect(runOrigin({ startedBy: { via: 'cli', client: 'harnessdesk@0.1.0' } }, 'person')).toBe('Started by you')
    expect(runOrigin({}, 'person')).toBe('Started by you')
    expect(runOrigin({ startedBy: null }, undefined)).toBeNull()
  })
  it('names the phone a Run was started from, with the Run ID the phone shows', () => {
    const startedBy = { via: 'phone' as const, client: 'device-1', name: 'Jane’s phone', request: 'key-1' }
    expect(runOrigin({ id: 'flow-abc-12ef', startedBy }, 'flow')).toBe('Started from a phone · Jane’s phone · Run ID flow-abc-12ef')
    expect(runOrigin({ id: 'flow-abc-12ef', startedBy: { via: 'phone', client: 'device-1' } }, 'flow')).toBe('Started from a phone · Run ID flow-abc-12ef')
    expect(runOrigin({ startedBy: { via: 'phone', client: 'device-1', name: '\u001b[31mJane\u001b[0m' } }, 'flow')).toBe('Started from a phone · Jane')
  })
  it('names the browser a Run was started from, as plain text', () => {
    expect(runOrigin({ id: 'flow-abc-12ef', startedBy: { via: 'browser', client: 'device-3', name: 'Chrome on macOS', request: 'key-3' } }, 'flow')).toBe('Started from a browser · Chrome on macOS')
    expect(runOrigin({ startedBy: { via: 'browser', client: 'device-3' } }, 'flow')).toBe('Started from a browser')
  })
  it('names the assistant a Run was started by, as plain text', () => {
    expect(runOrigin({ id: 'flow-abc-12ef', startedBy: { via: 'assistant', client: 'device-2', name: '\u001b[31mExample Assistant\u001b[0m', request: 'key-2' } }, 'flow')).toBe('Started by an assistant · Example Assistant')
    expect(runOrigin({ startedBy: { via: 'assistant', client: 'device-2' } }, 'flow')).toBe('Started by an assistant')
  })
  it('keeps a stated name to plain text, and a scoped name whole', () => {
    expect(runOrigin({ startedBy: { via: 'mcp', client: '\u001b[31mexample-client\u001b[0m@2.0' } }, 'person')).toBe('From an MCP client · example-client')
    expect(runOrigin({ startedBy: { via: 'mcp', client: '<b>example-client</b>@2.0' } }, 'person')).toBe('From an MCP client · <b>example-client</b>')
    expect(runOrigin({ startedBy: { via: 'mcp', client: '@acme/agent@1.2.3' } }, 'person')).toBe('From an MCP client · @acme/agent')
    expect(runOrigin({ startedBy: { via: 'mcp', client: '@acme/agent' } }, 'person')).toBe('From an MCP client · @acme/agent')
    expect(runOrigin({ startedBy: { via: 'mcp', client: '' } }, 'person')).toBe('From an MCP client')
  })
})
