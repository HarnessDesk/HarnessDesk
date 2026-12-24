import { FlowGraph, Text } from '../design'
import type { FlowOverlay } from '../lib/flow-overlay'
import { FLOW_GRAPH_SCENES, flowGraphModel, type FlowGraphScene } from './flow-graph-fixture'
import { COMPLEX_FLOWS, complexFlowRun, type ComplexFlow } from './flow-complex-fixture'
import { RunWorkspaceExample } from './frames-run-view'
import { BrandMark } from '../components/BrandIcons'

const TITLES: Readonly<Record<FlowGraphScene, string>> = {
  blueprint: 'A Flow whose Run has been seated',
  straight: 'A straight Flow',
  loop: 'A loop that ends when the review does',
  'fan-out': 'A step that opens three seats at once',
  person: 'A person at the gate',
  positions: 'A Flow with positions of its own',
  long: 'A long Flow',
  legacy: 'A Flow in the older format',
  empty: 'A Flow with no steps',
}

const COMPLEX_TITLES: Readonly<Record<ComplexFlow, string>> = {
  release: 'Ten steps, two loops, three reviewers at once',
  triage: 'Three ways out of the first step',
  migration: 'Eleven steps, waiting for a person',
  contest: 'Four writers at once',
  incident: 'Two repairs that meet again',
  nested: 'Loops inside loops, finished',
}
const NOW = Date.UTC(2026, 0, 5, 10)
/** Every seat's mark, by the maker its name begins with. */
const facesOf = (overlay: FlowOverlay) => new Map([...overlay.steps.values()].flatMap(step => step.seats)
  .map(seat => [seat, <BrandMark key={seat} brand={seat.startsWith('alpha') ? 'codex' : 'claude'} size={16} />]))

/** `/preview.html?flow-graph=complex`: Flows with more in them than the shipped ones, each with a Run partway along. */
const ComplexFlowFrames = () => (
  <div className="flex flex-col gap-8 p-4">
    {COMPLEX_FLOWS.map(scene => {
      const { model, overlay } = complexFlowRun(scene, NOW)
      return <section key={scene} id={`flow-complex-${scene}`} className="flex flex-col gap-4">
        <Text role="section">{COMPLEX_TITLES[scene]}</Text>
        <FlowGraph model={model} overlay={overlay} now={NOW} faces={facesOf(overlay)} listPlacement="summary" />
      </section>
    })}
  </div>
)

/** The real drawing of each kind of Flow: the catalogue and the preview mount the same pattern. */
export const FlowGraphBoard = () => (
  <div className="flex flex-col gap-8">
    {FLOW_GRAPH_SCENES.map(scene => (
      <section key={scene} data-catalog-state={scene === 'empty' ? 'empty' : 'default'} data-flow-scene={scene} className="flex flex-col gap-2">
        <Text role="section">{TITLES[scene]}</Text>
        <FlowGraph model={flowGraphModel(scene)} />
      </section>
    ))}
    <section data-flow-scene="narrow" className="flex max-w-sm flex-col gap-2">
      <Text role="section">A narrow pane: one step on a line</Text>
      <FlowGraph model={flowGraphModel('blueprint')} />
    </section>
  </div>
)

/** `/preview.html?flow-graph` — every scene alone, then the Run's Flow tab, wide and narrow. */
export const FlowGraphFrames = () => new URLSearchParams(window.location.search).get('flow-graph') === 'complex' ? <ComplexFlowFrames /> : (
  <div className="flex flex-col gap-8 p-4">
    {FLOW_GRAPH_SCENES.map(scene => (
      <section key={scene} id={`flow-graph-${scene}`} className="flex flex-col gap-2">
        <Text role="section">{TITLES[scene]}</Text>
        <FlowGraph model={flowGraphModel(scene)} />
      </section>
    ))}
    <section id="flow-graph-narrow" className="flex w-80 flex-col gap-2">
      <Text role="section">A narrow pane: one step on a line</Text>
      <FlowGraph model={flowGraphModel('blueprint')} />
    </section>
    <section id="flow-graph-run" className="flex h-176 flex-col"><RunWorkspaceExample scene="running" view="flow" /></section>
    <section id="flow-graph-run-narrow" className="flex h-176 max-w-sm flex-col"><RunWorkspaceExample scene="narrow" view="flow" /></section>
  </div>
)
