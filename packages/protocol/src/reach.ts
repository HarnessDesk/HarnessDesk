/**
 * What a request reaches that a person should be told before saying yes: a folder outside the project, a host on the
 * network. Read from the text of the request and nothing else: nothing is run, and no path is looked up on disk.
 *
 * **These are marks, never a verdict.** Only what can be read for certain is named, so an empty answer says nothing
 * about the request. No caller may word it as "stays inside", and nothing here decides whether a request is asked,
 * allowed or refused.
 *
 * Why not the phone's readers (`phone-thread.ts`, `phone-redact.ts`): they answer the opposite question, whether
 * every word of a line is understood, and give up on the first redirect or substitution. This one has to find the
 * certain words in a line it cannot wholly read.
 */

import type { Approval } from './approval.js'
import type { AgentItem } from './items.js'
import { PATH_KEYS, toolCallVerb } from './tool-activity.js'

export interface ReachGround {
  /** The conversation's folder: where a relative path starts when a request names no folder of its own. */
  readonly cwd: string | null
  /** The person's home, for `~`. */
  readonly home: string | null
  /** The folders that are the project: its checkouts and what is linked into it. None known marks no path. */
  readonly roots: readonly string[]
}

export interface Reach {
  /** Folders outside the project, absolute, as the request's text places them. */
  readonly folders: readonly string[]
  /** Hosts of the addresses named, without user, password, port or path. */
  readonly hosts: readonly string[]
  /** The folder a command runs in, when that is outside. It is not repeated in `folders`. */
  readonly runsOutside: string | null
}

// ------------------------------------------------------------------------------------------------------------ paths

const DRIVE = /^[A-Za-z]:[\\/]/
const isWindows = (path: string | null | undefined): boolean => !!path && (DRIVE.test(path) || path.startsWith('\\\\'))
const DEVICES = /^\/dev\/(?:null|zero|stdin|stdout|stderr|tty|random|urandom|fd\/\d+)$/

/** `path` as one absolute spelling with `/` between its parts and no `.` or `..` left; null when it cannot be placed. */
const absolute = (path: string, base: string | null, home: string | null): string | null => {
  let text = path
  const windows = isWindows(base) || isWindows(home) || isWindows(path)
  if (windows) text = text.replaceAll('\\', '/')
  if (text === '~' || text.startsWith('~/')) {
    if (!home) return null
    text = `${windows ? home.replaceAll('\\', '/') : home}${text.slice(1)}`
  } else if (text.startsWith('~')) return null
  let prefix = /^(?:[A-Za-z]:\/|\/\/[^/]+\/[^/]+\/?|\/)/.exec(text)?.[0]
  if (prefix === undefined) {
    // `C:notes` is relative to a drive's own folder, which nothing here knows.
    if (/^[A-Za-z]:/.test(text) && windows) return null
    const from = base ? absolute(base, null, home) : null
    if (from === null) return null
    text = `${from.replace(/\/$/, '')}/${text}`
    prefix = /^(?:[A-Za-z]:\/|\/\/[^/]+\/[^/]+\/?|\/)/.exec(text)![0]
  }
  const parts: string[] = []
  for (const part of text.slice(prefix.length).split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') parts.pop()
    else parts.push(part)
  }
  const head = prefix.endsWith('/') ? prefix : `${prefix}/`
  return parts.length ? head + parts.join('/') : head.startsWith('//') ? head.slice(0, -1) : head
}

const within = (path: string, root: string): boolean => {
  const drive = DRIVE.test(root) || root.startsWith('//')
  const child = drive ? path.toLowerCase() : path
  const parent = (drive ? root.toLowerCase() : root).replace(/\/$/, '')
  return child === parent || child.startsWith(`${parent}/`)
}

const rootsOf = (ground: ReachGround): readonly string[] =>
  ground.roots.flatMap(root => { const placed = absolute(root, null, ground.home); return placed === null ? [] : [placed] })

/** The folder that holds `path`; `path` itself where the folder above it is the top of the disk, which says nothing. */
const holding = (path: string): string => {
  const parent = path.slice(0, path.lastIndexOf('/'))
  return parent === '' || /^[A-Za-z]:$/.test(parent) || /^\/\/[^/]*$/.test(parent) ? path : parent
}

