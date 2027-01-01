import { createLeadState } from '../state/lead'
import { sessionBranchesFixture } from './session-branches-fixture'
import { GITHUB_SOURCE, githubFile, githubPlan } from './library-github-fixture'
import { createAssistantsState } from '../state/assistants'
import { answerAssistants } from './assistants-fixture'
import { createPhoneState } from '../state/phone'
import { FRAME } from '../design/frame'
import { DOCUMENT_DIFF } from './run-shapes-fixture'
import { panes, type TeamChatLayout, type TeamFramePage } from '../state/layout'
import { replaceTeamPayload } from '../state/workbench'
import { toStored, type SideBySideState } from '../lib/side-by-side'
import { waitingDecisionOf } from '../lib/team-inbox'
import { fixedToolRefusal, supportsFixedTool, admitFixedTool, chooseSubjectTool, closeWorkToolTab as closeToolTab, selectWorkToolTab as selectToolTab, toolOf, revealFixedTool, type WorkTool } from '../state/frame-tools'
import { toggleWorkRail as toggleWorkRailIn, togglePageRail as togglePageRailIn, swapWorkPane as swapWorkPaneIn, activeView, fixedSubject, dockViews } from '../state/workbench'
import { browserView, drivenBrowserTab, findPane, show as showPane, type PaneView } from '../state/layout'
import { BrowserTileRegistry, type BrowserTileMount } from '../lib/browser-tiles'
import { addBrowserTab, patchBrowserTab, type BrowserView } from '../state/layout'
import { closeEmptyTerminalFrame, mountOfTerminal, replaceView, tuckTerminalOnResize, viewAt } from '../state/workbench'
import { destinationOf, stepDestination, visitDestination } from '../state/destinations'
import type { ReactNode } from 'react'

import {
  isBrowserProfile,
  matchPlanSuggestion,
  runtimeId,
  splitSessionKey,
  orderTasks,
  sessionKey,
  type AgentAttachmentsView,
  type BackgroundTask,
  type AgentEntry,
  type AgentFieldEdit,
  type AgentNotesView,
  type AuthoringDocument,
  type AuthoringSavePreview,
  type AuthoringTarget,
  type CarryFindingsInput,
  type FindingPublicationsView,
  type CeilingLevel,
  type CheckUnseen,
  type FindingDetailPage,
  type FindingView,
  type FlowEntry,
  type FlowExecution,
  type FlowPreview,
  type FlowSeat,
  type FlowUpdatePreview,
  type FlowUpdateResult,
  type FrontDoorPreview,
  type FrontDoorPreviewInput,
  type GitStatus,
  type GoalView,
  type GrantView,
  type MachineSeating,
  type ProjectChecks,
  type ModelInfo,
  type OptionValue,
  type PlanBudgetEntry,
  type PlanFeeEntry,
  type PlanRead,
  type PlanSuggestion,
  type ProjectRepositories,
  type RuntimeId,
  type RuntimeInfo,
  type SeatRecord,
  type SeatAttachmentsRecord,
  type SeatCeiling,
  type SeatPlan,
  type Session,
  type SessionId,
  type SessionKey,
  type StartContext,
  type TeamPeerInfo,
  type TeamState,
  type BrowserSitesChange,
  signInSite, type NewSignIn, type SavedSignIn,
  type GoalReceipt,
  type WrapChoices,
  type WrapPreview,
} from '@harnessdesk/protocol'

import { SignInMode } from '../components/SignInMode'
import { EMPTY_FINDINGS_STATE, findingDetail, findingsListState, isOpen } from './findings-fixture'
import { focus as focusPaneIn } from '../state/layout'
import type { FindingFilter } from '../lib/findings'
import { Boundary } from './boundary'
import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore, type AuditRow } from '../state/store'
import { withClosedTurnFiles } from '../state/snapshot'
import {
  activate,
  collapseDock,
  dock,
  areaVisible,
  areaOfMount,
  sidebarCannotHaveColumn,
  focusView,
  moveView,
  resizeDock,
  resizeDockSplit,
  splitDock,
  toggleDock,
  undock,
  zoomArea,
  type AreaId,
  type DockId,
  type MountedId,
  type StackId,
  type Zoom,
} from '../state/workbench'
import { seatAgentKey } from '../lib/agents'
import { permits } from '../panels/views'
import { applyProfile, type ProfilePatch } from '../lib/profile'
import {
  PREVIEW_ROOT,
  previewAccounts,
  previewHistory,
  previewLedger,
  previewPlugins,
  previewSession,
  previewUsage,
  previewWorkspace,
  previewWorkspaces,
} from './sidebar-fixture'
import { gitCommit, gitLog, gitRefs, gitStatus, gitWorktreeRemove, gitWorktreesFrom } from './git-fixture'
import { EVIDENCE_BOARD, EVIDENCE_ROOM, EVIDENCE_TEAM, PREVIEW_CHECKS, PREVIEW_SEAT, PREVIEW_UNSEEN } from './evidence-fixture'
import { terminalAttach } from './terminal-fixture'
import { PREVIEW_GOAL, PREVIEW_GOALS, PREVIEW_KEPT, PREVIEW_KEPT_MEMBERS, PREVIEW_TRIGGER_GOAL, PREVIEW_WRAPPED } from './goal-fixture'
import { FIX_PREVIEW, PREVIEW_FLOW_CUSTOMIZE, PREVIEW_FLOW_SOURCE, PREVIEW_FLOW_UPDATE, PREVIEW_FLOWS, previewFlowPreviewFor } from './flow-fixture'
import { frontDoorPreviewFor } from './front-door-fixture'
import { createBrowserSitesFixture } from './browser-work-fixture'
import { triggerArmPreview, triggerDecision, triggerDecisionsPage, triggerGoalStatus, triggerHistoryPage, triggerPreferences as triggerPreferencesFixture, triggerProjectView, triggerView } from './intake-fixture'
/* The editor surface opens this file, and is given this file — its real
   source, read at build time. Edit `brands.ts` and the editor shows the edit;
   nothing here restates what the file says. Not a `design/ui` module on
   purpose: `ui-architecture` refuses any import from those but the public
   barrel, and a text read is still an import to it — rightly, since the rule
   is about what a screen may reach, not about why. */
import editorSource from '../lib/brands.ts?raw'

/**
 * The host a production screen needs in order to be mounted anywhere else.
 *
 * Two pages mount the app's own screens outside the app: /preview.html, where
 * a screen is restyled against every palette at once, and the design
 * explorer's surface boards, where the catalogue shows what a screen *is*.
 * Both mount `components/Conversation`, `components/Sidebar`, the real
 * modules — not a drawing of them — and a screen will not mount without a
 * store, so the store is the thing that had to be shared.
 *
 * It lives here rather than in either page because a second copy is the whole
 * failure mode: the catalogue's copy drifts from the app's, and then the
 * catalogue is showing something nobody ships. One fixture, one store, two
 * consumers.
 *
 * The stub is the smallest thing the mounted screens actually call — a
 * snapshot, a listener set, the team verbs (which mutate the fixture, so
 * posting works), and a method-aware transport for the library reads.
 * Everything else is answered by the proxy floor below.
 */

export const runtime = (id: string, name: string): RuntimeInfo =>
  ({ id: runtimeId(id), name, capabilities: {}, presentation: { name } }) as unknown as RuntimeInfo

/** The first runtime in an unseeded preview store, also used by standalone specimens. */
export const previewPrimaryRuntime = (): RuntimeInfo => runtime('codex', 'Alpha')

/** The conversation every frame below is scoped to. */
export const PREVIEW_SESSION_KEY = sessionKey(runtimeId('codex'), 's1' as SessionId)

/** The conversation with a folder and no turns — the empty frame's key. */
export const PREVIEW_EMPTY_SESSION_KEY = sessionKey(runtimeId('codex'), 'preview-empty' as SessionId)

const now = Date.now()
const yesterday = now - 26 * 60 * 60 * 1000

export const PREVIEW_ROOM = 'room-preview'
/* A second room with nothing in it, so the board's empty state is a frame on
   the page rather than a thing you have to clear a fixture to see. */
export const EMPTY_ROOM = 'room-empty'
/*
 * The awkward board, so the awkward cases are a frame on the page rather than
 * something a screenshot from a real room happens to catch.
 *
 * Every entry below is a shape the ordinary fixture cannot produce, and each
 * one has broken something: a room nickname *and* a different conversation
 * title on one row (which drew `Curs… checkout tests`, the harness cut to four
 * letters so the title could keep every pixel it asked for); a title with no
 * spaces in it, which is the only string a column cannot wrap; four owned
 * paths in a chip that is one line tall; a lease that ran out while its holder
 * left the room; and a blocked reason long enough to be a paragraph.
 */
export const EDGE_ROOM = 'room-edges'

export const TEAM: TeamState = {
  id: PREVIEW_ROOM,
  name: 'Checkout rewrite',
  updatedAt: 1,
  root: PREVIEW_ROOT,
  members: [
    sessionKey(runtimeId('codex'), 'c1' as SessionId),
    sessionKey(runtimeId('claude'), 'k1' as SessionId),
  ],
  messaging: true,
  intents: [
    {
      id: 1,
      title: 'Migrate the auth callers',
      detail: null,
      state: 'claimed',
      files: ['src/api/**'],
      dependsOn: [],
      claim: { runtime: runtimeId('codex'), sessionId: 'c1', at: yesterday },
      blockedReason: null,
      handoff: null,
      note: null,
      createdAt: yesterday,
      updatedAt: yesterday,
    },
    {
      id: 2,
      title: 'Integration tests for the gateway',
      detail: null,
      state: 'open',
      files: [],
      dependsOn: [],
      claim: null,
      blockedReason: null,
      handoff: null,
      note: null,
      createdAt: yesterday,
      updatedAt: yesterday,
    },
    {
      id: 3,
      title: 'Write the release notes',
      detail: null,
      state: 'blocked',
      files: [],
      dependsOn: [1],
      claim: null,
      blockedReason: 'waiting on the rename',
      handoff: null,
      note: null,
      createdAt: yesterday,
      updatedAt: now,
    },
  ],
  channel: [
    {
      id: 's0',
      at: yesterday,
      kind: 'signal',
      by: { kind: 'agent', runtime: runtimeId('codex'), sessionId: 'c1', title: 'API migration' },
      signal: 'claimed',
      intent: 1,
      title: 'Migrate the auth callers',
      detail: null,
    },
    {
      id: 'm1',
      at: yesterday + 60_000,
      kind: 'message',
      from: { kind: 'agent', runtime: runtimeId('codex'), sessionId: 'c1', title: 'API migration' },
      to: { runtime: runtimeId('claude'), sessionId: 'k1', title: 'Auth refactor' },
      text: 'verifyToken moved to src/api/token.ts — imports on your side will need the new path.',
      state: 'delivered',
      reason: null,
      envelope: 'Message from Alpha — "API migration"\n\nverifyToken moved to src/api/token.ts…',
    },
    {
      id: 'm2',
      at: yesterday + 90_000,
      kind: 'message',
      from: { kind: 'agent', runtime: runtimeId('codex'), sessionId: 'c1', title: 'API migration' },
      to: { runtime: runtimeId('claude'), sessionId: 'k1', title: 'Auth refactor' },
      text: 'The old barrel export stays until you land, so nothing breaks mid-flight.',
      state: 'delivered',
      reason: null,
      envelope: null,
    },
    {
      id: 'm3',
      at: now - 40 * 60_000,
      kind: 'message',
      from: { kind: 'agent', runtime: runtimeId('claude'), sessionId: 'k1', title: 'Auth refactor' },
      to: { runtime: runtimeId('codex'), sessionId: 'c1', title: 'API migration' },
      text: 'Understood — taking the new path now. Nothing else is open on my side.',
      state: 'held',
      reason: 'The user releases held messages from the Team panel.',
      envelope: 'Message from Beta — "Auth refactor"\n\nUnderstood — taking the new path now.',
    },
    {
      id: 'm4',
      at: now - 30 * 60_000,
      kind: 'message',
      from: { kind: 'agent', runtime: runtimeId('claude'), sessionId: 'k1', title: 'Auth refactor' },
      text: '@build-bot can you re-run the packaged smoke?',
      state: 'refused',
      reason: 'no conversation in this room is named “build-bot”. In this room: API migration.',
      envelope: null,
    },
    {
      id: 'm5',
      at: now - 10 * 60_000,
      kind: 'message',
      from: { kind: 'user' },
      to: { runtime: runtimeId('codex'), sessionId: 'c1', title: 'API migration' },
      text: 'Ship it when the gate is green.',
      state: 'delivered',
      reason: null,
      envelope: null,
    },
    {
      id: 'm6',
      at: now - 10 * 60_000,
      kind: 'message',
      from: { kind: 'user' },
      to: { runtime: runtimeId('claude'), sessionId: 'k1', title: 'Auth refactor' },
      text: 'Ship it when the gate is green.',
      state: 'delivered',
      reason: null,
      envelope: null,
    },
    {
      id: 's1',
      at: now - 5 * 60_000,
      kind: 'signal',
      by: { kind: 'agent', runtime: runtimeId('claude'), sessionId: 'k1', title: 'Auth refactor' },
      signal: 'completed',
      intent: 2,
      title: 'Integration tests for the gateway',
      detail: 'all green on Node 22',
    },
  ] as unknown as TeamState['channel'],
} as unknown as TeamState

const edgeIntent = (extra: Record<string, unknown>): unknown => ({
  id: 0,
  title: '',
  detail: null,
  state: 'open',
  files: [],
  dependsOn: [],
  claim: null,
  blockedReason: null,
  handoff: null,
  note: null,
  createdAt: yesterday,
  updatedAt: yesterday,
  ...extra,
})

const EDGE_TEAM = {
  ...TEAM,
  id: EDGE_ROOM,
  name: 'Edges',
  /* The room's own name for a conversation. Without one the card draws a
     single name and the two-name row — the one that broke — never appears. */
  /* Names, not harnesses. The runtimes in this file are Alpha, Beta and
     Gamma for the reason `teamPeers` states below: a screenshot of a fixture
     must never read as a claim about somebody's product. */
  nicknames: {
    [`${runtimeId('cursor')}\u0000x1`]: 'Gamma',
    [`${runtimeId('codex')}\u0000gone`]: 'Alpha, on the long branch',
  },
  plans: [],
  intents: [
    edgeIntent({
      id: 1,
      title: 'Cover a 502 mid-retry in checkout.test.ts',
      state: 'claimed',
      files: ['src/checkout/checkout.test.ts'],
      claim: { runtime: runtimeId('cursor'), sessionId: 'x1', at: yesterday },
      updatedAt: now - 4 * 60 * 1000,
    }),
    edgeIntent({
      id: 2,
      title: 'packages/server/src/methods/conversation.ts::resumeAfterCompaction',
      state: 'claimed',
      files: [
        'packages/server/src/methods/conversation.ts',
        'packages/protocol/src/wire.ts',
        'packages/ui/src/components/Conversation.tsx',
        'packages/adapter-codex/src/session.ts',
      ],
      /* A holder the roster no longer knows: `teamPeers` answers with c1 and
         k1, so a claim on any other session is one the host would let another
         agent take — which is what the stranded chip advertises, and the only
         way to see it drawn. */
      claim: { runtime: runtimeId('codex'), sessionId: 'gone', at: yesterday, leaseUntil: now - 40 * 60 * 1000 },
      updatedAt: now - 40 * 60 * 1000,
    }),
    edgeIntent({
      id: 3,
      title: 'Stop',
      state: 'blocked',
      blockedBy: 'hand',
      blockedReason:
        'The rename has to land upstream first, and until it does every caller in this package points at a symbol that no longer exists — so anything done here would be rewritten twice.',
      updatedAt: now - 3 * 24 * 60 * 60 * 1000,
    }),
    edgeIntent({
      id: 4,
      title: 'Write the migration note',
      state: 'done',
      handoff: 'The new column is nullable; backfill runs nightly until the old one is dropped.',
      note: 'Landed in 2 commits.',
      dependsOn: [1, 2, 3],
      updatedAt: now - 20 * 60 * 1000,
    }),
    edgeIntent({ id: 5, title: 'Drop the legacy shim', state: 'abandoned', updatedAt: now }),
  ],
} as unknown as TeamState

