import { sessionKey } from '@harnessdesk/protocol'
import { isChatFolder, projectWorkspaces } from '../lib/chats'
import { useDestinationActive } from '../panels/destination-page'
import { PageExplanation, PageControls, Clipped, RowButton } from '../design'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { HistorySummary, HostMethods, RuntimeId, RuntimeInfo } from '@harnessdesk/protocol'
import { BoardMenuButton, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, Button, Chip, ConfirmDialog, EmptyState, Note, Row, Rows, RowValue, SectionHead, Switch, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Text } from '../design'
import { folderName } from '../lib/projects'
import { sessionLabel, sessionOpening } from '../lib/sessions'
import { useSnapshot, useStore } from '../state/context'
import { RuntimeFace } from './RuntimeFace'
import { DeleteSession } from './DeleteSession'

const reason = (error: unknown): string => error instanceof Error ? error.message : String(error)
const scanTime = (at: number): string => new Date(at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

/** Imported metadata is queried separately from the desk's sidebar index. */
export const HistorySection = ({ focus = null, onOpenAgent, onOpen }: {
  focus?: string | null
  onOpenAgent: (id: string) => void
  onOpen: () => void
}) => {
  const destinationActive = useDestinationActive()

  const store = useStore()
  const snapshot = useSnapshot()
  const [agent, setAgent] = useState(focus ?? '')
  const [project, setProject] = useState('')
  const [query, setQuery] = useState('')
  const [hidden, setHidden] = useState(false)
  const [rows, setRows] = useState<readonly HistorySummary[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState<'list' | 'more' | null>('list')
  const [problem, setProblem] = useState<string | null>(null)
  const [retry, setRetry] = useState(0)
  const [deleting, setDeleting] = useState<HistorySummary | null>(null)
  const [projects, setProjects] = useState<readonly { cwd: string; root: string }[]>([])
  const [viewport, setViewport] = useState({ top: 0, height: 440, pitch: 44, columns: 4 })
  const scroll = useRef<HTMLDivElement>(null)
  const opens=useRef(0)
  useEffect(()=>{return()=>{opens.current++}},[destinationActive])
  const epoch = useRef(0)
  const paging = useRef(false)
  const loaded = useRef(rows)
  loaded.current = rows
  const importable = useMemo(() => snapshot.runtimes.filter(info => info.capabilities.listHistory), [snapshot.runtimes])
  const params = useMemo<HostMethods['history/list']['params']>(() => ({ pageSize: 100, includeHidden: hidden,
    ...(agent ? { runtimes: [agent as RuntimeId] } : {}), ...(project ? { repoRoot: project } : {}), ...(query.trim() ? { query: query.trim() } : {}) }), [agent, project, query, hidden])
  /** The list these rows are of. Reading the same list again changes nothing on the page until it is there. */
  const [readOf, setReadOf] = useState<typeof params | null>(null)
  const first = readOf !== params
  const appliedFocus=useRef(focus)
  useEffect(() => { if (destinationActive && appliedFocus.current!==focus) { appliedFocus.current=focus;setAgent(focus ?? '') } }, [destinationActive, focus])

  useEffect(() => {
    if (!destinationActive) return

    let live = true
    const rescan = async () => {
      const results = await Promise.allSettled(importable.map(info => store.loadHistoryImport(info.id)))
      if (!live) return
      const imports = store.getSnapshot().historyImports
      await Promise.allSettled(importable.filter((info, i) => results[i]?.status === 'fulfilled' && imports[info.id] !== null && imports[info.id] !== undefined)
        .map(info => store.transport.request('history/import', { runtime: info.id })))
    }
    void rescan()
    const focus = () => { setRetry(was => was + 1); void rescan() }
    window.addEventListener('focus', focus)
    return () => { live = false; window.removeEventListener('focus', focus) }
  }, [destinationActive, store, importable])

  const read = useCallback(async (generation: number, after?: string, capacity = 100) => {
    setLoading(after ? 'more' : 'list')
    setProblem(null)
    try {
      let page = await store.transport.request('history/list', { ...params, ...(after ? { cursor: after } : {}) })
      // Reconcile every loaded page before swapping the rows. A refresh must
      // not discard the page being read or detach its scroll viewport.
      while (!after && page.data.length < capacity && page.nextCursor) {
        if (epoch.current !== generation) return
        const next = await store.transport.request('history/list', { ...params, cursor: page.nextCursor })
        page = { data: [...page.data, ...next.data], nextCursor: next.nextCursor }
      }
      if (epoch.current !== generation) return
      setRows(previous => after ? [...new Map([...previous, ...page.data].map(row => [`${row.runtime}:${row.id}`, row])).values()] : page.data)
      setCursor(page.nextCursor ?? null)
      setReadOf(params)
      setProjects(previous => [...new Map([...previous, ...page.data.map(row => ({ cwd: row.cwd, root: row.repo?.root ?? row.cwd }))]
        .map(candidate => [JSON.stringify([candidate.cwd, candidate.root]), candidate])).values()])
    } catch (error) { if (epoch.current === generation) setProblem(reason(error)) }
    finally { if (epoch.current === generation) { setLoading(null); paging.current = false } }
  }, [store, params])
  const previousRead = useRef<typeof read | null>(null)
  useEffect(() => {
    if (!destinationActive) return

    const reset = previousRead.current !== read
    previousRead.current = read
    const generation = ++epoch.current
    paging.current = false
    if (reset) {
      setRows([]); setCursor(null)
      if (scroll.current) scroll.current.scrollTop = 0
      setViewport(was => ({ ...was, top: 0 }))
    }
    void read(generation, undefined, reset ? 100 : Math.max(100, loaded.current.length))
    return () => { epoch.current++ }
  }, [destinationActive, read, snapshot.historyRevision, retry])
  useEffect(() => {
    if (!destinationActive) return

    const node = scroll.current
    if (!node) return
    const measure = () => setViewport(was => ({ ...was, height: node.clientHeight || 440,
      pitch: parseFloat(getComputedStyle(node).getPropertyValue('--hd-table-row-min-bare')) || 44 }))
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure); observer.observe(node)
    return () => observer.disconnect()
  }, [destinationActive, rows.length === 0])
  const projectOptions = [...new Set([...projects.filter(candidate => !isChatFolder(candidate.cwd, snapshot.chatsFolderRoots)).map(candidate => candidate.root), ...projectWorkspaces(snapshot.workspaces, snapshot.chatsFolderRoots).map(workspace => workspace.repo?.root ?? workspace.path)])].filter(root => !isChatFolder(root, snapshot.chatsFolderRoots)).sort()
  const hasSearchableHistory = rows.length > 0 || query.trim() !== '' || agent !== '' || project !== '' || hidden
  const open = async (row: HistorySummary): Promise<void> => {
    if (!destinationActive) return
    const generation = ++opens.current
    const destination=store.getSnapshot().workbench.navigation.current
    const read = await store.openSession(row.id, { runtime: row.runtime, preview: true, reveal: false, preserveLayoutOnReadFailure: true })
    if (!read || opens.current !== generation || store.getSnapshot().workbench.navigation.current!==destination) return
    store.showViewIn('main', { kind: 'conversation', session: sessionKey(row.runtime, row.id) })
    onOpen()
  }
  useEffect(() => { if (!destinationActive) { setDeleting(null) } }, [destinationActive])

  return <>
    <PageExplanation>Conversations imported from your runtimes’ own history. The ones you have here are in the sidebar under their project, and archived ones are in Archive. Open one to preview it; send a message to add it to the sidebar.</PageExplanation>
    {hasSearchableHistory && <>
      <PageControls search={{label:'Search history titles',placeholder:'Search titles',value:query,change:setQuery}}
        choices={[{id:'agent',title:'Runtime',value:agent,options:[{value:'',label:'All runtimes'},...snapshot.runtimes.map(info=>({value:info.id,label:info.presentation.name}))],change:setAgent},
          {id:'project',title:'Project',value:project,options:[{value:'',label:'All projects'},...projectOptions.map(root=>({value:root,label:folderName(root)}))],change:setProject}]}/>
      <Rows><Row title="Show hidden" control={<Switch aria-label="Show hidden" checked={hidden} onCheckedChange={setHidden}/>}/></Rows>
    </>}
    {problem && <Note tone="bad" action={<Button variant="outline" size="sm" onClick={() => setRetry(was => was + 1)}>Retry</Button>}>{problem}</Note>}
    {!first && !problem && rows.length === 0 && (hasSearchableHistory
      ? <EmptyState variant="inline" align="start" title="Nothing matches these filters." />
      : <Rows><EmptyState variant="row" title="Nothing imported yet" description="Import history from a runtime’s settings page." />
          {importable.map(info => <RowButton key={info.id} kind="record" mark={<RuntimeFace runtime={info} size="navigation" />}
            title={info.presentation.name} onClick={() => onOpenAgent(info.id)} />)}</Rows>)}
    {rows.length > 0 && <Table aria-rowcount={rows.length + 1} rows="bare" density="comfortable" inset="row" viewport={{ref:scroll, 'data-history-scroll':true, onScroll:event => {
      const node = event.currentTarget
      setViewport(was => ({ ...was, top: node.scrollTop, height: node.clientHeight || 440 }))
      if (cursor && !paging.current && !loading && node.scrollTop + node.clientHeight >= node.scrollHeight - 176) {
        paging.current = true; void read(epoch.current, cursor)
      }
    }}}>
        <TableHeader><TableRow><TableHead>Conversation</TableHead><TableHead collapseBelow="sm">Project</TableHead><TableHead align="end">Last active</TableHead><TableHead aria-label="Actions" /></TableRow></TableHeader>
        <TableBody window={viewport}>{rows.map((row, index) => {
          const info = snapshot.runtimes.find(info => info.id === row.runtime)
          const title = sessionLabel(row.title, row.preview)
          const deletable = info?.capabilities.deleteHistory === 'trash'
          const deleteReason = !info ? 'This conversation’s runtime is unavailable.' : info.capabilities.deleteHistory === 'erase'
            ? `${info.presentation.name} erases it for good, so delete it there` : !deletable ? `${info.presentation.name} doesn’t support deletion.` : undefined
          return <TableRow aria-rowindex={index + 2} key={`${row.runtime}:${row.id}`} interactive onClick={() => open(row)}>
            <TableCell lead={info && <RuntimeFace runtime={info} size="navigation" />}><Text as="span" role="row">
              <Button variant="link" size="content" title={sessionOpening(row.title, row.preview) ?? title}><Clipped>{title}</Clipped></Button>
              {row.archived && <Chip tone="neutral">Archived</Chip>}{row.hidden && <Chip tone="neutral">Hidden</Chip>}
            </Text></TableCell>
            <TableCell collapseBelow="sm"><Text role="meta" title={row.repo?.root ?? row.cwd}>{folderName(row.repo?.root ?? row.cwd)}</Text></TableCell>
            <TableCell align="end"><Text role="meta" title={scanTime(row.updatedAt)}>{new Date(row.updatedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</Text></TableCell>
            <TableCell align="end"><span onClick={event => event.stopPropagation()}>
              <DropdownMenu icons="none">
                <DropdownMenuTrigger render={<BoardMenuButton aria-label={`${title} actions`} />} />
                <DropdownMenuContent align="end">
                  {!row.hidden && <DropdownMenuItem title="The runtime’s own files stay as they are." onClick={() => {
                    void store.removeSession(row.id, row.runtime).then(() => setRetry(was => was + 1))
                  }} label={"Hide from HarnessDesk"} />}
                  <DropdownMenuItem variant="destructive" disabled={!deletable} title={deleteReason} closeOnClick={deletable} onClick={() => { if (deletable) setDeleting(row) }} label={"Delete everywhere…"} />
                </DropdownMenuContent>
              </DropdownMenu>
            </span></TableCell>
          </TableRow>
        })}</TableBody>
    </Table>}
    {loading && (first || loading === 'more') && <Note>Reading history…</Note>}
    {destinationActive && deleting && <DeleteSession summary={deleting} onClose={() => { setDeleting(null); setRetry(was => was + 1) }} />}
  </>
}

export const AgentHistory = ({ info, onBrowse }: { info: RuntimeInfo; onBrowse: (id: string) => void }) => {
  const destinationActive = useDestinationActive()

  const store = useStore()
  const snapshot = useSnapshot()
  const state = snapshot.historyImports[info.id]
  const [busy, setBusy] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  useEffect(() => {
    if (!destinationActive) return

    if (!info.capabilities.listHistory) return
    let live = true
    void store.loadHistoryImport(info.id).catch(error => { if (live) setProblem(reason(error)) })
    return () => { live = false }
  }, [destinationActive, store, info.id, info.capabilities.listHistory])
  useEffect(() => { if (!destinationActive) { setRemoving(false) } }, [destinationActive])
  const activeRead=useRef(destinationActive)
  activeRead.current=destinationActive
  const lifetime=useRef(0),wasActive=useRef(destinationActive)
  if(wasActive.current!==destinationActive){wasActive.current=destinationActive;lifetime.current++}
  useEffect(()=>()=>{activeRead.current=false;lifetime.current++},[])
  if (!info.capabilities.listHistory) return null
  const run = async (method: 'history/import' | 'history/cancel' | 'history/removeImported') => {
    if (busy) return
    const owner=lifetime.current
    setBusy(true); setProblem(null)
    try { await store.transport.request(method, { runtime: info.id }); if(activeRead.current && owner===lifetime.current) await store.loadHistoryImport(info.id); setRemoving(false) }
    catch (error) { setProblem(reason(error)) }
    finally { setBusy(false) }
  }
  const running = state?.state === 'running'
  const complete = state?.state === 'done'
  const failed = state?.state === 'failed'
  const label = running ? 'Importing history' : complete ? 'Imported history' : failed ? 'History import failed' : state?.state === 'cancelled' ? 'History import cancelled' : 'Import history'

  return <>
    <SectionHead level="label" name="History" />
    <Rows><Row title={<span title={state?.error}>{label}</span>} control={<>
      {state && <RowValue numeric>{state.count.toLocaleString()} conversations</RowValue>}
      {complete && <RowValue>{scanTime(state.lastScanAt)}</RowValue>}
      <Button variant="outline" size="sm" disabled={busy || state === undefined} onClick={() => void run(running ? 'history/cancel' : 'history/import')}>
        {running ? 'Cancel' : complete ? 'Rescan' : failed ? 'Retry' : state?.state === 'cancelled' ? 'Retry' : 'Import'}
      </Button>
      {complete && <><Button variant="outline" size="sm" onClick={() => onBrowse(info.id)}>Browse</Button>
        <Button variant="outline" size="sm" disabled={busy} onClick={() => setRemoving(true)}>Remove imported</Button></>}
    </>} /></Rows>
    {problem && <Note tone="bad" action={<Button variant="outline" size="sm" onClick={() => { void store.loadHistoryImport(info.id).then(() => setProblem(null)).catch(error => setProblem(reason(error))) }}>Retry</Button>}>{problem}</Note>}
    {destinationActive && removing && <ConfirmDialog title="Remove imported history?" confirmLabel="Remove imported" tone="destructive" onCancel={() => setRemoving(false)} onConfirm={() => run('history/removeImported')}>
      {info.presentation.name}’s own files stay as they are. Conversations continued here stay in HarnessDesk.
    </ConfirmDialog>}
  </>
}
