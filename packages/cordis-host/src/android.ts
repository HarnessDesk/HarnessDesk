import { createHash } from 'node:crypto'
import { validateIosAction } from './ios-validation.js'
import type { IosAction, PixelPoint } from './ios-types.js'
import { pinch } from './android-pinch.js'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { Service, type Context } from '@deepseek-ai/cordis'

import type { HostRuntime } from './runtime.js'
import { runDevice, runDeviceForPng } from './device-exec.js'
import { capabilityBroker } from './capabilities.js'

/**
 * `ctx.android` — Android devices and emulators, through `adb`.
 *
 * adb is the rare device CLI that needs no workarounds: install, launch,
 * screenshot, tap, key events and text input are all first-class verbs.
 * Screenshots come from `exec-out screencap -p` as raw PNG; `tap` takes the
 * pixels of that screenshot, because Android screencap pixels ARE the input
 * coordinate space — the cleanest see-then-act loop of the three engines.
 *
 * Gated by the manifest permission `android: true`. A machine without adb
 * gets a sentence naming the install, not a stack trace.
 */

const ADB_CANDIDATES = [
  'adb',
  join(homedir(), 'Library/Android/sdk/platform-tools/adb'),
  '/usr/local/bin/adb',
  '/opt/homebrew/bin/adb',
]

const adbBinary = (): string => {
  const explicit = process.env['HARNESSDESK_ADB']
  if (explicit) return explicit
  for (const candidate of ADB_CANDIDATES) {
    if (candidate === 'adb' || existsSync(candidate)) return candidate
  }
  return 'adb'
}

const missingAdb = (error: Error): Error =>
  /ENOENT/.test(error.message)
    ? new Error(
        'adb was not found. Install Android platform-tools (brew install --cask android-platform-tools) or set HARNESSDESK_ADB to its path.',
      )
    : error

/**
 * One argument, safe for the shell **on the device**.
 *
 * `adb shell a b c` does not pass three arguments: it joins them and hands
 * the line to the device's own shell, which then parses it. So every value a
 * caller supplies is shell source over there, and `;`, `&`, `|`, `$`, a
 * backtick or a parenthesis in it runs whatever follows — on the phone. An
 * agent driving the device is the caller, and a page it read is where the
 * text often comes from.
 *
 * Single quotes, because inside them the device shell expands nothing at all.
 * The one character that cannot appear inside single quotes is a single
 * quote, which is closed, escaped, and reopened — the standard `'\''`.
 *
 * Applied at every call site rather than the one that was reported: `text`
 * was found, and `launch` and `key` are the same door. `tap` is not on this
 * list because its arguments are numbers this file rounds itself.
 */
