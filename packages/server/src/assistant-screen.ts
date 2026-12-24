import { realpathSync, statSync } from 'node:fs'
import { readFile, realpath, stat } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'

import type { Library, LibraryDefinition } from '@harnessdesk/protocol'

import { projectHolding } from './assistant-door.js'
import { leadContainsSecret } from './lead/secrets.js'
import { isWithinPath } from './path-confinement.js'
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

/** Whether a place in a text is in a line that is a comment. Asked in order, and each line is read once: one line can hold a file's worth of matches. */
const commentLines = (text: string): ((at: number) => boolean) => {
  let end = -1, comment = false
  return at => {
    if (at >= end) {
      const start = text.lastIndexOf('\n', at) + 1, next = text.indexOf('\n', at)
      end = next < 0 ? text.length : next
      comment = /^\s*(?:#|;|\/\/)/.test(text.slice(start, end))
    }
    return comment
  }
}
/** Whether nothing but a comment follows on the line. */
const endsLine = (text: string, at: number): boolean => {
  const rest = /[ \t]*(?:#|\r?$)/my
  rest.lastIndex = at
  return rest.test(text)
}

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
  const inComment = commentLines(text)
  for (const { index, 0: { length }, ...found } of text.matchAll(NAMED)) {
    const [gap, sign, bare] = [found[1], found[2], found[5]], quoted = found[3] ?? found[4]
    if (quoted !== undefined) {
      // Words with spaces between them are a label or a message, except where a file holds nothing but values.
      if (!STANDS_FOR_ONE.test(quoted) && (settings || !/\s/.test(quoted.trim()))) return true
    } else if (bare !== undefined && !STANDS_FOR_ONE.test(bare)) {
      // `NAME=value` is how a value is set in a shell. `name = value` is a program's, where a bare word is another name.
      if (sign === '=' && !gap) return true
      // In a settings file it is the value, unless the line is a comment and goes on: then it is prose.
      if (settings && !NO_VALUE.test(bare) && (!inComment(index) || endsLine(text, index + length))) return true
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
/** Whether a file in this folder has a private key in it: one line of a key says nothing about itself. Null when there is no such file, or it cannot be read. */
const keyFile = async (root: string, path: string): Promise<boolean | null> => {
  // A path read out of a match can be what the matched line says, so where it leads is looked at before the file is.
  const real = await realpath(resolve(root, path)).catch(() => null)
  if (real === null || !isWithinPath(root, real)) return null
  const info = await stat(real).catch(() => null)
  if (!info?.isFile()) return null
  if (info.size > SEARCHED_FILE) return true
  const text = await readFile(real, 'latin1').catch(() => null)
  return text === null ? null : PRIVATE_KEY.test(text)
}

/** A line with more `:12:` in it than this is left out: which file it is from cannot be told without looking for each. */
const READINGS = 4
/** The ways to read `path:line:text`, as ripgrep prints a match: a file's own name can have `:12:` in it. Null when there are too many. */
const readings = (line: string): readonly { readonly path: string; readonly text: string }[] | null => {
  const ways: { path: string; text: string }[] = []
  // One can begin with the colon another ends with: `notes:4:2:text` is line 2 of `notes:4`, or line 4 of `notes`.
  for (const { index, 1: at } of line.matchAll(/(?=(:\d+:))/g)) {
    if (ways.length === READINGS) return null
    ways.push({ path: line.slice(0, index), text: line.slice(index + at!.length) })
  }
  return ways
}

/** The matches of a search, without the ones a credential is in or beside, or whose file is not found. A line that is not a match is judged whole. */
async function matchesKept(text: string, root: string): Promise<string> {
  const paths = [...new Set(text.split('\n').flatMap(line => readings(line)?.map(one => one.path) ?? []))]
  const real = await realpath(root).catch(() => root)
  const keys = new Map<string, boolean | null>()
  for (const path of paths) keys.set(path, await keyFile(real, path))
  return byLine(text, line => {
    const ways = readings(line)
    return ways !== null && (ways.length === 0 ? !holdsSecret(line)
      : ways.some(({ path }) => keys.get(path) === false)
        && ways.every(({ path, text: found }) => !keys.get(path) && !holdsCredentials(path) && !holdsSecret(found, settingsFile(path))))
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

/** Whether a file or folder really is in an open project, wherever a link of its name leads. */
const openPath = (path: string, projects: readonly string[]): boolean => {
  try { return projectHolding(realpathSync(path), projects) !== null } catch { return false }
}

/** Whether this is a skill in an open project: a folder with its text in it, or the text itself. Either can be a link that leads elsewhere. */
export const openSkill = (path: string, projects: readonly string[]): boolean => {
  try {
    const text = realpathSync(statSync(path).isDirectory() ? join(path, 'SKILL.md') : path)
    return /\.md$/i.test(text) && openPath(path, projects) && projectHolding(text, projects) !== null
  } catch { return false }
}

/**
 * The library as an assistant has it: which skills and tools servers each
 * agent has, by name. The rest of an entry is read from whichever copy the
 * library came to first, and can say what a server runs, where it is, or what
 * a skill outside the open projects is for. So a name, who has it and the
 * copies in the open projects are all there is of it; `library/definition`
 * gives such a copy's text.
 */
export function screenLibrary(library: Library, projects: readonly string[]): Library {
  return {
    ...library,
    locations: library.locations.filter(one => openPath(one.path, projects)),
    entries: library.entries.map(({ update: _update, ...entry }) => ({
      ...entry, title: null, description: null, catalogTokens: null,
      copies: entry.copies.filter(one => entry.kind === 'skill' && !one.hollow ? openSkill(one.path, projects) : openPath(one.path, projects)),
      reach: entry.reach.map(({ runtime, state, basis }) => ({ runtime, state, basis })),
    })),
    gaps: library.gaps.map(gap => ({ ...gap, reason: 'HarnessDesk could not read all of it.' })),
  }
}

/** A skill's own file, as an assistant has it. */
export const screenDefinition = (definition: LibraryDefinition): LibraryDefinition => {
  const text = byLine(definition.text)
  return { ...definition, text, truncated: definition.truncated || text !== definition.text }
}
