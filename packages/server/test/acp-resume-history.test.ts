import { readStored } from './fixtures/stored-transcripts.js'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { AcpRuntime } from '@harnessdesk/adapter-acp'
import type { Session } from '@harnessdesk/protocol'

import type { FakeRuntime } from './fixtures/fake-runtime.js'
import { Client, halt, start, stop, until } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

/**
 * A conversation reopened by an agent that resumes without replaying.
 *
 * DeepSeek Harness's own server offers `session/resume` and no
 * `session/load`: the agent gets its context back and the wire carries none
 * of the past. The desk keeps its own transcript for exactly this, so the
 * turns before the reopen must survive the first new turn — in the read and
 * on disk. They did not: the read after one reply held only that reply, and
 * recording it wrote the shortened conversation over the transcript.
 */

const PEER = fileURLToPath(new URL('../../../adapter-acp/dist/test/fixtures/fake-acp-agent.mjs', import.meta.url))

for (const [how, resumeOnly, renamed, midTurn, loadsEmpty] of [
  ['an agent that resumes without replaying', true],
  ['an agent that replays on load', false],
  ['an agent that resumes without replaying and saves a turn before it completes', true, false, true],
  ['an agent that renamed the conversation while closed and resumes without replaying', true, true],
  // A load that replays nothing numbered its next turn as the first one, so the
  // reply took the earlier turn's id: it ran under the earlier prompt, replaced
  // the earlier answer, and the new prompt was never kept.
  ['an agent that loads without replaying', false, false, false, true],
] as const) {
  test(`after a restart, reopening and replying keeps every earlier turn — ${how}`, async (t) => {
    const store = join(tempDir('hd-resume-history-store-'), 'sessions.json')
    const work = tempDir('hd-resume-history-work-')
    execFileSync('git', ['init', '-q', work])
    const peer = (): AcpRuntime =>
      new AcpRuntime({
        id: 'rig-agent',
        name: 'Rig Agent',
        command: process.execPath,
        args: [PEER],
        env: {
          FAKE_ACP_STORE: store,
          ...(midTurn ? { FAKE_ACP_STEER: '1' } : {}),
          ...(resumeOnly ? { FAKE_ACP_RESUME_ONLY: '1' } : {}),
          ...(loadsEmpty ? { FAKE_ACP_LOAD_REPLAYS_NOTHING: '1' } : {}),
        },
      })
    const renamedTitle = 'Renamed while closed'
    const settle = async (client: Client, sessionId: string, turns: number, title?: string): Promise<Session> => {
      let read: Session | null = null
      for (let tries = 0; tries < 200; tries += 1) {
        read = (await client.call('session/read', { runtime: 'rig-agent', sessionId })) as Session
        // The agent's title lookup can finish after the turn completes.
        if (read.turns.length >= turns && !read.turns.some((turn) => turn.status === 'inProgress')
          && (title === undefined || read.title === title)) return read
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
      return read!
    }

    const first = await start({}, undefined, peer() as unknown as FakeRuntime)
    const client = await Client.connect(first.server)
    await client.call('workspace/open', { path: work })
    const created = (await client.call('session/create', { runtime: 'rig-agent', options: { cwd: work } })) as Session
    const sessionId = String(created.id)
    await client.call('turn/send', { runtime: 'rig-agent', sessionId, input: [{ type: 'text', text: 'first words' }] })
    assert.equal((await settle(client, sessionId, 1)).turns.length, 1)
    client.close()
    await halt(first)

    if (renamed) {
      const saved = JSON.parse(await readFile(store, 'utf8'))
      saved[sessionId].title = renamedTitle
      await writeFile(store, JSON.stringify(saved))
    }

    const again = await start({}, first.stateDir, peer() as unknown as FakeRuntime)
    t.after(() => stop(again))
    const reopened = await Client.connect(again.server)
    t.after(() => reopened.close())
    await reopened.call('workspace/open', { path: work })
    await reopened.call('session/resume', { runtime: 'rig-agent', sessionId })
    await reopened.call('turn/send', { runtime: 'rig-agent', sessionId, input: [{ type: 'text', text: midTurn ? 'wait for steer' : 'second words' }] })
    if (midTurn) {
      // Make a slow runner's ordering deterministic: the settle window expires
      // while the prompt is still running, before its remaining events arrive.
      await until(() => readStored(again.stateDir, 'rig-agent', sessionId)?.turns.length === 2, 5_000, 'the in-progress turn to be saved')
      await reopened.call('turn/steer', { runtime: 'rig-agent', sessionId, input: [{ type: 'text', text: 'finish now' }] })
    }
    const read = await settle(reopened, sessionId, 2, renamed ? renamedTitle : undefined)
    const said = (session: { turns: readonly { items: readonly { type: string; content?: unknown }[] }[] }) =>
      session.turns.map((turn) => JSON.stringify(turn.items.find((item) => item.type === 'userMessage')?.content ?? null))
    const answered = (session: { turns: readonly { items: readonly { type: string; text?: unknown }[] }[] }) =>
      session.turns.map((turn) => turn.items.filter((item) => item.type === 'assistantMessage').map((item) => String(item.text)).join(' '))
    assert.equal(read.turns.length, 2, `both turns in the read: ${said(read).join(' | ')}`)
    assert.notEqual(read.turns[0]!.id, read.turns[1]!.id, 'the reply is a turn of its own')
    assert.match(said(read)[0] ?? '', /first words/)
    assert.match(said(read)[1] ?? '', midTurn ? /wait for steer/ : /second words/)
    if (!midTurn) {
      assert.match(answered(read)[0] ?? '', /first words/, 'the earlier answer stays under the earlier prompt')
      assert.doesNotMatch(answered(read)[0] ?? '', /second words/)
      assert.match(answered(read)[1] ?? '', /second words/)
    }
    assert.ok(!read.turns.some(turn => turn.status === 'inProgress'), 'the reply finished')
    assert.ok(!read.historyPending, 'nothing is left waiting to be saved')

    // And on disk: the transcript is written from the held session.
    let stored: ReturnType<typeof readStored> = null
    for (let tries = 0; tries < 100; tries += 1) {
      stored = readStored(again.stateDir, 'rig-agent', sessionId)
      if (stored && stored.turns.length >= 2 && (!renamed || stored.title === renamedTitle)) break
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    assert.equal(stored?.turns.length, 2, 'the transcript kept the earlier turn')
    assert.match(said(stored!)[0] ?? '', /first words/)
    assert.match(said(stored!)[1] ?? '', midTurn ? /wait for steer/ : /second words/, 'the new prompt was saved')
    if (!midTurn) assert.match(answered(stored!)[0] ?? '', /first words/, 'the earlier answer was saved')
    if (renamed) {
      assert.equal(read.title, renamedTitle)
      assert.equal(stored?.title, renamedTitle)
    }
  })
}

test('after a restart, a conversation that never had a turn, reopened by a load that replays nothing, saves its first reply', async (t) => {
  const store = join(tempDir('hd-resume-history-store-'), 'sessions.json')
  const work = tempDir('hd-resume-history-work-')
  execFileSync('git', ['init', '-q', work])
  const peer = (): AcpRuntime =>
    new AcpRuntime({
      id: 'rig-agent',
      name: 'Rig Agent',
      command: process.execPath,
      args: [PEER],
      env: { FAKE_ACP_STORE: store, FAKE_ACP_STORE_DRAFTS: '1', FAKE_ACP_LOAD_REPLAYS_NOTHING: '1' },
    })
  const first = await start({}, undefined, peer() as unknown as FakeRuntime)
  const client = await Client.connect(first.server)
  await client.call('workspace/open', { path: work })
  const created = (await client.call('session/create', { runtime: 'rig-agent', options: { cwd: work } })) as Session
  const sessionId = String(created.id)
  client.close()
  await halt(first)

  const again = await start({}, first.stateDir, peer() as unknown as FakeRuntime)
  t.after(() => stop(again))
  const reopened = await Client.connect(again.server)
  t.after(() => reopened.close())
  await reopened.call('workspace/open', { path: work })
  await reopened.call('session/resume', { runtime: 'rig-agent', sessionId })
  await reopened.call('turn/send', { runtime: 'rig-agent', sessionId, input: [{ type: 'text', text: 'only words' }] })
  let read: Session | null = null
  for (let tries = 0; tries < 200; tries += 1) {
    read = (await reopened.call('session/read', { runtime: 'rig-agent', sessionId })) as Session
    if (read.turns.length >= 1 && !read.turns.some((turn) => turn.status === 'inProgress')) break
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  assert.equal(read?.turns.length, 1)
  assert.ok(!read?.historyPending, 'nothing is left waiting to be saved')
  await until(() => readStored(again.stateDir, 'rig-agent', sessionId)?.turns.length === 1, 5_000, 'the first reply to be saved')
})
