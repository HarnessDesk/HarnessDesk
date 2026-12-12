import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flowStepOf, type GitMergeOutcome, type ReviewCandidate } from '@harnessdesk/protocol'
import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppStore } from '../state/store'
import { shapeFixture, SHAPE_REV } from '../preview/run-shapes-fixture'
import { PersonStepDialog } from './PersonStepDialog'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement, root: Root
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove() })
const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(one => one.textContent === name)!

const rig = async (outcome: GitMergeOutcome = { summary: 'Merged', conflicts: [], merged: { branch: 'main', commit: SHAPE_REV[1]! } }, answer = 'merged', bound = false, checkedOut = 'main') => {
  const input = shapeFixture('comparison')
  if (input.execution.document.format !== 'agents') throw new Error('wrong fixture')
  const execution = { ...input.execution, document: { ...input.execution.document, flow: { ...input.execution.document.flow,
    roles: input.execution.document.flow.roles.map(one => one.id === 'merge' ? { id: 'merge', kind: 'person' as const, outcomes: [answer], review: true } : one),
  } } }
  const intent = input.cards.find(one => one.id === 6)!
  const candidates: ReviewCandidate[] = [1, 2].map((card, index) => ({ id: `candidate-${card}`, card, at: SHAPE_REV[index]!, branch: `lane-${card}`, holder: 'Builder', evidence: [], ...(bound ? { reviewTarget: { repository: 'acme/widgets', number: 7, head: SHAPE_REV[index]!, baseRef: 'main', baseTip: 'b'.repeat(40) } } : {}) }))
  // Candidate order may differ from the order the comparison opened its cards.
  const snapshot = { ...emptySnapshot(), teams: new Map([['room', { room: 'room', root: '/code/project', cwd: null, intents: input.cards }]]), flowExecutions: new Map([[execution.id, execution]]) }
  const request = vi.fn(async (method: string) => {
    if (method === 'git/refs') return { branch: checkedOut, headSha: 'f'.repeat(40), branches: [], remotes: [], tags: [], stashes: [] }
    if (method === 'git/merge') return outcome
    if (method === 'git/diffRange') return { diff: '' }
    throw new Error(method)
  })
  const decideFlowReview = vi.fn(async () => execution), onClose = vi.fn()
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, flowReviewCandidates: vi.fn(async () => [...candidates].reverse()),
    decideFlowReview, teamIntent: vi.fn(), transport: { request }, notice: vi.fn(), openDetailsTab: vi.fn() } as unknown as AppStore
  await act(async () => root.render(<StoreProvider store={store}><PersonStepDialog room="room" intent={intent} role={flowStepOf(intent, undefined, [execution])!} mode="review" onClose={onClose} /></StoreProvider>))
  const choose = async () => { await act(async () => [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find(one => one.textContent?.includes('Attempt B'))!.click()) }
  return { choose, decideFlowReview, onClose, request, store }
}

it('shows a person the bound PR head and destination tip before a decision', async () => {
  const r = await rig(undefined, 'picked', true)
  const body = document.body.textContent ?? ''
  expect(body).toContain('acme/widgets')
  expect(body).toContain('b'.repeat(40))
  expect(body).toContain(SHAPE_REV[1]!)
  expect(body).toContain('not an integrated merge tree')
  await r.choose()
  await act(async () => button('Compare reviewed commits').click())
  expect(r.request).toHaveBeenCalledWith('git/diffRange', { root: '/code/project', from: 'b'.repeat(40), to: SHAPE_REV[1]! })
})

it('names attempts in comparison order and shows their short commits', async () => {
  await rig()
  const rows = [...document.querySelectorAll('[role="radio"]')]
  expect(rows.map(one => one.textContent)).toEqual(expect.arrayContaining([
    expect.stringContaining('Attempt A'), expect.stringContaining('Attempt B'),
  ]))
  expect(rows.find(one => one.textContent?.includes('Attempt A'))?.textContent).toContain(SHAPE_REV[0]!.slice(0, 7))
  expect(rows.find(one => one.textContent?.includes('Attempt B'))?.textContent).toContain(SHAPE_REV[1]!.slice(0, 7))
})

