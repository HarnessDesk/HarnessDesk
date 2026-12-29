import { posix, win32 } from 'node:path'

/**
 * What of a link and of a place on this computer somebody is shown who reads a conversation away from it (D136). A
 * link is whole or ends at its host; a place is a file's name, or its path inside the project. Everything here is asked
 * of the parts between the slashes, and a part nobody can tell from a key is one.
 *
 * It is for what is read. A request a phone may answer is shown by the strict rule of `phone-redact.ts`.
 */

/** For each letter, the ones that follow it in words: half of all pairs, and nearly every pair of a text (counted in `docs/` and a word list). */
const FOLLOWS = new Map(('a:bcdefghiklmnprstuvwxyz b:abeilorsuy c:acehiklorstuy d:adegilnorsuy e:abcdefghilmnopqrstuvwxy f:aefilortuy g:aeghilmnorsuy h:aeilmnortuy ' +
  'i:abcdefgklmnoprstuvxz j:aeou k:aeilnosy l:abcdefgiklmopstuvy m:abeimnopsuy n:abcdefghiklmnoprstuvwy o:abcdefgijklmnoprstuvwxy p:aehiloprstuy q:u ' +
  'r:abcdefghiklmnoprstuvwy s:acehiklmnopqstuwy t:acefhilmorstuwy u:abcdefgilmnoprst v:aeio w:aehinors x:aeiopty y:acdegilmnoprst z:aeio')
  .split(' ').map(row => [row[0]!, new Set(row.slice(2))] as const))
/** Pairs looked at together, of which one may be unusual. A random string has eight. */
const PAIRS = 16
/** For each pair of letters of a word, 1 where the second does not follow the first in words. */
const unusualPairs = (word: string): number[] => {
  const lower = word.toLowerCase(), pairs: number[] = []
  for (let at = 1; at < lower.length; at++) pairs.push(FOLLOWS.get(lower[at - 1]!)!.has(lower[at]!) ? 0 : 1)
  return pairs
}
const wordlike = (unusual: readonly number[]): boolean => {
  let together = 0
  return unusual.every((one, at) => (together += one - (unusual[at - PAIRS] ?? 0)) <= 1)
}

/**
 * Whether a run of 40 characters or more is only long: one letter again and again, or words joined by hyphens, slashes,
 * underscores or capitals, with a number between or after them. A digit in front of a letter, a capital inside a word,
 * more digits than half its letters, or letters that do not follow each other in words make it a key, which is what
 * anything unclear is taken for. A key made of real words cannot be told from words.
 */
export const readsAsWords = (run: string, least = PAIRS): boolean => {
  if (/^(.)\1+$/.test(run)) return true
  let letters = 0, digits = 0
  const unusual: number[] = []
  for (const part of run.split(/[/_=+-]+|(?<=[a-z])(?=[A-Z][a-z]{2})/)) {
    const [, word = '', number = part] = /^([A-Z]?[a-z]+|[A-Z]+)(\d{0,3})$/.exec(part) ?? []
    if (!/^\d{0,8}$/.test(number)) return false
    letters += word.length
    digits += number.length
    unusual.push(...unusualPairs(word))
  }
  if (unusual.length < least || digits * 2 > letters) return false
  return wordlike(unusual)
}

/** A short piece with a digit in it that is a name all the same: `es2022`, `i18n`, `3d`, and a comment's `r1234567`. A part has one at most, or it is a key cut into groups. */
const SHORT_NAME = /^(?:[a-z]{1,3}\d{1,5}|r\d{1,12}|[a-z]\d{1,2}[a-z]|\d{1,4}[a-z]{1,2})$/i
/** Names with letters that do not follow each other in words, and that stand in links and files every day. */
const KNOWN = new Set('readme html http https json jsonc github nodejs nginx npm pnpm css scss webgl webgpu postgres graphql tsconfig xcode kubectl websocket'.split(' '))
/** Where a name written with capitals comes apart: `phoneRedact`, `HTMLView`, `macOS`. */
const CAPITALS = /(?<=[a-z])(?=[A-Z][a-z]{2})|(?<=[A-Z])(?=[A-Z][a-z]{2})|(?<=[a-z])(?=OS$)/

