import { SimulatorReservations, type SimulatorClaims, type DeviceSize } from './ios-reservations.js'
import { appLog, crashReports, buildApp, type LogQuery, type BuildQuery } from './ios-work.js'
import type { ScopeQuery } from '@harnessdesk/protocol'
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { IosHelper, IosInputUnavailableError, type IosInputTransport } from './ios-helper.js'
import { currentIosInputSignal, currentIosScope } from './ios-invocation.js'
import { validateIosAction } from './ios-validation.js'
import { IOS_COMMAND_TIMEOUTS } from './ios-timeouts.js'

import { diagnoseIosEnvironment, type IosEnvironmentDependencies } from './ios-environment.js'
import type { IosAction, IosAppearance, IosFrame, IosSetup, SimDevice } from './ios-types.js'
import { isPng, runDevice } from './device-exec.js'

const SIMCTL_BIN = 'xcrun'
/** PNG bytes per pixel above which a screen has drawn something; a dark one is about 0.02, a lit one 1 or more. */
const LIT_BYTES_PER_PIXEL = 0.1
const FRAME_NONCE_BYTES = 16
const FRAME_ID_SHAPE = /^[A-Za-z0-9_-]{64}$/
const screenRotations = new Map<string, NonNullable<IosFrame['rotation']>>([
  ['portrait', 0], ['portraitupsidedown', 2], ['landscapeleft', 3], ['landscaperight', 1],
])


interface DisplayReading {
  readonly id?: string
  /** `Device Name: primary` is the screen the native input helper drives (the device type's main screen). */
  readonly primary?: boolean
  readonly rotation: NonNullable<IosFrame['rotation']> | undefined
  readonly size: { width: number; height: number } | undefined
}

/** The frame an action names is not the screen as it is now (geometry, orientation or boot changed since). */
export class IosStaleFrameError extends Error {
  constructor() { super('The simulator screenshot is stale; capture a fresh frame before sending input.') }
}

const PIXEL_ACTIONS: ReadonlySet<IosAction['kind']> = new Set(['tap', 'tapSequence', 'longPress', 'swipe', 'drag', 'pinch', 'rotateGesture'])

const assertBundleId = (bundleId: string): void => {
  if (bundleId.startsWith('-')) throw new Error('An app bundle id cannot begin with -.')
}

export interface IosEngineDependencies {
  claims?: (scope: ScopeQuery) => SimulatorClaims
  buildRoot?: string
  reports?: string
  run?: typeof runDevice
  environment?: Partial<IosEnvironmentDependencies>
  input?: IosInputTransport
  exists?: typeof existsSync
  helperPath?: string
  getDefaultDevice?: () => string | null
}
export class IosEngine {
  private readonly reservations = new SimulatorReservations()
  private get claims() {
    const scope = currentIosScope()
    return scope && this.dependencies.claims?.(scope)
  }

  async reserveSize(size: DeviceSize) {
    const claims = this.claims
    if (!claims) throw new Error('Device sizes require a conversation with simulator reservations.')
    return this.reservations.select(this.run, claims, null, undefined, size)
  }

  async appLog(query: LogQuery, udid?: string) {
    return appLog(this.run, query, (await this.booted(udid)).udid)
  }

  async crashReports(bundleId: string, reportId?: string, udid?: string) {
    return crashReports(bundleId, reportId, (await this.booted(udid)).udid, this.dependencies.reports)
  }

  async build(query: BuildQuery, udid?: string) {
    const scope = currentIosScope()
    if (scope?.noPlace !== undefined) throw new Error(scope.noPlace)
    if (!scope?.workspaceRoot || !this.dependencies.buildRoot) throw new Error('Builds need an admitted checkout and a host build folder.')
    return buildApp(this.run, query, (await this.booted(udid)).udid, scope.workspaceRoot, this.dependencies.buildRoot)
  }

