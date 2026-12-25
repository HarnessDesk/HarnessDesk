import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { sessionId, sessionKey, type ConfigOption, type RuntimeInfo, type Session } from '@harnessdesk/protocol'

import foundationTokens from '../design/foundation/tokens.css?raw'
import { PaneProvider, StoreProvider } from '../state/context'
import { ComposerGap, ComposerTools } from '../design'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { ModeControl, ModelControl, PermissionControl } from './ComposerControls'

/**
 * The composer's controls as the toolbar narrows.
 *
 * Controls fold one at a time in the shared order. The fake observer gives
 * the toolbar its measured width; token values and the toolbar gap model the
 * foundation styles that jsdom does not load.
 *
 * jsdom lays nothing out, so the toolbar is as wide as this file says.
 */

vi.mock('../design', async (importOriginal) => ({ ...(await importOriginal<typeof import('../design')>()), Button: () => null, Dialog: () => null }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let width = 1000
const watching = new Set<Measured>()
const tokenValue = (name: string): number => {
  const matches = [...foundationTokens.matchAll(new RegExp(`${name}:\\s*([^;]+);`, 'g'))]
  const match = /-wide$|-folded$/.test(name) ? matches.at(-1) : matches[0]
  if (!match) throw new Error(`Missing token ${name}`)
  const value = match[1]!.trim()
  const reference = value.match(/^var\((--[\w-]+)\)$/)
  return reference ? tokenValue(reference[1]!) : Number.parseFloat(value)
}
const wideTracks = ['add', 'work-in', 'agent', 'permissions', 'mode', 'extension', 'more', 'context', 'model', 'send']
/**
 * The stages the toolbar folds in: words first, then chevrons, Model last.
 * In both the agent's name outlasts the mode's word: in a new conversation it
 * is the choice being made, and in a running one it is the way to another
 * agent (blind test round 25).
 */
const foldStages = {
  live: [
    ['more', 'folded'], ['permissions', 'fitted'],
    ['context', 'folded'], ['more', 'tight'], ['context', 'tight'],
    ['agent', 'fitted'], ['mode', 'folded'], ['mode', 'tight'],
    ['permissions', 'folded'], ['agent', 'folded'],
    ['permissions', 'tight'], ['agent', 'tight'], ['model', 'folded'], ['model', 'tight'],
  ],
  draft: [
    ['more', 'folded'], ['context', 'folded'],
    ['more', 'tight'], ['context', 'tight'],
    ['mode', 'folded'], ['mode', 'tight'],
    ['model', 'fitted'], ['agent', 'fitted'], ['permissions', 'fitted'],
    ['permissions', 'folded'], ['agent', 'folded'],
    ['permissions', 'tight'], ['agent', 'tight'], ['model', 'folded'], ['model', 'tight'],
  ],
} as const
const toolbarGap = tokenValue('--hd-space-1-5')
const wideToken = (track: string): string =>
  `--hd-composer-track-${track}${['permissions', 'mode', 'context'].includes(track) ? '-wide' : ''}`
/** The narrowest width at which `target` still keeps its `size` stage unapplied. */
const foldThreshold = (target: string, size: 'folded' | 'tight' = 'folded', without: readonly string[] = [], layout: 'draft' | 'live' = 'draft'): number => {
  const tracks = wideTracks.filter((track) => !without.includes(track))
  const widths = new Map(tracks.map((track) => [
    track,
    tokenValue(wideToken(track)),
  ]))
  widths.set('extension', tokenValue('--hd-composer-track-extension-empty'))
  const gaps = tracks.length * toolbarGap
  for (const [track, stage] of foldStages[layout]) {
    const threshold = [...widths.values()].reduce((sum, one) => sum + one, gaps)
    if (track === target && stage === size) return threshold
    // jsdom draws no words, so a fitted model keeps the place it had.
    if (stage === 'fitted') continue
    if (widths.has(track)) widths.set(track, tokenValue(`--hd-composer-track-${track}-${stage}`))
  }
  throw new Error(`No fold step for ${target}`)
}

/* Reports the width when it starts watching, and again whenever `resize` says
   the toolbar moved — the two moments a real observer speaks. */
class Measured {
  constructor(private readonly report: ResizeObserverCallback) {}
  observe(): void {
    watching.add(this)
    this.tell()
  }
  tell(): void {
    this.report([{ contentRect: { width } } as ResizeObserverEntry], this as unknown as ResizeObserver)
  }
  unobserve(): void {}
  disconnect(): void {
    watching.delete(this)
  }
}

const resize = (to: number): void => {
  width = to
  act(() => {
    for (const observer of watching) observer.tell()
  })
}

let container: HTMLDivElement
let root: Root
let testStore: AppStore

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', Measured)
  const trackTokens = new Set([...foundationTokens.matchAll(/(--hd-composer-track-[\w-]+):/g)].map(([, token]) => token!))
  for (const token of trackTokens) {
    document.body.style.setProperty(token, `${tokenValue(token)}px`)
  }
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.body.removeAttribute('style')
  vi.unstubAllGlobals()
})

