import { useEffect, useState, useSyncExternalStore } from 'react'
import { LEAD_AUTONOMY_KINDS, LEAD_AUTONOMY_LABELS, LEAD_AUTONOMY_MODE_LABELS, LEAD_RULE_TITLES, type LeadAutonomyChange, type LeadAutonomyKind, type LeadAutonomyMode, type LeadAutonomyView, type LeadBriefSettings, type LeadFollowPreferences } from '@harnessdesk/protocol'
import { NativeSelect, Row, Rows, Section, Text } from '../design'
import { useDestinationActive } from '../panels/destination-page'
import { useStore } from '../state/context'
import { leadRefusalText } from './lead-refusals'
import { useLeadCalled } from './use-lead-name'

const MODES: readonly LeadAutonomyMode[] = ['off', 'observe', 'act']
/** The morning summary is a time, not a mode: its row is its own. */
const KINDS = LEAD_AUTONOMY_KINDS.filter(kind => kind !== 'brief')
const HOUR = 3_600_000
const DEADLINES: readonly { readonly value: string; readonly label: string; readonly ms: number | null }[] = [
  { value: 'none', label: 'No deadline', ms: null }, { value: '1', label: 'In 1 hour', ms: HOUR }, { value: '4', label: 'In 4 hours', ms: 4 * HOUR }, { value: '24', label: 'In 24 hours', ms: 24 * HOUR },
]
const when = (at: number) => new Date(at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
/** One change in a line: what it was and what it became. A rules change names the section and version, never its words. */
const changeTitle = (change: LeadAutonomyChange): string => {
  if (change.what === 'mode') return `${LEAD_AUTONOMY_LABELS[change.kind].title}: ${LEAD_AUTONOMY_MODE_LABELS[change.from]} → ${LEAD_AUTONOMY_MODE_LABELS[change.to]}`
  if (change.what === 'rules') return `${LEAD_RULE_TITLES[change.section]}: ${change.how === 'reset' ? 'reset to default' : change.how === 'rollback' ? `version ${change.version} restored` : `version ${change.version} saved`}`
  return change.deadlineAt === null ? 'Goal deadline cleared' : `Goal deadline set for ${when(change.deadlineAt)}`
}

/** The half hours a morning summary can come at, with the one that was set before if it is another. */
const TIMES = Array.from({ length: 15 }, (_, half) => `${String(5 + Math.floor(half / 2)).padStart(2, '0')}:${half % 2 ? '30' : '00'}`)
const clock = (at: string) => { const [hour, minute] = at.split(':').map(Number); return new Date(2000, 0, 1, hour, minute).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) }

/** Reads the modes for a settings row, and keeps them current when a phone or the Lead's proposal changes one. */
const useLeadAutonomy = () => {
  const store = useStore(), active = useDestinationActive()
  const lead = useSyncExternalStore(store.lead.subscribe, () => store.lead.state)
  const [read, setView] = useState<LeadAutonomyView | null>(null), [error, setError] = useState<string | null>(null)
  useEffect(() => { if (active) void store.lead.readAutonomy().then(next => setView(next?.modes ? next : null), failure => setError(leadRefusalText(failure))) }, [active, store])
  // The store's copy is refreshed whenever the desk says autonomy changed, a rule section's save included (#2152).
  return { store, active, lead, view: lead.autonomy?.modes ? lead.autonomy : read, setView, error, setError }
}

/**
 * Settings › Lead › On its own: what the Lead does without being asked, one row for each. The host enforces a row at
 * the point it would act. "Just note it" does nothing but write what it would have done, so a row can be trusted
 * before it is switched on.
 */
