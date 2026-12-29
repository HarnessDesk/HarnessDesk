import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { access, copyFile, lstat, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'

import { DEFAULT_COMMIT_COAUTHOR } from '@harnessdesk/plugins'
import type { RuntimePresentation } from '@harnessdesk/protocol'

import { renamesAtClaim } from './evidence/revision.js'
import { HARDENED_GIT_CONFIG, gitCommandsOff, gitFiltersOff } from './git-hardening.js'
import { readGit } from './git-read.js'
import { samePath, shellCheckoutIdentity } from './worktree.js'

/**
 * The commit the host makes for an agent: `commit_work` (#1074).
 *
 * An agent's sandbox may keep `.git` read-only — Codex's workspace sandbox
 * does, on purpose — and widening it would hand the agent the repository's
 * configuration and hooks, which the next unsandboxed git runs. So the agent
 * never writes `.git` itself: it names a message, and the host commits the
 * card's own work in the Seat's checkout, with git run so nothing the
 * repository says can run code (`HARDENED_GIT_CONFIG`, plus no system or
 * global configuration and every configured filter driver switched off).
 * Work that goes through a filter (LFS) is refused rather than committed raw,
 * and a submodule's own files are never committed: it is its own repository.
 * The commit it stands on is the project's to record, as `git commit -a` does.
 * A folder that is one and is no submodule of the project yet is refused:
 * committed, it would become a submodule that says nowhere where its files
 * come from, and the files would not be in the commit. A submodule the card
 * added or moved, which `.gitmodules` does name, is left to the person.
 *
 * Only the card's own work: the paths dirty now that were not dirty when the
 * card was claimed (`IntentClaim.dirtyPaths`, read in the same
 * `git status --porcelain=v1` spelling). A file somebody else left dirty
 * before the claim is never committed, and neither is anything already staged
 * elsewhere: the commit names its paths (`git commit <paths>`, which commits
 * only those). A merge instead commits the resolved index without staging
 * more work, and refuses conflicts or staged paths already dirty at claim.
 * Paths come from git's own status, never from the agent, and
 * reach git as literal pathspecs through a file, so none can carry magic or
 * reach outside the checkout. The message preserves the agent's text and
 * adds the desk's co-author trailer once — the Git plugin's Commit co-author
 * setting, already checked by the host, or none when it is blank — beside the
 * agent's own native credit, stored from a file — never a command-line
 * argument, never a shell.
 *
 * The author is the checkout's configured identity as git itself resolves it
 * (`user.name`, `user.email`), passed in explicitly because the commit runs
 * with global configuration off; with none configured, nothing is committed
 * (docs/decisions.md). A placeholder is never made up.
 */

const run = promisify(execFile)

/** The longest message `commit_work` takes. */
export const COMMIT_MESSAGE_LIMIT = 8_000

const attributedMessage = async (
  cwd: string,
  message: string,
  credit: RuntimePresentation['coAuthor'],
  deskCredit: string | null,
): Promise<string> => {
  // Nobody to credit: the message goes in as it was written.
  if (!credit && !deskCredit) return message.endsWith('\n') ? message : `${message}\n`
  const comments: string[] = []
  for (const key of ['core.commentChar', 'core.commentString']) {
    const value = await git(cwd, ['config', '--get', key], { env: readEnv() }).catch(() => '')
    if (value) comments.push('-c', `${key}=${value.replace(/\n$/, '')}`)
  }
  // Git owns placement and deduplication. Do not read repository trailer.*
  // configuration: it can run shell commands. Only the comment prefix is
  // read with the person's configuration and carried across, so Git recognizes
  // this checkout's scissors cutoff even with a global or system prefix.
  // The message is ended first: Git 2.43 puts the credit on the very next line
  // of one with no final newline, where it reads as part of the subject.
  const input = message.endsWith('\n') ? message : `${message}\n`
  const trailers = (...args: string[]): Promise<string> => gitWithInput(cwd, ['--git-dir=/dev/null', ...comments, 'interpret-trailers', ...args], input, isolatedEnv())
  // An agent may sign with its model's name, at the address the desk would credit: that is the same author, once.
  const address = (line: string): string | undefined => /^co-authored-by:.*<([^<>]+)>\s*$/i.exec(line)?.[1]?.toLowerCase()
  const signed = new Set((await trailers('--parse')).split('\n').map(address))
  const credits = [...(credit ? [`Co-authored-by: ${credit.name} <${credit.email}>`] : []), ...(deskCredit ? [deskCredit] : [])]
    .filter((line) => { const at = address(line); return at === undefined || !signed.has(at) })
  return trailers('--where=end', '--if-exists=addIfDifferent', '--if-missing=add', ...credits.flatMap((line) => ['--trailer', line]))
}

/** Why nothing was committed, for a screen that says it in words of its own: `about` is what it is about, files or Git's reason. */
export interface NotCommitted {
  readonly because: 'unread' | 'moved' | 'conflicts' | 'filtered' | 'author' | 'git-version' | 'repositories' | 'git'
  readonly about?: readonly string[]
}

export type CardCommit =
  | { readonly commit: string; readonly paths: readonly string[] }
  /** `strayed`: the folder is not the checkout and branch the desk recorded, which another try does not change. */
  | { readonly refused: string; readonly strayed?: Strayed; readonly why?: NotCommitted }

/**
 * The environment the checkout is read in: the person's own configuration, as
 * `revisionAt` read it when the card was claimed, so the two status listings
 * spell every path the same way. Never takes a lock a commit wants.
 */
const readEnv = (): NodeJS.ProcessEnv => ({ ...process.env, GIT_OPTIONAL_LOCKS: '0' })

/** The environment the commit is written in: none of the host's own git variables, no system or global configuration. */
const isolatedEnv = (extra: Readonly<Record<string, string>> = {}): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(process.env)) if (!key.startsWith('GIT_')) env[key] = value
  return {
    ...env,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
    GIT_LITERAL_PATHSPECS: '1',
    GIT_OPTIONAL_LOCKS: '0',
    ...extra,
  }
}

