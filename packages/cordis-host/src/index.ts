/**
 * `@harnessdesk/cordis-host` — the extension kernel.
 *
 * Wraps the real `@deepseek-ai/cordis` and exposes it as a `CapabilityRegistry`.
 * Nothing above this package imports Cordis, exactly as nothing above
 * `adapter-codex` imports Codex.
 */

export type { PreparedSignIn } from './browser-sign-in.js'
export type { PictureEngine, Comparison } from './pictures.js'
export type { ServerEngine, ServerRequest } from './servers.js'
export { ArtifactStore, artifactKindOf, artifactMimeType, readRetention, type ArtifactPutRequest } from './artifact-store.js'
export { PluginStore, PLUGIN_STORE_LIMITS, STORE_PROPOSAL, clearPluginStore, pluginStoreHolds, setPluginStore, type PluginStoreOptions, type StoreApi } from './plugin-store.js'
export { FILES_PROPOSAL, type FilesApi } from './files.js'
export { BINARY_BYTES_LIMIT, BINARY_PROPOSAL, type BinaryApi, type BinaryRequestInit, type BinaryResponse } from './binary.js'
export type { ProgramOutput, ProgramStream } from './program-output.js'
export { PROGRAMS_PROPOSAL, type ProgramRunOptions, type ProgramsApi } from './programs.js'
export { FLOWS_PROPOSAL, PLUGIN_FLOW_LIMIT, isPluginFlowId, isPluginFlowSource, type FlowsApi } from './flows.js'
export { JobBoard, RESTARTED_WHILE_QUEUED, RESTARTED_WHILE_RUNNING, SHUT_DOWN_WHILE_RUNNING, type JobRun, type JobRunner, type JobStart, type JobStopper, type LogRead, type ReaderLogRead } from './job-board.js'
export {
  ARTIFACT_BYTES_LIMIT,
  ARTIFACTS_PROPOSAL,
  JOBS_PROPOSAL,
  JOB_WAIT_LIMIT_MS,
  PluginWorkHost,
  jobWaitMs,
  artifactForAgent,
  jobForAgent,
  JOB_PROJECT_MOVED,
  JOB_PROJECT_OPENED,
  pluginIdOf,
  assertCommandFolder,
  commandJobScope,
  keepsFolder,
  sameJobProject,
  type ArtifactPut,
  type ArtifactPutSpec,
  type ArtifactsApi,
  type JobsApi,
  type ArtifactRange,
  type JobHandle,
  type JobKindSpec,
  type JobRunRequest,
  type JobStartRequest,
  type AgentJobRead,
  type AgentJobStatus,
  type PluginRef,
  type PluginWork,
} from './jobs.js'
export { ExtensionKernel, failureText, hookFailureReason, mergePermissions, type HarnessPlugin, type KernelLogger, type KernelOptions, type PluginAppManifest, type PluginManifest } from './kernel.js'
export { MAX_HOOK_TIMEOUT_MS } from './services.js'
export { PermissionDenied, PermissionGate, hostAllowed, pathWithin } from './permissions.js'
export { appStoreConnectJwt, describeSecret, readHttpAuth, readSecret, SECRETS_PROPOSAL, setPluginSecretVault, setTokenEndpointPolicy, type HttpAuth, type PluginSecretDescription, type PluginSecretVault, type SecretsApi, type SecretsOwner } from './secrets.js'
export { ContributionStore, type DeskHookInvocation } from './store.js'
export { DESK_TOOL_INSPECTION } from '@harnessdesk/protocol'
export { admissionOf, admittedScope, admitToolWorkspace, canonicalRoot, canonicalScopeQuery, TOOL_CHECKOUT_CHANGED, toolWorkspaceFor, withToolWorkspace } from './workspace-scope.js'
export {
  MANIFEST_FILENAME,
  ManifestError,
  describePermissions,
  isPluginId,
  manifestActionsProblem,
  parseManifest,
  readPermissions,
  type PluginPackage,
} from './manifest.js'
export { PLUGIN_API_VERSION, pluginApiMismatch, pluginApiRangeProblem } from './plugin-api.js'
export { harnessServices } from './context-members.js'
export {
  defineProposal,
  proposal,
  proposals,
  proposalsRefusedSentence,
  type Proposal,
  type ProposalScope,
  type ProposedApis,
} from './proposals.js'
export type { PluginManifestFile, PluginManifestPermissions, PluginManifestSecret } from './manifest-file.js'
export {
  InstallError,
  install,
  inspect,
  escapingLink,
  FolderMovedError,
  folderFingerprint,
  installedFrom,
  listInstalled,
  loadInstalled,
  npmPackResult,
  pluginsRoot,
  readDeclaredScreen,
  readInstalledManifest,
  redactCredentials,
  sanitise,
  stageReload,
  uninstall,
  type InspectedPackage,
  type StagedReload,
  type InstalledManifest,
  type InstalledPlugin,
} from './installer.js'
export {
  copyOnDisk,
  previousCopy,
  readInstallRecord,
  recordedSource,
  readInstalledForReview,
  recordedIndex,
  rollback,
  type InstallOptions,
  type SwapFs,
} from './installer.js'
export { GitSourceError, fetchGitSource, listRemoteTags, parseTags } from './git-source.js'
export { packageDigest } from './package-digest.js'
export { checkInstalled, checkUpdates, grantChanges, updateReview, type InstalledForCheck, type UpdateSources } from './plugin-updates.js'
export { PluginIndexError, checkIndexUrl, fetchPluginIndex, parsePluginIndex } from './plugin-index.js'
export {
  agreedCopy, ConsentRecord, consentPath, coversCopy, manifestDigest, rolledBack,
  type AgreedCall, type ConsentBinding, type ConsentCheck, type ConsentEntry, type PluginCopy,
} from './plugin-consent.js'
export { parseVersion, satisfiesRange, versionRangeProblem } from './version-range.js'
export { checkConfig, type ConfigCheck } from './config-schema.js'
export {
  machineMeetsRequirements,
  machineRequirementsProblem,
  readRequirements,
  requirementsRefusal,
  thisMachine,
  type MachineFacts,
} from './requirements.js'
export {
  forgetProjectPluginReads,
  pinProjectPlugin,
  projectConfig,
  projectDigest,
  projectInstallRefusal,
  projectRefusal,
  readProjectPlugins,
  refusalSentence,
  resolveFrom,
  standProjectPlugin,
  standProjectPlugins,
  type InstalledPluginFacts,
  type ProjectPin,
  type ProjectPluginEntry,
  type ProjectPluginsRead,
} from './project-plugins.js'
export { setProjectConfigEngine, type ConfigApi, type ProjectConfigEngine } from './config.js'
export type { HarnessContext, HarnessPluginModule } from './context.js'
export { ALL_PERMISSIONS, NoPlace, type WorkspaceState } from './runtime.js'
export type {
  CommandSpec,
  ContextSpec,
  HookSpec,
  ToolSpec,
  UiSpec,
} from './services.js'
export { callingPlugin, pluginCallNow, resumePluginCall, withCallingPlugin, type PluginCaller, type PluginCallNow } from './calling-plugin.js'
export {
  assertNamesPlugin, boundPluginAnswer, CALLER_GONE_REFUSAL, CALLS_AT_ONCE_REFUSAL, CALLS_IN_ALL_REFUSAL, cleanPluginCall, namesPluginCall, NO_PLUGIN_CALLS_REFUSAL, notNamedRefusal,
  OUTSIDE_TOOL_CALL_REFUSAL, PLUGINS_PROPOSAL, pluginSourceKey, THIRD_PLUGIN_REFUSAL,
  type PluginCallEngine, type PluginCallRequest, type PluginCallStatus, type PluginsApi, type RawPluginCall,
} from './plugin-calls.js'
export { cleanNote, type NotifyApi, type PluginNote, type PluginNoteResult, type PluginNotes } from './notify.js'
export { PANEL_BLOCKS, type PanelBlock, type PanelBlocks, type PanelButton, type PanelChart, type PanelListItem, type PanelMedia, type PanelProgress, type PanelTable, type PanelTableColumn } from './blocks.js'
export {
  setCapabilityBroker,
  type CapabilityBroker,
  type CapabilityRequest,
  type HttpRequestInit,
  type HttpResponse,
  type ShellHost,
  type ShellResult,
} from './capabilities.js'
export { capabilityWorkMs, PluginCapabilityHost, readCapabilityRequest, type CapabilityLease } from './capability-host.js'
export {
  BrowserService,
  browserSettings,
  installedBrowsers,
  KEY_NAMES,
  namedKey,
  setBrowserEngine,
  setSystemHandOff,
  setBrowserFiles,
  pdfName,
  type BrowserFiles,
  placedBrowserEngine,
  handPageToSystem,
  setBrowserSettings,
  setBrowserAccess,
  browserAccess,
  admitBrowserRequests,
  browserCdpAccess,
  browserFramedRequests,
  browserHistoryAddress,
  browserPageAddress,
  browserSiteEvents,
  browserWholeAddress,
  currentDocumentEvents,
  PAGE_KEPT_MOVING,
  type BrowserAccess,
  type BrowserAccessRequest,
  type BrowserEngine,
  type BrowserPage,
  type BrowserPlacement,
  type BrowserSettings,
  type CdpEvent,
  type CdpSender,
  type ConsoleEntry,
  type EmulateOptions,
  type EmulateResult,
  type NetworkEntry,
  type PointerOptions,
  type PointerTarget,
  type ReadPageOptions,
  type ScreenshotOptions,
  type WaitOptions,
} from './browser.js'
export { EditorService, setEditorEngine, type EditorEngine } from './editor.js'
export { readRunRecord, RUN_RECORD_NO_PROJECT, RUN_RECORD_PROPOSAL, RUN_RECORD_UNAVAILABLE, setRunRecordEngine, type RunRecordApi, type RunRecordEngine } from './run-record.js'
export { APP_MESSAGE_LIMIT, answerAppCall, asAppJson, assertAppEventFits, createAppApi, isAppName, namesAppProposal, screenWithoutProposalSentence, setAppEngine, type AppApi, type AppCall, type AppEngine, type AppHandler, type AppJson } from './app.js'
export { TeamService, setTeamEngine, type TeamEngine, type TeamScope } from './team.js'
export { assertScreenCommand, CommandConsent, commandTargetIn, type CommandConsentPorts, type CommandHost, type CommandPress, type CommandTarget } from './command-consent.js'
export { setHttpTransport, type HttpTransport } from './http-transport.js'
export { AgentsService, setAgentsEngine, type AgentsEngine, type AgentsScope, type AskAnswer, type AskInput } from './agents.js'
export {
  answerConsentRequest,
  askedByPlugin,
  cleanConsentRequest,
  cleanConsentSpend,
  CONSENT_MISSING,
  CONSENT_NOT_RECORDED,
  CONSENT_TOKEN_TTL_MS,
  CONSENT_WITHDRAWN,
  ConsentLedger,
  consentLedger,
  consentPort,
  consentRequestDigest,
  decideConsent,
  runningToolCall,
  setConsentEngine,
  setConsentPort,
  spendConsentToken,
  takeUpstreamConsent,
  toolCallSignal,
  toolCallWaiting,
  toolConsentQuestion,
  toolIsGated,
  upstreamFrom,
  withConsentToken,
  withToolCall,
  withToolCallSignal,
  withUpstreamConsent,
  type ConsentAnswer,
  type ConsentApi,
  type ConsentEngine,
  type ConsentGrant,
  type ConsentOwner,
  type ConsentPort,
  type ConsentQuestion,
  type ConsentRequest,
  type ConsentResponse,
  type ConsentSpend,
  type ConsentSpendCheck,
  type ConsentSpendRequest,
  type ConsentVerdict,
  type ToolCallLife,
  type ToolConsent,
  type UpstreamConsent,
} from './consent.js'
export {
  BROWSER_UNOWNED,
  BrowserInvocations,
  BrowserScopes,
  browserPartition,
  currentBrowserIdentity,
  currentInvocationSignal,
  runBrowserInvocation,
  withBrowserIdentity,
  type BrowserCaller,
  type BrowserIdentity,
} from './browser-scopes.js'
export { validateForgeArgs, type ForgeVerb, type ForgeAssociatedPullRequest, type ForgePush, type ForgeCreate, type ForgeUpdate, type ForgeMerge, type ForgeReview, type ForgeComment, type ForgeRecordQuery, type ForgeAttribute, type ForgeRequester, type ForgeGitEntry, type ForgeWriteResult, type ForgeThreadsQuery, type ForgeReviewThreads, type ForgeThreadSettle, type ForgeThreadSettled, FORGE_READS, ForgeService, setForgeEngine, type ForgeEngine, type ForgeIdentity, type ForgeScope, type ForgeSeat } from './forge.js'
export { IosService, type SimDevice } from './ios.js'
export type { IosAction, IosAppearance, IosCapability, IosFrame, IosKey, IosOrientation, IosSetup, PixelPoint, TimedPoint } from './ios-types.js'
export { AndroidService, type AndroidAction, type AndroidDevice } from './android.js'

