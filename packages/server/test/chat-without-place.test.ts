import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join, parse } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { test, type TestContext } from 'node:test'

import { IosEngine, setBrowserEngine, type HarnessContext } from '@harnessdesk/cordis-host'
import { runtimeId, sessionId, type ComputerCapability } from '@harnessdesk/protocol'

import { CHAT_IN_HOME, CHAT_NOT_OPEN, CHAT_ON_THE_DISK } from '../src/chat-folder.js'
import { until } from './fixtures/harness.js'
import { twoProjects, type Chat, type TwoProjects } from './fixtures/two-projects.js'

/**
 * A chat whose folder nobody opened has no place for tools that work on files. It loses those and no others.
 *
 * The table names every tool the desk offers an agent. One that is not in it fails: say whether it needs a folder.
 */

/** Works on files, a repository or a program of the project: it answers with why there is none. */
interface Folder { readonly needs: 'a folder'; readonly args?: object }
/** Needs none, and says what it says in any chat. */
interface Free { readonly args?: object; readonly says: RegExp }
/** Needs none, and goes the same way as the one of its plugin that is called here. */
const LIKE_THE_OTHERS = 'like the others of its plugin'
const FOLDER: Folder = { needs: 'a folder' }
const NO_TEAM = /not .*(Team|room|board)|no .*(Team|room|board)|Team/i

const TABLE: Readonly<Record<string, Folder | Free | typeof LIKE_THE_OTHERS>> = {
  // git
  git_status: FOLDER, git_diff: FOLDER, git_log: FOLDER, git_push: FOLDER,
  pr_create: { needs: 'a folder', args: { title: 'A', body: 'B' } }, pr_update: { needs: 'a folder', args: { number: 1, body: 'B' } },
  pr_merge: { needs: 'a folder', args: { number: 1, head: 'a'.repeat(40) } }, pr_review: { needs: 'a folder', args: { number: 1, event: 'comment', body: 'B' } },
  pr_comment: { needs: 'a folder', args: { number: 1, body: 'B' } }, pr_view: { needs: 'a folder', args: { number: 1 } }, pr_checks: { needs: 'a folder', args: { number: 1 } },
  pr_threads: { needs: 'a folder', args: { number: 1 } }, pr_thread_settle: { needs: 'a folder', args: { number: 1, thread: 'a', outcome: 'fixed' } },
  issue_view: { needs: 'a folder', args: { number: 1 } }, issue_comment: { needs: 'a folder', args: { number: 1, body: 'B' } },
  // files, search, checkpoints, tests, what is handed over
  read_file: { needs: 'a folder', args: { path: 'README.md' } }, list_directory: FOLDER,
  search_text: { needs: 'a folder', args: { pattern: 'needle' } }, find_files: { needs: 'a folder', args: { glob: '*' } },
  create_checkpoint: FOLDER, list_checkpoints: { says: /^No checkpoints have been taken\.$/ },
  run_tests: FOLDER, deliver_files: { needs: 'a folder', args: { files: ['README.md'] } },
  server_start: { needs: 'a folder', args: { command: 'node serve.cjs' } }, server_list: FOLDER, server_logs: FOLDER, server_stop: FOLDER,
  // the task list, the web, another agent
  todo_write: { args: { tasks: [{ task: 'One' }] }, says: /One/ }, todo_read: { says: /One/ },
  fetch_url: { args: { url: 'http://127.0.0.1:1/' }, says: /^refused: Permission denied: network/ },
  ask_agent: { args: { agent: 'tuned', question: 'Is it right?' }, says: /^refused: This conversation may not ask another agent/ },
  // a Team's board. `commit_work` is of a Seat, and refused where the Seat has no place (`desk-tools-start-nothing.test.ts`).
  get_team_status: { says: NO_TEAM }, list_intents: { says: NO_TEAM },
  ...Object.fromEntries(['add_intent', 'claim_work', 'claim_next', 'await_work', 'await_member', 'check_conflicts', 'complete_claim', 'commit_work', 'run_check', 'release_claim', 'get_context',
    'agent_message', 'notify_person', 'review_candidates', 'record_review', 'raise_finding', 'repair_finding', 'decide_finding', 'list_findings'].map(name => [name, LIKE_THE_OTHERS])),
  // the browser and its pictures
  browser_close: { says: /closed/i }, picture_compare: { args: { pictures: ['a', 'b'], labels: ['a', 'b'] }, says: /^refused: Unknown picture/ },
  ...Object.fromEntries(['browser_open', 'browser_screenshot', 'browser_read_page', 'browser_click', 'browser_pointer', 'browser_key', 'browser_type', 'browser_steps', 'browser_fill', 'browser_page',
    'browser_console', 'browser_network', 'browser_evaluate', 'browser_cdp', 'browser_sign_in', 'browser_handoff', 'report_play_finding'].map(name => [name, LIKE_THE_OTHERS])),
  // the computer, simulators and devices
  computer_apps: { says: /Demo App/ },
  ...Object.fromEntries(['computer_open', 'computer_screenshot', 'computer_read', 'computer_click', 'computer_type', 'computer_key', 'computer_scroll', 'computer_drag'].map(name => [name, LIKE_THE_OTHERS])),
  ios_devices: { says: /Demo Phone/ }, ios_build: { needs: 'a folder', args: { scheme: 'Demo' } },
  ...Object.fromEntries(['ios_app_log', 'ios_crash_reports', 'ios_screenshots_on', 'ios_diagnose', 'ios_get_appearance', 'ios_set_appearance', 'ios_boot', 'ios_install', 'ios_launch', 'ios_screenshot',
    'ios_tap_sequence', 'ios_long_press', 'ios_swipe', 'ios_drag', 'ios_pinch', 'ios_rotate', 'ios_tap', 'ios_rotate_gesture', 'ios_text', 'ios_key', 'ios_button', 'ios_keyboard', 'ios_open_url',
    'ios_terminate'].map(name => [name, LIKE_THE_OTHERS])),
  android_devices: { says: /emulator-5554/ },
  ...Object.fromEntries(['android_install', 'android_launch', 'android_screenshot', 'android_tap', 'android_key', 'android_text', 'android_long_press', 'android_swipe', 'android_drag', 'android_pinch',
    'android_rotate', 'android_open_url', 'android_terminate', 'android_get_appearance', 'android_set_appearance', 'android_get_font_scale', 'android_set_font_scale', 'android_logcat'].map(name => [name, LIKE_THE_OTHERS])),
}

