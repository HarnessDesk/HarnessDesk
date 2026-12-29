/**
 * What a request reaches that a person should be told before saying yes: a path outside the project, a host on the
 * network. Nothing is run, and no path is looked up on disk.
 *
 * **A command line is read only for what a known program certainly does with its words**: the target of a redirect,
 * the operands of a short list of file programs, the address a fetcher is given. Every other program gets no mark,
 * whatever its words look like: `/api/users` is a route to `grep` and a `sed` script's `/foo/d` is no file. So an empty
 * answer says nothing about the request, and nothing here decides whether it is asked, allowed or refused.
 *
 * Why not the phone's readers (`phone-thread.ts`, `phone-redact.ts`): they answer whether every word of a line is
 * understood, and give up on the first redirect. This one reads the part of a line it is certain of.
 */

import type { Approval } from './approval.js'
import type { AgentItem } from './items.js'

export interface ReachGround {
  /** The conversation's folder: where a relative path of a file change or a file tool starts. */
  readonly cwd: string | null
  /** The person's home, for `~`. */
  readonly home: string | null
  /** The folders that are the project. Empty when it is not known for certain, and then no path is marked. */
  readonly roots: readonly string[]
}

export interface Reach {
  /** Paths outside the project, absolute. */
  readonly paths: readonly string[]
  /** Hosts, as the URL parser gives them, without user, password or port. */
  readonly hosts: readonly string[]
  /** The folder a command runs in, when that is outside. */
  readonly runsOutside: string | null
}

/** A longer command line is not read at all. */
const LINE_LIMIT = 16_384

// ------------------------------------------------------------------------------------------------------------ paths

const DRIVE = /^[A-Za-z]:[\\/]/
const isWindows = (path: string | null): boolean => !!path && (DRIVE.test(path) || path.startsWith('\\\\'))
const DEVICES = /^\/dev\/(?:null|zero|stdin|stdout|stderr|tty|random|urandom|fd\/\d+)$/
const TOP = /^(?:[A-Za-z]:\/|\/\/[^/]+\/[^/]+\/?|\/)/

/** `path` as one absolute spelling with `/` between its parts and no `.` or `..`; null when it cannot be placed. */
const absolute = (path: string, base: string | null, home: string | null): string | null => {
  const windows = isWindows(base) || isWindows(home) || isWindows(path)
  const slashed = (text: string): string => windows ? text.replaceAll('\\', '/') : text
  let text = slashed(path)
  if (text === '~' || text.startsWith('~/')) {
    if (!home) return null
    text = slashed(home) + text.slice(1)
  } else if (text.startsWith('~')) return null
  if (!TOP.test(text)) {
    // `C:notes` is relative to a drive's own folder, which nothing here knows.
    const from = base && !(windows && /^[A-Za-z]:/.test(text)) ? absolute(base, null, home) : null
    if (from === null) return null
    text = `${from.replace(/\/$/, '')}/${text}`
  }
  const prefix = TOP.exec(text)![0]
  const parts: string[] = []
  for (const part of text.slice(prefix.length).split('/')) {
    if (part === '..') parts.pop()
    else if (part !== '' && part !== '.') parts.push(part)
  }
  const head = prefix.endsWith('/') ? prefix : `${prefix}/`
  return parts.length ? head + parts.join('/') : head.startsWith('//') ? head.slice(0, -1) : head
}

const within = (path: string, root: string): boolean => {
  const fold = DRIVE.test(root) || root.startsWith('//')
  const child = fold ? path.toLowerCase() : path
  const parent = (fold ? root.toLowerCase() : root).replace(/\/$/, '')
  return child === parent || child.startsWith(`${parent}/`)
}

/** The path to name for `path` when it is outside the project, else null. */
const outside = (path: string, base: string | null, ground: ReachGround): string | null => {
  const placed = ground.roots.length ? absolute(path, base, ground.home) : null
  if (placed === null || DEVICES.test(placed)) return null
  if (ground.roots.some(root => { const at = absolute(root, null, ground.home); return at !== null && within(placed, at) })) return null
  return DRIVE.test(placed) || placed.startsWith('//') ? placed.replaceAll('/', '\\') : placed
}

