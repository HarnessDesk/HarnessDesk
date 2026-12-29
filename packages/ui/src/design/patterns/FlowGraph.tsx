import { useContext, useMemo, type ReactNode } from 'react'

import {
  FLOW_FAN_INSET, FLOW_FAN_RISE, FLOW_CARD_W, FLOW_CARD_H, FLOW_GAP, FLOW_ROW_GAP, FLOW_MARGIN, analyseFlow, flowLayout,
} from '../../lib/flow-layout'
import { OLDER_REVIEW, olderReviewTitle, ROLE_KIND_WORDS, stepName, type FlowModel, type FlowStep, type FlowOverlay, type FlowRuleRun, type FlowStepRun } from '../../lib/flow-view'
import { Card } from '../ui/card'
import { FlowControlCard, FlowStepSurface } from '../ui/flow-step'
import { StateMark, type WorkState } from '../ui/state-mark'
import { sanitizeText } from '../../lib/sanitize-text'

import { formatDuration } from '../../lib/duration'
import { AgentIcon } from '../../components/Icons'
import type { Tint } from '../ui/tone'
import { EmptyState } from '../ui/empty-state'
import { ListRows } from '../ui/list-row'
import { FlowWordsContext } from '../../lib/flow-words'
import { FlowDrawing } from './FlowDrawing'
import { FLOW_STEP_KINDS, FlowStepRow, stepEnding } from './FlowStepRow'
import { Chip, Row, RowButton, Rows, SectionHead, Text } from './Settings'
import { IssueMark } from './Menu'
import { FlowCanvas, FLOW_CANVAS_CARD_WIDTH, FLOW_CANVAS_RUN_CARD_HEIGHT, type FlowCanvasNodeProps } from './FlowCanvas'

const durationOf = (run: FlowStepRun | undefined, now: number): string | null => {
  if (!run || run.durationMs === null) return null
  const elapsed = run.since !== null && (run.state === 'working' || run.state === 'waiting') ? Math.max(0, now - run.since) : 0
  const total = run.durationMs + elapsed
  return total > 0 ? formatDuration(total) : null
}
const statusOf = (run: FlowStepRun): string => ({ future: 'Not reached', done: 'Done', working: 'Working', paused: 'Paused', waiting: 'Needs you', blocked: 'Waiting', stopping: 'Stopping', stopped: 'Stopped' })[run.state]

/** Sanitize once for both views, then take file objects only from file activity. */
const activityOf = (run: FlowStepRun | undefined, doing: FlowGraphProps['doing'], words: typeof sanitizeText): { text: string; object: string } => {
  const lines = run?.state === 'working' ? [...new Set(run.seats.flatMap(id => {
    const line = doing?.get(id)
    return line ? [words(line)] : []
  }).filter(Boolean))] : []
  const objects = lines.flatMap(line => {
    const target = /^(?:Read|Reading|Edited|Editing|Wrote|Writing|Created|Creating)\s+(.+)$/i.exec(line)?.[1]
    return target && target !== 'a file' && target !== 'files' ? [target.split(/[/\\]/).at(-1)!] : []
  })
  return { text: lines.join(' · '), object: [...new Set(objects)].join(' · ') }
}
const lineOf = (step: FlowStep, run: FlowStepRun | undefined, object: string, words: typeof sanitizeText): string =>
  (step.kind === 'consent' || step.kind === 'job') && run?.line ? words(run.line)
    : step.kind === 'person' && (!run || run.state === 'future') ? 'Planned decision'
    : step.kind === 'person' && run?.state === 'waiting' ? `Choices: ${words(run.line ?? step.line).replaceAll(' · ', ' or ')}`
    : run?.state === 'working' ? object || ROLE_KIND_WORDS[step.kind] : run?.state === 'stopped' || run?.state === 'stopping' ? statusOf(run) : words(run?.line ?? step.line)

/** A working Agent shows an activity object; otherwise its line keeps the command or ceiling title. */
const titleOf = (step: FlowStep, run: FlowStepRun | undefined, object: string, words: typeof sanitizeText): string =>
  step.kind === 'agent' && run?.state === 'working' ? lineOf(step, run, object, words) : sanitizeText(step.title ?? lineOf(step, run, object, words))

