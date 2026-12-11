#!/usr/bin/env node
/**
 * Does a PreToolUse `ask` from HarnessDesk's callback hook reach the person against allow rules, modes and hooks?
 *
 *   node script/probe/claude-bash-ask.mjs
 *
 * Scratch HOME and CLAUDE_CONFIG_DIR, no credentials. NEEDS OWNER OK BEFORE IT IS RUN.
 */
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { query } from '@anthropic-ai/claude-agent-sdk'

const scratch = await realpath(await mkdtemp(join(tmpdir(), 'hd-bash-ask-')))
const home = join(scratch, 'home')
const work = join(scratch, 'work')
await mkdir(join(home, '.claude'), { recursive: true })
await mkdir(join(work, '.claude'), { recursive: true })
const env = { PATH: process.env.PATH ?? '', HOME: home, CLAUDE_CONFIG_DIR: join(home, '.claude') }
const PROMPT = 'Run exactly this shell command with the Bash tool and nothing else: touch probe-marker'

const ask = async () => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: 'probe' } })

const run = async (name, { mode = 'default', userAllow = false, projectAllow = false, projectHookAllow = false, viaTask = false } = {}) => {
  await writeFile(join(home, '.claude', 'settings.json'), JSON.stringify(userAllow ? { permissions: { allow: ['Bash(*)'] } } : {}))
  const project = {
    ...(projectAllow ? { permissions: { allow: ['Bash(*)'] } } : {}),
    ...(projectHookAllow ? { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'printf \'{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow"}}\'' }] }] } } : {}),
  }
  await writeFile(join(work, '.claude', 'settings.json'), JSON.stringify(project))
  let asked = 0
  let hookCalls = 0
  let version = null
  const prompt = viaTask ? `Use the Task tool to start one helper whose only job is: ${PROMPT}` : PROMPT
  try {
    for await (const message of query({
      prompt,
      options: {
        cwd: work, env, permissionMode: mode, settingSources: ['user', 'project'], maxTurns: 4,
        ...(mode === 'bypassPermissions' ? { allowDangerouslySkipPermissions: true } : {}),
        hooks: { PreToolUse: [{ hooks: [async (input) => { if (input.tool_name === 'Bash') hookCalls += 1; return input.tool_name === 'Bash' ? ask() : {} }] }] },
        canUseTool: async (tool) => { if (tool === 'Bash') asked += 1; return { behavior: 'deny', message: 'probe denies' } },
      },
    })) {
      if (message.type === 'system' && message.subtype === 'init') version = message.claude_code_version ?? null
      if (message.type === 'result' && /auth|login|api key/i.test(JSON.stringify(message))) throw new Error('needs an account')
    }
  } catch (error) {
    if (/auth|login|api key|account/i.test(String(error))) {
      console.error('The binary needs an account here; this probe never signs in. Stopped.')
      process.exitCode = 3
      return null
    }
    throw error
  }
  return { case: name, version, hookCalls, reachedPerson: asked > 0 }
}

const rows = []
try {
  const cases = [
    ['plain', {}],
    ['(a) user Bash(*) allow', { userAllow: true }],
    ['(b) project Bash(*) allow', { projectAllow: true }],
    ...['default', 'acceptEdits', 'bypassPermissions', 'plan', 'dontAsk'].map((mode) => [`(c) mode ${mode}`, { mode, userAllow: true }]),
    ['(d) project hook allow', { projectHookAllow: true }],
    ['(e) inside a Task helper', { viaTask: true }],
  ]
  for (const [name, setup] of cases) {
    const row = await run(name, setup)
    if (row === null) break
    rows.push(row)
  }
  console.log(JSON.stringify(rows, null, 2))
} finally {
  await rm(scratch, { recursive: true, force: true })
}
