import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { PluginInstance } from '@harnessdesk/protocol'

import {
  AppCover, AppGuest, AppMark, AppStage, Banner, Button, Chip, CodeBlock, Dialog,
  EmptyState, MenuItem, MenuSeparator, Spinner,
} from '../design'
import { appPageAddress, askAppPage, hasAppPages, onAppPageEvent, prepareAppPage, setAppDesk, type AppPageEvent } from '../lib/desktop'
import { useDestinationPage } from '../panels/destination-page'
import { useTopBar } from '../panels/top-bar'
import {
  APP_LOADING_SHOWN_MS, APP_NOT_ANSWERING_MS, appPageState, appReviewSource, appSourceLabel, appSourceTitle, deskTokens,
  pageClosedSentence, QUIET, refusalSentence, stoppedSentence, type AppActivity, type AppPageClosed,
} from '../state/app-pages'
import { useSnapshot, useStore } from '../state/context'
import { sidebarPlacement } from '../state/workbench'
import { useAppCommandQuestion } from './AppCommandQuestion'
import { InstallPlugin } from './InstallPlugin'
import { UninstallPlugin } from './UninstallPlugin'
import { PluginIcon, RefreshIcon, RetryIcon, SettingsIcon, SidebarIcon, TranscriptIcon, TrashIcon } from './Icons'
import { WindowControls } from './WindowControls'

/**
 * A plugin's own screen (docs/plugin-isolation.md, "A plugin's own screen").
 *
 * The desk keeps its top bar and sidebar; the plugin's page fills the main
 * area in a sandboxed guest on an origin of its own. Every state around the
 * page — starting, not answering, stopped, refused, offline, an ask waiting
 * for the person — is drawn here, by the desk, from the desk's own records.
 */
export const AppPage = ({ id }: { readonly id: string }) => {
  const snapshot = useSnapshot()
  const plugin = snapshot.plugins.find(one => one.identity.id === id && one.app !== undefined) ?? null
  if (!plugin) return <AppGone id={id} />
  return <AppScreen key={id} plugin={plugin} activity={QUIET} />
}

/** What the page is doing, as the shell reported it, since the guest was last (re)loaded. */
type Guest = 'loading' | 'ready' | 'gone' | { readonly closed: AppPageClosed | undefined }

/** Whether the desk sealed the page's session: the page is drawn only once it has. */
type Sealed = 'waiting' | 'yes' | 'no'

/** The guest's web contents id, once the tag is attached; null before, or outside the desktop app. */
const guestIdOf = (element: HTMLElement): number | null => {
  try {
    const id = (element as HTMLElement & { getWebContentsId?: () => number }).getWebContentsId?.()
    return typeof id === 'number' ? id : null
  } catch {
    return null
  }
}

