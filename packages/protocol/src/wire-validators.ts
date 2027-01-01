import { readFlowHostRole } from './flow-steps.js'
import { BACKUP_CHUNK_CHARS } from './backup-transfer.js'
import { WRITER_FEEDBACK_LIMIT } from './team.js'
import { signInSite } from './browser-access.js'
import { PLUGIN_SECRET_NAME, readPluginSecretValue, type PluginSecretValue } from './plugin-secrets.js'
import { PHONE_DAILY_STARTS_MAX, PHONE_FLOW_GOAL_CHARS, PHONE_START_KEY, validPhonePhotos } from './phone.js'
import { PHONE_CARD_BUTTON, PHONE_CARD_MEDIA_PIECE_BYTES, PHONE_CARD_NAME } from './phone-cards.js'
import { PHONE_SIGN_IN_CODE_LIMIT } from './phone-signin.js'
import { sendAtProblem } from './session.js'
import { LEAD_STAGES } from './lead-stage.js'
import { SIMULATOR_UDID } from './ios.js'
import { parseLeadApprovalRevoke, parseLeadRepeatControl, parseLeadBudgetRaise, parseLeadSpendLimitSet, parseLeadActionInput, parseLeadCardDecision, parseLeadEmpty, parseLeadResume, parseLeadSettingsUpdate, parseLeadSteerInput, parseLeadScheduleUpdate, parseLeadMemoryUpdate, parseLeadThreadSend, parseLeadWaitingChange } from './lead.js'
import { AGENT_DESCRIPTION_LIMIT, AGENT_NAME_LIMIT, SEAT_PREFERENCE_LIMIT } from './agent.js'
import { AUTHORING_AGENT_LIMIT, SHAPE_LAYOUT_SIZE_LIMIT, type AgentFieldEdit, type AuthoringTarget, type StartContext, type WritableAuthoringTarget } from './authoring.js'
import { TYPED_ANSWER_MAX, TYPED_ANSWERS_MAX, type ApprovalDecision } from './approval.js'
import type { FindingDecisionAction, FindingPublishAction } from './findings.js'
import { lanePreferences } from './goal.js'
import { TRIGGER_DAILY_USD_MAX, TRIGGER_ID } from './intake.js'
import type { TriggerBudget, TriggerCommentFrom, TriggerDefinition, TriggerField, TriggerOn, TriggerSource } from './intake.js'
import { QUESTION_WAIT_PREFERENCE, QUESTION_WAITS } from './question-wait.js'
import { JOB_WAKE_PREFERENCE } from './job-notices.js'
import { NAME_CHATS_PREFERENCE } from './chat-naming.js'
import { INDEPENDENT_AGENTS_PREFERENCE } from './independent-agents.js'
import { ARCHIVE_WORKTREE_MODES, ARCHIVE_WORKTREE_PREFERENCE } from './archive-worktree.js'
import { CARRY_ON_CHOICES, CARRY_ON_DECISIONS, CARRY_ON_PREFERENCE, type CarryOnDecision } from './carry-on.js'
import { CEILING_LEVELS } from './ceiling.js'
import { parseGrant, type CapabilityGrant } from './grant.js'
import { INSIGHT_GOALS_LIMIT } from './insight.js'
import { ASSISTANT_PERMISSIONS, ASSISTANT_WAIT_MAX_MS, type AssistantPermission } from './assistants.js'
import { MCP_DAILY_STARTS_MAX } from './client-surface.js'
import { PLUGIN_RELOAD_PREFERENCE, PROPOSED_API_PREFERENCE } from './capability.js'
import { PLUGIN_INDEX_PREFERENCE, isFullCommit, isPackageDigest } from './plugin-updates.js'
import type {
  ClientToHost,
  GitWorktreeCheckout,
  HostMethodName,
  HostParams,
  WireError,
  WireNotification,
  WireRequest,
} from './wire.js'
import {
  arrayOf,
  isBoolean,
  isNumber,
  isObject,
  isString,
  isUnknown,
  literalUnion,
  optional,
  optionalNullable,
  recordOf,
  shape,
  taggedUnion,
  ValidationError,
  type Validator,
} from './validate.js'
import type { EditorEvent } from './editor.js'
import type { FlowPermission, FlowSeat, FlowThen } from './flow.js'
import { flowSeatValidator } from './flow-seat.js'
import type { FlowAgentRole, FlowEvidenceGuard, FlowPolicy, FlowPolicyRole, FlowPolicyRule } from './flow-policy.js'
import type { UserContent } from './items.js'
import type { FailedStart } from './failed-start.js'
import type { LibraryIntent, LibraryPlannedOp } from './library.js'
import { runtimeId, type RuntimeId, type SessionId } from './ids.js'
import type { ReviewRequest } from './runtime.js'
import { parseLeadWorkApprove, parseLeadWorkCheck, parseLeadWorkClose, parseLeadWorkJudge, parseLeadWorkList, parseLeadWorkNote, parseLeadWorkRead, parseLeadReminderSet, parseLeadReminderCancel } from './lead-work.js'
import { parseLeadProofAsks } from './lead-proof.js'
import { parseLeadAgentAwaySet, parseLeadAgentChoose } from './lead-agent.js'
import { parseLeadAutonomySet, parseLeadDeadlineSet, parseLeadRulesUpdate } from './lead-autonomy.js'
import { parseLeadAutonomyPropose, parseLeadRulesPropose, parseLeadSettingsDecide } from './lead-autonomy.js'
import { parseLeadBriefUpdate, parseLeadDeviceRef, parseLeadPresenceDismiss, parseLeadPresenceRead } from './lead-presence.js'
import { SCREEN_LIMITS, type ScreenInput, type ScreenModifier, type ScreenOpen, type ScreenRegion, type ScreenStartParams, type ScreenViewport } from './screen.js'
import { parseLeadMemoryChange, parseLeadMemoryProposal, parseLeadMemorySearch } from './lead-memory.js'
import { parsePendingConsentRead, parsePendingConsentAnswer, parseConsentPolicyDecline, parseConsentPolicyPropose, parseConsentPolicyRead, parseConsentPolicySet } from './plugin-actions.js'
import { parseRunRecordQuery, type RunRecordQuery } from './run-record.js'

/**
 * Validators for messages the host accepts from a renderer.
 *
 * The host trusts nothing off the socket: even though the renderer is our own
 * code, the socket is a loopback port that other local processes can reach.
 */

/** A time to send a queued message at: in the future (allowing a little clock slack), at most a week out. */
const queueSendAt: Validator<number> = (value, path = '') => {
  const at = isNumber(value, path)
  const problem = sendAtProblem(at, Date.now())
  if (problem) throw new ValidationError(path, problem)
  return at
}

/** A package digest as `plugin/inspect` reports one: `sha256:` and 64 lowercase hex digits. */
const packageDigestField: Validator<string> = (value, path = '') => {
  const digest = isString(value, path)
  if (!isPackageDigest(digest)) throw new ValidationError(path, 'expected sha256: and 64 lowercase hex digits')
  return digest
}

/** A git source is held to a full commit SHA. */
const pluginGitCommitField: Validator<string> = (value, path = '') => {
  const commit = isString(value, path)
  if (!isFullCommit(commit)) throw new ValidationError(path, 'expected a full git commit SHA')
  return commit
}

/** A flag that is either set or absent: `true`, never `false`. */
const onlyTrue: Validator<true> = (value, path = '') => {
  if (value !== true) throw new ValidationError(path, `expected true, got ${JSON.stringify(value)}`)
  return true
}

/** Exact native application identities; these are never shell text or launch paths. */
const simulatorUdid: Validator<string> = (value, path = '') => {
  const id = isString(value, path)
  if (!SIMULATOR_UDID.test(id)) throw new ValidationError(path, 'expected an exact Simulator device UUID')
  return id
}
const nullableSimulatorUdid: Validator<string | null> = (value, path) => value === null ? null : simulatorUdid(value, path)

const computerBundleId: Validator<string> = (value, path = '') => {
  const id = isString(value, path)
  if (id.length > 255 || !/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(id)) throw new ValidationError(path, 'expected an app bundle id')
  return id
}
const computerApps: Validator<readonly string[]> = (value, path = '') => {
  const apps = arrayOf(computerBundleId)(value, path)
  if (apps.length > 256) throw new ValidationError(path, 'expected at most 256 apps')
  return apps
}

const projectCommand: Validator<string | null> = (value, path = '') => {
  const command = nullableString(value, path)
  if (command !== null && (command.length > 16_384 || command.includes('\0'))) throw new ValidationError(path, 'a command of at most 16384 characters without NUL')
  return command
}

const storageAge: Validator<30 | 60 | 90> = (value, path = '') => {
  if (value === 30 || value === 60 || value === 90) return value
  throw new ValidationError(path, 'expected 30, 60 or 90 days')
}

const nonNegativeSafeInteger: Validator<number> = (value, path = '') => {
  const number = isNumber(value, path)
  if (!Number.isSafeInteger(number) || number < 0) {
    throw new ValidationError(path, 'expected a non-negative safe integer')
  }
  return number
}

const phoneImages: Validator<string[]> = (value, path = '') => {
  const images = arrayOf(isString)(value, path)
  if (!validPhonePhotos(images))
    throw new ValidationError(path, 'expected up to four small JPEG images')
  return [...images]
}

const phoneText = (max: number): Validator<string> => (value, path = '') => {
  const text = isString(value, path)
  if (!text.trim() || text.length > max) throw new ValidationError(path, `expected non-empty text up to ${max} characters`)
  return text
}

/** A phone start's permission picks: at most eight option ids, each set to one listed choice's value. */
const phonePermissionPicks: Validator<Record<string, string>> = (value, path = '') => {
  // Read the keys as sent: a `__proto__` key would otherwise vanish on the way into a plain object rather than be refused.
  const sent = value !== null && typeof value === 'object' && !Array.isArray(value) ? Object.keys(value) : []
  if (sent.some(id => id === '__proto__' || id === 'constructor' || id === 'prototype')) throw new ValidationError(path, 'expected permission control ids')
  const picks = recordOf(phoneText(120))(value, path)
  const ids = Object.keys(picks)
  if (ids.length > 8 || ids.some(id => !id.trim() || id.length > 120)) throw new ValidationError(path, 'expected at most 8 permission choices')
  return picks
}

const phonePageLimit: Validator<number> = (value, path = '') => {
  const limit = isNumber(value, path)
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new ValidationError(path, 'expected an integer from 1 to 100')
  return limit
}

const phoneSearchVersion: Validator<1> = (value, path = '') => {
  if (value !== 1) throw new ValidationError(path, 'expected 1')
  return 1
}

/** What a phone looks for in its conversations' words: 2 to 120 characters once trimmed, trimmed as it arrives. */
const phoneSearchQuery: Validator<string> = (value, path = '') => {
  const query = isString(value, path).trim()
  if ([...query].length < 2 || [...query].length > 120) throw new ValidationError(path, 'expected 2 to 120 characters')
  return query
}

const phoneSearchLimit: Validator<number> = (value, path = '') => {
  const limit = isNumber(value, path)
  if (!Number.isInteger(limit) || limit < 1) throw new ValidationError(path, 'expected a positive integer')
  // The desk caps what a phone may ask for; asking for more is not an error.
  return Math.min(limit, 50)
}

/** A start's key, as the phone made it: a UUID fits. */
const phoneStartKey: Validator<string> = (value, path = '') => {
  const key = isString(value, path)
  if (!PHONE_START_KEY.test(key)) throw new ValidationError(path, 'expected a key of 8 to 64 letters, digits, dots, colons, dashes or underscores')
  return key
}

/** A Flow start's goal: what the Run carries as its sentence, held to the window's own bound. */
const phoneFlowGoal: Validator<string> = (value, path = '') => {
  const goal = isString(value, path).trim()
  if (!goal || goal.length > PHONE_FLOW_GOAL_CHARS) throw new ValidationError(path, `expected non-empty text up to ${PHONE_FLOW_GOAL_CHARS} characters`)
  return goal
}

const phoneDailyStarts: Validator<number> = (value, path = '') => {
  const number = isNumber(value, path)
  if (!Number.isSafeInteger(number) || number < 1 || number > PHONE_DAILY_STARTS_MAX) throw new ValidationError(path, `expected a whole number from 1 to ${PHONE_DAILY_STARTS_MAX}`)
  return number
}

/** Phone controls accept only choices that the surface actually exposes. */
const phoneShape = <T extends Record<string, unknown>>(fields: { [K in keyof T]: Validator<T[K]> }): Validator<T> => (value, path = '') => {
  const source = isObject(value, path)
  for (const key of Object.keys(source)) if (!Object.hasOwn(fields, key)) throw new ValidationError(path, 'unexpected phone control field')
  return shape(fields)(source, path)
}

export const userContentValidator: Validator<UserContent> = taggedUnion('type', {
  text: shape({
    type: literalUnion('text'),
    text: isString,
    deskContext: optional(shape({ prefixLength: nonNegativeSafeInteger })),
    spans: optional(
      arrayOf(
        shape({
          start: isNumber,
          end: isNumber,
          kind: literalUnion('mention', 'skill', 'file'),
          label: isString,
          path: optional(isString),
        }),
      ),
    ),
  }) as Validator<UserContent>,
  image: shape({
    type: literalUnion('image'),
    url: isString,
    name: optional(isString),
    detail: optional(literalUnion('low', 'high', 'auto')),
  }) as Validator<UserContent>,
  localImage: shape({
    type: literalUnion('localImage'),
    path: isString,
    detail: optional(literalUnion('low', 'high', 'auto')),
  }) as Validator<UserContent>,
  skill: shape({
    type: literalUnion('skill'),
    name: isString,
    path: isString,
  }) as Validator<UserContent>,
  mention: shape({
    type: literalUnion('mention'),
    name: isString,
    path: isString,
  }) as Validator<UserContent>,
})

export const isFailedStartId = (id: string): boolean => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)
const failedStartId: Validator<string> = (value, path = '') => {
  const id = isString(value, path)
  if (!isFailedStartId(id)) throw new ValidationError(path, 'expected a first message ID')
  return id
}
const stringOrNull: Validator<string | null> = (value, path) => value === null ? null : isString(value, path)
const optionValueValidator: Validator<string | boolean> = (value, path = '') =>
  typeof value === 'string' || typeof value === 'boolean'
    ? value
    : (() => {
        throw new ValidationError(path, `expected string or boolean, got ${typeof value}`)
      })()

export const failedStartValidator = shape({
  id: failedStartId,
  text: isString,
  input: arrayOf(userContentValidator),
  place: shape({ cwd: stringOrNull, worktree: optional(isString), base: optional(isString),
    fromDefault: optional(isBoolean), isolated: optional(isBoolean), testCommit: optional(isString),
    whole: optional((value: unknown, path?: string) => literalTrue(value, path)) }),
  runtime: optional(isString),
  routeId: stringOrNull,
  approvals: optional(shape({ runtime: isString, value: literalUnion('ask', 'allow') })),
  carried: optional(shape({ runtime: isString, values: recordOf(isString) })),
  values: optional(recordOf(optionValueValidator)),
  sendAt: optional(isNumber),
  session: optional(isString),
  delivery: optional(literalUnion('ready', 'unconfirmed')),
  project: optional(isString),
  detail: isString,
  needs: optional(literalUnion('picture', 'place', 'chat')),
}) as Validator<FailedStart>

const nonEmptyUserContent: Validator<UserContent[]> = (value, path = '') => {
  const input = arrayOf(userContentValidator)(value, path)
  if (!input.some((part) => part.type !== 'text' || part.text.trim().length > 0)) {
    throw new ValidationError(path, 'expected at least one non-empty content item')
  }
  return input
}

const delivery = optional(literalUnion('inline', 'detached'))
const reviewRequestValidator: Validator<ReviewRequest> = taggedUnion('type', {
  uncommitted: shape({ type: literalUnion('uncommitted'), delivery }) as Validator<ReviewRequest>,
  baseBranch: shape({ type: literalUnion('baseBranch'), branch: isString, delivery }) as Validator<ReviewRequest>,
  commit: shape({ type: literalUnion('commit'), sha: isString, delivery }) as Validator<ReviewRequest>,
  custom: shape({ type: literalUnion('custom'), instructions: isString, delivery }) as Validator<ReviewRequest>,
})

/**
 * Typed answers, keyed by question id: strings only, each within
 * `TYPED_ANSWER_MAX`, and at most `TYPED_ANSWERS_MAX` of them. A blank one is
 * no answer and is dropped, so an adapter never hands an agent an empty
 * string as if it had been typed. Whether each id names a question that takes
 * a typed answer is the host's to check, against the question it holds.
 */
const typedAnswers: Validator<Record<string, string>> = (value, path = '') => {
  const source = isObject(value, path)
  const entries = Object.entries(source)
  if (entries.length > TYPED_ANSWERS_MAX) throw new ValidationError(path, `expected at most ${TYPED_ANSWERS_MAX} typed answers, got ${entries.length}`)
  const out: Record<string, string> = {}
  for (const [key, entry] of entries) {
    if (key === '') throw new ValidationError(path, 'expected a question id')
    const text = isString(entry, `${path}.${key}`)
    if (text.length > TYPED_ANSWER_MAX) throw new ValidationError(`${path}.${key}`, `expected at most ${TYPED_ANSWER_MAX} characters, got ${text.length}`)
    if (text.trim() !== '') out[key] = text
  }
  return out
}

export const approvalDecisionValidator: Validator<ApprovalDecision> = taggedUnion('type', {
  option: shape({ type: literalUnion('option'), optionId: isString }) as Validator<ApprovalDecision>,
  answers: shape({
    type: literalUnion('answers'),
    answers: ((value: unknown, path = '') => {
      const source = isObject(value, path)
      const out: Record<string, string[]> = {}
      for (const [key, entry] of Object.entries(source)) {
        out[key] = arrayOf(isString)(entry, `${path}.${key}`)
      }
      return out
    }) as Validator<Record<string, string[]>>,
    text: optional(typedAnswers),
  }) as Validator<ApprovalDecision>,
  content: shape({
    type: literalUnion('content'),
    value: isUnknown,
  }) as Validator<ApprovalDecision>,
  cancel: shape({ type: literalUnion('cancel') }) as Validator<ApprovalDecision>,
})

/**
 * The library's write path crosses this socket carrying paths and file
 * content, so its shapes are validated field by field — the host re-checks
 * every path against its own location table besides, but a message that is
 * not even the right shape should not get that far.
 */
const isRuntimeId: Validator<RuntimeId> = (value, path = '') => runtimeId(isString(value, path))
const workspaceFolderBinding = shape({ path: isString, identity: optional(isString) })

/** A string with something in it. An empty id or folder names nothing, and would be read as "the default". */
const isFilled: Validator<string> = (value, path = '') => {
  const text = isString(value, path)
  if (text.trim() === '') throw new ValidationError(path, 'expected a non-empty string')
  return text
}

/** A string held to the file field's public limit before it reaches the host. */
const atMost = (limit: number, read: Validator<string> = isString): Validator<string> =>
  (value, path = '') => {
    const text = read(value, path)
    if (text.length > limit) throw new ValidationError(path, `expected at most ${limit} characters, got ${text.length}`)
    return text
  }

/**
 * A runtime id never carries a `:` — `plan-store.ts`'s row key is
 * `${runtime}:${accountKeyFor(account)}`, and a runtime string that could
 * contain its own separator would let an account key collide with another
 * runtime's row.
 */
