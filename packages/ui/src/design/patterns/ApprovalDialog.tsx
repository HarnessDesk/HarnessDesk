import { forwardRef, useLayoutEffect, useState, type ComponentProps, type ReactNode } from 'react'

import { DecisionActionGroup, DecisionCard, DecisionCardContent } from './DecisionCard'
import { Button } from '../ui/button'
import { askForKeyboard, giveBack, requestGoes } from '../ui/typed-words'
import { DisclosureChevron } from '../ui/disclosure-chevron'
import { Keycap } from './Settings'
import {
  Dialog,
  DialogOverlay,
  DialogPopup,
  DialogPortal,
  DialogTitle,
  DialogViewport,
} from '../ui/dialog'
import styles from './ApprovalDialog.module.css'

export type ApprovalDialogAction = {
  id: string
  label: string
  description?: string
  icon?: ReactNode
  disabled?: boolean
  pending?: boolean
  /** Absent for an action that has no number key, such as one that opens a field. */
  shortcut?: number
  placement: 'safe' | 'proceed'
  /** It only opens something to read: not an answer, so it takes a press at once. */
  opens?: boolean
  onSelect: () => void
}

/** Explanatory copy inside an approval. */
export const ApprovalReason = ({ className, ...props }: ComponentProps<'p'>) => (
  <p data-slot="approval-reason" className={`${styles.reason} ${className ?? ''}`} {...props} />
)

/** Verbatim command, input or schema text inside an approval. */
export const ApprovalCode = ({ className, ...props }: ComponentProps<'pre'>) => (
  <pre data-slot="approval-code" className={`${styles.code} ${className ?? ''}`} {...props} />
)

/**
 * A path or a name wraps after its separators, never inside a word: a file
 * read as "Fi / le" or a folder cut mid-name is harder to check than one
 * broken at "/" (blind test round 9, G5). A segment longer than the line
 * still breaks, since the value must arrive whole.
 */
const breakAtSeparators = (text: string): ReactNode[] =>
  text.split(/(?<=[/\\])/).flatMap((part, index) => index === 0 ? [part] : [<wbr key={index} />, part])

/**
 * A compact labelled value that locates an approved action.
 *
 * `kind="folder"` is a place, not something a shell reads: it is set in the
 * interface's own type, the way every other branch, folder and file name in
 * the app is (`docs/design.md`), and only a command keeps the code face.
 */
export const ApprovalMeta = ({ label, kind = 'code', wrap, className, children, ...props }: ComponentProps<'div'> & {
  label: ReactNode
  kind?: 'code' | 'folder' | 'person'
  /** Show the complete value when it is part of the consent decision. */
  wrap?: boolean
}) => (
  <div data-slot="approval-meta" data-kind={kind} data-wrap={wrap || undefined} className={`${styles.meta} ${className ?? ''}`} {...props}>
    <span className={styles.metaLabel}>{label}</span>
    <span className={styles.metaValue}>{wrap && typeof children === 'string' ? breakAtSeparators(children) : children}</span>
  </div>
)

/** A file named by an approval, as a copyable path rather than prose. */
export const ApprovalFilePath = ({ className, ...props }: ComponentProps<'div'>) => (
  <div data-slot="approval-file-path" className={`${styles.filePath} ${className ?? ''}`} {...props} />
)

/** Files or hosts covered by a permission request. */
export const ApprovalPermissionList = ({ className, ...props }: ComponentProps<'ul'>) => (
  <ul data-slot="approval-permission-list" className={`${styles.permissionList} ${className ?? ''}`} {...props} />
)

/** The question an approval asks before its choice rows. */
export const ApprovalQuestionText = ({ className, ...props }: ComponentProps<'p'>) => (
  <p data-slot="approval-question" className={`${styles.questionText} ${className ?? ''}`} {...props} />
)

/** The consequence that earns a second line under an approval choice. */
export const ApprovalChoiceHint = ({ className, ...props }: ComponentProps<'span'>) => (
  <span data-slot="approval-choice-hint" className={`${styles.choiceHint} ${className ?? ''}`} {...props} />
)

