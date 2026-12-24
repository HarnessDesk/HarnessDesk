import type { ReactNode } from 'react'
import { PluginIcon, ShieldIcon, AgentIcon, TerminalIcon, UserIcon } from '../../components/Icons'
import { formatDuration } from '../../components/TurnTail'
import { wordOf } from '../../lib/agents'
import type { FlowStepRun } from '../../lib/flow-overlay'
import type { FlowStep, StepKind } from '../../lib/flow-model'
import { sanitizeHtml, sanitizeText } from '../../lib/sanitize'
import { ROLE_KIND_WORDS } from '../../lib/shapes'
import { ListRow } from '../ui/list-row'
import { TimelineItem } from '../ui/timeline'
import type { Tint, Tone } from '../ui/tone'
import { Chip, Text } from './Settings'

export const FLOW_STEP_KINDS: Readonly<Record<StepKind, { readonly tint: Tint; readonly Mark: typeof AgentIcon }>> = {
  job: { tint: 'sky', Mark: PluginIcon },
  consent: { tint: 'amber', Mark: ShieldIcon },
  agent: { tint: 'violet', Mark: AgentIcon },
  check: { tint: 'sky', Mark: TerminalIcon },
  person: { tint: 'amber', Mark: UserIcon },
}
/** Read an agent-authored line as safe words, the same way the Flow drawing does. */
export const words = (value: string): string => {
  const box = document.createElement('template')
  box.innerHTML = sanitizeHtml(value)
  return box.content.textContent ?? ''
}
const toneOf = (label: string): Tone => {
  switch (label.toLowerCase()) {
    case 'working': return 'info'
    case 'needs you': case 'waiting for you': case 'request changes': return 'warning'
    case 'published': case 'pass': case 'passed': case 'done': case 'approve': case 'approved': return 'success'
    case 'withdrawn': case 'refused': case 'no': case 'expired': case 'cancelled': case 'interrupted': case 'uncertain': case 'fail': case 'failed': return 'danger'
    default: return 'neutral'
  }
}
/** A recorded step or Seat state, toned once for the Flow list and main Run Timeline: a word, coloured only when the state is data. Unknown outcomes stay neutral, in fact ink. */
export const RunStateChip = ({ state }: { state: string }) => <Chip tone={toneOf(state)} variant="quiet">{sanitizeText(state)}</Chip>

const stateOf = (run: FlowStepRun, step: FlowStep): string => (run.state === 'done' || (run.state === 'stopped' && (step.kind === 'job' || step.kind === 'consent'))) && run.line ? wordOf(words(run.line))
  : ({ future: 'Not reached', done: 'Done', working: 'Working', waiting: 'Waiting for you', blocked: 'Waiting for evidence', stopping: 'Stopping', stopped: 'Stopped' })[run.state]

/** How a finished step ended, in the same word the list says, and whether that word is bad news. */
export const stepEnding = (run: FlowStepRun, step: FlowStep): { readonly word: string; readonly failed: boolean } => {
  const word = stateOf(run, step)
  return { word: sanitizeText(word), failed: toneOf(word) === 'danger' }
}

/** A step in the Flow list or Timeline: kind and unframed Seat marks, a recorded state, and trailing time and run count. The caller owns its earned second line and selection. */
/** "Edited src/checkout/cart.ts" says "Edited cart.ts": on one line the folders would push out the name. */
const fileByName = (line: string): string => line.replace(/^(\w+) \S*\/([^/\s]+)$/, '$1 $2')

