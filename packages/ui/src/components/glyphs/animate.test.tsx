import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { ArchiveIcon, BellIcon, BrainIcon, BranchIcon, FetchIcon, FolderIcon, GlobeIcon, LeadIcon, MobileIcon, ResourceIcon, SendIcon, SettingsIcon, SparkIcon, SummaryIcon, ThemeSystemIcon } from '../Icons'
import { Database, Folder, Globe, Monitor, Smartphone, Sparkle, type LucideIcon } from 'lucide-react'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
let lessMotion = false
const preference = new EventTarget()
Object.defineProperty(preference, 'matches', { get: () => lessMotion })
const reduceMotion = (value: boolean) => act(() => {
  lessMotion = value
  preference.dispatchEvent(new Event('change'))
})

beforeEach(() => {
  lessMotion = false
  vi.stubGlobal('matchMedia', () => preference)
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  // Leaving the window is how a pointer that stopped on a control lets go of it.
  document.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }))
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

// The gear turns the whole drawing, so the turn shows on the element itself.
const gear = () => container.querySelector('svg') as SVGElement
const turned = () => /rotate\((?!0(deg)?\))/.test(gear().style.transform)
const mount = (node: ReactNode) => act(() => root.render(node))
const hover = () => act(() => { gear().dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
const wait = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)))

it('draws in the frame Lucide would, so a screen cannot tell which drew it', () => {
  const markup = renderToStaticMarkup(<BellIcon size={14} />)
  expect(markup).toContain('class="lucide lucide-bell"')
  expect(markup).toContain('width="14"')
  expect(markup).toContain('viewBox="0 0 24 24"')
  expect(markup).toContain('stroke="currentColor"')
  expect(markup).toContain('aria-hidden="true"')
  expect(renderToStaticMarkup(<BellIcon aria-label="Alerts" />)).not.toContain('aria-hidden')
})

it('never takes the pointer, before or after the swap, so a press that races the swap still clicks', () => {
  const clicks: string[] = []
  mount(<button type="button" onClick={() => clicks.push('button')}><SettingsIcon /></button>)
  // Hit-testing is not available here, so assert the property that decides it:
  // the glyph is transparent to the pointer, the control is the target.
  expect(gear().getAttribute('pointer-events')).toBe('none')
  hover()
  expect(gear().getAttribute('pointer-events')).toBe('none')
  expect(clicks).toEqual([])
})

it('draws the plain Lucide drawing, with nothing scheduled, until a pointer reaches the control', () => {
  vi.useFakeTimers()
  try {
    mount(<button type="button"><SettingsIcon /></button>)
    // A motion component asks for a frame as it mounts; an icon nobody hovers must not.
    expect(vi.getTimerCount()).toBe(0)
    expect(gear().getAttribute('class')).toBe('lucide lucide-settings')
  } finally {
    vi.useRealTimers()
  }
})

it('swaps to the animated drawing in place the first time the control is hovered', async () => {
  mount(<button type="button"><SettingsIcon size={20} /></button>)
  const before = gear()
  hover()
  await wait(50)
  expect(gear()).not.toBe(before)
  expect(gear().getAttribute('class')).toBe('lucide lucide-settings')
  expect(gear().getAttribute('width')).toBe('20')
})

it('plays while the pointer is over the control that holds the glyph', async () => {
  mount(<button type="button"><SettingsIcon /></button>)
  expect(turned()).toBe(false)
  hover()
  await wait(150)
  expect(turned()).toBe(true)
})

it('stays still when nothing around it can be clicked', async () => {
  mount(<div><SettingsIcon /></div>)
  hover()
  await wait(150)
  expect(turned()).toBe(false)
})

it('stays still inside a control that is switched off', async () => {
  mount(<button type="button" disabled><SettingsIcon /></button>)
  hover()
  await wait(150)
  expect(turned()).toBe(false)
})

it('stays still for a person who asked the system for less motion', async () => {
  lessMotion = true
  mount(<button type="button"><SettingsIcon /></button>)
  hover()
  await wait(150)
  expect(turned()).toBe(false)
})

