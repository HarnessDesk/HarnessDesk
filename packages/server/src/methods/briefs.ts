import { createHash, randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import {
  editedPathOf, effectiveItemStatus, findOption, movedFrom, terminalText, toolCallVerb, isSignInRefusal, turnWasStopped, turnId, wireCodeOf, type AgentRuntime, type AgentSession, type Approval, type BriefMode, type BriefRequest, type BriefResult, type BriefRun, type BriefRunSummary, type ClientRunChanges, type ConfigOption,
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
import { assertAbsoluteCwd } from '../workspace.js'
import { StartRefused, phoneSessionValues } from '../phone-work.js'
import type { HostContext, MethodsUnder } from './context.js'
import { runtimeMethods } from './runtimes.js'
import { createConversation, removeUnsent, sessionMethods } from './sessions.js'
import { sendTurn, stopAsPerson } from './turns.js'
import { sessionCheckout } from './walkthrough.js'

/** How long a task waits for its name. The caller has 30 seconds for the whole start, and an agent can take minutes to answer. */
const NAME_MS = 3_000
/** What a program reads in one answer. A phone draws ten times this; a model has to read every line of it. */
const CHANGES_BYTES = 96 * 1024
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
  }
  const at = { runtime, sessionId: receipt.sessionId }
  const title = params.title ?? (!previous ? params.brief.trim().split(/\r?\n/, 1)[0] : undefined)
  const name = async () => { if (title) await sessionMethods['session/setTitle'](ctx, { ...at, title }) }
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

/** A request's own words, as the agent put them. Null when they are the person's alone. */
function requestWords(request: Approval): string | null {
  switch (request.type) {
    case 'command': return request.kind === 'stdin' ? `${request.input ?? ''}\ntyped into: ${request.command}` : request.command
    case 'fileChange': return request.changes.map(change => change.path).join('\n') || (request.grantRoot ?? request.reason ?? null)
    // A saved sign-in's card names the account it signs in as.
    case 'permission': return request.browser?.kind === 'signIn' ? null
      : [request.command ?? request.summary, ...(request.changes ?? []).map(change => change.path)].join('\n')
    case 'userInput': return request.questions.map(({ question, options }) =>
      options.length ? `${question} (${options.map(option => option.label).join(' / ')})` : question).join('\n')
    case 'elicitation': return request.message
  }
}

/**
 * One request as it is told. The words come from an agent, so they are cleaned, and the whole of them is checked
 * before they are cut. The id is the desk's own, of this one asking: an agent may use a request's id again.
 */
function toldRequest(request: Approval): BriefRequest {
  const id = createHash('sha256').update(JSON.stringify([request.id, request.requestedAt])).digest('hex').slice(0, 16)
  const words = requestWords(request) ?? ''
  const clean = terminalText(words, true).trim()
  if (!clean || holdsSecret(words) || holdsSecret(clean)) return { id, kind: request.type }
  const letters = [...clean]
  return { id, kind: request.type, text: letters.length > REQUEST_CHARS ? `${letters.slice(0, REQUEST_CHARS - 1).join('')}…` : clean }
}

async function read(ctx: HostContext, params: HostParams<'brief/read'>): Promise<BriefResult> {
  const { turn: id, ...receipt } = lookup(ctx, params.run)
  const { runtime, sessionId } = receipt
  const current = () => ctx.registry.get(runtime, sessionId)
  const retained = current()?.session.turns.some(turn => turn.id === id) ? undefined : await ctx.transcripts.recover(runtime, sessionId)
  // What this caller has been told of already: it ends no wait of theirs again.
  const seen = new Set(params.seen)
  const snapshot = (expired = false): BriefResult => {
    const record = current()
    const session: Session | null | undefined = record?.session.turns.some(turn => turn.id === id) ? record.session : retained
    const turn = session?.turns.find(one => one.id === id)
    const open = [...(record?.approvals.values() ?? [])].filter(request =>
      request.turnId ? request.turnId === id : turn && record?.running.has(turn.id)).slice(0, REQUESTS_TOLD)
    const requests = open.map(toldRequest)
    const untold = open.filter((_request, index) => !seen.has(requests[index]!.id))
    const outcome = turn && turnWasStopped(turn) ? 'stopped' : turn?.status === 'failed' ? 'failed'
      : turn?.status === 'completed' ? 'finished'
      : untold.some(request => request.type === 'userInput' || request.type === 'elicitation') ? 'asked'
      : untold.length ? 'blocked' : !record?.live ? 'stopped' : expired ? 'timedOut' : null
    // A turn that has ended asks for nothing more, whatever is still on the person's screen.
    const stands = outcome !== 'finished' && outcome !== 'failed' && outcome !== 'stopped'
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
      findings: [], ...receipt, outcome, ...(stands && requests.length ? { requests } : {}), lastMessage: message ? terminalText(message.text, true) : null,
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
    const finish = (expired = false) => {
      try {
        const result = snapshot(expired)
        if (!result.outcome) return
        resolve(withFindings(result))
      } catch (error) { reject(error) }
      cleanup()
    }
    const cancel = () => { cleanup(); reject(new Error('The client disconnected.')) }
    const detach = ctx.observe(message => {
      if (message.method !== 'event' || message.params.runtime !== runtime) return
      const event = message.params.event
      if (event.type === 'approval/requested' ? event.approval.sessionId === sessionId
        : (event.type === 'turn/completed' || event.type === 'session/closed' || event.type === 'session/detached') && event.sessionId === sessionId) finish()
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
  const files = checkout.files.filter(file => open(file.path) && open(movedFrom(file.diff) ?? file.path))
  const shown = projects ? checkoutChanges(files, session.cwd, holdsSecret, CHANGES_BYTES, path => text => holdsSecret(text, settingsFile(path)))
    : checkoutChanges(files, session.cwd, leadContainsSecret, CHANGES_BYTES)
  const sign = { context: ' ', add: '+', remove: '-' } as const
  return {
    run,
    files: shown.files.map(({ path, added, removed, hunks }) => ({
      path, added, removed, diff: hunks.map(hunk => [hunk.header, ...hunk.lines.map(line => sign[line.kind] + line.text)].join('\n')).join('\n'),
    })),
    ...(shown.truncated || files.length < checkout.files.length ? { truncated: true as const } : {}),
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
    await stopAsPerson(ctx, { runtime, sessionId }, turnId(turn))
    return read(ctx, { run: params.run })
  },
  'brief/read': read,
} satisfies MethodsUnder<'brief/'>
