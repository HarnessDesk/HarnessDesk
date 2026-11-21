import { runtimeId, sessionBrowserProfile, type ConfigOption, type RuntimeInfo } from '@harnessdesk/protocol'

import { BrowserPane } from '../components/BrowserPane'
import { ModelControl } from '../components/ComposerControls'
import { Markdown } from '../components/Markdown'
import { ComposerGap, ComposerTools } from '../design'
import { MountProvider } from '../panels/mount'
import { browserView } from '../state/layout'
import { Frame } from './main'
import { Mount, previewStore } from './harness'

/*
 * Three small surfaces a single web-app task passes through, each with the
 * shape that went wrong (#2294, #2295, #2296): an answer's table with a
 * narrow column, an agent that names its models by route, and a browser tab
 * a conversation owns, seen between that conversation's turns.
 */

const TABLE = `The three reports, and what each one was:

| Report | Cause | Fix |
| --- | --- | --- |
| Total shows NaN | One price was stored as the string "$12.50", so adding it to numbers produced NaN | Store the price as a number |
| Remove does nothing | The button's id arrives from the DOM as a string and was compared strictly with a numeric id | Compare ids as numbers |
| SAVE10 does nothing | The coupon table is keyed in lower case and the code was looked up as typed | Normalise the code before the lookup |
`

const routed = (name: string): RuntimeInfo => ({
  id: runtimeId('preview-routed'),
  name,
  capabilities: { pluginTools: true },
  presentation: { name },
}) as unknown as RuntimeInfo

const agent = routed('Delta')
const models: ConfigOption = {
  id: 'model', label: 'Model', category: 'model', type: 'select', currentValue: 'go/kestrel-3-pro',
  choices: [
    { value: 'go/heron-4-pro', label: 'go/Heron 4 Pro' },
    { value: 'go/ibis-5.3', label: 'go/Ibis-5.3' },
    { value: 'go/kestrel-3-pro', label: 'go/Kestrel 3 Pro' },
    { value: 'go/plover-m3', label: 'go/Plover-M3' },
  ],
}
const effort: ConfigOption = {
  id: 'effort', label: 'Effort', category: 'thought_level', type: 'select', currentValue: 'default',
  choices: [{ value: 'default', label: 'Default' }, { value: 'high', label: 'High' }, { value: 'max', label: 'Max' }],
}
const modelStore = previewStore({ runtimes: [agent], activeRuntime: agent.id, activeSessionKey: null, draftOptions: [models, effort] })

/* No turn running and no other conversation beside it: the tab's own profile
   is the only thing that can name who drives it. */
const browserStore = previewStore({ runtimes: [agent], activeRuntime: agent.id, activeSessionKey: null })
const PAGE = `data:text/html,${encodeURIComponent('<!doctype html><meta charset="utf-8"><title>Corner Shop</title><body style="font:14px sans-serif;padding:2rem;color:#333"><h1 style="font-size:20px">Corner Shop</h1><p>Total: $0.00</p></body>')}`

export const TurnPolishFrames = () => (
  <div className="grid gap-4 p-4">
    <Frame id="turn-polish-table" title="Answer — a table with a narrow column keeps its words whole">
      <div className="w-[460px] p-4">
        <Mount><Markdown text={TABLE} /></Mount>
      </div>
    </Frame>
    <Frame id="turn-polish-model" title="Composer — models named by route, said once; a default effort says nothing">
      <div className="flex h-[300px] w-[560px] items-end p-4">
        <Mount with={modelStore}>
          <ComposerTools className="w-full min-w-0" data-composer-layout="draft"><ComposerGap /><ModelControl /></ComposerTools>
        </Mount>
      </div>
    </Frame>
    <Frame id="turn-polish-browser" title="Browser — a tab its conversation owns, between turns">
      <div className="h-[260px]">
        <Mount with={browserStore}>
          <MountProvider scope={{ area: 'main', id: 'panel-browser-owned', view: browserView(PAGE, sessionBrowserProfile(agent.id, 'preview-s1')) }}>
            <BrowserPane />
          </MountProvider>
        </Mount>
      </div>
    </Frame>
  </div>
)
