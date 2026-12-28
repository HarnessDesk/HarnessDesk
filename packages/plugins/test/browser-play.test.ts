import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import { ExtensionKernel, setBrowserEngine, type CdpSender } from '@harnessdesk/cordis-host'
import { browserPlugin } from '../src/browser.js'

const play = async (t: TestContext, intercept?: CdpSender['send']) => {
  const kernel = new ExtensionKernel()
  const events: { method: string; params: Record<string, any>; at: number }[] = []
  setBrowserEngine({
    async ensure() {
      return { async send(method, params = {}) {
        events.push({ method, params, at: performance.now() })
        const response = await intercept?.(method, params)
        if (response) return response
        if (method === 'Page.getNavigationHistory') return { currentIndex: 0, entries: [{ url: 'http://localhost/', title: 'Level' }] }
        if (method === 'Page.getLayoutMetrics') return { cssVisualViewport: { pageX: 0, pageY: 30, clientWidth: 960, clientHeight: 540 } }
        if (method === 'Runtime.evaluate') {
          const code = String(params.expression)
          if (code.includes('__hd.settled(')) return { result: { value: 'true' } }
          return { result: { value: code === 'window.devicePixelRatio' ? 2 : 42 } }
        }
        if (method === 'Page.captureScreenshot') {
          const header = Buffer.alloc(24)
          header.write('PNG', 1)
          const scale = (params.clip as { scale?: number })?.scale ?? 1
          header.writeUInt32BE(Math.round(1920 * scale), 16)
          header.writeUInt32BE(Math.round(1080 * scale), 20)
          return { data: header.toString('base64') }
        }
        return {}
      } }
    }, async close() {},
  })
  t.after(async () => { await kernel.dispose(); setBrowserEngine(null) })
  await kernel.load(browserPlugin)
  const invoke = async (name: string, args: object) => {
    const tool = kernel.list('tool').find(tool => tool.name === 'browser_' + name)
    assert.ok(tool, name)
    const result = await kernel.invokeTool(tool.id, args, {})
    const parts = result.ok ? result.content : []
    const text = result.ok ? parts.map(p => p.type === 'text' ? p.text : '').join('\n') : result.error
    return { text, images: parts.filter(p => p.type === 'image'), ok: result.ok }
  }
  return { invoke, events }
}

test('steps run in order, wait, evaluate and finish with one picture unless explicitly requested', async t => {
  const { invoke, events } = await play(t)
  const { text, images } = await invoke('steps', { steps: [
    { kind: 'click', x: 40, y: 80 }, { kind: 'type', text: 'private text' }, { kind: 'wait', ms: 5 },
    { kind: 'pointer', action: 'hover', x: 30, y: 50 }, { kind: 'wait', selector: '.ready' },
    { kind: 'key', keys: ['w', 'd'], holdMs: 10 }, { kind: 'evaluate', expression: 'score' },
  ] })
  assert.match(text, /1.*Clicked.*2.*Typed.*3.*Wait.*4.*Hovered.*5.*Appeared.*6.*w\+d.*7.*42/s)
  assert.doesNotMatch(text, /private text/)
  assert.equal(images.length, 1)
  assert.deepEqual(events.filter(e => e.method.startsWith('Input.')).map(e => e.params.type ?? e.method),
    ['mouseMoved', 'mousePressed', 'mouseReleased', 'Input.insertText', 'mouseMoved', 'keyDown', 'keyDown', 'keyUp', 'keyUp'])
  const partial = await invoke('steps', { shot: 'none', steps: [
    { kind: 'screenshot' }, { kind: 'key', key: 'NoKey' }, { kind: 'type', text: 'later' },
  ] })
  assert.equal(partial.images.length, 1)
  assert.match(partial.text, /1.*Screenshot.*2.*failed.*Unknown key/is)
  assert.ok(!events.some(e => e.params.text === 'later'))
})

test('all interaction tools offer shot, none skips capture, small scales and explains aiming', async t => {
  const { invoke, events } = await play(t)
  const quiet = await invoke('key', { key: 'w', shot: 'none' })
  assert.equal(quiet.images.length, 0)
  assert.ok(!events.some(e => e.method === 'Page.captureScreenshot'))
  const small = await invoke('pointer', { action: 'press', x: 10, y: 20, touch: true, holdMs: 10, shot: 'small' })
  assert.match(small.text, /multiply x and y by 3 for full screenshot/i)
  assert.equal(Buffer.from(small.images[0]!.url.split(',')[1]!, 'base64').readUInt32BE(16), 640)
  assert.equal(events.find(e => e.method === 'Page.captureScreenshot')?.params.clip.scale, 1 / 3)
  assert.deepEqual(events.filter(e => e.method === 'Input.dispatchTouchEvent').map(e => e.params.type), ['touchStart', 'touchEnd'])
})

