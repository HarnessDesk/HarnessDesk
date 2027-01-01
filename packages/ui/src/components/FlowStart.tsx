import { readPluginFlow, providerChanged } from '../lib/plugin-flow'
import { Fragment, useId, useCallback, useEffect, useRef, useState, type ReactNode } from 'react'

import { runtimeId, ruleTitleWords, DEFAULT_FLOW_BUDGET, supportsWriteReviewCheck, writeReviewCheckOf, type AgentEntry, type CeilingLevel, type FlowAgentRole, type FlowEntry, type FlowPolicy, type FlowPreview, type FlowPreviewSeat, type FlowProblem, type FlowRunOptions, type FlowSeat, type ModelInfo, type SeatCandidate, type SeatPlan, type SeatStart, effortWord, leftToChoose } from '@harnessdesk/protocol'

import { FlowHostPreview, ActionError, Banner, Button, Chip, CodeText, DisclosureChevron, Field, Fieldset, FlowGraph, Input, NativeSelect, Menu, MenuItem, MenuLabel, MenuNote, Popover, PopoverColumn, PopoverColumns, PopoverColumnsFoot, Note, NoteList, Rows, Row, SectionHead, Segmented, SubRows, Switch, Text, Textarea } from '../design'
import { agentName, firstReason, fixWords, markFor, matchesAgentDefinition, passedOver, reasonWords, seatNeeds, seatTaken, unheldChoice, ceilingUnknown } from '../lib/agents'
import { boundInputValues } from '../lib/shapes'
import { addInstalledTitle, useInstalledAgents } from '../lib/first-run'
import { identicalAttempts, roleCeiling, seatLabel, startRefusal, startingModel, supportsAttemptCheck, supportsComparisonJudge, variedAttempt, withAttemptCheck, withComparisonJudge, withReviewHandoff, withTeamReviewCheck } from '../lib/team-start'
import { evidenceGuardsWords, messagingWords, raceRoleId } from '../lib/flows'
import { flowModel, flowProblemRole, stepName } from '../lib/flow-model'
import { agentDefault, asNewConversations, defaultNamed, isDefaultModel, leavesEffortToAgent, startKey as startKeyOf } from '../lib/agent-default'
import { withoutRepeatedNames } from '../lib/options'
import { useSnapshot, useStore } from '../state/context'
import { RuntimeMark } from './RuntimeBrandIcons'
import { AgentIcon, AlertIcon, CaretIcon, CheckIcon } from './Icons'
import { CeilingChip } from './CeilingChip'
import styles from './FlowStart.module.css'

/**
 * Choosing a flow for a new Goal, and seeing what it would do before it does
 * it.
 *
 * The dry run is not a preview, it is the safety. It runs against the flow's
 * **text**, freshly read, not a cached read of it: what is checked is what
 * is about to run. Its token is a receipt for exactly this text, these
 * variables, this Agent roster and this machine's seating — an edit to any
 * of them invalidates it immediately, `onChange(null)`, before the next
 * preview has even landed, so Start can never fire on stale seating.
 */

const NONE = ''

/**
 * Whether a dry run may light Start: a token, no error, and the Agent
 * format — the only one that starts a new Goal. An old-format flow is never
 * startable here, whatever token a host hands it.
 */
const startable = (preview: FlowPreview): boolean =>
  preview.token !== null && preview.compiled.document.format === 'agents' &&
  !preview.problems.some((one) => one.level === 'error')

/** What the parent needs to start the flow, once it holds a live token. */
export interface FlowChoice extends FlowRunOptions {
  readonly source: string
  readonly token: string
  readonly vars: Readonly<Record<string, string>>
}

export interface FlowStartProps {
  readonly root: string
  readonly continues?: string
  readonly disabled?: boolean
  readonly onChange: (choice: FlowChoice | null) => void
  /** A Run's exact saved text and inputs, rather than the current catalogue file. */
  readonly initial?: { readonly pluginSource?: import('@harnessdesk/protocol').PluginFlowSource; readonly source: string; readonly vars: Readonly<Record<string, string>> } & FlowRunOptions
  readonly onStatus?: (status: string | null) => void
  readonly team?: TeamFormProps
}

/**
 * The Team form's "Who does what" while its agents are still being checked:
 * the same drawing, from the same defaults, with each row saying it is
 * choosing. Before this the dialog showed two short "…" rows and
 * then grew into the drawing once the check finished, so the whole dialog
 * jumped under the pointer (blind test round 16).
 */
export const TeamPlanPending = ({ policy }: { readonly policy: FlowPolicy }) => {
  const model = flowModel(policy)
  const agents = model.steps.filter(step => step.kind === 'agent')
  // The rows the form will hold, each still choosing, so the drawing below them keeps its place when they fill in.
  const rows = agents.flatMap(step => Array.from({ length: Math.max(1, step.count) }, (_, index) => seatLabel(policy, step.id, index)))
  return <section aria-label="Who does what" aria-busy="true" className={styles.flow}>
    {rows.length > 0 && <Fieldset legend="Who does what"><Rows>
      {rows.map((title, index) => <Row key={`${title}-${index}`} mark={<AgentIcon size={16} />} title={title} control={<Text role="meta">Choosing an agent…</Text>} />)}
    </Rows></Fieldset>}
    <FlowGraph key={JSON.stringify(model.steps.map(step => step.id))} model={model} listPlacement="summary" title="How it runs" inert />
  </section>
}

export const FlowStart = (props: FlowStartProps) => props.team ? <TeamForm {...props.team} root={props.root} /> : <FlowStartContents {...props} />

