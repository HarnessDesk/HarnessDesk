import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

import type { AgentEvent } from '@harnessdesk/protocol'
import type { CodexAppServer, CodexProtocol } from '@harnessdesk/codex'

import { ApprovalRouter } from '../src/approvals.js'
import { CodexRuntime } from '../src/index.js'
import { SandboxCheck } from '../src/sandbox-check.js'

/**
 * A new Ubuntu 24.04 does not let Codex's sandbox start: every command fails,
 * or asks to run without it. The words below are the ones measured there on a
 * real server, and the ones bubblewrap has for the same refusal elsewhere.
 */
const REFUSED = 'bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted\n'
const RETRY = 'command failed; retry without sandbox?'
const SAYS = 'The computer the agent runs on does not let its sandbox start.'
const FAKE = fileURLToPath(new URL('./fixtures/fake-codex.mjs', import.meta.url))

type Ran = { exitCode: number; stdout: string; stderr: string }
const works: Ran = { exitCode: 0, stdout: '', stderr: '' }
const failed = (stderr: string, exitCode = 1): Ran => ({ exitCode, stdout: '', stderr })
/** A Codex whose every answer the test gives itself, in the order it likes. */
const server = () => {
  const asked: { params: Record<string, unknown>; answer: (ran: Ran) => Promise<void>; refuse: () => Promise<void> }[] = []
  const settled = () => new Promise<void>((resolve) => setImmediate(resolve))
  return {
    asked,
    server: {
      request: (method: string, params: Record<string, unknown>) => {
        assert.equal(method, 'command/exec')
        return new Promise<Ran>((resolve, reject) => {
          asked.push({ params, answer: (ran) => { resolve(ran); return settled() }, refuse: () => { reject(new Error('timed out')); return settled() } })
        })
      },
    } as unknown as CodexAppServer,
  }
}

test('Linux, and only Linux, has Codex run a program that does nothing inside its sandbox', async () => {
  const linux = server()
  const check = new SandboxCheck(linux.server, 'linux')
  check.ask()
  assert.deepEqual(linux.asked[0]?.params['command'], ['/bin/true'])
  assert.deepEqual(linux.asked[0]?.params['sandboxPolicy'], { type: 'readOnly', networkAccess: false })
  assert.equal(check.explain(RETRY), RETRY, 'nothing is claimed before the answer')
  await linux.asked[0]!.answer(failed(REFUSED))
  assert.equal(check.explain(RETRY), `${RETRY} ${SAYS}`)

  for (const platform of ['darwin', 'win32'] as const) {
    const other = server()
    new SandboxCheck(other.server, platform).ask()
    assert.deepEqual(other.asked, [])
  }
})

test('only the system refusing the sandbox counts, and only a yes takes it back', async () => {
  /** What a card says after each answer in turn. */
  const says = async (...rans: Ran[]) => {
    const codex = server()
    const check = new SandboxCheck(codex.server, 'linux')
    for (const [at, ran] of rans.entries()) {
      check.ask()
      await codex.asked[at]!.answer(ran)
    }
    return check.explain(RETRY) !== RETRY
  }
  assert.equal(await says(failed('bwrap: No permissions to create new namespace, likely because the kernel does not allow non-privileged user namespaces.\n')), true)
  assert.equal(await says(failed('bwrap: setting up uid map: Permission denied\n')), true)
  assert.equal(await says(works), false)
  assert.equal(await says(failed(REFUSED, 0)), false, 'it ran, whatever it printed')
  assert.equal(await says(failed('bwrap: execvp /bin/true: Permission denied\n')), false, 'the sandbox started, the program did not')
  assert.equal(await says(failed('')), false)
  assert.equal(await says(failed(REFUSED), failed('')), true, 'an answer that says neither changes nothing')
  assert.equal(await says(failed(REFUSED), works), false)
  assert.equal(await says(works, failed(REFUSED)), true, 'a rule taken back is noticed too')
})

test('one question at a time, and no answer changes nothing', async () => {
  const codex = server()
  const check = new SandboxCheck(codex.server, 'linux')
  check.ask()
  check.ask()
  assert.equal(codex.asked.length, 1)
  await codex.asked[0]!.answer(failed(REFUSED))
  assert.equal(check.explain(RETRY), `${RETRY} ${SAYS}`)
  assert.equal(codex.asked.length, 2, 'such a card looks again')
  await codex.asked[1]!.refuse()
  assert.equal(check.explain(RETRY), `${RETRY} ${SAYS}`)
  assert.equal(codex.asked.length, 3, 'and so does the next, after no answer')
})

