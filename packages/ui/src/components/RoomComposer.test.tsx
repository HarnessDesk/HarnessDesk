import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { sessionKey, type SessionKey, type TeamMessage, type TeamPeerInfo } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { dismissOverlays, escapeSurface } from '../lib/overlays'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { STOP_SETTLE_MS } from '../lib/use-composer-rest'
import { RoomComposer, type RoomComposerDraft, type RoomComposerHandle, type RoomMember } from './RoomComposer'

/**
 * The room's composer.
 *
 * Five claims, and each of them is something the box used to get wrong:
 *
 *   - `@` addresses a member rather than opening a file picker, and the token
 *     it matched leaves the text — a chip is the audience, not a word in the
 *     sentence;
 *   - two recipients is one hand-out and not two posts, because two posts are
 *     two board writes and two rows for one thing the person did once;
 *   - a recipient mid-turn is said *before* the send, on the coin, because
 *     the host is going to queue it and the row saying so arrives afterwards;
 *   - board-only stops the agents, not the person — this box disabled itself
 *     over a switch that never applied to it;
 *   - the audience survives the message, because a room conversation is a run
 *     of lines to the same people far more often than it is one line to one.
 */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const ROOM = 'room-1'
/** One snapshot object for every rig — see the note in `rig`. */
const snapshot = emptySnapshot()

const peer = (
  runtime: string,
  id: string,
  nickname: string,
  extra: Partial<TeamPeerInfo> = {},
): TeamPeerInfo =>
  ({
    runtime,
    sessionId: id,
    title: null,
    agent: 'Codex',
    busy: false,
    nickname,
    // Open, unless a test says otherwise: a member that is not open still
    // takes the message, and the composer says so before the press.
    here: true,
    ...extra,
  }) as TeamPeerInfo

const member = (one: TeamPeerInfo, extra: Partial<RoomMember> = {}): RoomMember => ({
  key: sessionKey(one.runtime, one.sessionId as never),
  peer: one,
  brand: null,
  busy: one.busy,
  canUseBoard: true,
  title: one.title,
  ...extra,
})

const OPUS = member(peer('claude', 'k1', 'Opus', { title: 'Review the diff' }))
const GPT = member(peer('codex', 'c1', 'GPT'))
const GEMINI = member(peer('cursor', 'g1', 'Gemini'))

/* One snapshot object for every rig. `useSyncExternalStore` compares identity,
   so a getter that mints a fresh snapshot re-renders forever — the same trap
   the room pane keeps `NO_ENTRIES` for. */
const rig = (members: readonly RoomMember[] | null = [OPUS, GPT, GEMINI], messaging = true, defaultAudience?: readonly SessionKey[], view: AppSnapshot = snapshot, tileLabels?: ReadonlyMap<SessionKey, string>, messagingControl: { onMessaging?: () => Promise<void>; reason?: string } = {}) => {
  const store = {
    subscribe: () => () => {},
    getSnapshot: (): AppSnapshot => view,
    teamPost: vi.fn().mockResolvedValue(undefined),
    teamHandout: vi.fn().mockResolvedValue({ batch: 'b1', delivered: 2, queued: 0, refused: 0 }),
    interrupt: vi.fn().mockResolvedValue(undefined),
  } as unknown as AppStore
  const trouble = vi.fn()
  const posted = vi.fn()
  const onMessaging = messagingControl.onMessaging ?? vi.fn().mockResolvedValue(undefined)
  const render = (nextMessaging = messaging) => act(() => {
    root.render(
      <StoreProvider store={store}>
        <RoomComposer
          room={ROOM}
          members={members}
          messaging={nextMessaging}
          onMessaging={onMessaging}
          messagingReason={messagingControl.reason}
          defaultAudience={defaultAudience}
          tileLabels={tileLabels}
          onTrouble={trouble}
          onPosted={posted}
        />
      </StoreProvider>,
    )
  })
  render()
  return { store, trouble, posted, onMessaging, render }
}

const box = (): HTMLTextAreaElement => container.querySelector('textarea') as HTMLTextAreaElement

it.each(['forward', 'backward'] as const)('keeps the %s draft selection when Chat returns from a source session', direction => {
  const { store } = rig()
  let draft: RoomComposerDraft = { text: 'Keep this draft', to: [] }
  const show = (visible: boolean) => act(() => root.render(<StoreProvider store={store}>{visible && <RoomComposer
    room={ROOM} members={[OPUS, GPT]} messaging onMessaging={async () => {}} onTrouble={() => {}} onPosted={() => {}}
    draftState={{ value: draft, onChange: next => { draft = typeof next === 'function' ? next(draft) : next } }}
  />}</StoreProvider>))
  show(true)
  const original = box()
  act(() => original.focus())
  original.setSelectionRange(5, 9, direction)
  act(() => original.blur())
  show(false)
  show(true)
  const returned = box()
  expect(returned).not.toBe(original)
  expect(document.activeElement).not.toBe(returned)
  expect(returned.value).toBe('Keep this draft')
  expect([returned.selectionStart, returned.selectionEnd, returned.selectionDirection]).toEqual([5, 9, direction])
  act(() => returned.focus())
  expect([returned.selectionStart, returned.selectionEnd, returned.selectionDirection]).toEqual([5, 9, direction])
})

it('clamps a kept selection when the draft text has become shorter', () => {
  const { store } = rig()
  act(() => root.render(null))
  act(() => root.render(<StoreProvider store={store}><RoomComposer
    room={ROOM} members={[OPUS, GPT]} messaging onMessaging={async () => {}} onTrouble={() => {}} onPosted={() => {}}
    draftState={{ value: { text: 'Short', to: [], selection: { start: 9, end: 17, direction: 'backward' } }, onChange: () => {} }}
  /></StoreProvider>))
  expect(box().value).toBe('Short')
  expect([box().selectionStart, box().selectionEnd, box().selectionDirection]).toEqual([5, 5, 'backward'])
  expect(document.activeElement).not.toBe(box())
})

/* React tracks the value setter, so assigning `.value` and firing `input` is a
   change React never hears. This goes through the prototype's setter, which is
   what a keystroke does.
   
   It throws rather than optional-chaining past a missing descriptor. `?.set?.`
   reads as caution and is the opposite: if jsdom ever stopped defining it,
   every test in this file would type nothing into an empty box and pass. A
   test rig may fail; it may not quietly stop testing. */
const setValue = (node: HTMLTextAreaElement, text: string): void => {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
  if (!setter) throw new Error('no value setter on HTMLTextAreaElement — typing would be a no-op')
  setter.call(node, text)
}