const noColonRuntime: Validator<string> = (value, path = '') => {
  const text = isFilled(value, path)
  if (text.includes(':')) throw new ValidationError(path, `must not contain ":", got ${JSON.stringify(text)}`)
  return text
}
const planRuntime = atMost(200, noColonRuntime)
/** The questions a person said yes to for one start (`FlowProblem.confirm.id`): a handful of short ids. */
const confirmedRoles: Validator<readonly string[]> = (value, path = '') => {
  if (Array.isArray(value) && value.length > 64) throw new ValidationError(path, `must hold at most 64 answers, got ${value.length}`)
  return arrayOf(atMost(200, isFilled))(value, path)
}
const planAccount = atMost(256, isFilled)

/**
 * The permissions a seating may grant. Keyed by `FlowPermission`, so a fourth
 * permission stops this compiling rather than being refused here while every
 * file that reads the word goes on taking it.
 */
const GRANTS: Readonly<Record<FlowPermission, true>> = { read: true, publish: true, merge: true }
const grantValidator = literalUnion(...(Object.keys(GRANTS) as FlowPermission[]))

const ceilingValidator = literalUnion(...CEILING_LEVELS)

/** The seats one seating tries in the Agent's place: no more than its `prefer` may name. */
const seatListValidator: Validator<FlowSeat[]> = (value, path = '') => {
  const seats = arrayOf(flowSeatValidator)(value, path)
  if (seats.length > SEAT_PREFERENCE_LIMIT) {
    throw new ValidationError(path, `expected at most ${SEAT_PREFERENCE_LIMIT} seats, got ${seats.length}`)
  }
  return seats
}

const libraryOriginValidator = shape({ url: isString, ref: isString, commit: isString, path: isString, bundle: isString })

const libraryIntentValidator: Validator<LibraryIntent> = taggedUnion('kind', {
  installSkill: shape({
    kind: literalUnion('installSkill'),
    origin: optional(libraryOriginValidator),
    name: isString,
    sourcePath: isString,
    targetRuntime: isRuntimeId,
  }) as Validator<LibraryIntent>,
  updateSkill: shape({
    kind: literalUnion('updateSkill'),
    name: atMost(200),
    targetRuntime: isRuntimeId,
    origin: libraryOriginValidator,
  }) as Validator<LibraryIntent>,
  authorSkill: shape({
    kind: literalUnion('authorSkill'),
    name: isString,
    content: isString,
    targetRuntimes: arrayOf(isRuntimeId),
  }) as Validator<LibraryIntent>,
  syncSkill: shape({
    kind: literalUnion('syncSkill'),
    name: isString,
    sourcePath: isString,
    targetPaths: arrayOf(isString),
  }) as Validator<LibraryIntent>,
  removeCopy: shape({
    kind: literalUnion('removeCopy'),
    name: isString,
    path: isString,
  }) as Validator<LibraryIntent>,
  restoreCopy: shape({
    kind: literalUnion('restoreCopy'),
    name: isString,
    backupPath: isString,
    targetPath: isString,
  }) as Validator<LibraryIntent>,
  installMcp: shape({
    kind: literalUnion('installMcp'),
    name: isString,
    sourcePath: isString,
    targetRuntime: isRuntimeId,
  }) as Validator<LibraryIntent>,
  removeMcp: shape({
    kind: literalUnion('removeMcp'),
    name: isString,
    path: isString,
  }) as Validator<LibraryIntent>,
})

const nullableString: Validator<string | null> = (value, path = '') =>
  value === null ? null : isString(value, path)

const libraryFileList: Validator<NonNullable<LibraryPlannedOp['files']>> = (value, path = '') => {
  // An update can drop an old 200-file bundle while adding its replacement.
  if (!Array.isArray(value) || value.length > 400) throw new ValidationError(path, 'expected at most 400 file changes')
  if (value.length > 200 && value.some(file => file?.change === undefined)) throw new ValidationError(path, 'expected at most 200 files')
  return arrayOf(shape({
    path: atMost(4096),
    bytes: nonNegativeSafeInteger,
    runnable: isBoolean,
    binary: isBoolean,
    change: (value, path) => value === undefined ? undefined : literalUnion('added', 'changed', 'removed')(value, path),
    reason: (value, path) => value === null ? null : atMost(256)(value, path),
  }))(value, path).map(file => {
    if (file.change !== undefined) return file
    const { change: _change, ...incoming } = file
    return incoming
  })
}

const libraryPlannedOpValidator: Validator<LibraryPlannedOp> = shape({
  id: isString,
  kind: literalUnion('skill', 'mcp'),
  name: isString,
  action: literalUnion('create', 'update', 'replace', 'remove', 'skip', 'refuse'),
  targetPath: isString,
  targetRuntime: optional(isRuntimeId),
  preview: optional(isString),
  extraFiles: optional(arrayOf(isString)),
  files: (value, path) => value === undefined ? undefined : libraryFileList(value, path),
  replaceBundle: optional(isBoolean),
  acknowledged: (value, path) => value === undefined ? undefined : isBoolean(value, path),
  reason: optional(isString),
  content: optional(isString),
  sourcePath: optional(isString),
  flat: optional(isBoolean),
  guardDigest: nullableString,
  guardBundle: (value, path) => value === undefined ? undefined : nullableString(value, path),
  origin: optional(libraryOriginValidator),
  sourceBundle: (value, path) => value === undefined ? undefined : isString(value, path),
  backup: isBoolean,
}) as Validator<LibraryPlannedOp>

/** Goal writes never accept host observations or authority through an extra key. */
const goalShape = <T extends Record<string, unknown>>(
  fields: { [K in keyof T]: Validator<T[K]> },
): Validator<T> => {
  const read = shape(fields)
  return (value: unknown, path = '') => {
    const object = isObject(value, path)
    for (const key of Object.keys(object)) {
      if (!Object.hasOwn(fields, key)) throw new ValidationError(`${path}.${key}`, 'unexpected field')
    }
    return read(value, path)
  }
}

// Existing requests keep their original shape when no folder check was requested.
const withWorkspaceFolder = <T extends Record<string, unknown>>(read: Validator<T>) =>
  (value: unknown, path = '') => {
    const object = isObject(value, path)
    if (!Object.hasOwn(object, 'expectedFolder')) return read(object, path)
    const { expectedFolder, ...params } = object
    return { ...read(params, path), expectedFolder: workspaceFolderBinding(expectedFolder, `${path}.expectedFolder`) }
  }

/** By runtime, what a seat that names no model starts on (`SeatStarts`). */
const seatStarts: Validator<Record<string, { model: string; effort?: string }>> = (value, path = '') => {
  const start = goalShape({ model: isFilled, effort: optional(isFilled) })
  return Object.fromEntries(Object.entries(isObject(value, path)).map(([runtime, one]) => [runtime, start(one, `${path}.${runtime}`)]))
}

/** Preserve every role key, including prototype names: the Flow compiler
 * must report an unknown role rather than silently dropping its override. */
const flowSeatOverrides: Validator<Record<string, FlowSeat[]>> = (value, path = '') => {
  const seats = arrayOf(goalShape({ runtime: isFilled, model: optional(isString), effort: optional(isString), thinking: optional(isBoolean) }))
  return Object.fromEntries(Object.entries(isObject(value, path)).map(([role, listed]) => [role, seats(listed, `${path}.${role}`)]))
}

/**
 * A session's options with the fields only the host may set refused
 * outright, before any handler runs. `knownCwd` is the folder the host's own
 * record gives a reopened Seat — a caller naming one would pick where a
 * conversation opens, past the agent's listing. `attachments` is a Seat's frozen,
 * approved filter (phase 12), computed from trust and ceiling by the host
 * and never accepted from a client — present at all, even `null`, it is a
 * claim about what a conversation loads, so it is refused rather than
 * ignored. `grant`, `narrowed` and `grantWrite` are the same kind of claim,
 * about what a conversation may do: the host alone writes them (a person's
 * grant comes in through `session/grant/set`, which checks it), so a window
 * naming any of them in the options of a create, a reopen or a fork is
 * refused. `runtimeServers` (the native servers a Seat is frozen to) and
 * `withheldTools` (the plugin tools a conversation is not shown) are the host's
 * to say too. The handlers strip them as well, for a caller that is not the wire.
 */
const withoutHostOnly = <T>(read: Validator<T>): Validator<T> => (value: unknown, path = '') => {
  const object = isObject(value, path)
  for (const key of ['attachments', 'knownCwd', 'testCheckout', 'runtimeServers', 'withheldTools', 'grant', 'narrowed', 'grantWrite']) {
    if (Object.hasOwn(object, key)) throw new ValidationError(`${path}.${key}`, 'set by the host only')
  }
  return read(value, path)
}

const goalId = atMost(4096, isFilled)
const goalIdentifier = atMost(200, isFilled)
const goalSentence: Validator<string> = (value, path = '') => atMost(2000, isFilled)(isString(value, path).trim(), path)
const goalInteger = (minimum: number): Validator<number> => (value, path = '') => {
  const number = isNumber(value, path)
  if (!Number.isSafeInteger(number) || number < minimum) throw new ValidationError(path, `expected a safe integer at least ${minimum}`)
  return number
}
const goalDependencies: Validator<string[]> = (value, path = '') => {
  const ids = arrayOf(goalId)(value, path)
  if (ids.length > 128) throw new ValidationError(path, 'expected at most 128 dependencies')
  return ids
}
const agentEntrySelection = goalShape({ path: isFilled, origin: literalUnion('project', 'user', 'builtin'), digest: isFilled })

const goalGrant = taggedUnion<import('./goal.js').SeatGrant, 'kind'>('kind', {
  permission: goalShape({ kind: literalUnion('permission'), permission: grantValidator }),
  ceiling: goalShape({ kind: literalUnion('ceiling'), level: literalUnion('read', 'edit', 'publish', 'merge') }),
})

const goalHex = (lengths: readonly number[]): Validator<string> => (value, path = '') => {
  const text = isString(value, path)
  if (!lengths.includes(text.length) || !/^[0-9a-f]+$/.test(text)) {
    throw new ValidationError(path, `expected ${lengths.join(' or ')} lowercase hexadecimal characters`)
  }
  return text
}
const wrapReason: Validator<string | null> = (value, path = '') =>
  value === null ? null : atMost(2000, isString)(value, path)
const wrapCards: Validator<import('./goal.js').WrapChoices['cards']> = (value, path = '') => {
  const cards = arrayOf(goalShape({
    id: goalInteger(1), resolution: literalUnion('finished', 'dropped'), reason: wrapReason,
  }))(value, path)
  if (cards.length > 1000) throw new ValidationError(path, 'expected at most 1000 card choices')
  if (new Set(cards.map((card) => card.id)).size !== cards.length) throw new ValidationError(path, 'expected each card once')
  return cards
}
const wrapChoices = goalShape({
  summary: atMost(4000, isString), cards: wrapCards, publicationGaps: optional(literalUnion('record')),
})
const citationPath: Validator<string> = (value, path = '') => {
  const text = atMost(4096, isFilled)(value, path)
  const parts = text.split('/')
  if (text.includes('\\') || text.startsWith('/') || /^[A-Za-z]:/.test(text) ||
      parts.some((part) => part === '' || part === '.' || part === '..')) {
    throw new ValidationError(path, 'expected a literal relative document path')
  }
  return text
}
const goalCitation = goalShape({
  goal: goalId, receipt: goalIdentifier, project: atMost(4096, isFilled), path: citationPath,
  at: goalHex([40, 64]),
})

const assistantPermission = literalUnion(...ASSISTANT_PERMISSIONS)
const assistantId = atMost(128, isFilled)
const assistantNeeds: Validator<readonly AssistantPermission[]> = (value, path = '') => {
  const needs = arrayOf(assistantPermission)(value, path)
  if (needs.length > ASSISTANT_PERMISSIONS.length || new Set(needs).size !== needs.length) throw new ValidationError(path, 'expected each permission at most once')
  return needs
}
const assistantWait: Validator<number> = (value, path = '') => {
  const ms = goalInteger(0)(value, path)
  if (ms > ASSISTANT_WAIT_MAX_MS) throw new ValidationError(path, `expected at most ${ASSISTANT_WAIT_MAX_MS}`)
  return ms
}
const assistantAllow = goalShape({ id: assistantId, allow: isBoolean, start: isBoolean, settings: isBoolean })
const assistantDeny = goalShape({ id: assistantId, allow: isBoolean })
/** Allowing says each choice in full: a choice left out must not read as either answer. */
const assistantAnswer: Validator<HostParams<'assistants/answer'>> = (value, path = '') =>
  isBoolean(isObject(value, path)['allow'], `${path}.allow`)
    ? { ...assistantAllow(value, path), allow: true }
    : { id: assistantDeny(value, path).id, allow: false }

const clientRuntime: Validator<RuntimeId> = (value, path = '') => runtimeId(atMost(200, isFilled)(value, path))
const clientName = atMost(200, isFilled)
/** Named settings and their new values: at least one, and never more than an agent could declare. */
const clientSettings: Validator<Readonly<Record<string, string | boolean>>> = (value, path = '') => {
  const set = recordOf(optionValueValidator)(value, path)
  const count = Object.keys(set).length
  if (count < 1 || count > 32) throw new ValidationError(path, 'expected between 1 and 32 settings')
  return set
}

const goalValidators = {
  'client/hello': goalShape({
    client: goalShape({ name: atMost(64, isFilled), version: atMost(64, isFilled) }), protocol: isNumber, pid: optional(isNumber),
    surface: optional(literalUnion('mcp')), ask: optional(goalShape({ needs: assistantNeeds, waitMs: assistantWait })),
  }),
  'client/agents': goalShape({}),
  'client/agent': goalShape({ runtime: clientRuntime, cwd: optional(atMost(4096, isFilled)) }),
  'client/agent/set': goalShape({ runtime: clientRuntime, set: clientSettings }),
  'client/agent/signIn': goalShape({ runtime: clientRuntime }),
  'client/projects': goalShape({}),
  'client/project/show': goalShape({ folder: atMost(4096, isFilled) }),
  'client/plugins': goalShape({}),
  'client/plugin': goalShape({ plugin: clientName }),
  'client/plugin/use': goalShape({ plugin: clientName, tool: clientName, arguments: isObject, project: optional(atMost(4096, isFilled)) }),
  'client/plugin/set': goalShape({ plugin: clientName, enabled: isBoolean }),
  'client/plugin/install': goalShape({ source: atMost(4096, isFilled) }),
  'client/subscribe': goalShape({ topics: arrayOf(literalUnion('runs', 'cards', 'teams', 'waiting', 'notices', 'seats', 'reviews', 'chats')), scope: optional(goalShape({ team: optional(goalId), run: optional(isFilled), project: optional(atMost(4096, isFilled)), chats: optional(literalUnion('desk')) })) }),
  'flow/executions': goalShape({ team: optional(goalId), project: optional(atMost(4096, isFilled)), active: optional(isBoolean) }),
  'goal/list': goalShape({ root: optional(atMost(4096, isFilled)) }),
  'goal/read': goalShape({ goal: goalId }),
  'goal/seen': goalShape({ goal: goalId, newsAt: optional(goalInteger(0)) }),
  'goal/create': goalShape({
    root: atMost(4096, isFilled), cwd: optional(atMost(4096, isFilled)), sentence: goalSentence,
    checkout: optional(literalUnion('shared', 'isolated')), dependsOn: optional(goalDependencies),
  }),
  'goal/start': withWorkspaceFolder(goalShape({
    root: atMost(4096, isFilled), sentence: goalSentence,
    checkout: optional(literalUnion('shared', 'isolated')),
  })),
  'goal/update': goalShape({
    goal: goalId, revision: goalInteger(0), sentence: optional(goalSentence), dependsOn: optional(goalDependencies),
  }),
  'goal/seat': goalShape({
    goal: goalId, agent: goalIdentifier, expected: optional(agentEntrySelection), seats: optional(seatListValidator),
    grant: optional(goalGrant), card: optional(goalInteger(1)), isolate: optional(isBoolean),
  }),
  'goal/assign': goalShape({
    goal: goalId, card: goalInteger(1),
    session: goalShape({ runtime: goalIdentifier, sessionId: goalIdentifier }),
  }),
  'goal/release': goalShape({ goal: goalId, seat: goalIdentifier }),
  'goal/seat/stop': goalShape({ goal: goalId, seat: goalIdentifier }),
  'goal/preview': goalShape({ goal: goalId, choices: wrapChoices }),
  'goal/wrap': goalShape({ goal: goalId, stamp: goalHex([64]), choices: wrapChoices }),
  'goal/receipt': goalShape({ goal: goalId }),
  'goal/cite': goalShape({ goal: goalId, citation: goalCitation }),
  'goal/migration/ack': goalShape({}),
}

/** A finding id the ledger minted, never one a caller invents. */
const findingId: Validator<string> = (value, path = '') => {
  const text = isString(value, path)
  if (!/^finding-[0-9a-f-]{1,190}$/.test(text)) throw new ValidationError(path, 'expected a finding id the ledger gave it')
  return text
}
/** A read cursor: opaque to the caller, so only its shape (never its meaning) is checked here. */
const findingCursor = atMost(512, isFilled)
const findingRun = goalIdentifier
const findingRequest: Validator<string> = (value, path = '') => {
  const text = isString(value, path)
  if (text.trim() === '' || text.length > 200 || /[\u0000-\u001f]/.test(text)) {
    throw new ValidationError(path, 'expected a printable request token of 1 to 200 characters')
  }
  return text
}
const findingIdList = (id: Validator<string>, min: number): Validator<string[]> => (value, path = '') => {
  if (!Array.isArray(value) || value.length < min || value.length > 200) throw new ValidationError(path, `expected ${min} to 200 findings`)
  const ids = arrayOf(id)(value, path)
  if (new Set(ids).size !== ids.length) throw new ValidationError(path, 'expected each finding once')
  return ids
}
const findingIds = findingIdList(findingId, 1)
const findingChoices = findingIdList(findingId, 0)
const phoneFindingChoices = findingIdList((value, path = '') => {
  const id = isString(value, path)
  if (!/^f-[a-f0-9]{16}$/.test(id)) throw new ValidationError(path, 'expected a finding id from the read')
  return id
}, 0)
const findingReason: Validator<string> = (value, path = '') => atMost(4096, isFilled)(value, path)
const findingRoundCount: Validator<number> = (value, path = '') => {
  const number = isNumber(value, path)
  if (!Number.isSafeInteger(number) || number < 1 || number > 20) throw new ValidationError(path, 'expected a whole number of rounds from 1 to 20')
  return number
}
const findingDecisionAction = taggedUnion<FindingDecisionAction, 'kind'>('kind', {
  'another-round': goalShape({ kind: literalUnion('another-round'), rounds: optional(findingRoundCount) }),
  'merge-anyway': goalShape({ kind: literalUnion('merge-anyway') }),
  drop: goalShape({ kind: literalUnion('drop') }),
  'admit-exceptions': goalShape({ kind: literalUnion('admit-exceptions'), findings: findingIds }),
  'decline-exceptions': goalShape({ kind: literalUnion('decline-exceptions'), findings: findingIds }),
  'decide-findings': goalShape({ kind: literalUnion('decide-findings'), back: findingChoices, dismiss: findingChoices }),
  adjudicate: goalShape({
    kind: literalUnion('adjudicate'), finding: findingId, state: literalUnion('open', 'repaired', 'withdrawn'),
  }),
})

