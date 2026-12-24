/**
 * When to use which — the layer the design system did not have.
 *
 * The token layer answers *what a value is*. The primitive layer answers *what
 * a component is*. Neither answers the question a person actually has in front
 * of a screen: **which of these do I reach for here, and why?** That question
 * was being answered independently by every screen, and the answers diverged
 * exactly as you would expect. Measured across the app before this file
 * existed, one slot — the action in a page or section head — carried four
 * different treatments:
 *
 *     Library          outline · outline · outline
 *     Settings Models  quiet · quiet · quiet
 *     Settings others  (unqualified, which paints grey)
 *     Agents           quiet · primary
 *
 * Nobody was careless. The vocabulary was short of a word: `outline` existed
 * only in the shadcn layer, while the retired Kit API could not draw a bordered
 * action and fell back to the grey default. The two spellings also disagreed
 * about the default. That measured failure is why every consumer now uses the
 * canonical `Button` vocabulary below.
 *
 * ---------------------------------------------------------------------------
 * Why this is data rather than a document
 *
 * A written convention rots, because nothing reads it. This table is read
 * twice: `script/design-doc.mjs` renders it into `docs/design-system.md`, and
 * `script/design-audit.mjs` enforces the parts a machine can check. So the
 * rule, the documentation of the rule, and the gate that holds the app to it
 * are the same object — which is the claim the rest of this system already
 * makes about values, extended to choices.
 *
 * What a machine can check is deliberately narrow: it holds *slots* whose
 * meaning is unambiguous (a header's action, a dialog's footer), and it never
 * tries to guess whether a given button is "the primary one". Judgement stays
 * with the person; what the gate removes is the drift that comes from nobody
 * having written the judgement down.
 */

/** A place in the interface whose meaning is fixed enough to have a rule. */
export type Slot = 'pageAction' | 'sectionAction' | 'dialogFooter'

export type UsageRule = {
  /** The family this rule governs. */
  readonly family: string
  /** The variant in the canonical button vocabulary. */
  readonly variant: string
  /** The single sentence a reader needs: when do I reach for this? */
  readonly when: string
  /** The case it is most often reached for wrongly, and what to use instead. */
  readonly never: string
  /** Why the app draws it this way rather than some other way. */
  readonly because: string
}

/**
 * The button vocabulary implemented once by `design/ui/button.tsx`. Retired
 * Kit aliases are intentionally absent so new feature code cannot revive a
 * parallel API.
 */
