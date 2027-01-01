/** Shared by the host, PATH stand-ins and bridges. No shell evaluation or I/O. */
export type GitSteerMode = 'ask' | 'redirect' | 'off'
export type GitWriteProjectMode = 'inherit' | GitSteerMode
export interface GitWritePreferences { readonly steer: GitSteerMode; readonly recordOutside: boolean; readonly projects?: Readonly<Record<string, GitWriteProjectMode>> }
/** Commands refused as a read of a credential, each by the words that name it. */
export const CREDENTIAL_READS = ['gh auth token', 'gh auth git-credential', 'gh auth status --show-token', 'git credential fill'] as const
export type CredentialRead = (typeof CREDENTIAL_READS)[number]
export type GitWrite =
  | { readonly kind: 'push'; readonly remote?: string; readonly source?: string; readonly branch?: string; readonly upstream: boolean; readonly force: boolean }
  | { readonly kind: 'forge'; readonly tool: string; readonly args: Readonly<Record<string, string | number | boolean>>; readonly bodyFile?: string; readonly fill?: boolean }
  | { readonly kind: 'unmappable'; readonly reason: string; readonly tool?: string; readonly credential?: CredentialRead; readonly forge?: true; readonly push?: true }
/** The refusal of a command that would read a forge credential. It is neither a push nor a forge write, so the caller words it as its own kind. */
export const CREDENTIAL_REFUSAL = 'HarnessDesk does not hand out forge credentials; use the pr_* tools for forge work.'
const refuseCredential = (read: CredentialRead): GitWrite => ({ kind: 'unmappable', reason: CREDENTIAL_REFUSAL, credential: read })
const refuse = (reason: string, tool?: string): GitWrite => ({ kind: 'unmappable', reason: `${reason} Use git_push or the pr_* tools instead.`, ...(tool ? { tool } : {}) })
/** Certainly a push, in words that cannot be translated into one the desk makes. */
const refusePush = (reason: string): GitWrite => ({ ...refuse(reason), push: true } as GitWrite)
/** A command one reader took for a write and another could not read. It is held for what the first one saw. */
export const UNREAD_GIT_WRITE: GitWrite = refuse('HarnessDesk could not read what this command would do.')
export function gitWritePreferences(value: unknown): GitWritePreferences {
  const raw = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  return { steer: raw['steer'] === 'off' || raw['steer'] === 'redirect' ? raw['steer'] : 'ask', recordOutside: raw['recordOutside'] !== false }
}
/** What Git answered when it was asked something. */
export interface GitAnswer { readonly code: number; readonly stdout: string; readonly stderr: string }
/** I/O belongs to the caller: it asks the real Git. Undefined where Git could not be asked or did not answer in time. */
export type GitReader = (args: readonly string[]) => GitAnswer | undefined
/**
 * What Git would run for a name that is not a command of its own: each reading
 * where there can be more than one, null where the name stands for nothing
 * else, and undefined where that could not be told.
 */
export type GitAliasResolver = (verb: string, globals: readonly string[]) => string | readonly string[] | null | undefined
/** Global options without those that take a setting from a variable, and the settings those name. */
function withoutConfigEnv(globals: readonly string[]): { readonly rest: readonly string[]; readonly named: readonly string[] } {
  const rest: string[] = [], named: string[] = []
  for (let i = 0; i < globals.length; i++) {
    if (globals[i] === '--config-env') named.push(globals[++i] ?? '')
    else if (globals[i]!.startsWith('--config-env=')) named.push(globals[i]!.slice('--config-env='.length))
    else rest.push(globals[i]!)
  }
  return { rest, named }
}
const SETTINGS_READ = '^(alias\\..*|help\\.autocorrect)$'
/** Git's own commands win over aliases, except the few it is retiring, and it
 * may correct a mistyped name. Cache only the command inventory; aliases are
 * checkout-local and must be read at each invocation. */
