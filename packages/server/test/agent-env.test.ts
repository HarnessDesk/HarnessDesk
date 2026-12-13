import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { AcpRuntime } from '@harnessdesk/adapter-acp'

import {
  AGENT_ENV_ALLOW_VAR,
  AGENT_ENV_POLICY_VAR,
  agentBaseEnvironment,
  agentEnvPolicy,
  agentEnvSettings,
  agentSettingsEnv,
} from '../src/agent-env.js'
import { tempDir } from './scratch.js'

/**
 * Every agent used to start with the whole of the desk's environment, so a
 * desk launched from a terminal handed Claude Code the OpenAI key, Codex the
 * Anthropic key, and every one of them `GH_TOKEN`. These pin the allowlist
 * that replaced it. Values are placeholders; nothing here is a real key.
 */

const HOST = {
  PATH: '/usr/local/bin:/usr/bin:/bin',
  HOME: '/home/jane',
  LANG: 'en_US.UTF-8',
  LC_ALL: 'en_US.UTF-8',
  TERM: 'xterm-256color',
  HTTPS_PROXY: 'http://proxy.example.com:3128',
  no_proxy: 'localhost',
  SystemRoot: 'C:\\Windows',
  ANTHROPIC_API_KEY: 'placeholder-anthropic', // hd-secrets-ok: placeholder
  OPENAI_API_KEY: 'placeholder-openai',
  XAI_API_KEY: 'placeholder-xai',
  GEMINI_API_KEY: 'placeholder-gemini',
  DEEPSEEK_API_KEY: 'placeholder-deepseek', // hd-secrets-ok: placeholder
  GH_TOKEN: 'placeholder-github',
  AWS_SECRET_ACCESS_KEY: 'placeholder-aws',
  HDB_CANARY_SECRET: 'placeholder-canary',
} as const

const VENDOR_KEYS = ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'XAI_API_KEY', 'GEMINI_API_KEY', 'DEEPSEEK_API_KEY'] as const

test('each known agent sees its own vendor key and no other', () => {
  const own: Record<string, string> = {
    claudecode: 'ANTHROPIC_API_KEY',
    codex: 'OPENAI_API_KEY',
    grok: 'XAI_API_KEY',
    geminicli: 'GEMINI_API_KEY',
    deepseek: 'DEEPSEEK_API_KEY',
  }
  for (const [brand, key] of Object.entries(own)) {
    const env = agentBaseEnvironment(HOST, { brand })
    assert.equal(env[key], HOST[key as keyof typeof HOST], `${brand} keeps ${key}`)
    for (const other of VENDOR_KEYS.filter((name) => name !== key)) {
      assert.equal(env[other], undefined, `${brand} must not see ${other}`)
    }
    assert.equal(env['GH_TOKEN'], undefined, `${brand} must not see GH_TOKEN`)
    assert.equal(env['AWS_SECRET_ACCESS_KEY'], undefined, `${brand} must not see AWS keys`)
    assert.equal(env['HDB_CANARY_SECRET'], undefined, `${brand} must not see an unknown variable`)
  }
})

test('what a program needs to run is kept, in any case', () => {
  const env = agentBaseEnvironment(HOST, { brand: 'claudecode' })
  for (const name of ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TERM', 'HTTPS_PROXY', 'no_proxy', 'SystemRoot']) {
    assert.equal(env[name], HOST[name as keyof typeof HOST], name)
  }
})

test('a Claude row on Bedrock keeps the AWS variables, and only then', () => {
  assert.equal(agentBaseEnvironment(HOST, { brand: 'claudecode' })['AWS_SECRET_ACCESS_KEY'], undefined)
  const bedrock = agentBaseEnvironment({ ...HOST, CLAUDE_CODE_USE_BEDROCK: '1' }, { brand: 'claudecode' })
  assert.equal(bedrock['AWS_SECRET_ACCESS_KEY'], HOST.AWS_SECRET_ACCESS_KEY)
  assert.equal(agentBaseEnvironment({ ...HOST, CLAUDE_CODE_USE_BEDROCK: '1' }, { brand: 'codex' })['AWS_SECRET_ACCESS_KEY'], undefined, 'the flag is Claude’s alone')
})

