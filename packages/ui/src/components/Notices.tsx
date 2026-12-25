import { describeHostReport } from '../lib/usage'
import { effectiveWindowMode } from '../editor'
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { RuntimeMark } from './RuntimeBrandIcons'
import { Prose } from './Prose'

import type { RuntimeId, Session } from '@harnessdesk/protocol'

import { allItems, carryOnFor, isNoticeTurn, sessionKey, splitSessionKey, usageIsFresh, type CarryOnState, type SessionId, type SessionKey } from '@harnessdesk/protocol'

import {
  useIsFocusedPane,
  usePane,
  useRuntime,
  useRuntimeAccount,
  useRuntimeHealth,
  useSessionKey,
  useSnapshot,
  useStore,
} from '../state/context'
import type { AppSnapshot, AppStore } from '../state/store'
import {
  ComposerNotice,
  NoticeCard,
  NoticeStrip,
  showToast,
  type InboxMessage,
  type NoticeAct,
  type NoticeMessage,
  type NoticeTone,
} from '../design'
import { plainWords } from '../lib/health'
import { homeRelativeText, shortPath } from '../lib/paths'
import { describeLimits, hostLimits } from '../lib/limits'
import { composerPaceVisible } from '../lib/composer-usage'
import { teamInboxAction } from '../lib/team-inbox'
import { conditionFor } from '../lib/usage-alerts'
import { canTakeTurn, inPoolOrder, nextInPool, runtimeOut, whenOutOf } from '../lib/account-pool'
import { accountKey, accountName, agentKey } from '../lib/accounts'
import { isSilenced, offersMute, surfaceFor, wasKept, type NoticeIdentity, type NoticePolicy, type NoticeSurface } from '../lib/notice-policy'
import { useShell, type ShellActions } from '../panels/views'
import { useMount } from '../panels/mount'
import { areaVisible, fixedSubject, focusedComposerVisible, mainNoticeHost, noticeArea, rightPanelDrawn, visibleViews, type AreaId } from '../state/workbench'
import { findPane } from '../state/layout'
import { useImportOffer } from './ImportOffer'

/**
 * Transient messages — the result of something just done, or a failure the
 * store could not say in place — become toasts, one shape through the
 * design system's `showToast`. An error or warning stays a minute, with a
 * close, and is kept in the inbox; one that carries an action stays until
 * it is closed. The rest leave on their own. The store's list is only a
 * queue into the toaster.
 */
export const Notices = () => {
  const store = useStore()
  const notices = useSnapshot().notices

  useEffect(() => {
    for (const notice of notices) {
      if (notice.class !== 'result') { store.dismissNotice(notice.id); continue }
      showToast(
        {
          // A toast with an action is really about the thing it undoes — two
          // archives in a row must leave two ways back — so it keeps a fresh
          // id per occurrence. A plain toast's words are the whole story, so
          // asking again for the identical words replaces the one already on
          // screen instead of stacking a second beside it, which is what a
          // deliberate retry of a failing action used to do. A notice about one
          // named thing (one conversation archived) replaces its own toast.
          id: notice.subject ?? (notice.action ? notice.id : `${notice.level}:${notice.message}`),
          tone: TOAST_TONE[notice.level] ?? 'neutral',
          title: shortenNoticeText(notice.message, store.getSnapshot().home),
          ...(notice.action ? { action: { label: notice.action.label, onSelect: () => notice.action?.run() } } : {}),
          ...(notice.place ? { body: notice.place.text, place: { label: notice.place.label, onSelect: () => notice.place?.run() } } : {}),
        },
        notice.level === 'info' ? { expiresAt: notice.action?.expiresAt }
          // An action is something to answer: it stays until closed.
          : notice.action ? { persist: true, stay: true } : { persist: true },
      )
      // A failure that leaves on its own is still readable in the inbox,
      // unless its kind was muted. One that waits for an answer is not copied.
      const kind = `toast:${notice.level}`
      if (notice.level !== 'info' && !notice.action && !store.getSnapshot().noticePolicy.muted.includes(kind)) {
        store.keep({ id: `toast:${notice.level}:${notice.message}`, kind, tone: TOAST_TONE[notice.level] ?? 'neutral', title: shortenNoticeText(notice.message, store.getSnapshot().home), at: Date.now() })
      }
      store.dismissNotice(notice.id)
    }
  }, [notices, store])

  // Kept in the inbox from here, always mounted, rather than from wherever a
  // composer happens to be: a board-only layout with no composer on screen
  // at all must not be the reason a kind moved to "Inbox only" is never kept.
  useKeepsStandingInInbox()

  return null
}

const TOAST_TONE: Record<string, NoticeTone> = {
  error: 'danger',
  warning: 'warning',
  info: 'info',
}

/**
 * Every persistent banner can be put away — and now, put away for good.
 *
 * A card that states a condition and offers one filled button and no way out
 * does not read as information — it reads as a demand, and the one that
 * offered another agent read as being pushed off the one you had chosen.
 * Nothing here is a decision the app is entitled to insist on: an agent about
 * to run out is still working, and an agent that cannot start says so again
 * the moment you try to start it.
 *
 * The dismissal is remembered against the *fact*, not the sentence. The
 * sentence carries a countdown that moves every minute; `key` carries the
 * window that countdown is inside. So putting away "runs out in 17h" keeps it
 * away for that window, and the next window is a new banner — because it is
 * genuinely new news, the first time.
 *
 * The second time it is not. A five-hour lane turns over five times a day, so
 * a warning honestly keyed to its window still arrives at nearly every launch,
 * and by the third one the user has said what they think of it twice. That is
 * what `kind` is for: strip the window off the key and you have the sentence
 * itself, which is the thing someone gets tired of and the thing they can
 * silence. Where that is stored, and the way back, live in
 * `lib/notice-policy.ts` and Settings › Notifications.
 */

/** One condition, ready to draw. */
interface Notice extends NoticeIdentity {
  readonly tone: NoticeTone
  readonly title: string
  readonly body?: ReactNode
  readonly action?: NoticeAct
  /**
   * The words of `body`, when `body` is not itself already a string.
   *
   * The inbox stores plain text, never React elements, so a notice whose body
   * carries markup (a `<code>` run naming a command) has to say the same
   * thing in words as well — dropping it silently is how the sign-in
   * instruction went missing from the kept copy.
   */
  readonly inboxBody?: string
  /**
   * Somewhere a kept copy of this notice can send a person back to, resolved
   * by `resolveOpen` when the inbox draws it — a sign-in target for an agent
   * that is not signed in. Named the way `InboxEntry.open` already promises:
   * a place the app knows how to go, not a callback that cannot survive a
   * relaunch.
   */
  readonly inboxOpen?: string
  /** For a quota forecast, what is left of the limit it names (`UsageCondition.left`). */
  readonly quotaLeft?: number
}

