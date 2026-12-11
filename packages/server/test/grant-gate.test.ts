// The desk-tool gate and a conversation's grant: what a write list and a read scope refuse, a helper that is not yet placed (waited for,
// then refused, never let through), the words of a limit a fork carries, and a message that cannot carry more than its sender may change.
// The first seven cases are the plan's own; the rest are the pins its carry-overs ask for, each a guard something else leans on.
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { NO_LIMITS, runtimeId, type CapabilityGrant, type ScopeQuery } from '@harnessdesk/protocol'

import { PERSON, type TurnCause } from '../src/ceilings/cause.js'
import {
  CARRIED_SUFFIX, CeilingGate, PLACEMENT_WAIT_MS, beyondFoldersWords, heldWords, heldWriteWords, noFolderRefusal, notPlacedRefusal, readScopeRefusal, refusalOf, unresolvedDelegationRefusal, writeScopeRefusal,
  type CeilingGatePort, type HeldQuestion,
} from '../src/ceilings/gate.js'
import { HOLD_WAIT_MS } from '../src/ceilings/hold.js'
import type { GrantResolution } from '../src/grants/resolve.js'

const port = (over: Partial<CeilingGatePort> = {}) => {
  const said: string[] = []
  const asked: HeldQuestion[] = []
  const gatePort: CeilingGatePort = {
    rootOf: (runtime, sessionId) => ({ runtime, sessionId }),
    ceilingOf: () => null,
    causeOf: () => PERSON,
    nameOf: () => 'Lander',
    say: (_runtime, _sessionId, text) => void said.push(text),
    askPerson: async (_runtime, _sessionId, question) => { asked.push(question); return 'refused' },
    ...over,
  }
  return { gate: new CeilingGate(gatePort), said, asked }
}
const at = (workspaceRoot?: string): ScopeQuery => ({ runtime: runtimeId('fake'), sessionId: 's1' as never, ...(workspaceRoot ? { workspaceRoot } : {}) })
const granted = (grant: CapabilityGrant, source: 'person' | 'carried' | 'parent' = 'person'): GrantResolution => ({ kind: 'grant', grant, source, stored: true })
const inW: CapabilityGrant = { ...NO_LIMITS, write: ['/w'] }

test('with no grant, an edit tool runs wherever it is called, as today', async () => {
  assert.equal((await port().gate.admit({ tool: 'git_commit', needs: 'edit', scope: at('/x') })).admitted, true)
  assert.equal((await port({ grantOf: () => ({ kind: 'none' }) }).gate.admit({ tool: 'git_commit', needs: 'edit', scope: at('/x') })).admitted, true)
})

test('a write list admits an edit tool inside it and refuses one outside it, and says so', async () => {
  const p = port({ grantOf: () => granted(inW) })
  assert.equal((await p.gate.admit({ tool: 'git_commit', needs: 'edit', scope: at('/w/sub') })).admitted, true)
  assert.deepEqual(await p.gate.admit({ tool: 'git_commit', needs: 'edit', scope: at('/x') }), { admitted: false, refusal: writeScopeRefusal })
  assert.deepEqual(p.said, [writeScopeRefusal])
  assert.equal((await p.gate.admit({ tool: 'git_status', needs: 'read', scope: at('/x') })).admitted, true, 'reading outside is not narrowed')
})

test('a call with no folder of its own is judged at the conversation folder, and refused when there is none', async () => {
  assert.equal((await port({ grantOf: () => granted(inW), workspaceOf: () => '/w' }).gate.admit({ tool: 'git_commit', needs: 'edit', scope: at() })).admitted, true)
  assert.deepEqual(await port({ grantOf: () => granted(inW), workspaceOf: () => null }).gate.admit({ tool: 'git_commit', needs: 'edit', scope: at() }),
    { admitted: false, refusal: noFolderRefusal })
  // Nor does a desk that has no word of where a conversation works, and a call that names no folder, make one.
  assert.deepEqual(await port({ grantOf: () => granted(inW) }).gate.admit({ tool: 'git_commit', needs: 'edit', scope: at() }), { admitted: false, refusal: noFolderRefusal })
})

test('a call outside the folders a conversation was given is told whose folder it is and how to allow it: the tool runs in a folder, which is not always the one the person listed (final review T6)', () => {
  // Pinned as written: in a project of several repositories a tool that runs at the project root is refused for a list of one member, and a person reading "the folders it was given" cannot tell which folder was meant.
  assert.equal(writeScopeRefusal, 'Edit refused: this tool runs in a folder this conversation was not given, and it may change files only in the folders it was given. Add the folder in Access to allow it.')
  assert.equal(readScopeRefusal, 'Read refused: this tool runs in a folder this conversation was not given, and it may read only in the folders it was given. Add the folder in Access to allow it.')
})

