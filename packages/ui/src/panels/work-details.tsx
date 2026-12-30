import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { sessionKey, type Session } from '@harnessdesk/protocol'
import { latestTurnHere } from '../lib/session-folders'
import {
  BoardMenuButton, Button, ChangeStats, Checklist, ChecklistItem, Chip, DropdownMenu, DropdownMenuContent,
  DropdownMenuItem, DropdownMenuTrigger, InlineName, ListRow, ListRows, SummaryItem, SummaryList, Text,
  ToolBody, ToolBodySections, ToolFold, ToolFooterSuppressed, ToolProse, ToolSection,
} from '../design'
import { AgentIcon, BranchIcon, CheckIcon, CommitIcon, DiffIcon, FolderIcon, PlanIcon, ShieldIcon, TeamIcon, UsageIcon } from '../components/Icons'
import { countChanges, splitByFile } from '../editor'
import { isAutomaticWorktreeDraft } from '../lib/draft-isolation'
import { draftIdOf } from '../state/snapshot'
import { folderName, isWorktreePath } from '../lib/projects'
import { usePlaceName } from '../lib/session-branches'
import { useSnapshot, useRuntime, useStore } from '../state/context'
import { useSeatAgent } from '../state/seat-agent'
import { ceilingTitle, seatCeilingOf } from '../lib/ceilings'
import { ceilingWords } from '../lib/agents'
import { describeContext, formatTokens, formatTokensWithFloor } from '../lib/context-usage'
import { rollupOf, rollupWords } from '../lib/subagent-flow'
import { sessionPlan, todoState } from '../lib/todos'
import { worktreeBranch } from '../lib/worktree-branch'
import { startWords, useWorktreeStart } from '../lib/worktree-start'
import { sanitizeText } from '../lib/sanitize'
import { AccessFold } from '../components/AccessFold'
import { AgentsView, TrajectoryCard } from '../components/Details'
import { useChildren } from '../components/SubagentFlow'
import { SeatRecordBlock } from '../components/SeatRecordBlock'
import { downloadMarkdown, exportFilename, sessionToMarkdown } from '../lib/export-session'
import { ConversationServers } from '../components/ConversationServers'
import { ContextBar } from '../components/ContextUsage'
import { WorktreeSetup } from '../components/WorktreeSetup'
import { ConversationRunCommand } from '../components/ProjectCommands'
import { BackgroundTasksView } from '../components/BackgroundTasks'
import { ConversationPlugins } from '../components/ConversationPlugins'
import { Slot } from '../slots/registry'
import { useRailLeave } from './top-bar'

/** The worktree chip's hover: the composer's own words for what a worktree is. */
/**
 * A folder's checked-out branch, read from git (`null` when detached), for a folder the desk does not follow live.
 * `undefined` until git answers, or when it cannot (a folder that is gone): the caller keeps what it had.
 */
const useFolderBranch = (folder: string | null, freshness: number): string | null | undefined => {
  const store = useStore()
  const [read, setRead] = useState<{ folder: string; branch: string | null } | null>(null)
  useEffect(() => {
    if (!folder) return
    let current = true
    void store.transport.request('git/refs', { root: folder }).then(
      refs => { if (current) setRead(refs ? { folder, branch: refs.branch ?? null } : null) },
      () => { if (current) setRead(null) },
    )
    return () => { current = false }
  }, [store, folder, freshness])
  return folder && read?.folder === folder ? read.branch : undefined
}

export const WORKTREE_TITLE = 'Runs in a worktree: a checkout of its own, on a branch of its own. The project folder is left as it is.'

/** The same chip on a draft the composer will send into a fresh worktree: nothing exists on disk until then. */
export const NEW_WORKTREE_TITLE = 'Starts in a fresh worktree on its own branch, made when you send; each session gets its own. To work in the folder itself, choose Local in the composer.'

