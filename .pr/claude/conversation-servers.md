Fixes #2326.

A conversation's running server was hidden after its launching turn. Details and an empty Browser pane now offer the agent's running server commands, printed loopback URLs, Copy URL, and Stop. Every control is bound to that conversation's runtime task registry and Browser profile; no machine-wide process discovery or killing is introduced. Known serve commands are listed while awaiting their first URL. Runtimes without background-task support have no server list.

Uses the existing task output and Browser contracts. PRs #2530 and #2531 were inspected; neither unmerged change is required. Live output is available only when the runtime supplies it.

Checks:
- Setup fetch, frozen offline-preferred install, build:node: exit 0 (native iOS helper unavailable without full Xcode).
- New selection regression before implementation: exit 1, two expected failures; final focused UI suite: exit 0, 87 tests.
- Complete UI package suite: exit 0, 809 files and 10,907 tests.
- UI TypeScript: exit 0.
- Strict design audit: exit 0; design:doc: exit 0, no generated change.
- ui-system conversation-servers: exit 0, light and dark; synthetic preview frames inspected locally.
- Layering, UI architecture, git diff --check: exit 0.
- check:push intentionally left to the parent agent, as requested.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
