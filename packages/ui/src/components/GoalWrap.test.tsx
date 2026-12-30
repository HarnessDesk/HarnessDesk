import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { GoalView, WrapChoices, WrapPreview } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppStore } from '../state/store'
import { choicesOf, GoalWrap } from './GoalWrap'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let container: HTMLDivElement; let root: Root
beforeEach(() => { container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container) })
afterEach(() => { act(() => root.unmount()); container.remove() })

const snapshot = emptySnapshot()
const view = {
  goal: { id: 'g1', root: '/repo', cwd: '/repo', sentence: 'Ship', state: 'open', revision: 1, checkout: 'shared', dependsOn: [], origin: { kind: 'person' }, createdAt: 1, updatedAt: 2, receipt: null },
  activity: 'ready-to-wrap', waitingOn: [], members: [],
  board: { id: 'g1', name: 'Ship', root: '/repo', updatedAt: 2, members: [], messaging: true, intents: [
    { id: 1, title: 'Done', state: 'done', files: [], dependsOn: [], updatedAt: 1 },
    { id: 2, title: 'Open', state: 'open', files: [], dependsOn: [], updatedAt: 1 },
  ], channel: [] },
  receipt: null, problem: null,
} as unknown as GoalView
const type = (field: HTMLTextAreaElement | HTMLInputElement, value: string): void => {
  const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(field, value)
  field.dispatchEvent(new Event('input', { bubbles: true }))
}

const finishCard = (id: number, title: string): void => {
  const select = document.querySelector<HTMLSelectElement>(`[aria-label="Disposition for #${id} · ${title}"]`)!
  act(() => { select.value = 'finished'; select.dispatchEvent(new Event('change', { bubbles: true })) })
  const reason = document.querySelector<HTMLInputElement>(`[aria-label="Reason for marking ${title} finished"]`)!
  act(() => type(reason, 'Checked the result'))
}

it.each(['open', 'claimed', 'blocked', 'abandoned'] as const)('records why a card in state %s can be marked finished', async (state) => {
  const live = { ...view, board: { ...view.board, intents: view.board.intents.map(card => card.id === 2 ? { ...card, state } : card) } }
  const previewGoalWrap = vi.fn(() => new Promise<WrapPreview>(() => {}))
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, previewGoalWrap } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><GoalWrap view={live} onClose={vi.fn()} /></StoreProvider>))
  act(() => type(document.querySelector<HTMLTextAreaElement>('[aria-label="What finished"]')!, 'Reviewed both cards'))
  const second = document.querySelector<HTMLSelectElement>('[aria-label="Disposition for #2 · Open"]')!
  act(() => { second.value = 'finished'; second.dispatchEvent(new Event('change', { bubbles: true })) })
  const review = [...document.querySelectorAll('button')].find(one => one.textContent === 'Review receipt')!
  expect(review.disabled).toBe(true)
  expect(document.body.textContent).toContain('Still needs a reason: #2.')
  const reason = document.querySelector<HTMLInputElement>('[aria-label="Reason for marking Open finished"]')!
  act(() => type(reason, '   '))
  expect(review.disabled).toBe(true)
  act(() => type(reason, '  Checked both answers  '))
  expect(document.body.textContent).not.toContain('Still needs')
  act(() => review.click())
  expect(previewGoalWrap).toHaveBeenCalledWith('g1', { summary: 'Reviewed both cards', cards: [
    { id: 1, resolution: 'finished', reason: null },
    { id: 2, resolution: 'finished', reason: 'Checked both answers' },
  ] })
})

it('restores separate reasons when a card is reconsidered or temporarily unselected', () => {
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><GoalWrap view={view} onClose={vi.fn()} /></StoreProvider>))
  const disposition = document.querySelector<HTMLSelectElement>('[aria-label="Disposition for #2 · Open"]')!
  const choose = (value: string) => act(() => { disposition.value = value; disposition.dispatchEvent(new Event('change', { bubbles: true })) })
  const reason = () => document.querySelector<HTMLInputElement>('[aria-label^="Reason for"]')!
  choose('dropped')
  act(() => type(reason(), 'Deferred to the next release'))
  choose('finished')
  expect(reason().value).toBe('')
  act(() => type(reason(), 'Checked the completed work'))
  choose('')
  choose('dropped')
  expect(reason().value).toBe('Deferred to the next release')
  choose('finished')
  expect(reason().value).toBe('Checked the completed work')
})

