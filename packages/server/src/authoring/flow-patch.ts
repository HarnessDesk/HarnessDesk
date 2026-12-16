import { asRecord } from '../flow.js'
import { parseYaml, stripComment } from '../yaml.js'

/**
 * An edit of a flow file as the lines it changes, and no others.
 *
 * `serializeFlowPolicy` writes one normalized file, which is right for a new
 * flow and wrong for a change to somebody's: one different seat re-quoted the
 * name, reordered the summary and dropped every comment, so the diff a person
 * checks before saving was mostly noise. This takes the text as it stands and
 * the two normalized documents — before and after — and swaps in only the
 * entries whose value differs.
 *
 * It reads line structure, not meaning, so it is never believed on its own:
 * `writeShape` reads the result back and falls back to the normalized file
 * when it is not exactly the policy asked for. Anything this cannot place
 * answers null.
 */

type Value = unknown
type Fields = Readonly<Record<string, Value>>

interface Entry {
  readonly key: string
  /** Blank lines and comments directly above. They stay with the entry. */
  readonly lead: readonly string[]
  readonly lines: readonly string[]
}

const indentOf = (line: string): number => line.length - line.trimStart().length
const silent = (line: string): boolean => /^\s*(#.*)?$/.test(line)
const KEY = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s"'#{}[\],-][^:#]*?)\s*:(?=\s|$)/
const PLAIN = /^[a-z][a-z0-9_-]*$/i
const WORDS = new Set(['true', 'false', 'null', 'yes', 'no', 'on', 'off'])

const same = (a: Value, b: Value): boolean => JSON.stringify(a) === JSON.stringify(b)
const unquote = (raw: string): string => raw.startsWith('"') ? JSON.parse(raw) as string
  : raw.startsWith("'") ? raw.slice(1, -1).replaceAll("''", "'") : raw
const keyOf = (text: string): string | null => {
  const raw = KEY.exec(text)?.[1]
  return raw === undefined ? null : unquote(raw)
}
const word = (text: string): string => PLAIN.test(text) && !WORDS.has(text.toLowerCase()) ? text : JSON.stringify(text)
const keyText = (key: string): string => PLAIN.test(key) || /^\d+$/.test(key) ? key : JSON.stringify(key)

/** A value on one line, the way the shipped flows write theirs: slugs bare, everything else quoted. */
const inline = (value: Value): string => {
  if (typeof value === 'string') return word(value)
  if (Array.isArray(value)) return `[${value.map(inline).join(', ')}]`
  const fields = asRecord(value)
  if (!fields) return JSON.stringify(value)
  const inner = Object.entries(fields).map(([key, one]) => `${keyText(key)}: ${inline(one)}`)
  return inner.length === 0 ? '{}' : `{ ${inner.join(', ')} }`
}

/** The parts of a flow that are lists by name: `roles` and `inputs` are maps of them, `rules` a list keyed by `id`. */
const NAMED = new Set(['roles', 'inputs'])

/** A fresh entry, opened out as far as the normalized file opens it: one step or rule to a block, one field to a line. */
const fresh = (key: string, value: Value, indent: number, path: readonly string[]): readonly string[] => {
  const pad = ' '.repeat(indent)
  const fields = asRecord(value)
  if (path.length === 0 && key === 'rules' && Array.isArray(value) && value.length > 0) {
    return [`${pad}rules:`, ...value.flatMap((rule) => freshRule(asRecord(rule) ?? {}, indent + 2))]
  }
  const opens = (path.length === 0 && NAMED.has(key)) || (path.length === 1 && NAMED.has(path[0]!))
  if (opens && fields && Object.keys(fields).length > 0) {
    return [`${pad}${keyText(key)}:`, ...Object.entries(fields).flatMap(([name, one]) => fresh(name, one, indent + 2, [...path, key]))]
  }
  return [`${pad}${keyText(key)}: ${inline(value)}`]
}

const freshRule = (rule: Fields, indent: number): readonly string[] =>
  Object.entries(rule).map(([key, value], index) => `${' '.repeat(indent)}${index === 0 ? '- ' : '  '}${keyText(key)}: ${inline(value)}`)

/**
 * The entries written directly inside a region, each with the comments above
 * it and every deeper line below it. `lists` reads `- ` items instead of keys.
 */
const entriesOf = (lines: readonly string[], lists: boolean): { readonly indent: number; readonly entries: readonly Entry[]; readonly tail: readonly string[] } | null => {
  const first = lines.find((line) => !silent(line))
  if (first === undefined) return null
  const indent = indentOf(first)
  const entries: { key: string; lead: string[]; lines: string[] }[] = []
  let waiting: string[] = []
  for (const line of lines) {
    if (silent(line)) { waiting.push(line); continue }
    const depth = indentOf(line)
    const text = line.trimStart()
    const item = text === '-' || text.startsWith('- ')
    const open = entries.at(-1)
    // A list may sit at its own key's indent, so there a dash continues the entry above.
    if (depth > indent || (depth === indent && !lists && item)) {
      if (!open) return null
      open.lines.push(...waiting, line)
      waiting = []
      continue
    }
    if (depth < indent || (lists && !item)) return null
    const key = lists ? '' : keyOf(text)
    if (key === null) return null
    entries.push({ key, lead: waiting, lines: [line] })
    waiting = []
  }
  return { indent, entries, tail: waiting }
}

/**
 * What the region holds after the edit, in order. What stays keeps the file's
 * own order, with anything new after the entry it follows; when steps or rules
 * were themselves moved, the new order is written.
 */
const orderAfter = (had: readonly string[], before: Fields, after: Fields): readonly string[] => {
  const asked = Object.keys(after)
  // An entry only the file has (a default written out) is not the edit's to remove.
  const stays = had.filter((key) => key in after || !(key in before))
  // One the file leaves to its default is written once its value changes.
  const added = asked.filter((key) => !had.includes(key) && !(key in before && same(before[key], after[key])))
  const common = (keys: readonly string[]): string[] => keys.filter((key) => stays.includes(key) && key in before && key in after)
  const moved = !same(common(Object.keys(before)), common(asked))
  const out = moved ? [...asked.filter((key) => stays.includes(key)), ...stays.filter((key) => !(key in after))] : [...stays]
  for (const key of added) {
    const above = asked.slice(0, asked.indexOf(key)).reverse().find((one) => out.includes(one))
    out.splice(above === undefined ? 0 : out.indexOf(above) + 1, 0, key)
  }
  return out
}

const region = (
  lines: readonly string[],
  before: Fields,
  after: Fields,
  path: readonly string[],
  lists = false,
): readonly string[] | null => {
  const read = entriesOf(lines, lists)
  if (!read) return null
  const { indent } = read
  const entries = lists ? read.entries.map((entry) => ({ ...entry, key: itemId(entry.lines) ?? '' })) : read.entries
  const had = entries.map((entry) => entry.key)
  if (new Set(had).size !== had.length || had.includes('')) return null
  const out: string[] = []
  for (const key of orderAfter(had, before, after)) {
    const entry = entries.find((one) => one.key === key)
    if (!entry) {
      out.push(...(lists ? freshRule(asRecord(after[key]) ?? {}, indent) : fresh(key, after[key], indent, path)))
      continue
    }
    out.push(...entry.lead)
    if (!(key in after) || same(before[key], after[key])) out.push(...entry.lines)
    else out.push(...(lists ? patchRule(entry, before[key], after[key], indent) : patchEntry(entry, before[key], after[key], indent, path)))
  }
  return [...out, ...read.tail]
}

const itemId = (lines: readonly string[]): string | null => {
  for (const line of undash(lines)) {
    const text = line.trimStart()
    if (keyOf(text) !== 'id') continue
    const value = asRecord(parseYaml(text))?.['id']
    return typeof value === 'string' ? value : null
  }
  return null
}
/** A list item as the map it holds: its dash becomes the space it stood in. */
const undash = (lines: readonly string[]): readonly string[] => [lines[0]!.replace('-', ' '), ...lines.slice(1)]

const patchRule = (entry: Entry, before: Value, after: Value, indent: number): readonly string[] => {
  const next = asRecord(after) ?? {}
  const patched = region(undash(entry.lines), asRecord(before) ?? {}, next, ['rules', ''])
  if (!patched || patched[0] === undefined || silent(patched[0])) return freshRule(next, indent)
  return [`${' '.repeat(indent)}-${patched[0].slice(indent + 1)}`, ...patched.slice(1)]
}

const patchEntry = (entry: Entry, before: Value, after: Value, indent: number, path: readonly string[]): readonly string[] => {
  const head = entry.lines[0]!
  const body = entry.lines.slice(1)
  const opened = /:\s*(#.*)?$/.test(head) && body.some((line) => !silent(line))
  const [was, now] = [asRecord(before), asRecord(after)]
  let patched: readonly string[] | null = null
  if (opened && was && now && Object.keys(now).length > 0) patched = region(body, was, now, [...path, entry.key])
  else if (opened && path.length === 0 && entry.key === 'rules' && Array.isArray(before) && Array.isArray(after) && after.length > 0) {
    patched = region(body, byId(before), byId(after), ['rules'], true)
  }
  if (patched) return [head, ...patched]
  const written = fresh(entry.key, after, indent, path)
  // What was said beside a one-line value stays beside it.
  const beside = entry.lines.length === 1 && written.length === 1 ? head.slice(stripComment(head).length) : ''
  return beside ? [`${written[0]} ${beside}`] : written
}

const byId = (rules: readonly Value[]): Fields => Object.fromEntries(rules.map((rule) => [String(asRecord(rule)?.['id']), rule]))

/** `source` with only what differs between the two normalized documents rewritten, or null when its lines cannot be placed. */
export const patchFlowSource = (source: string, before: string, after: string): string | null => {
  const [was, now] = [asRecord(parseYaml(before)), asRecord(parseYaml(after))]
  if (!was || !now) return null
  if (same(was, now)) return source
  const eol = source.includes('\r\n') ? '\r\n' : '\n'
  return region(source.split(/\r?\n/), was, now, [])?.join(eol) ?? null
}
