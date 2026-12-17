import { beforeEach, describe, expect, it } from 'vitest'

import { sessionBrowserProfile } from '@harnessdesk/protocol'
import { BLANK, readView, activeBrowserTab, browserView, drivenBrowserTab, type BrowserView } from './layout'
import { AppStore } from './store'
import { activeView, findView, viewAt, dockViews, rightPanelDrawn, readWorkbench } from './workbench'
// The built-in views, so the browser opens where it does in the app — the
// right-hand dock — rather than in the split tree these tests once assumed.
// Two verbs (closing the panel, remembering a closed tab) only ever looked
// in the split tree, and stayed green here while broken on screen.
import '../panels/builtins'

/**
 * The store's browser-pane actions.
 *
 * The shell selects the driven tab before every command. Explicit reveals
 * return to the resource's recorded work; agent commands preserve the main
 * destination and its Back history while selecting that retained tab.
 */

let store: AppStore

/** The browser, wherever it is mounted; the app puts it in the right dock. */
const browserAnywhere = (): { id: string; view: BrowserView } | null => {
  const workbench = store.getSnapshot().workbench
  const found = findView(workbench, browserView(BLANK))
  if (!found) return null
  const id = found.area === 'main' ? found.pane : found.mounted.id
  const view = viewAt(workbench, id)
  return view?.kind === 'browser' ? { id, view } : null
}

const browser = (): { id: string; view: BrowserView } => {
  const found = browserAnywhere()
  if (!found) throw new Error('no browser pane')
  return found
}

const browser2 = (profile: string): { id: string; view: BrowserView } => {
  const workbench = store.getSnapshot().workbench
  const found = findView(workbench, browserView(BLANK, profile))
  if (!found) throw new Error('no browser pane')
  const id = found.area === 'main' ? found.pane : found.mounted.id
  return { id, view: viewAt(workbench, id) as BrowserView }
}

const browserIsOpen = (): boolean => browserAnywhere() !== null

it('legacy right-panel collapse keeps canonical intent visibility coherent without releasing Browser', () => {
  store.openTeamRoom('fixture-a')
  store.openBrowser('https://example.com/')
  const resource = browser()
  const subject = store.workSubject()!
  store.togglePanel('right')
  expect(store.getSnapshot().workbench.right.collapsed).toBe(true)
  expect(store.getSnapshot().workbench.frameTools[subject]).toMatchObject({ tool: 'browser', mode: 'browser', open: false })
  expect(browser()).toEqual(resource)
  store.togglePanel('right')
  expect(store.getSnapshot().workbench.frameTools[subject]).toMatchObject({ tool: 'browser', mode: 'browser', open: true })
  expect(browser().view).toBe(resource.view)
})

it('Steps alias preserves the closed Browser cache, and explicit reopening retains its resource', () => {
  store.openTeamRoom('fixture-a')
  store.openBrowser('https://example.com/')
  const resource = browser()
  const subject = store.workSubject()!
  store.togglePanel('right')
  store.showViewIn('right', { kind: 'run-steps' })
  const before = store.getSnapshot().workbench
  const selected = activeView(before.right)!
  expect(selected.view.kind).toBe('browser')
  expect(before.right.collapsed).toBe(true)
  expect(store.getSnapshot().teamFrameRequests['fixture-a']).toMatchObject({ page: 'run', runView: 'timeline' })
  expect(before.frameTools[subject]).toMatchObject({ tool: 'browser', mode: 'browser', open: false })
  store.collapsePanel('right', false)
  const after = store.getSnapshot().workbench
  expect(after.frameTools[subject]).toMatchObject({ tool: 'browser', mode: 'browser', open: true })
  expect(activeView(after.right)?.id).toBe(selected.id)
  expect(dockViews(after.right)).toEqual(dockViews(before.right))
  expect(activeView(after.right)?.view).toBe(selected.view)
  expect(browser().view).toBe(resource.view)
  store.togglePanel('right')
  expect(store.getSnapshot().workbench.right.collapsed).toBe(true)
  expect(store.getSnapshot().workbench.frameTools[subject]?.open).toBe(false)
})

