import { act } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'

import {
  ToolPaneGuest,
  ToolPaneStage,
  ToolPane,
  ToolPaneActivity,
  ToolPaneActivityMark,
  ToolPaneBar,
  ToolPaneBody,
  ToolPaneDocumentTab,
  ToolPaneEmptyState,
  ToolPaneHeader,
  ToolPaneHeaderDivider,
  ToolPaneMessage,
  ToolPaneNotice,
  ToolPaneTabIcon,
  ToolPaneTabViewport,
  ToolPaneToolGroup,
} from './tool-pane'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

it('keeps one bar height for a window header', () => {
  act(() => root.render(<ToolPaneHeader title="Team" variant="window" />))
  expect(container.querySelector('header')?.className).toContain('h-(--hd-bar-h)')
  expect(container.querySelector('header')?.className).not.toContain('h-(--hd-space-12)')
})

it('stands on the page’s own ground when it is one tab of a page', () => {
  act(() => root.render(<ToolPane variant="integrated" ground="page" />))
  expect(container.querySelector('section')?.className).toContain('bg-(--hd-background)')
  act(() => root.render(<ToolPane variant="integrated" />))
  expect(container.querySelector('section')?.className).toContain('bg-(--hd-card)')
})

it('owns the integrated pane frame and the window-corner header', () => {
  act(() => root.render(
    <ToolPane variant="integrated">
      <ToolPaneHeader title="Editor" subtitle="/work/app.ts" variant="window" corner />
      <ToolPaneBody bleed>body</ToolPaneBody>
    </ToolPane>,
  ))

  expect(container.querySelector('[data-slot="tool-pane"]')?.getAttribute('data-variant')).toBe('integrated')
  expect(container.querySelector('[data-slot="tool-pane-header"]')?.getAttribute('data-variant')).toBe('window')
  expect(container.querySelector('[data-slot="tool-pane-header"]')?.hasAttribute('data-corner')).toBe(true)
  expect(container.querySelector('[data-slot="tool-pane-body"]')?.hasAttribute('data-bleed')).toBe(true)
})

it('aligns a non-corner window header with the integrated body text column', () => {
  act(() => root.render(
    <ToolPane variant="integrated">
      <ToolPaneHeader title="Browser" variant="window" />
      <ToolPaneBody bleed><ToolPaneMessage>Waiting for the page.</ToolPaneMessage></ToolPaneBody>
    </ToolPane>,
  ))

  expect(container.querySelector('[data-slot="tool-pane-header"]')?.className).toContain('pl-4')
  expect(container.querySelector('[data-slot="tool-pane-message"]')?.className).toContain('p-4')
})

it('uses the header inset for a padded body so their content starts together', () => {
  act(() => root.render(
    <ToolPane>
      <ToolPaneHeader title="Board" />
      <ToolPaneBody>body</ToolPaneBody>
    </ToolPane>,
  ))
  expect(container.querySelector('[data-slot="tool-pane-header"]')?.className).toContain('pl-(--hd-inset-dense)')
  expect(container.querySelector('[data-slot="tool-pane-body"]')?.className).toContain('p-(--hd-inset-dense)')
  expect(container.querySelector('[data-slot="tool-pane-body"]')?.className).toContain('gap-(--hd-card-gap)')
})

it('stacks tool panel cards on the column ground', () => {
  act(() => root.render(<ToolPaneBody inset="tool"><div>One</div><div>Two</div></ToolPaneBody>))
  const body = container.querySelector('[data-slot="tool-pane-body"]')?.className
  expect(body).toContain('gap-(--hd-panel-card-gap)')
  expect(body).toContain('bg-(--hd-background)')
  expect(body).toContain('p-(--hd-panel-pad)')
})

it('owns the bars, messages, document tabs and activity anatomy', () => {
  act(() => root.render(
    <ToolPane>
      <ToolPaneHeader title="Browser" lead={<span>Tabs</span>} actions={<button>Reload</button>} />
      <ToolPaneHeaderDivider />
      <ToolPaneBar variant="address">example.com</ToolPaneBar>
      <ToolPaneNotice tone="danger" placement="bottom">Page failed</ToolPaneNotice>
      <ToolPaneMessage>Waiting</ToolPaneMessage>
      <ToolPaneEmptyState title="No page" description="Open an address." />
      <ToolPaneTabViewport edges={{ start: true, end: true }}>
        <ToolPaneDocumentTab data-active>
          <ToolPaneTabIcon src="/icon.png" alt="" />
          Home
        </ToolPaneDocumentTab>
      </ToolPaneTabViewport>
      <ToolPaneActivity><ToolPaneActivityMark>1</ToolPaneActivityMark>Running</ToolPaneActivity>
      <ToolPaneToolGroup>Tools</ToolPaneToolGroup>
    </ToolPane>,
  ))

  for (const slot of [
    'tool-pane-header-divider',
    'tool-pane-bar',
    'tool-pane-notice',
    'tool-pane-message',
    'tool-pane-empty',
    'tool-pane-tab-viewport',
    'tool-pane-document-tab',
    'tool-pane-tab-icon',
    'tool-pane-activity',
    'tool-pane-activity-mark',
    'tool-pane-tool-group',
  ]) expect(container.querySelector(`[data-slot="${slot}"]`)).not.toBeNull()
  expect(container.querySelector('[data-slot="tool-pane-tab-viewport"]')?.hasAttribute('data-more-start')).toBe(true)
  expect(container.querySelector('[data-slot="tool-pane-tab-viewport"]')?.hasAttribute('data-more-end')).toBe(true)
  expect(container.querySelector('[data-slot="tool-pane-notice"]')?.getAttribute('data-placement')).toBe('bottom')
  expect(container.querySelector('button')?.textContent).toBe('Reload')
})