const type = (text: string): void => {
  const node = box()
  setValue(node, text)
  node.dispatchEvent(new Event('input', { bubbles: true }))
}

const press = (key: string, init: KeyboardEventInit & { isComposing?: boolean } = {}): void => {
  /* `isComposing` is on the event and not in jsdom's init, so it is defined on
     the instance — which is what React reads through `nativeEvent`. */
  const { isComposing, ...rest } = init
  const event = new KeyboardEvent('keydown', { key, bubbles: true, ...rest })
  if (isComposing) Object.defineProperty(event, 'isComposing', { value: true })
  box().dispatchEvent(event)
}

const send = (): HTMLButtonElement =>
  container.querySelector('[data-slot="composer-send"]') as HTMLButtonElement

const chips = (): readonly string[] =>
  [...container.querySelectorAll('[data-slot="composer-chip"]')].map(
    (one) => one.textContent?.replace(/\s+/g, ' ').trim() ?? '',
  )

const menu = (): HTMLElement | null => document.body.querySelector('[role="listbox"]')

/* The audience anchor and the menu it opens. The menu is portalled to the body
   — a fixed panel inside an overflowing pane is a panel with a scrollbar — so
   it is looked for there rather than in the composer. */
const anchor = (): HTMLButtonElement =>
  container.querySelector(
    '[data-slot="composer-tools"] button[aria-haspopup="dialog"]',
  ) as HTMLButtonElement

const audienceMenu = (): HTMLElement | null => document.body.querySelector('[role="menu"]')

const audienceRow = (text: string): HTMLButtonElement => {
  const found = [...(audienceMenu()?.querySelectorAll('button') ?? [])].find((one) =>
    one.textContent?.includes(text),
  )
  if (!found) throw new Error(`no audience row containing ${text}`)
  return found as HTMLButtonElement
}

const options = (): readonly string[] =>
  [...(menu()?.querySelectorAll('[role="option"]') ?? [])].map((one) => one.textContent ?? '')

it('@ addresses a member, and the token it matched leaves the words', () => {
  rig()

  act(() => type('take this one @op'))
  expect(options()).toHaveLength(1)
  expect(options()[0]).toContain('Opus')

  act(() => press('Enter'))
  expect(chips()).toEqual(['Opus'])
  /* The text is the message, and the mention was addressing rather than
     writing. Leaving `@op` in it would send a half-typed name to the agent. */
  expect(box().value).toBe('take this one ')
  expect(menu()).toBeNull()
})

it('the explicit grid default keeps an unavailable recipient and reports its refusal', async () => {
  const unavailable = { ...GPT, unavailable: 'The agent is unavailable on this machine.' }
  const { store, trouble } = rig([OPUS, unavailable, GEMINI], true, [OPUS.key, GPT.key])
  act(() => type('Compare these two'))
  act(() => anchor().click())
  const row = [...document.querySelectorAll<HTMLButtonElement>('[role="switch"]')].find((one) => one.textContent?.includes('GPT'))
  expect(row?.getAttribute('aria-disabled')).toBe('true')
  expect(row?.querySelector('[data-menu-hint]')).toBeNull()
  expect(row?.querySelector('[data-slot="issue-mark"]')?.getAttribute('title')).toBe(unavailable.unavailable)
  act(() => anchor().click())
  ;(store.teamHandout as ReturnType<typeof vi.fn>).mockResolvedValue({ batch: 'b1', delivered: 1, queued: 0, refused: 1 })
  act(() => press('Enter'))
  await act(async () => {})
  expect(store.teamHandout).toHaveBeenCalledExactlyOnceWith(ROOM, 'Compare these two', [
    { runtime: OPUS.peer.runtime, sessionId: OPUS.peer.sessionId },
    { runtime: GPT.peer.runtime, sessionId: GPT.peer.sessionId },
  ])
  expect(trouble).toHaveBeenCalledWith('1 of 2 did not take it. The row in the channel says why.')
})

it('does not send words addressed to one member to everybody while the members are not known', () => {
  const { store } = rig(null)
  const draft: RoomComposerDraft = { text: 'Only for you', to: [OPUS.key] }
  const show = (members: readonly RoomMember[] | null) => act(() => root.render(<StoreProvider store={store}><RoomComposer
    room={ROOM} members={members} messaging onMessaging={async () => {}} onTrouble={() => {}} onPosted={() => {}}
    draftState={{ value: draft, onChange: () => {} }}
  /></StoreProvider>))
  show(null)
  expect(send().disabled).toBe(true)
  act(() => press('Enter'))
  expect(store.teamPost).not.toHaveBeenCalled()
  show([OPUS, GPT])
  expect(send().disabled).toBe(false)
})

it('keeps an explicit grid draft until its visible recipients are loaded', () => {
  const { store } = rig(null, true, [OPUS.key, GPT.key])
  act(() => type('Keep this until the Seats are known'))
  expect(send().disabled).toBe(true)
  act(() => press('Enter'))
  expect(store.teamHandout).not.toHaveBeenCalled()
  expect(store.teamPost).not.toHaveBeenCalled()
  expect(box().value).toBe('Keep this until the Seats are known')
  expect(container.textContent).toContain('Loading the visible Seats')
})

it('says in its own resting line that the Seats are loading, with nothing over it', () => {
  rig(null, true, [OPUS.key, GPT.key])
  expect(container.querySelector('[data-slot="composer"]')!.hasAttribute('data-resting')).toBe(true)
  expect(box().placeholder).toContain('Loading the visible Seats')
  expect(container.querySelector('[data-slot="room-composer-notice"]')).toBeNull()
  act(() => type('Keep this'))
  expect(container.querySelector('[data-slot="room-composer-notice"]')!.textContent).toContain('Loading the visible Seats')
  expect(box().placeholder).not.toContain('Loading')
})

/** Until Stop has stood long enough to be pressed. */
const stands = () => act(async () => { await new Promise(done => setTimeout(done, STOP_SETTLE_MS + 20)) })

it('Stop on the grid interrupts only addressed working members', async () => {
  const { store } = rig([{ ...OPUS, busy: true }, { ...GPT, busy: true }, GEMINI], true, [OPUS.key, GPT.key])
  act(() => type('@op'))
  act(() => press('Enter'))
  const stop = container.querySelector<HTMLButtonElement>('button[aria-label="Stop addressed agents"]')
  expect(stop).not.toBeNull()
  // It has just taken Send's place: a press meant for that one stops nobody.
  act(() => stop!.click())
  expect(store.interrupt).not.toHaveBeenCalled()
  await stands()
  act(() => stop!.click())
  await act(async () => {})
  expect(store.interrupt).toHaveBeenCalledExactlyOnceWith(OPUS.key)
})

