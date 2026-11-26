import { computerHelperTimeoutMs } from './computer-helper.js'

/**
 * The longest an app's first approval waits for the person. The engine stops
 * asking at this point whatever the host's own card would wait, so a computer
 * call has a bound that does not depend on who answers it.
 */
export const COMPUTER_APPROVAL_MS = 60_000
const IPC_MARGIN_MS = 5_000
/** Resolving the app, checking permissions and, for a click-only app, the click's target. */
const CHECKS_MS = 3 * computerHelperTimeoutMs('resolve')

/**
 * One computer call end to end: the checks, the approval and the operation
 * itself, which returns its own screenshot. A plugin process waits this long
 * for the parent, and the parent holds the call's invocation deadline for it.
 */
export function computerCallTimeoutMs(call: { readonly method: string; readonly args: readonly unknown[] }): number {
  // A malformed call is refused once it is read; until then it gets the longest bound.
  const args: readonly unknown[] = Array.isArray(call?.args) ? call.args : []
  const action = call?.method === 'interact' ? (args[1] as { readonly kind?: unknown } | undefined)?.kind : call?.method
  return CHECKS_MS + COMPUTER_APPROVAL_MS + computerHelperTimeoutMs(typeof action === 'string' ? action : 'screenshot') + IPC_MARGIN_MS
}

/** Let the parent report expiry and stop the work before the child's own request expires. */
export const computerReplyTimeoutMs = (call: Parameters<typeof computerCallTimeoutMs>[0]): number => computerCallTimeoutMs(call) + IPC_MARGIN_MS
