import { PLUGIN_RELOAD_PREFERENCE, type PluginReloadState } from '@harnessdesk/protocol'

/**
 * Reload from the command line: whether `harnessdesk plugin dev` may load a
 * saved plugin into this desk (`plugin/reload`).
 *
 * A reload runs code the person has not seen under grants they agreed to for
 * the code they had, and anything that can run a command as them can ask for
 * one, an agent in a terminal included. So a released build answers only
 * while the person has turned this on in Customize › Plugins. A build run
 * from source is where plugins are written, and always answers. The choice
 * is this machine's: it is not part of a backup, and only its own method
 * writes it. docs/decisions.md has the reasoning.
 */
export class PluginReloadSwitch {
  /** Written only through `set`: `app/state/set` refuses it. */
  static readonly PREFERENCE = PLUGIN_RELOAD_PREFERENCE

  constructor(
    private readonly options: {
      /** False only for a build run from source. Absent is a released build. */
      readonly packaged?: boolean
      readonly preferences: () => Readonly<Record<string, unknown>>
      readonly save: (patch: Record<string, unknown>) => Promise<void>
    },
  ) {}

  allowed(): boolean {
    return this.read().allowed
  }

  read(): PluginReloadState {
    const packaged = this.options.packaged !== false
    const saved = this.options.preferences()[PluginReloadSwitch.PREFERENCE] === true
    return { packaged, saved, allowed: !packaged || saved }
  }

  async set(allowed: boolean): Promise<PluginReloadState> {
    await this.options.save({ [PluginReloadSwitch.PREFERENCE]: allowed })
    return this.read()
  }
}
