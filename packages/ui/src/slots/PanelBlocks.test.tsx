import { MountProvider } from '../panels/mount'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { EditorView } from '@codemirror/view'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { sessionKey, type CapabilityContribution, type PhoneCardAsk, type RuntimeId, type SessionId, type UiBlock, type UiSlot } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { installPanelComponent } from './PanelBlocks'
import { resolveComponent, Slot } from './registry'

/**
 * The block vocabulary, through the DOM.
 *
 * What these hold is the boundary, not the pixels. A plugin hands over JSON
 * and gets back a rendered panel; the things that must stay true are that no
 * part of that JSON can become behaviour, that every interaction leaves as a
 * *named command* through the store, and that a plugin sending something
 * slightly wrong — a row missing a cell, a decoration past the end of the
 * file, `editable` with nothing to save to — degrades instead of throwing
 * inside the render tree.
 *
 * Synchronous renders of lazy code blocks see their Suspense fallback.
 * Editing tests wait for the editor so they can exercise its draft.
 */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

const runCommand = vi.fn()
const commandRequest = vi.fn<(name: string, argument: string, owner?: string) => PhoneCardAsk | undefined>()
const answerCommand = vi.fn()


beforeEach(() => {
  // jsdom has no media queries, and both `markdown` and `code` reach the
  // theme to pick their highlighting. The OS is light here; which face is
  // chosen is `theme.test.tsx`'s subject, not this file's.
  ;(window as { matchMedia?: unknown }).matchMedia = (query: string) =>
    ({
      media: query,
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }) as unknown as MediaQueryList
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  runCommand.mockReset()
  commandRequest.mockReset()
  answerCommand.mockReset()
  setListPrefs.mockReset()
  installPanelComponent()
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const setListPrefs = vi.fn()

/** Changes the snapshot the mounted panel reads, as the store does when the host says something moved. */
let changeSnapshot: (change: Partial<AppSnapshot>) => void = () => {}

const mount = (
  blocks: readonly UiBlock[],
  title?: string,
  options: { owner?: string; label?: string; id?: string; collapsed?: string[]; inTool?: boolean; snapshot?: Partial<AppSnapshot> } = {},
): void => {
  let snapshot: AppSnapshot = {
    ...emptySnapshot(),
    listPrefs: { ...emptySnapshot().listPrefs, panelsCollapsed: options.collapsed ?? [] },
    ...options.snapshot,
  }
  const listeners = new Set<() => void>()
  changeSnapshot = (change) => {
    snapshot = { ...snapshot, ...change }
    act(() => { for (const listener of listeners) listener() })
  }
  const store = {
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    getSnapshot: () => snapshot,
    runCommand: (name: string, argument: string, owner?: string, onAsk?: (ask: PhoneCardAsk) => void) => {
      const ask = commandRequest(name, argument, owner)
      if (ask) onAsk?.(ask)
      else runCommand(name, argument, owner)
    },
    answerCommand: (ask: string, yes: boolean) => {
      answerCommand(ask, yes)
      if (yes) {
        const request = commandRequest.mock.calls.at(-1)!
        runCommand(...request)
      }
    },
    setListPrefs,
  } as unknown as AppStore
  const contribution = {
    kind: 'ui',
    id: options.id ?? 'test',
    owner: options.owner ?? 'test',
    pluginId: 'test',
    slot: 'sidebar.panel',
    label: options.label ?? 'Test',
    order: 0,
    component: 'hd.panel',
    data: { ...(title ? { title } : {}), blocks },
  } as unknown as CapabilityContribution
  const Panel = resolveComponent('hd.panel')
  if (!Panel) throw new Error('hd.panel was not published')
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <MountProvider scope={{ area: options.inTool ? 'right' : 'sidebar', id: 'plugin', view: { kind: 'plugin', contribution: contribution.id, label: options.label ?? 'Test', mounts: ['right', 'sidebar'] } }}><Panel contribution={contribution} /></MountProvider>
      </StoreProvider>,
    )
  })
}

const click = (element: Element): void => {
  act(() => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}

const text = (): string => container.textContent ?? ''

const slotPanel = (label: string, id: string, blocks: readonly UiBlock[], title?: string, plugin = 'demo.panels') => ({
  kind: 'ui', slot: 'sidebar.panel', component: 'hd.panel', order: 0,
  owner: `${plugin}#1`, pluginId: plugin, id, label, data: { title, blocks },
}) as unknown as CapabilityContribution

const mountSlot = (contributions: AppSnapshot['contributions'], plugins: AppSnapshot['plugins'] = [], name: UiSlot = 'sidebar.panel') => {
  let snapshot: AppSnapshot = { ...emptySnapshot(), contributions, plugins }
  const listeners = new Set<() => void>()
  const patch = (change: Partial<AppSnapshot>) => {
    snapshot = { ...snapshot, ...change }
    for (const listener of listeners) listener()
  }
  const store = {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    setListPrefs: (prefs: Partial<AppSnapshot['listPrefs']>) => patch({ listPrefs: { ...snapshot.listPrefs, ...prefs } }),
    runCommand,
  } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><Slot name={name} /></StoreProvider>))
  return (items: AppSnapshot['contributions']) => act(() => patch({ contributions: items }))
}

