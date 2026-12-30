import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import {
  allowsWrite, askedByLine, copyToolArguments, DESK_HOST_TOOL_OWNER, testRunTool,
  narrower,
  reaches,
  type CapabilityContribution,
  type CapabilityGrant,
  type CapabilityRegistry,
  type CeilingLevel,
  type ConsentDetail,
  type ContributionId,
  type ContributionKind,
  type ExtensionEvent,
  type HookInvocation,
  type HookCheck,
  type PluginInstance,
  type ScopeQuery,
  type SeatCeiling,
  type ToolResult,
  type ToolContribution,
  type WorkspaceAdmission,
} from '@harnessdesk/protocol'

import { admitToolWorkspace, askedByPlugin, callingPlugin, DESK_TOOL_INSPECTION, pluginCallNow, TOOL_CHECKOUT_CHANGED, toolCallSignal, toolCallWaiting, toolConsentQuestion, toolIsGated, toolWorkspaceFor, upstreamFrom, withToolCallSignal, withCallingPlugin, withToolWorkspace, withUpstreamConsent, type DeskHookInvocation } from '@harnessdesk/cordis-host'

import type { ConsentGate } from '../consent/gate.js'
import type { GrantResolution } from '../grants/resolve.js'
import { canonicalPath } from '../path-identity.js'
import type { TurnCause } from './cause.js'
import { HOLD_WAIT_MS } from './hold.js'
import { beyondFolders, deskToolInspects, installedPluginRefusal, publishesToForge, TOOL_WORDS, toolCeiling } from './tools.js'

/** What the tool gate needs from the host. */
export interface CeilingGatePort {
  /** `null` means a reported delegated caller lost its authoritative root. */
  rootOf(runtime: string, sessionId: string): Conversation | null
  testing?(runtime: string, sessionId: string): boolean
  ceilingOf(runtime: string, sessionId: string): SeatCeiling | null
  causeOf(runtime: string, sessionId: string, turnId?: string): TurnCause
  nameOf(runtime: string, sessionId: string): string
  say(runtime: string, sessionId: string, text: string): void
  askPerson(runtime: string, sessionId: string, question: HeldQuestion, signal?: AbortSignal): Promise<'allowed' | 'refused' | 'unanswered'>
  /** A denied or preflight-refused tool still belongs in its known project record. */
  refused?(call: GatedCall, reason: string): Promise<void>
  /** Why a conversation may not publish to a forge yet — a blind review round still open — or null. */
  embargoOf?(runtime: string, sessionId: string): string | null
  /** Why nothing at all is admitted from a conversation whose life is over — a consult that has answered — or null. */
  closedOf?(runtime: string, sessionId: string): string | null
  /** The caller's HarnessDesk grant; absent or `none` leaves every check as it was. */
  grantOf?(runtime: string, sessionId: string): GrantResolution
  /** Resolves true once a `pending` helper is placed under the conversation that started it, false at the timeout. */
  whenPlaced?(runtime: string, sessionId: string, timeoutMs: number): Promise<boolean>
  /**
   * The folder the desk runs a conversation's tools in, as the real folder it is: `null` when it names none. Where the desk has a word
   * of it, that word is what a limit on folders judges, and a folder a call names for itself is not (the desk does not run it there).
   * It may take a moment to find, and it may fail: a desk that cannot say is a desk that did not say.
   * Asking is not a look. The host's answer is `#shellWorkspace`, which has effects of its own: it recovers a placement, and it writes
   * the checkout it found on the conversation's record (`shellCheckout`), as it does when a tool runs. So the gate asks only where a
   * limit on folders has to judge the call (the conversation's own, or the one its message carries), and once each time it is judged.
   */
  workspaceOf?(runtime: string, sessionId: string): string | null | Promise<string | null>
}

export interface Conversation {
  readonly runtime: string
  readonly sessionId: string
}

export interface HeldQuestion {
  readonly gateway?: boolean
  readonly summary: string
  readonly reason: string
  readonly facts?: readonly { readonly label: string; readonly value: string }[]
  readonly options?: readonly import('@harnessdesk/protocol').ApprovalOption[]
  /** A plugin's step waiting for the person (`consent/gate.ts`): the card asks "Approve this step?". */
  readonly asks?: 'action'
  readonly step?: import('@harnessdesk/protocol').ApprovalStep
}

