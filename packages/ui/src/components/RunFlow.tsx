import { readPluginFlow } from '../lib/plugin-flow'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'

import type { FlowEntry, FlowExecution, FlowOrigin, FlowPolicy, SeatRecord, Session, SessionKey } from '@harnessdesk/protocol'

import { ActionError, Button, CodeBlock, Dialog, FlowGraph, Note, RefusedAction, Text, type Tint } from '../design'
import { flowOverlay, type OverlayCheckHistory } from '../lib/flow-overlay'
import { doingLine, type DoingLine } from '../lib/team-overview'
import type { Intent } from '@harnessdesk/protocol'
import { ceilingsOfRun, flowModel } from '../lib/flow-model'
import { canonicalPolicy } from '../lib/flow-catalogue'
import { FileIcon } from './Icons'
import { useSnapshot, useStore } from '../state/context'

const PLACE: Readonly<Record<FlowOrigin, string>> = {
  plugin: 'Plugin',
  project: 'In the project',
  user: 'On your Mac',
  builtin: 'Ships with HarnessDesk',
}

/**
 * The file a Run started from. A Run keeps no id or place of its own, but it
 * froze its whole Flow, so the catalogue's files are matched on that content
 * first — the same exact-policy match the library counts Runs by — and only
 * then on the name. Two files of one name (a copy saved under another file
 * name) are told apart by what they hold; a file whose name changed since is
 * still found. Only when content cannot decide does the name, and two files
 * of one name that both moved on are never guessed between.
 */
export const runFlowEntries = (entries: readonly FlowEntry[], name: string, flow?: FlowPolicy): readonly FlowEntry[] => {
  const readable = entries.filter((one) => one.problem === null && one.format !== null)
  if (flow) {
    const wanted = canonicalPolicy(flow)
    const exact = readable.filter((one) => one.policy != null && canonicalPolicy(one.policy) === wanted)
    // Identical files hold the same text: any one of them is the file this Run started from.
    if (exact.length > 0) return exact.slice(0, 1)
  }
  return readable.filter((one) => one.name === name)
}

/**
 * The Flow layout chosen in the canonical View menu: the Flow the Run started with,
 * drawn with its native responsive list. Details owns reading its file.
 *
 * A Run holds its Flow frozen, so what is drawn here cannot change under it;
 * the file is whatever the catalogue holds now, and may have moved on. That
 * is said where the file opens. Editing stays where it was, in the catalogue,
 * for the next Run.
 */
export const RunFlow = ({ inline = false, execution, continued, root, seats, cards = [], attempts, pendingConsent, waitingSeats, selectedStep, onSelectStep, faces, faceTints, doing, sessions }: {
  inline?: boolean
  execution: Pick<FlowExecution, 'document' | 'revision' | 'rounds'> & Partial<Pick<FlowExecution, 'id' | 'steps' | 'operations' | 'state' | 'currentEndedAt' | 'intake'>>
  continued?: boolean
  /** The project the Run belongs to, where its Flow's file is looked for; null when it is not known. */
  root: string | null
  /** The Seats the Run opened, for the ceiling each step's seats ran under and whether it was held or only asked. */
  seats: readonly Pick<SeatRecord, 'id' | 'ceiling'>[]
  sessions?: ReadonlyMap<SessionKey, Session>
  cards?: readonly Intent[]
  attempts?: ReadonlyMap<number, OverlayCheckHistory>
  pendingConsent?: readonly import('@harnessdesk/client/views').LiveFlowConsent[] | null
  waitingSeats?: ReadonlySet<string>
  selectedStep?: string | null
  onSelectStep?: (step: string) => void
  faces?: ReadonlyMap<string, ReactNode>
  faceTints?: ReadonlyMap<string, Tint>
  doing?: ReadonlyMap<string, string | null>
}) => {
  const { home } = useSnapshot()
  const flow = execution.document.flow
  const model = useMemo(() => flowModel(flow, { home, ceilings: ceilingsOfRun(execution.rounds, seats) }), [flow, execution.rounds, seats, home])
  const overlay = useMemo(() => execution.state === undefined ? undefined : flowOverlay({ execution: { ...execution, state: execution.state, operations: execution.operations ?? [] }, continued, model, cards, attempts, sessions, pendingConsent, waitingSeats }), [execution, continued, model, cards, attempts, sessions, pendingConsent, waitingSeats])
  const [now, setNow] = useState(Date.now)
  const held = useRef(new Map<string, DoingLine>())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  const stableDoing = new Map([...doing ?? []].map(([id, next]) => {
    const line = doingLine(held.current.get(id) ?? null, next, now)
    held.current.set(id, line)
    return [id, line.line]
  }))

  return (
    <div data-slot="run-flow" className="flex min-h-0 min-w-0 flex-1 flex-col gap-4">
      <div data-slot="run-flow-head" className="sr-only">
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-3">
          <Text role="subject" className="min-w-0 break-words">{flow.name}</Text>
          <Text role="meta">{execution.revision ? `revision ${execution.revision} · ` : ''}frozen when this Run started</Text>
        </span>
      </div>
      <FlowGraph title="The path this Run took" listPlacement="summary" model={model} overlay={overlay} now={now} selectedStep={selectedStep} onSelectStep={onSelectStep} faces={faces} faceTints={faceTints} doing={stableDoing} />
    </div>
  )
}

