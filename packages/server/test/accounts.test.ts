import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { existsSync, realpathSync } from 'node:fs'
import { chmod, mkdtemp, mkdir, readFile, readdir, readlink, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'

import type { AgentRuntime, RuntimeId, RuntimeInfo } from '@harnessdesk/protocol'

import {
  AccountSlots,
  accountIdentity,
  gatewayPrivateEntries,
  linkHome,
  slotHasCredential,
  writeGatewayConfig,
} from '../src/accounts.js'
import { Host, Logger, StateStore, type AccountFactory } from '../src/index.js'
import { AgentDirectory, AgentRegistryStore } from '../src/agent-registry.js'
import { FAKE_RUNTIME_ID, FakeRuntime } from './fixtures/fake-runtime.js'
import { until } from './fixtures/harness.js'

/**
 * More than one account of one agent.
 *
 * The mechanism under test is the credential home: a symlink farm over the
 * agent's real home that keeps everything shared except `auth.json`. Measured
 * against Codex 0.149.0 before it was written — two app-servers over such a
 * pair list the same threads and only one of them is signed in — so what these
 * tests hold is the farm's own contract, not Codex's behaviour.
 */

const silent = new Logger('test', { level: 'error', console: false })

const home = async (): Promise<string> => mkdtemp(join(tmpdir(), 'harnessdesk-accounts-'))

/** Wait for the fold's removal, durable slot update and user-facing notice. */
const watchFold = (host: Host, slotsDone: () => boolean, count = 1): (() => Promise<void>) => {
  let removals = 0, noticed = false
  host.addBroadcaster(notification => {
    if (notification.method === 'runtime/removed') removals++
    if (notification.method === 'event' && notification.params.event.type === 'notice') noticed = true
  })
  return () => until(() => removals >= count && slotsDone() && noticed, undefined, 'account fold completion')
}

test('a credential home shares everything except the credential', async (t) => {
  const root = await home()
  t.after(() => rm(root, { recursive: true, force: true }))
  const primary = join(root, 'agent')
  await mkdir(join(primary, 'sessions'), { recursive: true })
  await writeFile(join(primary, 'sessions', 'one.jsonl'), 'thread\n')
  await writeFile(join(primary, 'config.toml'), 'model = "x"\n')
  await writeFile(join(primary, 'auth.json'), '{"token":"primary"}')

  const slot = join(root, 'slot')
  linkHome(primary, slot)

  // The session store is the same file on disk, not a copy: this is what lets
  // every account of one agent open every one of that agent's threads.
  assert.equal(await readFile(join(slot, 'sessions', 'one.jsonl'), 'utf8'), 'thread\n')
  assert.equal(await readlink(join(slot, 'sessions')), join(primary, 'sessions'))
  assert.equal(await readFile(join(slot, 'config.toml'), 'utf8'), 'model = "x"\n')

  // The credential is the one thing that is not shared — the whole point.
  assert.equal(slotHasCredential(slot), false)
  await assert.rejects(() => stat(join(slot, 'auth.json')))

  // Writing the slot's own credential leaves the agent's alone.
  await writeFile(join(slot, 'auth.json'), '{"token":"second"}')
  assert.equal(slotHasCredential(slot), true)
  assert.equal(await readFile(join(primary, 'auth.json'), 'utf8'), '{"token":"primary"}')
})

/**
 * The one thing sharing a home is *for*, beyond the credential.
 *
 * Codex keeps one `flock` per conversation in `thread-writer-locks` so that
 * exactly one process is ever appending to a thread's rollout. A slot farmed
 * before the agent had ever opened a conversation would find no directory to
 * link, make its own, and leave two accounts each certain they were the only
 * writer — two processes appending to one file. So the directory is created
 * in order to be shared.
 */
test('the lock directory is shared even before the agent has made one', async (t) => {
  const root = await home()
  t.after(() => rm(root, { recursive: true, force: true }))
  const primary = join(root, 'agent')
  await mkdir(primary, { recursive: true })
  await writeFile(join(primary, 'config.toml'), 'model = "x"\n')

  const slot = join(root, 'slot')
  linkHome(primary, slot)

  assert.equal(await readlink(join(slot, 'thread-writer-locks')), join(primary, 'thread-writer-locks'))
  // A lock one account takes is a file the other can see, which is the whole
  // point: the operating system refuses the second writer.
  await writeFile(join(primary, 'thread-writer-locks', 'thread-1.lock'), '')
  assert.equal((await stat(join(slot, 'thread-writer-locks', 'thread-1.lock'))).isFile(), true)

  // And a second account of the same agent lands on the same directory.
  const other = join(root, 'slot-2')
  linkHome(primary, other)
  assert.equal(await readlink(join(other, 'thread-writer-locks')), join(primary, 'thread-writer-locks'))
})

test('relinking picks up new files and repairs a link the agent overwrote', async (t) => {
  const root = await home()
  t.after(() => rm(root, { recursive: true, force: true }))
  const primary = join(root, 'agent')
  await mkdir(primary, { recursive: true })
  await writeFile(join(primary, 'config.toml'), 'first\n')
  const slot = join(root, 'slot')
  linkHome(primary, slot)

  // A file the agent rewrites atomically lands as a real file where the link
  // was; left alone the slot would quietly drift into a private copy.
  await rm(join(slot, 'config.toml'))
  await writeFile(join(slot, 'config.toml'), 'diverged\n')
  await writeFile(join(primary, 'config.toml'), 'second\n')
  await writeFile(join(primary, 'skills.json'), '[]')
  linkHome(primary, slot)
  assert.equal(await readFile(join(slot, 'config.toml'), 'utf8'), 'second\n')
  assert.equal(await readFile(join(slot, 'skills.json'), 'utf8'), '[]')

  // And a link to something the agent no longer has is pruned, because a
  // dangling `config.toml` reads worse than an absent one.
  await rm(join(primary, 'skills.json'))
  linkHome(primary, slot)
  await assert.rejects(() => stat(join(slot, 'skills.json')))
})

test('removing a slot never reaches the files it only linked to', async (t) => {
  const root = await home()
  t.after(() => rm(root, { recursive: true, force: true }))
  const primary = join(root, 'agent')
  await mkdir(join(primary, 'sessions'), { recursive: true })
  await writeFile(join(primary, 'sessions', 'one.jsonl'), 'thread\n')

  const slots = new AccountSlots(join(root, 'accounts.json'))
  const slot = slots.add(FAKE_RUNTIME_ID, primary, root)
  assert.equal(slots.of(FAKE_RUNTIME_ID).length, 1)
  assert.equal(await readFile(join(slot.home, 'sessions', 'one.jsonl'), 'utf8'), 'thread\n')

  slots.remove(slot.id)
  assert.equal(slots.of(FAKE_RUNTIME_ID).length, 0)
  await assert.rejects(() => stat(slot.home))
  assert.equal(await readFile(join(primary, 'sessions', 'one.jsonl'), 'utf8'), 'thread\n')
})

test('a slot nobody finished signing into is dropped on the next start', async (t) => {
  const root = await home()
  t.after(() => rm(root, { recursive: true, force: true }))
  const primary = join(root, 'agent')
  await mkdir(primary, { recursive: true })
  const slots = new AccountSlots(join(root, 'accounts.json'))

  const abandoned = slots.add(FAKE_RUNTIME_ID, primary, root)
  const used = slots.add(FAKE_RUNTIME_ID, primary, root)
  await writeFile(join(used.home, 'auth.json'), '{"token":"second"}')

  // Otherwise a change of mind leaves a "Not connected" row behind, one per
  // click, which is what made adding an account feel broken.
  assert.deepEqual([...slots.pruneEmpty(FAKE_RUNTIME_ID)], [abandoned.id])
  assert.deepEqual(
    slots.of(FAKE_RUNTIME_ID).map((slot) => slot.id),
    [used.id],
  )
  await assert.rejects(() => stat(abandoned.home))
  assert.equal(slots.pruneEmpty(FAKE_RUNTIME_ID).length, 0)
})

/* --- one account, signed in twice ----------------------------------------- */

/**
 * The shape of a ChatGPT credential, as Codex 0.149.0 writes it: an OIDC id
 * token whose `sub` is the person and whose `chatgpt_account_id` is the
 * workspace. Written here rather than fixtured from a real file because a real
 * one is a live credential; every field these tests read is reproduced.
 */
const chatgptAuth = (
  subject: string,
  workspace: string | null,
  token = 'access',
  /** Where the workspace is written, since Codex puts it in both places. */
  carry: 'both' | 'claim' | 'tokenField' = 'both',
): string => {
  const claim = (value: unknown): string =>
    Buffer.from(JSON.stringify(value)).toString('base64url')
  const scoped: Record<string, unknown> = { chatgpt_plan_type: 'team' }
  if (workspace !== null && carry !== 'tokenField') scoped['chatgpt_account_id'] = workspace
  const idToken = [
    claim({ alg: 'RS256' }),
    claim({ sub: subject, email: `${subject}@example.com`, 'https://api.openai.com/auth': scoped }),
    'not-a-real-signature',
  ].join('.')
  return JSON.stringify({
    OPENAI_API_KEY: null,
    auth_mode: 'chatgpt',
    tokens: {
      access_token: token,
      refresh_token: `${token}-r`,
      id_token: idToken,
      ...(workspace !== null && carry !== 'claim' ? { account_id: workspace } : {}),
    },
  })
}

for (const cleanup of ['empty', 'duplicate'] as const) {
  for (const problemFirst of [false, true]) {
    for (const otherAgent of [false, true]) {
      test(`startup removes the selected repeated-id row: ${cleanup}, problem ${problemFirst ? 'first' : 'last'}, ${otherAgent ? 'different agents' : 'same agent'}`, async t => {
        const root = await home()
        t.after(() => rm(root, { recursive: true, force: true }))
        const primary = join(root, 'agent')
        await mkdir(primary, { recursive: true })
        const ownAuth = chatgptAuth('fixture-person', 'workspace-a')
        await writeFile(join(primary, 'auth.json'), ownAuth)
        const rows = [false, true].map((second) => ({
          id: FAKE_RUNTIME_ID,
          agent: second && otherAgent ? 'other-agent' as RuntimeId : FAKE_RUNTIME_ID,
          home: join(root, 'accounts', second ? 'second' : 'first'),
          createdAt: second ? 2 : 1,
        }))
        const credentials: (string | null)[] = []
        for (const [index, row] of rows.entries()) {
          await mkdir(row.home, { recursive: true })
          const problem = (index === 0) === problemFirst
          // Only in the home that stays: a real file is never deleted with an account.
          if (!problem) await writeFile(join(row.home, 'keep.txt'), 'retained home')
          const credential = problem
            ? cleanup === 'empty' ? null : ownAuth
            : chatgptAuth('fixture-person', 'workspace-b')
          credentials.push(credential)
          if (credential !== null) await writeFile(join(row.home, 'auth.json'), credential)
        }
        const file = join(root, 'accounts.json')
        const original = JSON.stringify({ accounts: rows })
        await writeFile(file, original)
        const slots = new AccountSlots(file)
        const problemIndex = problemFirst ? 0 : 1
        const problem = rows[problemIndex]!
        const retained = rows[1 - problemIndex]!
        const removed = cleanup === 'empty'
          ? slots.pruneEmpty(problem.agent)
          : slots.pruneDuplicates(problem.agent, primary)
        assert.deepEqual([...removed], [problem.id])
        assert.deepEqual(slots.list(), [retained], 'only the selected row is removed')
        assert.deepEqual(new AccountSlots(file).list(), [retained])
        assert.equal(existsSync(problem.home), false, 'the selected unshared home is purged')
        assert.equal(await readFile(join(retained.home, 'keep.txt'), 'utf8'), 'retained home')
        assert.equal(await readFile(join(retained.home, 'auth.json'), 'utf8'), credentials[1 - problemIndex])
        assert.equal(await readFile(join(primary, 'auth.json'), 'utf8'), ownAuth)
      })
    }
  }
}

for (const cleanup of ['empty', 'duplicate'] as const) {
  test(`startup ${cleanup} pruning keeps a home shared by a retained row`, async t => {
    const root = await home()
    t.after(() => rm(root, { recursive: true, force: true }))
    const primary = join(root, 'primary')
    const shared = join(root, 'accounts', 'shared')
    await mkdir(primary, { recursive: true })
    await mkdir(shared, { recursive: true })
    const auth = chatgptAuth('fixture-person', 'workspace-a')
    await writeFile(join(primary, 'auth.json'), auth)
    await writeFile(join(shared, 'keep.txt'), 'shared home')
    if (cleanup === 'duplicate') await writeFile(join(shared, 'auth.json'), auth)
    const rows = [
      { id: FAKE_RUNTIME_ID, agent: 'other-agent' as RuntimeId, home: shared, createdAt: 1 },
      { id: FAKE_RUNTIME_ID, agent: FAKE_RUNTIME_ID, home: shared, createdAt: 2 },
    ]
    const file = join(root, 'accounts.json')
    await writeFile(file, JSON.stringify({ accounts: rows }))
    const slots = new AccountSlots(file)
    const removed = cleanup === 'empty' ? slots.pruneEmpty(FAKE_RUNTIME_ID) : slots.pruneDuplicates(FAKE_RUNTIME_ID, primary)
    assert.deepEqual([...removed], [FAKE_RUNTIME_ID])
    assert.deepEqual(new AccountSlots(file).list(), [rows[0]])
    assert.equal(await readFile(join(shared, 'keep.txt'), 'utf8'), 'shared home')
    if (cleanup === 'duplicate') assert.equal(await readFile(join(shared, 'auth.json'), 'utf8'), auth)
    assert.equal(await readFile(join(primary, 'auth.json'), 'utf8'), auth)
  })
}

for (const purge of [false, true]) {
  for (const arrangement of ['separate', 'same', 'target contains retained', 'target contains dotdot-named retained', 'retained contains target', 'alias'] as const) {
    test(`removing the first duplicate-id row preserves the retained row and its ${arrangement} home, purge=${purge}`, async t => {
      const root = await home()
      t.after(() => rm(root, { recursive: true, force: true }))
      const accounts = join(root, 'accounts')
      const target = join(accounts, arrangement === 'retained contains target' ? 'parent/child' : 'target')
      const retained = arrangement === 'same' ? target
        : arrangement === 'target contains retained' ? join(target, 'nested')
        : arrangement === 'target contains dotdot-named retained' ? join(target, '..saved')
        : arrangement === 'retained contains target' ? join(accounts, 'parent')
        : join(accounts, 'retained')
      await mkdir(target, { recursive: true })
      if (arrangement === 'alias') await symlink(target, retained)
      else await mkdir(retained, { recursive: true })
      const targetAuth = chatgptAuth('fixture-person', 'workspace-b')
      const retainedAuth = arrangement === 'same' || arrangement === 'alias' ? targetAuth : chatgptAuth('fixture-person', 'workspace-c')
      await writeFile(join(target, 'auth.json'), targetAuth)
      await writeFile(join(retained, 'auth.json'), retainedAuth)
      const rows = [
        { id: FAKE_RUNTIME_ID, agent: FAKE_RUNTIME_ID, home: target, createdAt: 1 },
        { id: FAKE_RUNTIME_ID, agent: FAKE_RUNTIME_ID, home: retained, createdAt: 2 },
      ]
      const file = join(root, 'accounts.json')
      await writeFile(file, JSON.stringify({ accounts: rows }))
      const slots = new AccountSlots(file)
      assert.equal(slots.remove(FAKE_RUNTIME_ID, purge)?.home, target)
      assert.deepEqual(slots.list(), [rows[1]], 'removing one account never forgets another saved row with its id')
      assert.deepEqual(new AccountSlots(file).list(), [rows[1]], 'the retained row survives a roster reload')
      assert.equal(await readFile(join(retained, 'auth.json'), 'utf8'), retainedAuth, 'the retained credential home stays intact')
      if (purge && arrangement === 'separate') assert.equal(existsSync(target), false, 'an unshared removed home is purged')
      else assert.equal(await readFile(join(target, 'auth.json'), 'utf8'), targetAuth, 'overlapping homes are retained for their surviving owner')
    })
  }
}

test('an unresolved retained alias conservatively keeps the removed home', async t => {
  const root = await home()
  t.after(() => rm(root, { recursive: true, force: true }))
  const target = join(root, 'accounts', 'target')
  const alias = join(root, 'accounts', 'alias')
  await mkdir(target, { recursive: true })
  await writeFile(join(target, 'keep.txt'), 'retained data')
  await symlink(target, alias)
  const rows = [
    { id: FAKE_RUNTIME_ID, agent: FAKE_RUNTIME_ID, home: target, createdAt: 1 },
    { id: FAKE_RUNTIME_ID, agent: FAKE_RUNTIME_ID, home: alias, createdAt: 2 },
  ]
  const file = join(root, 'accounts.json')
  await writeFile(file, JSON.stringify({ accounts: rows }))
  const slots = new AccountSlots(file)
  const original = realpathSync.native
  try {
    realpathSync.native = ((path: Parameters<typeof original>[0], options?: Parameters<typeof original>[1]) => {
      if (path === alias) throw Object.assign(new Error('synthetic failure'), { code: 'EACCES' })
      return original(path, options as never)
    }) as typeof original
    slots.remove(FAKE_RUNTIME_ID)
  } finally { realpathSync.native = original }
  assert.deepEqual(new AccountSlots(file).list(), [rows[1]])
  assert.equal(await readFile(join(alias, 'keep.txt'), 'utf8'), 'retained data')
})

test('a dangling retained alias conservatively keeps an otherwise unshared home', async t => {
  const root = await home()
  t.after(() => rm(root, { recursive: true, force: true }))
  const target = join(root, 'accounts', 'target')
  const alias = join(root, 'accounts', 'alias')
  await mkdir(target, { recursive: true })
  await writeFile(join(target, 'keep.txt'), 'retained conservatively')
  await symlink(target, alias)
  const rows = [
    { id: FAKE_RUNTIME_ID, agent: FAKE_RUNTIME_ID, home: target, createdAt: 1 },
    { id: FAKE_RUNTIME_ID, agent: FAKE_RUNTIME_ID, home: alias, createdAt: 2 },
  ]
  const file = join(root, 'accounts.json')
  await writeFile(file, JSON.stringify({ accounts: rows }))
  const slots = new AccountSlots(file)
  assert.equal(slots.list().length, 2)
  await rm(alias)
  await symlink(join(root, 'accounts', 'missing'), alias)
  slots.remove(FAKE_RUNTIME_ID)
  assert.deepEqual(slots.list(), [rows[1]])
  assert.equal(await readFile(join(target, 'keep.txt'), 'utf8'), 'retained conservatively')
})

test('a real parent-directory escape is refused even with a dotdot-prefixed sibling', async t => {
  const root = await home()
  t.after(() => rm(root, { recursive: true, force: true }))
  const outside = join(root, '..saved')
  await mkdir(outside, { recursive: true })
  await writeFile(join(outside, 'keep.txt'), 'outside')
  const file = join(root, 'accounts.json')
  await writeFile(file, JSON.stringify({ accounts: [
    { id: FAKE_RUNTIME_ID, agent: FAKE_RUNTIME_ID, home: join(root, 'accounts', '..', '..saved'), createdAt: 1 },
  ] }))
  const slots = new AccountSlots(file)
  assert.deepEqual(slots.list(), [])
  slots.pruneEmpty(FAKE_RUNTIME_ID)
  assert.equal(await readFile(join(outside, 'keep.txt'), 'utf8'), 'outside')
})

test('account removal requires the saved slot object and refuses copies, mismatches and stale selectors', async t => {
  const root = await home()
  t.after(() => rm(root, { recursive: true, force: true }))
  const rows = ['retained', 'selected'].map((name, index) => ({
    id: FAKE_RUNTIME_ID, agent: FAKE_RUNTIME_ID, home: join(root, 'accounts', name), createdAt: index,
  }))
  for (const row of rows) {
    await mkdir(row.home, { recursive: true })
    await writeFile(join(row.home, 'auth.json'), chatgptAuth('fixture-person', row.home))
  }
  const file = join(root, 'accounts.json')
  await writeFile(file, JSON.stringify({ accounts: rows }))
  const slots = new AccountSlots(file)
  const selected = slots.list()[1]!
  const untouched = await readFile(file, 'utf8')
  assert.equal(slots.remove(FAKE_RUNTIME_ID, true, { ...selected }), null, 'a copied selector cannot choose another saved row')
  assert.equal(slots.remove('other-runtime' as RuntimeId, true, selected), null, 'the selected row must match the runtime')
  assert.equal(await readFile(file, 'utf8'), untouched)
  assert.equal(slots.remove(FAKE_RUNTIME_ID, true, selected), selected)
  assert.equal(existsSync(selected.home), false)
  assert.equal(slots.remove(FAKE_RUNTIME_ID, true, selected), null, 'a stale selector cannot remove the surviving peer')
  assert.deepEqual(new AccountSlots(file).list(), [rows[0]])
  assert.equal(existsSync(join(rows[0]!.home, 'auth.json')), true)
})

test('an identity is the person and the workspace, never the email alone', async (t) => {
  const root = await home()
  t.after(() => rm(root, { recursive: true, force: true }))
  const at = async (name: string, body: string): Promise<string> => {
    const where = join(root, name)
    await mkdir(where, { recursive: true })
    await writeFile(join(where, 'auth.json'), body)
    return where
  }

  // Two sign-ins of one account: different tokens every time, same person.
  const first = await at('first', chatgptAuth('user-a', 'workspace-1', 'one'))
  const again = await at('again', chatgptAuth('user-a', 'workspace-1', 'two'))
  assert.equal(accountIdentity(first), accountIdentity(again))

  // The same person in a second ChatGPT workspace is a second account, with
  // its own limits — folding those together would delete a real account.
  const elsewhere = await at('elsewhere', chatgptAuth('user-a', 'workspace-2'))
  assert.notEqual(accountIdentity(first), accountIdentity(elsewhere))

  // Two people in one workspace are two accounts too, which is why an email
  // and a workspace are both needed and neither is enough.
  const colleague = await at('colleague', chatgptAuth('user-b', 'workspace-1'))
  assert.notEqual(accountIdentity(first), accountIdentity(colleague))

  // Nothing readable is "cannot tell", which is never "the same".
  assert.equal(accountIdentity(join(root, 'nowhere')), null)
  assert.equal(accountIdentity(await at('empty', 'not json')), null)
  assert.equal(accountIdentity(await at('anonymous', '{"tokens":{"access_token":"x"}}')), null)

  // An API-key home has no token; the key is the identity, and is hashed
  // rather than kept — the fingerprint must not contain it.
  const keyed = await at('keyed', '{"OPENAI_API_KEY":"sk-secret","auth_mode":"apiKey"}')
  const keyedAgain = await at('keyed-again', '{"OPENAI_API_KEY":"sk-secret"}')
  assert.equal(accountIdentity(keyed), accountIdentity(keyedAgain))
  assert.ok(!String(accountIdentity(keyed)).includes('sk-secret'))
  assert.notEqual(accountIdentity(keyed), accountIdentity(await at('other-key', '{"OPENAI_API_KEY":"sk-other"}')))
})

test('a credential with no workspace is "cannot tell", never "the same"', async (t) => {
  const root = await home()
  t.after(() => rm(root, { recursive: true, force: true }))
  const at = async (name: string, body: string): Promise<string> => {
    const where = join(root, name)
    await mkdir(where, { recursive: true })
    await writeFile(join(where, 'auth.json'), body)
    return where
  }

  // Codex documents the claim as optional — "this may be `null` when the prior
  // auth state did not include a workspace identifier" — so a token can arrive
  // with a person and no workspace. Two of those are not knowably one account:
  // they could be the same person's two workspaces, which is exactly the pair
  // this whole function exists to keep apart. Folding them would delete a real
  // account, so the answer is null and both rows stay.
  const one = await at('one', chatgptAuth('user-a', null, 'first'))
  const two = await at('two', chatgptAuth('user-a', null, 'second'))
  assert.equal(accountIdentity(one), null)
  assert.equal(accountIdentity(two), null)

  // Either place Codex writes the workspace is enough — it copies the claim
  // into `tokens.account_id`, so a file carrying only one of them is still
  // fully identified, and identified the same way.
  const claimOnly = await at('claim', chatgptAuth('user-a', 'workspace-1', 'a', 'claim'))
  const fieldOnly = await at('field', chatgptAuth('user-a', 'workspace-1', 'b', 'tokenField'))
  assert.notEqual(accountIdentity(claimOnly), null)
  assert.equal(accountIdentity(claimOnly), accountIdentity(fieldOnly))

  // And a workspaceless credential is never folded into a complete one.
  assert.notEqual(accountIdentity(one), accountIdentity(claimOnly))
})

test('two accounts with no workspace between them are both left alone', async (t) => {
  const root = await home()
  t.after(() => rm(root, { recursive: true, force: true }))
  const primary = join(root, 'agent')
  await mkdir(primary, { recursive: true })
  await writeFile(join(primary, 'auth.json'), chatgptAuth('user-a', null, 'first'))
  const slots = new AccountSlots(join(root, 'accounts.json'))

  const slot = slots.add(FAKE_RUNTIME_ID, primary, root)
  await writeFile(join(slot.home, 'auth.json'), chatgptAuth('user-a', null, 'second'))

  // The sweep is not allowed to guess. A duplicate row is the bug still being
  // visible; a wrong fold is an account gone.
  assert.deepEqual([...slots.pruneDuplicates(FAKE_RUNTIME_ID, primary)], [])
  assert.deepEqual(
    slots.of(FAKE_RUNTIME_ID).map((entry) => entry.id),
    [slot.id],
  )
})

test('a slot signed in as somebody the user already is gets folded away', async (t) => {
  const root = await home()
  t.after(() => rm(root, { recursive: true, force: true }))
  const primary = join(root, 'agent')
  await mkdir(primary, { recursive: true })
  await writeFile(join(primary, 'auth.json'), chatgptAuth('user-a', 'workspace-1'))
  const slots = new AccountSlots(join(root, 'accounts.json'))

  const copy = slots.add(FAKE_RUNTIME_ID, primary, root)
  await writeFile(join(copy.home, 'auth.json'), chatgptAuth('user-a', 'workspace-1', 'fresh'))
  const second = slots.add(FAKE_RUNTIME_ID, primary, root)
  await writeFile(join(second.home, 'auth.json'), chatgptAuth('user-b', 'workspace-1'))
  const third = slots.add(FAKE_RUNTIME_ID, primary, root)
  await writeFile(join(third.home, 'auth.json'), chatgptAuth('user-b', 'workspace-1', 'copy'))

  // The agent's own account wins, then the oldest slot: the copy of the
  // primary goes, and of the two `user-b` rows the first one stays.
  assert.deepEqual([...slots.pruneDuplicates(FAKE_RUNTIME_ID, primary)], [copy.id, third.id])
  assert.deepEqual(
    slots.of(FAKE_RUNTIME_ID).map((slot) => slot.id),
    [second.id],
  )
  await assert.rejects(() => stat(copy.home))

  // The credential the fold dropped is one the surviving account still holds:
  // the agent's own home must be untouched by the repair.
  assert.equal(await readFile(join(primary, 'auth.json'), 'utf8'), chatgptAuth('user-a', 'workspace-1'))
  assert.equal(slots.pruneDuplicates(FAKE_RUNTIME_ID, primary).length, 0)
})

test('a gateway account is never folded into the plan account beside it', async (t) => {
  const root = await home()
  t.after(() => rm(root, { recursive: true, force: true }))
  const primary = join(root, 'agent')
  await mkdir(primary, { recursive: true })
  await writeFile(join(primary, 'auth.json'), chatgptAuth('user-a', 'workspace-1'))
  const slots = new AccountSlots(join(root, 'accounts.json'))

  // It has no `auth.json` at all — its key is the broker's — so it can never
  // match anything, which is what keeps `pruneDuplicates` off it.
  const paid = slots.add(FAKE_RUNTIME_ID, primary, root, {
    name: 'Acme',
    endpoint: 'https://gateway.example',
    credentialRef: 'ref-1',
  })
  assert.equal(accountIdentity(paid.home), null)
  assert.deepEqual([...slots.pruneDuplicates(FAKE_RUNTIME_ID, primary)], [])
  assert.deepEqual(
    slots.of(FAKE_RUNTIME_ID).map((slot) => slot.id),
    [paid.id],
  )
})

test('the roster survives a restart, and a damaged one is put aside and not fatal', async (t) => {
  const root = await home()
  t.after(() => rm(root, { recursive: true, force: true }))
  const primary = join(root, 'agent')
  await mkdir(primary, { recursive: true })
  const file = join(root, 'accounts.json')

  const first = new AccountSlots(file)
  const slot = first.add(FAKE_RUNTIME_ID, primary, root)
  assert.deepEqual([...new AccountSlots(file).list()], [slot])

  await writeFile(file, 'not json')
  assert.deepEqual([...new AccountSlots(file).list()], [])
  const aside = (await readdir(root)).filter(name => name.startsWith('accounts.json.damaged-'))
  assert.equal(aside.length, 1)
  assert.equal(await readFile(join(root, aside[0]!), 'utf8'), 'not json')
})

test('saved account slots survive when the roster cannot be read', async (t) => {
  const root = await home()
  t.after(() => rm(root, { recursive: true, force: true }))
  const primary = join(root, 'agent')
  await mkdir(primary)
  const file = join(root, 'accounts.json')
  const slot = new AccountSlots(file).add(FAKE_RUNTIME_ID, primary, root)
  const original = await readFile(file, 'utf8')

  const realRead = fs.readFileSync
  let denied = true
  const read = t.mock.method(fs, 'readFileSync', (...args: Parameters<typeof realRead>) => {
    if (denied && args[0] === file) throw Object.assign(new Error('Permission denied'), { code: 'EACCES' })
    return realRead(...args)
  })
  syncBuiltinESMExports()
  try {
    const slots = new AccountSlots(file)
    assert.deepEqual(slots.list(), [])
    let refusal: unknown
    try { slots.add(FAKE_RUNTIME_ID, primary, root) } catch (error) { refusal = error }
    assert.equal(await readFile(file, 'utf8'), original)
    const message = { message: `HarnessDesk could not read ${file}. Give your user access to it, then try again.` }
    assert.deepEqual((refusal as Error | undefined)?.message, message.message)

    denied = false
    assert.deepEqual(slots.list(), [slot])
    const owned = slots.find(slot.id)!
    denied = true
    assert.throws(() => slots.forgetDurably(owned.id, owned), message)
    assert.equal(await readFile(file, 'utf8'), original)
    denied = false
    const added = slots.add(FAKE_RUNTIME_ID, primary, root)
    assert.deepEqual(new AccountSlots(file).list(), [slot, added])
  } finally {
    read.mock.restore()
    syncBuiltinESMExports()
  }
})

test('an account that could not be saved is not added, and says so', async (t) => {
  const root = await home()
  const desk = join(root, 'desk')
  t.after(async () => { await chmod(desk, 0o700); await rm(root, { recursive: true, force: true }) })
  const primary = join(root, 'agent')
  await mkdir(primary)
  await mkdir(join(desk, 'accounts'), { recursive: true })
  const file = join(desk, 'accounts.json')
  const slots = new AccountSlots(file)
  const kept = slots.add(FAKE_RUNTIME_ID, primary, desk)
  // The list can be read and not replaced, as on a disk that filled up.
  await chmod(desk, 0o500)
  assert.throws(() => slots.add(FAKE_RUNTIME_ID, primary, desk), /account was not added.*could not save/)
  assert.deepEqual(slots.list(), [kept])
  assert.deepEqual(await readdir(join(desk, 'accounts')), [String(kept.id)], 'and nothing of it is left behind')
})

/** A host whose fake agent can hold more than one account. */
const hostWithAccounts = async (options: {
  /**
   * Every account this factory makes plays an agent that cannot answer for
   * itself until it has started — which is what Codex does, and what a caller
   * that acts on a fresh account id runs into.
   */
  readonly newAccountsNeedStart?: boolean
  /** How long a new account takes to start, when `newAccountsNeedStart` is set. */
  readonly newAccountStartMs?: number
  /** Passed straight to the host, so a test can make the deadline short. */
  readonly startTimeoutMs?: number
  /** The original account's internal name, so a test can tell it from the name people see. */
  readonly ownName?: string
  /** The agent holds one account and no more. */
  readonly single?: boolean
  /** Facts declared by an account factory, independent of agent identity. */
  readonly namedAccounts?: boolean
  /** Whether this fake agent supports accounts on a custom endpoint. */
  readonly gateways?: boolean
  /** Handed to the host, so a test can drive the registry's own verbs. */
  readonly agents?: AgentDirectory
} = {}): Promise<{
  host: Host
  stateDir: string
  primary: string
  slots: AccountSlots
  accounts: AccountFactory
  /** Every runtime the factory made, so a test can drive one directly. */
  created: Map<string, FakeRuntime>
  /** The name each add was asked for, in order. */
  names: (string | undefined)[]
  own: FakeRuntime
}> => {
  const stateDir = await mkdtemp(join(tmpdir(), 'harnessdesk-accounts-host-'))
  const primary = join(stateDir, 'agent')
  await mkdir(primary, { recursive: true })
  const slots = new AccountSlots(join(stateDir, 'accounts.json'))
  const created = new Map<string, FakeRuntime>()
  const names: (string | undefined)[] = []
  const accounts: AccountFactory = {
    canAdd: (info: RuntimeInfo) => !options.single && (info.id === FAKE_RUNTIME_ID || slots.find(info.id) !== null),
    slotOf: (info: RuntimeInfo) => {
      if (info.id !== FAKE_RUNTIME_ID && !slots.find(info.id)) return null
      const slot = slots.find(info.id)
      return slot
        ? {
            agent: slot.agent,
            home: slot.home,
            removable: true,
            ...(options.namedAccounts ? { asksName: true as const, ownSessions: true as const } : {}),
            ...(options.gateways ? { gateways: true as const } : {}),
            ...(slot.gateway ? { gateway: { ...slot.gateway } } : {}),
          }
        : { agent: FAKE_RUNTIME_ID, home: primary, removable: false, ...(options.namedAccounts ? { asksName: true as const, ownSessions: true as const } : {}), ...(options.gateways ? { gateways: true as const } : {}) }
    },
    add: async (info: RuntimeInfo, gateway, name): Promise<AgentRuntime> => {
      names.push(name)
      const slot = slots.add(slots.find(info.id)?.agent ?? info.id, primary, stateDir, gateway)
      // A label per slot, so a test can tell which row a notice named.
      const runtime = new FakeRuntime({
        id: slot.id,
        name: 'Fake Runtime',
        accountLabel: `slot-${created.size + 1}@example.com`,
      })
      if (options.newAccountsNeedStart) {
        runtime.accountNeedsStart = true
        runtime.signInDriveable = true
        if (options.newAccountStartMs !== undefined) runtime.startDelayMs = options.newAccountStartMs
      }
      created.set(slot.id, runtime)
      return runtime
    },
    remove: async (id: RuntimeInfo['id']) => {
      slots.remove(id)
    },
    identityOf: (info: RuntimeInfo) => {
      const slot = slots.find(info.id)
      if (slot?.gateway) return null
      return accountIdentity(slot?.home ?? primary)
    },
    ownsSlot: runtime => runtime.info.id === FAKE_RUNTIME_ID || slots.find(runtime.info.id) !== null,
    identityOrder: info => {
      const slot = slots.find(info.id)
      return slot ? slots.of(slot.agent).indexOf(slot) : null
    },
    prepare: async (id, resolved) => {
      const slot = slots.find(id)
      if (!slot?.gateway) return
      writeGatewayConfig(slot.home, resolved.name, resolved.endpoint)
    },
  }
  const host = new Host({
    logger: silent,
    accounts,
    state: new StateStore(join(stateDir, 'state.json')),
    version: '9.9.9',
    ...(options.agents ? { agents: options.agents } : {}),
    ...(options.startTimeoutMs === undefined ? {} : { startTimeoutMs: options.startTimeoutMs }),
  })
  const own = new FakeRuntime({ accountLabel: 'olivia@example.com', ...(options.ownName ? { name: options.ownName } : {}) })
  host.register(own)
  await host.start()
  return { host, stateDir, primary, slots, accounts, created, names, own }
}

for (const failure of ['allocation', 'already registered', 'registration', 'observation restore', 'partial registration', 'commit'] as const) {
  test(`a failed account ${failure} rolls back its allocation and only its new gateway key`, async t => {
    const { host, stateDir, slots, accounts, created, own } = await hostWithAccounts({ gateways: true })
    t.after(async () => { await host.dispose(); await rm(stateDir, { recursive: true, force: true }) })
    await host.credentials.store('Existing gateway', 'fixture-existing', { kind: 'gateway' })
    const before = await host.credentials.describe()
    let commits = 0
    const rolledBack: RuntimeId[] = []
    accounts.commitAdd = runtime => {
      commits += 1
      assert.equal(host.ownsRuntime(runtime), true, 'ownership commits only after registration')
      if (failure === 'commit') throw new Error('fixture commit failed')
    }
    accounts.rollbackAdd = async runtime => {
      assert.equal(host.ownsRuntime(runtime), false, 'a rejected allocation is unregistered before rollback')
      rolledBack.push(runtime.info.id)
      slots.remove(runtime.info.id)
    }
    if (failure === 'registration') t.mock.method(host, 'register', () => { throw new Error('fixture registration failed') })
    if (failure === 'allocation') t.mock.method(accounts, 'add', async () => { throw new Error('fixture allocation failed') })
    if (failure === 'already registered') t.mock.method(accounts, 'add', async () => own)
    if (failure === 'observation restore') {
      const add = accounts.add.bind(accounts)
      t.mock.method(accounts, 'add', async (...args: Parameters<AccountFactory['add']>) => {
        const runtime = await add(...args)
        runtime.restoreObservations = () => { throw new Error('fixture observation restore failed') }
        return runtime
      })
    }
    if (failure === 'partial registration') {
      const register = host.register.bind(host)
      t.mock.method(host, 'register', (runtime: AgentRuntime) => { register(runtime); throw new Error('fixture partial registration failed') })
    }
    await assert.rejects(host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID,
      gateway: { name: 'New gateway', endpoint: 'http://127.0.0.1:9/v1', apiKey: 'fixture-new' } }), failure === 'already registered'
        ? /already registered runtime/ : /fixture (allocation|registration|observation restore|partial registration|commit) failed/)
    assert.equal(commits, failure === 'commit' ? 1 : 0)
    assert.deepEqual(rolledBack, [...created.keys()], 'a failed allocation invokes rollback for its own runtime')
    assert.equal(slots.list().length, 0)
    for (const id of created.keys()) assert.equal(existsSync(join(stateDir, 'accounts', id)), false)
    for (const runtime of created.values()) assert.equal(host.ownsRuntime(runtime), false, 'failed registration never owns a runtime')
    assert.deepEqual(await host.credentials.describe(), before, 'cleanup keeps the existing key')
    assert.deepEqual(host.syncPayload().params.runtimes.map(info => info.id), [FAKE_RUNTIME_ID])
  })
}