const AppScreen = ({ plugin, activity }: { readonly plugin: PluginInstance; readonly activity: AppActivity }) => {
  const store = useStore()
  const snapshot = useSnapshot()
  const scope = useDestinationPage()
  const id = plugin.identity.id
  const name = plugin.identity.name
  const state = appPageState(plugin)
  const online = useOnline()
  const [load, setLoad] = useState(0)
  const [guest, setGuest] = useState<Guest>('loading')
  const [sealed, setSealed] = useState<Sealed>('waiting')
  const [waited, setWaited] = useState<'none' | 'shown' | 'long'>('none')
  const [log, setLog] = useState(false)
  const [uninstall, setUninstall] = useState(false)
  const [review, setReview] = useState<string | null>(null)
  const shell = hasAppPages()

  useAppDesk(online, shell)

  // The guest now drawn, as the shell knows it. The shell tells the window
  // that a guest attached before it says anything of that guest, so a note
  // naming any other guest is about a page already replaced, and is dropped.
  // A page says ready once, though, and that can pass before the window knows
  // its guest, so the window also asks what the shell last knew of it.
  const attached = useRef<number | null>(null)
  const heard = useRef(0)
  const { hear, question } = useAppCommandQuestion(plugin.instanceId, scope.active && state.kind === 'running' && guest === 'ready')
  const take = useCallback((event: AppPageEvent): void => {
    if (event.pluginId !== id) return
    if (event.guestId !== undefined && event.guestId !== attached.current) return
    if (event.state === 'run' || event.state === 'run-withdrawn') { hear(event); return }
    heard.current += 1
    setGuest(event.state === 'ready' ? 'ready' : event.state === 'closed' ? { closed: event.cause } : 'gone')
  }, [hear, id])
  const ask = useCallback((): void => {
    const guestId = attached.current
    if (guestId === null) return
    const before = heard.current
    // Anything said while this was on its way is newer than the answer.
    void askAppPage(guestId).then(known => { if (known && heard.current === before && attached.current === guestId) take(known) })
  }, [take])
  const guestRef = useCallback((element: HTMLElement | null) => {
    if (!element) return
    const onAttach = () => { attached.current = guestIdOf(element); ask() }
    element.addEventListener('did-attach', onAttach)
    element.addEventListener('dom-ready', onAttach)
    return () => {
      element.removeEventListener('did-attach', onAttach)
      element.removeEventListener('dom-ready', onAttach)
      attached.current = null
    }
  }, [ask])
  useEffect(() => {
    const stop = onAppPageEvent(take)
    ask()
    return stop
  }, [take, ask])

  // A fresh load, or the process coming back, starts the waiting clock again.
  const running = state.kind === 'running'
  // The page's walls stand before it is drawn: its session is sealed first,
  // and a session that could not be is tried again by Reload.
  useEffect(() => {
    if (!shell || !running) return
    let live = true
    void prepareAppPage(id).then(ok => { if (live) setSealed(ok ? 'yes' : 'no') })
    return () => { live = false }
  }, [id, shell, running, load])
  useEffect(() => {
    setGuest('loading')
    setWaited('none')
  }, [load, running])
  const waiting = shell && (state.kind === 'starting' || (running && guest === 'loading'))
  useEffect(() => {
    if (!waiting) return
    const shown = window.setTimeout(() => setWaited('shown'), APP_LOADING_SHOWN_MS)
    const long = window.setTimeout(() => setWaited('long'), APP_NOT_ANSWERING_MS)
    return () => { window.clearTimeout(shown); window.clearTimeout(long) }
  }, [waiting, load])

  const reload = useCallback(() => setLoad(value => value + 1), [])
  const restart = useCallback(() => { void store.restartPlugin(id).then(reload) }, [id, reload, store])
  const settings = useCallback(() => store.openDestination({ kind: 'plugins', section: 'installed', id }), [id, store])
  const reviewSource = appReviewSource(plugin)

  const away = sidebarPlacement(snapshot) !== 'column'
  const hidden = snapshot.hiddenApps.includes(id)
  useTopBar(scope.owner, {
    heading: true,
    lead: <WindowControls />,
    corner: away,
    terminal: false,
    mark: <AppMark icon={plugin.app?.icon ?? null} fallback={<PluginIcon size={16} />} />,
    place: name,
    placeTitle: name,
    titleAside: <Chip tone="neutral" variant="quiet" size="sm" label={appSourceLabel(plugin)} title={appSourceTitle(plugin)} />,
    tools: <Button variant="ghost" size="icon-sm" aria-label={`Reload ${name}`} title={`Reload ${name}`}
      disabled={!shell || !running} onClick={reload}><RefreshIcon size={16} /></Button>,
    more: close => <>
      <MenuItem label="Restart" icon={<RetryIcon size={16} />} title={`Stop ${name}'s process and start it again`}
        disabled={!plugin.enabled && 'It is turned off.'} onSelect={() => { restart(); close() }} />
      <MenuItem label="Show its log" icon={<TranscriptIcon size={16} />} onSelect={() => { setLog(true); close() }} />
      <MenuItem label="Plugin settings…" icon={<SettingsIcon size={16} />} onSelect={() => { settings(); close() }} />
      {hidden && <MenuItem label="Show in sidebar" icon={<SidebarIcon size={16} />} title={`Put ${name} back in the sidebar's Apps group`}
        onSelect={() => { void store.setAppHidden(id, false); close() }} />}
      {plugin.identity.source.kind !== 'builtin' && <>
        <MenuSeparator />
        <MenuItem label="Uninstall…" icon={<TrashIcon size={16} />} danger onSelect={() => { setUninstall(true); close() }} />
      </>}
    </>,
  }, scope.active)

  const cover = !shell ? <NotHere name={name} />
    : state.kind === 'off' ? <Stated title={`${name} is turned off`} description="Turn it on to open its screen. Its settings were kept.">
        <Button onClick={() => { void store.setPluginEnabled(id, true) }}>Turn on</Button>
      </Stated>
    : state.kind === 'refused' ? <Stated title={`${name} didn't start`} description={refusalSentence(state.reason, state.message)}>
        <>
          {state.reason === 'changed' && reviewSource && <Button onClick={() => setReview(reviewSource)}>Review and allow</Button>}
          {plugin.identity.source.kind !== 'builtin' && <Button variant="secondary" onClick={() => setUninstall(true)}>Uninstall</Button>}
        </>
      </Stated>
    : state.kind === 'crashed' ? <Stated title={`${name} stopped`}
        description={stoppedSentence(state)}>
        <>
          <Button onClick={restart}>Restart</Button>
          <Button variant="secondary" onClick={() => setLog(true)}>Show its log</Button>
        </>
      </Stated>
    : sealed === 'no' ? <Stated title={`${name}'s page could not be opened`} description="HarnessDesk could not set up the sandbox its page runs in, so the page was not shown. Reload tries again.">
        <Button onClick={reload}>Reload</Button>
      </Stated>
    : guest === 'gone' ? <Stated title={`${name}'s page stopped`} description="Its process is still running. Reload brings the page back.">
        <Button onClick={reload}>Reload</Button>
      </Stated>
    : typeof guest === 'object' ? <Stated title={`${name}'s page was closed`} description={pageClosedSentence(guest.closed)}>
        <>
          <Button onClick={reload}>Reload</Button>
          <Button variant="secondary" onClick={() => setLog(true)}>Show its log</Button>
        </>
      </Stated>
    : waited === 'long' && waiting ? <Stated title={`${name} is not answering`} description={`Its page has not said it is ready after ${APP_NOT_ANSWERING_MS / 1000} seconds.`}>
        <>
          <Button onClick={restart}>Restart</Button>
          <Button variant="secondary" onClick={() => setLog(true)}>Show its log</Button>
        </>
      </Stated>
    : waited === 'shown' && waiting ? <Stated icon={<Spinner aria-hidden />} title={`Starting ${name}…`} />
    : null
  const address = appPageAddress(id)
  const asked = question !== null || activity.asks > 0

  return <AppStage notice={shell && !online && <Banner tone="warning" title="You're offline.">
      {`${name} keeps what it has on this Mac; anything it needs the network for waits until you're back.`}
    </Banner>}>
    {shell && running && sealed === 'yes' && <AppGuest key={load} ref={guestRef} src={address.src} partition={address.partition} title={name} under={cover !== null ? 'cover' : asked ? 'ask' : 'none'} />}
    {cover && <AppCover>{cover}</AppCover>}
    {question}
    {log && <AppLog plugin={plugin} onClose={() => setLog(false)} />}
    {review && <InstallPlugin source={review} onClose={() => setReview(null)} />}
    {uninstall && <UninstallPlugin pluginId={id} name={name}
      onCancel={() => setUninstall(false)}
      onConfirmed={done => { setUninstall(false); void done.then(() => store.openDestination({ kind: 'plugins', section: 'installed', id: null })) }} />}
  </AppStage>
}

