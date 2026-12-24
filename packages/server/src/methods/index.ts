import { briefMethods } from './briefs.js'
import { computerMethods } from './computer.js'
import { simulatorMethods } from './simulator.js'
import { harnessDeskAccountMethods } from './account.js'
import { carryOnMethods } from './carry-on.js'
import { consentMethods } from './consent.js'
import { leadMethods } from './lead.js'
import { phoneMethods } from './phone.js'
import { assistantMethods } from './assistants.js'
import { phoneCardMethods } from './phone-cards.js'
import { phoneSignInMethods } from './phone-signin.js'
import { phoneWorkspaceMethods } from './phone-workspace.js'
import { screenMethods } from './screen.js'
import type { HostMethodName, HostParams, HostResult } from '@harnessdesk/protocol'

import { clientMethods } from './client.js'
import { accountMethods } from './accounts.js'
import { agentMethods } from './agents.js'
import { appMethods } from './app.js'
import { attachmentMethods } from './attachments.js'
import { authoringMethods } from './authoring.js'
import type { HostContext, HostMethodTable } from './context.js'
import { credentialMethods } from './credentials.js'
import { evidenceMethods } from './evidence.js'
import { findingMethods } from './findings.js'
import { provenanceMethods } from './provenance.js'
import { runRecordMethods } from './run-record.js'
import { flowMethods } from './flows.js'
import { goalMethods } from './goals.js'
import { gitMethods } from './git.js'
import { insightMethods } from './insight.js'
import { jobMethods } from './jobs.js'
import { intakeMethods } from './intake.js'
import { libraryMethods } from './library.js'
import { laneMethods } from './lanes.js'
import { memoryMethods } from './memory.js'
import { pluginMethods } from './plugins.js'
import { runtimeExtensionMethods } from './runtime-extensions.js'
import { runtimeMethods } from './runtimes.js'
import { storageMethods } from './storage.js'
import { historyMethods } from './history.js'
import { sessionMethods } from './sessions.js'
import { teamMethods } from './team.js'
import { terminalMethods } from './terminals.js'
import { turnMethods } from './turns.js'
import { usageMethods } from './usage.js'
import { workspaceMethods } from './workspace.js'
import { walkthroughMethods } from './walkthrough.js'
import { worktreeMethods } from './worktrees.js'

export type { HostContext, HostMethodTable, MethodHandler } from './context.js'
export { TERMINAL_CHIP } from './plugins.js'

/**
 * Every wire method, by domain.
 *
 * `wire.ts` declares a method; `wire-validators.ts` checks its params off the
 * socket; one module here answers it. Two checks hold the third step. Each
 * module `satisfies MethodsUnder<its prefixes>`, so a method declared under
 * `git/` and not handled fails to compile in `git.ts` — the file where the
 * handler belongs. And the assignment below is typed by every declared
 * method name, so nothing declared can be left out of the whole, and a
 * handler whose result disagrees with its declaration does not compile
 * either. Which module a method lives in follows its prefix, with two seams
 * named for what they are rather than for the prefix: `accounts` holds
 * `acp/*` — the ACP registry — the account/API-key verbs, and
 * `runtime/installs*`; `runtime-extensions` holds a runtime's own plugin, MCP
 * and import verbs; both name the prefixes they take, and `runtimes.ts`
 * leaves exactly those out. `runtime/installs*` is named on the wire for what
 * it is about — which copy of one runtime's CLI answers — and answered in
 * `accounts.ts` because both verbs are gated on the writable registry that
 * module owns, and both share its install scan with `acp/update`.
 */
export const hostMethods: HostMethodTable = {
  ...computerMethods,
  ...simulatorMethods,
  ...clientMethods,
  ...leadMethods,
  ...consentMethods,
  ...phoneMethods,
  ...assistantMethods,
  ...phoneCardMethods,
  ...phoneSignInMethods,
  ...phoneWorkspaceMethods,
  ...screenMethods,
  ...appMethods,
  ...runtimeMethods,
  ...runtimeExtensionMethods,
  ...accountMethods,
  ...harnessDeskAccountMethods,
  ...credentialMethods,
  ...usageMethods,
  ...carryOnMethods,
  ...insightMethods,
  ...libraryMethods,
  ...laneMethods,
  ...briefMethods,
  ...sessionMethods,
  ...historyMethods,
  ...storageMethods,
  ...turnMethods,
  ...workspaceMethods,
  ...terminalMethods,
  ...worktreeMethods,
  ...walkthroughMethods,
  ...teamMethods,
  ...flowMethods,
  ...authoringMethods,
  ...goalMethods,
  ...memoryMethods,
  ...agentMethods,
  ...attachmentMethods,
  ...evidenceMethods,
  ...findingMethods,
  ...intakeMethods,
  ...provenanceMethods,
  ...runRecordMethods,
  ...gitMethods,
  ...pluginMethods,
  ...jobMethods,
}

/**
 * The domain tables the assembled one was built from, for the test that
 * proves no method is answered twice — a spread cannot tell the compiler
 * that, so it is checked at run time, once.
 */
export const methodDomains: readonly Readonly<Partial<HostMethodTable>>[] = [
  assistantMethods,
  computerMethods,
  simulatorMethods,
  clientMethods,
  leadMethods,
  consentMethods,
  phoneMethods,
  phoneCardMethods,
  phoneSignInMethods,
  phoneWorkspaceMethods,
  screenMethods,
  appMethods,
  runtimeMethods,
  runtimeExtensionMethods,
  accountMethods,
  harnessDeskAccountMethods,
  credentialMethods,
  usageMethods,
  carryOnMethods,
  insightMethods,
  libraryMethods,
  laneMethods,
  briefMethods,
  sessionMethods,
  historyMethods,
  storageMethods,
  turnMethods,
  workspaceMethods,
  terminalMethods,
  worktreeMethods,
  walkthroughMethods,
  teamMethods,
  flowMethods,
  authoringMethods,
  goalMethods,
  memoryMethods,
  agentMethods,
  attachmentMethods,
  evidenceMethods,
  findingMethods,
  intakeMethods,
  provenanceMethods,
  runRecordMethods,
  gitMethods,
  pluginMethods,
  jobMethods,
]

/**
 * Answers one request. `params` has already been validated against the same
 * table the handler's type reads from, which is what lets the handler be
 * typed exactly. The lookup is by own property so a name that is not a method
 * — `constructor`, say — is refused rather than found on the prototype.
 */
export const dispatch = async <M extends HostMethodName>(
  ctx: HostContext,
  method: M,
  params: HostParams<M>,
): Promise<HostResult<M>> => {
  if (!Object.hasOwn(hostMethods, method)) throw new Error(`Unknown method ${JSON.stringify(method)}`)
  return hostMethods[method](ctx, params)
}
