const flow = (body: string) => 'flowchart LR\n' + body
const sequence = (body: string) => 'sequenceDiagram\n' + body
const state = (body: string) => 'stateDiagram-v2\n[*] --> Draft\n' + body
const stateNote = (body: string) => state('note right of Draft\n' + body + '\nend note')
const gantt = (body: string, title = 'Release schedule') =>
  'gantt\ntitle ' + title + '\ndateFormat YYYY-MM-DD\nsection Delivery\n' + body
const task = (label: string) => label + ' :a1, 2026-12-10, 2d'
const branch = (label: string) => sequence('alt ' + label + '\nA->>B: Continue\nend')

// The review's 32 refusals, then its five drawings that lost text.
export const reviewDiagrams: ReadonlyArray<readonly [source: string, ...labels: string[]]> = [
  [flow('A["List<String>"] --> B'), 'List<String>'],
  [sequence('A->>B: List<String>'), 'List<String>'],
  ['classDiagram\nA --> B : List<String>', 'List<String>'],
  [sequence('loop List<String>\nA->>B: Continue\nend'), 'List<String>'],
  [flow('A["List&lt;String&gt;"] --> B'), 'List<String>'],
  [flow('A["List#60;String#62;"] --> B'), 'List<String>'],
  [stateNote('First<br/>Second\nThird'), 'First', 'Second', 'Third'],
  [branch('First<br/>Second'), 'First', 'Second'],
  [sequence('participant A as First<br/>Second\nA->>B: Continue'), 'First', 'Second'],
  [flow('A["First<BR/>Second"] --> B'), 'First', 'Second'],
  [flow('call-->B'), 'call'],
  [flow('link --> B'), 'link'],
  [flow('href-->B'), 'href'],
  [flow('call-service --> link-account'), 'call-service', 'link-account'],
  [sequence('call->>B: Continue'), 'call'],
  [sequence('link->>B: Continue'), 'link'],
  [state('[*] --> call'), 'call'],
  ['erDiagram\nLINK ||--o{ ORDER : places', 'LINK'],
  [gantt(task('Style docs')), 'Style docs'],
  [gantt(task('Link')), 'Link'],
  [gantt(task('link tickets')), 'link tickets'],
  [state('Draft: First<br/>Second\nnote right of Draft\nCall the worker\nend note'), 'Call the worker'],
  [stateNote('Call the worker\nLink the ticket'), 'Call the worker', 'Link the ticket'],
  [stateNote('link to reservation'), 'link to reservation'],
  [gantt(task('A "quote" in a task')), 'A "quote" in a task'],
  [stateNote('A "quote" in a note'), 'A "quote" in a note'],
  [branch('A "quote" in a branch'), 'A "quote" in a branch'],
  [flow('accTitle: A "quote" in a title\nA --> B'), 'A "quote" in a title'],
  [flow('A["items[i] (cached)"] --> B'), 'items[i] (cached)'],
  [flow('A["buffer[i] (stale)"] --> B'), 'buffer[i] (stale)'],
  [flow('A["A [foo](bar)"] --> B'), 'A [foo](bar)'],
  [flow('A@{ shape: rect, label: "Queued" }'), 'Queued'],
  [gantt(task('Style release notes')), 'Style release notes'],
  [gantt('Review :r1, 2026-12-09, 1d\n  ' + task('Style release notes')), 'Style release notes'],
  [gantt(task('Review'), '100%% complete'), '100%% complete'],
  [branch('50%% complete'), '50%% complete'],
  [stateNote('First line\n100%% complete'), '100%% complete'],
]

// These drawings are accepted but the strict SVG renderer consumes the raw
// generic as markup or draws the numeric-entity spelling literally.
export const strictLabelDifferences = new Map([
  [flow('A["List<String>"] --> B'), 'List'],
  ['classDiagram\nA --> B : List<String>', 'List'],
  [flow('A["List#60;String#62;"] --> B'), 'List&#60;String&#62;'],
])

export const hostileDiagrams = [
  flow('A@{ img: "https://diagram-probe.invalid/image.png", label: "Image node" }'),
  flow('A@{ icon: "sample:icon", label: "Icon node" }'),
  flow('A --> B\nstyle A fill:url(https://diagram-probe.invalid/fill.svg)'),
  flow('A --> B\nclick A "https://diagram-probe.invalid/link"'),
  '%%{init: {"securityLevel":"loose","htmlLabels":true,"secure":[],"maxTextSize":1,"theme":"dark","startOnLoad":true}}%%\n' +
    flow('A["Locked configuration"] --> B\nclick A "https://diagram-probe.invalid/config"'),
  flow('A["<script>document.documentElement.dataset.diagramProbe=1</script><img src=\'https://diagram-probe.invalid/label.png\'>"] --> B'),
]
