import frameScript from './diagram-frame.ts?worker&url'
import type { DrawInFrame } from './diagram-frame'
import type { DiagramPalette } from './diagram-source'

const CACHE_SIZE = 16
const MAX_SVG_SIZE = 512_000
const cache = new Map<string, string>()

// Only the local entry script and its imports may run in the scratch document.
// A diagram cannot load stylesheets, images or fonts while the library lays it out.
const frameDocument = (nonce: string) => `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}' 'strict-dynamic'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>Diagram</title>`

export const renderDiagram = async (source: string, palette: DiagramPalette, signal: AbortSignal): Promise<string> => {
  signal.throwIfAborted()
  const key = JSON.stringify([source, palette])
  const cached = cache.get(key)
  if (cached !== undefined) {
    cache.delete(key)
    cache.set(key, cached)
    return cached
  }

  const deadline = AbortSignal.any([signal, AbortSignal.timeout(8000)])
  const frame = document.createElement('iframe')
  const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))))
  frame.dataset.diagramRenderer = ''
  frame.title = 'Diagram renderer'
  frame.inert = true
  frame.tabIndex = -1
  frame.setAttribute('aria-hidden', 'true')
  frame.style.cssText = 'position:fixed; left:-1000px; top:0; width:800px; height:600px; visibility:hidden'
  frame.srcdoc = frameDocument(nonce)

  let abort: () => void = () => {}
  try {
    const drawing = new Promise<string>((resolve, reject) => {
      abort = () => reject(deadline.reason)
      deadline.addEventListener('abort', abort, { once: true })
      frame.onload = () => {
        const child = frame.contentWindow as (Window & { drawReplyDiagram?: DrawInFrame }) | null
        const scratch = frame.contentDocument
        if (!child || !scratch) {
          reject(new Error('Diagram renderer is unavailable.'))
          return
        }
        const script = scratch.createElement('script')
        script.type = 'module'
        script.nonce = nonce
        script.src = new URL(frameScript, document.baseURI).href
        script.onerror = () => reject(new Error('Diagram renderer did not load.'))
        script.onload = () => {
          if (!child.drawReplyDiagram) {
            reject(new Error('Diagram renderer did not start.'))
            return
          }
          void child.drawReplyDiagram(source, palette).then(resolve, reject)
        }
        scratch.head.append(script)
      }
      document.body.append(frame)
    })
    const svg = await drawing
    deadline.throwIfAborted()
    if (!svg.startsWith('<svg ') || svg.length > MAX_SVG_SIZE) throw new Error('Diagram image is unavailable.')
    const url = `data:image/svg+xml,${encodeURIComponent(svg)}`
    cache.set(key, url)
    if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!)
    return url
  } finally {
    deadline.removeEventListener('abort', abort)
    frame.remove()
  }
}
