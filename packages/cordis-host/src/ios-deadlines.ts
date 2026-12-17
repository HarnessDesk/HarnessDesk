import { IOS_COMMAND_TIMEOUTS, IOS_ENGINE_BOUNDS_MS } from './ios-timeouts.js'
import { iosInteractionTimeoutMs } from './ios-validation.js'

const IPC_MARGIN_MS = 5_000

/** A complete engine operation plus delivery margin; only validated input can add variable work. */
export function iosCallTimeoutMs(call: { readonly method: string; readonly args: readonly unknown[] }): number {
  if (!call || !Array.isArray(call.args)) throw new Error('Malformed simulator capability request.')
  if (!Object.hasOwn(IOS_ENGINE_BOUNDS_MS, call.method)) throw new Error('Unknown simulator capability operation.')
  const bound = call.method === 'interact' ? iosInteractionTimeoutMs(call.args[0]) : IOS_ENGINE_BOUNDS_MS[call.method as keyof typeof IOS_ENGINE_BOUNDS_MS]
  if (call.method === 'devices' || call.method === 'diagnose') return bound + IPC_MARGIN_MS
  // A first call checks inventory even for a named target. An implicit target
  // can also require creation, boot and a readiness wait before the action.
  const { device, create, boot, bootStatus } = IOS_COMMAND_TIMEOUTS
  const target = ['frame', 'getAppearance', 'booted', 'screenshot', 'boot'].includes(call.method) ? 0 : call.method === 'tap' ? 2 : 1
  const setup = call.args[target] === undefined ? device + create + boot + bootStatus : 0
  return bound + device + setup + IPC_MARGIN_MS
}

/** Let the parent report expiry and abort its engine before the child's own request expires. */
export const iosReplyTimeoutMs = (call: Parameters<typeof iosCallTimeoutMs>[0]): number => iosCallTimeoutMs(call) + IPC_MARGIN_MS
