import { useEffect, useState, useSyncExternalStore, type MouseEvent } from 'react'
import { LEAD_WORK_GROUPS, LEAD_WORK_GROUP_LABELS, leadTeamKey, leadWorkWaiting, runtimeId, sessionId, sessionKey, type LeadReminder, type LeadWorkBoard, type LeadWorkCard, type LeadWorkGroup, type LeadWorkOutcome, type LeadWorkWaiting } from '@harnessdesk/protocol'
import { Button, Chip, Dot, ListRow, ListRows, Menu, MenuItem, MenuNote, MenuSeparator, LeadSlot, OutcomeMark, Popover, Spinner, Text, ToolProse, ToolSection } from '../design'
import { leadWorkAllShown, leadWorkShown } from '../lib/lead-proof'
import { formatLeadRunTime } from '../lib/lead-time'
import { useSnapshot, useStore } from '../state/context'
import { useLeadInbox } from './use-inbox-waiting'
import { useRailLeave } from '../panels/top-bar'
import { openExternal } from '../lib/desktop'
import { sanitizeText } from '../lib/sanitize'
import { leadRefusalText } from './lead-refusals'
import { LeadAgentMark } from './LeadRunsOn'
import { BellIcon, CheckIcon, CommentIcon, CrossIcon, MoreIcon, PlanIcon, PullRequestIcon, StopIcon, TeamIcon, TodoDoneIcon, UnknownIcon } from './Icons'

/**
 * The board in its four groups, Needs you first; the phone draws the same groups from the same board. Needs you also
 * holds the Teams and chats the desk says wait on the person that no item stands for, so it counts what the header counts.
 */
export const leadWorkGroups = (board: LeadWorkBoard, waiting: readonly LeadWorkWaiting[] = [], goal?: LeadWorkGoal | null): readonly { readonly goal: LeadWorkGoal | null; readonly group: LeadWorkGroup; readonly label: string; readonly items: readonly LeadWorkCard[]; readonly waiting: readonly LeadWorkWaiting[] }[] =>
  LEAD_WORK_GROUPS.map(group => ({ goal: goal?.group === group ? goal : null, group, label: LEAD_WORK_GROUP_LABELS[group], items: board.items.filter(item => item.group === group), waiting: group === 'needs-you' ? waiting : [] }))
    .filter(entry => entry.goal || entry.items.length + entry.waiting.length > 0)

const PULL_REQUEST = /^([\w.-]+\/[\w.-]+)#(\d+)$/
const chatKey = (id: string) => { const at = id.indexOf(':'); return at > 0 ? { runtime: runtimeId(id.slice(0, at)), session: sessionId(id.slice(at + 1)) } : null }

/** The chat that did an item's work last, or null when none did. */
export const leadWorkChat = (card: LeadWorkCard) => { const chat = card.links.chats.at(-1); return chat ? chatKey(chat) : null }

/** One item's doors: its latest chat, Team and pull request, Stop while its chat works, then the person's Done or Drop. */
const WorkActions = ({ card, onClose }: { readonly card: LeadWorkCard; readonly onClose: (outcome: LeadWorkOutcome) => void }) => {
  const store = useStore()
  const chat = card.links.chats.at(-1), team = card.links.teams.at(-1), pr = card.links.prs.at(-1)?.match(PULL_REQUEST)
  const open = card.closedAt === undefined
  // The same stop the chat's own composer sends; the host then records the chat as stopped, not finished.
  const running = open && card.stage === 'working' && chat ? chatKey(chat) : null
  if (!chat && !team && !pr && !open) return null
  return <Popover label={<MoreIcon />} aria-label={`Actions for ${sanitizeText(card.title)}`} triggerVariant={{ variant: 'muted', size: 'icon-xs' }} icons="all">
    {close => <Menu close={close}>
      {running && <MenuItem icon={<StopIcon size={16} />} label="Stop" title="Stop the chat's current turn" onSelect={() => { void store.interrupt(sessionKey(running.runtime, running.session)) }} />}
      {chat && chatKey(chat) && <MenuItem icon={<CommentIcon size={16} />} label="Open chat" onSelect={() => { const key = chatKey(chat)!; void store.openSession(key.session, { runtime: key.runtime }) }} />}
      {team && <MenuItem icon={<TeamIcon size={16} />} label="Open Team" onSelect={() => store.openTeamRoom(team)} />}
      {pr && <MenuItem icon={<PullRequestIcon size={16} />} label="Open pull request" title={`${pr[1]}#${pr[2]}`} onSelect={() => openExternal(`https://github.com/${pr[1]}/pull/${pr[2]}`)} />}
      {open && (chat || team || pr) && <MenuSeparator />}
      {open && <MenuItem icon={<CheckIcon size={16} />} label="Done" onSelect={() => onClose('done')} />}
      {open && <MenuItem icon={<CrossIcon size={16} />} label="Drop" onSelect={() => onClose('dropped')} />}
      {open && <MenuNote>Closing leaves its chats, Teams and pull requests as they are.</MenuNote>}
    </Menu>}
  </Popover>
}