const agent: RuntimeInfo = {
  id: 'agent',
  name: 'Agent',
  capabilities: {},
  presentation: { name: 'Agent' },
} as unknown as RuntimeInfo

const options: readonly ConfigOption[] = [
  {
    id: 'model',
    label: 'Model',
    category: 'model',
    type: 'select',
    currentValue: 'small',
    choices: [
      { value: 'small', label: 'Small' },
      { value: 'large', label: 'Large' },
    ],
  },
  {
    id: 'effort',
    label: 'Reasoning',
    category: 'thought_level',
    type: 'select',
    currentValue: 'medium',
    choices: [
      { value: 'low', label: 'low' },
      { value: 'medium', label: 'medium' },
    ],
  },
  {
    id: 'approval',
    label: 'Approval',
    category: '_permissions',
    type: 'select',
    currentValue: 'ask',
    choices: [
      { value: 'ask', label: 'Ask first' },
      { value: 'auto', label: 'Auto' },
    ],
  },
  {
    id: 'auto_approve',
    label: 'Auto-approve tools',
    category: '_permissions',
    type: 'boolean',
    currentValue: false,
  },
  {
    id: 'mode',
    label: 'Mode',
    description: 'How the agent works',
    category: 'mode',
    type: 'select',
    currentValue: 'default',
    choices: [{ value: 'default', label: 'Default' }],
  },
] as unknown as readonly ConfigOption[]

const draw = (at: number, layout: 'draft' | 'live' = 'draft', populatedExtension = false, declaredOptions = options): void => {
  width = at
  const key = sessionKey(agent.id, sessionId('narrow-test'))
  const liveSession = {
    id: sessionId('narrow-test'), runtime: agent.id, cwd: '/repo', status: { type: 'idle' },
    createdAt: 1, updatedAt: 1, turns: [], itemsLoaded: true, options: declaredOptions,
  } as unknown as Session
  let snapshot: AppSnapshot = {
    ...emptySnapshot(),
    status: 'open',
    runtimes: [agent],
    activeRuntime: agent.id,
    draftOptions: declaredOptions,
    ...(layout === 'live' ? { activeSessionKey: key, sessions: new Map([[key, liveSession]]) } : {}),
  }
  const listeners = new Set<() => void>()
  testStore = {
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    getSnapshot: () => snapshot,
    setOption: vi.fn(async (id: string, value: string) => {
      snapshot = { ...snapshot, draftOptions: snapshot.draftOptions!.map((option) => option.id === id ? { ...option, currentValue: value } as ConfigOption : option) }
      for (const listener of listeners) listener()
    }),
  } as unknown as AppStore
  const toolbar = (
    <ComposerTools data-composer-layout={layout} style={{ gap: `${toolbarGap}px` }}>
      <PermissionControl />
      <ModeControl />
      <span data-composer-track="extension">{populatedExtension ? '◇' : null}</span>
      <ComposerGap />
      <ModelControl />
      <div data-composer-track="send" />
    </ComposerTools>
  )
  act(() => {
    root.render(
      <StoreProvider store={testStore}>
        <PaneProvider scope={{ paneId: 'narrow-test', view: { kind: 'conversation', session: key }, sessionKey: layout === 'live' ? key : null }}>
          {toolbar}
        </PaneProvider>
      </StoreProvider>,
    )
  })
  const toolbarNode = container.querySelector<HTMLElement>('[data-slot="composer-tools"]')
  if (!toolbarNode) throw new Error('no composer toolbar')
  toolbarNode.getBoundingClientRect = () => ({ width } as DOMRect)
  toolbarNode.querySelector<HTMLElement>('[data-composer-track="send"]')!.getBoundingClientRect =
    () => ({ width: tokenValue('--hd-composer-send-size') } as DOMRect)
  resize(at)
}