export const ConversationDetails = ({ session, placeAction }: {
  session: Session | null
  placeAction?: ReactNode
}) => {
  const store = useStore(), snapshot = useSnapshot(), runtime = useRuntime(), seated = useSeatAgent(session)
  const leave = useRailLeave()
  const carried = !session && snapshot.draftPlace === null ? snapshot.draftHandoff?.cwd : null
  const pointed = !session && snapshot.draftPlace?.kind === 'existing' ? snapshot.draftPlace.path : carried
  const automaticWorktree = !session && isAutomaticWorktreeDraft(snapshot)
  const armed = !session && snapshot.draftPlace?.kind === 'worktree' ? snapshot.draftPlace : null
  const pointedAway = pointed != null && pointed !== snapshot.workspace?.path
  /* A worktree still to be cut comes off the project's own repository, not
     off whichever checkout is open: naming the open worktree here read as the
     new one inheriting its work (M22). The source is the main
     checkout, and the ref and commit it starts from are said before Send. */
  const start = useWorktreeStart(!session)
  const cwd = session?.cwd ?? pointed ?? (start ? start.source : null) ?? armed?.root ?? snapshot.workspace?.path ?? null
  const checkout = snapshot.worktrees.find(one => one.path === cwd)
  const indexed = session ? snapshot.history.find(one => one.id === session.id && one.runtime === session.runtime) : undefined
  /* The desk follows git live only for the project in front and its worktrees. A conversation in another project
     had only the branch its agent reported when it started, which goes stale the moment that checkout moves: a
     merged Team left tide-notes on main while this card still said card-1-word-count. Ask git for that folder
     instead, again whenever the conversation changes. */
  const followed = cwd === snapshot.workspace?.path || checkout !== undefined
  const live = useFolderBranch(session && cwd && !followed ? cwd : null, indexed?.updatedAt ?? session?.updatedAt ?? 0)
  const branch = (armed ? worktreeBranch(armed.name) : null)
    ?? (automaticWorktree ? 'harnessdesk/…' : null)
    ?? (pointedAway && snapshot.draftPlace?.kind === 'existing' ? snapshot.draftPlace.branch : null)
    ?? (cwd === snapshot.workspace?.path ? snapshot.workspace?.git?.branch ?? null : null)
    ?? checkout?.branch ?? (live !== undefined ? live : session?.git?.branch ?? null)
  /* A conversation running in a worktree says so beside its folder's name:
     the name alone (readme-beta) read the same as the project folder it was
     cut from, and nothing else in the window said the work was in a separate
     checkout (blind test round 20, G3). Git's answer first — the history's
     repository facts, then the worktree list — and the path only without it. */
  const placeName = usePlaceName()
  const place = cwd ? placeName({ path: cwd, branch }) : null
  const inWorktree = Boolean(session && cwd && (indexed?.repo ? indexed.repo.worktree : checkout ? !checkout.isMain : isWorktreePath(cwd)))
  const reportedRuntime = snapshot.runtimes.find(one => one.id === session?.runtime)
  const agentName = seated?.name ?? (session ? reportedRuntime?.presentation.name ?? 'Not reported' : runtime.presentation.name)
  const shown = session ? seatCeilingOf(session.settings, [...snapshot.flowRuns.values()].flat(), String(session.runtime), String(session.id)) : null
  const ceilingDetail = shown ? sanitizeText(ceilingTitle(shown.ceiling, shown.note)) : undefined
  const context = describeContext(session?.usage, agentName)
  const todos = sessionPlan(session) ?? []
  const completed = todos.filter(todo => todo.done).length
  const current = todos.find(todo => todo.active) ?? todos.find(todo => !todo.done)
  const agents = useChildren(session)
  // Match Changes itself: an earlier patch never becomes the latest turn's, and
  // the absence of a turn patch says nothing about whether the checkout is clean.
  const diff = latestTurnHere(snapshot, session)?.diff
  const changes = useMemo(() => {
    if (!diff?.trim()) return null
    const files = splitByFile(diff)
    // A headerless patch has line counts but doesn't identify its files.
    const count = files.length > 0 && files.every(file => file.path) ? new Set(files.map(file => file.path)).size : null
    return { count, ...countChanges(diff) }
  }, [diff])
  const contextValue = context?.total ? `${formatTokensWithFloor(context.total)} tokens` : undefined
  /* The bar carries the reading on the row itself, so what opens under it is only the figures behind the bar. */
  const contextReading = context?.fill ? <ContextBar fill={context.fill} reading={`${context.fill.percent}%`} /> : contextValue
  const contextDetails = context?.fill
    ? <ToolProse>{`${formatTokens(context.fill.used)} of ${formatTokens(context.fill.size)} tokens`}</ToolProse>
    : context ? <ToolProse>{context.title}</ToolProse> : null

  return <ToolBody><ToolBodySections><ToolFooterSuppressed>
    {session && changes && <ToolSection label="Changes" value={changes.count === null ? 'Latest turn' : `Latest turn · ${changes.count} ${changes.count === 1 ? 'file' : 'files'}`}>
      <ListRows surface="panel"><ListRow as="button" interactive density="compact" aria-label="Open latest turn changes"
        lead={branch ? <BranchIcon /> : <DiffIcon />} title={<Text role="prose" ink="primary">{branch ? <InlineName>{sanitizeText(place ?? branch)}</InlineName> : 'View patch'}</Text>}
        trail={<ChangeStats added={changes.added} removed={changes.removed} />} onClick={() => {
          leave()
          store.openDetailsTab('changes')
          window.dispatchEvent(new CustomEvent('harnessdesk:latest-turn-changes', { detail: sessionKey(session.runtime, session.id) }))
        }} /></ListRows>
    </ToolSection>}
    {todos.length > 0 && <ToolSection label="Plan" value={`${completed} of ${todos.length} done`}>
      <ToolFold icon={current ? <PlanIcon /> : <CheckIcon />} label={current ? sanitizeText(current.label) : 'Plan complete'}>
        <Checklist surface="panel">{todos.map((todo, index) => <ChecklistItem key={index} state={todoState(todo)}>{sanitizeText(todo.label)}</ChecklistItem>)}</Checklist>
      </ToolFold>
    </ToolSection>}
    {agents.length > 0 && <ToolSection label="Sub-agents" value={agents.length}>
      <ToolFold icon={<TeamIcon />} label={rollupWords(rollupOf(agents)).join(' · ')}><AgentsView includeSeat={false} /></ToolFold>
    </ToolSection>}
    {context?.fill?.tone === 'bad' && <ToolSection label="Context" value={contextReading}>{contextDetails}</ToolSection>}
    <ToolSection label={session ? 'Workspace' : 'Starts in'} fold>
      <SummaryList surface="panel" keys="icon" aria-label="Workspace facts">
        {/* A draft with no folder says so and offers nothing more here: the
            composer's folder chip and the page's own Choose folder… already
            ask, and a third button for the same dialog read as a different one. */}
        {/* A draft the composer will send into a fresh worktree says so here
            too — the folder it is cut from, and a branch that does not exist
            yet — rather than the project folder and its branch, which is
            where it will *not* run (the composer's chip said New worktree). */}
        <SummaryItem label="Folder" icon={<FolderIcon />} action={cwd ? placeAction : undefined} title={cwd ?? undefined}>
          {cwd ? <InlineName trail={automaticWorktree ? <Chip size="sm" tone="neutral" title={NEW_WORKTREE_TITLE}>new worktree</Chip>
            : inWorktree ? <Chip size="sm" tone="neutral" title={WORKTREE_TITLE}>worktree</Chip> : undefined}>{place === null ? folderName(cwd) : sanitizeText(place)}</InlineName> : 'Not chosen'}
        </SummaryItem>
        {branch && <SummaryItem label="Branch" icon={<BranchIcon />} action={armed || automaticWorktree ? <Chip size="sm" tone="neutral">Planned</Chip> : undefined}
          title={automaticWorktree ? 'Named from the first message when it goes' : undefined}>{automaticWorktree ? 'New branch' : <InlineName>{sanitizeText(branch)}</InlineName>}</SummaryItem>}
        {start && start.from !== null && <SummaryItem label="From" icon={<CommitIcon />} title={start.from ? `The new worktree starts at ${start.from.name}, commit ${start.from.sha}` : undefined}>
          {/* The row's icon alone left "main · bcbef71" unexplained beside a folder and a branch whose names say
              what they are (UX round 12-15), so the word rides with the value. */}
          {start.from ? `From ${sanitizeText(startWords(start.from))}` : 'Reading Git…'}
        </SummaryItem>}
      </SummaryList>
      {(armed || automaticWorktree) && <ToolFold label="Details"><ToolProse>Source folder; the worktree is made when the message goes or you choose Run setup.</ToolProse></ToolFold>}
    </ToolSection>
    {(automaticWorktree || armed || (checkout && !checkout.isMain)) && cwd && <WorktreeSetup root={armed?.root ?? (automaticWorktree ? snapshot.workspace?.path ?? cwd : cwd)} cwd={armed || automaticWorktree ? null : cwd} starting={!session && snapshot.draftsStarting.has(draftIdOf(snapshot))} />}
    <ToolSection label="Conversation" fold action={session && <DropdownMenu icons="none">
      <DropdownMenuTrigger render={<BoardMenuButton aria-label="Conversation actions" />} />
      <DropdownMenuContent align="end"><DropdownMenuItem label="Export as Markdown" onClick={() => {
        downloadMarkdown(exportFilename(session), sessionToMarkdown(session))
        store.notice('info', 'Session exported as Markdown.')
      }} /></DropdownMenuContent>
    </DropdownMenu>}>
      <SummaryList surface="panel" keys="icon" aria-label="Conversation facts">
        <SummaryItem label={seated?.name ? 'Agent' : 'Runtime'} icon={<AgentIcon />}><InlineName>{agentName}</InlineName></SummaryItem>
        {session && !shown && (session.archived || session.settings?.agent) && <SummaryItem label="Ceiling" icon={<ShieldIcon />}>Permission ceiling not reported</SummaryItem>}
      </SummaryList>
      {shown && <ToolFold icon={<ShieldIcon />} title={ceilingDetail} label={`${ceilingWords(shown.ceiling.level)} · ${shown.ceiling.hold === 'held' ? 'Held' : 'Asked, not held'}`}>
        <ToolProse>{ceilingDetail}</ToolProse>
      </ToolFold>}
      {session && <AccessFold session={session} runtime={reportedRuntime} />}
      {context && context.fill?.tone !== 'bad' && <ToolFold icon={<UsageIcon />} label="Context" value={contextReading}>{contextDetails}</ToolFold>}
      <Slot name="session.header" />
    </ToolSection>
    {session && <><SeatRecordBlock besideConversation /><ConversationServers /><ConversationRunCommand session={session} /><BackgroundTasksView card servers={false} /><ConversationPlugins session={session} /><TrajectoryCard hideEmpty embedded /></>}
  </ToolFooterSuppressed></ToolBodySections></ToolBody>
}
