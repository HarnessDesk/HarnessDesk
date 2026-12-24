import { existsSync, readFileSync } from 'node:fs'
import type { ComputerAction, ComputerApp, ComputerCapability, ComputerFrame, ComputerPermissions, ComputerSettings, ComputerState, ComputerTier } from '@harnessdesk/protocol'
import { currentComputerInputSignal, currentComputerInvocation } from './computer-invocation.js'
import { pluginCallNow, type PluginCallNow } from './calling-plugin.js'
import { ComputerHelper, type ComputerHelperTransport } from './computer-helper.js'
import { COMPUTER_APPROVAL_MS } from './computer-deadlines.js'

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
/**
 * Why an app is never allowed, or null. The policy table's blocked entries only: its view-only and click-only tiers
 * fence agents, and the phone screen is the person.
 */
export function computerNeverAllowed(bundleId: string): string | null {
  const id = bundleId.toLowerCase()
  const policy = loadPolicy().find(entry => entry.tier === 'deny' && (entry.prefix ? id.startsWith(entry.bundleId.toLowerCase()) : id === entry.bundleId.toLowerCase()))
  return policy ? policy.reason : null
}
export interface ComputerApproval { readonly conversationId: string; readonly app: ComputerApp; readonly tier: ComputerTier; readonly signal: AbortSignal }
export type ComputerApprovalDecision = 'allowed' | 'denied' | 'unanswered'
interface ComputerOwner extends ComputerControl {
  controller: AbortController; cleanup: () => void; ready: Promise<unknown>
  /** Set for a holder outside agents' conversations (a phone): told when control is taken from it. */
  lost?: () => void
}
/** Thrown when a holder outside agents' conversations cannot have the computer because someone else holds it. */
export class ComputerBusyError extends Error {
  readonly wireCode = 'busy'
  constructor() { super('The computer is busy.') }
}
interface ComputerAuthorization { app:ComputerApp; signal:AbortSignal; acquired:ComputerOwner|null }
export interface ComputerControl { readonly conversationId: string; readonly agentName: string }
export interface ComputerEngineDependencies {
  readonly helper?: ComputerHelperTransport
  readonly getSettings?: () => ComputerSettings
  readonly approve?: (request: ComputerApproval) => Promise<ComputerApprovalDecision | boolean>
  /**
   * The shell's stop indicator. Control is granted only once a returned
   * promise settles, so nothing reaches the helper before the person can see
   * how to stop it; a rejection refuses control.
   */
  readonly onControl?: (control: ComputerControl | null) => unknown
  /** How long an approval may wait for the person; tests shorten it. */
  readonly approvalMs?: number
}
const defaultSettings = (): ComputerSettings => ({ enabled: false, alwaysAllow: [], alwaysDeny: [] })
const stopped = () => new Error('Stopped by the person.')
const COMPUTER_DENIED = 'Computer use for this app was denied for this conversation.'
/** Before an app's id in a conversation's answers: a no said to a call one plugin made to another. No bundle id starts so. */
const PLUGIN_CALLS_DENIED = 'plugin calls\n'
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
  #owner: ComputerOwner | null = null
  #turns = new Map<string,AbortController>()
  #calls = new Map<AbortSignal,string>()
  #grants = new Map<string, Map<string, Promise<boolean>>>()
  /** What was allowed for one call a plugin made to another: never the conversation's, and gone with the call. */
  #callGrants = new WeakMap<PluginCallNow, Map<string, Promise<boolean>>>()
  #stopped = new Set<string>()
  #disposed = false
  constructor(private readonly dependencies: ComputerEngineDependencies = {}) { this.#helper = dependencies.helper ?? new ComputerHelper() }
  #settings(): ComputerSettings { return this.dependencies.getSettings?.() ?? defaultSettings() }
  #enabled(): void {
    if (this.#disposed) throw new Error('Computer use has stopped.')
    if (!this.#settings().enabled) { this.stopAgents(); this.#grants.clear(); throw new Error('Computer use is off. Turn it on in Settings › Computer use.') }
  }
  #caller(checkBusy=true): {conversationId:string;signal:AbortSignal} {
    this.#enabled()
    const invocation=currentComputerInvocation()
    if(this.#stopped.has(invocation.conversationId))throw stopped()
    if(checkBusy && this.#owner && this.#owner.conversationId!==invocation.conversationId)throw new Error('The computer is busy with another conversation.')
    let turn=this.#turns.get(invocation.conversationId)
    if(!turn){turn=new AbortController();this.#turns.set(invocation.conversationId,turn)}
    if(invocation.inputSignal && !this.#calls.has(invocation.inputSignal)){
      this.#calls.set(invocation.inputSignal,invocation.conversationId)
      const expired=()=>this.#calls.delete(invocation.inputSignal!)
      invocation.inputSignal.addEventListener('abort',expired,{once:true})
    }
    const signals=[turn.signal,invocation.signal,invocation.inputSignal,currentComputerInputSignal()].filter((signal):signal is AbortSignal=>signal!==undefined)
    return {conversationId:invocation.conversationId,signal:AbortSignal.any(signals)}
  }
  async #claim(caller:{conversationId:string;signal:AbortSignal}): Promise<{signal:AbortSignal;acquired:ComputerOwner|null}> {
    if(caller.signal.aborted)throw stopped()
    this.#caller()
    let acquired:ComputerOwner|null=null
    if(!this.#owner){
      const invocation=currentComputerInvocation(),turn=this.#turns.get(caller.conversationId)!
      const cancel=()=>{if(this.#owner?.conversationId===caller.conversationId)this.#release()}
      turn.signal.addEventListener('abort',cancel,{once:true})
      invocation.signal?.addEventListener('abort',cancel,{once:true})
      const owner:ComputerOwner={conversationId:caller.conversationId,agentName:invocation.agentName,controller:new AbortController(),cleanup:()=>{turn.signal.removeEventListener('abort',cancel);invocation.signal?.removeEventListener('abort',cancel)},ready:Promise.resolve()}
      this.#owner=acquired=owner
      try{owner.ready=Promise.resolve(this.dependencies.onControl?.({conversationId:caller.conversationId,agentName:invocation.agentName}))}
      catch(error){owner.ready=Promise.reject(error)}
      owner.ready.catch(()=>{})
    }
    // Every call from the owning conversation waits for the same indicator,
    // including calls that arrive while the first one is still putting it up.
    const owner=this.#owner
    try{await owner.ready}
    catch(error){
      if(this.#owner===owner)this.#release()
      if(caller.signal.aborted)throw stopped()
      throw error
    }
    if(caller.signal.aborted||this.#owner!==owner)throw stopped()
    currentComputerInvocation()
    return {signal:AbortSignal.any([caller.signal,owner.controller.signal]),acquired}
  }
  async #perform<T>(authorization:ComputerAuthorization,run:()=>Promise<T>):Promise<T>{
    try{return await run()}
    catch(error){if(authorization.acquired && this.#owner===authorization.acquired && !authorization.signal.aborted)this.#release();throw error}
  }
  async #request(request: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
    if (signal?.aborted) throw stopped()
    if(signal)currentComputerInvocation()
    try {
      const result = await this.#helper.request(request, signal)
      if (signal?.aborted) throw stopped()
      if(signal)currentComputerInvocation()
      return result
    } catch (error) {
      if (signal?.aborted) throw stopped()
      if(signal)currentComputerInvocation()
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
    const caller = this.#caller(false)
    const value = await this.#request({ operation: 'apps' }, caller.signal)
    if (!Array.isArray(value.apps) || value.apps.length > 10000) throw new Error('The computer helper returned an invalid app list.')
    return value.apps.map(appFrom)
  }
  async #authorize(name: string, action?: ComputerAction | {kind:'open'}): Promise<ComputerAuthorization> {
    if (typeof name !== 'string' || !name.trim() || Buffer.byteLength(name,'utf8') > 512) throw new Error('An app name or bundle id must contain 1 to 512 UTF-8 bytes.')
    const owner = this.#caller(), behind = pluginCallNow()
    const app = appFrom((await this.#request({ operation: 'resolve', app: name }, owner.signal)).app)
    const id = app.bundleId.toLowerCase()
    const policy = loadPolicy().find(entry => entry.prefix ? id.startsWith(entry.bundleId.toLowerCase()) : id === entry.bundleId.toLowerCase())
    if (policy?.tier === 'deny') throw new Error(`Computer use is never allowed for this app: ${policy.reason}`)
    const settings = this.#settings()
    if (settings.alwaysDeny.some(value => value.toLowerCase() === id)) throw new Error('Computer use for this app is denied in Settings.')
    const tier: ComputerTier = policy?.tier ?? 'full'
    if (action && action.kind!=='open' && tier === 'view') throw new Error('This app is view only. Use the browser tools for web pages.')
    if (action && tier === 'click' && (action.kind === 'type' || action.kind === 'key' || action.kind==='drag' || action.kind === 'click' && (action.button!==undefined && action.button!=='left' || !!action.modifiers?.length))) throw new Error('This app is click only. Only plain left clicks and scrolling are allowed; typing, keys, modifiers, right clicks and dragging are refused.')
    const permissions = await this.permissions(owner.signal)
    if (!permissions.accessibility) throw new Error('Accessibility permission is missing. Enable it in System Settings › Privacy & Security › Accessibility.')
    if (!permissions.screenRecording) throw new Error('Screen Recording permission is missing. Enable it in System Settings › Privacy & Security › Screen Recording.')
    if(action?.kind==='click' && tier==='click'){
      const result=await this.#request({operation:'preflight',app:app.bundleId,action},owner.signal)
      if(!Array.isArray(result.roles) || result.roles.length===0 || result.roles.length>32 || result.roles.some(role=>typeof role!=='string'||role.length>128))throw new Error('Read this app again before clicking: the target could not be checked safely.')
      if(result.roles.some(role=>['axmenu','axmenubar','axmenuitem','axmenubaritem'].includes(String(role).toLowerCase())))throw new Error('This app is click only. Menu items and menu controls are not allowed.')
      if(result.roles.at(-1)!=='AXApplication')throw new Error('Read this app again before clicking: its complete target ancestry could not be checked safely.')
    }

    // Saved rules are read for every call. Only an answer to an approval card
    // belongs to the conversation. A call one plugin made to another is asked
    // about whatever was allowed before: no earlier answer was given for it.
    if (behind || !this.#settings().alwaysAllow.some(value => value.toLowerCase() === id)) {
      await this.#approveApp(owner, app, tier, id, behind)
    }
    if (owner.signal.aborted) throw stopped()
    currentComputerInvocation()
    // Settings can change while a person is considering an approval.
    this.#enabled()
    if (this.#settings().alwaysDeny.some(value => value.toLowerCase() === id)) throw new Error('Computer use for this app is denied in Settings.')
    if (owner.signal.aborted) throw stopped()
    return {app,...(await this.#claim(owner))}
  }
  async #approveApp(owner: { conversationId: string; signal: AbortSignal }, app: ComputerApp, tier: ComputerTier, id: string, behind: PluginCallNow | null): Promise<void> {
    if (!this.#grants.has(owner.conversationId)) this.#grants.set(owner.conversationId, new Map())
    const conversation = this.#grants.get(owner.conversationId)!
    let grants = conversation
    // A no holds for these calls too, whoever it was said to; a yes never does.
    const denied = PLUGIN_CALLS_DENIED + id
    if (behind) {
      grants = this.#callGrants.get(behind) ?? new Map()
      this.#callGrants.set(behind, grants)
      for (const earlier of [conversation.get(denied), conversation.get(id)]) {
        if (await earlier?.catch(() => true) === false) throw new Error(COMPUTER_DENIED)
      }
      if (owner.signal.aborted) throw stopped()
    }
    let decision = grants.get(id)
    if (decision === undefined) {
      // Store the pending decision before yielding: parallel tool calls must
      // ask once and share the person's answer, including a refusal.
      decision = Promise.resolve().then(async () => {
        if(owner.signal.aborted)throw stopped()
        currentComputerInvocation()
        const answer = await this.#ask({ conversationId: owner.conversationId, app, tier, signal: owner.signal })
        // Cancelling a question is not the person's choice to deny the app.
        if(owner.signal.aborted)throw stopped()
        currentComputerInvocation()
        if(answer==='unanswered')throw new Error('Computer use approval was unanswered or timed out. Try again to ask for access.')
        return answer===true || answer==='allowed'
      })
      grants.set(id, decision)
    }
    let granted: boolean
    try { granted = await decision }
    catch (error) {
      if (grants.get(id) === decision) grants.delete(id)
      throw error
    }
    if (owner.signal.aborted) throw stopped()
    if (!granted) {
      if (behind) conversation.set(denied, Promise.resolve(false))
      throw new Error(COMPUTER_DENIED)
    }
  }
  /**
   * The person's answer, or 'unanswered' once the approval bound passes. The
   * question is withdrawn then too, so a computer call's end-to-end deadline
   * never depends on how long the host would have kept its card open.
   */
  async #ask(request: ComputerApproval): Promise<ComputerApprovalDecision | boolean> {
    const approve = this.dependencies.approve
    if (!approve) return 'unanswered'
    const expired = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const unanswered = new Promise<'unanswered'>(resolve => { timer = setTimeout(() => { expired.abort(); resolve('unanswered') }, this.dependencies.approvalMs ?? COMPUTER_APPROVAL_MS); timer.unref?.() })
    try { return await Promise.race([approve({ ...request, signal: AbortSignal.any([request.signal, expired.signal]) }), unanswered]) }
    finally { clearTimeout(timer) }
  }
  async #frame(app: ComputerApp, signal: AbortSignal): Promise<ComputerFrame> {
    return frameFrom(await this.#request({ operation: 'screenshot', app: app.bundleId }, signal), app.bundleId)
  }
  async open(name: string): Promise<ComputerFrame> {
    const authorization=await this.#authorize(name,{kind:'open'}),{app,signal}=authorization
    return this.#perform(authorization,async()=>frameFrom(await this.#request({operation:'open',app:app.bundleId},signal),app.bundleId))
  }
  async screenshot(name?: string): Promise<ComputerFrame> {
    this.#enabled()
    if (!name) throw new Error('Specify an app for a screenshot. A main-display screenshot cannot enforce per-app access.')
    const authorization=await this.#authorize(name),{app,signal}=authorization
    return this.#perform(authorization,()=>this.#frame(app,signal))
  }
  async read(name: string, query?: string): Promise<{ outline: string }> {
    if (query !== undefined && (typeof query !== 'string' || Buffer.byteLength(query,'utf8') > 1024)) throw new Error('The accessibility query must be at most 1024 UTF-8 bytes.')
    const authorization=await this.#authorize(name),{app,signal}=authorization
    return this.#perform(authorization,async()=>{
      const result=await this.#request({operation:'read',app:app.bundleId,...(query?{query}:{})},signal)
      if(typeof result.outline!=='string'||Buffer.byteLength(result.outline,'utf8')>500_000)throw new Error('The computer helper returned an invalid accessibility outline.')
      return {outline:result.outline}
    })
  }
  async interact(name: string, action: ComputerAction): Promise<ComputerFrame> {
    validateComputerAction(action)
    const authorization=await this.#authorize(name,action),{app,signal}=authorization
    const {kind,...args}=action
    return this.#perform(authorization,async()=>frameFrom(await this.#request({...args,operation:kind,app:app.bundleId},signal),app.bundleId))
  }
  #release(): void {
    const owner = this.#owner
    if (!owner) return
    this.#owner = null; owner.cleanup(); owner.controller.abort()
    try { void Promise.resolve(this.dependencies.onControl?.(null)).catch(() => {}) } catch { /* Cleanup may run after the shell has closed. */ }
    try { owner.lost?.() } catch { /* The holder's own cleanup cannot keep control. */ }
  }
  /** Who holds the computer now: an agent's conversation, or a phone (`phone:<device>`). */
  holder(): ComputerControl | null {
    return this.#owner ? { conversationId: this.#owner.conversationId, agentName: this.#owner.agentName } : null
  }
  /**
   * Control for a holder outside agents' conversations: a phone using this computer, named `phone:<device>`. It takes
   * the same one-owner lease and the same indicator, so while it holds control agents' computer calls are busy, and Esc
   * at the desk ends it. Throws `ComputerBusyError` while anyone else holds it; the caller stops an agent first if the
   * person asked to take over. `lost` is told when control is taken from it (Esc, stop, disposal), never when it
   * releases control itself.
   */
  async claimExternal(control: ComputerControl, lost: () => void): Promise<void> {
    if (this.#disposed) throw new Error('Computer use has stopped.')
    if (this.#owner) {
      if (this.#owner.conversationId !== control.conversationId) throw new ComputerBusyError()
      await this.#owner.ready
      return
    }
    const owner: ComputerOwner = { ...control, controller: new AbortController(), cleanup: () => {}, ready: Promise.resolve(), lost }
    this.#owner = owner
    try { owner.ready = Promise.resolve(this.dependencies.onControl?.({ conversationId: control.conversationId, agentName: control.agentName })) }
    catch (error) { owner.ready = Promise.reject(error) }
    try { await owner.ready } catch (error) {
      if (this.#owner === owner) { owner.lost = undefined; this.#release() }
      throw error
    }
    if (this.#owner !== owner) throw new Error('Stopped by the person.')
  }
  /** The external holder gives control back; it is not told, since it asked. */
  releaseExternal(conversationId: string): void {
    if (this.#owner?.conversationId !== conversationId || !this.#owner.lost) return
    this.#owner.lost = undefined
    this.#release()
  }
  startTurn(conversationId:string):void {
    this.#stopped.delete(conversationId)
    if(!this.#turns.has(conversationId)||this.#turns.get(conversationId)!.signal.aborted)this.#turns.set(conversationId,new AbortController())
  }
  release(conversationId: string): void {
    if (this.#owner?.conversationId === conversationId) this.#release()
    this.#turns.get(conversationId)?.abort();this.#turns.delete(conversationId)
    this.#stopped.delete(conversationId)
  }
  close(conversationId: string): void { this.release(conversationId); this.#grants.delete(conversationId) }
  stopOwner(conversationId: string): boolean {
    if (this.#owner?.conversationId !== conversationId) return false
    this.stop(conversationId)
    return true
  }
  stop(conversationId?: string): void {
    const targets=conversationId===undefined ? [...new Set([...this.#calls.values(),...(this.#owner?[this.#owner.conversationId]:[])])] : [conversationId]
    // A phone's hold has no turn to stop and nothing to refuse later; it only loses control.
    for(const target of targets)if(this.#turns.has(target)||this.#owner?.conversationId===target && !this.#owner.lost){this.#stopped.add(target);this.#turns.get(target)?.abort()}
    if(this.#owner && (conversationId===undefined || this.#owner.conversationId===conversationId))this.#release()
  }
  /**
   * Stops agents' computer use only: what changing computer-use settings, or turning it off, withdraws. A phone's hold
   * answers to its own switch in Settings › Mobile, and to Esc.
   */
  stopAgents(): void {
    const targets=[...new Set([...this.#calls.values(),...(this.#owner && !this.#owner.lost?[this.#owner.conversationId]:[])])]
    for(const target of targets)this.stop(target)
  }
  dispose(): void { this.#disposed = true; this.#release(); this.#grants.clear();for(const turn of this.#turns.values())turn.abort();this.#turns.clear();this.#helper.dispose?.() }
}
export function validateComputerAction(action: ComputerAction): void {
  const invalid=()=>new Error('The computer action is invalid or exceeds its bounds.')
  if(!action || typeof action!=='object' || Array.isArray(action))throw invalid()
  const keys:Record<string,readonly string[]>={click:['kind','ref','x','y','button','count','modifiers'],type:['kind','text','ref'],key:['kind','key','modifiers','count'],scroll:['kind','deltaX','deltaY','x','y'],drag:['kind','from','to']}
  const allowed=keys[action.kind]
  if(!allowed || Object.keys(action).some(key=>!allowed.includes(key)))throw invalid()

  if(action.kind==='type' && (typeof action.text!=='string'||Buffer.byteLength(action.text,'utf8')<1||Buffer.byteLength(action.text,'utf8')>16384))throw new Error('Text must contain 1 to 16384 UTF-8 bytes.')
  const coordinate = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n < 100000
  const point = (p: unknown) => !!p && typeof p === 'object' && coordinate((p as { x: unknown }).x) && coordinate((p as { y: unknown }).y)
  const ref = (s: unknown) => typeof s === 'string' && s.length<64 && /^ref_[0-9]+$/.test(s)
  const modifiers = (v: unknown) => v === undefined || Array.isArray(v) && v.length <= 4 && v.every(m => ['command','shift','option','control'].includes(m))
  const count = (n: unknown, max: number) => n === undefined || Number.isInteger(n) && Number(n) >= 1 && Number(n) <= max
  let valid = false
  switch (action.kind) {
    case 'click': valid = (ref(action.ref) && action.x === undefined && action.y === undefined || action.ref === undefined && coordinate(action.x) && coordinate(action.y)) && modifiers(action.modifiers) && count(action.count, 2) && (action.button === undefined || ['left','right'].includes(action.button)); break
    case 'type': valid = typeof action.text === 'string' && Buffer.byteLength(action.text,'utf8') >= 1 && Buffer.byteLength(action.text,'utf8') <= 16384 && (action.ref === undefined || ref(action.ref)); break
    case 'key': valid = typeof action.key === 'string' && Buffer.byteLength(action.key,'utf8') > 0 && Buffer.byteLength(action.key,'utf8') <= 32 && modifiers(action.modifiers) && count(action.count, 100); break
    case 'scroll': valid = [action.deltaX,action.deltaY].every(n => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= 10000) && (action.x === undefined && action.y === undefined || coordinate(action.x) && coordinate(action.y)); break
    case 'drag': valid = point(action.from) && point(action.to); break
  }
  if (!valid) throw new Error('The computer action is invalid or exceeds its bounds.')
}