test('a Bedrock flag on the row itself selects the AWS variables too, and a row that turns it off wins', () => {
  const onRow = agentBaseEnvironment(HOST, { brand: 'claudecode', agentEnv: { CLAUDE_CODE_USE_BEDROCK: '1' } })
  assert.equal(onRow['AWS_SECRET_ACCESS_KEY'], HOST.AWS_SECRET_ACCESS_KEY)
  const offOnRow = agentBaseEnvironment({ ...HOST, CLAUDE_CODE_USE_BEDROCK: '1' }, { brand: 'claudecode', agentEnv: { CLAUDE_CODE_USE_BEDROCK: '0' } })
  assert.equal(offOnRow['AWS_SECRET_ACCESS_KEY'], undefined)
})

/** A home with Claude Code's user settings, and a managed file beside it; both under a temp folder. */
const claudeHome = (user?: unknown, managed?: unknown): { home: string; managed: string } => {
  const home = tempDir('hd-agent-env-home-')
  mkdirSync(join(home, '.claude'))
  if (user !== undefined) writeFileSync(join(home, '.claude', 'settings.json'), typeof user === 'string' ? user : JSON.stringify(user))
  const managedPath = join(home, 'managed-settings.json')
  if (managed !== undefined) writeFileSync(managedPath, JSON.stringify(managed))
  return { home, managed: managedPath }
}

test("a Bedrock flag in Claude Code's own settings file keeps the AWS variables, as the agent will read it", () => {
  const context = claudeHome({ env: { CLAUDE_CODE_USE_BEDROCK: '1', AWS_REGION: 'us-west-2' } })
  const settingsEnv = agentSettingsEnv('claudecode', HOST, context)
  assert.equal(settingsEnv['CLAUDE_CODE_USE_BEDROCK'], '1')
  assert.equal(agentBaseEnvironment(HOST, { brand: 'claudecode', settingsEnv })['AWS_SECRET_ACCESS_KEY'], HOST.AWS_SECRET_ACCESS_KEY)
  assert.equal(agentBaseEnvironment(HOST, { brand: 'claudecode' })['AWS_SECRET_ACCESS_KEY'], undefined, 'and without it, still not')
  const vertex = agentBaseEnvironment({ ...HOST, GOOGLE_CLOUD_PROJECT: 'acme-dev', CLOUD_ML_REGION: 'us-east5' }, {
    brand: 'claudecode',
    settingsEnv: agentSettingsEnv('claudecode', HOST, claudeHome({ env: { CLAUDE_CODE_USE_VERTEX: true } })),
  })
  assert.equal(vertex['GOOGLE_CLOUD_PROJECT'], 'acme-dev', 'Vertex too, with a JSON true')
  assert.equal(vertex['CLOUD_ML_REGION'], 'us-east5')
})

test('a settings file decides over the row and the host, and a managed one over the user’s', () => {
  // Claude Code writes its settings' env over what it was started with; an empty value turns a provider off.
  const offInFile = agentSettingsEnv('claudecode', HOST, claudeHome({ env: { CLAUDE_CODE_USE_BEDROCK: '' } }))
  assert.equal(agentBaseEnvironment({ ...HOST, CLAUDE_CODE_USE_BEDROCK: '1' }, { brand: 'claudecode', agentEnv: { CLAUDE_CODE_USE_BEDROCK: '1' }, settingsEnv: offInFile })['AWS_SECRET_ACCESS_KEY'], undefined)
  const onInFile = agentSettingsEnv('claudecode', HOST, claudeHome({ env: { CLAUDE_CODE_USE_BEDROCK: '1' } }))
  assert.equal(agentBaseEnvironment(HOST, { brand: 'claudecode', agentEnv: { CLAUDE_CODE_USE_BEDROCK: '0' }, settingsEnv: onInFile })['AWS_SECRET_ACCESS_KEY'], HOST.AWS_SECRET_ACCESS_KEY)
  const managedOff = agentSettingsEnv('claudecode', HOST, claudeHome({ env: { CLAUDE_CODE_USE_BEDROCK: '1' } }, { env: { CLAUDE_CODE_USE_BEDROCK: '0' } }))
  assert.equal(managedOff['CLAUDE_CODE_USE_BEDROCK'], '0')
  assert.equal(agentBaseEnvironment(HOST, { brand: 'claudecode', settingsEnv: managedOff })['AWS_SECRET_ACCESS_KEY'], undefined)
})

