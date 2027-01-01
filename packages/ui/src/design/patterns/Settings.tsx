import { UserIcon } from '../../components/Icons'
import { Checkbox } from '../ui/checkbox'
import { FaceBadge } from '../ui/icon-tile'
import { Button } from '../ui/button'
import { CopyButton } from './CopyButton'
import { Children, Fragment, createContext, createElement, isValidElement, useCallback, useContext, useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type ComponentProps, type CSSProperties, type FocusEventHandler, type HTMLAttributes, type KeyboardEventHandler, type ReactNode, type Ref } from 'react'

import { READINESS_LABEL, type Readiness } from '../../lib/readiness-label'
import { type Tint as AccountTint } from '../../lib/account-tint'
import { ArrowLeftIcon, CheckIcon, ChevronIcon, CrossIcon, FilterIcon, SearchIcon, StaleIcon } from '../../components/Icons'
import { HarnessMark } from '../../components/BrandIcons'
import { appIconSrc, avatarSrc, hasAppIconPlate, hasAvatarPlate } from '../../lib/avatars'
import { RadioGroup, RadioGroupItem } from '../ui/radio-group'
import { titleWords } from '../../lib/whole-tokens'
import { cn } from '../../lib/utils'
import { DisclosureChevron } from '../ui/disclosure-chevron'
import { buttonVariants, rowActionLook } from '../ui/button'
import { Input } from '../ui/input'
import { ChipLook, dotTone as dotToneClass, inkTint, inkTone, softTint, softTone, type Tint, type Tone } from '../ui/tone'
import { GroupLabel } from '../ui/group-label'
import { useInPageSection } from '../ui/section'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../ui/table'
import { ChoiceRow, choiceListClass, dialogSectionStackClass, dialogStackClass, FieldsetLegend, stepRadio, useDialogForm } from './DialogForm'
import styles from './Settings.module.css'
import { switcherTrack, switcherItem } from '../ui/switcher'

/**
 * The parts every settings surface is assembled from.
 *
 * These are deliberately thin: a `Row` is a flex line with a title, a
 * description and one control, and it has no opinion about what the control
 * is. What they buy is that the twelve pages of settings cannot drift apart,
 * because there is one place where a row decides how tall it is.
 */

const cx = (...parts: readonly (string | false | undefined)[]): string =>
  parts.filter(Boolean).join(' ')

interface ProcessResourceRow {
  readonly id: string
  readonly name: string
  readonly reason?: string
  readonly processes: string
  readonly memory: string
  readonly action: ReactNode
}

/** Keep numeric readings and actions aligned while explanations wrap under the runtime name. */
export const ProcessResourcesTable = ({ rows }: { readonly rows: readonly ProcessResourceRow[] }) => (
  <Table variant="settings" className="table-fixed min-w-80">
    <TableHeader><TableRow>
      <TableHead>Runtime</TableHead>
      <TableHead numeric className="w-[21%] whitespace-normal">Processes</TableHead>
      <TableHead numeric className="w-[23%] whitespace-normal">Resident memory</TableHead>
      <TableHead align="end" className="w-24"><span className="sr-only">Actions</span></TableHead>
    </TableRow></TableHeader>
    <TableBody>{rows.map(({ id, name, reason, processes, memory, action }) => <TableRow key={id}>
      <TableHead variant="row">
        <Text role="row" className="block" truncate title={name}>{name}</Text>
        {reason !== undefined && <Text role="meta" ink="secondary" className="block wrap-anywhere">{reason}</Text>}
      </TableHead>
      <TableCell numeric>{processes}</TableCell>
      <TableCell numeric>{memory}</TableCell>
      <TableCell align="end">{action}</TableCell>
    </TableRow>)}</TableBody>
  </Table>
)

/* --- readiness ----------------------------------------------------------- */

/**
 * A state as a light. `presence` is a member's light on the corner of its
 * tile — place the dot inside the tile's own positioned wrapper — ringed in
 * the `ground` the tile stands on, so it reads as cut out of the tile rather
 * than stuck on it.
 */
export const Dot = ({
  state,
  tone,
  pulse = false,
  shape = 'round',
  variant = 'default',
  ground = 'background',
  struck = false,
  className,
  ...props
}: HTMLAttributes<HTMLSpanElement> & {
  /** Absent: the neutral light — a state that is neither good nor bad news. */
  state?: Readiness | 'new'
  /**
   * A judged tone in place of a readiness state — for a dot that must keep
   * its own colour apart from whatever ground it sits on, such as a chip
   * whose dot borrows the pill's ink everywhere else (`Chip`'s `dotTone`).
   * Ignored when `state` is given.
   */
  tone?: Tone
  pulse?: boolean
  /** Square activity stays distinct when reduced motion stops its pulse. */
  shape?: 'round' | 'square'
  variant?: 'default' | 'navigation' | 'presence'
  /** The surface a presence light's tile stands on. */
  ground?: 'background' | 'popover'
  /** Switched off: the light struck through rather than lit or ringed. */
  struck?: boolean
}) => {
  const light = (
    <span
      // A named light is an image of its state: a bare span may not carry
      // `aria-label`, and a screen reader skips it unless it has a role.
      {...(props['aria-label'] && !props.role ? { role: 'img' } : {})}
      {...props}
      className={cx(styles.dot, tone && dotToneClass({ tone }), className)}
      data-slot="dot"
      {...(state ? { 'data-state': state } : tone ? { 'data-tone': tone } : {})}
      data-variant={variant}
      {...(variant === 'presence' ? { 'data-ground': ground } : {})}
      {...(pulse ? { 'data-pulse': '' } : {})}
      {...(shape === 'square' ? { 'data-shape': shape } : {})}
    />
  )
  if (!struck) return light
  return (
    <span className="relative inline-flex size-3 items-center justify-center">
      {light}
      <span className="absolute h-px w-3 bg-current" />
    </span>
  )
}

/**
 * An icon that says how something came out: the glyph names it, the tone judges it. It stands where a dot or a spinner
 * would, at the start or the end of a row. Name it with `aria-label` when no words beside it say the same.
 */
export const OutcomeMark = ({ tone = 'neutral', className, ...props }: ComponentProps<'span'> & { tone?: Tone }) => (
  <span {...(props['aria-label'] ? { role: 'img' } : { 'aria-hidden': true })} {...props} data-slot="outcome-mark" data-tone={tone} className={cx('inline-flex shrink-0', inkTone({ tone }), className)} />
)

const SPINNER_TONE: Record<Tone, string> = {
  neutral: 'border-t-(--hd-muted-foreground)',
  brand: 'border-t-(--hd-primary)',
  success: 'border-t-(--hd-success)',
  warning: 'border-t-(--hd-warning)',
  danger: 'border-t-(--hd-danger)',
  info: 'border-t-(--hd-tint-sky-ink)',
}

const SPINNER_SIZE = { sm: 'size-3', default: 'size-4' } as const

export type SpinnerProps = ComponentProps<'span'> & {
  tone?: Tone
  size?: keyof typeof SPINNER_SIZE
}

/** A running operation whose words live beside it. */
export const Spinner = ({ className, tone = 'neutral', size = 'default', ...props }: SpinnerProps) => (
  <span
    data-slot="spinner"
    data-tone={tone}
    data-size={size}
    className={cx(
      'inline-block shrink-0 animate-spin rounded-full border border-(--hd-border-emphasis) motion-reduce:animate-none',
      SPINNER_TONE[tone],
      SPINNER_SIZE[size],
      className,
    )}
    {...props}
  />
)

type ChipBaseProps = {
  label?: ReactNode
  className?: string
  stale?: boolean
  unknown?: boolean
  children?: ReactNode
  /** Always shown. Without one, the chip names itself in full on hover only while it is cut. */
  title?: string
  /** Leave clipped words to a surrounding labelled hover card. */
  autoTitle?: boolean
  size?: 'default' | 'sm'
  /**
   * Quiet keeps the tone and type, without a pill or horizontal padding: the
   * status word. A neutral word takes fact ink. Absent, the chip follows the
   * slot it stands in (`ChipLook`): a word on a label line, a panel row's end,
   * a fact's value or a section's value; a pill everywhere else.
   */
  variant?: 'default' | 'outline' | 'quiet'
  /**
   * A count the chip leads with — `count={3}` and `copies differ` read as
   * "3 copies differ". Zero draws nothing: a chip that counts none is a
   * statement that there is nothing to say.
   */
  count?: number
  /** Draw a zero count anyway, for the rare set where zero is the finding. */
  showZero?: boolean
  /**
   * The chip's own dot, given a tone apart from the pill's — for a live
   * indicator that must disagree with its ground on purpose (a running turn
   * stays the one moving mark while the pill around it keeps a calmer
   * reading). Absent, a chip's dot only ever appears for `state`, where it
   * borrows the pill's own ink (`.chip .dot`, below).
   */
  dotTone?: Tone
  /** The dot pulses — a state still in progress. Meaningless without `dotTone`. */
  dotPulse?: boolean
  /** A stationary distinction for activity, independent of tone or motion. */
  dotShape?: 'round' | 'square'
}

