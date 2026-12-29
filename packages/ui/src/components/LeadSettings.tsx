import { FeatureSettings } from './FeatureSettings'
import { useSnapshot } from '../state/context'
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { focusWhenDrawn } from '../lib/focus-when-drawn'
import { LEAD_LIMITS, LEAD_RULE_METHODS, LEAD_TOOLS, leadNoSpendLimit, type ClientMethodName, type LeadWindowProjection, type LeadPermissionPolicy, type LeadSettingsProjection, type LeadSettingsUpdate, type LeadCard } from '@harnessdesk/protocol'
import { Banner, Button, Chip, ConfirmDialog, FormStack, InlineParts, Input, NativeSelect, Row, RowButton, Rows, Section, SettingsBack, LeadNameChoice, Switch, Text, Toolbar } from '../design'

import { useStore } from '../state/context'
import { useDestinationActive } from '../panels/destination-page'
import { REFUSALS, leadRefusalText } from './lead-refusals'
import { formatLeadConsentTime } from './lead-consent-time'
import { PERMISSION_LABELS } from './lead-permission-labels'
import { LeadTriggerSettings } from './LeadTriggerSettings'
import { LeadPlanSettingsSection } from './LeadPlanSettings'
import { LeadMemorySection } from './LeadMemory'
import { LeadAutonomySection, LeadDeadlineRow, LeadSettingsChanges } from './LeadAutonomySettings'
import { LeadBrainSettings } from './LeadBrainSettings'
import { LeadRulesSection } from './LeadRulesSettings'
import { PluginStepSettings } from './PluginStepSettings'

const modes = { plan: 0, default: 1, manage: 2 }
const effects = { deny: 0, ask: 1, allow: 2 }
const ruleMethods = new Set<ClientMethodName>(LEAD_RULE_METHODS)
const ruleMethodOptions = [...ruleMethods].map(method => <option key={method} value={method} title={method}>{PERMISSION_LABELS[method] ?? method}</option>)
export const leadPolicyWidens = (previous: LeadPermissionPolicy, next: LeadPermissionPolicy) => modes[next.mode] > modes[previous.mode] ||
  previous.rules.some(old => !next.rules.some(rule => rule.id === old.id) && old.effect !== 'allow') || next.rules.some(rule => {
    const old = previous.rules.find(old => old.id === rule.id)
    return old ? effects[rule.effect] > effects[old.effect] || rule.method !== old.method || rule.action !== old.action || rule.project !== old.project : rule.effect === 'allow'
  })

/** The person's standing money limit, or null for Off. A desk that has not recorded one reads it from the goal's cap. */
const spendLimitOf = (settings: LeadSettingsProjection): number | null => settings.spendLimitUsdMicros !== undefined ? settings.spendLimitUsdMicros
  : leadNoSpendLimit(settings.caps.usdMicros) ? null : settings.caps.usdMicros

/** The pages behind the first one: what is read now and then stands one row away, so the first page is what matters daily. */
export type LeadSettingsPage = 'memory' | 'repeat' | 'words' | 'limits'