  private readonly input: IosInputTransport
  private inputQueue: Promise<unknown> = Promise.resolve()
  private readonly queues = new Map<string, Promise<unknown>>()
  private readonly frameKey = randomUUID()
  private readonly geometries = new Map<string, { width: number; height: number; rotation?: number; generation: string; epoch: string }>()
  private frameId(epoch: string, nonce = randomBytes(FRAME_NONCE_BYTES)): string {
    const signature = createHmac('sha256', this.frameKey).update(epoch).update(nonce).digest()
    return Buffer.concat([nonce, signature]).toString('base64url')
  }
  constructor(private readonly dependencies: IosEngineDependencies = {}) {
    this.input = dependencies.input ?? new IosHelper(dependencies.helperPath ? { executable: dependencies.helperPath } : {})
  }
  dispose(): void { this.input.dispose?.() }

  private readonly litScreens = new Map<string, { id: string; primary: boolean }>()
  private readonly generations = new Map<string, { state: string; generation: string; lastBootedAt?: string }>()

  async diagnose(): Promise<IosSetup> {
    return diagnoseIosEnvironment(this.dependencies.environment)
  }

  private get run(): typeof runDevice {
    return (binary, args, options) => {
      const signal = currentIosInputSignal()
      signal?.throwIfAborted()
      if (binary === SIMCTL_BIN && args[0] === 'simctl' && args[2] && !['list', 'create'].includes(args[1]!)) {
        const claims = this.claims
        if (claims && !claims.held().includes(args[2])) throw new Error('This conversation no longer holds the simulator.')
      }
      return (this.dependencies.run ?? runDevice)(binary, args, { ...options, ...(signal ? { signal } : {}) })
    }
  }

  /** Devices from `simctl list -j`, flattened with their runtime names. */
  async devices(): Promise<readonly SimDevice[]> {
    const { stdout } = await this.run(SIMCTL_BIN, ['simctl', 'list', 'devices', '-j'], {
      what: 'Listing simulators',
    })
    const parsed = JSON.parse(stdout) as {
      devices: Record<string, { udid: string; name: string; state: string; isAvailable?: boolean; lastBootedAt?: string }[]>
    }
    const out: SimDevice[] = []
    for (const [runtime, list] of Object.entries(parsed.devices)) {
      for (const device of list) {
        if (device.isAvailable === false) continue
        const udid = device.udid.toUpperCase()
        const previous = this.generations.get(udid)
        if (!previous || previous.state !== device.state || previous.lastBootedAt !== device.lastBootedAt) {
          this.generations.set(udid, { state: device.state, generation: randomUUID(), lastBootedAt: device.lastBootedAt })
        }
        out.push({
          udid,
          name: device.name,
          state: device.state,
          runtime: runtime.split('.').pop() ?? runtime,
        })
      }
    }
    return out
  }

  /** The booted device, or a sentence saying how to get one. */
  async booted(udid?: string): Promise<SimDevice> {
    const claims = this.claims
    if (claims && (!udid || !claims.held().includes(udid.toUpperCase()))) {
      udid = (await this.reservations.select(this.run, claims, this.dependencies.getDefaultDevice?.() ?? null, udid)).udid
    }
    if (!udid) throw new Error('Automatic simulator selection requires a live conversation.')
    const target = udid.toUpperCase()
    const device = (await this.devices()).find(d => d.udid === target && d.state === 'Booted')
    if (!device) throw new Error(`Simulator ${udid} is not booted. Choose a device from ios_devices and boot it with ios_boot.`)
    return device
  }

  /** Settings calls this only while the host excludes new reservations for this device. */
  async remove(device: SimDevice): Promise<void> {
    if (device.state === 'Booted') {
      await this.run(SIMCTL_BIN, ['simctl', 'shutdown', device.udid], { what: 'Shutting down the simulator' })
    } else if (device.state !== 'Shutdown') {
      throw new Error('Wait for this simulator to finish starting or stopping, then refresh.')
    }
    await this.run(SIMCTL_BIN, ['simctl', 'delete', device.udid], { what: 'Removing the simulator' })
  }