export const deviceArg = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`

export interface AndroidDevice {
  readonly serial: string
  readonly state: string
  readonly description: string
}

/**
 * The device a call names, if it names one — trimmed, as the tools trim it, so
 * a blank serial from any caller is no serial rather than a device called
 * `'   '`.
 */
const named = (serial: string | undefined): string | undefined => serial?.trim() || undefined

/** `-s <serial>` ahead of the subcommand when a device was named; nothing when not. */
const onDevice = (serial: string | undefined): string[] => {
  const device = named(serial)
  return device ? ['-s', device] : []
}

/**
 * The devices in `adb devices -l`, and nothing adb says about itself.
 *
 * Everything up to *and including* adb's own header is dropped, not only the
 * first line. When adb has to start its daemon on demand it prints
 * `* daemon not running; starting now at tcp:5037` and
 * `* daemon started successfully` **above** `List of devices attached`, and a
 * one-line slice turned both into devices — serial `*`, state `daemon` — and
 * then the header itself into one more, serial `List`. A line opening with `*`
 * is adb talking about itself wherever it appears, so it is never a device.
 * Without a header at all, every other line is still read, so an adb that
 * someday words its header differently lists devices rather than none. #43.
 */
export const parseAdbDevices = (stdout: string): AndroidDevice[] => {
  const lines = stdout.split('\n').map((line) => line.trim())
  const header = lines.findIndex((line) => line.startsWith('List of devices attached'))
  return lines
    .slice(header + 1)
    .filter((line) => line.length > 0 && !line.startsWith('*'))
    .map((line) => {
      const [serial, state, ...rest] = line.split(/\s+/)
      return { serial: serial ?? '', state: state ?? '', description: rest.join(' ') }
    })
}

/** The verbs `ctx.android` has, and the only ones the parent serves a plugin's process. */
export type AndroidAction = Extract<IosAction, { kind: 'swipe' | 'longPress' | 'drag' | 'pinch' | 'rotateDevice' }>
export const ANDROID_METHODS = ['frame', 'interact', 'openUrl', 'terminate', 'getAppearance', 'setAppearance', 'getFontScale', 'setFontScale', 'devices', 'install', 'launch', 'screenshot', 'tap', 'key', 'text', 'logcat'] as const
export type AndroidMethod = (typeof ANDROID_METHODS)[number]

/**
 * The devices themselves, behind one check of the caller's grant. The host's
 * own service runs these for a plugin in its process; the parent runs them
 * for a plugin in its own, with that plugin's grant.
 */
export class AndroidDevices {
  /**
   * `stopped`, when given, is the signal that ends a command early: the parent
   * passes its plugin process's lifetime, so a plugin that stops takes its
   * device work with it.
   */
  constructor(
    private readonly assertAndroid: () => void,
    private readonly stopped: () => AbortSignal | undefined = () => undefined,
  ) {}

  private get until(): { readonly signal?: AbortSignal } {
    const signal = this.stopped()
    return signal ? { signal } : {}
  }

  private async adb(args: readonly string[], what: string, timeoutMs?: number, serial?: string): Promise<string> {
    this.assertAndroid()
    try {
      const { stdout } = await runDevice(adbBinary(), [...onDevice(serial), ...args], {
        what,
        ...(timeoutMs ? { timeoutMs } : {}),
        ...this.until,
      })
      return stdout
    } catch (error) {
      throw await this.refusal(error as Error, serial)
    }
  }

  /**
   * adb's refusal, in words a caller can act on.
   *
   * With more than one device or emulator attached, adb refuses every
   * command that does not name one — `error: more than one device/emulator`
   * — and nothing here could name one, so a second emulator broke every
   * Android tool at once (#42). Named now, each command takes the serial
   * `android_devices` lists; not named, adb and `ANDROID_SERIAL` decide
   * exactly as before, which costs nothing while one device is attached. Only
   * the refusal is new, and it lists the devices to choose from.
   *
   * The listing goes to adb directly rather than through `adb()`, so a
   * refusal can never lead back into itself.
   */
  private async refusal(error: Error, serial: string | undefined): Promise<Error> {
    if (named(serial) !== undefined || !/more than one (device|emulator)/i.test(error.message)) return missingAdb(error)
    const ready = await runDevice(adbBinary(), ['devices', '-l'], { what: 'Listing Android devices' }).then(
      ({ stdout }) => parseAdbDevices(stdout).filter((device) => device.state === 'device'),
      () => [],
    )
    const which = ready.length > 0 ? ` (${ready.map((device) => device.serial).join(', ')})` : ''
    return new Error(
      `More than one Android device or emulator is connected${which}. Name one with \`serial\`, or set ANDROID_SERIAL for the desk.`,
    )
  }

  /** Connected devices and running emulators, from `adb devices -l`. */
  async devices(): Promise<readonly AndroidDevice[]> {
    return parseAdbDevices(await this.adb(['devices', '-l'], 'Listing Android devices'))
  }

  async install(apkPath: string, serial?: string): Promise<void> {
    await this.adb(['install', '-r', apkPath], `Installing ${apkPath}`, 180_000, serial)
  }

  /** Launches an activity (`com.example/.MainActivity`) or a package's default. */
  async launch(target: string, serial?: string): Promise<void> {
    if (target.includes('/')) {
      await this.adb(['shell', 'am', 'start', '-n', deviceArg(target)], `Launching ${target}`, 60_000, serial)
    } else {
      await this.adb(
        ['shell', 'monkey', '-p', deviceArg(target), '-c', 'android.intent.category.LAUNCHER', '1'],
        `Launching ${target}`,
        60_000,
        serial,
      )
    }
  }

  /** A PNG of the device screen, as a data URL. Pixels are tap coordinates. */
  async screenshot(serial?: string): Promise<string> {
    this.assertAndroid()
    try {
      return await runDeviceForPng(adbBinary(), [...onDevice(serial), 'exec-out', 'screencap', '-p'], {
        what: 'Screenshotting the device',
        ...this.until,
      })
    } catch (error) {
      throw await this.refusal(error as Error, serial)
    }
  }

  async openUrl(url: string, serial?: string) {
    if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) throw new Error('Give a URL with a scheme.')
    await this.adb(['shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', deviceArg(url)], 'Opening link', 60000, serial)
  }

  async terminate(bundleId: string, serial?: string) {
    if (!/^[a-zA-Z][\w.]*$/.test(bundleId)) throw new Error('Give an Android package name.')
    await this.adb(['shell', 'am', 'force-stop', deviceArg(bundleId)], 'Stopping app', undefined, serial)
  }

  async getAppearance(serial?: string) {
    const value = await this.adb(['shell', 'cmd', 'uimode', 'night'], 'Reading appearance', undefined, serial)
    const mode = /(?:^|:\s*)(yes|no|auto|custom)\b/i.exec(value.trim())?.[1]?.toLowerCase()
    return mode === 'yes' ? 'dark' : mode === 'no' ? 'light' : mode ?? 'unknown'
  }

  async setAppearance(value: 'dark' | 'light', serial?: string) {
    if (value !== 'dark' && value !== 'light') throw new Error('Choose dark or light.')
    await this.adb(['shell', 'cmd', 'uimode', 'night', value === 'dark' ? 'yes' : 'no'], 'Setting appearance', undefined, serial)
    return this.getAppearance(serial)
  }

  async getFontScale(serial?: string) {
    const value = await this.adb(['shell', 'settings', 'get', 'system', 'font_scale'], 'Reading font scale', undefined, serial)
    const scale = value.trim() === 'null' ? 1 : Number(value)
    if (!Number.isFinite(scale) || scale <= 0) throw new Error('Could not read the Android font scale.')
    return scale
  }

  async setFontScale(scale: number, serial?: string) {
    if (!Number.isFinite(scale) || scale < 0.5 || scale > 2) throw new Error('Font scale must be between 0.5 and 2.')
    await this.adb(['shell', 'settings', 'put', 'system', 'font_scale', String(scale)], 'Setting font scale', undefined, serial)
    return this.getFontScale(serial)
  }

  private async target(serial?: string) {
    const device = named(serial) ?? (await this.adb(['get-serialno'], 'Choosing Android device')).trim()
    if (!device || device === 'unknown') throw new Error('Choose a connected Android device.')
    return device
  }

  async frame(serial?: string) {
    const device = await this.target(serial)
    const url = await this.screenshot(device)
    const png = Buffer.from(url.slice(url.indexOf(',') + 1), 'base64')
    if (png.length < 24 || png.toString('ascii', 12, 16) !== 'IHDR') throw new Error('Cannot measure the Android screenshot.')
    const width = png.readUInt32BE(16), height = png.readUInt32BE(20)
    const frameId = createHash('sha256').update(JSON.stringify([device, width, height])).digest('base64url')
    return { width, height, url, frameId }
  }

  async interact(action: AndroidAction, serial?: string) {
    const device = await this.target(serial)
    const before = await this.frame(device)
    validateIosAction(action, before)
    if ('frameId' in action && action.frameId !== undefined && action.frameId !== before.frameId)
      throw new Error('This Android screenshot is stale. Capture the device again.')
    const run = (args: string[]) => this.adb(args, 'Sending Android input', 30000, device)
    const input = (...args: string[]) => run(['shell', 'input', ...args])
    const xy = (p: PixelPoint) => [String(Math.floor(p.x)), String(Math.floor(p.y))]
    switch (action.kind) {
      case 'longPress': await input('swipe', ...xy(action), ...xy(action), String(action.durationMs)); break
      case 'swipe': await input('swipe', ...xy(action.from), ...xy(action.to), String(action.durationMs)); break
      case 'rotateDevice': {
        const rotation = { portrait: '0', portraitUpsideDown: '2', landscapeLeft: '1', landscapeRight: '3' }[action.orientation]
        if (!rotation) throw new Error('Unsupported orientation.')
        const answer = await run(['shell', 'wm', 'user-rotation', 'lock', rotation])
        if (/unknown|error|usage/i.test(answer)) throw new Error('Device rotation requires wm user-rotation support.')
        break
      }
      case 'pinch': await pinch(action, run, this.stopped()); break
      case 'drag': {
        const help = await input('--help').catch(error => String(error))
        const first = action.path[0]!, last = action.path.at(-1)!
        if (action.path.length === 2 && /\bdraganddrop\b/.test(help)) {
          await input('draganddrop', ...xy(first), ...xy(last), String(last.tMs))
          break
        }
        if (!/\bmotionevent\b/.test(help)) throw new Error('This drag requires input motionevent or a two-point path with draganddrop.')
        // Only validated numbers enter this device-side script. One shell keeps the
        // pointer down during holds. Always try to release after a failed MOVE.
        const motion = (verb: string, p: PixelPoint) => 'input motionevent ' + verb + ' ' + xy(p).join(' ')
        const steps = [motion('DOWN', first)]
        for (const [i, point] of action.path.slice(1).entries()) {
          steps.push('sleep ' + ((point.tMs - action.path[i]!.tMs) / 1000).toFixed(3), motion('MOVE', point))
        }
        const up = motion('UP', last)
        await run(['shell', steps.join(' && ') + ' && ' + up + ' || { ' + up + '; exit 1; }'])
        break
      }
      default: throw new Error('Unsupported Android gesture.')
    }
    await new Promise(resolve => setTimeout(resolve, 350))
    return this.frame(device)
  }

  async tap(x: number, y: number, serial?: string): Promise<void> {
    await this.adb(
      ['shell', 'input', 'tap', String(Math.round(x)), String(Math.round(y))],
      `Tapping (${x}, ${y})`,
      undefined,
      serial,
    )
  }

  /** `KEYCODE_*` names or bare names like ENTER, BACK, HOME. */
  async key(key: string, serial?: string): Promise<void> {
    const code = key.startsWith('KEYCODE_') ? key : `KEYCODE_${key.toUpperCase()}`
    await this.adb(['shell', 'input', 'keyevent', deviceArg(code)], `Pressing ${key}`, undefined, serial)
  }

  async text(text: string, serial?: string): Promise<void> {
    // `input text` treats %s as space and chokes on raw spaces.
    await this.adb(['shell', 'input', 'text', deviceArg(text.replaceAll(' ', '%s'))], 'Typing', undefined, serial)
  }

  /** The last `lines` of logcat, optionally filtered to a tag. */
  async logcat(lines = 100, tag?: string, serial?: string): Promise<string> {
    const args = ['logcat', '-d', '-t', String(Math.min(lines, 1000))]
    // logcat's own `-s` — a tag filter, after `logcat`. The device's `-s` is
    // adb's, and goes before the subcommand; the two never meet.
    if (tag) args.push('-s', tag)
    return this.adb(args, 'Reading logcat', 30_000, serial)
  }
}