const FlowStartContents = ({ root, disabled, onChange, initial, continues, onStatus }: FlowStartProps) => {
  const store = useStore()
  const snapshot = useSnapshot()
  const pin = useRef<import('@harnessdesk/protocol').PluginFlowSource | undefined>(undefined)
  const epoch = useRef(snapshot.flowCatalogEpoch)
  const [entries, setEntries] = useState<readonly FlowEntry[] | null>(null)
  /* Why the project's flows could not be listed, when they could not — kept
     apart from `entries`, because an empty list is a claim (this project has
     none) and a folder the host was refused has not made one. */
  const [unlisted, setUnlisted] = useState<string | null>(null)
  const [roster, setRoster] = useState<ReadonlyMap<string, AgentEntry>>(new Map())
  const [id, setId] = useState<string>(NONE)
  const [source, setSource] = useState<string>('')
  const [vars, setVars] = useState<Readonly<Record<string, string>>>({})
  const [seats, setSeats] = useState(initial?.seats)
  const defaultSeats = useRef(new Map<string, readonly (FlowSeat | undefined)[]>())
  const seatCandidates = useRef(new Map<string, readonly SeatCandidate[]>())
  /* What each seat's last dry run with nothing picked here took: what Automatic goes back to. */
  const automaticSeen = useRef(new Map<string, AutomaticSeat>())
  const [preview, setPreview] = useState<FlowPreview | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  /* The questions the person said yes to, by id; every dry run carries them
     and the token takes them to the run. Another flow or another earlier Run
     asks again. */
  const independent = useRef<readonly string[]>([])
  const independentScope = useRef<string | null>(null)
  /** Checks what the form holds now, which an answer being saved may have been overtaken by. */
  const recheck = useRef(() => {})
  /** Set once this form is gone: an answer still being saved then is kept, and there is nothing left to check. */
  const closed = useRef(false)
  useEffect(() => {
    closed.current = false
    return () => { closed.current = true }
  }, [])
  /* Bumped on every choice or edit, so a preview that lands after a newer one
     was already asked for is a stale reply rather than a late correction. */
  const sequence = useRef(0)
  // A pending import withholds even a valid preview for the previous text.
  // Keep the latest checked choice so a refused file can leave it intact.
  const briefReading = useRef(false)
  const checkedChoice = useRef<FlowChoice | null>(null)
  // The last check's own line, for a finished brief read to give back: it used to say "Checking…" again over a
  // refusal already known, so the line beside Start never named what held it.
  const checkedStatus = useRef<string | null>(null)
  const reportChoice = useCallback((choice: FlowChoice | null): void => {
    checkedChoice.current = choice
    onChange(briefReading.current ? null : choice)
  }, [onChange])
  const readingBrief = useCallback((reading: boolean): void => {
    briefReading.current = reading
    onChange(reading ? null : checkedChoice.current)
    onStatus?.(reading ? 'Reading the attached brief…' : checkedChoice.current ? null : checkedStatus.current ?? 'Checking the earlier Run’s seats and inputs…')
  }, [onChange, onStatus])

  useEffect(() => {
    let live = true
    if (epoch.current !== snapshot.flowCatalogEpoch) {
      epoch.current = snapshot.flowCatalogEpoch
      setEntries(null)
      if (initial?.pluginSource) {
        pin.current = undefined
        setPreview(null)
        void runPreview(initial.source, vars)
      } else if (pin.current || entries?.some(entry => entry.id === id && entry.origin === 'plugin')) {
        sequence.current++
        setPreview(null)
        setId(NONE)
        checkedStatus.current = providerChanged
        onStatus?.(providerChanged)
        setSource('')
        setProblem(providerChanged)
        reportChoice(null)
        pin.current = undefined
      } else if (source) {
        void runPreview(source, vars)
      } else if (id && id !== NONE) {
        void choose(id)
      }
    }
    void store.flowCatalog(root).then(
      (found) => {
        if (live) {
          setUnlisted(null)
          setEntries(found)
        }
      },
      (error: unknown) => {
        if (live) setUnlisted(error instanceof Error ? error.message : String(error))
      },
    )
    void store.agentsIn(root).then(
      (list) => {
        if (live) setRoster(new Map(list.map((entry) => [entry.id, entry])))
      },
      () => {
        // A roster this call could not read leaves names as bare ids, below.
      },
    )
    return () => {
      live = false
    }
  }, [root, store, snapshot.flowCatalogEpoch])

  const runPreview = useCallback(
    async (text: string, nextVars: Readonly<Record<string, string>>, nextSeats = seats): Promise<void> => {
      if (closed.current) return
      // A retry needs another token, but consent still belongs to the same source and roles.
      const scope = JSON.stringify([root, continues, text, nextSeats ?? null])
      if (independentScope.current !== scope) {
        independent.current = []
        independentScope.current = scope
      }
      const mine = ++sequence.current
      const generation = store.flowGeneration()
      reportChoice(null)
      checkedStatus.current = null
      onStatus?.('Checking the earlier Run’s seats and inputs…')
      setProblem(null)
      try {
        // A reload can assign a new registration ID and revision to the same
        // Flow. Bind both for this preview only after matching its saved source.
        const saved = initial?.pluginSource
        if (saved && !pin.current) {
          const current = await store.readAuthoring({ kind: 'flow', root, id: saved.id, origin: 'plugin' })
          if (mine !== sequence.current || generation !== store.flowGeneration()) return
          const next = current.pluginSource
          if (!next || saved.root !== root || next.root !== root || next.id !== saved.id || next.plugin !== saved.plugin || current.source !== text) {
            throw new Error('The plugin Flow changed. Review its current steps in New Team.')
          }
          pin.current = next
        }
        const options = initial ? { seats: nextSeats, attended: initial.attended, ...(continues ? { continues } : {}) } : undefined
        // A person is here to answer, so the dry run asks (#2316); the answer
        // is the token's to carry, never the start request's.
        const dry = await store.previewFlow(root, text, nextVars, { ...options, ...(pin.current ? { pluginSource: pin.current } : {}), independent: independent.current })
        if (mine !== sequence.current || generation !== store.flowGeneration()) return
        if (initial) {
          for (const seat of dry.seats) {
            const key = JSON.stringify([seat.role, seat.index])
            const candidates = seatCandidates.current.get(key) ?? []
            // An explicit preference narrows the next plan to that candidate.
            // Keep the choices this form offered so the person can edit again.
            seatCandidates.current.set(key, [...candidates, ...seat.plan.candidates.filter(one => !candidates.some(previous => JSON.stringify(previous.seat) === JSON.stringify(one.seat)))])
            if (!nextSeats?.[seat.role]) automaticSeen.current.set(key, automaticOf(seat.plan))
            if (!defaultSeats.current.has(seat.role)) {
              const role = dry.compiled.document.format === 'agents' ? dry.compiled.document.flow.roles.find(one => one.id === seat.role) : undefined
              const slots = dry.seats.filter(one => one.role === seat.role).sort((a, b) => a.index - b.index)
              defaultSeats.current.set(seat.role, slots.map(one => {
                const declared = role?.kind === 'agent' ? role.seats[one.index] ?? role.seats[0] : undefined
                return declared ?? (one.plan.winner === null ? undefined : one.plan.candidates[one.plan.winner]?.seat)
              }))
            }
          }
        }
        setPreview(dry)
        // A status line carries a refusal's first sentence; the banner above lists its candidates line by line.
        checkedStatus.current = startable(dry) ? null : startRefusal(dry.problems) ?? 'Resolve the dry-run requirements first.'
        onStatus?.(checkedStatus.current)
        if (startable(dry)) reportChoice({ source: text, token: dry.token!, vars: nextVars, ...options })
      } catch (error) {
        if (mine !== sequence.current) return
        const text = error instanceof Error ? error.message : 'That flow could not be checked.'
        setProblem(text)
        checkedStatus.current = text
        onStatus?.(text)
      }
    },
    [reportChoice, root, store, seats, initial, continues, onStatus],
  )

  useEffect(() => {
    if (!initial) return
    defaultSeats.current.clear()
    seatCandidates.current.clear()
    automaticSeen.current.clear()
    pin.current = undefined
    setSeats(initial.seats)
    setPreview(null)
    setSource(initial.source)
    setVars(initial.vars)
    void runPreview(initial.source, initial.vars, initial.seats)
    return () => { sequence.current += 1; reportChoice(null) }
    // Only the saved Run's identity seeds the form; edits preview themselves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initial, root, store, continues])

  const choose = useCallback(
    async (next: string): Promise<void> => {
      sequence.current += 1
      briefReading.current = false
      pin.current = undefined
      setId(next)
      setSource('')
      independent.current = []
      setPreview(null)
      setProblem(null)
      setVars({})
      reportChoice(null)
      if (next === NONE) {
        setSource('')
        return
      }
      const mine = sequence.current
      const generation = store.flowGeneration()
      try {
        const entry = entries?.find(one => one.id === next)
        if (entry?.origin === 'plugin' && entry.problem) throw new Error(entry.problem)
        const plugin = entry?.origin === 'plugin' ? await readPluginFlow(store, root, entry) : null
        const text = plugin?.source ?? await store.flowSource(root, next)
        if (mine !== sequence.current || generation !== store.flowGeneration()) return
        pin.current = plugin?.pluginSource
        setSource(text)
        independentScope.current = JSON.stringify([root, continues, text, seats ?? null])
        // A first, throwaway preview with no variables filled — only to learn
        // what this flow asks for, so their defaults can be previewed for
        // real: the token binds exact variables, and defaults are not "no
        // variables".
        const learn = plugin ? await store.previewFlow(root, text, {}, { pluginSource: plugin.pluginSource }) : await store.previewFlow(root, text, {})
        if (mine !== sequence.current || generation !== store.flowGeneration()) return
        const inputs = learn.compiled.document.format === 'agents' ? learn.compiled.document.flow.inputs : []
        const defaults = Object.fromEntries(inputs.map((input) => [input.id, input.default ?? '']))
        setVars(defaults)
        if (inputs.length === 0) {
          setPreview(learn)
          if (startable(learn)) reportChoice({ source: text, token: learn.token!, vars: {} })
        } else {
          await runPreview(text, defaults)
        }
      } catch (error) {
        if (mine !== sequence.current) return
        setProblem(error instanceof Error ? error.message : 'That flow could not be read.')
      }
    },
    [reportChoice, root, runPreview, store, continues, seats, entries],
  )

  const setVar = useCallback(
    (varId: string, value: string): void => {
      const next = { ...vars, [varId]: value }
      setVars(next)
      void runPreview(source, next)
    },
    [runPreview, source, vars],
  )

  if (!initial && unlisted !== null) {
    return (
      <Banner tone="danger" title="The flows in this project could not be read">
        {unlisted}
      </Banner>
    )
  }

  if (!initial && entries !== null && entries.length === 0) {
    return (
      <Note>
        No flows of its own. A flow is a file in <code>.harnessdesk/flows</code>, versioned with the code it
        governs — start from one that ships, or one of yours, with Customize…
      </Note>
    )
  }

  const errors = (preview?.problems ?? []).filter((one) => one.level === 'error')
  const warnings = (preview?.problems ?? []).filter((one) => one.level === 'warning')
  /** Each unreadable role gets its own confirmation. */
  const asks = errors.flatMap(one => one.confirm ? [one.confirm] : [])
  /** A question the person can answer here reads as one, not as a failure, even beside a refusal. */
  const questions = errors.filter(one => one.confirm), refusals = errors.filter(one => !one.confirm)
  // A Flow still being read is checked once it is in.
  recheck.current = () => { if (source) void runPreview(source, vars) }
  /** An answer about two agents is the desk's to keep; one about a single agent on both steps is this form's alone. */
  const say = (ask: IndependentAsk, different: boolean): void => {
    if (ask.pair) {
      void store.sayIndependent(ask.pair, ask.setup ?? '', different).then(saved => { if (saved) recheck.current() })
    } else if (different) {
      independent.current = [...new Set([...independent.current, ask.id])]
      recheck.current()
    }
  }
  const document = preview?.compiled.document ?? null
  // An early host refusal carries an empty legacy document, not a parsed old-format Flow.
  const legacy = document?.format === 'legacy' && document.flow.name !== ''
  const flow = document?.format === 'agents' ? document.flow : null

  return (
    <div className={styles.flow}>
      {!initial && <Field
        label="Run a flow in it"
        hint="A flow declares who does what and what moves work between them, so a loop of agents runs without you routing every card."
      >
        {(control) => (
          <NativeSelect
            {...control}
            aria-label="Flow"
            value={id}
            disabled={disabled || entries === null}
            onChange={(event) => void choose(event.target.value)}
          >
            <option value={NONE}>{entries === null ? 'Looking…' : 'No fixed steps — just a Team'}</option>
            {(entries ?? []).map((entry) => (
              <option key={entry.id} value={entry.id}>{entry.origin === 'plugin' && 'Plugin · '}{entry.problem ? `${entry.name} — will not run` : entry.name}</option>
            ))}
          </NativeSelect>
        )}
      </Field>}
      {initial && (document?.flow.name || !preview && !onStatus) && <Text role="subject">{document?.flow.name || 'Reading the earlier Run’s Flow…'}</Text>}

      {problem && <ActionError>That flow could not be read. {problem}</ActionError>}

      {legacy && (
        <Banner tone="warning" title="This flow uses the old format">
          Update it from the project’s Flows list before it can start a Team here. The update shows every file
          it would write before it writes any.
        </Banner>
      )}

      {/* A refusal and a question are two things: the red box says what must
          change first, and the question gets a box of its own with its two
          answers, so neither is read as part of the other. */}
      {refusals.length > 0 && !legacy && (
        <Banner tone="danger" title="This flow will not run yet">
          <NoteList>
            {refusals.map((one) => (
              <li key={`${one.at}-${one.text}`} className="whitespace-pre-line"><ProblemLine problem={one} /></li>
            ))}
          </NoteList>
        </Banner>
      )}
      {questions.length > 0 && !legacy && (
        <Banner tone="warning" title="One question before it starts" actions={asks.length > 0 ? <IndependentAnswers asks={asks} disabled={disabled} onAnswer={say} /> : undefined}>
          <NoteList>
            {/* A question already names its role in its own words. */}
            {questions.map((one) => <li key={`${one.at}-${one.text}`} className="whitespace-pre-line">{one.text}</li>)}
          </NoteList>
        </Banner>
      )}

      <FlowInputFields flow={flow} scope={`${root}:${id}`} vars={vars} disabled={disabled} onChange={setVar} onReadingChange={readingBrief} />

      {initial && preview && preview.seats.length > 0 && <Fieldset legend="Who does what"><Rows>
        {preview.seats.map(seat => {
          const role = flow?.roles.find(one => one.id === seat.role)
          const declared = role?.kind === 'agent' ? role.seats[seat.index] ?? role.seats[0] : undefined
          const slots = preview.seats.filter(one => one.role === seat.role).sort((a, b) => a.index - b.index)
          const defaults = defaultSeats.current.get(seat.role) ?? []
          const key = JSON.stringify([seat.role, seat.index])
          const candidates = seatCandidates.current.get(key) ?? seat.plan.candidates
          const selected = seats?.[seat.role]?.[seat.index] ?? seats?.[seat.role]?.[0]
          const same = (one: FlowSeat | undefined, other: FlowSeat | undefined) => JSON.stringify(one) === JSON.stringify(other)
          const automatic: AutomaticSeat = automaticSeen.current.get(key)
            ?? (declared ? { state: 'taken', seat: declared, runtimeName: candidates.find(one => same(one.seat, declared))?.runtimeName ?? 'Selected runtime' } : { state: 'unknown' })
          const choose = (picked: FlowSeat | undefined) => {
            const next = { ...seats }
            const alone = !picked && slots.every(one => one.index === seat.index || !seats?.[seat.role] || same(seats[seat.role]![one.index], defaults[one.index]))
            if (alone) delete next[seat.role]
            else {
              const choices = slots.map(one => seats?.[seat.role]?.[one.index] ?? seats?.[seat.role]?.[0] ?? defaults[one.index] ?? one.plan.candidates[0]?.seat)
              choices[seat.index] = picked ?? defaults[seat.index]
              if (!choices.every((one): one is FlowSeat => one !== undefined)) return
              if (JSON.stringify(choices) === JSON.stringify(defaults)) delete next[seat.role]
              else next[seat.role] = choices
            }
            setSeats(next)
            void runPreview(source, vars, next)
          }
          const why = !seatTaken(seat.plan) ? firstReason(seat.plan, snapshot.runtimes) : null
          const unchecked = automatic.state === 'unknown' ? 'This Run was saved with its own choice here, so what Automatic takes has not been checked.' : null
          const stepLabel = flow ? seatLabel(flow, seat.role, seat.index) : seat.role
          // Two seats on one step keep their numbers; an attempt is already told apart by its letter.
          const lettered = flow && slots.some(one => seatLabel(flow, seat.role, one.index) !== stepLabel)
          const name = slots.length > 1 && !lettered ? `${stepLabel} ${seat.index + 1}` : stepLabel
          return <Row key={key} mark={<AgentIcon size={16} />} title={name} desc={[why, unchecked].filter(Boolean).join(' ') || undefined}
            control={<div className={styles.roleControls}>
              <TeamSeatControls flowRole={seat.role} manual label={name} root={root} seat={selected} automatic={automatic} start={heldFor(selected, seatTaken(seat.plan))}
                needs={seatNeeds(seat.plan) ?? (role?.kind === 'agent' ? roleCeiling(role, roster) : null)} passed={passedOver(seat.plan, preview.seats.map(one => one.plan))}
                presets={candidates.filter(one => one.seat.model || one.seat.effort || one.seat.thinking !== undefined).map(one => ({ seat: one.seat, label: one.label }))}
                disabled={disabled} onChange={choose} />
            </div>} />
        })}
      </Rows></Fieldset>}

      {preview && flow && !legacy && <FlowPreviewReport preview={preview} flow={flow} warnings={warnings} roster={roster} vars={vars} onChangeAnswer={disabled ? undefined : say} />}
    </div>
  )
}

/** The declared inputs, shared by the full start form and its compact excerpt. */
export const FlowInputFields = ({ flow, scope, vars, disabled, onChange, onReadingChange }: {
  readonly flow: FlowPolicy | null
  readonly scope: string
  readonly vars: Readonly<Record<string, string>>
  readonly disabled?: boolean
  readonly onChange: (id: string, value: string) => void
  readonly onReadingChange: (reading: boolean) => void
}) => <>{flow?.inputs.map(input => input.id === 'brief' ? (
  <BriefInput key={`${scope}:brief`} value={vars.brief ?? ''} disabled={disabled} onChange={value => onChange('brief', value)} onReadingChange={onReadingChange} />
) : (
  <Field key={input.id} label={input.label}>
    {/* The input the Run's first card is titled from is the task itself, prose to read whole before it
        runs again: a one-line field scrolled it out of view around the caret, hiding a mixed edit. */}
    {control => flow.seed.title.includes(`{{${input.id}}}`)
      ? <Textarea {...control} disabled={disabled} value={vars[input.id] ?? ''} onChange={event => onChange(input.id, event.target.value)} />
      : <Input {...control} disabled={disabled} value={vars[input.id] ?? ''} onChange={event => onChange(input.id, event.target.value)} />}
  </Field>
))}</>

/** Files are imported into the variable, never attached to the Run. */
const BRIEF_FILE_CAP = 64 * 1024
const BriefInput = ({ value, disabled, onChange, onReadingChange }: {
  readonly value: string
  readonly disabled?: boolean
  readonly onChange: (value: string) => void
  readonly onReadingChange: (reading: boolean) => void
}) => {
  const picker = useRef<HTMLInputElement>(null)
  const sequence = useRef(0)
  // Other inputs can change while a file is read; use their latest vars.
  const change = useRef(onChange)
  change.current = onChange
  const readingChange = useRef(onReadingChange)
  readingChange.current = onReadingChange
  const [reading, setReading] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  useEffect(() => {
    sequence.current += 1
    setReading(false)
    readingChange.current(false)
    return () => { sequence.current += 1 }
  }, [disabled])

  const read = async (file: File): Promise<void> => {
    const mine = ++sequence.current
    setProblem(null)
    if (file.size > BRIEF_FILE_CAP) {
      setProblem('Choose a text file no larger than 64 KiB (65,536 bytes).')
      return
    }
    if (!file.type.startsWith('text/') && !/\.(txt|md|markdown)$/i.test(file.name)) {
      setProblem('Choose a text file (.txt or .md).')
      return
    }
    setReading(true)
    onReadingChange(true)
    try {
      const text = await file.text()
      if (mine !== sequence.current) return
      if (text.includes('\0')) {
        setProblem('Choose a text file (.txt or .md).')
        return
      }
      change.current(text)
    } catch {
      if (mine === sequence.current) setProblem('That text file could not be read. Try another file.')
    } finally {
      if (mine === sequence.current) {
        setReading(false)
        onReadingChange(false)
      }
    }
  }

  return (
    <Field label="Brief" error={problem ?? undefined}>
      {(control) => (
        <>
          <Textarea
            {...control}
            rows={4}
            controlSize="paragraphs"
            value={value}
            disabled={disabled}
            onChange={(event) => {
              sequence.current += 1
              setReading(false)
              setProblem(null)
              onChange(event.target.value)
              onReadingChange(false)
            }}
          />
          <div>
            <Button variant="secondary" size="sm" disabled={disabled || reading} onClick={() => picker.current?.click()}>
              {reading ? 'Reading…' : 'Attach a file…'}
            </Button>
            <Input ref={picker} type="file" accept="text/*,.txt,.md,.markdown" hidden disabled={disabled || reading} onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file) void read(file)
            }} />
          </div>
        </>
      )}
    </Field>
  )
}