export type ChipProps = ChipBaseProps & (
  | { state: Readiness; tone?: never; tint?: never; emphasis?: never }
  | { state?: never; tone: Tone; tint?: never; emphasis?: boolean }
  | { state?: never; tone?: never; tint: Tint; emphasis?: boolean }
)

const READINESS_TONE: Record<Readiness, Tone> = {
  ready: 'success',
  available: 'neutral',
  unknown: 'neutral',
  starting: 'neutral',
  signin: 'brand',
  limit: 'warning',
  broken: 'danger',
  missing: 'neutral',
}

/** Whether any line of a chip's words is cut by its box right now. */
const chipIsCut = (words: Element): boolean =>
  [words, ...Array.from(words.children)].some((node) => node.scrollWidth > node.clientWidth)

/**
 * A compact state, said out loud. Readiness keeps its dot and default word;
 * a judged fact takes a semantic `tone`, while an identity takes a `tint`.
 * The emphatic brand tone marks the current fact in a set. Stale and unknown
 * facts keep those meanings distinct in both ink and their accessible names.
 *
 * **Grammar.** A chip is a mark, not a sentence:
 *
 * - **One line, always.** It never wraps: it stops at its box (at most 240px,
 *   less when its container is narrower), ellipsises, and says itself whole
   *   in `title` while it is cut. A surrounding labelled hover card can own
   *   that reading instead, with `autoTitle={false}`. A fact that needs two lines is a row's
 *   description, not a chip.
 * - **Stale is marked, never struck.** A stale fact leads with a history
 *   glyph, and the word "stale" is there for a screen reader. A stale *pass*
 *   drops to the neutral fill and muted ink — it no longer vouches for what
 *   is there now. A stale failure or warning keeps its tone: it is still the
 *   last word, and hiding it would make a broken branch read as fine. A
 *   strikethrough reads as "wrong", and a stale fact was right when it was
 *   recorded.
 * - **Zero draws nothing.** Give counts as `count`; zero renders no chip
 *   unless `showZero` says zero is itself the finding.
 * - **A chip earns its place.** It never repeats the row's own title, nor the
 *   state a control beside it already shows (an "Off" chip by an off switch).
 *   A chip that is identical on every row of a group says something about the
 *   group: it belongs in the group's heading, once.
 *
 * **Tone.** `warning` means the person must act now; `danger` means
 * something is broken or will be lost. A default or normal state is
 * `neutral` or has no chip at all, and a stop the person asked for is
 * neutral. Colour on every row is noise that hides the one row that needs
 * someone. See `design/usage.ts`, family `tone`.
 *
 * **`dotTone`.** A chip's dot ordinarily borrows the pill's own ink, so the
 * two never disagree about what they report. The one exception is a live
 * indicator sitting on a pill that must stay calm while the mark itself
 * keeps moving — a running turn, say — and `dotTone` is that dot's own
 * colour, apart from `tone`.
 * **`dotShape`.** Square activity remains distinct from a round resting light
 * when reduced motion stops the pulse. Shape does not change the chip's tone.
 */
export const Chip = (props: ChipProps) => {
  const {
    label,
    className,
    stale = false,
    unknown = false,
    children,
    title,
    autoTitle = true,
    size = 'default',
    count,
    showZero = false,
    dotTone,
    dotPulse = false,
    dotShape,
  } = props
  const look = useContext(ChipLook)
  if (count === 0 && !showZero) return null
  const state = props.state
  const tint = props.tint
  /* In a word slot (`ChipLook`) a judged chip is its word; a tint keeps its pill. */
  const variant = props.variant ?? (tint ? 'default' : look)
  const emphasis = props.emphasis
  const requestedTone = props.tone ?? ((stale || unknown) && state ? READINESS_TONE[state] : undefined)
  /* An unknown fact claims no judgement. A stale pass no longer vouches for
     what is there now, so it goes quiet too; a stale failure is still the
     last word on the branch and keeps its tone. */
  const tone = unknown || (stale && requestedTone === 'success') ? 'neutral' : requestedTone
  const said = children ?? label ?? (unknown ? 'Unknown' : state ? READINESS_LABEL[state] : null)
  const counted = count === undefined
    ? said
    : said == null
      ? String(count)
      : typeof said === 'string' || typeof said === 'number'
        ? `${count} ${said}`
        : <>{count} {said}</>
  /* Bare words go in a span of their own, because the ellipsis is drawn by the
     box that holds the text and the words' own box is a flex row. */
  const words = typeof counted === 'string' || typeof counted === 'number' ? <span>{counted}</span> : counted

  return (
    <span
      className={cx(styles.chip, tone && softTone({ tone }), tint && softTint({ tint }), className)}
      data-slot="chip"
      data-size={size}
      data-variant={variant}
      {...(state ? { 'data-state': state } : {})}
      {...(tone ? { 'data-tone': tone } : {})}
      {...(tint ? { 'data-tint': tint } : {})}
      {...(emphasis ? { 'data-emphasis': '' } : {})}
      {...(stale ? { 'data-stale': '' } : {})}
      {...(unknown ? { 'data-unknown': '' } : {})}
      {...(title
        ? { title }
        : autoTitle ? {
            onMouseEnter: (event: { readonly currentTarget: HTMLSpanElement }) => {
              const node = event.currentTarget
              const box = node.querySelector('[data-slot="chip-words"]')
              if (box && chipIsCut(box)) node.title = box.textContent ?? ''
              else node.removeAttribute('title')
            },
          } : {})}
    >
      {stale && <StaleIcon size={11} aria-hidden="true" className={styles.chipGlyph} />}
      {state && <Dot state={state} />}
      <span className={styles.chipWords} data-slot="chip-words">
        {/* Inside `chipWords`, not beside it: a readiness dot sits in the
            chip's own outer gap, but this one takes the words' own — the
            gap the hand-drawn status dot always read at, next to its label. */}
        {!state && dotTone && <Dot tone={dotTone} pulse={dotPulse} shape={dotShape} variant="navigation" />}
        {words}
      </span>
      {stale && <span className="sr-only"> (stale)</span>}
      {unknown && <span className="sr-only"> (unknown)</span>}
    </span>
  )
}

/**
 * A search field: the input with the glass inside it.
 *
 * Every list that grows past a screen gets one of these, and before this each
 * drew its own — some with the glyph, some without, at three heights. One
 * shape, so "this narrows the list below" reads the same on every page.
 */
export const Search = ({
  value,
  onChange,
  placeholder,
  label,
  className,
  autoFocus,
  clear,
  collapsed = false,
  size = 'default',
  icon = 'search',
  title,
  onFocus,
  onBlur,
  onKeyDown,
  inputRef,
  focusIndicator = 'default',
}: {
  value: string
  onChange: (next: string) => void
  placeholder: string
  /** For assistive tech; defaults to the placeholder. */
  label?: string
  className?: string
  autoFocus?: boolean
  /** An icon-only filter expands to the full field when focused. */
  collapsed?: boolean
  /** `bar`: the field itself, as tall as the buttons it stands beside in the window's bar. */
  size?: 'default' | 'bar' | 'compact' | 'bare'
  /** A filter field is still a search input, but its resting glyph says what it narrows. */
  icon?: 'search' | 'filter' | 'none'
  title?: string
  onFocus?: FocusEventHandler<HTMLInputElement>
  onBlur?: FocusEventHandler<HTMLInputElement>
  onKeyDown?: KeyboardEventHandler<HTMLInputElement>
  /** The owning surface may use the input as its initial focus target. */
  inputRef?: Ref<HTMLInputElement>
  /** An always-focused field can let its caret locate focus. */
  focusIndicator?: 'default' | 'caret'
  /** An accessible clear action, present only while the field has a value. */
  clear?: { readonly label: string; readonly onClick: () => void }
}) => (
  <span
    className={cx(styles.search, className)}
    data-slot="search"
    data-size={size}
    data-icon={icon}
    {...(collapsed ? { 'data-collapsed': '' } : {})}
    {...(clear && value ? { 'data-clear': '' } : {})}
  >
    {icon === 'filter'
      ? <FilterIcon size={collapsed ? 16 : size === 'compact' ? 12 : 14} />
      : icon === 'search'
        ? <SearchIcon size={size === 'compact' ? 12 : 14} />
        : null}
    <Input
      ref={inputRef}
      data-focus-indicator={focusIndicator === 'caret' ? 'caret' : undefined}
      type="search"
      spellCheck={false}
      variant={size === 'bare' ? 'bare' : size === 'compact' ? 'quiet' : 'default'}
      controlSize={size === 'bare' ? 'bare' : size === 'compact' ? 'compact' : 'default'}
      className={collapsed ? 'px-0' : size === 'compact' ? styles.searchCompactInput : size === 'default' ? styles.input : size === 'bar' ? cx(styles.input, styles.searchBarInput) : undefined}
      placeholder={collapsed ? '' : placeholder}
      aria-label={label ?? placeholder}
      value={value}
      autoFocus={autoFocus}
      title={title}
      onFocus={onFocus}
      onBlur={onBlur}
      onKeyDown={event => {
        onKeyDown?.(event)
        if (!event.defaultPrevented && event.key === 'Escape' && !event.nativeEvent.isComposing && value !== '' &&
          !event.currentTarget.closest('[data-popup-kind="menu"], [data-popup-kind="wide-menu"], [role="menu"]')) {
          event.preventDefault()
          onChange('')
        }
      }}
      onChange={(event) => onChange(event.target.value)}
    />
    {clear && value ? (
      <Button
        type="button"
        variant="muted"
        size="icon-xs"
        className={styles.searchClear}
        aria-label={clear.label}
        onClick={clear.onClick}
      >
        <CrossIcon />
      </Button>
    ) : null}
  </span>
)