it('Stop on the grid names an agent that refused to stop', async () => {
  const { store, trouble } = rig([{ ...OPUS, busy: true }, { ...GPT, busy: true }, GEMINI], true, [OPUS.key, GPT.key])
  // The store shows the refusal itself and answers false rather than throwing.
  vi.mocked(store.interrupt).mockResolvedValueOnce(false)
  act(() => type('@op'))
  act(() => press('Enter'))
  await stands()
  act(() => container.querySelector<HTMLButtonElement>('button[aria-label="Stop addressed agents"]')!.click())
  await act(async () => {})
  expect(trouble).toHaveBeenLastCalledWith(expect.stringContaining('Could not stop'))
})

it('an unavailable Seat stays greyed with its reason in the mention list', () => {
  rig([{ ...GPT, unavailable: 'The agent could not start.' }], true, [GPT.key])
  act(() => type('@gp'))
  const option = menu()?.querySelector('[role="option"]')
  expect(option?.getAttribute('aria-disabled')).toBe('true')
  expect(option?.textContent).toContain('The agent could not start.')
  act(() => press('Enter'))
  expect(chips()).toEqual([])
})

it('keeps the room toolbar and flexible gap shrinkable in a narrow composer column', () => {
  container.style.width = 'var(--hd-composer-slots-preview-tight)'
  rig()
  const toolbar = container.querySelector<HTMLElement>('[data-slot="composer-tools"]')
  const gap = container.querySelector<HTMLElement>('[data-slot="composer-gap"]')
  expect(toolbar?.className.split(/\s+/)).toContain('min-w-0')
  expect(gap?.className.split(/\s+/)).toContain('min-w-0')
})

it('an @ that matches nobody says so rather than offering everybody', () => {
  rig()
  act(() => type('@nobody'))
  expect(menu()?.textContent).toContain('Nobody here by that name')
})

it('an email address is not an attempt to address somebody', () => {
  rig()
  act(() => type('write to shane@example.com'))
  expect(menu()).toBeNull()
})

it('Escape puts the menu away and leaves the words alone', () => {
  rig()
  act(() => type('@op'))
  expect(menu()).not.toBeNull()
  act(() => press('Escape'))
  expect(menu()).toBeNull()
  expect(box().value).toBe('@op')
})

