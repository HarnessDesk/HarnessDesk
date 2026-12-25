import assert from 'node:assert/strict'
import test from 'node:test'
import { parseClientMessage } from '../src/wire-validators.js'
import { clientTierFor, SCREEN_LIMITS } from '../src/index.js'

/* Every bound of docs/phone-screen.md, at the bound and one step past it. */

const check = (method: string, params: unknown) => parseClientMessage({ id: 1, method, params })
const ok = (method: string, params: unknown) => assert.doesNotThrow(() => check(method, params), JSON.stringify(params).slice(0, 200))
const refused = (method: string, params: unknown) => assert.throws(() => check(method, params), Error, JSON.stringify(params).slice(0, 200))
const viewport = { width: 390, height: 844, pixelScale: 3, textScale: 1 }
const device = { id: 'phone:AAAAAAAAAAAAAAAAAAAAAA', label: 'Jane’s iPhone' }
const input = (...events: unknown[]) => ({ device, stream: 1, events })

test('the viewport is held to its sides and scales', () => {
  for (const [key, low, high, step] of [['width', 100, 4096, 1], ['height', 100, 4096, 1], ['pixelScale', 1, 4, 0.01], ['textScale', 0.5, 2, 0.01]] as const) {
    ok('screen/viewport', { device, stream: 1, viewport: { ...viewport, [key]: low } })
    ok('screen/viewport', { device, stream: 1, viewport: { ...viewport, [key]: high } })
    refused('screen/viewport', { device, stream: 1, viewport: { ...viewport, [key]: low - step } })
    refused('screen/viewport', { device, stream: 1, viewport: { ...viewport, [key]: high + step } })
    refused('screen/viewport', { device, stream: 1, viewport: { ...viewport, [key]: Number.NaN } })
  }
  refused('screen/viewport', { device, stream: 1, viewport: { ...viewport, depth: 1 } })
})

test('a zoomed region is a share of the window (0–1), each side at least the smallest, and nothing else', () => {
  const region = { x: 0.1, y: 0.02, width: 0.3, height: 0.3 }
  ok('screen/viewport', { device, stream: 1, viewport, region })
  ok('screen/viewport', { device, stream: 1, viewport, region: { x: 0, y: 1, width: SCREEN_LIMITS.regionMin, height: 1 } })
  for (const bad of [{ ...region, x: -0.01 }, { ...region, x: 1.01 }, { ...region, width: SCREEN_LIMITS.regionMin / 2 }, { ...region, height: 1.01 }, { ...region, width: 145 },
    { ...region, y: Number.NaN }, { x: 0, y: 0, width: 100 }, { ...region, scale: 2 }, 'all'])
    refused('screen/viewport', { device, stream: 1, viewport, region: bad })
})

test('a viewport may ask for the window in front, with true and nothing else', () => {
  ok('screen/viewport', { device, stream: 1, viewport, raise: true })
  for (const raise of [false, 1, 'true']) refused('screen/viewport', { device, stream: 1, viewport, raise })
})

test('stream ids and sequence numbers are u32, and stats carry a bounded decode time', () => {
  for (const stream of [1, SCREEN_LIMITS.u32]) ok('screen/keyframe', { device, stream })
  for (const stream of [0, SCREEN_LIMITS.u32 + 1, 1.5, '1', -1]) refused('screen/keyframe', { device, stream })
  for (const seq of [0, SCREEN_LIMITS.u32]) ok('screen/stats', { device, stream: 1, seq })
  for (const seq of [-1, SCREEN_LIMITS.u32 + 1, 0.5]) refused('screen/stats', { device, stream: 1, seq })
  ok('screen/stats', { device, stream: 1, seq: 1, decodeMs: 60_000 })
  refused('screen/stats', { device, stream: 1, seq: 1, decodeMs: 60_001 })
  ok('screen/stop', { device })
  ok('screen/stop', {})
  ok('screen/stop', { device, stream: 4 })
})

