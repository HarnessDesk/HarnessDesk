import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { cliSignInMethods } from '@harnessdesk/adapter-acp'

import { KNOWN_AGENTS } from '../src/installs/known-agents.js'
import { finishesOnPhone } from '../src/phone-signin.js'

/** docs/phone-sign-in.md tells a person which agents a phone can sign in. This keeps that true of what each one declares. */
const DOCS: Record<string, string> = {
  gemini: 'Gemini CLI', openclaw: 'OpenClaw', opencode: 'OpenCode', cline: 'Cline', hermes: 'Hermes Agent', 'codebuddy-code': 'CodeBuddy Code',
  kimi: 'Kimi CLI', 'pi-acp': 'pi', 'grok-build': 'Grok Build, earlier CLI', 'github-copilot-cli': 'GitHub Copilot', 'antigravity-acp': 'Antigravity',
  'claude-code': 'Claude Code', cursor: 'Cursor', dsh: 'DeepSeek Harness', devin: 'Devin',
}

test('the agents the docs say a phone can sign in are the ones that declare a way it can finish', async () => {
  const page = await readFile(new URL('../../../../docs/phone-sign-in.md', import.meta.url), 'utf8')
  const rows = page.split('\n').filter(line => /^\| .* \| (Yes|No) \| /.test(line)).map(line => line.split('|').map(cell => cell.trim()))
  assert.ok(rows.length > 10)
  const inDocs = (name: string): string | undefined => rows.find(row => row[1] === name || row[1]!.split(', ').includes(name))?.[2]
  for (const agent of KNOWN_AGENTS) {
    const name = DOCS[agent.id]
    assert.ok(name, `${agent.id} is not in the table in docs/phone-sign-in.md`)
    const can = cliSignInMethods(agent.auth?.login).some(finishesOnPhone)
    assert.equal(inDocs(name), can ? 'Yes' : 'No', name)
    // A phone's start is refused while an agent cannot say whether it is signed in, so one it can sign in must be able to.
    if (can) assert.ok(agent.auth?.status, `${name} has no command that says whether it is signed in`)
  }
})