/** The identity of a notice, without what it looks like. */
const identify = (notice: Notice): NoticeIdentity => ({
  key: notice.key,
  kind: notice.kind,
  lifetime: notice.lifetime,
})

/**
 * The one standing condition for the active agent — a dropped link, an agent
 * that cannot start or is not signed in, a plan that is spent or running out
 * — with how it is put away. Where it is drawn is the surfaces' business
 * (`surfaceFor`); this only says what is true.
 *
 * Each states the condition as its title and what it means underneath,
 * because "Usage limit reached" and "past sessions are still readable"
 * answer two different questions and only one of them is the alarm.
 */
interface Standing {
  readonly message: NoticeMessage
  readonly identity: NoticeIdentity
  readonly runtime: RuntimeId
  /** The plain-text form of `message.body`, for the inbox copy (see `Notice.inboxBody`). */
  readonly inboxBody?: string
  /** See `Notice.inboxOpen`. */
  readonly inboxOpen?: string
  /** See `Notice.quotaLeft`. */
  readonly quotaLeft?: number
  readonly dismiss: () => void
  readonly mute?: () => void
}

/** A sign-in empty page owns its explanation; a transcript still needs a notice. */
const bodyShowsSignIn = (standing: Standing | null, conversation: boolean, key: string | null, session: Session | null | undefined): boolean =>
  conversation && standing?.identity.kind === 'agent:signin' &&
    (!key || Boolean(session && session.runtime === standing.runtime &&
      !session.turns.some(turn => !isNoticeTurn(turn)) &&
      !(session.itemsLoaded && session.updatedAt > session.createdAt)))

/**
 * A draft's page already says why its runtime cannot start and how to put it
 * right, on that runtime's own row, so the same sentence above the composer
 * was one screen saying one thing twice. A conversation that has turns to show
 * instead keeps its notice.
 */
const draftShowsHealth = (standing: Standing | null, conversation: boolean, key: string | null): boolean =>
  conversation && !key && standing?.identity.kind === 'agent:health'

/** The incident states in which carry-on, not the banner, answers for the conversation. */
const CARRY_ON_LIVE: ReadonlySet<CarryOnState> = new Set<CarryOnState>(['deciding', 'asked', 'waiting-reset', 'sending'])