it('offers the selected attempt as a merge and answers only after Git succeeds', async () => {
  const r = await rig()
  await r.choose()
  expect(button('Record answer')).toBeUndefined()
  await act(async () => button('Merge Attempt B into main…').click())
  expect(r.decideFlowReview).not.toHaveBeenCalled()
  await act(async () => button('Merge').click())
  expect(r.request.mock.calls.some(([method]) => method === 'git/merge')).toBe(false)
  expect(r.decideFlowReview).toHaveBeenCalledWith('run-comparison', 6, 'candidate-2', 'merged', 'main', true)
  expect(r.onClose).toHaveBeenCalledOnce()
})

/* A Team's own work can leave its attempt branch checked out in the project,
   which is where the merge goes: merging the attempt into itself was offered. */
it('refuses to merge an attempt into its own branch when that branch is checked out', async () => {
  const r = await rig(undefined, 'merged', false, 'lane-2')
  await r.choose()
  expect(button('Merge Attempt B into lane-2…').disabled).toBe(true)
  expect(button('I merged it').disabled).toBe(true)
  expect(document.body.textContent).toContain("The project has Attempt B's own branch, lane-2, checked out.")
  expect(r.decideFlowReview).not.toHaveBeenCalled()
})

it('leaves conflicts unanswered', async () => {
  const r = await rig()
  r.decideFlowReview.mockRejectedValueOnce(new Error('Merging hit 1 conflict; resolve attempt.txt.'))
  await r.choose()
  await act(async () => button('Merge Attempt B into main…').click())
  await act(async () => button('Merge').click())
  expect(document.body.textContent).toContain('resolve attempt.txt')
  expect(r.onClose).not.toHaveBeenCalled()
})

it('verifies a manual merge and keeps a refusal beside the choice', async () => {
  const r = await rig()
  r.decideFlowReview.mockRejectedValueOnce(new Error('Attempt B is not reachable from main.'))
  await r.choose()
  await act(async () => button('I merged it').click())
  expect(r.request.mock.calls.some(([method]) => method === 'git/merge')).toBe(false)
  expect(document.body.textContent).toContain('Attempt B is not reachable from main.')
  expect(r.onClose).not.toHaveBeenCalled()
})

it('keeps a person judge’s pick separate from the merge', async () => {
  const r = await rig(undefined, 'picked')
  await r.choose()
  await act(async () => button('Record answer').click())
  expect(r.decideFlowReview).toHaveBeenCalledWith('run-comparison', 6, 'candidate-2', 'picked')
  expect(r.request.mock.calls.some(([method]) => method === 'git/merge')).toBe(false)
})

it('uses a newly offered token after the chooser has been open past candidate expiry', async () => {
  const r = await rig()
  await r.choose()
  vi.mocked(r.store.flowReviewCandidates).mockResolvedValueOnce([
    { id: 'fresh-candidate-2', card: 2, at: SHAPE_REV[1]!, branch: 'lane-2', evidence: [] },
  ])
  await act(async () => button('Merge Attempt B into main…').click())
  await act(async () => button('Merge').click())
  expect(r.decideFlowReview).toHaveBeenCalledWith('run-comparison', 6, 'fresh-candidate-2', 'merged', 'main', true)
  expect(r.request.mock.calls.some(([method]) => method === 'git/merge')).toBe(false)
  expect(r.onClose).toHaveBeenCalledOnce()
})

it('refreshes the selected token for a manual merge too', async () => {
  const r = await rig()
  await r.choose()
  vi.mocked(r.store.flowReviewCandidates).mockResolvedValueOnce([
    { id: 'fresh-manual', card: 2, at: SHAPE_REV[1]!, branch: 'lane-2', evidence: [] },
  ])
  await act(async () => button('I merged it').click())
  expect(r.decideFlowReview).toHaveBeenCalledWith('run-comparison', 6, 'fresh-manual', 'merged', 'main')
})

