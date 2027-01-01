import { useEffect, useMemo, type ReactNode } from 'react'

import { carryOnMarker, offlineSpans, turnOfflineMs, typedUserText, type AgentItem, type Session, type Turn } from '@harnessdesk/protocol'

import { ChartKey, ChartKeys, CodeText, inkTint, inkTone, ProgressStack, publicationVerb, Separator, Text, type Tint, type Tone } from '../design'
import { formatSessionCost, formatTokensWithFloor } from '../lib/context-usage'
import { stripMarkdown } from '../lib/conversation-map'
import { formatReset } from '../lib/limits'
import { sanitizeText } from '../lib/sanitize'
import { toolWords } from '../lib/tool-names'
import { useActiveSession } from '../state/context'
import type { ReportFoot } from './Details'
import { GroupLine, PanelEmpty, PanelRow, RowTime } from './Panel'
import styles from './Trajectory.module.css'
import { AgentIcon, AlertIcon, BrainIcon, BulletIcon, CommentIcon, GlobeIcon, ImageIcon, InfoIcon, PencilIcon, PlanIcon, SubagentIcon, TerminalIcon, ToolIcon, UserIcon } from './Icons'

/**
 * The trajectory ledger.
 *
 * A conversation view answers "what did the agent say"; this answers "where did
 * the time go". Both read the same items, so they cannot disagree — the ledger
 * is a projection, not a parallel recording.
 */

/*
 * A hue per kind, and they have to be nine different hues.
 *
 * This map used to reach past the design system into the platform's raw
 * ramps, and two of its pairs were the same colour by accident: `reasoning`
 * and `assistantMessage` were both the brand blue a step apart, and `command`
 * and `plan` were both amber a step apart. On a small dot at the left of a
 * row, one step of a ramp is not a distinction — the legend named four things
 * and drew two. The identity tints exist for exactly this (eight hues spread
 * so no two read alike, each solved for contrast in both themes), so the
 * ledger names them, and the kinds that carry a role or a *judgement* rather
 * than an identity — the person, the agent's answer, an edit, an error — keep
 * the tones that say so. The series mark draws both.
 */
type KindColour = { tint: Tint; tone?: never } | { tone: Tone; tint?: never }

const KIND_COLOUR: Record<string, KindColour> = {
  userMessage: { tone: 'neutral' },
  assistantMessage: { tone: 'brand' },
  reasoning: { tint: 'violet' },
  toolCall: { tint: 'sky' },
  webSearch: { tint: 'teal' },
  command: { tint: 'orange' },
  fileChange: { tone: 'success' },
  plan: { tint: 'amber' },
  error: { tone: 'danger' },
  noConnection: { tone: 'warning' },
}

const NEUTRAL: KindColour = { tone: 'neutral' }

const colourOfKind = (kind: string): KindColour => KIND_COLOUR[kind] ?? NEUTRAL

const KIND_LABEL: Record<string, string> = {
  userMessage: 'You',
  assistantMessage: 'Response',
  reasoning: 'Thinking',
  command: 'Command',
  fileChange: 'Edit',
  toolCall: 'Tool',
  webSearch: 'Web search',
  plan: 'Plan',
  notice: 'Notice',
  compaction: 'Compaction',
  review: 'Review',
  image: 'Image',
  error: 'Error',
  subagent: 'Sub-agent',
  publication: 'Publication',
  carryOn: 'Carry on',
  modelWaiting: 'Model and waiting',
  notMeasured: 'Not measured',
  noConnection: 'No connection',
}

/** Parts of the time that no step stands for: said on the bar itself, with no key beside the steps'. */
const BETWEEN_STEPS: ReadonlySet<string> = new Set(['modelWaiting', 'notMeasured', 'noConnection'])

/*
 * A compact label for names and paths. User, assistant and thought prose keep
 * their sentence layout and use the full text as their tooltip.
 */
const oneLine = (text: string): string => text.slice(0, 400).replace(/\s+/g, ' ').trim()

const reasoningSummary = (item: Extract<AgentItem, { type: 'reasoning' }>): string | undefined =>
  item.summary.find((summary) => summary.trim().length > 0) ??
  item.content
    .join('\n')
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.length > 0)

