#!/usr/bin/env node
/*
 * A scripted stand-in for `hd-mac-control --stream` (docs/phone-screen.md, "The helper's stream mode"). It speaks the
 * real framing — NDJSON in, `u32be length · u8 type · payload` records out — with opaque bytes for video, so the host
 * and its tests run without macOS, grants or a real app.
 *
 * Configuration, all optional:
 *   FAKE_SCREEN          JSON: { windows, apps, defaultBrowser, frameBytes, frameMs, startError, openDelayMs, stopDelayMs,
 *                        receiptMs (how long a fit waits for the host's `recorded`, 5000 as in the helper),
 *                        crashBeforeMove (exit once the host has saved fit number n, before that window moves),
 *                        minimumSize ({width, height}: no window goes smaller; a fit short of it says `minimumSize`),
 *                        seqBefore (the number before the first frame's, 0; like the helper's, numbers wrap past
 *                        4294967295 to 1 and skip 0) }
 *   FAKE_SCREEN_DIR      a directory where every restore is appended to restores.ndjson, and every command's op to ops.ndjson
 *   FAKE_SCREEN_FITS     the host's phone-screen/fits.json: every move is appended to moves.ndjson with whether that
 *                        file already held the move's record when the window moved
 *
 * As the helper does, every `fit` event carries a `seq`, and the window moves only once the host answers
 * `{"op":"recorded","seq","saved":true}`. That answer is read as it arrives, not queued behind the command waiting on it.
 *
 * A test-only op, `simulate`, makes the "desktop" do things a real one does by itself:
 *   {follow: id}  another window of the app becomes key   {close: id}  a window closes
 *   {resize: {width, height}}                              {locked: true}  the screen locks
 *   {error: code}  the stream cannot continue              {crash: true}  exit at once, restoring nothing
 *   {garbage: true}  write a record the host cannot accept
 *   {focus: {text, secure?, rect?}}  what has the keyboard changed
 *   {title: text}  the shown window is renamed
 *   {keepsFront: bundleId | null}  that app keeps the front: a `viewport` with `raise` is `cannotRaise` naming it
 *   {guarded: bundleId | null}  that app is in front and may not be raised over (a password manager, a security
 *                                prompt): a `viewport` with `raise`, a key or text is `covered` naming it
 * An `input` whose pointer, click or scroll lands in the picture's top right corner (x ≥ 0.8, y ≤ 0.2) is refused with
 * `covered`, as the helper refuses a point where another app is in front; at x = 0.86 it is `cannotRaise` (Safari
 * kept the front when asked). A `viewport` with a `region` answers with the region kept on the window and video of
 * that part. `release` is noted in releases.ndjson.
 * and `inspect` answers with what it holds: credit, rate, inputs, current window, fits.
 */
import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const config = process.env.FAKE_SCREEN ? JSON.parse(process.env.FAKE_SCREEN) : {}
const dir = process.env.FAKE_SCREEN_DIR
const note = (file, value) => { if (dir) appendFileSync(join(dir, file), `${JSON.stringify(value)}\n`) }
const fitsFile = process.env.FAKE_SCREEN_FITS

const windows = config.windows ?? [
  { id: 11, pid: 501, app: 'TextEdit', bundleId: 'com.apple.TextEdit', title: 'Notes.txt', size: { width: 900, height: 700 }, frontmost: true, fullScreen: false },
  { id: 12, pid: 502, app: 'Safari', bundleId: 'com.apple.Safari', title: 'Start Page', size: { width: 1200, height: 800 }, frontmost: false, fullScreen: false },
  { id: 13, pid: 503, app: 'Keychain Access', bundleId: 'com.apple.keychainaccess', title: 'Keychains', size: { width: 800, height: 600 }, frontmost: false, fullScreen: false },
  { id: 14, pid: 504, app: 'HarnessDesk', bundleId: 'app.harnessdesk.desktop', title: 'HarnessDesk', size: { width: 1200, height: 800 }, frontmost: false, fullScreen: false },
]
const apps = config.apps ?? [
  { bundleId: 'com.apple.Safari', name: 'Safari', running: true, dock: 1, lastUsed: 1_765_000_000_000 },
  { bundleId: 'com.apple.keychainaccess', name: 'Keychain Access', running: true },
  { bundleId: 'com.apple.TextEdit', name: 'TextEdit', running: false, dock: 0 },
  { bundleId: 'com.example.NoWindow', name: 'No Window', running: false },
  { bundleId: 'com.example.FilePanel', name: 'File Panel', running: false },
]
const defaultBrowser = config.defaultBrowser ?? 'com.apple.Safari'
const frameBytes = config.frameBytes ?? 512
const frameMs = config.frameMs ?? 4