export const FlowStepRow = ({ step, run, subtitle, selected, faces, now = Date.now(), onSelect, tabIndex, timeline = false, seatNames, repeated = false, roundGroup, rowId, rowKind, activity = false, round }: {
  /** One line of recent activity: who, what it did, then the round and its time. */
  activity?: boolean
  /** An activity row's round, said beside its time. */
  round?: string
  rowId?: string
  rowKind?: string
  roundGroup?: number
  timeline?: boolean
  repeated?: boolean
  seatNames?: ReadonlyMap<string, { name: string }>
  step: FlowStep
  run?: FlowStepRun
  subtitle?: ReactNode
  selected?: boolean
  faces?: ReadonlyMap<string, ReactNode>
  faceTints?: ReadonlyMap<string, Tint>
  tabIndex?: number
  now?: number
  onSelect?: (step: string) => void
}) => {
  const { tint, Mark } = FLOW_STEP_KINDS[step.kind]
  const seats = step.kind === 'agent' ? run?.seats : undefined
  const elapsed = run?.since != null && (run.state === 'working' || run.state === 'waiting') ? Math.max(0, now - run.since) : 0
  const duration = run?.durationMs == null ? null : formatDuration(run.durationMs + elapsed)
  if (activity) {
    const word = run ? stateOf(run, step) : null
    // "Done" and "Working" repeat what the line after them says; any other word is the news.
    const says = word !== null && !(subtitle && (word === 'Done' || word === 'Working')) ? word : null
    const tone = says ? toneOf(says) : 'neutral'
    const time = [round, duration].filter(Boolean).join(' · ')
    return <ListRow data-row={rowId} data-kind={rowKind} data-step-row={step.id} data-flow-state={run?.state} data-presentation="activity"
      as={onSelect ? 'button' : 'div'} interactive={Boolean(onSelect)} selected={selected} density="compact"
      onClick={onSelect ? () => onSelect(step.id) : undefined}
      /* The row's words stand on the page's edge, so its ground reaches past them. */
      className="relative isolate px-0 not-first:border-t-(length:--hd-border-width) not-first:border-(--hd-border) hover:bg-transparent before:absolute before:-inset-x-(--hd-space-2) before:inset-y-0 before:-z-1 before:rounded-(--hd-radius-sm) hover:before:bg-(--hd-hover) aria-[current=true]:bg-transparent aria-[current=true]:before:bg-(--hd-selected)"
      lead={<span data-slot="flow-activity-mark" className="inline-flex size-4 shrink-0 items-center justify-center text-(--hd-muted-foreground)">
        {seats?.[0] ? faces?.get(seats[0]) ?? <Mark size={16} /> : <Mark size={16} />}
      </span>}
      title={sanitizeText(step.name)} subtitleLayout="inline"
      subtitle={says || subtitle ? <span title={typeof subtitle === 'string' ? subtitle : undefined}>
        {says && <Text role="meta" tone={tone}>{says}</Text>}{says && subtitle && ' · '}{typeof subtitle === 'string' ? fileByName(subtitle) : subtitle}
      </span> : undefined}
      trail={time ? <Text role="meta" numeric title={duration === null ? undefined : run?.state === 'working' || run?.state === 'waiting' ? 'Elapsed so far' : 'Elapsed'}>{time}</Text> : undefined} />
  }
  if (timeline) {
    const state = !run || run.state === 'future' ? 'pending' : run.state === 'done' ? toneOf(stateOf(run, step)) === 'danger' ? 'danger' : toneOf(stateOf(run, step)) === 'warning' ? 'warning' : 'done' : run.state === 'working' ? 'active' : run.state === 'waiting' || run.state === 'blocked' ? 'warning' : 'pending'
    const meta = [run?.state === 'future' ? null : subtitle, run?.seats.map(id => seatNames?.get(id)?.name ?? wordOf(id)).join(', '),
      run?.state !== 'future' ? <span data-slot="run-time">{duration ?? 'Time not recorded'}{duration && (run?.state === 'working' || run?.state === 'waiting') ? ' so far' : ''}{repeated && duration ? ' each' : ''}</span> : null,
      run?.state !== 'future' ? run?.runs == null ? 'Run count unavailable' : `${run.runs} ${run.runs === 1 ? 'run' : 'runs'}` : null].filter(Boolean)
    return <TimelineItem flat state={state} data-row={rowId} data-kind={rowKind} data-round-group={roundGroup} data-step-row={step.id} data-flow-state={run?.state} data-selected={selected || undefined}
      title={<span className="flex min-w-0 items-center gap-2"><span className="min-w-0 truncate" title={step.about}>{sanitizeText(step.name)}</span><Chip size="sm" tint={tint} variant={selected ? 'outline' : 'default'} emphasis={selected}>{ROLE_KIND_WORDS[step.kind]}</Chip></span>}
      detail={<Text role="meta">{meta.map((part, index) => <span key={index}>{index > 0 && ' · '}{part}</span>)}</Text>}
      actions={run && <RunStateChip state={stateOf(run, step)} />} selected={selected} onSelect={onSelect ? () => onSelect(step.id) : undefined} />
  }
  return <ListRow data-step-row={step.id} data-state={run?.state} data-selected={selected || undefined}
    tabIndex={tabIndex}
    as={onSelect ? 'button' : 'div'} interactive={Boolean(onSelect)} selected={selected}
    onClick={onSelect ? () => onSelect(step.id) : undefined}
    lead={<span data-slot="flow-row-mark" className="inline-flex h-8 min-w-8 shrink-0 items-center justify-center gap-1 text-(--hd-muted-foreground) [&_svg]:size-5 [&_svg]:shrink-0"
      role={seats?.length ? 'img' : undefined} aria-label={seats?.length ? `${seats.length} ${seats.length === 1 ? 'seat' : 'seats'}` : undefined} aria-hidden={seats?.length ? undefined : true}>
      {seats?.length ? seats.map(id => <span key={id} className="inline-flex size-5 shrink-0 items-center justify-center">{faces?.get(id) ?? <AgentIcon size={20} />}</span>) : <Mark size={20} />}
    </span>}
    title={<span className="flex min-w-0 flex-wrap items-center gap-2"><span className="min-w-0 truncate" title={step.about ?? sanitizeText(step.name)}>{sanitizeText(step.name)}</span><Chip size="sm" tint={tint} variant={selected ? 'outline' : 'default'} emphasis={selected}>{ROLE_KIND_WORDS[step.kind]}</Chip></span>}
    subtitle={subtitle} wrapSubtitle
    trail={run ? <span className="flex flex-col items-end gap-1">
      <RunStateChip state={stateOf(run, step)} />
      {run.state !== 'future' && <Text role="meta" numeric>
        <span title={duration === null ? 'Time not recorded' : undefined}>{duration ?? '—'}</span>{' · '}
        <span title={run.runs === null ? 'Run count unavailable' : undefined}>{run.runs === null ? '—' : `${run.runs} ${run.runs === 1 ? 'run' : 'runs'}`}</span>
      </Text>}
    </span> : undefined} />
}
