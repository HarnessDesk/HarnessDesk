Fixes #2330.

A project could not remember and start its dev command without spending an agent turn. Project settings now saves one local run command, shared by its worktrees; Details starts it in the conversation's checkout through terminal/open. Output, permissions, sandbox and provider selection are the existing terminal path. Stop command stops only the provider handle and retains output; a failed stop remains a running terminal with a retry.

No new process runner or unmerged dependency. PRs #2530 and #2531 were inspected.

Checks:
- Regression tests before implementation: exit 1 for missing persistence, Stop, UI controls and bounded wire validation.
- Focused server tests: exit 0, 79 tests; full protocol suite: exit 0, 609 tests.
- Focused UI integration: exit 0, 146 tests.
- Complete UI package on the independent branch snapshot: exit 0, 808 files and 10,906 tests.
- UI TypeScript: exit 0.
- Strict design audit: exit 0 after staging; design:doc: exit 0, no generated change.
- ui-system saved-run-command: exit 0, four light/dark cases; synthetic frames inspected locally.
- Layering, UI architecture and git diff --check: exit 0.
- Broader server suite attempted: retention fixture timeout (exit 1); remaining groups stopped (exit 143). Complete server-suite validation remains outstanding.
- check:push intentionally left to the parent agent, as requested.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
