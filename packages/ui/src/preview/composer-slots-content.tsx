/* The fixed-slots toolbar specimens, free of the preview page's entry module: the design catalogue draws them too, and importing `./main` there would start a second app on the page. */
import { useState } from 'react'
import { runtimeId, sessionId, sessionKey, type ConfigOption, type RuntimeInfo, type Session } from '@harnessdesk/protocol'

import { AgentControl, ModeControl, ModelControl, MoreControl, PermissionControl, PlaceControl } from '../components/ComposerControls'
import { ContextUsage } from '../components/ContextUsage'
import { ComposerGap, ComposerSend, ComposerTrack, ComposerTools, Button } from '../design'
import { PaneProvider, StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot } from '../state/store'
import { previewStore } from './harness'

export const COMPOSERTRACK_CATALOG_VARIANTS = ['default'] as const
export const COMPOSERTRACK_CATALOG_SIZES = ['default'] as const
export const COMPOSERTRACK_CATALOG_STATES = ['default', 'folded-state'] as const

const PROVIDER_MODELS = [
  'Comet Contributor Edition',
  ...Array.from({ length: 28 }, (_, index) => `Comet Model ${index + 1}`),
  'Pulsar Compact 1.4 Free',
]

const optionsFor = (shape: number, live: boolean): ConfigOption[] => {
  const mode: ConfigOption = { id: 'mode', type: 'select', label: 'Mode', category: 'mode', currentValue: 'direct', choices: [{ value: 'direct', label: 'Direct' }, { value: 'plan', label: 'Plan' }] }
  const model: ConfigOption = { id: 'model', type: 'select', label: 'Model', category: 'model', currentValue: 'model-a', choices: [{ value: 'model-a', label: 'Model A' }, { value: 'model-b', label: 'Model B' }] }
  const reasoning: ConfigOption = { id: 'reasoning', type: 'select', label: 'Reasoning', category: 'thought_level', currentValue: 'standard', choices: [{ value: 'standard', label: 'Standard' }, { value: 'deep', label: 'Deep' }] }
  const permissions: ConfigOption = { id: 'permissions', type: 'select', label: 'Permissions', category: '_permissions', currentValue: 'ask', choices: [{ value: 'ask', label: 'Ask first' }, { value: 'allow', label: 'Allow' }] }
  const modelConfig: ConfigOption = { id: 'model-config', type: 'boolean', label: 'Model config', category: 'model_config' as unknown as ConfigOption['category'], currentValue: true }
  const other: ConfigOption = { id: 'other', type: 'boolean', label: 'Other option', category: 'other', currentValue: true }
  const tier: ConfigOption = { id: 'tier', type: 'select', label: 'Speed', description: 'Service tier for this model.', category: '_speed', currentValue: 'priority', choices: [{ value: 'standard', label: 'Standard' }, { value: 'priority', label: 'Priority' }] }
  const fast: ConfigOption = { id: 'fast', type: 'boolean', label: 'Fast', description: 'Quicker, and billed at a higher rate.', category: '_speed', currentValue: false }
  switch (shape) {
    case 0: return [mode, model, reasoning, permissions, other]
    case 1: return [mode, model, modelConfig, reasoning]
    case 2: return [other]
    case 4: return []
    case 5: return [{
      ...mode, category: '_permissions', description: 'Session permission mode', currentValue: 'accept-edits',
      collaboration: { planValue: 'plan', actValue: 'accept-edits' },
      choices: [{ value: 'manual', label: 'Manual' }, { value: 'accept-edits', label: 'Accept edits' }, { value: 'plan', label: 'Plan' }, { value: 'auto', label: 'Auto' }],
    }, model, reasoning]
    case 6: return [mode, model, reasoning, tier, fast, permissions, other]
    case 7:
    case 8: return [{
      ...mode, category: '_permissions', description: 'Session permission mode', currentValue: shape === 7 ? 'auto' : 'workspace-write',
      collaboration: { planValue: 'plan', actValue: 'auto' },
      choices: [{ value: 'manual', label: 'Manual' }, { value: 'workspace-write', label: 'Workspace write' }, { value: 'plan', label: 'Plan' }, { value: 'auto', label: 'Auto' }],
    }, { ...model, currentValue: 'model-g', choices: [{ value: 'model-g', label: 'Model G-6.2' }] }, { ...reasoning, currentValue: 'medium', choices: [{ value: 'medium', label: 'Medium' }] }, other]
    case 9: return [mode, permissions, other, {
      ...model,
      currentValue: live ? 'studio/29' : 'studio/0',
      choices: PROVIDER_MODELS.map((name, index) => ({ value: `studio/${index}`, label: `Example Studio / ${name}` })),
    }]
    default: return [mode, model, reasoning, permissions, other]
  }
}

