import { Button as ButtonPrimitive } from '@base-ui/react/button'
import { cva, type VariantProps } from 'class-variance-authority'
import type { CSSProperties } from 'react'

import { cn } from '@/lib/utils'

/*
 * Vendored from shadcn/ui — the **Base UI** button, not the Radix one.
 *
 * The API difference is the one to know: composition is `render`, not
 * `asChild`. `<Button render={<a href="…" />}>Open</Button>` gives an anchor
 * wearing the button, where the Radix build wanted a `<Slot>` and a child.
 * Nothing outside this folder was using `asChild`, so the change costs the app
 * nothing and buys it the primitive's own behaviour.
 *
 * What is taken from the registry, because each earns its place:
 *
 *   Icon-slot padding.   `has-data-[icon=inline-start]:pl-2` — a button with a
 *                        leading glyph tightens its own padding on that side.
 *                        Optical, and previously a thing every call site got
 *                        slightly differently or not at all.
 *   An open trigger      `aria-expanded:` keeps a menu button lit while its
 *   stays lit.           menu is open. It reads from ARIA the app already sets,
 *                        so no call site has to remember a second flag. A
 *                        ghost disclosure (`data-disclosure`) is the
 *                        exception: open is its resting state, so it lights
 *                        only on hover.
 *   The press nudge.     `active:translate-y-px`, skipped on anything with a
 *                        popup or a positioned row focus mark — moving the
 *                        trigger or its row mark looks like a glitch.
 *
 * What is NOT taken: the numbers. Every height, padding, radius, weight, label
 * size and fill still comes from the `--hd-btn-*` component tokens, which is
 * the whole mechanism behind the explorer's foundations and the contract
 * `button.test.tsx` pins from both sides. The registry's stock
 * `h-8`/`rounded-lg` would restyle the app and silently unhook it from Kit's
 * `Btn`. The label size is the newest of those and the one that had already
 * drifted: this carried Tailwind's `text-sm` while Kit's `.btn` set
 * `--hd-text`, so the app shipped 13px and 14px buttons side by side
 * depending on which file drew them. Both now read `--hd-btn-text`.
 *
 * The one variant that moved: `destructive` is now soft — danger-coloured ink
 * on a transparent ground that fills on hover — because that is what Kit's
 * `Btn variant="danger"` has always drawn, and having the two spellings
 * disagree about the loudest button in the app was the exact failure the test
 * exists to prevent. Both now read `--hd-btn-danger-*`.
 */

/* What every button does, whoever draws its box: the pointer, the press, the
   disabled and dragging states, and the icon slots. */
const BEHAVIOUR = [
  'group/button min-w-0 shrink-0',
  'cursor-pointer transition-colors select-none data-[draggable]:cursor-grab',
  /* The document-level focus rule owns the one ring. A component shadow
     here would draw a second mark around the same button under Desk. */
  'active:not-data-[stretched]:not-aria-[haspopup]:translate-y-px',
  'disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 data-[dragging]:opacity-40',
  // Icons carry their own dimensions through the app's icon facade. A
  // descendant-wide size override also shrank avatar marks and nested art.
  '[&_svg]:pointer-events-none [&_svg]:shrink-0',
  '[&_[data-chevron]]:transition-transform [&_[data-chevron][data-open]]:rotate-90',
]

/* The button's own box: its layout, gap, corner, hairline and type. Every size
   but `pattern` wears it. */
const BOX = [
  'inline-flex items-center justify-center gap-1.5 whitespace-nowrap',
  'rounded-(--hd-btn-radius) border border-transparent bg-clip-padding aria-invalid:border-(--hd-destructive)',
  /* `leading-none` because the height token owns the box: Tailwind's
     `text-sm` used to bring a line-height with it, and swapping in the
     token spelling silently left the body's 21px line box inside a 26px
     button. It centred anyway — but a line box taller than its control is
     the thing that makes a two-line label overflow instead of wrap, and
     Kit's `.btn` has always said `line-height: 1`. */
  'text-(length:--hd-btn-text) leading-none font-(--hd-btn-weight)',
]

/* What a small button wears apart from its height: the gap, padding, label
   size and icon insets. `sm` and `fold` are built from this one string. */
const SMALL_BOX =
  'gap-1 p-(--hd-btn-padding-sm) text-(length:--hd-btn-text-sm) has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5'

