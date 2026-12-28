import assert from 'node:assert/strict'
import { test } from 'node:test'
import { leadProofCount, leadProofState, type LeadProofLine, type LeadWorkCard } from '@harnessdesk/protocol'
import { LeadProofDesk, LeadProofGate, readLeadOpinions, type LeadProjectCheck, type LeadProofPorts, type LeadProofWrite } from '../src/lead/proof.js'

const LINES: readonly LeadProofLine[] = [{ id: 'line-1', text: 'Old orders keep their price', need: 'check', check: 'test' }, { id: 'line-2', text: 'Only the page changed', need: 'files', paths: ['src/refunds'] },
  { id: 'line-3', text: 'Anyone can follow it', need: 'opinion' }, { id: 'line-4', text: 'It looks right', need: 'look' }]
const rig = (options: Partial<LeadProofPorts> = {}, lines = LINES) => {
  let version: string | null = 'aaaaaaa', files: readonly string[] | null = ['src/refunds/page.js']
  const ran: string[] = [], asked: string[] = []
  let card = { id: 'work-7', title: 'Rewrite the refund page', project: 'shop', stage: 'in-review', group: 'in-review', links: { chats: ['demo:one'], teams: [], prs: [], issues: [] }, createdAt: 1, updatedAt: 1, proof: { version: null, lines } } as LeadWorkCard
  const checks: LeadProjectCheck[] = [{ name: 'test', run: 'npm test', timeout: 60, approved: true }, { name: 'lint', run: 'npm run lint', timeout: 60, approved: false }]
  const desk: LeadProofDesk = new LeadProofDesk({ read: async () => ({ card, start: { head: 'aaaaaaa', dirty: [] } }), changed: async () => {}, folder: async () => '/work/shop', closed: () => card.closedAt === undefined ? null : { version: card.proof!.version }, checks: async () => checks, version: async () => version,
    files: async () => files, chat: () => 'demo:one', run: async check => { ran.push(check.run); return { exit: 0, timedOut: false, tail: '' } }, now: () => 5,
    ask: async ({ question }) => { asked.push(question); return { agent: 'Agent Two', text: 'line-3: yes, the steps are in order.' } },
    write: async input => {
      const writes = new Map<string, LeadProofWrite>(input.lines.map(one => [one.line, one]))
      card = { ...card, proof: { version: input.version === undefined ? card.proof!.version : input.version, lines: card.proof!.lines.map(line => {
        const write = writes.get(line.id)
        if (!write) return line
        const { mark: before, why: _why, ...ask } = line, mark = write.mark === undefined ? before : write.mark
        return { ...ask, ...(mark ? { mark } : {}), ...(write.why ? { why: write.why } : {}) }
      }) } }
      return card
    }, ...options })
  return { desk, ran, asked, checks, card: () => card, set: (next: Partial<LeadWorkCard>) => { card = { ...card, ...next } }, version: (next: string | null) => { version = next }, files: (next: readonly string[] | null) => { files = next },
    states: () => card.proof!.lines.map(line => leadProofState(line, version)), why: (id: string) => card.proof!.lines.find(line => line.id === id)?.why }
}

test('when work ends the desk finds out every line it can, and the one for the person stays not shown', async () => {
  const r = rig()
  await r.desk.settle('work-7')
  assert.deepEqual(r.ran, ['npm test'])
  assert.deepEqual(r.states(), ['shown', 'shown', 'opinion', 'missing'])
  assert.deepEqual(leadProofCount(r.card().proof!.lines, 'aaaaaaa'), { shown: 2, of: 4, opinions: 1 })
  await r.desk.settle('work-7')
  assert.deepEqual([r.ran.length, r.asked.length], [1, 1], 'nothing is found out twice for the same files')
  r.version('bbbbbbb'); assert.deepEqual(r.states(), ['old', 'old', 'old', 'missing'])
  await r.desk.settle('work-7'); assert.deepEqual(r.states(), ['shown', 'shown', 'opinion', 'missing'])
})

