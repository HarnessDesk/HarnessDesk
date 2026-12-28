import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { LeftColumnGroup, LeftColumnRow, LeftColumnSeat, LeftColumnTop } from './LeftColumn'
import { FolderIcon } from '../../components/Icons'
import sheet from './LeftColumn.module.css?raw'
import styles from './LeftColumn.module.css'
import { DisclosureChevron } from '../ui/disclosure-chevron'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let container: HTMLDivElement, root: Root
beforeEach(() => { container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container) })
afterEach(() => { act(() => root.unmount()); container.remove() })
const mount = (node: ReactNode) => act(() => root.render(node))
const button = (name: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!

test('a missing icon reserves its column; the only trailing action does not open its row', () => {
  const open = vi.fn(), more = vi.fn()
  mount(<LeftColumnGroup label="Projects">
    <LeftColumnRow label="Release notes · 長い会話名" onClick={open}
      trailing={{ kind: 'count', value: 3, label: '3 held messages' }}
      action={{ label: 'Actions for Release notes', onClick: more }} />
    <LeftColumnRow label="Another conversation" icon={<FolderIcon size={16} />} onClick={open} />
  </LeftColumnGroup>)
  expect(container.querySelectorAll('[data-slot="sidebar-menu-icon"]')).toHaveLength(2)
  expect(container.querySelectorAll('[data-left-trailing]')).toHaveLength(2)
  act(() => button('Actions for Release notes').click())
  expect(more).toHaveBeenCalledOnce()
  expect(open).not.toHaveBeenCalled()
  expect(container.querySelector('button button')).toBeNull()
  act(() => button('Another conversation').click())
  expect(open).toHaveBeenCalledOnce()
})

test('the column top stays clear and the quiet seat has a separator hairline', () => {
  mount(<>
    <LeftColumnTop shown settings={false} back={false} forward={false} toggle={() => {}} goBack={() => {}}
      goForward={() => {}} search={<button aria-label="Search everything" />} />
    <LeftColumnSeat menu={<button>Seat</button>} settingsOpen={false} onSettings={() => {}} />
  </>)
  const bars = [...container.querySelectorAll<HTMLElement>('[data-slot="bar"]')]
  expect(bars).toHaveLength(2)
  expect(bars.map(bar => bar.getAttribute('data-rule'))).toEqual([null, 'top'])
})

test('a name too long for the row is cut between words, and is still the whole name to everything else', () => {
  const name = 'Checkout summary on small phones held upright'
  // The row is thirty letters wide, and a letter is one pixel.
  const box = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return { width: this.dataset.part === 'ruler' ? this.textContent!.length : 30 } as DOMRect
  })
  try {
    mount(<><LeftColumnRow label={name} title={`${name} · Draft`} differsAt={name.indexOf('upright')} onClick={() => {}} /><LeftColumnRow label="Short name" /></>)
    const row = button(name)
    expect(row.querySelector('[data-cut]')?.getAttribute('data-cut')).toBe('Checkout summary on … upright')
    expect(row.textContent).toBe(name)
    expect(row.getAttribute('title')).toBe(`${name} · Draft`)
    // The name's own direction, so a right-to-left one ends in its ellipsis on the left.
    expect(row.querySelector('[data-cut]')?.getAttribute('dir')).toBe('auto')
    expect(button('Short name').querySelector('[data-cut]')).toBeNull()
    expect(container.querySelector('bdi')).toBeNull()
  } finally { box.mockRestore() }
})

test('Settings keeps only the sidebar toggle in the column top row', () => {
  mount(<LeftColumnTop shown settings back goBack={() => {}} forward goForward={() => {}}
    toggle={() => {}} search={<button aria-label="Search everything" />}
    modeSwitch={{ value: 'editor', onChange: vi.fn(), disabled: false, disabledTitle: 'Unavailable' }} />)
  expect([...container.querySelectorAll('button')].map(one => one.getAttribute('aria-label'))).toEqual(['Hide sidebar'])
})

