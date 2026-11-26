import { existsSync, readFileSync } from 'node:fs'
import type { ComputerAction, ComputerApp, ComputerCapability, ComputerFrame, ComputerPermissions, ComputerSettings, ComputerState, ComputerTier } from '@harnessdesk/protocol'
import { currentComputerInputSignal, currentComputerInvocation } from './computer-invocation.js'
import { ComputerHelper, type ComputerHelperTransport } from './computer-helper.js'

interface PolicyEntry { bundleId: string; tier: 'deny' | ComputerTier; reason: string; prefix?: boolean }
// Both the helper and host consume this single table. A missing table refuses
// computer use rather than silently allowing security-sensitive applications.
function loadPolicy(): readonly PolicyEntry[] {
  try {
    const locations = [
      new URL('./computer-policy.json', import.meta.url),
      new URL('../native/mac-control/Sources/MacControlCore/Resources/app-policy.json', import.meta.url),
      new URL('../../native/mac-control/Sources/MacControlCore/Resources/app-policy.json', import.meta.url),
    ]
    const location=locations.find(path=>existsSync(path))
    if(!location)throw new Error()
    const value: unknown = JSON.parse(readFileSync(location, 'utf8'))
    if (!Array.isArray(value) || !value.length || value.some(p => !p || typeof p.bundleId !== 'string' || !['deny','view','click'].includes(p.tier) || typeof p.reason !== 'string')) throw new Error()
    return value as PolicyEntry[]
  } catch { throw new Error('Computer use safety policy is unavailable.') }
}
export interface ComputerApproval { readonly conversationId: string; readonly app: ComputerApp; readonly tier: ComputerTier; readonly signal: AbortSignal }
export interface ComputerControl { readonly conversationId: string; readonly agentName: string }
export interface ComputerEngineDependencies {
  readonly helper?: ComputerHelperTransport
  readonly getSettings?: () => ComputerSettings
  readonly approve?: (request: ComputerApproval) => Promise<boolean>
  readonly onControl?: (control: ComputerControl | null) => void
}
const defaultSettings = (): ComputerSettings => ({ enabled: false, alwaysAllow: [], alwaysDeny: [] })
const stopped = () => new Error('Stopped by the person.')
function appFrom(value: unknown): ComputerApp {
  const app = value as ComputerApp | undefined
  if (!app || typeof app.name !== 'string' || typeof app.bundleId !== 'string' || !app.bundleId || !(app.pid === null || Number.isInteger(app.pid) && Number(app.pid) > 0) || typeof app.frontmost !== 'boolean') throw new Error('The computer helper returned an invalid app identity.')
  return app
}
function frameFrom(value: Record<string, unknown>, app: string): ComputerFrame {
  if (typeof value.url !== 'string' || !value.url.startsWith('data:image/png;base64,') || !Number.isInteger(value.width) || Number(value.width) <= 0 || !Number.isInteger(value.height) || Number(value.height) <= 0 || typeof value.scale !== 'number' || !Number.isFinite(value.scale) || value.scale <= 0 || value.app !== app) throw new Error('The computer helper returned an invalid app screenshot.')
  return value as unknown as ComputerFrame
}
export class ComputerEngine implements ComputerCapability {
  readonly #helper: ComputerHelperTransport
  #owner: (ComputerControl & { controller: AbortController; cleanup: () => void }) | null = null
  #grants = new Map<string, Map<string, Promise<boolean>>>()
  #stopped = new Set<string>()
  #disposed = false
  constructor(private readonly dependencies: ComputerEngineDependencies = {}) { this.#helper = dependencies.helper ?? new ComputerHelper() }
  #settings(): ComputerSettings { return this.dependencies.getSettings?.() ?? defaultSettings() }
  #enabled(): void {
    if (this.#disposed) throw new Error('Computer use has stopped.')
    if (!this.#settings().enabled) { this.#release(); this.#grants.clear(); throw new Error('Computer use is off. Turn it on in Settings › Computer use.') }
  }
  #claim(): { conversationId: string; signal: AbortSignal } {
    this.#enabled()
    const invocation = currentComputerInvocation()
    if (this.#stopped.has(invocation.conversationId)) throw stopped()
    if (this.#owner && this.#owner.conversationId !== invocation.conversationId) throw new Error('The computer is busy with another conversation.')
    if (!this.#owner) {
      const controller = new AbortController()
      const cancel = () => this.release(invocation.conversationId)
      invocation.signal?.addEventListener('abort', cancel, { once: true })
      this.#owner = { conversationId: invocation.conversationId, agentName: invocation.agentName, controller, cleanup: () => invocation.signal?.removeEventListener('abort', cancel) }
      try { this.dependencies.onControl?.({ conversationId: invocation.conversationId, agentName: invocation.agentName }) }
      catch (error) { this.#release(); throw error }
    }
    const signals=[this.#owner.controller.signal,invocation.inputSignal,currentComputerInputSignal()].filter((signal):signal is AbortSignal=>signal!==undefined)
    return { conversationId: invocation.conversationId, signal: signals.length>1 ? AbortSignal.any(signals) : this.#owner.controller.signal }
  }
  async #request(request: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
    if(signal)currentComputerInvocation()
    if (signal?.aborted) throw stopped()
    try {
      const result = await this.#helper.request(request, signal)
      if(signal)currentComputerInvocation()
      if (signal?.aborted) throw stopped()
      return result
    } catch (error) {
      if(signal)currentComputerInvocation()
      if (signal?.aborted) throw stopped()
      throw error
    }
  }
  async permissions(signal?: AbortSignal): Promise<ComputerPermissions> {
    const value = await this.#request({ operation: 'permissions' }, signal)
    if (typeof value.accessibility !== 'boolean' || typeof value.screenRecording !== 'boolean') throw new Error('The computer helper returned invalid permission states.')
    return { accessibility: value.accessibility, screenRecording: value.screenRecording }
  }
  async requestPermissions(): Promise<ComputerPermissions> {
    const value = await this.#request({ operation: 'requestPermissions' })
    if (typeof value.accessibility !== 'boolean' || typeof value.screenRecording !== 'boolean') throw new Error('The computer helper returned invalid permission states.')
    return { accessibility: value.accessibility, screenRecording: value.screenRecording }
  }
  async state(): Promise<ComputerState> {
    try { return { settings: this.#settings(), permissions: await this.permissions(), available: true } }
    catch (error) { return { settings: this.#settings(), permissions: { accessibility: false, screenRecording: false }, available: false, reason: error instanceof Error ? error.message : 'Computer use is unavailable.' } }
  }
  async apps(): Promise<readonly ComputerApp[]> {
    const owner = this.#claim()
    const value = await this.#request({ operation: 'apps' }, owner.signal)
    if (!Array.isArray(value.apps) || value.apps.length > 10000) throw new Error('The computer helper returned an invalid app list.')
    return value.apps.map(appFrom)
  }
  async #authorize(name: string, action?: ComputerAction | {kind:'open'}): Promise<{ app: ComputerApp; signal: AbortSignal }> {
    if (typeof name !== 'string' || !name.trim() || name.length > 512) throw new Error('An app name or bundle id is required.')
    const owner = this.#claim()
    const app = appFrom((await this.#request({ operation: 'resolve', app: name }, owner.signal)).app)
    const id = app.bundleId.toLowerCase()
    const policy = loadPolicy().find(entry => entry.prefix ? id.startsWith(entry.bundleId.toLowerCase()) : id === entry.bundleId.toLowerCase())
    if (policy?.tier === 'deny') throw new Error(`Computer use is never allowed for this app: ${policy.reason}`)
    const settings = this.#settings()
    if (settings.alwaysDeny.some(value => value.toLowerCase() === id)) throw new Error('Computer use for this app is denied in Settings.')
    const tier: ComputerTier = policy?.tier ?? 'full'
    if (action && tier === 'view') throw new Error('This app is view only. Use the browser tools for web pages.')
    if (action && tier === 'click' && (action.kind === 'type' || action.kind === 'key' || action.kind === 'click' && !!action.modifiers?.length)) throw new Error('This app is click only. Typing, keys and modifier clicks are not allowed.')
    const permissions = await this.permissions(owner.signal)
    if (!permissions.accessibility) throw new Error('Accessibility permission is missing. Enable it in System Settings › Privacy & Security › Accessibility.')
    if (!permissions.screenRecording) throw new Error('Screen Recording permission is missing. Enable it in System Settings › Privacy & Security › Screen Recording.')
    if (!this.#grants.has(owner.conversationId)) this.#grants.set(owner.conversationId, new Map())
    const grants = this.#grants.get(owner.conversationId)!
    let decision = grants.get(id)
    if (decision === undefined) {
      // Store the pending decision before yielding: parallel tool calls must
      // ask once and share the person's answer, including a refusal.
      decision = Promise.resolve().then(async () => {
        currentComputerInvocation()
        if(owner.signal.aborted)throw stopped()
        const answer=settings.alwaysAllow.some(value => value.toLowerCase() === id) || await this.dependencies.approve?.({ conversationId: owner.conversationId, app, tier, signal: owner.signal }) === true
        // Cancelling a question is not the person's choice to deny the app.
        if(owner.signal.aborted)throw stopped()
        currentComputerInvocation()
        return answer
      })
      grants.set(id, decision)
    }
    let granted:boolean
    try {granted=await decision}
    catch(error){if(grants.get(id)===decision)grants.delete(id);throw error}
    currentComputerInvocation()
    if (owner.signal.aborted) throw stopped()
    if (!granted) throw new Error('Computer use for this app was denied for this conversation.')
    // Settings can change while a person is considering an approval.
    this.#enabled()
    if (this.#settings().alwaysDeny.some(value => value.toLowerCase() === id)) throw new Error('Computer use for this app is denied in Settings.')
    if (owner.signal.aborted) throw stopped()
    return { app, signal: owner.signal }
  }
  async #frame(app: ComputerApp, signal: AbortSignal): Promise<ComputerFrame> {
    return frameFrom(await this.#request({ operation: 'screenshot', app: app.bundleId }, signal), app.bundleId)
  }
  async open(name: string): Promise<ComputerFrame> {
    const { app, signal } = await this.#authorize(name, {kind:'open'})
    return frameFrom(await this.#request({ operation: 'open', app: app.bundleId }, signal), app.bundleId)
  }
  async screenshot(name?: string): Promise<ComputerFrame> {
    this.#enabled()
    if (!name) throw new Error('Specify an app for a screenshot. A main-display screenshot cannot enforce per-app access.')
    const { app, signal } = await this.#authorize(name)
    return this.#frame(app, signal)
  }
  async read(name: string, query?: string): Promise<{ outline: string }> {
    if (query !== undefined && (typeof query !== 'string' || query.length > 512)) throw new Error('The accessibility query must be at most 512 characters.')
    const { app, signal } = await this.#authorize(name)
    const result = await this.#request({ operation: 'read', app: app.bundleId, ...(query ? { query } : {}) }, signal)
    if (typeof result.outline !== 'string' || result.outline.length > 1024 * 1024) throw new Error('The computer helper returned an invalid accessibility outline.')
    return { outline: result.outline }
  }
  async interact(name: string, action: ComputerAction): Promise<ComputerFrame> {
    validateComputerAction(action)
    const { app, signal } = await this.#authorize(name, action)
    const { kind, ...args } = action
    return frameFrom(await this.#request({ ...args, operation: kind, app: app.bundleId }, signal), app.bundleId)
  }
  #release(): void {
    const owner = this.#owner
    if (!owner) return
    this.#owner = null; owner.cleanup(); owner.controller.abort()
    try { this.dependencies.onControl?.(null) } catch { /* Cleanup may run after the shell has closed. */ }
  }
  release(conversationId: string): void {
    if (this.#owner?.conversationId === conversationId) this.#release()
    this.#stopped.delete(conversationId)
  }
  close(conversationId: string): void { this.release(conversationId); this.#grants.delete(conversationId) }
  stop(conversationId?: string): void {
    const target=conversationId ?? this.#owner?.conversationId
    if(target)this.#stopped.add(target)
    if(this.#owner && (conversationId===undefined || this.#owner.conversationId===conversationId))this.#release()
  }
  dispose(): void { this.#disposed = true; this.#release(); this.#grants.clear(); this.#helper.dispose?.() }
}
export function validateComputerAction(action: ComputerAction): void {
  const invalid=()=>new Error('The computer action is invalid or exceeds its bounds.')
  if(!action || typeof action!=='object' || Array.isArray(action))throw invalid()
  const keys:Record<string,readonly string[]>={click:['kind','ref','x','y','button','count','modifiers'],type:['kind','text','ref'],key:['kind','key','modifiers','count'],scroll:['kind','deltaX','deltaY','x','y'],drag:['kind','from','to']}
  const allowed=keys[action.kind]
  if(!allowed || Object.keys(action).some(key=>!allowed.includes(key)))throw invalid()

  const coordinate = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 100000
  const point = (p: unknown) => !!p && typeof p === 'object' && coordinate((p as { x: unknown }).x) && coordinate((p as { y: unknown }).y)
  const ref = (s: unknown) => typeof s === 'string' && /^ref_[0-9]+$/.test(s)
  const modifiers = (v: unknown) => v === undefined || Array.isArray(v) && v.length <= 4 && v.every(m => ['command','shift','option','control'].includes(m))
  const count = (n: unknown, max: number) => n === undefined || Number.isInteger(n) && Number(n) >= 1 && Number(n) <= max
  let valid = false
  switch (action.kind) {
    case 'click': valid = (ref(action.ref) && action.x === undefined && action.y === undefined || action.ref === undefined && coordinate(action.x) && coordinate(action.y)) && modifiers(action.modifiers) && count(action.count, 2) && (action.button === undefined || ['left','right'].includes(action.button)); break
    case 'type': valid = typeof action.text === 'string' && action.text.length <= 16384 && (action.ref === undefined || ref(action.ref)); break
    case 'key': valid = typeof action.key === 'string' && action.key.length > 0 && action.key.length <= 32 && modifiers(action.modifiers) && count(action.count, 100); break
    case 'scroll': valid = [action.deltaX,action.deltaY].every(n => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= 10000) && (action.x === undefined && action.y === undefined || coordinate(action.x) && coordinate(action.y)); break
    case 'drag': valid = point(action.from) && point(action.to); break
  }
  if (!valid) throw new Error('The computer action is invalid or exceeds its bounds.')
}
