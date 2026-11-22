Fixes #2330.

A project could not remember and start its dev command without spending an agent turn. Project settings now saves one local run command, shared by its worktrees; Details starts it in the conversation's checkout through terminal/open. Output, permissions, sandbox and provider selection are the existing terminal path. Stop command stops only the provider handle and retains output; a failed stop remains a running terminal with a retry.

No new process runner or unmerged dependency. PRs #2530 and #2531 were inspected.

Checks:
- Regression tests before implementation: exit 1 for missing persistence, Stop, UI controls and bounded wire validation.
- Focused server tests: exit 0, 79 tests; full protocol suite: exit 0, 609 tests.
- Focused UI integration: exit 0, 146 tests.
- Complete UI run: 810 files and 10,909 feature-relevant tests passed; process exit 1 because the newly added, intentionally red #2329 regression was also collected. Final branch-snapshot rerun is recorded in the final report.
- UI TypeScript: exit 0.
- Strict design audit: exit 0 after staging; design:doc: exit 0, no generated change.
- ui-system saved-run-command: exit 0, four light/dark cases; synthetic frames inspected locally.
- Layering, UI architecture and git diff --check: exit 0.
- Broader server suite attempted: retention fixture timeout (exit 1); remaining groups are recorded in the final report.
- check:push intentionally left to the parent agent, as requested.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
