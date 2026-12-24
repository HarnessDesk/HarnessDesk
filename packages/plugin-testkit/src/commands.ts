import {
  assertScreenCommand,
  CommandConsent,
  commandTargetIn,
  consentRequestDigest,
  type ConsentAnswer,
  type ConsentQuestion,
  type PluginWorkHost,
} from '@harnessdesk/cordis-host'
import type { SupervisedExtensionHost } from '@harnessdesk/extension-host'
import { consentDetails, NO_PERMISSIONS, parseClientMessage, type ScopeQuery, type UiBlock, type UiContribution } from '@harnessdesk/protocol'

import type { KitAgent } from './agents.js'

export interface PressOptions {
  /** Whose panel it is on, by the plugin's id, when more than one has a button of that name. */
  readonly plugin?: string
  /** The conversation open while it is pressed; null for none. The kit's own when left out. */
  readonly agent?: KitAgent | null
}

/** What a press came to. */
export interface Pressed {
  /** Whether what the button does was done, or for a job, started. */
  readonly ran: boolean
  /** Why it did not run: the person's answer, or how the step is set. */
  readonly refusal?: string
  /** The job it started. */
  readonly job?: string
}

type Button = Extract<UiBlock, { type: 'actions' }>['actions'][number]

const buttonsOf = (panel: UiContribution): readonly Button[] => {
  const blocks = (panel.data as { blocks?: unknown } | undefined)?.blocks
  return (Array.isArray(blocks) ? blocks as UiBlock[] : []).flatMap((block) => block.type === 'actions' ? block.actions : [])
}

/** How a command ended: `asked` says whether the person was asked, or the way its step is set had already refused it. */
type Outcome = { readonly ran: true } | { readonly ran: false; readonly refusal: string; readonly asked: boolean }

/** Refuses what a panel's button says where the desk refuses it: as the message its window would send. */
const assertSent = (method: 'command/run' | 'jobs/start', params: unknown): void => {
  parseClientMessage({ id: 1, method, params })
}

/**
 * What a person starts themself: a button on a plugin's panel, and a command
 * a plugin's own screen asks for. Both go through the desk's own code for
 * them, which decides what is asked, and the test answers for the person.
 */
export class Commands {
  readonly #consent: CommandConsent
  /** What to tell when a question closes before its answer, by question. */
  readonly #closed = new Map<string, () => void>()

