import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { CodexRuntime } from '@harnessdesk/adapter-codex'
import { AcpRuntime } from '@harnessdesk/adapter-acp'
import { stepWasStopped, type PhoneWorkThread } from '@harnessdesk/protocol'
import { Client, start, stop, until } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

const scenarios = [
  ['codex', 'runheld sleep 60', 'command', 'stopped', false],
  ['codex after failure', 'runheld-after-failure sleep 60', 'command', 'stopped', true],
  ['codex exit zero after Stop', 'runheld sleep 60', 'command', 'finished', false],
  ['acp command', 'runheld sleep 60', 'command', 'stopped', true],
  ['acp named command', 'runheld sleep 60 named', 'toolCall', 'stopped', true],
  ['acp completed with exit 130', 'runheld sleep 60 completed', 'command', 'stopped', true],
  ['acp named completed with exit 130', 'runheld sleep 60 named-completed', 'toolCall', 'stopped', true],
  ['acp named exit zero after Stop', 'runheld sleep 60 named-success', 'toolCall', 'finished', true],
  ['acp Terminal without command text', 'runheld sleep 60 terminal-only', 'toolCall', 'stopped', true],
] as const

for (const [scenario, prompt, itemType, outcome, earlierFailure] of scenarios) test(`Stop during a command (${scenario})`, async t => {
  const home = tempDir('hd-command-stop-')
  const runtime = scenario.startsWith('acp') ? new AcpRuntime({
    id: 'fake-acp', name: 'Fake ACP Agent', command: process.execPath,
    args: [fileURLToPath(new URL('../../../adapter-acp/test/fixtures/fake-acp-agent.mjs', import.meta.url))],
  }) : new CodexRuntime({
    binaryPath: fileURLToPath(new URL('../../../adapter-codex/test/fixtures/fake-codex.mjs', import.meta.url)),
    codexHome: join(home, 'codex'),
    env: { FAKE_CODEX_STOP_COMMAND_EXIT: outcome === 'finished' ? '0' : '137' },
  })
  const rig = await start({ catalogRefreshMs: 0 }, home)
  t.after(() => stop(rig))
  const { host } = rig
  host.register(runtime)
  const client = await Client.connect(rig.server)
  await host.call('workspace/open', { path: home })
  const session = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: home } })
  const at = { runtime: session.runtime, sessionId: session.id }
  const read = () => host.registry.get(at.runtime, at.sessionId)?.session.turns.at(-1)
  const stepsOnPhone = async () => {
    const response = await client.call('workspace/thread/read', { id: `${at.runtime}:${at.sessionId}` }) as PhoneWorkThread
    return response.turns.flatMap(turn => turn.type === 'work' ? turn.steps : [])
  }
  await host.call('turn/send', { ...at, input: [{ type: 'text', text: prompt }] })
  await until(() => !!read()?.items.some(item =>
    (item.type === 'command' && item.command === 'sleep 60' || item.type === 'toolCall' && item.id === 'cut-command') &&
    item.status === 'inProgress'))
  assert.equal(read()?.items.some(item => item.type === 'command' && item.status === 'failed'), earlierFailure)
  const ordinary = (await stepsOnPhone()).at(-1)
  assert.ok(ordinary)
  await host.call('turn/interrupt', at)
  await until(() => read()?.status === 'interrupted')

  // Check the response shape used by already-paired phones after a JSON round trip.
  const steps = await stepsOnPhone()
  const title = outcome === 'finished' ? ordinary.title
    : itemType === 'toolCall' ? `Stopped · ${ordinary.title}` : 'Stopped before sleep 60 finished'
  assert.deepEqual(steps.map(({ kind, title, failed, exitCode }) => [kind, title, failed, exitCode ?? null]), [
    ...(earlierFailure ? [['run', 'false', true, 1]] : []),
    ['run', title, false, outcome === 'finished' && itemType === 'command' ? 0 : null],
  ])
  const turn = (await host.call('session/read', at)).turns.at(-1)
  assert.ok(turn)
  const stopped = turn.items.filter(item => stepWasStopped(item, turn))
  assert.deepEqual(stopped.map(item => item.type), outcome === 'stopped' ? [itemType] : [])
})