test('a line left undone is never reported as shown, and no other agent is asked about work the desk saw is wrong', async () => {
  const r = rig({ run: async () => ({ exit: 1, timedOut: false, tail: 'private output' }) })
  r.files(['src/refunds/page.js', 'README.md'])
  await r.desk.settle('work-7')
  assert.deepEqual(r.states(), ['failed', 'failed', 'missing', 'missing'])
  assert.deepEqual(r.asked, []); assert.match(r.why('line-3')!, /not right yet/)
  const second = r.card().proof!.lines[1]!.mark!
  assert.deepEqual('others' in second && second.others, ['README.md'])
  assert.doesNotMatch(JSON.stringify(r.card()), /private output/)
})

test('a check that proves nothing leaves the line as it was and says why', async () => {
  const moved: ReturnType<typeof rig> = rig({ run: async () => { moved.version('bbbbbbb'); return { exit: 0, timedOut: false, tail: '' } } }, [LINES[0]!])
  await moved.desk.settle('work-7'); assert.deepEqual(moved.states(), ['missing']); assert.match(moved.why('line-1')!, /files changed/)
  const slow = rig({ run: async () => ({ exit: null, timedOut: true, tail: '' }) }, [LINES[0]!])
  await slow.desk.settle('work-7'); assert.deepEqual(slow.states(), ['missing']); assert.match(slow.why('line-1')!, /did not finish/)
  const blind = rig(); blind.version(null)
  await blind.desk.settle('work-7'); assert.deepEqual(blind.states(), ['missing', 'missing', 'missing', 'missing']); assert.match(blind.why('line-1')!, /cannot tell which version/)
  const same = rig({}, [LINES[1]!]); same.files([])
  await same.desk.settle('work-7'); assert.match(same.why('line-2')!, /No file has changed/)
})

test('no command runs that the person did not approve, that the line does not name, or while the work goes on', async () => {
  const r = rig({}, [LINES[0]!, { id: 'line-2', text: 'Clean', need: 'check' }, { id: 'line-3', text: 'Fast', need: 'check', check: 'speed' }])
  r.checks[0] = { ...r.checks[0]!, approved: false }
  const said = await r.desk.settle('work-7')
  assert.deepEqual(said.unapproved, ['line-1']); assert.match(r.why('line-1')!, /Approve the check test on the computer/)
  assert.match(r.why('line-2')!, /names no check.*test, lint/); assert.match(r.why('line-3')!, /no check called speed.*test, lint/)
  r.checks[0] = { ...r.checks[0]!, approved: true }; r.set({ stage: 'working', group: 'working' })
  assert.match((await r.desk.check({ id: 'work-7', line: 'line-1' })).problem!, /still being worked on/)
  for (const stage of ['stopped', 'needs-you'] as const) { r.set({ stage }); assert.match((await r.desk.settle('work-7')).problem!, /did not finish/) }
  assert.deepEqual(r.ran, [])
  await assert.rejects(r.desk.check({ id: 'work-7', line: 'line-9' }), /not on this work/)
})

test('another agent is asked only so often unless somebody asks, and an unclear answer is no opinion', async () => {
  const r = rig({}, [LINES[2]!])
  for (let n = 0; n < 5; n++) { r.version(`aaaaaa${n}`); await r.desk.settle('work-7') }
  assert.equal(r.asked.length, 3); assert.match(r.why('line-3')!, /read this work 3 times/)
  await r.desk.check({ id: 'work-7', line: 'line-3' }); assert.equal(r.asked.length, 3, 'the Lead gets no more of them by asking')
  await r.desk.check({ id: 'work-7', line: 'line-3', asked: true }); assert.equal(r.asked.length, 4)
  const vague = rig({ ask: async () => ({ agent: 'Agent Two', text: 'It seems fine to me.' }) }, [LINES[2]!])
  await vague.desk.settle('work-7'); assert.deepEqual(vague.states(), ['missing']); assert.match(vague.why('line-3')!, /Agent Two gave no plain answer/)
  const ids = ['line-1', 'line-2', 'line-3']
  assert.deepEqual([...readLeadOpinions('**line-1**: No - the old total is still there.\n- `line-2`: yes\nline-7: yes\nline-3: yes\nline-3: no', ids)],
    [['line-1', { yes: false, said: 'the old total is still there.' }], ['line-2', { yes: true }]], 'an answer that contradicts itself is none')
  assert.equal(readLeadOpinions('line-1: yesterday it worked', ids).size, 0)
})

