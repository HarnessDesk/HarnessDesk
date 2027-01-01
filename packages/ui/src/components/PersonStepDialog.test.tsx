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

const REFS = { branch: 'main', headSha: 'f'.repeat(40), branches: [], remotes: [], tags: [], stashes: [] }
const rig = async (outcome: GitMergeOutcome = { summary: 'Merged', conflicts: [], merged: { branch: 'main', commit: SHAPE_REV[1]! } }, answer: string | readonly string[] = 'merged', bound = false, refs: object = REFS, answered = false, seated = false, holdCandidates?: Promise<void>, title?: string, unnamed = false, opened?: readonly object[], left?: object | 'failed' | (() => Promise<object>), mode: 'review' | 'answer' = 'review', landed?: ReviewCandidate['landed']) => {
  const input = shapeFixture('comparison')
  if (input.execution.document.format !== 'agents') throw new Error('wrong fixture')
  const execution = { ...input.execution, ...(mode === 'answer' ? { goal: 'room' } : {}), ...(left ? { findings: { version: 1 as const, budget: { rounds: 3, withoutProgress: 2 }, closedRounds: [], idleRounds: 0 } as never } : {}), document: { ...input.execution.document, flow: { ...input.execution.document.flow,
    roles: input.execution.document.flow.roles.map(one => one.id === 'merge' ? { id: 'merge', kind: 'person' as const, outcomes: typeof answer === 'string' ? [answer] : [...answer], ...(mode === 'review' ? { review: true } : {}), ...(typeof answer !== 'string' && answer.includes('accepted') ? { unchanged: 'accepted' } : {}) } : one),
  } } }
  const sourceIntent = input.cards.find(one => one.id === 6)!
  const intent = title ? { ...sourceIntent, title } : sourceIntent
  // Attempts that answered in words: each left its answer on its card and committed nothing, so both are main's tip.
  const cards = answered ? input.cards.map(one => one.id === 1 || one.id === 2 ? { ...one, handoff: `Recommendation ${one.id}: pause on Escape.` } : one) : input.cards
  const candidates: ReviewCandidate[] = [1, 2].map((card, index) => ({ id: `candidate-${card}`, card, at: answered ? REFS.headSha : SHAPE_REV[index]!, branch: `lane-${card}`, holder: 'Builder', evidence: [], ...(landed ? { landed } : {}), ...(typeof answer !== 'string' && answer.includes('accepted') && card === 2 ? { unchanged: true as const } : {}), ...(bound ? { reviewTarget: { repository: 'acme/widgets', number: 7, head: SHAPE_REV[index]!, baseRef: 'main', baseTip: 'b'.repeat(40) } } : {}) }))
  // Candidate order may differ from the order the comparison opened its cards.
  let snapshot = { ...emptySnapshot(), teams: new Map([['room', { room: 'room', root: '/code/project', cwd: null, intents: cards }]]), flowExecutions: new Map([[execution.id, execution]]),
    ...(opened ? { goals: new Map([['room', { goal: { state: 'open' }, members: [], pastMembers: opened }]]) } : {}),
    // Each attempt's seat, released when it finished: the model is read from the seat the run recorded for its card.
    ...(seated ? {
      goals: new Map([['room', { goal: { state: 'open' }, members: [], pastMembers: [{ id: 'seat-1', seat: unnamed ? { runtime: 'alpha' } : { runtime: 'alpha', model: 'alpha-small' }, seatLabel: 'Alpha · Alpha Small · High', ran: { on: [{ model: 'Alpha Large', effort: null }], workedMs: 0 } }, { id: 'seat-2', seat: { runtime: 'alpha', model: 'alpha-large' }, seatLabel: 'Alpha', ran: { on: [{ model: 'Alpha Small', effort: null }], workedMs: 0 } }] }]]),
      models: [{ id: 'alpha-large', displayName: 'Alpha Large' }, { id: 'alpha-small', displayName: 'Alpha Small' }],
    } : {}) }
  const request = vi.fn(async (method: string, _params?: unknown) => {
    if (method === 'git/refs') return refs
    if (method === 'git/merge') return outcome
    if (method === 'git/diffRange') return { diff: '' }
    if (method === 'finding/list' && left && left !== 'failed') return typeof left === 'function' ? await left() : left
    throw new Error(method)
  })
  const decideFlowReview = vi.fn(async () => execution), onClose = vi.fn()
  const listeners = new Set<() => void>()
  const store = { subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }, getSnapshot: () => snapshot, flowReviewCandidates: vi.fn(async () => { await holdCandidates; return [...candidates].reverse() }),
    decideFlowReview, teamIntent: vi.fn(), transport: { request }, notice: vi.fn(), openDetailsTab: vi.fn(), readFinding: vi.fn(async () => ({ finding: LEFT, records: [], seat: null, next: null, problem: null })) } as unknown as AppStore
  await act(async () => root.render(<StoreProvider store={store}><PersonStepDialog room="room" intent={intent} role={flowStepOf(intent, undefined, [execution])!} mode={mode} onClose={onClose} /></StoreProvider>))
  const choose = async () => { await act(async () => [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find(one => one.textContent?.includes('Attempt B'))!.click()) }
  // The ledger moved: what `finding/changed` leaves in the window's own state.
  const moved = () => act(async () => { snapshot = { ...snapshot, findingRevisions: new Map([['room', (snapshot.findingRevisions.get('room') ?? 0) + 1]]) }; for (const one of listeners) one() })
  return { choose, decideFlowReview, onClose, request, store, moved }
}