const labelOf = (item: AgentItem): string => {
  switch (item.type) {
    case 'command':
      return item.command
    case 'toolCall':
      // The ledger is a history too, so it reads as words rather than as the
      // identifier — the sentence needs the contributions, which a pure
      // labelling function does not have, so it says the identifier as words.
      return item.source.kind === 'mcp' ? `${item.source.server} · ${toolWords(item.tool)}` : toolWords(item.tool)
    case 'fileChange':
      return item.changes.length === 1
        ? (item.changes[0]?.path.split('/').pop() ?? 'file')
        : `${item.changes.length} files`
    case 'assistantMessage':
      return stripMarkdown(item.text) || 'Response'
    case 'reasoning':
      return stripMarkdown(reasoningSummary(item) ?? '') || 'Thinking'
    case 'webSearch':
      return item.query
    case 'notice':
      return oneLine(item.text)
    case 'subagent': {
      // What it was asked, or who took it — never the wire's action word.
      const who = item.members.find((member) => member.nickname)?.nickname
      return oneLine(item.prompt ?? '') || (who ? `Handed to ${who}` : 'Handed work to a sub-agent')
    }
    case 'publication': {
      const { reference } = item
      const title = reference.title ? ` · ${oneLine(reference.title)}` : ''
      return `${publicationVerb(reference)} ${reference.kind === 'branch' ? `${reference.repo} ${reference.ref}` : `#${reference.number}`}${title}`
    }
    case 'carryOn':
      // The headline the transcript's marker carries: both sides, by name.
      // Names and labels come from agents and accounts: untrusted text.
      return sanitizeText(carryOnMarker(item, (at) => formatReset(at) ?? '').headline)
    case 'userMessage':
      return stripMarkdown(typedUserText(item.content)) || 'Message'
    default:
      return KIND_LABEL[item.type] ?? 'Step'
  }
}

/**
 * Who produced an entry. A glance down this column tells the story of a turn.
 * Said in sentence case at the meta step; the filter matches it lower-cased.
 */
const ROLE: Record<string, string> = {
  userMessage: 'You',
  assistantMessage: 'Runtime',
  reasoning: 'Thinking',
  command: 'Shell',
  fileChange: 'Edit',
  toolCall: 'Tool',
  webSearch: 'Web',
  plan: 'Plan',
  notice: 'System',
  compaction: 'System',
  review: 'System',
  image: 'Media',
  error: 'Error',
  subagent: 'Sub-agent',
  publication: 'Post',
  carryOn: 'System',
}

const roleOf = (item: AgentItem): string => ROLE[item.type] ?? 'Step'

/*
 * A row says who produced it with a glyph, not a word in a column of its own:
 * a 62px column of "You", "Shell", "Thinking" plus a dot left a 248px card
 * about 125px for the step itself. The word stays the glyph's title and what
 * a screen reader hears, and still finds the row in the filter.
 */
const GLYPH: Record<string, () => ReactNode> = {
  userMessage: () => <UserIcon size={14} />,
  assistantMessage: () => <AgentIcon size={14} />,
  reasoning: () => <BrainIcon size={14} />,
  command: () => <TerminalIcon size={14} />,
  fileChange: () => <PencilIcon size={14} />,
  toolCall: () => <ToolIcon size={14} />,
  webSearch: () => <GlobeIcon size={14} />,
  plan: () => <PlanIcon size={14} />,
  image: () => <ImageIcon size={14} />,
  error: () => <AlertIcon size={14} />,
  subagent: () => <SubagentIcon size={14} />,
  publication: () => <CommentIcon size={14} />,
  notice: () => <InfoIcon size={14} />,
  compaction: () => <InfoIcon size={14} />,
  review: () => <InfoIcon size={14} />,
  carryOn: () => <InfoIcon size={14} />,
}
const glyphOf = (item: AgentItem): ReactNode => (GLYPH[item.type] ?? (() => <BulletIcon size={14} />))()
/* The glyph is drawn in its kind's colour, so a segment of the time bar can still be matched to its rows. */
const glyphInk = (kind: string): string => { const colour = colourOfKind(kind); return colour.tone ? inkTone({ tone: colour.tone }) : inkTint({ tint: colour.tint }) }

/** A turn's state in words, not in the wire's spelling. */
const TURN_STATE: Record<string, string> = { inProgress: 'running', interrupted: 'stopped', failed: 'failed' }

