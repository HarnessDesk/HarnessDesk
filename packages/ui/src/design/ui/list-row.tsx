import { Fragment, useLayoutEffect, useRef, useState } from 'react'
import type * as React from 'react'

import { cn } from '@/lib/utils'
import { ChipLook } from './tone'

/**
 * A line in a list of things, each of which has a face, a name and a reading.
 *
 * Recent sessions, lead sources, top files, connected accounts, agents on a
 * workspace. Once a screen has three of these lists it has three subtly
 * different rows, and the version that grew a second line grew it everywhere.
 *
 * The parts are slots rather than props so a row can hold whatever the list is
 * actually about — a `Delta` on one screen, a `Progress` on the next, a chip
 * and a menu on a third — without this component learning about any of them.
 *
 * `interactive` is a real decision and not a hover style: a row that lights up
 * is a row that promises to do something when pressed. A list of readings is
 * not clickable, and giving it a hover ground teaches the reader to click
 * things that ignore them.
 *
 * The subtitle follows the repo's rule (`docs/design.md`): it is earned by
 * a fact that varies — a path, a count, a reason — and not spent on restating
 * the title in more words. A small state light belongs in `mark`, beside
 * the text column, so it never indents the title alone. An empty mark slot
 * reserves the same column for read and unread rows.
 *
 * `subtitleLayout="below"` gives an earned description the whole row's
 * reading width. The face, name and control share one centred heading;
 * the description and any metadata follow beneath it at full width. Faces
 * centre on that heading, rather than the combined heading and description.
 * This supports narrow panes whose
 * remaining text column cannot hold a readable sentence. On a small row the
 * lead is one 16px icon, so the words keep the name's own left edge.
 */

/* `title` is omitted from the div's own props before being re-declared. It is
   documented here as a `ReactNode`, but intersecting it with the HTML `title`
   attribute — which is a `string` — narrowed it to `string & ReactNode`, so a
   row whose name was anything but a bare string did not compile. Every other
   component in this folder that re-declares `title` already omits it first;
   this one did not, and the slot was a `ReactNode` in the documentation only. */
type ListRowProps = Omit<React.ComponentProps<'div'>, 'title'> & {
  /** An avatar, an `IconTile`, a logo. */
  lead?: React.ReactNode
  /** A small state mark beside the text column. Pass false to reserve an empty slot. */
  mark?: React.ReactNode
  title: React.ReactNode
  /** A record title may wrap; its lead remains centred on the row. */
  wrapTitle?: boolean
  subtitle?: React.ReactNode
  /** An earned sentence wraps whole; names, paths and compact facts truncate. */
  wrapSubtitle?: boolean
  /** Below the heading and controls, using the row's whole reading width.
   * In below layout the trail precedes the description and metadata in DOM,
   * reading and keyboard order. Use a div row for focusable slot controls;
   * a button row must not contain another interactive control.
   *
   * `inline` puts a short detail on the title's own line. The name keeps its
   * width and the detail gives way first, so it suits a fact that may be cut;
   * a sentence that has to arrive whole stays in the column.
   */
  subtitleLayout?: 'column' | 'below' | 'inline'
  /** The reading: a figure, a chip, a `Delta`, a menu. */
  trail?: React.ReactNode
  /** With subtitleLayout="below", facts share the heading when they fit, otherwise use a full row. */
  headingFacts?: React.ReactNode
  /** Below the title, full width — a `Progress`, a set of chips. */
  meta?: React.ReactNode
  interactive?: boolean
  /**
   * `sm` is the navigation density: a roster down the side of a screen, where
   * the list is furniture and the content beside it is the subject. It is a
   * different job from the default, which is the list a reader came to read.
   */
  size?: 'sm' | 'default'
  /** Record density; compact keeps the same name, facts and trailing reading. */
  density?: 'comfortable' | 'compact'
  /** Let an enclosing reading column supply the trailing inset. */
  endInset?: 'none'
  /**
   * One of a set, and the one being shown. Only meaningful in a list that
   * drives something else on screen; a list of readings has no selection, and
   * giving it one invents a state nobody can leave.
   */
  selected?: boolean
  /**
   * This list is a set of destinations, not a set of readings.
   *
   * The distinction is not decoration. A selected row in a *roster* is one
   * record highlighted among records, and a quiet ground is right for it. A
   * selected row in a **navigation column** is the page you are on, and the
   * app marks that one way everywhere — the sidebar, the settings window and
   * the room's rail all read `--hd-sidebar-selected`, so the Interface
   * setting moves the three together.
   *
   * Without this flag the room's rail kept a grey wash while the sidebar
   * beside it filled with the brand, which read as two apps in one window.
   */
  nav?: boolean
  /*
   * What the row *is*, which `interactive` deliberately does not say.
   *
   * `interactive` is the promise that pressing does something; it is not the
   * claim that the row is a control in the tab order, and the two come apart.
   * The room's rail needs the first without the second: its rows sit inside a
   * hover-card trigger with `openOnFocus={false}`, so a focusable row would be
   * a stop whose card never opens — `TeamRoomPane.test.tsx` fails the day that
   * changes, and it is right to.
   *
   * A destination list wants both. Saying so is the caller's job, because only
   * the caller knows whether the keyboard reaches this row here or through
   * something inside it.
   */
  as?: 'div' | 'button' | 'label'
}

