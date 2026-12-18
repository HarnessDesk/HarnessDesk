import { randomUUID } from 'node:crypto'
import {
  editedPathOf, effectiveItemStatus, findOption, terminalText, toolCallVerb, turnWasStopped, turnId, type AgentSession, type BriefMode, type BriefResult, type BriefRun, type BriefRunSummary,
  type HostParams, type RuntimeInfo, type Session,
} from '@harnessdesk/protocol'
import { availableModels, openedOtherwise, runningOf } from '../agent-seating.js'
import { setAndReadBack } from '../ceilings/hold.js'
import { sameCanonicalPath } from '../path-identity.js'
import { assertAbsoluteCwd } from '../workspace.js'
import { phoneSessionValues } from '../phone-work.js'
import type { HostContext, MethodsUnder } from './context.js'
import { runtimeMethods } from './runtimes.js'
import { createConversation, sessionMethods } from './sessions.js'
import { sendTurn, stopAsPerson } from './turns.js'

function refused(message: string): never {
  throw Object.assign(new Error(message), { wireCode: 'refused' })
}

function controls(info: RuntimeInfo, mode: BriefMode) {
  const control = mode === 'read' ? info.ceilings?.read : info.briefModes?.[mode]
  if (!control) refused(`${info.presentation.name} cannot hold --mode ${mode}. Choose another agent.`)
  return control.settings
}

function lookup(ctx: HostContext, run: string, continuing = false) {
  const found = ctx.briefs.brief(run)
  if (!found || !ctx.briefs.isOwn(found.runtime, found.sessionId, !continuing)) {
    throw Object.assign(new Error('There is no such brief run on this desk.'), { wireCode: 'runMissing' })
  }
  const test = ctx.sessionWorktrees.test(found.runtime, found.sessionId)
  return { ...found, ...(test ? { commit: test.hash } : {}) }
}

async function start(ctx: HostContext, params: HostParams<'brief/start'>): Promise<BriefRun> {
  assertAbsoluteCwd(params)
  if (params.commit !== undefined && params.mode !== 'read') refused('--commit requires --mode read.')
  if (params.continue && (params.cwd || params.seat || params.commit)) refused('A follow-up keeps its folder, seat and commit.')
  const previous = params.continue ? lookup(ctx, params.continue, true) : undefined
  if (previous && params.mode && previous.mode !== params.mode) refused('A follow-up keeps its permission mode.')
  const mode = previous?.mode ?? params.mode ?? 'write'
  const preferences = ctx.state.state.preferences
  const selected = previous?.runtime ?? params.seat?.runtime ?? preferences['activeRuntime']
  const agent = typeof selected === 'string' ? ctx.runtimes.get(selected) : ctx.runtimes.all()[0]
  if (!agent) refused('Choose an available agent on this desk.')
  await ctx.runtimes.ensureStarted(agent)
  const runtime = agent.info.id
  const settings = controls(ctx.runtimes.infoOf(agent), mode)
  const run = `brief-${randomUUID()}`
  const holds = (live: AgentSession) => settings.every(({ option, value }) => findOption(live.options(), option)?.currentValue === value)
  function verify(live: AgentSession) {
    if (!holds(live)) refused(`This conversation no longer holds --mode ${mode}. Start a new run.`)
    if (params.seat) {
      const mismatch = openedOtherwise(params.seat, runningOf(live.options(), live.settings()))
      if (mismatch) refused(mismatch)
    }
  }
  let receipt: BriefRun
  if (previous) {
    const { sessionId, commit } = previous
    const record = ctx.registry.get(runtime, sessionId)
    if (record && (ctx.queue.busy(record) || record.running.size || record.approvals.size || record.queue.messages.length))
      refused('Wait for this conversation to become idle before continuing.')
    receipt = { run, runtime, sessionId, mode, ...(commit ? { commit } : {}) }
  } else {
    if (!params.cwd) refused('Choose a folder for the brief.')
    const { path: cwd } = await ctx.workspaces.open(params.cwd)
    const seat = params.seat
    if (seat?.model) {
      const models = await agent.listModels().catch(() => [])
      if (models.length && !models.some(model => model.id === seat.model)) {
        refused(`${agent.info.presentation.name} does not offer ${seat.model}.${availableModels(models.map(model => model.id))}`)
      }
    }
    const defaults = await phoneSessionValues(runtime, cwd, preferences,
      async query => runtimeMethods['runtime/sessionDefaults'](ctx, query), seat?.model ? { model: seat.model } : {}, true)
    const model = typeof defaults['model'] === 'string' ? defaults['model'] : undefined
    const options = { ...defaults, ...(seat?.effort ? { effort: seat.effort } : {}),
      ...(seat?.thinking !== undefined ? { thinking: seat.thinking } : {}),
      ...Object.fromEntries(settings.map(setting => [setting.option, setting.value])) }
    const session = await createConversation(ctx, {
      runtime, ...(params.commit ? { mode: 'test', commit: params.commit } : {}),
      options: { cwd, model, options, ...(mode === 'read' ? { requestedCeiling: 'read', workspaceRoots: [] } : {}) },
    }, undefined, undefined, async live => {
      if (seat) await ctx.seats.applyPicks(live, seat)
      if (model && runningOf(live.options(), live.settings()).model !== model)
        refused('The agent could not open the selected model.')
      if (!holds(live)) {
        const problem = await setAndReadBack(live, settings)
        if (problem) refused(`Cannot hold --mode ${mode}. ${problem}`)
      }
      verify(live)
      ctx.briefs.beginBrief({ run, runtime, sessionId: live.id, mode })
    })
    receipt = { run, runtime, sessionId: session.id, mode, ...(session.testCommit ? { commit: session.testCommit.hash } : {}) }
  }
  const at = { runtime, sessionId: receipt.sessionId }
  const title = params.title ?? (!previous ? params.brief.trim().split(/\r?\n/, 1)[0] : undefined)
  if (title) await sessionMethods['session/setTitle'](ctx, { ...at, title })
  const check = async (live: AgentSession) => {
    const record = ctx.sessions.record(at)
    if (record.running.size || record.approvals.size || record.queue.messages.length) refused('Wait for this conversation to become idle.')
    verify(live)
  }
  const { turnId } = await sendTurn(ctx, { ...at, input: [{ type: 'text', text: params.brief }] }, check)
  if (previous) ctx.briefs.beginBrief(receipt, turnId)
  else ctx.briefs.acceptBrief(run, turnId)
  return receipt
}

