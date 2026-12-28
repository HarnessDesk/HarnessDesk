import { useEffect, useRef, useState, useSyncExternalStore } from 'react'

import { ASSISTANT_PERMISSIONS, ASSISTANT_PERMISSION_WORDS as PERMISSIONS, ASSISTANT_PLACES, MCP_DAILY_STARTS_DEFAULT, type Assistant, type AssistantAsk as Ask, type AssistantMay, type AssistantPage as AskedPage, type AssistantPermission, type AssistantWhere, type McpStartsView, type PhoneLinkState } from '@harnessdesk/protocol'

import { Banner, Button, Checkbox, Chip, CodeText, ConfirmDialog, Dialog, DialogBoundary, Fieldset, FormStack, InlineParts, NativeSelect, Row, Rows, Section, Text } from '../design'
import { sanitizeText } from '../lib/sanitize'
import { fullWhen, shortWhen } from '../lib/when'
import { useDestinationActive } from '../panels/destination-page'
import { useStore } from '../state/context'
import { ConnectAssistantRow, useAssistantsElsewhere } from './ConnectAssistant'
import { useAction } from './use-action'

const DAILY_LABEL = 'Starts a day'
/** The daily numbers offered. The desk accepts any from 1 to 50; a number set elsewhere is shown too. */
const DAILY_CHOICES = [1, 3, 5, 10, 20, 50] as const

const mayWords = (may: AssistantMay): string => ASSISTANT_PERMISSIONS.filter(one => may[one]).map(one => PERMISSIONS[one].label).join(', ') || 'Not allowed'

/** How much work assistants may start in a day, said where it is allowed. Nothing until the desk has said it. */
const useDailyStarts = (): number | null => {
  const store = useStore()
  const [daily, setDaily] = useState<number | null>(null)
  useEffect(() => {
    let live = true
    void store.loadMcpStarts().then(view => { if (live) setDaily(view?.dailyStarts ?? null) })
    return () => { live = false }
  }, [store])
  return daily
}

/** Where it is used from, who can read what passes, and the ticks there are for that place. `asked` marks what the assistant's call needs; `locked` is not this page's to change. */
const AssistantTicks = ({ where, may, asked = [], locked = [], busy, onChange }: {
  readonly where: AssistantWhere
  readonly may: AssistantMay
  readonly asked?: readonly AssistantPermission[]
  readonly locked?: readonly AssistantPermission[]
  readonly busy: boolean
  readonly onChange: (permission: AssistantPermission, allowed: boolean) => void
}) => {
  const daily = useDailyStarts()
  const place = ASSISTANT_PLACES[where]
  const chips = (one: AssistantPermission) => [
    ...(one === 'start' && daily !== null ? [<Chip key="daily" tone="neutral" size="sm" title="For all assistants together. Each task, and each further message to one, counts.">Up to {daily} a day</Chip>] : []),
    ...(asked.includes(one) ? [<Chip key="asked" tone="neutral" size="sm" title="What this assistant is trying to do needs it">Asked for</Chip>] : []),
  ]
  return <>
  <Fieldset legend="Where"><Text role="prose">{place.where}</Text></Fieldset>
  {place.reads && <Fieldset legend="Who can read it"><Text role="prose">{place.reads}</Text></Fieldset>}
  <Fieldset legend="What it may do">
    {place.permissions.map(one => <Checkbox key={one} checked={may[one]} disabled={busy || locked.includes(one)}
      onCheckedChange={next => onChange(one, next === true)}
      label={chips(one).length > 0 ? <InlineParts>{place.words[one].label}{chips(one)}</InlineParts> : place.words[one].label}
      hint={place.words[one].covers} />)}
  </Fieldset>
  <Text as="p" role="prose">{place.never}</Text>
  </>
}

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
      : ask.where === 'account'
      ? <>An assistant that calls itself {name} wants to connect through your HarnessDesk account. HarnessDesk can’t check that name. Allow it only if you are connecting it now.</>
      : <>A program on this computer calls itself {name} and wants to use HarnessDesk. HarnessDesk can’t check that name. Allow it only if you just asked for this.</>}</Text>
    <AssistantTicks where={ask.where} may={may} asked={wanted} locked={ASSISTANT_PERMISSIONS.filter(one => one === 'look' || held?.[one])} busy={busy}
      onChange={(one, allowed) => setMay({ ...may, [one]: allowed })} />
    {error && <Banner role="alert" tone="warning">{error}</Banner>}
    </FormStack>
  </ConfirmDialog>
}

