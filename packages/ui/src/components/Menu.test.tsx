import { act, useEffect, useState, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  ContextMenu,
  Menu,
  MenuItem,
  MenuLabel,
  MenuNote,
  MenuToggle,
  Popover,
  Search,
  Submenu,
  dismissOverlays,
  useContextMenu,
} from '../design'

/**
 * The menu's contract, exercised through the DOM: a row closes the menu or
 * does not, a switch never does, a submenu opens beside its row and answers
 * the arrow keys, and a context menu goes away the ways a menu should.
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
  vi.useRealTimers()
})

const rows = (): HTMLButtonElement[] => [...document.querySelectorAll<HTMLButtonElement>('button')]
const row = (label: string): HTMLButtonElement => {
  const match = rows().find((button) => button.textContent?.includes(label))
  if (!match) throw new Error(`no row labelled ${label}`)
  return match
}
const click = (el: Element): void => {
  act(() => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}
const frame = async (): Promise<void> => {
  await act(async () => {
    await new Promise((resolve) => requestAnimationFrame(resolve))
  })
}
const key = (el: Element, name: string): void => {
  act(() => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }))
  })
}
/**
 * Tab as a browser presses it. jsdom keeps no tab order, so this moves the
 * focus itself: the keydown first, and then — unless a handler took the key —
 * on to the next element in document order that Tab stops at, the way
 * Chromium does. Base UI's invisible focus guards are among those stops: the
 * browser lands on them, and their own focus handlers send it on.
 */
const tab = ({ shift = false }: { shift?: boolean } = {}): void => {
  act(() => {
    const from = document.activeElement ?? document.body
    const press = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: shift, bubbles: true, cancelable: true })
    from.dispatchEvent(press)
    if (press.defaultPrevented) return
    const stops = [...document.body.querySelectorAll<HTMLElement>('*')].filter(
      (el) => el.tabIndex >= 0 && !el.matches(':disabled') && !el.closest('[inert],[hidden]'),
    )
    const next = shift
      ? stops.filter((el) => from.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING).at(-1)
      : stops.find((el) => from.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)
    next?.focus()
  })
}
const onFocusGuard = (): boolean => document.activeElement?.hasAttribute('data-base-ui-focus-guard') ?? false