const ListRow = ({
  className,
  lead,
  mark,
  title,
  wrapTitle,
  subtitle,
  wrapSubtitle,
  subtitleLayout,
  trail,
  meta,
  interactive,
  size = 'default',
  density,
  endInset,
  selected,
  nav,
  headingFacts,
  as = 'div',
  ...props
}: ListRowProps) => {
  const below = subtitleLayout === 'below'
  const inline = subtitleLayout === 'inline'
  const adaptive = below && headingFacts != null
  const headingRef = useRef<HTMLDivElement>(null)
  const [factsBelow, setFactsBelow] = useState(false)
  useLayoutEffect(() => {
    if (!adaptive) return
    const heading = headingRef.current
    if (!heading) return
    let stopped = false
    let frame = 0
    const number = (value: string) => Number.parseFloat(value) || 0
    const schedule = () => { if (!stopped && !frame) frame = requestAnimationFrame(measure) }
    const measure = () => {
      frame = 0
      const root = heading.parentElement
      const title = heading.querySelector<HTMLElement>('[data-slot="list-row-title"]')
      const facts = root?.querySelector<HTMLElement>('[data-slot="list-row-heading-facts"]')
      if (!root || !title || !facts) return
      const style = getComputedStyle(heading)
      const gap = number(style.columnGap)
      const width = heading.clientWidth - number(style.paddingLeft) - number(style.paddingRight)
      const fixed = Array.from(heading.querySelectorAll<HTMLElement>(':scope > [data-slot="list-row-lead"], :scope > [data-slot="list-row-mark"], :scope > [data-slot="list-row-trail"]'))
      const children = Array.from(facts.children) as HTMLElement[]
      const factWidth = children.reduce((total, child) => total + Math.max(child.scrollWidth, child.getBoundingClientRect().width), 0)
        + Math.max(0, children.length - 1) * number(getComputedStyle(facts).columnGap)
      const nameElement = title.querySelector<HTMLElement>('[data-role="subject"]') ?? title
      const font = getComputedStyle(nameElement)
      const context = document.createElement('canvas').getContext('2d')
      if (!context || width <= 0) return
      context.font = `${font.fontStyle} ${font.fontVariant} ${font.fontWeight} ${font.fontSize} ${font.fontFamily}`
      const text = nameElement.textContent ?? ''
      const letterSpacing = number(font.letterSpacing)
      const textWidth = (value: string) => context.measureText(value).width + Math.max(0, value.length - 1) * letterSpacing
      const readable = Math.min(textWidth(text), textWidth('MMMM'))
      const button = title.querySelector('button')
      const nameMinimum = Math.max(readable, button ? number(getComputedStyle(button).minWidth) : 0)
      const fixedWidth = fixed.reduce((total, element) => total + element.getBoundingClientRect().width, 0)
      const next = fixedWidth + gap * (fixed.length + 1) + nameMinimum + factWidth > width + 0.5
      setFactsBelow(previous => previous === next ? previous : next)
    }
    const facts = heading.parentElement?.querySelector<HTMLElement>('[data-slot="list-row-heading-facts"]')
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : undefined
    observer?.observe(heading)
    const title = heading.querySelector<HTMLElement>('[data-slot="list-row-title"]')
    if (title) observer?.observe(title)
    for (const element of [...heading.querySelectorAll<HTMLElement>(':scope > [data-slot="list-row-lead"], :scope > [data-slot="list-row-mark"], :scope > [data-slot="list-row-trail"]'), ...Array.from(facts?.children ?? [])]) observer?.observe(element)
    if (!observer) window.addEventListener('resize', schedule)
    const mutations = new MutationObserver(() => {
      for (const child of Array.from(facts?.children ?? [])) observer?.observe(child)
      schedule()
    })
    mutations.observe(heading, { subtree: true, childList: true, characterData: true, attributes: true })
    mutations.observe(document.body, { attributes: true })
    if (facts && !heading.contains(facts)) mutations.observe(facts, { subtree: true, childList: true, characterData: true })
    document.fonts?.addEventListener('loadingdone', schedule)
    void document.fonts?.ready.then(schedule)
    schedule()
    return () => {
      stopped = true
      if (frame) cancelAnimationFrame(frame)
      observer?.disconnect()
      mutations.disconnect()
      window.removeEventListener('resize', schedule)
      document.fonts?.removeEventListener('loadingdone', schedule)
    }
  // The DOM observers track fact changes; JSX identity changes on every parent render.
  }, [adaptive, factsBelow])
  const facts = adaptive ? <div data-slot="list-row-heading-facts" data-placement={factsBelow ? 'below' : 'inline'}
    className={cn('flex min-w-0 flex-wrap items-center gap-2 [&>*]:shrink-0', factsBelow ? 'mt-(--hd-table-line-gap) w-full' : 'shrink-0')}>{headingFacts}</div> : null
  const Heading: React.ElementType = below ? 'div' : Fragment
  const metadata = meta != null ? <div className="mt-1.5">{meta}</div> : null
  const description = subtitle != null ? (
    <div
      data-slot="list-row-subtitle"
      {...(wrapSubtitle ? { 'data-wrap-subtitle': '' } : {})}
      className={cn(
        'min-w-0 text-(--hd-muted-foreground)',
        size === 'sm' ? 'text-xs' : !inline && 'mt-(--hd-table-line-gap)',
        inline && 'flex-[1_999_auto]',
        below && size === 'sm' && 'mt-(--hd-table-line-gap)',
        below && size === 'sm' && lead != null && 'ps-(--hd-space-6)',
        size === 'default' && (wrapSubtitle ? 'text-(length:--hd-table-sentence-size)' : 'text-(length:--hd-table-fact-size)'),
        wrapSubtitle ? 'whitespace-normal [overflow-wrap:normal]' : 'truncate',
        density === 'compact' && 'leading-(--hd-line-xs)',
      )}
    >
      {subtitle}
    </div>
  ) : null
  /* The props are the div's; `button` is the narrower element and JSX
     cannot resolve the union on its own. */
  const Element = as as 'div'
  return (
  <Element
    data-slot="list-row"
    data-hd-table={density}
    data-size={size}
    {...(endInset === 'none' ? { 'data-end-inset': 'none' } : {})}
    {...(below || inline ? { 'data-subtitle-layout': subtitleLayout } : {})}
    {...(as === 'button' ? { type: 'button' as const } : {})}
    /* `aria-current` rather than a class alone: a screen reader moving down a
       roster is told which conversation is open, which is the whole reason the
       row looks different. */
    {...(selected ? { 'aria-current': 'true' as const } : {})}
    className={cn(
      'flex items-center text-left',
      as === 'button' && 'w-full text-left',
      size === 'sm' ? 'gap-2 rounded-(--hd-radius-sm) px-2 py-1.5' : cn('gap-(--hd-table-lead-gap) px-(--hd-table-edge)', density === 'compact' ? (wrapTitle || wrapSubtitle ? 'py-(--hd-inset-dense)' : 'py-px') : 'py-(--hd-inset-row)'), /* desk: compact wrapping inset 1px → dense (8px), so full sentences keep air above and below. */
      size === 'default' && (lead != null || subtitle != null || meta != null ? 'min-h-(--hd-table-row-min)' : 'min-h-(--hd-table-row-min-bare)'),
      interactive && 'cursor-pointer hover:bg-(--hd-hover)',
      interactive && nav && 'hover:bg-(--hd-sidebar-hover)',
      selected && 'bg-(--hd-selected) hover:bg-(--hd-selected)',
      /* The same fade a refused control wears everywhere else in the app —
         `buttonVariants`'s `ghost`/`floating`/`choice` — so a row a caller
         marks `data-refused` reads as refused at a glance instead of only
         differing by the reason printed under it. Scoped to the lead and
         the title only, never the row as a whole: the subtitle is where a
         refused row's reason lives, and fading it along with everything
         else measured at roughly 1.9:1 in light mode — under body-text
         contrast for the one line a person is shown this row to read. */
      'data-[refused]:[&_[data-slot=list-row-lead]]:opacity-45 data-[refused]:[&_[data-slot=list-row-title]]:opacity-45',
      /*
       * A selected destination takes the app's one navigation mark, and
       * everything inside it comes off the row's own ink — a subtitle or a
       * count left on `--hd-muted-foreground` is unreadable on a saturated
       * fill.
       *
       * Two things here are not decoration:
       *
       *   The hover is restated. `hover:bg-…` compiles to a `:hover` class,
       *   which outranks a plain `bg-…` by a pseudo-class — so the hover wash
       *   won over the selection and left white text on light grey at 1.1:1
       *   the moment a pointer crossed the row you were on.
       *
       *   Every token carries its Desk value as a `var()` fallback. These four
       *   are defined only in the Studio block, and Tailwind's `bg-(--x)`
       *   shorthand has nowhere to put one — written that way the selected row
       *   had no background at all under Desk, because tailwind-merge had
       *   already dropped the `bg-(--hd-selected)` above as the same utility.
       */
      selected &&
        nav &&
        'bg-[var(--hd-sidebar-selected,var(--hd-selected))] hover:bg-[var(--hd-sidebar-selected,var(--hd-selected))] text-[var(--hd-sidebar-selected-foreground,inherit)] [&_[data-slot=list-row-subtitle]]:text-[var(--hd-sidebar-selected-muted-foreground,var(--hd-muted-foreground))] [&_[data-slot=list-row-trail]]:text-[var(--hd-sidebar-selected-muted-foreground,var(--hd-muted-foreground))]',
      below && 'flex-col items-stretch justify-center gap-0',
      endInset === 'none' && 'pe-0',
      className,
    )}
    {...props}
  >
    <Heading {...(below ? { 'data-slot': 'list-row-heading', ref: headingRef, className: cn('flex min-w-0 items-center', size === 'sm' ? 'gap-2' : 'gap-(--hd-table-lead-gap)') } : {})}>
    {lead != null && (
      <span
        data-slot="list-row-lead"
        className={cn(
          'inline-flex shrink-0 items-center gap-2 [&>[data-slot=hover-card-trigger]]:inline-flex [&>[data-slot=hover-card-trigger]]:items-center',
          size === 'default' && 'has-[>[data-shape=face]:only-child]:size-(--hd-table-face) has-[>[data-shape=face]:only-child]:rounded-(--hd-table-face-radius) [&>[data-shape=face]]:size-(--hd-table-face) [&>[data-slot=icon-tile]]:size-(--hd-table-face) [&>[data-shape=face]]:rounded-(--hd-table-face-radius)',
        )}
      >
        {lead}
      </span>
    )}
    {mark != null && <span data-slot="list-row-mark" className={cn('inline-flex w-2 shrink-0 items-center justify-center', size === 'sm' ? 'h-(--hd-line-sm)' : 'h-(--hd-line)')}>{mark}</span>}
    <div data-slot="list-row-content" className={cn('min-w-0 flex-1', inline && 'flex items-baseline gap-(--hd-space-2)')}>
      <div
        data-slot="list-row-title"
        {...(wrapTitle ? { 'data-wrap-title': '' } : {})}
        /* The title names the text role it is drawn in, so the names rule
           (`e2e/ui-system/rules.spec.ts`) measures it against that role's pair
           rather than against "any name pair". A small row is a roster down the
           side of a screen and draws the navigation pair, a default row the
           subject pair. Selection is shown by the row's fill, never by weight. */
        data-role={size === 'sm' ? 'navigation' : density === 'compact' ? 'row' : 'subject'}
        className={cn(
          wrapTitle ? 'whitespace-normal [overflow-wrap:anywhere]' : 'truncate',
          inline && 'min-w-0',
          size === 'sm'
            ? 'text-sm leading-(--hd-line-sm) font-normal'
            : 'text-(length:--hd-table-name-size) leading-(--hd-line) font-medium',
        )}
      >
        {title}
      </div>
      {!below && description}
      {!below && metadata}
    </div>
    {adaptive && !factsBelow && facts}
    {trail != null && (
      <div
        data-slot="list-row-trail"
        /* Unpainted: a trailing icon button may pull its glyph onto the row's content edge. */
        data-edge-pull-slot=""
        className={cn(
          'flex shrink-0 items-center tabular-nums',
          size === 'sm' ? 'gap-2' : 'gap-(--hd-table-end-gap)',
          size === 'sm' ? 'text-xs text-(--hd-muted-foreground)' : 'text-xs',
        )}
      >
        <ChipLook.Provider value="quiet">{trail}</ChipLook.Provider>
      </div>
    )}
    </Heading>
    {adaptive && factsBelow && facts}
    {below && description}
    {below && metadata}
  </Element>
  )
}