export interface GatedCall {
  readonly startedAt?: number
  readonly args?: unknown
  readonly tool: string
  /** Only the registry may identify a built-in that runs or exercises the app. */
  readonly testAction?: boolean
  readonly needs: CeilingLevel
  /** The installed (not shipped) plugin whose tool this is, so a refusal can name it and its power. */
  readonly installed?: PluginInstance
  /** The plugin whose tool this is, shipped or not: named with the one that calls it when a person is asked. */
  readonly provider?: { readonly id: string; readonly name: string }
  readonly scope: ScopeQuery
  /** True for a desk tool that posts to a forge: a blind round's embargo holds it back, for the caller and its root. */
  readonly publishes?: boolean
  /**
   * What the tool does that no folder bounds, in the words a question uses ("use the browser"): set for a desk tool that changes a
   * browser, the computer, a device or what the project's own tests do, wherever its conversation works. A conversation limited to some
   * folders is asked about such a call; the folder it runs in is no answer to what it changes. Absent for a tool a folder does judge.
   */
  readonly beyondFolders?: string
  /**
   * Discovery, not a call: the same ceiling and embargo are applied, but
   * nothing is said into the conversation and no person is asked — a
   * listing a person would have to be asked about is simply not shown, and
   * the call itself asks if it is ever made.
   */
  readonly quiet?: boolean
}

export type Admission = { readonly admitted: true } | { readonly admitted: false; readonly refusal: string }

export const unresolvedDelegationRefusal = 'Delegated tool call refused: its root conversation could not be confirmed.'

/** How long a helper that is not yet placed is waited for: the bound a hold of limits waits on its agent for, one constant for both. */
export const PLACEMENT_WAIT_MS = HOLD_WAIT_MS
// A refusal for a folder says whose folder it is, since it is the folder the tool runs in and not always the one a person listed (in a
// project of several repositories a tool runs at the project root), and how to allow it. A call that runs in no folder says how to have one.
export const writeScopeRefusal = 'Edit refused: this tool runs in a folder this conversation was not given, and it may change files only in the folders it was given. Add the folder in Access to allow it.'
export const readScopeRefusal = 'Read refused: this tool runs in a folder this conversation was not given, and it may read only in the folders it was given. Add the folder in Access to allow it.'
export const noFolderRefusal = 'No project folder is open for this conversation, so this tool cannot run under its access limits. Start a conversation in a project folder, or clear this one\'s limits in Access.'
export const notPlacedRefusal = 'Refused: this helper is not yet placed under its conversation, so the desk cannot tell what it may do. Try again in a moment.'
export const CARRIED_SUFFIX = ' Clear the limits in Access to do this from this copy.'

const WORD: Readonly<Record<CeilingLevel, string>> = { read: 'Read', edit: 'Edit', publish: 'Publish', merge: 'Merge' }

/** A refusal says what the seat may do, never the tool's wire name; an installed plugin's says which plugin and which power. */
export const refusalOf = (tool: string, needs: CeilingLevel, level: CeilingLevel, installed?: PluginInstance): string => {
  if (installed) return installedPluginRefusal(installed, level)
  const doing = TOOL_WORDS[tool]?.doing
  return `${WORD[needs]} refused: this seat may ${level}, not ${needs}${doing ? ` — ${doing} needs a seat that may ${needs}` : ''}.`
}

const askOf = (tool: string, needs: CeilingLevel): string => TOOL_WORDS[tool]?.ask ?? `use a tool that needs a seat that may ${needs}`

export const heldWords = (tool: string, needs: CeilingLevel, sender: { readonly name: string; readonly level: CeilingLevel }, receiver: string) => {
  const ask = askOf(tool, needs)
  return {
    question: {
      summary: `${sender.name} asked ${receiver} to ${ask}.`,
      reason: `${sender.name} may ${sender.level}, and a message cannot carry a ceiling across: what it may not do itself, it may not ask another agent to do for it. Allow it once, or refuse it.`,
    },
    waiting: `Waiting for you: ${sender.name} asked ${receiver} to ${ask}, which is beyond what ${sender.name} may do.`,
    allowed: `You allowed ${receiver} to ${ask} for ${sender.name}.`,
    refused: `You refused: ${receiver} will not ${ask} for ${sender.name}. Nothing was done — say so, and go on without it.`,
    unanswered: `Nobody answered, so nothing was done: ${sender.name} may ${sender.level}, and to ${ask} for it needs the person. End your turn, and say that this waits for the person.`,
  }
}

/** Whether a grant's folders allow a call that runs in `where`; a call that runs nowhere the desk can name is outside them. */
const allowsAt = (grant: CapabilityGrant, where: string | null): boolean => where !== null && allowsWrite(grant, where)