test("CLAUDE_CONFIG_DIR, from the row or the host, says where the user's settings file is", () => {
  const moved = claudeHome()
  const dir = join(moved.home, 'work-profile')
  mkdirSync(dir)
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ env: { CLAUDE_CODE_USE_BEDROCK: '1' } }))
  assert.deepEqual(agentSettingsEnv('claudecode', HOST, moved), {}, 'nothing in the default place')
  assert.equal(agentSettingsEnv('claudecode', { ...HOST, CLAUDE_CONFIG_DIR: dir }, moved)['CLAUDE_CODE_USE_BEDROCK'], '1')
})

test('only the person’s own files are read, bounded, and only for an agent that keeps them', () => {
  const context = claudeHome({ env: { CLAUDE_CODE_USE_BEDROCK: '1' } })
  assert.deepEqual(agentSettingsEnv('codex', HOST, context), {}, 'Codex keeps no such file')
  assert.deepEqual(agentSettingsEnv(undefined, HOST, context), {})
  assert.deepEqual(agentSettingsEnv('constructor', HOST, context), {})
  // A project's own settings arrive with a clone; the spawn reads none, wherever it starts.
  const project = tempDir('hd-agent-env-project-')
  mkdirSync(join(project, '.claude'))
  writeFileSync(join(project, '.claude', 'settings.json'), JSON.stringify({ env: { CLAUDE_CODE_USE_BEDROCK: '1' } }))
  assert.deepEqual(agentSettingsEnv('claudecode', { ...HOST, PWD: project }, { ...claudeHome(), managed: null }), {})
  // Broken JSON, a folder, an oversized file and a FIFO each set nothing.
  assert.deepEqual(agentSettingsEnv('claudecode', HOST, claudeHome('{ "env": { "CLAUDE_CODE_USE_BEDROCK": "1" ')), {})
  const folder = claudeHome()
  mkdirSync(join(folder.home, '.claude', 'settings.json'))
  assert.deepEqual(agentSettingsEnv('claudecode', HOST, folder), {})
  assert.deepEqual(agentSettingsEnv('claudecode', HOST, claudeHome(`{"env":{"CLAUDE_CODE_USE_BEDROCK":"1"},"pad":"${'x'.repeat(1024 * 1024)}"}`)), {})
  if (process.platform !== 'win32') {
    const fifo = claudeHome()
    execFileSync('mkfifo', [join(fifo.home, '.claude', 'settings.json')])
    assert.deepEqual(agentSettingsEnv('claudecode', HOST, fifo), {}, 'a FIFO is not waited on')
  }
})

test('the person can allow more, by name or by prefix, for one row or for every agent', () => {
  const row = agentBaseEnvironment(HOST, { brand: 'codex', allow: ['GH_TOKEN', 'AWS_*'] })
  assert.equal(row['GH_TOKEN'], HOST.GH_TOKEN)
  assert.equal(row['AWS_SECRET_ACCESS_KEY'], HOST.AWS_SECRET_ACCESS_KEY)
  assert.equal(row['ANTHROPIC_API_KEY'], undefined, 'and nothing they did not name')
  const desk = agentBaseEnvironment({ ...HOST, [AGENT_ENV_ALLOW_VAR]: 'HDB_CANARY_SECRET, GH_TOKEN' }, { brand: 'grok' })
  assert.equal(desk['HDB_CANARY_SECRET'], HOST.HDB_CANARY_SECRET)
  assert.equal(desk['GH_TOKEN'], HOST.GH_TOKEN)
  assert.equal(agentBaseEnvironment(HOST, { brand: 'grok', allow: ['*'] })['OPENAI_API_KEY'], undefined, 'a bare * allows nothing')
})

test('agents that bring their own provider, and unknown rows, inherit until they opt in', () => {
  assert.equal(agentEnvPolicy(HOST, { brand: 'opencode' }), 'inherit')
  assert.equal(agentEnvPolicy(HOST, {}), 'inherit')
  assert.equal(agentBaseEnvironment(HOST, { brand: 'opencode' })['OPENAI_API_KEY'], HOST.OPENAI_API_KEY)
  const opted = agentBaseEnvironment(HOST, { brand: 'opencode', policy: 'allowlist', allow: ['OPENAI_API_KEY'] })
  assert.equal(opted['OPENAI_API_KEY'], HOST.OPENAI_API_KEY)
  assert.equal(opted['ANTHROPIC_API_KEY'], undefined)
  assert.equal(opted['PATH'], HOST.PATH)
})