/**
 * The pane-local approval surface. Base UI owns focus containment, Escape,
 * dismissal semantics, and screen-reader dialog behavior; this pattern keeps
 * the safety policy explicit and keeps the portal inside its conversation.
 * The warning mark hangs in a gutter; title and body share one text column
 * in both placements.
 *
 * A request comes up by itself, so its answers take no press of the pointer
 * until they have stood where they are for a moment (`useAnswerPress`);
 * `focusKey` names the request. A screen has nothing to remember.
 *
 * The overlay leaves the conversation readable: its scrim tints without a
 * blur and takes no pointer, only the surface does, and its layer sits under
 * the menus so the Inbox and other popovers open above a waiting request.
 *
 * `placement="docked"` is the same question as a card in the chat stream:
 * no scrim, no blur, no portal, not a dialog. The conversation scrolls the
 * whole request while the composer remains available below it. One filled
 * button identifies the primary action. A reviewed result leads with the
 * inspection action. Each visible choice retains its keyboard binding.
 *
 * `emphasis="even"` is for a grant of access, where no answer is the
 * default: every answer is drawn alike, so a bright "Allow" never outweighs
 * "Don't allow" (blind test K13).
 */
export const ApprovalDialog = forwardRef<HTMLDivElement, {
  title: string
  icon: ReactNode
  queue?: string
  focused: boolean
  focusKey: string
  actions: readonly ApprovalDialogAction[]
  beforeActions?: ReactNode
  /** Highlight an inspection action when reviewing a result. */
  dockPrimaryAction?: string
  review?: { disclosure: string; actionId: string; expanded: boolean; toggle: () => void }
  placement?: 'overlay' | 'docked'
  /** `even`: no answer is filled; a grant of access has no default answer. */
  emphasis?: 'primary' | 'even'
  /** Stand at the pane's top edge: a request nobody can answer must not lie over the composer's Stop. */
  clearComposer?: boolean
  surfaceEvents?: Pick<ComponentProps<'div'>, 'onPaste' | 'onDragEnter' | 'onDragOver' | 'onDragLeave' | 'onDrop'>
  children: ReactNode
}>(({
  title,
  icon,
  queue,
  focused,
  focusKey,
  actions,
  beforeActions,
  placement = 'overlay',
  emphasis = 'primary',
  clearComposer,
  dockPrimaryAction,
  review,
  surfaceEvents,
  children,
}, forwardedRef) => {
  const [portalHost, setPortalHost] = useState<HTMLDivElement | null>(null)
  const [surface, setSurface] = useState<HTMLElement | null>(null)
  const safe = actions.filter((action) => action.placement === 'safe')
  const proceed = actions.filter((action) => action.placement === 'proceed')
  const primaryProceed = emphasis === 'even' ? undefined : proceed.at(-1)?.id
  const even = emphasis === 'even'
  const renderActions = (render: (action: ApprovalDialogAction) => ReactNode) => even ? <>
    <DecisionActionGroup className={styles.evenGroup}>{safe.map(render)}</DecisionActionGroup>
    <DecisionActionGroup className={styles.evenGroup}>{proceed.map(render)}</DecisionActionGroup>
  </> : [...safe, ...proceed].map(render)

  /* It takes the keyboard once nobody is writing: a request must not catch the
     words of a sentence, nor an input method's word half composed. When the card
     goes, the keyboard goes back to the box the person was in, whoever moved it
     to the card, so a sentence answered in the middle goes on. What else had it
     gets it back from an overlay only: docked, `focused` means "take the focus
     the composer had", and the slot's owner knows where that belongs. These two
     come first: the box a person was in last goes before what had it earlier. */
  useLayoutEffect(() => surface ? () => giveBack(surface) : undefined, [surface])
  useLayoutEffect(() => surface ? () => requestGoes(surface) : undefined, [focusKey, surface])
  useLayoutEffect(() => focused && surface ? askForKeyboard(surface, placement !== 'docked') : undefined, [focused, focusKey, surface, placement])

  if (placement === 'docked') {
    const act = even ? undefined : actions.find(action => action.id === dockPrimaryAction)?.id ?? primaryProceed
    const disclosedAction = review && actions.find(action => action.id === review.actionId)
    const render = (action: ApprovalDialogAction) => (
      <Action key={action.id} action={action} size="sm"
        variant={action.id === act ? 'default' : 'secondary'} />
    )
    return (
      <DecisionCard
        {...surfaceEvents}
        ref={(node) => {
          setSurface(node)
          if (typeof forwardedRef === 'function') forwardedRef(node as HTMLDivElement | null)
          else if (forwardedRef) forwardedRef.current = node as HTMLDivElement | null
        }}
        data-slot="approval-card"
        tabIndex={-1}
        data-layout={review ? 'review' : undefined}
        className={styles.docked}
        heading={title}
        mark={icon && <span className={styles.icon}>{icon}</span>}
        aside={queue && <span className={styles.queue}>{queue}</span>}
        choicesSlot="approval-choices"
        beforeActions={beforeActions}
        request={focusKey}
        actions={review ? actions.filter(action => action !== disclosedAction).map(render) : renderActions(render)}
        options={review && disclosedAction && <div className={styles.disclosure}>
          <Button variant="ghost" size="sm" aria-expanded={review.expanded} onClick={review.toggle}><DisclosureChevron open={review.expanded} />{review.disclosure}</Button>
          {review.expanded && <Action action={disclosedAction} variant="quiet" size="sm" />}
        </div>}
      >
        {children}
      </DecisionCard>
    )
  }

  return (
    <div
      ref={(node) => {
        setPortalHost(node)
        if (typeof forwardedRef === 'function') forwardedRef(node)
        else if (forwardedRef) forwardedRef.current = node
      }}
      className={styles.scope}
      data-slot="approval-dialog-scope"
    >
      <Dialog
        open
        modal={false}
        disablePointerDismissal
        onOpenChange={(open, details) => {
          if (open) return
          if (details.reason === 'escape-key') {
            details.cancel()
            details.allowPropagation()
          }
        }}
      >
        {portalHost ? <DialogPortal container={portalHost} className={styles.portal}>
          {/* Merge out the primitive's fixed utility: a pane-local scrim must
              stay inside its scope even when utilities are bundled last. */}
          <DialogOverlay className={`absolute ${styles.backdrop}`} />
          <DialogViewport className={styles.viewport} data-clear-composer={clearComposer || undefined}>
            <DialogPopup
              {...surfaceEvents}
              ref={setSurface}
              className={styles.dialog}
              initialFocus={false}
              finalFocus={false}
              aria-describedby={undefined}
              tabIndex={-1}
            >
              <DecisionCardContent titleAs={DialogTitle} heading={title}
                mark={icon && <span className={styles.icon}>{icon}</span>}
                aside={queue && <span className={styles.queue}>{queue}</span>}
                beforeActions={beforeActions}
                request={focusKey}
                actions={renderActions(action => <Action key={action.id} action={action} variant={action.id === primaryProceed ? 'default' : 'secondary'} />)}>
                {children}
              </DecisionCardContent>
            </DialogPopup>
          </DialogViewport>
        </DialogPortal> : null}
      </Dialog>
    </div>
  )
})
ApprovalDialog.displayName = 'ApprovalDialog'

const Action = ({ action, variant, size }: {
  action: ApprovalDialogAction
  variant: 'default' | 'secondary' | 'quiet'
  size?: 'sm'
}) => (
  <Button
    className={styles.action}
    size={size}
    variant={variant}
    disabled={action.disabled}
    aria-busy={action.pending}
    aria-label={action.label}
    onClick={action.onSelect}
    title={action.description}
    {...(action.opens ? { 'data-free': '' } : { 'data-answer': '' })}
  >
    {action.icon}
    {action.label}
    {action.shortcut !== undefined && <Keycap aria-hidden="true" className={styles.shortcut}>{action.shortcut}</Keycap>}
  </Button>
)
