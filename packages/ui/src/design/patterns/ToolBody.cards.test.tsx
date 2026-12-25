import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ToolBody, ToolEntries, ToolFold, ToolRow, ToolSection } from './ToolBody'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => { container = document.createElement('div'); document.body.append(container); root = createRoot(container) })
afterEach(() => { act(() => root.unmount()); container.remove() })

const card = (label: string) => container.querySelector<HTMLElement>(`[data-slot="tool-section"][aria-label="${label}"]`)!

it('stands two entries further apart than the lines of one', () => {
  act(() => root.render(<ToolEntries entries={[{ key: 'a', content: <><p>One</p><p>Open</p></> }, { key: 'b', content: <p>Two</p> }]} />))
  const list = container.querySelector<HTMLElement>('[data-slot="tool-entries"]')!
  expect([...list.children].map(each => each.textContent)).toEqual(['OneOpen', 'Two'])
  expect(list.className).toContain('gap-(--hd-space-3)')
  expect(list.firstElementChild!.className).toContain('gap-(--hd-space-1)')
})

it('draws each section as a card with its summary in the header', () => {
  act(() => root.render(<ToolBody><ToolSection label="Seats" value={2}><p>AlphaWorking</p></ToolSection></ToolBody>))
  expect(card('Seats').className).toContain('rounded-(--hd-panel-card-radius)')
  expect(card('Seats').querySelector('[data-slot="tool-section-value"]')?.textContent).toBe('2')
  expect(card('Seats').querySelector('p')?.textContent).toBe('AlphaWorking')
})