it('holds the answer choices until it can name the verified destination', async () => {
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const refs = { ...REFS, branch: 'lane-2', branches: [{ name: 'main', sha: REFS.headSha }] }
  const r = await rig(undefined, ['merged', 'dropped'], false, refs, false, false, held)
  expect(document.body.textContent).toContain('Loading attempts…')
  expect(document.body.textContent).not.toContain('into lane-2')
  expect(document.querySelector('[aria-label="Answer"]')).toBeNull()
  await act(async () => release())
  await r.choose()
  expect(document.body.textContent).toContain('Merges Attempt B into main')
})

it.each(['Approve publishing the reviewed change', 'Merge the reviewed change into another branch'])('names the local decision without an unverified branch (%s)', async title => {
  await rig(undefined, 'merged', false, REFS, false, false, undefined, title)
  expect(document.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('Merge the reviewed change')
})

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

it('compares attempts that answered in words by their answers, and records the pick with nothing to merge', async () => {
  const r = await rig(undefined, 'merged', false, REFS, true)
  const rows = [...document.querySelectorAll('[role="radiogroup"][aria-label="Attempts"] [role="radio"]')]
  expect(rows.find(one => one.textContent?.includes('Attempt A'))?.textContent).toContain('Recommendation 1: pause on Escape.')
  expect(rows.find(one => one.textContent?.includes('Attempt B'))?.textContent).toContain('Recommendation 2: pause on Escape.')
  // The commit is on hover, not the line the person compares.
  expect(rows[0]?.textContent).not.toContain(REFS.headSha.slice(0, 7))
  expect(rows[0]?.querySelector('[data-attempt-answer]')?.getAttribute('title')).toContain(REFS.headSha)
  expect(document.body.textContent).toContain('Every attempt is the same commit, so none changed a file.')
  // Nothing will merge, so the question is which attempt, not the Flow's "merge" title (sam-54).
  expect(document.querySelector('[role="dialog"] h2')?.textContent).toBe('Choose an attempt')
  await r.choose()
  expect(button('Show diff')).toBeUndefined()
  expect(button('I merged it')).toBeUndefined()
  expect(document.body.textContent).toContain('Attempt B changed no files, so nothing merges: main already has it.')
  await act(async () => button('Choose Attempt B').click())
  expect(r.request.mock.calls.some(([method]) => method === 'git/merge')).toBe(false)
  expect(r.decideFlowReview).toHaveBeenCalledWith('run-comparison', 6, 'candidate-2', 'merged', 'main')
  expect(r.onClose).toHaveBeenCalledOnce()
})

it('names an attempt by the model it ran on when its seat asked for none', async () => {
  await rig(undefined, 'merged', false, REFS, true, true, undefined, undefined, true)
  const rows = [...document.querySelectorAll('[role="radiogroup"][aria-label="Attempts"] [role="radio"]')]
  expect(rows.map(one => one.textContent)).toEqual(expect.arrayContaining([expect.stringContaining('Attempt A · Alpha Large'), expect.stringContaining('Attempt B · Alpha Small')]))
})

it('names each attempt by the model it ran on, shows more of each answer and the chosen one whole', async () => {
  const r = await rig(undefined, 'merged', false, REFS, true, true)
  const rows = () => [...document.querySelectorAll<HTMLElement>('[role="radiogroup"][aria-label="Attempts"] [role="radio"]')]
  // The title is what stands before the answer in the row.
  const titleOf = (row: HTMLElement) => row.textContent!.split(row.querySelector('[data-attempt-answer]')!.textContent!)[0]
  const titled = (label: string) => rows().find(one => titleOf(one)?.startsWith(label))!
  expect(titleOf(titled('Attempt A'))).toBe('Attempt A · Alpha Large')
  expect(titleOf(titled('Attempt B'))).toBe('Attempt B · Alpha Small')
  // Both are held by the same agent, so its name is on hover rather than on every row.
  expect(titled('Attempt A').querySelector('[data-slot="chip"]')).toBeNull()
  expect(titled('Attempt A').querySelector('[data-attempt-answer]')?.className).toContain('line-clamp-6')
  await r.choose()
  const whole = titled('Attempt B').querySelector('[data-attempt-answer]')!
  expect(whole.hasAttribute('data-whole')).toBe(true)
  expect(whole.className).not.toContain('line-clamp')
  expect(titled('Attempt A').querySelector('[data-attempt-answer]')?.className).toContain('line-clamp-6')
})

it('lets Tab reach the answers before one is chosen, and only the chosen one after', async () => {
  const r = await rig(undefined, ['merged', 'dropped'], false, REFS, true)
  await r.choose()
  const answers = () => [...document.querySelectorAll<HTMLElement>('[role="radiogroup"][aria-label="Answer"] [role="radio"]')]
  expect(answers().length).toBeGreaterThan(1)
  expect(answers().every(one => one.getAttribute('aria-checked') === 'false')).toBe(true)
  expect(answers().map(one => one.tabIndex)).toEqual(answers().map((_, index) => index === 0 ? 0 : -1))
  await act(async () => { answers()[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })) })
  expect(answers()[1]?.getAttribute('aria-checked')).toBe('true')
  expect(answers().map(one => one.tabIndex)).toEqual(answers().map((_, index) => index === 1 ? 0 : -1))
})

