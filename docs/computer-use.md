# Computer use: native Mac apps through the shared tool gateway

An agent can list Mac apps, open one, read its accessibility outline, look at
its windows and operate its controls. The Computer plugin supplies these tools
through the same gateway as the browser. Native apps belong here; web pages
belong to the browser tools.

Computer use needs macOS 14 or later, while the app itself runs on macOS 13.
The native helper captures apps with ScreenCaptureKit's screenshot API, which
arrived in macOS 14, and is built for that floor. On macOS 13 the host never
starts the helper: Settings › Computer use says "Computer use needs macOS 14 or
later." and keeps the switch off, and every computer tool returns that sentence.

## Why it exists

A native app has no browser page to drive. HarnessDesk already provides the
browser and device capabilities through a shared extension service; computer
use follows that boundary so an agent does not need a particular runtime or
an agent vendor's desktop application to reach the Mac.

## The tools

| Tool | Does | Returns |
| --- | --- | --- |
| `computer_apps {}` | Lists running and launchable apps | Name, bundle id, pid and frontmost state |
| `computer_open {app}` | Opens or activates an approved app | Fresh app screenshot |
| `computer_screenshot {app}` | Captures the approved app's windows | PNG, pixel size and scale |
| `computer_read {app, query?}` | Reads a bounded accessibility outline | Roles, names, values, state and `ref_N` handles |
| `computer_click {app, ref\|x,y, button?, count?, modifiers?}` | Presses an accessible control or clicks screenshot pixels | Fresh app screenshot |
| `computer_type {app, text, ref?}` | Enters text into a full-access app | Fresh app screenshot |
| `computer_key {app, key, modifiers?, count?}` | Presses a key, optionally repeated | Fresh app screenshot |
| `computer_scroll {app, deltaX, deltaY, x?, y?}` | Scrolls at a screenshot point | Fresh app screenshot |
| `computer_drag {app, from, to}` | Drags between screenshot points | Fresh app screenshot |

`app` is a display name or bundle id, resolved to the installed app's canonical
bundle id before access is decided. A screenshot's coordinates are its original
pixels; the helper divides by its measured scale and adds the captured windows'
origin. References come from the latest outline and are scoped to that app.
Clicking a reference uses its accessibility press action when suitable.

Every action includes a fresh screenshot after settling. Text and key operations
have bounded lengths and counts; requests, replies, outline depth and node count
are bounded too. Text is limited to 16,384 UTF-8 bytes, app names to 512 UTF-8
bytes and queries to 1,024 UTF-8 bytes. An outline walk has an eight-second time budget and asks the
agent to narrow its query when that budget is reached. Open, read and screenshot
requests have a thirty-second helper deadline; a timeout kills the helper and
returns a readable error. A stale reference or point outside the selected app is
refused rather than redirected to the desktop. Pixel input uses recent captured
geometry and the scale of the display holding the app's main window. Moving or
resizing that window invalidates its geometry; capture again before clicking
pixels.

Although the native helper implements main-display capture, the tool requires
`app`. Capturing the entire display could include apps the conversation was never
allowed to see. An omitted app returns an error explaining that boundary.
Whole-display capture remains an open owner question because one app approval
cannot cover it.

## Access and tiers

Computer use starts **Off**. Settings › Computer use holds the main switch,
Accessibility and Screen Recording status, explicit permission requests and
links to the two System Settings panes. Reading permission status never prompts.
The helper asks at most once per permission in its lifetime; macOS owns the
authoritative grants. A person can refresh after changing them.

The first touch of an app asks through the existing approval card:
**Allow for this conversation** or **Deny**. The card names the app and its tier.
An approval is held for that conversation, including across turns. Closing the
conversation clears it. An unanswered approval expires without recording a denial,
so the next call asks again. The engine waits at most sixty seconds for an
answer and then withdraws the question, whatever the card would otherwise wait.
That bound makes a computer call finite end to end — its checks, the approval
and the operation — and an installed plugin's process and the host's deadline
for the plugin's tool call both wait for exactly that long, so a person taking
their time over the card never times the plugin out. Only an explicit Deny is remembered. The always-allow
and always-deny lists use exact bundle ids. A deny wins. Editing settings
releases current control, and removing an always-allow rule applies in existing
conversations. An explicit approval for a conversation lasts until it closes.