test('a call that runs in no folder the desk can name is told so, in words of its own: not that it chose a folder it was not given', async () => {
  // Pinned as written: a person reads this when a project has gone, and it must say where the trouble is.
  assert.equal(noFolderRefusal, 'No project folder is open for this conversation, so this tool cannot run under its access limits. Start a conversation in a project folder, or clear this one\'s limits in Access.')
  assert.notEqual(noFolderRefusal, writeScopeRefusal)
  assert.notEqual(noFolderRefusal, readScopeRefusal)
  // An edit, a read under a read scope, and a publish: each with no folder is refused for that, and the conversation is told it as well.
  const nowhere = port({ grantOf: () => granted({ ...inW, read: 'write' }), workspaceOf: () => null })
  for (const [tool, needs] of [['git_commit', 'edit'], ['git_status', 'read'], ['git_push', 'publish']] as const) {
    assert.deepEqual(await nowhere.gate.admit({ tool, needs, scope: at() }), { admitted: false, refusal: noFolderRefusal }, tool)
  }
  assert.deepEqual(nowhere.said, [noFolderRefusal, noFolderRefusal, noFolderRefusal])
  assert.deepEqual(await nowhere.gate.admit({ tool: 'git_commit', needs: 'edit', scope: at(), quiet: true }), { admitted: false, refusal: noFolderRefusal })
  assert.equal(nowhere.said.length, 3, 'a quiet discovery says nothing')
  // A folder that is named, and is outside the list, is still the scope's words; so is one inside it, which is let through.
  const named = port({ grantOf: () => granted({ ...inW, read: 'write' }), workspaceOf: () => '/x' })
  assert.deepEqual(await named.gate.admit({ tool: 'git_commit', needs: 'edit', scope: at() }), { admitted: false, refusal: writeScopeRefusal })
  assert.deepEqual(await named.gate.admit({ tool: 'git_status', needs: 'read', scope: at() }), { admitted: false, refusal: readScopeRefusal })
  // A conversation that no limit judges by folder does not need one.
  assert.equal((await port({ grantOf: () => granted({ ...NO_LIMITS, level: 'merge' }), workspaceOf: () => null }).gate.admit({ tool: 'git_commit', needs: 'edit', scope: at() })).admitted, true)
})

test('read scope "write" refuses even a read outside the write list', async () => {
  const p = port({ grantOf: () => granted({ ...inW, read: 'write' }) })
  assert.deepEqual(await p.gate.admit({ tool: 'git_status', needs: 'read', scope: at('/x') }), { admitted: false, refusal: readScopeRefusal })
  assert.equal((await p.gate.admit({ tool: 'git_status', needs: 'read', scope: at('/w') })).admitted, true)
})

test('a helper not yet placed waits, then is judged as placed; one never placed is refused (R2-3)', async () => {
  let placed = false
  const later = port({
    grantOf: () => (placed ? granted(inW, 'parent') : { kind: 'pending' }),
    whenPlaced: async () => { placed = true; return true },
  })
  assert.deepEqual(await later.gate.admit({ tool: 'git_commit', needs: 'edit', scope: at('/x') }), { admitted: false, refusal: writeScopeRefusal })
  const never = port({ grantOf: () => ({ kind: 'pending' }), whenPlaced: async () => false })
  assert.deepEqual(await never.gate.admit({ tool: 'git_status', needs: 'read', scope: at('/w') }), { admitted: false, refusal: notPlacedRefusal })
  const noWait = port({ grantOf: () => ({ kind: 'pending' }) })
  assert.deepEqual(await noWait.gate.admit({ tool: 'git_status', needs: 'read', scope: at('/w') }), { admitted: false, refusal: notPlacedRefusal })
})

test('a fork that carries a Seat\'s limits says how to lift them (R2-5)', async () => {
  const p = port({ ceilingOf: () => ({ level: 'edit', hold: 'asked' }), grantOf: () => granted({ ...NO_LIMITS, level: 'edit' }, 'carried') })
  const pushed = await p.gate.admit({ tool: 'git_push', needs: 'publish', scope: at('/w') })
  assert.equal(pushed.admitted, false)
  assert.ok(!pushed.admitted && pushed.refusal.endsWith(CARRIED_SUFFIX))
  assert.equal(CARRIED_SUFFIX, ' Clear the limits in Access to do this from this copy.')
})

test('a message cannot carry write beyond its sender\'s folders: the person is asked', async () => {
  const fromNarrowSender: TurnCause = {
    kind: 'message',
    from: { runtime: runtimeId('fake'), sessionId: 's-sender', name: 'Reviewer' },
    ceiling: null,
    grant: { ...NO_LIMITS, write: ['/a'] },
  }
  const p = port({ causeOf: () => fromNarrowSender })
  const result = await p.gate.admit({ tool: 'git_commit', needs: 'edit', scope: at('/b') })
  assert.equal(result.admitted, false)
  assert.equal(p.asked.length, 1)
  assert.match(p.asked[0]?.summary ?? '', /Reviewer asked Lander to .* in \/b\./)
  assert.equal((await p.gate.admit({ tool: 'git_commit', needs: 'edit', scope: at('/a/x') })).admitted, true)
})

// ---------------------------------------------------------------------------------------- the pins the carry-overs ask for

const sentBy = (grant?: CapabilityGrant | null): TurnCause => ({
  kind: 'message',
  from: { runtime: runtimeId('fake'), sessionId: 's-sender', name: 'Reviewer' },
  ceiling: null,
  ...(grant === undefined ? {} : { grant }),
})
const narrowSender = sentBy({ ...NO_LIMITS, write: ['/a'] })

test('one bound for a hold and for a helper not yet placed: the same ten seconds, not two constants that can part', () => {
  assert.equal(PLACEMENT_WAIT_MS, 10_000)
  assert.equal(PLACEMENT_WAIT_MS, HOLD_WAIT_MS)
})

