# Design rules

HarnessDesk's hand-written design rules: the type scale, ink levels and row
rhythm, and when a row may explain itself on screen rather than waiting to be
asked. It is a companion to [design-system.md](design-system.md), which is
generated from the code; this document holds the reasoning behind the rules no
token can capture.

The tokens live in
[`packages/ui/src/design/foundation/tokens.css`](../packages/ui/src/design/foundation/tokens.css), the
foundation layer; `app.css` is bundled last and keeps only the brand globals.
Use them. A raw `font-size: 12.5px` or literal colour in a component is how the
app ended up with ten sizes and no scale.

## Installed runtimes in an empty conversation

The first-run offer composes `InlineParts`, meta `Text` and small outline
`Button`s. Each runtime's name and Add action occupy one button, with no
second line or explanatory paragraph. The group wraps with the system's chip
gap when needed. The preview specimen is `packages/ui/src/preview/first-run.tsx`, exercised
through `preview.html` by `e2e/ui-system/first-run.spec.ts` in both themes.
On a desk that has not finished a turn yet the offers are rows of the
first-run welcome instead (First-run composition), each with the runtime's
face and one small Add button.

## The typographic scale

### The faces

`--hd-font-family` is **Geist**, bundled at `packages/ui/src/assets/fonts/` and
re-vendored by [`script/vendor-fonts.mjs`](../script/vendor-fonts.mjs). One
variable file per unicode range covers weights 400–600, so a weight change costs
nothing in network requests.

The activity rail and the work-tool tab strip use `--hd-font-activity`, the
platform UI face with the same language fallbacks. An activity section heading
uses secondary ink at 13px and weight 500. Its main reading, such as a folder
name or the current plan step, uses 14px regular type on a 20px line. Sheet uses one inset divider between groups. Cards gives each
group a border and follows the chosen corner radius. This keeps the reading prominent even in
a narrow floating rail.

Settings › Appearance › Typography extends the system face to the whole
interface. Body text uses the regular 14px step. Headings and labels keep
their roles, and the code editor uses its own font preference.

Settings › Appearance › Text size makes the whole window larger or smaller
(80% to 150%), and ⌘=, ⌘− and ⌘0 step it. It is a zoom of the window, not a
larger type scale: the four sizes, the row heights and the composer's fold
widths are measured in the same pixels, so they grow together and a word never
outgrows its row. A focused page in the browser pane keeps its own zoom on the
same keys. `lib/text-size.ts` holds the steps.

`--hd-font-code` is `ui-monospace` first, then the platform's monospace. It
never prefers a downloaded face: code should look the same on every machine,
and a face like JetBrains Mono means the app looks like itself only where
somebody happened to install it. Neither stack ends in a bare `monospace`:
Windows CJK falls back to
SimSun from there.

`--hd-font-heading` is the face a place's name is set in — the `wordmark`, `page`
and detail titles — with `--hd-tracking-heading` (−0.01em). Both default to the
interface sans; the tokens exist so a foundation that wants its own voice for a
place's name changes one line rather than three patterns.

### The title block

A page names itself in the window's bar, in the section role, over its own
first words: `PageOptions`' `title` (`design/patterns/PageOptions.tsx`) puts
the name there, then search and the page's choices, then its act, and
`BarViews` puts its views after the name. A page whose column is centred
(`Page width` settings or reading) has that row in the page instead, one bar
tall, so its name stands on the sidebar wordmark's line in the wordmark's
size; in a window under 700px it is in the bar like every other. The act is always last, at the content's right edge, and filled: New Team, New
Agent…, Add skill, Add plugin, Add a runtime. An act that is not what the page
is for — Refresh, Stop run… — says `quiet` and is drawn as an outline in the
same place. What the page is for goes in `about`, the name's hover; the page
starts with what it holds, 16px under the bar. A way back is the page's first
row. A band of the page's body is
named by `SectionHead` (`design/patterns/Settings.tsx`) in the section role,
and a subject drilled into by `SectionHead level="label"`. The design
explorer's **Page and subject type** board (`head` in
`design/explorer/boards.tsx`) draws the set.

The title block is type alone. The hairline with an accent mark that once
closed a page's head — drawn by the retired `PageHead` and `DetailHead` and
tuned by the `--hd-title-rule*` tokens — went with them; neither the parts nor
the tokens exist now, and the audit's retired-component list refuses the parts
in a screen.

### The accent

The accent is Blueprint cobalt, `rgb(52, 88, 240)`: deep enough that white
reads on it at 5.5:1 where the lighter blue before it managed 4.1:1 — short of
AA for a 13px label on the fill. Its hover darkens rather than lightens, since a
press presses ink into the page rather than washing it out. The accent still
means what is *yours* — the focus ring, a link, a selection, the title mark —
and a primary button stays ink (`--hd-solid`), as the section on buttons says.

### The sizes

The two default running sizes are **13px for chrome and 14px for reading**.
12px carries meta facts and existing compact controls; headings, readouts and
documents keep their named larger roles. The counts
are a different fact and worth keeping separate from it — by volume the app is
12px and 13px, because a screen is nearly all furniture and most of the
furniture is smaller than a row's own title.