/* An icon button's box says how big its glyph is: 16px in a bar's 28px and a
   page's 32px, 14px in a row's 24px. The size a caller gave the icon does not
   count, because fifty callers had each picked one and the same × came in at
   11, 12, 13, 14 and 16. Art that has to keep its own size says so with a
   `size-*` class of its own, and a disclosure's chevron is a mark on a label,
   not the button's glyph. */
const GLYPH = "[&_svg:not([class*='size-']):not([data-chevron])]:size-4"
const SMALL_GLYPH = "[&_svg:not([class*='size-']):not([data-chevron])]:size-3.5"

const VARIANTS = {
  /* Disabled, a filled act (this and `danger`) keeps its own hue, dimmed
     toward the sheet it stands on — `--hd-btn-*-disabled-*` — instead of the
     shared half opacity, which mixed the ink into whatever was under it and
     drew a mid-grey slab. One treatment for both, so a disabled Delete and a
     disabled Save read as the same state. */
  /* A fill at rest reaches the edge of its box (`bg-clip-border`). The base
     keeps a fill inside the hairline, which is right under a border that is
     drawn; under a clear one it left a filled button 2px shorter than the
     bordered one beside it. */
  default:
    'bg-clip-border bg-(--hd-btn-primary-fill) text-(--hd-btn-primary-foreground) hover:bg-(--hd-btn-primary-hover) disabled:opacity-100 aria-disabled:opacity-100 disabled:bg-(--hd-btn-primary-disabled-fill) aria-disabled:bg-(--hd-btn-primary-disabled-fill) disabled:text-(--hd-btn-primary-disabled-foreground) aria-disabled:text-(--hd-btn-primary-disabled-foreground)',
  outline:
    'border-(--hd-btn-border) bg-(--hd-background) text-(--hd-foreground) hover:bg-(--hd-hover) hover:text-(--hd-foreground) aria-expanded:bg-(--hd-hover) aria-expanded:text-(--hd-foreground)',
  /* One look wherever it stands, a dialog's footer included: Cancel, Close and
     Keep wear the same grey plate beside the ink or red act, so each reads as
     a button and the act is still the loudest. A footer is never a lone
     `secondary` — its one button is the act, filled, which the design audit
     holds. */
  secondary:
    'bg-clip-border bg-(--hd-btn-fill) text-(--hd-foreground) hover:bg-(--hd-hover) aria-expanded:bg-(--hd-hover)',
  ghost:
    'hover:bg-(--hd-hover) hover:text-(--hd-foreground) aria-pressed:bg-(--hd-active) aria-pressed:text-(--hd-foreground) data-[refused]:opacity-45 aria-expanded:bg-(--hd-hover) aria-expanded:text-(--hd-foreground) data-[disclosure]:aria-expanded:not-hover:bg-transparent',
  /* A control that floats over content needs its own ground so its edge
     does not disappear into whatever happens to scroll beneath it. */
  floating:
    'rounded-full bg-(--hd-card) shadow-[var(--hd-shadow-raised),inset_0_0_0_1px_var(--hd-border-strong)] hover:bg-(--hd-hover) hover:text-(--hd-foreground) data-[refused]:opacity-45 aria-expanded:bg-(--hd-hover) aria-expanded:text-(--hd-foreground)',
  /* The act of a destructive confirm: a filled red button, the footer's one
     act. `destructive` stays the soft, ink-only spelling for a
     remove action set among others on a page or in a row. */
  danger:
    'bg-clip-border bg-(--hd-btn-danger-fill) text-(--hd-btn-danger-foreground) hover:bg-(--hd-btn-danger-fill-hover) disabled:opacity-100 aria-disabled:opacity-100 disabled:bg-(--hd-btn-danger-disabled-fill) aria-disabled:bg-(--hd-btn-danger-disabled-fill) disabled:text-(--hd-btn-danger-disabled-foreground) aria-disabled:text-(--hd-btn-danger-disabled-foreground)',
  destructive:
    'text-(--hd-btn-danger-ink) hover:bg-(--hd-btn-danger-hover) aria-expanded:bg-(--hd-btn-danger-hover) data-[overlay]:border-2 data-[overlay]:border-(--hd-card) data-[overlay]:bg-(--hd-solid) data-[overlay]:text-(--hd-solid-foreground) data-[overlay]:hover:bg-(--hd-danger) data-[overlay]:hover:text-(--hd-destructive-foreground)',
  link: 'text-(--hd-primary-ink) underline-offset-4 hover:underline',
  /* Product surfaces select a semantic role; they never redraw the
     control from a screen stylesheet. These roles are deliberately
     opinionated rather than an `unstyled` escape hatch. */
  /* A row reached by the keyboard takes its hover fill, as a menu row and
     a sidebar row do; the page's focus ring is drawn on top of it. */
  /* Every state that marks one row among its neighbours — picked,
     open, on, the current branch in a list of branches, or the checked
     answer in a list of answers — is the same fill; none of them
     changes the weight. */
  /* A row in a list that moves its own highlight with the pointer (the
     command palette) says `data-follows-highlight`, and has no hover fill:
     the highlight is already under a moving pointer, so a hover fill only
     ever lit the row a parked pointer rested on, a second row beside the
     keyboard's (blind test, 2026-12-15). */
  row:
    'justify-start text-left bg-transparent hover:bg-(--hd-hover) data-[follows-highlight]:not-data-[active]:hover:bg-transparent focus-visible:bg-(--hd-hover) data-[selected]:bg-(--hd-active) data-[active]:bg-(--hd-active) data-[open]:bg-(--hd-active) data-[on]:bg-(--hd-active) data-[current]:bg-(--hd-active) aria-checked:bg-(--hd-active) data-[insert=into]:bg-(--hd-accent-dim) data-[insert=into]:shadow-[inset_0_0_0_1px_var(--hd-accent)]',
  navigation:
    'justify-start text-left bg-transparent text-(--hd-sidebar-foreground) hover:bg-(--hd-sidebar-hover) focus-visible:bg-(--hd-sidebar-hover) data-[active]:bg-(--hd-sidebar-selected) data-[current]:bg-(--hd-sidebar-selected) data-[open]:bg-(--hd-sidebar-selected) data-[selected]:bg-(--hd-sidebar-selected) data-[active]:text-[var(--hd-sidebar-selected-foreground,var(--hd-foreground))] data-[current]:text-[var(--hd-sidebar-selected-foreground,var(--hd-foreground))] data-[open]:text-[var(--hd-sidebar-selected-foreground,var(--hd-foreground))] data-[selected]:text-[var(--hd-sidebar-selected-foreground,var(--hd-foreground))] data-[active]:[&_[data-slot=text]]:text-[var(--hd-sidebar-selected-foreground,var(--hd-foreground))] data-[current]:[&_[data-slot=text]]:text-[var(--hd-sidebar-selected-foreground,var(--hd-foreground))] data-[open]:[&_[data-slot=text]]:text-[var(--hd-sidebar-selected-foreground,var(--hd-foreground))] data-[selected]:[&_[data-slot=text]]:text-[var(--hd-sidebar-selected-foreground,var(--hd-foreground))] data-[active]:[&_[data-role=meta]]:text-[var(--hd-sidebar-selected-muted-foreground,var(--hd-muted-foreground))] data-[current]:[&_[data-role=meta]]:text-[var(--hd-sidebar-selected-muted-foreground,var(--hd-muted-foreground))] data-[open]:[&_[data-role=meta]]:text-[var(--hd-sidebar-selected-muted-foreground,var(--hd-muted-foreground))] data-[selected]:[&_[data-role=meta]]:text-[var(--hd-sidebar-selected-muted-foreground,var(--hd-muted-foreground))] data-[insert=before]:shadow-[inset_0_2px_0_0_var(--hd-primary)] data-[insert=after]:shadow-[inset_0_-2px_0_0_var(--hd-primary)]',
  /* Choice cards use the same quiet plates as rows and menus. Selection
     keeps the neutral active ground; hover uses the neutral hover ground.
     Neither state changes the border to an accent. */
  /* Unlike `ghost`/`floating`'s whole-control `data-[refused]:opacity-45`,
     a refused choice keeps its reason in the same control — measured
     at ~1.9:1 in light mode when the whole row faded with it, well
     under body-text contrast for the one sentence a refused row exists
     to let a person read. Only the lead glyph and the name (the row's
     own `data-role`) fade; nothing marked `data-role=muted` — the
     reason — is touched, so it keeps its ink. */
  /* A choice that holds a picture on a card is a card itself, so it takes the
     card's corner rather than a row's. */
  choice:
    'justify-start text-left has-[>[data-slot=card]]:rounded-(--hd-card-radius) border-(--hd-btn-border) bg-(--hd-card) text-(--hd-foreground) hover:bg-(--hd-hover) data-[selected]:bg-(--hd-active) data-[on]:bg-(--hd-active) aria-checked:bg-(--hd-active) data-[hard]:data-[on]:border-(--hd-danger) data-[hard]:data-[on]:bg-(--hd-danger-dim) data-[refused]:[&_[data-slot=icon-tile]]:opacity-45 data-[refused]:[&_[data-role=row]]:opacity-45',
  quiet:
    'bg-transparent text-(--hd-secondary-foreground) hover:bg-(--hd-hover) hover:text-(--hd-foreground) aria-expanded:bg-(--hd-hover) aria-pressed:bg-(--hd-active) aria-pressed:text-(--hd-foreground) data-[on]:bg-(--hd-active) data-[on]:text-(--hd-foreground) data-[active]:bg-(--hd-accent-dim) data-[active]:text-(--hd-accent) data-[live]:bg-(--hd-success-dim) data-[live]:text-(--hd-success-ink)',
  muted:
    'bg-transparent text-(--hd-muted-foreground) hover:bg-(--hd-hover) hover:text-(--hd-foreground) aria-expanded:bg-(--hd-hover)',
  warning:
    'bg-transparent text-(--hd-warning-ink) hover:bg-(--hd-hover) hover:text-(--hd-foreground)',
  reveal:
    'rounded-(--hd-radius-sm) bg-transparent p-1 text-(--hd-muted-foreground) opacity-0 group-hover/member:opacity-100 group-hover/tab:opacity-70 group-data-[active]/tab:opacity-70 group-hover/copy:opacity-100 hover:bg-(--hd-active) hover:text-(--hd-foreground) hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100',
  subtle:
    'bg-(--hd-muted) text-(--hd-foreground) hover:bg-(--hd-hover)',
  /* `subtle` in the accent tone: a chip that is tinted because pressing
     it is the next thing to do. The plan strip's sign-in chip was drawn
     this way in a screen stylesheet, and when its box moved onto the
     canonical control there was no role here carrying the tint, so it
     came out looking like the ambient strip around it. The ink is the
     step solved for AA on a dim ground, not the accent itself. */
  primary:
    'bg-(--hd-accent-dim) text-(--hd-primary-ink) hover:bg-(--hd-btn-primary-fill) hover:text-(--hd-btn-primary-foreground)',
  action:
    'bg-(--hd-solid) text-(--hd-solid-foreground) transition-[background,box-shadow,transform] hover:bg-(--hd-solid-hover) active:scale-90 motion-reduce:transition-none motion-reduce:active:scale-100 data-[when=later]:bg-[color-mix(in_srgb,var(--hd-accent)_22%,transparent)] data-[when=later]:hover:bg-[color-mix(in_srgb,var(--hd-accent)_32%,transparent)] data-[when=later]:text-[color-mix(in_srgb,var(--hd-accent)_74%,var(--hd-foreground))] data-[when=later]:shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--hd-accent)_78%,transparent)] data-[when=nothing]:bg-(--hd-muted) data-[when=nothing]:text-(--hd-muted-foreground) data-[when=nothing]:active:scale-100',
} as const