test('a missing picture preserves the completed input result', async t => {
  const { invoke, events } = await play(t, async method => {
    if (method === 'Page.captureScreenshot') throw new Error('The page could not draw.')
  })
  for (const [name, args, note] of [
    ['click', { x: 40, y: 80 }, 'Clicked (40, 80)'],
    ['pointer', { action: 'hover', x: 40, y: 80 }, 'Hovered'],
    ['key', { key: 'w', shot: 'small' }, 'Pressed w'],
    ['type', { text: 'fixture' }, 'Typed'],
  ] as const) {
    const result = await invoke(name, args)
    assert.deepEqual(result, { ok: true, text: `${note}\nThe screenshot could not be taken.`, images: [] })
  }
  assert.equal(events.filter(event => event.params.type === 'mousePressed').length, 1)
  assert.equal(events.filter(event => event.method === 'Page.captureScreenshot').length, 4)
})

test('a missing picture after a step preserves its result and later steps', async t => {
  const { invoke, events } = await play(t, async method => {
    if (method === 'Page.captureScreenshot') throw new Error('The page could not draw.')
  })
  const result = await invoke('steps', { steps: [
    { kind: 'click', x: 40, y: 80, shot: 'full' },
    { kind: 'type', text: 'fixture' },
  ] })
  assert.deepEqual(result, {
    ok: true,
    text: '1. Clicked (40, 80)\nThe screenshot could not be taken.\n2. Typed\nThe screenshot could not be taken.',
    images: [],
  })
  assert.deepEqual(events.filter(event => event.method.startsWith('Input.')).map(event => event.params.type ?? event.method),
    ['mouseMoved', 'mousePressed', 'mouseReleased', 'Input.insertText'])
  const explicit = await invoke('steps', { steps: [{ kind: 'screenshot' }, { kind: 'type', text: 'later' }] })
  assert.equal(explicit.ok, false)
  assert.match(explicit.text, /Step 1 failed\. The page could not draw\./)
  assert.ok(!events.some(event => event.params.text === 'later'))
})

test('a missing picture after emulation preserves the applied size', async t => {
  const { invoke, events } = await play(t, async (method, params) => {
    if (method === 'Runtime.evaluate' && String(params?.expression).includes('width: innerWidth')) {
      return { result: { value: { width: 916, height: 576 } } }
    }
    if (method === 'Page.captureScreenshot') throw new Error('The page could not draw.')
  })
  const result = await invoke('page', { action: 'emulate', width: 916, height: 576 })
  assert.equal(events.filter(event => event.method === 'Emulation.setDeviceMetricsOverride').length, 1)
  assert.deepEqual(result, { ok: true, text: 'The page is now 916 x 576.\nThe screenshot could not be taken.', images: [] })
})

test('a slow frame never delays release or invents capture times', async t => {
  let captures = 0
  const { invoke, events } = await play(t, async method => {
    if (method === 'Page.captureScreenshot') await delay(++captures === 1 ? 55 : 500)
  })
  const { text, images } = await invoke('key', { key: 'w', holdMs: 160, frames: 8, intervalMs: 20, shot: 'none' })
  const input = events.filter(e => e.method === 'Input.dispatchKeyEvent')
  const elapsed = input[1]!.at - input[0]!.at
  assert.ok(elapsed >= 145 && elapsed < 400, String(elapsed))
  assert.equal(captures, 2)
  assert.equal(images.length, 1)
  assert.ok(Number(/\+(\d+) ms/.exec(text)?.[1]) >= 45, text)
  assert.match(text, /1 of 8.*slow|slow.*1 of 8/i)
})

test('invalid and oversized actions refuse before dispatch', async t => {
  const { invoke, events } = await play(t)
  for (const args of [{}, { key: 'a', keys: ['b'] }, { keys: [] }]) {
    assert.match((await invoke('key', args)).text, /key.*keys/i)
  }
  for (const args of [{ holdMs: -1 }, { holdMs: 30_001 }, { holdMs: 16_000, count: 2 }, { frames: 13 }, { frames: 1, intervalMs: 0 }]) {
    assert.equal((await invoke('key', { key: 'a', ...args })).ok, false)
  }
  assert.match((await invoke('pointer', { action: 'drag', x: 1, y: 2, toX: 3, toY: 4, durationMs: 30_001 })).text, /30/)
  assert.match((await invoke('steps', { steps: Array(21).fill({ kind: 'key', key: 'w' }) })).text, /20/)
  assert.match((await invoke('steps', { steps: [{ kind: 'wait', ms: 46_000 }] })).text, /45/)
  assert.match((await invoke('steps', { steps: [{ kind: 'upload', files: ['/file'] }] })).text, /failed/i)
  assert.ok(!events.some(e => e.method.startsWith('Input.') || e.method === 'DOM.setFileInputFiles'))
})

