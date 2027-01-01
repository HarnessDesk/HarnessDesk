import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { splitSessionKey, type FileMatch, type GitStatus, type RuntimeId, type SessionKey } from '@harnessdesk/protocol'
import { Button, Dialog, FileChangeChip, LeftColumnBody, LeftColumnEmpty, LeftColumnExplorerFoot, LeftColumnExplorerHead, LeftColumnRow, NavigationList, Search } from '../design'
import { FileIcon, FolderIcon } from '../components/Icons'
import { useSnapshot, useStore } from '../state/context'
import { railLayout, rightPanelFloats, rightPanelOverlays, workRailOpen } from '../state/workbench'
import { editorConversation, effectiveExplorerFilter } from './state'
import { explorerChanges, explorerPath, explorerRows, type ExplorerEntry } from './explorer-tree'
import { branchFiles, committedStatus, useBranchChanges } from '../lib/branch-changes'

/** Session metadata owns both the folder and runtime; a selected workspace is never a substitute. */
export const Explorer = ({ session, onOpen }: { readonly session: SessionKey; readonly onOpen?: (path: string) => void }) => {
  const snapshot = useSnapshot()
  const conversation = snapshot.sessions.get(session)
  const root = conversation?.cwd ? explorerPath(conversation.cwd, conversation.cwd) : null
  const runtime = conversation?.runtime ?? splitSessionKey(session).runtime
  return root ? <ExplorerFolder key={`${session}:${runtime}:${root}`} subject={`session:${session}`} root={root} runtime={runtime} session={session} onOpen={onOpen} />
    : <LeftColumnBody><LeftColumnEmpty>This conversation's folder is not available yet.</LeftColumnEmpty></LeftColumnBody>
}
/** `session`, when the folder is a conversation's: what was committed since it started counts as changed too. */
export const ExplorerFolder = ({ subject, root, runtime, session, onOpen }: { subject: string; root: string; runtime: RuntimeId; session?: SessionKey; onOpen?: (path: string) => void }) => {
  const store = useStore(), snapshot = useSnapshot()
  const state = editorConversation(snapshot.editorState, subject)
  const [listings, setListings] = useState<ReadonlyMap<string, readonly ExplorerEntry[]>>(new Map())
  const [errors, setErrors] = useState<ReadonlyMap<string, string>>(new Map())
  const [git, setGit] = useState<GitStatus | null>(null)
  const [gitError, setGitError] = useState(false)
  const [finding, setFinding] = useState(false)
  const opener = useRef<Element | null>(null)
  const findFile = useCallback(() => {
    opener.current = document.activeElement
    setFinding(true)
  }, [])
  const live = useRef(false), browsing = useRef(new Set<string>()), gitBusy = useRef(false)
  const expanded = useRef(state.expanded)
  expanded.current = state.expanded
  const browse = useCallback((path: string) => {
    if (browsing.current.has(path) || explorerPath(root, path) !== path) return
    browsing.current.add(path)
    void store.transport.request('workspace/browse', { mode: 'entries', root, path, runtime }).then(result => {
      if (!live.current) return
      const entries = result.entries.filter((entry): entry is ExplorerEntry => entry.kind === 'file' || entry.kind === 'directory')
      setListings(before => new Map(before).set(path, entries))
      setErrors(before => { const next = new Map(before); next.delete(path); return next })
    }).catch((error: unknown) => {
      if (live.current) setErrors(before => new Map(before).set(path, error instanceof Error ? error.message : 'Folder could not be read.'))
    }).finally(() => browsing.current.delete(path))
  }, [store, root, runtime])
  useEffect(() => {
    live.current = true
    const refresh = () => {
      browse(root)
      for (const path of expanded.current) browse(path)
      if (gitBusy.current) return
      gitBusy.current = true
      void store.transport.request('git/status', { root }).then(result => {
        if (live.current) { setGit(result); setGitError(false) }
      }).catch(() => { if (live.current) { setGit(null); setGitError(true) } }).finally(() => { gitBusy.current = false })
    }
    refresh()
    const timer = window.setInterval(refresh, 2_000)
    window.addEventListener('focus', refresh)
    return () => { live.current = false; window.clearInterval(timer); window.removeEventListener('focus', refresh) }
  }, [root, store, browse])
  useEffect(() => {
    for (const path of state.expanded) if (!listings.has(path) && !errors.has(path)) browse(path)
  }, [state.expanded, listings, errors, browse])
  const anchor = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    // The Editor sidebar owns the window command and claims it, so two retained trees cannot open two dialogs. A
    // Files pane tree answers the pane form, which the window sends when no sidebar tree claimed ⌘P: its own button
    // says ⌘P, and outside Editor mode the shortcut did nothing. Only a tree on screen answers, and only the first.
    const event = onOpen ? 'harnessdesk:go-to-file-pane' : 'harnessdesk:go-to-file'
    const open = (one: Event) => {
      if (one.defaultPrevented) return
      const here = anchor.current
      if (onOpen && (!here?.isConnected || here.parentElement?.closest('[hidden], [data-hidden], [inert]'))) return
      one.preventDefault()
      findFile()
    }
    window.addEventListener(event, open)
    return () => window.removeEventListener(event, open)
  }, [onOpen, findFile])
  const branch = useBranchChanges(session ?? null, root, git?.headSha, false, '', true)
  const committed = useMemo(() => branchFiles(branch).map(file => ({ path: file.path, status: committedStatus(file.diff) })), [branch])
  const changes = explorerChanges(root, git, committed)
  const filter = git ? effectiveExplorerFilter(state.filter, changes.size > 0) : 'all'
  const rows = explorerRows(root, listings, state.expanded, filter, changes)
  const openFile = (path: string, keep = false) => {
    if (onOpen) { onOpen(path); return false }
    const opened = keep ? store.openEditorFile(subject, path, { keep: true }) : store.openEditorFile(subject, path)
    if (!opened) return false
    // Keep Explorer available for a second click. Reveal the file without
    // closing the pane's tabs or disturbing a side-by-side conversation.
    // An adjacent reader can cover a second tool. Dismissing it restores
    // the underlying tool, so check the panel again before moving focus.
    const afterOpen = store.getSnapshot()
    if (afterOpen.adjacentSession && rightPanelFloats(afterOpen.windowWidth)) {
      store.closeAdjacentSession()
    }
    const revealed = store.getSnapshot()
    if (rightPanelOverlays(revealed.workbench, revealed.windowWidth)) store.toggleWorkPanel()
    // After a swap, Close Chat tucks the entire main region even on a wide
    // screen. Swap back only if it is hidden. The tool stays mounted.
    else if (anchor.current?.closest('[data-slot="fixed-shell"][data-main-hidden="true"]')) store.swapWorkPane()
    // A docked Conversation can leave too little room for Details even on a wide desk.
    const current = store.getSnapshot()
    if (workRailOpen(current.workbench) && railLayout(current).floats) store.toggleWorkRail()
    return true
  }
  return <>
    <LeftColumnExplorerHead name={root.split('/').pop() || root} path={root} filter={filter} changes={git ? changes.size : null}
      onFilter={value => store.setEditorExplorerFilter(subject, value)} />
    <LeftColumnBody>
      {gitError && <LeftColumnEmpty>Changes could not be read.</LeftColumnEmpty>}
      {rows.map(row => <LeftColumnRow key={row.path} label={row.name} title={row.path}
        icon={row.kind === 'directory' ? <FolderIcon size={16} /> : <FileIcon size={16} />}
        tree={{ depth: row.depth, expanded: row.kind === 'directory' ? state.expanded.includes(row.path) : undefined }}
        selected={row.kind === 'file' && row.path === state.active}
        badge={row.status ? <FileChangeChip status={row.status} /> : undefined}
        onClick={() => row.kind === 'directory'
          ? store.setEditorExpandedFolders(subject, state.expanded.includes(row.path) ? state.expanded.filter(path => path !== row.path) : [...state.expanded, row.path])
          : openFile(row.path)}
        onDoubleClick={() => { if (row.kind === 'file') openFile(row.path, true) }} />)}
      {rows.length === 0 && !errors.has(root) && <LeftColumnEmpty>{!listings.has(root) && !errors.has(root) ? 'Loading files…' : filter === 'changed' ? 'No changed files.' : 'No files in this folder.'}</LeftColumnEmpty>}
      {[...errors].map(([path, message]) => <LeftColumnEmpty key={path}>{path.split('/').pop()}: {message}{' '}
        <Button variant="muted" size="sm" onClick={() => browse(path)}>Retry</Button></LeftColumnEmpty>)}
    </LeftColumnBody>
    <span ref={anchor} hidden />
    <LeftColumnExplorerFoot onClick={findFile} />
    {finding && <GoToFile root={root} runtime={runtime} onClose={() => {
      setFinding(false)
      const back = opener.current
      requestAnimationFrame(() => {
        if (back instanceof HTMLElement && back.isConnected && document.activeElement === document.body) back.focus({ preventScroll: true })
      })
    }} onChoose={path => {
      const opened = openFile(path, true)
      setFinding(false)
      if (!opened) return
      // Selection leaves the picker for the file. Dismiss a floating Explorer
      // before focusing the tab so its content is no longer inert.
      store.closeFloatingSidebar()
      // The dialog can unmount before the new file tab has joined the tab list.
      requestAnimationFrame(() => {
        const shell = anchor.current?.closest('[data-slot="fixed-shell"]')
        const tab = shell?.querySelector<HTMLElement>('[data-frame-region="main"] [data-slot="file-tabs"] [role="tab"][aria-selected="true"]')
        tab?.focus({ preventScroll: true })
      })
    }} />}
  </>
}

