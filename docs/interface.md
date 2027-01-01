# The interface

*[architecture.md](architecture.md) is the machine; this is what the person
sees, and why each piece is shaped that way.*

The subject is a multi-agent engineering desk. Its one job: reveal what every
agent is doing and what changed, before the developer sends another
instruction.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="images/app/conversation-dark.png" />
    <img src="images/app/conversation-light.png" alt="The window: a sidebar with Teams, Flows, Agents, Customize and Dashboard above conversations grouped by project; the transcript and composer in the middle; and Conversation, Plan and Trajectory panels on the right." />
  </picture>
</p>

The regions are named in the next section, and every surface below has its
own. The [Flow guide](flows.md) illustrates a Team board, and the [Dashboard
guide](usage-dashboard.md) shows its overview.

The desktop can sample Host time over its authenticated connection to qualify
usage freshness when the two machines have different clocks. The reading is
current only when the whole sampled interval is current; uncertain reset and
age wording is withheld. With an older Host, or while the sample is unavailable,
the last reading remains visible with its currentness unverified. Older Hosts
and clients remain compatible.

## Panels

### Insight

Cost beside a wrapped receipt and project usage are accounting views, not a
verdict on an Agent. They name source, age and qualification beside each
number. Unknown is visible; it is not styled as free. Historical partitions
(Goal, Agent and Seat) are alternate views of one total,
never contributions to add together.

Four areas — the **sidebar**, the **main content area**, the **right panel**
and the **bottom panel** — and one model behind all of them. A feature is
mounted into an area rather than built for one, so Changes can be the right
panel's tab, the bottom panel's tab, or a docked section under the session tree,
and the component cannot tell which.

| Area | What it holds | How it is sized |
| --- | --- | --- |
| sidebar | the session tree, then a stack of docked panels above the account row | a width |
| main | the active destination: one conversation, or one room | fills remaining content area |
| right | a stack of docked panels | a width |
| bottom | a stack of docked panels — a terminal starts here | a height |

Every docked panel wears the same furniture: a tab per view, a panel icon button
that lists the areas this view may move to and the two ways to split its stack,
a zoom button, and a collapse toggle. **The controls belong to the panel, not to
what is inside it** — that is the rule that lets the same component be drawn in
three edges.

The title bar can also put the right panel away without emptying it: its toggle
then carries a badge for the number of views waiting there. A split that would
leave either half below its minimum size stays disabled and tells you the size
it needs and the size this panel has.

### Reading another conversation

**Open on the right** in a conversation's sidebar menu opens one transient,
read-only transcript beside the current work. Its title and agent identify the
conversation; Close or Escape returns to the previously selected tool. Selecting
another tool or changing the main subject dismisses it. Opening a file in
Editor mode also dismisses the reader when it would cover the file. A docked
reader stays open beside the file. The main composer,
workspace and keyboard commands still belong to the main subject. The reader
has no composer or session actions. It reads the saved body and then resumes the
conversation for live updates; resuming can reopen a runtime or restore a
missing worktree. Read and resume failures are shown with Retry, retaining any
body already available. The reader is not restored after a window restart.

### Reading changes

Before a draft has its first message, Changes stays disabled with
**Available after the first message** on hover. Activity appears as work is recorded.

The turn card and Changes label a reported file path **Outside** when it is
outside the known open workspace and conversation roots, and **Location
unknown** when its spelling cannot be placed. The folders a conversation was
given beyond its own, a repository its project links among them, are
conversation roots. These are lexical labels, not access decisions. Turn counts describe observed edits; Git counts describe the
current working tree. Both the turn card and Changes summarize outside files;
filtering Changes narrows its displayed turn total and outside count.

Where a conversation's folder is gone, its turn cards keep their files and
counts and drop **Undo**, **Redo** and **Review**, saying why in one line: "Undo
and Review need this chat’s folder, which is gone." The file rows cannot be
opened, and a sentence about what a commit left out or took in is still said,
with nothing to press. **Undo the last turn** and **Request independent review…** are greyed in
the conversation's menu with **This chat’s folder is gone**, as is **Review
uncommitted changes**; **Commit the changes** and the palette's **Review
changes** are not offered, and the Changes panel's **Open review** is greyed.
The same holds where the agent still has the conversation open and its message
box stays. Putting the folder back, with **Recreate worktree** where the branch
is still there, brings them back.

**Revise this hunk…** on the review page returns to the conversation, puts the
quoted hunk into its message box and leaves the cursor there, even when the
review was opened from a docked Changes panel.

In a file's diff in Changes, and in each hunk on the review page, the line
number is a button: click it to pick that line, Shift-click another to pick
the range between them. A bar over the diff counts the picked lines and offers
**Quote in message** and **Clear**. Quoting puts the lines into the
conversation's message box as `path:first–last` over a fenced `diff` block, so
the agent gets the file and the line numbers with the text; a removed line is
numbered by where it was and marked *(before the change)*. A long selection is
cut with an ellipsis rather than flooding the box. A diff that is only read —
a turn's card, a history view — has no line buttons.

Diffs wrap at word boundaries by default. If an identifier is wider than the
available code column, scroll within the diff to read it whole.

For a conversation's own changes the bar also offers **Add note…**: a field
opens under the last picked line, for what should change there, and stays
beside those lines while the agent is still writing the file. **Add to
notes** keeps it with the others (**Send note to agent**, the one primary
button, sends it now). So the note can be found without knowing the line
number is a button, each code line shows a note icon in a narrow column of
its own between the line numbers and the code while the pointer is over the
row or the button has the keyboard (Tab reaches it after the line's number);
it never covers the line's own +/− mark. It picks that line, or keeps a pick that already covers
it, and opens the same note field. Neither was found unaided in a usability
sitting, so until the first note is added, or **Got it** puts it away for good
(a `once` notice the host remembers, which Settings › Notifications can turn
back on), the first such diff on screen opens with
one quiet line: *Click a line number to add a note for the agent. Shift-click
picks a range.* While lines are picked their actions take the tip's row, which
stays as tall as the taller of the two, so the lines do not move between a
click and the shift-click that extends it. **Quote in message**
and **Add note…** each say on hover what they do — a quote goes into the
message now, a note waits with the others until they are sent — and a file's
**Revise…** says it asks about the whole file and points at the line numbers
for particular lines. The notes of a conversation collect above its diff, in the panel and
on the review page alike, with a button per note to remove it. **Send notes to
agent** sends all of them as one message — each with its file, line numbers,
quoted lines and note — through the message box's own queue, and empties the
list only when the agent took the message.

When Review opened from a conversation and shows its checkout, **Walkthrough**
sits beside **Files**. **Write a walkthrough** adds one message to the original
conversation. If the agent is working, the request waits in that conversation's
queue and can be cancelled from Review. The conversation shows the request and
the agent's short reply.

The stops follow the agent's reading order. Select one to read its explanation,
which stays beside the stops, and highlight its lines in the diff. Select a location when a stop has several.
**Previous** and **Next**, or **J** and **K**, step through the stops. Line notes
work in the highlighted diff. Review reports how many locations it could not
match and lists the files and changed lines it did not cover under **Not in the
walkthrough**. A replaced line counts as covered with the lines that replaced it. **Files** still has the whole change, and its keys still step
through files.

It covers everything, or what is staged; from a narrower view, **Walkthrough**
goes to everything first. The walkthrough is saved for the comparison it explains. If the comparison changes, **Out of date** appears and the old
explanation stays readable. Locations that can no longer be matched lose
their links. **Write it again** asks for the new comparison. If the answer
could not be read, **Try again** sends a new request.

The menu at the head of the review page names what is shown:

- **Everything since this conversation started**: its commits, and what is not
  committed, staged files included. Where part of its work is merged already it
  is **Everything not in main yet**. A folder with no conversation has **Not
  committed** in its place.
- **New since your last message**: what the last answer changed, committed or
  not, as one comparison. What lay uncommitted before that message is not in it,
  also when the answer committed it.
- **New after your message at 14:32**, one for each message that others have
  followed while the page is open: what was new after it when you wrote again.
  Two in one minute have the second too, one from another day its date.
- Each commit made in the conversation's folder since it started, by its first
  line, newest first, up to 50, and each merge made since your last message.
- **Not committed**: each file once against the last commit, whatever part of it
  is staged.
- **Staged**.

An entry with nothing in it is left out. Once work was sent back and answered,
the page opens on **New since your last message** and says so, with **Show
everything** beside it. When that answer changed nothing, or the agent still
works, it opens on everything. In a folder that is slow to read the page does
not wait: after a second and a half it opens with what is known, fills in the
rest, and offers **Show what is new** when that is there.

What is being read stays until you choose something else. A message sent from
the page, a note on a line too, is your last message from then on. What you were
reading stays open, and is named by the time of the message it follows. Every
such answer with something in it is in the menu as long as the page is open,
also one you did not look at, so what was done between two notes is in one of
them. **Show everything** is one press away from each. A view you chose that has
emptied says so and stays as well. The choice is kept on the way to the
conversation and back, until there is another answer. The filter, the file list,
**J** and **K**, line notes and **Revise this hunk…** work in every view. In one
commit, what is quoted names the commit, because its lines are numbered as they
were in it. From an earlier answer it says the time the lines are from, and that
the file may have changed since.

*Your last message* is the last one you sent that has gone to the agent, and it
counts from the moment you pressed Send: what a running turn did while the
message waited is new, because you had not seen it. What an agent, a Flow or the
desk sends (**Write a walkthrough** too) does not count. Changing the words of a
waiting message does not move the moment.

An amended commit or a rebase shows only what is new in it. What came in with a
merge, a pull or a rebase is left out, a helper's branch that the answer merged
itself too; one line names it and leads to the merge, or to History where there
is no merge commit. Where it cannot be told apart (a merge settled by hand,
another branch checked out, a rebase that is half done) the entry is not
offered, and the page says why. The message never waits for the files to be
noted. Where the agent touched something before they were, or the folder took too
long to read, the page says that edits from before may be among the new ones. In
a folder you or another conversation work in too, edits made there since the
message are among them.

The page says what it cannot tell. **Commits made in this folder** stands over
everything, what is new and a commit where commits may be yours or another
conversation's: everywhere but in a worktree that this conversation alone worked
in, and there too when one was made while its agent was not at work. When the
commit the conversation started from is not behind the branch any more, after an
amend, a rebase or a reset, the page says that what was committed since cannot
be shown in one piece and where the commits are; it never says that nothing
changed.

In **History**, a selected commit has **Open review**, which opens that commit
on the review page with all its files. It is there to read only, with no notes
and nothing to revise, when it is known to be from before the conversation, made
elsewhere and brought in, or not on this branch now, and the page says which. A
commit of the conversation's own that is merged by now, a merge it made, and one
past the end of the list are its own. Of any other nothing is said.

The review page keeps its file list — the filter, the totals and the files by
folder — in a column beside the diffs, and the column stays in view while the
diffs scroll (taller than the page's scrolling box, it scrolls on its own). Where the page is
too narrow for two columns the list comes first, above the diffs. **J** goes
to the next file and **K** to the previous one, from whichever file is at the
top of the page, so scrolling by hand and then pressing J carries on from
there. Above the first file J goes to the first, and at the end of the scroll K
steps back from the last file even when it is too short to reach the top;
neither runs past the first or last file. They are plain keys of the
page, answered only while it is the page in view and only when nothing that
takes typing — the filter, a menu, a dialog — has the focus, so they are not in
the window's ⌘ table on the Keyboard shortcuts page.

In the Changes pane, an open file row offers **Stage** (**Unstage** in the staged
view) and **Discard changes…**, and each section header offers the same for all
its files (**Stage all**, **Unstage all**, **Discard all…**). A conflicted file
offers neither. Staging
changes only the index. Discarding asks first, names the file, and says
HarnessDesk cannot bring the changes back; a new file goes to the Trash instead,
where it can be put back. A new folder shown as one row and a submodule (its own
repository) offer Stage but no discard, and **Discard all…** leaves them out. The
staged view has no discard. The review page stays a
reading surface.

While a merge is stopped on conflicts, Changes reads it as a merge. A
conflicted file opens as its conflicts rather than as a diff: one row per block
with its line and **Keep current**, **Keep incoming** and **Keep both**, the
sides named by branch (the one checked out, and the one coming in, read from
git's merge message where the markers carry only a commit id), a diff3 base
shown between them, and a count ("2 of 3 conflicts") with previous and next.
Each choice is written through the editor's own save, against the file as it
was read; a file that changed on disk in the meantime is read again and nothing
is written. With no markers left, **Mark resolved** stages the file, which is
what git counts. The merge's other files — the ones git staged by itself, and
any conflict already marked resolved — stay listed under **Staged for the
merge**, and open their staged diff; with no conflicts left the working tree
reads "No conflicts left. Commit to conclude the merge." The commit that
concludes a merge, cherry-pick or revert starts from git's own message for it
(its comment lines left out), unless something was already typed. A conflict
raises no lasting notice: the Git pane's conflict bar says it in git's words
and goes on the next read once nothing is conflicted and no merge,
cherry-pick or revert is waiting to be concluded; a merge started from the
Merge dialog says its outcome once, as a passing line, and opens Changes.
When a checkout, pull or merge would write over a file of the person's that Git
does not track, ignored or not, the action stops and names it. The same check
applies when applying or replaying changes, stashing, discarding, aborting a
merge, and committing one whose automatic stash comes back; with
`submodule.recurse` on it looks inside the submodules too. A file that already
has the very content Git would write is named like any other. Where a rebase
cannot tell which files go into a folder renamed on the way, it names the
folder. Only a hard reset can go on: its dialog names the files, lists them all
when there are more than five, and its button becomes **Overwrite and reset**.
A press within the first moments of that question is not taken, nor is a held
key: a double click on the button before it is no answer. It is a yes to those
files as they were: one that is new or has changed is asked about again.

When Git sets uncommitted changes aside by itself for a merge, pull or rebase
and cannot put them back cleanly, the outcome says that they conflicted, names
the stash that has them and says how to apply it. A merge that landed is a
success all the same: a Team's merge is saved as one, and that sentence stands
beside it, on the notice after a merge back, in the Run's answer and in the
comparison's summary. Nothing drops the stash but the person. A rebase that
stops says "nothing changed" only after the disk was read again, ignored files
included.

**Apply**, **Apply and drop** and **Drop…** in a stash's menu act on the stash
that is on screen, wherever it stands in the list by then: all worktrees share
one list, and an agent may have stashed since. If it is no longer there, the
action says that the list changed and the list is read again.

A checkout on no branch can have commits that no branch, tag or remote has. A
switch from there, to a branch, a commit or a new branch somewhere else, says how
many there are before it moves. In History the question takes a name: **Keep and
switch** makes that branch first, **Leave them** goes without exactly those: with others
there by then, it asks again. In the branch
menu the sentence stands above **Create and checkout new branch…**, which takes
them along. "Bring it back" is refused for such a main checkout.

With `submodule.recurse` on, Pull also moves the submodules to the commits the
project names, as `git pull` does, and says which it updated and which not.

The bar follows the checkout, not the pane's own verbs: History opened on a
checkout that is mid-merge — a merge run in a terminal, by an agent, or before
a reload — raises it on its first read, with **Ask a runtime to fix this**,
**Open Changes** and, for a merge, **Abort merge**. With nothing left
conflicted it reads "A merge is underway; commit to conclude it." When the
checkout is not the folder of the conversation in front, the bar starts with
that folder. Dismissed, it stays away until the checkout is clean or a
different merge is underway. **Open Changes** — on the bar, and the
uncommitted-changes row above the commits — opens Changes on the folder
History shows, which need not be the conversation's; that Changes leaves out
the conversation's turn, and opening Changes from anywhere else points it back
at the conversation. A reload also points it back.

Changes and the review page follow the working tree, not only agent turns: they
re-read when a turn ends, when the window comes back or becomes visible (an
edit in your own editor), and every ten seconds while the window is in front
(a git command in a terminal; a rewrite of a file that was already modified
shows within thirty seconds). Review marks a cached patch **Updating…** while
it reads again and clears the file filter when you leave. Changes shows a
loading message while Git checks the tree after a turn. A hidden window, or a
review page that is not the one in view, reads nothing.

Diffs wrap by default in the side pane and at full width. Modified lines keep
their red/green ground and emphasize changed words with a stronger band on
both sides. Line numbers, file paths and `+N −N` counts remain visible. A
wrapped line's continuation hangs under the line's own indentation, so wrapped
code keeps its shape, and a new or deleted file draws only the one line-number
column it has, leaving the rest of a narrow pane to the code.
The diff header's **View options** (⋮) menu saves **Word wrap** (on),
**Highlight changed words** (on), and **Hide whitespace changes** (off) as
personal preferences. Whitespace hiding omits paired lines that differ only
in whitespace without renumbering the remaining lines. Multi-file patches
also offer **Collapse all files**, **Expand all files**, **Show files** (on)
and **Group files by folder** (off); hiding the file list keeps the patch's
individual file headings and counts. The patch reader currently uses unified
rows; it has no side-by-side mode.

### Editor mode

A conversation's files have their own window mode. The two icon buttons at
the right end of the left column's top row switch between Conversation and
Editor; **⌘G** does the same from the editor. The switch stays greyed on a
Team, draft or other destination, with the reason only on Editor’s hover title, and is absent in
Settings. Leaving the conversation returns the visible window to Conversation
mode; returning restores its editor state.

Editor mode replaces the Sessions list with an **Explorer** rooted at the
open conversation's folder, including its worktree. **All / Changed** filters
the tree; Changed starts selected when files differ. Git letters and colours
identify changes, and **Go to file ⌘P** searches that folder. The
highlighted match opens on Return. Use the arrow keys to change the match.
With the sidebar hidden and no tabs open, **Open file** brings up the search.
A single click
opens an italic preview tab that the next single click replaces. Editing or
double-clicking keeps it. Tabs, selected views and the Explorer's filter are
kept per conversation; unsaved text stays in the running window.

Main shows the active file. Markdown opens in **Preview**, with **Edit**
leading to **Source**. CSV and TSV files open in a table with a fixed header
and row numbers. Scroll sideways to see more columns or switch to **Source**
to edit. Other plain text files start in Source. **Changes** appears only
for a file that differs from HEAD and shows editable added and removed lines.
The file bar offers **Unsaved · Save ⌘S** only while dirty. Saving is explicit
and checks the read hash. A change on disk reloads a clean file quietly; an
unsaved file offers **Compare**, **Reload** and **Keep mine**. Closing a dirty
tab asks **Save**, **Don't save** or **Cancel**. **Minimap**, off initially,
is an editor setting in Settings › Appearance.

Selecting text inside an answer, or one of your own messages, in a conversation
offers the same **Quote in message ⌘L**. It adds the selection to that
conversation's draft as a Markdown blockquote after a blank line, whatever the
draft already holds, and leaves the cursor at its end. The words are plain text
with zero-width and control characters removed, and a long selection is kept
whole. A selection that is empty or reaches outside the messages offers nothing,
and Escape dismisses the action. In a pane showing several conversations the
quote goes to the one the selection is in.

The right panel adds **Conversation** first in its tool row and selects it
on entry, with the same transcript and composer. Details, Changes, Activity
and Browser continue to follow that conversation. The conversation title in
the main breadcrumb returns to Conversation mode. Selecting text in Source,
Changes or Markdown Preview offers **Quote in message ⌘L**, which inserts a plain
text quote with its file and known line range into that composer's draft,
opens Conversation and focuses the draft without sending it. In the editor a
line number picks its line, and Shift-click extends the pick, as in the
Changes panel's diff. On a conversation's own Changes view the same floating
action also offers **Add note…**: the note joins the list the Changes panel
keeps, which shows above the editor with its **Send note to agent** button.
There a narrow gutter beside the line numbers shows a **+** on the line under
the pointer and on the cursor's line; pressing it, or **⌥⌘N**, picks that line
(or keeps the pick that covers it) and opens the floating action on its note
field.

**Review** on a turn's changed-files card opens the Changes tool beside the
conversation, leaving the window's mode and the two sides where the person put
them, and lands on the turn's first file wherever it now is: this turn's
patch, the not-committed tree, or what has been committed in the
conversation's checkout since it started. When the card counts commits, Review
lands on the committed section instead and opens every file of them, or, past
twenty, lists them all closed. Changes names those three apart —
**This turn**, **Committed since this conversation started** (`git diff` from
the conversation's review base to HEAD, read through `session/reviewBase` and
`git/diffRange`) and **Not committed** — so an agent that commits its work
never leaves the panel reading "No changes yet". The committed section is
shown only while HEAD is after that start (`git/isAncestor`): in a project
folder the conversation shares, a checkout of another branch or a reset would
otherwise pass that branch's difference off as the conversation's work. Its
name says "since this conversation started" rather than "on this branch"
because in a shared folder the person's own commits land there too. In one of
HarnessDesk's own worktrees with a branch to merge into, the section is
**Not in main yet** instead, and is exactly what the merge would bring: it is
measured from where the two branches last met (`met` beside the start). So what
came in with **Bring main in first** is not shown as this conversation's work,
and what is merged already is not shown again. With nothing left it reads **No
changes that main does not have**. Where another conversation committed in that
worktree before this one began, a writer before its reviewer or a chat before
the one that carries on, the two are kept apart: what this conversation
committed is listed under its own name, and **Not in main yet** below it only
says how much the whole branch holds, with **Show**. **See changes** opens it,
since the merge takes all of it, and **Open review** then opens on it too.
**Review** on an earlier turn's card finds that turn's commits when they are
merged by now, and lists them as **This turn’s commits**. Only what is about a
merge is measured this way. The walkthrough, the independent review, the
phone's changes, a brief's changes and the Explorer's filter go by what the
conversation did since it started, merged or not. A read that fails says **Could not read the committed changes** instead of
"No changes yet". The review page and the Explorer's Changed filter show the
committed files too, and each of those diffs takes line notes. Every review
page carries **Back to the conversation** (or **Back to the Team**) at its head,
after the view it chooses, whether it holds a long diff, a clean tree under
committed work, or nothing at all (**No changes yet**). It is the same way out
Escape and ⌘W take, and it does not depend on where the keyboard is: a terminal
holding the focus keeps Escape for its shell, while ⌘W still leaves the page.
Escape leaves it even mid-turn: a composer the page covers never takes the key
to stop a turn nobody can see. The hover titles of **Review first** on the merge card and
**Revise…** on a Changes row say where they lead. A transcript file link opens Source:
`path:12`, `path:12:4` and `path#L12` at line 12, a range (`path:12-20`,
`path#L12-L20`) at its first line, and a bare `path` at the top of the file.
Relative paths and local `file:` URLs resolve within the conversation's
checkout, including Windows drive-letter paths. Where that folder is on a
Windows drive, a link may also be written as the path itself
(`C:\work\demo\a.ts:12`, `C:/…` or `/C:/…`) or as a relative path with
backslashes (`src\main.ts`). A column is accepted and the file opens at the
line. A file outside the conversation's folder is not opened.
**Pop out** from the Changes tool's file view transfers the
same file, chosen view and unsaved document into a kept editor tab.

### Two kinds of tab, and one row where possible

Some tools have documents of their own: the browser has pages, and they get a
tab strip that is the browser's, not the workbench's. Stacked under the panel's
strip that is two rows of near-identical tabs, which is what the browser looked
like at first — and two expand buttons besides.

The rule that fixes it: **a view that draws its own header and is alone in its
stack gets no strip at all.** Its header is the only row, and the panel's verbs
sit at the end of it, behind a divider that separates what the tool can do from
what can be done to its panel. Give that panel a second view and the strip comes
back, because now it has something to say.

A view opts into this with an explicit chrome declaration, which is a promise to
render the panel's verbs in its own header. The browser, terminal, repository,
file view, and preview pane all honor this; when any of them sits alone in a
stack, the panel's outer tab strip steps aside.

An active tab is a filled pill, the way the browser's own strip and the
terminal's draw theirs. An underline is for switching between views *of one
thing*; these switch between different things.

### Where views are summoned from

A view declares its own entry points — a command for the palette and slash
invocations, a menu entry for the conversation header's View group, or a tree
entry for the sidebar — and the interface generates both ⌘K and the menus from
those declarations. Before this they were written where they were used: Changes
had six entry points, Trajectory had one reachable only from a menu you could not
see until a panel was already open on something else, and the repository, the
board and the room had no header control at all.

A view that needs an argument — a file, a preview — declares neither and keeps
its own command, because "open *what*" is not a question a list can answer.

### Menus and row focus

Pointer hover and keyboard focus use the same row fill, eased on the fast
motion step. A page row keeps its focus ring as well, since Tab travels the
whole window. Inside a menu, arrow keys travel the plate and the fill is the
focus mark; no ring surrounds the row. A refused menu row stays unlit under
the pointer but remains reachable by the keyboard, with the fill and its
reason visible. It cannot be activated.

Menus and other floating surfaces share one entrance and exit motion,
including the model picker, select, hover card and tooltip. Reduced motion
follows the system preference.

### The window's edge rows

`--hd-bar-h` (44px) is the height of every row that touches the top or bottom of
the window: the conversation's header, a tool's header, a panel's tab strip, a
panel's status line, the account row. They meet across column borders, and a
rule that steps where two of them touch is the first thing the eye finds. Their
contents share `--hd-bar-gap` and `--hd-bar-pad`, and the words in them — a
title, a wordmark — sit at `--hd-bar-ink`, which is that padding plus what a
control composes around its own label.

### Splitting a panel

A docked area holds a *tree* of tab stacks, not one flat strip, so two of its
views can be on screen at once: the diff beside the terminal, or changes above
activity. When a stack holds two or more views, the panel icon button offers
**Side by side** or **One above the other** to split the stack and move the
active view into the new half; the seam between them is draggable, and closing
the last tab in a half closes that half.

The direction belongs to the **split**, not to the area — which is why it is
not a setting. An orientation flag on the right-hand side could say "this
column is a column" and then could not say "a row inside its lower half",
which is the very next thing anyone wants. Because a container can contain
another one, the right panel can be a column whose lower half is a row.

Moving a panel is a drag of its tab, or a choice in the panel menu, which is
built from the view's own declaration: a destination that would be refused is
never offered. A terminal will not go in the sidebar; a wide table will not go in
a 280px column.

Where a view *opens* is its declared default area, and the choices reflect how
each tool is used:

- The **browser** opens on the right: a page is nearly always something the work
  is being done *from*, and the conversation is the work. The bottom dock cannot
  hold it because bottom trades height for width, and a page a few rows tall is
  not a page.
- The **terminal** starts in the bottom panel, where a wide shell can use the
  full width of the window, though it can move to the right.
- **Inspectors** (Changes, Trajectory, Agents, Activity, Background tasks) open
  on the right beside the conversation, but can dock to the bottom or the
  sidebar.
- A **conversation** opens in the middle; Editor mode shows its files there
  and its transcript in the Conversation tool on the right. The main area
  follows one conversation, or one room. Reading
  multiple agents concurrently is answered by the **Room**, where member
  columns display several transcripts side by side under one roof, headed by who
  they belong to.

**Expanding** has two scopes, and they answer different questions. *Fill the
content area* leaves the sidebar standing, because changing conversation is
still a thing you do; *fill the window* takes that too. Pressing the same
scope again hands the room back. Nothing is unmounted while it is out of
sight — a diff mid-read, a shell's screen and a page's history all survive.

The **sidebar gives way first** when the window cannot fit its column, a
400px reading column and the drawn right panel at its committed width. The
sidebar floats through the same button, ⌘B and palette path as in a narrow
window. The right panel then covers the main area only when fewer than 400px
would remain beside it. At 720px with a 280px panel, the sidebar is away and
the conversation keeps 439px beside the panel; at 700px it keeps 419px, and
from 680px down the panel covers it. Dragging the right seam also preserves 400px
for main while the sidebar column stands. Zoom still takes its existing area.

Collapsing keeps the views and shows the tab strip, which is the way back. The
right panel is the exception: a column has no resting state as a horizontal
strip, so putting it away hides it, and the control that opened it is the way
back.

In the terminal, Tab belongs to shell completion. Press Escape, then Tab within
1.5 seconds to move focus to the panel controls; Tab without Escape stays in
the terminal. **⌘J** goes straight back to the message box, from the terminal
or any panel: a shell passes a Command chord through, and none binds this one. A lone Escape is sent to the shell immediately. Because the
Escape-then-Tab chord is reserved briefly, a shell binding for Escape-Tab
(such as readline's completion binding) cannot use that chord during the
window.

Sizes and arrangement are saved per project.
[the panel decision](decisions.md#one-panel-system-and-a-feature-never-knows-where-it-is) has why this replaced four
separate layout mechanisms, and what was learned from VS Code, JetBrains and
Zed on the way.

## Window chrome

**Show Terminal**, from the palette or a menu, opens in the chosen project
folder, including while a page is open. A conversation uses its own checkout;
Project settings and Changes review use the project they name. Without a
chosen folder, the command asks for one. Where the work already has a
terminal, Show Terminal brings that one back and puts the keyboard in it
rather than opening a second, and while it is showing the palette offers
**Hide Terminal** in its place (⌃`, as the bar's terminal button does).
Hiding the terminal, by that entry, its button or ⌘W with the keyboard in it,
puts away the terminal alone: beside a Browser or Changes tab only the
Terminal tab goes and the tools pane stays on its neighbour; a terminal alone
in the pane takes the pane with it. Its shells are kept either way.

The window has no status bar. The seat menu carries plan usage and scoped
Open usage / Sign in actions; background tasks lead Activity, whose tool button
has a dot while any task runs. Connection trouble is a Banner at main's top,
with five quiet seconds at startup and no notice while connected. A native
update advisory is one action row above the seat. More carries Terminal and its
Control-backtick toggle; the terminal stays at main's bottom.

The update row reads **Restart to Update (x.y.z)** once an update is downloaded.
From the press it reads **Updating, restarts by itself** and takes no second
press; macOS may still be unpacking the new version, which takes minutes. The
application menu's item and the button under **Settings › General › Updates**
read the same, wherever the press was made: those three, or **Restart Now** in
the dialog that offers it. A restart offer still open closes. The app can be used
meanwhile.

With a turn running or a message on its way, the press first asks what Quit
asks, in the same words and with the button **Restart to Update**; new chats a
window is still starting are counted as Quit counts them. **Cancel** changes
nothing. **Restart to Update** goes on as above, and nothing is asked again, not
when the restart comes and not for a chat that starts work meanwhile. It asks
with **Keep agents running** on too: the restart stops the agents either way.
With nothing at work the press goes at once. While this question or a quit's is
open, another press does nothing.

Until macOS has unpacked the version no restart has been asked for, so a quit of
yours is an ordinary quit: it asks about work going on, and with **Keep agents
running** on it finishes that work in the menu bar. Either way the press is
withdrawn, nothing restarts on its own, and the row offers the restart again if
you stay in the app or open it again. The update then installs when the app
quits, without opening it again, if macOS has finished unpacking by then; if it
has not, a later start downloads or finds it and offers it again.

If the install fails, the row offers the restart again and a dialog gives the
reason; the next press tries again. On macOS only the system's own updater says
that an install failed, so an error beside it leaves the install going. The offer
also comes back after ten minutes with neither a restart nor a reason, counted
again from the moment the restart is asked for.

Hide-sidebar, back and forward sit on the title-bar row beside the macOS
traffic lights, and move into the header of whatever the middle shows — a
conversation or a room — whenever the sidebar is not standing beside it: put
away, floating over a narrow window, or hidden by a panel given the whole
window, where showing it gives the panel the content area instead. Only the
middle's own header takes them; a conversation docked beside it, or a member's
column in a room, does not draw a second set. The native default sidebar keeps
the toggle, Search and both arrows beside the mode switch without reducing
their targets. When the sidebar's lead cannot fit the arrows, both move to
the main bar's lead; they return as soon as the sidebar has room.

**Nothing renders under the window buttons**, and *which* row that constrains
moves: the sidebar's title bar while the sidebar is up, a conversation's header
when it is away, a repository's or a terminal's own header when one of those
fills the window, a panel's tab strip when it wears one. So it is answered once
rather than per header — `cornerArea()` names the area holding the window's
top-left, the workbench marks it, and every row that can land there starts
after `--titlebar-inset`. The browser build sets no such mark and indents
nothing, having no window buttons to clear.

**⌘K** is the way through the app without more chrome: actions, projects
(opened as the working folder, with their conversation count), Agents to
start as, runtimes, sessions, files (through the runtime's own search), and
slash commands, grouped and scored within each group. In a group, the entry
whose title is exactly what was typed comes first, then titles that begin with
it, then the rest, whatever a match inside a conversation adds; the same exact
title twice is newest first. Case and spaces at the ends do not matter, and
slash commands keep their own order. A chat found by its title opens as it was
left; one found only inside opens on the words that were typed. A
query of several words also finds an entry when each word that means something
is somewhere in its label, keywords or hint, so a sentence of what the person
wants reaches the command: *have another agent review the work* finds **Start
with a team**.

**⌘F finds in the conversation**: a bar under its header counts the matches in
the transcript, collapsed work and tool output included (a fold that holds a
match opens while the bar does, and folds back when it closes), Enter and ⇧Enter
walk them and Escape closes. In a long conversation the turns out of sight are
counted from what they say, so the bar reads **Searching…** for a moment and then
the count, and going to a match draws its turn. A conversation chosen from ⌘K
because of a word in it opens with that word already found. The Browser pane keeps ⌘F for its page.
A focused terminal keeps it for its own output and scrollback, in a find bar in
that pane; on Windows and Linux its key there is Ctrl+Shift+F, and Ctrl+F goes
to the shell. Settings › Keyboard shortcuts lists it under In the terminal.

**Your messages** is a list button in a conversation's tool area, shown once
the person has sent six messages or more. It lists each message in order by its
first line (truncated) and, where the turn has one, the time it was sent;
choosing one scrolls the transcript so that message is at the top and paints
it for a moment in the find highlight. Jumping releases the streaming tail the
way scrolling up does, and a list that grows while an answer streams never moves
the view. It is read from the conversation's turns, so it works in any pane or
tile. **⇧⌘↑ and ⇧⌘↓** step to the start of the message you sent that is at the top of the
transcript (or the one before it, when already at its start) and to the next one; they answer in the conversation the
keyboard is in, and not while focus is in a text field, where they select to
either end. ⌥⌘↑ and ⌥⌘↓ stay the sidebar's.

**A conversation stays where it is read.** At its end it follows an answer as it
is written. Scrolling up, selecting, or going to a message or a match lets go,
and from then on only two things take the reader to the end: **Jump to latest**,
and a message they send themselves, from any box or button in the app. A turn that
a queue, a schedule, an agent or a phone started leaves them where they are.

**A long conversation opens on its end.** From 128 turns on, the last sixteen are
drawn at once and the rest keeps its room, so the scrollbar and every place in
the chat are right from the start. The others are put in while nobody types,
scrolls, drags or waits for an answer; one that is scrolled to, chosen or found is
there at once. The dashes beside it (**Jump to a message**) stand for the whole
chat: one for each thing said while they fit, and past that spread evenly from the
first to the last. Selecting all, copying, printing and a screen reader have the
whole chat.

**⌥⌘↑ and ⌥⌘↓** step to the previous and next conversation, and **⌘1 to ⌘9**
go to the nth, in the order the sidebar lists them: Pinned, then each open
project newest first, then Chats. Team seats follow their roster order at the
Team’s position among loose conversations; choosing one reveals its Team. A
project the list has folded is skipped, and the order is the same with the sidebar folded away. The arrows wrap at the
ends. A rename — the sidebar's, a conversation's or a Team's — opens with the
current name selected.

**⇧⌘U** goes to the next conversation that needs you: those waiting on an
approval or a question first, then the unread ones, each group in that same
order, starting after the open conversation and wrapping. Pressing it again
moves on to the next. With nothing waiting it stays put and says "Nothing needs
you right now." It is also in ⌘K as **Next conversation that needs you**.

**⌃Tab goes back to the conversation you were just in.** The window keeps the
conversations it has been in, newest first, in memory and per window, twenty at
most; one that is gone or archived is skipped. Pressing ⌃Tab and letting go
toggles between the last two. Holding ⌃ and pressing Tab again walks further
back, opening each conversation on the way, and ⌃⇧Tab walks the other way.
Letting go of ⌃ ends the walk, and the conversation it stopped on becomes the
most recent. There is no on-screen marker: each step opens its conversation, so
the open conversation is the indicator. The chord is left alone while a dialog,
menu or popover is open (the floating sidebar does not count), and in the terminal,
which keeps Tab for its shell. A held Tab is one step, not a spin. It
is listed on Settings › Keyboard shortcuts as Recent conversation.

**⌘[ and ⌘] step back and forward** through what the middle has shown — a
conversation or a room, in any project; a step to a conversation in another
folder opens that folder, as a click on its row does — and `/back` and `/forward` are the same pair in the
palette and the composer. The title row's arrows do the same thing; when they
cannot fit beside the sidebar's native corner they move to the main bar
instead of disappearing. The keys do not depend on that room. While a
browser pane is the one you are working in, the same two keys step that
page's history instead, as its other browser keys do. A file editor answers
the pair too — there they outdent and indent — and while it has focus it keeps
them: a chord the surface you are working in has already answered is not the
window's to run a second time. Nothing that merely holds focus claims them,
so the composer, a filter box and an empty desk all still navigate.

## The sidebar

The sidebar column has three parts: a **header** with the title bar, brand and
everything-search, then New session and five navigation rows; one scrolling
**content** area for the list controls and conversations; and a **footer** for
docked panels, notices and the seat.

**New session** starts a draft in the current project with the default runtime,
in one click, just like ⌘N. In a repository with a commit, the draft defaults to
**New worktree**: the first message makes a checkout and branch of its own from
the known default branch, named for the words that say what the task is: an
orienting first clause ("Read the README and …") and filler words are skipped
(`harnessdesk/add-readme-install-steps`; a message the slug cannot spell keeps
an id name, and a repeat gets `-2`). **Local** and an existing worktree are explicit choices;
non-Git folders and repositories before their first commit keep their folder.
An explicitly opened linked worktree or repository subfolder also keeps its
selected location. Unread Git facts show **Checking Git…** until the place is known.
The details panel's **Starts in** reads the same choice: on the default it names
the folder the worktree is cut from with a **new worktree** chip and the branch
as **New branch from main** (Planned), never the project's own branch, so the
panel and the composer's chip cannot disagree about where the work lands.
The always-visible ⌄ beside it opens **More ways to
start**: Open folder…, New Team… (⌘⇧N), New worktree… and any existing worktree. A
worktree choice points the draft at that checkout; nothing is made on disk
until its first message. The project’s right-click menu also offers **New worktree…**,
for that project, including one with no sessions yet. A folder outside git keeps
the row disabled with its reason. Before a repository has its first commit, New worktree…
is replaced by **Make a first commit to work in a worktree**, with a **Commit**
button that opens the existing commit flow. After that commit the normal
worktree choice returns. Menus re-read the checkout when opened, so commits
made by an agent or terminal also restore the choice. This applies to the
composer and project menu too. With no project open, the composer keeps an enabled text box and a **No folder**
control in its toolbar. Its menu lists **No folder** first, then **Choose folder…**,
which uses the same folder picker as the + beside Projects. Sending without a
chosen folder starts immediately in a fresh host-created directory under the
chats folder; it opens no picker. The control's hover title names that location.
Choosing **No folder** clears a prior choice without losing the draft.
New Team opens the shared dialog with its task, searchable Flow picker, roles
and optional Done when. A seat's runtime, model and effort are three lists open
side by side in one panel. The automatic runtime supplies its models
immediately; changing a model or effort makes that seat explicit. **How it runs** is the same drawing the Team
opens with, whole and without canvas controls, and each step's seat button stands
in one column above it. Escape closes an open panel before the dialog. Just a Team opens a shared board without fixed steps. Its card stays
in the first position while the project’s Flows load, so the same click still
chooses it when the catalogue arrives.
**Most used** appears only for Flows that have actually been started on this
desk; the rest stay under **More Flows**. Changing the Flow stays in the dialog
and keeps each draft.

**Teams**, **Flows**, **Agents**, **Customize** and **Dashboard** each have a
full row under New session: the same icon, label and trailing badge grammar as
the conversation list. Their labels truncate with the rest of the row when space
is short; they remain visible at the sidebar's 200px minimum. Customize is one
destination with **Skills**, **MCP** and **Plugins** tabs. Agents and Customize
keep their counts on their own pages; their sidebar rows carry no count. Dashboard shows
an attention count only while a runtime needs attention.
Its Overview hides the Turns tile when no runtime reports turns; a reported zero
remains a reading. A plan card with one window names it beside the headline
reading and draws its meter once. Multiple windows keep their named meter rows.
A row fills when its destination window is open.

**Apps** follows those five rows once a plugin with a screen of its own is
installed, and is absent until then. Each app is a row, sorted by name, with
the name and icon its manifest gives; the desk tints the icon and draws the
row's state itself, so a page cannot set a badge, a count or a colour. A
plugin that was refused at start or stopped after crashing reads **Stopped**
beside its name. The row's marks follow the conversation rows' order, ready
for plugins that ask the person and run jobs: **Needs you** first, then a
failed job, then a running one, with a spinner whose hover names the job, its
progress and the time left. Right-click (or **⋯**) offers
Open, Plugin settings…, Hide from sidebar and Uninstall…. A hidden app stays
installed, in Customize › Plugins and in ⌘K (**Open Video Studio**), and its
page's **⋯** offers Show in sidebar; uninstalling it forgets the choice. An app's
page keeps the desk's top bar (the app's icon and name, a chip saying where it
was installed from — **Built in**, **From npm** or **From a folder**, with the
package or folder on hover — Reload, and **⋯** with Restart, Show its log,
Plugin settings… and Uninstall…) and fills the main area below it. The desk
draws every state in the page's place: **Starting…** after half a second,
**Not answering** with Restart after fifteen, refused with the reason
(**Review and allow** when it changed since it was installed), stopped with
the time it quit, its exit code, Restart and Show its log, **page was closed**
with why and Reload when the desk closed the page, and an offline notice
above the page. The desk shows
any question it asks for the app in its own chrome above the page, with the
page dimmed. In a plain browser an app's page says it opens in the HarnessDesk
app, and the phone shows no app pages. [Extending](extending.md#a-screen-of-its-own) is the
author's side.

The magnifier beside the brand says **Search everything (⌘K)** and opens the
search palette across sessions, files, agents and commands. The funnel beside
**Projects** filters the conversation list by title, including conversations the
list has not loaded yet (the newest 100 names that match on the desk). A Seat
shows under its Team when its own name or its conversation's title matches (up to
100 more by title). The filter finds HarnessDesk's own conversations only; a chat
that only its agent keeps is found in [Imported](#imported-history). Its field
is named **Filter this list**, with the placeholder **Filter by title**. While a
query is active,
a **Filtered** chip stays beside Projects and its × clears the query, so a
short result list cannot read as missing data. The title, list filter and
conversation history all remain in the same sidebar column.

**State belongs to the row.** A running conversation names its activity on hover — Planning, Editing, Testing,
Running or Thinking — and shows a spinner. Needs you and
an error take priority over the spinner; branch, worktree and pin facts stay on hover. A conversation waiting for an approval,
a held queue, an answer or a merge that stopped carries the **Needs you** mark beside its own title;
on hover it says whether your approval or your answer is waited for, or that the merge you asked for stopped. Neither state
moves it into a separate band. A running conversation that has been quiet
shows a still clock. Its hover says how long it has had no activity and that
it may still be working. A request waiting for you comes first, followed by
a failure (a failed background task only once nothing else is running), then a missing folder.
**Show more** counts only quiet conversations hidden under it. The quiet mark is left out of the Needs you count and
shortcut. A conversation that changed agents keeps its original row and shows
the newest agent's activity. Stored conversations say when they last ran on
hover instead. A conversation comes up its list when a turn of it ends, however
long ago it began; reading one moves nothing. Unread loose-conversation output
stays in the Inbox.

**Teams and their Seats.** Each active Team, and each finished Team until it is
wrapped, sits inside its project, one indent step beside the project's loose
conversations. A collapsed working Team shows a spinner; an expanded Team
leaves running marks to its Seats. Before a window has read the Team's Run,
as right after a start, the row goes by the desk's own reading of the Team, so a
stopped Team shows no spinner. Orange **Needs you** means someone
is waiting on you. Blue **New** means news since you last opened the Team:
it became **Ready to wrap**, a Seat has unread activity, or its Run ended.
Opening any Team tab clears blue; the host stores when you looked, so windows,
restarts and the phone agree. Orange takes priority over blue. Its Seats fold underneath,
one further indent step in; the selected Team and the Team owning the open
Seat start expanded, and other Teams start collapsed. The chevron follows the
Team name like a project header's fold chevron, visible while folded or on row
hover or keyboard focus; it reveals Seats without opening the Team. Rows keep
their original edge, with no leading gutter. ArrowRight expands and ArrowLeft folds.
Team and loose-conversation icons align; a Seat icon starts under the Team label.
A Team row’s right-click menu and trailing action button offer the same Rename,
Run again, Wrap and Stop run actions as its header, with the same eligibility
and confirmation questions. They remain available without kept Seat conversations.
Seat rows keep the same 34px pitch and trailing rail as their parent, in the
Team's roster order; activity does not reorder them. A filter temporarily reveals
matching Seats, and the chevron can fold that reveal. Clearing the filter restores
each Team's own stored expansion, including the selected-Team default.
A Seat conversation stays under its Team, including when pinned or waiting.
Opening a Seat conversation elsewhere reveals its project and Team, including
when the Seat works in another checkout. A later deliberate fold stays folded
until another conversation activation. A working Seat shows its claimed card
number, when it holds one, and a spinner; idle Seats have no trailing mark.
Needs you takes priority over New or Failed, then the spinner. The hover title
keeps runtime, model, card title and state. A Seat without an open conversation
opens its Team on Work; other Seats open their conversation.
Wrapped Teams and their conversations leave the sidebar and remain on **Teams**.
Teams whose project folder is gone stay hidden from the ordinary list.

**Pinned** is a plain section above the projects, shown only when it has loose
conversations. Pins keep their chosen order and stay out of their project.
Running or waiting changes the row's state without moving it. Project overflow
counts include only loose conversations still shown there.

**Projects, not folders.** Sessions group by repository (`lib/projects.ts`).
The sidebar lists conversations started or continued in HarnessDesk. It reads
the desk's local index, fifty at a time, and loads another page on reaching the
end. A runtime filter pages that runtime's accounts, and **Load more conversations**
also reaches the next page when the rows do not fill the column. Each project
shows as many rows as the column has room for, the topmost project first, and at
least five, counting Teams and loose conversations together. A taller or shorter
window shows more or fewer; opening another project takes no row away. While the
pointer is over the list its rows stay the same ones and a new conversation or
project waits until it leaves; the row that has the
keyboard stays when the window gets lower.
The selected row, running conversations (including quiet ones), conversations
with an unread reply or waiting for you, conversations whose worktree is not
known to be done, and Teams with Seats in those states stay in view,
even when that takes more than five rows. A worktree keeps one conversation in
view: the one it was made for, or those that came to it later once that one is archived. Its
work is done when its last turn left nothing uncommitted and the branch it was made from
has its commits; a squash merge is not seen as done, so that conversation stays. Where no base was
named, that branch is the one the project has checked out, or its default branch if only that one has
the commits. Worktrees from before an update that began to keep this are looked at once, after the
start and one after another, and each start asks again which are merged by now. Whether the branch
has them is asked again when the window comes back to the front and when **Show more** opens the
open project's list. **Show more** expands the whole list
and **Show less** folds it again; one row left over is shown instead of **Show more**.
This expansion is remembered across a reload, as project group folds are. A conversation
that **Undo** puts back after it was archived or removed opens what holds it, once: its project,
**Other projects** or **Chats**. Pinned rows are
uncapped. Team conversations live under their Team's row and do not count toward the
rows a project shows. A hidden Team hides its Seats too.

Clones with the same remote and linked worktrees share one project. A checkout
you opened leads; among several, the one worked in first keeps the name.
Each conversation's branch still says where it ran. Runtimes that report no git
join the project another session placed their folder in. The current project
stays open; the rest fold under **Other projects**, except one where a
conversation or a Team waits for you: it stands with the current one, and so
does the one you came from, until you change project again. While the pointer is
over the list, or the keyboard in that project, it does not come up, and
**Other projects** carries the **Needs you** mark instead. A project you folded,
and **Chats** while folded, carry that mark too.
A project you added with **Open Folder** stays in the list with or without
conversations until **Remove project…**. One that is known only by its
conversations, or by a chat or a Team opened in it, leaves with the last of them. The number on **Other projects** is
how many projects are in it. An added one without conversations does not count
toward the two that are always shown while others have work in them.
A project held only by chats that changed agents, with no saved folder naming it
and no Team row, is under **Other projects** however few projects there are, and
does not count toward the two that are always shown. That is where **Remove
project…** leaves one. Opening its folder again, one of those chats or a new one
there brings it back.

Conversations in folders created by the host, including under previous chats locations,
and conversations whose folder is unknown share **Chats**, folded by default
below the projects. An empty Chats group is omitted. It has no new-conversation or project-menu actions; each
conversation keeps its own menu and first-prompt label. A ready runtime's history
can recover a missing folder in the background, and opening a conversation can
recover it too. A conversation in `/` still belongs to the `/` project.

A folder that no longer exists, or was replaced by a file, is not listed as a
project. Its conversations are kept and stay findable through search and the
archive; a pinned conversation still appears in Pinned with its gone-folder mark.
If a project's symlink is removed or points somewhere new, its open window
continues to use the original directory for **New session** and **Open terminal**.
This also works before the first conversation. Explicitly opening the link again
selects its new destination in that window. Existing conversations with a recorded
directory stay grouped with their original project and open a terminal there.
If a different directory takes the original one's place, those actions become
unavailable. For an older conversation whose linked directory cannot be verified,
open the intended project to use its terminal.

One line counts the gone folders, including roots known only from Teams. It names
a single missing folder, lists paths on hover and shows up to five in its menu.
The menu can forget these folders without deleting conversations or Teams. Missing-folder Teams stay reachable through
search and the Teams page; their boards, Goals and receipts are kept.

A conversation is named by its title or the first thing you asked, passing
over an agent's summary of its compacted history. A Team's Seat with no words
of yours to name it is called by its job and Team, such as
**Implementer · Fix the retry bug**.
A name too long for its row ends after its last whole word that fits. Where
that would leave two visible rows of the same project reading alike, pinned
conversations included, the words they share give way and the part that differs
stays: **Checkout summary … upright** beside **Checkout … sideways**. A name is
cut inside a word only where no whole word fits, or where it is like no other
and a whole word would leave more than a quarter of the row empty with room for
four or more letters of the next: **Explain the discou…**. The full title is on
hover.

Inline plugin panels share a scroll area below Projects. It uses at most
40 percent of the sidebar and leaves room for the project list. Each plugin has
one row there, folded to its heading until the person opens it. A plugin with
several panels shows them in that one row, under the plugin's name. The desk
remembers each fold. An editor with focus or unsaved text stays open when
another panel arrives. Folding it by hand keeps the draft until the panel is
removed. While Settings or the file explorer has the column, the panels are put
away; on return they are as they were left, drafts included.

A plugin with a screen of its own has no panel in the sidebar. Its row under
**Apps** shows **Needs you** while it waits for an answer, and how far along its
running job is. Beside a conversation that used it, Details shows its panels in
a section with its name and **Open**, which goes to its screen. A conversation
that never used it does not mention it. [Where a plugin's things
go](decisions.md#a-plugins-tool-lives-on-its-own-screen) has the reasoning.

Trailing marks and actions share one inset rail. **Needs you** uses the orange
dot; errors keep their failure mark. Activity, branch, worktree and pin facts
live on the row's tooltip. Hover, focus or an open menu puts the row's actions
on that same rail without moving its title. A Team's tooltip keeps unread,
held-message and claimed-job counts.

The conversation list has one Tab stop: it enters at the active conversation,
or the first row when none is active, and the next Tab leaves the list. Use ↑ / ↓
to move through its visible rows, including project headings, rooms, members
and overflow rows; Home and End go to the first and last visible rows. On a
project, room or **Other projects** row, → expands it (or moves to its first
child) and ← collapses it (or returns to its parent). Enter or Space opens a
conversation or toggles a group; on **Show more** it reveals the whole project and
moves to the first new row. **Show less** folds it back with focus on that
control. Type a title prefix to jump to a matching row.
Shift+F10 or the ContextMenu key opens the focused row's actions; Escape
returns focus to that row. Large project lists mount rows as keyboard focus
reaches them and keep the focused row in view.

**Every open conversation whose folder is still there has a row.** The desk
records its conversations even when a runtime keeps no history of its own.
A conversation open in this window is named by its title, or by a short name
made from its first message with the whole line on hover, which its own agent
may replace with a better one after the first answer (**Settings › General ›
Name chats automatically**). The row does not move for it. It is filed under
the checkout its folder belongs to, or under its Team. The active row is
scrolled into view when it changes: a list long enough to hold a month of
rooms kept it thousands of pixels below the fold.

The **Projects** row also carries display controls. **Sort by** offers Recency
and Name. **Runtime** shows the current filter and opens All runtimes and one
row per runtime. Collapse all and Expand all follow a separator, with the
unavailable action's reason on its second line. The folder browse button stays
beside them. The funnel
is the row's own field — one click opens it to full width and the label steps
aside, because a 200px sidebar has room for the word or for a field you can
read what you typed in, not both. It stays open while it holds a query even
unfocused; Escape clears it back to the icon. The row and list scroll together,
while the header actions remain reachable. The display-controls button wears a
dot when a filter is hiding rows, because a filtered list must never read as
missing data.

Project actions are grouped as starts, folder tools, arrangement and project
removal. Pin or Unpin sits beside a **Move** flyout for Move up, Move down or
Restore automatic order. Copy path shows and copies the absolute path of the
project's folder, even while the open chat works in a worktree of the project;
if that folder has moved and the desk has found it, the path is the new one, and
if the folder is gone or closed to this account with no other one found, Copy
path is unavailable.
Conversation actions are Rename and Pin, then **Mark as unread**
(only on a conversation that has finished a turn and is not already new), Open on the right,
Branch from here and Copy title, then Archive and Remove from HarnessDesk. When
the desk holds the only copy, the removal row says so. Delete everywhere follows
a separator and shows the reason when unavailable.

**Mark as unread keeps a conversation's blue New mark until you come back.** The
host stores it as an earlier open time, so it survives a restart and the phone's
list shows it too. Opening the conversation clears it as it always does. Marking
the conversation you are looking at does not close it: the mark shows once it is
no longer on screen, and opening it again clears it. A window holds the mark only for itself: another window showing the same
conversation opens it, and that clears the mark. It never changes the
conversation or the Inbox, whose read state is its own.

**The footer holds the docks, notices and seat: you, and the runtime you will pick up next.** The seat row
is your identity — the signed-in HarnessDesk account name and picture, or the
application icon and desk name until you sign in — followed by a disclosure. Its quiet
48px row sits under a full-width hairline, with Inbox and Settings at the right.
The default runtime's account, readiness and usage live in the menu. The trigger's
tooltip still names who new sessions run as and any applicable quota warning.
The menu starts with **Sign in to HarnessDesk…**, with the reason **Open this
desk from your phone**. Signing in opens the system browser at the configured
cloud host (app.harnessdesk.app by default); a **Finish in your browser** banner
above the seat names the page to open (host and path, such as
app.harnessdesk.app/link) and the matching short code, with
**Open the page again**, **Copy link** and **Cancel**. Copy link puts the whole
link, code included, on the clipboard, so the page can be opened on another
device. When the desk could not open a browser, the banner says
**Couldn’t open a browser**, asks for the page on another device, and leads
with **Copy link**, then **Try again** and **Cancel**. The notice
uses the seat’s inset and stacks its header above full-width copy and actions. A signed-in
account instead opens a **HarnessDesk account** submenu with **Linked phones**
and its count, **Account settings**, and **Sign out…** (the group already names the account). The
confirmation explains that agent accounts stay signed in. Sign-out always
finishes on the desk. When the account is already unreachable, the
confirmation says so first: the desk still signs out and stays listed on the
account until it is removed from another device.
The current agent account, Usage and Settings retain their own actions. The
menu does not sign out of an agent: that is on the account's page in
Settings › Runtimes, so a menu opened to switch carries no destructive row.
The agent account opens a separate picker;
**Run new sessions as** lists each available account on one line, grouped by
runtime where there are several. Current marks identify the selected runtime,
so its sibling accounts share the mark: credential selection belongs to that
agent, while the root names the account whose report decides its usage. Long names
truncate; full identity remains on hover. A second word distinguishes names
that collide: the runtime across runtimes, or the domain within one runtime.
With **Hide account addresses** on (Settings › General), names stand in for
addresses everywhere, hover included.
Not working, Not installed and Sign in needed remain visible on the current account. **Add an
account** and **Manage runtimes** live at the bottom of the picker.

**Usage** opens a separate level with the current report's account identity,
windows, resets, blocks, source and age, followed by scoped **Open usage**.
Opening Usage asks for current readings; while open it rechecks once a minute and on focus, only while visible.
An expired observation or a passed reset supplies no current percentage or Back time to the compact strip or menu.
Details retain its last figures under **Outdated reading · last known values** (or **Couldn't refresh** on failure),
with the source's original age; an undated source says **read time unknown**.
Other reporting accounts have one direct usage action each. Opening either
picker leaves the root menu's size unchanged and closes the other picker;
Escape returns one level at a time. Dashboard in the sidebar opens on everything.

The macOS status item has six native actions: Open HarnessDesk, New Session,
Open Folder, Usage, Settings and Quit. Native rows use standard brand glyphs
with one narrow icon column; usage readings stay in the labels, rather than
a wide raster that reserves empty meter space. Its Usage submenu retains reporting
accounts and sign-in or unavailable states; neutral runtimes without a reading
share one note. The item's figure is the current agent's, the one the next Send
goes to: what it has left, or when it is back once it is out. The tooltip names
that agent and Usage checks its row; with no current agent, or no reading for
it, the item shows the mark alone. **View › Show Menu Bar Icon** restores a
hidden item and remembers that choice for this desk. Other worker desks keep
their own visibility defaults.

The macOS **Help** menu is the one place to look when something cannot be found:
**Documentation** (the project's docs), **Keyboard Shortcuts** (opens
Settings › Keyboard shortcuts), **What's New** (the release notes of the
running version, or the changelog for a build run from a checkout), **Report an
Issue…** (the project's new-issue form, with nothing attached) and, after a
separator, **Open Diagnostics Folder**. The three links only open the
project's own pages in your browser.

A first scan reads the newest transcripts first, so the recent days fill in
within seconds and older history follows. The Dashboard asks again as soon as
anything is counted, then at most every five seconds while the scan goes on
(one shared tick, however many Dashboard panes are open),
and shows what has been counted so far, each figure marked **so far** with how
many files are read (Spend's tables say **Known cost so far**); trends wait for
the finished scan. A share that is there but rounds to nothing reads **<1%**,
and one that rounds up to the whole reads **>99%**; a day's cost on Activity is
money like every other amount (cents under $100, whole dollars from $100) with
its basis (**$43.24 list-price equivalent**), and Spend's table names the same
basis under its **Known cost** column (**Known cost: list-price equivalent.**).
Activity's **Days with records** counts every day the history covers and
**Active days** the days with something in them; when they differ, Active days
says how many recorded days had nothing (**1 day on record had no tokens**). Before anything is counted
the figures read **Reading transcripts for the first time…** with the count of
files read, which moves from the first file. Dashboard tabs change selection with
no fade.

The Dashboard says once, under its tabs, that its figures count each agent's
whole history on this Mac, not only work done in HarnessDesk. A card's standing
chip (**Ready**, **Low**, **Short**, **Out**, **Not current**, **Not
reporting**, **Unavailable**) explains itself on hover, and says what to do
where there is something to do; **Short** means a limit runs out before it
resets at the current rate. A reading too old to judge says **Last known figures — it may have used
more since**, with how to read it again on hover.

Every range, measure and chart choice on the Dashboard opens an in-page menu
(`PageOptionsMenus`), not a native select: a native popup is drawn outside
the page, where a view of the desk never shows it. Projects' ranking has a
**Filter projects** field (name or path; ⌘F goes to it) and leads with the
project open in the window, out of rank, chipped **This project**.
Projects and Spend label missing token and request readings **Not reported**.
Where a reading covers only some of the work, the figure is marked as a known subtotal.

Dashboard's Overview names the ledger total **Usage cost**, with a word of its
basis beside the figure (**list price**, **recorded** or **mixed**) and the
basis in Spend's and Activity's words on hover (list-price equivalent, as the
agents recorded, recorded or list-price), so the total never stands beside
Paid as if it were billed. The pressed chart
measure keeps the shared quiet button's visible fill after the pointer leaves,
without a Selected chip. **What is left** includes
every account reporting limits, including healthy accounts and limits supplied
by a host meter. Cards follow the agent roster order, then account name within
each agent. Refresh updates their readings in place. Plan labels come from adapter presentation, with the raw plan
type in the title. Each card leads with the agent, the account on the line
beside it, and one status word every surface shares — **Ready**, **Low**,
**Short**, **Out**, **Overdrawn** or **Unknown** (`usageStandingOf` in
`@harnessdesk/protocol`, the same word the phone receives). Pace is said as a
time under the bar — **Lasts to its 3:53 PM reset**, **Runs out ~2:47 PM,
before its 4:43 PM reset**, **Back Thu 9:00 AM** — never as "over" or "under"
pace. The rows under it are the limits the headline does not already say. A
card names where its reading came from only when that reading is stale or
failed; the page's read note follows the selected accounts and uses their
oldest observation.

The quota forecast, "&lt;runtime&gt; will run out before it refills", stays on the
Dashboard. It is the card's **Short**: every limit of the account counts, and the
one that runs out first is named, so a healthy session never hides a week that
is nearly gone. One model's own limit raises none. Above a visible composer it
appears only after a desk conversation has a turn (a history preview does not
count) and the limit it names has less than 15% remaining. The shared Notice primitive supplies a sentence stop
between an inline title and its detail. Every other page carries the same title
and detail in the account trigger's tooltip. Dismissing or silencing the notice
also removes that warning from the tooltip for the same occurrence or kind.
On the Dashboard, a strip that goes away while the person stays (a reading
that turns stale between refreshes) keeps its height, empty, until they leave
the Dashboard, so the tabs under it never move; dismissing it frees the space
at once. Dismissing any strip above a scrolled view scrolls that view by the
height it gained, so what was on screen stays where it was.

**Settings › Account** shows the HarnessDesk identity and a separate sign-out
action. The sign-out confirmation closes when the sign-in changes.
**Display name** shows the account nickname or original provider name.
**Edit** opens a dialog with **Save** and **Cancel**; an empty name restores the
original provider name. The email remains separate. Failed saves keep the draft
and previous identity; switching accounts closes an old edit. Missing or broken
pictures use a neutral person glyph, never application artwork.
**General › This desk** contains its name and **Rename**, available while signed
out as well. The initial name is the Mac's system name; an existing desk name
wins. Rename affects Mobile discovery, not the Mac's OS name. Failed saves keep
the committed desk name and draft. Phone connectivity and
linked-phone access controls live in **Settings › Mobile**.
Account status comes from the host, independently of runtime accounts; credentials stay out of the renderer. Account pictures are bounded
raster data supplied by the host; the renderer never loads the account’s
remote picture URL, and the app’s image content policy stays unchanged.

While signed in, the bottom of Account offers **Delete account…** when the host
can identify the sign-in. Its **Delete your HarnessDesk account?**
confirmation names the account when a label is available. It explains that
deletion removes the account and unlinks every desk and phone, leaves agents
and local work on this Mac unaffected, and cannot be undone. **Keep account** cancels;
**Delete account** asks the host to delete the confirmed cloud account. A change
of sign-in closes the confirmation, and a stale confirmation refreshes the page's
account status. The page follows the host's signed-out state after success.
Other failures stay in the confirmation. Offline deletion says
**Can't reach HarnessDesk. Try again when you're online.** and offers no
local-only deletion.

**Settings › Mobile** is always in Preferences, after Notifications. Search
finds it by phone words (iPhone, connect a phone, use apps), and ⌘K offers
**Connect a phone**, which opens it. **Enable Mobile** turns phone
connections on or off immediately and keeps the explicit choice across launches.
Off disconnects phones while retaining their pairings, and leaves the account
signed in. Account relay access still needs **Reachable from your phone**.
**Enable Mobile** is the one way on. Turned on from this page with no phone
paired yet, it shows the pairing code at once, which is the step a phone's
instructions name; with a phone already paired, it only brings that phone back.
**Get the phone app** stands under it whether Mobile is on or off, because the
app has to be on the phone before a ten-minute code is any use. The row says the
app is in testing and not in the App Store yet, shows the short address to open
on the phone, and copies it. That address is a page on harnessdesk.app rather
than a store link, so what it answers can change without a new HarnessDesk; it
is written once, as `PHONE_APP_URL` in `PhoneApp.tsx`.
With Mobile on, Show code displays a QR code that works once for
ten minutes; New code creates another. Scan it from a phone on the same network,
or, while Reachable from your phone is on, from anywhere: the row says which,
and counts the time left down every second, **Expires in 4:32**, as the phone
does. **Or paste the link on the phone** shows the code's link and copies it,
for pasting on the phone's Connect screen (Universal Clipboard carries
it). Once a phone has used the code, which happens the moment it shows it, or
the ten minutes are up, the QR code and the copy go, and the row says **A phone
used this code.** or, as a fact on the row rather than a warning, **Expired.
Choose New code.**; New code stays.
When a device tried to connect and the desk turned it away (not paired, removed,
a code that had expired, been replaced or been used, a code this desk cannot
match, a device that could not prove it is the phone it claims to be, or a desk
already at its phone limit), an **A device tried to connect** notice tops the page
for ten minutes. Each line says how long ago and why in plain words. Only the
reasons the person can act on say what to do next (show a new code, remove a
phone); the unrecognised-code and could-not-prove ones say nothing about what to
do and accuse no one. The device is named only by what it called itself, with
markup, control, format, quote characters removed, runs of more than two combining marks cut, and cut to forty
characters (so a joined emoji in a name comes apart); a code the desk never issued
records no name. Past five lines the notice ends with "and N more" (the count stops at "999+"). It goes when
its ten minutes are up or a phone pairs.
Then choose Allow or Not now on the desk, in the one **Allow this phone?**
dialog, which appears whatever page is open; Settings › Mobile does not ask a
second time. If the phone's link drops while the desk asks (its person looked at
another app), the dialog says that it is not connected and to open HarnessDesk on
it and try the same code again. **Allow** is off and the match code is left out
until the same phone is back; **Not now** still ends it. If the desk has reached
its limit of paired devices meanwhile, the dialog says that instead. A phone that
is connected is asked about before one that is away. Once it cannot come back,
because two minutes since it first showed the code, or the code's own time, are
over, the dialog says **This phone has gone** and offers **New code**, which opens
Settings › Mobile with one. Phones lists the name,
Read/Run/Answer grants (and Use apps, below), and **Connected on this network**,
**Connected through your account** or the last-seen time. Remove asks for
confirmation, disconnects the device and requires a new pairing to return;
removing the last phone also turns **Use this computer's apps from a phone**
off, and the confirmation says so while that switch is on. This
local pairing requires no account link.

**Add a browser** holds one row, **Browser link**, with **Show link**
([device kinds](device-kinds.md)). It needs this computer signed in with
Reachable from your phone on, and says so while it is not; when the account
offers no connection, or that connection has stopped on this computer, it says
that instead. The link works
once, for ten minutes, and is pasted on the HarnessDesk website; it has no code
to scan. One code is live at a time: a browser's link replaces a phone's code
and the other way round. A browser that shows the link is asked about in the
same dialog, titled **Allow this browser?**, which says it can read, and that
starting work and answering are allowed apart. A paired browser is listed under
**Browsers** with **Remove** and two switches, **Start work** and **Answer**,
both off at first; it is marked **Read only** while they are. A switch the desk
turned off itself says **Turned off after 30 days unused** until it is moved. The
section is
absent while there is none. A browser never appears among the phones' Use apps
switches. The account's own list below it is **Linked phones** while it holds
only phones. Once it holds a browser it is **Linked devices**, each row says Phone, Browser
or Device, and the account menu counts it under the same name.

**Start work from a phone** holds one switch, **Let paired phones start a
saved Flow**, off until turned on and kept across launches ([starting a saved
Flow from a phone](phone-team.md)). Its description says what a start does (a
new Team, its writers in a checkout of their own); once on it also says how
many of the day's starts are left. Turning it off refuses the next start at
once and leaves running Teams as they are.

**Sign agents in from a phone** lists each paired phone with its own switch
(**Let Jane’s iPhone sign agents in**), off until turned on; allowing a phone
to pair never turns it on. One line above them says what it changes: the
account an agent works as here, for everyone who uses the computer
([signing agents in from your phone](phone-sign-in.md)). Turning it off ends a
sign-in that phone has open. A browser or an assistant never has the switch,
and the section is absent while no phone is paired.

**This computer's apps** holds one switch, **Use this computer's apps from a
phone**, off until turned on and kept across launches ([phone
screen](phone-screen.md)). Turning it off ends a running session. While it is
on, a missing Screen Recording or Accessibility grant is listed under
**macOS permissions** with **Allow …**, which asks macOS, or opens the pane in
System Settings once macOS has asked before; below macOS 14 a warning says so,
with no button. The page reads the state again when the window regains focus.
**Use apps** then lists each paired phone with its own switch, named for the
act (**Let Jane’s iPhone use apps**) so it never reads as the computer's own
switch, off until turned on; it is absent while no phone is paired, since Phones already says so. A
running session shows as, say, **Jane’s iPhone is using Safari** with the window title and
**Stop**, which ends it as if Esc were pressed at the desk.

Mobile also contains the account-owned **Reachable from your phone** control,
off until turned on, and **Linked phones**. With Reachable on and Mobile
enabled, paired phones reach this desk through the account relay away from
its network. A chip says **Connected** or **Connecting…**; warnings say
**Can’t reach HarnessDesk**, **In use elsewhere**, or **Refused**, with recovery
in the tooltip. When the account offers this computer no connection the chip
says **Not available**, and the row's description says so and to turn
**Reachable from your phone** off and on to ask again. Unlink confirms before removing account access. These controls
remain available while local Mobile is off or feature settings need repair,
so access can still be reduced. Account sign-in and sign-out retain their
independent lifetime.

An account-linked phone can receive one alert when a Team's Run finishes.
It names the Team and says whether it is ready to wrap or has work left.
The desk waits for known helpers and background tasks. After 20 minutes
without new activity it sends the alert with what is still running. A Run
you stop sends no completion alert. A Run that needs your attention keeps
its existing alert. **Settings › Notifications › Goals ready to wrap**
also controls Team completion alerts on your phone.

When you write to the Lead or to a chat from a phone, its answer is an alert
too: the first line, under the Lead's or the chat's name. A phone that has the
app in front gets none, and no phone gets one while the phone you wrote from is
in front or the conversation is being looked at in a window, or a chat on
another phone or in a browser. Writing in it from the computer ends them until
you write from a phone again. **Settings › Notifications › On your phone ›
Finished chats** turns off those of chats; the Lead's answers keep coming.

A paired phone can page through active and archived sessions, open their
redacted conversations, and, with Run granted, start a session, reply or stop
a running turn. Starting uses the desk's selected agent and an admitted project
or a fresh chat folder, with model and effort choices from that agent when
available. Replies keep the conversation's settings. Archived
conversations are read-only until restored on the desk; Team-owned sessions
remain with their Team. Approval answers require Answer separately from Run.

As the sidebar does, the phone's open list leaves out a chat whose folder is
gone, since nobody can continue it. One stays if it is pinned, an agent has it
open, or it is working, queued or waiting for you; merely reading one does not
keep it. The sidebar also keeps a chat whose removed worktree it can put back
from its branch; the phone has no way to do that and leaves it out. The list's
counts and the Lead's desk summary count the same chats. The archive and
search still find the rest. The Dashboard's finished figures, spend and **Most
expensive** still include them, since they say what happened: tidying up a
folder takes nothing off them. A folder not yet measured counts as there, and
one put back brings its chats back on a later read.

**Appearance › App icon** is one compact row with the current application
artwork and **Change…**. Its dialog contains the existing eight-column artwork
radio grid, **Restore default** and **Done**. Choices apply immediately; arrows
move and choose, while Home/End and blocked arrows never reset a saved choice.
Unknown future artwork checks no tile and remains intact until an explicit
choice. Application artwork uses a thing's tile, independently of the Faces
setting and account pictures. It changes the app and Dock icon only. An older
custom profile avatar remains the app icon until an explicit choice or reset;
legacy profile data stays stored, without Local profile controls.

**Appearance › Text size** is a select under Typography: 80%, 90%, Default,
110%, 125% and 150%. It zooms the whole window and is remembered; ⌘=, ⌘− and
⌘0 (Ctrl in place of ⌘ on Windows and Linux) step the same setting from
anywhere, except that a focused browser pane page zooms itself.

New local room entries carry a recorded account id and safe display name when
known. Their recorded name stays with the message. Only an id matching the
current signed-in account can use its current bounded picture. Other recorded
people use a neutral person glyph. Historical entries with no recorded identity
remain **You** and neutral, including after an account switch. Distinct recorded
user authors start separate message groups. Room actors contain no email,
credentials or picture data.

**Switching is a preference, not a navigation.** Picking a different runtime
changes what ⌘N and a draft's runtime chip start with, and nothing else: the
conversation on screen stays (it belongs to its runtime, and its own composer
says so), the session list stays where you scrolled it, and only an empty
draft takes on the new runtime. The rule behind every surface: one *inside* a
pane speaks for the pane's runtime — the header strip, the context bar, the
composer; one *outside* every pane speaks for the default — the seat, the
status banner, the palette's *Start with* (which opens a draft, because it
promised a conversation).

A saved Agent wears the robot; a sub-agent wears the robot with a ↳ badge
at the bottom-right, and its title names the parent conversation. Runtimes
has a server glyph; runtime rows keep their own brand faces. When two or more
accounts of the same runtime are signed in, their faces carry unique account
initials from 24px up (two letters when initials collide). Smaller faces keep
the runtime's brand tint and a title naming the account. Top-right is reserved for
attention counts. A face that totals several accounts carries no initial.

### Archive, Remove and Delete everywhere

Archive keeps a conversation and its search while taking it off the sidebar.
**Settings › Archive** names a Team's member with its Team after it,
**Implementer · Fix the sign-in retry**, and its search finds the Team's name.
Remove from HarnessDesk forgets the desk's copy and leaves the runtime's files
alone. Both are one click, followed by a toast with Undo. Remove's toast lasts
about eight seconds; its body is kept during that window, then dropped. A running
conversation is stopped before removal. The Remove tooltip says whether the
runtime keeps its own copy or HarnessDesk holds the only readable record.

**Remove's toast goes on to say what becomes of the conversation's worktree**,
since no row points at it afterwards. The toast and its Undo come at once; the
desk then looks into the folder, within a few seconds, changing nothing, and the
same toast says what it found. That toast grows upward with **Undo** staying
where it was, at its foot; one swiped away is not brought back. One that will stay says why: "with uncommitted
work", or that it has files that are only there (an ignored `.env`, a nested
repository) or commits on no branch. "With nothing uncommitted" is said only of
one with nothing to lose. One that another conversation works in stays "for
now": it goes with that one, if that one is removed too. One with nothing of its
own still goes when Undo ends, and says so. One that could not be looked into
says the rule. A worktree on no branch is never said to keep a branch. Where the
folder stays, or may, the toast links to **Settings › Workspaces**, which then
lists the worktrees of that project, whether or not it is the open one.

**A project's Archive conversations… and Remove project… say what becomes of the
worktrees before they are answered**, in one or two sentences: how many go, how
many stay and why, and what happens to their branches. Commits that are not
merged keep the branch, never the folder. It is read from what the desk already
has: what **Settings › Archive** says, which worktrees had nothing uncommitted
after their last turn, where each stands now (one on no branch stays, a
read-only Test checkout still at its commit goes, one that has left it stays),
and which a conversation that stays still works in. One that could not be read
is not said to stay. No branch is spoken of
where none that goes is on one. Whatever it counts as going, it says the
exception: uncommitted work, or files that are only there, keep a folder, also
one that was clean after its last turn.

**The notice afterwards says what was done**, not what the setting said: the
worktrees that stayed, each counted by what it stayed for (uncommitted work,
files only there, commits on no branch, in use, Settings › Archive, or not
checked), and those removed, with what became of their branches. When all that
stayed belong to one project, its link is to **Settings › Workspaces** and the
sentence says that the conversations are in Settings › Archive. Otherwise the
link is Archive, which lists kept worktrees of any project; it does not list
those that Settings › Archive keeps, also while something still runs in them, so
then there is no link.

**A project with nothing in its list says when its conversations are in the
archive**: "180 conversations are in Settings › Archive. ⌘N starts a new one.",
the page's name a link. "No conversations yet" is only for one with none there
either. While the archive has not been read, or cannot be, the line says
nothing. It is read again only when a conversation has gone into the archive,
come out of it or been deleted, in this window or another.

**⌘Z (Ctrl+Z on Windows and Linux) does what that Undo does**, for the newest
archive or removal first, one action a press; several archived at once are one
action. An archive can be taken back after its toast has left, for as long as
the window stays open and the conversation stays archived; a removal only for
its eight seconds. What the toast's own Undo, the Archive page or another window
has already brought back is passed over.

When taking back fails, the message that says so offers **Try again**, and ⌘Z is
still for that one rather than an older one; several archived at once offer only
those still archived. A removal's second try has only what is left of its eight
seconds, and its message leaves when they are over, staying in the
notification center.

Pressed while an archive or a removal is still on its way, ⌘Z is for that one,
several archived at once included: it is taken back as soon as it is done,
pressing again meanwhile reaches nothing older, and if it fails nothing is taken
back.

Text comes first: in a field or an editor with something to undo the key is the
text's, so an empty message box never typed in, or emptied by sending, lets it
through. A terminal keeps it always. While a dialog, menu or popover is open,
the key takes back only what is still on its way, such as a project being
archived from its menu. Settings › Keyboard shortcuts lists it under Sessions.
Archive's toast also says where the conversation went, **It is in Settings ›
Archive**, as a link that opens that page; a place to go, not a second button.
Unsent diff notes stay in the window when you restore an archived conversation
or undo Remove.

Delete everywhere is a secondary, separated item. It is enabled only when the
runtime can move its files to the Trash. The confirmation names the conversation,
says it moves to the Trash and the runtime can no longer resume it, and offers
Move to Trash and Keep. A running conversation's confirmation also says it
will stop first. The result toast says Moved to the Trash. If the move fails,
the confirmation shows the error and HarnessDesk keeps its copy for retry.
If the files are on another disk, the confirmation points to Archive as a
way to hide the conversation.

**Delete on several selected conversations** moves the ones that can go. It asks
once: the title says how many of the selection that is, and the confirmation
lists each one that stays, by the name on its row, with the reason its own
greyed row gives. What stays is still selected afterwards, so Archive is at
hand. When none can go, **Delete** stays greyed and its line says why and what
works instead: Archive, or, when the selection holds a chat that changed agents
(which cannot be archived yet either), unselecting that chat first. When every
selected chat changed agents, nothing works instead and the line says only why.
Remove from HarnessDesk acts on one conversation, so this line does not offer it.
**Archive** is greyed when the selection holds a chat that changed agents, and
says so on hover, in the bar as in the menu.

**Worktrees follow the conversation.** Archive removes its managed worktree when
there is nothing in it but what Git has, installed packages and build output,
and it is known where each file comes from;
Remove waits until Undo ends, and Delete everywhere removes it after the runtime
accepts. A branch always stays. When packages went too, the notice says "Its
worktree was removed with its packages and build output; the branch stays", and
Undo brings the worktree back without them. Delete everywhere says the same, and
so does Remove once its Undo has ended, with the conversation's name.
A folder with nothing but a Playwright report in it does not keep the worktree
either. It goes to the Trash, and the notice says so: "Its test report (output/) is in
the Trash." **Wrap this Team**, **Discard** in Archive and Remove's notice name it before
it goes. One file in there that is not known to be Playwright's own, such as a note, a
picture a test took or any file in the report's `data` folder, keeps the worktree and is
named. So does a Trash that refuses, and where the desk has no Trash (without the desktop
app) the folder is named as before. Archive and Delete from a phone or a browser, and a
phone's wrap of a Lead's Team, take no report: neither shows what went to the Trash, so the
worktree stays and waits in Archive on the computer. When a report is in the Trash and the worktree stays
all the same, the warning says both.
Uncommitted work, a file Git ignores
that is not packages, build output or such a report (an `.env`, a log, a folder of pictures), a
key or settings file inside build output, a
detached checkout or another active conversation keeps the checkout, and the
notice names the files. A folder with nothing but empty folders in it does not. What cannot be read keeps it too, with the reason.

**Archiving a conversation that is not finished says what it does**: "It is still working.",
"It waits for your answer.", "It has a message set for later. Sends tomorrow, 9:00 AM.",
"A background task still runs: npm run dev." or
"Its terminal still runs python3.", with **Stop** beside Undo. Its worktree stays,
also once that has ended by itself, and is listed under **Kept worktrees**. Stop
ends what runs, takes back a question that waits, and then does what Archive does. Messages that wait behind the turn
are held first, so none begins where nobody sees it. The notice says "Stopping…" at
once and then how it ended, with **Restore** to take the conversation out of the
archive. When a Stop fails, it says why, with **Stop again** beside Restore. A question
that stays is not offered Stop again.
Several archived together get one notice, which names what stopped; its Stop leaves
alone what was restored since, and Restore brings all of them back, also when one could
not be stopped. For as long as it goes on, the Inbox lists
each under **Archived, not finished** with what it does ("Still running", "Waits for your
answer", "Sends tomorrow, 9:00 AM"). A row opens to **Open the conversation** and
**Stop**; one alone is open at once. Restoring the conversation takes its notice away.
A terminal at its prompt ends with the worktree.
A test checkout is the exception when it is still at the exact commit you
chose. Archive stops its servers and removes a clean copy unless you chose
to keep worktrees. Returning restores that commit. Output such as screenshots
and logs stays in the kept checkout. **Kept worktrees** lists the folders in
Archive, with their Git state as it is read and the sizes known from before at
once. A folder several
conversations used is one row with all their names. A row shows the files that are
only there, an `.env`, a key or a database before the rest, also from inside a new
folder, and always how many
more there are. Its name comes first, and what does not fit beside it goes below. Each
row answers as soon as its folder has been looked into. The
batch button says "Checking 5 of 40…" until then. One check that hangs holds it for
five seconds; the others can go then, and the page says which one is left out. Then
it counts the folders that hold only packages and what a build writes,
and shows their total size, "at least 28 GB" while some are not measured. A folder that comes into use leaves the number, and an open question,
within two seconds. It keeps the branches, including their local
commits. Beside it the page says how many stay and why, the three most common reasons
first, "10 stay: 5 with an .env, 3
with uncommitted work, 2 in use"; pressing that shows only those. Each of them
requires an individual review. A folder in use says by which conversation and what that
one does, with **Open**, and **Stop** when it is archived. A conversation without a title
goes by its first message, as in the sidebar. A folder with only a terminal at its prompt
says **Terminal open**, with **Close terminal and discard**, or **Close terminal** when the
folder would stay. A row is looked into again when a
turn in its conversation has ended.
A review holds until something in the folder changes, however long the question
stays open. Archive looks into each folder again before discarding it, and names any it could
not discard with the reason, a reason that several share once. One that could not be read in time, or where the computer did not say whether another disk is mounted in it, is tried once more at the end. One that another window discarded first counts as discarded. "Discarding 12 of 32…" counts them as they go, and
**Stop** ends the batch after the folders in hand. Nobody has to wait there: the
batch goes on in any other page, and says at the end how many went. The keyboard
stays on that one button from Discard to Stop and back. Archiving a
conversation also closes the browser it worked in.
**Review** opens the individual confirmation, which names what will be lost, commits
that are on no branch included (twenty by name, all of them in the count),
and asks again if that inventory changes, files inside submodules included. A kept worktree on no
branch goes like the others, here and in the batch, while a branch or a tag of the
project has its commit, and the question says which: "Its commit 0123456789 stays on
main." While none has it, the worktree stays and its row names the commit: put a
branch on it first. Archive, Discard, Storage and "Bring it back" act
only on the conversation's own worktree: never on a link at its path, and
otherwise only when the mark HarnessDesk leaves in Git's own entry for the
worktree names the conversation. A worktree without a mark, from before there
were marks or made by you, counts while Git still has it under its folder's name
and no other conversation is recorded there. A switched branch or a restored
folder makes no difference. If it cannot be shown, nothing is deleted and the
message points to Remove in History's worktree list; after the project folder
was moved, it points to Git's worktree repair, which joins the two again.
Returning to the conversation puts the worktree back from its branch, also when
its folder was deleted in the Finder. Restore always brings the conversation
back. When its worktree cannot come along, it opens in the main checkout and says why
in one sentence, over the conversation too: the branch is gone, the main checkout is on
it after Bring it back, the disk is not there, Git has the worktree locked. It stays in
the main checkout until you archive and restore it again, also after a restart. Once
the reason is over, the sentence says that nothing keeps its worktree away any more. While
its agent is still at work in the main checkout, Restore leaves it there and says so. Its
agent is told with your next message which folder it works in now and why, unless that is
a command, which stays as you typed it. **Only Restore and
Undo open it there.** A message sent to an archived conversation whose worktree cannot
come back is refused with the reason and stays in the box, and **Recreate worktree**
says the reason too: the agent would otherwise begin to work among your own files. When a
hook of the project fails after Git has made the worktree, the worktree is used and the
notice says what the hook said. A put-back that is cut
off leaves nothing half there and can be tried again.
When the computer went down in the middle, the next return clears what was left
first. If somebody has put something in that folder since, it stays, and the
message names what is in it.

**A worktree is whole or gone.** For the last look its folder is moved aside, so
nothing can be saved there unseen; with anything of yours in it, it is back at
its place a moment later and the message names what was found. A removal answers as soon as the folder is out
of the way and Git has let go of it; its files are deleted after that, however
long it takes. When Git refuses, the folder is put back and the message says so.
Nothing outside the folder goes with it, whatever a program puts in there meanwhile.
A worktree with another disk mounted in it stays, and its row says where: "Another disk
is mounted in it, at node_modules".
Closing HarnessDesk in the middle is safe: the next start finishes the removal
or puts the folder back.
When something else has taken its place meanwhile, such as a folder a program
made again, the notice names where the folder with your files is, with **Open
folder**. Its row in Archive and in Storage says **Could not be put back** and
opens it too, and so does a notice after the next start. Until the place is free,
Restore opens the conversation in the main checkout; after that it puts the folder back first.

A kept worktree whose folder was deleted without Git says **Folder is gone**, and
**Clear** takes it off the list; the branch is kept. Git's record of the worktree is not deleted:
it is put aside whole, in `harnessdesk-worktrees` in the project's Git folder. If the
folder was only moved elsewhere, Git says "not a git repository" in it until that record is
put back. Restore names the file that says how: `locked`, in the folder of its name in
Git's `worktrees`. Archive the conversation before you follow it, because its new worktree is
on the same branch. While something is only in
that record (a commit on no branch, a commit or staged file of a submodule, a staged file), it
stays where it is, the row names what is there and Clear waits; Restore names it too
and opens the conversation in the main checkout. When the folder may only be
out of reach (its disk, a folder that cannot be read, a lock), or Git knows it at another
place where it stands, the row says that and stays.

A file that Git calls clean is still named when a checkout would write it another
way, such as a notebook whose results a filter keeps out of the commits. So is a
commit that no branch, tag or remote has, as "commit" and the start of its number.
There is nothing to commit or stash in such a file, so **Remove**, **Bring it back**
and **Discard** say it in a sentence of its own before anything goes, "Git has run.ipynb,
but not all that is in it", and the button is the yes to that: **Remove and lose that
part**. It covers the files it named as they were then. When one of them is written
again or another one comes, nothing goes and the question is asked again. The clean-up
of inactive conversations in Storage does not name such files, so it leaves the worktree.

**Only a person takes a conversation out of the archive**: Unarchive, choosing
it to go on in it, typing in it, or a message sent to it. The last three leave it there
when its worktree cannot come back, and say why. A window that comes
back with it on screen, a Team that draws it as a member, a preview and Back or
Forward read it where it is, and its worktree stays as the archive left it.
Reloading the window or losing the connection does not list it again either,
also when its agent is still at work.
When its agent says it was archived in the agent's own window, the row moves to
Archive here too.

Archiving several at once, from a selection or from a project's menu, answers
with one notice: how many, how many still run, wait for your answer or have a message set
for later (with Stop for those), how
many worktrees stayed for review, Undo for all
of them, and the way to Settings › Archive. The question a project's menu asks
names the number that goes and keeps it while the rows leave the list. A
Team's conversations stay until it is wrapped, and so does one that is still
working; the question says how many, and Remove project waits for them.
A chat that changed agents cannot be archived yet. **Remove project…** goes past
it: the question says how many such chats stay and where (**Other projects**,
**Pinned** for a pinned one, search for one whose folder is gone). Remove forgets
every saved folder that names the project, its Approvals choice (the question says
so where there is one) and its pin. The files and
those chats stay as they are.

**When the question is answered, the keyboard goes to a row.** It stays on the
project's row where that row stays; otherwise it goes to the next row that did,
which is now in its place, or to the one before it when nothing followed. After
a mouse no ring is drawn. A focus the person has put somewhere else meanwhile is
left there.

**A conversation archived here is off the screen everywhere it was**, also in the
panes kept for a folder that is not the one open, so a project removed and
opened again does not come back with it. One opened from Archive afterwards is
kept like any other.

A worktree removed by hand (History › Worktrees › Remove, or git itself)
while its conversation stays is different: opening the conversation does not
undo that removal. The conversation stays under the project it came from, and
while its branch is recorded it offers **Recreate worktree** in place of the
composer. Recreate puts the worktree back from the branch, the same way
Unarchive does, and the conversation carries on there. When the branch was
deleted outside the app too, the notice says that it is gone and offers no
Recreate; the copy and Archive stay. When the main checkout has the branch after
Bring it back, or something else now stands where the folder was, Recreate says
so in words and leaves what is there.
Archiving it instead records the worktree as removed, so a later Unarchive
recreates it.

What Archive does with the worktree is a setting at the top of
**Conversations › Archive**: keep the worktree; remove it and keep its branch
(the default, as above); or remove it and also delete its branch once the main
checkout's branch has every commit on it. An unmerged branch always stays, and
a worktree Archive would keep anyway stays under every choice.

Wrapping a Team archives its idle conversations too. A working member stays,
and the receipt counts how many stayed. In today's form (**Change what is
recorded**), while **Review receipt** still waits, the dialog names the cards
that need a choice or a reason. Reading the receipt and wrapping take seconds in
a real project, so the dialog says so: **Checking what goes and what stays…**,
**Reading receipt…**, **Wrapping…**.

The branches the desk cut for the Team's lanes (`harnessdesk/lane-…`) go with
their worktrees once every commit on them is on the branch the change was
merged into. The question says how many go, under **Goes**, and a receipt
reviewed from the form says it beside **Wrap Team**. **Stays** in the question,
and **Kept** on the receipt, say what stays, the same before the press and after
it. A row is one reason and the lanes it is
true of, by whose they were: “Writer’s worktree: files that are nowhere else”.
Below it stands what you can do, where there is something, and the
names. A lane whose worktree stays is that one row, its branch included.
Nothing kept, no section. A branch stays as well while a rebase or a bisect
goes back to it. One you renamed or made in a lane is yours, stays too, and is
named there.
A Team wrapped by an older version keeps its receipt as recorded; its lanes'
ports are freed by the same rule as any other's.

**Every runtime can archive, whether or not it has an archive.** When a runtime
supports archiving natively (like Codex), HarnessDesk triggers it directly. For
runtimes connected via the Agent Client Protocol (ACP), which provides no archive
operation, HarnessDesk records the archived mark in its own local store.
HarnessDesk holds what the runtime does not, and never shadows what it does: where
a runtime maintains its own archive history, HarnessDesk defers to it, because
two archives disagreeing is worse than one that is only ours. A quiet archived
conversation releases its live runtime handle when the runtime can resume it.
Archiving leaves working turns, approvals, queued messages and running tasks
live; their handles rest after the work becomes quiet.
Reopening restores the conversation from the runtime's history, on the model
and effort its last turn ran on, whether or not the person ever chose one: the
runtime's own default is not allowed to replace it after a restart. A model the
runtime no longer offers is said in the conversation and the composer shows the
model it is on now. Personal
conversations also release after ten quiet minutes; working turns, approvals,
queued messages and running tasks keep them live, and so does a conversation
the runtime has taken no message in, which it could not reopen: a first message
it rejected, or only a warning, does not count as one.

**The deletion destination is declared before the click.** A runtime that erases
its record for good keeps Delete everywhere greyed, and its line says that it
erases it, so you delete it there. An unavailable runtime, one with no delete
operation and a chat that changed agents each say their reason the same way.

**The archive is a page in Settings, not a slot in the sidebar.** Archiving is
something you do from a conversation; *going to the archive* is a trip somebody
makes twice a month, and a permanent sidebar row for it would spend the app's
most valuable space, and the attention of the rows beside it, every day for a
journey nobody is making. Settings is where the places you go to on purpose
already are, under its own heading — **Conversations › Archive** — and ⌘K still
reaches it by the name people type, "Archive".

The page reads the local conversation index, groups by runtime, and the line under each heading says whose archive it
is showing: a runtime with one of its own is told to the user as such, and a
runtime without gets "the conversation is untouched and still listed in its own
window". The difference is visible from the other application, so hiding it
only means meeting it there instead — which is why every runtime's line shows at
once.
Each row names its conversation's project, as the ⌘K search results do; a
worktree's own folder is on the hover of that name.

### Imported History

Settings › Conversations › Imported lists metadata imported from a runtime's
settings page; its explanation points to the sidebar and Archive for the
person's own conversations, since a page called History read as the place they
live. The command palette also reaches Imported by name, and by "history". Runtime and
project filters, title search and Show hidden narrow a windowed list; an
Archived chip records the runtime's archive state. Opening a row previews it in
the main pane. Sending a message adds it to the sidebar. Its row menu offers
Hide from HarnessDesk with Undo, leaving the runtime's files alone, and Delete
everywhere with the shared Trash confirmation. Unsupported deletion stays
greyed with its reason on hover; hidden rows omit Hide.

An importable runtime's page has a History section: Import history, a running
count with Cancel, or the imported count and last scan with Rescan, Browse and
Remove imported. Failed imports expose their reason on hover and can be
retried. Remove imported keeps the runtime's own files and conversations
continued here. Opening History or returning focus rescans imported runtimes;
the host limits completed rescans to once a minute.

## The conversation

Ordinary conversation actions, file approvals, task tooltips and system notification
descriptions call the process a runtime, whether or not a saved Agent role was seated.
Customize batch-install previews count runtime targets for both skills and MCP servers.

During a turn, **No activity for 12 min.** can appear beside the live step
after five minutes of silence, or after fifteen minutes while a command, tool
or helper is running. An approval or question from the conversation or its
helpers pauses the clock until it is answered or withdrawn.
**Stop** uses the conversation's usual Stop action. **Keep waiting**
clears the quiet mark in every window, including for Team seats, until new
activity and another full quiet period. If sleep delays the activity timer by
more than a minute, conversations still waiting for a quiet mark get a fresh
period. A mark already shown stays until activity resumes or you dismiss it.
The desk leaves the turn running until you choose to stop it.

Completed diagram blocks in replies and Markdown file previews open in **Diagram**
view. Choose **Code** to read the source, use **Copy** to copy it from either view,
or select the drawing to open it larger. A fence stays in code view until its
message finishes. If you are reading inside a long fence when it completes,
it stays in **Code** until you switch views or scroll past the plate. Diagrams
with colors set in the source use a light drawing surface in either theme.
Find in conversation shows the source of matching diagrams and scrolls to the
matched line. Closing Find brings back your chosen view.
If a drawing fails, the source stays visible with a short message.

A table in a reply carries the same small copy button a code block has, titled
**Copy table**, aligned with the table’s right edge. The button stays in view
when a wide table scrolls sideways. It puts the table on the
clipboard as tab-separated text, header first, so a spreadsheet gets cells, and
as the table's own sanitized HTML, so a rich editor gets a table; where only
plain text can be written it is the tab-separated text alone. The icon turns to
a check for a moment, and a refused write says so in the same notice a code
block's does. Tables in a message you wrote get the same button.

A turn the agent did not finish says why in one line and never ends the
conversation. If the agent's process is killed mid-turn the turn reads **Claude
Code stopped unexpectedly, so this turn did not finish. Send a message to
continue in this conversation.** with **Try again**, its background tasks stop
reading as running, and the next message starts a fresh process on the same
history. A turn that was cut off (the app quit, or the process died) is headed
**Stopped after …** with no failed count, and its reason, **Stopped before it
finished. Send a message to continue.**, is a neutral notice with an info icon
rather than the red failure card. It offers no button: the next message is the
way on. A turn the agent ended because the person declined its last step is
headed by what was declined and where it was going, on one line (**You
declined New page · 127.0.0.1:5173**), not **Stopped**, which is the person's
own Stop.

A turn whose sign-in the agent's service refused reads **Codex is signed out.**,
by the agent's own name, with one button, **Sign in**, which opens that agent's
page in Sign in. An agent often still names the account whose sign-in was
refused, so opened from here the page says which one that was and offers its ways
in, for that account too, until one works. The status, the address and the
service's own text are never shown. What the agent had said before stays. Once
somebody has signed in, or saved a key, the button is **Try again**, which sends
the turn's message again; sending any other message works too. Signing out or
removing the key makes it **Sign in** again. An agent HarnessDesk cannot sign in to gets
the sentence alone. Nothing signs anybody in or out by itself. An agent that goes
by a key the person set reads **The provider rejected the configured API key.**
instead, with the same button. A model service
the person set up with a key of its own is not the agent's account: refused, it
reads **The model service Acme did not accept its key.**, with **Try again** and
no Sign in. A refusal for another reason, such as a blocked network, a region or
a model the account may not use, keeps that reason.

While an agent sends a failed request again by itself, the line under
**Working for …** says so in place of the step: **Trying again, 3 of 5…**, or
**Trying again…** when the agent does not count. It is one line that changes, it
is not part of the conversation, and it is gone when the turn goes on, with an
answer, a step the agent starts, the plan, a changed file or a question, or
ends. What happens on this computer meanwhile, such as a running command
printing or a message you add, leaves it.

When the agent says nothing answers, the line reads **No connection. Trying
again…**, with no count. Codex says so; Claude Code's retries never do, so its
line stays **Trying again…**, with the count.

**Time without a connection is not work.** The desk notes when the line starts
to say **No connection** and when the agent is heard again, or that the turn
ended first, and keeps that with the turn across a restart. **Working for** and
**Worked for** leave those stretches out, and the clock stands still during
them; so do a Team's live line, an agent's card and the Team overview. A wait of
10 seconds or more is said beside the time: **Worked for 2m 0s · 4m 0s without a
connection**. The turn's hover clock says the same. Trajectory shows **No
connection** as its own part of where the time went, apart from **Model and
waiting**, and a step's own time leaves the wait out; the elapsed time there and
on each turn's heading still covers the whole turn. The desk can only mark the
connection as back when the agent sends something, so the few moments before it
does are counted as waiting. A turn with no such record, including every turn
from before the desk kept one, reads as before. So does a turn the desk had to
rebuild from the agent's own history, which knows nothing of the waits.

The phone is sent the same figures in its thread's words, with two limits the
desk cannot lift. The open chat on the phone times a running turn by itself, so
its clock goes on through a wait and is right once the turn ends or the chat is
opened again. And a turn that only answered draws there as its time alone,
without the wait beside it. A Run's and its steps' durations, and the activity
spans the phone is sent for a Team, still cover the whole time.

If the agent gives up for want of
a connection, the turn ends with **No connection. Claude Code stopped
trying.**, by the agent's own name, and where the service was there and too slow,
with **No answer in time. Claude Code stopped trying.** Both offer **Try again**
and, one press away, **Provider details**: why, such as the port or a proxy's
own reason, cleaned by the rules that guard what leaves for a phone, so no keys,
sign-ins or folders of this computer, and of a link only where it leads. The
address and token of the desk's own gateway are never shown anywhere. Where
Codex is on a model service of the person's own, the sentence names it: **No
connection to the model service Acme. Codex stopped trying.** The agent's error
is never its answer; what it had already said stays. A certificate it will not
accept, or a network that asks to be signed in to, keeps Claude Code's own
words, said once, since they say what to do. The failure is still there after
the chat is opened again. A chat the desk has no copy of shows the sentence
where the answer would be.

Opening a conversation from the sidebar, command palette or a conversation
link opens its folder as the workspace, including a worktree whose repository
is closed. Workspace-scoped Agents, Plugins and New Team follow that folder.

Hidden, closed conversations may release their cached transcript after the
host verifies its saved copy. Opening one restores that copy; active work,
mounted views, drafts and unconfirmed activity remain protected. While recent
activity cannot be safely saved, the conversation shows its retained history
with **Recent activity is still being saved.** If saved history is unavailable,
complete activity still held in memory remains readable as partial history.
Only a conversation with nothing readable shows an unavailable-history error;
its row and retained activity are kept. An unavailable body is never treated
as an empty, complete history.

**The header earns each button**: title · status group · browser button ·
terminal toggle · ⋮. The status group puts the ceiling, status, background work,
branch and plan readings on one chip ground. Hover or keyboard focus names every
reading in one card, including words folded away in a narrow pane. Working and
other agents’ limits stay neutral; an approval, failure or this conversation’s
low or spent allowance takes a tone while it needs attention. Working has a
square light that stays distinct when reduced motion stops its pulse. The context bar
stays beside the model in the composer, with its own usage card.

- The **git control** is the branch chip and the menu behind it: Changes with the
  count of files this conversation touched, the branch and folder, bring a
  managed worktree back to the main checkout or remove it, review uncommitted
  changes — in a conversation of its own, which opens, while this one waits in
  the sidebar as it was — and commit changes. Its glyph says where the conversation runs — a
  laptop for the main checkout, a branch for a worktree, which also wears a
  **worktree** badge, HarnessDesk's own or not — and in a narrow header the
  words fold away and the glyph stays.
- **Rename…** on a branch in the Git pane is refused while a Team that is not wrapped
  works on it, or worked on it: *“Fix the sign-in” works on this branch. After you
  wrap the Team you can rename it, but its restored chats may then open in the main
  checkout.* A chat's worktree is made again from the branch name on record, so after a
  rename one whose worktree is gone cannot have it back. Every other branch is renamed.
  A branch renamed in a
  terminal stops the Team's commits, and its card goes to **Needs you** with the whole
  command that gives the branch its name back, and how to go on. The branch a card
  finished on is held in the same way.
- **Request independent review** opens the built-in review Flow for the conversation's
  committed change, from the commit the conversation started on to the checkout's
  current HEAD. The host records that commit when the conversation's first message
  is sent, so it holds after the agent commits; an older conversation with none
  starts from where its worktree branched. It explains when no start can be found
  or HEAD has not advanced.
  The preview identifies the checkout and revisions, shows how
  many uncommitted files are excluded, and lets the person edit the shared brief
  and inspect the proposed seats and limits before starting a Team.

- **Plan meters** sit ambiently in the header, showing remaining quota and
  window reset times across connected providers.
- Under **⋮** sit conversation actions (remember conversation, compact context,
  or undo turn, according to what the agent supports) and a **View** group
  carrying every summonable panel: Browser, Terminal, Repository, Trajectory,
  Sub-agents, Activity, and Background tasks. Changes is the exception — it belongs
  to the git control right beside this menu, where it carries the file count, and
  a second copy would duplicate it. The open view wears a check in the accent
  gutter instead of its icon. ⌘K offers the same views as *Show …* commands;
  the sub-agent panel is *Show Sub-agents*, so it never reads like the left
  menu's Agents page, which ⌘K lists as *Agents*.
- **Save as an Agent…** is in ⋮ too: a name, what it is for and a ceiling,
  with the seat this conversation is on as the Agent's first; it is written to
  you or to the project and its brief opens in the editor
  ([agents.md](agents.md)).

**A conversation seated as an Agent is headed by it.** The header and the
sidebar row lead with the Agent's name — once, while the conversation's title
is still that name — the composer's agent chip names the Agent and the seat it
took, and the name card adds an *Agent* band: what it is for, its ceiling
(*Read only* or *Read only · asked, not enforced*), where it came from, the seat and every seat passed over, and
*The brief has changed since this started* once its file has moved on.

The same ceiling vocabulary appears on six governed-seat surfaces: the
conversation header, Agent name card, members popover, board holder, flow dry run and
Agent roster. The chip is neutral whether the limit is held or asked — most
runtimes have no control that holds one, so `asked` is the ordinary state, not
a warning. A held ceiling names the level (*Read only*, *Edit*, *Publish* or
*Merge*); an asked ceiling adds *asked, not enforced*. Those words and a hover
explanation make colour unnecessary either way.
The roster keeps two facts distinct: the Agent file's declared level and the
effective would-be seat after the seating grant narrows it. A plain conversation
has no ceiling chip.

**A worktree's work merges back from its conversation.** When a turn ends in
one of HarnessDesk's own worktrees with work that is not in the branch it was
cut from (the **From** its draft showed; for an older worktree, the branch the
main checkout is on), a notice over the composer asks, and each step after the
answer arrives as the same notice changing. Work not committed yet: the notice
names every changed file, says how many commits already on the branch go in with
them, and has the commit's message, proposed from the
conversation's name, and **Commit and merge to main** commits exactly those
files and merges them in one press. The desk makes that commit, so it works with
an agent that may not write the project's Git data; it runs no commit hook and
says so when the project has one. **Review first** opens Changes, where a commit
is the person's own. When the files changed meanwhile, or the commit or the merge
cannot be made, the notice says why. A press takes the work the notice was read
for: when the worktree is on another branch or has other commits by then, or main
has moved under a notice that counted against it, nothing is committed or merged
and the notice shows what is there now, with the reason. Once the worktree is on
another branch, the notice says which and names the commits that would go in, and
offers **Look again** before it offers the merge. Work that changes the project's own Git
hooks, where Git would run them at the merge, is not merged by a press, committed
or not: the notice names them and offers **Review first**, and the merge is the
person's own. When the project's folder was moved or
deleted, no merge is offered: the notice says where it was and where this chat's
files are, with **Show files** and **Archive**. Committed work: **Merge into main**, and
**See changes**, which opens every file the merge would bring in Changes. When
main has moved, **Bring main in first** stands by the words that say so. No
merge is offered of commits that cannot be opened first: the button comes once
they have been read, and when they cannot be, the notice says that and offers
**Open History** in its place. **See changes** and **Review first** open this
conversation's own work, its commits or what is not committed, whatever Changes
showed before: a task, History, or another member of a Team. A worktree that
stops answering takes the merge away the same way, with where it was. One that
was deleted leaves one line, also when the chat is first opened after a start:
*This chat's folder is gone, so its changes cannot be shown or merged here.*
Once its agent has been asked, the note on the removed worktree stands in place
of the message box, with **Recreate worktree**. A merge asked for ahead is held
to the same: where the branch's commits cannot be read, **Let the agent resolve
it** is not offered and the desk refuses it with its message, and what the turn
left is read once more before it is merged. The merge is tried before it is
made, so a merge that would conflict never touches the main checkout — the
person may have edits open there. It merges main into the worktree instead and
stops there, where **Let the agent resolve it** hands the agent the files and
has the result merged once its turn ends, **Resolve myself** opens Changes, and **Abort
merge** puts the worktree back. Merged: **Done** (the filled button, because
nobody asked to send anything out), **Push main**, or **Remove the
worktree…**, which is the removal dialog. **Not now** keeps the notice away
until there is new work. It waits while a conversation in the worktree is
working, and while anything this chat started still runs after its turn (a
background task, a server, sub-agents): neither the offer to merge nor a merge
already asked for goes ahead until that ends.

A merge asked for with **Let the agent resolve it** is made by the desk, once,
whichever page is open and with the window closed. When main has moved
meanwhile it is brought in as the button brings it in. The chat then says
**Merged into main**, its row is **New** as after any finished turn, and the
computer's notification says so too (Settings › Notifications, *Finished
turns*). When it cannot be made — a new conflict, files not committed, a Git
hook that refuses it, a turn that was stopped or failed, another branch, a chat
still working in the main checkout — nothing is merged. The chat says why over
what there is to do now, its row and the Inbox say **Needs you**, the
notification goes out under *Needs you*, and the desk does not try again by
itself. With the window in front and another page open, a toast says it there,
with **Open**. An answer on the notice, a new message in the chat, or a merge by
hand settles it.

**Anything the person does in that chat after asking calls the merge off.** That
is **Don't merge** on the waiting line, which stays there as long as the merge
waits, also while a server the agent left running holds it up; **Stop**, for the
turn, its sub-agents or a background command, however the agent then reports the
turn; a message sent, queued or put into the running turn; a change to the
messages waiting; taking back a turn; aborting the merge in Changes; and
archiving or removing the chat. Messages that waited before it was asked for stay
part of what it waits for, and so does answering what the agent asks, except for a
refusal with a reason or one that ends the turn. While the merge waits, the message
box says that sending a message calls it off, and so do the send buttons on hover.
Called off, the chat says so at once: the waiting line becomes "Not merged into
main: you wrote since." with **Merge when this turn ends**, which asks for it again.
It then waits as before, and is called off as before. The line stands for that turn
and the messages waiting behind it, and no longer: a server left running does not
keep it, and a later turn says nothing of it. After **Stop** it only says why, with no
button. When the turn ends, the ordinary notice takes its place and
says why beside its offer. Only one of these stands at a time. It raises no Needs you
and no notification: the person did it. Once Git has begun the merge it is made.

**A merge can be asked for ahead only of a turn that nobody has stopped**, the first
time as well as again: what a stopped turn left half done is merged by no press made
ahead, however its agent reports it. An answer that cancels the turn stops it, with a
reason or without; **Cancel** on a browser hand-off does not. A **Stop** that is refused
still calls the merge off, and it can be asked for again in that turn. Until a stopped
turn has ended the desk refuses, sends no message and says why. The next turn is another
matter. **Send now** stops the turn where the agent takes no words during one: **Merge
when this turn ends** goes away with it and is back in the next message's turn. Where
messages are held, **Let the agent resolve it** is refused as well, since its message
would wait behind them: send them or take them back first. A merge whose message was not
sent in the end is not made, and says so.

A merge still to be made counts as work when HarnessDesk quits. After a restart it
is not made: the chat says that HarnessDesk closed before it was made as soon as it
is opened, needs you, and offers what it would have offered once the worktree has
been read. When the chat goes on instead, by **Continue** or a message, that line
stays from the press on, before the agent has begun and while it works, with **Merge
when this turn ends**. If the message does not go, or a turn began by itself before the
person came, the merge needs them again afterwards. A phone and a paired
browser are told only that a merge stopped: they show no merge that waits.

The Git pane's conflict bar also offers **Abort merge**. When the main
checkout has moved to another branch, the merge leaves it there: the start
branch only fast-forwards (main is merged into the worktree first when it has
moved on), **Push** is not offered from a checkout on another branch, and a
start branch another worktree has checked out is merged there instead.
If a merge would overwrite a file Git does not track, the refusal names it and
keeps the checkouts in place.

**A worktree comes back as a branch.** "Bring it back to the main checkout"
checks the worktree's branch out in the main checkout and removes the worktree
— a checkout, not a merge, so nothing is folded into whatever the main tree was
on. It is offered on HarnessDesk's own worktrees; a checkout you made yourself
is yours to move. The folder goes, and anything git ignores in it goes with
it — the dialog **names those entries**, because `git status` counts none of
them and a category ("such as an `.env`") is not something a person can copy
out; what is only there is said first, apart from what can be built again. Only
packages and build output where the computer found no file of your own are said to be
built again, except for files you put there yourself: it does not look deep into
`node_modules/`.
Any other folder (`uploads/`), and a file of your own inside build output
(`notes.txt` in `dist`), is named as not in git. When the computer cannot tell within two seconds,
nothing is said to be built again. The same holds for **Remove worktree** and
**Discard worktree**.
It waits while a conversation in the worktree is still working, asked again right before the folder goes. Uncommitted work stops it: the dialog lists the files and offers to ask the agent to commit them.
When what goes along cannot be read, the dialog says so and offers **Look again** in place
of the move. When only some folders that git ignores could be looked through, it says that
there may be settings, keys or databases it does not name.
When the worktree is on another branch or commit than the dialog said, or git ignores
something there that it did not name, nothing moves and the dialog asks again.
If the incoming branch would overwrite a file Git does not track in the main checkout,
the dialog names the file and leaves both checkouts in place. Both checkouts
also stay in place if Git cannot finish checking the incoming paths.
The same goes for uncommitted changes in the main checkout to a file the branch changed
too, a merge, cherry-pick, revert or rebase that is not finished there, a Git command
that is at work or stopped half way,
and a branch that is checked out somewhere else as well: all of it is asked before the
worktree goes, and once more right before the switch.
The worktree's folder is only set aside until the main checkout is on the branch. If the
switch still fails, the message says why and the worktree is as it was, with
everything git ignores there. If the app is ended in the middle, the
next start puts the folder back, or says where it stands when something else has
taken its place. Where git was still at work in the main checkout just then, the
worktree gets its branch when you next open the conversation or the app. If something is saved in the folder during the switch, the
branch is in the main checkout, the worktree stays on no branch, and a warning
names what was saved. A switch git
reports as failed after making it (a failing post-checkout hook) completes, and
git's words come up as a warning. The conversation cannot follow its folder, so
a draft opens in the main checkout carrying it as a hand-off.

**Removing a worktree names what goes with it.** "Remove this worktree…" reads
the checkout first and lists every uncommitted file before it will discard one,
and lists what git ignores there on the same footing: the branch is kept either
way, but the folder goes and an `.env` in it goes with the folder. Files a dev
server or build tool keeps writing in ignored folders, such as a cache, do not
make the removal fail or ask again unless a name appears or goes or a file
changes size or mode. A save to an individually ignored file such as `.env`
asks again even when its size stays the same. The reading has twenty seconds.
Past that the removal is refused
with "Couldn't list what this worktree holds in time; nothing was removed", and
nothing is taken.

Remove here and in History also names the commits that only Git's record of the
worktree has, as Discard does: the changes a stopped rebase set aside, for one.
A commit that comes after the question is asked about again. When they cannot be
looked for, the question says that.

If only the detached checkout holds its commits, Remove asks you to create a
branch at its current commit first. History prunes other stale records and
names any record it kept to preserve a commit. Search History for the commit
ID it shows and choose **Create branch here…** before pruning that record.
A worktree whose folder is gone can also have staged files, changes a stopped rebase set
aside or commits of a submodule in that record alone. Prune keeps such a record and says what
is in it; Remove names it and asks.

A worktree of your own with submodules is not removed here unless it has uncommitted files
you agree to discard. The question then also names the commits in its submodules that are on
no branch they fetched, on whatever branch those were made, and asks again when one is added.
When they cannot be looked for, the worktree stays and the reason is shown.

The inventory includes paths inside submodules, including files saved in an
uninitialized submodule directory. If the inventory changes
before removal, the same dialog refreshes the list and asks you to confirm
again, even when the first list was empty.

**Branches a conversation left behind are listed, and merged ones go in one
click.** History › Worktrees › **Session branches…** lists the branches
conversations' own worktrees were cut on once no worktree has them out — what
Archive and Remove leave so a conversation can be put back. Each row names
the branch, with the conversation on hover, and a **merged** or **not merged**
chip measured against the main checkout's branch. A merged branch has nothing
that branch lacks: its Delete, and **Delete N merged** in the footer, delete
without asking, with `git branch -d`'s care. An unmerged branch's **Delete…**
asks first, saying its commits go with it. A branch you made yourself is never
listed, even under the same prefix; a branch checked out anywhere, in the
middle of a rebase or a bisect, or moved since the list was read, is refused in
words and stays. Done goes back to
Worktrees.

**Background work has a chip, then a panel.** While an agent has work running
that outlives the turn — a watcher, a test run sent to the background — the
header wears a chip beside the status ("1 running in the background"), and a
quiet count once everything has ended. Pressing it opens the Background tasks
panel: one card per task with the sentence the runtime named it with, the kind and
state in words, a clock, a stop control while it runs, and then the command under
a prompt mark and what it printed, scrollable. The side panel's own **Background
tasks** card gives each task one line: its name, how long, and Stop. Press the
line for the command and its output. Tasks that finished share one line, such as
"3 finished"; one that failed or was stopped keeps its own. A known output file is read
while the task runs as well as when it ends, so the same card shows new log
lines between turns. While something is running, every
door to the panel wears an indicator dot — the ⋯ menu item, the panel's tab, and
the conversation's row in the sidebar — so background work is noticed from
wherever you are. See [background-tasks.md](background-tasks.md).

**A plugin's job is one of those cards, and Activity lists them all.** A job
an agent or a panel button started — a build, a render, an export a plugin
runs for minutes ([jobs and artifacts](extending.md#jobs-and-artifacts)) —
is a card among its conversation's background tasks: *Job*, its state in
words (Waiting, Running, Done, Failed, Stopped, Interrupted), its duration,
how far along it is as a figure, what it is doing on the line under its
name, and Stop while it runs. **Log** opens its output on request and keeps
showing new lines while open. When an open log finishes empty, it says
**Nothing was logged.** Once the job is done the line under its name
names the files it made. A job
that did not succeed says why, whole. Activity heads its tasks with the
desk's **Jobs** card: every job on the desk, whoever started it and from
wherever, each with its plugin's name, Stop on the live ones and **Log**,
which reads the end of the job's log and the names of what it made when
asked. The card is absent while there are none, and opens itself while a job
runs or one needs a look. A job the desk's restart cut short reads
**Interrupted**, with that reason, rather than running forever.

**When an agent's job ends, its conversation hears of it once.** The agent
gets a notice with the job's state, why it failed, the end of its log and its
artifacts, with the plugin's own text quoted. In a running turn the notice
goes into that turn. In an idle conversation it opens one turn, and the
transcript shows it as **Context added · Background job ended**, the desk's
words, never as the person's message. Jobs that end close together share one
notice. When nobody may be woken, the conversation gets a quiet line instead,
such as *Background job "Upload" stopped. The agent was not woken: you stopped
its last turn.* (muted as *Background job ends*). Nobody is woken when the
person stopped the job or the last turn, or for a job a restart interrupted.
The same holds when the conversation is closed, archived, waiting on an
approval or a question, run by the Lead or a Team run, or its agent cannot
reopen it, and after five wakes since the person last wrote there. A closed
conversation's line waits until it is opened.
**Settings › Permissions › When a background job ends › Wake the agent that
started it** (on by default) turns waking off and keeps the notices.

A plugin's panel can show a picture or a video it keeps as an artifact. The
window reads it from the desk on that plugin's behalf; a picture opens larger
on a click, a video plays in place with the platform's controls, and one past
16 MB waits for **Show the video** rather than loading unasked.

An agent’s named development server appears once in the side panel, under
**Servers**, with its name, how long it has run, its loopback address, a copy
button and **Stop**. Press the row for its command and recent output, which it
keeps even after a reload. The row below a finished turn shows the server name
with its ready address underneath. Select an address to open it in that
conversation’s Browser pane. Hover over the name to see the command. A server
that has ended moves to **Background tasks**.

**Stop** ends the server and its child processes. The card says **Stopped**
and the sidebar shows no failure mark for that server. A server that fails on
its own still gets a failure mark. Finished servers stay on the list until you
clear finished work or start that name again. Archiving or deleting the
conversation stops its servers.

**One conversation on screen.** The middle of the window holds one primary
destination at a time: a conversation, or a room. It is not split into loose
secondary panes; secondary tools (files, diffs, previews, browser, terminal)
dock along the edges.

**The transcript folds by information, not by count.** Reasoning is
collapsed with its summary, file changes are per-file diffs, context blocks
are a single "Context added" row, and prose, plans and errors are never folded
— those are what a person is reading. Tool calls fold in two postures, decided
by what their labels carry:

- A step the app could only template — Codex's "Ran a command", "Read files" —
  joins a burst that collapses to one node with a count, and a finished turn of
  them folds under "Worked for 1m 14s · read 6 files, ran 2 commands ›", the way
  Codex's own app folds it.
- A step the agent *described in its own words* — Claude Code's shell tool asks
  for a sentence on every call: "Find every caller of Limiter.take" — stands in
  the flow, one line in the text face with a verb glyph, never batched. A
  finished turn with one to three of them reads back open: there the sentences
  are the record, and a fold would hide what the reader came for. Closed by
  hand, such a turn's fold reads the sentences back as its receipt rather than
  a tally.
- A finished turn with *more* than three described steps folds like a templated
  one, to a count of everything it did: "Worked for 2m 14s · edited 2 files, ran
  7 commands, read 2 files · 1 failed ›". Past a few, a list of sentences between
  the question and the answer is scrolled past rather than read. Opening the
  fold shows every sentence exactly as a standing turn draws them. A running
  turn always shows its steps, and folds when it ends unless it was opened by
  hand; a stopped turn folds the same way, its warning and counts on the line.
  A turn with a failed step stands open instead, when it ends and when it is
  read again later, and so does the step group holding that step; the failed
  row keeps its output behind its own click, and the fold's chevron still
  closes it to "· 1 failed". A declined step is not counted as run; it is said
  as "declined".

**Browser work is one card per stretch.** Calls to the desk's browser tools
that follow one another gather into a single card, whichever agent made them:
a small picture of the page as the agent last saw it, the page's title (its
site when it has none) and a step count. While the stretch runs the card stays
folded and names the step under way as a verb — **Clicking**, **Filling in
fields**, **Waiting for you** — and the live line under the conversation uses
the same words. Finished, it reads back in the past tense, "Opened
localhost:5173 · 6 steps", with "1 failed" beside it when a step failed; in a
finished turn it sits inside the turn's own fold. Opening it shows every call
as it is drawn anywhere else. Reasoning between two browser calls stays inside
the card; a message, a command or any other step ends the stretch, and the
next browser call starts a new card. The picture is only ever the image the
tool returned with its result, so drawing the card fetches nothing, and the
page's title and text are agent output that go through the sanitizer.

**Running browser steps** names one call in that card. Open the call to
see each action in order, where it stopped and any pictures requested
during a hold or drag. A small picture gives the factor for aiming in
full screenshot pixels. Stop and handing the browser to you end held input.

A saved picture appears with its name on the tool row. **Show in Finder**
reveals the PNG on the desktop. An individual conversation shows play
reports with the steps, location, confidence, tested commit, pictures
and captured console errors.

In a Team, open **Findings** and select the run. **Also seen by** keeps
each tester’s evidence together. Use **Split into separate finding** when
two problems were grouped together. Choose **Real**, **Not real** or
**Intended**. A real finding offers **Add to board** and, when the run
declares faults, a **Planted fault** selector.

The trust table includes testers who filed reports, seats in the same
role and seats with “test” or “play” in the role name, even if they filed
nothing. It counts distinct planted faults found, reports judged
not real, and all sure and unsure reports per tester. Attached reports
share the row’s verdict until split. First finding measures elapsed time
from the start of the run. A dash means no report yet.

A seated Agent’s brief starts as one closed **Agent brief** row in its
conversation and in Split. Opening it shows the headings, lists and
full standing order; other housekeeping notices stay on their plain rows.
A completed turn keeps its work summary in neutral ink even when a sub-step
failed; the count remains visible and each step keeps its own result in details.
Board tools use plain action labels (for example, **Pick up a task** and
**Check who is editing these files**), with their tool identifiers inside the
opened row. An agent's own verdict, including “Committed”, stays verbatim.

Opening any step shows the command under a prompt mark, then what it printed;
the sentence never has the command glued to it, because a sentence in monospace
with a shell line hanging off it teaches a CLI that does not exist.

**A bubble holds what a person typed, and nothing the desk composed.** The
wrapper's shape cannot prove who wrote it: a person can paste the same text.
Newly sent messages record the exact boundary of the desk-composed prefix, so
only blocks inside that boundary fold beside the message as "Context added".
Wrappers the agent's own app adds are peeled by its adapter and fold as
"Sent with your message"; they have no desk-composed record.
The block stays available exactly as sent because it
is context the agent received; an identical wrapper beyond the recorded
boundary stays in the person's words. Its first typed line also names the
conversation, even when that line is a pasted wrapper.

**What the conversation put on the forge is a row of its own.** A pull request
opened or updated through the desk's own tools, a review or a comment posted
through them, appears as a publication row: a verb, then the thing as a chip —
GitHub's mark and `owner/name #n` — then its state in a word. Hovering the chip
opens a card with GitHub's own text on it: the title, the author and size, and
the opening of the description as GitHub holds it, which is where the signature
the desk wrote is read. Pressing it opens the page. Customize › Plugins › Git
has Description, Review and Comment signature templates. Their placeholders
are listed once above the settings rows; a blank value turns that kind off.
An untouched field shows its default as its own text, so emptying it is a
change Apply saves.
Its Commit co-author row is the line the desk adds to each commit it makes for
an agent; blank adds none, and a value that is not one
`Co-authored-by: Name <email>` line is refused when saved.
The default signature names the Team role and the agent's own model and effort
labels. The first review round in a Run is 1; later reviews count only earlier
review rounds in that Run, and the signature omits round 1. Outside a Team the
role and round drop out. A description keeps the latest seat for each role and
agent pair, up to eight pairs, so a fixer's update preserves the writer's credit.
Adding a ninth drops the earliest-added pair, even if it was updated later. Comments carry their
signature on the first visible line, descriptions on the last. Nothing about it
rides in the conversation: the agent is told, through its own instruction
layer, to use the tools; the desk does the rest. Text a person writes
themselves carries no signature.

Once a turn's work is committed, its changed-files card counts the commits
rather than the edits: every file of each, with Git's own added and removed
lines, a file once however many commits touched it. It shows **Committed
<short revision>**, or **Committed in 2 commits** with the revisions on hover,
and hides Undo.

The desk works this out when the turn has ended and keeps it with the turn; the
window and a paired phone read what is kept, and nothing waits for it. It waits
for the turn's background work first, the sub-agents and tasks the agent left
going, but not for a server or a plugin's job, and not past the next message.
While it waits, a commit the turn made still shows as **Committed**; the
sentences follow once the wait is over. What the card says beside the commit is
about the turn as it ended: a file changed or deleted afterwards is not held
against it.

The commit itself can come later. When a window shows a chat, comes back to it,
or a turn there starts or stops, the desk reads HEAD once in the background. If
it has moved, it looks again at the turns without a commit, and at those whose
commit HEAD no longer holds after a reset, an amend or a switch of branch; so
"do it" followed by "now commit it", or your own commit, turns the first card to
**Committed**. A turn with nothing kept, from before this or left waiting when
the desk closed, is looked at the same way. A commit found later gets
**Committed** and no sentence. A phone reading a chat never starts a look.

A Git that failed or did not answer in time is not "not committed": the desk
keeps nothing of it and tries again at the next look, and a turn's end that
could not be read is worked out then, sentences and all, unless the desk has
been closed meanwhile. Undo asks Git itself when pressed, refuses committed
edits, and writes nothing when Git does not answer. On a Git older than 2.37 no
card says **Committed**, since the history search needs it.

The card may miss a commit but never claims somebody else's, so a commit counts
only on proof (`session/turnCommit`, then `git/commit` for the files): it holds
the recorded edits, or a step of the turn made it. A step made it when Git
printed it there, or when the step ran a commit command that did not fail and
names the commit's whole subject or shows its id, in that step's seconds. That
a commit was made during the turn proves nothing, and neither does a log that
shows one from before that step. A chat an agent replays without the times of
its steps finds a commit by what Git printed for a commit command or by the
subject the command names; without any times, that subject has to be the only
one in the history. When only a merge holds the edits, the card says
**Committed** and lists the turn's own edits, since the rest of a merge is
other work. The turn's own files come first, and an edited file that is in none
of the commits keeps its own row and figures. Files the turn neither reported
nor named in a command are not called its edits: the title then drops
**Edited**, and hovering such a file says that the desk cannot tell whether the
turn changed it. That is not a warning, and neither is a file a command wrote
instead of the edit tool.

A sentence stands under the card's head only for what to look at, names the
files (three, then how many more), and opens them in Changes when pressed:

- **Not in the commit: …** — files that differ from the last commit as the turn
  ends, among those its edit tool wrote and those a command of it names as
  written. Ignored files and files outside the repository are never named.
  Changes is where such an edit is discarded.
- **In the commit, changed before this turn: …** — a committed file that already
  held changes when the turn began. A file last written while an earlier turn of
  the same chat ran is that chat's own work and is not named, so "now commit it"
  says nothing.

Each needs proof, and without it nothing is said. The desk reads which files
hold changes as each turn begins. It cannot tell who saves a file while a turn
runs, and a script that writes files without naming them leaves nothing to tell
them by. A paired phone is sent the same sentences, naming up to ten files; the
iPhone app does not draw them yet. A commit of more than a hundred files lists
the first hundred and leaves the rest to Review. Undoing a commit belongs to the
Repository pane. Edits without commit evidence keep the existing Undo and Redo
actions; where a command also changed files the card does not list, Undo's hover
names them and says they stay. A workspace refresh rechecks each card's own
checkout, including a conversation in another worktree.

**Under every finished turn, a summary**: files changed (Review → the Changes tool),
commands run, tests passed or failed, what broke, and "waiting for your
answer" when the agent ended on a question. All read off the items by
`lib/turn-summary.ts`. The transcript says how the agent got there; the
summary says where it got, for the reader who did not watch.

**The host keeps the transcript.** Its local database stores the complete
record, and backups keep it restorable. Reopening a conversation shows what
happened even when the backend forgot: Cursor keeps nothing readable, and ACP
replay is lossy. A prompt with several content blocks replays as one message,
not one turn per block. Reopening without a replay keeps the transcript already
on the desk and adds new turns after it. When the agent can name its source file, an unchanged
record opens from the local copy; a changed record is read again and folded
into it. If that record is gone or cannot be read by the agent, the transcript
says **HarnessDesk’s copy** in one quiet line at the top.

The search palette finds a conversation by its name, or by words in your
messages and the agent's answers. A name is found however old the conversation
is and whichever agent had it, including a name you gave it; a name that matches
is listed before a match in the text, and an exact name first. A Team's
conversation is found by its name too, also when its Team is no longer on the
desk. An archived or removed one is not. No agent is asked for the chats it keeps
for itself: those are found in [Imported](#imported-history). **Include tool
output** adds output from tools and commands, with those hits marked
**Tool output**. Reasoning stays outside search, and the choice is remembered
on this viewer. When the desk reaches its time or result limit, it shows the
matches it found and says there may be more.

**A question from the agent opens the question card**, its choices as rows
and **Send** to answer. When the agent takes an answer of the person's own, a
field sits under the choices, **Type your own answer**, or **Type your answer**
on a question with no choices. For a question with one answer, typing and
choosing replace each other; for one with several, the typed answer goes
after the chosen ones. **Send** needs a choice or typed answer. A form that
supports skipping offers **Decline**. **Send**, **Cancel** and **Decline** have
no number key. A card
that opens while a sentence is being typed waits for a pause before it takes
the keyboard, and words typed on it go back to the box they were for. Enter in
the field sends a card of one question once something is typed, and does
nothing on a card of several. Escape in the field leaves it for the card and
keeps the words.

**Attach** is available on cards that accept a typed answer. Choose an image
or find a workspace file where the conversation supports it. You can also
paste or drop images onto the card, preview them and remove them before
sending. An image picked after its question closes is discarded. The file
picker reports a failed search separately from an empty result. Choose or
type an answer first. The attachments follow in one message naming the
question. It goes to the running turn when accepted there and through the
queue when the turn has ended or refuses it. If the answer fails, the
attachments stay on the card. If queueing fails, use **Restore** in that
conversation’s composer to get the follow-up back. If steering was
unconfirmed, check whether the attachments arrived before restoring them.

### The browser's questions

A site the agent has not been allowed to use opens the ordinary docked
approval, titled with the question itself: **Allow *agent* to use
example.com?**, where the name is the runtime's presentation name. The answers
are **Allow for this turn**, on which the turn's later calls of the kind go
through, **Allow in this conversation**,
**Always allow example.com** (the site by name), which is saved and listed in
Settings › Browser › Sites, and **Don't allow**, which lasts for the turn and
reaches the agent as a sentence it can read, so it can ask in chat instead.
The card names the page the call acts on (**Address**), and for files on this
computer, asked as **Allow *agent* to open files on this computer?**, the
**File**, relative to the conversation's folder when it is inside it; full
developer access names the **Page** and the **Requested action** or protocol
**Call**. The Page shows the site and path. **Show the full address** reveals
the query and fragment when present. A resize request includes the requested
dimensions when both are given. Every answer to a browser question is drawn
alike, and the declines and grants can move to separate rows together.
A grant of access has no default answer. A download, a
file upload and developer access on the site (**Allow *agent* developer access
on example.com?**, for running its own code in the site's pages) each ask their
own question in the same card, with the same four answers. A download that
comes from a `data:` address is **Allow *agent* to download a file the page
made?**, and is never kept.

A raw protocol call asks **Allow *agent* full developer access to this
conversation's browser?**, with the reason *It can read and change every site
open in it, including sign-ins.* Its answers are **Allow for this turn**, **Allow in
this conversation** and **Don't allow**: there is no Always, and Settings never
lists it. A [saved sign-in](browser-control.md#saved-sign-ins) asks separately
for one account on the current site. The person can allow one use or allow
that account for the conversation. Later developer access cards warn that
the agent could read what the page holds.

A hand-off is drawn where the person will use the page. When the agent hands
the browser to the person — to sign in, enter a code or pass a check only a
person should — and that conversation's Browser pane is open and visible, the
pane comes to the front with a bar over the page, ***Agent* needs you** and
the agent's reason, and two buttons: **Return control** and **Cancel**; no card
covers it. Anywhere else — pages in the system browser or a separate window, a
seat's lane profile, the phone, the web build, a pane that is closed or
showing another conversation — the same question is the ordinary docked card
with the same two buttons, so it can always be answered. The agent waits until
one is pressed or the turn stops, its other browser tools refuse in the
meantime, and the conversation's row reads as waiting on you, as it does for
any question.

### A skill's shell command

A shell line a skill runs while it loads arrives as the ordinary docked
approval, titled **Run a command for the skill “name”?**. Skill is an
`ApprovalMeta` fact and Command an `ApprovalCode`. The answers are **Yes**,
**Yes, and don't ask again for this command in this conversation** and **No**;
the standing answer covers that skill and that exact command only. A read
ceiling, bypass mode and don't-ask mode decide without the card, as they do
for a shell call. The card exists only where the agent's bridge declares
`skillShellGuard: true` at initialize; for the Claude Code bridge that means
the Claude Code it runs is 2.1.332 or later. With an older or unknown version
the hook is never registered, and those lines run unasked, as the agent itself
runs them.

### Git writes and the Git record

A gateway push arrives as the ordinary docked approval, titled **Push
`branch` to `owner/repo`**. Repository, Branch and Head are `ApprovalMeta`
facts. Its reason explains the host's own copy and recorded push; its answers
are **Push**, **Push this branch without asking** and **Don't push**. A first
push pins the project's repository, and one that makes the branch lets the
conversation push there again without asking; the card says so, and **Push**
is then neither filled nor on a number. A rewrite always asks again.

An agent's own command in Ask mode gets a docked steering card. `ApprovalCode`
shows the command, `ApprovalMeta` shows Repository, Branch, Head and what it
**Becomes**, and one `ApprovalReason` explains the choice. The answers are
**Push through HarnessDesk**, **Let it use its own git** and **Don't push**.
Own git is a one-off alternative, never a standing grant. Forge operations
say **Write through HarnessDesk** and **Don't write**. An accepted steering
card also approves the matching first push; rewrite approval remains separate. Refusals and results reach the command's own output and the thread.

Branch publications read **Pushed**, a branch chip, and the short SHA with
**new branch**, or the commit count on the previous head when known. A merged
PR publication reads **Merged**, its PR chip and the **Merged** state pill.
Always mode adds a notice row saying **Sent through HarnessDesk · your choice
for this project**. A successful concrete write made outside the gateway
gets **A push went around HarnessDesk**, or **A forge write went around
HarnessDesk**, in the conversation's existing warning notice placement, then
the command. Where it is not certain that the command made the push, the notice
says what is known: **A push was made while this command ran**, the branch that
moved, then the command. One push is said once, and one made with the app's own
Push button is not said. The command is cut to one line, without the user and
password of an address, a header or another secret.
Mentioning git in prose and dry runs do not raise this warning.

Notes on git and forge writes that follow each other in a turn and open with the
same words fold to one line, those words and a number (**Forge change refused
×3**), opened with a click like a fold of steps. One note alone is drawn as
itself. A test run's pushes into throwaway repositories fold as **Not pushed in
temporary folders ×213**. A push counts as one of those only when its own
options aim it at a repository in a temporary folder that is neither the
project's nor a copy of it; every other refused push stays a line of its own.
Folding changes only what is drawn: each note is kept, and found by search, as
itself.

A pull request's hover card has a **Record** section, also present in the
Lead's PR panel. `SectionHead`, `Rows`, `Row` and `RowMark` show each write's
operation and who, where and when. An outside head has an **Outside** title
chip and says **Seen time. Not written through HarnessDesk, so no one here
is named.** A commit author is never substituted for the unproven pusher.

The project page places **Git record** after Checks and Provenance. Its
**All / Outside / Refused** views show counts above `PageRecords`, with State,
Where, Who and When columns. Rows open their conversation, Goal or forge
reference. Pages show 50 entries and **Show earlier**; opening or focusing
the page and branch/PR publications refresh it. An unpinned project says
**No pushes yet. The first push you approve pins this project's repository.**

**Settings › Permissions › Git writes** offers **Send agents' own pushes
through HarnessDesk** as **Ask each time / Always / Never**, and **Record
pushes HarnessDesk did not make** as a switch. Host writes are always
recorded. Changes take effect at once in open conversations with steering
installed. Turning steering back on for a conversation opened with Never
requires a new conversation.

The project's **Git writes** section shows **Pushes go to** as a read-only
pin and **Agents' own pushes** as **As in Settings (current) / Always / Ask /
Never**. One `MenuNote` explains that with Never, an agent's own push can
still appear as Outside and is named for nobody; the global outside-recording
switch controls those observations too.

An outside change on the Lead's followed branch is a warning `Banner` headed
**branch moved outside HarnessDesk**; a rewrite is a danger banner headed
**branch was rewritten outside HarnessDesk**. They explain that pushes stop,
checks and reviews continue, and nothing outside is attributed. **Take the
branch back** uses the existing reclaim decision, bound to the observed head.

## The composer

A message box nobody writes in is one line. It says what it asks for, what a
message from it will do (Plan when it is on, the permission, the model) and has
one coin: Stop while something runs, else Send. Press anywhere on it, or just
type, and it opens upwards; nothing you are reading moves. It stays open while
something is in it or you are in it, and rests again once you have sent. A new
chat's box is open. A Team's box and Dex's are the same, and the one several
chats share runs from the first chat's words to the last one's.

Type `@` to find a workspace file. While a refined search is pending, the
previous results stay available and Enter still selects the highlighted file.

**Agent names a role; Runtime names the program that runs a conversation.**
The composer chooses a Runtime. A conversation seated as an Agent keeps the
Agent’s role name and Seat; its runtime name comes from `RuntimeInfo.presentation`.
Customize’s **Declared by** filter selects Agent roles, while **Loaded by**,
**Install for**, and **Which runtimes load it** describe runtimes.

While a draft’s runtime starts, its composer row shows **Starting**;
a runtime that is not on this Mac shows a neutral **Not installed** chip, and
one that is there and fails a red **Not working** chip; either opens its page in
Settings › Runtimes. Send stays disabled and its hover title explains why,
including **Choose a working installation in Settings** after a failed version
check. Ready drafts omit the readiness chip and keep the same typing prompt.

A fresh draft focuses its enabled text box and asks **What should we build?**,
with one line: **Describe a task.** The
folder control shares the toolbar's centre line and spacing. It shows
**No folder** until a folder is chosen, then its name with the full path
on hover; worktree choices remain beside it. Choosing a folder keeps the box's
height. Details shows **Not chosen** or the folder name (full path on hover);
the card's head says how full the context is once usage is known, and says
nothing before. Drafts omit unreported permissions and branches and an
empty Plan card. The sidebar has no global empty-state text: Projects retains its heading,
filter, options and + even without projects. Each project owns its empty row. Neither pane names
another client or a history source.

Until a conversation on this desk, archived ones included, has finished a
turn, a new draft opens on a welcome instead: **Welcome to HarnessDesk**, one line on what the desk is
for, and a list of runtimes. Each runtime on the desk shows its state and its
one next move (Sign in, Use for a ready one that is not the draft's, or for one
that is not installed the commands that install it, each with Copy); the
draft's own carries a **Selected** chip on its name's line (its hover names
any runtime that is out of quota); each runtime installed on this Mac is a row with **Add**, and a runtime
an Add makes is asked at once, its chip reading **Checking…** until it answers
Ready or the reason it cannot run. Add selects that runtime for the draft unless
the person has already picked one there. A selected runtime that needs attention
shows its reason and any action on its row. A runtime installed from a terminal is found
when the person comes back to the window, here and on every page that calls it
**Not installed**, without a restart. Above the runtime list are the folder
(**Working in storefront · Change**, or **Choose folder…**) and three examples
(**Explain this project**, **Find and fix a failing test**, **Add a README**)
that fill the text box without sending. An added offer keeps its place in the
list. Last, while the draft
defaults to a new worktree, **Changes go to a separate copy, a new worktree,
until you merge them.**: under everything else, so choosing a folder moves
nothing on the page. While no runtime can run, the
folder and examples give way to a line naming what would fix that, and Add
reads **Add and use**. On a Mac with no runtime installed, one that this
build of HarnessDesk carries a copy of comes first, marked **Nothing to install**, and the line
under the list is **See every runtime you can add, and how to install it: Add a
runtime…**, which opens Settings › Runtimes › Add a runtime. The welcome replaces the sign-in, plan-window and
unavailable panes described below until the desk has worked. A Team with a
member or a completed card counts as work here. The welcome waits for the
desk’s conversation index.

An empty conversation offers runtimes already installed on this Mac, with a
compact row of each runtime's name and a small secondary **Add** button beside
**Installed on this Mac**. The pane draws before the background scan answers;
it refreshes when the draft is open and the window regains focus. Dismissing
the offer keeps those runtimes out of the pane. Newly found runtimes can still appear. Adding uses the same registration as Settings › Runtimes › Add a
runtime. The new runtime becomes available in the composer, and its offer
disappears. When the draft's runtime cannot run (out of its window, signed
out, or not working), the added runtime also becomes the draft's runtime.

Until the person picks a runtime, or a pick from an earlier launch is restored,
a draft whose runtime cannot run moves to the first runtime that reads Ready,
in the roster's order, as each reading of accounts and usage arrives. That
move is not saved as the person's pick, and it never happens under an open
conversation. The offer to share skills and servers from the other runtimes
waits until a runtime has finished a turn on this desk.

A signed-out runtime’s empty conversation offers one normal Sign in button.
Its composer does not repeat the sign-in notice while the page already explains
it; an existing transcript keeps that notice and its action. In Editor mode,
the notice returns to the strip while the conversation panel is hidden.
A runtime that has not been asked yet — an ACP agent before its first session,
or an idle one whose status command has not run — is **Not checked yet**, not
signed out and not accountless: its conversation opens normally, its seat stays
offered and it is listed as Ready, and Sign in keeps the ways in it declared
below that line. A runtime that has completed a turn is past that: a reply
came back, so it reads **Ready** everywhere, whether or not its account or plan
reading has answered, and its account is not called Unverified. So does one that
is running and has just named the one account it is signed in as, however old
its usage figures are: some agents keep them in a file of their own that may
be any age. That answer counts only when it was asked for since the agent
started and has come back — one held from before, or kept because a later read
failed, does not — and not once something has been refused: a usage read turned
away for its sign-in, or a latest turn that failed for its sign-in, its credit
or its rate limit. A limit that said when it resets stops counting once that
time is over. When only the
usage figures are old, the account row says **Usage not current** and shows no
reset or limit from them, and its usage cards say **Not current**, not Unverified; a limit read from an old figure is never drawn as
current. An agent the desk told to use a stored key is not unchecked
once that key is removed: it reads as needing a sign-in again, and the desk
presses none of its other ways in for it. A runtime whose program or required
CLI is missing reads **Not installed** from the moment the desk opens, not Ready
until its first conversation; one run through a package runner (`npx`, `uvx`)
names the missing runner and what provides it instead of offering the agent's
own install command.

Storing a key while an ACP agent is not ready says it can pick up the key on
its next start; it does not claim the agent restarted with it.

An ACP browser sign-in that has not answered after five minutes stops waiting
and returns to its sign-in choices. The desk says the agent may still finish;
that wait ending does not sign the agent out or cancel its own browser request.

Opened for one runtime, the sign-in window ends when the account is there: its
title becomes **Signed in to** the runtime and **Done** closes it, the one
filled button of its footer.

A runtime that can hold more than one account offers **Add another account**
once signed in, beside Done. Antigravity asks for a name first; an empty one gives
“Antigravity 2”, “Antigravity 3” and so on. Each account is its own row over a
folder of its own, keeps its own conversations, and is removed on its own:
removal asks it to sign out and moves its folder to the Trash.

*The textarea carries intent; chips carry context and capability.* Full design
in [extending.md](extending.md). A choice made in any of the composer's pickers
— place, agent, model and effort, mode, permissions — is a step on the way to
sending, so the keyboard goes back to the message when a row is chosen;
Escape, Tab or a click outside leave it on the picker.

- In a committed project, choose **Work in → Test this commit…**. Enter a
  hash, branch or tag, or leave the field empty for the current folder's HEAD.
  Choose **Test**, then send the first message. The agent needs a read-only
  mode. It can run commands and start its own server in a separate checkout.
  The title shows **Testing** and the short hash. Hover for the full hash and
  subject. Handing off the conversation includes the original commit.
- **Work in** says where a new conversation will run, while that is still a
  choice: **New worktree** by default in a committed repository, **Local** (the folder as it is), a worktree the project already has,
  or **New worktree** — named and based in a dialog, and made when the first
  message goes, so an abandoned draft leaves no branch behind. A folder that
  is itself a worktree wears its branch and a worktree badge, never Local —
  and from one the menu also offers **Main checkout**, the place the branch
  came from, which is not a checkout HarnessDesk cut and so was missing from
  the list of worktrees entirely. A place whose folder the app has proof is
  gone is greyed there with the agent's own words, rather than dropped.
  Each place has its own glyph — a laptop, a branch, a branch with a plus —
  so a narrow composer that keeps only glyphs still says which. Beside the
  folder chip, the open folder chosen as the place reads **Local**, not the
  folder's name a second time. Once the conversation exists the control is
  gone; the header says where it runs, and the side panel's Workspace marks a
  conversation in a worktree with a **worktree** chip beside its folder.
- **A chat's worktree is called by that chat.** The desk names the folder and
  branch it cuts by an id, so the composer, the **Starts in** and **Workspace**
  cards, **Continue earlier work**, the sidebar's **Existing worktrees**,
  Settings, History's worktree list, the review dialog and **Remove worktree**
  all say the title of the chat the worktree was made for. A chat that came to
  it later, as a reviewer does, never names it, nor does a Team that sat a seat
  there; archiving the chat keeps the name, and renaming it renames the
  worktree. Two rows that would read the same say their agent behind the name
  where that differs, else the short id of each; no other row carries either. A chat with no title is said by
  its day and first words (**Dec 12 · why is the cart count wrong**). The
  folder and the branch are on hover, and the card's branch row says the branch
  itself. In the composer the folder chip then says the project.
- **+** attaches images, adds files (@), opens slash commands (/), attaches
  plugin context providers, or changes the project folder.
- **Issue or pull request** under **+** lists open items for the draft’s
  project or the conversation’s checkout, newest activity first. Once the
  checkout is verified, the picker uses the pinned repository or the checkout’s
  GitHub origin. Search by title or number and
  use the arrow keys to move through rows. Enter and **Attach** wait for a
  number’s lookup and use its title and full reference when there is an exact
  match. If there is no match or the lookup fails, the chip keeps the number
  you typed. A URL attaches immediately.
  **Start from an issue or pull request…** in the command palette opens the
  picker in a new conversation draft. Starting from a linked worktree opens the
  draft in the main checkout and keeps its existing words. Picking a row adds
  its reference chip and offers an editable message if the draft has no words. The
  message opens with the item's number and title, so the conversation and its
  worktree are named after it. Send reads the reference and starts the
  conversation in the place shown under **Work in**.
- **Chips** ride above the textarea and resolve at send: files, images, skills,
  a referenced conversation, a hand-off packet, a plugin's context provider. A
  chip that *fails* to resolve stops the send rather than letting a message go
  out missing what it promised. Three things that look the same are not: a
  provider that does not apply to this conversation is never offered; one whose
  plugin has gone takes its chip off the draft and says so, rather than refusing
  every send; and one that is here with nothing to add is left off the message
  and named.
- **The runtime chip** names who reads the next message. For a conversation that
  is the runtime it belongs to, and the menu offers to hand the conversation to
  another runtime — summary, full transcript, or files changed. For a draft it
  switches which runtime starts it. A conversation seated as an Agent names the
  Agent here, and the seat it took, even on a desk with one runtime. Below the
  runtimes, the same menu lists every agent installed on this Mac that the desk
  has not added, each with one **Add** (the welcome's and Settings › Runtimes'
  own detection and add path); on a draft the one added also starts it, so
  trying another agent is one menu, not a trip to Settings. **Add a runtime…**
  closes the menu for everything else. The *Switch agent* list on a new draft is
  this same control, not a second one.
- **Model, effort, permissions and mode** are controls, not chips: they shape
  *how* the message is read, not what it says. Beside the model sits the
  context bar — how full the window is for whichever runtime this pane talks to
  ([context-usage.md](context-usage.md)). When a runtime enables a model setting
  itself, its reported state appears in the model control’s hover text and as
  a chip beside the model name in its menu. This status comes only from the
  runtime’s report; an effort level or model name never supplies it. Reports
  are observations and are left out of saved preset preferences.
  **Default** beside a model or an effort always means one thing: what the agent
  starts with in this project when nobody chooses. The agent says it itself
  (`lib/agent-default`, from `runtime/sessionDefaults` with `fresh`), and the
  model menu, Settings › Models, New Team and an Agent's seats all read that one
  answer. It is asked for when the menu or the page opens and is not known yet,
  once per agent and project, because asking can wake an idle agent; until it is
  known no row is marked. An answer forgotten while the menu or page is open,
  because the agent's models or account changed, is asked for once more. The default effort is marked only while the default
  model is picked. Where the agent has an effort row of its own called
  "Default", which sends no level, that row names the level it gives, **Default ·
  *effort***, and no other row is marked; a list never has two rows called
  Default. What the agent's maker recommends is another fact and is
  called **Recommended**.
  An agent that offers its recommended model as a row of its own beside the
  model that row runs marks it as an alias (`aliasOf` on the choice), and the
  menu lists the pair as one row, chipped **Recommended**, or **Default** when it
  is also what the agent starts with. That row is whichever of the two the
  conversation is on; on neither, it is the alias, so picking it follows the
  recommendation when it changes, not today's model. Rows that only share a name
  are different models and are both listed.
  A model's faster lane — a service tier, a fast mode, a wider window billed
  higher — is chosen in the model menu, below effort, because it belongs to the
  model it speeds up; adapters declare it with the `_speed` category. The model
  control names a lane after the model and effort only while it is in use,
  since that is when it costs more. More keeps what belongs to the
  conversation: profiles, output style, compaction, sub-agent choice and
  experimental switches.
  **Permissions** has one slot for every runtime, filled with its own permission
  levels. Where a level asks about less than its name suggests, the adapter says
  so in a note under the list (`optionNotes`): Claude Code's *Manual* asks before
  edits and commands that change things, and runs read-only commands such as
  `ls` without asking. **Collaboration mode** is separate: plan first or act directly. When
  a runtime mixes planning into its permission list, adapter metadata splits the
  list into those two controls; both still send the runtime's existing option id
  and values. The note stays with Permissions, and each chip's name and hover
  open on its setting (**Permissions: Auto**, **Collaboration mode: Act**). Choosing Act returns to the adapter-declared acting value;
  Permissions displays that acting level while Plan is selected. A
  runtime without collaboration modes has no collaboration control. Draft picks
  retain their selected label while the toolbar has room. Model and effort
  take their natural content width; actual toolbar overflow folds the label.
  At rest the Permissions chip leads its value with the quieter word
  **Permissions** ("Permissions Auto"); in a conversation that word is the
  first thing the row gives back after More's word, before any other chip
  loses its name, and in a new conversation it goes after the mode's word.
  Overflow folds in stages: in a conversation the agent, More and context
  chips each give up their name, then their chevron; then the mode, which
  says how the agent works (a single mode keeps its mark, never nothing),
  before Permissions or the model give up theirs. In a new conversation the
  agent is the choice being made, so More and context go first, then mode,
  then the spare room the model and the agent keep for longer names, then
  the word Permissions, then the permission value and the agent's name, then
  their chevrons, and the model's words go last. The mode gives up its word
  only when that makes room for the word Permissions — an ordinary draft
  names its agent, its model and its permission mode.
  Until a new conversation's agent says which models it offers — one just
  picked may still be starting — the model control names the model it is
  expected to start on (a saved pick, else what the agent last answered for
  this project, else just **Model**) and opens to a line saying what it is
  waiting for, with **Manage models…**; it is refused only when the agent is
  unavailable. A model, effort or other setting picked in a draft shows on
  its control at once, and no answer asked for before the pick takes it away.
  An effort picked right after a model is checked against that model. A pick
  the agent refuses goes back to what was there before it, and one notice says
  which pick and why. A pick never waits for the answer to an older one, and
  one the agent has not answered after a minute is taken back the same way.
  When the model picked does not offer a setting chosen on the last one, such
  as an effort, that setting goes to the model's own value. A notice says so
  and names the model that keeps it; picking that model again brings it back.
- **A first message starts with what stood on the page when Send was pressed**:
  its project, folder or worktree, agent, access, model and settings. Moving to
  another project or draft while it starts changes none of them. **Send** waits
  for picks the agent has not answered yet and starts on what the controls say.
  When any is refused, or the start's folder does not take one, the message is
  not sent, and one notice names each. Until the chat is open its draft takes no
  other pick, and the controls say why on hover. **Stop** or Escape ends the
  start at any wait before the message is handed over: the page is as it was
  when Send was pressed, and the chat, worktree and branch made for it are taken
  away. Anything that is not only that start's stays: a chat that has a message,
  a worktree another chat was started in or that holds work, a worktree that was
  there before. When something stays, or the desk does not answer, one notice
  says so and names where it is. A message that was not sent,
  stopped or refused, is back in the box with its attachments; when newer words
  are there, they stay and the message waits beside them under **Restore**. The
  reason, such as that it may have arrived, stays with the message until it is
  sent or cleared, also after a reload. When the desk cannot save the message
  while its chat starts, a notice says that closing or reloading would lose it.
  On Send the sidebar shows the first words and a working mark. The pane reads
  **Starting the session…** until a step takes a second. A named step stays
  visible for at least half a second while the start continues. A slow worktree
  reads **Writing the worktree’s files…**. A slow folder open reads **Opening
  the project…**. The wait after dispatch starts reads **Sending your message…**.
  Git cut off for taking too long is said as **Could not make the worktree: git
  took too long. Try again when the disk is less busy.** The message and reason
  are restored together.
  The Permissions chip names the choice the person moved off the adapter's
  `recommendedValue` (Codex's approvals rather than its sandbox, once changed),
  else the first permission option.
  A missing-permissions
  placeholder appears only when no permission option is declared.
- In an individual conversation, a request card stands over the goal, the
  waiting messages and the message box. Git and agent requests share the same
  order. When several wait, the front card shows **1 of N**. The transcript,
  queue controls, message box and Stop remain usable while a request waits.
  The transcript gives up room first. The evidence scrolls inside the card, and a soft edge marks
  more below. If the pane cannot show what is asked for with the answers, the
  card is one line with its warning mark that names it (**Run this tool?** and
  the server and tool, a folder and how many more), and **Review**, filled there,
  opens the request in the pane. A screen reader is told of each request once,
  also of one that comes folded, unless the keyboard went to it and read it.
  What an open card must show is, for every kind: the folder and the first two lines of
  a command, the first file with four lines of its change, the first question
  with its choices, a tool's server, name and arguments, an address, every
  folder and host of wider access, an app and how far access goes, and what the
  desk says a yes does. In Review no answer that allows is filled or has a
  number until the end of the request was in view, a long command to its last
  line. **Back** returns to the
  conversation. A card somebody pressed or typed in never folds under their
  hand: when it runs out of room, as when the reason's field opens, it takes the
  pane as Review does, until it is answered, they press **Back** or go to a
  field outside it, such as the message box. It never takes the keyboard by
  opening.
  Words typed while Review stands over the message box are in the box after it,
  a number typed after them goes on with them, until the card is pressed, and
  Backspace takes the last of them back.
  The request is still available when the transcript or message box cannot draw.
  Side by side puts a request in its own tile above the shared message box.
- A step that waits says **Waiting for approval** in the chat, and the request
  card asks. The turn's own line and the strip of running commands say nothing
  of it: the turn reads **Work paused**.
- The answers of a request stand on shared edges. On a wide card one row has
  Decline and the one-time yes at its ends. On a narrow one three answers stay
  in one row, without their numbers; where a lasting yes is offered too, it and
  the reason stand in the row above, and the plain two share the last in halves.
- An approval card is titled for what it asks. A command reads **Run this
  command?**, including an agent's permission request to run a shell line
  (`asks: 'command'`, set by the adapter for an ACP `execute` call that
  carries its command and says nothing of the sandbox, escalation, permissions
  or full access); **Grant additional access?** is kept for a request that
  widens, or might widen, what the agent may do.
- A character nobody sees is written by its number on a request, as a phone's
  card writes it (`‹U+200B›`): in a command, a path, an address, a tool's input,
  the lines of a change, and the request's title and own sentence. Where one of these is read by a program, so is a
  space that is not the keyboard's (`‹U+00A0›`). What runs keeps the character.
- A request that reaches a path outside the conversation's project lists the
  path under **Outside the project**, and one that reaches a network host lists
  the host under **Network**. A command whose own folder is outside reads
  **outside the project, in**. Every path and host is shown, none counted away,
  above the command itself, and so are the extra permissions a command asks for.
  The card in the conversation and in the Team's Chat and the Needs-you row
  mark the same things; the phone does not. **No mark says nothing**: a card
  without these lists may reach any file or host.
  What is read:
  - the files of a file change, the path the agent's own file tool is given,
    the address its own fetch tool is given, and the folder a command runs in;
  - in a command line, only what a known program certainly does with its words:
    the target of `>`, `>>` or `<`; the operands of `cat`, `head`, `tail`,
    `less`, `ls`, `cp`, `mv`, `rm`, `rmdir`, `mkdir`, `touch`, `tee`, `ln`,
    `chmod`, `chown`, `open`, `stat` and `du`; the address `curl` or `wget` is
    given, the one `git` clones, fetches, pulls, pushes or lists, and the host
    of `ssh`, `scp`, `sftp` and `rsync`. An address with a scheme counts when
    that is `http`, `https`, `ftp`, `ftps`, `sftp`, `ssh` or `git`.

  Nothing is read from a tool that comes from a tool server: its command runs
  where the server does, and a link may only be something it was handed. Every
  other program gets no mark whatever its words look like, among them
  `grep`, `sed`, `awk`, `docker`, `gh`, `npm` and `python`. An option the desk
  does not know the shape of leaves that whole command unmarked. In a Windows
  folder a command line is not read at all, so it names no path and no host;
  its own folder, file changes and file tools are still marked. Without a
  scheme, `git` needs `user@` and a host with a dot, and `rsync` and `scp` need
  `user@` or a dot. `sudo`, `env`,
  a `NAME=` prefix and a shell's `-c` script are looked through. A plain
  `cd folder` moves where later relative paths start; after one that cannot be
  read for certain, or one inside `{ … }` or brackets, only absolute paths are
  marked, and a `cd` in a list sent
  to the background with `&` moves nothing after it. A word the shell has still
  to work out (`$HOME/x`) is not read, nor is a line over 16,384 characters.
  This machine (`localhost` and names under it, `127.0.0.0/8`, `::1`, `0.0.0.0`) is not the
  network. A host is shown as the URL parser gives it (`xn--` for other
  alphabets), never with a user or password, and an address with an `@` after
  its host is left unmarked; an entry the agent sent that cannot be read so,
  and may hold a password, or that holds a backslash, shows as **address**. The project is the
  conversation's folder, every checkout of its repository and the folders
  linked into it. Which checkouts those are is asked for each request: path
  marks come with the answer, and there are none if it fails.
- A request comes up by itself, and its answers can move, so **an answer takes no
  press of the pointer until it has stood where it is for 0.6 seconds**, counted
  from when it is on the screen. A press already on its way to what stood there,
  the second half of a double press, or one that began before the answer did
  answers nothing. The time starts over whenever the answers on a card are not
  what they were a moment ago: the next request in the same place (one
  conversation's card says how many wait, **1 of 2**), the reason field opened or
  closed, an answer added, the row wrapped anew, a card above or below leaving or
  coming, a scroll, and a dialog, tab or window over the card and gone again. It
  also starts over when the card's words change under the same request, as when
  **Outside the project** is found a moment after it opened, and a press or a key
  that went down before that answers nothing. An
  answer that is only turned on or off starts its own time over and no other's, so
  a second choice picked quickly is kept though the first turned **Send** on. A
  menu that opens over the pointer (the usage limit's **Other agent…**) holds its
  rows the same way. The second half of a double press that began on something
  else, a menu's row that closed over the card, answers nothing either. An answer
  that keeps moving takes no press until it holds still, so **a thread that is
  being written in stands still while the pointer is on a card in it that waits
  for an answer**, and goes on to its end once the pointer is off the card; a
  finger holds the card it touched until it touches something else. Nothing
  is drawn differently or disabled; a press that is not taken moves no focus and
  does not count as deliberate, so words still being typed answer nothing; the
  next press works. A screen reader's press is taken at once, and so is one on
  what only opens something to read. The same holds for a
  question's choices, Lead's decisions and waiting actions, a Flow step's answers,
  the decision notices above the composer (usage limit, merge back, a removed
  worktree), a comparison's answer, the Overview's answers and the browser
  hand-off bar.
- A number key answers only when the card has stood for a moment with the
  keyboard on it and nobody is writing. The card waits for a pause in the
  sentence before it takes the keyboard, and never takes it from a message that
  is not sent yet, a terminal, a page in the Browser pane, an open dialog, menu
  or picker, or another card; a press or Tab gets there. Anything else typed on the card goes back to the
  box the person was in, first letter included, and once the request is
  answered that box has the keyboard again. Unless the person went to
  the card by a press or Tab, a number waits 400 ms, and a letter that follows
  takes it along to the box. The numbers show only while the card has the keyboard and
  no words stand in the message box. After a click
  on plain text nothing has it, and a number still answers the card over the
  message box in the pane in use, or goes on with a message begun there. **1** is the plain no and **2** is yes, this once, on
  every card that asks for a yes or a no, Lead's too. Nothing else has a number:
  not an answer that lasts (for this turn, this conversation, this session or
  the project, always), which is never the filled one either, not **Cancel turn**, not
  **Open changes** or **Accept and open PR**. Enter and the space bar press the button that has the focus, once the
  card has stood. A key an input method has, such as the Enter that takes a
  candidate, sends no answer and no reason.
- Escape answers no request and never ends the turn, on the card or in the
  message box while a request waits there. **Cancel turn** ends it where the
  agent offers that, and so does **Stop**, which the card can cover.
- A command always offers **Decline** where it offers **Cancel turn**.
- A tool confirmation reads **Run this tool?**, with the server, tool and
  arguments, and offers **Allow once** and **Decline**. A phone or browser
  can allow the call once when it can show the complete request. A tool
  question with fields keeps its question and offers **Send** and either
  **Cancel** or **Decline**.
  Choices are numbered as labels. **Send** becomes available once an answer
  is entered or picked. A card with several questions says beside **Send** how
  many have one (**1 of 3 answered**), can be sent with some left open, and
  brings the next open one into view as one is answered.
- An edit request shows the diff with each file, whole: **Hide whitespace
  changes** is a choice for reading and does not hold here. A change of
  spaces, tabs or line ends draws them (`·`, `→`, `‹CR›`), and one of the last
  line's end says **No newline at end of file** at the side without one. Where nothing of a
  change can be drawn the card says **This change can’t be shown here.** and its
  yes is neither filled nor on a number. The path is relative to the
  conversation folder when inside it, with the whole path on hover. A path
  outside is shown whole. If the agent leaves out part of the request, the
  card says what is missing. Of several files, the one whose change did not
  come is named at the top too, or how many of them. A command longer than a card shows (65,536
  characters) was sent, and the card says **The command is too long to show
  here.** You can still allow it at the desk. Allow has
  no number shortcut or primary emphasis on that card.
- A command, file change or other permission approval that offers a refusal also
  offers **Decline with a reason…** beside Decline (no number key). The field opens
  below the request and above the buttons, and a reason half written is still
  there when the request was off the screen or another one stood first. Enter with words answers with the
  same refusal Decline gives, then adds **I declined
  that: <reason>** in the person's words. An agent that takes a message during a
  turn gets it at once, in the turn that asked; for any other it goes next, on
  the conversation's queue, visible and editable there. Enter on an
  empty field declines without a reason. Escape closes the field and answers
  nothing. Keys typed in the field are text. If the refusal does not go through,
  no message is sent. If the message cannot be queued, it waits to be restored
  from the composer.
  Some agents word the refusal itself that way ("No, and tell me what to do
  differently"). The adapter marks it (`wantsReason`), and the card then opens
  the same field for it and offers no second button.
- The composer floats over the transcript with a gradient scrim; the first and
  last lines stay readable at either end of the scroll.
- **A conversation that cannot be read returns its pane to a fresh draft.**
  The error still says why it could not open; the next message starts a new
  conversation in the draft's chosen folder rather than addressing the one
  that failed. Words and chips entered while it was opening stay available
  through Restore in the fresh composer's notice. While it opens, typing stays
  available and Send waits for the conversation to load. Restore keeps newer
  text and chips available to swap back in the destination composer's list,
  including a fresh draft or another conversation. A transcript already loaded
  stays available when reopening fails.
- **A conversation open in another app** offers *Continue in a copy* on
  the refusal. Its native fork opens with the same history, folder, model
  and permissions. When a reply was refused, the action sends that reply in
  the copy and opens it. The original conversation stays where it was.
- **A conversation whose folder has been deleted has no composer**, because
  there is nowhere for a message to go. In its place the pane states the fact
  in the runtime's own words, naming the folder by its last path segment with
  the full path on hover. The name truncates while the sentence wraps. It offers
  *Open a copy in another folder*, whose hover text explains the summary and
  folder choice, followed by *Archive*. Archive uses the sidebar's action,
  closes the conversation pane and offers Undo without a confirmation. The copy
  carries the conversation across as a hand-off packet and starts the copy in
  the open folder — the one the composer's *Work in* control names, and which
  you can point elsewhere before sending. A conversation that had a worktree
  starts its copy in the project's main folder, and so does one whose open
  folder is another conversation's worktree, unless that main folder is known
  to be gone too. The transcript above it
  is whole and stays readable — the host serves its own copy when the runtime
  cannot — so this is a read-only conversation, not a broken one. The sidebar
  row wears a mark for the same state, on the right rail beside the worktree
  glyph: one deleted worktree usually takes several conversations, and the mark
  is what says so before the click.
  When the deleted folder was the conversation's own worktree and its branch
  is still recorded, the notice is a decision instead: *Recreate worktree*
  first, then *Open a copy in another folder* and *Archive*; with the branch gone
  as well, it says that and offers only the last two. That row stays
  under its project in the sidebar rather than joining the folders-gone line.

**Typing while the runtime works.** Full behaviour, scenario by scenario,
in [message-queue.md](message-queue.md). Enter *queues*: the host holds the
message and sends it when the turn ends, one message per turn, in the order
they were typed. ⌘↵ steers the running turn for runtimes that support mid-turn
steering — the others state that they cannot, so the shortcut is offered by
capability rather than tried and apologised for. Holding ⌘ for a beat over a
message the running turn can take turns the send button into **Add to this
turn**, so the steer is visible before the click; ⌘-clicking it steers. A
pointer needs no chord: while the turn can take what is typed, a quiet **Add
to this turn** button sits inboard of the queue button. Escape
in the composer stops the running turn and keeps the draft — except in an
expanded side-by-side tile, where Escape closes the tile, while the find
bar is open, which Escape closes first, and while a request waits for an answer
in this chat. Escape never ends background work the
agent left running after its turn (a dev server, a watcher): only the Stop
button does. Stop ignores the
second click of a double-click and the tail of the click that sent the
message, and reads **Stopping** — disabled — until the turn has actually
stopped (a runtime's answer to the cancel is not that), while the placeholder
says the next message is sent once the turn has stopped. A refused stop gives
Stop back at once, and a turn that runs on ten seconds after it gives Stop
back for another try.
Stop and the queue button sit
side by side while a turn runs, so the primary position never changes meaning
under a pointer already moving toward it. Stop stays after the turn ends while
sub-agents it started are still working (the host marks the idle status with
`subagentsRunning`): it then stops those sub-agents and starts no turn, and a
message typed meanwhile is sent at once, with Send beside Stop.

If adding a message to the running turn fails — the turn ended, the connection
was lost, or the runtime timed out — its words and chips stay in that
conversation's Restore list. The failure reason stays beside them, including
after reopening the view. Restore brings the message back to the composer and
keeps any newer draft available in the same list.

What stands over the composer is one line each: the goal, what is waiting, what
is running, a server, a note. Several of a kind show as how many there are and
the first of them; press the line to open them under it. A request stands over
all of these, so none of them moves for it. What is waiting opens to
the host's order, with reorder, remove, and edit in place. If an
edit cannot be saved because the original was already sent, the changed words
remain in a Restore list beside that conversation's composer. A turn that ended any way
but cleanly **holds** the queue and its line says why, whole, with *Send now*
for the held message on the line itself and *Discard* once it is open, and the conversation's sidebar row says *Needs you*: firing
the rest of a queue into a rate limit, a crashed runtime, or a turn the user just
stopped would spend money on a guess. The queue lives in the host and appears
in every window. Paused replies you wrote are saved with the conversation and
stay paused after a restart.

While a message is still on its way to the agent and has no turn yet — the
first one of a new or reopened chat, or the next one between two turns — a
waiting row's *Send now* is off, and hovering or focusing it says *A message is
still on its way to the agent.* During a review turn, on an agent that can be
steered, it is off the same way and says that the review takes no message until
it ends. **Add to this turn**, by button or ⌘↵, is offered only while a turn is
running; until then ⌘↵ queues.

**Send later.** Beside Send, in an open conversation with something typed, the
clock button times the message instead of sending it: **In 1 hour** (its clock
time shown beside it), **Tomorrow at 9:00** (local time) or **At a time…**,
which asks for a date and time up to 7 days ahead. The menu says, in one line,
*Sent only while HarnessDesk is running.* A timed message is kept over a quit
and goes at its time when the app is open again by then; when it is not, the
queue is held with *The time to send passed while HarnessDesk was closed.* until
the person sends or removes it. The message joins the strip with its time on the
row (*Sends at 2:00 AM*, *Sends tomorrow, 9:00 AM*,
*Sends Fri, 9:00 AM*, and the date from six
days out: *Sends Dec 22, 9:00 AM*); a strip of only timed
messages reads *N messages scheduled*. It can be edited, removed or sent with
**Send now** like any waiting message; Send now drops its time. At its time it
goes as soon as the conversation can take it: at once when nothing is running,
otherwise when the turn ends. A timed message holds only itself: Enter still
sends at once past one, an untimed message queued behind one goes at the next
turn's end, and a turn that fails holds only what was already due. Closing the
conversation keeps its timed messages, as it keeps any queued message: at their
time the conversation is reopened and they are sent. Deleting it takes them
with it. A computer asleep at the time sends the message within a minute of
waking. What the message carries — context chips, a hand-off, images — is
gathered when it is scheduled, not when it goes. A draft that is a local
command with an argument (`/run ls`) runs at once, so Send later is not offered
for it. A waiting timed message is not work: it keeps no agent running, and a
quit with *Keep agents running* on does not wait for it.

### Prompt links

`harnessdesk://new?repo=<owner/name, host/owner/name or absolute path>&prompt=<text>`,
with optional `pr=<number>` and `flow=<flow id>`, brings HarnessDesk forward
and opens a new chat in that project with the prompt in the composer. It
never sends. The repository must already be a project on the desk, matched
by its `origin` remote or by its folder; otherwise a notice says **Open this
repository first:** and the repository, as text, and nothing opens. A matched
draft shows **From a link — review before sending.** above the composer,
with the pull request and Flow as plain words when the link named them; it
goes at the first edit or on Send. Words already typed in the new-chat
composer move to its Restore list. The browser build does not read prompt
links.

### Cursor model controls

Cursor Agent’s Max mode reflects the flag saved after the turn. **Auto Max**
says Cursor enabled it, without changing your choice for the next turn. A
choice made while the turn runs takes precedence over that turn’s report.
Max mode belongs to Cursor Agent; another agent’s “max” effort is a reasoning
level and does not declare this status.

## Settings

Settings › Computer use is local to this Mac and starts Off. Its main switch
allows agents to see and operate native apps. Accessibility and Screen Recording
show Granted or Not granted, with explicit Request permissions, Open settings,
and Refresh permission status controls; reading status never prompts.

Always allow and Always deny hold exact app bundle ids, added and removed through
the host. The page explains the enforced tiers: browsers are View only,
terminals, code editors and command-running utilities are Click only, and
other apps are Full. Click only permits left clicks and scrolling; menu
references, dragging, other mouse buttons, modifiers, typing and keys are refused.
An app's first use asks through the existing permission approval card, showing App and
Access facts and Allow for this conversation / Deny. Permanent restrictions
cannot be overridden by a saved rule. Both themes have synthetic settings and
approval specimens at `preview.html?computer-use&theme=light` and
`preview.html?computer-use&theme=dark`.

**General › New conversations** sets the default runtime and permission level,
and the model and reasoning effort new conversations start on. Runtime names and choices come from the adapters.
With no saved pick, the composer uses the adapter's workspace-editing access
and recommended model and effort. **Recommended** clears a saved option so it
follows the adapter again. Picks persist per runtime and are shared with the
composer; a conversation already open keeps its own settings. Data location,
backup and diagnostics remain on General. If an adapter refuses its recommendation,
General, the runtime's New sessions section and Permissions › Approvals show
the reason and keep the runtime's choices available for an explicit pick;
a new conversation waits until its start values can be validated.

General's backup includes explicit Lead and Mobile choices, including Off. A
feature not yet chosen stays absent; an uncertain or changing feature snapshot
is left out. Restore validates these choices before writing and applies them
through the same live controls; a failure reports an error rather than a
successful restore. Older backups preserve this desk's feature choices.
An export that had to leave something out begins with "This backup is not
complete." and names each part, the file that could not be read and what to do.
One project's unreadable records are named and leave the others in. The backup
file carries the same list, and restoring it begins with the same words.
After an export the sentence counts each main kind, a zero included, because a
person relies on the file later. After a restore it names only what came back
("Restored 3 preferences."), then what was left alone, refused or could not be
written; when nothing came back it says "Nothing was restored." and why. Restore
checks that the names, seat choices and runtime configurations it adds to can be
read before it changes anything, and keeps the Inbox rows about this desk's own
damaged files.

Both enable controls show Starting or Stopping while a change is pending and
On or Off only after the host acknowledges it. Damaged or interrupted feature
settings show Needs repair and refuse changes. **Repair feature settings** asks
first: it stops both features, keeps history and phone pairings, preserves the
damaged files and acknowledges both as Off only after cleanup succeeds.

On macOS, **General › Keep agents running after HarnessDesk quits** is off
until the person turns it on. With it on, Quit while a send, a turn, a sub-agent
that outlasted its turn, a queued message, a background task, a Flow run or a Lead
run is under way closes the app's windows, hides the Dock
icon and shows the status item even if it was hidden. An agent's "is using
your computer" indicator stays up until that control ends, because closing it
would stop the agent. The item reads
**Finishing N agents…** with **Open HarnessDesk** and **Quit Now (stops the
agents)**, and one notification says the same. The app quits by itself once
nothing is under way; opening it before then brings the window back with the
work still running. While the app saves before closing, the menu shows
**Saving…** and **Quit**. A turn waiting on an approval counts as under way, so it
keeps the app in the menu bar until someone answers or chooses Quit Now.
A paused reply stays with its conversation and, on its own, lets the app quit.
Installing an update, a shutdown or logout, and SIGTERM or SIGINT stop the
agents as Quit always did; **Restart to Update** asks first when work is going
on. With it on, a quit that will finish in the menu bar
does not ask the Quit / Cancel question, because it stops nothing; Quit Now can
start shutdown without asking. The one thing it would stop is a new chat that a
window is still starting, since the window closes: then it asks about those
chats alone. A new chat started from a phone or a paired browser needs no
window, so it is finished like any other work. With the switch off, Quit asks
first if a message is being sent, a new chat's first one included, a turn is
running, or a background task or a sub-agent goes on after its turn. It names
that work and says that it stops, since only a turn can be continued later. For
a new chat it says that the message will be in the Inbox, unless
the desk could not save it. If a single shutdown step runs for more than 30
seconds, Quit from the app menu, its keyboard shortcut or the menu bar asks
whether to keep waiting or quit and lose unsaved work. The app menu's Quit is ⌘Q
on macOS and Ctrl+Q on Linux; on Windows it has no key. **Keep Waiting** is the
default.
The question closes on its own when shutdown finishes. System shutdown, logout,
updates and termination signals wait for cleanup.

Settings › General shows **Chats folder** with the host's current path, shortened
in the middle when needed. **Change…** uses the existing folder picker and
**Reset** restores `chats/` inside the host's data directory. The setting persists
on the host and affects only new conversations; existing folders are not moved.
Picking an opened project or a folder containing one is refused with a short
reason in Settings and its folder picker. Other folders beneath a chats location
remain projects. Managed chats are omitted from Settings' folder list, History's
project filter and the Flows catalogue; only the latest occupies a recent-folder
entry, separate from the fifty remembered projects.
Each conversation gets a unique dated subfolder, including a new draft,
hand-off or suggested task from an existing chat. A hand-off retains its source
folder as provenance without reusing it. A chat's conversation and panels are
saved under its host-created folder and restored on the next launch, just as
for a project. A delayed chat-folder open preserves a newer project selection
and its draft. A recent chat without a saved workbench leaves the composer at
No folder, whichever startup read finishes first. Suggested tasks whose source
folder is unknown use the open project. An explicit No folder start uses folderless runtime recommendations,
even while another project is open. Non-repository conversations
use the existing repository-state checks to omit Git and worktree controls.

In a conversation with turns, the composer’s agent menu names the agent first
(**This chat:** and its name), then, under the group title **Switch agent**,
offers **Start fresh with**: an empty conversation with another agent in the
same project, which carries nothing from this one. **Switch this chat to** and
**Bring this chat’s work to** follow it. Each label says in plain words what
happens to this chat's history — none of it goes (fresh), this chat goes on
(switch), or it comes along into a new chat (bring) — and its hover gives the
full sentence. The chip itself names the agent as well as its mark: in a
running conversation the name outlasts the mode's word as the composer
narrows.
Agents installed on this Mac but not added yet are listed under **Installed on
this Mac, not added yet**, with one note over them saying what **Add** does: it
lets HarnessDesk start chats with the agent, installs and changes nothing on the
Mac, and leaves this chat with its agent. After Add, the row becomes **Start an
empty chat with** that agent.

In an idle ordinary chat, the composer’s agent menu offers **Switch this chat to**.
Choose an available agent to continue in the same folder and sidebar entry.
A chat switches from the permission setting it would ordinarily start on; on
any other, the refusal names the control, what it is set to and what to set it
to, and goes once a switch has worked.
The new agent receives a summary with your next message. Each switch marker shows the number of recent turns and characters in the handoff.
**View context** opens the actual text prepared for that agent. The marker records when
the agent accepts the message, when delivery is unconfirmed, or when another switch
skipped delivery. If a receipt is missing, inspect the context and choose **Continue
without resending** to write a fresh message. If the target chat could not be
confirmed, check its history and choose **Clear attempt** before trying again.
Opening a transcript search result reveals the matching segment. Older switches
show only the details the host still has. Earlier messages remain readable when you
reopen the chat, and rewind operates within the current agent’s segment. Rewinding
its first message also removes the handoff from the agent’s context. The switch
marker keeps the original delivery receipt and preview.
The title and pin belong to the original sidebar entry. Archive, Remove and
Delete are unavailable for linked chats. **Hand off to** creates a separate
draft with its own lifecycle.

**The archive keeps its place.** Its rows stay while it is read again, which
happens on every change of the index: the page does not jump and an open menu
stays open. "Reading the archive…" is only for the first time. History and the
Git page do the same, and the Git page keeps the commits already scrolled to.

**Conversations › Storage** shows the database, cached previews and managed
worktrees as single-line rows with counts and sizes, and lists the daily database
copies by name with their size. Counts and the sizes known from before are there
at once. The others are measured one after the other, and the row says "at least"
until all are known; **Measuring…** is only for when no size is known. **Show in Archive**
beside the number of kept worktrees opens Settings › Archive at **Kept
worktrees**, the one place that lists every one that is counted, also of a removed or
deleted conversation and of an agent that is not on the desk now.

**Clean up inactive conversations** offers 30, 60 or 90 days and **Review…**.
The review lists clean checkouts and their space, and lists unsaved or ignored
checkouts separately, each in path order. They are included only after a separate
discard choice reveals their inventory. The confirm names how many worktrees go.
Conversations and branches stay; reopening recreates the checkout. Open, pinned and running
conversations and their shared worktrees stay. A worktree that could not be checked is not
offered and holds up no other: it is listed last, with the reason. A toast counts removals and space
freed; refused checkouts and their reasons remain in path order in the review dialog.
What goes is what was shown: a file edited, staged or added since the review keeps
its checkout, which can be reviewed again.
**Clear cached previews** asks first and explains that previews are read again
from the runtime next time. Live and full conversation bodies remain.


Grouped navigation, one short page each: a rail of pages, a 20px title with a
one-line blurb, small grey section labels over cards of rows, one control at
the right of each row. The rail starts with **Back** and a **Search settings**
box above every group. **Account** in Preferences opens the account and local
identity page; the seat at the foot of the rail keeps your current identity.

Every page has one head, the window's bar: the page's name over its first words, its views, then search, its choices and its act, and the window's tools over the right column. It stays while the page scrolls. The page starts 16px under it and draws no title of its own; what the page is for is on the name's hover. Sessions, Teams and edited Flows have their name there with its menu. In a narrow window search and the choices are the page's first row and the tools are in More; where the views do not fit either, the one that is on opens the others. A page drilled into starts with its way back.

The page's name is the h1 in the bar, over the form's edge. The page starts with
its first group.
Permissions shows ceiling rows for runtimes signed in or used in known
conversations first. Other runtimes sit behind one **Other runtimes · N**
disclosure, which expands their rows in place and reports its expanded state.
Account slots stay with their runtime; the count is runtimes, not accounts.

| Group | Pages |
| --- | --- |
| **Preferences** | Account · General · Appearance · Notifications · Mobile · Keyboard shortcuts |
| **Agents** | Runtimes · Models · Lead · Hooks · Extensions |
| **Conversations** | Workspaces · History · Archive · Storage |
| **Access** | Permissions · Browser |

The order is the order a new window is read in: this app, how it looks, what
it says, the phone it is set up with once; the agents and what each one brings; the work you have opened and put
away; how agents reach it and what they may do. What is shared
across them — skills, MCP
servers and plugins — is not a Settings page but the sidebar's **Customize**. Hooks and
Extensions are the active runtime's own; their hover text names that runtime.
The nav always offers Hooks and Extensions with the same labels and order,
including before the runtime catalogue arrives. Capabilities govern the page's
contents, never the presence or name of its navigation row.
Lead and Mobile stay in the rail while off and open their own enable control;
existing Lead and Phone links reach those pages too. Navigation glyphs use the
shared hover motion and remain still when reduced motion is requested.
The Account page retains the older internal `profile` route. Nickname, display-name and account-name links resolve to Account; desk-name resolves to General, and app-icon/dock-icon resolve to Appearance. Presets are edited
where they are created rather than on a page of their own; and workspaces,
backup and support sit under General and Workspaces, because none of them is a
behaviour. Older route names still land on the right page.

Customize's Skills tab offers **Add skill**: **Write a skill**, **From GitHub…**,
and **Copy from another runtime…**. Its More menu keeps **Check for updates**,
**Rescan**, and **Changes made here…**; MCP servers retain their existing menus.
Add skill and Check for updates wait until the skills have been read.
Copying needs two runtimes: with one added, the dialog says so and offers
**Add a runtime…**. The sidebar's **Skills and servers to share** card waits
until one added runtime has something another could be given; what is found for
a runtime that is not added does not count. Two accounts of one runtime count
as one.
A check stays disabled while it runs. Add from GitHub accepts a
public repository or folder URL and an optional branch, tag or commit. Found
skills show their folder, file count and counts of files that can run or are
binary; only skills with neither kind start checked. Refused folders keep the
host's reason. Choose at least one skill and one agent with a skills location
to review the install.

The install plan lists every file, including local installs, with its size and
any Can run or Binary mark. A runnable file keeps its reason under its path.
Fetched files with either mark can be read as plain text; binary content is
not displayed and a capped read says it shows the first 256 KB. A fetched plan
with incoming runnable or binary files requires one acknowledgement before
Apply. It acknowledges only the operations that need it; local installs ask
for none. Each operation keeps its own result or refusal after Apply.

Customize omits reserved skill folders beginning with `_` and skills whose only
on-disk definitions are empty. A usable copy elsewhere keeps the skill listed;
empty copies remain available to the cleanup action. Descriptions render inline
markdown through the sanitized reading path.

Check for updates asks once about skills installed from a repository, then reads
the skills again. A toast reports available updates, an up-to-date result, no
recorded sources, or sources that could not be checked. Nothing checks on open,
on focus or on a timer. An update is a quiet row finding, after existing warnings;
it does not change problem counts. A missing source branch is a warning and an
unreachable source keeps its reason on hover.

The skill page’s Source card always shows each distinct recorded origin — repository, path,
ref and pinned commit — even before a check. A newer commit adds an Update
card with shortened revisions and Review update, and an Update available chip. A missing branch
has no review action; an unreachable source is quiet text. Review fetches each
behind source once and plans its runtime copies at the freshly fetched commit.
A refused or missing folder keeps its reason in the card and opens no plan.

A skill opens as a wide page with Back to Customize and Use in composer. Its
sanitized description sits above a definition card with Rendered and Source
views and Copy of the exact file. Each distinct Why reason has one warning
banner titled with the affected runtimes, spanning both columns. The right column holds Update (only after a check),
Loaded by, Source, Files and Cost. Loaded by retains runtime switches,
Install and Have it look again. Source keeps every copy’s path, readers,
empty-directory and shipped status; a copy without recorded provenance says
This Mac. Files lists sizes and folds long bundles. Cost shows the catalogue
estimate, measured activations, Last used, coverage and the copy count. More
holds per-copy Remove, Resolve copies, empty-copy cleanup and Install to.
Remove shortens home paths in its label and keeps the full path on hover.
Install availability and refusal cautions stay beside the install actions in More.
Every write still opens the existing reviewed plan. MCP details keep their
dialog. Definition reads carry per-file runnable and binary flags for the Files
card’s Can run and Binary chips. Source shows the recorded install or update
date when available; older copies may have no recorded date.
Symlinked files and folders inside a bundle are not listed in Files, matching the install copy.

Update plans label each file Added, Changed or Removed. Read opens the new
runnable or binary file; removed files have no Read action. The definition diff
starts open. An edited-copy reason appears verbatim above the files, and only
an operation that plans a backup says it will make one. Added or changed runnable
or binary files use the existing acknowledgement; removed files need none.
After Apply the ordinary skills read supplies the new state.

**Changes made here** reads the last 90 days of Customize writes on its own page,
reached from More or the **View changes** action on each write's toast. All,
Can restore and Failed chips show counts; search matches names and paths.
Today, Yesterday and Earlier group the entries, with time, runtime and path.
Only a completed change with a backup offers **Restore…**, which previews what
it puts back and replaces. Applying a restore refreshes the page. **Back to
Customize** returns to the page it was opened from — a skill's own page, or the
Skills or MCP list — and otherwise opens the section last used; each section
keeps its filter, search, chip and list-or-matrix choice while the window is
open. Customize has no history list at its foot. Successful writes share one
success toast; failures share a persistent failure toast with the first
reason. Skipped operations raise nothing, and the write toasts offer no Undo.

Customize is the single sidebar entrance for Skills, MCP and Plugins. Existing Library and Plugins routes remain valid. Its common section tabs follow the shared page heading. Settings requests for skill management open Customize with the active runtime selected; Hooks has its own Settings page rather than sharing a second skill list. Commands reported by the active runtime that the scanned inventory does not cover appear in a named Runtime commands section, retaining their switches, detail pages and Use in composer action. Other runtime scopes do not borrow this catalogue. Legacy runtime command detail routes remain readable; an obsolete Skills list history entry is replaced with Customize.

The skills page opens as two-column catalogue cards sorted by name, collapsing to one column when the pane narrows. Each card opens the skill’s existing page, leads with its title and a two-line description, and shows its scope and a named runtime count with readers on hover. A card carries at most one finding. No unbounded runtime mark strip competes with the name.

Search is in the bar beside Add skill. Runtime, Filter and View stand at the end of the row over the cards. All and nonempty or selected Needs attention are the only visible attention choices; uncommon reach and Declared by filters live under Filter. View offers Cards, List and Runtime comparison. Runtime scope narrows the skill rows and their attention counts; the choices stay in local view memory when navigating to details or Changes made here. Clear the filters clears runtime scope too. Existing reviewed install, update, remove and restore plans remain unchanged.

Empty-directory cleanup and runtime catalogue banners appear only under Needs attention. Its count includes each affected skill once, including wholly empty directories omitted from the cards, plus each runtime catalogue warning. These catalogue-wide diagnostics remain reachable alongside the scoped skill findings. Empty regions retain their existing useful actions and failure reasons; an unknown or unread runtime is not made into a new warning merely to fill a card.

MCP servers retain List and Matrix, their PageOptions and their existing
filters. An empty MCP region says No MCP servers yet with no description.
Each usable copy of a server on disk has Test connection. The List also offers
Test for the first nonempty copy (its path is on hover), with the result as a
chip on the same line. A failure chip opens a dialog with the full reason and
server output, available by touch and keyboard. Missing variables say Variable
not set. Empty copies have no test action. Detail and reading sheets keep the full reason, folded server output,
and Needs sign-in action through an agent that reads the copy; without that
agent's sign-in support they explain that its agent signs in to it.
On Windows, when a failed test's server has already ended by itself, the reason
adds that programs it started may still be running.
A copy the project's own file declares asks before running. The host expands references in
the fields the inventory carries: command, args, env, URL and headers. JSON
braced references and defaults use the desk's environment; the Cursor format
uses its env:NAME syntax and home/project/path placeholders, and Gemini also
supports bare variable names (and percent syntax on Windows). Codex strings
stay literal; env_vars forwards only set names. Nested defaults remain literal,
and no replacement is recursively expanded. A missing JSON reference without a
default refuses the test by variable name, even where an agent would keep the
placeholder. Claude's empty-but-set variables suppress defaults.
Before running a project's server, Reads from this desk lists every environment
name inspected, including names inside headers and unset names with defaults.
Values stay private. A process-keyed confirmation digest binds both the resolved
declaration and those names; changed values or names ask again. Nothing tests on
open; each copy permits one test at a time, with at most four across the desk.
The List compares Server, State and Loaded by in three labelled columns.
Skills omit repeated generic marks. Built-in plugins keep their own glyphs;
the generic plugin glyph is omitted only when the list has no mapped glyphs.
Plugin tools use their short titles in Capabilities, on their own page and in
the transcript. Capabilities keeps the owning plugin below each title and the
full description on hover; the plugin page keeps the full description visible.
Tools that reach the active runtime through the session request say so once above
the group. Tools available only through the runtime's own configuration keep
that exception beside their title.
The Plugins list ends with a **Developer** section holding one switch, **Allow
proposed APIs**. A released build offers it off, with the sentence that such
APIs can change or be removed in any update; a plugin that names one is listed
as failed until it is on. A build run from source shows it on and disabled,
saying so. The section is hidden while the list is filtered.
When the open project has a `.harnessdesk/plugins.json`, the list starts with
a **This project** section: one row per plugin the file names, with a chip for
how it stands on this desk (none when it is ready, which shows the installed
version; **Built in**, **Not installed**, **Other version**, **Other build** or
**Refused**) and the reason as the row's second line when the chip cannot say
it. A row the project says where to get carries **Install**, which opens the
usual install dialog titled **Install for this project**; a package outside
the project's range or pinned build is refused there, with the reason and
**Try again** in place of Install. An install or an update chosen on this page
shows no address form: while its package is read the dialog says so, and one that
cannot be read gives the reason with **Try again**, and so does one refused at
the yes because something it showed had changed. While no plugin index is set,
its section offers one button, **Use HarnessDesk’s index**. A file that does not read is one row that says what is
wrong with it. An installed plugin's More menu offers **Pin to this project**.

Model efforts are words beside the description, and endpoint, key and preset
removals live in their row’s actions menu. Keyboard shortcuts show one keycap
per key, with the four focus-tile shortcuts grouped as 1 – 4 and the nine
conversation jumps as 1 – 9.

Every form — a custom endpoint, a permission rule, a custom runtime, a gateway
account, a preset — is a dialog with labelled fields, never a stack of
placeholder-only inputs inline in the page; and every removal confirms in a
dialog whose red button is the step that cannot be taken back. Appearance
leads with three theme cards and a live code sample, so the rows under it need
no sentence explaining what they would do. Faces, the one row that keeps a sentence, sets the
shape of every agent's and person's face, square or round. The sentence is
there because the label cannot say that an account's ring and a thing's tile
keep their own shape.

**Agents** is a top-level page, opened from the sidebar or ⌘K: the
open project's own Agents, yours, and the ones that ship. Its cards separate
each role's name and purpose from the runtime and seating facts; full source
paths and shadowed copies live in **Sources and precedence**. A card opens the
Agent's page, and **On this Mac** on that page is where this machine's seats
for it are chosen. **Choose runtime…** changes its primary preference;
**Add a seat…** opens the runtime/model form whose action is **Add seat**.
These preferences do not add that Agent to a Team. A legacy or missing ceiling flag leads to
that page's **Ceiling → Update…** action. Its dialog offers only compatible
choices, previews the exact one-line file diff, and requires an author-controlled
write; a changed file is refused. Built-ins must be customized first. See
[agents.md](agents.md).

An Agent's page also shows its Skills and Servers as an editable allowlist —
an empty one reads "Runtime defaults", never "None" — with **Edit…**
previewing the exact `skills:`/`mcp:` diff before it writes, and **Review &
Approve…** showing the exact bytes a runtime would load before a person
approves them once for that repository, Agent, runtime build and ceiling. The
review wraps long commands and preserves their line breaks. Large reviews
scroll inside the dialog body, with the question and Approve/Keep buttons
remaining on screen so the whole command can be read before consent. The Agent's
Notes section reads and clears `NOTES.md` beside its file: private
working context, never system instructions. A Seat's own name card and the
Customize's Agent filter both read back what a Seat's runtime build actually
loaded, by that Seat's own immutable id — "declared, not loaded" and "not
recorded" are shown as different facts, never folded into one another.

**Settings › Permissions › Ceilings** shows the same four ceiling levels and
whether each is enforced for every installed runtime, using controls the
runtime declares and reads back rather
than a runtime-name table. It also chooses whether a watched conversation may
open an unheld seat and say so, or pass it over, and a second, independent
choice for a Goal a trigger opened — refuse by default, or seat it and say so
as an explicit decision. The same section is focused when a seating refusal's
fix opens Settings; Approvals and Rules remain beside it and do not
auto-answer held peer actions.

**Allow this assistant?** An assistant on this computer reaches the desk through
`harnessdesk mcp`. The first time one calls, whatever page is open, one dialog
asks (`AssistantAsk`, mounted beside the phone's), and the window comes forward
once for it. It gives the name the program calls itself, in code type, and says
that HarnessDesk can't check it. **Where** says it is only on this computer, with
no account. It is text, not a choice: the way the assistant came decides it (one
that came through the account is below). **What it may do** has three ticks: Read, on and not to be taken off here; Start work and Change
settings, off, with **Asked for** beside what the call needs. Read says what it
covers, that the person's own chats are not in it, and that what is read goes to
the assistant's provider; Start work says it is held to the projects open here
and shows **Up to 20 a day** in a chip. A line says what no tick gives. The words
are one table (`ASSISTANT_PLACES`), so the page, Settings and a host's
terminal cannot differ. Escape is Don't allow, a click outside does nothing, and
no control is focused. One question shows at a time, after a phone's.

- **Already allowed:** no page.
- **Not allowed:** no page again. The assistant is told where you can change it.
- **Allowed, and a later call needs more:** the page once more, titled **Allow
  this assistant to do more?**, with what it has ticked and fixed. Allow stays
  disabled until something more is ticked.
- **HarnessDesk was closed:** the assistant's `connect` opens it, and the page is
  there when the window is.
- **Not answered:** the assistant is told within two seconds that the page waits,
  where it shows progress. The call waits five minutes where the assistant lets a
  call run that long, as Claude Code does, and 40 seconds elsewhere, then says
  so. An answer in that time is enough: the call goes on by itself, and Don't
  allow ends it at once. The page stays for ten minutes, and the next call finds
  the answer.
- **An agent this desk runs:** no page. It is told to use the desk's own tools.
- **A host with no window:** the call doesn't wait. It is told that the person
  answers on that computer, in a terminal, with `harnessdesk-host assistants`,
  which asks the same three questions and also lists and removes. A browser
  connected to that host shows the page as well.
- **Connected through the account:** the same page, with its own words. It says
  to allow it only if you are connecting it now. **Where** says from anywhere,
  through your account; **Who can read it** says that this is not end-to-end
  encrypted and names what passes; and there are two ticks, Read and Start work.
  Settings › Mobile asks nothing about it.

**Settings › Permissions › Assistants** lists everyone who has asked: the name,
a chip with what it may do or **Not allowed**, an **Account** chip on one that
came through the account, and when it was last used.
**Change** opens the ticks it was asked with, where Read can be taken away too, and that
takes the rest with it. **Remove** disconnects it now; one on this computer asks
again next time, one from the account needs a new pairing code, and work it
started goes on.

**Connect an assistant** is for one used on the web or in an app of its own. The
row is there only while this computer is signed in to an account service that
says it makes such codes; otherwise nothing on the page names that way in, greyed
or not, unless one that came through the account is already listed: the section's
first line then still says so. **Connect** makes a one-time code, which the
dialog shows on one line with **Copy code**, how long it is good for, and what to
do with it. The dialog gives way to the page above when the code is used, and
offers **New code** when it expires or is replaced; a code that could not be made
says why in the row, or in the dialog when **New code** was asked for there. While
Mobile or Reachable from your phone is off, the row names what is off, its button
opens Settings › Mobile, and a dialog that was open is gone for good, as its code is.
When the account offers no connection, the row says so, and how to ask again, in
the same words as Settings › Mobile.

Under them, **Starts a day** (1, 3, 5, 10, 20 or 50;
20 unless changed) is one number for all assistants together, counted from local
midnight, and its row says how many are used; a start that fails is not counted.
All of it is host state (`assistants/*`, `app/mcpStarts/*`), checked on every
call, so a change applies to an assistant already connected. There is no other
switch that allows one. `HARNESSDESK_ASSISTANTS=1` allows every assistant on a
scripted desk, and the section says so; a host with no window ignores it. A run started this way carries an **MCP**
chip before its title in a Team's Runs, whose hover title names the client.

With **Change settings**, an assistant's change to an agent shows at once where
the person would make it: the composer of a new session and Settings › Runtimes
read the same saved values (`runtime/defaultsChanged`). When an assistant asks
for an agent's sign-in, the app comes forward with **Sign in** open on that
agent, once (`useAssistantPage`); if no window was open, it opens there within
ten minutes. A task it starts is an ordinary conversation in the sidebar.
**Add this folder as a project?** opens the same way when an assistant asks for a
folder outside the open projects (`AssistantProject`). It shows the folder's full
path and what adding it allows. **Add project** is the only way in: an assistant
works in the projects open here and adds none by itself. The question stays until
the person answers it, and it is for the folder that was there when it was
asked: another one put in its place since is not added.
An assistant that opens HarnessDesk can name the folder it works in (`connect`
with `folder`), and Read is enough for that. A project that is open comes up in
the window, after the window's own last project when it has only just started
(`showProject`); a window already in that project, or in one of its worktrees,
stays as it is, and so does one whose person goes somewhere else meanwhile. What
comes up is the project's work, not a page left open over it. Any other folder is the same question, and here **Add project**
also goes to it, where a folder an assistant asks for in passing is added without
moving the page. A folder the person has answered about is not asked about again
this way until HarnessDesk is next opened. Removing the assistant that asked, or
taking Read from it, takes its question down.
Asked to install a plugin, the app opens **Install a plugin** the same way, with
the source filled in and a line saying an assistant asked. Nothing is read until
Continue, and the person installs it or not. A plugin an assistant turns on or
off changes in Settings › Plugins at once.

**A task an assistant handed out asks you something.** Nothing new is drawn:
the request is the usual card in that task's conversation. The assistant's wait
is told only what the desk can vouch for, so it can tell you, and only you can
answer, in HarnessDesk, where the details are:

- a single command: the program's name, never an argument, and nothing that is
  being typed into a running command. A line that may run more than one
  command, or starts with a word such as `sudo` that only starts another, is
  not named;
- a change to files: their paths, and how many are not shown;
- a tool approval, or a message from a tool server: the name of the server or
  the tool, never its words;
- a question the agent asks itself: the question and its choices, left out when
  they look like they hold a password, a key or a token;
- anything else, a saved sign-in among it: the kind of request alone.

It waits on and is not told the same request twice, so it is still there when
the work ends.

**Settings › Permissions › Local clients** has one switch, **Let command-line
clients answer for me**, off by default. Its hover title includes other local
clients. The per-desk preference `clientsMayAnswer` grants the `answer` tier
only when it is the boolean `true`; the host reads it for every call, so
turning it off revokes answering for clients already connected.
For a scripted desk, `HARNESSDESK_CLIENTS_MAY_ANSWER=1` also grants that tier,
regardless of the stored switch. The switch shows and changes the stored
preference; disabling it does not remove that environment override.

**Runtimes** lists every registered runtime with its accounts beneath it.
Its Process cost section lists runtimes holding processes, with process count and
resident memory, including descendants, refreshed every five seconds while the
page is open. A failed or unsupported measurement says so. Shared pages may
count more than once. **Recycle** stops only an unused running
runtime; open conversations, work and in-flight reads prevent it. The same
section appears on a runtime's detail page, where an idle runtime says **Not running**;
reading process cost never starts one. Opening the detail page begins a costly
or unmeasured start in the background; the page can show the last learned models,
options and account while it waits. Shared recycling refusals are stated once below the table.
An ordinary extra Codex account whose process is not running shows its account as
not yet verified, rather than treating its last observation as a current sign-in.
Removing one warns that agent or system credentials may remain when its identity
cannot be established; its conversations stay with the runtime. A retained
account with no known sign-in methods offers **Check account**, which starts
that agent on request and reads its account without changing the default.

An agent with several accounts lists them under its row in the order they are
used, each with its plan, **Default** on the one new sessions run as, and what
is left or **Limit reached**. On the agent's page each account's menu offers
**Move up** and **Move down**, and **When an account runs out** chooses
**Follow the desk setting** (the default), **Ask me**, **Continue with another
agent**, **Wait until it resets** or **Stop** for that agent alone — shown on every
agent's page, with one account too, since a rule set earlier still applies.
No rule moves work to another account of the same agent, and an account that
runs out leaves the account new sessions use where the person put it.

A running conversation that reaches its usage limit carries on by that rule, or
by **Settings › Permissions › When a usage limit is reached** where the agent
sets none: **Ask me** (the default), **Continue with another agent**, **Wait until
it resets** or **Stop**, with **Use other agents too** (on by default) saying
whether another agent may be offered at all; turning it off turns that rule back
to Ask me. Ask me puts a card over the conversation's composer: the
account that ran out, when it resets, and **Continue in …** naming the other
agent with the most room, **Wait until reset** (only when that time is known) and
**Stop**, with a link that
lists the rest by what they are — **Other account…**, **Other agent…**, or
**Choose another…** with the two under their own headings, agents first —
offering only the ones that can take the work now (an account nearly spent or on
an API key wears a chip; one signed out or with no room is left out), and
**Always do this** to keep the answer as the rule, for the desk or for that agent
as the card says. Without the box the next limit asks again. An unanswered card
spends nothing new, and with no reset known the conversation stays stopped.

Another account of the same agent is always the person's own pick, from that
list, for that one time. It is never the answer offered first, and while
**Always do this** is ticked its row is held and says **You pick an account each
time**. An agent stands for one account there, the first in the person's order that
is signed in: when that one is out the agent is not offered, and one that already ran
out on this conversation is not offered again. Their other accounts are in the list.
A desk that had such a rule from before asks instead, and one line in the bell says so.

Pressing **Continue in …** also goes to the conversation that goes on, once it
is there. A person who has gone to another conversation or page by then stays where
they are, and the old conversation links to the new one. A move that a rule made
takes nobody anywhere.

**Continue with another agent** moves the work by itself to the other agent with
the most room, up to three times for one conversation, not counting the person's own
picks, while the person is there
or to an agent that has **Work when I'm away** on. Otherwise the card asks. With
no agent to take it, it waits for a known reset. A Seat whose replacement would
not start asks again and says why.

When the reset comes, the conversation goes on by itself, once and on the same
account, in three cases: the person chose **Wait until reset** on that card, which
is their yes for that one reset; they are there, because a window was used or a
message sent from a paired phone in the last ten minutes; or the agent has **Work
when I'm away** on. With another account signed in than the one that ran out, or one
the desk can't tell, it asks in these cases too. **Continue** is for the account signed
in when it is pressed: if that changes before the message leaves, or can't be checked,
nothing is sent, and the card asks again and says so. Otherwise nothing is sent, whatever the rule says, and the card
asks: "Codex · work's usage limit has reset.", with **Continue**, **Stop** and the
other places behind the same link, and no box, since going on now is for this once.
The bell keeps a line of its own for it, and a Seat's card says the same on Work.
**Continue** appears only once the desk has decided not to go on by itself, so it never
comes up for a conversation that then goes on.
The switch is on the agent's page in Settings › Runtimes, under **When an account
runs out**, and on Settings › Lead; it is one switch, and it works with the Lead
off. An agent that may not be left alone shows **Only while you're here** instead.
A short pause after "too many requests" is part of the turn it follows, and is
retried whoever is there. It is not a usage limit: the turn says "… is getting too
many requests. Try again in a moment." with **Try again**, and no card offers another
agent unless the retries are refused too. That holds in the first turn after going on,
too: the marker over it is about the turn before. A window the agent or its provider
says is spent is a usage limit, whatever number it was refused with, and so is a refusal
that names a reset more than ten minutes off: the card comes at once. While a card asks
about a turn, over the composer or on a Team's Work, the turn says the same limit.

The card, the turn and the marks name what ran out when the refusal says it: "Claude
reached its session limit", "… its weekly limit for Opus", "… used up the budget its
group shares", and both when both are out: "… its weekly limit and used up its extra
credits". They add who can raise it, "It can be raised in the account's settings" or "An
admin can allow more". When only one model is out they add "Another model may still have
room", and once the card is gone the turn offers **Choose another model**. An agent's reason that
the desk has no words for is shown as the agent wrote it.

The reset is the meter's, or, when the meter knows
none, the one the refusal's own words state ("resets in 1h 54m", a clock time,
a provider's retry time), read for that time and never shown raw. One that comes
while the desk is still reading the meter has come: the desk goes on, or the card
offers **Continue**, as at any reset. The failed
turn itself says the limit in the desk's words ("… reached its usage limit. It
resets at 4:19 PM."), not in the agent's refusal text, on the failed mark in the sidebar as
well, and that text is not shown as a reply either. An agent that reports no
usage of its own reads **Limit reached** in Settings › Runtimes, the account
menu, Sign in and Setup from such a stated time until that time passes, then
clears; a refusal that states no time changes no reading. A Seat's card that
waits for its answer makes its Team read **Needs you**, and the Seat's row
too, like any card that needs the person.
A refusal over the
account's billing or balance is not a limit that resets: the card says the agent
was refused for its account's billing, says to add credit or carry on with
another account or agent, and offers no wait; its mark says billing too. A
same-agent switch keeps the thread where the accounts share their
history; otherwise the work continues in a new conversation that takes the
place of the old one in the list. Every switch, wait and stop is marked in the
conversation, naming the model as its agent does and never a bare "default". Of a
handoff the old conversation shows one line, that it continued with the other agent,
with **Open**; the refusal is not repeated and why it stopped is on hover. The new one
links back and says why, and under the folded summary it shows the person's last
message as theirs, sent again because nothing had answered it, with its files, its notes and,
for an agent that takes them, its pictures. What can't go along, such as a skill of the
first agent or a file that is gone, is named in the mark: "Not passed on: …". A kept copy goes to the inbox (*Usage limits in a conversation*, which can be
muted; the card and the mark cannot). A Team seat's limit is its Team's notice,
and a Lead chat's the Lead's, never this card. **Order** chooses
**My order** or **Prefer the account that resets soonest**: with the second, the
accounts with room are used in the order their windows refill, the one that
refills first leading, and the Move up and Move down menus are not offered
because the usage readings set the order (your own order is kept for when it is
turned off). An account with more than half of a window unused and that window
about to refill, close meaning inside a quarter of the window's length, carries
a **Use it first** chip whose hover gives the figure and the reset.

An agent that reports tool-specific approval reviewers lists them beside
**Reviewed by**, in Settings and the conversation's Permissions menu. These
are read-only facts from the agent's configuration; changing the session
reviewer leaves them in place, and managed policy still applies.

It has a page per runtime (health, update, the runtime's own options) or per account;
an agent's page leads with who it signs in as — its accounts, then the defaults
for new sessions, then its options, update and processes;
*Add a runtime* lists the runtimes this machine can register. **Browse more…**
reveals ACP registry entries with one group note: “Third-party entries from the
ACP registry. HarnessDesk has not reviewed them.” Adding or downloading an entry
works as before; a custom command remains under **Something else**.
Adding a runtime changes its row's control to **Added** and nothing else: the
sentence under the name, with the copy it found, stays as it was, so the rows
below do not move.
Runtime brand tiles keep the same colour here, in Runtimes, in Customize's
**Loaded by** column and wherever that runtime is drawn. Account ring colours
remain a separate preference. In Usage, runtime rows, legend dots, share segments
and bars share that tint. The first runtime of each tint keeps it; later
duplicates take unused roster tints, including their ranked faces, so the table
continues to identify the series. Customize's loading tiles are spaced so each mark
stays whole. Extensions
is always listed; its page has contents only for a runtime with a store or MCP
servers to show, which today means Codex alone, and otherwise opens Runtimes.
When an agent reports an MCP server as not started, its row says **Not started
yet** and **Starts when first used**, retaining the cached tool count. A missing
connection state remains unreported; a cached catalogue alone never proves
that a server is connected.

A runtime whose sign-in the desk cannot ask about — an ACP
runtime with no status command and no stored key — is described by what its own
answers showed: "Signed in" once a conversation has opened, its declared
sign-in methods in its own words when it refused one for want of
authentication, and nothing at all before either has happened. It is never
"Sign in needed" on the strength of an empty list. ⌘, opens Settings at General.

Extensions › Reload and plugin installation hold changes while any conversation
on the account has selected tool servers. Each notice says how many conversations
hold it and asks you to close them, then try again. Each Seat keeps the tool
servers it opened with.

A plugin installed while a conversation is open reaches it at its next turn
when its agent lists its tools again. An agent that took its tools as the
conversation opened cannot be handed new ones, so that conversation gets one
line at its end instead: "Plugin tools added since this conversation started
arrive in your next conversation." The line starts no turn, is said once per
plugin, and Settings › Notifications lists it as *Plugins added during a
conversation*.

**Workspaces** lists the project folders that have been opened, each a way into
its project's page. A worktree HarnessDesk made for a conversation is not one,
here or in the composer's project list, whether its folder is still there or
not; the **Worktrees** section below lists the ones that exist, and a worktree
made with git and opened is a project like any other. So is a folder you added
with **Open Folder**, even one that lies where HarnessDesk makes its worktrees or
is reached through a link there. Each row but the project
in use (the open folder, or the checkout an open HarnessDesk worktree was cut
from) has **Forget**, which drops the folder from the list and touches nothing
on disk. One press does it; it asks first only for a folder set to *Allow
without asking*, because that choice goes with it.

*Project settings* in the sidebar's project menu opens the same page. The page
lists the project's own Agents and the folder they are read from, with *Open*
and *Forget* for a project that is not the one open. Its Memory section stays
a single "Project memory" row until pressed — no read happens before that —
and then shows the project's committed `.harnessdesk/memory/*.md` files, at
the checkout's own HEAD, with an uncommitted one captioned "Commit this file
before citing it" rather than offered. Choosing one of the project's own open
Goals there offers "Cite in this Goal…"; confirming shows the file, its
revision and the wrapped source Goal chosen before it writes anything. A
citation's own retained detail — from here, or from a receipt's Citations
row — is read-only: opening one starts no turn and grants nothing, and a
missing source Goal or Git revision says so honestly beside the text that was
retained.
A folder that is no longer where the desk knows it (a new account's home, a
move) is said to be gone, never blamed on Git: its Workspaces row and its
sidebar group carry a *Folder not found* chip (*No access* for another
account's folder), and its page, its project menu and the New Team sheet's
*Open* say "<project> isn't at <path> anymore." and offer *Use <path>* when
the same folder is found (renamed, or at the same place under the current
home) or *Locate folder…* otherwise. A folder that is there and is not the
one that was opened (the disk was replaced, a copy was put in its place) is
not gone, and is not fine either: the desk does nothing in it until the person
opens it again. The same places carry *Folder changed*, say "<project> at
<path> changed since you opened it. Open it again to use it." and offer *Open
again*. Old Teams stay with the old path, and so do the conversations of a
project that moved to another one (`docs/decisions.md`).

A conversation whose folder is another one now is not gone. It stays listed
under its project, which carries *Folder changed* and offers *Open again*, and
it reads as before. Where the message box was it says *Folder changed*, with
*Open again*, a copy in another folder and Archive; a seat's says only that the
folder changed. It says so as soon as a reply is refused, and also while the
agent still has the conversation open. *Open again* opens the saved project
that holds the folder, or the folder itself, and the conversation it was
pressed in stays in front. On macOS, unpacking or copying an
older folder into a project leaves it the same folder.

Opening that folder yourself — the folder picker, *Open folder*, *Open again*,
*Locate folder…* or a project menu — is your word that it is the project. Its
ordinary conversations, and those of a folder inside it in the same checkout,
then carry on in the folder there now and take a reply, without a restart. No
other way of opening it does this. What they had been allowed to do stays with
the folder before: an *Always*, a conversation's own *Allow*, other folders a
limit let them write under it, and replies still queued, which wait for you.
Where the agent holds on to the session it was told *Always* in, the first reply
waits for it to end, about a minute, or says to try again. The message stands in
the conversation as sent from the first moment, over **Waiting for <agent> to end
its session from before the folder changed. Your message goes then, within about
a minute.**, with nothing turning; then **Starting the session…** until the turn
begins. What you type meanwhile queues behind it, and quitting then keeps it there
for you to send. A turn from before reads as it did and offers no Undo or Review.
A Team's and a seat's conversations, one with a worktree of its own and one that
is working stay as they were.

Before a reply goes in — sent, queued, added to a running turn,
sent from a phone or a task the command line continues — the desk reads the
saved folder, again once an agent that was not running is open, and refuses only when it finds another one there. With no saved
identity, a disk that does not answer or a folder it cannot read, the reply goes
as before. A refused message keeps its words. A copy with no other folder of its
own is refused the same way.
The page also lists the project's checks. Flows and Triggers live in the
Flows destination, beside Teams in the left column; workspace preferences
do not read either catalogue.

The runtime page also draws the controls the runtime declares for new sessions.
Codex includes an optional CLI profile there: choosing one reads its bounded
model and context settings when the conversation starts, while **None** sends
no profile overrides. The live conversation and context bar then show only
the settings and window Codex reports back, not the values the draft expected.

Which pages actually carry anything varies by runtime, and the audit of that —
along with what Settings still does not do — is recorded with the audit.

### Machines

Settings › Machines lists **This Mac** first. **Add machine** takes a name and
the SSH alias or destination, with an optional port. **Check connection**
reports whether the host can be reached before **Save machine** becomes
available. A host that answers reads **Ready**. A saved row shows
**Connected** while its window is open, otherwise **Not connected**, **Host
not running**, **Host not installed**, or **Different version**. A connection
that drops shows **Reconnecting…** while the window tries again.

**Open** uses an existing connection or opens the machine's desk in its own
window. An installed host that is stopped offers **Start** instead. A missing
host shows an install command to copy after you extract the archive yourself.
If SSH cannot verify the host or sign in, connect once in Terminal using the
command shown, then try again. Use a matching release if versions differ.
**Remove** asks first and closes the connection. It leaves work and data on
the other machine. See [Machines setup](machines.md).

The settings specimens are at `preview.html?machines&theme=light` and
`preview.html?machines&theme=dark`.

## What the desk observed

**On a card.** A room's board draws one compact observation status in each card's foot.
It opens the latest recorded facts and does not certify required checks; the
Flow inspector separately keeps check attempt history. Board columns — Needs you, Working, In review, To do, Ready, and Set aside
while anything is — come from those facts, so nothing on the board is dragged.
A completed card is not placed until the first evidence read succeeds; while
that read is pending or unavailable, the board says so rather than claiming
that nothing was checked. The whole of it is in
[multi-agent.md](multi-agent.md), under *The Board*.

**As the board narrows.** Columns that hold cards share the width and scroll
horizontally once each would be under 220px. An empty column keeps its place in
the order as a name and a zero, with nothing to open. The Tasks tab counts every
card, including completed work, so a finished Team's three Ready cards are
visible beside its four empty columns.
An overflowing board keeps its scrollbar visible before any scrolling gesture.
When every column is empty, the board shows one “Nothing on the board yet” line.
Below 600px of content width the pane uses the compact list, grouped by state
with Needs you first. Content width is the scroll body's client width, after its
reserved scrollbar gutter. The pane measures itself, including space lost to
a sidebar or dock, and restores the selected view when it widens. Set aside
keeps its own lane while it contains work: what a person abandoned, and what a
Run left unfinished once a newer Run continues it. Such a card says **Left by an
earlier Run** and asks for nothing: it raises no Needs you, no spinner and no
unfinished count here or on the phone, and does not hold the Team back from
**Ready to wrap**. No check starts on it, and it is given to nobody.
A card the newer Run took over is that Run's own.

**As a list.** Board · List switches the same jobs into a framed table. Filter
jobs by words or state; All starts pressed, and the default order puts Needs
you first, then the most recent. Job number and kind stay beside its title,
with its description or stop reason beneath it; a completion note appears only
on finished or set-aside jobs. Assignee, state, pull request, checks, changes and
updated time each have a column; stale or unknown facts keep their qualification.
Completed jobs still awaiting their first evidence read remain visible as
Checking evidence, or Evidence unavailable if that read failed. Needs you says
why. A claim nobody is working on says so first, with its cause and age
(signed out, out of usage, seat closed, not open), and puts **Take it back**
on the card so the job can go to another agent. Finished jobs show their completing
agent only while the channel still records it; otherwise Assignee is a dash.
Reopen is visible on finished, set-aside and hand-stopped rows; dependency-
blocked jobs keep it in the menu. A finished outcome sits beside its state when
there is no Needs-you reason, and owned files appear below the title. Below
720px the job cell still names the assignee. Names stay on one line, truncate
with an ellipsis, and show their full name on hover. Columns too wide for the pane keep
their View switch disabled with the width they need, and search includes the
state each row shows, including Checking evidence. Other verbs stay in the
menu, revealed on hover or keyboard focus. Empty evidence columns start hidden,
and secondary columns yield to the pane’s width so actions stay in view. The
footer names the displayed count and order.

**A conversation's Seat record.** A conversation seated as an Agent shows its
Seat record at the head of its Agents inspector, above the sub-agents it
started: the Agent and where it came from, what it runs on and the time it
worked (**Seated on** where no turn was kept), what was passed
over on the way, what its standing order told it it may do, the checkout it
started in, its board, and when it opened and closed. A Seat restored from a
backup says so. It is read-only, because the record is: written once when the
seat was kept, and closed once. A conversation never seated shows none of it.

**Sub-agents a conversation started.** One child reads the same on four
surfaces. In the transcript, a run of calls to sub-agents folds into one card
where the first of them happened, and a reply from the agent between calls
starts the next card, so a second batch is not hidden in the first: a head with how many it started and
only the states that are news (2 working, 1 failed), the span and the tokens,
then a row per child with its light, name, role, its phase once it is no longer
working, and its model, time and tokens. Pressing a name shows what the child
was asked; Open opens a child that has a conversation of its own. While the
agent waits on its children, a last line says so. Over the composer, a strip
names the children still working, for when the card has scrolled away or the
turn is over and they are not; Show opens the Agents panel. In the sidebar, the
conversation carries a nested row for each child still working, up to three
and then a count; the rows go when the children stop. The Agents panel groups
its children into Working, Failed and Finished and, with two or more timed,
draws a lane each on one clock from the first start, so who ran when, and
alongside whom, is one look. A child still called working once its conversation
has settled — the turn is over and the agent has not said one outlived it —
reads as Ended, since nothing will say more about it; so does a child last
named in an earlier turn while a later one runs. A child whose own record the
agent still holds open — one running in the background — stays Working past
its turn until that record says it ended.

**A project's checks.** Workspaces › a project lists the checks the project
names, as committed, each command verbatim with whether this Mac has approved
it for this version of the file, says when your working copy of the file is
not what is committed, and lists every check the file refuses with where and
why. The section appears only once the project has a checks file.

## Out-of-band messages

Only the result of a person's action opens a toast: success leaves on its
own; a failure carries a × and leaves after about a minute (one with an action stays until closed), and is kept in the
Inbox, so leaving loses nothing. Conditions needing attention keep their
existing composer, strip or sidebar card, with their action and Inbox option.
Toasts appear at the bottom right of the window, just above the composer when
one is showing, so neither a page’s own controls nor Send and the model picker
are covered. Without a composer, they sit a small gap above the window’s bottom
edge. There, the page keeps a lane under its scroll owner while a toast shows, so
the toast covers none of its rows; a page with a composer showing keeps none,
since the toast already sits above the composer. The shared notice card centres its tile on the complete copy block, with title above optional earned detail. Actions sit
beside the copy, dropping below at three or more actions or below about 400px;
a wrapped card keeps its dismiss at the top-right. Its plate matches the
composer, and danger adds a left bar and tinted tile. A requested action that
completed may use the success tone; ordinary conditions stay neutral. The
standard shell has 12px padding and a 16px left inset; compact and floating
shells use 8px padding and a 12px left inset. Labelled actions keep enough
width for their text. The Notice board shows all three hosts; the existing composer,
sidebar, strip and Inbox hosts retain their presentation until their migration.

A toast about one thing goes when that thing is settled, whether by its own
button, from another page or from another window, and its Inbox copy goes with
it. Where that is not certain, it stays. A refusal to remove a worktree goes
when the worktree is removed or brought home. One that asks for another review
also goes when its dialog closes; one that says what to do first, such as
making a branch, is shown in the dialog too and stays after it.

A refusal to open or verify a folder goes when that same folder is opened or
verified again, not one around it or inside it; a window asks again when it is
come back to. A refusal to open a conversation goes when it opens, with the row
kept quietly in the Inbox. One over a conversation's own folder, met following,
sending to or forking it, goes when a send or a fork gets through, when that
folder is opened for it, or when **Open again** takes the conversation to the
folder that is there now. An error that only mentions a folder is an ordinary
error.

A toast about a page (a folder, a draft's options, a conversation that would
not open) leaves when you go to another page or project, and the Inbox keeps it
while it is still so. One with a button that belongs to one place (**Continue
in a copy** for a conversation held elsewhere, **Use Local** for a draft) steps
aside and is there again when you come back. Closed with ×, it stays closed
until you ask again, by opening the conversation or sending the message.

The bell shows how many things need you, the number the desk counts. With none, a
dot says that something is unread.

Runtime information belongs quietly in the Inbox. One row per kind and content keeps a count and the latest time; reading
or clearing unchanged content prevents another unread notification, including
after a restart. The host retains startup information before a window connects.
Configuration warnings keep the runtime's summary, settings and file as separate
facts. Expanding the row reveals guidance, a home-shortened path, Open the file
and Don't show this again. Settings › Notifications offers Inbox only or Off.
When a standing condition ends and later returns, its Inbox row is unread again;
an older read or clear from another window affects only the occurrence that
window saw.

When a file the desk keeps is damaged, the desk moves it aside under a dated name
and starts a new one. The Inbox says once what the file held and where it is now;
an open window also shows it as a toast. This row has no Off in Settings ›
Notifications. A copy made while the desk could not say so, as at a start that
failed, is told at the next start. A file that is there and cannot be opened, or
was saved by a newer HarnessDesk, is left alone, and an action that needed to save
to it says so, with the file and what to do. One that cannot be opened is also in
the Inbox once after a start ("Conversation names could not be read."), and
triggers paused for that reason say so there with the reason. For a damaged list of
saved keys the row adds that a key deleted later stays in the copy until the person
moves it to the Trash. For a file of conversations that was found empty it names the
daily copies in the same folder, with their dates; those stay as long as the damaged
file does. The Library opens
without its own list of what it installed, and a phone can always be removed.

A Team step waiting for the person also appears in the Inbox, with the Team
name, the step or approval, and **Open the Team**. The row follows the same
held facts as Needs you: answering, closing its round, or ending the Run removes
it. Repeated run or board events do not make a read row unread again. Active
Runs are read when the desk connects, so waiting steps arrive without opening
their Team. Read state survives preference and Team hydration; clearing the
Inbox suppresses the same live occurrence, including after reopening the desk.

If a first message cannot start its session after the person opens other work,
it waits under **Needs you** in the Inbox. Open the row to review the message
and attachments, retry the send, or discard the message. Retry starts where the
message was sent to start, a new worktree or a commit to test included, or says
why it cannot and starts nothing. It goes on with a worktree or chat already
made for the message, opens that chat again if it has to, and leaves the
current work in view. An agent that has not opened that chat after a minute
leaves the message in the row, with that reason. When the agent refused
its settings, the row names the ones Retry uses instead: the last the agent
took. A first message still on its way when its window is reloaded or closed, or
when HarnessDesk quits, is ended or the computer restarts, waits there too, once
and with all its attachments. It is never sent by itself. When its agent may
have had it by then, the row says that the send could not be confirmed. While it
is on its way no window lists it.
When Retry could not send the message as it was meant, the row offers **Open in
message box** instead and says why: its folder is gone, the desk no longer knows
where it was to start, the agent cannot open the chat made for it any more, or a
picture that an earlier version had no room for has to be added again. The words
and attachments go into the box of a new chat in that project, or of the chat
already made for them, and anything already in that box waits under **Restore**.
Before Retry makes anything, the desk is asked whose the message is: when
another window sent, discarded or is sending it, this one says so and makes
nothing.
**Discard message** asks first, and says that the words and attachments are
kept nowhere else. While another window is sending the message it is not
discarded: the row comes back, and a notice says so.
The Inbox shows when a local copy is still waiting for the desk to save it.
If the desk cannot confirm whether a retry was accepted, it opens the
conversation so the person can check what arrived.

**Archived, still running** lists archived conversations that still work, or whose
background task or terminal still runs something, with a Stop for each. A row says
more only when there is more to say: what runs, or that it waits for your approval. The rows leave
when that ends or the conversation is restored; they are never read or cleared.

Conversation warnings, context compaction and model changes stay as quiet
transcript lines outside the work fold. Errors keep one inline explanation and
the sidebar's failure state; an automatic retry keeps the conversation working.
A failed send still reports the result of that action. Inbox rows expand to show
the complete message text and destination-labelled actions, grouped by day beneath
Inbox · N new · Mark all read.

## When a part cannot be shown

Something the window cannot draw costs only its own place. **This part couldn’t
be shown.** stands there with **Try again**, and everything beside it goes on.
The smallest of three sizes says it: one message, turn or card; one area (the
sidebar, a conversation, the right panel, a Settings page, what is in a dialog);
or, last, the whole window, which says **This window couldn’t be shown.** with
**Reload**. A page whose file is gone after an update offers **Reload** too.

Another conversation or page is tried again by itself, and so is a part whose
content changes; while an answer streams, those tries come further apart each
time one fails. A part that is drawn and fails again at once has failed: it is
good when it has stood for three seconds.

A request that waits on the person never goes away. **This request couldn’t be
shown.** stands at the top of the conversation with **Try again**, it still counts
in Needs you, no key or button allows or rejects it, and the composer’s Stop
stays free. In a Team’s chat it also names who asks and offers **Open
conversation**, and the next member’s request stands under it. A dialog keeps its
cross but not the buttons that answer it, and closing it gives the focus back.

The desk’s own question, such as a push, the bars over the composer and **Stop**
stay when the composer cannot be shown. When a whole conversation cannot, in its
own pane, in a grid or as a Team’s one member, its question and **Stop** stand
under the notice.

What was typed stays, in a chat, for the Lead and in a Team, through a fault
elsewhere and through a reload. A Team’s message comes back with the members it
is for, and can be sent once the Team’s members are known. It never gets more
readers than it was written for: a member who has left stays named, as **Alpha ·
left**, and Send and Enter wait until the person chooses again. The cross takes
that name off when others remain, and the message is then for those; choosing
another member takes its place; **Everyone in the Team** is there to be chosen.

## Type and rhythm

Two sizes carry nearly all of it: 13px is the chrome and 14px is what is read.
Ink has three levels and the faintest is for facts, not for text. The tokens live in
`packages/ui/src/design/foundation/tokens.css`, the foundation layer recorded in
[design-system.md](design-system.md); the guideline is
[design.md](design.md). A raw `font-size` in a component is how an app ends
up with ten sizes.

## Windows that are not wide

The desktop window stops at 720px, but its layout responds to the columns that
are actually standing. A browser goes narrower — a phone, a tab dragged thin
— and so does the desktop app zoomed in, whose window is measured in CSS
pixels. A 400px reading column is protected in this order:

- **The sidebar floats first.** It leaves its column when the window is below
  `NARROW_WINDOW` (720px), or when sidebar + drawn right panel + 400px would
  not fit. The header's sidebar button, ⌘B and the palette open it over
  the conversation, which dims — with the notices floating over it — and
  cannot be reached until it goes. A menu the conversation had open closes as
  it opens, as one does for a dialog, and its own menus go with it when it
  goes. A toast raised meanwhile is drawn above it and stays in reach, as it
  does over the Settings window; most leave on their own, and an error stays
  until its × is pressed. Pressing the dim, Escape, or choosing somewhere to
  go — a conversation, a room, New session — puts it away, and focus comes
  back to what opened it; an Escape that a menu or a field inside it spent
  closes only that. It is closed whichever way the line is crossed, and the
  column comes back as it was left: put away in a wide window, it is still
  put away when the window is wide again. Open, it clears the macOS window
  buttons as the row under it does.
- **The right panel takes the conversation's width second.** With the sidebar
  away, it covers main only if less than 400px would remain beside it. At
  700px with a 280px panel, main and panel stand side by side with 419px for
  reading (the 1px divider between them is counted). When the panel covers main, that conversation is out of reach as it
  is under the floating sidebar; putting the panel away gives it back.
- **Conversation Details keep the transcript and its controls in reach.** In a
  narrow window (below 1000px), Details sits below the conversation and both
  regions scroll independently. From 1000px it floats if the window is below
  1100px or a Details column would leave too little reading width. With room
  beside the conversation, Details takes its own column.
- **Team Work and Home keep their content clear of Details.** The rail takes
  its own column while there is room beside the page. In narrower windows
  it sits below the page, where both regions can scroll independently.
- Conversation activity starts with the latest turn's patch, current plan and
  sub-agents when available. The Changes row opens that turn's patch. Plan and
  Sub-agents reveal their lists in place. Workspace and Conversation group the
  folder, branch, agent, permissions and context usage. Access, under
  Conversation, shows what the conversation is limited to (the folders it may
  change, whether desk tools read only those, the agents it may ask) and says
  whether the limits are held or only asked of the agent; a person turns them
  on and off there when the conversation is theirs to change. The folders are
  the ones HarnessDesk works the conversation in, each once as its real folder;
  a folder inside one that is on shows on and is turned off with it, with the
  reason on hover, and a conversation with no folder to limit it to is
  offered no folder to turn on, only the clearing of limits it already holds. A
  nearly full context window brings its reading forward.
- Open work tools have tabs scoped to the current subject. The tab strip keeps
  the selected tool visible and puts tabs that do not fit in its overflow menu.
  The add menu opens a tool, and closing a tab selects another open tool when
  available.
- **A header folds by its own width, not the window's**, so a narrow pane in
  a wide window folds the same way. At 520px the branch's name, the status's
  word and the tasks chip's words fold to their marks — still read out, and
  on hover — while back and forward retain their title-row targets, moving
  to the main bar if a standing sidebar has no room, or into a second drawer
  header row when it floats, and the plan meter shows its
  figure only when the runtime is running low. At 400px a resting status goes, the browser and
  terminal buttons fold into ⋯ › View where there is a ⋯ — a draft has none,
  and keeps its browser button — and the plan meter keeps its bar alone, low
  or not. The title is what all of it protects: at a 375px window it keeps
  about 139px with a repository checkout (more with no repository or an
  unsigned-in plan meter).
- **The composer's controls fold to their glyphs** below a 560px toolbar,
  the model's name with the rest of the words, and below a 320px toolbar —
  any phone's — their chevrons go too.
- A banner's actions take a line of their own under its words, and an
  approval's answers wrap onto as many lines as the card needs.

The reading column never falls below 400px while the sidebar and panel stand
beside it, and nothing is unmounted on the way: the floating sidebar is the
same sidebar, and a panel over the conversation leaves
it exactly where it was.

## Provenance

History shows an associated Agent's recorded name beside its runtime's mark. A compact count indicates additional Seats; selecting the commit lists every contributor. The selected detail distinguishes complete, partial, pending and unattributed changes and keeps the explanation visible. Its Seat record opens the exact historical record, with the original conversation available only while the desk can still open it. Matching observations keep their original revisions. A missing card or conversation says why it is unavailable.

Workspaces › a project › Provenance controls capture on this machine. It starts on and shows healthy, degraded or stopped capture with the host's reason and next step. The setting changes on screen after it is saved; Retry does not turn capture on. Stopped or degraded capture appears in the project's menu, with Retry while capture is on or Turn on while it is off. Only stopped capture adds a quiet Capture stopped chip to the project row; hover or focus makes room for its actions. A plain conversation and its header are unchanged.

A saved capture history over 64 MiB first attempts bounded recovery by removing
obsolete checkpoints, preserving every historical observation. If the retained
history still exceeds the limit, the reason says it reached its storage limit.
The next step confirms that observations were kept and offers Retry; capture
can be turned off if recovery cannot make room. The desktop never deletes
observations to make it fit. Backup files report size-refused projects in
`omittedProjects`; healthy projects are still included, and restore continues
past refused projects. An externally changed history instead asks the user to
Retry capture to reload it. A backup names a project whose history is
damaged, changed or unreadable and carries the others. Damaged or unwritable
histories retain storage repair guidance; neither is described as a storage-size limit.

## Goals and retained lanes

Projects list active Goals alongside loose conversations; completed work stays
on the Teams page. A running Goal names its activity on hover; a waiting row
carries the Needs you dot. These signals describe activity, not an evidence verdict. Opening a Goal shows Work, Tasks and Chat; its Seats are in Details.
Membership comes from its open Seats. Releasing a Seat closes that membership
record without deleting the conversation or checkout; that conversation then
rests like any other quiet one.
Finishing a Run keeps its Seats listed and their conversations available for
follow-ups. When a runtime can reopen its conversations and stop its process
on idle, a finished Seat lets go of its live conversation after ten quiet
minutes without outstanding work; the process stops once the runtime is unused.
Opening or messaging it reconnects to the same conversation. Runtimes without
both capabilities keep their processes as before.

**New Team… → Just a Team** asks what finishes the work, then optionally seats
Agents. Each is told how work reaches it there: one that reviews is woken with a
card once something is committed, so it does not ask for one. The ordinary conversation path is unchanged: Enter and Command-N still
start a plain conversation immediately. “Give this to…” assigns a loose
same-project conversation through a durable Seat; stale or busy choices are
refused without moving it.

Workspaces › Lanes controls the machine-wide defaults for new isolated Seats:
port start and block width, with the legacy lane-profile preference retained for
older browser panes. Conversation browsers always isolate by session. Releasing
ports never claims to remove files.

**Ports go free by themselves** once a lane's Team is wrapped: at the wrap, at
the desk's next start once the messages that wait are back, before the next lane
takes its ports, and whenever this page is read. They stay while something uses
them: a turn, a terminal at work, a background task or a message set for later
in the folder, a worktree removal still looking at it, a chat there that is not
archived (one begun or forked there is given the lane's ports), anything
listening on a port of the block, whichever address it listens on, or a port
that did not answer in time. The desk opens without waiting for this, and a new
lane waits for it a second at most. A conversation whose lane was freed this way
opens without lane ports. An open Team keeps its ports, also where the folder is gone:
it can be made again, and the member written to with the numbers it was told.

The rows under the defaults are the lanes that still hold ports with no member
seated there: one whose member was released or moved from an open Team, and, of
a wrapped Team, one something still uses. A seated member's lane has no row.
Each is called by its member and its Team, **Implementer · Fix the sign-in
retry**, says its ports and what uses them (**a server still listens**,
**something still runs in its folder**, **a chat there was given them**, **its
ports could not be checked**, **the Team is still open**), and shows the folder
on hover. **Release ports** that is refused says why below the rows. Released by
hand in an open Team, a lane ends: a conversation there does not reopen.

**Wrap** asks one question and takes one press, with nothing to type. **Goes**
names the merged branches that are deleted and the idle conversations that are
archived; **Stays** names what is kept and why; **Recorded** counts the cards
recorded as Finished and lists each other one with its reason. Ids, paths,
evidence and commits are the receipt itself, under **Details**. **Wrap Team**
waits until the Team's Runs and evidence have been read and the desk has checked
what stays. A refusal is said above the question, which is then read again. A
read that failed offers **Try again**.

What stays is checked for the Team's lanes. Where a member worked in a worktree
of its own, such as a conversation given to the Team with one, the question says
that it follows the Archive setting, and neither it nor the notice says that
nothing is left over.

A card is recorded as Finished only when it was accepted. Every other card is
recorded as Dropped with the reason the desk knows: the attempt was not kept,
the card was blocked or set aside, the Run stopped short, or it was not finished
when the Team was put away. The question then says that unmerged work stays on
its branch.

**Change what is recorded** opens the form, filled with what the press would
have recorded: the summary, each card's disposition and reason, one row to set
all unanswered cards at once, then **Review receipt** and **Wrap Team**. Where
the Team's Runs or evidence cannot be read, the question offers no press and the
form starts with nothing chosen.

After the wrap one notice says the Team is put away and what stayed. **Show
worktrees** leads to Settings › Workspaces when a worktree stayed; otherwise it
leads to the Team's receipt.

The summary comes from the Run's recorded results where they answer every card.
Comparison attempts have one line each, identified by card number and title:
**#1 · … — Merged**, **#2 · … — Not kept**. A referee's pick alone says **Kept**;
only an observed merge says **Merged**. A verified merge receipt on the Run's
person card takes precedence over the referee's pick, including when the person
keeps the other attempt. A Not kept attempt starts with that
disposition and an editable reason, rather than Finished. Elsewhere the summary
is one line a card, **Finished**, **Not kept** or **Dropped**.

Wrapped Goals open an immutable receipt in the pane’s reading column. It opens
on the words that say what finished, then its labelled card groups: titled Work,
speaker-led prose Answers, and a final Record with findings status and wrap date. Cost is read separately from the
frozen wrap; the Cost section shows row notes and the unattributed reason, and
the Recorded usage total keeps its source and observation age. Refresh reads
the sources again. Cost lists one numeric row per part, with Recorded usage
as its footer beneath a strong rule. The Sources dialog keeps each row's source,
observation age and qualifications; differing amount qualifications remain
beside that amount. Older cards show their number and **Card title not recorded**
when no title was kept. Partial answers, gaps, unknown spend and dirty
retained lanes remain visible; cost detail and Refresh use the same column.
A Team has one content column beneath its title, state and tools. **Work**,
**Tasks** and **Chat** are its primary destinations. Work opens by default,
including Teams without a Run. An explicit saved destination is restored.
Work opens with the recorded Flow and three recent rounds in one scrolling page.
What waits on the person stands above the graph in one card, a line for each
wait with the way to it; pending replies are one line that opens Chat. A finished
Team with nothing left to press says nothing there, because its Flow already says it. **Full record** expands the timeline inline;
selecting an older step reveals its recorded row. There is no Flow/Timeline
picker on this page. A card's place in the graph says only its order: next on the
line, or first on the line below when the pane is full. A compact Run chooser selects historical executions, whose
record stays separate from current Team attention. Run history and Receipt are
secondary destinations in More. Tasks keeps Board and Findings as local views,
including their ledger filters and actions. Chat's layout choice is **Together** or **Split**.
The primary tabs scroll when space is short. Seats and membership controls live
in Details and the sidebar. The Seats header's plus action is labelled
**Seat an Agent in this Team** and opens the Agent picker; **Seat Agent** records
the Team's durable Seat before sending its order.

In a comparison, the recorded pick adds **Picked** and **Not kept** to the
competitor headers. The decision card above the shared composer quotes the
judge's reason when it is one sentence. **Merge A into main** opens the existing
merge question for that exact recorded revision and the actual destination
branch. **Compare changes** opens the existing diff between the two revisions.
**Keep B instead** changes the person's pending merge choice, preserving the
judge's recorded recommendation. A stopped Run or one without a pending person
merge step cannot merge or change its pick. A waiting person judge, or a
referee choosing without an agent judge, sees **Pick an attempt…**, which opens the Board's same attempt dialog. Its rows name Attempt A, B and so on
in comparison order, with each recorded commit. When the person also holds
the merge step, **Merge Attempt A into main…** opens the merge question and
**Show diff** compares that commit with the destination. **I merged it** checks
a manual merge. Neither path records `merged` until the host verifies that
the selected commit is reachable from the named destination branch; a refusal
keeps the question open. When the desk observes an empty committed diff in the
chosen attempt’s clean checkout, **Accept** records the answer and finishes
the run. A recorded person choice says **You picked A**. No
recorded selected attempt means no decision card. When the selected attempt's
branch moved after the review approved it, a note names both short commits
("The review approved 1a2b3c4, but this attempt has moved to 5d6e7f8 since";
the branch's name is on hover) and **Review again** sends the step back to the
reviewer on the new commit; the dialog closes and a new person step follows the
next approval. Before the question is opened, the step's card in the Flow and
the Team's **A decision is waiting** line already read **Older version
reviewed**. Merged and
Dropped stay available, and Dropped still asks which attempt.

On a reviewed merge step, **Approve and merge…** opens the review and merge
question. **Approve the reviewed change…** opens the approval question when the
change is already on its destination. **End run without merging…** sets that final step
aside. **Send back to the writer…** opens a feedback box. The writer receives
the feedback on the revision card. The Flow's checks run
on the revised commit before the reviewer reads it. Pending findings still ask
for a decision before the next approval. You can find the requested rounds in
the Run's record.

A step whose answer sent the work back does not look finished. It reads as a
step the Run has not reached, as does every step between the writer and it that
will run again, until its next round opens. The record above keeps the first
round with its time, and its row reads **Sent back to the writer** (or **Sent
back for another review**) rather than Done. Details, when it stands on that
card, says **Not started** as the Flow does, and goes on to the step's new card
when it opens, unless the person has chosen something else meanwhile.

A conflict-free merge records its revision, resulting commit, destination and
time in the person step's handoff. Split then shows that receipt in the
same tab body, with elapsed time, agents, recorded cost when known, each attempt,
checks and judge. **Show the attempts** restores the tiles; **Race again** opens
the existing Run-again form. A merge with conflicts leaves the person step
unanswered. The receipt makes no branch retention promise and offers no Undo
merge action.

A plain person step can record approval without changing Git. When the
current Run finishes with committed work still on its own branch, Work names
the branch and offers **Show diff** and **Merge into …**. The confirmation
names the recorded revision and destination. Work confirms that the revision
is on the destination only after Git verifies it there.

With two or more Seats visible, Split has one ordinary composer centred
over the bottom of the grid. **To: Both** reaches the visible Seats; **A** or **B**
chooses one. `@A` and `@B`, or member names, update that same audience. The quiet
**Waits for their turns** hint appears while either Seat is working. Chat keeps
the message once, and the room's words and audience wait across Chat and the
grid. A lone, expanded or narrow single tile uses its own composer.
Every tile, a browser included, extends to the bottom, with the opaque composer
and comparison decision card floating over it; the spaces around and between
them stay transparent and pass clicks through. Transcript padding and approval
viewports clear the dock's measured height, including padding and borders as it
resizes. A live page has no such padding: **Expand tile** shows all of it, with
no box over it. With two rows the bottom one is made taller by the dock's
height, so as much is seen of both rows' pages. Lines and cards over the box
take that space at once and give it back a few seconds after they have gone, so
a page there is not resized for every one.
Settings keep
the ordinary four slots in a conversation's places: Permissions and Mode at the
start, More and the model beside Send. Differing choices read **Mixed** and their
menus name each recipient, those that can be changed first; a reason several
recipients share is said once above them. The lines over the box share one card
as wide as their words, so they read over any page. Delivery outcomes
name each copy, queued copies mark their recipient tile, and **Stop** stops the
addressed working Seats.

Each tile has one header line: its letter, agent mark, name and model, a state
dot and word, any recorded pick, and its view and more buttons. Names truncate
with their full text on hover. The **globe** opens the Seat's own browser; the
**chat bubble** returns to its conversation. The choice survives expansion,
collapse, narrow member tabs and a restart. Expansion is in the tile's more
menu. A tile's browser has only back, forward, reload and an address field; the
ordinary Browser pane retains its full toolbar. Several isolated Seats can
show live pages at once. When two rows cannot fit the Browser controls, a
usable page and the shared dock, member tabs show one tile at a time; making
the room taller restores the grid without reloading its pages.
A Seat with no page shows **Nothing open yet** and
**Pages the runtime opens appear here.** Every conversation owns its tabs, cookies
and storage, including conversations in the same checkout or branch. Its browser
tools and pane use that same profile. Closing one conversation's browser leaves
other conversations' pages alone. A conversation's panels, its Browser pane and
pages included, are saved under its own folder: one started in a worktree moves
the window to that worktree on its first message, so switching to another
conversation and back finds its pages where they were.

An ordinary click on a transcript's HTTP(S) localhost or loopback link opens that conversation's Browser pane, where the person and agent can inspect the same page. A bare address on a bracketed IPv6 host (`http://[::1]:5173/`), which GFM's autolink leaves as text, is read as a link too. Modified clicks keep normal link navigation. The pane's **Open in default browser** offers the explicit handoff.

An agent's keystrokes, typed text and saved sign-ins go to its page. The agent
can also type in a form embedded from another site. When the agent clicks
while you're writing a message, you can keep typing at the same spot. Menus
the agent opens on the page stay open.

**Device sizes** shows a tab's preset or the custom viewport its agent set. The
pane fits a large page into the available space while the agent's screenshots
and clicks use the full size. The custom size is saved with the tab. Choosing
any preset takes over that tab's size. An agent reset restores the previous
preset if the custom size is still in use.

An empty Browser pane is never the resting state. An agent closing its browser
closes a pane the agent opened, panel included, and leaves a pane the person
opened or used (the globe, adding, selecting, moving or closing a tab, an address; a page's own links cannot be told from the agent's, so they do not count) as they left it. Closing the last
tab closes the panel too. A blank page offers **Reopen closed page** when one
was closed, else **Enter an address**, which puts the caret in the address bar.
In the desktop app a blank page also offers the project's run command as one
button, **Run `pnpm dev`**: the saved run command, else the one its package.json
names (`dev`, else `start`, through the manager its lockfile pins). Pressing it
runs the line in a terminal and loads the first loopback address the server
prints into that tab, if the tab is still blank by then. The Browser stays in
front: the terminal opens as a tab beside it, not over it. When the checkout's
packages were never installed (its package.json declares dependencies and it
has no finished install in `node_modules` — no `.bin`, and none of the
package managers' own records), the button is **Install and run** and runs the
install the project's lockfile implies, then the run command (`npm ci && npm run
dev`); its hover names both lines, and the press reads them again, so an install
done meanwhile is not repeated. If the process ends with a non-zero exit before
it prints an address, the blank page says **It stopped before opening a page
(exit code N)** with the last line it printed, and **Open terminal** brings that
terminal to the front. A run stopped by a signal (Ctrl-C) or a terminal the
person closed is not called a failure. Nothing runs until the button is pressed, and its hover
says the press runs the project's own scripts.

**Simulator** opens beside the conversation from its View menu or `/simulator`.
A toolbar shortcut appears when the conversation uses the Simulator tools.
It follows the latest built-in iOS Simulator capture from that conversation,
with a full-size inspection view and a PNG download. The last capture stays
visible while the agent is sending the next action. When the host can read the
device, the pane shows its screen and a click on the picture taps that point
(the pane maps its pixels to the screenshot's own, and a click on the margin
around the picture does nothing). The screen is read again after every tap, and
a refresh button beside the zoom reads it on demand. If the screen has moved on
since the picture was read (it rotated, or the device restarted), nothing is
tapped; the pane shows the screen as it is and says so in the footer. Where the
host cannot read the device, the pane keeps showing the agent's last capture and
cannot be tapped. While the agent's turn is working the pane does not read the device, and reads once when it settles. On a two-screen device, taps reach only the main screen; while the other one is lit the pane says so instead of tapping. A person's tap is the person's own action from the desk, so it
does not ask the plugin permission an agent's `ios_tap` needs.
The panel's gear opens **Settings › Simulator**. The page checks Xcode and iOS
runtimes, shows installed devices and their boot state, and can boot a shut
down device. **Default simulator** supplies the model and iOS version
for new devices. Without a device ID, an agent uses only simulators
HarnessDesk created. It reuses this conversation’s reservation, then
an unreserved device, or creates one. Other simulators require an explicit ID.

**Reserved** marks devices held by a conversation. **Remove** appears only
for unreserved devices created by HarnessDesk. Confirming permanently
deletes the simulator and its app data, including any installed apps.

A chip beside the conversation title names the first reserved HarnessDesk
simulator, or a separately named device if that is all it holds.
Hover for the device identifier and whether HarnessDesk created it. A count such as **+2** means the conversation
holds two more devices. Another conversation must ask you before taking one.
Archiving or deleting the conversation releases its reservations. Restarting
the host keeps them.

While an agent has handed the browser to the person, the pane shows the
hand-off bar described under [The browser's questions](#the-browsers-questions)
above the page; the app brings the pane forward once per hand-off. Settings ›
Browser › **Sites** holds the person's say over sites: **Allow local sites
without asking** first (on by default: localhost, 127.0.0.1, `*.localhost` and
`*.test`; files on this computer, uploads, downloads and every other site are
asked about), then each site always allowed or blocked
— and each download, upload or developer-access rule — with its state as a chip
on the label's line and **Remove**, then **Add a site**, which reads a site
typed the way an address bar takes it and offers **Allow** and **Block**.
Answers that last for a turn or a conversation are not listed; they end with it.
When the saved list could not be read, a warning banner heads the page — **The
standing answers were reset**: *The list of sites could not be read, so every
site will be asked about again. The old file was kept as* the set-aside file's
name — until the person dismisses it.

A wrapped Team opens on **Work** and keeps **Receipt** in More. The header says **Wrapped** once and draws no Wrap control or reason line. Split and seating another Agent are disabled with the wrapped-Team reason.
It opens there with or without a Run, including in a narrow pane, where the rail
toggle brings back its Seats. The same compact Seat rows keep name, model,
recorded state and conversation actions. The Team’s Seats list keeps the same
conversations, the Seats without one together in a single list. Older receipts
use a Seat's kept answer to find its conversation; a Seat without one keeps **Conversation not kept** in its hover title, and a receipt whose every Seat lacks one lists them
all rather than saying no Agents were kept. A conversation seated more than
once is one row, named by the last Seat that held it. Run details keep each
Seat separately, including its recorded cost when its conversation was not kept. These conversations remain readable, with their
composer disabled: **This Team is wrapped**. Assigning, answering,
posting and running checks are disabled with that same reason, as are a
conversation's **Compact now** and **Review uncommitted changes**. **Stop**
stays on while a turn is still running in one, because stopping is not new
work, and it is the only coin in the corner then; the command palette offers
no agent skill there, and **Give this to…**
lists no conversation a wrapped Team keeps. A question
already open when a Run ends and wraps its Team stays on screen with what was
typed in it, its final action disabled and the same reason beside it.
A receipt's Citations row opens each memory citation's own retained detail in
a dialog, the same read-only view a project's Memory section opens.

A Goal a trigger opened carries its origin honestly: its header names where it
came from ("from PR #12," "from issue #7," "from a schedule") with a link to
the forge when there is one, and the sidebar's room row carries the same short
label. Any wait on it — a held message or action, a question nobody answered,
a person's live card — shows as Needs you with who it is
waiting on and the existing surface that resolves it; a plain conversation or
an ordinary Goal shows none of this and asks Intake nothing. A wrapped
trigger Goal's receipt keeps that same origin and stop reason.

## Flows

A plugin Flow names its provider. Choose it in **New Team** to preview the
job titles, inputs, time limits and consent target. Preview shows whether
the Run stops, asks first or proceeds under a standing answer, with the
date when available. Only Agent roles need
seat choices. A plugin's steps are read-only, but who sits on them is chosen
under **Who does what** like any other Flow: the agent, model and effort of
each seat, for this Run. How many seats a step has stays as the plugin ships
it. The preview also warns, without holding Start Team, when a seat may not
use the plugin's tools, or an installed tool its orders name, and says which
plugin and which power. A provider change invalidates the selection. Select the Flow
again to review the new version. Open a template in **Flows** to inspect
its source or customize a project or personal copy. The visual editor preserves host
roles. Use the file editor on a copy for complex job inputs.

**Tasks** shows host-owned job and consent cards. Job progress, logs and
Stop use the same job as Activity. A live question also appears in the
Inbox. Check the full action and target input before answering. Once closed,
the card and Run show the recorded outcome without answer controls.

**Flows**, after Teams in the left column, opens a wide page of cards. Its
heading, **New Flow** and an origin filter (All origins, Built in, Plugin
when available, or a project) share the first body row; search follows below and the bar keeps its tools. A card
names the Flow and its origin, draws its actual steps and rules as a mini
graph, carries its short summary and counts recorded Runs of
that policy. Shared user and built-in entries appear once; a project's own
file keeps its project identity. A broken entry stays visible with its
parser refusal. **Just a Team** has no steps: it opens the same New Team
dialog with a shared board and chat.
Unavailable project folders share one warning with folded details and Retry;
only folders whose catalogue was read can be chosen for editing or starting.
A Flow that reviews changes (one whose Front Door contexts name a branch and
not a whole project, such as **Review a change**) shows **Start Team** all the
same: it opens a picker of the project's local branches, each row saying how many
commits it has beyond its base, or that it has none (and then cannot be picked). With no remote default branch recorded the base is unknown: the row carries a **Base unknown** chip and can still be picked. A failed read shows its error with Retry, never an empty list.
Picking one opens the same Front Door the Git pane's branch review opens, on
that branch. A Flow that can start from no branch keeps **Start Team** disabled
with a note naming where it can start: a pull request or a conversation's review.

Opening a Flow puts the editable graph in main. Its title menu holds Rename,
Duplicate and Delete; deletion moves a writable file to the Trash only if it
still has the bytes last read. The rail toggle and overflow are the only
other bar controls. **New Flow** opens a draft named New Flow. One toolbar
provides **Back to Flows**, adding a step or rule, undo, and **Graph**, **Steps**
and **File** views. Its actions show the save state, **Dry run**, **Save…**
and **Start a Team**. Dragging saves node positions in the policy;
connecting nodes adds a real rule. The ordered form and source edit that same
policy, using the host's existing parser and renderer.

The rail shows the selected step's controls directly. One folded **Flow
settings** group holds Rules, Triggers, Runs and Source; selecting a rule
opens its controls. **Save…** previews the
whole-file diff before a confirming write, to the project or to you; shipped
Flows are copied rather than changed. Save refreshes the file's digest before
another save or deletion. Start a Team pre-fills the shared dialog with the
current source, including unsaved edits.

Triggers belong to their Flow. Their arming review still binds committed
bytes, and a changed, refused or paused arm keeps its own explanation. The
same card holds the machine-wide pause and daily cap. A saved trigger stays
disarmed until it is committed and explicitly armed. See
[multi-agent.md](multi-agent.md#9-intake-bounded-work-a-project-can-open-on-its-own).

**New Team… → a Flow → Completion and dry run → Dry run** shows every
seat a role would open, every candidate this machine tried and why each was
passed over, the effective ceiling each seat would hold, every check command
verbatim with its checkout and timeout, and the plain rule list a round
would move through — a rule with no observed fact behind it carries a neutral
**Answer only** chip, and one line under the list says what that means. Of a
step's candidates, the one that starts says **Picked** and the spares say
**Not used**. Under a seat
whose Agent declares skills or servers, one line says which would load —
counted, so a name that loads is never written — and names only the ones that
would not, each in the Agent page's own words; a seat the host refused says its
refusal there in warning ink. The problems list still decides Start. Editing the
source or a variable invalidates Start immediately; a stale reply can never
re-enable it. Starting a flow opens exactly one new Goal, through one host
operation — never a bare Goal made first and a flow started into it after.
The preview checks each chosen model's effort and thinking controls with the
runtime's own session options, checking thinking after effort has settled, then
checks what the full combination settles on.
Each check starts with new-session defaults, independent of earlier draft picks.
An explicit `default` effort must be accepted by the runtime's own controls.
An unsupported choice names its reason on that Seat and refuses Start before
a Run, Goal or lane is created. If the runtime cannot yet report its catalogue
or controls, the preview says so and must be read again when the runtime is ready.
Refreshing the runtime's catalogue clears an unanswered option read so it can
be tried again; it waits for real turns to finish and keeps conversations a
runtime cannot reopen.

**`/race <task>`** opens **New Team → Side by side**, with the task already
filled in. The two attempts default to two signed-in runtimes when available;
with only one signed in, both use it. Each attempt keeps its own model and
effort controls. **Judge · optional** defaults to **You**, and an agent judge
may also run either attempt. This is the same form and full dry run as New Team.
A Goal a flow opened shows its own status strip
beside the ordinary Goal header — Running, Waiting for evidence, Waiting for
a person, Interrupted, Stopped or Done — and an interrupted check's own
**Review and run again…** action, which asks for a fresh confirmation
(showing the original command, unchanged) before spending anything a second
time. Nothing here names a runtime by brand; every word comes from what the
Agent, seat and evidence actually are.

### The front door

**New Team…** (⌘⇧N) opens one dialog from every door. It starts with the task
and a few Flow cards with mini graphs. Readable project Flows come first,
followed by personal Flows, including those added by plugins, and built-ins.
An old-format Flow says it needs updating before it can start a Team.
Search and **All Flows** reveal the complete catalogue. Search reads a
sentence the same way ⌘K does, against
each Flow's name, description and roles, and what they add up to — a Flow with
two Agent roles brings another agent; one with an independent or reviewing role
reviews the work — so *have another agent review the work* finds **Write and
review** without knowing its name. Choosing one replaces the picker with a compact selected
Flow summary and **Change**. The required inputs and role graph stay visible,
with each role's runtime, model, effort and instruction choices in **Configure**.
One press on a role's button opens **Runtime**, **Model** and **Effort** side by
side (one under another where there is no room), each already open as a list, so
a choice is one more press and the panel stays until Escape or a press outside.
Each list scrolls on its own. **Tab** and **Shift+Tab** step from one list to the
next and on to **Instructions**, landing on what is picked; the arrows move
within them.
A role nobody chose a model or an effort for, and that says nothing of thinking,
starts on what a new conversation
with that agent in the project would start on: the last ones you chose for the
agent, else what the agent recommends, else its own setting. The dry run holds
that value for the role, and it is what runs. The role's button names the model
and the effort and nothing more, and in the two lists the row that picks
nothing reads **As in new conversations · *name***. After a choice
that row still says what picking it gives: the name held for that seat before,
remembered while the dialog is open; **Default** where nothing was held; and no
name where the choice came before any dry run without one, or the last read of
the agent was late or failed. A model you or the Flow chose stays when the
effort goes back, so its effort row reads **Default**. **Default** is not used
for it: beside a model or an effort that word means only what the agent starts with
by itself. The dialog asks each agent once while it is open, again after you
pick something else for it, and waits a few seconds at most. An agent that could
not say is asked again a few seconds later, when the dry run next runs. A value
nobody chose never refuses a start: if the agent will not take it, the seat opens
without it. A model is still tried when the agent's model list cannot be read as
the seat opens. An effort is sent only to an agent whose effort control the desk
can set; others take the model alone. A model or an effort the Flow's file names,
or one you pick here, is what starts, and a role whose file names only an effort
is left as it is.

Where nothing is held (the agent did not answer in time, or the desk cannot use
what it said), the seat opens as its agent has it. The button names what the
agent's own configuration starts it with in the project, read from the agent's
new-session defaults, and the agent's note on that model shows under **Model**
when it gives one. The two lists then name what choosing nothing gives,
**Default · *model*** and **Default · *effort***, and read just **Default** where
that is not known. Just a Team and **Seat an Agent in this Team** have no dry run
to hold a value, so they always read this way. A Team started from an assistant,
the command line or a trigger, and **Run again**, leave such a role to the
agent's own configuration. The button keeps one line: a long name is cut and the
effort stays whole.
A seat that can be left to choose itself says what that takes, never just
**Automatic**: **Automatic: *runtime* · *model*** on its button and on the first
row of **Runtime**, which keeps saying it after something else is picked. Where
that cannot be said it reads **Automatic: checking…**, **Automatic: nothing can
run** or **Automatic: not known**, with the reason on the row's second line.
Where the runtime, asked, names no model it would start with and marks none as
its default, the model's place reads **model not known**, for Automatic and for
a runtime picked by name alike.
**Runtime** also lists each agent installed on this Mac but not yet added, as
**Add …**: choosing one registers it the way Settings › Runtimes › Add a
runtime does and seats the role on it, with the rest of the draft kept, so a
reviewer that would otherwise read **Nothing can run** gets its agent without
leaving the dialog.
A door only pre-fills the same form with a Flow, project, branch, pull request
or current source. Changing Flow preserves the task and each Flow's edits.
Just a Team uses the same dialog and keeps partial creation and seating
progress if a retry is needed. A press anywhere on an agent's row ticks it. A
Team's sentence holds 2,000 characters, and with **Done when** left empty the
task is that sentence: a longer one is counted under its field as it is typed
(**1,250 characters over the 2,000 limit.**) and beside **Start Team**, and
**Done when** is counted the same way. With a short **Done when**, the task may
be any length.

The project's own Flows come first, then frequent starts and the rest. Cards
use the file's short summary, falling back to its description. **Build your
own** opens a new Flow page and retains the target, empty Team and entered
fields for its later Start a Team action. **Completion and dry run** reveals
**Done when · optional** and **Dry run**. Leaving Done when empty uses the task
as the completion sentence. **Start Team** stays in the footer. **New session**
(⌘N) continues to start a solo session directly.

Cost and warning notices stay visible before the role graph. **Who does what**
lists each step as a row with its agent's picker (**Writes**, **Reviews**),
above the drawing of how the steps follow one another, whose cards name each
step's agent but do not change it: in a card below the fold the choice was not
found (blind test round 19). **Details** holds
optional review and handoff choices, the optional judge and attempt check,
recorded target facts and the full dry-run report; required inputs stay outside
that fold. Write and review has one fresh independent reviewer and a maximum of one,
two or three reviews. Its writer may edit and commit locally. An approve that still lists open findings the reviewer raised sends the writer back once to answer them; the handoff card then says how many findings are still open, and its inspector and the answer's dialog name them, from one list that follows the ledger. No answer is taken while that list is first read; when it cannot be read, both say so, offer **Try again**, and leave the answer to you. After approval,
**Merge the reviewed change into main** (the branch the answer's dialog merges
into, named when the card is made) hands the reviewed revision to you: merge it
there, or drop it. The card, its detail and the dialog's button name one
destination, so none of them speaks of publishing (UX round 12-15). A Team that
worked on the project's own branch, as in a project with only `main`, has
nothing to merge: the card reads **Approve the reviewed change**, **Approve**
records the answer, **Show diff** compares the work with the commit the Team
began from, and **Drop it** says that the change stays on that branch. The
timeline, the card, the Team's chat and the phone then say **Approved**, never
**Merged**.

A writer can also commit on that branch in one round and on a branch of its own
in the next. Part of the change is then there already, whatever is answered, and
every place that asks says so with the revision: the card reads **Merge the rest
of the reviewed change into main**, its detail and the dialog say **This Team’s
revision 38de143 is already on main**, **Drop it** says that the revision stays,
and so does the Run's reason after a drop. **Show diff** compares the whole
change with the commit the Run started on, which the Run keeps. A phone and an
assistant read the same sentence beside the step. An attempt made without that
part is said to be, with a second comparison for what is there, and one that is
there whole asks for an approval, as above. A change the person merged outside
the question stays a merge: **I merged it**, recorded **Merged**.
A Run begun before HarnessDesk kept its start reads as it did (#2932).

Two agents whose makers the desk can read are never asked about. When the
reviewer's provider, or the writer's, cannot be read — its configuration points
at another endpoint, or it can run anybody's model — **One question before it
starts** asks one sentence: **Does Claude use a different company's model from
Codex here?**, with **Yes** and **No** (**{Role}: Yes** when several roles ask).
It is a warning, not a failure, and Start Team waits for the answer.

The desk keeps the answer for those two agents, whichever of them reviews, so
no later Team of theirs asks. **Yes** lets the Team start. **No** passes the
reviewer over as the same provider as the writer and moves to that step's agent,
so another can be chosen. Either way a note under the plan says what was
answered, "You said Claude uses a different company's model from Codex here.",
with **Change to No** (or **Yes**) beside it. A desk's backup does not carry these answers.
An answer is about the agents as they were set up then. When one of them gets
another service address, provider or command, or is removed and added again, the
question comes back. Another model or an update does not bring it back.

A step with two reviewers asks about one, then about the other, unless the desk
has that answer already. Where both are the same agent as the writer, the
question names the seat: **the agent on seat 2 of the reviewer step**.

One agent on both steps can run a different model on each, so that answer is
kept for this Team alone: a failed start and an edit that keeps both models
keep it, and another Flow, agent or model asks again. The question is not asked
while a chosen Flow is first set up, before its defaults are in. Closing New Team
while an answer is being saved keeps the answer and checks nothing more.
**Run again** asks the same way, and takes over the earlier Run's yes only while
the agents, their set-up and, with one agent on both steps, the models are the same. A writer and reviewer
known to share a provider are still refused.

The form shows placeholder rows while it reads the chosen shape and checks
its seats. When **Start Team** is disabled, one line by the action explains what is
needed, such as **Add a task first** or **Checking the seats and inputs…**.
At narrow widths, the New session explanation and action stack consistently
while the chosen Flow loads, keeping the footer in place.

A completed comparison's Split receipt keeps each recorded attempt, identifying
the merged change and the attempt not kept. Routing rounds remain separate in
Work's record. An unrecorded pick is not claimed; a person's pick says **You picked**.

A PR review candidate shows its repository, pull request, full head and
destination commit and ref. An automatic merge asks for a fresh review if
that target changed or its earlier review lacks the binding. A separately
approved manual merge says when it does not check fresh review proof. The
destination check is a preflight; the remote branch can still move afterward.
When the project has no pinned repository, the PR preview says the review is
informational and cannot authorize an automatic merge.
The Git record marks an uncertain merge as **Needs inspection**. If the PR is
later observed merged, the record says so without attributing the merge to the
earlier request.

Starting a comparison opens **Work**, with the frozen Flow and recent recorded
activity together. Its attempt tiles remain directly available through
**Chat → Split**. A saved page choice is preserved when revisiting a Team.

In Side by side and Mechanical contest, **Check each attempt with** starts
with the project's declared test command when one is available. It can be
changed before Start; the dry run shows the exact command for each attempt.
Leaving it empty sends the
attempts straight to the judge in Side by side, or to your choice in Mechanical
contest, without a check round.

In Write and review, **Check the change with** starts with the same project
command and can be edited before Start. It runs after each committed write.
A pass opens the review, and a failure sends the change and the check output
back to the writer. The reviewer can also run the check on the revision it was
given. Leave the field empty to go directly from writing to review.
On a paired phone or browser, the preview shows the project's command before
**Start** when Write and review has no saved check.

If the project is outside every open workspace, the refusal offers **Open**
followed by the project name. Opening it keeps the form and refreshes the dry run so
**Start Team** can proceed once its requirements are met.
**Just a Team** keeps that recovery action too, along with the task, completion
sentence and checkout choice already entered.

The form reads the identical strict dry run before **Start Team**: every Seat must
*hold* its ceiling here, so a runtime that can only be asked shows its exact
refusal and fix beside its row rather than starting under a weaker policy.
Automatic skips preferences that cannot enforce the required access. An edit
refusal says that the agent can't write here because HarnessDesk can't keep its
changes inside the project, and asks for another one. Where no agent on the desk
can take a step, the line beside **Start Team** says so and which one to install
or sign in to, or that one has to be added; **New session** beside it starts one
agent alone.
**See the problem below**
points to the full explanation when Start is unavailable. A read-only refusal
names the runtime and explains that it can be asked to stay read-only but cannot
be held to it, then offers choosing another runtime or starting from **/race**.
When another runtime declares a control for the required ceiling, **Use &lt;runtime&gt;**
selects it for that slot and refreshes the dry run before Start is available.
Git's branch
menu, a pull request's own row, ⌘K and an empty Goal's board each open it
the same way, prefilled with what that place already knows — a branch, a
pull request, the project itself.

**Build your own** and a saved Flow's edit door open the Flow page, using
the same canvas and ordered editor described above. A Flow need not be saved
to start a Team. Source or input edits immediately retire the earlier dry-run
token, and a late answer cannot enable Start for older bytes.

**Every time…** in the chosen Flow's Details, or **Run automatically…** in an Agent page's More menu, hands off to
Intake: the source, its fields, the Goal grouping and budget, saved to the
working tree and disarmed. *Saved. Commit this file before arming* is the
whole of what a save does — the existing Triggers section's own preview and
explicit **Arm**, bound to the committed bytes, are still what consents to
anything running unattended.

For an issue or a pull request the composer also offers **When someone asks
@harnessdesk**. Turning it on makes the Lead the only target: the other event
switches and *Continue an open Goal* step aside, the disabled ones saying why
in their `title`, and a **Who may ask** select sets `from`. With no Lead on
this desk the switch is disabled and says so. The row and the arming review
read "When you write @harnessdesk … on a pull request, hand it to Dex as a
request" — the Lead's name from Settings › Lead, "the Lead" before it is read —
with "you or a collaborator write" or "anyone writes" for the wider `from`, and
the review's **Who may ask** row says that only a first line starting with
@harnessdesk asks, and that an edit, a bot or the desk's own post never does.
A request reaches the Lead as its plan card, with *From: a request on …* on
the item. In the thread, the turn that opened the goal is a desk line rather
than a message of yours: *Request on pull request #12 from you*, linked to the
comment, with the asker's words quoted beneath it as plain text, never the
prompt the Lead was given. A goal any other trigger opened reads the same way
(*Checks failed on pull request #12*, the title quoted).

### The Teams page

**Teams**, in the left menu beside Agents, groups the desk's work into three
columns: **Needs you**, **Working**, and **Ready to wrap**. Each heading carries
its tone dot and count. Narrow panes stack the columns in that order.
The bar holds Teams and More; **All projects** and then **New Team** stand at the
right of the page's title, and **Search Teams** under it. Search and project scope apply to every column.
With no project folder open, New Team waits on one, and the empty page says
so in its own words and offers **Choose folder…** in New Team's place; the
Flows page, where **Start from a Flow** leads, offers the same button beside
its ask for a folder.

Each card shows the brief's first sentence, with the whole brief on hover;
the ask, current step and observed activity, or recorded outcome; the frozen
Run's path as completed, current and unreached segments; and its Seats' faces,
project and age. A Team without a Flow has no path. Unknown age stays a dash.
Attention cards show a concise status and one issue mark; the full reason
remains in its accessible description, hover text, search and the Team's
details. Task titles can use two lines; ordinary summaries are bounded.
Clicking a card or activating its named keyboard
button opens the Team and records its observed change as read. A small dot
marks a Team changed since it was last opened here.

A confirmed review that needs posting makes the Team **Needs you**. Pending
reads invent no state. Stopped work also needs the person; stopping, wrapping,
dependencies and unfinished follow-ups stay **Working**. Each attention card's
first sentence says what it wants and what opening the Team is for: a Run you
stopped offers running it again or wrapping it, with its unfinished tasks
counted. A Run that ended on an answer no step follows is tagged **Check
failed**, **Nothing changed** or **No next step**, and shows the same sentence its
Team's page does, whole. The Board gives the card it stopped on the same short
words. A task nobody is working on says why, in its agent's name. Quiet finished work
stays visible in **Ready to wrap**. **Wrapped · N** folds its retained receipts
below that column, without reading their Runs until opened. The project
filter uses the Teams' existing project data.

### The Agents page

**Agents** is the catalogue of reusable roles; **Flows** defines how roles
work together, and **Teams** follows the concrete work they are doing.
Search and **Agent origin** scope the role cards in **Project**, **Yours**,
and **Built in** precedence order. A card separates the role's name and
purpose from the runtime, model and earned seating or ceiling facts. It opens
that exact Agent's existing page. A failed or pending seat check stays
explicit; an unreadable definition stays inspectable with its full issue.

The line under the title ends by pointing at **Add a runtime**, a link that opens
Settings › Runtimes. A person looking here for another coding program to add
finds the page that adds one; an Agent is a role, and the program that runs it is
a runtime.

**Sources and precedence** folds full source paths and shadowed copies into
one place. It names the actual checkout read, including a linked worktree,
and never relabels retained records as coming from a newly selected folder.
Unfinished authoring saves keep their existing Resume and Discard actions.

### A Team's Work

Every Team destination shares one bar: its name and state, then Work, Tasks and
Chat, then the one thing that can be done in the view (Stop run…, New job,
Together or Split), then the tools. Findings and View stand over the board in
one low row. In a narrow window Stop run… is at the end of the Flow's heading and
New job at the end of the filter row; scrolled out of sight, each leaves its
mark in the bar. Together and Split are first in More.
Arrow keys move through these tabs. Work has no attention badge. Tasks counts
jobs; Chat counts pending replies and held messages. Its warning light pulses
while a request waits, stays static with reduced motion, and clears when resolved.

Work opens by default. With a Run it opens with that Run's frozen Flow, followed by a concise pending
request link and recent activity. Approvals and questions are answered in Chat
or the requesting conversation through the same request store. Team Chat names
the requester and offers Open conversation on the approval card. The choices
stay in place when focusing the card reveals their keyboard shortcuts. The composer
stays visible below the card and retains its draft and audience. The request is the last card in the scrolling Chat thread; its full actions
scroll with that thread while the composer keeps its own space. Queue timing
is one plain count line, without a tinted strip or duplicated working status. It has one vertical
scroll owner. The graph has a finite viewport and retains pan, zoom, step
selection and its accessible text alternative. **Full record** expands older
rounds inline. A selection outside the recent rounds reveals the full record.
It keeps the same Run stop, check retry, answer, wrap and recorded detail actions.
The Seat table stays in Details instead of repeating the Flow's agent cards.
A Team without a Run keeps its overview and attention actions on Work.
Historical Runs show their own recorded state, without the current Team's
attention summary. Human decisions remain marked in the graph and keep their
actual task and inspector actions. Run history and a wrapped Team's Receipt remain in More.

A findings wait raises **Needs you**. When the Run needs a decision, **Decide findings**
opens it from Work. The dialog shows each finding’s title, kind and file and what the reviewer wrote, with **Send back
to the writer** and **Not a problem**. The reason is optional. The Run continues after
the last choice when the next step is within the Run's allowance or is part
of a pass you requested. Other findings waits, including an
unreadable ledger, lead to Findings.
When the review rounds stop at their limit, or because they brought nothing new,
**Decide this run…** stands before **Run again…** on Work. It asks for a reason and
offers another round, a merge anyway or a drop, the same choices as in Findings.
A checkout that needs attention raises **Needs you** and shows how to continue.
Other evidence waits read **Waiting** with their recorded reason in the Run strip. A review waiting
to be posted keeps its own reason and Findings action, alongside any evidence
wait. The live line keeps pending release and trigger actions while these rows
are shown; routing ids stay out of the reason. Below 800px Seats become list rows.
Each description takes the row's full reading width below its name and controls. A question,
unread notice or new work brings a Seat out of that fold. The sidebar nests
its conversation under the same Team, even after its process has rested.
The selected Team and the Team owning the open Seat start expanded. Working
Seats show a spinner and their claimed card number; idle Seats leave the end
rail clear. Needs you and New or Failed take priority. The Team spins only
while collapsed, keeping one activity mark per working conversation.
A Team without a Run opens on Work and keeps its Seats in Details.
Use **Add to this turn** in a Seat's conversation to update it while it works.
Later cards for that role in the same Run show the accepted text under
**Added by the person** in Board and List views. Long additions are shortened,
and the cards keep the most recent additions that fit.
Each member row uses its custom name or compact role name. Generated duplicate
roles receive stable ordinals; the selected runtime mark identifies the agent.
A second line carries the model, with full identity and task available on hover.

**A member's model and time are what the desk recorded.** Each turn of a Seat
leaves the model and effort the agent did work on, in the agent's own words, and
the time it worked. Work, Details, the Run, a comparison, the
cards' attempt picker, the hover, the Seat record, the receipt, a paired phone,
a paired browser and `harnessdesk` all read that one record, so a member says
the same while it works, once its chat is put down, after a restart and after
the wrap. What an Agent or a Flow asked for is never said as what ran. A Seat
that ran on two models says the last and keeps the other: **Opus · High,
earlier Sonnet · High** — also where the agent moved to the other in the middle
of a turn, as when a model declines and the agent does the turn again on
another. What the first model wrote and the agent then took back is not its
work, and a sub-agent that moves does not move the member. The line that says
the move, and a refusal with no other model to go to, read as notices on the
turn, not as its answer, on the desk and on a paired phone, and no notice
setting hides them. A turn in which the agent did nothing, one that failed
at once or was stopped before anything came, names no model; one that did some work and then
failed or was stopped does. A model chosen in a chat shows once the agent has
done something on it, and an agent's automatic choice that names no model says
none.

The time is what **Worked for** counts in the chat, added up over the Seat's
turns, the running one included: a wait for an approval or an answer is in it,
and time without a connection is not.

Where nothing was recorded, less is said. A Seat that has done nothing yet, and
one kept by an earlier version, say **seated on …**, what was read back when it
was seated. A chat given a card is seated on what it has then, not on what an
earlier Seat of it had; where the desk cannot tell, only the agent is named. A
Seat kept by an earlier version has no time, and neither has one whose turn the
desk never saw end, after a crash. A paired phone is given the desk's own figure
for a member's time or none: none where the desk has none, and none past 64
turns.
A refusal remains visible beside the action it prevents. Composer option menus
use the same compact identity and one trailing setting value, then open that
member's existing option menu.

**Changes in a Team** is the range its Flow recorded, when it has one. Without
one it is a member's own Changes: what that member committed since it started,
what is not committed, and the History of its folder, with **Open review** as in
any chat. It follows the member whose conversation is open. When members work in
more than one folder, a list beside the tabs names the one on show with its
branch, and chooses another; on the Team's own pages it starts on the first
member with a checkout of its own. Members that share one folder have no list.
It is greyed only while no member has a folder. A task with commits on record
has **See changes** on its card, and its figure in the List's changes column is
the same press. It opens the commits those figures count, each under its own
name, as **Task #3** beside Changes and History, also after the member's folder
is gone; merges and pulls are in neither. A card recorded before the desk kept
those commits shows everything between its first and its last, and when
that differs from the card's figures it gives those, and says that other commits
may be among them. Opening a member
leaves the task for that member's changes, and a choice made in the list is
for the page it was made on.
A Team with a recorded Flow range keeps its own ways to a card's change.

Empty Board and Chat content keeps one quiet sentence in the reading column.
The Board toolbar keeps **New job**; an empty Goal also offers **Start with a team** there.
Board-only Chat marks its mode with a **Board-only** chip in the message box, whose title says agents cannot message each other. Chat’s Send to menu changes the mode, and its **Board-only** switch adds in its title that claims and signals continue. The person can always write there. No line stands above the box for it, in a split Chat or a plain one; refused messages are never queued for release.

Work has no count; Chat's count reflects actual pending replies and held
messages. Unchecked cards do not add to it. When done cards have no observed check,
one quiet line says **N cards finished without a check** and offers **Open Board**;
those cards keep their board column and the Team still offers **Wrap** when ready.
A card a review of its Team answers for is not one of them: the card says whose
review it was, and the line says **2 cards approved by Code reviewer**, with no
press, or **1 card not fully reviewed** when an approval does not cover all of
it and **1 card sent back, nobody on it** when a review refused it and nobody
holds the changes, beside the count of unchecked cards
([what each card says](multi-agent.md#what-a-finished-card-says-of-its-review)).

On a Team without a Flow, a commit its reviewer has not read takes that line's
place, and Wrap's. It says **Not reviewed yet**, with **Ask for the review**,
which asks in your name; a press that fails says why on the row. When a review
asked for changes and its writer was not told, it says **Implementer hasn’t heard
of the review yet**, with **Tell Implementer**. While the
reviewer is on it, or was asked and hears when its turn ends, the line is
**Code reviewer has the review** and offers no press. After the last review the
desk asks for by itself it says **Code reviewer still asks for changes**, and
Wrap is back beside it. The name is whoever holds the review, also when you gave
it to somebody else. **Open task** opens the card it is about. **Wrap…** in
the Team's menu is there throughout, and setting the review's card aside, or
marking it done, settles it too. On the Board a card the desk opened for one
member shows that member before it is taken.

What needs you can be answered from its row. A tool's request for approval
offers the runtime's own choices. The command and its working folder, files a
change would touch, or access it would open appear beside them; the answer is
the same as the approval in the chat, so whichever you answer first wins. A
question with one single choice offers its options; one needing a form leaves
to its conversation, and so does one that takes a typed answer, whose field
is on the card there while its choices still answer from the row. A step a Flow addressed to you offers the words its role
declares, a note the next step reads, and a sentence saying what each answer does before you give
it (a review step opens its attempt picker where you are). A refusal stays on
the row, beside the answer it refused.

### A Team's Run

Work's **Full record** expands the selected Run inline. The record reads oldest first:
the recorded start and brief, each round and its cards, the latest check
result, findings, and why the Run ended. A repeated role gets its own round.
Work in flight keeps its doing line; unknown durations and results stay unknown.
A finding's repair remains a claim until review accepts it; a damaged history
reads Unreadable with its reason, whatever state its records carry. A finding
on an attempt a comparison did not keep stays Open and reads **Not published**;
its detail names the revision the review selected for the next step.
Advisory findings on that attempt carry the same explanation; later reviews
of the kept attempt leave it in place. An open list or detail updates when
the route opens; a reason being typed in the detail stays in place.
A selected row takes the inspector's fill. Historical Runs, including those
started by triggers, are restored from the host and can be selected beside
the header, and an observed pull request opens from it.

A Team opened by a project trigger keeps **Run history** in More:
its recorded starts appear newest first, with their subject, state, reviewer
answers or findings, duration and start time. Search and state filters keep
their place when a row opens its timeline and the person returns to Runs.
The history bar keeps the Run's state beside the trigger's current consent; the source
label and pinned revision fold away before they take width from the Team name
and tools. A trigger being Off or Armed does not hide Needs you. The page
header shows today's Run count and the machine's dollar cap. **Pause every
trigger** applies to every trigger on this Mac, with its consequence stated
in view: it holds all work started by triggers, interrupting its turns and
checks. Resuming continues that work; interrupted checks wait to be run again.
Edit the trigger opens the project's declaration. Selecting a recorded Run opens its own record in Work.
The list follows the existing Goal grouping: it does not combine other Teams
opened by the same trigger.

The Team bar keeps Stop and Run history accessible. Work keeps the selected
Run's state, Flow, progress and elapsed time in Details; recorded start, budget,
source revision and cost remain in its record disclosure. Missing costs stay
explicit; an incomplete cost says partial. Standalone Run surfaces retain their
Timeline · Flow switch; the unified Team Work page shows the Flow directly.
The timeline and need card share a reading measure. In Team Work they start
at the same inset as the title, Flow and status. One continuous rail joins
Start, the brief, recorded rounds and End;
spacing separates steps. A ring centres on each title's first line: finished
steps and their incoming rail use full ink, active work spins, pending work
stays faint, and attention or failure carries its tone. An ended round with
unanswered or unavailable cards stays pending even when Stop closed the round
and released its claims. Reduced motion keeps the active ring still.
Known times and durations sit above the title, followed
by muted detail; unknown times are omitted. Cards, checks and findings are
quiet rows in the content column, with actions at the right. End selects its
recorded detail with a plain title. Narrow panes retain the reading inset.

A round with several cards lays them side by side, two or three across when
its column has room, and as a list beyond three or in a narrow column. Each
comparison check names its attempt. A recorded pick names the kept revision:
the kept attempt is lit, the others muted and marked **Not kept**;
their findings read **Not published** beside their unchanged lifecycle (for
example, **Open**). Run details lists the attempts with the same pick states.
An open blind round carries answered-of-asked progress in its title and one
line below its cards, **Blind until the round closes**. Blindness comes from
the host's enforced round policy, never a Seat's permission level.
A person's step remains a card in the story alongside the need card above;
the later rounds it holds back have faint rails. A single committed prose
document shows inline with its path, revision and byte size. Updated documents
read their complete content at that immutable revision; previews are bounded
to 128 KiB and never read the working file. A Run that makes a committed answer
instead of a pull request says so in its header and carries no earlier Run's
pull-request link.

The Team's Details rail opens **Run** and an occupied **Seats** section.
**Toggle rail** puts them away and brings them back. Run shows state, Flow and
progress, with elapsed time and less frequent facts in **Record details**.
Choosing an earlier Run shows its recorded result and seats. Progress counts a Flow
with a review loop the way its summary and the start dialog's **Review rounds,
at most** do: one write and its review are one round, and the person's card
after a review belongs to that round, so a Write and review Run reads **Round 1
of 3** until its second write starts. The Teams list names the same round. A
Flow with no loop back to the step that writes counts its own rounds. Unavailable costs remain
explicit. Selecting a timeline row opens its recorded detail and actions in a
Details inspector. Graph selection and the full record keep the corresponding
node and round selected, including steps the Run has not reached. There is no
separate Steps dock: Work's **Full record** opens the recorded rounds, while the
graph retains its accessible Steps and Rules alternative without extra tab stops.

The Run record, Work's summary and Findings summary show the Run's
publication once at each surface. A review row shows only its recorded round:
**Posted to #n**, **Waiting to post**, **Partly posted**, **Not confirmed**,
**Not posted** when posting is on for a bound pull request, or **This desk only**.
An absent round or one with no decision has no chip. The inspector keeps the
host's reason whole and offers **Copy review** and **Post to pull request**
only for a completed, recorded review with text to copy.
Posting is enabled only for the host's waiting item or stamped earlier-round
preview; earlier rounds require confirmation. A refusal stays visible, and
changed findings refresh the reads. Nothing posts without a press.

When a Run needs the person, one need card keeps its reason and at most two
existing next actions. On unified Work it follows the Flow and precedes Recent
activity, sharing the activity column's edges. Standalone Run views keep it
above Timeline or Flow. The End row stays selectable
without repeating that reason or its actions. Other ended Runs keep their
reason, time and next actions together in one End summary. Status and aggregate
publication stay in the Run header. Finished work offers **Wrap**;
an answer no rule follows offers **Run again…** and **Board**; a person or desk
stop offers **Run again…**. An interrupted check keeps **Review and run again…**
and its recorded reason. A spent budget names the limit and how many rounds
were used. An unrouted answer, stall or spent budget keeps the Run and Team
**Needs you**.

An answer no step follows is told in one plain sentence on the Team's page, the
Teams page and a paired phone:

- A check that failed: **The check failed:** and, in the window, one line of its
  output, cut to 120 characters. Failed means the command ran past its time, or
  did not exit 0 and answered `fail`, `failed` or the Flow's `otherwise` word; a
  command that exited 0 never failed. A command stopped for its time says that.
  Otherwise the line is the first a test runner marked as failed, else the first
  that reads as a failure, else the last one said. A marked line is never passed
  over for its words; other passing lines and bare headings are, and npm's own
  lines are used only when nothing else was said. With no line to quote it is
  **The check failed.**
- A step that writes, where a rule names its answer and passed it over because
  nothing was committed: **The writer said it was done but changed nothing.**
  (**One writer** where the step had several.) After a review that asked for
  changes or left findings open, it adds that the review's request is still open.
- Anything else, a check's own word under `exits` included: **The *Step* step
  answered “word”, and the Flow has no next step for that answer.**

Each is followed by what can be done: run again from the first step, or decide
the task on the Board. The Team's page shows what a check that did not exit 0
printed behind **Show output**, and says there when only the end was kept: the
desk keeps the last 4,000 characters, and the first line of a cut output is never
quoted. The host's own record, with its rule ids and card numbers, is behind
**Details**. **Run again…** starts the Flow from its first step: a check cannot
be run by itself once its Run has ended.

A paired phone, and the page of a paired browser, are sent nothing of what a
check printed: they say **The check failed. Its output is on the computer.** A
device that is not offered **Run again** is told that it goes on at the computer.
A Run that ended on a check's answer no step follows reads there as needing you,
never as ready or done.

**Run again…** reads the earlier Run’s saved Flow, inputs and brief into the
same start preview, with **Who does what** open to change through the same
runtime, model and effort lists as **New Team**, plus **This step’s own
choices** where the Flow's file offers any. **Automatic** there is the Flow's own
choice; where the earlier Run was saved with a different one, what Automatic
takes has not been checked yet and the row says so. Its progress
first names the saved Flow and inputs being read, then the fresh seat and
input check; Start keeps the current reason beside it until that check finishes.
**Start** creates a fresh Run on the same Team and records which Run it continues; both
stay in the chooser beside the Run’s name. This starts from the seed step.
A Seat of the earlier Run that still holds a card lets go of it first, so its
files are free for the new Run’s agents; its conversation is kept.
Work always shows the frozen Flow; **Flow file** in Details → Record details
opens the current catalogue copy. Check
commands in the Flow drawing, Steps list, Timeline and inspector shorten the
home folder to `~`; their hover titles keep the full command.

Each Seat has its own preference; changing one keeps the others and the
number of Seats. The preview shows checks in this Team’s retained checkout
and rechecks that checkout before Start. An earlier Run that a newer one
continues keeps its questions and any saved answer as history; answering
there cannot restart the earlier work. Preview and Start refuse another
successor from that earlier Run, even when its successor has ended. Continue
from the newer Run instead.

**Compare runs** opens from a continuation in Team Details or the Run inspector.
The two columns show the earlier Run and its successor. Changed inputs or seat
overrides are marked, and recorded check results retain the command and checkout
revision when available. Missing evidence is shown explicitly. Comparing two
existing Runs starts no work.

Standalone Run surfaces retain **Timeline** and **Flow** views. Both a Flow
view and Unified Work draw the frozen policy as a row of step cards, laid out at
the width there is and never shrunk: a step that does not fit starts the next
line, and there is nothing to pan or zoom. Steps cannot be moved or edited. The accessible
Steps and Rules list retains state and selection. Unified Work keeps that list
as its text alternative at every width; **Full record** exposes the round rows
in the same page scroll owner. Standalone Flow views show the list below the
drawing. The text alternative adds no invisible keyboard
stops. The file action in Details reads the Flow's current catalogue file in a
read-only dialog; the Run keeps the revision it started with.

A check that finished, or that the desk interrupted, can be run again from its
row or its inspector while the Run is running or stalled. It asks first and
shows the command exactly as it will run; the earlier result and its output are
kept, and every result the desk recorded is listed under the check, with its
output in the inspector. If the check preview expires or the check changes,
the same dialog refreshes the preview and asks you to confirm again.
A Run that has settled or stopped refuses, says so, and
points to starting a new Run, without a retry action that could never apply.
A wrapped Team also keeps its reason without a check retry action.

A card that has not finished offers **Abandon card…** in its inspector. The
question says first what the rule after the card's role will do: open the next
round, end the Run without a next step, wait for the round's other cards, or
nothing when the Run is not running; a claimed card names who holds it. A
person's step is answered there with the same controls as its task. If the
host reports that the card is missing, its explanation replaces the question
and its abandonment action. The question belongs to that Run and card, closes
when the card finishes, and offers **Stop the run instead** while the Run is running.

**Stop run…** appears in Work's action row and the Team's title actions. It works
while the Run is going on and while it waits for you (**Needs you**), because a
waiting Run still holds its Seats. A Run that has ended refuses it.
The question says first that the Run stops now and no further step starts,
then lists its open Seats: an Agent that can be interrupted stops now; one
that cannot stops when its current turn ends. Interruption is best effort;
if it fails, the turn finishes and nothing follows it. The note is optional
and limited to 4,096 characters. Cards, findings and recorded cost are kept,
and the timeline reads **Stopped by you**. A Run somebody else stopped names
them there, in the Teams list, in Details and at its end: **By an assistant** with the name
the assistant gave, **By the Lead** or **By the desk**, with their reason. A
stop of yours from elsewhere adds **From the command line** or **From a phone**.
A reason that only says who stopped it is left out, so that is said once. With no
other reason, Details and the line beside **Run again…** say it whole: **Stopped by you**.
On the Run's page that card under the Flow is where a stop is said: no line
above the Flow repeats it.
A claimed card in an ended Run
reads **Stopping** while its Seat finishes the current turn, then quiet
**Stopped**. Its time stops at the Run’s end, with no running clock; the
Work's current step and the card's inspector read the same state.
If the Run resumes, its live cards show Working and their clocks run again;
a later stop fixes their time at that stop.
**Abandon card…** still releases that card on the board without starting
another step. A cleanup failure stays with that
Run in the Team pane, with **Retry stop…**, even after you close the question
or leave and reopen the pane. The retry keeps your note and clears the failure
only when cleanup succeeds; a Run that already ended offers **Close**, rather
than **Keep running**.

**Stop this seat…** in a Seat's actions menu stops one Seat and leaves the
others' turns alone. After its question the host withdraws what the Seat asked, ends its
turn and closes it; an Agent that cannot be interrupted finishes its turn first.
The conversation is kept, and the Seat reads **Stopped**. If the Seat held an
unfinished card, no other Seat can take that card, so the Run waits for you and
its reason names the Seat and the card. The question says so beforehand.
**Remove from Team** is separate, and refuses a Seat that is inside a turn.

The Run is laid over that frozen Flow as it moves: completed steps have a filled
check and their recorded time; the route already taken is bold in the accent;
current work has a breathing ring, Working and its doing line below. A working
card names the file in that activity, or its kind when there is no file; the
blueprint keeps the permission line. Command steps carry a terminal mark, so a
check badge always means completion. Step headers use plain neutral kind marks; a single recorded Seat can supply its runtime glyph. Concurrent Seats keep the stacked-card shape and an accessible count; the Steps list retains their individual marks.
Unreached steps are dashed; a person waiting for an answer says Needs you in
the warning ring. Repeated steps and loops show their counts. Check counts read
the separate history of recorded results; Working says that a check is still
in flight. Unavailable or incomplete history leaves the count unknown. A baton follows the curve that
brought work to the current step, keeping its phase across live updates. Reduced
motion stops the baton and ring. The blueprint has no motion.

Selecting a step selects its rounds and rows in the Timeline. Selecting a
Timeline row selects its step on the Flow. The same live state and selection
are available through the accessible step list at every width, including the
live doing sentence. An answered person step clears Needs you; a wait for
evidence reads Waiting. Stopping closes rounds without finishing their cards:
those steps read Stopping while their retained turn is live, then Stopped,
freeze their time at the current Run ending, and carry
no completion badge, activity, glow or motion.

## Lead

A message the Lead sends into an ordinary chat uses the person's bubble shape
under `Sent by <name>`. A chat the Lead has written to shows `<name> is managing this chat.` with **Take over**. After take over it shows **You have
this chat.** with `Hand back to <name>`. Failed button actions show their reason inline. An invalid control record blocks Lead actions and offers **Reset chat control**, with confirmation before clearing all projects' holds and message verification keys. A temporary read failure shows a neutral notice with **Try again** only in chats with a control record, keeps Take over / Hand back visible, and retries once after a short delay. A repeated retryable record-read failure offers **Try again** as its primary action and confirmed **Reset chat control** as its secondary action, retains Take over / Hand back, and gets one automatic retry in that escalated state too. A successful read clears the notice; Reset clears all projects' holds and verified message labels. An unavailable selected project explains that its folder and access permissions must be restored; its warning also appears only in recorded chats. A Reset confirmation closes as soon as the record is no longer invalid. Lead dispatch stays blocked while its control state is unknown. Typing does not take over; only the
button does. While the person holds the chat, the host refuses Lead sends,
stops and queued delivery there, and removes the Lead's waiting messages.
Hand back sends no message and releases every project copy of that chat’s hold; a newer take-over still wins.

When the Lead automatically opens a chat on a named account, it checks that
account's remaining allowance before creating the chat. A cached window that
has already reset cannot by itself hold up the work.

The Lead runs on an agent that is signed in on this computer, and needs no key. The chip beside Send names that
agent and its model; its menu lists the desk's agents, one entry for all accounts of one agent, and choosing one takes
effect at the next message. An agent that can't be held to managing only is greyed out with **Can't be kept from
reading your files**: it can still work for the Lead. With nobody signed in, the composer's place holds a **Sign in to …**
button for each agent that can run it, and **Use an API key…**. A saved key keeps working as before.

When the agent that runs the Lead has used up its allowance, another vendor's agent takes over and the conversation
says so in one line; with none to take over, a notice says when it is back. A second account of the same agent never
takes over. Check it, I checked it, Not needed, Open and Stop are the desk's own, so they answer while nobody can run the
Lead. An agent that reaches for anything but the Lead's tools is stopped, and the notice says to choose another.

An agent works for the Lead while nobody is there only if the person switched that agent on. Somebody is there when a
window or a paired phone was touched in the last ten minutes, or a message of theirs is still being answered. The first time
the Lead has work under way it asks once, for the agent that runs it: **Let Codex work when you're away?**, with **Allow
Codex** and **Only when I write**. Without it, what is running finishes and notices still arrive; the Lead checks and starts
the next step when somebody is back. A chat that ran out of its allowance is then brought to the person when the allowance
is back, and does not go on by itself. So is one whose agent has another account signed in than the one that ran out, or
one the desk can't tell, whoever is there. To send it on with the new account, the person tells the Lead to go on, in
answer to a question that names the chat, or names it themselves; a message about something else does not. A turn that
went well in the chat, the person's own too, ends this. The desk offers no such switch for an agent whose adapter says
it may not be left alone, and shows **Only while you're here** in its place.

The Lead can start and follow chats in every open project at the same time. Each piece of work names its project, and
a project closed on the desk is out of its reach. When the person names an agent or a model for a task, the chat
starts on exactly that one; a name that fits nothing on this desk starts nothing, and the reply lists what there is.

**Finished work is read back line by line.** Before a chat starts, the Lead writes what the person asked for as up to
twelve short lines, and what would show each one: one of the project's checks, the files that changed, another agent's
opinion, or the person's own look. When the chat ends the desk finds out, and the card under the reply gives one row to
each line. The heading's aside counts them: *2 of 3 shown*.

| mark | reads | who says so |
|---|---|---|
| green check | Test passed · Files checked | the desk's own record, on the files as they are now |
| person | You checked it | the person |
| speech bubble | Beta: yes | another vendor's agent, under its name. An opinion, never a tick |
| red cross | Test failed · Other files changed | the desk's own record |
| question mark | Not shown · Changed since it was checked | nobody yet, or what was shown was true of an earlier version |
| grey check | Not needed | the person |

A line nothing shows carries **Check it**, **I checked it** and **Not needed**, and only the first such line's button is
filled. A line another agent said yes to carries them too, never filled. A check this computer has not run before shows its whole command first. The Lead can ask for a line to be
checked and can add lines; it can't write a mark, take one off or remove a line. Work nobody wrote lines for reads
**Not checked**, with **Ask Dex to check it**. No surface calls work simply done.

Lead is one ongoing conversation. Questions, explanations and clarifications receive ordinary replies; they do not require a plan. A simple task can run in one ordinary chat, using the desk's selected agent and saved session permissions. Lead can find, read, message and stop ordinary chats in its selected project. Their approvals remain with the person. Ordinary chats have their own session spend; the Lead allowance covers its replies and reviewed Flow runs. The limits popover explains that distinction.

While an ordinary reply is in flight the composer offers Stop reply. With no agreed plan and no followed pull request the thread then says **Dex was stopped.**, by the Lead's name, and not that a goal was. A chat the Lead directs, one it started or only wrote to, goes on: over the composer the page names it, with **Open** and **Stop**, and counts several behind a list that opens. A chat works while its own turn or its sub-agents run, and **Stop** reaches both; it is busy until the chat has left the notice, and free again when the stop is refused or the chat still works some seconds later. The notice stays when the person writes again, then reading "still running from before the stop", and goes when the last of those chats ends. A chat the person took over, one the Lead has written to since the stop, or one where somebody started a new turn, is not in it. The Lead's own check-backs wait for the person after a stop and read **Waits for you** in place of a time; when the person writes, resumes or approves, they go out together in one wake, and of several on the same work the latest stands for the others. Until then the desk does not send on a chat that lost its connection or hit a limit. It keeps the failure, and with the person back it continues the chat or asks, by the ordinary rule and with the whole wait and every try still there; a chat that has worked since, or was stopped, taken over or archived, is let be. A finished chat's files and approved checks are still looked at, and no other agent is asked until the person chooses **Check it**. A completed reply leaves no planning banner or invented goal. Formal reviewed work retains its plan and approval cards. A setup failure keeps the composer available and explains the needed change without Resume; a new message carries that failure back to Lead so it can adjust. Transient interruptions retain Resume. A delegated chat waiting for a provider reset remains working while the host tries at most two continues. Exhausted retries or a credit failure bring the existing structured ask: retry, move to an available agent, or stop. A chosen move retains the old chat and carries the original request and a bounded progress digest into the new one. Person-held chats stay untouched. Tracked ordinary chat state changes coalesce into a background check; results and decisions can return to the same Lead conversation, while unchanged work stays quiet.

After half an hour in which no window or phone was looked at, the next look shows a **While you were away** card when something finished, stopped or came to need the person in that span, a reminder fired, a note was kept in memory, or a setting was applied. When nothing did, there is no card, and the Lead, asked, says the same and names the span. A window counts as looked at only while the person touches it (for two minutes after) or brings it forward. **What happened?** is a top-bar tool on the Lead's page, shown once the thread has a message, and brings the last day's card into the thread in one click; it sits in the bar rather than in the rail, which a narrow window draws over the thread. While the desk reads, its icon turns to a spinner and its name to **Reading…**. The card and the recap list, each under its own heading, Needs you (the Lead's work and any Team or chat on the desk that came to need the person), Reminders, Stopped or stuck, Done (work and chats that finished), Kept in memory and Settings applied; each row opens what it names, a reminder the Lead's Work list at that reminder and a note or a setting its row in Settings › Lead. A scheduled morning summary also needs activity to report. It is on by default, at 7:30 AM; the desk makes the list itself, and the Lead adds words to it only while somebody is there or its agent may work without anybody. A recap opens whenever the person asks for one.

If a chat start or send loses its response after the effect may have begun, Lead waits with `lead-chat-effect-uncertain`. The notice says to inspect that chat on the desk and offers **Start new request**, using the existing person Stop action. Resume is unavailable. Sending before that acknowledgement returns specific feedback and leaves the draft intact. After successful Stop, the next separately typed person message starts a fresh logical goal; the original operation remains uncertain in the journal and is never replayed. Flow recovery, cleanup and allowance fences still apply.

Lead is off by default. Settings › Lead offers **Enable Lead**; the choice
applies immediately and persists, overriding the launch default
`HARNESSDESK_LEAD=1`. Turning it off stops Lead work and keeps history and
settings. Its child needs a runtime whose permission model blocks the network; the desktop app
carries one. Where no runtime passes the host's probe, Lead reports unavailable:
a banner explains the requirement and gives the probe's reason, the composer and
Send are disabled, and Restart is refused. Ordinary sessions and Settings
remain usable.

When the host enables Lead, its chosen name, Dex or Lex, opens the conversation
pane from the sidebar (hover title: Lead). Lead uses the same window shell,
top bar, thread, Items message renderer, empty-state layout and measured floating
composer as a session. Its name occupies the session title slot; the top bar
carries the rail toggle and the settings glyph, titled Lead settings, which opens
Settings › Lead. There is no body heading. A single LeadAvatar slot shows the chosen name's artwork and expression.
An empty conversation is one LeadGreeting: the face, "Hi, I'm Dex" (or Lex), and
"Tell me what you want done. I put your agents on it and tell you how it went."
Until its name is chosen it asks **Call me** Dex or Lex there, and after that at the head of the thread. Until settings arrive the name reads Lead, the disc is
empty and the greeting says "Hi there". With no folder open the host has no Lead
journal yet, so the page shows the name a journal starts with, Dex: the greeting
says the Lead works inside one project folder and offers **Open folder…**, the
dock shows no warning for it, and opening a folder reads the Lead again. When
its own project is not a folder open here any more (it was closed, or another
folder is at its path), the dock says "Dex's project folder needs to be opened
again on this computer." with **Open folder**, which opens that folder and stays
on the page. A phone says the same sentence without the button. While it stands
there is no Resume, a message that is sent stays in the box, and no model is
asked anything; once the folder is open a reply it interrupted goes on. The
composer says Message Dex… or Message Lex…; Enter sends, Shift+Enter adds a
line. A message sent while it works waits above the composer, as in a
conversation: it can be edited, moved, removed or sent now, and goes when the
Lead is done. Send now stops the reply under way first, and is off while an
agreed goal is at work. A Stop, a quit, a reply that ends without an answer, or
another agent or account under the Lead holds what waits, with the reason, until
**Continue** or **Send now**. So does a question of the Lead's; an answer typed
then goes first and lets the others follow. A phone or a
browser is still told to wait. The Lead remains a
host-owned thread, never a Session.

The Lead page has the session's right rail while there is work in hand, and no rail and no toggle otherwise. It is one
list of work in groups: **Needs you**, **Working**, **To check** and **Done**, each piece under its title with its project
and its agent's mark, and finished work with its count (*2 of 3 shown*). A plan in hand is one row of it: what it waits on, or
the step it is at. Its steps and its decision are in the conversation. The top bar says **1 needs you** when something waits on the person. Reminders stand
under the work. What the Lead costs, its limits and who works in which role are not in the rail: the limits are in
Settings › Lead, and spend is in Dashboard and Usage. Where the rail floats it is open by default too, like
the session rail; its toggle puts it away, and so do Escape and a press anywhere
outside it, as for the floating sidebar, so what it lay over answers the next
press. A press inside it, or a menu it opened, keeps it. Each Work row opens
what it stands for from its own body: a Team that needs the person, an item's
Team when it has one, else the item's latest chat; its actions menu answers for
itself. A question the Lead asked keeps its options live while the desk holds it
open and it is the newest, past anything the person says about something else;
Keep and Apply on a proposal each leave one line in the thread saying what was
kept or applied.

Decision details are assistant Markdown in journal order, without card borders,
inset rows, revision labels or internal identifiers. Plans show LeadPlanFlow, an ordered flow diagram of steps and responsible roles
ending in Approve to start, acceptance checks, the round allowance, any spending
limit, the folder, and the separate-approval boundary for publishing, merging and
deleting. Results show the checks, review, findings, and changes. Dashboard and
Usage show the spending figures.

A Lead reply links the Teams and chats it acted on, from the references the host
attached to it. A reply that carries none links, at most three, the Teams and
chats its words name, by the whole-word rule the phone uses
(`leadWorkNamedIn`), so the two surfaces link the same work. Finished
work shows its proof under the last reply that speaks of it, or at the end while
no reply has. Once it closes, proof no reply named stays under the last reply
written by then. What woke the Lead is not drawn in the thread: its menu lists
the last two under Recent activity. A wake is recorded only when the check found something: a
tool continuation, a desk change the look woke for, a chat change, or evidence
that arrived on its own. The minute tick, a prose notice and a Team change
that wakes nothing leave no row. The thread follows its
end while the reader is there, including when the browser moves the content down
itself; only scrolling up stops it.

A plan for recurring work carries a Repeats chip and a How it repeats block: its local timetable, that a slot is skipped while the previous run waits, and that an asleep desk makes one run when it wakes. The allowance is per run. Approve covers the stored contract for future runs; publishing, merging and deleting still ask on each run. A changed project, policy, seat, review independence or Flow source returns a plan card with the reason. Each run has its own result and acceptance. Plan and result Runs links open Settings › Lead, where each task's Runs view shows its next slot and last 12 runs with their times, states, reasons and rounds. Pause silently skips slots until Resume. Stop retains the history. Run once now requires an idle Lead, including any recorded desk call that is still finishing after a reply. Settings tasks without an approved contract still ask for a plan approval each time.

A host intervention on a worker stop shows one Second look entry with Said, Found and Did facts. A proven cleared issue or pull request can resume the existing run within its allowance; missing fresh check evidence can produce one steer asking the worker to show output. Such output remains advisory: required checks still need the person's own Run check action. Unchanged or unprovable claims reach the person as before.

With a spending limit set, known attributed spend at 80% shows one At 80% of the spending limit entry and the stop threshold. Raise limit… opens the shared Dialog with dollar and round fields and applies the person's increase directly. A raised dollar cap can produce a new warning on reaching its own 80%. Increasing a stopped goal's limits leaves it stopped. The Lead receives a desk message to finish only what the approved plan needs and list extra review asks in the result.

Second look and At 80% entries stay in the bounded read-only thread history when the next goal begins. Raise limit… is available only for the current goal before acceptance or decline, including while stopped. Scheduled origins show a short local run time rather than internal identifiers.

The shared ApprovalDialog docks the question and buttons above the composer.
Plans and widenings offer Approve and Decline; a result offers Open changes,
Decline, Accept and Accept and open PR. The fourth action sends accept-open-pr
through the same revision-bound decision. A worker request names its role and what it asks, with Yes once
and No when those choices are supported. An eligible request also offers Yes for
this goal: the person answers once and the host remembers that exact target for
this goal and approved contract. Saved approvals for this goal lists each target,
the number of later requests answered, and Revoke. Each used rule has one Desk
notice line, updated in place: “Allowed under your rule for this goal: <target> ·
N times”. It never consumes conversation history. A file rule’s row offers View
changes, opening its bounded retained history newest first in a shared
dialog titled Changes under this approval. The header counts retained answers and requests that need review separately. Counts remain exact when older diffs are dropped. Revoke applies to
the next request and keeps the row as read-only history with a Revoked chip and
its diff reader. Entering Following also retires every saved approval into
revoked history, so a later repair asks again. Accepted, declined, stopped and
fresh goals clear active rules and history. A changed contract clears them only
when no worker audit is unresolved; otherwise it retains revoked history and
the audit wait. The person can use these controls on a
paired phone with answer permission; Lead cannot create or revoke a rule.
Commands offer only Yes once and No, with additional grants shown in full. If an
automatic answer has no acknowledgement, its durable intent pauses automatic
work across restarts. A normal answer in flight shows no uncertainty. After an answer fails without acknowledgement or the host reopens its unresolved dispatch, the row and its unacknowledged diff entry show Needs review; that entry stays
available after Revoke without increasing the answered count. The person inspects the changes and revokes any still-active uncertain rule
before Resume is available. Following or a revised plan may already have
retired that rule; its uncertain entry remains openable and Resume is still
required. A proposal or plan approval never resolves this wait. If an older
checkpoint lost the rule key, its host notice retains the diff; an ordinary chat
message cannot review it. Explicit Resume retires that notice’s Needs review
state. An acknowledgement or proven non-delivery resolves a still-pending
dispatch; terminal decisions or a new goal end the wait.
Questions, stdin, publication, irreversible actions and changes to permissions,
allowances or branch ownership always ask separately. After an approving review, each required
check without counted evidence offers Run check with its whole command. That
person's run counts on the Team; a worker's own run stays advisory. Chat replies
answer neither request. These live actions are bound to the approved contract and
the current request or reviewed commit, and use the desk's existing approval and
check paths. Decision clicks still carry the seen revision and digest, share
one page-wide lock, expose pending state and refuse stale revisions. Decided
messages retain Approved, Declined or Accepted in the meta style; their controls
leave the dock. New entries follow until the person scrolls up.

Resume, renewal-blocked and refusal banners share the session's notice stack
with the decision dock, including its gap above the composer. A visible plan
decision needs no extra banner. When its plan is absent, a sentence explains the
needed decision without an action. Explicit navigation focuses
the approval dock; an arriving plan scrolls without taking composer focus. Expiry
re-offers the approved plan with only the earlier expiry time in its banner, once,
and a fresh approval requirement in the message. The host owns renewal; terminal threads
cannot renew. An accepted predecessor can seed the next step after its run settles;
an open acceptance can also seed it. A live running or stalled predecessor still
being reviewed waits for desk activity. A stopped run or a settled result that
wasn't accepted parks with `lead-predecessor-unavailable`. A binding or reviewed
revision that cannot be confirmed parks with `lead-predecessor-unverifiable`.
Both explain what happened and ask the person to message the chosen Lead name
to change the plan, or stop. Both offer Stop goal, or Stop and the Lead's name when
no goal is agreed, through ConfirmDialog, which names the same thing, explains that
files and worktrees are left as they are, and names a chat the Lead directs that
goes on working, or counts several. Every other active
goal phase has Stop in the composer's corner, with Send beside it when a message is typed. Stopping cancels only owned work. A finished goal, whether
accepted, declined or stopped, leaves the thread ready for a new one. Neither wait offers Resume; sending a message
continues with those instructions. A revised plan proposed in the refused-start
turn is retained for approval before the Lead parks.
Reads back off to 30 seconds, read once more, then wait for changes.

A request that could not be made, or failed, waits under its own cause, and the
notice is the host's sentence for it (`failure.detail`): no model key, a saved key
this computer can't read, a keychain that did not release the key (unlock the
computer and try again; Resume stays), a key the model service refused, a request it refused,
a conversation too long, a model service error, a rate limit the Lead gave up on
(with the wait the service asked for, when it named one), no connection, or no
answer in time. If a model service error, timeout or interruption leaves a request's cost unknown, the desk records its full estimate. The
three key causes offer **Open Lead settings** and no Resume, because Resume would
fail the same way; a message or a Resume sent while the desk has no key it can
read is refused at once, saying so. Every other cause keeps Resume. A wait for the key or
for the agent that runs the Lead (missing, stopped, signed out, out of allowance) is over
when the person has another one run it under **Runs on**: the page then reads **You changed
what runs Dex. Continue when you are ready.** with Resume, and the thread keeps what had
stopped it. Any other wait stands through that change, and an idle Lead says nothing. While a rate-limited
request waits to be sent again, the live line reads **Waiting 20 seconds for the
model service, then trying again**. Recent activity in the Lead's menu shows what woke it and how it responded. Nothing retries a
failed request on its own: each further try is the person's Resume or message.

The plan notice for a reviewer the desk can't confirm as independent says so in
those words, and says to restart HarnessDesk after adding an agent: the Lead reads
the desk's agents when it starts, and its instructions do not change while it runs.

Settings › Lead always opens its enable control. Once enabled, its first page is **Who runs your desk** (the name),
**Runs on** and **When it runs out**, **Work when I'm away** with one switch for each agent and one for each entry the person added of the same agent, **On its own** (what it may do
unasked, each Off, Just note it or Do it) and **Always allowed**. Four rows open the pages behind it: what it
remembers, repeating work, its instructions, and limits and permissions. The chosen name saves immediately and changes
no authority. Only the person can change who runs the Lead and who may work while they are away: the Lead can
neither do it nor propose it, and a phone can only read it. The API key group is there once a key is stored or
**Use an API key…** is chosen. A stored key written under another protection, or one an open keychain no longer has the key for, reads **Can't be read on this computer** on the Key
row, with **Enter again…**, never Configured, also while the Lead runs on an agent: it goes on
running there, and only while the key is what runs it does the row add that nothing is sent until
it is entered again. A key a locked keychain holds is not
called that, however often it is tried. A wait recorded as a locked keychain is shown as the unreadable key
once that is known. While a locked keychain keeps the conversation and settings from being read, this
page and the Lead's own page say so and still offer **Runs on** (with **Work when I'm away** here), which need
neither. Choosing an agent reads the Lead again at once; the saved key is left as it is, and can be chosen
again. The uncontrolled key input is emptied before its exclusive request,
including refusal; removing a key asks for confirmation. Changed authority groups
have a trailing Save. Tightening applies immediately; widening creates a decision
message and shows Waiting for your approval in the conversation with an Open
button that lands on that decision. Consent expiry remains a settings fact.
A comment that names the Lead is read by it only within a daily amount set earlier; this page no longer offers to set one.
Without it, such a comment waits in the conversation as a question for the person, and turning **Answer comments that name it** off stops that too.

The followed PR row opens its pull request and shows number, checks, review and
a branch-ownership chip. Your branch means automatic repairs are paused. Outside
pushes and rewritten branches have an ownership card with a short reason and
Reclaim branch. An explicit push card uses the reviewed result machinery. A
hand-back limit is a Needs-you wait with a reason in the conversation. Only an
active repair round says it is repairing; passive following says Following.
An automatic goal retains its linked From origin line.

The tracked PR shows its repository, branch and observed commit. Its check and
review rows show evidence for that commit. Up to eight failed checks are named
as soon as the host observes them, even if automatic repair is paused. View
checks opens the PR’s checks. A matching repair shows its round and opens the
responsible Team. A later outside push retires the old head’s evidence from
this view. The repair brief also carries the failed names for the worker.

An ended repair is judged against the current owned branch head. Green CI and
matching reviewed evidence can offer its result again; otherwise one Needs-you
wait explains a failed, withdrawn, abandoned or unverified repair. Missing CI
runs keep a published repair waiting. Turning following off before dispatch
withdraws that repair without spending its automatic repair allowance.

Settings › Lead › On its own has **Fix red checks on its pull requests** and **Answer review comments on its pull
requests**; each defaults on and saves independently to settings.follow.
Open a goal when is a read-only list of project declarations with opens.lead
true, using the arm preview's lead.summary. Each opens the project's returned
trigger-file path. This page neither edits nor arms declarations.

Settings › Lead › How Dex works with you holds three sections of the person's own words, each
versioned. A section's dialog lists its versions, newest first, each with
Restore but the one in force; while the person's words are in force, a last
**Shipped words** row restores the default, so even a first change can be
rolled back. A restore saves a new version. The same page lists
**Recent changes**, newest first: every mode change, every saved rule version
(a restore and a reset included) and every deadline, read again whenever the
desk says autonomy changed. A proposal card for a rule section shows the words
the section will hold against the words in force, as a diff, whether the Lead
added a line or wrote the whole section. These pages and the cards call the Lead
by its chosen name (Dex or Lex), as the phone does. A paired phone receives each
saved section's newest five versions with their words and the shipped words, so
it can show earlier wording and a diff; restoring stays at the desk.

Settings › Lead › Plugin steps is there whether or not the Lead is on, and
only when an installed plugin declares a step that waits for the person
([extending.md](extending.md#steps-that-wait-for-a-person)). A Project picker,
shown when the desk has opened more than one, chooses whose table it is; a
worktree's table is its repository's. Each row is one step, titled with the
plugin's sentence (its fields shown by name), with the plugin's name as a chip
and a Cannot be undone chip where that is so, and a mode menu of Off, Observe,
Ask and Act, the plugin's default marked (default). Act is greyed out for a
step that may not be allowed from now on, and Observe for a step that cannot be
undone; each greyed choice says why on hover. A mode the Lead proposed is the
row's second line ("Dex proposes Act.") with Apply and No beside the menu; it
changes nothing until Apply. A note under the table says Act's and Observe's
rules once.

A step set to Ask is a card in its conversation titled **Approve this step?**:
the plugin's sentence, each value the call filled in set in the code face so it
never reads as the plugin's words; every argument the call carries as a labelled
fact, in the order the sentence and the tool name them, nested values as compact
JSON and any past twelve under "+N more"; a value cut short, or folded onto one
line, has a Show the full value control under it that opens every character of
it in the code face, invisible ones written out as escapes; whether it can be undone and when no
answer becomes a no, with Allow once, Refuse and, where the step allows it, From
now on, whose line under it says it sets the project's row to Act. A
conversation whose project the desk cannot name gets a card with a line saying
so and no From now on. The card goes when the call that asked is gone — the
agent cancelled it, it timed out, or its turn ended — and the same step asked
again in that conversation reuses the card showing. A paired phone titles the
same card Approve a step and puts the facts under the sentence; it never offers
From now on, and a step with a value it would cut short says to review it on the
desk.

Settings › Lead › What Dex remembers says the Lead reads Core at the start of each conversation and searches Archive when it needs to. Its header holds Export (the notes as JSON) and Forget all, whose confirmation says it also empties the conversation copy the Lead searches and that the Lead's journal keeps its record. A switch, Keep the Lead's notes without asking, lets facts and lessons skip To review; an Add a note field adds the person's own note. To review lists waiting proposals with Keep, Edit and No; Core shows how much of its 6 KB is used, with a warning tone past 90%; Archive follows; each note offers Edit, Archive or Move to Core, and Forget, whose confirmation says what goes (the note, every saved version, passages that quote it) and what stays (the conversation it came from, the Lead's journal), since it cannot be undone, with a chip when the Lead wrote it or when the current plan cites it. History lists the last eight changes, and Undo on any change that can be undone. A Forget is its own row (You · 1 forgotten); a change whose words it took out keeps its counts under a Forgotten chip and can no longer be undone, so the list never reads only no change. When the desk could not hand the latest change to the Lead, an error banner at the top says the Lead still reads the version before it. In the Lead's thread, the same proposals sit under the reply they came with.

A phone start uses the selected runtime’s saved new-session choices after validating them against the current adapter. Replies use the ordinary turn queue while an agent is busy. If creation succeeds but the first message cannot be confirmed, the response retains the session id and a warning; the phone opens that conversation with the draft instead of starting another session on retry.

A write that waits on its approval is a proposal on both screens: the desk's
row reads **Wants to edit hi.txt** (or *create*) with no line counts, and the
phone's step says the same, its fold summary says *wants to change 1 file*,
and neither shows the turn's changed-files card until the change has landed.
After Allow it reads **Edited hi.txt** with its counts.

Queued phone replies are acknowledged as waiting. If Stop or a failed turn pauses the queue, further phone replies refuse before enqueueing and keep their drafts, with an instruction to continue on the desk. Stop reports any replies still waiting. Model and profile selectors resolve before dependent saved choices and recommendations.


### Conversation servers

Details › Servers and an empty Browser pane offer the conversation agent’s running server tasks. Each shows its command; printed loopback URLs open in that conversation’s Browser pane and can be copied. Stop is offered only when the runtime says the task is stoppable. Servers are never discovered by scanning the machine or other processes in the folder.

If the sandbox prevents listening on a port, the first start shows the command and asks to run servers outside the sandbox. **Allow once** starts that one, and the next asks again. **Allow for this conversation** applies to future server starts until you archive or delete the conversation. **Refuse** leaves the server stopped and lets you decide again next time.
The request goes away when every call waiting to start that server has ended.

### Saved project run command

Pressing **Run** or **Install and run** in the Browser starts that command outside the sandbox, in a terminal beside the page. The press applies to that launch. If permission to listen is refused, the Browser shows the reason and offers the terminal output when available.

Project settings › Commands saves one run command on this computer, shared by the project’s worktrees. While none is saved, `workspace/commands/read` also returns `suggestedRun`, read from the project's package.json and lockfile and never run; the empty Browser pane offers it. For a checkout with declared dependencies and no finished install (nothing in `node_modules` that a finished install leaves: its `.bin` folder, or `.package-lock.json`, `.modules.yaml` or `.yarn-state.yml`; nor a `.pnp.cjs`) it also returns `installFirst`, the same install `suggestedSetup` would offer, which the empty Browser pane runs before the run command on the one press. Details › Run command starts that saved command in the conversation’s checkout without an agent turn. Output appears in the existing terminal; Stop command retains the output, and Run again repeats it. Save never runs a command. The host runs saved text through its platform’s terminal shell, including the Windows command processor.


### Worktree setup

Details › Worktree setup offers the project’s saved setup command for a new or existing worktree. Run setup is an explicit action: on an armed draft it makes the checkout now and runs in the sandboxed terminal before the first agent turn. Nothing runs on save or creation. With no command saved, the card is one line, **None saved**, that opens to say what setup is for. Where the
project's manifest and lockfiles imply one (`pnpm install`, `npm ci`, `yarn
install`, `bun install`, `uv sync` and the like), **Use `npm ci`** saves it as
the project's setup command, as project settings › Commands would, without
running it, and leaves the saved run command alone; **Other…** opens that
page. The host reads the project root only, follows a symlinked lockfile only
while it stays inside the root, and offers a command only when the manifests
agree: a `packageManager` field against another manager's lockfile, or two
managers' lockfiles, earn none, and a `package.json` with no lockfile earns
`npm install` only when it declares dependencies. With nothing implied, Save setup
command opens it. Once saved, Run setup works on a worktree that already
exists too, so one created without its packages can be set up on demand. Setup uses the same host-selected command shell as Run, including on Windows. Setup output, Stop command and Run again use the existing terminal.

A worktree made for a New session draft, by Run setup or by a Send whose agent
did not start, stays with that draft: with the words in the project's message
box, after another chat, another project's New session, a reload or a restart.
New session shows it again, and Send starts the chat in it. From the press of
Send it is that message's alone, so a draft typed while the agent starts gets a
worktree of its own; if the message comes back, so does the worktree, and a
chat that **Stop** takes away again does not count against it. It belongs to the
window that made it. Another window leaves it alone while that one is there, and
takes it up only once that one has closed. After HarnessDesk restarts, a window
it has not heard from is given ten minutes first, since it may be on another
computer or asleep; a Send does not wait for that, and makes a new worktree. A
duplicated tab is a window of its own and does not share the first one's.

Send makes a new worktree when another project, agent, starting branch or
commit, or place was chosen since, or when the old one cannot be used as it was
left: a commit, a chat of its own, a file that neither Git nor the setup wrote,
a folder that cannot be read, or anything at work in it besides the setup
command. A Send never runs the setup command in the new one. The old one is then
removed with its branch if it holds only packages and build output; otherwise it
stays, and one notice says where it is and why. A terminal at its prompt there
closes only with a folder that goes. The same happens when the draft is thrown
away: its words erased and the page left, or its message discarded from the
Inbox. A draft that never had words keeps its worktree for the next visit. A
file the setup wrote, such as a copied `.env`, does not stop the draft using the
worktree, but is never removed automatically.

### Projects with several repositories

A folder that holds several git repositories side by side, a `web` and an `api`
say, can be one project. Nothing is guessed: the repositories are the ones the
person says make up the project.

- **The first time it opens.** A dialog says **N repositories found**, with a
  row for each repository, its branch and a switch, all on. **Open project**
  links the ones left on and **Not now** links none; both are answers, and
  neither asks again. Escape or a click outside puts the question away without
  answering, so the folder is asked about the next time it is opened, though
  not again while it stays open. A folder that is itself a repository, or has
  fewer than two inside it, is not asked about.
- **In the sidebar.** A project that links more than one repository shows how
  many in a chip after its name. The count is read from what was saved, so
  listing the projects searches no folder.
- **On the project page.** **Repositories** lists the linked ones in order,
  each with its path, arrows to move it and **Remove**; a repository the folder
  holds that is not linked is listed after them, marked **Not linked**, with
  **Add**, and **Add repository…** chooses another folder, which is linked
  without being opened as a workspace.
  A folder that is not a git repository is refused with the reason. So is a
  repository that holds the project's own folder, a home folder kept under
  version control say, which would give every conversation all of it. A
  project links at most 64.
- **In Changes.** A conversation working in the project's own folder sees one
  group for each linked repository, in that order: its name, branch, how many
  files changed and how far it is from its upstream on the heading's own line,
  and **Commit…** for that repository alone. A repository with nothing
  changed starts folded, and so does every one past the eighth with changes.
  What the conversation committed since it started is listed in the group of
  the repository it works in, and in no other, because its start is a commit
  of that repository alone. A conversation working in a worktree, or a Changes
  view History pointed at one checkout, stays one list.
- **Commit all…** sits above the groups. It asks for one message and commits
  every repository that had changes when its dialog opened, one after another,
  each as its own commit. A repository with files in conflict is not
  committed, and neither is one with a merge, cherry-pick or revert waiting
  for its commit, whatever files it lists: that commit has a message of its
  own, which one shared message would replace, so it is left for the
  repository's own **Commit…** and the reason says so. One that git refuses is
  reported and the rest go on. The dialog then lists each as **Committed** or
  **Not committed**. There is no undoing it from here: each commit is undone in
  its own repository.
- **In a conversation.** On agents that accept extra folders, a conversation
  started or opened again in the project is given the linked repositories to
  read and change, as well as its own folder. Removing a link takes it back the
  next time the conversation is opened, and a folder the person added themselves
  is left. An agent that takes no extra folders works in the project's own
  folder, as it always did ([why](decisions.md#a-conversation-in-a-project-carries-its-linked-repositories-and-the-host-takes-back-only-what-it-gave--2026-12-08)).
