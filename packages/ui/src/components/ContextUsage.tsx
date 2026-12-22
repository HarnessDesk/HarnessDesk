import { useMemo } from 'react'

import { cacheHealthOf } from '../lib/cache-health'
import {
  describeContext,
  formatSessionCost,
  formatTokens,
  type ContextFill,
} from '../lib/context-usage'
import { hostLimits, retainedLimits, formatReset } from '../lib/limits'
import { formatResetCountdown } from '../lib/usage'
import { useActiveSession, useRuntime, useSnapshot, useStore } from '../state/context'
import { useNarrowToolbar } from './ComposerControls'
import { Button, ComposerTrack, InfoCard, ProgressMark, type InfoFact, type Tone } from '../design'

/**
 * The bar beside the model: how full the context window is, for whichever
 * agent this pane is talking to. Design: docs/context-usage.md.
 *
 * Everything drawn here is read off `session.usage` and `snapshot.limits`.
 * The bar divides `contextUsed` by `contextWindow` and nothing else — the
 * runtime decided what "in context" means for its model, and an agent that
 * did not say gets a dashed bar and a sentence, never an estimate.
 */
export const ContextUsage = () => {
  const { ref, folded, tight } = useNarrowToolbar('context')
  const session = useActiveSession()
  const snapshot = useSnapshot()
  const store = useStore()
  const hostTime = store.hostTime?.() ?? null
  // The bar is about the session, so the runtime is the session's own —
  // the pane's runtime is the same thing inside a pane, and outside one it
  // would be the active runtime, which may not be who this session talks to.
  const paneRuntime = useRuntime()
  const runtime = (session && snapshot.runtimes.find((entry) => entry.id === session.runtime)) || paneRuntime
  const agent = runtime.presentation.name
  const usage = session?.usage
  const view = useMemo(() => describeContext(usage, agent), [usage, agent])
  const cache = useMemo(() => cacheHealthOf(view?.last), [view])

  // Plan windows are the active runtime's, like the sidebar footer: a pane on
  // another agent must not show this agent's allowance as its own.
  const metered = runtime.capabilities.metered && runtime.id === snapshot.activeRuntime
  const qualified = metered ? hostLimits(snapshot.limits, hostTime) : null
  const limits = metered ? qualified ?? retainedLimits(snapshot.limits, snapshot.limits?.fetchedAt ?? 0) : null

  const usageTrigger = (fill: ContextFill | null, reading: string) => <Button
    variant="ghost"
    size="icon-xs"
    aria-label="Usage"
    title={view ? reading : 'Usage'}
    data-info-source="context"
  >
    <ContextBar fill={fill} label={reading} />
  </Button>
  if (!view) return <ComposerTrack name="context" folded={folded} tight={tight}>
    <span ref={ref} style={{ display: 'contents' }}>
      <InfoCard title="Usage" side="top" align="end" trigger={usageTrigger(null, 'No usage yet')} rows={[{ id: 'status', label: 'Status', value: 'No usage yet' }]} />
    </span>
  </ComposerTrack>
  const { fill, last, total, cost, delegated, composition } = view

  const facts: InfoFact[] = [
    ...(fill ? [{ id: 'context', label: 'Context', value: `${formatTokens(fill.used)} of ${formatTokens(fill.size)} tokens` }, { id: 'full', label: 'Full', value: `${fill.percent}%` }] : [{ id: 'context', label: 'Context', value: 'Window size unknown', note: `${agent} does not report its context window size.` }]),
    ...(last ? [{ id: 'input', label: 'Input', value: formatTokens(last.inputTokens), note: cache?.label }, { id: 'output', label: 'Output', value: formatTokens(last.outputTokens) }, ...(last.reasoningOutputTokens > 0 ? [{ id: 'thinking', label: 'Thinking', value: formatTokens(last.reasoningOutputTokens) }] : [])] : []),
    ...(total ? [{ id: 'tokens', label: 'Session tokens', value: formatTokens(total.totalTokens), note: total.outputTokens > 0 ? `${formatTokens(total.outputTokens)} out` : undefined }] : []),
    ...(cost ? [{ id: 'cost', label: 'Cost', value: formatSessionCost(usage) ?? 'Not reported' }] : []),
    ...(delegated && total ? [{ id: 'delegated', label: 'Delegated', value: formatTokens(delegated.totalTokens), note: total.totalTokens > 0 ? `${Math.round(delegated.totalTokens / total.totalTokens * 100)}% of the session` : undefined }] : []),
    ...(composition ? composition.segments.map(segment => ({ id: `composition:${segment.id}`, label: segment.label, value: `${formatTokens(segment.tokens)} · ${segment.percent}%`, note: segment.count != null ? `${segment.count} items` : undefined })) : []),
    ...(limits ? limits.windows.map(window => {
      const left = Math.min(100, Math.max(0, Math.round(100 - window.usedPercent)))
      const lower = window.resetsAt !== null && hostTime ? formatResetCountdown(window.resetsAt - hostTime.lowerMs) : null
      const upper = window.resetsAt !== null && hostTime ? formatResetCountdown(window.resetsAt - hostTime.upperMs) : null
      const clock = window.resetsAt !== null && hostTime ? formatReset(window.resetsAt, hostTime.lowerMs) : null
      const upperClock = window.resetsAt !== null && hostTime ? formatReset(window.resetsAt, hostTime.upperMs) : null
      const verified = qualified && hostTime && window.resetsAt !== null && window.resetsAt > hostTime.upperMs && lower === upper && clock === upperClock
      return { id: `limit:${window.label}`, label: window.label, tone: toneOf(left <= 0 ? 'bad' : left < 20 ? 'warn' : 'good'), value: `${left}% left`, note: verified ? `${lower} · resets ${clock}` : !qualified || window.resetsAt !== null ? 'Usage not current' : undefined }
    }) : []),
  ]
  const compositionData = composition ? {
    label: 'What is in context', source: composition.source,
    measured: formatTokens(composition.measured), approximate: composition.approximate,
    parts: composition.segments.map(segment => ({ id: segment.id, label: segment.label, value: segment.percent, reading: formatTokens(segment.tokens), meta: `${segment.percent}%`, detail: segment.count != null ? `(${segment.count})` : undefined })),
  } : undefined
  const contextMeter = fill ? { label: 'Context window', value: fill.percent, max: 100, tone: contextTone(fill), reading: `${fill.percent}% full` } : undefined
  return <ComposerTrack name="context" folded={folded} tight={tight}>
    <span ref={ref} style={{ display: 'contents' }}>
      <InfoCard title={view.title} side="top" align="end"
        trigger={usageTrigger(fill, view.title)}
        rows={facts} meter={contextMeter} composition={compositionData} notes={[...(cache ? [cache.title] : []), `Reported by ${agent}.`]} />
    </span>
  </ComposerTrack>
}

/**
 * The bar itself: how much of the context window is taken, in the app's blue.
 *
 * One bar for the composer and the rail's Context row, so the two cannot
 * disagree. It stays blue while there is room and turns red once compaction is
 * imminent. A bar and not a ring: beside a turn that is running, a part-filled
 * ring reads as a spinner (#2433).
 */
export const ContextBar = ({ fill, reading, label }: {
  fill: ContextFill | null
  /** The figure to write beside the bar, where there is a line to write it on. */
  reading?: string
  /** What a reader hears where no figure is written. */
  label?: string
}) => <ProgressMark value={fill ? fill.percent : null} tone={fill ? contextTone(fill) : 'neutral'} width={reading ? 'row' : 'glyph'} reading={reading} label={label} />

const contextTone = (fill: ContextFill): Tone => fill.tone === 'bad' ? 'danger' : 'brand'

const toneOf = (tone: ContextFill['tone']): Tone =>
  tone === 'warn' ? 'warning' : tone === 'bad' ? 'danger' : 'brand'