/** The inset around a list of destination rows. */
export const NavigationList = ({ className, ...props }: ComponentProps<'div'>) => (
  <div data-slot="navigation-list" className={cx(styles.navigationList, className)} {...props} />
)

/** A keyboard name shown as a physical key rather than explanatory copy. */
export const Keycap = ({ className, emphasis, ...props }: ComponentProps<'kbd'> & { emphasis?: boolean }) => (
  <kbd data-slot="keycap" data-emphasis={emphasis || undefined} className={cx(styles.keycap, className)} {...props} />
)

/** What `Field` hands its control: the id its label points at, and the wiring to its note. */
export interface FieldControl {
  readonly id: string
  readonly 'aria-describedby'?: string
  readonly 'aria-invalid'?: true
}

/**
 * A control with its name over it, for a form in a dialog.
 *
 * A settings *row* names its control in the row; a *form* names it here. The
 * label is a real `<label>`, so clicking the word focuses the field and a
 * screen reader reads them as one thing. The hint is the one line allowed
 * under a field — what to type, or what will happen — and an error takes its
 * place rather than stacking under it. Both are handed to the control as
 * `aria-describedby`, so what the eye reads under the field is what a reader
 * hears with it; the caller spreads the whole object onto the control rather
 * than picking the id out of it, which is how that wiring stops being a thing
 * anyone has to remember.
 *
 * The label sits 6px over its control and the hint 6px under it, one step
 * smaller than the label, so a hint never reads as large as what you type. A
 * field that may be left empty says so with `optional` — a quiet word at the
 * label's end — rather than a qualifier appended to the label, which read as
 * one long label ("Detail optional").
 */
export const Field = ({
  label,
  hint,
  error,
  optional = false,
  children,
}: {
  label: ReactNode
  hint?: ReactNode
  error?: ReactNode
  /** The field may be left empty: "Optional" at the label's end. */
  optional?: boolean
  /** The control. Spread what it receives: `{(control) => <Input {...control} />}`. */
  children: (control: FieldControl) => ReactNode
}) => {
  const id = useId()
  const noteId = `${id}-note`
  const note = error ?? hint
  const name = (
    <label className={styles.formLabel} htmlFor={id}>
      {label}
    </label>
  )
  return (
    // Focus arriving from outside brings the label into view with its control: scrolled so the control showed and
    // its label sat under the dialog's head, Tab focused the box and left the question it answers cut off (UX round
    // 12-15, New Team). `nearest` moves nothing when the label already shows.
    <div className={styles.formField} data-slot="form-field" onFocus={event => {
      if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
      event.currentTarget.querySelector('label')?.scrollIntoView?.({ block: 'nearest' })
    }}>
      {optional ? (
        <span className={styles.formLabelRow}>
          {name}
          <span className={styles.formOptional} data-slot="form-optional">Optional</span>
        </span>
      ) : name}
      {children({
        id,
        ...(note ? { 'aria-describedby': noteId } : {}),
        ...(error ? { 'aria-invalid': true as const } : {}),
      })}
      {error ? (
        <span id={noteId} className={styles.formError} role="alert">
          {error}
        </span>
      ) : hint ? (
        <span id={noteId} className={styles.formHint}>
          {hint}
        </span>
      ) : null}
    </div>
  )
}

/**
 * Fields, stacked — the body of a dialog that asks for more than one thing.
 * Inside a dialog it keeps the dialog's form rhythm (`DialogForm`): 16px
 * between fields by default, a named 24px section gap when requested, and a
 * legend 6px over its group.
 */
export const FormStack = ({ children, spacing = 'form' }: { children: ReactNode; spacing?: 'form' | 'section' }) => {
  const inDialog = useDialogForm()
  const className = inDialog
    ? cx(dialogStackClass, spacing === 'section' && dialogSectionStackClass)
    : styles.formStack
  return <div className={className} data-slot="form-stack" data-spacing={spacing}>{children}</div>
}

/**
 * The short paragraph that belongs to a group of rows rather than to one of them.
 *
 * Tone follows the one contract (`design/usage.ts`, family `tone`): `warn`
 * only when the person must act now, `bad` only when something is broken or
 * will be lost. Ordinary information — including a stop the person asked for,
 * or a limit that is simply how the thing works — is an untoned note.
 * An optional action follows the sentence and wraps beneath it when narrow.
 */
export const Note = ({
  children,
  tone,
  ink = 'secondary',
  icon,
  action,
  inset,
  layout = 'default',
  measure = 'reading',
  className,
  ...props
}: Omit<ComponentProps<'p'>, 'children'> & {
  children: ReactNode
  tone?: 'warn' | 'bad'
  ink?: 'secondary' | 'muted'
  icon?: ReactNode
  /** One action that can resolve or retry what the note describes. */
  action?: ReactNode
  /** Follow a pane title’s ink column, the table family’s row inset, or a
   *  patch header’s text edge when a file in a patch card shows a sentence
   *  in place of its hunks. */
  inset?: 'pane-title' | 'row' | 'patch'
  /** Inline content may include a middle-truncated path and uses the whole parent measure. */
  layout?: 'default' | 'inline'
  measure?: 'reading' | 'container'
  className?: string
}) => {
  /* In a dialog the form stack spaces the note; a page's note carries its
     own margin under it. */
  const inDialog = useDialogForm()
  return (
  /* A note that says something went wrong is spoken, not only shown: it
     arrives after a press, when a reader is listening for the outcome. */
  <p
    className={cx(styles.note, className)}
    data-slot="note"
    data-layout={layout}
    data-measure={measure}
    {...(inset ? { 'data-inset': inset } : {})}
    {...(inDialog ? { 'data-context': 'dialog' } : {})}
    data-ink={ink}
    {...(icon ? { 'data-icon': '' } : {})}
    {...(action ? { 'data-action': '' } : {})}
    {...(tone ? { 'data-tone': tone } : {})}
    {...(tone === 'bad' ? { role: 'alert' } : {})}
    {...props}
  >
    {action ? <>
      <span data-slot="note-text">{icon}{children}</span>
      <span data-slot="note-action">{action}</span>
    </> : <>{icon}{icon ? <span>{children}</span> : children}</>}
  </p>
  )
}

/** Short supporting facts that belong to a notice or note. */
export const NoteList = ({ className, ...props }: ComponentProps<'ul'>) => (
  <ul data-slot="note-list" className={cx(styles.noteList, className)} {...props} />
)

/**
 * One question, a handful of answers, all of them on screen.
 *
 * The shape is this app's own and stays: a filled track with the chosen answer
 * lifted out of it, which reads as a set in a way a column of radios does not
 * and fits in a settings row's control slot.
 *
 * The *behaviour* is no longer this app's own. It was a row of hand-rolled
 * `role="radio"` buttons, and every one of them was a tab stop &mdash; so a
 * keyboard reaching the fourth choice pressed Tab four times, where a real
 * radio group is one press to enter and arrows to choose. It now sits on
 * `design/ui/radio-group`, the shadcn Base UI build, which brings the roving
 * focus, arrow-key selection, and the form value with it. Home/End stay with
 * the page, following the primitive's radio policy.
 *
 * The canonical radio group supplies radio semantics and roving focus while
 * this pattern supplies the settings-specific segmented appearance.
 * An unavailable answer takes a disabled reason, kept in its hover title.
 */
