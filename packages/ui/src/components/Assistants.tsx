import { useEffect, useRef, useState, useSyncExternalStore } from 'react'

import { ASSISTANT_PERMISSIONS, type Assistant, type AssistantAsk as Ask, type AssistantMay, type AssistantPage as AskedPage, type AssistantPermission, type McpStartsView } from '@harnessdesk/protocol'

import { Banner, Button, Checkbox, Chip, CodeText, ConfirmDialog, Dialog, Fieldset, FormStack, InlineParts, NativeSelect, Row, Rows, Section, Text } from '../design'
import { sanitizeText } from '../lib/sanitize'
import { fullWhen, shortWhen } from '../lib/when'
import { useDestinationActive } from '../panels/destination-page'
import { useStore } from '../state/context'

/** What each permission is called and covers. The same words on the page that asks and in Settings. */
const PERMISSIONS: Readonly<Record<AssistantPermission, { readonly label: string; readonly covers: string }>> = {
  look: { label: 'Read', covers: 'Agents, projects, work and its results' },
  start: { label: 'Start work', covers: 'Tasks, saved Flows and plugin tools. This can use your agents’ plans.' },
  settings: { label: 'Change settings', covers: 'Models, options, and plugins on or off' },
}
/** Said before a person allows anything: what no tick gives. */
export const ASSISTANT_NEVER = 'It can’t answer an agent’s requests, give an agent more access, merge or install.'
export const ASSISTANT_WHERE = 'Only on this computer. No account needed.'
const DAILY_LABEL = 'Starts a day'
/** The daily numbers offered. The desk accepts any from 1 to 50; a number set elsewhere is shown too. */
const DAILY_CHOICES = [1, 3, 5, 10, 20, 50] as const

const mayWords = (may: AssistantMay): string => ASSISTANT_PERMISSIONS.filter(one => may[one]).map(one => PERMISSIONS[one].label).join(', ') || 'Not allowed'

const useAction = () => {
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null)
  const run = async (action: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true); setError(null)
    try { await action(); return true }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'HarnessDesk did not answer.'); return false }
    finally { setBusy(false) }
  }
  return { busy, error, run }
}

/** The three ticks, and where they count. `asked` marks what the assistant's call needs; `locked` is not this page's to change. */
const AssistantTicks = ({ may, asked = [], locked = [], busy, onChange }: {
  readonly may: AssistantMay
  readonly asked?: readonly AssistantPermission[]
  readonly locked?: readonly AssistantPermission[]
  readonly busy: boolean
  readonly onChange: (permission: AssistantPermission, allowed: boolean) => void
}) => <>
  {/* The one way there is today. It becomes a choice when an assistant elsewhere can connect. */}
  <Fieldset legend="Where"><Text role="prose">{ASSISTANT_WHERE}</Text></Fieldset>
  <Fieldset legend="What it may do">
    {ASSISTANT_PERMISSIONS.map(one => <Checkbox key={one} checked={may[one]} disabled={busy || locked.includes(one)}
      onCheckedChange={next => onChange(one, next === true)}
      label={asked.includes(one) ? <InlineParts>{PERMISSIONS[one].label}<Chip tone="neutral" size="sm" title="What this assistant is trying to do needs it">Asked for</Chip></InlineParts> : PERMISSIONS[one].label}
      hint={PERMISSIONS[one].covers} />)}
  </Fieldset>
  <Text as="p" role="prose">{ASSISTANT_NEVER}</Text>
</>