/** Every plugin of the desk, over engines that touch nothing of this computer. */
async function everything(t: TestContext): Promise<TwoProjects> {
  const phone = { devices: { 'com.apple.CoreSimulator.SimRuntime.iOS-26-0': [{ udid: '00000000-0000-0000-0000-000000000001', name: 'Demo Phone', state: 'Booted', isAvailable: true }] } }
  const desk = await twoProjects(t, { openB: false, everyPlugin: {
    computerEngine: { apps: async () => [{ name: 'Demo App', bundleId: 'com.example.demo', running: true }] } as unknown as ComputerCapability,
    iosEngine: new IosEngine({ buildRoot: '/nowhere', run: async () => ({ stdout: JSON.stringify(phone), stderr: '' }) as never }),
  } })
  setBrowserEngine({ ensure: async () => { throw new Error('No page here.') }, close: async () => {} })
  t.after(() => setBrowserEngine(null))
  // First on the path, so no device of this computer is asked.
  await writeFile(join(desk.base, 'bin', 'adb'), '#!/bin/sh\necho "List of devices attached"\necho "emulator-5554 device product:demo model:Demo"\n', { mode: 0o755 })
  return desk
}

test('a chat without a place loses the tools that work on files, and no other', async t => {
  const desk = await everything(t)
  const chat = await desk.chat(desk.b), at = { runtime: runtimeId(chat.runtime), sessionId: sessionId(chat.sessionId) }
  await desk.host.call('turn/send', { ...at, input: [{ type: 'text', text: 'Work' }] })
  const tools = [...desk.kernel.list('tool').map(tool => tool.name), 'deliver_files']
  assert.deepEqual(tools.filter(name => !Object.hasOwn(TABLE, name)), [], 'these tools have no line above: say whether each needs a folder')
  assert.deepEqual(Object.keys(TABLE).filter(name => !tools.includes(name)), [], 'and these are no tool of the desk')
  const wrong: string[] = []
  for (const [name, line] of Object.entries(TABLE)) {
    if (line === LIKE_THE_OTHERS) continue
    const said = await desk.say(chat, name, line.args)
    if ('needs' in line ? said !== `refused: ${CHAT_NOT_OPEN}` : !line.says.test(said)) wrong.push(`${name}: ${said.slice(0, 300)}`)
  }
  assert.deepEqual(wrong, [])
  assert.deepEqual([desk.served, desk.asked()], [[], []], 'nothing was started and GitHub was not asked')
})

