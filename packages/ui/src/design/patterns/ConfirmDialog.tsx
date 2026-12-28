import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ComponentProps, type KeyboardEvent, type ReactNode } from 'react'

import { Button } from '../ui/button'
import { cn } from '../../lib/utils'
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogClose,
  AlertDialogTitle,
} from '../ui/alert-dialog'
import styles from './ConfirmDialog.module.css'
import { DIALOG_WIDTH, DialogBody, DialogFooter, DialogHead, modalSurfaceClass } from './ModalDialog'

/** What sequential navigation stops on, inside a confirm. */
const TABBABLE = 'a[href], button, input, select, textarea, [tabindex]'

/** The margin a lifted confirm keeps from the window's edges: the viewport's own `p-6`. */
const EDGE = 24

/**
 * How far to move a centred surface so its bottom edge stays where it was
 * first drawn while its content grows or shrinks, bounded by the window.
 */
const useFooterHold = (node: HTMLElement | null): number => {
  const [lift, setLift] = useState(0)
  useLayoutEffect(() => {
    if (!node || typeof ResizeObserver !== 'function') return
    let first: number | null = null
    const observer = new ResizeObserver(() => {
      const height = node.offsetHeight
      if (first === null) { first = height; return }
      // Centred, the bottom moves by half of what the height changed.
      const wanted = -(height - first) / 2
      const room = Math.max(0, (window.innerHeight - height) / 2 - EDGE)
      setLift(Math.round(Math.max(-room, Math.min(room, wanted))))
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [node])
  return lift
}

/**
 * "Are you sure?" — asked the same way every time.
 *
 * This exists because the app kept answering the same four questions
 * separately, and the answers drifted:
 *
 *   Where do the buttons go?      Bottom right, proceeding action rightmost.
 *   What does cancel say?         The verb for keeping things as they are —
 *                                 "Keep", not "Cancel". A person reading fast
 *                                 sees two verbs and picks; "Cancel" beside
 *                                 "Delete" reads as two ways to stop.
 *   Which one is default?         Neither. Nothing is focused, so Return does
 *                                 not delete anything.
 *   What does the body say?       What is destroyed and where it goes. Not
 *                                 "This cannot be undone" — say what happens,
 *                                 and the reader can tell that themselves.
 *
 * The rule is in one file, so the eleventh confirm cannot get it wrong by
 * copying the tenth.
 * A live update that removes the opener or disables confirmation can request
 * `focusCancel`, moving focus to the keeping verb while the question stays open.
 */
export const ConfirmDialog = ({
  title,
  confirmLabel,
  reserveConfirmLabel,
  reserveHeight = false,
  cancelLabel = 'Keep',
  tone = 'default',
  busy = false,
  busyLabel,
  pending = false,
  focusCancel = false,
  finalFocus,
  alternative,
  onConfirm,
  onCancel,
  children,
}: {
  title: string
  /** @deprecated Confirm dialogs share one anatomy and do not render leading icons. */
  icon?: ReactNode
  /** The verb for what happens — "Delete", "Remove worktree". Never "OK". */
  confirmLabel: string
  /** The longest label the action may adopt after checking what it will do. */
  reserveConfirmLabel?: string
  /** Hold both the heading and the footer while asynchronous details fill the scrolling body. */
  reserveHeight?: boolean
  /** The verb for leaving things alone. Only override with a better verb. */
  cancelLabel?: string
  /**
   * `destructive` — the trash glyph and the filled red verb — only for a confirm that
   * really destroys something: delete, remove, discard, forget, sign out. A
   * consent, an approval or a run asks in the ordinary tone, which is why it
   * is the default: the red look is chosen, never inherited.
   */
  tone?: 'destructive' | 'default'
  busy?: boolean
  busyLabel?: string
  /**
   * The dialog is still finding out what confirming would cost — reading the
   * folder, counting the files. The action stays visible and disabled rather
   * than absent, because a button that appears under a pointer already moving
   * towards it gets clicked by accident.
   */
  pending?: boolean
  /** Move focus to the keeping verb when a live update removes the opener or disables confirmation. */
  focusCancel?: boolean
  /** Override the return target when the action removes its own opener. */
  finalFocus?: ComponentProps<typeof AlertDialogContent>['finalFocus']
  /** A third answer, such as discarding edits while Save remains the primary action. */
  alternative?: { readonly label: string; readonly onClick: () => void }
  onConfirm: () => void
  onCancel: () => void
  /** What is destroyed and where it goes. One or two sentences. */
  children: ReactNode
}) => {
  const cancel = useRef<HTMLButtonElement>(null)
  const surface = useRef<HTMLDivElement>(null)
  const descriptionId = useId()
  /*
   * Tab goes the way the eye does: the close control and the body, then the
   * answers left to right — the verb for keeping things as they are before
   * the one that proceeds. The footer is painted `row-reverse` (the
   * proceeding verb is written first), so document order alone tabbed to
   * Discard before Keep (blind test, 2026-12-15). The surface holds the focus
   * until the person moves it, and stands just before Keep: the first Tab
   * from it goes there.
   */
  const tabInOrder = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey) return
    const box = surface.current
    if (!box) return
    const stops = [...box.querySelectorAll<HTMLElement>(TABBABLE)]
      .filter(each => each.tabIndex >= 0 && !(each as HTMLButtonElement).disabled && !each.closest('[inert], [hidden]'))
    const answers = stops.filter(each => each.closest('[data-slot="dialog-footer-actions"]'))
    const order = [...stops.filter(each => !answers.includes(each)), ...answers.reverse()]
    if (order.length === 0) return
    const from = event.target as HTMLElement
    const keep = cancel.current && order.includes(cancel.current) ? order.indexOf(cancel.current) : -1
    if (from === box && keep < 0) return
    const at = from === box ? (event.shiftKey ? keep : keep - 1) : order.indexOf(from)
    if (from !== box && at < 0) return
    const next = order[(at + (event.shiftKey ? -1 : 1) + order.length) % order.length]
    if (!next) return
    event.preventDefault()
    next.focus()
  }
  useEffect(() => {
    if (focusCancel && !busy) cancel.current?.focus()
  }, [focusCancel, busy])
  /*
   * The answers stay where they were drawn. A confirm is centred, so a body
   * that grows once its check comes back (Remove worktree's ignored files)
   * moved the footer down by half of it and the head up by the other half,
   * under a pointer already on its way to Keep (blind test, 2026-12-15). The
   * surface is lifted by what it grew, so it grows upward and its footer
   * holds still, as far as the window allows.
   */
  // The popup mounts after this component does, so the hold follows the node.
  const [node, setNode] = useState<HTMLDivElement | null>(null)
  const surfaceRef = useCallback((each: HTMLDivElement | null) => {
    surface.current = each
    setNode(each)
  }, [])
  const lift = useFooterHold(reserveHeight ? null : node)
  const [unread, setUnread] = useState(false)
  return (
  /*
   * Base UI's alert dialog, wearing the app's dialog classes.
   *
   * The shell used to be the ordinary `Dialog`, which closes when you press
   * the backdrop &mdash; right for a sheet you are reading, wrong for a
   * question you have to answer, and the reason a confirm could be dismissed
   * by a stray click without either verb being chosen. `role="alertdialog"`
   * also tells a screen reader this one is not passive.
   *
   * The surface itself takes the focus on open, which keeps the third rule
   * above: no control is focused, so a held Return does not delete anything.
   * Left to itself, Base UI focuses the first control, and the first control
   * here is the proceeding one &mdash; in a destructive confirm, the one that
   * deletes. Focus must still land inside: the confirm once moved it nowhere,
   * and when its opener was a menu row that closed behind it, Tab walked on
   * through the page under the scrim instead of reaching Keep.
   */
  <AlertDialog open onOpenChange={(next) => { if (!next) onCancel() }}>
    <AlertDialogContent
      /* The box is said once, as utilities: a column, bounded by the window,
         with no padding or gap of its own — header, body and footer pad
         themselves. The primitive's `grid gap-3 p-4` are utilities too, so
         `cn` drops them here. A module rule saying the same would tie with
         them, and which won depended on the order a build loaded the sheets:
         the preview drew every confirm with a second 16px frame. */
      className={reserveHeight ? modalSurfaceClass('sm', true)
        : cn(DIALOG_WIDTH.sm, 'flex max-h-(--hd-dialog-max-height) flex-col gap-0 overflow-hidden p-0')}
      ref={surfaceRef}
      tabIndex={-1}
      initialFocus={focusCancel ? cancel : () => surface.current}
      finalFocus={finalFocus}
      aria-describedby={descriptionId}
      onKeyDown={tabInOrder}
      {...(lift !== 0 ? { style: { translate: `0 ${lift}px` } } : {})}
    >
      <DialogHead
        title={title}
        tone={tone}
        Title={AlertDialogTitle}
        Close={AlertDialogClose}
        closeDisabled={busy}
      />
      {/* The body is the shared padded slot and the alert dialog's description:
          a confirm can hold a whole skill or command while the answers stay fixed. */}
      <DialogBody id={descriptionId} layout="reading" className={styles.confirmationBody} onFault={setUnread}>
        {children}
      </DialogBody>
      {/* The proceeding action is written first. The footer is `row-reverse`,
          so first in the markup paints rightmost &mdash; the first rule above.
          The keyboard goes by the painted order instead (`tabInOrder`): the
          surface holds the focus on open, and the first Tab from it goes to
          Keep, so a Tab and a Return keep things as they are. Written the
          other way round, every confirm in the app put the verb for leaving
          things alone where the pointer goes to proceed. */}
      <DialogFooter actions={
        <>
          {/* One act, in ink, or red when it destroys. The ways to keep things
              as they are wear the grey plate every second button wears. */}
          {/* What could not be shown was not read, so it is not agreed to. */}
          {!unread && <Button
            variant={tone === 'destructive' ? 'danger' : 'default'}
            onClick={onConfirm}
            disabled={busy || pending}
          >
            {reserveConfirmLabel === undefined ? (busy ? busyLabel ?? confirmLabel : confirmLabel) : (
              <span className={styles.confirmLabel}>
                <span aria-hidden="true" data-reserve-label={reserveConfirmLabel} />
                <span>{busy ? busyLabel ?? confirmLabel : confirmLabel}</span>
              </span>
            )}
          </Button>}
          {!unread && alternative && <Button variant="secondary" onClick={alternative.onClick} disabled={busy}>
            {alternative.label}
          </Button>}
          <Button ref={cancel} variant="secondary" onClick={onCancel} disabled={busy}>
            {cancelLabel}
          </Button>
        </>
      } />
    </AlertDialogContent>
  </AlertDialog>
  )
}
