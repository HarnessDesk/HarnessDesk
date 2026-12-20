import assert from 'node:assert/strict'
import { test } from 'node:test'
import { approvalId, sessionId, type Approval, type ApprovalOption } from '@harnessdesk/protocol'

import { assessApproval, commandNeedsCaution, lowRiskCommandKind } from '../src/phone-thread.js'
import { commandForApproval, commandTitle, powerShellScript, unwrapPhoneCommand } from '../src/phone-redact.js'

// A Windows desk, as the Codex adapter now shows its commands: as typed, each backslash once (#2699).
const PROJECT = 'C:\\Users\\Jane\\acme'
const HOME = 'C:\\Users\\Jane'
const PS = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
const run = (script: string): string => `${PS} -Command ${script}`

test('PowerShell’s own reads inside the project are reads (#2699)', () => {
  for (const script of [
    'Get-Date',
    'Get-Location',
    'Get-ChildItem',
    '"Get-ChildItem -Force"',
    'Get-ChildItem -Recurse -Name -Filter *.ts',
    'gci src',
    'dir .\\src',
    'Get-Content README.md',
    `"Get-Content -Path 'docs\\a b.md' -TotalCount 40"`,
    'cat package.json',
    'Test-Path src\\index.ts',
    'Select-String TODO src\\a.ts',
    '"Select-String -Pattern \'needle\' -Path src\\a.ts -SimpleMatch"',
    `Get-Item ${PROJECT}\\src`,
    'Get-Date -Format yyyy-MM-dd',
  ]) assert.equal(lowRiskCommandKind(run(script), PROJECT), 'read', script)
  // By PowerShell's plain name too, and with only the options that quiet its start.
  assert.equal(lowRiskCommandKind('powershell.exe -NoProfile -NonInteractive -Command Get-Date', PROJECT), 'read')
  assert.equal(lowRiskCommandKind('"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -c Get-Location', PROJECT), 'read')
})

test('everything else PowerShell is handed stays for the closer look', () => {
  for (const command of [
    // What writes, deletes, runs or reaches the network.
    run('Remove-Item src'),
    run('"Set-Content a.txt hi"'),
    run('"Invoke-WebRequest https://acme.dev"'),
    run('npm test'),
    // More than one command, a pipe, a variable, a sub-expression, a call, a comment.
    run('"Get-Date; Remove-Item src"'),
    run('"Get-ChildItem | Remove-Item"'),
    run('"Get-Content $env:USERPROFILE\\.ssh\\id_rsa"'),
    run('"Get-Content (Get-Item a)"'),
    run('"& Get-Date"'),
    run('"Get-Date # note"'),
    // Places outside the project, or that hold a credential.
    run('Get-Content ..\\other\\a.txt'),
    run('Get-Content C:\\Windows\\win.ini'),
    run('Get-ChildItem \\\\server\\share'),
    run('Get-ChildItem ~'),
    run('Get-ChildItem Env:'),
    run('Get-ChildItem HKLM:\\Software'),
    run('Get-Content .env'),
    run('Get-Content .ENV'),
    run('Get-Content certs\\site.pem'),
    // Other spellings Windows reads as a secret file: a bracket wildcard, trailing dots or spaces, a short name.
    run(`"Get-Content '[.]env'"`),
    run(`"Get-Content -Path 'certs\\site.[p]em'"`),
    run(`"Get-Content -LiteralPath '[.]env'"`),
    run(`"Get-ChildItem -Filter '[.]env*'"`),
    run('Get-Content .env.'),
    run(`"Get-Content '.env '"`),
    run(`"Get-Content 'certs\\site.pem. .'"`),
    run('"Get-Content \'ENV~1\'"'),
    run(`"Get-Content 'docs\\SECRET~1.TXT'"`),
    run(`"Get-Content '.e[n]v'"`),
    run(`"Get-Content 'certs\\site.pem.'"`),
    run(`"Get-Content 'certs\\site.pem '"`),
    // A typographic quote ends a PowerShell string, so the words after it would run.
    run(`"Get-Content 'a’; Remove-Item -Recurse src; ’b'"`),
    run(`"Get-Content ‘a’; Remove-Item src"`),
    run('Select-String -Pattern "x”; Remove-Item src; “y" -Path a.txt'),
    run('"Select-String -Pattern \\"x”; Remove-Item src; “y\\" -Path a.txt"'),
    run(`Get-Item ${HOME}\\other`),
    // A wildcard where a file is named, a parameter not listed, an abbreviated one, a value joined with a colon.
    run('Get-Content *.ts'),
    run('"Get-ChildItem -Rec"'),
    run('"Get-Content -Path:a.txt"'),
    run('"Get-Content -Stream x a.txt"'),
    // Other ways to hand PowerShell a script, and a program path that is not where Windows keeps it.
    `${PS} -EncodedCommand R2V0LURhdGU=`,
    `${PS} -ExecutionPolicy Bypass -Command Get-Date`,
    `${PS} -File script.ps1`,
    'C:\\Tools\\powershell.exe -Command Get-Date',
    // Codex's own quoting, before the adapter reads it back, doubles each backslash: never read as PowerShell's home.
    '"C:\\\\Windows\\\\System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe" -Command Get-Date',
  ]) assert.equal(lowRiskCommandKind(command, PROJECT), null, command)
})

