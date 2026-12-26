import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { StoreProvider } from '../src/state/context'
import { useTheme } from '../src/state/theme'
import { dashboardData, DashboardScene } from './dashboard'
import { isDashboardScene, SCENES, type SceneName } from './scenes'
import { PageSceneBody, usePageStore, type PageSceneName } from './pages'
import { RaceScene } from './race'
import { withRealNamesAlways } from './real-names'
import { useFlowsLoop } from './flows-loop'
import { raceStore } from '../src/preview/readme-race'
import { BoardShowcase, boardShowcaseStore, RunShowcase } from './showcase'
import { previewStore } from '../src/preview/harness'
import type { AppStore } from '../src/state/store'
import { HomeTeamScene, homeTeamStore } from './home-team'
import { HomeTileScene, useHomeTileStore, type HomeTile } from './home-tiles'
import { homeDrawn, SCENE_READY } from './home-ready'
import './scene.css'

/** Motion is off when the URL says so or the visitor's system does; every scene reads it from here. */
const useReduced = (motion?: 'reduce') => {
  const [reduced, setReduced] = useState(() => motion === 'reduce' || window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)')
    const change = () => setReduced(motion === 'reduce' || media.matches)
    change()
    media.addEventListener('change', change)
    return () => media.removeEventListener('change', change)
  }, [motion])
  return reduced
}

const SceneBody = ({ name, reduced, store, children }: { name: SceneName; reduced: boolean; store: AppStore; children: ReactNode }) => {
  useTheme()
  const scene = SCENES[name]
  // Visibility governs timers only. This scene has no playback timer; local
  // controls and scrolling remain available even before the parent is ready.
  // The sidebar is shown, not used: `inert` stops the pointer and the keyboard alike, and the column
  // sets it itself when hidden, so a render that clears it is put back. Only this scene is watched.
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const scene = root.current
    if (!scene) return
    const seal = () => scene.querySelectorAll('[data-left-column]').forEach(column => { if (!column.hasAttribute('inert')) column.setAttribute('inert', '') })
    seal()
    const watch = new MutationObserver(seal)
    watch.observe(scene, { subtree: true, childList: true, attributes: true, attributeFilter: ['inert'] })
    return () => watch.disconnect()
  }, [])
  // The page covers its still with this scene when the scene says it is ready. A home scene says so only once its
  // own picture is in the page: two frames after mounting, a slow machine has drawn nothing yet.
  useEffect(() => {
    let frame = 0
    const say = () => { frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => { window.dispatchEvent(new Event(SCENE_READY)); window.parent.postMessage({ type: 'hdDemoReady' }, '*') }) }) }
    const drawn = homeDrawn(name)
    if (!drawn) { say(); return () => cancelAnimationFrame(frame) }
    const wait = window.setInterval(() => {
      if (!root.current || document.fonts.status === 'loading' || !drawn(root.current)) return
      window.clearInterval(wait)
      say()
    }, 50)
    return () => { window.clearInterval(wait); cancelAnimationFrame(frame) }
  }, [name])
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      const message = event.data
      if (!message || typeof message !== 'object') return
      if (message.type === 'theme' && (message.value === 'light' || message.value === 'dark')) store.setTheme(message.value)
    }
    window.addEventListener('message', receive)
    return () => window.removeEventListener('message', receive)
  }, [store])
  return <div ref={root} data-site-scene={name} data-scene-motion={reduced ? 'reduce' : 'interactive'}
    className="site-scene" style={{ width: scene.width, height: scene.height }}>
    {children}
  </div>
}

const Dashboard = ({ name, theme, motion }: { name: SceneName; theme: 'light' | 'dark'; motion?: 'reduce' }) => {
  const data = useMemo(() => { const data = dashboardData(); data.store.setTheme(theme); return data }, [])
  const reduced = useReduced(motion)
  return <StoreProvider store={data.store}><SceneBody name={name} reduced={reduced} store={data.store}><DashboardScene data={data} view={name} /></SceneBody></StoreProvider>
}

const Page = ({ name, theme, motion }: { name: PageSceneName; theme: 'light' | 'dark'; motion?: 'reduce' }) => {
  const store = usePageStore(name, theme)
  const { width, height } = SCENES[name]
  const reduced = useReduced(motion)
  useFlowsLoop(name === 'tour-flows' && !reduced)
  return <StoreProvider store={store}><SceneBody name={name} reduced={reduced} store={store}><PageSceneBody store={store} width={width} height={height} /></SceneBody></StoreProvider>
}

const Race = ({ theme, motion }: { theme: 'light' | 'dark'; motion?: 'reduce' }) => {
  const store = useMemo(() => withRealNamesAlways(raceStore(theme)), [])
  const reduced = useReduced(motion)
  return <StoreProvider store={store}><SceneBody name="hero-race" reduced={reduced} store={store}><RaceScene store={store} motion={reduced ? 'reduce' : undefined} /></SceneBody></StoreProvider>
}

