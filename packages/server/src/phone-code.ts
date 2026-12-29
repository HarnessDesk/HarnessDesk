import { lstatSync } from 'node:fs'
import { homedir } from 'node:os'

import {
  AFTER_NAME, assignmentKeys, COMMAND_HEX_RUN, COMMAND_NAME_WORD, COOKIE_HEADER, KEY, LONG_RUN, OAT02_KEY, phoneSecretName, secretValueLength, SHORT_KEY, withoutUrlCredentials,
} from './phone-redact.js'

/**
 * A line of a file as a phone or a browser shows it, for a person who decides on it: every character is the file's
 * own, or a mark stands where something was taken out. Prose is cleaned by `phone-redact.ts`, which may shorten a path
 * or close up a gap; code is never changed without the mark, because what is read here is approved or sent back.
 *
 * What is taken out: a key, a value its name says is secret, who signs in to a link, a person's address, and a folder
 * that is one on this computer. A route, an import and a system's own place (`/usr/bin/env`) are the file's words.
 */

/** Stands in a line for what is not shown. Words, for a device that knows no other sign of it. */
export const HIDDEN_HERE = '‹hidden here›'
/** Ends a line that is longer than a device is sent. */
export const LINE_GOES_ON = '‹line goes on›'
const LINE_LIMIT = 300

/** Files whose bare words are names: `token = next` says nothing there, and in a settings file it is the token. */
const PROGRAM = /\.(?:[cm]?[jt]sx?|py|go|rs|rb|java|kt|kts|swift|php|cs|cc|cpp|c|h|hpp|m|mm|vue|svelte|sql|css|scss|dart|scala|ex|exs|lua)$/i

interface Span { readonly from: number; readonly to: number }

// ------------------------------------------------------------------------ keys and addresses

/**
 * Whether a long run is words joined together, by the rule a command's long runs are held to. A name in capitals between
 * two signs (`A_LONG_CONSTANT`, `/README`) is one word, a link has long numbers in it, and what is a quarter capitals is a
 * key that happens to have no number in it.
 */
const isWords = (run: string): boolean => {
  if (COMMAND_HEX_RUN.test(run) || !/[/_=+-]|[a-z][A-Z]/.test(run)) return false
  const parts = run.split(/[/_=+-]+/).filter(part => !/^[A-Z]{0,14}$/.test(part)), letters = parts.join('')
  return letters.replace(/[^A-Z]/g, '').length * 4 <= letters.length &&
    parts.flatMap(part => part.split(/(?<=[a-z])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/)).every(word => COMMAND_NAME_WORD.test(word) || /^\d{5,11}$/.test(word))
}

/** A private key written on one line, its line breaks spelled out. */
const KEY_ON_A_LINE = /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY[A-Z ]{0,10}-----/g
const KEY_TEXT = /(?:\\+[nr]|[A-Za-z0-9+/=])+/y
const keySpans = function* (line: string): Generator<Span> {
  // The shortest shape there is.
  if (line.length < 15) return
  let past = 0
  for (const { 0: open, index } of line.matchAll(KEY_ON_A_LINE)) {
    const from = index + open.length
    if (from < past) continue
    const end = past === Infinity ? -1 : line.indexOf('-----END ', from)
    // Without an end, none of the later ones has one: it is not looked for again.
    past = end < 0 ? Infinity : end
    if (end >= 0 && /[A-Za-z0-9+/=]{4}/.test(line.slice(from, end)) && !line.slice(from, end).includes('${')) { yield { from, to: end }; continue }
    KEY_TEXT.lastIndex = from
    const run = KEY_TEXT.exec(line)?.[0]
    if (run?.replace(/\\+[nr]/g, '')) yield { from, to: from + run.length }
    if (end < 0) break
  }
  for (const shape of [SHORT_KEY, KEY, OAT02_KEY]) for (const { 0: found, index } of line.matchAll(shape)) yield { from: index, to: index + found.length }
  for (const { 0: run, index } of line.matchAll(LONG_RUN)) if (!isWords(run)) yield { from: index, to: index + run.length }
}

