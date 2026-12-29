import { createHash } from 'node:crypto'
import { PushPlaintext } from '@harnessdesk/contract'
import { fromB64u, sealPushJson } from '@harnessdesk/crypto'
import type { AgentEvent, Approval, HarnessDeskAccountStatus, LeadInbox, LeadInboxItem, PhoneAlertsReason, PhoneAlertsReport, PhoneCardNote } from '@harnessdesk/protocol'
import type { Device } from '@harnessdesk/phone-link'
import { accountRefusalStatus, type PhonePushStatus, type SealedPhonePush } from './harnessdesk-account.js'
import { scrub, scrubStrict } from './phone-redact.js'
import { phoneApprovalId } from './phone-thread.js'
import type { PhoneDone } from './phone-done.js'

/**
 * The sealed body the phone's notification extension opens.
 * `title` is the conversation, Team or Lead it is about; `body` one line about the request or ending; `deep` the phone destination
 * for the item (`ask:<id>`, `lead`, `chat:<runtime:session>`, `team:<goal>`). The account service and the phone's
 * push service only ever carry it sealed.
 */
export type PhonePushBody = PushPlaintext & { readonly kind: 'needs-you' | 'done' | 'message'; readonly deep: string }

/** The part of the HarnessDesk account a push needs. */
export interface PhonePushAccount {
  status(): Promise<HarnessDeskAccountStatus>
  sendPush(push: SealedPhonePush): Promise<PhonePushStatus>
}

export interface PhonePushOptions {
  readonly account: PhonePushAccount
  /** The phones this desk has paired, each with the key its pushes are sealed with. */
  readonly devices: () => readonly Device[]
  /** The Inbox the bell and the phone list: what waits on the person. */
  readonly inbox: () => Promise<LeadInbox>
  /** The Lead's name, for a push about the Lead or its question; null when there is none to read. */
  readonly leadName: () => Promise<string | null>
  readonly log: (message: string, fields?: Record<string, unknown>) => void
  /** How long changes are gathered before the Inbox is read again. */
  readonly delayMs?: number
  readonly now?: () => number
  readonly done?: PhoneDone
  /**
   * How careful an answer to a session's request must be (`PhoneWork.pushRisk`): `low` lets the notification offer
   * Allow once and Deny. Without it every request is `high`, and the notification only opens its card.
   */
  readonly approvalRisk?: (runtime: string, sessionId: string, approval: Approval) => 'low' | 'high'
  /** The HTTP status a send was refused with; the account client's own by default. */
  readonly refusalStatus?: (error: unknown) => number | undefined
  /**
   * The account refused a push because the phone is not linked to this desk, so the list it gave last is out of date.
   * Said once for a phone until the account says something new, since the phone is left alone until then.
   */
  readonly onUnlinked?: (deviceId: string) => void
  /**
   * The account refused this desk's own session (401): it may have been signed out elsewhere. Pushes wait a while
   * either way; reading the account finds out, and signs the desk out here if so.
   */
  readonly onDeskRefused?: () => void
}

export const PUSH_TITLE_CHARS = 80
export const PUSH_BODY_CHARS = 120
/** A ref is the Inbox's id, sent as `deep`; one longer than this is not sent rather than cut, since a cut ref would open nothing. */
const PUSH_REF_CHARS = 200
/**
 * An item that stopped waiting and came back within this long is not pushed again, unless the person answered it in
 * between: a wait that flaps is held back, a new request after an answer is not.
 */
export const PUSH_REPEAT_MS = 10 * 60_000
/** The desk's own pace, under the account service's limits (60 a minute per desk, 30 per phone). */
export const PUSH_DESK_PER_MINUTE = 30
export const PUSH_DEVICE_PER_MINUTE = 12
/** How long the sender holds off after the account says too many, or no longer accepts this desk's session. */
const PUSH_PAUSE_MS = 60_000
/** How long a phone the push service has no token for is left alone before it is tried again. */
const PUSH_UNREGISTERED_MS = 10 * 60_000
/** Sessions whose open approvals are remembered for a push's line, and approvals per session. */
const APPROVAL_SESSIONS = 256
const APPROVALS_PER_SESSION = 16
/** Pushes whose notification may answer a request, remembered so the desk can tell which request an answer is for. */
const NOTICES = 256

