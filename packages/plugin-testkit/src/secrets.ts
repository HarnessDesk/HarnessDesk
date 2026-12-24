import type { PluginSecretVault } from '@harnessdesk/cordis-host'
import { readPluginSecretValue, type PluginSecretValue } from '@harnessdesk/protocol'

/** A secret as a person enters it in the plugin's settings. Text alone is the token of a `bearer` secret. */
export type SecretEntry = string | PluginSecretValue

/** A secret as a plugin's manifest declares it. */
interface DeclaredSecret {
  readonly name: string
  readonly kind: string
}

/**
 * The plugins' secrets, as the person would have entered them in Settings.
 * Only the host reads them: a plugin is told whether one is set, and has a
 * request signed with it. Each is held to the plugin's manifest and to the
 * rules the settings page holds it to.
 */
export class Secrets implements PluginSecretVault {
  readonly #declared = new Map<string, readonly DeclaredSecret[]>()
  readonly #values = new Map<string, PluginSecretValue>()

  /** What a plugin's manifest declares, read before the plugin starts. */
  declare(pluginId: string, declared: readonly DeclaredSecret[]): void {
    this.#declared.set(pluginId, declared)
  }

  /** Enters a secret, or takes it away with null. */
  set(pluginId: string, name: string, entry: SecretEntry | null): void {
    const declared = this.#declared.get(pluginId)?.find((one) => one.name === name)
    if (!declared) throw new Error(`${pluginId} declares no secret ${JSON.stringify(name)} in its manifest.`)
    const key = JSON.stringify([pluginId, name])
    if (entry === null) {
      this.#values.delete(key)
      return
    }
    const read = readPluginSecretValue(typeof entry === 'string' ? { kind: 'bearer', token: entry } : entry)
    if ('problem' in read) throw new Error(`The secret ${JSON.stringify(name)} cannot be stored: ${read.problem}.`)
    if (read.value.kind !== declared.kind) throw new Error(`${pluginId} declares ${JSON.stringify(name)} as ${declared.kind}, and this is ${read.value.kind}.`)
    this.#values.set(key, read.value)
  }

  async status(pluginId: string, name: string): Promise<{ readonly set: boolean; readonly owner?: 'person' }> {
    return this.#values.has(JSON.stringify([pluginId, name])) ? { set: true, owner: 'person' } : { set: false }
  }

  async value(pluginId: string, name: string): Promise<PluginSecretValue | null> {
    return this.#values.get(JSON.stringify([pluginId, name])) ?? null
  }
}