/** What a step in a Run says about itself: the state in a word, then how far along it is, or how long it took. */
const standingOf = (step: FlowStep, run: FlowStepRun, now: number, words: typeof sanitizeText): { readonly mark: WorkState; readonly says: string; readonly details: readonly string[] } => {
  const time = durationOf(run, now), again = run.runs !== null && run.runs > 1 ? `×${run.runs}` : null
  const line = (mark: WorkState, says: string, detail: string | null = null) => ({ mark, says, details: [detail, again].flatMap(part => part ?? []) })
  switch (run.state) {
    case 'future': return { mark: 'quiet', says: 'Not started', details: [] }
    case 'working': return line('working', 'Working', run.answers ? `${run.answers.done} of ${run.answers.total}` : time)
    case 'paused': return line('quiet', 'Paused')
    case 'waiting': return line('needs', 'Needs you', time)
    case 'stopping': return line('working', 'Stopping')
    case 'blocked': return line('quiet', 'Waiting', time)
    case 'done': case 'stopped': {
      const ending = stepEnding(run, step, words)
      return line(ending.failed ? 'failed' : run.state === 'done' ? 'done' : 'quiet', ending.word, time)
    }
  }
}

/** A step's one line before a Run: what it runs or may do. A person's outcomes read as if one had already happened, so theirs stays a plan. */
const planOf = (step: FlowStep, words: typeof sanitizeText): string => (step.kind === 'person' ? 'Planned decision' : words(step.line))

export interface FlowGraphProps {
  readonly model: FlowModel
  readonly overlay?: FlowOverlay
  /** Controls inside the steps themselves: such a Flow stands on the canvas, whose cards take their controls' height. */
  readonly stepContent?: ReadonlyMap<string, ReactNode>
  readonly cardHeight?: number
  readonly selectedRule?: string | null
  readonly onSelectRule?: (rule: string) => void
  readonly selectedStep?: string | null
  readonly onSelectStep?: (step: string) => void
  readonly faces?: ReadonlyMap<string, ReactNode>
  readonly faceTints?: ReadonlyMap<string, Tint>
  readonly doing?: ReadonlyMap<string, string | null>
  readonly now?: number
  readonly title?: string
  /** The canvas's own zoom tools, for a Flow with `stepContent`. */
  readonly showControls?: boolean
  readonly inert?: boolean
  /** False: a drawing beside the form that sets it, out of the Tab order. */
  readonly tabStops?: boolean
  /** The Steps and Rules list under the drawing (`below`), or only as its text alternative (`summary`). */
  readonly listPlacement?: 'below' | 'summary'
}

/** At most this many faces stand on a step's card; the cards behind it already say there are more. */
const FACES_SHOWN = 3

