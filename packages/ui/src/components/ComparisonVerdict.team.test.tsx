import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { TeamRoomPane } from './TeamRoomPane'
import { usePane, StoreProvider } from '../state/context'
import { MountProvider } from '../panels/mount'
import { PREVIEW_ROOM } from '../preview/harness'
import { SIDE_BY_SIDE_KEYS } from '../preview/side-by-side-fixture'
import { comparisonVerdictStore, type ComparisonScene } from '../preview/comparison-verdict-fixture'

vi.mock('./Conversation', () => ({ Conversation: () => <div data-conversation={usePane()?.sessionKey} /> }))
vi.mock('./Approvals', () => ({ Approvals: () => <div data-approval /> }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let box: HTMLDivElement
let root: Root
const mount = async (scene: ComparisonScene, setup?: (store: ReturnType<typeof comparisonVerdictStore>) => void) => {
  const store = comparisonVerdictStore(scene)
  setup?.(store)
  // Wide enough for both attempts: each has its own head then, and a race's outcome stands there.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return new DOMRect(0, 0, this.dataset.slot === 'side-by-side-grid' ? 1200 : 0, 0)
  })
  const read = vi.spyOn(store, 'loadBoardEvidence')
  const candidates = vi.spyOn(store, 'flowReviewCandidates')
  const decide = vi.spyOn(store, 'decideFlowReview')
  box = document.createElement('div'); document.body.append(box); root = createRoot(box)
  const view = { kind: 'room' as const, room: PREVIEW_ROOM, framePage: 'room' as const, chatLayout: 'side-by-side' as const, sideBySide: { tiles: SIDE_BY_SIDE_KEYS.slice(0, 2), focused: SIDE_BY_SIDE_KEYS[0] } }
  await act(async () => root.render(<StoreProvider store={store}><MountProvider scope={{ area: 'main', id: 'verdict-test', view }}><TeamRoomPane room={PREVIEW_ROOM} /></MountProvider></StoreProvider>))
  return { store, read, candidates, decide }
}
afterEach(() => { if (root) act(() => root.unmount()); box?.remove(); vi.restoreAllMocks() })
const click = async (label: string) => {
  const control = [...box.querySelectorAll<HTMLElement>('button,[role=tab]')].find(one => one.textContent?.trim() === label || (label === 'Board' && one.textContent?.trim().startsWith('Board')) || one.getAttribute('aria-label') === label)
  expect(control, label).toBeDefined()
  await act(async () => control!.click())
}
it('reads comparison evidence on Side by side and maps the Run’s outcomes to competitor tile bars', async () => {
  const { read } = await mount('picked')
  expect(read).toHaveBeenCalledWith(PREVIEW_ROOM)
  const bars = [...box.querySelectorAll('[data-slot="side-by-side-tile"] header')]
  expect(bars[0]?.textContent).toContain('Picked')
  expect(bars[1]?.textContent).toContain('Not kept')
  expect(box.querySelector('[data-slot="comparison-decision"]')?.textContent).toContain('The judge picked A')
  await click('Merge A into main')
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Merge into main')
  expect(box.querySelector('[data-slot="side-by-side-grid"]')).not.toBeNull()
})
it('opens the Board’s same attempt dialog from a waiting person judge', async () => {
  const { candidates, decide } = await mount('person')
  // One line over the box they share, and nothing to put it away with: the race waits for it.
  const waiting = box.querySelector('[data-shared-composer] [data-comparison-waiting]')!
  expect(waiting.textContent).toBe('Your pick is nextPick an attempt…')
  expect(waiting.getAttribute('role')).toBe('status')
  expect(box.textContent).not.toContain('Not kept')
  await click('Pick an attempt…')
  expect(candidates).toHaveBeenCalledWith('run-comparison', 5)
  const question = document.querySelector('[role="dialog"]')!
  expect(question.textContent).toContain('Choose the attempt this step answers for.')
  expect([...question.querySelectorAll('[role="radio"]')].map(row => [...row.querySelectorAll('[data-slot="chip"]')]
    .map(chip => chip.textContent).filter(text => text?.startsWith('verify:')))).toEqual([['verify: Pass'], ['verify: Fail']])
  const radio = question.querySelector<HTMLButtonElement>('[role="radio"]')!
  await act(async () => radio.click())
  const confirm = [...question.querySelectorAll<HTMLButtonElement>('button')].find(one => one.textContent === 'Record answer')!
  await act(async () => confirm.click())
  expect(decide).toHaveBeenCalledWith('run-comparison', 5, 'candidate-1', 'picked')
})
for (const scene of ['before', 'no-pass'] as const) it(`shows no result for ${scene}`, async () => {
  await mount(scene)
  expect(box.querySelector('[data-comparison-waiting]')).toBeNull()
  expect([...box.querySelectorAll('[data-slot="side-by-side-tile"] header')].some(one => /Picked|Not kept/.test(one.textContent ?? ''))).toBe(false)
})