/**
 * A press on the row's own body: its name or its line. The trail's controls, and a menu they open (portalled, so its
 * clicks still reach the row through React), answer for themselves.
 */
const fromRow = (event: MouseEvent<HTMLElement>): boolean =>
  event.target instanceof Node && event.currentTarget.contains(event.target) && !(event.target instanceof Element && event.target.closest('[data-slot="list-row-trail"]'))

/** How often its attempts were stopped, on hover: "Stopped 2 times, by you each time". Nothing for a single stop. */
const stopsTitle = (card: LeadWorkCard): string | undefined => {
  const stops = card.stops ?? []
  if (stops.length < 2) return card.stoppedBy === 'lead' ? 'The Lead stopped its chat' : undefined
  const mine = stops.filter(stop => stop.by === 'person').length
  return `Stopped ${stops.length} times${mine === stops.length ? ', by you each time' : mine ? `, ${mine} by you` : ''}`
}

/** A reminder's line: when it is due, or what became of it. A fired reminder for the person is Said once the Lead's
 * message was written, Missed when it never was, and not said yet while the Lead is still writing it. */
const reminderLine = (entry: LeadReminder): string => {
  if (entry.state !== 'fired') return `Due ${formatLeadRunTime(new Date(entry.dueAt))}`
  if (entry.delivery === 'said') return `Said ${formatLeadRunTime(new Date(entry.deliveredAt ?? entry.firedAt ?? entry.dueAt))}`
  if (entry.delivery === 'missed') return `Missed ${formatLeadRunTime(new Date(entry.deliveredAt ?? entry.firedAt ?? entry.dueAt))}`
  const fired = `Fired ${formatLeadRunTime(new Date(entry.firedAt ?? entry.dueAt))}`
  return entry.for === 'person' ? `${fired}, not said yet` : fired
}

/** The first of the work cards' headers: where a door to a row that is gone lands, so the person is shown where it was. */
export const LEAD_WORK_LANDING = '[data-slot="lead-work"] [data-slot="tool-section-fold"]'
/** Reminders the person can see: every one still set, and the ones that fired in the last day. A cancelled one is gone. */
export const leadVisibleReminders = (board: LeadWorkBoard | null | undefined): readonly LeadReminder[] =>
  (board?.reminders ?? []).filter(entry => entry.state === 'set' || entry.state === 'fired')

/** A reviewed plan in hand: which group it stands in, and where it is, in a few words. */
export interface LeadWorkGoal { readonly title: string; readonly group: 'needs-you' | 'working'; readonly word: string }

/** Whose work it is, which leads its row: the agent of its latest chat, a Team, or what else it stands on. */
export const LeadWorkFace = ({ card }: { readonly card: LeadWorkCard }) => {
  const chat = leadWorkChat(card)
  return card.links.teams.length ? <TeamIcon /> : chat ? <LeadAgentMark id={String(chat.runtime)} /> : card.links.prs.length ? <PullRequestIcon /> : <PlanIcon />
}
/** Where work stands, at the end of its row: the same marks the rest of the app draws. Stopped and dropped work says so in words. */
export const LeadWorkMark = ({ group, card }: { readonly group: LeadWorkGroup; readonly card?: LeadWorkCard }) => group === 'needs-you' ? <Dot tone="warning" role="img" aria-label="Needs you" />
  : group === 'working' ? card && card.stage !== 'working' ? null : <Spinner size="sm" aria-label="Working" />
  : group === 'done' ? card?.outcome === 'dropped' || card?.stage === 'stopped' ? null : card && leadWorkShown(card) && !leadWorkAllShown(card) ? <OutcomeMark aria-label="Done"><TodoDoneIcon /></OutcomeMark>
    : <OutcomeMark tone="success" aria-label="Done"><TodoDoneIcon /></OutcomeMark>
  : card && leadWorkShown(card) ? <OutcomeMark><UnknownIcon /></OutcomeMark> : null

