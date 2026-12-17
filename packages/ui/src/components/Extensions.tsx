import { useDestinationActive } from '../panels/destination-page'
import { PageExplanation, PageControls } from '../design'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'

import type { McpServer, RuntimeCatalog, RuntimePlugin } from '@harnessdesk/protocol'

import { openExternal } from '../lib/desktop'
import { shortPath } from '../lib/paths'
import { useRuntime, useSnapshot, useStore } from '../state/context'
import { AlertIcon, ExtensionIcon, PluginIcon, ServerIcon } from './Icons'
import { Banner, Button, Chip, EmptyState, IconTile, Monogram, Note, Row, Rows, Search, SectionHead } from '../design'
import { Tabs, TabsList, TabsTrigger } from '../design'

/**
 * The backend's own extension plane, surfaced.
 *
 * HarnessDesk runs no registry here: it renders what the runtime reports and
 * drives the runtime's install and login. Two subsections — the plugin/app
 * store and the MCP servers — because they are two questions ("what can I add"
 * and "what tools are connected") a user asks separately. Everything is the
 * runtime's; the copy says so, and a marketplace that failed to load is shown
 * rather than silently missing.
 */
/** How many marketplace entries to show before asking. */
const PAGE = 12
/** How many failed marketplaces to show before asking: five pushed the tabs below the fold (#219). */
const FAILURES = 3

const disabledLabel = (reason?: string | null): string =>
  reason ? `${reason.charAt(0).toUpperCase()}${reason.slice(1)}` : 'Off'

