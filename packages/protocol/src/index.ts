/**
 * `@harnessdesk/protocol` — the runtime-agnostic vocabulary.
 *
 * Everything above the adapter layer speaks only these types. If a Codex, Claude,
 * or Gemini identifier appears in a signature here, the layering has been broken.
 */

export * from './errors.js'
export * from './ids.js'
export * from './browser-profile.js'
export * from './browser-page-size.js'
export * from './browser-access.js'
export * from './items.js'
export * from './plan.js'
export * from './tasks.js'
export * from './server-output.js'
export * from './user-context.js'
export * from './session.js'
export * from './session-label.js'
export * from './loadout.js'
export * from './repo-key.js'
export * from './lane-environment.js'
export * from './usage.js'
export * from './usage-burn.js'
export * from './options.js'
export * from './approval.js'
export * from './events.js'
export * from './runtime.js'
export * from './wire.js'
export * from './validate.js'
export * from './wire-validators.js'
export * from './capability.js'
export * from './editor.js'
export * from './team.js'
export * from './goal.js'
export * from './board-facts.js'
export * from './evidence-status.js'
export * from './flow-waits.js'
export * from './flow.js'
export * from './flow-policy.js'
export * from './flow-follow.js'
export * from './evidence.js'
export * from './findings.js'
export * from './ceiling.js'
export * from './grant.js'
export * from './desk-tool-ceilings.js'
export * from './git-hardening.js'
export * from './provenance.js'
export * from './agent.js'
export * from './attachments.js'
export * from './memory.js'
export * from './context-envelope.js'
export * from './escapes.js'
export * from './library.js'
export * from './reduce.js'
export * from './notice-turn.js'
export * from './plugin-permissions.js'
export * from './insight.js'
export * from './intake.js'
export * from './question-wait.js'
export * from './archive-worktree.js'
export * from './carry-on.js'
export * from './turn-stop.js'
export * from './limit-reset.js'
export * from './authoring.js'
export * from './client-surface.js'
export * from './lead.js'
export * from './lead-recovery.js'
export * from './phone.js'
export * from './screen.js'
export {
  bareToolName, toolWords, wireNameOf, toolSentences, isPlanTool, toolSentence,
  shortestUniquePathLabels, toolsOfPlugin, BOARD_TOOL_PHRASES, boardToolPhrase,
  shellCommandOf as shellCommandLineOf, type ToolSentenceDetail,
} from './tool-names.js'
export * from './tool-activity.js'

export { parseSeat, seatSpec } from './flow-seat.js'

export * from './notices.js'

export { sessionIndexCursorOf, sessionIndexCompare } from './session-index-cursor.js'

export type * from './forge.js'
export * from './git-steer.js'
export * from './merge-branch.js'

export * from './goal-worker-approval.js'
export * from './digest.js'

export * from './lead-stage.js'

export type * from './ios.js'
export { IOS_TAP_SEQUENCE, SIMULATOR_UDID } from './ios.js'

export * from './canonical-transcript.js'

export * from './pending-transcript.js'

export * from './forge-threads.js'
export * from './pacing.js'
export * from './lead-work.js'
export * from './lead-presence.js'
export * from './lead-inbox.js'
export * from './lead-autonomy.js'
export * from './lead-memory.js'
export * from './lead-steps.js'
export * from './usage-projection.js'
export * from './elapsed.js'
export * from './countdown.js'
export * from './lead-named-work.js'
export * from './lead-work-waiting.js'
export * from './brands.js'

export type { DeskFeature, DeskFeatureProblem, DeskFeatureState } from './features.js'

export * from './account-identity.js'
export type * from './computer.js'

export { assessCheckRuns as assessLandingChecks, hasLandingCITier, isHarnessDeskRepository, isReleaseLanding, requiresFullLandingCI, type LandingCheckRun } from './landing-ci.js'
export * from './tool-result.js'
export * from './turn-receipt.js'
export { terminalText } from './terminal-text.js'