  async boot(udid: string, options: { openWindow?: boolean } = {}): Promise<void> {
    const claims = this.claims
    if (claims) await this.reservations.select(this.run, claims, null, udid, undefined, true)
    const device = (await this.devices()).find((device) => device.udid === udid.toUpperCase())
    if (!device) throw new Error('Choose an exact device udid from ios_devices before booting a simulator.')
    await this.run(SIMCTL_BIN, ['simctl', 'boot', device.udid], { what: 'Booting the simulator', timeoutMs: IOS_COMMAND_TIMEOUTS.boot })
    this.generations.set(device.udid, { state: 'Booted', generation: randomUUID() })
    // Open the Simulator app so the person can watch — same headed principle
    // as the browser engine.
    if (options.openWindow !== false) await this.run('open', ['-a', 'Simulator'], { what: 'Opening Simulator' }).catch(() => {})
  }

  async install(appPath: string, udid?: string): Promise<void> {
    const device = await this.booted(udid)
    await this.exclusive(device.udid, () => this.run(SIMCTL_BIN, ['simctl', 'install', device.udid, appPath], {
      what: `Installing ${appPath}`,
      timeoutMs: IOS_COMMAND_TIMEOUTS.install,
    }))
  }

  async launch(bundleId: string, udid?: string): Promise<void> {
    assertBundleId(bundleId)
    const device = await this.booted(udid)
    await this.exclusive(device.udid, () => this.run(SIMCTL_BIN, ['simctl', 'launch', device.udid, bundleId], {
      what: `Launching ${bundleId}`,
      timeoutMs: IOS_COMMAND_TIMEOUTS.launch,
    }))
  }

  async terminate(bundleId: string, udid?: string): Promise<void> {
    assertBundleId(bundleId)
    const device = await this.booted(udid)
    await this.exclusive(device.udid, () => this.run(SIMCTL_BIN, ['simctl', 'terminate', device.udid, bundleId], {
      what: `Terminating ${bundleId}`,
    }).catch(() => {}))
  }

  async openUrl(url: string, udid?: string): Promise<void> {
    const device = await this.booted(udid)
    await this.exclusive(device.udid, () => this.run(SIMCTL_BIN, ['simctl', 'openurl', device.udid, url], { what: `Opening ${url}` }))
  }

  /** A PNG at original resolution; coordinates refer to this image's pixels. */
  async screenshot(udid?: string): Promise<string> {
    return (await this.frame(udid)).url
  }

  private async exclusive<T>(udid: string, run: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(udid) ?? Promise.resolve()
    const work = previous.catch(() => {}).then(run)
    this.queues.set(udid, work)
    try { return await work } finally { if (this.queues.get(udid) === work) this.queues.delete(udid) }
  }
  async frame(udid?: string): Promise<IosFrame> {
    const device = await this.booted(udid)
    return this.exclusive(device.udid, () => this.captureFrame(device.udid))
  }

