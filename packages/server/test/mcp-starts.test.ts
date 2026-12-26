import assert from 'node:assert/strict'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'

import { parseClientMessage, ValidationError } from '@harnessdesk/protocol'

import { McpStarts, localDay, type McpStartsClock } from '../src/mcp-starts.js'
import { tempDir } from './scratch.js'

/**
 * How many starts assistants have left today: a count per local day; a failed
 * start refunded; a clock set back never resets the count. Whether one may
 * start at all is its own permission (`assistants.test.ts`).
 */
const day = (iso: string) => new Date(`${iso}T12:00:00`).getTime()
const clockAt = (start: number) => {
  let now = start
  const clock: McpStartsClock = { now: () => now, localDay }
  return { clock, set: (ms: number) => { now = ms } }
}
const fresh = (start = day('2026-11-11')) => {
  const path = join(tempDir('hd-mcp-starts-'), 'client-starts.json')
  const time = clockAt(start)
  return { path, time, starts: new McpStarts(path, time.clock) }
}

test('the default is twenty a day, together, and nothing is used until something starts', async () => {
  const { starts } = fresh()
  assert.deepEqual(await starts.view(), { version: 1, revision: 0, dailyStarts: 20, day: '2026-11-11', started: 0, remaining: 20 })
})

test('a person who never chose a number has the default, and a number they chose stays', async () => {
  const { path, time } = fresh()
  await writeFile(path, '{"version":1,"revision":0,"dailyStarts":5,"day":"2026-11-11","started":3}')
  assert.deepEqual(await new McpStarts(path, time.clock).view(), { version: 1, revision: 0, dailyStarts: 20, day: '2026-11-11', started: 3, remaining: 17 })
  await writeFile(path, '{"version":1,"revision":1,"dailyStarts":5,"day":"2026-11-11","started":3}')
  assert.equal((await new McpStarts(path, time.clock).view()).remaining, 2)
})