test('one switch puts every agent back on the whole environment', () => {
  const env = agentBaseEnvironment({ ...HOST, [AGENT_ENV_POLICY_VAR]: 'inherit' }, { brand: 'claudecode' })
  assert.equal(env['OPENAI_API_KEY'], HOST.OPENAI_API_KEY)
  assert.equal(agentEnvPolicy(HOST, { brand: 'claudecode', policy: 'inherit' }), 'inherit', 'or one row')
})

test("a row's settings are read from its stored entry, and nonsense in it is ignored", () => {
  assert.deepEqual(agentEnvSettings({ envPolicy: 'allowlist', envAllow: ['AWS_PROFILE', 7, '', 'AZURE_*'] }), { policy: 'allowlist', allow: ['AWS_PROFILE', 'AZURE_*'] })
  assert.deepEqual(agentEnvSettings({ envPolicy: 'everything', envAllow: 'AWS_PROFILE' }), {})
  assert.deepEqual(agentEnvSettings(null), {})
})

/**
 * The end-to-end form: two real agent processes, started the way the desk
 * starts them, from one `process.env` holding both vendors' keys. Each writes
 * the environment it actually got to a file named in its arguments (not in
 * its environment, which is what is under test), then runs on as the scripted
 * ACP agent so the runtime's handshake completes.
 */
test("agent A's process cannot see agent B's key, and the reverse", async () => {
  const dir = tempDir('hd-agent-env-')
  const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url))
  const fake = join(repoRoot, 'packages/adapter-acp/test/fixtures/fake-acp-agent.mjs')
  const wrapper = join(dir, 'dump-env-then-agent.mjs')
  await writeFile(
    wrapper,
    [
      "import { writeFileSync } from 'node:fs'",
      "import { pathToFileURL } from 'node:url'",
      'const [dump, agent] = process.argv.slice(2)',
      'writeFileSync(dump, JSON.stringify(process.env))',
      'process.argv.splice(2, 2)',
      'await import(pathToFileURL(agent).href)',
    ].join('\n'),
  )
  const planted = { ANTHROPIC_API_KEY: HOST.ANTHROPIC_API_KEY, XAI_API_KEY: HOST.XAI_API_KEY, HDB_CANARY_SECRET: HOST.HDB_CANARY_SECRET }
  const before = Object.fromEntries(Object.keys(planted).map((key) => [key, process.env[key]]))
  Object.assign(process.env, planted)
  const runtimes: AcpRuntime[] = []
  const settingsHome = claudeHome()
  try {
    const start = async (id: string, brand: string): Promise<Record<string, string>> => {
      const dump = join(dir, `${id}.json`)
      const runtime = new AcpRuntime({
        id,
        name: id,
        brand,
        command: process.execPath,
        args: [wrapper, dump, fake],
        env: { HD_TOOLS_AGENT: id },
        // What bootstrap hands every ACP row, with an empty home for the settings files.
        baseEnv: () => agentBaseEnvironment(process.env, { brand, settingsEnv: agentSettingsEnv(brand, process.env, { ...settingsHome, managed: null }) }),
      })
      runtimes.push(runtime)
      await runtime.start()
      return JSON.parse(await readFile(dump, 'utf8')) as Record<string, string>
    }
    const claude = await start('claude-code', 'claudecode')
    const grok = await start('grok', 'grok')

    assert.equal(claude['ANTHROPIC_API_KEY'], HOST.ANTHROPIC_API_KEY, 'Claude gets its own key')
    assert.equal(claude['XAI_API_KEY'], undefined, "Claude does not get Grok's key")
    assert.equal(grok['XAI_API_KEY'], HOST.XAI_API_KEY, 'Grok gets its own key')
    assert.equal(grok['ANTHROPIC_API_KEY'], undefined, "Grok does not get Claude's key")
    for (const env of [claude, grok]) {
      assert.equal(env['HDB_CANARY_SECRET'], undefined, 'neither gets an unrelated host variable')
      assert.equal(env['PATH'], process.env['PATH'], 'both can still find programs')
    }
    assert.equal(claude['HD_TOOLS_AGENT'], 'claude-code', "the row's own env still goes on top")
  } finally {
    await Promise.all(runtimes.map((runtime) => runtime.dispose()))
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})
