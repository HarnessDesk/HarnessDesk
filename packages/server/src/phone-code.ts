import { readdirSync } from 'node:fs'
import { homedir } from 'node:os'

import type { PhoneDiffLine } from '@harnessdesk/protocol'

import {
  AFTER_NAME, assignmentKeys, COMMAND_HEX_RUN, COMMAND_NAME_WORD, COOKIE_HEADER, KEY, LONG_RUN, OAT02_KEY, phoneSecretName, secretValueLength, SHORT_KEY, withoutUrlCredentials,
} from './phone-redact.js'
import { HIDDEN_HERE, invitationsIn } from './phone-reading.js'

/**
 * A line of a file as a phone or a browser shows it, for a person who decides on it: every character is the file's
 * own, or a mark stands where something was taken out. Prose is cleaned by `phone-redact.ts`, which may shorten a path
 * or close up a gap; code is never changed without the mark, because what is read here is approved or sent back.
 *
 * What is taken out: a key, a value its name says is secret, who signs in to a link, a person's address, and a folder
 * that is one on this computer. A route, an import and a system's own place (`/usr/bin/env`) are the file's words.
 * A character nobody can see, or that turns the order of the others, is written out by its number.
 */

export { HIDDEN_HERE }
/** Ends a line that is longer than a device is sent. */
export const LINE_GOES_ON = '‹line goes on›'
const LINE_LIMIT = 300

/** Files whose bare words are names: `token = next` says nothing there, and in a settings file it is the token. */
const PROGRAM = /\.(?:[cm]?[jt]sx?|py|go|rs|rb|java|kt|kts|swift|php|cs|cc|cpp|c|h|hpp|m|mm|vue|svelte|sql|css|scss|dart|scala|ex|exs|lua)$/i

interface Span { readonly from: number; readonly to: number; /** What stands there instead, where it is not `HIDDEN_HERE`. */ readonly mark?: string }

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

