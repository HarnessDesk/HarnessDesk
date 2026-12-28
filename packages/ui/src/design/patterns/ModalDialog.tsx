import { useEffect, useRef, useState, type ComponentProps, type ComponentType, type ReactNode } from 'react'

import { CrossIcon } from '../../components/Icons'
import { cn } from '../../lib/utils'
import { buttonEdge, buttonVariants } from '../ui/button'
import {
  Dialog as DialogRoot,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '../ui/dialog'
import { Button } from '../ui/button'
import { dialogStackClass, DialogFormScope } from './DialogForm'
import { FaultBoundary } from './FaultBoundary'
import styles from './ModalDialog.module.css'

/** The cross stands on the dialog inset, as `DialogContent` draws its own. */
const CLOSE_EDGE = buttonEdge('icon-sm', 'end')

export const DIALOG_WIDTH = {
  sm: 'w-[min(460px,100%)] max-w-none sm:max-w-none',
  md: 'w-[min(520px,100%)] max-w-none sm:max-w-none',
  lg: 'w-[min(560px,100%)] max-w-none sm:max-w-none',
  xl: 'w-[min(620px,100%)] max-w-none sm:max-w-none',
  wide: 'w-[min(860px,100%)] max-w-none sm:max-w-none',
} as const

/**
 * The first control a person types into: a text field, a text area or a
 * select. A checkbox, a radio or a button is not a field — landing on one
 * would draw its ring on open and invite Space or Return to answer for you.
 */
const FIELD = [
  'input:not([type=hidden],[type=checkbox],[type=radio],[type=button],[type=submit],[type=reset],[type=range],[type=color],[type=file]):not(:disabled,[readonly])',
  'textarea:not(:disabled,[readonly])',
  'select:not(:disabled)',
].join(',')

/**
 * The head every dialog wears: its name, context, short description, and way out.
 *
 * `Dialog` draws it, and so does a sheet that lays out its own body — the
 * MCP detail — so a dialog's name is one step and one inset whichever of them
 * is open. The name is the title step (16/24, semibold).
 *
 * `aside` sits after the name on its line (a context chip); `children` are one
 * under it — an identifier, the sentence saying what the thing is. The way out
 * keeps to the name's line rather than drifting to the middle of a paragraph.
 */
export const DialogHead = ({
  title,
  aside,
  tone = 'default',
  Title = DialogTitle,
  Close = DialogClose,
  closeDisabled = false,
  scrollDescription = false,
  children,
}: {
  /** @deprecated Dialog titles share one anatomy and do not render leading icons. */
  icon?: ReactNode
  title: ReactNode
  aside?: ReactNode
  tone?: 'default' | 'destructive'
  /** Alert dialogs supply their matching Base UI primitives; the slot styling stays shared. */
  Title?: ComponentType<ComponentProps<typeof DialogTitle>>
  Close?: ComponentType<ComponentProps<typeof DialogClose>>
  closeDisabled?: boolean
  /** Unbounded host text gets a scroll region; authored consequences wrap whole. */
  scrollDescription?: boolean
  children?: ReactNode
}) => {
  const description = useRef<HTMLParagraphElement>(null)
  const [descriptionOverflows, setDescriptionOverflows] = useState(false)
  // Scrollable descriptions get one explicit keyboard stop across engines.
  // Short consequences stay in the ordinary title-to-controls Tab order.
  useEffect(() => {
    const node = description.current
    if (!node || !scrollDescription) { setDescriptionOverflows(false); return }
    let live = true
    const measure = () => { if (live) setDescriptionOverflows(node.scrollHeight > node.clientHeight) }
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(node)
    for (const child of node.children) observer?.observe(child)
    window.addEventListener('resize', measure)
    return () => { live = false; observer?.disconnect(); window.removeEventListener('resize', measure) }
  }, [children, scrollDescription])
  /* The title step, said as utilities so the preview and app render alike. */
  const name = (className: string | undefined) => (
    // A title is a name: it gives way at its end on one line, and the whole of it is on hover.
    <Title className={cn(className, 'truncate text-(length:--hd-text-lg) leading-(--hd-line-lg) font-semibold')} title={typeof title === 'string' ? title : undefined}>{title}</Title>
  )
  const lines = children != null || aside != null
  return (
    <div
      className={styles.header}
      data-slot="dialog-head"
      data-tone={tone === 'destructive' ? 'destructive' : undefined}
    >
      {lines ? (
        <div className={styles.heading}>
          <div className={styles.titleLine}>
            {name(styles.titleText)}
            {aside}
          </div>
          {children != null && (
            <DialogDescription
              ref={description}
              data-scroll={scrollDescription ? '' : undefined}
              tabIndex={scrollDescription && descriptionOverflows ? 0 : undefined}
              className={cn(styles.description, 'text-(--hd-secondary-foreground) text-(length:--hd-text-sm) leading-(--hd-line-sm)')}
            >
              {children}
            </DialogDescription>
          )}
        </div>
      ) : (
        name(styles.title)
      )}
      <Close
        className={cn(buttonVariants({ variant: 'ghost', size: 'icon-sm' }), CLOSE_EDGE.className, '-my-(--hd-space-0-5)')}
        style={CLOSE_EDGE.style}
        aria-label="Close"
        disabled={closeDisabled}
      >
        <CrossIcon />
      </Close>
    </div>
  )
}

/**
 * A dialog's body, which scrolls between the name and the buttons.
 *
 * Every body keeps the dialog inset at its sides; the head and the footer hold
 * the gaps above and below it, where a line is drawn while the body is cut.
 * `form` (what `Dialog`
 * draws unless it is `flush`) is the form stack: its children are 16px apart,
 * a `SectionHead` in it is a legend, and a `Rows` radio group is a compact
 * `ChoiceList`. `flush` changes the child grammar for a list; it does not
 * remove the body's inset. `reading` is an inset document or facts column.
 *
 * Content that cannot be drawn is held here, so the head and its way out stay.
 * `onFault` tells the dialog, which then offers no answer to what nobody read.
 */
export const DialogBody = ({
  layout = 'form',
  className,
  onFault,
  children,
  ...props
}: ComponentProps<'div'> & { layout?: 'form' | 'flush' | 'reading'; onFault?: (held: boolean) => void }) => (
  <div
    className={cn(styles.body, layout === 'form' ? dialogStackClass : undefined, className)}
    data-slot="modal-dialog-body"
    data-layout={layout}
    {...props}
  >
    {/* A flush body is a list, and a reading body a document: only a form
        body is a form. */}
    <FaultBoundary part="dialog" size="area" content={children} onFault={onFault}>
      {layout === 'form' ? <DialogFormScope>{children}</DialogFormScope> : children}
    </FaultBoundary>
  </div>
)

/** The footer, on the sheet's own ground, with an optional quiet link at the left and actions that wrap within the dialog at the right. */
export const DialogFooter = ({
  actions,
  aside,
  navigation,
  readingOrder,
}: {
  actions?: ReactNode
  aside?: ReactNode
  navigation?: ReactNode
  readingOrder?: boolean
}) => (
  <div className={styles.footer} data-slot="dialog-footer">
    {(navigation || aside) && (
      <div className={styles.footerLeading}>
        {navigation && (
          <nav className={styles.footerNavigation} data-slot="dialog-footer-navigation" aria-label="Start alternatives">
            {navigation}
          </nav>
        )}
        {aside && <span className={styles.footerAside}>{aside}</span>}
      </div>
    )}
    {actions && <div className={styles.footerActions} data-slot="dialog-footer-actions" data-reading-order={readingOrder || undefined}>{actions}</div>}
  </div>
)

/**
 * `true` reserves a fixed height while choices populate; `available` fills
 * the shared ceiling; `window` keeps the content's own height but lets it
 * grow to the window's bound (`--hd-dialog-max-height`) instead of stopping
 * at 720px — for a form that ends in a drawing, which a short window would
 * otherwise cut off under the footer. `window-reserved` takes that whole
 * bound from the first frame, for a form whose sections arrive after it opens:
 * a centred dialog that grows moves its top edge, and with it everything
 * under the pointer.
 */
type DialogHeight = boolean | 'available' | 'window' | 'window-reserved'

/**
 * The application dialog pattern: Base UI owns focus, dismissal, stacking,
 * the portal and accessibility; this layer owns HarnessDesk's header, body,
 * footer and measured sizes.
 *
 * The body is a form stack (`DialogForm`) unless it is `flush`: its children
 * are 16px apart, a `SectionHead` in it is a legend on the group it names,
 * and a `Rows` radio group of `RowChoice` rows is a compact `ChoiceList`.
 * The body keeps the dialog inset in every layout. A `flush` body is a list and
 * is not a form, so it keeps the page's parts inside that inset.
 */
/**
 * The surface `Dialog` wears — its width, its ceiling, a head and a body
 * that scrolls — for a sheet that composes `DialogContent` itself because it
 * needs what `Dialog` does not take (an embedded, non-modal specimen), so it
 * is drawn the same and moves with it.
 */
export const modalSurfaceClass = (size: keyof typeof DIALOG_WIDTH = 'sm', tall: DialogHeight = false): string => cn(
  DIALOG_WIDTH[size],
  'flex max-h-[min(80vh,720px)] flex-col gap-0 overflow-hidden rounded-(--hd-surface-radius) bg-(--hd-surface-fill) p-0 text-(--hd-popover-foreground) shadow-(--hd-surface-shadow)',
  tall === true && 'h-[min(62vh,560px)] max-h-[min(62vh,560px)]',
  tall === 'available' && 'h-full',
  tall === 'window' && 'max-h-(--hd-dialog-max-height)',
  tall === 'window-reserved' && 'h-(--hd-dialog-max-height) max-h-(--hd-dialog-max-height)',
)

export const Dialog = ({
  title,
  titleAside,
  description,
  scrollDescription = false,
  tone = 'default',
  size = 'sm',
  tall = false,
  flush = false,
  onClose,
  bodyPrelude,
  children,
  footer,
  footerAside,
  footerNavigation,
  footerReadingOrder,
  finalFocus,
  concealWhileNested = false,
}: {
  title: string
  /** @deprecated Dialog titles share one anatomy and do not render leading icons. */
  icon?: ReactNode
  titleAside?: ReactNode
  description?: ReactNode
  /** Opt unbounded host text into the head’s keyboard-scrollable region. */
  scrollDescription?: boolean
  tone?: 'default' | 'destructive'
  size?: keyof typeof DIALOG_WIDTH
  /** Reserve the full dialog height while asynchronous choices populate. */
  tall?: DialogHeight
  flush?: boolean
  onClose: () => void
  /** Optional first item inside the padded body, such as a path breadcrumb. */
  bodyPrelude?: ReactNode
  children?: ReactNode
  /** Write the proceeding action first; the footer paints it rightmost. */
  footer?: ReactNode
  footerAside?: ReactNode
  /** Navigation alternatives have no proceeding action; action footers retain their filled act. */
  footerNavigation?: ReactNode
  /** Render actions in the same order they appear in the document. */
  footerReadingOrder?: boolean
  /**
   * Where the keyboard goes once the dialog closes: by default back to what opened it. A dialog whose answer
   * moves the person somewhere else (a draft's composer) says `false` and hands the keyboard over itself.
   */
  finalFocus?: ComponentProps<typeof DialogContent>['finalFocus']
  /** Keep this dialog mounted for focus return while its nested dialog takes over the surface. */
  concealWhileNested?: boolean
}) => {
  const surface = useRef<HTMLDivElement>(null)
  const [unread, setUnread] = useState(false)

  return (
    <DialogRoot open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent
        ref={surface}
        /* The first field when there is one, so a dialog that asks for a
           name is ready for it; else a list of answers' one Tab stop, so a
           dialog that asks for a choice opens onto it (an attempt chooser's
           rows were past the first Tab, UX round 12-15); otherwise the
           surface, so Escape reaches it and a reader lands inside. The
           surface wears no ring (the primitive's `SURFACE_FOCUS`), whatever
           opened it. */
        initialFocus={() => surface.current?.querySelector<HTMLElement>(`[data-slot="modal-dialog-body"] :is(${FIELD})`)
          ?? surface.current?.querySelector<HTMLElement>('[data-slot="modal-dialog-body"] [role="radiogroup"] [role="radio"][tabindex="0"]:not(:disabled)')
          ?? surface.current}
        showCloseButton={false}
        finalFocus={finalFocus}
        aria-label={title}
        /* The ceiling is 80% of the window up to 720px: a form of a few
           fields and two short choice lists stands whole in a 900px window
           rather than scrolling its last answer out of sight (it was 72%,
           which cut Save as an Agent by 28px). `tall` states its own bound,
           and `cn` lets it replace the ceiling rather than tie with it. */
        className={cn(modalSurfaceClass(size, tall), concealWhileNested && 'data-[nested-dialog-open]:opacity-0')}
      >
        <DialogHead title={title} aside={titleAside} tone={tone} scrollDescription={scrollDescription}>{description}</DialogHead>
        {(children || bodyPrelude) && (
          <DialogBody layout={flush ? 'flush' : 'form'} onFault={setUnread}>
            {bodyPrelude != null && <div className={styles.bodyPrelude} data-slot="dialog-body-prelude">{bodyPrelude}</div>}
            {children}
          </DialogBody>
        )}
        {!unread && (footer || footerAside || footerNavigation) && (
          <DialogFooter actions={footer} aside={footerAside} navigation={footerNavigation} readingOrder={footerReadingOrder} />
        )}
      </DialogContent>
    </DialogRoot>
  )
}

/**
 * Holds a whole dialog that cannot be drawn, for the place that mounts it: a
 * dialog says so in its own shape, with one button, and its cross still closes
 * it. Closed, it stays away until `subject` — what the dialog is about — is
 * another. `onClose` is what the cross of the real dialog would do, so for a
 * question it is the answer that leaves things as they are.
 */
export const DialogBoundary = ({ subject, onClose, children }: {
  readonly subject?: unknown
  readonly onClose?: () => void
  readonly children: ReactNode
}) => {
  const [closed, setClosed] = useState<{ readonly subject: unknown } | null>(null)
  return <FaultBoundary part="dialog" size="area" subject={subject} onFault={() => setClosed(null)}
    fallback={({ sentence, label, again }) => closed && Object.is(closed.subject, subject) ? null
      : <Dialog title={sentence} onClose={() => { setClosed({ subject }); onClose?.() }} footer={<Button onClick={again}>{label}</Button>} />}>
    {children}
  </FaultBoundary>
}
