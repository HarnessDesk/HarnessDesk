import { useRef, useState } from 'react'

import { ruleTitleWords, type FlowPolicy } from '@harnessdesk/protocol'

import { Button, Card, Field, Input, Note, Row, RowButton, Rows, SectionHead, FlowCanvas, FlowCanvasSurface, FLOW_CANVAS_RUN_CARD_HEIGHT, type FlowCanvasNodeChange } from '../design'
import { boundedPosition, defaultGraphPosition, readGraphPositions, roleRemovable, ROLE_KIND_WORDS, type GraphPoint } from '../lib/shapes'

/** The ordered editor's roles and rules on the shared canvas. Only position edits leave this view. */
export interface ShapeGraphProps {
  readonly policy: FlowPolicy
  readonly selected: string | null
  readonly selectedRule?: string | null
  readonly onSelect: (role: string | null) => void
  readonly onPositions: (positions: Readonly<Record<string, { readonly x: number; readonly y: number }>>) => void
  readonly onEditRule: (rule: string) => void
  /** The page owns policy changes; the graph only reports a proposed connection. */
  readonly onConnect?: (connection: { readonly source: string; readonly target: string }) => void
  readonly canvasOnly?: boolean
  readonly onRemoveRule?: (id: string) => void
  readonly onRemoveRole?: (id: string) => void
  readonly onAddStep?: () => void
}

const roleWord = (policy: FlowPolicy, id: string): string => {
  const role = policy.roles.find((one) => one.id === id)
  if (!role) return id
  if (role.kind === 'agent') return `${role.uses.join(', ') || 'no Agent yet'} — ${role.grant}${role.count && role.count > 1 ? ` ×${role.count}` : ''}`
  if (role.kind === 'job' || role.kind === 'consent') return role.kind === 'job' ? `${role.job.plugin} · ${role.job.kind}` : `${role.consent.plugin} · ${role.consent.action} → ${role.consent.for}`
  if (role.kind === 'check') return role.check.run || 'no command yet'
  return role.outcomes.join(', ') || 'no outcomes yet'
}