describe('Menu rows', () => {
  it('an action row runs and closes; a keepOpen row runs and stays', () => {
    const close = vi.fn()
    const act1 = vi.fn()
    const act2 = vi.fn()
    act(() => {
      root.render(
        <Menu close={close}>
          <MenuItem label="Go" onSelect={act1} />
          <MenuItem label="Stay" keepOpen onSelect={act2} />
        </Menu>,
      )
    })
    click(row('Stay'))
    expect(act2).toHaveBeenCalledOnce()
    expect(close).not.toHaveBeenCalled()
    click(row('Go'))
    expect(act1).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledOnce()
  })

  it('a choice is a radio with its check, and a disabled choice shows its reason', () => {
    act(() => {
      root.render(
        <Menu close={() => {}}>
          <MenuItem label="Low" selected={false} onSelect={() => {}} />
          <MenuItem label="High" selected onSelect={() => {}} />
          <MenuItem label="Max" selected={false} disabled="Policy forbids it." onSelect={() => {}} />
        </Menu>,
      )
    })
    expect(row('High').getAttribute('role')).toBe('menuitemradio')
    expect(row('High').getAttribute('aria-checked')).toBe('true')
    expect(row('Low').getAttribute('aria-checked')).toBe('false')
    expect(row('Max').getAttribute('aria-disabled')).toBe('true')
    expect(row('Max').textContent).toContain('Policy forbids it.')
    const reason = [...row('Max').querySelectorAll('span')].find(
      (one) => one.textContent === 'Policy forbids it.',
    )
    expect(reason).not.toBeUndefined()
    expect(reason?.id).not.toBe('')
    expect(row('Max').getAttribute('aria-describedby')).toBe(reason?.id)
  })

  it('a switch flips without closing', () => {
    const close = vi.fn()
    const change = vi.fn()
    act(() => {
      root.render(
        <Menu close={close}>
          <MenuToggle label="Thinking" checked={false} onChange={change} />
        </Menu>,
      )
    })
    click(row('Thinking'))
    expect(change).toHaveBeenCalledWith(true)
    expect(close).not.toHaveBeenCalled()
    expect(row('Thinking').getAttribute('role')).toBe('switch')
  })

  it('↓ from outside the list — the trigger, say — steps into its first row', () => {
    act(() => {
      root.render(
        <>
          <button type="button" id="trigger">
            Open
          </button>
          <Menu close={() => {}}>
            <MenuItem label="One" onSelect={() => {}} />
            <MenuItem label="Two" onSelect={() => {}} />
          </Menu>
        </>,
      )
    })
    const trigger = document.getElementById('trigger') as HTMLButtonElement
    act(() => trigger.focus())
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }))
    })
    expect(document.activeElement).toBe(row('One'))
    act(() => trigger.focus())
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' }))
    })
    expect(document.activeElement).toBe(row('Two'))
  })

  it('arrow keys move between the rows of one level', () => {
    act(() => {
      root.render(
        <Menu close={() => {}}>
          <MenuItem label="One" onSelect={() => {}} />
          <MenuItem label="Two" onSelect={() => {}} />
          <MenuItem label="Three" onSelect={() => {}} />
        </Menu>,
      )
    })
    act(() => row('One').focus())
    key(row('One'), 'ArrowDown')
    expect(document.activeElement).toBe(row('Two'))
    key(row('Two'), 'ArrowUp')
    expect(document.activeElement).toBe(row('One'))
    key(row('One'), 'End')
    expect(document.activeElement).toBe(row('Three'))
    key(row('Three'), 'Home')
    expect(document.activeElement).toBe(row('One'))
  })

  it('Escape closes the composed menu through its owning surface', () => {
    const close = vi.fn()
    act(() => {
      root.render(
        <Menu close={close}>
          <MenuItem label="One" onSelect={() => {}} />
        </Menu>,
      )
    })
    act(() => row('One').focus())
    key(row('One'), 'Escape')
    expect(close).toHaveBeenCalledOnce()
  })
})