it('does not carry an open picker into a later person verdict', async () => {
  const { store } = await mount('person')
  await click('Pick an attempt…')
  expect(document.querySelector('[role="dialog"]')).not.toBeNull()
  const patch = store as unknown as { patch: (next: Partial<ReturnType<typeof store.getSnapshot>>) => void }
  await act(async () => patch.patch(comparisonVerdictStore('picked').getSnapshot()))
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  const next = comparisonVerdictStore('person').getSnapshot()
  const run = next.flowExecutions.get('run-comparison')!
  const goal = next.goals.get(PREVIEW_ROOM)!
  await act(async () => patch.patch({ ...next,
    flowExecutions: new Map([['run-next', { ...run, id: 'run-next' }]]),
    goals: new Map([[PREVIEW_ROOM, { ...goal, reservation: { run: 'run-next' }, goal: { ...goal.goal, origin: { kind: 'flow', run: 'run-next' } } }]]),
  }))
  expect(box.textContent).toContain('Your pick is next')
  expect(document.querySelector('[role="dialog"]')).toBeNull()
})

it('compares recorded attempt revisions through the existing diff dialog', async () => {
  const {store} = await mount('picked')
  const request = vi.spyOn(store.transport, 'request')
  await click('Compare changes')
  expect(request).toHaveBeenCalledWith('git/diffRange', expect.objectContaining({from:'a'.repeat(40), to:'b'.repeat(40)}))
})
for (const scene of ['person-merged', 'stopped'] as const) it(`keeps the ${scene} choice and comparison without merge controls`, async () => {
  const { store } = await mount(scene)
  const request = vi.spyOn(store.transport, 'request')
  const decision = box.querySelector('[data-slot="comparison-decision"]')!
  expect(decision.textContent).toContain(scene === 'person-merged' ? 'You picked A' : 'The judge picked A')
  expect([...decision.querySelectorAll('button')].map(one => one.textContent?.trim())).toEqual(['Compare changes'])
  const bars = [...box.querySelectorAll('[data-slot="side-by-side-tile"] header')]
  expect(bars[0]?.textContent).toContain('Picked')
  expect(bars[1]?.textContent).toContain('Not kept')
  await click('Compare changes')
  expect(request).toHaveBeenCalledWith('git/diffRange', expect.objectContaining({from:'a'.repeat(40), to:'b'.repeat(40)}))
})
it('lets the person keep B for the pending merge without rewriting the judge', async () => {
  const {decide} = await mount('picked')
  await click('Keep B instead')
  const headers = [...box.querySelectorAll('[data-slot="side-by-side-tile"] header')]
  expect(headers[0]?.textContent).toContain('Not kept')
  expect(headers[1]?.textContent).toContain('Picked')
  expect(box.textContent).toContain('You picked B')
  expect(box.textContent).toContain('Judge picked A:')
  expect(decide).not.toHaveBeenCalled()
  await click('Merge B into main')
  expect(document.querySelector('[role="dialog"]')?.querySelector<HTMLSelectElement>('select')?.value).toBe('b'.repeat(40))
})
it('shows the merged summary from the saved person receipt and restores the attempts', async () => {
  await mount('merged')
  expect(box.textContent).toContain('A is in main')
  expect(box.querySelector('[data-slot="side-by-side-grid"]')).toBeNull()
  expect(box.textContent).toContain('The attempt stays in this Run')
  expect(box.textContent).not.toContain('7 days')
  await click('Show the attempts')
  expect(box.querySelector('[data-slot="side-by-side-grid"]')).not.toBeNull()
  expect(box.querySelector('[data-slot="comparison-decision"]')).toBeNull()
})
it('records a pick that merged nothing as the chosen attempt, in no Git words', async () => {
  await mount('chosen')
  expect(box.textContent).toContain('You chose Attempt A')
  expect(box.textContent).not.toContain('is in main')
  expect(box.textContent).not.toContain('merged into')
  expect(box.textContent).not.toContain('View change')
})
it('says a changed attempt was approved, not merged, where it was made on the branch it belongs on', async () => {
  const { store } = await mount('merged')
  expect(box.textContent).toContain('merged into main')
  const patch = store as unknown as { patch: (next: Partial<ReturnType<typeof store.getSnapshot>>) => void }
  const inPlace = <T extends { intents: readonly { handoff?: string | null }[] }>(team: T): T => ({ ...team, intents: team.intents.map(card => {
    if (!card.handoff?.includes('comparisonMerge')) return card
    const { comparisonMerge } = JSON.parse(card.handoff) as { comparisonMerge: object }
    return { ...card, handoff: JSON.stringify({ comparisonMerge: { ...comparisonMerge, already: true } }) }
  }) })
  const { teams } = store.getSnapshot()
  await act(async () => patch.patch({ teams: new Map([...teams].map(([id, team]) => [id, inPlace(team)])) }))
  expect(box.textContent).toContain('approved, already in main')
  expect(box.textContent).not.toContain('merged into')
})
it('records completion only after a conflict-free merge and retains the merge receipt', async () => {
  const {store} = await mount('picked')
  const intent = vi.spyOn(store, 'teamIntent')
  const request = vi.spyOn(store.transport, 'request')
  await click('Merge A into main')
  const dialog = document.querySelector('[role="dialog"]')!
  await act(async () => [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(one => one.textContent === 'Merge')!.click())
  expect(request).toHaveBeenCalledWith('git/merge', {root:'/workspace/demo-client', ref:'a'.repeat(40), expectedBranch:'main'})
  expect(intent).toHaveBeenCalledWith(PREVIEW_ROOM, 6, 'done', undefined, 'merged', expect.stringContaining('"card":1'))
  expect(box.textContent).toContain('A is in main')
})

const confirmMerge = async () => {
  const dialog = [...document.querySelectorAll('[role="dialog"]')].find(one => one.getAttribute('aria-label') === 'Merge into main')!
  const button = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(one => one.textContent === 'Merge')!
  await act(async () => button.click())
  return dialog
}

it('records the host merge result even if HEAD moves before the person answer', async () => {
  const {store} = await mount('picked')
  const original = store.transport.request.bind(store.transport)
  let finished = false
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string, params: never) => {
    if (method === 'git/merge') {
      finished = true
      return {summary:'Merged A.', conflicts:[], merged:{branch:'main', commit:'c'.repeat(40)}}
    }
    const result = await original(method as never, params)
    return method === 'git/refs' && finished ? {...result as object, branch:'release', headSha:'d'.repeat(40)} : result
  }) as typeof store.transport.request)
  const answer = vi.spyOn(store, 'teamIntent')
  await click('Merge A into main')
  await confirmMerge()
  const receipt = JSON.parse(answer.mock.lastCall![5]!).comparisonMerge
  expect(receipt).toMatchObject({branch:'main', commit:'c'.repeat(40)})
  expect(box.textContent).toContain('A is in main')
})

