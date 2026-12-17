import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { Board, BoardAddCard, BoardCard, BoardColumn } from './board'

/**
 * Both of the board's layouts, pinned — because the default is a decision and
 * the opt-out is a different decision, and a later edit that quietly makes one
 * behave like the other loses an argument nobody would notice losing.
 *
 * Scrolling is the default: with user-defined columns there is no order to
 * recover, so a column that moved is a column you have to hunt for. Wrapping is
 * for a fixed, short set of states in a pane whose width is not the board's to
 * choose — where scrolling does not shorten the board, it hides a state, and
 * the state that goes first is the one someone opened the board to find.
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

const columns = (
  <>
    <BoardColumn title="Waiting" />
    <BoardColumn title="Blocked" />
  </>
)

const draw = (node: React.ReactNode) => {
  act(() => root.render(node))
  const board = container.querySelector<HTMLElement>('[data-slot="board"]')
  if (!board) throw new Error('no board rendered')
  return board
}

describe('Board', () => {
  it('scrolls sideways by default', () => {
    const board = draw(<Board>{columns}</Board>)
    expect(board.className).toContain('overflow-x-auto')
    expect(board.className).not.toContain('grid-cols-')
    expect(board.hasAttribute('data-wrap')).toBe(false)
    expect(board.hasAttribute('data-scroll-affordance')).toBe(true)
  })

  it('wraps onto a second row when asked, and then never scrolls sideways', () => {
    const board = draw(<Board wrap>{columns}</Board>)
    expect(board.hasAttribute('data-wrap')).toBe(true)
    expect(board.hasAttribute('data-scroll-affordance')).toBe(false)
    expect(board.className).toContain('grid-cols-[repeat(auto-fit,minmax(10rem,1fr))]')
    // A wrapped board that could still scroll would hide a state anyway.
    expect(board.className).not.toContain('overflow-x-auto')
  })

  it('makes the columns fluid from the parent, leaving the column itself alone', () => {
    const wrapped = draw(<Board wrap>{columns}</Board>)
    expect(wrapped.className).toContain('[&>[data-slot=board-column]]:w-auto')

    // The column keeps its own fixed width; only the parent's rule overrides it,
    // so every other board in the app is untouched by this prop existing.
    const column = container.querySelector<HTMLElement>('[data-slot="board-column"]')
    expect(column?.className).toContain('w-(--hd-board-column-width)')

    const plain = draw(<Board>{columns}</Board>)
    expect(plain.className).not.toContain('[&>[data-slot=board-column]]:w-auto')
  })

  it('keeps every column mounted in both layouts — wrapping may not drop one', () => {
    expect(draw(<Board>{columns}</Board>).querySelectorAll('[data-slot="board-column"]')).toHaveLength(2)
    expect(
      draw(<Board wrap>{columns}</Board>).querySelectorAll('[data-slot="board-column"]'),
    ).toHaveLength(2)
  })

  it('marks a derived board, suppresses every add path, and says when a column is empty', () => {
    const board = draw(
      <Board derived>
        <BoardColumn
          title="Passed"
          onAdd={() => {}}
          onAddTitle={() => {}}
        />
      </Board>,
    )
    expect(board.hasAttribute('data-derived')).toBe(true)
    expect(board.querySelector('button')).toBeNull()
    expect(board.querySelector('[data-slot="board-add"]')).toBeNull()
    expect(board.querySelector('[data-slot="board-empty"]')?.textContent).toBe('Nothing here')
  })

  /* A caller writes `{cards.length > 0 && cards.map(...)}` as often as a bare
     map, and `false` is a child React counts: the column is still empty. */
  it('reads a column whose only child is a false condition as empty', () => {
    const cards: string[] = []
    const board = draw(
      <Board derived>
        <BoardColumn title="Failed">{cards.length > 0 && cards.map((card) => <span key={card}>{card}</span>)}</BoardColumn>
      </Board>,
    )
    expect(board.querySelector('[data-slot="board-empty"]')?.textContent).toBe('Nothing here')
  })

  it('keeps both add controls on a manual board', () => {
    const board = draw(
      <Board>
        <BoardColumn
          title="Waiting"
          onAdd={() => {}}
          onAddTitle={() => {}}
        />
      </Board>,
    )
    expect(board.hasAttribute('data-derived')).toBe(false)
    expect(board.querySelectorAll('button')).toHaveLength(2)
    expect(board.querySelector('[data-slot="board-add"]')).not.toBeNull()
    expect(board.textContent).not.toContain('Nothing here')
  })
})