export const LeadSettings = ({ settings, expiry, update, setSpendLimit, onError, error, cards = [], onOpen, page = null, onPage = () => {}, pages = {} }: {
  /** Which page shows; none is the first one. */
  readonly page?: LeadSettingsPage | null
  readonly onPage?: (page: LeadSettingsPage | null) => void
  readonly pages?: Partial<Record<LeadSettingsPage, ReactNode>>
  readonly error?: string | null
  readonly settings: LeadSettingsProjection
  readonly expiry: number | null
  readonly update: (value: Omit<LeadSettingsUpdate, 'expectedRevision'>) => Promise<unknown>
  readonly setSpendLimit: (usdMicros: number | null) => Promise<LeadWindowProjection>
  readonly cards?: readonly LeadCard[]
  readonly onOpen: (id: string) => void
  readonly onError: (error: unknown) => void
}) => {
  // Credentials never enter React state. The uncontrolled input is emptied before
  // the single credential request, including on refusal; updates never combine it.
  const key = useRef<HTMLInputElement>(null), busy = useRef(false), store = useStore()
  const brain = useSyncExternalStore(store.lead.subscribe, () => store.lead.state.agent)
  const [pending, setPending] = useState(false), [remove, setRemove] = useState(false)
  const [editingKey, setEditingKey] = useState(false)
  const label = settings.name === 'lex' ? 'Lex' : 'Dex'
  const [policy, setPolicy] = useState(settings.policy)
  const limit = spendLimitOf(settings)
  const [limitOn, setLimitOn] = useState(limit !== null), [dollars, setDollars] = useState(limit === null ? '' : String(limit / 1000000))
  const [rounds, setRounds] = useState(String(settings.caps.rounds))
  // A widening waits on a card, and a declined one changes nothing: the draft goes back to what holds once the card settles.
  const policyCard = cards.find(card => card.type === 'permission-change')?.id ?? null, capsCard = cards.find(card => card.type === 'budget-change')?.id ?? null
  useEffect(() => { if (!policyCard) setPolicy(settings.policy) }, [settings.policy.revision, policyCard])
  useEffect(() => { setLimitOn(limit !== null); setDollars(limit === null ? '' : String(limit / 1000000)) }, [limit])
  useEffect(() => { if (!capsCard) setRounds(String(settings.caps.rounds)) }, [settings.caps.rounds, capsCard])
  const policyChanged = JSON.stringify({ ...policy, revision: 0 }) !== JSON.stringify({ ...settings.policy, revision: 0 })
  const widening = leadPolicyWidens(settings.policy, policy)
  const micros = Math.round(Number(dollars) * 1000000), roundCount = Number(rounds)
  const limitChanged = (limitOn ? micros : null) !== limit, roundsChanged = roundCount !== settings.caps.rounds
  // A legacy limit of $0 stays as it is until the person changes it; a new one is at least one microdollar.
  const validLimit = !limitOn || !limitChanged || dollars.trim() !== '' && Number.isSafeInteger(micros) && micros >= 1 && micros < LEAD_LIMITS.maxUsdMicros
  const validCaps = validLimit && rounds.trim() !== '' && Number.isSafeInteger(roundCount) && roundCount >= 0 && roundCount <= LEAD_LIMITS.rounds
  const roundsWiden = roundCount > settings.caps.rounds
  // The limit first, then rounds against the dollars it left: a rounds card drafted on the old dollars would go stale.
  const saveAllowances = async () => {
    if (busy.current) return
    busy.current = true; setPending(true)
    try {
      const after = limitChanged ? (await setSpendLimit(limitOn ? micros : null)).settings.caps : settings.caps
      if (roundsChanged) await update({ caps: { usdMicros: after.usdMicros, rounds: roundCount } })
    } catch (error) { onError(error) }
    finally { busy.current = false; setPending(false) }
  }
  const submit = async (value: Omit<LeadSettingsUpdate, 'expectedRevision'>, onSuccess?: () => void) => {
    if (busy.current) return
    busy.current = true; setPending(true)
    try { await update(value); onSuccess?.(); setRemove(false) }
    catch (error) { setRemove(false); onError(error) }
    finally { busy.current = false; setPending(false) }
  }
  const credential = () => {
    if (busy.current || !key.current?.value.trim()) return
    const value = key.current.value.trim(); key.current.value = ''
    void submit({ credential: { provider: 'anthropic', key: value } }, () => setEditingKey(false))
  }
  // A key another build's keystore item encrypted is stored and useless here; the row says so instead of Configured.
  // Running on an agent, the Lead's status says a key is configured and reads, though none may be stored, so the agents' own view says which it is.
  const keyStored = brain ? brain.keyStored : settings.key.configured, keyMissing = brain?.use.kind === 'key' && !keyStored
  const keyUnreadable = keyStored && (settings.key.unreadable === true || brain?.keyUnreadable === true)
  // Only a key in use holds anything up: on an agent the Lead goes on without it.
  const keyHolds = keyUnreadable && brain?.runs !== 'agent'
  const waiting = (type: LeadCard['type']) => { const card = cards.find(card => card.type === type); return card ? <Row title="Waiting for your approval in the conversation" control={<Button variant="outline" onClick={() => onOpen(card.id)}>Open</Button>} /> : null }
  const allowed = settings.policy.rules.filter(rule => rule.effect === 'allow')
  const notice = error && <Banner role="alert" tone="warning">{error}</Banner>
  const titles: Readonly<Record<LeadSettingsPage, string>> = { memory: `What ${label} remembers`, repeat: 'Repeat work', words: `How ${label} works with you`, limits: 'Limits and permissions' }
  if (page) return <>
      <Toolbar><SettingsBack onClick={() => onPage(null)}>Lead</SettingsBack></Toolbar>
      {notice}
      {page !== 'limits' ? pages[page] : <>
      <Section title="Limits">
      <Rows>
        <Row title="Spending limit" desc={limitOn ? 'Stops when reported spend reaches the limit. Applies to the goal in hand once saved.' : 'Off. No dollar limit; work still stops at the round allowance or when you stop it.'}
          control={<Switch aria-label="Spending limit" checked={limitOn} disabled={pending} onCheckedChange={setLimitOn} />} />
        {limitOn && <Row title="Limit per goal" control={<Input aria-label="Spending limit amount" type="number" min={0.000001} step="0.000001" placeholder="Dollars" value={dollars} disabled={pending} onChange={event => setDollars(event.target.value)} />} />}
        <Row title="Round allowance" desc={roundsWiden ? 'Asks for your approval in the conversation.' : 'Tightening applies at once.'} control={<Input aria-label="Round allowance" type="number" min={0} max={LEAD_LIMITS.rounds} step={1} value={rounds} disabled={pending} onChange={event => setRounds(event.target.value)} />} />
        <LeadDeadlineRow />
        {expiry !== null && <Row title="Plan consent expires" desc={formatLeadConsentTime(expiry)} />}
      </Rows>
      <Row title={null} control={<Button disabled={pending || !validCaps || !limitChanged && !roundsChanged} aria-busy={pending} onClick={() => void saveAllowances()}>Save allowances</Button>} />
      {waiting('budget-change')}
      </Section>
      <Section title="Permissions">
      <Rows>
        <Row title="Permission mode" desc={widening ? 'Asks for your approval in the conversation.' : 'Tightening applies at once.'} control={<NativeSelect aria-label="Permission mode" value={policy.mode} disabled={pending} onChange={event => setPolicy({ ...policy, mode: event.target.value as LeadPermissionPolicy['mode'] })}><option value="plan">Plan</option><option value="default">Default</option><option value="manage">Manage</option></NativeSelect>} />
        {policy.rules.map((rule, index) => {
          const unavailable = !ruleMethods.has(rule.method)
          return <Row key={rule.id} title={`Rule ${index + 1}`} titleChip={unavailable ? <Chip tone="neutral">Method unavailable</Chip> : undefined} desc={<FormStack>
            <NativeSelect aria-label={`Rule ${index + 1} effect`} value={rule.effect} disabled={pending} onChange={event => setPolicy({ ...policy, rules: policy.rules.map(one => one.id === rule.id ? { ...one, effect: event.target.value as typeof rule.effect } : one) })}>{(['allow', 'ask', 'deny'] as const).map(effect => <option key={effect} value={effect}>{effect}</option>)}</NativeSelect>
            <NativeSelect aria-label={`Rule ${index + 1} method`} value={rule.method} disabled={pending} onChange={event => setPolicy({ ...policy, rules: policy.rules.map(one => one.id === rule.id ? { ...one, method: event.target.value as ClientMethodName } : one) })}>
              {unavailable && <option value={rule.method} title={rule.method} disabled>{PERMISSION_LABELS[rule.method] ?? rule.method}</option>}
              {ruleMethodOptions}
            </NativeSelect>
            <Input aria-label={`Rule ${index + 1} action`} placeholder="All actions" value={rule.action ?? ''} disabled={pending} onChange={event => setPolicy({ ...policy, rules: policy.rules.map(one => one.id === rule.id ? { ...one, action: event.target.value || null } : one) })} />
            <Input aria-label={`Rule ${index + 1} project`} placeholder="Approved project" value={rule.project ?? ''} disabled={pending} onChange={event => setPolicy({ ...policy, rules: policy.rules.map(one => one.id === rule.id ? { ...one, project: event.target.value || null } : one) })} />
          </FormStack>} control={<Button variant="quiet" disabled={pending} onClick={() => setPolicy({ ...policy, rules: policy.rules.filter(one => one.id !== rule.id) })}>Remove rule</Button>} />
        })}
        <Row title="Rules" control={<Button variant="outline" disabled={pending || policy.rules.length >= LEAD_LIMITS.rules} onClick={() => setPolicy({ ...policy, rules: [...policy.rules, { id: crypto.randomUUID(), effect: 'ask', method: LEAD_TOOLS.flow_start_goal.method, action: null, project: null }] })}>Add rule</Button>} />
      </Rows>
      <Row title={null} control={<Button disabled={pending || !policyChanged} aria-busy={pending} onClick={() => void submit({ policy: { ...policy, revision: settings.policy.revision + 1 } })}>Save permissions</Button>} />
      {waiting('permission-change')}
      </Section>

      </>}
  </>
  return <>
      {notice}
      <Section title="Who runs your desk"><LeadNameChoice value={settings.name} pending={pending} onChange={name => void submit({ name })} /></Section>
      <LeadBrainSettings onKey={() => setEditingKey(true)} />
      {/* A key is one way to run it, not the first one: shown once there is one, one is being added, or the Lead is set to run on one. */}
      {(keyStored || editingKey || keyMissing) && <Section title="API key" data-lead-settings-focus="key" tabIndex={-1}>
      <Rows>
        <Row title="Key" titleChip={<Chip tone={keyUnreadable ? 'warning' : 'neutral'}>{keyUnreadable ? "Can't be read on this computer" : keyStored ? 'Configured' : 'Not set'}</Chip>}
          // A consequence the chip cannot carry: nothing is sent until the key is entered again.
          desc={keyHolds ? 'Nothing is sent until you enter it again.' : undefined} control={<InlineParts>
          {editingKey ? <><Input ref={key} aria-label="Provider key" type="password" autoComplete="new-password" disabled={pending} /><Button disabled={pending || settings.key.protection !== 'encrypted'} aria-busy={pending} onClick={credential}>Save</Button><Button variant="quiet" disabled={pending} onClick={() => { if (key.current) key.current.value = ''; setEditingKey(false) }}>Cancel</Button></>
            : <Button variant="outline" disabled={pending} onClick={() => setEditingKey(true)}>{keyUnreadable ? 'Enter again…' : keyStored ? 'Replace…' : 'Add…'}</Button>}
          {keyStored && <Button variant="destructive" disabled={pending} onClick={() => setRemove(true)}>Remove</Button>}
        </InlineParts>} />
        <Row title="Model" control={<Text role="meta">{settings.modelName ?? settings.model}</Text>} />
      </Rows>
      {settings.key.protection !== 'encrypted' && <Banner>Encrypted key storage is unavailable.</Banner>}
      </Section>}
      <LeadAutonomySection follow={settings.follow ?? { checks: true, reviews: true }} setFollow={follow => update({ follow })} />
      {allowed.length > 0 && <Section title="Always allowed">
        <Rows>{allowed.map(rule => <Row key={rule.id} title={PERMISSION_LABELS[rule.method] ?? rule.method} desc={[rule.action, rule.project].filter(Boolean).join(' · ') || undefined}
          control={<Button variant="outline" disabled={pending} onClick={() => void submit({ policy: { ...settings.policy, rules: settings.policy.rules.filter(one => one.id !== rule.id), revision: settings.policy.revision + 1 } })}>Remove</Button>} />)}</Rows>
      </Section>}
      <Rows aria-label="More">
        {(['memory', 'repeat', 'words', 'limits'] as const).map(one => <RowButton key={one} title={titles[one]} onClick={() => onPage(one)} />)}
      </Rows>

    {remove && <ConfirmDialog title="Remove Lead key?" confirmLabel="Remove key" cancelLabel="Keep key" tone="destructive" busy={pending} onConfirm={() => void submit({ credential: { provider: 'anthropic', key: null } })} onCancel={() => setRemove(false)}><Text role="prose">Removes the saved provider key and stops paid Lead requests.</Text></ConfirmDialog>}
  </>
}


