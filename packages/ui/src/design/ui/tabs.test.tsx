import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { compile } from 'tailwindcss'
import themeSheet from 'tailwindcss/theme.css?raw'
import utilitiesSheet from 'tailwindcss/utilities.css?raw'
import { expect, it } from 'vitest'
import { Tabs, TabsList, TabsTrigger } from './tabs'

it('keeps a section tab focus outline inside a scrolling strip', () => {
 const container=document.createElement('div')
 document.body.append(container)
 const root=createRoot(container)
 try {
  act(()=>root.render(<Tabs value="overview"><TabsList variant="section"><TabsTrigger value="overview">Overview</TabsTrigger></TabsList></Tabs>))
  expect(container.querySelector('[data-slot="tabs-trigger"]')?.className).toContain('group-data-[variant=section]/tabs-list:focus-visible:outline-offset-[calc(-1*var(--hd-ring-width))]')
 } finally {act(()=>root.unmount());container.remove()}
})

it('keeps a measurable label and an icon count when a tab folds', () => {
 const container=document.createElement('div')
 document.body.append(container)
 const root=createRoot(container)
 try {
  act(()=>root.render(<Tabs value="board"><TabsList><TabsTrigger value="board" icon={<svg />} iconOnly count={2}>Board</TabsTrigger></TabsList></Tabs>))
  expect(container.querySelector('[data-slot="tabs-label"]')?.textContent).toBe('Board2')
  expect(container.querySelector('[data-slot="tabs-count"]')?.textContent).toBe('2')
  expect(container.querySelector('[role="tab"]')?.getAttribute('data-icon-only')).toBe('true')
 } finally {act(()=>root.unmount());container.remove()}
})

it('moves the selection in the frame the click lands, with no fade to lag behind a busy view', () => {
 const container=document.createElement('div')
 document.body.append(container)
 const root=createRoot(container)
 try {
  for (const variant of ['default', 'line', 'section'] as const) {
   act(()=>root.render(<Tabs value="spend"><TabsList variant={variant}><TabsTrigger value="overview">Overview</TabsTrigger><TabsTrigger value="spend">Spend</TabsTrigger></TabsList></Tabs>))
   for (const tab of container.querySelectorAll('[data-slot="tabs-trigger"]')) expect(tab.className).not.toMatch(/(^|\s|:)transition/)
  }
 } finally {act(()=>root.unmount());container.remove()}
})

/* A strip that scrolls clipped the ring drawn outside its tab to one or two
   upright ends (mara-55). A scrollable list says so, and its tabs draw the
   ring inside themselves: read from the compiled utility, so a variant
   Tailwind cannot match fails here. */
it('keeps the focus outline inside a tab whose strip scrolls (mara-55)', async () => {
 const container=document.createElement('div')
 document.body.append(container)
 const root=createRoot(container)
 try {
  act(()=>root.render(<Tabs value="work"><TabsList scrollable data-look="quiet"><TabsTrigger value="work">Work</TabsTrigger></TabsList></Tabs>))
  const list=container.querySelector<HTMLElement>('[data-slot="tabs-list"]')!
  expect(list.hasAttribute('data-scrollable')).toBe(true)
  expect(list.className).toContain('overflow-x-auto')
  const inset=container.querySelector('[data-slot="tabs-trigger"]')!.className.split(/\s+/).find(name=>name.startsWith('group-data-[scrollable]/tabs-list:'))
  expect(inset).toBeDefined()
  const compiler=await compile([themeSheet, utilitiesSheet].join('\n'), { base: '/' })
  const css=compiler.build([inset!])
  expect(css).toMatch(/\[data-scrollable\][^{]*:focus-visible[^{]*\{[^}]*outline-offset: calc\(-1 \* var\(--hd-ring-width\)\)/s)
 } finally {act(()=>root.unmount());container.remove()}
})

it('leaves a strip that does not scroll unclipped, its ring outside the tab', () => {
 const container=document.createElement('div')
 document.body.append(container)
 const root=createRoot(container)
 try {
  act(()=>root.render(<Tabs value="work"><TabsList><TabsTrigger value="work">Work</TabsTrigger></TabsList></Tabs>))
  const list=container.querySelector<HTMLElement>('[data-slot="tabs-list"]')!
  expect(list.hasAttribute('data-scrollable')).toBe(false)
  expect(list.className).not.toContain('overflow-x-auto')
 } finally {act(()=>root.unmount());container.remove()}
})