/**
 * The rows together.
 *
 * Divided by hairlines rather than gaps: a list separated by whitespace is a
 * stack of cards, which is a different claim — that each entry is its own
 * object rather than one of a set. `divide-y` on the container also means the
 * last row has no trailing rule, which a per-row border cannot manage without
 * a `:last-child` exception someone has to remember.
 *
 * `size="sm"` drops the rules and takes a small gap instead. A roster of
 * rounded, selectable rows is the one list where dividers are wrong: the
 * selected row is a filled shape, and a rule cutting across the shape above
 * and below it makes the selection look like a rendering error.
 *
 * `surface="panel"` is a list inside a right-panel card (`ToolSection`): its
 * rows stand on the card's row edge, the 12px its label, its facts and its
 * prose keep. A default row already does; a `sm` row keeps the navigation
 * column's 8px everywhere else, and in a card that left its words 4px short
 * of the label above them. A panel list draws no hairline between its rows:
 * a card's groups are told apart by their labels and the air above them, and
 * a rule only between rows of a two-row group, from border to border, read as
 * the card's edge reaching in. Every one-line row is `--hd-panel-row-h` tall,
 * the height of every other row in a card (`DockPanel`), and they stand on
 * that pitch with no gap, as the facts above them do: the trail's 28px
 * control sits inside the row's padding instead of setting its height.
 *
 * `surface="decision"` is a list inside a `DecisionCard`: what the decision is about, a row for each part of it. The
 * card already insets its content, so a row adds none and starts under the card's heading; and since a row may carry
 * its own actions below its title, its mark and its reading stand on the title's line, not halfway down the row.
 */
