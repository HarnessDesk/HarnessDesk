import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { access, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'

import { HARDENED_GIT_CONFIG, automaticMutationConfig } from './git-hardening.js'
import { parsePorcelain, type PorcelainEntry } from './porcelain.js'
import { gitLink, HistoryUnread, type Checkout } from './worktree-entry.js'

const execute = promisify(execFile)
const commandAt = (args: readonly string[]): number => {
  for (let i = 0; i < args.length; i++) {
    if (['-c', '-C', '--git-dir', '--work-tree', '--namespace', '--config-env'].includes(args[i]!)) i++
    else if (!args[i]!.startsWith('-')) return i
  }
  return -1
}
interface ReadOptions {
  readonly timeout?: number
  readonly maxBuffer?: number
  readonly signal?: AbortSignal
  readonly killSignal?: NodeJS.Signals
  readonly env?: NodeJS.ProcessEnv
  /**
   * Git's own folder for the checkout in `cwd`, when the caller knows it. Git
   * then looks for neither: a folder that was renamed is not written into its
   * entry, and no setting (`core.worktree`) puts another folder in its place.
   * Such a read decides about a removal, so a warning is a failure: Git warns
   * about a folder it may not open, leaves it out, and reports success.
   */
  readonly entry?: string
}
/** Apply the requested abort signal even when execFile uses killSignal only for its own timeout. */
const exec = (file: string, args: readonly string[], options: ReadOptions & { readonly cwd?: string }) => {
  const pending = execute(file, args, options)
  const { signal, killSignal } = options
  if (signal && killSignal) {
    const stop = (): void => { if (pending.child.exitCode === null) pending.child.kill(killSignal) }
    signal.addEventListener('abort', stop, { once: true })
    pending.child.once('close', () => signal.removeEventListener('abort', stop))
    if (signal.aborted) stop()
  }
  return pending
}

/** What a read of our own leaves alone: it answers from what is on this disk, and asks nobody anything. */
const LOCAL_ONLY = { GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' } as const

type Output = { readonly stdout: string; readonly stderr: string }
type ChunkReader = (chunk: Buffer) => void | Promise<void>
type Setting = { readonly key: string; readonly value: string | null }
/** Standard input comes from one place: bytes written once, or the output of another git command. */
type StreamSource =
  | { readonly input?: string | Buffer; readonly feed?: undefined }
  | { readonly feed: readonly string[]; readonly input?: undefined }
type StreamOptions = StreamSource & {
  /** Variables added to the view's environment for this command only. */
  readonly env?: NodeJS.ProcessEnv
}
/**
 * The filter definitions the person wrote in their own configuration, and the
 * drivers among them that name a program to run.
 */
interface Trusted {
  /** In the order git would apply them: the system file's, then the global files'. */
  readonly settings: readonly (Setting & { readonly name: string; readonly variable: string })[]
  readonly drivers: ReadonlySet<string>
}
interface View {
  readonly root: string
  readonly gitDir: string
  readonly settings: readonly Setting[]
  readonly trusted: Trusted
  /** One command, its output held and bounded by the caller's `maxBuffer`. */
  run(args: readonly string[], input?: string, env?: NodeJS.ProcessEnv, mayWarn?: boolean): Promise<Output>
  /** The same command for a caller that starts Git itself. */
  command(args: readonly string[]): { readonly argv: readonly string[]; readonly env: NodeJS.ProcessEnv }
  /**
   * One command whose output is handed over as it arrives and never held, so
   * none of it counts against `maxBuffer`. That limit bounds what the host
   * returns to a caller, not what it reads to decide what to return: a status
   * has to look at every index entry however small its own answer is.
   */
  stream(args: readonly string[], onData: ChunkReader, options?: StreamOptions): Promise<void>
}

const STDERR_KEPT = 64 * 1024

/** A successful command that warned did not read everything. */
export class GitWarning extends Error {}
const refuseWarning = (stderr: string): void => { if (stderr.trim()) throw new GitWarning(stderr.trim()) }

/**
 * Start git, and settle at its `close` the way `exec` does: quietly after a
 * clean exit, otherwise with an error that carries the exit `code`, or `killed`
 * and `signal` when a timeout stopped it, or the abort error. Settling only
 * after `close` means nothing the process was writing outlives the caller.
 */
const launch = (
  argv: readonly string[],
  limits: { readonly env: NodeJS.ProcessEnv; readonly timeout: number; readonly signal?: AbortSignal; readonly killSignal?: NodeJS.Signals; readonly strict?: boolean },
  stdin: { readonly mode: 'ignore' | 'pipe'; readonly input?: string | Buffer },
  onData?: ChunkReader,
): { readonly child: ChildProcess; readonly closed: Promise<void> } => {
  const child: ChildProcess = spawn('git', argv, { ...limits, stdio: [stdin.mode, 'pipe', 'pipe'] })
  let failure: unknown
  let stderr = ''
  child.stderr!.setEncoding('utf8')
  child.stderr!.on('data', (text: string) => { if (stderr.length < STDERR_KEPT) stderr += text })
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(resolve => {
    child.on('error', (error) => { failure ??= error })
    child.once('close', (code, signal) => resolve({ code, signal }))
  })
  const reading = onData && (async () => {
    try {
      for await (const chunk of child.stdout!) await onData(chunk)
    } catch (error) {
      failure ??= error
      child.kill()
    }
  })()
  const closed = Promise.all([exited, reading]).then(([{ code, signal }]) => {
    if (failure !== undefined) throw failure
    if (code !== 0) {
      throw Object.assign(new Error(`Command failed: git ${argv.join(' ')}\n${stderr}`), { code, signal, killed: child.killed, stderr })
    }
    if (limits.strict) refuseWarning(stderr)
  })
  if (stdin.mode === 'pipe') {
    child.stdin!.on('error', () => {}) // the process result owns a refusal
    if (stdin.input !== undefined) child.stdin!.end(stdin.input)
  }
  return { child, closed }
}

/** NUL-terminated fields across chunks. `ended` says whether the last one was terminated. */
const nulFields = (onField: (field: Buffer) => void) => {
  let tail: Buffer = Buffer.alloc(0)
  return {
    push: (chunk: Buffer): void => {
      let start = 0
      for (let end = chunk.indexOf(0); end >= 0; end = chunk.indexOf(0, start)) {
        onField(tail.length > 0 ? Buffer.concat([tail, chunk.subarray(start, end)]) : chunk.subarray(start, end))
        tail = Buffer.alloc(0)
        start = end + 1
      }
      if (start < chunk.length) tail = Buffer.concat([tail, chunk.subarray(start)])
    },
    ended: (): boolean => tail.length === 0,
  }
}

const settingsOf = (text: string): Setting[] => text.split('\0').filter(Boolean).map(field => {
  const at = field.indexOf('\n')
  return at < 0 ? { key: field, value: null } : { key: field.slice(0, at), value: field.slice(at + 1) }
})
const valueOf = (settings: readonly Setting[], key: string): string | undefined =>
  settings.findLast(setting => setting.key === key)?.value ?? undefined
const quote = (value: string): string => `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\n', '\\n').replaceAll('\t', '\\t').replaceAll('\b', '\\b')}"`

/** One setting as a config file spells it, or a refusal when its name could not be written back as it was. */
const entryOf = (key: string, value: string | null): string => {
  const first = key.indexOf('.')
  const last = key.lastIndexOf('.')
  const section = key.slice(0, first).toLowerCase()
  const variable = key.slice(last + 1)
  if (!/^[a-z0-9-]+$/.test(section) || !/^[a-z][a-z0-9-]*$/i.test(variable)) {
    throw new Error('Git configuration could not be copied for this read.')
  }
  const subsection = first === last ? '' : ` ${quote(key.slice(first + 1, last))}`
  return `[${section}${subsection}]\n${variable}${value === null ? '' : ` = ${quote(value)}`}\n`
}

/**
 * Flatten includes once. The consumer has no includes, no live config path and
 * none of the repository's filter definitions: the ones it may use are the
 * person's own (`userFilters`), added by `withView`.
 */
const sanitizedConfig = (settings: readonly Setting[], commands: boolean): string => settings.map(({ key, value }) => {
  const first = key.indexOf('.')
  const last = key.lastIndexOf('.')
  const section = key.slice(0, first).toLowerCase()
  if (section === 'filter') {
    // Retain the existing refusal for names command-line overrides cannot represent.
    if (key.slice(first + 1, last).includes('=')) throw new Error('This git filter name cannot be disabled for an automatic read.')
    return ''
  }
  // Reads leave the repository's own commands alone.
  if (section === 'hook' && !commands) return ''
  if (section === 'include' || section === 'includeif' || key.toLowerCase() === 'extensions.worktreeconfig') return ''
  return entryOf(key, value)
}).join('')

/** The program-naming variables of a filter driver; the others only qualify how it is used. */
const DRIVER_COMMANDS: ReadonlySet<string> = new Set(['clean', 'smudge', 'process'])

/** How git reads a switch taken from the environment: a word or a number, anything else being off. */
const switchedOn = (value: string | undefined): boolean =>
  value !== undefined && (/^(true|yes|on)$/i.test(value) || (/^[+-]?\d+$/.test(value) && Number(value) !== 0))

/** What Git says when an explicitly selected config file is absent. */
const NO_CONFIG_FILE = /unable to read config file '.*': No such file or directory/

/**
 * The filter definitions in the person's own configuration, which are the only
 * ones an automatic read or checkout may run. They are read apart from the
 * repository by the `--system` and `--global` scopes alone, with its folder
 * as the working directory so conditional includes can match it; onbranch includes
 * select using the repository HEAD. Nothing in
 * the repository configuration can add to them or stand in front of them.
 * The system file is skipped when the environment says git would skip it too,
 * and a file that is not there is no definition. Any other failure fails the read.
 */
const userFilters = async (cwd: string, options: ReadOptions): Promise<Trusted> => {
  const source = options.env ?? process.env
  // Only the locations of the person's config files survive from Git variables.
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(source).filter(([key]) =>
    !key.startsWith('GIT_') || key === 'GIT_CONFIG_GLOBAL' || key === 'GIT_CONFIG_SYSTEM'))
  env['LC_ALL'] = 'C' // the wording of an absent file below
  if (options.entry) Object.assign(env, { GIT_DIR: options.entry, GIT_WORK_TREE: cwd })
  const settings: Trusted['settings'][number][] = []
  for (const scope of ['--system', '--global']) {
    // `--system` reads its file whatever GIT_CONFIG_NOSYSTEM says, so the switch is honoured here.
    if (scope === '--system' && switchedOn(source['GIT_CONFIG_NOSYSTEM'])) continue
    let listed: string
    try {
      listed = (await exec('git', [...HARDENED_GIT_CONFIG, 'config', scope, '--null', '--list', '--includes'], {
        cwd: options.entry ?? cwd, env, signal: options.signal, killSignal: options.killSignal,
        timeout: options.timeout ?? 20_000, maxBuffer: options.maxBuffer ?? 32 * 1024 * 1024,
      })).stdout
    } catch (error) {
      const { code, stderr } = error as { code?: unknown; stderr?: unknown }
      if (code === 128 && typeof stderr === 'string' && NO_CONFIG_FILE.test(stderr)) continue
      throw error
    }
    for (const setting of settingsOf(listed)) {
      const first = setting.key.indexOf('.')
      const last = setting.key.lastIndexOf('.')
      if (first < 0 || first === last || setting.key.slice(0, first).toLowerCase() !== 'filter') continue
      entryOf(setting.key, setting.value) // refuses a name that could not be written back
      settings.push({ ...setting, name: setting.key.slice(first + 1, last), variable: setting.key.slice(last + 1).toLowerCase() })
    }
  }
  // A driver exists where a program is named, the last word on each variable being the one that counts.
  const latest = new Map<string, string>()
  for (const { name, variable, value } of settings) latest.set(`${name}\0${variable}`, value ?? '')
  const drivers = new Set<string>()
  for (const [id, value] of latest) {
    const [name, variable] = id.split('\0') as [string, string]
    if (DRIVER_COMMANDS.has(variable) && value !== '') drivers.add(name)
  }
  return { settings, drivers }
}

/**
 * The person's filters as config text. A read that only compares files leaves
 * `required` out and switches it off: a program that has gone missing then
 * costs the conversion, which shows as a change, rather than the whole read.
 * A checkout that writes files keeps the person's setting, so a conversion
 * that fails stops the checkout instead of leaving files unconverted.
 */
const trustedConfig = (trusted: Trusted, materialize: boolean): string => {
  const names = new Set<string>()
  const kept = trusted.settings.map(({ key, value, name, variable }) => {
    names.add(name)
    return !materialize && variable === 'required' ? '' : entryOf(key, value)
  }).join('')
  return materialize ? kept : kept + [...names].map((name) => entryOf(`filter.${name}.required`, 'false')).join('')
}

/** Where a checkout's own Git folder is, read from the checkout as Git would. */
export const gitDirOf = async (folder: string): Promise<string> => {
  const file = join(folder, '.git')
  return (await lstat(file)).isDirectory() ? file : gitLink(file, await readFile(file, 'utf8'))
}

/** The folder a worktree's entry shares with its repository. Any other checkout has only its own. */
const commonDirOf = async (entry: string): Promise<string> => {
  const named = await readFile(join(entry, 'commondir'), 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return ''
    throw error
  })
  return resolve(entry, named.replace(/\r?\n$/, ''))
}