const boxedVariants = cva(
  [...BEHAVIOUR, ...BOX].join(' '),
  {
    variants: {
      variant: VARIANTS,
      size: {
      /* Type follows the kind, not the component: a row, a navigation item
         and an inline chip carry the interface's chrome step, while button
         sizes carry `--hd-btn-text`. Selection is the fill behind that type;
         its weight stays put so moving through a list does not reflow or
         restate the label. */
        default:
          'h-(--hd-btn-h) p-(--hd-btn-padding) has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2',
        /* `h-5` (20px) is the same four-under-the-floor story `icon-xs`
           carries in its own comment below — a text button this small (the
           panel-toolbar "Clear", a message's own "Envelope") reads as
           compact, but its actual box was a control a finger could miss.
           The floor, not the padding: `--hd-target-min` sets the height,
           the tight `px-1.5`/`text-xs` keep the compact look. */
        wrap: 'h-auto min-h-(--hd-btn-h) p-(--hd-btn-padding) whitespace-normal has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2',
        xs: "h-(--hd-target-min) gap-1 px-1.5 text-xs [&_svg:not([class*='size-'])]:size-3",
        sm: `h-(--hd-btn-h-sm) ${SMALL_BOX}`,
        /* A labelled destination in the sidebar's three-item rail. The row
           keeps the 13px navigation type and 24px hit target, with no outer
           inset so all three names fit together at the rail's narrow width. */
        'sidebar-nav': 'h-(--hd-btn-h-sm) gap-(--hd-space-0-5) p-0 text-(length:--hd-text-sm)',
        /* A small glyph with its own short label, for compact controls whose
           meaning should remain visible beside the mark. */
        'icon-label': 'h-(--hd-btn-h-sm) gap-(--hd-space-1-5) p-0 text-(length:--hd-text-xs)',
        icon: `size-(--hd-btn-h) p-0 ${GLYPH}`,
        /* The floor, not a literal. This was `size-5` — 20px, four under the
           target the system declares and names twice (`--hd-target-min`,
           `--hd-icon-target`), so the one icon size small enough to be used
           in a dense row was the one that could not be reliably hit. */
        'icon-xs': `size-(--hd-icon-target) p-0 ${SMALL_GLYPH}`,
        'icon-sm': `size-(--hd-btn-h-sm) p-0 ${GLYPH}`,
        content: 'h-auto p-0 whitespace-normal',
        /* `content`, with a floor under it: a button whose box otherwise
           follows its own words (`GitPane`'s folder-header rows, `.railFolder`)
           read as compact at 18px, but a folder header is not the row beside
           it (`row`, on `--hd-nav-h`) and had no floor of its own under it.
           `min-h`, not `h`: the row still grows for a folder name that wraps. */
        'content-min': 'h-auto min-h-(--hd-target-min) p-0 whitespace-normal',
        /* A link read mid-sentence, not a control of its own: `content`'s box
           sized to its own words, same as a real inline anchor's — but a
           `<button>` never gets WCAG 2.5.8's inline-text exemption an anchor
           does, so this pads its hit target to the floor and pulls the same
           amount back with a negative margin, the way any hit-slop trick
           does, so the sentence around it never reflows. No border either:
           the base's transparent one would set its words a pixel in from the
           text it sits beside. */
        'inline-link': 'h-auto whitespace-normal border-0 px-0 py-(--hd-space-2) -my-(--hd-space-2)',
        /* `inline-link` in a sentence set in the meta step (a chat event's line):
           the words take that step's size and line, so the link stands no taller
           than the sentence it is read in. Its words can be two characters (`#7`),
           so it pads and pulls back its sides too, for a target wide enough to hit.
           Above and below it takes the smallest target and no more: these lines stand
           close, and a taller one would lie over the link in the line above. */
        'inline-meta': 'h-auto whitespace-normal rounded-(--hd-radius-sm) border-0 px-(--hd-space-1-5) py-(--hd-space-1) -mx-(--hd-space-1-5) -my-(--hd-space-1) text-xs leading-(--hd-line-xs) font-normal',
        /* What opens the rest of a form in place: `sm`'s box, pulled back by
           the inset it adds, so its mark stays on the edge of the fields under
           it and the hover fill still has room around the words. */
        fold: `-ms-(--hd-btn-padding-inline-sm) h-(--hd-btn-h-sm) ${SMALL_BOX}`,
        /* A row of a hand-windowed table: fixed to the pitch the list's own
           arithmetic assumes (`--hd-table-row-h`), with only the right inset
           a table row keeps clear of its own scrollbar. Distinct from `row`
           earlier in this list, which is a navigation destination sized off `--hd-nav-h`. */
        'log-row': 'h-(--hd-table-row-h) px-(--hd-space-3) py-0 whitespace-normal',
        /* The box belongs to a design-system pattern's own stylesheet — a
           settings `RowButton`, `RowChoice` — and the button brings only its
           behaviour and its variant's states. Not a reset: `content`'s `p-0`
           was one, and in this app a utility wins every tie with a stylesheet
           class by order, so the reset beat the row's own padding in one build
           and lost to it in another, depending on which sheet loaded last. A
           size with nothing to say has nothing to tie with. */
        pattern: '',
        /* A chip: the pill a summary or status strip is made of. Sized
           from the touch target rather than the control height, so it
           sits inside running text without setting the line. */
        chip: 'h-auto min-h-(--hd-target-min) gap-(--hd-space-1) rounded-full px-(--hd-space-2) text-(length:--hd-text-xs)',
        inline: 'h-auto rounded-(--hd-radius-sm) p-1 text-(length:--hd-text) font-normal whitespace-normal',
        panel: 'h-auto w-full p-4 whitespace-normal',
        /* The same row as `navigation`, in a different palette — so the same
           floor, corner, gap and inset. It had four of its own: it stood on
           `--hd-btn-h`, which is a *control* height solved for box over cap
           and happens to be one pixel taller; it wore the button's 8px corner
           beside the rail's 10px one; it kept the base's 6px gap; and it said
           its inset as `px-2`. The vertical padding stays, because unlike a
           rail row this one regularly carries a name over a description and
           the floor alone would crowd it. */
        row: 'h-auto min-h-(--hd-nav-h) gap-(--hd-nav-gap) rounded-(--hd-nav-radius) px-(--hd-nav-inset) data-[indent]:ms-(--hd-space-4) data-[indent]:max-w-[calc(100%-var(--hd-space-4))] py-1 text-(length:--hd-text-sm) leading-(--hd-line-sm) font-normal whitespace-normal in-data-[register=light]:min-h-(--hd-control-h) in-data-[register=light]:py-0.5 in-data-[register=light]:px-(--hd-space-1) in-data-[register=light]:rounded-(--hd-radius-sm)',
        /* A destination row owns its height, so inherited window-rail density
           cannot make one destination taller than its neighbours. A list the
           person asked to be comfortable is the exception: its rows carry a
           second line and keep the air around it. */
        navigation: 'h-auto min-h-(--hd-nav-h) gap-(--hd-nav-gap) rounded-(--hd-nav-radius) p-(--hd-nav-padding) text-(length:--hd-text-sm) leading-(--hd-line-sm) font-normal data-[density=comfortable]:py-2 data-[density=compact]:py-1',
        /* A result plate pulls back in its list so the padded contents sit on
           the shared content edge without a transparent border shifting it. */
        'navigation-edge': 'h-auto min-h-(--hd-nav-h) gap-(--hd-nav-gap) rounded-(--hd-nav-radius) px-(--hd-space-2-5) border-0 text-(length:--hd-text-sm) leading-(--hd-line-sm) font-normal whitespace-normal',
        fill: 'h-full w-full p-0',
        'icon-circle': 'size-(--hd-btn-h) rounded-full p-0',
      },
    },
    /* The row's ink, said here rather than in the variant: a row that draws
       its own box sets foreground ink, and a `pattern` row takes the ink its
       pattern's sheet gives it. In the variant it tied with that sheet, and
       which one won depended on load order. The indent moved to the `row`
       size for the same reason — it is the box's inset, not a state. */
    compoundVariants: [
      // A standalone address can be wider than the panel that owns the link.
      { variant: 'link', size: 'content-min', class: 'max-w-full [overflow-wrap:anywhere]' },
      /* Inline actions keep `content`'s sentence layout, but their clickable
         box takes the same padding and pull-back as `inline-link`. The
         target floor belongs to the primitive, not each sentence's caller. */
      { variant: 'link', size: 'content', class: 'min-h-(--hd-target-min) py-(--hd-space-2) -my-(--hd-space-2)' },
      { variant: 'quiet', size: 'inline-link', class: 'px-(--hd-space-1) -mx-(--hd-space-1)' },
      { variant: 'quiet', size: 'content-min', class: 'px-(--hd-space-2)' },
      { variant: 'row', class: 'text-(--hd-foreground)' },
      { variant: 'row', size: 'log-row', class: 'rounded-none border-0 border-b border-b-(--hd-card-divider,var(--hd-border)) data-[selected]:bg-(--hd-selected) data-[selected]:hover:bg-(--hd-selected)' },
    ],
    defaultVariants: { variant: 'default', size: 'default' },
  },
)

