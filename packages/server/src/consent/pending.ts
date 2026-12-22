import { createHash } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

import {
  actionPlaceholders, actionSentenceText, consentDetails, consentTooLarge, fillActionSentenceParts,
  type FlowConsentFact, type FlowStepIdentity, type FlowStepOutput, type PendingConsentAnswer, type PendingConsentView, type PluginAction,
} from '@harnessdesk/protocol'

import { flowConsentValues } from '../flow-step-inputs.js'
import type { FlowConsentPort, FlowHostSteps } from '../flow-host-steps.js'
import { ensureDirectory, syncDirectory } from '../directory-sync.js'
import { readBoundedJsonResult, writeAtomicJson } from '../lead/bounded-json.js'
import type { ConsentGate, HeldAnswer } from './gate.js'

type Request = Parameters<FlowConsentPort['open']>[0]
type Spend = Parameters<FlowConsentPort['consume']>[0]
interface Options {
  readonly directory: string
  readonly gate: ConsentGate
  readonly validate: FlowHostSteps['validate']
  readonly provider: (plugin: string, action: string) => { name: string; revision: number; action: PluginAction } | undefined
  readonly changed: (run: string) => void
  readonly now?: () => number
}

interface Waiting {
  readonly view: PendingConsentView
  readonly signal: AbortSignal
  readonly terminal: Promise<FlowStepOutput>
  settle(answer: HeldAnswer, device?: PendingConsentAnswer['device']): void
}

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const closed = () => new Error('This Flow question has closed or changed.')

/**
 * One live owner per operation. The durable file records the question, the gate's
 * decision and its consumption. A file alone can never authorize a launch.
 */
export class PendingConsent implements FlowConsentPort {
  readonly #now: () => number
  readonly #pending = new Map<string, Waiting>()
  readonly #active = new Map<string, { run: string; abort(): void }>()
  readonly #grants = new Map<string, (request: Spend) => Promise<void>>()