describe('table', () => {
  const columns = [
    { key: 'name', label: 'Name' },
    { key: 'count', label: 'Count', align: 'end' as const },
  ]

  it('places cells by key, so a missing one says — without borrowing the next column', () => {
    mount([
      {
        type: 'table',
        columns,
        // The second row has no `count`. Positional rendering would slide
        // nothing into its place and leave the column reading as if the row
        // had a value; keyed rendering shows the empty reading.
        rows: [{ name: 'alpha', count: '12' }, { name: 'beta' }],
      },
    ])
    const rows = [...container.querySelectorAll('tbody tr')]
    expect(rows).toHaveLength(2)
    const cells = (row: Element): string[] => [...row.querySelectorAll('td')].map((cell) => cell.textContent ?? '')
    expect(cells(rows[0]!)).toEqual(['alpha', '12'])
    expect(cells(rows[1]!)).toEqual(['beta', '—'])
  })

  it('renders numeric cells from plugin JSON without treating them as strings', () => {
    mount([{ type: 'table', columns, rows: [{ name: 'alpha', count: 12 as unknown as string }, { name: 'zero', count: 0 as unknown as string }] }])
    expect([...container.querySelectorAll('tbody td:last-child')].map(cell => cell.textContent)).toEqual(['12', '0'])
  })

  it('renders scalar readings and leaves malformed object cells empty without coercing them', () => {
    const values: unknown[] = [false, true, 0n, 12n, {}, ['one', 'two'], null, undefined, Symbol('cell'), { toString: () => { throw new Error('do not coerce') } }]
    mount([{ type: 'table', columns, rows: values.map((value, index) => ({ name: `Row ${index}`, count: value as string })) }])
    expect([...container.querySelectorAll('tbody td:last-child')].map(cell => cell.textContent)).toEqual(['false', 'true', '0', '12', '—', '—', '—', '—', '—', '—'])
  })

  it('renders a supplied blank string as the same quiet empty reading', () => {
    mount([{ type: 'table', columns, rows: [{ name: 'beta', count: '' }] }])
    const empty = container.querySelector('tbody td:last-child span')
    expect(empty?.textContent).toBe('—')
    expect(empty?.className).toContain('text-(--hd-muted-foreground)')
  })

  it('gives every column a scoped header and keeps a caption', () => {
    mount([{ type: 'table', columns, rows: [], caption: 'Two of them' }])
    const headers = [...container.querySelectorAll('th')]
    expect(headers.map((header) => header.getAttribute('scope'))).toEqual(['col', 'col'])
    expect(container.querySelector('caption')?.textContent).toBe('Two of them')
    expect(container.querySelector('[data-slot="table"]')?.getAttribute('data-hd-table')).toBe('compact')
    expect(container.querySelector('[data-slot="table-container"]')?.getAttribute('data-variant')).toBe('panel')
  })

  it('renders an extra key the columns do not name as nothing at all', () => {
    mount([{ type: 'table', columns, rows: [{ name: 'alpha', count: '1', secret: 'leaked' }] }])
    expect(text()).not.toContain('leaked')
  })

  it('sets a column the plugin aligns to the end as figures, in the cell as well as its head', () => {
    mount([{ type: 'table', columns, rows: [{ name: 'alpha', count: '12' }] }])
    const [nameHead, countHead] = [...container.querySelectorAll('th')]
    expect(nameHead?.getAttribute('data-align')).toBe('start')
    expect(countHead?.getAttribute('data-align')).toBe('end')
    const [name, count] = [...container.querySelectorAll('td')]
    expect(name?.getAttribute('data-align')).toBe('start')
    expect(count?.getAttribute('data-align')).toBe('end')
    expect(count?.className).toContain('tabular-nums')
  })
})

describe('tree', () => {
  const nodes = [
    {
      label: 'src',
      children: [
        { label: 'index.ts', hint: '2 KB', action: { label: 'open', command: 'open', argument: 'src/index.ts' } },
      ],
    },
  ]

  it('starts closed unless the node says otherwise', () => {
    mount([{ type: 'tree', nodes }])
    expect(text()).toContain('src')
    expect(text()).not.toContain('index.ts')
  })

  it('opens on the twisty without running the row underneath it', () => {
    mount([{ type: 'tree', nodes }])
    const twisty = container.querySelector('[aria-expanded]')
    expect(twisty).not.toBeNull()
    click(twisty!)
    expect(text()).toContain('index.ts')
    expect(runCommand).not.toHaveBeenCalled()
  })

  it('runs a leaf as its panel\'s plugin\'s named command, with its argument', () => {
    mount([{ type: 'tree', nodes: [{ ...nodes[0]!, expanded: true }] }])
    const leaf = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('index.ts'),
    )
    expect(leaf).toBeDefined()
    click(leaf!)
    expect(runCommand).toHaveBeenCalledWith('open', 'src/index.ts', 'test')
  })

  it('renders a node with no action as a label rather than a control', () => {
    mount([{ type: 'tree', nodes: [{ label: 'read only' }] }])
    // The twisty is the only button a childless, actionless node could have,
    // and it has no children either — so there is nothing to press.
    expect(container.querySelectorAll('button')).toHaveLength(0)
    expect(text()).toContain('read only')
  })
})