/**
 * Share repository data, never its configuration. A private Git directory
 * keeps refs, objects and the index readable without consulting config again.
 * Optional index writes and lazy fetching are disabled for the whole read.
 *
 * The one part of the person's own configuration it carries over is their
 * filter definitions (`userFilters`), which a status or a checkout needs in
 * order to see a converted file as git does. `trusted` hands over a set
 * already read, as a submodule's view takes its parent's; `materialize` says
 * the view writes files, which is the one use that keeps a driver `required`.
 */
const withView = async <T>(
  cwd: string, options: ReadOptions, consume: (view: View) => Promise<T>,
  via: { readonly trusted?: Trusted; readonly materialize?: boolean; readonly commands?: boolean } = {},
): Promise<T> => {
  const { entry } = options
  const original = (args: readonly string[]) => exec('git', [
    ...(entry ? ['-C', entry, `--git-dir=${entry}`, `--work-tree=${cwd}`] : ['-C', cwd]), ...HARDENED_GIT_CONFIG, ...args,
  ], {
    ...options, timeout: options.timeout ?? 20_000, maxBuffer: options.maxBuffer ?? 32 * 1024 * 1024,
  })
  const [[root, dir, common], listed, trusted] = await Promise.all([
    entry ? Promise.all([realpath(cwd), entry, commonDirOf(entry)])
      : Promise.all(['--show-toplevel', '--git-dir', '--git-common-dir'].map(async flag =>
        (await original(['rev-parse', '--path-format=absolute', flag])).stdout.replace(/\n$/, ''))),
    original(['config', '--null', '--list', '--includes']).then(result => result.stdout),
    via.trusted ?? userFilters(cwd, options),
  ])
  const settings = settingsOf(listed)
  // The view has no HEAD of such a worktree, and would answer with another commit's files.
  if (entry && settings.some(({ key, value }) => key === 'extensions.refstorage' && value !== 'files')) throw new HistoryUnread('its repository keeps its history in a form that HarnessDesk does not read')
  const config = sanitizedConfig(settings, via.commands === true) + trustedConfig(trusted, via.materialize === true)
  const home = await mkdtemp(join(tmpdir(), 'hd-git-read-'))
  try {
    await writeFile(join(home, 'config'), config, { mode: 0o600 })
    await writeFile(join(home, 'HEAD'), await readFile(join(dir!, 'HEAD')))
    for (const name of ['objects', 'refs', 'packed-refs', 'shallow', 'reftable']) {
      await symlink(join(common!, name), join(home, name))
    }
    await symlink(join(dir!, 'index'), join(home, 'index'))
    for (const name of (await readdir(dir!)).filter(name => /^sharedindex\.[0-9a-f]+$/.test(name))) {
      await symlink(join(dir!, name), join(home, name))
    }
    await mkdir(join(home, 'info'))
    for (const name of ['exclude', 'attributes']) {
      await symlink(join(common!, 'info', name), join(home, 'info', name))
    }
    await symlink(join(dir!, 'info', 'sparse-checkout'), join(home, 'info', 'sparse-checkout'))
    const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(options.env ?? process.env).filter(([key]) => !key.startsWith('GIT_')))
    Object.assign(env, {
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_OPTIONAL_LOCKS: '0',
      ...LOCAL_ONLY, GIT_PAGER: 'cat',
      ...(options.env?.GIT_INDEX_FILE ? { GIT_INDEX_FILE: options.env.GIT_INDEX_FILE } : {}),
    })
    const argv = (args: readonly string[]) => [
      '-C', cwd, `--git-dir=${home}`, `--work-tree=${root}`, ...HARDENED_GIT_CONFIG, '-c', 'core.bare=false',
      // What tells an edited file from an untouched one is not the repository's to choose.
      '-c', 'core.trustctime=true', '-c', 'core.checkStat=default',
      // Kept for the folder's old name, Git warns that it cannot use the cache. A name in other letters is another name.
      ...(entry ? ['-c', 'core.untrackedCache=false', '-c', 'core.ignorecase=false'] : []), ...args,
    ]
    const timeout = options.timeout ?? 20_000
    return await consume({ root: root!, gitDir: dir!, settings, trusted, command: args => ({ argv: argv(args), env }), run: async (args, input, extra, mayWarn) => {
      const pending = exec('git', argv(args), {
        ...options, env: extra ? { ...env, ...extra } : env, timeout, maxBuffer: options.maxBuffer ?? 32 * 1024 * 1024,
      })
      const closed = new Promise<void>(resolve => pending.child.once('close', () => resolve()))
      if (input !== undefined) {
        pending.child.stdin?.on('error', () => {}) // the process result owns a refusal
        pending.child.stdin?.end(input)
      }
      // Keep the private view until an aborted process has finished writing.
      try {
        const output = await pending
        if (entry && !mayWarn) refuseWarning(output.stderr)
        return output
      } finally { await closed }
    }, stream: async (args, onData, streamOptions = {}) => {
      const limits = { env: streamOptions.env ? { ...env, ...streamOptions.env } : env, timeout, signal: options.signal, killSignal: options.killSignal, strict: entry !== undefined }
      const piped = streamOptions.feed !== undefined || streamOptions.input !== undefined
      const reader = launch(argv(args), limits, { mode: piped ? 'pipe' : 'ignore', input: streamOptions.input }, onData)
      const writer = streamOptions.feed ? launch(argv(streamOptions.feed), limits, { mode: 'ignore' }) : undefined
      if (writer) {
        const output = writer.child.stdout!
        const input = reader.child.stdin!
        // pipe() pauses the source when its destination disappears. Drain the
        // unread output so even a stopped writer can reach close.
        const drain = () => { output.unpipe(input); output.resume() }
        input.once('error', drain)
        input.once('close', drain)
        output.pipe(input)
      }
      // The first failure is the cause. Stopping the other end is how it learns of it:
      // a listing nobody reads would wait on its pipe, and a reader cannot tell a short listing.
      let cause: { readonly error: unknown } | undefined
      const failed = (error: unknown, other?: ChildProcess) => { cause ??= { error }; other?.kill() }
      await Promise.all([
        reader.closed.catch(error => failed(error, writer?.child)),
        writer?.closed.catch(error => failed(error, reader.child)),
      ])
      if (cause) throw cause.error
    } })
  } finally {
    await rm(home, { recursive: true, force: true })
  }
}