export const Segmented = <T extends string>({
  look,
  options,
  value,
  onChange,
  label,
}: {
  options: readonly { readonly value: T; readonly label: ReactNode; readonly disabled?: boolean | string }[]
  value: T
  onChange: (next: T) => void
  label: string
  look?: 'underline'
}) => (
  <RadioGroup
    data-look={look}
    variant="choice"
    className={`group/toggle-group flex w-fit items-center rounded-md ${switcherTrack}`}
    aria-label={label}
    value={value}
    onValueChange={next => { if (next !== '') onChange(next as T) }}
  >
    {options.map((option) => (
      <RadioGroupItem
        key={option.value}
        /* Preserve the Segmented marker used by shot probes and recorded guides. */
        data-slot="toggle-group-item"
        variant="choice"
        nativeButton
        render={<Button type="button" variant="ghost" size="pattern" className="disabled:opacity-100" />}
        value={option.value}
        data-pressed={value === option.value ? '' : undefined}
        disabled={!!option.disabled}
        title={typeof option.disabled === 'string' ? option.disabled : undefined}
        /* Tabs and filters share the switcher’s track, size and raised press.
           Keep the primitive's hover from dimming a segment's label. */
        className={cn(switcherItem, 'flex-none hover:text-(--hd-foreground)')}
      >
        {option.label}
      </RadioGroupItem>
    ))}
  </RadioGroup>
)

/** The same segmented setting when it reports a value instead of changing it. */
export const SegmentedReadout = <T extends string>({
  options,
  value,
  label,
}: {
  options: readonly { readonly value: T; readonly label: ReactNode }[]
  value: T
  label: string
}) => (
  <Segmented
    label={label}
    value={value}
    options={options.map((option) => ({ ...option, disabled: true }))}
    onChange={() => {}}
  />
)

/* --- page furniture ------------------------------------------------------ */

/**
 * Names a band of a page’s body with the existing section text role (16px,
 * semibold). `level="label"` keeps field groups, Settings forms and rail cards
 * small. A dialog form always draws its group legend, independent of level.
 */
export const SectionHead = ({
  name,
  description,
  action,
  sticky,
  level = 'heading',
  ink,
  id,
  className,
}: {
  name: ReactNode
  description?: ReactNode
  action?: ReactNode
  sticky?: boolean
  /** Page bands are headings; field groups and card labels opt into the small label. */
  level?: 'label' | 'heading'
  /** A label's ink: `muted` for a quiet band of rows under a label of its own (a group inside a card). */
  ink?: 'muted'
  /** The name's id, for a region named by its head (`aria-labelledby`). */
  id?: string
  className?: string
}) => {
  /* In a dialog a section is a group of the form, and its head is that
     group's legend: the label's size and weight, attached to the group it
     names instead of floating page furniture's 20px above and 8px over it. */
  const inSection = useInPageSection()
  if (useDialogForm()) return <FieldsetLegend id={id} name={name} description={description} action={action} className={className} />
  return (
  <div className={cx(styles.sectionHead, className)} data-section-head="" {...(sticky ? { 'data-sticky': '' } : {})}>
    <div className={styles.sectionHeadContent}>
      <div className={styles.sectionHeadText}>
        {level === 'heading' ? (
          /* The heading and its inline text share the section role, so the
             column sizes the name at the same type it paints. The heading
             owns truncation and the slot used to measure section names. */
          createElement(inSection ? 'h3' : 'h2', { id, className: cx(styles.sectionName, TEXT_ROLE.section), 'data-slot': 'section-name', 'data-level': level }, <Text role="section">{name}</Text>)
        ) : (
          <GroupLabel as={inSection ? 'h3' : 'h2'} id={id} {...(ink ? { ink } : {})} className={styles.sectionName} data-slot="section-name" data-level={level}>{name}</GroupLabel>
        )}
        {description != null && (
          <span className={styles.sectionDescription} data-slot="section-description">{description}</span>
        )}
      </div>
      {action != null && <div className={styles.sectionAction} data-slot="section-action">{action}</div>}
    </div>
  </div>
  )
}

const TEXT_ROLE = {
  wordmark: 'font-(family-name:--hd-font-heading) text-(length:--hd-heading) leading-(--hd-line-heading) font-semibold tracking-(--hd-tracking-heading)',
  page: 'font-(family-name:--hd-font-heading) text-(length:--hd-page-title-size) leading-(--hd-page-title-line) font-semibold tracking-(--hd-tracking-heading)',
  // A page band's heading, below the page title and above a subject.
  section: 'text-(length:--hd-section-title-size) leading-(--hd-section-title-line) font-semibold',
  subject: 'text-base leading-(--hd-line) font-medium',
  // The name of someone — an agent at work or a person — wherever a face is
  // drawn: a chat's sender, a member named inside a sentence. The foundation
  // owns its weight so every content name changes with one token.
  member: 'text-base leading-(--hd-line) font-(--hd-member-weight)',
  row: 'text-sm leading-(--hd-line-sm) font-medium',
  navigation: 'text-sm leading-(--hd-line-sm) font-normal',
  muted: 'text-sm leading-(--hd-line-sm) font-normal',
  // Explicit, not inherited: `docs/design.md`'s "no named text role computes
  // the monospace family" has to hold wherever a caller puts one, and a
  // `<pre>` (`CodeBlock`'s own body, for one) sets the code face on itself —
  // browsers do too, by default — which a role relying on ambient
  // inheritance would otherwise pick up the moment it sat inside one.
  meta: 'text-xs leading-(--hd-line-xs) font-normal font-(family-name:--hd-font-family)',
  figure:
    'text-(length:--hd-figure-size) leading-(--hd-figure-line) font-semibold tracking-[-0.025em] tabular-nums',
  metric: 'text-lg leading-(--hd-metric-line) font-semibold tracking-[-0.015em] tabular-nums',
  value: 'text-base leading-(--hd-line) font-normal tabular-nums',
  /* A sentence at the reading size: `value`'s step and weight, without the
     tabular figures a value lines up by — a reason, a summary, a notice. */
  prose: 'text-base leading-(--hd-line) font-normal',
} as const

const TEXT_ROLE_INK = {
  wordmark: 'text-(--hd-foreground)',
  /* A page's title is the strongest line on it, so it never takes a muted
     container's ink: an empty pane's heading inherited the pane's tertiary
     colour and read fainter than the sentence under it. */
  page: 'text-(--hd-foreground)',
  section: 'text-(--hd-foreground)',
  subject: 'text-(--hd-foreground)',
  member: 'text-(--hd-foreground)',
  row: 'text-(--hd-foreground)',
  navigation: 'text-(--hd-foreground)',
  muted: 'text-(--hd-secondary-foreground)',
  meta: 'text-(--hd-muted-foreground)',
  figure: 'text-(--hd-foreground)',
  metric: 'text-(--hd-foreground)',
  value: 'text-(--hd-foreground)',
  prose: 'text-(--hd-foreground)',
} as const

/** A role's own weight, or one of the scale's rungs in its place. */
const TEXT_WEIGHT = {
  normal: 'font-normal',
  medium: 'font-medium',
  semibold: 'font-semibold',
} as const

const TEXT_INK = {
  primary: 'text-(--hd-foreground)',
  secondary: 'text-(--hd-secondary-foreground)',
  muted: 'text-(--hd-muted-foreground)',
  navigation: 'text-(--hd-sidebar-muted-foreground)',
} as const

export type TextRole = keyof typeof TEXT_ROLE
export type TextProps = Omit<HTMLAttributes<HTMLElement>, 'role'> & {
  as?: 'span' | 'div' | 'p' | 'strong' | 'b' | 'h1' | 'h2' | 'h3' | 'h4' | 'summary' | 'label' | 'li'
  children: ReactNode
  role?: TextRole
  tone?: Tone
  /** Identity colour, kept separate from a tone that judges state. */
  tint?: Tint
  /** Preserve a role's size and weight while selecting one of the three ink tiers. */
  ink?: keyof typeof TEXT_INK
  /**
   * Keep the role's size and ink on a different rung of the weight scale — the
   * words a search matched, lifted inside the line they were found in.
   */
  weight?: keyof typeof TEXT_WEIGHT
  align?: 'start' | 'center' | 'end'
  truncate?: boolean
  /** Beside a text that truncates in the same row: this one never gives way. */
  whole?: boolean
  /** A list summary; its full sentence remains available in detail. 6 is a passage compared side by side (attempts' answers). */
  lines?: 2 | 3 | 6
  /** Put the ellipsis at the beginning, so a path keeps the filename end. */
  truncateFrom?: 'start'
  /** Fade a navigation name at its edge without inventing an ellipsis glyph. */
  fade?: boolean
  numeric?: boolean
  /** A finished item in a checklist: struck through and stepped back, the way a row marked done is. */
  done?: boolean
}