test('adding an account registers a second runtime and tells every client', async (t) => {
  const { host, stateDir } = await hostWithAccounts()
  t.after(async () => {
    await host.dispose()
    await rm(stateDir, { recursive: true, force: true })
  })
  const seen: string[] = []
  host.addBroadcaster((notification) => seen.push(notification.method))

  const before = host.syncPayload().params.runtimes
  assert.equal(before.length, 1)
  assert.equal(before[0]?.slot?.removable, false)
  assert.equal(before[0]?.slot?.canAdd, true)

  const added = await host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID })
  assert.notEqual(added.runtime, FAKE_RUNTIME_ID)
  assert.equal(added.info.slot?.agent, FAKE_RUNTIME_ID)
  assert.equal(added.info.slot?.removable, true)
  assert.ok(seen.includes('runtime/added'))

  // The original account is still there — the bug this whole thing fixes is a
  // second sign-in replacing the first.
  const after = host.syncPayload().params.runtimes.map((info) => info.id)
  assert.deepEqual([...after].sort(), [FAKE_RUNTIME_ID, added.runtime].sort())
})

for (const namedAccounts of [true, false]) {
  test(`account naming and session facts reach clients only when declared (${namedAccounts})`, async (t) => {
    const { host, stateDir } = await hostWithAccounts({ namedAccounts })
    t.after(async () => { await host.dispose(); await rm(stateDir, { recursive: true, force: true }) })
    const check = (info: RuntimeInfo) => {
      assert.equal(info.slot?.asksName, namedAccounts ? true : undefined)
      assert.equal(info.slot?.ownSessions, namedAccounts ? true : undefined)
      if (!namedAccounts) {
        assert.equal(Object.hasOwn(info.slot!, 'asksName'), false)
        assert.equal(Object.hasOwn(info.slot!, 'ownSessions'), false)
      }
    }
    check(host.syncPayload().params.runtimes[0]!)
    const added = await host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID })
    check(added.info)
    for (const info of host.syncPayload().params.runtimes) check(info)
  })
}