/** The request a push's notification was about: the session it waits in and the approval's own id. */
export interface PushNoticeRequest { readonly runtime: string; readonly sessionId: string; readonly approvalId: string }

/**
 * One flat line: controls and runs of space removed, clipped with an ellipsis to at most `max` UTF-16 units (the
 * contract's own count), never splitting a character.
 */
export const pushLine = (value: string, max: number): string => {
  const clean = value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').replace(/\s+/g, ' ').trim()
  if (clean.length <= max) return clean
  const chars = [...clean]
  let kept = ''
  for (const char of chars) {
    if (kept.length + char.length > max - 1) break
    kept += char
  }
  return `${kept.trimEnd()}…`
}

/** A short stable tag for a ref, so a later push about the same item replaces the earlier one on the lock screen. */
export const pushCollapse = (ref: string): string => createHash('sha256').update(ref).digest('base64url').slice(0, 22)

/** What one open approval asks for, in one line the phone can show. Agent text, so it is scrubbed. */
export const approvalLine = (approval: Approval): string => {
  switch (approval.type) {
    case 'command': return approval.kind === 'stdin' ? `Asks to send input to ${scrubStrict(approval.command, 200)}` : `Asks to run ${scrubStrict(approval.command, 200)}`
    case 'fileChange': {
      const files = approval.changes.length
      const name = files === 1 ? approval.changes[0]!.path.split(/[\\/]/).filter(Boolean).pop() : undefined
      return name ? `Asks to change ${scrub(name, 120)}` : `Asks to change ${files} files`
    }
    case 'permission': return scrub(approval.summary, 200) || 'Asks for permission'
    case 'userInput': return scrub(approval.questions[0]?.question ?? '', 200) || 'Has a question for you'
    case 'elicitation': return scrub(approval.message, 200) || 'Has a question for you'
  }
}

/**
 * The body of one push, as the contract's `PushPlaintext` and within what can be sealed: the body line gives way first.
 * `id` names this one push. Null when the ref alone could not fit, which an Inbox id never comes near. `request` names
 * the session's request it is about, as the phone's card names it, and how careful an answer must be; both go only
 * inside the sealed body.
 */
export const pushBody = (ref: string, title: string, body: string, ts: number, waiting?: number,
  request?: { readonly card: string; readonly risk: 'low' | 'high' },
  ending?: { readonly run: string; readonly at: number }, deep = ref): PhonePushBody | null => {
  if (!ref || ref.length > PUSH_REF_CHARS || !deep || deep.length > PUSH_REF_CHARS) return null
  let line = pushLine(body, PUSH_BODY_CHARS)
  const heading = pushLine(title, PUSH_TITLE_CHARS) || 'HarnessDesk'
  const id = createHash('sha256').update(ending ? `${ref}\0${ending.run}\0${ending.at}` : `${ref}\0${ts}`).digest('base64url').slice(0, 22)
  for (;;) {
    // How many things wait now, for the app's icon: a count, capped where the contract caps it.
    const value: PhonePushBody = { v: 1, id, ts, kind: ending ? 'done' : 'needs-you', title: heading, body: line, deep,
      ...(waiting === undefined || !Number.isFinite(waiting) ? {} : { waiting: Math.min(9999, Math.max(0, Math.floor(waiting))) }),
      ...(request && !ending ? { card: request.card, risk: request.risk } : {}) }
    if (PushPlaintext.safeParse(value).success) return value
    if (!line) return null
    line = pushLine(line, Math.floor(line.length / 2))
  }
}