it('the shared recipient picker dismisses when another surface opens without losing the draft', async () => {
  rig([OPUS, GPT], true, [OPUS.key, GPT.key])
  await act(async () => type('Review this @op'))
  expect(menu()).not.toBeNull()
  await act(async () => dismissOverlays())
  expect(menu()).toBeNull()
  expect(box().value).toBe('Review this @op')

  const closeWindow = vi.fn(() => true)
  const leave = escapeSurface(closeWindow)
  try {
    act(() => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    expect(closeWindow).toHaveBeenCalledOnce()
  } finally {
    leave()
  }
})

it('Escape outside the shared recipient picker closes it and retains the draft', async () => {
  rig([OPUS, GPT], true, [OPUS.key, GPT.key])
  await act(async () => type('Review this @op'))
  expect(menu()).not.toBeNull()
  await act(async () => {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(menu()).toBeNull()
  expect(box().value).toBe('Review this @op')
})

it('Enter over a menu that matches nobody puts it away rather than sending', () => {
  const { store } = rig()
  act(() => type('take a look @nobdy'))
  expect(menu()?.textContent).toContain('Nobody here by that name')

  /* The defect this pins: the whole keyboard block was guarded on there being
     something to pick, so this Enter fell straight through to the send and
     broadcast a half-written line — `@nobdy` and all — to every member. */
  act(() => press('Enter'))
  expect(store.teamPost).not.toHaveBeenCalled()
  expect(menu()).toBeNull()
  expect(box().value).toBe('take a look @nobdy')

  // And the second Enter, with the menu gone, is the send it always was.
  act(() => press('Enter'))
  expect(store.teamPost).toHaveBeenCalledWith(ROOM, 'take a look @nobdy')
})

it('Enter that ends an IME composition is not a pick', () => {
  /* The member has to *match* what is being composed, or the menu is empty and
     the old code fell through to the send — which checks `isComposing` and
     does nothing. The bug lives on the pick path, so the test has to reach it:
     a roster with Sakura in it, and `@sak` in the box. */
  rig([member(peer('claude', 'k1', 'Sakura')), GPT])
  act(() => type('@sak'))
  expect(options()).toHaveLength(1)

  /* Committing a candidate in Japanese, Chinese or Korean *is* Enter, and the
     browser says so with `isComposing`. Taking it as a pick addressed the
     highlighted member and ate the half-typed word with it. */
  act(() => press('Enter', { isComposing: true }))
  expect(chips()).toEqual([])
  expect(box().value).toBe('@sak')

  // The Enter that follows the composition is an ordinary one, and picks.
  act(() => press('Enter'))
  expect(chips()).toEqual(['Sakura'])
})

it('the space a pick leaves closes up in front of punctuation', () => {
  rig()
  act(() => type('Hey @op'))
  act(() => press('Enter'))
  expect(box().value).toBe('Hey ')

  // `Hey , could you…` is what the orphan space reads as. One keystroke, one
  // of five characters, straight onto the space a pick left.
  act(() => type('Hey ,'))
  expect(box().value).toBe('Hey,')

  // And an ordinary word still gets its space.
  act(() => type('@gp'))
  act(() => press('Enter'))
  act(() => type('Hey, take a look'))
  expect(box().value).toBe('Hey, take a look')
})

it('a mention that starts a new line leaves the line break where it was', () => {
  rig()
  act(() => type('first line\n@op'))
  expect(options()).toHaveLength(1)
  act(() => press('Enter'))
  expect(chips()).toEqual(['Opus'])
  /* The strip kept a space and nothing else, so `@op` picked on a line of
     its own took the newline with it and the two lines ran together (#87). */
  expect(box().value).toBe('first line\n')

  // The gap-closer exists for `Hey @op` then `,`; it does not pull punctuation
  // up across a line break.
  act(() => type('first line\n,'))
  expect(box().value).toBe('first line\n,')
})

it('one recipient is a post; two are one hand-out', async () => {
  const { store } = rig()

  act(() => type('@op'))
  act(() => press('Enter'))
  act(() => type('@gp'))
  act(() => press('Enter'))
  expect(chips()).toEqual(['Opus', 'GPT'])

  act(() => type('compare your findings'))
  act(() => send().click())
  await act(async () => {})

  /* One action, one board write, one row in the channel naming everyone it
     reached — where a loop of posts would be three of each. */
  expect(store.teamPost).not.toHaveBeenCalled()
  expect(store.teamHandout).toHaveBeenCalledWith(ROOM, 'compare your findings', [
    { runtime: 'claude', sessionId: 'k1' },
    { runtime: 'codex', sessionId: 'c1' },
  ])
})

it('nobody addressed is a broadcast the host resolves for itself', async () => {
  const { store } = rig()
  act(() => type('everyone: stand by'))
  act(() => send().click())
  await act(async () => {})

  /* Not a hand-out naming all three: the host's roster at send time is one
     fewer thing this renderer can be wrong about between a fetch and a
     keystroke. */
  expect(store.teamPost).toHaveBeenCalledWith(ROOM, 'everyone: stand by')
  expect(store.teamHandout).not.toHaveBeenCalled()
})

it('the audience survives the message', async () => {
  const { store } = rig()
  act(() => type('@op'))
  act(() => press('Enter'))
  act(() => type('first line'))
  act(() => send().click())
  await act(async () => {})

  expect(box().value).toBe('')
  expect(chips()).toEqual(['Opus'])

  act(() => type('second line'))
  act(() => send().click())
  await act(async () => {})
  expect((store.teamPost as ReturnType<typeof vi.fn>).mock.calls.at(-1)).toEqual([
    ROOM,
    'second line',
    { runtime: 'claude', sessionId: 'k1' },
  ])
})

it('a failed post keeps the words in the box', async () => {
  const { store, trouble } = rig()
  ;(store.teamPost as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('gone'))
  act(() => type('the ledger rounds down'))
  act(() => send().click())
  await act(async () => {})

  expect(box().value).toBe('the ledger rounds down')
  expect(trouble).toHaveBeenCalledWith('The host did not take that. Your words are still here.')
})

it('a recipient mid-turn is said before the send, not after', () => {
  rig([member(peer('claude', 'k1', 'Opus'), { busy: true }), GPT])
  act(() => type('@op'))
  act(() => press('Enter'))
  act(() => type('when you are free'))

  expect(container.textContent).toContain('1 agent working · Sends after their turn')
  /* The conversation's own weight for a message a turn is ahead of. It is not
     disabled: the message will be sent, and saying "later" is not saying no. */
  expect(send().dataset['when']).toBe('later')
  expect(send().disabled).toBe(false)
})

it('a broadcast that reaches most of the room now does not claim to wait', () => {
  rig([member(peer('claude', 'k1', 'Opus'), { busy: true }), GPT, GEMINI])
  act(() => type('everyone: stand by'))

  /* One of three is mid-turn. Two get it now, so the coin is a send — and the
     line says which copy is held rather than claiming the message waits. */
  expect(send().dataset['when']).toBe('now')
  expect(container.textContent).toContain('1 agent working · Their copy sends after the turn')
  expect(container.textContent).toContain('The rest send now')
})

it('every recipient working is the whole message waiting', () => {
  rig([member(peer('claude', 'k1', 'Opus'), { busy: true }), member(peer('codex', 'c1', 'GPT'), { busy: true })])
  act(() => type('when you are both free'))

  expect(send().dataset['when']).toBe('later')
  expect(container.textContent).toContain('2 agents working · Sends after their turns')
})

it('the box empties before the host answers, so a second press sends nothing', async () => {
  const { store } = rig()
  let release: (() => void) | undefined
  ;(store.teamPost as ReturnType<typeof vi.fn>).mockImplementation(
    () => new Promise<void>((resolve) => { release = resolve }),
  )
  act(() => type('only once'))
  act(() => send().click())
  /* Still in the air. The conversation's composer clears here too, and for the
     same reason: a box that empties only on success takes the same words twice
     while the first send is unanswered — and a hand-out doubles N messages. */
  expect(box().value).toBe('')
  act(() => send().click())
  act(() => release?.())
  await act(async () => {})

  expect((store.teamPost as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(1)
})

it('a recipient that cannot reach the tools is said before the send — and honestly', () => {
  rig([member(peer('cursor', 'g1', 'Gemini'), { canUseBoard: false }), GPT])
  act(() => type('@gem'))
  act(() => press('Enter'))
  act(() => type('take card #3'))

  /* It *does* receive this: the user's post is an ordinary turn and
     `Team.post` consults no capability. What it cannot do is act on the board,
     which is what a message like this usually asks for. An earlier draft said
     "cannot take messages", which was wrong in the direction that stops a
     person sending something that would have worked. */
  expect(container.textContent).toContain('Gemini will read this, but cannot claim work')
  expect(send().disabled).toBe(false)
  // A warning, said as a sentence in the tail's voice: prose, the warning tone.
  const notice = container.querySelector('[data-slot="room-composer-notice"]')
  const words = notice?.querySelector('[data-slot="text"][data-role="prose"][data-tone="warning"]')
  expect(words?.textContent).toContain('cannot claim work')
})

for (const layout of ['thread', 'side-by-side'] as const) {
  it(`board-only stops the agents, not the person, in the ${layout} chat`, () => {
    rig([OPUS, GPT], false, layout === 'side-by-side' ? [OPUS.key, GPT.key] : undefined,
      snapshot, layout === 'side-by-side' ? tileLabels : undefined)
    act(() => type('carry on'))

    /* The switch holds agents' messages; `Team.post` has no messaging check at
       all. This box used to disable itself over it and tell the one participant
       who can always talk that messages were off. */
    expect(box().disabled).toBe(false)
    expect(send().disabled).toBe(false)

    /* No standing line over the box (#2969), and nothing left where it stood:
       the tail has no child, so neither layout draws a line or a gap. */
    expect(container.querySelector('[data-slot="room-composer-notice"]')).toBeNull()
    expect(container.textContent).not.toContain('cannot message each other')
    expect(container.querySelector('[data-slot="composer-tail"] > *, [data-strip]')).toBeNull()

    // The chip in the box and the switch in Send to still say it.
    const chip = [...container.querySelectorAll('[data-slot="composer-chip"]')].find(one => one.textContent === 'Board-only')
    expect(chip?.getAttribute('title')).toBe('Agents cannot message each other. Change Board-only in Send to.')
    act(() => anchor().click())
    const hold = audienceRow('Board-only')
    expect(hold.getAttribute('aria-checked')).toBe('true')
    expect(hold.title).toBe('Agents cannot message each other; claims and signals continue.')
  })
}

it('counts towards the limit only near it, and refuses to send past it', () => {
  rig()
  act(() => type('x'.repeat(14_000)))
  expect(container.textContent).not.toContain('/ 16,000')

  act(() => type('x'.repeat(15_500)))
  expect(container.textContent).toContain('15,500 / 16,000')
  expect(send().disabled).toBe(false)

  act(() => type('x'.repeat(16_001)))
  expect(send().disabled).toBe(true)
  expect(container.textContent).toContain("the Team's limit is 16,000")
})

it('an empty room says so, and a roster not yet answered does not', () => {
  rig([])
  expect(container.textContent).toContain('No agents in this Team yet. Add one from Seats in Details.')
  expect(container.textContent).not.toContain('room')

  act(() => root.render(<div />))
  const fresh = rig(null)
  expect(container.textContent).not.toContain('No agents in this Team yet')
  expect(fresh.store).toBeDefined()
})

/**
 * A member that is not open is a recipient, and the box says what sending does.
 *
 * The whole state after a relaunch: every member of the room is a stored
 * conversation nobody has opened, the post reaches all of them by reopening
 * them, and the composer used to refuse — "Nobody is live in this room yet" —
 * over a room that was completely intact. Reopening is free and the sending
 * is what was asked for, so the box takes the message and says what it is
 * about to do rather than standing in the way.
 */
it('says that sending will open the members that are not open', () => {
  rig([member(peer('claude', 'k1', 'Opus', { here: false })), GPT])
  const text = container.textContent ?? ''
  expect(text).not.toContain('No agents in this Team yet')
  expect(text).toContain('Opus is not open')
  // The other one is open, so this is the "and them too" wording.
  expect(text).toContain('sending opens it too')
})

it('a room where nothing is open says so as the whole of the audience', () => {
  rig([member(peer('claude', 'k1', 'Opus', { here: false })), member(peer('codex', 'c1', 'GPT', { here: false }))])
  expect(container.textContent).toContain('sending opens those conversations and delivers')
})

/** The box with words already addressed, drawn over a roster that can change. */
const addressed = (to: readonly SessionKey[]) => {
  const { store } = rig([OPUS, GPT, GEMINI])
  let draft: RoomComposerDraft = { text: 'Delete the old ledger', to, names: { [OPUS.key]: 'Opus' } }
  const show = (members: readonly RoomMember[]) => act(() => root.render(<StoreProvider store={store}><RoomComposer
    room={ROOM} members={members} messaging onMessaging={async () => {}} onTrouble={() => {}} onPosted={() => {}}
    draftState={{ value: draft, onChange: next => { draft = typeof next === 'function' ? next(draft) : next; show(members) } }}
  /></StoreProvider>))
  const nothingSent = () => {
    expect(send().disabled).toBe(true)
    act(() => press('Enter'))
    act(() => send().click())
    expect(store.teamPost).not.toHaveBeenCalled()
    expect(store.teamHandout).not.toHaveBeenCalled()
  }
  return { store, show, nothingSent }
}

it('keeps the name of the one member it was for when that member leaves, and waits for another choice', () => {
  const { store, show, nothingSent } = addressed([OPUS.key])
  show([OPUS, GPT])
  expect(send().disabled).toBe(false)
  show([GPT])
  expect(chips()).toEqual(['Opus · left'])
  expect(anchor().textContent).toContain('Opus')
  expect(anchor().textContent).not.toContain('Everyone')
  expect(container.textContent).toContain('Opus has left this Team. Choose who this message is for.')
  nothingSent()
  // Nothing takes the name away but a choice: the chip has no cross that would leave everybody.
  expect(container.querySelector('[data-slot="composer-chip"] button')).toBeNull()
  act(() => anchor().click())
  act(() => audienceRow('Everyone in the Team').click())
  expect(chips()).toEqual([])
  expect(send().disabled).toBe(false)
  act(() => send().click())
  expect(store.teamPost).toHaveBeenCalledWith(ROOM, 'Delete the old ledger')
})

it('takes another member in place of the one who left', () => {
  const { store, show, nothingSent } = addressed([OPUS.key])
  show([GPT])
  nothingSent()
  act(() => anchor().click())
  act(() => audienceRow('GPT').click())
  expect(chips()).toEqual(['GPT'])
  act(() => send().click())
  expect(store.teamPost).toHaveBeenCalledWith(ROOM, 'Delete the old ledger', { runtime: 'codex', sessionId: 'c1' })
})

it('goes to those who are left only after the one who has gone was taken off', () => {
  const { store, show, nothingSent } = addressed([OPUS.key, GPT.key])
  show([GPT, GEMINI])
  expect(chips()).toEqual(['Opus · left', 'GPT'])
  nothingSent()
  // Taking off the one who is still here leaves the one who is not, never everybody.
  const cross = (name: string) => [...container.querySelectorAll('[data-slot="composer-chip"]')].find(one => one.textContent!.includes(name))!.querySelector('button')!
  act(() => cross('Opus').click())
  expect(chips()).toEqual(['GPT'])
  act(() => send().click())
  expect(store.teamPost).toHaveBeenCalledWith(ROOM, 'Delete the old ledger', { runtime: 'codex', sessionId: 'c1' })
})

it('does not turn into a message for everybody when the last one still here is taken off', () => {
  const { show, nothingSent } = addressed([OPUS.key, GPT.key])
  show([GPT, GEMINI])
  const cross = [...container.querySelectorAll('[data-slot="composer-chip"]')].find(one => one.textContent!.includes('GPT'))!.querySelector('button')!
  act(() => cross.click())
  expect(chips()).toEqual(['Opus · left'])
  nothingSent()
})

it('goes to the member it was for when that member is back', () => {
  const { store, show, nothingSent } = addressed([OPUS.key])
  show([GPT])
  nothingSent()
  show([OPUS, GPT])
  expect(chips()).toEqual(['Opus'])
  act(() => send().click())
  expect(store.teamPost).toHaveBeenCalledWith(ROOM, 'Delete the old ledger', { runtime: 'claude', sessionId: 'k1' })
})

it('a hand-out that was partly refused says how many, and keeps the trouble', async () => {
  const { store, trouble } = rig()
  ;(store.teamHandout as ReturnType<typeof vi.fn>).mockResolvedValue({
    batch: 'b1',
    delivered: 1,
    queued: 0,
    refused: 1,
  })
  act(() => type('@op'))
  act(() => press('Enter'))
  act(() => type('@gp'))
  act(() => press('Enter'))
  act(() => type('both of you'))
  act(() => send().click())
  await act(async () => {})

  expect(trouble).toHaveBeenCalledWith('1 of 2 did not take it. The row in the channel says why.')
  /* And the success path's `onTrouble(null)` must not wipe it on the way past:
     a sentence cleared in the same tick it was written is a sentence nobody
     reads. */
  expect(trouble).not.toHaveBeenCalledWith(null)
})

it('Shift+Enter is a newline, not a send', () => {
  const { store } = rig()
  act(() => type('first line'))
  act(() => press('Enter', { shiftKey: true }))
  expect(store.teamPost).not.toHaveBeenCalled()
})

it('an audience of one names it on the anchor; three name two and a count', () => {
  rig()
  const anchor = (): string =>
    container.querySelector('[data-slot="composer-tools"] button[aria-haspopup="dialog"]')
      ?.textContent ?? ''
  expect(anchor()).toContain('Everyone')

  act(() => type('@op'))
  act(() => press('Enter'))
  expect(anchor()).toContain('Opus')

  act(() => type('@gp'))
  act(() => press('Enter'))
  act(() => type('@gem'))
  act(() => press('Enter'))
  expect(anchor()).toContain('Opus, GPT +1')
})

const key = (one: RoomMember): SessionKey => one.key
it('the audience menu toggles members without closing under the pointer', () => {
  rig()
  act(() => anchor().click())
  expect(audienceMenu()).not.toBeNull()

  /* A switch is not a decision to leave, so picking a second member must not
     mean re-opening the menu. This is the affordance the `<select>` could not
     have at all: an audience built one member at a time. */
  act(() => audienceRow('Opus').click())
  expect(chips()).toEqual(['Opus'])
  expect(audienceMenu()).not.toBeNull()

  act(() => audienceRow('GPT').click())
  expect(chips()).toEqual(['Opus', 'GPT'])
  expect(audienceMenu()).not.toBeNull()
  expect(anchor().textContent).toContain('Opus, GPT')

  // And the switch goes back: a toggle that only added would be a one-way door.
  act(() => audienceRow('Opus').click())
  expect(chips()).toEqual(['GPT'])

  /* Everyone is the one row that *is* a decision, so it closes — and it clears
     the audience rather than adding to it. */
  act(() => audienceRow('Everyone in the Team').click())
  expect(chips()).toEqual([])
  expect(anchor().textContent).toContain('Everyone')
})

it('the audience menu says whether a member is working, beside its name', () => {
  rig([member(peer('claude', 'k1', 'Opus'), { busy: true }), member(peer('cursor', 'g1', 'Gemini'), { canUseBoard: false })])
  act(() => anchor().click())

  /* Two facts in two places: who this is on the line under the name, what is
     true of it right now at the end of the row. Joined by a middle dot they
     truncate each other. */
  expect(audienceRow('Opus').textContent).toContain('working')
  expect(audienceRow('Gemini').textContent).toContain('no tools')
})

it('a chip carries the room’s own name card, and the ✕ stays outside it', () => {
  /* A set, not a log: a render prop is called once per render, and the box
     renders again the moment the chip changes the audience. Counting calls
     would be counting renders. */
  const seen = new Set<string>()
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    teamPost: vi.fn().mockResolvedValue(undefined),
    teamHandout: vi.fn().mockResolvedValue({ batch: 'b1', delivered: 1, queued: 0, refused: 0 }),
  } as unknown as AppStore
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <RoomComposer
          room={ROOM}
          members={[OPUS, GPT]}
          messaging
          onMessaging={() => Promise.resolve()}
          /* The pane's own reader turns a member into card facts; this only
             proves the composer asks for one per chip and wraps what it is
             given. A card built in here would be the second reader the rail
             and the chat share one of. */
          card={(key, node) => {
            seen.add(key)
            return <span data-testid="card">{node}</span>
          }}
          onTrouble={vi.fn()}
          onPosted={vi.fn()}
        />
      </StoreProvider>,
    )
  })

  act(() => type('@op'))
  act(() => press('Enter'))
  expect([...seen]).toEqual([OPUS.key])
  const chip = container.querySelector('[data-slot="composer-chip"]') as HTMLElement
  expect(chip.querySelector('[data-testid="card"]')?.textContent).toBe('Opus')
  /* Outside the card: a card opening over the button that removes the chip
     would be a card in the way of the one verb the chip already has. */
  expect(chip.querySelector('[data-testid="card"] button')).toBeNull()
  expect(chip.querySelector('button[aria-label="Remove"]')).not.toBeNull()
})

/**
 * An addressee chip carries no tooltip of its own.
 *
 * The card is on the mark and the name inside the chip, so a `title` on the
 * chip put two boxes over one rest. What it said is said elsewhere, twice
 * over: a recipient mid-turn and one whose harness cannot reach the board's
 * tools are both sentences the line under the text carries (the two tests
 * above this file's send cases pin those words), and both facts are bands on
 * the card itself. "Goes to this one alone" is what a chip *is* — the anchor
 * beside them names the audience, and the menu that builds it says nobody
 * else is woken.
 */
it('an addressee chip says how the message lands once, and not as a box over its card', () => {
  rig()
  act(() => type('@op'))
  act(() => press('Enter'))
  const chip = container.querySelector('[data-slot="composer-chip"]') as HTMLElement
  // The control: the chip is drawn, and names the member it carries.
  expect(chip).not.toBeNull()
  expect(chip.textContent).toContain('Opus')
  expect(chip.hasAttribute('title')).toBe(false)
})

it('a composer with no card given draws the chip unwrapped', () => {
  rig()
  act(() => type('@op'))
  act(() => press('Enter'))
  // Optional, so a preview or a mock mounts the box without inventing a card.
  expect(chips()).toEqual(['Opus'])
})

it('another surface in the room can address a member through the handle', () => {
  const handle = { current: null as RoomComposerHandle | null }
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    teamPost: vi.fn().mockResolvedValue(undefined),
    teamHandout: vi.fn().mockResolvedValue({ batch: 'b1', delivered: 1, queued: 0, refused: 0 }),
  } as unknown as AppStore
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <RoomComposer
          ref={handle}
          room={ROOM}
          members={[OPUS, GPT]}
          messaging
          onMessaging={() => Promise.resolve()}
          onTrouble={vi.fn()}
          onPosted={vi.fn()}
        />
      </StoreProvider>,
    )
  })

  /* What a name card hanging off a message in the chat needs: Message on an
     agent lands in the audience, the same act picking it from `@` performs. */
  act(() => handle.current?.address(OPUS.key))
  expect(chips()).toEqual(['Opus'])
  // Idempotent, so two presses of Message are one recipient.
  act(() => handle.current?.address(OPUS.key))
  expect(chips()).toEqual(['Opus'])

  /* And it survives the roster moving under it — a member joining is the
     ordinary case, and a handle captured against the old list would either go
     stale or be re-made on every turn that changes a busy light. */
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <RoomComposer
          ref={handle}
          room={ROOM}
          members={[OPUS, GPT, GEMINI]}
          messaging
          onMessaging={() => Promise.resolve()}
          onTrouble={vi.fn()}
          onPosted={vi.fn()}
        />
      </StoreProvider>,
    )
  })
  act(() => handle.current?.address(GEMINI.key))
  expect(chips()).toEqual(['Opus', 'Gemini'])
})