it('does not show completion when a resolved person answer was rolled back', async () => {
  const {store} = await mount('picked')
  vi.spyOn(store, 'teamIntent').mockResolvedValue()
  await click('Merge A into main')
  const dialog = await confirmMerge()
  expect(box.querySelector('[data-slot="comparison-summary"]')).toBeNull()
  expect(dialog.textContent).toContain('The merge finished, but its answer was not saved')
  expect(document.querySelector('[role="dialog"]')).not.toBeNull()
})

it('does not accept a different saved handoff as this merge receipt', async () => {
  const {store} = await mount('picked')
  const original = store.transport.request.bind(store.transport)
  vi.spyOn(store, 'teamIntent').mockResolvedValue()
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string, params: never) => {
    if (method === 'team/state') {
      const team = comparisonVerdictStore('merged').getSnapshot().teams.get(PREVIEW_ROOM)!
      return {...team, intents:team.intents.map(card => ({...card, handoff:card.handoff?.replace('c'.repeat(40), 'd'.repeat(40)) ?? null}))}
    }
    return original(method as never, params)
  }) as typeof store.transport.request)
  await click('Merge A into main')
  const dialog = await confirmMerge()
  expect(box.querySelector('[data-slot="comparison-summary"]')).toBeNull()
  expect(dialog.textContent).toContain('The merge finished, but its answer was not saved')
})