/** What a long run is when it names a version of something public: a digest that says so, or a commit after what asks for one. */
const DIGEST = /^sha(?:1|256|512)-[A-Za-z0-9+/]{20,86}$/
const COMMIT = /^[a-f0-9]{40}$/
const ASKS_FOR_COMMIT = /(?:@|\brev:\s*["']?|"version":\s*")$/
const isVersion = (line: string, index: number, run: string): boolean => DIGEST.test(run) || (COMMIT.test(run) && ASKS_FOR_COMMIT.test(line.slice(Math.max(0, index - 40), index)))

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
  for (const { 0: run, index } of line.matchAll(LONG_RUN)) if (!isWords(run) && !isVersion(line, index, run)) yield { from: index, to: index + run.length }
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

const LINK = /[a-z][a-z0-9+.-]{0,30}:(?:\\*\/){2}[^\s"'`<>()|,;]+/gi
const invitationSpans = (line: string): Span[] => [...line.matchAll(LINK)].flatMap(({ 0: link, index }) => invitationsIn(link).map(({ from, to }) => ({ from: index + from, to: index + to })))

const LOCAL_PART = /[^\s@<>()[\]{}"'`,;:=|\\/]/
/** A name of a computer, or its number: `name@4.17.21` is a version. */
const MAIL_HOST = /(?:[A-Za-z0-9-]+\.)+(?:[a-z]{2,24}|[A-Z]{2,24}|[A-Z][a-z]{1,23})(?![\w-])|\d{1,3}(?:\.\d{1,3}){3}(?![\w.])/y
/** Names kept free for examples and tests: nobody has an address there. */
const NOBODYS_HOST = /(?:^|\.)example\.(?:com|org)$|\.(?:test|invalid)$/i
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
    if (!host || line.slice(from, sign) === 'git') continue
    taken = sign + 1 + host[0].length
    if (!NOBODYS_HOST.test(host[0])) yield { from, to: taken }
  }
}

// ------------------------------------------------------------------------ values with a secret's name

/** A name filled in later, a mask, or nothing. Never a form that can hold a value of its own, as `${NAME:-value}` can. */
const STANDS_FOR_ONE = /^(?:…+|\.{3,}|\*+|•+|x{3,}|\[redacted\]|<[\w .-]+>|\$\{\{\s*[\w.-]+\s*\}\}|\{\{\s*[\w.-]+\s*\}\}|\$\{[\w.]+\}|\$[A-Za-z_]\w*|%\w+%|null|none|nil|undefined|true|false|~)$/i
const SCHEME = /^(?:bearer|basic|token|digest)\b\s*/i
/** This short, a value is a test's or a sample's, and no secret worth the name. */
const TOO_SHORT = 3
const saysNothing = (value: string): boolean => {
  const rest = value.trim().replace(SCHEME, '')
  return value.length <= TOO_SHORT || rest === '' || STANDS_FOR_ONE.test(rest)
}
/** A bare word of a program that is a name: of a type, a constant, or a field of something. */
const IS_NAME = /^(?:[A-Z][a-z]+\d+[A-Z][A-Za-z]*|[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+|[A-Za-z_$][\w$]*(?:(?:\?\.|\.|::|->)#?[A-Za-z_$][\w$]*)+)$/
/** What a value is read or made with, never the value. */
const HOW = /^(?:hex|base64(?:url)?|utf-?8|ascii|latin1|md5|sha-?\d{1,3}|[ehpr]s\d{3})$/i
const TYPE = /^(?:string|number|boolean|bool|any|unknown|never|object|bigint|symbol|void|null|undefined|nil|none|true|false|str|bytes|int|float|char|text|self|[A-Z]\w*)$/
const BARE = /[^\s,;"'`()[\]{}<>]+/y
const COMMENT = /(?:^|\s)(?:\/\/|#\s|\/\*|--\s|<!--)|^\s*\*\s/g

/** The notes in a line. One that closes on it ends there, and code goes on after it. */
const notesIn = (line: string): Span[] => {
  const notes: Span[] = []
  let past = 0
  for (const { 0: sign, index } of line.matchAll(COMMENT)) {
    if (index < past) continue
    const close = sign.endsWith('<!--') ? '-->' : sign.trim().endsWith('*') ? '*/' : ''
    const end = close ? line.indexOf(close, index + sign.length) : -1
    notes.push({ from: index, to: end < 0 ? line.length : index + sign.length + line.slice(index + sign.length, end).trimEnd().length })
    if (end < 0) break
    past = end + close.length
  }
  return notes
}

const withoutNote = (line: string): string => { const note = notesIn(line).at(-1); return note?.to === line.length ? line.slice(0, note.from) : line }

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

const ALONE = /^\s*$/
const ALONE_IN_A_LIST = /^\s*,?\s*$/

/** Before `token`, a word that says how many there are, or which of a model's own one is. */
const COUNTED = /^(?:max|min|per|num|n|count|total|first|last|next|prev|previous|start|end|eos|bos|pad|unk|sep|cls|mask)$/
/**
 * Whether a number under a secret's name is the secret. `token` counts as well: a name that ends in it is the token's own
 * (`accessToken`), and one with another word after it (`tokenCount`, `token_limit`) or a counting one before it
 * (`max_token`, `costPerToken`) says how many. Any other secret's name in it (`tokenPassword`) decides.
 */
const numberIsSecret = (name: string): boolean => {
  const words = name.replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2').replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean), at = words.lastIndexOf('token')
  if (at < 0) return !/token/i.test(name)
  return phoneSecretName(words.filter(word => word !== 'token').join('_')) || (words.slice(at + 1).every(word => word === 'value') && !words.slice(0, at).some(word => COUNTED.test(word)))
}

/**
 * The secrets in a program's own words after a secret's name: what is written out as a string or a number, up to where
 * the statement, the argument or the code itself (`end`) ends. Names, calls and types stay, so a person sees what the
 * program does. `alone` is what may follow a bare word that is the value itself: nothing more on the line, where one is
 * set as a shell or a settings file sets it (`name=value`, `name: value`), as such a file's text in a program does.
 */
const writtenOut = (line: string, from: number, end: number, name: string, alone: RegExp | null, spans: Span[]): number => {
  const numbers = numberIsSecret(name), ofToken = /token/i.test(name)
  let depth = 0, at = from
  if (alone) {
    BARE.lastIndex = from
    const word = BARE.exec(line)?.[0]
    if (word && alone.test(line.slice(from + word.length, from + word.length + 80)) && !IS_NAME.test(word) && !TYPE.test(word) && !saysNothing(word) && (numbers || !/^[\d_.]+$/.test(word))) {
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
    // In a call after a token's name, a number says how the token is got: `getToken({ ttl: 86400 })`.
    const says = /^[\d_.]+$/.test(word) ? word.length > 3 && numbers && (!ofToken || (depth === 0 && !word.includes('.'))) : word.length > 5 && /\d/.test(word)
    if (says && !called && !IS_NAME.test(word)) spans.push({ from: at, to: next })
    at = next
  }
  return at
}

const namedSpans = (line: string, program: boolean): Span[] => {
  const spans: Span[] = []
  const inString = stringAt(line), notes = notesIn(line)
  // A note that closes on its line is passed over: code goes on after it.
  const last = notes.at(-1), code = last?.to === line.length ? last.from : line.length
  let done = 0, closed = -1, note = 0
  for (const { index, prefix } of assignmentKeys(line)) {
    if (index < done) continue
    const name = prefix.replace(AFTER_NAME, '')
    // A line break written out right before the name reads as its first letter.
    const names = line[index - 1] === '\\' && /^[nrt]./i.test(name) ? [name, name.slice(1)] : [name]
    const cookie = names.some(one => COOKIE_HEADER.test(one))
    if (!cookie && !names.some(phoneSecretName)) continue
    const from = index + prefix.length
    // `type Token = …` lists what one can be, and says no value.
    if (program && /\btype\s+$/.test(line.slice(Math.max(0, index - 8), index))) continue
    const open = inString(index), quoted = open !== '' && prefix[name.length] !== open
    while (notes[note] && notes[note]!.to <= index) note++
    const inNote = !!notes[note] && notes[note]!.from <= index
    // One string can say many names, and its end is looked for once.
    if (quoted && closed < from) closed = closes(line, from, open)
    const end = quoted ? closed : inNote ? notes[note]!.to : line.length
    // `token => fetch(url)` is a function of one, and `'token' => 'x'` gives one its value: what is written out is hidden in both.
    if (/=[ \t]*$/.test(prefix) && line[from] === '>') {
      const value = from + 1 + /^[ \t]*/.exec(line.slice(from + 1))![0].length
      done = writtenOut(line, value, quoted || inNote ? end : code, name, program ? null : ALONE_IN_A_LIST, spans)
      continue
    }
    if (program && !quoted && !inNote) { done = writtenOut(line, from, code, name, /[^\s]=$|:[ \t]*$/.test(prefix) ? ALONE : null, spans); continue }
    const text = line.slice(from, end), bare = text.trim().replace(/[,;]$/, '')
    // Nothing here but where a list or a group begins, or the end of a string that a value may follow.
    if (/^(?:[[{(|>][-+]?)?$/.test(bare)) { done = quoted && program ? writtenOut(line, end + 1, inNote ? notes[note]!.to : code, name, null, spans) : end; continue }
    if (saysNothing(bare.replace(/^(["'])(.*)\1$/, '$2'))) { done = end; continue }
    const length = secretValueLength(prefix, text, cookie), quote = !cookie && /^(["'])/.exec(text)?.[1]
    const inside = quote && length > 1 && text[length - 1] === quote ? 1 : 0
    if (length - 2 * inside > TOO_SHORT) spans.push({ from: from + inside, to: from + length - inside })
    done = from + length
  }
  return spans
}

/** The secret's name a line of a program ends right after, with its sign and at most a type between (`const key: string =`): its value is on the next line. */
const leftOpen = (line: string): string => {
  const code = withoutNote(line).trimEnd()
  if (!/[=:]$/.test(code)) return ''
  for (const { index, prefix } of assignmentKeys(code)) {
    const name = prefix.replace(AFTER_NAME, '')
    if ((phoneSecretName(name) || COOKIE_HEADER.test(name)) && !/\b(?:type|class)\s+$/.test(code.slice(Math.max(0, index - 8), index)) &&
      /^(?:[\w\s.<>|&?[\]]*=)?=*$/.test(code.slice(index + prefix.length))) return name
  }
  return ''
}
/** For each line of a hunk that begins with a string, the name left open on the line before it, in the file as it was or as it will be. */
const namesAbove = (lines: readonly string[], kinds: readonly PhoneDiffLine['kind'][]): string[] => {
  const open = lines.map(leftOpen), above = lines.map(() => '')
  for (const other of ['add', 'remove']) {
    let before = ''
    lines.forEach((line, at) => {
      if (kinds[at] === other) return
      if (before && /^\s*["'`]/.test(line)) above[at] = before
      before = open[at]!
    })
  }
  return above
}

// ------------------------------------------------------------------------ a program's own words, for the general screen

/** Words a program puts between two others. Any other two side by side are a person's words, or a value of several. */
const BETWEEN = /^(?:await|async|new|try|yield|return|typeof|void|not|and|or|if|else|unless|for|in|of|is|as|instanceof|satisfies|function|func|fn|lambda|const|let|var|val|mut)$/
/** The most lines one statement is followed over, the longest line that is read for it, and how many times over a hunk may be read in all. */
const STATEMENT_LINES = 40, READ_LINE = 2_000, TIMES_OVER = 60
/** A line that goes on with the statement above it. */
const GOES_ON = /^\s*(?:[?:.|&+]|\/(?![/*]))/

/** The words of the statement or argument at `from`, its strings left out, and whether it goes on after `text`. */
const statement = (text: string, from: number): { readonly words: string; readonly open: boolean; readonly inString: boolean } => {
  let words = '', depth = 0
  for (let at = from; at < text.length; at++) {
    const char = text[at]!
    if (char === '"' || char === "'" || char === '`') {
      const end = closes(text, at + 1, char)
      if (end >= text.length) return { words, open: true, inString: true }
      words += '""'
      at = end
      continue
    }
    if ('([{'.includes(char)) depth++
    else if ((')]}'.includes(char) && --depth < 0) || ((char === ',' || char === ';') && depth === 0)) return { words, open: false, inString: false }
    words += char
  }
  return { words, open: depth > 0 || /(?:^|[=(:?&|+.<]|\b(?:await|new))\s*$/.test(words), inString: false }
}

/**
 * A file's lines for the general screen, which goes by a secret's name and its sign alone. Where what follows is a
 * program's own words (`token = await getToken()`), or stands for a value (`TOKEN=$TOKEN`), that sign is taken out.
 * Nothing else is touched: a value written out, on a later line of the statement too, keeps its sign, and so does
 * whatever this is not sure of.
 */
export const withoutLookups = (path: string, lines: readonly string[]): string[] => {
  const program = PROGRAM.test(path)
  let room = Math.min(4_000_000, TIMES_OVER * lines.reduce((sum, line) => sum + line.length + 1, 0))
  const looksUp = (at: number, index: number, from: number): boolean => {
    const line = lines[at]!
    if ((room -= line.length * 4) < 0) return false
    const open = stringAt(line)(index)
    let value = from
    if (open) {
      // In a string only what it is put together from says nothing: `?token=${token}`, or `'?token=' + token`.
      const end = closes(line, from, open)
      if (end >= line.length || /["'`]/.test(line[end + 1] ?? '')) return false
      if (end > from) return line.startsWith('${', from) && !namedSpans(line, program).some(span => span.from >= from)
      value = end + 1
    } else if (notesIn(line).some(note => note.from <= index && index < note.to)) return false
    let text = program ? withoutNote(line) : line, read = statement(text, value)
    for (let next = at + 1; program && next < lines.length && (read.open || GOES_ON.test(lines[next]!)); next++) {
      if (next - at > STATEMENT_LINES || lines[next]!.length > READ_LINE || (room -= text.length + lines[next]!.length) < 0) return false
      text += ` ${withoutNote(lines[next]!).trim()}`
      read = statement(text, value)
    }
    // A settings file has no statement that goes on. One that seems to is not read.
    if (!program && (read.open || GOES_ON.test(lines[at + 1] ?? ''))) return false
    const words = read.words.trim()
    return words !== '' && !read.inString && !/(?<!\.)#|\/[/*]|[@~^%\\]|\w-\w/.test(words) &&
      ![...words.matchAll(/([\w$]+)[ \t]+(?=([\w$]+))/g)].some(([, one, two]) => !BETWEEN.test(one!) && !BETWEEN.test(two!)) &&
      !namedSpans(text, program).some(span => span.from >= index)
  }
  return lines.map((line, at) => {
    if (line.length > READ_LINE) return line
    let shown = line
    for (const { index, prefix } of assignmentKeys(line)) {
      // A program's `authorization: header` is read as well; in a settings file what stands there is the value.
      const sign = (program ? /[=:][ \t]*$/ : /=[ \t]*$/).exec(prefix), name = prefix.replace(AFTER_NAME, '')
      if (!sign || !(phoneSecretName(name) || COOKIE_HEADER.test(name))) continue
      // `===` and `=>` are one sign.
      const start = index + sign.index, to = start + /^(?:[=>]+|:)/.exec(line.slice(start))![0].length
      if (looksUp(at, index, Math.max(to, index + prefix.length))) shown = `${shown.slice(0, start)}${' '.repeat(to - start)}${shown.slice(to)}`
    }
    return shown
  })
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

/** Whether a name stands in a folder of this computer: its first one (`/`), where a Linux keeps the homes (`/home`), or a drive's (`C:`). */
export type ThisComputer = (folder: string, name: string) => boolean
const LISTED_FOR = 60_000
const sameName = (name: string): string => name.normalize('NFC').toLowerCase()

/**
 * What stands in the first folders of this computer, listed at most once a minute, whoever asks and for how many paths:
 * this runs on the desk's own thread. What cannot be listed, or would be slow to, is taken for one that is there.
 */
export const thisComputer = ({ list = readdirSync, home = homedir(), platform = process.platform, now = () => performance.now() }: {
  readonly list?: (folder: string) => readonly string[]; readonly home?: string; readonly platform?: NodeJS.Platform; readonly now?: () => number
} = {}): ThisComputer => {
  const listed = new Map<string, { readonly at: number; readonly names: ReadonlySet<string> | null }>()
  const namesIn = (folder: string): ReadonlySet<string> | null => {
    const known = listed.get(folder)
    if (known && now() - known.at < LISTED_FOR) return known.names
    let names: ReadonlySet<string> | null = null
    try { names = new Set(list(folder).map(sameName)) } catch (error) { if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') names = new Set() }
    listed.set(folder, { at: now(), names })
    return names
  }
  return (folder, name) => {
    // A Mac answers for `/home` by looking on the network, for each name, and keeps nobody's folder there.
    if (folder === '/home' && platform === 'darwin' && !home.startsWith('/home/')) return false
    if (folder.endsWith(':')) {
      if (platform !== 'win32') return false
      // Another drive can be on the network too.
      if (sameName(folder) !== sameName(home.slice(0, 2))) return true
    }
    return namesIn(folder.endsWith(':') ? `${folder}\\` : folder)?.has(sameName(name)) ?? true
  }
}
const THIS_COMPUTER = thisComputer()

const pathSpans = (folder: string, here: ThisComputer): ((line: string) => Span[]) => {
  const inside = folder ? folderPattern(folder) : null
  const homes = [...new Set([homedir(), homeOf(folder)].filter((one): one is string => !!one))].flatMap(home => folderPattern(home) ?? [])
  const project = inside ? new RegExp(inside, 'gi') : null
  const home = homes.length ? new RegExp(homes.join('|'), 'gi') : null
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
      if (!covered(index) && (under === 'Users' || here('/home', name!) || line.startsWith('/.', index + found.length))) spans.push(upToName(line, index, index + found.length))
    }
    for (const { 0: found, index } of line.matchAll(TEMP_FOLDER)) if (!covered(index)) spans.push(upToName(line, index, index + found.length))
    for (const { 0: found, 1: drive, 2: name, index } of line.matchAll(ROOTED)) {
      if (SYSTEM.has(name!.toLowerCase()) || /^(?:users|home|\.+)$/i.test(name!) || covered(index)) continue
      if (here(drive ?? '/', name!)) spans.push(upToName(line, index, index + found.length))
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

/** The name a settings file sets by the lines under it: `token: |`. */
const BLOCK_OPENS = /^\s*(?:-\s+)*["']?([\w.-]+)["']?\s*:\s+(?:!\S+\s+)?[|>][-+\d]{0,2}\s*(?:#.*)?$/
/** For each line of a hunk, whether it is of such a value whose name is a secret's: every line further in than the name, up to one that is not. */
const inBlock = (lines: readonly string[]): boolean[] => {
  let under = -1
  return lines.map(line => {
    const deep = line.search(/\S/)
    if (under >= 0 && (deep < 0 || deep > under)) return deep >= 0 && !STANDS_FOR_ONE.test(line.trim())
    const name = BLOCK_OPENS.exec(line)?.[1]
    under = name && phoneSecretName(name) ? /^\s*(?:-\s+)*/.exec(line)![0].length : -1
    return false
  })
}

export interface CodeLine { readonly text: string; readonly hidden: boolean; readonly cut: boolean }

/** A character nobody sees, or that turns the order of the ones around it. One that joins two pictures into one is seen. */
const UNSEEN = /[\u200B\u200C\u200E\u200F\u202A-\u202E\u2060-\u2069\uFEFF]|\u200D(?!\p{Extended_Pictographic})|(?<!\p{Extended_Pictographic}[\uFE0F\u{1F3FB}-\u{1F3FF}]{0,2})\u200D/gu
const byNumber = (char: string): string => `‹U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}›`

/** The same in one line about a request, where a line break or a control character would make it read as two. */
const UNSEEN_IN_A_LINE = new RegExp(String.raw`${UNSEEN.source}|[\p{Cc}\p{Zl}\p{Zp}]|(?!\u200D)\p{Cf}`, 'gu')
export const unseenByNumber = (line: string): string => line.replace(UNSEEN_IN_A_LINE, byNumber)
export const withoutUnseen = (line: string): string => line.replace(UNSEEN_IN_A_LINE, '')

/** How the lines of one file in one folder are shown. `here` says whether a path's first folder is one of this computer. */
export const codeLines = (path: string, folder: string, here: ThisComputer = THIS_COMPUTER): ((lines: readonly string[], kinds?: readonly PhoneDiffLine['kind'][]) => CodeLine[]) => {
  const program = PROGRAM.test(path), paths = pathSpans(folder, here)
  const kept = (line: string, above: string): Span[] => {
    const signIns = line.includes('@') ? signInSpans(line) : [], under: Span[] = []
    if (above) writtenOut(line, line.search(/\S/), withoutNote(line).length, above, null, under)
    return [...under, ...keySpans(line), ...signIns, ...addressSpans(line, signIns), ...(line.includes(':') ? invitationSpans(line) : []), ...namedSpans(line, program), ...paths(line)].filter(span => span.to > span.from)
  }
  const clean = (line: string, above = ''): CodeLine => {
    const spans = kept(line, above), unseen = [...line.matchAll(UNSEEN)]
    if (unseen.length) {
      // A name or a key with such a character in it is read without it as well.
      const places: number[] = []
      let next = 0
      for (let at = 0; at < line.length; at++) if (unseen[next]?.index === at) next++; else places.push(at)
      for (const { from, to } of kept(line.replace(UNSEEN, ''), above)) spans.push({ from: places[from]!, to: places[to - 1]! + 1 })
      for (const { 0: char, index } of unseen) spans.push({ from: index, to: index + 1, mark: byNumber(char) })
    }
    spans.sort((a, b) => a.from - b.from || b.to - a.to)
    let text = '', at = 0, hiding = false
    // Where a cut may not fall: a mark is shown whole or not at all.
    const marks: Span[] = []
    for (const { from, to, mark = HIDDEN_HERE } of spans) {
      if (to <= at) continue
      // Two that touch are one.
      if (!hiding || from > at || mark !== HIDDEN_HERE) {
        text += line.slice(at, from)
        marks.push({ from: text.length, to: text.length + mark.length })
        text += mark
      }
      hiding = mark === HIDDEN_HERE
      at = to
    }
    text += line.slice(at)
    if (text.length <= LINE_LIMIT) return { text, hidden: marks.length > 0, cut: false }
    let end = LINE_LIMIT - LINE_GOES_ON.length
    end = marks.find(mark => mark.from < end && mark.to > end)?.from ?? end
    if (/[\uD800-\uDBFF]/.test(text[end - 1] ?? '')) end--
    return { text: text.slice(0, end) + LINE_GOES_ON, hidden: marks.length > 0, cut: true }
  }
  return (lines, kinds = []) => {
    const bare = lines.map(line => line.replace(UNSEEN, '')), keys = inKey(bare), blocks = program ? [] : inBlock(bare), above = program ? namesAbove(bare, kinds) : []
    return lines.map((line, index) => keys[index] && line.trim() ? { text: HIDDEN_HERE, hidden: true, cut: false }
      : blocks[index] ? { text: `${/^\s*/.exec(line)![0]}${HIDDEN_HERE}`, hidden: true, cut: false } : clean(line, above[index]))
  }
}
