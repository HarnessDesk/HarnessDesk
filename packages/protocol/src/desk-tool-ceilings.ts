import type { CeilingLevel } from './evidence.js'

/** Effects required by HarnessDesk's built-in plugin tools, keyed by plugin id and tool name. */
export const DESK_TOOL_CEILINGS: Readonly<Record<string, Readonly<Record<string, CeilingLevel>>>> = {
  git: {
    git_status: 'read', git_diff: 'read', git_log: 'read', pr_view: 'read', pr_checks: 'read', issue_view: 'read',
    pr_review: 'publish', pr_comment: 'publish', issue_comment: 'publish',
    git_push: 'publish', pr_create: 'publish', pr_update: 'publish', pr_merge: 'merge',
    pr_threads: 'read', pr_thread_settle: 'publish',
  },
  files: { read_file: 'read', list_directory: 'read' },
  search: { search_text: 'read', find_files: 'read' },
  todo: { todo_write: 'edit', todo_read: 'read' },
  team: {
    list_intents: 'read', add_intent: 'edit', claim_work: 'read', claim_next: 'read', await_work: 'read',
    await_member: 'read', check_conflicts: 'edit', complete_claim: 'read', commit_work: 'edit', run_check: 'read',
    release_claim: 'read', get_context: 'read', get_team_status: 'read', agent_message: 'edit', notify_person: 'edit',
    review_candidates: 'read', record_review: 'read', raise_finding: 'read', repair_finding: 'read',
    decide_finding: 'read', list_findings: 'read',
  },
  checkpoint: { create_checkpoint: 'edit', list_checkpoints: 'read' },
  // Asking changes nothing on disk; the Flow's `ask:` gate, not the ceiling, limits it.
  consult: { ask_agent: 'read' },
  web: { fetch_url: 'read' },
  tests: { run_tests: 'edit' },
  servers: { server_start: 'edit', server_logs: 'read', server_list: 'read', server_stop: 'edit' },
  browser: {
    picture_compare: 'read', report_play_finding: 'read', browser_open: 'edit', browser_screenshot: 'read', browser_read_page: 'read', browser_click: 'edit',
    browser_steps: 'edit', browser_pointer: 'edit', browser_key: 'edit', browser_type: 'edit', browser_fill: 'edit', browser_page: 'edit',
    browser_console: 'read', browser_network: 'read', browser_evaluate: 'edit', browser_cdp: 'edit', browser_sign_in: 'edit', browser_close: 'edit',
    // Handing the browser to the person changes nothing; the person acts, not the agent.
    browser_handoff: 'read',
  },
  computer: {
    computer_apps: 'read', computer_screenshot: 'read', computer_read: 'read',
    computer_open: 'edit', computer_click: 'edit', computer_type: 'edit', computer_key: 'edit',
    computer_scroll: 'edit', computer_drag: 'edit',
  },
  simulator: {
    ios_app_log: 'read', ios_crash_reports: 'read', ios_build: 'edit', ios_screenshots_on: 'edit',
    ios_diagnose: 'read', ios_get_appearance: 'read', ios_set_appearance: 'edit',
    ios_devices: 'read', ios_boot: 'edit', ios_install: 'edit', ios_launch: 'edit', ios_screenshot: 'read',
    ios_long_press: 'edit', ios_swipe: 'edit', ios_drag: 'edit', ios_pinch: 'edit', ios_rotate_gesture: 'edit',
    ios_text: 'edit', ios_key: 'edit', ios_button: 'edit', ios_rotate: 'edit', ios_keyboard: 'edit',
    ios_tap: 'edit', ios_tap_sequence: 'edit', ios_open_url: 'edit', ios_terminate: 'edit',
  },
  android: {
    android_swipe: 'edit', android_drag: 'edit', android_long_press: 'edit', android_pinch: 'edit', android_rotate: 'edit',
    android_open_url: 'edit', android_terminate: 'edit', android_get_appearance: 'read', android_set_appearance: 'edit',
    android_get_font_scale: 'read', android_set_font_scale: 'edit',
    android_devices: 'read', android_install: 'edit', android_launch: 'edit', android_screenshot: 'read',
    android_tap: 'edit', android_key: 'edit', android_text: 'edit', android_logcat: 'read',
  },
  // The desk's own tools, which the host offers rather than a plugin (`DESK_HOST_TOOL_OWNER` owns them). Delivering a
  // finished file copies it into the desk's own store; nothing in the project changes.
  harnessdesk: { deliver_files: 'read' },
}

/** The owner of the tools the host offers itself: a colon is never in a plugin's id, so no plugin can answer to it. */
export const DESK_HOST_TOOL_OWNER = 'harnessdesk:desk'

/** The built-in tools that exercise the app in a test checkout. */
export const testRunTool = (plugin: string, tool: string): boolean =>
  (plugin === 'simulator' && tool === 'ios_build') ||
  ['servers', 'tests', 'browser'].includes(plugin) && DESK_TOOL_CEILINGS[plugin]?.[tool] === 'edit'

/**
 * Set on a hook's invocation by the host for the tool it resolved: this call only looks. A symbol, so it stays in the
 * host's own process and nothing an agent sends can carry it.
 */
export const DESK_TOOL_INSPECTION = Symbol('deskToolInspection')