const spelled = (path: string): string => DRIVE.test(path) || path.startsWith('//') ? path.replaceAll('/', '\\') : path

/** The folder to name for `path` when it lies outside the project, else null. `whole`: the path is a folder itself. */
const folderOutside = (path: string, base: string | null, ground: ReachGround, roots: readonly string[], whole: boolean): string | null => {
  if (!roots.length) return null
  const placed = absolute(path, base, ground.home)
  if (placed === null || DEVICES.test(placed) || roots.some(root => within(placed, root))) return null
  const folder = whole || /(?:^|[\\/])(?:\.{1,2})?$/.test(path) || path === '~' ? placed : holding(placed)
  return spelled(folder)
}

/** Whether one path an agent named outright (a folder it asks for) is outside the project. False when unknown. */
export const outsideProject = (path: string, ground: ReachGround): boolean =>
  /^(?:\/|~|\.\.|[A-Za-z]:[\\/]|\\\\)/.test(path) && folderOutside(path, ground.cwd, ground, rootsOf(ground), true) !== null

// -------------------------------------------------------------------------------------------------------- addresses

const SCHEME = /^(?:git\+)?(?:https?|ssh|git|ftps?|sftp):\/\//i
const HOST = /^(?:\[[0-9A-Fa-f:.]+\]|[\p{L}\p{N}_](?:[\p{L}\p{N}_.-]*[\p{L}\p{N}_])?\.?)$/u

const cleanHost = (host: string): string | null => HOST.test(host) ? host.replace(/\.$/, '').toLowerCase() : null

/**
 * The host of a `scheme://` address. Null when it cannot be read without risking part of a password: a `/`, `?` or `#`
 * inside one ends the authority early, which leaves `user:pass` looking like `host:port` or an `@` further on.
 */
