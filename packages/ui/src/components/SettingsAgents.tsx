import { slotForCategory } from '../lib/composer-slots'
import { rolesThatCouldUseRuntime } from '../lib/agents'
import { useNewSessionDefaults } from '../lib/use-new-session-defaults'
import { CheckIcon } from './Icons'
import { DestinationBar, useDestinationActive } from '../panels/destination-page'
import { PageExplanation, PageControls, PageOptions, MenuItem, MenuNote, Toolbar, SettingsBack } from '../design'
import { AgentAwayRow } from './AgentAwayRow'
import { CARRY_ON_ROWS } from './SettingsCarryOn'
import { AgentHistory } from './History'
import { RuntimeResources } from './RuntimeResources'
import { RuntimeFace } from './RuntimeFace'
import { AccountNameDialog } from './AccountNameDialog'
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'

import type {
  Account,
  AcpRegistryAgentInfo,
  AcpRegistryCatalogInfo,
  AgentTemplateInfo,
  ConfigOption,
  InstallInfo,
  OptionValue,
  PlanRead,
  RateLimits,
  RuntimeHealth,
  RuntimeId,
  RuntimeInfo,
  UsageReport,
  UsageWindow,
} from '@harnessdesk/protocol'

import {
  accountIdentity,
  accountPlan,
  agentGroups,
  agentKey,
  accountKey,
  accountName,
  credentialHome,
  prefsForUsage,
  TINTS,
  tintOf,
  runtimeTint,
  runtimeAccountBadge,
  type Tint,
} from '../lib/accounts'
import {
  registryAddLabel,
  registryMatches,
  registryOrder,
  registrySentence,
} from '../lib/acp-registry'
import { describeLimits, hostLimits, retainedLimits, formatReset } from '../lib/limits'
import { describeHostReport, formatResetCountdown, pacingNote, usageAskedOf, workingAccount } from '../lib/usage'
import { accountHasCompletedTurn } from '../lib/account-turn-proof'
import { accountsOnRuntime, isBlocking, namesItsAccount, READINESS_LABEL, readinessOf, staleReading, statedLimitUntil, unavailableReadiness, worstReadiness, type Readiness } from '../lib/readiness'
import { splitHealth, type Unavailable } from '../lib/health'
import { shortPath } from '../lib/paths'
import { newestRead } from '../lib/newest-read'
import { onWindowReturn } from '../lib/window-return'
import { withCount } from '../lib/with-count'
import { Prose } from './Prose'
import { carryOnFor, trackedUsage, useFirstNote } from '@harnessdesk/protocol'
import { bindingLane, describeLane, describeLaneReset, isBlocked, planLabel as usagePlanLabel, remainingOf } from '../lib/usage'
import { usageAccount } from '../lib/usage-alerts'
import { Card as UsageCard } from './usage/shared'
import { firstInPool, inPoolOrder, isPaced, movedInPool } from '../lib/account-pool'
import { describeUpdate, describeVersion } from '../lib/versions'
import { copyReason, describeCopy, describeFallback, installSummary, standingChip, pinHolds } from '../lib/installs'
import { useSnapshot, useStore } from '../state/context'
import { HostTimeProvider, useHostTime } from '../state/host-time-context'
import type { HostTimeInterval } from '../lib/host-clock'
import { defaultRuntimeOf, type AppSnapshot, type AppStore } from '../state/store'
import { RuntimeMark } from './RuntimeBrandIcons'
import {
  AgentIcon,
  PlusIcon,
  SignInIcon,
  SignOutIcon,
} from './Icons'
import {
  AccountMark,
  RingChoices,
  IconTile,
  InlineParts,
  DescLines,
  DescLine,
  SettingsRowMenu,
  Button,
  Banner,
  Card,
  CardViewport,
  Chip,
  CodeText,
  InlineCommand,
  Field,
  FormStack,
  Input,
  Note,
  Search,
  NativeSelect,
  Textarea,
  PlanCard,
  UsageMeterRow,
  Row,
  RowButton,
  RowValue,
  Rows,
  Section,
  SectionHead,
  SummaryItem,
  SummaryList,
  Switch,
  Text,
} from '../design'
import { useOptionConfirm } from './OptionConfirm'
import { Dialog, ConfirmDialog, EmptyState, DashboardAccounts } from '../design'

/**
 * Runtimes — the agent programs HarnessDesk starts — and the accounts under them.
 *
 * The account is the unit. An agent is the runtime that account speaks
 * through, so the page is a list of agents each holding its accounts, and
 * opening one of either replaces the page rather than floating a sheet over
 * it — detail is never a dialog here.
 */

export type RuntimeSettingsView = View
type View =
  | { readonly kind: 'list' }
  | { readonly kind: 'add' }
  | { readonly kind: 'agent'; readonly runtime: RuntimeId }
  | { readonly kind: 'account'; readonly runtime: RuntimeId; readonly key: string }

/** The agent list's slice of the snapshot — everything these helpers read. */
type AgentsView = Pick<
  AppSnapshot,
  'accountsByRuntime' | 'accountPrefs' | 'healthByRuntime' | 'usage'
> & Partial<Pick<AppSnapshot, 'sessions'>>

/**
 * Whether a turn sent to this agent right now would start — over every
 * account it holds, not just the first.
 *
 * The worst answer wins, so an agent whose second account is out of credit
 * does not report itself ready. Two cases the plain `readinessOf` cannot see
 * from one runtime: a gateway account has no vendor account under it and is
 * complete the moment it exists, and a slot added but never signed into is an
 * unfinished extra rather than a claim that the whole agent needs signing in
 * — it only speaks when no sibling has an account at all.
 */
export const agentReadiness = (
  siblings: readonly RuntimeInfo[],
  view: AgentsView,
  interval?: HostTimeInterval | null,
  now: number = Date.now(),
): Readiness => {
  const reading = signedInReadiness(siblings, view, interval, now)
  // A limit a failed turn stated, on a sibling with no usage reading, holds until its reset (#2317). It ranks
  // as `limit` does in `worstReadiness`: below a broken agent or a sign-in, above everything else.
  const stated = siblings.some((entry) =>
    statedLimitUntil(view.sessions, entry.id, view.usage, now, accountsOnRuntime(view.accountsByRuntime[entry.id], view.usage, entry.id)) !== null)
  return stated ? worstReadiness([reading, 'limit']) : reading
}

const signedInReadiness = (
  siblings: readonly RuntimeInfo[],
  view: AgentsView,
  interval: HostTimeInterval | null | undefined,
  now: number,
): Readiness => {
  const answered = siblings
    .map((entry): Readiness | null => {
      const health = view.healthByRuntime[entry.id] ?? null
      if (health?.state === 'unavailable') return unavailableReadiness(health)
      if (entry.slot?.gateway) return 'ready'
      const status = view.accountsByRuntime[entry.id] ?? null
      if ((status?.accounts.length ?? 0) === 0) return null
      const usage = view.usage.filter((report) => report.runtime === entry.id)
      const completedTurn = accountHasCompletedTurn(view, entry.id)
      const readiness = readinessOf({ registered: true, health, account: status, usage, completedTurn })
      const selected = workingAccount(usage)
      return interval !== undefined && selected
        ? staleReading(readiness, describeHostReport(selected, interval).stale, completedTurn || namesItsAccount(view, entry.id, now))
        : readiness
    })
    .filter((state): state is Readiness => state !== null)
  if (answered.length > 0) {
    const worst = worstReadiness(answered)
    return interval !== undefined && worst === 'ready' && answered.includes('unknown') ? 'unknown' : worst
  }
  // Nothing signed in anywhere — or not yet known which. An agent that runs
  // without an account is ready like that; one still waiting on any sibling's
  // `runtime/account` has not said it needs a credential, only that it has
  // not answered; every other one is waiting on one.
  const relevant = siblings.filter((entry) => entry.capabilities.account)
  if (relevant.length === 0) return 'ready'
  // A reply that came back says what an unanswered account read cannot.
  if (!relevant.every((entry) => view.accountsByRuntime[entry.id] !== undefined)) {
    return relevant.some((entry) => accountHasCompletedTurn(view, entry.id)) ? 'ready' : 'unknown'
  }
  // An agent nobody has asked yet has not said it is signed out, and only a
  // session can ask it — so it reads as `readinessOf` reads it (#1759).
  // One whose provider needs no sign-in is not waiting for one either.
  return relevant.some((entry) => view.accountsByRuntime[entry.id]?.unchecked || view.accountsByRuntime[entry.id]?.signInNotRequired) ? 'ready' : 'signin'
}

/**
 * What the "Default" chip says, wherever it is drawn.
 *
 * The chip means "new sessions run as this", so the only state worth wearing
 * is the one the rest of the app answers with: would a turn sent right now
 * start. That was derived three ways — the agent's full readiness in the list
 * header, and `unavailable → broken, else ready` on each of the two detail
 * pages the header links to. Health alone cannot see a missing credential or
 * a spent plan window, so a default that was signed out read "needs sign-in"
 * in the list and green on its own page, and one at its limit read green on
 * both pages while the list said otherwise (#131).
 *
 * One derivation now, and it is the list's: `agentReadiness` over every
 * account the agent holds. `siblings` is looked up rather than passed because
 * the detail pages are reached by id and hold one runtime, not the group.
 */
export const defaultChipState = (info: RuntimeInfo, snapshot: AppSnapshot, interval?: HostTimeInterval | null): Readiness => {
  const group = agentGroups(snapshot.runtimes).find((entry) => agentKey(entry.info) === agentKey(info))
  return agentReadiness(group?.siblings ?? [info], snapshot, interval)
}

/**
 * Whether typed text finds this agent.
 *
 * The field says "agents or accounts" and means it: the nickname you gave an
 * account, the address behind it, the plan it is on and the endpoint a
 * gateway points at are all findable, because those are the words someone
 * looking for one account among ten actually remembers.
 */
export const agentMatches = (
  siblings: readonly RuntimeInfo[],
  view: AgentsView,
  needle: string,
): boolean => {
  if (!needle) return true
  const words: (string | null | undefined)[] = []
  for (const entry of siblings) {
    words.push(entry.presentation.name, entry.presentation.alias, entry.presentation.tagline, entry.name)
    words.push(entry.slot?.gateway?.name, entry.slot?.gateway?.endpoint)
    for (const account of view.accountsByRuntime[entry.id]?.accounts ?? []) {
      words.push(account.label, account.email, account.planType, account.planLabel)
      words.push(accountName(account, view.accountPrefs[accountKey(entry.id, account)]))
    }
  }
  return words.some((word) => (word ?? '').toLowerCase().includes(needle))
}

/**
 * An account's usage: whether it is blocked, the windows it draws on, and the
 * prepaid balance that outlasts them. `describeLimits` worked the balance out
 * since #85 and nothing showed it but the Usage window, so a zero balance, the
 * reading #85 was about, was visible in one place only (#182).
 */
export const UsageSection = ({ limits, name }: { limits: RateLimits | null; name: string }) => {
  const hostTime = useHostTime()
  const qualified = hostTime === undefined ? describeLimits(limits) : hostLimits(limits, hostTime)
  const view = hostTime === undefined ? qualified : qualified ?? retainedLimits(limits, limits?.fetchedAt ?? 0)
  const upper = hostTime ? describeLimits(limits, hostTime.upperMs) : null
  const blocked = hostTime === undefined ? qualified?.blocked : qualified && JSON.stringify(qualified.blocked) === JSON.stringify(upper?.blocked) ? qualified.blocked : null
  return (
    <>
      <SectionHead level="label" name="Usage" />
      {hostTime !== undefined && !qualified && view && <Text role="meta">Usage not current</Text>}
      {blocked && (
        <Text role="muted" as="p" tone="danger" >
          {blocked.title} — {blocked.detail}
        </Text>
      )}
      {/* One card: the windows and the balance are one section's rows. Two
          cards under one heading read as a second section that forgot its
          name (review of #216). Each window is a row of it, as the balance
          is — the name, when it refills, and the meter with its figure at the
          row's end — so the windows' meters line up in one column. */}
      {view && (view.windows.length > 0 || view.credits) ? (
        <Rows>
          {view.windows.map((window) => (
            <UsageMeter key={window.label} window={window} verified={hostTime === undefined || Boolean(qualified)} />
          ))}
          {view.credits && (
            <Row
              title="Credits"
              desc="What this account can still spend once a window runs out."
              control={
                /* In the tone describeLimits grades it, as the meters are. A
                   zero is the reading #85 was about, and the row vocabulary's
                   dimmest ink drew it fainter than a window's name. */
                <Text role="muted" numeric tone={view.credits.tone === 'bad' ? 'danger' : undefined}>
                  {view.credits.label}
                </Text>
              }
            />
          )}
        </Rows>
      ) : (
        <Rows>
          <EmptyState variant="row" title="Nothing to read yet" description={`${name} has not written any usage down on this Mac.`} />
        </Rows>
      )}
    </>
  )
}

/**
 * One rolling allowance as a row of the usage card: its name, when it refills,
 * and a meter of what is left.
 *
 * The meter is the app's one remaining-budget meter (`Progress` measuring
 * what is left), so it fills with what is LEFT and grades itself the way the
 * Dashboard's and the plan strip's do — neutral while there is room, amber
 * under a fifth, red when spent. The figure is said, not implied: a bare
 * "48%" reads as spent to half the people who see it.
 */