const Stated = ({ icon, title, description, children }: {
  readonly icon?: ReactNode; readonly title: string; readonly description?: string; readonly children?: ReactNode
}) => <EmptyState fill childrenInRow title={title} {...(icon ? { icon } : {})} {...(description ? { description } : {})}>{children}</EmptyState>

/** The desk UI also runs in a plain browser (the preview harness, the site's demos), which has no sandbox to give a page. */
const NotHere = ({ name }: { readonly name: string }) =>
  <Stated title={`${name} opens in the HarnessDesk app`} description="A plugin's own screen runs only in the desktop app, where it gets a sandbox of its own." />

/** A destination left behind by an uninstall, or an app whose plugin no longer has a screen. */
const AppGone = ({ id }: { readonly id: string }) => {
  const store = useStore()
  const scope = useDestinationPage()
  const snapshot = useSnapshot()
  useTopBar(scope.owner, { lead: <WindowControls />, corner: sidebarPlacement(snapshot) !== 'column', terminal: false, place: null, more: () => null }, scope.active)
  return <AppStage><AppCover><Stated title="This app is not installed" description={`No installed plugin called “${id}” has a screen of its own.`}>
    <Button variant="secondary" onClick={() => store.openDestination({ kind: 'plugins', section: 'installed', id: null })}>Open Plugins</Button>
  </Stated></AppCover></AppStage>
}