/** The interface's named text roles, including dashboard readouts. */
export const Text = ({
  as = 'span',
  className,
  role = 'muted',
  tone,
  tint,
  ink,
  weight,
  align = 'start',
  truncate,
  whole,
  lines,
  truncateFrom,
  fade,
  numeric,
  done,
  children,
  ...props
}: TextProps) =>
  createElement(
    as,
    {
      ...props,
      'data-slot': 'text',
      'data-role': role,
      ...(tone ? { 'data-tone': tone } : {}),
      ...(tint ? { 'data-tint': tint } : {}),
      ...(ink ? { 'data-ink': ink } : {}),
      ...(weight ? { 'data-weight': weight } : {}),
      ...(truncateFrom ? { 'data-truncate-from': truncateFrom } : {}),
      ...(done ? { 'data-done': '' } : {}),
      className: cx(
        weight ? TEXT_ROLE[role].replace(/font-(?:normal|medium|semibold|\(--hd-member-weight\))/, TEXT_WEIGHT[weight]) : TEXT_ROLE[role],
        tone
          ? inkTone({ tone })
          : tint
            ? inkTint({ tint })
            : ink
              ? TEXT_INK[ink]
              : TEXT_ROLE_INK[role],
        align === 'center' ? 'text-center' : align === 'end' ? 'text-right' : 'text-left',
        (truncate || truncateFrom) && 'truncate',
        whole && 'shrink-0',
        lines === 2 ? 'line-clamp-2' : lines === 3 ? 'line-clamp-3' : lines === 6 ? 'line-clamp-6' : false,
        truncateFrom === 'start' && '[direction:rtl] text-left',
        fade && 'overflow-hidden whitespace-nowrap [mask-image:var(--hd-fade)]',
        numeric && 'tabular-nums',
        done && 'line-through opacity-60',
        className,
      ),
    },
    children,
  )

/**
 * The mark at the head of a line of text — a bullet, a task's check.
 *
 * It is set in the text's own role and is one of that text's lines tall (a
 * zero-width space is the line's strut), with the mark centred in it; the
 * row lays the two out on their first baseline, so the mark sits on the
 * middle of the label's first line however many lines the label wraps to and
 * whatever box the label is drawn in. `role` is the label's.
 * A status mark that carries meaning of its own takes a `label`; decorative
 * marks stay hidden from assistive technology.
 */
export const TextMark = ({
  role = 'navigation',
  tone,
  label,
  className,
  children,
}: {
  role?: TextRole
  /** A mark that judges — a finished step, a failed one — takes its tone's ink; every other mark is muted. */
  tone?: Tone
  label?: string
  className?: string
  children: ReactNode
}) => (
  <Text
    role={role}
    ink="muted"
    {...(tone ? { tone } : {})}
    aria-hidden={label ? undefined : true}
    aria-label={label}
    data-mark=""
    className={cx('inline-flex w-3 shrink-0 items-center justify-center', className)}
  >
    {'\u200b'}
    {children}
  </Text>
)

/** The label line above navigation rows, including the controls that act on that list. */
export const NavigationGroupHeader = ({
  label,
  filtering = false,
  keepLabelWhenFiltering = false,
  inset = 'bar',
  labelInk = 'secondary',
  className,
  children,
  ...props
}: HTMLAttributes<HTMLDivElement> & {
  label: ReactNode
  filtering?: boolean
  /** Keep an active-state label beside a filter when that state must stay visible. */
  keepLabelWhenFiltering?: boolean
  /**
   * Which row's left column this header's label answers to. `'bar'` — the
   * default — is the sidebar's, whose own filter bar carries a padding this
   * header adds back in (`--hd-bar-ink`). A rail with no bar of its own,
   * such as the app window's nav, reads `'nav'` instead: the row's own
   * `--hd-nav-inset`, the same number `Button size="navigation"` uses.
   * `'row'` answers to the frame's fixed icon edge inside an inset column.
   */
  inset?: 'bar' | 'nav' | 'row' | 'action'
  labelInk?: 'secondary' | 'muted'
  children?: ReactNode
}) => (
  <GroupLabel as="div" surface="navigation" navigationInset={inset}
    {...props}
    data-slot="navigation-group-header"
    data-surface=""
    {...(filtering ? { 'data-filtering': '' } : {})}
    {...(keepLabelWhenFiltering ? { 'data-keep-label': '' } : {})}
    {...(inset === 'nav' ? { 'data-inset': 'nav' } : {})}
    className={cx(styles.navigationGroupHeader, className)}
  >
    <GroupLabel ink={labelInk} className={styles.navigationGroupLabel} data-slot="navigation-group-label">{label}</GroupLabel>
    {children}
  </GroupLabel>
)

/* Inside a card of rows: a `RowChoice` here is a settings row, whatever
   surrounds the card, because a compact radio row reaching past its column
   would be clipped by the card's edge. */
const RowsCardContext = createContext(false)

/**
 * A card of rows. Every settings page is made of these and nothing else.
 *
 * A card with nothing in it is not drawn: an empty list left a stray 2px
 * rule in the middle of a form. Inside a dialog, a card that is a radio group
 * of `RowChoice` rows and nothing else is a `ChoiceList` — no card, and each
 * row a compact radio row. A radio group of anything else (a branch picker of
 * row buttons) keeps its card, its edge and its ground.
 *
 * Use `layout="field-actions"` when each row names a field above its input.
 * The widest group of actions sets one column beside all the inputs.
 */
export const Rows = ({
  children,
  className,
  layout,
  ...props
}: HTMLAttributes<HTMLDivElement> & { children: ReactNode; layout?: 'field-actions' }) => {
  const inDialog = useDialogForm()
  const rows = Children.toArray(children)
  if (rows.length === 0) return null
  if (inDialog && props.role === 'radiogroup' && rows.every((row) => isValidElement(row) && row.type === RowChoice)) {
    return <div className={cx(choiceListClass, className)} data-slot="choice-list" {...props}>{children}</div>
  }
  return (
    <div
      className={cx(styles.rows, layout === 'field-actions' && styles.fieldActions, className)}
      // Not when this card is also a `radiogroup`: outside a dialog that
      // role is a bare wrapper around a list of answers (a branch picker's
      // row buttons, say) rather than the settings card a `SectionHead`'s
      // inset answers to, and `DialogForm.test.tsx` pins that shape as
      // carrying no slot of its own.
      {...(props.role !== 'radiogroup' ? { 'data-slot': 'rows' } : {})}
      {...(inDialog ? { 'data-context': 'dialog' } : {})}
      {...props}
    >
      <RowsCardContext.Provider value>{children}</RowsCardContext.Provider>
    </div>
  )
}

/**
 * Rows that belong to the row above them, set in to its title: the choices a
 * step passed over, under the step. They stay rows of the same card — a card
 * of their own drew a box inside a box.
 */
export const SubRows = ({ label, children }: { label: string; children: ReactNode }) => (
  <div role="group" aria-label={label} className={styles.subRows} data-slot="sub-rows">{children}</div>
)

/**
 * A row's second line. A sentence wraps and arrives whole — rule 9's "an
 * earned line has to arrive whole" — so wrapping is the default and the
 * attribute the stylesheet and the tests key on (`data-wrap`) says so. Only a
 * name or a path, whose end is the least of it, gives way on one line.
 */
const RowDesc = ({ truncate, balance, children }: { truncate: boolean; balance?: boolean; children: ReactNode }) => (
  <span className={cx(styles.rowDesc, truncate && styles.rowDescTruncate, balance && !truncate && styles.rowDescBalance)} data-slot="row-desc" data-wrap={truncate ? undefined : 'true'}>
    {children}
  </span>
)

/* A title's chip keeps its own width; only the record name is clipped. */
const RowTitle = ({ kind, title: given, chip }: { kind: 'setting' | 'record'; title: ReactNode; chip?: ReactNode }) => {
  const title = titleWords(given)
  return (
  <span className={cx(styles.rowTitle, Boolean(chip) && styles.rowTitleWithChip)} data-slot="row-title">
    {kind === 'record'
      ? <Clipped data-slot={chip ? 'row-title-name' : undefined} className={cx(styles.rowClippedTitle, Boolean(chip) && styles.rowTitleName)}>{title}</Clipped>
      : chip ? <span data-slot="row-title-name" className={styles.rowTitleName}>{title}</span> : title}
    {chip ? <span className={styles.rowTitleChip} data-slot="row-title-chip"><ChipLook.Provider value="quiet">{chip}</ChipLook.Provider></span> : null}
  </span>
  )
}

/**
 * A named row with optional text below it. Keep the title scannable and put
 * its full sentence in `desc`, where it wraps as an earned second line.
 * Use `body` for blocks below the divider that share the row's text inset.
 * `density="compact"` is a card row at panel-row height with a 16px face, no
 * divider, one trailing value and one action.
 */