test('input: at most 64 events a call, each held to its own bounds', () => {
  const tap = { k: 'click', x: 0.5, y: 0.5, button: 'left', count: 1 }
  ok('screen/input', input(...Array(SCREEN_LIMITS.eventsPerCall).fill(tap)))
  refused('screen/input', input(...Array(SCREEN_LIMITS.eventsPerCall + 1).fill(tap)))
  refused('screen/input', input())
  for (const x of [0, 1]) ok('screen/input', input({ ...tap, x, y: x }))
  for (const x of [-0.001, 1.001, Number.POSITIVE_INFINITY]) refused('screen/input', input({ ...tap, x }))
  for (const count of [1, 2, 3]) ok('screen/input', input({ ...tap, count }))
  for (const count of [0, 4, 1.5]) refused('screen/input', input({ ...tap, count }))
  refused('screen/input', input({ ...tap, button: 'middle' }))
  for (const phase of ['down', 'move', 'up']) ok('screen/input', input({ k: 'pointer', phase, x: 0, y: 1, button: 'right' }))
  refused('screen/input', input({ k: 'pointer', phase: 'hover', x: 0, y: 1, button: 'left' }))
  for (const d of [SCREEN_LIMITS.scroll, -SCREEN_LIMITS.scroll]) ok('screen/input', input({ k: 'scroll', x: 0.5, y: 0.5, dx: d, dy: d }))
  for (const d of [SCREEN_LIMITS.scroll + 1, -SCREEN_LIMITS.scroll - 1]) refused('screen/input', input({ k: 'scroll', x: 0.5, y: 0.5, dx: 0, dy: d }))
  refused('screen/input', input({ k: 'drag', x: 0, y: 0 }))
  refused('screen/input', input({ ...tap, extra: true }))
})

test('text is 1 to 4,096 UTF-8 bytes and a key name 1 to 32 bytes with at most four modifiers', () => {
  ok('screen/input', input({ k: 'text', text: 'x'.repeat(SCREEN_LIMITS.textBytes) }))
  refused('screen/input', input({ k: 'text', text: 'x'.repeat(SCREEN_LIMITS.textBytes + 1) }))
  ok('screen/input', input({ k: 'text', text: '€'.repeat(1365) }))
  refused('screen/input', input({ k: 'text', text: '€'.repeat(1366) }))
  refused('screen/input', input({ k: 'text', text: '' }))
  ok('screen/input', input({ k: 'key', key: 'k'.repeat(SCREEN_LIMITS.keyBytes), modifiers: ['command', 'option', 'control', 'shift'] }))
  refused('screen/input', input({ k: 'key', key: 'k'.repeat(SCREEN_LIMITS.keyBytes + 1), modifiers: [] }))
  refused('screen/input', input({ k: 'key', key: '', modifiers: [] }))
  refused('screen/input', input({ k: 'key', key: 'a', modifiers: ['command', 'option', 'control', 'shift', 'command'] }))
  refused('screen/input', input({ k: 'key', key: 'a', modifiers: ['fn'] }))
})

test('a refusal never repeats the text that was sent', () => {
  const secret = 'hunter2-one-time-604193' // hd-secrets-ok: a made-up value the refusal must not echo
  try { check('screen/input', input({ k: 'text', text: secret + 'x'.repeat(SCREEN_LIMITS.textBytes) })); assert.fail('accepted') } catch (error) {
    assert.equal(String((error as Error).message).includes('hunter2'), false)
  }
  try { check('screen/start', { device, viewport, open: { url: `https://example.com/${secret} space` } }); assert.fail('accepted') } catch (error) {
    assert.equal(String((error as Error).message).includes('hunter2'), false)
  }
})

test('a start names exactly one of a window and an open target', () => {
  ok('screen/start', { device, viewport, window: 11 })
  ok('screen/start', { device, viewport, window: 11, takeOver: true })
  ok('screen/start', { device, viewport, open: { bundleId: 'com.apple.Safari' } })
  ok('screen/start', { device, viewport, open: { url: 'https://example.com/sign-in' } })
  ok('screen/start', { device, viewport, open: { bundleId: 'com.apple.Safari', url: 'http://example.com' } })
  refused('screen/start', { device, viewport })
  refused('screen/start', { device, viewport, window: 11, open: { bundleId: 'com.apple.Safari' } })
  refused('screen/start', { device, viewport, open: {} })
  refused('screen/start', { device, window: 11 })
  refused('screen/start', { device, viewport, window: 0 })
})