it('focuses the first attempt as the list arrives, one Tab stop, and the arrows choose', async () => {
  await rig(undefined, 'merged', false, REFS, true)
  const rows = [...document.querySelectorAll<HTMLElement>('[role="radiogroup"][aria-label="Attempts"] [role="radio"]')]
  expect(rows.map(one => one.tabIndex)).toEqual([0, -1])
  expect(document.activeElement).toBe(rows[0])
  await act(async () => { rows[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })) })
  const after = [...document.querySelectorAll<HTMLElement>('[role="radiogroup"][aria-label="Attempts"] [role="radio"]')]
  expect(after[1]?.getAttribute('aria-checked')).toBe('true')
  expect(document.activeElement).toBe(after[1])
  expect(after.map(one => one.tabIndex)).toEqual([-1, 0])
})

it('puts inspection before merge actions in the footer’s keyboard order', async () => {
  const r = await rig()
  await r.choose()
  const actions = document.querySelector('[data-slot="dialog-footer-actions"]')!
  expect(actions.hasAttribute('data-reading-order')).toBe(true)
  expect([...actions.querySelectorAll('button')].map(one => one.textContent)).toEqual([
    'Show diff', 'I merged it', 'Merge Attempt B into main…',
  ])
})

it('keeps the picked attempt mounted under the merge confirmation', async () => {
  const r = await rig()
  await r.choose()
  const candidate = document.querySelector('[aria-label="Attempts"] [aria-checked="true"]')!
  await act(async () => button('Merge Attempt B into main…').click())
  expect(candidate.isConnected).toBe(true)
  const confirmation = document.querySelector('[aria-label="Merge into main"]')!
  await act(async () => [...confirmation.querySelectorAll('button')].find(one => one.textContent === 'Cancel')!.click())
  expect(document.querySelector('[aria-label="Attempts"] [aria-checked="true"]')).toBe(candidate)
  expect(r.decideFlowReview).not.toHaveBeenCalled()
})

it('names the chosen attempt and both short commits in its diff heading', async () => {
  const r = await rig()
  await r.choose()
  await act(async () => button('Show diff').click())
  const title = `Attempt B · ${REFS.headSha.slice(0, 7)} → ${SHAPE_REV[1]!.slice(0, 7)}`
  const dialog = [...document.querySelectorAll('[role="dialog"]')].find(one => one.getAttribute('aria-label') === title)
  expect(dialog?.querySelector('h2')?.textContent).toBe(title)
  expect(r.request).toHaveBeenCalledWith('git/diffRange', { root: '/code/project', from: REFS.headSha, to: SHAPE_REV[1]!, fromMergeBase: true })
})

it('keeps its own words on the primary button while the attempts load, and says Saving… only once the person acts', async () => {
  let release!: (value: readonly ReviewCandidate[]) => void
  const r = await rig(undefined, 'picked')
  const flowReviewCandidates = r.store.flowReviewCandidates as unknown as ReturnType<typeof vi.fn>
  const loaded = await flowReviewCandidates.mock.results[0]!.value as readonly ReviewCandidate[]
  act(() => root.unmount())
  root = createRoot(host)
  flowReviewCandidates.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
  const input = shapeFixture('comparison')
  const execution = r.store.getSnapshot().flowExecutions.get('run-comparison')!
  const intent = input.cards.find(one => one.id === 6)!
  await act(async () => root.render(<StoreProvider store={r.store}><PersonStepDialog room="room" intent={intent} role={flowStepOf(intent, undefined, [execution])!} mode="review" onClose={r.onClose} /></StoreProvider>))
  expect(document.body.textContent).toContain('Loading attempts…')
  expect(button('Saving…')).toBeUndefined()
  expect(button('Record answer').disabled).toBe(true)
  await act(async () => release(loaded))
  await r.choose()
  let finish!: () => void
  r.decideFlowReview.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(execution as never) }))
  act(() => button('Record answer').click())
  expect(button('Saving…').disabled).toBe(true)
  await act(async () => finish())
})