export const LeadAutonomySection = ({ follow, setFollow }: {
  readonly follow: LeadFollowPreferences; readonly setFollow: (follow: LeadFollowPreferences) => Promise<unknown>
}) => {
  const { store, active, lead, view, setView, error, setError } = useLeadAutonomy()
  const [pending, setPending] = useState<string | null>(null), [brief, setBrief] = useState<LeadBriefSettings | null>(null)
  // The summary's time is shared with the phone; a change made there arrives with the next presence read.
  const shared = lead.away?.brief
  useEffect(() => { if (active) void store.lead.readBrief().then(setBrief, () => {}) }, [active, store, shared?.enabled, shared?.at])
  const run = async (key: string, work: () => Promise<void>) => {
    setPending(key); setError(null)
    try { await work() } catch (failure) { setError(leadRefusalText(failure)) } finally { setPending(null) }
  }
  const set = async (kind: LeadAutonomyKind, mode: LeadAutonomyMode) => { const next = await store.lead.setAutonomy({ kind, mode }); if (next?.modes) setView(next) }
  if (!view) return error ? <Section title="On its own"><Text role="muted">{error}</Text></Section> : null
  const summary = brief?.enabled && view.modes.brief === 'act' ? brief.at : 'off'
  const times = brief && !TIMES.includes(brief.at) ? [...TIMES, brief.at].sort() : TIMES
  return <Section title="On its own" data-lead-settings-focus="autonomy" tabIndex={-1}>
    <Rows>
      {([['checks', 'Fix red checks on its pull requests'], ['reviews', 'Answer review comments on its pull requests']] as const).map(([kind, title]) => <Row key={kind} title={title}
        control={<NativeSelect aria-label={title} value={follow[kind] ? 'act' : 'off'} disabled={pending === kind} onChange={event => void run(kind, async () => { await setFollow({ ...follow, [kind]: event.target.value === 'act' }) })}>
          <option value="off">{LEAD_AUTONOMY_MODE_LABELS.off}</option><option value="act">{LEAD_AUTONOMY_MODE_LABELS.act}</option>
        </NativeSelect>} />)}
      {KINDS.map(kind => <Row key={kind} title={LEAD_AUTONOMY_LABELS[kind].title} tooltip={LEAD_AUTONOMY_LABELS[kind].hint} data-lead-settings-focus={`autonomy:${kind}`} tabIndex={-1}
        control={<NativeSelect aria-label={LEAD_AUTONOMY_LABELS[kind].title} value={view.modes[kind]} disabled={pending === kind} onChange={event => void run(kind, () => set(kind, event.target.value as LeadAutonomyMode))}>
          {MODES.map(mode => <option key={mode} value={mode} title={mode === 'observe' ? 'Writes down what it would have done, and does nothing.' : undefined}>{LEAD_AUTONOMY_MODE_LABELS[mode]}</option>)}
        </NativeSelect>} />)}
      {brief && <Row title={LEAD_AUTONOMY_LABELS.brief.title} tooltip="What finished, what waits for you and what stopped, once a day. It never arrives during quiet hours." data-lead-settings-focus="autonomy:brief" tabIndex={-1}
        control={<NativeSelect aria-label={LEAD_AUTONOMY_LABELS.brief.title} value={summary} disabled={pending === 'brief'} onChange={event => { const at = event.target.value; void run('brief', async () => {
          if (at === 'off') { setBrief(await store.lead.updateBrief({ enabled: false })); return }
          // One row, two records: the time, and that the Lead may send it.
          if (view.modes.brief !== 'act') await set('brief', 'act')
          setBrief(await store.lead.updateBrief({ enabled: true, at }))
        }) }}>
          <option value="off">{LEAD_AUTONOMY_MODE_LABELS.off}</option>
          {times.map(at => <option key={at} value={at}>{clock(at)}</option>)}
        </NativeSelect>} />}
    </Rows>
    {view.observed.length > 0 && <>
      <Text role="muted">Noted, not done</Text>
      <Rows aria-label="Noted, not done">{view.observed.slice(0, 3).map(item => <Row key={item.id} title={item.note} control={<Text role="meta">{when(item.at)}</Text>} />)}</Rows>
    </>}
    {error && <Text role="muted">{error}</Text>}
  </Section>
}

/** What changed in these settings, newest first, kept with the rules it sits beside. Only the person changes them. */
export const LeadSettingsChanges = () => {
  const { view } = useLeadAutonomy(), called = useLeadCalled()
  if (!view?.changes?.length) return null
  return <Section title="Recent changes">
    <Rows aria-label="Recent changes">
      {view.changes.slice(0, 5).map(change => <Row key={`${change.at}-${changeTitle(change)}`} title={changeTitle(change)}
        desc={change.what !== 'deadline' && change.proposal ? `Applied from ${called}'s proposal` : undefined} control={<Text role="meta">{when(change.at)}</Text>} />)}
    </Rows>
  </Section>
}

/** When the reviewed plan in hand must end. Nothing to set while none is. */
export const LeadDeadlineRow = () => {
  const { store, lead, view, setView, error, setError } = useLeadAutonomy(), called = useLeadCalled()
  const goal = lead.thread?.budget?.logicalGoalId, open = !!goal && !['accepted', 'declined', 'stopped'].includes(lead.thread?.state ?? '')
  if (!view || !open) return null
  const setDeadline = async (value: string) => {
    const ms = DEADLINES.find(one => one.value === value)?.ms ?? null
    setError(null)
    try { const next = await store.lead.setDeadline({ logicalGoalId: goal!, deadlineAt: ms === null ? null : Date.now() + ms }); if (next?.modes) setView(next) } catch (failure) { setError(leadRefusalText(failure)) }
  }
  return <Row title="Goal deadline" tooltip={`At 80% of the time ${called} says so; at the deadline it starts no new round.`} desc={error ?? undefined}
    control={<NativeSelect aria-label="Goal deadline" value={view.deadline ? 'set' : 'none'} onChange={event => void setDeadline(event.target.value)}>
      {view.deadline && <option value="set" disabled>{`Until ${when(view.deadline.deadlineAt)}`}</option>}
      {DEADLINES.map(one => <option key={one.value} value={one.value}>{one.label}</option>)}
    </NativeSelect>} />
}