for (const initial of ['detached', 'failed'] as const) it(`refreshes a ${initial} destination after Changes fixes it`, async () => {
  let fixed = false
  await mount('picked', store => {
    const original = store.transport.request.bind(store.transport)
    vi.spyOn(store.transport, 'request').mockImplementation((async (method: string, params: never) => {
      if (method === 'git/refs' && !fixed && initial === 'failed') throw new Error('Read failed')
      const result = await original(method as never, params)
      return method === 'git/refs' && !fixed ? {...result as object, branch:null} : result
    }) as typeof store.transport.request)
  })
  const decision = box.querySelector('[data-slot="comparison-decision"]')!
  const mergeButton = [...decision.querySelectorAll('button')].find(button => button.textContent?.startsWith('Merge A into'))
  expect(mergeButton?.disabled).toBe(true)
  expect(decision.querySelector('[data-part="decision-evidence"]')?.textContent).toContain(initial === 'failed' ? 'could not be read' : 'Choose a branch')
  fixed = true
  await click('Refresh merge destination')
  await click('Merge A into main')
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Merge into main')
})

it('refreshes the branch when a stale merge question closes', async () => {
  const {store} = await mount('picked')
  const original = store.transport.request.bind(store.transport)
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string, params: never) => {
    const result = await original(method as never, params)
    return method === 'git/refs' ? {...result as object, branch:'release'} : result
  }) as typeof store.transport.request)
  await click('Merge A into main')
  await confirmMerge()
  const cancel = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(one => one.textContent === 'Cancel')!
  await act(async () => cancel.click())
  await click('Merge A into release')
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Merge into release')
})
it('records a merge that landed, with where the person’s own edits are beside it', async () => {
  const note = 'Your own uncommitted changes conflicted on coming back. They are kept in stash@{0}.'
  const {store} = await mount('picked')
  const original = store.transport.request.bind(store.transport)
  vi.spyOn(store.transport, 'request').mockImplementation(((method: string, params: never) => method === 'git/merge'
    ? Promise.resolve({summary:`Merged A. ${note}`, conflicts:['src/client.ts'], merged:{branch:'main', commit:'c'.repeat(40), note}})
    : original(method as never, params)) as typeof store.transport.request)
  const answer = vi.spyOn(store, 'teamIntent')
  await click('Merge A into main')
  await confirmMerge()
  expect(JSON.parse(answer.mock.lastCall![5]!).comparisonMerge).toMatchObject({commit:'c'.repeat(40), note})
  expect(box.querySelector('[data-slot="comparison-summary"]')?.textContent).toContain(note)
  expect(box.textContent).toContain('A is in main')
})
it('leaves a conflicted merge awaiting the person without recording completion', async () => {
  const {store} = await mount('picked')
  const intent = vi.spyOn(store, 'teamIntent').mockResolvedValue()
  const original = store.transport.request.bind(store.transport)
  vi.spyOn(store.transport, 'request').mockImplementation(((method: string, params: never) => method === 'git/merge' ? Promise.resolve({summary:'Resolve the conflict', conflicts:['src/client.ts']}) : original(method as never, params)) as typeof store.transport.request)
  await click('Merge A into main')
  const dialog = document.querySelector('[role="dialog"]')!
  await act(async () => [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(one => one.textContent === 'Merge')!.click())
  expect(intent).not.toHaveBeenCalled()
  expect(box.querySelector('[data-slot="comparison-summary"]')).toBeNull()
})

it('refuses a merge if the destination changed after the decision appeared', async () => {
  const {store} = await mount('picked')
  const original = store.transport.request.bind(store.transport)
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: string, params: never) => {
    const result = await original(method as never, params)
    return method === 'git/refs' ? {...result as object, branch:'release'} : result
  }) as typeof store.transport.request)
  await click('Merge A into main')
  const dialog = document.querySelector('[role="dialog"]')!
  await act(async () => [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(one => one.textContent === 'Merge')!.click())
  expect(dialog.textContent).toContain('The destination branch changed')
  expect(request.mock.calls.some(([method]) => method === 'git/merge')).toBe(false)
  expect(box.querySelector('[data-slot="comparison-summary"]')).toBeNull()
})

