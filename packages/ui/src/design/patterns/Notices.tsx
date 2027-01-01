import { Fragment, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'

import { AlertIcon, ArrowLeftIcon, BellIcon, BellOffIcon, ChevronIcon, CheckIcon, CrossIcon, InfoIcon, ShieldAlertIcon, TrashIcon } from '../../components/Icons'
import { ContextMenu, MenuAccountGroup, MenuAccountRow, MenuItem, type MenuPoint } from './Menu'
import { Popover } from './Popover'
import { InboxMenu } from './InboxMenu'
import { inlineNoticeTitle } from '../primitives/Notice'
import { NoticeHost, type BannerTone } from '../primitives/Banner'
import { cn } from '@/lib/utils'
import { Card } from '../ui/card'
import { useAnswerPress } from '../ui/answer-press'
import { DecisionActionGroup, DecisionCard } from './DecisionCard'
import { Button } from '../ui/button'
import { Checkbox } from '../ui/checkbox'
import { revealMotion } from '../ui/motion'
import { toast } from '../ui/toast'
import { Chip, CodeText, Text } from './Settings'
import styles from './Notices.module.css'

/** How many lines a box's text takes, read from where its text lands; undefined where nothing is laid out. */
const textLines = (element: HTMLElement): number | undefined => {
  const tops: number[] = []
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
  while (walker.nextNode()) {
    const node = walker.currentNode as Text
    if (!node.textContent?.trim()) continue
    const range = document.createRange()
    if (typeof range.getClientRects !== 'function') return undefined
    range.selectNodeContents(node)
    tops.push(...[...range.getClientRects()].filter(rect => rect.width > 0 && rect.height > 0).map(rect => rect.top))
  }
  tops.sort((a, b) => a - b)
  return tops.filter((top, index) => index === 0 || Math.abs(top - tops[index - 1]!) >= 1).length
}

/**
 * Whether a bar notice's message takes more than one line: its words wrap, or
 * its action has moved to the line under them. Either way the notice is taller
 * than one line, and its own controls go to the top inset (rule C).
 */
const useWrappedMessage = (
  messageRef: React.RefObject<HTMLElement | null>,
  lineRef: React.RefObject<HTMLElement | null>,
  actionRef: React.RefObject<HTMLElement | null>,
  dependencies: readonly unknown[],
) => {
  const [wrapped, setWrapped] = useState(false)
  useLayoutEffect(() => {
    const message = messageRef.current
    const line = lineRef.current
    if (!message || !line) return
    const update = () => {
      const lines = textLines(line)
      if (lines === undefined) return
      const words = line.getBoundingClientRect()
      const action = actionRef.current?.getBoundingClientRect()
      const folded = action !== undefined && words.height > 0 && action.top >= words.bottom
      setWrapped(lines > 1 || folded)
    }
    update()
    if (typeof ResizeObserver === 'undefined') return
    // The message box changes size when the action folds even where the words
    // keep their width; the line changes when the words wrap.
    const observer = new ResizeObserver(update)
    observer.observe(message)
    observer.observe(line)
    return () => observer.disconnect()
  }, dependencies)
  return wrapped
}

/**
 * The surfaces a message can be sent to, one component each.
 *
 * A message is the same object wherever it lands — a tone, a title, a line of
 * body, at most one action — and whoever raises it picks where it goes by
 * what it is about, not by what is loudest:
 *
 *   card      the foot of the sidebar: something to do when convenient (an
 *             update to relaunch into, an offer). One at a time, paged.
 *   composer  above the composer of the conversation it blocks: a spent plan,
 *             an agent that is not signed in. Never over any other pane.
 *   strip     a slim bar above the pane, one message at a time, paged: for
 *             a desk that would rather keep everything in one place. One
 *             line while the message fits; a longer one wraps, never cut.
 *   inbox     kept: a message worth reading later, behind the bell in the
 *             seat menu, unread until opened.
 *   toast     the result of what was just done. It leaves on its own: a
 *             result in a few seconds, a failure after a minute with a ×
 *             to close it sooner. The raiser also keeps a failure in the
 *             inbox, which is why leaving is safe.
 *
 * A failure of the thing a person just pressed is none of these: it is said
 * in place, beside the control (`ActionError`), in plain words.
 */
export type NoticeSurface = 'card' | 'composer' | 'strip' | 'inbox' | 'toast'

export type NoticeTone = BannerTone

export type NoticeAct = {
  readonly label: string
  readonly onSelect: () => void
  /** A key chord that does the same thing, shown beside the label. */
  readonly shortcut?: string
  /** What the button does beyond its label, on hover. */
  readonly title?: string
}

export type NoticeMessage = {
  readonly id: string
  readonly tone?: NoticeTone
  readonly title: ReactNode
  readonly body?: ReactNode
  readonly action?: NoticeAct
  /**
   * Where the thing it reports went, as a link at the end of the body
   * ("Archived. It is in **Settings › Archive**."). A place to go, not a
   * second button: a toast with two buttons is a dialog that moves. Only a
   * toast draws it.
   */
  readonly place?: NoticeAct
  /**
   * Ends what the message says still runs ("Archived. It is still working."),
   * beside the action. The one second button a toast may have: what it ends goes
   * on unseen, and nothing else on the screen reaches it. Only a toast draws it.
   */
  readonly stop?: NoticeAct
  /** When it was raised, for the inbox's time column. */
  readonly at?: number
  /** Only the inbox keeps read state. */
  readonly read?: boolean
  /**
   * Who is speaking, when it is not the desk itself: an Agent's face in place
   * of the tone dot, so a message an Agent sent reads as that Agent's.
   */
  readonly mark?: ReactNode
}

const TONE_ICON: Record<NoticeTone, (props: { size: number }) => ReactNode> = {
  neutral: BellIcon,
  info: InfoIcon,
  success: CheckIcon,
  warning: AlertIcon,
  danger: ShieldAlertIcon,
}

/**
 * What every surface leads with: a small tile. The tone lives here — a tinted
 * square around its icon — so the ground under the words can stay calm; an
 * Agent's message puts that Agent's face in the tile instead.
 */
const Lead = ({ message, size = 'md', line }: { message: NoticeMessage; size?: 'sm' | 'md'; line?: 'sm' | 'md' }) => {
  const tone = message.tone ?? 'neutral'
  const Glyph = TONE_ICON[tone]
  const lineSize = line ?? size
  return (
    <span data-slot="notice-lead" className={cn('flex shrink-0 items-center overflow-visible', lineSize === 'sm' ? 'h-(--hd-line-sm)' : 'h-(--hd-line)')}>
      <span
        className={styles.tile}
        data-tone={tone}
        data-size={size}
        // An Agent's message leads with that Agent's face, and a face takes the
        // person's chosen shape; a tone's icon stays the tile it was.
        {...(message.mark ? { 'data-shape': 'face' } : {})}
        aria-hidden
      >
        {message.mark ?? <Glyph size={size === 'sm' ? 12 : 14} />}
      </span>
    </span>
  )
}

/**
 * Putting a message away — and, once a kind has been put away twice
 * (`onMute`), the way to stop it for good, the same escalation a banner has:
 * the × opens Dismiss / Stop showing this rather than closing outright.
 */
const Dismiss = ({ onDismiss, onMute, column = false }: {
  onDismiss: () => void; onMute?: (() => void) | undefined
  /** Keeps its place in the column of the box's coin and of what ends the other lines over the box. */
  column?: boolean
}) => {
  const [menuAt, setMenuAt] = useState<MenuPoint | null>(null)
  return (
    <>
      <Button
        variant="muted"
        size="icon-xs"
        {...(column ? {} : { edge: 'end' as const })}
        type="button"
        className={styles.dismiss}
        aria-label="Dismiss"
        {...(onMute ? { 'aria-haspopup': 'menu' as const, 'aria-expanded': menuAt !== null } : {})}
        onClick={(event) => {
          if (!onMute) {
            onDismiss()
            return
          }
          const rect = event.currentTarget.getBoundingClientRect()
          setMenuAt({ x: rect.left, y: rect.bottom + 4 })
        }}
      >
        <CrossIcon />
      </Button>
      {onMute ? (
        <ContextMenu at={menuAt} label="Message options" onClose={() => setMenuAt(null)} icons="all">
          <MenuItem icon={<CrossIcon size={14} />} label="Dismiss" onSelect={onDismiss} />
          <MenuItem icon={<BellOffIcon size={14} />} label="Stop showing this" hint="Turn it back on in Settings › Notifications" onSelect={onMute} />
        </ContextMenu>
      ) : null}
    </>
  )
}

/** Which of several messages is showing, kept in range as the list changes. */
const usePager = (count: number) => {
  const [index, setIndex] = useState(0)
  const at = count === 0 ? 0 : Math.min(index, count - 1)
  return {
    at,
    previous: () => setIndex(Math.max(0, at - 1)),
    next: () => setIndex(Math.min(count - 1, at + 1)),
  }
}

const Pager = ({ at, count, onPrevious, onNext }: { at: number; count: number; onPrevious: () => void; onNext: () => void }) => {
  const previousRef = useRef<HTMLButtonElement>(null)
  const nextRef = useRef<HTMLButtonElement>(null)
  const [active, setActive] = useState<'previous' | 'next'>(() => (at === 0 ? 'next' : 'previous'))
  if (count <= 1) return null

  const previousDisabled = at === 0
  const nextDisabled = at === count - 1
  const stop = active === 'previous' && !previousDisabled ? 'previous' : active === 'next' && !nextDisabled ? 'next' : previousDisabled ? 'next' : 'previous'
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const enabled = (['previous', 'next'] as const).filter((name) => name === 'previous' ? !previousDisabled : !nextDisabled)
    const current = event.currentTarget === previousRef.current ? 'previous' : 'next'
    const index = Math.max(0, enabled.indexOf(current))
    const nextIndex = event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? enabled.length - 1
        : (index + (event.key === 'ArrowRight' ? 1 : -1) + enabled.length) % enabled.length
    const target = enabled[nextIndex]!
    setActive(target)
    ;(target === 'previous' ? previousRef : nextRef).current?.focus()
  }

  return (
    <span className={styles.pager} data-slot="notice-pager" role="toolbar" aria-label="Message pages">
      <Button ref={previousRef} variant="ghost" size="icon-xs" type="button" aria-label="Previous message" disabled={previousDisabled} tabIndex={stop === 'previous' ? 0 : -1} onFocus={() => setActive('previous')} onKeyDown={onKeyDown} onClick={onPrevious}>
        <ArrowLeftIcon />
      </Button>
      <span className={styles.count}>
        {at + 1} of {count}
      </span>
      <Button ref={nextRef} variant="ghost" size="icon-xs" edge="end" type="button" aria-label="Next message" disabled={nextDisabled} tabIndex={stop === 'next' ? 0 : -1} onFocus={() => setActive('next')} onKeyDown={onKeyDown} onClick={onNext}>
        <ChevronIcon />
      </Button>
    </span>
  )
}