export function gitAliasResolver(read: GitReader): GitAliasResolver {
  const kept = new Map<string, ReadonlySet<string>>()
  /** The commands in these of Git's lists. Null where this Git has no such list, undefined where it did not answer. */
  const listed = (globals: readonly string[], lists: string): ReadonlySet<string> | null | undefined => {
    const answer = read([...globals, `--list-cmds=${lists}`])
    return answer && (answer.code === 0 ? new Set(answer.stdout.split(/\s+/).filter(Boolean)) : null)
  }
  /** The commands no alias can stand in for. An older Git has no list of those it is retiring, and lets no alias replace one. */
  const fixed = (globals: readonly string[]): ReadonlySet<string> | null | undefined => {
    const where = globals.filter(option => option.startsWith('--exec-path=')), key = where.join('\0'), known = kept.get(key)
    if (known) return known
    const all = listed(where, 'builtins,others')
    if (!all) return all
    const retiring = listed(where, 'deprecated')
    if (retiring === undefined) return undefined
    const names = new Set([...all].filter(name => !retiring?.has(name)))
    kept.set(key, names)
    return names
  }
  return (verb, globals) => {
    const commands = fixed(globals)
    if (commands === undefined) return undefined
    if (commands?.has(verb)) return null
    let answer = read([...globals, 'config', '--null', '--get-regexp', SETTINGS_READ])
    if (answer && answer.code > 1) {
      // Git refuses the command for the same reason, except where the reason was a variable this reader does not have.
      const { rest, named } = withoutConfigEnv(globals)
      if (!named.length) return null
      if (named.some(name => /^(?:alias|help|include|includeif)\./i.test(name))) return undefined
      answer = read([...rest, 'config', '--null', '--get-regexp', SETTINGS_READ])
      if (answer && answer.code > 1) return null
    }
    if (!answer) return undefined
    const settings = answer.stdout.split('\0').filter(Boolean).map(entry => { const end = entry.indexOf('\n'); return end < 0 ? [entry] as const : [entry.slice(0, end), entry.slice(end + 1)] as const })
    const last = (is: (name: string) => boolean) => settings.findLast(([name]) => is(name))
    // Both forms are read: which one counts, and whether the second is known at all, is up to the Git version. A key keeps the
    // capitals of its middle part, and Git compares a name without regard to them.
    const aliases = [last(name => name === `alias.${verb}.command`)?.[1], last(name => name.toLowerCase() === `alias.${verb}`.toLowerCase())?.[1]].filter(value => value !== undefined)
    if (aliases.length) return aliases
    const corrects = last(name => name === 'help.autocorrect')
    if (!corrects || corrects[1] !== undefined && /^(?:0*|never|show|no|off|false)$/i.test(corrects[1])) return null
    // Git itself says which name it would take, with correcting off. It is asked only about a name that is no command and no
    // alias, by a list read just now, so there is nothing it could run; were there still, `-h` would only print its usage.
    if (!commands) return null
    const now = listed(globals, 'main,others,builtins')
    if (!now) return now
    const plain = verb.toLowerCase()
    for (const name of now) if (name.toLowerCase() === plain) return name === verb ? null : name
    const near = /^[\w-]+$/.test(verb) ? read([...globals, '-c', 'help.autocorrect=0', verb, '-h']) : undefined
    if (!near) return undefined
    const names = near.stderr.split('\n').filter(line => line.startsWith('\t')).map(line => line.trim())
    return names.length === 1 ? names : null
  }
}
const globalValues = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env', '--attr-source'])
const globalFlags = new Set(['-p', '-P', '--paginate', '--no-pager', '--bare', '--no-replace-objects', '--literal-pathspecs', '--glob-pathspecs', '--noglob-pathspecs', '--icase-pathspecs', '--no-optional-locks', '--no-lazy-fetch', '--no-advice', '--no-refresh', '--no-auto-gc'])
/** The global options of a git command that say which repository it acts on, in the order given. */
export const gitRepositoryOptions = (argv: readonly string[]): readonly string[] => {
  const found: string[] = []
  for (let index = 0; index < argv.length && argv[index]!.startsWith('-'); index++) {
    const option = argv[index]!, value = globalValues.has(option) ? argv[++index] ?? '' : ''
    if (option === '-C' || option === '--git-dir' || option === '--work-tree') found.push(option, value)
    else if (option.startsWith('--git-dir=') || option.startsWith('--work-tree=')) found.push(option)
  }
  return found
}
const isTrue = (value: string): boolean => ['1', 't', 'T', 'true', 'TRUE', 'True'].includes(value)
/** Options of `git push` that take the next word where no `=` follows. Git knows each by any beginning of its name that is no other's. */
const pushValues = ['--push-option', '--repo', '--receive-pack', '--exec', '--recurse-submodules']
/** Whether these words after `git push` ask for help or for a dry run that no later word takes back. */
function pushSendsNothing(words: readonly string[]): boolean {
  let dry = false
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!
    if (word === '--') break
    if (word === '--help' || word === '-h') return true
    if (word === '-n' || word === '--dry-run') dry = true
    else if (word.length > 5 && '--no-dry-run'.startsWith(word)) dry = false
    else if (word.length > 2 && pushValues.some(option => option.startsWith(word)) || /^-[^-o]*o$/.test(word)) i++
  }
  return dry
}
/** Whether `git subtree` is asked to push: its command is the first word that is neither an option nor an option's value. */
function subtreePushes(words: readonly string[]): boolean {
  let unsure = false
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!
    if (word === '--') return words[i + 1] === 'push'
    if (word === '-h' || word === '--help') return false
    if (!word.startsWith('-')) return word === 'push' || unsure && words.includes('push', i)
    if (['--prefix', '--annotate', '--branch', '--onto', '--message'].includes(word) || /^-[qd]*[Pbm]$/.test(word)) i++
    else if (!/^--[^=]+=|^-[qd]*(?:[PbmS].*)?$/.test(word) && !/^--(?:no-)?(?:quiet|debug|rejoin|squash|ignore-joins|gpg-sign)$/.test(word)) unsure = true
  }
  return false
}
/** gh's own groups in which no command has a `-h` of its own, so that it asks for help. */
const helpGroups = new Set(['agent-task', 'alias', 'api', 'attestation', 'browse', 'cache', 'codespace', 'completion', 'extension', 'gist', 'gpg-key', 'help', 'issue', 'label', 'org', 'pr', 'preview', 'project', 'release', 'ruleset', 'run',
  'search', 'secret', 'ssh-key', 'status', 'variable', 'version', 'workflow'])