/** Names the instructions the preview compiled for this role and slot. */
export const previewAgentName = (preview: FlowPreview, seat: FlowPreviewSeat, roster: ReadonlyMap<string, AgentEntry>): string | null => {
  if (!seat.agent) return null
  const binding = preview.compiled.bindings?.find(one => one.role === seat.role && one.index === seat.index && one.agent.id === seat.agent)
  if (binding?.agent.name) return binding.agent.name
  const entry = roster.get(seat.agent)
  return entry && (seat.plan.identity === undefined || matchesAgentDefinition(entry, seat.plan.identity)) ? agentName(entry) : seat.agent
}

/** The report's complete Seat section, including Agent identities and candidates. */
export const FlowPreviewSeats = ({ preview, roster, groupCandidates = false }: {
  readonly preview: FlowPreview
  readonly roster: ReadonlyMap<string, AgentEntry>
  readonly groupCandidates?: boolean
}) => (
  <section aria-label="Agents this would start">
    <SectionHead level="label" name={preview.seats.length === 0 ? 'It starts no agents' : `It starts ${preview.seats.length} ${preview.seats.length === 1 ? 'agent' : 'agents'}`} />
    <Rows>
      {preview.seats.length === 0 && <Row title="This flow names no Agent role" />}
      {preview.seats.map(seat => <SeatPreviewRows key={`${seat.role}-${seat.index}`} seat={seat} name={previewAgentName(preview, seat, roster) ?? 'No Agent'} groupCandidates={groupCandidates} />)}
    </Rows>
  </section>
)

/**
 * The dry run's own report — every seat, every command verbatim, every
 * round and guard, the messaging disclosure and the cost note — shared by
 * `FlowStart` and `RaceStart` so a race's dry run reads exactly like every
 * other flow's rather than a second, narrower rendering of the same data.
 */
const seedTitleOf = (flow: FlowPolicy, vars: Readonly<Record<string, string>>): string =>
  // Like a Run's card title, substitute once: input text may itself contain braces.
  flow.seed.title.replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g, (_slot, name: string) =>
    vars[name]?.trim() ? vars[name]! : flow.inputs.find(input => input.id === name)?.label ?? name)

/**
 * Where a dry-run problem is. A role reads as its name, with the file's path
 * on hover; a raw `roles.reviewer` in a sentence meant for the person
 * starting the Run was the key, not the name (round 8).
 */
const ProblemLine = ({ problem }: { readonly problem: FlowProblem }) => {
  const role = flowProblemRole(problem.at)
  const id = /^roles\.([^.[\]]+)/.exec(problem.at)?.[1]
  // A sentence that already names its role needs no label in front of it.
  if (problem.confirm || id && problem.text.toLowerCase().includes(id.toLowerCase())) return <span title={problem.at}>{problem.text}</span>
  return <>{role ? <span title={problem.at}>{role}</span> : <code>{problem.at}</code>} — {problem.text}</>
}

/** The question a dry run asks of two agents, or an answer to it the desk keeps. */
export type IndependentAsk = NonNullable<FlowProblem['confirm']>

/**
 * The answers to the independence question (docs/decisions.md): an agent
 * whose provider can't be read never counts as independent on its own, so
 * the person says. Both answers are there and look alike (blind test round
 * 18, G10: a lone Yes read as the only way on). No also takes focus to that
 * step's agent trigger (tagged `data-flow-role` by TeamSeatControls), since
 * another agent is what it needs next. Nothing else is drawn: a note among a
 * banner's actions squeezed the question into a column.
 */
export const IndependentAnswers = ({ asks, disabled, onAnswer }: {
  readonly asks: readonly IndependentAsk[]
  readonly disabled?: boolean
  readonly onAnswer: (ask: IndependentAsk, different: boolean) => void
}) => {
  const chooseAnother = (role: string): void => {
    const control = [...document.querySelectorAll<HTMLElement>('[data-flow-role]')].find(one => one.dataset.flowRole === role)
    control?.scrollIntoView?.({ block: 'nearest' })
    control?.focus()
  }
  return <>{asks.map(ask => {
    const of = asks.length === 1 ? '' : `${stepName(ask.role)}: `
    const kept = ask.pair ? ' Remembered for these two agents on this desk.' : ''
    return <Fragment key={ask.id}>
      <Button variant="secondary" disabled={disabled} title={`The review counts as a second opinion.${kept}`}
        onClick={() => onAnswer(ask, true)}>{`${of}Yes`}</Button>
      <Button variant="secondary" disabled={disabled} title={`Choose another agent for this step.${kept}`}
        onClick={() => { onAnswer(ask, false); chooseAnother(ask.role) }}>{`${of}No`}</Button>
    </Fragment>
  })}</>
}