const publicationKey: Validator<string> = (value, path = '') => {
  const text = isString(value, path)
  if (!/^pub-[0-9a-f]{48}$/.test(text)) throw new ValidationError(path, 'expected a posting operation key')
  return text
}
const findingPublishAction = taggedUnion<FindingPublishAction, 'kind'>('kind', {
  'post-again': goalShape({ kind: literalUnion('post-again'), key: publicationKey }),
  skip: goalShape({ kind: literalUnion('skip'), key: publicationKey, reason: findingReason }),
  backfill: goalShape({ kind: literalUnion('backfill'), stamp: goalHex([64]) }),
})

const findingValidators = {
  'finding/picture': goalShape({ id: atMost(101, isFilled), reveal: optional(isBoolean) }),
  'finding/conversation': goalShape({ runtime: isFilled, sessionId: isFilled }),
  'finding/play': goalShape({ goal: goalId, run: findingRun, finding: findingId,
    state: literalUnion('real', 'not real', 'intended', 'split', 'card'), fault: optional(goalInteger(0)) }),
  'finding/list': goalShape({
    goal: goalId, cursor: optional(findingCursor), filter: optional(literalUnion('all', 'open', 'blocking')), run: optional(findingRun),
  }),
  'finding/read': goalShape({ goal: goalId, finding: findingId, cursor: optional(findingCursor) }),
  'finding/carry': goalShape({
    goal: goalId, revision: goalInteger(0), source: goalId, receipt: goalIdentifier,
    findings: findingIds, request: findingRequest,
  }),
  'finding/publication': goalShape({ goal: goalId, revision: goalInteger(0), enabled: isBoolean }),
  'finding/run': goalShape({ goal: goalId, run: findingRun }),
  'finding/decide': (value: unknown, path = '') => {
    const input = goalShape({
      goal: goalId, run: findingRun, round: goalInteger(1), stamp: goalHex([64]),
      action: findingDecisionAction, reason: atMost(4096, isString),
    })(value, path)
    if (input.action.kind !== 'decide-findings' && input.action.kind !== 'admit-exceptions' && input.action.kind !== 'decline-exceptions') {
      findingReason(input.reason, `${path}.reason`)
    }
    return input
  },
  'finding/publications': goalShape({ goal: goalId, run: findingRun }),
  'finding/publish': goalShape({ goal: goalId, run: findingRun, action: findingPublishAction }),
}

/**
 * The reload door's folder: an absolute, printable path, which the host
 * resolves to its real path before it compares it with anything; and the
 * fingerprint the command line took of it, a sha256 in hex.
 */
const pluginFolder: Validator<string> = (value, path = '') => {
  const text = isString(value, path)
  const absolute = text.startsWith('/') || /^[A-Za-z]:[\\/]/.test(text) || text.startsWith('\\\\')
  if (text.length === 0 || text.length > 4096 || !absolute || /[\u0000-\u001f\u007f]/.test(text)) {
    throw new ValidationError(path, 'expected the absolute path of a plugin folder')
  }
  return text
}
const folderFingerprint: Validator<string> = (value, path = '') => {
  const text = isString(value, path)
  if (!/^[0-9a-f]{64}$/.test(text)) throw new ValidationError(path, 'expected a folder fingerprint: 64 lowercase hex digits')
  return text
}

/**
 * Intake's person controls. A root is an absolute, printable path the host
 * then confines; an id is a trigger's slug; a token or cursor is at most 200
 * printable characters and means nothing here; money is finite and bounded.
 * `goalShape` refuses every other key, so an origin, grant, fact or command
 * never rides along.
 */
const triggerRoot: Validator<string> = (value, path = '') => {
  const text = isString(value, path)
  const absolute = text.startsWith('/') || /^[A-Za-z]:[\\/]/.test(text) || text.startsWith('\\\\')
  if (text.length === 0 || text.length > 4096 || !absolute || /[\u0000-\u001f\u007f]/.test(text)) {
    throw new ValidationError(path, 'expected an absolute project folder')
  }
  return text
}
const triggerId: Validator<string> = (value, path = '') => {
  const text = isString(value, path)
  if (!TRIGGER_ID.test(text)) throw new ValidationError(path, 'expected a trigger id: 1 to 64 lowercase letters, digits, - or _')
  return text
}
const triggerOpaque: Validator<string> = (value, path = '') => {
  const text = isString(value, path)
  if (text.length === 0 || text.length > 200 || /[\u0000-\u001f\u007f]/.test(text)) {
    throw new ValidationError(path, 'expected 1 to 200 printable characters')
  }
  return text
}
const triggerGoal: Validator<string> = (value, path = '') => {
  const text = isString(value, path)
  if (text.length === 0 || text.length > 64 || /[\u0000-\u001f\u007f]/.test(text)) throw new ValidationError(path, 'expected a Goal id of at most 64 characters')
  return text
}
const triggerUsd: Validator<number> = (value, path = '') => {
  const number = isNumber(value, path)
  if (!Number.isFinite(number) || number < 0 || number > TRIGGER_DAILY_USD_MAX) {
    throw new ValidationError(path, `expected a finite daily cap from 0 to ${TRIGGER_DAILY_USD_MAX} dollars`)
  }
  return number
}
const triggerDecisionId: Validator<string> = (value, path = '') => {
  const text = isString(value, path)
  if (!/^d-[0-9a-f]{20}$/.test(text)) throw new ValidationError(path, 'expected a triage decision id')
  return text
}
const triggerStopId: Validator<string> = (value, path = '') => {
  const text = isString(value, path)
  if (!/^u-[0-9a-f]{64}$/.test(text)) throw new ValidationError(path, 'expected an unconfirmed stop id')
  return text
}
const triggerValidators = {
  'trigger/list': goalShape({ root: triggerRoot }),
  'trigger/preview': goalShape({ root: triggerRoot, id: triggerId }),
  'trigger/arm': goalShape({ root: triggerRoot, id: triggerId, token: triggerOpaque }),
  'trigger/disarm': goalShape({ root: triggerRoot, id: triggerId }),
  'trigger/rebaseline': goalShape({ root: triggerRoot, id: triggerId }),
  'trigger/preferences': goalShape({}),
  'trigger/preferences/set': goalShape({ revision: goalInteger(0), paused: isBoolean, dailyUsd: triggerUsd }),
  'trigger/history': goalShape({ root: triggerRoot, id: triggerId, cursor: optional(triggerOpaque) }),
  'trigger/goal': goalShape({ goal: triggerGoal }),
  'trigger/decisions': goalShape({ root: triggerRoot, id: triggerId }),
  'trigger/decision/reevaluate': goalShape({ root: triggerRoot, id: triggerId, decision: triggerDecisionId }),
  'trigger/stop-unconfirmed/review': goalShape({ root: triggerRoot, id: triggerId, stop: triggerStopId }),
  'trigger/stop-unconfirmed/list': goalShape({ root: triggerRoot }),
  'trigger/mode': goalShape({ root: triggerRoot, id: triggerId, mode: literalUnion('observe', 'act') }),
}

/**
 * Authoring. A target is a kind, an origin and a slug id — never a path, an
 * environment or a grant, and `goalShape` refuses any other key. A save names
 * a project's or this person's file only: a built-in one is refused here,
 * before anything reaches the host. A digest is the 64 hex characters a read
 * answered, and a field edit carries a value the host encodes itself.
 */
const authoringAgentId: Validator<string> = (value, path = '') => {
  const text = isString(value, path)
  if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(text)) throw new ValidationError(path, 'expected an Agent id: 1 to 48 lowercase letters, digits or -')
  return text
}
const authoringFlowId: Validator<string> = (value, path = '') => {
  const text = isString(value, path)
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(text)) throw new ValidationError(path, 'expected a flow id: 1 to 64 lowercase letters, digits, - or _')
  return text
}
const pluginFlowSource = goalShape({
  root: triggerRoot, id: authoringFlowId, plugin: atMost(256, isFilled), contributionId: atMost(256, isFilled), revision: goalInteger(1),
})
const authoringDigest = goalHex([64])
const authoringTarget = (origins: readonly ('project' | 'user' | 'builtin')[]) => taggedUnion<AuthoringTarget, 'kind'>('kind', {
  agent: goalShape({ kind: literalUnion('agent'), origin: literalUnion(...origins), id: authoringAgentId, root: optional(triggerRoot) }) as Validator<AuthoringTarget>,
  flow: goalShape({ kind: literalUnion('flow'), origin: origins.includes('builtin') ? literalUnion(...origins, 'plugin') : literalUnion(...origins), id: authoringFlowId, root: triggerRoot }) as Validator<AuthoringTarget>,
  triggers: goalShape({ kind: literalUnion('triggers'), origin: literalUnion('project'), root: triggerRoot }) as Validator<AuthoringTarget>,
})
const anyAuthoringTarget = authoringTarget(['project', 'user', 'builtin'])
const writableAuthoringTarget = authoringTarget(['project', 'user']) as Validator<WritableAuthoringTarget>
const authoringWords: Validator<string[]> = (value, path = '') => {
  const words = arrayOf(atMost(200))(value, path)
  if (words.length > 64) throw new ValidationError(path, 'expected at most 64 entries')
  return words
}
const agentFieldEdit = taggedUnion<AgentFieldEdit, 'key'>('key', {
  name: goalShape({ key: literalUnion('name'), value: atMost(AGENT_NAME_LIMIT) }) as Validator<AgentFieldEdit>,
  description: goalShape({ key: literalUnion('description'), value: atMost(AGENT_DESCRIPTION_LIMIT) }) as Validator<AgentFieldEdit>,
  ceiling: goalShape({ key: literalUnion('ceiling'), value: ceilingValidator }) as Validator<AgentFieldEdit>,
  answers: goalShape({ key: literalUnion('answers'), value: authoringWords }) as Validator<AgentFieldEdit>,
  produces: goalShape({ key: literalUnion('produces'), value: authoringWords }) as Validator<AgentFieldEdit>,
  prefer: goalShape({ key: literalUnion('prefer'), value: seatListValidator }) as Validator<AgentFieldEdit>,
})
const authoringAgents: Validator<{ id: string; source: string }[]> = (value, path = '') => {
  const agents = arrayOf(goalShape({ id: authoringAgentId, source: atMost(256 * 1024) }))(value, path)
  if (agents.length > AUTHORING_AGENT_LIMIT) throw new ValidationError(path, `expected at most ${AUTHORING_AGENT_LIMIT} new Agents`)
  return agents
}
/**
 * What a start is about, as inputs only: a branch name and a diff's two ends
 * are single revision names (never an option, a range or a URL), a pull
 * request is its positive number in the project, and every root is an
 * absolute folder the host then confines. None of it is a fact the host
 * trusts: each is resolved on the host before a preview is drawn.
 */
const startRevision: Validator<string> = (value, path = '') => {
  const text = isString(value, path)
  if (text.length === 0 || text.length > 200 || !/^[\w][\w./@{}~^-]*$/.test(text) || text.includes('..') || /\^[-@]/.test(text)) {
    throw new ValidationError(path, 'expected one revision name, not an option or a range')
  }
  return text
}
const pullNumber: Validator<number> = (value, path = '') => {
  const number = isNumber(value, path)
  if (!Number.isSafeInteger(number) || number < 1 || number > 1_000_000_000) throw new ValidationError(path, 'expected a pull request number')
  return number
}
const startContext = taggedUnion<StartContext, 'kind'>('kind', {
  project: goalShape({ kind: literalUnion('project'), root: triggerRoot }) as Validator<StartContext>,
  branch: goalShape({ kind: literalUnion('branch'), root: triggerRoot, branch: startRevision }) as Validator<StartContext>,
  'pull-request': goalShape({ kind: literalUnion('pull-request'), root: triggerRoot, number: pullNumber }) as Validator<StartContext>,
  diff: goalShape({ kind: literalUnion('diff'), root: triggerRoot, from: startRevision, to: startRevision }) as Validator<StartContext>,
  'working-diff': goalShape({ kind: literalUnion('working-diff'), root: triggerRoot }) as Validator<StartContext>,
})
const startVars: Validator<Record<string, string>> = (value, path = '') => {
  const vars = recordOf(atMost(4096))(value, path)
  if (Object.keys(vars).length > 64) throw new ValidationError(path, 'expected at most 64 inputs')
  return vars
}
const startGoal = goalShape({ id: goalId, revision: goalInteger(0) })

/**
 * A shape's own policy, sent whole to be rendered as YAML. This is not a
 * second copy of the parser's semantic rules — an id that would not survive
 * being written and read back exactly (a role's `independentOf`, a rule's
 * `then.role`) is caught by `writeShape`'s own round-trip check on the host,
 * the same guard every other authoring save already relies on. What this
 * validator owns is the wire boundary: every field is the right type, and
 * every list is bounded, before that code ever sees it.
 */
const flowRoleId: Validator<string> = (value, path = '') => {
  const text = isString(value, path)
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(text)) throw new ValidationError(path, 'expected an id of up to 64 letters, digits, - or _')
  return text
}
const flowWordList = <T>(limit: number, item: Validator<T>): Validator<T[]> => (value, path = '') => {
  const words = arrayOf(item)(value, path)
  if (words.length > limit) throw new ValidationError(path, `expected at most ${limit} entries`)
  return words
}
const flowThenValidator: Validator<FlowThen> = goalShape({
  role: flowRoleId,
  title: atMost(2000, isFilled),
  detail: optional(atMost(4000)),
  files: optional(flowWordList(32, atMost(500))),
  split: optional(flowRoleId),
}) as Validator<FlowThen>
const flowEvidenceGuardValidator: Validator<FlowEvidenceGuard> = (value, path = '') => {
  const record = isObject(value, path)
  const keys = Object.keys(record)
  if (keys.length !== 1) throw new ValidationError(path, 'expected exactly one observed fact')
  const [key] = keys as [string]
  if (key === 'check') return { check: atMost(200, isFilled)(record['check'], `${path}.check`) }
  if (key === 'ci') {
    if (record['ci'] !== 'green') throw new ValidationError(`${path}.ci`, 'expected "green"')
    return { ci: 'green' }
  }
  if (key === 'review') return { review: atMost(200, isFilled)(record['review'], `${path}.review`) }
  if (key === 'pr') {
    const pr = record['pr']
    if (pr !== 'open' && pr !== 'merged') throw new ValidationError(`${path}.pr`, 'expected open or merged')
    return { pr }
  }
  if (key === 'diff') {
    if (record['diff'] !== true) throw new ValidationError(`${path}.diff`, 'expected true')
    return { diff: true }
  }
  throw new ValidationError(path, 'expected check, ci, review, pr or diff')
}
const flowCheckValidator = goalShape({
  run: atMost(4000, isFilled),
  onRequest: optional(isBoolean),
  cwd: optional(atMost(4096)),
  timeout: goalInteger(1),
  exits: recordOf(atMost(200, isFilled)),
  otherwise: atMost(200, isFilled),
})
/** A role's `ask`, held to the bounds the file's parser reports (`FLOW_ASK_LIMITS`). */
const flowAskValidator: Validator<NonNullable<FlowAgentRole['ask']>> = (value, path = '') => {
  const ask = goalShape({ seats: seatListValidator, times: goalInteger(1), timeoutSeconds: optional(goalInteger(30)) })(value, path)
  if (ask.seats.length < 1 || ask.seats.length > 4) throw new ValidationError(`${path}.seats`, 'expected 1 to 4 seats')
  if (ask.times > 20) throw new ValidationError(`${path}.times`, 'expected at most 20')
  if (ask.timeoutSeconds !== undefined && ask.timeoutSeconds > 900) throw new ValidationError(`${path}.timeoutSeconds`, 'expected at most 900')
  return ask as NonNullable<FlowAgentRole['ask']>
}
const flowPolicyRoleValidator: Validator<FlowPolicyRole> = (value, path = '') => {
  const record = isObject(value, path)
  const id = flowRoleId(record['id'], `${path}.id`)
  const kind = record['kind']
  if (kind === 'job' || kind === 'consent') {
    const { id: _id, ...fields } = record
    const role = readFlowHostRole(id, kind, fields, path, (at, message) => { throw new ValidationError(at, message) })
    if (!role) throw new ValidationError(path, 'invalid host step')
    return role
  }
  if (kind === 'agent') {
    const role = goalShape({
      id: flowRoleId,
      kind: literalUnion('agent'),
      uses: flowWordList(32, authoringAgentId),
      seats: seatListValidator,
      count: optional(goalInteger(1)),
      isolate: isBoolean,
      grant: ceilingValidator,
      independentOf: flowWordList(32, flowRoleId),
      blind: optional(isBoolean),
      ask: optional(flowAskValidator),
    })(record, path) as FlowAgentRole
    return { ...role, id }
  }
  if (kind === 'check') {
    return { id, kind: 'check', check: flowCheckValidator(record['check'], `${path}.check`) } as FlowPolicyRole
  }
  if (kind === 'person') {
    const review = optional(isBoolean)(record['review'], `${path}.review`)
    const outcomes = flowWordList(64, atMost(200, isFilled))(record['outcomes'], `${path}.outcomes`)
    const unchanged = optional(atMost(200, isFilled))(record['unchanged'], `${path}.unchanged`)
    if (unchanged !== undefined && !outcomes.includes(unchanged)) throw new ValidationError(`${path}.unchanged`, 'expected a declared outcome')
    return { id, kind: 'person', outcomes, ...(review === undefined ? {} : { review }), ...(unchanged === undefined ? {} : { unchanged }) }
  }
  throw new ValidationError(`${path}.kind`, 'expected agent, check, person, job or consent')
}
/** A rule guard on the findings the round left: `open` is the only value a policy may name. */
const flowFindingsGuardValidator: Validator<'open'> = (value, path = '') => {
  if (value !== 'open') throw new ValidationError(path, 'expected "open"')
  return value
}
const flowPolicyRuleValidator: Validator<FlowPolicyRule> = goalShape({
  id: flowRoleId,
  on: flowRoleId,
  when: optional(goalShape({
    every: optional(flowWordList(64, atMost(200, isFilled))),
    any: optional(flowWordList(64, atMost(200, isFilled))),
    evidence: optional(flowWordList(32, flowEvidenceGuardValidator)),
    findings: optional(flowFindingsGuardValidator),
  })),
  then: flowThenValidator,
}) as Validator<FlowPolicyRule>
const flowInputValidator = goalShape({
  id: flowRoleId,
  label: atMost(200, isFilled),
  default: optional(atMost(2000)),
})
const flowBudgetValidator = goalShape({ rounds: goalInteger(1), withoutProgress: goalInteger(1) })
/** Reserved layout metadata: opaque to this validator, and re-checked field by field on the host before it is trusted for anything. Bounded so it cannot carry an unbounded payload across the wire. */
const flowLayoutValidator: Validator<unknown> = (value, path = '') => {
  if (value === undefined || value === null) return value
  let size: number
  try {
    size = JSON.stringify(value).length
  } catch {
    throw new ValidationError(path, 'expected a plain JSON value')
  }
  if (size > SHAPE_LAYOUT_SIZE_LIMIT) throw new ValidationError(path, 'expected layout metadata under 64 KiB')
  return value
}
const flowCompleteValidator: Validator<NonNullable<FlowPolicy['complete']>> = (value, path = '') => {
  const record = isObject(value, path)
  if (Object.keys(record).length > 64) throw new ValidationError(path, 'expected at most 64 roles')
  return Object.fromEntries(Object.entries(record).map(([role, words]) => {
    flowRoleId(role, `${path}.${role}`)
    const outcomes = flowWordList(64, atMost(200, isFilled))(words, `${path}.${role}`)
    if (!outcomes.length) throw new ValidationError(`${path}.${role}`, 'expected at least one successful outcome')
    return [role, outcomes]
  }))
}
const flowPolicyValidator: Validator<FlowPolicy> = goalShape({
  version: ((value: unknown, path = '') => {
    if (value !== 2) throw new ValidationError(path, 'expected 2')
    return 2 as const
  }) as Validator<2>,
  name: atMost(200, isFilled),
  description: optional(atMost(4000)),
  summary: (value, path = '') => {
    if (value === undefined) return undefined
    const text = atMost(240, isFilled)(value, path)
    if (/[\r\n]/.test(text)) throw new ValidationError(path, 'expected a single-line summary')
    return text
  },
  inputs: flowWordList(64, flowInputValidator) as unknown as Validator<FlowPolicy['inputs']>,
  roles: flowWordList(64, flowPolicyRoleValidator) as unknown as Validator<FlowPolicy['roles']>,
  rules: flowWordList(256, flowPolicyRuleValidator) as unknown as Validator<FlowPolicy['rules']>,
  complete: (value, path) => value === undefined ? undefined : flowCompleteValidator(value, path),
  seed: flowThenValidator,
  messaging: literalUnion('board-only', 'members'),
  wait: goalInteger(1),
  rearm: optional(goalInteger(0)),
  budget: optional(flowBudgetValidator),
  layout: optionalNullable(flowLayoutValidator),
}) as Validator<FlowPolicy>