/** gh's own groups in which `-h` can be a host or an address, and takes a value. */
const hostGroups = new Set(['auth', 'config', 'repo'])
/** Options of gh that never take the next word, in any of its commands. */
const ghSwitches = new Set(('--accept-visibility-change-consequences --active --add-readme --admin --all --allow-forking --allow-update-branch --allow-write --approve --archived --auto --bundle-from-oci --checkout --cleanup-tag --clear --clipboard --clobber --clone --compact --config --conflict-status --create-if-none --debug --default --default-branch-only --default-permissions --delete-branch --delete-branch-on-merge --delete-last --deny-self-hosted-runners --detach --disable-auto --disable-issues --disable-wiki --draft --drafts --dry-run --edit-last --editor --enable-advanced-security --enable-auto-merge --enable-discussions --enable-issues --enable-merge-commit --enable-projects --enable-rebase-merge --enable-secret-scanning --enable-secret-scanning-push-protection --enable-squash-merge --enable-wiki --exclude-drafts --exclude-pre-releases --exit-status --expand --fail-fast --fail-on-no-commits --failed --files --fill --fill-first --fill-verbose --follow --fork --full --generate-notes --include --include-all-branches --include-content --include-prs --insecure-storage --insiders --internal --latest --list --locked --log --log-failed --merge --merged --name-only --no-archived --no-assignee --no-browser --no-label --no-maintainer-edit --no-milestone --no-project --no-public-good --no-repos-selected --no-store --notes-from-tag --numeric --paginate --parents --patch --prerelease --private --projects --public --push --raw --rebase --recurse-submodules --recursive --releases --remove-milestone --request-changes --required --reset-scopes --secret --settings --silent --single-column --skip-existing --skip-ssh-key --slurp --squash --undo --unset --verbose --verify-only --verify-tag --version --view --watch --web --wiki --with-token --yaml --yes -y').split(' '))
/** Options of gh that take the next word, in every command that has them. */
const ghValues = new Set(('--add --add-assignee --add-label --add-project --add-reviewer --add-topic --app --archive --assignee --attempt --author --author-date --author-email --author-name --base --body --body-file --branch --branch-repo --bundle --cache --cert-identity --cert-identity-regex --cert-oidc-issuer --checks --codespace --color --commenter --commit --committer --committer-date --committer-email --committer-name --created --custom-trusted-root --data-type --date --days --debug-file --default-branch --desc --description --devcontainer-path --digest-alg --dir --discussion-category --display-name --env --env-file --event --exclude --extension --field --field-id --filename --filter --followers --fork-name --forks --format --git-protocol --gitignore --good-first-issues --hash --head --header --help-wanted-issues --homepage --host --hostname --id --idle-timeout --include-forks --input --interactions --interval --involves --iteration-id --job --jq --key --label --language --license --limit --location --machine --match --match-head-commit --mention --mentions --merged-at --method --milestone --name --notes --notes-file --notes-start-tag --number --number-topics --order --org --output --owner --parent --pattern --pin --precompiled --predicate-type --preview --profile --project --project-id --raw-field --reactions --readme --reason --recover --ref --remote-name --remove --remove-assignee --remove-label --remove-project --remove-reviewer --remove-scopes --remove-topic --repo --repo-owner --repos --retention-period --review --review-requested --reviewed-by --reviewer --scopes --search --server-port --signer-digest --signer-repo --signer-workflow --single-select-option-id --single-select-options --size --sort --source-digest --source-owner --source-ref --stars --state --subject --succeed-on-no-caches --tag --target --target-owner --team --team-mentions --text --title --topic --tree --tuf-root --tuf-url --type --updated --upstream-remote-name --url --visibility --workflow -A -B -D -F -H -L -O -R -S -T -X -b -g -h -j -k -o -q').split(' '))
/** Options of gh that take the next word in some commands and not in these. */
const ghSwitchIn: Readonly<Record<string, readonly string[]>> = {
  '--closed': ['project list'], '--comment': ['pr review'], '--comments': ['issue view', 'pr view'], '--json': ['workflow run'], '--remote': ['repo fork'], '--shell': ['alias set'], '--source': ['repo list'], '--status': ['codespace create'], '--template': ['repo edit'],
  '--force': ['codespace delete', 'extension install', 'extension upgrade', 'label clone', 'label create', 'pr checkout', 'repo sync', 'run cancel'], '--user': ['secret delete', 'secret list', 'secret set'],
  '-a': ['auth status', 'cache delete', 'pr review', 'run list', 'workflow list'], '-c': ['auth login', 'auth refresh', 'issue develop', 'issue view', 'pr review', 'pr status', 'pr view', 'repo create'],
  '-d': ['codespace ssh', 'pr close', 'pr create', 'pr list', 'pr merge', 'release create', 'run rerun'], '-e': ['codespace cp', 'issue comment', 'issue create', 'pr comment', 'pr create'],
  '-f': ['codespace delete', 'codespace logs', 'label clone', 'label create', 'pr checkout', 'pr create'], '-i': ['api'], '-l': ['issue develop'], '-m': ['pr merge'], '-n': ['browse', 'repo autolink create'],
  '-p': ['browse', 'gist create', 'release create', 'ruleset list', 'ruleset view'], '-r': ['browse', 'codespace cp', 'gist view', 'pr merge', 'pr review'], '-s': ['alias set', 'browse', 'codespace create', 'extension browse', 'pr merge'], '-t': ['auth status'],
  '-u': ['repo set-default', 'secret delete', 'secret list', 'secret set'], '-v': ['repo set-default', 'run view'],
  '-w': ['auth login', 'browse', 'codespace code', 'codespace create', 'codespace list', 'extension search', 'gist create', 'gist view', 'issue comment', 'issue create', 'issue list', 'issue view', 'label list', 'pr checks', 'pr comment', 'pr create', 'pr diff', 'pr list', 'pr view', 'project list', 'project view', 'release view', 'repo autolink list', 'repo deploy-key add', 'repo license view', 'repo view', 'ruleset check', 'ruleset list', 'ruleset view', 'run view', 'search code', 'search commits', 'search issues', 'search prs', 'search repos', 'workflow view'],
}
/** Whether an option takes the next word in this command of gh: `new` is one gh had not when these were written down, `either` one it has both ways. */
function ghTakes(option: string, command: string): 'value' | 'nothing' | 'either' | 'new' {
  if (ghValues.has(option)) return 'value'
  if (ghSwitches.has(option)) return 'nothing'
  const without = ghSwitchIn[option]
  return !without ? 'new' : without.some(one => command === one || command.startsWith(`${one} `)) ? 'nothing' : 'either'
}
/** The command these words name, found as gh finds it: an option it does not know there takes the next word with it. */
function ghCommand(words: readonly string[]): readonly string[] {
  const named: string[] = []
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!
    if (word === '--') break
    if (!word.startsWith('-')) { if (word) named.push(word); continue }
    if (word.includes('=') || word === '--help' || word === '--version' || !word.startsWith('--') && word.length !== 2) continue
    if (i >= words.length - 2) break
    i++
  }
  return named
}
/**
 * How gh can take these words. Where it is not certain that an option takes the
 * next word as its value, both ways are followed. A way that ends in help, or
 * in an option still waiting for its value, does nothing and is left out:
 * `runs` is false only where no other way is left. `token` is whether one that
 * is left asks for the token to be shown. `short` is what `-h` is in this
 * command: `help`, a `value`, or `theirs`, for an alias or an extension to
 * read. `--help` is help everywhere, after an option new to this list as well.
 */