beforeEach(() => {
  // Never connected: the socket queues, and layouts are only persisted once
  // a workspace is open. Nothing here reaches the wire.
  store = new AppStore('ws://localhost:0/')
})

describe('the browser pane', () => {
  it('opens on one tab, which is both shown and driven', () => {
    store.openBrowser('http://localhost:3000/')
    const { view } = browser()
    expect(view.tabs).toHaveLength(1)
    expect(activeBrowserTab(view).url).toBe('http://localhost:3000/')
    expect(view.active).toBe(view.driven)
  })

  it('opens a second browser into the one that exists rather than a second pane', () => {
    store.openBrowser('http://localhost:3000/')
    store.openBrowser('https://example.com/')
    expect(browserIsOpen()).toBe(true)
    expect(drivenBrowserTab(browser().view).url).toBe('https://example.com/')
  })

  /** This is the invariant an agent's turn depends on. */
  it('sends an agent’s page to the driven tab and leaves the person on the tab they chose', () => {
    store.openBrowser('http://localhost:3000/')
    const first = browser()
    const agentTab = first.view.driven
    // The person opens a tab of their own and reads it.
    store.newBrowserTab(first.id, 'https://docs.test/')
    const personTab = browser().view.active
    expect(personTab).not.toBe(agentTab)
    expect(browser().view.driven).toBe(agentTab)

    // The agent navigates. Its own tab moves; the person's stays in front.
    store.openBrowser('http://localhost:3000/game', { driven: true })
    const after = browser().view
    expect(after.active).toBe(personTab)
    expect(drivenBrowserTab(after).url).toBe('http://localhost:3000/game')
    // The person's tab is untouched.
    expect(after.tabs.find((tab) => tab.id !== agentTab)?.url).toBe('https://docs.test/')

    // A page the person asks for shows, in the driven tab as always.
    store.openBrowser('http://localhost:3000/scores')
    expect(browser().view.active).toBe(agentTab)
  })

  it('keeps the person on their own tab while the agent drives another', () => {
    store.openBrowser('http://localhost:3000/')
    const { id, view } = browser()
    store.newBrowserTab(id, 'about:blank')
    const personTab = browser().view.active
    const before = browser().view
    store.focusDrivenBrowserTab()
    // Same object: the agent's commands neither move the selection nor churn the layout.
    expect(browser().view).toBe(before)
    expect(browser().view.active).toBe(personTab)
    // A hand-off is the agent's page for the person to use: that one comes forward.
    store.focusDrivenBrowserTab(null, { force: true })
    expect(browser().view.active).toBe(view.driven)
  })

  it('brings the driven tab forward in a browser that is the agent’s own, and does nothing when it is already there', () => {
    store.openBrowser('http://localhost:3000/', { driven: true })
    const { id, view } = browser()
    store.newBrowserTab(id, 'http://localhost:3000/popup', { fromPage: true })
    expect(browser().view.active).not.toBe(view.driven)
    store.focusDrivenBrowserTab()
    expect(browser().view.active).toBe(view.driven)
    const before = browser().view
    store.focusDrivenBrowserTab()
    // Same object: an idle nudge must not churn the layout or its persistence.
    expect(browser().view).toBe(before)
  })

  it('records where a tab went and what it calls itself', () => {
    store.openBrowser('http://localhost:3000/')
    const { id, view } = browser()
    const tabId = view.tabs[0]!.id
    store.noteBrowserUrl(id, tabId, 'http://localhost:3000/play')
    store.noteBrowserTitle(id, tabId, 'Snake')
    expect(browser().view.tabs[0]).toMatchObject({ url: 'http://localhost:3000/play', title: 'Snake' })
    // A note about a tab that has closed is ignored, not a crash.
    store.noteBrowserUrl(id, 'gone', 'https://nowhere.test/')
    expect(browser().view.tabs).toHaveLength(1)
  })

  it('hands the mark to another tab, and back', () => {
    store.openBrowser('http://localhost:3000/')
    const { id, view } = browser()
    const first = view.driven
    store.newBrowserTab(id, 'https://docs.test/')
    const second = browser().view.active
    store.setBrowserDriven(id, second)
    expect(browser().view.driven).toBe(second)
    store.setBrowserDriven(id, first)
    expect(browser().view.driven).toBe(first)
    // A tab that does not exist cannot take the mark.
    store.setBrowserDriven(id, 'gone')
    expect(browser().view.driven).toBe(first)
  })

  it('keeps exactly one driven tab when the driven one is closed', () => {
    store.openBrowser('https://a.test/')
    const { id } = browser()
    store.newBrowserTab(id, 'https://b.test/')
    const driven = browser().view.driven
    store.closeBrowserTab(id, driven)
    const after = browser().view
    expect(after.tabs).toHaveLength(1)
    expect(after.driven).toBe(after.tabs[0]!.id)
    expect(after.active).toBe(after.tabs[0]!.id)
  })

  it('closes the pane when the last tab goes', () => {
    store.openBrowser('https://a.test/')
    const { id, view } = browser()
    store.closeBrowserTab(id, view.tabs[0]!.id)
    expect(browserIsOpen()).toBe(false)
  })

  describe('an empty pane is never the resting state', () => {
    const drawn = (): boolean => rightPanelDrawn(store.getSnapshot().workbench)

    it('stops drawing the right panel when the last tab is closed', () => {
      store.openTeamRoom('fixture-a')
      store.openBrowser('https://a.test/')
      expect(drawn()).toBe(true)
      const { id, view } = browser()
      store.closeBrowserTab(id, view.tabs[0]!.id)
      expect(browserIsOpen()).toBe(false)
      expect(drawn()).toBe(false)
    })

    it('closes a pane the agent opened with the agent’s close, and the panel with it', () => {
      store.openTeamRoom('fixture-a')
      store.openBrowser('https://a.test/', { driven: true })
      expect(browser().view.person).toBeUndefined()
      store.closeBrowser(null, { agent: true })
      expect(browserIsOpen()).toBe(false)
      expect(drawn()).toBe(false)
    })

    it('leaves a pane the person opened as they left it when the agent closes its browser', () => {
      store.openTeamRoom('fixture-a')
      store.openBrowser('https://a.test/')
      const before = browser().view
      expect(before.person).toBe(true)
      store.closeBrowser(null, { agent: true })
      expect(browser().view).toBe(before)
      expect(drawn()).toBe(true)
    })

    it('treats a pane as the person’s once they add a tab or type an address in it', () => {
      store.openBrowser('https://a.test/', { driven: true })
      const { id, view } = browser()
      store.navigateBrowserTab(id, view.active, 'https://b.test/')
      expect(browser().view).toMatchObject({ person: true })
      expect(drivenBrowserTab(browser().view).url).toBe('https://b.test/')
      store.closeBrowser(null, { agent: true })
      expect(browserIsOpen()).toBe(true)

      store.closeBrowser()
      store.openBrowser('https://c.test/', { driven: true })
      store.newBrowserTab(browser().id)
      expect(browser().view.person).toBe(true)
    })

    // UX round 12-15: a tab sent to a running server kept the name of the page it had left until the new one said so.
    it('lets a tab sent to a new address go by that address until its page names itself', () => {
      store.openBrowser('https://a.test/')
      const { id, view } = browser()
      store.noteBrowserTitle(id, view.active, 'Page A')
      store.navigateBrowserTab(id, view.active, 'http://127.0.0.1:5173/')
      expect(browser().view.tabs[0]).toMatchObject({ url: 'http://127.0.0.1:5173/', title: '' })
      store.noteBrowserTitle(id, view.active, 'Kite Run')
      // The same address again is a reload, not a new page: its name stays.
      store.navigateBrowserTab(id, view.active, 'http://127.0.0.1:5173/')
      expect(browser().view.tabs[0]!.title).toBe('Kite Run')
    })

    it('leaves a pane the agent’s when its page opens a tab on its own', () => {
      store.openBrowser('https://a.test/', { driven: true })
      store.newBrowserTab(browser().id, 'https://a.test/popup', { fromPage: true })
      expect(browser().view.tabs.map(tab => tab.url)).toContain('https://a.test/popup')
      expect(browser().view.person).toBeUndefined()
      store.closeBrowser(null, { agent: true })
      expect(browserIsOpen()).toBe(false)
    })

    it('keeps an agent pane after the person selects an inactive page-opened tab', () => {
      store.openBrowser('https://a.test/', { driven: true })
      const { id, view } = browser()
      store.newBrowserTab(id, 'https://a.test/popup', { fromPage: true })
      store.focusDrivenBrowserTab()
      const selected = browser().view.tabs.find(tab => tab.id !== view.active)!
      store.selectBrowserTab(id, selected.id)
      expect(browser().view).toMatchObject({ active: selected.id, person: true })
      store.closeBrowser(null, { agent: true })
      expect(browserIsOpen()).toBe(true)
    })

    it('keeps an agent pane after the person changes device emulation', () => {
      store.openBrowser('https://a.test/', { driven: true })
      const { id, view } = browser()
      store.setBrowserDevice(id, view.active, 'mobile')
      expect(browser().view).toMatchObject({ person: true })
      store.closeBrowser(null, { agent: true })
      expect(browserIsOpen()).toBe(true)
    })

    it('marks a pane the person’s when they submit its unchanged address', () => {
      store.openBrowser('https://a.test/', { driven: true })
      expect(browser().view.person).toBeUndefined()
      store.claimBrowser(browser().id)
      expect(browser().view.person).toBe(true)
      store.closeBrowser(null, { agent: true })
      expect(browserIsOpen()).toBe(true)
    })

    it('clears the browser intent even when the panel was collapsed before the agent closed it', () => {
      store.openTeamRoom('fixture-a')
      store.openBrowser('https://a.test/', { driven: true })
      store.togglePanel('right')
      const subject = store.workSubject()!
      expect(store.getSnapshot().workbench.frameTools[subject]).toMatchObject({ tool: 'browser', open: false })
      store.closeBrowser(null, { agent: true })
      expect(store.getSnapshot().workbench.frameTools[subject]?.tool).not.toBe('browser')
      store.toggleWorkPanel()
      expect(drawn()).toBe(true)
      expect(dockViews(store.getSnapshot().workbench.right).some(one => one.view.kind === 'browser')).toBe(false)
    })

    it('keeps the person’s mark when an agent reopens a pane they had used', () => {
      store.openBrowser('https://a.test/')
      store.closeBrowser()
      store.openBrowser(undefined, { driven: true })
      expect(browser().view.person).toBe(true)
      store.closeBrowser(null, { agent: true })
      expect(browserIsOpen()).toBe(true)
    })

    it('keeps the mark through a reload of the saved layout', () => {
      store.openBrowser('https://a.test/')
      const saved = JSON.parse(JSON.stringify(store.getSnapshot().workbench))
      const restored = readWorkbench(saved)!
      const found = dockViews(restored.right).find(one => one.view.kind === 'browser')!
      expect(found.view).toMatchObject({ kind: 'browser', person: true })
      const agentOwned = readView({ kind: 'browser', tabs: [{ id: 't', url: BLANK }], active: 't', driven: 't' })
      expect(agentOwned).not.toHaveProperty('person')
    })

    it('answers a reopen from the pane’s own profile, and puts the page back', () => {
      const profile = sessionBrowserProfile('fixture', 'beta')
      store.openBrowser('https://a.test/', { profile, driven: true })
      const { id } = browser2(profile)
      store.newBrowserTab(id, 'https://b.test/')
      const b = browser2(profile).view.active
      store.closeBrowserTab(id, b)
      expect(store.hasClosedBrowserTabsFor(profile)).toBe(true)
      expect(store.hasClosedBrowserTabsFor(null)).toBe(false)
      store.reopenClosedBrowserTab(id)
      expect(browser2(profile).view.tabs.map(tab => tab.url)).toEqual(['https://a.test/', 'https://b.test/'])
      expect(store.hasClosedBrowserTabsFor(profile)).toBe(false)
    })

    it('still closes the panel by hand for a pane the person owns', () => {
      store.openBrowser('https://a.test/')
      store.closeBrowser()
      expect(browserIsOpen()).toBe(false)
    })
  })

  /**
   * Closing the panel is "I need the room", not "throw these pages away".
   * Only a tab's own × discards a page — that is the gesture that says so.
   */
  it('keeps the tabs when the panel is closed, and brings them back', () => {
    store.openBrowser('https://a.test/')
    const { id } = browser()
    store.newBrowserTab(id, 'https://b.test/')
    store.newBrowserTab(id, 'https://c.test/')
    const before = browser().view

    store.closeBrowser()
    expect(browserIsOpen()).toBe(false)

    store.openBrowser()
    expect(browser().view).toEqual(before)
  })

  it('sends an agent’s page to the driven tab of a panel it had to reopen', () => {
    store.openBrowser('https://a.test/')
    const { id } = browser()
    store.newBrowserTab(id, 'https://docs.test/')
    const driven = browser().view.driven
    store.closeBrowser()

    // `browser_open` after the person closed the panel: the pages come back
    // and the agent's own tab moves, rather than landing on their reading.
    store.openBrowser('https://a.test/game')
    const after = browser().view
    expect(after.tabs).toHaveLength(2)
    expect(after.driven).toBe(driven)
    expect(after.active).toBe(driven)
    expect(drivenBrowserTab(after).url).toBe('https://a.test/game')
    expect(after.tabs.find((tab) => tab.id !== driven)?.url).toBe('https://docs.test/')
  })

  it('opens in the right-hand dock, where the app puts it', () => {
    store.openBrowser('https://a.test/')
    const found = findView(store.getSnapshot().workbench, browserView(BLANK))
    expect(found?.area).toBe('right')
  })

  /** ⌘⇧T. A tab closed by its own × is the one gesture that discards a page, and the one that can be taken back. */
  it('brings back the last tab closed by its ×, on the page it was on', () => {
    store.openBrowser('https://a.test/')
    const { id } = browser()
    store.newBrowserTab(id, 'https://b.test/')
    const second = browser().view.active
    expect(store.hasClosedBrowserTabs).toBe(false)
    store.closeBrowserTab(id, second)
    expect(browser().view.tabs).toHaveLength(1)
    expect(store.hasClosedBrowserTabs).toBe(true)
    store.reopenClosedBrowserTab(id)
    const after = browser().view
    expect(after.tabs.map((tab) => tab.url)).toEqual(['https://a.test/', 'https://b.test/'])
    expect(activeBrowserTab(after).url).toBe('https://b.test/')
    expect(store.hasClosedBrowserTabs).toBe(false)
  })

  it('does not remember a blank tab as something to bring back', () => {
    store.openBrowser('https://a.test/')
    const { id } = browser()
    store.newBrowserTab(id)
    store.closeBrowserTab(id, browser().view.active)
    expect(store.hasClosedBrowserTabs).toBe(false)
  })

  it('does not bring back a page whose own tab was closed', () => {
    store.openBrowser('https://a.test/')
    const { id, view } = browser()
    store.closeBrowserTab(id, view.tabs[0]!.id)
    store.openBrowser()
    expect(browser().view.tabs.map((tab) => tab.url)).toEqual(['about:blank'])
  })

  it('remembers a device per tab', () => {
    store.openBrowser('https://a.test/')
    const { id, view } = browser()
    store.newBrowserTab(id, 'https://b.test/')
    store.setBrowserDevice(id, view.tabs[0]!.id, 'mobile')
    const after = browser().view
    expect(after.tabs.find((tab) => tab.id === view.tabs[0]!.id)?.device).toBe('mobile')
    expect(after.tabs.find((tab) => tab.id !== view.tabs[0]!.id)?.device).toBeUndefined()
  })

  it('resets agent sizing to the prior preset and keeps a later person pick', () => {
    store.openBrowser('https://a.test/')
    const { id, view } = browser()
    const driven = view.driven
    const custom = { width: 916, height: 576 }
    const page = () => browser().view.tabs.find(tab => tab.id === driven)!
    store.setBrowserDevice(id, driven, 'tablet')
    store.newBrowserTab(id, 'https://b.test/')
    const active = browser().view.active

    store.setBrowserPageSize(id, driven, custom)
    expect(page()).toMatchObject({ device: 'tablet', pageSize: custom })
    expect(browser().view.active).toBe(active)
    expect(activeBrowserTab(browser().view).pageSize).toBeUndefined()
    store.setBrowserPageSize(id, driven, null)
    expect(page().device).toBe('tablet')
    expect(page().pageSize).toBeUndefined()

    store.setBrowserPageSize(id, driven, custom)
    store.setBrowserDevice(id, driven, 'tablet')
    expect(page().pageSize).toBeUndefined()
    store.setBrowserDevice(id, driven, 'mobile')
    store.setBrowserPageSize(id, driven, null)
    expect(page().device).toBe('mobile')
  })

  it('puts back the last tab closed by its ×, and nothing else', () => {
    store.openBrowser('https://a.test/')
    const { id } = browser()
    store.newBrowserTab(id, 'https://b.test/')
    const doomed = browser().view.active
    store.closeBrowserTab(id, doomed)
    expect(browser().view.tabs).toHaveLength(1)

    store.reopenClosedBrowserTab(id)
    expect(browser().view.tabs.map((tab) => tab.url)).toEqual(['https://a.test/', 'https://b.test/'])
    // The stack is empty now; asking again does nothing rather than repeating.
    store.reopenClosedBrowserTab(id)
    expect(browser().view.tabs).toHaveLength(2)
  })

  it('does not offer a blank tab back — there was nothing on it', () => {
    store.openBrowser('https://a.test/')
    const { id } = browser()
    store.newBrowserTab(id)
    store.closeBrowserTab(id, browser().view.active)
    store.reopenClosedBrowserTab(id)
    expect(browser().view.tabs).toHaveLength(1)
  })

  it('keeps cookies and in-pane links unless told otherwise, and opens pages here', () => {
    expect(store.getSnapshot().browserPrefs).toEqual({
      persistSession: true,
      linksInPane: true,
      // Where an agent's pages go. In HarnessDesk by default: the whole
      // point of the pane is that you watch the agent work.
      placement: 'pane',
      externalBinary: '',
      keepExternalProfile: true,
    })
    store.setBrowserPrefs({ persistSession: false })
    expect(store.getSnapshot().browserPrefs.persistSession).toBe(false)
    expect(store.getSnapshot().browserPrefs.linksInPane).toBe(true)
  })

  it('takes a placement and keeps the rest of the answer intact', () => {
    store.setBrowserPrefs({ placement: 'window', externalBinary: '/Applications/Brave' })
    expect(store.getSnapshot().browserPrefs).toEqual({
      persistSession: true,
      linksInPane: true,
      placement: 'window',
      externalBinary: '/Applications/Brave',
      keepExternalProfile: true,
    })
  })
})

