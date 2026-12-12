import { useMemo } from 'react'
import { BrowserPane } from '../components/BrowserPane'
import { MountProvider } from '../panels/mount'
import { StoreProvider } from '../state/context'
import { useTheme } from '../state/theme'
import { previewStore } from './harness'
import { Frame } from './main'

/**
 * The Browser pane with nothing in it: a pane the person opened, whose agent
 * has since closed its browser. `?empty-browser` draws it once; the pane's
 * blank page offers the next thing to do instead of leaving the space bare.
 */
const EmptyBrowserPanes = () => {
  useTheme()
  return <main className="grid gap-4 p-4">
    <Frame id="empty-browser-pane" title="Browser — nothing open, the person's pane">
      <div className="h-[420px]">
        <MountProvider
          scope={{
            area: 'main',
            id: 'panel-empty-browser',
            view: { kind: 'browser', tabs: [{ id: 'tab-1', url: 'about:blank' }], active: 'tab-1', driven: 'tab-1', person: true },
          }}
        >
          <BrowserPane />
        </MountProvider>
      </div>
    </Frame>
  </main>
}

export const EmptyBrowserFrames = () => {
  const store = useMemo(() => previewStore({ theme: new URLSearchParams(window.location.search).get('theme') === 'dark' ? 'dark' : 'light' }), [])
  return <StoreProvider store={store}><EmptyBrowserPanes /></StoreProvider>
}