  constructor(private readonly options: Options) { this.#now = options.now ?? Date.now }

  read(run?: string): readonly PendingConsentView[] {
    return [...this.#pending.values()].flatMap(({ view, signal }) =>
      !signal.aborted && this.#now() < view.deadlineAt && (run === undefined || view.run === run) ? [structuredClone(view)] : [])
  }

  async answer(input: PendingConsentAnswer): Promise<{ readonly recorded: true }> {
    const waiting = this.#pending.get(input.id)
    if (!waiting || waiting.signal.aborted || input.expectedRevision !== waiting.view.revision ||
      (input.fromNowOn && (!waiting.view.fromNowOn || input.answer !== 'allow'))) throw closed()
    if (this.#now() >= waiting.view.deadlineAt) {
      waiting.settle('unanswered')
      throw closed()
    }
    // Remove the card before yielding. The wire reports success only after both records commit.
    waiting.settle(input.answer === 'refuse' ? 'refused' : input.fromNowOn ? 'standing' : 'allowed', input.device)
    const result = await waiting.terminal
    if (result.outcome !== (input.answer === 'allow' ? 'yes' : 'no')) throw closed()
    return { recorded: true }
  }

  withdraw(run: string): void | Promise<void> {
    // Only a still-open question is ours to withdraw. An answer may already
    // be writing its standing preference and must finish independently.
    const waiting = [...this.#pending.values()].find(one => one.view.run === run)
    for (const owner of this.#active.values()) if (owner.run === run) owner.abort()
    if (waiting) return waiting.terminal.then(() => {})
  }

  async recover(identity: FlowStepIdentity, consentId: string, fact?: FlowConsentFact): Promise<FlowStepOutput | null> {
    if (identity.kind !== 'consent' || consentId !== hash([identity.run, identity.operation])) throw closed()
    const file = join(this.options.directory, consentId, 'request.json')
    const read = await readBoundedJsonResult(file, 512 * 1024)
    if (read.kind === 'missing') return null
    if (read.kind !== 'value' || !read.value || typeof read.value !== 'object') throw closed()
    const record = read.value as { revision: number; state: string; flow: { run: string; operation: string; consentId: string }; view: PendingConsentView }
    const { flow, view, state, revision } = record
    if (flow?.run !== identity.run || flow.operation !== identity.operation || flow.consentId !== consentId ||
      view?.id !== consentId || view.run !== identity.run || view.card !== identity.card || view.role !== identity.role ||
      !Object.entries(fact ?? {}).every(([key, value]) => isDeepStrictEqual(view[key as keyof FlowConsentFact], value))) throw closed()
    if ((state === 'prepared' && revision === 1) || (state === 'pending' && revision === 2)) {
      await writeAtomicJson(file, { ...record, state: 'cancelled', revision: 3 }, async () => {})
      if (!fact || state === 'prepared') return null
      return { ...identity, consentId, outcome: 'cancelled', artifacts: [], endedAt: this.#now(),
        reason: 'The pending question was withdrawn when the desk restarted. Start a new run to ask again.' }
    }
    // A prepared-only Flow may withdraw an orphaned reservation, never import an answer.
    if (!fact) {
      if (revision === 3 && state === 'cancelled') return null
      throw closed()
    }
    const accepted = (revision === 3 && state === 'yes') || (revision === 4 && (state === 'consumed' || state === 'withdrawn'))
    if (!accepted && (revision !== 3 || !['no', 'cancelled', 'observed', 'refused', 'expired'].includes(state))) throw closed()
    return { ...identity, consentId, outcome: accepted ? 'yes' : state as FlowStepOutput['outcome'], artifacts: [],
      endedAt: this.#now(), reason: accepted ? 'Approval was recorded before the desk restarted.' : 'The question closed before the desk restarted.' }
  }

  async open(original: Request) {
    const { signal: outer, ...data } = original
    const controller = new AbortController()
    const signal = AbortSignal.any([outer, controller.signal])
    const request = structuredClone(data)
    const { identity, project, pins, role, details, deadline, target } = request
    const { run, operation } = identity
    const { plugin, action: actionId } = role.consent
    const id = hash([run, operation])
    const provider = structuredClone(this.options.provider(plugin, actionId))
    if (!provider || provider.action.id !== actionId || role.consent.for !== target.role.id || target.role.job.plugin !== plugin ||
      identity.kind !== 'consent' || identity.role !== role.id || signal.aborted) throw closed()
    const values = flowConsentValues(provider.action.sentence, details, target.input)
    const tooLarge = consentTooLarge({ details: values, input: target.input })
    if (tooLarge) throw new Error(tooLarge)
    const check = async () => Promise.all([
      this.options.validate(project, pins, role, details),
      this.options.validate(project, pins, target.role, target.input),
    ])
    const validated = await check()
    const recheck = async () => {
      if (signal.aborted || !isDeepStrictEqual(validated, await check()) ||
        !isDeepStrictEqual(provider, this.options.provider(plugin, actionId)) || signal.aborted) throw closed()
    }
    const { action, name: pluginName } = provider
    const parts = fillActionSentenceParts(action.sentence, target.input)
    const view: PendingConsentView = {
      id, revision: 2, run, card: identity.card, role: role.id, target: target.role.id, job: target.role.job.kind,
      input: target.input, plugin, pluginName, action: actionId, sentence: actionSentenceText(parts), parts,
      details: consentDetails(values, actionPlaceholders(action.sentence)), undoable: action.undoable,
      fromNowOn: action.fromNowOn, createdAt: this.#now(), deadlineAt: deadline,
    }
    const binding = hash([request, validated, provider])
    const flow = { run, operation, consentId: id, targetOperation: target.operation, binding }
    const directory = join(this.options.directory, id)
    await ensureDirectory(this.options.directory, 2)
    // Exclusive admission, including after a restart or an ambiguous write.
    await mkdir(directory, { mode: 0o700 })
    await syncDirectory(this.options.directory)
    const save = (revision: number, state: string, guard = async () => {}) =>
      writeAtomicJson(join(directory, 'request.json'), { revision, state, flow, binding, view }, guard)
    await save(1, 'prepared', recheck)
    let resolveTerminal!: (output: FlowStepOutput) => void
    const terminal = new Promise<FlowStepOutput>(resolve => { resolveTerminal = resolve })
    const finish = () => {
      this.#grants.delete(id)
      this.#active.delete(id)
      signal.removeEventListener('abort', abort)
    }
    let launched = false
    const abort = () => {
      if (!launched) {
        finish()
        void save(3, 'cancelled').catch(() => {})
        resolveTerminal(output('cancelled'))
        return
      }
      this.#pending.get(id)?.settle('unanswered')
      if (this.#grants.delete(id)) {
        finish()
        void save(4, 'withdrawn').catch(() => {})
      }
    }
    this.#active.set(id, { run, abort: () => controller.abort() })
    let answeredBy: PendingConsentAnswer['device']
    const ask = async (standing: boolean): Promise<HeldAnswer> => {
      await save(2, 'pending', recheck)
      if (signal.aborted || this.#now() >= deadline) return 'unanswered'
      return new Promise(resolve => {
        const timer = setTimeout(() => settle('unanswered'), deadline - this.#now())
        timer.unref()
        const settle = (answer: HeldAnswer, device?: PendingConsentAnswer['device']) => {
          if (!this.#pending.delete(id)) return
          answeredBy = device && { ...device }
          clearTimeout(timer)
          resolve(answer)
          this.options.changed(run)
        }
        this.#pending.set(id, { view: { ...view, fromNowOn: standing }, signal, terminal, settle })
        this.options.changed(run)
      })
    }
    let standing: boolean | 'unknown' | undefined
    const output = (outcome: FlowStepOutput['outcome'], reason?: string): FlowStepOutput => ({
      ...identity, consentId: id, outcome, ...(typeof standing === 'boolean' ? { fromNowOn: standing } : {}), endedAt: this.#now(), artifacts: [], ...(reason ? { reason } : {}),
    })
    let saved = false
    const commitAnswer = async () => {
      await save(3, 'yes', async () => {
        await recheck()
        if (this.#now() >= deadline) throw closed()
      })
      saved = true
    }
    const decide = async () => {
      if (this.#now() >= deadline) {
        await save(3, 'expired')
        finish()
        return output('expired')
      }
      const decision = await this.options.gate.decide({
        plugin, pluginName, action, sentence: view.sentence, parts, details: view.details,
        deadlineAt: deadline, digest: binding, scope: { workspaceRoot: project }, signal,
      }, { kind: 'flow', flow, ask, get device() { return answeredBy }, recheck, commitAnswer, standingResult: effective => { standing = effective } })
      const outcome = saved ? 'yes' : signal.aborted ? 'cancelled' : this.#now() >= deadline ? 'expired'
        : decision.answer === 'observe' ? 'observed' : decision.answer === 'yes' ? 'yes'
          : decision.mode === 'off' ? 'refused' : 'no'
      if (outcome !== 'yes') {
        await save(3, outcome)
        finish()
        return output(outcome, decision.reason)
      }
      if (!saved) await commitAnswer()
      const accepted = output('yes', standing === 'unknown' ? 'The standing preference could not be confirmed. Check Settings before another run.'
        : standing === false ? 'From now on could not be saved; allowed once.' : undefined)
      if (signal.aborted) {
        finish()
        return accepted
      }
      this.#grants.set(id, async spend => {
        const guard = async () => {
          await recheck()
          if (spend.signal.aborted || spend.identity.run !== run || spend.identity.operation !== target.operation ||
            spend.identity.kind !== 'job' || spend.identity.role !== target.role.id || spend.project !== project ||
            spend.consentOperation !== operation || !isDeepStrictEqual(structuredClone(spend.role), target.role) ||
            !isDeepStrictEqual(structuredClone(spend.pins), pins) || !isDeepStrictEqual(spend.input, target.input)) throw closed()
        }
        try {
          await guard()
          await this.options.gate.spent({
            plugin, action: actionId, sentence: view.sentence, details: view.details,
            mode: decision.mode, answer: 'yes', scope: { workspaceRoot: project },
          }, flow, standing)
          await save(4, 'consumed', guard)
          await guard()
        } finally { finish() }
      })
      return accepted
    }
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
    // The engine calls launch only after this reservation is in its durable journal.
    const launch = () => {
      if (launched || signal.aborted) return
      launched = true
      void decide().then(resolveTerminal, async () => {
        finish()
        if (saved) {
          resolveTerminal(output('yes', 'The answer was recorded but the job could not be authorized.'))
          return
        }
        const outcome = signal.aborted ? 'cancelled' : this.#now() >= deadline ? 'expired' : 'refused'
        await save(3, outcome).catch(() => {})
        resolveTerminal(output(outcome, 'The Flow decision could not be recorded or verified.'))
      })
    }
    const consent = { plugin, action: actionId, target: view.target, job: view.job, input: view.input,
      sentence: view.sentence, parts, details: view.details, undoable: action.undoable, deadlineAt: deadline }
    return { consentId: id, consent: structuredClone(consent), launch, terminal }
  }

  async consume(request: Spend): Promise<void> {
    const spend = this.#grants.get(request.consentId)
    if (!spend) throw closed()
    this.#grants.delete(request.consentId)
    await spend(request)
  }
}