let stream = null
let credit = 0
let rate = null
let seq = config.seqBefore ?? 0
let keyframe = true
let nextWindow = 100
let keepsFront = null
let guarded = null
const inputs = []
/** The indicator windows the host named with the last input, or null when it named none. */
let lookThrough = null
/** pid:window → {pid, window, before, afters}, in fit order: the first `before`, the latest four frames fitted to. */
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

/** `fit` events the host has not answered yet: seq → resolve(saved). After a stop or the end of input, none moves. */
const receipts = new Map()
let fitSeq = 0
let receiptsClosed = false
const answer = (seq, saved) => {
  const resolve = receipts.get(seq)
  if (!resolve) return
  receipts.delete(seq)
  resolve(saved === true)
}
const closeReceipts = () => {
  receiptsClosed = true
  for (const resolve of receipts.values()) resolve(false)
  receipts.clear()
}
const announce = entry => {
  if (receiptsClosed) return Promise.resolve(false)
  const seq = ++fitSeq
  const saved = new Promise(resolve => { receipts.set(seq, resolve) })
  setTimeout(() => answer(seq, false), config.receiptMs ?? 5000).unref()
  json({ event: 'fit', seq, ...entry })
  return saved
}
const sameFrame = (a, b) => a && b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
const onDisk = entry => {
  try {
    return JSON.parse(readFileSync(fitsFile, 'utf8')).fits
      .some(f => f.pid === entry.pid && f.window === entry.window && sameFrame(f.before, entry.before) && (f.afters ?? [f.after]).some(a => sameFrame(a, entry.after)))
  } catch { return false }
}

const fit = async (w, viewport) => {
  if (w.fullScreen) return { fitted: false, fitReason: 'fullScreen' }
  const key = `${w.pid}:${w.id}`
  const known = fits.get(key)
  const before = known?.before ?? frame(w.size.width, w.size.height)
  const asked = fitSize(viewport), least = config.minimumSize
  const size = least ? { width: Math.max(least.width, asked.width), height: Math.max(least.height, asked.height) } : asked
  const entry = { pid: w.pid, window: w.id, before, after: frame(size.width, size.height) }
  const number = fitSeq + 1
  // A window whose record the host could not keep stays where it is.
  if (!await announce(entry)) return { fitted: false, fitReason: 'refused' }
  // A helper that dies between the host's answer and the move: the record is saved, the window is where it was.
  if (config.crashBeforeMove === number) process.exit(3)
  fits.delete(key)
  fits.set(key, { pid: w.pid, window: w.id, before, afters: [...(known?.afters ?? []).filter(a => !sameFrame(a, entry.after)), entry.after].slice(-4) })
  if (fitsFile) note('moves.ndjson', { window: w.id, after: entry.after, onDisk: onDisk(entry) })
  w.size = size
  return size.width === asked.width && size.height === asked.height ? { fitted: true } : { fitted: false, fitReason: 'minimumSize' }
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
    seq = seq >= 0xffff_ffff ? 1 : seq + 1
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
    if (target === 'com.example.FilePanel') return refuse(id, 'fileChoice', 'helper text that is never passed on')
    if (config.openDelayMs) await new Promise(resolve => setTimeout(resolve, config.openDelayMs))
    const existing = windows.find(x => x.bundleId === target)
    w = { id: nextWindow++, pid: existing?.pid ?? 600, app: existing?.app ?? app.name, bundleId: target, title: command.open.url ? 'Sign in' : (existing?.title ?? app.name), size: { width: 1000, height: 760 }, frontmost: true, fullScreen: false }
    windows.push(w)
  } else {
    w = windows.find(x => x.id === command.window)
    if (!w) return refuse(id, 'windowGone', 'That window has closed.')
  }
  const fitted = await fit(w, command.viewport)
  stream = { viewport: command.viewport, window: w, pixels: pixelsOf(w.size, command.viewport) }
  rate = { fps: command.fps, bitrate: command.bitrate }
  shown.length = 0
  shown.push(w)
  keyframe = true
  reply(id, { size: w.size, pixels: stream.pixels, ...fitted, window: windowView(w) })
}

