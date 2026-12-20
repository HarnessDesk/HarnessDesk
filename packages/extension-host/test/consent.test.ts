import assert from 'node:assert/strict'
import { cp, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after as afterAll, afterEach, test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { CONSENT_NOT_RECORDED, setConsentPort, withToolCallSignal, type ConsentAnswer, type ConsentQuestion, type ConsentSpend } from '@harnessdesk/cordis-host'
import { runtimeId, sessionId, type ToolResult } from '@harnessdesk/protocol'

import { Hosts } from './hosts.js'

/**
 * A plugin in a process of its own gets the same say from the person as one in
 * the host: the host decides a gated call before the process hears of it, the
 * process runs it only with that decision, and `ctx.consent` is answered — and
 * its tokens kept — by the host.
 */

const FIXTURES = fileURLToPath(new URL('./fixtures', import.meta.url))
const scope = { runtime: runtimeId('fixture'), sessionId: sessionId('s1'), workspaceRoot: '/work/acme' }

const hosts = new Hosts()
afterAll(() => hosts.settle())
afterEach(() => setConsentPort(null))

const start = async (label: string) => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-consent-plugin-'))
  await cp(join(FIXTURES, 'plugin-shipper'), join(dir, 'plugins', 'shipper'), { recursive: true })
  const host = hosts.make(label, { invokeTimeoutMs: 5_000, env: { HARNESSDESK_PLUGINS: join(dir, 'plugins') } })
  await host.loadInstalledPlugins()
  const tool = (name: string) => {
    const found = host.list('tool').find((entry) => entry.name === name)
    assert.ok(found, `tool ${name}`)
    return found.id
  }
  return { host, tool, cleanup: async () => { await host.dispose(); await rm(dir, { recursive: true, force: true }) } }
}

const port = (decide: (question: ConsentQuestion) => ConsentAnswer, spent: ConsentSpend[] = []) => {
  const asked: ConsentQuestion[] = []
  setConsentPort({ decide: async (question) => { asked.push(question); return decide(question) }, spent: async (spend) => { spent.push(spend) } })
  return asked
}

const json = (result: ToolResult): Record<string, unknown> => {
  assert.equal(result.ok, true, JSON.stringify(result))
  const text = result.ok ? result.content.map((part) => part.type === 'text' ? part.text : '').join('\n') : ''
  return JSON.parse(text.split('\n')[0]!) as Record<string, unknown>
}

test('the host decides a gated call before the plugin’s process hears of it, from the manifest it agreed to', async () => {
  const { host, tool, cleanup } = await start('gated call')
  try {
    const plugin = host.plugins().find((entry) => entry.identity.id === 'shipper')
    assert.deepEqual(plugin?.actions?.map((action) => [action.id, action.fromNowOn]), [['upload-testing', true], ['release', false]])

    const refused = await host.invokeTool(tool('upload'), { build: '42' }, scope)
    assert.equal(refused.ok, false, 'nothing to ask: refused')
    assert.match(refused.ok ? '' : refused.error, /waits for a person/)

    let answer: ConsentAnswer = { answer: 'no', mode: 'ask', reason: 'Refused by the person: Upload 42 to testing. It was not done.' }
    const asked = port(() => answer)
    const no = await host.invokeTool(tool('upload'), { build: '42' }, scope)
    assert.deepEqual(no, { ok: false, error: 'Refused by the person: Upload 42 to testing. It was not done.' })
    assert.equal(asked[0]!.sentence, 'Upload “42” to testing')
    assert.equal(asked[0]!.pluginName, 'Shipper')
    assert.equal(asked[0]!.scope.sessionId, scope.sessionId)

    answer = { answer: 'observe', mode: 'observe' }
    assert.deepEqual(json(await host.invokeTool(tool('upload'), { build: '43' }, scope)), { ran: true, build: '43', mode: 'observe', sentence: 'Upload “43” to testing' })
    answer = { answer: 'yes', mode: 'ask' }
    assert.deepEqual(json(await host.invokeTool(tool('upload'), { build: '44' }, scope)), { ran: true, build: '44', mode: 'act', sentence: 'Upload “44” to testing' })
  } finally {
    await cleanup()
  }
})

test('ctx.consent in a plugin’s own process is answered by the host, whose token spends once and a forged one never', async () => {
  const { host, tool, cleanup } = await start('ctx.consent')
  try {
    const spent: ConsentSpend[] = []
    const asked = port(() => ({ answer: 'yes', mode: 'ask' }), spent)
    const said = json(await host.invokeTool(tool('release'), { build: '7' }, scope))
    assert.deepEqual(said, { answer: 'yes', mode: 'ask', reason: null, wrong: [false, false], spent: [true, false], forged: false })
    assert.equal(asked[0]!.sentence, 'Release “7” to everyone')
    assert.deepEqual(spent.map((one) => [one.action, one.scope.sessionId]), [['release', scope.sessionId]], 'the spend is noted where it was made')
    assert.equal(asked[0]!.action?.undoable, false)
    assert.equal(asked[0]!.scope.sessionId, scope.sessionId, 'asked in the conversation of the call it rode')
  } finally {
    await cleanup()
  }
})

test('a token from one call of the plugin’s is refused in another, even in the same conversation', async () => {
  const { host, tool, cleanup } = await start('another call')
  try {
    const spent: ConsentSpend[] = []
    port(() => ({ answer: 'yes', mode: 'ask' }), spent)
    const kept = json(await host.invokeTool(tool('release'), { build: '7', keep: true }, scope))
    assert.equal(kept['answer'], 'yes')
    assert.deepEqual(json(await host.invokeTool(tool('spend'), { token: kept['token'], build: '7' }, scope)), { spent: false })
    assert.equal(spent.length, 0)
  } finally {
    await cleanup()
  }
})

test('a spend the host cannot record is refused in the plugin’s own process, which hears why, and the token stays unspent', async () => {
  const { host, tool, cleanup } = await start('unrecorded spend')
  try {
    let failing = true
    setConsentPort({
      decide: async () => ({ answer: 'yes', mode: 'ask' }),
      spent: async () => { if (failing) { failing = false; throw new Error('disk full') } },
    })
    const said = json(await host.invokeTool(tool('release'), { build: '7' }, scope))
    assert.deepEqual(said['spent'], [CONSENT_NOT_RECORDED, true])
  } finally {
    await cleanup()
  }
})

test('a call that is gone before the host’s answer comes back is never handed to the plugin’s process', async () => {
  const { host, tool, cleanup } = await start('withdrawn')
  try {
    const call = new AbortController()
    port(() => { call.abort(); return { answer: 'yes', mode: 'ask' } })
    const result = await withToolCallSignal(call.signal, () => host.invokeTool(tool('upload'), { build: '45' }, scope))
    assert.equal(result.ok, false)
    assert.match(result.ok ? '' : result.error, /^Not done: the call was gone/)
    // The same for a step the plugin asks about mid-call: no token for a call nobody is waiting on.
    const again = new AbortController()
    port(() => { again.abort(); return { answer: 'yes', mode: 'ask' } })
    const said = await withToolCallSignal(again.signal, () => host.invokeTool(tool('release'), { build: '8' }, scope))
    const text = said.ok ? said.content.map((part) => part.type === 'text' ? part.text : '').join('') : said.error
    assert.match(text, /"answer":"no"/)
    assert.match(text, /"spent":\[\]/)
  } finally {
    await cleanup()
  }
})
