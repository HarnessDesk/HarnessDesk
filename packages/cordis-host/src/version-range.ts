/**
 * Plugin versions, and the ranges a project accepts, read the way npm reads
 * them: `1.2.3`, `^1.2`, `~1.2.3`, `>=1.2.0 <2.0.0`, `1.x`, `*`, and sets of
 * those joined by `||`. A prerelease (`2.0.0-beta.1`) is accepted only by a
 * range that names a prerelease of the same version, as npm does, so `^1.0`
 * never takes a beta of 1.4.
 *
 * Written here rather than taken from a package: the host needs a handful of
 * forms and one answer, and a range it cannot read is a refusal with the
 * reason, never a guess.
 */

interface Version {
  readonly major: number
  readonly minor: number
  readonly patch: number
  readonly pre: readonly (string | number)[]
}

const VERSION = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/

/** A full version, `1.2.3` or `1.2.3-beta.1`, or null. */
export const parseVersion = (text: string): Version | null => {
  const match = VERSION.exec(text.trim())
  if (!match) return null
  const pre = match[4] ? match[4].split('.').map((part) => (/^\d+$/.test(part) ? Number(part) : part)) : []
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), pre }
}

const comparePre = (a: readonly (string | number)[], b: readonly (string | number)[]): number => {
  // A release is greater than any of its prereleases.
  if (a.length === 0 || b.length === 0) return a.length === b.length ? 0 : a.length === 0 ? 1 : -1
  for (let at = 0; at < Math.max(a.length, b.length); at++) {
    const x = a[at]
    const y = b[at]
    if (x === undefined) return -1
    if (y === undefined) return 1
    if (x === y) continue
    if (typeof x === 'number' && typeof y === 'number') return x < y ? -1 : 1
    if (typeof x === 'number') return -1
    if (typeof y === 'number') return 1
    return x < y ? -1 : 1
  }
  return 0
}

const compare = (a: Version, b: Version): number =>
  a.major - b.major || a.minor - b.minor || a.patch - b.patch || comparePre(a.pre, b.pre)

type Operator = '<' | '<=' | '>' | '>=' | '='

interface Comparator {
  readonly operator: Operator
  readonly version: Version
}

/**
 * A partial version as a range may write it: `1`, `1.2`, `1.x`, `1.2.*`, `*`;
 * missing parts are null. A full version may carry build metadata
 * (`1.2.3+build.1`), which, as in a version, has no say in the order.
 */