test('the person’s word counts as theirs, on these files; a line not needed leaves the count; both can be taken back', async () => {
  const r = rig()
  await r.desk.person({ id: 'work-7', line: 'line-4', say: 'checked' }); await r.desk.person({ id: 'work-7', line: 'line-3', say: 'not-needed' })
  assert.deepEqual(r.states(), ['missing', 'missing', 'waived', 'person'])
  assert.deepEqual(leadProofCount(r.card().proof!.lines, 'aaaaaaa'), { shown: 1, of: 3, opinions: 0 })
  r.version('bbbbbbb'); assert.deepEqual(r.states(), ['missing', 'missing', 'waived', 'old'])
  await r.desk.person({ id: 'work-7', line: 'line-3', say: 'clear' }); assert.deepEqual(r.states(), ['missing', 'missing', 'missing', 'old'])
})

test('the lines being found out are named while it lasts, and a second try waits for the first', async () => {
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const r = rig({ run: async check => { r.ran.push(check.run); await held; return { exit: 0, timedOut: false, tail: '' } } }, [LINES[0]!])
  const first = r.desk.settle('work-7'), second = r.desk.settle('work-7')
  while (!r.ran.length) await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual([...r.desk.running('work-7')], ['line-1'])
  release(); await Promise.all([first, second])
  assert.deepEqual([r.ran.length, r.desk.running('work-7').size], [1, 0])
})

test('the news that a chat ended waits for its lines, and is dropped when the chat starts again', async () => {
  const pushed: string[] = [], waits: (() => void)[] = []
  const gate = new LeadProofGate<{ id: string; state: string; incident?: unknown }>({ push: event => { pushed.push(`${event.id} ${event.state}`) },
    settle: chat => chat === 'plain' ? null : new Promise<void>(resolve => { waits.push(resolve) }) })
  const quiet = () => new Promise(resolve => setImmediate(resolve))
  gate.publish({ id: 'plain', state: 'idle' }); gate.publish({ id: 'one', state: 'running' }); gate.publish({ id: 'one', state: 'idle' }); gate.publish({ id: 'two', state: 'idle', incident: {} })
  assert.deepEqual(pushed, ['plain idle', 'one running', 'two idle'])
  waits.shift()!(); await quiet(); assert.equal(pushed.at(-1), 'one idle')
  gate.publish({ id: 'one', state: 'idle' }); gate.publish({ id: 'one', state: 'running' }); gate.publish({ id: 'one', state: 'idle' })
  waits.shift()!(); await quiet(); assert.equal(pushed.at(-1), 'one running', 'the earlier end is old news')
  waits.shift()!(); await quiet(); assert.deepEqual(pushed.slice(-2), ['one running', 'one idle'])
})

test('the Lead may not reopen what the person settled, nor spend another agent on work known to be wrong', async () => {
  const r = rig()
  await r.desk.person({ id: 'work-7', line: 'line-1', say: 'not-needed' })
  const refused = await r.desk.check({ id: 'work-7', line: 'line-1' })
  assert.match(refused.problem!, /settled this line themselves/); assert.deepEqual([r.ran, r.states()[0]], [[], 'waived'])
  await r.desk.check({ id: 'work-7', line: 'line-1', asked: true }); assert.deepEqual([r.ran, r.states()[0]], [['npm test'], 'shown'])
  const wrong = rig({ run: async () => ({ exit: 1, timedOut: false, tail: '' }) })
  await wrong.desk.check({ id: 'work-7', line: 'line-1' }); assert.equal(wrong.states()[0], 'failed')
  await wrong.desk.check({ id: 'work-7', line: 'line-3' }); assert.deepEqual(wrong.asked, []); assert.match(wrong.why('line-3')!, /not right yet/)
  await wrong.desk.check({ id: 'work-7', line: 'line-3', asked: true }); assert.equal(wrong.asked.length, 1, 'the person may ask all the same')
})

test('the person’s word is about the files they saw, however long it waits', async () => {
  let free!: () => void
  const r: ReturnType<typeof rig> = rig({ run: () => new Promise(resolve => { free = () => resolve({ exit: 0, timedOut: false, tail: '' }) }) })
  const checking = r.desk.check({ id: 'work-7', line: 'line-1', asked: true })
  await new Promise(resolve => setTimeout(resolve, 5))
  const word = r.desk.person({ id: 'work-7', line: 'line-4', say: 'checked' })
  await new Promise(resolve => setTimeout(resolve, 5)); r.version('bbbbbbb'); free(); await Promise.all([checking, word])
  const mark = r.card().proof!.lines[3]!.mark!
  assert.deepEqual(['version' in mark && mark.version, r.states()[3]], ['aaaaaaa', 'old'])
  // The page says which files it showed: they may have changed again before the press reached the desk.
  const shown = rig(); shown.version('ccccccc')
  await shown.desk.person({ id: 'work-7', line: 'line-4', say: 'checked', version: 'aaaaaaa' })
  assert.equal(shown.states()[3], 'old')
})

