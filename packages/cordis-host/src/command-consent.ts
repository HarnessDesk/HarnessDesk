import { randomUUID } from 'node:crypto'
import {
  actionLabel, consentModeAllowed, PHONE_CARD_ASK_MS,
  consentDetails, SCREEN_ARGUMENT_CHARS,
  type CommandAsk, type CommandContribution, type ExtensionEvent, type ConsentMode, type ConsentRecordEntry, type HostParams, type HostResult,
  type PhoneCardAsk, type PluginAction, type PluginInstance, type ScopeQuery,
} from '@harnessdesk/protocol'
import { withToolCallSignal } from './consent.js'
import { PermissionGate } from './permissions.js'

export interface CommandTarget {
  readonly command: CommandContribution
  readonly plugin: string
  readonly name: string
  readonly action?: PluginAction
}

/** What finds a command and the plugin it belongs to: the plugin host. */
export interface CommandHost {
  list(kind: 'command', scope: ScopeQuery): readonly CommandContribution[]
  plugins(): readonly PluginInstance[]
  commandFor?(name: string, scope: ScopeQuery, owner?: string): CommandContribution | undefined
}

/** The command of that name a running plugin offers here, with the step it declares. */
export const commandTargetIn = (host: CommandHost, name: string, scope: ScopeQuery, owner?: string): CommandTarget | undefined => {
  const command = host.commandFor
    ? host.commandFor(name, scope, owner)
    : host.list('command', scope).find(entry => entry.name === name && (owner === undefined || String(entry.owner) === owner))
  const plugin = command && host.plugins().find(plugin => plugin.instanceId === command.owner)
  if (!command || !plugin?.enabled || plugin.state.type !== 'active') return undefined
  const action = plugin.actions?.find(action => action.id === command.action)
  return { command, plugin: plugin.identity.id, name: plugin.identity.name, ...(action ? { action } : {}) }
}

/** Refuses a command its plugin's screen was not granted (`permissions.appCommands`), with the reason. */
export const assertScreenCommand = (host: CommandHost, { command }: CommandTarget): void => {
  const plugin = host.plugins().find(plugin => plugin.instanceId === command.owner)
  if (!plugin?.app) throw new Error('This plugin has no screen of its own.')
  new PermissionGate(plugin.permissions, () => null).assertAppCommand(command.name)
}

export interface CommandPress {
  readonly surface: 'desk' | 'phone'
  /** A plugin's own screen asked: the person is asked whatever the command declares, and the record keeps the argument. */
  readonly screen?: true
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
  /** Set here for a screen's: the folder that was open when it asked, which the command would run in. */
  readonly folder?: string | null
}

export interface CommandConsentPorts {
  readonly signalFor?: (scope: ScopeQuery) => AbortSignal | undefined
  readonly handleCurrent?: (scope: ScopeQuery) => () => boolean
  readonly onClosed?: (ask: string) => void
  readonly targetFor: (name: string, scope: ScopeQuery, owner?: string) => CommandTarget | undefined
  /** Refuses a command its plugin's screen was not granted (`permissions.appCommands`), with the reason. Without it, no screen runs one. */
  readonly assertScreen?: (target: CommandTarget) => void
  readonly run: (command: CommandContribution, argument: string, scope: ScopeQuery) => Promise<boolean>
  readonly projectOf: (scope: ScopeQuery) => Promise<string | null>
  /** The project open in the desk, which a command that belongs to no conversation runs in: where a screen's is decided. */
  readonly openProject?: () => Promise<string | null>
  /**
   * That folder itself. Every worktree of one repository shares a project's table of steps, so the project does not say
   * which of them a screen's command would run in. Tell `folderChanged` when it changes.
   */
  readonly openFolder?: () => string | null
  readonly modeFor: (project: string, plugin: string, action: PluginAction) => Promise<ConsentMode | undefined>
  readonly record: (entry: ConsentRecordEntry) => Promise<void>
  readonly now?: () => number
}

interface Held {
  readonly press: CommandPress
  readonly view: CommandAsk
  readonly target: CommandContribution
  readonly action: string | null
  readonly project: string | null
  readonly signature: string
  readonly release: () => void
}

type PressResult =
  | { readonly status: 'ran' | 'missing' }
  | { readonly status: 'ask'; readonly ask: CommandAsk }
  | { readonly status: 'declined'; readonly refusal: string }

const signature = ({ command, plugin, name, action }: CommandTarget): string =>
  JSON.stringify([plugin, name, command.id, command.owner, command.revision, command.scope, command.action, action])

const askGone = (message: string): Error => Object.assign(new Error(message), { wireCode: 'askGone' })

/** One command approval path for the desk and phone. Questions belong to their originating surface. */
export class CommandConsent {
  readonly #asks = new Map<string, Held>()
  readonly #now: () => number

