import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { AccountStatus, ConfigOption, ModelInfo, RuntimeObservations, SkillInfo } from '@harnessdesk/protocol'

export interface RuntimeStartCost {
  readonly readyMs: number
  /** null until the first models answer is known. */
  readonly modelsMs: number | null
}
/** What the program on disk did the last time it was asked, when that was a failure the desk can see coming. */
export type ProgramFailure = 'notInstalled' | 'unreadable' | 'versionTooOld' | 'spawnFailed'
const PROGRAM_FAILURES: readonly string[] = ['notInstalled', 'unreadable', 'versionTooOld', 'spawnFailed'] satisfies readonly ProgramFailure[]
export const isProgramFailure = (reason: string): reason is ProgramFailure => PROGRAM_FAILURES.includes(reason)
export interface CachedRuntime extends RuntimeObservations {
  readonly start?: RuntimeStartCost
  /**
   * Set when its last start found the program missing, silent or too old, and
   * cleared when one comes up. The desk asks such an agent again as it opens
   * rather than drawing it idle (#1774).
   */
  readonly wouldNotStart?: ProgramFailure
}

/** An agent that has not said whether it is signed in, and was not refused for want of it either. */
export const saysNeither = (status: Pick<AccountStatus, 'unchecked' | 'unasked' | 'refusal'>): boolean =>
  status.unchecked === true || (status.unasked === true && !status.refusal)

/** Copy display vocabulary explicitly: arbitrary adapter fields never reach disk. */
const accountDisplay = (account: NonNullable<RuntimeObservations['account']>): NonNullable<RuntimeObservations['account']> => ({
  accounts: account.accounts.map(entry => ({
    kind: entry.kind, label: entry.label,
    ...(entry.planType !== undefined ? { planType: entry.planType } : {}),
    ...(entry.planLabel !== undefined ? { planLabel: entry.planLabel } : {}),
    ...(entry.anonymous !== undefined ? { anonymous: entry.anonymous } : {}),
    ...(entry.storedCopy !== undefined ? { storedCopy: entry.storedCopy } : {}),
    ...(entry.outranksHandedKey !== undefined ? { outranksHandedKey: entry.outranksHandedKey } : {}),
  })),
  signInMethods: [],
  signInFlows: [...new Set(account.signInFlows ?? account.signInMethods.map(method => method.flow))]
    .filter(flow => ['browser', 'deviceCode', 'external', 'apiKey'].includes(flow)),
  // An agent that could not say is not one that said nobody is signed in, and its words are not kept to tell them apart.
  ...(saysNeither(account) ? { unchecked: true } : {}),
  // Without it, an agent asleep after a restart would read as signed out.
  ...(account.signInNotRequired === true ? { signInNotRequired: true } : {}),
})
const modelsDisplay = (models: readonly ModelInfo[]): readonly ModelInfo[] => models.map(entry => ({
  id: entry.id, displayName: entry.displayName, supportsImages: entry.supportsImages,
  reasoningLevels: entry.reasoningLevels.map(level => ({ id: level.id, label: level.label })),
  ...(entry.description !== undefined ? { description: entry.description } : {}),
  ...(entry.isDefault !== undefined ? { isDefault: entry.isDefault } : {}),
  ...(entry.hidden !== undefined ? { hidden: entry.hidden } : {}),
  ...(entry.reasoningLevelsShared !== undefined ? { reasoningLevelsShared: entry.reasoningLevelsShared } : {}),
  ...(entry.thinking !== undefined ? { thinking: entry.thinking } : {}),
  ...(entry.supportsFast !== undefined ? { supportsFast: entry.supportsFast } : {}),
}))
const optionsDisplay = (options: readonly ConfigOption[]): readonly ConfigOption[] => options.map(entry => ({
  id: entry.id, label: entry.label, type: entry.type, currentValue: entry.currentValue,
  ...(entry.recommendedValue !== undefined ? { recommendedValue: entry.recommendedValue } : {}),
  ...(entry.description !== undefined ? { description: entry.description } : {}),
  ...(entry.category !== undefined ? { category: entry.category } : {}),
  ...(Array.isArray(entry.notes) ? { notes: entry.notes.filter(note => typeof note === 'string') } : {}),
  ...(entry.disabled !== undefined ? { disabled: entry.disabled } : {}),
  ...(entry.modelStatus !== undefined ? { modelStatus: entry.modelStatus } : {}),
  ...(entry.type === 'select' && entry.collaboration ? { collaboration: {
    planValue: entry.collaboration.planValue, actValue: entry.collaboration.actValue,
  } } : {}),
  ...(entry.type === 'select' && Array.isArray(entry.carefulOrder) && entry.carefulOrder.every(value => typeof value === 'string') ? { carefulOrder: [...entry.carefulOrder] } : {}),
  ...(entry.confirm !== undefined ? { confirm: { title: entry.confirm.title, body: entry.confirm.body, action: entry.confirm.action, ...(entry.confirm.learnMore ? { learnMore: entry.confirm.learnMore } : {}) } } : {}),
  ...(entry.type === 'select' ? { choices: entry.choices.map(choice => ({ value: choice.value, label: choice.label,
    ...(choice.description !== undefined ? { description: choice.description } : {}),
    ...(choice.disabled !== undefined ? { disabled: choice.disabled } : {}),
    ...(choice.risk !== undefined ? { risk: choice.risk } : {}),
    ...(choice.group !== undefined ? { group: choice.group } : {}),
  })) } : {}),
}) as ConfigOption)
const commandsDisplay = (commands: readonly SkillInfo[]): readonly SkillInfo[] => commands.map(entry => ({
  name: entry.name, description: entry.description, enabled: entry.enabled, toggleable: entry.toggleable,
  ...(entry.path !== undefined ? { path: entry.path } : {}),
  ...(entry.scope !== undefined ? { scope: entry.scope } : {}),
  ...(entry.displayName !== undefined ? { displayName: entry.displayName } : {}),
  ...(entry.shortDescription !== undefined ? { shortDescription: entry.shortDescription } : {}),
  ...(entry.iconUrl !== undefined ? { iconUrl: entry.iconUrl } : {}),
  ...(entry.brandColor !== undefined ? { brandColor: entry.brandColor } : {}),
}))
const display = (entry: CachedRuntime): CachedRuntime => ({
  ...(entry.models ? { models: modelsDisplay(entry.models) } : {}),
  ...(entry.options ? { options: optionsDisplay(entry.options) } : {}),
  ...(entry.sessionOptions ? { sessionOptions: optionsDisplay(entry.sessionOptions) } : {}),
  ...(entry.commands ? { commands: commandsDisplay(entry.commands) } : {}),
  ...(entry.account ? { account: accountDisplay(entry.account) } : {}),
  ...(typeof entry.launchedVersion === 'string' ? { launchedVersion: entry.launchedVersion } : {}),
  ...(entry.signInRefused === true ? { signInRefused: true } : {}),
  ...(entry.info ? { info: { version: entry.info.version, capabilities: Object.fromEntries(Object.entries(entry.info.capabilities).filter(([, value]) => typeof value === 'boolean')) as typeof entry.info.capabilities } } : {}),
  ...(entry.start ? { start: { readyMs: entry.start.readyMs, modelsMs: entry.start.modelsMs } } : {}),
  ...(typeof entry.wouldNotStart === 'string' && isProgramFailure(entry.wouldNotStart) ? { wouldNotStart: entry.wouldNotStart } : {}),
})

