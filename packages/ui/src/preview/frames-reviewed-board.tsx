import { useMemo } from 'react'
import { runtimeId, type CardAsk, type CardCommit, type Freshness, type GoalView, type Intent, type SeatRecord } from '@harnessdesk/protocol'
import { StoreProvider } from '../state/context'
import { useTheme } from '../state/theme'
import { TeamFramePreview } from './TeamFramePreview'
import { cardEvidence, FRESH } from './evidence-fixture'
import { PREVIEW_GOAL } from './goal-fixture'
import { previewStore } from './harness'
import '../panels/builtins'

/*
 * A Team without a Flow whose finished cards are each in one state of their
 * review, on its Board (`?reviewed-board`) and its Work page (`&page`). With
 * `&approved`, only approved work, for the page's quieter line. The cards are
 * placed by the real rule; the page's counts are written here as the host
 * would send them.
 */

const ROOM = 'reviewed-team'
const BRANCH = 'retry-budget'
const at = Date.now() - 600_000
// Padded with a letter no card number ends in: padding with zeros makes c1 and c10 one commit.
const sha = (name: string): string => name.padEnd(40, 'f')

const member = (name: string) => ({ runtime: runtimeId('codex'), sessionId: `reviewed-${name}` })
const writer = member('writer'), reader = member('reader'), second = member('second')
const seat = (name: string, agent: string, openedAt: number): SeatRecord => ({
  id: `seat-${name}`, session: member(name), role: null, openedAt, closed: null, agent: { name: agent }, seatLabel: 'Alpha',
} as unknown as SeatRecord)

const card = (id: number, title: string, over: Partial<Intent> = {}): Intent => ({
  id, title, state: 'done', files: [], dependsOn: [], createdAt: at, updatedAt: at + id, ...over,
})

const made = (id: number, over: Partial<CardCommit> = {}): CardCommit =>
  ({ commit: sha(`c${id}`), base: sha(`b${id}`), branch: BRANCH, by: writer, at: at + id, ...over })

/** A card's finished work, with the commit its review reads. */
const work = (id: number, title: string, over: Partial<CardCommit> = {}): Intent => card(id, title, { committed: made(id, over) })

const ask = (kind: CardAsk['kind'], of: Intent, over: Partial<CardAsk> = {}): CardAsk => ({
  kind, card: of.id, commit: of.committed!.commit, branch: BRANCH, round: 1, writers: [writer], for: [kind === 'fix' ? writer : reader], ...over,
})

const answered = (id: number, of: Intent, outcome: 'approve' | 'request-changes', by = reader): Intent =>
  card(id, `Review “${of.title}”`, { outcome, ask: ask('review', of, { for: [by], doneBy: by }) })

