import { useRef } from 'react'

/** Whether two objects say the same: the same names, and the same values under them. */
export const alike = (one: object, other: object): boolean => {
  const entries = Object.entries(one)
  return entries.length === Object.keys(other).length && entries.every(([key, value]) => Object.is(value, (other as Record<string, unknown>)[key]))
}

/**
 * The value it was given before, for as long as the new one says the same.
 *
 * For what a provider hands down. An object written where it is drawn is new
 * each time, and React then looks through everything below for readers: with a
 * long chat in the pane that was most of what a word of an answer cost.
 */
export const useKept = <T>(value: T, same: (one: T, other: T) => boolean): T => {
  const kept = useRef(value)
  if (!same(kept.current, value)) kept.current = value
  return kept.current
}