it('says a change merged outside the question is already there, and records that', async () => {
  const r = await rig(undefined, 'merged', false, { ...REFS, headSha: SHAPE_REV[1]! })
  await r.choose()
  expect(document.body.textContent).toContain('main already has Attempt B, so nothing is left to merge.')
  expect(document.body.textContent).not.toContain('changed no files')
  await act(async () => button('I merged it').click())
  expect(r.request.mock.calls.some(([method]) => method === 'git/merge')).toBe(false)
  expect(r.decideFlowReview).toHaveBeenCalledWith('run-comparison', 6, 'candidate-2', 'merged', 'main')
})

it('offers the selected attempt as a merge and answers only after Git succeeds', async () => {
  const r = await rig()
  expect(document.querySelector('[role="dialog"] h2')?.textContent).toBe(shapeFixture('comparison').cards.find(one => one.id === 6)!.title)
  await r.choose()
  expect(button('Record answer')).toBeUndefined()
  await act(async () => button('Merge Attempt B into main…').click())
  expect(r.decideFlowReview).not.toHaveBeenCalled()
  await act(async () => button('Merge').click())
  expect(r.request.mock.calls.some(([method]) => method === 'git/merge')).toBe(false)
  expect(r.decideFlowReview).toHaveBeenCalledWith('run-comparison', 6, 'candidate-2', 'merged', 'main', true)
  expect(r.onClose).toHaveBeenCalledOnce()
})

