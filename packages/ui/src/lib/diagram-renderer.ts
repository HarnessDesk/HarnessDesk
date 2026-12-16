import libraryScript from 'mermaid/dist/mermaid.min.js?url&no-inline'
import bootstrapScript from './diagram-frame.js?url&no-inline'

import { MAX_DIAGRAM_SOURCE, type DiagramPalette } from './diagram-source'

const CACHE_ENTRIES = 16
const CACHE_BYTES = 4_000_000
const MAX_SVG_SIZE = 512_000
const DRAW_TIMEOUT_MS = 20_000
const FRAME_IDLE_MS = 30_000

interface DiagramImage {
  url: string
  title?: string
}

const cache = new Map<string, { image: DiagramImage; bytes: number }>()
let cachedBytes = 0

const remember = (key: string, image: DiagramImage): void => {
  // The percent-encoded URL is ASCII. Account for the source/palette key and
  // title as UTF-16 as well so a few large drawings cannot fill the cache.
  const bytes = image.url.length + 2 * (key.length + (image.title?.length ?? 0))
  cache.set(key, { image, bytes })
  cachedBytes += bytes
  while (cache.size > CACHE_ENTRIES || cachedBytes > CACHE_BYTES) {
    const oldest = cache.keys().next().value!
    cachedBytes -= cache.get(oldest)!.bytes
    cache.delete(oldest)
  }
}

const unavailable = () => new Error('Diagram image is unavailable.')

const escapeAttribute = (value: string): string => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;')

// srcdoc inherits the app's script-src. Classic scripts from the two built
// assets can load in the opaque frame without a CORS response.
// Its own policy denies all other resource loads during layout.
const frameDocument = (): string => {
  const scripts = [libraryScript, bootstrapScript].map(asset => new URL(asset, document.baseURI))
  const allowed = scripts.map(url => url.origin + url.pathname).join(' ')
  return `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src ${escapeAttribute(allowed)}; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>Diagram</title>
${scripts.map(url => `<script referrerpolicy="no-referrer" src="${escapeAttribute(url.href)}"></script>`).join('')}`
}

let scratch: {
  frame: HTMLIFrameElement
  port: MessagePort
  transfer: MessagePort
  paletteKey: string
} | undefined
let idleTimer: ReturnType<typeof setTimeout> | undefined

const discardFrame = (): void => {
  clearTimeout(idleTimer)
  scratch?.port.close()
  scratch?.transfer.close()
  scratch?.frame.remove()
  scratch = undefined
}

const createFrame = (source: string, palette: DiagramPalette, paletteKey: string, fail: () => void) => {
  const frame = document.createElement('iframe')
  const { port1, port2 } = new MessageChannel()
  frame.dataset.diagramRenderer = ''
  frame.title = 'Diagram renderer'
  frame.inert = true
  frame.tabIndex = -1
  frame.setAttribute('aria-hidden', 'true')
  frame.setAttribute('sandbox', 'allow-scripts')
  frame.style.cssText = 'position:fixed; left:-1000px; top:0; width:800px; height:600px; visibility:hidden'
  frame.addEventListener('load', () => {
    try {
      const child = frame.contentWindow
      if (!frame.isConnected || !child) { port2.close(); return }
      // Opaque origins require "*". Transfer the port only to our frame.
      child.postMessage({ type: 'draw', source, palette }, '*', [port2])
    } catch {
      port2.close()
      fail()
    }
  }, { once: true })
  frame.srcdoc = frameDocument()
  scratch = { frame, port: port1, transfer: port2, paletteKey }
  document.body.append(frame)
  return scratch
}

const drawInFrame = (source: string, palette: DiagramPalette, paletteKey: string): Promise<DiagramImage> =>
  new Promise((resolve, reject) => {
    const fail = (reason = unavailable()) => {
      clearTimeout(deadline)
      discardFrame()
      reject(reason)
    }
    const deadline = setTimeout(() => fail(new DOMException('Diagram drawing timed out.', 'TimeoutError')), DRAW_TIMEOUT_MS)
    const reusable = scratch?.paletteKey === paletteKey ? scratch : undefined
    if (!reusable) discardFrame()
    const { port } = reusable ?? createFrame(source, palette, paletteKey, fail)
    port.onmessageerror = () => fail()
    port.onmessage = ({ data }) => {
      clearTimeout(deadline)
      port.onmessage = null
      const svg: unknown = data?.svg
      const title: unknown = data?.title
      if (data?.failed === true && Object.keys(data).length === 1) {
        reject(unavailable())
        return
      }
      if (typeof svg !== 'string' || svg.length > MAX_SVG_SIZE ||
        !/^<svg(?:\s|>)/.test(svg) || !svg.endsWith('</svg>') ||
        Object.keys(data).length !== (title === undefined ? 1 : 2) ||
        (title !== undefined && (typeof title !== 'string' || title.length > 160))) {
        fail()
        return
      }
      try {
        resolve({ url: `data:image/svg+xml,${encodeURIComponent(svg)}`, title })
      } catch {
        fail()
      }
    }
    if (reusable) {
      try { port.postMessage({ source }) } catch { fail() }
    }
  })

interface DrawJob {
  key: string
  source: string
  palette: DiagramPalette
  paletteKey: string
  readers: number
  result: Promise<DiagramImage>
  resolve: (image: DiagramImage) => void
  reject: (reason: unknown) => void
}

const jobs = new Map<string, DrawJob>()
const queued = new Set<DrawJob>()
let drawing = false

const pump = (): void => {
  if (drawing) return
  const job = queued.values().next().value
  if (!job) {
    if (scratch) idleTimer = setTimeout(discardFrame, FRAME_IDLE_MS)
    return
  }
  clearTimeout(idleTimer)
  queued.delete(job)
  drawing = true
  const finish = () => {
    jobs.delete(job.key)
    drawing = false
    pump()
  }
  void drawInFrame(job.source, job.palette, job.paletteKey).then(image => {
    remember(job.key, image)
    finish()
    job.resolve(image)
  }, error => {
    finish()
    job.reject(error)
  })
}

export const renderDiagram = async (source: string, palette: DiagramPalette, signal: AbortSignal): Promise<DiagramImage> => {
  signal.throwIfAborted()
  if (source.length > MAX_DIAGRAM_SOURCE) throw unavailable()
  const paletteKey = JSON.stringify(palette)
  const key = JSON.stringify([source, paletteKey])
  const cached = cache.get(key)
  if (cached) {
    cache.delete(key)
    cache.set(key, cached)
    return cached.image
  }

  let job = jobs.get(key)
  if (!job) {
    let resolve!: DrawJob['resolve']
    let reject!: DrawJob['reject']
    const result = new Promise<DiagramImage>((accept, refuse) => { resolve = accept; reject = refuse })
    job = { key, source, palette, paletteKey, readers: 0, result, resolve, reject }
    jobs.set(key, job)
    queued.add(job)
  }
  const shared = job
  shared.readers++
  let abort = () => {}
  try {
    return await new Promise<DiagramImage>((resolve, reject) => {
      abort = () => {
        shared.readers--
        if (shared.readers === 0 && queued.delete(shared)) {
          jobs.delete(key)
          shared.reject(signal.reason)
        }
        reject(signal.reason)
      }
      signal.addEventListener('abort', abort, { once: true })
      void shared.result.then(resolve, reject)
      pump()
    })
  } finally {
    signal.removeEventListener('abort', abort)
    if (!signal.aborted) shared.readers--
  }
}
