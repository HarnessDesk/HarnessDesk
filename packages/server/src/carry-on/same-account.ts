import { createHash } from 'node:crypto'
import type { CarryOnAccount } from './incidents.js'

/** Asked of the host: who is signed in to an agent. Null for one that has no account to tell; empty for one that could not say. */
export type AskWho = () => Promise<CarryOnAccount | null>

/** Not known: not read yet, or not readable just then. It is nobody's, so it is never the same as anybody. */
export const UNTOLD: CarryOnAccount = {}
export const isTold = (account: CarryOnAccount | undefined): boolean => !!(account?.id || account?.shown)

/** Who `ask` says is signed in, as digests that mean nothing outside `incident`. Undefined when the agent has none to tell. */
export const accountNow = async (incident: string, ask: AskWho): Promise<CarryOnAccount | undefined> => {
  const said = await ask().catch(() => UNTOLD)
  if (!said) return undefined
  const digest = (name: string) => createHash('sha256').update(`${incident}\0${name}`).digest('hex').slice(0, 32)
  return { ...(said.id ? { id: digest(said.id) } : {}), ...(said.shown ? { shown: digest(said.shown) } : {}) }
}

/**
 * Whether a message may leave without a question after a limit. Every path that sends one asks this, and asks it last.
 *
 * Yes for the account it is meant for, and for an agent that has no account to tell, then and now. An account goes by its
 * identity where either reading has one, since two can look alike. Not known, then or now, is a no. So is a record with no
 * account at all, which is what an older version left, unless the agent has none to tell.
 */
export const mayLeave = async (meant: CarryOnAccount | undefined, incident: string, ask: AskWho): Promise<boolean> => {
  const now = await accountNow(incident, ask)
  if (!meant || !now) return !meant && !now
  return meant.id || now.id ? meant.id === now.id : !!meant.shown && meant.shown === now.shown
}
