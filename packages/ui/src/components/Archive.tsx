import { useDestinationActive } from '../panels/destination-page'
import { PageExplanation, PageControls } from '../design'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { sessionKey, type RuntimeId, type RuntimeInfo, type SessionId, type SessionSummary, type WorktreeChanges } from '@harnessdesk/protocol'

import { groupByProject, projectNamer, seatProjectsOf } from '../lib/projects'
import { sessionLabel } from '../lib/sessions'
import { useSnapshot, useStore } from '../state/context'
import { DeleteSession } from './DeleteSession'
import { ArchiveIcon, FolderIcon, SearchIcon, UndoIcon } from './Icons'
import { BoardMenuButton, DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, Button, EmptyState, Note, Row, Rows, Search, Section, Chip } from '../design'
import { DiscardWorktree } from './DiscardWorktree'
import { ArchiveWorktreeSection } from './SettingsArchiveWorktree'

/**
 * The archive: everything taken out of the session list, and the two things
 * you can do about it.
 *
 * It is a page in Settings rather than a slot in the sidebar, because of what
 * the sidebar is for. Every row up there is something a person reaches for
 * while working, many times a day — start a conversation, see what is left of
 * the plan, open what the agents can do. The archive is the opposite kind of
 * place: you file something into it from a conversation's own ⋯ menu and then
 * do not think about it again until, weeks later, you want one thing back. A
 * permanent slot for a trip somebody makes twice a month spends the sidebar's
 * most valuable space, and the attention of the rows around it, every day for
 * a journey nobody is making. Settings is already where the app keeps the
 * places you go to on purpose — and ⌘K still reaches this one by name.
 *
 * Grouping is by agent, because the archive is per agent whether or not the
 * agent knows it. Codex keeps its own — a thread archived here is archived in
 * Codex Desktop too — while everyone else's mark is HarnessDesk's, and their
 * own window still lists the conversation. Every agent's heading says which,
 * rather than letting the user find out from the other application. The rail
 * this page used to hang off showed that sentence only once you had scoped to
 * a single agent, so the view most people saw never said it at all.
 *
 * Restore is one click and needs no confirmation; Delete has a dialog and is
 * greyed for agents that cannot do it. Same pairing as the session row.
 */