test('a row menu is beside its opener and remains the only trailing control', () => {
  mount(<LeftColumnRow label="New session" menu={{ label: 'More ways to start', content: () => <div>Start choices</div> }} />)
  expect(container.querySelectorAll('[data-left-trailing] button')).toHaveLength(1)
  expect(container.querySelector('button button')).toBeNull()
})

test('a foldable heading puts the disclosure directly after its name, outside the trailing action', () => {
  mount(<LeftColumnRow project label="Storefront" icon={<DisclosureChevron open size="xs" />} expanded action={{ kind: 'new', label: 'New session', onClick: vi.fn() }} />)
  const name = button('Storefront').querySelector('[data-left-fold-name]') ?? button('Storefront').querySelector('[data-slot="sidebar-menu-label-content"]')!
  const arrow = button('Storefront').querySelector('[data-slot="disclosure-chevron"]')!
  expect(arrow).not.toBeNull()
  expect(name.nextElementSibling).toBe(arrow)
  expect(button('Storefront').querySelector('[data-slot="sidebar-menu-icon"]')).toBeNull()
  expect(arrow.closest('[data-left-trailing]')).toBeNull()
  expect(arrow.getAttribute('data-size')).toBe('xs')
  expect(arrow.getAttribute('data-tone')).toBe('neutral')
  expect(arrow.hasAttribute('data-open')).toBe(true)
})

test('open disclosures hide at rest and reveal on heading hover or keyboard focus; folded disclosures remain visible', () => {
  // jsdom has no pointer or keyboard modality. Exercise the real visibility
  // cascade with those pseudo states represented by test attributes; the
  // browser contract below exercises actual hover and focus-visible.
  const visibility = [...sheet.matchAll(/([^{}]+)\{([^{}]+)\}/g)]
    .filter(([, , body]) => body!.includes('visibility:'))
    .map(([, selector, body]) => `${selector}{${body}}`).join('\n')
    .replace(/\.([\w-]+)/g, (match, name: string) => styles[name] ? `.${styles[name]}` : match)
    .replaceAll(':hover', '[data-test-hover]')
    .replaceAll(':focus-visible', '[data-test-focus-visible]')
    .replaceAll(':focus-within', '[data-test-focus-within]')
  const css = document.createElement('style')
  css.textContent = visibility
  document.head.append(css)
  try {
    mount(<LeftColumnRow project label="Storefront" icon={<DisclosureChevron open size="xs" />} expanded
      action={{ kind: 'new', label: 'New session', onClick: vi.fn() }} />)
    const heading = button('Storefront'), row = heading.parentElement!
    const arrow = heading.querySelector('[data-slot="disclosure-chevron"]')!
    expect(arrow).not.toBeNull()
    expect(getComputedStyle(arrow).visibility).toBe('hidden')
    row.setAttribute('data-test-focus-within', '')
    expect(getComputedStyle(button('New session')).visibility).toBe('hidden')
    row.setAttribute('data-test-hover', '')
    expect(getComputedStyle(arrow).visibility).toBe('visible')
    expect(getComputedStyle(button('New session')).visibility).toBe('visible')
    row.removeAttribute('data-test-hover')
    act(() => heading.focus())
    heading.setAttribute('data-test-focus-visible', '')
    expect(getComputedStyle(arrow).visibility).toBe('visible')
    expect(getComputedStyle(button('New session')).visibility).toBe('visible')
    heading.removeAttribute('data-test-focus-visible')
    expect(getComputedStyle(arrow).visibility).toBe('hidden')
    expect(getComputedStyle(button('New session')).visibility).toBe('hidden')
    mount(<LeftColumnRow project label="Storefront" expanded={false} />)
    expect(getComputedStyle(arrow).visibility).toBe('visible')
    expect(arrow.hasAttribute('data-open')).toBe(false)
  } finally { css.remove() }
})

