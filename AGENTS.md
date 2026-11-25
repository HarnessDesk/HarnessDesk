# Working in this repository

Read `docs/architecture.md` first — `docs/interface.md` if the work is
user-facing — and `docs/decisions.md` for why a surface is the way it is, which
is the fastest way to find the reasoning behind one before changing it.
`CHANGELOG.md` says what has already shipped. Cutting a release is
`docs/release.md`, not a thing to improvise.
Then take the work from the issue or the request that brought you here.

Maintainers also keep private working files in the root checkout — `PLAN.md` and
`docs/built.md` under `internal/` (gitignored, and a worktree does not carry
them). They are working files, not a contract you need: nothing in this
repository depends on them, and a contributor never has to find them. Where it
matters, their conclusions are written down in `docs/`, and the choices behind
them in `docs/decisions.md`.

## The rules that matter

1. **Codex types never escape `packages/adapter-codex`, and Cordis never escapes
   `packages/cordis-host`.** `pnpm layering` enforces both. They are what keep a
   second runtime and a second extension kernel adapters rather than rewrites.
2. **The renderer never speaks to `codex app-server`.** It talks to the host over
   a token-gated loopback WebSocket, and the host owns the process. A wire
   method is three edits in a fixed order — declare it in
   `packages/protocol/src/wire.ts`, validate its params in
   `packages/protocol/src/wire-validators.ts`, answer it in
   `packages/server/src/methods/<domain>.ts` — and the compiler refuses a missing
   third edit, in the domain file itself (`satisfies MethodsUnder<…>`) and again
   in the table `packages/server/src/methods/index.ts` assembles. A handler
   reaches the host only through `HostContext`; when it needs something that is
   not there, add it to the context first, named for what it does.
3. **The agent owns its own world.** Auth, MCP servers, skills and history
   belong to Codex, Claude Code or Cursor and live in their directories;
   HarnessDesk reads through rather than shadowing. The one exception is
   earned: the host keeps its own transcript, because Cursor keeps nothing
   readable and ACP replay is lossy.
4. **The Codex protocol is generated, not transcribed.** Run
   `pnpm codex:protocol` to refresh, `pnpm codex:drift` to check. The one
   hand-maintained file is `packages/codex/src/methods.ts`, which is the explicit
   record of what we depend on.
5. **Agent output is untrusted.** Anything rendered from a transcript goes
   through `packages/ui/src/lib/sanitize.ts`.
6. **Plugins get capabilities, never primitives.** A plugin receives `ctx.fs`,
   `ctx.http`, and `ctx.shell`, which consult the permission gate at the point of
   use. Built-in plugins are held to their manifests too — that is the only way
   the model stays exercised.
7. **Parity is measured, not claimed.** Run the task, on the real surface, and
   record what the sitting showed — a claim about what an agent can do here is
   worth exactly what the recording behind it is worth. Findings become plan
   items with that evidence attached, never an assertion in a document.
8. **The UI never names a runtime.** Every string about an agent comes from
   `RuntimeInfo.presentation`, which the adapter fills in. Gate on
   `runtime.capabilities`, never on which backend is running (`runtime.id === '…'`).
   A brand name in rendered UI text or a backend id check fails `pnpm layering`.