const durationOf = (item: AgentItem): number | null =>
  'durationMs' in item && typeof item.durationMs === 'number' ? item.durationMs : null

type Span = ReturnType<typeof offlineSpans>[number]

/** A step's time less any of it spent with no connection, which is a part of its own. Its row and its key say this. */
const connectedMs = (item: AgentItem, spans: readonly Span[]): number | null => {
  const open = durationOf(item), from = item.startedAt
  if (open === null || from === undefined) return open
  return Math.max(0, open - spans.reduce((sum, span) => sum + Math.max(0, Math.min(from + open, span.to) - Math.max(from, span.from)), 0))
}

const formatMs = (ms: number): string =>
  ms < 1000 ? `${Math.round(ms)}ms` : ms < 60_000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms / 60_000)}m`

const measuredWords: Record<string, string> = {
  assistantMessage: 'responses',
  reasoning: 'thinking',
  command: 'commands',
  fileChange: 'edits',
  toolCall: 'tools',
  webSearch: 'web searches',
  plan: 'planning',
  error: 'errors',
}

const measuredText = (ms: number, segments: readonly { kind: string }[]): string => {
  const kinds = segments.map(({ kind }) => measuredWords[kind] ?? `${KIND_LABEL[kind] ?? 'other'} steps`)
  return kinds.length === 0 ? '0m measured' : `${formatMs(ms)} in ${kinds.join(', ')}`
}

/** Reconcile item time with wall time inside each completed turn. */
const summarise = (turns: readonly Turn[]) => {
  const totals = new Map<string, number>()
  const remainders = new Map<string, number>()
  let measured = 0
  let wallTime = 0
  let wallKnown = false
  let overlap = false
  for (const turn of turns) {
    // Leave running turns out of both totals, so a changing wall clock never
    // gets combined with a frozen item snapshot.
    if (turn.status === 'inProgress') continue
    if (typeof turn.durationMs !== 'number' || turn.durationMs < 0) continue
    const turnWall = turn.durationMs
    wallTime += turnWall
    wallKnown = true
    const turnTotals = new Map<string, number>()
    let turnMeasured = 0
    let hasUntimedStep = false
    // Time without a connection is its own part: neither the model's, nor waiting, nor a step's that was open across it.
    const spans = offlineSpans(turn, 0)
    const offline = Math.min(turnOfflineMs(turn, 0), turnWall)
    const connected = turnWall - offline
    if (offline > 0) remainders.set('noConnection', (remainders.get('noConnection') ?? 0) + offline)
    for (const item of turn.items) {
      if (measuredWords[item.type] && durationOf(item) === null) hasUntimedStep = true
      const duration = connectedMs(item, spans)
      if (duration === null || duration <= 0) continue
      turnTotals.set(item.type, (turnTotals.get(item.type) ?? 0) + duration)
      turnMeasured += duration
    }
    const turnCapped = Math.min(turnMeasured, connected)
    if (turnMeasured > connected) overlap = true
    const scale = turnMeasured > 0 ? turnCapped / turnMeasured : 0
    for (const [kind, ms] of turnTotals) totals.set(kind, (totals.get(kind) ?? 0) + ms * scale)
    measured += turnCapped
    const remainder = Math.max(0, connected - turnCapped)
    if (remainder > 0) {
      const kind = hasUntimedStep ? 'notMeasured' : 'modelWaiting'
      remainders.set(kind, (remainders.get(kind) ?? 0) + remainder)
    }
  }
  const wall = wallKnown ? wallTime : null
  const segments = [...totals.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([kind, ms]) => ({ kind, ms, share: wall !== null && wall > 0 ? ms / wall : 0 }))
    .filter((segment) => segment.ms > 0)
  for (const [kind, ms] of remainders) {
    if (wall !== null && wall > 0 && ms > 0) segments.push({ kind, ms, share: ms / wall })
  }
  const kinds = [...totals.keys()].sort((a, b) => (totals.get(b) ?? 0) - (totals.get(a) ?? 0))
  const headline = wall === null
    ? ''
    : kinds.length === 0
      ? `${formatMs(wall)} · no measured steps`
      : `${formatMs(wall)} · ${measuredText(measured, kinds.map((kind) => ({ kind })))}`
  return {
    measured,
    wall,
    overlap,
    headline,
    /* The headline without the wall time the card's head already says. */
    reading: wall === null ? '' : kinds.length === 0 ? 'no measured steps' : measuredText(measured, kinds.map((kind) => ({ kind }))),
    segments,
  }
}

/**
 * The folded card's value: the elapsed time alone. The card's head gives its
 * value half a narrow row, so a phrase there is cut mid-word; the phrase
 * (`trajectorySummary`) rides on the value's hover and the open card says it in full.
 */
export const trajectoryElapsed = (turns: readonly Turn[]): string => {
  const overview = summarise(turns)
  return overview.wall === null ? '' : formatMs(overview.wall)
}

/** The rail reads the same completed-turn timing as the expanded ledger. */
export const trajectorySummary = (turns: readonly Turn[]): string => {
  const overview = summarise(turns)
  if (overview.wall === null) return ''
  const largest = overview.segments.find(segment => measuredWords[segment.kind])
  return largest ? `${formatMs(overview.wall)} · ${measuredText(largest.ms, [largest])}` : overview.headline
}

/**
 * What the conversation spent, to read beside its time: attempts compared on
 * the clock alone hide the other half of the comparison. Tokens and cost are
 * the runtime's own session totals, the same scope as the elapsed time (every
 * turn). A runtime that reports no price says so in words, never a gap that
 * reads as free. `short` is the cost alone, for the card's narrow head.
 */
export const trajectorySpend = (session: Pick<Session, 'usage' | 'turns'> | null | undefined): { readonly short: string | null; readonly words: string } => {
  const usage = session?.usage ?? null
  const tokens = usage && usage.total.totalTokens > 0 ? `${formatTokensWithFloor(usage.total)} tokens` : null
  const cost = formatSessionCost(usage)
  const soFar = session?.turns.some(turn => turn.status === 'inProgress') ? ' so far' : ''
  return {
    short: cost ? `${cost}${soFar}` : null,
    words: `${tokens ?? 'tokens not reported'} · ${cost === 'Free' ? 'free' : cost ?? 'cost not reported'}${soFar}`,
  }
}

type DisplayRow = {
  item: AgentItem
  items: readonly AgentItem[]
  label: string
  duration: number | null
}

/** Fold only adjacent reasoning entries that have no reader-facing summary. */
const displayRows = (items: readonly AgentItem[], spans: readonly Span[]): DisplayRow[] => {
  const result: DisplayRow[] = []
  for (let index = 0; index < items.length;) {
    const item = items[index]!
    if (item.type === 'reasoning' && reasoningSummary(item) === undefined) {
      const start = index
      let duration = 0
      let hasDuration = false
      while (index < items.length) {
        const next = items[index]!
        if (next.type !== 'reasoning' || reasoningSummary(next) !== undefined) break
        const nextDuration = connectedMs(next, spans)
        if (nextDuration !== null && nextDuration > 0) {
          duration += nextDuration
          hasDuration = true
        }
        index += 1
      }
      const folded = items.slice(start, index)
      result.push({
        item,
        items: folded,
        label: `${folded.length} step${folded.length === 1 ? '' : 's'}, no summary given`,
        duration: hasDuration ? duration : null,
      })
      continue
    }
    result.push({ item, items: [item], label: labelOf(item), duration: connectedMs(item, spans) })
    index += 1
  }
  return result
}

const rowRole = (row: DisplayRow): string =>
  row.item.type === 'reasoning' && row.items.length > 1 ? 'Thinking' : roleOf(row.item)

export const Trajectory = ({
  query,
  timedOnly,
  onFoot,
}: {
  query: string
  timedOnly: boolean
  onFoot: ReportFoot
}) => {
  const session = useActiveSession()

  const turns = session?.turns ?? []
  const overview = useMemo(() => summarise(turns), [turns])
  const spend = trajectorySpend(session)

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return turns
      .map((turn) => ({
        turn,
        rows: displayRows(turn.items, offlineSpans(turn, Date.now())).filter((row) => {
          if (timedOnly && !row.duration) return false
          if (needle.length === 0) return true
          return (
            row.label.toLowerCase().includes(needle) ||
            rowRole(row).toLowerCase().includes(needle)
          )
        }),
      }))
      // A turn with nothing left after filtering is noise, not a result.
      .filter((entry) => entry.rows.length > 0)
  }, [turns, query, timedOnly])

  const totalItems = turns.reduce((count, turn) => count + turn.items.length, 0)

  const shownItems = filtered.reduce((count, entry) => count + entry.rows.reduce((sum, row) => sum + row.items.length, 0), 0)

  useEffect(() => {
    onFoot(
      shownItems > 0 ? `${shownItems} step${shownItems === 1 ? '' : 's'}` : '',
      shownItems > 0 && (overview.measured > 0 || overview.wall !== null) ? overview.headline : '',
    )
  }, [totalItems, shownItems, overview.headline, overview.measured, overview.wall, onFoot])

  if (totalItems === 0) {
    return (
      <PanelEmpty>
        Nothing has happened in this session yet. The trajectory shows every step the
        runtime took, and where the time went.
      </PanelEmpty>
    )
  }

  return (
    <>
      {/* The bar is drawn when some step was measured or the connection was lost: a bar that is all
          "not measured" or all waiting says nothing the turn line does not. */}
      {overview.segments.some((segment) => segment.kind !== 'modelWaiting' && segment.kind !== 'notMeasured') && (
        <section aria-label="Where the time went" className={styles.overview}>
          {/* The card's head says the elapsed time, so the reading here is only what was measured within it. */}
          <GroupLine left="Where the time went" right={overview.reading || undefined} />
          <ProgressStack
            label="Time by kind of step"
            title={overview.overlap ? 'Some measured item times overlap turn wall time; displayed totals are capped at wall time.' : undefined}
            parts={overview.segments.map((segment) => ({
              id: segment.kind,
              value: segment.share * 100,
              label: BETWEEN_STEPS.has(segment.kind) ? KIND_LABEL[segment.kind] : undefined,
              reading: BETWEEN_STEPS.has(segment.kind) ? formatMs(segment.ms) : undefined,
              ...colourOfKind(segment.kind),
            }))}
          />
          <ChartKeys className={styles.keys}>
            {overview.segments.filter((segment) => !BETWEEN_STEPS.has(segment.kind)).map((segment) => (
              <ChartKey key={segment.kind} {...colourOfKind(segment.kind)} label={<>{KIND_LABEL[segment.kind] ?? 'Other'}<Text role="meta" numeric>{formatMs(segment.ms)}</Text></>} />
            ))}
          </ChartKeys>
          <Separator className={styles.rule} />
        </section>
      )}

      {overview.wall !== null && <GroupLine left="Spent" right={spend.words} />}
      {filtered.length === 0 && <PanelEmpty>No steps match that filter.</PanelEmpty>}
      {filtered.map(({ turn, rows: turnRows }) => {
        const facts = [
          turn.durationMs ? formatMs(turn.durationMs) : null,
          turn.status !== 'completed' ? (TURN_STATE[turn.status] ?? turn.status) : null,
        ].filter(Boolean).join(' · ')
        return (
          <div key={turn.id}>
            <GroupLine sticky left={`Turn ${turns.indexOf(turn) + 1}`} right={facts || undefined} />
            {turnRows.map((row) => {
              const { item, label, duration } = row
              const role = rowRole(row)
              return (
                <PanelRow
                  key={item.id}
                  mark={<span title={role} data-kind={item.type} className={`inline-grid size-full place-items-center ${glyphInk(item.type)}`}>{glyphOf(item)}<span className="sr-only">{role}</span></span>}
                  title={row.items.length > 1
                    ? <span className={styles.label}>{label}</span>
                    : item.type === 'command' || item.type === 'toolCall'
                      ? <CodeText className={styles.label}>{label}</CodeText>
                      : item.type === 'assistantMessage' || item.type === 'userMessage' || item.type === 'reasoning'
                        ? <span className={`${styles.label} ${styles.messageLabel}`}>{label}</span>
                        : <span className={styles.label}>{label}</span>}
                  wrapTitle={row.items.length === 1 && (item.type === 'assistantMessage' || item.type === 'userMessage' || item.type === 'reasoning')}
                  trail={duration ? <RowTime>{formatMs(duration)}</RowTime> : undefined}
                  // The label reads without Markdown; hovering a person's step still shows the words they typed.
                  tooltip={row.items.length === 1 && item.type === 'userMessage' ? typedUserText(item.content).trim() || label : label}
                />
              )
            })}
          </div>
        )
      })}
    </>
  )
}