const ListRows = ({
  className,
  size = 'default',
  surface = 'default',
  ...props
}: React.ComponentProps<'div'> & { size?: 'sm' | 'default'; surface?: 'default' | 'panel' | 'decision' }) => (
  <div
    data-slot="list-rows"
    {...(surface === 'default' ? {} : { 'data-surface': surface })}
    className={cn(
      'flex flex-col',
      surface === 'panel' ? undefined : size === 'sm' ? 'gap-0.5' : 'divide-y divide-(--hd-card-divider,var(--hd-border))',
      surface === 'decision' && '[&>[data-slot=list-row]]:items-start [&>[data-slot=list-row]]:px-0 [&>[data-slot=list-row]]:py-(--hd-space-2) [&>[data-slot=list-row]>[data-slot=list-row-lead]]:h-(--hd-space-5) [&>[data-slot=list-row]>[data-slot=list-row-trail]]:h-(--hd-space-5)',
      surface === 'panel' && '[&>[data-slot=list-row][data-size=sm]]:mx-(--hd-space-1) [&>[data-slot=list-row][data-size=sm]]:px-(--hd-space-2) [&>[data-slot=list-row][data-size=sm]]:py-(--hd-space-1) [&>[data-slot=list-row][data-size=sm]_[data-slot=list-row-trail]]:-my-1',
      className,
    )}
    {...props}
  />
)

