import type { ConsentAnswer, ConsentPort, ConsentQuestion, ConsentSpend } from '@harnessdesk/cordis-host'
import {
  actionLabel,
  askedByLine,
  consentModeAllowed,
  type ApprovalOption,
  type ConsentAnsweredBy,
  type ConsentMode,
  type ConsentRecordEntry,
  type PluginAction,
  type ScopeQuery,
} from '@harnessdesk/protocol'

import { StandingWriteUncertain } from './store.js'
import type { HeldQuestion } from '../ceilings/gate.js'

/**
 * The host's answer to a plugin step that waits for a person.
 *
 * The mode comes from the project's table — the person's choice for that
 * action there, or the plugin's declared default until they make one — and
 * never from the plugin or the agent: Off refuses, Observe answers with a dry
 * run, Act goes ahead, and Ask puts the step on the person's card in the
 * calling conversation, which the phone shows too. An Ask that nobody answers
 * by the step's deadline is a no. Every answer is recorded.
 *
 * A step a plugin did not declare — a tool that asks before every call, or one
 * that names an action its manifest does not have — is asked about every
 * time, with no lasting yes on offer. So is any step in a conversation whose
 * project the host cannot name: there is no table to read, so neither a
 * lasting yes nor the plugin's default applies.
 *
 * A question lives as long as the call that asked it. When the call is gone —
 * cancelled, timed out, its turn over — the card is withdrawn and recorded so,
 * and an answer after that is acted on by nobody. The same step asked again in
 * the same conversation, with the same details, takes over the card already
 * showing rather than adding a second one.
 */

export type HeldAnswer = 'allowed' | 'standing' | 'refused' | 'unanswered'

// This argument never crosses the plugin port. Only the host can own a Flow operation.
type Requester = { readonly kind: 'conversation' } | {
  readonly kind: 'flow'
  readonly device?: ConsentRecordEntry['device']
  readonly flow: NonNullable<ConsentRecordEntry['flow']>
  ask(standing: boolean): Promise<HeldAnswer>
  recheck(): Promise<void>
  commitAnswer(): Promise<void>
  standingResult(saved: boolean | 'unknown'): void
}

export interface ConsentGateOptions {
  readonly policy: {
    /** The person's mode for one row; undefined where they chose none. A lasting yes the plugin no longer matches reads as Ask. */
    modeFor(project: string, plugin: string, action: PluginAction): Promise<ConsentMode | undefined>
    /** The person's "from now on": Act for this row, tied to the plugin as it is now. */
    standing(project: string, plugin: string, action: PluginAction, recheck?: () => Promise<void>): Promise<void>
  }
  readonly record: { append(entry: ConsentRecordEntry): Promise<void> }
  /** The project a conversation works in — the main checkout of its folder — or null when it has none. */
  readonly projectOf: (scope: ScopeQuery) => Promise<string | null>
  /** The question on the person’s card in the calling conversation. Null waits for the person. */
  readonly ask: (scope: { readonly runtime: string; readonly sessionId: string }, question: HeldQuestion, waitMs: number | null, signal?: AbortSignal) => Promise<HeldAnswer>
  readonly now?: () => number
  /** How a deadline is said on the card and in a refusal. */
  readonly formatTime?: (at: number) => string
  readonly logger?: { warn(message: string, fields?: Record<string, unknown>): void }
}

interface Waiter {
  readonly signal?: AbortSignal
  resolve(said: HeldAnswer | 'superseded'): void
  reject(error: unknown): void
}
interface Showing {
  take(waiter: Waiter): void
}

const WITHDRAWN = (sentence: string): string =>
  `Not done: the question was withdrawn before an answer could be acted on — the call or its conversation ended. ${sentence}.`

export const CONSENT_ALLOW = 'allow'
export const CONSENT_STANDING = 'standing'
export const CONSENT_REFUSE = 'refuse'
/** What a lasting yes does, under its button: the row it sets, and where it is changed back. */
export const FROM_NOW_ON_HINT = 'Goes ahead without asking in this project from now on. Change it in Settings › Lead.'

const defaultFormatTime = (at: number): string =>
  new Date(at).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

export class ConsentGate implements ConsentPort {
  readonly #options: ConsentGateOptions
  readonly #now: () => number
  readonly #formatTime: (at: number) => string
  /** Cards showing now, by the step they ask about: a retry of the same step takes over its card. */
  readonly #showing = new Map<string, Showing>()

