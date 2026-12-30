import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { ComputerBusyError, computerNeverAllowed, ScreenHelperError, type ComputerControl, type ScreenStream, type ScreenStreams } from '@harnessdesk/cordis-host'
import {
  SCREEN_ERROR_CODES, SCREEN_LIMITS, type ComputerPermissions, type LeadDeviceRef, type PhoneTier, type ScreenApp, type ScreenAppsParams, type ScreenIcons, type ScreenIconsParams,
  type ScreenEndedReason, type ScreenErrorCode, type ScreenEvent, type ScreenInputParams, type ScreenKeyframeParams, type ScreenRect, type ScreenSize,
  type ScreenStartParams, type ScreenStarted, type ScreenState, type ScreenStateParams, type ScreenStatsParams, type ScreenStopParams,
  type ScreenFitReason, type ScreenRegion, type ScreenViewport, type ScreenViewportParams, type ScreenViewportResult, type ScreenWindow, type ScreenWindowList, type ScreenWindowsParams,
} from '@harnessdesk/protocol'
import type { Logger } from './log.js'

/*
 * This computer's apps on a paired phone (docs/phone-screen.md): the switch, the lease, the session, flow control,
 * and every way a session ends. The helper is driven through `ScreenStreams`; the phone is reached through the
 * phone link's screen facet. Nothing typed on the phone is ever put in a log, a stats line or an error message.
 */

/** The phone link as the screen uses it: who a phone is, its media lane, its connection, the `screen` topic. */
export interface PhoneScreenLink {
  device(id: string): { readonly id: string; readonly name: string; readonly tiers: readonly PhoneTier[] } | null
  sendMedia(device: string, body: Uint8Array): boolean
  connection(device: string): { readonly route: 'nearby' | 'account'; readonly pressure: number } | null
  publish(event: ScreenEvent): void
  onDevicesChanged(listener: () => void): () => void
  /** How many phones are paired now. */
  paired(): number
}

/** The computer-use lease and grants, as the screen uses them. */
export interface PhoneScreenLease {
  holder(): ComputerControl | null
  claimExternal(control: ComputerControl, lost: () => void): Promise<void>
  releaseExternal(conversationId: string): void
  permissions(): Promise<ComputerPermissions>
}

export interface PhoneScreenOptions {
  /** The desk's state directory: `phone-screen.json` and `phone-screen/fits.json` live here. */
  readonly stateDir: string
  readonly streams: Pick<ScreenStreams, 'supported' | 'open' | 'once'>
  readonly lease: PhoneScreenLease
  /**
   * The window numbers of the "… is using your computer" indicator as shown now, from the shell that draws it. They
   * are the only windows the helper's cover check looks through; a host with no shell names none.
   */
  readonly indicatorWindows?: () => readonly number[]
  /** Stops an agent's control as Esc would, for a phone that asked to take over. */
  readonly takeOver: (conversationId: string) => Promise<void>
  readonly logger: Logger
  readonly now?: () => number
  /** False in tests, which call `tick()` themselves. */
  readonly timers?: boolean
}

/** Flow control and pacing (docs/phone-screen.md, "Flow control"). */
export const SCREEN_FLOW = Object.freeze({
  /** On the local network the picture keeps a phone's own pace, so a tap shows a frame sooner and a scroll is smooth. */
  nearbyFps: 60,
  /** Through the relay the bits go further at half the frames. A phone whose route is not known gets this one too. */
  relayFps: 30,
  startBitrate: 2_000_000,
  floorBitrate: 300_000,
  nearbyCeiling: 8_000_000,
  relayCeiling: 3_000_000,
  initialCredit: 2,
  pressureBytes: 512 * 1024,
  unacknowledged: 8,
  stallMs: 2000,
  calmMs: 2000,
  /**
   * How long a phone may send no `screen/stats` before its session ends (`phoneAway`): five minutes, long enough to
   * fetch a code from another app or answer a message and come back. The phone keeps the computer-use lease all that
   * time, with the desk's indicator up and Esc there ending it at once.
   */
  awayMs: 5 * 60_000,
  tickMs: 250,
  /** How often one phone may ask for icons: 64 apps a call, so a list of 500 twice over. */
  iconCallsPerMinute: 30,
  /** The transport's frame limit, less the stream id the host puts in front. */
  maxMediaBytes: 1024 * 1024 - 64,
})

const SENTENCES: Record<ScreenErrorCode, string> = {
  screenOff: 'Using this computer\'s apps from a phone is off. Turn it on in Settings › Mobile.',
  permissions: 'This computer needs Screen Recording and Accessibility for HarnessDesk. Allow them in Settings › Mobile.',
  locked: 'Unlock this computer first.',
  appNotAllowed: 'That app can never be used from a phone.',
  appNotFound: 'That app is not installed on this computer.',
  noWindow: 'The app opened no window.',
  busy: 'An agent is using this computer. Take over to stop it.',
  phoneBusy: 'Another phone is using this computer.',
  windowGone: 'That window has closed.',
  noStream: 'That stream has ended.',
  badInput: 'The request is not valid.',
  failed: 'Something went wrong on this computer.',
  covered: 'Something else is in front of that on this computer.',
  inUse: 'Someone is using the mouse at this computer.',
  fileChoice: 'That app is waiting for a file to be chosen on this computer. Choose one there, or open another app.',
  cannotRaise: 'That app would not come to the front on this computer. Switch to it there.',
}
const screenError = (code: ScreenErrorCode, message = SENTENCES[code]) => Object.assign(new Error(message), { wireCode: code })
const isCode = (code: string): code is ScreenErrorCode => (SCREEN_ERROR_CODES as readonly string[]).includes(code)
/** A helper refusal in the contract's words: its code with the host's own sentence, never the helper's text. */
const fromHelper = (error: unknown): Error =>
  screenError(error instanceof ScreenHelperError && isCode(error.code) ? error.code : 'failed')

const record = (value: unknown): Record<string, unknown> | null => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
const whole = (value: unknown, min: number, max: number): value is number => Number.isInteger(value) && (value as number) >= min && (value as number) <= max
const text = (value: unknown, max: number): string | null => typeof value === 'string' ? value.slice(0, max) : null
/** The helper's `ScreenRaise.securitySurfaces`: system prompts that ask for a password or approve a security change. */
const SECURITY_SURFACES: ReadonlySet<string> = new Set([
  'com.apple.SecurityAgent', 'com.apple.loginwindow', 'com.apple.CoreAuthUI', 'com.apple.LocalAuthentication.UIAgent',
  'com.apple.UserNotificationCenter', 'com.apple.coreservices.uiagent',
])
const FIT_REASONS: readonly ScreenFitReason[] = ['minimumSize', 'fixedSize', 'fullScreen', 'refused']
/** The helper's `fitReason`, beside a fit that did not take; anything else is no reason. */
const fitReasonOf = (fitted: unknown, value: unknown): { fitReason: ScreenFitReason } | Record<string, never> =>
  fitted === false && FIT_REASONS.includes(value as ScreenFitReason) ? { fitReason: value as ScreenFitReason } : {}