it('a folding card keeps its value while folded and opens from its header', () => {
  act(() => root.render(<ToolSection label="Board" value="2 open" fold defaultOpen={false}><p>#4 Retry</p></ToolSection>))
  const toggle = card('Board').querySelector<HTMLButtonElement>('[data-slot="tool-section-fold"]')!
  const body = card('Board').querySelector<HTMLElement>('[data-slot="tool-section-body"]')!
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
  expect(body.hidden).toBe(true)
  expect(card('Board').hasAttribute('data-folded')).toBe(true)
  expect(card('Board').querySelector('[data-slot="tool-section-value"]')?.textContent).toBe('2 open')
  act(() => toggle.click())
  expect(toggle.getAttribute('aria-expanded')).toBe('true')
  expect(body.hidden).toBe(false)
  expect(toggle.getAttribute('aria-controls')).toBe(body.id)
})

it('a card that does not fold has no disclosure', () => {
  act(() => root.render(<ToolSection label="Run" value="Running">Facts</ToolSection>))
  expect(card('Run').querySelector('[data-slot="tool-section-fold"]')).toBeNull()
  expect(card('Run').hasAttribute('data-folded')).toBe(false)
})

it('the fold line hides the rest until asked', () => {
  act(() => root.render(<ToolSection label="Run">
    <ToolFold label="All facts"><p>Rounds 2</p></ToolFold>
  </ToolSection>))
  const fold = container.querySelector<HTMLButtonElement>('[data-slot="tool-fold"] button')!
  expect(container.textContent).not.toContain('Rounds 2')
  act(() => fold.click())
  expect(fold.getAttribute('aria-expanded')).toBe('true')
  expect(container.textContent).toContain('Rounds 2')
})


it('a row opens from anywhere on it, keeps its action outside the fold, and shows its name whole once open', () => {
  const stop = vi.fn()
  act(() => root.render(<ToolSection label="Servers">
    <ToolRow mark={<i />} name="terminal-find-preview" title="pnpm dev" reading="14h" action={<button onClick={stop}>Stop</button>} detail="127.0.0.1:5173" foldLabel="Log for terminal-find-preview"><p>ready</p></ToolRow>
    <ToolRow mark={<i />} name="Nothing to open" reserveAction />
  </ToolSection>))
  const [row, plain] = [...container.querySelectorAll<HTMLElement>('[data-slot="tool-row"]')]
  const fold = row!.querySelector<HTMLButtonElement>('[data-disclosure]')!, name = row!.querySelector('[data-tool-row-name]')!
  expect(fold.getAttribute('aria-label')).toBe('Log for terminal-find-preview')
  expect(fold.title).toBe('pnpm dev')
  expect(fold.querySelector('button')).toBeNull()
  expect(name.className).toContain('truncate')
  expect(container.textContent).not.toContain('ready')
  act(() => row!.querySelector<HTMLButtonElement>('[data-slot="tool-row-action"] button')!.click())
  expect(stop).toHaveBeenCalledTimes(1)
  expect(fold.getAttribute('aria-expanded')).toBe('false')
  act(() => fold.click())
  expect(container.textContent).toContain('ready')
  expect(name.className).not.toContain('truncate')
  expect(plain!.querySelector('[data-disclosure]')).toBeNull()
  expect(plain!.querySelector('[data-slot="tool-row-action"]')).not.toBeNull()
})

it('uses the summary as part of the disclosure target while keeping title actions independent', () => {
  const action = vi.fn()
  act(() => root.render(<ToolSection label="Background tasks" value="2 running" fold action={<button onClick={action}>Clear</button>}><input aria-label="Task filter" defaultValue="watch" /></ToolSection>))
  const section = card('Background tasks')
  const toggle = section.querySelector<HTMLButtonElement>('[data-slot="tool-section-fold"]')!
  const summary = section.querySelector<HTMLElement>('[data-slot="tool-section-value"]')!
  expect(toggle.contains(summary)).toBe(true)
  act(() => summary.click())
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
  expect(section.querySelector<HTMLElement>('[data-slot="tool-section-body"]')!.hidden).toBe(true)
  const clear = [...section.querySelectorAll('button')].find(one => one.textContent === 'Clear')!
  expect(toggle.contains(clear)).toBe(false)
  act(() => clear.click())
  expect(action).toHaveBeenCalledOnce()
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
  act(() => toggle.click())
  expect(section.querySelector<HTMLInputElement>('input')!.value).toBe('watch')
})


it('keeps long labels and summaries named while the disclosure and independent action can shrink in a narrow header', () => {
  const label = `Selected ${'step'.repeat(200)}`, value = 'revision'.repeat(200)
  act(() => root.render(<ToolSection label={label} value={value} fold action={<button aria-label="Record actions">More</button>}>Facts</ToolSection>))
  const section = card(label)
  const toggle = section.querySelector<HTMLButtonElement>('[data-slot="tool-section-fold"]')!
  expect(toggle.getAttribute('aria-label')).toBe(label)
  const summary = section.querySelector<HTMLElement>('[data-slot="tool-section-value"]')!
  expect(toggle.getAttribute('aria-describedby')).toBe(summary.id)
  expect(summary.title).toBe(value)
  expect(summary.className).toContain('min-w-0')
  expect(summary.className).toContain('truncate')
  // The label is the card's name: the value gives way first ("Background ta…" beside "1 finished" was backwards).
  expect(summary.className).toContain('flex-1')
  expect(summary.className).not.toMatch(/\bshrink-0\b/)
  expect(section.querySelector('[data-slot="tool-section-actions"]')?.className).toContain('shrink-0')
  toggle.focus()
  act(() => toggle.click())
  expect(document.activeElement).toBe(toggle)
  expect(toggle.type).toBe('button')
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
})

it('a card named by a sentence wraps it, so the state beside it is whole', () => {
  const label = '#5 · Approve the reviewed change, or send it back with what is missing'
  act(() => root.render(<ToolSection label={label} wrapLabel value="Needs you" fold>Facts</ToolSection>))
  const summary = card(label).querySelector<HTMLElement>('[data-slot="tool-section-value"]')!
  expect(summary.textContent).toBe('Needs you')
  // It keeps its width, and a sentence of a status still leaves the name its half.
  expect(summary.className).toContain('shrink-0')
  expect(summary.className).toContain('max-w-1/2')
  const name = [...card(label).querySelectorAll<HTMLElement>('[data-slot="tool-section-fold"] > *')].find(one => one.textContent === label)!
  expect(name.className).toContain('whitespace-normal')
  expect(name.className).not.toMatch(/\btruncate\b/)
})

it('a pinned head stays in view on the card\'s own ground while the card scrolls in a shorter box; an unpinned one scrolls away', () => {
  act(() => root.render(<><ToolSection label="Away" pinHead action={<button>Dismiss</button>}><p>Rows</p></ToolSection><ToolSection label="Plain"><p>Rows</p></ToolSection></>))
  const head = (label: string) => card(label).querySelector<HTMLElement>('[data-slot="group-label"]')!
  expect(head('Away').className).toContain('sticky')
  expect(head('Away').className).toContain('bg-(--hd-panel-card-fill)')
  expect(head('Away').textContent).toContain('Dismiss')
  expect(head('Plain').className).not.toContain('sticky')
})
