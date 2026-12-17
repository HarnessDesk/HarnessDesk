import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EvidenceStore } from '../src/evidence/store.js'
import { FindingsPlane } from '../src/findings/plane.js'
import { validPlay } from '../src/findings/play.js'
import { tempDir } from './scratch.js'

test('comparison sheets label both pictures and outline the changed pixels on the right only', async () => {
  const { encode, decode, sheet } = await import('../src/picture-sheet.js')
  const before = { width: 100, height: 60, data: Buffer.alloc(24000, 255) }
  const after = { ...before, data: Buffer.from(before.data) }
  for (let y = 10; y < 20; y++) for (let x = 12; x < 22; x++) after.data[(y * 100 + x) * 4] = 0
  after.data[0] = 252
  const result = sheet([encode(before), encode(after)], ['Before', 'After'], true)
  assert.equal(result.changedShare, 1 / 60)
  assert.deepEqual(result.boxes, [{ x: 12, y: 10, width: 10, height: 10 }])
  const out = decode(result.png)
  assert.deepEqual([out.width, out.height], [200, 88])
  assert.ok(out.data.subarray(60 * 800).includes(32))
  assert.notDeepEqual(out.data.subarray(70 * 800, 70 * 800 + 400), out.data.subarray(70 * 800 + 400, 71 * 800))
  assert.equal(out.data[(10 * 200 + 12) * 4 + 1], 255)
  assert.ok(out.data[(10 * 200 + 112) * 4 + 1]! < 100)
})

test('play reports attach across seats, split, score each tester once per fault and send only real reports to the board', async () => {
  const store = new EvidenceStore(tempDir('hd-play-'))
  const cards: string[] = []
  let now = 2000
  const plane = new FindingsPlane({ store, projectOf: async () => '/repo', now: () => now,
    flows: { run: () => ({ id: 'run', goal: 'goal', faults: ['Door stuck'], startedAt: 1000, testers: ['Ada', 'Ben', 'Cam'] }) },
    addPlayCard: (_: string, title: string) => cards.push(title),
  } as never)
  const data = { title: 'Door never opens', where: 'Lobby', steps: 'Press the red button', pictures: [],
    confidence: 'sure' as const, consoleErrors: ['Error'], commit: 'a'.repeat(40), turn: 'turn' }
  const raise = (tester: string, title: string) => plane.raisePlay('/repo', 'run', { ...data, tester, title,
    confidence: tester === 'Ben' ? 'unsure' : 'sure' })
  const first = await raise('Ada', data.title)
  const event = { id: first.id, run: 'run', report: first }
  assert.ok(validPlay(event))
  assert.equal(validPlay({ ...event, report: { ...first, pictures: ['after'] } }), false)
  now = 3000
  const second = await raise('Ben', 'The door never opens')
  const read = () => plane.playRun('run')
  const decide = (finding: string, state: 'real' | 'not real' | 'intended' | 'split' | 'card', fault?: number) =>
    plane.decidePlay({ goal: 'goal', run: 'run', finding, state, fault })
  assert.equal((await read()).findings.length, 1)
  assert.equal((await read()).findings[0]?.alsoSeenBy[0]?.id, second.id)
  await assert.rejects(decide(first.id, 'card'))
  await decide(first.id, 'real', 0)
  assert.deepEqual((await read()).trust[1], { tester: 'Ben', found: 1, sure: 0, unsure: 1, falseReports: 0, firstMs: 2000 })
  await decide(second.id, 'split')
  await decide(second.id, 'not real')
  await decide(first.id, 'card')
  await decide(first.id, 'card')
  assert.deepEqual(cards, [data.title])
  assert.equal((await read()).findings.length, 2)
  assert.deepEqual((await read()).trust, [
    { tester: 'Ada', found: 1, sure: 1, unsure: 0, falseReports: 0, firstMs: 1000 },
    { tester: 'Ben', found: 0, sure: 0, unsure: 1, falseReports: 1, firstMs: 2000 },
    { tester: 'Cam', found: 0, sure: 0, unsure: 0, falseReports: 0, firstMs: null },
  ])
  await decide(second.id, 'intended')
  assert.equal((await read()).trust[1]?.falseReports, 0)
})

test('a declared fault survives a restart with its matched play report and board card, outside publication', async t => {
  const { findingsRig, FIX_AND_REVIEW, SHA1 } = await import('./fixtures/findings-rig.js')
  const flow = FIX_AND_REVIEW.replace('roles:', 'inputs:\n  plantedFaults: { label: "Known faults", default: "Door stuck" }\nroles:')
  const f = await findingsRig(t, { flow })
  const plane = new FindingsPlane({ ...f.port, addPlayCard: (goal, title, detail) => f.rig.team.addIntentAsUser(goal, { title, detail }).id })
  const report = await plane.raisePlay('/repo', f.run, { tester: 'seat-1', title: 'Door stuck', where: 'Lobby',
    steps: 'Open the door', confidence: 'sure', pictures: [], consoleErrors: [], commit: SHA1, turn: 'turn-1' })
  const target = { goal: f.goal, run: f.run, finding: report.id }
  await plane.decidePlay({ ...target, state: 'real', fault: 0 })
  await plane.decidePlay({ ...target, state: 'card' })
  assert.equal(f.rig.board(f.goal).intents.at(-1)?.title, 'Door stuck')
  await f.restart()
  const view = await f.plane.runView(f.run)
  assert.deepEqual(view.play?.faults, ['Door stuck'])
  assert.equal(view.play?.trust.find(one => one.tester === 'seat-1')?.found, 1)
  assert.ok(view.play?.findings[0]?.card)
  assert.equal((await f.plane.ledgerOf('/repo')).views.length, 0)
})