export class AndroidService extends Service {
  static [Service.tracker] = { associate: 'android', property: 'ctx' }

  // TypeScript's `private`, not `#`: Cordis hands plugins the service through a proxy.
  private readonly engine: AndroidDevices

  constructor(
    ctx: Context,
    private readonly runtime: HostRuntime,
  ) {
    super(ctx, 'android')
    this.engine = new AndroidDevices(() => this.runtime.owner(this.ctx).gate.assertAndroid())
  }

  private async call<M extends AndroidMethod>(method: M, args: Parameters<AndroidDevices[M]>): Promise<Awaited<ReturnType<AndroidDevices[M]>>> {
    const broker = capabilityBroker()
    // Trailing `undefined`s are dropped, so the parent reads the same defaults.
    const sent = [...args]
    while (sent.length && sent.at(-1) === undefined) sent.pop()
    if (broker) return await broker.call({ kind: 'android', method, args: sent }) as Awaited<ReturnType<AndroidDevices[M]>>
    return await (this.engine[method] as (...input: unknown[]) => Promise<unknown>).apply(this.engine, args) as Awaited<ReturnType<AndroidDevices[M]>>
  }

  /** Connected devices and running emulators, from `adb devices -l`. */
  devices(): Promise<readonly AndroidDevice[]> {
    return this.call('devices', [])
  }