describe('document', () => {
  const sections = [
    { heading: 'Finding', text: 'The build is slow.' },
    { heading: 'Evidence', text: 'Numbers here.', collapsed: true },
  ]

  it('starts a collapsed section folded and the rest open', () => {
    mount([{ type: 'document', title: 'Report', sections }])
    expect(text()).toContain('Report')
    expect(text()).toContain('The build is slow.')
    expect(text()).not.toContain('Numbers here.')
  })

  it('folds and unfolds, and says which it is', () => {
    mount([{ type: 'document', sections }])
    const headings = [...container.querySelectorAll('[aria-expanded]')]
    expect(headings.map((heading) => heading.getAttribute('aria-expanded'))).toEqual(['true', 'false'])
    click(headings[1]!)
    expect(text()).toContain('Numbers here.')
    expect(headings[1]!.getAttribute('aria-expanded')).toBe('true')
  })
})

describe('diff', () => {
  it('draws a patch, and names the file when it was given one', () => {
    mount([
      {
        type: 'diff',
        path: 'src/a.ts',
        patch: '@@ -1,2 +1,2 @@\n-const a = 1\n+const a = 2\n',
      },
    ])
    expect(text()).toContain('src/a.ts')
    expect(text()).toContain('const a = 2')
    expect(container.querySelector('[data-slot="card"]')?.getAttribute('data-variant')).toBe('flush')
    expect(container.querySelector('[data-slot="patch-header"]')).not.toBeNull()
  })
})

describe('code', () => {
  it('shows its text before the editor chunk has resolved', () => {
    mount([{ type: 'code', text: 'const a = 1', language: 'typescript' }])
    expect(text()).toContain('const a = 1')
    expect(container.querySelector('[data-slot="card"]')?.getAttribute('data-variant')).toBe('flush')
  })

  it('does not offer to edit when nothing would receive what was typed', () => {
    // `editable` with no `onSave` is a plugin bug. Reading it as read-only
    // loses nothing; honouring it would take the person's typing and drop it.
    mount([{ type: 'code', text: 'x', editable: true }])
    expect(text()).not.toContain('Unsaved')
  })

  it('stands its loading text in the code block form, inside a window bounded by its lines', () => {
    mount([{ type: 'code', text: 'const a = 1', maxLines: 4 }])
    const fallback = container.querySelector('pre[data-slot="code-text"]')
    expect(fallback?.hasAttribute('data-block')).toBe(true)
    const viewport = container.querySelector<HTMLElement>('[data-slot="card-viewport"]')
    expect(viewport?.getAttribute('data-size')).toBe('lines')
    // Four lines at the editor's size and leading, never unbounded.
    expect(Number.parseFloat(viewport?.style.maxHeight ?? '')).toBeGreaterThan(0)
  })
})

describe('the panel as a whole', () => {
  it('marks a finished list item done, and only that one', () => {
    mount([{ type: 'list', items: [{ label: 'Read it', done: true }, { label: 'Fix it', done: false }, { label: 'Note' }] }])
    const labels = [...container.querySelectorAll('li')].map((item) => item.querySelector('[data-slot="text"][data-role="navigation"]:not([aria-hidden])'))
    expect(labels.map((label) => label?.hasAttribute('data-done'))).toEqual([true, false, false])
    expect(labels[0]?.className).toContain('line-through')
  })

  it('puts a list mark in its label\'s type, one line tall, so it centres on the first line', () => {
    mount([{ type: 'list', items: [{ label: 'A label long enough to wrap', done: false }] }])
    const mark = container.querySelector('li [data-mark]')
    expect(mark?.getAttribute('data-role')).toBe('navigation')
    expect(mark?.textContent).toBe('\u200b')
  })

  it('ignores a block type this build does not know', () => {
    mount([{ type: 'nonsense' } as unknown as UiBlock, { type: 'markdown', text: 'still here' }])
    expect(text()).toContain('still here')
  })

  it('renders nothing at all when the contribution carries no blocks', () => {
    const snapshot = emptySnapshot()
    const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, runCommand } as unknown as AppStore
    const Panel = resolveComponent('hd.panel')!
    act(() => {
      root.render(
        <StoreProvider store={store}>
          <Panel contribution={{ kind: 'ui', data: { nope: true } } as unknown as CapabilityContribution} />
        </StoreProvider>,
      )
    })
    expect(container.querySelector('section')).toBeNull()
  })

  it('runs an action button as a command in the plugin host', () => {
    mount([{ type: 'actions', actions: [{ label: 'Go', command: 'go' }] }], undefined)
    click(container.querySelector('button')!)
    expect(runCommand).toHaveBeenCalledWith('go', '', 'test')
  })
})

