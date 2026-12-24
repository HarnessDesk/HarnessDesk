// Native proof of a plugin's own screen, in a real Chromium.
//
// Starts Electron on script/fixtures/app-sandbox/child.mjs with an owned,
// throwaway profile, and holds what the pages found: no Node, no desk API,
// no network, no other plugin's files, no dialogs, no inline script; a call
// reaches its own plugin and an event reaches its own page only; a plugin
// with no screen grant gets no page; a page on an unsealed session is
// refused; WebRTC is held to the proxy before a page's first navigation; a
// page that sends too large a message or too many is closed, by closing its
// web view, not by stopping its renderer; a very large message costs the
// desk's main process nothing, because a gate process reads the page's
// port; the desk's offline state and its dark look arrive; a page shows its
// plugin's artifact by reference; and it asks to run a command only after a
// press a person made, never one it made up.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import electron from 'electron'

const profile = await mkdtemp(join(tmpdir(), 'hd-app-proof-'))
const fixture = fileURLToPath(new URL('./fixtures/app-sandbox/child.mjs', import.meta.url))

const run = () => new Promise((resolve, reject) => {
  const child = spawn(electron, [...(process.platform === 'linux' ? ['--no-sandbox'] : []), fixture], {
    env: {
      HOME: profile, TMPDIR: profile, PATH: process.env.PATH ?? '/usr/bin:/bin', LANG: 'C.UTF-8',
      HD_APP_PROFILE: profile,
      ...(process.env.DISPLAY ? { DISPLAY: process.env.DISPLAY } : {}),
      ...(process.env.XAUTHORITY ? { XAUTHORITY: process.env.XAUTHORITY } : {}),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let out = ''
  child.stdout.on('data', chunk => { out += chunk })
  child.stderr.pipe(process.stderr, { end: false })
  const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('the proof timed out')) }, 90_000)
  child.once('error', reject)
  child.once('close', (code) => {
    clearTimeout(timer)
    const line = out.split('\n').find(text => text.startsWith('HD_APP_PROOF '))
    if (code !== 0 || !line) reject(new Error(`the proof exited ${code}\n${out}`))
    else resolve(JSON.parse(line.slice('HD_APP_PROOF '.length)))
  })
})