const triggers = (): HTMLButtonElement[] => [
  ...container.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="dialog"]'),
]
const model = (): HTMLButtonElement => {
  const found = triggers().find((trigger) => /model and reasoning/i.test(trigger.title))
  if (!found) throw new Error('no model control')
  return found
}

const click = (element: Element): void => {
  act(() => element.dispatchEvent(new MouseEvent('click', { bubbles: true })))
}

it('says the model, and how hard it thinks, when the toolbar has the room', () => {
  draw(700)
  expect(model().textContent).toContain('Small')
  expect(model().textContent).toContain('medium')
  expect(model().title).toBe('Small · medium · Model and reasoning')
})

it('keeps the model name and disclosure after the other controls have folded', () => {
  draw(500)
  expect(triggers()).toHaveLength(2)
  expect(model().textContent?.trim()).toBe('Small')
  expect(model().title).toBe('Small · medium · Model and reasoning')
  expect(model().getAttribute('aria-label')).toBe('Small medium')

  resize(foldThreshold('model', 'tight') - 1)
  expect(model().textContent?.trim()).toBe('Small')
  expect(model().querySelector('svg')).not.toBeNull()
  expect(model().title).toBe('Small · medium · Model and reasoning')
  expect(model().getAttribute('aria-label')).toBe('Small medium')
})

/** The computed track sums are boundaries, so cover both sides of each one. */
it('folds Permissions and then Model at the sums of their preceding tracks', () => {
  const permissionsAt = foldThreshold('permissions')
  const modelAt = foldThreshold('model')
  draw(permissionsAt + 1)
  expect(triggers()).toHaveLength(2)
  expect(model().textContent).toContain('Small')
  expect(triggers().find((trigger) => /what the runtime may do/i.test(trigger.title))?.textContent).toContain('Ask first')

  resize(permissionsAt - 1)
  expect(model().textContent).toContain('Small')
  expect(triggers().find((trigger) => /what the runtime may do/i.test(trigger.title))?.textContent?.trim()).toBe('')

  resize(permissionsAt)
  expect(model().textContent).toContain('Small')
  resize(modelAt)
  expect(model().textContent).toContain('Small')
  resize(modelAt - 1)
  expect(model().textContent?.trim()).toBe('Small')
  expect(model().title).toBe('Small · medium · Model and reasoning')

  // The step moves back when the toolbar widens again.
  resize(modelAt)
  expect(model().textContent).toContain('Small')
})

it('recomputes fold steps when one toolbar switches between draft and live at a fixed width', () => {
  // The draft carries the work-in track; live does not, so the same width
  // hides the model’s qualifiers in one and keeps them in the other.
  const at = foldThreshold('model') - 1
  draw(at, 'draft')
  expect(model().textContent?.trim()).toBe('Small')

  draw(at, 'live')
  expect(model().textContent).toContain('medium')

  draw(at, 'draft')
  expect(model().textContent?.trim()).toBe('Small')
})

it('drops the other chips’ chevrons before the model gives up its name', () => {
  const at = foldThreshold('model') + 1
  draw(at)
  const mode = container.querySelector<HTMLElement>('[data-composer-track="mode"]')!
  expect(mode.hasAttribute('data-tight')).toBe(true)
  expect(model().textContent).toContain('Small')
  resize(foldThreshold('mode', 'tight') + 1)
  expect(mode.hasAttribute('data-folded')).toBe(true)
  expect(mode.hasAttribute('data-tight')).toBe(false)
})