export const heldWriteWords = (tool: string, needs: CeilingLevel, sender: string, receiver: string, where: string) => {
  const ask = askOf(tool, needs)
  return {
    question: {
      summary: `${sender} asked ${receiver} to ${ask} in ${where}.`,
      reason: `${sender} may change files only in its own folders, and a message cannot carry more than its sender has. Allow it once, or refuse it.`,
    },
    waiting: `Waiting for you: ${sender} asked ${receiver} to ${ask} in ${where}, outside the folders ${sender} may change.`,
    allowed: `You allowed ${receiver} to ${ask} in ${where} for ${sender}.`,
    refused: `You refused: ${receiver} will not ${ask} in ${where} for ${sender}. Nothing was done — say so, and go on without it.`,
    unanswered: `Nobody answered, so nothing was done: ${sender} may change files only in its own folders. End your turn, and say that this waits for the person.`,
  }
}

/**
 * What the person is asked, told and answered when a conversation limited to some folders wants a tool that changes things beyond any
 * folder. `ask` is what it wants to do (a phrase such as "use the browser") and `name` is who wants it.
 */
export const beyondFoldersWords = (ask: string, name: string) => ({
  question: {
    summary: `${name} wants to ${ask}.`,
    reason: `${name} may change files only in the folders it was given, and what this does is not held to a folder. Allow it once, or refuse it.`,
  },
  waiting: `Waiting for you: ${name} wants to ${ask}, which is not held to the folders ${name} may change.`,
  allowed: `You allowed ${name} to ${ask}.`,
  refused: `You refused: ${name} will not ${ask}. Nothing was done — say so, and go on without it.`,
  unanswered: `Nobody answered, so nothing was done: ${name} may change files only in the folders it was given, and to ${ask} needs the person. End your turn, and say that this waits for the person.`,
})

interface AccessQuestion {
  readonly caller: Conversation
  readonly words: ReturnType<typeof beyondFoldersWords>
}

export class CeilingGate {
  readonly #admissions = new AsyncLocalStorage<GatedCall>()
  /** The folder each call was judged at, once something had to judge it at one: what a call made from inside it is compared with. */
  readonly #wheres = new WeakMap<GatedCall, Promise<string | null>>()
  constructor(private readonly port: CeilingGatePort) {}
  during<T>(call: GatedCall, run: () => Promise<T>): Promise<T> { return this.#admissions.run(call, run) }
  async recordRefusal(call: GatedCall, reason: string): Promise<void> {
    if (!call.quiet && call.args !== undefined) await this.port.refused?.(call, reason)
  }
  async #refused(call: GatedCall, refusal: string): Promise<Admission> {
    await this.recordRefusal(call, refusal)
    return { admitted: false, refusal }
  }

  closedFor(scope: ScopeQuery): string | null {
    return scope.runtime === undefined || scope.sessionId === undefined ? null :
      this.port.closedOf?.(String(scope.runtime), String(scope.sessionId)) ?? null
  }