/** Whether a phone or a browser is being asked about. An assistant from the account waits in the same list, and its question is this one. */
const phoneAsking = (phones: PhoneLinkState): boolean => phones.pending.some(one => one.kind !== 'assistant')

/** An assistant is asking to use this desk. Whatever page is open, the person is asked once, one assistant at a time. */
export const AssistantAsk = () => {
  const store = useStore()
  const state = useSyncExternalStore(store.assistants.subscribe, () => store.assistants.state)
  const phones = useSyncExternalStore(store.phone.subscribe, () => store.phone.state)
  const ask = state.asking[0]
  // Two questions are never stacked: a phone's is answered first, and this one keeps waiting at the desk.
  if (!ask || phoneAsking(phones)) return null
  // A new question is a new page: what was ticked for the one before does not carry into it.
  return <DialogBoundary subject={ask.id} onClose={() => { void store.assistants.refuse(ask.id).catch(() => {}) }}><AssistantPage key={ask.id} ask={ask} /></DialogBoundary>
}

/** Said on the install page when an assistant asked for it: the source came from there, and the choice does not. */
export const ASSISTANT_INSTALL = 'An assistant asked to install this plugin.'

type FolderPage = Extract<AskedPage, { readonly page: 'addProject' }>

/** Opens a page of the app's own that an assistant asked for, once. What the person does there never reaches the assistant. A folder is a question, which `AssistantProject` asks. */
export const useAssistantPage = (open: (page: Exclude<AskedPage, FolderPage>) => void) => {
  const store = useStore()
  const page = useSyncExternalStore(store.assistants.subscribe, () => store.assistants.state.page)
  const opened = useRef<string | null>(null)
  useEffect(() => {
    if (!page || page.page === 'addProject' || opened.current === page.id) return
    opened.current = page.id
    open(page)
    // Unsaid, the desk forgets the page by itself; this window has already opened it.
    void store.assistants.pageOpened(page.id).catch(() => {})
  }, [open, page, store])
}

/** An assistant asked for a folder. Adding it is the person's, because an assistant may work in every project that is open. */
export const AssistantProject = () => {
  const store = useStore()
  const { page, asking } = useSyncExternalStore(store.assistants.subscribe, () => store.assistants.state)
  const phones = useSyncExternalStore(store.phone.subscribe, () => store.phone.state)
  if (page?.page !== 'addProject' || asking.length > 0 || phoneAsking(phones)) return null
  return <DialogBoundary subject={page.id} onClose={() => { void store.assistants.pageOpened(page.id).catch(() => {}) }}><ProjectPage key={page.id} page={page} /></DialogBoundary>
}

const ProjectPage = ({ page: { id, folder, show } }: { readonly page: FolderPage }) => {
  const store = useStore()
  const { busy, error, run } = useAction()
  // The desk keeps the question until it is answered, in this window or another.
  const answered = () => store.assistants.pageOpened(id)
  // An assistant that opened HarnessDesk on the folder brings the window to it. One that asked in passing leaves the page alone.
  const add = () => show ? store.goToAddedProject(folder) : store.reopenWorkspaceInPlace(folder.path, folder)
  return <ConfirmDialog title="Add this folder as a project?" confirmLabel="Add project" cancelLabel="Don’t add" busy={busy}
    onConfirm={() => void run(async () => { if (await add()) await answered() })} onCancel={() => void run(answered)}>
    <FormStack>
      <Text as="p" role="prose"><CodeText as="code" size="inherit">{sanitizeText(folder.path)}</CodeText></Text>
      <Text as="p" role="prose">An assistant asked for this folder. Once you add it, the assistants you allow can read it, and work in it if they may start work.</Text>
      {error && <Banner role="alert" tone="warning">{error}</Banner>}
    </FormStack>
  </ConfirmDialog>
}