/** The catalogue read in Run Details. Never guesses between copies. */
export const RunFlowFile = ({ root, name, flow, compact = false, icon = false, onProblem }: {
  root: string | null; name: string
  /** The Flow the Run froze, matched against the catalogue's files before the name is. */
  flow?: FlowPolicy
  compact?: boolean; icon?: boolean; onProblem?: (problem: string | null) => void
}) => {
  const store = useStore()
  const [reading, setReading] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [opened, setOpened] = useState<{ readonly entry: FlowEntry; readonly text: string } | null>(null)

  const reportProblem = (next: string | null) => { setProblem(next); onProblem?.(next) }
  const open = async (): Promise<void> => {
    if (!root || reading) return
    setReading(true)
    reportProblem(null)
    try {
      const [entry, ...others] = runFlowEntries(await store.flowCatalog(root), name, flow)
      if (!entry) {
        reportProblem(`No flow called “${name}” is in the catalogue any more.`)
        return
      }
      if (others.length > 0) {
        reportProblem(`More than one flow in the catalogue is called “${name}”, so which file this Run started from cannot be told here.`)
        return
      }
      setOpened({ entry, text: entry.origin === 'plugin' ? (await readPluginFlow(store, root, entry)).source
        : await store.flowSource(root, entry.id, entry.origin) })
    } catch (error) {
      reportProblem(`The file could not be read: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setReading(false)
    }
  }

  return <>
    <RefusedAction reason={root ? undefined : 'This Run’s project is not known here, so its file cannot be found.'}>
      {icon ? <Button size="icon" variant="ghost" aria-label="Open the file" title="Open the flow file" disabled={reading} onClick={() => void open()}><FileIcon /></Button>
        : <Button size={compact ? 'inline-link' : 'sm'} variant={compact ? 'link' : 'outline'} disabled={reading} onClick={() => void open()}>{compact ? 'Flow file' : 'Open the file'}</Button>}
    </RefusedAction>
    {/* A link in a fact row has no room beside it for a sentence: squeezed in
        there it crushed the row's own value to a letter a line. It answers
        in a dialog of its own instead, as opening the file does. */}
    {!onProblem && problem && (compact || icon
      ? <Dialog title="Flow file" onClose={() => reportProblem(null)} footer={<Button variant="default" onClick={() => reportProblem(null)}>Close</Button>}><ActionError>{problem}</ActionError></Dialog>
      : <ActionError>{problem}</ActionError>)}
      {opened && (
        <Dialog title={opened.entry.name} size="xl" tall onClose={() => setOpened(null)}>
          <Text role="meta" className="break-words">{PLACE[opened.entry.origin]} · {opened.entry.path}</Text>
          <Note>This is the file as it is now. The Run keeps the revision it started with.</Note>
          <CodeBlock output={opened.text} />
        </Dialog>
      )}
  </>
}