/**
 * Triggers. `on`, `opens` and the whole definition are validated for shape
 * and bounds only — the semantic rules (dedupe must include the subject
 * field, `again` reads only phase-8's fixed title) are `parseTriggers`'s,
 * re-checked by `writeTriggers`'s own round-trip on the host.
 */
const triggerSourceValidator: Validator<TriggerSource> = literalUnion('pull-request', 'issue', 'schedule', 'mention')
const triggerFieldValidator: Validator<TriggerField> = literalUnion('pr', 'head', 'event', 'issue', 'slot', 'thread')
const triggerFieldListValidator = flowWordList(5, triggerFieldValidator) as unknown as Validator<TriggerField[]>
const triggerSlug: Validator<string> = (value, path = '') => {
  const text = isString(value, path)
  if (!TRIGGER_ID.test(text)) throw new ValidationError(path, 'expected an id: 1 to 64 lowercase letters, digits, - or _')
  return text
}
const triggerOpensValidator: Validator<TriggerDefinition['opens']> = (value, path = '') => {
  const record = isObject(value, path)
  const keys = Object.keys(record)
  if (keys.length === 1 && keys[0] === 'lead' && record['lead'] === true) return { lead: true }
  if (keys.length !== 1 || (keys[0] !== 'flow' && keys[0] !== 'agent')) throw new ValidationError(path, 'expected { flow: id } or { agent: id }')
  const key = keys[0] as 'flow' | 'agent'
  const id = triggerSlug(record[key], `${path}.${key}`)
  return key === 'flow' ? { flow: id } : { agent: id }
}
const triggerOnValidator: Validator<TriggerOn> = (value, path = '') => {
  const record = isObject(value, path)
  const kind = record['kind']
  if (!Array.isArray(record['events']) || record['events'].length === 0 || new Set(record['events']).size !== record['events'].length) throw new ValidationError(`${path}.events`, 'expected a nonempty list without duplicates')
  if (kind === 'schedule') {
    const events = flowWordList(1, literalUnion('tick'))(record['events'], `${path}.events`)
    const everyMinutes = goalInteger(1)(record['everyMinutes'], `${path}.everyMinutes`)
    if (everyMinutes > 10080) throw new ValidationError(`${path}.everyMinutes`, 'expected at most 10080 minutes')
    return { kind: 'schedule', events: ['tick'] as const, everyMinutes }
  }
  if (kind === 'pull-request') {
    return { kind: 'pull-request', events: flowWordList(5, literalUnion('opened', 'pushed', 'checks-failed', 'review-commented', 'mentioned'))(record['events'], `${path}.events`) }
  }
  if (kind === 'issue') {
    return { kind: 'issue', events: flowWordList(4, literalUnion('labelled', 'closed', 'commented', 'mentioned'))(record['events'], `${path}.events`) }
  }
  if (kind === 'mention') {
    flowWordList(1, literalUnion('commented'))(record['events'], `${path}.events`)
    return { kind: 'mention', events: ['commented'] as const }
  }
  throw new ValidationError(`${path}.kind`, 'expected pull-request, issue, schedule or mention')
}
const triggerBudgetValidator: Validator<TriggerBudget> = goalShape({
  usd: ((value: unknown, path = '') => {
    const number = isNumber(value, path)
    if (number < 0.01 || number > TRIGGER_DAILY_USD_MAX) throw new ValidationError(path, `expected 0.01 to ${TRIGGER_DAILY_USD_MAX}`)
    return number
  }) as Validator<number>,
  rounds: goalInteger(1),
  hours: ((value: unknown, path = '') => {
    const number = isNumber(value, path)
    if (number <= 0 || number > 168) throw new ValidationError(path, 'expected up to 168 hours')
    return number
  }) as Validator<number>,
  withoutProgress: goalInteger(1),
}) as Validator<TriggerBudget>
const triggerCommentFromValidator: Validator<TriggerCommentFrom> = literalUnion('me', 'collaborators', 'anyone')
/** A forge login: what a mention trigger's handle, people and bots name. */
const triggerLogin: Validator<string> = (value, path = '') => {
  const text = isString(value, path)
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/.test(text)) throw new ValidationError(path, 'expected a forge login')
  return text
}
const triggerDefinitionValidator: Validator<TriggerDefinition> = goalShape({
  id: triggerSlug,
  on: triggerOnValidator,
  opens: triggerOpensValidator,
  goal: triggerFieldListValidator,
  again: ((value: unknown, path = '') => (value === null || value === undefined ? null : flowThenValidator(value, path))) as Validator<FlowThen | null>,
  dedupe: triggerFieldListValidator,
  concurrency: goalInteger(1),
  forks: literalUnion('never', 'allow'),
  budget: triggerBudgetValidator,
  label: optional(flowWordList(5, atMost(50, isFilled))),
  from: optional(triggerCommentFromValidator),
  handle: optional(triggerLogin),
  people: optional(flowWordList(10, triggerLogin)),
  bots: optional(flowWordList(10, triggerLogin)),
}) as Validator<TriggerDefinition>
const triggerDefinitionsValidator: Validator<TriggerDefinition[]> = (value, path = '') => {
  const definitions = arrayOf(triggerDefinitionValidator)(value, path)
  if (definitions.some(one => 'lead' in one.opens && one.again !== null)) throw new ValidationError(path, 'A Lead trigger drafts a plan for approval and cannot name again.')
  if (definitions.length > 64) throw new ValidationError(path, 'expected at most 64 triggers')
  return definitions
}

const authoringValidators = {
  'authoring/read': withWorkspaceFolder(goalShape({ target: anyAuthoringTarget })),
  'authoring/flow/remove': goalShape({
    target: ((value: unknown, path = '') => {
      const target = writableAuthoringTarget(value, path)
      if (target.kind !== 'flow') throw new ValidationError(`${path}.kind`, 'expected a Flow')
      return target
    }) as Validator<Extract<WritableAuthoringTarget, { readonly kind: 'flow' }>>,
    expected: authoringDigest,
  }),
  'authoring/agent/patch': withWorkspaceFolder(goalShape({
    target: ((value: unknown, path = '') => {
      const target = writableAuthoringTarget(value, path)
      if (target.kind !== 'agent') throw new ValidationError(`${path}.kind`, 'expected an Agent')
      return target
    }) as Validator<Extract<WritableAuthoringTarget, { readonly kind: 'agent' }>>,
    expected: authoringDigest,
    edit: agentFieldEdit,
  })),
  'authoring/save/preview': withWorkspaceFolder(goalShape({
    target: writableAuthoringTarget,
    pluginSource: optional(pluginFlowSource),
    expected: ((value: unknown, path = '') => (value === null ? null : authoringDigest(value, path))) as Validator<string | null>,
    source: atMost(256 * 1024),
    agents: optional(authoringAgents),
  })),
  'authoring/save/apply': goalShape({ token: triggerOpaque }),
  'authoring/save/pending': goalShape({}),
  'authoring/save/resume': goalShape({ id: goalHex([32]) }),
  'authoring/save/discard': goalShape({ id: goalHex([32]) }),
  'authoring/start/preview': goalShape({ pluginSource: optional(pluginFlowSource), seats: optional(flowSeatOverrides), starts: optional(seatStarts), context: startContext, source: atMost(256 * 1024), vars: startVars, goal: optional(startGoal), independent: optional(confirmedRoles) }),
  'authoring/shape/render': goalShape({ policy: flowPolicyValidator, over: optional(atMost(256 * 1024)) }),
  'authoring/triggers/draft': goalShape({ id: triggerSlug, on: triggerSourceValidator, opens: triggerOpensValidator }),
  'authoring/triggers/render': goalShape({ definitions: triggerDefinitionsValidator }),
}

/**
 * The carry-on rule, whole: both fields, nothing else. `switch` is a rule older settings hold; it is let in, from a
 * backup for one, and the host keeps it as asking.
 */
const carryOnPolicyValidator = goalShape({
  onLimit: literalUnion(...CARRY_ON_CHOICES, 'switch'),
  otherAgents: isBoolean,
})

/**
 * A window's own preferences. Intake's machine state — its arms, its pause
 * and its cap — is never one of them: it has its own person-only methods,
 * so a key that could be mistaken for it is refused here. Nor is Allow
 * proposed APIs, whose own method starts and stops the plugins it decides.
 */
const windowPreferences: Validator<Record<string, unknown>> = (value, path = '') => {
  const patch = isObject(value, path)
  for (const key of Object.keys(patch)) {
    if (/^trigger/i.test(key) || /^intake/i.test(key)) {
      throw new ValidationError(`${path}.${key}`, 'trigger arms, pause and daily cap are set through their own controls')
    }
    if (/^mcp/i.test(key)) throw new ValidationError(`${path}.${key}`, 'MCP client starts are set through their own control')
    if (key === PROPOSED_API_PREFERENCE) throw new ValidationError(`${path}.${key}`, 'Allow proposed APIs is set through its own control')
    if (key === PLUGIN_INDEX_PREFERENCE) throw new ValidationError(`${path}.${key}`, 'The plugin index is set through its own control')
    if (key === PLUGIN_RELOAD_PREFERENCE) throw new ValidationError(`${path}.${key}`, 'Reload from the command line is set through its own control')
    if (key === QUESTION_WAIT_PREFERENCE && !(QUESTION_WAITS as readonly unknown[]).includes(patch[key])) {
      throw new ValidationError(`${path}.${key}`, `expected one of: ${QUESTION_WAITS.join(', ')}`)
    }
    if (key === ARCHIVE_WORKTREE_PREFERENCE && !(ARCHIVE_WORKTREE_MODES as readonly unknown[]).includes(patch[key])) {
      throw new ValidationError(`${path}.${key}`, `expected one of: ${ARCHIVE_WORKTREE_MODES.join(', ')}`)
    }
    if (key === CARRY_ON_PREFERENCE) carryOnPolicyValidator(patch[key], `${path}.${key}`)
    if (key === JOB_WAKE_PREFERENCE || key === NAME_CHATS_PREFERENCE) isBoolean(patch[key], `${path}.${key}`)
    if (key === INDEPENDENT_AGENTS_PREFERENCE) recordOf(shape({ different: isBoolean, setup: atMost(200, isFilled) }))(patch[key], `${path}.${key}`)
  }
  return patch
}

/** A declared secret's name; the host checks it against the plugin's manifest. */
const pluginSecretName: Validator<string> = (value, path = '') => {
  const name = isString(value, path)
  if (!PLUGIN_SECRET_NAME.test(name)) throw new ValidationError(path, 'expected a secret name')
  return name
}
/** A secret's value, by kind. The refusal names the field, never what was in it. */
const pluginSecretValue: Validator<PluginSecretValue> = (value, path = '') => {
  const read = readPluginSecretValue(value)
  if ('problem' in read) throw new ValidationError(path, read.problem)
  return read.value
}

const signInAddress: Validator<string> = (value, path = '') => {
  const address = atMost(4096, isFilled)(value, path)
  if (!signInSite(address, true)) throw new ValidationError(path, 'expected an HTTPS or local site')
  return address
}
const signInPassword: Validator<string> = (value, path = '') => {
  const password = atMost(16384)(value, path)
  if (!password.length || /[\uD800-\uDFFF]/u.test(password)) throw new ValidationError(path, 'expected a password')
  return password
}

/**
 * One change to the browser's site rules: exactly one of the local default,
 * a rule to add, a rule to remove, or the reset notice dismissed. A site is
 * held to a short string; the host reads it again as an address before it
 * keeps it. Full developer access to the whole browser is never a rule.
 */
const browserSiteKey = atMost(300, isFilled)
const browserAccessKind = literalUnion('site', 'download', 'upload', 'devtools')
const browserSitesChange: Validator<import('./browser-access.js').BrowserSitesChange> = (value, path = '') => {
  const record = isObject(value, path) as Record<string, unknown>
  const keys = Object.keys(record)
  if (keys.length !== 1) throw new ValidationError(path, 'expected exactly one of allowLocal, add, remove or dismissReset')
  if ('allowLocal' in record) return { allowLocal: isBoolean(record.allowLocal, `${path}.allowLocal`) }
  if ('dismissReset' in record) {
    if (record.dismissReset !== true) throw new ValidationError(`${path}.dismissReset`, 'expected true')
    return { dismissReset: true }
  }
  if ('add' in record) {
    return { add: goalShape({ site: browserSiteKey, kind: browserAccessKind, decision: literalUnion('allow', 'block') })(record.add, `${path}.add`) }
  }
  if ('remove' in record) return { remove: goalShape({ site: browserSiteKey, kind: browserAccessKind })(record.remove, `${path}.remove`) }
  throw new ValidationError(path, 'expected exactly one of allowLocal, add, remove or dismissReset')
}

/** How many starts a day an MCP client may be allowed: a whole number, 1 through the cap. */
const mcpDailyStarts: Validator<number> = (value, path = '') => {
  const number = goalInteger(1)(value, path)
  if (number > MCP_DAILY_STARTS_MAX) throw new ValidationError(path, `expected at most ${MCP_DAILY_STARTS_MAX}`)
  return number
}

/** Read-only Insight accepts selectors, never values the host is responsible for measuring. */
const insightMillis: Validator<number> = (value, path = '') => {
  const number = isNumber(value, path)
  if (!Number.isSafeInteger(number) || number < 0) throw new ValidationError(path, 'expected a non-negative safe millisecond timestamp')
  return number
}
const insightQuery = (value: unknown, path = '') => {
  const query = goalShape({ root: atMost(4096, isFilled), from: insightMillis, to: insightMillis, runtime: optional(isString) })(value, path)
  if (query.from >= query.to) throw new ValidationError(path, 'expected from before to')
  if (query.to - query.from > 90 * 86_400_000) throw new ValidationError(path, 'expected a range of at most 90 days')
  return query
}
const insightSelector = goalShape({
  agent: goalIdentifier,
  origin: literalUnion('project', 'user', 'builtin'),
  briefDigest: nullableString,
  seat: (value: unknown, path = '') => value === null ? null : flowSeatValidator(value, path),
})
const distinctGoals = (limit: number): Validator<string[]> => (value, path = '') => {
  const goals = arrayOf(goalId)(value, path)
  if (goals.length === 0 || goals.length > limit || new Set(goals).size !== goals.length) {
    throw new ValidationError(path, `expected 1 to ${limit} distinct Goal ids`)
  }
  return goals
}
const insightGoals = distinctGoals(50)
const insightCompare = (value: unknown, path = '') => {
  const object = isObject(value, path)
  const query = insightQuery({ root: object.root, from: object.from, to: object.to }, path)
  const read = goalShape({ root: atMost(4096, isFilled), from: insightMillis, to: insightMillis, runtime: optional(isString), goals: insightGoals, left: insightSelector, right: insightSelector })(value, path)
  if (query.from !== read.from || query.to !== read.to) throw new ValidationError(path, 'invalid Insight range')
  return read
}
const insightValidators = {
  'insight/goal': goalShape({ goal: goalId }),
  'insight/goals': goalShape({ goals: distinctGoals(INSIGHT_GOALS_LIMIT) }),
  'insight/usage': insightQuery,
  'insight/agent': withWorkspaceFolder(goalShape({ root: optional(atMost(4096, isFilled)), agent: goalIdentifier, origin: literalUnion('project', 'user', 'builtin') })),
  'insight/compare': insightCompare,
  'insight/order/preview': withWorkspaceFolder(goalShape({
    root: atMost(4096, isFilled), from: insightMillis, to: insightMillis, goals: insightGoals,
    left: insightSelector, right: insightSelector, agent: goalIdentifier, origin: literalUnion('project', 'user', 'builtin'), current: optional(seatListValidator),
  })),
  'insight/order/apply': goalShape({ stamp: atMost(256, isFilled) }),
}

/**
 * Per-method params validators. A method missing from this table is rejected,
 * so the table doubles as the host's method allowlist.
 */
const provenanceRoot: Validator<string> = (value, path = '') => {
  const text = isString(value, path)
  if (!text.length || text.length > 4096 || text.includes('\x00')) {
    throw new ValidationError(path, 'expected a project root')
  }
  return text
}
const provenanceOptionalRoot: Validator<string | undefined> = (value, path = '') =>
  value === undefined ? undefined : provenanceRoot(value, path)

const provenanceShas: Validator<string[]> = (value, path = '') => {
  if (!Array.isArray(value) || value.length > 1000 || value.some((sha) =>
    typeof sha !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha),
  )) {
    throw new ValidationError(path, 'expected at most 1000 full object ids')
  }
  return [...new Set(value)] as string[]
}
const provenanceSeat: Validator<string> = (value, path = '') => {
  const text = isString(value, path)
  if (!text.length || text.length > 200 || /[\x00-\x1f\x7f]/.test(text)) {
    throw new ValidationError(path, 'expected a Seat id')
  }
  return text
}

const planFeeInputValidator = shape({
  amount: isNumber,
  currency: isString,
  period: literalUnion('month', 'year'),
})
const planBudgetInputValidator = shape({
  amount: isNumber,
  currency: isString,
})

const literalTrue: Validator<true> = (value, path = '') => {
  if (value !== true) throw new ValidationError(path, 'expected true')
  return true
}
const phoneTier = literalUnion('read', 'run', 'answer', 'screen', 'signIn')
/** One change a call: a device's whole list, one switch of a browser's, or its older words agreed to again. */
const phoneDeviceUpdate: Validator<HostParams<'phone/device/update'>> = (value, path = '') => {
  const { device, tiers, turn, agree } = shape({ device: phoneText(64), tiers: optional(arrayOf(phoneTier)), turn: optional(shape({ tier: literalUnion('run', 'answer'), on: isBoolean })), agree: optional(literalTrue) })(value, path)
  if ([tiers, turn, agree].filter(change => change !== undefined).length !== 1) throw new ValidationError(path, 'expected one change to the device')
  return turn ? { device, turn } : agree ? { device, agree } : { device, tiers: tiers! }
}