for (const gateways of [true, false]) {
  test(`gateway support reaches clients only when the factory declares it (${gateways})`, async (t) => {
    const { host, stateDir } = await hostWithAccounts({ gateways })
    t.after(async () => { await host.dispose(); await rm(stateDir, { recursive: true, force: true }) })
    const check = (info: RuntimeInfo) => {
      assert.equal(info.slot?.gateways, gateways ? true : undefined)
      assert.equal(Object.hasOwn(info.slot!, 'gateways'), gateways)
    }
    check(host.syncPayload().params.runtimes[0]!)
    const added = await host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID })
    check(added.info)
    for (const info of host.syncPayload().params.runtimes) check(info)
  })
}

test('the name a person gives an account reaches the factory', async (t) => {
  // Some agents cannot be named from their credential — the desk can read
  // only that an Antigravity row is signed in to "a Google account" — so the
  // name the person typed travels with the add and becomes the row's. Codex
  // ignores it, which is why this only holds that it arrives.
  const { host, stateDir, names } = await hostWithAccounts()
  t.after(async () => {
    await host.dispose()
    await rm(stateDir, { recursive: true, force: true })
  })

  await host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID, name: 'Work account' })

  assert.deepEqual(names, ['Work account'])
})

test('removing an agent row that is an extra account signs it out first', async (t) => {
  // An extra account is an ordinary registry row, so "Remove agent" used to
  // drop the row and leave the account signed in with its folder still on
  // disk. It takes the account's own road instead: sign out, unregister,
  // then forget the home.
  const registryDir = await mkdtemp(join(tmpdir(), 'harnessdesk-accounts-registry-'))
  const store = new AgentRegistryStore(join(registryDir, 'agents.json'))
  const directory = new AgentDirectory({
    store,
    build: () => {
      throw new Error('nothing is built in this test')
    },
    usageFor: () => null,
  })
  const { host, stateDir, created } = await hostWithAccounts({ agents: directory })
  t.after(async () => {
    await host.dispose()
    await rm(stateDir, { recursive: true, force: true })
    await rm(registryDir, { recursive: true, force: true })
  })

  const added = await host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID })
  // The row is in the registry, which is what puts "Remove agent" beside it.
  store.add({ id: String(added.runtime), name: 'Fake Runtime 2', command: 'fake' })

  await host.call('acp/remove', { runtime: added.runtime })

  assert.equal(created.get(String(added.runtime))?.loggedOut, true)
  assert.equal(
    host.syncPayload().params.runtimes.some((info) => info.id === added.runtime),
    false,
  )
  // And the registry row was left to the factory to forget — the wiring's
  // factory does exactly that (`acp-accounts.ts`); this fake one forgets only
  // its slot, which is the mark that `acp/remove` did not reach
  // `agents.remove` and drop the row behind the factory's back.
  assert.equal(store.has(String(added.runtime)), true)
})

test('an added account can be signed in the moment the add answers', async (t) => {
  // The bug this pins: the host answered `runtime/account/add` with the new
  // id while that account's agent was still starting. The interface's very
  // next act is to sign the account in — and Codex answers neither
  // `account/read` nor `account/login/start` until its app-server is up, so
  // the sign-in page saw an agent with no way in and the one-click "Add
  // account" started nothing at all, silently. The row was made; that was the
  // whole of what the button did.
  const { host, stateDir } = await hostWithAccounts({ newAccountsNeedStart: true })
  t.after(async () => {
    await host.dispose()
    await rm(stateDir, { recursive: true, force: true })
  })

  const added = await host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID })

  const status = await host.call('runtime/account', { runtime: added.runtime })
  assert.deepEqual(
    status.signInMethods.map((method) => method.id),
    ['fake-browser'],
  )
  const login = await host.call('runtime/login', {
    runtime: added.runtime,
    method: 'fake-browser',
  })
  assert.equal(login.type, 'browser')
})

test('an account whose agent will not start still arrives, with the row and the reason', async (t) => {
  // The other half of the bargain the wait makes. Waiting is bounded — the
  // host gives up *waiting* at `startTimeoutMs` while the attempt runs on —
  // so an agent that hangs on boot costs the deadline and not the account:
  // the row was pushed before the wait, it is registered when the call
  // answers, and its health is what says why it is not ready. Without this
  // the promise in `#addAccount`'s comment is only a comment.
  const { host, stateDir } = await hostWithAccounts({
    newAccountsNeedStart: true,
    newAccountStartMs: 600,
    startTimeoutMs: 30,
  })
  t.after(async () => {
    await host.dispose()
    await rm(stateDir, { recursive: true, force: true })
  })
  const seen: string[] = []
  host.addBroadcaster((notification) => seen.push(notification.method))

  const started = Date.now()
  const added = await host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID })

  // It answered on the deadline rather than on the start. The gap is wide
  // enough that a slow machine cannot make a passing run look like a failing
  // one, and narrow enough that the suite does not sit through the start.
  const waited = Date.now() - started
  assert.ok(waited < 400, `the add waited ${waited}ms — that is the start, not the deadline`)
  assert.ok(seen.includes('runtime/added'))
  assert.deepEqual(
    host.syncPayload().params.runtimes.map((info) => info.id).sort(),
    [FAKE_RUNTIME_ID, added.runtime].sort(),
  )
})

test('removing an account unregisters it and forgets its home', async (t) => {
  const { host, stateDir, slots } = await hostWithAccounts()
  t.after(async () => {
    await host.dispose()
    await rm(stateDir, { recursive: true, force: true })
  })
  const added = await host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID })
  const seen: string[] = []
  host.addBroadcaster((notification) => seen.push(notification.method))

  await host.call('runtime/account/remove', { runtime: added.runtime })
  assert.ok(seen.includes('runtime/removed'))
  assert.deepEqual(
    host.syncPayload().params.runtimes.map((info) => info.id),
    [FAKE_RUNTIME_ID],
  )
  assert.equal(slots.list().length, 0)
})