test('the daily number caps admissions, and is kept on disk for the next desk', async () => {
  const { starts, path, time } = fresh()
  await starts.set(0, 2)
  assert.equal((await starts.admit()).ok, true)
  assert.equal((await starts.admit()).ok, true)
  const third = await starts.admit()
  assert.equal(third.ok ? null : third.code, 'mcpDailyCap')
  assert.match(third.ok ? '' : third.detail, /Today's 2 starts from assistants are used\. They reset at midnight, and the person can change the number in HarnessDesk\./)
  const again = new McpStarts(path, time.clock)
  const view = await again.view()
  assert.deepEqual({ dailyStarts: view.dailyStarts, started: view.started, remaining: view.remaining, revision: view.revision },
    { dailyStarts: 2, started: 2, remaining: 0, revision: 1 })
  assert.equal(JSON.parse(await readFile(path, 'utf8')).version, 1)
})

test('a new local day starts the count again, and a clock set back does not', async () => {
  const { starts, time } = fresh(day('2026-11-11'))
  await starts.set(0, 1)
  assert.equal((await starts.admit()).ok, true)
  assert.equal((await starts.admit()).ok, false)
  time.set(day('2026-11-10'))
  const back = await starts.admit()
  assert.equal(back.ok ? null : back.code, 'mcpDailyCap', 'yesterday is not a new day')
  assert.equal((await starts.view()).day, '2026-11-11')
  time.set(day('2026-11-12'))
  assert.equal((await starts.view()).started, 0)
  assert.equal((await starts.admit()).ok, true)
  assert.equal((await starts.view()).day, '2026-11-12')
})

test('a refund gives a start back only on the day it was taken', async () => {
  const { starts, time } = fresh(day('2026-11-11'))
  await starts.set(0, 3)
  const first = await starts.admit()
  assert.ok(first.ok)
  await starts.refund(first.ticket)
  assert.equal((await starts.view()).started, 0)
  const second = await starts.admit()
  assert.ok(second.ok)
  time.set(day('2026-11-12'))
  assert.equal((await starts.admit()).ok, true)
  await starts.refund(second.ticket)
  assert.equal((await starts.view()).started, 1, "yesterday's ticket refunds nothing today")
})

test('a stale revision is refused and changes nothing', async () => {
  const { starts } = fresh()
  await starts.set(0, 5)
  await assert.rejects(starts.set(0, 9), (error: Error & { code?: string }) =>
    error.code === 'HD_MCP_STARTS_STALE' && /changed\. Read it again/.test(error.message))
  assert.equal((await starts.view()).dailyStarts, 5)
  await assert.rejects(starts.set(1, 51), /from 1 to 50/)
  await assert.rejects(starts.set(1, 0), /from 1 to 50/)
  // Lowering the number below what today used is allowed; the rest of the day is refused.
  assert.ok((await starts.admit()).ok); assert.ok((await starts.admit()).ok)
  const lowered = await starts.set(1, 1)
  assert.equal(lowered.remaining, 0)
  assert.equal((await starts.admit()).ok, false)
})

test('the wire refuses a daily number of 0 or 51 before it reaches the host', () => {
  for (const dailyStarts of [0, 51]) {
    assert.throws(() => parseClientMessage({ id: 1, method: 'app/mcpStarts/set', params: { revision: 0, dailyStarts } }), ValidationError)
  }
})

test('two admissions at the same moment, with one start left, admit exactly one', async () => {
  const { starts } = fresh()
  await starts.set(0, 1)
  const results = await Promise.all([starts.admit(), starts.admit(), starts.admit()])
  assert.equal(results.filter(one => one.ok).length, 1)
  assert.equal((await starts.view()).started, 1)
})

test('a file the desk cannot read gives no starts back today, is kept beside the new one, and the next day counts again', async () => {
  const { path, time } = fresh()
  for (const text of ['{"version":1,"revision":4,"dailyStarts":500,"day":"2026-11-11","started":0}', 'nonsense', '']) {
    time.set(day('2026-11-11'))
    await writeFile(path, text)
    const starts = new McpStarts(path, time.clock)
    assert.equal((await starts.view()).remaining, 0, text)
    assert.equal((await starts.admit()).ok, false, text)
    assert.equal(await readFile(`${path}.corrupt-${day('2026-11-11')}`, 'utf8'), text)
    // Said once: a desk opened again today, or tomorrow, reads what stands in its place.
    const again = new McpStarts(path, time.clock)
    assert.equal((await again.view()).remaining, 0, text)
    time.set(day('2026-11-12'))
    assert.equal((await again.view()).remaining, 20, 'the next day starts the count again')
    assert.equal((await new McpStarts(path, time.clock).view()).remaining, 20, 'and for a desk opened then')
    assert.deepEqual((await readdir(dirname(path))).filter(name => name.includes('.corrupt-')).length, 1)
  }
  // The person can let work start again today, by choosing a number.
  time.set(day('2026-11-11'))
  await writeFile(path, 'nonsense')
  const starts = new McpStarts(path, time.clock)
  await starts.set(0, 30)
  assert.equal((await starts.admit()).ok, true)
})

test("an earlier desk's switch in the file means nothing", async () => {
  const { path, time } = fresh()
  await writeFile(path, '{"version":1,"revision":4,"mayStart":true,"dailyStarts":7,"day":"2026-11-11","started":2}')
  assert.deepEqual(await new McpStarts(path, time.clock).view(), { version: 1, revision: 4, dailyStarts: 7, day: '2026-11-11', started: 2, remaining: 5 })
})

test("a newer desk's file is left as it is, and nothing starts, today or the day after", async () => {
  const { path, time } = fresh()
  const text = '{"version":2,"revision":4}'
  await writeFile(path, text)
  const starts = new McpStarts(path, time.clock)
  for (const today of ['2026-11-11', '2026-11-12']) {
    time.set(day(today))
    assert.equal((await starts.view()).remaining, 0, today)
    const refused = await starts.admit()
    assert.match(refused.ok ? '' : refused.detail, /A newer HarnessDesk counts/)
    await assert.rejects(starts.set(0, 30), /A newer HarnessDesk counts/)
  }
  assert.equal(await readFile(path, 'utf8'), text)
  assert.deepEqual(await readdir(dirname(path)), [basename(path)])
})