it('grounds a guest page on the white a page assumes, whatever the theme', () => {
  const guest = renderToStaticMarkup(<ToolPaneGuest title="page" src="about:blank" />)
  expect(guest).toMatch(/^<iframe/)
  expect(guest).toContain('bg-(--hd-external-canvas)')
  expect(guest).not.toContain('bg-(--hd-card)')
  expect(guest).not.toContain('data-framed')
  expect(guest).not.toContain('shadow-(--hd-hairline)')

  const framed = renderToStaticMarkup(<ToolPaneGuest as="webview" framed src="about:blank" />)
  expect(framed).toMatch(/^<webview/)
  expect(framed).toContain('data-framed')
  expect(framed).toContain('rounded-(--hd-radius-sm)')
  expect(framed).toContain('shadow-(--hd-hairline)')
  // A device keeps its own width: a guest the stage may shrink renders a
  // desktop preset as a narrow portrait page.
  expect(framed).toContain('flex-none')
  expect(framed).not.toContain('flex-1')
  expect(framed).not.toContain('size-full')
})

it('sets a device-sized guest on the muted stage, and leaves an unframed stage bare', () => {
  const bare = renderToStaticMarkup(<ToolPaneStage>guest</ToolPaneStage>)
  expect(bare).not.toContain('bg-(--hd-muted)')
  expect(bare).not.toContain('data-framed')

  const framed = renderToStaticMarkup(<ToolPaneStage framed>guest</ToolPaneStage>)
  expect(framed).toContain('data-framed')
  expect(framed).toContain('bg-(--hd-muted)')
  expect(framed).toContain('justify-center')
})

it('stands a bar of the tool’s own controls on the find bar’s rung as a floor, and wraps them, so a narrow row grows instead of clipping', () => {
  const tools = renderToStaticMarkup(<ToolPaneBar variant="tools" role="toolbar" aria-label="Repository actions">verbs</ToolPaneBar>)
  expect(tools).toContain('role="toolbar"')
  expect(tools).toContain('data-variant="tools"')
  // A floor, not a height: the caller's controls may take a second line.
  expect(tools).toContain('min-h-9')
  expect(tools).not.toMatch(/(?<![\w-])h-9(?![\w-])/)
  // It wraps: a narrow pane's controls take a second line and the bar grows.
  expect(tools).toMatch(/(?<![\w-])flex-wrap(?![\w-])/)
  // The same rung, edge and ground as the find bar it stands beside.
  const find = renderToStaticMarkup(<ToolPaneBar variant="find">find</ToolPaneBar>)
  expect(find).toMatch(/(?<![\w-])h-9(?![\w-])/)
  for (const bar of [tools, find]) {
    expect(bar).toContain('border-b')
    expect(bar).toContain('bg-(--hd-card)')
  }
})

it('draws a document tab’s part in a reorder with the sortable part’s own mark', async () => {
  const { sortableItemClass } = await import('./sortable-list')
  const { ToolPaneDocumentTab } = await import('./tool-pane')
  const host = document.createElement('div')
  host.innerHTML = renderToStaticMarkup(<ToolPaneDocumentTab data-drop="before">Docs</ToolPaneDocumentTab>)
  const classes = host.firstElementChild?.className.split(' ') ?? []
  for (const token of sortableItemClass('horizontal').split(' ')) expect(classes).toContain(token)
})

it('aligns a receipt header with the shared reading inset', () => {
  const header = renderToStaticMarkup(<ToolPaneHeader title="Team" variant="window" contentInset="reading" />)
  expect(header).toContain('pl-[calc(var(--hd-space-6)+var(--hd-table-edge)+var(--hd-border-width))]')
})

it('aligns a page header with its reading column while preserving the window corner', () => {
  const header = renderToStaticMarkup(<ToolPaneHeader title="Team" variant="window" corner contentInset="page" />)
  expect(header).toContain('pl-[max(var(--hd-space-6),var(--titlebar-inset,0px))]')
})

it('a reading-table header owns the same content inset as its table', () => {
  const header = renderToStaticMarkup(<ToolPaneHeader title="Jobs" contentInset="reading-table" />)
  expect(header).toContain('pl-[calc(var(--hd-space-6)+var(--hd-table-edge))]')
  expect(header).toContain('pr-(--hd-space-6)')
  const withIcon = renderToStaticMarkup(<ToolPaneHeader title="Jobs" icon={<span>mark</span>} contentInset="reading-table" />)
  expect(withIcon).toContain('pl-[calc(var(--hd-space-6)+var(--hd-table-edge)-var(--hd-space-4)-var(--hd-bar-gap))]')
})