/*
 * The phone screen's bounds (docs/phone-screen.md). A refusal never repeats what was sent: text events carry
 * passwords and one-time codes, and a link can carry a token, so no message below quotes a value.
 */
const screenAt = (path: string, key: string) => path ? `${path}.${key}` : key
// The protocol runs in the window as well as the host, so bytes are counted without Node's Buffer.
const utf8Length = (value: string) => new TextEncoder().encode(value).byteLength
const screenOneOf = <const T extends readonly string[]>(...allowed: T): Validator<T[number]> => (value, path = '') => {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) throw new ValidationError(path, `expected one of ${allowed.join(' | ')}`)
  return value as T[number]
}
const screenNumber = (min: number, max: number, whole = false): Validator<number> => (value, path = '') => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || (whole && !Number.isInteger(value)))
    throw new ValidationError(path, `expected ${whole ? 'a whole number' : 'a number'} from ${min} to ${max}`)
  return value
}
const screenBytes = (min: number, max: number, what: string): Validator<string> => (value, path = '') => {
  if (typeof value !== 'string') throw new ValidationError(path, `expected ${what}`)
  const bytes = utf8Length(value)
  if (bytes < min || bytes > max) throw new ValidationError(path, `expected ${what} of ${min} to ${max} UTF-8 bytes`)
  return value
}
const screenId = screenNumber(1, SCREEN_LIMITS.u32, true)
const screenUnit = screenNumber(0, 1)
const screenButton = screenOneOf('left', 'right')
const screenModifiers: Validator<ScreenModifier[]> = (value, path = '') => {
  if (!Array.isArray(value) || value.length > SCREEN_LIMITS.modifiers) throw new ValidationError(path, `expected at most ${SCREEN_LIMITS.modifiers} modifiers`)
  const modifier = screenOneOf('command', 'option', 'control', 'shift')
  return [...new Set(value.map((entry, index) => modifier(entry, `${path}[${index}]`)))]
}
const screenViewport: Validator<ScreenViewport> = phoneShape({
  width: screenNumber(SCREEN_LIMITS.viewportMin, SCREEN_LIMITS.viewportMax),
  height: screenNumber(SCREEN_LIMITS.viewportMin, SCREEN_LIMITS.viewportMax),
  pixelScale: screenNumber(SCREEN_LIMITS.pixelScaleMin, SCREEN_LIMITS.pixelScaleMax),
  textScale: screenNumber(SCREEN_LIMITS.textScaleMin, SCREEN_LIMITS.textScaleMax),
})
const screenRegion: Validator<ScreenRegion> = phoneShape({
  x: screenNumber(0, 1),
  y: screenNumber(0, 1),
  width: screenNumber(SCREEN_LIMITS.regionMin, 1),
  height: screenNumber(SCREEN_LIMITS.regionMin, 1),
})
/** `true`, the only value a flag that is asked for by being there may take. */
const screenTrue: Validator<true> = (value, path = '') => {
  if (value !== true) throw new ValidationError(path, 'expected true')
  return true
}
const screenInputs: Record<ScreenInput['k'], Validator<ScreenInput>> = {
  pointer: phoneShape({ k: screenOneOf('pointer'), phase: screenOneOf('down', 'move', 'up'), x: screenUnit, y: screenUnit, button: screenButton }),
  click: phoneShape({ k: screenOneOf('click'), x: screenUnit, y: screenUnit, button: screenButton, count: screenNumber(1, 3, true) as Validator<1 | 2 | 3> }),
  scroll: phoneShape({ k: screenOneOf('scroll'), x: screenUnit, y: screenUnit, dx: screenNumber(-SCREEN_LIMITS.scroll, SCREEN_LIMITS.scroll), dy: screenNumber(-SCREEN_LIMITS.scroll, SCREEN_LIMITS.scroll) }),
  text: phoneShape({ k: screenOneOf('text'), text: screenBytes(1, SCREEN_LIMITS.textBytes, 'text') }),
  key: phoneShape({ k: screenOneOf('key'), key: screenBytes(1, SCREEN_LIMITS.keyBytes, 'a key name'), modifiers: screenModifiers }),
}
const screenInput: Validator<ScreenInput> = (value, path = '') => {
  const source = isObject(value, path)
  return screenInputs[screenOneOf('pointer', 'click', 'scroll', 'text', 'key')(source.k, screenAt(path, 'k'))](source, path)
}
const screenEvents: Validator<ScreenInput[]> = (value, path = '') => {
  if (!Array.isArray(value) || value.length < 1 || value.length > SCREEN_LIMITS.eventsPerCall) throw new ValidationError(path, `expected 1 to ${SCREEN_LIMITS.eventsPerCall} events`)
  return value.map((entry, index) => screenInput(entry, `${path}[${index}]`))
}
/** A bundle id as macOS spells one; dots are not required (some apps have none). */
export const screenBundleId: Validator<string> = (value, path = '') => {
  if (typeof value !== 'string' || value.length < 1 || value.length > SCREEN_LIMITS.bundleIdChars || !/^[A-Za-z0-9.-]+$/.test(value))
    throw new ValidationError(path, `expected a bundle id of 1 to ${SCREEN_LIMITS.bundleIdChars} letters, digits, dots and hyphens`)
  return value
}
/** The apps one `screen/icons` call names: 1 to 64 bundle ids. */
const screenBundleIds: Validator<string[]> = (value, path = '') => {
  if (!Array.isArray(value) || value.length < 1 || value.length > SCREEN_LIMITS.iconsPerCall) throw new ValidationError(path, `expected 1 to ${SCREEN_LIMITS.iconsPerCall} bundle ids`)
  return value.map((entry, index) => screenBundleId(entry, `${path}[${index}]`))
}
/** An http or https link with no spaces or control characters, at most 2,048 UTF-8 bytes. */
export const screenUrl: Validator<string> = (value, path = '') => {
  const refuse = () => new ValidationError(path, `expected an http or https link of at most ${SCREEN_LIMITS.urlBytes} UTF-8 bytes, with no spaces`)
  if (typeof value !== 'string' || !value || utf8Length(value) > SCREEN_LIMITS.urlBytes || /[\s\u0000-\u001f\u007f-\u009f]/u.test(value) || !/^https?:\/\//i.test(value)) throw refuse()
  let url: URL
  try { url = new URL(value) } catch { throw refuse() }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname) throw refuse()
  return value
}
const screenOpen: Validator<ScreenOpen> = (value, path = '') => {
  const open = phoneShape({ bundleId: optional(screenBundleId), url: optional(screenUrl) })(value, path)
  if (open.bundleId === undefined && open.url === undefined) throw new ValidationError(path, 'expected a bundle id, a link, or both')
  return open.bundleId === undefined ? { url: open.url } : open.url === undefined ? { bundleId: open.bundleId } : { bundleId: open.bundleId, url: open.url }
}
const screenCaller = { device: optional(parseLeadDeviceRef) }
const screenStart: Validator<ScreenStartParams> = (value, path = '') => {
  const start = phoneShape({ ...screenCaller, window: optional(screenId), open: optional(screenOpen), viewport: screenViewport, takeOver: optional(isBoolean) })(value, path)
  if ((start.window === undefined) === (start.open === undefined)) throw new ValidationError(path, 'expected exactly one of window and open')
  return start as ScreenStartParams
}
/** Phone cards: the block set a phone draws, a card's name, a button's name and a piece of an artifact. */
const phoneBlockSet: Validator<number> = (value, path = '') => {
  const number = isNumber(value, path)
  if (!Number.isSafeInteger(number) || number < 1 || number > 1000) throw new ValidationError(path, 'expected a whole number from 1 to 1000')
  return number
}
const phoneCardName: Validator<string> = (value, path = '') => {
  const text = isString(value, path)
  if (!PHONE_CARD_NAME.test(text)) throw new ValidationError(path, 'expected a card name')
  return text
}
const phoneCardButton: Validator<string> = (value, path = '') => {
  const text = isString(value, path)
  if (!PHONE_CARD_BUTTON.test(text)) throw new ValidationError(path, 'expected a button name')
  return text
}
const phoneMediaOffset: Validator<number> = (value, path = '') => {
  const number = isNumber(value, path)
  if (!Number.isSafeInteger(number) || number < 0) throw new ValidationError(path, 'expected a whole number from 0')
  return number
}
const phoneMediaLength: Validator<number> = (value, path = '') => {
  const number = isNumber(value, path)
  if (!Number.isSafeInteger(number) || number < 0 || number > PHONE_CARD_MEDIA_PIECE_BYTES) {
    throw new ValidationError(path, `expected a whole number from 0 to ${PHONE_CARD_MEDIA_PIECE_BYTES}`)
  }
  return number
}
const phoneTriageLimit: Validator<number> = (value, path = '') => {
  const number = isNumber(value, path)
  if (!Number.isSafeInteger(number) || number < 1 || number > 100) throw new ValidationError(path, 'expected a whole number from 1 to 100')
  return number
}
const capabilityGrantOrNull: Validator<CapabilityGrant | null> = (value, path = '') => {
  if (value === null) return null
  const grant = parseGrant(value)
  if (!grant) throw new ValidationError(path, 'not a version 1 grant')
  return grant
}
const paramsValidators: Record<HostMethodName, Validator<unknown>> = {
  'account/status': shape({}),
  'account/signIn': shape({}),
  'account/recoverStorage': shape({}),
  'account/openSignIn': shape({}),
  'account/cancel': shape({}),
  'account/delete': shape({ accountId: optional(atMost(256, isFilled)), signInGeneration: atMost(200, isFilled) }),
  'account/signOut': shape({ localOnly: optional(isBoolean) }),
  'account/unlinkPhone': shape({ deviceId: (value, path = '') => {
    const id = isString(value, path)
    if (!/^[A-Za-z0-9_-]{21}[AQgw]$/.test(id)) throw new ValidationError(path, 'expected a device id')
    return id
  } }),
  'account/updateProfile': (value, path = '') => {
    const source = isObject(value, path)
    if (Object.keys(source).some(key => key !== 'nickname')) throw new ValidationError(path, 'expected only nickname')
    const nickname = source['nickname']
    if (nickname === null) return { nickname: null }
    const name = isString(nickname, path + '.nickname').trim()
    if (!name || name.length > 80) throw new ValidationError(path, 'expected a name of 1 to 80 characters')
    return { nickname: name }
  },
  'account/renameDesk': shape({ name: (value, path = '') => {
    const name = isString(value, path).trim()
    if (!name || name.length > 80) throw new ValidationError(path, 'expected a name of 1 to 80 characters')
    return name
  } }),
  'account/setReachable': shape({ reachable: isBoolean }),

  'phone/state': parseLeadEmpty,
  'phone/starts/get': parseLeadEmpty,
  'phone/starts/set': goalShape({ revision: goalInteger(0), mayStart: optional(isBoolean), dailyStarts: optional(phoneDailyStarts) }),
  'phone/pairing': shape({ kind: optional(literalUnion('phone', 'browser', 'assistant')) }),
  'phone/allow': shape({ id: isString, tiers: optional(arrayOf(phoneTier)) }),
  'phone/deny': shape({ id: isString }),
  'phone/revoke': shape({ device: isString }),
  'phone/unpair': phoneShape({ device: optional(parseLeadDeviceRef), phone: optional(phoneText(256)) }),
  // The phone's own report rides the ask: whether the app may notify, whether the account took its registration, and
  // whether the phone is signed in to an account at all.
  'phone/alerts/read': phoneShape({ device: optional(parseLeadDeviceRef), phone: optional(phoneText(256)),
    notifications: optional(literalUnion('allowed', 'denied', 'notAsked')), registered: optional(isBoolean),
    account: optional(literalUnion('signedIn', 'signedOut')) }),
  'phone/device/update': phoneDeviceUpdate,
  'phone/sessions/list': shape({ state: optional(literalUnion('running', 'needs-you', 'done', 'archived')), limit: optional(isNumber), cursor: optional(isString) }),
  'phone/teams/list': shape({ limit: optional(isNumber) }),
  'phone/dashboard/read': shape({ range: optional(literalUnion('today', '7d', '30d')) }),
  'phone/sessions/search': shape({ v: phoneSearchVersion, query: phoneSearchQuery, limit: optional(phoneSearchLimit), archived: optional(isBoolean) }),
  'phone/cards/list': phoneShape({ blockSet: optional(phoneBlockSet) }),
  'phone/cards/read': phoneShape({ plugin: phoneText(128), card: phoneCardName, blockSet: optional(phoneBlockSet) }),
  'phone/cards/media': phoneShape({ plugin: phoneText(128), card: phoneCardName, artifact: phoneText(128), offset: optional(phoneMediaOffset),
    length: optional(phoneMediaLength) }),
  'phone/cards/press': phoneShape({ plugin: phoneText(128), card: phoneCardName, button: phoneCardButton }),
  'phone/cards/answer': phoneShape({ ask: phoneText(64), yes: isBoolean }),
  'phone/cards/notes': phoneShape({ device: optional(parseLeadDeviceRef), phone: optional(phoneText(256)) }),
  'phone/cards/mute': phoneShape({ plugin: phoneText(128), muted: isBoolean, device: optional(parseLeadDeviceRef), phone: optional(phoneText(256)) }),
  'phone/signin/list': phoneShape({ agent: optional(phoneText(200)), device: optional(parseLeadDeviceRef), phone: optional(phoneText(256)) }),
  'phone/signin/start': phoneShape({ agent: phoneText(200), way: phoneText(200), device: optional(parseLeadDeviceRef), phone: optional(phoneText(256)) }),
  'phone/signin/code': phoneShape({ id: phoneText(64), code: phoneText(PHONE_SIGN_IN_CODE_LIMIT), device: optional(parseLeadDeviceRef), phone: optional(phoneText(256)) }),
  'phone/signin/cancel': phoneShape({ id: phoneText(64), device: optional(parseLeadDeviceRef), phone: optional(phoneText(256)) }),
  'workspace/read': phoneShape({ refreshUsage: optional(isBoolean) }),
  'workspace/sessions/list': phoneShape({ archived: optional(isBoolean), cursor: optional(phoneText(2048)), limit: optional(phonePageLimit) }),
  'workspace/team/start': phoneShape({ goal: phoneText(4000), project: phoneText(120), flow: phoneText(128), key: optional(phoneStartKey),
    device: optional(parseLeadDeviceRef), phone: optional(phoneText(256)) }),
  'workspace/team/flows': phoneShape({ project: phoneText(120), device: optional(parseLeadDeviceRef), phone: optional(phoneText(256)) }),
  'workspace/team/preview': phoneShape({ project: phoneText(120), flow: phoneText(128), revision: phoneText(64), goal: phoneFlowGoal, key: phoneStartKey,
    device: optional(parseLeadDeviceRef), phone: optional(phoneText(256)) }),
  'workspace/team/receipt': phoneShape({ key: phoneStartKey, device: optional(parseLeadDeviceRef), phone: optional(phoneText(256)) }),
  'workspace/team/run/read': phoneShape({ id: phoneText(128), device: optional(parseLeadDeviceRef), phone: optional(phoneText(256)) }),
  'workspace/team/changes': phoneShape({ id: phoneText(128) }),
  'workspace/team/stop': phoneShape({ id: phoneText(128), run: phoneText(128), key: phoneStartKey, device: optional(parseLeadDeviceRef), phone: optional(phoneText(256)) }),
  'workspace/session/start': phoneShape({ images: optional(phoneImages), text: phoneText(32_000), project: optional(phoneText(120)), worktree: optional(isBoolean), agent: optional(phoneText(120)), model: optional(phoneText(300)), effort: optional(literalUnion('low', 'medium', 'high', 'extra')), permissions: optional(phonePermissionPicks), key: optional(phoneStartKey), device: optional(parseLeadDeviceRef), phone: optional(phoneText(256)) }),
  'workspace/agent/models': phoneShape({ agent: phoneText(120), project: optional(phoneText(120)) }),
  'workspace/session/continueInCopy': phoneShape({ images: optional(phoneImages), id: phoneText(300), text: phoneText(32_000), key: phoneStartKey, device: optional(parseLeadDeviceRef), phone: optional(phoneText(256)) }),
  'workspace/session/send': phoneShape({ images: optional(phoneImages), id: phoneText(300), text: phoneText(32_000), key: optional(phoneStartKey), device: optional(parseLeadDeviceRef), phone: optional(phoneText(256)) }),
  'workspace/session/option': phoneShape({ id: phoneText(300), optionId: phoneText(120), value: phoneText(300) }),
  'workspace/session/model': (value, path = '') => {
    const params = phoneShape({ id: phoneText(300), model: optional(phoneText(300)), effort: optional(literalUnion('low', 'medium', 'high', 'extra')), device: optional(parseLeadDeviceRef), phone: optional(phoneText(256)) })(value, path)
    if (params.model === undefined && params.effort === undefined) throw new ValidationError(`${path}.model`, 'names a model, an effort or both')
    return params
  },
  'workspace/session/rename': phoneShape({ id: phoneText(300), title: (value, path) => phoneText(200)(value, path).trim() }),
  'workspace/session/archive': phoneShape({ id: phoneText(300), archived: isBoolean }),
  'workspace/session/pin': phoneShape({ id: phoneText(300), pinned: isBoolean }),
  'workspace/session/delete': phoneShape({ id: phoneText(300) }),
  'workspace/stop': phoneShape({ id: phoneText(300), turn: optional(phoneText(120)) }),
  'workspace/session/queue': (value, path = '') => {
    const params = phoneShape({ id: phoneText(300), action: literalUnion('continue', 'discard', 'now'), reply: optional(phoneText(120)), rev: optional(phoneText(40)), device: optional(parseLeadDeviceRef), phone: optional(phoneText(256)) })(value, path)
    // Continue releases the whole queue; only a discard can be about one reply.
    if (params.action === 'continue' && params.reply !== undefined) throw new ValidationError(`${path}.reply`, 'continue takes no reply')
    if (params.rev !== undefined && params.reply === undefined) throw new ValidationError(`${path}.rev`, 'rev is of the reply that is named')
    // Now is about one waiting reply, named.
    if (params.action === 'now' && params.reply === undefined) throw new ValidationError(`${path}.reply`, 'now names the reply to send')
    return params
  },
  'workspace/session/steer': phoneShape({ id: phoneText(300), text: phoneText(32_000), key: phoneStartKey, turn: optional(phoneText(120)), device: optional(parseLeadDeviceRef), phone: optional(phoneText(256)) }),
  'workspace/session/unread': phoneShape({ id: phoneText(300) }),
  'workspace/session/tasks': phoneShape({ id: phoneText(300) }),
  'workspace/session/task/stop': phoneShape({ id: phoneText(300), task: phoneText(300), token: phoneText(64) }),
  'workspace/team/findings': phoneShape({ id: phoneText(128) }),
  'workspace/team/findings/decide': phoneShape({
    id: phoneText(128), stamp: goalHex([64]), key: phoneStartKey, back: phoneFindingChoices, dismiss: phoneFindingChoices,
    device: optional(parseLeadDeviceRef), phone: optional(phoneText(256)),
  }),
  'workspace/team/check/preview': phoneShape({ id: phoneText(128), check: phoneText(120), key: phoneStartKey, device: optional(parseLeadDeviceRef), phone: optional(phoneText(256)) }),
  'workspace/team/check/retry': phoneShape({ id: phoneText(128), check: phoneText(120), key: phoneStartKey, device: optional(parseLeadDeviceRef), phone: optional(phoneText(256)) }),
  'workspace/session/changes': phoneShape({ id: phoneText(300) }),
  'workspace/thread/photos': phoneShape({ id: phoneText(300), row: phoneText(100) }),
  'workspace/thread/read': shape({ id: isString, questionOptions: optional(literalTrue) }),
  'workspace/session/opened': phoneShape({ id: phoneText(300) }),
  'workspace/team/wrap': phoneShape({ team: phoneText(300) }),
  // `notice`: a push's own id, 1 to 64 characters as `PushPlaintext.id` is.
  'workspace/question/answer': phoneShape({
    id: phoneText(120), session: phoneText(300), decline: optional(literalTrue),
    answers: arrayOf(phoneShape({ choices: arrayOf(phoneText(4)), text: optional(phoneText(10_000)) })),
  }),
  'workspace/approval/decide': shape({ id: isString, session: isString, allow: isBoolean, scope: optional(literalUnion('once', 'session')), notice: optional(atMost(64, isFilled)), reason: optional(phoneText(TYPED_ANSWER_MAX)), device: optional(parseLeadDeviceRef), phone: optional(phoneText(256)) }),
  'lead/usage/summary': phoneShape({}),
  'lead/desk/summary': phoneShape({ limit: (value, path = '') => {
    if (value === undefined) return undefined
    const limit = isNumber(value, path)
    if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw new ValidationError(path, 'expected an integer from 1 to 20')
    return limit
  } }),
  'lead/chat/list': phoneShape({ project: optional(phoneText(4096)), cursor: optional(phoneText(2048)), limit: optional((value, path = '') => {
    const limit = isNumber(value, path)
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new ValidationError(path, 'expected an integer from 1 to 50')
    return limit
  }) }),
  'lead/chat/read': phoneShape({ id: phoneText(300) }),
  'lead/chat/start': phoneShape({ lines: optional(parseLeadProofAsks), commit: optional(phoneText(512)), text: phoneText(16_384), agent: optional(phoneText(300)), model: optional(phoneText(300)), project: optional(phoneText(4096)), moveFrom: optional(phoneText(300)), quote: optional((value, path = '') => {
    const ids = arrayOf((value, at = '') => {
      const id = phoneText(256)(value, at)
      if (!/^[A-Za-z0-9._:/@-]+$/.test(id)) throw new ValidationError(at, 'expected a message id')
      return id
    })(value, path)
    if (ids.length < 1 || ids.length > 3 || new Set(ids).size !== ids.length) throw new ValidationError(path, 'expected 1 to 3 unique message ids')
    return ids
  }), effectId: optional(phoneText(256)), cause: optional(literalUnion('person', 'automatic')), ledgerItem: optional((value, path = '') => {
    const id = phoneText(64)(value, path)
    if (!/^work-[1-9][0-9]{0,8}$/.test(id)) throw new ValidationError(path, 'expected a work id such as work-3')
    return id
  }) }),
  'lead/chat/send': phoneShape({ id: phoneText(300), text: phoneText(16_384), retryAt: optional(literalUnion('reset')), effectId: optional(phoneText(256)), cause: optional(literalUnion('person', 'automatic')) }),
  'lead/chats/resetControl': parseLeadEmpty,
  'lead/chats/control': parseLeadEmpty,
  'lead/chat/takeOver': phoneShape({ id: phoneText(300) }),
  'lead/chat/handBack': phoneShape({ id: phoneText(300) }),

  'lead/chat/stop': phoneShape({ id: phoneText(300), effectId: optional(phoneText(256)) }),
  'lead/thread/read': parseLeadEmpty,
  'lead/thread/send': parseLeadThreadSend,
  'lead/thread/waiting': parseLeadWaitingChange,
  'lead/card/decide': parseLeadCardDecision,
  'lead/approval/revoke': parseLeadApprovalRevoke,
  'lead/action/perform': parseLeadActionInput,
  'lead/mentionBudget/read': parseLeadEmpty,
  'lead/mentionBudget/configure': shape({ dailyCapUsdMicros: nonNegativeSafeInteger }),
  'lead/settings/read': parseLeadEmpty,
  // This parser admits only dex/lex for name; the owner keeps credentials exclusive.
  'lead/settings/update': parseLeadSettingsUpdate,
  'lead/stop': parseLeadResume,
  'lead/resume': parseLeadResume,
  'lead/steer': (value, path = '') => {
    // The window sends its words. A phone's call also carries its key, and the caller the link filled in.
    const { key, device, phone, ...words } = isObject(value, path) as Record<string, unknown>
    return {
      ...parseLeadSteerInput(words, path),
      ...(key === undefined ? {} : { key: phoneStartKey(key, `${path}.key`) }),
      ...(device === undefined ? {} : { device: parseLeadDeviceRef(device, `${path}.device`) }),
      ...(phone === undefined ? {} : { phone: phoneText(256)(phone, `${path}.phone`) }),
    }
  },
  'lead/wakes/read': parseLeadEmpty,
  'lead/repeat/control': parseLeadRepeatControl,
  'lead/budget/raise': parseLeadBudgetRaise,
  'lead/spendLimit/set': parseLeadSpendLimitSet,
  'lead/schedule/read': parseLeadEmpty,
  'lead/schedule/update': parseLeadScheduleUpdate,
  'lead/memory/read': parseLeadEmpty,
  'lead/memory/update': parseLeadMemoryUpdate,
  'lead/context/read': parseLeadEmpty,
  'lead/context/compact': parseLeadEmpty,
  'lead/context/use': parseLeadEmpty,
  'lead/inbox/read': parseLeadEmpty,
  'provenance/commits': shape({ root: provenanceRoot, shas: provenanceShas }),
  'provenance/status': shape({ root: provenanceOptionalRoot }),
  'provenance/capture': shape({ root: provenanceRoot, enabled: isBoolean }),
  'provenance/retry': shape({ root: provenanceRoot }),
  'provenance/seat': shape({ root: provenanceRoot, seat: provenanceSeat }),
  'lane/preferences': goalShape({}),
  'lane/list': goalShape({}),
  'lane/preferences/set': (value, path = '') => {
    try { return lanePreferences(value) }
    catch (error) { throw new ValidationError(path, error instanceof Error ? error.message : String(error)) }
  },
  'lane/release': goalShape({ lane: goalIdentifier }),
  ...goalValidators,
  'memory/list': goalShape({ root: atMost(4096, isFilled), at: goalHex([40, 64]) }),
  'memory/read': goalShape({ root: atMost(4096, isFilled), citation: goalCitation }),
  ...findingValidators,
  ...triggerValidators,
  ...authoringValidators,
  ...insightValidators,
  'host/hello': shape({ clientVersion: isString }),
  'host/clock': (value, path = '') => {
    const input = isObject(value, path)
    if (Object.keys(input).length !== 0) throw new ValidationError(path, 'expected empty parameters')
    return {}
  },

  'runtime/resources': shape({}),
  'runtime/recycle': shape({ runtime: isString }),
  'runtime/health': shape({ runtime: isString }),
  'diagnostics/bundle': isObject,
  'runtime/warm': shape({ runtime: isString }),
  'runtime/lookAgain': shape({}),
  'runtime/models': shape({ runtime: isString }),
  'runtime/account': shape({ runtime: isString, background: optional(isBoolean) }),
  'runtime/limits': shape({ runtime: isString }),
  'usage/reports': isObject,
  'usage/refresh': shape({ runtime: optional(isString) }),
  'usage/ledger': shape({
    days: isNumber,
    runtime: optional(isString),
    groupBy: literalUnion('runtime', 'model', 'project'),
  }),
  'usage/scan': shape({ full: optional(isBoolean) }),
  'usage/plan/read': shape({ runtime: planRuntime, account: planAccount, plan: optionalNullable(isString) }),
  'carryOn/list': goalShape({}),
  'carryOn/decide': goalShape({
    incidentId: atMost(300, isFilled),
    question: optional(nonNegativeSafeInteger),
    choice: literalUnion(...CARRY_ON_DECISIONS),
    target: optional(atMost(300, isFilled)),
    always: isBoolean,
  }) as Validator<CarryOnDecision>,
  'usage/plan/set': shape({
    runtime: planRuntime,
    account: planAccount,
    fee: optionalNullable(planFeeInputValidator),
    budget: optionalNullable(planBudgetInputValidator),
  }),
  'runtime/options': shape({ runtime: isString }),
  'runtime/refreshCatalog': shape({ runtime: isString, background: optional(isBoolean), anyway: optional(isBoolean) }),
  'runtime/sessionDefaults': shape({
    runtime: isString,
    cwd: optional(isString),
    values: optional(recordOf(optionValueValidator)),
    fresh: optional(isBoolean),
    starting: optional(isBoolean),
  }),
  'runtime/options/set': shape({ runtime: isString, optionId: isString, value: optionValueValidator }),
  'runtime/skills': shape({ runtime: isString, cwd: optional(isString) }),
  'runtime/skills/setEnabled': shape({ runtime: isString, name: isString, path: optional(isString), enabled: isBoolean }),
  'runtime/hooks': shape({ runtime: isString, cwd: optional(isString) }),
  'library/sources/check': shape({
    names: (value, path = '') => {
      if (value === undefined) return undefined
      if (!Array.isArray(value) || value.length > 200) throw new ValidationError(path, 'expected at most 200 names')
      return arrayOf(atMost(200))(value, path)
    },
  }),
  'library/source/file': shape({ sourcePath: atMost(4096), path: atMost(4096) }),
  'library/source/fetch': shape({
    url: isString,
    ref: (value, path) => value === undefined ? undefined : isString(value, path),
    path: (value, path) => value === undefined ? undefined : isString(value, path),
  }),
  'library/read': shape({ cwd: optional(isString) }),
  'library/definition': shape({
    kind: isString,
    name: isString,
    path: isString,
    cwd: optional(isString),
  }),
  'library/usage': shape({}),
  'library/plan': shape({ cwd: optional(isString), intents: arrayOf(libraryIntentValidator) }),
  'library/apply': shape({ cwd: optional(isString), ops: arrayOf(libraryPlannedOpValidator) }),
  'library/mcp/test': shape({ name: atMost(512), path: atMost(4096), cwd: optional(isString), confirmed: optional(atMost(128)) }),
  // `null` is how a goal is cleared. `optional` turns it into undefined, and
  // the adapter clears only on null, so a clear arrived as nothing (#25).
  'session/goal': shape({ runtime: isString, sessionId: isString, objective: nullableString }),
  'session/reviewBase': shape({ runtime: isString, sessionId: isString }),
  'session/reviewParts': shape({ runtime: isString, sessionId: isString }),
  'session/reviewSince': shape({ runtime: isString, sessionId: isString, after: optional(isNumber) }),
  'session/reviewCommit': shape({ runtime: isString, sessionId: isString, sha: isString }),
  'audit/query': shape({ root: optional(isString), sinceDays: optional(isNumber) }),
  'credentials/list': isObject,
  'credentials/store': shape({ name: isString, value: isString }),
  'credentials/delete': shape({ ref: isString }),
  'runtime/apiKey/store': shape({ runtime: isString, methodId: isString, value: isString }),
  'runtime/apiKey/clear': shape({ runtime: isString, methodId: isString }),
  'routes/list': shape({ runtime: optional(isString) }),
  'routes/save': shape({
    id: optional(isString),
    name: isString,
    endpoint: isString,
    wireProtocol: isString,
    credentialRef: isString,
    model: optional(isString),
  }),
  'routes/delete': shape({ id: isString }),
  'runtime/login': shape({ runtime: isString, method: isString }),
  'runtime/login/cancel': shape({ runtime: isString, loginId: isString }),
  // `isString` names the type it expected, never the value it got, so a code refused here is not repeated.
  'runtime/login/code': shape({ runtime: isString, loginId: isString, code: isString }),
  'runtime/logout': shape({ runtime: isString }),
  'runtime/account/add': shape({
    runtime: isString,
    gateway: optional(shape({ name: isString, endpoint: isString, apiKey: isString })),
    name: optional(isString),
  }),
  'runtime/account/remove': shape({ runtime: isString }),

  'history/import': shape({ runtime: isString }),
  'history/cancel': shape({ runtime: isString }),
  'history/status': shape({ runtime: isString }),
  'history/removeImported': shape({ runtime: isString }),
  'storage/usage': shape({}),
  'storage/kept': shape({}),
  'storage/deletionsWaiting': shape({}),
  'storage/cleanupPreview': shape({ olderThanDays: storageAge, exclude: arrayOf(shape({ runtime: isString, sessionId: isString })) }),
  'storage/cleanup': shape({ olderThanDays: storageAge, exclude: arrayOf(shape({ runtime: isString, sessionId: isString })), includeDirty: isBoolean, inventoryToken: isString }),
  'history/clearCached': shape({}),
  'history/list': shape({
    runtimes: optional(arrayOf(isString)), repoRoot: optional(isString), query: optional(isString),
    includeHidden: optional(isBoolean), cursor: optional(isString),
    pageSize: optional((value, path) => {
      const size = goalInteger(1)(value, path)
      if (size > 500) throw new ValidationError(path ?? 'params.pageSize', 'pageSize must be at most 500')
      return size
    }),
  }),
  'session/deskWorked': shape({}),
  'session/index': shape({
    includeTeamSeats: optional(isBoolean),
    runtimes: optional(arrayOf(isString)),
    cursor: optional(isString),
    pageSize: optional((value, path) => {
      const size = goalInteger(1)(value, path)
      if (size > 500) throw new ValidationError(path ?? 'params.pageSize', 'pageSize must be at most 500')
      return size
    }),
    archived: optional(literalUnion('exclude', 'only')),
  }),
  'session/list': shape({
    runtime: isString,
    cursor: optional(isString),
    pageSize: optional(isNumber),
    cwd: optional(isString),
    archived: optional(literalUnion('exclude', 'only')),
  }),
  'session/search': shape({ runtime: isString, query: isString }),
  'transcripts/search': shape({ query: isString, includeTools: optional(isBoolean) }),
  'transcripts/searchPage': shape({ query: isString, includeTools: optional(isBoolean), namesOnly: optional(isBoolean), includeTeamSeats: optional(isBoolean) }),
  'backup/export': isObject,
  'backup/import': shape({ backup: isObject }),
  'backup/importChunk': shape({
    upload: atMost(64, isFilled), offset: nonNegativeSafeInteger,
    length: nonNegativeSafeInteger, text: atMost(BACKUP_CHUNK_CHARS),
  }),
  'brief/start': goalShape({
    brief: isFilled, cwd: optional(isFilled), seat: optional(flowSeatValidator), mode: optional(literalUnion('read', 'write', 'full')),
    commit: optional(isFilled), title: optional(isFilled), continue: optional(isFilled),
  }),
  'brief/list': goalShape({ project: optional(isFilled), active: optional(isBoolean) }),
  'brief/stop': goalShape({ run: isFilled }),
  'brief/changes': goalShape({ run: isFilled }),
  'brief/read': goalShape({ run: isFilled, wait: optional(isBoolean), timeoutMs: optional(screenNumber(0, 2_147_483_647)), seen: optional(flowWordList(1_000, atMost(64, isFilled))) }),
  'session/loadout': shape({ session: isString, runtime: optional(isString) }),
  'session/prepare-eviction': shape({ runtime: isString, sessionId: isString, identity: atMost(64, isString) }),
  'session/cache-snapshot': shape({ runtime: isString, sessionId: isString }),
  'session/conversation': shape({ runtime: isFilled, sessionId: isFilled }),
  'session/handoffText': shape({ runtime: isFilled, sessionId: isFilled }),
  'session/switchAgent': shape({ runtime: isFilled, sessionId: isFilled, targetRuntime: isFilled, attemptId: atMost(128, isFilled) }),
  'session/switchRecovery': (value, path) => {
    const parsed = shape({ runtime: isFilled, sessionId: isFilled, action: literalUnion('releaseAllocation', 'skipHandoff'), attemptId: optional(atMost(128, isFilled)) })(value, path)
    if (parsed.action === 'releaseAllocation' && parsed.attemptId === undefined || parsed.action === 'skipHandoff' && parsed.attemptId !== undefined)
      throw new ValidationError(`${path}.attemptId`, 'required only when releasing an allocation')
    return parsed
  },
  'session/read': shape({ runtime: isString, sessionId: isString, reopen: optional(onlyTrue) }),
  'session/create': shape({ mode: optional(literalUnion('test')), commit: optional(atMost(512, isFilled)), runtime: isString, options: withoutHostOnly(shape({ cwd: optional(isString) })), expectedFolder: optional(workspaceFolderBinding), start: optional(failedStartId) }),
  'session/startRecovery/list': shape({}),
  'session/startRecovery/begin': failedStartValidator,
  'session/startRecovery/save': failedStartValidator,
  'session/startRecovery/send': shape({ id: failedStartId, runtime: isString, sessionId: isString }),
  'session/startRecovery/remove': shape({ id: failedStartId }),
  'session/startRecovery/claim': shape({ id: failedStartId }),
  'session/startRecovery/takeBack': shape({ chat: optional(shape({ runtime: isString, sessionId: isString })), worktree: optional(isString) }),
  'session/resume': shape({ runtime: isString, sessionId: isString, options: optional(withoutHostOnly(isObject)), reading: optional(onlyTrue) }),
  'session/fork': shape({ runtime: isString, sessionId: isString, options: optional(withoutHostOnly(isObject)) }),
  'session/worktreePreview': shape({ runtime: isString, sessionId: isString }),
  'session/restoreWorktree': shape({ runtime: isString, sessionId: isString }),
  'session/keptWorktreesInUse': shape({}),
  'session/keptWorktreeReview': shape({ runtime: isString, sessionId: isString }),
  'session/worktreesAside': shape({}),
  'session/revealWorktree': shape({ runtime: isString, sessionId: isString }),
  'session/discardIgnoredWorktree': shape({ runtime: isString, sessionId: isString, stamp: isString }),
  'session/discardWorktreeStatus': shape({ runtime: isString, sessionId: isString, path: isString }),
  'session/discardWorktree': shape({ runtime: isString, sessionId: isString, stamp: isString }),
  'session/opened': shape({ runtime: isString, sessionId: isString }),
  'session/keepWaiting': shape({ runtime: isString, sessionId: isString, quietSince: (value, path = '') => {
    const at = isNumber(value, path)
    if (!Number.isSafeInteger(at) || at < 0) throw new ValidationError(path, 'expected a non-negative safe millisecond timestamp')
    return at
  } }),
  'session/markUnread': shape({ runtime: isString, sessionId: isString }),
  'session/pins': shape({}),
  'session/pin': shape({ runtime: isString, sessionId: isString, pinned: isBoolean }),
  'session/archive': shape({ runtime: isString, sessionId: isString, archived: isBoolean, stop: optional(isBoolean) }),
  'session/archivedRunning': shape({}),
  'session/remove': shape({ runtime: isString, sessionId: isString, removed: isBoolean }),
  'session/worktreeAfterRemove': shape({ runtime: isString, sessionId: isString }),
  'session/worktreeFacts': shape({ paths: arrayOf(isString) }),
  'session/delete': shape({ runtime: isString, sessionId: isString }),
  'session/close': shape({ runtime: isString, sessionId: isString, keepWorking: optional(isBoolean) }),
  'session/setTitle': shape({ runtime: isString, sessionId: isString, title: isString }),
  'session/settings': shape({ runtime: isString, sessionId: isString, patch: isObject }),
  'session/options/set': shape({
    runtime: isString,
    sessionId: isString,
    optionId: isString,
    value: optionValueValidator,
  }),
  'session/grant': shape({ runtime: isString, sessionId: isString }),
  'session/grant/set': shape({ runtime: isString, sessionId: isString, grant: capabilityGrantOrNull }),
  'session/rollback': shape({ runtime: isString, sessionId: isString, turns: isNumber }),
  'session/turnCommit': shape({ runtime: isString, sessionId: isString, turnId: isString }),
  'session/revertTurn': shape({
    runtime: isString,
    sessionId: isString,
    turnId: isString,
    direction: optional(literalUnion('undo', 'redo')),
    skipUnrecoverable: optional(isBoolean),
  }),
  'session/compact': shape({ runtime: isString, sessionId: isString }),
  'session/memory': shape({ runtime: isString, sessionId: isString, enabled: isBoolean }),
  'session/review': shape({
    runtime: isString,
    sessionId: isString,
    target: reviewRequestValidator,
  }),

  'turn/send': shape({ runtime: isString, sessionId: isString, input: arrayOf(userContentValidator) }),
  'turn/steer': shape({ runtime: isString, sessionId: isString, input: arrayOf(userContentValidator), relayed: optional(isBoolean), turn: optional(isString) }),
  'turn/interrupt': shape({ runtime: isString, sessionId: isString, turn: optional(isString) }),
  'turn/queue': (value, path = '') => {
    const params = shape({ runtime: isString, sessionId: isString, input: nonEmptyUserContent, sendAt: optional(queueSendAt), afterDeny: optional(onlyTrue), start: optional(failedStartId), merge: optional(shape({ path: isString, base: isString, branch: isString })) })(value, path)
    // A refusal's reason goes next; a time for later would contradict it.
    if (params.afterDeny && params.sendAt !== undefined) throw new ValidationError(`${path}.sendAt`, 'a reason for a refusal is sent next, never at a time')
    return params
  },
  'turn/queue/cancel': shape({ runtime: isString, sessionId: isString, id: isString, rev: optional(nonNegativeSafeInteger) }),
  'turn/queue/update': shape({ runtime: isString, sessionId: isString, id: isString, input: nonEmptyUserContent }),
  'turn/queue/move': shape({ runtime: isString, sessionId: isString, id: isString, to: isNumber }),
  'turn/queue/flush': shape({ runtime: isString, sessionId: isString }),
  'turn/queue/now': shape({ runtime: isString, sessionId: isString, id: isString, rev: optional(nonNegativeSafeInteger) }),
  'turn/queue/clear': shape({ runtime: isString, sessionId: isString, onlyUnconfirmed: optional(isBoolean) }),

  'tasks/list': shape({ runtime: isString, sessionId: isString }),
  'tasks/stop': shape({ runtime: isString, sessionId: isString, taskId: isString }),
  'tasks/clear': shape({ runtime: isString, sessionId: isString }),

  'jobs/list': isObject,
  'jobs/start': shape({ owner: atMost(200), kind: atMost(40), input: optional(isObject), runtime: optional(isString), sessionId: optional(isString) }),
  'jobs/stop': shape({ jobId: atMost(80) }),
  'jobs/read': shape({ jobId: atMost(80) }),
  'artifacts/read': shape({ owner: atMost(200), reference: atMost(80), offset: optional(nonNegativeSafeInteger), length: optional(nonNegativeSafeInteger) }),
  // The query's own fields are checked by the one parser the proposal uses too: an unknown one is refused, not dropped.
  'runRecord/read': (value, path = '') => {
    const { root, ...query } = isObject(value, path)
    return { root: provenanceRoot(root, path ? `${path}.root` : 'root'), ...parseRunRecordQuery(query, path) } satisfies { root: string } & RunRecordQuery
  },

  'approval/respond': shape({
    runtime: isString,
    sessionId: isString,
    approvalId: isString,
    decision: approvalDecisionValidator,
    reason: optional(atMost(TYPED_ANSWER_MAX, isFilled)),
  }),

  'acp/catalog': isObject,
  'acp/registry': isObject,
  'acp/register': shape({
    template: optional(isString),
    registry: optional(shape({ id: isString })),
    custom: optional(
      shape({
        name: isString,
        command: isString,
        args: optional(arrayOf(isString)),
        env: optional(recordOf(isString)),
        id: optional(isString),
      }),
    ),
  }),
  'acp/remove': shape({ runtime: isString }),
  'runtime/installs': shape({ runtime: isString }),
  'runtime/installs/use': shape({ runtime: isString, path: nullableString }),
  'acp/update': shape({ runtime: isString }),

  'workspace/recent': isObject,
  'workspace/commands/read': shape({ root: isString }),
  'workspace/commands/set': shape({ root: isString, run: optional(projectCommand), setup: optional(projectCommand) }),
  'workspace/repositories/read': shape({ root: isString, discover: optional(isBoolean) }),
  'workspace/repositories/set': shape({ root: isString, paths: arrayOf(isString) }),
  'workspace/repositories/pick': shape({ root: isString }),
  'workspace/verifyFolder': shape({ folder: workspaceFolderBinding }),
  'workspace/locate': shape({ paths: (value, path = '') => {
    const paths = arrayOf(atMost(4096))(value, path)
    if (paths.length > 500) throw new ValidationError(path, `expected at most 500 paths, got ${paths.length}`)
    return paths
  } }),
  'workspace/open': shape({ path: isString, expectedFolder: optional(workspaceFolderBinding), listed: optional(onlyTrue), restore: optional(onlyTrue), chosen: optional(onlyTrue), added: optional(onlyTrue) }),
  'workspace/forget': shape({ path: isString }),
  'workspace/reveal': shape({ path: isString }),
  'workspace/pick': isObject,
  'workspace/files': shape({
    root: isString,
    query: isString,
    limit: optional(isNumber),
    runtime: optional(isString),
  }),
  'workspace/browse': (value, path) => {
    const source = isObject(value, path)
    return source['mode'] === 'entries'
      ? shape({ mode: literalUnion('entries'), root: isString, path: optional(isString), runtime: optional(isString) })(value, path)
      : shape({ mode: optional(literalUnion('directories')), path: optional(isString), runtime: optional(isString) })(value, path)
  },
  'workspace/readFile': shape({
    path: isString,
    maxBytes: optional(isNumber),
    runtime: optional(isString),
    encoding: optional(literalUnion('utf8', 'base64')),
  }),
  'preview/ticket': shape({ path: isString, runtime: optional(isString) }),
  'workspace/stat': shape({ path: isString, runtime: optional(isString) }),
  'file/save': shape({
    path: isString,
    content: isString,
    expectedHash: isString,
    runtime: optional(isString),
  }),
  // A report is a tagged union, and the tag is what decides whether `hash` is
  // there — so it is checked by kind rather than as one shape with everything
  // optional, which would accept a `saved` with no hash.
  'editor/report': shape({
    event: taggedUnion<EditorEvent, 'kind'>('kind', {
      opened: shape({ kind: literalUnion('opened'), path: isString, at: isNumber }) as Validator<EditorEvent>,
      closed: shape({ kind: literalUnion('closed'), path: isString, at: isNumber }) as Validator<EditorEvent>,
      changed: shape({ kind: literalUnion('changed'), path: isString, at: isNumber }) as Validator<EditorEvent>,
      saved: shape({
        kind: literalUnion('saved'),
        path: isString,
        at: isNumber,
        hash: isString,
      }) as Validator<EditorEvent>,
    }),
  }),

  'terminal/open': shape({
    runtime: isString,
    cwd: isString,
    expectedFolder: optional(workspaceFolderBinding),
    size: shape({ rows: isNumber, cols: isNumber }),
    sessionId: optional(isString),
    command: optional((value, path) => typeof value === 'string' ? projectCommand(value, path) as string : arrayOf(isString)(value, path)),
    purpose: optional(literalUnion('browser-run')),
  }),
  'terminal/attach': shape({ terminalId: isString }),
  'terminal/write': shape({ terminalId: isString, data: isString }),
  'terminal/resize': shape({ terminalId: isString, size: shape({ rows: isNumber, cols: isNumber }) }),
  'terminal/stop': shape({ terminalId: isString }),
  'terminal/close': shape({ terminalId: isString }),

  'worktree/list': shape({ root: isString, expectedFolder: optional(workspaceFolderBinding) }),
  'worktree/create': shape({ root: isString, name: isString, base: optional(isString), fromDefault: optional(isBoolean), expectedFolder: optional(workspaceFolderBinding), start: optional(failedStartId) }),
  'worktree/draftState': shape({ path: isString, branch: isString, head: isString, settled: optional(isString), setup: optional(isString) }),
  'worktree/draftDrop': shape({ path: isString, root: isString, branch: isString, head: isString }),
  'worktree/startingPoint': shape({ root: isString, base: optional(isString), fromDefault: optional(isBoolean) }),
  'worktree/changes': shape({ path: isString, forRemoval: optional(isBoolean) }),
  'worktree/remove': shape({ path: isString, force: optional(isBoolean), expect: optional(isString), partlyInGit: optional(isString) }),
  'worktree/bringHome': shape({ path: isString, expect: optional(isString), partlyInGit: optional(isString) }),
  'worktree/mergeState': shape({ path: isString }),
  'worktree/mergeBack': shape({ path: isString, base: optional(isString), commit: optional(shape({ files: arrayOf(isString), message: isString })), seen: optional(shape({ branch: isString, tip: isString, mergeHead: nullableString, baseTip: optional(isString) })) }),
  'worktree/mergeCallOff': shape({ path: isString, runtime: isString, sessionId: isString }),
  'worktree/mergeAskAgain': shape({ path: isString, runtime: isString, sessionId: isString }),
  'worktree/mergeAnswered': shape({ path: isString, runtime: isString, sessionId: isString }),
  'worktree/sessionBranches': shape({ root: isString }),
  'worktree/deleteSessionBranches': shape({ root: isString, branches: arrayOf(shape({ name: isString, tip: isString })), force: optional(isBoolean) }),

  'team/state': shape({ room: isString }),
  'team/add': shape({
    room: isString,
    title: isString,
    detail: optional(isString),
    files: optional(arrayOf(isString)),
    dependsOn: optional(arrayOf(isNumber)),
    plan: optional(isNumber),
  }),
  'team/card-result': goalShape({ room: isFilled, id: isNumber }),
  'team/intent': shape({
    room: isString,
    id: isNumber,
    action: literalUnion('reopen', 'abandon', 'done', 'release', 'block'),
    /* What the person answered, on a card a flow addressed to them. `who:
       person` is a step and not an absence, and this is the word the next rule
       branches on — so the same warning as `reason` applies twice over: a verb
       on the wire type and not in this list is refused by the host, and
       nothing but a running app catches it. */
    outcome: optional(isString),
    context: optional(isString),
    /* Read on `block` and ignored by the rest. Adding the verb to the wire
       type and not to this list makes the host refuse it — and the refusal
       arrives as a rejected promise the surface reports as "the board is as it
       was", which is true and useless. Nothing but a running app can catch
       that: every test above the transport mocks the store. */
    reason: optional(isString),
  }),
  'team/post': shape({
    room: isString,
    text: isString,
    to: optional(shape({ runtime: isString, sessionId: isString })),
  }),
  'team/handout': shape({
    room: isString,
    template: isString,
    recipients: arrayOf(
      shape({ runtime: isString, sessionId: isString, vars: optional(recordOf(isString)) }),
    ),
  }),
  'team/messaging': shape({ room: isString, enabled: isBoolean }),
  'team/deliver': shape({ room: isString, entryId: isString }),
  'team/ask-review': shape({ room: isFilled }),
  'team/tell-fix': shape({ room: isFilled, card: isNumber }),
  'team/inbound': shape({
    runtime: isString,
    sessionId: isString,
    mode: literalUnion('accept', 'hold', 'refuse'),
  }),
  'team/peers': shape({ room: isString }),

  'team/rooms': shape({ root: isString }),

  'flow/list': shape({ root: isString }),
  'flow/read': shape({ root: isString, path: isString }),
  'flow/dry': shape({
    root: isString,
    source: isString,
    answers: optional(recordOf(arrayOf(isString))),
  }),
  'flow/start': shape({
    room: isString,
    source: isString,
    path: optional(isString),
    vars: optional(recordOf(isString)),
  }),
  'flow/stop': shape({ run: isString }),
  'flow/runs': shape({ room: isString }),

  'flow/catalog': goalShape({ root: isString }),
  'flow/source': goalShape({ root: isString, id: isFilled, origin: optional(literalUnion('project', 'user', 'plugin', 'builtin')) }),
  // Attachment decisions belong to the result. goalShape rejects a caller's
  // attachments, just as it rejects caller-supplied ceilings and evidence.
  'flow/preview': goalShape({
    pluginSource: optional(pluginFlowSource),
    continues: optional(isFilled),
    seats: optional(flowSeatOverrides),
    attended: optional(isBoolean),
    root: isString,
    source: atMost(256 * 1024),
    vars: optional(recordOf(isString)),
    retry: optional(shape({ run: isFilled, card: goalInteger(1) })),
    independent: optional(confirmedRoles),
  }),
  'flow/start-goal': withWorkspaceFolder(goalShape({
    returnAfterCreate: optional(isBoolean),
    seats: optional(flowSeatOverrides),
    attended: optional(isBoolean),
    root: isString,
    source: atMost(256 * 1024),
    token: isFilled,
    sentence: isString,
    vars: optional(recordOf(isString)),
    continues: optionalNullable(isFilled),
    goal: optional(startGoal),
    cause: optional(literalUnion('person', 'automatic')),
  })),
  'flow/execution': goalShape({ run: isFilled, lookForPullRequest: optional(isBoolean) }),
  'flow/branch-work': goalShape({ run: isFilled }),
  'flow/branch-work/merge': goalShape({ run: isFilled, branch: isFilled, revision: isFilled, destination: isFilled, base: isFilled }),
  'flow/person-card': goalShape({ room: isFilled, card: isNumber }),
  'flow/execution/stop': goalShape({ run: isFilled, reason: atMost(4096, isFilled) }),
  'flow/execution/source': goalShape({ run: isFilled }),
  // Consent is a host-minted token for this card's attempt and checkout; no caller-supplied command or revision.
  'flow/check/retry': goalShape({ run: isFilled, card: goalInteger(1), token: isFilled }),
  // A read of one card's recorded results: the run and the card name it, and nothing else can widen it.
  'flow/check/attempts': goalShape({ run: isFilled, card: goalInteger(1) }),
  'flow/answer/continue': goalShape({ run: isFilled }),
  'flow/review/candidates': goalShape({ run: isFilled, card: goalInteger(1) }),
  'flow/review/decide': goalShape({ run: isFilled, card: goalInteger(1), candidate: isFilled, verdict: isFilled, expectedBranch: optional(isFilled), merge: optional(isBoolean) }),
  'flow/review/again': goalShape({ run: isFilled, card: goalInteger(1), feedback: optional(atMost(WRITER_FEEDBACK_LIMIT, isFilled)) }),
  'flow/update/preview': goalShape({ root: isString, id: isFilled }),
  'flow/update/apply': goalShape({ root: isString, token: isFilled }),
  'flow/customize/preview': goalShape({ root: isString, id: isFilled }),
  'flow/customize/apply': goalShape({ root: isString, id: isFilled, token: isFilled }),

  'agent/list': withWorkspaceFolder(shape({ project: optional(isString) })),
  'agent/read': withWorkspaceFolder(shape({ id: isString, project: optional(isString) })),
  'agent/seat/dry': withWorkspaceFolder(shape({ ids: optional(arrayOf(isString)), project: optional(isString), intent: optional(literalUnion('start')) })),
  'agent/seat': withWorkspaceFolder(shape({
    id: isFilled,
    cwd: isFilled,
    project: optional(isString),
    expected: optional(agentEntrySelection),
    seats: optional(seatListValidator),
    permission: optional(grantValidator),
  })),
  'agent/seating/read': isObject,
  'agent/seating/set': shape({
    id: isFilled,
    seats: (value: unknown, path = '') => (value === null ? null : seatListValidator(value, path)),
    expected: optionalNullable(seatListValidator),
  }),
  'agent/create': withWorkspaceFolder(shape({
    name: atMost(AGENT_NAME_LIMIT, isFilled),
    description: optional(atMost(AGENT_DESCRIPTION_LIMIT)),
    ceiling: ceilingValidator,
    seat: flowSeatValidator,
    to: literalUnion('user', 'project'),
    project: optional(isString),
  })),
  'agent/ceiling/preview': withWorkspaceFolder(shape({
    id: isFilled,
    origin: literalUnion('user', 'project'),
    project: optional(isString),
    level: ceilingValidator,
  })),
  'agent/ceiling/write': withWorkspaceFolder(shape({
    id: isFilled,
    origin: literalUnion('user', 'project'),
    project: optional(isString),
    level: ceilingValidator,
    digest: isFilled,
  })),
  'agent/copy': withWorkspaceFolder(shape({
    id: isFilled,
    from: literalUnion('project', 'user', 'builtin'),
    to: literalUnion('user', 'project'),
    project: optional(isString),
  })),
  'agent/remove': withWorkspaceFolder(shape({ id: isFilled, origin: literalUnion('user', 'project'), project: optional(isString) })),
  'agent/reveal': withWorkspaceFolder(shape({
    id: isFilled,
    origin: optional(literalUnion('project', 'user', 'builtin')),
    project: optional(isString),
  })),

  // `goalShape`, not the plain `shape` most methods above use: decision 2 of
  // Task 5 is explicit that these particular methods reject an extra key
  // before dispatch — a ceiling, a digest, an "approved" or "loaded" flag, a
  // client can never plant on a request it does not own. `goalShape` is
  // exactly that check (already proven by every `goal/*` method above);
  // named for where it was first needed, not for what it is.
  'attachment/agent': withWorkspaceFolder(goalShape({
    id: isFilled,
    origin: literalUnion('project', 'user', 'builtin'),
    project: optional(isString),
  })),
  'attachment/edit/preview': withWorkspaceFolder(goalShape({
    id: isFilled,
    origin: literalUnion('user', 'project'),
    project: optional(isString),
    skills: arrayOf(isString),
    mcp: arrayOf(isString),
  })),
  'attachment/edit/write': withWorkspaceFolder(goalShape({
    id: isFilled,
    origin: literalUnion('user', 'project'),
    project: optional(isString),
    skills: arrayOf(isString),
    mcp: arrayOf(isString),
    digest: isFilled,
  })),
  'attachment/notes': withWorkspaceFolder(goalShape({
    id: isFilled,
    origin: literalUnion('project', 'user', 'builtin'),
    project: optional(isString),
  })),
  'attachment/notes/clear': withWorkspaceFolder(goalShape({
    id: isFilled,
    origin: literalUnion('user', 'project'),
    project: optional(isString),
    digest: isFilled,
  })),
  'attachment/review': withWorkspaceFolder(goalShape({
    id: isFilled,
    origin: literalUnion('project', 'user', 'builtin'),
    root: atMost(4096, isFilled),
    runtime: optional(isFilled),
  })),
  'attachment/approve': goalShape({ token: atMost(200, isFilled), acknowledgeHidden: optional(isBoolean) }),
  'attachment/seat': goalShape({ seat: isFilled }),

  'evidence/seat': shape({ runtime: isFilled, sessionId: isFilled }),
  'evidence/checks': shape({ project: isFilled }),
  'evidence/board': shape({ room: isFilled }),
  'evidence/check/run': shape({
    room: isFilled,
    card: isNumber,
    name: isFilled,
    seen: optional(isString),
    digest: optional(isString),
  }),

  'git/record/list': shape({ root: isString, branch: optional(isString), number: optional(goalInteger(1)), view: optional(literalUnion('all', 'outside', 'refused')), limit: optional(goalInteger(1)), before: optional(isString) }),
  'git/record/attribute': shape({ root: isString, branch: isString, sha: isString }),
  'git/status': shape({ root: isString, expectedFolder: optional(workspaceFolderBinding) }),
  'git/concludingMessage': shape({ root: isString }),
  'git/conflictMarkerSize': shape({ root: isString, path: isString }),
  'git/branches': withWorkspaceFolder(shape({ root: isString, withBase: optional(isBoolean) })),
  'git/checkout': shape({ root: isString, branch: isString, create: optional(isBoolean), leave: optional(isString) }),
  'walkthrough/read': shape({ runtime: isString, sessionId: isString, staged: isBoolean }),
  'walkthrough/write': shape({ runtime: isString, sessionId: isString, staged: isBoolean, change: isString }),
  'walkthrough/cancel': shape({ runtime: isString, sessionId: isString, staged: isBoolean, id: isString }),
  'git/diff': shape({ root: isString, path: optional(isString), staged: optional(isBoolean), uncommitted: optional(isBoolean) }),
  'git/log': shape({
    root: isString,
    scope: optional(literalUnion('all', 'head')),
    skip: optional(isNumber),
    limit: optional(isNumber),
    query: optional(isString),
    search: optional(literalUnion('message', 'author', 'sha', 'file')),
  }),
  'git/refs': shape({ root: isString }),
  'git/commit': shape({ root: isString, sha: isString }),
  'git/fileAtRevision': shape({ root: isString, sha: isString, path: isString }),
  'git/commitDiff': shape({ root: isString, sha: isString, path: isString }),
  'git/commitPatches': shape({ root: isString, shas: arrayOf(isString), merges: optional(isBoolean) }),
  'git/createBranch': shape({ root: isString, name: isString, at: isString, checkout: optional(isBoolean), leave: optional(isString) }),
  'git/commitAll': shape({ root: isString, message: isString, paths: optional(arrayOf(isString)) }),
  'git/stage': shape({ root: isString, paths: arrayOf(isString) }),
  'git/unstage': shape({ root: isString, paths: arrayOf(isString) }),
  'git/discard': shape({ root: isString, paths: arrayOf(isString) }),
  'git/pull': shape({ root: isString }),
  'git/push': shape({ root: isString, branch: optional(isString) }),
  'git/fetch': shape({ root: isString }),
  'git/merge': shape({ root: isString, ref: isString, expectedBranch: optional(isString) }),
  'git/mergeAbort': shape({ root: isString, mergeHead: isString, branch: optional(isString), attempt: optional(isString) }),
  'git/rebase': shape({ root: isString, onto: isString }),
  'git/checkoutCommit': shape({ root: isString, sha: isString, leave: optional(isString) }),
  'git/renameBranch': shape({ root: isString, from: isString, to: isString }),
  'git/deleteBranch': shape({ root: isString, name: isString, force: optional(isBoolean) }),
  'git/createTag': shape({ root: isString, name: isString, at: isString, message: optional(isString) }),
  'git/deleteTag': shape({ root: isString, name: isString }),
  'git/reset': shape({ root: isString, to: isString, mode: literalUnion('soft', 'mixed', 'hard'), overwriteIgnored: optional(isString) }),
  'git/revert': shape({ root: isString, sha: isString }),
  'git/cherryPick': shape({ root: isString, sha: isString }),
  'git/stashSave': shape({ root: isString, message: optional(isString) }),
  'git/stashApply': shape({ root: isString, ref: isString, sha: optional(isString), pop: optional(isBoolean) }),
  'git/stashDrop': shape({ root: isString, ref: isString, sha: optional(isString) }),
  'git/patch': shape({ root: isString, sha: isString }),
  'git/isAncestor': shape({ root: isString, ancestor: isString, descendant: isString }),
  'git/diffRange': shape({ root: isString, from: isString, to: isString, fromMergeBase: optional(isBoolean), without: optional(isString) }),
  'git/pullRequestUrl': shape({ root: isString, branch: isString }),
  'git/worktrees': shape({ root: isString }),
  'git/worktreeAdd': shape({
    root: isString,
    path: isString,
    checkout: taggedUnion<GitWorktreeCheckout, 'kind'>('kind', {
      new: shape({
        kind: literalUnion('new'),
        branch: isString,
        base: optional(isString),
      }) as Validator<GitWorktreeCheckout>,
      existing: shape({ kind: literalUnion('existing'), branch: isString }) as Validator<GitWorktreeCheckout>,
      detach: shape({ kind: literalUnion('detach'), at: isString }) as Validator<GitWorktreeCheckout>,
    }),
  }),
  'git/worktreeInventory': shape({ root: isString, path: isString }),
  'git/worktreeRemove': shape({
    root: isString,
    path: isString,
    force: optional(isBoolean),
    expect: optional(isString),
    partlyInGit: optional(isString),
  }),
  'git/worktreePrune': shape({ root: isString }),
  'git/worktreeLock': shape({
    root: isString,
    path: isString,
    locked: isBoolean,
    reason: optional(isString),
  }),
  'git/worktreeMove': shape({ root: isString, from: isString, to: isString }),

  'plugin/list': isObject,
  'plugin/setEnabled': shape({ pluginId: isString, enabled: isBoolean }),
  'plugin/configure': shape({ pluginId: isString, config: isObject }),
  'plugin/inspect': shape({ specifier: isString, projectPlugin: optional(atMost(64, isFilled)), gitCommit: optional(pluginGitCommitField) }),
  'plugin/install': shape({
    specifier: isString,
    manifestDigest: isString,
    projectPlugin: optional(atMost(64, isFilled)),
    packageDigest: optional(packageDigestField),
    gitCommit: optional(pluginGitCommitField),
    review: optional(atMost(64, isFilled)),
  }),
  'plugin/project/read': isObject,
  'plugin/project/pin': shape({ pluginId: atMost(64, isFilled) }),
  'plugin/uninstall': shape({ pluginId: isString, keepSecrets: optional(isBoolean), expectNoData: optional(isBoolean) }),
  'plugin/data/read': goalShape({ pluginId: atMost(64, isFilled) }),
  // Answered on the client surface too, so nothing beyond the id is taken.
  'plugin/api': goalShape({}),
  'plugin/describe': goalShape({ pluginId: atMost(64, isFilled) }),
  'plugin/log': shape({ pluginId: atMost(64, isFilled) }),
  'plugin/secrets/list': goalShape({ pluginId: atMost(64, isFilled) }),
  'plugin/secrets/set': goalShape({
    pluginId: atMost(64, isFilled),
    name: pluginSecretName,
    value: pluginSecretValue,
    owner: literalUnion('person', 'lead'),
    role: atMost(120),
  }),
  'plugin/secrets/remove': goalShape({ pluginId: atMost(64, isFilled), name: pluginSecretName }),
  'plugin/proposedApi/read': isObject,
  'plugin/proposedApi/set': shape({ allowed: isBoolean }),
  'plugin/updates/check': shape({ pluginId: optional(isString) }),
  'plugin/rollback': shape({ pluginId: isString }),
  'plugin/index/read': shape({ refresh: optional(isBoolean) }),
  'plugin/index/set': shape({ url: nullableString }),
  'plugin/reload': goalShape({ folder: pluginFolder, fingerprint: folderFingerprint }),
  'plugin/reload/read': isObject,
  'plugin/reload/allow': shape({ allowed: isBoolean }),
  'capability/list': shape({
    kind: literalUnion('tool', 'hook', 'context', 'command', 'ui', 'agent', 'resource'),
    workspaceRoot: optional(isString),
    runtime: optional(isString),
    sessionId: optional(isString),
    turnId: optional(isString),
  }),
  'command/run': shape({
    name: isString,
    argument: isString,
    runtime: optional(isString),
    sessionId: optional(isString),
    owner: optional(isString),
    screen: optional(isBoolean),
  }),
  'command/answer': shape({ ask: isString, yes: isBoolean, withdrawn: optional(isBoolean) }),
  'context/resolve': shape({
    id: isString,
    ref: optional(isString),
    runtime: optional(isString),
    sessionId: optional(isString),
    workspaceRoot: optional(isString),
  }),
  'context/suggest': shape({
    id: isString,
    query: atMost(300),
    runtime: optional(isString),
    sessionId: optional(isString),
    workspaceRoot: optional(isString),
  }),

  'runtime/catalog': shape({ runtime: isString, cwd: optional(isString) }),
  'runtime/apps/search': shape({ runtime: isString, query: isString, cursor: optional(isString) }),
  'runtime/plugin/install': shape({ runtime: isString, marketplace: isString, pluginName: isString }),
  'runtime/plugin/uninstall': shape({ runtime: isString, pluginId: isString }),
  'runtime/mcp/list': shape({ runtime: isString, cwd: optional(isString) }),
  'runtime/mcp/login': shape({ runtime: isString, name: isString }),
  'runtime/mcp/reload': shape({ runtime: isString }),
  'runtime/imports/detect': shape({ runtime: isString, cwd: optional(isString) }),
  'runtime/imports/apply': shape({ runtime: isString, items: arrayOf(isUnknown) }),

  'computer/state': isObject,
  'computer/configure': shape({ settings: shape({ enabled: isBoolean, alwaysAllow: computerApps, alwaysDeny: computerApps }) }),
  'computer/requestPermissions': isObject,
  'computer/openPermissionSettings': shape({ permission: literalUnion('accessibility', 'screenRecording') }),
  'screen/state': phoneShape(screenCaller),
  'screen/windows': phoneShape({ ...screenCaller, icons: optional(isBoolean) }),
  'screen/apps': phoneShape(screenCaller),
  'screen/icons': phoneShape({ ...screenCaller, bundleIds: screenBundleIds }),
  'screen/start': screenStart,
  'screen/viewport': phoneShape({ ...screenCaller, stream: screenId, viewport: screenViewport, region: optional(screenRegion), raise: optional(screenTrue) }),
  'screen/input': phoneShape({ ...screenCaller, stream: screenId, events: screenEvents }),
  'screen/keyframe': phoneShape({ ...screenCaller, stream: screenId }),
  'screen/stats': phoneShape({ ...screenCaller, stream: screenId, seq: screenNumber(0, SCREEN_LIMITS.u32, true), decodeMs: optional(screenNumber(0, 60_000)) }),
  'screen/stop': phoneShape({ ...screenCaller, stream: optional(screenId) }),
  'screen/settings/update': shape({ enabled: isBoolean }),
  'simulator/state': isObject,
  'simulator/setDefault': shape({ udid: nullableSimulatorUdid }),
  'simulator/boot': shape({ udid: simulatorUdid }),
  'simulator/remove': shape({ udid: simulatorUdid }),
  'simulator/frame': shape({ udid: simulatorUdid }),
  'simulator/tap': shape({ udid: simulatorUdid, x: nonNegativeSafeInteger, y: nonNegativeSafeInteger, frameId: isString }),
  'app/features/repair': isObject,
  'app/features/read': isObject,
  'app/features/set': shape({ feature: literalUnion('lead', 'mobile'), enabled: isBoolean }),
  'app/state/get': isObject,
  'app/inbox/keepInfo': shape({
    entry: shape({
      id: isString, contentKey: isString, kind: isString, title: isString,
      tone: literalUnion('neutral', 'info', 'warning', 'danger'),
      at: isNumber, count: goalInteger(1), lastEvent: optional(isString),
      body: optional(isString), file: optional(isString), settings: optional(arrayOf(isString)),
    }),
  }),
  'app/state/set': shape({ patch: windowPreferences, noticeBase: optional(shape({ inbox: optional(arrayOf(isObject)), noticePolicy: optional(isObject) })) }),
  'app/unsent/get': goalShape({}),
  'app/unsent/keep': goalShape({ key: atMost(8192, isFilled), draft: (value, path = '') => value === null ? null : isObject(value, path),
    again: optional(literalTrue), over: optional(arrayOf(atMost(64))) }),
  'app/approvals/remember': shape({ path: isString, allow: isBoolean }),
  'app/here': goalShape({}),
  'app/looking': goalShape({ at: atMost(400, isFilled), idleMs: nonNegativeSafeInteger }),
  'app/window': goalShape({ window: atMost(64, isFilled), page: atMost(64, isFilled), leaving: optional(literalTrue), ask: optional(arrayOf(atMost(64, isFilled))) }),
  'app/browsers': isObject,
  'app/mcpStarts/get': isObject,
  'app/mcpStarts/set': goalShape({ revision: goalInteger(0), dailyStarts: mcpDailyStarts }),
  'assistants/state': goalShape({}),
  'assistants/answer': assistantAnswer,
  'assistants/update': goalShape({ id: assistantId, permission: assistantPermission, allowed: isBoolean }),
  'assistants/remove': goalShape({ id: assistantId }),
  'assistants/pageOpened': goalShape({ id: assistantId }),
  'app/signIns/list': goalShape({}),
  'app/signIns/add': goalShape({ site: signInAddress, username: atMost(320, isFilled), password: signInPassword, seed: optional(atMost(1024, isFilled)) }),
  'app/signIns/replace': goalShape({ id: atMost(128, isFilled), password: signInPassword }),
  'app/signIns/remove': goalShape({ id: atMost(128, isFilled) }),
  'app/browserSites/get': isObject,
  'app/browserSites/set': browserSitesChange,
  'phone/triage/list': phoneShape({ limit: optional(phoneTriageLimit) }),
  'lead/work/list': parseLeadWorkList,
  'lead/work/read': parseLeadWorkRead,
  'lead/work/note': parseLeadWorkNote,
  'lead/work/check': parseLeadWorkCheck,
  'lead/work/approve': parseLeadWorkApprove,
  'lead/work/judge': parseLeadWorkJudge,
  'lead/work/close': parseLeadWorkClose,
  'lead/presence/read': parseLeadPresenceRead,
  'lead/presence/dismiss': parseLeadPresenceDismiss,
  'lead/brief/read': parseLeadEmpty,
  'lead/brief/update': parseLeadBriefUpdate,
  'lead/autonomy/read': parseLeadEmpty,
  'lead/autonomy/set': parseLeadAutonomySet,
  'lead/agent/read': parseLeadEmpty,
  'lead/agent/choose': parseLeadAgentChoose,
  'lead/agent/away': parseLeadAgentAwaySet,
  'lead/rules/read': parseLeadEmpty,
  'lead/rules/update': parseLeadRulesUpdate,
  'lead/deadline/set': parseLeadDeadlineSet,
  'lead/memory/view': parseLeadEmpty,
  'lead/memory/change': parseLeadMemoryChange,
  'lead/memory/propose': parseLeadMemoryProposal,
  'lead/memory/search': parseLeadMemorySearch,
  'lead/reminder/set': parseLeadReminderSet,
  'lead/reminder/cancel': parseLeadReminderCancel,
  'lead/reminder/clear': parseLeadReminderCancel,
  'lead/autonomy/propose': parseLeadAutonomyPropose,
  'lead/rules/propose': parseLeadRulesPropose,
  'lead/settings/decide': parseLeadSettingsDecide,
  'consent/pending/read': parsePendingConsentRead,
  'consent/pending/answer': parsePendingConsentAnswer,
  'consent/policy/read': parseConsentPolicyRead,
  'consent/policy/set': parseConsentPolicySet,
  'consent/policy/propose': parseConsentPolicyPropose,
  'consent/policy/decline': parseConsentPolicyDecline,
}