  constructor(readonly parts: {
    readonly host: SupervisedExtensionHost
    readonly work: PluginWorkHost
    /** The checkout, which is the open project. */
    readonly project: string
    readonly decide: (question: ConsentQuestion) => Promise<ConsentAnswer>
  }) {
    const { host, project } = parts
    this.#consent = new CommandConsent({
      targetFor: (name, scope, owner) => commandTargetIn(host, name, scope, owner),
      assertScreen: (target) => assertScreenCommand(host, target),
      run: (command, argument, scope) => host.runCommand(command.name, argument, scope, String(command.owner), command),
      projectOf: async (scope) => scope.sessionId ? project : null,
      openProject: async () => project,
      openFolder: () => project,
      // Nobody has set a step to anything: each is as its manifest has it, as on a new desk.
      modeFor: async () => undefined,
      record: async () => {},
      onClosed: (ask) => this.#closed.get(ask)?.(),
    })
    // A plugin that stops, or takes its command back, takes the question with it.
    host.subscribe((event) => {
      if (event.type === 'plugin/added' || event.type === 'plugin/updated' || event.type === 'plugin/removed' || event.type === 'contributions/changed') this.#consent.registrationChanged(event)
    })
  }

  /** Runs a command as pressed on the desk, or with `gone` as a screen asks for it; `gone` says when that screen went. */
  async run(command: { readonly name: string; readonly argument: string; readonly owner: string; readonly scope: ScopeQuery }, gone?: AbortSignal): Promise<Outcome> {
    const { name, argument, owner, scope } = command
    const { runtime, sessionId } = scope
    const { handled, ask, refusal } = await this.#consent.run({
      name, argument, owner, ...(runtime ? { runtime } : {}), ...(sessionId ? { sessionId } : {}), ...(gone ? { screen: true as const } : {}),
    })
    if (refusal !== undefined) return { ran: false, refusal, asked: false }
    if (!handled) throw new Error(`Its plugin has no command called /${name}.`)
    if (!ask) return { ran: true }
    const withdraw = (): void => { void this.#consent.answer({ ask: ask.ask, yes: false, withdrawn: true }) }
    if (gone?.aborted) {
      withdraw()
      return { ran: false, refusal: 'The page that asked is gone.', asked: true }
    }
    gone?.addEventListener('abort', withdraw, { once: true })
    const values = { command: `/${name}`, ...(argument ? { argument } : {}) }
    const closed = new Promise<null>((resolve) => { this.#closed.set(ask.ask, () => resolve(null)) })
    const said = await Promise.race([closed, this.parts.decide({
      plugin: ask.plugin,
      pluginName: ask.name,
      action: commandTargetIn(this.parts.host, name, scope, owner)?.action ?? null,
      sentence: ask.sentence,
      details: consentDetails(values, ['command', 'argument']),
      deadlineAt: ask.expiresAt,
      scope,
      digest: consentRequestDigest(name, values),
    })]).finally(() => {
      gone?.removeEventListener('abort', withdraw)
      this.#closed.delete(ask.ask)
    })
    if (said === null) return { ran: false, refusal: 'The question closed before it was answered.', asked: true }
    if (said.answer === 'observe') throw new Error('A command is answered yes or no: only a tool’s step can be observed.')
    const { handled: done } = await this.#consent.answer({ ask: ask.ask, yes: said.answer === 'yes' })
    if (said.answer !== 'yes') return { ran: false, refusal: said.reason ?? `Refused by the person: ${ask.sentence}.`, asked: true }
    if (!done) throw new Error('That command is no longer available.')
    return { ran: true }
  }

  /** Presses the button of that name on a panel shown beside that conversation, or beside none. */
  async press(label: string, agent: KitAgent | null, plugin?: string): Promise<Pressed> {
    const panels = this.parts.host.list('ui', agent?.scope ?? { workspaceRoot: this.parts.project })
    const pluginOf = (owner: string): string | undefined => this.parts.host.plugins().find((one) => String(one.instanceId) === owner)?.identity.id
    const shown = panels
      .map((panel) => ({ owner: String(panel.owner), plugin: pluginOf(String(panel.owner)), buttons: buttonsOf(panel) }))
      .filter((panel) => plugin === undefined || panel.plugin === plugin)
      .flatMap(({ buttons, ...panel }) => buttons.map((button) => ({ ...panel, button })))
    const found = shown.filter(({ button }) => button.label === label)
    const [one] = found
    if (!one || one.plugin === undefined) {
      throw new Error(`No panel shows a button ${JSON.stringify(label)}${shown.length ? `; they show ${shown.map(({ button }) => JSON.stringify(button.label)).join(', ')}` : ''}.`)
    }
    if (found.length > 1) throw new Error(`${found.length} buttons are called ${JSON.stringify(label)}${plugin === undefined ? '; name the plugin whose panel it is on' : ''}.`)
    const scope: ScopeQuery = agent ? { runtime: agent.scope.runtime!, sessionId: agent.scope.sessionId! } : {}
    if ('command' in one.button) {
      const command = { name: one.button.command, argument: one.button.argument ?? '', owner: one.owner }
      assertSent('command/run', command)
      const outcome = await this.run({ ...command, scope })
      return outcome.ran ? { ran: true } : { ran: false, refusal: outcome.refusal }
    }
    // As the window sends it: nothing for an input that is empty.
    const { job } = one.button
    const input = one.button.input ? { input: one.button.input } : {}
    assertSent('jobs/start', { owner: one.owner, kind: job, ...input })
    const started = await this.parts.work.startJob({ id: one.plugin, permissions: NO_PERMISSIONS }, {
      kind: job, ...input, scope: { ...scope, workspaceRoot: this.parts.project }, startedBy: 'person',
    })
    return { ran: true, job: started.id }
  }
}