const simulate = async (id, command) => {
  if (command.crash) process.exit(3)
  if (command.keepsFront !== undefined) keepsFront = command.keepsFront
  if (command.guarded !== undefined) guarded = command.guarded
  if (command.garbage) { process.stdout.write(Buffer.from([0xff, 0xff, 0xff, 0xff, 1])); return }
  // A refusal of a line whose id could not be read carries none; one naming an id never sent is a broken helper.
  if (command.idless) json({ ok: false, code: 'badInput', message: 'The command has no id.' })
  if (command.unsent) { json({ id: 1_000_000, ok: false, code: 'badInput', message: 'Not sent.' }); return }
  reply(id, {})
  if (command.locked) json({ event: 'locked' })
  if (command.error) json({ event: 'error', code: command.error, message: 'The stream cannot continue.' })
  if (command.focus) json({ event: 'focus', ...command.focus })
  if (!stream) return
  if (command.title !== undefined) { stream.window.title = command.title; json({ event: 'title', window: stream.window.id, title: command.title }) }
  if (command.resize) {
    stream.window.size = command.resize
    stream.pixels = pixelsOf(command.resize, stream.viewport)
    json({ event: 'resized', size: stream.window.size, pixels: stream.pixels, window: windowView(stream.window) })
    keyframe = true
  }
  if (command.follow !== undefined) {
    const w = windows.find(x => x.id === command.follow)
    if (!w) return
    await fit(w, stream.viewport)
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
    // Every app asked for but one with no icon to give, and one extra the host never asked for. An app whose stamp
    // the host already holds is named in `same` and gets no picture again.
    case 'icons': {
      note('icons.ndjson', { bundleIds: command.bundleIds, ...(command.have ? { have: command.have } : {}) })
      const known = (command.bundleIds ?? []).filter(one => one !== 'com.example.NoIcon')
      const same = known.filter(one => command.have?.[one] === 7)
      return reply(id, { icons: { ...Object.fromEntries(known.filter(one => !same.includes(one)).map(one => [one, 'iVBORw0KGgo='])), 'com.example.Unasked': 'iVBORw0KGgo=' },
        stamps: Object.fromEntries(known.map(one => [one, 7])), same })
    }
    case 'start': return start(id, command)
    case 'viewport': {
      if (!stream) return refuse(id, 'noStream', 'Nothing is streaming.')
      if (command.raise === true && guarded) return refuse(id, 'covered', `coveredApp:${guarded}`)
      if (command.raise === true && keepsFront) return refuse(id, 'cannotRaise', `cannotRaise:${keepsFront}`)
      if (command.raise !== undefined && command.raise !== true) return refuse(id, 'badInput', 'raise must be true when given.')
      const fitted = await fit(stream.window, command.viewport)
      stream.viewport = command.viewport
      const size = stream.window.size, asked = command.region
      // A region (a share of the window) is kept on it; the video is of it, at the window's own pixels (2×).
      const region = asked && { x: asked.x, y: asked.y, width: Math.min(asked.width, 1 - asked.x), height: Math.min(asked.height, 1 - asked.y) }
      stream.pixels = region ? { width: Math.round(region.width * size.width) * 2, height: Math.round(region.height * size.height) * 2 } : pixelsOf(size, command.viewport)
      keyframe = true
      return reply(id, { size, pixels: stream.pixels, ...fitted, ...(region ? { region } : {}) })
    }
    case 'input': {
      if (!stream) return refuse(id, 'noStream', 'Nothing is streaming.')
      lookThrough = command.lookThrough ?? null
      for (const event of command.events) {
        // Nothing after a refused event is sent, and the refusal names no text.
        if (guarded && (event.k === 'key' || event.k === 'text')) return refuse(id, 'covered', `coveredApp:${guarded}`)
        if (typeof event.x === 'number' && event.x === 0.86 && event.y <= 0.2) return refuse(id, 'cannotRaise', 'cannotRaise:com.apple.Safari')
        if (typeof event.x === 'number' && event.x >= 0.8 && event.y <= 0.2) return refuse(id, 'covered', event.x === 0.88 ? 'coveredApp:com.apple.Safari' : 'Something else is in front of that point.')
        inputs.push(event)
      }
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
    case 'release': note('releases.ndjson', { from: 'release', button: command.button ?? null }); return reply(id, {})
    case 'inspect': return reply(id, { credit, rate, inputs, lookThrough, window: stream?.window ? windowView(stream.window) : null, fits: [...fits.values()], seq })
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
    // Answered at once, not queued: the command that sent the `fit` is waiting for it.
    if (command.op === 'recorded') { answer(command.seq, command.saved); continue }
    if (command.op === 'stop') closeReceipts()
    queue = queue.then(() => handle(command))
  }
})
process.stdin.on('end', () => {
  closeReceipts()
  queue.then(() => { restoreAll(); process.stdout.write('', () => process.exit(0)) })
})