/** Whether one path an agent named outright (a folder it asks for) is outside the project. False when unknown. */
export const outsideProject = (path: string, ground: ReachGround): boolean =>
  /^(?:\/|~|\.\.|[A-Za-z]:[\\/]|\\\\)/.test(path) && outside(path, ground.cwd, ground) !== null

// -------------------------------------------------------------------------------------------------------- addresses

const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//
/** The schemes that make an address one of the network's. `file://` and a tool's own `docs://` name no host. */
const NETWORK = /^(?:https?|ftps?|sftp|ssh|git):\/\//i
const LOOPBACK = /^(?:(?:.*\.)?localhost|127(?:\.\d+){3}|0\.0\.0\.0|\[::1\])$/

/**
 * The host an address goes to, as the standard URL parser gives it. Null for this machine, for a scheme that is not
 * the network's, for what does not parse, and when an `@` follows the host part: a `/`, `?` or `#` inside a password ends the authority early, which would
 * show part of a name or a password as the host.
 */
export const hostOf = (address: string): string | null => {
  if (SCHEME.test(address) && !NETWORK.test(address)) return null
  const rest = address.replace(SCHEME, '')
  const end = rest.search(/[/?#]/)
  if (end >= 0 && rest.includes('@', end)) return null
  try {
    // Read as an `http` address whatever its scheme, which is what writes another alphabet's host in `xn--`.
    const host = new URL(`http://${rest}`).hostname.replace(/\.$/, '')
    return /^\.*$/.test(host) || LOOPBACK.test(host) ? null : host
  } catch {
    return null
  }
}

// ------------------------------------------------------------------------------------------------- a line, in words

interface Word {
  readonly text: string
  /** Where the first part the shell still has to work out begins (`$x`, `$(…)`); -1 when there is none. */
  readonly open: number
  /** Where the first unquoted pattern character is; -1 when there is none. */
  readonly glob: number
}

/** One simple command of a line, its redirected files apart, and the operators on each side. */
interface Command {
  readonly words: readonly Word[]
  readonly files: readonly Word[]
  readonly before: string
  readonly after: string
  /** A bracket has opened or closed by here. */
  readonly nested: boolean
}

/** Where a `$(…)` or a backtick run opened just before `from` ends; -1 when that is not certain. One pass. */
const closing = (line: string, from: number, tick: boolean): number => {
  let depth = 1, quote = ''
  for (let at = from; at < line.length; at++) {
    const char = line[at]!
    if (char === '\\' && quote !== "'") at++
    else if (quote) { if (char === quote) quote = '' }
    else if (tick) { if (char === '`') return at }
    else if (char === "'" || char === '"') quote = char
    // A here-document inside one holds text that is no shell: its brackets and quotes cannot be counted.
    else if (char === '<' && line[at + 1] === '<') return -1
    else if (char === '(') depth++
    else if (char === ')' && --depth === 0) return at
  }
  return -1
}

/** A line's simple commands, in one pass. What a substitution or a here-document holds is left out. */
const commandsOf = (line: string, windows: boolean): Command[] => {
  const commands: Command[] = []
  const ends: { end: string; indented: boolean }[] = []
  let words: Word[] = [], files: Word[] = [], before = '', nested = false
  let text = '', quote = '', started = false, literal = false, open = -1, glob = -1
  /** What the next word is, after a redirection. */
  let next: 'file' | 'descriptor' | 'data' | 'heredoc' | 'indented' | null = null
  const word = (): void => {
    if (!started) return
    // A quoted `~` is a folder of that name, not the home.
    const one = { text: literal && text.startsWith('~') ? `./${text}` : text, open, glob }
    if (next === 'heredoc' || next === 'indented') ends.push({ end: text, indented: next === 'indented' })
    else if (next === 'file' || (next === 'descriptor' && !/^(?:\d+|-)$/.test(text))) files.push(one)
    else if (next === null) words.push(one)
    next = null
    text = ''; started = false; literal = false; open = -1; glob = -1
  }
  const command = (after: string): void => {
    word()
    const empty = !words.length && !files.length
    if (!empty) commands.push({ words, files, before, after, nested })
    // A new line after `&&`, `||` or `|` carries that operator on; a list sent to the background stays ended.
    if (!(empty && (before === '&' || after === '\n' && /^(?:&&|\|\|?)$/.test(before)))) before = after
    words = []; files = []; next = null
  }
  const put = (char: string): void => { text += char; started = true }
  const unknown = (): void => { if (open < 0) open = text.length; put('$') }

  for (let at = 0; at < line.length; at++) {
    const char = line[at]!, following = line[at + 1]
    if (quote === "'") { if (char === "'") quote = ''; else put(char); continue }
    if (char === '\\' && !windows) {
      if (following === undefined) continue
      if (quote === '"' && !'$`"\\\n'.includes(following)) put(char)
      else { if (following !== '\n') { literal ||= text === ''; put(following) } at++ }
      continue
    }
    if (((char === '$' || (!quote && (char === '<' || char === '>'))) && following === '(') || (char === '`' && !windows)) {
      const tick = char === '`', end = closing(line, at + (tick ? 1 : 2), tick)
      unknown()
      if (end < 0) break
      at = end
      continue
    }
    // `$'…'` has escapes of its own: what follows cannot be told apart from it.
    if (char === '$' && following === "'" && !quote) break
    if (char === '$') { unknown(); continue }
    if (quote) { if (char === quote) quote = ''; else put(char); continue }
    if (char === '"' || (char === "'" && !windows)) { literal ||= text === ''; quote = char; started = true; continue }
    if (char === ' ' || char === '\t' || char === '\r') { word(); continue }
    if (char === '#' && !started) {
      const stop = line.indexOf('\n', at)
      at = stop < 0 ? line.length : stop - 1
      continue
    }
    if (char === '\n') {
      command('\n')
      // A here-document's body is what a program reads. One that never ends takes the rest of the line, as a shell does.
      let done = 0
      while (done < ends.length && at < line.length) {
        const stop = line.indexOf('\n', at + 1), end = stop < 0 ? line.length : stop
        const row = line.slice(at + 1, end)
        if ((ends[done]!.indented ? row.replace(/^\t+/, '') : row) === ends[done]!.end) done++
        at = end
      }
      ends.length = 0
      continue
    }
    if (char === '<' || char === '>' || (char === '&' && following === '>')) {
      // Digits right before are the descriptor's number, not a word.
      if (/^\d+$/.test(text)) { text = ''; started = false }
      word()
      const operator = /^(?:<<<|<<-|<<|<>|<&|>>|>&|>\||&>>|&>|<|>)/.exec(line.slice(at, at + 3))![0]
      next = operator === '<<<' ? 'data' : operator === '<<-' ? 'indented' : operator === '<<' ? 'heredoc'
        : operator.endsWith('&') ? 'descriptor' : 'file'
      at += operator.length - 1
      continue
    }
    if (char === '(' || char === ')') { command(char); nested = true; continue }
    if (char === ';') { command(char); continue }
    if (char === '&' || char === '|') {
      const twice = following === char
      command(twice ? char + char : char)
      if (twice) at++
      continue
    }
    if ((char === '*' || char === '?' || char === '[' || char === '{') && glob < 0) glob = text.length
    put(char)
  }
  command('')
  return commands
}

// ------------------------------------------------------------------------------------------------- what is certain

/** A program's options: letters taking no word, letters taking one, long names taking none, long names taking one. */
type Options = readonly [flags: string, valued: string, long?: string, longValued?: string]

/** The programs whose every operand is a file or a folder. */
const FILE_PROGRAMS: Readonly<Record<string, Options>> = {
  cat: ['AbeEnstTuv', ''], head: ['qv', 'nc'], tail: ['fFqrv', 'nc'], less: ['FiMNRSX', ''],
  ls: ['1aAcCdefFgGhHiklLmnopqrRsStTux@', ''], cp: ['acfHiLlnPpRrvXx', ''], mv: ['finv', ''], rm: ['dfiIPRrv', ''],
  rmdir: ['pv', ''], mkdir: ['pv', 'm'], touch: ['acfhm', 'drt'], tee: ['aip', ''], ln: ['fFhinrsv', ''],
  chmod: ['fhHLPRv', ''], chown: ['fhHLnPRv', ''], open: ['eFgjnRtW', 'ab'], stat: ['FlLnqrsx', 'c'],
  du: ['achgHkLmPsx', 'd'],
}

const CURL: Options = ['sSLfkIivgqO#46NnjGRJpZalB0', 'oHdXAuebmwDcxETKrCFPQyYzhtU',
  'silent show-error location fail fail-with-body insecure head include verbose compressed globoff remote-name progress-bar no-progress-meter http1.1 http2 get url',
  'output header data data-raw data-binary data-urlencode json request user user-agent referer cookie cookie-jar dump-header max-time connect-timeout write-out retry retry-delay form upload-file proxy cacert cert key']
const WGET: Options = ['qcNrSxkpmEbdv', 'OoPUaiwtTQlADIXRBe',
  'quiet continue timestamping recursive no-verbose no-clobber spider no-check-certificate https-only server-response',
  'output-document output-file directory-prefix header user-agent user password post-data post-file tries timeout method body-data']
const SSH: Options = ['46AaCfGgKkMNnqsTtVvXxYy', 'bcDEeFiIJLlmOopQRSWwB']
const SFTP: Options = ['46AaCfNpqrv', 'bBcDFiJloPRSsX']

/** The operands after a program's options; null when the shape of any option leaves in doubt which words those are. */
const operandsOf = (args: readonly Word[], [flags, valued, long = '', longValued = '']: Options, firstOnly = false): Word[] | null => {
  const operands: Word[] = []
  for (let at = 0; at < args.length && !(firstOnly && operands.length); at++) {
    const { text } = args[at]!
    if (text === '--') return [...operands, ...args.slice(at + 1)]
    if (!text.startsWith('-') || text === '-') { if (text !== '-') operands.push(args[at]!); continue }
    if (text.startsWith('--')) {
      // `--name=value` holds its own value; a bare long name has to be one that is known.
      if (text.includes('=') || long.split(' ').includes(text.slice(2))) continue
      if (!longValued.split(' ').includes(text.slice(2))) return null
      at++
      continue
    }
    if (/^-(?:\d+|n[vcdHp])$/.test(text)) continue
    for (let letter = 1; letter < text.length; letter++) {
      if (valued.includes(text[letter]!)) { if (letter === text.length - 1) at++; break }
      if (!flags.includes(text[letter]!)) return null
    }
  }
  return operands
}

interface Found { readonly paths: Set<string>; readonly hosts: Set<string> }

const host = (found: Found, address: string | null): void => {
  const one = address === null ? null : hostOf(address)
  if (one !== null) found.hosts.add(one)
}

/** A word of a command line as the address it certainly is. A sentence that mentions one is not one. */
const addressIn = (word: Word | undefined): string | null => {
  if (!word || /[\s\\]/.test(word.text)) return null
  if (word.open < 0) return word.text
  // What the shell has still to work out may follow the host, never be part of it.
  return /^[A-Za-z0-9+.-]+:\/\/[^/?#]+[/?#]/.test(word.text.slice(0, word.open)) ? word.text.slice(0, word.open) : null
}

/**
 * `user@host:path` or `host:path`, the form `scp`, `rsync` and `git` take. For `git` the user is needed and the host's
 * last part must hold a letter: `main:main` and `release@1.2:release` are refspecs.
 */
const remote = (word: Word, git: boolean, found: Found): void => {
  const text = addressIn(word)
  const parts = text === null ? null : /^([\w.-]+@)?([\w.-]{2,}):(?!\/\/)(.*)$/.exec(text)
  if (!parts || parts[3]!.includes('@')) return
  if (!git || parts[1] && /[a-z][^.]*$/i.test(parts[2]!)) host(found, parts[2]!)
}

const addressesOf = (program: string, args: readonly Word[], found: Found): void => {
  if (program === 'curl' || program === 'wget') {
    for (const word of operandsOf(args, program === 'curl' ? CURL : WGET) ?? []) {
      const address = addressIn(word)
      // Without a scheme the word needs a host's shape, not only to stand where an address does.
      if (address !== null && (/^(?:https?|ftps?|sftp):\/\//i.test(address) || (!address.includes('://') && /^(?:[^/@]*@)?(?:[^/@]*\.[^/@]*|\[)/.test(address)))) host(found, address)
    }
  } else if (program === 'ssh' || program === 'sftp') {
    // Nothing after the host is read: it is the other machine's command.
    const address = addressIn(operandsOf(args, program === 'ssh' ? SSH : SFTP, true)?.[0])
    if (address === null) return
    if (address.includes('://')) host(found, address)
    else if (program === 'sftp') host(found, /^(?:[\w.-]+@)?([\w.-]+)(?::[^@]*)?$/.exec(address)?.[1] ?? null)
    else if (/^(?:[\w.-]+@)?[\w.-]+$/.test(address)) host(found, address)
  } else if (program === 'scp' || program === 'rsync') {
    for (const word of args) {
      if (word.text.includes('://')) host(found, addressIn(word))
      else remote(word, false, found)
    }
  } else if (program === 'git') {
    let at = 0
    for (; args[at]?.text.startsWith('-'); at++) {
      const { text } = args[at]!
      if (text === '-C' || text === '-c') at++
      else if (!/^(?:--no-pager|--no-optional-locks|--[\w-]+=.*)$/.test(text)) return
    }
    if (!['clone', 'fetch', 'pull', 'push', 'ls-remote'].includes(args[at]?.text ?? '')) return
    for (const word of args.slice(at + 1)) {
      if (word.text.includes('://')) host(found, addressIn(word))
      else remote(word, true, found)
    }
  }
}

/** The program and arguments behind `NAME=` prefixes, `env` and `sudo`; null when which it is cannot be told. */
const programOf = (words: readonly Word[]): { program: string; args: readonly Word[] } | null => {
  let at = 0
  for (let wrapper = ''; at < words.length; at++) {
    const { text, open } = words[at]!
    if (/^[A-Za-z_]\w*=/.test(text)) continue
    if (wrapper && text.startsWith('-')) {
      if (wrapper === 'sudo' ? /^-[ug]$/.test(text) : text === '-u') at++
      else if (!(wrapper === 'sudo' ? /^(?:-[EHnSk]|--)$/ : /^(?:-i|--)$/).test(text)) return null
      continue
    }
    if (open >= 0) return null
    if (text === 'sudo' || text === 'env') { wrapper = text; continue }
    // A program by another path only shares the name.
    const program = /^(?:\/(?:usr\/(?:local\/)?)?s?bin\/|\/opt\/homebrew\/bin\/)?([\w.-]+?)(?:\.exe)?$/i.exec(text)?.[1]
    return program ? { program, args: words.slice(at + 1) } : null
  }
  return null
}

/** The script a shell was handed with `-c`. */
const scriptOf = (program: string, args: readonly Word[]): { script: string; windows: boolean } | null => {
  const windows = /^(?:powershell|pwsh|cmd)$/i.test(program)
  if (!windows && !/^(?:ba|z|k|da|fi)?sh$/.test(program)) return null
  for (let at = 0; at < args.length; at++) {
    const option = args[at]!.text.toLowerCase()
    if (windows) {
      if (option === '-command' || option === '-c' || option === '/c') return { script: args.slice(at + 1).map(one => one.text).join(' '), windows }
      if (!/^[-/]/.test(option)) return null
    } else if (/^-[a-z]*c[a-z]*$/.test(option)) return args[at + 1] ? { script: args[at + 1]!.text, windows } : null
    else if (!/^(?:-[a-z]+|--(?:login|norc|noprofile|posix))$/.test(option)) return null
  }
  return null
}

/** Words that make a line more than a row of commands: after one, a `cd` may or may not have run. */
const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'fi', 'for', 'while', 'until', 'do', 'done', 'case', 'esac', 'function', '{', '}', '!'])
const PLAIN = new Set(['', ';', '\n', '&&'])

const readLine = (line: string, start: string | null, ground: ReachGround, windows: boolean, found: Found, depth: number): void => {
  if (line.length > LINE_LIMIT) return
  // Where a relative path starts; null once that is not certain.
  let folder = start, tangled = false, moved = false, conditional = false
  /** Where the list being read began, to go back to when it turns out to have run in the background. */
  let began = start
  const name = (word: Word): void => {
    if (word.open >= 0 || word.text.includes('://')) return
    let { text } = word
    // A pattern names no one file: the folder written before it is what is certain.
    if (word.glob >= 0) text = text.slice(0, Math.max(text.lastIndexOf('/', word.glob), windows ? text.lastIndexOf('\\', word.glob) : -1) + 1) || '.'
    const path = outside(text, folder, ground)
    if (path !== null) found.paths.add(path)
  }
  for (const { words, files, before, after, nested } of commandsOf(line, windows)) {
    if (before === ';' || before === '\n' || before === '&') {
      // A list ended by `&` ran in a shell of its own: what it moved, it moved there alone.
      if (before === '&') folder = began
      // A `cd` behind `&&` ran only if what came before it succeeded.
      else if (conditional) folder = null
      moved = false; conditional = false; began = folder
    }
    if (before === '||' && moved) folder = null
    tangled ||= nested || KEYWORDS.has(words[0]?.text ?? '')
    files.forEach(name)
    const read = programOf(words)
    if (!read) continue
    const { program, args } = read
    if (program === 'cd' || program === 'pushd' || program === 'popd') {
      const target = program === 'cd' && args.length <= 1 ? args[0] ?? { text: '~', open: -1, glob: -1 } : null
      const certain = target !== null && !tangled && target.open < 0 && target.glob < 0 && !target.text.startsWith('-') && PLAIN.has(before) && PLAIN.has(after)
      folder = certain ? absolute(target.text, folder, ground.home) : null
      moved = true
      conditional ||= before === '&&'
      continue
    }
    // Something else that moves the shell, or may: `then cd x`, `builtin cd x`, a sourced script.
    if (/^(?:eval|source|\.)$/.test(program) || words.some(one => one.text === 'cd')) folder = null
    const wrapped = depth < 4 ? scriptOf(program, args) : null
    if (wrapped) readLine(wrapped.script, folder, ground, windows || wrapped.windows, found, depth + 1)
    const options = Object.hasOwn(FILE_PROGRAMS, program) ? FILE_PROGRAMS[program]! : null
    if (!options) { addressesOf(program, args, found); continue }
    // `chmod` and `chown` take a mode or an owner first; `--reference` takes its place, so nothing can be told.
    const first = program === 'chmod' || program === 'chown'
    if (first && args.some(one => one.text.startsWith('--'))) continue
    let operands = operandsOf(args, options)?.slice(first ? 1 : 0) ?? []
    // `+G` and the like steer the program; they name no file.
    if (program === 'less' || program === 'tail') operands = operands.filter(one => !one.text.startsWith('+'))
    // A symbolic link's relative target is read from the link's own folder, not from here.
    if (program === 'ln' && operands.length > 1 && args.some(one => /^-[^-]*s/.test(one.text))) {
      operands = operands.filter((one, at) => at === operands.length - 1 || /^[/~]/.test(one.text))
    }
    operands.forEach(name)
  }
}

// -------------------------------------------------------------------------------------------------------- a request

const NOTHING: Reach = { paths: [], hosts: [], runsOutside: null }
/** A tool from a tool server, by how agents name one: `mcp__server__tool`, `server__tool`, `tool (server MCP Server)`. */
const SERVER_TOOL = /^(?:mcp__)?[A-Za-z0-9][A-Za-z0-9._-]*?__[A-Za-z0-9][A-Za-z0-9_-]*$|^[A-Za-z0-9][A-Za-z0-9_-]* \([^()]+ MCP Server\)$/
/**
 * How agents title their own file and fetch tools: the verb, capitalised, then what it works on. A tool server's tool
 * is named as an identifier (`read_file`, `fetch_doc`), which one agent shows bare. A content search is also titled
 * as its command line, `grep …`.
 */
const FILE_TOOL = /^(?:(?:Read|Write|Edit|Delete|Move|List|LS|Ls|Glob|Grep|Find|Search)(?: |$)|grep )/
const FETCH_TOOL = /^(?:Fetch|WebFetch)(?: |$)/
const FILE_KEYS = ['file_path', 'filePath', 'notebook_path', 'target_file', 'path', 'file']

/**
 * What `approval` names outside the project or on the network. `item` is the transcript item the request belongs to,
 * where a file or fetch tool's own arguments are.
 */
export const approvalReach = (approval: Approval, ground: ReachGround, item?: AgentItem | null): Reach => {
  if (approval.type === 'userInput' || approval.type === 'elicitation') return NOTHING
  // The desk's own questions name what they are about in their own words. A tool server's arguments are its own: a
  // command in them runs wherever the server does, and a link is only something it was handed.
  if (approval.type === 'permission' && (approval.gateway || approval.browser || approval.networkAccess ||
      approval.asks === 'action' || approval.asks === 'tool' || SERVER_TOOL.test(approval.summary.trim()))) return NOTHING
  const found: Found = { paths: new Set(), hosts: new Set() }
  const path = (value: string): void => {
    const one = outside(value, ('cwd' in approval ? approval.cwd : null) || ground.cwd, ground)
    if (one !== null) found.paths.add(one)
  }
  // A request that does not say where it runs gives a relative path nowhere to start.
  const runsIn = ('cwd' in approval ? approval.cwd : null) || null
  const command = (line: string, from: string | null): void => readLine(line, from, ground, isWindows(from ?? ground.cwd), found, 0)
  const change = (one: { readonly path: string; readonly kind: { readonly type: string; readonly movePath?: string | null } }): void => {
    path(one.path)
    if (one.kind.type === 'update' && one.kind.movePath) path(one.kind.movePath)
  }

  let runs = false
  if (approval.type === 'command') {
    runs = true
    if (approval.kind !== 'stdin') command(approval.command, runsIn)
  } else if (approval.type === 'permission' && approval.asks === 'command') {
    runs = true
    if (approval.command) command(approval.command, runsIn)
  } else approval.changes?.forEach(change)
  if (approval.type === 'fileChange' && approval.grantRoot) path(approval.grantRoot)
  // The line of a skill's own shell command, shown as a fact. The card's `File` facts are its `changes`, read above.
  if (approval.type === 'permission') {
    for (const fact of approval.facts ?? []) {
      if (fact.label === 'Command') command(fact.full ?? fact.value, runsIn ?? ground.cwd)
    }
  }

  if (item?.type === 'fileChange') item.changes.forEach(change)
  else if (item?.type === 'toolCall' && item.source.kind === 'builtin' && !SERVER_TOOL.test(item.tool) &&
      typeof item.args === 'object' && item.args !== null) {
    const args = item.args as Record<string, unknown>
    for (const key of FILE_TOOL.test(item.tool) ? FILE_KEYS : []) {
      const value = args[key]
      if (typeof value === 'string' && value.trim()) path(value)
    }
    for (const key of FETCH_TOOL.test(item.tool) ? ['url', 'uri', 'href'] : []) {
      const value = args[key]
      if (typeof value === 'string' && NETWORK.test(value)) host(found, value)
    }
  }

  const runsOutside = runs && runsIn ? outside(runsIn, ground.cwd, ground) : null
  return { paths: [...found.paths], hosts: [...found.hosts], runsOutside }
}
