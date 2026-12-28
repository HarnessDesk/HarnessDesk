import { useDestinationActive } from '../panels/destination-page'

import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import { splitSessionKey, type SessionKey, type StorageCandidate, type StorageCleanupPreview, type StorageCleanupResult, type StorageConversation, type StorageKeptWorktree, type StorageUsage } from '@harnessdesk/protocol'
import { Alert, AlertContent, AlertTitle, Button, Chip, ConfirmDialog, Dialog, MiddleTruncate, NativeSelect, Note, NoteList, PageExplanation, Row, Rows, RowValue, SectionHead, Switch, FormStack } from '../design'
import { useSnapshot, useStore } from '../state/context'
import { panes } from '../state/layout'
import { mountedViews } from '../state/workbench'
import { sessionLabel } from '../lib/sessions'
import { storageSize as bytes } from '../lib/storage-size'
import { DiscardWorktree } from './DiscardWorktree'
import { LostCommits } from './WorktreeAlerts'

const countOf = (count: number): string => `${count} ${count === 1 ? 'worktree' : 'worktrees'}`
const inventoryTitle = (row: StorageKeptWorktree): string => row.reason ?? (row.changes
  ? `${row.changes.modified} modified, ${row.changes.untracked} untracked, ${row.changes.ignoredCount} ignored entries` : 'Review the worktree before discarding it.')

