import type { ProposedApiState } from '@harnessdesk/protocol'

/**
 * Allow proposed APIs: whether a plugin that names proposed APIs may run.
 *
 * A proposed API can still change or go away (`proposals.ts` in
 * `@harnessdesk/cordis-host`), so a released build runs such a plugin only
 * while the person has turned this on in Customize › Plugins. A build run from
 * source is where plugins and proposals are written, and always lets them.
 * Built-in plugins are held to the same answer as installed ones.
 */
export class ProposedApiSwitch {
  static readonly PREFERENCE = 'allowProposedApi'

  constructor(
    private readonly options: {
      /** False only for a build run from source. Absent is a released build. */
      readonly packaged?: boolean
      readonly preferences: () => Readonly<Record<string, unknown>>
      readonly save: (patch: Record<string, unknown>) => Promise<void>
      /** Starts or stops the plugins the answer decides; called when it changes. */
      readonly reconsider: () => Promise<void>
    },
  ) {}

  allowed(): boolean {
    return this.read().allowed
  }

  read(): ProposedApiState {
    const packaged = this.options.packaged !== false
    const saved = this.options.preferences()[ProposedApiSwitch.PREFERENCE] === true
    return { packaged, saved, allowed: !packaged || saved }
  }

  async set(allowed: boolean): Promise<ProposedApiState> {
    const before = this.allowed()
    await this.options.save({ [ProposedApiSwitch.PREFERENCE]: allowed })
    // A running plugin is started over only when the answer it ran under changed.
    if (this.allowed() !== before) await this.options.reconsider()
    return this.read()
  }
}
