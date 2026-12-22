import { useState } from 'react'

import type { AgentEntry, FlowPolicyRole, FlowSeat, RuntimeInfo } from '@harnessdesk/protocol'

import {
  BoardMenuButton, Button, Card, Checkbox, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator,
  DropdownMenuTrigger, Field, FormStack, Input, MenuNote, MenuSearch, NativeSelect, Note, Row, Rows, SectionBody, SectionHead, Textarea,
} from '../design'
import { agentName, ceilingWords, unheldChoice } from '../lib/agents'
import { roleCeiling } from '../lib/team-start'
import {
  CEILINGS, defaultRole, exitLines, parseExitLines, parseWordLines, ROLE_KIND_WORDS, ROLE_KINDS, wordLines, type StepAsk,
} from '../lib/shapes'
import { MoveDownIcon, MoveUpIcon, PlusIcon, TrashIcon } from './Icons'

/** A seat's own presentation name — never a raw runtime id in the row a person reads. Mirrors `AgentFields`'s `seatRuntimeName`. */
const seatRuntimeName = (seat: FlowSeat, runtimes: readonly RuntimeInfo[]): string =>
  runtimes.find((one) => one.id === seat.runtime)?.presentation.name ?? seat.runtime

/**
 * One step, edited by its own kind's controls — Agent, Check or Person, named
 * in plain words. Every choice here is a field on the role object; nothing
 * previews or writes until the editor above renders the whole document.
 *
 * Selection lists are resolved Agents (`agents`), never a role-name
 * heuristic: an Agent step's "uses" is a checkbox per real Agent this
 * project or this Mac already has, exactly as `agent/list` returns it.
 *
 * Reordering and removal are not this component's job — they live in the row
 * header above it (an overflow menu shared with `ShapeRule`), the one place a
 * step is one among several. This is only ever the one step's own form.
 */
export interface ShapeStepProps {
  readonly role: FlowPolicyRole
  readonly agents: readonly AgentEntry[]
  readonly runtimes: readonly RuntimeInfo[]
  readonly onChange: (role: FlowPolicyRole) => void
  readonly embedded?: boolean
  /** The cards this step is handed (`stepAsks`): what its Agent or person is asked to do, read-only here — each is edited on the rule that hands it over. */
  readonly asks?: readonly StepAsk[]
}