const NEEDS_FILTER = 'This checkout needs a git filter (such as LFS). Create it yourself so its files are converted.'

/**
 * Walk the target tree's attributes as they are listed, holding none of them.
 * Refuses at the first path that names a driver the person has not defined —
 * a name the repository alone defines, or one nobody does — and lets the ones
 * they have pass, to be converted by their program. Returns the paths whose
 * filter reads `unset` or `unspecified`. Git prints those words both for an
 * attribute that is off and for a driver literally called that, and `--all`
 * leaves out the unspecified ones, so only an explicit setting is ever returned.
 */
const unsetFilters = async (view: View): Promise<Buffer[]> => {
  const unset: Buffer[] = []
  let place = 0
  let path: Buffer = Buffer.alloc(0)
  let filter = false
  const fields = nulFields(field => {
    if (place === 0) path = field
    else if (place === 1) filter = field.toString('latin1') === 'filter'
    else if (filter) {
      const value = field.toString('latin1')
      if (value === 'unspecified' || value === 'unset') unset.push(Buffer.from(path))
      else {
        // Spelled exactly as git looks it up; bytes that are not text name nothing the person wrote.
        const name = field.toString('utf8')
        if (!view.trusted.drivers.has(name) || !Buffer.from(name).equals(field)) throw new Error(NEEDS_FILTER)
      }
    }
    place = (place + 1) % 3
  })
  await view.stream(['check-attr', '--cached', '--all', '-z', '--stdin'], fields.push, { feed: ['ls-files', '-z'] })
  if (!fields.ended() || place !== 0) throw new Error('Git ended its attribute listing in the middle of a record.')
  return unset
}