export const LIBRARY = {
  generatedAt: now,
  runtimes: [runtimeId('codex'), runtimeId('claude'), runtimeId('cursor')],
  locations: (['codex', 'claude', 'cursor'] as const).flatMap((id) => [
    {
      runtime: runtimeId(id),
      kind: 'skill' as const,
      path: `/home/u/.${id}/skills`,
      scope: 'user' as const,
      scanned: true,
      exists: true,
      readOnly: false,
    },
    {
      runtime: runtimeId(id),
      kind: 'mcp' as const,
      path: `/home/u/.${id}/mcp.json`,
      scope: 'user' as const,
      scanned: true,
      exists: true,
      readOnly: false,
    },
  ]),
  entries: [
    {
      kind: 'skill',
      name: 'code-review',
      update: [{ name: 'code-review', runtime: runtimeId('claude'), status: 'behind' as const, latest: 'abcdef1234567890', reason: null,
        origin: { url: 'https://github.com/acme-dev/skills', ref: 'main', commit: '1234567890abcdef', path: 'review/code-review' } }],
      title: null,
      description: 'Review the current diff for correctness bugs.',
      catalogTokens: 96,
      copies: [
        {
          path: '/home/u/.claude/skills/code-review',
          scope: 'user',
          readBy: [runtimeId('claude')],
          hollow: false,
          digest: 'abc',
          readOnly: false,
        },
      ],
      reach: [
        { runtime: runtimeId('codex'), state: 'absent', basis: 'scanned' },
        { runtime: runtimeId('claude'), state: 'reaches', basis: 'scanned' },
        { runtime: runtimeId('cursor'), state: 'absent', basis: 'scanned' },
      ],
    },
    {
      kind: 'skill',
      name: 'deploy-notes',
      title: null,
      description: 'Draft the release notes from the merged PRs.',
      catalogTokens: 64,
      copies: [
        {
          path: '/home/u/.codex/skills/deploy-notes',
          scope: 'user',
          readBy: [],
          hollow: true,
          digest: null,
          readOnly: false,
        },
      ],
      reach: [
        { runtime: runtimeId('codex'), state: 'hollow', basis: 'scanned' },
        { runtime: runtimeId('claude'), state: 'absent', basis: 'scanned' },
        { runtime: runtimeId('cursor'), state: 'unscanned', basis: 'scanned' },
      ],
    },
    {
      kind: 'skill',
      name: 'benchmark',
      update: [{ name: 'benchmark', runtime: runtimeId('claude'), status: 'gone' as const, latest: null, reason: 'The branch no longer exists.',
        origin: { url: 'https://github.com/acme-dev/skills', ref: 'retired', commit: '1234567890abcdef', path: 'benchmark' } }],
      title: null,
      description: 'Performance regression detection for the site.',
      catalogTokens: 120,
      copies: [
        {
          path: '/home/u/.claude/skills/benchmark',
          scope: 'user',
          readBy: [runtimeId('claude')],
          hollow: false,
          digest: 'one',
          readOnly: false,
        },
        {
          path: '/home/u/.codex/skills/benchmark',
          scope: 'user',
          readBy: [runtimeId('codex')],
          hollow: false,
          digest: 'two',
          readOnly: false,
        },
      ],
      reach: [
        { runtime: runtimeId('codex'), state: 'differs', basis: 'scanned' },
        { runtime: runtimeId('claude'), state: 'differs', basis: 'scanned' },
        { runtime: runtimeId('cursor'), state: 'absent', basis: 'scanned' },
      ],
    },
    {
      kind: 'skill',
      name: 'brainstorming',
      title: null,
      description:
        'Use before any creative work — creating features, building components, adding functionality. Explores intent and requirements before implementation.',
      catalogTokens: 148,
      copies: [
        {
          path: '/home/u/.claude/skills/brainstorming',
          scope: 'user',
          readBy: [runtimeId('claude'), runtimeId('codex'), runtimeId('cursor')],
          hollow: false,
          digest: 'br',
          readOnly: false,
        },
      ],
      reach: [
        { runtime: runtimeId('codex'), state: 'reaches', basis: 'reported' },
        { runtime: runtimeId('claude'), state: 'reaches', basis: 'reported' },
        { runtime: runtimeId('cursor'), state: 'reaches', basis: 'scanned' },
      ],
    },
    {
      kind: 'skill',
      name: 'systematic-debugging',
      title: null,
      description:
        'Use when encountering any bug, test failure, or unexpected behaviour, before proposing fixes.',
      catalogTokens: 88,
      copies: [
        {
          path: '/home/u/.agents/skills/systematic-debugging',
          scope: 'user',
          readBy: [],
          hollow: false,
          digest: 'sd',
          readOnly: false,
        },
      ],
      reach: [
        { runtime: runtimeId('codex'), state: 'unscanned', basis: 'scanned', note: 'the copy sits in ~/.agents/skills, which Alpha does not read.' },
        { runtime: runtimeId('claude'), state: 'unscanned', basis: 'scanned' },
        { runtime: runtimeId('cursor'), state: 'unscanned', basis: 'scanned' },
      ],
    },
    {
      kind: 'skill',
      name: 'design-review',
      title: null,
      description:
        'Designer’s eye QA: finds visual inconsistency, spacing issues and hierarchy problems, then fixes them.',
      catalogTokens: 104,
      copies: [
        {
          path: '/home/u/.claude/skills/design-review',
          scope: 'user',
          readBy: [runtimeId('claude'), runtimeId('codex')],
          hollow: false,
          digest: 'dr',
          readOnly: false,
        },
      ],
      reach: [
        { runtime: runtimeId('codex'), state: 'off', basis: 'reported' },
        { runtime: runtimeId('claude'), state: 'reaches', basis: 'reported' },
        { runtime: runtimeId('cursor'), state: 'absent', basis: 'scanned' },
      ],
    },
    {
      kind: 'skill',
      name: 'writing-plans',
      title: null,
      description: null,
      catalogTokens: 32,
      copies: [
        {
          path: '/home/u/.cursor/skills/writing-plans',
          scope: 'user',
          readBy: [runtimeId('cursor')],
          hollow: false,
          digest: 'wp',
          readOnly: false,
        },
      ],
      reach: [
        { runtime: runtimeId('codex'), state: 'absent', basis: 'scanned' },
        { runtime: runtimeId('claude'), state: 'absent', basis: 'scanned' },
        { runtime: runtimeId('cursor'), state: 'stale', basis: 'reported' },
      ],
    },
    {
      kind: 'mcp', name: 'workspace-tools', title: 'Workspace tools',
      description: 'Tools for reading the project and checking changes.',
      copies: [{ path: '~/.agents/mcp.json', scope: 'user', readBy: [runtimeId('claude')], hollow: false, digest: 'workspace-tools', readOnly: false }],
      reach: [
        { runtime: runtimeId('codex'), state: 'absent', basis: 'scanned' },
        { runtime: runtimeId('claude'), state: 'reaches', basis: 'reported' },
        { runtime: runtimeId('cursor'), state: 'absent', basis: 'scanned' },
      ],
    },
    {
      kind: 'mcp', name: 'project-index', title: 'Project index',
      description: 'Search the project’s reference documents.',
      copies: [{ path: '~/.agents/mcp.json', scope: 'user', readBy: [], hollow: false, digest: 'project-index', readOnly: false }],
      reach: [
        { runtime: runtimeId('codex'), state: 'unscanned', basis: 'scanned' },
        { runtime: runtimeId('claude'), state: 'absent', basis: 'scanned' },
        { runtime: runtimeId('cursor'), state: 'absent', basis: 'scanned' },
      ],
    },
  ],
  gaps: [],
}

/**
 * What `loadAudit` answers here — the audit tab's own week, one session
 * begun, a turn finished, an approval decided, a skill installed.
 */
const AUDIT_DAY = 86_400_000
const AUDIT_ROWS: readonly AuditRow[] = [
  { at: now - 3 * AUDIT_DAY, runtime: 'codex', sessionId: 's1', kind: 'session/started' },
  { at: now - 3 * AUDIT_DAY + 90_000, runtime: 'codex', sessionId: 's1', kind: 'turn/completed', status: 'completed', steps: 4, durationMs: 62_000 },
  { at: now - AUDIT_DAY, runtime: 'claude', sessionId: 's2', kind: 'approval/decided', approvalType: 'command', decision: 'approve' },
  { at: now - AUDIT_DAY + 4_000, runtime: 'claude', sessionId: 's2', kind: 'library/write', op: 'skill/create', name: 'code-review', status: 'completed' },
  { at: now - 3_600_000, runtime: 'codex', sessionId: 's3', kind: 'approval/autoDecided', decision: 'deny', rule: 'no writes outside the workspace' },
]

/**
 * What `library/definition` answers here. Real frontmatter and real prose,
 * because a sheet fed lorem ipsum cannot be judged: the whole question the
 * design has to answer is whether a genuine `SKILL.md` reads well in it.
 */
const DEFINITIONS: Record<string, string> = {
  'code-review': `---
name: code-review
description: Review the current diff for correctness bugs and reuse cleanups. Use when the user asks for a review, before opening a PR, or after a large refactor.
---

# Code review

Review the working tree's diff at the requested effort level.

## What to look for

- **Correctness first.** A bug that changes behaviour outranks every style
  note in the file. Report it with the inputs that trigger it.
- **Reuse.** A helper that already exists three directories away is worth
  more than a clean reimplementation of it.
- **Efficiency**, but only where the cost is real and reachable.

## What not to report

Formatting the project's own linter would catch, and preferences the
surrounding code has already decided against.

## How to verify a finding

1. Name the input that triggers it, and the line it reaches.
2. Run the narrowest test that covers that line, or write one.
3. Say what the test printed, not what you expected it to print.
4. A finding no test can reach is a question for the author, not a defect.

## Output

One finding per defect, most severe first, each with a concrete failure
scenario. If nothing survives verification, say so plainly rather than
padding the list.`,
  'deploy-notes': `---
name: deploy-notes
description: Draft the release notes from the merged PRs since the last tag.
---

# Deploy notes

Collect every PR merged since the last tag, group them by what a reader
would call the change, and write the notes in the project's own voice.`,
  'design-review': `---
name: design-review
description: Designer's eye QA: finds visual inconsistency, spacing issues and hierarchy problems, then fixes them.
---

# Design review

Look at the thing, not at the code that made it.

1. Screenshot the surface at the widths it really gets.
2. Name what is wrong in one sentence each.
3. Fix the source, re-shoot, and put the two side by side.

Report nothing you have not seen rendered.`,
  benchmark: `---
name: benchmark
description: Performance regression detection for the site. Establishes baselines for page load and Core Web Vitals, then compares before and after on every PR.
---

# Benchmark

Measure, don't guess.

1. Establish a baseline on the current \`main\`.
2. Apply the change.
3. Re-measure with the same rig, same machine, same run count.

Report the delta with its variance. A single run is an anecdote.`,
}

/**
 * The roster every Agent screen below is drawn from: a project Agent that
 * shadows a shipped one, one of yours, the shipped ones, and a file that will
 * not parse — the four shapes a roster row has — with a dry run in which one
 * Agent cannot be seated here.
 */
const agentEntry = (
  id: string,
  name: string,
  origin: AgentEntry['origin'],
  description: string,
  ceiling: CeilingLevel = 'read',
  shadows: AgentEntry['shadows'] = [],
  ceilingFrom: NonNullable<AgentEntry['definition']>['ceilingFrom'] = 'ceiling',
): AgentEntry => ({
  id,
  origin,
  path:
    origin === 'project'
      ? `${PREVIEW_ROOT}/.harnessdesk/agents/${id}/AGENT.md`
      : origin === 'user'
        ? `/home/u/.harnessdesk/agents/${id}/AGENT.md`
        : `/app/agents/${id}/AGENT.md`,
  digest: `digest-${id}`,
  shadows,
  problems: [],
  definition: {
    id,
    name,
    description,
    ceiling,
    ceilingFrom,
    answers: ceiling === 'read' ? ['approve', 'request-changes'] : [],
    produces: ['review'],
    skills: [],
    mcp: [],
    prefer: [{ runtime: 'claude' }, { runtime: 'codex' }, { runtime: 'cursor' }],
    brief: `You review a change somebody else wrote.\n\n## How to report\n\nEvery finding, then a verdict.\n\n## What you never do\n\nNever push.`,
  },
})

export const PREVIEW_AGENTS: readonly AgentEntry[] = [
  agentEntry('code-reviewer', 'Code reviewer', 'project', 'The storefront team’s reviewer: reads the diff against our checkout rules.', 'read', [
    { origin: 'builtin', path: '/app/agents/code-reviewer/AGENT.md' },
  ]),
  agentEntry('release-checker', 'Release checker', 'user', 'Reads a release branch against the changelog before it is tagged.', 'edit'),
  agentEntry('implementer', 'Implementer', 'builtin', 'Builds the change it is given on its own branch, proves it with the project’s checks, and hands it over.', 'publish'),
  agentEntry('security-reviewer', 'Security reviewer', 'builtin', 'Reads a change it did not write for the ways it could be abused, and says how to close each one.'),
  {
    id: 'draft',
    origin: 'user',
    path: '/home/u/.harnessdesk/agents/draft/AGENT.md',
    digest: 'digest-draft',
    shadows: [],
    problems: [{ level: 'error', at: 'permission', text: '"admin" is not a permission — it is read, publish or merge' }],
    definition: null,
  },
]

/**
 * The `AGENT.md` text a preview Agent's own front matter would read as — built
 * from the same fixture `agentEntry()` already carries, so `AgentFields`'
 * edit-then-preview flow has a real file to diff against instead of an empty
 * string. Only `PREVIEW_AGENTS` entries with a `definition` have one; `draft`,
 * whose file does not parse, has none to offer.
 */
const agentSource = (entry: AgentEntry): string => {
  const definition = entry.definition
  if (!definition) return ''
  return [
    '---',
    `name: ${definition.name}`,
    `description: ${definition.description ?? ''}`,
    `ceiling: ${definition.ceiling}`,
    'answers:',
    ...definition.answers.map((one) => `  - ${one}`),
    'produces:',
    ...definition.produces.map((one) => `  - ${one}`),
    '---',
    '',
    definition.brief,
    '',
  ].join('\n')
}

/** One field of `agentSource(entry)`'s front matter, replaced with a new value — a small, real-looking diff for `FieldEditDialog`'s preview to show. */
const applyAgentFieldEdit = (source: string, edit: AgentFieldEdit): string => {
  if (edit.key === 'name' || edit.key === 'description' || edit.key === 'ceiling') {
    const line = edit.key === 'ceiling' ? 'ceiling' : edit.key
    return source.replace(new RegExp(`^${line}:.*$`, 'm'), `${line}: ${edit.value}`)
  }
  if (edit.key === 'answers' || edit.key === 'produces') {
    const block = edit.value.map((one) => `  - ${one}`).join('\n')
    return source.replace(new RegExp(`^${edit.key}:\\n(  - .*\\n?)*`, 'm'), `${edit.key}:\n${block}\n`)
  }
  // `prefer` has no line of its own in this fixture's source — the diff shows the file unchanged but for a trailing note, which is enough to demonstrate the dialog without inventing YAML this fixture does not otherwise carry.
  return `${source}# prefer: ${edit.key === 'prefer' ? edit.value.map((seat) => seat.runtime).join(', ') : ''}\n`
}

/**
 * One Goal's recorded usage, real enough for `InsightCost` (and
 * `GoalReceiptCost`, which mounts it) to draw a populated cost section
 * rather than its own "no report yet" empty return. Exported so the preview
 * page can show the loaded state directly, beside the loading one — the
 * store's own `readGoalInsight` returns the identical shape.
 */
/**
 * `insight/goals` answered from a fixture's own one-Team read, so a fixture
 * that answers, delays or fails one Team does the same inside a batch.
 */
export const goalInsightsFrom = (read: (goal: string) => Promise<import('@harnessdesk/protocol').InsightReport>) =>
  async (goals: readonly string[]): Promise<import('@harnessdesk/protocol').InsightGoalsReport> => {
    const answers = await Promise.allSettled(goals.map(goal => read(goal)))
    return {
      reports: answers.flatMap((answer, index) => answer.status === 'fulfilled' ? [{ ...answer.value, goal: goals[index]! }] : []),
      failed: goals.filter((_, index) => answers[index]!.status === 'rejected'),
    }
  }

export const insightReportFor = (goal: string): import('@harnessdesk/protocol').InsightReport => {
  const metric = (value: number): import('@harnessdesk/protocol').InsightMetric => ({
    value, quality: 'exact', unit: 'usd', basis: 'vendorMetered', sourceIds: [0, 1, 2, 3].map(n => `src-preview-${n}`), coverage: 'complete', missing: [],
  })
  const amounts = (usd: number): import('@harnessdesk/protocol').InsightAmounts => ({
    usd: metric(usd),
    tokens: { ...metric(usd), unit: 'tokens', value: usd * 10_000 },
    activeMs: { ...metric(usd), unit: 'milliseconds', value: usd * 60_000 },
    turns: { ...metric(usd), unit: 'count', value: 3 },
  })
  return {
    id: 'insight-preview',
    generatedAt: now,
    query: { root: PREVIEW_ROOT, from: now - 86_400_000, to: now },
    goals: [],
    seats: [],
    goal,
    receipt: null,
    totals: amounts(4.82),
    elapsedMs: metric(180_000),
    breakdowns: [
      {
        dimension: 'seat',
        rows: [0, 1].map(n => ({ key: `seat-preview-${n}`, label: n === 0 ? 'Alpha · careful' : 'Beta · builder', amounts: amounts(2.41), seat: `seat-preview-${n}`, goal, session: null, message: null, note: 'Recorded brief cohort', elapsedMs: metric(90_000) })),
        unattributed: amounts(0),
        reason: 'Recorded corpus rows without a unique historical Seat remain unattributed.',
      },
    ],
    sources: [0, 1, 2, 3].map(n => ({ id: `src-preview-${n}`, kind: 'corpus', label: 'Recorded usage', observedAt: now - 12 * 60_000, checkedAt: now, stale: false, problem: null })),
    recordedSpend: [],
    provenance: { state: 'available', note: 'Recorded on this desk.' },
    gaps: [],
  }
}

const previewAgentIdentity = (id: string) => {
  const { path, origin, digest } = PREVIEW_AGENTS.find(entry => entry.id === id)!
  return { path, origin, digest }
}