function ghEndings(words: readonly string[], command: string, short: 'help' | 'value' | 'theirs'): { readonly runs: boolean; readonly token: boolean } {
  const WAITS = 1, HELP = 2, TOKEN = 4, ENDED = 8, PERHAPS = 16
  let ways = new Set([0])
  for (const word of words) {
    const next = new Set<number>()
    for (const way of ways) {
      const set = (bit: number, value: string | undefined) => value === undefined || isTrue(value) ? way | bit : way & ~bit
      if (way & WAITS) next.add(way & PERHAPS && word === '--help' ? way & ~(WAITS | PERHAPS) | HELP : way & ~(WAITS | PERHAPS))
      else if (way & ENDED || !word.startsWith('-') || word === '-') next.add(way)
      else if (word === '--') next.add(way | ENDED)
      else if (word.startsWith('--')) {
        const equals = word.indexOf('='), option = equals < 0 ? word : word.slice(0, equals), value = equals < 0 ? undefined : word.slice(equals + 1)
        if (option === '--help') next.add(set(HELP, value))
        else if (option === '--show-token') next.add(set(TOKEN, value))
        else {
          const takes = value === undefined ? ghTakes(option, command) : 'nothing'
          if (takes !== 'value') next.add(way)
          if (takes !== 'nothing') next.add(way | WAITS | (takes === 'new' ? PERHAPS : 0))
        }
      } else {
        let now: number | null = way
        for (let at = 1; at < word.length && now !== null; at++) {
          const takes = word[at] === 'h' && short !== 'value' ? short : ghTakes(`-${word[at]}`, command)
          const valued: number = at === word.length - 1 ? now | WAITS | (takes === 'new' ? PERHAPS : 0) : now
          if (takes === 'help') now = null
          else if (word[at + 1] === '=') { next.add(word[at] === 't' ? isTrue(word.slice(at + 2)) ? now | TOKEN : now & ~TOKEN : now); now = null }
          else {
            if (takes !== 'nothing') next.add(valued)
            if (takes === 'value') now = null
            else if (word[at] === 't') now |= TOKEN
          }
        }
        if (now !== null) next.add(now)
      }
    }
    ways = next
  }
  const left = [...ways].filter(way => !(way & (WAITS | HELP)))
  return { runs: left.length > 0, token: left.some(way => way & TOKEN) }
}
/** Whether short options of `gh api` written together hold a field, or a method other than GET. `-i` is the only one that takes no value. */
const apiGroupWrites = (argv: readonly string[]): boolean => argv.some((arg, i) => {
  const [, option, value] = /^-i+([XFf])=?([\s\S]*)$/.exec(arg) ?? []
  return option !== undefined && (option !== 'X' || (value || argv[i + 1])?.toUpperCase() !== 'GET')
})
/** Consume values before looking for a verb or a help word. Unknown options
 * cannot be native reads: git would reject them before running any verb.
 * `own` counts the words that belong to this command, where the caller read it
 * out of a longer line: the checks for `gh auth status` and `git credential fill`
 * look no further than those. */