  install(apkPath: string, serial?: string): Promise<void> {
    return this.call('install', [apkPath, serial])
  }

  /** Launches an activity (`com.example/.MainActivity`) or a package's default. */
  launch(target: string, serial?: string): Promise<void> {
    return this.call('launch', [target, serial])
  }

  /** A PNG of the device screen, as a data URL. Pixels are tap coordinates. */
  screenshot(serial?: string): Promise<string> {
    return this.call('screenshot', [serial])
  }

  frame(...args: Parameters<AndroidDevices['frame']>) { return this.call('frame', args) }
  interact(...args: Parameters<AndroidDevices['interact']>) { return this.call('interact', args) }
  openUrl(...args: Parameters<AndroidDevices['openUrl']>) { return this.call('openUrl', args) }
  terminate(...args: Parameters<AndroidDevices['terminate']>) { return this.call('terminate', args) }
  getAppearance(...args: Parameters<AndroidDevices['getAppearance']>) { return this.call('getAppearance', args) }
  setAppearance(...args: Parameters<AndroidDevices['setAppearance']>) { return this.call('setAppearance', args) }
  getFontScale(...args: Parameters<AndroidDevices['getFontScale']>) { return this.call('getFontScale', args) }
  setFontScale(...args: Parameters<AndroidDevices['setFontScale']>) { return this.call('setFontScale', args) }

  tap(x: number, y: number, serial?: string): Promise<void> {
    return this.call('tap', [x, y, serial])
  }

  /** `KEYCODE_*` names or bare names like ENTER, BACK, HOME. */
  key(key: string, serial?: string): Promise<void> {
    return this.call('key', [key, serial])
  }

  text(text: string, serial?: string): Promise<void> {
    return this.call('text', [text, serial])
  }

  /** The last `lines` of logcat, optionally filtered to a tag. */
  logcat(lines = 100, tag?: string, serial?: string): Promise<string> {
    return this.call('logcat', [lines, tag, serial])
  }
}
