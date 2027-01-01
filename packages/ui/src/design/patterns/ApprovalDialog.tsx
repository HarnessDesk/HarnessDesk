import { forwardRef, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react'

import { DecisionActionGroup, DecisionCard } from './DecisionCard'
import { announceOnce } from '../ui/announce'
import { Button } from '../ui/button'
import { askForKeyboard, composes, giveBack, requestGoes, watchWords } from '../ui/typed-words'
import { DisclosureChevron } from '../ui/disclosure-chevron'
import { Keycap, Text } from './Settings'
import { useApprovalRoom } from '../ui/approval-room'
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

/** Longer than this, an answer's words need more than their share of a narrow row. */
const LONG_LABEL = 14

/**
 * A request shares the reading column with the conversation's waiting
 * messages and composer. Its evidence scrolls independently of its title
 * and answers. Team and Workbench cards can also stand in their own stream.
 *
 * An answer takes a pointer after the request has stood for a moment.
 * `focusKey` names the request for both pointer and keyboard handling.
 *
 * `emphasis="even"` is for a grant of access, where no answer is the
 * default: every answer is drawn alike, so a bright "Allow" never outweighs
 * "Don't allow" (blind test K13).
 */
export const ApprovalDialog = forwardRef<HTMLElement, {
  title: string
  subject?: string
  summaryTitle?: string
  icon: ReactNode
  queue?: string
  focused: boolean
  focusKey: string
  /** The chat that is asked, by which its message box is found wherever that stands. */
  chat?: string
  actions: readonly ApprovalDialogAction[]
  /** How far the answers of a card with several questions are, said beside the one that sends them. */
  progress?: string
  beforeActions?: ReactNode
  /** Highlight an inspection action when reviewing a result. */
  dockPrimaryAction?: string
  review?: { disclosure: string; actionId: string; expanded: boolean; toggle: () => void }
  placement?: 'conversation' | 'docked'
  /** `even` groups refusals and grants with no filled answer. `quiet` keeps the usual layout with no filled answer. */
  emphasis?: 'primary' | 'even' | 'quiet'
  /** Keep the plain refusal and one-time approval at the edges, with the other answers between them. */
  fixedAnswers?: { readonly no: string; readonly yes: string; readonly reason?: string }
  surfaceEvents?: Pick<ComponentProps<'div'>, 'onPaste' | 'onDragEnter' | 'onDragOver' | 'onDragLeave' | 'onDrop'>
  children: ReactNode
}>(({
  title,
  subject,
  summaryTitle = title,
  icon,
  queue,
  focused,
  focusKey,
  chat,
  actions: given,
  progress,
  beforeActions,
  placement = 'conversation',
  emphasis = 'primary',
  fixedAnswers,
  dockPrimaryAction,
  review,
  surfaceEvents,
  children,
}, forwardedRef) => {
  const [surface, setSurface] = useState<HTMLElement | null>(null)
  const [openRequest, setOpenRequest] = useState<string | null>(null)
  const reviewing = openRequest === focusKey
  const conversation = placement === 'conversation'
  const { compact, unseen, leave } = useApprovalRoom(conversation ? surface : null, focusKey, reviewing, () => setOpenRequest(focusKey))
  const actions = unseen ? given.map(action => action.placement === 'proceed' ? { ...action, shortcut: undefined } : action) : given
  const safe = actions.filter((action) => action.placement === 'safe')
  const proceed = actions.filter((action) => action.placement === 'proceed')
  const primaryProceed = emphasis === 'primary' ? proceed.at(-1)?.id : undefined
  const even = emphasis === 'even'
  const renderActions = (render: (action: ApprovalDialogAction) => ReactNode) => {
    if (even) return <>
      <DecisionActionGroup className={styles.evenGroup}>{safe.map(render)}</DecisionActionGroup>
      <DecisionActionGroup className={styles.evenGroup}>{proceed.map(render)}</DecisionActionGroup>
    </>
    const ordered = [...safe, ...proceed]
    if (progress) return <>{safe.map(render)}<span data-slot="approval-progress" aria-live="polite"><Text role="meta" numeric>{progress}</Text></span>{proceed.map(render)}</>
    if (!fixedAnswers) return ordered.map(render)
    const noAt = ordered.findIndex(action => action.id === fixedAnswers.no)
    const yes = ordered.at(-1)
    if (noAt < 0 || !yes || yes.id !== fixedAnswers.yes) return ordered.map(render)
    const middle = ordered.slice(noAt + 1, -1)
    const reason = middle[0]?.id === fixedAnswers.reason ? middle.shift() : undefined
    return <>
      {noAt > 0 && <DecisionActionGroup className="w-full">{ordered.slice(0, noAt).map(render)}</DecisionActionGroup>}
      <div className={styles.fixedAnswers} data-layout="fixed-answers" data-long-yes={yes.label.length > LONG_LABEL ? '' : undefined}>
        {render(ordered[noAt]!)}
        <DecisionActionGroup className={styles.fixedReason}>{reason && render(reason)}</DecisionActionGroup>
        <DecisionActionGroup className={styles.fixedMiddle}>{middle.map(render)}</DecisionActionGroup>
        {render(yes)}
      </div>
    </>
  }

  const summaryId = useId()
  const reviewButton = useRef<HTMLButtonElement>(null)
  const pressed = useRef(false)
  /* Whether the focus has come to this request since it stands here. One that finds the focus on the card says nothing by it. */
  const reached = useRef(false)
  useLayoutEffect(() => {
    if (!surface) return
    const whole = surface.closest('[data-approval-room]') ?? surface
    reached.current = false
    const come = (event: Event): void => {
      const from = (event as FocusEvent).relatedTarget
      if (event.target === surface || event.target === reviewButton.current || !(from instanceof Node && whole.contains(from))) reached.current = true
    }
    whole.addEventListener('focusin', come)
    return () => whole.removeEventListener('focusin', come)
  }, [surface, focusKey])
  useLayoutEffect(() => surface && chat !== undefined
    ? watchWords(surface, stand => { surface.toggleAttribute('data-words', stand) }) : undefined, [surface, chat])
  useLayoutEffect(() => surface ? () => giveBack(surface) : undefined, [surface])
  useLayoutEffect(() => surface ? () => requestGoes(surface) : undefined, [focusKey, surface])
  useLayoutEffect(() => focused && surface && !compact && !surface.hasAttribute('inert')
    ? askForKeyboard(surface, conversation) : undefined, [focused, focusKey, surface, conversation, compact])
  useLayoutEffect(() => {
    if (!reviewing || !surface) return
    // Opened under somebody's hand, it leaves the field they are in, and keeps that in view.
    const at = document.activeElement
    if (at && at !== surface && surface.contains(at)) at.scrollIntoView?.({ block: 'nearest' })
    // The keyboard comes with the person who pressed Review. A card that opens by itself takes it from nobody.
    else if (pressed.current) surface.focus({ preventScroll: true })
    pressed.current = false
  }, [surface, reviewing])
  // Told by its words, once: the focus says them where the card takes it, and folded or beside a sentence it does not.
  useEffect(() => {
    if (!surface || chat === undefined) return
    const whole = surface.closest('[data-approval-room]') ?? surface
    if (whole.parentElement?.closest('[inert], [aria-hidden="true"]')) return
    return announceOnce(focusKey, [title, subject?.trim()].filter(Boolean).join(' '), () => reached.current)
  }, [surface, focusKey, chat])
  const closeReview = () => {
    leave()
    setOpenRequest(null)
    requestAnimationFrame(() => {
      const button = reviewButton.current
      if (button?.getClientRects().length) button.focus({ preventScroll: true })
    })
  }

  const attach = useCallback((node: HTMLElement | null) => {
    setSurface(node)
    if (typeof forwardedRef === 'function') forwardedRef(node)
    else if (forwardedRef) forwardedRef.current = node
  }, [forwardedRef])

  const act = emphasis === 'primary' && !unseen ? actions.find(action => action.id === dockPrimaryAction)?.id ?? primaryProceed : undefined
  const disclosedAction = review && actions.find(action => action.id === review.actionId)
  const render = (action: ApprovalDialogAction) => (
    <Action key={action.id} action={action} size="sm"
      variant={action.id === act ? 'default' : 'secondary'} />
  )
  const waiting = queue && <span className={styles.queue}>{queue}</span>
  const card = (
    <DecisionCard
      {...surfaceEvents}
      ref={attach}
      data-slot="approval-card"
      data-chat={chat}
      data-chat-request={conversation ? '' : undefined}
      data-focus-ring={conversation ? 'inline' : undefined}
      onKeyDown={reviewing ? event => {
        if (event.key === 'Escape' && !event.defaultPrevented && !composes(event.nativeEvent)) {
          event.preventDefault()
          closeReview()
        }
      } : undefined}
      tabIndex={-1}
      data-layout={review ? 'review' : undefined}
      className={conversation ? `${styles.docked} ${styles.conversation}` : styles.docked}
      heading={title}
      mark={icon && <span className={styles.icon}>{icon}</span>}
      aside={reviewing ? <div className={styles.reviewHeader}>{waiting}<Button variant="quiet" size="sm" onClick={closeReview}>Back</Button></div>
        : waiting}
      choicesSlot="approval-choices"
      beforeActions={beforeActions}
      request={focusKey}
      actions={review ? actions.filter(action => action !== disclosedAction).map(render) : renderActions(render)}
      options={review && disclosedAction && <div className={styles.disclosure}>
        <Button variant="ghost" size="sm" aria-expanded={review.expanded} onClick={review.toggle}><DisclosureChevron open={review.expanded} />{review.disclosure}</Button>
        {review.expanded && <Action action={disclosedAction} variant="quiet" size="sm" />}
      </div>}
    >
      {conversation && children ? <div data-approval-evidence-content="">{children}</div> : children}
    </DecisionCard>
  )
  if (!conversation) return card
  const preview = subject?.trim()
  const tailLength = preview && preview.length > 24 ? 8 : 0
  return <div className={styles.request} data-approval-room="" data-approval-reviewing={reviewing ? '' : undefined}>
    <div className={styles.summary}>
      {icon && <span className={styles.icon}>{icon}</span>}
      <span id={summaryId} className={styles.summarySubject} title={preview ? `${summaryTitle} ${preview}` : summaryTitle}>
        <span className={styles.summaryTitle}>{summaryTitle}</span>
        {preview && <span className={styles.summaryExcerpt}>
          <span className={styles.summaryStart}>{tailLength ? preview.slice(0, -tailLength) : preview}</span>
          {tailLength > 0 && <span className={styles.summaryEnd}>{preview.slice(-tailLength)}</span>}
        </span>}
      </span>
      {waiting}
      <Button ref={reviewButton} data-slot="approval-review" aria-describedby={summaryId} size="sm" onClick={() => { pressed.current = true; setOpenRequest(focusKey) }}>Review</Button>
    </div>
    {card}
  </div>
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