test('a disposal failure after durable removal does not purge the credential home', async t => {
  const { host, stateDir, slots, accounts, created } = await hostWithAccounts()
  t.after(async () => { await rm(stateDir, { recursive: true, force: true }) })
  const added = await host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID })
  const slot = slots.find(added.runtime)!
  await writeFile(join(slot.home, 'auth.json'), chatgptAuth('person', 'workspace'))
  const owner = created.get(added.runtime)!
  owner.logout = async () => {}
  let attempts = 0
  owner.dispose = async () => { if (++attempts === 1) throw new Error('synthetic dispose failure') }
  accounts.prepareRemove = runtime => {
    assert.equal(runtime, owner)
    slots.forgetDurably(runtime.info.id, slot)
    return purge => { if (purge) slots.purge(slot) }
  }
  await assert.rejects(host.call('runtime/account/remove', { runtime: added.runtime }), /did not shut down/)
  assert.equal(slots.find(added.runtime), null)
  assert.equal(await readFile(join(slot.home, 'auth.json'), 'utf8'), chatgptAuth('person', 'workspace'))
  await host.dispose()
  assert.equal(attempts, 2, 'host shutdown retries the exact failed runtime handle')
})

test('host shutdown waits for an in-flight removal failure and retries that exact handle', async t => {
  const { host, stateDir, slots, accounts, created } = await hostWithAccounts()
  t.after(async () => { await rm(stateDir, { recursive: true, force: true }) })
  const added = await host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID })
  const slot = slots.find(added.runtime)!
  await writeFile(join(slot.home, 'auth.json'), chatgptAuth('person', 'workspace'))
  const owner = created.get(added.runtime)!
  let enter!: () => void, release!: () => void
  const entered = new Promise<void>(resolve => { enter = resolve })
  const gate = new Promise<void>(resolve => { release = resolve })
  let attempts = 0
  owner.logout = async () => {}
  owner.dispose = async () => { if (++attempts === 1) { enter(); await gate; throw new Error('synthetic shutdown failure') } }
  accounts.prepareRemove = runtime => {
    slots.forgetDurably(runtime.info.id, slot)
    return purge => { if (purge) slots.purge(slot) }
  }
  const removal = host.call('runtime/account/remove', { runtime: added.runtime })
  await entered
  const closing = host.dispose()
  release()
  await assert.rejects(removal, /did not shut down/)
  await closing
  assert.equal(attempts, 2, 'the in-flight owner is retried before shutdown completes')
  assert.equal(existsSync(slot.home), true)
})

test('a failed managed logout restores the exact row and leaves owner and home intact', async t => {
  const { host, stateDir, slots, accounts, created } = await hostWithAccounts()
  t.after(async () => { await host.dispose(); await rm(stateDir, { recursive: true, force: true }) })
  const added = await host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID })
  const slot = slots.find(added.runtime)!
  await writeFile(join(slot.home, 'auth.json'), chatgptAuth('person', 'workspace'))
  const owner = created.get(added.runtime)!
  owner.logout = async () => { throw new Error('synthetic logout failure') }
  accounts.prepareRemove = runtime => {
    assert.equal(runtime, owner)
    slots.forgetDurably(runtime.info.id, slot)
    const finish = (purge: boolean) => { if (purge) slots.purge(slot) }
    Object.assign(finish, { rollback: () => (slots as unknown as { restoreDurably(value: typeof slot): void }).restoreDurably(slot) })
    return finish
  }
  await assert.rejects(host.call('runtime/account/remove', { runtime: added.runtime }), /synthetic logout failure/)
  assert.equal(host.ownsRuntime(owner), true)
  assert.equal(slots.find(added.runtime), slot)
  assert.ok(new AccountSlots(join(stateDir, 'accounts.json')).find(added.runtime))
  assert.equal(await readFile(join(slot.home, 'auth.json'), 'utf8'), chatgptAuth('person', 'workspace'))
})

test('an unconfirmed rollback after failed logout reports both failures and keeps the home', async t => {
  const { host, stateDir, slots, accounts, created } = await hostWithAccounts()
  t.after(async () => { await host.dispose(); await rm(stateDir, { recursive: true, force: true }) })
  const added = await host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID })
  const slot = slots.find(added.runtime)!
  await writeFile(join(slot.home, 'auth.json'), chatgptAuth('person', 'workspace'))
  const owner = created.get(added.runtime)!
  owner.logout = async () => { throw new Error('synthetic logout failure') }
  accounts.prepareRemove = runtime => {
    slots.forgetDurably(runtime.info.id, slot)
    return Object.assign((_purge: boolean) => { throw new Error('must not purge') }, { rollback: () => { throw new Error('synthetic rollback failure') } })
  }
  await assert.rejects(host.call('runtime/account/remove', { runtime: added.runtime }), /row could not be restored.*synthetic rollback failure/)
  assert.equal(host.ownsRuntime(owner), true)
  assert.equal(await readFile(join(slot.home, 'auth.json'), 'utf8'), chatgptAuth('person', 'workspace'))
})

test('a failed real roster restore keeps the exact slot available for a retry', async t => {
  const root = await home()
  t.after(() => rm(root, { recursive: true, force: true }))
  const primary = join(root, 'agent')
  await mkdir(primary, { recursive: true })
  const slots = new AccountSlots(join(root, 'accounts.json'))
  const slot = slots.add(FAKE_RUNTIME_ID, primary, root)
  slots.forgetDurably(slot.id, slot)
  const write = fs.writeFileSync
  fs.writeFileSync = ((...args: Parameters<typeof write>) => {
    if (String(args[0]).startsWith(join(root, 'accounts.json.tmp-'))) throw new Error('synthetic restore write failure')
    return write(...args)
  }) as typeof write
  syncBuiltinESMExports()
  try { assert.throws(() => slots.restoreDurably(slot), /restore write failure/) }
  finally { fs.writeFileSync = write; syncBuiltinESMExports() }
  assert.equal(slots.find(slot.id), null, 'failed restore does not claim a durable row')
  assert.equal(existsSync(slot.home), true)
  assert.equal(slots.forgetDurably(slot.id, slot), slot, 'the exact owner can retry')
})

test('a failed restore protects its home from a different shared slot removal', async t => {
  const root = await home()
  t.after(() => rm(root, { recursive: true, force: true }))
  const primary = join(root, 'agent')
  await mkdir(primary, { recursive: true })
  const file = join(root, 'accounts.json')
  const initial = new AccountSlots(file)
  const first = initial.add(FAKE_RUNTIME_ID, primary, root)
  const second = initial.add(FAKE_RUNTIME_ID, primary, root)
  await writeFile(join(first.home, 'sentinel'), 'keep')
  await writeFile(file, JSON.stringify({ accounts: [first, { ...second, home: first.home }] }))
  const slots = new AccountSlots(file)
  const a = slots.list()[0]!
  const b = slots.list()[1]!
  slots.forgetDurably(a.id, a)
  const write = fs.writeFileSync
  fs.writeFileSync = ((...args: Parameters<typeof write>) => {
    if (String(args[0]).startsWith(join(root, 'accounts.json.tmp-'))) throw new Error('synthetic restore write failure')
    return write(...args)
  }) as typeof write
  syncBuiltinESMExports()
  try { assert.throws(() => slots.restoreDurably(a), /restore write failure/) }
  finally { fs.writeFileSync = write; syncBuiltinESMExports() }
  slots.remove(b.id, true, b)
  assert.equal(await readFile(join(a.home, 'sentinel'), 'utf8'), 'keep')
})

test('a failed restore protects its nested home from an ancestor slot removal', async t => {
  const root = await home()
  t.after(() => rm(root, { recursive: true, force: true }))
  const primary = join(root, 'agent')
  await mkdir(primary, { recursive: true })
  const file = join(root, 'accounts.json')
  const initial = new AccountSlots(file)
  const first = initial.add(FAKE_RUNTIME_ID, primary, root)
  const second = initial.add(FAKE_RUNTIME_ID, primary, root)
  const nested = join(second.home, 'nested')
  await mkdir(nested)
  await writeFile(join(nested, 'sentinel'), 'keep')
  await writeFile(file, JSON.stringify({ accounts: [{ ...first, home: nested }, second] }))
  const slots = new AccountSlots(file)
  const a = slots.list()[0]!
  const b = slots.list()[1]!
  slots.forgetDurably(a.id, a)
  const write = fs.writeFileSync
  fs.writeFileSync = ((...args: Parameters<typeof write>) => {
    if (String(args[0]).startsWith(join(root, 'accounts.json.tmp-'))) throw new Error('synthetic restore write failure')
    return write(...args)
  }) as typeof write
  syncBuiltinESMExports()
  try { assert.throws(() => slots.restoreDurably(a), /restore write failure/) }
  finally { fs.writeFileSync = write; syncBuiltinESMExports() }
  slots.remove(b.id, true, b)
  assert.equal(await readFile(join(nested, 'sentinel'), 'utf8'), 'keep')
})

test('home leases release only their own token', async t => {
  const root = await home()
  t.after(() => rm(root, { recursive: true, force: true }))
  const primary = join(root, 'agent')
  await mkdir(primary, { recursive: true })
  const file = join(root, 'accounts.json')
  const initial = new AccountSlots(file)
  const parent = initial.add(FAKE_RUNTIME_ID, primary, root)
  const child = initial.add(FAKE_RUNTIME_ID, primary, root)
  const nested = join(parent.home, 'nested')
  await mkdir(nested)
  await writeFile(join(nested, 'sentinel'), 'keep')
  await writeFile(file, JSON.stringify({ accounts: [parent, { ...child, home: nested }] }))
  const slots = new AccountSlots(file)
  const a = slots.list()[0]!
  const b = slots.list()[1]!
  slots.forgetDurably(a.id, a)
  slots.forgetDurably(b.id, b)
  const releaseFirst = slots.holdHome(b)
  const releaseSecond = slots.holdHome(b)
  releaseFirst()
  releaseFirst() // A repeated release cannot consume another owner's token.
  slots.purge(a)
  assert.equal(await readFile(join(nested, 'sentinel'), 'utf8'), 'keep')
  assert.equal(existsSync(join(parent.home, 'thread-writer-locks')), true, 'a held home is not purged')
  releaseSecond()
  slots.purge(a)
  assert.deepEqual(await readdir(parent.home), ['nested'], 'the purge runs, and leaves only what is not a link')
  assert.equal(await readFile(join(nested, 'sentinel'), 'utf8'), 'keep')
})

test('an uncertain removal retry preserves the original repeated-id ordering on rollback', async t => {
  const root = await home()
  t.after(() => rm(root, { recursive: true, force: true }))
  const primary = join(root, 'agent')
  await mkdir(primary, { recursive: true })
  const file = join(root, 'accounts.json')
  const initial = new AccountSlots(file)
  const first = initial.add(FAKE_RUNTIME_ID, primary, root)
  const second = initial.add(FAKE_RUNTIME_ID, primary, root)
  const third = initial.add(FAKE_RUNTIME_ID, primary, root)
  await writeFile(file, JSON.stringify({ accounts: [first, { ...second, id: first.id }, third] }))
  const slots = new AccountSlots(file)
  const selected = slots.list()[1]!
  const rename = fs.renameSync
  fs.renameSync = ((...args: Parameters<typeof rename>) => { rename(...args); throw new Error('synthetic after rename') }) as typeof rename
  syncBuiltinESMExports()
  try { assert.throws(() => slots.forgetDurably(selected.id, selected), /after rename/) }
  finally { fs.renameSync = rename; syncBuiltinESMExports() }
  const position = slots.positionOf(selected)
  assert.equal(position, 1)
  slots.forgetDurably(selected.id, selected)
  slots.restoreDurably(selected, position)
  assert.deepEqual(slots.list().map(row => row.home), [first.home, second.home, third.home])
})

test('a replacement registered during disposal receives no stale removed notification', async t => {
  const { host, stateDir, slots, accounts, created } = await hostWithAccounts()
  t.after(async () => { await host.dispose(); await rm(stateDir, { recursive: true, force: true }) })
  const added = await host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID })
  const slot = slots.find(added.runtime)!
  await writeFile(join(slot.home, 'auth.json'), chatgptAuth('person', 'workspace'))
  const owner = created.get(added.runtime)!
  let enter!: () => void, release!: () => void
  const entered = new Promise<void>(resolve => { enter = resolve })
  const gate = new Promise<void>(resolve => { release = resolve })
  owner.logout = async () => {}
  owner.dispose = async () => { enter(); await gate }
  accounts.prepareRemove = runtime => {
    slots.forgetDurably(runtime.info.id, slot)
    return purge => { if (purge) slots.purge(slot) }
  }
  const seen: string[] = []
  host.addBroadcaster(notification => { if (notification.method === 'runtime/removed' && notification.params.runtime === added.runtime) seen.push('removed') })
  const removal = host.call('runtime/account/remove', { runtime: added.runtime })
  await entered
  const replacement = new FakeRuntime({ id: added.runtime, name: 'Replacement' })
  host.register(replacement)
  release()
  await assert.rejects(removal, /owner changed|did not shut down/)
  assert.equal(host.ownsRuntime(replacement), true)
  assert.deepEqual(seen, [])
  assert.equal(await readFile(join(slot.home, 'auth.json'), 'utf8'), chatgptAuth('person', 'workspace'))
})

test('a replacement runtime registered during logout is never removed or purged', async t => {
  const { host, stateDir, slots, accounts, created } = await hostWithAccounts()
  t.after(async () => { await host.dispose(); await rm(stateDir, { recursive: true, force: true }) })
  const added = await host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID })
  const slot = slots.find(added.runtime)!
  await writeFile(join(slot.home, 'auth.json'), chatgptAuth('person', 'workspace'))
  const owner = created.get(added.runtime)!
  let enter!: () => void, release!: () => void
  const entered = new Promise<void>(resolve => { enter = resolve })
  const gate = new Promise<void>(resolve => { release = resolve })
  owner.logout = async () => { enter(); await gate }
  accounts.prepareRemove = runtime => {
    assert.equal(runtime, owner)
    slots.forgetDurably(runtime.info.id, slot)
    return purge => { if (purge) slots.purge(slot) }
  }
  const removal = host.call('runtime/account/remove', { runtime: added.runtime })
  await entered
  await host.unregister(added.runtime)
  const replacement = new FakeRuntime({ id: added.runtime, name: 'Replacement' })
  host.register(replacement)
  release()
  await assert.rejects(removal, /owner changed/)
  assert.equal(host.ownsRuntime(replacement), true)
  assert.equal(await readFile(join(slot.home, 'auth.json'), 'utf8'), chatgptAuth('person', 'workspace'))
})

test('a sign-in that lands on the account you already have is undone, with a reason', async (t) => {
  const { host, stateDir, primary, slots, created } = await hostWithAccounts()
  t.after(async () => {
    await host.dispose()
    await rm(stateDir, { recursive: true, force: true })
  })
  await writeFile(join(primary, 'auth.json'), chatgptAuth('user-a', 'workspace-1'))

  const added = await host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID })
  const seen: { method: string; params?: unknown }[] = []
  host.addBroadcaster((notification) => seen.push(notification))

  // The browser came back and Codex wrote the credential — and it is the
  // credential the agent's own account is already using.
  const slot = slots.find(added.runtime)
  assert.ok(slot)
  await writeFile(join(slot.home, 'auth.json'), chatgptAuth('user-a', 'workspace-1', 'fresh'))
  const foldDone = watchFold(host, () => slots.list().length === 0, 1)
  created.get(added.runtime)?.emit({
    type: 'account/loginCompleted',
    runtime: added.runtime,
    loginId: 'login-1',
    success: true,
  })
  await foldDone()

  assert.deepEqual(
    host.syncPayload().params.runtimes.map((info) => info.id),
    [FAKE_RUNTIME_ID],
  )
  assert.equal(slots.list().length, 0)
  assert.ok(seen.some((notification) => notification.method === 'runtime/removed'))

  // Taking the row away silently would read as the sign-in having failed. It
  // did not fail; it just did not add anything, and the message says so.
  const notice = seen.find(
    (notification) =>
      notification.method === 'event' &&
      (notification.params as { event: { type: string } }).event.type === 'notice',
  )
  assert.ok(notice, 'the fold explains itself')
  assert.match(
    (notice.params as { event: { message: string } }).event.message,
    /already signed in .* as olivia@example\.com/,
  )
})

