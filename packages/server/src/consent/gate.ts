import type { ConsentAnswer, ConsentPort, ConsentQuestion } from '@harnessdesk/cordis-host'
import {
  actionLabel,
  consentModeAllowed,
  type ApprovalOption,
  type ConsentAnsweredBy,
  type ConsentMode,
  type ConsentRecordEntry,
  type ScopeQuery,
} from '@harnessdesk/protocol'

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
 * time, with no lasting yes on offer.
 */

export type HeldAnswer = 'allowed' | 'standing' | 'refused' | 'unanswered'

export interface ConsentGateOptions {
  readonly policy: {
    modeFor(project: string, plugin: string, action: string): Promise<ConsentMode | undefined>
    set(project: string, plugin: string, action: string, mode: ConsentMode | null): Promise<void>
  }
  readonly record: { append(entry: ConsentRecordEntry): Promise<void> }
  /** The project a conversation works in — the main checkout of its folder — or null when it has none. */
  readonly projectOf: (scope: ScopeQuery) => Promise<string | null>
  /** The question on the person's card in the calling conversation, waiting up to `waitMs`. */
  readonly ask: (scope: { readonly runtime: string; readonly sessionId: string }, question: HeldQuestion, waitMs: number, signal?: AbortSignal) => Promise<HeldAnswer>
  readonly now?: () => number
  /** How a deadline is said on the card and in a refusal. */
  readonly formatTime?: (at: number) => string
  readonly logger?: { warn(message: string, fields?: Record<string, unknown>): void }
}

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

  constructor(options: ConsentGateOptions) {
    this.#options = options
    this.#now = options.now ?? Date.now
    this.#formatTime = options.formatTime ?? defaultFormatTime
  }

  async decide(question: ConsentQuestion): Promise<ConsentAnswer> {
    const project = await this.#options.projectOf(question.scope).catch(() => null)
    const action = question.action
    const chosen = action && project ? await this.#options.policy.modeFor(project, question.plugin, action.id) : undefined
    let mode: ConsentMode = action ? chosen ?? action.defaultMode : 'ask'
    // A lasting yes only where the action allows one, whatever the table says.
    if (action && !consentModeAllowed(action, mode)) mode = 'ask'
    const entry = (answer: ConsentRecordEntry['answer'], by: ConsentAnsweredBy, extra: Partial<ConsentRecordEntry> = {}): ConsentRecordEntry => ({
      at: this.#now(),
      project,
      plugin: question.plugin,
      action: action?.id ?? question.named ?? null,
      sentence: question.sentence,
      details: question.details,
      mode,
      answer,
      by,
      deadlineAt: question.deadlineAt,
      ...(question.scope.runtime ? { runtime: String(question.scope.runtime) } : {}),
      ...(question.scope.sessionId ? { sessionId: String(question.scope.sessionId) } : {}),
      ...extra,
    })

    switch (mode) {
      case 'off':
        return this.#no(entry('no', 'policy', { reason: `Off in this project’s policy` }),
          `Refused: this project’s policy has “${this.#label(question)}” set to Off, so it was not done.`)
      case 'observe':
        return this.#yes(entry('observe', 'policy'), { answer: 'observe', mode })
      case 'act':
        return this.#yes(entry('yes', 'policy'), { answer: 'yes', mode })
      case 'ask':
        return this.#ask(question, project, entry)
    }
  }

  async #ask(
    question: ConsentQuestion,
    project: string | null,
    entry: (answer: ConsentRecordEntry['answer'], by: ConsentAnsweredBy, extra?: Partial<ConsentRecordEntry>) => ConsentRecordEntry,
  ): Promise<ConsentAnswer> {
    const now = this.#now()
    const when = this.#formatTime(question.deadlineAt)
    if (question.deadlineAt <= now) {
      return this.#no(entry('no', 'deadline', { reason: 'deadline passed before asking' }),
        `Refused: the step’s deadline (${when}) had passed, so it was not asked and not done.`)
    }
    const runtime = question.scope.runtime, sessionId = question.scope.sessionId
    if (!runtime || !sessionId) {
      return this.#no(entry('no', 'host', { reason: 'no conversation to ask in' }),
        'Refused: this step waits for a person, and the call came from no conversation the question could be put in.')
    }
    const action = question.action
    const standing = action !== null && action.fromNowOn && project !== null
    const options: ApprovalOption[] = [
      { id: CONSENT_ALLOW, label: 'Allow once', intent: 'approve' },
      ...(standing ? [{ id: CONSENT_STANDING, label: 'From now on', intent: 'approveAlways' as const, description: FROM_NOW_ON_HINT }] : []),
      { id: CONSENT_REFUSE, label: 'Refuse', intent: 'deny' },
    ]
    const undoable = action ? action.undoable : null
    const held: HeldQuestion = {
      summary: question.sentence,
      reason: [
        `${question.pluginName} waits for your say before this step.`,
        undoable === true ? 'It can be undone.' : undoable === false ? 'It cannot be undone.' : 'The plugin does not say whether it can be undone.',
        `No answer by ${when} is a no.`,
      ].join(' '),
      ...(question.details.length ? { facts: question.details } : {}),
      options,
      asks: 'action',
      step: { plugin: question.pluginName, undoable, deadlineAt: question.deadlineAt },
    }
    let said: HeldAnswer
    try {
      said = await this.#options.ask({ runtime: String(runtime), sessionId: String(sessionId) }, held, question.deadlineAt - now, question.signal)
    } catch (error) {
      return this.#no(entry('no', 'host', { reason: 'the question could not be asked' }),
        `Refused: the question could not be put to the person (${error instanceof Error ? error.message : String(error)}).`)
    }
    switch (said) {
      case 'allowed':
        return this.#yes(entry('yes', 'person'), { answer: 'yes', mode: 'ask' })
      case 'standing': {
        if (standing && action && project) {
          await this.#options.policy.set(project, question.plugin, action.id, 'act')
          return this.#yes(entry('yes', 'person', { fromNowOn: true }), { answer: 'yes', mode: 'ask' })
        }
        // Never offered here, so never taken as more than this once.
        return this.#yes(entry('yes', 'person'), { answer: 'yes', mode: 'ask' })
      }
      case 'refused':
        return this.#no(entry('no', 'person'), `Refused by the person: ${question.sentence}. It was not done.`)
      case 'unanswered':
        if (this.#now() >= question.deadlineAt - 1_000) {
          return this.#no(entry('no', 'deadline', { reason: 'no answer by the deadline' }),
            `No answer by ${when}, so it was not done: ${question.sentence}.`)
        }
        return this.#no(entry('no', 'host', { reason: 'question withdrawn before an answer' }),
          `Not done: the question was withdrawn before anyone answered — the call or its conversation ended. ${question.sentence}.`)
    }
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
      return { answer: 'no', mode: answer.mode, reason: 'Refused: the answer could not be recorded, so it was not acted on.' }
    }
    return answer
  }

  async #no(record: ConsentRecordEntry, reason: string): Promise<ConsentAnswer> {
    await this.#options.record.append({ ...record, reason: record.reason ?? reason }).catch((error: unknown) => {
      this.#options.logger?.warn('a consent refusal could not be recorded', { error: error instanceof Error ? error.message : String(error) })
    })
    return { answer: 'no', mode: record.mode, reason }
  }
}