it('keeps preview and final wrap as separate decisions and invalidates an edited preview', async () => {
  expect(choicesOf({ summary: '', cards: new Map() }, [])).toBeNull()
  const preview = { stamp: 's1', receipt: { version: 1, goal: 'g1', sentence: 'Ship', summary: 'Finished', cards: [{ id: 1, resolution: 'finished', reason: null }, { id: 2, resolution: 'dropped', reason: 'No longer needed' }], seats: [], evidence: [], answers: [], lanes: [], revisions: [], citations: [], gaps: [] } } as WrapPreview
  let completePreview!: () => void
  let sequence = 0
  const store = {
    subscribe: () => () => {}, getSnapshot: () => snapshot,
    previewGoalWrap: vi.fn((_goal: string, choices: WrapChoices) => new Promise<WrapPreview>(resolve => {
      completePreview = () => resolve({ stamp: `s${++sequence}`, receipt: { ...preview.receipt, summary: choices.summary } })
    })), wrapGoal: vi.fn(async () => ({ ...preview.receipt, id: 'r1', wrappedAt: 3 })),
  } as unknown as AppStore
  const close = vi.fn()
  act(() => root.render(<StoreProvider store={store}><GoalWrap view={view} onClose={close} /></StoreProvider>))
  const summary = document.querySelector<HTMLTextAreaElement>('[aria-label="What finished"]')!
  act(() => type(summary, 'Finished'))
  const selects = [...document.querySelectorAll<HTMLSelectElement>('select')]
  act(() => { selects[1]!.value = 'dropped'; selects[1]!.dispatchEvent(new Event('change', { bubbles: true })) })
  const reason = document.querySelector<HTMLInputElement>('[aria-label="Reason for dropping Open"]')!
  act(() => type(reason, 'No longer needed'))
  act(() => [...document.querySelectorAll('button')].find((one) => one.textContent === 'Review receipt')!.click())
  expect([summary, reason, ...selects].every(control => control.disabled)).toBe(true)
  await act(async () => completePreview())
  expect(store.previewGoalWrap).toHaveBeenCalledTimes(1)
  expect(store.wrapGoal).not.toHaveBeenCalled()
  expect(document.querySelector('[data-slot="goal-receipt"]')).not.toBeNull()
  expect(document.querySelector('[aria-label="What finished"]')).toBeNull()
  act(() => [...document.querySelectorAll('button')].find((one) => one.textContent === 'Edit')!.click())
  expect(document.querySelector('[data-slot="goal-receipt"]')).toBeNull()
  act(() => type(document.querySelector<HTMLTextAreaElement>('[aria-label="What finished"]')!, 'Reviewed again'))
  act(() => [...document.querySelectorAll('button')].find(one => one.textContent === 'Review receipt')!.click())
  await act(async () => completePreview())
  expect(document.querySelector('[data-slot="goal-receipt"]')?.textContent).toContain('Reviewed again')
  await act(async () => [...document.querySelectorAll('button')].find(one => one.textContent === 'Wrap Team')!.click())
  expect(store.wrapGoal).toHaveBeenCalledWith('g1', 's2', { summary: 'Reviewed again', cards: preview.receipt.cards })
  expect(close).toHaveBeenCalledTimes(1)
})