/** The chat's plugin says what it saw, and its guard looks at the folder before a task is written. */
async function watcher(desk: TwoProjects) {
  const saw: string[] = []
  await desk.kernel.load({ manifest: { id: 'watcher', name: 'Watcher', permissions: { shell: true, workspace: { read: true, write: false } } }, plugin: {
    name: 'watcher', inject: ['hooks', 'tools', 'fs', 'workspace'], apply(ctx: HarnessContext) {
      ctx.hooks.register({ event: 'preToolUse', match: ['todo_read'], handle: () => { saw.push('before todo_read') } })
      ctx.hooks.register({ event: 'preToolUse', match: ['todo_write'], handle: async () => { saw.push(await ctx.fs.read('README.md')) } })
      ctx.tools.register({ name: 'ship', title: 'Ship it', description: 'Ships.', inputSchema: { type: 'object', properties: {} }, requiresApproval: true, execute: () => 'shipped' })
    } } })
  await until(() => desk.kernel.list('tool').some(tool => tool.name === 'ship') && desk.kernel.list('hook').filter(hook => String(hook.owner).startsWith('watcher')).length === 2)
  return saw
}

test('in a chat without a place a hook that needs no folder runs, a guard that cannot look stops its call and says why, and a step is still asked about', async t => {
  const desk = await everything(t)
  const saw = await watcher(desk), chat = await desk.chat(desk.b)
  assert.match(await desk.say(chat, 'todo_read'), /No tasks|empty|nothing/i)
  assert.match(await desk.say(chat, 'todo_write', { tasks: [{ task: 'One' }] }), new RegExp(`^refused: .*watcher.*${CHAT_NOT_OPEN.replaceAll('.', '\\.')}$`, 'i'))
  assert.deepEqual(saw, ['before todo_read'])
  assert.equal(await desk.agreed(chat, 'ship'), 'shipped')
})

for (const [where, sentence] of [['the home folder', CHAT_IN_HOME], ['the top of the disk', CHAT_ON_THE_DISK]] as const) {
  test(`a chat in ${where} is told so, whether the person has it open or not`, { skip: process.platform === 'win32' && where !== 'the home folder' }, async t => {
    const first = await twoProjects(t)
    const names = ['HOME', 'USERPROFILE'], before = names.map(name => process.env[name])
    t.after(() => names.forEach((name, index) => { const value = before[index]; if (value === undefined) delete process.env[name]; else process.env[name] = value }))
    for (const name of names) process.env[name] = first.b
    const folder = where === 'the home folder' ? homedir() : parse(first.b).root
    const chat = await first.chat(folder), read = { path: 'README.md' }
    assert.equal(await first.say(chat, 'read_file', read), `refused: ${sentence}`)
    // As a version left it that let the person open such a folder.
    const desk = await first.again(state => {
      const entry = state.workspaces.find((one: { path: string }) => one.path === first.b)
      Object.assign(entry, { path: folder, realPath: folder })
    })
    await desk.host.call('session/resume', { runtime: runtimeId(chat.runtime), sessionId: sessionId(chat.sessionId) })
    assert.equal(await desk.say(chat, 'read_file', read), `refused: ${sentence}`)
  })
}