A tool that runs for [another plugin](extending.md#using-another-plugins-tools)
is asked about by both plugins' names, as **Allow once** or **Deny**. Neither the
always-allow list nor an approval of the conversation answers it, and its yes is
for that one call. A Deny still holds: the always-deny list, the conversation's
own, and one given to an earlier call like it in the conversation.

| Tier | Apps | Allowed |
| --- | --- | --- |
| View only | Known web browsers, including preview channels and browsers with built-in agents | Open or activate, screenshots and accessibility reads; use browser tools for web pages |
| Click only | Known terminals, code editors, IDEs, coding-agent desktops and command-running utilities | Open or activate, left clicks and scrolling; no menu references, other buttons, modifiers, dragging, typing or keys |
| Full | Other apps | The tool operations above, subject to access and secure-field checks |

One [policy table](../packages/cordis-host/native/mac-control/Sources/MacControlCore/Resources/app-policy.json)
is consumed by the helper and service. Each entry records its kind or restriction.
The command-running utilities include script editors, workflow automation,
shortcuts, process monitoring and log consoles because they can run commands.
HarnessDesk, Keychain Access, the system password app and known password
managers are never allowed. System Settings is blocked as a whole so navigation cannot enter its
security panes. Saved allow rules cannot override the policy or tier.

Feature off, missing permissions, a denied app, a tier restriction, a locked
screen or screensaver, and a busy computer all return readable errors to the
agent. A busy error reveals no other conversation's name or contents.

## One conversation, visible and stoppable

One conversation owns the computer at a time. Listing apps and refused access
checks do not acquire control. A fresh turn clears a prior Stop; pressing Stop
on an idle conversation cannot block its next turn. While it holds control, the
desktop shell shows **“<agent display name> is using your computer · Esc to stop”**
on every connected display, including the active one. Control is granted only
once every display shows it: nothing reaches the helper before then, calls that
arrive meanwhile wait for the same indicator, and an indicator that does not
appear within five seconds refuses control. A display change paints a new set
while the old one stays up, and if the new set cannot show, control ends. An
indicator that closes or whose page dies while it is shown ends control too, so
the agent never keeps the computer with nothing on screen. The
name comes from the runtime's presentation. The
indicator stays above apps, ignores mouse events and is excluded from helper
captures. Esc is registered globally only during control; failure to register
it refuses desktop control.

Esc stops the helper's current request, withdraws the indicator and interrupts
the owning turn. The tool answers **“Stopped by the person.”** Stop, cancellation,
turn end, conversation close and host disposal also release control. If a helper
dies during a drag, its replacement first releases the left mouse button at the
current pointer position. A tool finishing does not release the lease between
successive steps in one turn.

A headless host uses the same helper, policy and approvals without a shell
indicator or global shortcut. Its connected client's Stop remains available.

A paired phone using this computer's apps ([phone screen](phone-screen.md))
holds the same one-owner lease as `phone:<device>`, under the phone's own name,
so the indicator reads, for example, **“Jane’s iPhone is using your computer · Esc to stop”**
and an agent's computer calls answer busy meanwhile. Esc, the desk's Stop and
host disposal end the phone's session as stopped at the desk. A phone asking
while an agent holds the computer is refused as busy unless the person on the
phone chose Take over, which stops that agent first; a phone never takes the
computer from another phone. The phone's session uses its own streaming helper
process, not the agent's one-shot helper, and the [policy table](#access-and-tiers)'s
never-allowed apps stay off its lists; agent tiers do not apply to the person.

## Redaction and local transport

Secure text fields and fields carrying the accessibility protected-content flag
read as `secret filled` or `secret empty`, without a value or derived name.
Protected descendants are not traversed. Typing and keys into a secure focused
field are refused. Screenshots retain the app's own visual masking; ordinary
app content is intentionally visible to the requesting agent.

`hd-mac-control` is a bundled Swift executable. Its version-one NDJSON protocol
runs over owned standard input and output, never a listening network service.
Plugins receive `ctx.computer` under manifest permission `computer: true`, not
native APIs or the helper process. Supervised plugins use host-minted invocation
leases, checked again against their agreed manifest. A tool call and a hook that
reviews one during a live turn hold that turn's authority; a call outside a turn
holds none. Settings stay in the desk's
`computer-use.json`; they are separate from backup-restored preferences.

The feature adds no remote endpoint. Tool text and screenshots enter the normal
agent tool-result and transcript route, which can include the agent's configured
model provider, just as browser screenshots do. See [data boundaries](data-boundaries.md).

## Which agents get it, and what was measured

Every runtime using the desk's plugin tools receives the same tools: dynamic
tools through the native adapter, and the `harnessdesk` MCP bridge for ACP.
The plugin's manifest `toolsDescription` says the tools are for native Mac apps
only and that web pages belong to the browser tools. Codex gets it as the
namespace description; the MCP bridge adds it to its server instructions.

The dated [verification record](verification/2026-11-26-computer-use.md) lists
commands, results and environment ceilings. Automated checks use fake agents,
fake helpers and isolated settings. They cover
request bounds, secure-field redaction, tiers and deny decisions, scaling,
helper framing and cancellation, conversation ownership, approvals, release on
turn end/Stop/close, tool schemas, settings and preview fixtures. The safe native
smoke checks the version, a malformed request and idle termination only when
built on macOS.
No default test drives the real desktop or prompts for macOS permissions.

**Awaiting a live sitting:** actual TCC prompts and attribution inside a signed
app, ScreenCaptureKit windows across displays, real AX behaviour in native apps,
the indicator above full-screen windows, global Esc latency, and the opt-in
TextEdit check. No cross-runtime native-app sitting has been recorded, so this
is implementation and automated evidence, not a claim of measured live parity.
