# This computer's apps on your phone

A paired phone can show one app from this computer and operate it by touch. The
app is not a shrunken picture of the desktop: the desk reshapes the app's window
to the phone's screen, so a web page lays itself out as it would on a phone, a
terminal wraps at the phone's width, and a finger acts where it lands.

It is **off** until the person turns it on at the desk, and a phone can use it
only after the person grants that phone **Use apps** at the desk.

The use it is built for first: **signing in from the phone.** Away from the
desk, the person opens Chrome on the desk from the phone and signs in — to
finish an agent's sign-in, or a site's, before the desk can use it. The browser
runs on the desk, so a sign-in that ends at a `localhost` address on the desk
reaches the program waiting there, exactly as if the person were sitting at it.

## What the person sees

On the phone, **Computer** lists the open windows on the desk, grouped by app,
and **Open** lists the desk's apps and takes a link. The window list is what
`screen/windows` read at that moment: the windows on screen in the current
Space, at least 100 points a side, of an app that is not never-allowed. A
minimised window, one on another Space or full-screen Space, and the windows of
a hidden app are not listed, and an app running with no window (TextEdit after
its last document closed) has nothing to list; **Open** reaches it. An app's
Open or Save panel standing as a window of its own is not listed either: it is
a browser of the person's folders, not a window of the app's work (see **Open
and Save panels** below). No window
change is published (see `screenState` below), so a phone that shows the list
reads `screen/windows` again to follow it. Tapping a window opens it
full screen; opening an app or a link starts that app on the desk (a link in the
desk's default browser) and shows its first window. On the desk, the window
changes shape to the phone's (top-left corner kept, nudged onto its display if
it would hang off) and comes to the front, and every display shows
**“Jane’s iPhone is using your computer · Esc to stop”** (the phone's own name). When the phone stops,
the window goes back to the frame it had, unless the person moved or resized it
at the desk meanwhile.

When the app opens another window of its own and makes it the one in front — a
sign-in pop-up, a new browser window, a dialog — the phone follows it, and goes
back to the window before it when that one closes. The session ends only when
the app has no window left.

Switching to another app on the phone — a password manager, Messages for a code
— pauses the picture; it does not stop. The phone's keyboard offers AutoFill
(user name, password, one-time code) and a Paste key. Coming back within five
minutes picks up where it was; after five minutes away the desk ends the
session. All that time the phone still holds the computer: the desk's indicator
stays up, an agent that asks for the computer is told it is busy, and Esc at the
desk, or **Stop** in Settings › Mobile, ends the session at once.

While a phone holds the session the desk's pointer is the phone's: a tap moves
the real pointer to the point and clicks there, as a mouse would, so every app
answers it. The desk's own pointer is never in the picture: in direct touch the
finger is the pointer, and in trackpad mode the phone draws its pointer itself,
at once, where the desk's real one is going. Touch is direct by default — a
finger acts where it lands — and **Trackpad**, on the keys row, turns the glass
into a trackpad for small targets.

| On the phone | Does on the desk |
| --- | --- |
| Tap | Click there (two quick taps: double click, three: triple). A ring marks the tap at once, before the picture changes |
| Drag one finger | Scroll the content under it, with the finger; after the lift it coasts and slows as a phone's own lists do, and the next touch stops it |
| Hold, then move | Press and drag (select text, move a slider or a window part) |
| Hold and lift | Right click |
| Two-finger tap | Right click |
| Pinch | Zoom the *picture* on the phone (up to 4×); the window is unchanged |
| Two-finger drag | Pan a zoomed picture; nothing goes to the desk for it |
| Keyboard button | The phone's own keyboard types into the focused field, input methods, dictation and AutoFill included |
| A tap on a text field | The phone's keyboard comes up by itself, once, when the desk reports that a text field took the keyboard after the person's own input, with the password keyboard for a field that hides its text; it goes down when no field has the keyboard any more. A field that only moved (the page scrolled) or handed the keyboard to another field does not raise it again, a field that already had the keyboard when the window opened does not raise it, and a keyboard the person put down stays down until they tap the field again. The picture is not shrunk: it moves up just far enough to keep the field (in a document, the line that was touched) above the keyboard, and back when the keyboard goes |
| Paste key | Types the phone's clipboard into the focused field |
| Keys row | Esc, Tab, ⌘ ⌥ ⌃ ⇧ (latched for the next key), arrows, Return, Delete, then the phone's shortcuts, one tap each (below) |
| **Trackpad** | Touches move the pointer instead of acting where they land (table below); it stays on for the next window |
| **Aa** | Text size: the window is refitted at 75 %, 100 %, 125 %, 150 % or 200 % |
| Turning the phone | The window is refitted to the new shape |
| Back | The same as Stop: the session ends and the window goes back |

The keys row ends with shortcuts, each a whole combination in one tap: to
start, ⌘L, ⌘R, ⌘Z, ⌘A, ⌘C and ⌘V — the address bar, reload, undo, select all,
and copy and paste on the computer, for signing in and quick fixes. A shortcut
goes as one `key` input with its modifiers and any latched on the row, which is
what a latched ⌘ and a typed letter already send in two, so the desk needs
nothing new for it. **Shortcuts**, in the row's settings menu, reorders and
removes them, adds up to ten from a fixed list that stays inside the app (redo,
cut, find and find next, save, new and reopened tab, close, new window, open,
zoom in, out and back to actual size, back, forward and the app's Settings), and
**Restore defaults** puts the six back. The phone keeps the list, the same for
every computer. What would leave the one app on the phone is never offered: ⌘Tab
and ⌘\` (switch away), ⌘H, ⌥⌘H and ⌘M (hide the window), ⌘Q (quit), ⌃⌘F (full
screen over the fit), and the computer's own ⌘Space, ⌃⌘Q, ⇧⌘3, ⇧⌘4, ⇧⌘5 and
⌥⌘Esc, which, sent to the app alone as every key is, would not do what they
say. The phone checks the combination it is about to send, not only the list:
a latch that makes one of these with a shortcut or a typed letter (⌃ with ⌘F,
⌘ with Q) sends nothing, and the line over the picture says why ("⌘Q would quit
the app, so it isn't sent."). ⌘W is offered but not a default: in the app's
last window it ends the session in one tap.

The bar's second line carries a quiet chip after the window's name while the
picture runs: how the phone reaches the computer, the frames a second it shows
and the round trip, **Local network · 24 fps · 18 ms**, or **Via relay · …**
through the account. The phone measures all of it. The path is its own link's
route, the one the stream's frame rate follows; the frames are those it drew
in the last second, so a still window shows 0, since nothing is sent then; the
round trip is the time from each `screen/stats` it sends anyway, at least four
a second, to the desk's answer: the median of the last three, or longer while
an answer is overdue, so a link that stops answering climbs instead of keeping
its last good number. A call that fails is no answer: it goes on counting as
overdue until a later one is answered, so a link that fails fast climbs too. No call is added for it. It is read once a second, in the
faintest ink, and takes the warning tone from 300 ms, where a tap's effect comes
back a third of a second late (the local network answers in tens of
milliseconds, the relay in one or two hundred), until it is back under 200 ms.
The frame rate never warns on its own, since a still window rightly shows none.
A narrow bar shortens it (**Local · 24 fps · 18 ms**, then **Local · 18 ms**)
before it cuts the window's name; it never takes a line of its own, so the
picture keeps its height. A second line that tells the person what to do
(Trackpad, zoom, Retry fit) keeps the line to itself.

In **Trackpad** mode a ring on the picture marks where the phone has put the
pointer, ahead of the pointer the picture carries:

| On the phone, Trackpad on | Does on the desk |
| --- | --- |
| Drag one finger | Moves the pointer by the finger's travel: a slow move goes less far than the finger (0.6×) for small targets, a quick one up to three times as far. On a zoomed picture the same travel moves it less far, and the picture follows the pointer |
| Tap | Click where the pointer is (two quick taps: double click) |
| Tap, then touch again near it and move | Press and drag from the pointer; lifting lets go. The second touch lands within the computer's double-click time and 44 points of the tap; a swipe begun elsewhere only moves the pointer |
| Two-finger drag | Scroll at the pointer, with the fingers; it coasts after the lift |
| Two-finger tap | Right click where the pointer is |
| Pinch | Zoom the picture, as before |

When the desk does not take an input, the phone says so in one line over the
keys row for three seconds, and the session goes on: **Something else is in
front of that on the computer.** (`covered`), **That app would not come to
the front on this computer. Switch to it there.** (`cannotRaise`), **Someone is using the
computer.** (`inUse`: the person there moved the mouse), **The computer is locked.**,
**That window has closed.**, **The computer didn't answer. It may be out of
reach.** A tap, a press, a key or text the desk has not answered within a
second and a half shows **The computer hasn't answered that yet.** until it
does. A scroll still coasting stops at a refusal, and the next touch may coast
again. The phone sends at most 200 events a second, under the desk's 240, so
events that bunch up on the way do not pass the cap; when the desk does answer
that there was too much input at once the phone says **That was too fast for
the computer. Try again.** A refusal that means the session is over (`screenOff`, the tier taken
away) ends it as before. For `noStream` the phone stops sending and waits up
to two seconds for the desk's `ended` event first: the desk forgets the stream
at once and publishes the event when the window is back, so the reason shown
is the desk's (**Stopped at the computer.**) and not only that it ended.

The phone keeps the last picture while the screen is still; nothing is sent then.

When the phone cannot use the desk's apps, **Use apps** says why and where it
is changed, from `screen/state`: the desk's switch is off (Settings › Mobile on
the computer), this phone is not allowed (its own **Use apps** switch further
down the same page), macOS is older than 14, a grant is missing (named, in
System Settings › Privacy & Security on the computer), or the screen is locked.
When both switches are off, it names both, in the order they are turned on.
Only a state the phone could not read at all says the computer is unreachable,
and the phone reads it again whenever its link to the desk comes back. Whenever
the desk's switch, a system grant, the lock or the macOS check changes, or a
phone's own `screen` tier (`phone/device/update`), the desk publishes a bare
`{v: 1}` on the read-tier topic `screenState` (a session or window change alone
publishes nothing),
so a phone that does not hold `screen` yet still hears that something changed; it
carries no state, and the phone reads `screen/state` at once. As a fallback, while
**Use apps** is open on a reason, the phone reads `screen/state` again after 3,
then 10, then every 30 seconds. Only that page watches, one watch at a time, and
it stops while the link is down and for a reason the desk cannot fix while the
page is open (an older macOS, a missing grant, a locked screen). "Not allowed for
this phone" is never such a reason, even when the desk also reports a missing
grant: the desk can change it.

Turning on **Use this computer's apps from a phone** never turns on **Use apps
for this phone**, even with only one phone paired: a phone that sees and drives
the screen is an explicit choice, phone by phone. The other way round is one
act: a phone's own **Use apps** switch works while the computer's switch is
off, and turning it on turns the computer's switch on first, then allows that
phone. The note above the phones says so (**Also turns on using this
computer's apps from a phone**), and the phone is still the one named. That
act allows only that phone: any other phone still allowed from before the
switch went off loses Use apps in the same act, and the note then adds **for
that phone only**.

Removing the last paired phone — at the desk, or with Disconnect on the phone —
turns the switch off, so it is never left on with nothing to use it. The Remove
confirmation at the desk says so when it is the last phone, and afterwards the
switch's line reads **Turned off when the last phone was removed** (`screen/state`
carries `offWithLastPhone`, held in memory until the switch is set or a phone
pairs), so the switch is never found off with no word why. Turned on
again before any phone is paired, it stays on, and its line says so: no phone is
paired, so none can use this computer's apps. On the phone, Settings › Computer opens the paired
computer's details (name, status, when it was last heard from, Disconnect), and
**Connect a computer** is its own row.

The phone's project list (New session) leaves out a worktree whose project is
also open, so the project is offered once, under its own name.

## Why it is part of the desk, not a plugin

A plugin was considered and rejected. Four facts decide it:

1. **The consumer is the person, not an agent.** Plugins contribute tools,
   hooks, chips and panels to agents' conversations. Nothing here is offered to
   an agent; the phone is the only caller.
2. **A plugin cannot reach the phone.** What a phone may call is the desk's
   `PHONE_POLICY`, decided by the host, and its transport is the host's
   end-to-end-encrypted session. A plugin's interface is data (`ctx.ui` blocks),
   which cannot carry a video stream.
3. **Screen capture and input injection of any app are primitives.** Plugins get
   capabilities that consult the permission gate at the point of use (rule 6).
   Handing a plugin "stream any window and inject input" would create the very
   primitive the model exists to withhold.
4. **It shares everything with computer use.** The native helper and its macOS
   grants (Screen Recording, Accessibility), the never-allowed app list, the
   one-owner lease and the Esc indicator already live in the host. A second
   holder of those would be a second, weaker copy.

So the capability lives in `packages/cordis-host` (the native helper and its
driver), the policy and sessions in `packages/server`, the encrypted media lane in
`packages/phone-link`, and the person's switch in Settings › Mobile. An agent-facing
plugin can be layered on later (for example "show the app the agent is using on
my phone") by calling the same host service; it would not own any of it.

## How it works

```
phone                                   desk host                                   native helper (per phone session)
─────                                   ─────────                                   ───────────────────────────────
screen/windows · screen/apps ─ e2ee JSON ─► PhoneScreen ─► ScreenStreams ─ stdin NDJSON ─► windows · apps
screen/start {window | open, viewport} ──►  lease + settings + policy  ─────────────────► (open) · fit (AX) · raise · capture (SCK) · encode (VT)
picture ◄──── e2ee kind 0x02 frames ────── media lane (credit-gated) ◄── stdout records ── H.264 access units
screen/input {events} ──────────────────► mapped, bounded ────────────────────────────► CGEvent at window points
screen/stats {seq} ─────────────────────► flow control: credit, bitrate
screen/stop ────────────────────────────► release lease ──────────────────────────────► restore frame · exit
```

0. **Open** (only for an `open` target). A link opens in the app named, or in
   the desk's default browser; an app alone is launched, or reopened if it is
   running. The open itself never brings the app in front (`activates` is off),
   so an app started from the phone cannot come up over a password manager or a
   security prompt before anything has said no. The helper reads what a raise
   of the app would be refused for (the rule in step 6) before it launches
   anything, and the open goes ahead either way; the window is raised
   afterwards, in step 2, only where that refusal allows. An app that raises
   itself as it starts is not something the helper can stop. The helper waits
   up to ten seconds for the app's first normal window and then
   carries on with that window as if the phone had picked it. An app whose
   only window is its Open panel (TextEdit with no document open) is asked for
   an empty document instead: the helper presses the app's plain New command
   once and takes the window that makes. An app with no such command is not
   shown; the start is refused with `fileChoice`. The desk never starts a
   session on a file panel; one the person opens later is followed (step 6).
1. **Fit.** The phone sends its picture pane in points and a text scale. The
   window's target size in desk points is `round(pane ÷ textScale)`, clamped to
   the visible frame of the display the window is on. The helper sets position
   then size through Accessibility (one-second messaging timeout per element),
   reads the frame back (apps enforce minimums and grids) and nudges it inside the
   visible frame. A full-screen window is not fitted: it streams as it is, and
   the phone says so. Each fit reaches the host as a `fit` event (the frame
   before the session's first fit, and the frame asked for), and the window does
   not move until the host has written it to `<home>/phone-screen/fits.json` and
   said so (`recorded`). A window the host could not record is not fitted: it
   streams as it is, and the start answers `fitted: false`. Beside `fitted:
   false` comes `fitReason`: `minimumSize` when the app stayed larger than asked
   (it will not go as small as the pane, and asking again cannot help) —
   the window is then given the pane's aspect at the side it would not go
   below, capped by the display's visible frame, so the picture fills the pane
   and is only scaled down rather than a short strip (Chrome's 500-point
   minimum width on a 390 × 700 pane is 500 × 897, not 500 × 439);
   `fixedSize` when the window cannot be resized at all and has not the pane's
   shape (a fixed-size window within 8 % of the pane's aspect, a calculator on
   a phone held upright, answers `fitted: true` and is not moved); `fullScreen`;
   or `refused` for anything else. A phone offers to retry the fit only for
   `refused`. A helper whose host
   goes away restores its windows itself before exiting, and a host restores
   what a crashed helper left, then and on its next start.

   One move is recorded after it happens: when macOS gives the window a frame
   other than the one asked for, or the nudge moves it, the second `fit` naming
   the frame it took is written after the move. If both the helper and the host
   end between that move and that save, the file knows only the frame asked
   for, and the window, which is not at it, stays phone-sized. Every other move
   is on disk first. A record for a window that never moved (its save finished
   after the helper gave up waiting) is harmless: restore finds the window at
   none of its frames and leaves it, and the session's end clears it.

   While the helper waits for a record, the commands behind it wait too: input,
   `viewport`, and the stream following a window. Each wait lasts at most five
   seconds; a nudged window waits twice.
2. **Raise.** Unless the rule in step 6 refuses it, the app is activated and the
   window raised and made key, so it is painting and receives input. (A covered
   window can stop painting.) The helper reads the window list back rather than
   trusting the request: since macOS 14 cooperative activation lets the system
   ignore a background process's `activate` and the Accessibility frontmost
   flag without a word. When the window is not in front after 300 ms, the app
   is opened again through Launch Services with `activates` (honoured from any
   process, whatever is in front; an app with a window open gets a reopen,
   which opens nothing new), the window is raised again and read again for up
   to 600 ms. The refusal is read afresh before each step that asks for the
   front (the first request, the reopen, and the request after it), not once at
   the start, because a password prompt can come up during the waits: a step it
   refuses is not taken, nor the ones after it, and the next press or key says
   `covered`. A start whose window still is not in front streams anyway; input
   decides what happens next (step 6).
3. **Capture.** ScreenCaptureKit on the window's display, including every
   on-screen window owned by the app's process, cropped to the window's frame.
   The app's own menus, pop-ups and sheets therefore show; other apps' windows
   never do. ScreenCaptureKit names an app by its bundle, so the windows of
   another running copy of the same app (a second browser profile, a second
   instance) are excepted by name, at the start and, on the session's watch,
   as they open. The desk's pointer is not in the picture (the phone draws its
   own in trackpad mode, a video frame sooner than the desk's would arrive).
   Output size is the window's pixels, never larger than the phone pane's
   pixels. A phone that zoomed names the part it shows (`screen/viewport`'s
   `region`, a share of the window from 0 to 1 from its top-left corner, the
   same space as input points, each side at least 0.01): the capture is cropped to that part and taken
   at up to the display's own pixels, so a zoomed picture is sharp rather than
   an enlargement of the pane-sized whole. Input stays in the whole window's
   terms either way, and a window followed to is shown whole.
4. **Encode.** VideoToolbox H.264, real time, no reordering, a keyframe on
   demand and at least every ten seconds. Parameter sets travel in front of
   every keyframe.
5. **Send.** The host seals each access unit in the phone's existing
   end-to-end session as plaintext kind `0x02` and hands it to the transport
   (local network or the account relay, which sees only ciphertext). Frames are
   dropped **before encoding** when the link is behind: the helper encodes only
   while it holds credit, and keeps just the newest captured image meanwhile, so
   the picture is never more than one frame stale and no reference frame is
   ever lost.
6. **Input.** Phone events carry picture-normalised coordinates (0–1); the
   helper maps them onto the window frame it last captured. A point outside the
   window is refused, never sent to the desktop.

   *Pointer, click and scroll events are real system input*: the event is
   posted where the hardware's own events enter, so every app reads it as its
   mouse, and the pointer goes with it. (A mouse event posted to one process
   was dropped by every app it was tried on; see [decisions](decisions.md).)
   The pointer is never warped, and the helper's event source holds back no
   hardware events (its suppression interval is zero): the desk's own mouse and
   keyboard stay live throughout.

   **The person at the desk wins the pointer.** Before each pointer event the
   helper reads where the pointer is. If it is not where the phone lately put
   it, the person moved the mouse: the call is refused with `inUse`, a held
   button is let go, and the phone's pointer input waits until the mouse has
   been still for a second and a half. Keys are not held back, and Esc at the
   desk still ends the session at once. At the end of the session the pointer
   goes back to where it was before the phone first moved it, unless the
   person has moved it since.

   Before anything starts at a point the helper reads the windows on screen
   front to back and takes the first one that holds the point (`ScreenCover`):

   - The streamed app's own window there (the window, a menu, a pop-up, a
     sheet) is clear.
   - Another app's ordinary window there: a **press** (a click, a button going
     down) or a **scroll** raises the streamed app (step 2, read back, with the
     Launch Services path when the plain request is ignored) and reads again,
     once per `input` call. A press on an app that is not the front app raises
     it the same way first, so the click presses the control instead of only
     bringing the app forward. The raise is once per call, and a later press in
     the same call that finds the app still not in front is not raised for
     again, but posting it would bring the app forward all the same, over
     whatever came up since: the refusal below is read again before that press
     is posted, and it is refused with `covered` where a raise would be. A raise
     that did not bring the window in front refuses the call with `cannotRaise`.
     A phone can also ask for it outright:
     `screen/viewport` with `raise: true` raises the window and reads it back
     the same way before it answers, and refuses with `cannotRaise`, naming the
     app in front when the desk can, when macOS keeps it behind (the phone's
     "Bring to front" button, the fallback to the raise input makes on its
     own). Nothing is raised over the desk app's
     own window, a never-allowed app (a password manager, Keychain Access,
     System Settings) or a system security prompt, and the front is never
     taken from a never-allowed app or a security prompt even where it does
     not overlap the window (the desk app left in front beside it may lose the
     front): the press, the keys and `raise: true` are refused with `covered`
     (`coveredApp:<bundle id>`), and nothing moves. The best-effort raises at
     a start and on a follow skip it the same way. Every window over the
     streamed one counts, of every layer and not only the topmost: another app's
     window over a password manager's over the streamed window refuses the
     raise, and so does a password manager's floating panel or a security
     prompt, which sit on layers above the ordinary windows. A window counts
     when it can be seen (not transparent), is another app's, and shares some of
     the streamed window's area; one behind it or beside it does not. The desk
     app's own floating windows (its indicator, its menus) are not counted,
     since a raise of an ordinary window cannot go over them whatever is asked;
     its ordinary windows are. A window whose owner cannot be named (it has no
     bundle id) is treated as one that may not be covered, and each refusal for
     one is written once to the host log, by the owner's pid and the layer and
     size of its window alone, so that a refusal for a helper process's window
     can be told from one for a password manager.
     A **hover never raises anything**, so moving the pointer never takes the
     focus at the desk: it goes ahead where the app is in front at the point
     and is refused where it is not.
   - Anything else in front — a system alert, a notification, the Dock, any
     app's floating window, the desk app's own menu, popover or always-on-top
     window — or nothing of the streamed app at the point at all, refuses the
     whole call with `covered`, after letting go of any button the call held.
     Nothing overturns that: Accessibility is not asked who a click would
     reach.

   Two things are looked through, and nothing else. The pointer's own window,
   which the system keeps on a layer by itself. And the desk's "… is using your
   computer" indicator, which takes no clicks: the shell hands the host the
   indicator's window numbers, the host names them with every `input`
   (`lookThrough`), and the helper looks through a named window only if a
   desk process owns it and it floats. A host with no shell names none, and the
   indicator then covers its strip like anything else.

   A press reads the window list afresh; a hover or a scroll, which come up to
   sixty a second, may go by a list up to 50 ms old. A move with the button
   already held, and the release, are not checked: a drag belongs to the app
   that took the press, and still never leaves the window's frame. The lock is
   read before every pointer, key and text event, so nothing is posted to a
   screen that locked while a call was under way.

   Clicks are counted as the system counts a mouse's: a click within the
   system's double-click time of the last one, at the same place, carries the
   next click number, and a `click` whose `count` continues the last one's adds
   only the presses not yet made. A double tap (a `click` of one, then of two)
   is therefore two presses, never three. Scroll travel is posted in whole
   points and the remainder carried to the next event, so slow travel is not
   rounded away. Pointer events carry no modifiers, whatever is held at the
   desk's keyboard.

   *Keys and text go to the streamed app's process alone*, as before. They
   arrive that way, they cannot reach another app, and a shortcut the system or
   the desk owns — Esc to stop, the app switcher, Spotlight — is never the
   phone's to press: Esc from the phone's keys row reaches the app, and Esc at
   the desk's keyboard still ends the session. Before a key or text event the
   helper confirms the app is the front app and raises it if not, once per
   call; one that cannot be brought forward refuses with `cannotRaise`, and one
   the rule above forbids (a password prompt in front) with `covered`.

   A held button is let go where it is on `stop`, on Esc at the desk, on a
   refusal, on the end of input, on a signal, and when the helper's parent
   goes away without closing its input. The host keeps track of the button the
   phone's last input left pressed; a helper that died holding one is followed
   by a short-lived helper that lets go of that button (`release`), since a
   press it held would otherwise stay down. No other button is released, and
   none when nothing was held: a mouse-up could end a drag the person at the
   desk has going. A helper killed outright together with its host has nobody
   left to release for it; the next real click at the desk does.

   When a window is first shown, and after the phone's input settles (150 ms,
   and once more 450 ms later, since a web page takes its focus late), the
   helper reads what has the keyboard in the
   app through Accessibility and, when that changed between a text field and
   anything else or the field moved, sends a `focus` event: whether it takes
   text, whether it hides it, and its frame on the picture. The app is not
   polled while the phone sends nothing, and nothing in the field is read.

   **Open and Save panels.** A sandboxed app's panel is drawn by another
   process, but its window is the app's own: checked with TextEdit on macOS
   27, the stream follows the panel as it follows any other window of the app,
   the panel shows in the picture, and its buttons take the phone's taps. A
   panel that an app shows in a window of another process would read as
   `covered`; none was found.

   The desk never puts a panel in front of a phone on its own account. It
   lists the person's folders and files, and a phone that asked for TextEdit
   was shown that list instead of a document. The helper tells a panel by the
   identifier AppKit gives its window (`open-panel`, `save-panel`), read
   through Accessibility. `windows` leaves such a window out; `start` on one (a
   stale id) is refused with `fileChoice`; and `open` steps past it as step 0
   says. `open` takes a window only once it has been read not to be a panel: a
   window that has just appeared matches no Accessibility window for a moment,
   and taken then, the panel was shown. A window that is never read (an app
   that does not answer Accessibility) is taken when the ten seconds are up.

   The New command `open` presses is the item of the app's File menu (the menu
   after the Apple menu and the app's own) whose key equivalent is ⌘N with no
   other modifier, when it is enabled. It is found by its place and key, never
   by its name, so it is the same item in every language. An app that puts
   another command there runs that one: Preview's is New from Clipboard, which
   is disabled with no picture on the clipboard (the start is then `fileChoice`).

   A panel the person opens *during* a session (⌘O from the keys row) is
   followed like any other window of the app (step 7): they asked for it, and
   they need to see it to choose a file. A Save sheet is part of its document
   window, not a window of its own.

   Reading which windows are panels is bounded, because a phone that shows the
   list reads it again and again: each app gets a tenth of a second and the
   whole list four tenths, an app's answer is kept for a second, and an app
   that does not answer in time is listed without the filter. The host answers
   every `screen/windows` within one second from one helper answer.
7. **Follow.** When another window of the streamed app's process (normal layer)
   becomes its key or main window — a sign-in pop-up, a new browser window, a
   dialog window — the stream moves to it: the helper fits it (recording its
   frame with a `fit` event first), moves capture to its frame, sends a keyframe
   and reports `resized` with the new window. The stream id stays the same. When
   a followed window closes, the stream goes back to the most recent still-open
   window it showed; only an app with no window left ends the session
   (`windowClosed`).
8. **Pause.** A session belongs to the phone (the device), not to its
   connection. While the phone sends no `screen/stats` — it is in the
   background, or has no live connection — its frames go unacknowledged, credit
   runs out and the desk sends nothing. A phone that comes back sends
   `screen/keyframe` for its stream (and `screen/viewport` if its pane changed)
   and carries on; media and `screen` events go to whichever connection the
   phone has now. The session keeps the computer-use lease while the phone is
   away, so for up to five minutes agents' computer calls are busy, the
   indicator stays up on every display with Esc registered, and Esc there ends
   it at once.
9. **Stop.** On stop, five minutes without `screen/stats` from the phone, Esc at
   the desk, revocation, the switch turned off, or the app having no window
   left: capture ends, the lease is released, and every window fitted during the
   session goes back.

### Phase 2 (not in the first build)

A private-API virtual display per phone, at the phone's size and HiDPI, looked
up at run time and falling back to the fit above on any mismatch. The window
moves there while shown: the desk's own monitors are untouched and the window
keeps painting while covered. The wire contract below does not change.

## Access and safety

- **Off by default.** Settings › Mobile › **Use this computer's apps from a
  phone**, persisted by the host. It needs macOS 14, Screen Recording and
  Accessibility — the same grants as computer use. While the switch is on, a
  missing grant is listed under it with a button that asks macOS, or opens its
  pane in System Settings once macOS has asked before (the helper never
  prompts); below macOS 14 the reason shows with no button. The page reads the
  state again whenever the desk window regains focus, and draws the switch
  held until the first answer; reads never disable the page's controls.
  Turning it on reads the grants from the helper, which answers in
  milliseconds; the row says it is checking them, with a spinner, until the
  desk answers, and reads that arrive together share one question to the
  helper. (The helper once read its input in 4096-byte blocks, so a one-line
  request waited out the 15-second timeout; it now reads what the pipe holds.) A running session shows
  under the switch — the phone, the app and the window title — with **Stop**,
  which ends it as `stoppedAtDesk`.
- **What an allowed phone sees.** The open windows of every app not on the
  never-allowed list, each by app and title, so the person can tell three
  browser windows apart — the same windows the phone could open and see in
  full. The switch's own description says so, where it is turned on.
- **Its own phone tier, `screen`.** Never in a phone's default tiers. Granted per
  phone at the desk, in the **Use apps** list right under the switch (one switch
  per paired phone, shown from the first paired phone and held until the desk's
  switch is on, so turning it on never moves the page; the one-line note above
  the phones changes its words, never its place, and carries Turning on / off
  while the switch settles), removable at any time; removing
  it ends that phone's session at once. A phone's row in the Phones list names
  the tier with its others.
- **Never allowed**, whatever the phone asks: HarnessDesk itself, Keychain
  Access, the system password app, known password managers and System Settings —
  the computer-use policy table's blocked entries. Its *agent* tiers (view-only
  browsers, click-only terminals) do not apply: they exist to fence agents, and
  this is the person. They are left out of `screen/windows` and `screen/apps`, so
  the titles of their windows never leave the desk, and nothing in either list
  marks an app as allowed or not: the phone learns of one only from an
  `appNotAllowed` refusal. A start that names one, or opens a link into one, is
  refused, and a followed window never moves the stream into one.
- **HarnessDesk's own window stays never-allowed, even for the person.** It
  holds the phone grants, including this one, and a phone must never be able to
  widen its own access through it. A sign-in the desk app starts opens the
  browser, which the phone can reach.
- **Typed text is never written down.** Text events — AutoFill, a password, a
  one-time code, the phone's clipboard — arrive as ordinary `text` input under
  the same bound. The host and the helper never put their contents in a log, a
  transcript, the stats or an error message.
- **A locked screen or screensaver** refuses (“Unlock this computer first.”). A
  lock or screensaver during a session ends it as `stoppedAtDesk`.
- **One owner.** The phone session holds the computer-use lease as
  `phone:<device>` with the phone's name. While an agent holds it, a start is
  refused with `busy` unless the phone asks to take over, which stops the agent's
  control as Esc would. While a phone holds it, agents' computer calls are busy,
  also while the phone is in the background, for up to five minutes.
  One phone session per desk; a second phone is refused with `phoneBusy`, which
  `takeOver` never ends: one phone cannot take the computer from another.
- **Esc at the desk wins** and ends the phone session.
- **The pointer never clicks through.** The phone's pointer is the desk's real
  one, so each point is checked before anything starts there: what is not the
  streamed app's is refused with `covered`, never clicked — the desk app's own
  menus and floating windows included; only the indicator, named by its window
  number, is looked through. The person at the desk keeps the mouse: moving it
  pauses the phone's pointer (`inUse`). The app's menu bar,
  the Dock and the desktop are outside the window's frame and are never
  reached. Keys never leave the streamed app's process, so the phone cannot
  switch apps, open Spotlight or type into a never-allowed app.
- **Bounds.** Viewport sides 100–4096 points, pixel scale 1–4, text scale
  0.5–2, at most 64 input events per call and 240 a second, text 1–4,096 UTF-8
  bytes per event, coordinates inside 0–1, scroll travel at most 10,000 points
  each way, a key name 1–32 UTF-8 bytes with at most four distinct modifiers.
  An `open` target has a bundle id of 1–255 characters from `A–Z a–z 0–9 . -`
  and a link of at most 2,048 UTF-8 bytes whose scheme is `http` or `https`,
  with no spaces or control characters; at least one of the two. Anything else
  is refused whole with `badInput`.
- **Nothing is recorded.** Frames exist in memory between capture and the
  socket. The data boundary: [data boundaries](data-boundaries.md).

## Wire contract

### Phone methods (host wire methods, under `screen/`)

The phone link injects `device`; a call without it (the window) is refused for
everything but `screen/state` and `screen/settings/update`.

| Method | Phone tier | Params | Result |
| --- | --- | --- | --- |
| `screen/state` | `read` | `{}` | `ScreenState` |
| `screen/windows` | `screen` | `{icons?: boolean}` | `{windows: ScreenWindow[], icons?: Record<bundleId, base64 PNG 64×64>}` |
| `screen/apps` | `screen` | `{}` | `{apps: ScreenApp[]}` |
| `screen/icons` | `screen` | `{bundleIds: string[]}`, 1 to 64 | `{icons: Record<bundleId, base64 PNG 64×64>}` |
| `screen/start` | `screen` | `{window: number, viewport: ScreenViewport, takeOver?: boolean}` or `{open: ScreenOpen, viewport, takeOver?}` — exactly one of `window` and `open` | `ScreenStarted` |
| `screen/viewport` | `screen` | `{stream: number, viewport: ScreenViewport, region?: ScreenRegion, raise?: true}` | `ScreenViewportResult` |
| `screen/input` | `screen` | `{stream: number, events: ScreenInput[]}` | `{}` |
| `screen/keyframe` | `screen` | `{stream: number}` | `{}` |
| `screen/stats` | `screen` | `{stream: number, seq: number, decodeMs?: number}` | `{}` |
| `screen/stop` | `screen` | `{stream?: number}`; without it, the phone's own session | `{restored: boolean}` |
| `screen/settings/update` | window only | `{enabled: boolean}` | `ScreenState` |
| `phone/device/update` | window only | `{device: string, tiers: PhoneTier[]}` for a phone; a browser's switches go one at a time ([device-kinds.md](device-kinds.md)) | `PhoneLinkState` |

```ts
type ScreenState = {
  enabled: boolean            // the desk's switch
  available: boolean          // enabled, macOS 14+, both grants, not locked
  reason?: 'off' | 'macos' | 'permissions' | 'locked'
  permissions: { screenRecording: boolean; accessibility: boolean }
  allowed?: boolean           // phone only: this phone holds the `screen` tier
  session: null | { device: string; deviceName: string; app: string; title: string }
}
type ScreenWindow = { id: number; app: string; bundleId: string; title: string;
  size: { width: number; height: number }; frontmost: boolean; fullScreen: boolean }
type ScreenApp = { bundleId: string; name: string; running: boolean
  dock?: number        // its place in the Mac's Dock, 0 at the left; absent when not kept there
  lastUsed?: number }  // last opened, ms since 1970 (Spotlight); absent when unknown
type ScreenOpen = { bundleId?: string; url?: string }   // at least one
type ScreenViewport = { width: number; height: number; pixelScale: number; textScale: number }
type ScreenStarted = { stream: number; window: ScreenWindow;
  size: { width: number; height: number }     // the window in desk points, after the fit
  pixels: { width: number; height: number }   // the video
  fitted: boolean                             // false: full screen, or the app refused the size
  fitReason?: 'minimumSize' | 'fixedSize' | 'fullScreen' | 'refused'   // beside fitted: false
  awayMs?: number }  // how long a quiet phone keeps the session; absent from an older desk (one minute)
type ScreenRegion = { x: number; y: number; width: number; height: number }  // 0–1 of the window, from its top-left
type ScreenViewportResult = { size; pixels;
  fitted?: boolean; fitReason?: 'minimumSize' | 'fixedSize' | 'fullScreen' | 'refused'
  region?: ScreenRegion }                     // the part the video is of, kept on the window; absent: all of it
type ScreenInput =
  | { k: 'pointer'; phase: 'down' | 'move' | 'up'; x: number; y: number; button: 'left' | 'right' }
  | { k: 'click'; x: number; y: number; button: 'left' | 'right'; count: 1 | 2 | 3 }
  | { k: 'scroll'; x: number; y: number; dx: number; dy: number }  // finger travel, desk points
  | { k: 'text'; text: string }
  | { k: 'key'; key: string; modifiers: ('command' | 'option' | 'control' | 'shift')[] }
```

`key` names are the computer-use helper's (`return`, `escape`, `tab`, `delete`,
`forwardDelete`, `left`, `right`, `up`, `down`, `home`, `end`, `pageUp`,
`pageDown`, `space`, single characters). Click and pointer events carry no
modifiers. Error codes: `screenOff`, `permissions`, `locked`, `appNotAllowed`,
`appNotFound`, `noWindow`, `busy`, `phoneBusy`, `windowGone`, `noStream`,
`badInput`, `failed`, `covered`, `inUse`, `fileChoice`, `cannotRaise`. `fileChoice` answers
`screen/start` alone: the only window the app has is its Open or Save panel,
and the app waits for a file to be chosen at the computer; a phone older than
the code shows the sentence that comes with it. `inUse` answers `screen/input`
alone, `covered` that and `screen/viewport` with `raise`. `covered`: something other than the streamed app is in
front where the input pointed, or the app could not be brought to the front
for keys and asking again may help; with `coveredApp:<bundle id>`, the app a raise
may not go over or take the front from (the host describes a security prompt or a
never-allowed app, and names only an app the phone can already see). `cannotRaise` answers `screen/input` too, and `screen/viewport` with `raise`:
the desk asked for the streamed window in front of another app's once for the
call, and macOS did not bring it; asking again will not help until something
changes at the desk. A raise that a password prompt stopped part of the way
(one that came up while the helper waited) is `covered`, not `cannotRaise`. `inUse`: the person at the desk moved the mouse, and the phone's
pointer waits until it is still. Either way nothing after the refused event
was sent, and the session goes on. A phone older than a code reads it as a
refusal it does not know and carries on. `busy` is an agent holding the computer, which `takeOver`
ends, and the only code for which the phone offers Take over; `phoneBusy` is
another phone's session. `failed` is a native failure on the desk — no encoder,
the display went away, capture stopped — and the phone says only that something
went wrong on the computer. A `start` naming a window that has closed since the
list is `windowGone`, which the phone words as it words `ended: windowGone`.
Every refusal carries the host's own sentence, never the helper's text.

While the switch is off every method but `screen/state` and
`screen/settings/update` is `screenOff`, `screen/stop` included, and
`screen/state` says `enabled: false`, reason `off`, without asking the helper
for the grants (both read false), so the switch never waits on macOS. Below macOS 14 the calls
are `screenOff` as well, with a sentence naming the floor, and the state's
reason is `macos`. The lock is what the helper last said: its `locked` event or
a `locked` refusal sets it, and any later answer from the helper clears it. A
`phone-screen.json` the host cannot read counts as off.

`screen/apps` lists the running regular apps, then the apps installed in
`/Applications`, `/System/Applications` (the apps macOS ships: Calculator,
TextEdit, Preview, and Utilities under it) and `~/Applications`, at most 500,
never-allowed apps left out. Each app kept in the Mac's Dock carries `dock`,
its place there from the left, read from the `com.apple.dock` preferences
(`persistent-apps`, each tile's bundle id) on every call, since the person may
have moved it; only the place leaves the helper, never the preferences. Those
apps are kept over others when 500 cuts the list. Each app Spotlight has a
last-opened date for carries `lastUsed`, in milliseconds since 1970. Both are
there so a phone can lay out a launcher the way the person's Dock is, with
recent apps first, without dragging through a list; an older phone ignores them.
It carries no pictures: `screen/icons` returns the
icons of the apps a phone names, at most 64 a call, so a list of 500 apps is
drawn a screenful at a time and no answer nears the frame limit. An app with no
icon to give, or a never-allowed one, has no entry; a desk older than the
method refuses it, and the phone keeps its letter tiles. The host keeps
each icon by its app's bundle id and the app's modification time: a read within
a minute asks the helper nothing, a later one names the stamps held (`have`)
and the helper draws only the apps that changed. One phone may ask 30 times a
minute; past that the call is refused with `badInput`.
An `open` target: `url` without `bundleId` opens in the desk's default browser;
`bundleId` without `url` launches the app, or reuses it if it is running, and
never brings it in front by the open (step 0); both open the link in that app. An app hidden with ⌘H is shown again,
unless something that must not be covered is in front. No window within ten seconds is `noWindow`; an app that is not
installed is `appNotFound`; a never-allowed app — named, or the browser a link
would open in — is `appNotAllowed`. `ScreenStarted.window` is the window that
was opened.

`device` in a result or event is the phone's own device id, as pairing gave it.
Topic `screen` (tier `screen`) carries
`{kind: 'ended', device, stream, reason}` with reason `stopped | stoppedAtDesk |
windowClosed | revoked | turnedOff | phoneAway | failed`, and
`{kind: 'resized', device, stream, size, pixels, window}` when the window changed
by itself or the stream followed another window of the app (`window` is the
`ScreenWindow` now shown, so the phone can update its title; `region` while the
video is of a zoomed part of the window),
`{kind: 'title', device, stream, window, title}` when the shown window was
renamed at the desk (at most once a second, the last change always told), and
`{kind: 'focus', device, stream, text, secure?, rect?}` when what has the
keyboard in the app changed after the phone's input: `text` is whether it takes
typing, `secure` whether it hides it, and `rect` (`{x, y, width, height}`, 0–1
across the picture) where it is, when the app says. The host passes on the two
flags and a rect that lies on the picture, and nothing else. A phone ignores
events naming another device, and an event whose kind it does not know: an
older phone drops `focus`, and a newer phone with an older desk never hears it
and leaves the keyboard to its button. Events are filtered by tier like every topic, so a
phone whose **Use apps** was just removed does not hear its own
`ended: revoked`; its next call is refused with the tier error, which the phone
treats as the end. Turning Mobile off disconnects every phone, so no `ended`
goes out for that either; the session ends at the desk as `turnedOff`.

The window's Stop (`screen/stop` without `device`) ends the session as
`stoppedAtDesk`. The window hears `screen/changed` with the desk's
`ScreenState` whenever the switch, the grants, the lock or the session changes.

A session belongs to the device, not the connection: losing the connection does
not end it, and the session, its stream id and its events carry over to the
phone's next connection. `phoneAway` ends it after five minutes without
`screen/stats` (`SCREEN_FLOW.awayMs`), and the start answers that time as
`awayMs`, so the phone words the end from the desk it is on: "Ended after five
minutes away from the app." A desk older than the field sends none and ends
after one minute, and the phone says only "Ended while you were away from the
app." The phone does not call `screen/stop` when it goes to the
background; only Stop and leaving the viewer do. Coming back, it sends
`screen/keyframe` (and `screen/viewport` if its pane changed).

### Media frames (desk → phone)

Inside the e2ee session, plaintext kind `0x02` (kind `0x01` is JSON). The body:

```
u32be stream
u8  version = 1
u8  codec        1 = H.264 (2 = HEVC, reserved)
u8  flags        bit 0: keyframe
u8  reserved = 0
u32be seq        per stream, from 1; after 4294967295 comes 1, never 0
u64be ptsMicros
u16be width      pixels
u16be height
...              access unit: NAL units, each u32be length + NAL (AVCC);
                 a keyframe starts with its SPS and PPS
```

The helper numbers the frames; the host and the phone only compare the
numbers, with serial-number arithmetic over u32 (a number is newer when it is
less than half the number space ahead), so the order holds across the wrap.

A frame larger than the transport's 1 MiB frame limit is never produced: the
encoder's data-rate limit and the keyframe cap hold it under 900 KiB, and an
oversize unit is dropped with a keyframe requested.

### Flow control

The host starts the helper with two credits and returns one when a frame was
handed to the transport **and** the transport holds less than 512 KiB **and**
fewer than 8 frames are unacknowledged by the phone's `screen/stats` (which the
phone sends at least every 250 ms while streaming; its `seq` acknowledges that
frame and every one before it, and 0 acknowledges none). The host answers each
at once, so the phone also times them for the round trip on its connection
chip. Unacknowledged frames
holding the credit for 2 s halve the bitrate (floor 300 kbit/s); 2 s without a
stall raise it by a quarter (ceiling 8 Mbit/s on the local network, 3 Mbit/s
through the relay). A decode error on the phone asks `screen/keyframe`, which
also forgets the frames still unacknowledged: the phone has dropped them.

The stream runs at 60 frames a second only for a phone known to be on the
local network, and at 30 through the relay or while the route is not known
(no connection yet, or between two), at 2 Mbit/s to start; the frame rate
follows the route the phone is on (`rate`). A tap's effect showed about 40 ms sooner at 60 than at 30, and a
scroll keeps a phone's own pace; nothing is sent while the picture is still. The helper holds no credit
until the host's first `credit {n: 2}`, sent right after the `start` reply;
credit carries over a `viewport` change and a followed window. A frame the
transport cannot take (no connection, or the media lane is full) is dropped,
never queued, and asks for a keyframe; its credit comes back by the same rule,
once the phone has a connection again.

### The helper's stream mode

`hd-mac-control --stream`: one process per phone session.

- **stdin**: NDJSON commands, one JSON object per line, arguments beside `id`
  and `op` at the top level: `{"id":1,"op":"start","window":42,"viewport":{…},"fps":30,"bitrate":2000000}`.
  `id` is a positive integer, rising; every command carries one, including those
  with no reply.
- **stdout**: records `u32be length · u8 type · payload`, where `length` counts
  the type byte and the payload (everything after the length field), at most
  2 MiB. Type 1 is a JSON reply or event in UTF-8; type 2 is a video access unit
  whose payload is the media body above without its leading `stream`. A reply's
  results sit beside `id` and `ok` at the top level: `{"id":1,"ok":true,"size":{…},…}`
  or `{"id":1,"ok":false,"code":"noWindow","message":"…"}`, `code` one of the
  error codes above. An event is `{"event": …}` with no `id`. A command with no
  reply (`credit`, `keyframe`, `rate`, `recorded`) is still answered when it fails
  validation, `{"id":…,"ok":false,"code":"badInput"}`, and a line whose id
  cannot be read is refused without one; the host records the code and carries
  on. A reply naming an id the host never sent is a broken helper.
- **stderr** is diagnostics only; the host neither parses nor logs it.
- **End of stdin** — the host went away — restores every window fitted in the
  session and exits, as `stop {restore: true}` would.

| op | Args | Reply |
| --- | --- | --- |
| `windows` | `{icons?}` | `{windows, icons?}`; allowed apps only, layer-0 windows at least 100 points a side, an app's Open or Save panel left out |
| `apps` | `{}` | `{apps}`; running regular apps first, then those in `/Applications`, `/System/Applications` and `~/Applications`; allowed apps only; at most 500 |
| `icons` | `{bundleIds, have?}`, 1 to 64; `have` maps a bundle id to the stamp the host holds | `{icons, stamps, same}`; allowed apps only, 600 KiB of base64 at most; `stamps` is each app's modification time in seconds, and an app whose stamp equals `have`'s is named in `same` and not drawn |
| `start` | `{window, viewport, fps, bitrate}` or `{open: {bundleId?, url?}, viewport, fps, bitrate}` | `{size, pixels, fitted, fitReason?, window}`; `window` is the `ScreenWindow` streamed |
| `viewport` | `{viewport, region?, raise?}` | `{size, pixels, fitted, fitReason?, region?}`; the next frame is a keyframe; `region` (0–1 of the window, each side at least 0.01) crops the capture to that part at up to the display's pixels; `raise: true` first brings the window in front and reads it back, refusing with `covered` (`coveredApp:<bundle id>`) when it may not go over or take the front from what is there, and with `cannotRaise` (`cannotRaise:<bundle id in front>`) when it stays behind |
| `input` | `{events, lookThrough?}` | `{}`; more than 240 events in a second refuses the whole call with `badInput`; a point where the streamed app is not in front refuses it with `covered` (or `cannotRaise` when a raise was asked for and did not take), and a pointer event while the person at the desk has the mouse with `inUse`. `lookThrough` is at most 16 window numbers: the desk's indicator, the only windows looked through |
| `credit` | `{n}` | none |
| `keyframe` | `{}` | none |
| `rate` | `{fps, bitrate}` | none |
| `recorded` | `{seq, saved}` | none; the host's answer to the `fit` event numbered `seq`, read as soon as it arrives |
| `stop` | `{restore}` | `{restored}`: true when at least one window went back and none was left in place; then the process exits |
| `restore` | `{fits: [{pid, window, before, afters}]}`, oldest first in fit order; `afters` holds one to four frames | `{restored: number}`, the count put back |
| `release` | `{button}` | `{}`; lets go of that one mouse button (`left` or `right`) where the pointer is, with no press, move or activation. The host sends it on a helper of its own after a session's helper died holding that button for the phone |

Events:

- `{"event":"fit","seq","pid","window","before","after"}` — written whenever
  the helper is about to set a window's frame (the first fit, a refit for
  `viewport`, a followed window): `before` is the frame the window had before
  this session first fitted it, unchanged by later refits; `after` is the frame
  asked for. `seq` counts the session's fits from 1. The host keeps one record
  per `pid` and `window` in `fits.json`: the first `before`, and in `afters` the
  frames the session fitted the window to, oldest first, the latest four (a file
  an older desk wrote with a single `after` reads as a list of one). It answers
  every `fit` with
  `{"op":"recorded","seq","saved"}` once the file is written, `saved: false`
  when it could not be. The helper moves the window only on `saved: true`; on
  `saved: false`, on no answer within five seconds, or once `stop` or the end of
  stdin has arrived, the window stays where it is and the fit reports
  `fitted: false`. Once the frame is read back, if it differs, another `fit`
  carries the frame the window took. That one is sent after the move: the
  helper waits for its answer too, and its own restore uses the frame taken
  whatever the answer. A command behind a fit waits for its answer, at most
  five seconds per wait. Frames are `{x, y, width, height}` in desk points,
  global, top-left origin, as Accessibility reports them. `restore` takes the
  list in `fits.json` back.
- `{"event":"resized","size","pixels","window","region"?}` — the window changed by itself,
  or the stream followed another window; `window` is the `ScreenWindow` shown
  now. A window resized at the desk is not refitted; only `viewport` refits.
- `{"event":"title","window","title"}` — the shown window's title changed, at
  most once a second.
- `{"event":"focus","text","secure"?,"rect"?}` — what has the keyboard changed
  after the phone's input (step 6). `secure` and `rect` come only with
  `text: true`; `rect` is 0–1 across the captured area.
- `{"event":"gone"}` — the app has no window left.
- `{"event":"locked"}` — the screen locked or the screensaver started; once per
  lock, and the helper only reports it. The host ends the session as
  `stoppedAtDesk`.
- `{"event":"error","code","message"}` — the stream cannot continue.

Restoring puts each fitted window back to `before` only if its frame is still
one the session fitted it to, any of `afters` (the person did not move or
resize it at the desk meanwhile; a refit the window never took leaves it at an
earlier one), the most recently fitted first.

The synthetic desk is for development and tests. With `HD_SCREEN_SYNTHETIC=1`,
`windows` lists one synthetic window (id 1), `apps` one synthetic app, and
`start` — for window 1 or any `open` target — streams a drawn test pattern
through the real encoder, marking each input point on the picture. It draws
the pointer where the last pointer event put it, counts the presses the real
desk would post, holds a text field near the bottom (a click in it sends
`focus`, a click elsewhere gives it up) and treats its top right corner as
another app's window (`com.example.Other`): a press or a scroll there raises
the pattern over it, once a call, and a hover is refused with `covered`; ⌘K
puts that app back in front and ⌘J makes it keep the front (`cannotRaise`);
⌘P puts a security prompt in front, over nothing, and takes it away: a raise,
a press and a key are then `covered` (`coveredApp:com.apple.SecurityAgent`).
⌘T renames the key window (`title`), and a `region` draws only that part of
the pattern, larger. A strip along its top is the desk's
indicator (window 9001), looked through only when `lookThrough` names it, and
a box on its left is the desk app's own menu (window 9002), which always
covers. It needs no
macOS grants, and the host reports both grants to the phone (computer use still
asks macOS), so the phone and the host can be developed and checked end to end
without touching a real app.

Only a build that runs out of a checkout takes the switch. The desktop reads
the variable only when `app.isPackaged` is false and passes the answer to the
host as `syntheticScreen`; the standalone server (`packages/server/src/bin.ts`)
reads it too. The host never reads the variable itself: it removes it from the
helper's environment and adds it back only when `syntheticScreen` is set. The
helper also ignores it when it runs from inside an app bundle, so a packaged
app with the variable in its environment still streams the real desk and still
asks macOS for its grants.