export function parseGitWrite(binary: string, argv: readonly string[], alias?: GitAliasResolver, depth = 0, own = argv.length): GitWrite | null {
  const name = binary.split(/[\\/]/).at(-1)
  if (name === 'git') {
    let index = 0, overrides = false
    const globals: string[] = []
    while (argv[index]?.startsWith('-')) {
      const option = argv[index++]!
      globals.push(option)
      if (['--help', '-h', '--version', '-v', '--html-path', '--man-path', '--info-path'].includes(option)) return null
      if (globalValues.has(option)) { globals.push(argv[index++] ?? ''); overrides = true }
      else if (/^-(?:C|c).+/.test(option) || /^--(?:git-dir|work-tree|namespace|super-prefix|config-env|attr-source)=/.test(option)) overrides = true
      // --exec-path has an optional value only in the = form. Without it git
      // prints the path and exits, even when more words follow.
      else if (option === '--exec-path' || option.startsWith('--list-cmds=')) return null
      else if (!globalFlags.has(option) && !option.startsWith('--exec-path=')) return refuse('Unsupported Git global option.')
    }
    const verb = argv[index]
    if (!verb) return null
    // `fill` prints what the credential helpers hold. `approve` and `reject` print nothing, and Git's own
    // requests to a helper are not this command. A help flag prints usage only.
    if (verb === 'credential' && argv[index + 1] === 'fill' && index + 1 < own && !argv.slice(index + 2, own).some(arg => arg === '--help' || arg === '-h'))
      return refuseCredential('git credential fill')
    if (verb !== 'push') {
      // Git starts these as programs, and a disk that does not tell capitals apart has them under either name.
      const program = verb.toLowerCase()
      if (['send-pack', 'http-push'].includes(program) || program === 'lfs' && argv[index + 1] === 'push' || program === 'subtree' && (argv[index + 1] === 'push' || subtreePushes(argv.slice(index + 1, own)))) return refusePush('This Git transport cannot be translated safely.')
      const inline = globals.flatMap((arg, i) => arg === '-c' ? [globals[i + 1] ?? ''] : arg.startsWith('-c') ? [arg.slice(2)] : [])
        .findLast(value => [`alias.${verb}`, `alias.${verb}.command`].includes(value.replace(/=[\s\S]*$/, '')) || value.toLowerCase().startsWith(`alias.${verb}=`.toLowerCase()))?.replace(/^[^=]*=/, '')
      const found = alias?.(verb, globals)
      const readings = typeof found === 'string' ? [found] : found ?? (found === undefined && inline !== undefined ? [inline] : [])
      if (!readings.length) return alias && found === undefined ? UNREAD_GIT_WRITE : null
      for (const reading of readings) {
        if (reading.trimStart().startsWith('!') || depth >= 8) return refuse('A shell Git alias cannot be translated safely.')
        const words = shellWords(reading)
        if (!words || words.complex) return refuse('The Git alias cannot be translated safely.')
        // The options before the name still hold for what it stands for, a second alias among them.
        const expanded = parseGitWrite('git', [...globals, ...words.tokens, ...argv.slice(index + 1)], alias, depth + 1, globals.length + words.tokens.length + Math.max(0, own - (index + 1)))
        if (expanded) return expanded
      }
      return null
    }
    if (pushSendsNothing(argv.slice(index + 1, own))) return null
    const positional: string[] = []; let upstream = false, force = false, unsupported: string | undefined, options = true
    for (let i = index + 1; i < argv.length; i++) {
      const arg = argv[i]!, flag = arg.split('=')[0]!
      if (options && arg === '--') { options = false; continue }
      if (options && ['-o', '--push-option', '--repo', '--receive-pack', '--exec'].includes(flag)) {
        if (!arg.includes('=')) i++
        unsupported = arg; continue
      }
      if (options && /^-o.+/.test(arg)) { unsupported = arg; continue }
      if (options && (arg === '-u' || arg === '--set-upstream')) upstream = true
      else if (options && ['-f', '--force', '--force-with-lease'].includes(arg)) force = true
      else if (options && arg.startsWith('-')) unsupported = arg
      else positional.push(arg)
    }
    if (overrides) return refusePush('Git global options cannot be translated safely.')
    if (unsupported) return refusePush(`Unsupported push option ${unsupported}.`)
    if (positional.length > 2) return refusePush('Multiple push refspecs cannot be translated safely.')
    const [remote, refspec] = positional
    if (remote && remote !== 'origin') return refusePush('Only the project origin can be sent through the gateway.')
    const parts = refspec?.split(':') ?? []
    if (parts.length > 2 || parts.some(part => !part || /[*?~^\s]/.test(part)) || parts.some(part => part.startsWith('refs/') && !part.startsWith('refs/heads/'))) return refusePush('Only a single branch push can be translated.')
    const source = parts[0], branch = (parts[1] ?? (source === 'HEAD' ? undefined : source))?.replace(/^refs\/heads\//, '')
    return { kind: 'push', ...(remote ? { remote } : {}), ...(source ? { source } : {}), ...(branch ? { branch } : {}), upstream, force }
  }
  if (name !== 'gh') return null
  const refuseGh = (reason: string): GitWrite => ({ kind: 'unmappable', reason: `${reason} Use git_push or the pr_* tools instead.`, forge: true })
  const words = argv.slice(0, own), command = ghCommand(words), loose = words.filter(word => !word.startsWith('-'))
  const auth = (verb: string) => [command, loose, argv].some(([group, name]) => group === 'auth' && name === verb)
  const short = !command[0] || helpGroups.has(command[0]) && !(command[0] === 'extension' && command[1] === 'exec') ? 'help' : hostGroups.has(command[0]) ? 'value' : 'theirs'
  const { runs, token } = ghEndings(words, command.join(' '), short)
  if (token && auth('status')) return refuseCredential('gh auth status --show-token')
  if (!runs) return null
  for (const verb of ['token', 'git-credential'] as const) if (auth(verb)) return refuseCredential(`gh auth ${verb}`)
  if (argv[0] === 'api') return argv.some(arg => arg.startsWith('-f') || arg.startsWith('-F') || /^(?:--field|--raw-field|--input)(?:=|$)/.test(arg)) || argv.some((arg, i) => (arg === '-X' || arg === '--method') && argv[i + 1]?.toUpperCase() !== 'GET' || /^(?:-X|--method=)(?!GET$).+/.test(arg)) || apiGroupWrites(argv) ? refuseGh('Forge API writes cannot be translated safely.') : null
  if (!['pr', 'issue', 'release', 'repo', 'search', 'auth', 'version', 'help', 'status', 'browse', 'run', 'workflow', 'extension', 'label', 'project', 'cache', 'codespace', 'gist', 'gpg-key', 'ssh-key', 'ruleset'].includes(argv[0] ?? '')) return refuseGh('An unresolved forge alias cannot be translated safely.')
  const groupIndex = argv.findIndex(arg => arg === 'pr' || arg === 'issue')
  const group = argv[groupIndex], verb = argv[groupIndex + 1]
  if (!(group === 'pr' && ['create', 'edit', 'merge', 'comment', 'review'].includes(verb ?? '') || group === 'issue' && verb === 'comment')) {
    return ['view', 'list', 'status', 'diff', 'checks'].includes(argv[1] ?? '') || ['version', 'help', 'status', 'search', 'browse'].includes(argv[0] ?? '') ? null : refuseGh('This forge mutation cannot be translated safely.')
  }
  const tool = group === 'issue' ? 'issue_comment' : `pr_${verb === 'edit' ? 'update' : verb}`
  const refuseForge = (reason: string) => refuse(reason, tool)
  if (groupIndex !== 0) return refuseForge('Forge global options cannot be translated safely.')
  const args: Record<string, string | number | boolean> = {}; let bodyFile: string | undefined, fill = false
  const strings: Record<string, string> = { '--title': 'title', '-t': 'title', '--body': 'body', '-b': 'body', '--base': 'base', '-B': 'base', '--match-head-commit': 'head' }
  const allowed: Record<string, readonly string[]> = { create: ['title', 'body', 'base'], edit: ['title', 'body', 'base'], merge: ['body', 'head'], comment: ['body'], review: ['body'] }
  const rest = argv.slice(groupIndex + 2)
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!, equals = arg.indexOf('='), flag = equals < 0 ? arg : arg.slice(0, equals)
    const key = strings[flag]
    if (key || flag === '--body-file' || flag === '-F') {
      const value = equals < 0 ? rest[++i] : arg.slice(equals + 1)
      if (value === undefined) return refuseForge(`Missing value for ${flag}.`)
      if (key) { if (!allowed[verb!]?.includes(key)) return refuseForge(`Unsupported option ${flag}.`); args[key] = value }
      else { if (value === '-') return refuseForge('Reading a body from stdin is not supported.'); bodyFile = value }
    } else if (verb === 'create' && arg === '--draft') args['draft'] = true
    else if (verb === 'create' && arg === '--fill') fill = true
    else if (verb === 'merge' && ['--squash', '--merge', '--rebase'].includes(arg)) args['method'] = arg.slice(2)
    else if (verb === 'review' && ['--approve', '--request-changes', '--comment', '-a', '-r', '-c'].includes(arg)) args['event'] = ({ '-a': 'approve', '-r': 'request-changes', '-c': 'comment' } as Record<string, string>)[arg] ?? arg.slice(2)
    else if (!arg.startsWith('-') && verb !== 'create' && args['number'] === undefined && /^[1-9]\d*$/.test(arg)) args['number'] = Number(arg)
    else return refuseForge(`Unsupported forge argument ${arg}.`)
  }
  return { kind: 'forge', tool, args, ...(bodyFile ? { bodyFile } : {}), ...(fill ? { fill } : {}) }
}
/** Parse argv without evaluating substitutions. Shell wrappers are recursively
 * unwrapped; a simple leading cd is allowed only for recognition (never exec). */