test('the warning mark: PowerShell runs whatever it is handed, so only its known reads go without one', () => {
  assert.equal(commandNeedsCaution(run('Get-ChildItem'), PROJECT), false)
  assert.equal(commandNeedsCaution(run('Remove-Item src'), PROJECT), true)
  assert.equal(commandNeedsCaution(run('npm test'), PROJECT), true)
})

test('a PowerShell command whose words cannot be split is still PowerShell, and keeps the mark', () => {
  for (const command of [
    run('"Get-Content \\"a.txt\\""'),
    run('"Get-Date\nRemove-Item src"'),
    '"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -c "Get-Content \\"a.txt\\""',
    'pwsh -c "Get-Date',
  ]) {
    assert.equal(powerShellScript(command, true), null, command)
    assert.equal(lowRiskCommandKind(command, PROJECT), null, command)
    assert.equal(commandNeedsCaution(command, PROJECT), true, command)
    // Shown whole, as any wrapper that cannot be read is.
    assert.equal(unwrapPhoneCommand(command), command.trim(), command)
  }
  // Anything else whose words cannot be split is left to the shell's rule.
  assert.equal(powerShellScript('git log --format="a\\"b"', true), undefined)
})

const allow: ApprovalOption = { id: 'allow', label: 'Allow once', intent: 'approve' }
const forSession: ApprovalOption = { id: 'session', label: 'Allow for this session', intent: 'approveAlways', grant: 'session-tool' }
const deny: ApprovalOption = { id: 'deny', label: 'Deny', intent: 'deny' }
const ask = (command: string): Approval => ({
  id: approvalId('ap-ps'), sessionId: sessionId('s1'), requestedAt: 1, type: 'command', command, cwd: PROJECT, actions: [],
  options: [allow, forSession, deny],
})

test('a PowerShell read can be allowed for the session from the phone; anything else, once (#2699)', () => {
  const context = { home: HOME, seat: 'Agent A' }
  const read = assessApproval(ask(run('"Get-ChildItem -Force"')), PROJECT, context)!
  assert.equal(read.turn.highRisk, false)
  assert.equal(read.turn.sessionGrant, 'Allow for this session')
  assert.equal(read.options.session, forSession)
  // The card shows the script PowerShell runs, as it shows a shell's.
  assert.equal(read.turn.command, 'Get-ChildItem -Force')

  const write = assessApproval(ask(run('"Remove-Item src -Recurse"')), PROJECT, context)!
  assert.equal(write.turn.highRisk, true)
  assert.equal(write.turn.sessionGrant, undefined)
  assert.equal(write.turn.caution, true)
})

test('a PowerShell command is shown by its script, its folders said as . and ~, and whole when its options cannot be read', () => {
  assert.equal(powerShellScript(run('Get-Date')), 'Get-Date')
  assert.equal(powerShellScript('git status'), undefined)
  assert.equal(powerShellScript(`${PS} -File x.ps1`), null)
  assert.equal(unwrapPhoneCommand(`${PS} -File x.ps1`), `${PS} -File x.ps1`, 'an unread wrapper is shown whole, not hidden')
  assert.equal(commandTitle(run('"Get-ChildItem -Force"')), 'Get-ChildItem')
  const shown = commandForApproval(run(`"Get-Content ${PROJECT}\\src\\a.ts ${HOME}\\notes.txt"`), PROJECT, HOME, () => false)
  assert.deepEqual(shown, { text: 'Get-Content .\\src\\a.ts ~\\notes.txt', whole: true })
})
