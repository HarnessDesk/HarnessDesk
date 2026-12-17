import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The desktop shell's own source, read as text: its window's minimum width.
import electronMain from '../../../desktop/electron/main.mjs?raw'
// The panels the app registers, so the store lets one dock where the app does.
import '../panels/builtins'

import { runtimeId, sessionId, type HostMethodName, type Session } from '@harnessdesk/protocol'

import { AppStore } from './store'
import { NARROW_WINDOW, areaVisible, emptyWorkbench, sidebarPlacement, zoomArea, type Workbench } from './workbench'

/**
 * The sidebar, in two widths of window.
 *
 * A wide window stands it beside the conversation as a column, which a person
 * can put away and expects to find put away again. A window too narrow for the
 * column floats it over the conversation instead — closed until asked for, and
 * gone again the moment it has been used to go somewhere. The two are separate
 * pieces of state because they answer to separate questions, and the ways they
 * used to be one — a sidebar that never collapsed on its own, a phone left 135px
 * of conversation — are what these hold shut.
 */

const RUNTIME = runtimeId('codex')
const ID = sessionId('s-1')

const session = (overrides: Partial<Session> = {}): Session => ({
  id: ID,
  runtime: RUNTIME,
  cwd: '/w',
  status: { type: 'idle' },
  createdAt: 0,
  updatedAt: 0,
  turns: [],
  itemsLoaded: true,
  ...overrides,
})

describe('where the sidebar is drawn', () => {
  const at = (
    state: { narrowWindow: boolean; sidebarCollapsed: boolean; sidebarFloating: boolean },
    workbench: Workbench = emptyWorkbench(),
  ) => sidebarPlacement({ ...state, workbench })

  it('stands beside the conversation in a wide window, unless it has been put away', () => {
    expect(at({ narrowWindow: false, sidebarCollapsed: false, sidebarFloating: false })).toBe('column')
    expect(at({ narrowWindow: false, sidebarCollapsed: true, sidebarFloating: false })).toBe('away')
  })

  it('floats in a narrow window only when asked, however the column was left', () => {
    for (const sidebarCollapsed of [false, true]) {
      expect(at({ narrowWindow: true, sidebarCollapsed, sidebarFloating: false })).toBe('away')
      expect(at({ narrowWindow: true, sidebarCollapsed, sidebarFloating: true })).toBe('floating')
    }
  })

  it('never floats in a wide window, whatever the flag says', () => {
    expect(at({ narrowWindow: false, sidebarCollapsed: false, sidebarFloating: true })).toBe('column')
    expect(at({ narrowWindow: false, sidebarCollapsed: true, sidebarFloating: true })).toBe('away')
  })

  it('is away while a panel has the whole window, whatever its own state says', () => {
    const filling = zoomArea(emptyWorkbench(), 'main', 'window')
    for (const narrowWindow of [false, true]) {
      expect(at({ narrowWindow, sidebarCollapsed: false, sidebarFloating: true }, filling)).toBe('away')
    }
    // The content area's zoom leaves it standing, which is that scope's whole point.
    const content = zoomArea(emptyWorkbench(), 'main', 'content')
    expect(at({ narrowWindow: false, sidebarCollapsed: false, sidebarFloating: false }, content)).toBe('column')
  })
})