test('a helper not yet placed is waited for as long as that bound, once; a conversation that is placed, or that no grant concerns, is not waited for', async () => {
  const waits: number[] = []
  const wait = async (_runtime: string, _sessionId: string, timeoutMs: number) => { waits.push(timeoutMs); return false }
  await port({ grantOf: () => ({ kind: 'pending' }), whenPlaced: wait }).gate.admit({ tool: 'git_status', needs: 'read', scope: at('/w') })
  assert.deepEqual(waits, [PLACEMENT_WAIT_MS])
  for (const resolution of [{ kind: 'none' } as const, granted(inW)]) {
    await port({ grantOf: () => resolution, whenPlaced: wait }).gate.admit({ tool: 'git_status', needs: 'read', scope: at('/w') })
  }
  assert.deepEqual(waits, [PLACEMENT_WAIT_MS])
})

test('a helper that is never placed is refused as a refusal is: recorded where a refusal is recorded, and said nowhere', async () => {
  const recorded: string[] = []
  const p = port({ grantOf: () => ({ kind: 'pending' }), whenPlaced: async () => false, refused: async (_call, reason) => void recorded.push(reason) })
  assert.deepEqual(await p.gate.admit({ tool: 'git_status', needs: 'read', args: {}, scope: at('/w') }), { admitted: false, refusal: notPlacedRefusal })
  assert.deepEqual(recorded, [notPlacedRefusal])
  assert.deepEqual(p.said, [])
})

test('once a helper is placed, the conversation that started it is its root: its ceiling answers, and it is the one told', async () => {
  let placed = false
  const told: string[] = []
  const p = port({
    rootOf: (runtime, sessionId) => ({ runtime, sessionId: placed ? 'chat' : sessionId }),
    ceilingOf: (_runtime, sessionId) => (sessionId === 'chat' ? { level: 'read', hold: 'asked' } : null),
    grantOf: () => (placed ? granted({ ...NO_LIMITS, level: 'read' }, 'parent') : { kind: 'pending' }),
    whenPlaced: async () => { placed = true; return true },
    say: (_runtime, sessionId, text) => void told.push(`${sessionId}: ${text}`),
  })
  const refusal = refusalOf('pr_create', 'publish', 'read')
  assert.deepEqual(await p.gate.admit({ tool: 'pr_create', needs: 'publish', scope: at('/w') }), { admitted: false, refusal })
  assert.deepEqual(told, [`chat: ${refusal}`])
})

test('a blind round that holds the conversation a helper was placed under holds the helper back', async () => {
  let placed = false
  const embargo = 'Refused: this Seat is reviewing in a blind round that has not closed.'
  const p = port({
    rootOf: (runtime, sessionId) => ({ runtime, sessionId: placed ? 'chat' : sessionId }),
    grantOf: () => (placed ? granted({ ...NO_LIMITS, level: 'merge' }, 'parent') : { kind: 'pending' }),
    whenPlaced: async () => { placed = true; return true },
    embargoOf: (_runtime, sessionId) => (sessionId === 'chat' ? embargo : null),
  })
  assert.deepEqual(await p.gate.admit({ tool: 'pr_review', needs: 'publish', publishes: true, scope: at('/w') }), { admitted: false, refusal: embargo })
})

test('a helper placed under a root the desk cannot confirm is refused as unresolved, not judged on a guess', async () => {
  let placed = false
  const p = port({
    rootOf: (runtime, sessionId) => (placed ? null : { runtime, sessionId }),
    grantOf: () => (placed ? granted(inW, 'parent') : { kind: 'pending' }),
    whenPlaced: async () => { placed = true; return true },
  })
  assert.deepEqual(await p.gate.admit({ tool: 'git_status', needs: 'read', scope: at('/w') }), { admitted: false, refusal: unresolvedDelegationRefusal })
})

test('a publish or a merge is a change too: a folder limit judges it where it judges an edit', async () => {
  const p = port({ grantOf: () => granted(inW) })
  for (const [tool, needs] of [['git_push', 'publish'], ['pr_merge', 'merge']] as const) {
    assert.deepEqual(await p.gate.admit({ tool, needs, scope: at('/x') }), { admitted: false, refusal: writeScopeRefusal }, tool)
    assert.equal((await p.gate.admit({ tool, needs, scope: at('/w') })).admitted, true, tool)
  }
})

test('read "write" with no folder list limits nothing, and an edit refused under both is refused for where it writes, not for what it reads', async () => {
  const open = port({ grantOf: () => granted({ ...NO_LIMITS, read: 'write' }) })
  assert.equal((await open.gate.admit({ tool: 'git_status', needs: 'read', scope: at('/x') })).admitted, true)
  const scoped = port({ grantOf: () => granted({ ...inW, read: 'write' }) })
  assert.deepEqual(await scoped.gate.admit({ tool: 'git_commit', needs: 'edit', scope: at('/x') }), { admitted: false, refusal: writeScopeRefusal })
})

test('the suffix belongs to a ceiling refusal from a carried row, and to nothing else', async () => {
  const held = { level: 'edit', hold: 'asked' } as const
  const person = port({ ceilingOf: () => held, grantOf: () => granted({ ...NO_LIMITS, level: 'edit' }, 'person') })
  assert.deepEqual(await person.gate.admit({ tool: 'git_push', needs: 'publish', scope: at('/w') }), { admitted: false, refusal: refusalOf('git_push', 'publish', 'edit') })
  const carried = port({ ceilingOf: () => held, grantOf: () => granted({ ...NO_LIMITS, level: 'edit', write: ['/w'] }, 'carried') })
  const ceilingRefusal = refusalOf('git_push', 'publish', 'edit') + CARRIED_SUFFIX
  assert.deepEqual(await carried.gate.admit({ tool: 'git_push', needs: 'publish', scope: at('/w') }), { admitted: false, refusal: ceilingRefusal })
  assert.deepEqual(await carried.gate.admit({ tool: 'git_commit', needs: 'edit', scope: at('/x') }), { admitted: false, refusal: writeScopeRefusal })
  assert.deepEqual(carried.said, [ceilingRefusal, writeScopeRefusal], 'the conversation is told what the call was told')
})

