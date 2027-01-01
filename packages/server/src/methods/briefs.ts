import { createHash, randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import {
  editedPathOf, effectiveItemStatus, findOption, localSessionCloseOrigin, movedFrom, shellCommandLineOf, terminalText, toolCallVerb, isSignInRefusal, turnWasStopped, turnId, wireCodeOf, type AgentRuntime, type AgentSession, type Approval, type BriefMode, type BriefRequest, type BriefResult, type BriefRun, type BriefRunSummary, type ClientRunChanges, type ConfigOption, type FileChange,
  type HostParams, type RuntimeInfo, type Session,
} from '@harnessdesk/protocol'
import { availableModels, openedOtherwise, runningOf } from '../agent-seating.js'
import { projectHolding, type AssistantStart } from '../assistant-door.js'
import { holdsSecret, settingsFile } from '../assistant-screen.js'
import { keepAsSettled, sendAsSettled, settledWith } from '../careful-start.js'
import { setAndReadBack } from '../ceilings/hold.js'
import { agentCalled, called, signInFirst, standsWide, switchesKept, within } from '../client-agents.js'
import { leadContainsSecret } from '../lead/secrets.js'
import { sameCanonicalPath } from '../path-identity.js'
import { checkoutChanges } from '../phone-thread.js'
import { readTaskStart, sinceStart } from '../task-start.js'
import { assertAbsoluteCwd } from '../workspace.js'
import { StartRefused, phoneSessionValues } from '../phone-work.js'
import type { HostContext, MethodsUnder } from './context.js'
import { runtimeMethods } from './runtimes.js'
import { createConversation, nameConversation, removeUnsent } from './sessions.js'
import { sendTurn, stopAsPerson } from './turns.js'
import { sessionCheckout } from './walkthrough.js'

/** How long a task waits for its name. The caller has 30 seconds for the whole start, and an agent can take minutes to answer. */
const NAME_MS = 3_000
/** What a program reads in one answer. A phone draws ten times this; a model has to read every line of it. */
const CHANGES_BYTES = 96 * 1024
/** How many files that were changed before a task began are named, of those it is not known what the task did to them. */
const EARLIER_NAMED = 200
/** How long a task waits for what already lies changed in its folder to be written down. Later than that, the agent may be at work. */
const TASK_START_MS = 5_000
/** How much of one request's words a program is told, and of how many requests at once. */
const REQUEST_CHARS = 500
const REQUESTS_TOLD = 32

function refused(message: string): never {
  throw Object.assign(new Error(message), { wireCode: 'refused' })
}

function controls(info: RuntimeInfo, mode: BriefMode) {
  const control = mode === 'read' ? info.ceilings?.read : info.briefModes?.[mode]
  if (!control) refused(`${info.presentation.name} cannot hold --mode ${mode}. Choose another agent.`)
  return control.settings
}

function lookup(ctx: HostContext, run: string, continuing = false, assistant = false) {
  const found = ctx.briefs.brief(run)
  // The list of runs still has an archived one, so it is not said to be missing.
  if (found && continuing && !ctx.briefs.isOwn(found.runtime, found.sessionId) && ctx.briefs.isOwn(found.runtime, found.sessionId, true)) {
    refused(`This task is archived. ${assistant ? 'Ask the person to unarchive it' : 'Unarchive it'} in HarnessDesk, then try again.`)
  }
  if (!found || !ctx.briefs.isOwn(found.runtime, found.sessionId, !continuing)) {
    throw Object.assign(new Error('There is no such task on this desk.'), { wireCode: 'runMissing' })
  }
  const test = ctx.sessionWorktrees.test(found.runtime, found.sessionId)
  return { ...found, ...(test ? { commit: test.hash } : {}) }
}

/**
 * `assistant` is work an assistant hands out, away from the person: never full
 * access, and as careful as a conversation a phone starts, whatever the person
 * saved for their own. Its check is made right before the conversation opens,
 * once it has, and as the brief is sent: an agent can take a minute to get that
 * far. A conversation opened for a brief that is then not sent is removed.
 */
async function start(ctx: HostContext, params: HostParams<'brief/start'>, assistant?: AssistantStart, chosen?: (agent: AgentRuntime) => void): Promise<BriefRun> {
  assertAbsoluteCwd(params)
  if (params.commit !== undefined && params.mode !== 'read') refused('--commit requires --mode read.')
  if (params.continue && (params.cwd || params.seat || params.commit)) refused('A follow-up keeps its folder, seat and commit.')
  const previous = params.continue ? lookup(ctx, params.continue, true, assistant !== undefined) : undefined
  if (previous && params.mode && previous.mode !== params.mode) refused('A follow-up keeps its permission mode.')
  const mode = previous?.mode ?? params.mode ?? 'write'
  if (assistant && mode === 'full') refused(previous
    ? 'This task has full access, so the person continues it in HarnessDesk.' : 'An assistant cannot start work with full access. The person can, in HarnessDesk.')
  const preferences = ctx.state.state.preferences
  const selected = previous?.runtime ?? params.seat?.runtime ?? preferences['activeRuntime']
  const agent = typeof selected === 'string' ? agentCalled(ctx, selected, assistant !== undefined) : ctx.runtimes.all()[0]
  if (!agent) refused('This desk has no agent yet. The person adds one in HarnessDesk, in Settings.')
  chosen?.(agent)
  await ctx.runtimes.ensureStarted(agent)
  const runtime = agent.info.id
  // Ordinary work needs no control held: the start below leaves every one on a choice that widens nothing, and reads it back.
  const ordinary = assistant !== undefined && mode === 'write'
  const settings = ordinary ? [] : controls(ctx.runtimes.infoOf(agent), mode)
  const run = `brief-${randomUUID()}`
  const holds = (live: AgentSession) => settings.every(({ option, value }) => findOption(live.options(), option)?.currentValue === value)
  let kept: ReadonlySet<string> = new Set()
  function verify(live: AgentSession) {
    if (!holds(live)) refused(`This conversation no longer holds --mode ${mode}. Start a new run.`)
    if (ordinary && previous && standsWide(live.options())) refused('The person gave this conversation more access, so they continue it in HarnessDesk.')
    if (params.seat) {
      const running = runningOf(live.options(), live.settings())
      // Thinking the agent's own settings show on was asked for by them.
      const asked = params.seat.thinking === undefined && kept.has('thinking') ? { ...params.seat, thinking: running.thinking } : params.seat
      const mismatch = openedOtherwise(asked, running)
      if (mismatch) refused(mismatch)
    }
  }
  let settled: readonly ConfigOption[] | undefined
  let receipt: BriefRun
  if (previous) {
    const { sessionId, commit } = previous
    const record = ctx.registry.get(runtime, sessionId)
    if (record && (ctx.queue.busy(record) || record.running.size || record.approvals.size || record.queue.messages.length))
      refused('Wait for this conversation to become idle before continuing.')
    receipt = { run, runtime, sessionId, mode, ...(commit ? { commit } : {}) }
  } else {
    if (!params.cwd) refused('Choose a folder for the brief.')
    // An assistant's folder is in a project already open, and working there opens no other.
    const folder = assistant?.folder
    const cwd = folder?.path ?? (await ctx.workspaces.open(params.cwd)).path
    const seat = params.seat
    if (seat?.model) {
      const models = await agent.listModels().catch(() => [])
      if (models.length && !models.some(model => model.id === seat.model)) {
        refused(`${agent.info.presentation.name} does not offer ${seat.model}.${availableModels(models.map(model => model.id))}`)
      }
    }
    const picks = [...(seat?.effort ? [{ option: 'effort', value: seat.effort }] : []), ...(seat?.thinking !== undefined ? [{ option: 'thinking', value: seat.thinking }] : [])]
    const defaults = await phoneSessionValues(runtime, cwd, preferences,
      async query => runtimeMethods['runtime/sessionDefaults'](ctx, { ...query, fresh: true }), seat?.model ? { model: seat.model } : {}, true,
      options => { kept = switchesKept(options); if (ordinary) settled = settledWith(options, picks) })
    if (settled && standsWide(settled)) refused('This agent would start with more access than an assistant may give it. The person can start it in HarnessDesk.')
    const model = typeof defaults['model'] === 'string' ? defaults['model'] : undefined
    const options = { ...defaults, ...Object.fromEntries([...picks, ...settings].map(setting => [setting.option, setting.value])) }
    const session = await createConversation(ctx, {
      runtime, ...(folder ? { expectedFolder: folder } : {}), ...(params.commit ? { mode: 'test', commit: params.commit } : {}),
      options: { cwd, model, options, ...(mode === 'read' ? { requestedCeiling: 'read', workspaceRoots: [] } : {}) },
    }, assistant?.stillAllowed, undefined, async live => {
      if (seat) await ctx.seats.applyPicks(live, seat, kept)
      if (model && runningOf(live.options(), live.settings()).model !== model)
        refused('The agent could not open the selected model.')
      if (!holds(live)) {
        const problem = await setAndReadBack(live, settings)
        if (problem) refused(`Cannot hold --mode ${mode}. ${problem}`)
      }
      if (settled) await keepAsSettled(live, settled)
      verify(live)
      assistant?.stillAllowed()
      ctx.briefs.beginBrief({ run, runtime, sessionId: live.id, mode })
    })
    receipt = { run, runtime, sessionId: session.id, mode, ...(session.testCommit ? { commit: session.testCommit.hash } : {}) }
    // Before the agent hears of it: what lies changed here now is not the task's.
    const began = await within(() => readTaskStart(session.cwd), null, TASK_START_MS)
    if (began) ctx.briefs.rememberTaskStart(runtime, session.id, began)
  }
  const at = { runtime, sessionId: receipt.sessionId }
  const title = params.title ?? (!previous ? params.brief.trim().split(/\r?\n/, 1)[0] : undefined)
  const name = async () => { if (title) await nameConversation(ctx, { ...at, title }, params.title !== undefined) }
  // A new task is named before its work begins: Codex 0.173 now and then refuses a name that reaches it as the first turn
  // begins, and the task is then left with its opening words (2026-12-25). For an assistant a name that does not stick refuses
  // nothing, and one that does not answer holds nothing up: the agent was asked before the work, so it still gets the name first.
  if (!assistant) await name()
  else if (!previous) await within(name, undefined, NAME_MS)
  const check = async (live: AgentSession) => {
    const record = ctx.sessions.record(at)
    if (record.running.size || record.approvals.size || record.queue.messages.length) refused('Wait for this conversation to become idle.')
    verify(live)
  }
  let sent = false
  const admission = assistant ? Object.assign(check, { assertDispatch: assistant.stillAllowed, dispatchStarted: () => { sent = true } }) : check
  const { turnId } = await sendTurn(ctx, { ...at, input: [{ type: 'text', text: params.brief }] }, settled ? sendAsSettled(settled, admission) : admission)
    .catch(async (error: unknown) => {
      const kept = assistant && !previous && !sent && !await removeUnsent(ctx, at)
      throw kept && error instanceof StartRefused ? new StartRefused(error.why, true) : error
    })
  if (previous) ctx.briefs.beginBrief(receipt, turnId)
  else ctx.briefs.acceptBrief(run, turnId)
  // One that goes on is renamed only once its turn is under way, so a refused one keeps the name it had.
  if (assistant && previous) await within(name, undefined, NAME_MS)
  return receipt
}

/** A name and nothing more: no space, no `=`, no address. Null for anything else. */
const plainName = (name: unknown): string | null =>
  typeof name === 'string' && /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/.test(name) && !holdsSecret(name) ? name : null

/**
 * What puts a second command into a line, or a part of it beyond its first word: an operator, a break, a subshell, a
 * substitution or a redirect. A quoted one counts too: in doubt, the kind alone.
 */
const SECOND_COMMAND = /[;&|<>$`()\r\n]/
/** Programs and shell words that start what they are handed, so their own name says nothing of what runs. */
const STARTERS: ReadonlySet<string> = new Set([
  'sh', 'bash', 'zsh', 'dash', 'ash', 'ksh', 'mksh', 'csh', 'tcsh', 'fish', 'busybox', 'toybox', 'pwsh', 'powershell', 'cmd', 'wsl',
  'sudo', 'doas', 'su', 'runuser', 'pkexec', 'gosu', 'ssh', 'chroot',
  'env', 'xargs', 'nohup', 'time', 'timeout', 'gtimeout', 'nice', 'ionice', 'chrt', 'taskset', 'numactl', 'stdbuf', 'setsid',
  'unshare', 'nsenter', 'flock', 'watch', 'parallel', 'caffeinate', 'arch', 'script', 'expect', 'unbuffer', 'systemd-run',
  'sandbox-exec', 'firejail', 'bwrap', 'proot', 'fakeroot', 'xcrun', 'npx', 'bunx', 'uvx', 'pipx',
  'exec', 'command', 'eval', 'builtin', 'source', 'trap', 'coproc', 'noglob', 'nocorrect', 'repeat',
])

/**
 * The program of a line that runs one command, without its shell, its folder or any argument. Null when the line may
 * run more than that program, or its first word is no plain name.
 */
function programOf(command: string): string | null {
  // Looked for in the line as sent: taking the shell off joins a script's lines.
  const sent = command.trim()
  if (SECOND_COMMAND.test(sent)) return null
  const line = shellCommandLineOf(sent).trim()
  const [first] = line.split(/\s+/)
  // A folder is taken off, and nothing that would make the word a setting, a quote or an address is.
  const name = plainName(/^(?:[A-Za-z]:\\(?:[^\s=:'"$`\\]+\\)*|[^\s=:'"$`\\]*\/)?([^\\/]+)$/.exec(first ?? '')?.[1])
  if (!name || STARTERS.has(name.toLowerCase().replace(/\.(?:exe|cmd|bat|com)$/, ''))) return null
  // `find` deletes, and starts other programs, from an argument.
  return name === 'find' && /\s['"]?-(?:delete|exec|execdir|ok|okdir)\b/.test(line) ? null : name
}

const toolNames = (...names: readonly unknown[]): string | null => names.map(plainName).filter(Boolean).join(' · ') || null

/** Line breaks and what a reader does not see: a secret split by one is still a secret. */
const UNSEEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u
/** A run of those and of spaces, which go together: a break often has a space beside it. */
const GAP = /[\s\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]+/gu
/** Past this many of them a text cannot be looked through, and is not told. */
const BREAKS_CHECKED = 100

/**
 * Whether taking breaks out shows a secret. Every run of the pieces between them is read joined, not only the whole:
 * a token is known by its edges, which the words on the lines around it would otherwise be glued to.
 */
function splitSecret(text: string): boolean {
  const pieces = text.replace(GAP, gap => UNSEEN.test(gap) ? '\n' : gap).split('\n')
  if (pieces.length > BREAKS_CHECKED || holdsSecret(pieces.join(''))) return true
  // Only what is told can leak, so a run begins within it; no secret is longer than a few of it.
  for (let from = 0, at = 0; from < pieces.length && at < REQUEST_CHARS; at += pieces[from++]!.length) {
    let run = pieces[from]!
    for (let to = from + 1; to < pieces.length && run.length < REQUEST_CHARS * 4; to++) {
      if (holdsSecret(run += pieces[to]!)) return true
    }
  }
  return false
}

/** Whether words an agent wrote hold a secret: as they came, cleaned, or with what could split one taken out. */
function secretIn(words: string): boolean {
  // Every kind of break is one to look across, the ones cleaning would drop among them.
  const broken = terminalText(words.replace(/[\t\v\f\r\u0085]/g, '\n'), true)
  return holdsSecret(words) || holdsSecret(terminalText(words, true)) || splitSecret(broken)
}

/**
 * The paths of the files, and how many are not shown: one that may hold a secret, or one there is no room for, is
 * counted, so that the request never looks smaller than it is. Only whole paths: part of one is another path.
 */
function filePaths(changes: readonly FileChange[]): string | null {
  const paths = [...new Set(changes.map(change => change.path))]
  const shown: string[] = []
  // Some of the room is for the count.
  let room = REQUEST_CHARS - 40
  for (const path of paths) {
    const told = terminalText(path).trim()
    if (!told || told.length > room || secretIn(path)) continue
    shown.push(told)
    room -= told.length + 1
  }
  const left = paths.length - shown.length
  return [...shown, ...(left ? [`(${left} ${left === 1 ? 'path' : 'paths'} not shown)`] : [])].join('\n') || null
}

/**
 * A question the agent put with its own question tool. A tool server's form reaches the desk as a question too, and
 * names no tool call; Codex can ask whether a server's tool may run with its question tool, under an id of its own.
 */
const agentsOwn = (request: Extract<Approval, { type: 'userInput' }>): boolean =>
  (request.tool === 'request_user_input' || request.tool === 'AskUserQuestion' || request.tool === 'question' && request.itemId !== undefined)
  && !request.questions.some(question => question.id.startsWith('mcp_tool_call_approval'))

/**
 * What of one request the desk can vouch for. A text check cannot find a bare password, so no free text goes but a
 * question of the agent's own, told as its last message is. Null when the kind is all that is told.
 */
function requestWords(request: Approval): string | null {
  switch (request.type) {
    // Nothing of what is typed into a running command: that is where passwords are.
    case 'command': return request.kind === 'stdin' ? null : programOf(request.command)
    case 'fileChange': return filePaths(request.changes)
    case 'permission': {
      if (request.flowBoardTool) return toolNames(request.flowBoardTool.server, request.flowBoardTool.tool)
      // Facts are the adapter's own only on a tool confirmation; elsewhere their labels can be an input's keys.
      if (request.asks === 'tool') return toolNames(...['Server', 'Tool'].map(label => request.facts?.find(fact => fact.label === label)?.value))
      if (request.asks === 'command') return request.command === undefined ? null : programOf(request.command)
      return filePaths(request.changes ?? [])
    }
    case 'elicitation': return plainName(request.server)
    case 'userInput': {
      if (!agentsOwn(request)) return null
      const words = request.questions.map(({ question, options }) =>
        options.length ? `${question} (${options.map(option => option.label).join(' / ')})` : question).join('\n')
      return secretIn(words) ? null : terminalText(words, true).trim()
    }
  }
}

/** The desk's own id of this one asking: an agent may use a request's id again. */
const requestId = (request: Approval): string =>
  createHash('sha256').update(JSON.stringify([request.id, request.requestedAt])).digest('hex').slice(0, 16)

function toldRequest(request: Approval): BriefRequest {
  const id = requestId(request), words = requestWords(request)
  if (!words) return { id, kind: request.type }
  const letters = [...words]
  return { id, kind: request.type, text: letters.length > REQUEST_CHARS ? `${letters.slice(0, REQUEST_CHARS - 1).join('')}…` : words }
}

async function read(ctx: HostContext, params: HostParams<'brief/read'>): Promise<BriefResult> {
  const { turn: id, ...receipt } = lookup(ctx, params.run)
  const { runtime, sessionId } = receipt
  const current = () => ctx.registry.get(runtime, sessionId)
  const retained = current()?.session.turns.some(turn => turn.id === id) ? undefined : await ctx.transcripts.recover(runtime, sessionId)
  // What this caller has been told of already: it ends no wait of theirs again.
  const seen = new Set(params.seen)
  const snapshot = (expired = false, closed = false): BriefResult => {
    const record = current()
    const session: Session | null | undefined = record?.session.turns.some(turn => turn.id === id) ? record.session : retained
    const turn = session?.turns.find(one => one.id === id)
    const open = [...(record?.approvals.values() ?? [])].filter(request =>
      request.turnId ? request.turnId === id : turn && record?.running.has(turn.id))
    // Every open one is looked at; only then is the list cut, and one not yet told of is never what is cut.
    const untold = open.filter(request => !seen.has(requestId(request)))
    const kept = new Set([...new Set([...untold, ...open])].slice(0, REQUESTS_TOLD))
    const outcome = turn && turnWasStopped(turn) ? 'stopped' : turn?.status === 'failed' ? 'failed'
      : turn?.status === 'completed' ? 'finished'
      : closed ? 'stopped'
      : untold.some(request => request.type === 'userInput' || request.type === 'elicitation') ? 'asked'
      : untold.length ? 'blocked' : !record?.live ? 'stopped' : expired ? 'timedOut' : null
    // A turn that has ended asks for nothing more, whatever is still on the person's screen.
    const stands = outcome !== 'finished' && outcome !== 'failed' && outcome !== 'stopped'
    const requests = stands ? open.filter(request => kept.has(request)).map(toldRequest) : []
    const message = turn?.items.findLast(item => item.type === 'assistantMessage')
    const paths = turn?.items.flatMap(item => {
      // A write that reported failure still left its files (#2525); a pending or declined one did not.
      const status = effectiveItemStatus(item)
      if (status !== 'completed' && status !== 'failed') return []
      if (item.type === 'fileChange') return item.changes.map(change => change.path)
      const path = item.type === 'toolCall' && toolCallVerb(item) === 'fileChange' ? editedPathOf(item) : null
      return path ? [path] : []
    }) ?? []
    const agent = turn?.error?.code === 'auth' ? ctx.runtimes.get(runtime) : null
    return {
      findings: [], ...receipt, outcome, ...(requests.length ? { requests } : {}), lastMessage: message ? terminalText(message.text, true) : null,
      filesChanged: [...new Set(paths)],
      servers: ctx.servers.merge(receipt, []).flatMap(task => task.state === 'running' && task.server ? [task.server] : []),
      ...(session?.usage ? { usage: session.usage } : {}),
      ...(turn?.error ? { error: terminalText(agent
        ? `${signInFirst(ctx, agent, 'start the task again')} It said: ${turn.error.message}` : turn.error.message, true) } : {}),
    }
  }
  const withFindings = async (result: BriefResult) => ({
    ...result, findings: await ctx.pictures.findings(receipt, id),
  })
  const first = snapshot(params.wait && params.timeoutMs === 0)
  if (!params.wait || first.outcome) return withFindings(first)
  return new Promise((resolve, reject) => {
    const finish = (expired = false, closed = false) => {
      try {
        const result = snapshot(expired, closed)
        if (!result.outcome) return
        resolve(withFindings(result))
      } catch (error) { reject(error) }
      cleanup()
    }
    const cancel = () => { cleanup(); reject(new Error('The client disconnected.')) }
    const detach = ctx.observe(message => {
      if (message.method !== 'event' || message.params.runtime !== runtime) return
      const event = message.params.event
      if (event.type === 'approval/requested') { if (event.approval.sessionId === sessionId) finish() }
      else if (event.type === 'turn/completed') { if (event.sessionId === sessionId) finish() }
      else if ((event.type === 'session/closed' || event.type === 'session/detached') && event.sessionId === sessionId) {
        // Said before the record lets go of the handle, so it is taken at its word. A close from a handle another
        // has since taken the place of says nothing about this turn.
        const from = localSessionCloseOrigin(event), live = current()?.live
        if (!from || !live || from === live) finish(false, true)
      }
    })
    const timer = params.timeoutMs === undefined ? undefined : setTimeout(() => finish(true), params.timeoutMs)
    const cleanup = () => { detach(); clearTimeout(timer); ctx.clientSignal?.removeEventListener('abort', cancel) }
    ctx.clientSignal?.addEventListener('abort', cancel, { once: true })
    if (ctx.clientSignal?.aborted) cancel()
  })
}

async function changes(ctx: HostContext, params: HostParams<'brief/changes'>): Promise<ClientRunChanges> {
  const { run, runtime, sessionId } = lookup(ctx, params.run)
  const session = ctx.registry.get(runtime, sessionId)?.session ?? await ctx.transcripts.recover(runtime, sessionId)
  const checkout = session && await sessionCheckout(ctx, { runtime, sessionId }, session)
  if (!session || !checkout) return refused('HarnessDesk has no change to show for this task. Its folder may not be in Git.')
  const projects = ctx.assistant?.projects()
  // Git answers for the whole of a repository, and the person may have opened one folder of it.
  const open = (path: string) => !projects || projectHolding(resolve(checkout.repository, path), projects) !== null
  // Its agent opened the conversation before it did anything; without that time nothing is known to be newer.
  const began = session.createdAt || session.turns[0]?.startedAt || Infinity
  const since = await sinceStart(checkout.repository, checkout.files, ctx.briefs.taskStart(runtime, sessionId), began)
  const files = since.changed.filter(file => open(file.path) && open(movedFrom(file.diff) ?? file.path))
  const secret = projects ? holdsSecret : leadContainsSecret
  const earlier = since.earlier.filter(path => open(path) && !secret(path))
  const shown = projects ? checkoutChanges(files, session.cwd, holdsSecret, CHANGES_BYTES, path => text => holdsSecret(text, settingsFile(path)))
    : checkoutChanges(files, session.cwd, leadContainsSecret, CHANGES_BYTES, () => leadContainsSecret)
  const sign = { context: ' ', add: '+', remove: '-' } as const
  return {
    run,
    files: shown.files.map(({ path, added, removed, hunks }) => ({
      path, added, removed, diff: hunks.map(hunk => [hunk.header, ...hunk.lines.map(line => sign[line.kind] + line.text)].join('\n')).join('\n'),
    })),
    ...(earlier.length > 0 ? { earlier: earlier.slice(0, EARLIER_NAMED) } : {}),
    ...(shown.truncated || files.length < since.changed.length || Math.min(earlier.length, EARLIER_NAMED) < since.earlier.length ? { truncated: true as const } : {}),
  }
}

/** Said in their own code, so an assistant knows it is the person it has to ask. */
const THE_PERSONS: ReadonlySet<string | null> = new Set(['assistantNotAllowed', 'folderNotOpen'])
const started = async (ctx: HostContext, params: HostParams<'brief/start'>, assistant?: AssistantStart): Promise<BriefRun> => {
  let agent: AgentRuntime | undefined
  try { return await start(ctx, params, assistant, one => { agent = one }) }
  catch (error) {
    if (assistant && THE_PERSONS.has(wireCodeOf(error))) throw error
    if (wireCodeOf(error) === 'runMissing') return refused(`There is no such task on this desk to go on with. ${called('runs', assistant !== undefined)} ${assistant ? 'with all set to true' : '--all'} lists every one.`)
    if (agent && isSignInRefusal(error)) return refused(signInFirst(ctx, agent, 'call again', assistant !== undefined))
    return refused(error instanceof Error ? error.message : String(error))
  }
}

/** A task an assistant hands out. The caller has counted it against the day's starts. */
export const startAssistantBrief = (ctx: HostContext, params: HostParams<'brief/start'>, held: AssistantStart): Promise<BriefRun> => started(ctx, params, held)

export const briefMethods = {
  'brief/start': (ctx, params) => started(ctx, params),
  'brief/changes': changes,
  'brief/list': (ctx, params) => ctx.briefs.listBriefs().flatMap((row): BriefRunSummary[] => {
    if (params.project && !sameCanonicalPath(params.project, row.cwd) && !sameCanonicalPath(params.project, row.project)) return []
    const record = ctx.registry.get(row.runtime, row.sessionId)
    const turn = record?.session.turns.find(one => one.id === row.turn)
    const status = turn?.status ?? row.status
    const stopped = turn ? turnWasStopped(turn) : row.stopped
    const state = stopped ? 'stopped' : status === 'completed' ? 'settled' : status === 'failed' ? 'failed'
      : record?.live && record.running.has(turnId(row.turn)) ? 'running' : 'stopped'
    return params.active && state !== 'running' ? [] : [{
      kind: 'brief', id: row.run, team: null, flow: 'brief', state,
      round: null, role: null, reason: null, startedAt: turn?.startedAt ?? row.startedAt,
    }]
  }),
  'brief/stop': async (ctx, params) => {
    const { runtime, sessionId, turn } = lookup(ctx, params.run)
    const stopped = await stopAsPerson(ctx, { runtime, sessionId }, turnId(turn))
    return { ...await read(ctx, { run: params.run }), ...(stopped ? {} : { nothingStopped: true }) }
  },
  'brief/read': read,
} satisfies MethodsUnder<'brief/'>