test('a second account of a different person is left exactly where it is', async (t) => {
  const { host, stateDir, primary, slots, created } = await hostWithAccounts()
  t.after(async () => {
    await host.dispose()
    await rm(stateDir, { recursive: true, force: true })
  })
  await writeFile(join(primary, 'auth.json'), chatgptAuth('user-a', 'workspace-1'))

  const added = await host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID })
  const slot = slots.find(added.runtime)
  assert.ok(slot)
  await writeFile(join(slot.home, 'auth.json'), chatgptAuth('user-b', 'workspace-1'))
  created.get(added.runtime)?.emit({
    type: 'account/loginCompleted',
    runtime: added.runtime,
    loginId: 'login-1',
    success: true,
  })
  await new Promise((resolve) => setTimeout(resolve, 20))

  assert.deepEqual(
    [...host.syncPayload().params.runtimes.map((info) => info.id)].sort(),
    [FAKE_RUNTIME_ID, added.runtime].sort(),
  )
  assert.equal(slots.list().length, 1)
})

test("signing the agent's own account back in folds the second account instead", async (t) => {
  const { host, stateDir, primary, slots, created, own } = await hostWithAccounts()
  t.after(async () => {
    await host.dispose()
    await rm(stateDir, { recursive: true, force: true })
  })
  await writeFile(join(primary, 'auth.json'), chatgptAuth('user-a', 'workspace-1'))

  const second = await host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID })
  await writeFile(join(slots.find(second.runtime)!.home, 'auth.json'), chatgptAuth('user-b', 'workspace-1'))

  // The user signs out of their own account and back in — as the person the
  // second account already is. The duplicate is now the second account, and
  // the agent's own row cannot be removed, so that is the one that goes.
  await writeFile(join(primary, 'auth.json'), chatgptAuth('user-b', 'workspace-1', 'again'))
  const foldDone = watchFold(host, () => slots.list().length === 0, 1)
  own.emit({ type: 'account/loginCompleted', runtime: FAKE_RUNTIME_ID, loginId: 'login-1', success: true })
  await foldDone()

  assert.deepEqual(
    host.syncPayload().params.runtimes.map((info) => info.id),
    [FAKE_RUNTIME_ID],
  )
  assert.equal(slots.list().length, 0)
  // And the account that was folded was not signed out on the way.
  assert.equal(created.get(second.runtime)?.loggedOut, false)
})

test('two duplicates folded together say so once, naming the row that stays', async (t) => {
  const { host, stateDir, primary, slots, created, own } = await hostWithAccounts()
  t.after(async () => {
    await host.dispose()
    await rm(stateDir, { recursive: true, force: true })
  })
  await writeFile(join(primary, 'auth.json'), chatgptAuth('user-a', 'workspace-1'))

  const first = await host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID })
  await writeFile(join(slots.find(first.runtime)!.home, 'auth.json'), chatgptAuth('user-b', 'workspace-1', 'one'))
  const secondAccount = await host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID })
  await writeFile(join(slots.find(secondAccount.runtime)!.home, 'auth.json'), chatgptAuth('user-b', 'workspace-1', 'two'))

  const notices: string[] = []
  host.addBroadcaster((notification) => {
    const params = notification.params as { event?: { type: string; message?: string } }
    if (notification.method === 'event' && params.event?.type === 'notice') {
      notices.push(params.event.message ?? '')
    }
  })

  // The user signs their own account back in as `user-b`. Both slots are now
  // copies of it, and both go — but that is one thing that happened.
  await writeFile(join(primary, 'auth.json'), chatgptAuth('user-b', 'workspace-1', 'again'))
  const foldDone = watchFold(host, () => slots.list().length === 0, 2)
  own.emit({ type: 'account/loginCompleted', runtime: FAKE_RUNTIME_ID, loginId: 'login-1', success: true })
  await foldDone()

  assert.deepEqual(
    host.syncPayload().params.runtimes.map((info) => info.id),
    [FAKE_RUNTIME_ID],
  )
  assert.equal(slots.list().length, 0)
  assert.equal(notices.length, 1, 'one fold, one sentence')
  assert.match(notices[0] ?? '', /already signed in .* as olivia@example\.com/)
  assert.equal(created.get(first.runtime)?.loggedOut, false)
  assert.equal(created.get(secondAccount.runtime)?.loggedOut, false)
})

test('the notice names the account that survives, not whichever peer was registered first', async (t) => {
  // Built by hand rather than through `hostWithAccounts`, because what this
  // pins is that the choice does not depend on registration order — and that
  // fixture always registers the agent's own account first, which would make
  // `peers[0]` the right answer by accident.
  const stateDir = await mkdtemp(join(tmpdir(), 'harnessdesk-accounts-order-'))
  const primary = join(stateDir, 'agent')
  await mkdir(primary, { recursive: true })
  await writeFile(join(primary, 'auth.json'), chatgptAuth('user-a', 'workspace-1'))
  const slots = new AccountSlots(join(stateDir, 'accounts.json'))
  const made = new Map<string, FakeRuntime>()
  const accounts: AccountFactory = {
    canAdd: (info: RuntimeInfo) => info.id === FAKE_RUNTIME_ID || slots.find(info.id) !== null,
    slotOf: (info: RuntimeInfo) => {
      if (info.id !== FAKE_RUNTIME_ID && !slots.find(info.id)) return null
      const slot = slots.find(info.id)
      return slot
        ? { agent: slot.agent, home: slot.home, removable: true }
        : { agent: FAKE_RUNTIME_ID, home: primary, removable: false }
    },
    add: async (info: RuntimeInfo): Promise<AgentRuntime> => {
      const slot = slots.add(slots.find(info.id)?.agent ?? info.id, primary, stateDir)
      const runtime = new FakeRuntime({
        id: slot.id,
        name: 'Fake Runtime',
        accountLabel: `slot-${made.size + 1}@example.com`,
      })
      made.set(slot.id, runtime)
      return runtime
    },
    remove: async (id: RuntimeInfo['id']) => {
      slots.remove(id)
    },
    identityOf: (info: RuntimeInfo) => accountIdentity(slots.find(info.id)?.home ?? primary),
  }
  const host = new Host({
    logger: silent,
    accounts,
    state: new StateStore(join(stateDir, 'state.json')),
    version: '9.9.9',
  })
  t.after(async () => {
    await host.dispose()
    await rm(stateDir, { recursive: true, force: true })
  })

  // A slot copied from the agent's own account, registered *before* it, so
  // that it is the first peer anything iterating the runtimes will meet.
  const older = slots.add(FAKE_RUNTIME_ID, primary, stateDir)
  await writeFile(join(older.home, 'auth.json'), chatgptAuth('user-a', 'workspace-1', 'older'))
  const olderRuntime = new FakeRuntime({ id: older.id, name: 'Fake Runtime', accountLabel: 'slot-older@example.com' })
  made.set(older.id, olderRuntime)
  host.register(olderRuntime)
  host.register(new FakeRuntime({ accountLabel: 'olivia@example.com' }))
  await host.start()

  const newer = await host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID })
  await writeFile(join(slots.find(newer.runtime)!.home, 'auth.json'), chatgptAuth('user-a', 'workspace-1', 'newer'))

  const notices: string[] = []
  host.addBroadcaster((notification) => {
    const params = notification.params as { event?: { type: string; message?: string } }
    if (notification.method === 'event' && params.event?.type === 'notice') {
      notices.push(params.event.message ?? '')
    }
  })
  const foldDone = watchFold(host, () => slots.list().length === 1, 1)
  made.get(newer.runtime)?.emit({
    type: 'account/loginCompleted',
    runtime: newer.runtime,
    loginId: 'login-1',
    success: true,
  })
  await foldDone()

  // Both peers hold this identity. The row the user is left looking at is the
  // agent's own — it is the one that cannot be removed — so it is the one the
  // sentence has to name, whichever peer the iteration reached first.
  assert.equal(notices.length, 1)
  assert.match(notices[0] ?? '', /as olivia@example\.com/)
  assert.doesNotMatch(notices[0] ?? '', /slot-older@example\.com/)
  assert.deepEqual(
    [...host.syncPayload().params.runtimes.map((info) => info.id)].sort(),
    [FAKE_RUNTIME_ID, older.id].sort(),
  )
})

test('one completion reported twice folds two slots once, not one each', async (t) => {
  const { host, stateDir, primary, slots, own } = await hostWithAccounts()
  t.after(async () => {
    await host.dispose()
    await rm(stateDir, { recursive: true, force: true })
  })
  await writeFile(join(primary, 'auth.json'), chatgptAuth('user-a', 'workspace-1'))

  const first = await host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID })
  await writeFile(join(slots.find(first.runtime)!.home, 'auth.json'), chatgptAuth('user-b', 'workspace-1', 'one'))
  const secondAccount = await host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID })
  await writeFile(join(slots.find(secondAccount.runtime)!.home, 'auth.json'), chatgptAuth('user-b', 'workspace-1', 'two'))
  await writeFile(join(primary, 'auth.json'), chatgptAuth('user-b', 'workspace-1', 'again'))

  const notices: string[] = []
  host.addBroadcaster((notification) => {
    const params = notification.params as { event?: { type: string; message?: string } }
    if (notification.method === 'event' && params.event?.type === 'notice') {
      notices.push(params.event.message ?? '')
    }
  })

  // Codex can report a completion more than once — a superseded flow finishing
  // beside the real one. With two slots to fold, the second report interleaves
  // *between* the first one's two removals: it finds slot one already gone,
  // takes slot two, and both passes then announce a fold. One sign-in, one
  // sentence, so the second report has to be turned away at the door.
  const completion = {
    type: 'account/loginCompleted' as const,
    runtime: FAKE_RUNTIME_ID,
    loginId: 'login-1',
    success: true,
  }
  const foldDone = watchFold(host, () => slots.list().length === 0, 2)
  own.emit(completion)
  own.emit(completion)
  await foldDone()

  assert.deepEqual(
    host.syncPayload().params.runtimes.map((info) => info.id),
    [FAKE_RUNTIME_ID],
  )
  assert.equal(slots.list().length, 0)
  assert.equal(notices.length, 1, 'one fold, one sentence')
})

test('two accounts signing in as one person do not each announce the same fold', async (t) => {
  const { host, stateDir, primary, slots, created, own } = await hostWithAccounts()
  t.after(async () => {
    await host.dispose()
    await rm(stateDir, { recursive: true, force: true })
  })
  await writeFile(join(primary, 'auth.json'), chatgptAuth('user-a', 'workspace-1'))

  const added = await host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID })
  await writeFile(join(slots.find(added.runtime)!.home, 'auth.json'), chatgptAuth('user-b', 'workspace-1', 'slot'))
  await writeFile(join(primary, 'auth.json'), chatgptAuth('user-b', 'workspace-1', 'own'))

  const notices: string[] = []
  host.addBroadcaster((notification) => {
    const params = notification.params as { event?: { type: string; message?: string } }
    if (notification.method === 'event' && params.event?.type === 'notice') {
      notices.push(params.event.message ?? '')
    }
  })

  // Two different rows completing a sign-in onto one identity. The two folds
  // are keyed to different rows, so the in-flight guard does not turn the
  // second away; what does is that folding a row detaches it, so the
  // completion it reports afterwards reaches nobody. Either way the user is
  // left with one row and told once.
  const foldDone = watchFold(host, () => slots.list().length === 0, 1)
  own.emit({ type: 'account/loginCompleted', runtime: FAKE_RUNTIME_ID, loginId: 'a', success: true })
  created.get(added.runtime)?.emit({
    type: 'account/loginCompleted',
    runtime: added.runtime,
    loginId: 'b',
    success: true,
  })
  await foldDone()

  assert.deepEqual(
    host.syncPayload().params.runtimes.map((info) => info.id),
    [FAKE_RUNTIME_ID],
  )
  assert.equal(notices.length, 1, 'one account removed, one sentence')
})

test('an account nothing can name is left out of the sentence, not called "Fake Runtime"', async (t) => {
  const { host, stateDir, primary, slots, created, own } = await hostWithAccounts()
  t.after(async () => {
    await host.dispose()
    await rm(stateDir, { recursive: true, force: true })
  })
  await writeFile(join(primary, 'auth.json'), chatgptAuth('user-a', 'workspace-1'))
  // The kept account cannot say who it is — `getAccount` answers with none.
  own.loggedOut = true

  const added = await host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID })
  await writeFile(join(slots.find(added.runtime)!.home, 'auth.json'), chatgptAuth('user-a', 'workspace-1', 'copy'))

  const notices: string[] = []
  host.addBroadcaster((notification) => {
    const params = notification.params as { event?: { type: string; message?: string } }
    if (notification.method === 'event' && params.event?.type === 'notice') {
      notices.push(params.event.message ?? '')
    }
  })
  const foldDone = watchFold(host, () => slots.list().length === 0, 1)
  created.get(added.runtime)?.emit({
    type: 'account/loginCompleted',
    runtime: added.runtime,
    loginId: 'login-1',
    success: true,
  })
  await foldDone()

  assert.equal(notices.length, 1)
  // "signed in to Fake Runtime as Fake Runtime" reads like a bug, so the
  // clause is dropped rather than filled with the agent's own name.
  assert.doesNotMatch(notices[0] ?? '', /as Fake Runtime/)
  assert.match(notices[0] ?? '', /already signed in to Fake Runtime,/)
})

test('removing a duplicate account never signs the account it copied out', async (t) => {
  const { host, stateDir, primary, slots, created } = await hostWithAccounts()
  t.after(async () => {
    await host.dispose()
    await rm(stateDir, { recursive: true, force: true })
  })
  await writeFile(join(primary, 'auth.json'), chatgptAuth('user-a', 'workspace-1'))

  // A duplicate that got in before the fold existed: it holds a copy of a
  // credential the agent's own account is still using, so signing it out
  // would revoke the one the user is keeping.
  const twin = await host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID })
  await writeFile(join(slots.find(twin.runtime)!.home, 'auth.json'), chatgptAuth('user-a', 'workspace-1', 'copy'))
  await host.call('runtime/account/remove', { runtime: twin.runtime })
  assert.equal(created.get(twin.runtime)?.loggedOut, false)

  // An account of somebody else is still signed out on the way out, which is
  // what makes removing one mean something.
  const other = await host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID })
  await writeFile(join(slots.find(other.runtime)!.home, 'auth.json'), chatgptAuth('user-b', 'workspace-1'))
  await host.call('runtime/account/remove', { runtime: other.runtime })
  assert.equal(created.get(other.runtime)?.loggedOut, true)
})

test("an agent's own account cannot be removed", async (t) => {
  const { host, stateDir } = await hostWithAccounts()
  t.after(async () => {
    await host.dispose()
    await rm(stateDir, { recursive: true, force: true })
  })
  await assert.rejects(
    () => host.call('runtime/account/remove', { runtime: FAKE_RUNTIME_ID }),
    /original account/,
  )
})

test('an agent that cannot hold two accounts says so instead of replacing one', async (t) => {
  const stateDir = await mkdtemp(join(tmpdir(), 'harnessdesk-accounts-solo-'))
  const host = new Host({
    logger: silent,
    state: new StateStore(join(stateDir, 'state.json')),
    version: '9.9.9',
  })
  host.register(new FakeRuntime())
  await host.start()
  t.after(async () => {
    await host.dispose()
    await rm(stateDir, { recursive: true, force: true })
  })
  assert.equal(host.syncPayload().params.runtimes[0]?.slot, undefined)
  await assert.rejects(
    () => host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID }),
    /more than one account/,
  )
})