it('every member has a key of its own', () => {
  expect(new Set([OPUS, GPT, GEMINI].map(key)).size).toBe(3)
})

it('shows each latest shared copy as delivered, queued or refused with the host reason', () => {
  const batch = { id: 'latest', size: 3, template: 'Compare approaches' }
  const channel: readonly TeamMessage[] = [
    { id: 'old', at: 1, kind: 'message', from: { kind: 'user' }, text: 'Older words', state: 'delivered', batch: { ...batch, id: 'old' } },
    ...([OPUS, GPT, GEMINI] as const).map((one, index) => ({
      id: `copy-${index}`, at: 2, kind: 'message' as const, from: { kind: 'user' as const },
      to: { runtime: one.peer.runtime, sessionId: one.peer.sessionId, title: one.peer.nickname },
      text: batch.template, batch,
      state: (['delivered', 'queued', 'refused'] as const)[index]!,
      ...(index === 2 ? { reason: 'Connection unavailable. Restart it to continue.' } : {}),
    })),
  ]
  const view = { ...snapshot, teams: new Map([[ROOM, { channel } as never]]) }
  rig([OPUS, GPT, GEMINI], true, [OPUS.key, GPT.key, GEMINI.key], view, new Map([[OPUS.key, 'A'], [GPT.key, 'B'], [GEMINI.key, 'C']]))
  const outcomes = container.querySelector('[data-slot="room-composer-outcomes"]')
  expect(outcomes?.getAttribute('role')).toBe('status')
  expect(outcomes?.textContent).toBe('Delivered to Opus · waits for GPT · Gemini: refused — Connection unavailable. Restart it to continue.')
  // A refusal is read whole, in its own place, and stays.
  expect(outcomes?.hasAttribute('data-floating')).toBe(false)
  expect(outcomes?.hasAttribute('data-whole')).toBe(true)
})