test('an open target: a bundle id of 1 to 255 letters, digits, dots and hyphens, and an http or https link of at most 2,048 bytes', () => {
  const open = (target: Record<string, unknown>) => ({ device, viewport, open: target })
  ok('screen/start', open({ bundleId: 'a'.repeat(SCREEN_LIMITS.bundleIdChars) }))
  ok('screen/start', open({ bundleId: 'Example-App' }))
  refused('screen/start', open({ bundleId: 'a'.repeat(SCREEN_LIMITS.bundleIdChars + 1) }))
  for (const bundleId of ['', 'com.example.App;open', 'com.example/App', 'com example', 'com.exämple']) refused('screen/start', open({ bundleId }))
  const base = 'https://example.com/'
  ok('screen/start', open({ url: base + 'a'.repeat(SCREEN_LIMITS.urlBytes - base.length) }))
  refused('screen/start', open({ url: base + 'a'.repeat(SCREEN_LIMITS.urlBytes - base.length + 1) }))
  ok('screen/start', open({ url: 'HTTPS://EXAMPLE.COM' }))
  for (const url of ['ftp://example.com', 'javascript:alert(1)', 'file:///etc/hosts', 'https://', 'https://exa mple.com', 'https://example.com/\u0000', 'https://example.com/\u0085', 'example.com', 'x-apple.systempreferences:com.apple.preference.security', ''])
    refused('screen/start', open({ url }))
})

test('the switch and Use apps are the window’s, and a tier is one of the four', () => {
  ok('screen/settings/update', { enabled: true })
  refused('screen/settings/update', { enabled: 'yes' })
  ok('phone/device/update', { device: 'AAAAAAAAAAAAAAAAAAAAAA', tiers: ['read', 'screen'] })
  ok('phone/device/update', { device: 'AAAAAAAAAAAAAAAAAAAAAA', tiers: [] })
  refused('phone/device/update', { device: 'AAAAAAAAAAAAAAAAAAAAAA', tiers: ['admin'] })
  refused('phone/device/update', { device: 'A'.repeat(65), tiers: ['read'] })
  // One change a call: a phone's list, one switch of a browser's, or its older words agreed to again.
  const device = 'AAAAAAAAAAAAAAAAAAAAAA'
  ok('phone/device/update', { device, turn: { tier: 'run', on: true } })
  ok('phone/device/update', { device, turn: { tier: 'answer', on: false } })
  ok('phone/device/update', { device, agree: true })
  for (const change of [{}, { agree: false }, { turn: { tier: 'read', on: false } }, { turn: { tier: 'screen', on: true } }, { turn: { tier: 'run' } }, { tiers: ['read'], agree: true }, { turn: { tier: 'run', on: true }, agree: true }])
    refused('phone/device/update', { device, ...change })
  for (const method of ['screen/state', 'screen/start', 'screen/settings/update', 'phone/device/update']) assert.equal(clientTierFor(method), null, method)
})

test('a phone call carries no field the contract does not name', () => {
  refused('screen/state', { device, extra: 1 })
  refused('screen/windows', { device, icons: true, all: true })
  refused('screen/apps', { device, hidden: true })
  ok('screen/icons', { device, bundleIds: ['com.apple.calculator', 'com.apple.TextEdit'] })
  refused('screen/icons', { device })
  refused('screen/icons', { device, bundleIds: [] })
  refused('screen/icons', { device, bundleIds: ['has space'] })
  refused('screen/icons', { device, bundleIds: Array.from({ length: 65 }, (_, i) => `com.example.app${i}`) })
  refused('screen/icons', { device, bundleIds: ['com.apple.calculator'], size: 128 })
  ok('screen/windows', { device, icons: true })
  ok('screen/state', {})
})