/* --- gateway accounts ----------------------------------------------------- */

/**
 * An account of the same agent that pays its own way.
 *
 * Everything the plan account gets from the farm it still gets — sessions,
 * skills, state — but `config.toml` is where it is told which endpoint to use,
 * so that one file is private. These hold the two ways that can go wrong: a
 * link left in place would write the gateway into the user's own Codex config,
 * and a slot with no `auth.json` would be swept up as abandoned.
 */

test('a gateway slot keeps its own config and leaves the agent\'s alone', async (t) => {
  const root = await home()
  t.after(() => rm(root, { recursive: true, force: true }))
  const primary = join(root, 'agent')
  await mkdir(join(primary, 'sessions'), { recursive: true })
  await writeFile(join(primary, 'sessions', 'one.jsonl'), 'thread\n')
  await writeFile(join(primary, 'config.toml'), 'model = "mine"\n')

  const slot = join(root, 'slot')
  linkHome(primary, slot, gatewayPrivateEntries)

  // Shared as ever, except the one file that carries the endpoint.
  assert.equal(await readFile(join(slot, 'sessions', 'one.jsonl'), 'utf8'), 'thread\n')
  await assert.rejects(() => stat(join(slot, 'config.toml')))

  writeGatewayConfig(slot, 'Vercel AI Gateway', 'http://127.0.0.1:41234/t/deadbeef')
  const written = await readFile(join(slot, 'config.toml'), 'utf8')
  assert.match(written, /model_provider = "harnessdesk_gateway"/)
  assert.match(written, /base_url = "http:\/\/127\.0\.0\.1:41234\/t\/deadbeef"/)
  // The only value Codex accepts; a provider without it fails at startup.
  assert.match(written, /wire_api = "responses"/)
  // No key, anywhere: the token in the base URL is the whole authorisation.
  assert.doesNotMatch(written, /env_key/)

  // The user's own Codex config is untouched, which is the point.
  assert.equal(await readFile(join(primary, 'config.toml'), 'utf8'), 'model = "mine"\n')

  // And relinking does not put the link back over what was just written.
  linkHome(primary, slot, gatewayPrivateEntries)
  assert.equal(await readFile(join(slot, 'config.toml'), 'utf8'), written)
  assert.equal(await readFile(join(primary, 'config.toml'), 'utf8'), 'model = "mine"\n')
})

test('writing a gateway config replaces a symlink instead of writing through it', async (t) => {
  const root = await home()
  t.after(() => rm(root, { recursive: true, force: true }))
  const primary = join(root, 'agent')
  await mkdir(primary, { recursive: true })
  await writeFile(join(primary, 'config.toml'), 'model = "mine"\n')

  // What a slot promoted from an older roster looks like: linked as an
  // ordinary account, then told it is a gateway one.
  const slot = join(root, 'slot')
  linkHome(primary, slot)
  assert.equal(await readlink(join(slot, 'config.toml')), join(primary, 'config.toml'))

  writeGatewayConfig(slot, 'Gateway', 'http://127.0.0.1:1/t/x')

  // Without the unlink this assertion is the bug: the write follows the link
  // and edits the Codex config the user actually uses.
  assert.equal(await readFile(join(primary, 'config.toml'), 'utf8'), 'model = "mine"\n')
  assert.match(await readFile(join(slot, 'config.toml'), 'utf8'), /harnessdesk_gateway/)
})

test('a gateway slot is complete on arrival and is never swept up as abandoned', async (t) => {
  const root = await home()
  t.after(() => rm(root, { recursive: true, force: true }))
  const primary = join(root, 'agent')
  await mkdir(primary, { recursive: true })
  const slots = new AccountSlots(join(root, 'accounts.json'))

  const abandoned = slots.add(FAKE_RUNTIME_ID, primary, root)
  const gateway = slots.add(FAKE_RUNTIME_ID, primary, root, {
    name: 'Vercel',
    endpoint: 'https://ai-gateway.vercel.sh/codex/v1',
    credentialRef: 'cred_1',
  })

  // It will never have an `auth.json` — its credential is a reference in the
  // broker — so asking after one would delete the account on every start.
  assert.equal(slotHasCredential(gateway.home), false)
  assert.deepEqual([...slots.pruneEmpty(FAKE_RUNTIME_ID)], [abandoned.id])
  assert.deepEqual(
    slots.of(FAKE_RUNTIME_ID).map((slot) => slot.id),
    [gateway.id],
  )
  assert.equal(slots.pruneEmpty(FAKE_RUNTIME_ID).length, 0)
})

test('the roster keeps a gateway across a restart and drops a half-written one', async (t) => {
  const root = await home()
  t.after(() => rm(root, { recursive: true, force: true }))
  const primary = join(root, 'agent')
  await mkdir(primary, { recursive: true })
  const file = join(root, 'accounts.json')

  const slots = new AccountSlots(file)
  const gateway = slots.add(FAKE_RUNTIME_ID, primary, root, {
    name: 'Vercel',
    endpoint: 'https://ai-gateway.vercel.sh/codex/v1',
    credentialRef: 'cred_1',
  })
  assert.deepEqual([...new AccountSlots(file).list()], [gateway])

  // A gateway missing its endpoint would survive `pruneEmpty` as a gateway
  // account and then have nowhere to send a turn. Better an ordinary slot.
  await writeFile(
    file,
    JSON.stringify({
      accounts: [{ id: 'fake-x', agent: FAKE_RUNTIME_ID, home: root, createdAt: 1, gateway: { name: 'x' } }],
    }),
  )
  assert.deepEqual([...new AccountSlots(file).list()], [])
})

test('adding a gateway account brokers the key and never hands it back', async (t) => {
  const { host, stateDir, slots } = await hostWithAccounts()
  t.after(async () => {
    await host.dispose()
    await rm(stateDir, { recursive: true, force: true })
  })

  const added = await host.call('runtime/account/add', {
    runtime: FAKE_RUNTIME_ID,
    gateway: {
      name: 'Vercel AI Gateway',
      endpoint: 'https://ai-gateway.vercel.sh/codex/v1',
      apiKey: 'vck_secret_value',
    },
  })

  // The row says where it points and what it is called, and stops there.
  assert.equal(added.info.slot?.gateway?.name, 'Vercel AI Gateway')
  assert.equal(added.info.slot?.gateway?.endpoint, 'https://ai-gateway.vercel.sh/codex/v1')

  // The credential reference is the host's business alone: `credentials/delete`
  // takes exactly that value, so it has no place on the wire.
  assert.equal(
    'credentialRef' in (added.info.slot?.gateway ?? {}),
    false,
    'the credential reference must not travel to the renderer',
  )

  // Nor does the key itself appear anywhere in what a client is told.
  assert.doesNotMatch(JSON.stringify(host.syncPayload()), /vck_secret_value/)

  // It is in the broker, under a name that says what it is for, and the slot
  // holds the reference rather than the value.
  const stored = await host.call('credentials/list', {})
  assert.equal(stored.length, 1)
  assert.equal(stored[0]?.name, 'Vercel AI Gateway key')
  assert.equal(slots.find(added.runtime)?.gateway?.credentialRef, stored[0]?.ref)
  assert.doesNotMatch(JSON.stringify(stored), /vck_secret_value/)
})

test('removing a gateway account destroys the key it was the only user of', async (t) => {
  const { host, stateDir } = await hostWithAccounts()
  t.after(async () => {
    await host.dispose()
    await rm(stateDir, { recursive: true, force: true })
  })
  const added = await host.call('runtime/account/add', {
    runtime: FAKE_RUNTIME_ID,
    gateway: { name: 'Vercel', endpoint: 'https://example.test/v1', apiKey: 'k' },
  })
  assert.equal((await host.call('credentials/list', {})).length, 1)

  // Nothing else can reach it once the account is gone, so leaving it behind
  // would be a key on disk that no screen in the app can name or remove.
  await host.call('runtime/account/remove', { runtime: added.runtime })
  assert.deepEqual(await host.call('credentials/list', {}), [])
})

for (const failure of ['commit', 'partial registration', 'unregister throws'] as const) {
  test(`failed gateway ${failure} stops forwarding before its runtime id is reused`, async t => {
    const { host, stateDir, accounts, own } = await hostWithAccounts({ gateways: true })
    const seen: string[] = []
    const upstream = createServer((request, response) => {
      seen.push(`${request.url} ${request.headers.authorization}`)
      request.resume()
      response.end('{}')
    })
    await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve))
    t.after(async () => {
      await host.dispose()
      await new Promise<void>(resolve => upstream.close(() => resolve()))
      await rm(stateDir, { recursive: true, force: true })
    })
    const port = (upstream.address() as AddressInfo).port
    await host.credentials.store('Existing gateway', 'fixture-existing', { kind: 'gateway' })
    const before = await host.credentials.describe()
    const id = 'fake-reused-gateway' as RuntimeId
    let slot: ReturnType<AccountFactory['slotOf']> = null
    let base = ''
    let rollbacks = 0
    accounts.add = async (_info, gateway) => {
      slot = { agent: FAKE_RUNTIME_ID, home: stateDir, removable: true, gateway: gateway! }
      return new FakeRuntime({ id })
    }
    const originalSlotOf = accounts.slotOf.bind(accounts)
    accounts.slotOf = (info, runtime) => info.id === id ? slot : originalSlotOf(info, runtime)
    accounts.prepare = async (_id, resolved) => { base = resolved.endpoint }
    accounts.rollbackAdd = async () => { rollbacks++; slot = null }
    accounts.commitAdd = () => { throw new Error('fixture setup failed') }
    if (failure === 'partial registration') {
      const register = host.register.bind(host)
      t.mock.method(host, 'register', (runtime: AgentRuntime) => { register(runtime); throw new Error('fixture setup failed') })
    }
    if (failure === 'unregister throws') {
      const unregister = host.unregister.bind(host)
      t.mock.method(host, 'unregister', async (runtimeId: RuntimeId) => { await unregister(runtimeId); throw new Error('fixture cleanup failed') })
    }
    await assert.rejects(host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID,
      gateway: { name: 'Old', endpoint: `http://127.0.0.1:${port}/old`, apiKey: 'fixture-old' } }), /fixture setup failed/)
    const oldBase = base
    assert.ok(oldBase)
    assert.equal(rollbacks, 1)
    assert.equal(host.ownsRuntime(own), true)
    assert.deepEqual(await host.credentials.describe(), before)
    // stop closes the child asynchronously; wait for the old listener to close.
    let closed = false
    for (let attempt = 0; attempt < 50 && !closed; attempt++) {
      try { await fetch(`${oldBase}/responses`, { method: 'POST', body: '{}' }) }
      catch { closed = true; break }
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    assert.equal(closed, true, 'failed gateway still forwards requests')
    assert.deepEqual(seen, [])
    t.mock.restoreAll()
    accounts.commitAdd = () => {}
    const added = await host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID,
      gateway: { name: 'New', endpoint: `http://127.0.0.1:${port}/new`, apiKey: 'fixture-new' } })
    assert.equal(added.runtime, id)
    assert.notEqual(base, oldBase, 'reused id must receive a fresh gateway')
    const response = await fetch(`${base}/responses`, { method: 'POST', body: '{}' })
    assert.equal(response.status, 200)
    assert.deepEqual(seen, ['/new/responses Bearer fixture-new'])
  })
}

test('a competitor registered while preparing a gateway cannot keep the failed allocation forwarding', async t => {
  const { host, stateDir, accounts } = await hostWithAccounts({ gateways: true })
  const seen: string[] = []
  const upstream = createServer((request, response) => {
    seen.push(`${request.url} ${request.headers.authorization}`)
    request.resume()
    response.end('{}')
  })
  await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve))
  const port = (upstream.address() as AddressInfo).port
  const id = 'fake-late-owner' as RuntimeId
  const allocated = new FakeRuntime({ id })
  const competitor = new FakeRuntime({ id })
  let slot: ReturnType<AccountFactory['slotOf']> = null
  let base = ''
  let rollbacks = 0
  let endRequested!: () => void
  const endObserved = new Promise<void>(resolve => { endRequested = resolve })
  let releaseEnd: (() => void) | undefined
  let closeCaptured: (() => void) | undefined
  let childClosed: Promise<void> | undefined
  const spawn = childProcess.spawn
  t.mock.method(childProcess, 'spawn', ((...args: Parameters<typeof spawn>) => {
    const child = spawn(...args)
    if (String(args[1]?.[0]).endsWith('/responses-gateway/dist/src/child.js')) {
      childClosed = new Promise(resolve => child.once('close', () => resolve()))
      const stdin = child.stdin!
      const end = stdin.end.bind(stdin)
      let inputClosed = false
      closeCaptured = () => {
        if (!inputClosed) { inputClosed = true; end() }
      }
      stdin.end = (() => {
        releaseEnd = closeCaptured
        endRequested()
        return stdin
      }) as typeof stdin.end
    }
    return child
  }) as typeof spawn)
  syncBuiltinESMExports()
  t.after(async () => {
    closeCaptured?.()
    t.mock.restoreAll()
    syncBuiltinESMExports()
    await childClosed
    await host.dispose()
    await new Promise<void>(resolve => upstream.close(() => resolve()))
    await rm(stateDir, { recursive: true, force: true })
  })
  const originalSlotOf = accounts.slotOf.bind(accounts)
  accounts.slotOf = (info, runtime) => info.id === id ? (runtime === allocated ? slot : null) : originalSlotOf(info, runtime)
  accounts.add = async (_info, gateway) => {
    slot = { agent: FAKE_RUNTIME_ID, home: stateDir, removable: true, gateway: gateway! }
    return allocated
  }
  accounts.prepare = async (_id, resolved) => {
    assert.equal(base, '', 'competitor must not prepare the pending allocation')
    base = resolved.endpoint
    host.register(competitor)
  }
  accounts.rollbackAdd = async runtime => { assert.equal(runtime, allocated); rollbacks++; slot = null }
  const before = await host.credentials.describe()
  const operation = host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID,
    gateway: { name: 'Old', endpoint: `http://127.0.0.1:${port}/old`, apiKey: 'fixture-old' } })
  const outcome = operation.then(() => 'resolved', () => 'rejected')
  try {
    await endObserved
    assert.ok(base)
    const response = await fetch(`${base}/responses`, { method: 'POST', body: '{}' })
    await response.arrayBuffer()
    assert.deepEqual(seen, ['/old/responses Bearer fixture-old'])
    const state = await Promise.race([outcome, new Promise<string>(resolve => setImmediate(() => resolve('pending')))])
    assert.equal(state, 'pending', 'failed account answered before its owned gateway closed')
  } finally {
    releaseEnd?.()
  }
  await assert.rejects(operation, /already registered/)
  await childClosed
  assert.equal(rollbacks, 1)
  assert.equal(host.ownsRuntime(competitor), true)
  assert.deepEqual(await host.credentials.describe(), before)
  await assert.rejects(fetch(`${base}/responses`, { method: 'POST', body: '{}' }))
  assert.deepEqual(seen, ['/old/responses Bearer fixture-old'])
})