it('keeps a chosen permission label in the draft at a width with no collaboration track', async () => {
  const mode: ConfigOption = {
    id: 'mode', label: 'Mode', category: '_permissions', type: 'select',
    currentValue: 'default', choices: [{ value: 'default', label: 'Manual' }, { value: 'acceptEdits', label: 'Accept edits' }],
  }
  draw(1000, 'draft', false, [...options.filter((option) => option.category !== '_permissions' && option.category !== 'mode'), mode])
  const track = () => container.querySelector<HTMLElement>('[data-composer-track="permissions"]')!
  click(track().querySelector('button')!)
  const acceptEdits = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((row) => row.textContent?.includes('Accept edits'))!
  await act(async () => { acceptEdits.click() })
  expect(testStore.setOption).toHaveBeenCalledWith('mode', 'acceptEdits')
  expect(track().querySelector('button')?.textContent).toContain('Accept edits')
  expect(track().hasAttribute('data-folded')).toBe(false)
  expect(container.querySelector('[data-composer-track="mode"]')).toBeNull()
  const modelAt = foldThreshold('model', 'folded', ['mode'])
  resize(modelAt)
  expect(model().textContent).toContain('Small')
  resize(modelAt - 1)
  expect(model().textContent?.trim()).toBe('Small')
  const allFoldedAt = foldThreshold('model', 'tight', ['mode'])
  resize(allFoldedAt)
  expect(container.querySelector('[data-composer-track="model"]')?.hasAttribute('data-tight')).toBe(false)
  resize(allFoldedAt - 1)
  expect(container.querySelector('[data-composer-track="model"]')?.hasAttribute('data-tight')).toBe(true)
})

// In a running conversation the agent's name outlasts the mode's word (blind
// test round 25): the mode keeps its fact whole until that step, then keeps
// its mark with the fact on hover.
it('keeps the selected Mode fact whole in a live toolbar until the mode is the chip that folds', () => {
  const at = foldThreshold('mode', 'folded', ['work-in'], 'live')
  draw(at, 'live')
  const track = (): HTMLElement => container.querySelector<HTMLElement>('[data-composer-track="mode"]')!
  expect(track().querySelector('[data-slot="composer-fact"] > span:not(.sr-only)')?.textContent).toBe('Default')
  resize(at - 1)
  expect(track().hasAttribute('data-folded')).toBe(true)
  expect(track().querySelector<HTMLElement>('[data-slot="composer-fact"]')?.title).toBe('Collaboration mode: Default')
})

it('counts the declared turn actions even when the corner only shows one coin', () => {
  const at = foldThreshold('mode', 'folded', ['work-in'], 'live')
  const mode = () => container.querySelector('[data-composer-track="mode"]')!
  draw(at, 'live')
  expect(mode().hasAttribute('data-folded')).toBe(false)

  const corner = container.querySelector<HTMLElement>('[data-composer-track="send"]')!
  const turnWidth = 96
  corner.setAttribute('data-count-turn-actions', '')
  // Supply the computed length that the browser's registered property resolves.
  corner.style.setProperty('--composer-turn-actions-width', `${turnWidth}px`)
  resize(at)
  expect(mode().hasAttribute('data-folded')).toBe(true)
  corner.getBoundingClientRect = () => ({ width: turnWidth } as DOMRect)
  resize(at)
  expect(mode().hasAttribute('data-folded')).toBe(true)

  const atWithTurnActions = at + turnWidth - tokenValue('--hd-composer-track-send')
  resize(atWithTurnActions)
  expect(mode().hasAttribute('data-folded')).toBe(false)
  corner.getBoundingClientRect = () => ({ width: turnWidth + 4 } as DOMRect)
  resize(atWithTurnActions)
  expect(mode().hasAttribute('data-folded')).toBe(true)
})