describe('the section around a panel', () => {
  const blocks: readonly UiBlock[] = [{ type: 'markdown', text: 'the body' }]

  it.each([
    ['composer.action', false],
    ['composer.row', true],
    ['sidebar.panel', true],
    ['session.header', true],
  ] as const)('uses the expected border and inset for %s', (slot, inset) => {
    mountSlot([{ ...slotPanel('Build status', 'build-status', [{ type: 'markdown', text: 'CI' }]), slot } as unknown as CapabilityContribution], [], slot)
    const section = container.querySelector('section')
    expect(section?.classList.contains('border-t')).toBe(inset)
    expect(section?.classList.contains('p-(--hd-inset-row)')).toBe(inset)
  })

  it('folds every plugin to a named header and remembers a panel opened before a contribution update', () => {
    const builds = slotPanel('Builds', 'builds-1', blocks, 'Builds · Running')
    const reports = slotPanel('Reports', 'reports-1', blocks, undefined, 'demo.reports')
    const replace = mountSlot([builds])
    const headers = () => [...container.querySelectorAll('button[aria-expanded]')]
    expect(headers()[0]?.getAttribute('aria-expanded')).toBe('false')
    replace([builds, reports])
    expect(headers().map(button => [button.textContent, button.getAttribute('aria-expanded')])).toEqual([
      ['Builds · Running', 'false'], ['Reports', 'false'],
    ])
    expect(text()).not.toContain('the body')
    click(headers()[0]!)
    replace([slotPanel('Builds', 'builds-2', blocks, 'Builds · Done'), reports])
    expect(headers().map(button => [button.textContent, button.getAttribute('aria-expanded')])).toEqual([
      ['Builds · Done', 'true'], ['Reports', 'false'],
    ])
    expect(text()).toContain('the body')
    click(headers()[0]!)
    replace([builds])
    expect(headers()[0]?.getAttribute('aria-expanded')).toBe('false')
  })

  it('draws several panels of one plugin as one row under its name, each with its title', () => {
    const plugin = { instanceId: 'demo.panels#1', enabled: true, identity: { id: 'demo.panels', name: 'Demo' } } as unknown as AppSnapshot['plugins'][number]
    mountSlot([slotPanel('Builds', 'builds-1', blocks, 'Builds · Running'), slotPanel('Reports', 'reports-1', blocks)], [plugin])
    const headers = [...container.querySelectorAll('button[aria-expanded]')]
    expect(headers.map(button => button.textContent)).toEqual(['Demo'])
    click(headers[0]!)
    expect(text().replace(/\n/g, '')).toBe('DemoBuilds · Runningthe bodyReportsthe body')
  })

  it.each([
    ['focused', 'its own plugin', 'demo.panels'], ['unsaved', 'its own plugin', 'demo.panels'],
    ['focused', 'another plugin', 'demo.reports'], ['unsaved', 'another plugin', 'demo.reports'],
  ] as const)('keeps a %s editor open as a panel of %s arrives and discards its draft on removal', async (state, _whose, other) => {
    const code: UiBlock = { type: 'code', text: 'Saved text', editable: true, onSave: { label: 'Save', command: 'save' } }
    const editor = slotPanel('Notes', 'notes-1', [code])
    const reports = slotPanel('Reports', 'reports-1', blocks, undefined, other)
    const replace = mountSlot([editor])
    click(container.querySelector('button[aria-expanded]')!)
    const header = () => container.querySelector<HTMLButtonElement>('button[aria-expanded]')!
    const field = () => container.querySelector<HTMLElement>('.cm-content')!
    const view = () => EditorView.findFromDOM(field())!
    const edit = () => act(() => view().dispatch({ changes: { from: 0, to: view().state.doc.length, insert: 'Unsaved text' } }))
    await vi.waitFor(() => expect(field()).toBeTruthy())
    act(() => field().focus())
    if (state === 'unsaved') { edit(); act(() => field().blur()) }
    replace([editor, reports])
    expect(header().getAttribute('aria-expanded')).toBe('true')
    if (state === 'focused') { expect(document.activeElement).toBe(field()); edit() }
    act(() => header().focus())
    click(header())
    expect(header().getAttribute('aria-expanded')).toBe('false')
    replace([slotPanel('Notes', 'notes-2', [code]), reports])
    click(header())
    await vi.waitFor(() => expect(view()?.state.doc.toString()).toBe('Unsaved text'))
    replace([reports])
    replace([editor, reports])
    await vi.waitFor(() => expect(view()?.state.doc.toString()).toBe('Saved text'))
  })

  it('folds from its title, keyed on the plugin and the label', () => {
    // Never the contribution id: a plugin reissues that on every update it
    // makes, and a fold keyed on it springs open at the next tick.
    mount(blocks, 'Reading history', { owner: 'browser', label: 'History', id: 'c17' })
    const title = container.querySelector('button')!
    expect(title.getAttribute('aria-expanded')).toBe('true')
    click(title)
    expect(setListPrefs).toHaveBeenCalledWith({ panelsCollapsed: ['browser:History'] })
  })

  it('shows only the title once folded, and offers the way back', () => {
    mount(blocks, 'Reading history', { owner: 'browser', label: 'History', collapsed: ['browser:History'] })
    expect(text()).toContain('Reading history')
    expect(text()).not.toContain('the body')
    click(container.querySelector('button')!)
    expect(setListPrefs).toHaveBeenCalledWith({ panelsCollapsed: [] })
  })

  it('never folds a panel with no title, because nothing would unfold it', () => {
    mount(blocks)
    expect(text()).toContain('the body')
    expect(container.querySelector('section button')).toBeNull()
  })

  it('caps its height at the column\'s allotment through the panel section', () => {
    mount(blocks, 'Reading history')
    const section = container.querySelector<HTMLElement>('[data-slot="section"]')
    expect(section?.getAttribute('data-variant')).toBe('panel')
    expect(section?.className).toContain('max-h-(--panel-max,none)')
    expect(section?.style.maxHeight).toBe('')
  })
})


