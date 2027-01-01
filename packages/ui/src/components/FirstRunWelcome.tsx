import { useEffect, useRef, type ReactNode } from 'react'

import { runtimeId, type RuntimeId, type RuntimeInfo } from '@harnessdesk/protocol'

import { handOverToComposer } from '../lib/compose'
import { isAutomaticWorktreeDraft } from '../lib/draft-isolation'
import { addIncludedTitle, addInstalledTitle, useInstalledAgents, type InstalledOffer } from '../lib/first-run'
import { folderName } from '../lib/projects'
import { canBeFixedInATerminal, isBlocking, readinessOfRuntime, type Readiness } from '../lib/readiness'
import { useTreeRefresh } from '../lib/tree-refresh'
import { useShell } from '../panels/views'
import { useRuntime, useSnapshot, useStore } from '../state/context'
import { draftIdOf } from '../state/snapshot'
import {
  Button, Chip, ConversationEmptySection, ConversationEmptyState, IconTile, InlineParts, Menu, MenuItem, MenuNote, Popover, Row, Rows, Text,
} from '../design'
import { runtimeTint } from '../lib/accounts'
import { RuntimeMark } from './RuntimeBrandIcons'
import { chooseProjectForDraft } from './ComposerControls'
import { FolderIcon } from './Icons'
import { RuntimeFace } from './RuntimeFace'
import { HealthWords, MoreRuntimes } from './RuntimeSetup'

/** The pitch: what the desk is for, in the words a newcomer has before any of ours. */
export const WELCOME_PITCH = 'Give a coding agent a task in a folder of yours, and follow its work here.'

/** Three first tasks that work in any folder, so the first send needs no idea of its own. */
export const WELCOME_EXAMPLES = ['Explain this project', 'Find and fix a failing test', 'Add a README'] as const

/**
 * Where the first task's changes will be, while the draft goes into a worktree
 * nobody chose. The composer's chip says "New worktree" and means nothing yet
 * to a newcomer, who looks in the folder afterwards and finds it unchanged.
 */
export const WELCOME_SEPARATE_COPY = 'Changes go to a separate copy, a new worktree, until you merge them.'

/**
 * How many not-yet-added programs a ready desk shows before the rest fold
 * behind one row. With a runtime that can already take the task, the list is
 * a side door, and a Mac with eight agent programs installed pushed the
 * folder — the one choice left before a first send — under the fold (blind
 * test round 9, tester B's goal P2).
 */
export const WELCOME_OFFERS_SHOWN = 2

/** An offer is not a runtime yet: its face is drawn from its key and name, as the Add a runtime page draws one. */
export const OfferFace = ({ offer }: { offer: InstalledOffer }) => {
  const runtime = { id: runtimeId(offer.key), presentation: offer }
  return <IconTile shape="face" tint={runtimeTint(runtime)}>
    <RuntimeMark runtime={runtime} size={16} />
  </IconTile>
}

const sentence = (parts: readonly string[]): string => {
  const joined = parts.join(', or ')
  return joined.charAt(0).toUpperCase() + joined.slice(1)
}

/**
 * The first-run welcome (#2346, the owner's Option A): a new draft on a desk
 * that has not finished a turn yet opens on this instead of the plain empty
 * pane, and it stops by itself once one has.
 *
 * Everything a newcomer needs before a first send is one row or one button
 * here: each runtime on the desk with its state and its one next move (sign
 * in, use it, or the command that installs it), each runtime installed on this
 * Mac one Add away, the folder the task will run in, and three tasks to start
 * from. On a Mac with none installed, the ones HarnessDesk carries a copy of
 * come first: they need no command at all. It decides nothing
 * the rest of the app does not: readiness is `readinessOfRuntime`, the offers
 * are `useInstalledAgents`, Add is the strip's Add (#2333), and an example
 * only fills the composer — sending stays the person's.
 */