it('uses the Mode mark instead of a clipped initial after the fact folds', () => {
  draw(300)
  const track = container.querySelector<HTMLElement>('[data-composer-track="mode"]')
  const chip = track?.querySelector<HTMLElement>('[data-slot="composer-fact"]')
  expect(track?.hasAttribute('data-folded')).toBe(true)
  if (chip) {
    expect(chip.title).toBe('Collaboration mode: Default')
    expect(chip.querySelector('svg')).not.toBeNull()
    expect(chip.querySelector('.sr-only')?.textContent).toBe('Default')
  }
})

it('keeps a conversation’s single Mode as its mark once the chip is tight, never nothing', () => {
  draw(160, 'live')
  const track = container.querySelector<HTMLElement>('[data-composer-track="mode"]')
  expect(track?.hasAttribute('data-tight')).toBe(true)
  const chip = track?.querySelector<HTMLElement>('[data-slot="composer-fact"]')
  expect(chip?.title).toBe('Collaboration mode: Default')
  expect(chip?.querySelector('svg')).not.toBeNull()
  expect(chip?.querySelector('.sr-only')?.textContent).toBe('Default')
  expect(chip?.querySelector('span:not(.sr-only)')).toBeNull()
})

it('leaves a new conversation’s single Mode out at the tightest width', () => {
  draw(160)
  const track = container.querySelector<HTMLElement>('[data-composer-track="mode"]')
  expect(track?.hasAttribute('data-tight')).toBe(true)
  expect(track?.querySelector('[data-slot="chip"]')).toBeNull()
})

it('reserves the populated Extension track width even when the track is empty', () => {
  // A text-only extension has no element child, so both read as the empty
  // track and fold the model at the same width.
  const at = foldThreshold('model') - 1
  draw(at, 'draft', false)
  const emptyFolded = container.querySelector('[data-composer-track="model"]')?.hasAttribute('data-folded')
  draw(at, 'draft', true)
  const populatedFolded = container.querySelector('[data-composer-track="model"]')?.hasAttribute('data-folded')
  expect(emptyFolded).toBe(true)
  expect(populatedFolded).toBe(true)
})

/**
 * Above the fold nobody is the exception either — in the other direction.
 * The model says its name and so does its neighbour; they fold together only
 * after the selected choice values have had their room.
 */
it('keeps every control’s words, the model’s among them, while there is room', () => {
  draw(720)
  expect(triggers()).toHaveLength(2)
  for (const trigger of triggers()) expect(trigger.textContent?.trim()).not.toBe('')
  const permission = triggers().find((trigger) => /what the runtime may do/i.test(trigger.title))
  expect(permission?.textContent).toContain('Ask first')
  expect(model().textContent).toContain('Small')
})

it('puts boolean auto-approval in the permission control', () => {
  draw(700, 'live')
  const permission = triggers().find((trigger) => /what the runtime may do/i.test(trigger.title))
  expect(permission).toBeDefined()
  click(permission!)

  const toggle = [...document.querySelectorAll<HTMLButtonElement>('[role="switch"]')].find((button) =>
    button.textContent?.includes('Auto-approve tools'),
  )
  expect(toggle).toBeDefined()
  click(toggle!)
  expect(testStore.setOption).toHaveBeenCalledWith('auto_approve', true, sessionKey(agent.id, sessionId('narrow-test')))
})

it('keeps the model chevron at a phone’s width', () => {
  // The first chevron to go is the permission level's, before the model's words.
  draw(foldThreshold('permissions', 'tight'))
  expect(triggers()).toHaveLength(2)
  const glyphs = (): number[] => triggers().map((trigger) => trigger.querySelectorAll('svg').length)
  // A mark and a chevron each.
  expect(glyphs()).toEqual([2, 2])

  resize(300)
  expect(glyphs()).toEqual([1, 1])
  expect(model().textContent?.trim()).toBe('Small')
  expect(model().title).toBe('Small · medium · Model and reasoning')

  // A 360px box leaves 342px inside the toolbar after its padding. All folded
  // tracks still need the tight token there, but the model keeps its caret.
  resize(342)
  expect(glyphs()).toEqual([1, 1])
  expect(model().textContent?.trim()).toBe('Small')

  // And back, as the window widens again.
  resize(700)
  expect(glyphs()).toEqual([2, 2])
  expect(model().textContent).toContain('Small')
})

