/** `@harnessdesk/server` — the loopback host. */

export { Host, type AccountFactory, type HostOptions } from './host.js'
export {
  AccountSlots,
  accountIdentity,
  codexPrimaryHome,
  linkHome,
  slotHasCredential,
  slotHome,
  type AccountSlot,
} from './accounts.js'
export { serve, type RunningServer, type ServeOptions } from './server.js'
export { SessionRegistry, type SessionRecord } from './registry.js'
export { StateStore, defaultStateDir, type AppState, type WorkspaceRecord } from './state.js'
export { ProposedApiSwitch } from './proposed-api.js'
export { PluginReloadSwitch } from './plugin-reload.js'
export { Logger, type LogLevel, type LogRecord, type LoggerOptions } from './log.js'
export { LocalFiles, asText, browseDirectories, confine, describeWorkspace, fuzzyScore, searchFiles } from './workspace.js'
export * as git from './git.js'
export * as worktree from './worktree.js'
export { createDefaultHost, loadBuiltinPlugins } from './bootstrap.js'
export { acquireDeskWriter } from './goals/writer-lease.js'
export { PRODUCTION_CLOUD_URL, STAGING_CLOUD_URL, accountCloudUrl, accountStayCloudUrl } from './cloud-origin.js'
export { recordCrash } from './crash.js'
export { TEMPLATE_BRIDGES, packagedPath } from './agent-registry.js'
export { loginShellPath } from './installs/shell-path.js'
export { AcpRegistry, ACP_REGISTRY_URL, registryPlatform, type AcpRegistryOptions } from './acp-registry.js'
export { UpdateChecker, isNewer, upgradeCommand, type UpdateCheckerOptions } from './updates.js'
export type { ExtensionHost, ModelRouteRecord } from './host.js'
export { hostMethods, type HostContext, type HostMethodTable, type MethodHandler } from './methods/index.js'
export { CatalogRefresher, DEFAULT_REFRESH_INTERVAL_MS, type CatalogRefresherOptions, type RefreshResult } from './catalog-refresher.js'
export { startPhoneLink, type RunningPhoneLink } from './phone-link.js'
export { openClientDoor, type ClientDoor, type ClientDoorOptions } from './client-door.js'
export { LeadFileJournal, openLeadFileJournal, type LeadJournalReport } from './lead/journal.js'

export { PROTOCOL_VERSION, sessionLabel } from '@harnessdesk/protocol'
