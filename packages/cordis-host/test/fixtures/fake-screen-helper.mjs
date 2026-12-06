#!/usr/bin/env node
/*
 * A scripted stand-in for `hd-mac-control --stream` (docs/phone-screen.md, "The helper's stream mode"). It speaks the
 * real framing — NDJSON in, `u32be length · u8 type · payload` records out — with opaque bytes for video, so the host
 * and its tests run without macOS, grants or a real app.
 *
 * Configuration, all optional:
 *   FAKE_SCREEN          JSON: { windows, apps, defaultBrowser, frameBytes, frameMs, startError, openDelayMs, stopDelayMs }
 *   FAKE_SCREEN_DIR      a directory where every restore is appended to restores.ndjson, and every command's op to ops.ndjson
 *
 * A test-only op, `simulate`, makes the "desktop" do things a real one does by itself:
 *   {follow: id}  another window of the app becomes key   {close: id}  a window closes
 *   {resize: {width, height}}                              {locked: true}  the screen locks
 *   {error: code}  the stream cannot continue              {crash: true}  exit at once, restoring nothing
 *   {garbage: true}  write a record the host cannot accept
 * and `inspect` answers with what it holds: credit, rate, inputs, current window, fits.
 */
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'

const config = process.env.FAKE_SCREEN ? JSON.parse(process.env.FAKE_SCREEN) : {}
const dir = process.env.FAKE_SCREEN_DIR
const note = (file, value) => { if (dir) appendFileSync(join(dir, file), `${JSON.stringify(value)}\n`) }

const windows = config.windows ?? [
  { id: 11, pid: 501, app: 'TextEdit', bundleId: 'com.apple.TextEdit', title: 'Notes.txt', size: { width: 900, height: 700 }, frontmost: true, fullScreen: false },
  { id: 12, pid: 502, app: 'Safari', bundleId: 'com.apple.Safari', title: 'Start Page', size: { width: 1200, height: 800 }, frontmost: false, fullScreen: false },
  { id: 13, pid: 503, app: 'Keychain Access', bundleId: 'com.apple.keychainaccess', title: 'Keychains', size: { width: 800, height: 600 }, frontmost: false, fullScreen: false },
  { id: 14, pid: 504, app: 'HarnessDesk', bundleId: 'app.harnessdesk.desktop', title: 'HarnessDesk', size: { width: 1200, height: 800 }, frontmost: false, fullScreen: false },
]
const apps = config.apps ?? [
  { bundleId: 'com.apple.Safari', name: 'Safari', running: true },
  { bundleId: 'com.apple.keychainaccess', name: 'Keychain Access', running: true },
  { bundleId: 'com.apple.TextEdit', name: 'TextEdit', running: false },
  { bundleId: 'com.example.NoWindow', name: 'No Window', running: false },
]
const defaultBrowser = config.defaultBrowser ?? 'com.apple.Safari'
const frameBytes = config.frameBytes ?? 512
const frameMs = config.frameMs ?? 4

let stream = null
let credit = 0
let rate = null
let seq = 0
let keyframe = true
let nextWindow = 100
const inputs = []
/** pid:window → {pid, window, before, after}, in fit order. */
const fits = new Map()
/** Windows shown in this session, most recent last. */
const shown = []

const write = (type, payload) => {
  const record = Buffer.alloc(5 + payload.length)
  record.writeUInt32BE(1 + payload.length, 0)
  record[4] = type
  payload.copy(record, 5)
  process.stdout.write(record)
}
const json = value => write(1, Buffer.from(JSON.stringify(value), 'utf8'))
const reply = (id, value) => json({ id, ok: true, ...value })
const refuse = (id, code, message) => json({ id, ok: false, code, message })
const frame = (w, h) => ({ x: 40, y: 60, width: w, height: h })
const fitSize = viewport => ({ width: Math.round(viewport.width / viewport.textScale), height: Math.round(viewport.height / viewport.textScale) })
const pixelsOf = (size, viewport) => ({ width: Math.min(size.width * 2, viewport.width * viewport.pixelScale), height: Math.min(size.height * 2, viewport.height * viewport.pixelScale) })
const windowView = w => ({ id: w.id, app: w.app, bundleId: w.bundleId, title: w.title, size: w.size, frontmost: w.frontmost, fullScreen: w.fullScreen })

