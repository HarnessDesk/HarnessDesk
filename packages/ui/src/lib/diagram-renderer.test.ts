import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { renderDiagram } from './diagram-renderer'

const palette = { dark: false, background: '', node: '', ink: '', line: '', edge: '', font: '', size: '' }
const svg = '<svg xmlns="http://www.w3.org/2000/svg"></svg>'

class TestChannel {
  static opened: TestChannel[] = []
  port1 = { onmessage: (_event: MessageEvent) => {}, onmessageerror: () => {}, postMessage: vi.fn(), close: vi.fn() }
  port2 = { close: vi.fn() }

  constructor() {
    TestChannel.opened.push(this)
  }

  reply(data: unknown) {
    this.port1.onmessage(new MessageEvent('message', { data }))
  }
}

const frames = () => document.querySelectorAll<HTMLIFrameElement>('iframe[data-diagram-renderer]')
const start = (source: string, colors = palette) => {
  const controller = new AbortController()
  const drawing = renderDiagram(source, colors, controller.signal)
  return { drawing, outcome: drawing.catch(error => error), controller }
}

beforeEach(() => vi.useFakeTimers())

afterEach(async () => {
  await vi.advanceTimersByTimeAsync(30_001)
  for (const frame of frames()) frame.remove()
  vi.useRealTimers()
  TestChannel.opened = []
  vi.unstubAllGlobals()
})

it('shares identical draws, drops cancelled queued work and keeps one frame through the idle period', async () => {
  vi.stubGlobal('MessageChannel', TestChannel)
  const first = start('flowchart LR; A --> B')
  const also = start('flowchart LR; A --> B')
  const second = start('flowchart LR; C --> D')
  const cancelled = start('flowchart LR; E --> F')
  try {
    expect(frames()).toHaveLength(1)
    const frame = frames()[0]!
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts')
    expect(TestChannel.opened).toHaveLength(1)
    first.controller.abort()
    cancelled.controller.abort()
    await expect(first.drawing).rejects.toMatchObject({ name: 'AbortError' })
    await expect(cancelled.drawing).rejects.toMatchObject({ name: 'AbortError' })
    frame.dispatchEvent(new Event('load'))
    const channel = TestChannel.opened[0]!
    channel.reply({ svg })
    await expect(also.drawing).resolves.toMatchObject({ url: expect.stringMatching(/^data:image\/svg\+xml,/) })
    await vi.advanceTimersByTimeAsync(0)
    expect(channel.port1.postMessage.mock.calls[0]?.[0]).toMatchObject({ source: 'flowchart LR; C --> D' })
    channel.reply({ svg })
    await second.drawing
    expect(frames()[0]).toBe(frame)
    expect(TestChannel.opened).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(29_999)
    expect(frames()).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(frames()).toHaveLength(0)
    expect(channel.port1.close).toHaveBeenCalledOnce()
  } finally {
    for (const job of [first, also, second, cancelled]) job.controller.abort()
    await Promise.all([first.outcome, also.outcome, second.outcome, cancelled.outcome])
  }
})

it('starts the timeout only when a job starts and resets a timed-out or differently colored frame', async () => {
  vi.stubGlobal('MessageChannel', TestChannel)
  const first = start('flowchart LR; Timeout')
  const queued = start('flowchart LR; Queued')
  try {
    const oldFrame = frames()[0]
    await vi.advanceTimersByTimeAsync(19_999)
    expect(frames()[0]).toBe(oldFrame)
    await vi.advanceTimersByTimeAsync(1)
    await expect(first.outcome).resolves.toMatchObject({ name: 'TimeoutError' })
    const freshFrame = frames()[0]!
    expect(freshFrame).not.toBe(oldFrame)
    await vi.advanceTimersByTimeAsync(19_999)
    TestChannel.opened[1]!.reply({ svg })
    await queued.drawing
    const dark = start('flowchart LR; Dark', { ...palette, dark: true })
    expect(frames()[0]).not.toBe(freshFrame)
    TestChannel.opened[2]!.reply({ svg })
    await dark.drawing
  } finally {
    first.controller.abort()
    queued.controller.abort()
    await Promise.all([first.outcome, queued.outcome])
  }
})

it('evicts cached images by bytes before the entry limit', async () => {
  vi.stubGlobal('MessageChannel', TestChannel)
  const large = '<svg>' + '<'.repeat(500_000) + '</svg>'
  const sources = ['First', 'Second', 'Third'].map(label => 'flowchart LR; ' + label)
  for (const source of sources) {
    const job = start(source)
    TestChannel.opened.at(-1)!.reply({ svg: large })
    await job.drawing
  }
  const job = start(sources[0]!)
  const channel = TestChannel.opened.at(-1)!
  channel.reply({ svg })
  await expect(job.drawing).resolves.toMatchObject({ url: 'data:image/svg+xml,' + encodeURIComponent(svg) })
})

it.each([
  'plain text',
  { svg: '<svg invalid' },
  { svg: '<svg>' + 'x'.repeat(512_000) + '</svg>' },
  { svg, unexpected: true },
])('rejects a malformed or oversized channel response %#', async response => {
  vi.stubGlobal('MessageChannel', TestChannel)
  const job = start('flowchart LR; P --> Q')
  try {
    expect(TestChannel.opened).toHaveLength(1)
    TestChannel.opened[0]!.reply(response)
    await expect(job.drawing).rejects.toThrow('Diagram image is unavailable.')
    expect(frames()).toHaveLength(0)
  } finally {
    job.controller.abort()
    await job.outcome
  }
})