export const BUTTONS: readonly UsageRule[] = [
  {
    family: 'button',
    variant: 'default',
    when: 'The one action a surface exists to perform — the thing you came to do. At most one per screen, and often none.',
    never: 'A second one on the same surface. Two ink buttons is two primaries, which is none.',
    because:
      'It is the ink, the highest contrast the page can make. That is what makes it findable without a label saying "start here" — and what makes a second one cost the first its meaning.',
  },
  {
    family: 'button',
    variant: 'outline',
    when: 'An action in a page or section head, and any action that sits on the page\'s own ground with nothing else to separate it.',
    never: 'Inside a filled row or a card that already encloses it — the edge doubles up and the control reads as nested.',
    because:
      'A header action has no container of its own. Without an edge it is a phrase in a heading; the border is what makes it read as pressable at all.',
  },
  {
    family: 'button',
    variant: 'secondary',
    when: 'An ordinary action inside something that already encloses it — a card, a row — and every button beside the act in a dialog\'s footer: Cancel, Close, Keep, a second way forward. Never alone in a footer: a lone footer button is the act, `default`.',
    never: 'In a page or section head. It is the same grey as the surfaces around it and disappears into them.',
    because:
      'The enclosure supplies the separation, so the control does not have to. It is the app\'s most common button and the one an unqualified `Btn` has always drawn. A dialog\'s second button wears the same grey plate in every dialog, so the pair reads the same whatever it asks: ink or red is the act, grey is the other answer. A lone footer button is the act and is filled, which the audit holds.',
  },
  {
    family: 'button',
    variant: 'quiet',
    when: 'A small act beside something that already names it: a link in a dialog\'s aside, a tool in a quiet row.',
    never: 'As an answer in a dialog\'s footer — Cancel, Keep and Close are `secondary` there — or as the only action on a surface.',
    because:
      'It is still a button — it takes the hover fill and the ring — but at rest it is only words, and an answer to a question has to look like something to press.',
  },
  {
    family: 'button',
    variant: 'ghost',
    when: 'A repeated action inside a dense row or a toolbar, where an edge on every one would draw a grid.',
    never: 'As the only action on a surface — with no edge and no fill there is nothing to say it can be pressed.',
    because:
      'Density. Twelve bordered buttons in a toolbar is a table; twelve glyphs is a toolbar.',
  },
  {
    family: 'button',
    variant: 'destructive',
    when: 'A remove action set among others on a page or in a row — the door to a confirm, not the confirm.',
    never: 'For an action that merely closes, cancels or hides (those are ordinary), and never in a dialog footer: the act of a destructive confirm is `danger`, filled, and the audit refuses the soft red there.',
    because:
      'It is soft — danger ink on nothing, filling on hover — rather than a solid red. On a page a red fill competes with the primary for the loudest thing on the screen, and the loudest thing should be what you came to do, not what you might regret.',
  },
  {
    family: 'button',
    variant: 'danger',
    when: 'The act of a destructive confirm: Delete, Remove worktree, Discard — the one filled button in that footer. `ConfirmDialog tone="destructive"` draws it.',
    never: 'Beside another filled button, or on a page. Anywhere but the answer to "are you sure?" it is `destructive`.',
    because:
      'In the confirm the question has already been asked, so the red is no longer competing with what you came to do — it is what you came to do. A red-text act beside a plain-text Keep was two equal ghosts with no default.',
  },
  {
    family: 'button',
    variant: 'stretched',
    when: 'The positioned row handles clicks on its readings and ignores independent buttons; its named Button uses size="content-min" and bordered={false} for the keyboard target and row focus mark.',
    never: 'Relying on the pseudo-element as a pointer target. The row handles clicks on its other readings and ignores clicks inside independent buttons.',
    because: 'The button keeps its own target, with a minimum width of 24px, and keyboard action; its hover fill defaults off, titles remain reachable, pressing never moves the row mark, and one inset focus ring frames the row without clipping or appearing in pointer mode.',
  },
]

/**
 * Everything else that has a rule worth writing down.
 *
 * Each of these was measured rather than decided: the `when` says what the app
 * already does in the majority of cases, and the `never` names the specific
 * way it was found to go wrong.
 */