test('keeps the trailing values out of the label’s space', () => {
  const label = 'An agent supplied destination label long enough to reach its count'
  mount(<LeftColumnRow label={label} trailing={{ kind: 'count', value: 25, label: '25 accounts' }} />)
  const row = container.querySelector('[data-left-row]')!
  const text = row.querySelector('[data-slot="sidebar-menu-label"]')!
  const trail = row.querySelector('[data-left-trailing]')!
  expect(text.className).toContain('truncate')
  expect(trail.textContent).toBe('25')
  expect(trail.parentElement).toBe(row)
  expect(text.contains(trail)).toBe(false)
  expect(sheet).toMatch(/\.button \[data-slot='sidebar-menu-label'\]\s*\{\s*padding-inline-end: var\(--hd-icon-target\);/)
  expect(sheet).toMatch(/\.trailing\s*\{[^}]*position: absolute;[^}]*width: var\(--hd-icon-target\);/)
  expect(sheet).toMatch(/\.row\s*\{[^}]*height: var\(--hd-left-row-h\);/)
})


test('the mode switch ends the top row and selects a mode without running history', () => {
  const change = vi.fn(), back = vi.fn()
  const draw = (value: 'conversation' | 'editor') => mount(<LeftColumnTop shown settings={false} back forward
    toggle={() => {}} goBack={back} goForward={() => {}} search={<button aria-label="Search everything" />}
    modeSwitch={{ value, onChange: change, disabled: false, disabledTitle: 'Unavailable' }} />)
  draw('conversation')
  expect([...container.querySelectorAll('button')].map(one => one.getAttribute('aria-label')))
    .toEqual(['Hide sidebar', 'Search everything', 'Back', 'Forward', 'Conversation mode', 'Editor mode'])
  expect(button('Conversation mode').getAttribute('aria-pressed')).toBe('true')
  expect(button('Editor mode').getAttribute('aria-pressed')).toBe('false')
  expect(button('Editor mode').getAttribute('aria-keyshortcuts')).toBe('Meta+G')
  act(() => button('Editor mode').click())
  expect(change).toHaveBeenCalledWith('editor')
  expect(back).not.toHaveBeenCalled()
  draw('editor')
  expect(button('Editor mode').getAttribute('aria-pressed')).toBe('true')
  act(() => button('Conversation mode').click())
  expect(change).toHaveBeenLastCalledWith('conversation')
})

test('an unavailable mode switch explains only Editor and keeps Conversation’s own title', () => {
  const change = vi.fn(), title = "Editor mode opens a conversation's files"
  mount(<LeftColumnTop shown settings={false} back={false} forward={false} toggle={() => {}} goBack={() => {}}
    goForward={() => {}} search={null}
    modeSwitch={{ value: 'conversation', onChange: change, disabled: true, disabledTitle: title }} />)
  for (const name of ['Conversation mode', 'Editor mode']) {
    const control = button(name)
    expect(control).not.toBeNull()
    expect(control.disabled).toBe(true)
    expect(control.title).toBe(name === 'Editor mode' ? title : 'Conversation mode (⌘G)')
    act(() => control.click())
  }
  expect(container.querySelector('[data-mode-switch]')?.hasAttribute('title')).toBe(false)
  expect(change).not.toHaveBeenCalled()
})


test('a group keeps its children directly and card numbers use meta numeric text', () => {
  mount(<LeftColumnGroup label="Projects"><LeftColumnRow label="Writer" trailing={{ kind: 'mark', label: 'Working', icon: <span />, prefix: '#4' }} /></LeftColumnGroup>)
  expect(container.querySelector('[data-left-group] > [data-slot="sidebar-menu"]')).toBeNull()
  const prefix = container.querySelector('[data-left-mark-prefix]')!
  expect(prefix.getAttribute('data-slot')).toBe('text')
  expect(prefix.getAttribute('data-role')).toBe('meta')
  expect(prefix.classList.contains('tabular-nums')).toBe(true)
})