it('renders contributed code and diff as flat right-tool sections while retaining command dispatch', () => {
  mount([{ type: 'code', text: 'const recorded = true', language: 'typescript', path: '/work/storefront/source.ts' },
    { type: 'diff', patch: '--- a/source.ts\n+++ b/source.ts\n@@ -1 +1 @@\n-old\n+recorded' },
    { type: 'actions', actions: [{ label: 'Run recorded check', command: 'fixture.check', argument: 'same-argument' }] }], 'Recorded work', { inTool: true, collapsed: ['test:Test'] })
  expect(container.querySelector('[data-slot="tool-section"]')?.getAttribute('aria-label')).toBe('Recorded work')
  expect(container.querySelector('[data-slot="card"]')).toBeNull()
  expect(container.textContent).toContain('const recorded = true')
  const button = [...container.querySelectorAll('button')].find(one => one.textContent === 'Run recorded check')!
  click(button)
  expect(runCommand).toHaveBeenCalledWith('fixture.check', 'same-argument', 'test')
})


it('composes contributed Markdown as canonical tool prose while preserving its parsed content and neighboring command', () => {
  const blocks: readonly UiBlock[] = [
    { type: 'markdown', text: 'Recorded **work** with a [source](https://example.com/source).' },
    { type: 'actions', actions: [{ label: 'Check recorded work', command: 'fixture.check', argument: 'same-work' }] },
  ]
  mount(blocks, 'Recorded work', { inTool: true })
  const prose = container.querySelector('[data-slot="tool-prose"]')!
  expect(prose.closest('[data-slot="tool-section"]')?.getAttribute('aria-label')).toBe('Recorded work')
  expect(prose.querySelector('strong')?.textContent).toBe('work')
  expect(prose.querySelector('a')?.getAttribute('href')).toBe('https://example.com/source')
  click([...container.querySelectorAll('button')].find(one => one.textContent === 'Check recorded work')!)
  expect(runCommand).toHaveBeenCalledWith('fixture.check', 'same-work', 'test')
  mount(blocks, 'Recorded work')
  expect(container.querySelector('[data-slot="tool-prose"]')).toBeNull()
  expect(container.querySelector('strong')?.textContent).toBe('work')
})

describe('progress', () => {
  it('draws a bar at its fraction, with the label and the plugin\'s own figure', () => {
    mount([{ type: 'progress', label: 'Launch cut', fraction: 0.42, value: '42%' }])
    const bar = container.querySelector('[role="progressbar"]')!
    expect(bar.getAttribute('aria-valuenow')).toBe('42')
    expect(bar.getAttribute('aria-label')).toBe('Launch cut')
    expect(text()).toContain('Launch cut')
    expect(text()).toContain('42%')
  })

  it('says it cannot tell when the fraction is null, or not a number at all', () => {
    mount([
      { type: 'progress', label: 'Waiting', fraction: null },
      { type: 'progress', label: 'Odd', fraction: 'half' as unknown as number },
    ])
    const bars = [...container.querySelectorAll('[role="progressbar"]')]
    expect(bars.map((bar) => bar.getAttribute('aria-valuetext'))).toEqual(['not reported', 'not reported'])
  })

  it('holds a fraction past either end to the bar', () => {
    mount([{ type: 'progress', label: 'Over', fraction: 3 }])
    expect(container.querySelector('[role="progressbar"]')!.getAttribute('aria-valuenow')).toBe('100')
  })
})