test('one sequence has a single frame budget, and its short waits do not swallow a failed condition', async t => {
  const { invoke, events } = await play(t, async (method, args) => {
    if (method === 'Runtime.evaluate' && String(args?.expression).includes('__hd.settled(')) return { result: { value: 'false' } }
  })
  const tooMany = await invoke('steps', { steps: [
    { kind: 'key', key: 'a', frames: 7, holdMs: 5 }, { kind: 'key', key: 'b', frames: 6, holdMs: 5 },
  ] })
  assert.match(tooMany.text, /12 frames/i)
  assert.ok(!events.some(e => e.method.startsWith('Input.')))
  const timeout = await invoke('steps', { steps: [
    { kind: 'wait', selector: '.finish', timeoutMs: 5 }, { kind: 'type', text: 'late' },
  ] })
  assert.match(timeout.text, /1.*failed.*Timed out/i)
  assert.ok(!events.some(e => e.method.startsWith('Input.')))
})

test('the wall clock deadline interrupts a pending release and prevents the next step', async t => {
  let started!: () => void
  let finish!: () => void
  const releasing = new Promise<void>(resolve => { started = resolve })
  const reply = new Promise<void>(resolve => { finish = resolve })
  const { invoke, events } = await play(t, async (_method, args) => {
    if (args?.type === 'keyUp') {
      started()
      return reply
    }
  })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const pending = invoke('steps', { steps: [{ kind: 'key', key: 'w' }, { kind: 'key', key: 'd' }] })
  await releasing
  t.mock.timers.tick(45_000)
  const finished = await Promise.race([pending, new Promise<null>(resolve => setImmediate(() => resolve(null)))])
  finish()
  await pending
  assert.match(finished?.text ?? 'still waiting', /1.*failed.*45/i)
  assert.deepEqual(events.filter(e => e.method.startsWith('Input.')).map(e => e.params.type), ['keyDown', 'keyUp'])
})

test('a release does not mask the reason an action failed', async t => {
  const { invoke, events } = await play(t, async (_method, args) => {
    if (args?.type === 'touchMove') throw new Error('move failed')
    if (args?.type === 'touchEnd') throw new Error('end failed')
  })
  const result = await invoke('pointer', { action: 'pinch', x: 400, y: 200, scale: 2, durationMs: 10 })
  assert.match(result.text, /move failed/)
  assert.deepEqual(events.filter(e => e.method.startsWith('Input.')).map(e => e.params.type), ['touchStart', 'touchMove', 'touchEnd'])
})

test('a drag holds at its destination and labels each requested picture with its own step', async t => {
  const { invoke, events } = await play(t)
  const result = await invoke('steps', { shot: 'none', steps: [
    { kind: 'pointer', action: 'drag', x: 10, y: 20, toX: 100, toY: 60, durationMs: 32, holdMs: 90, frames: 3, intervalMs: 25 },
    { kind: 'screenshot', shot: 'small' },
  ] })
  assert.equal(result.images.length, 4)
  const input = events.filter(e => e.method === 'Input.dispatchMouseEvent')
  assert.deepEqual(input.map(e => [e.params.type, e.params.x, e.params.y]), [
    ['mouseMoved', 5, 10], ['mousePressed', 5, 10], ['mouseMoved', 27.5, 20], ['mouseMoved', 50, 30], ['mouseReleased', 50, 30],
  ])
  assert.ok(input[4]!.at - input[3]!.at >= 80)
  assert.equal(result.text.match(/Step 1 .*?\+\d+ ms/g)?.length, 3)
  assert.match(result.text, /2.*Screenshot[\s\S]*Multiply x and y by 3 /)
})

test('a small sequence applies to explicit screenshots and per-step pictures without a duplicate final capture', async t => {
  const { invoke, events } = await play(t)
  const result = await invoke('steps', { shot: 'small', steps: [
    { kind: 'screenshot' }, { kind: 'wait', ms: 2, shot: 'full' }, { kind: 'key', key: 'a', shot: 'small' },
  ] })
  assert.equal(result.images.length, 3)
  assert.deepEqual(events.filter(e => e.method === 'Page.captureScreenshot').map(e => e.params.clip?.scale), [1 / 3, undefined, 1 / 3])
  // #2807: the caption is about scale. An agent read "View only" as clicks being refused.
  assert.match(result.text, /Scaled preview\. Multiply x and y by 3 for full screenshot coordinates\./)
  assert.doesNotMatch(result.text, /view only/i)
})

test('a closed tab ends a press with one release even before the down reply', async t => {
  const tab = new AbortController()
  const events: unknown[] = []
  const kernel = new ExtensionKernel()
  setBrowserEngine({
    async ensure() {
      return { tabSignal: tab.signal, async send(method, params) {
        if (method !== 'Input.dispatchMouseEvent') return {}
        events.push(params?.type)
        if (params?.type === 'mousePressed') {
          tab.abort(new Error('The tab closed.'))
          return new Promise(() => {})
        }
        return {}
      } }
    }, async close() {},
  })
  t.after(async () => { await kernel.dispose(); setBrowserEngine(null) })
  await kernel.load(browserPlugin)
  const tool = kernel.list('tool').find(tool => tool.name === 'browser_pointer')!
  const result = await kernel.invokeTool(tool.id, { action: 'press', x: 50, y: 60, holdMs: 5000 }, {})
  assert.match(JSON.stringify(result), /tab closed/)
  assert.deepEqual(events, ['mouseMoved', 'mousePressed', 'mouseReleased'])
})