export const ShapeStep = ({ role, agents, runtimes, onChange, embedded = false, asks }: ShapeStepProps) => {
  const [seatQuery, setSeatQuery] = useState('')
  const shownSeats = runtimes.filter(one => one.presentation.name.toLocaleLowerCase().includes(seatQuery.trim().toLocaleLowerCase()))
  const setId = (id: string): void => onChange({ ...role, id })
  const setKind = (kind: FlowPolicyRole['kind']): void => {
    if (kind === role.kind) return
    onChange(defaultRole(kind, role.id))
  }

  const form = (
        <FormStack>
          <Field label="Step name" hint="Other steps refer to this one by this name — renaming it updates every place that does.">
            {(control) => <Input {...control} value={role.id} onChange={(event) => setId(event.target.value)} />}
          </Field>
          <Field label="Kind">
            {(control) => (
              <NativeSelect {...control} disabled={role.kind === 'job' || role.kind === 'consent'} aria-label={`Kind for ${role.id}`} value={role.kind} onChange={(event) => setKind(event.target.value as FlowPolicyRole['kind'])}>
                {(role.kind === 'job' || role.kind === 'consent') && <option value={role.kind}>{ROLE_KIND_WORDS[role.kind]}</option>}
                {ROLE_KINDS.map((kind) => <option key={kind} value={kind}>{ROLE_KIND_WORDS[kind]}</option>)}
              </NativeSelect>
            )}
          </Field>

          {asks && role.kind !== 'check' && (
            <section aria-label={`What ${role.id} is asked to do`}>
              <SectionHead level="label" name="Asked to do" />
              <Rows>
                {asks.length === 0 && <Row title="No card opens this step yet" desc="Add a rule that hands it work." />}
                {asks.map((ask, index) => (
                  <Row key={`${ask.after ?? ''}:${index}`} title={ask.title} desc={<>{ask.after === null ? 'When the Flow starts' : `After ${ask.after}`}{ask.detail ? <> · {ask.detail}</> : null}</>} />
                ))}
              </Rows>
            </section>
          )}

          {role.kind === 'agent' && (
            <>
              <section aria-label={`Agents for ${role.id}`}>
                <SectionHead level="label" name="Uses" />
                <Rows>
                  {agents.length === 0 && <Row title="No Agents to choose from yet" />}
                  {agents.map((entry) => (
                    <Row
                      key={entry.id}
                      title={agentName(entry)}
                      control={(
                        <Checkbox
                          checked={role.uses.includes(entry.id)}
                          aria-label={`Use ${agentName(entry)} for ${role.id}`}
                          onCheckedChange={(checked) => onChange({
                            ...role,
                            uses: checked ? [...role.uses, entry.id] : role.uses.filter((id) => id !== entry.id),
                          })}
                        />
                      )}
                    />
                  ))}
                </Rows>
              </section>
              <Field label="Count" hint="Only used when Uses names one Agent and no seat override — a count above 1 repeats it.">
                {(control) => (
                  <Input
                    {...control}
                    type="number"
                    min={1}
                    max={32}
                    disabled={role.uses.length > 1 || role.seats.length > 1}
                    value={role.count ?? ''}
                    onChange={(event) => {
                      const value = event.target.value.trim()
                      const count = value ? Number(value) : undefined
                      onChange({ ...role, ...(count && count > 0 ? { count } : { count: undefined }) })
                    }}
                  />
                )}
              </Field>
              <section aria-label={`Seat override for ${role.id}`}>
                <SectionHead level="label"
                  name="Seat override"
                  action={
                    <DropdownMenu wide icons="none">
                      <DropdownMenuTrigger render={<Button size="sm" variant="outline" aria-label="Add a seat"><PlusIcon size={14} />Add a seat</Button>} />
                      <DropdownMenuContent align="end">
                        {runtimes.length >= 6 && <MenuSearch label="Search runtimes" value={seatQuery} onChange={setSeatQuery} autoFocus />}
                        {/* A runtime that cannot hold this step's access says so on its own row, as New Team's seat menu does. */}
                        {shownSeats.map(one => {
                          const refused = unheldChoice(one, roleCeiling(role, new Map(agents.map(agent => [agent.id, agent]))))
                          return <DropdownMenuItem key={one.id} label={one.presentation.name} {...(refused ? { disabled: true, title: refused } : {})}
                            onClick={() => onChange({ ...role, seats: [...role.seats, { runtime: one.id }] })} />
                        })}
                        {shownSeats.length === 0 && <MenuNote>No runtimes match.</MenuNote>}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  }
                />
                <Note>Names a runtime only, so the shape stays portable — an exact model stays on a machine's own seating.</Note>
                <Rows>
                  {role.seats.length === 0 && <Row title="No seat override — this project's own Agent seating applies" />}
                  {role.seats.map((seat, index) => (
                    <Row
                      key={`${seat.runtime}-${index}`}
                      title={seatRuntimeName(seat, runtimes)}
                      desc={[seat.model, seat.effort, seat.thinking ? 'thinking' : null].filter(Boolean).join(' · ') || undefined}
                      control={(
                        <DropdownMenu wide icons="none">
                          <DropdownMenuTrigger render={<BoardMenuButton aria-label={`${seatRuntimeName(seat, runtimes)} seat actions`} />} />
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem disabled={index === 0} onClick={() => {
                                const next = [...role.seats]
                                ;[next[index - 1], next[index]] = [next[index]!, next[index - 1]!]
                                onChange({ ...role, seats: next })
                              }} label={"Move up"} icon={<MoveUpIcon size={14} />} />
                            <DropdownMenuItem disabled={index === role.seats.length - 1} onClick={() => {
                                const next = [...role.seats]
                                ;[next[index], next[index + 1]] = [next[index + 1]!, next[index]!]
                                onChange({ ...role, seats: next })
                              }} label={"Move down"} icon={<MoveDownIcon size={14} />} />
                            <DropdownMenuSeparator />
                            <DropdownMenuItem variant="destructive" onClick={() => onChange({ ...role, seats: role.seats.filter((_, one) => one !== index) })} label={"Remove seat"} icon={<TrashIcon size={14} />} />
                          </DropdownMenuContent>
                        </DropdownMenu>
                      )}
                    />
                  ))}
                </Rows>
              </section>
              <Row
                title="Isolated"
                desc="Each seat works in a worktree of its own."
                control={<Checkbox checked={role.isolate} aria-label={`Isolate ${role.id}`} onCheckedChange={(checked) => onChange({ ...role, isolate: checked === true })} />}
              />
              <Field label="Grant">
                {(control) => (
                  <NativeSelect {...control} value={role.grant} onChange={(event) => onChange({ ...role, grant: event.target.value as typeof role.grant })}>
                    {CEILINGS.map((level) => <option key={level} value={level}>{ceilingWords(level)}</option>)}
                  </NativeSelect>
                )}
              </Field>
              <Field label="Independent of" hint="Other Agent steps, one per line. This step must run on a different provider than each one — not just a different model.">
                {(control) => (
                  <Textarea
                    {...control}
                    rows={2}
                    value={wordLines(role.independentOf)}
                    onChange={(event) => onChange({ ...role, independentOf: parseWordLines(event.target.value) })}
                  />
                )}
              </Field>
              <Row
                title="Blind from its siblings"
                desc="While its round is open, this role cannot read a sibling's package or findings — publication still waits for the round to close either way."
                control={(
                  <Checkbox
                    checked={role.blind !== false}
                    aria-label={`Blind ${role.id} from its siblings`}
                    onCheckedChange={(checked) => onChange({ ...role, blind: checked === true ? undefined : false })}
                  />
                )}
              />
            </>
          )}

          {role.kind === 'check' && (
            <>
              <Field label="Run">
                {(control) => <Input {...control} value={role.check.run} onChange={(event) => onChange({ ...role, check: { ...role.check, run: event.target.value } })} />}
              </Field>
              <Field label="Working folder" hint="Relative to the project. Leave empty for the project root.">
                {(control) => (
                  <Input
                    {...control}
                    value={role.check.cwd ?? ''}
                    onChange={(event) => {
                      const cwd = event.target.value.trim()
                      onChange({ ...role, check: { ...role.check, ...(cwd ? { cwd } : { cwd: undefined }) } })
                    }}
                  />
                )}
              </Field>
              <Field label="Timeout (seconds)">
                {(control) => (
                  <Input
                    {...control}
                    type="number"
                    min={1}
                    value={role.check.timeout}
                    onChange={(event) => onChange({ ...role, check: { ...role.check, timeout: Number(event.target.value) || 1 } })}
                  />
                )}
              </Field>
              <Field label="Exit codes" hint="One per line: an exit status, a colon, the outcome it reports — for example 0: pass.">
                {(control) => (
                  <Textarea
                    {...control}
                    rows={3}
                    value={exitLines(role.check.exits)}
                    onChange={(event) => onChange({ ...role, check: { ...role.check, exits: parseExitLines(event.target.value) } })}
                  />
                )}
              </Field>
              <Field label="Otherwise" hint="What every other exit status reports, the timeout included.">
                {(control) => <Input {...control} value={role.check.otherwise} onChange={(event) => onChange({ ...role, check: { ...role.check, otherwise: event.target.value } })} />}
              </Field>
            </>
          )}

          {role.kind === 'person' && (
            <Field label="Outcomes" hint="One word per line — what this step may report. A rule branches only on a word declared here.">
              {(control) => (
                <Textarea {...control} rows={3} value={wordLines(role.outcomes)} onChange={(event) => onChange({ ...role, outcomes: parseWordLines(event.target.value) })} />
              )}
            </Field>
          )}
        </FormStack>
  )
  return embedded ? <SectionBody spacing="compact">{form}</SectionBody> : <Card spacing="compact">{form}</Card>
}
