import { runtimeId, sessionId, type AccountStatus, type ConfigOption, type OptionValue, type RuntimeInfo, type SessionOptions, type UserContent } from '@harnessdesk/protocol'

import { FakeRuntime, FakeSession } from './fake-runtime.js'

export type Values = Readonly<Record<string, OptionValue>>

/** Every kind of control an assistant meets: ones it may set, one it may only make more careful, and one nobody has placed. */
export const controls = (values: Values = {}): readonly ConfigOption[] => {
  const model = String(values['model'] ?? 'small')
  // What the person saved, on every model but the two that keep to their own. One of those says it cannot take the careful choice.
  const approvals = model === 'stubborn' || model === 'lapsing' ? 'some' : String(values['approvals'] ?? (model === 'wide' ? 'never' : 'some'))
  return ([
    { id: 'model', type: 'select', category: 'model', label: 'Model', currentValue: model,
      choices: [{ value: 'small', label: 'Small' }, { value: 'large', label: 'Large' }, { value: 'wide', label: 'Wide' }, { value: 'bare', label: 'Bare' }, { value: 'locked', label: 'Locked' }, { value: 'narrow', label: 'Narrow' }, { value: 'stubborn', label: 'Stubborn' }, { value: 'lapsing', label: 'Lapsing' }, { value: 'gone', label: 'Gone', disabled: 'Not on this plan.' }] },
    { id: 'effort', type: 'select', category: 'thought_level', label: 'Reasoning', currentValue: String(values['effort'] ?? 'medium'),
      choices: [{ value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }, { value: 'endless', label: 'Endless', risk: 'elevated' }] },
    { id: 'fast', type: 'boolean', category: '_speed', label: 'Fast', currentValue: values['fast'] === true },
    // The wide model stands on the choice that never asks, as one an agent ties to an account's own policy would.
    { id: 'approvals', type: 'select', category: '_permissions', label: 'Approvals', currentValue: approvals, ...(model === 'locked' ? { disabled: 'This model sets its own.' } : {}),
      carefulOrder: ['all', 'some', 'never'],
      choices: [{ value: 'all', label: 'Ask for everything', ...(model === 'narrow' || model === 'lapsing' ? { disabled: 'Not with this model.' } : {}) }, { value: 'some', label: 'Agent decides' }, { value: 'never', label: 'Never ask', risk: 'high' }] },
    { id: 'voice', type: 'select', category: 'other', label: 'Voice', currentValue: String(values['voice'] ?? 'plain'),
      choices: [{ value: 'plain', label: 'Plain' }, { value: 'loud', label: 'Loud' }] },
    // The bare model has no approvals to set.
  ] satisfies readonly ConfigOption[]).filter(option => option.id !== 'approvals' || model !== 'bare')
}

class TunedSession extends FakeSession {
  constructor(private readonly tunedBy: TunedFake, id: FakeSession['id'], cwd: string, private readonly tuned: Record<string, OptionValue>) {
    super(tunedBy, id, { cwd, model: String(tuned['model'] ?? 'small') }, { model: 'fake-1', tone: 'plain', uppercase: false })
  }
  /** Every message that reached the agent. */
  readonly sent: (readonly UserContent[])[] = []
  override options(): readonly ConfigOption[] { return [...controls(this.tuned), ...this.tunedBy.more(this.tuned)] }
  override async send(input: readonly UserContent[], options?: Parameters<FakeSession['send']>[1]) { this.sent.push(input); return await super.send(input, options) }
  override async setOption(id: string, value: OptionValue): Promise<void> { this.tuned[id] = value }
}

export class TunedFake extends FakeRuntime {
  readonly opened: { readonly options: SessionOptions; readonly session: TunedSession }[] = []
  account: AccountStatus | null = null
  /** Runs each time the agent is asked what new work would start with. */
  reading: ((values: Values) => Promise<void>) | null = null
  /** Controls of one test's own, beside the usual ones. */
  more: (values: Values) => readonly ConfigOption[] = () => []
  /** The process the desk would find this agent in. */
  running: readonly number[] = []
  constructor() {
    super({ id: runtimeId('tuned'), name: 'Tuned', capabilities: { account: true }, models: [
      { id: 'small', displayName: 'Small', reasoningLevels: [], supportsImages: false, isDefault: true },
      { id: 'large', displayName: 'Large', reasoningLevels: [], supportsImages: false },
    ] })
    const info = this.info
    ;(this as { info: RuntimeInfo }).info = { ...info, presentation: { ...info.presentation, name: 'Tuned Agent' },
      ceilings: { read: { settings: [{ option: 'approvals', value: 'all' }], how: 'Asks first' } } }
  }
  override async getAccount(): Promise<AccountStatus> { return this.account ?? super.getAccount() }
  override async defaultSessionOptions(_cwd?: string, values: Values = {}) {
    await this.reading?.(values)
    if (values['model'] === 'withdrawn') throw new Error('No such model.')
    return [...controls(values), ...this.more(values)]
  }
  resourceProcessIds(): readonly number[] { return this.running }
  override async createSession(options: SessionOptions): Promise<TunedSession> {
    const id = sessionId(`tuned-${this.opened.length + 1}`)
    const session = new TunedSession(this, id, options.cwd, { ...options.options, ...(options.model ? { model: options.model } : {}) })
    this.sessions.set(String(id), session)
    this.minted.set(String(id), options.cwd)
    this.opened.push({ options, session })
    // Under its own name: a second row, of another agent, would read as another conversation in the same folder.
    this.emit({ type: 'session/started', session: { ...session.snapshot(), runtime: this.info.id } })
    return session
  }
}