/** Advisory observations, separate from conversation storage, with one atomic write queue. */
export class RuntimeCache {
  readonly #runtimes = new Map<string, CachedRuntime>()
  #writes: Promise<void> = Promise.resolve()
  constructor(readonly path: string, private readonly log: (error: unknown) => void) {}

  async load(): Promise<void> {
    try {
      const file = JSON.parse(await readFile(this.path, 'utf8')) as { version: number; runtimes: Record<string, CachedRuntime> }
      if (file.version !== 1 || !file.runtimes || typeof file.runtimes !== 'object') throw new Error('Unknown runtime cache format.')
      for (const [id, entry] of Object.entries(file.runtimes)) {
        try {
          if (entry.start && (!Number.isFinite(entry.start.readyMs) || entry.start.readyMs < 0 ||
            entry.start.modelsMs !== null && (!Number.isFinite(entry.start.modelsMs) || entry.start.modelsMs < 0))) throw new Error('Invalid start cost.')
          this.#runtimes.set(id, display(entry))
        } catch (error) { this.log(error) }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.log(error)
    }
  }
  get(runtime: string): CachedRuntime { return this.#runtimes.get(runtime) ?? {} }
  update(runtime: string, patch: CachedRuntime): void {
    const entry = display({ ...this.get(runtime), ...patch })
    if (JSON.stringify(entry) === JSON.stringify(this.get(runtime))) return
    this.#runtimes.set(runtime, entry)
    const text = JSON.stringify({ version: 1, runtimes: Object.fromEntries(this.#runtimes) }) + '\n'
    this.#writes = this.#writes.then(async () => {
      await mkdir(dirname(this.path), { recursive: true })
      const temporary = `${this.path}.${randomUUID()}.tmp`
      try {
        await writeFile(temporary, text, { mode: 0o600 })
        await rename(temporary, this.path)
      } finally { await rm(temporary, { force: true }) }
    }).catch(error => this.log(error))
  }
  async flush(): Promise<void> { await this.#writes }
}