const git = async (
  cwd: string,
  args: readonly string[],
  options: { readonly config?: readonly string[]; readonly env?: NodeJS.ProcessEnv } = {},
): Promise<string> => {
  const { stdout } = await run('git', ['-C', cwd, ...HARDENED_GIT_CONFIG, ...(options.config ?? []), ...args], {
    timeout: 60_000,
    maxBuffer: 16 * 1024 * 1024,
    env: options.env ?? isolatedEnv(),
  })
  return stdout
}

const firstLine = (error: unknown): string => {
  const stderr = (error as { stderr?: unknown }).stderr
  const text = typeof stderr === 'string' && stderr.trim() ? stderr : error instanceof Error ? error.message : String(error)
  return text.trim().split('\n')[0]?.replace(/^(fatal|error): /, '') ?? 'git failed'
}

/** The identity git would commit as here, with the person's own configuration read; null when either half is missing. */
const identityOf = async (cwd: string): Promise<{ readonly name: string; readonly email: string } | null> => {
  const read = async (key: string): Promise<string | null> => {
    try {
      const value = (await run('git', ['-C', cwd, ...HARDENED_GIT_CONFIG, 'config', '--get', key], { timeout: 10_000 })).stdout.trim()
      return value || null
    } catch {
      return null
    }
  }
  const [name, email] = await Promise.all([read('user.name'), read('user.email')])
  return name && email ? { name, email } : null
}

/**
 * How the person's own Git turns a file into what is stored: line endings, and the attributes file they keep for every
 * project. The commit reads no configuration of theirs, so without these a file saved with their line endings would go
 * in as rewritten from top to bottom. None of them names a program; a filter an attribute asks for is refused before.
 */
const storedAs = async (cwd: string): Promise<string[]> => (await Promise.all(['core.autocrlf', 'core.eol', 'core.safecrlf', 'core.attributesFile'].map(async (key) => {
  try {
    const value = await git(cwd, ['config', ...(key === 'core.attributesFile' ? ['--type=path'] : []), '--null', '--get', key], { env: readEnv() })
    return ['-c', `${key}=${value.split('\0')[0]}`]
  } catch (error) {
    if ((error as { code?: unknown }).code === 1) return [] // Not set.
    throw error
  }
}))).flat()

/** What the person's own `git commit` here would do that the desk's never does: run the commit hooks, sign. Reading it runs nothing. */
export const leftOutOfCommit = async (cwd: string): Promise<readonly ('hooks' | 'signature')[]> => {
  const ask = async (...args: string[]): Promise<string> => (await run('git', ['-C', cwd, ...args], { timeout: 10_000 }).catch(() => ({ stdout: '' }))).stdout.replace(/\n$/, '')
  // Without the desk's own settings: they name another hooks folder, which is the point of them.
  const [folder, signs, named] = await Promise.all([ask('rev-parse', '--path-format=absolute', '--git-path', 'hooks'), ask('config', '--type=bool', '--get', 'commit.gpgSign'), ask('config', '--name-only', '--get-regexp', '^hook\\..*\\.command$')])
  const hooks = folder ? await Promise.all(['pre-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit'].map((name) => access(join(folder, name), constants.X_OK).then(() => true, () => false))) : []
  return [...(hooks.includes(true) || named ? ['hooks' as const] : []), ...(signs === 'true' ? ['signature' as const] : [])]
}

/** Runs git with `input` on its standard input, never through a shell. */
const gitWithInput = (cwd: string, args: readonly string[], input: string, env: NodeJS.ProcessEnv): Promise<string> =>
  new Promise((resolve, reject) => {
    const child = execFile('git', ['-C', cwd, ...HARDENED_GIT_CONFIG, ...args], { timeout: 60_000, maxBuffer: 16 * 1024 * 1024, env }, (error, stdout) =>
      error ? reject(error) : resolve(stdout),
    )
    child.stdin?.end(input)
  })

const isFolder = (path: string): Promise<boolean> => lstat(path).then((info) => info.isDirectory(), () => false)

