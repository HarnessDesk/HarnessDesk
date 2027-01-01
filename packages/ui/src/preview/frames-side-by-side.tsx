import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'

import { NativeSelect } from '../design'
import { TeamFramePreview } from './TeamFramePreview'
import { shortcutFor } from '../lib/shortcuts'
import { MountProvider } from '../panels/mount'
import { KeyboardHereContext, StoreProvider, useSnapshot, useStore } from '../state/context'
import { Frame } from './main'
import { useTheme } from '../state/theme'
import { PREVIEW_ROOM } from './harness'
import { comparisonVerdictStore, type ComparisonScene } from './comparison-verdict-fixture'
import { SIDE_BY_SIDE_KEYS, sideBySideStore } from './side-by-side-fixture'

/** The browser preview has no app shell, so it supplies the shell's shortcut dispatch here. */
const PreviewShortcutBridge = () => {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const shortcut = shortcutFor(event)
      if (!shortcut || !shortcut.action.startsWith('tile-')) return
      event.preventDefault()
      window.dispatchEvent(new CustomEvent('hd-side-by-side', { detail: shortcut.action }))
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [])
  return null
}

/**
 * The app has one focused pane; this page mounts three rooms, all of which
 * would answer a window chord at once. Each frame says it has the keyboard
 * only while the focus is inside it, the way the app's focused pane does.
 */
const FocusedWhileInside = ({ children }: { readonly children: ReactNode }) => {
  const box = useRef<HTMLDivElement>(null)
  const [inside, setInside] = useState(false)
  useEffect(() => {
    const update = () => setInside(Boolean(box.current?.contains(document.activeElement)))
    document.addEventListener('focusin', update)
    document.addEventListener('focusout', update)
    return () => {
      document.removeEventListener('focusin', update)
      document.removeEventListener('focusout', update)
    }
  }, [])
  return (
    <div ref={box} className="contents">
      <KeyboardHereContext.Provider value={inside}>{children}</KeyboardHereContext.Provider>
    </div>
  )
}

const SideBySideRoomFrame = ({
  id,
  title,
  count,
  expanded,
  comparison,
  browsers = false,
  waiting = false,
  browserCount = count,
}: {
  readonly id: string
  readonly title: string
  readonly count: 2 | 4
  readonly expanded?: boolean
  readonly comparison?: ComparisonScene
  readonly waiting?: boolean
  readonly browsers?: boolean
  readonly browserCount?: 2 | 4
}) => {
  const store = useMemo(() => comparison ? comparisonVerdictStore(comparison) : sideBySideStore({ browsers, waiting }), [comparison, browsers, waiting])
  const tiles = SIDE_BY_SIDE_KEYS.slice(0, count)
  const view = {
    kind: 'room' as const,
    room: PREVIEW_ROOM,
    framePage: 'room' as const,
    chatLayout: 'side-by-side' as const,
    sideBySide: {
      tiles,
      ...(comparison === 'combined' ? { modes: { [tiles[0]!]: 'browser' as const } } : {}),
      ...(browsers ? { modes: Object.fromEntries(tiles.slice(0, browserCount).map(key => [key, 'browser' as const])) } : {}),
      focused: expanded ? tiles[1] : tiles[0],
      ...(expanded ? { expanded: tiles[1] } : {}),
    },
  }
  return (
    <Frame id={id} title={title}>
      <div data-side-by-side-container style={{ width: '100%', height: browsers || comparison === 'combined' ? 700 : 520 }}>
        <StoreProvider store={store}>
          {/* Standalone rooms use the same focus owner as an undocked Team. */}
          <MountProvider scope={{ area: 'main', id: 'team-room', view }}>
            <FocusedWhileInside>
              <TeamFramePreview room={PREVIEW_ROOM} view={view} railOpen={false} />
            </FocusedWhileInside>
          </MountProvider>
        </StoreProvider>
      </div>
    </Frame>
  )
}

export const SideBySideFrames = ({ comparisonOnly = false, scene }: { comparisonOnly?: boolean; scene?: ComparisonScene }) => {
  const approval = new URLSearchParams(location.search).get('approval-dock')
  if (!comparisonOnly && approval !== null) {
    const count = approval === '4' ? 4 : 2
    return <SideBySideRoomFrame id={count === 4 ? 'side-by-side-four' : 'side-by-side-two'} title="Room — Side by side · one member waiting for you" count={count} waiting />
  }
  return (
    <>
      <PreviewShortcutBridge />
      <div className="mt-4 grid grid-cols-1 gap-4">
        {(scene ? [scene] : ['before', 'picked', 'person', 'no-pass'] as const).map(scene => <SideBySideRoomFrame key={scene} id={`comparison-${scene}`} title={`Comparison · ${scene}`} count={2} comparison={scene} />)}
        {!comparisonOnly && <>
        <SideBySideRoomFrame id="side-by-side-browsers" title="Room — Side by side · two live pages" count={2} browsers />
        <SideBySideRoomFrame id="side-by-side-four-browsers" title="Room — Side by side · four tiles with live pages" count={4} browsers browserCount={2} />
        <SideBySideRoomFrame id="side-by-side-two" title="Room — Side by side · two members" count={2} />
        <SideBySideRoomFrame id="side-by-side-four" title="Room — Side by side · four members" count={4} />
        <SideBySideRoomFrame id="side-by-side-expanded" title="Room — Side by side · expanded tile" count={4} expanded />
        </>}
      </div>
    </>
  )
}

/** A dedicated synthetic surface keeps unrelated catalogue stories out of frame audits. */
export const ComparisonVerdictPreview = () => {
  useTheme()
  const store = useStore()
  const snapshot = useSnapshot()
  const scene = new URLSearchParams(window.location.search).get('comparison-verdict')
  return <div className="p-4">
    <label>theme <NativeSelect aria-label="theme" value={snapshot.theme} onChange={event => store.setTheme(event.target.value as 'light' | 'dark')}>
      <option value="light">light</option><option value="dark">dark</option>
    </NativeSelect></label>
    <SideBySideFrames comparisonOnly scene={scene === 'approval' || scene === 'long-reason' || scene === 'merged' || scene === 'chosen' || scene === 'person-merged' || scene === 'person-choice' || scene === 'accept' || scene === 'accept-mixed' || scene === 'person-accept' || scene === 'review-again' || scene === 'stopped' || scene === 'combined' ? scene : undefined} />
  </div>
}

/** Synthetic live and empty Seat browser scenes for coverage and public frames. */
export const TileBrowserFrames = () => {
  useTheme()
  return <main className="grid gap-4 bg-background p-4 text-foreground">
    <SideBySideRoomFrame id="side-by-side-browsers" title="Side by side — each Seat’s browser" count={2} browsers />
    <SideBySideRoomFrame id="side-by-side-browsers-empty" title="Side by side — live pages and Seats with nothing open" count={4} browsers />
  </main>
}
