import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execute = promisify(execFile)

/**
 * The floor for git the host runs on its own in a checkout an agent can write
 * to (#1074): evidence reads, status, the lane a flow cuts, `commit_work`.
 *
 * A repository's own configuration can name programs git runs by itself. An
 * agent that can write the checkout's `.git` — any agent whose runtime has no
 * sandbox, or one handed a repository somebody else prepared — can point them
 * at a script of its own, and the next git the host runs there would run it
 * with the host's access. These overrides are read at command-line
 * precedence, above the repository's configuration and anything it includes,
 * and are inherited by any git that git starts in turn. They cover exactly:
 * hooks (`core.hooksPath`), the filesystem monitor (`core.fsmonitor`), the ssh
 * command, commit and tag signing (and so the signing program), an external
 * diff program (`diff.external`), and the signature check `log` and `show`
 * make for each commit they print when `log.showSignature` is set, which
 * starts `gpg.program` for every commit that carries a signature. Submodule
 * diffs use short gitlink summaries rather than starting a child diff with its
 * own configuration.
 *
 * Filter drivers name programs as well, so automatic reads use an isolated
 * configuration (`git-read.ts`) that leaves out every filter the repository
 * defines. The filters the person's own system and global configuration define
 * are read apart from the repository and carried into it, so a status sees a
 * converted file (Git LFS, say) as the person's git does and a lane can be cut
 * from a tree that uses one. Host diffs also pass `--no-ext-diff --no-textconv`.
 * Automatic checkouts keep that private configuration through materialization,
 * inspect the target's attributes and refuse a file whose filter the person
 * has not defined; `commit_work` refuses any filtered file of its own, and also
 * excludes system and global configuration, but for how the person's Git stores
 * line endings and their attributes file, which name no program.
 *
 * Verbs a person triggers themselves — bringing a branch home, the git
 * client's own commit, checkout and worktree verbs — run with the person's
 * hooks, as their own git would, and are not held to this.
 */
export const HARDENED_GIT_CONFIG: readonly string[] = [
  '-c', 'core.hooksPath=/dev/null',
  '-c', 'core.fsmonitor=false',
  '-c', 'core.sshCommand=ssh',
  '-c', 'commit.gpgSign=false',
  '-c', 'tag.gpgSign=false',
  '-c', 'diff.external=',
  '-c', 'diff.submodule=short',
  '-c', 'log.showSignature=false',
]

const run = promisify(execFile)
type ReadOptions = { readonly env?: NodeJS.ProcessEnv; readonly signal?: AbortSignal }

/** The names of the settings that match, as Git sees them: included files and the person's own as well. */
const settingNames = async (cwd: string, pattern: string, options: ReadOptions): Promise<string[]> => {
  try {
    return (await run('git', ['-C', cwd, ...HARDENED_GIT_CONFIG,
      'config', '--null', '--name-only', '--get-regexp', pattern,
    ], { ...options, timeout: 20_000, maxBuffer: 1024 * 1024 })).stdout.split('\0').filter(Boolean)
  } catch (error) {
    if ((error as { code?: unknown }).code === 1) return [] // no matching settings
    throw error
  }
}

/** The repository's own commands off, for a write the host starts by itself. */
export const gitCommandsOff = async (cwd: string, options: ReadOptions = {}): Promise<string[]> =>
  commandsOff(await settingNames(cwd, COMMANDS, options))
const COMMANDS = '^hook\\.'
const commandsOff = (keys: readonly string[]): string[] => {
  const names = new Set(keys.filter(key => key.startsWith('hook.') && key.lastIndexOf('.') > 'hook.'.length).map(key => key.slice('hook.'.length, key.lastIndexOf('.'))))
  // -c splits at the first equals sign, as for the filters below.
  if ([...names].some(name => name.includes('='))) throw new Error('This git command name cannot be disabled for an automatic write.')
  return [...names].flatMap(name => ['-c', `hook.${name}.enabled=false`])
}

/** Configuration is read as Git sees it, including included and global drivers. */
export const gitFiltersOff = async (cwd: string, options: ReadOptions = {}): Promise<string[]> => filtersOff(await settingNames(cwd, FILTERS, options))
const FILTERS = '^filter\\.'
const filtersOff = (keys: readonly string[]): string[] => {
  const drivers = new Set<string>()
  for (const key of keys.filter(key => key.startsWith('filter.'))) {
    const last = key.lastIndexOf('.')
    if (last >= 'filter.'.length) {
      const name = key.slice('filter.'.length, last)
      // -c splits at the first equals sign, even when it belongs to a subsection.
      if (name.includes('=')) throw new Error('This git filter name cannot be disabled for an automatic read.')
      drivers.add(name)
    }
  }
  return [...drivers].flatMap((name) =>
    ['process', 'clean', 'smudge'].flatMap((field) => ['-c', `filter.${name}.${field}=`])
      .concat(['-c', `filter.${name}.required=false`]),
  )
}

/**
 * Every merge driver the configuration defines, pointed at `false`: a merge
 * the host tries on its own (merging a worktree back, before anything is
 * written) then starts no program the repository names, and a file such a
 * driver would have merged counts as conflicting — the cautious answer.
 */
export const gitMergeDriversOff = async (cwd: string, options: ReadOptions = {}): Promise<string[]> => {
  let listed: string
  try {
    listed = (await run('git', ['-C', cwd, ...HARDENED_GIT_CONFIG,
      'config', '--null', '--name-only', '--get-regexp', '^merge\\..*\\.driver$',
    ], { ...options, timeout: 20_000, maxBuffer: 1024 * 1024 })).stdout
  } catch (error) {
    if ((error as { code?: unknown }).code === 1) return [] // no matching settings
    throw error
  }
  const drivers = new Set<string>()
  for (const key of listed.split('\0').filter(Boolean)) {
    const name = key.slice('merge.'.length, key.length - '.driver'.length)
    if (name.includes('=')) throw new Error('This git merge driver name cannot be disabled for an automatic merge.')
    drivers.add(name)
  }
  return [...drivers].flatMap((name) => ['-c', `merge.${name}.driver=false`])
}

/** Automatic mutations keep their existing runner and configured-filter refusals. */
export const automaticMutationConfig = async (cwd: string, args: readonly string[], options: ReadOptions = {}): Promise<readonly string[]> => {
  if (!args.includes('worktree') || !args.includes('remove')) return HARDENED_GIT_CONFIG
  const keys = await settingNames(cwd, `${FILTERS}|${COMMANDS}`, options)
  return [...HARDENED_GIT_CONFIG, ...commandsOff(keys), ...filtersOff(keys)]
}
/** Read the configured destination without applying url.* rewrite rules. */
export const rawPushUrl = async (cwd: string, remote: string): Promise<string> => {
  const read = async (key: string) => {
    try { return (await execute('git', ['-C', cwd, ...HARDENED_GIT_CONFIG, 'config', '--get-all', key], { timeout: 20_000, maxBuffer: 4 * 1024 * 1024 })).stdout.trim() }
    catch (error) { if ((error as { code?: number }).code === 1 && !(error as { stderr?: string }).stderr?.trim()) return ''; throw error }
  }
  return await read(`remote.${remote}.pushurl`) || await read(`remote.${remote}.url`)
}

export const githubRepositoryFromUrl = (url: string): string | null =>
  /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?$/.exec(url)?.[1] ?? null
