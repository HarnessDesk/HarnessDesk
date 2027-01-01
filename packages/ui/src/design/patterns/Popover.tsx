import { forwardRef, isValidElement, useEffect, useImperativeHandle, useLayoutEffect, useId, useRef, useState, type HTMLAttributes, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type Ref, type RefObject } from 'react'

import { escapeSurface, onDismissOverlays, type DismissDetail } from '../../lib/overlays'
import {
  Popover as BasePopover,
  PopoverPopup,
  PopoverPortal,
  PopoverPositioner,
  PopoverTrigger,
} from '../ui/popover'
import { cn } from '@/lib/utils'

import { buttonEdge, buttonVariants } from '../ui/button'
import { floatingMotion } from '../ui/motion'

import { MenuPresentation, useMenuPresentation, type MenuIcons } from '../ui/menu-row'
import styles from './Popover.module.css'
import { isKeyboardMenuPress, MenuKeyboardOpening, registerMenu } from '../ui/popup-state'
import { useHeaderStatusGroup } from './HeaderStatusGroup'

/* The contract itself is in `lib/overlays.ts`, free of React so that anything
   can take part in it; it is re-exported here because this is the module the
   app has always asked for it by name. */
export { DISMISS_OVERLAYS, dismissOverlays } from '../../lib/overlays'
export type { DismissDetail } from '../../lib/overlays'

/**
 * Closes this floating thing when something takes the screen.
 *
 * Every menu owes this, and a menu that does not is a panel drawn over a window
 * that cannot be clicked through it — the board's card menu, until it took part
 * (#214). The handler is read fresh each time, so a caller may write it inline.
 */
export const useDismissOverlays = (
  active: boolean,
  onDismiss: (detail: DismissDetail) => void,
): void => {
  const held = useRef(onDismiss)
  held.current = onDismiss
  useEffect(() => {
    if (!active) return
    return onDismissOverlays((detail) => held.current(detail))
  }, [active])
}

/**
 * Answers Escape while it is the surface on top.
 *
 * Orders screen-level surfaces after nested menus and dialogs have had the
 * key. destination uses canonical dialog modality but explicitly delegates
 * Escape here, retaining the window stack's ordering and approval boundary.
 * Other dialogs consume Escape themselves; see `lib/overlays.ts`.
 */
export const useEscapeSurface = (active: boolean, close: () => void): void => {
  const held = useRef(close)
  held.current = close
  useEffect(() => {
    if (!active) return
    return escapeSurface(() => {
      held.current()
      return true
    })
  }, [active])
}

/**
 * A menu anchored to its trigger.
 *
 * Closes on outside click and on Escape, and returns focus to the trigger — the
 * baseline a menu has to meet to be usable from the keyboard.
 *
 * Base UI owns focus, outside press, Escape, collision handling and portal
 * placement. HarnessDesk keeps only the product policy: tone, layout and the
 * global "another surface took the window" dismissal event.
 */

/**
 * Does this node render any words of its own?
 *
 * Walks the tree rather than testing the top-level type, because a trigger's
 * label is nearly always a fragment — an icon and a span — and a fragment is
 * never a string however much text it contains. Elements are inspected through
 * their `children` prop; anything that is not a string, a number or a
 * container of those contributes nothing, which is the correct answer for an
 * icon.
 */
const hasText = (node: ReactNode): boolean => {
  if (node === null || node === undefined || typeof node === 'boolean') return false
  if (typeof node === 'string') return node.trim().length > 0
  if (typeof node === 'number') return true
  if (Array.isArray(node)) return node.some(hasText)
  if (isValidElement(node)) {
    return hasText((node.props as { children?: ReactNode }).children)
  }
  return false
}

/**
 * What a menu must stay inside: the scrolling body of the dialog its trigger sits in, else the window. A menu opened
 * from a dialog's form used to take the whole window as its room, so it opened over the dialog's footer — Start
 * covered — and ran off the dialog's foot with its own last rows cut (UX round 12-15, a New Team seat). Inside the
 * body it takes the side with room and, short of it, scrolls under `--available-height`, never over the footer.
 */
export const popoverBoundary = (trigger: Element | null | undefined): Element | undefined => {
  if (!trigger) return undefined
  // A menu opened from another menu's panel in a dialog (a seat's Runtime): that panel is portalled into the
  // dialog beside its body, not in it, so the body is found from the dialog. Without it the menu took the whole
  // window and ran 160px past the dialog's right edge (UX round 12-15).
  const nested = trigger.closest('[data-slot="popover-portal"]')?.closest('[data-slot="dialog-content"]')
    ?.querySelector('[data-slot="modal-dialog-body"]')
  return nested ?? trigger.closest('[data-slot="modal-dialog-body"], [data-slot="app-window"], [data-slot="fixed-shell"]') ?? undefined
}