const useStanding = (): Standing | null => {
  const store = useStore()
  const shell = useShell()
  const snapshot = useSnapshot()
  const runtime = useRuntime()
  const health = useRuntimeHealth()
  const account = useRuntimeAccount()
  // The conversation this banner sits over: its pane's, not whichever one has focus.
  const conversation = useSessionKey()
  const agent = agentKey(runtime)
  const siblings = snapshot.runtimes.filter((entry) => agentKey(entry) === agent)
  const pool = snapshot.accountPools[agent]
  // Another account of this same agent is named as the account — "Switch to
  // Codex" over a Codex conversation would say nothing about where it goes.
  const nameFor = (id: RuntimeId): string => {
    const info = snapshot.runtimes.find((entry) => entry.id === id)
    const account = snapshot.accountsByRuntime[id]?.accounts[0]
    if (id !== runtime.id && siblings.length > 1 && info && agentKey(info) === agent && account) {
      return accountName(account, snapshot.accountPrefs[accountKey(id, account)], info.presentation.name, snapshot.hideAccountAddresses)
    }
    return info?.presentation.name ?? String(id)
  }

  // Four surfaces (the strip, the composer, the inbox keeper and the quota
  // warning) each ask for this on every render, and a streaming turn renders
  // on every event: worked out each time, the usage views below were a sixth
  // of the main thread while someone typed over a running turn. They read
  // only the fields listed with them and the Host clock, so they are worked
  // out again when one of those fields changes, when any reading turns fresh
  // or stale at either end of the Host interval, or when the clock enters a
  // new second — whose words move by the minute.
  const hostTime = store.hostTime?.() ?? null
  const clockKey = hostTime
    ? [Math.floor(hostTime.lowerMs / 1000), Math.floor(hostTime.upperMs / 1000),
        ...snapshot.usage.map(report => `${+usageIsFresh(report, hostTime.lowerMs)}${+usageIsFresh(report, hostTime.upperMs)}`)].join(':')
    : null
  const usageNotice = useMemo((): Notice | null => {
    // What the agent this conversation talks to is up against, and somewhere
    // else to take the work — by the rule that applies to this agent (its
    // own, or the desk's), never past it: a Stop rule offers nothing, and a
    // desk that keeps switches inside the agent offers no other agent.
    // While a carry-on incident owns this conversation's answer (its card is
    // asking, or a wait or a send is under way), the banner states the
    // condition and offers no way out of its own beside the card's.
    const rule = carryOnFor(snapshot.carryOnPolicy, pool)
    const incident = conversation ? snapshot.carryOnIncidents.get(conversation) : undefined
    const deciding = incident !== undefined && CARRY_ON_LIVE.has(incident.state)
    const activeReports = snapshot.usage.filter(report => report.runtime === runtime.id)
    const selected = activeReports[0]
    const verifiedReports = hostTime ? snapshot.usage.filter(report => !describeHostReport(report, hostTime).stale) : []
    const projectCondition = (now: number, rankReports: typeof snapshot.usage) => conditionFor(runtime.id, snapshot.usage, nameFor, now, {
      prefer: inPoolOrder(siblings.filter((entry) => canTakeTurn(entry, snapshot)), pool, { reports: rankReports, now }).map((entry) => entry.id),
      offer: rule.choice !== 'stop' && !deciding,
      confirmReport: (report) => verifiedReports.includes(report),
      canTake: (id) => {
        const entry = snapshot.runtimes.find((one) => one.id === id)
        return entry !== undefined && canTakeTurn(entry, snapshot) && (snapshot.carryOnPolicy.otherAgents || agentKey(entry) === agent)
      },
    })
    const activeVerified = hostTime && selected && !describeHostReport(selected, hostTime).stale
    const lower = activeVerified ? projectCondition(hostTime.lowerMs, snapshot.usage) : null
    const upper = hostTime && lower ? projectCondition(hostTime.upperMs, snapshot.usage) : null
    const withoutHandoff = (value: typeof lower) => value && { ...value, handoff: null }
    const stableWarning = lower && upper && JSON.stringify(withoutHandoff(lower)) === JSON.stringify(withoutHandoff(upper))
    const rankedLower = hostTime && lower ? projectCondition(hostTime.lowerMs, verifiedReports) : null
    const rankedUpper = hostTime && lower ? projectCondition(hostTime.upperMs, verifiedReports) : null
    const stableHandoff = lower && upper && rankedLower && rankedUpper &&
      [upper, rankedLower, rankedUpper].every(value => JSON.stringify(value.handoff) === JSON.stringify(lower.handoff))
    const condition = stableWarning ? { ...lower, handoff: stableHandoff ? lower.handoff : null } : null
    if (condition) {
      let elsewhere = condition.handoff
      // The automatic new-session choice still uses its existing renderer-clock
      // policy. Do not name a different same-agent recipient as its advice.
      if (elsewhere && whenOutOf(pool, snapshot.carryOnPolicy) === 'next' && runtimeOut(runtime.id, snapshot.usage)) {
        const target = snapshot.runtimes.find(entry => entry.id === elsewhere?.runtime)
        if (target && agentKey(target) === agent) {
          const ordered = inPoolOrder(siblings, pool, { reports: snapshot.usage, now: Date.now() })
          const usable = (entry: typeof siblings[number]) => entry.id !== runtime.id && !runtimeOut(entry.id, snapshot.usage) && canTakeTurn(entry, snapshot)
          const actual = snapshot.activeRuntime === runtime.id
            ? pool?.pace === 'soonest' ? ordered.find(usable) : nextInPool(ordered, runtime.id, id => ordered.some(entry => entry.id === id && usable(entry)))
            : ordered.find(entry => entry.id === snapshot.activeRuntime && usable(entry))
          if (actual?.id !== elsewhere.runtime) elsewhere = null
        }
      }
      return {
        key: condition.key,
        kind: condition.kind,
        lifetime: 'occurrence',
        tone: condition.tone,
        title: condition.title,
        body: condition.detail,
        ...(condition.left !== undefined ? { quotaLeft: condition.left } : {}),
        ...(elsewhere
          ? {
              action: {
                label: snapshot.activeSessionKey ? `Continue with ${elsewhere.name}` : `Switch to ${elsewhere.name}`,
                onSelect: () => void store.handOff(elsewhere.runtime),
              },
            }
          : condition.kind === 'usage:pace'
            ? { action: { label: 'View quota', onSelect: () => shell.openUsage(runtime.id) } }
            : {}),
      }
    }
    return null
  }, [
    clockKey, store, shell, runtime, agent, pool, conversation,
    snapshot.carryOnPolicy, snapshot.carryOnIncidents, snapshot.usage, snapshot.runtimes,
    snapshot.healthByRuntime, snapshot.accountsByRuntime, snapshot.accountPrefs, snapshot.hideAccountAddresses,
    snapshot.activeRuntime, snapshot.activeSessionKey,
  ])

  const notice = ((): Notice | null => {
    if (health?.state === 'unavailable') {
      return {
        key: `health:${runtime.id}:${health.message}`,
        kind: 'agent:health',
        lifetime: 'occurrence',
        tone: 'danger',
        title: health.message,
        ...(health.remediation ? { body: <Prose text={health.remediation} />, inboxBody: plainWords(health.remediation) } : {}),
      }
    }
    if (runtime.capabilities.account && account && account.accounts.length === 0 && !account.unchecked) {
      const driveable = account.signInMethods.some((method) => method.flow !== 'external')
      const command = runtime.presentation.signIn?.command
      return {
        key: `signin:${runtime.id}`,
        kind: 'agent:signin',
        lifetime: 'occurrence',
        tone: 'warning',
        title: `${runtime.presentation.name} is not signed in.`,
        ...(driveable ? { action: { label: 'Sign in', onSelect: () => shell.signIn() } } : {}),
        body: !driveable && command ? (
          <>
            Run <code>{command}</code> in a terminal to connect an account.
          </>
        ) : (
          'Sessions cannot start until an account is connected.'
        ),
        ...(!driveable && command ? { inboxBody: `Run ${command} in a terminal to connect an account.` } : {}),
        // Kept in the inbox, this is somewhere to send a person back to sign
        // in — the same runtime, whichever conversation reads the row.
        ...(driveable ? { inboxOpen: `runtime:${runtime.id}:signin` } : {}),
      }
    }
    if (usageNotice) return usageNotice
    // Nothing metered reached us: the narrow view still speaks for a runtime
    // that answers `runtime/limits` and has no report of its own.
    const lowerLimits = runtime.capabilities.metered && !snapshot.usage.some(report => report.runtime === runtime.id) ? hostLimits(snapshot.limits, hostTime) : null
    const upperLimits = hostTime && lowerLimits ? describeLimits(snapshot.limits, hostTime.upperMs) : null
    const blocked = lowerLimits && JSON.stringify(lowerLimits.blocked) === JSON.stringify(upperLimits?.blocked) ? lowerLimits.blocked : null
    if (blocked) {
      return {
        key: `limits:${runtime.id}:${blocked.title}`,
        kind: 'usage:limits',
        lifetime: 'occurrence',
        tone: 'warning',
        title: blocked.title,
        body: blocked.detail,
      }
    }
    return null
  })()

  // Put away for this run only, for the lifetimes nothing is written down
  // for; cleared as soon as the notice changes, so a second drop is news.
  const [putAway, setPutAway] = useState<string | null>(null)
  const key = notice?.key ?? null
  useEffect(() => {
    setPutAway((current) => (current === key ? current : null))
  }, [key])

  if (!notice) return null
  // Held until the host has said what the user silenced, so a silenced
  // message never flashes on its way to being hidden.
  if (!snapshot.preferencesLoaded) return null
  const identity = identify(notice)
  if (putAway === notice.key || isSilenced(snapshot.noticePolicy, identity)) return null
  return {
    message: {
      id: notice.key,
      tone: notice.tone,
      title: notice.title,
      ...(notice.body !== undefined ? { body: notice.body } : {}),
      ...(notice.action ? { action: notice.action } : {}),
    },
    identity,
    runtime: runtime.id,
    ...(notice.inboxBody !== undefined ? { inboxBody: notice.inboxBody } : {}),
    ...(notice.inboxOpen !== undefined ? { inboxOpen: notice.inboxOpen } : {}),
    ...(notice.quotaLeft !== undefined ? { quotaLeft: notice.quotaLeft } : {}),
    dismiss: () => {
      if (notice.lifetime === 'session') setPutAway(notice.key)
      else store.dismissStanding(identity)
    },
    ...(offersMute(snapshot.noticePolicy, identity) ? { mute: () => store.setNoticeMuted(notice.kind, true) } : {}),
  }
}