/** Facts that qualify starting a Run stay visible even when its technical report is folded. */
const FlowPreviewNotices = ({ preview, warnings, onChangeAnswer }: {
  readonly preview: FlowPreview
  readonly warnings: readonly FlowProblem[]
  /** Changes an answer the desk keeps about two agents. Absent where nothing can be answered. */
  readonly onChangeAnswer?: (ask: IndependentAsk, different: boolean) => void
}) => <>
  {preview.seats.length > 0 && <Note measure="container">
    On usage-based pricing, each agent is charged for all its work in this run, not only for starting.
  </Note>}
  {warnings.length > 0 && <Banner tone="warning" title="Worth reading first">
    <NoteList>{warnings.map(one => <li key={`${one.at}-${one.text}`}><ProblemLine problem={one} />{one.confirm?.pair && onChangeAnswer && <>{' '}<Button variant="ghost" size="sm" onClick={() => onChangeAnswer(one.confirm!, !one.confirm!.said)}>{one.confirm.said ? 'Change to No' : 'Change to Yes'}</Button></>}</li>)}</NoteList>
  </Banner>}
</>

export const FlowPreviewReport = ({
  preview, flow, warnings, roster, vars = {}, includeNotices = true, groupCandidates = false, onChangeAnswer,
}: {
  readonly onChangeAnswer?: (ask: IndependentAsk, different: boolean) => void
  readonly preview: FlowPreview
  readonly flow: FlowPolicy | null
  readonly warnings: readonly FlowProblem[]
  readonly vars?: Readonly<Record<string, string>>
  readonly roster: ReadonlyMap<string, AgentEntry>
  /** A parent may keep start qualifications outside its folded technical report. */
  readonly includeNotices?: boolean
  readonly groupCandidates?: boolean
}) => (
  <>
    {!groupCandidates && <FlowHostPreview preview={preview} />}
    {(!preview.hostSteps?.length || preview.seats.length > 0) && <FlowPreviewSeats preview={preview} roster={roster} groupCandidates={groupCandidates} />}

    {preview.commands.length > 0 && (
      <section aria-label="Commands it runs">
        <SectionHead level="label" name="It runs these commands" />
        <Rows>
          {preview.commands.map((command) => (
            <Row
              key={`${command.role}-${command.run}`}
              title={command.role}
              desc={<CodeText as="code">{`${command.run} — in ${command.cwd}, ${command.timeout}s`}</CodeText>}
            />
          ))}
        </Rows>
      </section>
    )}

    {flow && flow.rules.length > 0 && (
      <section aria-label="Rounds and rules">
        <SectionHead level="label" name="Its rounds" />
        <Rows>
          <Row title={flow.seed.role} desc={`Seed round — ${seedTitleOf(flow, vars)}`} />
          {flow.rules.map((rule) => {
            const guard = preview.guards.find((one) => one.rule === rule.id)
            // A guard's requirement is a sentence, not a value — it belongs
            // beside the round's own title, in the wrapped description, never
            // squeezed into the fixed value column next to it.
            const requires = guard?.requires.length ? evidenceGuardsWords(guard.requires) : null
            return (
              <Row
                key={rule.id}
                title={`${rule.on} → ${rule.then.role}`}
                desc={requires ? `${ruleTitleWords(rule.then.title)} — ${requires}` : ruleTitleWords(rule.then.title)}
                control={guard?.unevidenced ? <Chip tone="neutral">Answer only</Chip> : undefined}
              />
            )
          })}
        </Rows>
        {/* Said once for the group: the chip alone read as a fault to fix before any run (UX round 12-15). */}
        {flow.rules.some(rule => preview.guards.some(one => one.rule === rule.id && one.unevidenced)) &&
          <Note>“Answer only” steps start on what the agent before them reports, with no check behind it. Nothing needs fixing before you start.</Note>}
      </section>
    )}

    <Note>{messagingWords(preview.messaging)}</Note>

    {preview.seats.some((one) => one.reviews) && (() => {
      const budget = flow?.budget ?? DEFAULT_FLOW_BUDGET
      return (
        <Note>
          {`Reviews stop for a person after ${budget.rounds} round${budget.rounds === 1 ? '' : 's'}, or ${budget.withoutProgress} in a row with no new evidence. While a review round is open, its reviewers cannot message or post — not each other, not the board, not the pull request — until every reviewer has finished and the round closes together.`}
        </Note>
      )
    })()}

    {includeNotices && <FlowPreviewNotices preview={preview} warnings={warnings} onChangeAnswer={onChangeAnswer} />}
  </>
)

/**
 * What a Seat's Agent would carry in beyond its brief, as the host dry-ran it
 * (#1582): one line under the seat counts what would load — a name that loads
 * is only counted — and, under it, only the names that would not, each in the
 * host's own words. A refused seat says so in that line's second line, in
 * warning ink. The problems list above still decides Start; this says, beside
 * the seat it is about, what the person would open with. A seat whose Agent
 * declares nothing, or whose attachments the host did not dry-run, shows
 * nothing new. A declaration of kind `notes` is neither skill nor server and
 * is outside this line entirely.
 */
const SeatAttachmentRows = ({ seat }: { readonly seat: FlowPreviewSeat }) => {
  const attachments = seat.attachments
  if (!attachments) return null
  const counts = (kind: 'skill' | 'mcp'): { load: number; wont: number } => {
    const mine = attachments.declarations.filter(one => one.kind === kind)
    return { load: mine.filter(one => one.problem === null).length, wont: mine.filter(one => one.problem !== null).length }
  }
  const part = (label: string, mode: 'runtime-defaults' | 'allowlist', counts: { load: number; wont: number }): string =>
    mode === 'runtime-defaults'
      ? `${label}: agent defaults`
      : `${label}: ${counts.load} will load${counts.wont > 0 ? ` · ${counts.wont} won’t load` : ''}`
  const skills = counts('skill')
  const servers = counts('mcp')
  const refused = attachments.refusal !== null
  return (
    <>
      <Row
        mark={!refused && skills.wont === 0 && servers.wont === 0 ? <CheckIcon size={14} /> : <AlertIcon size={14} />}
        title={<Text role="meta">{[part('Skills', attachments.skillsMode, skills), part('Servers', attachments.mcpMode, servers)].join(' · ')}</Text>}
        desc={refused ? <Text role="meta" tone="warning">{attachments.refusal}</Text> : undefined}
      />
      {attachments.declarations.map((declaration, index) => (declaration.kind !== 'notes' && declaration.problem !== null) ? (
        <Row
          key={`${declaration.kind}-${declaration.name}-${index}`}
          mark={<AlertIcon size={14} />}
          title={<CodeText as="code">{declaration.name}</CodeText>}
          desc={declaration.problem}
        />
      ) : null)}
    </>
  )
}

/** One role's slot: the Agent it names, its effective ceiling, and every candidate this machine tried. */
const SeatPreviewRows = ({ seat, name, groupCandidates }: { readonly seat: FlowPreviewSeat; readonly name: string; readonly groupCandidates: boolean }) => {
  const snapshot = useSnapshot()
  const winner = seatTaken(seat.plan)
  const reason = !winner ? firstReason(seat.plan) : null
  const ceiling = seat.plan.ceiling ? <CeilingChip ceiling={seat.plan.ceiling} /> : <Chip tone="neutral">Unavailable</Chip>
  const candidates = seat.plan.candidates.filter(candidate => !groupCandidates || candidate.state !== 'taken').map((candidate, index) => {
    const reason = candidate.state === 'passed' && candidate.reason
      ? [
          reasonWords(candidate.reason, candidate.runtimeName),
          ...(candidate.alsoPassed ?? []).map(one => reasonWords(one, candidate.runtimeName)),
          candidate.fix ? fixWords(candidate.fix, candidate.runtimeName) : null,
        ].filter(Boolean).join(' — ')
      : undefined
    return <Row
      key={`${index}-${candidate.label}`}
      mark={<RuntimeMark runtime={markFor(candidate, snapshot.runtimes)} size={14} />}
      title={candidate.label}
      desc={reason}
      titleChip={groupCandidates && <Chip tone="neutral">Not used</Chip>}
      control={!groupCandidates && (candidate.state === 'taken' ? <Chip tone="success">Picked</Chip>
        : winner ? <Chip tone="neutral" title="A spare choice for this step. It does not start.">Not used</Chip> : undefined)}
    />
  })
  return (
    <>
      <Row
        mark={winner ? <RuntimeMark runtime={markFor(winner, snapshot.runtimes)} size={16} /> : <AgentIcon size={16} />}
        title={
          <>
            {`${name} — ${seat.role}${seat.isolate ? ', isolated' : ''}${groupCandidates && winner ? ` · ${winner.runtimeName}` : ''}`}
            {/* A worktree the file never asked for (#1053): a state, so a chip on the label's own line; the sentence is its hover. */}
            {seat.atPredecessor && !seat.isolate && (
              <>
                {' '}
                <Chip
                  tone="neutral"
                  size="sm"
                  title={seat.atPredecessor === 'may'
                    ? "May open in a worktree of its own, at the commit it is handed, depending on which rule opens it"
                    : "Opens in a worktree of its own, at the commit it is handed"}
                >{seat.atPredecessor === 'may' ? 'Sometimes own worktree' : 'Own worktree'}</Chip>
              </>
            )}
          </>
        }
        desc={reason ?? undefined}
        titleChip={groupCandidates ? ceiling : undefined}
        control={!groupCandidates && (seat.plan.ceiling ? ceiling : <Text role="meta">Unavailable</Text>)}
      />
      <SeatAttachmentRows seat={seat} />
      {groupCandidates ? candidates.length > 0 && <SubRows label={`Other runtime choices for ${stepName(seat.role)}`}>{candidates}</SubRows> : candidates}
    </>
  )
}

/**
 * What an open dialog with a dry run has seen of one seat on one agent: what the dry run held for it with nothing
 * chosen (null: nothing), and the model a pick of an effort put on it along with that effort.
 */
export interface SeatMemory { held?: SeatStart | null; pinned?: string }
export type SeatMemories = Map<string, SeatMemory>

