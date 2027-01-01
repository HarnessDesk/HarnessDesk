import { lstatSync } from 'node:fs'
import { homedir } from 'node:os'
import type { LeadSettingsChange } from '@harnessdesk/protocol'
import { LEAD_SETTINGS_PROPOSAL_LIMITS } from '@harnessdesk/protocol'
import { parser, Table } from '@lezer/markdown'
import { basename, isAbsolute, relative, resolve, win32 } from 'node:path'
import { goesOn, halfOpens, namesThing, opensDoor, plainLink, plainPart, readablePlace, readsAsWords, spacedPlace, withMarks, withWritten, WRITTEN, type ReadingFolders } from './phone-reading.js'

/**
 * What may leave the desk for a paired phone, one rule per kind of text. A phone is the person's own device but a
 * small one that is lost more often than a computer, so everything here errs toward showing less: a path on this
 * machine, an address, a key-shaped string and the arguments of a command are replaced rather than trusted.
 *
 * The rules are a best effort on prose. The fields built from the desk's own records (a project's folder name, an
 * agent's name, an id) are not run through them; they are built to hold nothing risky in the first place.
 */

const TITLE_LIMIT = 120
/** Any other text: a note, a brief the desk wrote, and what the Lead reads of a conversation. */
export const TEXT_LIMIT = 4000
/** What a person said and what an agent answered, in their conversation: as much as a phone may send in one message. */
export const THREAD_TEXT_LIMIT = 32_000

