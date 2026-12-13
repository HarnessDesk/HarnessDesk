import { act, useRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import css from './MainDestination.module.css?raw'
import { PopoverSurface } from './Popover'
import { DestinationBody, MainDestination } from './MainDestination'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement, root: Root
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove() })

it('keeps work and page input identity while only one main layer is interactive', () => {
  const render = (page: boolean) => act(() => root.render(<MainDestination page={page}
    work={<textarea aria-label="Draft" defaultValue="Remember this draft" />}
    pages={<DestinationBody active={page} id="library"><input aria-label="Query" defaultValue="remembered query" /></DestinationBody>} />))
  render(false)
  const draft = host.querySelector('textarea')!, query = host.querySelector('input')!
  draft.value = 'Edited draft'; query.value = 'Edited query'
  render(true)
  const work = host.querySelector<HTMLElement>('[data-slot="retained-work"]')!
  const pages = host.querySelector<HTMLElement>('[data-slot="destination-pages"]')!
  expect(work.hidden).toBe(false); expect(work.hasAttribute('data-hidden')).toBe(true); expect(work.hasAttribute('inert')).toBe(true)
  expect(pages.hidden).toBe(false); expect(pages.hasAttribute('inert')).toBe(false)
  expect(host.querySelector('textarea')).toBe(draft); expect(draft.value).toBe('Edited draft')
  render(false)
  expect(work.hidden).toBe(false); expect(work.hasAttribute('data-hidden')).toBe(false); expect(work.hasAttribute('inert')).toBe(false)
  expect(pages.hidden).toBe(true); expect(pages.hasAttribute('inert')).toBe(true)
  expect(host.querySelector('input')).toBe(query); expect(query.value).toBe('Edited query')
  const body = host.querySelector<HTMLElement>('[data-page-destination="library"]')!
  expect(body.hidden).toBe(true); expect(body.hasAttribute('inert')).toBe(true)
})

it('retained native work keeps its layout box while hidden outside the clipped destination', () => {
  expect(css).toMatch(/\.work\[data-hidden\]\s*\{[^}]*visibility:\s*hidden/)
  expect(css).toMatch(/\.work\[data-hidden\]\s*\{[^}]*pointer-events:\s*none/)
  expect(css).toMatch(/\.work\[data-hidden\]\s*\{[^}]*transform:\s*translateX\(-101%\)/)
})

it('reserves a stable scrollbar gutter only when a destination requests it', () => {
  act(() => root.render(<>
    <DestinationBody active id="settings" stableGutter><input aria-label="Settings input" /></DestinationBody>
    <DestinationBody active={false} id="library"><input aria-label="Library input" /></DestinationBody>
  </>))
  const settings = host.querySelector<HTMLElement>('[data-page-destination="settings"]')!
  const library = host.querySelector<HTMLElement>('[data-page-destination="library"]')!
  expect(settings.hasAttribute('data-stable-gutter')).toBe(true)
  expect(library.hasAttribute('data-stable-gutter')).toBe(false)
  expect(library.hidden).toBe(true)
  expect(library.hasAttribute('inert')).toBe(true)
  expect(css).toMatch(/\.body\[data-stable-gutter\]\s*\{[^}]*scrollbar-gutter:\s*stable\s*;/)
  expect(css).not.toMatch(/\.body\s*\{[^}]*scrollbar-gutter:/)
})

it('dismisses an anchored recipient picker when its retained work becomes inactive', async () => {
  const Work = () => {
    const anchor = useRef<HTMLTextAreaElement>(null)
    const [open, setOpen] = useState(true)
    return <><textarea ref={anchor} defaultValue="Remember this draft @" />
      {open && <PopoverSurface anchor={anchor} role="listbox" onDismiss={() => setOpen(false)}>Recipients</PopoverSurface>}
    </>
  }
  const draw = (page: boolean) => act(async () => root.render(<MainDestination page={page} work={<Work />} pages={<input aria-label="Search settings" />} />))
  await draw(false)
  const draft = host.querySelector('textarea')!
  expect(document.body.querySelector('[role="listbox"]')).not.toBeNull()
  await draw(true)
  expect(document.body.querySelector('[role="listbox"]')).toBeNull()
  expect(host.querySelector('textarea')).toBe(draft)
  expect(draft.value).toBe('Remember this draft @')
  expect(host.querySelector('[data-slot="retained-work"]')?.hasAttribute('data-hidden')).toBe(true)
})

it('takes the keyboard into a page that opens and gives it back when the page closes (#2396)', () => {
  const render = (page: boolean) => act(() => root.render(<MainDestination page={page}
    work={<textarea aria-label="Draft" />}
    pages={<DestinationBody active={page} id="settings"><h1>General</h1><button>Something</button></DestinationBody>} />))
  render(false)
  const draft = host.querySelector('textarea')!
  draft.focus()
  render(true)
  const title = host.querySelector('h1')!
  expect(document.activeElement).toBe(title)
  expect(title.tabIndex).toBe(-1)
  render(false)
  expect(document.activeElement).toBe(draft)
})

it('waits for a page still loading, and keeps a focus the page or the person chose (#2396)', async () => {
  const Page = ({ loaded, field }: { loaded: boolean; field?: boolean }) => <MainDestination page
    work={<textarea aria-label="Draft" />}
    pages={<DestinationBody active id="library">{loaded ? field ? <><h1>Library</h1><input aria-label="Search" data-page-focus autoFocus /></> : <h1>Library</h1> : <p>Loading page…</p>}</DestinationBody>} />
  act(() => root.render(<Page loaded={false} />))
  expect(document.activeElement).toBe(document.body)
  // The page's title arrives later; the observer that waits for it runs as a microtask.
  await act(async () => { root.render(<Page loaded />) })
  expect(document.activeElement).toBe(host.querySelector('h1'))
  act(() => root.unmount())
  root = createRoot(host)
  act(() => root.render(<Page loaded field />))
  expect(document.activeElement).toBe(host.querySelector('input'))
})

it('names the work in front as the screen\'s level-one heading (#2400)', () => {
  act(() => root.render(<MainDestination page={false} heading="Fix the checkout" work={<p>Transcript</p>} pages={null} />))
  const heading = host.querySelector('[data-slot="retained-work"] h1')!
  expect(heading.textContent).toBe('Fix the checkout')
  expect(heading.className).toContain('sr-only')
  // A page in front brings its own h1; the work's would be the first heading, ahead of it, and unseen.
  act(() => root.render(<MainDestination page heading="Fix the checkout" work={<p>Transcript</p>} pages={<DestinationBody active id="settings"><h1>General</h1></DestinationBody>} />))
  expect([...host.querySelectorAll('h1')].map(one => one.textContent)).toEqual(['General'])
})
