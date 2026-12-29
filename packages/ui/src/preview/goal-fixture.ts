import { runtimeId, sessionKey, type GoalActivity, type GoalOrigin, type GoalReceipt, type GoalView, type SessionId, type TeamState } from '@harnessdesk/protocol'

import { PREVIEW_ROOT } from './sidebar-fixture'

const at = 1_799_000_000_000

const board = (id: string, name: string): TeamState => ({
  id,
  name,
  root: PREVIEW_ROOT,
  updatedAt: at,
  members: [
    sessionKey(runtimeId('codex'), 'c1' as SessionId),
    sessionKey(runtimeId('claude'), 'k1' as SessionId),
  ],
  messaging: true,
  intents: [],
  channel: [],
  nicknames: {},
  roles: {},
  plans: [],
  problem: null,
})

export const PREVIEW_WRAPPED: GoalReceipt = {
  version: 1,
  id: 'receipt-preview',
  goal: 'goal-wrapped',
  sentence: 'Publish the verified desktop release',
  wrappedAt: at,
  summary: 'The release was built, checked and handed off.',
  cards: [],
  seats: [],
  evidence: [],
  answers: [],
  lanes: [],
  revisions: [],
  citations: [],
  gaps: ['One optional platform check was not available.'],
}

/** The Team a wrap's receipt names, whose lanes `PREVIEW_KEPT` are. */
export const PREVIEW_KEPT_MEMBERS: NonNullable<GoalReceipt['members']> = [
  { seat: 'seat-writer', agent: 'Writer', seatLabel: 'Opus', role: 'writer' },
  { seat: 'seat-reviewer', agent: 'Reviewer', seatLabel: 'Sol', role: 'reviewer' },
  { seat: 'seat-tester', agent: 'Tester', seatLabel: 'Sol', role: 'tester' },
]
/** What a wrap could not let go of, one line for each kind and reason. */
export const PREVIEW_KEPT: NonNullable<GoalReceipt['kept']> = [
  { what: 'worktree', names: ['/work/.harnessdesk/worktrees/HarnessDesk-4f1c2a90be/lane-7d41c0'], seats: ['seat-writer'], why: 'files that are nowhere else', todo: 'Commit or move the files, then remove the worktree in History › Worktrees.' },
  { what: 'branch', names: ['harnessdesk/lane-91be3f', 'harnessdesk/lane-c20a5d'], seats: ['seat-reviewer', 'seat-tester'], why: 'commits that were not merged', todo: 'Merge the work, or delete it in History › Worktrees.' },
]

const view = (
  id: string,
  sentence: string,
  activity: GoalActivity | null,
  state: 'open' | 'wrapping' | 'wrapped' = 'open',
  options: Partial<Pick<GoalView, 'waitingOn' | 'problem' | 'receipt' | 'reservation'>> & { readonly origin?: GoalOrigin } = {},
): GoalView => ({
  ...(options.reservation ? { reservation: options.reservation } : {}),
  goal: {
    id,
    root: PREVIEW_ROOT,
    cwd: PREVIEW_ROOT,
    sentence,
    state,
    revision: state === 'open' ? 2 : 3,
    checkout: 'shared',
    dependsOn: options.waitingOn?.map((one) => one.id) ?? [],
    origin: options.origin ?? { kind: 'person' },
    createdAt: at - 60_000,
    updatedAt: at,
    receipt: state === 'wrapped' ? (options.receipt ?? PREVIEW_WRAPPED).id : null,
  },
  activity,
  waitingOn: options.waitingOn ?? [],
  members: [],
  board: board(id, sentence),
  receipt: options.receipt ?? null,
  problem: options.problem ?? null,
})

export const PREVIEW_GOALS: readonly GoalView[] = [
  view('goal-working', 'Finish the checkout boundary', 'working'),
  view('goal-needs-you', 'Approve the migration evidence', 'needs-you'),
  view('goal-waiting', 'Publish the desktop release', 'working', 'open', {
    waitingOn: [{ id: 'goal-working', sentence: 'Finish the checkout boundary' }],
  }),
  view('goal-refused', 'Recover the retained lane', 'needs-you', 'open', {
    problem: 'No lane port block is free. Release a retained lane or change Workspaces › Lanes.',
  }),
  view('goal-wrapped', PREVIEW_WRAPPED.sentence, null, 'wrapped', { receipt: PREVIEW_WRAPPED }),
  view('goal-restored', 'Imported release history', null, 'open', {
    problem: 'This Goal came from a backup. Start a new Goal to continue its work.',
  }),
  view('goal-trigger', 'Fix the retry bug', 'working', 'open', {
    origin: { kind: 'trigger', trigger: 'review-pr', event: 'e1' },
  }),
  // A schedule's Goal: the host writes the slot as a UTC instant, and the
  // name reads it as this machine's short local time.
  view('goal-scheduled', `Scheduled run at ${new Date(at - 60_000).toISOString()}, from trigger nightly-check`, 'needs-you', 'open', {
    origin: { kind: 'trigger', trigger: 'nightly-check', event: 'tick' },
  }),
  // A person's own front-door start, whose reservation names the v2 run the
  // "flow scene" Dial's `flowExecutions` entries are keyed under — the same
  // linkage `TeamRoomPane`'s own `run` computation reads, so its header can
  // show what that run resolved: a pinned revision, or why it stopped.
  view('goal-flow', 'Retry the checkout call on a 502', 'working', 'open', {
    reservation: { run: 'preview-flow-run' },
  }),
]

export const PREVIEW_GOAL = PREVIEW_GOALS[1]!
/** The one Goal a front-door start reserved, for the "flow scene" preview. */
export const PREVIEW_FLOW_GOAL = PREVIEW_GOALS.find((one) => one.goal.id === 'goal-flow')!
/** The one Goal a trigger opened, for the intake preview scenes. */
export const PREVIEW_TRIGGER_GOAL = PREVIEW_GOALS.find((one) => one.goal.id === 'goal-trigger')!
/** The one Goal a schedule opened, named by its local run time. */
export const PREVIEW_SCHEDULED_GOAL = PREVIEW_GOALS.find((one) => one.goal.id === 'goal-scheduled')!
