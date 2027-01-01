import { useDestinationActive } from '../panels/destination-page'
import { PageExplanation, PageControls } from '../design'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { sessionKey, type HostResult, type RuntimeId, type RuntimeInfo, type SessionId, type SessionSummary } from '@harnessdesk/protocol'

import { goalName } from '../lib/goals'

import { groupByProject, projectNamer, seatProjectsOf } from '../lib/projects'
import { sessionLabel, sessionOpening } from '../lib/sessions'
import { useSnapshot, useStore } from '../state/context'
import type { KeptFor } from '../state/kept-worktrees'
import { DeleteSession } from './DeleteSession'
import { FolderIcon, SearchIcon, UndoIcon } from './Icons'
import { BoardMenuButton, DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, Button, EmptyState, Note, Row, Rows, Search, Section, Chip, Text } from '../design'
import { DiscardWorktree } from './DiscardWorktree'
import { ArchiveWorktreeSection } from './SettingsArchiveWorktree'
import { ArchiveKeptWorktrees } from './ArchiveKeptWorktrees'

const NONE: readonly KeptFor[] = []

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
 * own window still lists the conversation, even one that has an archive too. Every agent's heading says which,
 * rather than letting the user find out from the other application. The rail
 * this page used to hang off showed that sentence only once you had scoped to
 * a single agent, so the view most people saw never said it at all.
 *
 * Restore is one click and needs no confirmation; Delete has a dialog and is
 * greyed for agents that cannot do it. Same pairing as the session row.
 */