test('a quiet discovery is refused by a folder limit, and nothing is said into the conversation', async () => {
  const p = port({ grantOf: () => granted(inW) })
  assert.deepEqual(await p.gate.admit({ tool: 'git_commit', needs: 'edit', scope: at('/x'), quiet: true }), { admitted: false, refusal: writeScopeRefusal })
  assert.deepEqual(p.said, [])
})

test('what the receiver itself may change is judged before the person is asked about its sender', async () => {
  const p = port({ grantOf: () => granted(inW), causeOf: () => narrowSender })
  assert.deepEqual(await p.gate.admit({ tool: 'git_commit', needs: 'edit', scope: at('/x') }), { admitted: false, refusal: writeScopeRefusal })
  assert.deepEqual(p.asked, [])
})

test('the person answers a message that carries write beyond its sender: allowed goes on, refused and unanswered stop it, each in its words', async () => {
  const words = heldWriteWords('run_tests', 'edit', 'Reviewer', 'Lander', '/b')
  assert.equal(words.question.summary, 'Reviewer asked Lander to run the tests in /b.')
  for (const answer of ['allowed', 'refused', 'unanswered'] as const) {
    const asked: HeldQuestion[] = []
    const p = port({ causeOf: () => narrowSender, askPerson: async (_runtime, _sessionId, question) => { asked.push(question); return answer } })
    const result = await p.gate.admit({ tool: 'run_tests', needs: 'edit', scope: at('/b') })
    assert.deepEqual(asked, [words.question], answer)
    if (answer === 'allowed') {
      assert.deepEqual(result, { admitted: true })
      assert.deepEqual(p.said, [words.waiting, words.allowed])
    } else {
      const refusal = answer === 'refused' ? words.refused : words.unanswered
      assert.deepEqual(result, { admitted: false, refusal })
      assert.deepEqual(p.said, [words.waiting, refusal])
    }
  }
})

test('a quiet discovery of what a message could not carry says it waits for the person, and asks nobody', async () => {
  const p = port({ causeOf: () => narrowSender })
  const words = heldWriteWords('run_tests', 'edit', 'Reviewer', 'Lander', '/b')
  assert.deepEqual(await p.gate.admit({ tool: 'run_tests', needs: 'edit', scope: at('/b'), quiet: true }), { admitted: false, refusal: words.waiting })
  assert.deepEqual(p.asked, [])
  assert.deepEqual(p.said, [])
})

test('a publish is a change the sender could not make either, and a call with no folder at all asks about an unknown one', async () => {
  const publishing = port({ causeOf: () => narrowSender })
  assert.equal((await publishing.gate.admit({ tool: 'git_push', needs: 'publish', scope: at('/b') })).admitted, false)
  assert.equal(publishing.asked.length, 1)
  const unplaced = port({ causeOf: () => narrowSender, workspaceOf: () => null })
  assert.equal((await unplaced.gate.admit({ tool: 'git_commit', needs: 'edit', scope: at() })).admitted, false)
  assert.match(unplaced.asked[0]?.summary ?? '', /in an unknown folder\.$/)
})

test('a message whose sender has no folder limit, or a call that changes nothing, asks nobody', async () => {
  for (const grant of [undefined, null, NO_LIMITS, { ...NO_LIMITS, level: 'read' as const }]) {
    const p = port({ causeOf: () => sentBy(grant) })
    assert.equal((await p.gate.admit({ tool: 'git_commit', needs: 'edit', scope: at('/b') })).admitted, true)
    assert.deepEqual(p.asked, [])
  }
  const reading = port({ causeOf: () => narrowSender })
  assert.equal((await reading.gate.admit({ tool: 'git_status', needs: 'read', scope: at('/b') })).admitted, true, 'a read is not a change')
  assert.deepEqual(reading.asked, [])
})

test('a sender that may change files anywhere is not put to the folder check, even for a call that runs in no folder the desk can name', async () => {
  for (const grant of [NO_LIMITS, { ...NO_LIMITS, level: 'read' as const }]) {
    const p = port({ causeOf: () => sentBy(grant), workspaceOf: () => null })
    assert.equal((await p.gate.admit({ tool: 'git_commit', needs: 'edit', scope: at() })).admitted, true)
    assert.deepEqual(p.asked, [])
  }
  // The control: a sender with a list of folders, and a call that runs in none the desk can name, is asked.
  const listed = port({ causeOf: () => narrowSender, workspaceOf: () => null })
  assert.equal((await listed.gate.admit({ tool: 'git_commit', needs: 'edit', scope: at() })).admitted, false)
  assert.equal(listed.asked.length, 1)
})