/**
 * What a row opens under itself — a file's patch, and what to do with it.
 *
 * One drawing for every list that unfolds a row in place: the inspector's
 * Changes list and a commit's file list in the history pane. It starts a
 * short step under the row and leaves a longer one before the next, so it
 * reads as the row's and not as the start of the next.
 *
 * `inset` is where the list's rows keep their words. A list whose rows reach
 * its edges (the inspector's) lets the detail reach them too, so a patch's
 * edges carry on the row's; a list whose rows stand on an inner line (a
 * commit's files) sets the detail on that line, and gives it the longer
 * closing step its rows, which have no gap between them, do not.
 *
 * A third row has no list at all: a transcript step whose one opened body —
 * reasoning, an argument list, a diff — hangs under the row's own *title*
 * rather than its edge. `inset="step-title"` follows the step header's
 * border, register-specific padding, 14px icon and 8px gap so the body's
 * first word lands under the title. The ordinary `inset="title"` uses the
 * list's standard title inset. A title inset carries no end padding on
 * purpose — a plate, an argument panel, a result block and reasoning text all
 * end at the row's own right edge alike, whatever they hold, rather than each
 * caller having to remember to cancel one. Padding on the start, not margin,
 * even for a child that draws its own plate — a full-width block is indented
 * the same either way.
 */
