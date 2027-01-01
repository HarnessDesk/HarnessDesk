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
  /** Those commits, oldest first, when the card knows them: they can be merged by now, and so listed nowhere else. */
  readonly commits?: readonly string[]
  /** A part of this conversation's work asked for whole, whichever files are in it: no paths come with it. */
  readonly part?: WorkPart
  readonly sequence: number
}

export type WorkPart = 'commits' | 'uncommitted'

let current: ChangesReveal | null = null
/** The last press a Changes view acted on: a view mounted later must not land there again. */
let taken = 0
const listeners = new Set<() => void>()
const notify = (): void => { for (const listener of listeners) listener() }

export const requestChangesReveal = (key: SessionKey, paths: readonly string[], committed = false, commits?: readonly string[]): void => {
  current = { key, paths, committed, ...(commits?.length ? { commits } : {}), sequence: (current?.sequence ?? 0) + 1 }
  notify()
}

/** The merge card's presses: they name whose work they mean, so neither a member nor a view chosen before decides what is shown. */
export const requestWorkReveal = (key: SessionKey, part: WorkPart): void => {
  current = { key, paths: [], committed: part === 'commits', part, sequence: (current?.sequence ?? 0) + 1 }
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

/**
 * One task's own change, asked for from the Board: the commits the desk
 * recorded for that card, whatever its member has committed since. Held like a
 * Review, for the tool it opens.
 */
export interface TaskChange {
  readonly room: string
  readonly task: number
  readonly title: string
  /** Where the commits can be read, in order: a checkout that is gone leaves them in the project's repository. */
  readonly folders: readonly string[]
  readonly branch: string | null
  readonly from: string
  readonly to: string
  /** The commits the card's figures count. Without them there is only the range, which can hold others as well. */
  readonly commits?: readonly string[]
  readonly counted: { readonly files: number; readonly added: number; readonly removed: number }
}

let taskAsk: { readonly change: TaskChange; readonly sequence: number } | null = null
let taskTaken = 0
const taskListeners = new Set<() => void>()
const notifyTask = (): void => { for (const listener of taskListeners) listener() }

export const requestTaskChange = (change: TaskChange): void => {
  taskAsk = { change, sequence: (taskAsk?.sequence ?? 0) + 1 }
  notifyTask()
}

/** Called by the view that showed it, once. */
export const takeTaskChange = (change: TaskChange): void => {
  if (taskAsk?.change !== change || taskAsk.sequence <= taskTaken) return
  taskTaken = taskAsk.sequence
  notifyTask()
}

const subscribeTask = (listener: () => void): (() => void) => {
  taskListeners.add(listener)
  return () => { taskListeners.delete(listener) }
}

/** The task's change last asked for in this Team and not yet shown, or null. */
export const useTaskChange = (room: string | null): TaskChange | null =>
  useSyncExternalStore(subscribeTask, () => (taskAsk && taskAsk.change.room === room && taskAsk.sequence > taskTaken ? taskAsk.change : null), () => null)
