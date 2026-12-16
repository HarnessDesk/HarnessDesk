import { expect, it } from 'vitest'

import { diagramAlt, hasDiagramColors, supportsDiagram } from './diagram-source'

it.each([
  'flowchart LR; A --> B',
  '%% A comment\n%%{init: {"theme":"dark"}}%%\nsequenceDiagram\nA->>B: Read',
  '---\ntitle: |\n  Delivery path\n  ---\n  Today\n---\nclassDiagram\nA --> B',
  '  ---\n  title: |\n    Delivery path\n    ---\n  ---\n  classDiagram\n  A --> B',
  'stateDiagram-v2\n[*] --> Draft',
  'erDiagram\nA ||--o{ B : owns',
  'gantt\ntitle Dates',
  'pie showData\n"Slice" : 1',
])('allows the first diagram keyword after leading metadata %#', source => {
  expect(supportsDiagram(source)).toBe(true)
})

it.each([
  'mindmap\n  flowchart LR',
  '%%{init: {}\nflowchart LR',
  '---\ntitle: Missing delimiter\nflowchart LR',
  'flowchart LR\n' + 'a'.repeat(20_000),
])('rejects an unsupported prefix or oversized source %#', source => {
  expect(supportsDiagram(source)).toBe(false)
})

it('uses a title without stray quotes', () => {
  expect(diagramAlt('flowchart LR\naccTitle: Delivery path')).toBe('Diagram: Delivery path')
  expect(diagramAlt('gantt\ntitle 100%% complete')).toBe('Diagram: 100%% complete')
  expect(diagramAlt('flowchart LR\naccTitle: "Unclosed')).toBe('Diagram')
  expect(diagramAlt('flowchart LR', '"Delivery path"')).toBe('Diagram: Delivery path')
  expect(diagramAlt('---\ntitle: "Unclosed\n---\nflowchart LR')).toBe('Diagram')
})

it.each(['style A fill:blue', 'classDef A fill:blue', 'linkStyle 0 stroke:blue'])('recognizes author style lines', style => {
  expect(hasDiagramColors('flowchart LR\n  ' + style)).toBe(true)
  expect(hasDiagramColors('flowchart LR\nA --> B; ' + style)).toBe(true)
})