const AssistantPage = ({ ask }: { readonly ask: Ask }) => {
  const store = useStore()
  const { busy, error, run } = useAction()
  const held = ask.may
  const [may, setMay] = useState<AssistantMay>(held ?? { look: true, start: false, settings: false })
  const wanted = ask.needs.filter(one => one !== 'look' && !held?.[one])
  const name = <CodeText as="code" size="inherit">{sanitizeText(ask.name)}</CodeText>
  return <ConfirmDialog title={held ? 'Allow this assistant to do more?' : 'Allow this assistant?'} confirmLabel="Allow" cancelLabel="Don’t allow" busy={busy}
    // It already has what is ticked, so Allow would answer nothing until something more is.
    pending={held !== null && !ASSISTANT_PERMISSIONS.some(one => may[one] && !held[one])}
    onConfirm={() => void run(() => store.assistants.allow(ask.id, may))} onCancel={() => void run(() => store.assistants.refuse(ask.id))}>
    <FormStack>
    <Text as="p" role="prose">{held
      ? <>The assistant you allowed as {name} now asks for more. HarnessDesk can’t check that name. Allow it only if you just asked for this.</>
      : <>A program on this computer calls itself {name} and wants to use HarnessDesk. HarnessDesk can’t check that name. Allow it only if you just asked for this.</>}</Text>
    <AssistantTicks may={may} asked={wanted} locked={ASSISTANT_PERMISSIONS.filter(one => one === 'look' || held?.[one])} busy={busy}
      onChange={(one, allowed) => setMay({ ...may, [one]: allowed })} />
    {error && <Banner role="alert" tone="warning">{error}</Banner>}
    </FormStack>
  </ConfirmDialog>
}

/** An assistant is asking to use this desk. Whatever page is open, the person is asked once, one assistant at a time. */
export const AssistantAsk = () => {
  const store = useStore()
  const state = useSyncExternalStore(store.assistants.subscribe, () => store.assistants.state)
  const phones = useSyncExternalStore(store.phone.subscribe, () => store.phone.state)
  const ask = state.asking[0]
  // Two questions are never stacked: a phone's is answered first, and this one keeps waiting at the desk.
  if (!ask || phones.pending.length > 0) return null
  // A new question is a new page: what was ticked for the one before does not carry into it.
  return <AssistantPage key={ask.id} ask={ask} />
}

/** Said on the install page when an assistant asked for it: the source came from there, and the choice does not. */
export const ASSISTANT_INSTALL = 'An assistant asked to install this plugin.'

/** Opens a page of the app's own that an assistant asked for, once. What the person does there never reaches the assistant. */
export const useAssistantPage = (open: (page: AskedPage) => void) => {
  const store = useStore()
  const page = useSyncExternalStore(store.assistants.subscribe, () => store.assistants.state.page)
  const opened = useRef<string | null>(null)
  useEffect(() => {
    if (!page || opened.current === page.id) return
    opened.current = page.id
    open(page)
    // Unsaid, the desk forgets the page by itself; this window has already opened it.
    void store.assistants.pageOpened(page.id).catch(() => {})
  }, [open, page, store])
}

const AssistantChange = ({ assistant, onClose }: { readonly assistant: Assistant; readonly onClose: () => void }) => {
  const store = useStore()
  const { busy, error, run } = useAction()
  const [may, setMay] = useState<AssistantMay>({ look: assistant.look, start: assistant.start, settings: assistant.settings })
  const change = (one: AssistantPermission, allowed: boolean) => setMay(one === 'look' && !allowed
    ? { look: false, start: false, settings: false } : { ...may, [one]: allowed, ...(allowed ? { look: true } : {}) })
  return <Dialog title={sanitizeText(assistant.name)} onClose={onClose} footer={<>
    <Button disabled={busy} onClick={() => void run(() => store.assistants.set(assistant.id, may)).then(saved => { if (saved) onClose() })}>Save</Button>
    <Button variant="quiet" disabled={busy} onClick={onClose}>Cancel</Button>
  </>}>
    <AssistantTicks may={may} busy={busy} onChange={change} />
    {error && <Banner role="alert" tone="warning">{error}</Banner>}
  </Dialog>
}