export const ELEMENTS: readonly UsageRule[] = [
  {
    family: 'face',
    variant: 'identity badge',
    when: 'IconTile.badge and AvatarStack members[].badge carry one identity qualifier at bottom-right, cut out with --stack-surface (page ground by default). Sub-agents wear the robot plus ↳ at every size; runtime faces use unique account initials when their runtime has two or more signed-in accounts, from 24px up. Runtime brand faces retain their shared brand tint at every size and a title naming the account; account rings retain their own tint preference.',
    never: 'An attention count at bottom-right, two badges in one corner, or a new runtime glyph for each account. Top-right is reserved for attention counts. The title or row text names the sub-agent’s parent; a badge is hidden from readers.',
    because: 'The face says who does the work. A corner qualifies that identity without spending another glyph or a line of row height, and the surface ring keeps it distinct in either theme.',
  },

  {
    family: 'note',
    variant: 'Note · action',
    when: 'One recovery action for the group note: pass action to Note so it follows the sentence and wraps beneath it when narrow.',
    never: 'A button embedded in the sentence, or a separate screen layout for the same note and action.',
    because: 'The explanation stays whole while its recovery control remains reachable at narrow widths.',
  },
  {
    family: 'proportion',
    variant: 'box ÷ cap ≈ 3.2',
    when: 'Any control with a word in it — a button, an input, a select, a segmented cell.',
    never: 'Judging by box height alone, or by box ÷ font-size. Two faces at one nominal size have different ink, and the eye reads ink.',
    because:
      'Below 3.0 a control reads as a label with a box drawn round it, and above about 3.4 it reads as a banner rather than something to press. 3.0–3.2 is the band a control has to land in, and it is solved for rather than eyeballed.',
  },
  {
    family: 'target',
    variant: '--hd-icon-target',
    when: 'Any control whose whole content is a glyph — an icon button, a ⋮, a ✕.',
    never: 'Below 24px without clearance. WCAG 2.2 SC 2.5.8 asks 24×24, and the spacing exception needs room the control usually has not got.',
    because:
      'The app had nine icon-target sizes and no name for any of them. A rung is what stops the tenth.',
  },
  {
    family: 'fill',
    variant: '--hd-solid',
    when: 'A control that performs the action: a primary button, the composer\'s send coin. What you press to make something happen.',
    never: 'On a control that merely reports a state — an on switch, a ticked box, a selected row. Those are the accent.',
    because:
      'Ink is for what you press; the accent is for what is yours. Conflating them made the brand blue both the product\'s identity and every affordance\'s shout, so a screen with a Save button, a toggle and a selected row said one colour for three unrelated reasons.',
  },
  {
    family: 'fill',
    variant: '--hd-accent',
    when: 'The marks that say where you are or what is on: the selected row, a focus ring, a link, a progress bar, the column a card would land in, and the switch, checkbox or radio that is on.',
    never: 'On a filled button. Settings › Appearance › Accent promises buttons are ink in every accent, and that promise is what makes the dial safe to offer.',
    because:
      'A switch is pressed in both states, so the fill is not marking that you can press it — it is marking that it is on, which is a state and belongs here. Drawing it in ink left a black switch one row under the Accent dial, on the page whose only job is to show what that dial does. Note what the promise above does and does not cover: buttons. Everything else following the accent is the dial showing its work.',
  },
  {
    family: 'shape',
    variant: '--hd-radius-md',
    when: 'A control: a button, an input, a select, a segmented cell.',
    never: 'On a chip or a tag. Those are marks: default chips use `--hd-chip-radius`; small chips across the app use `--hd-chip-radius-sm` (5 px at the default foundation), and outline tags use `--hd-radius-full`.',
    because:
      'A button and the chip beside it were the same shape, so a row of controls read as a row of labels. One rung apart is what separates them.',
  },
  {
    family: 'choice',
    variant: 'Segmented · NativeSelect · ChoiceList · Checkbox',
    when: 'One answer among two to four short ones: `Segmented`, or a `NativeSelect` when the words are long or the list may grow. One answer that needs a line to explain it: `ChoiceList` — compact radio rows, each with its description under its title in the hint step, so answers can be compared and choosing moves nothing. Several members at once (which Agents to seat, which files to take): checkboxes.',
    never: 'A switch for picking a member — a switch acts the moment it is flipped, and ticking who comes along is not an action. Nor a card of 60px settings rows for four words in a dialog; inside a dialog a `Rows` radio group made only of `RowChoice` rows already draws as a `ChoiceList` (a group of anything else keeps its card).',
    because:
      'A choice is read before it is made, so every answer shows what it means — in the hint step, a size below its title, so the titles still scan as a list. A description shown only on the chosen answer moved the rows under the pointer and hid what a person needed to compare.',
  },
  {
    family: 'form',
    variant: 'Field · Fieldset · FormStack',
    when: 'Anything a dialog asks for. A label sits 6px over its control, the next field starts 16px below, a group of controls takes a `Fieldset` legend the way a field takes a label, and a field that may be left empty says `optional` at its label\'s end.',
    never: 'Spacing a dialog\'s fields by hand, or a page\'s `SectionHead` as a group label: inside a dialog the body is already the form stack and a `SectionHead` already draws as a legend.',
    because:
      'A form is scanned by its labels. When every label is the same distance from its control and every field the same distance from the next, the eye stops measuring and reads; the "toy dialog" was one where each of those distances was a different accident.',
  },
  {
    family: 'form',
    variant: 'Row · RowInput · Switch',
    when: 'Settings pages never show a Save button; values apply as you change them. A switch applies as it is flipped; a typed value is a `RowInput` in the row\'s control slot — as wide as the value it holds — and applies on Enter or when the field is left. A value the host refuses stays in its field, marked, with a `Note` under the card saying why.',
    never: 'A page `Field` stretched across the column with a Save button under it, or any button in a `FormStack` stretched to the column: the stack lets a button keep its own width.',
    because:
      'Settings › Workspaces once held two 715px number inputs and a 715px black Save bar under three switches that applied instantly — the heaviest object on any Settings page, for a five-digit port, and a page with two rules for when a change takes effect.',
  },
  {
    family: 'order',
    variant: 'useSortable · sortableItemClass · SortableHandle',
    when: 'Items whose order the person sets — a queue, seats, tabs. Order is shown by position; an item moves by a drag from the handle that appears on hover (a tab is its own handle), by ⌥↑/⌥↓ from anywhere in it but a text field, or by Space on its handle to pick it up and the arrows to carry it; the line shows where it will land, and every move is announced once the owner of the order has answered. Removal is the row\'s own `⋯` menu or hover ×. Every item draws its move with `sortableItemClass`.',
    never: '"Move up" / "Move down" buttons on each row — three controls a row to say what its place already says — or a list that reorders itself before the owner of the order has answered.',
    because:
      'Reordering is silent by nature and the order often belongs to the host: one part that asks, waits for the answer, then says where the row went keeps the keyboard, the drag and a reader on the same list.',
  },
  {
    family: 'surface',
    variant: '--hd-surface-*',
    when: 'A dialog, a command palette, a sheet — something that takes the window.',
    never: 'A popover or a hover card. Those are the popover\'s lighter surface, and they match each other rather than the dialog.',
    because:
      'A hover card that wore a dialog\'s shadow would claim the window\'s attention for something the pointer merely passed over.',
  },
  {
    family: 'tone',
    variant: 'success',
    when: 'A result the person asked for has completed: moved to the Trash, a Library write, or a choice applied.',
    never: 'For a default state or a limit working as designed. Those stay neutral.',
    because: 'Completion deserves confirmation; colouring ordinary conditions green would hide that result.',
  },
  {
    family: 'tone',
    variant: 'warning',
    when: 'The person must act now — sign in, approve, free a limit — and the thing cannot go on without them. Chip, Badge, Note and Banner all read it this way.',
    never: 'For a default or a normal state: a permission that is "asked" by default, an open finding, a shadowed copy, a limit working as designed. Those are neutral or carry no chip.',
    because:
      'The Permissions page once drew 48 identical amber chips for the default. Amber on every row is how the one row that does need someone stops being found.',
  },
  {
    family: 'tone',
    variant: 'danger',
    when: 'Something is broken, or will be lost: a failed check, a missing executable, an action that deletes.',
    never: 'For a stop the person asked for. "The runtime was stopped." after pressing Stop is neutral — it is the outcome they chose.',
    because:
      'Red is the loudest thing a screen can say. Spent on an outcome the reader chose, it teaches them to look past the red that matters.',
  },
  {
    family: 'tone',
    variant: 'neutral',
    when: 'Every default, every normal state and every fact that asks nothing of the reader — or no chip at all.',
    never: 'Promoted to a colour to make a row look busier. A tone is a claim about what the reader should do.',
    because:
      'Most of what a desk reports is fine. Neutral is what lets the exceptions be seen.',
  },
  {
    family: 'chip',
    variant: 'quiet',
    when: 'A sidebar row state ends on the trailing rail as coloured text. Pass variant="quiet": the chip keeps its tone and type without a background, border or horizontal padding.',
    never: 'Changing every chip to plain text. Other screens keep the pill unless they opt in.',
    because: 'A wide gap before a coloured block reads as a hole; the same gap before quiet text reads as normal while the states keep their alignment.',
  },
  {
    family: 'chip',
    variant: 'one line',
    when: 'Always. A chip never wraps: it stops at its box (at most 240px), ellipsises, and names itself whole in `title` while it is cut. The Chip enforces this.',
    never: 'Forced into two lines by a caller. A fact that needs a second line is a row\'s description or a dialog\'s, not a chip.',
    because:
      'A pill with two lines in it is a card pretending to be a mark — the board\'s wrapped evidence chips were the loudest thing on every card that carried one.',
  },
  {
    family: 'chip',
    variant: 'stale',
    when: 'A fact recorded before what is there now. Pass `stale`: the Chip leads with the history glyph and says "stale" to a screen reader; a stale pass drops to neutral and muted ink, while a stale failure keeps its danger ink.',
    never: 'A strikethrough. Struck text reads as "wrong", and a stale fact was right when it was recorded.',
    because:
      'Muted with a glyph keeps the fact legible for what it was, and still says it is no longer current.',
  },
  {
    family: 'chip',
    variant: 'count',
    when: 'A chip that counts something takes `count`, and a zero draws nothing. `showZero` is for the rare set where zero is itself the finding.',
    never: 'A row of zero-count chips, or "+0 −0 in 0 files" on every card: a chip that counts none has nothing to say.',
    because:
      'A zero draws the eye exactly as much as a seven, and it asks nothing.',
  },
  {
    family: 'chip',
    variant: 'earned',
    when: 'A chip says something the row does not already say. A chip that is identical on every row of a group belongs in the group\'s heading, once.',
    never: 'Repeating the row\'s own title ("Healthy" beside a row titled Healthy), or the state a control beside it already shows ("Off" beside a switch that is off).',
    because:
      'Every chip costs the row some of its name. One that repeats the title or the control is paid for twice and says nothing.',
  },
  {
    family: 'empty-state',
    variant: 'panel',
    when: 'Nothing yet on a page, a pane or a dialog body that exists to hold it: centred icon, title, sentence and the ways to fill it. `tight` inside a card.',
    never: 'With its own ink action when the header above already has the primary. The empty state\'s action is then secondary — two ink buttons is two primaries, which is none.',
    because:
      'The empty Goal board once had "New job" in its header and "Add the first job" under it, both black.',
  },
  {
    family: 'empty-state',
    variant: 'inline',
    when: 'Nothing in a list, a column or a pane that already says what it is: one muted line, no icon, no heading.',
    never: 'Under a node of a navigation tree. An empty node has no children and at most a count; only a whole list with nothing in it at all may carry one inline line.',
    because:
      'A sentence under every empty Goal in the sidebar made the tree twice as tall and said the same thing four times.',
  },
  {
    family: 'empty-state',
    variant: 'row',
    when: 'Nothing in a `Rows` card: a row with the Row\'s own padding and hairline, its title a step quieter so it is never read as an item.',
    never: 'A hand-drawn `Row` titled "No … yet", or a bold title in a card of its own. Both were how the app came to have five empty layouts.',
    because:
      'The card keeps its shape whether it holds nothing or twelve things, so the page does not jump when the first one arrives.',
  },
  {
    family: 'title',
    variant: 'one step',
    when: 'A standalone page names itself once in its body with Text as="h1" role="page", on the content column beside its chooser or primary verb. Settings sections use their own name without a breadcrumb. Named subjects keep their title menu in the bar; canvases have no body title. The wordmark keeps its own type role.',
    never: 'Repeating a destination title in both its bar and page body, or another type size for a detail destination.',
    because: 'The content column anchors the page name at every width. Its title row scrolls away with the body; the fixed bar keeps its height and controls.',
  },
  {
    family: 'label',
    variant: 'GroupLabel',
    when: 'Field groups, Settings forms, dialog groups and rail cards: 13px, the secondary ink, sentence case. `SectionHead level="label"`, `Section`, `NavigationGroupHeader` and the catalogue rail draw it; page-body bands use the section role.',
    never: 'Capitals. No label outside a `Keycap` is set in uppercase, tracked or not; the design audit counts every one (`uppercaseLabel`) and its ceiling may only fall.',
    because:
      'The app had three group-label styles and a column of six 12px tracked capitals read as shouted — the one group that needed finding stopped standing out. A key is the exception because it is a physical thing with printing on it.',
  },
  {
    family: 'section',
    variant: 'page',
    when: 'A part of a page: `<Section title description action>` around its card, with `level="heading"` for page-body bands and `level="label"` for form groups. It owns the rhythm — label to card 8px, section to section 32px, the first one after the head at the same 32px — and drops its children\'s own margins.',
    never: 'A `SectionHead`, a free `Note` and a `Rows` stacked by hand, or a screen margin between sections. The label then belongs to neither card and every page spaces itself.',
    because:
      'On the Agent page the label "Ceiling" sat 18px under the card above it and 20px over its own, so it named neither. A section that owns its spacing cannot drift that way, and a page composing sections writes no margin at all.',
  },
  {
    family: 'section',
    variant: 'description',
    when: 'One muted sentence under the label saying what the section is, when the label alone cannot.',
    never: 'A paragraph of how it works. Two or three lines under every label is a page that explains itself before it shows anything; the explanation belongs on the row it explains, or nowhere.',
    because:
      'Project, Permissions and Triggers each opened every section with a 2–3 line paragraph under the page\'s own blurb. The one warning that mattered read like the four around it.',
  },
  {
    family: 'table',
    variant: 'data',
    when: 'Records compared across three or more facts, with a header. Three or more unlabelled numbers need a header too.',
    never: 'A headerless grid of numbers, or a column empty in every row. Omit that column; an empty cell is one quiet —.',
    because: 'A header makes comparable facts readable; an empty column spends width without adding a fact.',
  },
  {
    family: 'table',
    variant: 'readings',
    when: 'Numbers end-aligned in tabular figures; one status per row, tinted only when it needs eyes.',
    never: 'Centred figures, several repetitions of the same state, or a tint on every healthy reading.',
    because: 'Shared digit columns make quantities comparable; a warning stands out only when ordinary readings stay quiet.',
  },
  {
    family: 'table',
    variant: 'face',
    when: 'A face tells rows apart, centred beside the whole text block in either density. A table lead keeps an AvatarStack at its full width, including the remainder count.',
    never: 'The same decorative glyph repeated on every row. Leave the face out when it identifies nothing.',
    because: 'A face is an identity column, and centring it with the control keeps one anatomy as sentences wrap.',
  },
  {
    family: 'key-value',
    variant: 'summary',
    when: 'Several facts about one object on a page — a file, a ceiling, what it loads — as `SummaryList` inside one `Section`: a key, a value, an optional note under it and an optional small action at the row\'s end.',
    never: 'A stack of one-row cards, each under its own label. Five facts about one Agent are one card of five rows.',
    because:
      'Eight label-plus-one-row-card sections made the Agent page a column of floating grey words. One card of facts is read top to bottom like an inspector, with the actions in one column at the end.',
  },
  {
    family: 'row',
    variant: 'wrapped control',
    when: 'A control too wide to share a narrow row with its title drops under it. A compact control — a switch, a button, a chip, a select, a `RowValue numeric` amount — keeps the row\'s end; a text answer (`RowValue`) takes its whole line and starts where the title starts. The row reads which from the control, so no caller says.',
    never: 'A sentence pushed to the row\'s end on its own line: narrower than the row, it starts at whatever indent its length leaves and lines up with nothing.',
    because:
      'A row button\'s control travels with a chevron that cannot leave the end, and a card\'s trailing edge is the column every control is found in. Words are read from the left, so words that have their own line start at the left.',
  },
  {
    family: 'section',
    variant: 'sub-head',
    when: 'Groups inside one section — one runtime\'s approvals among twelve, one layer of flows: a `SectionHead` among a `Section`\'s children, 24px above it and 8px over its card, and an h3 under the section\'s h2.',
    never: 'A top-level section per group. Twelve 32px steps under one heading read as twelve sections and hide the one that heads them.',
    because:
      'The step between a section (32px) and a label-to-card (8px) is what says "part of the section above".',
  },
  {
    family: 'title',
    variant: 'outline',
    when: 'A page\'s or a detail page\'s title is its h1; every section label on it, `Section` or `SectionHead`, is an h2. A detail head\'s owner is text that gives way at its end, or a mark (a chip) that stays whole while the name wraps.',
    never: 'A title in a div, or a chip owner that ellipsises: a status read "Nee…" beside a long Goal.',
    because:
      'Heading navigation is how a screen reader skims a page, and a page whose labels are spans cannot be skimmed.',
  },
  {
    family: 'key-value',
    variant: 'default',
    when: 'Facts about one thing, read as an inspector: muted keys in one column of a shared width, values left-aligned and wrapping as sentences.',
    never: 'Right-aligning a sentence. A ragged left edge cannot be scanned, and a three-line "Declares" set flush right was the worst line in its dialog.',
    because:
      'The eye runs down the keys and across to the value; a value that starts at the same x every time is the thing it lands on.',
  },
  {
    family: 'key-value',
    variant: 'numeric',
    when: 'A count, a total, money — a value a reader compares by place. The row says `numeric`, and only then is it right-aligned on tabular figures.',
    never: 'On a row that holds words, or as the list\'s default. Right alignment is a claim that the digits line up.',
    because:
      'A totals column that lines up by place is read in one glance; the same alignment on a sentence is read in none.',
  },
  {
    family: 'key-value',
    variant: 'note',
    when: 'A varying explanation or source sentence below a KeyValue pair: give KeyValueRow a note that wraps across both tracks, leaving only the label to size the key column.',
    never: 'A sentence in the label track, or a constant repeated below every row. A shared note belongs once below the list.',
    because: 'Accounting figures need their own column at narrow widths; an explanation must not take its width from them.',
  },
  {
    family: 'key-value',
    variant: 'path',
    when: 'A file or folder path as a value: `kind="path"` (or `MiddleTruncate` elsewhere) gives up the middle, keeps the last segment, and names the whole in its title while cut.',
    never: 'A bare path in a value: it has no break opportunities, so it either runs past the container or loses the file name at the end.',
    because:
      'A path\'s informative ends are whose it is and what it names. The middle is what every path in the list shares.',
  },
]