type ButtonVariants = VariantProps<typeof boxedVariants>

/* The same variants over the behaviour alone, for `size="pattern"`. */
const unboxedVariants = cva(BEHAVIOUR.join(' '), {
  variants: { variant: VARIANTS },
  defaultVariants: { variant: 'default' },
})

const buttonVariants = (props: NonNullable<Parameters<typeof boxedVariants>[0]> = {}): string => {
  if (props.size !== 'pattern') return boxedVariants(props)
  const { size: _pattern, ...rest } = props
  return unboxedVariants(rest)
}
/*
 * `edge`'s formula, once: an icon-sized button's box is bigger than its
 * glyph, so a ghost/icon button dropped at the end of a row sits with its
 * *box* on the row's inset and its glyph 4–8px inside the text column — the
 * defect the spacing census calls "trailing ghost glyphs off column". The fix
 * is not a new inset; it is admitting the box is allowed to hang past the
 * inset by half of what it is bigger than its own glyph, so the glyph itself
 * lands where a row's last word would. `(box − glyph) / 2`, negative because
 * the box is always the larger term for every icon size this system has.
 *
 * The box also says how big the glyph is (`GLYPH`, `SMALL_GLYPH`), so the pull
 * needs nothing but the box. The parameter is for the few whose icon keeps a
 * size of its own, and it has to name that size: the two used to be picked
 * apart at every call, and a caller that changed one and not the other left
 * its glyph 1–2px off the column.
 */