const fit = (w, viewport) => {
  if (w.fullScreen) return false
  const key = `${w.pid}:${w.id}`
  const before = fits.get(key)?.before ?? frame(w.size.width, w.size.height)
  const size = fitSize(viewport)
  const entry = { pid: w.pid, window: w.id, before, after: frame(size.width, size.height) }
  fits.delete(key)
  fits.set(key, entry)
  json({ event: 'fit', ...entry })
  w.size = size
  return true
}

const show = w => {
  const at = shown.indexOf(w)
  if (at >= 0) shown.splice(at, 1)
  shown.push(w)
  stream.window = w
  keyframe = true
  pump()
}

const restoreAll = () => {
  const list = [...fits.values()].reverse()
  if (list.length) note('restores.ndjson', { from: 'session', fits: list })
  fits.clear()
  return list.length > 0
}

let pumping = null
const pump = () => {
  if (pumping || !stream || credit <= 0) return
  pumping = setTimeout(() => {
    pumping = null
    if (!stream || credit <= 0) return
    credit -= 1
    seq += 1
    const head = Buffer.alloc(20)
    head[0] = 1; head[1] = 1; head[2] = keyframe ? 1 : 0; head[3] = 0
    head.writeUInt32BE(seq, 4)
    head.writeBigUInt64BE(BigInt(seq) * 33_333n, 8)
    head.writeUInt16BE(stream.pixels.width, 16)
    head.writeUInt16BE(stream.pixels.height, 18)
    keyframe = false
    write(2, Buffer.concat([head, Buffer.alloc(frameBytes, seq & 0xff)]))
    pump()
  }, frameMs)
}

const start = async (id, command) => {
  if (config.startError) return refuse(id, config.startError.code, config.startError.message)
  let w
  if (command.open) {
    const target = command.open.bundleId ?? defaultBrowser
    const app = apps.find(a => a.bundleId === target) ?? windows.find(x => x.bundleId === target)
    if (!app) return refuse(id, 'appNotFound', 'That app is not installed on this computer.')
    if (/keychain|harnessdesk|passwords|systempreferences/i.test(target)) return refuse(id, 'appNotAllowed', 'That app can never be used from a phone.')
    if (target === 'com.example.NoWindow') return refuse(id, 'noWindow', 'The app opened no window.')
    if (config.openDelayMs) await new Promise(resolve => setTimeout(resolve, config.openDelayMs))
    const existing = windows.find(x => x.bundleId === target)
    w = { id: nextWindow++, pid: existing?.pid ?? 600, app: existing?.app ?? app.name, bundleId: target, title: command.open.url ? 'Sign in' : (existing?.title ?? app.name), size: { width: 1000, height: 760 }, frontmost: true, fullScreen: false }
    windows.push(w)
  } else {
    w = windows.find(x => x.id === command.window)
    if (!w) return refuse(id, 'windowGone', 'That window has closed.')
  }
  const fitted = fit(w, command.viewport)
  stream = { viewport: command.viewport, window: w, pixels: pixelsOf(w.size, command.viewport) }
  rate = { fps: command.fps, bitrate: command.bitrate }
  shown.length = 0
  shown.push(w)
  keyframe = true
  reply(id, { size: w.size, pixels: stream.pixels, fitted, window: windowView(w) })
}