/**
 * The slots a machine can hold, and what it holds them to.
 *
 * Deliberately few. A slot earns a rule when its meaning does not depend on
 * what the screen is about — a page head's action is a page head's action on
 * every page. Anything that needs to know whether *this particular* button is
 * the important one is a judgement, and judgement is what the `when` column
 * above is for.
 *
 * A page head and a section head were one slot here for about an hour, and
 * they are not: measured across the app, every section action was already a
 * rung shorter than every page action, and nothing had written that down. A
 * slot that holds two answers is two slots.
 */
export const SLOTS: readonly {
  readonly slot: Slot
  readonly what: string
  readonly allow: readonly string[]
  /** What the `footerAside` of a dialog accepts beside `allow`. */
  readonly aside?: readonly string[]
  /** `full` is `--hd-btn-h`; `sm` is the rung below it. */
  readonly size: 'full' | 'sm'
  /**
   * Whether the slot may hold more than one filled action (`default`,
   * `primary`, `danger`).
   *
   * "At most one per screen" is the loudest claim the button vocabulary makes
   * and the one a machine can least often check, because a screen is not a
   * syntactic thing. A slot is, so the part that *can* be checked is: two
   * filled buttons in one header or one footer is two primaries, which is
   * none.
   */
  readonly oneInk?: true
  readonly why: string
}[] = [
  {
    slot: 'pageAction',
    what: 'the historical page action slot, retained only for migration checks',
    allow: ['outline', 'default', 'primary', 'destructive', 'danger'],
    size: 'full',
    oneInk: true,
    why: 'Retired page actions remain checked until their last caller is removed. Destinations now put their verbs in the permanent top bar.',
  },
  {
    slot: 'sectionAction',
    what: 'the `action` of a `SectionHead` or a titled `Section`',
    allow: ['outline', 'destructive', 'danger'],
    size: 'sm',
    why: 'One rung down, because a section heading is one rank down and its action should not outweigh the page\'s. `default` is missing on purpose: the page gets one ink action, and a section that claims a second one takes the first\'s meaning with it.',
  },
  {
    slot: 'dialogFooter',
    what: 'the `footer` of a `Dialog`',
    allow: ['default', 'primary', 'secondary', 'danger'],
    aside: ['quiet'],
    size: 'full',
    oneInk: true,
    why: 'Every footer has exactly one filled act: the confirm, `default` — or `danger` when it destroys — never none (three text buttons with no default) and never two. A lone button is that act, filled: a lone `secondary` is a dialog whose only answer looks like the lesser one. Every other button there is `secondary`, the grey plate, whatever it says: Cancel, Keep, Close, a second way forward. `quiet` and `outline` are refused beside the act, because three looks for one answer is what this rule ended; a link or a small tool in `footerAside` is `quiet` or `secondary`. Write the proceeding action first; the footer is `row-reverse`, so it paints rightmost and is the first a Tab reaches. A disabled act is dimmed toward the sheet, never faded to half opacity. `destructive` is not allowed: soft red text is a page\'s remove action, not a confirm\'s act. Nor is `ghost`: its ink is the full foreground, so beside the confirm it reads as a second answer of equal weight. The audit reads every branch of the footer and its `footerAside`.',
  },
]