const BTN_BOX = {
  icon: 'var(--hd-btn-h)',
  'icon-sm': 'var(--hd-btn-h-sm)',
  'icon-xs': 'var(--hd-icon-target)',
} as const

const BTN_GLYPH = { icon: 16, 'icon-sm': 16, 'icon-xs': 14 } as const

const edgePull = (size: keyof typeof BTN_BOX, glyph: number = BTN_GLYPH[size]): string =>
  `calc((${BTN_BOX[size]} - ${glyph}px) / -2)`

/**
 * The same pull, for a trigger `Button` never renders — `Popover`'s
 * `triggerClassName` builds its own element from `buttonVariants` rather
 * than mounting a `Button`, so a caller there cannot pass `edge` as a prop
 * and needs the class and the custom property it sets on directly.
 */
const buttonEdge = (
  size: keyof typeof BTN_BOX,
  edge: 'start' | 'end',
  glyph?: number,
): { className: string; style: CSSProperties } => ({
  className: edge === 'end' ? 'me-(--edge-pull)' : 'ms-(--edge-pull)',
  style: { '--edge-pull': edgePull(size, glyph) } as CSSProperties,
})

type ButtonProps = Omit<ButtonPrimitive.Props, 'className'> & {
  className?: string
  variant?: NonNullable<ButtonVariants['variant']>
  size?: NonNullable<ButtonVariants['size']>
  /** Remove the canonical hairline when adjoining content has to meet the control edge. */
  bordered?: boolean
  /**
   * This button is the last (or first) thing on a row, so its glyph — not
   * its box — belongs on the row's inset. Only defined for the `icon`,
   * `icon-sm` and `icon-xs` sizes, whose box is the one thing bigger than
   * their glyph; a labelled button's padding already puts its text on the
   * inset without help.
   */
  edge?: 'start' | 'end'
  /** Align a small text button's label to the logical content edge. */
  textEdge?: 'start'
  /** Selection rows may keep the platform cursor while retaining button semantics. */
  cursor?: 'default' | 'pointer'
  /** A quiet row may brighten its inherited label on hover without changing warning ink. */
  quietHover?: boolean
  /** The label carries somebody's own words, a name of any length: it shortens inside its container, whole in the button's `title`. */
  shorten?: boolean
  /** A positioned row’s keyboard target and focus mark. The row handles clicks on other readings; this button keeps its own hit area and defaults to no hover fill. */
  stretched?: boolean
  /** Whether this button paints its own hover fill. Set false when an interactive parent owns the hover surface. */
  hoverFill?: boolean
  /** Extend the hover fill past a figure's text edge. Inline keeps the button's natural box; `line` also lets
      the fill hang over and under, so a button among words costs its line no height, and lets a long label
      run as wide as the words around it before it shortens. */
  edgePlate?: boolean | 'inline' | 'line'
  /**
   * A colour that is itself the choice — an accent to pick. The button is
   * filled with it and keeps it under the pointer; the ring that marks the one
   * chosen is the `data-swatch` ring every swatch wears. The colour is data,
   * the thing being chosen, never a screen's own paint.
   */
  swatch?: string
}