/**
 * A door into one row of this page, from a digest item or anywhere else that names it: a kept note (`memory:m4`), an
 * autonomy kind (`autonomy:brief`), a rule section (`rules:done`) or a plugin step (`steps:shipper.release`). Each section reads its own view, so the row may
 * arrive after the page does: the page waits for it (a few seconds at most), then brings it into view and focus once.
 */
const SETTINGS_ROW_FOCUS = /^(memory|autonomy|rules|steps):([\w.:-]{1,200})$/
/** The page a row stands on; a row of the first page has none. */
const pageOf = (focus: string | null | undefined): LeadSettingsPage | null => !focus ? null
  : focus === 'lead-runs' ? 'repeat' : ({ memory: 'memory', rules: 'words', repeat: 'repeat', limits: 'limits' } as const)[/^(\w+)/.exec(focus)?.[1] as 'memory'] ?? null
const useSettingsRowFocus = (focus: string | null | undefined, nonce?: number): void => {
  const store = useStore(), done = useRef<string | null>(null)
  useEffect(() => {
    if (!focus) { done.current = null; return }
    // Once per click: the same row's door clicked again while Settings is open is a new request to show it.
    const door = `${focus}:${nonce ?? ''}`
    // A focus with no section before its `:` names no row, so it opens nothing rather than a section it guessed.
    const match = SETTINGS_ROW_FOCUS.exec(focus)
    if (!match || done.current === door) return
    // A note forgotten since the door was drawn: the person lands on the Memory section rather than nowhere.
    const [, section, id] = match
    const gone = section === 'memory' ? () => { const view = store.lead.state.memory; return !!view && ![...view.core, ...view.archive].some(entry => entry.id === id) } : undefined
    return focusWhenDrawn(`[data-lead-settings-focus="${focus}"]`, () => { done.current = door }, { fallback: [`[data-lead-settings-focus="${section}"]`], gone })
  }, [focus, nonce, store])
}