/**
 * The message of a bar notice — `ComposerNotice` and `NoticeStrip` — and
 * whether it takes more than one line. The tile, the words and the action are
 * one row that folds by the room the words get (`.message` in the
 * stylesheet), and the two notices measure it the same way, so they follow one
 * rule (rule C): one line, and every part shares its centre; wrapped, the
 * tile and the action stay centred on the copy while the notice's own
 * controls keep its top inset.
 */
const useMessageLine = (message: NoticeMessage | undefined, ...actions: readonly unknown[]) => {
  // The line is a flex item of the message row, so it is a box a
  // ResizeObserver can follow as the bar narrows; the text span inside it may
  // be inline.
  const messageRef = useRef<HTMLDivElement>(null)
  const lineRef = useRef<HTMLSpanElement>(null)
  const actionRef = useRef<HTMLDivElement>(null)
  const wrapped = useWrappedMessage(messageRef, lineRef, actionRef, [message?.title, message?.body, message?.action?.label, ...actions])
  return { messageRef, lineRef, actionRef, wrappedAttribute: wrapped ? { 'data-wrapped': '' } : {} }
}

const MessageLine = ({ message, lineRef }: { message: NoticeMessage; lineRef: React.RefObject<HTMLSpanElement | null> }) => (
  <span ref={lineRef} className={styles.line} data-slot="notice-message-line">
    <span className={styles.lineText}>
      <span className={styles.lineTitle} data-part="notice-title">{inlineNoticeTitle(message.title, message.body)}</span>
      {message.body ? <span className={styles.lineBody} data-part="notice-detail"> {message.body}</span> : null}
    </span>
  </span>
)