  /**
   * The folder a call runs in, as the real folder it is. The desk runs a tool in the folder it resolves for the conversation and not in
   * one the call names, so where the desk has a word of it that word is what is judged, and a folder the call names is read only where
   * it does not (and then as the real folder it spells, so that a way of spelling a folder inside a list that leaves it is not inside).
   * What names no folder (a name that is no full path, a desk that fails to say) is none, and no list of folders holds a call outside them.
   */
  async #whereOf(call: GatedCall): Promise<string | null> {
    const admitted = toolWorkspaceFor(call.scope)
    if (admitted) return admitted.scope.workspaceRoot ?? null
    const { runtime, sessionId } = call.scope
    if (this.port.workspaceOf && runtime !== undefined && sessionId !== undefined) {
      try { return (await this.port.workspaceOf(String(runtime), String(sessionId))) ?? null } catch { return null }
    }
    const named = call.scope.workspaceRoot
    return named !== undefined && isAbsolute(named) ? canonicalPath(named) : null
  }

  async answerAccess(call: GatedCall, { caller, words }: AccessQuestion): Promise<Admission> {
    if (toolCallSignal()?.aborted) return this.#refused(call, words.unanswered)
    this.port.say(caller.runtime, caller.sessionId, words.waiting)
    // A tool that runs for another plugin says so here too, as a step's own card does.
    const asker = callingPlugin()
    const question = asker && call.provider
      ? { ...words.question, reason: `${askedByLine(asker, call.provider)} ${words.question.reason}` } : words.question
    const waiting = toolCallWaiting()
    waiting?.(true)
    let answer: 'allowed' | 'refused' | 'unanswered'
    try {
      answer = await this.port.askPerson(caller.runtime, caller.sessionId, question, toolCallSignal())
    } finally {
      waiting?.(false)
    }
    const closed = this.closedFor(call.scope)
    if (closed) return this.#refused(call, closed)
    if (toolCallSignal()?.aborted) answer = 'unanswered'
    const note = words[answer]
    this.port.say(caller.runtime, caller.sessionId, note)
    return answer === 'allowed' ? { admitted: true } : this.#refused(call, note)
  }

  async admit(call: GatedCall, collect?: (question: AccessQuestion) => void): Promise<Admission> {
    const { runtime, sessionId } = call.scope
    if (runtime === undefined || sessionId === undefined) return { admitted: true }
    const closed = this.port.closedOf?.(String(runtime), String(sessionId)) ?? null
    if (closed !== null) return this.#refused(call, closed)
    let root = this.port.rootOf(String(runtime), String(sessionId))
    if (root === null) return this.#refused(call, unresolvedDelegationRefusal)
    let resolution: GrantResolution = this.port.grantOf?.(String(runtime), String(sessionId)) ?? { kind: 'none' }
    if (resolution.kind === 'pending') {
      // Closed, not open: a helper the desk cannot yet place may be held to a limit it cannot see, so it is waited for, and then
      // judged as placed; one nobody places is refused, never let through on a guess. Where it was placed is its root, read again.
      const placed = await (this.port.whenPlaced?.(String(runtime), String(sessionId), PLACEMENT_WAIT_MS) ?? Promise.resolve(false))
      // A conversation can end while a call waits: what closed in the meantime is not let through by having been placed.
      const closedAfterWait = this.closedFor(call.scope)
      if (closedAfterWait) return this.#refused(call, closedAfterWait)
      if (placed) resolution = this.port.grantOf?.(String(runtime), String(sessionId)) ?? { kind: 'none' }
      if (resolution.kind === 'pending') return this.#refused(call, notPlacedRefusal)
      root = this.port.rootOf(String(runtime), String(sessionId))
      if (root === null) return this.#refused(call, unresolvedDelegationRefusal)
    }
    if (call.needs !== 'read' && !call.testAction && (this.port.testing?.(root.runtime, root.sessionId) ||
        this.port.testing?.(String(runtime), String(sessionId)))) {
      return this.#refused(call, 'This conversation is read-only. It cannot edit files, commit or publish changes.')
    }
    if (call.publishes) {
      // A delegated call is held to its root's embargo too: a blind reviewer cannot publish through a helper.
      const embargo = this.port.embargoOf?.(String(runtime), String(sessionId)) ?? this.port.embargoOf?.(root.runtime, root.sessionId) ?? null
      if (embargo) {
        if (!call.quiet) this.port.say(root.runtime, root.sessionId, embargo)
        return this.#refused(call, embargo)
      }
    }
    const ceiling = this.port.ceilingOf(root.runtime, root.sessionId)
    const grant = resolution.kind === 'grant' ? resolution.grant : null
    // What holds the call to a level: its root's ceiling and the level of the grant it resolves to, the narrower of the two. A helper
    // held to a row narrower than the conversation that started it is held to its own row, whatever its root may do.
    const level = grant === null || grant.level === 'any' ? ceiling?.level ?? null : ceiling ? narrower(ceiling.level, grant.level) : grant.level
    if (level !== null && !reaches(level, call.needs)) {
      // A fork that carries the limits of the conversation it was made from is told how to lift them, as nothing else was.
      const carried = resolution.kind === 'grant' && resolution.source === 'carried'
      const refusal = refusalOf(call.tool, call.needs, level, call.installed) + (carried ? CARRIED_SUFFIX : '')
      if (!call.quiet) this.port.say(root.runtime, root.sessionId, refusal)
      return this.#refused(call, refusal)
    }
    const edits = reaches(call.needs, 'edit')
    // Where the call runs, found once however many questions it is put to, and only when a limit on folders has to judge it: a
    // conversation with no limit is never asked where it works.
    this.#wheres.delete(call)
    const whereOf = (): Promise<string | null> => {
      let found = this.#wheres.get(call)
      if (found === undefined) {
        found = this.#whereOf(call)
        this.#wheres.set(call, found)
      }
      return found
    }
    if (grant && grant.write !== 'any' && (edits || grant.read === 'write')) {
      const where = await whereOf()
      // A call that runs in no folder the desk can name is neither inside the list nor outside it, so it is told that, in words that say
      // where the trouble is, and not that it chose a folder it was not given.
      const refusal = where === null ? noFolderRefusal : allowsWrite(grant, where) ? null : edits ? writeScopeRefusal : readScopeRefusal
      if (refusal !== null) {
        if (!call.quiet) this.port.say(root.runtime, root.sessionId, refusal)
        return this.#refused(call, refusal)
      }
    }
    const askFor = async (words: AccessQuestion['words']): Promise<Admission> => {
      if (call.quiet) return { admitted: false, refusal: words.waiting }
      const question = { caller: root, words }
      if (!collect) return this.answerAccess(call, question)
      collect(question)
      return { admitted: true }
    }
    if (grant && grant.write !== 'any' && edits && call.beyondFolders !== undefined) {
      // The folder is admitted. The person's decision covers effects beyond it.
      const held = await askFor(beyondFoldersWords(call.beyondFolders, this.port.nameOf(root.runtime, root.sessionId)))
      if (!held.admitted) return held
    }
    const own = root.runtime === String(runtime) && root.sessionId === String(sessionId)
    const turnId = own && call.scope.turnId !== undefined ? String(call.scope.turnId) : undefined
    // The tool this call was admitted for, asking the gate again from inside itself for the same turn. For the folder it was admitted
    // for, that question is answered already: the turn's cause is not read again and the person is not asked again. Another folder is
    // another question, and goes on to be judged. A call that was judged at no folder has no folder to differ from.
    const outer = reaches(call.needs, 'publish') ? this.#admissions.getStore() : undefined
    const nested = outer?.tool === call.tool && outer.scope.runtime === runtime && outer.scope.sessionId === sessionId && outer.scope.turnId === call.scope.turnId
    if (nested) {
      const before = this.#wheres.get(outer)
      if (before === undefined || (await before) === (await whereOf())) return { admitted: true }
    }
    const cause = edits ? this.port.causeOf(root.runtime, root.sessionId, turnId) : null
    if (cause?.kind === 'message' && cause.grant && cause.grant.write !== 'any' && !allowsAt(cause.grant, await whereOf())) {
      // A message cannot carry more than its sender has: what the sender could not change itself, the person is asked to allow for it.
      const held = await askFor(heldWriteWords(call.tool, call.needs, cause.from.name,
        this.port.nameOf(root.runtime, root.sessionId), (await whereOf()) ?? 'an unknown folder'))
      if (!held.admitted) return held
    }
    if (!reaches(call.needs, 'publish')) return { admitted: true }
    if (nested) return { admitted: true }
    if (cause?.kind !== 'message' || !cause.ceiling || reaches(cause.ceiling.level, call.needs)) return { admitted: true }
    return askFor(heldWords(call.tool, call.needs, { name: cause.from.name, level: cause.ceiling.level },
      this.port.nameOf(root.runtime, root.sessionId)))
  }
}

