import type { ReactNode } from 'react'
import { allItems, type Session } from '@harnessdesk/protocol'
import { SummaryList, SummaryItem, ToolBody, ToolBodySections, ToolFooterSuppressed, ToolSection, Checklist, ChecklistItem, ToolProse, ToolFold, Chip, BoardMenuButton, DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from '../design'
import { AgentIcon, BranchIcon, FolderIcon, ShieldIcon } from '../components/Icons'
import { canIsolateDraft } from '../lib/draft-isolation'
import { folderName } from '../lib/projects'
import { useSnapshot, useRuntime } from '../state/context'
import { useSeatAgent } from '../state/seat-agent'
import { ceilingTitle, seatCeilingOf } from '../lib/ceilings'
import { ceilingWords } from '../lib/agents'
import { describeContext, formatTokens } from '../lib/context-usage'
import { sessionPlan, todoState } from '../lib/todos'
import { worktreeBranch } from '../lib/worktree-branch'
import { sanitizeText } from '../lib/sanitize'
import { AgentsView, TrajectoryCard } from '../components/Details'
import { SeatRecordBlock } from '../components/SeatRecordBlock'
import { downloadMarkdown, exportFilename, sessionToMarkdown } from '../lib/export-session'
import { useStore } from '../state/context'
import { ConversationServers } from '../components/ConversationServers'
import { WorktreeSetup } from '../components/WorktreeSetup'
import { ConversationRunCommand } from '../components/ProjectCommands'
import { BackgroundTasksView } from '../components/BackgroundTasks'
import { Slot } from '../slots/registry'
export const ConversationDetails = ({ session, placeAction }: { session: Session | null; placeAction?: ReactNode }) => {
  const store = useStore()
  const snapshot = useSnapshot(), runtime = useRuntime(), seated = useSeatAgent(session)
  const pointed = !session && snapshot.draftPlace?.kind === 'existing' ? snapshot.draftPlace.path : null
  const automaticWorktree = !session && snapshot.draftPlace === null && !snapshot.draftHandoff?.cwd && canIsolateDraft(snapshot.workspace)
  const armed = !session && snapshot.draftPlace?.kind === 'worktree' ? snapshot.draftPlace : null
  const pointedAway = pointed !== null && pointed !== snapshot.workspace?.path
  const cwd = session?.cwd ?? pointed ?? armed?.root ?? snapshot.workspace?.path ?? null
  const checkout = snapshot.worktrees.find(one => one.path === cwd)
  const branch = (armed ? worktreeBranch(armed.name) : null)
    ?? (pointedAway && snapshot.draftPlace?.kind === 'existing' ? snapshot.draftPlace.branch : null)
    ?? (cwd === snapshot.workspace?.path ? snapshot.workspace?.git?.branch ?? null : null)
    ?? checkout?.branch ?? session?.git?.branch ?? null
  const agentName = seated?.name ?? snapshot.runtimes.find(one => one.id === session?.runtime)?.presentation.name ?? runtime.presentation.name
  const shown = session ? seatCeilingOf(session.settings, [...snapshot.flowRuns.values()].flat(), String(session.runtime), String(session.id)) : null
  const context = describeContext(session?.usage, agentName), todos = sessionPlan(session) ?? []
  const agents = new Set((session ? allItems(session) : []).flatMap(item => item.type === 'subagent' ? item.members.map(member => member.sessionId) : [])).size
  /* The head carries the one fact no row says — how full the context is — so
     the rows below never repeat it, and nothing stands there before it is known. */
  const fill = context?.fill ? `${context.fill.percent}% full` : context?.total ? `${formatTokens(context.total.totalTokens)} tokens` : undefined
  return <ToolBody><ToolBodySections><ToolFooterSuppressed>
    <ToolSection label={session ? 'Conversation' : 'Starts in'} fold value={fill} action={session ? <DropdownMenu icons="none"><DropdownMenuTrigger render={<BoardMenuButton aria-label="Conversation actions" />} /><DropdownMenuContent align="end"><DropdownMenuItem label="Export as Markdown" onClick={() => { downloadMarkdown(exportFilename(session), sessionToMarkdown(session)); store.notice('info', 'Session exported as Markdown.') }} /></DropdownMenuContent></DropdownMenu> : undefined}>
      <SummaryList surface="panel" keys="icon" aria-label="Conversation facts">
        <SummaryItem label={seated?.name ? 'Agent' : 'Runtime'} icon={<AgentIcon />}>{agentName}</SummaryItem>
        {shown && <SummaryItem label="Ceiling" icon={<ShieldIcon />}>
          <span title={ceilingTitle(shown.ceiling, shown.note)}>{`${ceilingWords(shown.ceiling.level)} · ${shown.ceiling.hold === 'held' ? 'Held' : 'Asked, not held'}`}</span>
        </SummaryItem>}
        {/* A folder is named by its last part — a path cut in its middle says
            nothing — and the whole path is the row's title. A branch is said
            whole and wraps: its start and its end matter equally. */}
        <SummaryItem label="Folder" icon={<FolderIcon />} action={placeAction} title={cwd ?? undefined}>
          {cwd ? folderName(cwd) : 'Not chosen'}
        </SummaryItem>
        {branch && <SummaryItem label="Branch" icon={<BranchIcon />}>{branch}</SummaryItem>}
      </SummaryList>
      {(shown || context || armed) && <ToolFold label="Details">
        {armed && <ToolProse>Source folder; the worktree is made when the message goes or you choose Run setup.</ToolProse>}
        {shown && <ToolProse>{ceilingTitle(shown.ceiling, shown.note)}</ToolProse>}
        {context && <ToolProse>{context.title}</ToolProse>}
      </ToolFold>}
      <Slot name="session.header" />
    </ToolSection>
    {todos.length > 0 && <ToolSection label="Plan" fold value={`${todos.length} ${todos.length === 1 ? 'step' : 'steps'}`}>
      <Checklist surface="panel">{todos.map((todo, index) => <ChecklistItem key={index} state={todoState(todo)}>{sanitizeText(todo.label)}</ChecklistItem>)}</Checklist>
    </ToolSection>}
    {(automaticWorktree || armed || (checkout && !checkout.isMain)) && cwd && <WorktreeSetup root={armed?.root ?? cwd} cwd={armed || automaticWorktree ? null : cwd} />}
    {session && <SeatRecordBlock besideConversation />}
    {agents > 0 && <ToolSection label="Sub-agents" fold defaultOpen={false} value={agents}><AgentsView includeSeat={false} /></ToolSection>}
    {session && <><ConversationServers /><ConversationRunCommand cwd={session.cwd} /><BackgroundTasksView card /><TrajectoryCard hideEmpty embedded /></>}
  </ToolFooterSuppressed></ToolBodySections></ToolBody>
}