/** Where a standing notice goes: a dropped link is always the strip; the rest, the person's setting. */
const placeOf = (policy: NoticePolicy, standing: Standing): NoticeSurface | null =>
  standing.identity.kind === 'link' ? 'strip' : surfaceFor(policy, standing.identity.kind)

interface ComposerMount {
  readonly key: string
  readonly paneId: string
  readonly session: string | null
  readonly roomMembers: readonly string[]
  readonly runtime: RuntimeId
  readonly area: AreaId
  readonly mountId: string
  readonly focused: boolean
  readonly visible: boolean
}

interface ComposerMountRecord extends ComposerMount {
  readonly token: number
}

interface ComposerMountRegistry {
  readonly mounts: readonly ComposerMountRecord[]
  readonly register: (mount: ComposerMount) => () => void
  readonly stripHosts: readonly { readonly key: string; readonly area: AreaId }[]
  readonly registerStripHost: (host: { readonly key: string; readonly area: AreaId }) => () => void
}

const ComposerMountsContext = createContext<ComposerMountRegistry | null>(null)
const NO_ROOM_MEMBERS: readonly string[] = []

const hasRenderedLayout = (probe: HTMLElement): boolean => {
  if (!probe.isConnected) return false
  const path: HTMLElement[] = []
  let box: { left: number; top: number; right: number; bottom: number } | null = null
  for (let element: HTMLElement | null = probe; element; element = element.parentElement) {
    const style = getComputedStyle(element)
    // Paint, not interactivity or exposure: an `inert` ancestor (the floating
    // sidebar's scrim holds the main content so) and `aria-hidden` leave the
    // notice on screen, so they must not hand it to the fallback.
    if (
      element.hidden || style.display === 'none' ||
      style.visibility === 'hidden' || style.visibility === 'collapse' || Number(style.opacity) === 0
    ) return false
    path.push(element)
    const rect = element.getBoundingClientRect()
    if (box === null && rect.width > 0 && rect.height > 0) {
      box = { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }
    }
  }
  if (box === null) return false

  for (const element of path) {
    // The document viewport scrolls the page; it is not an element wrapper
    // that hides a mounted notice just because its preview frame is offscreen.
    if (element === document.documentElement || element === document.body) continue
    const style = getComputedStyle(element)
    const rect = element.getBoundingClientRect()
    const clipX = ['hidden', 'clip', 'scroll', 'auto'].includes(style.overflowX)
    const clipY = ['hidden', 'clip', 'scroll', 'auto'].includes(style.overflowY)
    if (clipX) {
      const left = rect.left + element.clientLeft
      const right = left + (element.clientWidth || rect.width)
      box.left = Math.max(box.left, left)
      box.right = Math.min(box.right, right)
    }
    if (clipY) {
      const top = rect.top + element.clientTop
      const bottom = top + (element.clientHeight || rect.height)
      box.top = Math.max(box.top, top)
      box.bottom = Math.min(box.bottom, bottom)
    }
    if (box.right <= box.left || box.bottom <= box.top) return false
  }
  return true
}

/** Observe the actual DOM wrapper and report only transitions in rendered layout. */
export const observeNoticeLayout = (probe: HTMLElement, onChange: (visible: boolean) => void): (() => void) => {
  let previous: boolean | null = null
  const update = (): void => {
    const visible = hasRenderedLayout(probe)
    if (visible === previous) return
    previous = visible
    onChange(visible)
  }
  update()

  const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
  const mutation = new MutationObserver(update)
  for (let element: HTMLElement | null = probe; element; element = element.parentElement) {
    resize?.observe(element)
    mutation.observe(element, { attributes: true, attributeFilter: ['class', 'style', 'hidden'] })
  }
  return () => {
    resize?.disconnect()
    mutation.disconnect()
  }
}

const useNoticeLayout = () => {
  const [probe, setProbe] = useState<HTMLElement | null>(null)
  const [visible, setVisible] = useState(false)
  const ref = useCallback((element: HTMLElement | null) => setProbe(element), [])
  useLayoutEffect(() => probe ? observeNoticeLayout(probe, setVisible) : undefined, [probe])
  return { ref, visible }
}

const sameMount = (left: ComposerMountRecord, right: ComposerMount): boolean =>
  left.key === right.key && left.paneId === right.paneId && left.session === right.session &&
  left.runtime === right.runtime && left.area === right.area && left.mountId === right.mountId &&
  left.focused === right.focused && left.visible === right.visible &&
  left.roomMembers.length === right.roomMembers.length && left.roomMembers.every((key, index) => key === right.roomMembers[index])

/** Wraps the real workbench so notice outlets can register their mounted composers and strip hosts. */
export const ComposerMountsProvider = ({ children, onRegistryWrite }: { readonly children: ReactNode; readonly onRegistryWrite?: () => void }) => {
  const [mounts, setMounts] = useState<readonly ComposerMountRecord[]>([])
  const [stripHosts, setStripHosts] = useState<readonly { readonly key: string; readonly area: AreaId; readonly token: number }[]>([])
  const sequence = useRef(0)
  const register = useCallback((mount: ComposerMount) => {
    onRegistryWrite?.()
    const token = ++sequence.current
    setMounts((current) => {
      const previous = current.find((entry) => entry.key === mount.key)
      return previous && sameMount(previous, mount)
        ? current
        : [...current.filter((entry) => entry.key !== mount.key), { ...mount, token }]
    })
    return () => setMounts((current) => current.filter((entry) => entry.key !== mount.key || entry.token !== token))
  }, [onRegistryWrite])
  const registerStripHost = useCallback((host: { readonly key: string; readonly area: AreaId }) => {
    onRegistryWrite?.()
    const token = ++sequence.current
    setStripHosts((current) => [...current.filter((entry) => entry.key !== host.key), { ...host, token }])
    return () => setStripHosts((current) => current.filter((entry) => entry.key !== host.key || entry.token !== token))
  }, [onRegistryWrite])
  const value = useMemo(() => ({ mounts, register, stripHosts, registerStripHost }), [mounts, register, stripHosts, registerStripHost])
  return <ComposerMountsContext.Provider value={value}>{children}</ComposerMountsContext.Provider>
}