/** Everything the Lead has in hand, as the rail lists it. `any` is false while there is nothing: then there is no rail. */
export const useLeadHand = (goal?: LeadWorkGoal | null) => {
  const store = useStore(), board = useSyncExternalStore(store.lead.subscribe, () => store.lead.state).work
  const inbox = useLeadInbox(), goals = useSnapshot().goals, reminders = leadVisibleReminders(board)
  // A Team is one Team whichever of its names the board and the inbox hold: its goal id or the room its board is.
  const waiting = board ? leadWorkWaiting(board, inbox, leadTeamKey([...goals.values()].map(view => ({ goal: view.goal.id, room: view.board?.id ?? null })))) : []
  return { board, reminders, waiting, any: !!goal || !!board && board.items.length + reminders.length + waiting.length > 0 }
}

/**
 * The Lead's work, as the host derives it from the desk: every piece of work the person asked for, grouped by who it
 * waits on. Stages are read, never set here; the only change this card makes is the person's own Done or Drop.
 */
export const LeadWork = ({ goal }: { readonly goal?: LeadWorkGoal | null }) => {
  const store = useStore(), state = useSyncExternalStore(store.lead.subscribe, () => store.lead.state)
  const [error, setError] = useState<string | null>(null), leave = useRailLeave()
  useEffect(() => { void store.lead.readWork().catch(() => {}) }, [store, state.revision])
  const { board, reminders, waiting, any } = useLeadHand(goal)
  if (!any) return null
  const groups = leadWorkGroups(board ?? { version: 1, items: [], more: 0 }, waiting, goal)
  // Opening what a row stands for takes the person there, so a floating rail goes with them (#2175).
  const openWaiting = (entry: LeadWorkWaiting) => {
    if (entry.kind === 'team') { store.openGoal(entry.id); leave(); return }
    const key = chatKey(entry.id)
    if (key) { void store.openSession(key.session, { runtime: key.runtime }); leave() }
  }
  // An item opens what it stands for: its Team when it has one, else its latest chat. Nothing to open, nothing to press.
  const itemDoor = (card: LeadWorkCard): (() => void) | undefined => {
    const team = card.links.teams.at(-1), chat = card.links.chats.at(-1), key = chat ? chatKey(chat) : null
    if (team) return () => { store.openTeamRoom(team); leave() }
    if (key) return () => { void store.openSession(key.session, { runtime: key.runtime }); leave() }
    return undefined
  }
  const close = async (card: LeadWorkCard, outcome: LeadWorkOutcome) => {
    setError(null)
    try { await store.lead.closeWork(card.id, outcome) } catch (failure) { setError(leadRefusalText(failure)) }
  }
  const cancel = async (entry: LeadReminder) => {
    setError(null)
    try { await store.lead.cancelReminder(entry.id) } catch (failure) { setError(leadRefusalText(failure)) }
  }
  const clear = async (entry: LeadReminder) => {
    setError(null)
    try { await store.lead.clearReminder(entry.id) } catch (failure) { setError(leadRefusalText(failure)) }
  }
  const workGroup = ({ group, label, items, waiting: others, goal: plan }: (typeof groups)[number]) => <ToolSection key={group} label={label} fold value={items.length + others.length + (plan ? 1 : 0)}>
      <ListRows surface="panel" data-work-group={group}>
      {/* The title has the line to itself, as every other row's has; what the plan waits on, or its step, stands under it. */}
      {plan && <ListRow size="sm" data-work-goal="" lead={<PlanIcon />} title={sanitizeText(plan.title)} wrapTitle subtitle={plan.word === label ? undefined : plan.word} wrapSubtitle trail={<LeadWorkMark group={group} />} />}
      {others.map(entry => { const chat = entry.kind === 'chat' ? chatKey(entry.id) : null; return <ListRow key={`${entry.kind}:${entry.id}`} size="sm" data-work-waiting={entry.id}
        lead={chat ? <LeadAgentMark id={String(chat.runtime)} /> : <TeamIcon />} interactive onClick={event => { if (fromRow(event)) openWaiting(entry) }}
        // Where it lives is on hover: the row says what waits, and its own page says why.
        title={<span title={entry.project ? sanitizeText(entry.project) : undefined}>{sanitizeText(entry.title)}</span>} wrapTitle
        trail={<><LeadWorkMark group={group} /><Button variant="muted" size="icon-xs" aria-label={`Open ${sanitizeText(entry.title)}`} title={entry.kind === 'team' ? 'Open Team' : 'Open chat'}
          onClick={() => openWaiting(entry)}>{entry.kind === 'team' ? <TeamIcon /> : <CommentIcon />}</Button></>} /> })}
      {items.map(card => { const door = itemDoor(card); return <ListRow key={card.id} size="sm" data-work-item={card.id}
        lead={<LeadWorkFace card={card} />} interactive={!!door} onClick={door && (event => { if (fromRow(event)) door() })}
        title={<span title={card.fact ? sanitizeText(card.fact) : undefined}>{sanitizeText(card.title)}</span>} wrapTitle
        // Two facts vary and earn the line: why someone waits, and how much of finished work is shown to be done.
        subtitle={group === 'needs-you' && card.blocker ? sanitizeText(card.blocker) : leadWorkShown(card) ?? undefined} wrapSubtitle
        // A chat the person stopped is not finished: its state is a word on the label's line, not a second line. Who
        // stopped it is the host's record, said in the reader's words, as the digest and the phone say it.
        trail={<>{card.outcome === 'dropped' ? <Chip tone="neutral">Dropped</Chip> : card.stage === 'stopped' && <Chip tone="neutral" title={stopsTitle(card)}>{card.stoppedBy === 'person' ? 'You stopped it' : 'Stopped'}</Chip>}<LeadWorkMark group={group} card={card} /><WorkActions card={card} onClose={outcome => { void close(card, outcome) }} /></>} /> })}</ListRows>
    </ToolSection>
  return <LeadSlot slot="lead-work">
    {groups.filter(entry => entry.group !== 'done').map(workGroup)}
    {reminders.length > 0 && <ToolSection label="Reminders" fold value={reminders.length}>
      <ListRows surface="panel" data-work-group="reminders">{reminders.map(entry => <ListRow key={entry.id} size="sm" data-work-reminder={entry.id} tabIndex={-1}
        lead={<BellIcon />} title={sanitizeText(entry.text)} wrapTitle
        // When it is due, or what became of it, is the fact that varies, so it earns the line. A person's reminder says
        // Said only once the Lead's message was written; one the Lead never wrote says Missed, never Fired as if said.
        subtitle={reminderLine(entry)}
        // The Lead's own check-back is a kind, so it is a word on the label's line: quiet hours and autonomy hold it.
        // A set one is cancelled; one that fired is cleared, which takes it off this card and out of what the Lead is told.
        trail={entry.state === 'set' ? <>{entry.for === 'lead' && <Chip tone="neutral" title="The Lead's own check-back: quiet hours and your autonomy settings hold it">Check-back</Chip>}
          <Button variant="muted" size="icon-xs" aria-label={`Cancel reminder: ${sanitizeText(entry.text)}`} title="Cancel reminder" onClick={() => { void cancel(entry) }}><CrossIcon /></Button></>
          : <Button variant="muted" size="icon-xs" aria-label={`Clear reminder: ${sanitizeText(entry.text)}`} title="Clear reminder" onClick={() => { void clear(entry) }}><CrossIcon /></Button>} />)}</ListRows>
    </ToolSection>}
    {groups.filter(entry => entry.group === 'done').map(workGroup)}
    {board && board.more > 0 && <ToolProse variant="note">{board.more} older closed {board.more === 1 ? 'item' : 'items'} not shown</ToolProse>}
    {error && <ToolProse variant="note">{error}</ToolProse>}
  </LeadSlot>
}
