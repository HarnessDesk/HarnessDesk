import { PROPOSED_API_PREFERENCE, type ProposedApiState } from '@harnessdesk/protocol'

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
  /** Written only through `set`: `app/state/set` refuses it. */
  static readonly PREFERENCE = PROPOSED_API_PREFERENCE

  constructor(
    private readonly options: {
      /** False only for a build run from source. Absent is a released build. */
      readonly packaged?: boolean
      readonly preferences: () => Readonly<Record<string, unknown>>
      readonly save: (patch: Record<string, unknown>) => Promise<void>
      /**
       * Starts or stops the plugins the answer decides. It touches only a
       * plugin that last started under the other answer.
       */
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

  /** Applies the current answer to plugins that were already loaded. */
  reconsider(): Promise<void> {
    return this.options.reconsider()
  }

  /** The set under way: sets apply in the order they arrive, one at a time. */
  #setting: Promise<unknown> = Promise.resolve()

  set(allowed: boolean): Promise<ProposedApiState> {
    const run = this.#setting.then(async () => {
      await this.options.save({ [ProposedApiSwitch.PREFERENCE]: allowed })
      // Asked whatever the saved value was before: the plugins hold the answer
      // they started under, and only one that differs from this one moves.
      await this.reconsider()
      return this.read()
    })
    this.#setting = run.catch(() => {})
    return run
  }
}
