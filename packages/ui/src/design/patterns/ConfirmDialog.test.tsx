import { act, useState, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { compile } from 'tailwindcss'
import themeSheet from 'tailwindcss/theme.css?raw'
import utilitiesSheet from 'tailwindcss/utilities.css?raw'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'

import { ConfirmDialog } from './ConfirmDialog'

/**
 * Where a confirm's two buttons go, and where Tab takes you from the opener —
 * pinned.
 *
 * The footer is `row-reverse`, so the button written first paints rightmost.
 * ConfirmDialog once wrote Keep first: every confirm in the app painted the
 * verb for leaving things alone where the pointer goes to proceed, while the
 * component's comment and the footer's both said otherwise. Nothing failed,
 * because nothing looked.
 *
 * jsdom does no layout, so "rightmost" is read from the two things that decide
 * it — the tree order, and the footer's computed `flex-direction` from the
 * real stylesheet — rather than from either alone: a swap in the markup and a
 * change to the sheet each fail here on their own.
 *
 * The same order decides the keyboard. The surface takes the focus on open —
 * no control, so a held Return confirms nothing — and the first Tab from it
 * goes to Keep. Focus once stayed on the opener, outside the popup, and that
 * only worked while the opener sat right before the popup's focus guards:
 * opened from a menu row that closed behind it, Tab walked through the page
 * under the scrim. That path runs through the real guards here, from a real
 * opener, and from one that is gone.
 */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type Props = ComponentProps<typeof ConfirmDialog>

let container: HTMLDivElement
let root: Root

/*
 * The confirm's box is said as utilities (its sheet says only what no utility
 * on the same element says — Dialog.box.test.tsx), so the utilities it wears
 * are compiled by Tailwind itself, once, for every class both tones and the
 * waiting state put on screen, and kept in the document for the file.
 */
beforeAll(async () => {
  const probe = document.createElement('div')
  document.body.appendChild(probe)
  const probeRoot = createRoot(probe)
  const classes = new Set<string>()
  for (const props of [{ tone: 'destructive' as const }, { tone: 'default' as const, pending: true }]) {
    act(() => probeRoot.render(
      <ConfirmDialog title="Probe" confirmLabel="Go" onConfirm={() => {}} onCancel={() => {}} {...props}>
        <pre>probe</pre>
      </ConfirmDialog>,
    ))
    for (const element of document.querySelectorAll('[class]')) {
      for (const one of (element.getAttribute('class') ?? '').split(/\s+/)) if (one) classes.add(one)
    }
  }
  act(() => probeRoot.unmount())
  probe.remove()
  const compiler = await compile([themeSheet, utilitiesSheet].join('\n'), { base: '/' })
  const style = document.createElement('style')
  style.textContent = compiler.build([...classes])
  document.head.append(style)
})

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

/** Opens a confirm and returns its surface, which Base UI portals to the body. */
const open = (props: Partial<Props> = {}): HTMLElement => {
  act(() =>
    root.render(
      <ConfirmDialog
        title="Delete conversation"
        confirmLabel="Delete"
        onConfirm={() => {}}
        onCancel={() => {}}
        {...props}
      >
        The transcript goes, and the agent forgets it.
      </ConfirmDialog>,
    ),
  )
  const surface = document.querySelector<HTMLElement>('[role="alertdialog"]')
  if (!surface) throw new Error('the confirm did not open')
  return surface
}

const button = (surface: HTMLElement, label: string): HTMLButtonElement => {
  const found = [...surface.querySelectorAll('button')].find(
    (each) => each.textContent === label || each.getAttribute('aria-label') === label,
  )
  if (!found) throw new Error(`no "${label}" button`)
  return found
}

it('uses the Dialog primitive’s named small width', () => {
  const surface = open()
  expect(surface.className).toContain('w-[min(460px,100%)]')
  expect(surface.className).toContain('max-w-none')
})

/**
 * A flex row's children, left to right, as a browser paints them: the tree
 * order, reversed by `row-reverse`, with no `order` re-sorting any child. The
 * `display` check is the guard that the sheet arrived — stubbed, the footer
 * is a block, and every row would read as its tree order.
 */
const paintedLeftToRight = (row: HTMLElement): HTMLElement[] => {
  const style = getComputedStyle(row)
  expect(style.display).toBe('flex')
  const children = [...row.children] as HTMLElement[]
  for (const child of children) expect(getComputedStyle(child).order || '0').toBe('0')
  if (style.flexDirection === 'row-reverse') return children.reverse()
  expect(style.flexDirection || 'row').toBe('row')
  return children
}

/** The way every call site opens a confirm: a button sets state, the state renders it. */
const Harness = (props: Partial<Props>) => {
  const [shown, setShown] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setShown(true)}>
        Remove…
      </button>
      {shown && (
        <ConfirmDialog
          title="Delete conversation"
          confirmLabel="Delete"
          tone="destructive"
          onConfirm={() => {}}
          onCancel={() => setShown(false)}
          {...props}
        >
          The transcript goes, and the agent forgets it.
        </ConfirmDialog>
      )}
    </>
  )
}