const chosenMount = (mounts: readonly ComposerMountRecord[]): ComposerMountRecord | null => {
  const visible = mounts.filter((mount) => mount.visible)
  const focused = visible.find((mount) => mount.focused)
  return focused ?? (visible.length === 1 ? visible[0]! : null)
}

/**
 * Whose agent a composer speaks for. A Team's composer speaks to its members, not to the agent the window would
 * start next: a Team whose seats all run one agent was given another agent's forecast above its message field (sam-47).
 */
const speaksFor = (mount: ComposerMountRecord, runtime: RuntimeId): boolean => mount.roomMembers.length > 0
  ? mount.roomMembers.some((key) => splitSessionKey(key as SessionKey).runtime === runtime)
  : mount.runtime === runtime

const standingComposer = (mounts: readonly ComposerMountRecord[], runtime: RuntimeId): ComposerMountRecord | null =>
  chosenMount(mounts.filter((mount) => speaksFor(mount, runtime)))

const agentComposer = (mounts: readonly ComposerMountRecord[], notice: AppSnapshot['agentNotices'][number]): ComposerMountRecord | null => {
  const session = sessionKey(notice.from.runtime, notice.from.sessionId as SessionId)
  return chosenMount(mounts.filter((mount) => mount.session === session || mount.roomMembers.includes(session)))
}

const composerVisible = (snapshot: AppSnapshot, area: AreaId, mountId: string): boolean => {
  const workbench = snapshot.workbench
  if (!areaVisible(workbench, area)) return false
  if (area === 'main') {
    if (snapshot.layout.expanded !== null && snapshot.layout.expanded !== mountId) return false
    return noticeArea(workbench, snapshot.windowWidth) === 'main'
  }
  if (area === 'right' && effectiveWindowMode(snapshot.windowMode, workbench) === 'editor') {
    const pane = findPane(workbench.main, workbench.main.focused)
    const subject = fixedSubject(workbench.main), tool = subject ? workbench.frameTools[subject] : undefined
    if (pane?.view.kind === 'conversation' && pane.view.session !== null && mountId === `conversation:${pane.id}`) {
      return !workbench.right.collapsed && tool?.tool === 'conversation' && tool.open
    }
  }
  const dock = workbench[area]
  return !dock.collapsed && visibleViews(dock).some((entry) => entry.id === mountId)
}

const useRegisterComposerMount = (mount: ComposerMount): void => {
  const registry = useContext(ComposerMountsContext)
  const register = registry?.register
  const members = JSON.stringify(mount.roomMembers)
  useLayoutEffect(() => register?.(mount), [register, mount.key, mount.paneId, mount.session, members, mount.runtime, mount.area, mount.mountId, mount.focused, mount.visible])
}

const useRegisterStripHost = (host: boolean, area: AreaId | undefined, key: string | undefined) => {
  const registry = useContext(ComposerMountsContext)
  const register = registry?.registerStripHost
  const layout = useNoticeLayout()
  useLayoutEffect(() => host && layout.visible && area && key ? register?.({ area, key }) : undefined, [register, host, layout.visible, area, key])
  return layout
}

/** Workbench fallback: use the named area only when no mounted outlet registered there. */
export const NoticeStripFallback = ({ area }: { readonly area: AreaId }) => {
  const registry = useContext(ComposerMountsContext)
  if (registry?.stripHosts.some((host) => host.area === area)) return null
  return <div className="contents" data-slot="workbench-notice-fallback" data-area={area}><NoticeStripOutlet host area={area} /></div>
}

/**
 * Resolve the shared notice's outlet from its configured surface and the
 * current layout once. A focused composer can remain mounted behind a narrow
 * window's overlay or a zoomed dock; in those layouts its notice belongs in
 * the visible strip instead. Both outlets use this answer, so their rules
 * cannot drift apart and draw the same fact twice.
 */
const standingOutlet = (snapshot: AppSnapshot, standing: Standing, mounts: readonly ComposerMountRecord[], hasRegistry: boolean): NoticeSurface | null => {
  const place = placeOf(snapshot.noticePolicy, standing)
  const hasComposer = hasRegistry
    ? standingComposer(mounts, standing.runtime) !== null
    : focusedComposerVisible(snapshot.workbench, snapshot.windowWidth)
  if (standing.identity.kind === 'usage:pace' && place !== 'inbox') {
    const destination = snapshot.workbench.navigation.current
    if (destination.kind === 'dashboard') return 'strip'
    if (destination.kind !== 'work' || !hasComposer || !composerPaceVisible(snapshot, standing.quotaLeft)) return null
  }
  if (place === 'composer' && !hasComposer) return 'strip'
  return place
}

/** The account's quiet form of a quota forecast when no full notice belongs on screen. */
export const useAccountQuotaWarning = (): string | null => {
  const snapshot = useSnapshot()
  const registry = useContext(ComposerMountsContext)
  const standing = useStanding()
  if (!standing || standing.identity.kind !== 'usage:pace' ||
    standingOutlet(snapshot, standing, registry?.mounts ?? [], registry !== null) !== null) return null
  return [standing.message.title, standing.message.body].filter(part => typeof part === 'string').join('. ')
}

/**
 * Keeps, once, a notice whose kind the person moved to "Inbox only". Keyed by
 * the notice's own key, so the same condition is one kept message however
 * often the window draws it, and it is not made unread again by redrawing.
 *
 * "Already kept" is answered from the notice policy's own `kept` list, never
 * from whether the inbox still holds the entry: the inbox is exactly the
 * thing a person can clear or read, and a policy read back from *that* would
 * put the message right back, unread, on the render after "Clear" — the same
 * standing condition being true is not news a second time.
 *
 * `kept` does not empty itself on its own: `signin:<runtime>` and
 * `health:<id>:<message>` are stable across occurrences — unlike a usage
 * key, which carries its window — so nothing about a *second* sign-out would
 * ever look like a new key. The second effect below clears the *previous*
 * key the moment this one stops being it, which is what "the occurrence
 * ended" looks like for a kind with no window of its own: signed back in,
 * the failure cleared, or simply nothing to say any more. That is also why
 * this runs once, from `Notices` (always mounted) and `SidebarNotices`, and
 * not from `ComposerNotices`: a board-only layout with no composer on screen
 * at all must not be the reason a message is never kept in the first place.
 *
 * `bodyText` carries the plain words for the inbox row when the message's own
 * body is markup (`NoticeMessage.body` is a `ReactNode`, and the inbox stores
 * a string) — see `Notice.inboxBody`. `open` is somewhere the row can send a
 * person back to — see `Notice.inboxOpen` and `resolveOpen`, below.
 */