const SHAPES = ['Assistant A', 'Assistant B', 'Assistant C', 'Assistant D'] as const

const SlotToolbar = ({ shape, live, extensionAction = false, contentBoxProbe = false, noFolder = false }: { shape: number; live: boolean; extensionAction?: boolean; contentBoxProbe?: boolean; noFolder?: boolean }) => {
  const name = shape === 9 ? 'Example Agent' : shape === 5 ? 'Assistant E' : shape === 6 ? 'Assistant F' : shape >= 7 ? 'Agent' : SHAPES[shape] ?? 'Assistant'
  const runtime = { id: runtimeId(`preview-${shape}`), name, capabilities: { metered: false }, presentation: { name } } as unknown as RuntimeInfo
  const key = sessionKey(runtime.id, sessionId(`composer-slots-${shape}`))
  const options = optionsFor(shape, live).map(option => contentBoxProbe && option.type === 'select' && ['mode', '_permissions'].includes(option.category ?? '')
    ? { ...option, choices: option.choices.map(choice => choice.value === option.currentValue
      ? { ...choice, label: option.category === 'mode' ? 'Direct conversation mode' : 'Ask before editing the workspace' } : choice) }
    : option)
  const session = {
    id: sessionId(`composer-slots-${shape}`), runtime: runtime.id, cwd: '/workspace', status: { type: 'idle' },
    createdAt: 0, updatedAt: 0, turns: [], itemsLoaded: true, options,
  } as unknown as Session
  const workspace = shape === 9 ? { path: '/project-1', name: 'project-1' }
    : contentBoxProbe ? { path: '/workspace/project-with-a-detailed-folder-name', name: 'project-with-a-detailed-folder-name' }
      : { path: '/workspace', name: 'Workspace' }
  const snapshot: AppSnapshot = {
    ...emptySnapshot(), runtimes: [runtime], activeRuntime: runtime.id,
    ...(live ? { sessions: new Map([[key, session]]), activeSessionKey: key } : { draftOptions: options }),
    workspace: noFolder ? null : { ...workspace, lastOpenedAt: 0 },
    ...(shape === 9 ? { draftPlace: { kind: 'worktree', root: workspace.path, name: workspace.name } } : {}),
  }
  const state = previewStore(snapshot)
  const toolbar = (
    <ComposerTools className="w-full min-w-0" data-composer-layout={live ? 'live' : 'draft'}>
      <ComposerTrack name="add"><Button variant="ghost" size="sm" aria-label="Add" title="Add">+</Button></ComposerTrack>
      <PlaceControl onChooseProject={noFolder || shape === 9 ? () => {} : undefined} />
      <AgentControl />
      <PermissionControl />
      <ModeControl />
      <ComposerTrack name="extension">{extensionAction && <Button variant="ghost" size="sm" title="Plugin action" aria-label="Plugin action">◇</Button>}</ComposerTrack>
      <ComposerGap />
      <MoreControl />
      <ContextUsage />
      <ModelControl />
      <ComposerTrack name="send"><ComposerSend aria-label="Send" title="Send"><span aria-hidden>↑</span></ComposerSend></ComposerTrack>
    </ComposerTools>
  )
  return (
    <StoreProvider store={state}>
      <PaneProvider scope={{ paneId: `composer-slots-${shape}` as never, view: { kind: 'conversation', session: key } as never, sessionKey: key }}>
        {toolbar}
      </PaneProvider>
    </StoreProvider>
  )
}

const LayoutSwitchCase = () => {
  const [live, setLive] = useState(false)
  return (
    <section data-layout-switch-case>
      <Button variant="outline" size="sm" data-layout-switch onClick={() => setLive((current) => !current)}>
        Switch to {live ? 'draft' : 'live'}
      </Button>
      <div className="w-(--hd-composer-slots-preview-narrow) max-w-full">
        <SlotToolbar shape={0} live={live} />
      </div>
    </section>
  )
}

const ExtensionWidthCase = () => (
  <section data-extension-width-case className="grid w-(--hd-composer-slots-preview-narrow) max-w-full gap-1">
    <h3 className="text-sm font-medium">Extension — empty and populated</h3>
    <SlotToolbar shape={0} live={false} />
    <SlotToolbar shape={0} live={false} extensionAction />
  </section>
)

const ComposerWidthExtensionCase = () => (
  <section data-composer-width-extension-case className="grid w-(--hd-column) max-w-full">
    <SlotToolbar shape={0} live={false} extensionAction contentBoxProbe />
  </section>
)