test('a call the person was just asked about, made again from inside the tool that was admitted, is not asked about again', async () => {
  const asked: HeldQuestion[] = []
  let reads = 0
  const p = port({ causeOf: () => { reads += 1; return narrowSender }, workspaceOf: () => '/b', askPerson: async (_runtime, _sessionId, question) => { asked.push(question); return 'allowed' } })
  const outer = { tool: 'git_push', needs: 'publish', scope: at('/b') } as const
  assert.deepEqual(await p.gate.admit(outer), { admitted: true })
  assert.equal(asked.length, 1)
  assert.equal(reads, 1)
  // The forge asks the gate again, from inside the tool, for the same tool in the same turn, and without a folder of its own.
  assert.deepEqual(await p.gate.during(outer, () => p.gate.admit({ tool: 'git_push', needs: 'publish', scope: at() })), { admitted: true })
  assert.equal(asked.length, 1, 'once')
  assert.equal(reads, 1, 'and what the turn was started by is not read a second time for a question that is answered')
  // Another tool, or an edit, is another question.
  assert.equal((await p.gate.during(outer, () => p.gate.admit({ tool: 'pr_create', needs: 'publish', scope: at() }))).admitted, true)
  assert.equal(asked.length, 2)
})

test('the same tool asking again from inside, for another folder than the one the person answered for, is another question', async () => {
  const asked: HeldQuestion[] = []
  let folder = '/b'
  const p = port({ causeOf: () => narrowSender, workspaceOf: () => folder, askPerson: async (_runtime, _sessionId, question) => { asked.push(question); return 'allowed' } })
  const outer = { tool: 'git_push', needs: 'publish', scope: at('/b') } as const
  assert.deepEqual(await p.gate.admit(outer), { admitted: true })
  folder = '/c'
  assert.deepEqual(await p.gate.during(outer, () => p.gate.admit({ tool: 'git_push', needs: 'publish', scope: at() })), { admitted: true })
  assert.deepEqual(asked.map((one) => one.summary), ['Reviewer asked Lander to push a branch in /b.', 'Reviewer asked Lander to push a branch in /c.'])
})

test('a conversation that closed while the person was being asked is not let through by the answer', async () => {
  let closed: string | null = null
  const reason = 'This conversation has closed.'
  const p = port({ causeOf: () => narrowSender, closedOf: () => closed, askPerson: async () => { closed = reason; return 'allowed' } })
  assert.deepEqual(await p.gate.admit({ tool: 'git_commit', needs: 'edit', scope: at('/b') }), { admitted: false, refusal: reason })
  assert.equal(p.said.includes(heldWriteWords('git_commit', 'edit', 'Reviewer', 'Lander', '/b').allowed), false, 'and nobody is told it was allowed')
})

test('a conversation that closed while the person was being asked about a sender\'s ceiling is not let through by the answer either', async () => {
  let closed: string | null = null
  const reason = 'This conversation has closed.'
  const fromReader: TurnCause = { kind: 'message', from: { runtime: runtimeId('fake'), sessionId: 's-sender', name: 'Reviewer' }, ceiling: { level: 'read', hold: 'held' } }
  const p = port({ causeOf: () => fromReader, closedOf: () => closed, askPerson: async () => { closed = reason; return 'allowed' } })
  assert.deepEqual(await p.gate.admit({ tool: 'git_push', needs: 'publish', scope: at('/w') }), { admitted: false, refusal: reason })
  assert.equal(p.said.includes(heldWords('git_push', 'publish', { name: 'Reviewer', level: 'read' }, 'Lander').allowed), false, 'and nobody is told it was allowed')
})

test('the gate asks for the grant of the conversation that made the call, as the call named it, and nothing else', async () => {
  const seen: string[] = []
  let placed = false
  const p = port({
    grantOf: (runtime, sessionId) => { seen.push(`${runtime}/${sessionId}`); return placed ? granted(inW) : { kind: 'pending' } },
    whenPlaced: async (runtime, sessionId) => { seen.push(`wait ${runtime}/${sessionId}`); placed = true; return true },
  })
  await p.gate.admit({ tool: 'git_status', needs: 'read', scope: at('/w') })
  assert.deepEqual(seen, ['fake/s1', 'wait fake/s1', 'fake/s1'])
})

// ------------------------------------------------------------------------------------ the fixes the review of the first round asked for

test('a folder a call names is read as the real folder it is: a spelling that leaves the list with ".." is outside it, and a name that is no full path names none', async () => {
  const p = port({ grantOf: () => granted(inW) })
  assert.deepEqual(await p.gate.admit({ tool: 'git_commit', needs: 'edit', scope: at('/w/../x') }), { admitted: false, refusal: writeScopeRefusal })
  assert.equal((await p.gate.admit({ tool: 'git_commit', needs: 'edit', scope: at('/w/sub/../sub') })).admitted, true, 'the same folder spelled the long way is still inside')
  // A name that is not a full path is read against nothing: were it read against the folder the desk is in, this one would be a folder
  // in the list.
  const here = port({ grantOf: () => granted({ ...NO_LIMITS, write: [process.cwd()] }) })
  assert.deepEqual(await here.gate.admit({ tool: 'git_commit', needs: 'edit', scope: at('sub') }), { admitted: false, refusal: noFolderRefusal })
})