export const Row = ({
  density = 'default',
  tooltip,
  unavailable = false,
  layout = 'default',
  reserveChevronSlot = false,
  mark,
  face,
  kind = 'setting',
  title,
  titleChip,
  desc,
  body,
  truncateDesc = false,
  balanceDesc,
  reading,
  control,
  className,
  ...props
}: {
  /** See Row's compact-density contract above. */
  density?: 'default' | 'compact'
  /** The complete row fact on hover. */
  tooltip?: string
  /** Unavailable record identity is quiet; its reason, state and editing controls remain readable. */
  unavailable?: boolean
  /** Record titles stay whole; narrow rows put metadata and state below. */
  layout?: 'default' | 'record' | 'aligned-control' | 'stacked-control'
  /** Keep the trailing control in the same column as row buttons without showing a drill-in mark. */
  reserveChevronSlot?: boolean
  mark?: ReactNode
  /** A face that draws its own ground or ring, without another tile. */
  face?: ReactNode
  /** Records use the table family name and fact roles; controls retain settings labels. */
  kind?: 'setting' | 'record'
  title: ReactNode
  /** A chip beside the title, kept visible while a record name gives way. */
  titleChip?: ReactNode
  desc?: ReactNode
  /** The description is a name or a path, which gives way at its end on one line. A sentence never does: by default it wraps and arrives whole. */
  truncateDesc?: boolean
  body?: ReactNode
  balanceDesc?: boolean
  /** Numeric reading in a trailing column shared with the row's optional action. */
  reading?: ReactNode
  control?: ReactNode
  className?: string
  ref?: Ref<HTMLDivElement>
} & Omit<HTMLAttributes<HTMLDivElement>, 'title'>) => (
  <>
  <div className={cx(styles.row, layout === 'record' && styles.rowRecord, layout === 'aligned-control' && styles.rowAlignedControl, layout === 'stacked-control' && styles.rowStackedControl, className)} data-slot="row" data-density={density === 'compact' ? density : undefined} title={tooltip} data-kind={kind} data-unavailable={unavailable || undefined} {...props}>
    {face ? <span className={styles.rowFace} data-slot="row-face">{face}</span> : mark ? <span className={styles.rowMark} data-slot="row-mark">{mark}</span> : null}
    <span className={styles.rowText}>
      <RowTitle kind={kind} title={title} chip={titleChip} />
      {desc ? <RowDesc truncate={truncateDesc} balance={balanceDesc}>{desc}</RowDesc> : null}
    </span>
    {reading != null ? <span className={cx(styles.rowCtl, styles.rowReading)} data-slot="row-ctl">
      {control}<RowValue numeric>{reading}</RowValue>
    </span> : control ? reserveChevronSlot ? (
      <span className={styles.rowEnd} data-slot="row-end">
        <span className={styles.rowCtl} data-slot="row-ctl"><ChipLook.Provider value="quiet">{control}</ChipLook.Provider></span>
        <span className={styles.rowChev} data-slot="row-chevron-space" aria-hidden="true" />
      </span>
    ) : <span className={styles.rowCtl} data-slot="row-ctl"><ChipLook.Provider value="quiet">{control}</ChipLook.Provider></span> : null}
  </div>
  {body != null && <div className={styles.rowBody} data-slot="row-body">{body}</div>}
  </>
)

/**
 * A row whose one control is a tick, ticked from anywhere on it: a name that
 * did nothing sent people hunting for the small box at the row's far end. The
 * box stays the keyboard's target and the row's name for it; the rest of the
 * line is only a wider place to press.
 */
export const CheckRow = ({ title, desc, label, checked, disabled = false, onCheckedChange }: {
  readonly title: ReactNode
  readonly desc?: ReactNode
  /** The box's own name. */
  readonly label: string
  readonly checked: boolean
  readonly disabled?: boolean
  readonly onCheckedChange?: (checked: boolean) => void
}) => (
  <Row
    title={title}
    desc={desc}
    className={disabled ? undefined : styles.rowTick}
    onClick={disabled ? undefined : (event) => {
      // The box answers for itself, and so does the hidden input it presses.
      if ((event.target as Element).closest('[role="checkbox"], input, button, a')) return
      onCheckedChange?.(!checked)
    }}
    control={<Checkbox checked={checked} disabled={disabled} aria-label={label} onCheckedChange={(next) => onCheckedChange?.(next === true)} />}
  />
)

/**
 * The drill-in chevron's edge, in px: the one width the row's trailing column
 * of marks is built on. The chevron is drawn at it, and a fold's mark is
 * centred in a box of it, so the two share one column.
 */
const ROW_CHEVRON = 15

/**
 * What a row that opens something also folds in place: the accounts under an
 * agent. The fold is a second target at the row's end, beside the button
 * rather than inside it.
 */
export interface RowFold {
  readonly open: boolean
  readonly onToggle: () => void
  /** The fold's name, which says what it shows or hides. */
  readonly label: string
}

/**
 * The same row, when the whole line opens something.
 *
 * With a `fold`, the row is two targets on one line: the button that opens,
 * and at its end a fold that shows or hides what the row holds, wearing the
 * trailing disclosure mark — down while folded, up while open — so it never
 * reads as the drill-in chevron. The row keeps its inset and its one rule
 * around both: the rule is the pair's, drawn under it unless it is its card's
 * last row, as any row's is.
 *
 * With an `action`, the row's one thing to do stands at its end as a real
 * button beside the opener — Sign in on an agent that is signed out, Retry
 * on one that failed — where the chevron would be. It cannot go in `control`:
 * that sits inside the row's own button, and a button in a button is not a
 * button to anyone using a keyboard or a screen reader. The whole line still
 * opens; the action is the shortcut past the page it opens.
 */