const hostOfAddress = (address: string): string | null => {
  const rest = address.slice(address.indexOf('//') + 2)
  const end = rest.search(/[/?#]/)
  const authority = end < 0 ? rest : rest.slice(0, end)
  const at = authority.lastIndexOf('@')
  const parts = /^(\[[^\]]*\]|[^:]*)(?::(\d*))?$/.exec(authority.slice(at + 1))
  if (!parts) return null
  if (at < 0 && parts[2] !== undefined && rest.slice(authority.length).includes('@')) return null
  return cleanHost(parts[1]!)
}

// A scheme-less word is a host only when its ending is no file's.
const NAMED_HOST = /^(?:(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:com|org|net|io|dev|app|ai|edu|gov|co|uk|de|fr|jp|cn|ca|au)|localhost|(?:\d{1,3}\.){3}\d{1,3})$/i
/** `user@host`, then a path for the programs that write one after a colon. */
const AT_HOST = /^[A-Za-z0-9_.-]+@((?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,})(:(?!\/\/).*)?$/
/** Options of `curl` and `wget` that take no word of their own, so the word after one can be the address. */
const BARE_OPTIONS = /^(?:-[sSLfkIivqg#]+|--(?:silent|location|fail|compressed|insecure|head|verbose|show-error|quiet|globoff|fail-with-body))$/

// ------------------------------------------------------------------------------------------------------- a command

interface Word {
  readonly text: string
  /** Where the first part the shell still has to work out begins (`$x`, `$(…)`); -1 when there is none. */
  readonly open: number
  /** Where the first unquoted pattern character is; -1 when there is none. */
  readonly glob: number
  /** A here-string or here-document delimiter: words, not a place. */
  readonly data?: true
}

const DEPTH = 8

/** The end of a `$(…)` opened just before `from`, or of a backtick run. -1 when it never closes. */
const closing = (line: string, from: number, tick: boolean): number => {
  let depth = 1, quote = ''
  for (let at = from; at < line.length; at++) {
    const char = line[at]!
    if (char === '\\' && quote !== "'") at++
    else if (quote) { if (char === quote) quote = '' }
    else if (tick) { if (char === '`') return at }
    else if (char === "'" || char === '"') quote = char
    else if (char === '(') depth++
    else if (char === ')' && --depth === 0) return at
  }
  return -1
}

/** A line's simple commands, each as its words. Text the shell only reads as data is left out. */
const commandsOf = (line: string, windows: boolean, depth: number, into: Word[][]): Word[][] => {
  let words: Word[] = []
  let text = '', quote = '', started = false, open = -1, glob = -1, data = false
  const heredocs: { end: string; tabs: boolean }[] = []
  let heredoc: { tabs: boolean } | null = null
  const word = (): void => {
    if (started) {
      if (heredoc) heredocs.push({ end: text, tabs: heredoc.tabs })
      words.push({ text, open, glob, ...(data || heredoc ? { data: true as const } : {}) })
      heredoc = null
      data = false
    }
    text = ''; started = false; open = -1; glob = -1
  }
  const command = (): void => {
    word()
    if (words.length) into.push(words)
    words = []
  }
  const put = (char: string): void => { text += char; started = true }
  const unknown = (): void => { if (open < 0) open = text.length; started = true }

  for (let at = 0; at < line.length; at++) {
    const char = line[at]!, next = line[at + 1]
    if (quote === "'") { if (char === "'") quote = ''; else put(char); continue }
    if (char === '\\' && !windows) {
      if (next === undefined) continue
      if (quote === '"' && !['$', '`', '"', '\\', '\n'].includes(next)) put(char)
      else { if (next !== '\n') put(next); at++ }
      continue
    }
    if ((char === '$' && next === '(') || (char === '`' && !windows)) {
      const tick = char === '`', from = at + (tick ? 1 : 2), end = closing(line, from, tick)
      unknown()
      if (end < 0) break
      if (depth < DEPTH) commandsOf(line.slice(from, end), windows, depth + 1, into)
      at = end
      continue
    }
    if (char === '$') { unknown(); put(char); continue }
    if (quote) { if (char === quote) quote = ''; else put(char); continue }
    if (char === '"' || (char === "'" && !windows)) { quote = char; started = true; continue }
    if (char === '\n') {
      command()
      // A here-document's body is what a program reads, not words of the line. One that never ends is not skipped.
      for (const doc of heredocs.splice(0)) {
        let from = at + 1
        while (from <= line.length) {
          const stop = line.indexOf('\n', from), row = line.slice(from, stop < 0 ? line.length : stop)
          if ((doc.tabs ? row.replace(/^\t+/, '') : row) === doc.end) { at = stop < 0 ? line.length : stop; break }
          if (stop < 0) break
          from = stop + 1
        }
      }
      continue
    }
    if (char === ' ' || char === '\t' || char === '\r') { word(); continue }
    if (char === '#' && !started) {
      const stop = line.indexOf('\n', at)
      at = stop < 0 ? line.length : stop - 1
      continue
    }
    if (char === '<' && next === '<') {
      word()
      if (line[at + 2] === '<') { data = true; at += 2 }
      else { const tabs = line[at + 2] === '-'; heredoc = { tabs }; at += tabs ? 2 : 1 }
      continue
    }
    if (char === '<' || char === '>') { word(); continue }
    if (char === '&' && next === '>') { word(); continue }
    if (char === ';' || char === '&' || char === '|' || char === '(' || char === ')') { command(); continue }
    if ((char === '*' || char === '?' || char === '[' || char === '{') && glob < 0) glob = text.length
    put(char)
  }
  command()
  return into
}

const nameOf = (program: string): string => program.slice(Math.max(program.lastIndexOf('/'), program.lastIndexOf('\\')) + 1).toLowerCase()

/** The script a shell was handed, and where the wrapper starts, so its own path is not read as something reached. */
const wrapped = (words: readonly Word[]): { at: number; script: string; windows: boolean } | null => {
  let at = 0
  while (at < words.length && (/^[A-Za-z_]\w*=/.test(words[at]!.text) || ['env', 'sudo', 'exec', 'command', 'nohup', 'time'].includes(nameOf(words[at]!.text)))) at++
  const name = nameOf(words[at]?.text ?? '')
  const posix = /^(?:ba|z|k|da|fi)?sh(?:\.exe)?$/.test(name)
  const windows = /^(?:powershell|pwsh|cmd)(?:\.exe)?$/.test(name)
  if (!posix && !windows) return null
  for (let flag = at + 1; flag < words.length; flag++) {
    const option = words[flag]!.text.toLowerCase()
    if (posix && /^-[a-z]*c[a-z]*$/.test(option)) {
      const script = words[flag + 1]
      return script ? { at, script: script.text, windows: false } : null
    }
    if (windows && (option === '-command' || option === '-c' || option === '/c')) {
      return { at, script: words.slice(flag + 1).map(one => one.text).join(' '), windows: true }
    }
    if (posix ? !option.startsWith('-') : !/^[-/]/.test(option)) return null
  }
  return null
}

/** What a word points at once an `--option=` or `NAME=` before it is set aside. */
const valueOf = (word: Word): Word => {
  const lead = /^(?:--?[A-Za-z0-9][\w.-]*|[A-Za-z_]\w*)=/.exec(word.text)?.[0].length ?? 0
  return lead === 0 ? word : {
    ...word, text: word.text.slice(lead),
    open: word.open < 0 ? -1 : Math.max(0, word.open - lead), glob: word.glob < 0 ? -1 : Math.max(0, word.glob - lead),
  }
}

const pathIn = (word: Word, windows: boolean): { path: string; whole: boolean } | null => {
  let path = word.text
  // An address of any kind, or a remote's `host:path`, is no folder here, and may carry a password.
  if (word.open >= 0 || path.includes('://') || /^[^/\\]{2,}:/.test(path)) return null
  const shaped = windows
    ? DRIVE.test(path) || /^\\\\[^\\]/.test(path) || /^~(?:$|[\\/])/.test(path) || /(?:^|[\\/])\.\.(?:$|[\\/])/.test(path)
    : /^(?:\/(?!\/)|~(?:$|\/))/.test(path) || /(?:^|\/)\.\.(?:$|\/)/.test(path)
  if (!shaped) return null
  // Quoted, these are a program's own text (an `awk` or `sed` script, a comment), not a name anyone gave a folder.
  if (word.glob < 0) return /[\^$|;<>*?{}\n\r\t]/.test(path) || path.startsWith('/*') ? null : { path, whole: false }
  // A pattern names no one file: only the folder written before it is certain.
  const cut = Math.max(path.lastIndexOf('/', word.glob), windows ? path.lastIndexOf('\\', word.glob) : -1)
  path = path.slice(0, cut + 1)
  return path === '' ? null : { path, whole: true }
}

const hostIn = (words: readonly Word[], at: number, program: string): string | null => {
  const word = valueOf(words[at]!)
  // A sentence that mentions an address is not one.
  if (/\s/.test(word.text)) return null
  if (SCHEME.test(word.text)) {
    // What the shell still has to work out may follow the host, never be part of it.
    if (word.open >= 0 && !/\/\/[^/?#]+[/?#]/.test(word.text.slice(0, word.open))) return null
    return hostOfAddress(word.text)
  }
  if (at === 0 || word.open >= 0) return null
  const remote = AT_HOST.exec(word.text)
  if (remote) {
    const colon = remote[2] !== undefined
    return (colon ? ['git', 'scp', 'rsync'] : ['ssh', 'sftp']).includes(program) ? cleanHost(remote[1]!) : null
  }
  if (program !== 'curl' && program !== 'wget') return null
  const before = words[at - 1]!.text
  if (at > 1 && before.startsWith('-') && !BARE_OPTIONS.test(before)) return null
  const bare = /^([^/:@]+)(?::\d+)?(?:\/.*)?$/.exec(word.text)
  return bare && NAMED_HOST.test(bare[1]!) ? cleanHost(bare[1]!) : null
}

interface Found { readonly folders: Set<string>; readonly hosts: Set<string> }

const readCommand = (line: string, base: string | null, ground: ReachGround, roots: readonly string[], windows: boolean, depth: number, found: Found): void => {
  for (const words of commandsOf(line, windows, depth, [])) {
    const wrapper = depth < DEPTH ? wrapped(words) : null
    if (wrapper) readCommand(wrapper.script, base, ground, roots, windows || wrapper.windows, depth + 1, found)
    const program = nameOf(words.find(one => !/^[A-Za-z_]\w*=/.test(one.text))?.text ?? '').replace(/\.exe$/, '')
    for (let at = 0; at < words.length; at++) {
      const word = words[at]!
      // The launcher, the shell and its flag, and the script just read. A redirect after it is still the line's own.
      if (word.data || (wrapper && (word.text === wrapper.script || (at <= wrapper.at + 1 && !word.text.includes('='))))) continue
      const host = hostIn(words, at, program)
      if (host !== null) { found.hosts.add(host); continue }
      const path = pathIn(valueOf(word), windows)
      if (!path) continue
      const folder = folderOutside(path.path, base, ground, roots, path.whole || words[at - 1]?.text === 'cd')
      if (folder !== null) found.folders.add(folder)
    }
  }
}

// -------------------------------------------------------------------------------------------------------- a request

const NOTHING: Reach = { folders: [], hosts: [], runsOutside: null }

/**
 * What `approval` names outside the project or on the network. `item` is the transcript item the request belongs to,
 * where a file or fetch tool's own arguments are.
 */
export const approvalReach = (approval: Approval, ground: ReachGround, item?: AgentItem | null): Reach => {
  if (approval.type === 'userInput' || approval.type === 'elicitation') return NOTHING
  // The desk's own questions name what they are about in their own words.
  if (approval.type === 'permission' && (approval.gateway || approval.browser || approval.networkAccess || approval.asks === 'action')) return NOTHING
  const roots = rootsOf(ground)
  const found: Found = { folders: new Set(), hosts: new Set() }
  const base = ('cwd' in approval ? approval.cwd : null) || ground.cwd
  const path = (value: string, whole = false): void => {
    const folder = folderOutside(value, base, ground, roots, whole)
    if (folder !== null) found.folders.add(folder)
  }
  const command = (line: string): void => readCommand(line, base, ground, roots, isWindows(base), 0, found)

  let runs = false
  if (approval.type === 'command') {
    runs = true
    if (approval.kind !== 'stdin') command(approval.command)
  } else if (approval.type === 'fileChange' || approval.changes?.length) {
    for (const change of approval.changes ?? []) {
      path(change.path)
      if (change.kind.type === 'update' && change.kind.movePath) path(change.kind.movePath)
    }
    if (approval.type === 'fileChange' && approval.grantRoot) path(approval.grantRoot, true)
  } else if (approval.asks === 'command') {
    runs = true
    if (approval.command) command(approval.command)
  }
  if (approval.type === 'permission') {
    for (const fact of approval.facts ?? []) {
      if (fact.label === 'Command') command(fact.full ?? fact.value)
      else if (/^File( \d+)?$/.test(fact.label)) path(fact.value)
      else if (fact.label === 'Address' && SCHEME.test(fact.value)) {
        const host = hostOfAddress(fact.value)
        if (host !== null) found.hosts.add(host)
      }
    }
  }

  if (item?.type === 'fileChange') {
    for (const change of item.changes) {
      path(change.path)
      if (change.kind.type === 'update' && change.kind.movePath) path(change.kind.movePath)
    }
  } else if (item?.type === 'toolCall' && typeof item.args === 'object' && item.args !== null) {
    const args = item.args as Record<string, unknown>
    const verb = toolCallVerb(item)
    if (verb === 'read' || verb === 'search' || verb === 'fileChange') {
      for (const key of PATH_KEYS) {
        const value = args[key]
        // A search looks through a folder; a read or an edit names a file.
        if (typeof value === 'string' && value.trim()) path(value, verb === 'search')
      }
    }
    for (const key of ['url', 'uri', 'href']) {
      const value = args[key]
      const host = typeof value === 'string' && SCHEME.test(value) ? hostOfAddress(value) : null
      if (host !== null) found.hosts.add(host)
    }
  }

  const folder = runs && approval.type !== 'fileChange' && approval.cwd ? folderOutside(approval.cwd, ground.cwd, ground, roots, true) : null
  if (folder !== null) found.folders.delete(folder)
  return { folders: [...found.folders], hosts: [...found.hosts], runsOutside: folder }
}