it('immediately rests an active glyph when the system changes to reduced motion', async () => {
  mount(<button type="button"><SettingsIcon /></button>)
  hover()
  await wait(100)
  expect(turned()).toBe(true)
  reduceMotion(true)
  await wait(40)
  expect(turned()).toBe(false)
  await wait(100)
  expect(turned()).toBe(false)
  reduceMotion(false)
  await wait(100)
  expect(turned()).toBe(true)
})

it('resets delayed path animations as well as the outer frame for reduced motion', async () => {
  mount(<button type="button"><BranchIcon /></button>)
  hover()
  await wait(150)
  reduceMotion(true)
  await wait(40)
  for (const path of gear().querySelectorAll('path, line, circle')) {
    expect(path.getAttribute('opacity')).toBe('1')
  }
  await wait(500)
  for (const path of gear().querySelectorAll('path, line, circle')) {
    expect(path.getAttribute('opacity')).toBe('1')
  }
})

it.each([
  <a href="#" aria-disabled="true"><SettingsIcon /></a>,
  <div role="tab" aria-disabled="true"><SettingsIcon /></div>,
  <div data-icon-host aria-disabled="true"><SettingsIcon /></div>,
  <button type="button" disabled data-icon-host><SettingsIcon /></button>,
  <fieldset disabled><button type="button" data-icon-host><SettingsIcon /></button></fieldset>,
])('does not wake disabled host %#, even inside another host', (control) => {
  mount(<div role="option">{control}</div>)
  const before = gear()
  hover()
  expect(gear()).toBe(before)
})