const PARTIAL = /^v?(?:(0|[1-9]\d*|[xX*])(?:\.(0|[1-9]\d*|[xX*])(?:\.(0|[1-9]\d*|[xX*])(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)?)?)$/

interface Partial {
  readonly major: number | null
  readonly minor: number | null
  readonly patch: number | null
  readonly pre: readonly (string | number)[]
}

const readPartial = (text: string): Partial | null => {
  const match = PARTIAL.exec(text)
  if (!match) return null
  const part = (value: string | undefined): number | null =>
    value === undefined || /^[xX*]$/.test(value) ? null : Number(value)
  const major = part(match[1])
  const minor = major === null ? null : part(match[2])
  const patch = minor === null ? null : part(match[3])
  const pre = patch !== null && match[4] ? match[4].split('.').map((p) => (/^\d+$/.test(p) ? Number(p) : p)) : []
  return { major, minor, patch, pre }
}

const at = (major: number, minor: number, patch: number, pre: readonly (string | number)[] = []): Version => ({ major, minor, patch, pre })

/** The comparators one written term stands for. */
const expand = (term: string): Comparator[] | null => {
  const operator = /^(\^|~|>=|<=|>|<|=)?(.*)$/.exec(term)!
  const op = operator[1] ?? ''
  const partial = readPartial(operator[2]!)
  if (!partial) return null
  const { major, minor, patch, pre } = partial
  if (op === '^') {
    if (major === null) return []
    const low = at(major, minor ?? 0, patch ?? 0, pre)
    const high = major > 0 || minor === null ? at(major + 1, 0, 0)
      : minor > 0 || patch === null ? at(0, minor + 1, 0)
        : at(0, 0, patch + 1)
    return [{ operator: '>=', version: low }, { operator: '<', version: high }]
  }
  if (op === '~') {
    if (major === null) return []
    const low = at(major, minor ?? 0, patch ?? 0, pre)
    const high = minor === null ? at(major + 1, 0, 0) : at(major, minor + 1, 0)
    return [{ operator: '>=', version: low }, { operator: '<', version: high }]
  }
  if (op === '' || op === '=') {
    if (major === null) return []
    if (minor === null) return [{ operator: '>=', version: at(major, 0, 0) }, { operator: '<', version: at(major + 1, 0, 0) }]
    if (patch === null) return [{ operator: '>=', version: at(major, minor, 0) }, { operator: '<', version: at(major, minor + 1, 0) }]
    return [{ operator: '=', version: at(major, minor, patch, pre) }]
  }
  // `>`, `>=`, `<`, `<=` with a partial version mean its first or next release.
  if (major === null) return op === '<' || op === '>' ? null : []
  if (patch !== null) return [{ operator: op as Operator, version: at(major, minor!, patch, pre) }]
  const next = minor === null ? at(major + 1, 0, 0) : at(major, minor + 1, 0)
  const first = at(major, minor ?? 0, 0)
  switch (op) {
    case '>=': return [{ operator: '>=', version: first }]
    case '<': return [{ operator: '<', version: first }]
    case '>': return [{ operator: '>=', version: next }]
    case '<=': return [{ operator: '<', version: next }]
  }
  return null
}

/** A range as sets of comparators, any one set of which must hold in full; null when it does not read. */
const readRange = (range: string): Comparator[][] | null => {
  const text = range.trim()
  if (text.length === 0 || text.length > 256) return null
  const sets: Comparator[][] = []
  for (const alternative of text.split('||')) {
    // `>= 1.2` is written with a space now and then; join an operator to its version.
    const terms = alternative.trim().replace(/(\^|~|>=|<=|>|<|=)\s+/g, '$1').split(/\s+/).filter(Boolean)
    if (terms.length === 0) return null
    // A hyphen range (`1.2.3 - 2.0.0`) is not read: its own words say a different thing in different tools.
    if (terms.includes('-')) return null
    const set: Comparator[] = []
    for (const term of terms) {
      const comparators = expand(term)
      if (!comparators) return null
      set.push(...comparators)
    }
    sets.push(set)
  }
  return sets
}

/** Why a written range cannot be read, or null when it can. */
export const versionRangeProblem = (range: string): string | null =>
  readRange(range)
    ? null
    : `${JSON.stringify(range)} is not a version range. Write one such as "^1.2.0", "~1.2.3", ">=1.2.0 <2.0.0" or "*".`

const holds = (comparator: Comparator, version: Version): boolean => {
  const order = compare(version, comparator.version)
  switch (comparator.operator) {
    case '<': return order < 0
    case '<=': return order <= 0
    case '>': return order > 0
    case '>=': return order >= 0
    case '=': return order === 0
  }
}

/**
 * Whether `version` is one `range` accepts. False for a version or a range
 * that does not read: a project that cannot be understood is not satisfied.
 */
export const satisfiesRange = (version: string, range: string): boolean => {
  const parsed = parseVersion(version)
  const sets = readRange(range)
  if (!parsed || !sets) return false
  return sets.some((set) => {
    if (!set.every((comparator) => holds(comparator, parsed))) return false
    if (parsed.pre.length === 0) return true
    // A prerelease only where the range names one of the same version.
    return set.some((comparator) => comparator.version.pre.length > 0 &&
      comparator.version.major === parsed.major && comparator.version.minor === parsed.minor && comparator.version.patch === parsed.patch)
  })
}
