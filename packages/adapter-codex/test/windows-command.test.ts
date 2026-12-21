import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { CodexAppServer, CodexProtocol } from '@harnessdesk/codex'

import { CodexCatalog } from '../src/catalog.js'
import { mapCommandApproval } from '../src/mapping/approvals.js'
import { mapItem } from '../src/mapping/items.js'
import { sessionOptions, type Catalog, type ThreadState } from '../src/mapping/options.js'
import { isWindowsFolder, typedCommand } from '../src/mapping/windows-command.js'

// What Codex sent on a Windows desk, observed in the round-2 phone test (#2699): its words joined with POSIX
// quoting, so the quoted path doubles every backslash.
const SENT = '"C:\\\\Windows\\\\System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe" -Command Get-Date'
const TYPED = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe -Command Get-Date'
const PROJECT = 'C:\\Users\\Jane\\acme'

test('a Windows command reads as typed, each backslash once (#2699)', () => {
  assert.equal(typedCommand(SENT, PROJECT), TYPED)
  // A word with a space keeps its quotes; a single-quoted word, as newer quoting writes it, reads the same.
  assert.equal(
    typedCommand(`'C:\\Program Files\\PowerShell\\7\\pwsh.exe' -Command 'Get-ChildItem -Force'`, PROJECT),
    '"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -Command "Get-ChildItem -Force"',
  )
  // A quote inside a word is escaped the way Windows reads it back.
  assert.equal(typedCommand(`powershell.exe -Command 'Write-Output "hi"'`, PROJECT), 'powershell.exe -Command "Write-Output \\"hi\\""')
  assert.equal(typedCommand('git status', PROJECT), 'git status')
})

test('only a plain quoted join is rewritten, and only in a Windows folder', () => {
  // A POSIX folder: exactly as sent.
  assert.equal(typedCommand(SENT, '/Users/jane/acme'), SENT)
  assert.equal(typedCommand(`/bin/zsh -lc 'ls -la'`, '/w'), `/bin/zsh -lc 'ls -la'`)
  // Anything the quoting would never write bare is not such a join, and is left alone: a pipe, a variable, a bare
  // backslash, an escape it does not make, an unclosed quote.
  for (const sent of [
    'Get-ChildItem | Select-Object Name',
    'echo $HOME',
    'dir C:\\Users',
    '"C:\\Windows\\n"',
    '"unclosed',
  ]) assert.equal(typedCommand(sent, PROJECT), sent, sent)
  assert.ok(isWindowsFolder('C:/w') && isWindowsFolder('\\\\server\\share') && !isWindowsFolder('/w') && !isWindowsFolder(null))
})

const params = (
  extra: Partial<CodexProtocol.v2.CommandExecutionRequestApprovalParams>,
): CodexProtocol.v2.CommandExecutionRequestApprovalParams => ({
  kind: 'command', threadId: 't1', turnId: 'turn-1', itemId: 'item-1', startedAtMs: 1, environmentId: null, ...extra,
})

test('a Windows approval, its parsed actions and its history row all show the command as typed (#2699)', () => {
  const { approval } = mapCommandApproval('r1', params({
    command: SENT,
    cwd: PROJECT,
    commandActions: [{ type: 'unknown', command: SENT }],
  }))
  assert.equal(approval.type, 'command')
  if (approval.type !== 'command') return
  assert.equal(approval.command, TYPED)
  assert.deepEqual(approval.actions, [{ type: 'unknown', command: TYPED }])

  const item = mapItem({
    type: 'commandExecution', id: 'c1', command: SENT, cwd: PROJECT, processId: null, source: 'agent', status: 'completed',
    commandActions: [{ type: 'unknown', command: SENT }], aggregatedOutput: null, exitCode: 0, durationMs: 10,
  } as unknown as Parameters<typeof mapItem>[0])
  assert.equal(item.type, 'command')
  if (item.type !== 'command') return
  assert.equal(item.command, TYPED)
  assert.equal(item.actions[0]?.command, TYPED)
})