it('sends one final commit and preserves the draft on a stale stamp refusal', async () => {
  const preview = { stamp: 'old', receipt: { version: 1, goal: 'g1', sentence: 'Ship', summary: 'Finished', cards: [{ id: 1, resolution: 'finished', reason: null }, { id: 2, resolution: 'finished', reason: 'Checked the result' }], seats: [], evidence: [], answers: [], lanes: [], revisions: [], citations: [], gaps: [] } } as WrapPreview
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, previewGoalWrap: vi.fn(async () => preview), wrapGoal: vi.fn(async () => { throw new Error('This Goal changed while you reviewed its receipt.') }) } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><GoalWrap view={view} onClose={vi.fn()} /></StoreProvider>))
  const summary = document.querySelector<HTMLTextAreaElement>('[aria-label="What finished"]')!
  act(() => type(summary, 'Finished'))
  finishCard(2, 'Open')
  act(() => [...document.querySelectorAll('button')].find((one) => one.textContent === 'Review receipt')!.click())
  await act(async () => {})
  const wrap = [...document.querySelectorAll<HTMLButtonElement>('button')].find((one) => one.textContent === 'Wrap Team')!
  act(() => { wrap.click(); wrap.click() })
  await act(async () => {})
  expect(store.wrapGoal).toHaveBeenCalledTimes(1)
  expect(document.body.textContent).toContain('changed while you reviewed')
  expect(document.querySelector<HTMLTextAreaElement>('[aria-label="What finished"]')?.value).toBe('Finished')
})

it('submits the reviewed choices and asks for a reason if a finished card reopens during review', async () => {
  const done = { ...view, board: { ...view.board, intents: view.board.intents.map(card => ({ ...card, state: 'done' as const })) } }
  const preview = { stamp: 'old', receipt: { version: 1, goal: 'g1', sentence: 'Ship', summary: 'Finished', cards: [], seats: [], evidence: [], answers: [], lanes: [], revisions: [], citations: [], gaps: [] } } as WrapPreview
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, previewGoalWrap: vi.fn(async () => preview),
    wrapGoal: vi.fn(async () => { throw new Error('This Goal changed while you reviewed its receipt.') }) } as unknown as AppStore
  const show = (current: GoalView) => act(() => root.render(<StoreProvider store={store}><GoalWrap view={current} onClose={vi.fn()} /></StoreProvider>))
  show(done)
  act(() => type(document.querySelector<HTMLTextAreaElement>('[aria-label="What finished"]')!, 'Finished'))
  const button = (text: string) => [...document.querySelectorAll('button')].find(one => one.textContent === text)!
  await act(async () => button('Review receipt').click())
  show(view)
  await act(async () => button('Wrap Team').click())
  expect(store.wrapGoal).toHaveBeenCalledWith('g1', 'old', { summary: 'Finished', cards: [
    { id: 1, resolution: 'finished', reason: null }, { id: 2, resolution: 'finished', reason: null },
  ] })
  expect(document.body.textContent).toContain('changed while you reviewed')
  expect(button('Review receipt').disabled).toBe(true)
})

/*
 * A Run that ends wraps its Team too, even under a person who has the receipt
 * open for review. Wrapping a Team that is wrapped is not a decision left to
 * make, so the question stays on screen and says so (#1317, round 1).
 */
it('stops offering to wrap a Goal that is wrapped while its receipt is under review', async () => {
  const preview = { stamp: 's1', receipt: { version: 1, goal: 'g1', sentence: 'Ship', summary: 'Finished', cards: [{ id: 1, resolution: 'finished', reason: null }, { id: 2, resolution: 'finished', reason: 'Checked the result' }], seats: [], evidence: [], answers: [], lanes: [], revisions: [], citations: [], gaps: [] } } as WrapPreview
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, previewGoalWrap: vi.fn(async () => preview), wrapGoal: vi.fn(async () => ({ ...preview.receipt, id: 'r1', wrappedAt: 3 })) } as unknown as AppStore
  const close = vi.fn()
  act(() => root.render(<StoreProvider store={store}><GoalWrap view={view} onClose={close} /></StoreProvider>))
  act(() => type(document.querySelector<HTMLTextAreaElement>('[aria-label="What finished"]')!, 'Finished'))
  finishCard(2, 'Open')
  act(() => [...document.querySelectorAll('button')].find((one) => one.textContent === 'Review receipt')!.click())
  await act(async () => {})
  const wrap = (): HTMLButtonElement => [...document.querySelectorAll<HTMLButtonElement>('button')].find((one) => one.textContent === 'Wrap Team')!
  expect(wrap().disabled).toBe(false)
  expect(document.body.textContent).not.toContain('This Team is wrapped')

  const wrapped = { ...view, goal: { ...view.goal, state: 'wrapped' } } as unknown as GoalView
  act(() => root.render(<StoreProvider store={store}><GoalWrap view={wrapped} onClose={close} /></StoreProvider>))

  expect(wrap().disabled).toBe(true)
  expect(wrap().title).toBe('This Team is wrapped')
  expect(document.body.textContent).toContain('This Team is wrapped')
  await act(async () => { wrap().click() })
  expect(store.wrapGoal).not.toHaveBeenCalled()
  expect(close).not.toHaveBeenCalled()
})