const ListRowDetail = ({
  className,
  inset = false,
  within = 'row',
  holds = 'plate',
  ...props
}: React.ComponentProps<'div'> & {
  inset?: boolean | 'title' | 'step-title'
  /**
   * What the row sits in, for a title-hung body's end edge: a plain row lets
   * everything it holds reach the row's own edge; a bordered card keeps its
   * inner edge for every body alike, plate or prose.
   */
  within?: 'row' | 'card'
  /**
   * What a title-hung body holds. A plate (a code block, a diff) carries its
   * own visible edge right under the header, so the body keeps a tight step;
   * text has no edge of its own, so it takes a wider one and a gap between
   * the parts it stacks.
   */
  holds?: 'plate' | 'text'
}) => {
  const underTitle = inset === 'title' || inset === 'step-title'
  return (
    <div
      data-slot="list-row-detail"
      {...(inset === true ? { 'data-inset': '' } : {})}
      {...(underTitle ? { 'data-inset': 'title' } : {})}
      {...(underTitle && within === 'card' ? { 'data-within': 'card' } : {})}
      className={cn(
        underTitle
          ? cn(
              holds === 'text'
                ? 'grid gap-(--hd-space-2) pt-(--hd-space-2) pb-(--hd-space-3)'
                : 'pt-(--hd-space-0-5) pb-(--hd-space-1-5)',
              inset === 'step-title'
                ? 'ps-[calc(var(--hd-border-width)+var(--hd-nav-inset)+2*var(--hd-space-2)+var(--hd-space-1-5))] in-data-[register=light]:ps-[calc(var(--hd-border-width)+var(--hd-space-1)+2*var(--hd-space-2)+var(--hd-space-1-5))]'
                : 'ps-(--hd-space-6)',
              within === 'card' && 'pe-(--hd-space-3)',
            )
          : cn('pt-1', inset ? 'px-3 pb-3' : 'pb-2'),
        className,
      )}
      {...props}
    />
  )
}

export { ListRow, ListRowDetail, ListRows }
