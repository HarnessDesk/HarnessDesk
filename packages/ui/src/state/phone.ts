import type { HostMethodName, HostParams, HostResult, PhoneLinkState, PhonePairing, PhoneTier, ScreenState, WireNotification } from '@harnessdesk/protocol'

interface PhoneTransport {
  request<M extends HostMethodName>(method: M, params: HostParams<M>): Promise<HostResult<M>>
}
const off: PhoneLinkState = { enabled: false, deskName: '', deskId: '', port: null, relay: 'off', devices: [], pending: [], usedCodes: [], replacedCodes: [], refusals: [], refusalsMore: 0 }

/**
 * The desk's phone link, as the window sees it: who is paired, who is asking,
 * and the code for the next phone; and whether a phone may use this computer's
 * apps, with the session one is running. State and actions only; the host owns
 * the keys and the decision, and a refusal reaches the caller as the host's error.
 */
export const createPhoneState = (transport: PhoneTransport) => {
  let generation = 0
  let state: PhoneLinkState = off
  let screen: ScreenState | null = null
  const listeners = new Set<() => void>()
  const notify = () => { for (const listener of listeners) listener() }
  const set = (next: PhoneLinkState) => { state = next; notify() }
  const setScreen = (next: ScreenState | null) => { screen = next; notify() }
  const current = async <T,>(action: Promise<T>): Promise<T> => {
    const started = generation
    try { return await action }
    finally { if (started !== generation) throw new Error('Mobile settings changed. Try again.') }
  }
  const refresh = async () => { const next = await current(transport.request('phone/state', {})); set(next); return next }
  return {
    get state(): PhoneLinkState { return state },
    /** Null until read: Settings › Mobile reads it when the page opens. */
    get screen(): ScreenState | null { return screen },
    get generation(): number { return generation },
    reset(): void { ++generation; screen = null; set(off) },
    subscribe(listener: () => void): () => void { listeners.add(listener); return () => { listeners.delete(listener) } },
    changed(notification: WireNotification): void {
      if (notification.method === 'phone/changed') set(notification.params)
      else if (notification.method === 'screen/changed') setScreen(notification.params)
    },
    refresh,
    pairing(): Promise<PhonePairing> { return current(transport.request('phone/pairing', {})) },
    async allow(id: string, tiers?: readonly PhoneTier[]) { set(await current(transport.request('phone/allow', tiers ? { id, tiers } : { id }))) },
    async deny(id: string) { set(await current(transport.request('phone/deny', { id }))) },
    async revoke(device: string) { set(await current(transport.request('phone/revoke', { device }))) },
    /** What a phone may do, `screen` (Use apps) among it. */
    async setTiers(device: string, tiers: readonly PhoneTier[]) { set(await current(transport.request('phone/device/update', { device, tiers }))) },
    async refreshScreen() { setScreen(await current(transport.request('screen/state', {}))) },
    async setScreenEnabled(enabled: boolean) { setScreen(await current(transport.request('screen/settings/update', { enabled }))) },
    /** Stop at the desk: the phone's session ends and its window goes back. */
    async stopScreen() { await current(transport.request('screen/stop', {})); setScreen(await current(transport.request('screen/state', {}))) },
  }
}
