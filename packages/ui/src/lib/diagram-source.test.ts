import { expect, it } from 'vitest'

import { prepareDiagram } from './diagram-source'

it('keeps textual breaks and comparisons while removing complete presentation and click statements', () => {
  const prepared = prepareDiagram([
    'flowchart LR',
    'A["Check<br>Count<br/>Limit<br />x < y; style is a word"]:::step --> B',
    'classDef step fill:#abc; style B fill:#def',
    'linkStyle 0 stroke:#123',
    'click A "https://example.com"',
    'B --> C',
  ].join('\n'))
  expect(prepared?.code).toContain('Check<br/>Count<br/>Limit<br/>x')
  expect(prepared?.code).toContain('; style is a word')
  expect(prepared?.code).toContain('B --> C')
  expect(prepared?.code).not.toMatch(/:::step|classDef|linkStyle|click A|style B/)
})

it('keeps directive text in a label and discards only real directives', () => {
  const prepared = prepareDiagram('%%{init: {"theme":"dark"}}%%\nflowchart LR\nA["Keep %%{init: sample}%% here"] --> B')
  expect(prepared?.code).toContain('Keep ')
  expect(prepared?.code).toContain('init: sample')
  expect(prepared?.code).toContain(' here')
  expect(prepared?.code).not.toContain('dark')
})

it('reads the title without ending front matter inside a block scalar', () => {
  expect(prepareDiagram('---\ntitle: |\n  Delivery path\n  ---\n  Today\nconfig:\n  theme: dark\n---\nflowchart LR\nA --> B')).toEqual({
    alt: 'Diagram: Delivery path',
    code: 'flowchart LR\nA --> B',
  })
})

it.each([
  'flowchart LR\nA@{ "img": "https://example.com/image.png" }',
  "flowchart LR\nA@{ 'icon': 'sample' }",
  'flowchart LR\nA@{ shape: rect, unexpected: yes }',
  'flowchart LR\nA@{ "shape": "icon" }',
  'sequenceDiagram\nparticipant "A@{ "type": "actor" }"',
  'flowchart LR\nA@{ shape: rect',
  '---\ntitle: |\n  Delivery path\n  ---\nflowchart LR\nA --> B',
  '%%{init: {}\nflowchart LR\nA --> B',
  'flowchart LR; click A "https://example.com',
  'flowchart LR\nA["Break<br id=x>"]',
  'flowchart LR\nA["Tag<em class=x\n id=y>text"]',
  'flowchart LR\nA["[label](https://example.com)"]',
  'flowchart LR\nA["text"] --> B\nlinks A: {"Name": "https://example.com"}',
  'sequenceDiagram\nNote over A: Comment; LiNkS A: {"Name": "https://example.com"}',
  'sequenceDiagram\nLINK A: Name @ https://example.com',
])('refuses resource, malformed or ambiguous input %#', source => {
  expect(prepareDiagram(source)).toBeUndefined()
})

it('re-emits the validated shape field from a quoted metadata key', () => {
  expect(prepareDiagram('flowchart TD\nA@{ "shape": "rect" } --> B')?.code).toContain('A@{ shape: rect } --> B')
})

it('keeps quoted title punctuation and removes an interpolation statement', () => {
  const source = '---\ntitle: "Delivery #3" # comment\n---\nflowchart TD\nA --> B; linkStyle 0 interpolate basis'
  expect(prepareDiagram(source)).toEqual({ code: 'flowchart TD\nA --> B\n', alt: 'Diagram: Delivery #3' })
})