const ActionButton = ({ action, variant, className }: { action: NoticeAct; variant: 'default' | 'outline'; className?: string }) => (
  <Button size="sm" variant={variant} type="button" className={className} onClick={action.onSelect} {...(action.title ? { title: action.title } : {})}>
    {action.label}
    {action.shortcut ? <kbd className={styles.chord}>{action.shortcut}</kbd> : null}
  </Button>
)

/**
 * The sidebar card holds every waiting message but
 * shows one, so the column never grows a stack; the pager says how many.
 */
export const NoticeCard = ({
  messages,
  onDismiss,
  onMute,
}: {
  messages: readonly NoticeMessage[]
  onDismiss: (id: string) => void
  /** Offered for a message whose kind has been put away often enough to be silenced. */
  onMute?: (id: string) => (() => void) | undefined
}) => {
  const pager = usePager(messages.length)
  const message = messages[pager.at]
  if (!message) return null
  return (
    <section className={styles.card} data-slot="notice-card" data-tone={message.tone ?? 'neutral'} role="status" aria-label="Messages">
      <div className={styles.cardHead}>
        <Lead message={message} />
        <span className={styles.fill} />
        <Pager at={pager.at} count={messages.length} onPrevious={pager.previous} onNext={pager.next} />
        <Dismiss onDismiss={() => onDismiss(message.id)} onMute={onMute?.(message.id)} />
      </div>
      <Text as="div" role="subject" data-part="notice-title" title={typeof message.body === 'string' ? message.body : undefined}>
        {message.title}
      </Text>
      {message.body ? (
        <p className={styles.cardBody} data-slot="notice-description" data-plain={typeof message.body === 'string' ? '' : undefined}>
          {message.body}
        </p>
      ) : null}
      {message.action ? <ActionButton action={message.action} variant="default" className={styles.cardAction} /> : null}
    </section>
  )
}

/**
 * A message about the conversation it sits over, fastened to the top of that
 * conversation's composer — the control it is about. A calm bar the
 * composer's own width: the tone is in the tile, the words wrap, and the
 * action sits at the right as a small button, moving below the copy, still at
 * the right, rather than leave the words narrower than a readable line — the
 * strip's rule. Wrapped copy follows the strip's rule too (rule C): the tile
 * and the action stay centred on it, the dismiss keeps the top inset. An
 * optional secondary action keeps the primary choice prominent while
 * retaining a distinct alternative in the same action group.
 */