/* The variants that are a surface's act. The button says so on the element, so
   a surface — and a test — can tell the act from the answers beside it. */
const FILLED = new Set<string>(['default', 'primary', 'danger'])

const Button = ({
  className,
  variant = 'default',
  size = 'default',
  bordered = true,
  cursor = 'pointer',
  quietHover = false,
  stretched = false,
  hoverFill = !stretched,
  edgePlate = false,
  shorten = false,
  swatch,
  edge,
  textEdge,
  style,
  type,
  render,
  ...props
}: ButtonProps) => {
  const edgeSize = edge && size && size in BTN_BOX ? (size as keyof typeof BTN_BOX) : undefined
  return (
  <ButtonPrimitive
    data-slot="button"
    data-variant={variant}
    {...(textEdge === 'start' && size === 'sm' ? { 'data-text-edge': 'start' } : {})}
    {...(stretched ? { 'data-stretched': '', 'data-focus-ring': 'inline' } : {})}
    {...(FILLED.has(variant) ? { 'data-filled': '' } : {})}
    {...(swatch !== undefined ? { 'data-swatch': '' } : {})}
    className={cn(
      buttonVariants({ variant, size, className }),
      !bordered && 'border-0',
      shorten && 'max-w-full',
      stretched && "static min-w-(--hd-target-min) text-left active:translate-none after:absolute after:inset-0 after:pointer-events-none after:content-[''] in-[:root:not([data-focus-input=pointer])]:focus-visible:after:shadow-[inset_0_0_0_var(--hd-ring-width)_var(--hd-ring-muted)]",
      cursor === 'default' && 'cursor-default',
      !hoverFill && 'hover:bg-transparent',
      edgePlate === true && 'h-full w-full -mx-(--hd-space-2) px-(--hd-space-2) items-start justify-start text-left whitespace-normal',
      (edgePlate === 'inline' || edgePlate === 'line') && '-mx-(--hd-space-1) px-(--hd-space-1)',
      edgePlate === 'line' && '-my-(--hd-space-1) max-w-[calc(100%+2*var(--hd-space-1))]',
      quietHover && 'not-data-[trouble]:hover:text-(--hd-secondary-foreground)',
      'data-[swatch]:not-data-[swatch=accent]:data-[on]:shadow-[0_0_0_2px_var(--hd-card),0_0_0_4px_var(--hd-border-strong)]',
      'data-[swatch=accent]:data-[on]:shadow-[0_0_0_2px_var(--hd-card),0_0_0_4px_var(--hd-accent)]',
      swatch !== undefined && 'bg-(--swatch) bg-clip-border hover:bg-(--swatch)',
      edgeSize && (edge === 'end' ? 'me-(--edge-pull)' : 'ms-(--edge-pull)'),
      textEdge === 'start' && size === 'row' && '-ms-(--hd-nav-inset)',
      textEdge === 'start' && size === 'sm' && (bordered ? 'ms-[calc(-1*(var(--hd-btn-padding-inline-sm)+1px))]' : 'ms-[calc(-1*var(--hd-btn-padding-inline-sm))]'),
    )}
    style={
      typeof style === 'function'
        ? style
        : ({
            ...style,
            ...(swatch !== undefined ? { '--swatch': swatch } : {}),
            ...(edgeSize ? { '--edge-pull': edgePull(edgeSize) } : {}),
          } as CSSProperties)
    }
    /* A bare <button> submits the form around it; nothing in this app means
       that, so the default is the safe one — the same rule Kit's Btn holds.
       Skipped when `render` is given, because the element being rendered may
       not be a button at all and `type` on an anchor is a different attribute. */
    {...(render ? { render } : { type: type ?? 'button' })}
    {...props}
    {...(shorten ? { children: <span className="min-w-0 truncate">{props.children}</span> } : {})}
  />
  )
}

export { Button, buttonVariants, buttonEdge, type ButtonProps }

/** The secondary control shared by settings actions and file pickers. */
export const rowActionLook = { variant: 'outline', size: 'wrap' } as const