export const ExtensionsSection = () => {
  const destinationActive = useDestinationActive()

  const store = useStore()
  const runtime = useRuntime()
  const snapshot = useSnapshot()
  const supported = runtime.capabilities.extensionStore || runtime.capabilities.mcp
  const [catalog, setCatalog] = useState<RuntimeCatalog | null>(null)
  const [catalogError, setCatalogError] = useState<string | null>(null)
  const [catalogLoading, setCatalogLoading] = useState(false)
  const [query, setQuery] = useState('')
  const [tab, setTab] = useState<'plugins' | 'apps' | 'mcp'>(
    runtime.capabilities.extensionStore ? 'plugins' : 'mcp',
  )
  const [shown, setShown] = useState(PAGE)
  const [failuresShown, setFailuresShown] = useState(FAILURES)

  const generation = useRef(0)
  const activeRead = useRef(destinationActive)
  activeRead.current = destinationActive
  const workspace = snapshot.workspace?.path
  const scope = useRef({ store, runtime: runtime.id, workspace })
  scope.current = { store, runtime: runtime.id, workspace }
  const reload = useCallback(async () => {
    const sameScope = () => scope.current.store === store && scope.current.runtime === runtime.id && scope.current.workspace === workspace
    if (!activeRead.current || !sameScope()) return
    const epoch = ++generation.current
    const ownsRead = () => activeRead.current && epoch === generation.current && sameScope()
    setCatalogLoading(true)
    try {
      const value = await store.loadCatalog()
      if (ownsRead()) {
        setCatalog(value)
        setCatalogError(null)
      }
    } catch (error) {
      if (ownsRead()) setCatalogError(error instanceof Error ? error.message : String(error))
    } finally {
      if (ownsRead()) setCatalogLoading(false)
    }
  }, [store, runtime.id, workspace])
  useEffect(() => {
    setCatalog(null)
    setCatalogError(null)
  }, [store, runtime.id, workspace])
  useEffect(() => {
    activeRead.current = destinationActive
    if (destinationActive && supported) void reload()
    return () => { generation.current++; activeRead.current = false }
  }, [destinationActive, reload, supported])

  const { installed, available } = useMemo(() => {
    const all = catalog?.plugins ?? []
    const needle = query.trim().toLowerCase()
    const matched = needle
      ? all.filter((plugin) =>
          `${plugin.name} ${plugin.description ?? ''} ${(plugin.keywords ?? []).join(' ')}`
            .toLowerCase()
            .includes(needle),
        )
      : all
    // Featured first among the rest — the order a store shows.
    const featured = new Set(catalog?.featured ?? [])
    const sorted = [...matched].sort((a, b) => rank(a, featured) - rank(b, featured))
    return {
      installed: sorted.filter((plugin) => plugin.installed),
      available: sorted.filter((plugin) => !plugin.installed),
    }
  }, [catalog, query])

  const tabs: { id: typeof tab; label: string; icon: ReactNode }[] = [
    ...(runtime.capabilities.extensionStore
      ? [
          { id: 'plugins' as const, label: 'Plugins', icon: <PluginIcon size={13} /> },
          { id: 'apps' as const, label: 'Apps', icon: <ExtensionIcon size={13} /> },
        ]
      : []),
    ...(runtime.capabilities.mcp ? [{ id: 'mcp' as const, label: 'MCP servers', icon: <ServerIcon size={13} /> }] : []),
  ]

  return (
    <>
      {supported && <PageExplanation>Extensions are plugins, apps and MCP servers managed by {runtime.presentation.name}. For HarnessDesk plugins, open <Button variant="link" size="content"
        onClick={() => store.openDestination({ kind: 'plugins', section: 'installed', id: null })}>Customize › Plugins</Button>.</PageExplanation>}

      {!supported && <Rows><EmptyState variant="row" title="Extensions are not available" description={`${runtime.presentation.name} offers no extensions here.`}>
        <Button variant="outline" size="wrap" onClick={() => store.openDestination({ kind: 'library', section: 'mcp' })}>Open MCP servers in Customize</Button>
      </EmptyState></Rows>}

      {/* A row per marketplace that failed, each with its own words. One row
          counted them all and showed the first message, so with three
          failures two reasons were never seen (#105). */}
      {(catalog?.loadErrors.length ?? 0) > 0 && (
        <>
          <Rows>
            {catalog!.loadErrors.slice(0, failuresShown).map((error, index) => (
              <Row
                /* By position. The list is never sorted or filtered and no row
                   holds state, and two failures can share a source and a
                   message, which as a key made them one row to React (#219). */
                key={index}
                mark={<AlertIcon size={15} />}
                // Under the home folder as `~`, the way paths are shown elsewhere; in full it ran to three lines.
                title={`${shortPath(error.source, snapshot.home)} failed to load`}
                desc={error.message}
                control={<Chip state="broken" label="Failed" />}
              />
            ))}
          </Rows>
          {catalog!.loadErrors.length > failuresShown && (
            <Button variant="secondary" onClick={() => setFailuresShown(catalog!.loadErrors.length)}>
              Show {catalog!.loadErrors.length - failuresShown} more
            </Button>
          )}
        </>
      )}

      {tabs.length > 1 && (
        <>
          {/* Tabs, not `Segmented`. These switch which list is on screen, which
              is what a tab is; `Segmented` is `role="radiogroup"`, so a screen
              reader was announcing "What to show, radio button, 1 of 2" for a
              control that navigates. Same shape, correct semantics, and arrow
              keys now move between them. */}
          <Tabs value={tab} onValueChange={(next) => setTab(next as typeof tab)}>
            <TabsList aria-label="What to show">
              {tabs.map((entry) => (
                <TabsTrigger key={entry.id} value={entry.id}>
                  {entry.id === 'plugins' && installed.length > 0
                    ? `${entry.label} · ${installed.length}`
                    : entry.label}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        </>
      )}

      {tab === 'plugins' && (
        <>
          <PageControls search={{label:"Search plugins",placeholder:"Search plugins",value:query,change:(next) => {
              setQuery(next)
              setShown(PAGE)
            }}}/>
          {catalogError !== null && (
            <Banner tone="warning" title="Could not load plugins" actions={
              <Button variant="secondary" disabled={catalogLoading} onClick={() => void reload()}>Retry</Button>
            }>
              {catalogError}{catalog !== null && ' Showing the last loaded catalogue; plugin status may have changed.'}
            </Banner>
          )}
          {catalog === null ? (
            catalogError === null ? <Note>Loading…</Note> : null
          ) : (
            <>
              <SectionHead level="label" name={`Installed · ${installed.length}`} />
              <Rows>
                {installed.length === 0 ? (
                  <EmptyState variant="row" title={query ? 'No installed plugin matches' : 'Nothing installed yet'} />
                ) : (
                  installed.map((plugin) => <PluginRow key={plugin.id} plugin={plugin} onChanged={reload} />)
                )}
              </Rows>
              <SectionHead level="label" name={`Available · ${available.length}`} />
              <Rows>
                {available.length === 0 ? (
                  <EmptyState variant="row" title="Nothing more to add" />
                ) : (
                  available.slice(0, shown).map((plugin) => (
                    <PluginRow key={plugin.id} plugin={plugin} onChanged={reload} />
                  ))
                )}
              </Rows>
              {available.length > shown && (
                <Button variant="secondary" onClick={() => setShown((count) => count + PAGE * 2)}>
                  Show {Math.min(PAGE * 2, available.length - shown)} more
                </Button>
              )}
            </>
          )}
        </>
      )}

      {tab === 'apps' && <AppDirectory />}
      {tab === 'mcp' && runtime.capabilities.mcp && <McpServers />}
    </>
  )
}

const rank = (plugin: RuntimePlugin, featured: ReadonlySet<string>): number =>
  plugin.installed ? 0 : featured.has(plugin.id) ? 1 : 2

const PluginRow = ({ plugin, onChanged }: { plugin: RuntimePlugin; onChanged?: () => Promise<void> }) => {
  const active=useDestinationActive(),activeRead=useRef(active)
  activeRead.current=active
  const lifetime=useRef(0),wasActive=useRef(active)
  if(wasActive.current!==active){wasActive.current=active;lifetime.current++}
  useEffect(()=>()=>{activeRead.current=false;lifetime.current++},[])
  const store = useStore()
  const [busy, setBusy] = useState(false)
  const [logoBroken, setLogoBroken] = useState(false)

  const toggle = async (): Promise<void> => {
    const owner=lifetime.current
    setBusy(true)
    try {
      await store.setRuntimePluginInstalled(
        plugin.marketplace ?? '',
        plugin.name,
        plugin.id,
        !plugin.installed,
      )
      if(activeRead.current && owner===lifetime.current) await onChanged?.()
    } finally {
      setBusy(false)
    }
  }

  return (
    <Row
      mark={
        // Always a `data:` URI inlined from the installed package — the adapter
        // drops catalogue URLs, because this renderer loads no remote images.
        // `onError` stays for the one case left: a logo file that will not decode.
        plugin.logoUrl && !logoBroken ? (
          <IconTile size="xs">
            <img src={plugin.logoUrl} alt="" onError={() => setLogoBroken(true)} />
          </IconTile>
        ) : plugin.brandColor ? (
          // No logo but an accent: the listing's own colour under its
          // initial, the way the runtime's store draws it.
          <IconTile size="xs" color={plugin.brandColor}>
            <Monogram>{plugin.name.charAt(0).toUpperCase()}</Monogram>
          </IconTile>
        ) : // No logo and no accent: the glyph. Most catalogue rows land here,
        // because a listing's mark lives on the catalogue's own host.
        plugin.external ? (
          <ExtensionIcon size={15} />
        ) : (
          <PluginIcon size={15} />
        )
      }
      title={
        <>
          {plugin.name}
          {plugin.category && <Chip tone="neutral" size="sm" >{plugin.category}</Chip>}
        </>
      }
      desc={
        <>
          {plugin.description}
          {plugin.developer ? `${plugin.description ? ' · ' : ''}by ${plugin.developer}` : ''}
          {plugin.installed && !plugin.enabled && plugin.disabledReason && <>
            {(plugin.description || plugin.developer) && <br />}
            {disabledLabel(plugin.disabledReason)}
          </>}
        </>
      }
      control={
        plugin.external ? (
          <Button variant="outline"
            size="sm"
            disabled={!plugin.installUrl}
            onClick={() => plugin.installUrl && openExternal(plugin.installUrl)}
          >
            {plugin.installed ? 'Connected' : 'Connect'}
          </Button>
        ) : (
          <>
            {/* Installed and yet it will not run. The runtime reports both
                facts and this row drew only the first, so a plugin an
                administrator had turned off — or one this plan does not
                include — sat here reading "Installed" beside nine that
                worked. Nothing to press: none of the agents this app drives
                offers a verb that turns one back on, so the honest control
                is a word, and the removal button beside it. */}
            {plugin.installed && !plugin.enabled && (
              <Chip state="broken" label="Off" />
            )}
            <Button
              size="sm"
              variant={plugin.installed ? 'ghost' : 'outline'}
              disabled={busy}
              onClick={() => void toggle()}
            >
              {busy ? '…' : plugin.installed ? 'Installed' : 'Install'}
            </Button>
          </>
        )
      }
    />
  )
}

/**
 * The app/connector directory, searched rather than listed: it is thousands of
 * entries, and each connects on the runtime's side (a link out), so this is a
 * find-and-connect surface, not an install list.
 */
const AppDirectory = () => {
  const destinationActive = useDestinationActive()

  const store = useStore()
  const runtime = useRuntime()
  const [query, setQuery] = useState('')
  const [apps, setApps] = useState<readonly RuntimePlugin[] | null>(null)

  useEffect(() => {
    if (!destinationActive) return

    let cancelled = false
    const timer = window.setTimeout(() => {
      void store.searchApps(query).then((result) => {
        if (!cancelled) setApps(result.apps)
      })
    }, 200)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [destinationActive, query, store])

  if (!runtime.capabilities.extensionStore) return null

  return (
    <>
      <SectionHead level="label" name="Connect an app" />
      <Note>Connecting happens in {runtime.presentation.name}; HarnessDesk opens the link.</Note>
      <PageControls search={{label:"Search apps to connect",placeholder:"Search apps to connect",value:query,change:setQuery}}/>
      <Rows>
        {apps === null ? (
          <Row title="Type to search" />
        ) : apps.length === 0 ? (
          <EmptyState variant="row" title="No apps match" />
        ) : (
          apps.slice(0, 20).map((app) => <PluginRow key={app.id} plugin={app} />)
        )}
      </Rows>
    </>
  )
}

/** MCP servers the runtime has configured — the tools the agent can call. */
const McpServers = () => {
  const destinationActive = useDestinationActive()

  const store = useStore()
  const runtime = useRuntime()
  const snapshot = useSnapshot()
  const [servers, setServers] = useState<readonly McpServer[] | null>(null)

  const generation=useRef(0)
  const activeRead=useRef(destinationActive)
  activeRead.current=destinationActive
  const reload = useCallback(() => {
    if (!activeRead.current) return
    const epoch=++generation.current
    void store.loadMcpServers().then(value=>{if(activeRead.current && epoch===generation.current)setServers(value)})
  }, [store])
  useEffect(() => {
    activeRead.current=destinationActive
    if (destinationActive) reload()
    return () => {generation.current++;activeRead.current=false}
  }, [destinationActive, reload, snapshot.workspace?.path])

  if (!runtime.capabilities.mcp) return null

  return (
    <>
      <SectionHead level="label"
        name={`MCP servers${servers && servers.length > 0 ? ` · ${servers.length}` : ''}`}
        action={
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              const owner=generation.current
              void store.reloadMcp().then(()=>{if(activeRead.current && owner===generation.current)reload()})
            }}
          >
            Reload
          </Button>
        }
      />
      <Note>
        Configured in {runtime.presentation.name}
        {runtime.presentation.configLocation ? `, in ${runtime.presentation.configLocation}` : ''}.
      </Note>
      <Rows>
        {servers === null ? (
          <Row title="Loading…" />
        ) : servers.length === 0 ? (
          <EmptyState variant="row" title="None configured" />
        ) : (
          servers.map((server) => (
            <Row
              key={server.name}
              mark={<ServerIcon size={15} />}
              title={server.name}
              desc={`${server.tools.length} ${server.tools.length === 1 ? 'tool' : 'tools'} · ${server.resources} ${server.resources === 1 ? 'resource' : 'resources'}${server.status?.description ? ` · ${server.status.description}` : ''}`}
              control={
                server.auth === 'needsLogin' ? (
                  <Button size="sm" variant="default" onClick={() => void store.mcpLogin(server.name)}>
                    Sign in
                  </Button>
                ) : server.status ? (
                  <Chip tone="neutral" label={server.status.label} />
                ) : (
                  <Chip
                    state={server.auth === 'none' ? 'available' : 'ready'}
                    label={
                      server.auth === 'none'
                        ? 'Ready'
                        : server.auth === 'token'
                          ? 'Authorised'
                          : server.auth === 'oauth'
                            ? 'Signed in'
                            : server.auth
                    }
                  />
                )
              }
            />
          ))
        )}
      </Rows>
    </>
  )
}