const FILE_LIMIT = 40

const GoToFile = ({ root, runtime, onClose, onChoose }: {
  root: string; runtime: RuntimeId; onClose: () => void; onChoose: (path: string) => void
}) => {
  const store = useStore()
  const [query, setQuery] = useState('')
  const [highlight, setHighlight] = useState(0)
  const [searchFocused, setSearchFocused] = useState(true)
  const activeRow = useRef<HTMLButtonElement>(null)
  const [result, setResult] = useState<{ query: string; files: readonly FileMatch[]; capped: boolean; error: boolean } | null>(null)
  const needle = query.trim()
  useEffect(() => {
    if (needle.length < 2) return
    let current = true
    const timer = window.setTimeout(() => {
      void store.transport.request('workspace/files', { root, runtime, query: needle, limit: FILE_LIMIT }).then(files => {
        if (current) setResult({
          query: needle, capped: files.length >= FILE_LIMIT, error: false,
          files: files.filter(file => file.kind !== 'directory' && explorerPath(root, file.path) !== null),
        })
      }).catch(() => { if (current) setResult({ query: needle, files: [], capped: false, error: true }) })
    }, 80)
    return () => { current = false; window.clearTimeout(timer) }
  }, [needle, root, runtime, store])
  const visible = result?.query === needle ? result : null
  const matches = visible?.files ?? []
  const active = Math.min(highlight, matches.length - 1)
  const selected = matches[active]
  const message = needle.length < 2 ? 'Type at least two characters.'
    : !visible ? 'Searching…'
    : visible.error ? 'Files could not be searched.'
    : matches.length ? ''
    : visible.capped ? `No files in the first ${FILE_LIMIT} results. Try a more specific search.`
    : 'No files match.'
  const announcement = selected
    ? `${active + 1} of ${matches.length}${visible?.capped ? ' shown' : ''}, ${selected.relativePath ?? selected.path.slice(root.length + 1)}`
    : message
  useEffect(() => { activeRow.current?.scrollIntoView?.({ block: 'nearest' }) }, [visible, active])
  const choose = (file: FileMatch | undefined) => {
    const path = file && explorerPath(root, file.path)
    if (path) onChoose(path)
  }
  return <Dialog title="Go to file" size="md" onClose={onClose}>
    <Search autoFocus label="Find a file" placeholder="Find a file" value={query}
      onChange={value => { setQuery(value); setHighlight(0) }}
      onFocus={() => setSearchFocused(true)} onBlur={() => setSearchFocused(false)}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || active < 0) return
        if (event.key === 'Enter') { event.preventDefault(); choose(matches[active]) }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          setHighlight(Math.max(0, Math.min(matches.length - 1, active + (event.key === 'ArrowDown' ? 1 : -1))))
        }
      }} />
    <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">
      {searchFocused ? announcement : ''}
    </span>
    <NavigationList>
      {matches.map((file, index) => <LeftColumnRow key={file.path} label={file.relativePath ?? file.path.slice(root.length + 1)}
        selected={searchFocused && active === index} ref={active === index ? activeRow : null}
        icon={<FileIcon size={16} />} title={file.path} onClick={() => choose(file)} />)}
      <LeftColumnEmpty>{message}</LeftColumnEmpty>
    </NavigationList>
  </Dialog>
}