/**
 * Tell a driver literally named `unset` or `unspecified` from the attribute
 * being off, for the paths `unsetFilters` could not. Git's conversion does:
 * with required drivers of those names that have no command, it refuses a path
 * that names one. An empty file validates the attributes without reading data.
 */
const refuseLiteralDrivers = async (view: View, paths: readonly Buffer[], scratch: string): Promise<void> => {
  const sentinels = ['-c', 'filter.unset.required=true', '-c', 'filter.unspecified.required=true']
  // One question per line: `cat-file` drops leading blanks and a trailing CR and cannot hold a newline.
  const asked: Buffer[] = []
  const alone: Buffer[] = []
  for (const path of paths) {
    (path.includes(10) || path.at(-1) === 13 || path[0] === 32 || path[0] === 9 ? alone : asked).push(path)
  }
  if (asked.length > 0) {
    // The empty blob the questions name, kept apart from the repository's own objects.
    const store = join(scratch, 'objects')
    await mkdir(store)
    const blob = (await view.run(['hash-object', '-w', '--stdin'], '', { GIT_OBJECT_DIRECTORY: store })).stdout.trim()
    const lead = Buffer.from(`${blob} `)
    const input = Buffer.allocUnsafe(asked.reduce((size, path) => size + lead.length + path.length + 1, 0))
    let at = 0
    for (const path of asked) {
      at += lead.copy(input, at)
      at += path.copy(input, at)
      input[at++] = 10
    }
    const answers: Buffer[] = []
    await view.stream([...sentinels, 'cat-file', '--batch=ok', '--buffer', '--filters'], chunk => { answers.push(chunk) }, {
      input, env: { GIT_ALTERNATE_OBJECT_DIRECTORIES: store },
    })
    // One acknowledgement per path. A missing object prints a different line and still exits cleanly.
    if (!Buffer.concat(answers).equals(Buffer.from('ok\n\n'.repeat(asked.length)))) {
      throw new Error('The checkout could not be checked for git filters.')
    }
  }
  for (const path of alone) {
    const spelled = path.toString('utf8')
    if (!Buffer.from(spelled).equals(path)) throw new Error('The checkout could not be checked for git filters.')
    await view.run([...sentinels, 'hash-object', `--path=${spelled}`, '--stdin'], '')
  }
}

