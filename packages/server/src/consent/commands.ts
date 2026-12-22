import { randomUUID } from 'node:crypto'
import { withToolCallSignal } from '@harnessdesk/cordis-host'
import {
  actionLabel, consentModeAllowed, PHONE_CARD_ASK_MS,
  type CommandContribution, type ExtensionEvent, type ConsentMode, type ConsentRecordEntry, type HostParams, type HostResult,
  type PhoneCardAsk, type PluginAction, type ScopeQuery,
} from '@harnessdesk/protocol'

export interface CommandTarget {
  readonly command: CommandContribution
  readonly plugin: string
  readonly name: string
  readonly action?: PluginAction
}

export interface CommandPress {
  readonly surface: 'desk' | 'phone'
  readonly key: string
  readonly argument: string
  readonly scope: ScopeQuery
  /** Re-read the same control and the command it addresses. */
  readonly target: () => CommandTarget | undefined
  readonly gone?: () => string
  /** A phone displays the same question with the phone's text scrubbing. */
  readonly display?: (text: string) => string
  readonly signal?: AbortSignal
  readonly current?: () => boolean
}

interface Ports {
  readonly signalFor?: (scope: ScopeQuery) => AbortSignal | undefined
  readonly handleCurrent?: (scope: ScopeQuery) => () => boolean
  readonly onClosed?: (ask: string) => void
  readonly targetFor: (name: string, scope: ScopeQuery, owner?: string) => CommandTarget | undefined
  readonly run: (command: CommandContribution, argument: string, scope: ScopeQuery) => Promise<boolean>
  readonly projectOf: (scope: ScopeQuery) => Promise<string | null>
  readonly modeFor: (project: string, plugin: string, action: PluginAction) => Promise<ConsentMode | undefined>
  readonly record: (entry: ConsentRecordEntry) => Promise<void>
  readonly now?: () => number
}

interface Held {
  readonly press: CommandPress
  readonly view: PhoneCardAsk
  readonly target: CommandContribution
  readonly action: string
  readonly project: string | null
  readonly signature: string
  readonly release: () => void
}

type PressResult =
  | { readonly status: 'ran' | 'missing' }
  | { readonly status: 'ask'; readonly ask: PhoneCardAsk }
  | { readonly status: 'declined'; readonly refusal: string }

const signature = ({ command, plugin, name, action }: CommandTarget): string =>
  JSON.stringify([plugin, name, command.id, command.owner, command.revision, command.scope, command.action, action])

const askGone = (message: string): Error => Object.assign(new Error(message), { wireCode: 'askGone' })

/** One command approval path for the desk and phone. Questions belong to their originating surface. */
export class CommandConsent {
  readonly #asks = new Map<string, Held>()
  readonly #now: () => number

