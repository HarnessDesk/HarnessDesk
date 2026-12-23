/*
 * This computer's apps on a paired phone: the wire shapes of `screen/…`. The contract, with the reasoning behind
 * each bound and code, is docs/phone-screen.md.
 */
import type { LeadDeviceRef } from './lead-presence.js'

/** Every bound a phone's screen call is held to. Anything past one is refused whole with `badInput`. */
export const SCREEN_LIMITS = Object.freeze({
  viewportMin: 100,
  viewportMax: 4096,
  pixelScaleMin: 1,
  pixelScaleMax: 4,
  textScaleMin: 0.5,
  textScaleMax: 2,
  eventsPerCall: 64,
  eventsPerSecond: 240,
  textBytes: 4096,
  scroll: 10_000,
  keyBytes: 32,
  modifiers: 4,
  bundleIdChars: 255,
  urlBytes: 2048,
  apps: 500,
  /** How many apps one `screen/icons` call names. */
  iconsPerCall: 64,
  /** Stream ids and frame sequence numbers travel as u32. */
  u32: 0xffff_ffff,
  /** A zoomed region (`screen/viewport`'s `region`), a share of the window (0–1): its smallest side. */
  regionMin: 0.01,
})

/**
 * `busy` is an agent holding the computer, which `takeOver` can end; `phoneBusy` is another phone's session, which
 * nothing from this phone ends. `failed` is a native failure on the computer (no encoder, the display went away,
 * capture stopped): nothing the phone can fix. `covered` answers `screen/input` alone: something other than the
 * streamed app is in front where the input pointed (or the app could not be brought to the front for keys), so nothing
 * was sent; the session goes on. `inUse` answers it too: the person at the desk moved the real mouse, and the phone's
 * pointer input waits until it has been still for a moment. A phone older than either code reads it as a refusal it
 * does not know and carries on. `fileChoice` answers `screen/start`: the only window the app has is its Open or Save
 * panel, a browser of the person's folders, which a session never starts on; the app waits for a file to be chosen at the
 * computer. A phone older than the code shows the sentence that comes with it. `cannotRaise` answers `screen/input`:
 * another app's window was over the point (or the app was not the front one for keys), the desk asked for the
 * streamed window in front once for the call, through every path macOS honours from a helper, and it did not come;
 * nothing was sent. Unlike `covered`, asking again will not help until something changes at the desk. A press or a
 * scroll over the desk app's own window, a password manager or a security prompt is never raised over: that stays
 * `covered`.
 */
export const SCREEN_ERROR_CODES = [
  'screenOff', 'permissions', 'locked', 'appNotAllowed', 'appNotFound', 'noWindow', 'busy', 'phoneBusy', 'windowGone', 'noStream', 'badInput', 'failed',
  'covered', 'inUse', 'fileChoice', 'cannotRaise',
] as const
export type ScreenErrorCode = typeof SCREEN_ERROR_CODES[number]

export type ScreenUnavailableReason = 'off' | 'macos' | 'permissions' | 'locked'

export interface ScreenSize {
  readonly width: number
  readonly height: number
}

/** A phone using this computer now. `device` is the phone's own device id. */
export interface ScreenSession {
  readonly device: string
  readonly deviceName: string
  readonly app: string
  readonly title: string
}

export interface ScreenState {
  /** The desk's switch, Settings › Mobile › Use this computer's apps from a phone. */
  readonly enabled: boolean
  /** Enabled, macOS 14 or later, both grants, and the screen not locked. */
  readonly available: boolean
  readonly reason?: ScreenUnavailableReason
  readonly permissions: { readonly screenRecording: boolean; readonly accessibility: boolean }
  /** To a phone only: whether that phone holds the `screen` tier. */
  readonly allowed?: boolean
  readonly session: ScreenSession | null
  /**
   * The switch is off because the last paired phone was removed (at the desk or with Disconnect on the phone), and the
   * person has not set it since: Settings › Mobile says so beside the switch. Held in memory until the switch is set or
   * a phone pairs; left out otherwise, and by a desk older than this field.
   */
  readonly offWithLastPhone?: true
}