interface TeamFormProps {
  /** Kept by the dialog for as long as it is open, so it outlasts a change of Flow. */
  readonly memories?: SeatMemories
  /** The project the Seats open in: what an agent's own configuration is read against. */
  readonly root?: string
  readonly flow: FlowPolicy
  readonly template: FlowPolicy
  readonly preview: FlowPreview
  readonly roster: ReadonlyMap<string, AgentEntry>
  readonly vars: Readonly<Record<string, string>>
  readonly primary?: string
  readonly disabled?: boolean
  /** The steps may not be edited (a plugin ships them); who sits still can. */
  readonly editingDisabled?: boolean
  readonly validation?: ReactNode
  readonly onChangeAnswer?: (ask: IndependentAsk, different: boolean) => void
  readonly done?: ReactNode
  readonly details?: ReactNode
  readonly onVar: (id: string, value: string) => void
  readonly onReadingChange: (reading: boolean) => void
  readonly onPolicy: (flow: FlowPolicy) => void
}

/** The compact start form composes the same input and dry-run contracts as a saved Run. */
const TeamForm = ({ root, flow, template, preview, roster, vars, primary, disabled: formDisabled, editingDisabled, validation, onChangeAnswer, done, details, memories, onVar, onReadingChange, onPolicy }: TeamFormProps) => {
  const ownMemories = useRef<SeatMemories>(new Map())
  const memoryOf = (role: string, index: number, seat: FlowSeat | undefined): SeatMemory | undefined => {
    if (!seat) return undefined
    const kept = memories ?? ownMemories.current
    const key = JSON.stringify([role, index, seat.runtime])
    const memory = kept.get(key) ?? {}
    kept.set(key, memory)
    return memory
  }
  const disabled = formDisabled
  const stepsLocked = formDisabled || editingDisabled
  const snapshot = useSnapshot()
  const store = useStore()
  const checkId = useId()
  const detailsId = useId()
  const [detailsOpen, setDetailsOpen] = useState(false)
  const hasReviewLoop = flow.rules.some(rule => rule.on === 'reviewer' && rule.then.role === flow.seed.role)
  const mergeRules = template.rules.filter(rule => rule.then.role === 'referee')
  const hasReviewCheck = supportsWriteReviewCheck(template)
  const reviewCheck = hasReviewCheck ? writeReviewCheckOf(flow) : undefined
  const reviewCycle = reviewCheck ? 3 : 2
  const hasReviewOptions = hasReviewLoop && (hasReviewCheck || !template.roles.some(role => role.kind === 'check')) && mergeRules.length > 0 && mergeRules.every(rule => rule.on === 'reviewer')
  const hasJudge = supportsComparisonJudge(template)
  const hasAttemptCheck = supportsAttemptCheck(template)
  const judgeRole = flow.roles.find(role => role.id === 'judge' && role.kind === 'agent')
  const judgeTemplate = template.roles.find(role => role.id === 'judge' && role.kind === 'agent')
  const judgeNeeds = judgeTemplate?.kind === 'agent' ? roleCeiling(judgeTemplate, roster) : null
  const judgeOn = judgeRole?.kind === 'agent'
  const judgePreview = preview.seats.find(seat => seat.role === 'judge')
  const judgeAutomatic = seatTaken(judgePreview?.plan)
  const judgeSeat = judgeRole?.kind === 'agent' ? judgeRole.seats[0] ?? judgeAutomatic?.seat : undefined
  const attemptCheck = flow.roles.find(role => role.id === 'verify' && role.kind === 'check')
  const checkHint = judgeOn ? 'Leave empty to let the judge read the attempts directly.' : 'Leave empty to choose from the attempts directly.'
  const checkControl = (control: { id: string; 'aria-describedby'?: string }) => <Input {...control} disabled={editingDisabled} value={attemptCheck?.kind === 'check' ? attemptCheck.check.run : ''} onChange={event => onPolicy(withAttemptCheck(flow, template, event.target.value))} />
  const editRole = (role: FlowAgentRole): void => onPolicy({ ...flow, roles: flow.roles.map(one => one.id === role.id ? role : one) })
  const alternativeFor = (seat: FlowPreviewSeat | undefined) => {
    if (!seat || seatTaken(seat.plan)) return undefined
    const refusal = seat.plan.candidates.find(one => one.reason !== null)?.reason
    if (refusal?.kind !== 'unheld' || !refusal.required) return undefined
    // A step that must be independent of another cannot be offered the agent
    // already on that step, nor one known to share its provider: the start
    // refuses it at once ("uses the same provider as the writer"), so the
    // button offered a fix and then turned it down (tester round 8).
    const role = flow.roles.find(one => one.id === seat.role)
    const others = role?.kind === 'agent' ? role.independentOf : []
    const theirRuntimes = new Set(preview.seats.filter(one => others.includes(one.role)).flatMap(one => {
      const other = flow.roles.find(candidate => candidate.id === one.role)
      const runtime = (other?.kind === 'agent' ? other.seats[one.index] ?? other.seats[0] : undefined)?.runtime ?? seatTaken(one.plan)?.seat.runtime
      return runtime ? [runtime] : []
    }))
    const theirProviders = new Set(snapshot.runtimes.filter(one => theirRuntimes.has(one.id)).flatMap(one => one.provider ? [one.provider] : []))
    const fits = snapshot.runtimes.filter(one => one.ceilings?.[refusal.level]
      && !seat.plan.candidates.some(candidate => candidate.seat.runtime === one.id)
      && !theirRuntimes.has(one.id)
      && !(one.provider && theirProviders.has(one.provider)))
    // Another slot of the same step (a race's other attempt) already on a runtime is the last choice, not the first:
    // offering Attempt B the runtime Attempt A runs on read as no alternative at all (UX round 12-15).
    const siblings = new Set(preview.seats.filter(one => one.role === seat.role && one.index !== seat.index).flatMap(one => {
      const runtime = (role?.kind === 'agent' ? role.seats[one.index] : undefined)?.runtime ?? seatTaken(one.plan)?.seat.runtime
      return runtime ? [runtime] : []
    }))
    return fits.find(one => !siblings.has(one.id)) ?? fits[0]
  }
  const chooseSeat = (seat: FlowPreviewSeat, next: FlowSeat): void => {
    const role = flow.roles.find(one => one.id === seat.role)
    if (role?.kind !== 'agent') return
    const slots = preview.seats.filter(one => one.role === role.id).sort((a, b) => a.index - b.index)
    const seats = slots.map(one => one.index === seat.index ? next : role.seats[one.index] ?? role.seats[0] ?? seatTaken(one.plan)?.seat ?? one.plan.candidates[0]?.seat)
    if (seats.every((one): one is FlowSeat => one !== undefined)) editRole({ ...role, seats })
  }
  const chooseJudge = (next: FlowSeat | undefined): void => {
    if (next && judgeOn && judgePreview) chooseSeat(judgePreview, next)
    else onPolicy(withComparisonJudge(flow, template, next ?? null))
  }
  const judgeAlternative = judgeOn ? alternativeFor(judgePreview) : undefined
  const instructionName = (seat: FlowPreviewSeat): string => previewAgentName(preview, seat, roster) ?? 'No instructions'
  const instructionControl = (seat: FlowPreviewSeat): ReactNode => {
    const role = flow.roles.find(one => one.id === seat.role)
    if (role?.kind !== 'agent') return null
    const slots = preview.seats.filter(one => one.role === role.id).sort((a, b) => a.index - b.index)
    return <NativeSelect aria-label={`Instructions for ${role.id} ${seat.index + 1}`} disabled={stepsLocked} value={seat.agent ?? ''} onChange={event => {
      editRole({ ...role, uses: slots.map(one => one.index === seat.index ? event.target.value : one.agent ?? role.uses[0] ?? ''), count: undefined })
    }}>
      {!seat.agent || !roster.get(seat.agent)?.definition ? <option value={seat.agent ?? ''} disabled={!seat.agent}>{instructionName(seat)}</option> : null}
      {[...roster.values()].filter(one => one.definition).map(one => <option key={one.id} value={one.id}>
        {one.id === seat.agent ? instructionName(seat) : agentName(one)}
      </option>)}
    </NativeSelect>
  }
  const seatContent = (seat: FlowPreviewSeat) => {
    const role = flow.roles.find(one => one.id === seat.role)
    if (role?.kind !== 'agent') return null
    const configured = role.seats[seat.index] ?? role.seats[0]
    const automatic = seatTaken(seat.plan)
    const picked = configured ?? automatic?.seat
    const label = seatLabel(flow, role.id, seat.index)
    const repeatsInReviewLoop = seat.reviews && flow.rules.some(rule => rule.on === seat.role && rule.then.role === flow.seed.role)
    const alternative = alternativeFor(seat)
    // Taking the judge away is an edit to the steps.
    const optional = hasJudge && role.id === 'judge' && !editingDisabled
    const memory = memoryOf(role.id, seat.index, picked)
    // The last dry run of this seat with nothing chosen: what it holds, that it holds nothing (null), or, where the
    // read of the agent was late or failed, that it cannot say.
    if (memory && picked && leftToChoose(picked) && automatic && leftToChoose(automatic.seat) && automatic.seat.runtime === picked.runtime) {
      memory.held = automatic.starts
    }
    const controls = { label, root, optional, memory, start: heldFor(configured, automatic), seat: configured, automatic: automaticOf(seat.plan), needs: seatNeeds(seat.plan) ?? roleCeiling(role, roster), passed: passedOver(seat.plan, preview.seats.map(one => one.plan)) }
    const mark = picked ? <RuntimeMark runtime={snapshot.runtimes.find(one => one.id === picked.runtime) ?? { id: picked.runtime, presentation: { name: 'Selected runtime' } }} size={16} /> : <AgentIcon size={16} />
    // Whose instructions the seat reads, beside the step's name as the Judge row says it.
    const instructions = previewAgentName(preview, seat, roster)
    return {
      key: `${role.id}-${seat.index}`,
      title: label,
      instructions,
      mark,
      badge: repeatsInReviewLoop ? <Chip variant="quiet" tone="neutral" size="sm" title="Each review round starts with a fresh session.">Fresh each round</Chip> : undefined,
      picker: <div className={styles.roleControls}>
        <TeamSeatControls flowRole={role.id} {...controls} instructions={instructionControl(seat)} disabled={disabled} onChange={next => { if (hasJudge && role.id === 'judge') chooseJudge(next); else if (next) chooseSeat(seat, next) }} />
        {alternative && <Button variant="secondary" size="sm" disabled={disabled} onClick={() => chooseSeat(seat, { runtime: alternative.id })}>Use {alternative.presentation.name}</Button>}
      </div> as ReactNode,
      problem: !seatTaken(seat.plan) ? firstReason(seat.plan, snapshot.runtimes) : null,
    }

  }
  /* A race whose attempts all run one agent, model and effort still starts, but it compares two samples of one
     setup: said in words, with one click to give the last attempt another model of that agent (UX round 12-15). */
  const raceRole = flow.roles.find(one => one.id === raceRoleId(flow) && one.kind === 'agent')
  const raceSlots = raceRole?.kind === 'agent' ? preview.seats.filter(one => one.role === raceRole.id).sort((a, b) => a.index - b.index) : []
  // An attempt nobody chose a model for runs the one the dry run holds for it.
  const raceSeats = raceRole?.kind === 'agent' ? raceSlots.map(one => {
    const taken = seatTaken(one.plan)
    const seat = raceRole.seats[one.index] ?? raceRole.seats[0] ?? taken?.seat
    return seat && leftToChoose(seat) && taken?.starts && taken.seat.runtime === seat.runtime ? { ...seat, model: taken.starts.model } : seat
  }) : []
  // A seat left on "Default" runs what its agent starts with: read per agent, as the seat's own control does.
  const startModels = useStartModels(root, raceSeats.flatMap(one => one && !one.model ? [one.runtime] : []))
  const sameRace = identicalAttempts(raceSeats, runtime => startModels.get(runtime))
  const [varying, setVarying] = useState<'reading' | 'nothing' | null>(null)
  const lastAttempt = `Attempt ${String.fromCharCode(64 + raceSlots.length)}`
  const varyLast = async (): Promise<void> => {
    const last = raceSeats.at(-1)
    const slot = raceSlots.at(-1)
    if (!last || !slot) return
    setVarying('reading')
    const [models, start] = await Promise.all([store.modelsFor(runtimeId(last.runtime)).catch(() => []), last.model ? null : store.startModelFor(runtimeId(last.runtime), root).catch(() => null)])
    const varied = variedAttempt(last, models, last.model ? null : startingModel(start, models))
    setVarying(varied ? null : 'nothing')
    if (varied) chooseSeat(slot, varied)
  }
  const sameRaceKey = raceSlots.length ? `${raceRole!.id}-${raceSlots.at(-1)!.index}` : null
  const sameRaceNote = sameRace && raceSeats[0] ? <Note action={varying !== 'nothing' && <Button variant="secondary" size="sm" disabled={disabled || varying === 'reading'} onClick={() => void varyLast()}>Use another model for {lastAttempt}</Button>}>
    {varying === 'nothing'
      ? `${snapshot.runtimes.find(one => one.id === raceSeats[0]!.runtime)?.presentation.name ?? 'This agent'} offers no other model or effort, so choose another agent for one attempt to compare two setups.`
      : SAME_RACE}
  </Note> : null
  const model = flowModel(flow)
  /* Who takes each step, one row per step with its agent, above the drawing:
     the drawing's cards sat below the fold under the question and the cost
     line, so a person looking for where to choose the reviewer's agent did
     not find it (blind test round 19, G10). */
  const assignments = model.steps.filter(step => step.kind === 'agent').flatMap(step =>
    preview.seats.filter(seat => seat.role === step.id).flatMap(seat => {
      const content = seatContent(seat)
      return content ? [content] : []
    }).concat(hasJudge && step.id === 'judge' && !judgePreview ? [{
      key: 'judge-pending', title: 'Judge', instructions: null, mark: <AgentIcon size={16} />, badge: undefined, problem: null,
      picker: <TeamSeatControls label="Judge" root={root} memory={memoryOf('judge', 0, judgeSeat)} optional seat={judgeSeat} needs={judgeNeeds} disabled={stepsLocked} onChange={chooseJudge} />,
    }] : []))
  return <div className={styles.flow}>
    <FlowHostPreview preview={preview} />
    {hasJudge && <Note>Each attempt must commit its file changes locally before it can finish.</Note>}
    {hasReviewCheck && <Field label="Check the change with" optional hint="Runs after each write. Leave empty to go straight to review.">
      {control => <Input {...control} disabled={editingDisabled ?? formDisabled} value={reviewCheck?.check.run ?? ''}
        onChange={event => onPolicy(withTeamReviewCheck(flow, event.target.value))} />}
    </Field>}
    <section aria-label="Who does what" className={styles.flow}>
      {assignments.length > 0 && <Fieldset legend="Who does what"><Rows>
        {assignments.map(one => <Row key={one.key} mark={one.mark} desc={one.problem ?? undefined} control={one.picker}
          title={<span className={styles.roleTitle}>
            {one.title}
            {one.instructions && <Text as="span" role="meta">{one.instructions}</Text>}
            {sameRace && one.key === sameRaceKey ? <Chip variant="quiet" tone="neutral" size="sm" title={SAME_RACE}>Same setup</Chip> : one.badge}
          </span>} />)}
      </Rows></Fieldset>}
      {validation}
      <FlowGraph key={JSON.stringify(model.steps.map(step => step.id))} model={model} listPlacement="summary" tabStops={false} title="How it runs" />
      <FlowPreviewNotices preview={preview} warnings={preview.problems.filter(one => one.level === 'warning')} onChangeAnswer={formDisabled ? undefined : onChangeAnswer} />
      {/* Below the drawing, so it comes and goes without moving it; the row's chip says it where the seats are chosen. */}
      {sameRaceNote}
    </section>
    {flow.roles.filter(role => role.kind === 'check' && (!hasAttemptCheck || role.id !== 'verify') && role.id !== reviewCheck?.id).map(role => role.kind === 'check' && <Field key={role.id} label={stepName(role.id) === 'Check' ? 'Check' : `Check · ${stepName(role.id)}`}>{control => <Input {...control} disabled={editingDisabled} value={role.check.run} onChange={event => onPolicy({ ...flow, roles: flow.roles.map(one => one.id === role.id ? { ...role, check: { ...role.check, run: event.target.value } } : one) })} />}</Field>)}
    <FlowInputFields flow={{ ...flow, inputs: flow.inputs.filter(input => input.id !== primary && !boundInputValues(flow).has(input.id)) }} scope="team-start" vars={vars} disabled={formDisabled} onChange={onVar} onReadingChange={onReadingChange} />
    {done}
    <div className={styles.flow}>
      <Button className="self-start" variant="quiet" size="fold" aria-expanded={detailsOpen} aria-controls={detailsId} onClick={() => setDetailsOpen(open => !open)}>
        <DisclosureChevron open={detailsOpen} size="sm" />
        <Text as="span" role="muted">Details</Text>
      </Button>
      <div id={detailsId} data-flow-details hidden={!detailsOpen} className={detailsOpen ? styles.flow : undefined}>
    {hasReviewOptions && <div className={styles.options}>
      <Field label="Review rounds, at most">{() => <Segmented label="Review rounds, at most" value={String(Math.max(1, Math.min(3, Math.floor(((flow.budget?.rounds ?? 7) - 1) / reviewCycle))))} options={['1', '2', '3'].map(value => ({ value, label: value, disabled: stepsLocked }))} onChange={value => onPolicy({ ...flow, budget: { rounds: Number(value) * reviewCycle + 1, withoutProgress: flow.budget?.withoutProgress ?? 2 } })} />}</Field>
      <Field label="When the review approves">{() => <Segmented label="When the review approves" value={flow.roles.find(one => one.id === 'referee')?.kind === 'agent' ? 'merge' : 'wait'} options={[{ value: 'merge', label: 'Merge it', disabled: stepsLocked }, { value: 'wait', label: 'Wait for me', disabled: stepsLocked }]} onChange={value => onPolicy(withReviewHandoff(flow, value))} />}</Field>
    </div>}
    {hasJudge && !judgeOn && <Rows><Row title={<span className={styles.roleTitle}>Judge<Chip tone="neutral" size="sm">Optional</Chip>{judgePreview && <Text as="span" role="meta">{instructionName(judgePreview)}</Text>}</span>} desc={judgeOn && judgePreview && !judgeAutomatic ? firstReason(judgePreview.plan, snapshot.runtimes) ?? undefined : undefined} control={<div className={styles.roleControls}>
      <TeamSeatControls label="Judge" root={root} memory={memoryOf('judge', 0, judgeSeat)} start={heldFor(judgeSeat, judgeAutomatic)} optional seat={judgeSeat} needs={judgeNeeds}
        instructions={judgePreview ? instructionControl(judgePreview) : undefined}
        disabled={stepsLocked} onChange={chooseJudge} />
      {judgeAlternative && <Button variant="secondary" size="sm" disabled={stepsLocked} onClick={() => chooseJudge({ runtime: judgeAlternative.id })}>Use {judgeAlternative.presentation.name}</Button>}
    </div>} /></Rows>}
    {hasAttemptCheck && (hasJudge
      ? <Field label="Check each attempt with" hint={checkHint}>{checkControl}</Field>
      : <Rows><Row title={<label htmlFor={checkId}>Check each attempt with</label>} desc={<span id={`${checkId}-hint`}>{checkHint}</span>} control={checkControl({ id: checkId, 'aria-describedby': `${checkId}-hint` })} /></Rows>)}
      {details}
      <FlowPreviewReport preview={preview} flow={flow} warnings={preview.problems.filter(one => one.level === 'warning')} roster={roster} vars={vars} includeNotices={false} groupCandidates />
      </div>
    </div>
  </div>
}