/** A Flow: its steps and rules at reading size, with a Run's recorded state on them, and the same in words. */
export const FlowGraph = (props: FlowGraphProps) => {
  const words = useContext(FlowWordsContext)
  const { model, overlay, selectedStep, onSelectStep, selectedRule, onSelectRule, faces, doing, now = Date.now(), title, inert, tabStops = true, stepContent, listPlacement = 'below' } = props
  if (model.steps.length === 0) return <Text role="muted" as="p" data-slot="flow-graph">This Flow has no steps.</Text>
  const stepsById = new Map(model.steps.map(step => [step.id, step]))
  const card = (id: string): ReactNode => {
    const step = stepsById.get(id)!, run = overlay?.steps.get(id)
    const { Mark } = FLOW_STEP_KINDS[step.kind]
    const seats = step.kind === 'agent' ? run?.seats ?? [] : []
    const standing = run && standingOf(step, run, now, words)
    const older = run?.olderReview
    const mark = standing && <StateMark state={standing.mark} details={standing.details} title={[[standing.says, ...standing.details].join(' · '), activityOf(run, doing, words).text || (run.state === 'blocked' ? 'Waiting for evidence' : '')].filter(Boolean).join('\n')}>{standing.says}</StateMark>
    const line = mark
      ? older ? <span className="flex min-w-0 flex-col items-start">{mark}<span title={olderReviewTitle(older)}><Chip size="sm" tone="warning" variant="quiet">{OLDER_REVIEW}</Chip></span></span> : mark
      : <Text role="meta" truncate title={sanitizeText(step.title ?? planOf(step, words))}>{planOf(step, words)}</Text>
    // A step nobody has started is only a name: its marks arrive with whoever takes it.
    return <div data-slot="flow-step" data-step={id} data-kind={step.kind} data-state={run?.state} data-selected={selectedStep === id || undefined} className="h-full">
      <FlowStepSurface state={run?.state} selected={selectedStep === id} name={step.name} about={step.about} line={line}
        label={[step.name, ...(standing ? [standing.says, ...standing.details] : [planOf(step, words)]), older && OLDER_REVIEW].filter(Boolean).join(', ')} tabIndex={tabStops ? undefined : -1}
        onSelect={onSelectStep && (() => onSelectStep(id))}
        marks={run?.state === 'future' ? undefined : seats.length > 0
          ? seats.slice(0, FACES_SHOWN).map(seat => <span key={seat} aria-hidden="true" className="inline-flex size-4 items-center justify-center [&_svg]:size-4">{faces?.get(seat) ?? <AgentIcon size={16} />}</span>)
          : <Mark size={16} />} />
    </div>
  }
  return (
    /* A floating rail lies over the right of the page (#2353). Text under it
       comes back when it is put away; a drawing fitted to its box does not,
       so the drawing's box stops where the rail begins. */
    <div data-slot="flow-graph" style={{ containerType: 'inline-size', marginInlineEnd: 'min(var(--frame-rail-cover, 0px), 50%)' }} className="flex min-h-0 min-w-0 flex-1 flex-col gap-4">
      {stepContent ? <FlowControls {...props} stepContent={stepContent} /> : <FlowDrawing model={model} label={title ?? model.name} inert={inert} tabStops={tabStops} node={card}
          onSelectLine={onSelectRule && (edge => onSelectRule(selectedRule && edge.rules.includes(selectedRule) ? selectedRule : edge.rules[0]!))}
          line={edge => {
            const runs = edge.rules.flatMap((id): FlowRuleRun[] => { const run = overlay?.rules.get(id); return run ? [run] : [] })
            const count = runs.reduce((sum, run) => sum + run.count, 0)
            // A line two rules share says, in a Run, only the outcome that took it, not every word that could have.
            const taken = edge.rules.filter(id => (overlay?.rules.get(id)?.count ?? 0) > 0)
            const word = taken.length > 0 && taken.length < edge.rules.length
              ? [...new Set(taken.flatMap(id => model.rules.find(rule => rule.id === id)?.word ?? []))].join(' / ') : undefined
            return {
              state: overlay ? count > 0 ? 'travelled' : 'future' : undefined, count, word,
              current: runs.some(run => run.current), selected: selectedRule != null && edge.rules.includes(selectedRule),
              // The drawing leaves out a word that decides nothing (one way on); a screen reader still hears it.
              label: [`${stepsById.get(edge.from)?.name} to ${stepsById.get(edge.to)?.name}`, [...new Set(edge.rules.flatMap(id => model.rules.find(rule => rule.id === id)?.word ?? []))].join(' / ')].filter(Boolean).join(': '),
            }
          }} />}
      <FlowWords {...props} listPlacement={listPlacement} />
    </div>
  )
}