const takenOn = (
  id: string,
  runtime: string,
  label: string,
  ceiling: SeatCeiling = { level: 'read', hold: 'asked' },
): SeatPlan => ({
  id,
  identity: previewAgentIdentity(id),
  from: 'prefer',
  winner: 0,
  blocked: null,
  ceiling,
  candidates: [{ seat: { runtime }, label, runtimeName: label.split(' · ')[0] ?? label, state: 'taken', reason: null, fix: null }],
})

export const PREVIEW_PLANS: ReadonlyMap<string, SeatPlan> = new Map([
  [
    'code-reviewer',
    {
      id: 'code-reviewer',
      identity: previewAgentIdentity('code-reviewer'),
      from: 'machine',
      winner: 0,
      blocked: null,
      ceiling: { level: 'read', hold: 'asked' },
      candidates: [
        {
          seat: { runtime: 'cursor', model: 'gamma-pro' },
          label: 'Gamma · Pro',
          runtimeName: 'Gamma',
          state: 'passed',
          reason: { kind: 'signedOut' },
          fix: { kind: 'signIn', runtime: 'cursor' },
        },
        {
          seat: { runtime: 'claude', model: 'opus', effort: 'high' },
          label: 'Beta · Opus · High',
          runtimeName: 'Beta',
          state: 'taken',
          reason: null,
          fix: null,
        },
      ],
      // Its own `prefer`, weighed the same way, muted on its page since this
      // Mac's seats above replace it here.
      own: [
        { seat: { runtime: 'claude' }, label: 'Beta', runtimeName: 'Beta', state: 'taken', reason: null, fix: null },
        { seat: { runtime: 'codex' }, label: 'Alpha', runtimeName: 'Alpha', state: 'untried', reason: null, fix: null },
        { seat: { runtime: 'cursor' }, label: 'Gamma', runtimeName: 'Gamma', state: 'untried', reason: null, fix: null },
      ],
    },
  ],
  ['release-checker', takenOn('release-checker', 'codex', 'Alpha · GPT-6.2-Sol', { level: 'edit', hold: 'held' })],
  ['implementer', takenOn('implementer', 'claude', 'Beta', { level: 'edit', hold: 'asked' })],
  [
    'security-reviewer',
    {
      id: 'security-reviewer',
      identity: previewAgentIdentity('security-reviewer'),
      from: 'machine',
      winner: null,
      blocked: null,
      ceiling: null,
      candidates: [
        { seat: { runtime: 'cursor' }, label: 'Gamma', runtimeName: 'Gamma', state: 'passed', reason: { kind: 'signedOut' }, fix: { kind: 'signIn', runtime: 'cursor' } },
        { seat: { runtime: 'shipper' }, label: 'Delta', runtimeName: 'Delta', state: 'passed', reason: { kind: 'notInstalled', added: false }, fix: { kind: 'add', runtime: 'shipper' } },
      ],
      // Its own `prefer`, muted on its page since this Mac's seats replace it
      // here too — a `from: 'machine'` plan always carries one.
      own: [
        { seat: { runtime: 'claude' }, label: 'Beta', runtimeName: 'Beta', state: 'taken', reason: null, fix: null },
        { seat: { runtime: 'codex' }, label: 'Alpha', runtimeName: 'Alpha', state: 'untried', reason: null, fix: null },
        { seat: { runtime: 'cursor' }, label: 'Gamma', runtimeName: 'Gamma', state: 'untried', reason: null, fix: null },
      ],
    },
  ],
  ['draft', { id: 'draft', identity: previewAgentIdentity('draft'), from: 'prefer', winner: null, blocked: 'its file will not parse', ceiling: null, candidates: [] }],
])

/**
 * The demo folder is a project of two repositories, `web` and `api`, so the Changes view, the sidebar's count and the
 * project page show the several-repository layout; every other folder is one repository on its own. Placeholder names
 * only. The saved choice is `decided`, so the first-open question does not cover every frame.
 */
const PREVIEW_REPOSITORIES = [
  { path: `${PREVIEW_ROOT}/web`, folder: 'web', branch: 'main' },
  { path: `${PREVIEW_ROOT}/api`, folder: 'api', branch: 'develop' },
] as const

const previewRepositories = (root: string, paths: readonly string[] | null, discover: boolean): ProjectRepositories => {
  if (root !== PREVIEW_ROOT) return { anchor: root, kind: 'repository', members: [], found: [], decided: true }
  const members = (paths ?? PREVIEW_REPOSITORIES.map((repository) => repository.path)).map((path) => ({ path, folder: path.split('/').at(-1) ?? path }))
  return { anchor: root, kind: 'folder', members, found: discover ? PREVIEW_REPOSITORIES : [], decided: true }
}

/** What each of the demo folder's repositories holds, so both groups of Changes have something to commit. */
const previewRepositoryStatus = (root: string): GitStatus | null => {
  const repository = PREVIEW_REPOSITORIES.find((one) => one.path === root)
  if (!repository) return null
  return {
    root,
    branch: repository.branch,
    ahead: 0,
    behind: 0,
    files: repository.folder === 'web'
      ? [{ path: 'src/checkout.ts', status: 'modified', staged: false }, { path: 'src/cart.ts', status: 'modified', staged: false }]
      : [{ path: 'src/orders.ts', status: 'modified', staged: false }],
    concluding: null,
  }
}

/** The smallest store the mounted screens call. */
class PreviewStore {
  /** No page was closed in a fixture, so a blank pane offers an address, not a reopen. */
  readonly hasClosedBrowserTabs = false
  /** A waiting message half changed here is there again after another page, as in the app. */
  readonly queueEdits: AppStore['queueEdits'] = new Map()
  hasClosedBrowserTabsFor(_profile: string | null): boolean { return false }

  /** Preview fixtures share the renderer's explicit synthetic clock. */
  hostTime(): { lowerMs: number; upperMs: number } {
    const now = Date.now()
    return { lowerMs: now, upperMs: now }
  }

  /** The same unavailable facade as a flag-off real desk; opt-in fixtures replace it. */
  readonly lead = createLeadState({ request: (method, params) => this.transport.request(method, params) as never }, () => this.getSnapshot().leadAvailable)