const HOOK_ASK_MS = 5 * 60_000
const hookRefusal = (name: string): string => `The person did not allow ${name}.`
/** A call that ended before anything was asked: an agent told that the person refused it gives up, or says so to them. */
const callOver = (name: string): string =>
  `Not done: this call of ${name} was already over (cancelled, timed out or its turn ended) before it could run. Nobody refused it.`
const deskTool = { plugin: DESK_HOST_TOOL_OWNER, pluginName: 'HarnessDesk', actions: [] } as const

// These Browser interactions return a full-size follow-up screenshot when shot is omitted.
const browserInteractions = new Set(['browser_click', 'browser_key', 'browser_pointer', 'browser_type'])
const screenshotWords = new Map([['none', 'No screenshot'], ['full', 'Full size'], ['small', 'Small preview']])
const browserFactLabels = new Map([['shot', 'Screenshot'], ['ref', 'Page element'], ['toRef', 'Destination element']])

const browserReviewFacts = (tool: string, args: unknown, details: readonly ConsentDetail[]): readonly ConsentDetail[] => {
  const interaction = browserInteractions.has(tool)
  const facts = details.map(fact => {
    const label = browserFactLabels.get(fact.key)
    if (!label || details.some(other => other !== fact && other.label === label)) return fact
    const screenshot = fact.key === 'shot' && fact.full === undefined
    const useWords = screenshot && (!interaction || fact.value !== 'none')
    const value = useWords ? screenshotWords.get(fact.value) ?? fact.value : fact.value
    return { ...fact, label, value }
  })
  if (interaction && args && typeof args === 'object' && !Array.isArray(args) && !Object.hasOwn(args, 'shot')) {
    const label = facts.some(fact => fact.label === 'Screenshot') ? 'Screenshot mode' : 'Screenshot'
    facts.push({ key: 'shot', label, value: 'Full size (default)' })
  }
  return facts
}