try {
  const facts = await run()
  const { studio, studioOnline, other, otherFirst, plain, offline, refused, notes, hits, connections, datagrams, loud, chatty, studioAfter, stalls, firstNavigation, crashed, siblingAfter, run: ran, look } = facts
  for (const page of [studio, otherFirst]) {
    assert.equal(page.error, undefined, page.error)
    assert.equal(page.require, 'undefined', 'no Node')
    assert.equal(page.process, 'undefined', 'no Node')
    assert.equal(page.desk, 'undefined', "no desk API")
    assert.deepEqual(page.bridgeKeys, ['connect'], 'the bridge is one function')
    assert.equal(page.inline, 'blocked', 'no inline script')
    assert.equal(page.eval, 'blocked', 'no eval')
    assert.equal(page.opener, 'blocked', 'no windows')
    assert.equal(page.isTop, true, 'the page is its own top frame, with no way to the desk page')
    assert.equal(page.alertReturnedAtOnce, true, 'no dialogs')
    for (const way of ['fetchLoopback', 'fetchOther', 'imageOther', 'image', 'socket', 'stylesheet', 'storageOther']) assert.equal(page[way], 'blocked', way)
    assert.equal(page.fetchOwn, 'reached', 'its own files load')
    assert.equal(page.worker, 'blocked', 'no workers from blobs')
    assert.equal(page.connectAgain, true)
    assert.match(page.missing, /does not answer "missing"/)
  }
  assert.deepEqual(hits, [], 'nothing a page did reached the network')
  assert.deepEqual(connections, [], 'no preconnect, ping or WebRTC socket reached a loopback listener')
  assert.deepEqual(datagrams, [], 'no WebRTC packet reached a loopback listener')
  assert.deepEqual(studio.reply, { pong: { from: 'studio' }, by: 'studio' }, "studio's page reached studio's plugin")
  assert.deepEqual(otherFirst.reply, { pong: { from: 'other' }, by: 'other' })
  assert.deepEqual(studio.heard, [{ from: 'plugin' }], "studio's page heard its plugin's event")
  assert.deepEqual(other.heard, [], "the other page heard nothing of studio's plugin")
  assert.equal(studio.artifact.width, 2, 'the page drew its artifact')
  assert.deepEqual([studio.artifact.status, studio.artifact.text], [206, 'svg'])
  assert.match(studio.artifact.range, /^bytes 1-3\/\d+$/)
  assert.equal(studio.artifactMissing, 404)
  assert.equal(ran.madeUp.asks, 0, "a click the page made up asks nothing")
  assert.equal(ran.madeUp.runs[0].trusted, false)
  assert.match(ran.madeUp.runs[0].error, /only just after you press something/)
  assert.deepEqual({ ...ran.asked, guestId: 0 }, { guestId: 0, pluginId: 'studio', id: 1, name: 'publish', argument: 'launch cut', state: 'run' })
  assert.deepEqual(ran.pressed[1], { trusted: true, ran: true }, 'a press asks, and the page hears it ran')
  assert.equal(ran.asks, 1, 'one press asks once')
  assert.equal(look.colorScheme, 'dark')
  assert.equal(studioOnline, false, 'the page heard the desk go offline')
  assert.equal(offline, true)
  assert.equal(refused.length, 2, 'a page on an unsealed session, and one plugin\'s origin on another\'s partition, are refused before they exist')
  assert.match(refused[0], /^harnessdesk-app-studio harnessdesk-app:\/\/studio\//)
  assert.match(refused[1], /^harnessdesk-app-studio harnessdesk-app:\/\/other\//)
  assert.match(plain, /It has no screen of its own\./)
  assert.ok(notes.some(note => note.pluginId === 'studio' && note.state === 'ready'), 'the desk heard the page was ready')
  assert.ok(!notes.some(note => note.pluginId === 'plain'), 'the plain plugin never connected')
  assert.equal(notes.filter(note => note.pluginId === 'studio' && note.state === 'ready').length, 1, 'ready is told once')
  assert.equal(loud.cause, 'too-large', 'a message over 1 MB closed its page')
  assert.equal(chatty.cause, 'flood', 'a flood of messages closed its page')
  assert.ok(!notes.some(note => note.pluginId === 'loud' && note.state === 'ready'), 'nothing the loud page sent reached the desk')
  assert.equal(notes.filter(note => note.pluginId === 'chatty' && note.state === 'ready').length, 1, 'two thousand readies are told once, then close the page')
  assert.ok(!notes.some(note => note.state === 'page-gone' && (note.pluginId === 'chatty' || note.pluginId === 'loud')), 'a page the desk closed is told as closed, not as having failed')
  assert.deepEqual(studioAfter, { pong: { from: 'after' }, by: 'studio' }, "another plugin's page is untouched")
  assert.deepEqual(crashed, [], 'a page the desk closed went when it was closed; no renderer was stopped')
  assert.equal(siblingAfter.standing, true, "another page of a plugin whose pages were closed is still standing")
  assert.deepEqual(siblingAfter.answer, { pong: { from: 'sibling' }, by: 'huge' }, 'and still reaches its plugin')
  process.stderr.write(`app sandbox: the closed pages ${siblingAfter.sharedRenderer ? 'shared' : 'did not share'} a renderer with the page left open\n`)
  assert.ok(firstNavigation.length >= 7, 'every app page was seen starting')
  for (const { url, atCreation, webrtc } of firstNavigation) {
    assert.equal(atCreation, 'disable_non_proxied_udp', `WebRTC was held to the proxy as ${url}'s contents were made`)
    assert.equal(webrtc, 'disable_non_proxied_udp', `and still as it started loading`)
  }
  assert.deepEqual(stalls.map(({ spec, cause }) => ({ spec, cause })), [{ spec: 'mb=256', cause: 'too-large' }, { spec: 'kind=objects&mb=4', cause: 'not-text' }])
  for (const { spec, worstMs } of stalls) assert.ok(worstMs < 100, `the desk's main process stalled ${worstMs} ms while a page sent ${spec}`)
  const stalled = Math.max(...stalls.map(stall => stall.worstMs))
  console.log(`App sandbox: no Node, no desk, no network, no other plugin, one line to its own plugin, closed when it floods it; a 256 MB message or four million objects stalled the desk ${stalled} ms at most — passed.`)
} finally {
  await rm(profile, { recursive: true, force: true })
}