test('the folder the desk names for a conversation is the one a call runs in: a folder the call names does not stand in for it', async () => {
  // Inside the list as the desk says it, outside as the call says it: the desk runs the tool, so the desk's word is what is judged.
  const inside = port({ grantOf: () => granted(inW), workspaceOf: () => '/w/sub' })
  assert.equal((await inside.gate.admit({ tool: 'git_commit', needs: 'edit', scope: at('/x') })).admitted, true)
  const outside = port({ grantOf: () => granted(inW), workspaceOf: () => '/x' })
  assert.deepEqual(await outside.gate.admit({ tool: 'git_commit', needs: 'edit', scope: at('/w') }), { admitted: false, refusal: writeScopeRefusal })
})

test('the folder the desk names for a call may take a moment to find: it is waited for, asked once however it is used, and one it cannot name is no folder', async () => {
  let asks = 0
  const slow = port({
    grantOf: () => granted(inW), causeOf: () => narrowSender,
    askPerson: async () => 'allowed',
    workspaceOf: async () => { asks += 1; await new Promise((resolve) => setTimeout(resolve, 5)); return '/w/a' },
  })
  // The list allows it, and the sender's does not: the folder is read for both questions, and the desk is asked for it once.
  assert.equal((await slow.gate.admit({ tool: 'git_commit', needs: 'edit', scope: at() })).admitted, true)
  assert.equal(asks, 1)
  // Each of these calls names a folder inside the list: a desk that names none, or fails to, is not made good by what the call says.
  const nowhere = port({ grantOf: () => granted(inW), workspaceOf: async () => null })
  assert.deepEqual(await nowhere.gate.admit({ tool: 'git_commit', needs: 'edit', scope: at('/w/a') }), { admitted: false, refusal: noFolderRefusal })
  const failing = port({ grantOf: () => granted(inW), workspaceOf: async () => { throw new Error('The project checkout changed or is no longer open.') } })
  assert.deepEqual(await failing.gate.admit({ tool: 'git_commit', needs: 'edit', scope: at('/w/a') }), { admitted: false, refusal: noFolderRefusal }, 'a desk that fails to say is a desk that did not say')
  const throwing = port({ grantOf: () => granted(inW), workspaceOf: () => { throw new Error('No project is open.') } })
  assert.deepEqual(await throwing.gate.admit({ tool: 'git_commit', needs: 'edit', scope: at('/w/a') }), { admitted: false, refusal: noFolderRefusal })
})

test('a call asked about again is judged where it is then, not where it was the first time', async () => {
  let where = '/w/a'
  const p = port({ grantOf: () => granted(inW), workspaceOf: async () => where })
  const call = { tool: 'git_push', needs: 'publish', scope: at() } as const
  assert.equal((await p.gate.admit(call)).admitted, true)
  where = '/x'
  assert.deepEqual(await p.gate.admit(call), { admitted: false, refusal: writeScopeRefusal }, 'the folder of an earlier question is not the answer to this one')
})

test('a conversation no limit judges by folder is never asked where it works, and a call from inside a tool asks no more than the first did', async () => {
  let asks = 0
  const open = port({ workspaceOf: async () => { asks += 1; return '/w' } })
  const outer = { tool: 'git_push', needs: 'publish', scope: at() } as const
  assert.deepEqual(await open.gate.admit(outer), { admitted: true })
  assert.deepEqual(await open.gate.during(outer, () => open.gate.admit({ tool: 'git_push', needs: 'publish', scope: at() })), { admitted: true })
  assert.equal(asks, 0, 'no limit on folders, and nothing a message could carry: the folder is nobody\'s question')
})

test('the level of the grant a call is held to is kept with the level of its root\'s ceiling: the narrower of the two stands', async () => {
  // A helper held to a row narrower than its root's: the root's ceiling alone would let it publish.
  const narrowed = port({ ceilingOf: () => ({ level: 'publish', hold: 'asked' }), grantOf: () => granted({ ...NO_LIMITS, level: 'edit' }) })
  const refusal = refusalOf('git_push', 'publish', 'edit')
  assert.deepEqual(await narrowed.gate.admit({ tool: 'git_push', needs: 'publish', scope: at('/w') }), { admitted: false, refusal })
  assert.deepEqual(narrowed.said, [refusal], 'and the conversation is told what the call was told')
  assert.equal((await narrowed.gate.admit({ tool: 'git_commit', needs: 'edit', scope: at('/w') })).admitted, true, 'what the narrower level reaches is not refused')
  // A root that holds no ceiling at all does not leave a helper's own level unread, and a fork is told how to lift it.
  const bare = port({ grantOf: () => granted({ ...NO_LIMITS, level: 'read' }, 'carried') })
  assert.deepEqual(await bare.gate.admit({ tool: 'git_commit', needs: 'edit', scope: at('/w') }), { admitted: false, refusal: refusalOf('git_commit', 'edit', 'read') + CARRIED_SUFFIX })
  // The ceiling alone still holds when the grant says nothing of level; and a level of "any" is no limit.
  const ceilingOnly = port({ ceilingOf: () => ({ level: 'read', hold: 'asked' }), grantOf: () => granted(NO_LIMITS) })
  assert.deepEqual(await ceilingOnly.gate.admit({ tool: 'git_commit', needs: 'edit', scope: at('/w') }), { admitted: false, refusal: refusalOf('git_commit', 'edit', 'read') })
  assert.equal((await port({ grantOf: () => granted(NO_LIMITS) }).gate.admit({ tool: 'git_push', needs: 'publish', scope: at('/w') })).admitted, true)
  // A wider level in the grant than in the ceiling cannot take the ceiling's away.
  const wider = port({ ceilingOf: () => ({ level: 'read', hold: 'asked' }), grantOf: () => granted({ ...NO_LIMITS, level: 'merge' }) })
  assert.equal((await wider.gate.admit({ tool: 'git_commit', needs: 'edit', scope: at('/w') })).admitted, false)
})