test('closed work keeps the files it ended on: a later word or try takes no other tick away', async () => {
  const r = rig()
  await r.desk.settle('work-7')
  r.set({ stage: 'done', group: 'done', closedAt: 9, outcome: 'done' } as Partial<LeadWorkCard>)
  const ended = () => r.card().proof!.lines.map(line => leadProofState(line, r.card().proof!.version))
  assert.deepEqual(ended(), ['shown', 'shown', 'opinion', 'missing'])
  r.version('bbbbbbb')
  await r.desk.person({ id: 'work-7', line: 'line-3', say: 'checked', version: 'aaaaaaa' }); await r.desk.person({ id: 'work-7', line: 'line-4', say: 'checked' })
  assert.deepEqual([r.card().proof!.version, ended()], ['aaaaaaa', ['shown', 'shown', 'person', 'person']])
  const again = await r.desk.check({ id: 'work-7', line: 'line-1', asked: true })
  assert.match(again.problem!, /closed and the project has moved on/)
  assert.deepEqual([r.ran.length, r.card().proof!.version, ended()[0]], [1, 'aaaaaaa', 'shown'])
  // The files move on while it is tried: the try counts for nothing, and neither does it cost what was shown.
  const late = rig({ run: async () => { late.version('ccccccc'); return { exit: 0, timedOut: false, tail: '' } } })
  await late.desk.person({ id: 'work-7', line: 'line-4', say: 'checked' }); late.set({ stage: 'done', group: 'done', closedAt: 9, outcome: 'done' } as Partial<LeadWorkCard>)
  await late.desk.check({ id: 'work-7', line: 'line-1', asked: true })
  assert.deepEqual([late.card().proof!.version, leadProofState(late.card().proof!.lines[3]!, 'aaaaaaa'), late.card().proof!.lines[0]!.mark], ['aaaaaaa', 'person', undefined])
  assert.match(late.why('line-1')!, /files changed while it was being checked/)
  // Nothing was ever found out about it: the first try still can.
  const never = rig(); never.set({ stage: 'done', group: 'done', closedAt: 9, outcome: 'done' } as Partial<LeadWorkCard>)
  await never.desk.check({ id: 'work-7', line: 'line-1', asked: true }); assert.equal(never.states()[0], 'shown')
})

test('a line tried again that showed nothing keeps its mark, and why beside it', async () => {
  let answer: { agent: string; text: string } | { problem: string } = { agent: 'Agent Two', text: 'line-3: yes, it is clear.' }
  const r = rig({ ask: async () => answer })
  await r.desk.check({ id: 'work-7', line: 'line-3', asked: true }); assert.equal(r.why('line-3'), undefined)
  answer = { problem: 'No other agent is signed in.' }
  await r.desk.check({ id: 'work-7', line: 'line-3', asked: true })
  assert.deepEqual([r.states()[2], r.why('line-3')], ['opinion', 'No other agent is signed in.'])
})

test('#2982: after a stop the desk still reads files and runs approved checks, and asks no other agent until somebody wants it', async () => {
  let stopped = true
  const r = rig({ mayAsk: () => !stopped })
  await r.desk.settle('work-7')
  assert.deepEqual([r.states(), r.ran, r.asked.length], [['shown', 'shown', 'missing', 'missing'], ['npm test'], 0], 'asking another agent spends, so it waits')
  assert.match(r.why('line-3')!, /stop/i, 'the line says why nobody was asked')
  await r.desk.check({ id: 'work-7', line: 'line-3', asked: true })
  assert.equal(r.asked.length, 1, 'the person may ask at any time')
  // The desk asks again by itself once the person is back, and what the stop held back was not counted as asked.
  stopped = false
  for (let n = 1; n < 5; n++) { r.version(`bbbbbb${n}`); await r.desk.settle('work-7') }
  assert.equal(r.asked.length, 4)
})