/** Base UI moves focus off a guard on the next animation frame; wait that frame. */
const frame = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50))
  })

/** Focuses the opener and presses it, as a keyboard user would. */
const openFromOpener = async (props: Partial<Props> = {}) => {
  act(() => root.render(<Harness {...props} />))
  const opener = container.querySelector('button') as HTMLButtonElement
  opener.focus()
  act(() => opener.click())
  await frame()
  const surface = document.querySelector<HTMLElement>('[role="alertdialog"]')
  if (!surface) throw new Error('the confirm did not open')
  return { opener, surface }
}

it.each(['surface', 'confirm'])('can move focus from %s to Keep when confirmation becomes unavailable', async focused => {
  const { surface } = await openFromOpener()
  expect(document.activeElement).toBe(surface)
  if (focused === 'confirm') act(() => button(surface, 'Delete').focus())
  act(() => root.render(<Harness pending focusCancel />))
  await frame()
  expect(button(surface, 'Delete').disabled).toBe(true)
  expect(document.activeElement).toBe(button(surface, 'Keep'))
})

/**
 * Tab, as a browser takes it: focus moves to the next focusable element in
 * document order — Base UI's guards included, which sit beside the popup in
 * its portal, outside `[role="alertdialog"]` — and Base UI then gets a frame
 * to move it on. jsdom takes no step of sequential navigation itself, so that
 * one step is taken here; everything after the focus is Base UI's own code.
 * Nothing here sets a positive `tabindex`, so document order is the order.
 */
const pressTab = async (): Promise<void> => {
  const key = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
  act(() => { document.activeElement?.dispatchEvent(key) })
  if (key.defaultPrevented) {
    await frame()
    return
  }
  const stops = [
    ...document.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, [tabindex]'),
  ].filter((each) => each.tabIndex >= 0 && !(each as HTMLButtonElement).disabled)
  const at = stops.indexOf(document.activeElement as HTMLElement)
  const next = stops[at + 1] ?? stops[0]
  act(() => next?.focus())
  await frame()
}

it.each([
  // RemoveWorktree, the removals in Settings, signing out: the red verb and "Keep".
  { shape: 'a destructive confirm', props: { tone: 'destructive' }, proceed: 'Delete', stay: 'Keep' },
  // OptionConfirm: the ordinary tone, with a better verb for staying put.
  {
    shape: 'a default-tone confirm with its own verb for staying',
    props: { tone: 'default', confirmLabel: 'Enable metering', cancelLabel: 'Not now' },
    proceed: 'Enable metering',
    stay: 'Not now',
  },
] as const)('paints the proceeding action rightmost: $shape', ({ props, proceed, stay }) => {
  const surface = open(props)
  const go = button(surface, proceed)
  const keep = button(surface, stay)
  const footer = go.parentElement as HTMLElement
  expect(keep.parentElement).toBe(footer)

  expect(paintedLeftToRight(footer)).toEqual([keep, go])
})

/*
 * The destructive look is the one cue that means "this destroys something",
 * so it is chosen, never inherited (#900). Approving an Agent's attachments
 * and arming a trigger both arrived with a trash can and a red verb because
 * they said no tone at all.
 */
