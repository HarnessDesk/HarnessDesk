import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { accessSync, constants, mkdirSync, writeFileSync, readFileSync, realpathSync } from 'node:fs'
import { open, readFile, realpath, lstat } from 'node:fs/promises'
import { delimiter, join, resolve, relative, isAbsolute, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { promisify } from 'node:util'
import { CREDENTIAL_READS, CREDENTIAL_REFUSAL, UNREAD_GIT_WRITE, gitRepositoryOptions, gitWritePreferences, parseGitWrite, parseGitCommand, gitCommandUsesAbsoluteBinary, gitCommandDirectories, gitCommandLine, gitCommandNamesPush, parseCompletedGitCommand, gitAliasResolver, redactGitCommand, type CredentialRead, type GitAliasResolver, type GitSteerMode, type GitWrite, type ToolResult, type TurnId } from '@harnessdesk/protocol'
import type { HeldQuestion } from '../ceilings/gate.js'
import type { GitGateway, GitRecordEntry } from './index.js'
import { gitSteerContext } from './steer-context.js'
import { gitReader } from './git-reader.js'
import { PushLog, datedWithin, madeWhile, type PushTrace, type PushesSeen, type Ran } from './push-traces.js'
const exec = promisify(execFile)
const FORGE_OPERATIONS: Readonly<Record<string, GitRecordEntry['op']>> = { pr_create: 'pr.create', pr_update: 'pr.update', pr_merge: 'pr.merge', pr_comment: 'pr.comment', pr_review: 'pr.review', issue_comment: 'issue.comment' }
export interface SteerScope { readonly runtime: string; readonly sessionId: string; readonly cwd: string; readonly root: string; readonly turn: string; readonly activeTurn?: TurnId; readonly name: string; readonly owner?: object }
export interface SteerReply { readonly action: 'done' | 'own'; readonly ok?: boolean; readonly output?: string; readonly ticket?: string }
/** What the notes on refused pushes into throwaway repositories fold under. */
const THROWAWAY_FOLD = 'Not pushed in temporary folders'

export interface SteeringPort {
  preferences(): Record<string, unknown>
  projectOf(cwd: string): Promise<string>
  scope(runtime: string, sessionId: string): Promise<SteerScope | null>
  available?(scope: SteerScope): boolean
  /**
   * Whether `caller` is the running program's own, and the model in this
   * conversation is known to have asked for nothing yet. False where the agent
   * cannot say: the refusal is then a row.
   */
  unasked?(scope: SteerScope, caller: string): Promise<boolean>
  /** A refused credential read, for the audit record: the command's own words, never its arguments or output. */
  audit?(runtime: string, sessionId: string, refusal: { readonly command: CredentialRead; readonly reason: string }): void
  ask(scope: SteerScope, question: HeldQuestion, signal?: AbortSignal): Promise<'allowed' | 'standing' | 'refused' | 'unanswered'>
  admit(scope: SteerScope, tool: string, args: unknown): Promise<void>
  invoke(scope: SteerScope, tool: string, args: unknown): Promise<ToolResult>
  say(scope: SteerScope, text: string, banner?: boolean, fold?: string): void
}
const quoted = (value: string) => /^[A-Za-z0-9_./:@%+=,-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`
export const gitCommandText = (binary: string, argv: readonly string[]) => [binary, ...argv].map(quoted).join(' ')
/** The branch a push went to, without its remote's name. */
const branchOf = (trace: PushTrace): string => trace.branch.split('/').slice(1).join('/')
/** Whether a push shown in the repository's log went to this branch of a remote. */
const ownBranch = (trace: PushTrace, branch: string | undefined): boolean => branchOf(trace) === branch
const find = (name: string, path: string): string => {
  for (const part of path.split(delimiter)) {
    const candidate = resolve(part, name)
    try { accessSync(candidate, constants.X_OK); const actual = realpathSync(candidate); if (dirname(actual).endsWith('/git-steer-bin') || readFileSync(actual).subarray(0, 256).toString().includes('HARNESSDESK_GIT_STAND_IN')) continue; return actual } catch { /* next */ }
  }
  return ''
}
/**
 * The write a stand-in asks about, read again here. What the names in it stood
 * for there comes with the call, since a variable of that process, which the
 * host does not have, may say it. A stand-in asks only about what it took for a
 * write, so one that is none read either way, or another one each way, is held.
 */
const steeredWrite = (params: Record<string, unknown>, own: GitAliasResolver | undefined): GitWrite | null => {
  const binary = params['binary'], argv = params['argv'], aliases = params['aliases']
  if (binary !== 'gh' && binary !== 'git' || !Array.isArray(argv) || !argv.every(value => typeof value === 'string')) return null
  const write = parseGitWrite(binary, argv, own)
  if (!aliases || typeof aliases !== 'object') return write
  const there = new Map(Object.entries(aliases).map(([name, found]) => [name, [found].flat().filter((value): value is string => typeof value === 'string')]))
  const asked = parseGitWrite(binary, argv, (verb, globals) => there.get(verb) ?? own?.(verb, globals)) ?? UNREAD_GIT_WRITE
  if (!write || write === UNREAD_GIT_WRITE) return asked
  // Read as two different writes, the question would show one and the command make the other.
  return JSON.stringify(write) === JSON.stringify(asked) || write.kind === 'unmappable' ? write : asked.kind === 'unmappable' ? asked : UNREAD_GIT_WRITE
}
/** The read of a credential a call is about: what the stand-in was asked to run, or what the bridge's hook says it denied. */
const credentialRead = (params: Record<string, unknown>, aliasesIn: (cwd: string) => GitAliasResolver): CredentialRead | undefined => {
  if (params['modeOnly'] === true) return CREDENTIAL_READS.find(read => read === params['credential'])
  const cwd = params['cwd'], write = steeredWrite(params, typeof cwd === 'string' ? aliasesIn(cwd) : undefined)
  return write?.kind === 'unmappable' ? write.credential : undefined
}
/** The single settings resolver, host environment installer and steering path. */
export class GitSteering {
  /** Commands steering answered, and those something was said of after they ended, by their turn. */
  readonly #seen = new Map<string, Set<string>>()
  readonly #told = new Map<string, Set<string>>()
  readonly #tickets = new Map<string, { at: number; expiresAt: number; scope: SteerScope; command: string; op: GitRecordEntry['op']; number?: number; branch?: string; sha?: string; repository: string | null }>()
  /** Pushes already said, or the person's own, each by its entry in the repository's log. */
  readonly #traced = new Set<string>()
  /** Pushes the person is making in the app now, by their repository. */
  readonly #byPerson = new Set<{ readonly common: string; readonly at: number }>()
  readonly #logs = new Map<string, PushLog>()
  readonly #places = new Map<string, Promise<{ readonly common: string; readonly own: string }>>()
  readonly directory: string
  readonly #git: string
  readonly #gh: string
  #installed = false
  readonly #aliases = gitAliasResolver(args => gitReader(this.#git)(args))
  commandCwd(command: string, cwd: string): string { return gitCommandDirectories(command).reduce((base, path) => resolve(base, path), cwd) }
  parseCommand(command: string, cwd: string): GitWrite | null {
    return parseGitCommand(command, 0, (verb, globals) => this.#aliases(verb, ['-C', cwd, ...globals]))
  }
  #expireTickets(): void { for (const [id, ticket] of this.#tickets) if (ticket.expiresAt <= Date.now()) this.#tickets.delete(id) }
  constructor(stateDirectory: string, private readonly gateway: GitGateway, private readonly port: SteeringPort, path = process.env['PATH'] ?? '') {
    this.directory = join(stateDirectory, 'git-steer-bin')
    this.#git = find('git', path); this.#gh = find('gh', path)
  }
  steerFor(root: string): GitSteerMode {
    const raw = this.port.preferences()['gitWrites'] as { projects?: Record<string, unknown> } | undefined
    const override = raw?.projects?.[root]
    return override === 'ask' || override === 'redirect' || override === 'off' ? override : gitWritePreferences(raw).steer
  }
  get recordOutside(): boolean { return gitWritePreferences(this.port.preferences()['gitWrites']).recordOutside }
  async environment(cwd: string, caller: string, path = process.env['PATH'] ?? ''): Promise<Readonly<Record<string, string>> | undefined> {
    const mode = this.steerFor(await this.port.projectOf(cwd))
    if (mode === 'off') return undefined
    if (!this.#installed) {
      mkdirSync(this.directory, { recursive: true, mode: 0o700 })
      const entry = new URL('./stand-in.js', import.meta.url).href
      for (const binary of ['git', 'gh']) {
        // The shell handles host paths containing spaces, and packaged Electron
        // must run as Node. No PATH lookup for the host interpreter.
        const script = join(this.directory, `${binary}.mjs`), actual = binary === 'git' ? this.#git : this.#gh
        writeFileSync(script, `import { runGitStandIn } from ${JSON.stringify(entry)}; await runGitStandIn(${JSON.stringify(binary)}, process.argv.slice(2), ${JSON.stringify(actual)});\n`, { mode: 0o600 })
        const reads = binary === 'git' ? '--version|status|diff|log|show|rev-parse|rev-list|ls-files|ls-tree|cat-file|for-each-ref|symbolic-ref|describe|blame|grep|help|version|check-ref-format|check-ignore' : 'version|help'
        const realVar = binary === 'git' ? 'HD_GIT_REAL_GIT' : 'HD_GIT_REAL_GH'
        // Where the real one is stands in the file as well: a program that starts Git with a small environment
        // of its own, as a project's tests do, still finds it.
        writeFileSync(join(this.directory, binary), `#!/bin/sh\n# HARNESSDESK_GIT_STAND_IN\ncase "$1" in ${reads})\n  real="$${realVar}"\n  [ -n "$real" ] || real=${quoted(actual)}\n  case "$real" in */git-steer-bin/*|"") echo 'HarnessDesk: refusing recursive or unavailable git stand-in.' >&2; exit 1;; esac\n  if LC_ALL=C /usr/bin/head -c 256 \"$real\" | /usr/bin/grep -q HARNESSDESK_GIT_STAND_IN; then echo 'HarnessDesk: refusing recursive git stand-in.' >&2; exit 1; fi\n  unset HD_TOOLS_SOCKET HD_TOOLS_CALLER HD_TOOLS_AGENT HD_GIT_CALLER\n  exec "$real" "$@";;\nesac\n${process.versions.electron ? 'ELECTRON_RUN_AS_NODE=1 ' : ''}exec ${quoted(process.execPath)} ${quoted(script)} "$@"\n`, { mode: 0o700 })
      }
      // Restore PATH after login profiles without replacing the user's files. Not below Git: it puts its own
      // directory first on the PATH of everything it starts, and names it in GIT_EXEC_PATH, so a zsh hook finds
      // the real git as an sh hook does. Looked at before any profile moves PATH, and passed on to what that shell
      // starts, so a login shell or a nested one below a hook keeps it too.
      for (const file of ['.zshenv', '.zprofile', '.zshrc', '.zlogin']) writeFileSync(join(this.directory, file), `if [ -n "$GIT_EXEC_PATH" ] && [ "\${PATH%%:*}" = "$GIT_EXEC_PATH" ]; then export HD_GIT_STARTED_BY_GIT=1; fi\nhd_profile="\${HD_GIT_USER_ZDOTDIR:-$HOME}/${file}"\nZDOTDIR="\${HD_GIT_USER_ZDOTDIR:-$HOME}"\nexport ZDOTDIR\nif [ "$hd_profile" != ${quoted(join(this.directory, file))} ] && [ -f "$hd_profile" ]; then . "$hd_profile"; fi\nif [ "$HISTFILE" = ${quoted(join(this.directory, ".zsh_history"))} ]; then HISTFILE="$ZDOTDIR/.zsh_history"; fi\n: \${HISTFILE:=$ZDOTDIR/.zsh_history}\nexport HISTFILE\nexport ZDOTDIR=${quoted(this.directory)}\n[ -n "$HD_GIT_STARTED_BY_GIT" ] || export PATH=${quoted(this.directory)}:$PATH\n`, { mode: 0o600 })
      this.#installed = true
    }
    return { PATH: `${this.directory}${delimiter}${path}`, HD_GIT_REAL_GIT: this.#git, HD_GIT_REAL_GH: this.#gh, HD_GIT_STEER: mode, HD_GIT_CALLER: caller, HD_GIT_STARTED_BY_GIT: '', ZDOTDIR: this.directory, HD_GIT_USER_ZDOTDIR: process.env['HD_GIT_USER_ZDOTDIR'] ?? process.env['ZDOTDIR'] ?? '' }
  }
  #key(scope: SteerScope): string { return `${scope.runtime}\0${scope.sessionId}\0${scope.turn}` }
  #mark(scope: SteerScope, command: string, kept = this.#seen): void {
    const key = this.#key(scope), commands = kept.get(key) ?? new Set<string>(); commands.add(command); kept.set(key, commands)
    if (kept.size > 2000) kept.delete(kept.keys().next().value!)
  }
  async #gitRead(scope: SteerScope, args: readonly string[]): Promise<string> {
    return (await exec(this.#git, ['-C', scope.cwd, '--no-pager', '-c', 'core.fsmonitor=false', ...args], { timeout: 10_000, maxBuffer: 2 * 1024 * 1024 })).stdout.trim()
  }
  async #translate(scope: SteerScope, write: GitWrite, cwd: string): Promise<{ tool: string; args: Record<string, unknown>; branch?: string; sourceBranch?: string; sha?: string }> {
    if (write.kind === 'unmappable') throw new Error(write.reason)
    if (write.kind === 'push') {
      const current = await this.#gitRead(scope, ['branch', '--show-current'])
      const branch = write.branch ?? current
      const sha = await this.#gitRead(scope, ['rev-parse', '--verify', '--end-of-options', `${write.source ?? 'HEAD'}^{commit}`])
      if (!branch || !current || sha !== await this.#gitRead(scope, ['rev-parse', 'HEAD'])) throw new Error('Only the current checkout HEAD can be sent through git_push.')
      return { tool: 'git_push', args: { branch, set_upstream: write.upstream }, branch, sourceBranch: current, sha }
    }
    const args: Record<string, unknown> = { ...write.args }
    if (write.bodyFile) {
      if (isAbsolute(write.bodyFile)) throw new Error('Body files must be regular files inside the checkout, at most 64 KiB.')
      const path = await realpath(resolve(cwd, write.bodyFile))
      if (!await this.inside(scope.cwd, path)) throw new Error('Body file is outside the conversation checkout.')
      const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
      try {
        const stat = await file.stat()
        const currentPath = await realpath(resolve(cwd, write.bodyFile)), current = await lstat(currentPath)
        if (!await this.inside(scope.cwd, currentPath) || currentPath !== path || current.dev !== stat.dev || current.ino !== stat.ino) throw new Error('Body file changed while it was opened.')
        if (!stat.isFile() || stat.nlink > 1 || stat.size > 65536) throw new Error('Body files must be regular files inside the checkout, at most 64 KiB.')
        const buffer = Buffer.alloc(65537), { bytesRead } = await file.read(buffer, 0, buffer.length, 0)
        if (bytesRead > 65536) throw new Error('Body file exceeds 64 KiB.')
        args['body'] = buffer.subarray(0, bytesRead).toString('utf8')
      } finally { await file.close() }
    }
    if (write.fill) {
      let base = typeof args['base'] === 'string' ? args['base'] : undefined
      if (!base) {
        const repository = await this.gateway.pins.pinned(scope.root)
        if (repository) base = (await this.gateway.repository(repository)).defaultBranchRef?.name
        if (!base) { try { base = await this.#gitRead(scope, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']) } catch { base = 'main' } }
      }
      if (!/^(?![-/])(?!.*(?:\.\.|[~^:?*\[\]\\\s]))[A-Za-z0-9_./-]+$/.test(base)) throw new Error('Invalid pull request base branch.')
      let comparison = base
      if (!base.startsWith('origin/')) { try { await this.#gitRead(scope, ['rev-parse', '--verify', `refs/remotes/origin/${base}`]); comparison = `origin/${base}` } catch { /* A local base still supplies the commit range. */ } }
      // Ordered commits: first subject followed by commit bodies. Fail rather
      // than open an editor or guess when no base can be established.
      const commits = await this.#gitRead(scope, ['log', '--reverse', '--format=%s%x00%b%x00', '--end-of-options', `${comparison}..HEAD`, '--'])
      const parts = commits.split('\0')
      args['title'] ??= parts[0]?.trim(); args['body'] ??= parts.filter((_v, i) => i % 2 === 1).map(v => v.trim()).filter(Boolean).join('\n\n')
    }
    if (write.tool === 'pr_create' && (typeof args['title'] !== 'string' || typeof args['body'] !== 'string')) throw new Error('Give --title and --body, or --fill, so HarnessDesk can open the pull request without an editor.')
    if (write.tool === 'pr_merge' && !args['head']) throw new Error('Use --match-head-commit with the reviewed commit, or pr_merge.')
    if (write.tool === 'pr_review') args['event'] ??= 'comment'
    return { tool: write.tool, args }
  }
  #aliasesIn = (cwd: string): GitAliasResolver => (verb, globals) => this.#aliases(verb, ['-C', cwd, ...globals])
  async handle(runtime: string, sessionId: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<SteerReply> {
    const read = credentialRead(params, this.#aliasesIn)
    if (!read) {
      let scope: SteerScope | null
      // A chat with no place to work: the agent reads which, and what to do about it.
      try { scope = await this.port.scope(runtime, sessionId) } catch (error) {
        return { action: 'done', ok: false, output: `HarnessDesk: ${error instanceof Error ? error.message : String(error)}` }
      }
      return this.#answer(scope, params, signal)
    }
    // The audit line is written before anything that can fail, since whatever fails the command is refused.
    // The one way it still runs is steering switched off for the project, which only a live conversation can say.
    const record = () => this.port.audit?.(runtime, sessionId, { command: read, reason: CREDENTIAL_REFUSAL })
    let scope: SteerScope | null, off: boolean
    try {
      scope = await this.port.scope(runtime, sessionId)
      off = scope !== null && this.steerFor(scope.root) === 'off'
    } catch (error) { record(); throw error }
    if (!off) { record(); return this.#answer(scope, params, signal) }
    try {
      const reply = await this.#answer(scope, params, signal)
      if (reply.action !== 'own') record()
      return reply
    } catch (error) { record(); throw error }
  }
  /** A call from a caller no conversation is known by, such as one left from before a restart. Nothing runs. */
  unclaimed(params: Record<string, unknown>): SteerReply {
    const read = credentialRead(params, this.#aliasesIn)
    if (read) this.port.audit?.('', '', { command: read, reason: CREDENTIAL_REFUSAL })
    return { action: 'done', ok: false, output: 'HarnessDesk: this git write has no conversation caller.' }
  }
  async #answer(scope: SteerScope | null, params: Record<string, unknown>, signal?: AbortSignal): Promise<SteerReply> {
    if (!scope || this.port.available?.(scope) === false) return { action: 'done', ok: false, output: 'HarnessDesk: this caller has no live conversation.' }
    if (params['modeOnly'] === true) return { action: this.steerFor(scope.root) === 'off' ? 'own' : 'done' }
    if (typeof params['ticket'] === 'string') return this.#finishOwn(scope, params['ticket'], params['exitCode'])
    if (params['binary'] !== 'git' && params['binary'] !== 'gh' || !Array.isArray(params['argv']) || !params['argv'].every(value => typeof value === 'string')) return { action: 'done', ok: false, output: 'HarnessDesk: invalid steering request.' }
    if (typeof params['cwd'] === 'string' && !await this.inside(scope.cwd, params['cwd']) && !await this.sameCheckout(scope.cwd, params['cwd'])) return { action: 'done', ok: false, output: 'HarnessDesk: this command is outside the conversation checkout; use the git_push tool.' }
    if (this.port.available?.(scope) === false) return { action: 'done', ok: false, output: 'HarnessDesk: this caller has no live conversation.' }
    const cwd = typeof params['cwd'] === 'string' ? params['cwd'] : scope.cwd
    const command = gitCommandText(params['binary'], params['argv']), write = steeredWrite(params, this.#aliasesIn(cwd))
    if (!write) return { action: 'own' }
    if (!await this.sameCheckout(scope.cwd, cwd)) return { action: 'done', ok: false, output: 'HarnessDesk: this command is in a different repository; use its own conversation.' }
    return this.steer(scope, command, write, true, signal, cwd, typeof params['caller'] === 'string' ? params['caller'] : undefined,
      params['binary'] === 'git' ? gitRepositoryOptions(params['argv']) : [])
  }
  async inside(root: string, cwd: string): Promise<boolean> {
    try { const path = relative(await realpath(root), await realpath(cwd)); return path === '' || !path.startsWith('../') && path !== '..' && !isAbsolute(path) } catch { return false }
  }
  /** `root` can be a folder of its checkout. Git works on all of it from there, so a command from anywhere in it is the same one. */
  async sameCheckout(root: string, cwd: string): Promise<boolean> {
    try {
      const top = async (path: string) => realpath((await exec(this.#git, ['-C', path, 'rev-parse', '--show-toplevel'], { timeout: 5000 })).stdout.trim())
      const here = await top(root)
      return here === await top(cwd) && await this.inside(here, cwd)
    } catch { return false }
  }
  /**
   * Whether a command's own options aim it at a throwaway repository: one in a temporary folder that is neither
   * the conversation's repository nor a copy of its project. What cannot be told is taken for the person's own.
   */
  async #throwaway(scope: SteerScope, cwd: string, options: readonly string[]): Promise<boolean> {
    if (!options.length) return false
    try {
      const commonDir = async (from: string, aim: readonly string[]): Promise<string> => realpath((await exec(this.#git,
        ['-C', from, ...aim, '-c', 'core.fsmonitor=false', 'rev-parse', '--path-format=absolute', '--git-common-dir'], { timeout: 5000 })).stdout.trim())
      const there = await commonDir(cwd, options)
      if (there === await commonDir(scope.cwd, [])) return false
      if (!await this.inside(tmpdir(), there) && !await this.inside('/tmp', there)) return false
      const copied = await this.gateway.proposedRepository(there)
      return copied === null || copied !== (await this.gateway.pins.pinned(scope.root) ?? await this.gateway.proposedRepository(scope.cwd))
    } catch { return false }
  }
  async #refuse(scope: SteerScope, command: string, write: GitWrite | null, reason: string): Promise<void> {
    const repository = await this.gateway.pins.pinned(scope.root)
    if (!repository || !write || write.kind === 'unmappable' && !write.tool) return
    const op = write.kind !== 'push' && write.tool ? FORGE_OPERATIONS[write.tool] ?? 'observed' : 'push'
    await this.gateway.refuse(op, { repository, requester: { kind: 'session', id: `${scope.runtime}/${scope.sessionId}`, conversation: { runtime: scope.runtime, sessionId: scope.sessionId } },
      steeredFrom: command, ...(write.kind === 'push' && write.branch ? { branch: write.branch } : {}), ...(write.kind === 'forge' && typeof write.args['number'] === 'number' ? { number: write.args['number'] } : {}) }, reason)
  }
  async steer(scope: SteerScope, command: string, write = this.parseCommand(command, scope.cwd), allowOwn = true, signal?: AbortSignal, cwd = scope.cwd, caller?: string, aim: readonly string[] = []): Promise<SteerReply> {
    if (this.port.available?.(scope) === false) return { action: 'done', ok: false, output: 'HarnessDesk: this caller has no live conversation.' }
    this.#expireTickets()
    const mode = this.steerFor(scope.root)
    if (!write) return { action: 'own' }
    this.#mark(scope, command)
    command = redactGitCommand(command)
    if (mode === 'off') return { action: 'own' }
    let invoked = false
    let approved: { repository: string; branch: string; sha: string } | undefined
    try {
      signal?.throwIfAborted()
      if (!await this.sameCheckout(scope.cwd, cwd)) throw new Error('The command is in a different repository.')
      // A credential read is refused whatever the seat may do; asking to publish first would word it as a push.
      if (write.kind === 'unmappable' && write.credential) throw new Error(write.reason)
      if (write) await this.port.admit(scope, write.kind === 'push' ? 'git_push' : write.tool ?? 'git_push', write.kind === 'forge' ? write.args : {})
      const translated = write && await this.#translate(scope, write, cwd)
      if (!translated) throw new Error('This command cannot be translated. Use git_push or the pr_* tools.')
      if (mode === 'ask') {
        const pinned = await this.gateway.pins.pinned(scope.root)
        const repository = pinned ?? await this.gateway.proposedRepository(scope.cwd)
        const becomes = translated.branch ? `Push ${translated.branch} to ${repository ?? 'the project repository'} · ${translated.sha?.slice(0, 7)}` : translated.tool
        const push = translated.tool === 'git_push'
        // Whether this push may make the branch: none of the desk's own went there before. It says so, as the desk's own question does.
        const makes = push && !(pinned && (await this.gateway.record({ repository: pinned, branch: translated.branch!, limit: 1000 }).catch(() => [])).some(row => row.op === 'push' && row.outcome === 'ok'))
        const lasts = !push ? undefined : !pinned ? 'project' as const : makes ? 'conversation' as const : undefined
        const answer = await this.port.ask(scope, { gateway: true, summary: `${scope.name} wants to run ${translated.tool === 'git_push' ? 'git push' : 'a forge write'} itself`,
          reason: `${!pinned && push ? 'Approve and pin this repository for the project. ' : ''}${makes ? 'Where this makes the branch, later pushes to it from this conversation go through without asking. ' : ''}Through HarnessDesk the write is recorded and runs without this checkout’s git settings. Its own command is not recorded as HarnessDesk’s.`, facts: [{ label: 'Repository', value: `${repository ?? 'Not pinned'}${!pinned && push ? ' (pinned on approval)' : ''}` }, ...(translated.branch ? [{ label: 'Branch', value: translated.branch }, { label: 'Head', value: translated.sha! }] : []), { label: 'Command', value: command }, { label: 'Becomes', value: becomes }],
          options: [{ id: 'allow', label: push ? 'Push through HarnessDesk' : 'Write through HarnessDesk', intent: 'approve', ...(lasts ? { lasts } : {}) }, ...(allowOwn ? [{ id: 'own', label: push ? 'Let it use its own git' : 'Let it use its own gh', intent: 'alternative' as const }] : []), { id: 'refuse', label: push ? "Don't push" : "Don't write", intent: 'deny' }] }, signal)
        signal?.throwIfAborted()
        if (this.port.available?.(scope) === false) throw new Error('This conversation is still completing its reopen.')
        if (answer === 'standing' && allowOwn) {
          const ticket = randomUUID(), repository = await this.gateway.pins.pinned(scope.root) ?? await this.gateway.proposedRepository(scope.cwd)
          if (this.port.available?.(scope) === false) throw new Error('This conversation is still completing its reopen.')
          if (!repository) throw new Error('The project repository could not be identified for the outside record. Use git_push to approve the repository first.')
          if (this.#tickets.size >= 2000) throw new Error('Too many own-git commands are waiting for a result.')
          this.#expireTickets()
          this.#tickets.set(ticket, { at: Date.now(), expiresAt: Date.now() + 10 * 60_000, scope, command, op: translated.tool === 'git_push' ? 'push' : FORGE_OPERATIONS[translated.tool] ?? 'observed', ...(typeof translated.args['number'] === 'number' ? { number: translated.args['number'] } : {}), repository, ...(translated.branch ? { branch: translated.branch } : {}), ...(translated.sha ? { sha: translated.sha } : {}) })
          this.port.say(scope, `Own git allowed · ${command}`, false, 'Own git allowed')
          return { action: 'own', ticket }
        }
        if (answer === 'allowed' && repository && translated.branch && translated.sha) approved = { repository, branch: translated.branch, sha: translated.sha }
        if (answer !== 'allowed') {
          await this.#refuse(scope, command, write, 'The person declined.')
          if (!push) { this.port.say(scope, `Forge change declined · ${command} · the person declined`, false, 'Forge change declined'); return { action: 'done', ok: false, output: 'HarnessDesk: forge change not made — the person declined.' } }
          this.port.say(scope, `Not pushed · ${command} · the person declined`); return { action: 'done', ok: false, output: 'HarnessDesk: not pushed — the person declined.' }
        }
      }
      signal?.throwIfAborted()
      this.port.say(scope, mode === 'redirect' ? `Sent through HarnessDesk · ${command} · your choice for this project` : `Sent through HarnessDesk · ${command} · you approved`, false, 'Sent through HarnessDesk')
      if (translated.sha && await this.#gitRead(scope, ['rev-parse', 'HEAD']) !== translated.sha) throw new Error('The checkout head changed while the steering question waited; retry the push.')
      if (this.port.available?.(scope) === false) throw new Error('This conversation is still completing its reopen.')
      invoked = true
      const result = await gitSteerContext.run({ command, admitted: true, signal, approved, ...(translated.branch && translated.sourceBranch && translated.sha ? { push: { branch: translated.branch, sourceBranch: translated.sourceBranch, sha: translated.sha } } : {}) }, () => this.port.invoke(scope, translated.tool, translated.args))
      if (!result.ok) throw new Error(result.error)
      const output = result.content.filter(part => part.type === 'text').map(part => part.text).join('\n')
      const repository = await this.gateway.pins.pinned(scope.root)
      return { action: 'done', ok: true, output: `${output}\nHarnessDesk: ${translated.branch ? `pushed ${translated.branch} to ${repository} (${translated.sha?.slice(0, 7)})` : 'forge write completed'}, recorded.` }
    } catch (error) {
      const reason = redactGitCommand(error instanceof Error ? error.message : String(error))
      if (!invoked) await this.#refuse(scope, command, write, reason)
      // Say what the command was: a credential read, a forge change, or a push; one that ran and failed is a failure, not a refusal.
      const forgeKind = write.kind === 'forge' || write.kind === 'unmappable' && (write.tool || write.forge)
      if (invoked && forgeKind) { this.port.say(scope, `Forge change failed · ${command} · ${reason}`, false, 'Forge change failed'); return { action: 'done', ok: false, output: `HarnessDesk: forge change failed — ${reason}` } }
      if (write.kind === 'unmappable' && write.credential) {
        // An agent's program reads one by itself as it starts. Before its model has asked for anything,
        // that is nobody's act in the conversation: the audit record has it and no row does.
        if (!caller || !await this.port.unasked?.(scope, caller).catch(() => false)) this.port.say(scope, `Refused · ${command} · ${reason}`, false, 'Refused')
        return { action: 'done', ok: false, output: `HarnessDesk: refused — ${reason}` }
      }
      if (forgeKind) { this.port.say(scope, `Forge change refused · ${command} · ${reason}`, false, 'Forge change refused'); return { action: 'done', ok: false, output: `HarnessDesk: forge change refused — ${reason}` } }
      // A push refused in the person's own project stays a line of its own, never one of a test run's hundreds.
      this.port.say(scope, `Not pushed · ${command} · ${reason}`, false, await this.#throwaway(scope, cwd, aim) ? THROWAWAY_FOLD : undefined)
      return { action: 'done', ok: false, output: `HarnessDesk: not pushed — ${reason}` }
    }
  }
  async #finishOwn(scope: SteerScope, ticket: string, exitCode: unknown): Promise<SteerReply> {
    this.#expireTickets()
    const pending = this.#tickets.get(ticket)
    if (!Number.isInteger(exitCode) || !pending || pending.scope.runtime !== scope.runtime || pending.scope.sessionId !== scope.sessionId) return { action: 'done', ok: false, output: 'HarnessDesk: invalid own-git receipt.' }
    this.#tickets.delete(ticket)
    if (pending.op === 'push') for (const trace of await this.#traces(scope.cwd, { startedAt: pending.at })) if (ownBranch(trace, pending.branch)) this.#trace(trace)
    // A receipt is only a hint to re-read the pinned remote, never proof of
    // what the caller wrote. Outside recording includes person-allowed git.
    if (this.recordOutside && pending.repository && pending.branch) {
      const sha = await this.gateway.remoteHead(pending.repository, pending.branch, { reason: 'own-git-allowed', steeredFrom: pending.command, approval: { by: 'person', at: Date.now() } })
      void sha
    }
    return { action: 'done', ok: exitCode === 0, output: 'HarnessDesk: own git result recorded as Outside (own-git-allowed).' }
  }
  #trace(trace: PushTrace): void {
    this.#traced.add(trace.key)
    if (this.#traced.size > 5000) this.#traced.delete(this.#traced.keys().next().value!)
  }
  /** Where the checkout's repository keeps what all its worktrees share, and what is this one's alone. */
  #place(cwd: string): Promise<{ readonly common: string; readonly own: string }> {
    const kept = this.#places.get(cwd)
    if (kept) return kept
    const place = exec(this.#git, ['-C', cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir', '--git-dir'], { timeout: 5000 }).then(async ({ stdout }) => {
      const [common, own] = stdout.trim().split('\n')
      return { common: await realpath(common!), own: own! }
    })
    this.#places.set(cwd, place)
    place.catch(() => this.#places.delete(cwd))
    if (this.#places.size > 500) this.#places.delete(this.#places.keys().next().value!)
    return place
  }
  async #pushes(cwd: string): ReturnType<PushLog['read']> {
    const { common } = await this.#place(cwd), log = this.#logs.get(common) ?? new PushLog(common)
    this.#logs.set(common, log)
    if (this.#logs.size > 200) this.#logs.delete(this.#logs.keys().next().value!)
    return log.read()
  }
  async #traces(cwd: string, ran: Ran): Promise<readonly PushTrace[]> {
    try { return (await this.#pushes(cwd)).pushes.filter(push => madeWhile(push, ran)) } catch { return [] }
  }
  /** What the log of pushes shows as a command begins, `at` being when it did. Null where it could not be read. */
  async pushesSeen(cwd: string, at = Date.now()): Promise<PushesSeen | null> {
    try { return { at, keys: (await this.#pushes(cwd)).keys } } catch { return null }
  }
  /** Runs a push the person makes in the app. No command that runs meanwhile is told to have made it. */
  async personPushes<T>(root: string, push: () => Promise<T>): Promise<T> {
    const place = await this.#place(root).catch(() => null)
    if (!place) return push()
    const at = Date.now(), own = { common: place.common, at }
    this.#byPerson.add(own)
    try {
      const before = await this.pushesSeen(root, at)
      try { return await push() } finally { for (const trace of await this.#traces(root, { startedAt: at, before })) this.#trace(trace) }
    } finally { this.#byPerson.delete(own) }
  }
  /** Whether steering already answered this command in this turn, in these words or in others that mean the same. */
  #answered(scope: SteerScope, command: string, cwd: string, parsed: GitWrite | null): boolean {
    const seen = this.#seen.get(this.#key(scope))
    if (!seen) return false
    // Match normalized argv too: the command item may use different quoting.
    return seen.has(command) || !gitCommandUsesAbsoluteBinary(command) && [...seen].some(one => JSON.stringify(this.parseCommand(one, cwd)) === JSON.stringify(parsed))
  }
  /**
   * The pushes made while a command ran that nobody was asked about. An entry says that a push was made, not by
   * whom: worktrees share the log, and the person has a terminal. `its` are those the command itself names, where it
   * ended well; the others are said as what is known, where the commit was this checkout's or the line names a push.
   * `known` are those it names that were said already or are the person's.
   */
  async #unasked(scope: SteerScope, command: string, exitCode: number | null | undefined, cwd: string, ran: Ran): Promise<{ readonly its: readonly PushTrace[]; readonly others: readonly PushTrace[]; readonly known: readonly PushTrace[] }> {
    const traces = await this.#traces(scope.cwd, ran)
    if (!traces.length) return { its: [], others: [], known: [] }
    const { common, own } = await this.#place(scope.cwd), here = await readFile(join(own, 'logs', 'HEAD'), 'utf8').catch(() => '')
    const alias: GitAliasResolver = (verb, globals) => this.#aliases(verb, ['-C', cwd, ...globals])
    const names = gitCommandNamesPush(command, alias), parsed = names ? parseCompletedGitCommand(command, alias) : null
    const ended = names && exitCode === 0 && !this.#answered(scope, command, cwd, parsed)
    const its = (trace: PushTrace): boolean => ended && datedWithin(trace, ran) &&
      (parsed?.kind === 'push' && parsed.branch ? ownBranch(trace, parsed.branch) : here.includes(trace.sha) || command.includes(branchOf(trace)))
    // From here on nothing waits, so of two commands that end together only one says a push.
    const since = (trace: PushTrace, at: number): boolean => trace.at >= Math.floor(at / 1000) * 1000
    const accounted = (trace: PushTrace): boolean => this.#traced.has(trace.key) || [...this.#byPerson].some(one => one.common === common && since(trace, one.at))
    const known = traces.filter(accounted), fresh = traces.filter(trace => !accounted(trace) && (names || here.includes(trace.sha)) &&
      // One the person has just let run is known when it ends.
      ![...this.#tickets.values()].some(ticket => ticket.op === 'push' && ticket.scope.root === scope.root && ownBranch(trace, ticket.branch) && since(trace, ticket.at)))
    for (const trace of fresh) this.#trace(trace)
    return { its: fresh.filter(its), others: fresh.filter(trace => !its(trace)), known: known.filter(its) }
  }
  /** A command has ended. `ran` says when it ran and what the log showed as it began, where the agent or the host knows. */
  async completed(scope: SteerScope, command: string, exitCode: number | null | undefined, cwd = scope.cwd, ran?: Ran): Promise<void> {
    cwd = this.commandCwd(command, cwd)
    const { its, others, known } = ran ? await this.#unasked(scope, command, exitCode, cwd, ran) : { its: [], others: [], known: [] }
    if (its.length || others.length || known.length) this.#mark(scope, command, this.#told)
    if (its.length || others.length) {
      if (this.steerFor(scope.root) !== 'off') {
        if (its.length) this.port.say(scope, `A push went around HarnessDesk · ${gitCommandLine(command)}`, true)
        if (others.length) this.port.say(scope, `A push was made while this command ran · ${[...new Set(others.map(trace => trace.branch))].join(', ')} · ${gitCommandLine(command)}`, true)
      }
      const repository = this.recordOutside ? await this.gateway.pins.pinned(scope.root) : null
      if (repository) for (const branch of new Set([...its, ...others].map(branchOf))) await this.gateway.remoteHead(repository, branch)
      return
    }
    // What it names was said already, by a command that ran at the same time or of this one, or was the person's.
    if (exitCode !== 0 || this.#told.get(this.#key(scope))?.has(command)) return
    const parsed = parseCompletedGitCommand(command, (verb, globals) => this.#aliases(verb, ['-C', cwd, ...globals]))
    if (!parsed || parsed.kind === 'unmappable' && !parsed.push || !await this.sameCheckout(scope.cwd, cwd)) return
    if (this.steerFor(scope.root) !== 'off') {
      if (this.#answered(scope, command, cwd, parsed)) return
      this.#mark(scope, command, this.#told)
      this.port.say(scope, `${parsed.kind === 'forge' ? 'A forge write' : 'A push'} went around HarnessDesk · ${gitCommandLine(command)}`, true)
    }
    if (!this.recordOutside || parsed.kind !== 'push' || !await this.inside(scope.cwd, cwd)) return
    const branch = parsed.branch ?? await this.#gitRead(scope, ['branch', '--show-current'])
    const repository = await this.gateway.pins.pinned(scope.root)
    if (repository && branch) { const sha = await this.gateway.remoteHead(repository, branch); if (sha) await this.gateway.observe(repository, branch, sha, null) }
  }
}