it('centres tight controls without letting their glyphs shrink', () => {
  draw(342)

  for (const trigger of triggers()) {
    expect(trigger.className).toContain('px-0')
    expect(trigger.className).toContain('justify-center')
    expect(trigger.className).toContain('[&_svg]:shrink-0')
  }
})

it('declares selected-value aliases where their target token is defined', () => {
  const blocks = [...foundationTokens.matchAll(/([^{}]+)\{([^{}]+)\}/g)]
  for (const name of ['--hd-composer-track-context-wide', '--hd-composer-track-context-folded', '--hd-composer-track-context-tight']) {
    const block = blocks.filter(([, , content]) => content!.includes(name + ':')).at(-1)!
    const selector = block[1]!.replace(/\/\*[\s\S]*?\*\//g, '').trim()
    expect(selector).toBe('body')
  }
})

it('uses the measured width of a content-sized model before folding draft labels', () => {
  draw(1000)
  const modelTrack = container.querySelector<HTMLElement>('[data-composer-track="model"]')!
  modelTrack.getBoundingClientRect = () => ({ width: 80 } as DOMRect)
  resize(1000)
  resize(foldThreshold('mode') - 1)
  expect(container.querySelector('[data-composer-track="mode"]')?.hasAttribute('data-folded')).toBe(false)
})

it('in a new conversation, gives up the model\'s spare place before any name folds', () => {
  draw(1000)
  const modelTrack = container.querySelector<HTMLElement>('[data-composer-track="model"]')!
  modelTrack.getBoundingClientRect = () => ({ width: 160 } as DOMRect)
  const words = vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue({ width: 60 } as DOMRect)
  try {
    resize(1000)
    const firstWidth = (attribute: string): number => {
      for (let at = 1000; at > 200; at -= 1) {
        resize(at)
        if (modelTrack.hasAttribute(attribute)) return at
      }
      throw new Error(`the model never took ${attribute}`)
    }
    const fitted = firstWidth('data-fitted')
    resize(1000)
    const folded = firstWidth('data-folded')
    // The agent's name (112 to 48) folds between the two, so the model keeps
    // its words for its own 100 spare pixels plus the agent's 64.
    expect(fitted - folded).toBeGreaterThanOrEqual(100)
    resize(fitted)
    expect(modelTrack.hasAttribute('data-folded')).toBe(false)
    expect(modelTrack.textContent).toMatch(/\w/)
  } finally {
    words.mockRestore()
  }
})

it('counts a model name that grew while the model was fitted, instead of taking the room from the folder', () => {
  const folds = (grows: boolean): string => {
    draw(1000)
    const modelTrack = container.querySelector<HTMLElement>('[data-composer-track="model"]')!
    let words = 0
    const says = (to: number): void => {
      words = to
      const box = (): DOMRect => ({ left: 0, right: words, width: words } as DOMRect)
      modelTrack.getBoundingClientRect = box
      model().getBoundingClientRect = box
    }
    const place = tokenValue('--hd-composer-track-model')
    says(grows ? place : place + 24)
    resize(1000)
    // Narrow enough that the model is fitted, wide enough for the shorter
    // name to leave the permission chip its chevron.
    resize(foldThreshold('permissions', 'tight'))
    expect(modelTrack.hasAttribute('data-fitted')).toBe(true)
    says(place + 24)
    resize(width)
    return [...container.querySelectorAll<HTMLElement>('[data-composer-track]')]
      .map((track) => `${track.dataset.composerTrack}:${track.hasAttribute('data-tight') ? 'tight' : track.hasAttribute('data-folded') ? 'folded' : ''}`)
      .join(' ')
  }
  const longFromTheStart = folds(false)
  expect(longFromTheStart).toContain('permissions:tight')
  expect(folds(true)).toBe(longFromTheStart)
})