export interface ScreenWindow {
  readonly id: number
  readonly app: string
  readonly bundleId: string
  readonly title: string
  readonly size: ScreenSize
  readonly frontmost: boolean
  readonly fullScreen: boolean
}

export interface ScreenWindowList {
  readonly windows: readonly ScreenWindow[]
  /** 64×64 PNGs, base64, keyed by bundle id. */
  readonly icons?: Readonly<Record<string, string>>
}

/** `screen/icons`: 64×64 PNGs, base64, keyed by the bundle ids asked for. An app with no icon to give has no entry. */
export interface ScreenIcons {
  readonly icons: Readonly<Record<string, string>>
}

export interface ScreenApp {
  readonly bundleId: string
  readonly name: string
  readonly running: boolean
  /**
   * Its place in the Mac's own Dock, 0 at the left, read when the list was asked for; left out for an app not kept
   * there. A phone can lay its launcher out as the person laid out their Dock.
   */
  readonly dock?: number
  /** When it was last opened at the Mac, milliseconds since 1970, as Spotlight keeps it; left out when unknown. */
  readonly lastUsed?: number
}

/** What to open: a link (in the desk's default browser, or in `bundleId`), or an app alone. At least one. */
export interface ScreenOpen {
  readonly bundleId?: string
  readonly url?: string
}

export interface ScreenViewport {
  readonly width: number
  readonly height: number
  readonly pixelScale: number
  readonly textScale: number
}

export interface ScreenStarted {
  readonly stream: number
  readonly window: ScreenWindow
  /** The window in desk points, after the fit. */
  readonly size: ScreenSize
  /** The video. */
  readonly pixels: ScreenSize
  /** False: full screen, or the app refused the size. */
  readonly fitted: boolean
  /** Beside `fitted: false`, why. Absent from an older desk. */
  readonly fitReason?: ScreenFitReason
  /**
   * How long, in milliseconds, this desk keeps the session, and the computer, for a phone that has gone quiet (no
   * `screen/stats`, as in the background) before it ends it as `phoneAway`. A phone words its notices from it. Absent
   * from an older desk, which ends a quiet session after one minute.
   */
  readonly awayMs?: number
}

/**
 * Why a window was not fitted to the phone's pane. `minimumSize`: the app will not go as small as the pane, so the
 * window was given the pane's shape at its own minimum (`size` says what it got: the picture fills the pane, scaled
 * down) and asking again cannot help; `fixedSize`: the window cannot be resized and does not have the pane's shape (a
 * fixed-size window that has it answers `fitted: true`); `fullScreen`: it is full screen at the desk; `refused`:
 * anything else (the app did not answer, the desk could not record the move), and a retry may take. A phone offers to
 * retry the fit only for `refused`.
 */
export type ScreenFitReason = 'minimumSize' | 'fixedSize' | 'fullScreen' | 'refused'

/**
 * A part of the streamed window, normalised to it (0–1 from its top-left corner, the same space as input points):
 * what a zoomed phone shows. Each side at least `SCREEN_LIMITS.regionMin`; a part running past the window's edge is
 * cut at it.
 */
