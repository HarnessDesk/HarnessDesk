# Computer use: native Mac apps through the shared tool gateway

An agent can list Mac apps, open one, read its accessibility outline, look at
its windows and operate its controls. The Computer plugin supplies these tools
through the same gateway as the browser. Native apps belong here; web pages
belong to the browser tools.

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
| `computer_screenshot {app?}` | Captures the approved app's windows | PNG, pixel size and scale |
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
are bounded too. A stale reference or point outside the selected app is refused rather than
redirected to the desktop. Pixel input uses recent captured geometry; recapture
after moving windows.

Although the native helper implements main-display capture, the tool requires
`app`. Capturing the entire display could include apps the conversation was never
allowed to see. An omitted app returns an error explaining that boundary.

## Access and tiers

Computer use starts **Off**. Settings › Computer use holds the main switch,
Accessibility and Screen Recording status, explicit permission requests and
links to the two System Settings panes. Reading permission status never prompts.
The helper asks at most once per permission in its lifetime; macOS owns the
authoritative grants. A person can refresh after changing them.

The first touch of an app asks through the existing approval card:
**Allow for this conversation** or **Deny**. The card names the app and its tier.
An approval is held for that conversation, including across turns. Closing the
conversation clears it. The always-allow and always-deny lists use exact bundle
ids; a deny wins, and editing settings releases current control.

| Tier | Apps | Allowed |
| --- | --- | --- |
| View only | Known web browsers | Screenshots and accessibility reads; use browser tools for web pages |
| Click only | Known terminals and code editors | Click, scroll and drag; no typing, keys or modifier clicks |
| Full | Other apps | The tool operations above, subject to access and secure-field checks |

One [policy table](../packages/cordis-host/native/mac-control/Sources/MacControlCore/Resources/app-policy.json)
is consumed by the helper and service. Each entry records its reason. HarnessDesk,
Keychain Access, the system password app and known password managers are never
allowed. System Settings is blocked as a whole so navigation cannot enter its
security panes. Saved allow rules cannot override the policy or tier.

Feature off, missing permissions, a denied app, a tier restriction, a locked
screen or screensaver, and a busy computer all return readable errors to the
agent. A busy error reveals no other conversation's name or contents.

## One conversation, visible and stoppable

One conversation owns the computer at a time. While it holds control, the
desktop shell shows **“<agent display name> is using your computer · Esc to stop”**
on every connected display, including the active one. Display changes rebuild
the indicators. The name comes from the runtime's presentation. The
indicator stays above apps, ignores mouse events and is excluded from helper
captures. Esc is registered globally only during control; failure to register
it refuses desktop control.

Esc stops the helper's current request, withdraws the indicator and interrupts
the owning turn. The tool answers **“Stopped by the person.”** Stop, cancellation,
turn end, conversation close and host disposal also release control. A tool
finishing does not release the lease between successive steps in one turn.

A headless host uses the same helper, policy and approvals without a shell
indicator or global shortcut. Its connected client's Stop remains available.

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
leases, checked again against their agreed manifest. Settings stay in the desk's
`computer-use.json`; they are separate from backup-restored preferences.

The feature adds no remote endpoint. Tool text and screenshots enter the normal
agent tool-result and transcript route, which can include the agent's configured
model provider, just as browser screenshots do. See [data boundaries](data-boundaries.md).

## Which agents get it, and what was measured

Every runtime using the desk's plugin tools receives the same tools: dynamic
tools through the native adapter, and the `harnessdesk` MCP bridge for ACP.
The manifest supplies the native-app namespace description. This base did not
have that field; it was added to the existing manifest and contribution shape,
then projected into namespace descriptions and MCP tool descriptions.

The dated [verification record](verification/2026-11-26-computer-use.md) lists
commands, results and environment ceilings. Automated checks use fake agents,
fake helpers and isolated settings. They cover
request bounds, secure-field redaction, tiers and deny decisions, scaling,
helper framing and cancellation, conversation ownership, approvals, release on
turn end/Stop/close, tool schemas, settings and preview fixtures. The safe native
smoke exchanges protocol/permission-status requests only when built on macOS.
No default test drives the real desktop or prompts for macOS permissions.

**Awaiting a live sitting:** actual TCC prompts and attribution inside a signed
app, ScreenCaptureKit windows across displays, real AX behaviour in native apps,
the indicator above full-screen windows, global Esc latency, and the opt-in
TextEdit check. No cross-runtime native-app sitting has been recorded, so this
is implementation and automated evidence, not a claim of measured live parity.