describe('the store', () => {
  let store: AppStore
  let answers: Partial<Record<HostMethodName, unknown>>

  beforeEach(() => {
    store = new AppStore('ws://localhost:0/')
    answers = {}
    vi.spyOn(store.transport, 'request').mockImplementation(
      (async (method: HostMethodName) => answers[method] ?? null) as never,
    )
  })

  const state = () => {
    const { narrowWindow, sidebarCollapsed, sidebarFloating } = store.getSnapshot()
    return { narrowWindow, sidebarCollapsed, sidebarFloating }
  }

  it('one verb shows and hides it: the column in a wide window, the floating one in a narrow one', () => {
    store.toggleSidebar()
    expect(state()).toEqual({ narrowWindow: false, sidebarCollapsed: true, sidebarFloating: false })
    store.toggleSidebar()
    expect(state()).toEqual({ narrowWindow: false, sidebarCollapsed: false, sidebarFloating: false })

    store.setWindowWidth(700)
    store.toggleSidebar()
    // The column's own choice is not what a narrow window flips.
    expect(state()).toEqual({ narrowWindow: true, sidebarCollapsed: false, sidebarFloating: true })
    store.toggleSidebar()
    expect(state()).toEqual({ narrowWindow: true, sidebarCollapsed: false, sidebarFloating: false })
  })

  it('does not open over the conversation because the window got narrow', () => {
    // The column was up, and the window narrowed under it.
    store.setWindowWidth(700)
    expect(state().sidebarFloating).toBe(false)
  })

  it('keeps Appearance clear when text size crosses the sidebar breakpoint', () => {
    store.setTextSize(0.8)
    store.setWindowSize(1050, 900)
    store.openDestination({ kind: 'settings', route: { kind: 'section', section: 'appearance', focus: null } })
    store.setTextSize(0.9)
    store.setWindowSize(933, 800)
    expect(sidebarPlacement(store.getSnapshot())).toBe('away')
    expect(store.getSnapshot().workbench.navigation.current).toMatchObject({ kind: 'settings', route: { section: 'appearance' } })
    store.toggleSidebar()
    expect(sidebarPlacement(store.getSnapshot())).toBe('floating')
    store.setTextSize(0.8)
    store.setWindowSize(1050, 900)
    expect(sidebarPlacement(store.getSnapshot())).toBe('column')
    store.setTextSize(1)
  })

  it('crossing the line either way puts a floating sidebar away, and the column is as it was left', () => {
    store.toggleSidebar()
    store.setWindowWidth(700)
    store.toggleSidebar()
    expect(state().sidebarFloating).toBe(true)

    store.setWindowWidth(1440)
    expect(state()).toEqual({ narrowWindow: false, sidebarCollapsed: true, sidebarFloating: false })

    store.setWindowWidth(700)
    expect(state().sidebarFloating).toBe(false)
  })

  it('is put away by choosing where to go', async () => {
    store.setWindowWidth(700)

    store.toggleSidebar()
    store.newDraft()
    expect(state().sidebarFloating).toBe(false)

    answers['session/read'] = session()
    answers['session/resume'] = session()
    store.toggleSidebar()
    await store.openSession(ID, { runtime: RUNTIME })
    expect(state().sidebarFloating).toBe(false)

    // The conversation already on screen too: pressing its row is still an
    // answer to "where to", though the middle has nothing to change.
    store.toggleSidebar()
    await store.openSession(ID, { runtime: RUNTIME })
    expect(state().sidebarFloating).toBe(false)
  })

  it('is put away by a panel given the whole window, rather than left open where nothing is drawn', () => {
    store.setWindowWidth(700)
    store.toggleSidebar()
    expect(state().sidebarFloating).toBe(true)

    store.zoomPanel('main', 'window')
    expect(state().sidebarFloating).toBe(false)
  })

  it('asked for while a panel has the whole window, it comes back and the panel keeps the content area', () => {
    for (const narrow of [false, true]) {
      const desk = new AppStore('ws://localhost:0/')
      vi.spyOn(desk.transport, 'request').mockImplementation((async () => null) as never)
      desk.setWindowWidth(narrow ? 700 : 1440)
      desk.zoomPanel('main', 'window')
      expect(sidebarPlacement(desk.getSnapshot())).toBe('away')

      // One press, and it is on screen — not a flag flipped that a second
      // press has to flip back.
      desk.toggleSidebar()
      expect(desk.getSnapshot().workbench.zoom).toEqual({ area: 'main', scope: 'content' })
      expect(sidebarPlacement(desk.getSnapshot())).toBe(narrow ? 'floating' : 'column')
    }
  })

  it('fixed tool routing leaves main usable when the sidebar is put away', () => {
    /* A panel docked in the sidebar and expanded is the only area drawn; put
       the sidebar away with it — the dim, ⌘B — and nothing was left on screen,
       and no control. Found in review, and seen in a real engine: no button
       left in reach. */
    for (const narrow of [true, false]) {
      const desk = new AppStore('ws://localhost:0/')
      vi.spyOn(desk.transport, 'request').mockImplementation((async () => null) as never)
      desk.setWindowWidth(narrow ? 700 : 1440)
      desk.showViewIn('sidebar', { kind: 'tasks' })
      if (narrow) desk.toggleSidebar()
      desk.zoomPanel('sidebar', 'content')
      expect(desk.getSnapshot().workbench.zoom).toBeNull()
      expect(desk.getSnapshot().workbench.sidebar.root).toMatchObject({ kind: 'stack', views: [] })
      expect(desk.getSnapshot().workbench.frameTools[desk.workSubject()!]).toEqual({ tool: 'activity', mode: 'activity', open: true })
      expect(areaVisible(desk.getSnapshot().workbench, 'main')).toBe(true)

      // The dim in a narrow window, ⌘B on the column in a wide one.
      if (narrow) desk.closeFloatingSidebar()
      else desk.toggleSidebar()

      expect(sidebarPlacement(desk.getSnapshot())).toBe('away')
      expect(desk.getSnapshot().workbench.zoom).toBeNull()
      expect(areaVisible(desk.getSnapshot().workbench, 'main')).toBe(true)
    }
  })

  it('a fixed right tool keeps the narrow sidebar floating without a sidebar zoom', () => {
    /* A zoom answers "no right panel to fit" — the predicate leaves zoomed
       layouts alone — so `narrowWindow` was false while the sidebar was
       expanded at 900px beside a drawn 280px panel. Putting the sidebar away
       unzooms it in the same patch, and the panel is drawn again: left as it
       was, the next ⌘B stood the column back and left the conversation 379px. */
    const desk = new AppStore('ws://localhost:0/')
    vi.spyOn(desk.transport, 'request').mockImplementation((async () => null) as never)
    desk.setWindowWidth(900)
    desk.showViewIn('right', { kind: 'changes' })
    desk.resizePanel('right', 280)
    desk.showViewIn('sidebar', { kind: 'tasks' })
    desk.zoomPanel('sidebar', 'content')
    expect(desk.getSnapshot().narrowWindow).toBe(true)
    desk.toggleSidebar()
    expect(sidebarPlacement(desk.getSnapshot())).toBe('floating')
    desk.closeFloatingSidebar()

    expect(desk.getSnapshot().workbench.zoom).toBeNull()
    expect(desk.getSnapshot().narrowWindow).toBe(true)
    expect(sidebarPlacement(desk.getSnapshot())).toBe('away')
    desk.toggleSidebar()
    expect(sidebarPlacement(desk.getSnapshot())).toBe('floating')
  })

  it('is left open by a conversation read in for a room, which goes nowhere', async () => {
    answers['session/read'] = session()
    answers['session/resume'] = session()
    store.setWindowWidth(700)
    store.toggleSidebar()
    await store.openSession(ID, { runtime: RUNTIME, reveal: false })
    expect(state().sidebarFloating).toBe(true)
  })
})