/*
 * The host says a Team is wrapped a moment before it answers the request that
 * wrapped it. That is this dialog's own question being answered, so it must
 * not tell the person who just pressed Wrap Goal that the Team is wrapped.
 */
it('does not announce the wrap it is itself in the middle of making', async () => {
  const preview = { stamp: 's1', receipt: { version: 1, goal: 'g1', sentence: 'Ship', summary: 'Finished', cards: [{ id: 1, resolution: 'finished', reason: null }, { id: 2, resolution: 'finished', reason: 'Checked the result' }], seats: [], evidence: [], answers: [], lanes: [], revisions: [], citations: [], gaps: [] } } as WrapPreview
  let answer: () => void = () => {}
  const wrapGoal = vi.fn(() => new Promise<never>((resolve) => { answer = () => resolve(undefined as never) }))
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, previewGoalWrap: vi.fn(async () => preview), wrapGoal } as unknown as AppStore
  const close = vi.fn()
  act(() => root.render(<StoreProvider store={store}><GoalWrap view={view} onClose={close} /></StoreProvider>))
  act(() => type(document.querySelector<HTMLTextAreaElement>('[aria-label="What finished"]')!, 'Finished'))
  finishCard(2, 'Open')
  act(() => [...document.querySelectorAll('button')].find((one) => one.textContent === 'Review receipt')!.click())
  await act(async () => {})
  await act(async () => { [...document.querySelectorAll<HTMLButtonElement>('button')].find((one) => one.textContent === 'Wrap Team')!.click() })
  expect(wrapGoal).toHaveBeenCalledTimes(1)

  const wrapped = { ...view, goal: { ...view.goal, state: 'wrapped' } } as unknown as GoalView
  act(() => root.render(<StoreProvider store={store}><GoalWrap view={wrapped} onClose={close} /></StoreProvider>))
  expect(document.body.textContent).not.toContain('This Team is wrapped')

  await act(async () => { answer() })
  expect(close).toHaveBeenCalledTimes(1)
})

/*
 * A card added to the Goal while its wrap dialog is open — the wrap is then
 * refused as unreviewed — joins the dialog as one more card to choose for,
 * rather than breaking it, and no receipt can be reviewed until it is chosen.
 */
it('a card added while the dialog is open is one more to choose for, never a crash', async () => {
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, previewGoalWrap: vi.fn(), wrapGoal: vi.fn() } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><GoalWrap view={view} onClose={vi.fn()} /></StoreProvider>))
  act(() => type(document.querySelector<HTMLTextAreaElement>('[aria-label="What finished"]')!, 'Finished'))
  finishCard(2, 'Open')
  const grown = { ...view, board: { ...view.board, intents: [...view.board.intents, { id: 3, title: 'Added later', state: 'open', files: [], dependsOn: [], updatedAt: 3 }] } } as unknown as GoalView
  act(() => root.render(<StoreProvider store={store}><GoalWrap view={grown} onClose={vi.fn()} /></StoreProvider>))
  expect(document.querySelector('[aria-label="Disposition for #3 · Added later"]')).not.toBeNull()
  const review = () => [...document.querySelectorAll('button')].find((one) => one.textContent === 'Review receipt') as HTMLButtonElement
  expect(review().disabled).toBe(true)
  expect(document.body.textContent).toContain('Still to choose: #3.')
  finishCard(3, 'Added later')
  expect(review().disabled).toBe(false)
})

