import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, normalize, sep } from 'node:path'

import { isFullCommit, type GitSpecifier } from '@harnessdesk/protocol'

/**
 * A plugin from a git repository, fetched by the host.
 *
 * One commit, read as objects and written out file by file: the repository is
 * never checked out, so no hook, filter, attribute or submodule of its own
 * runs or is followed. Git runs without the person's configuration or
 * credentials (no credential helper, no `.netrc`, no global or system config),
 * over `https://` or from a `file://` path only, with redirects off and every
 * object checked as it arrives. The ref is a tag or a full commit; a branch
 * moves, so it is never installed.
 */

/** Settings read at command-line precedence, above anything a repository could carry. */
const HARDENED = [
  '-c', 'core.hooksPath=/dev/null',
  '-c', 'core.fsmonitor=false',
  '-c', 'core.sshCommand=ssh',
  '-c', 'credential.helper=',
  '-c', 'protocol.allow=never',
  '-c', 'transfer.fsckObjects=true',
  '-c', 'http.followRedirects=false',
  '-c', 'core.quotePath=false',
  '--literal-pathspecs',
]

/** How long one fetch or tag listing may take, in all. */
export const GIT_DEADLINE_MS = 120_000
/** The most a fetched plugin may hold. */
const MAX_FILES = 20_000
const MAX_BYTES = 256 * 1024 * 1024

export class GitSourceError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'GitSourceError'
  }
}

const transportOf = (url: string): 'https' | 'file' => {
  const protocol = new URL(url).protocol
  if (protocol === 'https:') return 'https'
  if (protocol === 'file:') return 'file'
  throw new GitSourceError('A git source is fetched over https:// or from a file:// path on this computer.')
}

/** Runs one git command against `gitDir`, with nothing of the person's own git in it. */
const runGit = (
  gitDir: string,
  url: string,
  args: readonly string[],
  signal: AbortSignal,
  options: { readonly input?: Buffer; readonly maxOutput?: number } = {},
): Promise<Buffer> => {
  const home = dirname(gitDir)
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_') && key !== 'NETRC'))
  Object.assign(env, {
    HOME: home, USERPROFILE: home, CURL_HOME: home, XDG_CONFIG_HOME: home,
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '',
  })
  const maxOutput = options.maxOutput ?? 16 * 1024 * 1024
  return new Promise((done, fail) => {
    if (signal.aborted) { fail(signal.reason); return }
    const child = spawn('git', [...HARDENED, '-c', `protocol.${transportOf(url)}.allow=always`, '--git-dir', gitDir, ...args], {
      env, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'],
    })
    const stop = (): void => {
      try {
        if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGKILL')
        else child.kill('SIGKILL')
      } catch {
        child.kill('SIGKILL')
      }
    }
    signal.addEventListener('abort', stop, { once: true })
    const chunks: Buffer[] = []
    let length = 0
    let overflow = false
    child.stdout.on('data', (chunk: Buffer) => {
      length += chunk.length
      if (length > maxOutput) { overflow = true; stop(); return }
      chunks.push(chunk)
    })
    const errors: Buffer[] = []
    child.stderr.on('data', (chunk: Buffer) => { if (errors.length < 64) errors.push(chunk) })
    child.stdin.on('error', () => {})
    let spawnError: Error | undefined
    child.on('error', (error) => { spawnError = error })
    child.on('close', (code) => {
      signal.removeEventListener('abort', stop)
      if (signal.aborted) fail(signal.reason)
      else if (overflow) fail(new GitSourceError('The repository answered with more than HarnessDesk reads.'))
      else if (spawnError) fail(new GitSourceError(`git could not be started: ${spawnError.message}`))
      else if (code !== 0) {
        const said = Buffer.concat(errors).toString('utf8').split('\n').map((line) => line.trim()).filter(Boolean).pop()
        fail(new GitSourceError(`git ${args[0]} failed${said ? `: ${said}` : ''}`))
      } else done(Buffer.concat(chunks))
    })
    child.stdin.end(options.input)
  })
}

/** Runs `work` with a scratch bare repository and the shared deadline, then removes the scratch. */
const withScratch = async <T>(work: (gitDir: string, signal: AbortSignal) => Promise<T>, deadlineMs: number): Promise<T> => {
  const scratch = await mkdtemp(join(tmpdir(), 'harnessdesk-git-'))
  const gitDir = join(scratch, 'repo.git')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new GitSourceError(`The repository did not answer within ${Math.round(deadlineMs / 1000)} seconds.`)), deadlineMs)
  try {
    return await work(gitDir, controller.signal)
  } finally {
    clearTimeout(timer)
    await rm(scratch, { recursive: true, force: true })
  }
}

/**
 * Every tag a repository has, and the commit each names: an annotated tag by
 * the commit it points at. Reads refs only; fetches no objects.
 */
export const listRemoteTags = (url: string, deadlineMs = GIT_DEADLINE_MS): Promise<ReadonlyMap<string, string>> =>
  withScratch(async (gitDir, signal) => {
    await runGit(gitDir, url, ['init', '--bare', '--quiet', '--template=', '--', gitDir], signal)
    return parseTags(await runGit(gitDir, url, ['ls-remote', '--tags', '--', url], signal))
  }, deadlineMs)

/** `git ls-remote --tags` output, as tag → commit; a peeled `^{}` line wins over the tag object's own. */
export const parseTags = (listing: Buffer | string): ReadonlyMap<string, string> => {
  const tags = new Map<string, string>()
  const peeled = new Map<string, string>()
  for (const line of listing.toString().split('\n')) {
    const [oid, ref] = line.trim().split('\t')
    if (!oid || !ref?.startsWith('refs/tags/') || !isFullCommit(oid)) continue
    const name = ref.slice('refs/tags/'.length)
    if (name.endsWith('^{}')) peeled.set(name.slice(0, -3), oid)
    else tags.set(name, oid)
  }
  for (const [name, oid] of peeled) tags.set(name, oid)
  return tags
}