export const knownMethods = Object.keys(paramsValidators) as HostMethodName[]

const incidentObservation: Validator<import('./lead.js').LeadChatIncidentObservation> = shape({
  chatId: atMost(300, isFilled), kind: literalUnion('quota', 'credits', 'transient', 'failed'), attempts: nonNegativeSafeInteger,
  firstAt: nonNegativeSafeInteger, lastAt: nonNegativeSafeInteger, turnId: optional(atMost(300, isFilled)),
  resetsAt: (v, p) => v === null ? null : nonNegativeSafeInteger(v, p),
  lastError: shape({ code: literalUnion('auth', 'credits', 'rateLimit', 'versionGate', 'sandboxDenied', 'network', 'interrupted', 'runtimeUnavailable', 'modelUnavailable', 'protocol', 'unknown'), message: atMost(300, isString) }),
  state: literalUnion('waiting-reset', 'retrying', 'asked', 'moved', 'stopped', 'cleared'), movedTo: optional(atMost(300, isFilled)),
  candidates: (v, p) => { const list = arrayOf(shape({ key: atMost(300, isFilled), name: atMost(80, isFilled) }))(v, p)
    if (list.length > 8) throw new ValidationError(p ?? '', 'too many recovery candidates')
    return list },
})
/** A chat's handle for the Lead: a short lowercase name, never `lead`. */
const leadChatHandle: Validator<string> = (v, p) => {
  const text = isString(v, p)
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(text) || text === 'lead') throw new ValidationError(p ?? '', 'expected a chat handle')
  return text
}
const leadChatChangedParamsValidator: Validator<Extract<WireNotification, { method: 'lead/chat/changed' }>['params']> =
  shape({ id: atMost(300, isFilled), handle: optional(leadChatHandle), project: atMost(4096, isFilled), state: literalUnion('running', 'waiting', 'idle'), stage: optional(literalUnion(...LEAD_STAGES)), incident: optional(incidentObservation) })

