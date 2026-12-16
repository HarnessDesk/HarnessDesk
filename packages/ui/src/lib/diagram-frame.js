// Loaded as a classic script in the opaque renderer document.
addEventListener('message', function connect(event) {
  if (event.source !== parent || event.data?.type !== 'draw' || event.ports.length !== 1) return
  removeEventListener('message', connect)
  const [port] = event.ports
  const { mermaid } = globalThis
  const { palette } = event.data
  // The library derives colors from opaque values, while the app's edges are
  // translucent. Resolve both, and the share of ink in a fill, to plain RGB.
  const pixel = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
  const blend = (color, opacity = 1) => {
    pixel.globalAlpha = 1
    pixel.fillStyle = palette.background
    pixel.fillRect(0, 0, 1, 1)
    pixel.globalAlpha = opacity
    pixel.fillStyle = color
    pixel.fillRect(0, 0, 1, 1)
    return `rgb(${[...pixel.getImageData(0, 0, 1, 1).data.slice(0, 3)].join(', ')})`
  }
  const edge = blend(palette.edge)
  // Neighbouring slices alternate light and deep. The deepest still leaves
  // the ink on it readable in both themes.
  const slices = [0.3, 0.12, 0.22, 0.06, 0.26, 0.16, 0.09, 0.28, 0.14, 0.24, 0.07, 0.19]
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
    look: 'classic',
    // A state's label starts at the left of its box, so the box fits the words.
    state: { minNodeWidth: 0 },
    // Short dates keep a schedule's axis from running together.
    gantt: { axisFormat: '%b %-d' },
    // The app's card shape. The library draws label backgrounds half
    // transparent, so a line would show through the words.
    themeCSS: `
      .node rect, .cluster rect, rect.actor, rect.note, rect.basic { rx: 8px; ry: 8px; }
      .node polygon, .node path { stroke-linejoin: round; }
      .edgeLabel rect, .edgeLabel .label rect { opacity: 1; fill: ${palette.background}; }
      .marker { stroke-width: 1px; }
      .grid .tick line { stroke: ${edge}; }
    `,
    themeVariables: {
      darkMode: palette.dark,
      background: palette.background,
      primaryColor: palette.node,
      primaryTextColor: palette.ink,
      primaryBorderColor: edge,
      nodeBorder: edge,
      clusterBkg: palette.background,
      clusterBorder: edge,
      actorBorder: edge,
      actorLineColor: edge,
      noteBkgColor: palette.background,
      noteBorderColor: edge,
      noteTextColor: palette.ink,
      activationBkgColor: palette.background,
      activationBorderColor: edge,
      lineColor: palette.line,
      edgeLabelBackground: palette.background,
      useGradient: false,
      dropShadow: 'none',
      textColor: palette.ink,
      signalColor: palette.line,
      rowOdd: palette.node,
      rowEven: palette.background,
      labelBackgroundColor: palette.background,
      sectionBkgColor: blend(palette.ink, 0.04),
      sectionBkgColor2: blend(palette.ink, 0.04),
      altSectionBkgColor: palette.background,
      gridColor: edge,
      taskBkgColor: palette.node,
      taskBorderColor: edge,
      activeTaskBkgColor: blend(palette.ink, 0.12),
      activeTaskBorderColor: edge,
      doneTaskBkgColor: blend(palette.ink, 0.22),
      doneTaskBorderColor: edge,
      taskTextColor: palette.ink,
      taskTextOutsideColor: palette.ink,
      taskTextDarkColor: palette.ink,
      taskTextLightColor: palette.ink,
      ...Object.fromEntries(slices.map((share, index) => [`pie${index + 1}`, blend(palette.ink, share)])),
      pieOpacity: 1,
      pieStrokeColor: palette.background,
      pieStrokeWidth: '2px',
      pieOuterStrokeWidth: '0px',
      pieSectionTextColor: palette.ink,
      pieLegendTextColor: palette.ink,
      pieTitleTextColor: palette.ink,
      fontFamily: palette.font,
      fontSize: palette.size,
    },
  }
  try {
    mermaid.initialize({ ...config, secure: [...Object.keys(config), 'secure', 'fontSize', 'dompurifyConfig'] })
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