describe('the line', () => {
  it('keeps native minimum720 separate from the FRAME sidebar fold1000', () => {
    expect(electronMain).toMatch(/minWidth:\s*720\b/)
    expect(electronMain).toMatch(/minHeight:\s*520\b/)
    expect(NARROW_WINDOW).toBe(1000)
  })
})

describe('the width, from the first frame', () => {
  const originalWidth = window.innerWidth
  const originalHeight = window.innerHeight
  afterEach(() => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth })
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: originalHeight })
    vi.restoreAllMocks()
  })

  it('samples width before first paint and coalesces resize work to animation frames', () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 700 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 })
    const callbacks: FrameRequestCallback[] = []
    const frame = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      callbacks.push(callback)
      return callbacks.length
    })

    const store = new AppStore('ws://localhost:0/')
    expect(store.getSnapshot().windowWidth).toBe(700)
    expect(store.getSnapshot().windowHeight).toBe(900)
    expect(store.getSnapshot().narrowWindow).toBe(true)

    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 600 })
    window.dispatchEvent(new Event('resize'))
    const scheduled = frame.mock.calls.length
    window.dispatchEvent(new Event('resize'))
    expect(scheduled).toBeGreaterThan(0)
    expect(frame).toHaveBeenCalledTimes(scheduled)
    for (const callback of callbacks) callback(0)
    expect(store.getSnapshot().windowWidth).toBe(1440)
    expect(store.getSnapshot().windowHeight).toBe(600)
    expect(store.getSnapshot().narrowWindow).toBe(false)
  })
})


it('floats the sidebar at the frame boundary so a supported Team row retains its title floor', () => {
  const desk = new AppStore('ws://localhost:0/')
  vi.spyOn(desk.transport, 'request').mockImplementation((async () => null) as never)
  desk.setWindowWidth(1000)
  expect(sidebarPlacement(desk.getSnapshot())).toBe('column')
  desk.setWindowWidth(999)
  expect(sidebarPlacement(desk.getSnapshot())).toBe('away')
  desk.toggleSidebar()
  expect(sidebarPlacement(desk.getSnapshot())).toBe('floating')
  desk.setWindowWidth(720)
  expect(sidebarPlacement(desk.getSnapshot())).toBe('floating')
  desk.setWindowWidth(1000)
  expect(sidebarPlacement(desk.getSnapshot())).toBe('column')
})