test('a failed allocation with a competing runtime id leaves its gateway running', async t => {
  const { host, stateDir, accounts, slots } = await hostWithAccounts({ gateways: true })
  const seen: string[] = []
  const upstream = createServer((request, response) => {
    seen.push(request.headers.authorization ?? '')
    request.resume()
    response.end('{}')
  })
  await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    await host.dispose()
    await new Promise<void>(resolve => upstream.close(() => resolve()))
    await rm(stateDir, { recursive: true, force: true })
  })
  const port = (upstream.address() as AddressInfo).port
  const added = await host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID,
    gateway: { name: 'Existing', endpoint: `http://127.0.0.1:${port}/existing`, apiKey: 'fixture-existing' } })
  const before = await host.credentials.describe()
  const config = await readFile(join(slots.find(added.runtime)!.home, 'config.toml'), 'utf8')
  const base = /base_url = "([^"]+)"/.exec(config)?.[1]
  assert.ok(base)
  accounts.add = async () => new FakeRuntime({ id: added.runtime })
  accounts.rollbackAdd = async () => {}
  await assert.rejects(host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID,
    gateway: { name: 'Other', endpoint: `http://127.0.0.1:${port}/other`, apiKey: 'fixture-other' } }))
  assert.deepEqual(await host.credentials.describe(), before)
  assert.equal(host.hasRuntime(added.runtime), true)
  assert.equal((await fetch(`${base}/responses`, { method: 'POST', body: '{}' })).status, 200)
  assert.deepEqual(seen, ['Bearer fixture-existing'])
})

test('a gateway account reaches its upstream with the real key, which it never held', async (t) => {
  const { host, stateDir, slots } = await hostWithAccounts()

  // Stands in for the provider. What it records is the whole point of the
  // gateway: whether the key arrived, and whether the agent ever saw it.
  const seen: { authorization?: string; path?: string; body?: string }[] = []
  const upstream = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      seen.push({
        ...(request.headers.authorization ? { authorization: request.headers.authorization } : {}),
        ...(request.url ? { path: request.url } : {}),
        body: Buffer.concat(chunks).toString('utf8'),
      })
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end('{"ok":true}')
    })
  })
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  const port = (upstream.address() as AddressInfo).port

  t.after(async () => {
    await host.dispose()
    await new Promise<void>((resolve) => upstream.close(() => resolve()))
    await rm(stateDir, { recursive: true, force: true })
  })

  const added = await host.call('runtime/account/add', {
    runtime: FAKE_RUNTIME_ID,
    gateway: {
      name: 'Fake Gateway',
      endpoint: `http://127.0.0.1:${port}/codex/v1`,
      apiKey: 'the-real-key',
    },
  })

  // Codex is told where to go by this file and nothing else, so this is the
  // same address the agent would read out of its own home.
  const written = await readFile(join(slots.find(added.runtime)!.home, 'config.toml'), 'utf8')
  const base = /base_url = "([^"]+)"/.exec(written)?.[1]
  assert.ok(base, 'the gateway account was never pointed anywhere')
  assert.match(base, /^http:\/\/127\.0\.0\.1:\d+\/t\/[0-9a-f]+$/)

  // The key is not in the file the agent reads, which is the property the
  // documented `config.toml` approach gives up.
  assert.doesNotMatch(written, /the-real-key/)

  // Now speak to it exactly as Codex would: `<base>/responses`.
  const answer = await fetch(`${base}/responses`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'gpt-5.6-sol', input: 'hello' }),
  })
  assert.equal(answer.status, 200)
  assert.deepEqual(await answer.json(), { ok: true })

  // It arrived upstream, at the provider's own path, carrying the real key —
  // which was swapped in by the gateway child, not by anything the agent could
  // read. And the model asked for is the model sent: a gateway account does
  // not rewrite what Codex chose.
  assert.equal(seen.length, 1)
  assert.equal(seen[0]?.authorization, 'Bearer the-real-key')
  assert.equal(seen[0]?.path, '/codex/v1/responses')
  assert.match(seen[0]?.body ?? '', /"model":"gpt-5\.6-sol"/)
})

test('a gateway account is pointed at a fresh port on every start', async (t) => {
  const { host, stateDir, slots, accounts } = await hostWithAccounts()
  const added = await host.call('runtime/account/add', {
    runtime: FAKE_RUNTIME_ID,
    gateway: { name: 'Gateway', endpoint: 'https://example.test/v1', apiKey: 'k' },
  })
  const home = slots.find(added.runtime)!.home
  const first = /base_url = "([^"]+)"/.exec(await readFile(join(home, 'config.toml'), 'utf8'))?.[1]

  // The loopback port does not survive a restart, so a config written once at
  // creation would send the next run's turns into a closed socket.
  await host.dispose()
  const second = new Host({
    logger: silent,
    accounts,
    state: new StateStore(join(stateDir, 'state.json')),
    version: '9.9.9',
  })
  t.after(async () => {
    await second.dispose()
    await rm(stateDir, { recursive: true, force: true })
  })
  second.register(new FakeRuntime({ id: added.runtime, name: 'Fake Runtime' }))
  await second.start()
  // Launch returns while its default starts in the background. A live open
  // joins that start before the agent can read the refreshed gateway config.
  await second.call('session/create', { runtime: added.runtime, options: { cwd: stateDir } })

  const after = /base_url = "([^"]+)"/.exec(await readFile(join(home, 'config.toml'), 'utf8'))?.[1]
  assert.ok(after)
  assert.notEqual(after, first, 'the account is still pointed at the last run\'s gateway')
})

test('the original account cannot be removed, and the refusal names the agent the way people see it', async (t) => {
  // #99: the sentence used the runtime's internal name.
  const { host, stateDir } = await hostWithAccounts({ ownName: 'fake-internal' })
  t.after(async () => {
    await host.dispose()
    await rm(stateDir, { recursive: true, force: true })
  })
  await assert.rejects(host.call('runtime/account/remove', { runtime: FAKE_RUNTIME_ID }), (error: Error) => {
    assert.match(error.message, /^Fake Runtime is this agent's original account and cannot be removed\./)
    assert.doesNotMatch(error.message, /fake-internal/)
    return true
  })
  // Round 1 of #190: and the refusal is all that happened; the account is still there.
  assert.equal(host.syncPayload().params.runtimes.some((one) => one.id === FAKE_RUNTIME_ID), true)
})

test('a direct runtime with placeholder version falls back to install service chosen version in syncPayload (#354)', async (t) => {
  const stateDir = await mkdtemp(join(tmpdir(), 'harnessdesk-placeholder-version-'))
  const fakeDirectRuntime = new FakeRuntime({
    id: 'direct-agent' as unknown as RuntimeId,
    name: 'Direct Agent',
    version: '0.0.0-dev',
    drives: null,
  })

  const installs = {
    last: (id: string) => {
      if (id === 'direct-agent') {
        return {
          copies: [],
          chosen: {
            path: '/path/to/cli',
            version: '3000.10.21',
            channel: 'homebrew',
            channelLabel: 'Homebrew',
            standing: 'chosen',
            managed: false,
            updateCommand: null,
          },
          policy: 'newest',
          fallback: null,
          checkedAt: Date.now(),
        }
      }
      return null
    },
  }

  const host = new Host({
    logger: silent,
    state: new StateStore(join(stateDir, 'state.json')),
    version: '9.9.9',
    installs: installs as never,
  })
  t.after(async () => {
    await host.dispose()
    await rm(stateDir, { recursive: true, force: true })
  })
  host.register(fakeDirectRuntime)
  await host.start()

  const runtimes = host.syncPayload().params.runtimes
  const directInfo = runtimes.find((r) => r.id === ('direct-agent' as unknown as RuntimeId))
  assert.ok(directInfo)
  assert.equal(directInfo.version, '3000.10.21')
})

test('an agent that holds one account says so by the name people see', async (t) => {
  // Round 1 of #190: the refusal beside #99's used the runtime's internal name too.
  const { host, stateDir } = await hostWithAccounts({ ownName: 'fake-internal', single: true })
  t.after(async () => {
    await host.dispose()
    await rm(stateDir, { recursive: true, force: true })
  })
  await assert.rejects(host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID }), (error: Error) => {
    assert.match(error.message, /^Fake Runtime cannot hold more than one account here\./)
    assert.doesNotMatch(error.message, /fake-internal/)
    return true
  })
})

test('readRoster refuses slots with home outside managed accounts directory (#430)', async (t) => {
  const root = await home()
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = join(root, 'accounts.json')
  const victim = join(root, 'victim-dir')
  await mkdir(victim, { recursive: true })
  await writeFile(join(victim, 'important.txt'), 'do not delete')

  await writeFile(
    file,
    JSON.stringify({
      accounts: [
        { id: 'codex-victim', agent: FAKE_RUNTIME_ID, home: victim, createdAt: Date.now() },
        { id: 'codex-escape', agent: FAKE_RUNTIME_ID, home: join(root, 'accounts', '..', 'victim-dir'), createdAt: Date.now() },
      ],
    }),
  )

  const slots = new AccountSlots(file)
  assert.equal(slots.list().length, 0, 'slots with home outside accounts directory must be refused')
  slots.pruneEmpty(FAKE_RUNTIME_ID)
  assert.equal(existsSync(victim), true, 'unrelated victim directory must not be deleted by pruneEmpty')
  assert.equal(existsSync(join(victim, 'important.txt')), true)
})

test('readRoster and remove refuse symlinked home pointing outside accounts directory (#592)', async (t) => {
  const root = await home()
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = join(root, 'accounts.json')
  const accountsDir = join(root, 'accounts')
  await mkdir(accountsDir, { recursive: true })

  const sentinel = join(root, 'sentinel-dir')
  await mkdir(sentinel, { recursive: true })
  await writeFile(join(sentinel, 'precious.txt'), 'must survive')

  const symlinkHome = join(accountsDir, 'codex-symlink')
  const { symlink } = await import('node:fs/promises')
  await symlink(sentinel, symlinkHome)

  await writeFile(
    file,
    JSON.stringify({
      accounts: [
        { id: 'codex-evil', agent: FAKE_RUNTIME_ID, home: symlinkHome, createdAt: Date.now() },
      ],
    }),
  )

  const slots = new AccountSlots(file)
  assert.equal(slots.list().length, 0, 'slots whose realpath escapes accounts directory must be refused on load')

  // Calling pruneEmpty must not delete the target sentinel directory
  slots.pruneEmpty(FAKE_RUNTIME_ID)
  assert.equal(existsSync(sentinel), true, 'sentinel directory must survive pruneEmpty')
  assert.equal(existsSync(join(sentinel, 'precious.txt')), true)

  // Direct remove() with purge must also check isUnder and refuse to delete the sentinel
  const directSlot = slots.add(FAKE_RUNTIME_ID, join(root, 'primary'), root)
  // Replace the created home with a symlink to sentinel
  await rm(directSlot.home, { recursive: true, force: true })
  await symlink(sentinel, directSlot.home)
  slots.remove(directSlot.id, true)
  assert.equal(existsSync(sentinel), true, 'sentinel directory must survive remove with purge')
  assert.equal(existsSync(join(sentinel, 'precious.txt')), true)

  // And if a symlink inside accounts points to another directory INSIDE accounts,
  // removing it deletes only the symlink itself, not the contents of the target directory
  const validTarget = join(accountsDir, 'valid-target')
  await mkdir(validTarget, { recursive: true })
  await writeFile(join(validTarget, 'data.txt'), 'preserve me')
  const internalSlot = slots.add(FAKE_RUNTIME_ID, join(root, 'primary2'), root)
  await rm(internalSlot.home, { recursive: true, force: true })
  await symlink(validTarget, internalSlot.home)
  slots.remove(internalSlot.id, true)
  assert.equal(existsSync(internalSlot.home), false, 'symlink itself was removed')
  assert.equal(existsSync(validTarget), true, 'internal target directory survived')
  assert.equal(existsSync(join(validTarget, 'data.txt')), true)
})

test('a fileless managed-session duplicate is folded without signing out either owner', async t => {
  const { host, stateDir, slots, accounts, created, own } = await hostWithAccounts()
  t.after(async () => { await host.dispose(); await rm(stateDir, { recursive: true, force: true }) })
  const added = await host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID })
  const slot = slots.find(added.runtime)!
  const candidate = created.get(added.runtime)!
  const snapshot = { key: 'codex-session-v1:fake-person-and-workspace', generation: 1 }
  Object.assign(own, { accountIdentitySnapshot: async () => snapshot, accountIdentityGeneration: () => 1 })
  Object.assign(candidate, { accountIdentitySnapshot: async () => snapshot, accountIdentityGeneration: () => 1 })
  let logouts = 0, prepared = 0
  own.logout = async () => { logouts++ }
  candidate.logout = async () => { logouts++ }
  accounts.prepareRemove = runtime => {
    assert.equal(runtime, candidate)
    prepared++
    slots.forgetDurably(runtime.info.id, slot)
    return () => {}
  }
  assert.equal(accountIdentity(slot.home), null)
  const done = watchFold(host, () => slots.list().length === 0)
  candidate.emit({ type: 'account/loginCompleted', runtime: added.runtime, loginId: 'fixture', success: true })
  await done()
  assert.equal(prepared, 1)
  assert.equal(logouts, 0)
  assert.equal(host.ownsRuntime(own), true)
  assert.equal(host.ownsRuntime(candidate), false)
  assert.ok(existsSync(slot.home), 'fileless credential home is preserved')
})

for (const race of ['peer replaced', 'target removed', 'stale peer reply'] as const) {
  test(`a pending fileless identity cannot fold after ${race}`, async t => {
    const { host, stateDir, slots, accounts, created, own } = await hostWithAccounts()
    t.after(async () => { await host.dispose(); await rm(stateDir, { recursive: true, force: true }) })
    const added = await host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID })
    const slot = slots.find(added.runtime)!
    const candidate = created.get(added.runtime)!
    const snapshot = { key: 'codex-session-v1:fake-person-and-workspace', generation: 1 }
    let peerGeneration = 1, release!: () => void, entered!: () => void, checked!: () => void
    const waiting = new Promise<void>(resolve => { entered = resolve })
    const gate = new Promise<void>(resolve => { release = resolve })
    const rechecked = new Promise<void>(resolve => { checked = resolve })
    let afterReply = false, prepares = 0
    Object.assign(candidate, { accountIdentitySnapshot: async () => snapshot, accountIdentityGeneration: () => 1 })
    Object.assign(own, { accountIdentitySnapshot: async () => { entered(); await gate; return snapshot }, accountIdentityGeneration: () => peerGeneration })
    const originalSlotOf = accounts.slotOf
    accounts.slotOf = info => { const value = originalSlotOf(info); if (afterReply && info.id === own.info.id) checked(); return value }
    accounts.prepareRemove = () => { prepares++; throw new Error('stale identity must not prepare removal') }
    candidate.emit({ type: 'account/loginCompleted', runtime: added.runtime, loginId: 'fixture', success: true })
    await Promise.race([waiting, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('identity request did not start')), 5000))])
    let replacement: FakeRuntime | undefined
    if (race === 'peer replaced') {
      await host.unregister(own.info.id)
      replacement = new FakeRuntime({ id: own.info.id, name: 'Replacement' })
      host.register(replacement)
    } else if (race === 'target removed') {
      await host.unregister(candidate.info.id)
      slots.remove(candidate.info.id, false, slot)
    } else peerGeneration++
    afterReply = true
    release()
    await Promise.race([rechecked, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('identity reply was not rechecked')), 5000))])
    assert.equal(prepares, 0)
    assert.ok(existsSync(slot.home), 'the credential home remains')
    if (replacement) assert.equal(host.ownsRuntime(replacement), true)
    if (race !== 'target removed') assert.equal(host.ownsRuntime(candidate), true)
  })
}

