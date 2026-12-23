# Third-Party Notices

HarnessDesk is an independent project. It is not affiliated with, endorsed by, or
sponsored by OpenAI, DeepSeek, Anthropic, or Zed Industries. Its runtime,
protocol, host, renderer and design system are its own; what follows is
everything it builds on.

Licence texts for components whose code is reproduced here are in `licenses/`.
Name and mark usage is covered by [TRADEMARKS.md](TRADEMARKS.md).

## Code reproduced in this repository

**Meta idb — MIT** (`licenses/MIT-idb.txt`), Copyright (c) Meta Platforms, Inc.
and affiliates. The simulator-specific XPC endpoint setup and DTUHID wire
encoding in `packages/cordis-host/native/ios-control/Sources/SimulatorBridge/`
are adapted from `FBSimulatorControl/XPC/SimulatorXPCConnection.swift` and
`FBSimulatorControl/HID/DTUHIDModels.swift`, pinned to upstream commit
`291575b7dbcf85525a7900b8f752f1c8175fa1ae` at https://github.com/meta/idb.
HarnessDesk replaces the upstream host dependencies with a bounded native bridge.
Apple frameworks are dynamically loaded from the installed Xcode, never bundled.


**DeepSeek Harness — MIT** (`licenses/MIT-deepseek-harness.txt`). Four built-in
plugins — search, task list, checkpoints and guardrails — are new
implementations of ideas that appear upstream, written against this project's
own plugin API. Its extension kernel, Cordis, is listed below as the dependency
it is.

**OpenAI Codex protocol types — Apache-2.0** (`licenses/Apache-2.0.txt`), from
https://github.com/openai/codex. `packages/codex/src/generated/` is unmodified
output of `codex app-server generate-ts`, with the producing version in
`VERSION.json`. It is type-only and excluded from the packaged app. The Codex
binary is neither bundled nor modified; HarnessDesk launches the one already on
the machine, and its authentication stays in `~/.codex`.

**Geist — SIL OFL 1.1** (`licenses/OFL-1.1-geist.txt`), Copyright 2024 The Geist
Project Authors. Two woff2 files in `packages/ui/src/assets/fonts/`, unmodified
as served, subset to latin and latin-ext; the served version is in
`VERSION.json` beside them.

**shadcn/ui — MIT** (`licenses/MIT-shadcn.txt`), Copyright (c) 2023 shadcn.
shadcn distributes components as source to copy rather than as a package, so
most files under `packages/ui/src/design/ui` began as its code. Each says in its
own header whether it is vendored — and what was changed — or written to its
shape.

**Lucide — ISC** (`licenses/ISC-lucide.txt`), Copyright (c) 2026 Lucide Icons and
Contributors. Icon paths, unmodified, inlined at build time. Part of the set
derives from Feather (MIT, Copyright (c) 2013-present Cole Bemis); the vendored
licence text carries that notice.

**lucide-animated — MIT** (`licenses/MIT-lucide-animated.txt`), Copyright (c)
2024-2026 pqoqubbw. The motion for seventy of those icons, vendored as source
in `packages/ui/src/components/glyphs`: one file per icon, with its variants and
timings as published. What was changed — one shared frame, no per-icon hover
handler, the app's code style — is listed in that folder's `index.ts`.

**Lobe Icons — MIT** (`licenses/MIT-lobe-icons.txt`), Copyright (c) 2023 LobeHub.
Vendor marks in their one-colour and colour versions, inlined at build time,
unmodified except for size and colour, and in two colour files: Codex's
background square is removed and Kimi's white letter is drawn in the text
colour. The logos are their owners' trademarks, used to identify those
products only.

**three.js — MIT** (`licenses/MIT-three.txt`), Copyright (c) 2010-2026 three.js
authors. `packages/ui/site-demo/public/race/three.js` is r188 and eleven of its
own add-ons, bundled and minified without changes. It draws the two games of the
website's race and the README's film; it is not part of the desktop app.

## Modifications, as Apache-2.0 §4(b) asks

`packages/claude-acp` builds on Zed's Claude Code bridge. HarnessDesk patches
the 0.114.0 package's exports and v1 router to accept an agent factory.
`HarnessDeskClaudeAgent` extends the shipped agent with session controls,
models, usage and replay filtering. Two upstream constants are reproduced
with attribution at their use sites. The entry point follows the upstream
startup sequence and registers HarnessDesk's extensions on the v1 router.

The Agent Client Protocol itself (https://agentclientprotocol.com) is a published
specification; `packages/transport-acp` and `packages/cursor-acp` implement it
independently and vendor no schema.

## Packages used as dependencies

Each published package ships its own licence inside the packaged app.

| Package | Licence | Used for |
| --- | --- | --- |
| `@deepseek-ai/cordis` | MIT | The extension kernel — plugin lifecycle, injection, isolation, hot reload. Wrapped by `packages/cordis-host`; nothing above it imports Cordis, which `pnpm layering` enforces |
| `@agentclientprotocol/claude-agent-acp` | Apache-2.0 | Running Claude Code as an ACP agent |
| `@agentclientprotocol/sdk` | Apache-2.0 | The ACP client surface |
| `lucide-react` | ISC | The icon set |
| `motion` | MIT | Plays the animated icons |
| `@lobehub/icons-static-svg` | MIT | Vendor and agent marks |
| `@xyflow/react`, `@xyflow/system` | MIT | The builder canvas interaction engine; attribution remains visible |
| `react`, `react-dom` | MIT | The renderer |
| `electron` | MIT | The macOS shell |
| `@xterm/xterm`, `@xterm/addon-fit`, `@xterm/addon-search` | MIT | The terminal pane |
| `ws` | MIT | The host's WebSocket transport |
| `marked` | MIT | Markdown parsing |
| `mermaid` | MIT | Drawing fenced diagrams in the renderer (`licenses/MIT-mermaid.txt`) |
| `shiki` | MIT | Syntax highlighting |
| `@replit/codemirror-vscode-keymap` | MIT | File editing keyboard bindings |
| `@codemirror/merge` | MIT | Editable unified file changes |
| `@replit/codemirror-minimap` | MIT | Optional editor document overview |
| `@base-ui/react` | MIT | The primitives behind the vendored components |
| `radix-ui` | MIT | The primitives for components not yet on Base UI |
| `tailwindcss` | MIT | The utility layer those components are written in |
| `class-variance-authority` | Apache-2.0 | Variant maps in those components |
| `clsx`, `tailwind-merge` | MIT | Their `cn` class helper |
| `sonner` | MIT | Toasts |