/**
 * The model each agent's seat runs when it names none, keyed by runtime: what the agent starts with in `root`, else
 * its catalogue's default. Absent until read; the same reads each seat's own control makes, shared while in flight.
 */
const useStartModels = (root: string | undefined, runtimes: readonly string[]): ReadonlyMap<string, string | null> => {
  const store = useStore()
  const key = JSON.stringify([root ?? null, [...new Set(runtimes)].sort()])
  const [read, setRead] = useState<{ key: string; models: ReadonlyMap<string, string | null> }>({ key: '', models: new Map() })
  useEffect(() => {
    let live = true
    const wanted = JSON.parse(key)[1] as string[]
    if (!wanted.length) return
    void Promise.all(wanted.map(async runtime => {
      const [models, start] = await Promise.all([store.modelsFor(runtimeId(runtime)).catch(() => []), store.startModelFor(runtimeId(runtime), root).catch(() => null)])
      return [runtime, startingModel(start, models)] as const
    })).then(found => { if (live) setRead({ key, models: new Map(found) }) })
    return () => { live = false }
  }, [key, root, store])
  return read.key === key ? read.models : new Map()
}

/** What the dry run holds for a seat: its taken candidate's, unless the seat has since moved to another agent. */
const heldFor = (seat: FlowSeat | undefined, taken: SeatCandidate | null | undefined): SeatStart | undefined =>
  !seat || seat.runtime === taken?.seat.runtime ? taken?.starts ?? undefined : undefined

