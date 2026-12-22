const isPlain = (value: object): boolean => {
  const prototype: unknown = Object.getPrototypeOf(value)
  return prototype === null || prototype === Object.prototype
}

/**
 * A copy of a tool call's arguments that shares nothing with the original, so
 * a hook or a caller that keeps its own cannot change what a card shows or
 * what runs.
 *
 * Arguments are JSON, and an agent can nest it deeper than a recursive copy
 * has stack for (`structuredClone` throws a RangeError), so arrays and plain
 * objects are walked with a list of what is left. Anything else is left to
 * `structuredClone`.
 */
export const copyToolArguments = <T>(value: T): T => {
  const copies = new Map<object, object>()
  const left: object[] = []
  const copy = (one: unknown): unknown => {
    if (typeof one !== 'object' || one === null) return typeof one === 'function' || typeof one === 'symbol' ? structuredClone(one) : one
    const known = copies.get(one)
    if (known) return known
    if (!Array.isArray(one) && !isPlain(one)) return structuredClone(one)
    const made: object = Array.isArray(one) ? new Array(one.length) : {}
    copies.set(one, made)
    left.push(one)
    return made
  }
  const result = copy(value) as T
  for (let source = left.pop(); source; source = left.pop()) {
    const made = copies.get(source)!
    for (const key of Object.keys(source)) {
      // `__proto__` is an ordinary key in JSON; defining it keeps it one.
      Object.defineProperty(made, key, { value: copy((source as Record<string, unknown>)[key]), configurable: true, enumerable: true, writable: true })
    }
  }
  return result
}