const useKeptOnce = (
  message: NoticeMessage | null,
  kind: string | null,
  place: NoticeSurface | null,
  bodyText?: string,
  open?: string,
): void => {
  const store = useStore()
  const policy = useSnapshot().noticePolicy
  const id = message?.id ?? null
  const title = typeof message?.title === 'string' ? message.title : null
  const body = bodyText ?? (typeof message?.body === 'string' ? message.body : undefined)
  const tone = message?.tone ?? 'neutral'
  const already = id !== null && wasKept(policy, id)
  useEffect(() => {
    if (place !== 'inbox' || id === null || title === null || already) return
    store.keep({ id, ...(kind ? { kind } : {}), tone, title, ...(body ? { body } : {}), ...(open ? { open } : {}), at: Date.now() })
    store.markNoticeKept(id)
  }, [place, id, title, body, tone, kind, open, already, store])

  const previousId = useRef<string | null>(null)
  useEffect(() => {
    const before = previousId.current
    if (before !== null && before !== id) store.clearNoticeKept(before)
    previousId.current = id
  }, [id, store])
}

/**
 * Keeps the standing condition in the inbox when the person's setting is
 * "Inbox only", from `Notices` — mounted once, always, at the app's root —
 * rather than from wherever a composer happens to be. `ComposerNotices` only
 * exists where a composer does, and a board-only layout with no composer on
 * screen at all must not be the reason a message moved to the inbox is never
 * kept there in the first place.
 */
const useKeepsStandingInInbox = (): void => {
  const snapshot = useSnapshot()
  const standing = useStanding()
  const place = standing ? placeOf(snapshot.noticePolicy, standing) : null
  useKeptOnce(standing?.message ?? null, standing?.identity.kind ?? null, place, standing?.inboxBody, standing?.inboxOpen)
}

/**
 * Above the composer: the standing condition, when it belongs here and this
 * is the composer focused right now, and any decision an Agent is asking of
 * *this* composer's own audience. Mounted inside the composer's own frame,
 * so nothing else is ever covered.
 *
 * "Focused right now" is `useIsFocusedPane` — `layout.focused` or the docked
 * `workbench.focus`, whichever names the mount someone is actually working
 * in — and it names exactly one mount in the whole window, ever. That is what
 * keeps a standing condition, which is about the active agent as a whole and
 * not any one conversation, from also turning up on a second composer beside
 * this one in a split. A composer that is not focused draws nothing here for
 * it, not even a fainter copy — see `NoticeStripOutlet` for what happens when
 * the focused mount is not a composer at all, or is not visible.
 *
 * The audience for an Agent's own question is narrower still: a room's own
 * seats for a room's composer (`pane.view.room`, read off the roster this
 * project's board already keeps), a conversation's own session for a
 * conversation's — never the window's `activeSessionKey`, which can name a
 * *different* pane's conversation the moment two are open in a split.
 */
export const ComposerNotices = () => {
  const store = useStore()
  const snapshot = useSnapshot()
  const pane = usePane()
  const mount = useMount()
  const focused = useIsFocusedPane()
  const sessionKeyOfPane = useSessionKey()
  const runtime = useRuntime()
  const registry = useContext(ComposerMountsContext)
  const layout = useNoticeLayout()
  const standing = useStanding()
  const roomForMount = pane?.view.kind === 'room' ? pane.view.room : null
  const roomMembers = roomForMount !== null ? (snapshot.teams.get(roomForMount)?.members ?? NO_ROOM_MEMBERS) : NO_ROOM_MEMBERS
  const mountArea = mount?.area ?? 'main'
  const mountId = mount?.id ?? pane?.paneId ?? 'global'
  const mountKey = `${mountArea}:${mountId}:${pane?.paneId ?? 'global'}`
  const composerMount = useMemo<ComposerMount>(() => ({
    key: mountKey,
    paneId: pane?.paneId ?? mountId,
    session: sessionKeyOfPane,
    roomMembers,
    runtime: runtime.id,
    area: mountArea,
    mountId,
    focused,
    visible: layout.visible && (mount ? composerVisible(snapshot, mountArea, mountId) : focused),
  }), [mountKey, pane?.paneId, mountId, sessionKeyOfPane, roomMembers, runtime.id, mountArea, focused, layout.visible, mount, snapshot.windowWidth, snapshot.workbench, snapshot.layout.expanded])
  useRegisterComposerMount(composerMount)
  const mounts = registry?.mounts ?? []
  const outlet = standing ? standingOutlet(snapshot, standing, mounts, registry !== null) : null
  const selectedStanding = standing && registry
    ? standingComposer(mounts, standing.runtime)?.key === composerMount.key
    : focused && (standing ? focusedComposerVisible(snapshot.workbench, snapshot.windowWidth) : false)
  const session = sessionKeyOfPane ? snapshot.sessions.get(sessionKeyOfPane) : null
  const signInOnPage = bodyShowsSignIn(standing, pane?.view.kind === 'conversation', sessionKeyOfPane, session)
  const healthOnPage = draftShowsHealth(standing, pane?.view.kind === 'conversation', sessionKeyOfPane)
  const showStanding = selectedStanding && outlet === 'composer' && standing !== null && !signInOnPage && !healthOnPage
  const room = pane?.view.kind === 'room' ? pane.view.room : null
  const members = room !== null ? (snapshot.teams.get(room)?.members ?? []) : null
  const asking = registry ? snapshot.agentNotices.filter((notice) => {
    if (agentComposer(mounts, notice)?.key !== composerMount.key) return false
    const from = sessionKey(notice.from.runtime, notice.from.sessionId as SessionId)
    return members !== null ? members.includes(from) : sessionKeyOfPane !== null && from === sessionKeyOfPane
  }) : focused ? snapshot.agentNotices.filter((notice) => {
    const from = sessionKey(notice.from.runtime, notice.from.sessionId as SessionId)
    return members !== null ? members.includes(from) : sessionKeyOfPane !== null && from === sessionKeyOfPane
  }) : []
  return (
    <div className="contents" ref={layout.ref}>
      {showStanding && standing ? <ComposerNotice message={standing.message} onDismiss={standing.dismiss} onMute={standing.mute} /> : null}
      {asking.map((notice) => {
        const sender = snapshot.runtimes.find((info) => info.id === notice.from.runtime)
        return <ComposerNotice key={notice.id} message={{
          id: notice.id,
          tone: 'info',
          title: notice.title,
          ...(notice.body ? { body: notice.body } : {}),
          ...(sender ? { mark: <RuntimeMark runtime={sender} size={14} /> } : {}),
        }} onDismiss={() => store.dismissAgentNotice(notice.id)} />
      })}
    </div>
  )
}