test('a Team keeps its icon and name beside a separate trailing fold control', () => {
  const open = vi.fn(), toggle = vi.fn()
  mount(<LeftColumnRow label="Build" icon={<FolderIcon size={16} />} disclosure={{ open: true, onToggle: toggle }} onClick={open} />)
  const row = button('Build').parentElement!
  const control = button('Hide the agents in Build')
  expect(button('Build').querySelector('[data-left-fold-name]')?.textContent).toBe('Build')
  expect(control.parentElement).toBe(row)
  expect(button('Build').contains(control)).toBe(false)
  expect(control.tabIndex).toBe(-1)
  expect(control.className).not.toContain('gutterDisclosure')
  expect(control.querySelector('[data-slot="disclosure-chevron"]')?.getAttribute('data-size')).toBe('xs')
  act(() => control.click())
  expect(toggle).toHaveBeenCalledOnce()
  expect(open).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(button('Build'))
  act(() => button('Build').click())
  expect(open).toHaveBeenCalledOnce()
})


test('Team fold controls use the project visibility rule without changing label weight', () => {
  const visibility = [...sheet.matchAll(/([^{}]+)\{([^{}]+)\}/g)]
    .filter(([, , body]) => body!.includes('visibility:'))
    .map(([, selector, body]) => `${selector}{${body}}`).join('\n')
    .replace(/\.([\w-]+)/g, (match, name: string) => styles[name] ? `.${styles[name]}` : match)
    .replaceAll(':hover', '[data-test-hover]').replaceAll(':focus-visible', '[data-test-focus-visible]')
  const css = document.createElement('style'); css.textContent = visibility; document.head.append(css)
  try {
    const draw = (open: boolean) => mount(<LeftColumnRow label="Build" disclosure={{ open, onToggle: vi.fn() }} />)
    draw(true)
    const control = button('Hide the agents in Build'), row = control.parentElement!
    expect(getComputedStyle(control).visibility).toBe('hidden')
    row.setAttribute('data-test-hover', '')
    expect(getComputedStyle(control).visibility).toBe('visible')
    row.removeAttribute('data-test-hover')
    button('Build').setAttribute('data-test-focus-visible', '')
    expect(getComputedStyle(control).visibility).toBe('visible')
    button('Build').removeAttribute('data-test-focus-visible')
    draw(false)
    expect(getComputedStyle(button('Show the agents in Build')).visibility).toBe('visible')
  } finally { css.remove() }
})


test('a state mark explains itself on hover while its accessible name stays the word', () => {
  mount(<LeftColumnRow label="Writer" trailing={{ kind: 'mark', label: 'Needs you', title: 'Needs you: waiting for your answer.', icon: <span /> }} />)
  const mark = container.querySelector('[data-left-mark]')!
  expect(mark.getAttribute('aria-label')).toBe('Needs you')
  expect(mark.getAttribute('title')).toBe('Needs you: waiting for your answer.')
  // Pointing at the row hides the mark behind its ⋯ button, so the row's own hover says it too (round 19).
  expect(button('Writer').title).toBe('Writer\nNeeds you: waiting for your answer.')
})

test('a mark that already names its row is not preceded by the name again', () => {
  mount(<LeftColumnRow label="checkout.ts" trailing={{ kind: 'mark', label: 'M', title: 'checkout.ts: modified', icon: <span /> }} />)
  expect(button('checkout.ts').title).toBe('checkout.ts: modified')
})

test('a row with no state mark, or only a count, keeps its own hover', () => {
  mount(<LeftColumnRow label="Writer" title="Writer · storefront" trailing={{ kind: 'count', value: 3, label: '3 agents' }} />)
  expect(button('Writer').title).toBe('Writer · storefront')
})

test('a card prefix shares the full-width label slot while its text keeps intrinsic space', () => {
  mount(<LeftColumnRow label="Writer" trailing={{ kind: 'mark', label: 'Working', icon: <span />, prefix: '#12345' }} />)
  const label = button('Writer').querySelector('[data-slot="sidebar-menu-label"]')!
  expect(container.querySelector('[data-left-mark-prefix]')?.parentElement).toBe(label)
  expect(label.querySelector('[data-slot="sidebar-menu-label-content"]')?.textContent).toBe('Writer')
})

