import { readFile, realpath, stat } from 'node:fs/promises'
import { relative, resolve } from 'node:path'

import type { Library, LibraryDefinition } from '@harnessdesk/protocol'

import { projectHolding } from './assistant-door.js'
import { leadContainsSecret } from './lead/secrets.js'
import { holdsCredentials, withoutSecretHunks } from './phone-thread.js'

/**
 * What a built-in reading tool found, as an assistant may have it.
 *
 * A project folder has the person's own credentials beside the code, and what
 * an assistant reads goes to its provider. So these tools answer an assistant
 * the way a task's changes are shown to one: a file that holds credentials
 * keeps its contents, and so does a line or a hunk with one in it. Its name is
 * still given. A plugin the person installed answers under what they let that
 * plugin do.
 */

const PRIVATE_KEY = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/
const KEY_ENDS = /-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/
/** `scheme://name:password@host`, unless the password is a reference to one kept elsewhere. */
const PASSWORD_IN_ADDRESS = /\b[a-z][a-z0-9+.-]{0,30}:\/\/[^\s/:@"'<>]*:([^\s/@"'<>]+)@/gi
/** A value under a name that says what it is, however the file writes it: `DB_PASSWORD=…`, `password: …`, `"apiKey": "…"`. */
const NAMED = /(?<!(?:page|next|continuation)[_-]?)(?:api[_-]?key|access[_-]?key|private[_-]?key|token|secret|passwd|password|passphrase)["']?(\s*)(:|=(?![=>]))(?:\s*"([^"\r\n]*)"|\s*'([^'\r\n]*)'|[ \t]*(<[^<>\r\n]*>|[^\s,;]+))/gi
/** Nothing, a mask, or the name of a place the value is kept: `***`, `<your token>`, `${TOKEN}`, `$TOKEN`. */
const STANDS_FOR_ONE = /^(?:|…+|\.{3,}|\*+|•+|x{3,}|\[redacted\]|<[^>]*>|\$\{\{.*|\$\{[^}]*\}|\$\([^)]*\)|\$[A-Z_][A-Z0-9_]*|\{\{.*|%[A-Z_][A-Z0-9_]*%)$/i
/** What a settings file writes where there is no value, or where one of another shape begins. */
const NO_VALUE = /^(?:null|~|true|false|["'[{|>#].*)$/i

/** Whether a settings file's bare word is all there is of the value, or stands at its key and not in a comment's prose. */
const isValue = (text: string, from: number, to: number): boolean =>
  /^[ \t]*(?:#.*)?$/.test(text.slice(to).split('\n', 1)[0]!.replace(/\r$/, '')) || !/^\s*(?:#|;|\/\/)/.test(text.slice(text.lastIndexOf('\n', from) + 1, to))

/** A file whose bare words are values: there `password: swordfish` is a password, and in a program it is a name. */
export const settingsFile = (path: string): boolean => /\.(?:ya?ml|toml|ini|cfg|conf|properties|tfvars)$/i.test(path)

/**
 * Whether text a person or a file wrote holds a credential. Wider than what
 * the Lead's own requests are held to (`leadContainsSecret`): this reads the
 * files a project keeps its settings in.
 */
export function holdsSecret(text: string, settings = false): boolean {
  if (PRIVATE_KEY.test(text) || leadContainsSecret(text)) return true
  for (const [, password] of text.matchAll(PASSWORD_IN_ADDRESS)) if (!STANDS_FOR_ONE.test(password!)) return true
  for (const { index, 0: { length }, ...found } of text.matchAll(NAMED)) {
    const [gap, sign, bare] = [found[1], found[2], found[5]], quoted = found[3] ?? found[4]
    if (quoted !== undefined) {
      // Words with spaces between them are a label or a message, except where a file holds nothing but values.
      if (!STANDS_FOR_ONE.test(quoted) && (settings || !/\s/.test(quoted.trim()))) return true
    } else if (bare !== undefined && !STANDS_FOR_ONE.test(bare)) {
      // `NAME=value` is how a value is set in a shell. `name = value` is a program's, where a bare word is another name.
      if ((sign === '=' && !gap) || (settings && !NO_VALUE.test(bare) && isValue(text, index, index + length))) return true
      if (bare.length >= 6 && /[\d#%&*+/=@^~-]/.test(bare) && !/[()[\]{}<>]/.test(bare)) return true
    }
  }
  return false
}

const WITHHELD = 'This looks like it holds a password, a key or a token, so HarnessDesk does not pass it on. An agent in a task can work with it.'
const refused = (): never => { throw Object.assign(new Error(WITHHELD), { wireCode: 'refused' }) }

const note = (count: number, one: string, more: string): string =>
  count === 0 ? '' : `\n\n[${count} ${count === 1 ? one : more} left out: ${count === 1 ? 'it looks' : 'they look'} like a password, a key or a token]`

/** Text without the lines that are not to be passed on. A private key is left out whole, from where it begins to where it ends. */
const byLine = (text: string, keeps: (line: string) => boolean = line => !holdsSecret(line)): string => {
  const lines = text.split('\n')
  let inKey = false
  const kept = lines.filter(line => {
    const begins = PRIVATE_KEY.test(line)
    const within = inKey || begins
    inKey = within && !KEY_ENDS.test(line)
    return !within && keeps(line)
  })
  return kept.join('\n') + note(lines.length - kept.length, 'line', 'lines')
}

/** Longer than this, a file is not searched for a key, and what was found in it is left out. */
const SEARCHED_FILE = 4 * 1024 * 1024
/** Whether a file has a private key in it. One line of a key says nothing about itself. */
const keyFile = async (path: string): Promise<boolean> => {
  const info = await stat(path).catch(() => null)
  if (!info?.isFile()) return false
  return info.size > SEARCHED_FILE || PRIVATE_KEY.test(await readFile(path, 'latin1').catch(() => ''))
}

/** Every way to read `path:line:text`, as ripgrep prints a match: a file's own name can have `:12:` in it. */
const readings = (line: string): { readonly path: string; readonly text: string }[] =>
  [...line.matchAll(/:\d+:/g)].map(({ index, 0: at }) => ({ path: line.slice(0, index), text: line.slice(index + at.length) }))

/** The matches of a search, without the ones a credential is in or beside. A line that is not a match is judged whole. */
async function matchesKept(text: string, root: string): Promise<string> {
  const paths = [...new Set(text.split('\n').flatMap(line => readings(line).map(one => one.path)))]
  const keys = new Set<string>()
  for (const path of paths) if (await keyFile(resolve(root, path))) keys.add(path)
  return byLine(text, line => {
    const ways = readings(line)
    return ways.length === 0 ? !holdsSecret(line)
      : ways.every(({ path, text: found }) => !keys.has(path) && !holdsCredentials(path) && !holdsSecret(found, settingsFile(path)))
  })
}

/** Every path a file's part of a patch names, before its first hunk. */
const named = (file: string): string[] => [...(file.split(/^@@/m)[0] ?? '').matchAll(/^(?:---|\+\+\+|(?:rename|copy) (?:from|to)|diff --\w+) (.+)$/gm)]
  .flatMap(match => [match[1]!, ...match[1]!.split(' ')].map(path => path.replace(/^"|"$/g, '')))

const patchKept = (text: string): string => {
  let left = 0
  const files = text.split(/^(?=diff --)/m).map(file => {
    const body = file.search(/^@@/m)
    if (body < 0) return file
    const paths = named(file)
    const secret = (part: string) => holdsSecret(part, paths.some(settingsFile))
    // A merge in progress has hunks of three sides (`@@@`), which are kept or left out together.
    const kept = paths.some(holdsCredentials) || (/^@@@/m.test(file) && secret(file))
      ? file.slice(0, body) : withoutSecretHunks(file, secret)
    if (kept.length < file.length) left++
    return kept
  })
  return files.join('') + (left > 0 ? `\n\n[Changes in ${left} ${left === 1 ? 'file' : 'files'} left out: they look like a password, a key or a token]` : '')
}

/** The answer of a built-in tool, without what holds a credential; refused when that is all of it. */
export async function screenBuiltInAnswer(tool: string, args: Readonly<Record<string, unknown>>, project: string | null, text: string): Promise<string> {
  const root = project ?? '/'
  switch (tool) {
    case 'read_file': case 'list_directory': {
      const path = typeof args['path'] === 'string' ? args['path'] : '.'
      const full = resolve(root, path)
      // By the name asked for, and by where a link of that name leads.
      const real = await realpath(full).catch(() => full)
      if ([path, relative(root, full), relative(root, real)].some(holdsCredentials)) return refused()
      return tool === 'read_file' && holdsSecret(text, settingsFile(full) || settingsFile(real)) ? refused() : text
    }
    case 'search_text': return matchesKept(text, root)
    case 'git_diff': return patchKept(text)
    // What people wrote elsewhere, an issue or a page, and Git's own lines.
    default: return byLine(text)
  }
}

/**
 * The library as an assistant has it: which skills and tools servers each
 * agent has, by name. A server's entry says what it runs or where it is, and
 * that can carry a key, so its name is all there is of it. A copy outside the
 * open projects is the person's own setup, and is not listed.
 */
export function screenLibrary(library: Library, projects: readonly string[]): Library {
  const open = (path: string) => projectHolding(path, projects) !== null
  const words = (text: string | null | undefined) => text && !holdsSecret(text) ? text : null
  return {
    ...library,
    locations: library.locations.filter(one => open(one.path)),
    entries: library.entries.map(({ title, description, update: _update, ...entry }) => ({
      ...entry,
      ...(entry.kind === 'skill' ? { title: words(title), description: words(description) } : {}),
      copies: entry.copies.filter(one => open(one.path)),
      reach: entry.reach.map(({ runtime, state, basis }) => ({ runtime, state, basis })),
    })),
  }
}

/** A skill's own file, as an assistant has it. */
export const screenDefinition = (definition: LibraryDefinition): LibraryDefinition => {
  const text = byLine(definition.text)
  return { ...definition, text, truncated: definition.truncated || text !== definition.text }
}