/** Notes (`ctx.notify`) pushed in a minute, desk-wide. They have their own count, so a note never holds back an ask. */
export const PUSH_NOTES_PER_MINUTE = 6

/**
 * The push for a plugin's note: `message`, titled with the plugin's name, its line the note's title, and `deep`
 * `card:<plugin>/<card>` or `plugin:<plugin>`. `id` is the note's own, so a phone that has both shows one. A summary
 * says how many it stands for. Plugin text, so it is scrubbed as an agent's is; null when it could not fit.
 */
export const noteBody = (note: PhoneCardNote, ts: number): PhonePushBody | null => {
  const deep = note.card ? `card:${note.plugin}/${note.card}` : `plugin:${note.plugin}`
  if (deep.length > PUSH_REF_CHARS) return null
  const words = scrub(note.title, 240)
  let line = pushLine(note.folded ? `${note.folded} more notes. The last: ${words}` : words, PUSH_BODY_CHARS)
  const title = pushLine(scrub(note.name, 120), PUSH_TITLE_CHARS) || 'A plugin'
  for (;;) {
    const value: PhonePushBody = { v: 1, id: note.id, ts, kind: 'message', title, body: line, deep }
    if (PushPlaintext.safeParse(value).success) return value
    if (!line) return null
    line = pushLine(line, Math.floor(line.length / 2))
  }
}

/**
 * Whether a push can reach this phone while its app is closed, and the first reason it cannot: the desk's own facts
 * first (signed in, Reachable, linked by the account, a push key), then what the phone last said of itself (signed in
 * to an account, notifications allowed, registered). The
 * account service tells the desk nothing about a phone's push registration, so a phone that reported nothing gets
 * `'unconfirmed'`: the desk sends, and claims nothing about whether it arrives. `null` is a yes the phone confirmed.
 */
export const phoneReach = (status: HarnessDeskAccountStatus | null, devices: readonly Device[], deviceId: string,
  report?: PhoneAlertsReport): PhoneAlertsReason | 'unconfirmed' | null => {
  if (status?.status !== 'signedIn') return 'no-account'
  if (!status.desk.reachable) return 'not-reachable'
  // The phone that asks holds the read tier (the method needs it), which is the sender's last condition; a phone
  // this desk does not hold is not linked to it either.
  const device = devices.find(one => one.id === deviceId)
  // A phone that says it is signed out has no push registration with the account (signing out withdraws it), whatever
  // link the account still lists for it.
  if (report?.account === 'signedOut') return 'not-linked'
  if (!device) return 'not-linked'
  // A phone this desk holds that the account does not link to it is told the one thing that links it, a new code shown
  // while signed in, whether or not it has said it is signed in: a phone that cannot reach the desk says nothing, and
  // one whose link went with an earlier record of this computer is exactly that phone.
  if (!status.phones.some(phone => phone.deviceId === deviceId)) return 'signed-in-not-linked'
  if (!(typeof device.pushKey === 'string' && device.pushKey.length > 0 && Number.isInteger(device.kid) && device.kid >= 1)) return 'no-push-key'
  if (report?.notifications !== undefined && report.notifications !== 'allowed') return 'not-allowed'
  if (report?.registered === false) return 'not-registered'
  return report?.notifications === 'allowed' && report.registered === true ? null : 'unconfirmed'
}

/**
 * Sends one push to each phone the account linked to this desk when something newly needs the person. "Needs the
 * person" is the Inbox's own list (`lead/inbox/read`), the one the bell and the phone show, so a push never says
 * something waits that the Inbox does not list. Each push is sealed with the phone's own key on this desk: the account
 * service and the phone's push service carry it and can read none of it.
 *
 * Nothing is pushed for what already waited when the sender started looking, an item is pushed once while it waits,
 * and one that comes back within `PUSH_REPEAT_MS` is not pushed again. A chat whose last open request the person
 * answered starts over: what it asks next is pushed, even before a read has seen it stop waiting. A push that fails is
 * logged and dropped: the phone's Inbox still lists the item.
 */