/** What a fetch wrote: the commit it read. */
export interface FetchedGit {
  readonly commit: string
}

interface TreeEntry {
  readonly mode: string
  readonly type: string
  readonly oid: string
  readonly size: number
  readonly path: string
}

const parseTree = (listing: Buffer): TreeEntry[] =>
  listing.toString('utf8').split('\0').filter(Boolean).map((record) => {
    const tab = record.indexOf('\t')
    const [mode = '', type = '', oid = '', size = '0'] = record.slice(0, tab).split(/\s+/)
    return { mode, type, oid, size: size === '-' ? 0 : Number(size), path: record.slice(tab + 1) }
  })

/** `git cat-file --batch` output, in the order asked: each object's bytes. */
const parseBatch = (output: Buffer, count: number): Buffer[] => {
  const out: Buffer[] = []
  let at = 0
  for (let index = 0; index < count; index += 1) {
    const end = output.indexOf(0x0a, at)
    if (end < 0) throw new GitSourceError('The repository objects could not be read.')
    const header = output.subarray(at, end).toString('utf8').split(' ')
    const size = Number(header[2])
    if (header[1] === 'missing' || !Number.isFinite(size)) throw new GitSourceError('The repository objects could not be read.')
    out.push(output.subarray(end + 1, end + 1 + size))
    at = end + 1 + size + 1
  }
  return out
}

/** A path from the repository, made relative to the plugin's folder; null when it would leave that folder. */
const insidePath = (path: string, directory: string | undefined): string | null => {
  const relative = directory ? (path.startsWith(`${directory}/`) ? path.slice(directory.length + 1) : null) : path
  if (!relative) return null
  if (isAbsolute(relative) || relative.split('/').some((part) => part === '' || part === '.' || part === '..' || part.toLowerCase() === '.git')) return null
  const normal = normalize(relative)
  return normal.startsWith(`..${sep}`) || normal === '..' ? null : normal
}

/**
 * Fetches one commit of a repository and writes the plugin's folder in it to
 * `target`, which must not exist yet. Resolves a tag to the commit it names;
 * a full commit is fetched by itself.
 */
export const fetchGitSource = (source: GitSpecifier & { readonly reviewedCommit?: string }, target: string, deadlineMs = GIT_DEADLINE_MS): Promise<FetchedGit> =>
  withScratch(async (gitDir, signal) => {
    await runGit(gitDir, source.url, ['init', '--bare', '--quiet', '--template=', '--', gitDir], signal)
    let commit = source.reviewedCommit ?? source.ref
    if (source.reviewedCommit === undefined && !isFullCommit(source.ref)) {
      const tags = parseTags(await runGit(gitDir, source.url, ['ls-remote', '--tags', '--', source.url], signal))
      const named = tags.get(source.ref)
      if (!named) {
        throw new GitSourceError(`${source.url} has no tag ${source.ref}. Name a tag or a full commit: a branch moves, so it is not installed.`)
      }
      commit = named
    }
    try {
      await runGit(gitDir, source.url, ['fetch', '--quiet', '--depth', '1', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', '--', source.url, commit], signal)
    } catch (error) {
      if (source.reviewedCommit === undefined) throw error
      throw new GitSourceError('The reviewed commit could not be fetched. Check the repository and review the plugin again.')
    }
    if ((await runGit(gitDir, source.url, ['cat-file', '-t', '--', commit], signal)).toString().trim() !== 'commit') {
      throw new GitSourceError(`${source.ref} does not name a commit.`)
    }
    const entries = parseTree(await runGit(gitDir, source.url, ['ls-tree', '-r', '-z', '-l', '--full-tree', commit, '--', ...(source.directory ? [source.directory] : [])], signal, { maxOutput: 64 * 1024 * 1024 }))
    const files: { readonly entry: TreeEntry; readonly path: string }[] = []
    let bytes = 0
    for (const entry of entries) {
      const path = insidePath(entry.path, source.directory)
      if (path === null) continue
      if (entry.type === 'commit' || entry.mode === '160000') {
        throw new GitSourceError(`${entry.path} is a submodule, which is not fetched. A plugin ships its own files.`)
      }
      if (entry.type !== 'blob') continue
      bytes += entry.size
      files.push({ entry, path })
    }
    if (files.length === 0) {
      throw new GitSourceError(source.directory ? `${source.directory} is not a folder at ${source.ref}.` : `${source.ref} holds no files.`)
    }
    if (files.length > MAX_FILES || bytes > MAX_BYTES) {
      throw new GitSourceError(`The plugin is larger than HarnessDesk installs (${MAX_FILES} files, ${MAX_BYTES / 1024 / 1024} MB).`)
    }
    const blobs = parseBatch(
      await runGit(gitDir, source.url, ['cat-file', '--batch'], signal, {
        input: Buffer.from(`${files.map((file) => file.entry.oid).join('\n')}\n`),
        maxOutput: bytes + files.length * 128 + 1024,
      }),
      files.length,
    )
    await mkdir(target, { recursive: false })
    for (const [index, { entry, path }] of files.entries()) {
      const at = join(target, path)
      await mkdir(dirname(at), { recursive: true })
      const content = blobs[index]!
      if (entry.mode === '120000') await symlink(content.toString('utf8'), at)
      else await writeFile(at, content, { mode: entry.mode === '100755' ? 0o755 : 0o644 })
    }
    return { commit }
  }, deadlineMs)