export interface ScreenRegion {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/**
 * `screen/viewport`'s answer. `size` is the window in desk points; `pixels` is the video. With a `region` asked for,
 * the video is of that part of the window at up to the display's own pixels, and `region` says the part it is (kept
 * on the window); absent, the video is of the whole window. Input points stay 0–1 across the whole window either way.
 */
export interface ScreenViewportResult {
  readonly size: ScreenSize
  readonly pixels: ScreenSize
  /** Absent from an older desk. */
  readonly fitted?: boolean
  readonly fitReason?: ScreenFitReason
  readonly region?: ScreenRegion
}

export type ScreenModifier = 'command' | 'option' | 'control' | 'shift'
export type ScreenButton = 'left' | 'right'

export type ScreenInput =
  | { readonly k: 'pointer'; readonly phase: 'down' | 'move' | 'up'; readonly x: number; readonly y: number; readonly button: ScreenButton }
  | { readonly k: 'click'; readonly x: number; readonly y: number; readonly button: ScreenButton; readonly count: 1 | 2 | 3 }
  /** Finger travel, in desk points. */
  | { readonly k: 'scroll'; readonly x: number; readonly y: number; readonly dx: number; readonly dy: number }
  | { readonly k: 'text'; readonly text: string }
  | { readonly k: 'key'; readonly key: string; readonly modifiers: readonly ScreenModifier[] }

export type ScreenEndedReason = 'stopped' | 'stoppedAtDesk' | 'windowClosed' | 'revoked' | 'turnedOff' | 'phoneAway' | 'failed'

/** A place on the picture: 0–1 across the streamed window, from its top left. */
export interface ScreenRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/**
 * Topic `screen`. A phone ignores an event that names another device, and one whose kind it does not know.
 *
 * `focus` follows the phone's own input: what has the keyboard in the streamed app changed between a text field and
 * anything else, or the field moved. `text` says whether it takes typing, `secure` that it hides it (a password),
 * and `rect` where it is, when the app says. The phone brings its keyboard up for a field and keeps the field in view.
 *
 * `title` says the shown window was renamed at the desk (a document saved under a name, a page that loaded), at most
 * once a second, the last change always told; the phone's header follows. `resized` carries `region` while the
 * video is of a zoomed part of the window (a window followed to is shown whole, without it).
 */
export type ScreenEvent =
  | { readonly kind: 'ended'; readonly device: string; readonly stream: number; readonly reason: ScreenEndedReason }
  | { readonly kind: 'resized'; readonly device: string; readonly stream: number; readonly size: ScreenSize; readonly pixels: ScreenSize; readonly window: ScreenWindow; readonly region?: ScreenRegion }
  | { readonly kind: 'title'; readonly device: string; readonly stream: number; readonly window: number; readonly title: string }
  | { readonly kind: 'focus'; readonly device: string; readonly stream: number; readonly text: boolean; readonly secure?: boolean; readonly rect?: ScreenRect }

/** What the phone link adds to a phone's call: which phone is asking. The window's calls carry none. */
export interface ScreenCaller { readonly device?: LeadDeviceRef }

export type ScreenStartParams = ScreenCaller & { readonly viewport: ScreenViewport; readonly takeOver?: boolean } & (
  | { readonly window: number; readonly open?: undefined }
  | { readonly open: ScreenOpen; readonly window?: undefined }
)

export type ScreenStateParams = ScreenCaller
export type ScreenWindowsParams = ScreenCaller & { readonly icons?: boolean }
export type ScreenAppsParams = ScreenCaller
/** The apps whose icons a list is about to draw: 1 to `SCREEN_LIMITS.iconsPerCall` bundle ids. */
export type ScreenIconsParams = ScreenCaller & { readonly bundleIds: readonly string[] }
/** `region`: the part of the window the phone shows zoomed, for a sharp picture of it; absent is the whole window. */
export type ScreenViewportParams = ScreenCaller & {
  readonly stream: number
  readonly viewport: ScreenViewport
  readonly region?: ScreenRegion
  /**
   * Bring the session's window to the front first, and check that it got there: no other app's ordinary window over
   * it. Refused with `cannotRaise`, in a sentence naming what is in front, when macOS keeps it behind. A phone's
   * explicit "bring it to the front"; input over another app's window raises it on its own as well.
   */
  readonly raise?: true
}
export type ScreenInputParams = ScreenCaller & { readonly stream: number; readonly events: readonly ScreenInput[] }
export type ScreenKeyframeParams = ScreenCaller & { readonly stream: number }
export type ScreenStatsParams = ScreenCaller & { readonly stream: number; readonly seq: number; readonly decodeMs?: number }
/** From the window, with no `device`: ends whatever session is running, as Stop at the desk (`stoppedAtDesk`). */
export type ScreenStopParams = ScreenCaller & { readonly stream?: number }

/** Media frames, plaintext kind 0x02 in the phone's end-to-end session. */
export const SCREEN_MEDIA = Object.freeze({
  version: 1,
  codecH264: 1,
  flagKeyframe: 1,
  /** stream u32 · version u8 · codec u8 · flags u8 · reserved u8 · seq u32 · pts u64 · width u16 · height u16. */
  headerBytes: 24,
})