export const ComposerNotice = ({
  message,
  secondaryAction,
  onDismiss,
  onMute,
  request,
}: {
  message: NoticeMessage
  secondaryAction?: NoticeAct
  onDismiss?: () => void
  onMute?: (() => void) | undefined
  /** Names the question, for a line that comes up by itself and whose buttons act at once (`useAnswerPress`). */
  request?: string
}) => {
  const press = useAnswerPress(request)
  return (
    <div ref={press.ref} {...press.guard} className={styles.composerFrame} {...(request === undefined ? {} : { 'data-answers': '' })}>
      <ComposerNoticeRow message={message} secondaryAction={secondaryAction} onDismiss={onDismiss} onMute={onMute} />
    </div>
  )
}

const ComposerNoticeRow = ({ message, secondaryAction, onDismiss, onMute }: { message: NoticeMessage; secondaryAction?: NoticeAct | undefined; onDismiss?: () => void; onMute?: (() => void) | undefined }) => {
  const { messageRef, lineRef, actionRef, wrappedAttribute } = useMessageLine(message, secondaryAction?.label)
  return (
    <div className={styles.composer} data-slot="composer-notice" data-surface="" data-tone={message.tone ?? 'neutral'} {...wrappedAttribute} role="status">
      <div ref={messageRef} className={styles.message} data-slot="notice-message">
        <Lead message={message} />
        <MessageLine message={message} lineRef={lineRef} />
        {message.action || secondaryAction ? <div ref={actionRef} className={styles.composerActions} data-slot="notice-actions">
          {message.action && <ActionButton action={message.action} variant={secondaryAction ? 'default' : 'outline'} />}
          {secondaryAction && <ActionButton action={secondaryAction} variant="outline" />}
        </div> : null}
      </div>
      {onDismiss ? <Dismiss column onDismiss={onDismiss} onMute={onMute} /> : null}
    </div>
  )
}

/** One answer a `DecisionNotice` offers. */
export interface DecisionChoice {
  readonly id: string
  readonly label: string
  /** The answer the desk recommends: drawn solid, first. At most one. */
  readonly primary?: boolean
  readonly disabled?: boolean
  /**
   * Why a choice cannot be taken, when it cannot: the same string on hover
   * and to a screen reader. It is a fact the card's `detail` already says on
   * screen, so it costs no line of its own (rule 9).
   */
  readonly hint?: string
  /**
   * What an available choice does, on hover, where its label alone could be
   * read as a neighbour's (rule 9: `title`, not a line). A disabled choice
   * with no `hint` keeps it, for a reason the card's detail already says.
   */
  readonly title?: string
  /** It only opens something to read or a question of its own, so it takes a press at once. */
  readonly opens?: boolean
}

/** One more place the answer could go, listed behind the card's "other" link. */
export interface DecisionAlternative {
  readonly id: string
  readonly name: ReactNode
  readonly mark?: ReactNode
  /** One chip for a state that is not simply available ("Nearly out"); it costs no row height. */
  readonly chip?: string
  /**
   * The kind of place it is ("Accounts", "Agents"), when the menu holds more
   * than one kind: each kind is listed under its own heading, in the order
   * it first appears.
   */
  readonly group?: string
  /** An answer for this time only: refused, with this reason, while the box that would make it the rule is ticked. */
  readonly once?: string
}

/** Alternatives by kind, in first-seen order; one kind, or none named, is one unheaded list. */
const groupsOf = (items: readonly DecisionAlternative[]): [string | null, DecisionAlternative[]][] => {
  const groups = new Map<string, DecisionAlternative[]>()
  for (const item of items) groups.set(item.group ?? '', [...(groups.get(item.group ?? '') ?? []), item])
  if (groups.size < 2) return [[null, [...items]]]
  return [...groups].map(([group, entries]) => [group || null, entries])
}

/**
 * A question about the conversation it sits over, with several answers and
 * a way to stop being asked: a usage limit reached, where the person picks
 * Switch, Wait or Stop, once or for good.
 *
 * `ComposerNotice` holds at most two actions; a decision needs more, and a
 * box that turns the answer into the rule. So the sentence leads, as in
 * every composer notice, and the answers sit under it, recommended first,
 * with the box after them. Its label states its scope ("Always do this for
 * Agent") because the rule it writes is the person's to find again in
 * Settings. Not an overlay — the conversation stays readable and usable, and
 * using it is an answer too — so it is a `group`, never a `dialog`.
 *
 * `alternatives` are the answers that are not the first one: other accounts
 * or agents, behind a quiet link that opens a menu of them — each kind under
 * its own heading when the menu holds both.
 */