/**
 * Whether a part of a link or a file's name, of any length, is plainly a name: words, a number of `digits` digits at
 * most, a version, a date. Letters that are no words, and letters and digits mixed, are a key. Beside a digit no pair
 * of letters may be unusual, as a short key has one such word in it easily.
 */
export const plainPart = (part: string, digits = 12): boolean => {
  // No key is written in letters of another script; the wide forms of our own are read as those.
  const name = part.normalize('NFKC').replace(/[^\x00-\x7f]+/g, run => /^[\p{L}\p{M}\p{N}\p{P}]+$/u.test(run) ? '-' : '\0')
  if (!/^[\w.~+,()!'@ -]*$/.test(name)) return false
  let numbers = 0, short = 0, odd = 0
  const unusual: number[] = []
  for (const piece of name.replace(/(?<=[^.])\.[a-z]{1,5}\d?$/i, '').split(/[^A-Za-z0-9]+/).flatMap(one => one.split(CAPITALS))) {
    if (/^\d*$/.test(piece)) { numbers += piece.length; continue }
    if (/^v\d{1,3}$/i.test(piece)) continue
    const [, word = null] = /^([A-Z]?[a-z]+|[A-Z]+)\d{0,3}$/.exec(piece) ?? []
    if (word !== null && KNOWN.has(word.toLowerCase())) continue
    if (/\d/.test(piece) && (word === null || word.length < 4)) {
      if (!SHORT_NAME.test(piece)) return false
      short += 1
    } else if (word === null) return false
    else if (word.length < 4) odd += unusualPairs(word).some(Boolean) ? 1 : 0
    else unusual.push(...unusualPairs(word))
  }
  return numbers <= digits && short <= 1 && odd <= 2 && wordlike(unusual) && (unusual.length >= PAIRS || !unusual.includes(1) || !/[A-Za-z]\d|\d[A-Za-z]/.test(name))
}

/** What a part is called whose next part lets in, or lets write, whoever has it. */
const DOORS = new Set(('invite invites invitation invitations join joinchat reset recover recovery verify verification confirm confirmation activate activation unsubscribe magic login signin signup ' +
  'token tokens key keys apikey apikeys secret secrets password passwd otp share shared sharing claim redeem signed hook hooks webhook webhooks').split(' '))
/** Whether what stands after this part is a key whatever it looks like: `/invite/…`, `/password-reset/…`, `/s/…`. */
export const opensDoor = (part: string): boolean => {
  const pieces = part.split(/[^A-Za-z]+/).flatMap(one => one.split(CAPITALS)).filter(Boolean).map(one => one.toLowerCase())
  return /^[sj]$/i.test(part) || (pieces.length <= 3 && (pieces.some(one => DOORS.has(one)) || pieces.join('') === 'signin'))
}

/** A name that ends as a file's does. */
const FILE_NAME = /\.[A-Za-z]\w{0,9}$/
const COMMIT_ID = /^(?:[0-9a-f]{7,12}|[0-9a-f]{40})$/
const OF_A_COMMIT = new Set(['commit', 'commits', 'blob', 'tree', 'blame'])
/** What stands after a repository's name in a link to something of it. */
const OF_A_REPOSITORY = new Set([...OF_A_COMMIT, 'pull', 'pulls', 'issues', 'merge_requests', '-', 'compare', 'releases', 'actions', 'discussions', 'wiki', 'milestone', 'labels'])
/** Who has a repository, and what it is called: a name somebody made up, which no letters give away. One with a digit or 16 letters in a row in it is judged as any part is. */
const madeUpName = (part: string): boolean => /^(?:[A-Za-z]{1,15}(?:[._-]+|$))+$/.test(part) || plainPart(part)
/**
 * Whether nothing in the parts of a path looks like a key. A link to something of a repository begins with two names,
 * has a commit's id where one stands, and a file of it may stand in a folder of any name.
 */
const plainParts = (path: string, forge = false): boolean => {
  const parts = path.split('/'), [, owner = '', name = '', next = ''] = parts
  const names = !opensDoor(owner) && (forge ? next === '' || OF_A_REPOSITORY.has(next) : parts.length > 4 && OF_A_REPOSITORY.has(next) && !opensDoor(name))
  let door = false, isFile = false
  return parts.every((part, at) => {
    if (part === '') return true
    if (names && at < 3) return madeUpName(part)
    if (door) return false
    const before = parts[at - 1] ?? ''
    if (names && at > 3 && !isFile && OF_A_COMMIT.has(before)) {
      isFile = !before.startsWith('commit') && FILE_NAME.test(parts.at(-1)!)
      if (COMMIT_ID.test(part)) return true
    }
    door = !isFile && opensDoor(part)
    return plainPart(part)
  })
}

/** What a value is called that is a key, says who somebody is, or was signed with the link. */
const TELLING_NAME = /code|token|key|sig|auth|secret|pass|pwd|otp|nonce|state|session|ticket|hash|jwt|saml|assert|invit|cred|expir|policy|hmac|challenge|verif|mail|phone|user|login|account|grant|consent|confirm|reset|unlock|access|seed|phrase|redirect|return|callback|magic|share/i
const TELLING_PIECE = new Set('k pw pin sid mac sign s u id'.split(' '))
/** Whether every value of a query is a word or a plain number, and is called nothing that a key is called. */
const plainQuery = (query: string): boolean => query.split('&').every(pair => {
  const [, name = '', value = ''] = /^([^=]*)=?(.*)$/s.exec(pair)!
  return !TELLING_NAME.test(name) && !name.toLowerCase().split(/[^a-z]+/).some(one => TELLING_PIECE.has(one)) && plainPart(name, 4) && value.length <= 60 && value.split('/').every(part => plainPart(part, 8))
})
/** A line or lines of a file, as a link names them. */
const LINE_MARK = /^L\d{1,7}(?:C\d{1,5})?(?:-L?\d{1,7}(?:C\d{1,5})?)?$/

/** What percent signs stand for, however often they were written over, or null when it cannot be read. */
const decoded = (text: string): string | null => {
  try {
    for (let times = 0; times < 4; times++) {
      if (!text.includes('%')) return text
      text = decodeURIComponent(text)
    }
  } catch { /* Not an address anybody wrote by hand. */ }
  return null
}

/** A host made to be short: `x.gg`, `ab.ly`. */
const SHORT_ADDRESS = /^[^.]{1,8}\.(?:gg|ly|gl|me|co|to|sh|tl|link)$/i

/**
 * Whether a link may be shown whole: it names nobody and no password before its host, nothing in it looks like a key,
 * no part follows a word that lets somebody in, and what follows its `?` and `#` is plainly harmless. `holds` says of
 * a text, with its percent signs read, whether something is in it that no text may carry out.
 */
export const plainLink = (link: string, holds: (text: string) => boolean): boolean => {
  const [, host = '', path = '', query = '', mark = ''] = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/is.exec(link) ?? []
  if (link.length > 2_000 || !/^(?:[\w.-]+|\[[\da-f:.]+\])(?::\d{1,5})?$/i.test(host)) return false
  if (/^\/?$/.test(path) && !query && !mark) return true
  // An address that is only there to be posted to, or to let somebody in, is one by its name.
  const labels = host.split(':')[0]!.split('.')
  if (labels.length > 2 && labels.slice(0, -2).some(one => one === 'meet' || (one.length > 1 && opensDoor(one))) && path.length > 1) return false
  // A short address stands for another one, or for an invitation, and what follows it is all there is to know.
  if (SHORT_ADDRESS.test(host) && /^\/[^/]+\/?$/.test(path)) return false
  const read = [path, query.replaceAll('+', ' '), mark].map(decoded)
  if (read.some(one => one === null || one.includes('…') || holds(one))) return false
  const [parts, values, at] = read as [string, string, string]
  return plainParts(parts, /^(?:www\.)?(?:github|gitlab)\.com$/i.test(host)) && (values === '' || plainQuery(values)) && (at === '' || LINE_MARK.test(at) || (/[=&]/.test(at) ? plainQuery(at) : plainParts(at)))
}

/** The line, or lines, a place names in its file: `:12`, `:12:4`, `:12-20`, `#L12-L20`. */
const PLACE_LINE = /(?::\d{1,7}(?::\d{1,5})?(?:-\d{1,7}(?::\d{1,5})?)?|#L\d{1,7}(?:C\d{1,5})?(?:-L?\d{1,7}(?:C\d{1,5})?)?)$/
const DRIVE = /^[A-Za-z]:[\\/]/

/** Where a path is inside a folder, with slashes, `''` for the folder itself, or null when it is not in it. */
const within = (folder: string, path: string): string | null => {
  const kind = DRIVE.test(folder) ? win32 : posix
  if (DRIVE.test(folder) !== DRIVE.test(path)) return null
  const inside = kind.relative(folder, path)
  return inside === '..' || /^\.\.[\\/]/.test(inside) || kind.isAbsolute(inside) ? null : inside.replaceAll('\\', '/')
}

/** The folders a conversation's places are told from: where it works, its project's main checkout, and the home folder. */
export interface ReadingFolders { readonly project: string | null; readonly checkout: string | null; readonly home: string }

/**
 * What is shown of a place on this computer: its path from the project's folder; for any other, and for the project's
 * main checkout, `…/` and what may be said. Null when nothing may: the name could be a key, is a home folder's, or has
 * the name of whose computer this is in it. `clean` is what a part of a project's path is cleaned with.
 */
export const readablePlace = (written: string, { project, checkout, home }: ReadingFolders, clean: (part: string) => string): string | null => {
  const line = PLACE_LINE.exec(written)?.[0] ?? '', path = (line ? written.slice(0, -line.length) : written).replace(/^~(?=[\\/])/, () => home)
  // A chat that works in the home folder, or above it, has no project: everything on the computer would be in it.
  const isProject = (folder: string | null): folder is string => folder !== null && within(folder, home) === null
  const parts = (inside: string): string => inside.split('/').map(part => part.length >= 16 && !plainPart(part) ? '…' : clean(part)).join('/') + line
  for (const folder of [project, checkout]) {
    const inside = isProject(folder) ? within(folder, path) : null
    if (inside) return `${folder === project ? '' : '…/'}${parts(inside)}`
  }
  const all = (DRIVE.test(path) ? win32 : posix).normalize(path).replaceAll('\\', '/').replace(/\/$/, '').split('/'), name = all.at(-1)!
  const owner = posix.basename(home.replaceAll('\\', '/')).toLowerCase()
  if (name === '' || name.includes(':') || !plainPart(name) || /^(?:users|home)$/i.test(all.at(-2) ?? '') || (owner.length > 2 ? name.toLowerCase().includes(owner) : name.toLowerCase() === owner)) return null
  return !FILE_NAME.test(name) && all.slice(0, -1).some(opensDoor) ? null : `…/${name}${line}`
}

/**
 * A path with a space in it that stands alone between two quotes or in code, as somebody would copy it: from `from` to
 * the closing mark, when it ends in a file's name and has nothing a command has. Null when it does not.
 */
export const spacedPlace = (text: string, from: number): string | null => {
  const quote = text[from - 1]
  if (quote !== '"' && quote !== "'" && quote !== '`') return null
  const end = text.indexOf(quote, from), path = end < 0 || end - from > 400 ? '' : text.slice(from, end)
  return path.includes(' ') && !/[\r\n*?"<>|;&$=]|\s[-/~]|[\\/]s?bin[\\/]/.test(path) && FILE_NAME.test(path.replace(PLACE_LINE, '')) ? path : null
}
/** Words that go on after a path as a folder's name with a space in it would: nothing says where the path ends. */
export const goesOn = (path: string, after: string): boolean => !FILE_NAME.test(path) && !PLACE_LINE.test(path) && /^ (?:[^\s/]{1,60} ){0,2}[^\s/]{1,60}\//.test(after)
