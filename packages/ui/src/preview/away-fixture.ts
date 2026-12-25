import type { LeadAgentView } from '@harnessdesk/protocol'

import type { previewStore } from './harness'

/** Which agents may work while nobody is there, as a desk with the Lead off answers it: one switched off, one that may never be left alone. */
export const withAwaySwitches = (store: ReturnType<typeof previewStore>): ReturnType<typeof previewStore> => {
  let view: LeadAgentView = { version: 1, use: { kind: 'auto' }, next: { kind: 'wait' }, runs: 'agent', keyStored: false, current: null, model: null, agents: [
    { id: 'codex', name: 'Codex', manages: true, away: 'off' },
    { id: 'claude', name: 'Claude Code', manages: true, away: 'never' },
    { id: 'cursor', name: 'Cursor', away: 'off' },
  ] }
  const request = store.transport.request
  store.transport.request = async (method, params) => {
    if (method === 'lead/agent/away') {
      const { agent, on } = params as { agent: string; on: boolean }
      view = { ...view, agents: view.agents.map(one => one.id === agent ? { ...one, away: on ? 'on' : 'off' } : one) }
    }
    return method === 'lead/agent/read' || method === 'lead/agent/away' ? view : request(method, params)
  }
  return store
}