/** Settings › Permissions › Assistants: everyone who has asked, what each may do, and how much work they may start in a day. */
export const AssistantsSection = () => {
  const store = useStore(), active = useDestinationActive()
  const state = useSyncExternalStore(store.assistants.subscribe, () => store.assistants.state)
  const [changing, setChanging] = useState<string | null>(null), [removing, setRemoving] = useState<Assistant | null>(null)
  const { busy, error, run } = useAction()
  const now = Date.now()
  const open = state.assistants.find(one => one.id === changing)
  return <Section title="Assistants" description="Programs on this computer that use HarnessDesk for you. Each asks you the first time.">
    {state.everyone && <Banner>Every assistant is allowed on this desk: HARNESSDESK_ASSISTANTS is set in its environment.</Banner>}
    {error && <Banner role="alert" tone="warning">{error}</Banner>}
    <Rows>
      {state.assistants.map(one => <Row key={one.id} title={sanitizeText(one.name)} titleChip={<Chip tone="neutral">{mayWords(one)}</Chip>}
        desc={<span title={one.lastUsedAt === null ? undefined : fullWhen(one.lastUsedAt)}>{one.lastUsedAt === null ? 'Not used yet' : `Last used ${shortWhen(one.lastUsedAt, now)}`}</span>}
        control={<InlineParts wrap={false}>
          <Button variant="outline" disabled={busy} aria-label={`Change what ${sanitizeText(one.name)} may do`} onClick={() => setChanging(one.id)}>Change</Button>
          <Button variant="destructive" disabled={busy} aria-label={`Remove ${sanitizeText(one.name)}`} onClick={() => setRemoving(one)}>Remove</Button>
        </InlineParts>} />)}
      <DailyStartsRow active={active} />
    </Rows>
    {open && <AssistantChange assistant={open} onClose={() => setChanging(null)} />}
    {removing && <ConfirmDialog title={`Remove ${sanitizeText(removing.name)}?`} confirmLabel="Remove" tone="destructive" busy={busy}
      onConfirm={() => void run(() => store.assistants.remove(removing.id)).then(() => setRemoving(null))} onCancel={() => setRemoving(null)}>
      <Text role="prose">It is disconnected now and has to ask you again. Work it started goes on.</Text>
    </ConfirmDialog>}
  </Section>
}

/**
 * How many times a day assistants may start work, all of them together. The
 * desk holds this, not window preferences, and a start it refuses is not counted.
 */
const DailyStartsRow = ({ active }: { readonly active: boolean }) => {
  const store = useStore()
  const saving = useRef(false)
  const readRevision = useRef(0)
  const [view, setView] = useState<McpStartsView | null>(null)
  const [busy, setBusy] = useState(false)

  const read = (): (() => void) => {
    const revision = ++readRevision.current
    let live = true
    void store.loadMcpStarts().then((next) => {
      if (live && revision === readRevision.current && !saving.current) setView(next)
    })
    return () => { live = false }
  }

  useEffect(() => {
    if (!active || saving.current) return
    setView(null)
    return read()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, store])

  const change = async (dailyStarts: number): Promise<void> => {
    if (view === null || saving.current) return
    readRevision.current++
    saving.current = true
    const before = view
    setView({ ...view, dailyStarts })
    setBusy(true)
    let saved: McpStartsView | null = null
    try {
      saved = await store.setMcpStarts(before.revision, dailyStarts)
      setView(saved ?? before)
    } finally {
      saving.current = false
      setBusy(false)
    }
    // A refused save may mean the stored revision moved on: read it again.
    if (saved === null) read()
  }

  const choices = view && !DAILY_CHOICES.includes(view.dailyStarts as typeof DAILY_CHOICES[number])
    ? [...DAILY_CHOICES, view.dailyStarts].sort((a, b) => a - b) : [...DAILY_CHOICES]

  return <Row title={DAILY_LABEL}
    tooltip="For all assistants together, counted from midnight, your time. A start that fails is not counted."
    desc={view ? `${view.started} of ${view.dailyStarts} used today` : undefined}
    control={<NativeSelect aria-label={DAILY_LABEL} value={String(view?.dailyStarts ?? 5)} disabled={view === null || busy}
      onChange={(event) => void change(Number(event.target.value))}>
      {choices.map((count) => <option key={count} value={count}>{count}</option>)}
    </NativeSelect>} />
}