it('asks in the ordinary tone unless the caller says it destroys something', () => {
  const consent = open({ title: 'Arm this trigger', confirmLabel: 'Arm' })
  expect(consent.querySelector('[data-slot="dialog-head"]')?.hasAttribute('data-tone')).toBe(false)
  expect(button(consent, 'Arm').getAttribute('data-variant')).toBe('default')
  act(() => root.unmount())
  root = createRoot(container)

  const removal = open({ tone: 'destructive' })
  expect(removal.querySelector('[data-slot="dialog-head"]')?.getAttribute('data-tone')).toBe('destructive')
  expect(button(removal, 'Delete').getAttribute('data-variant')).toBe('danger')
})

it('proceeds from the right-hand button and keeps from the left-hand one', () => {
  const onConfirm = vi.fn()
  const onCancel = vi.fn()
  const surface = open({ onConfirm, onCancel })
  const [left, right] = paintedLeftToRight(button(surface, 'Delete').parentElement as HTMLElement)

  act(() => right?.click())
  expect(onConfirm).toHaveBeenCalledTimes(1)
  expect(onCancel).not.toHaveBeenCalled()

  act(() => left?.click())
  expect(onCancel).toHaveBeenCalledTimes(1)
})

it('uses the shared header close control to keep things as they are', () => {
  const onConfirm = vi.fn()
  const onCancel = vi.fn()
  const surface = open({ onConfirm, onCancel })

  act(() => button(surface, 'Close').click())

  expect(onCancel).toHaveBeenCalledTimes(1)
  expect(onConfirm).not.toHaveBeenCalled()
})

it('holds the action in its place while it waits', () => {
  // `pending`: still counting what confirming would cost. The button stays
  // where the pointer is heading rather than appearing there later.
  const surface = open({ pending: true })
  const go = button(surface, 'Delete')
  const keep = button(surface, 'Keep')
  expect(go.disabled).toBe(true)

  expect(paintedLeftToRight(go.parentElement as HTMLElement)).toEqual([keep, go])
})

it('hands Tab from the surface to Keep, then goes left to right to the proceeding action and round to Close', async () => {
  const { surface } = await openFromOpener()
  const go = button(surface, 'Delete')
  const keep = button(surface, 'Keep')
  const close = button(surface, 'Close')
  expect(document.activeElement).toBe(surface)

  await pressTab()
  // Control: whichever order the footer is written in, the first Tab lands on
  // one of the popup's own buttons — so the line after it is the order, not a
  // harness that never reached the popup.
  expect([go, keep]).toContain(document.activeElement)
  expect(document.activeElement).toBe(keep)

  // The safe verb before the one that proceeds, as they are painted (mara-44).
  await pressTab()
  expect(document.activeElement).toBe(go)

  await pressTab()
  expect(document.activeElement).toBe(close)

  await pressTab()
  expect(document.activeElement).toBe(keep)
  await pressTab()
  expect(document.activeElement).toBe(go)

  // And back the same way.
  const shiftTab = () => act(() => { document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true })) })
  shiftTab()
  expect(document.activeElement).toBe(keep)
  shiftTab()
  expect(document.activeElement).toBe(close)
})

it('never hands Tab to an action that is waiting', async () => {
  const { surface } = await openFromOpener({ pending: true })
  const keep = button(surface, 'Keep')

  await pressTab()
  expect(document.activeElement).toBe(keep)
  await pressTab()
  expect(document.activeElement).toBe(button(surface, 'Close'))
})

it('focuses no control when it opens, so a held Return confirms nothing', async () => {
  const surface = open()
  // Base UI places its initial focus a frame after opening. Wait that frame,
  // or this would pass before it had any chance to fail.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50))
  })
  expect(document.activeElement).toBe(surface)
  expect(document.activeElement?.closest('button')).toBeNull()
})

/** A menu row opens the confirm and closes behind it, as the Workspace menu does. */
const MenuHarness = () => {
  const [shown, setShown] = useState(false)
  return (
    <>
      {!shown && <button type="button" onClick={() => setShown(true)}>Remove this worktree</button>}
      <button type="button">Worktree setup</button>
      <button type="button">Conversation</button>
      {shown && (
        <ConfirmDialog title="Remove worktree" confirmLabel="Discard and remove" tone="destructive"
          onConfirm={() => {}} onCancel={() => setShown(false)}>
          Two files are not committed.
        </ConfirmDialog>
      )}
    </>
  )
}