export const StorageSection = () => {
  const destinationActive = useDestinationActive()

  const store = useStore(), snapshot = useSnapshot()
  const usageRevision = useRef(0)
  const [usage, setUsage] = useState<StorageUsage | null>(null)
  /** Null until it was read. */
  const [kept, setKept] = useState<readonly StorageKeptWorktree[] | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [age, setAge] = useState<30 | 60 | 90>(30)
  const [preview, setPreview] = useState<StorageCleanupPreview | null>(null)
  const [reviewing, setReviewing] = useState(false)
  const [includeDirty, setIncludeDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<StorageCleanupResult | null>(null)
  const [clearing, setClearing] = useState(false)
  const [discarding, setDiscarding] = useState<StorageKeptWorktree | null>(null)
  const activeRead=useRef(destinationActive)
  activeRead.current=destinationActive
  const lifetime=useRef(0),wasActive=useRef(destinationActive)
  if(wasActive.current!==destinationActive){wasActive.current=destinationActive;lifetime.current++}
  const activation=lifetime.current
  useEffect(()=>{activeRead.current=destinationActive;return()=>{activeRead.current=false;lifetime.current++}},[])
  const read = useCallback(async (owner=lifetime.current) => {
    if (!activeRead.current || owner!==lifetime.current) return
    const revision = usageRevision.current
    const live = (): boolean => activeRead.current && owner===lifetime.current
    await Promise.all([
      store.transport.request('storage/usage', {}).then(usage => { if (live() && revision === usageRevision.current) setUsage(usage) }),
      store.transport.request('storage/kept', {}).then(kept => { if (live()) setKept(kept) }),
    ])
  }, [store])
  useEffect(() => {
    if (!destinationActive) return

    let live = true, observed = false
    const off = store.subscribeStorageUsage(usage => { observed = true; usageRevision.current++; if (live) setUsage(usage) })
    const failed = (error: unknown): void => { if (live) setProblem(String(error)) }
    // The figures are there at once. The kept worktrees are looked into one by one, and nothing waits for that.
    void store.transport.request('storage/usage', {}).then(usage => { if (live && !observed) setUsage(usage) }).catch(failed)
    void store.transport.request('storage/kept', {}).then(kept => { if (live) setKept(kept) }).catch(failed)
    return () => { live = false; off() }
  }, [destinationActive, store, snapshot.status])

  // Re-read the current layout at confirmation, since a conversation can open while reviewing.
  const exclude = (): StorageConversation[] => {
    const current = store.getSnapshot()
    const views = [...panes(current.layout.root).map(pane => pane.view), ...mountedViews(current.workbench).map(entry => entry.mounted.view)]
    const keys = new Set([...views.flatMap(view => view.kind === 'conversation' ? view.session ? [view.session] : []
      : view.kind === 'room' ? [...view.watching ?? [], ...view.sideBySide?.tiles ?? [], ...view.sideBySide?.pinned ?? []] : []), ...current.listPrefs.pinnedSessions])
    return [...keys].map(key => { const { runtime, id } = splitSessionKey(key as SessionKey); return { runtime, sessionId: id } })
  }
  const review = async () => {
    setBusy(true); setProblem(null); setResult(null); setPreview(null); setIncludeDirty(false); setReviewing(true)
    try { setPreview(await store.transport.request('storage/cleanupPreview', { olderThanDays: age, exclude: exclude() })) }
    catch (error) { setProblem(String(error)) }
    finally { setBusy(false) }
  }
  const cleanup = async () => {
    if (!preview || busy) return
    setBusy(true); setProblem(null)
    try {
      const result = await store.transport.request('storage/cleanup', { olderThanDays: age, exclude: exclude(), includeDirty, inventoryToken: preview.inventoryToken })
      setResult(result); setPreview(null)
      store.notice('info', `Removed ${countOf(result.removed)} · freed ${bytes(result.freedBytes)}${result.refused.length ? ` · ${result.refused.length} refused` : ''}`)
      await read(activation)
      if (!result.refused.length) setReviewing(false)
    } catch (error) { setProblem(String(error)); setPreview(null) }
    finally { setBusy(false) }
  }
  const clear = async () => {
    setBusy(true)
    try { const result = await store.transport.request('history/clearCached', {}); setClearing(false); store.notice('info', `Cleared ${result.count} cached previews`); await read(activation) }
    catch (error) { setProblem(String(error)) }
    finally { setBusy(false) }
  }
  const readingValue = (reading: { bytes: number; count?: number; error?: string } | undefined) => {
    const count = reading?.count
    const countLabel = count === undefined ? '' : `${count.toLocaleString()} ${count === 1 ? 'file' : 'files'} · `
    return <span title={reading?.error}>{!reading ? 'Reading…' : reading.error ? 'Unavailable' : `${countLabel}${bytes(reading.bytes)}`}</span>
  }
  const worktreesValue = () => {
    const trees = usage?.worktrees
    if (!trees || trees.error) return readingValue(trees)
    const size = !trees.unmeasured ? bytes(trees.bytes) : trees.unmeasured < trees.count ? `at least ${bytes(trees.bytes)}` : trees.computing ? 'Measuring…' : 'Unavailable'
    return <span title={trees.unmeasured ? `Not measured yet: ${countOf(trees.unmeasured)}` : undefined}>{countOf(trees.count)} · {size}</span>
  }
  const clearReason = !usage ? 'Measuring cached previews…' : busy ? 'A storage action is in progress.'
    : undefined
  const candidates = preview?.candidates ?? [], clean = candidates.filter(row => row.clean), dirty = candidates.filter(row => !row.clean)
  const selected = candidates.filter(row => row.clean || includeDirty)
  const candidate = (row: StorageCandidate, inventory = false) => <Fragment key={row.path}>
    <Row title={<span title={row.path}>{sessionLabel(row.title, null)}</span>} control={<>
      <RowValue>{snapshot.runtimes.find(info => info.id === row.runtime)?.presentation.name ?? 'Unavailable runtime'}</RowValue>
      <RowValue>{bytes(row.bytes)}</RowValue>
    </>} />
    {inventory && row.changes.modified + row.changes.untracked + row.changes.ignoredCount > 0 && <Alert tone="warning"><AlertContent><AlertTitle>
      {row.changes.modified} modified · {row.changes.untracked} untracked · {row.changes.ignoredCount} ignored
      </AlertTitle><NoteList>
        {row.changes.files.map(file => <li key={file}>{file}</li>)}
        {row.changes.ignored.map(file => <li key={file}><span>{file}</span> <Chip size="sm" tone="warning">Ignored</Chip></li>)}
        {row.changes.ignoredCount > row.changes.ignored.length && <li>and {row.changes.ignoredCount - row.changes.ignored.length} more ignored entries</li>}
      </NoteList></AlertContent></Alert>}
    {inventory && <LostCommits changes={row.changes} />}
  </Fragment>
  useEffect(() => { if (!destinationActive) { setReviewing(false); setClearing(false); setDiscarding(null) } }, [destinationActive])

  return <>
    <PageExplanation>See what takes up space and clean up cached previews or inactive worktrees.</PageExplanation>
    {problem && !reviewing && <Note tone="bad">{problem}</Note>}
    <Rows>
      <Row title="Conversation database" reading={readingValue(usage?.database)} />
      <Row title="Cached previews" reading={readingValue(usage?.cachedPreviews)} control={usage && usage.cachedPreviews.count > 0 ? (
        <span title={clearReason}>
          <Button variant="secondary" size="sm" disabled={clearReason !== undefined} aria-description={clearReason}
            onClick={() => setClearing(true)}>Clear</Button>
        </span>
      ) : undefined} />
      <Row title="Worktrees" titleChip={usage?.worktrees.kept ? <Chip size="sm" tone="warning">{usage.worktrees.kept} kept</Chip> : undefined} reading={worktreesValue()}
        control={usage && kept && usage.worktrees.kept > kept.length ? <Button variant="outline" size="sm"
          onClick={() => store.openDestination({ kind: 'settings', route: { kind: 'section', section: 'archive', focus: 'kept-worktrees' } })}>Show in Archive</Button> : undefined} />
    </Rows>
    {!!kept?.length && <>
      <SectionHead level="label" name="Kept worktrees" />
      <Rows>{kept.map(row => <Row key={row.path} title={<span title={inventoryTitle(row)}>{sessionLabel(row.title, null)}</span>} titleChip={row.aside ? <Chip size="sm" tone="warning" title={row.reason}>Could not be put back</Chip> : undefined} control={<>
        <RowValue><span title={row.aside ?? row.path}><MiddleTruncate>{row.aside ?? row.path}</MiddleTruncate></span></RowValue>
        {row.aside ? <Button variant="outline" size="sm" onClick={() => void store.revealWorktree(row.runtime, row.sessionId)}>Open folder</Button>
          : <Button variant="outline" size="sm" title={row.reason ?? 'Review the inventory before discarding this worktree'} onClick={() => setDiscarding(row)}>Discard worktree…</Button>}
      </>} />)}</Rows>
    </>}
    {usage && (usage.snapshots.count > 0 || usage.snapshots.error) && <>
      <SectionHead level="label" name="Daily database copies" action={<RowValue>{readingValue(usage.snapshots)}</RowValue>} />
      {usage.snapshots.files.length > 0 && <Rows>{usage.snapshots.files.map(file => <Row key={file.name} title={file.name} control={<RowValue numeric>{bytes(file.bytes)}</RowValue>} />)}</Rows>}
    </>}
    <SectionHead level="label" name="Clean up inactive conversations" />
    <Rows><Row title="Inactive for" control={<>
      <NativeSelect aria-label="Inactive for" value={age} disabled={busy || reviewing} onChange={event => setAge(Number(event.target.value) as 30 | 60 | 90)}>
        {[30, 60, 90].map(days => <option key={days} value={days}>{days} days</option>)}
      </NativeSelect>
      <Button variant="outline" size="sm" disabled={busy} onClick={() => void review()}>Review…</Button>
    </>} /></Rows>
    {destinationActive && reviewing && <Dialog title="Clean up inactive conversations" size="lg" onClose={() => { if (!busy) { setReviewing(false); setProblem(null) } }}
      description={includeDirty ? `Unsaved and ignored content ${dirty.some(row => row.changes.commits?.length) ? 'and commits that are on no branch go' : 'goes'} with the folders. Conversations and branches stay. There is no undo.` : 'Conversations and branches stay. Reopening a conversation recreates its worktree.'}
      footer={<>
        {result || !preview ? <Button variant="default" disabled={busy} onClick={() => void review()}>Review again</Button> : <Button variant={includeDirty ? 'danger' : 'default'} disabled={busy || !selected.length} onClick={() => void cleanup()}>{busy ? 'Removing…' : `Remove ${countOf(selected.length)}`}</Button>}
        <Button variant="secondary" disabled={busy} onClick={() => { setReviewing(false); setProblem(null) }}>Close</Button>
      </>}>
      {problem && <Note tone="bad">{problem}</Note>}
      {busy && !preview && !result && <RowValue>Reviewing worktrees…</RowValue>}
      {preview && <>
        <SectionHead level="label" name="Clean worktrees" action={<RowValue>{bytes(preview.cleanBytes)}</RowValue>} />
        <Rows>{clean.map(row => candidate(row))}{!clean.length && <Row title="No clean worktrees to remove" />}</Rows>
        {!!dirty.length && <>
          <SectionHead level="label" name="Worktrees with content of their own" />
          <Rows>
            <Row title="Also discard what only they have" control={<Switch aria-label="Also discard what only they have" checked={includeDirty} disabled={busy} onCheckedChange={setIncludeDirty} />} />
            {dirty.map(row => candidate(row, includeDirty))}
          </Rows>
        </>}
        <Row title="Space freed" control={<RowValue>{bytes(selected.reduce((sum, row) => sum + row.bytes, 0))}</RowValue>} />
      </>}
      {result && <><SectionHead level="label" name="Worktrees kept" /><FormStack>{result.refused.map(row => <Note key={row.path} tone="bad"><span title={row.path}><MiddleTruncate>{row.path}</MiddleTruncate></span>: {row.reason}</Note>)}</FormStack></>}
    </Dialog>}
    {destinationActive && clearing && <ConfirmDialog title="Clear cached previews?" confirmLabel="Clear cached previews" busy={busy} onCancel={() => { if (!busy) setClearing(false) }} onConfirm={() => void clear()}>
      Previews are read again from the runtime next time. Conversations opened here and full conversation bodies stay.
      {problem && <Note tone="bad">{problem}</Note>}
    </ConfirmDialog>}
    {destinationActive && discarding && <DiscardWorktree summary={{ runtime: discarding.runtime, id: discarding.sessionId, worktree: { path: discarding.path, branch: null, state: 'kept' } }} onClose={() => {
      setDiscarding(null); void read(activation).catch(error => setProblem(String(error)))
    }} />}
  </>
}