const AssistantChange = ({ assistant, onClose }: { readonly assistant: Assistant; readonly onClose: () => void }) => {
  const store = useStore()
  const { busy, error, run } = useAction()
  /** Only what was pressed here. The rest stays as the desk has it, which another window can change meanwhile. */
  const [changes, setChanges] = useState<Partial<AssistantMay>>({})
  // Everything needs Read. Where it was taken away meanwhile, what was pressed on top of it goes with it.
  const pressed = assistant.look || changes.look ? changes : {}
  const may: AssistantMay = { look: assistant.look, start: assistant.start, settings: assistant.settings, ...pressed }
  const change = (one: AssistantPermission, allowed: boolean) => setChanges(one === 'look' && !allowed
    ? { look: false, start: false, settings: false } : { ...pressed, [one]: allowed, ...(allowed && !may.look ? { look: true } : {}) })
  return <Dialog title={sanitizeText(assistant.name)} onClose={onClose} footer={<>
    <Button disabled={busy} onClick={() => void run(() => store.assistants.set(assistant.id, pressed)).then(saved => { if (saved) onClose() })}>Save</Button>
    <Button variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
  </>}>
    <AssistantTicks where={assistant.where} may={may} busy={busy} onChange={change} />
    {error && <Banner role="alert" tone="warning">{error}</Banner>}
  </Dialog>
}

/** Settings › Permissions › Assistants: everyone who has asked, what each may do, and how much work they may start in a day. */
export const AssistantsSection = () => {
  const store = useStore(), active = useDestinationActive()
  const state = useSyncExternalStore(store.assistants.subscribe, () => store.assistants.state)
  const [changing, setChanging] = useState<string | null>(null), [removing, setRemoving] = useState<Assistant | null>(null)
  const { busy, error, run } = useAction()
  // One the person connected before stays theirs to change, also when the account offers no new ones.
  const elsewhere = useAssistantsElsewhere() || state.assistants.some(one => one.where === 'account')
  const now = Date.now()
  const open = state.assistants.find(one => one.id === changing)
  return <Section title="Assistants" description={`They use HarnessDesk for you, from this computer${elsewhere ? ' or through your account' : ''}. Each asks you the first time.`}>
    {state.everyone && <Banner>Every assistant on this computer is allowed: HARNESSDESK_ASSISTANTS is set in the desk’s environment.</Banner>}
    {error && <Banner role="alert" tone="warning">{error}</Banner>}
    <Rows>
      {state.assistants.map(one => <Row key={one.id} title={sanitizeText(one.name)} titleChip={<InlineParts><Chip tone="neutral">{mayWords(one)}</Chip>{one.where === 'account' && <Chip tone="neutral" title={ASSISTANT_PLACES.account.where}>Account</Chip>}</InlineParts>}
        desc={<span title={one.lastUsedAt === null ? undefined : fullWhen(one.lastUsedAt)}>{one.lastUsedAt === null ? 'Not used yet' : `Last used ${shortWhen(one.lastUsedAt, now)}`}</span>}
        control={<InlineParts wrap={false}>
          <Button variant="outline" disabled={busy} aria-label={`Change what ${sanitizeText(one.name)} may do`} onClick={() => setChanging(one.id)}>Change</Button>
          <Button variant="destructive" disabled={busy} aria-label={`Remove ${sanitizeText(one.name)}`} onClick={() => setRemoving(one)}>Remove</Button>
        </InlineParts>} />)}
      <ConnectAssistantRow />
      <DailyStartsRow active={active} />
    </Rows>
    {open && <AssistantChange assistant={open} onClose={() => setChanging(null)} />}
    {removing && <ConfirmDialog title={`Remove ${sanitizeText(removing.name)}?`} confirmLabel="Remove" tone="destructive" busy={busy}
      onConfirm={() => void run(() => store.assistants.remove(removing.id)).then(() => setRemoving(null))} onCancel={() => setRemoving(null)}>
      <Text role="prose">{removing.where === 'account' ? 'It is disconnected now and needs a new pairing code to come back.' : 'It is disconnected now and has to ask you again.'} Work it started goes on.</Text>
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
    control={<NativeSelect aria-label={DAILY_LABEL} value={String(view?.dailyStarts ?? MCP_DAILY_STARTS_DEFAULT)} disabled={view === null || busy}
      onChange={(event) => void change(Number(event.target.value))}>
      {choices.map((count) => <option key={count} value={count}>{count}</option>)}
    </NativeSelect>} />
}