it('only wakes glyphs owned by the nearest host, including after the swap', async () => {
  mount(<div role="tab"><SettingsIcon /><button type="button"><BellIcon /></button></div>)
  const tab = container.querySelector('[role="tab"]')!
  const button = container.querySelector('button')!
  const bell = button.querySelector('svg')!
  act(() => { tab.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
  await wait(50)
  expect(button.querySelector('svg')).toBe(bell)
  expect(turned()).toBe(true)
  act(() => { bell.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
  expect(button.querySelector('svg')).not.toBe(bell)
})

it('does not restart animation when the pointer moves between children of one host', async () => {
  mount(<button type="button"><SettingsIcon /><span>Settings</span></button>)
  hover()
  await wait(50)
  const live = gear()
  act(() => { container.querySelector('span')!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
  expect(gear()).toBe(live)
  await wait(50)
  expect(turned()).toBe(true)
})

it('moves the Fetch arrow on hover and returns it to its resting drawing on leave', async () => {
  mount(<button type="button"><FetchIcon /></button>)
  hover()
  await wait(150)
  const arrow = gear().querySelector('g')!
  expect(arrow.style.transform).toMatch(/translateY\((?!0px)/)
  act(() => { document.body.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
  await wait(400)
  expect(['none', 'translateY(0px)']).toContain(arrow.style.transform)
})

it.each([SettingsIcon, FetchIcon])('preserves absolute stroke width across the lazy swap (%#)', (Icon) => {
  mount(<button type="button"><Icon size={12} strokeWidth={3} absoluteStrokeWidth /></button>)
  expect(gear().getAttribute('stroke-width')).toBe('6')
  hover()
  expect(gear().getAttribute('stroke-width')).toBe('6')
})

it.each([SettingsIcon, FetchIcon])('preserves non-scaling strokes on every drawing element (%#)', (Icon) => {
  mount(<button type="button"><Icon nonScalingStroke /></button>)
  const check = () => {
    const paths = [...gear().querySelectorAll('path, circle')]
    expect(paths.length).toBeGreaterThan(0)
    expect(paths.every(path => path.getAttribute('vector-effect') === 'non-scaling-stroke')).toBe(true)
  }
  check()
  hover()
  check()
})

it('immediately rests every departing glyph when reduced motion is enabled after moving between hosts', async () => {
  mount(<><button type="button"><SettingsIcon /></button><button type="button"><SettingsIcon /></button></>)
  hover()
  await wait(100)
  const first = gear()
  act(() => { container.querySelectorAll('button')[1]!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
  await wait(40)
  expect(first.style.transform).not.toBe('none')
  reduceMotion(true)
  await wait(40)
  expect(first.style.transform).toBe('none')
  await wait(100)
  expect(first.style.transform).toBe('none')
})

it('immediately rests a departing glyph after the pointer leaves the window', async () => {
  mount(<button type="button"><SettingsIcon /></button>)
  hover()
  await wait(100)
  document.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }))
  reduceMotion(true)
  await wait(40)
  expect(gear().style.transform).toBe('none')
  await wait(100)
  expect(gear().style.transform).toBe('none')
})

it.each([BrainIcon, SummaryIcon])('inherits caller stroke width on every path while hovered and after resting (%#)', async (Icon) => {
  mount(<button type="button"><Icon size={12} strokeWidth={3} absoluteStrokeWidth /></button>)
  expect(gear().getAttribute('stroke-width')).toBe('6')
  hover()
  await wait(100)
  const check = () => {
    expect(gear().getAttribute('stroke-width')).toBe('6')
    expect(['', '6']).toContain(gear().style.strokeWidth)
    for (const path of gear().querySelectorAll('path')) {
      expect(path.getAttribute('stroke-width') ?? gear().getAttribute('stroke-width')).toBe('6')
    }
  }
  check()
  reduceMotion(true)
  check()
})

const settingsMotion = [LeadIcon, MobileIcon, ThemeSystemIcon, FolderIcon, ResourceIcon, GlobeIcon, SparkIcon]

it.each(settingsMotion)('wakes and moves the Settings glyph through its shared control (%#)', async (Icon) => {
  mount(<button type="button"><Icon size={20} /></button>)
  const before = gear()
  expect(before.getAttribute('data-glyph')).toBe('animated')
  hover()
  expect(gear()).not.toBe(before)
  await wait(150)
  const drawing = Icon === LeadIcon ? gear().querySelector('polygon')! : gear()
  expect(drawing.style.transform).not.toBe('')
  expect(drawing.style.transform).not.toBe('none')
  reduceMotion(true)
  await wait(40)
  expect(drawing.style.transform).toBe('none')
})

it.each(settingsMotion)('keeps the Settings glyph asleep under reduced motion or a disabled control (%#)', (Icon) => {
  lessMotion = true
  mount(<button type="button"><Icon /></button>)
  const still = gear()
  expect(still.getAttribute('data-glyph')).toBe('animated')
  hover()
  expect(gear()).toBe(still)
  lessMotion = false
  mount(<button type="button" disabled><Icon /></button>)
  hover()
  expect(gear()).toBe(still)
})

it.each([
  [MobileIcon, Smartphone], [ThemeSystemIcon, Monitor], [FolderIcon, Folder],
  [ResourceIcon, Database], [GlobeIcon, Globe], [SparkIcon, Sparkle],
] as const)('keeps the exact Lucide drawing and caller props across the shared motion swap (%#)', (Icon, Still: LucideIcon) => {
  mount(<button type="button"><Icon size={12} strokeWidth={3} absoluteStrokeWidth nonScalingStroke aria-label="Destination" /></button>)
  const before = gear()
  const paths = before.innerHTML
  const expected = renderToStaticMarkup(<Still size={12} strokeWidth={3} absoluteStrokeWidth nonScalingStroke aria-label="Destination" />)
  expect(expected).toContain(paths)
  hover()
  expect(gear()).not.toBe(before)
  expect(gear().innerHTML).toBe(paths)
  expect(gear().getAttribute('width')).toBe('12')
  expect(gear().getAttribute('stroke-width')).toBe('6')
  expect(gear().getAttribute('aria-label')).toBe('Destination')
})

it('has a shape for every path from its first frame, where the motion is in the path itself', async () => {
  // The value a path is first drawn with: one without a start is drawn as "undefined", which a browser reports.
  const drawn: string[] = [], set = Element.prototype.setAttribute
  vi.spyOn(Element.prototype, 'setAttribute').mockImplementation(function (this: Element, name: string, value: string) { if (name === 'd') drawn.push(String(value)); return set.call(this, name, value) })
  for (const Icon of [ArchiveIcon, SendIcon]) {
    mount(<button type="button"><Icon /></button>)
    hover()
    await wait(300)
    act(() => { document.dispatchEvent(new MouseEvent('mouseout', { bubbles: true })) })
    await wait(300)
  }
  vi.restoreAllMocks()
  expect(drawn.length).toBeGreaterThan(4)
  expect(drawn.filter((d) => !/^[Mm]/.test(d))).toEqual([])
})