/** Only the enabled body reads Lead-owned settings. */
const EnabledLeadSettingsSection = ({ focus, nonce }: { readonly focus?: string | null; readonly nonce?: number }) => {
  const store = useStore(), active = useDestinationActive()
  const state = useSyncExternalStore(store.lead.subscribe, () => store.lead.state)
  const [error, setError] = useState<string | null>(null)
  // A locked key is the store's state, so what is said of it goes once the Lead can be read.
  const read = () => void store.lead.readSettings().catch(error => {
    const said = leadRefusalText(error)
    if (!(store.lead.state.keyLocked && said === REFUSALS['lead-key-locked'])) setError(said)
  })
  useEffect(() => { if (active) read() }, [active, store])
  // A door into a row on one of the inner pages opens that page first; the row is then waited for as any other.
  const [page, setPage] = useState<LeadSettingsPage | null>(() => pageOf(focus)), top = useRef<HTMLDivElement>(null)
  useEffect(() => { if (focus) setPage(pageOf(focus)) }, [focus, nonce])
  const turn = (next: LeadSettingsPage | null) => { setPage(next); top.current?.scrollIntoView?.({ block: 'start' }) }
  useSettingsRowFocus(active ? focus : null, nonce)
  const label = state.settings?.name === 'lex' ? 'Lex' : 'Dex'
  return state.settings ? <><div ref={top} /><LeadSettings settings={state.settings} expiry={state.planConsentExpiresAt} cards={state.thread?.cards}
    error={error} onError={error => setError(leadRefusalText(error))} update={value => { setError(null); return store.lead.updateSettings(value) }}
    setSpendLimit={usdMicros => { setError(null); return store.lead.setSpendLimit(usdMicros) }}
    onOpen={focus => store.openDestination({ kind: 'lead', focus })} page={page} onPage={turn} pages={{
      memory: <LeadMemorySection label={label} cards={state.thread?.cards} />,
      repeat: <><LeadPlanSettingsSection focus={focus} label={label} /><LeadTriggerSettings root={state.thread?.project?.path ?? null} /></>,
      words: <><LeadRulesSection /><LeadSettingsChanges /></>,
    }} /></> : <>
      {state.keyLocked && <Banner role="alert" tone="warning">{REFUSALS['lead-key-locked']}</Banner>}
      {error && <Banner role="alert" tone="warning">{error}</Banner>}
      {/* Who runs it needs neither the key nor the conversation. A key removed meanwhile is read again, not asked for here. */}
      {state.keyLocked && <LeadBrainSettings onKey={read} />}
    </>
}

export const LeadSettingsSection = (props: { readonly focus?: string | null; readonly nonce?: number }) => {
  const { features } = useSnapshot()
  return <><FeatureSettings feature="lead" />
    {features && !features.problem && (features.lead ? <EnabledLeadSettingsSection {...props} /> : null)}
    {/* A plugin's steps wait for the person whether or not the Lead is on, so their table is here either way. */}
    <PluginStepSettings />
  </>
}
