import { afterEach, expect, it, vi } from 'vitest'

import { renderDiagram } from './diagram-renderer'

const palette = { dark: false, background: '', node: '', ink: '', line: '', font: '', size: '' }
const svg = '<svg xmlns="http://www.w3.org/2000/svg"></svg>'

class TestChannel {
  static opened: TestChannel[] = []
  port1 = { onmessage: (_event: MessageEvent) => {}, onmessageerror: () => {}, close: vi.fn() }
  port2 = { close: vi.fn() }

  constructor() {
    TestChannel.opened.push(this)
  }

  reply(data: unknown) {
    this.port1.onmessage(new MessageEvent('message', { data }))
  }
}

const frames = () => document.querySelectorAll<HTMLIFrameElement>('iframe[data-diagram-renderer]')
const start = (source: string, controller = new AbortController()) => {
  const drawing = renderDiagram(source, palette, controller.signal)
  return { drawing, outcome: drawing.catch(error => error), controller }
}

afterEach(() => {
  for (const frame of frames()) frame.remove()
  TestChannel.opened = []
  vi.unstubAllGlobals()
})

it('shares identical draws, caps active frames at two and cancels only the departing reader', async () => {
  vi.stubGlobal('MessageChannel', TestChannel)
  const first = start('flowchart LR; A --> B')
  const also = start('flowchart LR; A --> B')
  const second = start('flowchart LR; C --> D')
  const queued = start('flowchart LR; E --> F')
  try {
    expect(frames()).toHaveLength(2)
    expect(TestChannel.opened).toHaveLength(2)
    expect(frames()[0]?.getAttribute('sandbox')).toBe('allow-scripts')
    first.controller.abort()
    await expect(first.drawing).rejects.toMatchObject({ name: 'AbortError' })
    expect(frames()).toHaveLength(2)
    TestChannel.opened[0]!.reply({ svg })
    await expect(also.drawing).resolves.toMatch(/^data:image\/svg\+xml,/)
    expect(TestChannel.opened).toHaveLength(3)
    TestChannel.opened[1]!.reply({ svg })
    TestChannel.opened[2]!.reply({ svg })
    await Promise.all([second.drawing, queued.drawing])
    expect(frames()).toHaveLength(0)
    for (const channel of TestChannel.opened) expect(channel.port1.close).toHaveBeenCalledOnce()
  } finally {
    for (const job of [first, also, second, queued]) job.controller.abort()
    await Promise.all([first.outcome, also.outcome, second.outcome, queued.outcome])
  }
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