test('an answer from before the agent stopped is not taken for the one that came after', async () => {
  const codex = server()
  const check = new SandboxCheck(codex.server, 'linux')
  check.ask()
  check.forget()
  check.ask()
  assert.equal(codex.asked.length, 2, 'the next agent is asked at once')
  await codex.asked[0]!.answer(failed(REFUSED))
  assert.equal(check.explain(RETRY), RETRY)
  assert.equal(codex.asked.length, 2, 'and its own question is still the one awaited')
  await codex.asked[1]!.answer(failed(REFUSED))
  assert.equal(check.explain(RETRY), `${RETRY} ${SAYS}`)
  check.forget()
  assert.equal(check.explain(RETRY), RETRY)
})

test('a card that asks to go on without the sandbox says that it did not start, and no other card does', async () => {
  const codex = server()
  const check = new SandboxCheck(codex.server, 'linux')
  check.ask()
  await codex.asked[0]!.answer(failed(REFUSED))
  const reasonOf = (method: string, reason: string | null) => {
    const events: AgentEvent[] = []
    new ApprovalRouter((event) => events.push(event), check).handle(
      { method, id: 1, params: { threadId: 't', turnId: 'u', itemId: 'i', command: 'node --test', cwd: '/w', reason } } as unknown as CodexProtocol.ServerRequest,
      { respond: () => {}, fail: () => {} },
      () => [],
    )
    const asked = events.find((event) => event.type === 'approval/requested')
    assert.ok(asked && asked.type === 'approval/requested')
    return asked.approval.reason
  }
  for (const method of ['item/commandExecution/requestApproval', 'item/fileChange/requestApproval']) {
    assert.equal(reasonOf(method, RETRY), `${RETRY} ${SAYS}`)
    for (const own of ['Needs the network', 'May I run this without sandbox restrictions?']) assert.equal(reasonOf(method, own), own)
    assert.equal(reasonOf(method, null), null)
  }
})

/** A runtime over the fake Codex, on what it takes for Linux. `sandbox` is the file that decides how the check ends. */
const rig = async (t: TestContext, how: string) => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-codex-sandbox-'))
  const sandbox = join(dir, 'sandbox')
  await writeFile(sandbox, how)
  const here = Object.getOwnPropertyDescriptor(process, 'platform')!
  // The check asks for the system once, as the runtime is made.
  Object.defineProperty(process, 'platform', { ...here, value: 'linux' })
  let runtime: CodexRuntime
  try {
    runtime = new CodexRuntime({ binaryPath: FAKE, codexHome: dir, clientName: 'harnessdesk-test', env: { FAKE_CODEX_MODE: 'turn', FAKE_CODEX_SANDBOX: sandbox } })
  } finally {
    Object.defineProperty(process, 'platform', here)
  }
  t.after(async () => { await runtime.dispose(); await rm(dir, { recursive: true, force: true }) })
  const events: AgentEvent[] = []
  runtime.subscribe((event) => events.push(event))
  await runtime.start()
  return { runtime, events, dir, sandbox }
}
const until = async (condition: () => boolean, message: string) => {
  const deadline = Date.now() + 5_000
  while (!condition()) {
    assert.ok(Date.now() < deadline, message)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

test('a real conversation follows the system: refused, let through, refused again', async (t) => {
  const d = await rig(t, 'refused retry')
  /** The reason on the card of one turn, answered. */
  const nextCard = async (): Promise<string | null | undefined> => {
    d.events.length = 0
    const session = await d.runtime.createSession({ cwd: d.dir })
    await session.send([{ type: 'text', text: 'Inspect' }])
    await until(() => d.events.some((event) => event.type === 'approval/requested'), 'the card came')
    const asked = d.events.find((event) => event.type === 'approval/requested')
    assert.ok(asked && asked.type === 'approval/requested')
    await session.respondToApproval(asked.approval.id, { type: 'option', optionId: 'opt-0' })
    await until(() => d.events.some((event) => event.type === 'turn/completed'), 'the turn ended')
    await session.close()
    return asked.approval.reason
  }
  assert.equal(await nextCard(), `${RETRY} ${SAYS}`, 'known from the start')

  // Let through while the agent runs. This turn's card is about something else, so only the turn itself looks again.
  await writeFile(d.sandbox, 'works')
  assert.equal(await nextCard(), 'Needs to read the working directory')
  await writeFile(d.sandbox, 'works retry')
  assert.equal(await nextCard(), RETRY, 'what failed did so for another reason')

  // The agent rests. What was known of the system before is not kept when nothing can be learned after.
  await writeFile(d.sandbox, 'refused')
  await nextCard()
  await nextCard()
  assert.equal(await d.runtime.stopForIdle(), true)
  await writeFile(d.sandbox, 'silent retry')
  await d.runtime.start()
  assert.equal(await nextCard(), RETRY)
})

test('a check that gets no answer holds nothing up: a conversation opens, and the agent rests', async (t) => {
  const d = await rig(t, 'silent')
  const started = Date.now()
  const session = await d.runtime.createSession({ cwd: d.dir })
  await session.close()
  assert.equal(await d.runtime.stopForIdle(), true)
  assert.ok(Date.now() - started < 4_000, 'the check alone would have taken longer')
})