  constructor(private readonly ports: Ports) { this.#now = ports.now ?? Date.now }

  async run(params: HostParams<'command/run'>): Promise<HostResult<'command/run'>> {
    const { name, argument, owner, runtime, sessionId } = params
    const scope: ScopeQuery = { ...(runtime ? { runtime } : {}), ...(sessionId ? { sessionId } : {}) }
    const result = await this.press({
      surface: 'desk',
      key: JSON.stringify([runtime, sessionId, owner, name, argument]),
      argument,
      scope,
      target: () => this.ports.targetFor(name, scope, owner),
    })
    if (result.status === 'ask') return { handled: true, ask: result.ask }
    if (result.status === 'declined') return { handled: true, refusal: result.refusal }
    return { handled: result.status === 'ran' }
  }

  async answer(params: HostParams<'command/answer'>): Promise<HostResult<'command/answer'>> {
    return { handled: await this.answerFrom('desk', params.ask, params.yes) !== 'missing' }
  }

  async press(press: CommandPress): Promise<PressResult> {
    const target = press.target()
    if (!target) return { status: 'missing' }
    if (target.command.action === undefined) return this.#run(press, target)
    const conversation = this.ports.signalFor?.(press.scope)
    const current = this.ports.handleCurrent?.(press.scope)
    const signal = press.signal && conversation ? AbortSignal.any([press.signal, conversation]) : press.signal ?? conversation
    if (signal?.aborted) return { status: 'missing' }
    press = { ...press, ...(signal ? { signal } : {}), ...(current ? { current } : {}) }
    await this.#expire()

    const project = await this.ports.projectOf(press.scope)
    const action = target.action
    const mode = await this.#mode(project, target)
    const identity = signature(target)
    if (!this.#matches(press, identity)) return { status: 'missing' }
    const sentence = action ? actionLabel(action.sentence) : `Run /${target.command.name}`
    const view: PhoneCardAsk = {
      ask: randomUUID(),
      sentence: press.display?.(sentence) ?? sentence,
      plugin: target.plugin,
      name: press.display?.(target.name) ?? target.name,
      undoable: action?.undoable === true,
      expiresAt: this.#now() + PHONE_CARD_ASK_MS,
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const closed = (): void => { void this.#withdraw(held, 'the call or its conversation ended').catch(() => {}) }
    const held: Held = {
      press, view, target: target.command, action: target.command.action, project, signature: identity,
      release: () => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', closed)
      },
    }

    if (mode !== 'ask') {
      await this.#answered(held, mode === 'act' ? 'yes' : mode === 'observe' ? 'observe' : 'no', 'policy', undefined, mode)
      if (mode !== 'act') return { status: 'declined', refusal: `This step is set to ${mode === 'off' ? 'Off' : 'Observe'} in this project.` }
      const currentProject = await this.ports.projectOf(press.scope)
      const currentMode = await this.#mode(currentProject, target)
      const current = this.#matches(press, identity)
      if (current && currentProject === project && currentMode === 'act') return this.#run(press, current)
      await this.#answered(held, 'withdrawn', 'host', 'the command or its policy changed while the decision was recorded', mode)
      return { status: 'missing' }
    }

    for (const previous of this.#asks.values()) {
      if (previous.press.surface !== press.surface || previous.press.key !== press.key) continue
      if (press.surface === 'phone' && previous.signature === identity && previous.project === project) return { status: 'ask', ask: previous.view }
      await this.#withdraw(previous, 'the command was requested again before the answer')
    }
    if (!this.#matches(press, identity)) return { status: 'missing' }
    if (this.#asks.size >= 32) {
      const oldest = this.#asks.values().next().value!
      void this.#withdraw(oldest, 'more questions were waiting than the desk holds').catch(() => {})
    }
    this.#asks.set(view.ask, held)
    signal?.addEventListener('abort', closed, { once: true })
    timer = setTimeout(() => { void this.#expire() }, PHONE_CARD_ASK_MS)
    timer.unref?.()
    return { status: 'ask', ask: view }
  }

  async answerFrom(surface: CommandPress['surface'], ask: string, yes: boolean): Promise<'ran' | 'declined' | 'missing'> {
    await this.#expire()
    const held = this.#asks.get(ask)
    if (!held || held.press.surface !== surface) throw askGone('That question is no longer waiting.')
    this.#remove(held)
    if (!this.#matches(held.press, held.signature)) {
      const reason = held.press.gone?.() || 'the command or its step changed before the answer'
      await this.#answered(held, 'withdrawn', 'host', reason)
      throw askGone('That command changed. Press it again to be asked about it.')
    }
    await this.#answered(held, yes ? 'yes' : 'no', 'person')
    if (!yes) return 'declined'
    const project = await this.ports.projectOf(held.press.scope)
    const target = this.#matches(held.press, held.signature)
    const mode = target ? await this.#mode(project, target) : 'off'
    const current = this.#matches(held.press, held.signature)
    if (!current || project !== held.project || this.#now() >= held.view.expiresAt || mode === 'off' || mode === 'observe') {
      await this.#answered(held, 'withdrawn', 'host', 'the command or its question changed while the answer was recorded').catch(() => {})
      throw askGone('That command changed while your answer was saved. Press it again to be asked about it.')
    }
    return (await this.#run(held.press, current)).status
  }

  registrationChanged(event: ExtensionEvent): void {
    for (const held of this.#asks.values()) {
      const expected = held.target
      const removed = (event.type === 'plugin/removed' && event.instanceId === expected.owner)
        || (event.type === 'plugin/updated' && event.plugin.instanceId === expected.owner &&
          (!event.plugin.enabled || event.plugin.state.type !== 'active'))
        || (event.type === 'contributions/changed' && event.owner === expected.owner &&
          !event.contributions.some(entry => entry.id === expected.id && entry.revision === expected.revision))
      if (removed || !this.#matches(held.press, held.signature)) {
        void this.#withdraw(held, 'the command or its step changed before the answer').catch(() => {})
      }
    }
  }

  /** A card that disappears withdraws its question even if it later returns. */
  async refreshPhone(): Promise<void> {
    await this.#expire()
    for (const held of this.#asks.values()) {
      if (held.press.surface !== 'phone') continue
      const reason = held.press.gone?.()
      if (reason) await this.#withdraw(held, reason).catch(() => {})
    }
  }

  async #mode(project: string | null, target: CommandTarget): Promise<ConsentMode> {
    const action = target.action
    if (!action) return 'ask'
    if (project === null) return action.defaultMode === 'off' ? 'off' : 'ask'
    const mode = await this.ports.modeFor(project, target.plugin, action) ?? action.defaultMode
    return consentModeAllowed(action, mode) ? mode : 'ask'
  }

  #matches(press: CommandPress, expected: string): CommandTarget | undefined {
    const current = press.signal?.aborted || press.current?.() === false ? undefined : press.target()
    return current && signature(current) === expected ? current : undefined
  }

  async #run(press: CommandPress, target: CommandTarget): Promise<{ readonly status: 'ran' | 'missing' }> {
    const handled = await withToolCallSignal(press.signal, () => this.ports.run(target.command, press.argument, press.scope))
    return { status: handled ? 'ran' : 'missing' }
  }

  async #expire(): Promise<void> {
    const now = this.#now()
    for (const held of this.#asks.values()) {
      if (held.view.expiresAt > now) continue
      this.#remove(held)
      await this.#answered(held, 'no', 'deadline').catch(() => {})
    }
  }

  #remove(held: Held): boolean {
    if (!this.#asks.delete(held.view.ask)) return false
    held.release()
    if (held.press.surface === 'desk') this.ports.onClosed?.(held.view.ask)
    return true
  }

  async #withdraw(held: Held, reason: string): Promise<void> {
    if (!this.#remove(held)) return
    await this.#answered(held, 'withdrawn', 'host', reason)
  }

  #answered(held: Held, answer: ConsentRecordEntry['answer'], by: ConsentRecordEntry['by'], reason?: string, mode: ConsentMode = 'ask'): Promise<void> {
    const { runtime, sessionId } = held.press.scope
    return this.ports.record({
      at: this.#now(),
      project: held.project,
      plugin: held.view.plugin,
      action: held.action,
      sentence: held.view.sentence,
      details: [],
      mode, answer, by,
      deadlineAt: held.view.expiresAt,
      ...(reason ? { reason } : {}),
      ...(runtime ? { runtime: String(runtime) } : {}),
      ...(sessionId ? { sessionId: String(sessionId) } : {}),
    })
  }
}