/*
 * The tag is one line, however long its label.
 *
 * A card's tag is a fixed-height chip, and a label that wrapped — three
 * owned paths joined with commas, on every card of a 138-page audit —
 * spilled over the note above and the foot below until the card read as
 * three overlapping paragraphs. Found on camera; nothing in a test had ever
 * given a chip a label longer than a word.
 */
describe('BoardCard', () => {
  it('keeps a long tag on one line and carries the whole label as its title', () => {
    const label = 'reports/account-deletion.md, reports/account-deletion, reports/account-deletion/**'
    act(() => {
      root.render(
        <BoardCard
          title="Audit /account-deletion"
          note="7/10 — Fast load and clean outline but report clipping on the phone"
          tag={{ label, tint: 'teal' }}
          meta={<span>1m</span>}
        />,
      )
    })
    /* By its own label rather than by "the first thing with a title": the
       clamped note carries one too now, so it can be read in full on hover,
       and it comes first in the DOM. */
    const chip = [...container.querySelectorAll<HTMLElement>('[title]')].find(
      (one) => one.getAttribute('title') === label,
    )
    expect(chip).not.toBeUndefined()
    expect(chip?.className).toContain('truncate')
    expect(chip?.className).toContain('max-w-full')
    // The clamped note is still its own paragraph, not the chip's neighbour in one line.
    expect(container.querySelector('p')?.className).toContain('line-clamp-2')
  })

  it('offers the rest of a clamped note in place, and only when the clamp hides some of it', () => {
    const tall = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(60)
    const shown = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(32)
    try {
      act(() => { root.render(<BoardCard title="Build it" note="Not built: the analyst seat is read-only and must not write implementation. Nothing else to report." />) })
      const note = container.querySelector('[data-slot="board-card-note"]')!
      const more = [...container.querySelectorAll('button')].find(one => one.textContent === 'Show all')!
      expect(more.getAttribute('aria-expanded')).toBe('false')
      act(() => more.click())
      expect(note.className).not.toContain('line-clamp-2')
      expect([...container.querySelectorAll('button')].find(one => one.textContent === 'Show less')).not.toBeUndefined()
    } finally { tall.mockRestore(); shown.mockRestore() }
    act(() => { root.render(<BoardCard title="Short" note="Fits." />) })
    expect([...container.querySelectorAll('button')].some(one => one.textContent === 'Show all')).toBe(false)
  })
})

/**
 * What a card does with content it was not sized for.
 *
 * Every case below came off one screenshot of a real room, and every one of
 * them is invisible until the column is narrow: a board that only ever gets
 * looked at at 280px passes on all three. They are pinned as classes rather
 * than as measurements because jsdom lays nothing out — what is being
 * defended is the *decision*, and the decision is a word in a class list that
 * a later edit can delete without noticing.
 */