it('says what each answer does, and merges into the base branch when the attempt is the branch checked out here', async () => {
  // The Team works on its own branch in the project's checkout: merging into that branch would change nothing.
  const tip = (name: string, sha: string, current = false) => ({ name, sha, current, committedAt: 0, upstream: null, ahead: 0, behind: 0, gone: false })
  const r = await rig(undefined, ['merged', 'dropped'], false, { ...REFS, branch: 'lane-2', branches: [tip('lane-2', SHAPE_REV[1]!, true), tip('main', 'a'.repeat(40))] })
  await r.choose()
  const answers = () => [...document.querySelectorAll('[role="radiogroup"][aria-label="Answer"] [role="radio"]')].map(one => one.textContent)
  expect(answers()).toEqual([
    'Approve and mergeMerges Attempt B into main, then records merged.',
    'Drop itRecords dropped. Nothing is merged, and the attempt’s branch is left as it is.',
  ])
  await act(async () => [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find(one => one.textContent?.startsWith('Approve and merge'))!.click())
  expect(document.body.textContent).toContain('main moves forward to the picked attempt; lane-2 stays checked out.')
  expect(document.body.textContent).not.toContain('into lane-2')
  // No second Git question: the base branch is not checked out, so approving merges at once.
  await act(async () => button('Merge Attempt B into main').click())
  expect(r.decideFlowReview).toHaveBeenCalledWith('run-comparison', 6, 'candidate-2', 'merged', 'main', true)
  expect(r.onClose).toHaveBeenCalledOnce()
})

/* A Team's own work can leave its attempt branch checked out in the project, with no base branch
   to land on: merging the attempt into itself was offered. */
it('refuses to merge an attempt into its own branch when no base branch is there to take it', async () => {
  const r = await rig(undefined, 'merged', false, { ...REFS, branch: 'lane-2' })
  await r.choose()
  expect(button('Merge').disabled).toBe(true)
  expect(button('I merged it').disabled).toBe(true)
  expect(document.body.textContent).toContain('is the branch checked out here, and there is no base branch to merge it into.')
  expect(r.decideFlowReview).not.toHaveBeenCalled()
})

/* The project's one branch is where the Team worked, so the reviewed change is already there. Only dropping it could
   be answered, over an instruction nobody could follow (the first Team with real agents, 2026-12-24). */
it('approves a change made on the project’s own branch, with nothing to merge', async () => {
  const branches = [{ name: 'lane-2', sha: SHAPE_REV[1]!, current: true, committedAt: 0, upstream: null, ahead: 0, behind: 0, gone: false }]
  const r = await rig(undefined, ['merged', 'dropped'], false, { ...REFS, branch: 'lane-2', branches })
  await r.choose()
  await act(async () => [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find(one => one.textContent?.startsWith('Approve'))!.click())
  expect(document.body.textContent).toContain('The Team worked on lane-2, so Attempt B is already there and nothing is left to merge.')
  expect(document.body.textContent).toContain('The change stays on lane-2.')
  expect(button('I merged it')).toBeUndefined()
  await act(async () => button('Approve').click())
  expect(r.decideFlowReview).toHaveBeenCalledWith('run-comparison', 6, 'candidate-2', 'merged', 'lane-2')
  expect(r.request.mock.calls.some(([method]) => method === 'git/merge')).toBe(false)
  expect(r.onClose).toHaveBeenCalledOnce()
})

it('compares a change made on the project’s own branch with where the Team began, or says that it cannot', async () => {
  const branches = [{ name: 'lane-2', sha: SHAPE_REV[1]!, current: true, committedAt: 0, upstream: null, ahead: 0, behind: 0, gone: false }]
  const refs = { ...REFS, branch: 'lane-2', branches }
  const began = 'c'.repeat(40)
  const opened = [1, 2].map(card => ({ id: `seat-${card}`, seat: { runtime: 'alpha' }, openedAt: card, checkout: { cwd: '/code/project', project: '/code/project', branch: 'lane-2', head: began } }))
  const r = await rig(undefined, ['merged', 'dropped'], false, refs, false, false, undefined, undefined, false, opened)
  await r.choose()
  await act(async () => [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find(one => one.textContent?.startsWith('Approve'))!.click())
  await act(async () => button('Show diff').click())
  expect(r.request.mock.calls.find(([method]) => method === 'git/diffRange')?.[1]).toMatchObject({ from: began, to: SHAPE_REV[1]! })
})

it('offers no comparison when no record says where the first agent began', async () => {
  const branches = [{ name: 'lane-2', sha: SHAPE_REV[1]!, current: true, committedAt: 0, upstream: null, ahead: 0, behind: 0, gone: false }]
  const r = await rig(undefined, ['merged', 'dropped'], false, { ...REFS, branch: 'lane-2', branches }, false, false, undefined, undefined, false, [])
  await r.choose()
  await act(async () => [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find(one => one.textContent?.startsWith('Approve'))!.click())
  expect(button('Show diff')).toBeUndefined()
  expect(document.body.textContent).toContain('The commit it began from could not be confirmed')
  expect(button('Approve').disabled).toBe(false)
})

/* A Team that moved to its own branch in a later round had already put the first one on main. The dialog offered the
   repair alone, compared it with the tip that held the fix, and said that dropping merged nothing (#2932). */
it('says what the Team already put on the branch, and compares the whole change with where the Run began', async () => {
  const landed = { branch: 'main', at: 'c1c1c1c'.padEnd(40, '0'), since: 'd'.repeat(40) }
  const r = await rig(undefined, ['merged', 'dropped'], false, REFS, false, false, undefined, 'Merge the rest of the change into main', false, undefined, undefined, 'review', landed)
  expect(document.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('Merge the rest of the change')
  await r.choose()
  const said = 'This Team’s revision c1c1c1c is already on main. Show diff has the whole change.'
  expect(document.body.textContent, 'before an answer is picked').toContain(said)
  expect([...document.querySelectorAll('[role="radiogroup"][aria-label="Answer"] [role="radio"]')].map(one => one.textContent)).toEqual([
    'Approve and mergeMerges the rest of Attempt B into main, then records merged.',
    'Drop itRecords dropped. Revision c1c1c1c stays on main; the rest is not merged, and the attempt’s branch is left as it is.',
  ])
  await act(async () => [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find(one => one.textContent?.startsWith('Approve and merge'))!.click())
  expect(document.body.textContent).toContain(`${said} The answer is saved only after the picked commit is verified on main.`)
  await act(async () => button('Show diff').click())
  expect(r.request.mock.calls.find(([method]) => method === 'git/diffRange')?.[1]).toMatchObject({ from: landed.since, to: SHAPE_REV[1]! })
})

/* main was put back after the card was made: the card keeps its words, and the question is asked as it is now. */
it.each(['Merge the rest of the change into main', 'Approve the reviewed change'])('asks for the whole merge under "%s" once nothing of it is on the branch', async (title) => {
  await rig(undefined, ['merged', 'dropped'], false, REFS, false, false, undefined, title)
  expect(document.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('Merge the reviewed change')
})

it('says that an attempt was made without what the Team put on the branch', async () => {
  const landed = { branch: 'main', at: 'c1c1c1c'.padEnd(40, '0'), since: 'd'.repeat(40), apart: true as const }
  const r = await rig(undefined, ['merged', 'dropped'], false, REFS, false, false, undefined, undefined, false, undefined, undefined, 'review', landed)
  await r.choose()
  expect(document.body.textContent).toContain('This Team’s revision c1c1c1c is already on main. Attempt B was made without it.')
  expect(document.body.textContent).toContain('Merges Attempt B into main, then records merged.')
  // Neither comparison holds the other's change, so both can be read.
  await act(async () => button('Show diff').click())
  expect(r.request.mock.calls.filter(([method]) => method === 'git/diffRange').at(-1)?.[1]).toMatchObject({ from: landed.since, to: SHAPE_REV[1]! })
  await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button[aria-label="Close"]')].at(-1)!.click())
  await act(async () => button('Show c1c1c1c').click())
  expect(r.request.mock.calls.filter(([method]) => method === 'git/diffRange').at(-1)?.[1]).toMatchObject({ from: landed.since, to: landed.at })
})

it('leaves a merge made outside the question the person’s own', async () => {
  const landed = { branch: 'main', at: SHAPE_REV[1]!, since: 'd'.repeat(40), whole: true as const }
  const r = await rig(undefined, ['merged', 'dropped'], false, REFS, false, false, undefined, 'Merge the rest of the change into main', false, undefined, undefined, 'review', landed)
  expect(document.querySelector('[role="dialog"]')?.getAttribute('aria-label'), 'no rest is left').toBe('Merge the reviewed change')
  await r.choose()
  expect(document.body.textContent).toContain(`This Team’s revision ${SHAPE_REV[1]!.slice(0, 7)} is already on main.`)
  await act(async () => [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find(one => one.textContent?.startsWith('Approve and merge'))!.click())
  expect(document.body.textContent).toContain('main already has Attempt B, so nothing is left to merge.')
  await act(async () => button('I merged it').click())
  expect(r.decideFlowReview).toHaveBeenCalledWith('run-comparison', 6, 'candidate-2', 'merged', 'main')
})

it('asks for an answer, not a merge, when the whole change is on the branch under another name', async () => {
  const landed = { branch: 'main', at: SHAPE_REV[1]!, since: 'd'.repeat(40), whole: true as const, inPlace: true as const }
  const r = await rig(undefined, ['merged', 'dropped'], false, REFS, false, false, undefined, 'Approve the reviewed change', false, undefined, undefined, 'review', landed)
  await r.choose()
  expect([...document.querySelectorAll('[role="radiogroup"][aria-label="Answer"] [role="radio"]')].map(one => one.textContent)).toEqual([
    'ApproveAlready on main, where the Team worked. Nothing is merged.',
    `Drop itRecords dropped. Revision ${SHAPE_REV[1]!.slice(0, 7)} stays on main.`,
  ])
  await act(async () => [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find(one => one.textContent?.startsWith('Approve'))!.click())
  await act(async () => button('Approve').click())
  expect(r.decideFlowReview).toHaveBeenCalledWith('run-comparison', 6, 'candidate-2', 'merged', 'main')
})

it('names the revision that stays when a change made on the branch itself is dropped', async () => {
  const branches = [{ name: 'lane-2', sha: SHAPE_REV[1]!, current: true, committedAt: 0, upstream: null, ahead: 0, behind: 0, gone: false }]
  const landed = { branch: 'lane-2', at: SHAPE_REV[1]!, since: 'd'.repeat(40) }
  const r = await rig(undefined, ['merged', 'dropped'], false, { ...REFS, branch: 'lane-2', branches }, false, false, undefined, undefined, false, [], undefined, 'review', landed)
  await r.choose()
  expect(document.body.textContent).toContain(`Records dropped. Revision ${SHAPE_REV[1]!.slice(0, 7)} stays on lane-2.`)
  expect(document.body.textContent).not.toContain('This Team’s revision')
  await act(async () => [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find(one => one.textContent?.startsWith('Approve'))!.click())
  expect(document.body.textContent, 'the Run says where it began, whatever its Seats’ records say').not.toContain('could not be confirmed')
  await act(async () => button('Show diff').click())
  expect(r.request.mock.calls.find(([method]) => method === 'git/diffRange')?.[1]).toMatchObject({ from: landed.since, to: SHAPE_REV[1]! })
})

const LEFT = { id: 'f1', origin: { goal: 'room', run: 'run-comparison', round: 2, card: 3, seat: 'seat-1', at: SHAPE_REV[1]! }, ownerGoal: 'room', title: 'Totals are not rounded to cents',
  body: 'Two items of 0.1 and 0.2 print 0.30000000000000004.', category: 'ordinary', blocking: false, related: null, anchor: { path: 'src/total.js', line: 4, side: 'RIGHT' },
  lifecycle: { state: 'open', confirmed: false, repairs: [] }, sequence: 1, evidence: [], posted: [], restored: false, problem: null }
const page = (over: object = {}) => ({ goal: 'room', stamp: 's', rows: [LEFT], next: null, totals: { all: 3, open: 1, blocking: 0 }, problem: null, ...over })
const asked = (left?: Parameters<typeof rig>[10], mode: 'review' | 'answer' = 'review') => rig(undefined, ['merged', 'dropped'], false, REFS, false, false, undefined, undefined, false, undefined, left, mode)
const lists = (r: Awaited<ReturnType<typeof rig>>) => r.request.mock.calls.filter(([method]) => method === 'finding/list').length

it('names the findings an answer leaves open, and opens one to read it whole', async () => {
  const r = await asked(page())
  expect(r.request).toHaveBeenCalledWith('finding/list', { goal: 'room', run: 'run-comparison', filter: 'open' })
  const row = [...document.querySelectorAll<HTMLButtonElement>('button')].find(one => one.textContent?.includes('Totals are not rounded to cents'))!
  expect(row.textContent).toContain('src/total.js:4')
  expect(row.textContent).toContain('Advisory')
  expect(document.body.textContent).toContain('Findings still open')
  await act(async () => row.click())
  expect((r.store as unknown as { readFinding: ReturnType<typeof vi.fn> }).readFinding).toHaveBeenCalledWith('room', 'f1')
})

it('says how many more are open than one page names, and says so when they cannot be read', async () => {
  await asked(page({ next: 'more', totals: { all: 60, open: 12, blocking: 0 } }))
  expect(document.body.textContent).toContain('11 more are in this Team’s Findings.')
  act(() => root.render(null))
  // It could not be read: that is said, it can be asked again, and the answer stays the person's to give.
  const r = await asked('failed')
  expect(document.body.textContent).toContain('The findings that are still open could not be read.')
  await act(async () => button('Try again').click())
  expect(lists(r)).toBe(2)
  await r.choose()
  await drop()
  expect(button('Record answer').disabled).toBe(false)
})

const drop = () => act(async () => [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find(one => one.textContent?.startsWith('Drop it'))!.click())

it('takes no answer until the findings it leaves open can be named', async () => {
  let land!: (page: object) => void
  const r = await asked(() => new Promise<object>(resolve => { land = resolve }))
  await r.choose()
  await drop()
  expect(document.body.textContent).toContain('Reading the findings that are still open…')
  expect(button('Record answer').disabled).toBe(true)
  await act(async () => land(page()))
  expect(document.body.textContent).toContain('Totals are not rounded to cents')
  expect(button('Record answer').disabled).toBe(false)
})

it('reads the findings again when the ledger moves, and drops an answer to the older question', async () => {
  const landing: ((page: object) => void)[] = []
  const r = await asked(() => new Promise<object>(resolve => { landing.push(resolve) }))
  await act(async () => landing[0]!(page()))
  await r.moved()
  // The list it has stays up while the newer one is read.
  expect(document.body.textContent).toContain('Totals are not rounded to cents')
  await r.moved()
  await act(async () => landing[2]!(page({ rows: [{ ...LEFT, id: 'f2', title: 'A discount below zero is accepted' }] })))
  await act(async () => landing[1]!(page()))
  expect(document.body.textContent).toContain('A discount below zero is accepted')
  expect(document.body.textContent).not.toContain('Totals are not rounded to cents')
})

it('names them for a step answered in words too, and shows a path without control characters', async () => {
  const r = await asked(page({ rows: [{ ...LEFT, anchor: { ...LEFT.anchor, path: 'src/\u0007total.js' } }] }), 'answer')
  expect(r.request).toHaveBeenCalledWith('finding/list', { goal: 'room', run: 'run-comparison', filter: 'open' })
  expect(document.body.textContent).toContain('Totals are not rounded to cents')
  expect(document.body.textContent).toContain('src/total.js:4')
})

it('says nothing of findings when none is open, or when the Run keeps none', async () => {
  await asked(page({ rows: [], totals: { all: 2, open: 0, blocking: 0 } }))
  expect(document.body.textContent).not.toContain('Findings still open')
  act(() => root.render(null))
  const r = await asked()
  expect(r.request.mock.calls.some(([method]) => method === 'finding/list')).toBe(false)
})

it('records a drop without merging anything', async () => {
  const r = await rig(undefined, ['merged', 'dropped'])
  await r.choose()
  await act(async () => [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find(one => one.textContent?.startsWith('Drop it'))!.click())
  await act(async () => button('Record answer').click())
  expect(r.decideFlowReview).toHaveBeenCalledWith('run-comparison', 6, 'candidate-2', 'dropped')
  expect(r.request.mock.calls.some(([method]) => method === 'git/merge')).toBe(false)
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

it('restores a dismissed attempt only when its revision is still offered', async () => {
  const r = await rig()
  await r.choose()
  await act(async () => document.querySelector<HTMLButtonElement>('[role="dialog"] button[aria-label="Close"]')!.click())
  const remembered = { id: 'new-token', card: 2, at: SHAPE_REV[1]!, branch: 'lane-2', evidence: [] }
  const selected = () => document.querySelector('[aria-label="Attempts"] [aria-checked="true"]')?.textContent
  await reopen(r, [remembered], async () => {})
  expect(selected()).toContain('Attempt B')
  await reopen(r, [{ ...remembered, at: SHAPE_REV[0]! }], async () => {})
  expect(selected()).toBeUndefined()
})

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
  const short = SHAPE_REV[1]!.slice(0, 7)
  const said = `The review approved ${approved.slice(0, 7)}, but this attempt has moved to ${short} since. No reviewer has read ${short}.`
  expect(body).toContain(said)
  // The branch's name is on hover, not in the sentence.
  expect([...document.querySelectorAll('[title="lane-2"]')].some(one => one.textContent === said)).toBe(true)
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

it('shows the proposal being answered, says what each answer does, and keeps the feedback with the answer', async () => {
  const flow = { version: 2, name: 'Alignment', inputs: [], roles: [
    { id: 'propose', kind: 'agent', uses: ['requirements-analyst'], seats: [], isolate: false, grant: 'read', independentOf: [] },
    { id: 'align', kind: 'person', outcomes: ['agreed', 'revise', 'disagree'] },
    { id: 'build', kind: 'agent', uses: ['implementer'], seats: [], isolate: false, grant: 'edit', independentOf: [] },
  ], rules: [
    { id: 'to-build', on: 'align', when: { every: ['agreed'] }, then: { role: 'build', title: 'Build the agreed plan' } },
    { id: 'to-revise', on: 'align', when: { every: ['revise'] }, then: { role: 'propose', title: 'Revise the plan' } },
  ], seed: { role: 'propose', title: 'Plan' }, messaging: 'board-only', wait: 1 }
  const execution = { version: 2, id: 'run', goal: 'room', state: 'running', reason: null, legacyRun: null, operations: [],
    rounds: [
      { n: 1, role: 'propose', cards: [1], seats: ['analyst'], evidence: [], state: 'closed', cause: 'seed' },
      { n: 2, role: 'align', cards: [2], seats: [], evidence: [], state: 'running', cause: 'rule' },
    ], document: { format: 'agents', flow } }
  const card = (over: object) => ({ files: [], dependsOn: [], createdAt: 0, updatedAt: 0, claim: null, ...over })
  const proposal = card({ id: 1, title: 'Plan the importer', state: 'done', role: 'propose', handoff: 'Read the CSV in one pass, then validate each row.' })
  const align = card({ id: 2, title: 'Agree the plan before anything is built', state: 'open', role: 'align', dependsOn: [1] })
  const snapshot = { ...emptySnapshot(), teams: new Map([['room', { room: 'room', root: '/code/project', cwd: null, intents: [proposal, align] }]]), flowExecutions: new Map([['run', execution]]) }
  const teamIntent = vi.fn(async () => {}), onClose = vi.fn()
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, teamIntent, transport: { request: vi.fn() } } as unknown as AppStore
  const role = flowStepOf(align as never, undefined, [execution as never])!
  await act(async () => root.render(<StoreProvider store={store}><PersonStepDialog room="room" intent={align as never} role={role} mode="answer" onClose={onClose} /></StoreProvider>))
  expect(document.body.textContent).toContain('Read the CSV in one pass, then validate each row.')
  const answers = [...document.querySelectorAll('[role="radiogroup"][aria-label="Answer"] [role="radio"]')]
  expect(answers.map(one => one.textContent)).toEqual([
    expect.stringContaining('Agree'), expect.stringContaining('Ask for a revised plan'), expect.stringContaining('Disagree'),
  ])
  expect(answers[1]!.textContent).toContain('opens')
  expect(answers[2]!.textContent).toContain('ends the Run')
  await act(async () => (answers[1] as HTMLElement).click())
  const feedback = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Feedback"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(feedback, 'Keep the parser separate.')
    feedback.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => button('Record answer').click())
  expect(teamIntent).toHaveBeenCalledWith('room', 2, 'done', undefined, 'revise', 'Keep the parser separate.')
  expect(onClose).toHaveBeenCalledOnce()
})

it('offers Accept for a clean empty attempt and records its answer without merging', async () => {
  const r = await rig(undefined, ['merged', 'accepted'])
  await act(async () => [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find(one => one.textContent?.includes('Attempt A'))!.click())
  expect(button('Merge Attempt A into main…')).toBeDefined()
  expect(button('Accept')).toBeUndefined()
  await r.choose()
  expect([...document.querySelectorAll('[role="radio"]')].find(one => one.textContent?.includes('Attempt B'))?.textContent).toContain('No changes')
  expect(button('I merged it')).toBeUndefined()
  await act(async () => button('Accept').click())
  expect(r.decideFlowReview).toHaveBeenCalledWith('run-comparison', 6, 'candidate-2', 'accepted')
  expect(r.request.mock.calls.every(([method]) => method !== 'git/merge')).toBe(true)
})

it('arrives with the only attempt chosen, kept short until it is pressed, and still waits for an answer', async () => {
  const r = await rig(undefined, ['merged', 'dropped'], false, REFS, true)
  await reopen(r, [{ id: 'only', card: 2, at: SHAPE_REV[1]!, branch: 'lane-2', evidence: [] }], async () => {})
  const attempt = () => document.querySelector<HTMLElement>('[aria-label="Attempts"] [role="radio"]')!
  expect(attempt().getAttribute('aria-checked')).toBe('true')
  expect(attempt().querySelector('[data-whole]')).toBeNull()
  expect(document.querySelector('[aria-label="Answer"] [aria-checked="true"]')).toBeNull()
  expect(button('Record answer').disabled).toBe(true)
  await act(async () => attempt().click())
  expect(attempt().querySelector('[data-whole]')).not.toBeNull()
  expect(r.decideFlowReview).not.toHaveBeenCalled()
})
