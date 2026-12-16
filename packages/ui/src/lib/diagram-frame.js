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
  const muted = blend(palette.ink, 0.04)
  const wire = blend(palette.ink, 0.38)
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
    // One row of names is enough at this height, and a ring leaves its shares quiet.
    sequence: { mirrorActors: false },
    pie: { donutHole: 0.6, textPosition: 0.8 },
    gantt: { axisFormat: '%b %-d' },
    // The app's card shape. The library draws label backgrounds half
    // transparent, so a line would show through the words.
    themeCSS: `
      .node rect, .cluster rect, rect.actor, rect.note, rect.basic { rx: 10px; ry: 10px; }
      .node polygon, .node path { stroke-linejoin: round; }
      .edgeLabel rect, .edgeLabel .label rect { opacity: 1; fill: ${palette.background}; }
      .marker { stroke-width: 1px; }
      .marker circle { fill: ${palette.background}; }
      .grid .tick line { stroke: ${edge}; }
      .node rect, .node polygon, .node circle.basic, rect.actor, rect.basic, rect.task, .node .outer-path { filter: drop-shadow(0 1px 2px rgb(0 0 0 / ${palette.dark ? 0.35 : 0.08})); }
      .nodeLabel, .node .label text, text.actor, text.actor > tspan { font-weight: 500; }
      .edgeLabel text, .edgeLabel tspan, .messageText, .members-group text, .methods-group text, .members-group tspan, .methods-group tspan, .grid .tick text, .sectionTitle, .noteText, .noteText > tspan { fill: ${palette.line}; font-weight: 400; }
      .edgeLabel text, .messageText { font-size: 13px; }
      rect.note { fill: ${muted}; stroke: none; }
      .task { rx: 6px; ry: 6px; }
      .pieTitleText, .titleText { font-weight: 600; font-size: 14px; }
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
      lineColor: wire,
      edgeLabelBackground: palette.background,
      useGradient: false,
      dropShadow: 'none',
      textColor: palette.ink,
      signalColor: wire,
      rowOdd: palette.node,
      rowEven: muted,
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
      // The larger view has its own surface, so the drawing brings the ground it
      // was colored for. An image does not paint its root's CSS background.
      const root = parsed.documentElement
      const { x, y, width, height } = root.viewBox.baseVal
      const ground = parsed.createElementNS(root.namespaceURI, 'rect')
      for (const [name, value] of Object.entries({ x, y, width, height })) ground.setAttribute(name, value)
      ground.style.fill = palette.background
      ground.dataset.diagramGround = ''
      root.prepend(ground)
      const drawing = new XMLSerializer().serializeToString(root)
      port.postMessage(title ? { svg: drawing, title } : { svg: drawing })
    } catch {
      port.postMessage({ failed: true })
    } finally {
      scratch.replaceChildren()
    }
  }

  port.onmessage = ({ data }) => { void draw(data?.source) }
  void draw(event.data.source)
})
