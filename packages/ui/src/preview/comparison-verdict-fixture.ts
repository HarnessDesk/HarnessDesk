import { sessionKey, type GoalView, type SeatRecord } from '@harnessdesk/protocol'
import { PREVIEW_GOAL } from './goal-fixture'
import { PREVIEW_ROOM, previewStore } from './harness'
import { shapeFixture } from './run-shapes-fixture'
import { SIDE_BY_SIDE_KEYS, SIDE_BY_SIDE_MEMBERS, sideBySideStore } from './side-by-side-fixture'
import type { AppSnapshot, AppStore } from '../state/store'
import { encodeComparisonMerge } from '../lib/comparison-merge'
import { gitRefs } from './git-fixture'
import { isOpen, PREVIEW_FINDINGS } from './findings-fixture'

export type ComparisonScene = 'before' | 'picked' | 'person' | 'person-choice' | 'person-accept' | 'accept' | 'accept-mixed' | 'person-merged' | 'review-again' | 'no-pass' | 'approval' | 'long-reason' | 'merged' | 'chosen' | 'stopped' | 'combined'
/** Recorded synthetic Run facts drive the real Team pane, chips, Run door and shared attempt dialog. */
export const comparisonVerdictStore = (scene: ComparisonScene = 'picked'): AppStore => {
  const base = sideBySideStore({ noGoal: true, waiting: scene === 'approval', browsers: scene === 'combined' })
  const snapshot = base.getSnapshot()
  const input = shapeFixture('comparison')
  const sample = new URLSearchParams(globalThis.location?.search)
  const longAttempt = sample.has('long-attempt') ? 'Compare the retry checks on a failing request. '.repeat(24).trim() : null
  const noChange = scene === 'accept' || scene === 'accept-mixed' || scene === 'person-accept'
  const unchanged = (card: number) => noChange && (card === 1 || (scene === 'accept' && card === 2))
  const picked = ['accept', 'accept-mixed', 'picked', 'approval', 'long-reason', 'merged', 'chosen', 'stopped', 'combined', 'person-merged'].includes(scene)
  // `chosen`: attempts that answered in words and changed no file, so the pick merged nothing (sam-54).
  const settledMerge = scene === 'merged' || scene === 'chosen'
  const person = scene === 'person-accept' || scene === 'person' || scene === 'person-choice' || scene === 'person-merged' || scene === 'review-again'
  const seatIds = ['seat-1', 'seat-2', 'seat-5']
  const members = SIDE_BY_SIDE_MEMBERS.slice(0, 3).map((member, i): SeatRecord => ({
    id: seatIds[i]! as SeatRecord['id'], session: { runtime: member.runtime, sessionId: member.id }, role: i === 2 ? 'judge' : 'competitor', openedAt: 0, closed: null, agent: null, seatLabel: member.nickname,
    briefDigest: null, seat: { runtime: member.runtime, model: member.model }, ran: { on: [{ model: member.model ?? null, effort: null }], workedMs: 60_000 }, passedOver: [], standing: { kind: 'unknown' }, ceiling: null,
    checkout: { cwd: scene === 'combined' ? snapshot.sessions.get(SIDE_BY_SIDE_KEYS[i]!)!.cwd : '/workspace/demo-client', project: '/workspace/demo-client', branch: `attempt-${i + 1}`, head: null }, board: PREVIEW_ROOM,
  }))
  // `&open-findings`: a Run that keeps findings, asked for its answer while two are still open.
  const left = sample.has('open-findings') ? PREVIEW_FINDINGS.filter(isOpen).filter(one => !one.inactiveReason).slice(0, 2) : null
  const run = { ...input.execution, goal: PREVIEW_ROOM,
    ...(left ? { findings: { version: 1 as const, budget: { rounds: 3, withoutProgress: 2 }, closedRounds: [1, 2], idleRounds: 0, progress: [], series: [], stopped: null, extraRound: null, overrides: [], lastDecision: null } } : {}),
    rounds: input.execution.rounds.filter(round => picked || round.n <= (scene === 'no-pass' ? 2 : 3)).map(round => ({ ...round, ...(round.n === 3 && !picked ? { state: 'running' as const, ...(person ? { seats: [] } : {}) } : {}) })),
  }
  if (run.document.format === 'agents') run.document = { ...run.document, flow: { ...run.document.flow,
    layout: { race: 'competitor' },
    roles: run.document.flow.roles.map(role => {
      if (role.id === 'competitor' && role.kind === 'agent') return { ...role, count: 2 }
      if (role.id === 'merge' && role.kind === 'person') return { ...role, outcomes: noChange ? ['merged', 'accepted'] : ['merged'], ...(noChange ? { unchanged: 'accepted' } : {}) }
      return role
    }),
  } }
  if (scene === 'stopped') { run.state = 'stopped'; run.endedAt = Date.now(); run.end = { kind: 'stopped', by: 'person' } }
  if (settledMerge) { run.state = 'settled'; run.endedAt = Date.now(); run.end = { kind: 'complete' }; run.rounds = run.rounds.map(round => ({ ...round, state: 'closed' })) }
  if (person && run.document.format === 'agents') run.document = { ...run.document, flow: { ...run.document.flow,
    roles: run.document.flow.roles.map(role => role.id === 'judge' ? { id: 'judge', kind: 'person', ...(noChange ? { unchanged: 'accepted' } : {}), outcomes: noChange ? ['merged', 'accepted'] : scene === 'person-merged' || scene === 'person-choice' ? ['merged'] : scene === 'review-again' ? ['merged', 'dropped'] : ['picked'], review: true } : role),
    rules: scene === 'person-merged' ? [] : [{ id: 'after-judge', on: 'judge', when: { every: ['picked'], evidence: [{ review: 'picked' }] }, then: { role: 'merge', title: 'Merge the picked change' } }],
  } }
  if (scene === 'person-merged') {
    run.state = 'settled'; run.endedAt = Date.now(); run.end = { kind: 'complete' }
    run.rounds = run.rounds.filter(round => round.n <= 3).map(round => ({ ...round, state: 'closed', ...(round.n === 3 ? { seats: [] } : {}) }))
  }
  const dispatches = new Map(run.rounds.flatMap(round => round.cards.map((id, index) => [id, `${run.id}:${round.n}:${index}`] as const)))
  const cards = input.cards.filter(card => dispatches.has(card.id)).map(card => ({ ...card,
    dispatch: dispatches.get(card.id)!,
    ...(noChange && card.id <= 2 ? { handoff: card.id === 1 ? 'Retry once for transient gateway errors and keep the original request.' : 'Recommend a fixed retry delay and record why the first request failed.', note: null } : {}),
    ...(longAttempt && card.id <= 2 ? { handoff: longAttempt, note: null } : {}),
    title: card.id <= 2 ? longAttempt ?? 'Make the client retry a 502 before giving up' : card.id === 5 ? scene === 'person-accept' ? 'Choose an attempt' : scene === 'person-choice' ? 'Choose and merge an attempt' : 'Pick the better attempt' : card.id === 6 ? noChange ? 'Accept the picked answer' : 'Merge the picked change' : card.title,
    ...(noChange && card.id === 6 ? { detail: 'The picked attempt (#1) made no changes.' } : {}),
    ...(card.id === 5 ? { state: picked ? 'done' as const : 'open' as const, outcome: picked ? 'picked' : null, note: picked ? noChange ? 'Attempt A explains why the original request should be preserved.' : 'Attempt A keeps retries inside the client and passes the checks.' : null } : {}),
    ...(card.id === 5 && scene === 'person-merged' ? { outcome: 'merged', note: null } : {}),
    ...(card.id === 5 && scene === 'long-reason' ? { note: `Attempt A keeps ${'the retries and ordering inside the client, '.repeat(24)}preserves the original request and passes the checks.` } : {}),
    ...(card.id === 6 && settledMerge ? { state: 'done' as const, outcome: 'merged', handoff:encodeComparisonMerge({version:1, run:run.id, card:1, revision:'a'.repeat(40), commit:(scene === 'chosen' ? 'a' : 'c').repeat(40), branch:'main', at:run.endedAt!}) } : {}),
    ...(scene === 'no-pass' && card.role === 'verify' ? { outcome: 'fail' } : {}),
  }))
  const evidence = { ...input.evidence!, room: PREVIEW_ROOM, cards: input.evidence!.cards.filter(card => picked || card.card !== 5).map(card => ({ ...card, facts: card.facts.filter(view => scene !== 'chosen' || view.record.fact.kind !== 'diff').map(view => {
    if (unchanged(card.card) && view.record.fact.kind === 'diff') {
      const at = 'a'.repeat(40)
      return { ...view, record: { ...view.record, fact: { ...view.record.fact, files: 0, added: 0, removed: 0, from: at, to: at } } }
    }
    if (scene === 'person-merged' && card.card === 5 && view.record.fact.kind === 'review') return { ...view, record: { ...view.record, fact: { ...view.record.fact, verdict: 'merged' } } }
    if (scene === 'no-pass' && view.record.fact.kind === 'check') return { ...view, record: { ...view.record, fact: { ...view.record.fact, exit: 1 } } }
    return view
  }) })) }
  const team = { ...snapshot.teams.get(PREVIEW_ROOM)!, channel: [], nicknames: Object.fromEntries(SIDE_BY_SIDE_KEYS.map((key, i) => [key, SIDE_BY_SIDE_MEMBERS[i]!.nickname])), name: 'Compare the retry changes', members: SIDE_BY_SIDE_KEYS.slice(0, person ? 2 : 3), intents: cards }
  const goal: GoalView = { ...PREVIEW_GOAL, activity: settledMerge || scene === 'person-merged' ? 'ready-to-wrap' : scene === 'stopped' ? 'working' : PREVIEW_GOAL.activity,
    goal: { ...PREVIEW_GOAL.goal, root:'/workspace/demo-client', id: PREVIEW_ROOM, sentence: team.name, origin: { kind: 'flow', run: run.id } }, reservation: { run: run.id }, board: team, members: person ? members.slice(0, 2) : members }
  const sessions = new Map([...snapshot.sessions].map(([key, session]) => [key, { ...session, status: { type: 'idle' as const } }]))
  const own = previewStore({ ...snapshot, sessions, teams: new Map([[PREVIEW_ROOM, team]]), goals: new Map([[PREVIEW_ROOM, goal]]),
    flowExecutions: new Map([[run.id, run]]), flowRuns: new Map(), boardEvidence: new Map([[PREVIEW_ROOM, evidence]]),
  })
  const originalTeamIntent = own.teamIntent.bind(own)
  // Captured before the transport is replaced: calling `own.transport.request` from inside the replacement would call
  // the replacement itself, forever, for every method it does not answer.
  const request = own.transport.request.bind(own.transport)
  return Object.assign(own, {
    teamIntent: async (room: string, id: number, action: Parameters<AppStore['teamIntent']>[2], reason?: string, outcome?: string, handoff?: string) => {
      if (action !== 'done') return originalTeamIntent(room, id, action, reason, outcome, handoff)
      const snapshot = own.getSnapshot()
      const team = snapshot.teams.get(room)!
      const next = {...team, intents:team.intents.map(card => card.id === id ? {...card, state:'done' as const, outcome:outcome ?? null, handoff:handoff ?? null} : card)}
      const patch = own as unknown as {patch: (snapshot: Partial<AppSnapshot>) => void}
      patch.patch({teams:new Map(snapshot.teams).set(room, next), goals:new Map(snapshot.goals).set(room, {...snapshot.goals.get(room)!, board:next})})
    },
    teamPeers: async () => (await base.teamPeers(PREVIEW_ROOM)).slice(0, person ? 2 : 3),
    flowReviewCandidates: async () => {
      if (sample.has('hold-attempts')) await new Promise<void>(resolve => window.addEventListener('show-fixture-attempts', () => resolve(), { once: true }))
      return input.evidence!.cards.filter(card => card.card <= 2).map(card => {
        const diff = card.facts.find(view => view.record.fact.kind === 'diff')!.record
        const checks = evidence.cards.find(one => one.card === card.card + 2)?.facts ?? []
        return { id: `candidate-${card.card}`, card: card.card, ...(unchanged(card.card) ? { unchanged: true as const } : {}), at: unchanged(card.card) ? 'a'.repeat(40) : diff.fact.kind === 'diff' ? diff.fact.to : '', branch: `attempt-${card.card}`, evidence: checks.map(view => view.record.id), holder: SIDE_BY_SIDE_MEMBERS[card.card - 1]!.nickname,
          ...(noChange ? { outcomes: [unchanged(card.card) ? 'accepted' : 'merged'] } : {}),
          ...(noChange && !person && card.card === 1 ? { recommended: true as const } : {}),
          ...(scene === 'review-again' && card.card === 2 ? { unreviewed: { approved: 'c'.repeat(40) } } : {}) }
      })
    },
    decideFlowReview: async (_run: string, card: number, candidate: string, verdict: string) => {
      if (noChange) {
        const attempt = Number(candidate.replace('candidate-', ''))
        const change = evidence.cards.find(one => one.card === attempt)?.facts.find(one => one.record.fact.kind === 'diff')
        const review = input.evidence!.cards.find(one => one.card === 5)?.facts.find(one => one.record.fact.kind === 'review')
        if (change?.record.fact.kind === 'diff' && review?.record.fact.kind === 'review') {
          const at = change.record.fact.to
          const handoff = verdict === 'merged' ? encodeComparisonMerge({ version: 1, run: run.id, card: attempt, revision: at, commit: 'c'.repeat(40), branch: 'main', at: Date.now() }) : undefined
          await own.teamIntent(PREVIEW_ROOM, card, 'done', undefined, verdict, handoff)
          const fact = { ...review, record: { ...review.record, id: `person-review-${card}`, card: { board: PREVIEW_ROOM, id: card },
            checkout: change.record.checkout, fact: { ...review.record.fact, at, verdict } } }
          const patch = own as unknown as {patch: (snapshot: Partial<AppSnapshot>) => void}
          patch.patch({ boardEvidence: new Map([[PREVIEW_ROOM, { ...evidence, cards: [...evidence.cards.filter(one => one.card !== card), { card, facts: [fact], running: [] }] }]]) })
        }
      }
      return run
    },
    reviewFlowAgain: async () => run,
    transport: { ...own.transport, request: async (method: string, params?: unknown) => {
      if (left && method === 'finding/list') return { goal: PREVIEW_ROOM, stamp: 'left', rows: left, next: null, totals: { all: left.length + 1, open: left.length, blocking: 1 }, problem: null }
      if (method === 'git/refs') return {...gitRefs(), headSha:'c'.repeat(40), branch:'main'}
      if (method === 'git/merge') return {summary:'The recorded attempt is merged.', conflicts:[], merged:{branch:'main', commit:'c'.repeat(40)}}
      if (method === 'team/state') return own.getSnapshot().teams.get(PREVIEW_ROOM)
      if (method === 'git/diffRange' && scene === 'accept') return { diff: '' }
      if (method === 'git/diffRange') return {diff:'diff --git a/src/client.ts b/src/client.ts\n--- a/src/client.ts\n+++ b/src/client.ts\n@@ -1 +1 @@\n-retry(1)\n+retry(2)\n'}
      return request(method as never, params as never)
    } } as AppStore['transport'],
  })
}