test('a helper that was waited for until it was placed is not let through if its conversation closed while it waited', async () => {
  let closed: string | null = null
  let placed = false
  const reason = 'This conversation has closed.'
  const recorded: string[] = []
  const p = port({
    grantOf: () => (placed ? granted(inW, 'parent') : { kind: 'pending' }),
    whenPlaced: async () => { placed = true; closed = reason; return true },
    closedOf: () => closed,
    refused: async (_call, why) => void recorded.push(why),
  })
  assert.deepEqual(await p.gate.admit({ tool: 'git_status', needs: 'read', args: {}, scope: at('/w') }), { admitted: false, refusal: reason })
  assert.deepEqual(recorded, [reason], 'recorded where a refusal is recorded')
  assert.deepEqual(p.said, [], 'and said nowhere')
})

// ------------------------------------------------------------------------------------ a tool no folder bounds (the final review's I2)

/** One tool of each family the desk ships that acts beyond any folder a list could name, and what a question to the person calls it. */
const BEYOND = [
  ['browser_click', 'use the browser'],
  ['computer_click', 'use the computer'],
  ['ios_tap', 'use the iOS Simulator'],
  ['android_tap', 'use the Android device'],
  ['run_tests', 'run the tests'],
] as const

test('what the person is told of a tool beyond the folders says what it does, to whom, and why they are asked: pinned as written', () => {
  const words = beyondFoldersWords('use the browser', 'Lander')
  assert.deepEqual(words, {
    question: {
      summary: 'Lander wants to use the browser.',
      reason: 'Lander may change files only in the folders it was given, and what this does is not held to a folder. Allow it once, or refuse it.',
    },
    waiting: 'Waiting for you: Lander wants to use the browser, which is not held to the folders Lander may change.',
    allowed: 'You allowed Lander to use the browser.',
    refused: 'You refused: Lander will not use the browser. Nothing was done — say so, and go on without it.',
    unanswered: 'Nobody answered, so nothing was done: Lander may change files only in the folders it was given, and to use the browser needs the person. End your turn, and say that this waits for the person.',
  })
})

test('under a list of folders, a tool that acts beyond any folder is put to the person, and each answer ends in its own words', async () => {
  for (const [tool, ask] of BEYOND) {
    const words = beyondFoldersWords(ask, 'Lander')
    for (const answer of ['allowed', 'refused', 'unanswered'] as const) {
      const asked: HeldQuestion[] = []
      const p = port({ grantOf: () => granted(inW), askPerson: async (_runtime, _sessionId, question) => { asked.push(question); return answer } })
      // Its folder is inside the list: that is what the review found admitted it, with nobody asked.
      const result = await p.gate.admit({ tool, needs: 'edit', scope: at('/w/sub'), beyondFolders: ask })
      assert.deepEqual(asked, [words.question], `${tool}: ${answer}`)
      if (answer === 'allowed') {
        assert.deepEqual(result, { admitted: true }, tool)
        assert.deepEqual(p.said, [words.waiting, words.allowed], tool)
      } else {
        const refusal = answer === 'refused' ? words.refused : words.unanswered
        assert.deepEqual(result, { admitted: false, refusal }, `${tool}: ${answer}`)
        assert.deepEqual(p.said, [words.waiting, refusal], `${tool}: ${answer}`)
      }
    }
  }
})

test('the person is asked once for each call, and a refusal is recorded where a refusal is recorded', async () => {
  const recorded: string[] = []
  let asks = 0
  const p = port({ grantOf: () => granted(inW), askPerson: async () => { asks += 1; return 'refused' }, refused: async (_call, reason) => void recorded.push(reason) })
  const call = { tool: 'browser_click', needs: 'edit', args: {}, scope: at('/w'), beyondFolders: 'use the browser' } as const
  await p.gate.admit(call)
  await p.gate.admit(call)
  assert.equal(asks, 2, 'nothing the person said is kept as a rule: the next call is another question')
  assert.deepEqual(recorded, [beyondFoldersWords('use the browser', 'Lander').refused, beyondFoldersWords('use the browser', 'Lander').refused])
})

test('a quiet discovery of a tool beyond the folders says it waits for the person, and asks nobody and says nothing', async () => {
  const p = port({ grantOf: () => granted(inW) })
  const words = beyondFoldersWords('use the browser', 'Lander')
  assert.deepEqual(await p.gate.admit({ tool: 'browser_click', needs: 'edit', scope: at('/w'), beyondFolders: 'use the browser', quiet: true }), { admitted: false, refusal: words.waiting })
  assert.deepEqual(p.asked, [])
  assert.deepEqual(p.said, [])
})

