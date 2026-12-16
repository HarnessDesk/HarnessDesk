import { useSyncExternalStore } from 'react'

/**
 * Notes a person has written on lines of a conversation's diff, kept until
 * they are sent to that conversation's agent as one message or cleared.
 *
 * They belong to the conversation, not to the pane or page that drew the
 * diff, so the side panel and the Changes page add to and send the same list.
 */
export interface LineNote {
  readonly id: number
  /** The quoted lines as `quoteDiffLines` wrote them: path, line numbers, fenced diff. */
  readonly quoted: string
  readonly note: string
}

/** One note's words in a message: its number, the quoted lines, then what to do about them. */
export const composeLineNotes = (notes: readonly LineNote[]): string => {
  const entries = notes.map((one, index) => `${index + 1}. ${one.quoted.endsWith('\n') ? one.quoted : `${one.quoted}\n`}Note: ${one.note.trim()}\n`)
  return `Please address ${notes.length === 1 ? 'this note' : 'these notes'} on your changes.\n\n${entries.join('\n')}`
}

const none: readonly LineNote[] = []
const lists = new Map<string, readonly LineNote[]>()
const sending = new Set<string>()
const listeners = new Set<() => void>()
let next = 1

const publish = (): void => { for (const listener of listeners) listener() }

const set = (key: string, notes: readonly LineNote[]): void => {
  if (notes.length === 0) lists.delete(key)
  else lists.set(key, notes)
  publish()
}

export const lineNotes = {
  of: (key: string | null): readonly LineNote[] => (key ? lists.get(key) : undefined) ?? none,
  add: (key: string, quoted: string, note: string): void => {
    if (!note.trim()) return
    set(key, [...lineNotes.of(key), { id: next++, quoted, note }])
  },
  remove: (key: string, id: number): void => set(key, lineNotes.of(key).filter(one => one.id !== id)),
  clear: (key: string): void => set(key, none),
  beginSend: (key: string): boolean => {
    if (sending.has(key)) return false
    sending.add(key)
    publish()
    return true
  },
  finishSend: (key: string, sent: readonly LineNote[]): void => {
    sending.delete(key)
    const ids = new Set(sent.map(note => note.id))
    set(key, lineNotes.of(key).filter(note => !ids.has(note.id)))
  },
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export const useLineNotes = (key: string | null): readonly LineNote[] => useSyncExternalStore(
  subscribe,
  () => lineNotes.of(key),
)

export const useSendingLineNotes = (key: string | null): boolean => useSyncExternalStore(
  subscribe,
  () => key !== null && sending.has(key),
)