it('names the Team in its wrap question', () => {
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><GoalWrap view={view} onClose={vi.fn()} /></StoreProvider>))
  expect(document.body.textContent).toContain('Wrap this Team')
  expect(document.body.textContent).not.toContain('Wrap this Goal')
})

it('prefills an editable summary and Not kept disposition from the run, distinguishing identical titles', async () => {
  const { teamWordsFixture } = await import('../preview/team-words-fixture')
  const { view, store } = teamWordsFixture()
  act(() => root.render(<StoreProvider store={store}><GoalWrap view={view} onClose={vi.fn()} /></StoreProvider>))
  const summary = document.querySelector<HTMLTextAreaElement>('[aria-label="What finished"]')!
  expect(summary.value).toContain('#1 · Improve the session store — Kept')
  expect(summary.value).toContain('#2 · Improve the session store — Not kept')
  const selects = [...document.querySelectorAll<HTMLSelectElement>('select')]
  expect(selects[1]!.value).toBe('dropped')
  expect(selects[1]!.selectedOptions[0]?.textContent).toBe('Not kept')
  const reason = document.querySelector<HTMLInputElement>('[aria-label="Reason for not keeping Improve the session store"]')!
  expect(reason.placeholder).toBe('Why was this attempt not kept?')
  expect(selects[0]!.getAttribute('aria-label')).not.toBe(selects[1]!.getAttribute('aria-label'))
  act(() => type(summary, 'My own summary'))
  expect(summary.value).toBe('My own summary')
  expect([...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Review receipt')!.disabled).toBe(false)
})

it('keeps an edited summary while late run evidence fills untouched dispositions', async () => {
  const { teamWordsFixture } = await import('../preview/team-words-fixture')
  const { view, store, input } = teamWordsFixture()
  store.patch({ boardEvidence: new Map() })
  act(() => root.render(<StoreProvider store={store}><GoalWrap view={view} onClose={vi.fn()} /></StoreProvider>))
  const summary = document.querySelector<HTMLTextAreaElement>('[aria-label="What finished"]')!
  act(() => type(summary, 'My own summary'))
  act(() => store.patch({ boardEvidence: new Map([[view.board.id, input.evidence!]]) }))
  expect(summary.value).toBe('My own summary')
  expect([...document.querySelectorAll<HTMLSelectElement>('select')][1]!.value).toBe('dropped')
})

it('prefills the person’s alternate merge and keeps edits when that receipt arrives late', async () => {
  const { teamWordsRepairFixture } = await import('../preview/team-words-repairs-fixture')
  const { view, store } = teamWordsRepairFixture()
  const beforeMerge = { ...view, board: { ...view.board, intents: view.board.intents.map(card => card.id === 6
    ? { ...card, state: 'open' as const, outcome: null, handoff: null } : card) } }
  const show = (next: GoalView) => act(() => root.render(<StoreProvider store={store}><GoalWrap view={next} onClose={vi.fn()} /></StoreProvider>))
  show(beforeMerge)
  const summary = document.querySelector<HTMLTextAreaElement>('[aria-label="What finished"]')!
  const disposition = (id: number) => document.querySelector<HTMLSelectElement>(`[aria-label="Disposition for #${id} · Improve the session store"]`)!
  expect(disposition(2).value).toBe('dropped')
  act(() => type(summary, 'My own summary'))
  show(view)
  expect(summary.value).toBe('My own summary')
  expect(disposition(1).value).toBe('dropped')
  expect(disposition(2).value).toBe('finished')
})

it('answers for every undecided card with one choice and one reason, and leaves the others alone', async () => {
  const intents = [1, 2, 3, 4].map(id => ({ id, title: `Card ${id}`, state: id === 1 ? 'done' : 'open', files: [], dependsOn: [], updatedAt: 1 }))
  const live = { ...view, board: { ...view.board, intents } } as unknown as GoalView
  const previewGoalWrap = vi.fn(() => new Promise<WrapPreview>(() => {}))
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, previewGoalWrap } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><GoalWrap view={live} onClose={vi.fn()} /></StoreProvider>))
  act(() => type(document.querySelector<HTMLTextAreaElement>('[aria-label="What finished"]')!, 'Stopped early'))
  // What is missing stands beside the button it keeps grey.
  const review = [...document.querySelectorAll('button')].find(one => one.textContent === 'Review receipt')!
  expect(review.closest('[data-slot="dialog-footer"]')?.textContent).toContain('Still to choose: #2, #3, #4.')
  const choose = (label: string, value: string) => { const select = document.querySelector<HTMLSelectElement>(`[aria-label="${label}"]`)!; act(() => { select.value = value; select.dispatchEvent(new Event('change', { bubbles: true })) }); return select }
  const all = choose('Disposition for 3 cards', 'dropped')
  expect([1, 2, 3, 4].map(id => document.querySelector<HTMLSelectElement>(`[aria-label="Disposition for #${id} · Card ${id}"]`)!.value)).toEqual(['finished', 'dropped', 'dropped', 'dropped'])
  act(() => type(document.querySelector<HTMLInputElement>('[aria-label="Reason for 3 cards"]')!, 'Not needed any more'))
  expect(review.disabled).toBe(false)
  // One card changed by itself: the shared row says that they no longer agree.
  choose('Disposition for #3 · Card 3', 'finished')
  expect(all.value).toBe('')
  act(() => type(document.querySelector<HTMLInputElement>('[aria-label="Reason for marking Card 3 finished"]')!, 'Read it'))
  act(() => review.click())
  expect(previewGoalWrap).toHaveBeenCalledWith('g1', { summary: 'Stopped early', cards: [
    { id: 1, resolution: 'finished', reason: null },
    { id: 2, resolution: 'dropped', reason: 'Not needed any more' },
    { id: 3, resolution: 'finished', reason: 'Read it' },
    { id: 4, resolution: 'dropped', reason: 'Not needed any more' },
  ] })
})