const server = (answer: () => Promise<unknown>): { server: CodexAppServer; asked: string[] } => {
  const asked: string[] = []
  const reply: Record<string, () => Promise<unknown>> = {
    'model/list': async () => ({ data: [] }),
    'collaborationMode/list': async () => ({ data: [] }),
    'permissionProfile/list': async () => ({ data: [{ id: ':workspace', description: null, allowed: true }] }),
    'configRequirements/read': async () => ({ requirements: null }),
    'config/read': async () => ({ config: { apps: null } }),
    'windowsSandbox/readiness': answer,
  }
  return {
    asked,
    server: { request: (method: string) => { asked.push(method); return reply[method]!() } } as unknown as CodexAppServer,
  }
}

test('the catalog asks whether the Windows sandbox is set up on Windows only, and a Codex that cannot say is no answer', async () => {
  const windows = server(async () => ({ status: 'notConfigured' }))
  assert.equal((await new CodexCatalog(windows.server, 'win32').load(PROJECT)).windowsSandbox, 'notConfigured')
  assert.ok(windows.asked.includes('windowsSandbox/readiness'))

  const mac = server(async () => ({ status: 'notConfigured' }))
  assert.equal((await new CodexCatalog(mac.server, 'darwin').load('/w')).windowsSandbox, undefined)
  assert.ok(!mac.asked.includes('windowsSandbox/readiness'))

  const older = server(async () => { throw new Error('method not found') })
  assert.equal((await new CodexCatalog(older.server, 'win32').load(PROJECT)).windowsSandbox, undefined)
})

const state: ThreadState = {
  cwd: PROJECT, workspaceRoots: [PROJECT], model: 'gpt-6.2-sol', modelProvider: 'openai', effort: null,
  approvalPolicy: 'on-request', approvalsReviewer: 'user', permissions: ':workspace', sandbox: null, serviceTier: null,
  mode: 'default',
}

const workspaceChoice = (catalog: Catalog) => {
  const option = sessionOptions(state, catalog).find((one) => one.id === 'permissions')
  assert.ok(option && option.type === 'select')
  const choice = option.choices.find((one) => one.value === ':workspace')
  assert.ok(choice)
  return choice
}

test('Workspace write says it asks before each edit where the Windows sandbox is not ready (#2699)', () => {
  const base: Catalog = {
    models: [], modes: [],
    profiles: [{ id: ':read-only', description: null, allowed: true }, { id: ':workspace', description: null, allowed: true }],
  }
  assert.equal(workspaceChoice(base).description, 'Can edit files inside the project.')
  assert.equal(workspaceChoice({ ...base, windowsSandbox: 'ready' }).description, 'Can edit files inside the project.')
  const unset = workspaceChoice({ ...base, windowsSandbox: 'notConfigured' })
  assert.equal(unset.label, 'Workspace write')
  assert.match(unset.description ?? '', /^Asks before each edit on this computer: .*not set up\.$/)
  assert.match(workspaceChoice({ ...base, windowsSandbox: 'updateRequired' }).description ?? '', /needs an update\.$/)
})

test('the Permissions list says once, in view, that Workspace write asks on this computer', () => {
  const base: Catalog = {
    models: [], modes: [],
    profiles: [{ id: ':read-only', description: null, allowed: true }, { id: ':workspace', description: null, allowed: true }],
  }
  const notes = (catalog: Catalog) => sessionOptions(state, catalog).find((one) => one.id === 'permissions')?.notes
  assert.equal(notes(base), undefined)
  assert.equal(notes({ ...base, windowsSandbox: 'ready' }), undefined)
  assert.deepEqual(notes({ ...base, windowsSandbox: 'notConfigured' }),
    ['Workspace write asks before each edit on this computer: the agent\'s Windows sandbox is not set up.'])
  assert.deepEqual(notes({ ...base, windowsSandbox: 'updateRequired' }),
    ['Workspace write asks before each edit on this computer: the agent\'s Windows sandbox needs an update.'])
  // A desk that does not offer Workspace write has nothing to say about it.
  assert.equal(notes({ ...base, profiles: [base.profiles[0]!], windowsSandbox: 'notConfigured' }), undefined)
})