describe('a card under content that does not fit', () => {
  it('breaks a title with no spaces in it rather than pushing it through the card', () => {
    draw(
      <Board>
        <BoardColumn title="Claimed">
          <BoardCard title="packages/server/src/methods/conversation.ts::resumeAfterCompaction" />
        </BoardColumn>
      </Board>,
    )
    const heading = container.querySelector('h4')
    /* Both halves, and neither is enough alone: a flex child's minimum size is
       its content, so without `min-w-0` the card simply widens, and a token
       with no break opportunity does not wrap without `break-words`. */
    expect(heading?.className).toContain('break-words')
    expect(heading?.parentElement?.className).toContain('min-w-0')
    expect(container.querySelector('[data-slot="board-card"]')?.className).toContain('min-w-0')
  })

  it('keeps the judgement chip on one line, and lets the tag take one of its own', () => {
    draw(
      <Board>
        <BoardColumn title="Claimed">
          <BoardCard
            title="Migrate"
            tag={{ label: 'packages/server/src/methods/conversation.ts', tint: 'teal' }}
            priority={{ label: 'stranded 40m', tone: 'warning' }}
          />
        </BoardColumn>
      </Board>,
    )
    const chips = container.querySelector('[data-slot="board-card"] > div:last-of-type')
    // The chip is a fixed height, so a label allowed to wrap spills out of it.
    const priority = [...container.querySelectorAll('span')].find((one) =>
      one.textContent === 'stranded 40m',
    )
    expect(priority?.className).toContain('whitespace-nowrap')
    expect(priority?.className).toContain('shrink-0')
    // …which is only safe because the row can give the tag a line of its own.
    expect(chips?.className).toContain('flex-wrap')
  })

  it('an empty column is still a column: it keeps an edge and a floor', () => {
    draw(
      <Board>
        <BoardColumn title="Blocked" count={0} />
      </Board>,
    )
    const column = container.querySelector<HTMLElement>('[data-slot="board-column"]')
    expect(column?.className).toContain('border')
    expect(column?.className).toContain('min-h-40')
  })

  it('aligns the header text with both cards and the empty-state line', () => {
    draw(
      <Board derived>
        <BoardColumn title="Ready" count={0} />
      </Board>,
    )
    expect(container.querySelector('[data-slot="board-column"] header > span')?.className).toContain('size-1.5')
    const empty = container.querySelector<HTMLElement>('[data-slot="board-empty"]')
    expect(empty?.className).toContain('ps-[calc(var(--hd-inset-card)+var(--hd-border-width))]')
    expect(empty?.className).toContain('text-left')
  })
})

/**
 * The slot at the foot of a column, which is the board's quick path.
 *
 * It opens from one click, so it has to close from one key — and it clears on
 * hand-over rather than on a promise, because the caller may be talking to a
 * host over a socket and a field that waits eats the next card typed into it.
 */
describe('BoardAddCard', () => {
  const open = (onAdd: (title: string) => void) => {
    act(() => root.render(<BoardAddCard onAdd={onAdd} label="Add work" />))
    const slot = container.querySelector<HTMLButtonElement>('button[data-slot="board-add"]')
    if (!slot) throw new Error('no slot')
    act(() => slot.click())
    const field = container.querySelector<HTMLInputElement>('[data-slot="board-add"] input')
    if (!field) throw new Error('the slot did not open')
    return field
  }

  const type = (field: HTMLInputElement, text: string) => {
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, text)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }

  it('is a slot until it is pressed', () => {
    act(() => root.render(<BoardAddCard onAdd={() => {}} label="Add work" />))
    expect(container.querySelector('[data-slot="board-add"]')?.tagName).toBe('BUTTON')
    expect(container.querySelector('input')).toBeNull()
  })

  it('hands over the title on Enter, clears, and stays open for the next one', () => {
    const added: string[] = []
    const field = open((title) => added.push(title))
    type(field, '  Ship the docs  ')
    act(() => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))

    expect(added).toEqual(['Ship the docs'])
    const still = container.querySelector<HTMLInputElement>('[data-slot="board-add"] input')
    expect(still?.value).toBe('')
  })

  it('adds nothing for a title that is only spaces', () => {
    const added: string[] = []
    const field = open((title) => added.push(title))
    type(field, '   ')
    act(() => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    expect(added).toEqual([])
  })

  it('Escape closes it and takes the half-typed title with it', () => {
    const added: string[] = []
    const field = open((title) => added.push(title))
    type(field, 'Half a thought')
    act(() => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))

    expect(container.querySelector('[data-slot="board-add"][data-open]')).toBeNull()
    expect(added).toEqual([])
  })

  /* `focusout`, not `blur`: React attaches one listener at the root and
     `blur` does not bubble to it, so a dispatched `blur` runs no handler at
     all and the test would pass on a component that had none. */
  const leave = (field: HTMLInputElement) =>
    act(() => field.dispatchEvent(new FocusEvent('focusout', { bubbles: true })))

  it('a blur with nothing typed closes it', () => {
    leave(open(() => {}))
    expect(container.querySelector('[data-slot="board-add"][data-open]')).toBeNull()
  })

  it('a blur with something typed keeps both the field and the words', () => {
    const field = open(() => {})
    type(field, 'Keep me')
    leave(field)
    expect(container.querySelector<HTMLInputElement>('[data-slot="board-add"] input')?.value).toBe(
      'Keep me',
    )
  })
})