/** `name:password@` in a link. One made only of names filled in later says nothing. */
const signInSpans = (line: string): Span[] => {
  const spans: Span[] = []
  withoutUrlCredentials(line, (from, to) => {
    const start = line.indexOf('://', from) + 3
    if (!/^(?:\$?\{[\w.]+\}|[:$]|\b[A-Z][A-Z0-9]*_[A-Z0-9_]*\b|^git$)+$/.test(line.slice(start, to - 1))) spans.push({ from: start, to: to - 1 })
  })
  return spans
}

const LOCAL_PART = /[^\s@<>()[\]{}"'`,;:=|\\/]/
/** A name of a computer, or its number: `name@4.17.21` is a version. */
const MAIL_HOST = /(?:[A-Za-z0-9-]+\.)+(?:[a-z]{2,24}|[A-Z]{2,24}|[A-Z][a-z]{1,23})(?![\w-])|\d{1,3}(?:\.\d{1,3}){3}(?![\w.])/y
/** `signIns` end at the `@` of a link, and what follows that is the link's own computer. */
const addressSpans = function* (line: string, signIns: readonly Span[]): Generator<Span> {
  const links = new Set(signIns.map(span => span.to))
  let taken = 0
  for (let sign = line.indexOf('@'); sign >= 0; sign = line.indexOf('@', sign + 1)) {
    let from = sign
    while (from > taken && LOCAL_PART.test(line[from - 1]!)) from--
    taken = sign + 1
    MAIL_HOST.lastIndex = sign + 1
    const host = from < sign && !links.has(sign) ? MAIL_HOST.exec(line) : null
    // `git@` is how a repository is named, and nobody's address.
    if (host && line.slice(from, sign) !== 'git') yield { from, to: taken = sign + 1 + host[0].length }
  }
}

// ------------------------------------------------------------------------ values with a secret's name

/** A name filled in later, a mask, or nothing. Never a form that can hold a value of its own, as `${NAME:-value}` can. */
const STANDS_FOR_ONE = /^(?:…+|\.{3,}|\*+|•+|x{3,}|\[redacted\]|<[\w .-]+>|\$\{\{\s*[\w.-]+\s*\}\}|\{\{\s*[\w.-]+\s*\}\}|\$\{[\w.]+\}|\$[A-Za-z_]\w*|%\w+%|null|none|nil|undefined|true|false|~)$/i
const SCHEME = /^(?:bearer|basic|token|digest)\b\s*/i
const saysNothing = (value: string): boolean => {
  const rest = value.trim().replace(SCHEME, '')
  return rest === '' || STANDS_FOR_ONE.test(rest)
}
/** A bare word of a program that is a name: of a type, a constant, or a field of something. */
const IS_NAME = /^(?:[A-Z][a-z]+\d+[A-Z][A-Za-z]*|[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+|[A-Za-z_$][\w$]*(?:(?:\?\.|\.|::|->)#?[A-Za-z_$][\w$]*)+)$/
/** What a value is read or made with, never the value. */
const HOW = /^(?:hex|base64(?:url)?|utf-?8|ascii|latin1|md5|sha-?\d{1,3}|[ehpr]s\d{3})$/i
const TYPE = /^(?:string|number|boolean|bool|any|unknown|never|object|bigint|symbol|void|null|undefined|nil|none|true|false|str|bytes|int|float|char|text|self|[A-Z]\w*)$/
const BARE = /[^\s,;"'`()[\]{}<>]+/y
const COMMENT = /(?:^|\s)(?:\/\/|#\s|\/\*|--\s|<!--)|^\s*\*\s/

/** Where a string that opens at `from` closes, or the end of the line. */
const closes = (line: string, from: number, quote: string): number => {
  for (let at = from; at < line.length; at++) {
    if (line[at] === '\\') at++
    else if (line[at] === quote) return at
  }
  return line.length
}

/** The string a place in the line is in, or nothing. Asked in order, so the line is read once. An apostrophe in a word opens none. */
const stringAt = (line: string): (to: number) => string => {
  let at = 0, open = ''
  return to => {
    for (; at < to; at++) {
      const char = line[at]!
      if (char === '\\') at++
      else if (open) { if (char === open) open = '' }
      else if (char === '"' || char === '`' || (char === "'" && !(/\w/.test(line[at - 1] ?? '') && /\w/.test(line[at + 1] ?? '')))) open = char
    }
    return open
  }
}

/**
 * The secrets in a program's own words after a secret's name: what is written out as a string or a number, up to where
 * the statement, the argument or the code itself (`end`) ends. Names, calls and types stay, so a person sees what the
 * program does. `set` is a value set as a shell or a settings file sets one (`name=value`, `name: value` and no more on
 * the line), as such a file's text in a program does: there a bare word is the value.
 */
const writtenOut = (line: string, from: number, end: number, name: string, set: boolean, spans: Span[]): number => {
  let depth = 0, at = from
  if (set) {
    BARE.lastIndex = from
    const word = BARE.exec(line)?.[0]
    if (word && /^\s*$/.test(line.slice(from + word.length, from + word.length + 80)) && !IS_NAME.test(word) && !TYPE.test(word) && !saysNothing(word)) {
      spans.push({ from, to: from + word.length })
      return from + word.length
    }
  }
  while (at < end) {
    const char = line[at]!
    if (char === '"' || char === "'" || char === '`') {
      const close = closes(line, at + 1, char), value = line.slice(at + 1, close)
      // `get('token')` asks for one by its name.
      const asks = depth > 0 && (HOW.test(value) || (/^[A-Za-z_-]+$/.test(value) && phoneSecretName(value)))
      if (!asks && !saysNothing(value)) spans.push({ from: at + 1, to: close })
      at = close + 1
      continue
    }
    if ('([{'.includes(char)) depth++
    else if (')]}'.includes(char)) { if (--depth < 0) return at }
    else if ((char === ',' || char === ';') && depth === 0) return at
    BARE.lastIndex = at
    const word = BARE.exec(line)?.[0]
    if (!word) { at++; continue }
    const next = at + word.length, called = line[next] === '('
    // How many tokens is a number, and a password can be one.
    const says = /^[\d_.]+$/.test(word) ? word.length > 3 && !/token/i.test(name) : word.length > 5 && /\d/.test(word)
    if (says && !called && !IS_NAME.test(word)) spans.push({ from: at, to: next })
    at = next
  }
  return at
}

const namedSpans = (line: string, program: boolean): Span[] => {
  const spans: Span[] = []
  const inString = stringAt(line), comment = COMMENT.exec(line)?.index ?? Infinity
  let done = 0, closed = -1
  for (const { index, prefix } of assignmentKeys(line)) {
    if (index < done) continue
    const name = prefix.replace(AFTER_NAME, '')
    // A line break written out right before the name reads as its first letter.
    const names = line[index - 1] === '\\' && /^[nrt]./i.test(name) ? [name, name.slice(1)] : [name]
    const cookie = names.some(one => COOKIE_HEADER.test(one))
    if (!cookie && !names.some(phoneSecretName)) continue
    const from = index + prefix.length
    // `token => …` is a function of one, and `type Token = …` lists what one can be. Neither says a value.
    if ((/=[ \t]*$/.test(prefix) && line[from] === '>') || (program && /\btype\s+$/.test(line.slice(Math.max(0, index - 8), index)))) continue
    const open = inString(index), quoted = open !== '' && prefix[name.length] !== open
    const code = index < comment ? Math.min(comment, line.length) : line.length
    if (program && !quoted && index < comment) { done = writtenOut(line, from, code, name, /[^\s]=$|:[ \t]*$/.test(prefix), spans); continue }
    // One string can say many names, and its end is looked for once.
    if (quoted && closed < from) closed = closes(line, from, open)
    const end = quoted ? closed : line.length
    const text = line.slice(from, end), bare = text.trim().replace(/[,;]$/, '')
    // Nothing here but where a list or a group begins, or the end of a string that a value may follow.
    if (/^(?:[[{(|>][-+]?)?$/.test(bare)) { done = quoted && program ? writtenOut(line, end + 1, code, name, false, spans) : end; continue }
    if (saysNothing(bare.replace(/^(["'])(.*)\1$/, '$2'))) { done = end; continue }
    const length = secretValueLength(prefix, text, cookie), quote = !cookie && /^(["'])/.exec(text)?.[1]
    const inside = quote && length > 1 && text[length - 1] === quote ? 1 : 0
    spans.push({ from: from + inside, to: from + length - inside })
    done = from + length
  }
  return spans
}

// ------------------------------------------------------------------------ folders of this computer

/** What parts a path, as it is or as a string, a pattern or a link writes it. */
const PART = String.raw`(?:\\{0,4}\/|\\{1,4}|%2F|%5C)`
/** A path begins here: what stands before it does not make it the rest of a relative one (`../home/view`, `${root}/home`). */
const BEGINS = String.raw`(?<![\w*)\]}@%+~.-])`
const NAME = String.raw`[^\s"'` + '`' + String.raw`)<>{}[\]\\/:$%*,;|&?#=(]+`
const HOME_SHAPE = new RegExp(`${BEGINS}(?:[A-Za-z]:)?(?:${PART}private)?${PART}(Users|home)${PART}(${NAME})`, 'g')
const TEMP_FOLDER = new RegExp(`(?:${PART}private)?${PART}var${PART}folders${PART}${NAME}`, 'g')
const ROOTED = new RegExp(`${BEGINS}(?:([A-Za-z]:)${PART}|\\\\{0,4}/|%2F)(${NAME})(?=${PART}${NAME})`, 'g')
const PATH_END = /[\s"'`)<>[\]{},;|&:]/g
const LAST_PART = new RegExp(PART, 'gi')

/** Folders every computer of its kind has. Their names say nothing of the person, and code names them all the time. */
const SYSTEM = new Set(['usr', 'bin', 'sbin', 'etc', 'dev', 'opt', 'lib', 'lib32', 'lib64', 'var', 'proc', 'sys', 'run', 'tmp', 'boot', 'nix', 'snap', 'cores', 'private',
  'system', 'library', 'applications', 'windows', 'program files', 'program files (x86)', 'programdata'])
/** First folders asked about for one change, at most. What could not be asked is taken for a real one. */
const ROOTS_ASKED = 256

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replaceAll(' ', String.raw`(?:\\{0,2} |%20)`)
/** A real folder wherever it is written, also as a name made of its parts (`-Users-jane-code`). */
const folderPattern = (folder: string): string | null => {
  const parts = folder.split(/[\\/]+/).filter(Boolean).map(escaped)
  if (parts.length < (/^[A-Za-z]:/.test(folder) ? 2 : 1)) return null
  const lead = /^[A-Za-z]:/.test(folder) ? '' : PART
  // One folder deep, its name is also a word of other paths, so it has to begin one.
  const path = `${parts.length > 1 ? '' : BEGINS}${lead}${parts.join(PART)}`
  return `(?:${path}${parts.length > 1 ? `|(?<![\\w-])-${parts.join('-')}` : ''})(?![\\w-]|\\.\\w)`
}
const homeOf = (folder: string): string | null => /^(?:[A-Za-z]:)?[\\/](?:Users|home)[\\/][^\\/]+/i.exec(folder)?.[0] ?? null

type Lstat = (path: string) => unknown

const pathSpans = (folder: string, lstat: Lstat): ((line: string) => Span[]) => {
  const inside = folder ? folderPattern(folder) : null
  const homes = [...new Set([homedir(), homeOf(folder)].filter((one): one is string => !!one))].flatMap(home => folderPattern(home) ?? [])
  const project = inside ? new RegExp(inside, 'gi') : null
  const home = homes.length ? new RegExp(homes.join('|'), 'gi') : null
  const roots = new Map<string, boolean>()
  const here = (path: string): boolean => {
    const known = roots.get(path)
    if (known !== undefined) return known
    if (roots.size >= ROOTS_ASKED) return true
    let there = true
    try { lstat(path) } catch (error) { there = (error as NodeJS.ErrnoException | null)?.code !== 'ENOENT' }
    roots.set(path, there)
    return there
  }
  /** All of the path but its last name, or at least what was found of it. */
  const upToName = (line: string, from: number, found: number): Span => {
    const quote = line[from - 1]
    let end = quote === '"' || quote === "'" || quote === '`' ? line.indexOf(quote, found) : -1
    if (end < 0) { PATH_END.lastIndex = found; end = PATH_END.exec(line)?.index ?? line.length }
    let to = found
    for (const { index } of line.slice(found, end).matchAll(LAST_PART)) to = found + index
    return { from, to }
  }
  return line => {
    const spans: Span[] = []
    const parted = /[\\/%]/.test(line)
    if (!parted && !line.includes('-')) return spans
    // In the project, what follows its folder is the project's own and stays.
    if (project) for (const { 0: found, index } of line.matchAll(project)) spans.push({ from: index, to: index + found.length })
    const covered = (at: number): boolean => spans.some(span => span.from <= at && at < span.to)
    if (home) for (const { 0: found, index } of line.matchAll(home)) if (!covered(index)) spans.push(upToName(line, index, index + found.length))
    if (!parted) return spans
    for (const { 0: found, 1: under, 2: name, index } of line.matchAll(HOME_SHAPE)) {
      // What begins with `/home/` is a page of a site, unless this computer has such a home or a hidden folder follows, as in one.
      if (!covered(index) && (under === 'Users' || here('/home/' + name!) || line.startsWith('/.', index + found.length))) spans.push(upToName(line, index, index + found.length))
    }
    for (const { 0: found, index } of line.matchAll(TEMP_FOLDER)) if (!covered(index)) spans.push(upToName(line, index, index + found.length))
    for (const { 0: found, 1: drive, 2: name, index } of line.matchAll(ROOTED)) {
      if (SYSTEM.has(name!.toLowerCase()) || /^(?:users|home|\.+)$/i.test(name!) || covered(index)) continue
      if (here(drive ? `${drive}\\${name}` : `/${name}`)) spans.push(upToName(line, index, index + found.length))
    }
    return spans
  }
}

// ------------------------------------------------------------------------ a hunk

const KEY_OPENS = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY/
const KEY_CLOSES = /-----END [A-Z0-9 ]*PRIVATE KEY/

/** A line of a key's own: its letters and nothing else but the quotes, breaks and signs of a string it is written in, or a heading of an old one. */
const KEY_BODY = /^[\s"'`+>|]*(?:[A-Za-z0-9+/=]*(?:\\+[nr])*|(?:Proc-Type|DEK-Info): .*)["'`\s,;+\\]*$/

/** For each line of a hunk, whether it is of a private key that opens above it, or that closes below it and opened before the hunk. */
const inKey = (lines: readonly string[]): boolean[] => {
  const inside = lines.map(() => false)
  const mark = (from: number, step: 1 | -1): void => {
    for (let at = from + step; at >= 0 && at < lines.length && !inside[at] && !KEY_OPENS.test(lines[at]!) && !KEY_CLOSES.test(lines[at]!) && KEY_BODY.test(lines[at]!); at += step) inside[at] = true
  }
  lines.forEach((line, at) => {
    if (KEY_OPENS.test(line)) mark(at, 1)
    else if (KEY_CLOSES.test(line)) mark(at, -1)
  })
  return inside
}

export interface CodeLine { readonly text: string; readonly hidden: boolean; readonly cut: boolean }

/** How the lines of one file in one folder are shown. `lstat` asks this computer whether a path's first folder is one of its own. */
export const codeLines = (path: string, folder: string, lstat: Lstat = lstatSync): ((lines: readonly string[]) => CodeLine[]) => {
  const program = PROGRAM.test(path), paths = pathSpans(folder, lstat)
  const clean = (line: string): CodeLine => {
    const signIns = line.includes('@') ? signInSpans(line) : []
    const spans = [...keySpans(line), ...signIns, ...addressSpans(line, signIns), ...namedSpans(line, program), ...paths(line)]
      .filter(span => span.to > span.from).sort((a, b) => a.from - b.from || b.to - a.to)
    let text = '', at = 0
    // Where a cut may not fall: a mark is shown whole or not at all.
    const marks: Span[] = []
    for (const { from, to } of spans) {
      if (to <= at) continue
      if (from > at || at === 0) {
        text += line.slice(at, from)
        marks.push({ from: text.length, to: text.length + HIDDEN_HERE.length })
        text += HIDDEN_HERE
      }
      at = to
    }
    text += line.slice(at)
    if (text.length <= LINE_LIMIT) return { text, hidden: marks.length > 0, cut: false }
    let end = LINE_LIMIT - LINE_GOES_ON.length
    end = marks.find(mark => mark.from < end && mark.to > end)?.from ?? end
    if (/[\uD800-\uDBFF]/.test(text[end - 1] ?? '')) end--
    return { text: text.slice(0, end) + LINE_GOES_ON, hidden: marks.length > 0, cut: true }
  }
  return lines => {
    const keys = inKey(lines)
    return lines.map((line, index) => keys[index] && line.trim() ? { text: HIDDEN_HERE, hidden: true, cut: false } : clean(line))
  }
}