export const Popover = ({
  label,
  title,
  'aria-label': ariaLabel,
  disabled = false,
  focusableWhenDisabled = false,
  reason,
  narrowed = false,
  drop = 'down',
  align = 'right',
  side,
  sideAlign,
  sideOffset = 6,
  tone = 'calm',
  fullWidth = false,
  panelWidth = 'content',
  icons = 'none',
  tightTrigger = false,
  triggerClassName,
  triggerVariant,
  triggerEdge,
  triggerRef,
  openRef,
  returnFocusTo,
  onOpenChange,
  children,
}: {
  label: ReactNode
  title?: string
  /** A stable control name when the visible label is a changing value. */
  'aria-label'?: string
  disabled?: boolean
  /** Retain a focus-return target while temporary work refuses new opens. */
  focusableWhenDisabled?: boolean
  reason?: string
  narrowed?: boolean
  /** Replaces the default trigger look, for a button that already has one. */
  triggerClassName?: string
  /**
   * A trigger that is a button of the system's own, drawn exactly as `Button`
   * draws that variant and size — its classes merged the way `Button` merges
   * them, so an outline keeps its edge. `triggerClassName` passes a class
   * through untouched, for the triggers that already carry a look of their own.
   */
  triggerVariant?: Parameters<typeof buttonVariants>[0]
  /** Align an icon-sized trigger's glyph with the row's text column. */
  triggerEdge?: 'start' | 'end'
  /** The trigger itself, for a caller that sends focus back to it. */
  triggerRef?: Ref<HTMLButtonElement>
  /** Opens this menu from a related action and gives keyboard focus to its choices. */
  openRef?: Ref<() => void>
  /**
   * Where focus goes when the menu closes, asked at that moment. A control
   * whose choice is a step on the way to something else — the composer's
   * place, picked before the message is sent — hands the keyboard on to that
   * thing, so the next key (Enter) does what it was going to do. `null` keeps
   * the default: back to the trigger. Given, it takes the place of the
   * `focusableWhenDisabled` return as well, so a trigger that may be disabled
   * needs its own answer here.
   */
  returnFocusTo?: () => HTMLElement | null
  /** Fill a row or column instead of shrinking the trigger to its label. */
  fullWidth?: boolean
  /** Remove horizontal inset and keep icon marks full-size in a tight trigger. */
  tightTrigger?: boolean
  /**
   * Every menu sizes to its content within the foundation's shared minimum
   * and maximum. `wide` gives nested choices the wide menu presentation, and
   * `columns` is the room for a few lists read side by side.
   */
  panelWidth?: 'content' | 'wide' | 'fixed' | 'trigger' | 'columns'
  icons?: MenuIcons
  onOpenChange?: (open: boolean) => void
  /** Colours the trigger by risk, for controls where neutral would mislead. */
  tone?: 'calm' | 'warn' | 'alert'
  /** `up` for controls near the bottom of the window, like the composer. */
  drop?: 'up' | 'down'
  /** Places a popup beside its trigger when the owning surface needs that relationship. */
  side?: 'top' | 'right' | 'bottom' | 'left'
  align?: 'left' | 'right'
  /** Aligns along the chosen side; otherwise the existing left/right contract decides. */
  sideAlign?: 'start' | 'center' | 'end'
  /** Leaves room between the trigger and the floating surface. */
  sideOffset?: number
  children: (close: () => void) => ReactNode
}) => {
  const grouped = useHeaderStatusGroup()
  const [open, setOpenState] = useState(false)
  const [keyboardOpening, setKeyboardOpening] = useState(false)
  const menuId = useRef(Symbol('popover-menu'))
  const externalReturnFocus = useRef<boolean | null>(null)
  useLayoutEffect(() => open ? registerMenu(menuId.current) : undefined, [open])
  // What the caller was last told, kept beside the state rather than read out
  // of an updater: an updater runs during render (twice, in StrictMode), and a
  // caller's `onOpenChange` sets the caller's own state — so telling it from
  // there updated one component while React was rendering another (#973).
  const told = useRef(false)
  const setOpen = (next: boolean): void => {
    if (next && disabled) return
    if (next) externalReturnFocus.current = null
    setOpenState(next)
    if (next === told.current) return
    told.current = next
    onOpenChange?.(next)
  }
  useImperativeHandle(openRef, () => () => {
    setKeyboardOpening(true)
    setOpen(true)
  })
  const trigger = useRef<HTMLButtonElement>(null)
  const edge = triggerEdge ? buttonEdge(triggerVariant?.size === 'icon-xs' ? 'icon-xs' : 'icon-sm', triggerEdge) : undefined
  const triggerClasses = triggerEdge || tightTrigger
    ? cn(
        triggerVariant ? buttonVariants(triggerVariant) : (triggerClassName ?? styles.trigger),
        edge?.className,
        // A tight composer slot: no horizontal inset, and the mark never shrinks.
        tightTrigger && 'px-0 justify-center [&_svg]:shrink-0',
      )
    : triggerVariant ? cn(buttonVariants(triggerVariant)) : (triggerClassName ?? styles.trigger)
  const triggerId = useId()
  const panel = useRef<HTMLDivElement>(null)
  const lastPanel = useRef<HTMLDivElement | null>(null)
  /*
    The side the panel first opened on, kept until it closes. Collision
    handling decides it once; a panel that re-measured itself while open —
    a choice checked, a row growing in the surface around its trigger — used
    to flip from above its trigger to below it mid-choice, landing over the
    footer it had been clear of (2026-12-15, New Team's Model menu). Short of
    room after that, it scrolls under `--available-height` on the side it
    took, rather than moving.
  */
  const [heldSide, setHeldSide] = useState<'top' | 'right' | 'bottom' | 'left' | null>(null)
  useLayoutEffect(() => {
    if (!open) { setHeldSide(null); return }
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        const placed = panel.current?.getAttribute('data-side')
        if (placed === 'top' || placed === 'right' || placed === 'bottom' || placed === 'left') setHeldSide(placed)
      })
    })
    return () => cancelAnimationFrame(frame)
  }, [open])

  /*
    A dialog opening is also a way of leaving. Menus have to outrank the
    modal layer — one opened *inside* Settings must be on top of it — so a
    menu left open behind a dialog paints over it and cannot be clicked,
    which reads as a broken window. Nothing else dismisses it: a dialog
    opened from the keyboard is not a pointerdown and not an Escape.

    Asked to (`returnFocus`), a menu holding focus gives it to its trigger
    on the way out, as Escape does. The floating sidebar asks: it gives
    focus back, when it goes, to whatever had it when it came, and a row
    unmounted in between is nowhere to give it back to. Settings and Usage
    let their canonical dialog move focus into the window instead, without
    a menu cleanup focusing behind it.
    Focus held anywhere else stays put either way.
  */
  useDismissOverlays(open, ({ returnFocus }) => {
    externalReturnFocus.current = returnFocus === true
    if (returnFocus === true && panel.current?.contains(document.activeElement)) trigger.current?.focus()
    setOpen(false)
  })

  return (
    // `hd-no-drag` because menus live in the window's chrome — the conversation
    // header, a pane strip — and those are drag regions. A drag region eats the
    // press: the window moves and the button only fires when the pointer
    // happened not to travel, which reads as a control that works every other
    // time. app-region is a property of a box, and this anchor is the box.
    <MenuPresentation icons={icons} wide={panelWidth === 'wide'}>
    <BasePopover
      open={open}
      onOpenChange={(next, details) => {
        setKeyboardOpening(next && isKeyboardMenuPress(details.event))
        if (!next && details.reason === 'escape-key') trigger.current?.focus()
        setOpen(next && !disabled)
      }}
    >
      <div className={`${styles.anchor} hd-no-drag`} data-drop={drop} data-align={align} data-full-width={fullWidth || undefined}>
        <PopoverTrigger
          ref={(node: HTMLButtonElement | null) => {
            trigger.current = node
            if (typeof triggerRef === 'function') triggerRef(node)
            else if (triggerRef) triggerRef.current = node
          }}
          id={triggerId}
          className={triggerClasses}
          style={edge?.style}
          {...(open ? { 'data-open': '' } : {})}
          data-tone={tone}
          data-filtered={narrowed || undefined}
          disabled={disabled && !focusableWhenDisabled}
          aria-disabled={disabled || undefined}
          title={grouped ? undefined : reason ?? title}
        /* Icon-only triggers use their title as a name. Outside a status
           group, words (including text in fragments) name themselves.
           Grouped triggers instead use the title to keep folded words and
           facts accessible without a second tooltip; their caller must
           include every visible word in that title, including countdowns,
           so voice commands can still match the control (WCAG 2.5.3). */
          aria-label={ariaLabel ?? (title !== undefined && (grouped || !hasText(label)) ? title : undefined)}
        >
          {label}
        </PopoverTrigger>
        <PopoverPortal container={trigger.current?.closest<HTMLElement>('[data-slot="dialog-content"]') ?? undefined}>
          <PopoverPositioner
            positionMethod="fixed"
            side={heldSide ?? side ?? (drop === 'up' ? 'top' : 'bottom')}
            align={sideAlign ?? (align === 'left' ? 'start' : 'end')}
            sideOffset={sideOffset}
            collisionPadding={8}
            // Base UI nests this portal beside the window's popup. Its
            // clipping ancestors therefore miss the window itself: a menu
            // near the bottom can open beyond it, under another surface.
            collisionBoundary={popoverBoundary(trigger.current)}
            /* A row unfolded may flip to the row's other side, never off to a
               third one: short of room it scrolls under `--available-height`,
               the way Base UI's own dropdowns do.
               Across, it slides into the window from its first frame on. Left to
               flip there, it drew on the trigger's other edge and jumped back
               once its side was held, since holding turns every flip off. */
            collisionAvoidance={heldSide ? { side: 'none', align: 'shift', fallbackAxisSide: 'none' }
              : panelWidth !== 'content' ? { align: 'shift', fallbackAxisSide: 'none' } : { align: 'shift' }}
            className={styles.positioner}
            style={panelWidth === 'trigger' ? { width: 'var(--anchor-width)' } : undefined}
          >
            <PopoverPopup
              ref={node => { panel.current = node; if (node) { lastPanel.current = node; node.addEventListener('focusin', retabOnReturn, true) } }}
              data-popup-kind={panelWidth === 'wide' ? 'wide-menu' : 'menu'}
              data-panel-width={panelWidth}
              data-menu-icons={icons}
              aria-labelledby={triggerId}
              className={cn(styles.panel, floatingMotion)}
              initialFocus={false}
              // A temporary refusal must remain a valid return target even
              // when the modal focus guard has already focused its dialog.
              // Respect any other control the person reached while closing.
              finalFocus={returnFocusTo ? () => {
                if (externalReturnFocus.current === false) return false
                const next = returnFocusTo()
                if (next) { next.focus({ preventScroll: true }); return next }
                return true
              } : focusableWhenDisabled ? () => {
                if (externalReturnFocus.current === false) return false
                const active = document.activeElement
                const dialog = trigger.current?.closest('[data-slot="dialog-content"]')
                if (active !== document.body && !lastPanel.current?.contains(active) && active !== dialog) return false
                // A nested popup's focus-out guard can suppress the manager's
                // queued return even for an explicit target. Restore only this
                // eligible target while the final-focus callback owns cleanup.
                trigger.current?.focus({ preventScroll: true })
                return trigger.current
              } : externalReturnFocus.current !== false}
            >
              <MenuKeyboardOpening.Provider value={open && keyboardOpening}>{children(() => setOpen(false))}</MenuKeyboardOpening.Provider>
            </PopoverPopup>
          </PopoverPositioner>
        </PopoverPortal>
      </div>
    </BasePopover>
    </MenuPresentation>
  )
}