export const DecisionNotice = ({
  message,
  detail,
  tone = 'warning',
  mark,
  choices,
  always,
  alternatives,
  busy = false,
  onChoose,
  names,
  beforeActions,
  children,
}: {
  message: ReactNode
  /** A fact that varies, said once after the sentence: a reset time, or that there is none. */
  detail?: ReactNode
  /** What the first answer is about, each by its whole name, such as the files it commits: all of them, scrolled when there are many. */
  names?: { readonly label: string; readonly items: readonly string[] }
  /** What the answer takes with it and the person may change first, such as a commit's message. */
  beforeActions?: ReactNode
  tone?: NoticeTone
  /** Who the question is about, in place of the tone's icon. */
  mark?: ReactNode
  choices: readonly DecisionChoice[]
  /** The box that makes the answer the rule from now on. Unticked each time the card is shown. */
  always?: { readonly label: string }
  alternatives?: {
    /** The link's words, naming what the menu holds: "Other account…", "Other agent…", "Choose another…". */
    readonly label: string
    readonly items: readonly DecisionAlternative[]
    readonly onPick: (id: string, always: boolean) => void
  }
  /** An answer is on its way: every control waits. */
  busy?: boolean
  onChoose: (id: string, always: boolean) => void
  /** Said under the answers, such as the reason the last one was refused. */
  children?: ReactNode
}) => {
  const [ticked, setRemember] = useState(false)
  // Without its box on screen there is nothing to remember, whatever was ticked before.
  const remember = always !== undefined && ticked
  const [menuAt, setMenuAt] = useState<MenuPoint | null>(null)
  const hintId = useId()
  const lead: NoticeMessage = { id: 'decision', tone, title: message, ...(mark ? { mark } : {}) }
  const hints = choices.filter(choice => choice.disabled && choice.hint)
  const actions = [...choices].sort((a, b) => Number(Boolean(b.primary)) - Number(Boolean(a.primary))).map(choice => (
    <Button
      key={choice.id}
      size="sm"
      variant={choice.primary ? 'default' : 'outline'}
      type="button"
      disabled={busy || choice.disabled}
      title={choice.disabled ? choice.hint ?? choice.title : choice.title}
      {...(choice.disabled && choice.hint ? { 'aria-describedby': `${hintId}-${choice.id}` } : {})}
      {...(choice.opens ? { 'data-free': '' } : {})}
      onClick={() => onChoose(choice.id, remember)}
    >
      {choice.label}
    </Button>
  ))
  const pairSecondary = actions.length === 3 && choices.some(choice => choice.primary) && !alternatives?.items.length
  return (
    <div className={styles.composerFrame}>
      {/* It comes up by itself, so its answers take no press until they have stood (`useAnswerPress`). */}
      <DecisionCard data-slot="decision-notice" data-surface="" data-tone={tone} role="group" aria-busy={busy || undefined}
        request={typeof message === 'string' ? message : 'decision'}
        heading={<span data-part="notice-title">{message}</span>} mark={<Lead message={lead} />}
        beforeActions={beforeActions} choicesSlot="decision-choices" actions={<>
          {pairSecondary ? <>{actions[0]}<DecisionActionGroup>{actions.slice(1)}</DecisionActionGroup></> : actions}
          {alternatives && alternatives.items.length > 0 ? (
            <Button
              variant="link"
              size="inline"
              type="button"
              disabled={busy}
              aria-haspopup="menu"
              aria-expanded={menuAt !== null}
              data-free=""
              onClick={(event) => {
                const rect = event.currentTarget.getBoundingClientRect()
                setMenuAt({ x: rect.left, y: rect.bottom + 4 })
              }}
            >
              {alternatives.label}
            </Button>
          ) : null}
        </>} options={<>
          {always ? (
            <Checkbox
              className={styles.decisionAlways}
              checked={remember}
              disabled={busy}
              onCheckedChange={(next) => setRemember(next === true)}
              label={<Text role="meta">{always.label}</Text>}
            />
          ) : null}
          {children}
        </>}>
        {detail && <Text as="p" role="muted" data-part="notice-detail">{detail}</Text>}
        {names && names.items.length > 0 && <ul aria-label={names.label} className="mt-1 max-h-28 overflow-y-auto">
          {names.items.map(name => <li key={name}><CodeText>{name}</CodeText></li>)}
        </ul>}
        {hints.map(choice => <Text as="p" role="meta" key={choice.id} id={`${hintId}-${choice.id}`}>{choice.label} · {choice.hint}</Text>)}
      </DecisionCard>
        {/* It opens over the link that was pressed, and a row sends the work at once. */}
        {alternatives ? (
          <ContextMenu at={menuAt} label={alternatives.label} request={alternatives.label} onClose={() => setMenuAt(null)} icons={alternatives.items.some(item => item.mark) ? 'all' : 'none'}>
            {groupsOf(alternatives.items).map(([group, items]) => {
              const rows = items.map(item => (
                <MenuAccountRow
                  key={item.id}
                  mark={item.mark}
                  name={item.name}
                  tag={item.chip ? <Chip tone="neutral" size="sm">{item.chip}</Chip> : undefined}
                  disabled={remember && item.once}
                  onSelect={() => alternatives.onPick(item.id, remember)}
                />
              ))
              return group ? <MenuAccountGroup key={group} label={group} mark={null}>{rows}</MenuAccountGroup> : <Fragment key="">{rows}</Fragment>
            })}
          </ContextMenu>
        ) : null}
    </div>
  )
}

/**
 * The composer notices and decision controls, stacked over the composer they
 * are about. Sessions and Lead share this gap; an empty stack takes no space.
 */
export const ComposerNoticeStack = ({ children }: { children: ReactNode }) => (
  <NoticeHost size="compact"><div className={styles.composerStack} data-slot="composer-notices">
    {children}
  </div></NoticeHost>
)