it('an explicit browser reveal returns to its recorded Team and keeps its driven tabs', () => {
  store.openTeamRoom('fixture-a')
  store.openBrowser('https://example.com/first', { profile: 'lane-fixture' })
  const first = findView(store.getSnapshot().workbench, browserView(BLANK, 'lane-fixture'))!
  if (first.area === 'main') throw new Error('browser belongs to the fixed panel')
  const id = first.mounted.id
  store.newBrowserTab(id, 'https://example.com/notes')
  const before = viewAt(store.getSnapshot().workbench, id) as BrowserView
  store.openTeamRoom('fixture-b')
  store.revealView(id)
  expect(store.getSnapshot().workbench.navigation.back.at(-1)).toMatchObject({ kind: 'work', view: { kind: 'room', room: 'fixture-b' } })
  store.focusDrivenBrowserTab('lane-fixture')
  expect(store.workSubject()).toBe('team:fixture-a')
  expect(store.getSnapshot().workbench.toolOwners[id]).toBe('team:fixture-a')
  const after = viewAt(store.getSnapshot().workbench, id) as BrowserView
  expect(after.tabs).toEqual(before.tabs)
  expect(after.driven).toBe(before.driven)
  expect(after.active).toBe(before.active)
})

it('opening the default browser from another Team reuses its resource and reveals its recorded owner', () => {
  store.openTeamRoom('fixture-a')
  store.openBrowser()
  const first = browser()
  store.newBrowserTab(first.id, 'https://example.com/notes')
  const before = browser().view
  store.openTeamRoom('fixture-b')
  store.openDetailsTab('activity')
  const otherIntent = store.getSnapshot().workbench.frameTools['team:fixture-b']
  store.openBrowser()
  const workbench = store.getSnapshot().workbench
  expect(dockViews(workbench.right).filter(one => one.view.kind === 'browser')).toEqual([{ id: first.id, view: before }])
  expect(store.workSubject()).toBe('team:fixture-a')
  expect(workbench.toolOwners[first.id]).toBe('team:fixture-a')
  expect(workbench.frameTools['team:fixture-b']).toEqual(otherIntent)
  store.focusDrivenBrowserTab()
  expect(browser().view.tabs).toEqual(before.tabs)
  expect(browser().view.active).toBe(before.active)
})