/**
 * Gives a panel's controls their Tab stops back when focus returns to it from nowhere.
 *
 * Base UI takes a non-modal panel's controls out of the Tab order when focus
 * leaves the panel (to a menu opened from it, say) and puts them back only
 * when focus comes in from a named element. A menu that closes on Escape is
 * removed before its trigger is focused again, so focus comes back from no
 * element and every control in the panel stays out of the Tab order: Tab from
 * the seat's Runtime, after its menu closed, jumped past Model to the dialog's
 * close button, and an Enter there closed the whole New Team (UX round 12-15).
 * This is Base UI's own restore (`enableFocusInside`, the `data-tabindex` it
 * keeps), run for that one case.
 */
const retabOnReturn = (event: FocusEvent): void => {
  if (event.relatedTarget) return
  // Listened to natively, on the panel: that focus arrives while React is committing the menu's close, and
  // React's own focus handler does not see it.
  const portal = (event.currentTarget as HTMLElement).closest<HTMLElement>('[data-base-ui-portal]')
  portal?.querySelectorAll<HTMLElement>('[data-tabindex]').forEach(element => {
    const tabindex = element.dataset.tabindex
    delete element.dataset.tabindex
    if (tabindex) element.setAttribute('tabindex', tabindex)
    else element.removeAttribute('tabindex')
  })
}