/**
 * Whether any file among `paths` has a filter attribute. A filter — LFS is
 * the common one — is a program that turns a file into what is stored, and
 * the commit runs with every filter off (no global configuration, where LFS
 * is set up, and the repository's own blanked), so committing such a file
 * would store it raw: a large file straight into history instead of its
 * pointer. Such work is refused rather than committed wrong. A folder, new or
 * where a file was, is looked into, file by file. Attributes are read the way
 * the person's own git reads them; reading them runs nothing.
 */
const filteredAmong = async (top: string, paths: readonly string[]): Promise<boolean> => {
  const env = { ...readEnv(), GIT_LITERAL_PATHSPECS: '1' }
  const files: string[] = []
  for (const path of paths) {
    if (!path.endsWith('/') && !await isFolder(join(top, path))) {
      files.push(path)
      continue
    }
    const inside = await git(top, ['ls-files', '-z', '--others', '--exclude-standard', '--', path], { env })
    files.push(...inside.split('\0').filter(Boolean))
  }
  if (files.length === 0) return false
  const out = await gitWithInput(top, ['check-attr', '-z', '--stdin', 'filter'], files.join('\0') + '\0', env)
  const fields = out.split('\0')
  for (let index = 0; index + 2 < fields.length; index += 3) {
    const value = fields[index + 2]
    if (value !== 'unspecified' && value !== 'unset') return true
  }
  return false
}

/** One `git status --porcelain=v1` line's path, exactly as `revisionAt` reads it. */
const displayPath = (line: string): string => {
  const rest = line.slice(3)
  const arrow = rest.indexOf(' -> ')
  return arrow === -1 ? rest : rest.slice(arrow + 4)
}

/** Compare literal paths to the display spelling stored by existing claim snapshots. */
const dirtyAtClaim = (path: string, seen: ReadonlySet<string>): boolean => {
  const escapes: Readonly<Record<string, string>> = {
    '\x07': '\\a', '\b': '\\b', '\t': '\\t', '\n': '\\n', '\v': '\\v', '\f': '\\f', '\r': '\\r',
    '"': '\\"', '\\': '\\\\',
  }
  // Include directory ancestors: an untracked directory at claim protects all
  // its children, but never a sibling whose name merely shares the prefix.
  const paths = [path]
  for (let at = path.indexOf('/'); at !== -1; at = path.indexOf('/', at + 1)) paths.push(path.slice(0, at + 1))
  // Accept either core.quotePath setting, including a change since claim.
  return paths.some((literal) => [true, false].some((quoteHighBytes) => {
    let quoted = false
    let text = ''
    for (const char of literal) {
      const code = char.codePointAt(0)!
      if (escapes[char] !== undefined || code < 32 || code === 127 || (quoteHighBytes && code > 127)) {
        quoted = true
        text += escapes[char] ?? [...Buffer.from(char)].map((byte) => `\\${byte.toString(8).padStart(3, '0')}`).join('')
      } else {
        if (char === ' ') quoted = true
        text += char
      }
    }
    // revisionAt's historical display parser also trims a literal arrow.
    // Reproduce that spelling from one literal path, never split a rename.
    return seen.has(displayPath(`   ${quoted ? `"${text}"` : text}`))
  }))
}

/** `git status --porcelain=v1 -z` as entries: the path, and a rename's or copy's source. */
const zEntries = (out: string): { readonly status: string; readonly path: string; readonly from: string | null }[] => {
  const fields = out.split('\0')
  const entries: { status: string; path: string; from: string | null }[] = []
  for (let index = 0; index < fields.length; index++) {
    const field = fields[index]!
    if (field.length < 4) continue
    const status = field.slice(0, 2)
    const renamed = status.includes('R') || status.includes('C')
    entries.push({ status, path: field.slice(3), from: renamed ? (fields[++index] ?? null) : null })
  }
  return entries
}

/** The checkout the desk gave a Seat, as the desk recorded it: what a commit is held to, whatever the folder says of itself now. */
export interface MadeCheckout {
  readonly project: string
  /** The desk made this folder a worktree of the project, on a branch of its own. */
  readonly lane: boolean
  /** The branch it was made on; more than one where the desk recorded it twice. Empty for a folder that is not a lane. */
  readonly branches: readonly string[]
}

/** A Seat's folder that is not the checkout the desk made for it: what is wrong, and the one thing that puts it right, with no full stop. */
export interface Strayed {
  readonly why: string
  readonly back: string
  /** Commits the recorded branch does not have: its card is not finished without them. */
  readonly lacks: readonly string[]
}

/** What the agent is told to do about it: by `commit_work`, and by `complete_claim` in the same words. */
export const strayedAdvice = ({ back }: Strayed): string => `${back}. Then try again. If you cannot, end your turn and say so: the card then waits for the person.`