/**
 * A dropped link, and whatever the person moved to the strip. Existing
 * composer, pane-bar and dock hosts pass `host` from layout state and register
 * their area; Workbench fallbacks draw only when that area has no registered
 * host.
 *
 * Registration follows the actual React mount. This keeps a composer that
 * disappears behind a board-only room or a folder-gone screen from blocking
 * the fallback that can still draw the notice.
 */
export const NoticeStripOutlet = ({
  host,
  area,
  hostId,
  placement,
}: {
  readonly host: boolean
  readonly area?: AreaId
  readonly hostId?: string
  readonly placement?: 'page'
}) => {
  const layout = useRegisterStripHost(host, area, hostId)
  const heldRef = useRef<readonly NoticeMessage[] | null>(null)
  const place = useKeepPlaceBelow(layout.ref, placement === 'page')
  const snapshot = useSnapshot()
  const registry = useContext(ComposerMountsContext)
  const standing = useStanding()
  const offer = useImportOffer()
  const pane = usePane()
  const sessionKeyOfPane = useSessionKey()
  const fallbackPaneId = !pane && area === 'main' ? mainNoticeHost(snapshot.workbench, snapshot.windowWidth) : null
  const fallbackPane = fallbackPaneId ? findPane(snapshot.layout, fallbackPaneId) : undefined
  const currentDestination = snapshot.workbench.navigation.current
  const fallbackSessionKey = fallbackPane?.view.kind === 'conversation' && currentDestination.kind === 'work' &&
    currentDestination.view.kind === 'conversation'
    ? fallbackPane.view.session
    : null
  const conversationSessionKey = pane?.view.kind === 'conversation'
    ? sessionKeyOfPane
    : fallbackSessionKey
  const session = conversationSessionKey
    ? snapshot.sessions.get(conversationSessionKey)
    : undefined
  const sessionHealth = session
    ? snapshot.healthByRuntime[session.runtime] ?? (session.runtime === snapshot.activeRuntime ? snapshot.health : null)
    : null
  const bodyShowsStandingHealth = Boolean(
    standing?.identity.kind === 'agent:health' && conversationSessionKey && session &&
    snapshot.runtimes.some(runtime => runtime.id === session.runtime) &&
    sessionHealth?.state === 'unavailable' && standing.runtime === session.runtime &&
    standing.message.title === sessionHealth.message,
  )
  if (!host) return null
  const messages: NoticeMessage[] = []
  const dismissals = new Map<string, () => void>()
  const subject = fixedSubject(snapshot.workbench.main)
  // Editor replaces the main conversation; only its open Conversation tool can own sign-in.
  const conversationBodyVisible = effectiveWindowMode(snapshot.windowMode, snapshot.workbench) !== 'editor' ||
    (rightPanelDrawn(snapshot.workbench) && subject !== null && snapshot.workbench.frameTools[subject]?.tool === 'conversation')
  const conversationOnPage = conversationBodyVisible && (pane?.view.kind === 'conversation' || Boolean(fallbackPane?.view.kind === 'conversation' && currentDestination.kind === 'work' && currentDestination.view.kind === 'conversation'))
  const signInOnPage = bodyShowsSignIn(standing, conversationOnPage, conversationSessionKey, session)
  const healthOnPage = draftShowsHealth(standing, conversationOnPage, conversationSessionKey)
  if (standing && !bodyShowsStandingHealth && !signInOnPage && !healthOnPage) {
    if (standingOutlet(snapshot, standing, registry?.mounts ?? [], registry !== null) === 'strip') {
      messages.push(standing.message)
      dismissals.set(standing.message.id, standing.dismiss)
    }
  }
  if (offer && surfaceFor(snapshot.noticePolicy, 'import:offer') === 'strip') {
    messages.push(offer.message)
    dismissals.set(offer.message.id, offer.dismiss)
  }
  // The page owns visibility through its destination. Scrolling the notice
  // offscreen should not remove it from the page's layout.
  const shown = placement === 'page' || layout.visible ? messages : []
  const held = heldStrip(heldRef, shown, currentDestination.kind === 'dashboard')
  return (
    <div className="contents" ref={place.ref}>
      {shown.length > 0 ? <NoticeStrip
        messages={shown}
        placement={placement}
        onDismiss={(id) => { place.hold(); heldRef.current = null; dismissals.get(id)?.() }}
        onMute={(id) => {
          const mute = standing && id === standing.message.id ? standing.mute : undefined
          return mute && placement === 'page'
            ? () => { place.hold(); heldRef.current = null; mute() }
            : mute
        }}
      /> : held ? <NoticeStrip messages={held} placement={placement} held onDismiss={() => {}} /> : null}
    </div>
  )
}

/**
 * Put away by the person, a strip above a scrolled view gave its height back to
 * that view, and everything on screen moved up under the pointer by the
 * strip's height (UX round 12-15). `hold` notes, just before the dismissal,
 * where the first scrolled view after the strip begins; once the strip has
 * gone, that view scrolls by however far its start moved, so what was on
 * screen stays where it was. A view at its top has nothing above to bring in
 * and moves as before; a view whose start did not move is left alone.
 */
const useKeepPlaceBelow = (probe: (element: HTMLElement | null) => void, insidePage: boolean) => {
  const box = useRef<HTMLElement | null>(null)
  const pending = useRef<{ view: HTMLElement; anchor: Element; top: number; until: number } | null>(null)
  const ref = useCallback((element: HTMLElement | null) => {
    box.current = element
    if (!insidePage) probe(element)
  }, [insidePage, probe])
  useLayoutEffect(() => {
    const held = pending.current
    if (!held) return
    const moved = held.anchor.getBoundingClientRect().top - held.top
    if (!insidePage && moved === 0 && Date.now() < held.until) return
    pending.current = null
    if (moved !== 0 && held.anchor.isConnected) {
      const scale = insidePage && held.view.offsetHeight ? held.view.getBoundingClientRect().height / held.view.offsetHeight : 1
      held.view.scrollTop += moved / scale
    }
  })
  const hold = useCallback(() => {
    const strip = box.current
    if (!strip) return
    // A page scrolls the strip and its content together, so measure the
    // first block after the strip within that scrollport.
    const view = insidePage ? strip.closest<HTMLElement>('[data-slot="destination-scroll"]') : scrolledAfter(strip)
    const anchor = insidePage ? strip.nextElementSibling : view
    pending.current = view && view.scrollTop > 0 && anchor
      ? { view, anchor, top: anchor.getBoundingClientRect().top, until: Date.now() + 1000 } : null
  }, [insidePage])
  return { ref, hold }
}