const scene = (approvedOnly: boolean) => {
  const limit = work(1, 'Add a retry limit')
  const log = work(2, 'Log the refused request')
  if (approvedOnly) {
    return {
      intents: [limit, log, answered(21, limit, 'approve'), answered(22, limit, 'approve', second), answered(23, log, 'approve')],
      reviewed: { approved: 2, by: ['Code reviewer', 'Security reviewer'], since: 0 },
      uncheckedDone: 0, activity: 'ready-to-wrap' as const, stale: new Map<number, Freshness>(),
    }
  }
  const validate = work(3, 'Validate the amount')
  const round = work(4, 'Round the total to the currency')
  const cache = work(5, 'Cache the rate table')
  const receipt = work(6, 'Write the receipt before answering', { left: [{ in: 'lane' }] })
  const webhook = work(7, 'Retry the webhook')
  const webhookFix = card(8, 'Fix “Retry the webhook” after its review', {
    committed: made(8, { base: sha('unasked') }), ask: ask('fix', webhook), dependsOn: [27],
  })
  const metrics = work(9, 'Count the retries', { left: [{ in: 'lane', unread: true }] })
  const timeout = work(10, 'Shorten the request timeout')
  const rename = work(11, 'Rename the currency field')
  const handed = work(15, 'Back off between attempts', { or: [second], apart: true })
  return {
    intents: [
      limit, log, validate, round, cache, receipt, webhook, webhookFix, metrics, timeout, rename, handed,
      card(12, 'Fix “Validate the amount” after its review', { state: 'open', ask: ask('fix', validate), dependsOn: [23] }),
      card(13, 'Fix “Rename the currency field” after its review', { state: 'abandoned', ask: ask('fix', rename), dependsOn: [31] }),
      card(14, 'Write the release note'),
      answered(21, limit, 'approve'), answered(24, limit, 'approve', second),
      card(22, 'Review “Log the refused request”', { state: 'open', ask: ask('review', log) }),
      answered(23, validate, 'request-changes'),
      answered(25, round, 'request-changes'),
      answered(26, cache, 'approve'), answered(28, receipt, 'approve'),
      answered(27, webhook, 'request-changes'), answered(29, webhookFix, 'approve'),
      answered(30, metrics, 'approve'), answered(32, timeout, 'approve'),
      answered(31, rename, 'request-changes'), answered(33, handed, 'approve'),
    ],
    reviewed: { approved: 1, by: ['Code reviewer', 'Security reviewer'], since: 6, sentBack: 1 },
    uncheckedDone: 1, activity: null,
    stale: new Map<number, Freshness>([
      [5, { state: 'behind', commits: 1 }], [7, { state: 'behind', commits: 1 }], [10, { state: 'unknown', why: 'the branch is gone' }],
    ]),
  }
}

export const ReviewedBoardFrames = () => {
  useTheme()
  const query = new URLSearchParams(location.search)
  const page = query.has('page')
  const approvedOnly = query.has('approved')
  const store = useMemo(() => {
    const { intents, reviewed, uncheckedDone, activity, stale } = scene(approvedOnly)
    const seats = [seat('writer', 'Implementer', at), seat('reader', 'Code reviewer', at + 1), seat('second', 'Security reviewer', at + 2)]
    const board = {
      ...PREVIEW_GOAL.board, id: ROOM, name: 'Add a retry budget', root: '/work/storefront', intents, channel: [], nicknames: {},
      members: seats.map((one) => `${one.session.runtime}\u0000${one.session.sessionId}`),
    } as unknown as GoalView['board']
    const goal: GoalView = {
      ...PREVIEW_GOAL, board, members: seats, activity, reviewed, uncheckedDone,
      goal: { ...PREVIEW_GOAL.goal, id: ROOM, sentence: board.name, root: board.root, cwd: board.root, origin: { kind: 'person' } },
    }
    const theme = query.get('theme')
    return previewStore({
      theme: theme === 'light' || theme === 'dark' ? theme : 'system',
      teams: new Map([[ROOM, board]]), goals: new Map([[ROOM, goal]]),
      boardEvidence: new Map([[ROOM, { room: ROOM, stamp: 1, checks: [], refused: [], unreadable: null,
        cards: intents.flatMap((one) => one.committed
          ? [{ ...cardEvidence(one.id, []), commit: { sha: one.committed.commit, freshness: stale.get(one.id) ?? FRESH } }]
          : []) }]]),
      flowExecutions: new Map(), findingRuns: new Map(), sessions: new Map(), history: [], inbox: [], approvals: [],
      workspace: { path: board.root, name: 'Storefront', lastOpenedAt: at },
      workspaces: [{ path: board.root, name: 'Storefront', lastOpenedAt: at }],
    })
  }, [])
  return <div data-frame-id="reviewed-board" className="h-screen bg-background text-foreground"><StoreProvider store={store}>
    <TeamFramePreview room={ROOM} view={{ kind: 'room', room: ROOM, framePage: page ? 'overview' : 'board' }} railOpen={false} />
  </StoreProvider></div>
}