describe('chart', () => {
  it('draws a line from the design system, and says the series in words', () => {
    mount([{ type: 'chart', kind: 'line', label: 'Profit', value: '+4.2%', points: [{ value: 0 }, { value: 1.5 }, { value: 4.2 }] }])
    const line = container.querySelector('[data-slot="sparkline"]')!
    expect(line.getAttribute('aria-label')).toBe('Profit: 3 points, from 0 to 4.2')
    expect(text()).toContain('+4.2%')
    // Data geometry in a token, never a colour the plugin chose.
    expect(line.querySelector('path[stroke]')!.getAttribute('stroke')).toMatch(/^var\(--hd-tint-/)
  })

  it('draws bars with their labels, and leaves out a point that is not a number', () => {
    mount([{ type: 'chart', kind: 'bar', label: 'Renders', points: [
      { value: 2, label: 'Mon' }, { value: Number.NaN, label: 'Tue' }, { value: 5, label: 'Wed' },
      'seven' as unknown as { value: number },
    ] }])
    const bars = container.querySelector('[data-slot="bars"]')!
    expect(bars.getAttribute('aria-label')).toBe('Renders: 2 points, from 2 to 5')
    expect(bars.textContent).toBe('MonWed')
  })

  it('draws a loss below a zero line, to the same scale as the gains', () => {
    mount([{ type: 'chart', kind: 'bar', label: 'Profit a day', points: [{ value: 3 }, { value: -1 }, { value: -2 }] }])
    const bars = container.querySelector('[data-slot="bars"]')!
    expect(bars.getAttribute('aria-label')).toBe('Profit a day: 3 points, from 3 to -2')
    const drawn = [...bars.querySelectorAll<HTMLElement>('[data-bar]')]
    expect(drawn.map((bar) => bar.style.height)).toEqual(['60%', '20%', '40%'])
    // The gain stands on the zero line, three fifths of the way down; the losses hang from it.
    expect(drawn[0]!.style.bottom).toBe('40%')
    expect(drawn.slice(1).map((bar) => bar.style.top)).toEqual(['60%', '60%'])
  })

  it('draws an empty frame for a series with no points rather than throwing', () => {
    mount([{ type: 'chart', kind: 'line', label: 'Nothing', points: 'none' as unknown as [] }])
    expect(container.querySelector('[data-slot="sparkline"]')!.getAttribute('aria-label')).toBe('Nothing: no points')
  })
})

it('shows a question supplied by the host even before the action metadata arrives', () => {
  commandRequest.mockReturnValue({ ask: 'held', sentence: 'Close every open position', plugin: 'acme-arena', name: 'Arena', undoable: false, expiresAt: Date.now() + 60_000 })
  mount([{ type: 'actions', actions: [{ label: 'Stop all trading', command: 'stop-all' }] }], undefined, { owner: 'acme' })
  click(container.querySelector('button')!)
  expect(document.body.textContent).toContain('Close every open position?')
  expect(commandRequest).toHaveBeenCalledWith('stop-all', '', 'acme')
  expect(answerCommand).not.toHaveBeenCalled()
  const yes = [...document.body.querySelectorAll('button')].find(button => button.textContent === 'Stop all trading' && !container.contains(button))!
  click(yes)
  expect(answerCommand).toHaveBeenCalledExactlyOnceWith('held', true)
  expect(commandRequest).toHaveBeenCalledTimes(1)
})

describe('a button whose command is a declared action', () => {
  const declared = (): Partial<AppSnapshot> => ({
    contributions: [{ kind: 'command', id: 'c1', owner: 'acme', scope: { kind: 'global' }, name: 'stop-all', description: 'Stop', action: 'stop-trading' }] as unknown as AppSnapshot['contributions'],
    plugins: [{ instanceId: 'acme', identity: { id: 'acme-arena', name: 'Arena', source: { kind: 'installed' } }, actions: [
      { id: 'stop-trading', sentence: 'Close every open position', undoable: false, audience: 'public', defaultMode: 'ask', fromNowOn: false },
    ] }] as unknown as AppSnapshot['plugins'],
  })

  beforeEach(() => {
    commandRequest.mockImplementation((name, _argument, owner) => {
      if (name !== 'stop-all' || owner !== 'acme') return undefined
      return { ask: `held-${commandRequest.mock.calls.length}`, sentence: 'Close every open position',
        plugin: 'acme-arena', name: 'Arena', undoable: false, expiresAt: Date.now() + 60_000 }
    })
  })

  it('asks first, with the action\'s sentence, and runs only after a yes', () => {
    mount([{ type: 'actions', actions: [{ label: 'Stop all trading', command: 'stop-all' }] }], undefined, { owner: 'acme', snapshot: declared() })
    click(container.querySelector('button')!)
    expect(runCommand).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('Close every open position?')
    expect(document.body.textContent).toContain('It cannot be undone.')
    const yes = [...document.body.querySelectorAll('button')].find((button) => button.textContent === 'Stop all trading' && !container.contains(button))!
    click(yes)
    expect(runCommand).toHaveBeenCalledWith('stop-all', '', 'acme')
  })

  it('runs nothing when the person says no', () => {
    mount([{ type: 'actions', actions: [{ label: 'Stop all trading', command: 'stop-all' }] }], undefined, { owner: 'acme', snapshot: declared() })
    click(container.querySelector('button')!)
    click([...document.body.querySelectorAll('button')].find((button) => button.textContent === "Don't")!)
    expect(answerCommand).toHaveBeenCalledExactlyOnceWith('held-1', false)
    expect(runCommand).not.toHaveBeenCalled()
  })

  it('runs its own plugin\'s command, never another\'s of the same name', () => {
    mount([{ type: 'actions', actions: [{ label: 'Stop all trading', command: 'stop-all' }] }], undefined, { owner: 'other', snapshot: declared() })
    click(container.querySelector('button')!)
    expect(runCommand).toHaveBeenCalledWith('stop-all', '', 'other')
  })

  const asked = (): boolean => document.body.textContent?.includes('Close every open position?') === true
  const yesButton = (label: string): HTMLButtonElement | undefined =>
    [...document.body.querySelectorAll('button')].find((button) => button.textContent === label && !container.contains(button))

  it('removes a question withdrawn by the host while the panel stays open', () => {
    mount([{ type: 'actions', actions: [{ label: 'Stop all trading', command: 'stop-all' }] }], undefined, { owner: 'acme', snapshot: declared() })
    click(container.querySelector('button')!)
    expect(asked()).toBe(true)
    changeSnapshot({ commandWithdrawals: new Set(['held-1']) })
    expect(asked()).toBe(false)
    expect(yesButton('Stop all trading')).toBeUndefined()
    expect(answerCommand).not.toHaveBeenCalled()
  })

  it('withdraws the question when the plugin points the command at another step while it is open', () => {
    mount([{ type: 'actions', actions: [{ label: 'Stop all trading', command: 'stop-all' }] }], undefined, { owner: 'acme', snapshot: declared() })
    click(container.querySelector('button')!)
    expect(asked()).toBe(true)
    const before = declared()
    changeSnapshot({
      contributions: [{ ...(before.contributions![0] as object), action: 'withdraw-funds' }] as unknown as AppSnapshot['contributions'],
      plugins: [{ ...(before.plugins![0] as object), actions: [
        ...(before.plugins![0]!.actions ?? []),
        { id: 'withdraw-funds', sentence: 'Withdraw every fund', undoable: false, audience: 'public', defaultMode: 'ask', fromNowOn: false },
      ] }] as unknown as AppSnapshot['plugins'],
    })
    expect(asked()).toBe(false)
    expect(yesButton('Stop all trading')).toBeUndefined()
    expect(runCommand).not.toHaveBeenCalled()
    // Pressed again, the host asks about the step it performs now.
    commandRequest.mockReturnValueOnce({ ask: 'new-step', sentence: 'Withdraw every fund',
      plugin: 'acme-arena', name: 'Arena', undoable: false, expiresAt: Date.now() + 60_000 })
    click(container.querySelector('button')!)
    expect(document.body.textContent).toContain('Withdraw every fund?')
  })

  it('withdraws the question when the plugin takes its button away, or changes what it passes, while it is open', () => {
    const stop = { label: 'Stop all trading', command: 'stop-all', argument: 'all' }
    const options = { owner: 'acme', snapshot: declared() }
    mount([{ type: 'actions', actions: [stop] }], undefined, options)
    click(container.querySelector('button')!)
    expect(asked()).toBe(true)
    // The plugin refreshes the block: the same step stays declared, but the button now passes another argument.
    mount([{ type: 'actions', actions: [{ ...stop, argument: 'one' }] }], undefined, options)
    expect(asked()).toBe(false)
    expect(yesButton('Stop all trading')).toBeUndefined()
    // Asked again from the button as it is now, then the block drops the button altogether.
    click(container.querySelector('button')!)
    expect(asked()).toBe(true)
    mount([{ type: 'actions', actions: [{ label: 'Refresh', command: 'refresh' }] }], undefined, options)
    expect(asked()).toBe(false)
    expect(runCommand).not.toHaveBeenCalled()
  })

  it('withdraws a tree row\'s question when the row is given another command', () => {
    const options = { owner: 'acme', snapshot: declared() }
    mount([{ type: 'tree', nodes: [{ label: 'Stop the bot', action: { label: 'Stop', command: 'stop-all' } }] }], undefined, options)
    click([...container.querySelectorAll('button')].find((button) => button.textContent?.includes('Stop the bot'))!)
    expect(asked()).toBe(true)
    mount([{ type: 'tree', nodes: [{ label: 'Stop the bot', action: { label: 'Stop', command: 'stop-all', argument: 'other' } }] }], undefined, options)
    expect(asked()).toBe(false)
    expect(runCommand).not.toHaveBeenCalled()
  })

  it('withdraws the question when the desk moves to another conversation while it is open', () => {
    const here = sessionKey('codex' as RuntimeId, 'chat-a' as SessionId)
    mount([{ type: 'actions', actions: [{ label: 'Stop all trading', command: 'stop-all' }] }], undefined, { owner: 'acme', snapshot: { ...declared(), activeSessionKey: here } })
    click(container.querySelector('button')!)
    expect(asked()).toBe(true)
    // The same step is declared everywhere, but the command would now run in the other conversation.
    changeSnapshot({ activeSessionKey: sessionKey('codex' as RuntimeId, 'chat-b' as SessionId) })
    expect(asked()).toBe(false)
    expect(yesButton('Stop all trading')).toBeUndefined()
    expect(runCommand).not.toHaveBeenCalled()
    // Back where it was asked, nothing old comes back: the next press asks again, and a yes runs it there.
    changeSnapshot({ activeSessionKey: here })
    expect(asked()).toBe(false)
    click(container.querySelector('button')!)
    click(yesButton('Stop all trading')!)
    expect(runCommand).toHaveBeenCalledWith('stop-all', '', 'acme')
  })

  it('withdraws the question when the step\'s own sentence or undo changes', () => {
    mount([{ type: 'actions', actions: [{ label: 'Stop all trading', command: 'stop-all' }] }], undefined, { owner: 'acme', snapshot: declared() })
    click(container.querySelector('button')!)
    const before = declared()
    changeSnapshot({ plugins: [{ ...(before.plugins![0] as object), actions: [
      { id: 'stop-trading', sentence: 'Close every open position', undoable: true, audience: 'public', defaultMode: 'ask', fromNowOn: false },
    ] }] as unknown as AppSnapshot['plugins'] })
    expect(asked()).toBe(false)
    expect(runCommand).not.toHaveBeenCalled()
  })

  it('asks first from a tree row too', () => {
    mount([{ type: 'tree', nodes: [{ label: 'Stop the bot', action: { label: 'Stop', command: 'stop-all' } }] }], undefined, { owner: 'acme', snapshot: declared() })
    click([...container.querySelectorAll('button')].find((button) => button.textContent?.includes('Stop the bot'))!)
    expect(runCommand).not.toHaveBeenCalled()
    expect(asked()).toBe(true)
    click(yesButton('Stop the bot')!)
    expect(runCommand).toHaveBeenCalledWith('stop-all', '', 'acme')
  })

  it('asks about the command that will run: one scoped to another conversation is not it', () => {
    const before = declared()
    const elsewhere = { kind: 'command', id: 'c0', owner: 'acme', scope: { kind: 'session', sessionId: 'other-chat' }, name: 'stop-all', description: 'Stop there' }
    const here = { ...(before.contributions![0] as object), scope: { kind: 'session', sessionId: 'this-chat' } }
    const snapshot = { ...before, contributions: [elsewhere, here] as unknown as AppSnapshot['contributions'], activeSessionKey: sessionKey('codex' as RuntimeId, 'this-chat' as SessionId) }
    mount([{ type: 'actions', actions: [{ label: 'Stop all trading', command: 'stop-all' }] }], undefined, { owner: 'acme', snapshot })
    click(container.querySelector('button')!)
    expect(runCommand).not.toHaveBeenCalled()
    expect(asked()).toBe(true)
  })

  it('runs a tree row\'s command that declares no step at once, as its own plugin\'s', () => {
    mount([{ type: 'tree', nodes: [{ label: 'Refresh', action: { label: 'Refresh', command: 'refresh', argument: 'all' } }] }], undefined, { owner: 'acme', snapshot: declared() })
    click([...container.querySelectorAll('button')].find((button) => button.textContent?.includes('Refresh'))!)
    expect(runCommand).toHaveBeenCalledWith('refresh', 'all', 'acme')
  })

  it('runs a tree row as its own plugin\'s command, never another plugin\'s step of the same name', () => {
    // `other` has no step for stop-all; `acme`, registered first, does. The row must not run acme's step unasked.
    mount([{ type: 'tree', nodes: [{ label: 'Stop', action: { label: 'Stop', command: 'stop-all' } }] }], undefined, { owner: 'other', snapshot: declared() })
    click([...container.querySelectorAll('button')].find((button) => button.textContent?.includes('Stop'))!)
    expect(asked()).toBe(false)
    expect(runCommand).toHaveBeenCalledWith('stop-all', '', 'other')
    expect(runCommand).not.toHaveBeenCalledWith('stop-all', '')
  })
})
