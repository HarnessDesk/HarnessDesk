Fixes #2329.

A new checkout had no setup action before the first agent turn. Project settings now saves a setup command alongside the run command, and Details offers Run setup or Save setup command. Run setup on a default or explicitly armed new-worktree draft creates the checkout and runs in its terminal before any agent session or turn; existing worktrees use the same action in place. Nothing runs on mount, save, worktree creation or Send. A late checkout cannot repoint or execute under a changed draft or runtime.

Depends on the saved-command and terminal provider work for #2330; target claude/saved-run-command until that change lands. No dependency on unmerged PRs #2530 or #2531 and no new host runner.

Checks:
- New setup action, persistence and pre-turn regressions before implementation: exit 1, expected failures.
- Focused setup/draft integration tests: exit 0, 132 tests, including default isolation and the late-allocation race.
- Complete UI package on the independent branch snapshot: exit 0, 810 files and 10,912 tests.
- Full protocol suite: exit 0, 609 tests; focused server suite: exit 0, 66 tests.
- build:node: exit 0 (native iOS helper unavailable without full Xcode); UI TypeScript: exit 0.
- Strict staged design audit: exit 0; design:doc: exit 0, no generated change.
- ui-system on the branch snapshot: exit 0, ten saved-command/setup cases in light/dark, including default isolated drafts; synthetic frames inspected locally.
- Layering, UI architecture, git diff --check: exit 0.
- A broader server run on the preceding change timed out in retention (exit 1); remaining groups were stopped (exit 143). Complete server-suite validation remains outstanding.
- check:push intentionally left to the parent agent, as requested.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