/** What its process wrote lately, and how it ended: read from the host, which keeps the last lines of each plugin. */
const AppLog = ({ plugin, onClose }: { readonly plugin: PluginInstance; readonly onClose: () => void }) => {
  const store = useStore()
  const [lines, setLines] = useState<readonly string[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    store.readPluginLog(plugin.identity.id)
      .then(read => { if (live) setLines(read) })
      .catch((thrown: unknown) => { if (live) setError(thrown instanceof Error ? thrown.message : String(thrown)) })
    return () => { live = false }
  }, [plugin.identity.id, store])
  return <Dialog title={`${plugin.identity.name}'s log`} size="lg" onClose={onClose}
    footer={<Button variant="default" onClick={onClose}>Close</Button>}>
    {error ? <EmptyState variant="inline" title={error} />
      : lines === null ? <EmptyState variant="inline" title="Reading…" />
        : lines.length === 0 ? <EmptyState variant="inline" title="Nothing written yet." />
          : <CodeBlock output={lines.join('\n')} copyLabel="Copy the log" />}
  </Dialog>
}

/** Whether the machine is online, as the desk's document sees it. */
const useOnline = (): boolean => {
  const [online, setOnline] = useState(() => typeof navigator === 'undefined' ? true : navigator.onLine)
  useEffect(() => {
    const on = () => setOnline(true), off = () => setOnline(false)
    window.addEventListener('online', on)
    window.addEventListener('offline', off)
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off) }
  }, [])
  return online
}

/**
 * Lends app pages the desk's look and online state: once on mount, again on
 * each change of theme (an attribute or class on the root or body) and of
 * connectivity. The shell passes it on to every page that is open.
 */
const useAppDesk = (online: boolean, shell: boolean): void => {
  useEffect(() => {
    if (!shell) return
    let frame = 0
    const send = () => {
      frame = 0
      setAppDesk({
        online: navigator.onLine,
        tokens: deskTokens(getComputedStyle(document.body)),
        scheme: document.body.hasAttribute('data-hd-dark-theme') ? 'dark' : 'light',
      })
    }
    const soon = () => { if (!frame) frame = window.requestAnimationFrame(send) }
    send()
    const watch = new MutationObserver(soon)
    watch.observe(document.documentElement, { attributes: true })
    watch.observe(document.body, { attributes: true })
    const scheme = window.matchMedia?.('(prefers-color-scheme: dark)')
    scheme?.addEventListener('change', soon)
    return () => {
      watch.disconnect()
      scheme?.removeEventListener('change', soon)
      if (frame) window.cancelAnimationFrame(frame)
    }
  }, [shell])
  useEffect(() => { if (shell) setAppDesk({ online }) }, [online, shell])
}
