import type { CarryOnAccount } from '../../src/carry-on/incidents.js'

/** Who an agent says is signed in: null for one with no account to tell, empty for one that could not say. */
export type Who = CarryOnAccount | null
const jane: Who = { id: 'one', shown: 'jane' }

/**
 * After a limit: the account a message is meant for, the one signed in right before it leaves, and whether it may leave
 * without a question. Every path that sends one runs against the whole table.
 */
export const WHO: readonly { readonly name: string; readonly meant: Who; readonly now: Who; readonly goes: boolean }[] = [
  { name: 'the same', meant: jane, now: jane, goes: true },
  { name: 'the same, by name alone', meant: { shown: 'jane' }, now: { shown: 'jane' }, goes: true },
  { name: 'none to tell, then and now', meant: null, now: null, goes: true },
  { name: 'another', meant: { shown: 'jane' }, now: { shown: 'other' }, goes: false },
  { name: 'another under the same name', meant: jane, now: { id: 'two', shown: 'jane' }, goes: false },
  { name: 'nobody signed in', meant: jane, now: { shown: 'nobody' }, goes: false },
  { name: 'not known now', meant: jane, now: {}, goes: false },
  { name: 'its identity not known now', meant: jane, now: { shown: 'jane' }, goes: false },
  { name: 'not known then', meant: {}, now: jane, goes: false },
  { name: 'its identity not known then', meant: { shown: 'jane' }, now: jane, goes: false },
  { name: 'not known at all', meant: {}, now: {}, goes: false },
  { name: 'none to tell then', meant: null, now: jane, goes: false },
  { name: 'none to tell now', meant: jane, now: null, goes: false },
]
export const told = (who: Who): boolean => !!(who?.id || who?.shown)