  /**
   * Use this computer's apps from a phone, as a frame sets it: off, with both
   * grants, until then. The switch, Use apps and Stop answer from here.
   */
  screenState: import('@harnessdesk/protocol').ScreenState = { enabled: false, available: false, reason: 'off', permissions: { screenRecording: true, accessibility: true }, session: null }
  #screen(enabled: boolean): import('@harnessdesk/protocol').ScreenState {
    const { permissions, session } = this.screenState
    const reason = this.screenState.reason === 'macos' ? 'macos' : !enabled ? 'off' : !permissions.screenRecording || !permissions.accessibility ? 'permissions' : undefined
    return { enabled, available: reason === undefined, ...(reason ? { reason } : {}), permissions, session: enabled ? session : null }
  }

  /** Whether a paired phone may start a saved Flow, as the fixture desk holds it: off, as a new desk is. */
  phoneStarts: import('@harnessdesk/protocol').PhoneStartsView = { version: 1, revision: 0, mayStart: false, dailyStarts: 10, day: '2026-12-23', started: 0, remaining: 10 }

  /** The desk's answer to a phone-link or screen method, from what a frame put there; undefined for any other method. */
  answerPhone(method: string, params?: unknown): unknown {
    if (method === 'phone/state') return this.phone.state
    if (method === 'phone/starts/get') return this.phoneStarts
    if (method === 'phone/starts/set') {
      const { mayStart } = params as { mayStart?: boolean }
      this.phoneStarts = { ...this.phoneStarts, revision: this.phoneStarts.revision + 1, ...(mayStart === undefined ? {} : { mayStart }) }
      return this.phoneStarts
    }
    if (method === 'phone/pairing') {
      const kind = (params as { kind?: 'browser' | 'assistant' } | undefined)?.kind
      return { id: `preview-${++this.#pairingSerial}`, ...(kind ? { kind } : {}), url: `harnessdesk://pair?c=preview${kind === 'assistant' ? 'Preview'.repeat(68) : ''}`, expiresAt: Date.now() + 600_000, addresses: [], away: kind !== undefined }
    }
    if (method === 'screen/state') return this.screenState
    if (method === 'screen/settings/update') { this.screenState = this.#screen((params as { enabled: boolean }).enabled); return this.screenState }
    if (method === 'screen/stop') { this.screenState = { ...this.screenState, session: null }; return { restored: true } }
    if (method === 'phone/device/update') {
      const change = params as import('@harnessdesk/protocol').HostParams<'phone/device/update'>
      return { ...this.phone.state, devices: this.phone.state.devices.map(held => {
        if (held.id !== change.device) return held
        const { olderWords, ...known } = held
        if ('agree' in change) return { ...known, tiers: ['read'] as const }
        if (!('turn' in change)) return { ...held, tiers: change.tiers }
        const { tier, on } = change.turn
        const { unusedOff, ...rest } = held, off = (unusedOff ?? []).filter(one => one !== tier)
        return { ...rest, tiers: [...held.tiers.filter(one => one !== tier), ...(on ? [tier] : [])], ...(off.length ? { unusedOff: off } : {}) }
      }) }
    }
    return undefined
  }

  /** The phone link, answered from what a frame puts there with `phone.changed`. */
  readonly phone: ReturnType<typeof createPhoneState> = createPhoneState({
    request: async (method: string, params?: unknown) => (this.answerPhone(method, params) ?? this.phone.state) as never,
  })
  /** The assistants, answered as the host would from what a frame puts there with `assistants.changed`. */
  readonly assistants: ReturnType<typeof createAssistantsState> = createAssistantsState({
    request: async (method: string, params?: unknown) => answerAssistants(this.assistants.state, method, params) as never,
  })
  #snapshot: AppSnapshot
  #teamFrameSerial = 0
  #pairingSerial = 0
  #listeners = new Set<() => void>()

  constructor(seed: Partial<AppSnapshot> = {}) {
    this.#snapshot = {
      ...emptySnapshot(),
      status: 'open',
      preferencesLoaded: true,
      goalList: { status: 'ready' },
      // The fixture desk has worked: its drafts open on the plain pane, and
      // only the first-run entry (`first-run.tsx`) shows a new desk's welcome.
      deskWorked: true,
      // The sidebar wants a real project open; the team room wants its board,
      // and the board is keyed on the folder — so the fixture folder is the
      // sidebar's own root and the board moves to it.
      workspace: previewWorkspace,
      workspaces: previewWorkspaces,
      runtimes: [
        {
          ...previewPrimaryRuntime(),
          ceilings: {
            read: { settings: [{ option: 'permissions', value: ':read-only' }], how: 'Read-only sandbox; anything past it asks you' },
            edit: {
              settings: [{ option: 'permissions', value: ':workspace' }],
              how: 'Workspace sandbox: it changes files here, but cannot commit, reach the network or listen on a port; anything past it asks you',
            },
          },
        } as RuntimeInfo,
        runtime('claude', 'Beta'),
        runtime('cursor', 'Gamma'),
      ],
      activeRuntime: runtimeId('codex'),
      // A list with nothing selected cannot show what selection looks like,
      // which is most of what a sidebar's design is. `s1` is the second row —
      // mid-list, so the filled row has neighbours on both sides.
      activeSessionKey: PREVIEW_SESSION_KEY,
      health: { state: 'ready' },
      healthByRuntime: {
        codex: { state: 'ready' },
        claude: { state: 'ready' },
        cursor: { state: 'ready' },
      },
      accountsByRuntime: previewAccounts,
      history: previewHistory,
      foldersGone: new Map([[previewHistory[2]!.cwd, 'This folder no longer exists.']]),
      usage: previewUsage,
      plugins: previewPlugins,
      // The agent-side pages want something to list: a catalogue with a
      // default, a thinking model and effort levels; a route that works and
      // one the agent cannot speak; a saved preset; skills of every scope,
      // one of them not switchable.
      models: [
        {
          id: 'gpt-6.2-sol',
          displayName: 'GPT-6.2-Sol',
          description: 'Best for everyday, complex tasks',
          reasoningLevels: [
            { id: 'low', label: 'Low' },
            { id: 'medium', label: 'Medium' },
            { id: 'high', label: 'High' },
            { id: 'xhigh', label: 'Extra high' },
          ],
          supportsImages: true,
          isDefault: true,
        },
        {
          id: 'gpt-6-luna',
          displayName: 'GPT-6-Luna',
          description: 'Fast and affordable agentic coding model',
          reasoningLevels: [
            { id: 'low', label: 'Low' },
            { id: 'medium', label: 'Medium' },
          ],
          supportsImages: true,
        },
        {
          id: 'gpt-6.1-terra',
          displayName: 'GPT-6.1 Terra',
          description: 'Long-context research model',
          reasoningLevels: [],
          supportsImages: false,
          thinking: 'always',
        },
      ],
      routes: [
        {
          id: 'r1',
          name: 'Team proxy',
          endpoint: 'https://proxy.example.com/v1',
          wireProtocol: 'responses',
          credentialRef: 'cred_r1',
          model: 'gpt-6.2-sol',
          usable: true,
        },
        {
          id: 'r2',
          name: 'Local gateway',
          endpoint: 'http://localhost:4000/v1',
          wireProtocol: 'chat',
          credentialRef: 'cred_r2',
          usable: false,
          reason: 'this agent speaks responses, not chat',
        },
      ],
      customPresets: [
        {
          id: 'custom-1',
          name: 'High effort, asks first',
          description: 'GPT-6.2-Sol · High · Read only',
          runtime: 'codex',
          values: {},
        },
      ],
      skills: [
        {
          name: 'code-review',
          displayName: 'Code Review',
          description: 'Review the current diff for correctness bugs and reuse cleanups. Use when the user asks for a review, before opening a PR, or after a large refactor.',
          shortDescription: 'Review the current diff for correctness bugs.',
          enabled: true,
          path: '/home/u/.claude/skills/code-review',
          scope: 'user',
        },
        {
          name: 'brainstorming',
          description: 'Use before any creative work — creating features, building components, adding functionality. Explores intent and requirements before implementation.',
          enabled: true,
          path: '/home/u/code/HarnessDesk/.claude/skills/brainstorming',
          scope: 'repo',
        },
        {
          name: 'deploy-notes',
          description: 'Draft the release notes from the merged PRs.',
          enabled: false,
          path: '/home/u/.claude/skills/deploy-notes',
          scope: 'user',
        },
        {
          name: 'playwright',
          displayName: 'Playwright',
          description: 'Drive a headed browser for end-to-end checks.',
          enabled: true,
          scope: 'system',
          toggleable: false,
        },
      ],
      planEdits: {},
      listPrefs: {
        density: 'compact',
        agent: null,
        sort: 'recency',
        pinned: [],
        // The one conversation whose worktree is gone (`foldersGone` above) is
        // pinned: a folder that is gone is not listed as a project, and a
        // conversation somebody pinned is the one thing of it that still is.
        pinnedSessions: [String(sessionKey(runtimeId('codex'), 's2' as SessionId))],
        collapsed: [],
        panelsCollapsed: [],
        panelsExpanded: [],
        othersOpen: false,
      },
      teams: new Map([
        [PREVIEW_ROOM, TEAM],
        [EMPTY_ROOM, { ...TEAM, id: EMPTY_ROOM, name: 'Empty room', intents: [], plans: [] }],
        [EDGE_ROOM, EDGE_TEAM],
        [EVIDENCE_ROOM, EVIDENCE_TEAM],
        ...PREVIEW_GOALS.map((view) => [view.goal.id, view.board] as const),
      ]),
      goals: new Map(PREVIEW_GOALS.map((view) => [view.goal.id, view])),
      boardEvidence: new Map([[EVIDENCE_ROOM, EVIDENCE_BOARD]]),
      /*
       * Every session here carries `turns`, and that is not optional padding.
       * `isBusy(session)` reads `session.turns.length`, so a `Session` cast
       * from a literal without it throws the moment the room renders its
       * roster — which is exactly what "TeamRoomPane throws in the preview"
       * was, for as long as it stood.
       */
      sessions: new Map([
        [
          sessionKey(runtimeId('codex'), 's1' as SessionId),
          {
            ...previewSession,
            settings: {
              ...previewSession.settings,
              cwd: previewSession.cwd,
              model: 'gpt-6.2-sol',
              agent: 'code-reviewer',
              // Not the roster's digest: the file has moved on since this was handed over.
              briefDigest: 'digest-when-it-started',
              ceiling: { level: 'read', hold: 'held' },
              ceilingNote: 'Read-only sandbox; anything past it asks you',
              seatLabel: 'Alpha · GPT-6.2-Sol',
              passedOver: [
                { seat: { runtime: 'cursor' }, label: 'Gamma', runtimeName: 'Gamma', state: 'passed', reason: { kind: 'signedOut' }, fix: { kind: 'signIn', runtime: 'cursor' } },
              ],
            },
          } as unknown as Session,
        ],
        [
          sessionKey(runtimeId('codex'), 'c1' as SessionId),
          {
            id: 'c1',
            runtime: runtimeId('codex'),
            title: 'API migration',
            cwd: PREVIEW_ROOT,
            /* Mid-turn on purpose. Whether a member is working is the fact the
               room's rail exists to show without anything being opened, and a
               fixture where nothing is ever running cannot show it. */
            status: { type: 'active' },
            /* `isBusy` reads the last turn, so a session without `turns` is not
               a smaller fixture — it is one that throws the moment anything
               asks whether this member is working. */
            turns: [],
            itemsLoaded: true,
          } as unknown as Session,
        ],
        /* The edge board's holder: a conversation with a title of its own,
           beside a room nickname that is not the same string. That pair is
           the whole two-name row, and without it the card draws one name and
           the split that used to be wrong cannot be seen. */
        [
          sessionKey(runtimeId('cursor'), 'x1' as SessionId),
          {
            id: 'x1',
            runtime: runtimeId('cursor'),
            title: 'checkout tests',
            cwd: PREVIEW_ROOT,
            status: { type: 'idle' },
            turns: [],
            itemsLoaded: true,
          } as unknown as Session,
        ],
        [
          sessionKey(runtimeId('claude'), 'k1' as SessionId),
          {
            id: 'k1',
            runtime: runtimeId('claude'),
            title: 'Auth refactor',
            cwd: PREVIEW_ROOT,
            status: { type: 'idle' },
            turns: [],
            itemsLoaded: true,
          } as unknown as Session,
        ],
      ]),
      agents: PREVIEW_AGENTS,
      agentsProject: PREVIEW_ROOT,
      agentPlans: PREVIEW_PLANS,
      seating: {
        revision: 1,
        path: '/home/u/.harnessdesk/seating.json',
        entries: [
          {
            id: 'code-reviewer',
            seats: [
              { runtime: 'cursor', model: 'gamma-pro' },
              { runtime: 'claude', model: 'opus', effort: 'high' },
            ],
          },
        ],
        problems: [
          {
            id: 'security-reviewer',
            at: '[1]',
            text: '“+fast” is not a switch a seat takes — the only one is +thinking',
          },
        ],
      } satisfies MachineSeating,
      seatAgents: new Map([[seatAgentKey(previewSession.cwd, 'code-reviewer'), PREVIEW_AGENTS[0] ?? null]]),
      home: PREVIEW_ROOT.split('/').slice(0, -2).join('/'),
      lanes: [{ id: 'settings-lane', goal: 'settings-goal', seat: null, cwd: '~/code/storefront-review', branch: 'review/settings', ports: { start: 30000, end: 30019 }, browserProfile: null, state: 'retained', createdAt: now }],
      stateDir: '/home/u/.harnessdesk',
      ...seed,
      // Preview seeds model a full history unless they name the separate
      // identity history explicitly (as the unloaded-search fixture does).
      // Keep that store invariant when a screen supplies its own history.
      features: seed.features ?? { lead: seed.leadAvailable ?? false, mobile: seed.phoneLink ?? false },
      historyIdentity: seed.historyIdentity ?? seed.history ?? previewHistory,
    } as AppSnapshot
    this.#watchWindowWidth()
    this.#applyPlans()
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  /** The rig keeps all of its Team records in memory, including empty history. */
  async loadGoals(): Promise<void> {}
  async loadTeamRuns(): Promise<void> {}
  async previewGoalWrap(goal: string, choices: WrapChoices): Promise<WrapPreview> {
    const { id: _id, wrappedAt: _at, ...receipt } = PREVIEW_WRAPPED
    return { stamp: 'preview', branchesGo: 2, receipt: { ...receipt, goal, summary: choices.summary, members: PREVIEW_KEPT_MEMBERS, kept: PREVIEW_KEPT } }
  }
  /** Never answered, so the page can show a wrap at work. */
  wrapGoal(): Promise<GoalReceipt> { return new Promise(() => {}) }

  /** The rig has no host to ask which limits a conversation is held to: a screen that wants to show one announces it in the session's settings. */
  async grantView(): Promise<GrantView | null> { return null }

  async loadTeamRunsBatch(teams: readonly string[]): Promise<{ loaded: ReadonlySet<string>; unavailable: ReadonlySet<string> }> {
    return {
      loaded: new Set(teams.filter(team => this.#snapshot.goals.has(team))),
      unavailable: new Set(teams.filter(team => !this.#snapshot.goals.has(team))),
    }
  }

  getSnapshot = (): AppSnapshot => this.#snapshot

  private computerState: import('@harnessdesk/protocol').ComputerState = {
    available: true, settings: { enabled: false, alwaysAllow: ['com.apple.TextEdit'], alwaysDeny: ['com.acme.Private'] },
    permissions: { accessibility: true, screenRecording: false },
  }
  async readComputer() { return this.computerState }
  async configureComputer(settings: import('@harnessdesk/protocol').ComputerSettings) { this.computerState = { ...this.computerState, settings }; return this.computerState }
  async requestComputerPermissions() { return this.computerState }
  async personHere(): Promise<void> {}
  async openComputerPermissionSettings(_permission: import('@harnessdesk/protocol').ComputerPermission): Promise<void> {}

  private simulatorState: import('@harnessdesk/protocol').SimulatorState = {
    setup: { available: true, code: 'ready', message: 'iOS Simulator is ready.', developerDirectory: '/Applications/Xcode.app/Contents/Developer' },
    defaultDevice: '11111111-1111-1111-1111-111111111111',
    devices: [
      { udid: '11111111-1111-1111-1111-111111111111', name: 'iPhone 18 Pro Max', runtime: 'iOS-27-0', state: 'Booted', managed: false, held: false },
      { udid: '22222222-2222-2222-2222-222222222222', name: 'HarnessDesk iPhone 1', runtime: 'iOS-26-5', state: 'Shutdown', managed: true, held: false },
    ],
  }
  async readSimulator() { return this.simulatorState }
  async setDefaultSimulator(defaultDevice: string | null) {
    this.simulatorState = { ...this.simulatorState, defaultDevice }
    return defaultDevice
  }
  async removeSimulator(udid: string) {
    const { devices, defaultDevice } = this.simulatorState
    if (!devices.some(d => d.udid === udid && d.managed && !d.held)) throw new Error('This simulator cannot be removed.')
    this.simulatorState = { ...this.simulatorState, devices: devices.filter(d => d.udid !== udid),
      defaultDevice: defaultDevice === udid ? null : defaultDevice }
  }
  async bootSimulator(udid: string): Promise<void> {
    this.simulatorState = { ...this.simulatorState, devices: this.simulatorState.devices.map(device => device.udid === udid ? { ...device, state: 'Booted' } : device) }
  }

  // A one-pixel frame that changes id on every capture, as the host's does; a tap on an older id is stale.
  private simulatorFrameCount = 0
  private simulatorFrame(udid: string): import('@harnessdesk/protocol').IosFrame {
    const frameId = `preview-frame-${++this.simulatorFrameCount}`
    return { udid, frameId, width: 1320, height: 2868, mimeType: 'image/png', url: 'data:image/png;base64,iVBORw0KGgo=' }
  }
  async readSimulatorFrame(udid: string) { return this.simulatorFrame(udid) }
  async tapSimulator(udid: string, _x: number, _y: number, frameId: string) {
    const current = `preview-frame-${this.simulatorFrameCount}`
    return { outcome: frameId === current ? 'tapped' as const : 'stale' as const, frame: this.simulatorFrame(udid) }
  }

  /** Nothing is archived here, so ⌘Z is left to the page. */
  takeBackLast(): boolean { return false }
  /** Nor is there anything of a project in Settings › Archive for the sidebar to count. */
  async countArchivedIn(): Promise<number> { return 0 }
  async loadFeatures(): Promise<void> {}
  async setFeature(feature: 'lead' | 'mobile', enabled: boolean): Promise<void> {
    const features = this.#snapshot.features ?? { lead: false, mobile: false }
    if (features.problem) throw new Error(features.problem.message)
    this.patch({ features: { ...features, [feature]: enabled } })
  }
  async repairFeatures(): Promise<void> { this.patch({ features: { lead: false, mobile: false } }) }

  patch(partial: Partial<AppSnapshot>): void {
    if (partial.features) {
      partial = { ...partial, leadAvailable: partial.features.lead && !partial.features.problem, phoneLink: partial.features.mobile && !partial.features.problem }
      if (!partial.phoneLink) this.phone.reset()
      else this.phone.changed({ method: 'phone/changed', params: { ...this.phone.state, enabled: true, deskName: 'Studio', deskId: 'preview-desk', port: 4455 } })
    }
    const next = { ...this.#snapshot, ...partial }
    if (partial.windowWidth !== undefined || partial.workbench !== undefined) {
      const narrowWindow = sidebarCannotHaveColumn(next.workbench, next.windowWidth)
      if (narrowWindow !== next.narrowWindow) {
        next.narrowWindow = narrowWindow
        next.sidebarFloating = false
      }
    }
    this.#snapshot = next
    for (const listener of this.#listeners) listener()
  }

  /* The window's width, as the app's store takes it (`setWindowWidth`): a frame
     that stands for a narrow window states the width rather than a flag. */
  setWindowWidth(width: number): void { this.setWindowSize(width, this.#snapshot.windowHeight) }
  setWindowSize(width: number, height: number): void {
    const { windowWidth, windowHeight, workbench, adjacentSession } = this.#snapshot
    if (width === windowWidth && height === windowHeight) return
    const next = adjacentSession ? workbench : tuckTerminalOnResize(workbench, windowWidth, width)
    this.patch({ windowWidth: width, windowHeight: height, ...(next !== workbench ? { workbench: next } : {}) })
  }

  /* Closing a turn-files card, with the function the app's store runs. */
  closeTurnFiles(key: string, turnId: string): void {
    this.patch({ closedTurnFiles: withClosedTurnFiles(this.#snapshot.closedTurnFiles, key, turnId) })
  }

  /* The terminal's live stream. A real subscription with nothing on the other
     end: the pane registers, unregisters on unmount, and hears nothing, which
     is exactly a shell that has gone quiet. Answered here rather than by the
     floor below so the page does not log a missing verb every time a
     terminal mounts. */
  #terminalListeners = new Map<string, Set<(notification: unknown) => void>>()
  onTerminal(terminalId: string, listener: (notification: never) => void): () => void {
    const set = this.#terminalListeners.get(terminalId) ?? new Set()
    set.add(listener as (notification: unknown) => void)
    this.#terminalListeners.set(terminalId, set)
    return () => {
      set.delete(listener as (notification: unknown) => void)
    }
  }

  /* The panel verbs, answered by the functions the app's own store answers
     them with. `AppStore.togglePanel` is one line — `toggleDock` over the
     workbench — and so is every verb below, so calling the same function here
     is not a model of the panel system: it is the panel system, minus the
     socket. What a reader sees on the Panels tab when they collapse a dock is
     what the app would do, because it is the code the app would run. */
  readonly #browserTileRegistry = new BrowserTileRegistry()
  mountBrowserTile(profile: string | null, mount: BrowserTileMount): () => void {
    return this.#browserTileRegistry.mount(profile, mount, browserTiles => this.patch({ browserTiles }))
  }
  loadLanePreferences = async (): Promise<void> => {}
  #browser(id: string, change: (view: BrowserView) => BrowserView): void {
    const view = viewAt(this.#snapshot.workbench, id)
    if (view?.kind === 'browser') this.#workbench(replaceView(this.#snapshot.workbench, id, change(view)))
  }
  noteBrowserUrl(id: string, tab: string, url: string): void {
    this.#browser(id, view => patchBrowserTab(view, tab, { url }))
  }
  selectBrowserTab(id: string, tab: string): void {
    this.#browser(id, view => ({ ...view, active: tab }))
  }
  newBrowserTab(id: string, url = 'about:blank'): void {
    this.#browser(id, view => addBrowserTab(view, url))
  }

  #workbench(next: AppSnapshot['workbench']): void {
    const view = findPane(next.main, next.main.focused)?.view
    const navigation = next.navigation === this.#snapshot.workbench.navigation && next.navigation.current.kind === 'work'
      && (view?.kind === 'conversation' || view?.kind === 'room')
      ? visitDestination(next.navigation, destinationOf(view), true) : next.navigation
    const workbench = navigation === next.navigation ? next : { ...next, navigation }
    this.patch({ workbench, layout: workbench.main, navCanBack: navigation.back.length > 0, navCanForward: navigation.forward.length > 0 })
  }
  openTeamMemberChat(room: string, member: SessionKey): void {
    const pane = panes(this.#snapshot.workbench.main.root).find(one => one.view.kind === 'room' && one.view.room === room)
    if (pane?.view.kind !== 'room') return
    const view = { ...pane.view, framePage: 'room' as const, chatLayout: 'thread' as const, chatMember: member }
    const workbench = replaceTeamPayload(this.#snapshot.workbench, pane.id, view)
    this.#workbench({ ...workbench, navigation: visitDestination(workbench.navigation, destinationOf(view)) })
  }
  #navigateHistory(direction: 'back' | 'forward'): void {
    const after = stepDestination(this.#snapshot.workbench.navigation, direction)
    if (!after) return
    if (after.current.kind !== 'work') {
      this.#workbench({ ...this.#snapshot.workbench, navigation: after })
      return
    }
    const before = this.#snapshot.workbench
    const main = showPane(before.main, before.main.focused, after.current.view)
    this.#workbench({ ...before, main, navigation: after })
  }
  navigateBack(): Promise<void> { this.#navigateHistory('back'); return Promise.resolve() }
  navigateForward(): Promise<void> { this.#navigateHistory('forward'); return Promise.resolve() }
  setTeamFramePage(room: string, framePage: TeamFramePage, chatLayout?: TeamChatLayout): void {
    const pane = panes(this.#snapshot.workbench.main.root).find(one => one.view.kind === 'room' && one.view.room === room)
    if (pane?.view.kind !== 'room') return
    const { chatMember, ...current } = pane.view
    if (chatMember === undefined && current.framePage === framePage && (chatLayout === undefined || current.chatLayout === chatLayout)) return
    this.#workbench(replaceTeamPayload(this.#snapshot.workbench, pane.id, { ...current, framePage, ...(chatLayout ? { chatLayout } : {}) }))
  }
  setRoomWatching(id: string, watching: readonly import('@harnessdesk/protocol').SessionKey[]): void {
    const current = viewAt(this.#snapshot.workbench, id)
    if (current?.kind !== 'room' || JSON.stringify(current.watching ?? []) === JSON.stringify(watching)) return
    this.#workbench(replaceTeamPayload(this.#snapshot.workbench, id, { ...current, watching: [...watching] }))
  }
  setRoomSideBySide(id: string, state: SideBySideState): void {
    const current = viewAt(this.#snapshot.workbench, id)
    if (current?.kind !== 'room') return
    const next = toStored(state)
    if (JSON.stringify(current.sideBySide ?? null) === JSON.stringify(next ?? null)) return
    const { sideBySide: _old, ...rest } = current
    this.#workbench(replaceTeamPayload(this.#snapshot.workbench, id, next ? { ...rest, sideBySide: next } : rest))
  }
  workSubject(): string | null { return fixedSubject(this.#snapshot.workbench.main) }
  chooseWorkTool(tool: WorkTool, mode: string = tool, toggle = false): void {
    const subject = this.workSubject()
    if (!subject) { this.resultNotice('warning', 'Open a conversation or Team before opening this tool.'); return }
    const before = this.#snapshot.workbench
    if (tool === 'terminal' && !dockViews(before.bottom).some(one => before.toolOwners[one.id] === subject && one.view.kind === 'terminal')) { void this.openTerminal(); return }
    const intent = chooseSubjectTool(before, subject, tool, mode, toggle)
    if (intent.open && mode === tool && (tool === 'changes' || tool === 'activity' || tool === 'simulator')
      && !dockViews(before.right).some(one => before.toolOwners[one.id] === subject && one.view.kind === tool)) {
      this.showViewIn('right', { kind: tool }); return
    }
    const pane = findPane(before.main, before.main.focused)!
    const candidates = dockViews(before.right).filter(one => before.toolOwners[one.id] === subject && one.view.kind === mode)
    const active = activeView(before.right)
    const cached = candidates.find(one => one.id === active?.id && supportsFixedTool(one.view, this.#snapshot.contributions))
      ?? candidates.find(one => supportsFixedTool(one.view, this.#snapshot.contributions)) ?? candidates[0]
    const refusal = cached && fixedToolRefusal(before, cached.id, this.#snapshot.contributions)
    if (refusal) { this.resultNotice('warning', refusal); return }
    const selected = cached && intent.open ? activate(before, 'right', cached.id) : before
    this.#workbench({ ...selected, right: { ...selected.right, collapsed: !intent.open },
      frameTools: { ...before.frameTools, [subject]: intent },
      frameSubjects: { ...before.frameSubjects, [subject]: { paneId: pane.id, view: pane.view } } })
  }
  toggleWorkRail(): void { this.#workbench(toggleWorkRailIn(this.#snapshot.workbench)) }
  togglePageRail(page: string): void { this.#workbench(togglePageRailIn(this.#snapshot.workbench, page)) }
  swapWorkPane(): void { this.#workbench(swapWorkPaneIn(this.#snapshot.workbench)) }
  selectWorkToolTab(tool: WorkTool): void {
    const subject = this.workSubject()
    if (subject) this.#workbench(selectToolTab(this.#snapshot.workbench, subject, tool, this.#snapshot.contributions))
  }
  closeWorkToolTab(): void {
    const subject = this.workSubject()
    if (subject) this.#workbench(closeToolTab(this.#snapshot.workbench, subject, this.#snapshot.contributions))
  }
  toggleWorkPanel(): void {
    const subject = this.workSubject()
    if (!subject) return
    const current = this.#snapshot.workbench.frameTools[subject] ?? { tool: 'details', mode: 'details', open: false }
    if (current.tabs?.length === 0) {
      const before = this.#snapshot.workbench
      this.#workbench({ ...before, right: { ...before.right, collapsed: current.open },
        frameTools: { ...before.frameTools, [subject]: { ...current, open: !current.open } } })
      return
    }
    this.chooseWorkTool(current.tool, current.mode, true)
  }
  showViewIn(area: AreaId, view: PaneView): void {
    if (view.kind === 'plugin' && !supportsFixedTool(view, this.#snapshot.contributions)) {
      this.resultNotice('warning', 'This plugin panel does not support the fixed right panel.'); return
    }
    const routed = admitFixedTool(this.#snapshot.workbench, view)
    if (routed) { this.#workbench(routed); return }
    if (view.kind === 'terminal') this.#workbench(dock(this.#snapshot.workbench, 'bottom', view))
    else if (view.kind === 'board') this.requestTeamFrame(view.room, 'board')
    else if (view.kind === 'run-steps') {
      const pane = findPane(this.#snapshot.workbench.main, this.#snapshot.workbench.main.focused)
      if (pane?.view.kind === 'room') this.requestTeamFrame(pane.view.room, 'run', 'timeline')
      else this.resultNotice('warning', 'Open a Team to view its Run Timeline.')
    }
    else if (area === 'main') { const before = this.#snapshot.workbench; this.#workbench({ ...before, main: showPane(before.main, before.main.focused, view) }) }
  }
  setDetailsTab(kind: 'changes' | 'activity' | 'trajectory' | 'agents' | 'tasks' | null): void {
    if (kind === null) { const subject = this.workSubject(); if (subject && this.#snapshot.workbench.frameTools[subject]?.open) this.toggleWorkPanel(); return }
    const next = admitFixedTool(this.#snapshot.workbench, { kind }, true)
    if (next) this.#workbench(next)
  }
  openDetailsTab(kind: 'changes' | 'activity' | 'trajectory' | 'agents' | 'tasks'): void { this.showViewIn('right', { kind }) }
  openChangesFor(root: string): void { this.showViewIn('right', { kind: 'changes', root }) }
  showView(kind: PaneView['kind']): void {
    if (kind === 'changes' || kind === 'activity' || kind === 'trajectory' || kind === 'agents' || kind === 'tasks') this.setDetailsTab(kind)
    else if (kind === 'browser') this.openBrowser()
    else if (kind === 'terminal') void this.openTerminal()
    else if (kind === 'git') this.openGitHistory()
    else if (kind === 'run-steps' || kind === 'simulator') this.showViewIn('right', { kind })
    else if (kind === 'board') this.openTeamBoard()
  }
  openBrowser(url?: string, options: { readonly split?: 'row' | 'column' | null; profile?: string | null } = {}): void {
    const profile = options.profile ?? null
    if (profile !== null && !isBrowserProfile(profile)) throw new Error('Invalid browser profile.')
    const before = this.#snapshot.workbench
    const browsers = dockViews(before.right).filter(one => one.view.kind === 'browser' && (one.view.profile ?? null) === profile)
    const held = browsers[0]
    if (held?.view.kind === 'browser') {
      const tab = drivenBrowserTab(held.view)
      const updated = url ? replaceView(before, held.id, { ...patchBrowserTab(held.view, tab.id, { url }), active: tab.id }) : before
      this.#workbench(updated)
      this.revealView(held.id)
      return
    }
    this.showViewIn('right', browserView(url ?? 'about:blank', profile))
  }
  openGitHistory(): void { this.showViewIn('right', { kind: 'git', root: PREVIEW_ROOT }) }
  openFile(path: string): void { if (this.#snapshot.activeRuntime) this.showViewIn('right', { kind: 'file', path, runtime: this.#snapshot.activeRuntime }) }
  openPreview(path: string): void { if (this.#snapshot.activeRuntime) this.showViewIn('right', { kind: 'preview', path, runtime: this.#snapshot.activeRuntime }) }
  /** A preview terminal attaches only when a frame or a press opens it, so it always takes the keyboard. */
  takeTerminalKeys(_terminalId: string): boolean {
    return true
  }

  async openTerminal(options: { cwd?: string; command?: readonly string[] } = {}): Promise<void> {
    if (this.#snapshot.windowHeight < FRAME.bottomPanel.min * 2) {
      this.resultNotice('warning', 'The terminal needs a window at least 240px tall.')
      return
    }
    if (!this.#snapshot.activeRuntime) return
    const subject = this.workSubject()
    const before = this.#snapshot.workbench
    const next = dock(before, 'bottom', { kind: 'terminal', terminalId: 'frame-pty', runtime: this.#snapshot.activeRuntime, cwd: options.cwd ?? PREVIEW_ROOT, ...(options.command ? { command: options.command } : {}) }, subject ?? undefined)
    const entry = dockViews(next.bottom).find(one => one.view.kind === 'terminal' && !before.toolOwners[one.id])
    this.#workbench({ ...next, toolOwners: entry && subject ? { ...next.toolOwners, [entry.id]: subject } : next.toolOwners })
    this.chooseWorkTool('terminal')
  }
  closeTerminal(terminalId: string): void {
    const before = this.#snapshot.workbench
    const mount = mountOfTerminal(before, terminalId)
    if (mount) this.#workbench(closeEmptyTerminalFrame(undock(before, mount), before.toolOwners[mount]))
  }
  closeTerminalDock(subject?: string): void {
    let workbench = this.#snapshot.workbench
    for (const area of ['bottom', 'right'] as const) {
      for (const one of dockViews(workbench[area])) {
        const owner = workbench.toolOwners[one.id]
        if (one.view.kind === 'terminal' && (subject === undefined || owner === undefined || owner === subject)) workbench = undock(workbench, one.id)
      }
    }
    workbench = { ...workbench, frameTools: Object.fromEntries(Object.entries(workbench.frameTools).map(([owner, intent]) =>
      [owner, intent.tool === 'terminal' && (subject === undefined || owner === subject) ? { ...intent, open: false, expanded: false } : intent])) }
    this.#workbench(workbench)
  }
  requestTeamFrame(room: string, page: 'board' | 'run', runView?: 'timeline' | 'flow', decision?: number): void {
    const before = this.#snapshot.workbench, pane = findPane(before.main, before.main.focused)!
    this.#workbench({ ...before, main: showPane(before.main, pane.id, { kind: 'room', room }) })
    this.#teamFrameSerial = Math.max(this.#teamFrameSerial, ...Object.values(this.#snapshot.teamFrameRequests).map(one => one.serial)) + 1
    this.patch({ teamFrameRequests: { ...this.#snapshot.teamFrameRequests,
      [room]: { serial: this.#teamFrameSerial, page, ...(runView ? { runView } : {}), ...(decision !== undefined ? { decision } : {}) } } })
  }
  openTeamDecision(room: string, card: number): void { this.requestTeamFrame(room, 'board', undefined, card) }
  async openTeamWaiting(room: string): Promise<void> {
    const card = waitingDecisionOf(room, this.#snapshot)
    if (card !== null) this.openTeamDecision(room, card)
    else this.openTeamRoom(room)
  }
  consumeTeamFrame(room: string, serial: number): boolean {
    if (this.#snapshot.teamFrameRequests[room]?.serial !== serial) return false
    const { [room]: _request, ...teamFrameRequests } = this.#snapshot.teamFrameRequests
    this.patch({ teamFrameRequests })
    return true
  }
  revealView(id: string): void {
    const before = this.#snapshot.workbench
    const refusal = fixedToolRefusal(before, id, this.#snapshot.contributions)
    if (refusal) { this.resultNotice('warning', refusal); return }
    const fixed = revealFixedTool(before, id)
    if (fixed) { this.#workbench(fixed); return }
    const area = areaOfMount(before, id)
    if (area === 'main') { this.focusPane(id); return }
    this.#workbench(focusView(activate(before, area, id), id))
  }
  resultNotice(level: 'warning' | 'error' | 'info', message: string): void {
    const at = Date.now()
    this.patch({ notices: [...this.#snapshot.notices.slice(-4), { id: `frame-${at}`, level, message, at }] })
  }
  openTeamBoard(room?: string): void {
    const pane = findPane(this.#snapshot.layout, this.#snapshot.layout.focused)
    const base = room ?? (pane?.view.kind === 'room' ? pane.view.room : undefined)
    if (base) this.requestTeamFrame(base, 'board')
  }
  markTeamSeen(room: string): void {
    const view = this.#snapshot.goals.get(room)
    if (view) this.patch({ goals: new Map(this.#snapshot.goals).set(room, { ...view, lastSeenAt: Date.now() }) })
  }
  openTeamRoom(room: string, chatMember?: SessionKey): void {
    this.markTeamSeen(room)
    if (!chatMember) { this.showViewIn('main', { kind: 'room', room }); return }
    const before = this.#snapshot.workbench
    const current = findPane(before.main, before.main.focused)?.view
    const view = { ...(current?.kind === 'room' && current.room === room ? current : { kind: 'room' as const, room }),
      framePage: 'room' as const, chatLayout: 'thread' as const, chatMember }
    this.#workbench({ ...before, main: showPane(before.main, before.main.focused, view),
      navigation: visitDestination(before.navigation, destinationOf(view)) })
  }

  togglePanel(area: DockId): void {
    this.#workbench(toggleDock(this.#snapshot.workbench, area))
  }
  collapsePanel(area: DockId, collapsed: boolean): void {
    this.#workbench(collapseDock(this.#snapshot.workbench, area, collapsed))
  }
  zoomMainPane(paneId: string, scope: Zoom['scope']): void {
    const workbench = this.#snapshot.workbench
    const leaving = workbench.zoom?.area === 'main' && workbench.zoom.scope === scope
    const main = { ...workbench.main, expanded: leaving ? null : paneId, focused: paneId }
    this.#workbench(zoomArea({ ...workbench, main }, 'main', scope))
  }
  zoomPanel(area: AreaId, scope: Zoom['scope']): void {
    this.#workbench(zoomArea(this.#snapshot.workbench, area, scope))
  }
  moveView(id: string, to: AreaId, into?: StackId): void {
    this.#workbench(moveView(this.#snapshot.workbench, id, to, permits, into))
  }
  activateView(area: DockId, id: MountedId): void {
    this.#workbench(activate(this.#snapshot.workbench, area, id))
  }
  closeView(id: MountedId): void {
    this.#workbench(undock(this.#snapshot.workbench, id))
  }
  resizePanel(area: DockId, size: number): void {
    this.#workbench(resizeDock(this.#snapshot.workbench, area, size, this.#snapshot.windowHeight))
  }
  splitPanel(id: MountedId, direction: 'row' | 'column', place: 'before' | 'after' = 'after'): void {
    this.#workbench(splitDock(this.#snapshot.workbench, id, direction, place))
  }
  resizePanelSplit(area: DockId, branchId: string, ratio: number): void {
    this.#workbench(resizeDockSplit(this.#snapshot.workbench, area, branchId, ratio))
  }
  focusView(id: MountedId | null): void {
    if ((this.#snapshot.workbench.focus ?? null) === (id ?? null)) return
    this.#workbench(focusView(this.#snapshot.workbench, id))
  }
  focusPane(paneId: string): void {
    const workbench = this.#snapshot.workbench
    this.#workbench(focusView({ ...workbench, main: focusPaneIn(workbench.main, paneId) }, null))
  }

  /* The sidebar's verbs, answered as the app's store answers them
     (`toggleSidebar`, `closeFloatingSidebar` and `setNarrowWindow` in
     state/store.ts): a wide window collapses the column, a narrow one floats
     the sidebar over the page, and a panel given the whole window hands the
     sidebar back first. Narrow is read from the window's width, as the app
     reads it, so a narrow viewport floats the Panels tab's sidebar exactly
     where the app would float its own. */
  toggleSidebar(): void {
    const { workbench, narrowWindow } = this.#snapshot
    if (workbench.zoom && !areaVisible(workbench, 'sidebar')) {
      this.#workbench(zoomArea(workbench, workbench.zoom.area, 'content'))
      this.patch(narrowWindow ? { sidebarFloating: true } : { sidebarCollapsed: false })
      return
    }
    if (narrowWindow) this.patch({ sidebarFloating: !this.#snapshot.sidebarFloating })
    else this.patch({ sidebarCollapsed: !this.#snapshot.sidebarCollapsed })
  }
  closeFloatingSidebar(): void {
    if (this.#snapshot.sidebarFloating) this.patch({ sidebarFloating: false })
  }
  #watchWindowWidth(): void {
    if (typeof window === 'undefined') return
    const width = window.innerWidth
    this.#snapshot = {
      ...this.#snapshot,
      windowWidth: width,
      windowHeight: window.innerHeight,
      narrowWindow: sidebarCannotHaveColumn(this.#snapshot.workbench, width),
    }
    let frame: number | null = null
    window.addEventListener('resize', () => {
      if (frame !== null) return
      frame = window.requestAnimationFrame(() => {
        frame = null
        this.setWindowSize(window.innerWidth, window.innerHeight)
      })
    })
  }

  #team(mutate: (team: TeamState) => TeamState): void {
    const team = this.#snapshot.teams.get(PREVIEW_ROOM)
    if (!team) return
    this.patch({ teams: new Map([[PREVIEW_ROOM, mutate(team)]]) } as Partial<AppSnapshot>)
  }

  loadBoardEvidence = async (): Promise<void> => {}
  readSeatAttachments = async (): Promise<SeatAttachmentsRecord | null> => null
  runCheck = async (): Promise<{ readonly kind: 'unseen'; readonly unseen: CheckUnseen }> => ({
    kind: 'unseen',
    unseen: PREVIEW_UNSEEN,
  })
  seatRecord = async (runtime: string, sessionId: string): Promise<SeatRecord | null> =>
    sessionKey(runtime, sessionId) === PREVIEW_SESSION_KEY ? PREVIEW_SEAT : null
  // Mirrors the real `attachment/agent` handler's own contract: a full view
  // (even an empty one) for a readable Agent, never `undefined` — a
  // resolved-but-missing view is exactly what crashed the Library roster
  // read in #893, because nothing downstream expects that shape.
  readAgentAttachments = async (id: string, origin: AgentEntry['origin']): Promise<AgentAttachmentsView> => {
    const found = PREVIEW_AGENTS.find((one) => one.id === id && one.origin === origin)
    if (!found?.definition || found.digest === null) {
      throw new Error(`${found?.path ?? id} cannot be read as an Agent, so its attachments cannot be shown.`)
    }
    return {
      agent: found.id,
      origin: found.origin,
      agentDigest: found.digest,
      skillsMode: 'runtime-defaults',
      mcpMode: 'runtime-defaults',
      declarations: [],
      support: [],
    }
  }
  projectChecks = async (): Promise<ProjectChecks> => PREVIEW_CHECKS
  /** `AgentNotes`' own `NOTES.md` read — one Agent has prose worth showing, the rest read as having none, which is the ordinary case a roster's worth of Agents mostly has. */
  readAgentNotes = async (id: string, origin: AgentEntry['origin']): Promise<AgentNotesView> => {
    const found = PREVIEW_AGENTS.find((one) => one.id === id && one.origin === origin)
    if (id === 'code-reviewer') {
      return {
        path: `${found?.path.replace(/AGENT\.md$/, '') ?? ''}NOTES.md`,
        text: 'Prefer the smaller diff when two fixes both close the finding.',
        digest: 'notes-digest-code-reviewer',
        writable: found?.origin !== 'builtin',
        problem: null,
      }
    }
    return { path: `${found?.path.replace(/AGENT\.md$/, '') ?? ''}NOTES.md`, text: null, digest: null, writable: found?.origin !== 'builtin', problem: null }
  }
  clearAgentNotes = async (id: string, origin: AgentEntry['origin']): Promise<AgentNotesView> => ({
    path: `${PREVIEW_AGENTS.find((one) => one.id === id && one.origin === origin)?.path.replace(/AGENT\.md$/, '') ?? ''}NOTES.md`,
    text: '',
    digest: 'notes-digest-cleared',
    writable: true,
    problem: null,
  })

  // --- intake ------------------------------------------------------------
  projectTriggers = async (): Promise<import('@harnessdesk/protocol').TriggerProjectView> => triggerProjectView()
  triggerStopHistory = async () => ({ retainedStopTriggers: [], stopHistoryFull: false })
  previewTrigger = async (): Promise<import('@harnessdesk/protocol').TriggerArmPreview> => triggerArmPreview()
  armTrigger = async (): Promise<import('@harnessdesk/protocol').TriggerView> => triggerView({ armed: true, state: 'armed' })
  disarmTrigger = async (): Promise<import('@harnessdesk/protocol').TriggerView> => triggerView({ armed: false, state: 'off' })
  triggerHistory = async (): Promise<import('@harnessdesk/protocol').TriggerHistoryPage> => triggerHistoryPage()
  triggerDecisions = async (): Promise<import('@harnessdesk/protocol').TriggerDecisionsPage> => triggerDecisionsPage()
  setTriggerMode = async (
    _root: string, _id: string, mode: import('@harnessdesk/protocol').TriggerMode,
  ): Promise<import('@harnessdesk/protocol').TriggerDecisionsPage> => triggerDecisionsPage({ mode })
  reevaluateTriggerDecision = async (_root: string, _id: string, decision: string): Promise<import('@harnessdesk/protocol').TriggerDecision> =>
    triggerDecision({ id: decision, evaluations: 1 })
  triggerPreferences = async (): Promise<import('@harnessdesk/protocol').TriggerPreferences> => triggerPreferencesFixture()
  setTriggerPreferences = async (
    _revision: number, paused: boolean, dailyUsd: number,
  ): Promise<import('@harnessdesk/protocol').TriggerPreferences> => triggerPreferencesFixture({ paused, dailyUsd })
  triggerGoal = async (goal: string): Promise<import('@harnessdesk/protocol').TriggerGoalStatus | null> =>
    goal === PREVIEW_TRIGGER_GOAL.goal.id ? triggerGoalStatus({ goal }) : null
  private clientsMayAnswer = false
  loadClientsMayAnswer = async (): Promise<boolean> => this.clientsMayAnswer
  setClientsMayAnswer = async (value: boolean): Promise<boolean> => { this.clientsMayAnswer = value; return true }
  private mcpStarts: import('@harnessdesk/protocol').McpStartsView = {
    version: 1, revision: 0, dailyStarts: 20, day: '2026-11-11', started: 0, remaining: 20,
  }
  loadMcpStarts = async (): Promise<import('@harnessdesk/protocol').McpStartsView> => this.mcpStarts
  setMcpStarts = async (_revision: number, dailyStarts: number): Promise<import('@harnessdesk/protocol').McpStartsView> => {
    this.mcpStarts = { ...this.mcpStarts, dailyStarts, revision: this.mcpStarts.revision + 1, remaining: Math.max(0, dailyStarts - this.mcpStarts.started) }
    return this.mcpStarts
  }
  loadQuestionWait = async (): Promise<'5m'> => '5m'
  setQuestionWait = async (): Promise<boolean> => true
  private jobWake = true
  loadJobWake = async (): Promise<boolean> => this.jobWake
  setJobWake = async (value: boolean): Promise<boolean> => { this.jobWake = value; return true }
  private nameChats = true
  loadNameChats = async (): Promise<boolean> => this.nameChats
  setNameChats = async (value: boolean): Promise<boolean> => { this.nameChats = value; return true }
  loadUnattendedCeilings = async (): Promise<'seat' | 'refuse'> => 'refuse'
  setUnattendedCeilings = async (): Promise<void> => {}
  /* A pasted sign-in code goes nowhere here, and — unlike the fallback below,
     which prints what it was called with — is never written to the console. */
  submitLoginCode = async (): Promise<boolean> => false

  // --- flows -----------------------------------------------------------
  flowGeneration = (): number => 0
  flowCatalog = async (): Promise<readonly FlowEntry[]> => PREVIEW_FLOWS
  flowSource = async (_root: string, id: string): Promise<string> => PREVIEW_FLOW_SOURCE[id] ?? PREVIEW_FLOW_SOURCE['fix']!
  readCheckAttempts = async () => ({ attempts: [], complete: true })
  previewFlow = async (_root: string, source: string): Promise<FlowPreview> => previewFlowPreviewFor(source)
  startFlowGoal = async (): Promise<FlowExecution> => {
    console.info('[preview] startFlowGoal')
    throw new Error('Starting a flow is not wired up in the preview harness.')
  }
  previewFlowUpdate = async (_root: string, _id: string, mode: 'update' | 'customize'): Promise<FlowUpdatePreview> =>
    mode === 'update' ? PREVIEW_FLOW_UPDATE : PREVIEW_FLOW_CUSTOMIZE
  applyFlowUpdate = async (): Promise<FlowUpdateResult> => ({ state: 'applied', written: PREVIEW_FLOW_UPDATE.edits.map((edit) => edit.path), message: 'The flow update was applied.' })
  readFlowExecution = async (): Promise<FlowExecution> => { throw new Error('[preview] no live flow execution to read here') }
  readFlowExecutions = async (): Promise<void> => {}
  /** `run-preview-ended` is a Run that has settled: the host refuses in its own sentence and mints no token. */
  previewFlowRetry = async (run?: string): Promise<FlowPreview> => run === 'run-preview-ended' ? {
    ...FIX_PREVIEW,
    token: null,
    seats: [],
    commands: [],
    guards: [],
    problems: [{ level: 'error', at: 'run', text: 'This run is done. Start a new run to run this check again.' }],
  } : {
    ...FIX_PREVIEW,
    token: 'preview-retry-token',
    seats: [],
    commands: FIX_PREVIEW.commands.map((command) => ({ ...command, cwd: '/work/storefront' })),
    guards: [],
  }
  retryFlowCheck = async (): Promise<FlowExecution> => { throw new Error('[preview] no live flow run to retry here') }

  // --- the front door --------------------------------------------------
  openFrontDoor = (context: StartContext, goal?: { readonly id: string; readonly revision: number }): void =>
    this.patch({ frontDoor: { context, goal: goal ?? null, preview: null } })
  closeFrontDoor = (): void => this.patch({ frontDoor: null })
  confirmFrontDoorIndependent = (id: string): void => {
    const front = this.#snapshot.frontDoor
    if (front && !front.independent?.includes(id)) this.patch({ frontDoor: { ...front, independent: [...(front.independent ?? []), id] } })
  }
  previewFrontDoor = async (input: FrontDoorPreviewInput, options: { readonly publish?: boolean } = {}): Promise<FrontDoorPreview> => {
    const preview = frontDoorPreviewFor(input)
    if (options.publish !== false && this.#snapshot.frontDoor) this.patch({ frontDoor: { ...this.#snapshot.frontDoor, preview } })
    return preview
  }

  signInToHarnessDesk = async (): Promise<void> => {
    this.patch({ harnessDeskAccount: { status: 'pending', desk: { name: 'Jane’s MacBook Pro', reachable: false }, phones: [],
      pending: { userCode: 'ABCD-EFGH', verifyUrl: 'https://app.harnessdesk.app/link#code=ABCD-EFGH', expiresAt: Math.floor(Date.now() / 1000) + 600 } } })
  }
  openHarnessDeskSignIn = async (): Promise<void> => {}
  cancelHarnessDeskSignIn = async (): Promise<void> => { this.patch({ harnessDeskAccount: { status: 'signedOut', desk: { name: 'Jane’s MacBook Pro', reachable: false }, phones: [] } }) }
  signOutOfHarnessDesk = this.cancelHarnessDeskSignIn
  renameHarnessDesk = async (name: string): Promise<void> => {
    const status = this.#snapshot.harnessDeskAccount
    if (status) this.patch({ harnessDeskAccount: { ...status, desk: { ...status.desk, name } } })
  }
  setHarnessDeskReachable = async (reachable: boolean): Promise<void> => {
    const status = this.#snapshot.harnessDeskAccount
    if (status) this.patch({ harnessDeskAccount: { ...status, desk: { ...status.desk, reachable } } })
  }
  unlinkHarnessDeskPhone = async (deviceId: string): Promise<void> => {
    const status = this.#snapshot.harnessDeskAccount
    if (status) this.patch({ harnessDeskAccount: { ...status, phones: status.phones.filter(phone => phone.deviceId !== deviceId) } })
  }

  // --- the dials -----------------------------------------------------------
  setTheme = (theme: AppSnapshot['theme']): void => this.patch({ theme })
  setSpendChartMode = (spendChartMode: AppSnapshot['spendChartMode']): void => this.patch({ spendChartMode })
  setPalette = (palette: AppSnapshot['palette']): void => this.patch({ palette })
  setAccent = (accent: AppSnapshot['accent']): void => this.patch({ accent })
  setCorners = (corners: AppSnapshot['corners']): void => this.patch({ corners })
  setSurface = (surface: AppSnapshot['surface']): void => this.patch({ surface })
  setTypography = (typography: AppSnapshot['typography']): void => this.patch({ typography })
  setFaces = (faces: AppSnapshot['faces']): void => this.patch({ faces })
  setLook = (next: AppSnapshot['look']): void => this.patch({ look: next })
  setAppIcon = (appIcon: import('../lib/avatars').AvatarId | null): void => this.patch({ appIcon })
  updateHarnessDeskProfile = async (nickname: string | null): Promise<void> => {
    const status = this.#snapshot.harnessDeskAccount
    if (status?.status === 'signedIn' && status.account) this.patch({ harnessDeskAccount: { ...status, account: { ...status.account, nickname } } })
  }
  setProfile = (patch: ProfilePatch): void =>
    this.patch({ profile: applyProfile(this.#snapshot.profile, patch) })
  setDiffPrefs = (prefs: Partial<AppSnapshot['diffPrefs']>): void =>
    this.patch({ diffPrefs: { ...this.#snapshot.diffPrefs, ...prefs } })
  setEditorPrefs = (prefs: Partial<AppSnapshot['editorPrefs']>): void =>
    this.patch({ editorPrefs: { ...this.#snapshot.editorPrefs, ...prefs } })
  setListPrefs = (prefs: Partial<AppSnapshot['listPrefs']>): void =>
    this.patch({ listPrefs: { ...this.#snapshot.listPrefs, ...prefs } })

  // --- the composer's controls ---------------------------------------------
  // A choice lands on the conversation the way the host's answer would, so a
  // control reads back what was picked rather than the fixture's first word.
  setOption = async (id: string, value: OptionValue, key: SessionKey = PREVIEW_SESSION_KEY): Promise<void> => {
    const session = this.#snapshot.sessions.get(key)
    if (!session?.options) return
    const options = session.options.map((option) =>
      option.id === id ? ({ ...option, currentValue: value } as typeof option) : option,
    )
    this.patch({ sessions: new Map(this.#snapshot.sessions).set(key, { ...session, options }) })
  }

  // --- arranging the list --------------------------------------------------
  /*
   * These are real, not no-ops: folding a project, pinning one, expanding the
   * fold and pinning a session all change what the column looks like, which
   * is the whole reason to open this page. Every *other* verb the sidebar can
   * reach is answered by the proxy below.
   */
  toggleCollapsed = (root: string): void => {
    const collapsed = this.#snapshot.listPrefs.collapsed
    this.setListPrefs({
      collapsed: collapsed.includes(root)
        ? collapsed.filter((entry) => entry !== root)
        : [...collapsed, root],
    })
  }
  setProjectsCollapsed = (roots: readonly string[], collapsed: boolean): void => {
    const current = new Set(this.#snapshot.listPrefs.collapsed)
    for (const root of roots) collapsed ? current.add(root) : current.delete(root)
    this.setListPrefs({ collapsed: [...current] })
  }
  togglePinned = (root: string): void => {
    const pinned = this.#snapshot.listPrefs.pinned
    this.setListPrefs({
      pinned: pinned.includes(root) ? pinned.filter((entry) => entry !== root) : [...pinned, root],
    })
  }
  toggleSessionPinned = (key: string): void => {
    const pinned = this.#snapshot.listPrefs.pinnedSessions
    this.setListPrefs({
      pinnedSessions: pinned.includes(key)
        ? pinned.filter((entry) => entry !== key)
        : [...pinned, key],
    })
  }
  moveProject = (root: string, toIndex: number): void => {
    const pinned = this.#snapshot.listPrefs.pinned.filter((entry) => entry !== root)
    if (toIndex < 0 || toIndex > pinned.length) return this.setListPrefs({ pinned })
    this.setListPrefs({ pinned: [...pinned.slice(0, toIndex), root, ...pinned.slice(toIndex)] })
  }
  setProjectExpanded = (folders: readonly string[], expanded: boolean): void => {
    const rest = (this.#snapshot.listPrefs.expandedProjects ?? []).filter((entry) => !folders.includes(entry))
    this.setListPrefs({ expandedProjects: expanded ? [...rest, folders[0]!] : rest })
  }
  setOthersOpen = (othersOpen: boolean): void => this.setListPrefs({ othersOpen })
  forgetFolders = async (folders: readonly string[]): Promise<void> =>
    this.setListPrefs({ forgottenFolders: [...new Set([...(this.#snapshot.listPrefs.forgottenFolders ?? []), ...folders])] })

  // --- the team verbs, against the fixture ---------------------------------
  /* Annotated rather than inferred. An `async () =>` answers to nothing, which
     is how these objects once shipped without the `nickname` that
     `TeamPeerInfo` requires — a fixture that did not satisfy the type it was
     standing in for, and a room that threw because of it. */
  teamPeers = async (): Promise<readonly TeamPeerInfo[]> => [
    {
      runtime: runtimeId('codex'),
      sessionId: 'c1',
      title: 'API migration',
      /* The fixture names no real harness anywhere — the runtimes above are
         Alpha, Beta and Gamma — so a screen can never be read as a claim about
         one vendor's product. */
      agent: 'Alpha',
      nickname: 'Alpha',
      model: 'alpha-max',
      busy: true,
      here: true,
      inbound: 'accept',
    },
    {
      runtime: runtimeId('claude'),
      sessionId: 'k1',
      title: 'Auth refactor',
      agent: 'Beta',
      nickname: 'Beta',
      model: 'beta-pro',
      busy: false,
      /* One of the two is a member the desk does not have open, because that
         is the ordinary state of a room on the first launch of the day and a
         fixture where everybody is warm cannot show what the rail does with
         it. */
      here: false,
      inbound: 'accept',
    },
  ]

  teamPost = async (_root: string, text: string, to?: { runtime: unknown; sessionId: unknown }) => {
    this.#team((team) => ({
      ...team,
      channel: [
        ...team.channel,
        {
          id: `p${Date.now()}`,
          at: Date.now(),
          kind: 'message',
          from: { kind: 'user' },
          ...(to ? { to: { ...to, title: 'API migration' } } : {}),
          text,
          state: 'delivered',
          reason: null,
          envelope: null,
        } as unknown as TeamState['channel'][number],
      ],
    }))
  }

  teamAdd = async (_root: string, intent: { title: string }) => {
    this.#team((team) => ({
      ...team,
      intents: [
        ...team.intents,
        {
          id: team.intents.length + 1,
          title: intent.title,
          detail: null,
          state: 'open',
          files: [],
          dependsOn: [],
          claim: null,
          blockedReason: null,
          handoff: null,
          note: null,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        } as unknown as TeamState['intents'][number],
      ],
    }))
  }

  /**
   * The user's verbs, against the fixture — all five of them.
   *
   * `block` was missing here while it worked everywhere else, so on
   * /preview.html the Stop dialog closed and the card stayed exactly where it
   * was. That is worse than a preview that cannot do something at all: the one
   * surface whose whole job is to let a person try the interaction quietly
   * disagreed with the app about what the interaction does.
   *
   * It stops the same way the host stops it: the claim goes with it, the reason
   * is written on the card, and `blockedBy: 'hand'` so a finished dependency
   * would not put it back.
   */
  teamIntent = async (_root: string, id: number, action: string, reason?: string) => {
    this.#team((team) => ({
      ...team,
      intents: team.intents.map((intent) => {
        if (intent.id !== id) return intent
        if (action === 'block') {
          return {
            ...intent,
            state: 'blocked',
            claim: null,
            blockedReason: reason?.trim() || null,
            blockedBy: 'hand',
          } as typeof intent
        }
        return {
          ...intent,
          state: action === 'done' ? 'done' : action === 'abandon' ? 'abandoned' : 'open',
          claim: action === 'release' ? null : intent.claim,
          /* Reopening and releasing both clear the stop, the way the host's do
             — a card put back in play must not keep the sentence that stopped
             it. */
          ...(action === 'reopen' || action === 'release'
            ? { blockedReason: null, blockedBy: null }
            : {}),
        } as typeof intent
      }),
    }))
  }

  teamMessaging = async (room: string, on: boolean) => {
    const team = this.#snapshot.teams.get(room)
    if (!team) return
    this.patch({ teams: new Map(this.#snapshot.teams).set(room, { ...team, messaging: on }) })
  }

  teamDeliver = async (_root: string, id: string) => {
    this.#team((team) => ({
      ...team,
      channel: team.channel.map((entry) =>
        entry.kind === 'message' && entry.id === id
          ? ({ ...entry, state: 'delivered', reason: null } as typeof entry)
          : entry,
      ),
    }))
  }

  setSkillEnabled = async (
    skill: { name: string },
    enabled: boolean,
    on?: string,
  ): Promise<void> => {
    console.info('[preview] setSkillEnabled', skill.name, enabled, on)
  }

  // --- the pages that load something before they can draw --------------------
  // Each of these reads its answer with `.length`, so the proxy's undefined
  // answer is a throw, not an empty page.
  loadPolicyRules = async () => []
  savePolicyRules = async () => {}
  listBrowsers = async () => [
    { name: 'Google Chrome', path: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' },
  ]
  /**
   * Settings › Browser › Sites: a fresh desk's local default and no rules;
   * with `frame-browser-sites=rules` a site always allowed, one blocked and
   * one allowed downloads; with `frame-browser-sites=reset` the notice that an
   * unreadable list was set aside.
   */
  readonly #browserSites = createBrowserSitesFixture(((mode) => (mode === 'rules' || mode === 'reset' ? mode : 'fresh'))(
    typeof location !== 'undefined' ? new URLSearchParams(location.search).get('frame-browser-sites') : null,
  ))
  #signIns: SavedSignIn[] = []
  listSignIns = async () => ({ items: this.#signIns, protection: 'Device', available: true })
  addSignIn = async (input: NewSignIn) => {
    const site = signInSite(input.site, true)!
    if (this.#signIns.some(item => item.site === site.key && item.username === input.username)) throw new Error('That username is already saved for this site.')
    this.#signIns = [...this.#signIns, { id: String(Date.now()), site: site.key, label: site.label, username: input.username, createdAt: Date.now(), hasCode: !!input.seed }]
    return this.listSignIns()
  }
  replaceSignIn = async () => this.listSignIns()
  removeSignIn = async (id: string) => {
    this.#signIns = this.#signIns.filter(item => item.id !== id)
    return this.listSignIns()
  }
  loadBrowserSites = () => this.#browserSites.load()
  changeBrowserSites = (change: BrowserSitesChange) => this.#browserSites.change(change)
  loadWorktrees = async () => {}
  /** `BranchSwitcher`'s own list — a few ordinary branches, one of them checked out, so the switcher has something to filter and pick from. */
  listBranches = async (): Promise<readonly { name: string; current: boolean; committedAt: number; aheadOfBase?: number | null }[]> => [
    { name: 'main', current: true, committedAt: now, aheadOfBase: 0 },
    { name: 'feat/checkout-retry', current: false, committedAt: now - 3_600_000, aheadOfBase: 3 },
    { name: 'fix/worktree-listing', current: false, committedAt: now - 86_400_000, aheadOfBase: 1 },
  ]
  agentCatalog = async () => []
  agentsIn = async (): Promise<readonly AgentEntry[]> => this.#snapshot.agents ?? PREVIEW_AGENTS
  /* `AgentFields`, `AgentNotes` and the two field-edit dialogs all wait on
     this read before they draw anything — without it `AgentPage` falls back
     to its no-document branch and none of them ever mount. The source is
     synthesised from the same fixture `AgentEntry` the roster already
     carries (`agentSource`, above), so a field's diff matches what the
     page's own rows already say. */
  readAuthoring = async (target: AuthoringTarget): Promise<AuthoringDocument> => {
    if (target.kind === 'triggers') {
      // No project here has committed one yet — `TriggerCreate`'s "already exists" merge path has nothing to read against, which is the ordinary first-time case.
      return { target, source: '', digest: 'digest-triggers-none', exists: false, displayPath: `${target.root}/.harnessdesk/triggers.yaml`, writable: true, issues: [] }
    }
    if (target.kind === 'flow') {
      const source = PREVIEW_FLOW_SOURCE[target.id] ?? PREVIEW_FLOW_SOURCE['fix']!
      return { target, source, digest: `digest-flow-${target.id}`, exists: true, displayPath: `${target.root}/.harnessdesk/flows/${target.id}.md`, writable: target.origin !== 'builtin', issues: [] }
    }
    const entry = PREVIEW_AGENTS.find((one) => one.id === target.id)
    if (!entry?.definition || entry.digest === null) throw new Error('The preview desk has no such file.')
    return {
      target,
      source: agentSource(entry),
      digest: entry.digest,
      exists: true,
      displayPath: entry.path,
      writable: entry.origin !== 'builtin',
      issues: [],
    }
  }
  previewAgentEdit = async (
    target: Extract<AuthoringTarget, { readonly kind: 'agent' }>,
    _expected: string,
    edit: AgentFieldEdit,
  ): Promise<AuthoringSavePreview> => {
    const entry = PREVIEW_AGENTS.find((one) => one.id === target.id)
    if (!entry?.definition) throw new Error('The preview desk has no such file.')
    const before = agentSource(entry)
    return { token: 'preview-authoring-token', edits: [{ path: entry.path, before, after: applyAgentFieldEdit(before, edit) }], issues: [], resuming: false } // hd-secrets-ok: a fixture save token, never a credential
  }
  /**
   * `ShapeSave`'s own dry run: `preview !== null && preview.token !== null`
   * is its whole "can I save" test, so this must answer a real object —
   * never the floor's bare `undefined`, which reads as "not null" and then
   * throws on `.token` the moment the dialog paints.
   */
  previewAuthoringSave = async (input: { readonly target: AuthoringTarget; readonly source: string }): Promise<AuthoringSavePreview> => {
    const { target } = input
    const path = target.kind === 'agent'
      ? (PREVIEW_AGENTS.find((one) => one.id === target.id)?.path ?? `agents/${target.id}/AGENT.md`)
      : target.kind === 'flow'
        ? `${target.root}/.harnessdesk/flows/${target.id}.md`
        : `${target.root}/.harnessdesk/triggers.yaml`
    return { token: 'preview-save-token', edits: [{ path, before: null, after: input.source }], issues: [], resuming: false }
  }
  applyAuthoringSave = async (): Promise<FlowUpdateResult> => ({ state: 'applied', written: [], message: 'The preview desk writes nothing.' })
  plansIn = async (): Promise<readonly SeatPlan[]> => [...PREVIEW_PLANS.values()]
  modelsFor = async (): Promise<readonly ModelInfo[]> => [
    {
      id: 'opus',
      displayName: 'Opus',
      isDefault: true,
      reasoningLevels: [{ id: 'high', label: 'High' }],
      supportsImages: false,
      thinking: 'optional',
    },
  ]
  // Nobody has said what a new conversation starts on, which the real store answers with an empty record: New Team
  // reads it, and the nothing an unwritten method answers here stopped the form halfway with an error of its own.
  startsFor = async (): Promise<Awaited<ReturnType<AppStore['startsFor']>>> => ({})
  loadSeating = async (): Promise<void> => {}
  setSeating = async (id: string, seats: readonly FlowSeat[] | null): Promise<void> => {
    const seating = this.#snapshot.seating
    if (!seating) return
    const entries = seating.entries.filter((entry) => entry.id !== id)
    this.patch({ seating: { ...seating, entries: seats ? [...entries, { id, seats }] : entries } })
  }
  // What a new session starts with, for the one agent that declares it —
  // the same shape Codex reports — so Permissions has something to show.
  newSessionDefaultsFor = async (id: string) =>
    id === 'codex'
      ? ([
          {
            id: 'approval',
            type: 'select',
            label: 'Approval',
            description: 'When the agent asks before acting.',
            currentValue: 'on-request',
            choices: [
              { value: 'untrusted', label: 'Untrusted commands' },
              { value: 'on-request', label: 'When it asks' },
              { value: 'never', label: 'Never', risk: 'high' },
            ],
          },
          {
            id: 'sandbox',
            type: 'select',
            label: 'Sandbox',
            currentValue: 'workspace-write',
            choices: [
              { value: 'read-only', label: 'Read only' },
              { value: 'workspace-write', label: 'Workspace' },
              { value: 'danger-full-access', label: 'Full access', risk: 'high' },
            ],
          },
          {
            id: 'approvalsReviewer',
            type: 'select',
            label: 'Reviewed by',
            description: 'Who answers when the agent asks for approval.',
            currentValue: 'user',
            choices: [
              { value: 'user', label: 'You', description: 'Every approval request comes to you, in this window.' },
              { value: 'auto_review', label: 'Automatic review', description: 'A review step gathers context and decides by risk before asking you.' },
              { value: 'guardian_subagent', label: 'Guardian sub-agent', description: 'A second agent reads each approval request and answers it in your place.' },
            ],
          },
          {
            id: 'network',
            type: 'boolean',
            label: 'Network access',
            description: 'Lets commands in the sandbox reach the network.',
            currentValue: false,
          },
        ] as const)
      : []
  optionsFor = async () => []
  runtimeResources = async () => this.getSnapshot().runtimes.map((info, index) => {
    const running = [...this.getSnapshot().sessions.values()].some(session => session.runtime === info.id)
    return { runtime: info.id, observedAt: Date.now(), processes: running ? index + 2 : 0, residentBytes: running ? (index + 1) * 64 * 1024 * 1024 : 0, canRecycle: false, reason: running ? 'Close its conversations and let its work finish before recycling.' : 'This runtime is not running.' }
  })
  recycleRuntime = async () => ({ recycled: false })
  healthFor = async () => ({ state: 'ready' as const })
  limitsFor = async () => null
  // The Dashboard's own verbs. `ledger` is the only one that has to answer
  // with something: the rest are refreshes of a fixture that never goes
  // stale, so a resolved promise is the honest stub.
  ledger = async (query: { days: number; groupBy: string }): Promise<unknown> =>
    previewLedger(query.days, query.groupBy)

  loadUsage = async (): Promise<void> => {}
  refreshUsage = async (): Promise<void> => {}
  scanUsage = async (): Promise<void> => {}

  /**
   * A small stand-in for `~/.harnessdesk/plans.json`: real enough for the
   * screen's demo to set, clear and re-render a fee/budget in this preview,
   * never a claim about how the host stores it (`plan-store.ts` does that).
   */
  #planKey = (runtime: string, account: string): string => `${runtime}:${account}`
  #plans = new Map<string, { fee?: PlanFeeEntry; budget?: PlanBudgetEntry }>([
    // Max 20x has no vendor page that gives it its own number (see
    // `plan-prices.ts`), so this is the "set, with nothing to suggest" case —
    // someone typed $200 themselves. The "budget on a key account" case is
    // demonstrated on the catalogue's plan-card board with props instead of a
    // second account wedged into this shared fixture (BLOCKING 3's fix: a
    // runtime only ever carries one account's report, so a second account
    // here would show nothing real).
    [this.#planKey('claude', 'dev@example.com'), { fee: { amount: 200, currency: 'USD', period: 'month', source: 'user', setAt: Date.now() } }],
  ])
  readonly #planSuggestions: PlanSuggestion[] = [
    { runtime: runtimeId('claude'), planMatch: 'Pro', amount: 20, currency: 'USD', period: 'month', sourceUrl: 'https://claude.com/pricing', checkedAt: '2026-09-26' },
    { runtime: runtimeId('codex'), planMatch: 'plus', amount: 20, currency: 'USD', period: 'month', sourceUrl: 'https://chatgpt.com/pricing', checkedAt: '2026-09-26' },
    { runtime: runtimeId('cursor'), planMatch: 'Pro', amount: 20, currency: 'USD', period: 'month', sourceUrl: 'https://cursor.com/docs/account/pricing', checkedAt: '2026-09-26' },
  ]

  #applyPlans(): void {
    const usage = this.#snapshot.usage.map((report) => {
      if (report.account === null) return report
      const stored = this.#plans.get(this.#planKey(report.runtime, report.account))
      if (!stored) return report
      const billing = report.billing
      return {
        ...report,
        billing: { kinds: billing?.kinds ?? [], ...billing, ...(stored.fee ? { fee: stored.fee } : {}), ...(stored.budget ? { budget: stored.budget } : {}) },
      }
    })
    this.patch({ usage })
  }

  readPlan = async ({ runtime, account, plan }: { runtime: string; account: string; plan?: string | null }): Promise<PlanRead> => ({
    entry: this.#plans.get(this.#planKey(runtime, account)) ?? null,
    suggestion: matchPlanSuggestion(this.#planSuggestions, runtimeId(runtime), plan ?? null),
    refusal: null,
  })

  setPlan = async (input: { runtime: string; account: string; fee?: { amount: number; currency: string; period: 'month' | 'year' } | null; budget?: { amount: number; currency: string } | null }): Promise<{ fee?: PlanFeeEntry; budget?: PlanBudgetEntry }> => {
    const key = this.#planKey(input.runtime, input.account)
    const next = { ...(this.#plans.get(key) ?? {}) }
    if (input.fee === null) delete next.fee
    else if (input.fee) next.fee = { ...input.fee, source: 'user', setAt: Date.now() }
    if (input.budget === null) delete next.budget
    else if (input.budget) next.budget = { ...input.budget, period: 'month', setAt: Date.now() }
    if (next.fee || next.budget) this.#plans.set(key, next)
    else this.#plans.delete(key)
    this.#applyPlans()
    return next
  }
  setUsageTracked = (): void => {}
  loadHooks = async () => []
  acpRegistry = async () => ({ agents: [], fetchedAt: null })

  /**
   * The findings ledger. Only the preview Goal (`PREVIEW_GOAL`) has one; any
   * other room reads as empty — never the fallback proxy's silent `undefined`,
   * which would leave `GoalFindings` reading "Reading findings…" forever.
   */
  loadFindings = async (goal: string, filter: FindingFilter = 'all'): Promise<void> => {
    const state = goal === PREVIEW_GOAL.goal.id ? findingsListState(filter) : { ...EMPTY_FINDINGS_STATE, filter }
    this.patch({ findings: new Map(this.#snapshot.findings).set(goal, state) })
  }

  readFinding = async (_goal: string, finding: string): Promise<FindingDetailPage> => findingDetail(finding)

  /**
   * The audit tab's own rows (`Activity.tsx`, mounted as `ActivityView`).
   * `loadAudit` is a *store* verb, not a transport method the floor's
   * `audit/query` answer already covers — the fallback proxy resolves an
   * unimplemented verb to `undefined`, and `Activity` only guards against
   * `null` (`useState`'s own start), so an unimplemented `loadAudit` reached
   * `rows.length` on `undefined` and threw, caught only by this page's own
   * error boundary. A real implementation, even a small one, is the fix —
   * the same shape the real `Store.loadAudit` returns, never the floor.
   */
  refreshTasks = async (key: SessionKey | null = this.#snapshot.activeSessionKey): Promise<'loaded' | 'unsupported'> => {
    if (!key) return 'unsupported'
    const address = splitSessionKey(key)
    const tasks = await this.transport.request('tasks/list', { runtime: address.runtime, sessionId: address.id }) as readonly BackgroundTask[]
    const next = new Map(this.#snapshot.tasks)
    if (tasks.length === 0) next.delete(key)
    else next.set(key, orderTasks(tasks))
    this.patch({ tasks: next })
    return 'loaded'
  }
  readWorkDiff = async (_root: string, _from: string, _to: string): Promise<{ diff: string }> => ({ diff: DOCUMENT_DIFF })
  loadAudit = async (): Promise<readonly AuditRow[]> => AUDIT_ROWS

  /**
   * `GoalReceiptCost` and `InsightCost` both wait on this before they draw a
   * row: with the floor's bare `undefined` (which `InsightCost` reads as "no
   * report yet" and returns `null` for) neither ever paints anything, which
   * is why they were never found by a fiber walk that starts from the DOM.
   * One breakdown, one row, is enough to draw the real thing.
   */
  readGoalInsight = async (goal: string): Promise<import('@harnessdesk/protocol').InsightReport> => insightReportFor(goal)
  readGoalInsights = goalInsightsFrom(async goal => insightReportFor(goal))
  readAgentInsight = async (): Promise<import('@harnessdesk/protocol').InsightReport> => insightReportFor('preview-agent')

  carryFindings = async (_input: CarryFindingsInput): Promise<readonly FindingView[]> => []

  /** One paused posting, so `FindingPublications` has a row to draw rather than its own "nothing to post" empty return. */
  readFindingPublications = async (goal: string, run: string): Promise<FindingPublicationsView> => ({
    goal,
    run,
    items: [{ key: 'post-1', round: 2, finding: 'finding-security-1', pr: 42, state: 'prepared', reason: 'A security finding is paused before it posts.' }],
    backfill: null,
    backfillRefusal: 'The preview desk posts nothing.',
  })

  publishFinding = async (input: { goal: string; run: string }): Promise<FindingPublicationsView> =>
    ({ goal: input.goal, run: input.run, items: [], backfill: null, backfillRefusal: 'The preview desk posts nothing.' })

  setFindingPublication = async (goal: string, revision: number, enabled: boolean): Promise<GoalView> => {
    const current = this.#snapshot.goals.get(goal)
    const next: GoalView = current
      ? { ...current, goal: { ...current.goal, findingPublication: enabled, revision: revision + 1 } }
      : PREVIEW_GOAL
    this.patch({ goals: new Map(this.#snapshot.goals).set(goal, next) })
    return next
  }

  // --- the wire, method-aware ----------------------------------------------
  #previewTicket = 0
  #projectCommands = { run: new URLSearchParams(location.search).has('frame-run-command') ? 'pnpm dev' : null as string | null, setup: new URLSearchParams(location.search).get('frame-setup-command') === '1' ? 'pnpm install --frozen-lockfile' : null as string | null }

  transport = {
    request: async (method: string, params?: unknown): Promise<unknown> => {
      if (method === 'app/features/read') return this.#snapshot.features
      if (method === 'app/signIns/list') return this.listSignIns()
      if (method === 'app/signIns/add') return this.addSignIn(params as NewSignIn)
      if (method === 'app/signIns/replace') return this.replaceSignIn()
      if (method === 'app/signIns/remove') return this.removeSignIn((params as { id: string }).id)
      if (method === 'app/browserSites/get') return this.#browserSites.load()
      if (method === 'app/browserSites/set') return this.#browserSites.change(params as BrowserSitesChange)
      if (method === 'app/features/set') {
        const { feature, enabled } = params as { feature: 'lead' | 'mobile'; enabled: boolean }
        await this.setFeature(feature, enabled)
        return this.#snapshot.features
      }
      if (method === 'app/features/repair') { await this.repairFeatures(); return this.#snapshot.features }
      if (method === 'finding/list') {
        const { goal, filter } = params as { goal: string; filter?: FindingFilter }
        const { rows: all, totals, problem } = this.#snapshot.findings.get(goal) ?? (goal === PREVIEW_GOAL.goal.id ? findingsListState('all') : EMPTY_FINDINGS_STATE)
        const rows = filter === 'open' ? all.filter(one => isOpen(one) && !one.inactiveReason) : all
        return { goal, stamp: 'preview', rows, next: null, totals: totals && { ...totals, open: all.filter(isOpen).length }, problem }
      }
      const phone = this.answerPhone(method, params)
      if (phone !== undefined) return phone
      if (method.startsWith('account/')) {
        if (method === 'account/signIn') await this.signInToHarnessDesk()
        if (method === 'account/cancel' || method === 'account/signOut') await this.cancelHarnessDeskSignIn()
        if (method === 'account/updateProfile') await this.updateHarnessDeskProfile((params as { nickname: string | null }).nickname)
        if (method === 'account/renameDesk') await this.renameHarnessDesk((params as { name: string }).name)
        if (method === 'account/setReachable') await this.setHarnessDeskReachable((params as { reachable: boolean }).reachable)
        if (method === 'account/unlinkPhone') await this.unlinkHarnessDeskPhone((params as { deviceId: string }).deviceId)
        return this.#snapshot.harnessDeskAccount
      }
      if (method === 'session/index') {
        const query = params as { runtimes?: string[]; archived?: string }
        if (query.archived !== 'only') return { data: [], nextCursor: null }
        return { data: (query.runtimes ?? []).map((runtime, index) => ({
          id: `archived-${runtime}`, runtime, title: 'Review the workspace settings', preview: null,
          cwd: PREVIEW_ROOT, status: { type: 'notLoaded' }, createdAt: now - 86_400_000,
          updatedAt: now - 3_600_000, archived: true,
          ...(index === 0 ? { worktree: { path: '/synthetic/worktrees/storefront/review-settings', branch: 'harnessdesk/review-settings', state: 'kept' } } : {}),
        })), nextCursor: null }
      }
      if (method === 'storage/usage') return { database: { bytes: 0 }, snapshots: { count: 0, bytes: 0, files: [] }, cachedPreviews: { count: 0, bytes: 0 },
        worktrees: { count: 1, kept: 1, bytes: 3_854_732, unmeasured: 0, computing: false, sizes: [{ path: '/synthetic/worktrees/storefront/review-settings', bytes: 3_854_732 }] } }
      if (method === 'storage/kept') return []
      if (method === 'session/keptWorktreesInUse') return []
      const folderGone = new URLSearchParams(location.search).has('gone')
      const goneHolds = new URLSearchParams(location.search).get('gone') === 'holds' ? ['commit 3929aa7e28 in lib', 'staged notes.md'] : []
      if (method === 'session/keptWorktreeReview') return folderGone ? { modified: false, own: goneHolds, ownCount: goneHolds.length, holdsRepository: false, detached: false, usedBy: [], gone: true, stamp: goneHolds.length ? null : 'gone' } : {
        modified: true, own: ['src/settings.ts', 'notes.txt', '.env'], ownCount: 3, holdsRepository: true, detached: false, usedBy: [], stamp: null,
      }
      // `?lost-commits`: commits only the worktree's own history has.
      const lostCommits = new URLSearchParams(location.search).has('lost-commits') ? { commits: ['3929aa7e28 Keep the older settings beside the new ones'] } : {}
      if (method === 'session/worktreePreview') return folderGone ? { changes: { modified: 0, untracked: 0, unpushedCommits: 0, files: [], ignored: [], ignoredCount: 0 }, stamp: 'gone', holdsRepository: false, gone: true } : { changes: {
        ...(new URLSearchParams(location.search).has('partly') ? { partlyInGit: { files: ['analysis/run.ipynb'], id: 'preview' } } : {}), ...lostCommits,
        modified: 1, untracked: 1, unpushedCommits: 2, files: ['src/settings.ts', 'notes.txt'],
        ignored: ['.env', 'build/'], ignoredCount: 2,
      }, stamp: 'synthetic-confirmation', holdsRepository: true }
      if (method === 'session/discardWorktree') return { discarded: true }
      if (method === 'worktree/changes') return {
        modified: 1, untracked: 1, unpushedCommits: 2, files: ['src/settings.ts', 'notes.txt'],
        ignored: ['.env', 'build/'], ignoredCount: 2, stateId: 'synthetic-confirmation',
      }
      if (method === 'session/list') {
        const runtime = (params as { runtime: string }).runtime
        return { data: [{ id: `archived-${runtime}`, runtime, title: 'Review the workspace settings', preview: null, cwd: PREVIEW_ROOT, status: { type: 'notLoaded' }, createdAt: now - 86_400_000, updatedAt: now - 3_600_000, archived: true }], nextCursor: null }
      }
      if (method === 'library/read') return LIBRARY
      // Test connection, scripted: the reading sheet's server answers; any other is waiting on sign-in.
      if (method === 'library/mcp/test') {
        const name = (params as { name?: string } | undefined)?.name
        return name === 'workspace-tools'
          ? { ok: true, tools: 12, serverName: 'workspace-tools', serverVersion: '1.4.0', ms: 840 }
          : { ok: false, reason: 'needsSignIn', detail: 'It asks for sign-in. A test never signs in; sign in through the agent first.', ms: 120 }
      }
      if (method === 'library/definition') {
        const name = (params as { name?: string } | undefined)?.name ?? ''
        const text = DEFINITIONS[name]
        return text === undefined
          ? null
          : {
              name,
              kind: 'skill',
              path: `/home/u/.claude/skills/${name}`,
              text,
              truncated: false,
              files: [
                { path: 'SKILL.md', bytes: text.length },
                { path: 'references/checklist.md', bytes: 2410 },
                { path: 'scripts/run.py', bytes: 5120 },
              ],
              moreFiles: 0,
            }
      }
      if (method === 'library/usage')
        return {
          generatedAt: now,
          sessionsScanned: 42,
          skills: {
            'code-review': {
              activations: 18,
              sessions: 9,
              lastAt: now - 86_400_000,
              byRuntime: { claude: { activations: 18 } },
            },
          },
        }
      /* The repository the git pane shows — `git-fixture.ts`. Reads only;
         a write verb from the pane falls through to `null` like any other
         method this page does not implement. */
      /* A terminal redraws from its scrollback before anything else; see
         `terminal-fixture.ts`. Writes and resizes answer `null`, as the host
         does — there is no shell here to receive them. */
      // Like the host: while no setup is saved, the command the project's lockfile implies.
      if (method === 'workspace/commands/read') return { ...this.#projectCommands, ...(this.#projectCommands.setup ? {} : { suggestedSetup: 'pnpm install' }), ...(this.#projectCommands.run ? {} : { suggestedRun: 'pnpm dev' }) }
      if (method === 'workspace/commands/set') { this.#projectCommands = { ...this.#projectCommands, ...Object.fromEntries(Object.entries(params as { run?: string | null; setup?: string | null }).filter(([key, value]) => key !== 'root' && value !== undefined)) }; return this.#projectCommands }
      /* A project folder's repositories. A save is echoed, as the commands are, and the folder dialog opens nothing: no
         native dialog here, so it answers that it was cancelled. */
      if (method === 'workspace/repositories/read') {
        const read = params as { root: string; discover?: boolean }
        return previewRepositories(read.root, null, read.discover !== false)
      }
      if (method === 'workspace/repositories/set') {
        const save = params as { root: string; paths: readonly string[] }
        return previewRepositories(save.root, save.paths, true)
      }
      if (method === 'workspace/repositories/pick') return null
      if (method === 'terminal/stop') {
        for (const listener of this.#terminalListeners.get('frame-pty') ?? []) listener({ method: 'terminal/exited', params: { terminalId: 'frame-pty', exitCode: 0 } })
        return null
      }
      if (method === 'terminal/attach') {
        const query = new URLSearchParams(location.search)
        if (query.get('frame-terminal-ended') === '1' && (params as { terminalId: string }).terminalId === 'frame-pty') {
          throw new Error('This terminal ended when HarnessDesk restarted, or was closed.')
        }
        const command = query.get('frame-setup-command') === '1' ? this.#projectCommands.setup : query.has('frame-run-command') ? this.#projectCommands.run : null
        return command ? { ...terminalAttach(), scrollback: btoa(`$ ${command}\r\n${query.get('frame-setup-command') === '1' ? 'Installing project dependencies...' : 'Local: http://localhost:5733/'}\r\n`) } : terminalAttach()
      }
      if (method === 'tasks/list') {
        const address = params as { runtime: string; sessionId: string }
        return this.#snapshot.tasks.get(sessionKey(address.runtime, address.sessionId)) ?? []
      }
      if (method === 'preview/ticket') return { ticket: `frame-preview-synthetic-${++this.#previewTicket}` }
      if (method === 'workspace/readFile') {
        const path = (params as { path?: string } | undefined)?.path ?? ''
        if (path.endsWith('README.md')) return { kind: 'text', content: '# Storefront\n\nRecorded checkout work.', truncated: false, hash: 'fixture-readme' }
        if (path.endsWith('preview.html')) return { kind: 'text', content: '<!doctype html><html><body><h1>Storefront preview</h1><p>Synthetic checkout recovery · 長い記録</p></body></html>', truncated: false, hash: 'fixture-preview' }
        if (path.endsWith('orders.csv')) return { kind: 'text', content: 'order,customer,note,total\r\n1001,Jane Doe,"Gift wrap, please",42.50\r\n1002,Sam Roe,"Two lines\nsecond line",18.00\r\n1003,Alex Poe,"Says ""hello""",7.25\r\n1004,<b>Tag</b> Test,,0.00\r\n', truncated: false, hash: 'fixture-orders' }
        if (path.endsWith('release-notes.md')) return { kind: 'text', content: '# Release notes\n\nA short **Markdown** file for the Source / Preview switch.\n\n- Faster checkout\n- Fewer retries\n', truncated: false, hash: 'fixture-notes' }
        if (path.endsWith('lib/brands.ts'))
          return { kind: 'text', content: editorSource, truncated: false, hash: `len-${editorSource.length}` }
        return { kind: 'missing' }
      }
      if (method === 'workspace/stat') return { kind: 'file', isSymlink: false, modifiedAt: now }
      /** `FolderPicker`'s own listing — one folder deep, plain names, so the dialog has something to click into. */
      if (method === 'workspace/browse') {
        const path = (params as { path?: string } | undefined)?.path ?? PREVIEW_ROOT
        return {
          path,
          parent: path === '/' ? null : path.split('/').slice(0, -1).join('/') || '/',
          entries: [
            { name: 'apps', path: `${path}/apps` },
            { name: 'packages', path: `${path}/packages` },
            { name: 'docs', path: `${path}/docs` },
          ],
        }
      }
      if (method === 'git/log') return gitLog()
      if (method === 'git/refs') return gitRefs()
      if (method === 'git/status') return previewRepositoryStatus((params as { root?: string } | undefined)?.root ?? '') ?? gitStatus()
      // A forge remote, so the branch menu's Create pull request… is live; a
      // remote that is not one answers `{ url: null }` and greys the row.
      if (method === 'git/pullRequestUrl') return { url: `https://github.com/acme/app/compare/${(params as { branch: string }).branch}?expand=1` }
      if (method === 'git/worktrees') return gitWorktreesFrom((params as { root?: string } | undefined)?.root)
      if (method === 'git/worktreeInventory') return { changes: [], ignored: [], changeCount: 0, ignoredCount: 0, stateId: 'preview',
        ...(new URLSearchParams(location.search).has('partly') ? { partlyInGit: { files: ['analysis/run.ipynb'], id: 'preview' } } : {}) }
      if (method === 'worktree/sessionBranches') return sessionBranchesFixture((params as { root: string }).root)
      if (method === 'git/worktreeRemove') return gitWorktreeRemove((params as { path: string }).path)
      if (method === 'git/commit') return gitCommit((params as { sha?: string } | undefined)?.sha ?? '')
      if (method === 'audit/query') {
        return [{
          kind: 'library/write', at: now - 3_600_000, op: 'skill/update', name: 'code-review',
          path: '/home/u/.codex/skills/code-review/SKILL.md', status: 'done', runtime: runtimeId('codex'),
          backupPath: '/home/u/.harnessdesk/backups/code-review/SKILL.md',
        }, {
          kind: 'library/write', at: now - 7_200_000, op: 'skill/update', name: 'project-checks',
          path: '/home/u/.codex/skills/project-checks/SKILL.md', status: 'done', runtime: runtimeId('codex'),
          backupPath: '/home/u/.harnessdesk/backups/project-checks/SKILL.md',
        }]
      }
      if (method === 'library/source/fetch') return { ...GITHUB_SOURCE, ref: (params as { ref?: string }).ref ?? GITHUB_SOURCE.ref }
      if (method === 'library/source/file') return githubFile((params as { path: string }).path)
      if (method === 'library/plan') return githubPlan((params as { intents: import('@harnessdesk/protocol').LibraryIntent[] }).intents)
      if (method === 'library/apply') return (params as { ops: import('@harnessdesk/protocol').LibraryPlannedOp[] }).ops.map(op => ({ id: op.id, outcome: 'done' }))
      return null
    },
  }
}

/**
 * The store the page mounts screens on: the fixture, with a floor under it.
 *
 * A screen reaches for far more verbs than a fixture wants to implement —
 * `forkSession`, `revealWorkspace`, `openTerminal`, `deleteSession` — and the
 * `as unknown as AppStore` cast means the compiler cannot say which are
 * missing. Listing them by hand is the same bet each time, and it is lost the
 * day someone adds a verb: `toggleCollapsed` was missing from the
 * first version of this file, so clicking a project row threw.
 *
 * So anything not implemented above is answered by a no-op that resolves, and
 * says on the console which verb it swallowed. The page cannot be crashed by
 * an unimplemented action, and the fixture still tells you what it is not
 * doing. Functions are bound to the instance because the private fields the
 * real methods read are not reachable through a proxy `this`.
 */
/**
 * A store of the page's own, seeded over the fixture.
 *
 * Every surface shares `store` below, which is what `/preview.html` and the
 * browser specs read. A surface that needs a different *state* — the Panels
 * tab needs docks with something in them, and the app opens with every dock
 * empty — takes one of these instead, so its state cannot leak into a screen
 * or a spec that did not ask for it.
 */
export const previewStore = (seed: Partial<AppSnapshot> = {}): AppStore & Pick<PreviewStore, 'patch' | 'screenState'> => new Proxy(new PreviewStore(seed), {
  get(target, property, receiver) {
    if (Reflect.has(target, property)) {
      const value = Reflect.get(target, property, target)
      return typeof value === 'function' ? value.bind(target) : value
    }
    if (typeof property === 'symbol') return Reflect.get(target, property, receiver)
    /* A subscription must answer synchronously with its unsubscribe.
       `onTerminal` and the store's `subscribe…` verbs return `() => void`; the
       async floor below handed back a Promise instead, so the terminal pane
       called `offLive()` on it during cleanup and threw — which is how the
       tools surface mounted a browser and an editor and a crash where the
       terminal should be. Keyed on the store's own naming, so the next
       subscription added to the store is answered correctly without anyone
       having to remember this file. */
    if (/^(on[A-Z]|subscribe[A-Z])/.test(property)) {
      return (...args: unknown[]) => {
        console.warn(`[preview] store.${property} is not implemented here`, ...args)
        return () => {}
      }
    }
    return async (...args: unknown[]) => {
      console.warn(`[preview] store.${String(property)} is not implemented here`, ...args)
    }
  },
}) as unknown as AppStore & Pick<PreviewStore, 'patch' | 'screenState'>

export const store = previewStore()

/**
 * `LIBRARY.runtimes`, as columns — each named from the shared store's own
 * `RuntimeInfo.presentation`, never a literal brand string (rule 8: the UI
 * never names a runtime; every string about an agent comes from
 * `RuntimeInfo.presentation`, which `pnpm layering` enforces even inside this
 * fixture). The main store presents its runtimes as Alpha/Beta/Gamma for
 * exactly this reason, so a column reads the same way.
 */
export const libraryColumnsFor = (ids: readonly RuntimeId[]): readonly { readonly id: RuntimeId; readonly label: string }[] =>
  ids.map((id) => {
    const info = store.getSnapshot().runtimes.find((one) => one.id === id)
    return { id, label: info?.presentation.name ?? id }
  })

/**
 * Mount a production screen: the store under it, the app's window mode around
 * it, and one screen's crash kept to one screen.
 *
 * The app gives a screen a store through context and tells it, through
 * `SignInMode`, whether it is standing in a window of its own. A screen
 * mounted without those does not render a *simpler* version of itself — it
 * throws, or it renders the branch the app never shows. So every surface goes
 * through here, and what the catalogue draws is what the app draws.
 */
export const Mount = ({ children, with: own }: { children: ReactNode; with?: AppStore }) => (
  <StoreProvider store={own ?? store}>
    <SignInMode.Provider value="embedded">
      <Boundary>{children}</Boundary>
    </SignInMode.Provider>
  </StoreProvider>
)

export { Boundary }

// Explicit opt-in synthetic Lead specimens; ordinary previews remain disabled.
export { LeadFrames, LeadContractSpecimen, LeadAvatarSpecimen } from './frames-lead'
export { LEAD_SCENES } from './lead-fixture'