export const ArchiveSection = () => {
  const destinationActive = useDestinationActive()

  const store = useStore()
  const snapshot = useSnapshot()
  const [sessions, setSessions] = useState<readonly SessionSummary[]>([])
  const [unreachable, setUnreachable] = useState<readonly string[]>([])
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(true)
  const [discarding, setDiscarding] = useState<SessionSummary | null>(null)
  const [deleting, setDeleting] = useState<SessionSummary | null>(null)

  const runtimes = snapshot.runtimes

  /** Read every local page; native archive reconciliation runs in the host. */
  const generation=useRef(0)
  const activeRead=useRef(destinationActive)
  activeRead.current=destinationActive
  const load = useCallback(async () => {
    if (!activeRead.current) return
    const epoch=++generation.current
    setLoading(true)
    try {
      const rows: SessionSummary[] = []
      let cursor: string | undefined
      do {
        const page = await store.transport.request('session/index', {
          runtimes: runtimes.map(runtime => runtime.id), archived: 'only', pageSize: 500,
          ...(cursor ? { cursor } : {}),
        })
        if (!activeRead.current || generation.current!==epoch) return
        rows.push(...page.data)
        cursor = page.nextCursor ?? undefined
      } while (cursor)
      setSessions(rows)
      setUnreachable([])
    } catch {
      if (activeRead.current && generation.current===epoch) setUnreachable(['The archive'])

    } finally {
      if (activeRead.current && generation.current===epoch) setLoading(false)
    }
  }, [runtimes, store])

  useEffect(() => {
    if (!destinationActive) return

    void load()
    return () => { generation.current++ }
  }, [destinationActive, load, snapshot.historyIdentity])

  // Live indexed projects keep the sidebar's home. An archive-only project's
  // full history elects its oldest checkout, regardless of archive page order.
  const projectOf = useMemo(() => {
    const options = { goneFolders: new Set(snapshot.foldersGone.keys()), seatProjects: seatProjectsOf(snapshot.goals) }
    const live = new Set(snapshot.historyIdentity.map(row => sessionKey(row.runtime, row.id)))
    const identityHistory = [...snapshot.historyIdentity]
    // Group with the same aliases and Seat ownership as naming; an unrelated
    // live project must not prevent another project's archive from supplying facts.
    const groups = groupByProject([...snapshot.historyIdentity, ...sessions], snapshot.workspaces, snapshot.workspace,
      { ...options, identityHistory: snapshot.historyIdentity })
    for (const group of groups) {
      if (!group.sessions.some(row => live.has(sessionKey(row.runtime, row.id)))) identityHistory.push(...group.sessions)
    }
    return projectNamer(sessions, snapshot.workspaces, snapshot.workspace, { ...options, identityHistory })
  }, [sessions, snapshot.foldersGone, snapshot.goals, snapshot.historyIdentity, snapshot.workspace, snapshot.workspaces])
  const needle = query.trim().toLowerCase()
  const shown = useMemo(() => {
    if (needle === '') return sessions
    return sessions.filter(
      (summary) =>
        sessionLabel(summary.title, summary.preview).toLowerCase().includes(needle) ||
        (summary.preview ?? '').toLowerCase().includes(needle) ||
        summary.cwd.toLowerCase().includes(needle) ||
        projectOf(summary).toLowerCase().includes(needle),
    )
  }, [needle, projectOf, sessions])

  // One card per agent that has something, in the order the agents are listed
  // everywhere else. An agent with an empty archive is simply absent: a
  // heading over nothing is a question the reader has to answer themselves.
  const groups = useMemo(
    () =>
      runtimes
        .map((runtime) => ({ runtime, rows: shown.filter((row) => row.runtime === runtime.id) }))
        .filter((group) => group.rows.length > 0),
    [runtimes, shown],
  )

  const restore = async (summary: SessionSummary): Promise<void> => {
    if (await store.unarchiveSession(summary.id as SessionId, summary.runtime as RuntimeId) === false) return
    setSessions(current => current.filter(row => row.id !== summary.id || row.runtime !== summary.runtime))
  }
  useEffect(() => { if (!destinationActive) { setDiscarding(null); setDeleting(null) } }, [destinationActive])

  return (
    <>
      <PageExplanation>Conversations taken out of the list. Nothing here has been deleted; restore one and it goes back where it was.</PageExplanation>

      <ArchiveWorktreeSection />

      {unreachable.length > 0 && (
        <Note>
          The archive could not be read. <Button variant="outline" size="sm" onClick={() => void load()}>Try again</Button>
        </Note>
      )}

      {loading && <Note>Reading the archive…</Note>}

      {!loading && sessions.length > 0 && (
        <PageControls search={{label:"Search archived conversations",placeholder:"Search the archive",value:query,change:setQuery}}/>
      )}

      {!loading && unreachable.length === 0 && shown.length === 0 && <Empty query={query.trim()} />}

      {!loading &&
        groups.map(({ runtime, rows }) => (
          <Section key={runtime.id} title={`${runtime.presentation.name} · ${rows.length}`}>
            <Note ink="muted" >{blurbFor(runtime)}</Note>
            <Rows>
              {rows.map((summary) => {
                const deletable = runtime.capabilities.deleteHistory === 'trash'
                return (
                  <Row
                    key={`${summary.runtime}-${summary.id}`}
                    kind="record"
                    mark={<FolderIcon size={16} />}
                    title={sessionLabel(summary.title, summary.preview)}
                    titleChip={summary.worktree?.state === 'kept' ? <KeptChip summary={summary} /> : undefined}
                    desc={<><span title={`Folder: ${summary.cwd}`}>{projectOf(summary)}</span>{` · last active ${new Date(
                      summary.updatedAt,
                    ).toLocaleDateString(undefined, {
                      month: 'short',
                      day: 'numeric',
                      year: 'numeric',
                    })}`}</>}
                    truncateDesc
                    control={
                      <>
                        <Button variant="outline" size="sm" onClick={() => void restore(summary)}>
                          <UndoIcon size={13} />
                          Restore
                        </Button>
                        <DropdownMenu icons="none">
                          <DropdownMenuTrigger render={<BoardMenuButton aria-label={`${sessionLabel(summary.title, summary.preview)} actions`} />} />
                          <DropdownMenuContent align="end">
                            {summary.worktree?.state === 'kept' && <DropdownMenuItem onClick={() => setDiscarding(summary)} label={"Discard worktree…"} />}
                            <DropdownMenuItem variant="destructive" disabled={!deletable} title={deletable ? undefined : runtime.capabilities.deleteHistory === 'erase' ? `${runtime.presentation.name} erases it for good, so delete it there` : `${runtime.presentation.name} keeps no way to delete one.`} closeOnClick={deletable} onClick={() => { if (deletable) setDeleting(summary) }} label={"Delete everywhere…"} />
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </>
                    }
                  />
                )
              })}
            </Rows>
          </Section>
        ))}

      {destinationActive && discarding && <DiscardWorktree summary={discarding} onClose={() => { setDiscarding(null); void load() }} />}
      {destinationActive && deleting && (
        <DeleteSession
          summary={deleting}
          onClose={() => {
            setDeleting(null)
            // The dialog closes on success and on cancel alike, so the row is
            // re-read rather than assumed gone: a cancelled delete must leave
            // the archive exactly as it was.
            void load()
          }}
        />
      )}
    </>
  )
}

