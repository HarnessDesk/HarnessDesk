import type { AppUpdateFact, DesktopBridge } from '../lib/desktop'

/**
 * `?frame-update=1` shows the window with an update waiting. The desktop shell
 * is what reports one, so the preview stands in for it here — the same
 * stand-in the visual specs install (`e2e/ui-system/frame-preview-fixture.ts`),
 * kept in the page so the review board's windows, which no spec prepares,
 * show the state too. A bridge already present is left alone. A press says
 * what the shell says from then on, and nothing restarts.
 */
if (new URLSearchParams(location.search).get('frame-update') === '1' && !window.harnessdesk) {
  // The version and the line are what Settings › General draws; the sidebar's row reads only the label.
  let fact: AppUpdateFact = { label: 'Relaunch to update', enabled: true, version: '0.8.0', line: 'stable', checkedAt: null }
  const listeners = new Set<(fact: AppUpdateFact | null) => void>()
  window.harnessdesk = {
    platform: 'fixture', openExternal: () => {}, setTitle: () => {}, onShortcut: () => () => {},
    readAppUpdate: async () => fact,
    onAppUpdate: (receive: (fact: AppUpdateFact | null) => void) => { listeners.add(receive); return () => { listeners.delete(receive) } },
    setUpdateLine: async (line: 'stable' | 'beta') => { fact = { ...fact, line }; listeners.forEach((receive) => receive(fact)); return fact },
    appUpdateAction: () => { fact = { ...fact, label: 'Updating, restarts by itself', enabled: false }; listeners.forEach((receive) => receive(fact)) },
  } as unknown as DesktopBridge
}