const simulate = (id, command) => {
  if (command.crash) process.exit(3)
  if (command.garbage) { process.stdout.write(Buffer.from([0xff, 0xff, 0xff, 0xff, 1])); return }
  // A refusal of a line whose id could not be read carries none; one naming an id never sent is a broken helper.
  if (command.idless) json({ ok: false, code: 'badInput', message: 'The command has no id.' })
  if (command.unsent) { json({ id: 1_000_000, ok: false, code: 'badInput', message: 'Not sent.' }); return }
  reply(id, {})
  if (command.locked) json({ event: 'locked' })
  if (command.error) json({ event: 'error', code: command.error, message: 'The stream cannot continue.' })
  if (!stream) return
  if (command.resize) {
    stream.window.size = command.resize
    stream.pixels = pixelsOf(command.resize, stream.viewport)
    json({ event: 'resized', size: stream.window.size, pixels: stream.pixels, window: windowView(stream.window) })
    keyframe = true
  }
  if (command.follow !== undefined) {
    const w = windows.find(x => x.id === command.follow)
    if (!w) return
    fit(w, stream.viewport)
    stream.pixels = pixelsOf(w.size, stream.viewport)
    show(w)
    json({ event: 'resized', size: w.size, pixels: stream.pixels, window: windowView(w) })
  }
  if (command.close !== undefined) {
    const at = windows.findIndex(x => x.id === command.close)
    if (at < 0) return
    const [closed] = windows.splice(at, 1)
    const s = shown.indexOf(closed)
    if (s >= 0) shown.splice(s, 1)
    if (stream.window !== closed) return
    const back = shown.at(-1)
    if (!back) { stream.window = null; json({ event: 'gone' }); return }
    stream.pixels = pixelsOf(back.size, stream.viewport)
    show(back)
    json({ event: 'resized', size: back.size, pixels: stream.pixels, window: windowView(back) })
  }
}

const handle = async command => {
  const { id, op } = command
  note('ops.ndjson', { op })
  switch (op) {
    case 'windows': return reply(id, { windows: windows.map(windowView), ...(command.icons ? { icons: Object.fromEntries(windows.map(w => [w.bundleId, 'iVBORw0KGgo='])) } : {}) })
    case 'apps': return reply(id, { apps })
    case 'start': return start(id, command)
    case 'viewport': {
      if (!stream) return refuse(id, 'noStream', 'Nothing is streaming.')
      fit(stream.window, command.viewport)
      stream.viewport = command.viewport
      stream.pixels = pixelsOf(stream.window.size, command.viewport)
      keyframe = true
      return reply(id, { size: stream.window.size, pixels: stream.pixels })
    }
    case 'input': {
      if (!stream) return refuse(id, 'noStream', 'Nothing is streaming.')
      inputs.push(...command.events)
      return reply(id, {})
    }
    // No reply, unless the command fails validation: then a refusal with its id, as the helper does.
    case 'credit': if (!Number.isInteger(command.n) || command.n < 1) return refuse(id, 'badInput', 'Credit is a positive whole number.'); credit += command.n; return pump()
    case 'keyframe': keyframe = true; return pump()
    case 'rate': if (!(command.fps > 0) || !(command.bitrate > 0)) return refuse(id, 'badInput', 'The rate is not valid.'); rate = { fps: command.fps, bitrate: command.bitrate }; return
    case 'stop': {
      // A helper slow to put its windows back, for a host that must not run ahead of it.
      if (config.stopDelayMs) await new Promise(resolve => setTimeout(resolve, config.stopDelayMs))
      const restored = command.restore ? restoreAll() : false
      stream = null
      reply(id, { restored })
      return process.stdout.write('', () => process.exit(0))
    }
    case 'restore': {
      note('restores.ndjson', { from: 'restore', fits: command.fits })
      return reply(id, { restored: command.fits.length })
    }
    case 'inspect': return reply(id, { credit, rate, inputs, window: stream?.window ? windowView(stream.window) : null, fits: [...fits.values()], seq })
    case 'simulate': return simulate(id, command)
    default: return refuse(id, 'badInput', 'Unknown op.')
  }
}

let buffered = ''
let queue = Promise.resolve()
process.stdin.setEncoding('utf8')
process.stdin.on('data', chunk => {
  buffered += chunk
  for (let at = buffered.indexOf('\n'); at >= 0; at = buffered.indexOf('\n')) {
    const line = buffered.slice(0, at)
    buffered = buffered.slice(at + 1)
    if (!line.trim()) continue
    const command = JSON.parse(line)
    queue = queue.then(() => handle(command))
  }
})
process.stdin.on('end', () => {
  queue.then(() => { restoreAll(); process.stdout.write('', () => process.exit(0)) })
})