/** The outermost view scrolled away from its top that follows `box`, nearest first. */
const scrolledAfter = (box: HTMLElement): HTMLElement | null => {
  let node: Element | null = box
  for (let level = 0; node && level < 4; level++, node = node.parentElement) {
    for (let next = node.nextElementSibling; next; next = next.nextElementSibling) {
      const walker = document.createTreeWalker(next, NodeFilter.SHOW_ELEMENT)
      for (let at: Node | null = walker.currentNode; at; at = walker.nextNode()) {
        if (at instanceof HTMLElement && at.scrollTop > 0) return at
      }
    }
  }
  return null
}

/**
 * What a strip on the Dashboard last showed, kept as a place while the person
 * stays there. A quota forecast follows its readings, and a reading that turns
 * stale between two refreshes took the strip away and put it back: the tabs
 * under it moved twice, and a click aimed at one landed on the page (UX round
 * 12-15). Gone, the strip holds its height empty until the person leaves the
 * Dashboard; put away by the person, it lets the space go at once.
 */
const heldStrip = (
  ref: { current: readonly NoticeMessage[] | null },
  shown: readonly NoticeMessage[],
  dashboard: boolean,
): readonly NoticeMessage[] | null => {
  if (!dashboard) ref.current = null
  else if (shown.length > 0) ref.current = shown
  return shown.length === 0 ? ref.current : null
}

/** The card at the foot of the sidebar: offers and news that can wait. */
export const SidebarNotices = () => {
  const store = useStore()
  const snapshot = useSnapshot()
  const offer = useImportOffer()
  const offerPlace = surfaceFor(snapshot.noticePolicy, 'import:offer')
  // The Library is where the offer sends a person back, whether they act on
  // it now from the card or later from the kept copy in the inbox.
  useKeptOnce(offer?.message ?? null, 'import:offer', offerPlace, undefined, 'settings:library')
  const messages: NoticeMessage[] = []
  const dismissals = new Map<string, () => void>()
  if (offer && offerPlace === 'card') {
    messages.push(offer.message)
    dismissals.set(offer.message.id, offer.dismiss)
  }
  if (snapshot.goalMigrationPending) {
    const ack = () => void store.ackGoalMigration()
    messages.push({
      id: 'goal:migration',
      tone: 'info',
      title: 'Rooms are now Goals',
      body: 'Your rooms, boards and members were kept. Goal Seats now define active membership.',
      action: { label: 'Got it', onSelect: ack },
    })
    dismissals.set('goal:migration', ack)
  }
  if (messages.length === 0) return null
  return <NoticeCard messages={messages} onDismiss={(id) => dismissals.get(id)?.()} />
}

/**
 * The kept messages as the inbox draws them: the sender's name and mark on
 * the card, and "Start as a task" for a task one suggests.
 */
/**
 * What a kept notice's `open` means, in the words the shell already knows how
 * to act on — `InboxEntry.open` promises "a place the app knows how to go (a
 * settings page, a Goal)"; this is where that promise is kept for the two
 * places `useKeptOnce` currently sends one: the Library, and an agent's own
 * sign-in. A session is not spelled this way — `from` already resolves that,
 * more specifically, below — so this is only ever consulted when `from` did
 * not answer.
 */
const resolveOpen = (shell: ShellActions, store: AppStore, open: string): (() => void) | null => {
  if (open === 'settings:library') return () => shell.reviewImports()
  if (open === 'library:changes') return () => store.openDestination({ kind: 'library', section: 'changes' })
  const signin = /^runtime:(.+):signin$/.exec(open)
  if (signin) return () => shell.signIn(signin[1] as RuntimeId)
  return null
}

export const useInboxMessages = (): InboxMessage[] => {
  const store = useStore()
  const snapshot = useSnapshot()
  const shell = useShell()
  return snapshot.inbox.map((entry) => {
    const sender = entry.from ? snapshot.runtimes.find((info) => info.id === entry.from?.runtime) : undefined
    const sessionGo =
      sender && entry.from
        ? () => void store.openSession(entry.from!.sessionId as SessionId, { runtime: sender.id })
        : null
    const go = sessionGo ?? (entry.open ? resolveOpen(shell, store, entry.open) : null)
    return {
      id: entry.id,
      tone: entry.tone,
      title: shortenNoticeText(entry.title, snapshot.home),
      ...(entry.count ? { count: entry.count } : {}),
      ...(entry.body ? { body: shortenNoticeText(entry.body, snapshot.home) } : {}),
      ...(entry.file ? { file: shortPath(entry.file, snapshot.home) } : {}),
      ...(entry.settings ? { settings: entry.settings } : {}),
      at: entry.at,
      read: entry.read,
      ...(entry.from ? { from: entry.from.name } : {}),
      ...(sender ? { mark: <RuntimeMark runtime={sender} size={14} /> } : {}),
      ...(go ? { go, goLabel: sessionGo ? 'Open the conversation' : entry.open === 'settings:library' ? 'Open Customize' : entry.open === 'library:changes' ? 'View changes' : 'Sign in' } : {}),
      ...teamInboxAction(entry, store),
      ...(entry.kind && entry.contentKey ? { actions: [
        ...(entry.file ? [{ label: 'Open the file', onSelect: () => void store.revealWorkspace(entry.file!) }] : []),
        ...(!snapshot.noticePolicy.muted.includes(entry.kind) ? [{ label: "Don't show this again", onSelect: () => store.setNoticeMuted(entry.kind!, true) }] : []),
      ] } : {}),
      ...(entry.task ? { action: { label: 'Start as a task', onSelect: () => void store.startSuggestedTask(entry.id) } } : {}),
    }
  })
}

/** A home path is a private location, never useful spelling in a message. */
const shortenNoticeText = homeRelativeText
