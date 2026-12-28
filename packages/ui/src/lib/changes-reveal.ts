import { useSyncExternalStore } from 'react'

import type { SessionKey } from '@harnessdesk/protocol'

/**
 * A turn's Review, handed to the Changes tool: which conversation, and the
 * files that turn edited (relative to the repository's top, as git names
 * them), so Changes can open the first one wherever it now is — this turn's
 * patch, the commits on the branch, or the uncommitted tree.
 *
 * Held here rather than sent as an event because Review usually opens the
 * tool too, and a tool that mounts after the event was sent would never hear
 * it. `sequence` tells one press from the next, so pressing Review again on
 * the same card lands again.
 */
export interface ChangesReveal {
  readonly key: SessionKey
  readonly paths: readonly string[]
  /** The files are those of the turn's commits, so Changes opens all of them where it lists what is committed. */
  readonly committed: boolean
  readonly sequence: number
}

let current: ChangesReveal | null = null
/** The last press a Changes view acted on: a view mounted later must not land there again. */
let taken = 0
const listeners = new Set<() => void>()
const notify = (): void => { for (const listener of listeners) listener() }

export const requestChangesReveal = (key: SessionKey, paths: readonly string[], committed = false): void => {
  current = { key, paths, committed, sequence: (current?.sequence ?? 0) + 1 }
  notify()
}

/** Called by the view that acted on a press, once. */
export const takeChangesReveal = (reveal: ChangesReveal): void => {
  if (reveal.sequence <= taken) return
  taken = reveal.sequence
  notify()
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** The latest Review for this conversation not yet acted on, or null. */
export const useChangesReveal = (key: SessionKey | null | undefined, seats?: ReadonlySet<SessionKey>): ChangesReveal | null =>
  useSyncExternalStore(subscribe, () => (current && current.sequence > taken && (current.key === key || seats?.has(current.key)) ? current : null), () => null)

/**
 * ⇧⌘D, asking the Changes tool it opens for the keyboard (#2398): focus goes
 * to the file list rather than staying in the message box, and Escape from the
 * list gives it back to `returnTo`. Held, like a Review, because the tool
 * usually mounts after the key was pressed.
 */
export interface ChangesFocus {
  readonly key: SessionKey
  readonly returnTo: HTMLElement | null
  readonly sequence: number
}

let focusAsk: ChangesFocus | null = null
let focusTaken = 0
const focusListeners = new Set<() => void>()
const notifyFocus = (): void => { for (const listener of focusListeners) listener() }

export const requestChangesFocus = (key: SessionKey, returnTo: HTMLElement | null): void => {
  focusAsk = { key, returnTo, sequence: (focusAsk?.sequence ?? 0) + 1 }
  notifyFocus()
}

/** Called by the view that moved the focus, once. */
export const takeChangesFocus = (ask: ChangesFocus): void => {
  if (ask.sequence <= focusTaken) return
  focusTaken = ask.sequence
  notifyFocus()
}

const subscribeFocus = (listener: () => void): (() => void) => {
  focusListeners.add(listener)
  return () => { focusListeners.delete(listener) }
}

/** The latest ⇧⌘D for this conversation not yet acted on, or null. */
export const useChangesFocus = (key: SessionKey | null | undefined): ChangesFocus | null =>
  useSyncExternalStore(subscribeFocus, () => (key && focusAsk?.key === key && focusAsk.sequence > focusTaken ? focusAsk : null), () => null)

/** Where Escape from the list sends the keyboard: what held it when ⇧⌘D was pressed, while it is still there. */
export const changesFocusReturn = (key: SessionKey | null | undefined): HTMLElement | null => {
  const target = key && focusAsk?.key === key ? focusAsk.returnTo : null
  return target?.isConnected && !target.closest('[inert]') ? target : null
}