export const ShapeGraph = ({ policy, selected, selectedRule, onSelect, onPositions, onEditRule, onConnect, canvasOnly = false, onRemoveRule, onRemoveRole, onAddStep }: ShapeGraphProps) => {
  const { positions: saved, invalid } = readGraphPositions(policy)
  const [draft, setDraft] = useState<Readonly<Record<string, GraphPoint>>>({})
  const cancelled = useRef(false)
  const positionOf = (id: string, index: number): GraphPoint => (
    Object.hasOwn(saved, id) ? saved[id]! : defaultGraphPosition(index)
  )
  const commit = (id: string, point: GraphPoint): void => {
    const bounded = boundedPosition(point.x, point.y)
    if (!bounded) return
    onPositions({ ...saved, [id]: bounded })
  }

  const move = (changes: readonly FlowCanvasNodeChange[]): void => {
    const positions: Record<string, GraphPoint> = { ...saved }
    let complete = false
    const preview: Record<string, GraphPoint> = { ...draft }
    for (const change of changes) {
      if (change.type === 'select') {
        if (change.selected) onSelect(change.id)
      } else if (change.type === 'remove') {
        if (roleRemovable(policy, change.id)) onRemoveRole?.(change.id)
      } else if (change.type === 'position') {
        if (cancelled.current) {
          if (!change.dragging) cancelled.current = false
          continue
        }
        const at = boundedPosition(change.position.x, change.position.y)
        if (!at) continue
        if (change.dragging) preview[change.id] = at
        else { positions[change.id] = at; delete preview[change.id]; complete = true }
      }
    }
    setDraft(preview)
    if (complete) onPositions(positions)
  }
  const indexOf = new Map(policy.roles.map((role, index) => [role.id, index]))

  return (
    <FlowCanvasSurface>
      {invalid && <Note tone="warn">Some saved positions could not be read and were ignored; the file itself is unchanged.</Note>}
      {/* Reserve the default column's pitch so a six-step plan does not open at half size. */}
      <FlowCanvasSurface style={canvasOnly ? undefined : { height: defaultGraphPosition(policy.roles.length).y + FLOW_CANVAS_RUN_CARD_HEIGHT }} onKeyDownCapture={event => {
        if (event.key === 'Escape' && Object.keys(draft).length) {
          event.preventDefault(); event.stopPropagation()
          cancelled.current = true
          setDraft({})
        }
      }}>
        <FlowCanvas label="Shape graph" positionOnly={!onConnect} onConnect={onConnect}
          actions={onAddStep ? <Button size="sm" variant="outline" onClick={onAddStep}>+ Add a step</Button> : undefined}
          nodes={policy.roles.map((role, index) => ({ id: role.id, position: Object.hasOwn(draft, role.id) ? draft[role.id]! : positionOf(role.id, index),
            selected: selected === role.id, data: { name: role.id, kind: role.kind, roleLine: roleWord(policy, role.id) } }))}
          edges={policy.rules.filter(rule => indexOf.has(rule.on) && indexOf.has(rule.then.role)).map(rule => ({
            id: rule.id, source: rule.on, target: rule.then.role,
            selected: selectedRule === rule.id,
            label: rule.when?.every?.join(' / ') ?? rule.when?.any?.join(' / '),
          }))}
          onNodesChange={move} onEdgesChange={changes => {
            for (const change of changes) {
              if (change.type === 'select' && change.selected) onEditRule(change.id)
              // The canvas also reports incident edges when deleting a node.
              // Refusing that node must preserve all rules still naming it.
              else if (change.type === 'remove' && (!selected || roleRemovable(policy, selected))) onRemoveRule?.(change.id)
            }
          }} />
      </FlowCanvasSurface>

      {!canvasOnly && <><section aria-label="Every step, for when a node is off screen">
        {/* No heading here: the Graph tab this view lives behind already says "Steps". */}
        <Rows>
          {policy.roles.map((role) => (
            <RowButton
              key={role.id}
              title={role.id}
              desc={`${ROLE_KIND_WORDS[role.kind]} — ${roleWord(policy, role.id)}`}
              onClick={() => onSelect(role.id)}
            />
          ))}
        </Rows>
      </section>

      <section aria-label="Every rule, including loops">
        <SectionHead name="Rules" />
        <Rows>
          {policy.rules.length === 0 && <Row title="No rules — the seed round runs, then the run ends" />}
          {policy.rules.map((rule, index) => (
            <RowButton
              key={rule.id}
              title={`${index + 1}. ${rule.on} → ${rule.then.role}${rule.then.role === rule.on ? ' (loops back)' : ''}`}
              desc={ruleTitleWords(rule.then.title)}
              onClick={() => onEditRule(rule.id)}
            />
          ))}
        </Rows>
      </section>

      {selected && policy.roles.some((role) => role.id === selected) && (
        <section aria-label={`Position of ${selected}`}>
          <SectionHead level="label" name={`Position — ${selected}`} />
          <Card spacing="compact">
            <span className="flex gap-3">
              <Field label="Horizontal">
                {(control) => (
                  <Input
                    {...control}
                    type="number"
                    value={Math.round(positionOf(selected, indexOf.get(selected) ?? 0).x)}
                    onChange={(event) => commit(selected, { x: Number(event.target.value) || 0, y: positionOf(selected, indexOf.get(selected) ?? 0).y })}
                  />
                )}
              </Field>
              <Field label="Vertical">
                {(control) => (
                  <Input
                    {...control}
                    type="number"
                    value={Math.round(positionOf(selected, indexOf.get(selected) ?? 0).y)}
                    onChange={(event) => commit(selected, { x: positionOf(selected, indexOf.get(selected) ?? 0).x, y: Number(event.target.value) || 0 })}
                  />
                )}
              </Field>
            </span>
          </Card>
        </section>
      )}</>}
    </FlowCanvasSurface>
  )
}