it('recorded Browser reveal restores the current remembered Team page and tile payload', () => {
  store.openTeamRoom('fixture-a')
  store.openBrowser('https://example.com/')
  const resource = browser()
  const before = store.getSnapshot().workbench.frameSubjects['team:fixture-a']!
  store.setTeamFramePage('fixture-a', 'board')
  const key = 'fixture-runtime\0seat' as never
  store.setRoomSideBySide(before.paneId, { tiles: [key], pinned: [], focused: key, expanded: null, modes: {}, seen: [key] })
  const remembered = store.getSnapshot().workbench.frameSubjects['team:fixture-a']!
  expect(remembered.paneId).toBe(before.paneId)
  expect(remembered.view).toMatchObject({ kind: 'room', room: 'fixture-a', framePage: 'board', sideBySide: { tiles: [key] } })
  store.openTeamRoom('fixture-b')
  store.revealView(resource.id)
  expect(store.getSnapshot().workbench.main.root).toMatchObject({ id: before.paneId, view: remembered.view })
  expect(store.getSnapshot().workbench.toolOwners[resource.id]).toBe('team:fixture-a')
  expect(browser().view).toBe(resource.view)
})

it.each(['thread','side-by-side'] as const)('real Browser reveal preserves the chosen Chat %s and independent pinned tile state', chatLayout => {

  store.openTeamRoom('fixture-chat')
  store.openBrowser('https://example.com/')
  const resource=dockViews(store.getSnapshot().workbench.right).find(one=>one.view.kind==='browser')!
  const owner=store.getSnapshot().workbench.toolOwners[resource.id]!, remembered=store.getSnapshot().workbench.frameSubjects[owner]!
  const key='fixture-runtime\0seat' as never
  store.setRoomSideBySide(remembered.paneId,{tiles:[key],pinned:[key],focused:key,expanded:null,modes:{[key]:'browser'},seen:[key]})
  store.setTeamFramePage('fixture-chat','room',chatLayout)
  store.setTeamFramePage('fixture-chat','board')
  store.setTeamFramePage('fixture-chat','room')
  const fresh=store.getSnapshot().workbench.frameSubjects[owner]!
  expect(fresh).toMatchObject({paneId:remembered.paneId,view:{framePage:'room',chatLayout,sideBySide:{tiles:[key],pinned:[key],focused:key,modes:{[key]:'browser'}}}})
  store.openTeamRoom('another-team')
  store.revealView(resource.id)
  expect(store.getSnapshot().workbench.main.root).toMatchObject({id:remembered.paneId,view:fresh.view})
  expect(store.getSnapshot().workbench.toolOwners[resource.id]).toBe(owner)
})