const SAME_RACE = 'Both attempts run the same agent with the same model, so this compares two samples of one setup.'

/**
 * What a seat nobody picked an agent for would take, or which of three ways that cannot be said. Why it cannot is
 * the row's to say, under its name.
 */
export type AutomaticSeat =
  | { readonly state: 'taken'; readonly seat: FlowSeat; readonly runtimeName: string; readonly starts?: SeatStart | null }
  | { readonly state: 'checking' | 'none' | 'unknown' }

/** What a dry run's plan says Automatic takes. */
export const automaticOf = (plan: SeatPlan | undefined): AutomaticSeat => {
  const taken = seatTaken(plan)
  return taken ? { state: 'taken', seat: taken.seat, runtimeName: taken.runtimeName, starts: taken.starts } : { state: 'none' }
}

const UNTAKEN = { checking: 'checking…', none: 'nothing can run', unknown: 'not known' } as const
/** Said where an agent, asked, names no model it would start with. */
const MODEL_UNKNOWN = 'model not known'

/** One row of a seat's lists. A pick leaves the panel open, so agent, model and effort are chosen from one press. */
const SeatOption = ({ label, hint, refused, busy, selected, title, onSelect }: {
  readonly label: string
  readonly hint?: string
  readonly refused?: string
  readonly busy?: boolean
  readonly selected?: boolean
  readonly title?: string
  readonly onSelect: () => void
}) => <MenuItem label={label} hint={hint} title={title} disabled={refused} busy={busy} selected={selected} keepOpen onSelect={onSelect} />

/**
 * The Automatic row when another agent is picked: it still says what going back takes. Read only while the panel is
 * open, and only for the agent Automatic would take.
 */
const OtherAutomatic = ({ automatic, root, busy, onSelect }: {
  readonly automatic: Extract<AutomaticSeat, { state: 'taken' }>
  readonly root?: string
  readonly busy?: boolean
  readonly onSelect: () => void
}) => {
  const store = useStore()
  const snapshot = useSnapshot()
  const runtime = automatic.seat.runtime
  const named = automatic.seat.model ?? automatic.starts?.model
  const [read, setRead] = useState<{ models: readonly ModelInfo[]; start: Awaited<ReturnType<typeof store.startModelFor>> } | null>(null)
  useEffect(() => {
    let live = true
    void Promise.all([
      store.modelsFor(runtimeId(runtime)).catch(() => []),
      named ? null : store.startModelFor(runtimeId(runtime), root).catch(() => null),
    ]).then(([models, start]) => { if (live) setRead({ models, start }) })
    return () => { live = false }
  }, [runtime, named, root, store])
  const byDefault = read && !named ? agentDefault(read.start, read.models) : null
  const id = named ?? byDefault?.model
  const model = id ? read?.models.find(one => one.id === id)?.displayName ?? id : read ? MODEL_UNKNOWN : undefined
  const level = automatic.seat.effort ?? automatic.starts?.effort
  const effort = level && !leavesEffortToAgent(level)
    ? read?.models.find(one => one.id === id)?.reasoningLevels.find(one => one.id === level)?.label ?? effortWord(level)
    : byDefault?.effortLabel
  const name = snapshot.runtimes.find(one => one.id === runtime)?.presentation.name ?? automatic.runtimeName
  return <SeatOption label={`Automatic: ${[name, model, effort].filter(Boolean).join(' · ')}`} busy={busy} selected={false} onSelect={onSelect} />
}

