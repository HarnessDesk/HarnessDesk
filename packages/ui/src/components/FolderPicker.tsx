import { Fragment, useCallback, useEffect, useRef, useState } from 'react'

import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
  Button,
  Dialog,
  EmptyState,
  Input,
  NavigationList,
  Toolbar,
  ToolbarGap,
} from '../design'
import { useSnapshot, useStore } from '../state/context'
import { FolderIcon } from './Icons'
import styles from './FolderPicker.module.css'

/**
 * In-app folder browsing.
 *
 * The desktop shell goes straight to the system dialog and never shows this;
 * it is what the browser build uses, and the fallback when the native dialog
 * is unavailable. Without it, HarnessDesk in a browser could not open a
 * project at all. The path is a breadcrumb — every ancestor is one click
 * away, which is the navigation a folder tree actually needs.
 *
 * It opens beside the folder last worked in — the parent of the open project,
 * else of the latest recent one — where the next project most likely sits,
 * and only a desk with no project yet starts at the home folder. A filter
 * narrows a long listing as it is typed, and Enter goes into the one match.
 *
 * `tall` is the point of the geometry: the surface takes a fixed height, so
 * walking into a folder with two entries does not shrink the dialog and move
 * the buttons out from under the pointer.
 */

/** '/Users/me/code' → [{name:'/',path:'/'},{name:'Users',…},…] */
const crumbsOf = (path: string): readonly { readonly name: string; readonly path: string }[] => {
  const parts = path.split('/').filter(Boolean)
  const crumbs = [{ name: '/', path: '/' }]
  let current = ''
  for (const part of parts) {
    current += `/${part}`
    crumbs.push({ name: part, path: current })
  }
  return crumbs
}

/** The folder that holds `path`, or null at the top. */
const parentOf = (path: string): string | null => {
  const trimmed = path.replace(/\/+$/, '')
  const at = trimmed.lastIndexOf('/')
  return at > 0 ? trimmed.slice(0, at) : at === 0 && trimmed.length > 1 ? '/' : null
}

interface Listing {
  readonly path: string
  readonly parent: string | null
  readonly entries: readonly { readonly name: string; readonly path: string }[]
}

export const FolderPicker = ({ onClose, onChoose, title = 'Choose a project folder', problem }: { onClose: (chosen?: boolean) => void; onChoose?: (path: string) => Promise<boolean>; title?: string; problem?: string | null }) => {
  const store = useStore()
  const [listing, setListing] = useState<Listing | null>(null)
  const [loading, setLoading] = useState(true)
  // A pending open must not answer the next picker after this one is dismissed.
  const active = useRef(true)
  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])
  const close = (chosen?: boolean) => {
    if (!active.current) return
    active.current = false
    onClose(chosen)
  }

  // The runtime's own directory listing where it has one, so the folders on
  // offer are the ones the agent can actually reach.
  const { activeRuntime: runtime, workspace, workspaces } = useSnapshot()
  const [filter, setFilter] = useState('')
  const browse = useCallback(
    (path?: string) => {
      setLoading(true)
      setFilter('')
      void store.transport
        .request('workspace/browse', {
          ...(path === undefined ? {} : { path }),
          ...(runtime ? { runtime } : {}),
        })
        .then((result) => setListing(result))
        .catch(() => setListing(null))
        .finally(() => setLoading(false))
    },
    [store, runtime],
  )

  // Read once, when the dialog opens: a project opened from it must not move
  // the listing under the pointer.
  const [start] = useState(() => {
    const latest = workspace?.path ?? workspaces[0]?.path
    return latest ? parentOf(latest) ?? undefined : undefined
  })
  useEffect(() => browse(start), [browse, start])

  const needle = filter.trim().toLowerCase()
  const shown = listing ? (needle ? listing.entries.filter(entry => entry.name.toLowerCase().includes(needle)) : listing.entries) : []

  const location = (
    <Breadcrumb aria-label="Location" title={listing?.path}>
      <BreadcrumbList className={styles.crumbs}>
        {listing ? (
          crumbsOf(listing.path).map((crumb, index, all) => (
            // A separator is its own `<li>`, a sibling of the crumb's — the
            // same shape every other Breadcrumb caller uses (see
            // `boards-compositions.tsx`). Nested inside the crumb's `<li>`
            // it was an `<li>` inside an `<li>`, which React and the DOM
            // both refuse; this component had never been mounted anywhere
            // to catch it.
            <Fragment key={crumb.path}>
              {index > 1 && <BreadcrumbSeparator>/</BreadcrumbSeparator>}
              <BreadcrumbItem>
                {index === all.length - 1 ? (
                  <BreadcrumbPage>{crumb.name}</BreadcrumbPage>
                ) : (
                  <Button type="button" variant="row" size="row" onClick={() => browse(crumb.path)}>
                    {crumb.name}
                  </Button>
                )}
              </BreadcrumbItem>
            </Fragment>
          ))
        ) : (
          <BreadcrumbItem><BreadcrumbPage>…</BreadcrumbPage></BreadcrumbItem>
        )}
      </BreadcrumbList>
    </Breadcrumb>
  )
  // The path and its filter share one bar, so the list keeps every row of
  // height it had: a short window still shows folders to click.
  const prelude = <Toolbar>
    {location}
    <ToolbarGap />
    <Input aria-label="Filter folders" placeholder="Filter folders" value={filter} measure="name" controlSize="compact"
      onInput={event => setFilter(event.currentTarget.value)}
      onKeyDown={event => {
        if (event.key === 'Enter' && shown.length === 1) { event.preventDefault(); browse(shown[0]!.path) }
      }} />
  </Toolbar>

  return (
    <Dialog
      title={title}
      description={problem ?? 'Click a folder to go into it. Open uses the folder named in the path.'}
      scrollDescription={problem != null}
      size="lg"
      tall
      flush
      onClose={() => close()}
      bodyPrelude={prelude}
      footer={
        <>
          <Button
            variant="default"
            disabled={!listing}
            onClick={async () => {
              if (!listing || !active.current) return
              if (await (onChoose ? onChoose(listing.path) : store.openWorkspace(listing.path, { chosen: true, added: true }))) close(true)
            }}
          >
            Open {listing ? `“${crumbsOf(listing.path).at(-1)?.name ?? listing.path}”` : 'folder'}
          </Button>
          <Button variant="secondary" onClick={() => close()}>Cancel</Button>
        </>
      }
    >
      <NavigationList className={styles.list}>
        {loading && <EmptyState variant="inline" title="Loading…" />}
        {!loading && listing?.entries.length === 0 && (
          <EmptyState variant="inline" title="No sub-folders here." />
        )}
        {!loading && listing && listing.entries.length > 0 && shown.length === 0 && (
          <EmptyState variant="inline" title="No folder here matches." />
        )}
        {shown.map((entry) => (
          <Button
            key={entry.path}
            type="button"
            variant="row" size="row" className={styles.entry}
            onClick={() => browse(entry.path)}
          >
            <FolderIcon size={13} />
            {entry.name}
          </Button>
        ))}
      </NavigationList>
    </Dialog>
  )
}
