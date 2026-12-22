import { useEffect, useState } from 'react'
import { NO_PERMISSIONS, pluginInstanceId, type CapabilityContribution, type PluginInstance, type UiBlock } from '@harnessdesk/protocol'

import { InstallPlugin } from '../components/InstallPlugin'
import { PanelOwner } from '../slots/ArtifactBlocks'
import { Block } from '../slots/PanelBlocks'
import type { AppSnapshot } from '../state/store'
import { useTheme } from '../state/theme'
import { Mount, previewStore, store } from './harness'
import { Frame } from './main'

/**
 * A plugin panel's figures, framed (`preview.html?panel-figures`, `&theme=dark`).
 *
 * The progress and chart blocks beside the blocks a phone card shares with
 * them, a button whose command performs a declared step and so asks first,
 * and the install sheet line a plugin that shows cards on a phone adds. A
 * placeholder plugin's, on a public synthetic store.
 */

const params = new URLSearchParams(window.location.search)
const theme: AppSnapshot['theme'] = params.get('theme') === 'dark' ? 'dark' : 'light'

const ID = 'acme-arena'
const OWNER = pluginInstanceId(`${ID}#1`)

const plugin = {
  instanceId: OWNER,
  identity: { id: ID, name: 'Arena', version: '1.0.0', source: { kind: 'npm', specifier: `@acme.dev/${ID}@1.0.0` } },
  state: { type: 'active' },
  revision: 1,
  permissions: { ...NO_PERMISSIONS, ui: { contribute: true, phone: true } },
  injects: [],
  provides: [],
  contributions: [],
  enabled: true,
  actions: [{ id: 'stop-trading', sentence: 'Close every open position', undoable: false, audience: 'public', defaultMode: 'ask', fromNowOn: false }],
} as unknown as PluginInstance

const stopAll = {
  kind: 'command', id: 'c-stop', owner: OWNER, scope: { kind: 'global' }, name: 'stop-all', description: 'Close every open position.', action: 'stop-trading',
} as unknown as CapabilityContribution

const figures = previewStore({ ...store.getSnapshot(), theme, plugins: [...store.getSnapshot().plugins, plugin], contributions: [...store.getSnapshot().contributions, stopAll] })
figures.runCommand = async (name, _argument, owner, onAsk) => {
  if (name !== 'stop-all' || owner !== OWNER) return false
  onAsk?.({
    ask: 'preview-stop', sentence: 'Close every open position', plugin: ID, name: plugin.identity.name,
    undoable: false, expiresAt: Date.now() + 5 * 60_000,
  })
  return true
}
figures.answerCommand = async () => {}

const BLOCKS: readonly UiBlock[] = [
  { type: 'keyValue', entries: [{ label: 'Profit', value: '+4.2%' }, { label: 'Open positions', value: '12' }] },
  { type: 'progress', label: 'Day 3 of 5', fraction: 0.6, value: '60%' },
  { type: 'progress', label: 'Settling trades', fraction: null },
  { type: 'chart', kind: 'line', label: 'Profit this week', value: '+4.2%', points: [0, 0.8, 0.5, 1.9, 2.6, 3.1, 4.2].map((value) => ({ value })) },
  { type: 'chart', kind: 'bar', label: 'Trades a day', value: '38', points: [['Mon', 24], ['Tue', 31], ['Wed', 18], ['Thu', 38], ['Fri', 27]].map(([label, value]) => ({ label: label as string, value: value as number })) },
  { type: 'chart', kind: 'bar', label: 'Profit a day', value: '+1.6%', points: [['Mon', 1.2], ['Tue', -0.8], ['Wed', 0.6], ['Thu', -0.3], ['Fri', 0.9]].map(([label, value]) => ({ label: label as string, value: value as number })) },
  { type: 'table', columns: [{ key: 'name', label: 'Entrant' }, { key: 'profit', label: 'Profit', align: 'end' }], rows: [{ name: 'Jane Doe', profit: '+6.1%' }, { name: 'Acme fund', profit: '+2.4%' }] },
  { type: 'actions', actions: [{ label: 'Stop all trading', command: 'stop-all' }] },
]

const Panel = ({ blocks }: { readonly blocks: readonly UiBlock[] }) => (
  <div className="w-[380px] p-4">
    <Mount with={figures}>
      <Themed />
      <PanelOwner.Provider value={String(OWNER)}>
        <div className="flex flex-col gap-3">{blocks.map((block, index) => <Block key={index} block={block} />)}</div>
      </PanelOwner.Provider>
    </Mount>
  </div>
)

/** Presses the step's button once, so the frame shows the desk asking. */
const Asking = () => {
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const button = [...document.querySelectorAll<HTMLButtonElement>('[data-frame-id="panel-asks"] button')].find((one) => one.textContent === 'Stop all trading')
      button?.click()
    }, 50)
    return () => window.clearTimeout(timer)
  }, [])
  return <Panel blocks={[BLOCKS[BLOCKS.length - 1]!]} />
}

const installStore = previewStore({ ...store.getSnapshot(), theme })
;(installStore as unknown as { transport: { request: (method: string) => Promise<unknown> } }).transport = {
  request: async (method: string) => method === 'plugin/inspect'
    ? { id: ID, name: 'Arena', description: 'Runs a trading contest between agents.', version: '1.0.0', permissions: ['Add panels to the interface', 'Show cards on your phone'], alreadyInstalled: false, manifestDigest: 'e'.repeat(64) }
    : undefined,
}

/** The blocks alone have no App to put the theme on the page, so each frame puts it there itself. */
const Themed = () => { useTheme(); return null }

export const PanelFiguresFrames = () => {
  const scene = params.get('scene')
  const [install, setInstall] = useState(true)
  const show = (name: string) => !scene || scene === name
  return <div className="grid gap-4 bg-background p-4 text-foreground">
    {show('panel') && <Frame id="panel-figures" title="Plugin panel — progress, charts and a step's button"><Panel blocks={BLOCKS} /></Frame>}
    {show('asks') && <Frame id="panel-asks" title="The step's button asks first, in the step's own sentence"><div className="h-[300px]"><Asking /></div></Frame>}
    {show('install') && <Frame id="panel-install" title="The install sheet, for a plugin that shows cards on your phone">
      <div className="h-[520px]">
        <Mount with={installStore}><Themed />{install && <InstallPlugin source={`@acme.dev/${ID}`} onClose={() => setInstall(false)} />}</Mount>
      </div>
    </Frame>}
  </div>
}