/** State-only wake signal; never accepts transcript content as an event. */
export const parseLeadChatChangedParams = (
  raw: unknown,
): Extract<WireNotification, { method: 'lead/chat/changed' }>['params'] => {
  const { id, handle, project, state, stage, incident } = leadChatChangedParamsValidator(raw, 'notification.params')
  return { id, ...(handle ? { handle } : {}), project, state, stage, ...(incident ? { incident } : {}) }
}

const sessionRemovedParamsValidator: Validator<Extract<WireNotification, { method: 'session/removed' }>['params']> =
  shape({
    runtime: isString as Validator<RuntimeId>,
    sessionId: isString as Validator<SessionId>,
    deleted: isBoolean,
  })

/** Validates the host's deletion outcome before the renderer prunes recovery. */
export const parseSessionRemovedParams = (
  raw: unknown,
): Extract<WireNotification, { method: 'session/removed' }>['params'] =>
  sessionRemovedParamsValidator(raw, 'notification.params')

export const isKnownMethod = (method: string): method is HostMethodName =>
  Object.prototype.hasOwnProperty.call(paramsValidators, method)

/** Reads only routing fields; a client door checks its surface before params. */
export const parseClientEnvelope = (raw: unknown): { id: number; method: string } => {
  const source = isObject(raw, 'message')
  return { id: isNumber(source['id'], 'message.id'), method: isString(source['method'], 'message.method') }
}

/** Parses and validates one inbound frame, or throws `ValidationError`. */
export const parseClientMessage = (raw: unknown): ClientToHost => {
  const { id, method } = parseClientEnvelope(raw)
  const source = isObject(raw, 'message')
  if (!isKnownMethod(method)) {
    throw new ValidationError('message.method', `unknown method ${JSON.stringify(method)}`)
  }
  const params = paramsValidators[method](source['params'], 'message.params')
  return { id, method, params } as WireRequest
}

export const wireError = (code: string, message: string, details?: string | null, data?: unknown): WireError => ({
  code,
  message,
  details: details ?? null,
  ...(data !== undefined && data !== null ? { data } : {}),
})