describe('Submenu', () => {
  it('opens a flyout from a context menu', () => {
    act(() => {
      root.render(
        <ContextMenu at={{ x: 10, y: 10 }} label="Actions" onClose={() => {}}>
          <Submenu label="Move">
            <MenuItem label="Move up" onSelect={() => {}} />
          </Submenu>
        </ContextMenu>,
      )
    })
    const move = row('Move')
    expect(move.getAttribute('aria-expanded')).toBe('false')
    click(move)
    expect(move.getAttribute('aria-expanded')).toBe('true')
    expect(row('Move up')).toBeDefined()
  })

  it('opens on click, lists its rows, and closes the whole menu when one is taken', () => {
    const close = vi.fn()
    const pick = vi.fn()
    act(() => {
      root.render(
        <Menu close={close}>
          <Submenu label="Effort" value="Medium">
            <MenuItem label="Low" selected={false} onSelect={pick} />
            <MenuItem label="Medium" selected onSelect={pick} />
          </Submenu>
        </Menu>,
      )
    })
    expect(rows().map((button) => button.textContent)).toEqual(['EffortMedium'])
    // One chevron: the vendored trigger used to draw a second beside the row's own.
    expect(row('Effort').querySelectorAll('svg')).toHaveLength(1)
    expect(row('Effort').getAttribute('aria-expanded')).toBe('false')
    click(row('Effort'))
    expect(row('Effort').getAttribute('aria-expanded')).toBe('true')
    expect(rows()).toHaveLength(3)
    click(row('Low'))
    expect(pick).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledOnce()
  })

  it('→ opens it and ← closes it, returning focus to the row', () => {
    act(() => {
      root.render(
        <Menu close={() => {}}>
          <Submenu label="More models">
            <MenuItem label="Tiny" selected={false} onSelect={() => {}} />
          </Submenu>
        </Menu>,
      )
    })
    act(() => row('More models').focus())
    key(row('More models'), 'ArrowRight')
    expect(row('More models').getAttribute('aria-expanded')).toBe('true')
    const tiny = row('Tiny')
    act(() => tiny.focus())
    key(tiny, 'ArrowLeft')
    expect(row('More models').getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(row('More models'))
  })

  it('↓ on its row moves on to the next row and leaves the flyout shut', () => {
    // ↑ and ↓ belong to the menu the row is in. Base UI cannot find that
    // menu's orientation — the flyout has no parent in its floating tree —
    // and took ↓ for a way into the flyout, so no row below could be reached.
    act(() => {
      root.render(
        <Menu close={() => {}}>
          <Submenu label="Effort">
            <MenuItem label="Low" selected={false} onSelect={() => {}} />
          </Submenu>
          <MenuItem label="Manage" onSelect={() => {}} />
        </Menu>,
      )
    })
    act(() => row('Effort').focus())
    key(row('Effort'), 'ArrowDown')
    expect(document.activeElement).toBe(row('Manage'))
    expect(row('Effort').getAttribute('aria-expanded')).toBe('false')
  })

  it('↓ on its row stops where the menu’s own ↓ stops: on a row disabled for a reason, past one that cannot take the focus', () => {
    // The choices come in groups, as a select's do.
    act(() => {
      root.render(
        <Menu close={() => {}}>
          <Submenu label="Effort">
            <MenuItem label="Low" selected={false} onSelect={() => {}} />
          </Submenu>
          <div>
            <MenuLabel>Cloud</MenuLabel>
            <MenuItem label="Terra" selected={false} disabled="Needs a plan." onSelect={() => {}} />
            <MenuItem label="Sol" selected={false} onSelect={() => {}} />
          </div>
          <div>
            <MenuLabel>Local</MenuLabel>
            <MenuItem label="Mini" selected={false} disabled="Needs a plan." onSelect={() => {}} />
            <MenuItem label="Nano" selected={false} onSelect={() => {}} />
          </div>
        </Menu>,
      )
    })
    // The menu's own ↓ stops on a row disabled for a reason — it keeps the
    // focus, so the reason can be read — and so does ↓ on the row.
    act(() => row('Sol').focus())
    key(row('Sol'), 'ArrowDown')
    expect(document.activeElement).toBe(row('Mini'))
    act(() => row('Effort').focus())
    key(row('Effort'), 'ArrowDown')
    expect(document.activeElement).toBe(row('Terra'))
    expect(row('Effort').getAttribute('aria-expanded')).toBe('false')

    // None of this app's rows is natively disabled, but one that cannot take
    // the focus — natively disabled, or not drawn — the menu passes by, and
    // so does the row.
    row('Terra').disabled = true
    row('Mini').disabled = true
    act(() => row('Sol').focus())
    key(row('Sol'), 'ArrowDown')
    expect(document.activeElement).toBe(row('Nano'))
    act(() => row('Effort').focus())
    key(row('Effort'), 'ArrowDown')
    expect(document.activeElement).toBe(row('Sol'))
    row('Sol').style.display = 'none'
    act(() => row('Effort').focus())
    key(row('Effort'), 'ArrowDown')
    expect(document.activeElement).toBe(row('Nano'))
  })

  it('↓ on the last row goes round to the first row the menu can focus', () => {
    act(() => {
      root.render(
        <Menu close={() => {}}>
          <MenuItem label="Gone" onSelect={() => {}} />
          <MenuItem label="Locked" disabled="Not on this plan." onSelect={() => {}} />
          <MenuItem label="Plain" onSelect={() => {}} />
          <Submenu label="Effort">
            <MenuItem label="Low" selected={false} onSelect={() => {}} />
          </Submenu>
        </Menu>,
      )
    })
    row('Gone').disabled = true
    act(() => row('Effort').focus())
    key(row('Effort'), 'ArrowDown')
    expect(document.activeElement).toBe(row('Locked'))
    expect(row('Effort').getAttribute('aria-expanded')).toBe('false')
  })

  it('→ lands past a first row that cannot take the focus', async () => {
    act(() => {
      root.render(
        <Menu close={() => {}}>
          <Submenu label="Effort">
            <div hidden><MenuItem label="Gone" selected={false} onSelect={() => {}} /></div>
            <MenuItem label="Low" selected={false} onSelect={() => {}} />
          </Submenu>
        </Menu>,
      )
    })
    await frame()
    act(() => row('Effort').focus())
    key(row('Effort'), 'ArrowRight')
    await frame()
    expect(row('Effort').getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement).toBe(row('Low'))
  })

  it('→ waits a few frames for a first row the flyout draws late', async () => {
    const Later = () => {
      const [ready, setReady] = useState(false)
      useEffect(() => {
        const frame = requestAnimationFrame(() => setReady(true))
        return () => cancelAnimationFrame(frame)
      }, [])
      return ready ? (
        <MenuItem label="Deep" selected={false} onSelect={() => {}} />
      ) : (
        <MenuNote>Reading the levels…</MenuNote>
      )
    }
    act(() => {
      root.render(
        <Menu close={() => {}}>
          <Submenu label="Effort">
            <Later />
          </Submenu>
        </Menu>,
      )
    })
    await frame()
    act(() => row('Effort').focus())
    key(row('Effort'), 'ArrowRight')
    await frame()
    await frame()
    await frame()
    expect(row('Effort').getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement).toBe(row('Deep'))
  })

  it('→ leaves the focus in a flyout that took it itself — its filter field', async () => {
    act(() => {
      root.render(
        <Menu close={() => {}}>
          <Submenu label="More models">
            {/* eslint-disable-next-line jsx-a11y/no-autofocus */}
            <Search size="compact" icon="filter" autoFocus placeholder="Type to filter" value="" onChange={() => {}} />
            <MenuItem label="Tiny" selected={false} onSelect={() => {}} />
          </Submenu>
        </Menu>,
      )
    })
    await frame()
    act(() => row('More models').focus())
    key(row('More models'), 'ArrowRight')
    await frame()
    await frame()
    expect(row('More models').getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement).toBe(document.querySelector('input[placeholder="Type to filter"]'))
  })

  it('→ opens it onto its first choice, past the note above it', async () => {
    act(() => {
      root.render(
        <Menu close={() => {}}>
          <Submenu label="Effort">
            <MenuNote>How hard the model thinks before answering.</MenuNote>
            <MenuItem label="Low" selected={false} onSelect={() => {}} />
            <MenuItem label="High" selected onSelect={() => {}} />
          </Submenu>
        </Menu>,
      )
    })
    // The menu settles first — Base UI focuses a level a frame after it opens.
    await frame()
    act(() => row('Effort').focus())
    key(row('Effort'), 'ArrowRight')
    await frame()
    expect(row('Effort').getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement).toBe(row('Low'))
  })

  it('stays open while the pointer leaves its row on the way to it', async () => {
    act(() => {
      root.render(
        <Menu close={() => {}}>
          <MenuItem label="Plain" onSelect={() => {}} />
          <Submenu label="Effort">
            <MenuItem label="Low" selected={false} onSelect={() => {}} />
          </Submenu>
        </Menu>,
      )
    })
    click(row('Effort'))
    const effort = row('Effort')
    act(() => effort.focus())
    expect(effort.getAttribute('aria-expanded')).toBe('true')
    // The pointer leaves the row for the menu around it — the way to a flyout
    // always crosses the row's edge, and Base UI answers a row losing the
    // pointer by focusing the menu itself.
    const level = effort.closest('[role="menu"]')
    if (!level) throw new Error('the row is not in a menu')
    act(() => {
      level.dispatchEvent(new MouseEvent('pointermove', { bubbles: true }))
      effort.dispatchEvent(new MouseEvent('pointerout', { bubbles: true, relatedTarget: level }))
    })
    await act(async () => {})
    expect(effort.getAttribute('aria-expanded')).toBe('true')
    expect(row('Low')).toBeTruthy()
  })

  it('hovering a sibling row closes it', async () => {
    vi.useFakeTimers()
    act(() => {
      root.render(
        <Menu close={() => {}}>
          <MenuItem label="Plain" onSelect={() => {}} />
          <Submenu label="Effort">
            <MenuItem label="Low" selected={false} onSelect={() => {}} />
          </Submenu>
        </Menu>,
      )
    })
    click(row('Effort'))
    expect(row('Effort').getAttribute('aria-expanded')).toBe('true')
    act(() => {
      row('Plain').dispatchEvent(new MouseEvent('mousemove', { bubbles: true }))
    })
    await act(async () => { await vi.advanceTimersByTimeAsync(500) })
    expect(row('Effort').getAttribute('aria-expanded')).toBe('false')
  })
})

describe('Tab and Shift+Tab in a Popover’s menu', () => {
  /*
    Tab and Shift+Tab leave a menu and close every level of it (WAI-ARIA APG,
    menu pattern). A menu here stands in the tab order where Base UI puts its
    Popover: just after the trigger. So Tab moves on to what follows the
    trigger, and Shift+Tab comes back to the trigger itself.
  */
  const inPopover = (menu: (close: () => void) => ReactNode): void => {
    act(() => {
      root.render(
        <>
          <button type="button">Before</button>
          <Popover label="Model" title="Model and reasoning">
            {menu}
          </Popover>
          <button type="button">After</button>
        </>,
      )
    })
  }
  const trigger = (): HTMLButtonElement => {
    const button = document.querySelector<HTMLButtonElement>('[data-slot="popover-trigger"]')
    if (!button) throw new Error('no trigger')
    return button
  }
  const open = async (): Promise<void> => {
    act(() => trigger().focus())
    click(trigger())
    // Base UI focuses the menu a frame after it opens.
    await frame()
  }

  it('Tab from a row closes the menu and moves on past its trigger', async () => {
    inPopover((close) => (
      <Menu close={close}>
        <MenuItem label="One" onSelect={() => {}} />
        <MenuItem label="Two" onSelect={() => {}} />
      </Menu>
    ))
    await open()
    key(document.activeElement!, 'ArrowDown')
    expect(document.activeElement).toBe(row('One'))

    // The browser stops next on the focus guard Base UI keeps after the menu,
    // which sends the focus on to the menu's trigger — and this menu, opened
    // by its Popover, has none. The focus stayed on the guard, an invisible
    // span, and the menu stayed open.
    tab()
    expect(onFocusGuard()).toBe(false)
    expect(document.activeElement).toBe(row('After'))
    await frame()
    expect(trigger().getAttribute('aria-expanded')).toBe('false')
    expect(document.querySelector('[role="menu"]')).toBeNull()
  })

  it('Tab from a flyout’s row leaves both levels for the same place', async () => {
    inPopover((close) => (
      <Menu close={close}>
        <Submenu label="Effort">
          <MenuItem label="Low" selected={false} onSelect={() => {}} />
          <MenuItem label="High" selected onSelect={() => {}} />
        </Submenu>
        <MenuItem label="Manage" onSelect={() => {}} />
      </Menu>
    ))
    await open()
    act(() => row('Effort').focus())
    key(row('Effort'), 'ArrowRight')
    await frame()
    expect(document.activeElement).toBe(row('Low'))

    tab()
    expect(onFocusGuard()).toBe(false)
    expect(document.activeElement).toBe(row('After'))
    await frame()
    expect(trigger().getAttribute('aria-expanded')).toBe('false')
    expect(document.querySelector('[role="menu"]')).toBeNull()
  })

  it('Tab walks a panel’s own buttons, and past the last one leaves the menu the same way', async () => {
    // The plan meters' menus hold plain buttons, not rows: Tab is how the
    // keyboard gets from one to the next, and it has to keep doing that.
    inPopover((close) => (
      <Menu close={close}>
        <div>
          <button type="button">First</button>
          <button type="button">Second</button>
        </div>
      </Menu>
    ))
    await open()
    expect(document.activeElement).toBe(row('First'))
    tab()
    expect(document.activeElement).toBe(row('Second'))
    tab()
    expect(onFocusGuard()).toBe(false)
    expect(document.activeElement).toBe(row('After'))
    await frame()
    expect(trigger().getAttribute('aria-expanded')).toBe('false')
  })

  it('Tab off the end of a menu with nothing after it on the page closes it, and the focus leaves the guard', async () => {
    const close = vi.fn()
    act(() => {
      root.render(
        <Menu close={close}>
          <MenuItem label="One" onSelect={() => {}} />
        </Menu>,
      )
    })
    await frame()
    act(() => row('One').focus())
    tab()
    expect(onFocusGuard()).toBe(false)
    expect(close).toHaveBeenCalledOnce()
  })

  it('Tab from a menu with no Popover around it goes where the browser would — past what cannot take the focus — and closes it', async () => {
    // Every menu in the app is opened by a Popover, whose guard closes it and
    // moves on. A host without one gets the same contract from the menu: the
    // focus goes to the next stop, and the owner is told to close.
    const sheet = document.head.appendChild(document.createElement('style'))
    sheet.textContent = '.undrawn { display: none }'
    const close = vi.fn()
    act(() => {
      root.render(
        <>
          <Menu close={close}>
            <MenuItem label="One" onSelect={() => {}} />
          </Menu>
          <button type="button" tabIndex={-1}>Off the tab order</button>
          <button type="button" disabled>Disabled</button>
          <button type="button" className="undrawn">Not drawn</button>
          <div inert>
            <button type="button">Inert</button>
          </div>
          {/* Visited before every stop with no tabindex, so never the one after this. */}
          <button type="button" tabIndex={2}>Earlier in the order</button>
          <button type="button">Next stop</button>
        </>,
      )
    })
    await frame()
    act(() => row('One').focus())
    tab()
    expect(onFocusGuard()).toBe(false)
    expect(document.activeElement).toBe(row('Next stop'))
    expect(close).toHaveBeenCalledOnce()
    sheet.remove()
  })

  it('with nothing after its trigger, Tab still closes a Popover’s menu and leaves the focus on something on the page', async () => {
    act(() => {
      root.render(
        <>
          <button type="button">Before</button>
          <Popover label="Model" title="Model and reasoning">
            {(close) => (
              <Menu close={close}>
                <MenuItem label="One" onSelect={() => {}} />
              </Menu>
            )}
          </Popover>
        </>,
      )
    })
    await open()
    key(document.activeElement!, 'ArrowDown')
    expect(document.activeElement).toBe(row('One'))

    tab()
    expect(onFocusGuard()).toBe(false)
    await frame()
    expect(trigger().getAttribute('aria-expanded')).toBe('false')
    expect(document.querySelector('[role="menu"]')).toBeNull()
    // Base UI's rule for leaving a Popover, as everywhere else in the app: on
    // round to the first stop.
    expect(document.activeElement).toBe(row('Before'))
  })

  it('Shift+Tab from a row closes the menu and gives its trigger the focus', async () => {
    // Base UI answers Shift+Tab in a menu by closing it and focusing the
    // menu's trigger; with none to focus, the key did nothing at all.
    const close = vi.fn()
    inPopover((closePopover) => (
      <Menu
        close={() => {
          close()
          closePopover()
        }}
      >
        <MenuItem label="One" onSelect={() => {}} />
        <MenuItem label="Two" onSelect={() => {}} />
      </Menu>
    ))
    await open()
    key(document.activeElement!, 'ArrowDown')
    key(row('One'), 'ArrowDown')
    expect(document.activeElement).toBe(row('Two'))

    tab({ shift: true })
    expect(close).toHaveBeenCalledOnce()
    await frame()
    expect(trigger().getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(trigger())
  })

  it('Shift+Tab in a flyout still only closes the flyout, and its row has the focus', async () => {
    // Base UI's own rule for a flyout, and not the missing trigger's doing:
    // it is kept.
    const close = vi.fn()
    act(() => {
      root.render(
        <Menu close={close}>
          <Submenu label="Effort">
            <MenuItem label="Low" selected={false} onSelect={() => {}} />
          </Submenu>
        </Menu>,
      )
    })
    await frame()
    act(() => row('Effort').focus())
    key(row('Effort'), 'ArrowRight')
    await frame()
    expect(document.activeElement).toBe(row('Low'))
    tab({ shift: true })
    expect(row('Effort').getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(row('Effort'))
    expect(close).not.toHaveBeenCalled()
  })
})

describe('ContextMenu', () => {
  it('renders through the Base UI fixed positioner at the point it was asked for, and nothing when it was not', async () => {
    const onClose = vi.fn()
    act(() => {
      root.render(
        <ContextMenu at={null} label="Actions" onClose={onClose}>
          <MenuItem label="Pin" onSelect={() => {}} />
        </ContextMenu>,
      )
    })
    expect(document.querySelector('[role="menu"]')).toBeNull()
    act(() => {
      root.render(
        <ContextMenu at={{ x: 40, y: 50 }} label="Actions" onClose={onClose}>
          <MenuItem label="Pin" onSelect={() => {}} />
        </ContextMenu>,
      )
    })
    const panel = document.querySelector<HTMLElement>('[role="menu"]')
    expect(panel?.getAttribute('aria-label')).toBe('Actions')
    const positioner = document.querySelector<HTMLElement>('[data-slot="dropdown-menu-positioner"]')
    expect(positioner?.style.position).toBe('fixed')
    // The first row takes focus so the keyboard works at once.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(document.activeElement).toBe(row('Pin'))
  })

  it('closes on Escape, on a click outside, and when a row is taken', async () => {
    const onClose = vi.fn()
    const pin = vi.fn()
    const render = () =>
      act(() => {
        root.render(
          <ContextMenu at={{ x: 10, y: 10 }} label="Actions" onClose={onClose}>
            <MenuItem label="Pin" onSelect={pin} />
          </ContextMenu>,
        )
      })
    render()
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })
    expect(onClose).toHaveBeenCalledTimes(1)
    // Escape gave the focus back, out of the menu, and Base UI ignores a
    // press outside in the same task as focus leaving from inside
    // (`insideReactTree`, cleared by a 0ms timeout). A click never shares
    // the key's task; this one waits its turn too.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })

    act(() => {
      document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
    })
    expect(onClose).toHaveBeenCalledTimes(2)

    act(() => {
      row('Pin').dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
    })
    expect(onClose).toHaveBeenCalledTimes(2)

    click(row('Pin'))
    expect(pin).toHaveBeenCalledOnce()
    expect(onClose).toHaveBeenCalledTimes(3)
  })

  it('asked to give focus back, it gives it to what had it before the menu took it — and only when asked', async () => {
    /* It opens at a point, with no trigger to return to. The floating sidebar
       keeps what had focus as the place to come back to, and a row unmounted
       in between is nowhere. */
    const before = document.body.appendChild(document.createElement('button'))
    act(() => before.focus())
    const onClose = vi.fn()
    act(() => {
      root.render(
        <ContextMenu at={{ x: 10, y: 10 }} label="Actions" onClose={onClose}>
          <MenuItem label="Pin" onSelect={() => {}} />
        </ContextMenu>,
      )
    })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(document.activeElement).toBe(row('Pin'))

    act(() => dismissOverlays())
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(row('Pin'))

    act(() => dismissOverlays({ returnFocus: true }))
    expect(onClose).toHaveBeenCalledTimes(2)
    expect(document.activeElement).toBe(before)
    before.remove()
  })

  it('Tab, Shift+Tab and Escape each close it and give the focus back to what had it', async () => {
    /* A context menu opens at a point, not from a place in the tab order, so
       leaving it by a key goes back to where the focus was. Tab stopped on
       Base UI's invisible guard after the menu, with the menu still open;
       Shift+Tab and Escape closed it and dropped the focus on the page. */
    const Harness = () => {
      const menu = useContextMenu()
      return (
        <>
          <button type="button" onContextMenu={menu.open}>
            Session
          </button>
          <button type="button">Next</button>
          <ContextMenu at={menu.at} label="Actions" onClose={menu.close}>
            <MenuItem label="Pin" onSelect={() => {}} />
            <MenuItem label="Rename" onSelect={() => {}} />
          </ContextMenu>
        </>
      )
    }
    act(() => {
      root.render(<Harness />)
    })
    const session = row('Session')
    for (const leave of [() => tab(), () => tab({ shift: true }), () => key(row('Pin'), 'Escape')]) {
      // The context-menu key: the event comes from the focused row, at no point.
      act(() => session.focus())
      act(() => {
        session.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
      })
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
      expect(document.activeElement).toBe(row('Pin'))

      leave()
      expect(onFocusGuard()).toBe(false)
      expect(document.activeElement).toBe(session)
      await frame()
      expect(document.querySelector('[role="menu"]')).toBeNull()
    }
  })

  it('opened from a row that has gone by the time Tab leaves it, Tab leaves for the page, not the guard', async () => {
    // Archived, or listed away, while its menu was open: the row it would
    // give the focus back to is not there.
    let listAway = (): void => {}
    const Harness = () => {
      const menu = useContextMenu()
      const [listed, setListed] = useState(true)
      listAway = () => setListed(false)
      return (
        <>
          {listed && (
            <button type="button" onContextMenu={menu.open}>
              Session
            </button>
          )}
          <ContextMenu at={menu.at} label="Actions" onClose={menu.close}>
            <MenuItem label="Pin" onSelect={() => {}} />
          </ContextMenu>
        </>
      )
    }
    act(() => {
      root.render(<Harness />)
    })
    act(() => row('Session').focus())
    act(() => {
      row('Session').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(document.activeElement).toBe(row('Pin'))
    act(() => listAway())
    expect(document.activeElement).toBe(row('Pin'))

    tab()
    expect(onFocusGuard()).toBe(false)
    expect(document.activeElement).toBe(document.body)
    await frame()
    expect(document.querySelector('[role="menu"]')).toBeNull()
  })

  it('opened while nothing had the focus, Tab leaves it for the page, not the guard', async () => {
    // What had the focus was the page itself, which a call to focus() cannot
    // give it back to.
    act(() => (document.activeElement as HTMLElement | null)?.blur())
    const onClose = vi.fn()
    act(() => {
      root.render(
        <ContextMenu at={{ x: 10, y: 10 }} label="Actions" onClose={onClose}>
          <MenuItem label="Pin" onSelect={() => {}} />
        </ContextMenu>,
      )
    })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(document.activeElement).toBe(row('Pin'))
    tab()
    expect(onFocusGuard()).toBe(false)
    expect(document.activeElement).toBe(document.body)
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('useContextMenu opens at the pointer and blocks the native menu', () => {
    const Harness = () => {
      const menu = useContextMenu()
      return (
        <div data-testid="target" onContextMenu={menu.open}>
          <ContextMenu at={menu.at} label="Session" onClose={menu.close}>
            <MenuItem label="Rename" onSelect={() => {}} />
            <MenuItem label="Archive" onSelect={() => {}} />
          </ContextMenu>
        </div>
      )
    }
    act(() => { root.render(<Harness />) })
    expect(document.querySelector('[role="menu"]')).toBeNull()
    const target = document.querySelector('[data-testid="target"]')!
    const event = new MouseEvent('contextmenu', { clientX: 77, clientY: 88, bubbles: true, cancelable: true })
    act(() => { target.dispatchEvent(event) })
    expect(event.defaultPrevented).toBe(true)
    const panel = document.querySelector<HTMLElement>('[role="menu"]')
    expect(panel).not.toBeNull()
    expect(document.querySelector<HTMLElement>('[data-slot="dropdown-menu-positioner"]')?.style.position).toBe('fixed')
    expect(row('Rename')).toBeDefined()
    expect(row('Archive')).toBeDefined()
  })
})

it('an empty contextual menu states that no actions apply and still dismisses with Escape', async () => {
  await act(async()=>root.render(<Popover label="Empty menu">{close=><Menu close={close}><>{null}{false}<>{undefined}</></></Menu>}</Popover>))
  click(row('Empty menu')); await frame()
  const menu = document.querySelector<HTMLElement>('[role="menu"]')!
  expect(menu.textContent).toBe('No actions here.')
  expect(menu.querySelectorAll('[role^="menuitem"]')).toHaveLength(0)
  key(menu,'Escape'); await frame()
  expect(document.querySelector('[role="menu"]')).toBeNull()
})

it('focuses the checked radio item when a Popover menu is opened by the keyboard', async () => {
  act(() => root.render(<Popover label="Choose size">{close => <Menu close={close}>
    <MenuItem label="Small" selected={false} onSelect={close} />
    <MenuItem label="Default" selected onSelect={close} />
    <MenuItem label="Large" selected={false} onSelect={close} />
  </Menu>}</Popover>))
  const trigger = row('Choose size')
  trigger.focus()
  // The native click dispatched by keyboard activation has no click count.
  click(trigger)
  await frame()
  expect(document.activeElement).toBe(row('Default'))
})