/** Validate and optionally materialize a tree using one private configuration and index. */
export const automaticCheckout = async (
  cwd: string, revision: string, options: ReadOptions & { readonly materialize?: boolean; /** The person asked for this one, and what they set up for it runs. */ readonly commands?: boolean } = {},
): Promise<{ readonly at: string; readonly config: readonly string[] }> => {
  const scratch = await mkdtemp(join(tmpdir(), 'hd-checkout-index-'))
  const index = join(scratch, 'index')
  try {
    return await withView(cwd, { ...options, env: { ...(options.env ?? process.env), GIT_INDEX_FILE: index } }, async view => {
      const at = (await view.run(['rev-parse', '--verify', '--end-of-options', `${revision}^{commit}`])).stdout.trim()
      await view.run(['read-tree', at])
      const unset = await unsetFilters(view)
      if (options.materialize) {
        // Apply sparse patterns while writing the tree and the private index.
        await view.run(['read-tree', '--reset', '-u', '--no-recurse-submodules', at])
        await refuseLiteralDrivers(view, unset, scratch)
        const lock = join(view.gitDir, 'index.lock')
        await writeFile(lock, await readFile(index), { flag: 'wx' })
        try { await rename(lock, join(view.gitDir, 'index')) }
        finally { await rm(lock, { force: true }) }
      }
      return { at, config: HARDENED_GIT_CONFIG }
    }, { materialize: options.materialize === true, commands: options.commands === true })
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

/** Git's C-style pathname spelling for non-NUL porcelain readers. */
const shownPath = (path: string, quoteHigh: boolean): string => {
  const escapes: Record<number, string> = { 7: '\\a', 8: '\\b', 9: '\\t', 10: '\\n', 11: '\\v', 12: '\\f', 13: '\\r', 34: '\\"', 92: '\\\\' }
  let needsQuote = path.includes(' ')
  let shown = ''
  // Preserve Unicode when quotePath is off, while escaping ASCII controls.
  for (const char of path) {
    const code = char.codePointAt(0)!
    if (escapes[code] || code < 32 || code === 127 || (quoteHigh && code > 127)) {
      needsQuote = true
      shown += escapes[code] ?? [...Buffer.from(char)].map(byte => `\\${byte.toString(8).padStart(3, '0')}`).join('')
    } else shown += char
  }
  return needsQuote ? `"${shown}"` : shown
}

const serialize = (entries: readonly PorcelainEntry[], nul: boolean, quoteHigh: boolean): string => entries.map(entry => {
  const status = entry.index + entry.worktree + ' '
  if (nul) return `${status}${entry.path}\0${entry.origin === null ? '' : `${entry.origin}\0`}`
  return `${status}${entry.origin === null ? '' : `${shownPath(entry.origin, quoteHigh)} -> `}${shownPath(entry.path, quoteHigh)}\n`
}).join('')

const submoduleSettings = async (view: View): Promise<Setting[]> => {
  const file = join(view.root, '.gitmodules')
  if (!await access(file).then(() => true, () => false)) return [...view.settings]
  const local = settingsOf((await view.run(['config', '--null', '--file', file, '--list'])).stdout)
  return [...local, ...view.settings]
}

/** Never let parent status start a child status. Read each initialized child through its own view. */
const statusInView = async (view: View, args: readonly string[], options: ReadOptions, seen: ReadonlySet<string>): Promise<Output> => {
  const root = await realpath(view.root)
  if (seen.has(root) || seen.size >= 16) throw new Error('The submodule checkout layout cannot be read.')
  const visited = new Set([...seen, root])
  const command = commandAt(args)
  const end = args.indexOf('--') < 0 ? args.length : args.indexOf('--')
  const nul = args.slice(0, end).includes('-z') || args.slice(0, end).includes('--null')
  const ignore = args.slice(0, end).findLast(arg => arg.startsWith('--ignore-submodules'))
  const explicit = ignore === '--ignore-submodules' ? 'all' : ignore?.split('=')[1]
  const statusArgs = args.filter((arg, i) => i >= end || (arg !== '-z' && arg !== '--null' && !arg.startsWith('--ignore-submodules')))
  statusArgs.splice(command + 1, 0, `--ignore-submodules=${explicit === 'all' ? 'all' : 'dirty'}`, '-z')
  const output = await view.run(statusArgs)
  const entries = [...parsePorcelain(output.stdout)]
  if (explicit !== 'all') {
    const pathspec = args.indexOf('--')
    // Only the gitlinks are kept; the listing itself is as long as the index and is not held.
    const links: string[] = []
    const listing = nulFields(record => {
      if (record.toString('latin1', 0, 7) === '160000 ') links.push(record.toString('utf8'))
    })
    await view.stream(['ls-files', '--stage', '--full-name', '-z', ...(pathspec < 0 ? ['--', ':/'] : args.slice(pathspec))], listing.push)
    if (!listing.ended()) throw new Error('Git ended its index listing in the middle of a record.')
    const settings = links.length > 0 ? await submoduleSettings(view) : view.settings
    const untrackedFlag = args.slice(command + 1, end).findLast(arg => /^(-u(no|normal|all)?|--untracked-files(=(no|normal|all))?)$/.test(arg))
    const untracked = untrackedFlag === undefined
      ? valueOf(view.settings, 'status.showuntrackedfiles') ?? 'normal'
      : untrackedFlag.startsWith('--') ? untrackedFlag.split('=')[1] ?? 'all' : untrackedFlag.slice(2) || 'all'
    for (const link of links) {
      const match = /^160000 ([0-9a-f]+) 0\t(.+)$/s.exec(link)
      if (!match) continue
      const indexed = match[1]!
      const path = match[2]!
      const name = settings.find(setting => setting.key.startsWith('submodule.') && setting.key.endsWith('.path') && setting.value === path)?.key.slice(0, -5)
      const ignored = explicit ?? (name ? valueOf(settings, `${name}.ignore`) : undefined) ?? valueOf(settings, 'diff.ignoresubmodules') ?? 'none'
      if (ignored === 'all') {
        const at = entries.findIndex(entry => entry.path === path)
        const entry = entries[at]
        if (entry?.worktree === 'M') {
          if (entry.index === ' ') entries.splice(at, 1)
          else entries[at] = { ...entry, worktree: ' ' }
        }
        continue
      }
      const child = join(view.root, path)
      if (!await access(join(child, '.git')).then(() => true, () => false)) continue
      const changed = await withView(child, options.entry ? { ...options, entry: await gitDirOf(child) } : options, async childView => {
        if (await realpath(childView.root) !== await realpath(child)) throw new Error('The submodule checkout root changed.')
        const head = (await childView.run(['rev-parse', '--verify', 'HEAD'])).stdout.trim()
        if (head !== indexed) return true
        if (ignored === 'dirty') return false
        // Whoever asked for every submodule whatever its settings say gets the ones inside this one as well.
        const status = await statusInView(childView, ['status', '--porcelain=v1', '-z', `--untracked-files=${ignored === 'untracked' || untracked === 'no' ? 'no' : 'normal'}`, ...(explicit === 'none' ? ['--ignore-submodules=none'] : [])], options, visited)
        return status.stdout.length > 0
      }, { trusted: view.trusted })
      if (!changed) continue
      const at = entries.findIndex(entry => entry.path === path)
      if (at >= 0) {
        const entry = entries[at]!
        if (entry.worktree === ' ') entries[at] = { ...entry, worktree: 'M' }
      } else {
        const before = entries.findIndex(entry => entry.index === '?' || entry.index === '!' || Buffer.compare(Buffer.from(entry.path), Buffer.from(path)) > 0)
        entries.splice(before < 0 ? entries.length : before, 0, { index: ' ', worktree: 'M', path, origin: null })
      }
    }
  }
  return { ...output, stdout: serialize(entries, nul, !/^(false|no|off|0)$/i.test(valueOf(view.settings, 'core.quotepath') ?? 'true')) }
}

/** The reads a person asks for that need the contents of old files, which a partial clone may still have to fetch. */
const FETCHING = new Set(['format-patch'])

/** Automatic working-file reads consume a private config; requested writes keep their existing runners. */
export const readGit = async (cwd: string, args: readonly string[], options: ReadOptions = {}): Promise<Output> => {
  const command = commandAt(args)
  if (args[command] === 'status') return withView(cwd, options, view => statusInView(view, args, options, new Set()))
  if (args[command] === 'diff') return withView(cwd, options, view => {
    const end = args.indexOf('--') < 0 ? args.length : args.indexOf('--')
    const flags = args.filter((arg, i) => i >= end || (!arg.startsWith('--ignore-submodules') && !arg.startsWith('--submodule') && arg !== '--ext-diff' && arg !== '--textconv'))
    flags.splice(command + 1, 0, '--ignore-submodules=dirty', '--submodule=short', '--no-ext-diff', '--no-textconv')
    return view.run(flags)
  })
  if (options.entry) return withView(cwd, options, view => view.run(args))
  return exec('git', ['-C', cwd, ...await automaticMutationConfig(cwd, args, options), ...args], {
    ...options, ...(FETCHING.has(args[command]!) ? {} : { env: { ...(options.env ?? process.env), ...LOCAL_ONLY } }), timeout: options.timeout ?? 20_000, maxBuffer: options.maxBuffer ?? 32 * 1024 * 1024,
  })
}

/** Several reads of one checkout whose Git folder is known, over one private view. */
export interface CheckoutReader {
  readonly root: string
  readonly gitDir: string
  /** Every setting as Git has it for this checkout, the repository's own filters included. */
  readonly settings: readonly Setting[]
  /** For a command that converts a file: as a checkout would, but starting no program for it. */
  readonly programsOff: readonly string[]
  /** The output of one command. A status looks into submodules as `readGit` does. */
  run(args: readonly string[], input?: string): Promise<string>
  /**
   * The tracked files Git itself calls changed. A filter may write what it likes on the side, or be missing: a file
   * that is left out for that is one the caller looks at itself. For anything else a warning fails the read.
   */
  modified(): Promise<readonly string[]>
  fields(args: readonly string[], onField: (field: string) => void): Promise<void>
  stream(args: readonly string[], onData: ChunkReader, input?: Buffer): Promise<void>
  command: View['command']
}

export const readCheckout = <T>({ folder, entry }: Checkout, options: Omit<ReadOptions, 'entry'>, work: (git: CheckoutReader) => Promise<T>): Promise<T> => {
  const own = { ...options, entry }
  return withView(folder, own, view => work({
    root: view.root, gitDir: view.gitDir, command: view.command, settings: view.settings,
    programsOff: [...new Set(view.trusted.settings.map(({ name }) => name))].flatMap(name => ['-c', `filter.${name}.smudge=`, '-c', `filter.${name}.process=`]),
    run: async (args, input) => (args[commandAt(args)] === 'status' ? await statusInView(view, args, own, new Set()) : await view.run(args, input)).stdout,
    modified: async () => parsePorcelain((await view.run(['status', '--porcelain=v1', '-z', '--untracked-files=no', '--ignore-submodules=all'], undefined, undefined, true)).stdout).map(entry => entry.path),
    fields: async (args, onField) => {
      const fields = nulFields(field => onField(field.toString('utf8')))
      await view.stream(args, fields.push)
      if (!fields.ended()) throw new Error('Git ended its listing in the middle of a record.')
    },
    stream: (args, onData, input) => view.stream(args, onData, input ? { input } : {}),
  }))
}

/** One checkout read through a private view, for a caller that keeps an index and new objects of its own beside it. */
export interface TreeView {
  /** The repository's top folder. */
  readonly root: string
  readonly gitDir: string
  /** Where the repository keeps its objects. */
  readonly objects: string
  /** `env` is for `GIT_INDEX_FILE` and the object folders: what a command writes goes there, never into the repository. */
  run(args: readonly string[], input?: string, env?: NodeJS.ProcessEnv): Promise<string>
}
export const withTree = <T>(cwd: string, options: Omit<ReadOptions, 'entry' | 'env'>, work: (view: TreeView) => Promise<T>): Promise<T> =>
  withView(cwd, options, async view => work({
    root: view.root, gitDir: view.gitDir, objects: join(await commonDirOf(view.gitDir), 'objects'),
    run: async (args, input, env) => (await view.run(['-C', view.root, ...args], input, env)).stdout,
  }))

/** Read a NUL-delimited listing one field at a time. Status callers supply explicit submodule handling. */
export const streamGitFields = async (
  cwd: string, args: readonly string[], onField: (field: string) => void | Promise<void>, options: ReadOptions = {},
): Promise<void> => {
  const batch: Buffer[] = []
  const fields = nulFields(field => { batch.push(field) })
  const onData = async (chunk: Buffer): Promise<void> => {
    fields.push(chunk)
    for (const field of batch) {
      const handled = onField(field.toString('utf8'))
      if (handled) await handled
    }
    batch.length = 0
  }
  try {
    if (args[commandAt(args)] === 'status') {
      await withView(cwd, options, view => view.stream(args, onData))
    } else {
      const config = await automaticMutationConfig(cwd, args, options)
      await launch(['-C', cwd, ...config, ...args], {
        ...options, env: options.env ?? process.env, timeout: options.timeout ?? 20_000,
      }, { mode: 'ignore' }, onData).closed
    }
  } finally {
    if (!fields.ended()) throw new Error('Git ended its listing in the middle of a record.')
  }
}