| token | value | what it carries | rules |
| --- | --- | --- | --- |
| `--hd-text-xs` | 12px | counts, badges, tags, timestamps, per-file diff numbers, the smallest button label, the hint under a form field | 217 |
| `--hd-text-sm` | 13px | the chrome: rows, navigation, settings rows, menu items, button labels, a form field's label, notes | 215 |
| `--hd-text` | 14px | what is read: the transcript, the composer, inputs and content names | 82 |
| `--hd-text-lg` | 16px | a section heading or metric readout | 16 |
| `--hd-heading` | 20px | every page's title — a list page's and a detail page's alike — and the wordmark | 14 |
| `--hd-title` | 24px | reserved; no page head wears it since the detail head joined the page title (#832). Markdown's h1 fallback | 0 |
| `--hd-display` | 36px | a figure that fills a card | 1 |

The counts are measured, not aspirational. The sizes above 14 are rare because
each names one thing — a dialog asks one question, a page has one title, a card
carries one figure — and a step that names one thing is a step you can pick
without thinking.

**There is nothing below 12px.** Nine- and ten-pixel steps existed once and had
three call sites between them; the one that looked as if it really needed nine
was measured, and the string it was shrinking for fitted at twelve with three
pixels to spare on each side. If something needs to feel smaller, it needs
less prominence, not less type: change its ink, not its size.

**The interface reads a step below the thing it is about.** A sidebar row, a
settings row and a menu item are all 13px; the transcript and the composer are
14. That is a step, not a whim: the furniture is scanned and the column is
read, and one step is enough to say which is which without either of them
shouting. Buttons are on the chrome side, at 13px (`--hd-btn-text`) and 12px
(`--hd-btn-text-sm`), which is also what holds the proportion between a button's
box and the cap height of the label inside it.

Prose keeps its own scale, in `Markdown.module.css` rather than here, and it is
the one place allowed off this table. It is four ratios of the transcript's own
14px body — 1.5, 1.25, 1.125, 1 — so `h1` is 21px, `h2` is 17.5px, `h3` is
15.75px, and `h4` is the body's own size in semibold with no gap under it.
Multiplying rather than naming pixels is what keeps the ladder true if the body
ever moves, which it has: the ladder followed the body down a step without a
line of it being edited.

Every prose heading is therefore at or above the body size. Anchoring the
ladder's *top* rung on a step of this table instead would keep the scale tidy
and produce a flat document: `##`, the heading an agent actually writes, would
come out barely above the paragraph under it. Furniture stays inside the table;
a document does not have to.

### Line and row rhythm

A size and its line are one decision, so every step names its pair and a surface
picks the pair rather than the size. Before that rule the 13px step was set on
eight different line-heights across the tree and the 12px step on five — ten
line values serving six sizes, which is what an inconsistency looks like before
anybody has counted it.

The pair is the default, not the only legal answer, and the deviation that is
allowed has a direction. **Text that wraps may take the next line up; nothing
takes a line tighter than its own.** Counted today: 132 rules on the pair, 38 a
step looser, none tighter. The 38 are almost all a 12px caption set on the 13px
step's 20px line, which is the same trade prose makes at the other end of the
scale and for the same reason — a paragraph needs air between its lines and a
row does not. A tighter line is not a trade, it is a crush.

There is a second rule, and leaving it unsaid is what let the first one be
broken quietly. **A single line inside a box that already states its height
sets `line-height: 1`** — a chip, a badge, a meter's caption, a figure in a
stat tile. The box's padding is the rhythm and the line only has to be the
glyph; anything above 1 is the box arguing with itself. Seventeen rules do
this, and before it was written down they read as seventeen violations of the
first rule, which is why nobody could tell them from the real ones.

Both rules are counted off the same two spellings and no others: a
`line-height` naming a `--hd-line-*` token, or Tailwind's `leading-(--hd-line-*)`.
A ratio is neither. Twenty-one stylesheets and twenty-two components set their
line as `1.15`, `1.4`, `leading-snug`, `leading-tight`, and every one of them
was outside the count that reported none tighter — nine of them were. The
ratios are gone and Tailwind's own steps now name their pair too, `text-xs`
and `text-xl` included: those two agreed with the table by coincidence across
a hundred and fifty call sites, and a coincidence does not follow a change.

### Sidebar rhythm

Sidebar navigation, project, Team and pinned rows stand on a 34px pitch, with
32px hover and selection surfaces centred inside each row. Group ink starts
20px after the preceding group; the header-to-first-row gap stays unchanged.
Settings navigation keeps its own row measure. The account footer is a quiet
48px row under the existing full-width border, with identity and disclosure,
Inbox and Settings; account and usage facts stay in its menu.

## Content insets

A filled or bordered content surface earns an inset by its role, not by the
screen drawing it. Use the tier token on every slot; top and bottom match.
A border adds its width outside the inset. A larger gap left by short content
is free space, not a larger padding tier. A settings row's mark and control
stay centred on the whole row; its visible boxes keep the named inset. A row's
bottom hairline is additional to its content inset.

| Container role | Tier | Token | Slots that own it |
| --- | --- | --- | --- |
| Card and board card, chart's inner card, sent-message bubble | card · 16px | `--hd-inset-card` | A card's header, content and footer share its inline inset; its outer top and bottom share the same tier. A standalone board card, chart card or bubble owns all four sides. |
| Settings row with a description, mark or face, summary fact, comfortable list row, compact report card, agent/publication card band and crest, approval's code block | row · 12px | `--hd-inset-row` | Each row owns its inset, including inside a flush outer card. A label over a `Rows` card aligns with the row tier plus the card's border. |
| Bare Settings row (no description, mark or face) | dense block · 8px; row inline · 12px | `--hd-inset-dense` / `--hd-inset-row` | The 44px bare floor holds a 28px control with 8px above and below. Taller controls can grow the row; face rows always keep the full row tier. |
| Activity lines above a composer | row · 12px | `--hd-inset-row` | Each filled line in `ComposerTail` owns all four sides, overriding the unframed live line's smaller rhythm. Faces are content too. |
| Board column around its cards, inspector group band, tool-pane content aligned with its bar | dense · 8px | `--hd-inset-dense` | The filled inspector band keeps symmetric vertical air and the rows' 12px inline edge; a non-bleeding tool body shares its header's leading edge. |
| Compact panel section | row · 12px | `--hd-inset-row` | The section owns all four sides. |
| Right-panel card (`ToolSection`) content | row · 12px | `--hd-inset-row` | The card's body has no inline padding; every child brings the row edge its label stands on. Rows, panel facts and `ToolProse` already do; a group's label is a `ToolGroup`, a muted line `ToolProse variant="note"`, buttons and fields `ToolBodyControls`, small list rows `ListRows surface="panel"`. A bare `Button`, `Text` or `SectionHead` lands on the border (`tool-section-inset.spec.ts`). A group's label sits 4px over its first row and 12px more under the group before it. A list of rows in a card (`ListRows surface="panel"`, Settings rows) carries no hairline between its rows; a summary of facts may rule its items, and any rule inside a card stops at the row edge on both sides. |
| Modal question or sheet | dialog · 20px | `--hd-inset-dialog` | Header, body and footer; a bare primitive dialog owns the outer inset instead. A flush list body delegates to its rows. A subhead is a bar, keeping the same inline edge. |
| Pane's reading column | reading · 24px | `PaneColumn inset="reading"` | The pane owns the gutter before the reading measure; scrollbar reservation is additional layout space. A floating composer's bottom reserve is clearance, not a surface inset. |
| Bar and navigation rail | bar · 8px | `--hd-bar-pad`, `--hd-rail-inset` | The bar owns the control-box edge; `--hd-bar-ink` includes the control's own inset for labels. Native window controls may add clearance. |

Removing the dock clears its root clearance variable. Floating composer clearance follows the dock's full border-box height,
including padding and borders, so a spacing change keeps the last message clear.
The observer follows the mounted dock, releasing a detached element and measuring
its replacement when returning to a conversation.

Lead, session and Team decisions share `DecisionCard`. Put the facts that
change the answer directly above the choices. A plan shows its goal and spending
limit, a command shows its requester, command and folder, and a result shows
the checks that ran. Explain a disabled choice beside the action. Optional
publication actions can expand after the main choices.

`DecisionCardContent` also supplies the reading order inside a conversation request
card. The outer edge uses the card inset. A leading mark occupies its own
gutter. Title, evidence and
actions share a text edge, and long action labels wrap within the card.

A prose inspector chooses `PanelFrame inset="reading"`: its tool bar and body
share one `PaneColumn` gutter, rather than adding dense body padding before it.
A page section can name its body tier (`Section inset="row"` or `"card"`);
its label shares that edge. An unframed empty body uses `SectionBody spacing="inline"`,
leaving its vertical rhythm to the inline empty state. The table family's
`--hd-table-edge` follows the row inset in both densities; its minimum row
heights, face sizes and centring remain the family's own geometry.
An explicitly compact `ListRow` keeps 1px symmetric vertical padding for
unwrapped copy; `wrapTitle` or `wrapSubtitle` earns the dense 8px block inset.
Both keep the 40px full or 32px bare row floor and the 12px inline inset.
A responsive framed table uses `Table inset="row"`
to keep the same inline cell inset as the list replacing it. The table retains
its existing head and data-cell pitch; this contract only sets the content edge. Borders stay outside
those content insets. A board column has no mark before its name: the name
stands on the line its cards' own words start on, derived from the row tier and
the card's border. `ToolPaneHeader contentInset="board"` derives the same text column
through the dense body and column, and the card tier, rather than fixing their old numbers.
`ToolPaneHeader contentInset="reading-table"` aligns its title with the first
cell’s text inside a framed table in a reading `PaneColumn`: reading gutter
plus table edge. Notices above that table keep the reading gutter too.

The tier rule judges **content containers**. Buttons, inputs, chips, compact
navigation targets and menu panels keep their own measured control rhythm;
their glyph is not a card's content. A scroll viewport, an editor, a full-bleed
row highlight, a chart's 2px matte and a graph's positioned marks also have
named geometry rather than four content insets. Do not add a second gutter to
these: measure the content-owning slot inside them. Preview frames are a rig's
outer boundary, not another product card.

`e2e/ui-system/container-insets.spec.ts` checks the known slots in both themes
at wide and narrow widths. It reads the tier from the loaded foundation,
checks padding and symmetry, and measures the union of visible text, faces and
painted controls. Transparent hit targets contribute their visible ink instead
of their invisible hit region. Ellipsized and clamped text is clipped to its viewport; a floating
overlay belongs to its own surface. A figure set on `line-height: 1` is measured
by its line box, because a text Range includes unused font-em space outside it.

## Named text roles

A head naming a band of a page’s body uses the 16px semibold `section` role; field groups, Settings forms, dialog groups and right-rail card labels stay small (`SectionHead level="label"`; inside a rail card, `ToolGroup`, which puts that label on the card's row edge).

A size and a weight together name a *role*. A role describes what the words
are doing; screens do not invent a new spelling for the same job:

| role | spelling | what wears it |
| --- | --- | --- |
| wordmark | 20 / semibold | the product name beside its mark |
| page | 20 / semibold | the name of a sheet that has no bar over it, such as a review in its own window |
| section | 16 / semibold | the name of a page, in the bar over it (14 in a bar under 700px), and a page band's heading (Teams, Agents, Customize, Dashboard and detail-page bands) — above a subject (#1122) |
| group label | 13 / medium, secondary ink | the word over a group — a card of rows, a rail's list or a Settings form (`GroupLabel`). Sentence case, always: no label outside a `Keycap` is set in capitals |
| subject | 14 / medium | the name of the thing a pane, a dialog or a card is about |
| member | 14 / medium | the name of someone — an agent at work or a person — beside its face: a chat's sender, a member named inside a sentence (`MemberName`); `--hd-member-weight` owns the weight |
| row | 13 / medium | the title of a setting, and the word above a control |
| navigation | 13 / normal | the name of one thing in a navigable list |
| muted | 13 / normal | a description under a name, and chrome that labels rather than names |

Counted before this rule was written down: eight. A dialog's title was 16/600
in one pattern and 14/600 in another; a label above a field was 13/600 in three
screens, 13 at whatever weight it inherited in three more, and 12 in a seventh.
The design system's own head slots said 600 in five components and 500 in the
sixth — so a screen that composed the system got a heavier title than a screen
that drew its own, which is the opposite of what a design system is for.

At the time this rule was written, nothing was 16. A step between the subject
and the page turned out to be a way of avoiding the choice between them: a
dialog names one question and a page names a place, and 16 said neither.

| step | line | ratio |
| --- | --- | --- |
| 12px | `--hd-line-xs` 16px | 1.33 |
| 13px | `--hd-line-sm` 20px | 1.538 |
| 14px | `--hd-line` 20px | 1.429 |
| 16px | `--hd-line-lg` 24px | 1.5 |
| 20px | `--hd-line-heading` 28px | 1.4 |
| 24px | `--hd-line-title` 30px | 1.25 |
| 36px | `--hd-line-display` 40px | 1.11 |

The Desk foundation sets both running sizes on a 20px line. Above those
sizes the ratios tighten from 1.5 to 1.11. Prose is the exception in the other
direction: the transcript is set on 1.625, because a paragraph wraps and a row
does not.

Rows:

| token | value | note |
| --- | --- | --- |
| `--hd-row-h` | 30px | a one-line row |
| `--hd-nav-h` | `calc(--hd-line-sm + --hd-space-1 * 2 + 2px)` | a navigation row — solved, not written (30px) |
| `--hd-control-h` | 26px | the composer's row, and a value that opens a menu |
| `--hd-field-h` | 30px | inputs and selects: matches `--hd-btn-h` |
| `--hd-bar-h` | 44px | the window's own bar, which is the page's head, and a pane's: 8 over and under a 28px button |
| `--hd-bar-h-sm` | 36px | the head of one chat among several shown at once |

A navigation row's height is solved from **the row's real box**, not written:
its small line (`--hd-line-sm`), one step of padding above and below, and the
1px border it keeps on each side for focus and selection. Every row in every
column stands that height whatever it happens to carry, so a row of 13px labels
does not end up shorter than a row of 14px ones, and moving the line or the
density moves every one of them without a second edit. It used to be solved
from the reading size alone (`--hd-text` times 1.5), which came to 29px — a
pixel under the rows that carried their border, so the settings rail sat
lower than the sidebar and a menu beside it (#1073).

Rows sit 2px apart. Without that gap a hover or selection pill reads as a band
across the column rather than as one row.

### One title, one group label

There were two page titles and three group labels. A list page's `PageHead`
said 20px semibold and a detail page's `DetailHead` said 24px regular, so the
page you drilled into read lighter and less finished than the list you came
from. The word over a group was 13px secondary in the sidebar, 13px in the
faint ink over a settings card, and 12px tracked capitals in the room's rail,
the trajectory's roles and the agent card.

Now a page's name in the bar and its body's bands use the section role, a
centred page's own name the page role, and field groups and rail labels use `GroupLabel`. The interfaces share its medium weight and vary the air above a
group, never its size, its ink or its case. Capitals are counted: the design
audit's `uppercaseLabel` finds every `text-transform: uppercase`, `uppercase`
utility and inline `textTransform` outside a `Keycap`, and its ceiling may only
fall. The screens still spelling them — the Team's members list, the trajectory, the
agent card and the transcript's small tags — are the burn-down.

A page's name is said once: by its h1 in the bar, or in the page where its
column is centred (`PageName`), and a Team, a chat and Dex by the menu in the
bar that holds their verbs. A Team's views follow its name; what the bar has
no place for (Findings, Review stopped Run, View) stands over the view in one
28px row (`ViewRow`).

The bar measures itself and gives things up in one order when it is too
narrow: search and choices to the page's first row, the window's tools to More,
a Team's act to the place it is about, and last the views, which become the one
that is on with its arrow (`BAR_GIVES` in `design/patterns/BarPlaces.tsx`).

### Where a label lands

One inset for a whole column or bar, and one derived place for the words in it.

| token | value | what it is |
| --- | --- | --- |
| `--hd-bar-pad` | 8px | where a **boxed** control's edge sits |
| `--hd-bar-ink` | `calc(--hd-bar-pad + --hd-nav-inset + --hd-border-width)` | where a **label** lands once a control has been composed |

A control's glyph is at the inset, plus the control's own padding, plus the
hairline it reserves whether or not it paints one. Anything with no box of its
own — a wordmark, a section label, a page title — states the sum instead, and
then everything in the column shares one x.

A `SectionHead` over a `Rows` card aligns with the first row's leading edge:
its mark when present, otherwise its first text glyph. The shared-column rule
is for bars and columns, not a card's row leads.

Getting this wrong is not subtle and is easy to do: handing the box inset to
things that have no box put the sidebar's wordmark, its section labels and the
conversation's title nine pixels left of everything they were meant to line up
with. An inset token is ambiguous unless it says *whose* edge it is, which is
why there are two of them.

### Controls and buttons

A control is a thing you aim at: 12px inside a 24px target is how Settings ended
up with thirty actions that read as captions.

**Where a button stands says how tall it is.** One height per place, so nothing
in a row is a few pixels off its neighbour:

| place | height | word | square | its glyph |
| --- | --- | --- | --- | --- |
| a page's top, a dialog, a form | 32px | `default` | `icon` | 16px |
| a tool row, a bar, a pane's tabs | 28px | `sm` | `icon-sm` | 16px |
| a row, a card, a tab, a notice, a chip | 24px | `xs` | `icon-xs` | 14px |

**The square decides its glyph.** `Button` and a `Popover` trigger draw the size
in the last column, and a screen passes the icon alone (`<CrossIcon />`, never
`size={13}`). A glyph that has to differ says so on the icon
(`className="size-3.5"`). The sidebar's list heading is the one
place that keeps 16px in the 24px square, because the rows under it do.

**One × and one ⋯.** In a bar both are `ghost` `icon-sm`. In a row, a card, a
tab, a notice or a chip both are `muted` `icon-xs`: secondary ink, and a fill
under the pointer. A dialog's × is the bar's one, standing on the dialog's inset.

`--hd-control-h` (26px, with `-sm` at 24px) is the composer's own rung and the
height of a value that opens a menu. Boxed text controls and buttons answer a different
question: they need proportion between the box height and the cap height of the
label inside it (about 0.715em in Geist). Measured across references:

- GitHub small: 28px box / 12px text, box/cap ratio 3.16, air above cap 9.6px
- GitHub medium: 32px box / 14px text, box/cap ratio 3.11, air above cap 10.9px
- reui.io: 28px box / 12.8px text, box/cap ratio 3.01, air above cap 9.3px
- This app's Banner action: 34px box / 14px text, box/cap ratio 3.40
- Previous app small button: 26px box / 13px text, box/cap ratio 2.80

The small button had become the tightest button in the comparison: the smallest
box with the largest ink. Both rungs are solved for a ratio of ~3.2:

- `sm`: 28px box / 12px text (`--hd-btn-text-sm`) → 28 / 8.58 = 3.26
- `default`: 30px box / 13px text (`--hd-btn-text`) → 30 / 9.30 = 3.23

Horizontal button padding is solved against cap height (1.1–1.35 × cap):
`--hd-btn-padding` is `0 12px`, and `--hd-btn-padding-sm` is `0 10px`. Text
controls (inputs and selects) share the 30px rung via `--hd-field-h:
var(--hd-btn-h)` so form rows line up across buttons and fields.

One button implementation exists: `Button` in `design/ui/button.tsx`. Every
surface, including Settings, consumes it through `design/index.ts`; its
`--hd-btn-*` contracts are pinned by `button.test.tsx`. The retired Kit aliases
do not remain as a second public vocabulary:

| variant | where |
| --- | --- |
| `secondary` | the ordinary action (grey plate), and every answer beside the act in a dialog |
| `default` | the one action a group exists for — at most one per group (ink fill) |
| `outline` | bordered action on a transparent ground |
| `ghost` | no frame until hover, for an action that repeats down a list |
| `quiet` | words alone, for a small act beside something that names it, such as a link in a dialog's aside |
| `destructive` | a remove action on a page or in a row, red on the label only |
| `danger` | the act of a destructive confirm, filled red |

Two rules keep red meaning something:

1. A button that only opens a confirmation is ordinary — the red belongs on the
   step that cannot be taken back.
2. Red is a fill in exactly one place: the act of a destructive confirm
   (`danger`, which `ConfirmDialog tone="destructive"` draws). By then the
   question has been asked, and the red is what you came to do. Everywhere
   else it is soft danger ink on a transparent ground that fills on hover
   (`destructive`), because a column of filled red buttons is a column nobody
   reads.

**A fill reaches the edge of its box.** A filled button and an outlined one of
the same size are drawn the same height, so they line up side by side.

**A dialog footer has one act, and one look for every other answer.** Every
footer has exactly one filled act: the confirm, `default`, or `danger` when it
destroys — never none (three text buttons with no default) and never two. A
lone button is that act, filled: a lone `secondary` is a dialog whose only
answer looks like the lesser one. Every other answer — Cancel, Keep, Close, a
second way forward — is `secondary`, the grey plate. The audit refuses `quiet`
and `outline` there: one answer had three looks, depending on the dialog. A
link or a small tool in `footerAside` may be `quiet` or `secondary`. An
approval follows the same rule. `destructive` never stands in a footer. Write the proceeding
action first: the footer is `row-reverse`, so it paints rightmost and is the
first a Tab reaches.

A disabled filled act — ink or red — is drawn one way: its fill kept at 16%
over the sheet and its label in its own ink mixed into the sheet,
solved so both land just over 3:1 (`--hd-btn-disabled-*-share`,
`--hd-btn-danger-disabled-ink-share`, `--hd-btn-{primary,danger}-disabled-*`).
The red ink loses contrast on its pale fill faster than the ink does, so it keeps 85% of itself where the ink keeps 60%, and 76% on the dark sheet. It stays the act, in its own
hue, and is clearly weaker than enabled: measured, the label goes from 17.2:1
to 3.3:1 on the ink button in light (10.5 → 3.5 dark) and from 4.9:1 to 3.3:1
on the red one (4.9 → 3.4 dark). Half opacity mixed the button into whatever
lay under it, which read as the second button.

The design audit reads every `Dialog` footer as a syntax tree: both arms of
each `?:`, with and without each `&&`, the `footerAside`, a hoisted `const`, a
component written in the same file (read through to what it returns), and a
control drawn with `buttonVariants(...)`. A component it cannot see into, a
spread child, or a spread that can set a button's variant is reported as
unread — never counted as an empty footer. All 54 footers in the app are
read.

### Dialog forms

A dialog that asks for more than one thing is a form, and its body is already
one (`design/patterns/DialogForm.tsx`): children 16px apart, a `Field`'s label
6px over its control and its hint 6px under it at 12px, a `Fieldset` legend
6px over its group. The Settings parts read the dialog around them, so a
screen composes them without saying a number: `SectionHead` draws a legend,
`FormStack`, `Note` and `Rows` drop their page spacing, and a `Rows` radio
group made only of `RowChoice` rows draws as a `ChoiceList` — compact rows, a
radio on the title's line, and every answer's description under its title in
the hint step, so answers can be compared and choosing moves nothing. A radio
group of anything else (New worktree's branch picker) keeps its card. The
scope stops where the form does: a `flush` body is a list, and dialog and
alert content, popovers and menus start outside any form, even when opened
from a dialog's field (React context crosses portals).

Which control a choice takes: `Segmented` or a `NativeSelect` for two to four
short answers; `ChoiceList` when answers need a line; checkboxes for several
members at once — never switches, which act the moment they flip. A field
that may be left empty says `optional` at its label's end rather than in the
label.

`Segmented` is a design-system pattern (`design/patterns/Settings.tsx`) and the
patterns compose it freely — the left column's Explorer filter, the agent card,
`SegmentedReadout`. A screen under `components/`, `slots/` or `panels/` does
not render it directly: it is on the audit's `RETIRED_COMPONENTS`, so each such
use counts in the "Frame parts a screen still draws" burn-down, which may only
fall. A screen
that wants the short choice takes a `NativeSelect` or `ChoiceList`, or a
pattern that composes `Segmented` for it.

A dialog, a confirm, a menu or a popover that holds focus never wears the
focus ring round itself; the controls inside keep theirs. A dialog focuses its
first field when it has one, and otherwise its own surface.

A row has one highlight, its hover fill, eased in on `--hd-duration-fast`, and
the keyboard reaches the same fill as the pointer — a menu row, a sidebar row
and a page's `row` button alike. On a page the focus ring is drawn on top of
it, because Tab travels the whole window. Inside a menu the arrows travel only
the plate, so the fill is the whole mark and the row draws no ring. A refused
menu row stays unlit under the pointer but takes the fill under the keyboard,
which can rest there so its reason is read.

Every floating surface — a menu, a popover such as the model picker, a
select, a hover card, a tooltip — arrives and leaves on `floatingMotion`
(`design/ui/motion.ts`); none cuts in.

`Segmented` is not a button. It is a piece of a segmented control — a choice
between two or three words, one of which is on — and using it for actions is
what produced those thirty captions.

### Weight

| weight | where |
| --- | --- |
| 400 | everything, unless named below |
| 500 | subject and member names, row titles and button labels |
| 600 | wordmark and page (20px), section (16px), figure (36px) and metric (16px) roles; document headings keep their prose scale |

A column of bold is a column of shouting. Selection is marked by a filled pill
and a check, never by making one row heavier than its neighbours. Button labels
set at weight 500 (`--hd-btn-weight`) because a 400-weight label on an ink
ground reads thin.

### Ink levels

| token | light | dark | what it carries |
| --- | --- | --- | --- |
| `--hdp-alias-label-primary` | `rgb(25, 27, 30)` | `rgb(229, 231, 234)` | anything a person reads: titles, rows, prose, values |
| `--hd-secondary-foreground` | `rgb(49, 49, 49)` | `rgb(224, 224, 224)` | structure and explanation: section headings, hints, blurbs, icons beside a label |
| `--hd-muted-foreground` | `rgb(107, 107, 107)` | `rgb(156, 156, 156)` | facts at the edge of a row: counts, times, keyboard hints |
| `--hd-disabled-foreground` | about `rgb(147, 147, 147)` | `rgb(107, 107, 107)` | disabled popup labels, icons and trailing values; refusal reasons stay secondary |

In components, reach for the semantic tokens `--hd-foreground`,
`--hd-secondary-foreground`, `--hd-muted-foreground`, and
`--hd-disabled-foreground` (`tokens.css`). The disabled ink is based on the
palette's quietest label tier and measures about 3:1 against popup surfaces.

The three ordinary ink levels have to read as three, not two. Secondary uses
the existing grey-800 step in light mode and grey-200 in dark mode; muted uses
grey-600 and grey-500. Muted used to sit one step from secondary (grey-750 and
grey-400), close enough that a count read as a second tier of prose; it now
sits a clear step further out, still above AA on every ground it is set on.
These steps keep both lower tiers on their existing palette ramps. The contrast test measures the semantic tokens on the app's real
text grounds in both themes. Disabled ink is a separate state: clearly fainter
than an enabled label, while remaining legible on the popup surface.

Three rules, learned the hard way:

1. **A project groups its conversations.** Its quiet header uses secondary
   ink; conversation names keep primary ink at every level of the tree.
2. **Explanation is content.** A sentence describing what a setting does is
   secondary, not tertiary. If it were not worth reading it would not be on
   screen.
3. **Tertiary is for facts, not for text.** "3h", "+8 −0", "⌘K". A label
   nobody can read is not quiet, it is missing.

The tertiary step is deliberately darker than the platform's default in light
mode (and lighter in dark mode), because in this app it carries more than a
design system usually gives it.

### The code face

`--hd-font-code` (aliased as `--hdp-font-family-code`) is for code and for
output: Markdown code spans and blocks, diffs, the terminal, log lines, tokens
counted in a monospace column.

A background task’s running and finished output use the same `CodeBlock`
plate. Log snapshots refresh its text without adding a second surface or
changing the task’s state.

It is **not** for names that merely came from a machine. A branch, a folder, a
file in a list of files is a name, and names are set in the interface's own font.
A menu that mixes the two faces reads as two menus.

Real code set inside a sentence — a flag like `--force`, a command, a key
in a config file — is `CodeText`, and it takes its size from the sentence:
`--hd-code-inline`, 0.92em with the 12px step as its floor. The monospace
face's x-height is larger than the interface face's (0.547 against 0.530 of
the em) and its glyphs are wider and evenly weighted, so at the same size a
flag read a step larger than the words around it; at 0.92 it sits level with
them. It adds no step to the scale — it lands on the step of whatever
sentence holds it.

So a skill's name, a hook's event, a plugin's id, a contribution, a workspace
path, a worktree's branch and path, a route's endpoint and a changed file all
read in the interface's face. They are names, whatever produced them.

Two uses of the code face survive in components, and both are the rule rather
than an exception to it:

1. A JSON value in `SchemaForm` (`CodeText` in the `meta` text role),
   which is output.
2. A slash command in `TriggerMenu` (`.nameMono`), which is something you type.

Inline code inside a sentence is a `<code>` element, not `.mono`, so it picks up
the frame the Markdown column gives it.

## Menus

A menu is a list of choices or actions, sized for the rows it contains. Its
width is the widest row's content plus its insets, clamped to **200–340px**;
it never follows the trigger or a column and never uses a fixed width. The popup
plate has a 6px edge inset. The row plate sits inside that inset; its text (or
its icon when the menu has icons), group labels, notes, and separators share a
16px content edge on both sides. A trailing check, shortcut, value, or chevron
ends 16px from the right edge, with at least 12px between it and the row body.
Trailing values stay on one line. Names and paths can truncate; a path keeps
its complete value in `title`.

A menu opens on its trigger's preferred side, or the other one when that side
has no room, and stays on the side it took until it closes. Short of room
later — the surface around its trigger grew, a choice re-measured it — it
scrolls under `--available-height` where it is, rather than jumping over its
trigger onto whatever is on the other side (`Popover`).

An action menu is consistent: every row has an icon, including destructive
rows, whose icon and label use destructive ink. A choice menu has no row icons;
the selected value gets a check at the trailing edge. This applies to model,
mode, permissions, work-in, and sort/show menus. Agent and account lists show
each entry's mark or avatar. A group label never gets an icon. A menu has no
duplicate labels at one level.

In a project or session menu, the trigger supplies the object: **New session**
and **Open terminal** act on that project. Name the object when it distinguishes
actions (**Copy title**, **Copy path**). The trailing column carries the current
value, shortcut or selection mark on the label line, even above a wrapped hint.
Rows without metadata give the space back to the label.

The top bar's **More** button appears only when its current page, view or folded
controls provide at least one row. A page with no applicable action has no
button to open an empty menu. The shell derives this from the current slots, so
navigating to a page with actions restores the button.

Second lines still have to earn their height under [The second line](#the-second-line):
in Permissions, a choice marked high risk (**Full access**, **Never ask**,
**Bypass permissions**) keeps its explanation visible, and so does every level
of a mode-shaped list (one the adapter splits into Permissions and Collaboration
mode) whose levels each carry a distinct sentence, because names such as **Auto**
and **Accept edits** do not say what they let the agent do. Other choice
descriptions go in `title`. The Permissions chip takes the tone of the choice it
shows: alert, with the shield that is off, for one marked high risk; warn, with a
warning shield, for one marked elevated (**Auto**); calm for any other.
An identical sentence belongs once in a `MenuNote`. A menu holds rows, not
panels: the model's update advisory is one **Update <agent> to <version>** row,
with the install command in its title or a copy action, rather than prose and
a code block.

`FRAME_MENU` carries these measurements in `packages/ui/src/design/frame.ts`.
The popup-wall frame contract checks every menu it opens for width limits,
plate and content insets, one-line trailing values, label uniqueness, and a
consistent icon policy. The rule applies equally in light and dark themes.
It is captured once and checked many times: each wall destination is
rendered once at each width and read in both themes, and the rules in
`e2e/ui-system/frame-contract-popup-rules.ts` run over that reading in Node.

## The second line

Almost every row in this app can carry a small grey line under its label — a menu
item's `hint`, a popover option's `optionHint`, a settings row's description.
They are cheap to write and they read well one at a time, so they accumulate:
someone adds a row, writes a helpful sentence under it, and the menu is one line
longer forever.

The rule is that the second line is **earned, not default**.

### What it costs

A hint roughly doubles a row: 30px of label becomes 47px of label and prose. Six
rows become a wall, and the eye stops scanning names and starts reading
paragraphs — which is the wrong motion for a menu, where the reader already
knows what they came for and only needs to find it.

The larger cost is dilution. When every row explains itself, the one row that is
explaining a genuine consequence — *files are not reverted* — looks exactly like
the five around it saying nothing. Prose everywhere is prose nowhere.

### The test

A second line is earned by exactly three things:

1. **A consequence the label cannot carry.** What the row also touches, what it
   pointedly does not touch, that it cannot be taken back. *"History only —
   files are left as they are."* *"Puts the request in the composer; you send
   it."* — that second one is the whole point of the row: it says the action
   does **not** do the thing it names, and without it the click is a surprise.
2. **A fact that varies.** A path, a count, an endpoint, a branch, the reason a
   row is refused. This is data wearing a hint's clothes. It differs per row, so
   it cannot be learned once and carried away, and a tooltip that must be hunted
   for one row at a time is worse than a column.
3. **A name that carries no meaning.** `GPT-5.6-Luna` is a codename; "Fast and
   affordable agentic coding model" is the only thing in that row a person can
   act on. The model menu keeps every one of its descriptions for this reason,
   and loses the one under **Refresh models**, whose label is already the
   sentence.

Everything else goes on hover, as `title`.

Effort levels use that hover explanation even when every choice has a distinct
description: Low and High already name the distinction. Runtime-defined modes
retain their comparison column: a mode name alone may not explain its consequences.
Ordinary boolean options keep their explanation on hover too; a refused
switch still shows its reason. A switch labelled only with its option identifier
(including a namespace-qualified identifier) keeps its description visible,
because the machine name does not explain the setting. Models and custom codenames retain a complete,
distinct comparison column.

For plugin tools, the short manifest title is the name to scan. Capabilities
keeps the owning plugin on the second line and the full description on hover;
the plugin's own page shows that description as a wrapping second line.
**Tool names** switches that label to the technical name while keeping the
sentence below it. The page reads these from the plugin metadata; it does not translate long descriptions into labels.

When a fact is identical across every row in a group, say it once in a group
note. Keep the fact on each row only when it varies between those rows.

### What fails the test

**Restating the verb.** *Open workspace — "Make this the folder the app works
in."* The label said that. The line is a translation of English into English.

**Describing a destination.** *Trajectory. Agents. Activity.* A view is one
click away and one click back, so guessing wrong costs nothing — and discovery by
doing beats discovery by reading. Reserve the visible line for rows where being
wrong is expensive.

**Advertising a shortcut.** *Attach images… — "Or paste, or drop them here."* A
true and useful fact that is not about this row: it names two other routes to
the same place. It cannot change whether you click, so it does not need to be
read before you do.

**The same sentence N times.** Three agents in a hand-off list, each with an
identical *"Starts a new conversation there with what happened here."* If the
line is the same for every row in a group it is not a property of the rows — it
belongs to the group, as one `MenuNote` under the label. N copies are N times the
height and one sentence of information.

Read this down to a *pair*, because in a picker it is sharper there. Claude Code
sends the byte-identical *"Opus 5 with 1M context · Best for everyday, complex
tasks"* for both **Default (recommended)** and **Opus (1M context)**. A
description in a picker has one job — telling these rows apart — and a sentence
printed twice cannot do it. It is not even an efficient way to say the two are
the same model: the reader has to compare two grey paragraphs to notice. A
description that is not unique to its row is not a description, and the list is
judged as if it were absent.

**A line only some rows have.** Test 2 says a fact that varies is earned, and
that is true when it varies *across all of them* — a column of paths, a column of
counts, something the eye can compare down the list. It is not true of a field
the data merely happens to carry sometimes. **Start with** listed Codex with its
tagline and Claude and Cursor without one, because only Codex declares the
field: one row two lines tall and two rows one, which reads as a rendering fault
rather than a distinction. A fact that half the rows lack is not a column; it is
a ragged edge, and it belongs on hover until every row can fill it.

**The composer's menus carry no second line at all.** Model, effort, mode,
permissions, More, the agent menu and the worktree row are lists of names, the
way a model picker on a phone is: what a choice means, what a switch does, which
build the list came from and what a hand-off starts all ride on the row's or the
submenu's `title`. A runtime that describes every choice well still gets one
line per row, because the person opening the menu already knows what they came
to pick, and a menu that explains itself on every row has explained nothing. The
lines that stay are not explanations: a refusal (the reason a row is greyed),
"Nothing matches" in a filter, and a model the agent can no longer serve. A
permission level the adapter marks `risk: 'high'` wears a **Risky** chip on its
label line rather than its sentence, and a fact the adapter states about a whole
list (what Manual still runs without asking, or that Workspace write asks before
each edit on a Windows desk whose sandbox is not ready) is one note under it.

**A row that is only waiting says nothing.** A boolean `disabled` shows the
row's `title` as its reason, which is right for a refusal and wrong for a row
greyed because another of the menu's actions is running: the Git pane's More
menu printed all five of its hovers the moment a fetch began, and every agent
under *Installed on this Mac* printed its Add sentence while another was being
added. Such a row is `busy`: out of reach, no line, its title still on hover.
The row that is running already says what is happening ("Adding…",
"Refreshing models…"), and a refusal the row has of its own still shows.

**A refusal the whole group shares is said once.** A refusal is earned — it is
the fact that varies — until every row in the group carries the same one. A
wrapped Team's menus printed *"This Team is wrapped"* under Rename, Run again…
and Stop run…, and under every action on a board card; a stopped Seat's menu
printed *"This Seat is stopped. Open its conversation to read the kept
history."* under six of its seven rows; a model the agent will not change while
it works said so in a note and again under every model. Those rows go in a
`MenuGroup` with that `refusal`: the group opens on the reason as one
`MenuNote`, and its rows are dim with no line. The reason is still each row's —
its hover, and, through the note, its accessible description — so the arrows
still stop on a refused row and a screen reader still says why. A row the reason
does not touch stays outside the group (a wrapped Team's **Open pull request**
leads its menu; a stopped Seat's **Open conversation** sits above the note, and
the group opens on a rule after it so the note does not read as that row's
second line), and a reason only one row has stays on that row. The room composer says a member
refusal once too when every member shares it, in words written for all of them
("No member has a mode setting."). The top bar's More draws the rows a page adds
as data, so it takes the reason as data too: a page's `moreRefusal`
(`extraMoreRefusal` on `TopBar`) puts those rows in the group, which is how a
wrapped Team's board says it once above **Hand out** and **Start with a team**.

### An earned line has to arrive whole

A line that passes the test still fails if it cannot be read. Two of them were
set to `white-space: nowrap` with an ellipsis inside a fixed-width surface, so
the sentence was cut every time: the account menu's *"Local only — nothing syncs
betwe…"* and an agent card's tagline. A consequence delivered as an ellipsis is
not delivered — it costs the height and pays nothing back. The notice strip
above a pane was a third: a broken agent's message was cut before the
instruction that said what to do. The strip now wraps.

So the ellipsis is a fork in the road, not a layout detail, and it has three
ways out rather than two:

1. The line wraps, if it is earned — the design system's own `.hint` sets
   `white-space: normal` for exactly this reason.
2. It goes on hover, if it is not earned.
3. Or, best of the three where it fits: **it stops being a sentence.**

### The shortest earned line is a chip

The account menu is the case. *"Local only — nothing syncs between machines"*
passes test 1 outright — without it, "HarnessDesk" beside an avatar reads as an
account you are signed into — so hover was the wrong answer and wrapping only
made a true sentence take two lines to say one word. What the reader needs is the
word: a **Local** chip beside the name. It cannot be cut, it costs no row height
at all, and it reads at a glance rather than on a second pass. The sentence still
exists — on the row's `title`, and in full on Settings › Account, where there is
room for it.

Before writing a second line, ask whether the fact is really a sentence. A
state, a mode, a kind, a plan, a count — anything that fits in one or two words —
belongs in a chip on the label's own line, where the app already puts "Active",
"Browser sign-in" and an account's plan. A second line is for what genuinely
needs a clause. Truncate names, counts and paths, which the reader can recognise
from a fragment. Never truncate a sentence — and prefer not to write one where a
word will do.

### The exceptions

**A refused row keeps its reason on screen.** A disabled control cannot be
relied on to raise a tooltip at all — pointer events are suppressed, and the
browsers disagree about the rest. The one line that makes a greyed row useful
must not be the line nobody can reach. A refused menu row shows its reason as
the visible second line and keeps it in the title; its label and icon use the
disabled ink. A destructive refused row uses that same disabled ink, not red.
`MenuItem` carries an explicit disabled reason or promotes the row's title to
the hint when the row is disabled.

**Settings are not menus.** A settings page is a reference document, read
deliberately and left; a menu is a list, scanned under time pressure and
dismissed. Rows in Settings keep their descriptions. So do banners, which exist
to explain, and confirmation dialogs, which exist to make you stop.

**A destination whose name the app invented.** Where a view's label is a word
this app coined rather than one the reader brought with them, the gloss is
doing the work of a name — that is test 3, not an exception to it.

**A plugin's words are not ours to trim.** The context providers under the
paperclip carry a `chip.description` written by whichever plugin contributed
them. Those pass test 2 by construction — they vary per plugin, and the label is
that plugin's own word — so they stay on screen. The rule governs the rows this
app writes.

### Where the string goes

Both slots take the same string; only the timing differs. `hint` renders,
`title` waits to be asked. Moving a line to hover throws nothing away, and the
sentence usually keeps earning its keep in more than one place. For example,
view definitions registered via `registerView` in
`packages/ui/src/panels/builtins.tsx` (queried via `summonable()` in
`packages/ui/src/panels/views.tsx`) hand one sentence (`hint`) to
consumers across surfaces: the dock's tabs, ⌘K keyword search scoring, and
view menus. One string, one edit, multiple surfaces.

Two of this app's row vocabularies are involved:

- `MenuItem` in `packages/ui/src/design/patterns/Menu.tsx` takes `hint` and `title`
  as separate props. `MenuToggle` takes `hint` (and populates `title` from
  `disabled` when given a refusal string).
- Older popover rows in `Conversation.tsx` and `Composer.tsx` build the same
  shape by hand: a `title` on the `<button>`, and an `optionHint` element under
  the label only when one is earned.

### The pass of 2026-11-25

Every composer menu, in every runtime, became names only. Choice descriptions,
switch descriptions, preset descriptions, the note over the model list, the
build line at its foot, the route consequence and endpoint, the agent row's
attachments, the hand-off sentence and the armed worktree's origin all went to
hover. "Manage models…" moved down beside "Refresh models", so the foot of the
model menu is its upkeep and the top is the models.

### The pass of 2026-08-29

Fifteen visible lines went to hover, one became a chip, one became a count, and
one group of three collapsed to a single note. Nothing was deleted — every
sentence remains either as an earned visible hint or on the row's `title`.

The last five rows below were not edited one at a time. They were what the rule
did once it was written down as a predicate that the renderer applied to every
select; the pass of 2026-11-25 below retired that predicate.

| Row | Was | Now |
| --- | --- | --- |
| Trajectory · Agents · Activity | three hints | hover — one click there, one click back |
| Open workspace | hint | hover — the label already said it |
| New worktree… (project menu, sidebar) | hint | hover — "worktree" is git's word, not ours |
| History | hint | hover — a destination |
| Refresh models | hint | hover — the label is the sentence |
| Attach images… | hint | hover — a shortcut, not a consequence |
| This chat: X (was Reply here with X) | hint | hover — the check mark already says it |
| Bring this chat’s work to X… (×N, was Continue in a new chat with) | N identical hints | one `MenuNote` over the group |
| Add (×N, Installed on this Mac) | what Add changes, nowhere | a draft: one `MenuNote` over the group, nothing installed. A conversation: no Add rows — the installed agents sit under their own `MenuLabel` inside **Start fresh with** and **Bring this chat’s work to**, and choosing one adds it on the way (hover says so) |
| Agent taglines (Start with) | hint on the one agent that had one | hover — a line only some rows have is a ragged edge, not a column |
| Runtime tagline (Settings › Runtimes card) | truncated line | hover — a definition of a runtime you already installed; still shown in full in Add a runtime, first run and sign-in |
| HarnessDesk, in the account menu | truncated line | a **Local** chip — earned, but a word, not a sentence; the clause is on `title` and on Settings › Account |
| Two entries of one agent in the desk survey | two identical rows | the second wears the name it was registered under; “Use this agent” stops being a coin toss |
| Auto-compact · Output style · Reasoning effort (Claude Code) | a hint on the one or two rows that had one | hover — the same ragged edge, now caught by the renderer rather than by hand |
| Mode (Codex) | a hint on *Plan* and none on *Default* | hover — likewise |
| Manage models… | hint | hover — the label already said it |
| Collapse all | hint | the count became the row's `value`; the sentence went to hover |
| Model descriptions (Claude Code) | six hints, two of them identical | hover — *Default (recommended)* and *Opus (1M context)* carried the same sentence, so the column could not tell its own rows apart |

What stayed, and why:

| Row | Why it keeps its line |
| --- | --- |
| Remember this conversation | The scope is invisible: it changes *other* conversations. |
| Compact now | Older turns are replaced by a summary, and not put back. |
| Undo the last turn | Files on disk are **not** reverted. The strongest line in the app. |
| New session (other folder) | Silently switches the workspace first. |
| Unavailable agent (Start with) | The failure is a consequence: the label names the state and the visible hint says selecting it shows the fix. |
| Copy path · route endpoints · branch ages | Data, not prose. |
| Move down (at the end) | Drops the project back into automatic order. |
| Model descriptions (Codex) | The labels are codenames, and the six sentences are six. |
| Manual note under the permission modes (Claude Code) | A consequence the label cannot carry: *Manual* reads as "asks for everything", and read-only commands still run without asking. One `MenuNote` for the group, from the adapter. |
| Ask the agent to revert / cherry-pick | Drafts a message; does not do the thing. |
| Open links in Browser pane · Persist sessions | Each says what the *off* state does. |
| Clear browsing data | Names its blast radius: this pane, not your browser. |
| Every disabled row's reason | A tooltip on a disabled control is unreachable. |

## Shapes say what a mark is

Three shapes, and each one means something wherever it appears:

| Shape | What it is | Examples |
| --- | --- | --- |
| Face | Someone: an agent at work, a runtime or a person | A sender in the chat, a member in a Team's popover, a runtime, session or member card, your seat, a name inside a sentence |
| Ring | An account | The seat's account mark, the seat menu's account marks, an account card |
| Square | A thing or a category | A plugin, a skill, a file, a section |

The short form is *round is someone, square is a thing*. A face takes its
corner from `--hd-face-radius` and never from the tile it sits in. It is round
and filled by default, and a person can make every face square in
Settings › Appearance › Faces (`body[data-hd-faces='square']`). Draw a face with
`IconTile shape="face"` or `Face`, and an agent named inside a sentence with
`MemberName`. A face drawn as a bare `square` tile would be the one face that
ignores the setting. The ring and the square do not move with Faces. An
account is a hollow ring (`AccountMark`, or `IconTile shape="round"` with a
`tint`): its colour on the edge, the agent's mark inside and no plate, so the
seat's account beside your filled face never reads as a second face. A thing
stays square whichever is chosen.

A mark before a name in a list of Team work (a Team's seats, a board card's
holder, a step's agents) is not a face: it says which agent, once, at 16px with
no tile behind it, so the Faces setting does not reach it. A job nobody holds
says **Unassigned**, with no mark and no empty outline, and a finished job with
no recoverable completer shows only a quiet dash.

A tinted face is filled with its tint's ink and uses the accent foreground for
its mark or initials. A tinted ring is hollow, its edge in the tint and its
mark in the tint's ink. A tinted square keeps the soft tint wash.

A maker's mark (`BrandMark`, and `RuntimeMark` and `ModelMark` through it) is
drawn in its maker's own colours wherever lobe-icons has a colour file, because a
logo is recognised by its colour before its shape. Each such mark also carries
its one-colour drawing on `currentColor`, and that drawing shows instead on an
identity's own ground: any element with `data-tint` or `data-color` (a tinted
face or ring, a listing's colour tile) or `data-off` (a signed-out seat). The
tint carries the meaning there, and two colours in one disc fight. The switch is
one rule in `styles/app.css`, so a new face gets it without a prop. A maker with
no colour file is drawn in ink everywhere. A colour file that is not drawn for a
page is corrected in `COLOUR_FIXES` (Codex's app-icon square, Kimi's white K),
and each fix is tested to still find what it removes.

A new surface cannot draw someone in a fixed corner without a test failing.
`IconTile`, `DetailMark`, `AvatarStack`, `Face`, `AccountMark` and a notice’s
face each declare what they drew with `data-shape` (`face`, `round`, `square`), and two tests read
the result:

- `design/faces.census.test.ts` reads the source of every screen and refuses an
  agent's mark (`BrandMark`, `RuntimeMark`, `AgentIcon`) in an `IconTile` or
  `DetailMark` that is not a `face`, an `AvatarStack` that is not, and a tile
  or detail mark whose shape is decided at run time (its mark may arrive as a prop, so it has to be named). It
  reaches the screens a page cannot mount, such as the Agents panel's rows. A
  tile on its exception list is a claim that it is not someone, or that another
  test pins its shape, with the reason beside it; the entry also counts the tiles
  it excuses, so a second one in the same file is a finding until it is named.
- `e2e/ui-system/faces.spec.ts` ("rule: faces") measures the mounted screens
  under each Faces setting: every declared face computes `--hd-face-radius` and
  is filled solid (a notice's face keeps its tone's translucent wash, and is held
  to the wash its tone paints: not opaque, not faint, not gone), every tile that
  holds an agent's mark is a face, an account's ring or a named exception, and
  each surface it lists (the rail, the chat, a notice, a board holder, the
  Activity rows, a channel, your seat and profile, side by side, an avatar
  stack) is present as a face.

Draw a new face with one of those primitives. If it needs its own markup, it
declares `data-shape="face"` and takes `--hd-face-radius`, and the surface goes
in the spec's list.

## The Team composer tail

Short live activity and a notice about what sending does sit in one tinted
strip above the Team composer. `ComposerTail` (in the notices family, beside
`ComposerNoticeStack`) gives those lines the muted ground, rounded outside
corners, smaller secondary text, and joined edges when both are present. The
conversation composer has queued notices and actionable alerts rather than
this live-and-room-state pair, so it keeps its own notice stack.

## Motion

Motion says where a thing came from and where it went, and nothing else. It is
tokens, like type and space, and `design-audit` counts a time written out in a
transition, an animation or a Tailwind utility (`rawDuration`), so a surface
cannot pick its own clock.

| token | value | what it times |
| --- | --- | --- |
| `--hd-duration-fast` | 100ms | a change the finger caused: a hover, a press, a colour. Tailwind's bare `transition-*` utilities default to it |
| `--hd-duration-enter` | 180ms | something arriving: a menu, a dialog, a fold's body |
| `--hd-duration-exit` | 120ms | the same thing leaving — quicker, because nobody waits to watch a menu close |
| `--hd-duration` / `-slow` | 200 / 300ms | a surface resizing, or crossing the window; rare |
| `--hd-duration-pulse` / `-sweep` / `-cadence` | 1.6s / 1.8s / 1s | the only loops: a live dot, the sweep over words still being written, the stepped working line |

Three curves, one per direction of travel: `--hd-ease` for a state changing in
place, `--hd-ease-out` for an arrival (fast off the mark, settling), and
`--hd-ease-in` for a departure (accelerating away). An arriving surface grows
from `--hd-motion-scale` (0.97) toward its trigger, or rises
`--hd-motion-rise` into place; small on purpose, a hint of direction rather
than a flourish.

Overlays do not choose any of this. `design/ui/motion.ts` holds it once:
`floatingMotion` for anything anchored to a trigger (menus, popovers, selects,
tooltips, hover cards), `modalMotion` and `scrimMotion` for a dialog, and
`revealMotion` for a block that appears in place when something opens, such as
a turn's work fold. They are transitions from Base UI's `data-starting-style`
and `data-ending-style`, never keyframe animations keyed on them: the starting
attribute is gone a frame later and an animation declared on it goes with it,
which is how every menu in the app used to cut in rather than arrive.

`prefers-reduced-motion` takes every duration to an instant in `app.css`; the
tokens need no reduced variant of their own.

## A page: sections and summaries

A page is a head and a column of sections, and a section is a label over one
card. That was always the intent; what the pages had instead was a
`SectionHead`, a free `Note` and a `Rows` card stacked by hand, each with its
own margin and nothing owning the space between them. On the Agent page the
label "Ceiling" sat 18px under the card above it and 20px over its own, so it
named neither, and eight labels each over a card of one row read as a column of
floating grey words.

**`Section` owns the rhythm.** `<Section title description action>` renders
`<section aria-label={title}>`, its label a `GroupLabel`, and spaces itself:

| between | space | why |
| --- | --- | --- |
| the label and its card | 8px (`--hd-space-2`) | the label belongs to the card under it |
| one section and the next | 32px (`--hd-space-8`) | four times the label's gap, so no label is ever nearer the card above it |
| the page head and the first section | 32px | the head's 24px collapses into the section's own margin, so the first gap is every gap |
| things inside one section | 8px | a card's or a note's own margin is dropped; a lone button keeps its width |

The label sits on its card: an action beside it (the `sectionAction` slot, a
small `outline` button) grows the head upward, so every label on a page is the
same 8px above what it names — a `SectionHead`'s too, which used to stand
centred in a 26px box 13px above its card. A screen composing sections writes no margin of
its own. A `SectionHead` on a page keeps the same 32px — including one that
opens a `<section>` wrapper, which used to lose its margin to `:first-child`
and start 6px under the card before it — so a page half converted still reads
as one page. A dialog keeps its tighter step.

**Every Settings page uses this same section step.** Page-level `Section`s and
`SectionHead`s sit 32px after the preceding block, including headings wrapped
by a section container; a sub-group inside a section uses the smaller 24px
step. The Settings frame contract checks every Settings page so a wrapper or a
first-child reset cannot make one page drift from the rest.

**The description is one sentence.** It says what the section is, muted,
directly under the label, on its own full-width row even when it would fit
beside the heading. A paragraph of how it works is not a description:
Project, Permissions and Triggers each opened every section with two or three
lines of it under the page's own blurb, and the one warning that mattered read
like the four around it.

**Several facts about one thing are one card.** `SummaryList` is the key/value
inspector drawn as a settings card — the `Rows` ground, edge and hairline — with
a key column, a value that wraps as a sentence (`kind="path"` gives up its
middle, `numeric` right-aligns tabular figures), an optional one-line `note`
under the value, and an optional small action at the row's end. Once any row has
an action every row stands as tall as one, so the card keeps one row height;
narrow, each key rises over its value and the action keeps the end. An account's
sign-in, plan, credential and default are one card; so should be an Agent's
file, ceiling, skills, servers and brief.

**A rail's facts can be icon rows.** `SummaryList keys="icon"` draws each key
as its `SummaryItem icon` in a 16px column, the name kept for a screen reader
and on hover, so a rail reads as a column of values: the session rail's agent,
ceiling, folder and branch, and a Team's Run. A fact the card's head already
says (a conversation's context fill, a Run's state) is no row, and a fact
nothing measured (a Run's elapsed time, its seat cost) is no row either —
never a guess and never "Not recorded" in a value column; a Run's timeline
still says "Time not recorded" for a step it did not time. A fact that needs
its name at all ("Requested ceiling", "No progress") stays in a keyed list —
the Run's record details keep their keys.
A value that is a name — a folder, a branch, an Agent, a Flow — is an
`InlineName`: one line, cut at its end, whole on hover.

**A rail's running things are one line each.** `ToolRow` is the row: a mark, a
name, one short reading, one small action, and whatever else there is to read
behind the row itself. The name truncates and is whole on hover, and wraps once
the row is open; the reading, the action and the chevron keep their columns, so
rows in different cards end on the same edges. A reading is its largest unit
("14h", with "14h 45m" on hover). A log, a command or a list of finished work
never stands open on its own. Every row of a rail card is `--hd-panel-row-h`
tall, in a conversation, a Team and Lead alike, and a card holds rows, never a
bordered list inside its own border. A command in a row folds between its words
(`CodeText wrap="words"`), so a flag is never parted from its dashes.

**A page earns the rail by registering one.** A destination page has no work
subject, so the shell draws a rail column for it only when the page registers
details under its own owner (`useWorkDetails('destination:<kind>', …)`) and puts
`PageRailToggle` in its bar — only under `PageRailHost`, which the Workbench
provides, so a page mounted outside the shell shows no toggle with nothing to
toggle; the open state is kept per page and, like the
session rail, stands open until closed. The Lead page is the first: Goal, Plan,
Workers and Spend, in the same `ToolSection` cards the session rail uses.

**A status is a word, not a pill.** A state, a plan or a kind on a row's label
line, at a panel row's or a list row's end, as a fact's value, as a section's
value or in an account head reads as a word: those slots provide `ChipLook`
`quiet`, and a `Chip` there draws its ink alone. A word that judges nothing —
Default, Pro, Revoked, Your branch — is in fact ink, and so is the word of a
ready state, whose dot already says it is all right; only a tone that is data
(running, needs you, failed, done) keeps its colour. An explicit `variant`
wins over the slot, and a `tint` keeps its pill, because an identity is not a
status. A chip in a screen's own body opts in with `variant="quiet"`; the
Team overview, the Lead page and the Flow step rows do.

**A wrapped control lands by what it is.** When a row is too narrow for its
control beside the title, the control drops under it. A compact control — a
switch, a button, a chip, a select, a `RowValue numeric` amount — keeps the
row's end, in a plain `Row`
exactly as in a `RowButton`, whose control travels with a chevron that cannot
leave the end. A text answer (`RowValue`) takes its whole line and starts
where the title starts: pushed to the end, a sentence narrower than the row
began at whatever indent its length left. The row reads which from the
control, so no caller has to remember.

**A canvas can have a page measure.** The canvas keeps its dense outer inset;
when its content is a page of cards and lists, `Page` can centre those blocks
at the reading or wide measure inside that canvas. The blocks keep the same
page gutter and maximum width as other pages.

**Groups inside a section are sub-heads.** A `SectionHead` among a `Section`'s
children sits 24px under the card above and 8px over its own — a step between
the 8px of a label and the 32px of a section — so Permissions' twelve runtimes
read as groups of Approvals, and a project's flows as its own, yours and the
built-in ones, each under one label instead of a chip on every row.

**The outline is real.** A page's title and a detail page's title are h1s;
every section label, `Section` or `SectionHead`, is an h2, and a sub-head
inside a `Section` is an h3. A detail head's
owner is either text — a place, a path — that gives way at its end, or a mark
such as a status chip that stays whole while the name wraps.

## Shared layout rhythm

### Section headings with controls

`SectionHead` and a titled `Section` give the heading text room to shrink and
truncate with an ellipsis. Their controls wrap onto a second row when the
heading and controls cannot share one. A heading's text box never runs under a
control.

### Page and panel stacks

Adjacent blocks in page bodies and panels use `--hd-card-gap` (12px). A field
that filters a list sits one stack gap above that list. Two bordered or filled
blocks keep at least one stack gap between them unless they are nested inside
one grouped surface. The 12px stack rule replaces the earlier 8px page
label-to-content and child-to-child entries in the page rhythm table above;
the 32px space between page sections remains.

## Surfaces: Cards and Sheet

The app draws its groups one way by default and offers a second as a
foundation, so every screen gets both without a screen naming either.

**Cards** is the default (`tokens.css`). A group of settings rows, a section of
the right panel and an object on a page (an account, a plan, a Seat) are each
one card: the main ground, the strong hairline, the 12px corner. Labels in the
main column and in Settings sit on the same 40px edge. The left column keeps
its plate; its search field is framed, not filled.

**Sheet** (`tokens.sheet.css`, `body[data-hd-surface='sheet']`) lays the same
groups flat. Rows stand on the page's text edge with a hairline between them
and no box; right-panel sections are split by one hairline instead of being
spaced as cards; the left column takes the page's ground and only its edge
hairline separates it. An object stays boxed — `Card`'s default and its
`plate` (the files card under an answer, a transcript item, a timeline step):
it is a thing on a page, not a group of rows.

The overlay only redefines the `--hd-card-*`, `--hd-panel-card-*`,
`--hd-sidebar-plate`, `--hd-sidebar-edge` and `--hd-left-search-*` tokens. A
border Sheet removes stays transparent rather than gone, so every inset the
frame contract measures is the same in both. Everything both share — the left
row, group labels, the page head, the composer, menus, dialogs — is not named
there and cannot drift. Settings › Appearance › Surface writes the
preference; the preview's `surface` dial and the frame wall's `?surface=`
parameter show either.

A rail section head puts its chevron after the label, in fact ink. Open has no
fill; only hover fills the head.
The hover plate of a rail head, a card's own fold ("Details") and a small
list row in a card (`ListRows surface="panel"`) spans the whole row and
stands 4px inside the card's border, so the words keep 8px of air on both
sides and stay on the 12px row edge: lighting a row never moves it, never
paints the card's edge, and is never shorter than the row. When a closed
fold ends the card, the same 4px separates its fill from the bottom edge.
A trailing icon
button there (`edge="end"`, `triggerEdge="end"`) pulls its glyph onto the
same edge as the words, so the plate's air is even at both ends.

## The rules

The UI consistency programme (#831) decided nine rules. Each used to be
enforced only by reading, by a unit test of one component, or by an audit
category that counts a declaration in source — none of which fails when a
component edit changes what the browser actually renders. `e2e/ui-system/
rules.spec.ts` asks the running catalogue and `/preview.html`'s real screens
these nine questions directly, in every theme and interface, and mutates the
page under test to prove each check is not vacuous. Where the rendered app
disagreed with a rule, the app was fixed, or the rule was scoped where the
difference is a deliberate interface choice; the sections below say which.

### Names

Every element wearing a name role — `Text role=…` (`design/patterns/
Settings.tsx`), which a page's name (`PageName`) and `SectionHead` both
draw through — computes one of the pairs the
"Named text roles" table above states: wordmark and page at 20/600, section at
16/600, subject and member at 14/500, row at 13/500, navigation and
muted at 13/400. Section is the one name role at 16px; section, wordmark and
page are the name roles in semibold. A content name uses the member role,
including chat senders and inline roster status names. The dashboard
readouts `Text` also draws (`meta`, `figure`, `metric`, `value`, `prose`) are
not names and sit outside the rule; `figure`/`metric` are deliberately
semibold.

Enforced by `rules.spec.ts` ("rule: names"), reading every `Text` role and
`data-slot="page-title"` across mounted screens against that role's pair. It
also checks every visible h1-h4 and `*-title` slot outside `Text` against the
same pairs, without guessing a role from the tag or slot. A readout is
declared, never read off its text: `ChartTitle`'s `figure` marks itself
`data-figure` and is left to its own role, while a title that merely reads as
a number is still a name. The preview harness marks its own caption with
`data-preview-caption` so it is excluded too. Findings include text, tag,
slot, computed size and weight. A mutation catches an injected 16/500 h3 and
proves the marked caption is ignored.

The small `ListRow` title uses the navigation pair (13/400), including when
selected; selection is shown by the row's fill. Its default title remains the
subject pair (14/500). The title declares which (`data-role`), and the rule
reads it against that pair exactly. The Dashboard's band heads are `section` (16/600),
drawn through `SectionHead`'s heading level (#1122).

The owner's 1A decision on 2026-10-03 keeps list navigation and the Team
members popover's rows at 13/400. The heavier rail variant proposed in #1220 is
not planned; a member named in the popover follows its navigation role.

### Group labels

`GroupLabel`'s computed `text-transform` is never `uppercase`, in every
group-label role — see "One title, one group label" above, where the design
audit's `uppercaseLabel` already refuses the capitals in source. Its weight is
the shared label weight, `--hd-label-weight`: medium in Desk and Studio.
Studio varies the air above a rail's group, on purpose. Size, ink and case are the same in both. Quiet sidebar bands
(Pinned, Projects and Other projects) use muted ink, and so does a group
inside a right-panel card (`ToolGroup`: "Needs you · 1", "Rules"), which is
the same quiet band one level down: the card's own label keeps secondary ink
above it and the rows' names the foreground below it, so the group reads as a
label of its rows and not as one more row. Other group labels keep
secondary ink. `GroupLabel ink="muted"` and `NavigationGroupHeader labelInk="muted"`
carry that choice without changing the label’s inset.

Enforced by `rules.spec.ts` ("rule: group labels"), which asserts the
rendered result in both interfaces and both themes, with a mutation each for
capitals and for a heavier weight.

### Sidebar trailing rail

In the production `SessionTree`, trailing state marks mean attention or an
error: **Needs you**, a failure or a missing folder; Team and Seat rows also show **New**. Working conversations
show a spinner, after attention and errors in priority. A working Team spins
only while collapsed; its expanded Seats carry their own activity. Activity
words stay on hover,
along with branch, worktree and pin facts. `LeftColumnRow` uses a compact
mark that yields to the hover action without folding a full state label.

The generic sidebar specimens also exercise full state labels and nested
rows. In those specimens, the trailing rail is inset from the sidebar edge.
`--hd-sidebar-end-rail`
places a trailing target’s right edge; `--hd-sidebar-end-column` places its
ink centre. The visible rail is the session dot's right edge, inside that
target; a whole state label ends there, one target left of any adjacent marks.
Sidebar states opt into `Chip variant="quiet"`: the same tone and type, with
no background, border or horizontal padding. The text itself ends on the rail.
A label uses its actual width at rest. Its title consumes the remaining
space, without a faded label or a reservation for hidden actions.

In those specimens, on hover, focus or an open menu, the label folds to a dot
and the actions take the rail. Marks step left by the action count. The title never loses space
in that exchange. Counts beside state labels yield when the row is 200px wide
or narrower; the query measures the row, including a nested row, rather than
the window. A room’s header and its members each own their hover surface.


### Sidebar hierarchy

The production tree uses `LeftColumnRow`: a 34px row pitch
(`--hd-sidebar-row-pitch`) around a centred 32px highlight
(`--hd-sidebar-highlight-h`), leaving a 2px gap. About 20px of air above
group headers comes from `--hd-sidebar-group-space`, adjusted for the line's
position inside its row. State stays on its row as a compact attention or
error mark, followed in priority by a working spinner. Activity words stay on hover.

Pinned is one plain section for loose conversations, with its heading,
separator and uncapped rows. Every active Team, and each finished Team until
it is wrapped, has a row in its project beside the loose conversations.
The disclosure after its name reveals Seats one step in: their runtime icons
start at the Team label, while all trailing marks retain the parent rail.
The selected Team and the Team owning an open Seat start expanded.
A working Seat shows its claimed card number, when present, and a spinner;
the small running ring ends on the trailing guide inside the unchanged mark slot.
An idle Seat has no mark. Seats do not count toward the project cap.
A finished Team keeps the attention dot, labelled **Ready to wrap**. Team
members do not also appear as loose rows. Wrapped Teams live on the Teams page.
Agents and Plugins keep catalogue counts on their pages; a sidebar count
is earned by attention, not by the size of a catalogue.

A project normally shows five rows, counting Teams and loose conversations
together. The selected row, running work, unread replies and conversations
waiting for you stay visible even when they take more than five rows.
**Show more** expands the list and **Show less** folds it again. Expansion stays
local to the UI session and is preserved when selection changes.

Project headers have no folder icon: their names use 14px secondary ink.
The fold chevron follows the name, visible when folded or on hover or keyboard
focus; Team rows use the same fold chevron after their name, with no leading
gutter, and its own control folds Seats without opening the Team. The end
actions appear on hover or focus. Folding leaves only the
header. The footer is a transparent 48px row with a full-width hairline and
no identity pill; readiness and usage are read in the account menu.
The sidebar catalogue and `preview.html?sidebar-structure` mount the same
production tree, including nested Seat rows. Guide lines and full state-label
folding belong to the generic sidebar specimens.

### Destination rows

A navigation row is at least `--hd-nav-h` tall wherever it appears, and
every row of one kind stands at one height. There are three kinds:

- the sidebar's session row (`components/SessionTree.tsx`);
- the settings and usage rail row (`LeftColumnRow`, `design/patterns/LeftColumn.tsx`);
- a dropdown menu item (`design/ui/dropdown-menu.tsx`).

The sidebar and settings/usage rails share `LeftColumnRow` and its 32px button,
in both interfaces. The sidebar centres it in the 34px pitch described above;
Settings navigation keeps its own 32px row measure. The popup's
canonical one-line menu item keeps its own 30px box. `--hd-nav-h` is the
generic navigation floor, not the production sidebar's pitch or highlight
height. Production conversation rows stay on one line; comfortable density
does not add a preview or a state chip below the title.

Enforced by `rules.spec.ts` ("rule: destination rows"), on every visible row
of every kind, in both themes and interfaces, with the menu checked against
its own height. Mutations cover a row shrunk
under the floor and one row taller than its siblings.

### Fields

A default-size text field (`Input`, and `Search`'s inner input) is 30px tall
at 14px — matching the programme's own number — **including** inside
`[data-hd-density="comfortable"]` (the settings and usage windows) under
Desk: the universal `[data-hd-density="comfortable"]` block only restates
`--hd-control-h` ("Controls and buttons" above), never `--hd-btn-h` or
`--hd-field-h`. `design/foundation/tokens.css`'s own comment records the regression
that happens when it does — every labelled control in the settings and
usage windows quietly dropped to 26px, because a derived token like
`--hd-field-h: var(--hd-btn-h)` freezes to a number where it is declared,
so restating `--hd-btn-h` in the wrong scope silently moved every consumer
that had already frozen a copy of it. Only inside
`body[data-hd-interface="studio"] [data-hd-density="comfortable"]` does
`--hd-field-h` become `--hd-control-h-lg`, 36px — a second, intentional
density rung, not a second field system, checked as its own number rather
than excluded. `Search`'s `compact` size (the sidebar's own filter) is a
third, deliberate rung of the same pattern — 24px tall, at the same 14px —
not a second Search: every filter field in the app renders through the one
`Search` component.

Enforced by `rules.spec.ts` ("rule: fields"), which asserts 30px/14px
everywhere except Studio's comfortable scope, 36px/14px inside it, that the
compact and default rungs agree on font size, and that every input whose
placeholder reads as a filter sits under `[data-slot="search"]`.

### Selection

A chosen row keeps its resting neighbour's weight and gains a fill the
neighbour lacks — never the other way round; see "Weight" above ("Selection
is marked by a filled pill and a check, never by making one row heavier than
its neighbours"). `visual-contracts.spec.ts`'s "every chosen row, destination
and option is filled, and none changes weight" test already proves this,
pairwise, on the `view=propagation` catalogue rig. `rules.spec.ts` ("rule:
selection") does not repeat that comparison; it wraps the identical read in
a checker function and mutates the page (`page.addStyleTag`, removing a
chosen row's fill) to prove the check is not vacuous, which the existing
spec does not do. A second check reads two real destinations `/preview.html`
selects by default — the sidebar's active session row and the settings
rail's current page — against an unselected sibling of the same kind, in
every theme and interface: the catalogue rig proves the contract in the
abstract, this proves it on the app.

### Tertiary ink

The tertiary label tier clears 4.5:1, rendered, on the page, card, plate,
popover and sidebar grounds — the same bar "Ink levels" above sets, and the
same three-tier separation that section measures at the token level.
`tokens.contrast.test.ts` covers the tokens on `--hd-background`, `--hd-card`,
`--hd-sidebar` and `--hd-popover`; `rules.spec.ts` ("rule: tertiary ink")
mounts a real `Text role="meta"` on each real ground — the real `Card`
component for the card ground, and, since a plate has no bare ground of its
own to mount into any more than a popover or the sidebar do, the raw
`--hd-card-fill` token applied directly for the plate — and measures what
the browser actually composites, including the plate ground
`tokens.contrast.test.ts` does not cover. Holds today, measured in every
theme and interface, and the checker now asserts all five grounds were
actually read: an earlier version of the walk started at the ground
container and climbed *up* looking for a background, which finds the page's
own ground behind the card rather than the card's, since the card's painted
background is a child of that container, not an ancestor of it — a bug that
had the card ground silently reporting the page's contrast as its own.

### Focus ring

Keyboard focus marks the control, and no wrapper repeats the indicator.
A button uses the document outline: 2px solid with 2px clearance at Desk,
3px solid with no clearance at Studio (`--hd-ring-width` and
`--hd-ring-offset`). Pointer focus stays quiet, including focus returned
from a menu or dialog; Escape preserves that input mode, while Tab, list
navigation and keyboard activation enable the keyboard indicator.

A field locates its caret with a border in `--hd-ring`, for pointer and
keyboard use, without an offset outline or added shadow. Its normal
`--hd-input-shadow` elevation stays in place. The command palette's only,
always-focused field uses its caret alone. The composer's own
`--hd-composer-ring` remains a separate contract.

`surface-focus.spec.ts` proves that popup surfaces draw no ring of their
own. `rules.spec.ts` ("rule: focus ring") checks the button outline and
field border against their resting states on a fixture nested two wrappers
deep. Positive controls remove the field's focus border and add a wrapper's
`:focus-within` outline, proving both a missing cue and a repeated cue are
caught. `focus-ring.spec.ts` checks pointer and keyboard paths through the
sidebar, menus, dialogs and palette, and fields in both themes and interfaces.

### Monospace

Only a code-role element computes the monospace family — see "The code face"
above. `rules.spec.ts` ("rule: monospace") scopes the rendered check to
`[data-slot="text"][data-role]`, the closed set every name and label in the
app passes through, rather than the whole DOM: a DOM-wide scan would have to
know every legitimate monospace surface (a terminal's screen buffer, a
diff's line numbers) to avoid false positives, where the named-role set is
exhaustive by construction. A positive control on the code catalogue
(`view=code`) confirms real code elements do compute the family, so the
probe is proven meaningful. Holds today.

### Health takes no tone

A reading that says nothing is wrong is not painted the success colour —
`Chip`'s own doc comment already says this ("A default or normal state is
`neutral` or has no chip at all… Colour on every row is noise that hides the
one row that needs someone"); this rule extends it to `Progress` and `Text`
readings generally. `rules.spec.ts` ("rule: health takes no tone") looks for
the app's own words for a resting, nothing-to-report state — "Healthy",
"Armed", "On", "Loaded" — rendered in the resolved `--hd-success-ink`, or
sitting on a fill of `--hd-success-dim`/`--hd-success`. A verdict or a
recorded fact — "Open", "Merged", "Passed", a `+120` diff count — is not
this rule's target and was left out of the word list on purpose: those name
what happened, not a normal condition that persists until something changes.

Widening past "Healthy" alone found three more, all fixed the same way —
the resting half of a pair goes untoned, the half that means something is
wrong keeps its own:

- `lib/provenance.ts`'s `captureWords`: a healthy capture read "Healthy" in
  the success tone.
- `components/ProjectTriggers.tsx`'s former "Armed" chip read in the
  success tone; the switch now carries Off and Armed, while Changed, Refused
  and Paused retain their exceptional-state chips.
- `components/SkillPage.tsx`'s runtime-reach row: a skill a runtime reaches
  read "On" in the success tone; "Off" already had none.
- `components/SeatAttachments.tsx`: a loaded attachment read "Loaded" in the
  success tone; "Not loaded" keeps its warning, which is a verdict rather
  than a resting state.

Budget meters follow the same rule (#1061): plenty left is the untoned resting
state, a low budget is warning, and a spent budget is danger. The AgentCard
catalogue shows all three states, and the rule spec checks that a plenty-left
meter remains neutral and does not compute the success colour.

## One notice, one layout

The notice family accepts content: tone, title, optional body, actions,
dismissal, mute and a mark. `Notice` owns the card; `NoticeStatus` owns quiet
status; `NoticeList` and `NoticeRow` own a compact panel and its rows.
Existing Banner and message-host APIs remain compatible while screens migrate.

The standing goal above a conversation's composer follows the same single-line
centre: its goal glyph, objective, budget, status chip and clear control are
centred in the bar. Flex alignment owns that centre, including the icon
wrapper; text roles keep their own token line heights without offsets.

| Part | Contract |
| --- | --- |
| Tile | `IconTile`, 24px, `--hd-radius-md`; tone glyph or the supplied mark. |
| Copy | Title above body, always stacked; a second line is earned, never a default explanation. |
| Actions | Beside the text, centred; below at three or more actions or under about 400px. At most one primary. Label-only actions keep text-button width, including the ghost `icon` kind. |
| Dismiss | Centred for one line; top-right for wrapped copy. Mute uses the existing dismiss menu. |
| Shell | The composer's fill, edge and lift (`--hd-card`, inset `--hd-border-emphasis`, `--hd-composer-shell-shadow`) at the notice's own corner, `--hd-notice-radius`. |
| Padding | Standard: 12px top/right/bottom, 16px left (`--hd-space-3` / `--hd-space-4`). Compact and floating: 8px top/right/bottom, 12px left (`--hd-space-2` / `--hd-space-3`). |

Standard notices read at 14px; compact notices at 13px. The placement host sets
the size, never the content's caller. Composer stacks, sidebar, Inbox and toast
hosts use compact. Only floating toast shells use `--hd-shadow-notice`.
Danger adds a 3px `--hd-danger` bar on the neutral plate and a tinted danger
tile. Other tones colour the tile only. Success uses `--hd-success-dim` and
`--hd-success-ink`: a requested action has completed, such as a Library write
or moving something to the Trash. A default state or a limit working as
designed stays neutral. Empty content draws no shell.

The strip above a pane (`NoticeStrip`) is the slim member of the family: a
20px tile, one message, an inline link for its action, then the pager and the
dismiss pushed to the far edge. It stays one line while the message fits, and
the message takes the width it needs before the row gives any away. A longer
message wraps onto as many lines as it needs and is never cut with an ellipsis.
Wrapped (`data-wrapped`), it follows the table: the tile and the link stay
centred on the copy, and the pager and the dismiss keep the strip's top inset,
together, because they are the strip's own controls rather than the message's.
Over a composer, the strip keeps the same layout in the stack's rounded shape,
and the composer notice beside it (`ComposerNotice`) follows the same rule:
wrapped, its tile and buttons centre on the copy and its dismiss keeps the top
inset, so two bars in one stack never disagree.

An action never sits beside a message narrower than a readable line. Both bar
notices hold the tile, the words and the action in one wrapping row
(`notice-message`), and the words are offered 256px beside the action
(`calc(var(--hd-space-16) * 4)`, about forty characters at 13px). Where the
room beside the action is less, the action takes the line under the words: a
strip's link starting where the words start, because a link reads on from the
sentence; a composer notice's buttons at the right. The room decides, not the
notice's width, because a long action and a strip's pager take that room as
surely as a narrow pane does: a long message with a link and a pager folds in
a 414px pane, while a short one keeps its link beside it at the same width.
The tile hangs in the row's start padding, so it stays centred on the words,
and a notice whose action has folded counts as wrapped: its dismiss and pager
go to the top inset.

## Adding to the app

When adding a control, row or surface to HarnessDesk:

- Chrome is 13px and what is read is 14px. A row, a menu item, a settings line
  and a button label are furniture; the transcript, the composer and an input
  are not. Reach for the side you are on and justify anything else.
- Never add a step. There are seven and each names one thing; a new one is
  either a step you already have or a sign that the thing wants less prominence
  rather than less type — in which case change its ink.
- Never pick a size without its line. Every step names its pair; take the next
  line up when the text wraps, and never a tighter one. A size set on somebody
  else's line is how the 13px step came to have eight of them.
- Set an explicit `line-height` only when the row's height depends on it.
- The code face marks a face, never a size. `.mono` sets `font-family` and
  nothing else, so a row whose title happens to be an identifier stays the size
  of the rows around it.
- Table, list and settings faces centre on the whole row. A ListRow with
  `subtitleLayout="below"` centres its face on the name-and-controls heading;
  its description and metadata span the inner width beneath that heading.
  Other icon leads
  belong on the first text line, not centred against
  the title *and* its description.
- A single line is centred in its container. In a notice, tile, text, actions
  and dismiss share one vertical centre. When copy wraps, the tile stays centred
  on the whole text block, actions sit beside it, and the dismiss follows the
  card's top inset. Three or more actions, or a container below about 400px,
  move the actions below the copy, at the right; a bar notice moves its action
  below whenever the room beside it would leave the words under 256px, a
  strip's inline link at the words' edge. This is rule C, for the card, the
  strip and the composer notice alike, replacing the first-line rule from #1222.
  Measure text by its cap-height glyph box;
  the font's ascent/descent asymmetry is a separate correction.
  Trailing notice buttons use `edge="end"` so the glyph lands on the surface edge.
  Above a composer that edge is the toolbar's trailing inset, shared with Send.
  A window-corner header is measured from its ordinary inset edge after
  subtracting only the extra padding spent on native window controls; an
  additional offset still counts as an alignment finding. The body reference
  follows input and navigation labels before status chips, and compares a
  nested approval code box at its own outer edge. A plain dock label shares Search's leading
  glyph column; a tab with a mark shares the input's text column.
- Write the label so the second line is not needed. A verb and its object beat a
  verb and a paragraph.
- Default to no second line. Add one only when you can name which of the three
  tests it passes; if naming it takes a moment, it fails.
- Put the sentence in `title` rather than dropping it. It costs nothing there,
  and ⌘K may want it as keywords.
- Write a group's sentence once, as a `MenuNote` over the group.
- Count before you ship: a menu where every row has a hint has no hints. If a
  new row's line makes that true, the problem is the rows above it, not the row
  you are adding.
- Check both themes before calling it done: the greys are where a light-mode
  design usually breaks. Watch for opaque hover fills in particular — the
  platform's solid hover equals the raised-control fill in dark mode, so a hover
  painted with it does nothing at night.

### Where a change belongs

One place per kind of change. If a change needs two of these rows, it is two
changes.

| change | canonical source |
| --- | --- |
| Every button and icon-button contract | `packages/ui/src/design/ui/button.tsx` |
| Every Settings row/group/page contract | `packages/ui/src/design/patterns/Settings.tsx` and its CSS module |
| All density, spacing, typography, radius, focus, and semantic colours | `packages/ui/src/design/foundation/tokens.css` |
| Generic dialog mechanics and focus/portal behaviour | `packages/ui/src/design/ui/dialog.tsx` |
| Modal, confirmation and lightbox policy | `packages/ui/src/design/patterns/ModalDialog.tsx`, `ConfirmDialog.tsx` and `Lightbox.tsx` |
| Request cards | `packages/ui/src/design/patterns/ApprovalDialog.tsx` |
| A dialog's form rhythm, legend and choice list | `packages/ui/src/design/patterns/DialogForm.tsx` and its CSS module |
| Disabled or refused actions and their focusable explanation | `packages/ui/src/design/patterns/RefusedAction.tsx` |
| Menus and popovers | `packages/ui/src/design/patterns/Menu.tsx` and `Popover.tsx`, over `design/ui` |
| CodeMirror and xterm theme integration | `packages/ui/src/design/adapters/` |
| Public imports | `packages/ui/src/design/index.ts` |
| The live component catalogue | `packages/ui/src/design/catalog/` and `packages/ui/src/design/explorer/` |

| The stacking order, and which shadow a surface wears | the `--hd-z-*` and `--hd-shadow-*` ladders in `tokens.css` |
| Mounting a shipped screen outside the app | `packages/ui/src/preview/harness.tsx`, used by both `/preview.html` and the catalogue's surfaces |

### The catalogue shows the screen, not a picture of it

`pnpm design` serves `/design.html`. Foundation, primitives and patterns render
from the production modules, and so do the whole-screen surfaces: Conversation,
Composer, Left bar, Git history, Group project, Browser · Terminal · Editor and
Panels mount the shipped screens — `components/*`, and `panels/Workbench.tsx`
— through `preview/harness.tsx`, the same store stub `/preview.html` uses.

This is a rule rather than an arrangement, because the alternative was tried.
Those surfaces used to be pages in `design/showcase` built to look like the
screen — over 1,500 lines of CSS that shared nothing with the app but its shape.
They were right on the day each was drawn and wrong every day after, and there
was no way to tell by looking: the catalogue is exactly where you go *because*
you do not already know what the screen looks like. Edit
`components/Sidebar.module.css` now and the Left bar surface moves with it,
because it is that sidebar.

`script/check-ui-system.mjs` keeps it true. Every surface row in
`design/catalog/manifest.ts` names the module it mounts and the one export in
`design/surfaces/surfaces.tsx` that mounts it, and the check holds three things:
that export reaches the module, the explorer tab for the row loads that exact
export, and the app ships the module. The walk starts at the export, not the
file — from the file, a surface that stopped mounting its screen passed on a
sibling that mounts the same one. So a row naming something the app does not
ship fails, a surface that quietly stops mounting what it claims fails, and
two tabs that swap their screens fail.

One surface is marked `catalogOnly`: Foundation propagation, a test rig built
only from production implementations, which two browser specs drive. There is
no shipped screen for it to point at, and its description says it is a rig.

A real screen with no data does not fail — it renders something plausible. The
git pane mounted with no repository drew an empty frame; the editor sat on
"Loading…" for good. So the harness answers what the mounted screens read
(`preview/git-fixture.ts`, typed as the protocol's result types), and each
surface's description says what the tab shows *on this fixture* and names what
it does not. A description written for a richer picture than the tab renders is
the same misleading a drawing was, in words. The only check that has caught
these is opening every tab in a browser.

### Guides

Both `/design.html` and `/preview.html` carry a **guides** dial — off, boxes,
lines, all — also opened with `?guides=<mode>` and stepped with Alt+G. It is
the designer's ruler laid over the screen, drawn by
`design/explorer/guides.ts` on one canvas that takes no pointer events. Each
preview `Frame`, or the explorer's current board, is one page, and nothing is
measured across two.

- **boxes** outlines every component (`data-slot`), control and heading —
  containers in the accent, controls in violet, text in amber.
- **rails** draws a dashed line wherever three or more starts (or the ends of
  controls and containers) meet. A start that misses a rail by 0.5–3px is
  marked `Δn` in red: a value typed by eye. Only the horizontal axis is
  judged, because items of different heights centred in a row differ at the
  top on purpose.
- **gaps** writes the space between neighbours on the space itself.
- **overflow** marks what is drawn past its box, what is clipped without an
  ellipsis, and what leaves its page; an ellipsis is amber, not red. A box
  that crops its content on purpose — a face's plate cutting a brand picture
  to the plate's own corner — carries `data-crop` and is not a finding: the
  picture is meant to be larger than the box.
- **scale** flags, with an amber corner, a padding, gap, radius, type size or
  colour that no `--hd-*` token resolves to (`design/explorer/guides-tokens.ts`
  reads the live tokens, so a foundation is measured as itself).
- Hovering carries the element's four edges across the page and shows its
  size, padding, gap and radius by token name (`pad space-3`), its type and
  ink by token name, anything off scale, and its distance to its parent on
  each side. Shift pins the hovered element; hovering another then measures
  between the two. Escape lets go.

The tally in each page's corner, and `window.__hdGuides` beside it, is what
the lines found; `e2e/ui-system/guides.spec.ts` proves a two-pixel nudge is
caught and that the drawing never takes a click.

### The review board

`/review.html` (served by `pnpm design`) lays every state of the app out as a
real window, at its true size, on one canvas: the scenes in
`packages/ui/src/review/scenes.ts`, each a frame-wall route of the preview
plus the clicks that reach its state (`preview/scene-steps.ts`). It is where
a screen is reviewed whole rather than in fragments.

- **Move:** pinch or ⌘-scroll zooms at the pointer, scrolling or dragging
  pans, Space holds the hand. Shift+1 fits everything, Shift+0 is 100%, Shift+2
  fits the selected window, and a window's title or a rail entry flies to it.
  Only windows in view and above 12% run live; the rest are named cards.
- **Tools:** H moves the board, I hands the pointer to the windows, C pins a
  note.
- **Guides** switch over every window at once, light, dark or both side by
  side, and each window's title carries its own tally.
- **Notes** record the scene, theme, point and the element under it
  (`span[row-title] "Release checker"`, with its slot path), and leave the board
  as Markdown or JSON — an issue, a review comment, an agent's brief.

The same scene list is the **guides standard**:
`e2e/ui-system/guides-standard.spec.ts` measures every scene with its guides
and holds the findings to `packages/ui/src/design/guides-standard.json`. A
count may fall but not rise, and a finding not on the record fails;
`UPDATE_GUIDES=1` re-records, which is a decision to accept what the board
shows. The record is kept per platform, `linux` and `darwin`, because a finding
carries how far an edge sits from its rail and which edges form a rail at all,
and both follow text widths that are the platform's own. CI is Linux and the
docs count its record; a run on a platform with no record fails rather than
read another's. Re-record each platform from the same commit. The Linux record
is the most any CI run has shown, signature by signature: a finding at the outer
edge of the near-miss band (`Δ3`) comes and goes between runs of the same code,
and the gate only fails on growth. A failed run uploads what it measured in
`guides-observed/`; merge it in as a per-signature maximum. A new state of the app belongs on the board — add its scene — and is
held to the standard from then on.

### What the engine checks

Some of the rules here are about the words a screen happens to hold, not
about a declaration, and the audit cannot read them from source.
`e2e/ui-system/taste.spec.ts` lays out every frame of the preview harness and
a confirm from the catalogue, and fails on four of them:

- **A sentence cut off by an ellipsis.** Names and paths truncate; sentences
  wrap. A `Row`'s description wraps by default, and `truncateDesc` is the
  opt-in for one that is a name or a path.
- **A page, section or dialog title that wraps** at 1440px.
- **A one-word last line** in a description, a blurb or a message. A
  confirm's body is left to the engine's own breaks, by decision. `app.css` sets `text-wrap: pretty` on everything read as a
  sentence and `balance` on titles, so this should not need a hand.
- **A second line every row of a group repeats**, which belongs to the group
  as one note.

`pnpm test:ui-system -- alignment-census.spec.ts` also measures three rendered
alignment rules across every preview frame and design explorer board: table,
list and settings leads against the whole row centre, other icon leads against
their first text line, trailing icon actions against a surface's text
column, and card headings against their body. Its checked-in table records a
multiplicity for each stable signature; frame and board headings are diagnostic
labels only. When a change fixes a recorded instance, re-record with
`pnpm design:alignment`. A signature's count may fall, but it may not rise; the
table is a ceiling that only shrinks. Because the spec reads the table it is
graded against, `script/check-alignment-census.mjs` (in `pnpm verify` and CI)
compares the committed table with the one at the branch's merge base and
refuses a new or risen signature: a re-record is for a fall, and a part that
renders a new misalignment is fixed in the part.

The frames and boards it walks (and the glyph-centring and coverage sweeps
with it) come from `e2e/ui-system/preview-page-items.json`, so a new default
preview Frame or explorer board is measured only once it is listed there. Its
own test names what is drawn but not listed; `pnpm design:page-items`
re-records the list from the rendered pages. Commit it with the frame.

### What the audit refuses

`pnpm design:audit --strict` holds every category at zero, except three
burn-down ceilings that may only fall: `patternClass`, `uppercaseLabel` and
`singleAreaPrimitive` (the first two are already at zero). `screenAppearance`
— appearance a screen draws for itself instead of composing it, in whichever
of three spellings it chose — is a hard zero since #838. It began at 895. The
Git pane's three own declarations are named exemptions, each with its reason,
rather than a ceiling of three (see below).

Every ordinary property has to match one of two explicit tables after its
vendor prefix is stripped, wherever it is spelled. `APPEARANCE_PROPERTIES`
owns type, ink and ground, edges and the inner box; its open-ended families
match by prefix, so `font-variant-numeric`, `background-image`,
`border-image-source` and the next standards longhand do not slip past a
remembered list. `LAYOUT_BEHAVIOUR_PROPERTIES` owns geometry, flow,
interaction and motion. Height, minimum height and maximum height share one
value rule: a non-zero fixed or token metric counts as appearance, while zero
— the flex/grid shrink reset — percentages, intrinsic sizes and viewport or
container-query shares remain layout. Custom properties define values rather
than either side and remain outside the split. In a stylesheet, anything else
is a `screenUnclassified` finding that names the property and sheet and fails
the strict gate.

`screenAppearance` is the appearance side of that total boundary, read in
three spellings rather than one: a screen's own `.module.css`; a Tailwind
utility in a `className` (or a `className:` key in an object literal, or a
bare `cn`/`clsx`/`cx` call), resolved through a variant prefix, the important
marker, a template literal, a ternary, an array joined with `.join(' ')`, or
one hop through a named import to the `const` that actually declares it —
a class constant one screen exports and another imports (the shape
`LibraryActions.tsx`'s since-removed `SWITCH_TRACK` had, which
`script/gates.test.mjs` keeps as its fixture) counts once, at its definition,
not once per file that reaches for it; and a key in
an inline `style` object, including a `{ color }` shorthand, a `['color']`
computed key, and a `satisfies CSSProperties` assertion, both branches of a
conditional read. A class name cannot say whether `.head` is a title bar, a
table header or a card heading, which is why `patternClass` could safely keep
only `empty`; the declaration says what the screen actually owns. Markdown's
prose ratio ladder and the diff viewer remain named specialized-renderer
exemptions, in both the stylesheet and the `.tsx` that renders each.

Two single declarations are exempt by name, in
`SCREEN_APPEARANCE_DECLARATION_EXEMPTIONS`. Each is `GitPane.module.css`'s own:

- the commit table header's end inset, which is the rows' own, so the columns line up;
- the opened commit's floor (`--hd-history-detail-min-h`).

Each has no second screen to share a part with, so a part made for it would
be a one-screen part. The exemption is the exact declaration: sheet, selector,
property and value. A new appearance declaration in that sheet is a finding,
and so is one of these three taking another value. A named exemption that
matches nothing is a finding of its own, so the list cannot outlive what it
names.

The same boundary reaches into `design/patterns/` — typed, product-specific
composition contracts — but not into `design/ui/`, the shadcn-registry
primitive layer. A pattern export whose every screen consumer sits in one
screen area — one file, or a named multi-file family such as Git or the
conversation transcript — is that screen's own appearance parked in the
design folder rather than composed, so its CSS-module rules, its own
Tailwind utilities and its own inline styles are charged to
`screenAppearance` the same way a screen's are; an export two or more areas
reach for stays uncharged, because moving it would break whichever area lost
it. Consumers are resolved per exported name, not per file: one export used
everywhere does not make a single-area sibling in the same module look
shared, and a re-export — `export *`, a renamed named export, or a shim
entirely outside `design/` forwarding a name back out — is followed to
wherever the name is actually declared before its consumers are counted. A
part imported by *another design part* inherits that part's own resolved
reach, cycles guarded, rather than stopping at the design file that happens
to import it directly. The case that taught it: `RailSection` once had one
direct screen importer (Sidebar.tsx), but the since-retired `AppWindow.tsx`
also composed it into `AppWindowRailTop` and `AppWindowRailScroll`, which the
app's shared window shell then mounted for Settings, the Agents window and
more, so `RailSection` had to read as several areas rather than Sidebar's
alone. A CSS-module class is charged to a single-area
export only when nothing else in the module — another export, or a local
helper neither exports — also reaches for it: `Settings.tsx`'s `RowMark`
alone draws `.rowMark`, but `Row` and `RowButton` in the same file draw it
too, and those are used everywhere, so that class stays uncharged even
though `RowMark` itself is genuinely SignIn's alone.

Screen areas are not asserted by hand — a handful of named roots
(Conversation, Settings, TeamRoomPane/TeamBoardPane, AgentsWindow, GitPane,
Workbench) seed the closure, and every other screen file's area is the
closure of single-host files: a screen imported by only one already-resolved
family belongs to it too, iterated to a fixed point. `pnpm design:audit`'s
own test suite holds this to an invariant — a single-host screen file that
sits outside its host's family fails the gate — the same way every other
category here is held to a check that has been made to fail once, not only
to pass.

`design/ui/`'s primitives — the chart kit, `Board`, `ToolPane`, `Card`,
`Bar`, `KeyValue`, `Spark`, `Dialog`, `Breadcrumb`, `Delta` and the rest — are
never charged to `screenAppearance` even when every screen that reaches for
one sits in a single area today: a primitive is meant to exist before it has
grown a second caller, the way a design system's own vocabulary always does,
and charging one under `screenAppearance` for that would make that strict
zero unreachable without inventing a pointless second caller. That does not
make it nothing, though: `singleAreaPrimitive` is a burn-down ceiling of its
own, so a single-area primitive is still held to "may only fall," and moving
a genuine screen composition into `design/ui/` to dodge the
`screenAppearance` charge just raises this one instead — it never zeroes the
move out. `pnpm design:audit --verbose` lists each one by name.
The named data-geometry and native-boundary exceptions are listed in `SINGLE_AREA_PRIMITIVE_EXEMPTIONS`
and remain exempt only while each export stays single to its recorded area.

Both ledgers count *exports*, not declarations, which prices a move unevenly
on purpose: `screenAppearance` charges every appearance-side declaration a
single-area pattern's exports draw (a large composition can cost dozens),
while `singleAreaPrimitive` charges one line per single-area export
regardless of how much it draws (`ChannelMessage.tsx`'s ninety-nine
declarations would cost `design/ui/` all of seven — one per export). A move
that looks cheap by this count is not a loophole: the ceiling still moves,
`--strict` still fails until it is re-recorded, and a reviewer reading
`--verbose`'s named list sees exactly which export moved and can still ask
whether it belongs there.

The workbench dock is the one deliberate exception to all of this: there is
exactly one workbench, by design, so `panels/Workbench.tsx`'s thirteen own
`design/patterns/DockPanel.tsx` exports (`WorkbenchRail`, `DockPanel`, and
the rest of the dock chrome) are a named, documented exemption, the same way
Markdown's prose ladder and the diff viewer's own ink are — a second consumer
to compose them generically for is never coming, so charging them asks for a
fix with no destination. `RailSection`, DockPanel.tsx's other export, needs
no such exemption: it is not single-area at all, for the reason above.

Three of those categories spent a long time reporting zero while they were
simply unable to see:

- `screenAppearance` read only a screen's `.module.css`, so moving a
  declaration into a Tailwind utility string or an inline `style` object —
  exactly what the rest of the app had been doing — made it disappear from a
  count that said it was clean. Reading a `className`'s literal text closed
  most of that gap, but not all of it on the first pass: a plain string
  constant, a ternary, an array joined with `.join(' ')`, and a `className`
  written as an object key rather than a JSX attribute were all still
  invisible, because none of them are literal text at the class site itself —
  they are a name that only leads to one through its own `const`. A second
  pass found a fifth miss going the other way: an unknown (non-literal)
  `height` value was defaulting to a metric it could not actually read, an
  over-count now decided explicitly as layout instead of assumed.

- `rawColour` named five properties and `box-shadow` was not one of them, so ten
  hand-written shadows sat outside a count that said there were none. It now
  reads every declaration, whatever its property, through a scanner that reads
  CSS the way the browser does — strings, comments, `url()` and escapes: a `;`,
  a `/*` or a `)` inside a string ends nothing, `r\65 d` is `red` and `c\6f lor`
  is `color`, and a URL's payload is never read as a colour; and it counts
  a colour however it is spelled — hex, a colour function, or a name like
  `red`. The exemptions are named rather than left out: masks, which read
  alpha, and — for colour names only — the properties whose values are names
  an author chose (`animation-name`, `grid-area`, counters, font families).
- `rawZIndex` did not exist. The ladder in `tokens.css` had said in prose since
  it was written that stacking "never writes a number", and twenty-four places
  wrote a number. Single digits are ordering inside one component's own stacking
  context and are not counted; from 10 up is the band two components can
  genuinely collide in, and that is what the ladder is for. A number counts
  however it is written — any CSS math function, escaped or not (`calc(5 + 5)`,
  `abs(-12)`, `round(up, 10.1, 1)`), read with CSS's own tokens, so
  `calc(5 +5)` is no number at all — or anything a `var()` in the value can
  come to: a custom property's value, its fallback wherever the property can
  be unset or invalid, an `@property` initial value, what a registered value
  computes to. A rung may be named, chosen between (`min()`, `max()`,
  `clamp()`, or `calc()` and parentheses around one), or nudged by a whole
  number from 0 to 9 — `calc(var(--hd-z-sticky) + 1)`, the app's one such
  case, moves with the ladder — and anything else done to a rung (`+ 60`,
  `* 2`, `abs()`, `+ 9.9`) writes a plane of its own, and counts.

  Which rules reach an element is the page's business, so the audit does not
  guess. A property set for the same elements — the same selector under the
  same conditions, a broader one outside any style rule (`.a` for
  `.a:hover`), a rule it sits in through `&` or conditions only — is what the
  rules here set it to. One set
  on an element it descends from — a rule it is nested in through `& .b`, the
  element of a pseudo-element, an unconditional `:root`, `html` or `*` — is
  inherited from there when the property inherits. Any other may be
  inherited from anywhere, set by another stylesheet, or not set at all. A
  declaration the browser drops sets nothing, and a cycle is invalid in
  whichever order the browser meets it. Where the audit cannot tell — a rule
  under a condition, a selector list it does not wholly cover, a registration
  it cannot prove, a registered value this stylesheet animates or
  transitions, `if()` or `attr()`, a chain deeper than it follows — it keeps
  every possibility, and reports what it cannot compute rather than assume
  it small.

- The single-consumer half of `screenAppearance` could not see four shapes of
  its own use. `export *` — `design/ui`, `InspectorPanel`, `DockPanel` — hid
  every part behind it entirely, because only a named `export { X } from 'y'`
  was read. Only the Git surface was a named multi-file screen area, so the
  conversation transcript's own files (Items, TurnWork, StepGroup, TurnFiles,
  Trajectory, ConversationMap) read as four separate areas and a part spread
  across any two of them looked cross-area. A module's exports were resolved
  as one merged list of consumers rather than one list per export, so a
  widely used export made a genuinely single-area sibling in the same file
  look shared too. And a re-export shim entirely outside `design/`
  (`components/Panel.tsx`, forwarding `GroupLine` and `PanelRow` back out
  from `'../design'`) traced no consumer to `design/` at all. Following
  `export *` and a shim however many hops deep, naming the conversation,
  settings, agent-roster and room families, and resolving consumers per
  export rather than per module closed all four.

  The first pass over-corrected in two ways review caught before merge:
  charging `design/ui/`'s primitives the same way as a `design/patterns/`
  composition would have made the strict zero unreachable the moment any
  generic primitive picked up a first caller, and stopping consumer
  resolution at the nearest design file — rather than following it into
  whatever *that* file's own exports reach — read `RailSection` as
  Sidebar's alone when `AppWindow.tsx` (since retired) also composed it into
  parts the app's shared window shell then mounted for Settings and the
  Agents window too.
  Restricting the charge to `design/patterns/` and resolving through
  design-to-design use, cycles guarded, closed both; the baseline rose from
  480 to 607.

  A second review round found the closure itself still asserted by hand
  rather than derived, and a false positive in what it charged. Screen
  families are now the closure of single-host files (above), which corrected
  two wrong assumptions the hand-written version made: Trajectory's real host
  is Details.tsx, not Conversation, and Branch/Changes/NewWorktree were never
  Git's — each is reached from a different, unhosted screen or from
  `app/App.tsx`, which is not a screen source at all. A type-only import
  (`import type`, `{ type X }`) is skipped in both the screen host graph and
  `designImportsOf`: `CommandPalette.tsx` and `Sidebar.tsx` both `import type
  { Section } from './Settings'`, and counting that as importing Settings.tsx
  made a pattern used only by Settings.tsx read as shared with either of
  them. And a stylesheet class is now charged to a single-area export only
  when no other declaration in the module also reaches for it — `RowMark`
  alone draws `.rowMark`, but `Row` and `RowButton` in the same module do
  too, and those are used everywhere; the six `Settings.module.css [settings]`
  findings the first pass reported were entirely that false positive.
  `design/ui/` gained its own ceiling (`singleAreaPrimitive`) rather than
  only ever being watched, design-to-design reach was widened to `export
  function` composers, local helpers, namespace and dynamic imports, and the
  workbench dock's own chrome (thirteen `DockPanel.tsx` exports
  `panels/Workbench.tsx` alone uses) became a named exemption rather than a
  charge with nowhere to be composed to. `screenAppearance` settled at 820
  (607 plus Settings.tsx's newly-correct `settings`-area exports, minus the
  workbench exemption and the false-positive class charge; #924 has since
  removed `AccessHeader`, one of the SignIn-area exports this rule counts).

  A third review round found two more false positives, both from consumer
  resolution stopping one hop too early. `panels/builtins.tsx` (the pane
  registry) was skipped entirely as an importer, which correctly kept a
  bare registry mount (GitPane, mounted nowhere else) from reading as
  cross-area — but it also hid that `Approvals.tsx` is drawn in the
  registry's own session view beside Conversation *and* docked by
  TeamRoomPane, two different places, so it wrongly folded into `room`
  (`ApprovalDialog.module.css [room]`, 48 findings). And composition within
  one file was never followed at all: `Dialog` composed `DialogBody` and
  `DialogSubhead` (since removed) in the same `ModalDialog.tsx`, with no
  import needed, so
  their reach read as SkillPage.tsx's alone instead of the ~46 screens
  `Dialog` itself reaches (`ModalDialog.module.css [settings]`, 9 findings).
  A registry or `app/` mount now counts as its own host area, but only
  alongside a real screen import, and a same-module composer's own reach is
  now followed the same way a cross-file one already was. Family resolution
  also moved from a DFS with a visiting set — which memoized a partial,
  order-dependent result the moment it hit a cycle — to a monotone fixed
  point, so the answer no longer depends on which file is visited first.
  `screenAppearance` settled at 656 after also merging main past #920
  (Agents and Goals brought onto shared design parts, which changed several
  unrelated screen-appearance findings of its own).
- From 656 the count fell by composition, never by moving declarations:
  - the three families: column inset, message rhythm and status dot (#1016);
  - the image cap, the loading row, the rename box and the ticking digits (#1046);
  - many smaller conversions in between.

  At 3, all of them the Git pane's own, the owner chose named exemptions over
  a ceiling, and `screenAppearance` left the burn-down set: a hard zero (#838).

All four have the same shape as the line-height ratios before them: name the
spellings you happen to remember, and everything else is invisible —
confidently, at zero. When adding a rule, the question is not "does this catch
the case I am thinking of" but "what spelling of this would it miss".

A new category is only worth having if it can fail. Add it, then put the defect
back and watch it go red; a check that has never been seen red is a check that
has never been tested.

## The Team overview

Work is the first primary destination in a Team, alongside Tasks and Chat.
Work opens by default, including a Team ready to wrap and a Team without a Run.
An explicit saved destination is restored. A Run's frozen Flow leads Work,
followed by a concise pending request link and recent activity. The standalone
overview's Seat table uses the wide `Page` measure; narrow panes keep that same
page contract and switch to list rows.
The Run's current round and recorded
usage lead, followed by what needs the person and the Seats in attention order:
Needs you, Unread, Working, then Idle. Each Seat carries its face, role, card,
round, doing line, time in state and cost in the unit its account meters.
Unavailable usage stays a dash. Idle and Done use quiet text with no chip or
health colour; done Seats fold beneath the active rows and return when they
need attention. At a narrow pane width each Seat becomes one ListRow, with its
state beside its name and cost at the end. The members popover, Overview and sidebar use
one conversation-keyed membership list, including Seats a Flow opened and
conversations whose process is no longer held.

The Run strip uses the Team chat's live line, including a kept answer's way
on and a pending release. A Seat's face centres on the whole row, or its first cell including the name
and role. In a narrow ListRow with `subtitleLayout="below"`, the face centres
on the name-and-controls heading instead: the description spans the row below
it, without pulling the face away from the name's line.

Attention summaries use ListRow's wrapping sentence slot, so questions and
approval reasons arrive whole even in a narrow pane. Recorded usage is read
when Overview is selected, on card completion while it is shown, and each
minute of a running Run while it stays selected.

### Answering what needs you

A Needs-you row carries the way to answer it, in the row's own `meta` slot, so
its sentence stays whole above the controls at every width. The seat that asks
is named beside the kind chip.

- **A request for approval** offers the agent's own choices in the docked
  card's order and words (refusals first, the plain yes last), with only the
  plain yes filled and a grant that outlives the answer quiet. What is being
  approved is shown with it: the command whole in the code face, wrapped and
  never cut, the files a change touches, the folders and hosts an access would
  open (a long list names its first six and how many more, and the whole list
  is one hover away), and the reason the runtime gave. A yes is never given
  blind. An approval that offers no choice here leaves to its conversation. The
  answer is the call the docked card makes, so whichever door answers first
  wins and the other row goes with it.
- **A question** with one single-choice question offers each option and Cancel.
  A question that needs a form (several questions, a multiple choice, a free
  answer) and a tool's request for information leave to their conversation,
  and offer only Cancel here, beside **Answer in the conversation**, the one
  filled act.
- **A person's step** is answered with the words its role declares, one button
  each, an optional note the next step reads, and one sentence saying what
  each answer does, read from the Run's own frozen Flow. A word no rule follows
  says the Run ends without a next step; a role no rule starts from says it
  finishes the Run. A role that declares no words is marked done, as the board
  does. A review step records the attempt it answers for, which the attempt
  picker does, so its row says **Pick an attempt…** and opens that picker over
  the view that asked, never by way of the board.
- **A refusal** stays on screen, in the danger alert under the controls, with
  the answer it refused disabled and the others open: the host does not yet say
  beforehand what it will take. The same controls stand in the Run inspector's
  step.

The `team-overview` catalogue board draws each of these on the production row:
a command, an access request, a step, a question, a form, a review step, a
refused answer and a narrow pane, in both themes.

### The Run timeline

The Run view composes `PaneColumn`, `Timeline`, `TimelineItem`, `ListRow`,
`Text` and `Chip`. The `timeline` catalogue board owns the continuous rail,
first-line rings and meta–title–detail hierarchy. Finished rings and their
incoming segments carry full ink, active rings spin, pending rings stay faint,
and attention or failure uses its tone. Reduced motion keeps the ring still.
Unknown times take no space. Start, the brief, rounds and End use the same
anatomy; End is a plain selectable title. Quiet child records sit in the
content column without boxes or rules, with actions at the right. Selection
uses the inspector's filled row. Outcome words remain neutral unless the host
names that outcome as the reason no step follows. Sentences wrap at narrow
widths, and record leads stay centred on their whole row.
A check that has run more than once draws each recorded result under its row,
oldest first, as plain lines in the check row's own words (Passed, Failed, Timed
out, Did not finish, or the Flow's own word). *Run again…* is a quiet link at the
row's trailing slot, centred on the whole row. The row stays keyboard-selectable
without nesting its retry button inside another button, so both controls keep
their own action. It appears only where the Run and the check
allow it; a refused row shows nothing, so one sentence is not repeated down every
check row of an ended Run, and the inspector is where the reason is read.
The `run-view` catalogue board mounts the production component for every Run
state, a check with two attempts, empty and failed reads, a long timeline, and
the narrow pane. The top bar's view menu (`RunWorkspace.tsx`) offers the Flow
beside the timeline; the Flow drawing below is its other half.

The `timeline-cards` board extends that execution data view with a round's
recorded cards: two or three across when the column fits, a list beyond three
or in a narrow column. `TimelineCards`, `TimelineCard`, `TimelineCardRow`,
`TimelineCardWords` and `TimelineDocument` are its named data-geometry slots,
confined to the room area in `SINGLE_AREA_PRIMITIVE_EXEMPTIONS`. They compose
`Card`, `Button`, `Text` and `CodeText` for surfaces, selection and typography;
they introduce no control foundation. The exact module, exports and consumer
area are gated, and a removed or moved slot makes the exemption stale.

### The Run inspector

A selected timeline row opens recorded detail in `PanelFrame`, `PanelBody`
and `PanelFooter`, with the same section labels as other inspectors. Cards show
Input, Handoff, Findings, Review and recorded Seat cost; Open the conversation
is last. A check shows its command, recorded folder, timeout, exit mapping and
latest evidence output. A person’s step shows its sentence and declared
outcomes as text. Run details keeps the full brief, frozen Flow revision and
base, Seats, origin and recorded budgets. Missing facts say so.
Input handoffs follow the card's recorded dependencies. Card and person detail
keeps the authored sentence without the host's appended tool instructions,
however many blank lines a `|` block sentence leaves before them, and keeps the
sentence's own line breaks as written.
The round budget includes authorized extra rounds and their recorded reason.
A Run that recorded no budget says its limit was not recorded: the Flow's own
or the default budget is what a new Run would freeze, never what an older one
had, so it is not read back in its place.
Findings follow the same rule: "No findings recorded" is said only of a list
read whole. While it is still being read, or has more pages to come, the card
says "Reading findings…"; when the read failed or the ledger cannot be shown
whole, "Findings could not be read". Findings already in hand stay on screen
through a reload, and a card shows the ones that are its own whatever else is
unread. Cards and cost follow the Team the timeline beside the inspector reads,
and a Seat's cost stays on screen while the report is read again.

A check that has run more than once lists its recorded attempts under
Attempts, newest first: each with its result, exit, the commit it ran at (twelve
characters, the whole on hover) and its time, and its output behind *Show output*,
shown as text through the shared sanitiser, so an earlier output is read as it was
recorded. While they are being read the section says so, and when the read failed
it says that: a check is never said to have run once before the desk has been
asked, and attempts already in hand stay on screen through a failed refresh.
*Run again…* is the last control. While the check is still running it stays,
disabled, with the host's own sentence on screen (`checkRetryRefusal`). An ended
Run or wrapped Team keeps the reason without a retry action; an ended Run points
to starting a new Run. Everything else the host refuses (a moved checkout,
cleanup still pending, a Team that cannot take work) is said in the consent dialog, which
shows the command exactly as it will run and keeps its answer disabled while there
is no token to redeem.

At pane widths below 48rem, a selection pushes detail over the timeline;
Run timeline returns to the selected row, and Run details opens the summary.
Cost is recorded for the Seats, which may have worked in more than one Run.
Handoffs and finding text preserve literal markup and discard terminal escapes
through the shared sanitiser. The `run-inspector` catalogue and preview use
the production component for every kind, findings still being read or
unreadable, a check with two attempts, one whose Run has ended, and one whose
attempts are still being read or could not be, empty, pending and failed reads,
narrow navigation and both themes.

### The Flow drawing

`FlowGraph` draws a Flow read-only, and is the one picture that says what the
product does: agents handing work on, a check that cannot be talked round, a
person at the gate, a loop that has to end. A step is a small flat card with its
kind's mark, its name in a word, and one line. In a plan the line says what the
step may do or runs; a person's step says **Planned decision**. In a Run it says
where the step stands.

The drawing never shrinks. `lib/flow-drawing.ts`, a pure function of the
document and the width there is, lays the steps left to right at reading size in
the order their rules reach them, and a road that runs out of width starts a new
line. So a card's place says only its order: next on the line, or first on the
line below. A branch stands under the step it leaves. A way back runs under the
cards, never through them or around the outside, and a Flow's own
`layout.positions` win while its cards still stand apart at this width. A rule's
outcome word is drawn only where a step has a choice or the line goes back: with
one way on it would say what the line already does, and the Rules list still
says it. A rule to a step the file does not define is skipped in the drawing and
still named in the list.

On the Flow tab the drawing has the whole pane: the inspector explains a row of
the timeline and steps aside, and returns with the timeline.

A Run lays its recorded state over this same drawing, in the one line under the
name, with the same marks every other list of Team work uses (`StateMark`,
below): **Working · 2m**, **Working · 1 of 3** while several Seats answer,
**Needs you**, **Published · 11m**, **Not started**. A step that ran again adds
**×2**. The step at work has a deep blue frame with a soft band outside it, and a
step waiting on the person the same in orange, so the place where the Run stands
is found before a word is read; no other step has a frame. Before the name stand
the marks of the agents that hold the step, up to three, and a step that opens
several draws the edges of the cards behind it. A step nobody has started is
only a name. A line the Run took is solid and a line it has not taken is dashed;
a loop says how often it went round once that is more than one. `FlowBaton`, a
short light, runs along the line into the step at work, keeps its phase across
snapshots and stops for reduced motion.

The drawing carries its own words: each step is one button or group named by its
name, state and time, and each pressable line by both steps and its outcome.
Under it `FlowStepRow`s and rules list the same facts and share its selection.
Where the page beside the drawing already lists them, `listPlacement="summary"`
keeps that list for a screen reader only. Curves and arrowheads are data
geometry, as a chart's are, recorded by module in the design audit; everything
else is composed from the system. The `flow-graph` catalogue board mounts the
production pattern for a straight Flow, a loop, a fan-out, a person step, a Flow
with its own positions, a long Flow, one in the older format and one with no
steps; `preview.html?flow-graph=complex` draws the large ones.

A Flow whose steps hold controls (New Team's own Agent pickers) stays on the
canvas, whose cards take the height their controls need.

### The state of Team work

`StateMark` is the one look for how a piece of Team work stands, in the Flow
drawing, the step list, the Seats beside the page, the Tasks board, the Teams
page, Run history and the Receipt: a turning ring and **Working**, an orange dot
and **Needs you**, a small check and **Done**, a red dot and **Failed**, and
plain words for everything that asks for nothing (**Idle**, **Not started**,
**Stopped**). Only the two that ask for something take the page's ink. A state
is never a filled chip there: on a page with twelve of them, twelve plates
outweigh the names they stand beside. The word picks the mark, so a screen
passes the word and no colour.

### The wrapped Team

Wrap retains the same pane and navigation, opening on Receipt. The receipt
scrolls in the content column, leaving the page tabs and Team members trigger
available. Receipt opens for a Team that never had a Run as much as for one a
Run wrapped, and the Agents list opens from the members popover. Overview and
Run stay readable. The shared Seat list reads the receipt's captured
conversations, then an older receipt's answers, naming each conversation once
however many Seats were retained for it; an unlinked Seat remains a face and
name with **Conversation not kept**, without an opening action, and the popover's
**No Agents were kept** line is for a receipt that kept no Seat at all.
Dispatching controls and both composers are disabled with **This Team is
wrapped**, the conversation menu's **Compact now** and the branch chip's
**Review uncommitted changes** among them; **Stop** is the exception while a
turn is still running in a kept conversation, since stopping adds nothing, and
it stands alone in the corner — the refused send is drawn only when nothing
runs, as the corner holds one coin. A
dialog that chooses a conversation for a card does not list one a wrapped Team
keeps. A dialog open when the Team wraps
stays open, with its final action disabled and a note carrying the same reason;
Cancel still closes it. Wrapped Teams leave the sidebar and remain on the Teams
page; their retained conversations stay readable from the Team’s Agents list.
The `team-record` catalogue board mounts the production pane with
retained conversations, an older receipt, a conversation seated twice, a
receipt whose every Seat lost its conversation, no Seats, a narrow rail, a
Team that never had a Run in a narrow pane and a turn still running in a kept
conversation; its
preview also mounts the production sidebar and an open Team that can be wrapped
under a dialog, and an open Team whose Assign dialog sits beside a wrapped Team's
kept conversation.

### Board cards

`CompactBoardCard` (`packages/ui/src/design/patterns/BoardCard.tsx`) owns the compact clickable card
frame: a truncated identity and optional aside, an optional attention detail,
then optional middle and footer
slots. It composes the shared Button and Card. Callers supply their own
metadata, hover text and description ids; Teams supplies its Run path and
Seat, project and age facts without changing the frame.

### Board columns

The Team Board stands on the page's own ground. Columns that hold cards share
its width evenly, from 220px each up to 640px, and scroll sideways only when
220px each no longer fits. A column with nothing in it is its name and a zero in
its place in the order: no plate, no rail to open, no words saying it is empty.
The Tasks tab counts all cards, including completed work. An all-empty board has
one quiet empty state. Below 600px of content width it switches to its compact
list.

Scrolling `Board` primitives keep the shared scrollbar thumb visible at rest
through `data-scroll-affordance`; its fill, inset and hover treatment use the
same foundation tokens as every other scrollbar. It only draws when content
overflows, so clipped columns advertise the horizontal row before a gesture.

### Run controls

A card that has not finished (open, claimed or blocked) offers **Abandon
card…** in its inspector, an ordinary outline button before the conversation
link: the door to a question is not red, because abandoning sets a card aside
and a card can be put back in play. The question is a `ConfirmDialog` (Keep it,
and Abandon card as the one filled act) whose first sentence says what the rule
after the card's role will do. The window's reply to an abandon says nothing
of that, so the sentence is read from the Run's own frozen Flow, the way the
engine reads it: the rule that follows still fires and opens the next round; no
rule accepts a card with no answer, so the Run ends without a next step and
reads Needs you; the round stays open until its other cards finish; or nothing
follows because the Run is not running or the round is over. A claimed card
adds who holds it and that they cannot finish it. A refusal stays in the
question, with the act disabled; asked again, it starts fresh. A person's
step is answered in the inspector with the controls the Overview uses.

The `run-controls` catalogue board and `preview.html?run-controls` draw the
inspector's controls and, one at a time as a dialog is, the question for each
way the Flow can answer it (`&abandon=opens|ends|waits|refused`).

## Tables and rows

One row anatomy: optional face, name or label, earned second line, one reading,
control, and an opening chevron when the whole row opens. The face and control
centre on the whole row, including a wrapped sentence. Names and facts truncate;
sentences wrap whole. The second line uses muted ink. A settings label stays
13px medium and its description stays 13px in both densities; a record name is
14px medium in comfortable and 13px in compact.

Six arrangements share this grammar: a data table compares records; a list
names things with a reading; settings rows label controls; a matrix compares
reach; a log keeps its windowed pitch; key-value rows describe one object.
Comfortable is the page default (40px header, 56px row or 44px bare).
`data-hd-table="compact"` uses 32px headers, 40px rows or 32px bare rows;
panel tables choose compact. Inspectors and project panels use the same compact
record anatomy: 13px medium names, 12px quiet facts, and centred readings.
Git's log keeps its fixed 26px pitch, with a 28px header from `TableHeader`'s
log variant, card dividers and the shared selected fill.

A data table compares three or more facts and has a header. Three or more
unlabelled numbers also need a header. Omit a column empty in every row; show
one quiet — for an empty cell. Numbers align to the end in tabular figures.
Show one status per row and tint it only when it needs attention. Draw a face
only when it tells rows apart. Only interactive rows hover; selected table,
matrix and record-list rows use the same selected fill. Navigation keeps its
own destination semantics. The Tables catalogue board and “Tables: the family”
preview frame mount the same real components in both densities.

The Board list omits all-empty evidence columns by default; the view menu
still offers them. Secondary columns yield to the board pane’s container
width, preserving the job and its action cell. Titles wrap even when a path
has no spaces; notes wrap for at most two lines, with full text in `title`.

Library switches from its Skill/Server, State and Loaded by table to list rows
below 600px of list-container width. The title keeps the name and command,
the description wraps for at most two lines with its full sentence in the
definition, the state sits on the meta line, and loading faces and the opening
chevron keep the trail. Wider tables keep a 192px floor on the identity cell.

## Left column bars

The top controls share the window's edge row and retain their drag region, but
the left column draws no separator hairline below that row or above the seat
row. The brand row sits directly after the top controls; whitespace marks each
transition. A Settings column keeps that brand row above its Back row.
The top row gives up its gaps before its 28px targets: the native corner,
toggle, Search, Back, Forward and mode switch fit in the default 256px
column. If the arrows no longer fit, the main bar carries them until the
column has room again. The mode switch stays at the right edge.

## Dialog anatomy

Every application dialog composes the `DialogHead`, `DialogBody` and
`DialogFooter` slots in `design/patterns/ModalDialog.tsx`; a confirmation uses
the same slots. The header has a 16px semibold title with no leading icon, an
optional context chip after the title, an optional one-line description in
secondary ink, and a close control at the top right whose cross stands on the
dialog's 20px inset, on the name's line.

A dialog is one sheet. Its head, body and footer share one ground, and what it
holds stands 20px in from all four edges. Only space separates the parts: 16px
from the name to the body, 20px from the body to the buttons. A line stands
only where the body is cut: under the name once it has scrolled, and over the
buttons while there is more below. A body that fits has no line. A sheet of
panes (Sign in, an MCP server) hangs them from a rule under its head. Context that needs more room, such as a breadcrumb, starts
inside the body through `bodyPrelude` rather than forming another header band.

Dialog widths use the named `size` scale on `Dialog`: `sm`, `md`, `lg`, `xl`
and `wide`. A multi-step flow keeps the same size on every step, so its action
edge stays in one place. New Team uses `wide` for both its picker and shape;
New worktree uses `md`, and confirmations use the shared `sm` rung.

Search fields use the shared `Search` component: its search glyph stays visible
and its placeholder names the search plainly (`Search branches…`, not a
colon-led instruction). Every footer has one shared minimum height.
Actions sit at the right, with the secondary action before the primary from
left to right; write the primary first because the actions slot paints in
reverse order. A quiet navigation link may sit at the left. The frame contract
checks the title size and weight, where the cross stands, body padding, footer height,
action order, action inset and named width for every dialog the preview opens.
The New Team shape step has Cancel and Continue at the right; Continue opens the
highlighted shape, and clicking a card does the same. Back occupies the quiet
footer slot on its next step, and the one-line consequence sits in the header.
Choice cards keep the neutral row and menu plates in resting, hovered and
selected states. Their icon tiles and checks use neutral ink; the accent stays
on the keyboard focus ring and primary action. Popups and the command
palette keep their own surface contracts.

## Command palette

The search palette is a window-level surface, fixed at the top centre so its
position does not change when results arrive or the query changes. Its content
uses the dialog inset, 20px: query text, group labels and result icons share a left
edge. The search field is borderless inside the header. Type tabs are **All**,
**Sessions**, **Projects**, **Teams**, **Agents** and **Commands**; **Include tool output**
remains a separate filter. With an empty query, **Recents** comes before
**Actions**. A session result leads with its title in primary ink and puts its
agent and project at the right edge in secondary ink. A command or skill row
is its name, whole, then at most one line of its description: beside the name,
or under it where too little of the line is left, with the full text on hover.
The footer shows the
**Close Esc**, **Change type ←→** and **Open ↵** key hints.

The `Palette stays top-centred` frame contract checks the fixed position before
and after typing, these shared edges, the header, filters, footer and result
hierarchy in light and dark themes at wide and narrow window widths.

## Conversation overflow

A long token in a conversation never widens the main column. Prose, notices,
tool labels and Markdown headings break anywhere a token can occur. Code
plates and tables keep their own horizontal scrollers. Diffs wrap by default;
their view-options menu can restore sideways scrolling. The frame
contract checks the workbench main region at 1440px and 720px: its
`scrollWidth` must equal its `clientWidth` with 600-character tokens in each
transcript row kind.

## Overlay scrollbars

Every scrollable region in the main area, pages, panels, dialogs and the
command palette uses the shared scrollbar rule. Its thumb is transparent at
rest, appears briefly while that region scrolls, and fades when scrolling
stops. Scrolling never adds a per-screen scrollbar skin. The frame contract
checks that a resting thumb is invisible, that scrolling reveals it, and that
it fades again.

## First-run composition

A draft always has an enabled text box, focused on entry. **Choose folder**
is a folder icon and label in the existing toolbar; after a choice, it shows
the folder name with its full path in the title. The folder picker and the
worktree chooser compose the existing small buttons and menu controls, on
one centre line with the toolbar's spacing. Choosing a folder adds no row and
changes no composer height. Send may ask for a folder, and cancellation keeps
what was typed.

The empty pane has one heading and one line of task guidance. Installed
agents follow in a compact, vertically centred row of names and small
secondary Add buttons beside **Installed on this Mac**. Neither the pane nor
the sidebar explains other clients' history.

Until the desk has finished a turn, a new draft's empty pane is the
**welcome** instead (`FirstRunWelcome`): a page-role title, one prose line
of pitch, then `ConversationEmptySection` blocks. The folder is a meta line
with a **Change** link or a **Choose folder…** button. Three small secondary
example buttons under a meta label sit above the runtime list, where they
stay while the list loads. The `Rows` list at the copy measure has one `Row`
per runtime with a face, readiness `Chip` beside the name, and a small control
(Sign in, Use or Add). Last, while the draft defaults to a new worktree, one
meta line says where the changes go. The draft's runtime is
marked by an emphatic **Selected** chip beside its readiness chip, not by a
second line (its hover names any runtime out of quota); only what a runtime
that cannot start needs earns one. One that is not installed carries a neutral
**Not installed** chip and the way to install it, each command as an
`InlineCommand`, `CodeText` with its own `CopyButton` on the same line; red **Not
working** is for a runtime that is there and fails, whose line says what went
wrong first. `RuntimeSetup.tsx` draws both, here and in the survey the empty
pane shows. The page is the one place that says it: a draft draws no notice
above the composer for a runtime the page already explains. While
nothing can run, the folder and examples give way to one meta line naming the
moves (**Sign in to Alpha, or add Beta, and the desk is ready.**), Add
reads **Add and use**, and a runtime this build carries a copy of leads the
ones that are not installed, marked **Nothing to install**. The sidebar has no global empty-state text. Projects retains its heading and
controls with zero or more projects; a project earns its own empty row. Draft Details shows facts: **Not chosen** or the folder name
with a full-path title, a known branch, and a plan only when one exists; no
context row stands there before usage is known. Unknown permission and branch prose earns no row in a draft.

## Composer selected values

Permission and Mode tracks keep their selected values at their natural width.
When the row needs room, the composer's fold order reduces controls to icons;
the permission and mode words never shorten. The folder name can shorten, and
its full name stays in the title. A folded
Permissions is one named slot across agents. Collaboration mode has its own
control and is absent when the adapter declares none. Mixed permission and
planning lists are split from adapter metadata, preserving their wire values.
While planning, Permissions shows the declared acting level and Collaboration
mode shows Plan; the permission picker never calls the active plan unavailable.
Selected model and effort labels take their natural width while space remains.
The model keeps its name and disclosure after folding. The mark and qualifiers
give up their space, and a long name ends in an ellipsis.
The Mode fact never leaves a lone initial on screen: a new-session composer uses
the mode mark with the value available to assistive technology, or hides it at
the tightest width; a conversation composer keeps the whole value in a
content-sized track while it fits, then the mark with the value available to
assistive technology — never nothing, since it describes turns already sent. Usage shows only its ring; its accessible
name and title say Usage. The `Composer fit:` frame contracts check the
selected values, folder name, ring and fold order at wide, narrow and folded
widths in both themes.

## Page section headings use their content edge

A page section heading starts at the leading text edge of the page column it
names. This applies to both `Section` and `SectionHead`, whether the next body
is a `Rows` card, a table, a note, a chart or a plain action. Body insets stay
with the body and never move its heading; section actions wrap below the name
when the head is tight. In a multi-column layout, each column's headings share
that column's leading text edge. The `FIX3 page section headings share one page
text edge` frame contract checks the rendered destinations.

A section's choices live in that section's head beside its name. Use the same
`PageOptions` pattern across pages; do not put a section's choice rows in its
body. The shared head wraps its action below the name when the available width
is tight. The `FIX3 section choices live in the same page head across Dashboard
tabs` frame contract checks that Dashboard sections keep their choices there.

## Section actions share the heading's center line

When a page section has an action, its title and action share a vertical
center line while they fit on the same row. A description takes a separate row
below the title, so its extra height cannot pull the title away from the
controls. `FIX4 Dashboard contracts` checks every preview destination.

## Figure strips keep balanced rows

A strip never leaves one figure alone on a wrapped row. Four figures stay four
across or become two by two; five use three by two. `StatRow` owns those column
counts so every screen that uses the pattern gets the same rule. The `FIX4
Dashboard contracts` check measures Overview at 1100px and 720px and checks the
five-figure empty Activity strip.

## Banner measure

A Banner defaults to the reading column. When it sits in a page section whose
other blocks use a wider measure, set `measure="container"`: the notice fills
the section's width so a warning and its list share one edge. The banner frame
and card both follow that measure; a screen should not size either one itself.


## Diff reading

Diffs wrap long lines by default at every width, preserving line numbers and
file paths with their `+N −N` counts. Paired removed/added lines highlight the
changed words in a stronger red/green band using `--hd-code-remove-word-fill`
and `--hd-code-add-word-fill` over the existing line grounds. Long tokens break
anywhere inside the code cell; a wrapped line never widens its pane.

The header's vertical ellipsis opens the design-system choice menu: Word wrap
and Highlight changed words default on; Hide whitespace changes defaults off.
These are standing preferences saved through the host's `app/state`, shared
across diff readers. Multi-file patches add Collapse all files / Expand all
files and a file list with Show files (on) and Group files by folder (off).
File headings and counts stay visible when collapsed or when the list is hidden.
The code board includes a narrow long-line and multi-file specimen.

New Team access refusals belong beside the affected agent row, in ordinary
words naming the access and the choice that fixes it. Automatic skips
incompatible preferences. A disabled Start points to the problem below;
it does not send someone above the form to find an unexplained dry run.
The dedicated [New Team access specimen](../packages/ui/front-door-edit.html)
shows the edit-first form; its `before` query reproduces the former publish
grant without relaxing the admission policy.

### Library source review

Add from GitHub uses the shared Dialog, Field, Input, Checkbox, Row/Rows, Chip,
Note, SectionHead, CodeBlock, ActionError and Button contracts. Folder paths and
runnable-file reasons earn a second line; counts and file kinds stay beside
the label. Read shows fetched bytes as plain text. The plan's acknowledgement
belongs to incoming fetched files that can run or are binary, and gates Apply.
`preview.html?library-github` shows selection; `?library-github=plan` shows
the file review, both using the method-aware placeholder repository fixture.


Skill descriptions are prose with sanitized inline markdown: backticks name
code, while the surrounding sentence keeps the reading type. Inside a row
button, a description keeps link text without a nested interactive link. New Team's
runtime, model and effort controls compose the shared choice menus; a popup
inside a dialog belongs to that dialog's stacking context and closes first
on Escape.

## New conversation defaults

General's **New conversations** section uses the existing Settings Rows and
menu controls for runtime, permission, model and effort. Recommended is a
choice in each option menu; the adapter's actual recommendation is its hover
title. General, runtime New sessions and Permissions › Approvals show a
refused recommendation in the shared warning Banner while leaving
the choice rows available for recovery. This section adds no control or token
spelling of its own.

## Runtime brand identity and registry browsing

A runtime brand keeps one tint from the design system's `tintForRuntimeBrand`
palette. Pure selectors read it through the DOM-free `design/identity` entrypoint.
`runtimeTint` resolves its presentation brand with the same rule as
its glyph; account preferences colour account rings, not brand tiles. Templates,
registered runtimes, Library loading faces and Usage's Plans and ranked faces
use that same answer, including free and metered plans. Usage runtime series
share their ranked face's tint. Later runtimes with a duplicate tint take unused
roster tints for both the series and ranked face; other brand faces retain the
shared palette. Library
uses `AvatarStack overlap={false}` with the spacing token so every mark stays
whole; other membership stacks retain their overlap.

Add a runtime keeps the machine's catalogue first. Browse more… reveals the
registry, with one MenuNote for its third-party, unreviewed status. It does not
change an entry's add, download, blocked or registered behaviour.

A folder choice is optional for a new conversation. The composer's **No folder**
label keeps the same single toolbar line; its hover title names the host's chats
folder. **No folder** is the first menu choice and clears a chosen folder. In
Settings, **Chats folder** earns a path hint, shortened with `MiddleTruncate`,
beside **Change…** and **Reset**. The sidebar's **Chats** group joins managed
chats with unknown-folder conversations and is omitted when empty.
Only folders recorded as host allocations belong to that group. A refused
Chats folder pick explains the conflicting opened project in the picker's
description and a Settings note. Project lists omit managed chats. The composer
refreshes repository facts on mount before deciding whether to show its worktree
control; an unread recent-folder entry cannot permanently hide that control.

## Lead is a conversation

Lead and a session share ConversationShell, ConversationThread, ConversationDock,
ConversationComposerFrame and the same top-bar registration. The dock floats over
the thread and the thread reserves its measured height; a thread a screen does
not follow itself sets `keepEnd`, so a notice joining the dock (the away digest)
never covers the last message while the reader is at the end. LeadMessage uses Items;
assistant decision prose uses the same TranscriptAssistantMessage frame as Items.
The empty state is ConversationEmptyState holding one LeadGreeting: the
LeadAvatar, a title at the section step (16), one secondary sentence at 14, and
an action only when something must come first (Open folder… with no folder open).
Until settings load the disc is empty and the title is "Hi there". The Lead's
presence word is drawn in the sidebar row and the bar only when it is not at
rest; Ready and No folder open stay in the status popover. The chosen name
occupies the title slot and composer placeholder.
In a Lead turn, the face's vertical centre meets the centre of the first block's first line box, including paragraphs, bold labels, lists, headings and cards; the working row keeps that same alignment.
The tools slot holds the rail toggle (`PageRailToggle`) and the settings glyph opening Settings › Lead;
the rail is LeadDetails, and its Limits section shows rounds and any spending limit.
Active goals outside terminal predecessor waits use ComposerTrack name="send":
Stop occupies the session's composer corner, with Send inboard when a message is typed.

LeadContract is borderless assistant prose. Its plan uses LeadPlanFlow: an ordered
Timeline diagram with one node per step, responsible role words, decorative
connectors and a final Approve to start node. Acceptance checks, allowance/folder
meta and the separate-approval fine print follow the diagram. Long labels wrap;
accessible reading order includes each step once. Its result
uses compact qualified statuses and reason prose.
No internal ids or revision facts render. Decisions use the canonical docked
ApprovalDialog and its keyboard policy, pending states, proceed actions and
focusable surface. The thread retains a one-word decided state. Window revision
and digest fences, the page-wide decision lock and explicit focus return remain.
Automatic plan arrivals never move composer focus; explicit navigation focuses
the dock. A visible decision has no duplicate plan banner. When its plan is absent,
the dock states that a decision is needed without offering an action.

Recurring plans add a neutral Repeats chip, a How it repeats block and a per-run allowance. Runs on recurring plans/results opens the existing Settings › Lead list. A task's Runs view composes Row, Rows, Text and Button for its next slot, bounded history and Pause, Resume, Stop and Run once now controls; an Approved once chip distinguishes saved approval from a legacy scheduled request. History rows show the run time and rounds, and reasons wrap.

Second look is informational LeadContract prose with three host-supplied facts, Said, Found and Did. At 80% is another informational entry, showing the threshold for a goal with a spending limit. Neither enters the approval dock. Raise limit… uses the canonical Dialog with Row/Input fields and a direct Apply action. It changes caps under the person's authority without an approval card, and explains that a stopped goal stays stopped. Preview scenes repeating-plan, settings-runs, second-look and allowance-warning cover both themes.
Refusal, Resume and renewal banners share ComposerNoticeStack with the decision
controls, using the session's gap above the composer. Renewal's banner states
only the earlier expiry time, once. An idle dock has
no empty reading-measure or form-stack wrapper. Unavailable and unverifiable
predecessor notices explain whether the previous result was not accepted or
cannot be confirmed, and name the Lead to message to change the plan or stop.
Their action is Stop goal, or Stop and the Lead's name with no goal agreed, opening ConfirmDialog with the consequence
that files and worktrees are left as they are. Other active goal phases offer
Stop in the composer's send track. The composer continues with the person's new instructions;
once a goal is accepted, declined or stopped it accepts a new one. Both waits have synthetic preview scenes in both themes.

A pending reply uses LeadWorking in its LeadTurn: a quiet pulse, the host-observed step (Thinking when none is known), elapsed seconds in muted ink and the composer's Stop action. The first reply replaces that body in place, retaining its face. A plan on the table is not pending work.
The thread otherwise ends with at most one quiet line, TurnWorkLive, so a goal that is working
or that was stopped is never silent; while the goal runs it names the step, of how many, and the runs it
has started ("Step 1 of 2 · Repair the parser · 1 run", "no runs yet" before the first).
Both come from the window's `progress` and `requestInFlight`, which the host reads from
the journal. After the person's Stop, which makes no stopped card, the settled form says
"This goal was stopped."; a stop the person did not make names its reason in the same line
("…at its round allowance", "…because HarnessDesk could not verify that it could continue"). Before a plan
is agreed or a pull request followed there is no goal, and the line names the Lead: "Dex was stopped."
A chat the Lead directs that still works after the stop is a Banner in ComposerNoticeStack, with Open and
Stop; several are one ToolSection that counts them and opens to a list. Neither has a dismiss: it goes
when the last chat ends, also after the person has written again. Its Stop is busy until the chat
has left the list. With no goal and nothing waiting, that line offers Continue. Messages written while the Lead works
stand in the list a conversation's waiting messages have (frames `waiting-messages`, `waiting-held`). Frames `stopped-chat`,
`stopped-chats` and `stopped-left` show them. The line is absent while a plan, a result or a wait is for the
person to answer, beside a card that already says the Lead stopped, and when the window
cannot trust its projection. Frames `planning`, `running` and `stopped` show it in
both themes. A plan card says what a step's seats do in role words ("write, then
review"), never a runtime or a model, and money is shown in whole cents.

Settings › Lead uses canonical Section, Rows, Row, Input and Button patterns,
ordered Name, Provider key, Allowances, Permissions, Triggers. LeadNameChoice composes the
existing two-choice control, labelled Lead identity under the Name section.
A neutral Lead placeholder precedes the stored name. Name changes save immediately; authority widening
shows a waiting sentence and Open to the conversation decision. The uncontrolled
password input is emptied before its exclusive request, even when refused.
There is no settings dialog or inset Rows variant. LeadAvatar is the sole slot
for future Dex/Lex artwork and uses the shared round identity tile and type tokens.

Lead result summaries include only the assertion kinds in the approved contract,
on one meta line. Acceptance previews carry passed evidence for the full contract.
The renewal banner owns the expiry time; the message asks for renewed approval.
Settings preview bodies shrink with a short viewport and scroll while each group
stays whole. Only the active conversation mounts a dock; retained drafts survive.

The result dock offers Open changes, Decline, Accept, and Accept and open PR.
The fourth choice carries the same revision, digest and page-wide pending lock.
A push result explains its publication effect; branch-ownership prose explains
an outside push or rewrite and offers Reclaim branch. A hand-back-limit wait
uses the same LeadContract prose and a short reason. Untrusted summaries and
findings pass through Markdown's sanitizer.

A followed PR shows its linked number, qualified check and review state, and an
ownership chip (Your branch or Automatic repairs). Its strip says Following;
repair wording appears only while the latest hand-back is running. Event origin
is a small linked From line on the goal. Settings Triggers has independent
Checks failed and Review comment switches under Follow my pull requests, on by
default. Open a goal when lists only project Lead targets using their preview
summary; a row opens the returned project trigger file. It cannot edit or arm.


## Local server links in a conversation

A transcript's localhost or loopback URL uses the existing link presentation and opens that conversation's Browser pane on an ordinary click. There is no extra row or control: the destination is the design call. The frame-wall conversation's `frame-local-server` specimen exercises the link and pane in both themes.