  private async captureFrame(udid?: string): Promise<IosFrame> {
    const device = await this.booted(udid)
    const generation = this.generations.get(device.udid)!.generation
    const dir = mkdtempSync(join(tmpdir(), 'hd-sim-'))
    const file = join(dir, 'shot.png')
    try {
      const displays = await this.readDisplays(device.udid)
      const orientationBefore = this.pickDisplay(device.udid, displays)?.rotation
      const observed = this.geometries.get(device.udid)
      if (observed && observed.rotation !== orientationBefore) this.geometries.delete(device.udid)
      await this.screenshotLit(device.udid, file, displays)
      const { rotation } = await this.readDisplay(device.udid)
      if (rotation !== orientationBefore) {
        this.geometries.delete(device.udid)
        throw new Error('The simulator display changed orientation during capture; capture a fresh frame.')
      }
      const png = readFileSync(file)
      if (!isPng(png) || png.length < 33 || png.readUInt32BE(8) !== 13 || png.toString('ascii', 12, 16) !== 'IHDR') {
        throw new Error('Could not read the screenshot PNG dimensions.')
      }
      const width = png.readUInt32BE(16)
      const height = png.readUInt32BE(20)
      if (width === 0 || height === 0 || width > 0x7fffffff || height > 0x7fffffff) throw new Error('Could not read the screenshot dimensions.')
      // Captures from other callers preserve the geometry epoch. Any observed
      // geometry/rotation/boot change revokes every earlier frame, even if it later returns.
      const previous = this.geometries.get(device.udid)
      const epoch = previous && previous.generation === generation && previous.width === width && previous.height === height && previous.rotation === rotation ? previous.epoch : randomUUID()
      this.geometries.set(device.udid, { width, height, ...(rotation === undefined ? {} : { rotation }), generation, epoch })
      const frame: IosFrame = { udid: device.udid, frameId: this.frameId(epoch), width, height, mimeType: 'image/png', url: `data:image/png;base64,${png.toString('base64')}`, ...(rotation === undefined ? {} : { rotation }) }
      return frame
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  /** The integrated screens `simctl io enumerate` lists: one on a phone, two on a foldable such as the iPhone Duo. */
  private async readDisplays(udid: string): Promise<readonly DisplayReading[]> {
    const { stdout } = await this.run(SIMCTL_BIN, ['simctl', 'io', udid, 'enumerate'], { what: 'Reading simulator display orientation' }).catch(() => ({ stdout: '', stderr: '' }))
    const starts = [...stdout.matchAll(/Screen ID:\s*(\d+)/g)]
    // An enumeration without screen ids is read as one screen with no id to name.
    const blocks = starts.length === 0
      ? [{ id: undefined as string | undefined, text: stdout }]
      : starts.map((match, index) => ({ id: match[1]!, text: stdout.slice(match.index, starts[index + 1]?.index ?? stdout.length) }))
    const out: DisplayReading[] = []
    for (const { id, text } of blocks) {
      // The integrated screens have the geometry the screenshot and digitizer share.
      const integrated = text.split(/Screen Type: Integrated/)[1]?.split(/Screen Type:/)[0]
      if (integrated === undefined) continue
      const value = integrated.match(/UI Orientation:\s*([^\r\n]+)/)?.[1]?.trim().toLowerCase().replace(/[ _-]/g, '')
      const pixels = integrated.match(/Pixel Size:[ \t]*\{[ \t]*(\d+),[ \t]*(\d+)[ \t]*\}/)
      const deviceName = text.match(/Device Name:\s*([^\r\n]+)/)?.[1]?.trim().toLowerCase()
      out.push({
        ...(id === undefined ? {} : { id, primary: deviceName === 'primary' }),
        rotation: screenRotations.get(value ?? ''),
        size: pixels ? { width: Number(pixels[1]), height: Number(pixels[2]) } : undefined,
      })
    }
    return out
  }

  /** The screen the frame and the input refer to: the one last seen lit, else the first. */
  private async readDisplay(udid: string) {
    const screen = this.pickDisplay(udid, await this.readDisplays(udid))
    return { rotation: screen?.rotation, size: screen?.size, id: screen?.id }
  }

  private pickDisplay(udid: string, screens: readonly DisplayReading[]): DisplayReading | undefined {
    const lit = this.litScreens.get(udid)?.id
    return screens.find((candidate) => candidate.id !== undefined && candidate.id === lit) ?? screens[0]
  }

  /**
   * A device with two integrated screens (the iPhone Duo) makes `simctl io screenshot` ask for `--display`, and only
   * the screen the hinge posture lights has anything on it; `enumerate` has no flag saying which. Capture each and
   * judge by how much the PNG holds per pixel: a dark screen compresses to almost nothing. Right after boot both are
   * dark, and then nothing is guessed. A screen that fails to capture is skipped, not fatal.
   */
  private async screenshotLit(udid: string, file: string, screens: readonly DisplayReading[]): Promise<void> {
    if (screens.length < 2 || screens.some((screen) => screen.id === undefined)) {
      this.litScreens.delete(udid)
      await this.run(SIMCTL_BIN, ['simctl', 'io', udid, 'screenshot', file], { what: 'Screenshotting the simulator' })
      return
    }
    const taken: { screen: DisplayReading; density: number }[] = []
    let failure: unknown
    for (const screen of screens) {
      const candidate = `${file}.${screen.id}`
      try {
        await this.run(SIMCTL_BIN, ['simctl', 'io', udid, 'screenshot', `--display=${screen.id}`, candidate], { what: 'Screenshotting the simulator' })
        const header = readFileSync(candidate).subarray(0, 24)
        const pixels = header.readUInt32BE(16) * header.readUInt32BE(20)
        if (pixels === 0) throw new Error('Could not read the screenshot dimensions.')
        taken.push({ screen, density: statSync(candidate).size / pixels })
      } catch (error) {
        if (currentIosInputSignal()?.aborted) throw error
        failure = error
      }
    }
    if (taken.length === 0) throw failure
    const lit = taken.filter((entry) => entry.density >= LIT_BYTES_PER_PIXEL)
    if (lit.length === 0) throw new Error('The simulator screen is not ready yet: both of its screens are dark. Try again in a moment.')
    const prior = this.litScreens.get(udid)?.id
    const chosen = lit.find((entry) => entry.screen.id === prior) ?? lit.reduce((best, entry) => (entry.density > best.density ? entry : best))
    this.litScreens.set(udid, { id: chosen.screen.id!, primary: chosen.screen.primary === true })
    renameSync(`${file}.${chosen.screen.id}`, file)
  }

  private async inputFrame(device: SimDevice): Promise<Pick<IosFrame, 'udid' | 'width' | 'height' | 'rotation'>> {
    const prior = this.geometries.get(device.udid)
    if (prior && prior.generation === this.generations.get(device.udid)?.generation && prior.rotation !== undefined) {
      const { rotation, size } = await this.readDisplay(device.udid)
      const landscape = rotation === 1 || rotation === 3
      const sameSize = size && ((size.width === prior.width && size.height === prior.height) ||
        (landscape && size.width === prior.height && size.height === prior.width))
      // Only reuse measured geometry. Native input checks it again before sending events.
      if (rotation === prior.rotation && sameSize) return { udid: device.udid, width: prior.width, height: prior.height, rotation }
      if (rotation !== undefined && (rotation !== prior.rotation || sameSize === false)) this.geometries.delete(device.udid)
    }
    return this.captureFrame(device.udid)
  }

  private async appearance(udid: string, value?: 'light' | 'dark'): Promise<IosAppearance> {
    try {
      const { stdout } = await this.run(SIMCTL_BIN, ['simctl', 'ui', udid, 'appearance', ...(value ? [value] : [])], { what: 'Reading simulator appearance' })
      const result = stdout.trim().toLowerCase()
      if (result === 'light' || result === 'dark') return result
      return /not supported|unsupported/.test(result) ? 'unsupported' : 'unknown'
    } catch (error) {
      if (/not supported|unsupported/i.test((error as Error).message)) return 'unsupported'
      throw error
    }
  }

  async getAppearance(udid?: string): Promise<IosAppearance> {
    const device = await this.booted(udid)
    return this.appearance(device.udid)
  }

  async setAppearance(value: 'light' | 'dark', udid?: string): Promise<IosAppearance> {
    if (value !== 'light' && value !== 'dark') throw new Error('Appearance must be light or dark.')
    const device = await this.booted(udid)
    return this.exclusive(device.udid, async () => {
      const applied = await this.appearance(device.udid, value)
      if (applied === 'unsupported') return applied
      return this.appearance(device.udid)
    })
  }

  private inputTurn<T>(run: () => Promise<T>): Promise<T> {
    const work = this.inputQueue.catch(() => {}).then(run)
    this.inputQueue = work.catch(() => {})
    return work
  }
  /** Serialize input and its frame together across all capability callers. */
  async interact(action: IosAction, udid?: string): Promise<IosFrame> {
    const inputGeneration = this.input.generation
    const resolveTarget = (id?: string) => this.booted(id).catch((error: unknown) => {
      if (/unable to find utility ["']?simctl|requires Xcode|invalid active developer path|spawn xcrun ENOENT/i.test(String(error))) throw new Error('iOS Simulator control requires Xcode; install and open Xcode, then select it in Settings › Locations › Command Line Tools.')
      throw error
    })
    const target = udid?.toUpperCase() ?? (await resolveTarget()).udid
    const signal = currentIosInputSignal()
    const assertCurrent = () => {
      signal?.throwIfAborted()
      if (inputGeneration !== this.input.generation) throw new Error('The simulator input helper stopped; queued input was cancelled.')
    }
    return this.exclusive(target, () => this.inputTurn(async () => {
      assertCurrent()
      const device = await resolveTarget(target)
      const before = await this.inputFrame(device)
      assertCurrent()
      if ('frameId' in action && action.frameId !== undefined) {
        if (!FRAME_ID_SHAPE.test(action.frameId)) throw new Error('Copy the complete frame ID from the last field of the screenshot caption.')
        const nonce = Buffer.from(action.frameId, 'base64url').subarray(0, FRAME_NONCE_BYTES)
        const epoch = this.geometries.get(device.udid)!.epoch
        if (this.frameId(epoch, nonce) !== action.frameId) throw new IosStaleFrameError()
      }
      // The native input helper drives the device's primary screen only; on a two-screen device showing the other one
      // a tap would land on a screen nobody is looking at.
      if (this.litScreens.get(device.udid)?.primary === false && PIXEL_ACTIONS.has(action.kind)) {
        throw new Error('The simulator is showing its second screen, and taps reach only the main one. Open or fold the device so the main screen is lit.')
      }
      validateIosAction(action, before)
      let result: Record<string, unknown>
      const claims = this.claims
      if (claims && !claims.held().includes(device.udid)) throw new Error('This conversation no longer holds the simulator.')
      try { result = await this.input.request(device.udid, action, before, signal) }
      catch (error) {
        if (!(error instanceof IosInputUnavailableError) || action.kind !== 'tap') throw error
        signal?.throwIfAborted()
        await this.legacyTap(action.x, action.y, before, signal)
        result = { method: 'legacy-window' }
      }
      const after = await this.captureFrame(device.udid)
      return typeof result['method'] === 'string' ? { ...after, inputMethod: result['method'] } : after
    }))
  }
  /** PR 1 compatibility only: requires exactly one booted device and moves the desktop pointer. */
  private async legacyTap(x: number, y: number, frame: Pick<IosFrame, 'udid' | 'width' | 'height'>, signal?: AbortSignal): Promise<void> {
    const booted = (await this.devices()).filter(device => device.state === 'Booted')
    signal?.throwIfAborted()
    if (booted.length > 1) throw new Error(`More than one simulator is booted (${booted.map(device => device.udid).join(', ')}). Tapping uses the Simulator window; shut down the other simulators before tapping.`)
    if (booted.length !== 1 || booted[0]!.udid !== frame.udid) throw new Error('The target simulator is no longer booted.')
    const cliclick = ['/opt/homebrew/bin/cliclick', '/usr/local/bin/cliclick'].find(path => (this.dependencies.exists ?? existsSync)(path))
    if (!cliclick) throw new Error('Tapping needs cliclick (brew install cliclick). Screenshots and launches work without it.')
    await this.run('open', ['-a', 'Simulator'], { what: 'Fronting Simulator' }).catch(() => {})
    signal?.throwIfAborted()
    const { stdout } = await this.run('osascript', ['-e', 'tell application "System Events" to tell process "Simulator" to get {position, size} of front window'], { what: 'Locating the Simulator window' })
    const numbers = stdout.match(/-?\d+/g)?.map(Number) ?? []
    if (numbers.length < 4) throw new Error('Could not read the Simulator window frame. Is the Simulator app open and frontmost on this desktop?')
    const [left, top, width, height] = numbers as [number, number, number, number]
    const screenX = Math.round(left + (x / frame.width) * width)
    const screenY = Math.round(top + 28 + (y / frame.height) * (height - 28))
    signal?.throwIfAborted()
    await this.run(cliclick, [`c:${screenX},${screenY}`], { what: `Tapping (${x}, ${y})` })
  }
  /**
   * The person's tap from the desk's Simulator pane. A frame the screen has moved on from is answered with the screen
   * as it is now and no tap, so the person sees what changed instead of tapping on something they did not see.
   */
  async tapFrame(udid: string, x: number, y: number, frameId: string): Promise<{ readonly outcome: 'tapped' | 'stale'; readonly frame: IosFrame }> {
    try { return { outcome: 'tapped', frame: await this.interact({ kind: 'tap', x, y, frameId }, udid) } }
    catch (error) {
      if (!(error instanceof IosStaleFrameError)) throw error
      return { outcome: 'stale', frame: await this.frame(udid) }
    }
  }
  async tap(x: number, y: number, udid?: string): Promise<void> { await this.interact({ kind: 'tap', x, y }, udid) }
}