export function parseGitCommand(command: string, depth = 0, alias?: GitAliasResolver): GitWrite | null { return commandWrite(command, depth, alias).write }
/** Whether a push stands in the line itself, alone or among other commands. */
export function gitCommandNamesPush(command: string, alias?: GitAliasResolver): boolean { return commandWrite(command, 0, alias).push === true }
/** Display uses precisely the same wrapper recognition as steering. */
export function unwrapGitCommand(command: string, depth = 0): string {
  if (depth > 8) return command
  const words = shellWords(command), script = words && !words.complex && shellScript(words.tokens)
  if (typeof script === 'string') return unwrapGitCommand(script, depth + 1)
  return depth > 0 && words && !words.complex ? words.tokens.map(word => /^[A-Za-z0-9_./:@%+=,-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`).join(' ') : command
}
/** Leading directory changes are interpreted only as paths by the host. */
export function gitCommandDirectories(command: string): readonly string[] {
  const text = unwrapGitCommand(command), cd = /^\s*cd\s+('[^']*'|"[^"$`]*"|[^\s;&|]+)\s*&&\s*([\s\S]+)$/.exec(text)
  if (!cd) return []
  const path = shellWords(cd[1]!)?.tokens[0]
  return path === undefined ? [] : [path, ...gitCommandDirectories(cd[2]!)]
}
/** Observation alone may inspect one concrete command with harmless output
 * redirects / echo suffixes. This never authorizes translating a compound. */
export function parseCompletedGitCommand(command: string, alias?: GitAliasResolver): GitWrite | null {
  const text = unwrapGitCommand(command)
  const simple = text.replace(/\s+&&\s+echo(?:\s+[^;&|<>$`()\n]*)?$/, '').replace(/\s+2>\s*&1\s*$/, '')
  return parseGitCommand(simple, 0, alias)
}
function shellScript(tokens: readonly string[]): string | undefined {
  if (!/^(?:.*\/)?(?:ba|z|k|da|fi)?sh$/.test(tokens[0] ?? '')) return undefined
  for (let i = 1; i < tokens.length; i++) {
    const flag = tokens[i]!
    if (/^-[a-zA-Z]*c[a-zA-Z]*$/.test(flag)) return tokens[i + 1]
    if (!/^-[a-zA-Z]+$/.test(flag) && !['--login', '--noprofile', '--norc', '--posix'].includes(flag)) return undefined
  }
  return undefined
}
/** The executable inside shell wrappers, rather than the shell's own path. */
export function gitCommandUsesAbsoluteBinary(command: string): boolean { return /^(?:\/|[A-Za-z]:[\\/])/.test(commandWrite(command, 0).binary ?? '') }
/** Where output or input goes is not a word of the command. */
function shellWords(command: string): { tokens: string[]; complex: boolean; own: (index: number) => number; remark: (index: number) => boolean } | null {
  const tokens: string[] = []; let word = '', quote = '', escaped = false, complex = false, started = false
  // Where a command ends, as a count of the words before it, and the runs of words that are a comment.
  const ends: number[] = [], comments: (readonly [number, number])[] = []
  let comment: number | null = null, aside = false
  const flush = () => { if (started) { if (aside) aside = false; else tokens.push(word) } word = ''; started = false }
  const chars = [...command]
  for (let at = 0; at < chars.length; at++) {
    const char = chars[at]!
    if (escaped) { word += char; started = true; escaped = false; continue }
    if (char === '\\' && quote !== "'") { escaped = true; started = true; continue }
    if (quote) { if (char === quote) quote = ''; else { word += char; if (quote === '"' && /[$`]/.test(char)) complex = true } continue }
    if (char === "'" || char === '"') { quote = char; started = true; continue }
    if (char === '#' && !started && comment === null) { comment = tokens.length; ends.push(comment) }
    if (/\s/.test(char)) {
      flush()
      if (char === '\n') { aside = false; if (comment !== null) comments.push([comment, tokens.length]); comment = null; ends.push(tokens.length) }
      continue
    }
    if (/[;&|<>$`()]/.test(char)) {
      complex = true
      // `2>`: the number names a stream.
      if (/[<>]/.test(char) && started && /^\d+$/.test(word) && /\d/.test(chars[at - 1]!)) { word = ''; started = false }
      flush()
      if (/[<>]/.test(char)) aside = true
      else if (/[;`()]/.test(char) || !/[<>]/.test(chars[at - 1] ?? '') && char !== '$') aside = false
      // `2>&1`, `&>` and `>|` redirect; they do not end a command.
      if (/[;`()]/.test(char) || char === '|' && chars[at - 1] !== '>' || char === '&' && !/[<>]/.test(chars[at - 1] ?? '') && chars[at + 1] !== '>') ends.push(tokens.length)
      continue
    }
    word += char; started = true
  }
  flush()
  if (comment !== null) comments.push([comment, tokens.length])
  /** How many of the words after `index` belong to the command it is in; none for a word in a comment. */
  const remark = (index: number): boolean => comments.some(([from, to]) => index >= from && index < to)
  const own = (index: number): number => remark(index) ? 0
    : (ends.find(end => end > index) ?? tokens.length) - index - 1
  return quote || escaped ? null : { tokens, complex, own, remark }
}
function commandWrite(command: string, depth: number, alias?: GitAliasResolver): { write: GitWrite | null; binary?: string; push?: boolean } {
  if (depth > 8) return { write: refuse('Too many shell wrappers.') }
  const cd = /^\s*cd\s+(?:'[^']*'|"[^"$`]*"|[^\s;&|]+)\s*&&\s*([\s\S]+)$/.exec(command)
  if (cd) return commandWrite(cd[1]!, depth + 1, alias)
  const words = shellWords(command)
  if (!words) return { write: /\b(?:git|gh)\b.*\b(?:push|send-pack|create|edit|merge|comment|review)\b/.test(command) ? refuse('The shell script cannot be translated safely.') : null }
  const { tokens, complex } = words, script = !complex && shellScript(tokens)
  if (typeof script === 'string') return commandWrite(script, depth + 1, alias)
  if (/^(?:.*\/)?(?:ba|z|k|da|fi)?sh$/.test(tokens[0] ?? '') && /\b(?:git|gh)\b.*\b(?:push|send-pack|create|edit|merge|comment|review)\b/.test(command)) return { write: refuse('The shell script cannot be translated safely.') }
  // Prose mentioning git is not an invocation. Environment prefixes and
  // compound invocations are refused, rather than silently passed through.
  if (['echo', 'printf', 'man'].includes(tokens[0] ?? '')) return { write: null }
  for (let i = 0; i < tokens.length; i++) {
    const parsed = parseGitWrite(tokens[i]!, tokens.slice(i + 1), alias, 0, words.own(i))
    // A comment has no command in it to say what belongs to what; its help word counts wherever it stands.
    if (!parsed || words.remark(i) && !parseGitWrite(tokens[i]!, tokens.slice(i + 1), alias)) continue
    if (!complex && i === 0) return { write: parsed, binary: tokens[i], push: parsed.kind === 'push' || parsed.kind === 'unmappable' && !!parsed.push }
    // A compound is refused whole, but it keeps what its command was, so it is worded as that kind.
    // A credential read is refused for its own reason, inside a compound or not.
    if (parsed.kind === 'unmappable' && parsed.credential) return { write: parsed, binary: tokens[i] }
    const compound = refuse('Compound shell commands cannot be translated safely.', parsed.kind === 'push' ? undefined : parsed.tool)
    const marks = parsed.kind === 'forge' || parsed.kind === 'unmappable' && parsed.forge ? { forge: true as const } : {}
    return { write: { ...compound, ...marks } as GitWrite, binary: tokens[i], push: parsed.kind === 'push' || parsed.kind === 'unmappable' && !!parsed.push }
  }
  return { write: null }
}

/** A value as a shell takes it: in quotes, over more than one line where it is, or up to the next space. */
const VALUE = String.raw`(?:\$?'[^']*'|"(?:[^"\\]|\\[\s\S])*"|\\[\s\S]|[^\s'"\\;&|])+`
/** What stands before a secret: a setting or a variable that holds one, or a header. */
const HOLDS = String.raw`[\w.:/@*-]{0,200}(?:extraheader|GIT_CONFIG_PARAMETERS|GIT_CONFIG_VALUE_\d+|token|secret|password|passwd|passphrase|sshpass|api_?key|credentials?)=|--header[=\s]\s*|-H\s*(?=['"]?[\w-]+:)`
/** Durable text must never retain a secret or a pasted body: what an address carries before its host, a header, a setting or a variable that holds one. */
export const redactGitCommand = (command: string): string => command
  .replace(/((?:--body|-b)(?:=|\s+))(?:'[^']*'|"(?:[^"\\]|\\[\s\S])*"|\S+)/g, '$1[body omitted]')
  // The length has a limit: without one, the time for a long run of addresses with no space between them grows with its square.
  .replace(/\b([a-z][a-z0-9+.-]{0,20}:\/\/)(?:[^\s/'"]{1,8000}|[^\s/'":@]{0,200}:[^\s'"]{0,8000})@/gi, '$1[redacted]@')
  // The whole word can stand in the quotes, or only the value.
  .replace(new RegExp(String.raw`(['"])(${HOLDS})(?:(?!\1)[\s\S])*\1`, 'gi'), '$1$2[redacted]$1')
  .replace(new RegExp(String.raw`(^|[\s'";&|(])(${HOLDS})${VALUE}`, 'gi'), '$1$2[redacted]')
  .replace(new RegExp(String.raw`(\s--?[\w-]*(?:token|secret|password|passphrase)\s+|\bsshpass\s+-p\s*)(?!-)${VALUE}`, 'gi'), '$1[redacted]')
  .replace(/\b((?:proxy-)?authorization\s*[:=]\s*|(?:bearer|basic)\s+)(?!\[)[^\s'"]+(?:\s+[^\s'"-][^\s'"]*)?/gi, '$1[redacted]')
  .replace(/\b(?:gh[a-z]_\w{8,}|github_pat_\w+)/g, '[redacted]')
/** The same, as one line that is not long, for a sentence that names the command. */
export const gitCommandLine = (command: string): string => {
  const text = redactGitCommand(command).trim(), first = text.split('\n')[0]!.trimEnd(), cut = [...first].slice(0, 160).join('')
  return cut === text ? text : `${cut.trimEnd()} …`
}