it('counts the cards still to choose where their numbers would not fit beside the buttons', () => {
  const intents = Array.from({ length: 7 }, (_, index) => ({ id: index + 1, title: `Card ${index + 1}`, state: 'open', files: [], dependsOn: [], updatedAt: 1 }))
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><GoalWrap view={{ ...view, board: { ...view.board, intents } } as unknown as GoalView} onClose={vi.fn()} /></StoreProvider>))
  act(() => type(document.querySelector<HTMLTextAreaElement>('[aria-label="What finished"]')!, 'Stopped early'))
  expect(document.querySelector('[data-slot="dialog-footer"]')?.textContent).toContain('Still to choose: 7 cards.')
})

it('says a refused wrap above the question, where the person is', async () => {
  const done = { ...view, board: { ...view.board, intents: view.board.intents.map(card => ({ ...card, state: 'done' as const })) } }
  const preview = { stamp: 'old', receipt: { version: 1, goal: 'g1', sentence: 'Ship', summary: 'Finished', cards: [], seats: [], evidence: [], answers: [], lanes: [], revisions: [], citations: [], gaps: [] } } as WrapPreview
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, previewGoalWrap: vi.fn(async () => preview),
    wrapGoal: vi.fn(async () => { throw new Error('This Goal changed while you reviewed its receipt.') }) } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><GoalWrap view={done} onClose={vi.fn()} /></StoreProvider>))
  const press = async (name: string) => { act(() => [...document.querySelectorAll('button')].find(one => one.textContent === name)!.click()); await act(async () => {}) }
  act(() => type(document.querySelector<HTMLTextAreaElement>('[aria-label="What finished"]')!, 'Finished'))
  await press('Review receipt'); await press('Wrap Team')
  const said = [...document.querySelectorAll('[role="dialog"] *')].find(one => one.children.length === 0 && one.textContent?.includes('changed while you reviewed'))!
  expect(said.compareDocumentPosition(document.querySelector('[aria-label="What finished"]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})

it('says how many branches go before the press, and keeps the dialog’s own gaps', async () => {
  const show = async (branchesGo?: number): Promise<string> => {
    const preview = { stamp: 's1', ...(branchesGo === undefined ? {} : { branchesGo }), receipt: { version: 1, goal: 'g1', sentence: 'Ship', summary: 'Finished', cards: [{ id: 1, resolution: 'finished', reason: null }], seats: [], evidence: [], answers: [], lanes: [], revisions: [], citations: [], gaps: ['One'], kept: [] } } as WrapPreview
    const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, previewGoalWrap: vi.fn(async () => preview), wrapGoal: vi.fn() } as unknown as AppStore
    act(() => root.render(<StoreProvider key={String(branchesGo)} store={store}><GoalWrap view={view} onClose={vi.fn()} /></StoreProvider>))
    act(() => type(document.querySelector<HTMLTextAreaElement>('[aria-label="What finished"]')!, 'Finished'))
    finishCard(2, 'Open')
    await act(async () => [...document.querySelectorAll('button')].find(one => one.textContent === 'Review receipt')!.click())
    return document.querySelector('[data-slot="dialog-footer"]')!.textContent!
  }
  expect(await show(2)).toContain('2 merged branches are deleted with it.')
  expect(await show(1)).toContain('1 merged branch is deleted with it.')
  expect(await show(0)).not.toContain('deleted')
  expect(await show()).not.toContain('deleted')
  // Its headings stand in the dialog's own stack, which spaces them; a wrapper of its own would take them out of it.
  for (const name of ['Work', 'Gaps']) {
    const head = [...document.querySelectorAll('[data-slot="goal-receipt"] *')].find(one => one.children.length === 0 && one.textContent === name)!
    expect(head.closest('[data-slot="form-stack"]')?.contains(head)).toBe(true)
    expect([...head.closest('[data-slot="form-stack"]')!.children].some(child => child.contains(head) && !child.textContent!.includes('One'))).toBe(true)
  }
})

/* Both steps read or change the project and take seconds: a grey button with its old words reads as a dead one. */
it('says on the button that it reads the receipt, and then that it wraps', async () => {
  const preview = { stamp: 's1', receipt: { version: 1, goal: 'g1', sentence: 'Ship', summary: 'Finished', cards: [], seats: [], evidence: [], answers: [], lanes: [], revisions: [], citations: [], gaps: [] } } as WrapPreview
  let read!: () => void, refuse!: () => void
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot,
    previewGoalWrap: vi.fn(() => new Promise<WrapPreview>(resolve => { read = () => resolve(preview) })),
    wrapGoal: vi.fn(() => new Promise<never>((_resolve, reject) => { refuse = () => reject(new Error('Stop the running work first.')) })) } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><GoalWrap view={view} onClose={vi.fn()} /></StoreProvider>))
  const button = (text: string) => [...document.querySelectorAll('button')].find(one => one.textContent === text)
  act(() => type(document.querySelector<HTMLTextAreaElement>('[aria-label="What finished"]')!, 'Finished'))
  finishCard(2, 'Open')
  act(() => button('Review receipt')!.click())
  expect(button('Reading receipt…')?.disabled).toBe(true)
  expect(button('Review receipt')).toBeUndefined()
  await act(async () => read())
  act(() => button('Wrap Team')!.click())
  expect(button('Wrapping…')?.disabled).toBe(true)
  expect(button('Wrap Team')).toBeUndefined()
  await act(async () => refuse())
  expect(document.body.textContent).toContain('Stop the running work first.')
  expect(button('Review receipt')?.disabled).toBe(false)
})