export { IosEngine, IosStaleFrameError } from './ios-engine.js'
export { iosPlatformProblem } from './ios-environment.js'
export { validateIosAction, iosActionWorkMs, iosInteractionTimeoutMs } from './ios-validation.js'
export { iosCallTimeoutMs, iosReplyTimeoutMs } from './ios-deadlines.js'
export { currentIosInvocation, withIosScope, withIosInvocation, withIosInputSignal } from './ios-invocation.js'
export { ComputerService } from './computer.js'
export { ComputerEngine, ComputerBusyError, computerNeverAllowed, validateComputerAction, type ComputerEngineDependencies, type ComputerApproval, type ComputerControl } from './computer-engine.js'
export { ComputerHelper, computerPlatformProblem, macControlExecutable, type ComputerHelperTransport } from './computer-helper.js'
export { ScreenHelperError, ScreenRecordReader, ScreenStream, ScreenStreams, SCREEN_RECORD_MAX, screenOpTimeoutMs, type ScreenStreamHandlers, type ScreenStreamsOptions } from './screen-streams.js'
export { COMPUTER_APPROVAL_MS, computerCallTimeoutMs, computerReplyTimeoutMs } from './computer-deadlines.js'
export { withComputerInvocation, currentComputerInvocation, type ComputerInvocation } from './computer-invocation.js'
export type { ComputerAction, ComputerApp, ComputerCapability, ComputerFrame, ComputerModifier, ComputerPermission, ComputerPermissions, ComputerSettings, ComputerState, ComputerTier } from '@harnessdesk/protocol'

export { withComputerRemoteInvocations, withComputerCaller, currentComputerRemoteInvocation, withComputerInputSignal, currentComputerInputSignal } from './computer-invocation.js'
