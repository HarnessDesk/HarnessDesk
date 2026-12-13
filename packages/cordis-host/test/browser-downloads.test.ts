import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { HeldDownloads, downloadName } from '../src/browser-downloads.js'

/*
 * A separate window's downloads: the browser saves each file aside under its
 * id, and it lands in Downloads only on the person's word.
 */

const GUID = '8332e912-f4e4-450e-a4bc-7ad91c513cba'
const OTHER = '1f0c5b2e-2d6f-4d55-9a54-0d9a7a1f3c11'

const rig = (t: TestContext, ask: (url: string, signal: AbortSignal) => Promise<boolean> | null) => {
  const base = mkdtempSync(join(tmpdir(), 'hd-held-downloads-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const staging = join(base, 'staging')
  const downloads = join(base, 'Downloads')
  mkdirSync(staging)
  const cancelled: string[] = []
  const signals: AbortSignal[] = []
  const held = new HeldDownloads({
    staging,
    downloads,
    ask: (url, signal) => {
      signals.push(signal)
      return ask(url, signal)
    },
    cancel: async (guid) => {
      cancelled.push(guid)
    },
  })
  /** The browser starting a download and writing its bytes aside. */
  const begin = (guid: string, name: string, body = 'a,b\n1,2\n') => {
    held.event('Browser.downloadWillBegin', { guid, url: 'https://example.com/report', suggestedFilename: name })
    writeFileSync(join(staging, guid), body)
  }
  const finish = (guid: string, state: 'completed' | 'canceled' = 'completed') =>
    held.event('Browser.downloadProgress', { guid, state, receivedBytes: 8, totalBytes: 8 })
  const landed = () => (existsSync(downloads) ? readdirSync(downloads).sort() : [])
  return { held, staging, downloads, cancelled, signals, begin, finish, landed }
}

/** An answer the test gives when it chooses. */
const deferred = () => {
  let settle!: (value: boolean) => void
  const promise = new Promise<boolean>((resolve) => { settle = resolve })
  return { promise, settle }
}

test('a download nobody is asked about lands in Downloads under its own name when it finishes', async (t) => {
  const { held, staging, downloads, begin, finish, landed } = rig(t, () => null)
  begin(GUID, 'report.csv')
  assert.deepEqual(landed(), [], 'nothing lands before the browser has finished')
  finish(GUID)
  await held.settled()
  assert.deepEqual(landed(), ['report.csv'])
  assert.equal(readFileSync(join(downloads, 'report.csv'), 'utf8'), 'a,b\n1,2\n')
  assert.deepEqual(readdirSync(staging), [], 'nothing is left aside')
})

test('a download asked about stays aside until the person allows it, and a second copy is numbered', async (t) => {
  const answer = deferred()
  const { held, staging, downloads, cancelled, begin, finish, landed } = rig(t, () => answer.promise)
  writeFileSync((mkdirSync(downloads, { recursive: true }), join(downloads, 'report.csv')), 'older')
  begin(GUID, 'report.csv')
  finish(GUID)
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.deepEqual(landed(), ['report.csv'], 'the finished file waits for the answer')
  assert.deepEqual(readdirSync(staging), [GUID])
  answer.settle(true)
  await held.settled()
  assert.deepEqual(landed(), ['report (1).csv', 'report.csv'])
  assert.equal(readFileSync(join(downloads, 'report.csv'), 'utf8'), 'older', 'the first is never replaced')
  assert.deepEqual(cancelled, [])
})

test('a refused download is stopped and its file removed, never reaching Downloads', async (t) => {
  const answer = deferred()
  const { held, staging, cancelled, begin, finish, landed } = rig(t, () => answer.promise)
  begin(GUID, 'report.csv')
  answer.settle(false)
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(cancelled, [GUID], 'a refusal stops it while it is still on its way')
  // A small file may finish before the stop reaches it; it is removed all the same.
  finish(GUID)
  await held.settled()
  assert.deepEqual(landed(), [])
  assert.deepEqual(readdirSync(staging), [])
})

test('a download that goes away withdraws its question, and closing the browser keeps nothing held', async (t) => {
  const { held, staging, signals, begin, finish, landed } = rig(t, () => new Promise<boolean>(() => undefined))
  begin(GUID, 'report.csv')
  finish(GUID, 'canceled')
  assert.equal(signals[0]?.aborted, true, 'the question is withdrawn')
  assert.deepEqual(readdirSync(staging), [])
  // One finished and one still on its way, both unanswered when the browser goes.
  begin(OTHER, 'notes.txt')
  begin(GUID.replace('8', '9'), 'more.txt')
  finish(OTHER)
  held.dispose()
  await held.settled()
  assert.equal(signals.every((signal) => signal.aborted), true)
  assert.deepEqual(readdirSync(staging), [])
  assert.deepEqual(landed(), [])
})

test("a download's name is a name, and its id is never a path", async (t) => {
  assert.equal(downloadName('../../evil.sh'), 'evil.sh')
  assert.equal(downloadName('..\\..\\evil.bat'), 'evil.bat')
  assert.equal(downloadName('.hidden'), 'hidden')
  assert.equal(downloadName('re\u0000port\n.csv'), 'report.csv')
  assert.equal(downloadName(''), 'download')
  assert.equal(downloadName(undefined), 'download')
  const { held, staging, begin, finish, landed } = rig(t, () => null)
  held.event('Browser.downloadWillBegin', { guid: '../escape', url: 'https://example.com/', suggestedFilename: 'x' })
  held.event('Browser.downloadProgress', { guid: '../escape', state: 'completed' })
  await held.settled()
  assert.deepEqual(landed(), [])
  begin(GUID, '../../evil.sh')
  finish(GUID)
  await held.settled()
  assert.deepEqual(landed(), ['evil.sh'])
  assert.deepEqual(readdirSync(staging), [])
})