export const PopoverGroupLabel = ({
  children,
  inset = true,
}: {
  children: ReactNode
  /** False when a containing row already owns the label's inset. */
  inset?: boolean
}) => (
  <div
    data-menu-group=""
    data-inset={String(inset)}
  >
    {children}
  </div>
)

/**
 * Lists that answer one question together, side by side in a `columns` panel: who sits, on which model, how hard it
 * thinks. Each scrolls on its own, so a long list never carries the others out of sight.
 */
export const PopoverColumns = ({ children }: { readonly children: ReactNode }) => {
  // Tab steps from one list to the next, as it does from one control to the next, landing on what is picked there. A
  // menu reads Tab as leaving it, so the step is taken before the menu hears of the key; off either end of the lists
  // the menu answers as it always does.
  const step = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'Tab') return
    const lists = [...event.currentTarget.children].filter(list => list.querySelector(COLUMN_ROW))
    const at = lists.findIndex(list => list.contains(event.target as Node))
    const next = at < 0 ? undefined : lists[at + (event.shiftKey ? -1 : 1)]
    if (!next) return
    event.preventDefault()
    event.stopPropagation()
    ;(next.querySelector<HTMLElement>(`${COLUMN_ROW}[aria-checked="true"]`) ?? next.querySelector<HTMLElement>(COLUMN_ROW))!.focus()
  }
  return <div className={styles.columns} onKeyDownCapture={step}>{children}</div>
}