test('a conversation no list of folders holds, and a call that changes nothing, are not asked: the tool is admitted as it was', async () => {
  const beyond = { tool: 'browser_click', needs: 'edit', beyondFolders: 'use the browser' } as const
  const unheld: [string, GrantResolution | undefined][] = [
    ['no grant', undefined],
    ['a resolution of none', { kind: 'none' }],
    ['a grant with no limits', granted(NO_LIMITS)],
    ['a level and no list', granted({ ...NO_LIMITS, level: 'merge' })],
    ['a read scope and no list', granted({ ...NO_LIMITS, read: 'write' })],
  ]
  for (const [what, resolution] of unheld) {
    const p = port(resolution ? { grantOf: () => resolution } : {})
    assert.deepEqual(await p.gate.admit({ ...beyond, scope: at('/anywhere') }), { admitted: true }, what)
    assert.deepEqual(p.asked, [], what)
    assert.deepEqual(p.said, [], what)
  }
  // A read of the same family changes nothing, so a list of folders has nothing to hold it to.
  const reading = port({ grantOf: () => granted(inW) })
  assert.deepEqual(await reading.gate.admit({ tool: 'browser_screenshot', needs: 'read', scope: at('/w'), beyondFolders: 'use the browser' }), { admitted: true })
  assert.deepEqual(reading.asked, [])
  // And a tool that names nothing beyond its folder is judged by the folder alone, as it always was.
  const plain = port({ grantOf: () => granted(inW) })
  assert.deepEqual(await plain.gate.admit({ tool: 'git_commit', needs: 'edit', scope: at('/w') }), { admitted: true })
  assert.deepEqual(plain.asked, [])
})

test('the folder judges first: a tool beyond the folders, called where the list does not reach or from no folder, is refused for that and the person is not asked', async () => {
  const outside = port({ grantOf: () => granted(inW) })
  assert.deepEqual(await outside.gate.admit({ tool: 'computer_click', needs: 'edit', scope: at('/x'), beyondFolders: 'use the computer' }), { admitted: false, refusal: writeScopeRefusal })
  const nowhere = port({ grantOf: () => granted(inW), workspaceOf: () => null })
  assert.deepEqual(await nowhere.gate.admit({ tool: 'computer_click', needs: 'edit', scope: at(), beyondFolders: 'use the computer' }), { admitted: false, refusal: noFolderRefusal })
  assert.deepEqual([...outside.asked, ...nowhere.asked], [])
  assert.deepEqual(outside.said, [writeScopeRefusal])
})

test('the level judges before the person is asked: a seat that may only read is refused a tool beyond the folders, and nobody is asked', async () => {
  const p = port({ ceilingOf: () => ({ level: 'read', hold: 'asked' }), grantOf: () => granted(inW) })
  const refusal = refusalOf('browser_click', 'edit', 'read')
  assert.deepEqual(await p.gate.admit({ tool: 'browser_click', needs: 'edit', scope: at('/w'), beyondFolders: 'use the browser' }), { admitted: false, refusal })
  assert.deepEqual(p.asked, [])
})

test('a conversation that closed while the person was being asked about a tool beyond the folders is not let through by the answer', async () => {
  let closed: string | null = null
  const reason = 'This conversation has closed.'
  const p = port({ grantOf: () => granted(inW), closedOf: () => closed, askPerson: async () => { closed = reason; return 'allowed' } })
  assert.deepEqual(await p.gate.admit({ tool: 'ios_tap', needs: 'edit', scope: at('/w'), beyondFolders: 'use the iOS Simulator' }), { admitted: false, refusal: reason })
  assert.equal(p.said.includes(beyondFoldersWords('use the iOS Simulator', 'Lander').allowed), false, 'and nobody is told it was allowed')
})

test('a helper under a list is asked about on the conversation that started it, in that conversation\'s name', async () => {
  const told: string[] = []
  const asked: string[] = []
  const p = port({
    rootOf: (runtime) => ({ runtime, sessionId: 'chat' }),
    grantOf: () => granted(inW, 'parent'),
    nameOf: (_runtime, sessionId) => (sessionId === 'chat' ? 'Lander' : 'Helper'),
    say: (_runtime, sessionId, text) => void told.push(`${sessionId}: ${text}`),
    askPerson: async (_runtime, sessionId, question) => { asked.push(`${sessionId}: ${question.summary}`); return 'allowed' },
  })
  assert.deepEqual(await p.gate.admit({ tool: 'android_tap', needs: 'edit', scope: at('/w'), beyondFolders: 'use the Android device' }), { admitted: true })
  assert.deepEqual(asked, ['chat: Lander wants to use the Android device.'])
  assert.ok(told.every((line) => line.startsWith('chat: ')), 'what is said is said where the person is asked')
})

test('a message beyond its sender\'s folders and a tool beyond the folders are two questions, and the receiver\'s own is asked first', async () => {
  const asked: string[] = []
  const p = port({
    grantOf: () => granted(inW), causeOf: () => narrowSender, workspaceOf: () => '/w/a',
    askPerson: async (_runtime, _sessionId, question) => { asked.push(question.summary); return 'allowed' },
  })
  assert.deepEqual(await p.gate.admit({ tool: 'run_tests', needs: 'edit', scope: at(), beyondFolders: 'run the tests' }), { admitted: true })
  assert.deepEqual(asked, ['Lander wants to run the tests.', 'Reviewer asked Lander to run the tests in /w/a.'])
  // Refused at the first, the second is not put to the person.
  const refused: string[] = []
  const stops = port({
    grantOf: () => granted(inW), causeOf: () => narrowSender, workspaceOf: () => '/w/a',
    askPerson: async (_runtime, _sessionId, question) => { refused.push(question.summary); return 'refused' },
  })
  assert.equal((await stops.gate.admit({ tool: 'run_tests', needs: 'edit', scope: at(), beyondFolders: 'run the tests' })).admitted, false)
  assert.deepEqual(refused, ['Lander wants to run the tests.'])
})
