import { useEffect, useState } from 'react'

import type { AttachmentDeclaration, SeatAttachmentsRecord, SeatId } from '@harnessdesk/protocol'

import { Chip, KeyValue, KeyValueRow, Text } from '../design'
import { useSnapshot, useStore } from '../state/context'
import { GroupLine, PanelEmpty, PanelRow } from './Panel'

/**
 * A Seat's frozen attachment history — what an Agent declared, and what its
 * runtime actually loaded, next to `SeatRecordView`'s own immutable facts.
 *
 * Decision 19 of the phase-12 plan draws the one line this component exists
 * to hold: `loaded`, `not-loaded` and `not recorded` are three different
 * facts, and a Seat with no sidecar is never dressed up as one that
 * deliberately "loaded nothing" — the plain path (an Agent with nothing
 * declared) and an old Seat from before this feature shipped read exactly
 * the same way here, honestly, as "Not recorded". `historical` only ever
 * changes the tense of the status line; a `restored` epoch always wins it,
 * because a backup-imported observation must never read as a live one.
 */
export const SeatAttachments = ({
  seat,
  historical = false,
  presentation = 'rail',
}: {
  readonly seat: SeatId
  readonly historical?: boolean
  readonly presentation?: 'rail' | 'content'
}) => {
  const store = useStore()
  const snapshot = useSnapshot()
  const [read, setRead] = useState<
    | { readonly key: SeatId; readonly record: SeatAttachmentsRecord | null }
    | { readonly key: SeatId; readonly problem: string }
    | null
  >(null)

  useEffect(() => {
    let live = true
    setRead(null)
    store.readSeatAttachments(seat).then(
      (record) => { if (live) setRead({ key: seat, record }) },
      (error: unknown) => { if (live) setRead({ key: seat, problem: error instanceof Error ? error.message : String(error) }) },
    )
    return () => { live = false }
  }, [store, seat])

  if (!read || read.key !== seat) return null
  /* Always a labelled fact: a bare "Not recorded" centred in a card never says what was not. */
  const absence = (words: string) => <KeyValue variant="panel" inset="row"><KeyValueRow label="Attachments">{words}</KeyValueRow></KeyValue>
  if ('problem' in read) {
    return absence(`Its attachments could not be read: ${read.problem}`)
  }
  if (!read.record) return absence('Not recorded')

  const { record } = read
  const skills = record.declarations.filter((one) => one.kind === 'skill')
  const servers = record.declarations.filter((one) => one.kind === 'mcp')

  const statusOf = (declaration: AttachmentDeclaration): { readonly loaded: boolean; readonly reason: string | null } => {
    const result = declaration.identity
      ? record.results.find((one) => one.identity.kind === declaration.identity!.kind && one.identity.name === declaration.identity!.name)
      : undefined
    const loaded = result?.status === 'loaded'
    return { loaded, reason: loaded ? null : (result?.reason ?? declaration.problem) }
  }

  const declarationRow = (declaration: AttachmentDeclaration) => {
    const { loaded, reason } = statusOf(declaration)
    return (
      <PanelRow
        key={`${declaration.kind}:${declaration.name}`}
        title={declaration.name}
        {...(reason ? { ask: reason, askLines: 'all' as const } : {})}
        // Loaded is the resting, working state a declared attachment is
        // meant to be in — health takes no tone, so it reads untoned; Not
        // loaded is the one that stands out.
        trail={loaded ? <Text role="meta">Loaded</Text> : <Chip tone="warning">Not loaded</Chip>}
      />
    )
  }

  // Rule 8: a runtime is named by its presentation, never its id — and one
  // this desk no longer has is named as such, not by the id it once had.
  const runtimeName = snapshot.runtimes.find((one) => String(one.id) === record.runtime)?.presentation.name ?? 'a runtime no longer on this desk'
  const status = record.restored ? 'Restored' : historical ? `Loaded on ${runtimeName}` : `Currently on ${runtimeName}`

  return (
    <section aria-label="Attachments">
      <GroupLine left="Attachments" right={status} />
      {skills.length === 0 && servers.length === 0 ? (
        presentation === 'content' ? <Text role="meta">Runtime defaults — nothing declared</Text>
          : <PanelEmpty>Runtime defaults — nothing declared</PanelEmpty>
      ) : (
        <>
          {skills.length > 0 && (
            <>
              <GroupLine as="h3" left="Skills" />
              {skills.map(declarationRow)}
            </>
          )}
          {servers.length > 0 && (
            <>
              <GroupLine as="h3" left="Servers" />
              {servers.map(declarationRow)}
            </>
          )}
        </>
      )}
    </section>
  )
}