const COLUMN_ROW = '[role^="menuitem"]:not([disabled]):not([aria-disabled="true"])'

export const PopoverColumn = ({ children }: { readonly children: ReactNode }) =>
  <div className={styles.column}>{children}</div>

/** One control under the lists, headed and inset as each of them is, so the panel reads down one edge. */
export const PopoverColumnsFoot = ({ label, children }: { readonly label: string; readonly children: ReactNode }) =>
  <div className={styles.columnsFoot}>
    <PopoverGroupLabel>{label}</PopoverGroupLabel>
    <div className={styles.columnsFootControl}>{children}</div>
  </div>

/** The floating plate shared by anchored menus and inline trigger pickers. */
export const PopoverSurface = forwardRef<
  HTMLDivElement,
  HTMLAttributes<HTMLDivElement> & {
    /** Constrain the plate to a composer trigger or a list inside a dialog. */
    limit?: 'trigger' | 'dialog-list'
    /** A typing picker escapes its anchor's scroll clip without taking focus. */
    anchor?: RefObject<HTMLElement | null>
    /** Lets a controlled typing picker clear its owner's active query. */
    onDismiss?: () => void
    /** Selection geometry, anchored by the same floating and dismissal policy. */
    rect?: DOMRect
  }
>(({ className, limit, anchor, rect, onDismiss, ...props }, ref) => {
  const { icons, wide } = useMenuPresentation()
  const menuId = useRef(Symbol('popover-surface'))
  useLayoutEffect(() => registerMenu(menuId.current), [])
  useDismissOverlays(Boolean(anchor || rect), () => onDismiss?.())
  const surface = <div
    ref={ref}
    {...props}
    data-slot="popover-surface"
    data-popup-kind={wide ? 'wide-menu' : 'menu'}
    data-menu-icons={icons}
    {...(limit ? { 'data-limit': limit } : {})}
    {...((anchor || rect) ? { 'data-anchor': '' } : {})}
    className={`${styles.panel}${className ? ` ${className}` : ''}`}
  />
  if (!anchor && !rect) return surface
  return (
    <BasePopover open modal={false} onOpenChange={open => { if (!open) onDismiss?.() }}>
      <PopoverPortal>
        <PopoverPositioner
          anchor={rect ? { getBoundingClientRect: () => rect } : anchor}
          positionMethod="fixed"
          side="top"
          align="start"
          sideOffset={6}
          collisionPadding={8}
          collisionBoundary={anchor?.current?.closest('[data-slot="app-window"], [data-slot="fixed-shell"]') ?? undefined}
          className={styles.positioner}
        >
          <PopoverPopup render={surface} initialFocus={false} finalFocus={false} onMouseDown={event => event.preventDefault()} />
        </PopoverPositioner>
      </PopoverPortal>
    </BasePopover>
  )
})
PopoverSurface.displayName = 'PopoverSurface'