it('a receipt stands in the air over the resting box, and goes a few seconds after all have it', () => {
  vi.useFakeTimers()
  const now = Date.now(), labels = new Map([[OPUS.key, 'A'], [GPT.key, 'B']])
  const show = (at: number, states: readonly ('delivered' | 'queued')[], id = 'post') => {
    const channel = states.map((state, index) => ({ id: `${id}-${index}`, at, kind: 'message' as const, from: { kind: 'user' as const },
      to: { runtime: [OPUS, GPT][index]!.peer.runtime, sessionId: [OPUS, GPT][index]!.peer.sessionId, title: '' }, text: 'Compare them', batch: { id, size: 2, template: 'Compare them' }, state })) as readonly TeamMessage[]
    rig([OPUS, GPT], true, [OPUS.key, GPT.key], { ...snapshot, teams: new Map([[ROOM, { channel } as never]]) }, labels)
  }
  const receipt = () => container.querySelector<HTMLElement>('[data-slot="room-composer-outcomes"]')
  // Delivered long before this box was drawn, whenever its Team's messages came.
  rig([OPUS, GPT], true, [OPUS.key, GPT.key], snapshot, labels)
  show(now - 60_000, ['delivered', 'delivered'])
  expect(receipt()).toBeNull()
  // One that waited is told however long that took.
  show(now - 50_000, ['delivered', 'queued'], 'slow')
  expect(receipt()?.textContent).toBe('Delivered to Opus · waits for GPT')
  expect(receipt()?.hasAttribute('data-floating')).toBe(true)
  act(() => vi.advanceTimersByTime(60_000))
  expect(receipt()).not.toBeNull()
  show(now - 50_000, ['delivered', 'delivered'], 'slow')
  expect(receipt()?.textContent).toBe('Delivered to Opus, GPT')
  act(() => vi.advanceTimersByTime(5_900))
  expect(receipt()).not.toBeNull()
  act(() => vi.advanceTimersByTime(200))
  expect(receipt()).toBeNull()
  vi.useRealTimers()
})