9. **A row's second line is earned, not default.** That small grey line under
   a menu label costs height on every screen forever, and a menu where every
   row explains itself has explained nothing. Three things earn a visible
   `hint`: a consequence the label cannot carry ("files are left as they
   are"), a fact that varies (a path, a count, the reason a row is refused),
   and a name that carries no meaning of its own (a model's codename).
   Everything else — a paraphrase of the verb, a description of a view one
   click away, a shortcut worth knowing later — goes in `title`, which is the
   same string on hover. A sentence identical on every row of a group belongs
   to the group, as one `MenuNote`. A line only some rows can fill is a ragged
   edge, not a column. And an earned line has to arrive whole: `nowrap` plus an
   ellipsis on a sentence means it is either not earned or not laid out — names
   and paths truncate, sentences wrap. Best of all, ask whether it is a sentence
   at all: a state, mode, kind or plan that fits in a word belongs in a chip on
   the label's own line, costing no row height. Settings pages are the exception for a
   control's own description; a definition of something already chosen is not
   one. `docs/design.md`.
10. **Type comes from the scale, not from the component.** Four sizes — 12, 13,
   14 and 16 — carry nearly all of the interface and 14px is the default
   answer; the few steps above them each name one thing (a page's title, a
   figure). Ink has three levels and
   the faintest one is for facts, not for text. `docs/design.md`
   is the guideline, `packages/ui/src/design/foundation/tokens.css` the tokens. A raw
   `font-size` in a component is how an app ends up with ten sizes.
11. **Build a screen out of the design system, never beside it.** Import from
    `packages/ui/src/design` — `Button`, `Row`, `Rows`, `Switch`, `Chip`,
    `Dialog`, `ConfirmDialog`, `Banner`. Read `docs/design-system.md` first;
    it is generated from the source, so it cannot be out of date. The rules,
    every one of them enforced by `node script/design-audit.mjs --strict`:
    - Never import another screen's `*.module.css`. If two screens need the
      same thing, it belongs in `design/ui` or a named `design/patterns` contract.
      Three existing screen families retain exactly five additional co-owners,
      capped by `STYLESHEET_OWNERS` in `script/design-audit.mjs`. Their
      `@design-owners` comments document membership but cannot authorize another
      importer. Expanding that debt requires changing this rule and the fixed
      gate list; new shared UI belongs in the design system.
    - Never write a literal where a token exists — a raw radius, colour or
      spacing step will not follow a theme or a redesign. That includes a
      literal hidden behind a custom property.
    - Never define an `--hd-*` token in a screen. The prefix is the app's
      vocabulary; defining one beside the screen that wants it forks the
      source of truth, and the generated doc and the token snapshot will both
      miss it. A component's own private property is fine — just not under
      `--hd-`. **A foundation is the exception and the whole point**: a
      `tokens.<name>.css` of overrides applied last in the cascade is how a
      redesign or a user's theme happens *without* editing the system it
      varies. Redefining `--hd-*` is that file's entire job.
    - Never hand-roll an overlay. `Dialog` already answers where the buttons
      go, what Escape does, what a click outside does, and where focus
      returns. Approvals, the command palette and Sign in are built from the
      same canonical dialog components `design` exports. Only `design/ui` and
      `design/patterns` may compose the low-level parts (`DialogPopup`,
      `DialogOverlay`, `DialogViewport`, `DialogPortal` and their `AlertDialog`
      forms) or write `role="dialog"` or `aria-modal`; no screen is exempt
      (`overlayViolations` in `script/ui-architecture.mjs`). A new kind of
      overlay is a new pattern there, not a screen of its own.
    - Never draw an icon in place. It belongs in `components/Icons.tsx`, or
      `BrandIcons.tsx` for a brand mark, and is imported from there. A chart,
      a sparkline or an illustration is **not** an icon and does not go there.

    Legitimate data geometry and specialized/native boundaries are recorded
    precisely; ordinary controls are not exceptions. The strict audit must
    stay at zero and refuses a non-zero saved baseline.

    One component idiom exists. `design/ui/` is the shadcn layer — vendored
    component source over Base UI and Tailwind utilities that resolve to the
    `--hd-` tokens (`styles/shadcn.css` is the bridge). Product-specific
    presentation belongs in `design/patterns`; it composes the same primitives
    and never introduces another generic control spelling. The architecture
    gate rejects alternate headless foundations, retired APIs, and feature
    imports outside the public design entrypoint.

    Look at what you changed: `pnpm design` renders every primitive from the
    real code, in both themes, under a switchable foundation.

12. **Change the system before the screen.** These asks all look like screen
    work and are not: the first edit belongs in the layer named here, and the
    screen follows it. The other order is how a system ends up documenting an
    app that no longer matches it.

    | the ask | change this first | then |
    |---|---|---|
    | Restyle notifications / banners | `design/primitives/Banner.tsx` | screens inherit it |
    | Any palette, shape or density change | `design/foundation/tokens.css` | nothing else should need editing |
    | A different look wholesale | a **foundation** — a token overlay, the mechanism `pnpm design` already switches | screens are untouched |
    | New shadcn-idiom UI | `design/ui/` — vendor via `pnpm dlx shadcn@latest add`, then apply the folder's three rules (its index.ts names them) | the screen composes it |
    | Themes, including a user's own | a palette/accent/corners sheet keyed on `body[data-hd-*]` (styles/shadcn-themes.css is the pattern), plus persistence | Settings › Appearance reads and writes those |
    | Fonts | the `--hd-font-*` tokens | a settings surface reads and writes those |
    | A new dialog, sheet or confirm | `design/ui/dialog.tsx` or a policy in `design/patterns` | then the screen |
    | Agent settings / plugin pages / login | the existing canonical patterns | build with `Row`, `Rows`, `Button`, `Input` |

    `Icons.tsx` remains the glyph façade over lucide. The design explorer's
    **The icon set** board enumerates it; `IconTile` owns glyph containers.

    Where this table and the audit disagree, the audit is right — it reads the
    code and this is prose. Its failure messages name the file to edit.

13. **Nothing that leaves the machine carries a real account.** A pull
    request body, a review or issue comment, the `screenshots` branch, a video
    and every fixture committed here are public the moment they are pushed,
    and GitHub keeps what was pushed for a while after it is deleted, so a
    leak is never fully undone. The running app shows its user's accounts by
    design — the seat's menu, the header strip and the name cards carry
    account names and emails — so any frame of a real desk is a frame of
    somebody's accounts, and an address typed into a test is as public as a
    screenshot.
    - **Public frames come from a rig, never a real desk**: the fake-agent rig
      (an isolated `HARNESSDESK_HOME` and the scripted fake agents —
      `packages/adapter-codex/test/fixtures/fake-codex.mjs` signs in as
      `dev@example.com`) or the preview harness (`preview.html`).
    - **Identities are placeholders or the project's public demo persona** —
      `Jane Doe`, addresses at `example.com` or `acme.dev`, or the persona at
      `harnessdesk.app` that `packages/ui/src/preview/sidebar-fixture.ts`
      defines and the website's demo shares — in screenshots, tests, fixtures,
      docs and commit messages alike. Never a real account's address or
      handle, and no real person's name beyond that persona.
    - **Check before anything is pushed or posted**: grep the text *and your
      own added lines* for `@`, names, handles and `/Users/` paths, and read
      every image yourself — the seat, the menu, the strip, the name cards. A
      frame taken on a real desk is for measuring; it stays on the machine and
      is deleted after.

## Refreshing the website demos

The website's embedded demos (`packages/ui/site-demo/`, copied into the
`harnessdesk-site` repository) follow these rules whenever they are refreshed:

- **Real names only.** Scenes say Codex, Claude Code and Cursor, and real model
  names (Sol, Opus, Auto; the fourth seat is `Codex 2` on `Sol High`) — never the gallery's Alpha, Beta, Gamma, Delta,
  `Assistant A` or `Model A`. `packages/ui/site-demo/real-names.ts` does the renaming.
- **Not every demo is clickable.** Interactive demos are the exception, chosen
  on purpose (today: the tour pages and the dashboard panels). Display-only
  scenes carry `data-scene-static` in the site's `index.html` and ignore the
  pointer.
- **A sidebar may be shown, but it is not live.** The left column is `inert` in
  the demos (`SceneBody` in `scene.tsx`), so neither the pointer nor the keyboard
  reaches it. A demo that needs a live sidebar control must render that control
  outside the left column.
- **Scrolling never traps.** A demo must pass the wheel through to the page
  (no `overscroll-behavior: contain` on the scene; `site.js` forwards the rest).

## Promotion material

Promotion is not kept in this repository. A film with its source and renders, a
promo image (a banner, a social or OG card, a thumbnail, store art) and the copy
posted with it go to the maintainers' private promo archive, whose location is in
their own notes. What this repository itself ships stays here: the README's images
and the website demos in `packages/ui/site-demo/`. Rule 13 holds for both.

## Before you commit

Before you push, run `pnpm check:push`. It uses CI's planners for the committed,
uncommitted and untracked change against the merge base with `origin/main`,
without fetching, and reports selected checks, skips and timings. Use `--plan`
for a JSON plan, `--base <ref>` for another local base, `--map <file>` (or
`UI_IMPACT_MAP`) for a downloaded impact map, and `--fast` to leave Node-package
tests and browser specs to CI. Broad suites and shared-input changes stay with
CI; `pnpm verify` remains the full gate.

```bash
pnpm verify
```

It validates the lockfile with `pnpm install --frozen-lockfile`, runs the build,
every test suite (Node packages, gate scripts, UI and desktop) with the Node
packages' tests in the groups `script/node-tests.mjs` declares — the Node
end-to-end group (flow-host-evidence, intake, the command line's end-to-end
files and the Lead journal's disk-rotation file) and the Lead end-to-end group at a wider per-file timeout than the rest
(Node 22 caps `--test-timeout` per file, cumulatively, where these legitimately
run long), the host-retention test file in an invocation of its own (its heap
and CPU workload runs without competing server fixtures), the Lead group
(supervisor, service, client, assembly child and host repair) on its runtime,
and the plugin-confinement file on the same runtime —
the Swift simulator tests (macOS with Xcode 27; otherwise skipped),
the UI typecheck,
the layering rule, the half-applied-fixes check, the tracked-secrets scan, the reachable-methods check, the
third-party notices check, the design-system gates, the UI-system architecture gate, interface drift, the
command-line reference check, the recorded-claims link, the doc-paths check, the gate-against-CI check below,
the Codex protocol drift check, and a check that this paragraph and
CONTRIBUTING.md name every step the gate runs.

CI deliberately excludes the Codex protocol drift check, which needs a real
`codex` binary the runner lacks. The local gate and CI are held to the same
commands by `script/check-verify-drift.mjs`, which also checks the tier trigger
and proof wiring: every other command `pnpm verify`
runs must also be in the workflow, and the one exception is recorded, with its
reason, in that script's `NOT_IN_CI`. Run it **unpiped**: `pnpm verify | tail`
reports the exit status of `tail`, which has hidden a red run before now.

Reviewed changes land on `development`, whose pushes run core CI; its nightly
full run and full-tier release PR into `main` guard a merge commit that starts
a release.

Pull requests targeting `development` use scoped CI only for allowlisted docs,
test files and local component/panel changes with a complete affected selection.
Every selected browser spec runs; the local four-shard sampling budget cannot
authorize landing. Unknown paths, missing/stale selection evidence, shared UI,
host, permissions, protocol, persistence, lifecycle, build and CI inputs start
full CI immediately (`planCIChange` in `script/ci-changes.mjs`). Core checks —
build, typecheck, Node tests and end-to-end, UI tests and gates — remain in every
tier. Full CI retains every browser spec and native smoke, and also runs for
`main`, release and `batch/` PRs, `full-ci` PRs, manual and nightly dispatches.
The full-ci label triggers PR CI directly; other labels skip under separate names.
Local `check:push` and development pushes retain their bounded selections.
Required check names stay fixed. `script/land-safe.mjs` accepts completed scoped
or full proof only from the same check suite as selection and required checks;
bounded proof is refused, and releases still require full proof.
See CONTRIBUTING.md for local selection and its limits.

## Account, publication, Lead and phone boundaries

Account sign-in, sign-out and deletion belong to the host account service;
`account/*` is the renderer wire, and encrypted credentials never enter the
renderer. Every network request and its payload is documented in
`docs/data-boundaries.md`. A change to that service must keep that inventory
current. The Git plugin receives `ctx.forge`; publication uses the pinned host
engine and records its outcome. Lead uses that same engine.

Settings › Lead and Settings › Mobile always offer independent enablement
controls. The host persists explicit choices in `features.json`; they override
launch defaults (`HARNESSDESK_LEAD=1` and `HARNESSDESK_PHONE_LINK=1`) and apply
without restarting. Feature changes run through one serialized host lifecycle;
uncertain preferences require explicit repair, which preserves the damaged
artifacts and stops both features before acknowledging Off. Backups carry only
acknowledged partial choices, never launch defaults or transition/repair state.
Lead's child runs on the
first candidate runtime that passes a capability probe: the Lead's own flags,
and a loopback connect the permission model must refuse. The desktop offers
its Electron runtime, then a Node 26 LTS it bundles for the Lead alone; with
none passing, an enabled Lead reports unavailable, with the probe's reason, and
refuses sends. CI runs the child and permission probes on Node 26; the package
floor stays Node 22.19. Linux fixture
jobs install zsh, which their scripted process and profile tests invoke.
Mobile pairs through a local code and desktop approval without an account link.
Turning Mobile off disconnects phones but retains pairings; turning Lead off
stops its work but retains history. Neither changes the HarnessDesk account
lifetime. Account relay transport still requires its separate Reachable choice.

## Writing plugins

`docs/extending.md` is the authoring guide. Built-in plugins live in
`packages/plugins` and use exactly the same API, manifest, and permission gate as
a third-party plugin — keeping them on that path is what stops the extension API
from rotting.

## Testing conventions

- TypeScript Node packages use `node:test` and compile to `dist/test`. The
  runners glob what was built, and `tsc -b` never deletes an output whose
  source is gone, so `build:node` ends with `script/prune-dist.mjs`: the
  next build takes a deleted test out of `dist`, rather than leaving it to
  go on running against code that has moved on. The desktop package and
  gate scripts run `node:test` directly against source `.mjs`.
- The UI uses Vitest with jsdom.
- Agent tests (Codex, ACP, Claude Code, Cursor) run against scripted fake
  services and peers, never real vendor endpoints: the suite must not need
  credentials, network, or credits.
- Fixtures are synthesised from observed shapes. Do not record real user sessions
  into the repository — they contain the user's source code.
- Identities in tests and fixtures are placeholders — `Jane Doe`,
  `dev@example.com` — or the project's public demo persona; never a real
  account's (rule 13).