  constructor(options: ConsentGateOptions) {
    this.#options = options
    this.#now = options.now ?? Date.now
    this.#formatTime = options.formatTime ?? defaultFormatTime
  }

  async decide(question: ConsentQuestion, requester: Requester = { kind: 'conversation' }): Promise<ConsentAnswer> {
    const project = await this.#options.projectOf(question.scope).catch(() => null)
    const action = question.action
    const policyMode = await this.#mode(question, project)
    // A plugin's call is asked about every time. "Act" was said of the plugin whose step it is, not of the one that calls it;
    // Off and a dry run hold for both.
    const mode = (question.hookAsk || question.accessReasons?.length) && policyMode !== 'off' ? 'ask'
      : question.callingPlugin && policyMode === 'act' ? 'ask' : policyMode
    const entry = (answer: ConsentRecordEntry['answer'], by: ConsentAnsweredBy, extra: Partial<ConsentRecordEntry> = {}): ConsentRecordEntry => ({
      ...(requester.kind === 'flow' ? { flow: requester.flow } : {}),
      ...(requester.kind === 'flow' && by === 'person' && requester.device ? { device: requester.device } : {}),
      at: this.#now(),
      project,
      plugin: question.plugin,
      ...(question.toolPlugin ? { toolPlugin: question.toolPlugin } : {}),
      ...(question.callingPlugin ? { callingPlugin: question.callingPlugin.id } : {}),
      action: action?.id ?? question.named ?? null,
      sentence: question.sentence,
      details: question.details,
      mode,
      answer,
      by,
      ...(question.deadlineAt === undefined ? {} : { deadlineAt: question.deadlineAt }),
      ...(question.scope.runtime ? { runtime: String(question.scope.runtime) } : {}),
      ...(question.scope.sessionId ? { sessionId: String(question.scope.sessionId) } : {}),
      ...extra,
    })

    if (requester.kind === 'flow') {
      if (!project) return this.#no(entry('no', 'host'), 'The Flow project could not be determined.')
      if (question.signal?.aborted) return this.#no(entry('withdrawn', 'host'), 'The Flow was stopped.')
      if (question.deadlineAt !== undefined && this.#now() >= question.deadlineAt) return this.#no(entry('no', 'deadline'), 'The Flow question expired.')
    }
    if (requester.kind === 'conversation' && !this.#current(question)) {
      return this.#no(entry('withdrawn', 'host'), WITHDRAWN(question.sentence))
    }
    switch (mode) {
      case 'off':
        return this.#no(entry('no', 'policy', { reason: `Off in this project’s policy` }),
          `Refused: this project’s policy has “${this.#label(question)}” set to Off, so it was not done.`)
      case 'observe':
      case 'act': {
        const answer = mode === 'observe' ? 'observe' : 'yes'
        const decision = await this.#yes(entry(answer, 'policy'), { answer, mode })
        if (question.recheck && decision.answer !== 'no' && !await this.#stillAdmitted(question)) {
          return this.#no(entry('withdrawn', 'host'), 'The call or its checkout changed before the answer could be used.')
        }
        return decision
      }
      case 'ask':
        return this.#ask(question, project, entry, requester, policyMode)
    }
  }