/** A zoomed region normalised to the window (0–1), as the helper kept it on the window. */
const regionOf = (value: unknown): ScreenRegion | null => {
  const v = record(value)
  const share = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1
  return v && share(v.x) && share(v.y) && share(v.width) && share(v.height) && v.width > 0 && v.height > 0
    ? { x: v.x, y: v.y, width: v.width, height: v.height } : null
}
const sizeOf = (value: unknown): ScreenSize | null => {
  const v = record(value)
  return v && whole(v.width, 1, 100_000) && whole(v.height, 1, 100_000) ? { width: v.width, height: v.height } : null
}
const windowOf = (value: unknown): ScreenWindow | null => {
  const v = record(value)
  if (!v || !whole(v.id, 1, SCREEN_LIMITS.u32) || typeof v.bundleId !== 'string' || !v.bundleId || v.bundleId.length > SCREEN_LIMITS.bundleIdChars) return null
  const size = sizeOf(v.size), app = text(v.app, 200), title = text(v.title, 300)
  if (!size || app === null || title === null || typeof v.frontmost !== 'boolean' || typeof v.fullScreen !== 'boolean') return null
  return { id: v.id, app, bundleId: v.bundleId, title, size, frontmost: v.frontmost, fullScreen: v.fullScreen }
}
/** The button left pressed after a run of events: a press holds it, a release or a click lets it go. */
const heldAfter = (held: 'left' | 'right' | null, events: ScreenInputParams['events']): 'left' | 'right' | null => {
  for (const event of events) {
    if (event.k === 'pointer') held = event.phase === 'down' ? event.button : event.phase === 'up' ? null : held
    else if (event.k === 'click') held = null
  }
  return held
}
/** A place on the picture, 0–1 each way, as the helper's `focus` event gives it; anything else is no place. */
const unitRectOf = (value: unknown): ScreenRect | null => {
  const v = record(value)
  const unit = (n: unknown): n is number => typeof n === 'number' && n >= 0 && n <= 1
  return v && unit(v.x) && unit(v.y) && unit(v.width) && unit(v.height) ? { x: v.x, y: v.y, width: v.width, height: v.height } : null
}
interface Frame { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
/**
 * Where a session fitted a window: the frame it had before the first fit, and the frames it was fitted to since,
 * oldest first, the latest `FIT_FRAMES`. The helper puts the window back while it sits at any of them, so a refit the
 * window never took (the helper stopped first) still leaves it restorable.
 */
interface Fit { readonly pid: number; readonly window: number; readonly before: Frame; readonly afters: readonly Frame[] }
const FIT_FRAMES = 4
const frameOf = (value: unknown): Frame | null => {
  const v = record(value)
  const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) < 1e6
  return v && finite(v.x) && finite(v.y) && finite(v.width) && finite(v.height) && v.width > 0 && v.height > 0 ? { x: v.x, y: v.y, width: v.width, height: v.height } : null
}
const sameFrame = (a: Frame, b: Frame) => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
/** Each frame once, at its latest place, the latest `FIT_FRAMES`. */
const framesOf = (frames: readonly Frame[]): Frame[] =>
  frames.filter((frame, at) => !frames.slice(at + 1).some(later => sameFrame(later, frame))).slice(-FIT_FRAMES)
/** A record in fits.json (`afters`, or the single `after` it held before), or a `fit` event, which names one frame. */
const fitOf = (value: unknown): Fit | null => {
  const v = record(value)
  if (!v || !whole(v.pid, 1, 0x7fff_ffff) || !whole(v.window, 1, SCREEN_LIMITS.u32)) return null
  const before = frameOf(v.before)
  const afters = framesOf((Array.isArray(v.afters) ? v.afters : [v.after]).map(frameOf).filter((frame): frame is Frame => frame !== null))
  return before && afters.length > 0 ? { pid: v.pid, window: v.window, before, afters } : null
}

/** The switch: off by default, and a file that cannot be read is off. */
export class PhoneScreenSettings {
  #enabled: boolean | undefined
  #queue: Promise<unknown> = Promise.resolve()
  constructor(readonly path: string) {}
  enabled(): boolean {
    if (this.#enabled !== undefined) return this.#enabled
    try {
      const value = record(JSON.parse(readFileSync(this.path, 'utf8')))
      this.#enabled = value?.enabled === true
    } catch { this.#enabled = false }
    return this.#enabled
  }
  write(enabled: boolean): Promise<void> {
    const work = this.#queue.catch(() => {}).then(async () => {
      await replace(this.path, `${JSON.stringify({ enabled }, null, 2)}\n`)
      this.#enabled = enabled
    })
    this.#queue = work
    return work
  }
}

/**
 * Every window a session fitted, so a crash still puts it back: one record per process and window. A change is made
 * on disk first and kept in memory only once the file holds it, so a save that fails leaves both as they were, and a
 * later save never carries it.
 */
