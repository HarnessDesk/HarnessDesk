import { FeatureSettings } from './FeatureSettings'
import { ACCOUNT_OFFERS_NO_CONNECTION, HarnessDeskMobileSection } from './HarnessDeskAccount'
import { PhoneAppRow } from './PhoneApp'
import { useSnapshot } from '../state/context'
import { Fragment, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { PHONE_REFUSALS_COUNTED, PHONE_REFUSAL_TTL_MS, type BrowserDeviceChange, type PhoneAlerts, type PhoneAlertsReason, type PhoneDeviceKind, type PhoneDeviceView, type PhoneLinkState, type PhoneRefusalReason, type PhoneRefusalView, type PhonePairing, type PhoneStartsView, type PhoneTier, type ScreenState } from '@harnessdesk/protocol'
import { Banner, Button, Chip, CodeText, ConfirmDialog, CopyButton, DialogBoundary, InlineParts, QrCode, Row, Rows, Section, SectionHead, Spinner, Switch, Text } from '../design'

import { useStore } from '../state/context'
import { ACCESSIBILITY_ELSEWHERE } from '../lib/mac-permissions'
import { sanitizeText } from '../lib/sanitize'
import { useDestinationActive } from '../panels/destination-page'
import { shortWhen } from '../lib/when'

const TIER_WORDS: Readonly<Record<PhoneTier, string>> = { read: 'Read', run: 'Run', answer: 'Answer', screen: 'Use apps', signIn: 'Sign agents in' }
const tiersText = (tiers: readonly PhoneTier[]) => tiers.map(tier => TIER_WORDS[tier]).join(', ') || 'None'
/* What each word lets the phone do, on the chip's hover: "Read, Run, Answer" alone said nothing (blind test round 15). */
const TIER_MEANING: Readonly<Record<PhoneTier, string>> = {
  read: 'see sessions, Teams and the dashboard',
  run: 'start, message, stop, rename and delete sessions',
  answer: "approve or deny requests and answer the Lead's questions",
  screen: "see and use this computer's apps",
  signIn: "sign this computer's agents in to their accounts",
}
const tiersTitle = (tiers: readonly PhoneTier[]) => tiers.length === 0 ? 'This phone can do nothing here.'
  : `This phone can ${tiers.map(tier => `${TIER_MEANING[tier]} (${TIER_WORDS[tier]})`).join('; ')}.`
/** When a phone was last connected, in the app's short form ("3:15 PM", "Yesterday 9:04 AM"), never a raw timestamp. */
export const lastSeen = (at: number | null, now: number) => at === null ? 'Not connected yet' : `Last seen ${shortWhen(at, now)}`
export const connection = (device: PhoneDeviceView, now: number = Date.now()) => device.route === 'nearby' ? 'Connected on this network'
  : device.route === 'account' ? 'Connected through your account' : lastSeen(device.lastSeenAt, now)
/**
 * Whether a notification reaches a paired phone while its app is closed, and why not: the reason `phone/alerts/read`
 * gives that phone, said here about it. A fact that varies per phone, so it earns the row's second line.
 */
export const ALERTS_WHILE_CLOSED: Readonly<Record<PhoneAlertsReason | 'yes' | 'unconfirmed', string>> = {
  yes: 'Alerts reach it with its app closed.',
  unconfirmed: 'Alerts go out through your account with its app closed; the phone has not said whether it allows them.',
  'no-account': 'Alerts reach it only while its app is open: this computer is not signed in to a HarnessDesk account.',
  'not-reachable': 'Alerts reach it only while its app is open: Reachable from your phone is off.',
  'not-linked': 'Alerts reach it only while its app is open: it is not signed in to the HarnessDesk account this computer uses.',
  'signed-in-not-linked': 'Alerts reach it only while its app is open: your HarnessDesk account does not link it to this computer. Show a new code and scan it with the phone to link it.',
  'no-push-key': 'Alerts reach it only while its app is open: it has no notification key. Remove it and pair it again.',
  'not-allowed': 'Alerts reach it only while its app is open: notifications are not allowed for the app on the phone.',
  'not-registered': 'Alerts reach it only while its app is open: it has not registered for notifications with your account yet.',
}
export const alertsWhileClosed = (alerts: PhoneAlerts): string =>
  ALERTS_WHILE_CLOSED[alerts.whileClosed ? alerts.unconfirmed ? 'unconfirmed' : 'yes' : alerts.reason ?? 'no-account']
/** What is left of a code's ten minutes, as the phone also says it: "4:32", whole seconds rounded up. */
export const expiresIn = (msLeft: number): string => {
  const seconds = Math.max(0, Math.ceil(msLeft / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}
/** Where the page reads the time. Tests hand it their own clock; the app reads the system's, the same one the host
 *  minted the code's `expiresAt` with, on this machine. */
export interface PairingClock {
  readonly now: () => number
  /** Runs `tick` every `ms` until the returned function is called. */
  readonly every: (ms: number, tick: () => void) => () => void
  /** Runs `done` once, `ms` from now, unless the returned function is called first. */
  readonly after: (ms: number, done: () => void) => () => void
}
export const SYSTEM_CLOCK: PairingClock = {
  now: () => Date.now(),
  every: (ms, tick) => { const timer = window.setInterval(tick, ms); return () => window.clearInterval(timer) },
  after: (ms, done) => { const timer = window.setTimeout(done, ms); return () => window.clearTimeout(timer) },
}

/**
 * Whether `at` has passed, read again the moment it does: the page drops a code when its ten minutes are up, without
 * waiting for anything else to change. One timer for the page; only the countdown's own line ticks every second.
 */
const usePassed = (at: number | null, clock: PairingClock): boolean => {
  const [tick, setTick] = useState(0)
  const passed = at !== null && clock.now() >= at
  useEffect(() => {
    if (at === null || passed) return
    return clock.after(Math.max(0, at - clock.now()), () => setTick(next => next + 1))
  }, [at, passed, clock, tick])
  return passed
}

/**
 * The code's line, counting down. A countdown, not a clock time: "until 4:12:47 PM" made the person do the sum (blind
 * test round 25). It re-renders itself every second, not the page around it.
 */
const PairingCountdown = ({ pairing, clock }: { readonly pairing: PhonePairing; readonly clock: PairingClock }) => {
  const [, setTick] = useState(0)
  useEffect(() => clock.every(1000, () => setTick(next => next + 1)), [clock])
  const left = `Expires in ${expiresIn(pairing.expiresAt - clock.now())}.`
  // A browser's link is pasted, not scanned: said here too, where the link is live.
  if (pairing.kind === 'browser') return <>{`Works once, on the HarnessDesk website. ${left}`}</>
  return <>{pairing.away ? `Scan it with the phone, on this network or away from it. It works once. ${left}`
    : `Scan it with the phone on this network. It works once. ${left}`}</>
}

/**
 * What became of the code on the page, as the host tells it: a phone used it (which is also what puts "Allow this
 * phone?" up), a newer code replaced it, or its time ran out. Either way it pairs nothing now, so the page stops offering it.
 */
const CODE_GONE = { used: 'A phone used this code.', expired: 'Expired. Choose New code.', replaced: 'A newer code replaced this one.' } as const
const LINK_GONE = { used: 'A browser used this link.', expired: 'Expired. Choose New link.', replaced: 'This link no longer works. Choose New link.' } as const
/** What a browser is, said where the person makes its link: it reads until they turn on more, on its row. */
export const BROWSER_LINK_DESC = 'Shows a link that works once, for ten minutes. Paste it on the HarnessDesk website to follow your work there. A browser only reads until you allow more here.'
/** A browser connects through the account's relay and no other way, so the link waits for that. */
export const BROWSER_LINK_NEEDS = 'To connect a browser, sign in to HarnessDesk on this computer and turn on Reachable from your phone.'
export const BROWSER_LINK_STOPPED = 'A browser reaches this computer through your HarnessDesk account, and that connection is stopped on this computer.'
/** What the person agrees to when the device asking is a browser. */
export const BROWSER_ALLOW_WORDS = 'Once allowed, it can read your sessions, Teams and the Lead\'s conversation, with their changes, usage and plugin cards. Starting work and answering stay off until you turn them on for this browser.'
/** The two things a browser may be let do, on its row, each on its own. */
export const BROWSER_START_DESC = 'Send messages, start and stop sessions and Teams'
export const BROWSER_ANSWER_DESC = 'Approve commands and answer questions'
/** Under a switch the desk turned off itself, until the person moves it again. */
export const BROWSER_UNUSED = 'Turned off after 30 days unused'
export const BROWSER_ANSWER_WORDS = 'It can approve commands that agents run on this computer. Turn this on only for a browser that is yours.'

const REFUSAL_WHY: Readonly<Record<PhoneRefusalReason, string>> = {
  'not-paired': 'it is not paired. Pair it with a new code.',
  removed: 'it was removed from this desk. Pair it again with a new code.',
  'code-expired': 'its pairing code had expired or been replaced. Show a new code and try again.',
  'code-used': 'its pairing code had already been used. Show a new code and try again.',
  'code-unknown': 'its pairing code is not one this desk can match.',
  'unknown-key': 'it could not prove it is the phone it claims to be.',
  'desk-full': 'this desk is already at its limit of paired devices. Remove one to add another.',
}
/** A name a phone chose, made safe to put between quotes: markup and terminal sequences out, then format (bidi, ZWSP), surrogate and double-quote characters. */
const plainName = (name: string) => sanitizeText(name).replace(/[\p{Cf}\p{Cs}]/gu, '').replace(/["“”„‟«»]/gu, "'").trim()
const agoText = (ms: number) => {
  const minutes = Math.floor(ms / 60_000)
  return minutes < 1 ? 'a moment ago' : minutes === 1 ? '1 minute ago' : `${minutes} minutes ago`
}
/** `Date.now()`, read again every half minute and when the oldest refusal is due to go, so "ago" and the notice stay true. */
const useClock = (due: number | null): number => {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 30_000)
    const expiry = due === null ? null : window.setTimeout(() => setNow(Date.now()), Math.max(0, due - Date.now()) + 50)
    return () => { window.clearInterval(timer); if (expiry !== null) window.clearTimeout(expiry) }
  }, [due])
  return now
}

/**
 * One notice for the phones the desk turned away lately. The name is whatever the phone claimed, so it is cleaned
 * before it is shown; no code, key or address is ever part of it. It goes when the entries expire or a phone pairs.
 */
/**
 * The notice the person closed, by its newest attempt: it stays closed for the page's life and across visits to it,
 * and comes back only for an attempt made after that one.
 */
let refusalsClosedThrough = 0
const RefusedDevices = ({ refusals, more }: { readonly refusals: readonly PhoneRefusalView[]; readonly more: number }) => {
  const oldest = refusals.reduce<number | null>((at, entry) => at === null ? entry.at : Math.min(at, entry.at), null)
  const now = useClock(oldest === null ? null : oldest + PHONE_REFUSAL_TTL_MS)
  const [closedThrough, setClosedThrough] = useState(refusalsClosedThrough)
  const recent = refusals.filter(entry => now - entry.at < PHONE_REFUSAL_TTL_MS)
  const newest = recent.reduce((at, entry) => Math.max(at, entry.at), 0)
  if (recent.length === 0 || newest <= closedThrough) return null
  return <Banner role="status" tone="warning" title="A device tried to connect" onDismiss={() => { refusalsClosedThrough = newest; setClosedThrough(newest) }}>
    {recent.map(entry => {
      const name = entry.name === null ? '' : plainName(entry.name)
      return <Text key={`${entry.reason}:${entry.name ?? ''}`} role="prose">
        {name === '' ? 'A device' : `“${name}”`} tried to connect {agoText(Math.max(0, now - entry.at))}, but {REFUSAL_WHY[entry.reason]}
      </Text>
    })}
    {more > 0 && <Text role="prose">and {more >= PHONE_REFUSALS_COUNTED ? `${PHONE_REFUSALS_COUNTED}+` : more} more</Text>}
  </Banner>
}

const refusal = (error: unknown): string => {
  const code = (error as { wireCode?: string })?.wireCode
  if (code === 'phone-link-unavailable') return 'The phone link is off on this desk.'
  return error instanceof Error ? error.message : 'The phone link did not answer.'
}

type ScreenPermission = keyof ScreenState['permissions']
const PERMISSION_NAMES: Readonly<Record<ScreenPermission, string>> = { screenRecording: 'Screen Recording', accessibility: 'Accessibility' }
const SWITCH_LABEL = 'Use this computer\'s apps from a phone'
/** Said where it is granted: an allowed phone lists every open window by its title, so the person knows before turning it on. */
export const SWITCH_DESC = 'A phone you allow sees your open windows by title, and shows one app\'s window and operates it. Press Esc at the desk to stop it.'
/** While the switch goes on the desk asks macOS for its grants, which can take seconds; the row says so meanwhile. */
const SWITCH_TURNING_ON = 'Turning on: checking Screen Recording and Accessibility with macOS.'
const SWITCH_TURNING_OFF = 'Turning off.'
/**
 * Removing the last paired phone turns the switch off (the host does, whichever side removed it). It can still be on
 * with no phone paired when it was turned on before any phone; the row says so (a fact that varies), so On does not
 * read as a phone using this computer's apps.
 */
/** Said in the Remove confirmation, at the moment it happens, when removing this phone is what turns the switch off. */
export const REMOVE_LAST_TURNS_OFF = 'It is the last paired phone, so Use this computer\'s apps from a phone turns off too.'
/** The result of that, beside the switch, until it is set again or a phone pairs: the switch did not go off by itself. */
export const SWITCH_OFF_WITH_LAST_PHONE = 'Turned off when the last phone was removed. Turn it on again whenever you like.'
export const SWITCH_NO_PHONE = 'No phone is paired, so none can use this computer\'s apps. Removing the last phone turns this off.'
/**
 * The per-phone list is there from the first paired phone. While the desk's switch is off a phone's switch still
 * works, and turning it on turns the desk's switch on too, in that one act: the phone is named, so the choice stays
 * phone by phone, and the person no longer has to find a switch higher up first (blind test round 19). Said once for
 * the group, since it is the same on every phone's row. The desk's switch never turns a phone's on.
 *
 * A phone's allowance outlives the desk's switch going off, so turning the switch back on from one phone's row would
 * silently bring back every phone allowed before it. That act allows only the phone it names: the others' Use apps
 * go off in the same act, and the note says so while any of them is still on.
 */
export const USE_APPS_NEEDS_SWITCH = 'Choose which phone may use this computer\'s apps. Also turns on using this computer\'s apps from a phone.'
export const USE_APPS_ONLY_THIS = 'Choose which phone may use this computer\'s apps. Also turns on using this computer\'s apps from a phone, for that phone only.'
/**
 * The same line once the switch is on. The note under Use apps is never taken away: removing it moved every phone's
 * switch up a line just as the person reached for it (blind test round 13), so it says the next step in each state,
 * the switch's own Turning on / off included, and the rows below it stay where they were.
 */
/** A phone's own Use apps switch: the act on that phone, apart from the computer's switch. */
export const useAppsLabel = (phone: string): string => `Let ${phone} use apps`

export const USE_APPS_CHOOSE = 'Choose which phone may use this computer\'s apps.'
/**
 * What a phone may do once allowed, in plain words. Read, Run and Answer are what Allow gives, and the chips on the
 * phone's row name them; the question says what they let the phone do instead. Use apps is never part of it.
 */
export const PHONE_ALLOW_WORDS = 'Once allowed, it can see your sessions, Teams and the Lead\'s conversation; start, reply to and stop sessions and write to the Lead; and answer permission requests and the Lead\'s cards. Using this computer\'s apps stays off until you turn it on for this phone.'

export interface PhoneScreenActions {
  readonly onEnable: (enabled: boolean) => void
  /** The switch's new position while the desk is still turning it there; null when nothing is under way. */
  readonly turning?: boolean | null
  /** Asks macOS for the grant, or opens its pane in System Settings once macOS has asked before. */
  readonly onAllowPermission: (permission: ScreenPermission) => void
  /** `alsoSwitch`: the desk's switch is off, so allowing this phone turns it on as well, in the same act. */
  readonly onUseApps: (device: PhoneDeviceView, allowed: boolean, alsoSwitch?: boolean) => void
  readonly onStop: () => void
}

/**
 * Use this computer's apps from a phone: the desk's switch, what macOS still
 * needs, which phones may, and the session one is running. Until the host's
 * first answer the switch is drawn, held, so the section never waits on it.
 */
const PhoneScreenSettings = ({ screen, devices, busy, actions }: {
  readonly screen: ScreenState | null
  readonly devices: readonly PhoneDeviceView[]
  readonly busy: boolean
  readonly actions: PhoneScreenActions
}) => {
  if (!screen) return <Section title="This computer's apps">
    <Rows><Row title={SWITCH_LABEL} desc={SWITCH_DESC} control={<Switch aria-label={SWITCH_LABEL} checked={false} disabled />} /></Rows>
  </Section>
  const turning = actions.turning ?? null
  const missing = !screen.permissions.screenRecording || !screen.permissions.accessibility
  const session = screen.session
  // A computer that cannot share its apps says why, on or off, and offers nothing to turn on; what is already on can
  // still be turned off. Its Use apps list stays only while a phone still holds the permission.
  const unsupported = screen.reason === 'macos'
  const listed = unsupported ? devices.some(device => device.tiers.includes('screen')) : devices.length > 0
  return <Section title="This computer's apps">
    <Rows>
      {/* With phones listed, Turning on / off is said in the note above their switches, so this row keeps its height. */}
      <Row title={SWITCH_LABEL} desc={listed ? SWITCH_DESC : turning === true ? SWITCH_TURNING_ON : turning === false ? SWITCH_TURNING_OFF
        : unsupported ? SWITCH_DESC : screen.enabled ? SWITCH_NO_PHONE : screen.offWithLastPhone ? SWITCH_OFF_WITH_LAST_PHONE : SWITCH_DESC}
        control={<InlineParts>{turning != null && <Spinner size="sm" aria-hidden />}
          <Switch aria-label={SWITCH_LABEL} aria-busy={turning != null} checked={turning ?? screen.enabled} disabled={busy || (unsupported && !screen.enabled)} onCheckedChange={enabled => actions.onEnable(enabled)} /></InlineParts>} />
      {session && <Row title={`${session.deviceName} is using ${session.app}`} desc={session.title || undefined} truncateDesc
        control={<Button variant="outline" disabled={busy} onClick={actions.onStop}>Stop</Button>} />}
    </Rows>
    {/* Right under the desk's switch, and there whether or not it is on: turning the switch on enables these in place
        rather than adding a list that moves the page under the pointer. */}
    {listed && <div>
      <SectionHead name="Use apps" level="label" />
      <Text role="meta" ink="secondary" aria-live="polite">{turning === true ? SWITCH_TURNING_ON : turning === false ? SWITCH_TURNING_OFF
        : screen.enabled ? USE_APPS_CHOOSE : devices.some(device => device.tiers.includes('screen')) ? USE_APPS_ONLY_THIS : USE_APPS_NEEDS_SWITCH}</Text>
      <Rows>{devices.map(device => {
        const allowed = device.tiers.includes('screen')
        // Named as the act on that phone, so it never reads as a second copy of
        // the computer's own switch above (blind test round 21).
        return <Row key={device.id} title={useAppsLabel(device.name)}
          control={<Switch aria-label={useAppsLabel(device.name)} checked={allowed} disabled={busy || turning != null || (unsupported && !allowed)}
            onCheckedChange={next => next && !screen.enabled ? actions.onUseApps(device, true, true) : actions.onUseApps(device, next)} />} />
      })}</Rows>
    </div>}
    {unsupported && <Banner tone="warning">This computer needs macOS 14 or later to share its apps with a phone.</Banner>}
    {screen.enabled && !unsupported && missing && <div>
      <SectionHead name="macOS permissions" level="label" />
      <Rows>{(['screenRecording', 'accessibility'] as const).map(permission => {
        const granted = screen.permissions[permission]
        return <Row key={permission} title={PERMISSION_NAMES[permission]} desc={!granted && permission === 'accessibility' ? ACCESSIBILITY_ELSEWHERE : undefined} titleChip={<Chip tone="neutral">{granted ? 'Granted' : 'Not granted'}</Chip>}
          control={granted ? undefined : <Button variant="outline" disabled={busy} title="Asks macOS, or opens System Settings if macOS has asked before"
            onClick={() => actions.onAllowPermission(permission)}>Allow {PERMISSION_NAMES[permission]}</Button>} />
      })}</Rows>
    </div>}
  </Section>
}

/** Per phone, named as the act on that phone, as Use apps is. */
export const signInsLabel = (phone: string): string => `Let ${phone} sign agents in`
const SIGN_INS_DESC = 'Changes which account an agent works as here, for everyone who uses this computer. The sign-in stays on this computer.'

/** Which phones may sign this computer's agents in. No phone may until it is turned on here, and Allow never gives it. */
const PhoneSignInSettings = ({ devices, busy, onChange }: {
  readonly devices: readonly PhoneDeviceView[]
  readonly busy: boolean
  readonly onChange: (device: PhoneDeviceView, allowed: boolean) => void
}) => <Section title="Sign agents in from a phone">
  <Text role="meta" ink="secondary">{SIGN_INS_DESC}</Text>
  <Rows>{devices.map(device => <Row key={device.id} title={signInsLabel(device.name)}
    control={<Switch aria-label={signInsLabel(device.name)} checked={device.tiers.includes('signIn')} disabled={busy}
      onCheckedChange={allowed => onChange(device, allowed)} />} />)}</Rows>
</Section>

const STARTS_LABEL = 'Let paired phones start a saved Flow'
const STARTS_DESC = 'A paired phone can start a Flow saved in an open project. It runs as a new Team, and its writers work in a checkout of their own.'

/**
 * The switch that lets a paired phone start a saved Flow as a Team run. Off until the person turns it on here; the
 * number of starts left today is the one fact on the row that moves.
 */
const PhoneStartsSettings = ({ starts, busy, onChange }: {
  readonly starts: PhoneStartsView
  readonly busy: boolean
  readonly onChange: (mayStart: boolean) => void
}) => <Section title="Start work from a phone">
  <Rows>
    <Row title={STARTS_LABEL}
      desc={starts.mayStart ? `${STARTS_DESC} ${starts.remaining} of ${starts.dailyStarts} starts left today.` : STARTS_DESC}
      control={<Switch aria-label={STARTS_LABEL} checked={starts.mayStart} disabled={busy} onCheckedChange={checked => onChange(checked)} />} />
  </Rows>
</Section>

const browserMay = (device: PhoneDeviceView): 'read' | 'more' => !device.olderWords && (device.tiers.includes('run') || device.tiers.includes('answer')) ? 'more' : 'read'

export const PhoneSettings = ({ state, pairing, error, busy, onPair, onRevoke, onCopyFailed, screen = null, screenActions, starts = null, onStarts, onSignIns, onBrowser, clock = SYSTEM_CLOCK }: {
  readonly state: PhoneLinkState
  readonly pairing: PhonePairing | null
  readonly error: string | null
  readonly busy: boolean
  /** A new code for a phone, or with `'browser'` a link for a browser. Either retires the other. */
  readonly onPair: (kind?: PhoneDeviceKind) => void
  readonly onRevoke: (device: PhoneDeviceView) => void
  /** The clipboard refused the pairing link. */
  readonly onCopyFailed?: () => void
  readonly screen?: ScreenState | null
  readonly screenActions?: PhoneScreenActions
  /** Whether a paired phone may start a saved Flow, as the host holds it; the row is left out until it is read. */
  readonly starts?: PhoneStartsView | null
  readonly onStarts?: (mayStart: boolean) => void
  /** Whether that phone may sign this computer's agents in. */
  readonly onSignIns?: (device: PhoneDeviceView, allowed: boolean) => void
  /** What a browser may do from now on; `agree`, that the person also said yes to today's words for it. */
  readonly onBrowser?: (device: PhoneDeviceView, change: BrowserDeviceChange) => void
  /** Where the countdown reads the time; the system clock unless a test hands it one. */
  readonly clock?: PairingClock
}) => {
  const [removing, setRemoving] = useState<PhoneDeviceView | null>(null)
  const [asking, setAsking] = useState<{ readonly device: PhoneDeviceView; readonly what: 'read' | 'answer' } | null>(null)
  const expired = usePassed(pairing?.expiresAt ?? null, clock)
  const used = !!pairing && state.usedCodes.includes(pairing.id)
  // A used code's story ends when the phone that used it has been answered. Allowed, it is a paired phone that was not
  // paired when the code was shown, however fast the answer came; turned away after "Allow this phone?" was seen, the
  // ask is gone with no new phone. From then on "A phone used this code." is history, so the row offers a code again,
  // and it stays that way when that phone is later removed.
  const [shownWith, setShownWith] = useState<{ readonly id: string; readonly devices: ReadonlySet<string> } | null>(null)
  const [asked, setAsked] = useState<string | null>(null), [settled, setSettled] = useState<string | null>(null)
  const pairingId = pairing?.id ?? null
  useEffect(() => {
    if (pairingId) setShownWith({ id: pairingId, devices: new Set(state.devices.map(device => device.id)) })
    // Only the devices paired at the moment the code appears count as already there.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pairingId])
  useEffect(() => {
    if (!pairingId || !used || settled === pairingId) return
    // An assistant is connected and answered on its own page: one that comes or asks meanwhile did not use this code.
    const joined = shownWith?.id === pairingId && state.devices.some(device => device.kind !== 'assistant' && !shownWith.devices.has(device.id))
    if (state.pending.some(one => one.kind !== 'assistant')) setAsked(pairingId)
    else if (joined || asked === pairingId) setSettled(pairingId)
  }, [pairingId, used, state.pending, state.devices, shownWith, asked, settled])
  if (!state.enabled) return error ? <Banner role="alert" tone="warning">{error}</Banner> : <Banner>The phone link is off on this desk.</Banner>
  const shown = pairing && settled === pairing.id ? null : pairing
  // New code here retires the code on the page before its answer comes back; while that request is out the page keeps
  // the old code up rather than calling it replaced for the moment between the two.
  const gone = !shown ? null : used ? 'used'
    : state.replacedCodes.includes(shown.id) && !busy ? 'replaced' : expired ? 'expired' : null
  const live = shown && !gone ? shown : null
  // One code is live at a time, of either kind: each section shows the one that is its own.
  const forBrowser = shown?.kind === 'browser'
  const phones = state.devices.filter(device => (device.kind ?? 'phone') === 'phone')
  const browsers = state.devices.filter(device => device.kind === 'browser')
  // A browser has no way in but the account's relay; the desk refuses its link without it, and the row says so first.
  // The three states the desk itself makes a link in. A relay that stopped on purpose (another copy of this desk took
  // its place, or the account refused it) is neither: signing in and Reachable may both be done already.
  const browserReady = state.relay === 'connecting' || state.relay === 'connected' || state.relay === 'unreachable'
  return <>
    {error && <Banner role="alert" tone="warning">{error}</Banner>}
    <RefusedDevices refusals={state.refusals} more={state.refusalsMore} />
    <Section title="Add a phone">
      <Rows>
        <Row title="Pairing code" desc={forBrowser ? 'Shows a code that works once, for ten minutes.' : gone ? CODE_GONE[gone] : live ? <PairingCountdown pairing={live} clock={clock} /> : 'Shows a code that works once, for ten minutes.'}
          control={<Button variant="outline" disabled={busy} onClick={() => onPair()}>{shown && !forBrowser ? 'New code' : 'Show code'}</Button>} />
        {live && !forBrowser && <Row title="Scan with the phone" desc="Open HarnessDesk on the phone and point it here." control={<QrCode text={live.url} label="Pairing code" />} />}
        {/* The link itself, whole and selectable: the code beside it already shows the same thing to anyone who can
            see this page, and a copy that did not reach the phone left no other way to carry it there. */}
        {live && !forBrowser && <Row title="Or paste the link on the phone" desc={<CodeText size="inherit"><span className="select-all break-all" data-slot="pairing-link">{live.url}</span></CodeText>}
          control={<CopyButton text={live.url} label="Copy the pairing link" caption="Copy link" onError={onCopyFailed} />} />}
      </Rows>
    </Section>
    {/* A browser is its own kind of device, made by its own button: the desk fixes what it is here, and nothing the
        browser says later changes it. It reads, and its link carries no address on this network. */}
    <Section title="Add a browser">
      <Rows>
        <Row title="Browser link" desc={state.relay === 'off' ? BROWSER_LINK_NEEDS : state.relay === 'unavailable' ? ACCOUNT_OFFERS_NO_CONNECTION : !browserReady ? BROWSER_LINK_STOPPED : forBrowser && gone ? LINK_GONE[gone] : forBrowser && live ? <PairingCountdown pairing={live} clock={clock} /> : BROWSER_LINK_DESC}
          control={<Button variant="outline" disabled={busy || !browserReady} onClick={() => onPair('browser')}>{shown && forBrowser ? 'New link' : 'Show link'}</Button>} />
        {live && forBrowser && <Row title="Paste it on the HarnessDesk website" desc={<CodeText size="inherit"><span className="select-all break-all" data-slot="browser-link">{live.url}</span></CodeText>}
          control={<CopyButton text={live.url} label="Copy the browser link" caption="Copy link" onError={onCopyFailed} />} />}
      </Rows>
    </Section>
    {/* A phone that showed the code is asked about once, in PhoneAsk's dialog, whatever page is open: a second
        Allow / Not now on this page was the same question twice. */}
    <Section title="Phones">
      {phones.length === 0 ? <Text role="prose">No phone is paired.</Text> : <Rows>{phones.map(device =>
        <Row key={device.id} title={device.name} titleChip={<Chip tone="neutral" title={tiersTitle(device.tiers)}>{tiersText(device.tiers)}</Chip>} desc={device.alerts ? `${connection(device, clock.now())}. ${alertsWhileClosed(device.alerts)}` : connection(device, clock.now())}
          control={<Button variant="destructive" disabled={busy} onClick={() => setRemoving(device)}>Remove</Button>} />)}</Rows>}
    </Section>
    {/* Listed only once there is one: a desk with no browser has nothing to say about them here. */}
    {browsers.length > 0 && <Section title="Browsers">
      <Rows>{browsers.map(device => <Fragment key={device.id}>
        <Row title={device.name} titleChip={browserMay(device) === 'read' && <Chip tone="neutral" title={device.olderWords ? 'This browser can read the lists of your sessions and Teams, a Team’s Run and its changes, but no conversations.' : 'This browser can read your sessions and Teams, and change nothing.'}>Read only</Chip>} desc={connection(device, clock.now())}
          control={<Button variant="destructive" disabled={busy} onClick={() => setRemoving(device)}>Remove</Button>} />
        {onBrowser && (device.olderWords
          ? <Row title="Read conversations" desc="Added to browsers after you allowed this one" control={<Button variant="outline" disabled={busy} aria-label={`Let ${device.name} read conversations`} onClick={() => setAsking({ device, what: 'read' })}>Allow</Button>} />
          : <>
            <Row title="Start work" desc={device.unusedOff?.includes('run') ? BROWSER_UNUSED : BROWSER_START_DESC} control={<Switch aria-label={`Let ${device.name} start work`} disabled={busy} checked={device.tiers.includes('run')} onCheckedChange={on => onBrowser(device, { turn: { tier: 'run', on } })} />} />
            <Row title="Answer" desc={device.unusedOff?.includes('answer') ? BROWSER_UNUSED : BROWSER_ANSWER_DESC} control={<Switch aria-label={`Let ${device.name} answer`} disabled={busy} checked={device.tiers.includes('answer')} onCheckedChange={on => on ? setAsking({ device, what: 'answer' }) : onBrowser(device, { turn: { tier: 'answer', on: false } })} />} />
          </>)}
      </Fragment>)}</Rows>
    </Section>}
    {starts && onStarts && <PhoneStartsSettings starts={starts} busy={busy} onChange={onStarts} />}
    {onSignIns && phones.length > 0 && <PhoneSignInSettings devices={phones} busy={busy} onChange={onSignIns} />}
    {screenActions && <PhoneScreenSettings screen={screen} devices={phones} busy={busy} actions={screenActions} />}
    {asking && onBrowser && <ConfirmDialog title={asking.what === 'answer' ? `Let ${asking.device.name} answer?` : `Let ${asking.device.name} read conversations?`} confirmLabel={asking.what === 'answer' ? 'Turn on' : 'Allow'} cancelLabel="Cancel" busy={busy}
      onConfirm={() => { onBrowser(asking.device, asking.what === 'answer' ? { turn: { tier: 'answer', on: true } } : { agree: true }); setAsking(null) }} onCancel={() => setAsking(null)}>
      <Text role="prose">{asking.what === 'answer' ? BROWSER_ANSWER_WORDS : BROWSER_ALLOW_WORDS}</Text>
    </ConfirmDialog>}
    {removing && removing.kind === 'browser' && <ConfirmDialog title={`Remove ${removing.name}?`} confirmLabel="Remove browser" cancelLabel="Keep browser" tone="destructive" busy={busy}
      onConfirm={() => { onRevoke(removing); setRemoving(null) }} onCancel={() => setRemoving(null)}>
      <Text role="prose">The browser is disconnected now and needs a new link to come back.</Text>
    </ConfirmDialog>}
    {removing && removing.kind !== 'browser' && <ConfirmDialog title={`Remove ${removing.name}?`} confirmLabel="Remove phone" cancelLabel="Keep phone" tone="destructive" busy={busy}
      onConfirm={() => { onRevoke(removing); setRemoving(null) }} onCancel={() => setRemoving(null)}>
      <Text role="prose">The phone is disconnected now and has to be paired again to come back.{screen?.enabled && phones.length === 1 ? ` ${REMOVE_LAST_TURNS_OFF}` : ''}</Text>
    </ConfirmDialog>}
  </>
}

const usePhone = () => {
  const store = useStore()
  const state = useSyncExternalStore(store.phone.subscribe, () => store.phone.state)
  const screen = useSyncExternalStore(store.phone.subscribe, () => store.phone.screen)
  const starts = useSyncExternalStore(store.phone.subscribe, () => store.phone.starts)
  const [error, setError] = useState<string | null>(null), [busy, setBusy] = useState(false), [pairing, setPairing] = useState<PhonePairing | null>(null)
  // Subscribed, not read in passing: a reset that ends on the same state would otherwise let React bail out of the
  // render and skip the effects keyed on it.
  const generation = useSyncExternalStore(store.phone.subscribe, () => store.phone.generation)
  useEffect(() => { setPairing(null) }, [store, generation])
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true); setError(null)
    try { await action() } catch (cause) { setError(refusal(cause)) } finally { setBusy(false) }
  }
  return { store, state, screen, starts, error, setError, busy, pairing, setPairing, run, generation }
}

const EnabledPhoneSettingsSection = ({ codeAsked = false, onCodeAsked }: {
  /**
   * Mobile was just turned on from Enable Mobile, on this page: show a pairing
   * code once the link is up, unless a phone is already paired, whose return
   * is what turning it on was for.
   */
  readonly codeAsked?: boolean
  readonly onCodeAsked?: () => void
}) => {
  const { store, state, screen, starts, error, setError, busy, pairing, setPairing, run, generation } = usePhone(), active = useDestinationActive()
  const [turning, setTurning] = useState<boolean | null>(null)
  // New code was chosen in the dialog about a phone that has gone (`PhoneAsk`): made whoever else is paired.
  const wanted = useSyncExternalStore(store.phone.subscribe, () => store.phone.codeWanted)
  // The generation whose first read of the link has come back. Until then `state` can be an earlier one (another
  // page's, or a state pushed before this mount), whose phones are not yet this link's.
  const [readIn, setReadIn] = useState<number | null>(null)
  useEffect(() => {
    // Only on a page in view, a code being made for a person looking at it; and only once this link's own phones
    // are known, so a phone already paired is never handed a code nobody asked for.
    if (!(codeAsked || wanted) || !active || readIn !== generation || !state.enabled || busy) return
    onCodeAsked?.()
    store.phone.wantCode(false)
    // A phone already paired is what turning Mobile on was for; a browser on the list is not a phone.
    if (!wanted && state.devices.some(device => (device.kind ?? 'phone') === 'phone')) return
    void run(async () => setPairing(await store.phone.pairing()))
    // `run` and `setPairing` are this render's; the ask is answered once, when the link is up.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [codeAsked, wanted, active, readIn, generation, state.enabled, busy, store])
  // A link that failed to come up answers the ask with its refusal; the code is not asked for again later, unasked.
  useEffect(() => { if (codeAsked && error) onCodeAsked?.() }, [codeAsked, error, onCodeAsked])
  useEffect(() => { if (wanted && error) store.phone.wantCode(false) }, [wanted, error, store])
  // Reads, unlike actions, never hold the page busy: the screen state waits on macOS's grants and can take seconds,
  // and a read still out must not disable what can already be pressed. A reset (the link went away, Mobile turned
  // off and on) discards whatever was in flight, so the page reads again in the new generation rather than keep
  // what it showed before — and the discarded read's refusal is not shown.
  useEffect(() => {
    if (!active) return
    let current = true
    const read = (what: () => Promise<unknown>) => { void what().catch(cause => { if (current) setError(refusal(cause)) }) }
    read(() => store.phone.refresh().then(() => { if (current) setReadIn(generation) }))
    // Grants change in System Settings, outside this window: read them again whenever the window comes back.
    // The day's count moves while the window is away (a phone started something), so it is read again with the grants.
    const reread = () => { read(() => store.phone.refreshScreen()); read(() => store.phone.refreshStarts()) }
    reread()
    window.addEventListener('focus', reread)
    return () => { current = false; window.removeEventListener('focus', reread) }
  }, [active, store, generation])
  if (!state.enabled && !error) return <Banner>Reading phone connections…</Banner>
  return <PhoneSettings state={state} pairing={pairing} error={error} busy={busy}
    onPair={kind => void run(async () => setPairing(await store.phone.pairing(kind)))}
    onCopyFailed={() => store.notice('warning', 'Could not copy to the clipboard.')}
    onRevoke={device => void run(() => store.phone.revoke(device.id))}
    starts={starts} onStarts={mayStart => void run(() => store.phone.setMayStart(mayStart))}
    onBrowser={(device, change) => void run(() => store.phone.changeBrowser(device.id, change))}
    onSignIns={(device, allowed) => void run(() => store.phone.setTiers(device.id,
      allowed ? [...device.tiers.filter(tier => tier !== 'signIn'), 'signIn'] : device.tiers.filter(tier => tier !== 'signIn')))}
    screen={screen} screenActions={{
      turning,
      onEnable: enabled => { setTurning(enabled); void run(() => store.phone.setScreenEnabled(enabled)).finally(() => setTurning(null)) },
      onAllowPermission: permission => void run(async () => {
        const asked = await store.requestComputerPermissions()
        if (!asked.permissions[permission]) await store.openComputerPermissionSettings(permission)
        await store.phone.refreshScreen()
      }),
      onUseApps: (device, allowed, alsoSwitch) => {
        const tiers = () => store.phone.setTiers(device.id,
          allowed ? [...device.tiers.filter(tier => tier !== 'screen'), 'screen'] : device.tiers.filter(tier => tier !== 'screen'))
        if (!alsoSwitch) return void run(tiers)
        // Only the phone named: the others' allowances, kept from before the switch went off, go first, so nothing
        // ever stands at a wider grant than the one asked for. Then the desk's switch, then this phone, so a phone is
        // never allowed into a computer whose switch refused to turn on. A failure part-way leaves a narrower state.
        setTurning(true)
        void run(async () => {
          for (const other of state.devices) {
            if (other.id !== device.id && other.tiers.includes('screen')) await store.phone.setTiers(other.id, other.tiers.filter(tier => tier !== 'screen'))
          }
          await store.phone.setScreenEnabled(true)
          await tiers()
        }).finally(() => setTurning(null))
      },
      onStop: () => void run(() => store.phone.stopScreen()),
    }} />
}

/**
 * The match code both screens show while a phone asks to join: the device id's first eight characters, as they are,
 * in two groups of four parted by a thin space, the way the phone sets them, so the two read the same at a glance.
 */
export const phoneMatchCode = (deviceId: string): string => `${deviceId.slice(0, 4)}\u2009${deviceId.slice(4, 8)}`

/** A phone is asking to join. Whatever page is open, the person at the desk is asked once. */
export const PhoneAsk = () => {
  const { store, state } = usePhone()
  // An assistant from the account waits in the same list and is asked about on the assistants' own page (`AssistantAsk`).
  const asks = state.pending.filter(one => one.kind !== 'assistant'), there = asks.filter(one => !one.left)
  // One that is there can be answered, so it goes before one that is away. The question on screen stays while its phone
  // is there: another coming back must not put its own Allow under a press meant for this one.
  const [shown, setShown] = useState<string | null>(null)
  const ask = there.find(one => one.id === shown) ?? there[0] ?? asks[0]
  const asked = ask?.id ?? null
  useEffect(() => { setShown(asked) }, [asked])
  if (!ask) return null
  return <DialogBoundary subject={ask.id} onClose={() => { void store.phone.deny(ask.id).catch(() => {}) }}><PhoneAskDialog key={ask.id} ask={ask} /></DialogBoundary>
}

const PhoneAskDialog = ({ ask }: { readonly ask: PhoneLinkState['pending'][number] }) => {
  const { store, busy, run, error } = usePhone()
  // What is asking is the desk's own record of the code it showed, never the device's word for itself.
  const browser = ask.kind === 'browser'
  if (ask.left === 'gone') return <ConfirmDialog title="This phone has gone" confirmLabel="New code" cancelLabel="Close" busy={busy}
    onConfirm={() => void run(async () => {
      await store.phone.deny(ask.id)
      store.phone.wantCode(true)
      store.openDestination({ kind: 'settings', route: { kind: 'section', section: 'phone', focus: null } })
    })} onCancel={() => void run(() => store.phone.deny(ask.id))}>
    <Text as="p" role="prose">{ask.name} left before it was allowed. To pair it, scan a new code.</Text>
    {error && <Banner role="alert" tone="warning">{error}</Banner>}
  </ConfirmDialog>
  return <ConfirmDialog title={browser ? 'Allow this browser?' : 'Allow this phone?'} confirmLabel="Allow" cancelLabel="Not now" busy={busy} pending={ask.left !== undefined}
    onConfirm={() => void run(() => store.phone.allow(ask.id))} onCancel={() => void run(() => store.phone.deny(ask.id))}>
    {ask.left ? <Text as="p" role="prose">{ask.left === 'full' ? `${ask.name} is not connected, and this desk is already at its limit of paired devices. Remove one to add another.`
      : `${ask.name} is not connected. Open HarnessDesk on it and try the same code again.`}</Text> : <>
      <Text as="p" role="prose">{ask.name} showed this desk's {browser ? 'browser link' : 'pairing code'}. Match on both screens:</Text>
      <Text as="p" role="page"><CodeText as="code" size="inherit">{phoneMatchCode(ask.deviceId)}</CodeText></Text>
    </>}
    <Text as="p" role="prose">{browser ? BROWSER_ALLOW_WORDS : PHONE_ALLOW_WORDS}</Text>
    {error && <Banner role="alert" tone="warning">{error}</Banner>}
  </ConfirmDialog>
}

export const PhoneSettingsSection = () => {
  const { features } = useSnapshot()
  const [codeAsked, setCodeAsked] = useState(false)
  /*
   * Mobile has one way on: Enable Mobile. Turned on while this page is open,
   * with no phone paired yet, the pairing code follows, which is the step a
   * phone's instructions name (blind test round 16). Round 16 had put a second
   * button, Turn on Mobile and show code, under that switch; round 21 found the
   * two did the same thing, so the switch does both. Only the switch asks:
   * Mobile coming on any other way (a repair, another window, the host) makes
   * no code. Turned off before the code showed, the ask is gone. Unmounting
   * the page drops it with this state.
   */
  const mobile = features ? features.mobile : null
  useEffect(() => { if (mobile === false) setCodeAsked(false) }, [mobile])
  const answered = useCallback(() => setCodeAsked(false), [])
  const asked = useCallback(() => setCodeAsked(true), [])
  return <><FeatureSettings feature="mobile" onTurnedOn={asked} />
    <PhoneAppRow />
    {features?.mobile && !features.problem && <EnabledPhoneSettingsSection codeAsked={codeAsked} onCodeAsked={answered} />}
    <HarnessDeskMobileSection />
  </>
}