export const RowButton = ({
  mark,
  face,
  kind = 'setting',
  title,
  titleChip,
  layout = 'default',
  desc,
  truncateDesc = false,
  control,
  onClick,
  chevron = true,
  fold,
  action,
  className,
  ...rest
}: {
  mark?: ReactNode
  /** A face that draws its own ground or ring, without another tile. */
  face?: ReactNode
  /** Records use the table family name and fact roles; controls retain settings labels. */
  kind?: 'setting' | 'record'
  title: ReactNode
  /** A chip beside the title, kept visible while a record name gives way. */
  titleChip?: ReactNode
  /** A record keeps its human title whole; narrow rows put metadata and state below it. */
  layout?: 'default' | 'record'
  desc?: ReactNode
  /** The description is a name or a path, which gives way at its end on one line. A sentence never does: by default it wraps and arrives whole. */
  truncateDesc?: boolean
  control?: ReactNode
  onClick: () => void
  chevron?: boolean
  /** A fold at the row's end, beside the button. */
  fold?: RowFold
  /** The row's one action, a `Button`, at its end beside the opener — in the chevron's place. */
  action?: ReactNode
  className?: string
  ref?: Ref<HTMLButtonElement>
  /*
   * Anything else the caller needs on the button itself — `data-slot`, an
   * `aria-label`, a `title`. Passed through rather than left to the caller
   * to wrap this in a div: the hairlines come from `.rowButton`'s own
   * `border-bottom` and `.row:last-child`, so a wrapper around each row
   * makes every one of them a last child and the list loses every rule.
   */
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'title' | 'onClick' | 'className'>) => {
  const button = (
    <Button variant="row" size="pattern"
      type="button"
      className={cx(styles.row, styles.rowButton, layout === 'record' && styles.rowRecord, className)}
      data-kind={kind}
      data-focus-ring="inset"
      onClick={onClick}
      {...rest}
    >
      {face ? <span className={styles.rowFace} data-slot="row-face">{face}</span> : mark ? <span className={styles.rowMark} data-slot="row-mark">{mark}</span> : null}
      <span className={styles.rowText}>
        <RowTitle kind={kind} title={title} chip={titleChip} />
        {desc ? <RowDesc truncate={truncateDesc}>{desc}</RowDesc> : null}
      </span>
      {/* The control and the chevron are one trailing item, so a row too narrow
          for them beside the title wraps them together and they keep the row's
          end on either line. */}
      {control || (chevron && !fold && !action) ? (
        <span className={styles.rowEnd}>
          {control ? <span className={styles.rowCtl} data-slot="row-ctl"><ChipLook.Provider value="quiet">{control}</ChipLook.Provider></span> : null}
          {chevron && !fold && !action ? (
            <span className={styles.rowChev}>
              <ChevronIcon size={ROW_CHEVRON} />
            </span>
          ) : null}
        </span>
      ) : null}
    </Button>
  )
  if (!fold && !action) return button
  return (
    <div className={styles.rowFolding} data-slot="row-folding" {...(fold?.open ? { 'data-open': '' } : {})}>
      {button}
      {/* The inset around the action is lit with the row under the pointer,
          so a click on it opens the row, as a click on the row does; the
          action's own button is the keyboard's target. */}
      {action ? (
        <span
          className={styles.rowActionEnd}
          data-slot="row-action"
          onClick={(event) => {
            if (event.target === event.currentTarget) onClick()
          }}
        >
          {action}
        </span>
      ) : null}
      {fold ? (
      <span className={styles.rowFoldEnd} style={{ '--row-chevron': `${ROW_CHEVRON}px` } as CSSProperties}>
        <Button
          variant="row"
          size="pattern"
          type="button"
          className={styles.rowFold}
          aria-expanded={fold.open}
          aria-label={fold.label}
          onClick={fold.onToggle}
        >
          <DisclosureChevron open={fold.open} placement="trailing" size="lg" />
        </Button>
      </span>
      ) : null}
    </div>
  )
}

/**
 * A row that is one of several answers to the same question.
 *
 * The tick sits on the left, where a list of choices reads as a list rather
 * than as a column of unrelated switches — and the chosen row is the only one
 * carrying ink, so the answer is findable without reading all of them.
 *
 * Inside a dialog it is a compact radio row instead (`ChoiceRow`): a radio on
 * the title's line and the description under it in the hint step — unless it
 * stands in a card of rows, where it stays the settings row the card is
 * built for.
 */
export const RowChoice = ({
  title,
  desc,
  tooltip,
  truncateDesc = false,
  selected,
  tabStop,
  autoFocus,
  disabled,
  onClick,
}: {
  title: ReactNode
  desc?: ReactNode
  /** The paraphrase a row does not earn on screen, on hover: the same string as `title` (rule 9). */
  tooltip?: string
  /** The description is a name or a path, which gives way at its end on one line. A sentence never does: by default it wraps and arrives whole. */
  truncateDesc?: boolean
  selected: boolean
  /** The Tab entry when a radio group has no selected answer. */
  tabStop?: boolean
  /** Focuses this row once, when it mounts, without scrolling: a list of answers that arrives after its dialog opened. */
  autoFocus?: boolean
  disabled?: boolean
  onClick: () => void
}) => {
  const inDialog = useDialogForm()
  const inCard = useContext(RowsCardContext)
  // Read once, at mount, as `ChoiceRow` does: a re-render does not steal focus back.
  const focusOnce = useRef(autoFocus)
  const focusWithoutScrolling = useCallback((node: HTMLButtonElement | null): void => {
    if (focusOnce.current) node?.focus({ preventScroll: true })
  }, [])
  if (inDialog && !inCard) {
    return <ChoiceRow title={title} desc={desc} truncateDesc={truncateDesc} selected={selected} tabStop={tabStop} autoFocus={autoFocus} disabled={disabled} onClick={onClick} />
  }
  return (
  <Button variant="row" size="pattern"
    ref={focusWithoutScrolling}
    type="button"
    role="radio"
    aria-checked={selected}
    tabIndex={selected || tabStop ? 0 : -1}
    disabled={disabled}
    title={tooltip}
    className={cx(styles.row, styles.rowButton, styles.rowChoice)}
    onClick={onClick}
    onKeyDown={stepRadio}
  >
    <span className={styles.choiceMark} data-slot="row-choice-mark">{selected ? <CheckIcon size={15} /> : null}</span>
    <span className={styles.rowText}>
      <span className={styles.rowTitle}>{title}</span>
      {desc ? <RowDesc truncate={truncateDesc}>{desc}</RowDesc> : null}
    </span>
  </Button>
  )
}

/** Legacy artwork presentation; account identity uses PersonFace and the app uses AppIcon. */
const IdentityPicture = ({
  presentation = 'legacy',
  avatar,
  pictureDataUrl,
  size,
  className,
}: {
  readonly presentation?: 'legacy' | 'person' | 'app'
  readonly avatar?: unknown
  /** An account raster supplied by the host, never a remote URL. */
  readonly pictureDataUrl?: string | null
  /** The tile's edge in px; absent, the tile fills its box. */
  readonly size?: number
  readonly className?: string
}) => {
  const accountPicture = pictureDataUrl && /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(pictureDataUrl) ? pictureDataUrl : null
  const artwork = presentation === 'app' ? appIconSrc(avatar) : avatarSrc(avatar)
  const plated = presentation === 'app' ? hasAppIconPlate(avatar) : hasAvatarPlate(avatar)
  const source = accountPicture ?? (presentation === 'person' ? null : artwork)
  const [failedPicture, setFailedPicture] = useState<string | null>(null)
  const src = source === failedPicture ? null : source
  const picture = src ? <img className={styles.avatarPicture} src={src} alt="" draggable={false} referrerPolicy="no-referrer" onError={() => setFailedPicture(src)} /> : null
  return (
    <span
      className={cx(styles.avatar, presentation === 'app' && styles.appIcon, className)}
      data-shape={presentation === 'app' ? 'square' : 'face'}
      {...(size === undefined
        ? { 'data-fill': '' }
        : { 'data-size': size > 32 ? 'm' : 's', style: { width: size, height: size } })}
      aria-hidden="true"
    >
      {picture ? (
        !accountPicture && plated
          ? <span className={styles.avatarPicturePlate} data-slot="face-picture-plate" data-crop="">{picture}</span>
          : picture
      ) : (
        // 0.44 is the ratio the seat always drew at: an 11px mark in its
        // 24px disc, 13px in the menu's 30px one. A filling tile sizes the
        // mark in the stylesheet, by the same ratio.
        presentation === 'person' ? <UserIcon size={size === undefined ? 16 : Math.round(size * 0.6)} /> : <HarnessMark size={size === undefined ? 16 : Math.round(size * 0.44)} />
      )}
    </span>
  )
}

/** Retained artwork contract for existing design examples. */
export const Face = (props: Omit<Parameters<typeof IdentityPicture>[0], 'presentation'>) => <IdentityPicture {...props} />

/** A person uses only the host's bounded raster, with a neutral person fallback. */
export const PersonFace = (props: Omit<Parameters<typeof IdentityPicture>[0], 'presentation' | 'avatar'>) => <IdentityPicture {...props} presentation="person" />

/** Application artwork is a thing's tile, independent of account identity and Faces. */
export const AppIcon = (props: Omit<Parameters<typeof IdentityPicture>[0], 'presentation' | 'pictureDataUrl'>) => <IdentityPicture {...props} presentation="app" />

/**
 * One line of text that ellipsises, and says itself whole on hover — only
 * while it is cut. A title on text that is not cut repeats what you are
 * reading and hides the tooltip of whatever holds it (the seat's "New
 * sessions run as …"), so the title is decided as the pointer arrives, from
 * whether the text overflows its box right then. Pass `truncate` for the
 * one-line ellipsis; the caller's class supplies width and minimum-size
 * constraints.
 */
export const Clipped = ({ className, title, truncate = false, children, ...props }: Omit<HTMLAttributes<HTMLSpanElement>, 'children'> & { readonly truncate?: boolean; readonly children: ReactNode }) => (
  <span
    {...props}
    className={cx(className, truncate && 'truncate')}
    title={title}
    onMouseEnter={(event) => {
      const node = event.currentTarget
      if (node.scrollWidth > node.clientWidth) node.title = node.textContent ?? ''
      else if (!title) node.removeAttribute('title')
    }}
  >
    {children}
  </span>
)

/** A secondary verb at the end of a settings row, sized to match its choice controls. */
export const RowAction = (props: Omit<ComponentProps<typeof Button>, 'variant' | 'size'>) => (
  <Button {...props} {...rowActionLook} />
)

/**
 * A row's answer in words. A wrapped text answer takes its line under the
 * title; a `numeric` one — money, a count — is compact: it keeps the row's
 * end on tabular figures, where a column of them lines up by place.
 * A value standing in for a loading control can reserve its height.
 */
export const RowValue = ({ children, className, numeric = false, reserveControl = false }: {
  children: ReactNode; className?: string; numeric?: boolean; reserveControl?: boolean
}) => (
  <span className={cx(styles.rowFixed, numeric && 'tabular-nums', reserveControl && 'inline-flex min-h-(--hd-btn-h) items-center', className)}
    {...(numeric ? { 'data-numeric': '' } : {})}>{children}</span>
)

/**
 * A value typed into a settings row — a port, a count, a daily cap — as
 * compact as the switch beside it, and applied the way the switch is.
 *
 * Settings pages never show a Save button: a switch applies as it is flipped,
 * and this applies when the typing is done — on Enter, or when focus leaves
 * the field for somewhere else in the window. Escape puts back what is stored
 * (and only then lets Escape close the window around it), and says so with
 * `onRestore`. Nothing is sent while the text still reads as stored, so
 * tabbing through the page writes nothing.
 *
 * Leaving the window is not finishing: Cmd-Tab away mid-number blurs the
 * field, and applying "1" of "10" there would be a guess. So a blur while the
 * document has lost focus keeps the draft, and the next real blur or Enter
 * applies it. A field that goes away mid-edit (the page closing) drops its
 * draft rather than applying it on the way out: an unmount cannot show a
 * refusal, and a write the person cannot see fail is worse than one they did
 * not finish.
 *
 * The row owns the name (`aria-label` repeats the row's title for a reader),
 * the field owns only the value, at the width of the value it holds: a
 * five-digit port in a 715px field said the field was the subject of the page.
 * A value the caller refuses stays in the field, marked `invalid`, with the
 * caller's `Note` saying why, so the person can mend what they typed rather
 * than type it again.
 */
export const RowInput = ({
  value,
  onCommit,
  invalid = false,
  width = 'number',
  onRestore,
  className,
  ...props
}: Omit<ComponentProps<typeof Input>, 'value' | 'defaultValue' | 'onChange' | 'onBlur' | 'onKeyDown' | 'aria-invalid'> & {
  /** What is stored now. The field shows it again whenever it changes. */
  value: string
  /** The finished edit. Called only when it differs from `value`. */
  onCommit: (next: string) => void
  /** The caller refused the last commit; its `Note` says why (link it with `aria-describedby`). */
  invalid?: boolean
  /** Escape put the stored value back: the caller's refusal no longer applies. */
  onRestore?: () => void
  /** `number` for a port, a count or an amount; `text` for a short word. */
  width?: 'number' | 'text'
  'aria-label': string
}) => {
  const [draft, setDraft] = useState(value)
  // What is stored moved (a commit landed, or another window wrote it): the
  // field follows it rather than holding an edit of a value that is gone.
  useEffect(() => setDraft(value), [value])
  const commit = (): void => {
    if (draft !== value) onCommit(draft)
  }
  return (
    <Input
      {...props}
      data-slot="row-input"
      value={draft}
      {...(invalid ? { 'aria-invalid': true } : {})}
      className={cx(width === 'number' ? 'w-24' : 'w-48', className)}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => {
        // The window lost focus, not the field: keep the draft for later.
        if (!document.hasFocus()) return
        commit()
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          commit()
        } else if (event.key === 'Escape' && (draft !== value || invalid)) {
          event.preventDefault()
          event.stopPropagation()
          setDraft(value)
          onRestore?.()
        }
      }}
    />
  )
}

