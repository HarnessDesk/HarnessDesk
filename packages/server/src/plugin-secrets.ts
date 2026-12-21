import type { PluginSecretVault } from '@harnessdesk/cordis-host'

import type { CredentialBroker } from './credentials.js'

/**
 * The host's plugin-secret vault over the credential store.
 *
 * The signer in the extension plane asks this for a value when it builds a
 * request's header, and for the status a plugin may be told. It is the one
 * reader of `resolvePluginSecret`; nothing on the wire reaches it.
 */
export const pluginSecretVault = (
  credentials: () => CredentialBroker,
  leadName: () => Promise<string | null>,
): PluginSecretVault => ({
  status: (pluginId, name) => credentials().pluginSecretStatus(pluginId, name),
  value: (pluginId, name) => credentials().resolvePluginSecret(pluginId, name),
  leadName: () => leadName().catch(() => null),
})