/** A Flow whose steps hold controls: the canvas gives each card the height its controls need, and room to pan. */
const FlowControls = ({ model, stepContent, cardHeight = FLOW_CANVAS_RUN_CARD_HEIGHT, selectedStep, onSelectStep, title, showControls, inert, tabStops }: FlowGraphProps & { readonly stepContent: ReadonlyMap<string, ReactNode> }) => {
  const layout = useMemo(() => flowLayout(model), [model])
  const stepsById = new Map(model.steps.map(step => [step.id, step]))
  const xScale = (FLOW_CANVAS_CARD_WIDTH + FLOW_GAP) / (FLOW_CARD_W + FLOW_GAP)
  const yScale = (cardHeight + FLOW_ROW_GAP) / (FLOW_CARD_H + FLOW_ROW_GAP)
  const extent = Math.ceil(layout.height * yScale + FLOW_MARGIN)
  const controlsSpace = showControls !== false && !inert ? ' + var(--hd-space-8)' : ''
  /* The drawing sits in a form, under the fields it configures, so it takes
     the height the plan needs, not the scaled layout's: only the rows grow
     with the card, the lanes above and below them do not, and a plan wider
     than the form is drawn smaller, down to the canvas's least zoom. */
  const topRow = Math.min(...layout.nodes.map(node => node.box.y))
  const lastRow = Math.max(...layout.nodes.map(node => node.box.y))
  const below = layout.height - Math.max(...layout.nodes.map(node => node.box.y + node.box.h))
  const planHeight = Math.ceil(topRow + (lastRow - topRow) * yScale + cardHeight + below)
  const planWidth = layout.width * xScale + FLOW_MARGIN
  const height = `calc(clamp(${Math.ceil(planHeight * 0.8)}px, 100cqw * ${(planHeight / planWidth).toFixed(4)}, ${Math.min(planHeight, extent)}px)${controlsSpace} + var(--hd-space-8))`
  const nodes = layout.nodes.map(node => {
    const step = stepsById.get(node.id)!, selected = selectedStep === node.id
    return {
      id: node.id, position: { x: node.box.x * xScale, y: node.box.y * yScale },
      size: { width: FLOW_CANVAS_CARD_WIDTH, height: cardHeight },
      data: { name: step.name, kind: step.kind }, selected,
      stateSlot: <div data-slot="flow-step" data-step={step.id} data-kind={step.kind} data-selected={selected || undefined} className="relative h-full w-full">
        {/* The cards behind the front one, farthest first, so a count reads without a number. */}
        {Array.from({ length: node.fan }, (_, index) => node.fan - index).map(depth => (
          <Card key={depth} spacing="flush" aria-hidden="true" data-behind="" className="absolute"
            style={{ left: depth * FLOW_FAN_INSET, right: depth * FLOW_FAN_INSET, top: -depth * FLOW_FAN_RISE, height: cardHeight }} />
        ))}
        <FlowControlCard selected={selected}>
          {stepContent.has(step.id)
            ? <div className="nodrag nopan nowheel min-w-0 h-full" onClick={event => event.stopPropagation()} onPointerDown={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>{stepContent.get(step.id)}</div>
            : <FlowPlainStep step={step} />}
        </FlowControlCard>
      </div>,
    }
  })
  const edges = layout.edges.map(edge => ({ id: edge.id, source: edge.from, target: edge.to, loop: edge.kind === 'loop', label: edge.label?.text }))
  return <div data-slot="flow-drawing" className="min-h-0 flex-1" style={{ height, flex: 'none' }}>
    <FlowCanvas nodes={nodes} edges={edges} minZoom={0.8} readOnly attributionBelow title={title} showControls={showControls} inert={inert} tabStops={tabStops} NodeComponent={RunStep}
      onNodesChange={changes => { const selection = changes.find(change => change.type === 'select' && change.selected); if (selection && selection.id !== selectedStep) onSelectStep?.(selection.id) }} />
  </div>
}

/** A step beside ones that hold controls, with nothing to set itself: a check, or a person. */
const FlowPlainStep = ({ step }: { readonly step: FlowStep }) => {
  const words = useContext(FlowWordsContext)
  const { Mark } = FLOW_STEP_KINDS[step.kind]
  return <div className="flex min-w-0 flex-col gap-1">
    <span className="flex min-w-0 items-center gap-2">
      <span data-slot="flow-node-mark" aria-hidden="true" className="inline-flex shrink-0 text-(--hd-muted-foreground)"><Mark size={16} /></span>
      <Text role="row" truncate title={step.about ?? step.name}>{step.name}</Text>
    </span>
    <Text role="meta" truncate title={sanitizeText(step.title ?? planOf(step, words))}>{planOf(step, words)}</Text>
  </div>
}

/** The drawing in words: every step with its state, and every rule with its whole condition. */
const FlowWords = ({ model, overlay, selectedStep, onSelectStep, selectedRule, onSelectRule, faces, faceTints, doing, now = Date.now(), listPlacement }: FlowGraphProps) => {
  const words = useContext(FlowWordsContext)
  const hidden = listPlacement === 'summary'
  const stepsById = new Map(model.steps.map(step => [step.id, step]))
  const loops = useMemo(() => new Set(analyseFlow(model).links.flatMap(link => (link.kind === 'loop' ? link.rules : []))), [model])
  return <div data-slot="flow-list" data-placement={listPlacement} className={hidden ? 'sr-only' : 'flex min-w-0 flex-col gap-4'}>
    <section aria-label="Steps">
      <SectionHead name="Steps" />
      <ListRows>
        {model.steps.map((step) => {
          const run = overlay?.steps.get(step.id), activity = activityOf(run, doing, words)
          const more = [...(step.count > 1 ? [`${step.count} at once`] : []), ...step.agents]
          return <FlowStepRow key={step.id} step={step} run={run} selected={selectedStep === step.id}
            onSelect={onSelectStep} faces={faces} faceTints={faceTints} now={now}
            tabIndex={onSelectStep && hidden ? -1 : undefined}
            subtitle={<span title={titleOf(step, run, activity.object, words)}>{[step.kind === 'agent' && (run?.state === 'stopped' || run?.state === 'stopping') ? step.line : lineOf(step, run, activity.object, words), run?.olderReview && OLDER_REVIEW, activity.text, ...more].filter(Boolean).join(' · ')}</span>}
          />
        })}
      </ListRows>
    </section>

    <section aria-label="Rules">
      <SectionHead name="Rules" />
      <Rows>
        {model.rules.length === 0 && <EmptyState variant="row" title="No rules" description="The first round runs, then the Run ends." />}
        {model.rules.map((rule) => {
          const title = (
            <span className="flex min-w-0 items-center gap-2">
              <span className="min-w-0 truncate">{`${stepsById.get(rule.on)?.name ?? stepName(rule.on)} → ${stepsById.get(rule.to)?.name ?? stepName(rule.to)}`}</span>
              {loops.has(rule.id) && <Chip size="sm" tone="neutral">Loops back{overlay?.rules.get(rule.id)?.count ? ` ×${overlay.rules.get(rule.id)!.count}` : ''}</Chip>}
            </span>
          )
          return onSelectRule
            ? <RowButton key={rule.id} data-rule={rule.id} title={title} desc={rule.when}
                onClick={() => onSelectRule(rule.id)} chevron={false} aria-pressed={selectedRule === rule.id} tabIndex={hidden ? -1 : undefined} />
            : <Row key={rule.id} title={title} desc={rule.when} />
        })}
      </Rows>
    </section>
  </div>
}

const RunStep = ({ node }: FlowCanvasNodeProps) => <>{node.stateSlot}</>

/** Editable seats inside a measured Flow node, with the same header and control edges for every role. */
export const FlowRoleConfiguration = ({ label, seats }: {
  readonly label: string
  readonly seats: readonly {
    readonly key: string
    readonly title: ReactNode
    readonly mark: ReactNode
    readonly instructions: string
    readonly control: ReactNode
    readonly problem?: string | null
    readonly badge?: ReactNode
  }[]
}) => (
  <div data-slot="team-role-configuration" aria-label={label} className="flex h-full min-h-0 min-w-0 flex-col gap-3 overflow-auto">
    {seats.length === 0 && <Text role="meta">Reading agents…</Text>}
    {seats.map(seat => <div key={seat.key} data-slot="team-role-seat" className="flex min-w-0 flex-col gap-1.5">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span data-slot="team-role-mark" className="flex size-8 shrink-0 items-center justify-center">{seat.mark}</span>
        <Text role="row" truncate>{seat.title}</Text>
        {seat.badge}
      </div>
      <Text role="meta" truncate title={seat.instructions}>{seat.instructions}</Text>
      <div className="flex w-full min-w-0 flex-col gap-1">{seat.control}</div>
      {seat.problem && <IssueMark message={seat.problem} />}
    </div>)}
  </div>
)