export class PhoneScreenFits {
  static readonly MAX = 64
  #fits: readonly Fit[]
  #writing: Promise<void> = Promise.resolve()
  constructor(readonly path: string) {
    let fits: Fit[] = []
    try {
      const value = record(JSON.parse(readFileSync(path, 'utf8')))
      if (Array.isArray(value?.fits)) fits = value.fits.map(fitOf).filter((fit): fit is Fit => fit !== null).slice(-PhoneScreenFits.MAX)
    } catch { /* none, or unreadable: nothing to put back */ }
    this.#fits = fits
  }
  /** Oldest first, in fit order: the helper walks the list backwards, so the most recently fitted window goes back first. */
  list(): readonly Fit[] { return [...this.#fits] }
  get size(): number { return this.#fits.length }
  /** A window fitted again keeps its first `before` and adds the new frames to the ones it was fitted to. */
  record(fit: Fit): Promise<void> {
    return this.#change(fits => {
      const known = fits.find(other => fitKey(other) === fitKey(fit))
      const merged = known ? { ...fit, before: known.before, afters: framesOf([...known.afters, ...fit.afters]) } : fit
      return [...fits.filter(other => fitKey(other) !== fitKey(fit)), merged].slice(-PhoneScreenFits.MAX)
    })
  }
  forget(keys: ReadonlySet<string>): Promise<void> { return this.#change(fits => fits.filter(fit => !keys.has(fitKey(fit)))) }
  clear(): Promise<void> { return this.#change(() => []) }
  idle(): Promise<void> { return this.#writing.catch(() => {}) }
  #change(next: (fits: readonly Fit[]) => readonly Fit[]): Promise<void> {
    const work = this.#writing.catch(() => {}).then(async () => {
      const fits = next(this.#fits)
      await replace(this.path, `${JSON.stringify({ fits })}\n`)
      this.#fits = fits
    })
    this.#writing = work
    return work
  }
}
const fitKey = (fit: { pid: number; window: number }) => `${fit.pid}:${fit.window}`
/** The local network's frame rate only for a phone known to be on it: an unknown route gets the relay's. */
const fpsFor = (connection: { readonly route: 'nearby' | 'account' } | null): number =>
  connection?.route === 'nearby' ? SCREEN_FLOW.nearbyFps : SCREEN_FLOW.relayFps
/** How many indicator windows one input names at most; the helper refuses more. */
const LOOK_THROUGH_MAX = 16

/**
 * Whether frame `seq` comes after frame `than`. The helper numbers a stream's frames itself, a u32 from 1 that wraps
 * past 4294967295 to 1 and never uses 0 (docs/phone-screen.md, "Media frames"); the host only reads the number. So
 * the order is serial-number arithmetic over u32 (RFC 1982): newer when less than half the number space ahead.
 */
const newerFrame = (seq: number, than: number): boolean => {
  const ahead = (seq - than) >>> 0
  return ahead !== 0 && ahead < 0x8000_0000
}

async function replace(path: string, contents: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const temporary = `${path}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, contents, { mode: 0o600 })
    await rename(temporary, path)
  } finally { await rm(temporary, { force: true }).catch(() => {}) }
}

interface Live {
  readonly device: string
  deviceName: string
  readonly stream: number
  readonly lease: string
  readonly helper: ScreenStream
  readonly fitted: Set<string>
  window: ScreenWindow
  size: ScreenSize
  pixels: ScreenSize
  /** Credits the helper spent whose return waits on the link. */
  owed: number
  /** Frames handed to the transport that the phone has not acknowledged, by seq. */
  handed: number[]
  lastStatsAt: number
  lastHandedAt: number
  stallSince: number | null
  calmSince: number
  bitrate: number
  fps: number
  inputFrom: number
  inputCount: number
  /** The mouse button the phone's last input left pressed, as far as the host can tell from what it passed on. */
  held: 'left' | 'right' | null
  ending: Promise<boolean> | null
}

export class PhoneScreen {
  // Name only apps that the phone can already see. Never forward helper text or a window title.
  readonly #visibleApps = new Map<string, string>()
  #rememberApp(bundle: string, name: string): void {
    if (this.#visibleApps.size >= SCREEN_LIMITS.apps) this.#visibleApps.clear()
    if (/^[\p{L}\p{N} .()_-]{1,32}$/u.test(name)) this.#visibleApps.set(bundle, name)
  }

  readonly #settings: PhoneScreenSettings
  readonly #fits: PhoneScreenFits
  readonly #now: () => number
  readonly #listeners = new Set<() => void>()
  #link: PhoneScreenLink | null = null
  /** Phones were paired at the last count: removing the last of them turns the switch off. */
  #hadPhones = false
  /** The last phone went and the switch is off from that moment, but the file does not say so yet: the write is retried
   * until it does, so the switch never reads as on with no phone paired. */
  #offOwed = false
  /** The switch went off with the last phone and nobody has set it or paired a phone since. In memory only. */
  #offWithLastPhone = false
  #settling: Promise<void> | null = null
  #retry: ReturnType<typeof setTimeout> | null = null
  #retries = 0
  #unlink: (() => void) | null = null
  #live: Live | null = null
  /** Sessions whose ending has not yet given the lease back. */
  readonly #endings = new Set<Promise<boolean>>()
  #starting: Promise<ScreenStarted> | null = null
  #locked = false
  /** The grants read under way: every read that comes meanwhile shares it, so the switch, the window and a phone asking
   * at once wait on macOS once rather than one after another (each read can take the helper's whole timeout). */
  #asking: Promise<{ screenRecording: boolean; accessibility: boolean }> | null = null
  #nextStream = 1 + Math.floor(Math.random() * 0xffff)
  #timer: ReturnType<typeof setInterval> | null = null
  #disposed = false

  constructor(private readonly options: PhoneScreenOptions) {
    this.#settings = new PhoneScreenSettings(join(options.stateDir, 'phone-screen.json'))
    this.#fits = new PhoneScreenFits(join(options.stateDir, 'phone-screen', 'fits.json'))
    this.#now = options.now ?? Date.now
  }

  onChange(listener: () => void): () => void {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  /** The phone link is running: phones can reach the screen through it. */
  attach(link: PhoneScreenLink): () => void {
    this.#unlink?.()
    this.#link = link
    this.#hadPhones = link.paired() > 0
    const off = link.onDevicesChanged(() => this.#devicesChanged())
    const detach = () => {
      off()
      if (this.#link !== link) return
      this.#link = null
      this.#unlink = null
      // Mobile turned off: the phone cannot be reached, so its session ends.
      if (this.#live) void this.#end(this.#live, 'turnedOff')
    }
    this.#unlink = detach
    return detach
  }

  /** Windows a crashed helper or host left fitted, put back. Called at host start and before each session. */
  async restoreLeftovers(): Promise<boolean> {
    if (this.#fits.size === 0 || !this.options.streams.supported()) return false
    const fits = this.#fits.list()
    try {
      const reply = await this.options.streams.once('restore', { fits })
      await this.#fits.clear()
      return whole(reply.restored, 1, PhoneScreenFits.MAX)
    } catch (error) {
      // Kept for the next start: a helper that cannot run now may run then.
      this.options.logger.info('phone screen restore failed', { code: error instanceof ScreenHelperError ? error.code : 'failed' })
      return false
    }
  }

  /** The switch as everything here obeys it: off while a turn-off is still owed to the file. */
  #on(): boolean { return !this.#offOwed && this.#settings.enabled() }

  async state(params: ScreenStateParams = {}): Promise<ScreenState> {
    if (this.#offOwed) void this.#settleOff()
    const enabled = this.#on()
    const supported = this.options.streams.supported()
    // Off, the grants answer nothing anyone is shown, and asking the helper can take its whole timeout: a desk
    // opening Settings › Mobile must not wait on macOS to learn that the switch is off.
    const permissions = enabled && supported ? await this.#permissions() : { screenRecording: false, accessibility: false }
    // A computer that cannot share its apps says so before anyone turns the switch on, so Settings can explain it
    // rather than offer a switch that does nothing (Windows, Linux, macOS before 14).
    const reason = !supported ? 'macos' : !enabled ? 'off' : !permissions.screenRecording || !permissions.accessibility ? 'permissions' : this.#locked ? 'locked' : undefined
    const phone = params.device ? this.#link?.device(deviceId(params.device)) : undefined
    const allowed = phone?.tiers.includes('screen') ?? false
    const live = this.#live
    // A window's title can name a document or a page: the session is told to the desk, to the phone using it, and to a
    // phone that may use apps itself (it is why that phone is told phoneBusy), never to one that may only read.
    const told = live !== null && (!params.device || allowed || live.device === deviceId(params.device))
    return {
      enabled, available: reason === undefined, ...(reason ? { reason } : {}), permissions,
      ...(params.device ? { allowed } : {}),
      session: live && told ? { device: live.device, deviceName: live.deviceName, app: live.window.app, title: live.window.title } : null,
      ...(!enabled && this.#offWithLastPhone ? { offWithLastPhone: true as const } : {}),
    }
  }

  /** Settings › Mobile › Use this computer's apps from a phone. Off ends any session at once. */
  async setEnabled(enabled: boolean): Promise<ScreenState> {
    // The person's own choice supersedes a turn-off still owed for the last phone.
    if (enabled) this.#forgetOwedOff()
    this.#offWithLastPhone = false
    await this.#settings.write(enabled)
    if (!enabled && this.#live) await this.#end(this.#live, 'turnedOff')
    this.#changed()
    return this.state()
  }

  async windows(params: ScreenWindowsParams): Promise<ScreenWindowList> {
    this.#phone(params.device)
    await this.#ready()
    // A phone that shows the list reads it again to follow it, and each read asks every app with a window what its
    // windows are. One answer serves every read for a second.
    const reply = await this.#windowsRead(params.icons === true)
    const windows = (Array.isArray(reply.windows) ? reply.windows : []).map(windowOf)
      .filter((w): w is ScreenWindow => w !== null && computerNeverAllowed(w.bundleId) === null).slice(0, SCREEN_LIMITS.apps)
    for (const w of windows) this.#rememberApp(w.bundleId, w.app)
    const icons: Record<string, string> = {}
    const given = record(reply.icons)
    if (params.icons && given) for (const w of windows) {
      const icon = given[w.bundleId]
      if (typeof icon === 'string' && icon.length <= 64 * 1024 && /^[A-Za-z0-9+/=]+$/.test(icon)) icons[w.bundleId] = icon
    }
    return { windows, ...(params.icons ? { icons } : {}) }
  }

  async apps(params: ScreenAppsParams): Promise<{ apps: ScreenApp[] }> {
    this.#phone(params.device)
    await this.#ready()
    const reply = await this.#once('apps', {})
    const apps = (Array.isArray(reply.apps) ? reply.apps : []).flatMap((value): ScreenApp[] => {
      const v = record(value)
      if (!v || typeof v.bundleId !== 'string' || !/^[A-Za-z0-9.-]{1,255}$/.test(v.bundleId) || typeof v.running !== 'boolean') return []
      if (computerNeverAllowed(v.bundleId) !== null) return []
      const dock = Number.isInteger(v.dock) && (v.dock as number) >= 0 && (v.dock as number) < 1000 ? { dock: v.dock as number } : {}
      const lastUsed = typeof v.lastUsed === 'number' && Number.isFinite(v.lastUsed) && v.lastUsed > 0 && v.lastUsed <= 8.64e15
        ? { lastUsed: Math.round(v.lastUsed) } : {}
      return [{ bundleId: v.bundleId, name: text(v.name, 200) ?? v.bundleId, running: v.running, ...dock, ...lastUsed }]
    })
    for (const app of apps) if (app.running) this.#rememberApp(app.bundleId, app.name)
    // Running apps first, each group in the helper's order.
    return { apps: [...apps.filter(a => a.running), ...apps.filter(a => !a.running)].slice(0, SCREEN_LIMITS.apps) }
  }

  #windowsHeld: { readonly icons: boolean; readonly at: number; readonly reply: Promise<Record<string, unknown>> } | null = null
  #windowsRead(icons: boolean): Promise<Record<string, unknown>> {
    const held = this.#windowsHeld, now = this.#now()
    if (held && (held.icons || !icons) && now - held.at < 1000 && now >= held.at) return held.reply
    const reply = this.#once('windows', icons ? { icons: true } : {})
    this.#windowsHeld = { icons, at: now, reply }
    // A read that failed is not kept: the next one asks again.
    reply.catch(() => { if (this.#windowsHeld?.reply === reply) this.#windowsHeld = null })
    return reply
  }

  /** An app's icon as last read, under the stamp of the app it was read from (when the app was last changed on disk). */
  readonly #iconsHeld = new Map<string, { readonly icon: string; readonly stamp: number; at: number }>()
  /** When each phone last asked for icons, for the bound on how often it may. */
  readonly #iconCalls = new Map<string, number[]>()

  /**
   * The icons of the apps a list is about to draw. `screen/apps` names up to 500 apps and carries no pictures: a
   * phone asks for the ones its rows show, a screenful at a time. A never-allowed app has no icon here, as it has
   * no row; only an icon asked for, of the size and alphabet a PNG in base64 has, is passed on.
   *
   * An icon is kept by its app's bundle id and the stamp of the app on disk. One read within a minute is answered
   * from what is kept; after that the helper is told the stamps held and draws only the apps that changed. A phone
   * may ask 30 times a minute, enough for a list of 500 apps drawn twice over; past that the call is refused.
   */
  async icons(params: ScreenIconsParams): Promise<ScreenIcons> {
    const phone = this.#phone(params.device)
    await this.#ready()
    const now = this.#now()
    const calls = (this.#iconCalls.get(phone.id) ?? []).filter(at => now - at < 60_000 && at <= now)
    if (calls.length >= SCREEN_FLOW.iconCallsPerMinute) throw screenError('badInput', 'Too many icon requests at once. Try again in a minute.')
    this.#iconCalls.set(phone.id, [...calls, now])
    const asked = [...new Set(params.bundleIds)].filter(id => computerNeverAllowed(id) === null)
    const stale = asked.filter(id => { const held = this.#iconsHeld.get(id); return !held || now - held.at >= 60_000 || held.at > now })
    if (stale.length > 0) {
      const have = Object.fromEntries(stale.flatMap(id => { const held = this.#iconsHeld.get(id); return held ? [[id, held.stamp]] : [] }))
      const reply = await this.#once('icons', { bundleIds: stale, ...(Object.keys(have).length ? { have } : {}) })
      const given = record(reply.icons), stamps = record(reply.stamps)
      const same = new Set(Array.isArray(reply.same) ? reply.same.filter((id): id is string => typeof id === 'string') : [])
      for (const id of stale) {
        const icon = given?.[id], stamp = stamps?.[id], held = this.#iconsHeld.get(id)
        if (typeof icon === 'string' && icon.length <= 64 * 1024 && /^[A-Za-z0-9+/=]+$/.test(icon)) this.#iconsHeld.set(id, { icon, stamp: typeof stamp === 'number' && Number.isFinite(stamp) ? stamp : 0, at: now })
        else if (held && same.has(id)) held.at = now
        // No picture and not the same app as before: the app is gone, or has no icon to give.
        else this.#iconsHeld.delete(id)
      }
      // The oldest go first once more are held than any list names.
      for (const id of this.#iconsHeld.keys()) { if (this.#iconsHeld.size <= SCREEN_LIMITS.apps * 2) break; this.#iconsHeld.delete(id) }
    }
    const icons: Record<string, string> = {}
    for (const id of asked) { const held = this.#iconsHeld.get(id); if (held) icons[id] = held.icon }
    return { icons }
  }

  async start(params: ScreenStartParams): Promise<ScreenStarted> {
    const phone = this.#phone(params.device)
    await this.#ready()
    if (params.open?.bundleId && computerNeverAllowed(params.open.bundleId) !== null) throw screenError('appNotAllowed')
    if (this.#starting) throw screenError('busy', 'Another start is under way.')
    const starting = this.#start(phone, params)
    this.#starting = starting
    try { return await starting } finally { if (this.#starting === starting) this.#starting = null }
  }

  async viewport(params: ScreenViewportParams): Promise<ScreenViewportResult> {
    const live = this.#session(params.device, params.stream)
    let reply
    try {
      reply = await live.helper.request('viewport', { viewport: params.viewport, ...(params.region ? { region: params.region } : {}), ...(params.raise ? { raise: true } : {}) })
    } catch (error) { throw this.#coveredBy(error) ?? this.#raiseRefused(live, error) ?? fromHelper(error) }
    const size = sizeOf(reply.size), pixels = sizeOf(reply.pixels)
    if (!size || !pixels) throw screenError('failed')
    await this.#fits.idle()
    live.size = size
    live.pixels = pixels
    const region = regionOf(reply.region)
    return {
      size, pixels,
      ...(typeof reply.fitted === 'boolean' ? { fitted: reply.fitted, ...fitReasonOf(reply.fitted, reply.fitReason) } : {}),
      ...(region ? { region } : {}),
    }
  }

  /**
   * A refusal because of what is in front, in the host's words, when the helper named the app: a security prompt and
   * an app the phone may not use are described, never named; System Settings is on every Mac and is named, so the
   * person knows what to close; another app is named only when the phone can already see it. Else null.
   *
   * For a tap, a scroll or a key (`touch`), the phone says what covers the window only when the sentence has the
   * form "Blocked by … . Switch apps or move it on the Mac."; any other sentence becomes "Couldn't verify the window
   * under your tap" there (builds up to 21), so a prompt is told in that form. An explicit raise is shown as given.
   */
  #coveredBy(error: unknown, touch = false): Error | null {
    if (!(error instanceof ScreenHelperError) || error.code !== 'covered' || !error.message.startsWith('coveredApp:')) return null
    const bundle = error.message.slice('coveredApp:'.length)
    if (SECURITY_SURFACES.has(bundle)) return screenError('covered', touch
      ? 'Blocked by macOS\'s own prompt. Switch apps or move it on the Mac.'
      : 'A password or security prompt is open on this computer. Answer it there first.')
    if (bundle === 'com.apple.systempreferences') return screenError('covered', 'Blocked by System Settings. Switch apps or move it on the Mac.')
    if (computerNeverAllowed(bundle) !== null) return screenError('covered', 'Blocked by an app this phone cannot show. Switch apps or move it on the Mac.')
    const name = bundle === 'com.apple.dock' ? 'Dock' : bundle === 'com.apple.screencaptureui' ? 'Screenshot' : this.#visibleApps.get(bundle)
    return name ? screenError('covered', `Blocked by ${name}. Switch apps or move it on the Mac.`) : null
  }

  /** A raise macOS refused, in the host's words, naming what stayed in front when the helper said; else null. */
  #raiseRefused(live: { readonly window: { readonly app: string } }, error: unknown): Error | null {
    if (!(error instanceof ScreenHelperError) || error.code !== 'cannotRaise') return null
    const bundle = error.message.startsWith('cannotRaise:') ? error.message.slice('cannotRaise:'.length) : ''
    const over = bundle ? this.#visibleApps.get(bundle) ?? (bundle === 'com.apple.dock' ? 'Dock' : undefined) : undefined
    const app = live.window.app || 'That app'
    return screenError('cannotRaise', over
      ? `${app} would not come in front of ${over} on this computer. Switch to it there.`
      : `${app} would not come to the front on this computer. Switch to it there.`)
  }

  async input(params: ScreenInputParams): Promise<Record<string, never>> {
    const live = this.#session(params.device, params.stream)
    const now = this.#now()
    if (now - live.inputFrom >= 1000) { live.inputFrom = now; live.inputCount = 0 }
    if (live.inputCount + params.events.length > SCREEN_LIMITS.eventsPerSecond) throw screenError('badInput', 'Too much input at once.')
    live.inputCount += params.events.length
    // The shell's indicator takes no clicks and may sit over the window: its windows, named exactly and afresh with
    // every input, are the only ones the helper looks through.
    const lookThrough = (this.options.indicatorWindows?.() ?? []).filter(id => whole(id, 1, SCREEN_LIMITS.u32)).slice(0, LOOK_THROUGH_MAX)
    try { await live.helper.request('input', { events: params.events, lookThrough }) } catch (error) {
      // A refusal lets go of whatever the call held, in the helper.
      if (error instanceof ScreenHelperError && live.helper.running) live.held = null
      else live.held = heldAfter(live.held, params.events)
      throw this.#coveredBy(error, true) ?? this.#raiseRefused(live, error) ?? fromHelper(error)
    }
    live.held = heldAfter(live.held, params.events)
    return {}
  }

  /** A decode error, or a phone back from the background: the next frame is a keyframe, and older frames are not waited on. */
  keyframe(params: ScreenKeyframeParams): Record<string, never> {
    const live = this.#session(params.device, params.stream)
    live.helper.send('keyframe')
    live.handed = []
    this.#pump(live)
    return {}
  }

  stats(params: ScreenStatsParams): Record<string, never> {
    const live = this.#session(params.device, params.stream)
    live.lastStatsAt = this.#now()
    // 0 is no frame: a phone that has decoded nothing yet acknowledges nothing.
    if (params.seq !== 0) live.handed = live.handed.filter(seq => newerFrame(seq, params.seq))
    this.#pump(live)
    return {}
  }

  /** The phone's Stop (`stopped`), or the window's Stop with no device (`stoppedAtDesk`). */
  async stop(params: ScreenStopParams): Promise<{ restored: boolean }> {
    if (!params.device) {
      const live = this.#live
      return { restored: live ? await this.#end(live, 'stoppedAtDesk') : false }
    }
    if (!this.#on()) throw screenError('screenOff')
    const id = deviceId(params.device)
    const live = this.#live
    if (!live || live.device !== id || (params.stream !== undefined && live.stream !== params.stream)) throw screenError('noStream')
    return { restored: await this.#end(live, 'stopped') }
  }

  /** Paces credit, adapts the bitrate and notices a phone that went away. Runs every 250 ms while a session is live. */
  tick(): void {
    const live = this.#live
    if (!live || live.ending) return
    const now = this.#now()
    if (now - live.lastStatsAt >= SCREEN_FLOW.awayMs) { void this.#end(live, 'phoneAway'); return }
    const connection = this.#link?.connection(live.device) ?? null
    const ceiling = connection?.route === 'account' ? SCREEN_FLOW.relayCeiling : SCREEN_FLOW.nearbyCeiling
    this.#pump(live)
    let bitrate = live.bitrate
    if (live.stallSince !== null && now - live.stallSince >= SCREEN_FLOW.stallMs) {
      bitrate = Math.max(SCREEN_FLOW.floorBitrate, Math.floor(live.bitrate / 2))
      live.stallSince = now
      live.calmSince = now
    } else if (live.stallSince === null && now - live.calmSince >= SCREEN_FLOW.calmMs && now - live.lastHandedAt < SCREEN_FLOW.calmMs) {
      bitrate = Math.min(ceiling, Math.round(live.bitrate * 1.25))
      live.calmSince = now
    }
    if (connection) bitrate = Math.min(bitrate, ceiling)
    // The frame rate follows the route the phone is on now: a phone that left the local network keeps its session,
    // and one with no connection is not known to be local.
    const fps = fpsFor(connection)
    if (bitrate !== live.bitrate || fps !== live.fps) {
      live.bitrate = bitrate
      live.fps = fps
      live.helper.send('rate', { fps, bitrate })
    }
  }

  /** What the flow control holds now; for tests and diagnostics, never the picture or the input. */
  flow(): { bitrate: number; owed: number; unacknowledged: number; stalled: boolean } | null {
    const live = this.#live
    return live ? { bitrate: live.bitrate, owed: live.owed, unacknowledged: live.handed.length, stalled: live.stallSince !== null } : null
  }

  async dispose(): Promise<void> {
    this.#disposed = true
    const live = this.#live
    if (live) await this.#end(live, 'stoppedAtDesk')
    this.#unlink?.()
    this.#stopTimer()
    if (this.#retry) { clearTimeout(this.#retry); this.#retry = null }
    await this.#fits.idle()
  }

  // ── the session ──

  async #start(phone: { id: string; name: string }, params: ScreenStartParams): Promise<ScreenStarted> {
    const lease = `phone:${phone.id}`
    const current = this.#live
    if (current && current.device !== phone.id) throw screenError('phoneBusy')
    // The same phone starting again replaces its session.
    if (current) await this.#end(current, 'stopped')
    // A session still ending gives its lease back when it is done; a start that claimed first would lose its own.
    while (this.#endings.size > 0) await Promise.allSettled([...this.#endings])
    const holder = this.options.lease.holder()
    if (holder && holder.conversationId !== lease) {
      if (holder.conversationId.startsWith('phone:')) throw screenError('phoneBusy')
      if (!params.takeOver) throw screenError('busy')
      await this.options.takeOver(holder.conversationId)
      if (this.options.lease.holder()) throw screenError('busy')
    }
    await this.restoreLeftovers()
    let lost = false
    try {
      // Esc at the desk, or anything else that takes control back, ends the session as stopped at the desk.
      await this.options.lease.claimExternal({ conversationId: lease, agentName: phone.name }, () => {
        lost = true
        const live = this.#live
        if (live?.lease === lease) void this.#end(live, 'stoppedAtDesk')
      })
    } catch (error) {
      if (error instanceof ComputerBusyError) throw screenError('busy')
      throw screenError('failed', 'This computer could not show who is using it, so the phone was not let in.')
    }
    const fitted = new Set<string>()
    let live: Live | null = null
    let helper: ScreenStream
    try {
      helper = this.options.streams.open({
        onEvent: event => {
          if (event.event === 'fit') {
            // The helper moves the window only once this answers that the record is on disk (docs/phone-screen.md), so
            // fits.json knows a window before it moves; the frame a nudged window took is the one written after. A fit
            // that cannot be read or saved is answered too, as not saved: that window stays where it is.
            const fit = fitOf(event)
            if (fit) fitted.add(fitKey(fit))
            const saved = fit
              ? this.#fits.record(fit).then(() => true, error => {
                this.options.logger.info('phone screen fit not saved', { error: error instanceof Error ? error.name : 'error' })
                return false
              })
              : Promise.resolve(false)
            const seq = event.seq
            if (whole(seq, 1, Number.MAX_SAFE_INTEGER)) void saved.then(ok => { helper.send('recorded', { seq, saved: ok }) })
            return
          }
          if (live) this.#event(live, event)
        },
        onFrame: unit => { if (live) this.#frame(live, unit) },
        onExit: () => { if (live && !live.ending) void this.#end(live, 'failed') },
        // A refused `credit`, `keyframe`, `rate` or `recorded`: a host bug worth seeing, not a reason to end the session.
        onRefused: code => this.options.logger.info('phone screen helper refused a command', { code }),
      })
    } catch {
      this.options.lease.releaseExternal(lease)
      throw screenError('failed', 'This computer cannot share its apps right now.')
    }
    const target = params.window !== undefined ? { window: params.window } : { open: params.open }
    const fps = fpsFor(this.#link?.connection(phone.id) ?? null)
    let reply: Record<string, unknown>
    try {
      reply = await helper.request('start', { ...target, viewport: params.viewport, fps, bitrate: SCREEN_FLOW.startBitrate })
    } catch (error) {
      if (error instanceof ScreenHelperError && error.code === 'locked') { this.#locked = true; this.#changed() }
      await this.#abandon(helper, fitted, lease)
      throw fromHelper(error)
    }
    const window = windowOf(reply.window), size = sizeOf(reply.size), pixels = sizeOf(reply.pixels)
    if (!window || !size || !pixels || typeof reply.fitted !== 'boolean') {
      await this.#abandon(helper, fitted, lease)
      throw screenError('failed')
    }
    // The helper refuses these itself; the host does not take its word for it.
    if (computerNeverAllowed(window.bundleId) !== null) {
      await this.#abandon(helper, fitted, lease)
      throw screenError('appNotAllowed')
    }
    // Every fit is on disk before the phone hears the window moved.
    await this.#fits.idle()
    if (lost || this.#disposed || !this.#on()) {
      await this.#abandon(helper, fitted, lease)
      throw screenError(lost ? 'busy' : 'screenOff', lost ? 'Stopped at the desk.' : undefined)
    }
    const now = this.#now()
    live = {
      device: phone.id, deviceName: phone.name, stream: this.#nextStream, lease, helper, fitted, window, size, pixels,
      owed: 0, handed: [], lastStatsAt: now, lastHandedAt: now, stallSince: null, calmSince: now,
      bitrate: SCREEN_FLOW.startBitrate, fps, inputFrom: now, inputCount: 0, held: null, ending: null,
    }
    this.#nextStream = this.#nextStream >= SCREEN_LIMITS.u32 ? 1 : this.#nextStream + 1
    this.#live = live
    this.#locked = false
    helper.send('credit', { n: SCREEN_FLOW.initialCredit })
    this.#startTimer()
    this.options.logger.info('phone screen started', { device: phone.id })
    this.#changed()
    return {
      stream: live.stream, window, size, pixels, fitted: reply.fitted, ...fitReasonOf(reply.fitted, reply.fitReason),
      awayMs: SCREEN_FLOW.awayMs,
    }
  }

  /** A start that did not become a session: the helper puts back what it fitted, the lease goes back. */
  async #abandon(helper: ScreenStream, fitted: Set<string>, lease: string): Promise<void> {
    await this.#finishHelper(helper, fitted)
    this.options.lease.releaseExternal(lease)
  }

  /** Ends a helper and makes sure every window it fitted is back. True when a window was put back. */
  async #finishHelper(helper: ScreenStream, fitted: Set<string>, held: 'left' | 'right' | null = null): Promise<boolean> {
    if (helper.running) {
      try {
        const reply = await helper.request('stop', { restore: true })
        await this.#fits.idle()
        await this.#fits.forget(fitted)
        return reply.restored === true
      } catch { helper.kill() }
    }
    // The helper is gone without putting its windows back: the host does, from what it recorded. If it went with a
    // mouse button held for the phone, only another helper can let go of it; no button is released that this
    // session did not press, since a mouse-up could end a drag the person at the desk has going.
    await this.#fits.idle()
    if (held) await this.#releasePointer(held)
    return this.restoreLeftovers()
  }

  /** After a helper died holding `button` for the phone: lets go of it where the pointer is, so it does not stay down. */
  async #releasePointer(button: 'left' | 'right'): Promise<void> {
    if (!this.options.streams.supported()) return
    try { await this.options.streams.once('release', { button }) } catch (error) {
      this.options.logger.info('phone screen pointer not released', { code: error instanceof ScreenHelperError ? error.code : 'failed' })
    }
  }

  #end(live: Live, reason: ScreenEndedReason): Promise<boolean> {
    if (live.ending) return live.ending
    if (this.#live === live) this.#live = null
    this.#stopTimer()
    const ending = live.ending = (async () => {
      const restored = await this.#finishHelper(live.helper, live.fitted, live.held).catch(() => false)
      this.options.lease.releaseExternal(live.lease)
      this.#link?.publish({ kind: 'ended', device: live.device, stream: live.stream, reason })
      this.options.logger.info('phone screen ended', { device: live.device, reason })
      this.#changed()
      return restored
    })()
    this.#endings.add(ending)
    void ending.finally(() => this.#endings.delete(ending)).catch(() => {})
    return ending
  }

  #event(live: Live, event: Record<string, unknown>): void {
    if (live.ending) return
    switch (event.event) {
      case 'resized': {
        const window = windowOf(event.window), size = sizeOf(event.size), pixels = sizeOf(event.pixels)
        if (!window || !size || !pixels) return
        // The helper follows only the app's own windows; one of a never-allowed app ends the session instead.
        if (computerNeverAllowed(window.bundleId) !== null) { void this.#end(live, 'failed'); return }
        const titled = live.window.id !== window.id || live.window.title !== window.title || live.window.app !== window.app
        live.window = window
        live.size = size
        live.pixels = pixels
        const region = regionOf(event.region)
        this.#link?.publish({ kind: 'resized', device: live.device, stream: live.stream, size, pixels, window, ...(region ? { region } : {}) })
        if (titled) this.#changed()
        return
      }
      case 'title': {
        // Only the shown window's own, and only a title: at most a line of text, as the window list carries it.
        const title = text(event.title, 300)
        if (title === null || event.window !== live.window.id || title === live.window.title) return
        live.window = { ...live.window, title }
        this.#link?.publish({ kind: 'title', device: live.device, stream: live.stream, window: live.window.id, title })
        this.#changed()
        return
      }
      case 'focus': {
        // What has the keyboard, never what is in it: a flag or two and a place on the picture.
        if (typeof event.text !== 'boolean') return
        const rect = event.text ? unitRectOf(event.rect) : null
        this.#link?.publish({
          kind: 'focus', device: live.device, stream: live.stream, text: event.text,
          ...(event.text ? { secure: event.secure === true } : {}), ...(rect ? { rect } : {}),
        })
        return
      }
      case 'gone': void this.#end(live, 'windowClosed'); return
      case 'locked': this.#locked = true; void this.#end(live, 'stoppedAtDesk'); return
      case 'error': void this.#end(live, 'failed'); return
    }
  }

  #frame(live: Live, unit: Uint8Array): void {
    if (live.ending || unit.length < 20) return
    const seq = new DataView(unit.buffer, unit.byteOffset, unit.byteLength).getUint32(4)
    live.owed += 1
    const body = new Uint8Array(4 + unit.length)
    new DataView(body.buffer).setUint32(0, live.stream)
    body.set(unit, 4)
    const handed = body.length <= SCREEN_FLOW.maxMediaBytes && (this.#link?.sendMedia(live.device, body) ?? false)
    if (handed) {
      live.handed.push(seq)
      live.lastHandedAt = this.#now()
    } else {
      // Dropped, never queued: the next frame the phone gets must stand on its own.
      live.helper.send('keyframe')
    }
    this.#pump(live)
  }

  /** Returns credit while the phone has a connection, its transport is not behind, and it keeps up with acknowledgements. */
  #pump(live: Live): void {
    if (live.ending) return
    while (live.owed > 0) {
      const connection = this.#link?.connection(live.device)
      if (!connection || connection.pressure >= SCREEN_FLOW.pressureBytes) return
      if (live.handed.length >= SCREEN_FLOW.unacknowledged) {
        live.stallSince ??= this.#now()
        return
      }
      live.owed -= 1
      live.helper.send('credit', { n: 1 })
    }
    if (live.stallSince !== null) { live.stallSince = null; live.calmSince = this.#now() }
  }

  #devicesChanged(): void {
    const link = this.#link
    if (!link) return
    const live = this.#live
    if (live) {
      const phone = link.device(live.device)
      if (!phone || !phone.tiers.includes('screen')) void this.#end(live, 'revoked')
      else if (phone.name !== live.deviceName) { live.deviceName = phone.name; this.#changed() }
    }
    // The last paired phone removed, at the desk or from the phone: nothing is left to use this computer's apps, so
    // the switch goes off with it rather than staying on for whichever phone is paired next. A desk that never had a
    // phone keeps what the person set.
    const hadPhones = this.#hadPhones
    this.#hadPhones = link.paired() > 0
    // A phone paired again: the switch's earlier turn-off is no longer the news beside it.
    if (this.#hadPhones && this.#offWithLastPhone) { this.#offWithLastPhone = false; this.#changed() }
    if (hadPhones && !this.#hadPhones && this.#on()) {
      this.#offOwed = true
      this.#offWithLastPhone = true
      this.#retries = 0
      const live = this.#live
      if (live) void this.#end(live, 'turnedOff')
      this.#changed()
      void this.#settleOff()
    }
  }

  /** Writes the owed turn-off; a failed write is tried again, sooner at first, until the file says off. */
  #settleOff(): Promise<void> {
    if (!this.#offOwed || this.#disposed) return Promise.resolve()
    this.#settling ??= (async () => {
      try {
        await this.#settings.write(false)
        if (this.#offOwed) { this.#forgetOwedOff(); this.#changed() }
      } catch (error) {
        this.#retries += 1
        this.options.logger.warn('phone screen switch not yet written off', { attempt: this.#retries, code: (error as NodeJS.ErrnoException)?.code ?? 'failed' })
        if (this.options.timers !== false && !this.#retry && !this.#disposed) {
          this.#retry = setTimeout(() => { this.#retry = null; void this.#settleOff() }, Math.min(30_000, 1000 * 2 ** (this.#retries - 1)))
          this.#retry.unref?.()
        }
      } finally { this.#settling = null }
    })()
    return this.#settling
  }

  #forgetOwedOff(): void {
    this.#offOwed = false
    if (this.#retry) { clearTimeout(this.#retry); this.#retry = null }
  }

  // ── checks ──

  #phone(ref: LeadDeviceRef | undefined): { id: string; name: string } {
    if (!ref) throw screenError('badInput', 'Only a paired phone can do that.')
    const phone = this.#link?.device(deviceId(ref))
    if (!phone) throw screenError('screenOff', 'Mobile is off on this computer.')
    if (!this.#on()) throw screenError('screenOff')
    return { id: phone.id, name: phone.name.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').trim().slice(0, 40) || 'Phone' }
  }

  async #ready(): Promise<void> {
    if (!this.#on()) throw screenError('screenOff')
    if (!this.options.streams.supported()) throw screenError('screenOff', 'This computer needs macOS 14 or later to share its apps with a phone.')
    const permissions = await this.#permissions()
    if (!permissions.screenRecording || !permissions.accessibility) throw screenError('permissions')
  }

  #session(ref: LeadDeviceRef | undefined, stream: number): Live {
    if (!ref) throw screenError('badInput', 'Only a paired phone can do that.')
    if (!this.#on()) throw screenError('screenOff')
    const live = this.#live
    if (!live || live.ending || live.device !== deviceId(ref) || live.stream !== stream) throw screenError('noStream')
    return live
  }

  #permissions(): Promise<{ screenRecording: boolean; accessibility: boolean }> {
    if (this.#asking) return this.#asking
    const asking = this.#askPermissions()
    this.#asking = asking
    void asking.finally(() => { if (this.#asking === asking) this.#asking = null })
    return asking
  }

  async #askPermissions(): Promise<{ screenRecording: boolean; accessibility: boolean }> {
    try {
      const p = await this.options.lease.permissions()
      return { screenRecording: p.screenRecording === true, accessibility: p.accessibility === true }
    } catch { return { screenRecording: false, accessibility: false } }
  }

  async #once(op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    try {
      const reply = await this.options.streams.once(op, args)
      if (this.#locked) { this.#locked = false; this.#changed() }
      return reply
    } catch (error) {
      if (error instanceof ScreenHelperError && error.code === 'locked' && !this.#locked) { this.#locked = true; this.#changed() }
      throw fromHelper(error)
    }
  }

  #startTimer(): void {
    if (this.options.timers === false || this.#timer) return
    this.#timer = setInterval(() => this.tick(), SCREEN_FLOW.tickMs)
    this.#timer.unref?.()
  }

  #stopTimer(): void {
    if (this.#timer) clearInterval(this.#timer)
    this.#timer = null
  }

  #changed(): void {
    for (const listener of this.#listeners) {
      try { listener() } catch { /* a listener's failure is its own */ }
    }
  }
}

/** The phone's own device id: the link names a caller `phone:<id>`. */
const deviceId = (ref: LeadDeviceRef): string => ref.id.startsWith('phone:') ? ref.id.slice('phone:'.length) : ref.id

export type { ScreenViewport }
