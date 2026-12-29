import type { BrowserDeviceChange, HostMethodName, HostParams, HostResult, PhoneDeviceKind, PhoneLinkState, PhonePairing, PhoneStartsView, PhoneTier, ScreenState, WireNotification } from '@harnessdesk/protocol'

interface PhoneTransport {
  request<M extends HostMethodName>(method: M, params: HostParams<M>): Promise<HostResult<M>>
}
/** The host's name for a save refused because these settings were changed since this window read them. */
const PHONE_STARTS_STALE = 'phoneStartsStale'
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
  let starts: PhoneStartsView | null = null
  let codeWanted = false
  const listeners = new Set<() => void>()
  const notify = () => { for (const listener of listeners) listener() }
  const set = (next: PhoneLinkState) => { state = next; notify() }
  const setScreen = (next: ScreenState | null) => { screen = next; notify() }
  const setStarts = (next: PhoneStartsView | null) => { starts = next; notify() }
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
    /** Whether a paired phone may start a saved Flow here, and today's count. Null until read. */
    get starts(): PhoneStartsView | null { return starts },
    get generation(): number { return generation },
    /** A code was asked for outside Settings › Mobile, which makes and shows it as it comes into view. */
    get codeWanted(): boolean { return codeWanted },
    wantCode(wanted: boolean): void { if (wanted !== codeWanted) { codeWanted = wanted; notify() } },
    reset(): void { ++generation; screen = null; starts = null; codeWanted = false; set(off) },
    subscribe(listener: () => void): () => void { listeners.add(listener); return () => { listeners.delete(listener) } },
    changed(notification: WireNotification): void {
      if (notification.method === 'phone/changed') set(notification.params)
      else if (notification.method === 'screen/changed') setScreen(notification.params)
    },
    refresh,
    /** A new code, for a phone unless `kind` says a browser. It retires any other live code, of either kind. */
    pairing(kind?: PhoneDeviceKind): Promise<PhonePairing> { return current(transport.request('phone/pairing', kind && kind !== 'phone' ? { kind } : {})) },
    async allow(id: string, tiers?: readonly PhoneTier[]) { set(await current(transport.request('phone/allow', tiers ? { id, tiers } : { id }))) },
    async deny(id: string) { set(await current(transport.request('phone/deny', { id }))) },
    async revoke(device: string) { set(await current(transport.request('phone/revoke', { device }))) },
    /** What a phone may do, `screen` (Use apps) among it. */
    async setTiers(device: string, tiers: readonly PhoneTier[]) { set(await current(transport.request('phone/device/update', { device, tiers }))) },
    /** One switch of a browser's, or its older words agreed to again: only that, whatever this window last read. */
    async changeBrowser(device: string, change: BrowserDeviceChange) { set(await current(transport.request('phone/device/update', { device, ...change }))) },
    async refreshScreen() { setScreen(await current(transport.request('screen/state', {}))) },
    async setScreenEnabled(enabled: boolean) { setScreen(await current(transport.request('screen/settings/update', { enabled }))) },
    async refreshStarts() { setStarts(await current(transport.request('phone/starts/get', {}))) },
    /**
     * The switch, saved against the revision this window read. When another window has changed these settings the
     * save is refused (`phoneStartsStale`), and it would be refused every time with the same old revision: so they
     * are read again, the page shows what is saved, and the next press is sent against that. On is left for the
     * person to press again, now that they see what the other window chose. Off is not: while it is unsaved a phone
     * can still start work, so it is sent once more against what was just read.
     *
     * Only that refusal is answered this way, and only while Mobile is still the one the press was made in. Any other
     * failure is shown as it is. Mobile turned off and on meanwhile is another Mobile: a press made before is not
     * sent to it.
     */
    async setMayStart(mayStart: boolean) {
      const pressed = generation
      const held = starts ?? await current(transport.request('phone/starts/get', {}))
      try {
        setStarts(await current(transport.request('phone/starts/set', { revision: held.revision, mayStart })))
      } catch (refused) {
        if (pressed !== generation || (refused as { readonly code?: unknown } | null)?.code !== PHONE_STARTS_STALE) throw refused
        let fresh: PhoneStartsView
        try { fresh = await current(transport.request('phone/starts/get', {})) } catch { throw refused }
        setStarts(fresh)
        if (mayStart) throw refused
        if (fresh.mayStart) setStarts(await current(transport.request('phone/starts/set', { revision: fresh.revision, mayStart: false })))
      }
    },
    /** Stop at the desk: the phone's session ends and its window goes back. */
    async stopScreen() { await current(transport.request('screen/stop', {})); setScreen(await current(transport.request('screen/state', {}))) },
  }
}
