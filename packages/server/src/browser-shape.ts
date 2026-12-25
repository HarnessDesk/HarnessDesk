/**
 * Cuts an answer to a declared type by naming every field of it. A cut answers `undefined` for what it cannot read, and
 * a shape whose required field cannot be read is itself unreadable: nothing is ever passed on as it came. The fields
 * are keyed by the type, so a field added to it is asked for here by the compiler, and a field that is only on what is
 * being cut is left out without being named.
 */
export type Cut<T> = (value: unknown) => T | undefined
export interface Maybe<T> { readonly maybe: Cut<T> }

/** A field that may be missing: left out when it is, and when it cannot be read. */
export const maybe = <T>(cut: Cut<T>): Maybe<T> => ({ maybe: cut })

type Fields<T> = { readonly [K in keyof T]-?: object extends Pick<T, K> ? Maybe<Exclude<T[K], undefined>> : Cut<T[K]> }

export const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null

export const str: Cut<string> = value => typeof value === 'string' ? value : undefined
export const num: Cut<number> = value => typeof value === 'number' && Number.isFinite(value) ? value : undefined
export const bool: Cut<boolean> = value => typeof value === 'boolean' ? value : undefined
export const yes: Cut<true> = value => value === true ? true : undefined
export const word = <const T extends string>(...known: readonly T[]): Cut<T> => value => known.find(one => one === value)
export const orNull = <T>(cut: Cut<T>): Cut<T | null> => value => value === null ? null : cut(value)
/** The rows that can be read, in their order. */
export const list = <T>(cut: Cut<T>): Cut<T[]> => value =>
  Array.isArray(value) ? value.flatMap(one => { const made = cut(one); return made === undefined ? [] : [made] }) : undefined
/** A list that is whole or not at all: where a missing entry would change what the others say. */
export const every = <T>(cut: Cut<T>): Cut<T[]> => value => {
  const made = list(cut)(value)
  return made && made.length === (value as unknown[]).length ? made : undefined
}

export const shape = <T extends object>(fields: Fields<T>): Cut<T> => value => {
  const from = record(value)
  if (!from) return undefined
  const made: Record<string, unknown> = {}
  for (const [key, field] of Object.entries(fields) as [string, Cut<unknown> | Maybe<unknown>][]) {
    const held = Object.hasOwn(from, key) ? from[key] : undefined
    const read = typeof field === 'function' ? field(held) : held === undefined ? undefined : field.maybe(held)
    if (read !== undefined) made[key] = read
    else if (typeof field === 'function') return undefined
  }
  return made as T
}

/** One of several shapes, told apart by the word in `key`. */
export const oneOf = <T extends object>(key: string, cuts: Readonly<Record<string, Cut<T>>>): Cut<T> => value => {
  const kind = record(value)?.[key]
  return typeof kind === 'string' && Object.hasOwn(cuts, kind) ? cuts[kind]!(value) : undefined
}