it('a wrapped Team shows its disabled composer without a note about reopening Seats', () => {
  const view = { ...snapshot, goals: new Map([[ROOM, { goal: { id: ROOM, state: 'wrapped' } } as never]]) }
  rig([OPUS, member({ ...GPT.peer, here: false })], true, undefined, view)
  expect(box().disabled).toBe(true)
  expect(box().placeholder).toBe('This Team is wrapped')
  expect(container.querySelector('[data-slot="room-composer-notice"]')).toBeNull()
})

const tileLabels = new Map([[OPUS.key, 'A'], [GPT.key, 'B']])
const recipient = () => container.querySelector<HTMLButtonElement>('button[title^="This message reaches"]')!
const pickRecipient = (label: string) => {
  act(() => recipient().click())
  const option = [...document.body.querySelectorAll<HTMLElement>('[role^="menuitem"]')].find(one => one.textContent?.trim() === label)!
  expect(option).toBeDefined()
  act(() => option.click())
}
it('names the actual visible letters when the original A tile is absent', () => {
  rig([OPUS, GPT], true, [OPUS.key, GPT.key], snapshot, new Map([[OPUS.key,'B'],[GPT.key,'C']]))
  expect(box().placeholder).toBe('Message both, or @B / @C')
})
it('routes To: Both, A and B through the shared draft and existing delivery paths', async () => {
  const { store } = rig([OPUS, GPT], true, [OPUS.key, GPT.key], snapshot, tileLabels)
  expect(box().placeholder).toBe('Message both, or @A / @B')
  expect(recipient().textContent).toContain('To: Both')
  act(() => type('both'))
  act(() => send().click())
  await act(async () => {})
  expect(store.teamHandout).toHaveBeenLastCalledWith(ROOM, 'both', [{ runtime:'claude', sessionId:'k1' }, { runtime:'codex', sessionId:'c1' }])
  pickRecipient('A')
  expect(recipient().textContent).toContain('To: A')
  act(() => type('only A'))
  act(() => send().click())
  await act(async () => {})
  expect(store.teamPost).toHaveBeenLastCalledWith(ROOM, 'only A', { runtime:'claude', sessionId:'k1' })
  pickRecipient('B')
  act(() => type('only B'))
  act(() => send().click())
  await act(async () => {})
  expect(store.teamPost).toHaveBeenLastCalledWith(ROOM, 'only B', { runtime:'codex', sessionId:'c1' })
  pickRecipient('Both')
  expect(recipient().textContent).toContain('To: Both')
})
it('keeps @A and @B picks in step with the To control', () => {
  rig([OPUS, GPT], true, [OPUS.key, GPT.key], snapshot, tileLabels)
  act(() => type('@B'))
  act(() => press('Enter'))
  expect(chips()).toEqual(['GPT'])
  expect(recipient().textContent).toContain('To: B')
  act(() => type('@A'))
  act(() => press('Enter'))
  expect(chips()).toEqual(['GPT', 'Opus'])
  expect(recipient().textContent).toContain('To: Both')
})
it('shows the quiet queue hint while either tile is working', () => {
  rig([{...OPUS, busy:true}, GPT], true, [OPUS.key, GPT.key], snapshot, tileLabels)
  expect(container.textContent).toContain('Waits for their turns')
})