it('B7 closing and reopening keeps the actually selected second Browser profile', () => {
  store.openTeamRoom('fixture-profile-owner')
  store.openBrowser('https://example.com/first', { profile: 'lane-first' })
  const first = activeView(store.getSnapshot().workbench.right)!
  store.openBrowser('https://example.com/second', { profile: 'lane-second' })
  const second = activeView(store.getSnapshot().workbench.right)!
  expect(second.id).not.toBe(first.id)
  const retained = dockViews(store.getSnapshot().workbench.right)
  store.toggleWorkPanel()
  store.toggleWorkPanel()
  expect(activeView(store.getSnapshot().workbench.right)?.id).toBe(second.id)
  expect(dockViews(store.getSnapshot().workbench.right)).toEqual(retained)
  store.revealView(first.id)
  store.toggleWorkPanel()
  store.toggleWorkPanel()
  expect(activeView(store.getSnapshot().workbench.right)?.id).toBe(first.id)
})

for (const page of [false, true]) it(`agent-driven browser commands preserve the person's main and history (page=${page})`, () => {
  store.openTeamRoom('fixture-a')
  store.openBrowser('https://example.com/first', { profile: 'lane-fixture' })
  const first = findView(store.getSnapshot().workbench, browserView(BLANK, 'lane-fixture'))!
  if (first.area === 'main') throw new Error('fixed browser expected')
  store.newBrowserTab(first.mounted.id, 'https://example.com/person')
  const beforeBrowser = viewAt(store.getSnapshot().workbench, first.mounted.id) as BrowserView
  store.openTeamRoom('fixture-b')
  if (page) store.openDestination({ kind: 'settings', route: { kind: 'section', section: 'general', focus: null } })
  const before = store.getSnapshot().workbench
  store.focusDrivenBrowserTab('lane-fixture')
  expect(store.getSnapshot().workbench.main).toBe(before.main)
  expect(store.getSnapshot().workbench.navigation).toBe(before.navigation)
  expect(store.getSnapshot().workbench.focus).toBe(before.focus)
  expect((viewAt(store.getSnapshot().workbench, first.mounted.id) as BrowserView).active).toBe(beforeBrowser.active)
})