interface ToolApproval {
  readonly consent: () => Pick<ConsentGate, 'decide'>
  readonly signalFor: (scope: ScopeQuery, delegated?: true) => AbortSignal | undefined
  readonly live: (scope: ScopeQuery) => boolean
  readonly unattended?: (scope: ScopeQuery) => boolean
  readonly workspace?: (scope: ScopeQuery) => Promise<WorkspaceAdmission | undefined>
  readonly refusal?: (id: ContributionId, scope: ScopeQuery) => Promise<string | null> | undefined
}

interface ToolAccess {
  readonly gate: CeilingGate
  readonly call: GatedCall
  readonly questions: readonly AccessQuestion[]
}

type Reviewed<T> = { readonly ok: true; readonly result: T } | { readonly ok: false; readonly reason: string }

const sameRegistration = (expected: CapabilityContribution, entry: CapabilityContribution): boolean =>
  entry.id === expected.id && entry.owner === expected.owner && entry.revision === expected.revision

/** The capability registry with the host's decision in front of tool dispatch. */
export class GatedRegistry implements CapabilityRegistry {
  readonly handlesToolHooks = true as const

  constructor(
    private readonly inner: CapabilityRegistry,
    private readonly gate: () => CeilingGate | null,
    private readonly approval?: ToolApproval,
  ) {}

  list<K extends ContributionKind>(kind: K, query?: ScopeQuery): readonly Extract<CapabilityContribution, { kind: K }>[] {
    return this.inner.list(kind, query)
  }

  plugins(): readonly PluginInstance[] {
    return this.inner.plugins()
  }

  invokeTool(id: ContributionId, args: unknown, scope: ScopeQuery): Promise<ToolResult> {
    return withCallingPlugin(null, () => this.#invokeTool(id, args, scope))
  }

  invokeToolWithSignal(id: ContributionId, args: unknown, scope: ScopeQuery, signal: AbortSignal): Promise<ToolResult> {
    return withToolCallSignal(signal, () => this.invokeTool(id, args, scope))
  }

  invokeDelegatedTool(id: ContributionId, args: unknown, scope: ScopeQuery, child: AbortSignal): Promise<ToolResult> {
    return withCallingPlugin(null, () => withToolCallSignal(child, () => this.#invokeTool(id, args, scope, true)))
  }

  /**
   * A plugin's call to a tool of another (`ctx.plugins.call`), judged as an
   * agent's: the conversation's ceiling and grant, the project's pins, every
   * hook, and the person for a step that waits. Only the host's own broker
   * calls it, as the plugin it has checked (`withCallingPlugin`), which is
   * named on every card. The calling tool's life was tied to its turn when it
   * was admitted and is carried here, so only a Stop is added to it.
   */
  invokePluginTool(id: ContributionId, args: unknown, scope: ScopeQuery): Promise<ToolResult> {
    return this.#invokeTool(id, args, scope, undefined, this.approval?.signalFor(scope, true))
  }

  #invokeTool(id: ContributionId, args: unknown, scope: ScopeQuery, delegated?: true, life = this.approval?.signalFor(scope, delegated)): Promise<ToolResult> {
    return withToolCallSignal(life, async () => {
      try {
        const snapshot = copyToolArguments(args)
        return await this.#inWorkspace(scope, admitted => {
          const tool = this.inner.list('tool', admitted).find(entry => entry.id === id)
          if (!tool) return Promise.resolve({ ok: false as const, error: 'That tool is no longer available.' })
          return this.#dispatch(tool, snapshot, admitted, delegated)
        })
      } catch (error) {
        return { ok: false as const, error: error instanceof Error ? error.message : String(error) }
      }
    })
  }