for (const layout of ['thread', 'side-by-side'] as const) {
  it(`holds messages from Send to without changing the ${layout} draft, audience or person's send`, async () => {
    let release!: () => void
    const onMessaging = vi.fn(() => new Promise<void>(resolve => { release = resolve }))
    const { render, store } = rig([OPUS, GPT], true, layout === 'side-by-side' ? [OPUS.key, GPT.key] : undefined,
      snapshot, layout === 'side-by-side' ? tileLabels : undefined, { onMessaging })
    act(() => type('@op'))
    act(() => press('Enter'))
    act(() => type('Check the retry budget'))
    expect(anchor().getAttribute('aria-label')).toBe('Send to')
    expect(anchor().title).toBe('This message reaches Opus')
    expect(anchor().textContent).toContain(layout === 'side-by-side' ? 'To: A' : 'Opus')
    act(() => anchor().click())
    const hold = audienceRow('Board-only')
    expect(hold.getAttribute('aria-checked')).toBe('false')
    act(() => hold.click())
    expect(onMessaging).toHaveBeenCalledTimes(1)
    expect(audienceMenu()).toBeNull()
    expect(box().value).toBe('Check the retry budget')
    expect(chips()).toEqual(['Opus'])
    await act(async () => release())
    render(false)
    expect(chips()).toEqual(['Opus', 'Board-only'])
    expect([...container.querySelectorAll('[data-slot="composer-chip"]')].find(chip => chip.textContent === 'Board-only')?.getAttribute('title')).toBe('Agents cannot message each other. Change Board-only in Send to.')
    expect(box().value).toBe('Check the retry budget')
    expect(box().disabled).toBe(false)
    expect(send().disabled).toBe(false)
    expect(container.querySelector('[data-slot="room-composer-notice"]')).toBeNull()
    act(() => anchor().click())
    expect(audienceRow('Board-only').getAttribute('aria-checked')).toBe('true')
    act(() => anchor().click())
    await act(async () => send().click())
    expect(store.teamPost).toHaveBeenCalledWith(ROOM, 'Check the retry budget', { runtime: 'claude', sessionId: 'k1' })
    render(true)
    expect(chips()).toEqual(['Opus'])
  })
}

it('refuses Hold with its whole reason while leaving the person able to post', () => {
  const reason = 'The Team messaging setting is unavailable until its connection returns.'
  const { onMessaging } = rig([OPUS, GPT], true, undefined, snapshot, undefined, { reason })
  act(() => type('carry on'))
  act(() => anchor().click())
  const hold = audienceRow('Board-only')
  expect(hold.getAttribute('aria-disabled')).toBe('true')
  expect(hold.title).toBe(reason)
  expect(hold.textContent).toContain(reason)
  act(() => hold.click())
  expect(onMessaging).not.toHaveBeenCalled()
  expect(box().disabled).toBe(false)
  expect(send().disabled).toBe(false)
})

it('a wrapped record refuses Hold with the record reason ahead of any caller reason', () => {
  const view = { ...snapshot, goals: new Map([[ROOM, { goal: { id: ROOM, state: 'wrapped' } } as never]]) }
  const before = JSON.stringify([...view.goals])
  const { onMessaging, store } = rig([OPUS, GPT], false, undefined, view, undefined, { reason: 'Connection unavailable' })
  act(() => anchor().click())
  const hold = audienceRow('Board-only')
  expect(hold.getAttribute('aria-disabled')).toBe('true')
  expect(hold.getAttribute('aria-checked')).toBe('true')
  expect(hold.title).toBe('This Team is wrapped')
  expect(hold.textContent).toContain('This Team is wrapped')
  act(() => hold.click())
  expect(onMessaging).not.toHaveBeenCalled()
  expect(store.teamPost).not.toHaveBeenCalled()
  expect(box().disabled).toBe(true)
  expect(JSON.stringify([...view.goals])).toBe(before)
})

it('uses canonical display names in mentions, chips and audience while retaining full-name search and target identity', async () => {
  const raw = 'Implementer · Test agent · selection-1 · high'
  const seats = [member(peer('codex', 'one', raw), { displayName: 'Implementer 1' }), member(peer('codex', 'two', 'Implementer · Test agent · selection-2 · high'), { displayName: 'Implementer 2' })]
  const { store } = rig(seats)
  act(() => type('@selection-1'))
  expect(menu()?.textContent).toContain('Implementer 1')
  expect(menu()?.textContent).not.toContain('Implementer 2')
  act(() => press('Enter'))
  expect(chips()).toEqual(['Implementer 1'])
  expect(anchor().textContent).toContain('Implementer 1')
  expect(anchor().title).toContain(raw)
  expect(container.querySelector('[data-slot="composer-chip"] [title]')?.getAttribute('title')).toBe(raw)
  act(() => type('Review the change.'))
  act(() => press('Enter'))
  await act(async () => {})
  expect(store.teamPost).toHaveBeenCalledWith(ROOM, 'Review the change.', { runtime: 'codex', sessionId: 'one' })
})