export const FirstRunWelcome = ({
  height,
  onSignIn,
  onOpenRuntimes,
}: {
  height?: 'pane' | 'content'
  onSignIn: (runtime?: RuntimeId) => void
  onOpenRuntimes: () => void
}) => {
  const store = useStore()
  const snapshot = useSnapshot()
  const shell = useShell()
  const draftRuntime = useRuntime()
  const personPicked = snapshot.draftRuntimeChoices.get(draftIdOf(snapshot)) === 'person'
  const installed = useInstalledAgents(store, snapshot.runtimes, { readAgain: true })
  const add = (offer: string) => { void installed.add(offer, { selectForDraft: 'welcome' }) }
  // A person who installs one in the desk's own terminal never leaves the window, so there is no
  // return to notice. This page also looks every few seconds, while it is in front and one is missing.
  const { tick } = useTreeRefresh(snapshot.runtimes.some(info => canBeFixedInATerminal(snapshot.healthByRuntime[info.id])))
  useEffect(() => { if (tick > 0) void store.lookAgain() }, [store, tick])

  // Sign-in state per runtime comes from the same read the settings page
  // uses; without it every account-bearing runtime would look unchecked.
  useEffect(() => {
    void store.loadAccounts({ background: true })
  }, [store])

  const states = new Map<RuntimeId, Readiness>(
    snapshot.runtimes.map(info => [info.id, readinessOfRuntime(info, snapshot)]),
  )
  // Keep the folder, examples and list in place when Add selects an agent
  // that needs attention and another runtime can already take the task.
  const ready = [...states.values()].some(state => !isBlocking(state))
  const outOfQuota = snapshot.runtimes.filter(info => states.get(info.id) === 'limit')

  // The draft's runtime is a state, said on its name's line: a sentence under
  // that one row only marked which was chosen, and left the list ragged
  // (AGENTS.md rule 9). A runtime out of quota says so on its own row.
  const selectedTitle = (info: RuntimeInfo): string =>
    outOfQuota.length > 0
      ? `${info.presentation.name} runs your tasks while ${outOfQuota.map(one => one.presentation.name).join(' and ')} ${outOfQuota.length > 1 ? 'are' : 'is'} out of quota.`
      : `${info.presentation.name} runs your tasks.`

  const descOf = (info: RuntimeInfo): ReactNode => {
    const health = snapshot.healthByRuntime[info.id]
    return health?.state === 'unavailable' ? <HealthWords health={health} /> : undefined
  }

  const controlOf = (info: RuntimeInfo, state: Readiness): ReactNode =>
    state === 'signin'
      ? <Button type="button" size="sm" variant="secondary" onClick={() => onSignIn(info.id)}>Sign in</Button>
      // As the composer's runtime chooser would: one not yet asked about its account can still take the draft.
      : !isBlocking(state) && info.id !== draftRuntime.id
        ? <Button type="button" size="sm" variant="secondary" aria-label={`Use ${info.presentation.name}`}
          onClick={() => { void store.selectRuntime(info.id); installed.check(info.id) }}>Use</Button>
        : null

  // The composer's own folder choice, so a carried draft survives it.
  const chooseFolder = () => chooseProjectForDraft(store, shell.chooseProject)
  const folderPath = snapshot.workspace?.path ?? null
  const folder = folderPath ? folderName(folderPath) : null

  // Rows keep the place they first had while the card is open: an Add turns
  // an offer into a runtime and reshuffles both lists, and the next click must
  // land on the row the person was looking at. Sorted once, as rows appear:
  // each goes above the runtimes that are not installed, whose only move is a
  // command in a terminal, and below everything else.
  const slots = useRef<string[]>([])
  const offered = useRef(new Set<string>())
  const rows: Map<string, { readonly key: string; readonly kind: 'runtime'; readonly info: RuntimeInfo } | { readonly key: string; readonly kind: 'offer'; readonly offer: InstalledOffer; readonly included?: boolean }> = new Map()
  for (const info of snapshot.runtimes) rows.set(info.id, { key: info.id, kind: 'runtime', info })
  for (const offer of installed.offers) {
    offered.current.add(offer.key)
    if (!rows.has(offer.key)) rows.set(offer.key, { key: offer.key, kind: 'offer', offer })
  }
  // Only while nothing can take the task: a ready desk has no use for one more.
  if (!ready) for (const offer of installed.included) if (!rows.has(offer.key)) rows.set(offer.key, { key: offer.key, kind: 'offer', offer, included: true })
  const isMissing = (key: string): boolean => states.get(runtimeId(key)) === 'missing'
  for (const key of rows.keys()) {
    if (slots.current.includes(key)) continue
    const firstMissing = isMissing(key) ? -1 : slots.current.findIndex(isMissing)
    slots.current.splice(firstMissing === -1 ? slots.current.length : firstMissing, 0, key)
  }
  const orderedRows = slots.current.flatMap(key => rows.get(key) ?? [])
  // A registered offer keeps its slot. Making it a runtime does not pull another
  // offer out of the menu into the list under it.
  const filled = orderedRows.filter(row => row.kind === 'runtime' && offered.current.has(row.key)).length
  const offerRoom = Math.max(0, WELCOME_OFFERS_SHOWN - filled)
  const foldedOffers = ready ? orderedRows.flatMap(row => row.kind === 'offer' ? [row.offer] : []).slice(offerRoom) : []
  const foldedKeys = new Set(foldedOffers.map(offer => offer.key))
  const shownRows = orderedRows.filter(row => !foldedKeys.has(row.key))

  // With nothing ready yet, the one line under the list names the moves that would make it so.
  const moves = [
    ...snapshot.runtimes.filter(info => states.get(info.id) === 'signin').map(info => `sign in to ${info.presentation.name}`),
    ...installed.offers.length > 0 ? [`add ${installed.offers.map(offer => offer.name).join(' or ')}`] : [],
  ]

  return (
    <ConversationEmptyState height={height} placement="start" data-first-run="welcome">
      <ConversationEmptySection spacing="loose">
        <ConversationEmptySection>
          <Text as="h2" role="page">Welcome to HarnessDesk</Text>
          <Text as="p" role="prose" align="center">{WELCOME_PITCH}</Text>
        </ConversationEmptySection>
        {/* The folder comes first and is the page's one primary action: with a
            runtime ready it is the only choice left before a first send. */}
        {ready && (folder ? (
          <InlineParts wrap={false} actionHeight>
            <Text as="span" role="meta" truncate title={folder}>Working in <Text as="span" role="row">{folder}</Text></Text>
            <Button type="button" variant="link" size="inline-link" onClick={chooseFolder}>Change</Button>
          </InlineParts>
        ) : (
          <Button type="button" variant="default" onClick={chooseFolder}><FolderIcon />Choose folder…</Button>
        ))}
        {ready && (
          <ConversationEmptySection>
            <Text as="span" role="meta">Or start from an example</Text>
            <InlineParts role="group" aria-label="Examples">
              {WELCOME_EXAMPLES.map(text => (
                <Button key={text} type="button" size="sm" variant="secondary"
                  onClick={() => void handOverToComposer({ text, replace: true })}>{text}</Button>
              ))}
            </InlineParts>
          </ConversationEmptySection>
        )}
        <ConversationEmptySection align="start">
          <Rows aria-label="Runtimes">
            {shownRows.map(row => row.kind === 'runtime' ? (() => {
              const info = row.info
              const state = states.get(info.id) ?? 'unknown'
              // Just added or picked and still being asked: say so, rather than "Not checked yet".
              const checking = installed.checking === info.id && (state === 'unknown' || state === 'starting')
              return (
                <Row key={row.key} face={<RuntimeFace runtime={info} />} title={info.presentation.name}
                  titleChip={<>
                    {info.presentation.alias && <Chip tone="neutral" size="sm" title={`Also known as ${info.presentation.alias}`}>{info.presentation.alias}</Chip>}
                    {checking ? <Chip state="starting" size="sm">Checking…</Chip> : state === 'unknown' ? null : <Chip state={state} size="sm" />}
                    {info.id === draftRuntime.id && <Chip tone="brand" emphasis size="sm" title={isBlocking(state) ? undefined : selectedTitle(info)}>Selected</Chip>}
                  </>} desc={descOf(info)} control={controlOf(info, state)} />
              )
            })() : (() => {
              const { offer, included } = row
              return (
                <Row key={row.key} face={<OfferFace offer={offer} />} title={<InlineParts>
                  <span>{offer.name}</span>
                  {offer.alias && <Chip tone="neutral" variant="quiet" size="sm" title={`Also known as ${offer.alias}`}>{offer.alias}</Chip>}
                  {included
                    ? <Chip tone="neutral" variant="quiet" size="sm" title="HarnessDesk comes with a copy of it.">Nothing to install</Chip>
                    : <Chip tone="neutral" variant="quiet" size="sm" title="Installed on this Mac. Add to check whether it is ready.">Not added</Chip>}
                </InlineParts>}
                  control={(
                    <Button type="button" size="sm" variant={ready ? 'secondary' : 'default'} aria-label={`Add ${offer.name}`} title={included ? addIncludedTitle(offer.name) : addInstalledTitle(offer.name)}
                      disabled={installed.busy !== null} onClick={() => add(offer.key)}>
                      {installed.busy === offer.key ? 'Adding…' : ready || personPicked ? 'Add' : 'Add and use'}
                    </Button>
                  )} />
              )
            })())}
            {foldedOffers.length > 0 && (
              <Row title={`${foldedOffers.length} more installed on this Mac`}
                desc={foldedOffers.map(offer => offer.name).join(', ')}
                control={<Popover label="Show" aria-label="Show more installed runtimes" drop="up" triggerVariant={{ variant: 'ghost', size: 'sm' }}>
                  {close => <Menu close={close}>
                    <MenuNote>Add to check whether a runtime is ready.</MenuNote>
                    {foldedOffers.map(offer => <MenuItem key={offer.key} label={`Add ${offer.name}`}
                      title={addInstalledTitle(offer.name)} busy={installed.busy !== null}
                      onSelect={() => add(offer.key)} />)}
                  </Menu>}
                </Popover>} />
            )}
          </Rows>
        </ConversationEmptySection>
        {ready ? (
          isAutomaticWorktreeDraft(snapshot) && <Text as="p" role="meta" align="center">{WELCOME_SEPARATE_COPY}</Text>
        ) : moves.length > 0 ? (
          <Text as="p" role="meta" align="center">{sentence(moves)}, and the desk is ready.</Text>
        ) : (
          <Text as="p" role="meta" align="center"><MoreRuntimes onOpenRuntimes={onOpenRuntimes} /></Text>
        )}
      </ConversationEmptySection>
    </ConversationEmptyState>
  )
}
