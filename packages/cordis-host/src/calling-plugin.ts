import { AsyncLocalStorage } from 'node:async_hooks'

/** The plugin a tool call is made for, as the host knows it. */
export interface PluginCaller {
  readonly id: string
  readonly name: string
}

const calling = new AsyncLocalStorage<{ readonly caller: PluginCaller; live: boolean } | undefined>()

/**
 * Runs one call as made by the plugin `caller`, or by none. Every door an
 * agent's call comes through runs it with none, so a call never takes on the
 * plugin of the call that happened to start its agent, and the mark ends with
 * the call: work left running after it is nobody's.
 */
export const withCallingPlugin = async <T>(caller: PluginCaller | null | undefined, run: () => T | Promise<T>): Promise<T> => {
  if (!caller) return calling.run(undefined, run)
  const held = { caller, live: true }
  try {
    return await calling.run(held, run)
  } finally {
    held.live = false
  }
}

/** The plugin the call now running is made for, or null. */
export const callingPlugin = (): PluginCaller | null => {
  const held = calling.getStore()
  return held?.live ? held.caller : null
}