export class PhonePushSender {
  readonly #options: PhonePushOptions
  #timer: ReturnType<typeof setTimeout> | null = null
  #doneTimer: ReturnType<typeof setTimeout> | undefined
  #running: Promise<void> | null = null
  #again = false
  #disposed = false
  /** What waited at the last read; null until a read with somebody to push to sets the baseline. */
  #waiting: Set<string> | null = null
  readonly #pushedAt = new Map<string, number>()
  /**
   * Chats (by Inbox id) whose last open request the person answered since the last read: `true` once the session asks
   * again, which makes it fresh even if no read saw it stop waiting.
   */
  readonly #answered = new Map<string, boolean>()
  readonly #approvals = new Map<string, { readonly id: string; readonly line: string; readonly risk: 'low' | 'high' }[]>()
  /** Push id → the request its notification was about, while that request waits. Empty after a restart. */
  readonly #notices = new Map<string, PushNoticeRequest>()
  readonly #sent: number[] = []
  readonly #notesSent: number[] = []
  readonly #perDevice = new Map<string, number[]>()
  /** Phones left alone until this time: no push token, or refused as not linked (until the account changes). */
  readonly #skip = new Map<string, number>()
  #pausedUntil = 0

  constructor(options: PhonePushOptions) { this.#options = options }

  #now(): number { return (this.#options.now ?? Date.now)() }

  /** Something that can change what waits on the person happened; the Inbox is read once things settle. */
  poke(): void {
    if (this.#disposed || this.#timer) return
    this.#timer = setTimeout(() => { this.#timer = null; this.#run() }, this.#options.delayMs ?? 1500)
    this.#timer.unref?.()
  }

  /** The account said something: a phone it refused as not linked may be linked now. Timed waits keep running. */
  accountChanged(): void {
    for (const [id, until] of this.#skip) if (until === Number.POSITIVE_INFINITY) this.#skip.delete(id)
    this.poke()
  }

  /** Approvals as agents ask and settle them, so a push about a chat can say what it asks for. */
  noteEvent(runtime: string, event: AgentEvent): void {
    if ((event.type === 'session/tasks' || event.type === 'session/detached' || event.type === 'item/started' || event.type === 'item/completed' || event.type === 'item/delta') &&
      this.#options.done?.watching(runtime, event.sessionId)) this.poke()
    if (event.type === 'approval/requested') {
      const key = `${runtime}:${event.approval.sessionId}`
      const list = (this.#approvals.get(key) ?? []).filter(one => one.id !== event.approval.id)
      // Read as it is asked, by the same reading the phone's card is drawn by; not known to be low is high.
      let risk: 'low' | 'high' = 'high'
      try { risk = this.#options.approvalRisk?.(runtime, event.approval.sessionId, event.approval) === 'low' ? 'low' : 'high' } catch { risk = 'high' }
      list.push({ id: event.approval.id, line: approvalLine(event.approval), risk })
      this.#approvals.delete(key)
      this.#approvals.set(key, list.slice(-APPROVALS_PER_SESSION))
      if (this.#approvals.size > APPROVAL_SESSIONS) this.#approvals.delete(this.#approvals.keys().next().value!)
      if (this.#answered.has(`chat:${key}`)) this.#answered.set(`chat:${key}`, true)
    } else if (event.type === 'approval/resolved') {
      const key = `${runtime}:${event.sessionId}`
      const list = this.#approvals.get(key)?.filter(one => one.id !== event.approvalId)
      if (list && list.length > 0) this.#approvals.set(key, list)
      else this.#approvals.delete(key)
      this.#forget(one => one.runtime === runtime && one.sessionId === event.sessionId && one.approvalId === String(event.approvalId))
      // The person answered the last request the session waited on: what it asks next is a new thing to do, not the
      // same wait coming back. A request that expired, timed out or was abandoned is no answer, and keeps the hold.
      if (event.resolution.outcome === 'decided' && !(list && list.length > 0)) {
        this.#pushedAt.delete(`chat:${key}`)
        this.#answered.delete(`chat:${key}`)
        this.#answered.set(`chat:${key}`, false)
        if (this.#answered.size > APPROVAL_SESSIONS) this.#answered.delete(this.#answered.keys().next().value!)
      }
    } else if (event.type === 'session/closed') {
      this.#approvals.delete(`${runtime}:${event.sessionId}`)
      this.#answered.delete(`chat:${runtime}:${event.sessionId}`)
      this.#forget(one => one.runtime === runtime && one.sessionId === event.sessionId)
    }
  }

  /**
   * The request a push's notification was about, while it still waits: what the desk checks an answer given on that
   * notification against. Null for a push this desk did not send about a request, or no longer remembers.
   */
  noticeRequest(pushId: string): PushNoticeRequest | null {
    return this.#notices.get(pushId) ?? null
  }

  #forget(match: (notice: PushNoticeRequest) => boolean): void {
    for (const [id, notice] of this.#notices) if (match(notice)) this.#notices.delete(id)
  }

  /** Resolves once any read or send under way has finished; for tests and shutdown. */
  async settled(): Promise<void> {
    while (this.#running) await this.#running
  }

  dispose(): void {
    this.#disposed = true
    if (this.#timer) clearTimeout(this.#timer)
    this.#timer = null
    clearTimeout(this.#doneTimer)
  }

  #run(): void {
    if (this.#disposed) return
    if (this.#running) { this.#again = true; return }
    this.#running = this.#round()
      .catch(error => this.#options.log('phone push round failed', { error: error instanceof Error ? error.name : 'error' }))
      .finally(() => {
        this.#running = null
        if (this.#again && !this.#disposed) { this.#again = false; this.poke() }
      })
  }

  /** Phones that can get a push now: paired here with a push key and allowed to read, and linked by the account. */
  /** Still paired here with this push key and allowed to read: a phone removed or narrowed mid-round gets nothing more. */
  #stillPaired(device: Device): boolean {
    return this.#options.devices().some(one => one.id === device.id && one.pushKey === device.pushKey && one.kid === device.kid
      && one.tiers.includes('read'))
  }

  /**
   * Whether a push can reach this phone, by the same facts `#targets` sends by, and the first reason it cannot. A
   * push is the only thing that reaches a phone whose app is closed. See `phoneReach` for the phone's own report.
   */
  async reach(deviceId: string, report?: PhoneAlertsReport): Promise<PhoneAlertsReason | 'unconfirmed' | null> {
    let status: HarnessDeskAccountStatus
    try { status = await this.#options.account.status() } catch { return 'no-account' }
    return phoneReach(status, this.#options.devices(), deviceId, report)
  }

  async #targets(): Promise<Device[]> {
    let status: HarnessDeskAccountStatus
    try { status = await this.#options.account.status() } catch { return [] }
    if (status.status !== 'signedIn' || !status.desk.reachable) return []
    const linked = new Set(status.phones.map(phone => phone.deviceId))
    return this.#options.devices().filter(device => linked.has(device.id) && typeof device.pushKey === 'string' && device.pushKey.length > 0
      && Number.isInteger(device.kid) && device.kid >= 1 && device.tiers.includes('read'))
  }

  async #round(): Promise<void> {
    const targets = await this.#targets()
    if (this.#disposed) return
    if (targets.length === 0) {
      // Nothing already waiting or finished is backfilled when a phone becomes reachable.
      this.#waiting = null
      await this.#complete(targets, new Set(), 0)
      return
    }
    let inbox: LeadInbox
    try { inbox = await this.#options.inbox() } catch (error) {
      this.#options.log('phone push could not read the inbox', { error: error instanceof Error ? error.name : 'error' })
      if (this.#options.done) this.#wakeDone(this.#now() + PUSH_PAUSE_MS)
      return
    }
    const items = inbox.items.filter(item => item.needsYou && item.kind !== 'notice')
    const previous = this.#waiting
    this.#waiting = new Set(items.map(item => item.id))
    if (this.#disposed) return
    const now = this.#now()
    for (const [ref, at] of this.#pushedAt) if (now - at >= PUSH_REPEAT_MS) this.#pushedAt.delete(ref)
    const fresh = previous === null ? [] : items.filter(item => (!previous.has(item.id) || this.#answered.get(item.id) === true)
      && !this.#pushedAt.has(item.id))
    // An answered chat that stopped waiting, or asked again, starts over; one the Inbox still lists as before waits a read.
    for (const [id, asked] of this.#answered) if (asked || !this.#waiting.has(id)) this.#answered.delete(id)
    let leadName: string | null | undefined
    for (const item of fresh) {
      if (this.#disposed) return
      // Counted as pushed before anything is sent, so a failure is never retried into a second push for one item.
      this.#pushedAt.set(item.id, now)
      if (item.kind === 'lead' || item.kind === 'ask') leadName ??= await this.#options.leadName().catch(() => null)
      const body = this.#body(item, leadName ?? null, Math.floor(now / 1000), inbox.needsYou)
      if (!body) { this.#options.log('phone push skipped: too large', { kind: item.kind }); continue }
      const collapse = pushCollapse(item.id)
      for (const device of targets) await this.#send(device, body, collapse)
    }
    await this.#complete(targets, this.#waiting, inbox.needsYou)
  }

  async #complete(targets: readonly Device[], waiting: ReadonlySet<string>, needsYou: number): Promise<void> {
    const done = this.#options.done
    if (!done || this.#disposed) return
    const now = this.#now()
    // Keep a wake-up if a journal write fails.
    this.#wakeDone(now + PUSH_PAUSE_MS)
    const nextAt = await done.round(now, waiting, () => !this.#disposed, async item => {
      if (targets.length === 0) return
      const body = pushBody(item.ref, item.title, item.line, Math.floor(this.#now() / 1000), needsYou, undefined, item)
      if (!body) { this.#options.log('phone push skipped: too large', { kind: 'done' }); return }
      const collapse = pushCollapse(body.deep)
      for (const device of targets) await this.#send(device, body, collapse)
    })
    this.#wakeDone(nextAt)
  }

  #wakeDone(at: number | null): void {
    clearTimeout(this.#doneTimer)
    if (at === null || this.#disposed) return
    this.#doneTimer = setTimeout(() => this.#run(), Math.max(1, at - this.#now()))
    this.#doneTimer.unref?.()
  }

  /** `waiting`: how many Inbox items wait on the person as this push goes out, the one it is about included. */
  #body(item: LeadInboxItem, leadName: string | null, ts: number, waiting: number): PhonePushBody | null {
    const lead = leadName || 'Lead'
    switch (item.kind) {
      case 'ask': return pushBody(item.id, lead, item.title, ts, waiting)
      case 'lead': return pushBody(item.id, lead, item.count && item.count > 1 ? `Waiting for you on ${item.count} things` : 'Waiting for you', ts, waiting)
      case 'chat': {
        const open = item.target ? this.#approvals.get(item.target)?.at(-1) : undefined
        // The request by the id its card has on the phone, so the notification lands on it and may answer it.
        const request = open ? { card: phoneApprovalId(String(open.id)), risk: open.risk } : undefined
        const body = pushBody(item.id, item.title, open?.line ?? 'Waiting on you', ts, waiting, request)
        // Which request this push's notification is about, so an answer given on it is checked against that request.
        const split = item.target?.indexOf(':') ?? -1
        if (body && open && item.target && split > 0) {
          this.#notices.set(body.id, { runtime: item.target.slice(0, split), sessionId: item.target.slice(split + 1), approvalId: String(open.id) })
          while (this.#notices.size > NOTICES) this.#notices.delete(this.#notices.keys().next().value!)
        }
        return body
      }
      // A Team says what it waits on (a card's own ask) where the Inbox knows it.
      case 'team': {
        // Two questions for one Team share a destination, but each needs its own push id and collapse key.
        const deep = item.id.startsWith('consent:') ? (item.target ? `team:${item.target}` : null) : item.id
        return deep ? pushBody(item.id, item.title, item.detail || 'Waiting on you', ts, waiting, undefined, undefined, deep) : null
      }
      default: return null
    }
  }

  /**
   * Pushes a plugin's note to each phone that can get a push and has not muted the plugin (`mutedOn`). Nothing is
   * retried: a phone that is open reads the note from the desk, and one that missed the push reads it next time.
   */
  async sendNote(note: PhoneCardNote, mutedOn: ReadonlySet<string>): Promise<void> {
    if (this.#disposed) return
    const body = noteBody(note, Math.floor(this.#now() / 1000))
    if (!body) { this.#options.log('phone push skipped: too large', { kind: 'note' }); return }
    const targets = (await this.#targets()).filter(device => !mutedOn.has(device.id))
    const collapse = pushCollapse(`note\u0000${note.id}`)
    for (const device of targets) await this.#send(device, body, collapse)
  }

  /** True when one more note fits the desk's pace for notes, and counts it. */
  #allowNote(now: number): boolean {
    while (this.#notesSent.length > 0 && now - this.#notesSent[0]! >= 60_000) this.#notesSent.shift()
    if (this.#notesSent.length >= PUSH_NOTES_PER_MINUTE) return false
    this.#notesSent.push(now)
    return true
  }

  /** True when one more push fits the desk's pace and this phone's, and counts it. */
  #allow(deviceId: string, now: number): boolean {
    const recent = (list: number[]) => { while (list.length > 0 && now - list[0]! >= 60_000) list.shift(); return list }
    const desk = recent(this.#sent)
    const device = recent(this.#perDevice.get(deviceId) ?? [])
    if (desk.length >= PUSH_DESK_PER_MINUTE || device.length >= PUSH_DEVICE_PER_MINUTE) return false
    desk.push(now); device.push(now)
    this.#perDevice.set(deviceId, device)
    return true
  }

  async #send(device: Device, body: PhonePushBody, collapse: string): Promise<void> {
    const unavailable = () => this.#disposed || !this.#stillPaired(device) || (body.kind === 'done' && !this.#options.done?.enabled())
    if (unavailable()) return
    const now = this.#now()
    if (now < this.#pausedUntil || (this.#skip.get(device.id) ?? 0) > now) return
    if (!(body.kind === 'message' ? this.#allowNote(now) : this.#allow(device.id, now))) { this.#options.log('phone push held back: too many this minute', { device: device.id }); return }
    try {
      const sealed = await sealPushJson(fromB64u(device.pushKey), device.kid, device.id, body)
      // The phone link may have stopped, or the phone been removed, while this was sealed.
      if (unavailable()) return
      const status = await this.#options.account.sendPush({
        deviceId: device.id, kid: sealed.kid, nonce: sealed.nonce, ciphertext: sealed.ciphertext, priority: 'high', collapse,
      })
      if (status === 'unregistered') this.#skip.set(device.id, now + PUSH_UNREGISTERED_MS)
      this.#options.log('phone push', { device: device.id, status })
    } catch (error) {
      const refused = (this.#options.refusalStatus ?? accountRefusalStatus)(error)
      if (refused === 429 || refused === 401) this.#pausedUntil = now + PUSH_PAUSE_MS
      if (refused === 401) this.#options.onDeskRefused?.()
      // Not linked to this desk after all: left alone until the account says something has changed, which reading it does.
      if (refused === 403) { this.#skip.set(device.id, Number.POSITIVE_INFINITY); this.#options.onUnlinked?.(device.id) }
      this.#options.log('phone push failed', { device: device.id, ...(refused ? { status: refused } : { error: error instanceof Error ? error.name : 'error' }) })
    }
  }
}