export const TeamSeatControls = ({ flowRole, label, root, start: offered, memory, seat, automatic, presets, instructions, disabled, optional, display, needs, passed, manual, onChange }: {
  readonly flowRole?: string
  readonly label: string
  /** The access an unattended seat must hold before its runtime can be selected. */
  readonly needs?: CeilingLevel | null
  /** The agents the desk's own check passed over, where it has run. */
  readonly passed?: ReadonlyMap<string, SeatCandidate>
  readonly root?: string
  /**
   * What the dry run holds for a seat nobody chose a model or an effort for: what it will open on, and what the
   * button then names. A dialog with no dry run holds nothing, and everything says the agent's default.
   */
  readonly start?: SeatStart
  /** Only in a dialog with a dry run. */
  readonly memory?: SeatMemory
  readonly seat?: FlowSeat
  /** What picking no agent takes. Absent where a seat cannot be left to that. */
  readonly automatic?: AutomaticSeat
  /** Whole choices the step's own file offers, each an agent with its model and effort. */
  readonly presets?: readonly { readonly seat: FlowSeat; readonly label: string }[]
  readonly instructions?: ReactNode
  readonly disabled?: boolean
  readonly optional?: boolean
  /** A manual seat can return to the role's automatic preference. */
  readonly manual?: boolean
  readonly display?: boolean
  readonly onChange: (seat: FlowSeat | undefined) => void
}) => {
  const store = useStore()
  const snapshot = useSnapshot()
  const taken = automatic?.state === 'taken' ? automatic : null
  const effectiveSeat = seat ?? taken?.seat
  const runtime = effectiveSeat?.runtime
  const [catalog, setCatalog] = useState<{ runtime?: string; models: readonly ModelInfo[] }>({ models: [] })
  useEffect(() => {
    let live = true
    if (runtime) void store.modelsFor(runtimeId(runtime)).then(models => { if (live) setCatalog({ runtime, models }) }, () => { if (live) setCatalog({ runtime, models: [] }) })
    return () => { live = false }
  }, [runtime, store])
  // A Seat that names no model, and that no dry run holds one for, runs whatever the agent's own configuration
  // starts with, which can differ from the catalogue's default (#2323).
  const [start, setStart] = useState<{ key: string; value: Awaited<ReturnType<typeof store.startModelFor>> } | null>(null)
  // A Seat that names its model never shows the start model, so it is not read:
  // the read can wake an idle runtime and leave a probe conversation behind (#2524).
  const startKey = runtime && !effectiveSeat?.model ? JSON.stringify([runtime, root ?? null]) : null
  useEffect(() => {
    let live = true
    if (runtime && startKey) void store.startModelFor(runtimeId(runtime), root).then(
      value => { if (live) setStart({ key: startKey, value }) },
      () => { if (live) setStart({ key: startKey, value: null }) })
    return () => { live = false }
  }, [runtime, root, startKey, store])
  const started = start?.key === startKey ? start : null
  const defaults = started?.value
  const models = catalog.runtime === runtime ? catalog.models : runtime === snapshot.activeRuntime ? snapshot.models : []
  const listedModels = withoutRepeatedNames({
    type: 'select', id: 'model', label: 'Model', currentValue: effectiveSeat?.model ?? '',
    choices: models.filter(one => !one.hidden).map(one => ({ value: one.id, label: one.displayName, aliasOf: one.aliasOf })),
  }).choices
  const modelNames = new Map<string, number>()
  for (const one of listedModels) modelNames.set(one.label, (modelNames.get(one.label) ?? 0) + 1)
  // What the dry run holds for a seat left to choose: it is what will run (#2979).
  const held = effectiveSeat && leftToChoose(effectiveSeat) ? offered : undefined
  // Only an agent that cannot say what it starts with is taken at its catalogue's word. A Seat that names its model
  // asks nothing, and says what the default is only where that is known already.
  const byDefault = agentDefault(started ? started.value : runtime ? snapshot.startModels?.[startKeyOf(runtime, root)] : undefined, models)
  const modelLabel = (id: string | null | undefined) => id ? models.find(one => one.id === id)?.displayName ?? id : undefined
  // The model the seat will run: the one it names, else the one held for it, else its agent's default.
  const runs = effectiveSeat?.model || held?.model
  const model = models.find(one => one.id === (runs || byDefault?.model))
  const selectedRuntime = snapshot.runtimes.find(one => one.id === seat?.runtime)
  // Opening the menu checks registered runtimes whose capabilities are unknown.
  // Only a declared ceiling makes an unattended seat eligible.
  const [checking, setChecking] = useState<ReadonlySet<string>>(new Set())
  const checkUnknown = (open: boolean) => {
    if (!open || !needs) return
    const unknown = snapshot.runtimes.filter(one => ceilingUnknown(one) && !checking.has(one.id)).map(one => one.id)
    if (!unknown.length) return
    setChecking(now => new Set([...now, ...unknown]))
    for (const id of unknown) void store.readDeclarations(runtimeId(id)).then(() => setChecking(now => { const next = new Set(now); next.delete(id); return next }))
  }
  const installed = useInstalledAgents(store, snapshot.runtimes)
  const ADD = 'add:'
  const unverified = needs === 'read' ? 'Read-only access could not be verified.' : 'Access could not be verified.'
  const automaticName = taken
    ? snapshot.runtimes.find(one => one.id === taken.seat.runtime)?.presentation.name ?? taken.runtimeName
    : null
  const agentChoices = [
    ...(seat && !snapshot.runtimes.some(one => one.id === seat.runtime) ? [{ value: seat.runtime, label: 'Selected runtime' }] : []),
    // A runtime the host would refuse for this seat says why on its own row, rather than being taken and then
    // refused above the roles, in the role and in the footer at once (UX round 12-15).
    ...snapshot.runtimes.map(one => {
      // One that never started because it is not installed or is signed out says that, not that it could not be checked.
      const known = ceilingUnknown(one) ? passed?.get(one.id)?.reason : null
      const refused = unheldChoice(one, needs) ?? (known ? reasonWords(known, one.presentation.name) : null)
        ?? (needs && ceilingUnknown(one) ? checking.has(one.id) ? 'Checking…' : unverified : null)
      return { value: one.id, label: one.presentation.name, ...(refused ? { disabled: refused } : {}) }
    }),
  ]
  const offers = installed.offers.map(offer => ({ value: `${ADD}${offer.key}`, label: installed.busy === offer.key ? `Adding ${offer.name}…` : `Add ${offer.name}`,
    // Adding one here registers it and leaves the seat as it was: its own row then says whether it can hold
    // this seat, rather than the seat taking it and then refusing it (UX round 12-16).
    // While one is being added every Add row is only waiting: its own row says "Adding…", and no other row needs a reason.
    title: addInstalledTitle(offer.name), busy: installed.busy !== null }))
  const chooseRuntime = (value: string) => {
    if (disabled) return
    setEffortDropped(null)
    if (!value.startsWith(ADD)) { onChange(value ? { runtime: value } : undefined); return }
    void installed.add(value.slice(ADD.length))
  }
  const runtimeName = selectedRuntime?.presentation.name ?? (seat ? 'Selected runtime' : automaticName ?? (optional ? 'You' : 'Nothing can run'))
  const modelName = modelLabel(runs || byDefault?.model)
  // A seat left to Automatic says so, and what that is; or, where that cannot be known, which way it cannot.
  const left = Boolean(manual && !seat)
  // Only once the agent has been asked and its list read: until then nothing is known either way.
  const unnamed = !modelName && Boolean(started) && catalog.runtime === runtime
  const named = [runtimeName, unnamed ? MODEL_UNKNOWN : modelName].filter(Boolean).join(' · ')
  const summary = left ? `Automatic: ${taken ? named : UNTAKEN[automatic?.state === 'checking' || automatic?.state === 'none' ? automatic.state : 'unknown']}` : named
  // An effort is the default of the model the agent starts with, and of no other.
  const effortByDefault = !runs || isDefaultModel(byDefault, runs, models.map(one => ({ value: one.id, aliasOf: one.aliasOf })))
    ? byDefault?.effortLabel ?? null : null
  // A held effort the agent itself calls "Default" sends no level, so what runs is the agent's own, where that is known.
  const effortOf = (start: SeatStart): string | null => {
    if (!start.effort) return null
    const name = models.find(one => one.id === start.model)?.reasoningLevels.find(one => one.id === start.effort)?.label ?? effortWord(start.effort)
    if (!leavesEffortToAgent(name)) return name
    return isDefaultModel(byDefault, start.model, models.map(one => ({ value: one.id, aliasOf: one.aliasOf }))) ? byDefault?.effortLabel ?? null : null
  }
  const heldEffort = held ? effortOf(held) : null
  const defaultEffort = effectiveSeat?.model || effectiveSeat?.effort ? null : effortByDefault
  // A Seat saved with the agent's own "Default" effort picks no level, which is this list's own first row.
  const pickedEffort = leavesEffortToAgent(effectiveSeat?.effort) ? undefined : effectiveSeat?.effort
  const effortName = effectiveSeat?.effort
    ? model?.reasoningLevels.find(one => one.id === effectiveSeat.effort)?.label ?? effortWord(effectiveSeat.effort)
    : held ? heldEffort : defaultEffort
  const chip = [summary, effortName].filter(Boolean).join(' · ')
  /* The row that picks nothing says what picking it gives. With a choice made the dry run holds nothing any more, so
     it is what the dry run held before: null where that was nothing, undefined where it never ran without a choice. */
  const before = memory?.held
  // A seat that says something of thinking keeps saying it, so nothing is ever held for it.
  const goesBack = Boolean(memory && effectiveSeat && effectiveSeat.thinking === undefined && (effectiveSeat.model || effectiveSeat.effort)) && before !== null
  // An effort and no model holds nothing, and its model is the agent's own.
  const modelGoesBack = goesBack && Boolean(effectiveSeat?.model)
  const modelBack = held ?? (modelGoesBack ? before : undefined)
  // The effort goes back only if the model does too: a model the person or the Flow chose stays, and its effort is the agent's.
  const effortGoesBack = goesBack && (!effectiveSeat?.model || effectiveSeat.model === memory?.pinned)
    && !leavesEffortToAgent(effectiveSeat?.effort) && (before === undefined || Boolean(before?.effort))
  const effortBack = held?.effort ? held : effortGoesBack ? before : undefined
  // A model change keeps the effort the new model also offers; one it does
  // not offer is dropped, and the Effort row says so until the next change.
  const [effortDropped, setEffortDropped] = useState<string | null>(null)
  const changeModel = (value: string) => {
    if (disabled) return
    // With no model named, the row that picks none is the one already selected: it changes nothing.
    if (memory && !value && !effectiveSeat!.model) return
    const effort = pickedEffort
    if (memory) memory.pinned = undefined
    // "Default" runs what the agent starts with, which a seat that named
    // its model never read and the catalogue's default need not be: an effort
    // is kept only for a model known to offer it.
    const next = value ? models.find(one => one.id === value) : undefined
    const keeps = !!effort && !!next?.reasoningLevels.some(one => one.id === effort)
    const was = model?.reasoningLevels.find(one => one.id === effort)?.label ?? effort
    setEffortDropped(effort && !keeps ? next
      ? `${was} is not offered by ${next.displayName}, so the effort went back to its default.`
      : !value && modelGoesBack ? `The model new conversations use may not offer ${was}, so the effort was cleared.`
      : `The default model may not offer ${was}, so the effort went back to its default.` : null)
    onChange({ ...effectiveSeat!, model: value || undefined, effort: keeps ? effort : undefined })
  }
  const changeEffort = (value: string) => {
    if (disabled) return
    setEffortDropped(null)
    // The agent's own "Default" effort is this first row already: picking it changes nothing.
    if (memory && !value && leavesEffortToAgent(effectiveSeat!.effort)) return
    // An effort picked on a held seat keeps the model the button named, and lets it go again with the effort.
    const letGo = !value && Boolean(memory?.pinned) && effectiveSeat!.model === memory?.pinned
    if (memory && (letGo || value && held)) memory.pinned = letGo ? undefined : held!.model
    onChange({ ...effectiveSeat!, ...(value && held ? { model: held.model } : {}), ...(letGo ? { model: undefined } : {}), effort: value || undefined })
  }
  // The independence question's No finds this step's agent by its role (IndependentAnswers).
  const tagRole = useCallback((node: HTMLButtonElement | null) => { if (node && flowRole) node.dataset.flowRole = flowRole }, [flowRole])
  if (display) return <Text role="meta" truncate title={summary}>{summary}</Text>
  const automaticRow = optional
    ? <SeatOption label="You" busy={disabled} selected={!seat} onSelect={() => chooseRuntime('')} />
    : !manual && seat ? null
    : !seat || !taken
      ? <SeatOption label={taken ? `Automatic: ${[named, effortName].filter(Boolean).join(' · ')}` : `Automatic: ${UNTAKEN[automatic && automatic.state !== 'taken' ? automatic.state : 'none']}`}
          busy={disabled} selected={!seat} onSelect={() => chooseRuntime('')} />
      : <OtherAutomatic automatic={taken} root={root} busy={disabled} onSelect={() => chooseRuntime('')} />
  const modelChoices = effectiveSeat ? [
    { value: '', label: held || modelGoesBack ? asNewConversations(modelLabel(modelBack?.model)) : defaultNamed(modelLabel(byDefault?.model)) },
    ...(effectiveSeat.model && !models.some(one => one.id === effectiveSeat.model) ? [{ value: effectiveSeat.model, label: effectiveSeat.model }] : []),
    ...listedModels.map(one => ({ value: one.value, label: one.label, hint: (modelNames.get(one.label) ?? 0) > 1 ? one.value : undefined })),
  ] : []
  const effortShown = Boolean(effectiveSeat && (model?.reasoningLevels.length || effectiveSeat.effort || effortDropped))
  const effortChoices = effortShown ? [
    { value: '', label: held?.effort || effortGoesBack ? asNewConversations(effortBack ? effortOf(effortBack) : null) : defaultNamed(effortByDefault) },
    ...(pickedEffort && !model?.reasoningLevels.some(one => one.id === pickedEffort) ? [{ value: pickedEffort, label: effortWord(pickedEffort) }] : []),
    ...(model?.reasoningLevels.filter(one => !leavesEffortToAgent(one.label)).map(one => ({ value: one.id, label: one.label })) ?? []),
  ] : []
  const modelNote = held && held.model !== defaults?.model ? null : defaults?.note
  return <Popover fullWidth aria-label={`Configure ${label}`} title={chip} disabled={disabled} focusableWhenDisabled align="right" drop="up" panelWidth="columns" triggerRef={tagRole} onOpenChange={checkUnknown}
    triggerVariant={{ variant: 'outline', size: 'sm' }}
    // One line: a long name gives way, and the effort after it stays whole.
    label={<><Text role="row" truncate>{summary}</Text>{effortName && <Text role="row" whole>{` · ${effortName}`}</Text>}<CaretIcon size={13} /></>}>
    {close => <div role="group" aria-label={`${label} configuration`}>
      {/* A pick keeps the panel: only Escape, a press outside, or Shift+Tab leaves it. */}
      <Menu close={() => {}} onEscape={close}>
        <PopoverColumns>
          <PopoverColumn>
            <div role="group" aria-label={`Runtime for ${label}`}>
              <MenuLabel>Runtime</MenuLabel>
              {automaticRow}
              {agentChoices.map(choice => <SeatOption key={choice.value} label={choice.label} refused={'disabled' in choice ? choice.disabled : undefined}
                busy={disabled} selected={choice.value === seat?.runtime} onSelect={() => chooseRuntime(choice.value)} />)}
              {!!offers.length && <>
                <MenuNote>{needs ? 'Seat access is checked after adding.' : 'Add a runtime to make it available for this seat.'}</MenuNote>
                {offers.map(offer => <SeatOption key={offer.value} label={offer.label} title={offer.title} busy={offer.busy || disabled} onSelect={() => chooseRuntime(offer.value)} />)}
              </>}
            </div>
            {!!presets?.length && <div role="group" aria-label={`This step’s own choices for ${label}`}>
              <MenuLabel>This step’s own choices</MenuLabel>
              {presets.map(preset => <SeatOption key={JSON.stringify(preset.seat)} label={preset.label} busy={disabled}
                selected={JSON.stringify(preset.seat) === JSON.stringify(seat)} onSelect={() => { if (!disabled) { setEffortDropped(null); onChange(preset.seat) } }} />)}
            </div>}
          </PopoverColumn>
          <PopoverColumn><div role="group" aria-label={`Model for ${label}`}>
            <MenuLabel>Model</MenuLabel>
            {modelChoices.map(choice => <SeatOption key={choice.value} label={choice.label} hint={'hint' in choice ? choice.hint : undefined}
              busy={disabled} selected={choice.value === (effectiveSeat?.model ?? '')} onSelect={() => changeModel(choice.value)} />)}
            {!effectiveSeat && <MenuNote>Choose a runtime to pick its model.</MenuNote>}
            {effectiveSeat && modelNote && <MenuNote>{modelNote}</MenuNote>}
          </div></PopoverColumn>
          {effortShown && <PopoverColumn><div role="group" aria-label={`Effort for ${label}`}>
            <MenuLabel>Effort</MenuLabel>
            {effortChoices.map(choice => <SeatOption key={choice.value} label={choice.label}
              busy={disabled} selected={choice.value === (pickedEffort ?? '')} onSelect={() => changeEffort(choice.value)} />)}
            {effortDropped && <MenuNote>{effortDropped}</MenuNote>}
          </div></PopoverColumn>}
        </PopoverColumns>
      </Menu>
      {instructions && <PopoverColumnsFoot label="Instructions">{instructions}</PopoverColumnsFoot>}
    </div>}
  </Popover>
}
