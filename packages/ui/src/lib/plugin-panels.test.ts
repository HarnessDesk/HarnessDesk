import { contributionId, pluginInstanceId, runtimeId, sessionId, sessionKey, type CapabilityContribution, type PluginInstance, type PluginJob, type Session } from '@harnessdesk/protocol'
import { expect, it } from 'vitest'

import { conversationPlugins, sidebarPanels } from './plugin-panels'

type Panel = Extract<CapabilityContribution, { kind: 'ui' }>
const owner = (id: string) => pluginInstanceId(`${id}#installed`)
const plugin = (id: string, name: string, app = false) => ({ instanceId: owner(id), enabled: true, identity: { id, name }, ...(app ? { app: { icon: null } } : {}) }) as unknown as PluginInstance
const panel = (id: string, label: string, over: Partial<Panel> = {}): Panel => ({ kind: 'ui', id: contributionId(`${id}:${label}`), owner: owner(id), scope: { kind: 'global' }, revision: 1,
  slot: 'sidebar.panel', component: 'hd.panel', order: 0, label, data: { blocks: [{ type: 'keyValue', entries: [{ label, value: '1' }] }] }, ...over }) as Panel
const tool = (id: string, name: string) => ({ kind: 'tool', id: contributionId(`${id}:${name}`), owner: owner(id), name }) as unknown as CapabilityContribution
const studio = plugin('studio', 'Studio', true), exchange = plugin('exchange', 'Exchange')
const key = sessionKey(runtimeId('agent'), sessionId('one'))
const called = (source: object, ...tools: string[]) => ({ runtime: runtimeId('agent'), id: sessionId('one'), turns: [{ items: tools.map(name => ({ type: 'toolCall', tool: name, source })) }] }) as unknown as Session
const session = (...tools: string[]) => called({ kind: 'dynamic' }, ...tools)

it('keeps the panels of a plugin with its own screen out of the sidebar', () => {
  const note = panel('exchange', 'Limits')
  expect(sidebarPanels([panel('studio', 'Render'), note], [studio, exchange])).toEqual([[note]])
})

it('puts all of a plugin\'s panels in one row, in the order they came', () => {
  const limits = panel('exchange', 'Limits'), other = panel('other', 'Notes'), record = panel('exchange', 'Record')
  expect(sidebarPanels([limits, other, record], [exchange])).toEqual([[limits, record], [other]])
})

it('shows a plugin beside a conversation only when that conversation used it', () => {
  const all = [panel('studio', 'Render'), tool('studio', 'video_render'), panel('exchange', 'Limits'), tool('exchange', 'limits')]
  const shown = (one: Session, jobs: readonly PluginJob[] | null = null) => conversationPlugins(all, [studio, exchange], one, key, jobs).map(entry => entry.plugin.identity.id)
  expect(shown(session())).toEqual([])
  expect(shown(session('video_render', 'limits'))).toEqual(['studio'])
  // Claude Code and Cursor name the desk's server; their own tool of that name is not the plugin's, nor is another server's.
  for (const name of ['mcp__harnessdesk__video_render', 'video_render (harnessdesk MCP Server)']) expect(shown(called({ kind: 'builtin' }, name)), name).toEqual(['studio'])
  expect(shown(called({ kind: 'mcp', server: 'harnessdesk' }, 'video_render'))).toEqual(['studio'])
  for (const other of [called({ kind: 'builtin' }, 'video_render'), called({ kind: 'builtin' }, 'mcp__films__video_render'), called({ kind: 'mcp', server: 'films' }, 'video_render')]) expect(shown(other)).toEqual([])
  const job = (id: string) => [{ plugin: 'studio', conversation: { runtime: 'agent', sessionId: id } } as unknown as PluginJob]
  expect(shown(session(), job('one'))).toEqual(['studio'])
  expect(shown(session(), job('other'))).toEqual([])
})