  async #inWorkspace<T>(scope: ScopeQuery, run: (admitted: ScopeQuery) => Promise<T>): Promise<T> {
    const resolve = this.approval?.workspace
    if (!resolve) return run(scope)
    const checkout = await admitToolWorkspace(scope, resolve)
    return withToolWorkspace(checkout, () => run(checkout.scope))
  }

  /** The bridge identified an attached server and admitted it through the Seat's ceiling. */
  invokeAttachedTool(
    name: string, server: string, args: unknown, scope: ScopeQuery, current: () => boolean, invoke: (args: unknown, scope: ScopeQuery) => Promise<unknown>,
  ): Promise<Reviewed<unknown>> {
    const snapshot = copyToolArguments(args)
    return withCallingPlugin(null, () => this.#inWorkspace(scope, admitted => this.#review(
      { name, title: `${server}/${name}`, inputSchema: {} }, snapshot, admitted, current, () => invoke(snapshot, admitted),
    )))
  }

  async #review<T>(
    tool: Pick<ToolContribution, 'name' | 'title' | 'inputSchema' | 'requiresApproval' | 'action'>,
    args: unknown,
    scope: ScopeQuery,
    targetCurrent: () => boolean,
    run: () => Promise<T>,
    registration?: ToolContribution,
    access?: ToolAccess,
    delegated?: true,
  ): Promise<Reviewed<T>> {
    const refusal = () => ({ ok: false, reason: hookRefusal(tool.name) } as const)
    const checkout = toolWorkspaceFor(scope)
    const changed = { ok: false, reason: TOOL_CHECKOUT_CHANGED } as const
    const active = (owner: string) => this.inner.plugins().find(plugin => plugin.instanceId === owner && plugin.enabled && plugin.state.type === 'active')
    const hostOwned = !registration || registration.owner === DESK_HOST_TOOL_OWNER
    const target = hostOwned ? undefined : active(registration.owner)
    if ((!hostOwned && !target) || !targetCurrent() || toolCallSignal()?.aborted) return refusal()
    const owner = target ? { plugin: target.identity.id, pluginName: target.identity.name, actions: target.actions ?? [] } : deskTool
    const rejected = registration && await this.approval?.refusal?.(registration.id, scope)
    if (rejected) return { ok: false, reason: rejected }
    const invocation: DeskHookInvocation = {
      event: 'preToolUse', toolName: tool.name, arguments: copyToolArguments(args), scope,
      [DESK_TOOL_INSPECTION]: !!registration && deskToolInspects(registration, target, args),
    }
    const verdict = await this.inner.runHooks(invocation)
    if (verdict.decision === 'deny') return { ok: false, reason: verdict.reason }

    const gated = toolIsGated(tool)
    const asking = verdict.decision === 'ask' ? verdict.asks ?? (verdict.hook ? [{ hook: verdict.hook, reason: verdict.reason }] : []) : []
    const askers = asking.flatMap(({ hook, reason }) => {
      const plugin = active(hook.owner)
      return plugin ? [{ hook, reason, plugin }] : []
    })
    if (verdict.decision === 'ask' && (askers.length === 0 || askers.length !== asking.length)) return refusal()
    const watched = [...(registration && !hostOwned ? [registration] : []), ...askers.map(ask => ask.hook)]
    const current = (): boolean => targetCurrent()
      && (!scope.runtime || !scope.sessionId || !this.approval || this.approval.live(scope))
      && watched.every(entry => active(entry.owner) &&
        this.inner.list(entry.kind, scope).some(candidate => sameRegistration(entry, candidate)))
    const withdrawn = new AbortController()
    const unsubscribe = this.inner.subscribe(event => {
      const retired = watched.some(entry =>
        (event.type === 'plugin/removed' && event.instanceId === entry.owner)
        || (event.type === 'plugin/updated' && event.plugin.instanceId === entry.owner &&
          (!event.plugin.enabled || event.plugin.state.type !== 'active'))
        || (event.type === 'contributions/changed' && event.owner === entry.owner &&
          !event.contributions.some(candidate => sameRegistration(entry, candidate))))
      if (retired || !current()) withdrawn.abort()
    })
    try {
      return await withToolCallSignal(withdrawn.signal, async () => {
        const signal = toolCallSignal()!
        if (!current() || signal.aborted) return refusal()
        const questions = access?.questions ?? []
        if (!gated && !askers.length && questions.length < 2) {
          const [only] = questions
          if (access && only) {
            const allowed = await access.gate.answerAccess(access.call, only)
            if (!allowed.admitted) return { ok: false, reason: allowed.refusal }
          }
          if (checkout && !await checkout.recheck()) return changed
          if (!current() || signal.aborted) return refusal()
          return { ok: true, result: await run() }
        }
        const approval = this.approval
        if (!approval) return askers.length ? refusal() : { ok: true, result: await run() }
        const leader = askers[0]?.plugin
        const attribution = leader && !gated
          ? { plugin: leader.identity.id, pluginName: leader.identity.name, actions: [] }
          : owner
        const waiting = toolCallWaiting()
        const question = toolConsentQuestion({
          ...attribution, tool, args, scope, now: Date.now(), signal, ...(waiting ? { waiting } : {}),
        })
        if ('refused' in question) return { ok: false, reason: question.refused }
        const reviewed = leader ? {
          ...question,
          hookAsk: true as const,
          toolPlugin: owner.plugin,
          toolPluginName: owner.pluginName,
          deadlineAt: !approval.unattended?.(scope) && askers.every(({ plugin }) =>
            plugin.identity.id === 'guardrails' && plugin.identity.source?.kind === 'builtin')
            ? undefined : Date.now() + HOOK_ASK_MS,
          details: [
            { key: 'tool-plugin', label: 'Provided by', value: owner.pluginName },
            ...askers.flatMap(({ plugin, reason }, index) => [
              ...(gated || index > 0 ? [{ key: `hook-plugin-${index}`, label: 'Requested by', value: plugin.identity.name }] : []),
              ...(reason?.trim() ? [{ key: `hook-${index}`, label: 'Reason', value: reason }] : []),
            ]),
            ...(target && target.identity.id === 'browser' && target.identity.source.kind === 'builtin'
              ? browserReviewFacts(tool.name, args, question.details) : question.details),
          ],
        } : question
        const digest = JSON.stringify([
          registration?.id, registration?.revision, scope.turnId, scope.workspaceRoot,
          questions.map(({ words }) => words.question), question.digest,
          ...(leader || delegated ? [randomUUID()] : []),
        ])
        const decided = await approval.consent().decide(askedByPlugin({
          ...reviewed, digest, current,
          ...(checkout ? { recheck: checkout.recheck } : {}),
          ...(questions.length ? { accessReasons: questions.map(({ words }) => `${words.question.summary} ${words.question.reason}`) } : {}),
        })).catch(() => null)
        if (checkout?.changed) return changed
        const grant = decided && upstreamFrom(question, decided)
        if (!grant || !current() || signal.aborted) {
          return leader && decided?.mode !== 'off' ? refusal() : { ok: false, reason: decided?.reason ?? hookRefusal(tool.name) }
        }
        if (!current() || signal.aborted) return refusal()
        return { ok: true, result: await withUpstreamConsent(gated ? grant : undefined, run) }
      })
    } finally {
      unsubscribe()
    }
  }

  async #dispatch(tool: ToolContribution, args: unknown, scope: ScopeQuery, delegated?: true): Promise<ToolResult> {
    if (toolCallSignal()?.aborted) return { ok: false, error: callOver(tool.name) }
    const gate = this.gate()
    const plugin = this.inner.plugins().find(one => one.instanceId === tool.owner)
    const run = async (access?: ToolAccess): Promise<ToolResult> => {
      const reviewed = await this.#review(tool, args, scope,
        () => !gate?.closedFor(scope) && this.inner.list('tool', scope).some(entry => sameRegistration(tool, entry)),
        () => this.inner.invokeTool(tool.id, args, scope), tool, access, delegated)
      if (!reviewed.ok) return { ok: false, error: reviewed.reason }
      // Nobody waits for these, so a call one plugin made is over before they ask for anything. They have one of their own.
      const behind = pluginCallNow()
      const invocation: DeskHookInvocation = {
        event: 'postToolUse', toolName: tool.name, arguments: copyToolArguments(args), result: reviewed.result, scope,
        [DESK_TOOL_INSPECTION]: deskToolInspects(tool, plugin, args),
      }
      const after = () => this.inner.runHooks(invocation)
      void (behind ? withCallingPlugin(behind.caller, after, { called: behind.called }) : after()).catch(() => {})
      return reviewed.result
    }
    if (!gate) return run()
    const beyond = beyondFolders(tool, plugin)
    const call: GatedCall = {
      startedAt: Date.now(), tool: tool.name, args, needs: toolCeiling(tool, plugin), scope, publishes: publishesToForge(tool, plugin),
      testAction: plugin?.identity.source.kind === 'builtin' && testRunTool(plugin.identity.id, tool.name),
      ...(beyond !== undefined ? { beyondFolders: beyond } : {}),
      ...(plugin && plugin.identity.source.kind !== 'builtin' ? { installed: plugin } : {}),
      ...(plugin ? { provider: { id: plugin.identity.id, name: plugin.identity.name } } : {}),
    }
    const questions: AccessQuestion[] = []
    const admitted = await gate.admit(call, this.approval ? question => questions.push(question) : undefined)
    if (!admitted.admitted) return { ok: false, error: admitted.refusal }
    return gate.during(call, async () => {
      const closed = gate.closedFor(scope)
      if (closed) return { ok: false, error: closed }
      const result = await run({ gate, call, questions })
      if (!result.ok) await gate.recordRefusal(call, result.error)
      return result
    })
  }

  runHooks(invocation: HookInvocation): Promise<HookCheck> {
    return this.inner.runHooks(invocation)
  }

  resolveContext(query: ScopeQuery): Promise<readonly { label: string; text: string }[]> {
    return this.inner.resolveContext(query)
  }

  subscribe(listener: (event: ExtensionEvent) => void): () => void {
    return this.inner.subscribe(listener)
  }
}
