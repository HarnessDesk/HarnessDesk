import mermaid from 'mermaid'

import { MAX_DIAGRAM_SOURCE, type DiagramPalette } from './diagram-source'

export type DrawInFrame = (source: string, palette: DiagramPalette) => Promise<string>

// This entry is evaluated in the scratch document so renderers that look up
// SVG nodes through the global document cannot reach the application's DOM.
const draw: DrawInFrame = async (source, palette) => {
  mermaid.initialize({
    securityLevel: 'strict',
    htmlLabels: false,
    startOnLoad: false,
    suppressErrorRendering: true,
    logLevel: 'fatal',
    maxTextSize: MAX_DIAGRAM_SOURCE,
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
  return svg
}

Object.assign(window, { drawReplyDiagram: draw })