it('refuses a refreshed attempt that has changed without issuing a merge', async () => {
  const r = await rig()
  await r.choose()
  vi.mocked(r.store.flowReviewCandidates).mockResolvedValueOnce([
    { id: 'changed', card: 2, at: SHAPE_REV[0]!, branch: 'lane-2', evidence: [] },
  ])
  await act(async () => button('Merge Attempt B into main…').click())
  await act(async () => button('Merge').click())
  expect(r.decideFlowReview).not.toHaveBeenCalled()
  expect(r.onClose).not.toHaveBeenCalled()
  expect(document.body.textContent).toContain('attempt changed')
})

it('refuses a refreshed PR target that changed while keeping the same head', async () => {
  const r = await rig(undefined, 'merged', true)
  await r.choose()
  vi.mocked(r.store.flowReviewCandidates).mockResolvedValueOnce([
    { id: 'changed-base', card: 2, at: SHAPE_REV[1]!, branch: 'lane-2', evidence: [], reviewTarget: { repository: 'acme/widgets', number: 7, head: SHAPE_REV[1]!, baseRef: 'main', baseTip: 'c'.repeat(40) } },
  ])
  await act(async () => button('Merge Attempt B into main…').click())
  await act(async () => button('Merge').click())
  expect(r.decideFlowReview).not.toHaveBeenCalled()
  expect(document.body.textContent).toContain('attempt changed')
})

/** Render the dialog again with these candidates, so the first load already carries them. */
const reopen = async (r: Awaited<ReturnType<typeof rig>>, candidates: ReviewCandidate[], reviewFlowAgain: (run: string, card: number) => Promise<unknown>) => {
  Object.assign(r.store, { reviewFlowAgain })
  vi.mocked(r.store.flowReviewCandidates).mockResolvedValue(candidates)
  act(() => root.unmount())
  root = createRoot(host)
  const intent = shapeFixture('comparison').cards.find(one => one.id === 6)!
  const execution = [...r.store.getSnapshot().flowExecutions.values()][0]!
  await act(async () => root.render(<StoreProvider store={r.store}><PersonStepDialog room="room" intent={intent} role={flowStepOf(intent, undefined, [execution])!} mode="review" onClose={r.onClose} /></StoreProvider>))
}

it('offers another review only for an attempt whose branch moved after its approval', async () => {
  const r = await rig()
  const approved = 'c'.repeat(40)
  const reviewFlowAgain = vi.fn(async () => undefined)
  await reopen(r, [
    { id: 'candidate-1', card: 1, at: SHAPE_REV[0]!, branch: 'lane-1', evidence: [] },
    { id: 'candidate-2', card: 2, at: SHAPE_REV[1]!, branch: 'lane-2', evidence: [], unreviewed: { approved } },
  ], reviewFlowAgain)
  await act(async () => [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find(one => one.textContent?.includes('Attempt A'))!.click())
  expect(button('Review again')).toBeUndefined()
  expect(document.body.textContent).not.toContain('has moved')
  await r.choose()
  const body = document.body.textContent ?? ''
  expect(body).toContain(`The review approved ${approved.slice(0, 7)}, but lane-2 has moved to ${SHAPE_REV[1]!.slice(0, 7)} since.`)
  expect(body).not.toContain(approved)
  await act(async () => button('Review again').click())
  expect(reviewFlowAgain).toHaveBeenCalledWith('run-comparison', 6)
  expect(r.decideFlowReview).not.toHaveBeenCalled()
  expect(r.onClose).toHaveBeenCalledOnce()
})

it('keeps a refused review again beside the choice', async () => {
  const r = await rig()
  await reopen(r, [
    { id: 'candidate-2', card: 2, at: SHAPE_REV[1]!, branch: 'lane-2', evidence: [], unreviewed: { approved: 'c'.repeat(40) } },
  ], async () => { throw new Error('The branch has not moved since the review that approved it, so there is nothing new to review.') })
  await r.choose()
  await act(async () => button('Review again').click())
  expect(document.body.textContent).toContain('has not moved')
  expect(r.onClose).not.toHaveBeenCalled()
})