it('keeps Tab inside the confirm when its opener closed behind it', async () => {
  act(() => root.render(<MenuHarness />))
  const opener = container.querySelector('button') as HTMLButtonElement
  opener.focus()
  act(() => opener.click())
  await frame()
  const surface = document.querySelector<HTMLElement>('[role="alertdialog"]')!
  expect(surface.contains(document.activeElement)).toBe(true)

  const visited: Element[] = []
  for (let step = 0; step < 4; step += 1) {
    await pressTab()
    visited.push(document.activeElement!)
  }
  expect(visited[0]).toBe(button(surface, 'Keep'))
  for (const each of visited) expect(surface.contains(each)).toBe(true)
})

it('keeps its answers where they were drawn when its body grows (mara-35)', async () => {
  const observers: (() => void)[] = []
  const original = globalThis.ResizeObserver
  globalThis.ResizeObserver = class { constructor(private readonly tell: () => void) { observers.push(() => this.tell()) } observe() { this.tell() } disconnect() {} unobserve() {} } as unknown as typeof ResizeObserver
  let height = 200
  const spy = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(() => height)
  try {
    const surface = open({ pending: true })
    expect(surface.style.translate).toBe('')
    // The check comes back with a warning: 114px more. Centred, the footer would drop 57px.
    height = 314
    act(() => { for (const tell of observers) tell() })
    expect(surface.style.translate).toBe('0 -57px')
  } finally {
    spy.mockRestore()
    globalThis.ResizeObserver = original
  }
})

it('a confirm holds whatever it is asked to confirm: the popup is bounded by the window, its body scrolls between a fixed header and footer, and code in it wraps', () => {
  act(() =>
    root.render(
      <ConfirmDialog title="Approve what this agent would load?" confirmLabel="Approve" tone="default" onConfirm={() => {}} onCancel={() => {}}>
        <pre data-testid="code">{`command: ${'x'.repeat(2000)}`}</pre>
      </ConfirmDialog>,
    ),
  )
  const surface = document.querySelector<HTMLElement>('[role="alertdialog"]')!
  const content = getComputedStyle(surface)
  // The utilities arrived — without them the popup would read as a block with no bound.
  expect(content.display).toBe('flex')
  expect(content.flexDirection).toBe('column')
  expect(content.maxHeight).toMatch(/--hd-dialog-max-height|100dvh/)
  const body = surface.querySelector<HTMLElement>('[data-slot="modal-dialog-body"]')!
  expect(getComputedStyle(body).overflowY).toBe('auto')
  expect(getComputedStyle(body).minHeight).toMatch(/^0(px)?$/)
  const code = surface.querySelector<HTMLElement>('[data-testid="code"]')!
  expect(getComputedStyle(code).whiteSpace).toBe('pre-wrap')
  expect(getComputedStyle(code).overflowWrap).toBe('anywhere')
  // Header and footer never give up their height to a tall body.
  for (const slot of ['dialog-head', 'dialog-footer']) {
    const part = surface.querySelector<HTMLElement>(`[data-slot="${slot}"]`)!
    expect(getComputedStyle(part).flexShrink).toBe('0')
  }
})

it('offers an independent middle action, tabbed to in the order it is painted', async () => {
  const discard = vi.fn(), save = vi.fn(), cancel = vi.fn()
  const surface = open({ confirmLabel: 'Save', cancelLabel: 'Cancel', onConfirm: save, onCancel: cancel,
    alternative: { label: "Don't save", onClick: discard } })
  const answers = [...surface.querySelectorAll<HTMLElement>('[data-slot="dialog-footer"] button')]
  expect(answers.map(node => node.textContent)).toEqual(['Save', "Don't save", 'Cancel'])
  expect(paintedLeftToRight(answers[0]!.parentElement!).map(node => node.textContent)).toEqual(['Cancel', "Don't save", 'Save'])
  await frame()
  const visited: (string | null)[] = []
  for (let step = 0; step < 3; step += 1) {
    await pressTab()
    visited.push(document.activeElement?.textContent ?? null)
  }
  expect(visited).toEqual(['Cancel', "Don't save", 'Save'])
  act(() => button(surface, "Don't save").click())
  expect(discard).toHaveBeenCalledOnce(); expect(save).not.toHaveBeenCalled(); expect(cancel).not.toHaveBeenCalled()
})
