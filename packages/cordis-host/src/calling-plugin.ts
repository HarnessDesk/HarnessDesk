import { AsyncLocalStorage } from 'node:async_hooks'

/** The plugin a tool call is made for, as the host knows it. */
export interface PluginCaller {
  readonly id: string
  readonly name: string
}

/**
 * One call a plugin makes to another one's tool, while the host runs it. It is
 * one object for one call, so what a person allows for it is kept by it and is
 * gone with it.
 */
export interface PluginCallNow {
  readonly caller: PluginCaller
  readonly called: PluginCaller
  /** Aborted once this call is over, or the call it was made in: nothing is asked or allowed for it after that. */
  readonly over: AbortSignal
}

interface Held {
  readonly caller: PluginCaller
  readonly now?: PluginCallNow
  live: boolean
}

const calling = new AsyncLocalStorage<Held | undefined>()
const heldOf = new WeakMap<PluginCallNow, Held>()

/**
 * Runs one call as made by the plugin `caller`, or by none. Every door an
 * agent's call comes through runs it with none, so a call never takes on the
 * plugin of the call that happened to start its agent, and the mark ends with
 * the call: work left running after it is nobody's.
 *
 * `to` is the plugin whose tool runs, and the life of the call it is made in:
 * with it, every question the host puts to a person names both plugins
 * (`pluginCallNow`).
 */
export const withCallingPlugin = async <T>(
  caller: PluginCaller | null | undefined,
  run: () => T | Promise<T>,
  to?: { readonly called: PluginCaller; readonly signal?: AbortSignal },
): Promise<T> => {
  if (!caller) return calling.run(undefined, run)
  const ended = new AbortController()
  const now: PluginCallNow | undefined = to && Object.freeze({
    caller, called: to.called, over: to.signal ? AbortSignal.any([ended.signal, to.signal]) : ended.signal,
  })
  const held: Held = { caller, ...(now ? { now } : {}), live: true }
  if (now) heldOf.set(now, held)
  try {
    return await calling.run(held, run)
  } finally {
    held.live = false
    ended.abort()
  }
}

/** The plugin the call now running is made for, or null. */
export const callingPlugin = (): PluginCaller | null => {
  const held = calling.getStore()
  return held?.live ? held.caller : null
}

/** The call one plugin made to another that is running now, or null for anything else. */
export const pluginCallNow = (): PluginCallNow | null => {
  const held = calling.getStore()
  return held?.live ? held.now ?? null : null
}

/**
 * Does something for a call that is already running, from outside it: a
 * request its plugin's process sent carries nothing of the call it belongs to.
 * With none it runs as nobody's, and for a call that is over it does not run.
 */
export const resumePluginCall = <T>(now: PluginCallNow | null | undefined, run: () => T): T => {
  if (!now) return calling.run(undefined, run)
  const held = heldOf.get(now)
  if (!held?.live || now.over.aborted) throw new Error('This ran for another plugin, whose call is over.')
  return calling.run(held, run)
}