for (const scenario of ['different workspace', 'different person', 'file identity conflict', 'unsupported peer'] as const) {
  test(`fileless session identity does not fold ${scenario}`, async t => {
    const { host, stateDir, primary, slots, accounts, created, own } = await hostWithAccounts()
    t.after(async () => { await host.dispose(); await rm(stateDir, { recursive: true, force: true }) })
    const added = await host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID })
    const slot = slots.find(added.runtime)!, candidate = created.get(added.runtime)!
    candidate.getAccount = () => own.getAccount() // Identical displayed account must never decide identity.
    if (scenario === 'file identity conflict') {
      await writeFile(join(primary, 'auth.json'), chatgptAuth('person-a', 'workspace'))
      await writeFile(join(slot.home, 'auth.json'), chatgptAuth('person-b', 'workspace'))
    }
    const identity = { key: 'codex-session-v1:person-a:workspace-a', generation: 1 }
    let seen!: () => void, prepared = 0
    const read = new Promise<void>(resolve => { seen = resolve })
    Object.assign(candidate, { accountIdentitySnapshot: async () => identity, accountIdentityGeneration: () => 1 })
    Object.assign(own, { accountIdentitySnapshot: async () => {
      seen()
      if (scenario === 'unsupported peer') return null
      return { key: scenario === 'different workspace' ? 'codex-session-v1:person-a:workspace-b'
        : scenario === 'different person' ? 'codex-session-v1:person-b:workspace-a' : identity.key, generation: 1 }
    }, accountIdentityGeneration: () => 1 })
    accounts.prepareRemove = () => { prepared++; throw new Error('different identity cannot be folded') }
    candidate.emit({ type: 'account/loginCompleted', runtime: added.runtime, loginId: 'fixture', success: true })
    await Promise.race([read, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('peer identity was not read')), 5000))])
    await new Promise<void>(resolve => setImmediate(resolve))
    assert.equal(prepared, 0)
    assert.equal(host.ownsRuntime(candidate), true)
    assert.equal(host.ownsRuntime(own), true)
    assert.equal(slots.find(added.runtime), slot)
  })
}

test('session duplicate keeps the primary even when its runtime was registered after an older slot', async t => {
  const { host, stateDir, slots, accounts, created, own } = await hostWithAccounts()
  t.after(async () => { await host.dispose(); await rm(stateDir, { recursive: true, force: true }) })
  const older = await host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID })
  const newest = await host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID })
  const oldRuntime = created.get(older.runtime)!, candidate = created.get(newest.runtime)!
  const newestSlot = slots.find(newest.runtime)!
  await host.unregister(own.info.id)
  const primary = new FakeRuntime({ id: own.info.id, name: 'Primary' })
  host.register(primary)
  const snapshot = { key: 'codex-session-v1:person-workspace', generation: 1 }
  for (const runtime of [oldRuntime, candidate, primary]) Object.assign(runtime, {
    accountIdentitySnapshot: async () => snapshot, accountIdentityGeneration: () => 1,
  })
  accounts.prepareRemove = runtime => {
    assert.equal(runtime, candidate)
    slots.forgetDurably(runtime.info.id, newestSlot)
    return () => {}
  }
  let noticeRuntime: RuntimeId | null = null
  host.addBroadcaster(notification => {
    if (notification.method === 'event' && notification.params.event.type === 'notice') noticeRuntime = notification.params.runtime
  })
  const done = watchFold(host, () => slots.find(newest.runtime) === null)
  candidate.emit({ type: 'account/loginCompleted', runtime: newest.runtime, loginId: 'fixture', success: true })
  await done()
  assert.equal(noticeRuntime, primary.info.id)
  assert.equal(host.ownsRuntime(primary), true)
  assert.equal(host.ownsRuntime(oldRuntime), true)
})

test('session duplicate keeps the oldest known slot when registry order changed', async t => {
  const { host, stateDir, slots, accounts, created, own } = await hostWithAccounts()
  t.after(async () => { await host.dispose(); await rm(stateDir, { recursive: true, force: true }) })
  const older = await host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID })
  const middle = await host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID })
  const newest = await host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID })
  const oldRuntime = created.get(older.runtime)!, middleRuntime = created.get(middle.runtime)!, candidate = created.get(newest.runtime)!
  const newestSlot = slots.find(newest.runtime)!
  await host.unregister(oldRuntime.info.id)
  const oldestAgain = new FakeRuntime({ id: oldRuntime.info.id, name: 'Oldest slot' })
  host.register(oldestAgain)
  const snapshot = { key: 'codex-session-v1:person-workspace', generation: 1 }
  for (const runtime of [oldestAgain, middleRuntime, candidate]) Object.assign(runtime, {
    accountIdentitySnapshot: async () => snapshot, accountIdentityGeneration: () => 1,
  })
  assert.equal('accountIdentitySnapshot' in own, false)
  accounts.prepareRemove = runtime => {
    assert.equal(runtime, candidate)
    slots.forgetDurably(runtime.info.id, newestSlot)
    return () => {}
  }
  let noticeRuntime: RuntimeId | null = null
  host.addBroadcaster(notification => {
    if (notification.method === 'event' && notification.params.event.type === 'notice') noticeRuntime = notification.params.runtime
  })
  const done = watchFold(host, () => slots.find(newest.runtime) === null)
  candidate.emit({ type: 'account/loginCompleted', runtime: newest.runtime, loginId: 'fixture', success: true })
  await done()
  assert.equal(noticeRuntime, older.runtime)
  assert.equal(host.ownsRuntime(oldestAgain), true)
  assert.equal(host.ownsRuntime(middleRuntime), true)
})

test('a peer whose exact slot was durably forgotten cannot authorize a fileless fold', async t => {
  const { host, stateDir, slots, accounts, created, own } = await hostWithAccounts()
  t.after(async () => { await host.dispose(); await rm(stateDir, { recursive: true, force: true }) })
  const peerAdded = await host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID })
  const targetAdded = await host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID })
  const peer = created.get(peerAdded.runtime)!, target = created.get(targetAdded.runtime)!
  const peerSlot = slots.find(peer.info.id)!, peerProjection = accounts.slotOf(peer.info)!
  const snapshot = { key: 'codex-session-v1:person-workspace', generation: 1 }
  let entered!: () => void, release!: () => void, prepared = 0, forgotten = false
  const waiting = new Promise<void>(resolve => { entered = resolve })
  const gate = new Promise<void>(resolve => { release = resolve })
  Object.assign(peer, { accountIdentitySnapshot: async () => { entered(); await gate; return snapshot }, accountIdentityGeneration: () => 1 })
  Object.assign(target, { accountIdentitySnapshot: async () => snapshot, accountIdentityGeneration: () => 1 })
  assert.equal('accountIdentitySnapshot' in own, false)
  const originalSlotOf = accounts.slotOf
  accounts.slotOf = info => forgotten && info.id === peer.info.id ? peerProjection : originalSlotOf(info)
  Object.assign(accounts, { ownsSlot: (runtime: AgentRuntime) => runtime === own || slots.find(runtime.info.id) !== null })
  accounts.prepareRemove = () => { prepared++; throw new Error('forgotten peer cannot authorize a fold') }
  target.emit({ type: 'account/loginCompleted', runtime: target.info.id, loginId: 'fixture', success: true })
  await Promise.race([waiting, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('peer identity was not read')), 5000))])
  slots.forgetDurably(peer.info.id, peerSlot)
  forgotten = true
  release()
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(prepared, 0)
  assert.equal(host.ownsRuntime(target), true)
  assert.equal(host.ownsRuntime(peer), true)
  assert.ok(slots.find(target.info.id))
})

test('simultaneous fileless sign-ins serialize and keep the primary account', async t => {
  const { host, stateDir, slots, accounts, created, own } = await hostWithAccounts()
  t.after(async () => { await host.dispose(); await rm(stateDir, { recursive: true, force: true }) })
  const first = await host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID })
  const second = await host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID })
  const a = created.get(first.runtime)!, b = created.get(second.runtime)!
  const snapshot = { key: 'codex-session-v1:person-workspace', generation: 1 }
  let entered!: () => void, release!: () => void, signouts = 0
  const waiting = new Promise<void>(resolve => { entered = resolve })
  const gate = new Promise<void>(resolve => { release = resolve })
  Object.assign(a, { accountIdentitySnapshot: async () => { entered(); await gate; return snapshot }, accountIdentityGeneration: () => 1 })
  for (const runtime of [b, own]) Object.assign(runtime, { accountIdentitySnapshot: async () => snapshot, accountIdentityGeneration: () => 1 })
  for (const runtime of [a, b, own]) runtime.logout = async () => { signouts++ }
  accounts.prepareRemove = runtime => {
    const slot = slots.find(runtime.info.id)
    assert.ok(slot)
    slots.forgetDurably(runtime.info.id, slot)
    return () => {}
  }
  const done = watchFold(host, () => slots.list().length === 0, 2)
  a.emit({ type: 'account/loginCompleted', runtime: a.info.id, loginId: 'a', success: true })
  await Promise.race([waiting, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('first identity did not start')), 5000))])
  b.emit({ type: 'account/loginCompleted', runtime: b.info.id, loginId: 'b', success: true })
  release()
  await done()
  assert.equal(signouts, 0)
  assert.equal(host.ownsRuntime(own), true)
  assert.equal(host.ownsRuntime(a), false)
  assert.equal(host.ownsRuntime(b), false)
})

test('primary sign-in folds every matching fileless extra without logging out', async t => {
  const { host, stateDir, slots, accounts, created, own } = await hostWithAccounts()
  t.after(async () => { await host.dispose(); await rm(stateDir, { recursive: true, force: true }) })
  const first = await host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID })
  const second = await host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID })
  const a = created.get(first.runtime)!, b = created.get(second.runtime)!
  const snapshot = { key: 'codex-session-v1:person-workspace', generation: 1 }
  let signouts = 0
  for (const runtime of [a, b, own]) {
    Object.assign(runtime, { accountIdentitySnapshot: async () => snapshot, accountIdentityGeneration: () => 1 })
    runtime.logout = async () => { signouts++ }
  }
  accounts.prepareRemove = runtime => {
    const slot = slots.find(runtime.info.id)
    assert.ok(slot)
    slots.forgetDurably(runtime.info.id, slot)
    return () => {}
  }
  const done = watchFold(host, () => slots.list().length === 0, 2)
  own.emit({ type: 'account/loginCompleted', runtime: own.info.id, loginId: 'fixture', success: true })
  await done()
  assert.equal(signouts, 0)
  assert.equal(host.ownsRuntime(own), true)
  assert.equal(host.ownsRuntime(a), false)
  assert.equal(host.ownsRuntime(b), false)
})

test('session duplicate keeps the current account when it is the oldest matching slot', async t => {
  const { host, stateDir, slots, accounts, created, own } = await hostWithAccounts()
  t.after(async () => { await host.dispose(); await rm(stateDir, { recursive: true, force: true }) })
  const older = await host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID })
  const newer = await host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID })
  const source = created.get(older.runtime)!, peer = created.get(newer.runtime)!
  const newerSlot = slots.find(newer.runtime)!
  const snapshot = { key: 'codex-session-v1:person-workspace', generation: 1 }
  for (const runtime of [source, peer]) Object.assign(runtime, {
    accountIdentitySnapshot: async () => snapshot, accountIdentityGeneration: () => 1,
  })
  assert.equal('accountIdentitySnapshot' in own, false)
  accounts.prepareRemove = runtime => {
    assert.equal(runtime, peer)
    slots.forgetDurably(runtime.info.id, newerSlot)
    return () => {}
  }
  const done = watchFold(host, () => slots.find(newer.runtime) === null)
  source.emit({ type: 'account/loginCompleted', runtime: source.info.id, loginId: 'fixture', success: true })
  await done()
  assert.equal(host.ownsRuntime(source), true)
  assert.equal(host.ownsRuntime(peer), false)
})

test('a keeper account change while its label is read suppresses the duplicate notice', async t => {
  const { host, stateDir, slots, accounts, created, own } = await hostWithAccounts()
  t.after(async () => { await host.dispose(); await rm(stateDir, { recursive: true, force: true }) })
  const added = await host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID })
  const slot = slots.find(added.runtime)!, candidate = created.get(added.runtime)!
  const snapshot = { key: 'codex-session-v1:person-workspace', generation: 1 }
  let generation = 1, enter!: () => void, release!: () => void
  const labelStarted = new Promise<void>(resolve => { enter = resolve })
  const gate = new Promise<void>(resolve => { release = resolve })
  Object.assign(candidate, { accountIdentitySnapshot: async () => snapshot, accountIdentityGeneration: () => 1 })
  Object.assign(own, { accountIdentitySnapshot: async () => snapshot, accountIdentityGeneration: () => generation })
  const label = own.getAccount.bind(own)
  own.getAccount = async () => { enter(); await gate; return label() }
  accounts.prepareRemove = runtime => {
    assert.equal(runtime, candidate)
    slots.forgetDurably(runtime.info.id, slot)
    return () => {}
  }
  const notices: string[] = []
  host.addBroadcaster(notification => {
    if (notification.method === 'event' && notification.params.event.type === 'notice') notices.push(notification.params.event.message)
  })
  candidate.emit({ type: 'account/loginCompleted', runtime: candidate.info.id, loginId: 'fixture', success: true })
  await Promise.race([labelStarted, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('keeper label was not requested')), 5000))])
  generation++
  release()
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.deepEqual(notices, [])
  assert.equal(host.ownsRuntime(own), true)
  assert.equal(slots.find(candidate.info.id), null)
})

test('a fresh session identity after an update does not fold a different workspace', async t => {
  const { host, stateDir, slots, accounts, created, own } = await hostWithAccounts()
  t.after(async () => { await host.dispose(); await rm(stateDir, { recursive: true, force: true }) })
  const added = await host.call('runtime/account/add', { runtime: FAKE_RUNTIME_ID })
  const candidate = created.get(added.runtime)!
  let generation = 1, peerRead!: () => void
  const compared = new Promise<void>(resolve => { peerRead = resolve })
  Object.assign(candidate, { accountIdentityGeneration: () => generation, accountIdentitySnapshot: async () => { generation = 2; return { key: 'fresh-other-workspace', generation } } })
  Object.assign(own, { accountIdentityGeneration: () => 1, accountIdentitySnapshot: async () => { peerRead(); return { key: 'original-workspace', generation: 1 } } })
  let removed = false
  accounts.prepareRemove = () => { removed = true; throw new Error('different identities must not be removed') }
  candidate.emit({ type: 'account/loginCompleted', runtime: added.runtime, loginId: 'fixture', success: true })
  await Promise.race([compared, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('peer was not compared')), 5000))])
  assert.equal(removed, false)
  assert.ok(slots.find(added.runtime))
  assert.ok(host.ownsRuntime(candidate))
})

test('accounts of a desk folder that was moved stay in the list through every save', async t => {
  const root = await home()
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = join(root, 'accounts.json')
  const row = (id: string, at: string) => ({ id, agent: FAKE_RUNTIME_ID, home: join(at, 'accounts', id), createdAt: 1 })
  const here = row('fake-here', root)
  const others = [row('fake-moved', '/another/desk'), { ...row('fake-newer', root), gateway: { address: 'https://acme.dev' } }]
  await writeFile(file, JSON.stringify({ accounts: [others[0], here, others[1]] }))
  const slots = new AccountSlots(file)
  assert.deepEqual(slots.list(), [here], 'only what can be used here is used')
  const kept = async (note: string): Promise<void> => assert.deepEqual((JSON.parse(await readFile(file, 'utf8')) as { accounts: { id: string }[] })
    .accounts.filter(one => one.id !== here.id && others.some(other => other.id === one.id)), others, note)
  const slot = slots.list()[0]!
  slots.forgetDurably(slot.id, slot); await kept('after one is forgotten')
  slots.restoreDurably(slot); await kept('after it is put back')
  assert.deepEqual(new AccountSlots(file).list(), [here])
  slots.remove(slot.id, false); await kept('after one is removed')
  const added = slots.add(FAKE_RUNTIME_ID, join(root, 'primary'), root); await kept('after one is added')
  assert.deepEqual(new AccountSlots(file).list().map(one => one.id), [added.id])
})