  constructor(private readonly ports: CommandConsentPorts) { this.#now = ports.now ?? Date.now }

  async run(params: HostParams<'command/run'>): Promise<HostResult<'command/run'>> {
    if (params.screen === true) return this.#runForScreen(params)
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

  /**
   * A command a plugin's own screen asked to run (`app.run`). The page is the
   * plugin's code, and its press is only the page's word, so the desk's
   * question is what decides: the command must be the plugin's own and one
   * the person granted its screen, and it runs on a yes to this call and
   * never on a standing one. It belongs to no conversation.
   */
  async #runForScreen({ name, argument, owner }: HostParams<'command/run'>): Promise<HostResult<'command/run'>> {
    if (owner === undefined) throw new Error('A screen runs only its own plugin’s commands.')
    if (argument.length > SCREEN_ARGUMENT_CHARS) throw new Error(`A screen runs a command with at most ${SCREEN_ARGUMENT_CHARS} characters, so the person can read them all.`)
    const granted = (target: CommandTarget): CommandTarget => {
      if (!this.ports.assertScreen) throw new Error('No screen may run a command here.')
      this.ports.assertScreen(target)
      return target
    }
    const found = this.ports.targetFor(name, {}, owner)
    if (!found) return { handled: false }
    granted(found)
    const result = await this.press({
      surface: 'desk',
      screen: true,
      // One question at a time for each screen: asking again takes back the last.
      key: JSON.stringify(['screen', owner]),
      argument,
      scope: {},
      target: () => {
        const target = this.ports.targetFor(name, {}, owner)
        try { return target && granted(target) } catch { return undefined }
      },
    })
    if (result.status === 'ask') return { handled: true, ask: result.ask }
    if (result.status === 'declined') return { handled: true, refusal: result.refusal }
    return { handled: false }
  }

  async answer(params: HostParams<'command/answer'>): Promise<HostResult<'command/answer'>> {
    if (params.withdrawn === true) {
      const held = this.#asks.get(params.ask)
      if (held?.press.surface === 'desk') await this.#withdraw(held, 'what asked was closed or left before the answer')
      return { handled: held?.press.surface === 'desk' }
    }
    return { handled: await this.answerFrom('desk', params.ask, params.yes) !== 'missing' }
  }

  async press(press: CommandPress): Promise<PressResult> {
    const target = press.target()
    if (!target) return { status: 'missing' }
    if (target.command.action === undefined && !press.screen) return this.#run(press, target)
    const conversation = this.ports.signalFor?.(press.scope)
    const current = this.ports.handleCurrent?.(press.scope)
    const signal = press.signal && conversation ? AbortSignal.any([press.signal, conversation]) : press.signal ?? conversation
    if (signal?.aborted) return { status: 'missing' }
    press = { ...press, ...(signal ? { signal } : {}), ...(current ? { current } : {}), ...(press.screen ? { folder: this.#folder() } : {}) }
    await this.#expire()

    const project = await this.#projectOf(press)
    const action = target.action
    const decided = await this.#mode(project, target)
    // A yes given once and for all was given to an agent's or a person's own press, never to a page's word.
    const mode = press.screen && decided === 'act' ? 'ask' : decided
    const identity = signature(target)
    if (!this.#matches(press, identity)) return { status: 'missing' }
    const sentence = action ? actionLabel(action.sentence) : `Run /${target.command.name}`
    const view: CommandAsk = {
      ask: randomUUID(),
      sentence: press.display?.(sentence) ?? sentence,
      plugin: target.plugin,
      name: press.display?.(target.name) ?? target.name,
      undoable: action?.undoable === true,
      expiresAt: this.#now() + PHONE_CARD_ASK_MS,
      ...(target.command.action === undefined ? { unnamed: true as const } : {}),
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const closed = (): void => { void this.#withdraw(held, 'the call or its conversation ended').catch(() => {}) }
    const held: Held = {
      press, view, target: target.command, action: target.command.action ?? null, project, signature: identity,
      release: () => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', closed)
      },
    }

    if (mode !== 'ask') {
      await this.#answered(held, mode === 'act' ? 'yes' : mode === 'observe' ? 'observe' : 'no', 'policy', undefined, mode)
      if (mode !== 'act') return { status: 'declined', refusal: `This step is set to ${mode === 'off' ? 'Off' : 'Observe'} in this project.` }
      const currentProject = await this.#projectOf(press)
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
    const project = await this.#projectOf(held.press)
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

  /** The person opened another folder. What a screen asked was asked about the last one, and does not come back with it. */
  folderChanged(): void {
    for (const held of this.#asks.values()) {
      if (held.press.screen) void this.#withdraw(held, 'another folder was opened before the answer').catch(() => {})
    }
  }

  #folder(): string | null {
    return this.ports.openFolder?.() ?? null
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

  /** Whose table of steps decides: the conversation's project, or, for a screen, the open one its command runs in. */
  #projectOf(press: CommandPress): Promise<string | null> {
    return press.screen ? this.ports.openProject?.() ?? Promise.resolve(null) : this.ports.projectOf(press.scope)
  }

  async #mode(project: string | null, target: CommandTarget): Promise<ConsentMode> {
    const action = target.action
    if (!action) return 'ask'
    if (project === null) return action.defaultMode === 'off' ? 'off' : 'ask'
    const mode = await this.ports.modeFor(project, target.plugin, action) ?? action.defaultMode
    return consentModeAllowed(action, mode) ? mode : 'ask'
  }

  #matches(press: CommandPress, expected: string): CommandTarget | undefined {
    const gone = press.signal?.aborted || press.current?.() === false || (press.screen && press.folder !== this.#folder())
    const current = gone ? undefined : press.target()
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
      details: held.press.screen ? consentDetails({ command: `/${held.target.name}`, ...(held.press.argument ? { argument: held.press.argument } : {}) }, ['command', 'argument']) : [],
      mode, answer, by,
      deadlineAt: held.view.expiresAt,
      ...(reason ? { reason } : {}),
      ...(runtime ? { runtime: String(runtime) } : {}),
      ...(sessionId ? { sessionId: String(sessionId) } : {}),
    })
  }
}