/**
 * The short status lines over a composer — who is working, what sending does
 * besides send — as one tinted strip rather than loose sentences on the
 * page's own ground. It styles its direct children, so any line can ride in
 * it, and two or more join: no gap, only the outer corners round.
 *
 * `plain` draws no strip, for lines that read on from a transcript.
 */
export const ComposerTail = ({ children, variant = 'default' }: { children: ReactNode; variant?: 'default' | 'plain' }) =>
  <div className={styles.tail} data-slot="composer-tail" data-variant={variant}>
    {children}
  </div>

/**
 * A slim bar above a pane, one message at a time. It is one line while the
 * message fits and as many as the message needs when it does not: a sentence
 * wraps, never ends in an ellipsis. Wrapped (`data-wrapped`), the tile and the
 * inline action stay centred on the copy, and the pager and dismiss keep the
 * top inset, where a wrapped `Banner` puts its dismiss — the rule
 * `ComposerNotice` follows too. The link never sits beside words left
 * narrower than a readable line: when the room beside it is less, which a
 * long link and a pager shrink as much as a narrow pane does, it moves onto
 * its own line under the message, starting where the message starts.
 *
 * `held` keeps the place of a message that has just gone: the strip keeps its
 * height with nothing painted, read or reachable in it, so whatever sits under
 * it does not move under a pointer on its way there.
 */
export const NoticeStrip = ({
  messages,
  onDismiss,
  onMute,
  held = false,
  placement,
}: {
  messages: readonly NoticeMessage[]
  onDismiss: (id: string) => void
  onMute?: (id: string) => (() => void) | undefined
  held?: boolean
  placement?: 'page'
}) => {
  const pager = usePager(messages.length)
  const message = messages[pager.at]
  const { messageRef, lineRef, actionRef, wrappedAttribute } = useMessageLine(message)
  if (!message) return null
  return (
    <div className={styles.strip} data-slot="notice-strip" data-surface="" data-placement={placement} data-tone={message.tone ?? 'neutral'} {...wrappedAttribute}
      {...(held ? { 'data-held': '', 'aria-hidden': true, inert: true } : { role: 'status' })}>
      <div ref={messageRef} className={styles.message} data-slot="notice-message">
        <Lead message={message} size="sm" />
        <MessageLine message={message} lineRef={lineRef} />
        {message.action ? (
          // The link's own place in the message: beside the words, or on the
          // line under them when they would be left too narrow. The place
          // moves, never the link's hit area, which stays the size of its words.
          <div ref={actionRef} className={styles.stripAction} data-slot="notice-strip-action">
            <Button variant="link" size="inline" type="button" className={cn(styles.link, 'h-auto p-0')} onClick={message.action.onSelect}>
              {message.action.label}
            </Button>
          </div>
        ) : null}
      </div>
      <Pager at={pager.at} count={messages.length} onPrevious={pager.previous} onNext={pager.next} />
      <Dismiss onDismiss={() => onDismiss(message.id)} onMute={onMute?.(message.id)} />
    </div>
  )
}

/** A kept message, with who sent it when an Agent did. */
export type InboxMessage = NoticeMessage & {
  /** The sender's name, under the title: an Agent's, or nothing for the desk's own. */
  readonly from?: string
  readonly count?: number
  readonly file?: string
  readonly settings?: readonly string[]
  readonly actions?: readonly NoticeAct[]
  /** Where the message is about, when it has a place: its conversation. Pressing the row goes there. */
  readonly go?: () => void
  readonly goLabel?: string
}

/**
 * Something waiting on the person, listed above the kept messages: the Lead, its question, or a chat or Team the
 * desk says needs them. It is the desk's (`lead/inbox/read`), so the phone lists the same rows; it is never read or
 * cleared here, only opened, and it leaves when the desk stops listing it.
 */
export interface InboxWaiting {
  readonly id: string
  readonly title: string
  /** Where it is: a project's name. */
  readonly place?: string
  /** Why it waits, in words: a fact that varies from row to row. */
  readonly detail?: string
  readonly onOpen?: () => void
}

/** An archived conversation that is not finished. The inbox shows what it does, and the ways on. */
export interface InboxRunning {
  readonly id: string
  readonly title: string
  /** What it does, in two or three words: it runs, it waits for an answer, or when its message goes out. */
  readonly state: string
  /** What there is to say besides that. */
  readonly detail?: string
  readonly stopping: boolean
  readonly onOpen: () => void
  readonly onStop: () => void
}

/**
 * The inbox: messages kept until they are cleared, newest first, under
 * day headings. A compact title row expands into details and actions,
 * marking unread content read. Repeated information updates its count and
 * last time; actions name their destination.
 */