/** One word of a command somebody will type: quoted unless it is plain, so no name can become another option or command. */
const word = (value: string): string => /^[\w/.][\w/.:@%+-]*$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`

const branchRef = (name: string): string => `refs/heads/${name}`
const hasBranch = (folder: string, name: string): Promise<boolean> =>
  git(folder, ['show-ref', '--verify', '--quiet', branchRef(name)]).then(() => true, () => false)

/** The branch Git says `own` was renamed to, from the branches' own logs: `present` when it is that one, null when none says so. */
const renamedTo = async (folder: string, own: string, present: string): Promise<string | null> => {
  const said = await git(folder, ['log', '-g', '--branches', '--fixed-strings', `--grep-reflog=renamed ${branchRef(own)} to refs/heads/`, '--format=%gD']).catch(() => '')
  const names = [...new Set(said.split('\n').filter(Boolean).map((line) => line.replace(/@\{[^}]*\}$/, '').replace(/^(refs\/)?heads\//, '')))]
  if (names.includes(present)) return present
  for (const name of names) if (await hasBranch(folder, name)) return name
  return null
}

/** The commits `from` holds that `base` does not, one whose change is there under another name left out. Git not knowing is none. */
const commitsLacked = async (folder: string, base: string, from: string): Promise<readonly string[]> =>
  (await git(folder, ['rev-list', '--right-only', '--cherry-pick', `${base}...${from}`, '--']).catch(() => '')).split('\n').filter(Boolean)

/**
 * What puts a worktree right that is on `branch` ('' for none) and not on `own`, from what Git says now, as one command. It says
 * only how to go back, never what is allowed. `left` are commits it was found to lack before.
 */
const wayBack = async (folder: string, gitDir: string, own: string, branch: string, left: readonly string[]): Promise<Pick<Strayed, 'back' | 'lacks'> & { readonly count: number } | null> => {
  const at = `git -C ${word(folder)}`
  const rebasing = await Promise.all(['rebase-merge', 'rebase-apply'].map((name) => isFolder(join(gitDir, name))))
  // The commits of a rebase that is not over are not anybody's yet.
  if (branch === '' && rebasing.includes(true)) return { back: `Git is in the middle of a rebase there. Finish it, or undo it with \`${at} rebase --abort\``, lacks: left, count: 0 }
  const home = await hasBranch(folder, own) ? own : await renamedTo(folder, own, branch)
  const head = (await git(folder, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']).catch(() => '')).trim()
  // The commits that are missing, and the fewest places that hold them all.
  const missing = new Set<string>(), places: string[] = []
  for (const place of [...new Set([...(branch === own ? [] : [head]), ...left])].filter(Boolean)) {
    const lacked = await commitsLacked(folder, home === null ? 'HEAD' : branchRef(home), place)
    if (lacked.some((one) => !missing.has(one))) places.push(place)
    for (const one of lacked) missing.add(one)
  }
  if (branch === own && missing.size === 0) return null
  const steps: string[] = []
  const renamed = home !== null && home !== own
  // Files changed again since those commits would stop a switch. A branch with nothing of its own can be moved up to them instead.
  const upFirst = home === own && branch !== own && places[0] === head
    && await git(folder, ['merge-base', '--is-ancestor', branchRef(own), 'HEAD']).then(() => true, () => false)
    && !await git(folder, ['diff', '--quiet', '--no-ext-diff', '--no-textconv', '--ignore-submodules=all', 'HEAD'], { config: await gitFiltersOff(folder, { env: readEnv() }), env: readEnv() }).then(() => true, () => false)
  if (home === null) steps.push(`switch -c ${word(own)}`)
  else if (upFirst) steps.push(`merge-base --is-ancestor ${word(branchRef(own))} HEAD`, `switch -C ${word(own)}`)
  else {
    if (home !== branch) steps.push(`switch ${word(home)}`)
    if (renamed) steps.push(`branch -m ${home.startsWith('-') ? '-- ' : ''}${word(home)} ${word(own)}`)
  }
  for (const place of upFirst ? places.slice(1) : places) steps.push(`merge --no-edit ${word(place === head && branch !== '' && branch !== own ? branchRef(branch) : place)}`)
  const command = `\`${steps.map((step) => `${at} ${step}`).join(' && ')}\``
  const n = missing.size, commits = `${n} commit${n === 1 ? '' : 's'}`, them = n === 1 ? 'it' : 'them'
  const gone = renamed ? `That branch was renamed to ${home}. ` : home === null ? `${own} is no longer there. ` : ''
  const short = n === 0 || branch === own ? '' : home === null ? `${commits} it had before ${n === 1 ? 'is' : 'are'} not there. ` : `${commits} there ${n === 1 ? 'is' : 'are'} not on ${home}. `
  const what = branch === own ? `Bring ${them} there` : home === null ? 'Make it again from where the worktree stands' : renamed ? 'Give it its name back' : 'Switch back'
  return { back: `${gone}${short}${what}${n > 0 && branch !== own ? `, and bring ${them}` : ''}: ${command}`, lacks: places, count: n }
}

/**
 * Why `cwd` is not the checkout the desk made, or null when it is. A worktree is found through the one-line `.git` file in it, and an
 * agent that can write the folder may be able to write that file: named to the main checkout, or to another worktree, the desk's own
 * commit would move a branch nobody gave this Seat. So what the folder says of itself is compared with what the desk recorded, and
 * with what the repository says of the worktree, which is kept outside the folder. `left` are commits its branch was found to lack
 * before: back on that branch, it is still not right while they are missing.
 */
export const strayed = async (cwd: string, made: MadeCheckout, left: readonly string[] = []): Promise<Strayed | null> => {
  const [here, project] = await Promise.all([shellCheckoutIdentity(cwd), shellCheckoutIdentity(made.project)])
  const gone: Strayed = {
    why: made.lane ? 'this Seat’s folder is no longer the worktree the desk made for it' : 'this Seat’s folder is no longer the project the desk opened',
    back: 'Put that folder back',
    lacks: left,
  }
  // Neither is a repository: the refusal below says that, in its own words.
  if (!here && !project) return null
  if (!here || !project || !samePath(here.gitCommonDir, project.gitCommonDir)) return gone
  if (!made.lane) return null
  const folder = await realpath(cwd).catch(() => null)
  if (folder === null || !samePath(here.checkoutRoot, folder) || !samePath(dirname(dirname(here.gitDir)), here.gitCommonDir) || basename(dirname(here.gitDir)) !== 'worktrees') return gone
  // The repository's own record of where this worktree is: another worktree's record names another folder. Git may keep it relative to that record.
  const recorded = await readFile(join(here.gitDir, 'gitdir'), 'utf8').then((text) => realpath(dirname(resolve(here.gitDir, text.trim()))), () => null).catch(() => null)
  if (recorded === null || !samePath(recorded, folder)) return gone
  if (made.branches.length === 0) return null
  // The whole name: Git shortens a branch to `heads/…` when a tag has its name too.
  const branch = (await git(folder, ['symbolic-ref', '--quiet', 'HEAD']).catch(() => '')).trim().replace(/^refs\/heads\//, '')
  const right = made.branches.includes(branch)
  if (right && left.length === 0) return null
  const own = right ? branch : made.branches[0]!
  const way = await wayBack(folder, here.gitDir, own, branch, left)
  if (way === null) return null
  const { count, ...rest } = way
  return {
    why: right
      ? `this Seat’s worktree is back on ${own}, without ${count} commit${count === 1 ? '' : 's'} it had when it was not`
      : `this Seat’s worktree belongs on ${own}: it is on ${branch || 'no branch'}, not ${own}`,
    ...rest,
  }
}

/** The folders one raw comparison (`-z --raw`) adds as repositories of their own: new there, or something else before. */
const repositoriesAdded = async (top: string, compare: readonly string[], env: NodeJS.ProcessEnv): Promise<readonly string[]> => {
  const [command = '', ...rest] = compare
  const fields = (await git(top, [command, '-r', '-z', '--raw', '--no-renames', '--ignore-submodules=none', ...rest], { env })).split('\0')
  return fields.filter((_field, index) => index % 2 === 1 && /^:(?!160000)\d+ 160000 /.test(fields[index - 1]!))
}

/** The paths `complete_claim` counts as uncommitted, from the same read (`revisionAt`), which honours what a project says to ignore of a submodule. */
const countedPaths = async (top: string): Promise<readonly string[]> =>
  zEntries((await readGit(top, ['status', '--porcelain=v1', '--untracked-files=normal', '-z'], { env: readEnv() })).stdout).map((entry) => entry.path)

/** Nothing here is this card's to commit: say so, and name a submodule whose own files still hold the card up. */
const nothingToCommit = async (top: string, seen: ReadonlySet<string>): Promise<CardCommit> => {
  const inside: string[] = []
  for (const path of await countedPaths(top).catch(() => [])) {
    if (!path.endsWith('/') && !dirtyAtClaim(path, seen) && await isFolder(join(top, path))) inside.push(path)
  }
  if (inside.length === 0) return { refused: 'Nothing to commit: no file changed since this card was claimed is uncommitted.' }
  const one = inside.length === 1
  return {
    refused: `Nothing to commit here: ${inside.join(', ')} ${one ? 'is a submodule' : 'are submodules'} with uncommitted changes of ${one ? 'its' : 'their'} own, which commit_work never commits. `
      + `Commit them inside ${one ? 'it' : 'each'} with git and call commit_work again to record ${one ? 'its new commit' : 'the new commits'}, or undo them. If you cannot, ask the person to.`,
  }
}

/** The folders the project's own `.gitmodules` names as submodules. */
const namedSubmodules = async (top: string): Promise<ReadonlySet<string>> => {
  const out = await git(top, ['config', '--file', join(top, '.gitmodules'), '--null', '--get-regexp', '^submodule\\..*\\.path$']).catch(() => '')
  return new Set(out.split('\0').filter(Boolean).map((entry) => entry.slice(entry.indexOf('\n') + 1)))
}

/** A proper submodule is the person's to add or move; any other repository says nowhere where its files come from. */
const refusedRepositories = async (top: string, paths: readonly string[]): Promise<CardCommit> => {
  const named = await namedSubmodules(top)
  const loose = paths.filter((path) => !named.has(path)), proper = paths.filter((path) => named.has(path))
  const said: string[] = []
  if (loose.length === 1) said.push(`Refused: ${loose[0]} is a Git repository of its own, so nothing was committed. Move it out of the project, or delete the .git in it to commit its files.`)
  if (loose.length > 1) said.push(`Refused: these folders are Git repositories of their own: ${loose.join(', ')}, so nothing was committed. Move them out of the project, or delete the .git in each to commit its files.`)
  if (proper.length) {
    const which = proper.join(', ')
    said.push(`Refused: ${which} ${proper.length === 1 ? 'is a submodule' : 'are submodules'} this card added or moved, so nothing was committed. commit_work does not commit that: ask the person to commit ${which} together with .gitmodules, then call commit_work again for the rest.`)
  }
  return { refused: said.join(' ') }
}

/**
 * Commits the paths in `cwd` that are dirty now and were not in `before`,
 * with `message`, and answers the new commit — or one sentence saying why
 * nothing was committed.
 *
 * `credit` is the running agent's own native co-author, added whenever it has
 * one. `deskCredit` is the desk's line, the attribution the checkout's
 * configured identity shares the commit with: one well-formed
 * `Co-authored-by:` line (`commitCoAuthorOf` makes it), or null for none.
 * `made` is the checkout the desk gave the Seat: a folder that is no longer it
 * is refused, before anything is read and again just before the commit.
 *
 * `shown` is for a person's own press (`worktree/mergeBack`): every changed
 * file, as the screen named them. It commits those and nothing else, so a file
 * that came or went since is a refusal, and it may conclude a merge with files
 * nobody has staged yet, since those were named too.
 */
export const commitCardWork = async (
  cwd: string,
  before: readonly string[],
  message: string,
  credit: RuntimePresentation['coAuthor'] = null,
  deskCredit: string | null = DEFAULT_COMMIT_COAUTHOR,
  made: MadeCheckout | null = null,
  shown: readonly string[] | null = null,
): Promise<CardCommit> => {
  // For the person's screen only: an agent is told in the sentence it is refused with.
  const because = (why: NotCommitted['because'], about?: readonly string[]): { readonly why?: NotCommitted } => shown ? { why: { because: why, ...(about ? { about } : {}) } } : {}
  if (message.trim() === '') return { refused: 'Refused: a commit needs a message, so nothing was committed.' }
  if (message.length > COMMIT_MESSAGE_LIMIT) {
    return { refused: `Refused: the message is longer than ${COMMIT_MESSAGE_LIMIT} characters, so nothing was committed.` }
  }
  if (message.includes('\0')) return { refused: 'Refused: the message contains a NUL character, so nothing was committed.' }
  const stray = async (): Promise<CardCommit | null> => {
    const why = made && await strayed(cwd, made)
    return why ? { refused: `Refused: ${why.why}, so nothing was committed. ${strayedAdvice(why)}`, strayed: why } : null
  }
  const atFirst = await stray()
  if (atFirst) return atFirst
  let top: string
  try {
    top = (await git(cwd, ['rev-parse', '--show-toplevel'], { env: readEnv() })).trim()
  } catch {
    return { refused: 'Refused: this Seat’s checkout is not a git repository, so there is nothing to commit.' }
  }
  const filters = await gitFiltersOff(top, { env: readEnv() })
  const merging = await git(top, ['rev-parse', '--verify', '--quiet', 'MERGE_HEAD']).then(() => true, () => false)
  // A submodule is its own repository: the commit it is on is listed, and its files are never looked at.
  // What a person was shown is held to name by name: a new folder is the files in it, and a renamed file both its names.
  const status = ['status', '--porcelain=v1', ...(shown ? ['--untracked-files=all', '--no-renames'] : ['--untracked-files=normal']), '--ignore-submodules=dirty']
  let spelled: string[]
  let lines: string[]
  let entries: ReturnType<typeof zEntries>
  let unmoved: ReadonlySet<string>
  try {
    const read = { config: filters, env: readEnv() }
    const [plain, nul, without] = await Promise.all([
      git(top, status, read), git(top, [...status, '-z'], read), git(top, [...status, '--ignore-submodules=all', '-z'], read),
    ])
    lines = plain.split('\n').filter((line) => line.trim() !== '')
    spelled = lines.map(displayPath)
    entries = zEntries(nul)
    unmoved = new Set(zEntries(without).map((entry) => entry.path))
  } catch (error) {
    return { refused: `Refused: the checkout could not be read (${firstLine(error)}), so nothing was committed.`, ...because('unread', [firstLine(error)]) }
  }
  if (spelled.length !== entries.length) {
    return { refused: 'Refused: the checkout changed while it was being read, so nothing was committed. Call commit_work again.', ...because('moved') }
  }
  if (shown) {
    const named = new Set(shown)
    // A submodule that moved, which the project says not to look at: nobody was shown it, and it stays as it is.
    const kept = entries.map((entry) => named.has(entry.path) || unmoved.has(entry.path))
    spelled = spelled.filter((_path, index) => kept[index])
    entries = entries.filter((_entry, index) => kept[index])
    const now = new Set(entries.map((entry) => entry.path)), missing = [...named].filter((path) => !now.has(path))
    // A repository inside this one with changes of its own is shown, and its files are never committed from here.
    const inside = (await Promise.all(missing.map(async (path) => await isFolder(join(top, path)) ? [path] : []))).flat()
    if (inside.length > 0) return { refused: 'Refused: a repository inside this one has changes of its own.', ...because('repositories', inside) }
    if (missing.length > 0 || now.size > named.size) return { refused: 'Refused: the files are not the ones that were shown.', ...because('moved') }
  }
  const renames = renamesAtClaim(before)
  const seen = new Set([...before, ...renames.map(({ to }) => displayPath(`   ${to}`))])
  const left = new Set(renames.map(({ from }) => displayPath(`   ${from}`)))
  // A folder made at a renamed file's old name: Git names only the deletion while that is unstaged.
  const folders = new Set((await Promise.all(entries.filter((entry) => entry.status.includes('D') && dirtyAtClaim(entry.path, left))
    .map(async ({ path }) => await isFolder(join(top, path)) ? [path] : []))).flat())
  // A rename staged before the claim, and unstaged since, is a deletion and a new file, both the person's. What is written at the old name since is not.
  const beside = (entry: { readonly status: string; readonly path: string; readonly from: string | null }, spelled: string): boolean =>
    seen.has(spelled) || dirtyAtClaim(entry.path, seen) || (entry.status.includes('D') && !folders.has(entry.path) && dirtyAtClaim(entry.path, left))
    || (entry.from !== null && (dirtyAtClaim(entry.from, seen) || dirtyAtClaim(entry.from, left)))
  if (merging) {
    const conflicts = spelled.filter((_path, index) => /U|AA|DD/.test(entries[index]!.status))
    if (conflicts.length) {
      return { refused: `Refused: these files still have conflicts: ${conflicts.join(', ')}, so nothing was committed.`, ...because('conflicts', conflicts) }
    }
    const stagedBefore = entries.filter((entry, index) => {
      const staged = entry.status[0] !== ' ' && entry.status[0] !== '?'
      // A staged rename must not hide a pre-card edit under a new name.
      return staged && beside(entry, spelled[index]!)
    }).map((entry) => entry.path)
    if (stagedBefore.length) {
      return { refused: `Refused: these files were already dirty when this card was claimed and are staged: ${stagedBefore.join(', ')}, so the merge would commit the person’s own edits.` }
    }
  }
  let own = entries.filter((entry, index) => merging && !shown
    ? entry.status[0] !== ' ' && entry.status[0] !== '?'
    : !beside(entry, spelled[index]!))
  if (!merging && own.some((entry) => !unmoved.has(entry.path))) {
    // A project may say to ignore a submodule that moved. Git then stages nothing for it, and complete_claim does not count it.
    try {
      const counted = new Set(await countedPaths(top))
      own = own.filter((entry) => unmoved.has(entry.path) || counted.has(entry.path))
    } catch (error) {
      return { refused: `Refused: the checkout could not be read (${firstLine(error)}), so nothing was committed.` }
    }
  }
  if (!merging && own.length === 0) return nothingToCommit(top, seen)
  const paths = [...new Set(own.flatMap((entry) => (entry.from ? [entry.path, entry.from] : [entry.path])))]
  // What the card deleted or moved with git is staged already, and `git add` refuses such a path. One that is back as a new file is staged like any other.
  const fresh = new Set(entries.filter((entry) => entry.status[0] === '?').map((entry) => entry.path.replace(/\/$/, '')))
  const settled = new Set(own.flatMap((entry) => (entry.status[0] === 'D' ? [entry.path] : entry.status[0] === 'R' && entry.from ? [entry.from] : [])).filter((path) => !fresh.has(path)))
  // Git commits by name only what the disk has by that name. Not a folder where a file was, nor a name that went while something is still found under it.
  const replaced = !merging && (await Promise.all(paths.map((path) => settled.has(path)
    ? lstat(join(top, path)).then(() => true, () => false)
    : !path.endsWith('/') && unmoved.has(path) && isFolder(join(top, path))))).includes(true)
  const toStage = paths.filter((path) => !settled.has(path))
  const filtered = await filteredAmong(top, paths).catch(() => null)
  if (filtered === null) return { refused: 'Refused: the checkout’s git attributes could not be read, so nothing was committed.', ...because('unread') }
  if (filtered) {
    return { refused: 'Refused: some of this card’s files go through a git filter (such as LFS), so nothing was committed. Commit them yourself, or ask the person to.', ...because('filtered') }
  }
  const identity = await identityOf(top)
  if (!identity) {
    return { refused: 'Refused: this checkout has no git author (user.name and user.email), so nothing was committed. Set one, then call commit_work again.', ...because('author') }
  }
  const version = (await git(top, ['--version']).catch(() => '')).match(/^git version (\d+)\.(\d+)/)
  if (!version || Number(version[1]) < 2 || (Number(version[1]) === 2 && Number(version[2]) < 32)) {
    return { refused: 'Refused: committing a card requires Git 2.32 or newer for co-author trailers, so nothing was committed.', ...because('git-version') }
  }
  const scratch = await mkdtemp(join(tmpdir(), 'harnessdesk-commit-'))
  try {
    const pathspecs = join(scratch, 'paths')
    const text = join(scratch, 'message')
    await writeFile(pathspecs, paths.join('\0') + '\0')
    const unstaged = join(scratch, 'unstaged')
    await writeFile(unstaged, toStage.join('\0') + '\0')
    const gone = join(scratch, 'gone')
    await writeFile(gone, [...settled].join('\0') + '\0')
    await writeFile(text, await attributedMessage(top, message, credit, deskCredit))
    const env = isolatedEnv({
      GIT_AUTHOR_NAME: identity.name,
      GIT_AUTHOR_EMAIL: identity.email,
      GIT_COMMITTER_NAME: identity.name,
      GIT_COMMITTER_EMAIL: identity.email,
    })
    // `core.hooksPath` leaves out the hooks a configuration names itself.
    const config = [...filters, ...await gitCommandsOff(top, { env: readEnv() }), ...await storedAs(top), '-c', 'gc.auto=0', '-c', 'maintenance.auto=false']
    const add = (from: string): string[] => ['add', '--all', `--pathspec-from-file=${from}`, '--pathspec-file-nul']
    // With no path at all, `git add --all` takes the whole checkout.
    const staging = (!merging || shown !== null) && toStage.length > 0
    const start = (await git(top, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], { env }).catch(() => '')).trim()
    const base = start || (await git(top, ['hash-object', '-t', 'tree', '/dev/null'], { env })).trim()
    try {
      // Staged in a copy first: what Git would record is known before anything of the checkout's own changes.
      const tried = isolatedEnv({ GIT_INDEX_FILE: join(scratch, 'index') })
      const index = (await git(top, ['rev-parse', '--path-format=absolute', '--git-path', 'index'], { env })).replace(/\n$/, '')
      await copyFile(index, tried['GIT_INDEX_FILE']!).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error })
      if (staging) await git(top, add(unstaged), { config, env: tried })
      let inner = await repositoriesAdded(top, ['diff-index', '--cached', base], tried)
      // A merge may bring in a submodule the other side has.
      if (merging && inner.length) {
        const theirs = await repositoriesAdded(top, ['diff-index', '--cached', 'MERGE_HEAD'], tried)
        inner = inner.filter((path) => theirs.includes(path))
      }
      // The copy holds whatever is staged. What somebody else staged is not in this commit, and stays staged.
      if (!merging) inner = inner.filter((path) => paths.some((one) => `${path}/`.startsWith(one.endsWith('/') ? one : `${one}/`)))
      if (inner.length) return { ...await refusedRepositories(top, inner), ...because('repositories', inner) }
      // Reading the checkout took a while, and the agent may still be working in it.
      const since = await stray()
      if (since) return since
      if (staging) await git(top, add(unstaged), { config, env })
      // What Git makes of `commit <paths>` itself: the last commit with these paths over it, apart from whatever else is staged.
      const apart = replaced ? { ...env, GIT_INDEX_FILE: join(scratch, 'apart') } : null
      if (apart) {
        await git(top, ['read-tree', base], { config, env: apart })
        if (settled.size) await git(top, ['rm', '-q', '-f', '--cached', `--pathspec-from-file=${gone}`, '--pathspec-file-nul'], { config, env: apart })
        if (staging) await git(top, add(unstaged), { config, env: apart })
      }
      await git(
        top,
        ['commit', '--no-verify', '--no-gpg-sign', '--cleanup=verbatim', '--no-edit', `--file=${text}`,
          ...(merging || apart ? [] : [`--pathspec-from-file=${pathspecs}`, '--pathspec-file-nul'])],
        { config, env: apart ?? env },
      )
      const commit = (await git(top, ['rev-parse', '--verify', 'HEAD^{commit}'], { config, env })).trim()
      // `git commit <paths>` reads the files once more, and a folder may have become a repository since the look above.
      const late = merging ? [] : await repositoriesAdded(top, ['diff-tree', base, commit], env)
      if (late.length) {
        await git(top, start ? ['update-ref', 'HEAD', start, commit] : ['update-ref', '-d', 'HEAD', commit], { config, env })
        await git(top, start ? ['reset', '-q', '--', ...late] : ['rm', '-q', '-f', '--cached', '--', ...late], { config, env })
        return refusedRepositories(top, late)
      }
      return { commit, paths }
    } catch (error) {
      return { refused: `Refused: git did not commit (${firstLine(error)}), so nothing was committed.`, ...because('git', [firstLine(error)]) }
    }
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}