const Run = ({ theme, motion }: { theme: 'light' | 'dark'; motion?: 'reduce' }) => {
  const store = useMemo(() => { const store = previewStore(); store.setTheme(theme); return store }, [])
  const reduced = useReduced(motion)
  return <StoreProvider store={store}><SceneBody name="showcase-run" reduced={reduced} store={store}><RunShowcase motion={reduced ? 'reduce' : undefined} /></SceneBody></StoreProvider>
}

const Board = ({ theme, motion }: { theme: 'light' | 'dark'; motion?: 'reduce' }) => {
  const store = useMemo(() => boardShowcaseStore(theme), [])
  const reduced = useReduced(motion)
  return <StoreProvider store={store}><SceneBody name="showcase-board" reduced={reduced} store={store}><BoardShowcase store={store} motion={reduced ? 'reduce' : undefined} /></SceneBody></StoreProvider>
}

const HomeTeam = ({ name, theme, motion }: { name: 'home-team' | 'home-team-narrow'; theme: 'light' | 'dark'; motion?: 'reduce' }) => {
  const store = useMemo(() => homeTeamStore(theme), [])
  const reduced = useReduced(motion)
  return <StoreProvider store={store}><SceneBody name={name} reduced={reduced} store={store}><HomeTeamScene store={store} narrow={name === 'home-team-narrow'} motion={reduced ? 'reduce' : undefined} /></SceneBody></StoreProvider>
}

/* What stands above the two attempts on a Team's page: the window's bar, the Team's name and its tabs. */
const RACE_TOP = 132

/* The README's race, opening on the pick. The wide window starts at the two agents' own headers, because it is the
   website's first picture and what stands above them pushed the games off the first screen. A phone-wide window
   shows one attempt at a time: the picked one. */
const HomeRace = ({ name, theme, motion }: { name: 'home-race' | 'home-race-narrow'; theme: 'light' | 'dark'; motion?: 'reduce' }) => {
  const store = useMemo(() => { const store = withRealNamesAlways(raceStore(theme)); store.stage(3); return store }, [])
  const reduced = useReduced(motion)
  const narrow = name === 'home-race-narrow'
  return <StoreProvider store={store}><SceneBody name={name} reduced={reduced} store={store}>
    <div className="h-full overflow-hidden"><div style={narrow ? { height: '100%' } : { marginTop: -RACE_TOP, height: `calc(100% + ${RACE_TOP}px)` }}>
      <RaceScene store={store} opening="pick" focused={narrow ? 1 : 0} motion={reduced ? 'reduce' : undefined} />
    </div></div>
  </SceneBody></StoreProvider>
}

/* The home page's own scenes all carry its name. */
const isHomeScene = (name: SceneName): name is Extract<SceneName, `home-${string}`> => name.startsWith('home-')

/* A tile and a phone-wide twin draw the same thing; only the window they stand in differs. */
const tileOf = (name: SceneName) => name.replace(/-narrow$/, '') as HomeTile | 'home-limits'

const HomeTileBody = ({ name, theme, motion }: { name: SceneName; theme: 'light' | 'dark'; motion?: 'reduce' }) => {
  const store = useHomeTileStore(theme)
  const reduced = useReduced(motion)
  return <StoreProvider store={store}><SceneBody name={name} reduced={reduced} store={store}><HomeTileScene name={tileOf(name) as HomeTile} /></SceneBody></StoreProvider>
}

/* What is left on each plan: the Dashboard's own table, at a tile's size. */
const HomeLimits = ({ name, theme, motion }: { name: SceneName; theme: 'light' | 'dark'; motion?: 'reduce' }) => {
  const data = useMemo(() => {
    const data = dashboardData()
    data.store.setTheme(theme)
    return data
  }, [])
  const reduced = useReduced(motion)
  return <StoreProvider store={data.store}><SceneBody name={name} reduced={reduced} store={data.store}><DashboardScene data={data} view="dashboard-limits" /></SceneBody></StoreProvider>
}

export const SiteScene = ({ name, theme = 'light', motion }: { name: SceneName; theme?: 'light' | 'dark'; motion?: 'reduce' }) =>
  name === 'home-team' || name === 'home-team-narrow' ? <HomeTeam name={name} theme={theme} motion={motion} />
    : name === 'home-race' || name === 'home-race-narrow' ? <HomeRace name={name} theme={theme} motion={motion} />
    : tileOf(name) === 'home-limits' ? <HomeLimits name={name} theme={theme} motion={motion} />
    : isHomeScene(name) ? <HomeTileBody name={name} theme={theme} motion={motion} />
    : name === 'hero-race' ? <Race theme={theme} motion={motion} />
    : name === 'showcase-run' ? <Run theme={theme} motion={motion} />
    : name === 'showcase-board' ? <Board theme={theme} motion={motion} />
    : isDashboardScene(name) ? <Dashboard name={name} theme={theme} motion={motion} /> : <Page name={name} theme={theme} motion={motion} />