export const InboxList = ({
  messages,
  onOpen,
  onMarkAllRead,
  onClear,
  now = Date.now(),
}: {
  messages: readonly InboxMessage[]
  onOpen?: (id: string) => void
  onMarkAllRead?: () => void
  onClear?: () => void
  now?: number
}) => {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const unread = messages.filter((message) => !message.read).length
  const shown = messages
  const today = new Date(now).toDateString()
  const yesterday = new Date(now); yesterday.setDate(yesterday.getDate() - 1)
  const groups: { name: string; items: InboxMessage[] }[] = []
  for (const message of shown) {
    const day = new Date(message.at ?? now)
    const name = day.toDateString() === today ? 'Today' : day.toDateString() === yesterday.toDateString() ? 'Yesterday' : day.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })
    const group = groups.find(group => group.name === name)
    if (group) group.items.push(message)
    else groups.push({ name, items: [message] })
  }
  const row = (message: InboxMessage) => {
    const open = expanded.has(message.id)
    return (
      <li key={message.id} className={cn(styles.inboxItem, revealMotion)} {...(message.read ? {} : { 'data-unread': '' })}>
        <Lead message={message} size="md" line="sm" />
        <div className={styles.inboxText}>
          <span className={styles.inboxTop}>
              <Button
                variant="ghost"
                size="pattern"
                type="button"
                className={styles.inboxTitle}
                title={!message.read ? 'Mark read' : open ? 'Collapse message' : 'Expand message'}
                aria-expanded={open}
                onClick={() => {
                  if (!message.read) onOpen?.(message.id)
                  setExpanded(current => { const next = new Set(current); if (next.has(message.id)) next.delete(message.id); else next.add(message.id); return next })
                }}
              >
                {message.read ? message.title : <Text role="row">{message.title}</Text>}
              </Button>
            {message.count && message.count > 1 ? <Chip tone="neutral">×{message.count}</Chip> : null}
            {message.at !== undefined ? <time className={styles.inboxTime}>{new Date(message.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time> : null}
          </span>
          {open ? (
            <div className={styles.inboxBody}>
              <div data-part="inbox-full-title">{message.title}</div>
              {message.from ? <span className={styles.inboxFrom}>{message.from}</span> : null}
              {message.from && message.body ? ' · ' : null}
              {message.settings?.length ? <ul className={styles.inboxSettings}>{message.settings.map(setting => <li key={setting}><code>{setting.split('.').map((part, index) => <span key={index}>{index > 0 ? <>.<wbr /></> : null}{part}</span>)}</code></li>)}</ul> : null}
              {message.file ? <p className={styles.inboxDetail}>In <code>{message.file}</code></p> : null}
              {message.body ? <div>{message.body}</div> : null}
            </div>
          ) : null}
          {open ? <div className={styles.inboxActions}>
            {message.go ? <Button variant="outline" size="sm" onClick={message.go}>{message.goLabel ?? 'Open the conversation'}</Button> : null}
            {[...(message.action ? [message.action] : []), ...(message.actions ?? [])].map(action => <ActionButton key={action.label} action={action} variant="outline" />)}
          </div> : null}
        </div>
        {/* `role="img"` because a plain `span` carries no accessible name of
            its own — an `aria-label` on one with no role is dropped by
            assistive tech, which is what silently swallowed this dot. */}
        {message.read ? null : <span className={styles.unreadDot} role="img" aria-label="Unread" />}
      </li>
    )
  }
  return (
    <div className={styles.inbox} data-slot="inbox-list" data-surface>
      <div className={styles.inboxHead}>
        <Text role="subject" data-part="inbox-heading">Inbox</Text>
        {unread > 0 ? <Text role="meta">· {unread} new</Text> : null}
        <span className={styles.fill} />
        {onMarkAllRead && unread > 0 ? (
          <Button variant="link" size="inline" type="button" aria-label="Mark all read" title="Mark all read" onClick={onMarkAllRead}>
            Mark all read
          </Button>
        ) : null}
        {onClear && messages.length > 0 ? (
          <Button variant="ghost" size="icon-sm" edge="end" type="button" aria-label="Clear the inbox" title="Clear the inbox" onClick={onClear}>
            <TrashIcon />
          </Button>
        ) : null}
      </div>
      {shown.length === 0 ? (
        <div className={styles.empty}>
          <span className={styles.emptyTile} aria-hidden>
            <BellIcon size={16} />
          </span>
          <span className={styles.emptyTitle}>{messages.length === 0 ? 'Nothing kept yet' : 'All read'}</span>
          <span className={styles.emptyBody}>Messages an Agent sends you, and anything you move here, wait in this list.</span>
        </div>
      ) : (
        <div className={styles.inboxScroll}>
          {groups.map((group) => (
            <section key={group.name} aria-label={group.name}>
              <h3 className={styles.inboxGroup}>{group.name}</h3>
              <ul className={styles.inboxItems}>{group.items.map(row)}</ul>
            </section>
          ))}
        </div>
      )}
    </div>
  )
}

/**
 * The bell and the inbox behind it. The bell draws how many things need the
 * person, in the colour every waiting row has, and a dot for what is only
 * unread; the wide menu keeps complete message facts and their actions.
 */
export const InboxPanel = ({
  side = 'right',
  size = 'icon-sm',
  ...list
}: Parameters<typeof InboxList>[0] & { side?: 'top' | 'right' | 'bottom' | 'left'; size?: 'icon-sm' | 'icon-xs'; waiting?: readonly InboxWaiting[]; failures?: readonly InboxWaiting[]; running?: readonly InboxRunning[]
  /** How many things need the person, as the desk counts them; a row can stand for more than one. Defaults to the rows. */
  needs?: number }) => {
  const unread = list.messages.filter((message) => !message.read).length, needs = list.needs ?? list.waiting?.length ?? 0
  const said = [needs ? `${needs} need${needs === 1 ? 's' : ''} you` : '', unread ? `${unread} unread` : '', list.failures?.length ? `${list.failures.length} with failed background tasks` : '', list.running?.length ? `${list.running.length} archived and not finished` : ''].filter(Boolean).join(', ')
  const name = said ? `Inbox, ${said}` : 'Inbox'
  return (
    <Popover
      title={name}
      side={side}
      sideAlign="end"
      triggerVariant={{ variant: 'ghost', size }}
      label={
        <span className={styles.bell} data-slot="inbox-button" data-size={size} {...(unread + needs > 0 ? { 'data-unread': '' } : {})}>
          <span className="sr-only">{name}</span><BellIcon />
          {needs > 0 ? <span className={styles.bellNeeds} data-slot="inbox-count" aria-hidden>{needs > 99 ? '99+' : needs}</span>
            : unread > 0 ? <span className={styles.bellCount} data-slot="inbox-dot" aria-hidden /> : null}
        </span>
      }
      panelWidth="wide" icons="none">
      {close => <InboxMenu {...list} close={close} />}
    </Popover>
  )
}

/**
 * How long a failure toast stays up before it leaves on its own. Long enough
 * to be read after a glance away, short enough that it is never still there
 * an hour later on another page; the inbox keeps what it said.
 */
export const FAILURE_TOAST_MS = 60_000

/**
 * How long a result toast that offers something — **Undo**, **Open** — stays
 * when it names no deadline of its own. Sonner's four seconds were gone
 * before a person looked up from the row they archived, so an Archive
 * looked like it did nothing and its Undo was never seen. It also gets a ×.
 */
export const ACTION_TOAST_MS = 10_000

/**
 * A result, said as a toast: the same message shape, through the registry's
 * Sonner so every toast in the app looks the same.
 *
 * `persist` marks a failure: it gets a × and stays for `FAILURE_TOAST_MS`;
 * with `stay` too it waits for an answer and stays until closed. A result
 * with an action and no `expiresAt` stays for `ACTION_TOAST_MS`.
 * Whoever raises one also keeps it in the inbox (`store.keep`), so a failure
 * that left unread is still there to read.
 */
export const showToast = (
  message: Omit<NoticeMessage, 'id'> & { id?: string },
  how: { readonly persist?: boolean; readonly stay?: boolean; readonly expiresAt?: number; readonly growing?: { readonly onGone: () => void }; readonly onGone?: () => void } = {},
): void => {
  const key = message.id ?? `toast-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  const place = message.place
  const body = place ? <>{message.body}{message.body ? ' ' : null}<Button variant="link" size="inline-link" data-slot="toast-place"
    onClick={() => { place.onSelect(); toast.dismiss(key) }}>{place.label}</Button></> : message.body
  const options = {
    ...(message.id || place ? { id: key } : {}),
    // `toast.css` keeps the buttons of one that grows where they are; `onDismiss` hears a swipe, a × and a dismissal.
    ...(how.growing ? { className: 'hd-toast-grows', onDismiss: how.growing.onGone } : {}),
    ...(how.onGone ? { onDismiss: how.onGone } : {}),
    ...(how.expiresAt === undefined ? {} : { duration: Math.max(0, how.expiresAt - Date.now()) }),
    // A failure stays long enough to be read and can be closed at once; it is
    // kept in the inbox, so leaving is not losing it.
    ...(message.action && !how.persist && how.expiresAt === undefined ? { duration: ACTION_TOAST_MS, closeButton: true } : {}),
    ...(how.persist ? { duration: how.stay ? Number.POSITIVE_INFINITY : FAILURE_TOAST_MS, closeButton: true } : {}),
    ...(body ? { description: body } : {}),
    ...(message.action ? { action: { label: message.action.label, onClick: message.action.onSelect } } : {}),
    ...(message.stop ? { cancel: { label: message.stop.label, onClick: message.stop.onSelect } } : {}),
  }
  const id = message.tone === 'danger' ? toast.error(message.title, options)
    : message.tone === 'warning' ? toast.warning(message.title, options)
    : message.tone === 'success' ? toast.success(message.title, options) : toast(message.title, options)
  // Absolute Undo deadlines do not pause when the person hovers a toast.
  if (how.expiresAt !== undefined) setTimeout(() => toast.dismiss(id), Math.max(0, how.expiresAt - Date.now()))
}

export const dismissToast = (id: string): void => { toast.dismiss(id) }

/**
 * A result that takes a moment: one toast that says it is under way and then
 * turns into how it ended, rather than a spinner somewhere and a second toast
 * later. The promise's own value can name the ending.
 */
export const showProgress = <T,>(
  work: Promise<T>,
  words: { readonly working: string; readonly done: string | ((value: T) => string); readonly failed: string | ((error: unknown) => string) },
): void => {
  toast.promise(work, { loading: words.working, success: words.done, error: words.failed })
}