it('an agent reopening its retained browser does not replace another work destination', () => {
  store.openTeamRoom('fixture-a')
  store.openBrowser('https://example.com/first', { profile: 'lane-fixture' })
  store.openTeamRoom('fixture-b')
  const before = store.getSnapshot().workbench
  store.openBrowser('https://example.com/updated', { profile: 'lane-fixture', driven: true })
  expect(store.getSnapshot().workbench.main).toBe(before.main)
  expect(store.getSnapshot().workbench.navigation).toBe(before.navigation)
})

for (const kind of ['changes', 'git'] as const) {
  it(`keeps ${kind} selected on the first and later driven browser commands`, () => {
    store.showViewIn('right', { kind, root: '/workspace' })
    const before = store.getSnapshot().workbench
    const active = activeView(before.right)
    expect(active?.view.kind).toBe(kind)

    store.openBrowser('https://example.com/first', { driven: true })
    store.openBrowser('https://example.com/next', { driven: true })
    store.focusDrivenBrowserTab()

    const after = store.getSnapshot().workbench
    expect(activeView(after.right)).toBe(active)
    expect(after.frameTools).toEqual(before.frameTools)
    expect(after.focus).toBe(before.focus)
    expect(drivenBrowserTab(browser().view).url).toBe('https://example.com/next')

    store.openBrowser()
    expect(activeView(store.getSnapshot().workbench.right)?.view.kind).toBe('browser')
  })
}

it('does not reopen a collapsed browser when the agent uses its tab', () => {
  store.openBrowser('https://example.com/')
  store.togglePanel('right')
  store.focusDrivenBrowserTab()
  expect(rightPanelDrawn(store.getSnapshot().workbench)).toBe(false)
})
