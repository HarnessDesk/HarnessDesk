// Loaded as a classic script in the opaque renderer document.
addEventListener('message', function connect(event) {
  if (event.source !== parent || event.data?.type !== 'draw' || event.ports.length !== 1) return
  removeEventListener('message', connect)
  const [port] = event.ports
  const { mermaid } = globalThis
  const { palette } = event.data
  const config = {
    securityLevel: 'strict',
    htmlLabels: false,
    startOnLoad: false,
    suppressErrorRendering: true,
    logLevel: 'fatal',
    maxTextSize: 20_000,
    maxEdges: 500,
    theme: 'base',
    fontFamily: palette.font,
    themeVariables: {
      darkMode: palette.dark,
      background: palette.background,
      primaryColor: palette.node,
      primaryTextColor: palette.ink,
      primaryBorderColor: palette.line,
      lineColor: palette.line,
      textColor: palette.ink,
      fontFamily: palette.font,
      fontSize: palette.size,
    },
  }
  try {
    mermaid.initialize({ ...config, secure: [...Object.keys(config), 'secure', 'themeCSS', 'fontSize', 'dompurifyConfig'] })
  } catch {
    port.postMessage({ unavailable: true })
    return
  }
  const scratch = document.body.appendChild(document.createElement('div'))

  async function draw(source) {
    try {
      if (typeof source !== 'string' || source.length > config.maxTextSize) throw new Error()
      const { svg } = await mermaid.render('reply-diagram', source, scratch)
      if (svg.length > 512_000) throw new Error()
      const parsed = new DOMParser().parseFromString(svg, 'image/svg+xml')
      const title = parsed.querySelector('svg > title, svg > .titleText, svg > .pieTitleText')?.textContent?.trim().slice(0, 160)
      port.postMessage(title ? { svg, title } : { svg })
    } catch {
      port.postMessage({ failed: true })
    } finally {
      scratch.replaceChildren()
    }
  }

  port.onmessage = ({ data }) => { void draw(data?.source) }
  void draw(event.data.source)
})