export const UsageMeter = ({ window, verified = true }: { window: UsageWindow; verified?: boolean }) => {
  const remaining = Math.max(0, Math.round(100 - window.usedPercent))
  const hostTime = useHostTime()
  const now = hostTime?.lowerMs ?? Date.now()
  const lower = window.resetsAt === null ? '—' : formatResetCountdown(window.resetsAt - now)
  const upper = window.resetsAt === null || !hostTime ? null : formatResetCountdown(window.resetsAt - hostTime.upperMs)
  const valid = verified && (hostTime === undefined || (hostTime !== null && window.resetsAt !== null && window.resetsAt > hostTime.upperMs && lower === upper))
  const title = valid && window.resetsAt !== null && (hostTime === undefined || (hostTime && formatReset(window.resetsAt, hostTime.lowerMs) === formatReset(window.resetsAt, hostTime.upperMs)))
    ? `resets ${formatReset(window.resetsAt, now)}` : undefined
  return <Row title={<UsageMeterRow name={window.label} percent={remaining} countdown={valid ? lower : '—'} countdownTitle={title} label={`${window.label} remaining`} standalone />} />
}

/**
 * The store wiring around `PlanCard` (`design/patterns/PlanCard.tsx`): asks
 * the host for this account's own stored entry and matching suggestion
 * (`usage/plan/read`, keyed on `{ runtime, account }` — never a runtime's
 * single cached report, which only ever remembers one account, BLOCKING 3),
 * writes through `store.setPlan`, and re-asks after every write since
 * `usage/plan/read` has no push of its own. `report` is only this account's
 * own plan string, when this exact account produced a report — used to pick
 * the matching suggestion server-side, never to read `billing` (BLOCKING 3).
 */
export const PlanSection = ({
  runtime,
  account,
  report,
  isKey,
}: {
  runtime: RuntimeId
  account: string
  report: UsageReport | undefined
  isKey: boolean
}) => {
  const destinationActive = useDestinationActive()

  const store = useStore()
  const [state, setState] = useState<PlanRead | null>(null)

  const generation = useRef(0)
  const activeRead = useRef(destinationActive)
  activeRead.current = destinationActive
  const lifetime=useRef(0),wasActive=useRef(destinationActive)
  if(wasActive.current!==destinationActive){wasActive.current=destinationActive;lifetime.current++}
  useEffect(()=>{activeRead.current=destinationActive;return()=>{activeRead.current=false;lifetime.current++}},[])
  const load = useCallback(async (): Promise<void> => {
    if (!activeRead.current) return
    const epoch = ++generation.current
    const read = await store.readPlan({ runtime, account, plan: report?.plan ?? null })
    if (activeRead.current && generation.current === epoch) setState(read)
  }, [store, runtime, account, report?.plan])
  useEffect(() => {
    if (destinationActive) void load().catch(() => undefined)
    return () => { generation.current++ }
  }, [destinationActive, load])

  if (!account) return null

  const budget = state?.entry?.budget ?? null
  const showBudget = isKey || (report?.billing?.kinds.includes('metered') ?? false) || budget !== null

  return (
    <PlanCard active={destinationActive}
      entry={state?.entry ?? null}
      suggestion={state?.suggestion ?? null}
      refusal={state?.refusal ?? null}
      showBudget={showBudget}
      onSetFee={async (amount, currency, period) => {
        const owner=lifetime.current
        await store.setPlan({ runtime, account, fee: { amount, currency, period } })
        if (activeRead.current && lifetime.current===owner) await load()
      }}
      onClearFee={async () => {
        const owner=lifetime.current
        await store.setPlan({ runtime, account, fee: null })
        if (activeRead.current && lifetime.current===owner) await load()
      }}
      onSetBudget={async (amount, currency) => {
        const owner=lifetime.current
        await store.setPlan({ runtime, account, budget: { amount, currency } })
        if (activeRead.current && lifetime.current===owner) await load()
      }}
      onClearBudget={async () => {
        const owner=lifetime.current
        await store.setPlan({ runtime, account, budget: null })
        if (activeRead.current && lifetime.current===owner) await load()
      }}
    />
  )
}

/** The select's value for an agent that sets no rule of its own and follows the desk's. */
const FOLLOW_DESK = 'desk'

/** The account's own colour, as five circles wearing the agent's mark. */
const RingPicker = ({
  info,
  value,
  onChange,
}: {
  info: RuntimeInfo
  value: Tint
  onChange: (tint: Tint) => void
}) => <RingChoices value={value} values={TINTS} mark={<RuntimeMark runtime={info} size={14} />} change={onChange} />

/**
 * Why an agent will not start, in three parts rather than one paragraph.
 *
 * The sentence naming what happened, then the agent's own output with its
 * line breaks kept — a validator reports one finding per line and collapsing
 * that into prose is what made this unreadable — then the repair. The block
 * scrolls rather than growing: an agent having a bad day must not push the
 * nine below it off the screen.
 *
 * There is no state marker here. The block is the state; a red dot floating
 * beside six lines of it was pointing at something already said.
 *
 * It is a row of the card it stands in: the sentence is the row's title and
 * the output and the repair are its description, whole rather than clamped.
 */
const HealthBlock = ({ health }: { health: Unavailable }) => {
  const { lead, detail, remediation } = splitHealth(health)
  return (
    <Row
      title={<Prose text={lead} />}
      {...(detail || remediation
        ? {
            desc: (
              <FormStack>
                {/* Bounded, as a panel's code block is: the card keeps its
                    corners while the lines scroll inside it. */}
                {detail && (
                  <Card variant="flush" radius="sm">
                    <CardViewport size="lines" maxHeight={170}>
                      <CodeText as="pre" block ground="muted">
                        {detail}
                      </CodeText>
                    </CardViewport>
                  </Card>
                )}
                {remediation && (
                  <span>
                    <Prose text={remediation} />
                  </span>
                )}
              </FormStack>
            ),
          }
        : {})}
    />
  )
}

/* --- the list ------------------------------------------------------------ */

/**
 * One agent on the list, as one line: its mark, its name and build, who it is
 * signed in as — the fact a person scans this list for — and at the end only
 * what is not fine. A signed-out agent carries its Sign in there, because
 * that is the one thing anyone opens it to do; the whole line opens its page.
 *
 * The account count and the sign-in method used to ride on every row: "1
 * account" nine times is one fact said nine times, and a method is the
 * agent's definition, which its page and Sign in show where it is chosen.
 */
/**
 * What one account has left, as its own row on the agent's page and its own
 * line on the list both say it. What is left is the account's binding window
 * — the tightest of the *account-wide* lanes, which is what `bindingLane`
 * picks. Taking the tightest of every lane instead read `0% left` beside a
 * row with no limit mark, because a spent model-scoped week is the tightest
 * lane and is not the account's figure. Rounded the way `describeLane`
 * rounds, so this and the Dashboard cannot disagree about the same account.
 */
const accountStanding = (entry: RuntimeInfo, account: Account, snapshot: AppSnapshot, interval: HostTimeInterval | null) => {
  const key = accountKey(entry.id, account)
  const own = snapshot.usage.filter((report) => report.runtime === entry.id)
  // A report that names no matching account is this account's only when the
  // runtime has no other: two identities one runtime reports (an agent
  // identity and its key) never borrow each other's figures.
  const single = (snapshot.accountsByRuntime[entry.id]?.accounts.length ?? 0) <= 1
  const report = own.find((item) => usageAccount(item) === account.label.trim()) ?? (single ? own[0] : undefined)
  const binding = report ? bindingLane(report.lanes, snapshot.accountPrefs[key]) : null
  const remaining = binding === null ? null : remainingOf(binding)
  const view = report ? describeHostReport(report, interval, { maxLanes: report.lanes.length, preference: snapshot.accountPrefs[key] }) : null
  // An old reading is never drawn as current, whatever the account has done.
  // What it says about the account is another matter: one that has completed
  // a turn here signed a request and was answered, and one the agent has just
  // named is signed in, so neither is "Unverified".
  const stale = view?.stale === true
  const unverified = stale && !accountHasCompletedTurn(snapshot, entry.id) && !namesItsAccount(snapshot, entry.id)
  const lane = binding ? view?.all.find(item => item.id === binding.id) : null
  return {
    key,
    report,
    unverified,
    /* Said in its own words for an account that is known to work: it is the
       usage figures that are old, not the account that is in doubt. */
    usageOld: stale && !unverified,
    blocked: report && !stale ? isBlocked(report) : false,
    left: remaining === null ? null : Math.round(remaining),
    reset: lane && !stale ? describeLaneReset(lane) : '',
  }
}

const hostUseFirst = (report: UsageReport, interval: HostTimeInterval | null) => {
  if (!interval || describeHostReport(report, interval).stale) return null
  const lower = useFirstNote(report, interval.lowerMs)
  const upper = useFirstNote(report, interval.upperMs)
  return lower && JSON.stringify(lower) === JSON.stringify(upper) &&
    formatReset(lower.resetsAt, interval.lowerMs) === formatReset(lower.resetsAt, interval.upperMs) ? lower : null
}

/**
 * The address under an account's name, unless the person asked for names
 * only (Settings › General) — then nothing, and the address waits for a
 * hover on the agent's own page.
 */
export const shownIdentity = (account: Account, snapshot: Pick<AppSnapshot, 'hideAccountAddresses'>): string | null =>
  snapshot.hideAccountAddresses ? null : account.email ?? account.label

const AgentRow = ({
  info,
  siblings,
  state,
  query,
  now,
  onOpen,
  onSignIn,
  rowRef,
}: {
  info: RuntimeInfo
  siblings: readonly RuntimeInfo[]
  /** Whether a turn sent to this agent would start — see `agentReadiness`. */
  state: Readiness
  /** The page's search, lowercased; its hit leads the account line. */
  query: string
  now: number
  onOpen: () => void
  onSignIn: (runtime: RuntimeId) => void
  rowRef?: (row: HTMLButtonElement | null) => void
}) => {
  const store = useStore()
  const snapshot = useSnapshot()
  const hostTime = store.hostTime?.() ?? null
  const status = snapshot.accountsByRuntime[info.id]
  const build = describeVersion(info)?.replace(`${info.presentation.name} `, '') ?? null
  const ordered = inPoolOrder(siblings, snapshot.accountPools[agentKey(info)], { reports: snapshot.usage, now: Date.now() })
  const accounts = ordered.flatMap((entry) =>
    (snapshot.accountsByRuntime[entry.id]?.accounts ?? []).map((account) => ({ entry, account })),
  )
  const gateways = ordered.filter((entry) => entry.slot?.gateway)
  /* One account says who it is in one line, as the whole address: on a list
     of agents the address is what tells two of them apart, and a nickname you
     gave it wins. An agent that cannot say who it is signed in as says only
     that it is. Two or more are each named on a line of their own — "the
     first and 1 more" hid exactly the account a person had come to find, and
     which one is spent — in the order new sessions use them. */
  const single = accounts.length + gateways.length === 1
  const first = accounts[0]
  const who = !single
    ? null
    : first
      ? (snapshot.accountPrefs[accountKey(first.entry.id, first.account)]?.nickname?.trim()
          ? accountName(first.account, snapshot.accountPrefs[accountKey(first.entry.id, first.account)], undefined, snapshot.hideAccountAddresses)
          : null) ||
        (first.account.anonymous ? 'Signed in' : shownIdentity(first.account, snapshot) ?? accountName(first.account, undefined, info.presentation.name, snapshot.hideAccountAddresses))
      : gateways[0]!.slot!.gateway!.name
  // One queue in the pool's order, gateways in their places, as the account
  // page draws it.
  const queue = ordered.flatMap((entry): { entry: RuntimeInfo; account: Account | null }[] =>
    entry.slot?.gateway ? [{ entry, account: null }] : accounts.filter((row) => row.entry === entry),
  )
  const lines = accounts.length + gateways.length > 1 ? (
    <DescLines>
      {queue.map(({ entry, account }) => {
        if (account === null) {
          return (
            <DescLine key={entry.id} name={entry.slot?.gateway?.name ?? entry.name}>
              {defaultRuntimeOf(snapshot) === entry.id && <Text role="meta" ink="muted">Default</Text>}
              <Text role="meta" ink="muted">Gateway</Text>
            </DescLine>
          )
        }
        const { key, blocked, left, reset, unverified, usageOld } = accountStanding(entry, account, snapshot, hostTime)
        const name = accountName(account, snapshot.accountPrefs[key], entry.presentation.name, snapshot.hideAccountAddresses)
        const identity = shownIdentity(account, snapshot)
        const hit = query !== '' && `${name} ${identity ?? ''}`.toLowerCase().includes(query)
        return (
          <DescLine
            key={key}
            mark={<AccountMark size="dot" aria-hidden="true" data-tint={tintOf(key, snapshot.accountPrefs)}>{null}</AccountMark>}
            name={hit ? <Text role="meta" ink="primary">{name}</Text> : name}
            {...(identity && identity !== name ? { title: identity } : {})}
          >
            {defaultRuntimeOf(snapshot) === entry.id && <Text role="meta" ink="muted">Default</Text>}
            {accountPlan(account) && <Text role="meta" ink="muted">{accountPlan(account)}</Text>}
            {blocked ? (
              <Text role="meta" tone="warning">{READINESS_LABEL.limit}</Text>
            ) : left !== null ? (
              <Text role="meta" ink="muted" numeric>{left}% left</Text>
            ) : null}
            {unverified && <Text role="meta" ink="muted">Unverified</Text>}
            {usageOld && <Text role="meta" ink="muted">Usage not current</Text>}
            {reset && <Text role="meta" ink="muted">{reset}</Text>}
          </DescLine>
        )
      })}
    </DescLines>
  ) : null
  const canSignIn = info.capabilities.account && (status?.signInMethods ?? []).some((method) => method.flow !== 'external')
  // A key has to be typed somewhere, so those methods hand off to the sign-in
  // page instead of being started from a button with nowhere to type.
  const needsField = (status?.signInMethods ?? []).every(
    (method) => method.flow === 'apiKey' || method.flow === 'external',
  )
  const waiting = snapshot.logins[info.id]?.outcome.type === 'pending'
  const signIn = state === 'signin' && canSignIn
  const failure = siblings.map(entry => snapshot.healthByRuntime[entry.id])
    .find((health): health is Unavailable => health?.state === 'unavailable')
  return (
    <RowButton
      ref={rowRef}
      data-slot="agent-row"
      onClick={onOpen}
      kind="record"
      face={<RuntimeFace runtime={info} />}
      title={
        <span data-slot="runtime-name" title={info.presentation.name}>{info.presentation.name}</span>
      }
      titleChip={(info.presentation.alias || build || siblings.some((entry) => entry.id === defaultRuntimeOf(snapshot))) && <InlineParts>
        {info.presentation.alias && <Chip tone="neutral" size="sm" title={`Also known as ${info.presentation.alias}`}>{info.presentation.alias}</Chip>}
        {build && <Text role="muted" ink="muted" numeric data-runtime-version="">{build}</Text>}
        {siblings.some((entry) => entry.id === defaultRuntimeOf(snapshot)) && <Chip tone="neutral" size="sm">Default</Chip>}
      </InlineParts>}
      desc={failure ? <Prose text={splitHealth(failure).lead} /> : lines ?? who ?? (state === 'signin' ? 'Signed out' : undefined)}
      truncateDesc={!failure && !lines}
      control={state === 'limit' || state === 'broken' || state === 'missing' ? <Chip state={state} /> : undefined}
      {...(signIn
        ? {
            action: (
              <Button
                size="sm"
                variant="outline"
                disabled={waiting}
                onClick={() => (needsField ? onSignIn(info.id) : void store.signInAgent(info.id))}
              >
                <SignInIcon size={13} />
                {waiting ? 'Waiting…' : 'Sign in'}
              </Button>
            ),
          }
        : {})}
    />
  )
}