export const ArchiveSection = ({ focus = null }: { readonly focus?: string | null }) => {
  const destinationActive = useDestinationActive()

  const store = useStore()
  const snapshot = useSnapshot()
  const [sessions, setSessions] = useState<readonly SessionSummary[]>([])
  const [unreachable, setUnreachable] = useState(false)
  const [query, setQuery] = useState('')
  /** It was read once. From then on the rows stay until the new ones are there. */
  const [loaded, setLoaded] = useState(false)
  /** Every kept worktree that Storage counts. Null until it was asked. */
  const [counted, setCounted] = useState<HostResult<'storage/kept'> | null>(null)
  const [discarding, setDiscarding] = useState<KeptFor | null>(null)
  const [deleting, setDeleting] = useState<SessionSummary | null>(null)

  const runtimes = snapshot.runtimes

  /** Read every local page; native archive reconciliation runs in the host. */
  const reading = useRef<{ again: boolean } | null>(null)
  const activeRead=useRef(destinationActive)
  activeRead.current=destinationActive
  const asked = useRef(runtimes)
  asked.current = runtimes
  const load = useCallback(async (): Promise<void> => {
    if (!activeRead.current) return
    // The index changes every second or so while an agent works. A change during a read waits for its end,
    // or a long archive would never be read to the end.
    if (reading.current) { reading.current.again = true; return }
    const mine = { again: false }
    reading.current = mine
    const current = (): boolean => activeRead.current && reading.current === mine
    try {
      const rows: SessionSummary[] = []
      let cursor: string | undefined
      do {
        const page = await store.transport.request('session/index', {
          // Says which Team each member was in: three archived "Implementer" rows are told apart by nothing else.
          runtimes: asked.current.map(runtime => runtime.id), archived: 'only', includeTeamSeats: true, pageSize: 500,
          ...(cursor ? { cursor } : {}),
        })
        if (!current()) return
        rows.push(...page.data)
        cursor = page.nextCursor ?? undefined
      } while (cursor)
      setSessions(rows)
      setUnreachable(false)
      setLoaded(true)
    } catch {
      if (current()) setUnreachable(true)
    } finally {
      if (reading.current === mine) {
        reading.current = null
        if (mine.again) void load()
      }
    }
  }, [store])
  /** After something the person did here: a read from before it would put the old rows back. */
  const reload = useCallback((): void => { reading.current = null; void load() }, [load])

  useEffect(() => destinationActive ? () => { reading.current = null } : undefined, [destinationActive])
  useEffect(() => { if (destinationActive) void load() }, [destinationActive, load, runtimes, snapshot.historyIdentity])

  useEffect(() => {
    if (!destinationActive || !loaded) return
    let live = true
    void store.transport.request('storage/kept', {}).then(rows => { if (live) setCounted(was => JSON.stringify(was) === JSON.stringify(rows) ? was : rows) }, () => { if (live) setUnreachable(true) })
    return () => { live = false }
  }, [destinationActive, loaded, sessions, store])
  /** Those of conversations the archive does not list: deleted since, or of an agent that is not on the desk now. */
  const unlisted = useMemo((): readonly KeptFor[] => {
    const listed = new Set(sessions.map(row => sessionKey(row.runtime, row.id)))
    const rows = (counted ?? []).filter(row => !listed.has(sessionKey(row.runtime, row.sessionId)))
    return rows.length ? rows.map(({ runtime, sessionId, title, path }) => ({ runtime, id: sessionId, title, preview: null, worktree: { path, branch: null, state: 'kept' } })) : NONE
  }, [counted, sessions])
  const keptFor = useMemo(() => [...sessions, ...unlisted], [sessions, unlisted])

  const onDiscarded = useCallback((paths: ReadonlySet<string>) => {
    setSessions(current => current.map(row => row.worktree && paths.has(row.worktree.path)
      ? { ...row, worktree: { ...row.worktree, state: 'removed' } }
      : row))
    setCounted(current => current && current.filter(row => !paths.has(row.path)))
    reload()
  }, [reload])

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
  const teamOf = useCallback((summary: SessionSummary): string | null => {
    const goal = summary.teamId ? snapshot.goals.get(summary.teamId)?.goal : undefined
    return goal ? goalName(goal) : null
  }, [snapshot.goals])
  const needle = query.trim().toLowerCase()
  const shown = useMemo(() => {
    if (needle === '') return sessions
    return sessions.filter(
      (summary) =>
        sessionLabel(summary).toLowerCase().includes(needle) ||
        (summary.preview ?? '').toLowerCase().includes(needle) ||
        summary.cwd.toLowerCase().includes(needle) ||
        projectOf(summary).toLowerCase().includes(needle) ||
        (teamOf(summary) ?? '').toLowerCase().includes(needle),
    )
  }, [needle, projectOf, sessions, teamOf])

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
    reload()
  }
  useEffect(() => { if (!destinationActive) { setDiscarding(null); setDeleting(null) } }, [destinationActive])

  return (
    <>
      <PageExplanation>Nothing here has been deleted. Restore one and it goes back where it was.</PageExplanation>
      <ArchiveWorktreeSection />

      {unreachable && (
        <Note>
          The archive could not be read. <Button variant="outline" size="sm" onClick={() => { setUnreachable(false); reload() }}>Try again</Button>
        </Note>
      )}

      {!loaded && !unreachable && <Note>Reading the archive…</Note>}

      <ArchiveKeptWorktrees sessions={keptFor} active={destinationActive} arrive={focus === 'kept-worktrees'} onReview={setDiscarding} onDiscarded={onDiscarded} />

      {sessions.length > 0 && (
        <PageControls search={{label:"Search archived conversations",placeholder:"Search the archive",value:query,change:setQuery}}/>
      )}

      {loaded && !unreachable && shown.length === 0 && (needle !== '' || counted !== null && !unlisted.length) && <Empty query={query.trim()} />}

      {groups.map(({ runtime, rows }) => (
          <Section key={runtime.id} title={`${runtime.presentation.name} · ${rows.length}`}>
            <Note ink="muted" >{blurbFor(runtime)}</Note>
            <Rows>
              {rows.map((summary) => {
                const deletable = runtime.capabilities.deleteHistory === 'trash'
                const team = teamOf(summary)
                return (
                  <Row
                    key={`${summary.runtime}-${summary.id}`}
                    kind="record"
                    mark={<FolderIcon size={16} />}
                    title={<span title={sessionOpening(summary) ?? undefined}>{sessionLabel(summary)}{team !== null && <Text ink="muted" title={team}>{` · ${team}`}</Text>}</span>}
                    titleChip={summary.worktree?.state === 'kept' ? <Chip size="sm" tone="warning">Worktree kept</Chip> : undefined}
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
                          <DropdownMenuTrigger render={<BoardMenuButton aria-label={`${sessionLabel(summary)} actions`} />} />
                          <DropdownMenuContent align="end">
                            {summary.worktree?.state === 'kept' && <DropdownMenuItem onClick={() => setDiscarding(summary)} label={"Discard worktree…"} />}
                            <DropdownMenuItem variant="destructive" disabled={!deletable} title={deletable ? undefined : runtime.capabilities.deleteHistory === 'erase' ? `${runtime.presentation.name} erases it for good, so delete it there` : `${runtime.presentation.name} doesn’t support deletion.`} closeOnClick={deletable} onClick={() => { if (deletable) setDeleting(summary) }} label={"Delete everywhere…"} />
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

      {destinationActive && discarding && <DiscardWorktree summary={discarding} onClose={() => { setDiscarding(null); reload() }} />}
      {destinationActive && deleting && (
        <DeleteSession
          summary={deleting}
          onClose={() => {
            setDeleting(null)
            // The dialog closes on success and on cancel alike, so the row is
            // re-read rather than assumed gone: a cancelled delete must leave
            // the archive exactly as it was.
            reload()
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
          description="Search covers the name, the Team, the opening message and the folder."
        />
      </Rows>
    )
  }
  return (
    <Rows>
      <EmptyState
        variant="row"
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
    : `HarnessDesk keeps this archive. The conversation is untouched and still listed in ${runtime.presentation.name}’s own window.`
