import { useEffect, useState } from 'react'
import type { CapabilityGrant, GrantView, RuntimeInfo, Session } from '@harnessdesk/protocol'

import { Row, Switch, ToolFold, ToolGroup, ToolProse } from '../design'
import { ShieldIcon } from './Icons'
import { namedPermission } from '../lib/composer-slots'
import { accessModel, limited, ON_TOP_OF_PERMISSIONS, withFolder } from '../lib/grants'
import { folderName } from '../lib/projects'
import { sanitizeText } from '../lib/sanitize'
import { useSnapshot, useStore } from '../state/context'

/**
 * The limits the host holds this conversation to. The host lays a view over a conversation's settings only where there is something
 * to say, so for a conversation nothing limits it is asked for, and asked again when limits that were announced are gone, or its
 * settings change: what it answered is for the moment it answered, never for a later one, and never for another conversation.
 */
const useGrantView = (session: Session): GrantView | undefined => {
  const store = useStore()
  const announced = session.settings?.grant
  const settings = session.settings
  const key = `${session.runtime}/${session.id}`
  const [asked, setAsked] = useState<{ readonly key: string; readonly view: GrantView | null } | null>(null)
  const needed = announced === undefined
  useEffect(() => {
    // Whatever was answered before this run is let go first, so that an answer that is on its way is the only one there is.
    setAsked(null)
    if (!needed) return
    let current = true
    void store.grantView(session.runtime, session.id).then((view) => { if (current) setAsked({ key, view: view ?? null }) })
    return () => { current = false }
  }, [store, session.runtime, session.id, key, needed, settings])
  return announced ?? (asked?.key === key ? asked.view ?? undefined : undefined)
}

/**
 * What a conversation may change and whom it may ask, as HarnessDesk holds it to, and whether its agent holds it too or is only
 * asked to. The one line says both, as the ceiling's does, so a limit that is only asked is never read as one that is held.
 *
 * The folders are the host's: the real folders it works this conversation in, which is what its stored list is spelled in. Every
 * one is text from outside (a folder's name is whatever is on the disk), so it is shown as plain text and acted on as it was named,
 * and what a person switches is what the host is asked to change. What an agent says of its own folders is never listed.
 */
export const AccessFold = ({ session, runtime }: { session: Session; runtime: RuntimeInfo | undefined }) => {
  const store = useStore(), snapshot = useSnapshot()
  const view = useGrantView(session)
  const name = (id: string) => sanitizeText(snapshot.runtimes.find((one) => one.id === id)?.presentation.name ?? id)
  const { word } = namedPermission(session.options, session.runtime, snapshot.customPresets)
  // "Permissions" is the chip's stand-in where the agent names no level: it says nothing about what the chat may do.
  // Before the agent has said what it is set to, what was kept of it is all there is to say.
  const own = session.options ? word !== 'Permissions' ? word : undefined : session.lastOn?.permission ?? null
  const model = accessModel(view, runtime?.grantControls?.write, name, own && sanitizeText(own))
  // A conversation nothing limits, that the host will not take limits on, has nothing to offer: no switch that cannot be turned.
  if (!model || !model.limited && !model.editable) return null
  const grant = view?.grant ?? null
  const offered = [...new Set(view?.folders ?? [])]
  const set = (next: CapabilityGrant | null) => void store.setGrant(session.runtime, session.id, next)
  const detail = model.hold?.detail ? sanitizeText(model.hold.detail) : undefined
  // Why nothing can be changed, said on hover where the person is looking at a switch that will not turn: not another line.
  const reason = model.reason ? sanitizeText(model.reason) : undefined
  // The adapter's own words for what switching a folder off does: one sentence for every folder, so it is said once.
  const consequence = model.folders.find((folder) => folder.consequence)?.consequence
  return <ToolFold icon={<ShieldIcon />} title={detail} label={['Access', model.summary, model.hold?.label].filter(Boolean).join(' · ')}>
    {model.from && <ToolProse>{model.from}</ToolProse>}
    {!model.limited && <ToolProse>{ON_TOP_OF_PERMISSIONS}</ToolProse>}
    <Row title="Limit what this conversation may change" tooltip={reason} control={
      <Switch checked={model.limited} disabled={!model.editable} aria-label="Limit what this conversation may change" onCheckedChange={(on: boolean) => set(limited(on, offered))} />
    } />
    {model.folders.length > 0 && <ToolGroup label="Can change files in">
      {model.folders.map((folder) => {
        const path = sanitizeText(folder.path), label = folderName(path)
        // A folder inside one that is on is on by it: the stored list holds the one, so this one cannot be turned off alone.
        const included = folder.within === null ? undefined : `Included in ${sanitizeText(folder.within)}, which is on. Turn that off to choose this one alone.`
        return <Row key={folder.path} title={label} desc={path} truncateDesc tooltip={included ?? reason} control={
          <Switch checked={folder.on} disabled={!model.editable || folder.within !== null} aria-label={`Can change files in ${path}`} onCheckedChange={(on: boolean) => set(withFolder(grant, offered, folder.path, on))} />
        } />
      })}
      {consequence && <ToolProse variant="note">{sanitizeText(consequence)}</ToolProse>}
      {model.facts.map((fact) => <ToolProse key={fact} variant="note">{fact}</ToolProse>)}
    </ToolGroup>}
    {model.limited && grant && model.folders.length > 0 && <Row title="Desk tools read only these folders" tooltip={reason} control={
      <Switch checked={model.readsOnlyThese} disabled={!model.editable} aria-label="Desk tools read only these folders" onCheckedChange={(on: boolean) => set({ ...grant, read: on ? 'write' : 'any' })} />
    } />}
    {model.asks && <Row title="May ask other agents" desc={model.asks.length ? model.asks.join(', ') : 'Nobody'} />}
    {detail && <ToolProse>{detail}</ToolProse>}
  </ToolFold>
}