it('keeps the question open when recording a completed merge fails', async () => {
  const {store} = await mount('picked')
  vi.spyOn(store, 'teamIntent').mockRejectedValue(new Error('The answer could not be saved'))
  await click('Merge A into main')
  const dialog = document.querySelector('[role="dialog"]')!
  await act(async () => [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(one => one.textContent === 'Merge')!.click())
  expect(dialog.textContent).toContain('The answer could not be saved')
  expect(box.querySelector('[data-slot="comparison-summary"]')).toBeNull()
})


it('accepts the picked answer from the comparison shelf without opening a merge', async () => {
  const { store, decide } = await mount('accept')
  const request = vi.spyOn(store.transport, 'request')
  const decision = box.querySelector('[data-slot="comparison-decision"]')!
  expect(decision.textContent).toContain('Attempt A made no changes.')
  expect(decision.textContent).not.toContain('Merge A')
  expect(decision.textContent).not.toContain('Compare changes')
  await click('Accept')
  expect(decide).toHaveBeenCalledWith('run-comparison', 6, 'candidate-1', 'accepted')
  expect(box.querySelector('[data-slot="comparison-decision"]')?.textContent).toContain('Answer accepted')
  expect(request.mock.calls.every(([method]) => method !== 'git/merge')).toBe(true)
  expect(document.querySelector('[role="dialog"]')).toBeNull()
})


it('keeps a changed alternative from the shelf when the judge picked an unchanged answer', async () => {
  const { decide } = await mount('accept-mixed')
  expect(box.textContent).toContain('Accept the picked answer')
  await click('Keep B instead')
  await click('Merge B into main')
  await confirmMerge()
  expect(decide).toHaveBeenCalledWith('run-comparison', 6, 'candidate-2', 'merged', 'main', true)
  expect(box.textContent).toContain('B is in main')
})

it('keeps and records a different unchanged attempt from the shelf', async () => {
  const { decide } = await mount('accept')
  await click('Keep B instead')
  expect(box.textContent).toContain('Attempt B made no changes.')
  await click('Accept')
  expect(decide).toHaveBeenCalledWith('run-comparison', 6, 'candidate-2', 'accepted')
  expect(box.textContent).toContain('Attempt B made no changes.')
})

it('opens the Inbox picker with the judge’s attempt selected and accepts a different unchanged attempt', async () => {
  const { store, decide } = await mount('accept')
  await act(async () => store.openTeamDecision(PREVIEW_ROOM, 6))
  const dialog = document.querySelector('[role="dialog"]')!
  expect(dialog.getAttribute('aria-label')).toBe('Choose an attempt')
  const [first, second] = dialog.querySelectorAll<HTMLButtonElement>('[role="radio"]')
  expect(first?.textContent).toContain('No changes')
  expect(first?.getAttribute('aria-checked')).toBe('true')
  await act(async () => second!.click())
  const accept = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(one => one.textContent === 'Accept')!
  await act(async () => accept.click())
  expect(decide).toHaveBeenCalledWith('run-comparison', 6, 'candidate-2', 'accepted')
})

it('offers Merge in the Inbox after choosing the changed alternative', async () => {
  const { store, decide } = await mount('accept-mixed')
  await act(async () => store.openTeamDecision(PREVIEW_ROOM, 6))
  const picker = document.querySelector('[role="dialog"]')!
  const alternative = [...picker.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(one => one.textContent?.includes('Attempt B'))!
  expect(alternative.textContent).not.toContain('No changes')
  await act(async () => alternative.click())
  const merge = [...picker.querySelectorAll<HTMLButtonElement>('button')].find(one => one.textContent === 'Merge Attempt B into main…')!
  await act(async () => merge.click())
  await confirmMerge()
  expect(decide).toHaveBeenCalledWith('run-comparison', 6, 'candidate-2', 'merged', 'main', true)
})