/**
 * Nothing to show, and why — two different reasons that must not be given the
 * same words.
 *
 * A search with no hits blames the search. An archive that is empty is the one
 * worth explaining, since someone seeing it has probably never archived
 * anything and the way to is a menu they have not opened. Saying
 * `Nothing matches ""` for that — which is what one shared branch did — blames
 * a search nobody ran.
 */
const Empty = ({ query }: { query: string }) => {
  if (query !== '') {
    return (
      <Rows>
        <EmptyState
          variant="row"
          icon={<SearchIcon size={15} />}
          title={`Nothing here matches “${query}”`}
          description="Search covers the name, the opening message and the folder."
        />
      </Rows>
    )
  }
  return (
    <Rows>
      <EmptyState
        variant="row"
        icon={<ArchiveIcon size={15} />}
        title="Nothing is archived"
        description="Archive one from its ⋯ menu in the sidebar; Restore puts it back."
      />
    </Rows>
  )
}

/**
 * Where this agent's archive actually lives, said plainly.
 *
 * The difference is visible from the other application, so hiding it only
 * means the user meets it there instead: a Codex thread archived here is
 * archived in Codex Desktop, and a Claude Code conversation archived here is
 * still in Claude Code's own list.
 */
const blurbFor = (runtime: RuntimeInfo): string =>
  runtime.capabilities.archiveHistory
    ? `${runtime.presentation.name} keeps this archive itself, so a conversation archived here is archived in its own window too.`
    : `${runtime.presentation.name} has no archive of its own, so HarnessDesk keeps the mark. The conversation is untouched and still listed in ${runtime.presentation.name}’s own window.`

const inventoryTitle = (changes: WorktreeChanges): string =>
  `${changes.modified} modified, ${changes.untracked} untracked files; ${changes.ignoredCount} ignored entries`

const KeptChip = ({ summary }: { summary: SessionSummary }) => {
  const destinationActive = useDestinationActive()

  const store = useStore()
  const [title, setTitle] = useState('The worktree stayed. Review it before discarding.')
  useEffect(() => {
    if (!destinationActive) return

    let cancelled = false
    void store.transport.request('worktree/changes', { path: summary.worktree!.path })
      .then(changes => { if (!cancelled) setTitle(inventoryTitle(changes)) }).catch(() => {})
    return () => { cancelled = true }
  }, [destinationActive, store, summary.worktree?.path])
  return <Chip tone="warning" size="sm" title={title}>Worktree kept</Chip>
}