async function read(ctx: HostContext, params: HostParams<'brief/read'>): Promise<BriefResult> {
  const { turn: id, ...receipt } = lookup(ctx, params.run)
  const { runtime, sessionId } = receipt
  const current = () => ctx.registry.get(runtime, sessionId)
  const retained = current()?.session.turns.some(turn => turn.id === id) ? undefined : await ctx.transcripts.recover(runtime, sessionId)
  const snapshot = (expired = false): BriefResult => {
    const record = current()
    const session: Session | null | undefined = record?.session.turns.some(turn => turn.id === id) ? record.session : retained
    const turn = session?.turns.find(one => one.id === id)
    const requests = [...(record?.approvals.values() ?? [])].filter(request =>
      request.turnId ? request.turnId === id : turn && record?.running.has(turn.id))
    const outcome = turn && turnWasStopped(turn) ? 'stopped' : turn?.status === 'failed' ? 'failed'
      : turn?.status === 'completed' ? 'finished'
      : requests.some(request => request.type === 'userInput' || request.type === 'elicitation') ? 'asked'
      : requests.length ? 'blocked' : !record?.live ? 'stopped' : expired ? 'timedOut' : null
    const message = turn?.items.findLast(item => item.type === 'assistantMessage')
    const paths = turn?.items.flatMap(item => {
      // A write that reported failure still left its files (#2525); a pending or declined one did not.
      const status = effectiveItemStatus(item)
      if (status !== 'completed' && status !== 'failed') return []
      if (item.type === 'fileChange') return item.changes.map(change => change.path)
      const path = item.type === 'toolCall' && toolCallVerb(item) === 'fileChange' ? editedPathOf(item) : null
      return path ? [path] : []
    }) ?? []
    return {
      findings: [], ...receipt, outcome, lastMessage: message ? terminalText(message.text, true) : null,
      filesChanged: [...new Set(paths)],
      servers: ctx.servers.merge(receipt, []).flatMap(task => task.state === 'running' && task.server ? [task.server] : []),
      ...(session?.usage ? { usage: session.usage } : {}),
      ...(turn?.error ? { error: terminalText(turn.error.message, true) } : {}),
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

export const briefMethods = {
  'brief/start': async (ctx, params) => {
    try { return await start(ctx, params) }
    catch (error) { return refused(error instanceof Error ? error.message : String(error)) }
  },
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