export const RowMark = ({ children, className }: { children: ReactNode; className?: string }) => (
  <span className={cx(styles.rowMark, className)}>{children}</span>
)

export const DetailMark = ({ children, className, shape = 'square', badge }: { children: ReactNode; className?: string; shape?: 'square' | 'face'; badge?: ReactNode }) => (
  <span className={cx(styles.detailMark, badge != null && 'relative overflow-visible', className)} data-shape={shape}>
    {children}
    {badge != null && <FaceBadge>{badge}</FaceBadge>}
  </span>
)

/**
 * Code and output in the code face.
 *
 * `block` is text set as a block — laid out line for line, at the code step
 * and its leading, inset from the box it fills: a file's text standing in a
 * card where an editor would be (a plugin panel's code block), a raw envelope
 * a message was sent in, the detail of an Agent that could not be read.
 * `ground="muted"` gives the block a plate of its own, on the muted ground at
 * the small corner and in the secondary ink, for one that sits among
 * sentences rather than filling a card. `wrap` folds long lines instead of
 * scrolling them, for text read as prose rather than aligned as code.
 */
export const CodeText = ({
  as = 'span',
  size = 'default',
  block = false,
  ground = 'none',
  wrap = false,
  spaced = false,
  className,
  children,
  ...props
}: HTMLAttributes<HTMLElement> & {
  as?: 'span' | 'code' | 'pre'
  size?: 'default' | 'inherit'
  block?: boolean
  /** A block's own plate; only a `block` takes one. */
  ground?: 'none' | 'muted'
  /** Fold long lines; a bare pre keeps its enclosing body's inset. `words`, for a command on a narrow line, folds
      between its words: a browser also breaks after a hyphen, which leaves `--` on one line and its flag on the next. */
  wrap?: boolean | 'words'
  /** Space the characters, for a code read aloud and typed elsewhere — a one-time code. */
  spaced?: boolean
  children: ReactNode
}) => createElement(as, {
  ...props,
  'data-slot': 'code-text',
  'data-size': size,
  ...(block ? { 'data-block': '' } : {}),
  ...(block && ground !== 'none' ? { 'data-ground': ground } : {}),
  ...((block || as === 'pre') && wrap ? { 'data-wrap': '' } : {}),
  ...(spaced ? { 'data-spaced': '' } : {}),
  className: cx(styles.mono, size === 'inherit' && styles.monoInherit, block && styles.monoBlock, className),
}, wrap === 'words' && typeof children === 'string'
  ? children.split(' ').map((word, index) => <Fragment key={index}>{index > 0 && ' '}<span className="inline-block max-w-full">{word}</span></Fragment>)
  : children)

/** Initials inside a row's neutral mark. They identify the thing without becoming its name. */
export const Monogram = ({ children, className }: { children: ReactNode; className?: string }) => (
  <span data-slot="monogram" className={cx(styles.monogram, className)}>{children}</span>
)

/** Compact facts whose dot separators belong to the role, not to each caller. */
export const MetaList = ({ children, className, ink = 'secondary' }: { children: ReactNode; className?: string; ink?: 'secondary' | 'muted' }) => (
  <span data-slot="meta-list" className={cx(styles.metaList, ink === 'muted' && styles.metaListMuted, className)}>{children}</span>
)

/**
 * A row's second line when the row owns a short list — an agent's accounts —
 * as one line per item instead of "the first and 2 more". Each line is a name
 * that gives way at its end and the facts after it, which keep their width;
 * a list long enough to need a fold is a page's, not a row's.
 */
export const DescLines = ({ children, className }: { children: ReactNode; className?: string }) => (
  <span data-slot="desc-lines" className={cx(styles.descLines, className)}>{children}</span>
)

/** One line of `DescLines`: a mark, the name, then what is true of it. */
export const DescLine = ({ mark, name, children, title }: { mark?: ReactNode; name: ReactNode; children?: ReactNode; title?: string }) => (
  <span data-slot="desc-line" className={styles.descLine} title={title}>
    {mark}
    <span data-slot="desc-line-name" className={styles.descLineName}>{name}</span>
    {children}
  </span>
)

/** Inline parts of one value, wrapped together with the shared chip gap. */
export const InlineParts = ({ children, className, wrap = true, actionHeight, ...props }: HTMLAttributes<HTMLSpanElement> & { children: ReactNode; wrap?: boolean; actionHeight?: boolean }) => (
  <span {...props} className={cx(styles.inlineParts, className)} data-slot="inline-parts" data-nowrap={!wrap || undefined} data-action-height={actionHeight || undefined}>{children}</span>
)

/**
 * A folder, a branch or a Flow as a row's value: one line, cut at its end and whole on hover while it is cut. `trail`
 * is a word about it (a "worktree" chip) that keeps its place beside the cut name.
 */
export const InlineName = ({ children, trail }: { readonly children: ReactNode; readonly trail?: ReactNode }) => (
  <InlineParts wrap={false} className="max-w-full align-bottom"><Clipped truncate className="min-w-0">{children}</Clipped>{trail}</InlineParts>
)

/** A command inside a sentence, with its own Copy beside it: the two stay on one line and never leave the row's width. */
export const InlineCommand = ({ text, onCopyError }: { readonly text: string; readonly onCopyError?: () => void }) => (
  <InlineParts wrap={false} className="max-w-full gap-1 align-baseline">
    <CodeText as="code">{text}</CodeText>
    <CopyButton text={text} label={`Copy ${text}`} onError={onCopyError} />
  </InlineParts>
)

export const AccountMark = ({
  as = 'span',
  size,
  className,
  children,
  badge,
  ...props
}: Omit<HTMLAttributes<HTMLElement>, 'data-tint'> & {
  as?: 'span' | 'button'
  /** `dot` is the account's colour alone, for a line whose owner is already drawn. */
  size?: 'sm' | 'lg' | 'dot' | 'row' | 'menu'
  /** One of the accounts' own tints — never a design-system tint at large: #991 once shipped teal and orange, neither of which is a tint an account can wear. */
  'data-tint'?: AccountTint
  badge?: ReactNode
  children: ReactNode
}) => createElement(as, {
  ...props,
  // An account is a hollow ring, never a face: declared so the faces rule can
  // tell the two apart on a screen that draws both.
  'data-shape': 'round',
  ...(as === 'button' ? { type: 'button' } : {}),
  className: cx(styles.avatar, badge != null && 'relative overflow-visible', as === 'button' && styles.avatarButton, size === 'sm' && styles.avatarSm, size === 'lg' && styles.avatarLg, size === 'dot' && styles.avatarDot, size === 'row' && styles.avatarRow, size === 'menu' && styles.avatarMenu, className),
}, children, badge != null && <FaceBadge>{badge}</FaceBadge>)

export const FileButton = ({
  label,
  accept,
  disabled,
  onFile,
}: {
  label: ReactNode
  accept?: string
  disabled?: boolean
  onFile: (file: File) => void
}) => (
  <label
    className={buttonVariants(rowActionLook)}
    aria-disabled={disabled || undefined}
  >
    {label}
    <Input
      type="file"
      accept={accept}
      hidden
      disabled={disabled}
      onChange={(event) => {
        const file = event.target.files?.[0]
        event.target.value = ''
        if (file) onFile(file)
      }}
    />
  </label>
)

/** Back navigation whose label sits on the page content edge. */
export const SettingsBack = ({ children, onClick, label }: { readonly children: ReactNode; readonly onClick: () => void; readonly label?: string }) =>
  <Button variant="ghost" size="sm" textEdge="start" onClick={onClick} aria-label={label}><ArrowLeftIcon size={14} />{children}</Button>
