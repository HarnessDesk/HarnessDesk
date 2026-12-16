// Loaded as a classic script in the opaque renderer document.
addEventListener('message', async function draw(event) {
  if (event.source !== parent || event.data?.type !== 'draw' || event.ports.length !== 1) return
  removeEventListener('message', draw)
  const [port] = event.ports
  const { source, palette } = event.data
  try {
    if (typeof source !== 'string' || source.length > 20_000) throw new Error()
    const { mermaid } = globalThis
    mermaid.initialize({
      securityLevel: 'strict',
      htmlLabels: false,
      startOnLoad: false,
      suppressErrorRendering: true,
      logLevel: 'fatal',
      maxTextSize: 20_000,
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
    })
    const { svg } = await mermaid.render('reply-diagram', source)
    port.postMessage(svg.length <= 512_000 ? { svg } : { failed: true })
  } catch {
    port.postMessage({ failed: true })
  } finally {
    port.close()
  }
})