it('uses the system small tag and tone priority chips on a board card', () => {
  act(() => root.render(<BoardCard title="Review" tag={{ label: 'reviewer', tint: 'violet' }} priority={{ label: 'High', tone: 'warning' }} />))
  const chips = [...container.querySelectorAll('[data-slot="chip"]')]
  expect(chips.map(one => one.textContent)).toEqual(['reviewer', 'High'])
  expect(chips[0]?.getAttribute('data-size')).toBe('sm')
  expect(chips[0]?.getAttribute('data-tint')).toBe('violet')
  expect(chips[1]?.getAttribute('data-tone')).toBe('warning')
})

 it('opens a folded column in place and keeps its cards mounted but hidden', () => {
  const change = vi.fn()
  draw(<Board derived><BoardColumn title="Ready" count={2} collapsed onCollapsedChange={change}><BoardCard title="Ship retry coverage" /></BoardColumn></Board>)
  const rail = container.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!
  expect(rail).not.toBeNull()
  expect(rail.textContent).toContain('Ready')
  expect(rail.textContent).toContain('2')
  expect(container.querySelector('[data-slot="board-column-content"]')?.hasAttribute('hidden')).toBe(true)
  expect(container.querySelectorAll('[data-slot="board-card"]')).toHaveLength(1)
  act(() => rail.click())
  expect(change).toHaveBeenCalledWith(false)
  draw(<Board derived><BoardColumn title="Ready" count={2} collapsed={false} onCollapsedChange={change}><BoardCard title="Ship retry coverage" /></BoardColumn></Board>)
  expect(container.querySelector('[data-slot="board-column-content"]')?.hasAttribute('hidden')).toBe(false)
  act(() => container.querySelector<HTMLButtonElement>('button[aria-expanded="true"]')!.click())
  expect(change).toHaveBeenLastCalledWith(true)
})

it('a rail announces its visible title and count, including zero', () => {
  for (const count of [0, 2]) {
    draw(<Board><BoardColumn title="Ready" count={count} collapsed /></Board>)
    expect(container.querySelector('button')?.getAttribute('aria-label')).toBe(`Ready ${count} — Open column`)
  }
})

it('a folded column owns its rail width without a caller class', () => {
  draw(<Board><BoardColumn title="Ready" collapsed /></Board>)
  const rail = container.querySelector<HTMLElement>('[data-slot="board-column"]')
  expect(rail?.style.getPropertyValue('--board-rail-width')).toBe('44px')
})

it('a refused fold clears its focus request before a later external collapse', () => {
  const change = vi.fn()
  const board = (collapsed: boolean) => <Board><button>New job</button><BoardColumn title="To do" collapsed={collapsed} onCollapsedChange={change} /></Board>
  draw(board(false))
  const fold = container.querySelector<HTMLButtonElement>('button[aria-expanded="true"]')!
  act(() => { fold.focus(); fold.click() })
  expect(change).toHaveBeenCalledWith(true)
  // The owner commits without accepting the collapse request.
  draw(board(false))
  const add = container.querySelector<HTMLButtonElement>('button')!
  act(() => add.focus())
  draw(board(true))
  expect(document.activeElement).toBe(add)
})