/*
 * A new conversation with no folder yet, its controls wearing long words, in
 * the composer widths a 1024, 900 and 800px window gives it. "No folder" is
 * the word that yields: it has to shorten inside its own button, never run
 * under the agent beside it (blind test round 9, at 125% text size).
 */
export const NO_FOLDER_WIDTHS = [704, 600, 500] as const
const NoFolderCase = () => (
  <section data-no-folder-case className="grid gap-1">
    <h3 className="text-sm font-medium">No folder yet — long words, narrowing</h3>
    {NO_FOLDER_WIDTHS.map(width => (
      <div key={width} data-no-folder-width={width} className="grid gap-1 max-w-full" style={{ width }}>
        <SlotToolbar shape={0} live={false} contentBoxProbe noFolder />
        <SlotToolbar shape={0} live contentBoxProbe noFolder />
      </div>
    ))}
  </section>
)

/*
 * A new conversation at the composer width of a 1280px window with the side
 * panel open, the window a blind tester used (round 23): the chip showed its
 * shield alone there. A short level reads "Permissions Auto"; a long one
 * keeps its value. The agent keeps its name in both.
 */
export const WINDOW_1280_COMPOSER = 672
const Window1280Case = () => (
  <section data-window-1280-case className="grid gap-1 max-w-full" style={{ width: WINDOW_1280_COMPOSER }}>
    <h3 className="text-sm font-medium">A 1280px window with its side panel — new conversation</h3>
    <SlotToolbar shape={7} live={false} noFolder />
    <SlotToolbar shape={8} live={false} noFolder />
  </section>
)

const ProviderModelsCase = () => (
  <section data-provider-models-case className="grid max-w-full gap-1" style={{ width: WINDOW_1280_COMPOSER }}>
    <h3 className="text-sm font-medium">Models with a shared provider</h3>
    <SlotToolbar shape={9} live={false} />
    <div className="w-(--hd-composer-slots-preview-narrow) max-w-full">
      <SlotToolbar shape={9} live />
    </div>
  </section>
)

const EmptyMoreCase = () => (
  <section data-empty-more-case className="grid w-(--hd-composer-slots-preview-narrow) max-w-full gap-1">
    <h3 className="text-sm font-medium">Empty slots</h3>
    <span className="text-xs text-(--hd-muted-foreground)">More — no options · Extension — no actions · Context — No usage yet</span>
    <SlotToolbar shape={4} live={false} />
  </section>
)

const widths = [
  { name: 'composer', width: 'var(--hd-column)' },
  { name: '560', width: 'var(--hd-composer-slots-preview-narrow)' },
  { name: '360', width: 'var(--hd-composer-slots-preview-tight)' },
  { name: '320', width: 320 },
] as const

export const ComposerSlotsContent = () => (
    <div className="grid gap-4 p-4" data-composer-slots-preview>
      {widths.map(({ name, width }) => (
        <section key={name} className="grid gap-2">
          <h3 className="text-sm font-medium">{name === 'composer' ? 'Composer width' : `${name}px`}</h3>
          <div
            data-composer-width={name}
            className="grid min-w-0 gap-2 max-w-(--hd-column)"
            style={{ width }}
          >
            {SHAPES.map((shapeName, shape) => (
              <section key={shapeName} data-composer-shape={shapeName} className="grid min-w-0 gap-1">
                <h4 className="text-sm font-medium">{shapeName}</h4>
                <div className="grid gap-1">
                  <span className="text-xs text-(--hd-muted-foreground)">Draft</span>
                  <SlotToolbar shape={shape} live={false} />
                  <span className="text-xs text-(--hd-muted-foreground)">Live</span>
                  <SlotToolbar shape={shape} live />
                </div>
              </section>
            ))}
          </div>
        </section>
      ))}
      <LayoutSwitchCase />
      <section className="grid grid-cols-2 min-w-0 gap-2">
        {([false, true] as const).map(live => (
          <section key={String(live)} data-permission-mode-case={live ? 'live' : 'draft'} className="grid min-w-0 gap-1">
            <h3 className="text-sm font-medium">Permission mode — {live ? 'Live' : 'Draft'}</h3>
            <div className="w-(--hd-column) max-w-full">
              <SlotToolbar shape={5} live={live} />
            </div>
          </section>
        ))}
      </section>
      <section data-speed-case className="grid w-(--hd-column) max-w-full gap-1">
        <h3 className="text-sm font-medium">A faster lane — in the model menu, named while in use</h3>
        <SlotToolbar shape={6} live />
      </section>
      <ExtensionWidthCase />
      <ComposerWidthExtensionCase />
      <EmptyMoreCase />
      <NoFolderCase />
      <Window1280Case />
      <ProviderModelsCase />
    </div>
)