/**
 * The accounts an agent holds, on its own page: each one, the gateways that
 * bill it elsewhere, the slots added and never signed into, and the ways to
 * add another. This was a fold under every row of the list, which made the
 * list a page of cards; the list now says who each agent is signed in as, in
 * a line, and this is where they are managed.
 */
const AgentAccounts = ({
  info,
  siblings,
  state,
  now,
  onOpenAccount,
  onSignIn,
}: {
  info: RuntimeInfo
  /**
   * Every runtime that is this same agent, `info` first. An agent whose CLI
   * keeps one credential gets a second account by running a second time over
   * a credential home of its own, so "the accounts of this agent" and "the
   * runtimes of this agent" are the same list.
   */
  siblings: readonly RuntimeInfo[]
  /** Whether a turn sent to this agent would start — see `agentReadiness`. */
  state: Readiness
  now: number
  onOpenAccount: (runtime: RuntimeId, key: string) => void
  onSignIn: (runtime: RuntimeId) => void
}) => {
  const destinationActive = useDestinationActive()
  const capture=useActiveLifetime(destinationActive)

  const store = useStore()
  const snapshot = useSnapshot()
  const hostTime = store.hostTime?.() ?? null
  const [namingAccount, setNamingAccount] = useState(false)
  const [addingGateway, setAddingGateway] = useState(false)
  const [adding, setAdding] = useState(false)
  // An unanswered extra may be signed in already, and removing it signs it
  // out and forgets its credential home — so it asks first, as an answered
  // account's removal does on its own page.
  const [removing, setRemoving] = useState<RuntimeInfo | null>(null)
  const [checking, setChecking] = useState<RuntimeId | null>(null)
  const status = snapshot.accountsByRuntime[info.id]
  const agent = agentKey(info)
  const pool = snapshot.accountPools[agent]
  // The pools are read again on each visit: an "Always do this for <agent>"
  // the host wrote from a card elsewhere would otherwise be undone by the
  // next order change here, which writes the whole map. Until a read has
  // been applied, nothing on this page writes the pools — a move made
  // against the old map would write it back over the rule the read is
  // bringing. One that could not be read stays held, and says so.
  const [pools, setPools] = useState<'reading' | 'read' | 'unread'>('reading')
  const poolsRead = useRef(0)
  useEffect(() => {
    if (!destinationActive) return
    const read = ++poolsRead.current
    setPools('reading')
    void store.readCarryOnRules().then((applied) => {
      if (read === poolsRead.current) setPools(applied ? 'read' : 'unread')
    }, () => {
      if (read === poolsRead.current) setPools('unread')
    })
  }, [destinationActive, store])
  const poolsReading = pools !== 'read'
  // In the order new sessions use them, so the list is the queue.
  const queue = inPoolOrder(siblings, pool, { reports: snapshot.usage, now: Date.now() })
  const order = queue.map((entry) => entry.id)
  // One flat list of rows across the agent's runtimes, each row remembering
  // which runtime it belongs to — that is what a sign-out or a removal needs.
  const rows = queue.flatMap((entry) =>
    (snapshot.accountsByRuntime[entry.id]?.accounts ?? []).map((account) => ({ entry, account })),
  )
  // A gateway account never signs in, so it has no vendor account to list and
  // would otherwise fall into `empties` and be offered a sign-in it does not
  // want. It is complete the moment it exists; it gets a row of its own.
  const gateways = queue.filter((entry) => entry.slot?.gateway)
  // The queue as it is drawn: signed-in accounts and gateways, one list in
  // pool order. A move acts on this list, so a step up is a step up on
  // screen; runtimes not drawn here keep their places behind it.
  const listed = queue.filter((entry) => entry.slot?.gateway || rows.some((row) => row.entry === entry))
  const listedOrder = listed.map((entry) => entry.id)
  // An order means something only once there is a second runtime to run on.
  // Two identities one runtime reports (an agent identity and its key) are
  // one place in the queue, not two.
  const ordered = listed.length > 1
  // With the soonest-reset order on, the usage reports set the order, so a
  // move by hand would change nothing and is not offered.
  const paced = isPaced(pool)
  const movesFor = (runtime: RuntimeId) => {
    if (poolsReading) return {}
    const at = listedOrder.indexOf(runtime)
    const move = (delta: number) => () => store.setAccountPool(agent, {
      order: [...movedInPool(listedOrder, runtime, delta), ...order.filter((id) => !listedOrder.includes(id))],
    })
    return { ...(at > 0 ? { up: move(-1) } : {}), ...(at < listedOrder.length - 1 ? { down: move(1) } : {}) }
  }
  // An extra slot is only "waiting to be signed in" once it has answered
  // with no account. One that has not answered yet (#986) may be signed in
  // already, so it gets a neutral row of its own rather than that claim.
  const extras = siblings.filter((entry) => entry !== info && !entry.slot?.gateway)
  const empties = extras.filter((entry) => {
    const answer = snapshot.accountsByRuntime[entry.id]
    return answer !== undefined && !answer.unchecked && answer.accounts.length === 0
  })
  const pending = extras.filter((entry) => snapshot.accountsByRuntime[entry.id] === undefined || snapshot.accountsByRuntime[entry.id]?.unchecked)
  // The ones still expected to answer: an account that could not start will
  // not, and its own row already says "Unavailable" (#1038).
  const answering = pending.filter((entry) => snapshot.healthByRuntime[entry.id]?.state !== 'unavailable')
  const canSignIn = (status?.signInMethods ?? []).some((method) => method.flow !== 'external')
  // A key has to be typed somewhere, so those methods hand off to the sign-in
  // page instead of being started from a button with nowhere to type.
  const needsField = (status?.signInMethods ?? []).every(
    (method) => method.flow === 'apiKey' || method.flow === 'external',
  )
  const health = snapshot.healthByRuntime[info.id] ?? null

  /**
   * Making the account and signing into it, in that order.
   *
   * An agent that can hold several gets a fresh credential home first, so the
   * browser flow lands beside the existing account instead of on top of it.
   * One that cannot falls back to the old behaviour, which its own tooltip
   * has always described honestly.
   */
  const addAccount = async (name?: string): Promise<void> => {
    const owns=capture()
    if (!info.slot?.canAdd) {
      if (needsField) onSignIn(info.id)
      else await store.signInAgent(info.id)
      return
    }
    // Held for the whole of it, not just the add. `runtime/account/add` now
    // waits for the new account to be able to answer before it hands the id
    // back — a fifth of a second usually, and up to the host's start deadline
    // when an agent is wedged — which is exactly the interval in which a
    // person presses again because nothing happened. Two presses are two
    // slots: `AccountSlots.add` is unconditional, so each one is another
    // credential home, another process and another row, and the orphan is
    // only swept up at the next launch.
    if (adding) return
    setAdding(true)
    try {
      const added = await store.addAccount(info.id, name)
      if (!added) return
      setNamingAccount(false)
      if (needsField) { if (owns()) onSignIn(added) }
      else await store.signInAgent(added)
    } finally {
      setAdding(false)
    }
  }
  useEffect(() => { if (!destinationActive) { setNamingAccount(false); setAddingGateway(false); setAdding(false); setRemoving(null) } }, [destinationActive])

  return (
    <>
      {/* The ways to add another stand in the section's head, where a card's
          own actions stand on a page, rather than in a bar under the list. */}
      <SectionHead level="label"
        name="Accounts"
        action={
          info.slot?.canAdd || (rows.length > 0 && info.capabilities.account && canSignIn) ? (
            <>
              {info.capabilities.account && canSignIn && (
                <Button
                  size="sm"
                  variant="outline"
                  title={
                    info.slot?.canAdd
                      ? info.slot.ownSessions
                        ? `A new ${info.presentation.name} account gets a folder of its own, with its own conversations.`
                        : `${info.presentation.name} keeps one credential per home, so a new account gets a home of its own. Its sessions stay shared with this one.`
                      : /* Said out loud rather than discovered: most CLIs keep one
                           credential file, so a second sign-in replaces the first. */
                        `${info.presentation.name} keeps one credential, so signing in again replaces this one.`
                  }
                  disabled={adding}
                  onClick={() => { if (info.slot?.canAdd && info.slot.asksName) setNamingAccount(true); else void addAccount() }}
                >
                  <PlusIcon size={13} />
                  {adding ? 'Adding…' : 'Add account'}
                </Button>
              )}
              {/* Offered even with no plan account signed in: paying your own way
                  is a first-class way to run this agent, not a fallback. */}
              {info.slot?.gateways && (
                <Button
                  size="sm"
                  variant="outline"
                  title={`Run ${info.presentation.name} against your own endpoint — an API key or a gateway — instead of the plan it signs into.`}
                  onClick={() => setAddingGateway(true)}
                >
                  <PlusIcon size={13} />
                  Add gateway account…
                </Button>
              )}
            </>
          ) : undefined
        }
      />
      <Rows>
        {listed.flatMap((entry): { entry: RuntimeInfo; account: Account | null }[] => (entry.slot?.gateway ? [{ entry, account: null }] : rows.filter((row) => row.entry === entry))).map(({ entry, account }) => {
          // An account of this same agent, on the user's own endpoint. Same
          // models, same everything — the bill is what moved, so the row says
          // where it goes and nothing about signing in.
          if (account === null) {
            return (
              <Row
                key={entry.id}
                kind="record"
                face={<IconTile shape="face"><AgentIcon size={16} /></IconTile>}
                title={entry.slot?.gateway?.name}
                titleChip={
                  entry.id === defaultRuntimeOf(snapshot) && ordered
                    ? <InlineParts><Chip tone="neutral" size="sm">Gateway</Chip><Chip tone="neutral" size="sm">Default</Chip></InlineParts>
                    : <Chip tone="neutral" size="sm">Gateway</Chip>
                }
                desc={entry.slot?.gateway?.endpoint}
                truncateDesc
                control={
                  <SettingsRowMenu
                    location={shortPath(entry.slot?.home ?? entry.id, snapshot.home)}
                    name={entry.slot?.gateway?.name ?? 'Gateway'}
                    label="Remove"
                    onRemove={() => void store.removeAccount(entry.id)}
                    {...(ordered ? { moves: movesFor(entry.id) } : {})}
                  />
                }
              />
            )
          }
          const { key, blocked, left, report, reset, unverified, usageOld } = accountStanding(entry, account, snapshot, hostTime)
          const useFirst = report ? hostUseFirst(report, hostTime) : null
          const name = accountName(account, snapshot.accountPrefs[key], entry.presentation.name, snapshot.hideAccountAddresses)
          const identity = shownIdentity(account, snapshot)
          return (
            <RowButton
              key={key}
              onClick={() => onOpenAccount(entry.id, key)}
              {...(ordered && !paced ? {
                action: (
                  <SettingsRowMenu
                    name={name}
                    moves={movesFor(entry.id)}
                  />
                ),
              } : {})}
              kind="record"
              face={
                <AccountMark size="row" data-tint={tintOf(key, snapshot.accountPrefs)} badge={runtimeAccountBadge(entry, snapshot.runtimes, snapshot.accountsByRuntime, snapshot.accountPrefs, account)}>
                  <RuntimeMark runtime={info} size={14} />
                </AccountMark>
              }
              title={name}
              titleChip={account.anonymous || (entry.id === defaultRuntimeOf(snapshot) && ordered) ? <InlineParts>
                {account.anonymous && <Chip tone="neutral" size="sm">Signed in</Chip>}
                {entry.id === defaultRuntimeOf(snapshot) && ordered && <Chip tone="neutral" size="sm">Default</Chip>}
              </InlineParts> : undefined}
              /* The plan used to ride along in this line as "…@acme.dev · Pro".
                 It is the one word that answers "what am I paying for", so it
                 moved to the right where the other answers are, and the line
                 is the address again — and is dropped when it would only
                 repeat the name above it, as "API key" over "API key" did. */
              {...(identity && identity !== name ? { desc: identity, truncateDesc: true } : {})}
              control={
                <>
                  {blocked && <Chip state="limit" />}
                  {unverified && <Text role="meta" ink="muted">Unverified</Text>}
                  {usageOld && <Text role="meta" ink="muted">Usage not current</Text>}
                  {/* Allowance that expires unspent: more than half is left and
                      the window is about to refill. The reset is the title. */}
                  {useFirst && (
                    <Chip tone="neutral" size="sm" title={`${Math.round(useFirst.remainingPercent)}% left, resets ${formatReset(useFirst.resetsAt, hostTime?.lowerMs)}`}>
                      Use it first
                    </Chip>
                  )}
                  {accountPlan(account) && (
                    <Chip tint={tintOf(key, snapshot.accountPrefs)}>
                      {accountPlan(account)}
                    </Chip>
                  )}
                  {/* Said, not implied: a bare "48%" reads as spent to half the
                      people who see it, and the meters this comes from fill
                      with what is left. */}
                  {left !== null && <Text role="muted" ink="muted" numeric >{left}% left</Text>}
                  {reset && <Text role="muted" ink="muted">{reset}</Text>}
                </>
              }
            />
          )
        })}


        {/* An extra account that has not answered yet. Its line is where its
            credential lives — the one thing that tells two of them apart.
            One that could not start will not answer at all: it says so, as
            the list does when it puts this agent under "Needs you"
            (#1038), rather than waiting on an answer that is not coming. */}
        {pending.map((entry) => (
          <Row
            key={entry.id}
            kind="record"
            face={<IconTile shape="face"><AgentIcon size={16} /></IconTile>}
            title={
              snapshot.healthByRuntime[entry.id]?.state === 'unavailable'
                ? READINESS_LABEL.broken
                : READINESS_LABEL.unknown
            }
            {...(entry.slot?.home ? { desc: shortPath(entry.slot.home, snapshot.home) } : {})}
            truncateDesc
            control={
              <>
                {entry.slot?.forgetUnknown && entry.capabilities.account && snapshot.accountsByRuntime[entry.id]?.unchecked && snapshot.accountsByRuntime[entry.id]?.signInMethods.some(method => method.flow !== 'external') ? (
                  <Button size="sm" variant="outline" onClick={() => onSignIn(entry.id)}><SignInIcon size={13} />Sign in</Button>
                ) : entry.slot?.forgetUnknown ? (
                  <Button size="sm" variant="outline" disabled={checking !== null} title="Starts this agent to check its account." onClick={() => {
                    setChecking(entry.id)
                    void store.checkAccount(entry.id).finally(() => setChecking(null))
                  }}>{checking === entry.id ? 'Checking…' : 'Check account'}</Button>
                ) : null}
                <SettingsRowMenu location={shortPath(entry.slot?.home ?? entry.id, snapshot.home)} name={entry.name} onRemove={() => setRemoving(entry)} />
              </>
            }
          />
        ))}
        {/* A slot made but never signed into. Left visible on purpose: it is
            what an abandoned sign-in leaves behind, and hiding it would put
            the credential home on disk with nothing naming it. */}
        {empties.map((entry) => (
          <Row
            key={entry.id}
            kind="record"
            face={<IconTile shape="face"><AgentIcon size={16} /></IconTile>}
            title="Waiting to be signed in"
            control={
              <>
                <Button size="sm" variant="outline" onClick={() => void store.signInAgent(entry.id)}>
                  <SignInIcon size={13} />
                  Sign in
                </Button>
                <SettingsRowMenu location={shortPath(entry.slot?.home ?? entry.id, snapshot.home)} name={entry.name} label={entry.slot?.forgetUnknown ? 'Remove…' : 'Remove'} onRemove={() => entry.slot?.forgetUnknown ? setRemoving(entry) : void store.removeAccount(entry.id)} />
              </>
            }
          />
        ))}

        {rows.length === 0 && gateways.length === 0 && health?.state === 'unavailable' ? (
          /* A dead agent's account is not the story. This row used to read
             "runs without an account" about an agent that could not start —
             a true sentence about the wrong subject. The page's own "Why it
             will not start" says why, above; here it is only named. */
          <EmptyState variant="row" title={READINESS_LABEL.broken} description="Its accounts show once it starts." />
        ) : rows.length === 0 && gateways.length === 0 && (status === undefined || status.unchecked) && accountHasCompletedTurn(snapshot, info.id) ? (
          /* It has answered a turn, which is what asking would have told us:
             the credential works. Which plan it is on is not known yet. */
          <EmptyState variant="row" title={READINESS_LABEL.ready} description="It has completed a turn. Its plan shows once it answers." />
        ) : rows.length === 0 && gateways.length === 0 && info.capabilities.account && status === undefined ? (
          /* Not checked yet (#986): the agent has not said who is signed in,
             so "Signed out" would be a guess. */
          <EmptyState variant="row" title={READINESS_LABEL.unknown} description="Its accounts show once it answers." />
        ) : rows.length === 0 && gateways.length === 0 && status?.unchecked ? (
          /* Neither "Signed out" nor "No account needed" is known yet. */
          <EmptyState variant="row" title="Not checked yet" description="Its account status is not known yet."
            children={canSignIn ? <Button size="sm" variant="outline" onClick={() => onSignIn(info.id)}><SignInIcon size={13} />Sign in</Button> : undefined} />
        ) : (
          rows.length === 0 &&
          gateways.length === 0 && (
            <EmptyState variant="row"
              title={
                info.capabilities.account
                  ? status?.signInNotRequired ? 'No account needed' : 'Signed out'
                  : info.install?.signIn
                    ? 'Signs in on its own'
                    : 'No account needed'
              }
              /* The command differs per agent and is the only thing here
                 anyone can act on, so it is earned — and it is set as code,
                 which is what it is. */
              description={
                info.capabilities.account && status?.signInNotRequired ? (
                  'The model provider it is set to use needs no sign-in.'
                ) : info.capabilities.account ? (
                  /* Whether a session would start is the whole agent's
                     answer, and an extra account still answering may yet
                     say yes — so only this account's absence is claimed. */
                  answering.length > 0 ? (
                    `${answering.length === 1 ? 'Another account has' : 'Other accounts have'} not answered yet.`
                  ) : (
                    'Signed out. Sign in to start a session.'
                  )
                ) : info.install?.signIn ? (
                  <Prose
                    text={`${info.presentation.name} keeps its own credential — HarnessDesk never sees it. ${
                      info.install.signIn.terminal
                        ? `Sign in by running \`${info.install.signIn.terminal}\` in a terminal.`
                        : info.install.signIn.note
                    }`}
                  />
                ) : (
                  `${info.presentation.name} runs without one.`
                )
              }
              /* A button where there is something to press, and nothing where
                 there is not. The dot that used to sit here said "ready" about
                 an agent nobody can sign in from this app — a green mark at
                 the end of a sentence explaining that, which is the header's
                 job and was already done there. */
              children={
                info.capabilities.account && canSignIn ? (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => (needsField ? onSignIn(info.id) : void store.signInAgent(info.id))}
                  >
                    <SignInIcon size={13} />
                    Sign in
                  </Button>
                ) : undefined
              }
            />
          )
        )}
      </Rows>

      {/* The queue's rule, beside the queue. "When an account runs out" is
          this agent's answer to the desk's usage-limit rule (Settings ›
          Permissions) and reaches a running conversation too; its first
          option follows the desk. It is shown with one account as well: a
          rule set while there were two still applies, and this is the only
          place to change it. The order needs two accounts to mean anything.
          The order is the one sentence true of the whole group, so it is
          said once, under it, rather than on a row. */}
      <Rows>
        {ordered && (
          <Row
            title="Order"
            control={
              <NativeSelect
                aria-label="Order"
                disabled={poolsReading}
                value={paced ? 'soonest' : 'mine'}
                onChange={(event) => store.setAccountPool(agent, { pace: event.target.value === 'soonest' ? 'soonest' : undefined })}
              >
                <option value="mine">My order</option>
                <option value="soonest">Prefer the account that resets soonest</option>
              </NativeSelect>
            }
          />
        )}
        <Row
          title="When an account runs out"
          control={
            <NativeSelect
              aria-label="When an account runs out"
              disabled={poolsReading}
              value={pool?.whenOut ? carryOnFor(snapshot.carryOnPolicy, pool).choice : FOLLOW_DESK}
              onChange={(event) => store.setAccountPool(agent, { whenOut: CARRY_ON_ROWS.find((row) => row.value === event.target.value)?.value })}
            >
              <option value={FOLLOW_DESK}>Follow the desk setting</option>
              {CARRY_ON_ROWS.map((row) => (
                <option key={row.value} value={row.value} disabled={row.value === 'handoff' && !snapshot.carryOnPolicy.otherAgents}>{row.title}</option>
              ))}
            </NativeSelect>
          }
        />
        <AgentAwayRow name={info.presentation.name} runtimes={siblings.map((entry) => String(entry.id))} />
      </Rows>
      {pools === 'unread'
        ? <Note ink="muted">The saved order and rule could not be read, so they cannot be changed here. Open this page again to try once more.</Note>
        : ordered && <Note ink="muted">New sessions follow the order above.</Note>}

      {destinationActive && namingAccount && <AccountNameDialog info={info} adding={adding}
        onAdd={addAccount} onClose={() => setNamingAccount(false)} />}
      {destinationActive && addingGateway && <GatewayDialog info={info} onClose={() => setAddingGateway(false)} />}
      {destinationActive && removing && (
        <ConfirmDialog
          title={`Remove this ${info.presentation.name} account?`}
          confirmLabel="Remove account"
          tone="destructive"
          onCancel={() => setRemoving(null)}
          onConfirm={() => {
            const entry = removing
            setRemoving(null)
            void store.removeAccount(entry.id)
          }}
        >
          {removing.slot?.forgetUnknown
            ? 'Removes this account from HarnessDesk. Its agent or system credentials may remain. Conversations stay with the runtime.'
            : removing.slot?.ownSessions
            ? 'It may be signed in already. Its sign-in is forgotten. Its conversations are its own and go with it.'
            : removing.slot?.home
            ? `It may be signed in already. Its sign-in at ${shortPath(removing.slot.home, snapshot.home)} is forgotten; conversations stay with the runtime.`
            : 'It may be signed in already. Its sign-in is forgotten; conversations stay with the runtime.'}
        </ConfirmDialog>
      )}
    </>
  )
}

/* --- adding an agent ------------------------------------------------------ */

/**
 * A gateway account for this agent: the same agent, billed to an endpoint of
 * the user's own. The form is a child so that closing it unmounts it — a
 * cancelled key must not sit in a parent's state waiting for the next open.
 */
const GatewayDialog = ({ info, onClose }: { info: RuntimeInfo; onClose: () => void }) => {
  const store = useStore()
  const [name, setName] = useState('')
  const [endpoint, setEndpoint] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const ready = name.trim() !== '' && endpoint.trim() !== '' && apiKey.trim() !== ''

  const save = async (): Promise<void> => {
    if (!ready) return
    setBusy(true)
    setError(null)
    try {
      const added = await store.addGatewayAccount(info.id, {
        name: name.trim(),
        endpoint: endpoint.trim(),
        apiKey: apiKey.trim(),
      })
      if (!added) {
        setError('HarnessDesk could not add it. Check the endpoint and the key.')
        return
      }
      onClose()
    } catch (thrown) {
      setError(thrown instanceof Error ? thrown.message : String(thrown))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      title="Add a gateway account"
      icon={<RuntimeMark runtime={info} size={15} />}
      onClose={onClose}
      footer={
        <>
          <Button variant="default" disabled={busy || !ready} onClick={() => void save()}>
            {busy ? 'Adding…' : 'Add account'}
          </Button>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
        </>
      }
    >
      <FormStack>
        <Field label="Name" hint="How the composer lists it.">
          {(control) => (
            <Input
              {...control}
              value={name}
              placeholder="Vercel AI Gateway"
              autoFocus
              onChange={(event) => setName(event.target.value)}
            />
          )}
        </Field>
        <Field label="Endpoint">
          {(control) => (
            <Input
              {...control}
              value={endpoint}
              placeholder="https://ai-gateway.vercel.sh/codex/v1"
              onChange={(event) => setEndpoint(event.target.value)}
            />
          )}
        </Field>
        <Field label="API key" hint="Kept in the keychain, never written to a file.">
          {(control) => (
            <Input
              {...control}
              type="password"
              value={apiKey}
              autoComplete="off"
              onChange={(event) => setApiKey(event.target.value)}
            />
          )}
        </Field>
      </FormStack>
      {error ? (
        <Note key="error" tone="bad">{error}</Note>
      ) : (
        <Note key="note">
          Same {info.presentation.name}, same models, billed to this endpoint instead of the
          account above.
        </Note>
      )}
    </Dialog>
  )
}

/**
 * An agent of the user's own: a name and a command. A child for the same
 * reason as the gateway dialog — closing it forgets what was typed.
 */
/** Async continuations belong to the activation that submitted them. */
const useActiveLifetime = (active: boolean) => {
  const lifetime=useRef({active,mounted:true,generation:0})
  if(lifetime.current.active!==active) { lifetime.current.active=active;lifetime.current.generation++ }
  useEffect(()=>{lifetime.current.mounted=true;return()=>{lifetime.current.mounted=false;lifetime.current.generation++}},[])
  return () => {
    const generation=lifetime.current.generation
    return () => lifetime.current.mounted && lifetime.current.active && lifetime.current.generation===generation
  }
}

const CustomAgentDialog = ({ onAdded, onClose }: { onAdded: (runtime: RuntimeId) => void; onClose: () => void }) => {
  const capture=useActiveLifetime(useDestinationActive())
  const store = useStore()
  const [name, setName] = useState('')
  const [command, setCommand] = useState('')
  const [args, setArgs] = useState('')
  const [busy, setBusy] = useState(false)
  const [outcome, setOutcome] = useState<Awaited<ReturnType<AppStore['addAgentTelling']>> | null>(null)
  const commandField = useRef<HTMLInputElement>(null)
  const error = outcome && 'error' in outcome ? outcome : null
  const duplicate = outcome && 'runtime' in outcome && outcome.existingName ? outcome : null
  const ready = name.trim() !== '' && command.trim() !== ''

  const add = async (): Promise<void> => {
    if (!ready || busy) return
    const owns=capture()
    setBusy(true)
    setOutcome(null)
    try {
      const added = await store.addAgentTelling({
        custom: {
          name: name.trim(),
          command: command.trim(),
          args: args
            .split('\n')
            .map((line) => line.trim())
            .filter((line) => line.length > 0),
        },
      })
      if (!owns()) return
      if ('error' in added || added.existingName) {
        setOutcome(added)
        if ('error' in added && added.field === 'command') commandField.current?.focus()
      } else onAdded(added.runtime)
    } catch (thrown) {
      if (owns()) setOutcome({ error: thrown instanceof Error ? thrown.message : String(thrown) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      title="Add a custom runtime"
      icon={<AgentIcon size={15} />}
      onClose={onClose}
      footerReadingOrder
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button variant="default" disabled={busy || !ready} onClick={() => void add()}>
            {busy ? 'Adding…' : 'Add runtime'}
          </Button>
        </>
      }
    >
      <FormStack>
        <Field label="Name">
          {(control) => (
            <Input {...control} value={name} autoFocus onChange={(event) => { setName(event.target.value); setOutcome(null) }} />
          )}
        </Field>
        <Field label="Command" hint="A name on your PATH, or an absolute path." error={error?.field === 'command' ? error.error : undefined}>
          {(control) => (
            <Input
              {...control}
              ref={commandField}
              value={command}
              placeholder="my-agent"
              onChange={(event) => { setCommand(event.target.value); setOutcome(null) }}
            />
          )}
        </Field>
        <Field label="Arguments" hint="One per line." optional>
          {(control) => (
            <Textarea
              {...control}
              value={args}
              placeholder="--acp"
              rows={2}
              onChange={(event) => setArgs(event.target.value)}
            />
          )}
        </Field>
      </FormStack>
      {error && !error.field && <Note tone="bad">{error.error}</Note>}
      {duplicate && <Note tone="warn">{duplicate.existingName} is already added.{' '}
        <Button variant="link" size="inline-link" onClick={() => onAdded(duplicate.runtime)}>Show runtime</Button>
      </Note>}
    </Dialog>
  )
}

/**
 * The agents this build can register without a text editor.
 *
 * The catalogue comes from the host — it knows which bridges shipped and
 * which CLIs are on this machine — so nothing here names a runtime. A row
 * that cannot be added says why, with the install command beside the reason,
 * because a greyed button with no sentence is a dead end.
 */
export const AddAgents = ({ onBack, onDone }: { onBack: () => void; onDone: (runtime: RuntimeId) => void }) => {
  const destinationActive = useDestinationActive()
  const capture=useActiveLifetime(destinationActive)

  const store = useStore()
  const snapshot = useSnapshot()
  const [templates, setTemplates] = useState<readonly AgentTemplateInfo[] | null>(null)
  const [registry, setRegistry] = useState<AcpRegistryCatalogInfo | null>(null)
  const [reads] = useState(() => ({ templates: newestRead(), registry: newestRead() }))
  const [registryQuery, setRegistryQuery] = useState('')
  const [browsing, setBrowsing] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [customOpen, setCustomOpen] = useState(false)
  const [focusKey, setFocusKey] = useState<string | null>(null)
  const focusAdded = useCallback((row: HTMLDivElement | null) => {
    if (row) {
      row.focus()
      setFocusKey(null)
    }
  }, [])

  // What is listed stays until a newer answer is in, and through a reading that failed.
  const readTemplates = useCallback(async (current: () => boolean): Promise<void> => {
    const read = reads.templates.begin()
    const loaded = await store.agentCatalog()
    if (!current()) return
    if (loaded.length > 0) read.show(() => setTemplates(loaded))
    else setTemplates((listed) => listed ?? loaded)
  }, [reads, store])
  /** `quiet` is the reading nobody asked for: one that failed says nothing. Any other says why, beside Try again. */
  const readRegistry = useCallback(async (current: () => boolean, quiet = false): Promise<void> => {
    const read = reads.registry.begin()
    const loaded = await store.acpRegistry()
    if (!current()) return
    if (!loaded.unavailable) read.show(() => setRegistry(loaded))
    else if (!quiet) read.failed(() => setRegistry((listed) => (listed ? { ...listed, unavailable: loaded.unavailable } : loaded)))
  }, [reads, store])

  useEffect(() => {
    if (!destinationActive) return

    let cancelled = false
    void readTemplates(() => !cancelled)
    void readRegistry(() => !cancelled)
    return () => {
      cancelled = true
    }
  }, [destinationActive, readTemplates, readRegistry])

  // The page sends the person to a terminal and says to come back: coming back reads this Mac again.
  useEffect(() => {
    if (!destinationActive) return
    let cancelled = false
    const off = onWindowReturn(() => {
      void store.lookAgain().then(() => {
        if (cancelled) return
        void readTemplates(() => !cancelled)
        void readRegistry(() => !cancelled, true)
      })
    })
    return () => { cancelled = true; off() }
  }, [destinationActive, readTemplates, readRegistry, store])

  /* A failed read is asked again in place: the sheet goes back to its reading
     state and the row that said why is replaced by the answer. */
  const retryRegistry = async (): Promise<void> => {
    const owns = capture()
    setRegistry(null)
    await readRegistry(owns)
  }

  const add = async (key: string): Promise<void> => {
    const owns=capture()
    setBusy(key)
    try {
      const added = await store.addAgent({ template: key })
      if (added && owns()) {
        // It is added whatever the next reading says, or whether there is one.
        setTemplates((listed) => listed?.map((one) => (one.key === key ? { ...one, registered: true } : one)) ?? null)
        await readTemplates(owns)
        if (owns()) setFocusKey(key)
      }
    } finally {
      setBusy(null)
    }
  }

  const addFromRegistry = async (id: string): Promise<void> => {
    const owns=capture()
    setBusy(id)
    try {
      const added = await store.addAgent({ registry: { id } })
      if (added && owns()) {
        setRegistry((listed) => listed && { ...listed, agents: listed.agents.map((one) => (one.id === id ? { ...one, registered: true } : one)) })
        await readRegistry(owns)
        if (owns()) setFocusKey(id)
      }
    } finally {
      setBusy(null)
    }
  }

  const aliases = new Set(templates?.flatMap(template => template.catalogAliases ?? []))
  const matchingTemplates = (templates ?? []).filter(template =>
    registryMatches({ id: template.key, name: template.name, ...(template.alias ? { alias: template.alias } : {}), description: template.tagline ?? '', catalogAliases: template.catalogAliases ?? [] }, registryQuery),
  )
  const registryListed = registryOrder(registry?.agents ?? []).filter(agent =>
    !aliases.has(agent.id) && registryMatches(agent, registryQuery),
  )
  const detected = registryListed.filter(agent => agent.installed && !matchingTemplates.some(template => template.key === agent.id))
  const otherRegistry = registryListed.filter(agent => !detected.includes(agent))
  const searchVisible = detected.length > 0 || aliases.size > 0 || (browsing && (registry?.agents.length ?? 0) > 8) || !!registryQuery
  useEffect(() => { if (!destinationActive) { setCustomOpen(false) } }, [destinationActive])
  const seatEffect = (runtime: string, addable: boolean): string | null => {
    if (!addable || !snapshot.agents || snapshot.agentsStale || snapshot.agentsProblem ||
        snapshot.agentsProject !== (snapshot.workspace?.path ?? null)) return null
    const names = rolesThatCouldUseRuntime(runtime, snapshot.agents, snapshot.agentPlans)
    return names.length ? `If ready, this runtime may seat ${names.join(', ')}.` : null
  }
  const registryRow = (agent: AcpRegistryAgentInfo) => <Row key={agent.id} kind="record"
    tabIndex={agent.registered ? -1 : undefined} ref={destinationActive && focusKey === agent.id && agent.registered ? focusAdded : undefined}
    mark={<IconTile shape="face" tint={runtimeTint({ id: agent.id as RuntimeId, presentation: agent })}><RuntimeMark runtime={{id:agent.id,presentation:agent}} size={16}/></IconTile>}
    title={agent.name} tooltip={agent.name} desc={[registrySentence(agent), seatEffect(agent.id, agent.available && !agent.registered)].filter(Boolean).join(' ')}
    titleChip={agent.alias ? <Chip tone="neutral" size="sm" title={`Also known as ${agent.alias}`}>{agent.alias}</Chip> : agent.run==='binary' && agent.integrity==='none' && !agent.installed
      ? <Chip tone="neutral" size="sm" title="The registry publishes no checksum for this build, so the download cannot be verified.">Unverified</Chip>:undefined}
    control={agent.registered?<RowValue>Added</RowValue>:agent.available?<Button size="sm" variant="outline" disabled={busy!==null}
      onClick={()=>void addFromRegistry(agent.id)}><PlusIcon size={13}/>{registryAddLabel(agent,busy===agent.id)}</Button>:undefined}/>

  return (
    <>
      <DestinationBar place="Add a runtime" />
      <Toolbar><SettingsBack onClick={onBack}>Back to Runtimes</SettingsBack></Toolbar>
      <PageExplanation>Runtimes keep their own accounts, configuration and history. Each role uses its first ready runtime in seat order, so adding one can change future Team seats.</PageExplanation>
      {searchVisible && <PageControls search={{label:"Search runtimes",placeholder:"Search runtimes",value:registryQuery,change:setRegistryQuery}}/>}
      {detected.length > 0 && <>
        <SectionHead level="label" name="Found on this Mac" />
        <Rows>{detected.map(registryRow)}</Rows>
      </>}
      <Rows>
        {matchingTemplates.map((template) => (
          <Row
            key={template.key}
            tabIndex={template.registered ? -1 : undefined}
            ref={destinationActive && focusKey === template.key && template.registered ? focusAdded : undefined}
            /* A runtime wears the face shape, here and on the list it comes
               back to; an account keeps its ring. A template has no account
               yet, so it shows only the runtime's face. */
            kind="record"
            face={
              <IconTile shape="face" tint={runtimeTint({ id: template.key as RuntimeId, presentation: { name: template.name, ...(template.brand ? { brand: template.brand } : {}) } })}>
                <RuntimeMark
                  runtime={{
                    id: template.key,
                    presentation: {
                      name: template.name,
                      ...(template.brand ? { brand: template.brand } : {}),
                    },
                  }}
                  size={16}
                />
              </IconTile>
            }
            title={template.name}
            tooltip={template.name}
            titleChip={template.alias ? <Chip tone="neutral" size="sm" title={`Also known as ${template.alias}`}>{template.alias}</Chip> : undefined}
            /* Keep the detection text after registering the template so the version remains visible. */
            desc={
              template.registered && !template.available ? (
                template.tagline
              ) : template.available ? (
                <>
                  {template.tagline}
                  {template.requires?.found && template.requires.version && (
                    <>
                      {' '}
                      Found {template.requires.command} {template.requires.version}
                      {template.requires.channelLabel ? ` via ${template.requires.channelLabel}` : ''}.
                    </>
                  )}
                  {template.requires?.carried && !template.requires.found && (
                    <>
                      {' '}
                      Works without {template.requires.command} installed, using the bridge's own
                      copy.
                    </>
                  )}
                  {' '}{seatEffect(template.key, !template.registered)}
                </>
              ) : (
                <>
                  {template.reason}
                  {template.requires?.installCommand && (
                    <>
                      {' '}
                      To install it, run{' '}
                      <InlineCommand text={template.requires.installCommand}
                        onCopyError={() => store.notice('warning', 'Could not copy to the clipboard.')} />{' '}
                      then return here.
                    </>
                  )}
                </>
              )
            }
            control={
              template.registered ? (
                <RowValue>Added</RowValue>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!template.available || busy !== null}
                  onClick={() => void add(template.key)}
                >
                  <PlusIcon size={13} />
                  {busy === template.key ? 'Adding…' : template.available ? 'Add' : template.requires?.installCommand && !template.requires.found ? 'Install required' : 'Unavailable'}
                </Button>
              )
            }
          />
        ))}
        {templates === null && <Row title="Looking at this machine…" />}
      </Rows>

      <Rows>
        <RowButton title="Browse more…" onClick={() => setBrowsing(!browsing)}
          aria-expanded={browsing} />
      </Rows>
      {browsing && <>
      <SectionHead level="label" name="From the ACP registry" />
      <MenuNote>Third-party entries from the ACP registry. HarnessDesk has not reviewed them.</MenuNote>
      {/* A catalogue of forty is a grid of compact cells, not forty rows —
          each carries its sentence in full, and a blocked entry's sentence is
          the reason, so nothing is grey without saying why. A binary entry's
          button reads Download, because that is what the click does. */}
      {otherRegistry.length > 0 && <Rows>{otherRegistry.map(registryRow)}</Rows>}
      {registry === null && (
        <Rows>
          <Row title="Reading the registry…" />
        </Rows>
      )}
      {registry !== null && (registry.unavailable || otherRegistry.length === 0) && (
        <Rows>
          <Row
            title={
              registry.unavailable ??
              (registryListed.length > 0 ? 'No other registry entries to show'
                : registryQuery.trim() ? 'Nothing in the registry matches'
                  : 'The registry lists nothing to add')
            }
            control={registry.unavailable
              ? <Button size="sm" variant="secondary" onClick={() => void retryRegistry()}>Try again</Button>
              : undefined}
          />
        </Rows>
      )}

      </>}

      <SectionHead level="label" name="Something else" />
      <Rows>
        <Row
          title="A command of your own"
          desc="Any runtime that speaks the protocol: name it and say how to start it."
          control={
            <Button variant="secondary" size="sm" onClick={() => setCustomOpen(true)}>
              <PlusIcon size={13} />
              Set up…
            </Button>
          }
        />
      </Rows>
      {destinationActive && customOpen && (
        <CustomAgentDialog onAdded={runtime => { setCustomOpen(false); onDone(runtime) }} onClose={() => setCustomOpen(false)} />
      )}
    </>
  )
}

/* --- one account --------------------------------------------------------- */

const AccountDetail = ({
  info,
  account,
  onBack,
  onSignIn,
}: {
  info: RuntimeInfo
  account: Account
  onBack: () => void
  onSignIn: (runtime: RuntimeId) => void
}) => {
  const destinationActive = useDestinationActive()

  const store = useStore()
  const snapshot = useSnapshot()
  const key = accountKey(info.id, account)
  const prefs = snapshot.accountPrefs[key]
  // The field edits the saved nickname, but while addresses are hidden one
  // typed as an address is shown as the name it stands for, and is saved
  // again only once it is edited — looking at the page never rewrites it.
  const saved = prefs?.nickname ?? ''
  const shownSaved = snapshot.hideAccountAddresses && saved.includes('@') ? accountName(account, prefs, undefined, true) : saved
  const [edited, setEdited] = useState<string | null>(null)
  const name = edited ?? shownSaved
  const [confirmingSignOut, setConfirmingSignOut] = useState(false)
  const [limits, setLimits] = useState<RateLimits | null>(null)
  // Strictly this account's own report — never a sibling account's, and
  // never the account-less fallback that used to hand every account on a
  // runtime the same single report (BLOCKING 3). The Plan card below never
  // reads `report.billing` at all; it reads its own stored entry.
  const report = snapshot.usage.find((entry) => entry.runtime === info.id && usageAccount(entry) === account.label.trim())
  const state: Readiness = staleReading(report && isBlocked(report) ? 'limit' : 'ready', !!report && describeHostReport(report, store.hostTime?.() ?? null).stale, accountHasCompletedTurn(snapshot, info.id) || namesItsAccount(snapshot, info.id))
  const accountWide = report?.lanes.some((lane) => lane.placeholder !== true && !lane.scope) ?? false
  const usageOptions = [
    { value: '', label: 'Automatic' },
    ...(report?.lanes ?? [])
      .filter((lane) => lane.placeholder !== true && (!accountWide || !lane.scope))
      .map((lane) => ({ value: lane.id, label: lane.scope ? `${lane.label} · ${lane.scope}` : lane.label })),
  ]
  const pinLaneId =
    prefs?.pinLaneId && usageOptions.some((option) => option.value === prefs.pinLaneId) ? prefs.pinLaneId : ''

  useEffect(() => {
    if (!destinationActive) return

    let cancelled = false
    void store.limitsFor(info.id).then((loaded) => {
      if (!cancelled) setLimits(loaded)
    })
    return () => {
      cancelled = true
    }
  }, [destinationActive, store, info.id, account.label])

  const planLabel = account.kind === 'externalKey' ? null : (accountPlan(account) ?? limits?.planLabel ?? usagePlanLabel(limits?.planType ?? null))
  const isKey = account.kind === 'apiKey' || account.kind === 'externalKey'
  useEffect(() => { if (!destinationActive) { setConfirmingSignOut(false) } }, [destinationActive])

  return (
    <>
      {/* Back to the agent it belongs to, which is where its accounts are listed. */}
<DestinationBar place={accountName(account, prefs, info.presentation.name, snapshot.hideAccountAddresses)} />
      <Toolbar>
        <SettingsBack onClick={onBack}>Back to {info.presentation.name}</SettingsBack>
        <RuntimeMark runtime={info} size={16} />
        <Chip state={state} />
      </Toolbar>
{!snapshot.hideAccountAddresses && <PageExplanation>{accountIdentity(account)}</PageExplanation>}

      {/* The facts about the sign-in, as one card: who, on what plan, where
          its credential lives, and whether new sessions start on it. They were
          two cards under two headings ("Account", "Defaults"), and they come
          first: a person opens an account to see who it is or to sign it out,
          not to recolour it. */}
      <Section title="Account">
        <SummaryList>
          <SummaryItem
            label="Signed in as"
            note={
              account.kind === 'apiKey'
                ? `Stored by HarnessDesk — ${snapshot.credentialProtection}. Handed to ${info.presentation.name} when it starts.`
                : account.kind === 'externalKey'
                  ? account.storedCopy
                    ? `Read from ${account.planType}, which comes before the copy HarnessDesk keeps — ${snapshot.credentialProtection}. The copy is used only if that one is removed.`
                    : account.outranksHandedKey
                      ? `Read from ${account.planType}, which comes before any key stored here. HarnessDesk holds no copy.`
                      : `Read from ${account.planType}. HarnessDesk holds no copy.`
                  : `${info.presentation.name} keeps the credential; HarnessDesk never stores it.`
            }
            action={
              isKey ? (
                <Button variant="secondary" size="sm" onClick={() => onSignIn(info.id)}>
                  <SignInIcon size={13} />
                  Manage key…
                </Button>
              ) : (
                info.slot?.removable
                  ? <SettingsRowMenu location={credentialHome(info) ?? info.id} name={accountName(account, prefs, info.presentation.name, snapshot.hideAccountAddresses)} onRemove={() => setConfirmingSignOut(true)} />
                  : <Button variant="outline" size="sm" onClick={() => setConfirmingSignOut(true)}><SignOutIcon size={13} />Sign out…</Button>
              )
            }
          >
            {snapshot.hideAccountAddresses
              ? accountName(account, prefs, info.presentation.name, snapshot.hideAccountAddresses)
              : account.label}
          </SummaryItem>
          {planLabel && <SummaryItem label="Plan">{planLabel}</SummaryItem>}
          {credentialHome(info) && (
            <SummaryItem label="Credential" kind="path">{credentialHome(info) ?? ''}</SummaryItem>
          )}
          <SummaryItem
            label="New sessions"
            {...(defaultRuntimeOf(snapshot) === info.id
              ? {}
              : {
                  action: (
                    <Button variant="secondary" size="sm" onClick={() => void store.chooseDefaultRuntime(info.id)}>
                      Make default
                    </Button>
                  ),
                })}
          >
            {defaultRuntimeOf(snapshot) === info.id ? (
              /* The chip is the account's readiness as the default, the same
                 reading the list and the agent's page give (#131). */
              <Text as="span" role="row">
                Start on this account
                <Chip state={defaultChipState(info, snapshot, store.hostTime?.() ?? null)} label="Default" />
              </Text>
            ) : (
              'Start on another account'
            )}
          </SummaryItem>
        </SummaryList>
      </Section>

      {/* Three ways the desk shows this account, in one card: the name and ring
          it wears, and the limit it leads with. The limit was a one-row card
          of its own, under a second "Usage" heading above the real one. */}
      <Section title="How it is shown">
        <Rows>
          <Row
            title="Name"
            desc="How the sidebar, the composer and the menu bar refer to this account."
            control={
              <Input
                measure="name"
                value={name}
                placeholder={accountName(account, undefined, info.presentation.name)}
                aria-label="Account name"
                onChange={(event) => setEdited(event.target.value)}
                onBlur={() => { if (edited !== null) store.setAccountPrefs(key, { nickname: edited }) }}
              />
            }
          />
          <Row
            title="Ring"
            desc="Tells this account apart from another one of the same runtime."
            control={
              <RingPicker
                info={info}
                value={tintOf(key, snapshot.accountPrefs)}
                onChange={(tint) => store.setAccountPrefs(key, { tint })}
              />
            }
          />
          <Row
            title="Primary usage window"
            desc="Which limit appears first in the tray, account summary and menu."
            control={
              <NativeSelect
                aria-label="Primary usage window"
                value={pinLaneId}
                disabled={usageOptions.length <= 1}
                onChange={(event) => store.setAccountPrefs(key, { pinLaneId: event.target.value || undefined })}
              >
                {usageOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </NativeSelect>
            }
          />
        </Rows>
      </Section>

      <HostTimeProvider interval={store.hostTime?.() ?? null}><UsageSection limits={limits} name={info.presentation.name} /></HostTimeProvider>

      <PlanSection runtime={info.id} account={account.label.trim()} report={report} isKey={isKey} />

      {destinationActive && confirmingSignOut && (
        <ConfirmDialog
          title={info.slot?.removable ? `Remove ${accountName(account, prefs, info.presentation.name, snapshot.hideAccountAddresses)}?` : `Sign out of ${accountName(account, prefs, info.presentation.name, snapshot.hideAccountAddresses)}?`}
          confirmLabel={info.slot?.removable ? 'Remove account' : 'Sign out'}
          tone="destructive"
          onCancel={() => setConfirmingSignOut(false)}
          onConfirm={() => {
            setConfirmingSignOut(false)
            // Removing an extra account signs it out and drops its
            // credential home. The sessions are the agent's, linked
            // rather than copied, so none of them go with it.
            if (info.slot?.removable) void store.removeAccount(info.id)
            else void store.signOutAgent(info.id)
            onBack()
          }}
        >
          {info.slot?.removable
            ? info.slot.forgetUnknown
              ? 'Removes this account from HarnessDesk. Its agent or system credentials may remain. Conversations stay with the runtime.'
              : info.slot.ownSessions
              ? 'Its sign-in is forgotten. Its conversations are its own and go with it.'
              : 'Its sign-in is forgotten. Conversations stay with the runtime.'
            : `${info.presentation.name} forgets this sign-in. Signing in again is the only way back.`}
        </ConfirmDialog>
      )}
    </>
  )
}

/* --- one agent ----------------------------------------------------------- */

/** One list of declared options as rows — the same rendering wherever a page has some. */
/** A row's description, with each adapter note on a line of its own rather than run into the sentence. */
const optionDesc = (text: string, notes: readonly string[] | undefined): ReactNode => {
  if (!notes?.length) return text || undefined
  return <>{text}{notes.map((note, index) => <Fragment key={index}>{text || index > 0 ? <br /> : null}{note}</Fragment>)}</>
}

const OptionRows = ({
  options,
  onSet,
  showNotes,
}: {
  options: readonly ConfigOption[]
  onSet: (id: string, value: OptionValue) => void
  showNotes?: boolean
}) => {
  const { ask, dialog } = useOptionConfirm()
  return (
    <Rows>
      {dialog}
      {options.map((option) => (
        <Row
          key={option.id}
          title={option.label}
          desc={optionDesc([...new Set([option.description, option.disabled].filter(Boolean))].join(' '), showNotes ? option.notes : undefined)}
          control={
            option.type === 'boolean' ? (
              <Switch
                aria-label={option.label}
                checked={option.currentValue}
                disabled={Boolean(option.disabled)}
                onCheckedChange={(next) => ask(option, next, () => onSet(option.id, next))}
              />
            ) : (
              <PageOptions choices={[{
                id: option.id, label: option.label, mode: 'select', width: 'settings',
                value: String(option.currentValue), disabled: Boolean(option.disabled),
                items: option.choices.map(choice => ({
                  value: String(choice.value), label: choice.disabled ? `${choice.label} — ${choice.disabled}` : choice.label,
                  disabled: choice.disabled,
                })),
                change: next => ask(option, next, () => onSet(option.id, next)),
              }]} />
            )
          }
        />
      ))}
    </Rows>
  )
}

/**
 * What this agent's next session starts with — model, effort, approvals,
 * sandbox, whatever the runtime declares. The list is the runtime's own
 * answer to `sessionDefaults` with the stored picks applied, and a pick made
 * here lands in the same per-agent record the composer's pre-session
 * controls write: one set of picks, whichever surface set them. A runtime
 * that only declares options once a session exists gets the truthful row
 * saying so, not an empty section pretending to be a choice.
 */
export const NewSessionDefaults = ({
  info,
  heading = 'New sessions',
  mark,
  only,
  empty = 'Set per conversation',
}: {
  info: RuntimeInfo
  /** The section's own name — the agent's, when several agents are listed together. */
  heading?: string
  /** A mark beside the heading, for the same reason. */
  mark?: ReactNode
  /** Show only some of the declared options — the access ones, on Permissions. */
  only?: (option: ConfigOption) => boolean
  /** The row shown when there is nothing to pre-set. */
  empty?: string
}) => {
  const destinationActive = useDestinationActive()

  const snapshot = useSnapshot()
  const { options, error, pick, clear } = useNewSessionDefaults(info.id, destinationActive)
  const stale = snapshot.staleDraftDefaults[info.id] ?? []

  const current = !error && snapshot.activeRuntime === info.id ? snapshot.draftOptions ?? options : options
  if (!Array.isArray(current)) return null
  const listed = only ? current.filter(only) : current
  const staleListed = only ? stale.filter((one) => only({ id: one.id, label: one.label, category: one.category } as ConfigOption)) : stale
  return (
    <>
      <SectionHead level="label"
        name={
          mark ? (
            <Text as="span" role="row">
              {mark}
              {heading}
            </Text>
          ) : (
            heading
          )
        }
      />
      {error && <Banner tone="warning">{error}</Banner>}
      {staleListed.length > 0 && <Rows>{staleListed.map((one) => (
        <Row key={one.id} title={<>{`Saved ${one.label}: ${one.valueLabel}`} <Chip tone="warning">Stale</Chip></>}
          desc={one.reason} data-composer-option-slot={slotForCategory(one.category)}
          control={<Button variant="secondary" size="sm" onClick={() => clear(one.id)}>
            Use the runtime’s current value
          </Button>} />
      ))}</Rows>}
      {listed.length === 0 ? !error && (
        <Rows>
          <Row
            title={empty}
            desc={`${info.presentation.name} declares its controls once a session exists, so each conversation carries its own.`}
          />
        </Rows>
      ) : (
        <OptionRows options={listed} onSet={pick} showNotes={info.capabilities?.optionNotes} />
      )}
    </>
  )
}

/**
 * Every copy of the agent on this machine, and which one answers.
 *
 * The host looked, judged and chose; the section shows its work. One row
 * per copy with its standing in a chip and its reason on the line; the
 * row's own fallback beneath, with the desk's own update button when the
 * fallback is a download the desk made; and the facts a person needs to
 * do the rest themselves — the update command for their package manager,
 * where the agent keeps its home, how it is signed into. Nothing here is
 * run on the person's behalf except the desk's own download.
 */
const InstallSection = ({ info }: { info: RuntimeInfo }) => {
  const destinationActive = useDestinationActive()
  const capture=useActiveLifetime(destinationActive)

  const store = useStore()
  const [install, setInstall] = useState<InstallInfo | null>(info.install ?? null)
  const [busy, setBusy] = useState<string | null>(null)

  useEffect(() => {
    if (!destinationActive) return

    let cancelled = false
    void store.installsFor(info.id).then((loaded) => {
      if (!cancelled && loaded) setInstall(loaded)
    })
    return () => {
      cancelled = true
    }
  }, [destinationActive, store, info.id])

  useEffect(() => {
    if (!destinationActive) return

    if (info.install) setInstall(info.install)
  }, [destinationActive, info.install])

  if (!install) return null

  const choose = async (path: string | null): Promise<void> => {
    setBusy(path ?? 'auto')
    try {
      const next = await store.useInstall(info.id, path)
      if (next) setInstall(next)
    } finally {
      setBusy(null)
    }
  }

  const update = async (): Promise<void> => {
    const owns=capture()
    setBusy('update')
    try {
      if (await store.updateAgent(info.id) && owns()) {
        const next = await store.installsFor(info.id)
        if (next && owns()) setInstall(next)
      }
    } finally {
      setBusy(null)
    }
  }

  const fallbackLine = describeFallback(install)
  /*
   * What the rule is doing, under the line that says what runs. A pin stays
   * recorded after the copy it names has gone or grown too old, and the rule
   * picks again — but it can pick nothing at all, when no copy left on the
   * machine is new enough: `judgeInstalls` then chooses none, and `chosen` is
   * null with the pin still recorded. Told as one sentence, the recorded pin
   * promised "the newest copy that is new enough answers" while the line above
   * it said none qualified (#251), so that state gets its own sentence.
   *
   * The unpinned half had the same hole: with no pin recorded the rule still
   * promised a copy answered in every state where `chosen` is null — nothing
   * installed new enough, or nothing installed at all. Both halves are keyed
   * on `chosen` now, and the empty machine gets the sentence that is true of
   * it, the way `installSummary` tells those two apart for the line above.
   */
  const rule = pinHolds(install)
    ? 'A pinned copy answers even when a newer one is installed.'
    : install.policy === 'pinned'
      ? install.chosen
        ? 'The pinned copy is gone or too old, so the newest copy that is new enough answers until you pin another.'
        : 'The pinned copy is gone or too old, and nothing else installed is new enough, so no installed copy answers.'
      : install.chosen
        ? 'The newest copy that is new enough answers; a copy installed or updated later is picked up on the next check.'
        : install.copies.length > 0
          ? 'No copy installed is new enough; install or update one and it is picked up on the next check.'
          : 'No copy is installed; install one and it is picked up on the next check.'
  return (
    <>
      <SectionHead level="label" name="Install" />
      <Rows>
        <Row
          title={installSummary(install)}
          desc={rule}
          control={
            install.policy === 'pinned' ? (
              <Button variant="secondary" size="sm" disabled={busy !== null} onClick={() => void choose(null)}>
                {busy === 'auto' ? 'Unpinning…' : 'Use newest'}
              </Button>
            ) : undefined
          }
        />
        {install.copies.map((copy) => {
          const chip = standingChip(copy.standing)
          const reason = copyReason(copy, install)
          const pinnable = copy.standing === 'older' || (copy.standing === 'chosen' && install.copies.length > 1)
          // The desk's own download is updated by the desk, from the row it
          // is listed on — the registry's newer build is the button's label.
          const updatable = copy.managed && install.registryUpdate && install.fallback?.command === copy.path
          return (
            <Row
              key={copy.path}
              title={
                <>
                  {describeCopy(copy)} <Chip state={chip.state} label={chip.label} />
                </>
              }
              desc={reason ? <Prose text={reason} /> : undefined}
              control={
                updatable ? (
                  <Button size="sm" variant="default" disabled={busy !== null} onClick={() => void update()}>
                    {busy === 'update' ? 'Updating…' : `Update to ${install.registryUpdate?.version}`}
                  </Button>
                ) : pinnable ? (
                  <Button variant="secondary" size="sm" disabled={busy !== null} onClick={() => void choose(copy.path)}>
                    {busy === copy.path ? 'Pinning…' : 'Pin'}
                  </Button>
                ) : undefined
              }
            />
          )
        })}
        {fallbackLine && (
          <Row
            title={
              <>
                Fallback{' '}
                <Chip
                  state={install.chosen ? 'available' : 'ready'}
                  label={install.chosen ? 'Standing by' : 'In use'}
                />
              </>
            }
            desc={fallbackLine}
            control={
              install.fallback?.managed && install.registryUpdate ? (
                <Button size="sm" variant="default" disabled={busy !== null} onClick={() => void update()}>
                  {busy === 'update' ? 'Updating…' : `Update to ${install.registryUpdate.version}`}
                </Button>
              ) : undefined
            }
          />
        )}
        {install.copies.length === 0 && install.installCommand && (
          <Row
            title="Install it on this machine"
            desc={
              <>
                <CodeText>{install.installCommand}</CodeText>
                {install.fallback ? ' — optional while the fallback answers.' : ''}
              </>
            }
          />
        )}
        {install.home && (
          <Row
            title="Its own home"
            desc={
              <>
                {install.home.env && install.home.movedTo ? (
                  <>
                    <CodeText>{install.home.movedTo}</CodeText> (moved by <CodeText>{install.home.env}</CodeText>)
                  </>
                ) : (
                  <CodeText title={install.home.env ? `Set ${install.home.env} to move it` : undefined}>{install.home.path}</CodeText>
                )}
                {install.home.note ? <> <Prose text={install.home.note} /></> : ''}
              </>
            }
          />
        )}
        {install.signIn && (
          <Row
            title="Signing in"
            desc={
              <>
                <Prose text={install.signIn.note} />
                {install.signIn.terminal ? (
                  <>
                    {' '}
                    Run <CodeText as="code">{install.signIn.terminal}</CodeText> in a terminal.
                  </>
                ) : null}
              </>
            }
          />
        )}
      </Rows>
    </>
  )
}

/**
 * What belongs to the runtime rather than to any one account: whether it is
 * healthy, what version it is on, and the behaviour it lets HarnessDesk set.
 */
const AgentUsage = ({ siblings }: { siblings: readonly RuntimeInfo[] }) => {
  const store = useStore()
  const snapshot = useSnapshot()
  const ids = new Set(siblings.map((entry) => entry.id))
  const now = Date.now()
  const hostTime = store.hostTime?.() ?? null
  // The Dashboard's own list, narrowed to this runtime's accounts: the same accounts, the same readings, and "not
  // reporting" for one nothing has read. An account whose usage the person stopped tracking is left out on both.
  const reports = trackedUsage(snapshot.runtimes, snapshot.usage, snapshot.usageOff, hostTime?.lowerMs ?? now, usageAskedOf(snapshot.usageAsked)).filter((report) => ids.has(report.runtime))
  if (reports.length === 0) return null
  return (
    <>
      <SectionHead level="label" name="Usage" />
      <div aria-label="Usage by account">
        <HostTimeProvider interval={hostTime}><DashboardAccounts accounts={reports.map((report) => (
          <UsageCard
            contentInset="row"
            key={`${report.runtime}:${report.account ?? ''}`}
            report={report}
            info={siblings.find((entry) => entry.id === report.runtime) ?? null}
            preference={prefsForUsage(report.runtime, report.account, snapshot.accountsByRuntime, snapshot.accountPrefs)}
            now={now}
            onRefresh={() => void store.refreshUsage(report.runtime)}
            onStopTracking={() => store.setUsageTracked(report.runtime, false)}
          />
        ))} /></HostTimeProvider>
      </div>
    </>
  )
}

const AgentDetail = ({
  info,
  now,
  onBack,
  onOpenAccount,
  onSignIn,
  onBrowseHistory,
}: {
  info: RuntimeInfo
  now: number
  onBack: () => void
  onOpenAccount: (runtime: RuntimeId, key: string) => void
  onSignIn: (runtime: RuntimeId) => void
  onBrowseHistory: (id: string) => void
}) => {
  const destinationActive = useDestinationActive()
  const capture=useActiveLifetime(destinationActive)

  const store = useStore()
  const snapshot = useSnapshot()
  const siblings = agentGroups(snapshot.runtimes).find((entry) => agentKey(entry.info) === agentKey(info))?.siblings ?? [info]
  const active = snapshot.activeRuntime === info.id
  const [health, setHealth] = useState<RuntimeHealth | null>(active ? snapshot.health : null)
  const [options, setOptions] = useState<readonly ConfigOption[]>([])
  const [confirmingRemove, setConfirmingRemove] = useState(false)

  useEffect(() => {
    if (!destinationActive) return

    void store.transport.request('runtime/warm', { runtime: info.id }).catch(() => {})
  }, [destinationActive, store, info.id])

  useEffect(() => {
    if (!destinationActive) return

    let cancelled = false
    void store.healthFor(info.id).then((loaded) => {
      if (!cancelled) setHealth(loaded)
    })
    void store.optionsFor(info.id).then((loaded) => {
      if (!cancelled) setOptions(loaded)
    })
    return () => {
      cancelled = true
    }
  }, [destinationActive, store, info.id, snapshot.healthByRuntime[info.id]?.state])

  const update = describeUpdate(info)
  const build = describeVersion(info)?.replace(`${info.presentation.name} `, '') ?? null

  const setOption = async (id: string, value: OptionValue): Promise<void> => {
    const owns=capture()
    await store.setOptionFor(info.id, id, value)
    if (owns()) { const next=await store.optionsFor(info.id);if(owns())setOptions(next) }
  }
  useEffect(() => { if (!destinationActive) { setConfirmingRemove(false) } }, [destinationActive])

  return (
    <>
      <DestinationBar place={info.presentation.name} />
      <Toolbar>
        <SettingsBack label="Back to Runtimes" onClick={onBack}>Runtimes</SettingsBack>
        {info.origin === 'registry' && <Button variant="secondary" size="sm" onClick={() => setConfirmingRemove(true)}>Remove…</Button>}
      </Toolbar>
      <PageOptions title={info.presentation.name} />
      {/* What it is and which build, on one line: the version used to float
          under the card on its own, and an update was a section further down
          that most visits never reached. */}
      <Rows>
        <Row
          face={<RuntimeFace runtime={info} />}
          title={
            <InlineParts>
              <span data-slot="runtime-name">{info.presentation.name}</span>
              {build && <Text role="muted" ink="muted" numeric data-runtime-version="">{build}</Text>}
              {info.update && <Chip tone="neutral" size="sm">{`${info.update.version} available`}</Chip>}
            </InlineParts>
          }
          {...(info.presentation.tagline ? { desc: info.presentation.tagline } : {})}
          // Default when new sessions run as any of its accounts: which one
          // is the Accounts section's to say, and the pool's to move.
          control={snapshot.runtimes.some((entry) => entry.id === defaultRuntimeOf(snapshot) && agentKey(entry) === agentKey(info))
            ? <Chip state={defaultChipState(info, snapshot, store.hostTime?.() ?? null)} label="Default" />
            : <Button variant="outline" size="sm" onClick={() => void store.chooseDefaultRuntime(firstInPool(
                inPoolOrder(snapshot.runtimes.filter((entry) => agentKey(entry) === agentKey(info)), snapshot.accountPools[agentKey(info)], { reports: snapshot.usage, now: Date.now() }),
                snapshot,
                info.id,
              ))}>Use for new sessions</Button>}
        />
      </Rows>

      {health?.state === 'unavailable' && (
        <>
          <SectionHead level="label" name="Why it will not start" />
          <Rows>
            <HealthBlock health={health} />
          </Rows>
        </>
      )}

      {/* The accounts belong to the agent, not to whichever of its runtimes
          this page was opened on: a fix for a second account opens the page
          on that account's runtime, and read from there the Default chip,
          the unfinished slots and Add account all answered for the wrong one. */}
      <AgentAccounts
        info={siblings[0] ?? info}
        siblings={siblings}
        state={agentReadiness(siblings, snapshot, store.hostTime?.() ?? null)}
        now={now}
        onOpenAccount={onOpenAccount}
        onSignIn={onSignIn}
      />

      {/* What each account has left and whether it lasts to its reset: the
          Dashboard's own card, so the figure and the pacing sentence here are
          the ones the Dashboard shows, never a second reading of the report. */}
      <AgentUsage siblings={siblings} />

      {/* New session settings, installation, resources and kept history. */}
      <NewSessionDefaults info={info} />

      {options.length > 0 && (
        <>
          <SectionHead level="label" name="Settings" />
          <OptionRows options={options} onSet={setOption} showNotes={info.capabilities?.optionNotes} />
        </>
      )}

      {update && (
        <>
          <SectionHead level="label" name="Update" />
          <Rows>
            <Row
              title={`${info.update?.version} available`}
              desc={
                <>
                  {update.text}
                  {update.command && (
                    <>
                      {' '}
                      <CodeText>{update.command}</CodeText>
                    </>
                  )}
                </>
              }
            />
          </Rows>
        </>
      )}

      {info.origin === 'registry' && <InstallSection info={info} />}
      <RuntimeResources runtime={info.id} />

      <AgentHistory info={info} onBrowse={onBrowseHistory} />

      {destinationActive && confirmingRemove && (
        <ConfirmDialog
          title="Remove runtime?"
          confirmLabel="Remove runtime"
          tone="destructive"
          onCancel={() => setConfirmingRemove(false)}
          onConfirm={() => {
            const owns=capture()
            void store.removeAgent(info.id).then((removed) => {
              if (removed && owns()) onBack()
            })
          }}
        >
          Removing {info.presentation.name} pauses its conversations and Team seats until you add it again.
          Its account, configuration and history stay where the runtime keeps them.
          A build downloaded by HarnessDesk is deleted.
        </ConfirmDialog>
      )}
    </>
  )
}

/* --- the page ------------------------------------------------------------ */

export const RuntimesSection = ({
  onSignIn,
  view, onView,
  onBrowseHistory = () => {},
  showAddRuntimeAction = true,
}: {
  onSignIn: (runtime: RuntimeId) => void
  view:RuntimeSettingsView
  onView:(view:RuntimeSettingsView)=>void
  onBrowseHistory?: (id: string) => void
  /** Settings owns this action beside its page title; standalone sections keep it here. */
  showAddRuntimeAction?: boolean
}) => {
  const destinationActive = useDestinationActive()

  const store = useStore()
  const snapshot = useSnapshot()
  const setView=onView
  const [query, setQuery] = useState('')
  const [focusRuntime, setFocusRuntime] = useState<RuntimeId | null>(null)
  const addedRow = useRef<HTMLButtonElement | null>(null)
  const focusAddedRow = useCallback((row: HTMLButtonElement | null) => {
    addedRow.current = row
  }, [])
  useEffect(() => {
    if (!destinationActive || focusRuntime === null || view.kind !== 'list' || !addedRow.current) return
    // The destination resets its scroll on navigation before the row takes focus.
    const frame = requestAnimationFrame(() => {
      addedRow.current?.focus()
      setFocusRuntime(null)
    })
    return () => cancelAnimationFrame(frame)
  }, [destinationActive, focusRuntime, view.kind, snapshot.runtimes])
  const [now, setNow] = useState(() => Date.now())
  const clockActive = destinationActive && (view.kind === 'list' || view.kind === 'agent')

  // Match the Dashboard clock while account reset readings are visible.
  useEffect(() => {
    if (!clockActive) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [clockActive])

  useEffect(() => {
    if (!destinationActive) return

    void store.loadAccounts()
  }, [destinationActive, store])

  const back = useCallback((): void => setView({ kind: 'list' }), [setView])
  const openAccount = (runtime: RuntimeId, key: string): void => setView({ kind: 'account', runtime, key })

  const groups = useMemo(() => agentGroups(snapshot.runtimes), [snapshot.runtimes])
  const hostTime = store.hostTime?.() ?? null
  const pacing = useMemo(() => {
    if (!hostTime || snapshot.usage.some(report => describeHostReport(report, hostTime).stale)) return null
    const nameFor = (report: UsageReport) => snapshot.runtimes.find(entry => entry.id === report.runtime)?.presentation.name ?? 'Runtime'
    const lower = pacingNote(snapshot.usage, nameFor, hostTime.lowerMs)
    const upper = pacingNote(snapshot.usage, nameFor, hostTime.upperMs)
    return lower === upper ? lower : null
  }, [snapshot.usage, snapshot.runtimes, hostTime?.lowerMs, hostTime?.upperMs])
  const needle = query.trim().toLowerCase()

  const listed = useMemo(
    () =>
      groups
        .map((group) => ({ ...group, state: agentReadiness(group.siblings, snapshot, hostTime, now) }))
        .filter((group) => agentMatches(group.siblings, snapshot, needle)),
    // `now`: a limit a failed turn stated clears at its reset, on this page's own clock.
    [groups, snapshot, needle, hostTime?.lowerMs, hostTime?.upperMs, now],
  )
  /* Split by what each agent needs from you. The reason anyone opens this
     page is usually one agent of many that will not take a turn, and sorting
     by that answer makes it the first line rather than the search. The groups
     are the status, so the page needs no status filter beside its search.
     "Needs you" is `isBlocking`, the same test the Runtimes nav dot
     uses (`Settings.tsx`) — not "not literally ready" — because an agent
     that has not answered `runtime/account` yet has not asked anyone for
     anything: it may turn out to need a sign-in, or not, but it does not
     belong beside a dead agent and a spent plan window before it says
     which. Nor does it belong under a heading that says "Ready": `unknown`
     promises never to assert that (`readiness.ts`'s own `worstReadiness`
     comment), so it gets a heading of its own, named the same word every
     other surface uses for it — never folded into either claim. */
  const sections = [
    // The three partition every state, so no agent can fall off this page
    // for want of a heading. `isBlocking` answers per state by an exhaustive
    // table, so the compiler makes a state added later say whether it blocks,
    // here and on the nav dot alike; one that does not lands under "Ready",
    // so a new quiet state needs a heading of its own decided here.
    // `agentReadiness` never answers `available`.
    { name: 'Needs you', agents: listed.filter(({ state }) => isBlocking(state)) },
    { name: READINESS_LABEL.unknown, agents: listed.filter(({ state }) => state === 'unknown' || state === 'starting') },
    { name: 'Ready', agents: listed.filter(({ state }) => !isBlocking(state) && state !== 'unknown' && state !== 'starting') },
  ].filter((section) => section.agents.length > 0)

  if (view.kind === 'add') {
    return <AddAgents onBack={back} onDone={runtime => {
      setQuery('')
      setFocusRuntime(runtime)
      back()
    }} />
  }

  if (view.kind === 'agent') {
    const info = snapshot.runtimes.find((entry) => entry.id === view.runtime)
    if (info) {
      return (
        <AgentDetail key={info.id} info={info} now={now} onBack={back} onOpenAccount={openAccount} onSignIn={onSignIn} onBrowseHistory={onBrowseHistory} />
      )
    }
  }

  if (view.kind === 'account') {
    const info = snapshot.runtimes.find((entry) => entry.id === view.runtime)
    const account = snapshot.accountsByRuntime[view.runtime]?.accounts.find(
      (entry) => accountKey(view.runtime, entry) === view.key,
    )
    if (info && account) {
      return (
        <AccountDetail
          key={view.key}
          info={info}
          account={account}
          onBack={() => {
            // Back to the agent it belongs to — its page is where its accounts are.
            const owner = groups.find((group) => group.siblings.some((entry) => entry.id === info.id))
            setView({ kind: 'agent', runtime: owner?.info.id ?? info.id })
          }}
          onSignIn={onSignIn}
        />
      )
    }
  }

  return (
    <>
      <DestinationBar place="Runtimes" />
      {showAddRuntimeAction && <Toolbar>
        <Button variant="outline" size="sm" onClick={() => setView({ kind: 'add' })}>
          <PlusIcon size={13} />Add a runtime
        </Button>
      </Toolbar>}
<PageExplanation>What your Agents run on: the runtimes HarnessDesk can start, and the accounts each is signed in as.</PageExplanation>
      {/* Which account to spend first, when an allowance is about to refill unspent: the page that lists the accounts
          is where that choice is made (Q15). The Dashboard and the Lead say the same sentence. */}
      {pacing && <Note>{pacing}</Note>}

      {/* Two agents fit on a screen and need no help being found; the filters
          arrive with the third, which is where scrolling starts. */}
      {groups.length > 2 && (
        <>
          <PageControls search={{label:"Search runtimes or accounts",placeholder:"Search runtimes or accounts",value:query,change:setQuery}}/>
        </>
      )}

      {listed.length === 0 ? (
        <Rows>
          <Row
            title={groups.length === 0 ? 'No runtime is added yet' : 'No runtime matches'}
            desc={
              groups.length === 0
                ? 'Add one to start a conversation on it.'
                : 'Nothing matches that search.'
            }
            control={
              groups.length === 0 ? showAddRuntimeAction ? (
                <Button size="sm" variant="default" onClick={() => setView({ kind: 'add' })}>
                  <PlusIcon size={13} />
                  Add a runtime
                </Button>
              ) : undefined : (
                <Button variant="secondary"
                  size="sm"
                  onClick={() => setQuery('')}
                >
                  Clear search
                </Button>
              )
            }
          />
        </Rows>
      ) : (
        sections.map((section) => (
          /* No accessible name of its own: the head names the group, and a
             label beside it was announced twice. */
          <div key={section.name} data-group={section.name}>
            <SectionHead level="label"
              name={withCount(section.name, section.agents.length)}
            />
            <Rows>
              {section.agents.map(({ info, siblings, state }) => (
                <AgentRow
                  key={info.id}
                  info={info}
                  siblings={siblings}
                  state={state}
                  query={needle}
                  now={now}
                  onOpen={() => setView({ kind: 'agent', runtime: info.id })}
                  onSignIn={onSignIn}
                  rowRef={destinationActive && siblings.some(entry => entry.id === focusRuntime) ? focusAddedRow : undefined}
                />
              ))}
            </Rows>
          </div>
        ))
      )}
      <RuntimeResources />
    </>
  )
}
