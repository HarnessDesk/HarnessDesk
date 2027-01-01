import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { agentSetup } from '../../src/installs/setup.js'

/*
 * How an agent is set up, as far as it says where its models come from: what
 * an answer about it is kept with (`independentAgents`). It changes with the
 * service address, the provider, the command and the registration, never with
 * the model or an update, and holds nothing secret.
 */

const tree = (t: TestContext, files: Record<string, unknown>): string => {
  const dir = mkdtempSync(join(tmpdir(), 'hd-setup-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const [path, body] of Object.entries(files)) {
    const file = join(dir, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, typeof body === 'string' ? body : JSON.stringify(body))
  }
  return dir
}

const ROW = { id: 'custom', name: 'Custom', command: '/opt/custom', args: ['acp'], env: { SERVICE_URL: 'https://one.example.com/v1' }, addedAt: 1 }
const of = (row: Record<string, unknown>) => agentSetup(row, undefined, { env: {}, home: '/nowhere' })

test('another command, argument, address or registration is another set-up', async () => {
  const before = await of(ROW)
  assert.equal(await of({ ...ROW, name: 'Renamed' }), before)
  for (const change of [{ command: '/opt/other' }, { args: ['acp', '--provider', 'other'] }, { env: { SERVICE_URL: 'https://two.example.com/v1' } }, { env: {} }, { addedAt: 2 }, { template: 'gemini' }]) {
    assert.notEqual(await of({ ...ROW, ...change }), before, JSON.stringify(change))
  }
})

test('another model is not, and neither is an update of the same agent', async () => {
  const before = await of({ ...ROW, args: ['acp', '--model', 'one'], env: { ...ROW.env, CUSTOM_MODEL: 'one' } })
  assert.equal(await of({ ...ROW, args: ['acp', '--model', 'two'], env: { ...ROW.env, CUSTOM_MODEL: 'two' } }), before)
  assert.equal(await of({ ...ROW, args: ['acp', '--model=two'] }), await of(ROW))
  const at = (version: string) => of({ id: 'listed', command: 'npx', args: ['-y', `listed-acp@${version}`], registry: { id: 'listed', version } })
  assert.equal(await at('1.2.0'), await at('1.3.0'))
})

test('nothing secret is in it: a key is named and never read', async () => {
  const text = await of({ ...ROW,
    args: ['acp', '--api-key', 'hidden-one', '--auth-token=hidden-two', '-H', 'Authorization: hidden-three', 'API_KEY=hidden-four', 'https://me:hidden-five@one.example.com/v1?key=hidden-six'],
    env: { SERVICE_API_KEY: 'hidden-seven', SERVICE_URL: 'https://me:hidden-eight@one.example.com/v1?key=hidden-nine', NOTE: 'hidden-ten' } })
  assert.ok(!text.includes('hidden'), text)
  assert.ok(text.includes('https://one.example.com/v1') && text.includes('SERVICE_API_KEY'), text)
})

test('what the agent’s own files say of its provider and address counts, and their model does not', async (t) => {
  const settings = (env: Record<string, string>, model = 'opus') => tree(t, { '.claude/settings.json': { model, env } })
  const claude = (home: string, env: Record<string, string> = {}, cwd?: string) => agentSetup(ROW, { id: 'claude-code' }, { env, home, managed: null }, cwd)
  const plain = await claude(tree(t, {}))
  assert.equal(await claude(settings({}, 'sonnet')), plain)
  assert.equal(await claude(settings({}), {}, tree(t, { 'src/a.ts': '' })), plain, 'the same in every folder that says nothing')
  const one = await claude(settings({ ANTHROPIC_BASE_URL: 'https://one.example.com', ANTHROPIC_AUTH_TOKEN: 'hidden' }))
  assert.notEqual(one, plain)
  assert.ok(!one.includes('hidden'))
  assert.notEqual(await claude(settings({ ANTHROPIC_BASE_URL: 'https://two.example.com' })), one)
  assert.notEqual(await claude(tree(t, {}), { ANTHROPIC_BASE_URL: 'https://one.example.com' }), plain, 'the environment it starts with')

  const gemini = (files: Record<string, unknown>) => agentSetup(ROW, { id: 'gemini' }, { env: {}, home: tree(t, files) })
  assert.notEqual(await gemini({ '.gemini/.env': 'GOOGLE_GEMINI_BASE_URL=https://one.example.com\n' }), await gemini({ '.gemini/.env': 'GOOGLE_GEMINI_BASE_URL=https://two.example.com\n' }))
  const dsh = (url: string) => agentSetup(ROW, { id: 'dsh' }, { env: {}, home: tree(t, { '.dsh/cordis.patch.yml': `- id: llm-deepseek\n  config:\n    baseURL: ${url}\n` }) })
  assert.notEqual(await dsh('https://one.example.com'), await dsh('https://two.example.com'))
})

test('a project file made to be slow to read is read as quickly as any other', async (t) => {
  const project = tree(t, { '.claude/settings.json': 'a'.repeat(500_000), '.claude/settings.local.json': `[profiles.${' '.repeat(500_000)}` })
  const began = performance.now()
  await agentSetup(ROW, { id: 'claude-code' }, { env: {}, home: tree(t, {}), managed: null }, project)
  assert.ok(performance.now() - began < 5_000)
})