  /**
   * Where a plugin spent a yes it asked for: one line in the record, beside the answer it came from, written before
   * the step goes ahead. Throws when the line cannot be written, and the spend is refused (`spendConsentToken`).
   */
  async spent(spend: ConsentSpend, flow?: ConsentRecordEntry['flow'], standing?: boolean | 'unknown'): Promise<void> {
    const project = await this.#options.projectOf(spend.scope).catch(() => null)
    if (flow && !project) throw new Error('The Flow project is no longer available.')
    await this.#options.record.append({
      ...(flow ? { flow } : {}),
      ...(standing === 'unknown' ? { reason: 'The standing preference could not be confirmed. Check Settings before another run.' }
        : standing === true ? { fromNowOn: true } : standing === false ? { reason: 'From now on could not be saved; allowed once.' } : {}),
      at: this.#now(),
      project,
      plugin: spend.plugin,
      action: spend.action,
      sentence: spend.sentence,
      details: spend.details,
      mode: spend.mode,
      answer: 'spent',
      by: 'host',
      ...(spend.scope.runtime ? { runtime: String(spend.scope.runtime) } : {}),
      ...(spend.scope.sessionId ? { sessionId: String(spend.scope.sessionId) } : {}),
    }).catch((error: unknown) => {
      this.#options.logger?.warn('a consent spend could not be recorded, so it was refused', { error: error instanceof Error ? error.message : String(error) })
      throw error
    })
  }

  async #ask(
    question: ConsentQuestion,
    project: string | null,
    entry: (answer: ConsentRecordEntry['answer'], by: ConsentAnsweredBy, extra?: Partial<ConsentRecordEntry>) => ConsentRecordEntry,
    requester: Requester,
    policyMode: ConsentMode,
  ): Promise<ConsentAnswer> {
    const now = this.#now()
    const { deadlineAt } = question
    const when = deadlineAt === undefined ? null : this.#formatTime(deadlineAt)
    if (deadlineAt !== undefined && deadlineAt <= now) {
      return this.#no(entry('no', 'deadline', { reason: 'deadline passed before asking' }),
        `Refused: the step’s deadline (${when}) had passed, so it was not asked and not done.`)
    }
    const runtime = question.scope.runtime, sessionId = question.scope.sessionId
    if (requester.kind === 'conversation' && (!runtime || !sessionId)) {
      return this.#no(entry('no', 'host', { reason: 'no conversation to ask in' }),
        'Refused: this step waits for a person, and the call came from no conversation the question could be put in.')
    }
    if (question.signal?.aborted) {
      return this.#no(entry('withdrawn', 'host', { reason: 'the call was gone before it was asked' }), WITHDRAWN(question.sentence))
    }
    const action = question.action
    const standing = action !== null && action.fromNowOn && project !== null && policyMode === 'ask' && !question.callingPlugin
    const standingHint = question.hookAsk || question.accessReasons?.length
      ? 'Sets this action to Act in this project. Other approval requirements still apply.'
      : FROM_NOW_ON_HINT
    const allowed: ConsentAnswer = policyMode === 'observe' ? { answer: 'observe', mode: 'observe' } : { answer: 'yes', mode: 'ask' }
    const recordAllowed = async (extra?: Partial<ConsentRecordEntry>): Promise<ConsentAnswer> => {
      if (question.recheck && !await this.#stillAdmitted(question)) {
        return this.#no(entry('withdrawn', 'host'), 'The call or its checkout changed while the question waited.')
      }
      const decision = await this.#yes(entry('yes', 'person', extra), allowed)
      if (requester.kind !== 'conversation' || decision.answer === 'no') return decision
      if (!this.#current(question)) return this.#no(entry('withdrawn', 'host'), WITHDRAWN(question.sentence))
      const mode = await this.#mode(question, project)
      if (mode === 'off' || (mode === 'observe' && decision.answer !== 'observe') || !await this.#stillAdmitted(question)) {
        return this.#no(entry('withdrawn', 'host'), 'The call or its policy changed before the answer could be used.')
      }
      return decision
    }
    const options: ApprovalOption[] = [
      { id: CONSENT_ALLOW, label: 'Allow once', intent: 'approve' },
      ...(standing ? [{ id: CONSENT_STANDING, label: 'From now on', intent: 'approveAlways' as const, description: standingHint }] : []),
      { id: CONSENT_REFUSE, label: 'Refuse', intent: 'deny' },
    ]
    const undoable = action ? action.undoable : null
    const held: HeldQuestion = {
      summary: question.sentence,
      reason: [
        // A hook's question carries the hook's plugin; the tool is still the one the caller went through.
        ...(question.callingPlugin ? [askedByLine(question.callingPlugin, { id: question.toolPlugin ?? question.plugin, name: question.toolPluginName ?? question.pluginName })] : []),
        `${question.pluginName} waits for your say before this step.`,
        ...(question.accessReasons ?? []),
        ...(policyMode === 'observe' ? ['The project setting allows a dry run only.'] : []),
        ...(action && project === null ? [`${question.scope.noPlace ?? 'The host could not tell which project this conversation works in.'} No project setting applies, so it is asked.`] : []),
        undoable === true ? 'It can be undone.' : undoable === false ? 'It cannot be undone.' : 'The plugin does not say whether it can be undone.',
        when === null ? 'It waits for your answer.' : `No answer by ${when} is a no.`,
      ].join(' '),
      ...(question.details.length ? { facts: question.details } : {}),
      options,
      asks: 'action',
      step: { plugin: question.pluginName, undoable, ...(deadlineAt === undefined ? {} : { deadlineAt }), ...(question.parts ? { parts: question.parts } : {}) },
    }
    let said: HeldAnswer | 'superseded'
    // The call's own clock stands still while its card is open, and only then.
    question.waiting?.(true)
    try {
      said = requester.kind === 'flow' ? await requester.ask(standing) : await this.#held(question, { runtime: String(runtime), sessionId: String(sessionId) }, held, deadlineAt === undefined ? null : deadlineAt - now)
    } catch (error) {
      return this.#no(entry('no', 'host', { reason: 'the question could not be asked' }),
        `Refused: the question could not be put to the person (${error instanceof Error ? error.message : String(error)}).`)
    } finally {
      question.waiting?.(false)
    }
    if (said === 'superseded') {
      return this.#no(entry('withdrawn', 'host', { reason: 'asked again; the newer call took the question' }),
        `Not done: the same step was asked again in this conversation, and the newer call waits for the answer. ${question.sentence}.`)
    }
    // The call that asked is gone: whatever the card said, nobody is waiting to act on it.
    if (!this.#current(question) && said !== 'refused') {
      return this.#no(entry('withdrawn', 'host', { reason: 'the call was gone before an answer it could act on' }), WITHDRAWN(question.sentence))
    }
    if ((said === 'allowed' || said === 'standing') && deadlineAt !== undefined && this.#now() >= deadlineAt) {
      return this.#no(entry('no', 'deadline', { reason: 'no answer by the deadline' }),
        `No answer by ${when}, so it was not done: ${question.sentence}.`)
    }
    if (requester.kind === 'flow' && (said === 'standing' || said === 'allowed')) {
      try {
        await requester.recheck()
      } catch {
        return this.#no(entry('withdrawn', 'host'), 'The Flow or its provider changed before the answer could be used.')
      }
      if (question.signal?.aborted) return this.#no(entry('withdrawn', 'host'), 'The Flow was stopped.')
      if (question.deadlineAt !== undefined && this.#now() >= question.deadlineAt) return this.#no(entry('no', 'deadline'), 'The Flow question expired.')
    }
    switch (said) {
      case 'allowed':
        return recordAllowed()
      case 'standing': {
        if (standing && action && project) {
          if (requester.kind === 'flow') {
            // A failed audit write must never install Act for subsequent runs.
            const decision = await this.#yes(entry('yes', 'person', { reason: 'From now on requested.' }), { answer: 'yes', mode: 'ask' })
            if (decision.answer !== 'yes') return decision
            await requester.commitAnswer()
            // The question is answered. Expiry is only for unanswered asks.
            // A later Stop fences work, without revoking a recorded answer.
            try {
              await requester.recheck()
              await this.#options.policy.standing(project, question.plugin, action, requester.recheck)
              requester.standingResult(true)
            } catch (error) {
              requester.standingResult(error instanceof StandingWriteUncertain ? 'unknown' : false)
              this.#options.logger?.warn('the standing choice could not be confirmed', { error: String(error) })
            }
            return decision
          }
          const decision = await recordAllowed({ reason: 'From now on requested.' })
          if (decision.answer === 'no') return decision
          const recheck = async (): Promise<void> => {
            const currentProject = await this.#options.projectOf(question.scope)
            const mode = await this.#options.policy.modeFor(project, question.plugin, action) ?? action.defaultMode
            if (currentProject !== project || mode === 'off' || mode === 'observe' || !await this.#stillAdmitted(question)) {
              throw new Error('The call or its policy changed.')
            }
          }
          let saved: Partial<ConsentRecordEntry>
          try {
            await recheck()
            await this.#options.policy.standing(project, question.plugin, action, recheck)
            saved = { fromNowOn: true, reason: 'From now on saved.' }
          } catch (error) {
            if (!this.#current(question)) return this.#no(entry('withdrawn', 'host'), WITHDRAWN(question.sentence))
            if (await recheck().then(() => false, () => true)) {
              return this.#no(entry('withdrawn', 'host'), 'The project or its policy changed before the answer could be used.')
            }
            this.#options.logger?.warn('a lasting yes could not be confirmed', { error: String(error) })
            saved = { reason: error instanceof StandingWriteUncertain
              ? 'The standing preference could not be confirmed. Check Settings before another run.'
              : 'From now on could not be saved; allowed once.' }
          }
          // This line describes the policy write. The person's answer is already on record.
          await this.#options.record.append(entry('yes', 'host', saved)).catch((error: unknown) => {
            this.#options.logger?.warn('the standing choice outcome could not be recorded', { error: String(error) })
          })
          if (!await this.#stillAdmitted(question)) return this.#no(entry('withdrawn', 'host'), WITHDRAWN(question.sentence))
          return decision
        }
        // Never offered here, so never taken as more than this once.
        return recordAllowed()
      }
      case 'refused':
        return this.#no(entry('no', 'person'), `Refused by the person: ${question.sentence}. It was not done.`)
      case 'unanswered':
        if (deadlineAt !== undefined && this.#now() >= deadlineAt - 1_000) {
          return this.#no(entry('no', 'deadline', { reason: 'no answer by the deadline' }),
            `No answer by ${when}, so it was not done: ${question.sentence}.`)
        }
        return this.#no(entry('withdrawn', 'host', { reason: 'question withdrawn before an answer' }), WITHDRAWN(question.sentence))
    }
  }

  /**
   * The card for one question, shared with a retry of the same step: the retry takes the card over and the earlier
   * call hears `superseded`, so one answer goes to one call. The card is withdrawn when the call waiting on it is gone.
   * The same step is the same digest — every value in full — never the shortened facts the card shows, so a value
   * that differs only past where the card cuts it is another step, with a card of its own.
   */
  #held(
    question: ConsentQuestion,
    caller: { readonly runtime: string; readonly sessionId: string },
    held: HeldQuestion,
    waitMs: number | null,
  ): Promise<HeldAnswer | 'superseded'> {
    const key = JSON.stringify([caller.runtime, caller.sessionId, question.plugin, question.action?.id ?? question.named ?? null, question.digest])
    return new Promise((resolve, reject) => {
      const waiter: Waiter = { resolve, reject, ...(question.signal ? { signal: question.signal } : {}) }
      const showing = this.#showing.get(key)
      if (showing) {
        showing.take(waiter)
        return
      }
      const card = new AbortController()
      let current: Waiter = waiter
      const follow = (): void => { if (current.signal?.aborted) card.abort() }
      const next: Showing = {
        take: (taker) => {
          const previous = current
          previous.signal?.removeEventListener('abort', follow)
          current = taker
          taker.signal?.addEventListener('abort', follow, { once: true })
          previous.resolve('superseded')
          follow()
        },
      }
      this.#showing.set(key, next)
      current.signal?.addEventListener('abort', follow, { once: true })
      const settle = (): Waiter => {
        if (this.#showing.get(key) === next) this.#showing.delete(key)
        current.signal?.removeEventListener('abort', follow)
        return current
      }
      this.#options.ask(caller, held, waitMs, card.signal).then(
        (said) => settle().resolve(said),
        (error: unknown) => settle().reject(error),
      )
    })
  }

  async #mode(question: ConsentQuestion, project: string | null): Promise<ConsentMode> {
    const { action, plugin } = question
    if (!action) return 'ask'
    if (project === null) return action.defaultMode === 'off' ? 'off' : 'ask'
    const mode = await this.#options.policy.modeFor(project, plugin, action) ?? action.defaultMode
    return consentModeAllowed(action, mode) ? mode : 'ask'
  }

  async #stillAdmitted(question: ConsentQuestion): Promise<boolean> {
    return this.#current(question) && (!question.recheck || await question.recheck()) && this.#current(question)
  }

  #current(question: ConsentQuestion): boolean {
    return !question.signal?.aborted && question.current?.() !== false
  }

  #label(question: ConsentQuestion): string {
    return question.action ? actionLabel(question.action.sentence) : question.sentence
  }

  /** A yes or a dry run stands only once it is recorded. */
  async #yes(record: ConsentRecordEntry, answer: ConsentAnswer): Promise<ConsentAnswer> {
    try {
      await this.#options.record.append(record)
    } catch (error) {
      this.#options.logger?.warn('a consent answer could not be recorded, so it was not given', { error: error instanceof Error ? error.message : String(error) })
      if (record.flow) throw error
      return { answer: 'no', mode: answer.mode, reason: 'Refused: the answer could not be recorded, so it was not acted on.' }
    }
    return answer
  }

  async #no(record: ConsentRecordEntry, reason: string): Promise<ConsentAnswer> {
    await this.#options.record.append({ ...record, reason: record.reason ?? reason }).catch((error: unknown) => {
      this.#options.logger?.warn('a consent refusal could not be recorded', { error: error instanceof Error ? error.message : String(error) })
      if (record.flow) throw error
    })
    return { answer: 'no', mode: record.mode, reason }
  }
}