/** One character of an address, on either side of its `@`. */
const ADDRESS_CHAR = /[^\s@<>()"']/
const URL_WITH_REST = /\bhttps?:\/\/[^\s<>"'`)\]/?#]+[/?#][^\s<>"'`)\]]*/g
// Require nonempty segments, and exclude regex syntax. URLs and regex literals are protected tokens below. A path
// begins a token: a slash glued to a word, a glob's `*`, a closing bracket (`${root}/src`) or a `.` or `..` that
// opens its own token continues a relative path, and rewriting it would show code that is not what the agent wrote.
// A full stop glued to a path (`file.txt./home/…`) does not make it relative.
const PATH = /(?<![\w:/*)\]}])(?<!(?:^|[\s"'`(\[{<>=,;|&/])\.{1,2})(?:[A-Za-z]:\\[^\s"'`)<>{}\[\]\\/]+(?:\\[^\s"'`)<>{}\[\]\\/]+)+|~\/[^\s"'`)<>{}\[\]\\/]+(?:\/[^\s"'`)<>{}\[\]\\/]+)*|\/(?:[^\s"'`)<>{}\[\]\\/]+\/)+[^\s"'`)<>{}\[\]\\/]+)/g
const REGEX = /(?<![\w/])\/(?:\\.|[^\\/\r\n])+\/[dgimsuvy]*(?=[\s,);.\]}]|$)/g
const REGEX_LITERAL = new RegExp(`^(?:${REGEX.source})$`, 'i')
const ABSOLUTE_PATH = new RegExp(`^(?:${PATH.source})$`, 'i')
/** What stands between a name and its value: quotes, escapes, white space real or written out, and the separator. */
const AFTER_NAME = new RegExp(String.raw`(?:\\+[tnr]|[\\"' \t])*[:=][ \t]*$`)
/** A value read whole: a string in quotes that closes, or a plain run with no quote in it. */
const QUOTED_VALUE = /^(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/
const PLAIN_VALUE = /^[^\s,;"'<>)}\]]+/
/**
 * What may follow a value for it to have been read whole: the end of its line, or the punctuation that separates one
 * value from the next. Never a space: `Bearer abc`, `my secret phrase` and `"a" "b"` all go on after one, and what
 * goes on is hidden with it.
 */
const AFTER_QUOTED = /^(?:$|[\r\n,;)}\]>])/
/** A plain run may also stop at the quote that closes a string the whole assignment sits in, itself at such a boundary. */
const AFTER_PLAIN = /^(?:$|[\r\n,;)}\]>]|["'](?:$|[\r\n,;)}\]>]))/
const REST_OF_LINE = /^[^\r\n]*/
/**
 * The mark this cleaning leaves, where a whole value stood: at the end of its line or before a separator. Cleaning a
 * cleaned line again then changes nothing, and a mark with more words after it is treated as any other value is.
 */
const ALREADY_HIDDEN = /^[…\uFDD0](?=$|[\r\n,;)}\]>]|["'](?:$|[\r\n,;)}\]>]))/

/** What an account or a wallet is restored with, by name. It is made of words, so its name is all that tells it from them. */
const PHRASE_NAME = '(?:recovery|seed|back-?up|wallet|pass)[ _-]?phrases?|(?:recovery|seed|back-?up)[ _-]?words|recovery[ _-]?(?:codes?|keys?)|mnemonic'
const SECRET_NAME = new RegExp(`(?:^|[_-])(?:password|passwd|pass|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|authorization|bearer|credentials?)(?:[_-]|$)|(?:${PHRASE_NAME})$`, 'i')
// Short codes deserve the same treatment as keys. Keep ordinary fields such as exitCode and publicKey readable.
const SIGN_IN_NAME = /(?:^|_)(?:otp|totp|(?:pairing|invite|device|user|verification|one_?time|recovery|auth)_?code|code_?verifier|push_?key)(?:_|$)/i

// A structured key can contain punctuation where the assignment scanner starts a new word, as in db.password.
export const phoneSecretName = (name: string): boolean => {
  const key = name.replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2').replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[^a-zA-Z0-9]+/g, '_')
  return SECRET_NAME.test(key) || SIGN_IN_NAME.test(key)
}

/** `Cookie:` and `Set-Cookie:`, whose value is a list of pairs in whatever quoting its printer used. */
const COOKIE_HEADER = /^(?:set-)?cookie$/i

/**
 * How much of what follows a secret's name is its value. The rule is turned towards hiding: two shapes are read whole,
 * and anything else takes the rest of its line. Losing the end of a line is nothing; sending the part of a value that
 * a pattern did not foresee is the fault this exists to prevent.
 *
 *  - A cookie, by any spelling of its header or key: the rest of the line. Its value is a list, quoted or not.
 *  - A string in quotes that closes, at the end of its line or before a separator: that string.
 *  - After `=`, a plain run with no quote or space in it, at the end of its line or before a separator: that run.
 *  - After `:`, a value is a header's or a mapping's and runs to the end of its line: `Token abc`, `Digest a="b"`.
 *  - Everything else (a quote that never closes, a run that goes on into a quote, a value with more words after it,
 *    as `Bearer abc` has): the rest of the line.
 */
const secretValueLength = (prefix: string, rest: string, cookie: boolean): number => {
  const line = REST_OF_LINE.exec(rest)![0].length
  if (cookie) return line
  if (ALREADY_HIDDEN.test(rest)) return 1
  const whole = (match: RegExpExecArray | null, after: RegExp): number | null => match && after.test(rest.slice(match[0].length, match[0].length + 2)) ? match[0].length : null
  const quoted = QUOTED_VALUE.exec(rest)
  if (quoted) {
    // A string in quotes may run over several lines. It is hidden to its closing quote, and, where something other
    // than a separator follows that, on to the end of the line it closes on.
    const closed = quoted[0].length
    return whole(quoted, AFTER_QUOTED) ?? closed + REST_OF_LINE.exec(rest.slice(closed))![0].length
  }
  if (/:[ \t]*$/.test(prefix)) return line
  return whole(PLAIN_VALUE.exec(rest), AFTER_PLAIN) ?? line
}

interface TextRange { readonly from: number; readonly to: number }
type Edit = (from: number, to: number, size: number) => void

/** What a pass over a text counts: the characters it looked at. A test holds each pass to a few looks a character. */
type Work = { steps: number }

const isLetter = (code: number): boolean => (code >= 97 && code <= 122) || (code >= 65 && code <= 90)
const isDigit = (code: number): boolean => code >= 48 && code <= 57
/** A character of a word, as `\b` counts one. */
const isWord = (code: number): boolean => isLetter(code) || isDigit(code) || code === 95
const isNameChar = (code: number): boolean => isWord(code) || code === 45
const isSchemeChar = (code: number): boolean => isLetter(code) || isDigit(code) || code === 43 || code === 45 || code === 46
const isBlank = (code: number): boolean => code === 32 || code === 9
const isSpace = (text: string, at: number): boolean => {
  const code = text.charCodeAt(at)
  return code <= 32 ? code === 32 || (code >= 9 && code <= 13) : code >= 128 && /\s/.test(text[at]!)
}
/** A word begins here with a letter: where a name or a scheme may start. */
const startsWord = (text: string, at: number): boolean => isLetter(text.charCodeAt(at)) && (at === 0 || !isWord(text.charCodeAt(at - 1)))

/**
 * The names a text assigns to: a word, then `=` or `:`, with what may stand between them (` key`, a closing quote at
 * any depth of escaping, white space as it is or written out). The quote may be escaped once or more, as in JSON
 * printed inside a string by a log or a test reporter, and the white space may be written out (`\t`, `\n`, `\r`) at
 * the same depth. `prefix` runs from the name through the sign and the blanks after it.
 *
 * This was one pattern (the shape is in the test, which holds this reading to it). A pattern begins again at every
 * word of a run such as `a-a-a-…` or `\n\n\n…` and reads to the run's end each time, so its work grew with the square
 * of the run. Read by hand it is one pass: every word of one run of name characters is followed by the same thing, so
 * only the first is tried, and a stretch of written-out white space that was read once is not read again for the
 * names that begin inside it.
 */
export const assignmentKeys = function* (text: string, work?: Work): Generator<{ index: number; prefix: string }> {
  const size = text.length
  const code = (at: number): number => { if (work) work.steps += 1; return text.charCodeAt(at) }
  // The last stretch of white space, as it is or written out (`\t`, `\\n`), that was read to its end.
  let spaceFrom = -1, spaceTo = -1
  const afterSpace = (from: number): number => {
    // A name that begins inside the stretch begins at a written-out letter, so what follows it is the stretch's rest.
    if (from >= spaceFrom && from <= spaceTo) return spaceTo
    let at = from
    for (;;) {
      if (at < size && isBlank(code(at))) { at += 1; continue }
      let slashes = at
      while (slashes < size && code(slashes) === 92) slashes += 1
      const letter = slashes > at && slashes < size ? text.charCodeAt(slashes) | 32 : 0
      if (letter !== 116 && letter !== 110 && letter !== 114) break
      at = slashes + 1
    }
    spaceFrom = from; spaceTo = at
    return at
  }
  /** Where the prefix of a name that ends at `end` ends, or -1 when no `=` or `:` follows it. */
  const signAfter = (end: number): number => {
    let at = end
    // ` key`, as in `api key`.
    let blanks = at
    while (blanks < size && isBlank(code(blanks))) blanks += 1
    if (blanks > at && (text.charCodeAt(blanks) | 32) === 107 && (text.charCodeAt(blanks + 1) | 32) === 101 && (text.charCodeAt(blanks + 2) | 32) === 121) at = blanks + 3
    // The name's closing quote, escaped as deep as it is.
    let slashes = at
    while (slashes < size && code(slashes) === 92) slashes += 1
    if (slashes < size && (text.charCodeAt(slashes) === 34 || text.charCodeAt(slashes) === 39)) at = slashes + 1
    at = afterSpace(at)
    const sign = at < size ? text.charCodeAt(at) : 0
    // `=`, or a `:` that is not a link's (`://`).
    if (sign !== 61 && !(sign === 58 && !(text.charCodeAt(at + 1) === 47 && text.charCodeAt(at + 2) === 47))) return -1
    at += 1
    while (at < size && isBlank(code(at))) at += 1
    return at
  }
  for (let at = 0; at < size;) {
    code(at)
    if (!startsWord(text, at)) { at += 1; continue }
    let end = at + 1
    while (end < size && isNameChar(code(end))) end += 1
    const to = signAfter(end)
    // No sign after this run of name characters: none of its later words has one either.
    if (to < 0) { at = end; continue }
    yield { index: at, prefix: text.slice(at, to) }
    at = to
  }
}

/**
 * The next scheme of a link at or after `from`: a word that begins with a letter, runs on in letters, digits, `+`,
 * `.` and `-`, and ends at `://`. Found from each `://` backwards, so a long run with no `://` after it costs one
 * search and not one for every word in it. `start` is the scheme's first character, `rest` what follows `://`.
 */
const nextScheme = (text: string, from: number, work?: Work): { readonly start: number; readonly rest: number } | null => {
  for (let after = from;;) {
    const colon = text.indexOf('://', after)
    if (colon < 0) return null
    let run = colon
    while (run > after && isSchemeChar(text.charCodeAt(run - 1))) { run -= 1; if (work) work.steps += 1 }
    // The first word of the run that begins with a letter: every later one would end at the same `://`.
    for (let start = run; start < colon; start += 1) {
      if (work) work.steps += 1
      if (startsWord(text, start)) return { start, rest: colon + 3 }
    }
    after = colon + 3
  }
}

const LINK_END = new Set(['<', '>', '"', "'", '`', ')', ']'])
/** The next link at or after `from`: a scheme, `://`, and what follows up to white space or a closing mark. */
const nextLink = (text: string, from: number, work?: Work): { readonly index: number; readonly token: string } | null => {
  for (let after = from;;) {
    const scheme = nextScheme(text, after, work)
    if (!scheme) return null
    let end = scheme.rest
    while (end < text.length && !isSpace(text, end) && !LINK_END.has(text[end]!)) { end += 1; if (work) work.steps += 1 }
    if (end > scheme.rest) return { index: scheme.start, token: text.slice(scheme.start, end) }
    // Nothing after `://`: no word of that scheme makes a link.
    after = scheme.rest
  }
}

const OTHER_TOKEN = new RegExp(`${REGEX.source}|${PATH.source}`, 'gi')
const IN_PATH = '[^\\s"\'`)<>{}\\[\\]\\\\/]+'
/**
 * Where somebody only reads, a place under one of `folders` or in a home folder is looked for after a `:` or the marks
 * of bold words too, one with a drive's letter and slashes, one on another computer (`\\\\server\\share\\a`), and one
 * written for a link (`%2FUsers%2F…`). What is cleaned already (`…/a/b.ts`) is none.
 */
const readTokens = (folders: readonly string[]): RegExp => new RegExp(`${REGEX.source}|(?<![…›${WRITTEN}])${PATH.source}|(?<=[:*])(?=${['/(?:Users|home)/[^\\s/]+', ...folders.map(folder => folder.replace(/[^\w/]/g, '\\$&'))].join('/|')}/)\\/(?:${IN_PATH}\\/)+${IN_PATH}|(?<![\\w:/])[A-Za-z]:\\/(?:${IN_PATH}\\/)+${IN_PATH}|(?<!\\w)%2F(?:Users|home)%2F${IN_PATH}|(?<![\\w\\\\:])\\\\\\\\[\\w.$-]+\\\\(?:${IN_PATH}\\\\)+${IN_PATH}`, 'gi')
/**
 * The links, regular expressions and paths of a text, in the order they stand: at each place the first of the three
 * that fits, a link before the others. Links are read by `nextLink`; the other two are still one pattern, which
 * begins only at a `/`, a `~` or a drive letter and does not read a long run twice.
 */
export const textTokens = function* (text: string, work?: Work, tokens: RegExp = OTHER_TOKEN): Generator<{ index: number; token: string }> {
  const others = new RegExp(tokens)
  let link = nextLink(text, 0, work)
  let other = others.exec(text)
  while (link || other) {
    const next = link && (!other || link.index <= other.index) ? link : { index: other!.index, token: other![0] }
    yield next
    const at = next.index + next.token.length
    if (link && link.index < at) link = nextLink(text, at, work)
    if (other && other.index < at) { others.lastIndex = at; other = others.exec(text) }
  }
}

/**
 * Takes the credentials out of links: `scheme://user:secret@host` keeps its scheme and reads `scheme://…@host`.
 * `edit` hears each change, as the places of other spans are kept in step by it.
 */
export const withoutUrlCredentials = (text: string, edit?: Edit, work?: Work): string => {
  let out = '', taken = 0
  // The run of characters with no white space in it that was last read to its end, and its last `@`: read once, however
  // many links stand in it.
  let runEnd = 0, runAt = -1
  /** Where who signs in ends when a `/` is in the password, which no link may hold and people type all the same. */
  const pastSlash = (rest: number, slash: number): number => {
    const colon = rest + text.slice(rest, slash).indexOf(':')
    // A name, then what may be no port: `host:8080/…` and `[::1]:8080/…` are places.
    if (colon <= rest || text[rest] === '[') return -1
    if (rest >= runEnd) {
      runAt = -1
      let at = rest
      for (; at < text.length && !isSpace(text, at) && !/["\\'<>`]/.test(text[at]!); at += 1) { if (text[at] === '@') runAt = at; if (work) work.steps += 1 }
      runEnd = at
    }
    if (runAt < slash) return -1
    // A host after the last `@`: a dot in it, a port, or this computer. `/@vite/client` is a path.
    const after = text.slice(runAt + 1, runAt + 260)
    const host = /^(?:localhost(?![\w.-])|[\w-]+(?:\.[\w-]+)+|[\w-]+(?=:\d))/.exec(after)?.[0]
    if (!host) return -1
    // Digits could be a port, so they are a password only before a host that names its own.
    return /^\d*$/.test(text.slice(colon + 1, slash)) && !/^:\d/.test(after.slice(host.length)) ? -1 : runAt
  }
  for (let after = 0;;) {
    const scheme = nextScheme(text, after, work)
    if (!scheme) break
    // Who signs in: everything up to an `@`, with no white space and no `/` in it.
    let end = scheme.rest
    while (end < text.length && text[end] !== '/' && text[end] !== '@' && !isSpace(text, end)) { end += 1; if (work) work.steps += 1 }
    if (text[end] === '/') { const at = pastSlash(scheme.rest, end); if (at >= 0) end = at }
    if (end === scheme.rest || text[end] !== '@') { after = scheme.rest; continue }
    out += `${text.slice(taken, scheme.rest)}…@`
    edit?.(scheme.start, end + 1, scheme.rest - scheme.start + 2)
    taken = after = end + 1
  }
  return taken ? out + text.slice(taken) : text
}

const withoutSecretValues = (text: string, edit?: Edit): string => {
  let at = 0, result = ''
  // Scan keys alone so an ordinary assignment cannot consume a later, nested secret.
  for (const match of assignmentKeys(text)) {
    if (match.index < at) continue
    const prefix = match.prefix
    const name = prefix.replace(AFTER_NAME, '')
    // A written-out line break or tab right before the name (`\nCookie:`, `\tpassword=`) reads as its first letter.
    // The name is tried without that letter too.
    const names = text[match.index - 1] === '\\' && /^[nrt]./i.test(name) ? [name, name.slice(1)] : [name]
    // A cookie header is a secret whole: every `name=value` pair in it, to the end of the header's value.
    const cookie = names.some(one => COOKIE_HEADER.test(one))
    if (!cookie && !names.some(phoneSecretName)) continue
    const from = match.index + prefix.length
    const length = secretValueLength(prefix, text.slice(from), cookie)
    if (length === 0) continue
    // What its author left out is not what this hides.
    result += text.slice(at, match.index) + prefix + (length === 1 && text[from] === WRITTEN ? WRITTEN : '…')
    at = from + length
    edit?.(from, at, 1)
  }
  return result + text.slice(at)
}

const KEY = /\b(?:sk|pk|rk|gsk|ghp|gho|ghs|ghu|ghr|github_pat|xox[abprs])[-_][A-Za-z0-9_-]{12,}/g
/** A cloud access key id and a signed web token: both shorter than a long run, and both a credential by their shape alone. */
const SHORT_KEY = /\bAKIA[A-Z0-9]{16}\b|\bAIza[A-Za-z0-9_-]{30,}|\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{16,}/g
const OAT02_KEY = /\b(?:sk-ant-oat0[12]-|oat02-)[A-Za-z0-9_-]{20,}\b/g
const LONG_RUN = /\b[A-Za-z0-9+/_=-]{40,}\b/g

/** Addresses and key-shaped strings, which no kind of text may carry out. */
const withoutKnownKeys = (text: string): string => text.replace(SHORT_KEY, '…').replace(KEY, '…').replace(OAT02_KEY, '…')
const withoutKeyShapes = (text: string): string => withoutKnownKeys(text).replace(LONG_RUN, '…')

// The label is read once and then asked what it names: two open runs around the words read a long label again from each of its letters.
const KEY_BLOCK = /-----BEGIN ([A-Z0-9 ]*)(?=-----)/g
/** The private keys of a text: where each opens, where the key begins, and where it ends, or -1 when it is cut off before that. */
const keyBlocks = function* (text: string): Generator<{ readonly index: number; readonly from: number; readonly end: number }> {
  let at = 0
  for (const { 0: open, 1: label, index } of text.matchAll(KEY_BLOCK)) {
    if (index < at || !label!.includes('PRIVATE KEY')) continue
    const from = index + open.length + 5, end = text.indexOf('-----END ', from)
    yield { index, from, end }
    if (end < 0) return
    at = end
  }
}
/** What stands inside a private key is a key, line by line. One written on a single line stays on it, as what hides the rest of a line counts on. */
const withoutKeyBlocks = (text: string): string => {
  let out = '', at = 0
  for (const { from, end } of keyBlocks(text)) if (end >= 0) {
    out += text.slice(at, from) + (text.slice(from, end).includes('\n') ? '\n…\n' : '…')
    at = end
  }
  return out + text.slice(at)
}

// The name, what may close it (a quote, a Markdown mark, a note in brackets) and the sign, where one follows.
const PHRASE = new RegExp(`(?:${PHRASE_NAME})(["'\\\\*_\`\\] \\t]*(?:\\([^()\\r\\n]{0,40}\\)[*_ \\t]*)?[:=：][ \\t]*)?`, 'gi')
/** A line that is only words, numbered or not, and no sentence: the lists such phrases are made from have no word of one or two letters. */
const isWordLine = (line: string): boolean => /[a-z]{3}/i.test(line) && /^(?:[A-Za-z \t,)_>*"'`|-]|\d[.:]?)+$/.test(line) && !/\b(?:[a-z]{1,2}|the|and|are|for|not)\b/i.test(line)
const RUN_CHAR = /[A-Za-z0-9+/_=-]/
const lineEnd = (text: string, from: number): number => { const end = text.indexOf('\n', from); return end < 0 ? text.length : end }
/** What somebody writes about recovery codes, and no code: words of a sentence, with one in it that no list of words has. */
const isSentence = (text: string): boolean => /^[A-Za-z][a-z']*(?:[,.;]? [A-Za-z][a-z']*){3,}[.!]?$/.test(text) && /\b(?:the|and|are|is|to|in|of|for|with)\b/.test(text)
/** Where the words stand that a name is over: past an empty line and the opening of a block of code, one each at most. */
const underName = (text: string, from: number): number => {
  let at = from
  for (const passed of [/^[ \t]*\r?$/, /^[ \t]*(?:`{3,}|~{3,})[\w-]{0,20}[ \t]*\r?$/]) if (at < text.length && passed.test(text.slice(at, Math.min(lineEnd(text, at), at + 60)))) at = lineEnd(text, at) + 1
  return at
}
/**
 * A recovery, seed or pass phrase is hidden by its name like any other secret, and with it the lines it goes on over or
 * stands on under its name, which may be a heading with no sign. Where the name is the end of a run that `keys` hides,
 * so is what stands before it. `read`: a sentence about recovery codes stays, for somebody who only reads.
 */
const withoutPhrases = (text: string, keys: (text: string) => string, edit?: Edit, read = false): string => {
  const line = (from: number): string => text.slice(from, lineEnd(text, from)).trimEnd()
  let out = '', at = 0
  for (const { 0: match, 1: sign, index } of text.matchAll(PHRASE)) {
    if (index < at) continue
    let from = index + match.length
    if (sign === undefined) {
      if (!/^[*_"'`# \t]{0,8}\r?\n/.test(text.slice(from, from + 10)) || !/(?:^|\n)[ \t#*_>-]*(?:(?:your|my|the) )?$/i.test(text.slice(Math.max(0, index - 24), index))) continue
      const to = underName(text, lineEnd(text, from) + 1)
      let last = to - 1
      while (last < text.length && isWordLine(line(last + 1))) last = lineEnd(text, last + 1)
      if ((text.slice(to, last).match(/[a-z]{3,}/gi)?.length ?? 0) < 6) continue
      out += `${text.slice(at, to)}…`
      edit?.(to, last, 1)
      at = last
      continue
    }
    if (read && /^recovery (?:code|key)/i.test(match) && isSentence(line(from))) continue
    let end = from + secretValueLength(match, text.slice(from), false)
    let words = /\S[ ,]+\S+[ ,]+\S/.test(line(from)) && isWordLine(line(from))
    // Nothing but marks beside the name: the phrase is the words under it, past an empty line at most.
    if (/^[*_"'`]*$/.test(line(from))) {
      from = underName(text, lineEnd(text, from) + 1)
      if (from >= text.length || !isWordLine(line(from))) continue
      words = true
      end = lineEnd(text, from)
    }
    while (words && end < text.length && isWordLine(line(end + 1))) end = lineEnd(text, end + 1)
    let start = index, stop = index + match.length
    while (start > at && RUN_CHAR.test(text[start - 1]!)) start--
    while (start < index && stop < text.length && RUN_CHAR.test(text[stop]!)) stop++
    const run = text.slice(start, stop)
    if (start < index && keys(run) !== run) {
      out += `${text.slice(at, start)}…`
      edit?.(start, index, 1)
      at = index
    }
    out += `${text.slice(at, from)}…`
    edit?.(from, end, 1)
    at = end
  }
  return out + text.slice(at)
}

/**
 * The parts of prose where every long run is a key: all from a private key on that is cut off before its end, and the
 * rest of a line that names a phrase without a sign (`my seed phrase is …`).
 */
const strictParts = (text: string): TextRange[] => {
  const parts: TextRange[] = []
  for (const { 0: match, 1: sign, index } of text.matchAll(PHRASE)) {
    const from = index + match.length
    if (sign === undefined && from >= (parts.at(-1)?.to ?? 0) && /[\s"'(]/.test(text[from] ?? '')) parts.push({ from, to: lineEnd(text, from) })
  }
  for (const { index, end } of keyBlocks(text)) if (end < 0) return [...parts.filter(part => part.to <= index), { from: index, to: text.length }]
  return parts
}

/** The same for what a person or an agent wrote: a long run stays when it reads as words. */
const withoutKeysInProse = (text: string): string => withoutKnownKeys(text).replace(LONG_RUN, run => readsAsWords(run) ? run : '…')
/**
 * Takes addresses out: a run of address characters, an `@`, and a run that has a dot with a character on each side.
 * It is read from each `@` outwards, so a character is looked at a few times at most however long the run it stands
 * in. Written as one pattern, every character of a long run with no `@` in it was a place to start from and read to
 * the end of the run, and a large paste took seconds. `work` counts the characters looked at, for a test.
 */
export const withoutAddresses = (text: string, work?: { steps: number }): string => {
  let sign = text.indexOf('@')
  if (sign < 0) return text
  const part = (at: number): boolean => { if (work) work.steps += 1; return ADDRESS_CHAR.test(text[at]!) }
  let out = '', taken = 0
  for (; sign >= 0; sign = text.indexOf('@', sign + 1)) {
    if (sign < taken) continue
    let start = sign
    while (start > taken && part(start - 1)) start -= 1
    // After the sign: a run with a dot that is neither its first character nor its last. The dot is noted on the way
    // through the run, so nothing is searched for outside it.
    let end = sign + 1, dot = -1
    for (; end < text.length && part(end); end += 1) if (text[end - 1] === '.' && end - 1 > sign + 1) dot = end - 1
    // This computer has no dot: a name and a password before it say the same.
    const here = dot < 0 && /^localhost(?![\w.-])/.test(text.slice(sign + 1, sign + 11)) && text.slice(start, sign).includes(':')
    if (start === sign || dot < 0 && !here) continue
    out += `${text.slice(taken, start)}…`
    taken = end
  }
  return out + text.slice(taken)
}
const withoutIdentities = (text: string): string => withoutKeysInProse(withoutAddresses(text))

/** A link keeps where it points and loses what follows: a path and a query can hold a token. */
const withoutLinkRests = (text: string): string => text.replace(URL_WITH_REST, link => {
  try { return `${new URL(link).origin}/…` } catch { return '…' }
})

interface RouteSpan extends TextRange { readonly content: string; readonly path: string; readonly root: string }
const INLINE_ROUTE = /^(?:(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) )?(\/([A-Za-z0-9._~{}:-]+)(?:\/[A-Za-z0-9._~{}:-]+)*\/?)$/
// A part after the first may be one this cleaning hid before.
const ROUTE = /^\/([A-Za-z0-9._~{}:-]+)(?:\/(?:[A-Za-z0-9._~{}:-]+|…))*\/?$/
/** What is left of a link after its scheme. */
const LINK_REST = /[^\s"'`<>)]*/y
/** The rest of a piece of code before its route, as `INLINE_ROUTE` has it. */
const BEFORE_ROUTE = /(?:^|[^`])`(?:[A-Z]{3,7} )?$/
const DOT_SEGMENT = /\/\.{1,2}(?:\/|$)/
type MarkdownTree = ReturnType<typeof parser.parse>
type MarkdownNode = MarkdownTree['topNode']

const routeSpans = (text: string, markdown?: MarkdownTree, localPaths?: TextRange[]): RouteSpan[] => {
  const spans: RouteSpan[] = []
  if (!text.includes('`')) return spans
  const tree = markdown ?? parser.parse(text)
  tree.iterate({
    enter(node) {
      if (node.name === 'Image') return false
      if (node.name !== 'InlineCode') return
      const [open, close] = node.node.getChildren('CodeMark')
      if (!open || !close || open.to - open.from !== 1 || close.to - close.from !== 1) return false
      const content = text.slice(open.to, close.from)
      const match = INLINE_ROUTE.exec(content)
      if (!match || match[0] !== content) return false
      const path = match[1]!
      if (DOT_SEGMENT.test(path)) localPaths?.push({ from: close.from - path.length, to: close.from })
      else if (withoutIdentities(content) === content) spans.push({ from: open.from, to: close.to, content, path, root: match[2]! })
      return false
    },
  })
  return spans
}

/** Select the full destination, including balanced parentheses and any query within it. */
const localDestinations = (text: string, markdown: MarkdownTree): TextRange[] => {
  const paths: TextRange[] = []
  markdown.iterate({
    enter(node) {
      if (node.name !== 'URL') return
      const parent = node.node.parent?.name
      if (parent !== 'Link' && parent !== 'Image' && parent !== 'LinkReference') return
      const source = text.slice(node.from, node.to)
      const destination = source.startsWith('<') ? source.slice(1, -1) : source
      if (win32.isAbsolute(destination)) paths.push({ from: node.from, to: node.to })
    },
  })
  return paths
}

const withoutLocalPaths = (text: string, paths: TextRange[], edit: Edit, reading?: Reading): string => {
  let at = 0, result = ''
  for (const { from, to } of paths.sort((a, b) => a.from - b.from)) {
    const shown = (reading && destinationOf(text.slice(from, to), reading)) ?? '…'
    result += text.slice(at, from) + shown
    at = to
    edit(from, to, shown.length)
  }
  return result + text.slice(at)
}

/** What somebody who only reads is shown of links and places (`phone-reading.ts`). */
interface Reading {
  /** What is shown of a place on this computer, or null. */
  readonly place: (path: string) => string | null
  /** What is shown of a path that is a request's and not a place, or null. `inCode`: it is all there is in a piece of code. */
  readonly route: (path: string, inCode: boolean) => string | null
  /** What a text is taken apart into. */
  readonly tokens: RegExp
  /** The folders whose path is looked for whole, since it has a space or a bracket in it. */
  readonly folders: readonly string[]
  /** Whether a text names a place on this computer. */
  readonly local: (text: string) => boolean
}
const withoutPercents = (text: string): string => { try { return decodeURIComponent(text) } catch { return text } }
/** Where a link in a text leads, when that is a file on this computer: its place, as a `target` in the marks one with a space needs. */
const destinationOf = (written: string, reading: Reading, target = true): string | null => {
  const bare = written.replace(/^<(.*)>$/s, '$1')
  const place = reading.place(withoutPercents(bare))
  return place === null || /[<>\r\n]/.test(place) ? null : target && /[\s()]/.test(place) ? `<${place}>` : place
}

/** Carry Markdown offsets through a text edit, dropping spans the edit touches. */
const trackRoutes = <Span extends RouteSpan>(spans: Span[], transform: (edit: Edit) => string): { text: string; spans: Span[] } => {
  let index = 0, shift = 0
  const unchanged: Span[] = []
  const keepUntil = (end: number): void => {
    for (let span = spans[index]; span && span.to <= end; span = spans[++index]) {
      unchanged.push({ ...span, from: span.from + shift, to: span.to + shift })
    }
  }
  const text = transform((from, to, size) => {
    keepUntil(from)
    while (spans[index] && spans[index]!.from < to) index++
    shift += size - (to - from)
  })
  keepUntil(Infinity)
  return { text, spans: unchanged }
}

type KeepRoute = (span: RouteSpan) => boolean
interface RouteProjection {
  readonly keep: KeepRoute
  readonly restored: Map<number, RouteSpan>
}

/** More links than anybody writes in one message. Reading that many marks as Markdown takes seconds. */
const MOST_LINKS = 3_000
const tooManyLinks = (text: string): boolean => {
  let count = 0
  for (let at = text.indexOf('](', 0); at >= 0 && count <= MOST_LINKS; at = text.indexOf('](', at + 2)) count++
  return count > MOST_LINKS
}
/** The target of each link that is a place on a computer, found without reading the text as Markdown. */
const LOCAL_TARGET = /(?<=\]\()(?:<[^<>\r\n]{0,1000}>|(?:~?[\\/]|[A-Za-z]:[\\/])[^\s)]*)/g

/**
 * Preserve source syntax while redacting actual paths, credentialed URLs and named secret values. `reading` says what
 * somebody who only reads is shown of a path, and lets a link that is plainly harmless stay whole; without it both are
 * hidden. `keys` is what counts as a key: with a project folder the text is a program's output or a file's lines, where
 * every long run does.
 */
const redact = (text: string, cwd?: string, projection?: RouteProjection, reading?: Reading, keys = cwd === undefined ? withoutKeysInProse : withoutKeyShapes): string => {
  text = withoutKeyBlocks(text)
  if (tooManyLinks(text)) {
    text = text.replace(LOCAL_TARGET, '…')
    projection = reading = undefined
  }
  const markdown = !tooManyLinks(text) && (text.includes('](') || text.includes(']:')) ? parser.parse(text) : undefined
  const localPaths = markdown ? localDestinations(text, markdown) : []
  const routes = projection ? routeSpans(text, markdown, localPaths) : []
  const localRedacted = localPaths.length ? trackRoutes(routes, edit => withoutLocalPaths(text, localPaths, edit, reading)) : { text, spans: routes }
  let cleaned = localRedacted
  for (const clean of [withoutUrlCredentials, (part: string, edit?: Edit) => withoutPhrases(part, keys, edit, reading !== undefined && cwd === undefined), withoutSecretValues]) {
    const { text: before, spans } = cleaned
    cleaned = spans.length ? trackRoutes(spans, edit => clean(before, edit)) : { text: clean(before), spans }
  }
  const safe = cleaned.text
  const strict = keys === withoutKeysInProse ? strictParts(safe) : []
  let strictAt = 0
  /** A piece of the text, which stands at `from`, without addresses and keys. Pieces come in the order they stand. */
  const hide = (part: string, from: number): string => {
    while (strict[strictAt] && strict[strictAt]!.to <= from) strictAt++
    let out = '', at = 0
    for (let index = strictAt; strict[index] && strict[index]!.from < from + part.length; index++) {
      const start = Math.max(strict[index]!.from - from, 0), stop = Math.min(strict[index]!.to - from, part.length)
      out += keys(withoutAddresses(part.slice(at, start))) + withoutKeyShapes(withoutAddresses(part.slice(start, stop)))
      at = stop
    }
    return out + keys(withoutAddresses(part.slice(at)))
  }
  const isStrict = (from: number): boolean => strict.some(part => part.from <= from && from < part.to)
  const kept = projection ? cleaned.spans.filter(projection.keep) : []
  let spanIndex = 0
  let at = 0, result = ''
  for (const match of textTokens(safe, undefined, reading?.tokens)) {
    // Inside a path with a space in it that was read whole.
    if (match.index < at) continue
    result += hide(safe.slice(at, match.index), at)
    const read = reading && !isStrict(match.index) ? reading : undefined
    const spaced = read && (spacedPlace(safe, match.index) ?? read.folders.filter(folder => safe.startsWith(`${folder}/`, match.index)).map(folder => folder + /^[^\s"'`)<>{}\[\]\\]*/.exec(safe.slice(match.index + folder.length))![0])[0])
    const token = spaced ?? match.token
    let end = match.index + token.length, scheme = '', behind = ''
    // A link behind a path (`/v1/login?next=https://…`): the path took its scheme, and the rest would be read as text.
    if (reading && token.startsWith('/') && token.endsWith(':') && safe.startsWith('//', end)) {
      const rest = new RegExp(LINK_REST)
      rest.lastIndex = end
      scheme = /[a-z][a-z0-9+.]*:$/i.exec(token)?.[0] ?? ':'
      behind = rest.exec(safe)![0]
      end += behind.length
    }
    while (kept[spanIndex] && kept[spanIndex]!.to <= match.index) spanIndex++
    const span = kept[spanIndex]
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(token)) {
      // Process the authority separately: the redacted userinfo marker is not an email address.
      const [, scheme = '', host = '', rest = ''] = /^([a-z][a-z0-9+.-]*:\/\/)([^/?#]*)(.*)$/i.exec(token) ?? []
      if (reading) result += readableLink(token, read, safe[match.index - 1] === '(')
      else {
        const link = scheme + withoutKeyShapes(host) + hide(rest, end - rest.length)
        result += cwd ? link : withoutLinkRests(link)
      }
    } else if (REGEX_LITERAL.test(token) && (!ABSOLUTE_PATH.test(token) || /[(=,:!&|?{;\[]/.test(safe.slice(0, match.index).trimEnd().at(-1) ?? '') || safe[end] === '.')) {
      result += hide(token, match.index)
    } else if (projection && span && span.from < match.index && end < span.to && !seenRoots.has(span.root.toLowerCase())) {
      if (!projection.restored.has(span.from)) {
        const shift = result.length - match.index
        projection.restored.set(span.from, { ...span, from: span.from + shift, to: span.to + shift })
      }
      result += hide(token, match.index)
    } else {
      const punctuation = (/^\*/.test(safe[match.index - 1] ?? '') ? /[.,;:!?”*]+$/ : /[.,;:!?”]+$/).exec(token)?.[0] ?? ''
      const bare = punctuation ? token.slice(0, -punctuation.length) : token
      const from = scheme ? token.slice(0, -scheme.length) : bare
      // What follows a `~` is in a home folder, also where a word in front keeps the two from being read as one path.
      const route = read && safe[match.index - 1] !== '~' ? read.route(from, safe[end] === '`' && BEFORE_ROUTE.test(safe.slice(Math.max(0, match.index - 10), match.index))) : null
      const place = route ?? (read && !scheme && (spaced || (safe[end] !== '\\' && !goesOn(bare, safe.slice(end, end + 200)))) ? read.place(/^%2F/i.test(bare) ? withoutPercents(bare) : bare) : null)
      if (scheme) {
        // What follows a path's `?` is hidden already.
        result += route === null || route.endsWith('…') ? route ?? '…' : route + readableLink(scheme + behind, read, false)
      } else result += `${place ?? (cwd && !reading ? projectPath(bare, cwd) : '…')}${punctuation}`
    }
    at = end
  }
  return result + hide(safe.slice(at), at)
}

/** A link for somebody who reads: whole when nothing in it could be a key, its host and `/…` when not, and a file's place for a file. */
const readableLink = (link: string, reading: Reading | undefined, target: boolean): string => {
  const [, scheme = '', host = ''] = /^([a-z][a-z0-9+.-]*:\/\/)([^/?#]*)/i.exec(link) ?? []
  if (!plainPart(scheme.slice(0, -3)) || scheme === '') return '…'
  const after = /[.,;:!?”*_~|]+$/.exec(link)?.[0] ?? '', whole = after ? link.slice(0, -after.length) : link
  const file = /^file:\/\/(?:localhost)?(\/.*)$/is.exec(whole)
  if (file) return `${(reading && destinationOf(file[1]!.replace(/^\/(?=[A-Za-z]:)/, ''), reading, target)) ?? 'file:///…'}${after}`
  const shown = withoutKeyShapes(host)
  const holds = (text: string): boolean => !!reading?.local(text) || withoutKnownKeys(text) !== text || text.split('/').some(part => { const name = part.replace(/@(?=v?\d+(?:\.\d+){0,3}(?:-[\w.]+)?$)/, '-'); return withoutAddresses(name) !== name })
  if (reading && shown === host && plainLink(whole, holds)) return link
  if (/^\/?$/.test(link.slice(scheme.length + host.length))) return scheme + shown + link.slice(scheme.length + host.length)
  try { return `${/^https?:/i.test(scheme) ? new URL(scheme + shown).origin : scheme + shown}/…` } catch { return '…' }
}

const shorten = (text: string, limit: number, noteTruncated?: () => void): string => {
  if (text.length <= limit) return text
  noteTruncated?.()
  const end = (text.codePointAt(limit - 2) ?? 0) > 0xffff ? limit - 2 : limit - 1
  return `${text.slice(0, end).trimEnd()}…`
}

/**
 * A line of free text a person typed (a title, a Team's sentence), made safe to leave the desk: paths, addresses and
 * key-shaped strings become an ellipsis, whitespace collapses to single spaces, and it is shortened.
 */
export const scrub = (text: string, limit = TITLE_LIMIT): string => shorten(redact(text).replace(/\s+/g, ' ').trim(), limit)

/**
 * A command, and a request somebody answers: every long run is a key there, as in a program's output. Whatever lets a
 * phone answer only what it shows whole compares with these two, so reading prose more openly opens no request.
 */
export const scrubStrict = (text: string, limit = TITLE_LIMIT): string => shorten(redact(text, undefined, undefined, undefined, withoutKeyShapes).replace(/\s+/g, ' ').trim(), limit)
export const scrubTextStrict = (text: string, limit = TEXT_LIMIT): string => shorten(tidyText(redact(text, undefined, undefined, undefined, withoutKeyShapes)), limit)

/** A name a person gave a thing, such as a project's folder: hidden as a title is, but never for being one long word. */
export const scrubName = (name: string, limit = TITLE_LIMIT): string => shorten(redact(name, undefined, undefined, undefined, withoutKnownKeys).replace(/\s+/g, ' ').trim(), limit)

/** Redact the whole task before taking its title, so a secret spanning lines stays hidden. */
export const phoneTeamTitle = (task: string): string =>
  shorten(redact(task).trim().split(/[\r\n\u2028\u2029]/, 1)[0]!.replace(/\s+/g, ' ').trim(), 80) || 'Untitled'

/**
 * The one line of a settings proposal as a phone shows it, or nothing when the scrub leaves nothing. The phone may
 * apply a proposal only when this is the line itself: Apply writes the original words, so a line the scrub redacted,
 * collapsed or cut would be agreed to without being read.
 */
export const phoneProposalLine = (add: string): string => scrubStrict(add, LEAD_SETTINGS_PROPOSAL_LIMITS.addChars)

/**
 * Whether a phone answers this proposal with No only, leaving Apply to the desk: a section's whole new words, or an
 * added line the phone cannot show exactly as Apply would write it. The desk's `decide` and the phone's projection both
 * ask this, so what the phone offers and what the desk accepts cannot drift apart.
 */
export const phoneAppliesAtDesk = (change: LeadSettingsChange): boolean =>
  change.kind === 'rules' && (change.add === undefined || phoneProposalLine(change.add) !== change.add)

/**
 * The same rules for a message with lines in it: what a person or an agent said, kept as they laid it out. Trailing
 * space and runs of blank lines are the only things tidied.
 */
export const scrubText = (text: string, limit = TEXT_LIMIT, noteTruncated?: () => void): string =>
  shorten(tidyText(redact(text)), limit, noteTruncated)

// Only start at the first blank in a run. A run in the middle of a row then fails just once.
const TRAILING_SPACE = /(?<![ \t])[ \t]+$/gm
const BLANK_LINES = /\n{3,}/g
export const tidyText = (text: string): string => text.replace(TRAILING_SPACE, '').replace(BLANK_LINES, '\n\n').trim()

type RestoredSpan = RouteSpan & { readonly source: number }
const tidyRoutes = (text: string, spans: RestoredSpan[]): { text: string; spans: RestoredSpan[] } => {
  const unpadded = trackRoutes(spans, edit => text.replace(TRAILING_SPACE, (match: string, at: number) => {
    edit(at, at + match.length, 0)
    return ''
  }))
  const collapsed = trackRoutes(unpadded.spans, edit => unpadded.text.replace(BLANK_LINES, (match: string, at: number) => {
    edit(at, at + match.length, 2)
    return '\n\n'
  }))
  const shift = collapsed.text.length - collapsed.text.trimStart().length
  return { text: collapsed.text.trim(), spans: collapsed.spans.map(span => ({ ...span, from: span.from - shift, to: span.to - shift })) }
}

const WELL_KNOWN_ROOTS = new Set('users home tmp private var opt etc usr bin sbin dev root srv mnt media run proc snap nix volumes system library applications cores'.split(' '))
// A root can be an unmounted volume on a later read of the same answer.
const seenRoots = new Set<string>()
const ROUTE_PROBE_LIMIT = 64
export type AnswerLstat = (path: string) => unknown
const folderPrefix = (path: string): string => `${path.replaceAll('\\', '/').replace(/\/$/, '').toLowerCase()}/`

/**
 * Tells an API route from a place on this computer, for one text: its first folder is not one a computer usually has,
 * was never seen on this one and is not on it now, and it is not in the project or the home folder. `absent` asks the
 * disk for one path, at most `ROUTE_PROBE_LIMIT` times a text; what could not be asked is not absent.
 */
const routeRule = (localFolders: readonly (string | null | undefined)[], lstat: AnswerLstat) => {
  const probes = new Map<string, 'present' | 'absent' | 'unknown'>()
  const probe = (path: string) => {
    const cached = probes.get(path)
    if (cached) return cached
    // Root and full-path probes share the answer's filesystem budget.
    if (probes.size >= ROUTE_PROBE_LIMIT) return 'unknown'
    let outcome: 'present' | 'absent' | 'unknown' = 'present'
    try { lstat(path) } catch (error) {
      outcome = (error as NodeJS.ErrnoException | null)?.code === 'ENOENT' ? 'absent' : 'unknown'
    }
    probes.set(path, outcome)
    return outcome
  }

  const folders = localFolders.filter((path): path is string => !!path).map(path => folderPrefix(resolve(path)))
  const elsewhere = (path: string, root: string): boolean => {
    const lower = root.toLowerCase()
    // Two paths written as one (`/data/app:/Users/…`, `/data/app/~/notes`) and a drive letter (`/c/Users/…`) are a computer's, not an API's.
    if (WELL_KNOWN_ROOTS.has(lower) || seenRoots.has(lower) || path.includes(':/') || path.includes('/~/') || root.length === 1) return false
    const spelling = probe(`/${root}`)
    const folded = root === lower || spelling === 'present' ? spelling : probe(`/${lower}`)
    if (spelling === 'present' || folded === 'present') seenRoots.add(lower)
    if (spelling !== 'absent' || folded !== 'absent') return false
    const raw = folderPrefix(path)
    const normalized = folderPrefix(resolve(path))
    // Anywhere in it: a route that serves files carries the place of the file.
    return !folders.some(folder => raw.includes(folder) || normalized.includes(folder))
  }
  /** Whether a path is known to be a place on this computer. What could not be asked is neither here nor elsewhere. */
  const here = (path: string, root: string): boolean => {
    const lower = root.toLowerCase(), known = (): boolean => WELL_KNOWN_ROOTS.has(lower) || seenRoots.has(lower)
    if (known() || folders.some(folder => folderPrefix(path).startsWith(folder))) return true
    return !/[%\\]/.test(path) && !DOT_SEGMENT.test(path) && !elsewhere(path, root) && known()
  }
  return { elsewhere, here, absent: (path: string): boolean => probe(path) === 'absent' }
}

/** How somebody reads the words of a conversation: places by `phone-reading.ts`, and a request's path as `route` says. */
const readingOf = ([project, checkout, home]: readonly (string | null | undefined)[], rule: ReturnType<typeof routeRule>, route: Reading['route']): Reading => {
  const folders: ReadingFolders = { project: project || null, checkout: checkout || null, home: home || homedir() }
  const all = [folders.project, folders.checkout, folders.home].filter((folder): folder is string => !!folder && folder.length > 1)
  return {
    route,
    place: path => {
      const root = /^\/([^/\\]+)/.exec(path)?.[1]
      // Two paths written as one, or a request's: neither is a place with a name of its own.
      if (path.indexOf(':/', 2) > 0 || (root !== undefined && !rule.here(path, root))) return null
      return readablePlace(path, folders, part => scrub(part, 200))
    },
    tokens: readTokens(all),
    folders: all.filter(folder => /[\s"'`)<>{}\[\]]/.test(folder)),
    local: text => /\/Users\/[^/]+\/|(?:^|[^A-Za-z])[A-Za-z]:[\\/](?!\/)/.test(text) || all.some(folder => text.includes(folder)),
  }
}

/** Blocks that hold other blocks. Every other block of the tree has text of its own. */
const CONTAINERS = new Set(['Document', 'BulletList', 'OrderedList', 'ListItem', 'Blockquote'])
const NO_END = /Heading|Mark$|Rule$/
const blockParser = parser.configure(Table)

/** Where the text a block shows begins: after a code block's opening line, and after a table's heading and the line under it. */
const contentOf = (text: string, block: MarkdownNode): number => {
  let at = block.from
  for (let line = 0; line < (block.name === 'FencedCode' ? 1 : block.name === 'Table' ? 2 : 0); line++) at = text.indexOf('\n', at) + 1 || block.to
  return at
}

/**
 * A text too long for a phone, ended where a reader would end it: after the last whole paragraph, list item, table or
 * code block that fits. When that is less than half of what fits, the block that goes on is ended inside: at a line; at
 * a word where its lines are too long for that; in a word where there is no other place. No link or inline code of a
 * paragraph is cut through unless it is that long itself, and a code block is closed where it stands, in a list item
 * or a quote too. A heading with nothing under it is no end.
 */
export const endAtBlock = (text: string, limit: number): string => {
  if (text.length <= limit) return text
  let end = 0
  let crossing: MarkdownNode | undefined
  // Read past the limit, so that a block going on after it is seen to.
  const ahead = text.slice(0, limit * 2)
  if (!tooManyLinks(ahead)) blockParser.parse(ahead).iterate({ enter(node) {
    if (crossing) return false
    if (CONTAINERS.has(node.name)) return
    if (node.to > limit) crossing = node.node
    else if (!NO_END.test(node.name)) end = node.to
    return false
  } })
  const block = text.slice(0, end).trimEnd()
  if (block.length >= limit / 2) return block

  let content = crossing ? contentOf(text, crossing) : 0
  let fence = crossing?.name === 'FencedCode' ? crossing.getChild('CodeMark') : null
  // The room ends in the block's opening line: nothing of the block is shown, or that line is all of the text there is.
  if (crossing && content + 2 * (fence ? fence.to - fence.from : 0) + 8 > limit) {
    if (crossing.from >= limit / 2) return text.slice(0, crossing.from).trimEnd()
    content = 0; fence = null
  }
  // What stands in front of the opening mark, with a list's own mark as blanks, puts the closing one in the same item or quote.
  const closing = fence ? `\n${text.slice(text.lastIndexOf('\n', fence.from - 1) + 1, fence.from).replace(/[^>\s]/g, ' ')}${text.slice(fence.from, fence.to)}` : ''
  // The links, code and emphasis of a paragraph, in order.
  const whole: TextRange[] = []
  if (crossing?.name === 'Paragraph') for (let one = crossing.firstChild; one && one.from < limit; one = one.nextSibling) if (one.name !== 'HardBreak') whole.push({ from: one.from, to: one.to })
  const room = limit - closing.length - 1
  const least = Math.max(limit / 2, content + 1)
  for (const mark of ['\n', ' ']) {
    let index = whole.length - 1
    for (let at = text.lastIndexOf(mark, room); at >= least; at = text.lastIndexOf(mark, at - 1)) {
      while (index >= 0 && whole[index]!.from >= at) index--
      const inside = whole[index]
      if (!inside || inside.to <= at) return `${text.slice(0, at).trimEnd()}${mark === ' ' ? '…' : ''}${closing}`
      at = inside.from + 1
    }
  }
  // The room ends in a word, or in a link that is longer than half of it: before that link, when that is far enough.
  const last = whole.findLast(one => one.from < room && one.to > room)
  const at = last && last.from >= least ? last.from : room
  return `${text.slice(0, /[\uD800-\uDBFF]/.test(text[at - 1]!) ? at - 1 : at)}…${closing}`
}

const LINK_WITH_WORDS = /\[([^\[\]\n]{1,300})\]\(<?https?:\/\/(?:[^\s/?#@)>]*@)?([^\s/?#)>]+)[^\s)>]*>?(?:[ \t]+"[^"\n]{0,200}")?\)(?! \()/gi
const SITE_IN_WORDS = /https?:\/\/([^\s/?#`*_]+)|^[`*_ ]*((?:[a-z\d-]+\.)+(?:com|net|org|io|dev|app|ai|co|me|gov|edu|uk|de|eu|cn|jp))(?::\d+)?(?:\/\S*)?[`*_ ]*$/i
/** Where a link leads stands beside it when its words are an address on another site. */
const withSites = (text: string): string => text.replace(LINK_WITH_WORDS, (link: string, words: string, site: string) => {
  const [, first, second] = SITE_IN_WORDS.exec(words) ?? [], said = first ?? second, bare = (host: string): string => host.toLowerCase().replace(/^www\./, '')
  return said !== undefined && bare(said) !== bare(site) ? `${link} (${site})` : link
})
/** The cleaned text to its end or the limit. One with too many links lost more than its keys, and says so as a cut one does. */
const endedAt = (cleaned: string, source: string, limit: number): { markdown: string; truncated: boolean } => {
  const whole = withMarks(withSites(cleaned))
  return { markdown: endAtBlock(whole, limit), truncated: whole.length > limit || tooManyLinks(source) }
}

/** The phone's answer Markdown. Only whole inline routes can opt out of path redaction. */
export const scrubAnswer = (given: string, localFolders: readonly (string | null | undefined)[], lstat: AnswerLstat = lstatSync, limit = THREAD_TEXT_LIMIT): { markdown: string; truncated: boolean } => {
  const text = withWritten(given), rule = routeRule(localFolders, lstat)
  const keep: KeepRoute = ({ path, root }) => rule.elsewhere(path, root) && rule.absent(path) && withoutTokenParts(path) === path
  // A route in code that is not kept as it is written may have a part to hide: the rest is shown.
  const reading = readingOf(localFolders, rule, (path, inCode) => {
    const root = inCode && ROUTE.exec(path)?.[1], shown = withoutTokenParts(path)
    return root && (shown !== path || path.includes('…')) && !couldBeToken(root) && !DOT_SEGMENT.test(path) && rule.elsewhere(path, root) && rule.absent(path) && withoutIdentities(path) === path ? shown : null
  })
  const ended = (cleaned: string) => endedAt(cleaned, text, limit)
  const project = (skip?: ReadonlySet<number>) => {
    const restored = new Map<number, RouteSpan>()
    const redacted = redact(text, undefined, { keep: span => !skip?.has(span.from) && keep(span), restored }, reading)
    const rejected = new Set(restored.keys())
    if (!restored.size) return { text: tidyText(redacted), spans: [], rejected }
    const output = tidyRoutes(redacted, [...restored].map(([source, span]) => ({ ...span, source })))
    // Secrets can consume backticks, and trimming can change block boundaries. Check the actual output syntax.
    const spans = new Map(routeSpans(output.text).map(span => [span.from, span]))
    for (const span of output.spans) {
      if (spans.get(span.from)?.content === span.content) rejected.delete(span.source)
    }
    return { ...output, rejected }
  }
  let projected = project()
  if (projected.rejected.size) projected = project(projected.rejected)
  if (projected.rejected.size) return ended(tidyText(redact(text, undefined, { keep: () => false, restored: new Map() }, reading)))
  return ended(projected.text)
}

/** A place in a source file, as a stack trace writes one: `index.js:10:5`. */
const SOURCE_LINE = /(?<=\.(?:[cm]?[jt]sx?|py|go|rs|rb|java|kt|swift|php|cs|cc|cpp|c|h|hpp|m|mm|vue|svelte|sql|html|css|scss))(?::\d{1,6}){1,2}$/
/**
 * Whether a part of a request path could be a token or a sign-in: a name with something after a `:`, a number as long
 * as a card's, 8 characters or more of letters and digits mixed, and 16 or more that are not words. A UUID is one of those: it stands for an order, and as
 * well for a link that needs no sign-in, and nothing in it tells the two apart. `:orderId` and `{orderId}` are names.
 */
const couldBeToken = (part: string): boolean => {
  const name = part.replace(SOURCE_LINE, '').replace(/^:(?=[A-Za-z_]+$)/, '')
  return name.includes(':') || /^\d{13,}$/.test(name) || (name.length >= 8 && !plainPart(name.replace(/[{}]/g, '')) && (name.length >= 16 || (/\d/.test(name) && /[A-Za-z]/.test(name))))
}
/** A path with every part hidden that could be a token, or that follows a word such as `invite` or `keys` and is no placeholder. */
const withoutTokenParts = (path: string): string => {
  let door = false, half = false
  return path.split('/').map(part => {
    if (part === '') return part
    // The name of a value stands for it, and what comes after that is a path again.
    const named = /^(?::[A-Za-z_]+|\{[A-Za-z_]+\})$/.test(part), hidden = !named && (door || couldBeToken(part) || (half && !namesThing(part)))
    door = !named && (door || opensDoor(part))
    half = !named && halfOpens(part)
    return hidden ? '…' : part
  }).join('/')
}

/**
 * What the person wrote, as their phone shows it back. A path is theirs to read unless it is one of this computer's,
 * by the rule an answer's routes are held to; it is looked for wherever it stands, since a pasted log is no inline
 * code. The first folder settles it: what is under a folder this computer does not have is not on it either. Only a
 * first folder with a dot in front is asked for whole, since a system can answer under a hidden name it says it does not have.
 * A part of the path that could be a token is hidden and the rest is shown, unless it is the first folder itself. What
 * follows its `?` or `#` is hidden.
 */
export const scrubWords = (given: string, localFolders: readonly (string | null | undefined)[], lstat: AnswerLstat = lstatSync, limit = THREAD_TEXT_LIMIT): { markdown: string; truncated: boolean } => {
  const text = withWritten(given), rule = routeRule(localFolders, lstat)
  const shown = (written: string): string | null => {
    const query = written.search(/[?#]/), path = query < 0 ? written : written.slice(0, query)
    const root = ROUTE.exec(path)?.[1]
    if (root === undefined || couldBeToken(root) || DOT_SEGMENT.test(path) || !rule.elsewhere(path, root) || (root.startsWith('.') && !rule.absent(path))) return null
    // Hidden before the path is read as one run: a UUID or a hash is no piece of a longer key, which can have a `/` in it.
    const named = path.split('/').map(part => /^(?=.*\d)[\da-f-]{16,}$/i.test(part) ? '…' : part).join('/')
    return withoutIdentities(named) === named ? withoutTokenParts(named) + (query < 0 ? '' : `${written[query]}…`) : null
  }
  return endedAt(tidyText(redact(text, undefined, undefined, readingOf(localFolders, rule, shown))), text, limit)
}

/** What stands in the person's place in a Team seat's conversation: short, and every path hidden, as before. */
export const scrubBrief = (text: string): { markdown: string; truncated: boolean } => {
  const whole = scrubText(text, Infinity)
  return { markdown: endAtBlock(whole, TEXT_LIMIT), truncated: whole.length > TEXT_LIMIT }
}

type Cleaned = { readonly markdown: string; readonly truncated: boolean }
type CleanedHow = (text: string, localFolders: readonly (string | null | undefined)[], lstat?: AnswerLstat) => Cleaned
/** What the disk says of a path, as the route rule asks it. */
const answerOf = (lstat: AnswerLstat, path: string): string => {
  try { lstat(path); return '' } catch (error) { return (error as NodeJS.ErrnoException | null)?.code ?? '?' }
}
interface KeptWords { readonly text: string; readonly how: CleanedHow; readonly folders: string; readonly roots: number; readonly asked: ReadonlyMap<string, string>; readonly cleaned: Cleaned }
// Transcript updates keep unchanged items by reference, so a message is cleaned once and not at every read of its conversation.
const keptWords = new WeakMap<object, KeptWords>()

/**
 * The words of one message of a conversation, cleaned by `how`. They are kept with the message and given again while
 * everything the cleaning looked at is as it was: the text, the project's folders, the folders seen on this computer,
 * and what the disk answers for each path the route rule asked about.
 */
export const cleanedOnce = (message: object, how: CleanedHow, text: string, localFolders: readonly (string | null | undefined)[], lstat: AnswerLstat = lstatSync): Cleaned => {
  const folders = JSON.stringify(localFolders)
  const kept = keptWords.get(message)
  if (kept && kept.how === how && kept.folders === folders && kept.roots === seenRoots.size && kept.text === text &&
      [...kept.asked].every(([path, answer]) => answerOf(lstat, path) === answer)) return kept.cleaned
  const asked = new Map<string, string>()
  const cleaned = how(text, localFolders, path => {
    try { const found = lstat(path); asked.set(path, ''); return found } catch (error) { asked.set(path, (error as NodeJS.ErrnoException | null)?.code ?? '?'); throw error }
  })
  keptWords.set(message, { text, how, folders, roots: seenRoots.size, asked, cleaned })
  return cleaned
}

/** A line a program wrote: its links are held to what a reader may see of one, and its places are said from the project. */
export const scrubOutput = (text: string, cwd: string, limit = 300, noteTruncated?: () => void): string =>
  shorten(redact(text, cwd, undefined, outputReading(cwd)).replace(/(?<![ \t])[ \t]+$/, ''), limit, noteTruncated)
const outputReading = (cwd: string): Reading => {
  const project = cwd.length > 1 ? [cwd] : []
  const folders: ReadingFolders = { project: cwd || null, checkout: null, home: homedir() }
  return { route: () => null, place: path => readablePlace(path, folders, part => scrub(part, 200)), tokens: readTokens(project), folders: [], local: text => /\/Users\/[^/]+\//.test(text) || project.some(folder => text.includes(folder)) }
}

/** Transcript scrubbing with in-project absolute paths rewritten to project paths first. */
export const scrubProjectText = (text: string, cwd: string, limit = 300, noteTruncated?: () => void): string =>
  shorten(redact(text, cwd).replace(/(?<![ \t])[ \t]+$/, ''), limit, noteTruncated)

/** A folder's own name. Never the path above it, and never a name that is only a home or a root. */
export const folderName = (path: string | null | undefined): string | null => {
  if (!path || resolve(path) === resolve(homedir())) return null
  const name = basename(path.replace(/[\\/]+$/, ''))
  return name === '' || name === '.' || name === '..' ? null : scrubName(name, 60)
}

/** Dollars to whole cents; null where the desk does not know. */
export const money = (value: number | null | undefined): number | null =>
  value === null || value === undefined || !Number.isFinite(value) ? null : Math.round(value * 100) / 100

/** Dollars as the phone's own money: whole micro-dollars. */
export const micros = (dollars: number): { micros: number } => ({ micros: Math.round(dollars * 1_000_000) })

/** How many of a screen's points a picture is for, which tells `icon@2x.png` from an address. */
const SCALE = /@[1-9]x(?=\.[a-z]+$)/
/**
 * Whether a name is words and numbers joined together, however long: `20261229101112_add_orders_by_day`. In a key they
 * are no words, more than a quarter of the letters are capitals, or letters and numbers stand mixed.
 */
const isNameOfWords = (name: string): boolean => {
  const pieces = name.split(/[ ._-]+/).filter(Boolean), letters = name.replace(/[^A-Za-z]/g, '')
  return withoutKnownKeys(name) === name && letters.replace(/[^A-Z]/g, '').length * 4 <= letters.length &&
    pieces.filter(piece => /\d/.test(piece) && !/^\d{1,14}$/.test(piece)).length <= 3 &&
    pieces.every(piece => /\d/.test(piece) ? /^(?:\d{1,14}|[A-Za-z\d]{1,8})$/.test(piece) : piece.split(/(?<=[a-z])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/).every(word => word.length <= 24 && COMMAND_NAME_WORD.test(word)))
}
/** Name by name: a long path is not a key because its folders run together. */
const scrubPath = (path: string): string => shorten(path.split('/').map(part => {
  const plain = part.replace(SCALE, '')
  return isNameOfWords(plain) || plain !== part && scrub(plain, 200) === plain ? part : scrub(part, 200)
}).join('/'), 200)

/**
 * Where a file is, said inside its project and never on this machine: the path from the project's folder when it is
 * under it, and the file's own name when it is not.
 */
export const projectPath = (path: string, cwd: string | null | undefined): string => {
  if (path.startsWith('~/')) return scrubPath(path.slice(2))
  if (cwd && isAbsolute(path)) {
    const inside = relative(cwd, path)
    if (inside !== '' && !inside.startsWith('..') && !isAbsolute(inside)) return scrubPath(inside.split('\\').join('/'))
  } else if (!isAbsolute(path) && !path.split(/[\\/]/).includes('..')) {
    return scrubPath(path)
  }
  return scrub(basename(path), 120) || 'file'
}

const SHELL_PROGRAMS = new Set(['sh', 'bash', 'zsh', 'dash', 'fish'])

/**
 * Decode one quoted shell argument, without evaluating its contents or accepting trailing commands/arguments.
 * `exact` is for a caller that decides something from the script rather than showing it: the script is then given
 * only when every character of it is known as written, so an argument a shell could still rewrite before the
 * wrapper sees it (anything but plain text outside single quotes) is refused.
 */
const quotedScript = (argument: string, exact = false): string | null => {
  if (argument[0] !== "'" && argument[0] !== '"') return null
  let quote = '', script = ''
  for (let index = 0; index < argument.length; index++) {
    const char = argument[index]!
    if (exact && quote !== "'" && /[$`\\!]/.test(char)) return null
    if (char === '\\' && quote !== "'") {
      const next = argument[index + 1]
      if (next === undefined) return null
      if (quote === '' || ['$', '`', '"', '\\', '\n'].includes(next)) {
        if (next !== '\n') script += next
        index++
      } else script += char
    } else if (quote) {
      if (char === quote) quote = ''
      else script += char
    } else if (char === "'" || char === '"') quote = char
    else if (/\s/.test(char)) return argument.slice(index).trim() === '' && script.trim() !== '' ? script : null
    else if (/[$`;&|<>()]/.test(char)) return null
    else script += char
  }
  return quote === '' && script.trim() !== '' ? script : null
}

const POWERSHELL_PROGRAMS = new Set(['powershell', 'powershell.exe', 'pwsh', 'pwsh.exe'])
/** Where Windows keeps PowerShell itself, the only places a program path is read exactly from. */
const POWERSHELL_HOMES = [
  /^[A-Za-z]:\\Windows\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/i,
  /^[A-Za-z]:\\Program Files\\PowerShell\\\d+\\pwsh\.exe$/i,
]
/** Options that only quiet PowerShell's start. Any other option before the script leaves the command unread. */
const POWERSHELL_QUIET = new Set(['-noprofile', '-nologo', '-noninteractive'])

/**
 * A Windows command line's words, as Windows splits one: spaces part words outside double quotes, and a backslash
 * is itself. A quote written inside a word (`\"` or `""`) is refused rather than decoded.
 */
const windowsWords = (text: string): string[] | null => {
  const words: string[] = []
  let word: string | null = null, quoted = false
  for (let at = 0; at < text.length; at++) {
    const char = text[at]!
    if (char === '"') {
      if (text[at + 1] === '"' || text[at - 1] === '\\') return null
      quoted = !quoted
      word ??= ''
    } else if (!quoted && (char === ' ' || char === '\t')) {
      if (word !== null) words.push(word)
      word = null
    } else if (char === '\n' || char === '\r') return null
    else word = (word ?? '') + char
  }
  if (quoted) return null
  if (word !== null) words.push(word)
  return words
}

/** A command's first word as Windows would start it, its quotes taken out, without reading the rest. */
const leadingProgram = (command: string): string => {
  const first = /^\s*(?:"([^"]*)"|(\S+))/.exec(command)
  return (first?.[1] ?? first?.[2] ?? '').replaceAll('"', '')
}

/**
 * The script a PowerShell wrapper runs (`powershell.exe -Command Get-ChildItem -Force`, as Codex runs one on Windows),
 * undefined when the command is no such wrapper, and null when it is one that cannot be read whole. `exact` holds
 * the program to PowerShell's own name or the folders Windows keeps it in, as `unwrapPhoneCommand` does for a shell.
 */
export const powerShellScript = (command: string, exact = false): string | null | undefined => {
  const words = windowsWords(command.trim())
  // A command that names PowerShell is PowerShell's even when its words cannot be split, and so cannot be read.
  if (words === null) return POWERSHELL_PROGRAMS.has(win32.basename(leadingProgram(command)).toLowerCase()) ? null : undefined
  const [program = '', ...given] = words
  if (!POWERSHELL_PROGRAMS.has(win32.basename(program).toLowerCase())) return undefined
  if (exact && !POWERSHELL_PROGRAMS.has(program.toLowerCase()) && !POWERSHELL_HOMES.some(home => home.test(program))) return null
  let at = 0
  while (at < given.length && POWERSHELL_QUIET.has(given[at]!.toLowerCase())) at++
  const flag = given[at]?.toLowerCase()
  if (flag !== '-command' && flag !== '-c') return null
  const script = given.slice(at + 1).join(' ').trim()
  return script === '' ? null : script
}

/**
 * The script a shell wrapper runs (`/bin/zsh -lc '…'`), or the command itself when it has none. No shell runs, and a
 * wrapper we cannot read whole is refused. It is what the phone shows the person to approve. The phone's rule for
 * which asks need a closer look reads the same script, `exact`: only a wrapper it can account for character by
 * character is unwrapped, and anything else is left for the closer look.
 */
export const unwrapPhoneCommand = (command: string, exact = false): string | null => {
  // PowerShell is shown by the script it runs, as a shell is, and whole when its options cannot be read. Read exactly
  // it is left whole: its script is not shell words, so the phone's rule reads it apart (`powerShellReadKind`).
  if (!exact) {
    const script = powerShellScript(command)
    if (script !== undefined) return script ?? command.trim()
  }
  let text = command.trim()
  for (let depth = 0; depth < 8; depth++) {
    const program = /^(\S+)(?:\s+|$)/.exec(text)
    if (!program || !SHELL_PROGRAMS.has(basename(program[1]!))) return text
    // Read exactly, a shell is one by its plain name or in the system's own folders; any other path is not unwrapped.
    if (exact && !/^(?:\/bin\/|\/usr\/bin\/)?[a-z]+$/.test(program[1]!)) return text
    let rest = text.slice(program[0].length), execute = false
    for (;;) {
      const flag = /^(-[a-zA-Z]+|--login|--noprofile|--norc|--posix)(?:\s+|$)/.exec(rest)
      if (!flag) break
      rest = rest.slice(flag[0].length)
      if (/^-[a-zA-Z]*c[a-zA-Z]*$/.test(flag[1]!)) { execute = true; break }
    }
    if (!execute) return /(?:^|\s)-[a-zA-Z]*c[a-zA-Z]*(?:\s|$)/.test(rest) ? null : text
    const script = quotedScript(rest, exact)
    if (script === null) return null
    text = script.trim()
  }
  return null
}

/**
 * A command for a line of "what it did": the program and the words that name its job, and nothing after the first
 * flag, path, quote or assignment, where arguments (and whatever secret one carries) begin.
 */
export const commandTitle = (command: string): string => {
  // Codex can prefix a command with env assignments. Skip only complete
  // assignment words, so a quoted value cannot become part of the title.
  const script = unwrapPhoneCommand(command) ?? ''
  const env = /^(?:\/usr\/bin\/)?env[ \t]+(?:[A-Za-z_]\w*=(?:'[^']*'|"[^"\\]*"|[^ \t\n'"\\;&|<>$`])+[ \t]+)+/.exec(script)
  const first = script.slice(env?.[0].length ?? 0).split(/&&|\|\||[;|\n]/)[0] ?? ''
  const words: string[] = []
  for (const [index, raw] of first.trim().split(/\s+/).entries()) {
    const word = index === 0 && raw.includes('/') && !/^[-$'"`=]/.test(raw) && !/[='"`$]/.test(raw) ? basename(raw) : raw
    if (word === '' || words.length === 3) break
    if (/^[-/~.$'"`=]/.test(word) || /[=/\\'"`$]/.test(word)) break
    words.push(word)
  }
  return scrubStrict(words.join(' '), 60) || 'a command'
}

export interface CommandView {
  /** The command as the person is asked to approve it, with local folder prefixes masked. */
  readonly text: string
  /** Whether the command is readable on the phone with its display redactions. */
  readonly whole: boolean
  readonly tooLong?: true
}

const APPROVAL_COMMAND_LIMIT = 4_000
// Git object IDs have a fixed width, including the ones passed as --option=<id>.
const GIT_OBJECT_ID = /(?<![A-Za-z0-9+/_-])(?:[a-f0-9]{64}|[a-f0-9]{40})(?![A-Za-z0-9+/_=-])/gi
const COMMAND_NAME_WORD = /^(?:[A-Z]?[a-z]+[0-9]{0,3}|[A-Z]{1,4}|[0-9]{1,4})$/
const COMMAND_HEX_RUN = /(?:^|[/_=-])[a-f0-9]{32,}(?=$|[/_=-])/i
// macOS spells the same per-user temporary folder with and without the /private prefix.
const MAC_TEMP_FOLDER = /(?<![\w./\\~-])\/(?:private\/)?var\/folders\/[a-z0-9_]{2}\/[a-z0-9_]{30}\/T(?=$|[/\s"'`;|&()<>])/g

const hasOpaqueCommandRun = (text: string): boolean => {
  for (const { 0: run, index } of text.matchAll(LONG_RUN)) {
    if (COMMAND_HEX_RUN.test(run)) return true
    const flag = /(?:^|\s)--([\w-]+)\s+["']?\$?$/.exec(text.slice(0, index))?.[1]
    if (flag && phoneSecretName(flag)) return true
    // A test selector, flag or file path can join several words into one long run.
    const words = run.split(/[/_=-]+|(?<=[a-z])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/).filter(Boolean)
    if (words.length < 2 || words.some(word => !COMMAND_NAME_WORD.test(word))) return true
  }
  return false
}

/** What can stand before a path that begins here. After a name, a variable or a string that closes, it is the rest of a longer one: `/srv/app`, `${ROOT}/app`, `"$ROOT"/app`. */
export const BEFORE_PATH = String.raw`(?:(?<=file://)|(?<![\w.~/\\)\]}*-]|[^\s=:,;|&(<>{[]["'\`]))`

/**
 * A command to approve on a phone. Unlike the lines of a work fold it is shown with its arguments, because a person
 * cannot decide on a program's name alone. The project's folder and the home folder become `.` and `~`. Addresses
 * and Git object IDs are masked. Credentials and other opaque tokens need review on the desk.
 */
export const commandForApproval = (command: string, cwd: string | null | undefined, home: string | null | undefined, hasSecret: (text: string) => boolean): CommandView => {
  if (command.length > APPROVAL_COMMAND_LIMIT) return { text: '', whole: false, tooLong: true }
  const script = unwrapPhoneCommand(command)
  if (script === null || hasSecret(command) || hasSecret(script) || withoutKnownKeys(script) !== script ||
      withoutSecretValues(script) !== script || withoutUrlCredentials(script) !== script) return { text: '', whole: false }
  let text = script
  const swap = (folder: string | null | undefined, to: string, flags: string, before = ''): void => {
    if (!folder || folder === '/' || folder.length < 2) return
    const trimmed = folder.replace(/[\\/]+$/, '')
    // The shell can escape a space in a folder name; Windows also accepts the forward slash.
    const path = trimmed.split(/[\\/]/)
      .map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replaceAll(' ', String.raw`\\? `))
      .join(String.raw`[/\\]`)
    text = text.replace(new RegExp(`${before}${path}(?=$|[/\\\\\\s"'\`;|&()<>])`, flags), to)
  }
  // A folder said from another one is a part of other paths too.
  if (cwd && win32.isAbsolute(cwd)) swap(cwd, '.', 'g', BEFORE_PATH)
  swap(home, '~', 'gi')
  const homeName = home && win32.basename(home)
  if (homeName && /^[\w.-]+$/.test(homeName)) swap(`~${homeName}`, '~', 'gi')
  text = withoutAddresses(text).replace(GIT_OBJECT_ID, '…').replace(MAC_TEMP_FOLDER, '$TMPDIR')
  return hasOpaqueCommandRun(text) ? { text: '', whole: false } : { text, whole: true }
}

// What `phone-code.ts` reads a line of a file with: the same keys and the same values a name says are secret.
export { AFTER_NAME, COMMAND_HEX_RUN, COMMAND_NAME_WORD, COOKIE_HEADER, KEY, LONG_RUN, OAT02_KEY, SHORT_KEY, secretValueLength }
