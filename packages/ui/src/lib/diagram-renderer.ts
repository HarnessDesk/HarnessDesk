import libraryScript from 'mermaid/dist/mermaid.min.js?url&no-inline'
import bootstrapScript from './diagram-frame.js?url&no-inline'

import { DIAGRAM_LABEL_JOINER, MAX_DIAGRAM_SOURCE, type DiagramPalette } from './diagram-source'

const CACHE_SIZE = 16
const MAX_ACTIVE_DRAWS = 2
const MAX_SVG_SIZE = 512_000
const cache = new Map<string, string>()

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

const drawInFrame = async (source: string, palette: DiagramPalette, signal: AbortSignal): Promise<string> => {
  signal.throwIfAborted()
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(8000)])
  const frame = document.createElement('iframe')
  const { port1, port2 } = new MessageChannel()
  frame.dataset.diagramRenderer = ''
  frame.title = 'Diagram renderer'
  frame.inert = true
  frame.tabIndex = -1
  frame.setAttribute('aria-hidden', 'true')
  frame.setAttribute('sandbox', 'allow-scripts')
  frame.style.cssText = 'position:fixed; left:-1000px; top:0; width:800px; height:600px; visibility:hidden'

  let abort = () => {}
  try {
    return await new Promise<string>((resolve, reject) => {
      abort = () => reject(deadline.reason)
      deadline.addEventListener('abort', abort, { once: true })
      port1.onmessageerror = () => reject(unavailable())
      port1.onmessage = ({ data }) => {
        if (deadline.aborted) return
        const svg: unknown = data?.svg
        if (!data || Object.keys(data).length !== 1 || typeof svg !== 'string' ||
          svg.length > MAX_SVG_SIZE || !/^<svg(?:\s|>)/.test(svg) || !svg.endsWith('</svg>')) {
          reject(unavailable())
          return
        }
        try {
          resolve(`data:image/svg+xml,${encodeURIComponent(svg.replaceAll(DIAGRAM_LABEL_JOINER, ''))}`)
        } catch {
          reject(unavailable())
        }
      }
      frame.addEventListener('load', () => {
        if (deadline.aborted) return
        const child = frame.contentWindow
        if (!child) return reject(unavailable())
        try {
          // Opaque origins require "*". This transfers the port only to our
          // frame; replies come exclusively through the paired port.
          child.postMessage({ type: 'draw', source, palette }, '*', [port2])
        } catch {
          reject(unavailable())
        }
      }, { once: true })
      frame.srcdoc = frameDocument()
      document.body.append(frame)
    })
  } finally {
    deadline.removeEventListener('abort', abort)
    port1.close()
    port2.close()
    frame.remove()
  }
}

interface DrawJob {
  key: string
  source: string
  palette: DiagramPalette
  controller: AbortController
  readers: number
  result: Promise<string>
  resolve: (url: string) => void
  reject: (reason: unknown) => void
}

const jobs = new Map<string, DrawJob>()
const queued = new Set<DrawJob>()
let active = 0

const pump = (): void => {
  while (active < MAX_ACTIVE_DRAWS && queued.size > 0) {
    const job = queued.values().next().value!
    queued.delete(job)
    active++
    void drawInFrame(job.source, job.palette, job.controller.signal).then(url => {
      if (!job.controller.signal.aborted) {
        cache.set(job.key, url)
        if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!)
      }
      job.resolve(url)
    }, job.reject).finally(() => {
      if (jobs.get(job.key) === job) jobs.delete(job.key)
      active--
      pump()
    })
  }
}

export const renderDiagram = async (source: string, palette: DiagramPalette, signal: AbortSignal): Promise<string> => {
  signal.throwIfAborted()
  if (source.length > MAX_DIAGRAM_SOURCE) throw unavailable()
  const key = JSON.stringify([source, palette])
  const cached = cache.get(key)
  if (cached !== undefined) {
    cache.delete(key)
    cache.set(key, cached)
    return cached
  }

  let job = jobs.get(key)
  if (!job) {
    let resolve!: DrawJob['resolve']
    let reject!: DrawJob['reject']
    const result = new Promise<string>((accept, refuse) => { resolve = accept; reject = refuse })
    job = { key, source, palette, controller: new AbortController(), readers: 0, result, resolve, reject }
    jobs.set(key, job)
    queued.add(job)
  }
  const shared = job
  shared.readers++
  let abort = () => {}
  try {
    return await new Promise<string>((resolve, reject) => {
      abort = () => reject(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
      void shared.result.then(resolve, reject)
      pump()
    })
  } finally {
    signal.removeEventListener('abort', abort)
    shared.readers--
    if (shared.readers === 0 && signal.aborted && jobs.get(key) === shared) {
      jobs.delete(key)
      if (queued.delete(shared)) shared.reject(signal.reason)
      else shared.controller.abort(signal.reason)
    }
  }
}