test('the seat owns an inset slot directly above its hairline', () => {
  mount(<LeftColumnSeat above={<div data-sign-in-notice>Finish in your browser</div>} menu={<button>Seat</button>} settingsOpen={false} onSettings={() => {}} />)
  const notice = container.querySelector('[data-left-seat-above]')!
  expect(notice.querySelector('[data-sign-in-notice]')).not.toBeNull()
  expect(notice.nextElementSibling?.getAttribute('data-rule')).toBe('top')
})

test('a badge is a word on the label line, after the name, the fold and any prefix, never a second line or the trailing slot', () => {
  mount(<LeftColumnGroup label="Projects">
    <LeftColumnRow project label="Storefront" expanded badge={<span>2 repos</span>} />
    <LeftColumnRow label="Plain row" badge={<span>3 repos</span>} />
    <LeftColumnRow label="Prefixed row" badge={<span>4 repos</span>} trailing={{ kind: 'mark', icon: <span>!</span>, label: 'Held', prefix: 'M' }} />
    <LeftColumnRow label="No badge" />
  </LeftColumnGroup>)
  const rows = [...container.querySelectorAll<HTMLElement>('[data-left-row]')]
  expect(rows).toHaveLength(4)
  for (const [index, words] of ['2 repos', '3 repos', '4 repos'].entries()) {
    const line = rows[index]!.querySelector('[data-slot="sidebar-menu-label"]')!
    expect(line.textContent).toContain(words)
    expect(rows[index]!.querySelector('[data-left-trailing]')!.textContent).not.toContain(words)
    expect(rows[index]!.hasAttribute('data-left-badged')).toBe(true)
  }
  expect(rows[3]!.hasAttribute('data-left-badged')).toBe(false)
  expect(rows[3]!.querySelector(`.${styles.badge}`)).toBeNull()
  // The accessible name is still the row's own label; the badge is what the row says besides, so it describes it.
  const described = button('Storefront').getAttribute('aria-describedby')!
  expect(container.querySelector(`[id="${described}"]`)?.textContent).toBe('2 repos')
  expect(button('No badge').hasAttribute('aria-describedby')).toBe(false)
  expect(rows[0]!.querySelectorAll('[data-slot="sidebar-menu-label"]')).toHaveLength(1)
  // The fold still follows the name directly; the badge follows the fold.
  const name = rows[0]!.querySelector('[data-left-fold-name]')!, fold = rows[0]!.querySelector('[data-slot="disclosure-chevron"]')!
  expect(name.nextElementSibling).toBe(fold)
  expect(fold.compareDocumentPosition(rows[0]!.querySelector(`.${styles.badge}`)!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  // After a labelEnd prefix, never before it.
  const prefix = rows[2]!.querySelector('[data-left-mark-prefix]')!, badge = rows[2]!.querySelector(`.${styles.badge}`)!
  expect(prefix.compareDocumentPosition(badge) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(sheet).toMatch(/\.badge\s*\{[^}]*flex: none;[^}]*margin-inline-start: var\(--hd-space-1\);/)
})

test('the Settings gear is named Settings and its hover gives the shortcut', () => {
  mount(<LeftColumnSeat menu={<button>Seat</button>} settingsOpen={false} onSettings={() => {}} />)
  const gear = container.querySelector('[aria-label="Settings"]')!
  expect(gear.getAttribute('title')).toBe('Settings (⌘,)')
})

test('the Settings page list leaves its rows room for a whole focus ring inside its scroller', () => {
  // A scroller clips at its padding edge; the ring's reach is padding inside it and margin back off it.
  expect(sheet).toMatch(/\.settingsList\s*\{\s*margin-inline: calc\(-1 \* var\(--hd-ring-reach\)\);/)
  // A group is full width by default, and a full width plus this margin pushed every row past the column's edge.
  expect(sheet).toContain('.settingsList > [data-left-group] { width: auto;')
})
